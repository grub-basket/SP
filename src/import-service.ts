import { isConverting } from "./convert-busy";
import { markMadeHere } from "./local-arrivals";
import { trashVaultFile } from "./trash";
import { TFile, TFolder, type TAbstractFile } from "obsidian";
import { notify } from "./notify";
import type StashpadPlugin from "./main";
import { ROOT_ID, RESERVED_FRONTMATTER, toAttachmentLink, yamlQuote } from "./types";
import { readId, frontmatterHasIdLine } from "./id-service";
import { formatDateOnly } from "./format";
import { movedPathOf, remapMovedLinks, type MovedFiles } from "./moved-links";
import { planInboxAdoption, type InboxNote } from "./inbox-adopt";
import { bodyToSlug, buildFilename, datePrefixFor, createdMsOf, parseIdFromFilename } from "./slug-service";
import { indexByPath } from "./structure-snapshot";
import { LeftAlone } from "./left-alone";
import { isOkfIndexText } from "./secure-leftovers";
import { splitForImport, splitFrontmatter, serializeNote, importStashZip, STASH_EXT } from "./stash-package";
import { SECURE_NOTE_EXT } from "./secure-note-format";
import { SECURE_FILE_EXT } from "./secure-file-format";
import { resolveStashBytes, isEncryptedStash } from "./stash-crypto";
import { secretIdForStashName } from "./passphrase";
import { ConfirmModal, ImportDupChoiceModal } from "./modals";

/** Reserved subfolders inside a Stashpad folder — never treated as drop
 *  targets, and the import engine ignores files that land inside them. */
const RESERVED_SUBFOLDERS = new Set([
  "_attachments", "_authors", "_exports", "_imports", "_processed", "_failed-imports", "_archive",
  ".archive", // legacy (pre-0.79.10) — keep ignoring any that exist
  "archive", "trash", // 0.136.0: per-folder archive/trash subfolders
  "_locked", "_old-bundles", // 0.636.0: split locked notes' sealed parts; parked old bundles
]);

/** 0.584.1: the export folder is a setting ("_exports" by default), and a renamed
 *  one must stay reserved too — otherwise a loose-folder sweep imports export
 *  files (HTML exports, OKF, the mobile PDF hand-off note) as notes. Returns the
 *  configured subfolder's FIRST segment, or "" when unset. */
export function exportSubfolderName(exportFolder: string | undefined): string {
  return (exportFolder || "_exports").trim().replace(/^\/+|\/+$/g, "").split("/")[0] ?? "";
}

/** Extensions that must NEVER be turned into a note/attachment by any import
 *  path. `.stash` is handled by the dedicated stash-import path (not a note);
 *  `.edtz` (Obsidian's encrypted export bundle) must always be skipped — at the
 *  top level AND nested inside an imported folder. Centralized so every import
 *  entry point honors it. 0.84.9. */
// 0.98.0: `.stashenc` = an in-vault LOCKED bundle — must NEVER be adopted as a
// note or auto-imported (unlike `.stash`, which is an export to import). It just
// sits locked until the user explicitly unlocks it.
// 0.615.0: `stashkey` = the folder key's VISIBLE copy (`_stashpad-key.stashkey`,
// see folder-keystore.ts KEY_COPY_NAME). Without this, auto-import would move a
// folder's key into `_attachments/` and wrap it in a note.
// 0.616.0: `stashsec` = one sealed note of a secure folder (secure-note-format.ts).
// Auto-import would otherwise treat it as a dropped file and wrap it in a note.
// 0.630.0: `stashatt` = one sealed attached file of a secure folder
// (secure-file-format.ts), the same way.
// 0.636.0: `stashpart` = one sealed part of a split locked subtree
// (locked-group.ts); `stashold` / `stasholdmeta` = a parked old bundle and its
// sidecar in `_old-bundles/`; `stashsplit` = the temporary index of a split
// cut short (blind review round 1: auto-import adopted it, hiding the notes).
// 0.643.0: `stashclaim` = a device's "splitting this folder" claim
// (split-claim.ts).
const NON_NOTE_EXTENSIONS = new Set([STASH_EXT, "edtz", "stashenc", "stashmeta", "stashkey", SECURE_NOTE_EXT, SECURE_FILE_EXT, "stashpart", "stashold", "stasholdmeta", "stashsplit", "stashclaim"]);

/** 0.604.1: how a sweep cooperates with Rebootstrap. `skip` names what it must
 *  leave alone; `made` collects the note paths it really created. */
export interface SweepGuard {
  skip?: (f: TAbstractFile) => boolean;
  made?: Set<string>;
}

/** One processed import, kept so the batch can be undone. */
type ImportRecord =
  | { kind: "md"; folder: string; archivePath: string; notePath: string; originalName: string; inboxPath?: string }
  | { kind: "file"; folder: string; attachmentPath: string; notePath: string; originalName: string; inboxPath?: string }
  | { kind: "folder"; folder: string; archivePath: string; notePaths: string[]; attachmentPaths: string[]; originalName: string };

/** 0.79.1: auto-import engine. Watches files appearing directly in a
 *  Stashpad folder root and turns them into navigable notes:
 *    - markdown → a Stashpad note (frontmatter filled in); the ORIGINAL is
 *      preserved in a `_archive` subfolder.
 *    - any other file → moved to `_attachments`, with a new note that
 *      LINKS to it (link in the body + the path in `attachments`).
 *
 *  Drops are coalesced into a batch (debounced) so a multi-file drop is
 *  handled together, with a "you're about to import N files" guard for
 *  large batches. De-dupe + the import log live in import-log.ts (0.79.2).
 */
export class ImportService {
  /** Phase 2 review (n) round 1: ids handed out by every `.stash` import into
   *  a folder this session (see StashImportOptions.claimInto). The metadata
   *  cache lags fresh writes, so without this two bundles with the same ids
   *  imported back to back (x.stash + x (1).stash, two drops) wrote duplicate
   *  ids. Small: one string per imported note. */
  private claimedIds = new Map<string, Set<string>>();
  claimRegistry(root: string): Set<string> {
    const key = root.replace(/\/+$/, "");
    let s = this.claimedIds.get(key);
    if (!s) { s = new Set<string>(); this.claimedIds.set(key, s); }
    return s;
  }
  private pending = new Map<string, number>();
  /** 0.653.26 (review (n) r6 M3): paths moved up from the import drop folder.
   *  Dropped there to be imported, so a note-shaped file (it has an `id`) is
   *  imported as a new note (fresh id) rather than skipped as "already a
   *  note" — skipping left it live in the folder with a foreign id and parent. */
  /** File → where in the drop folder it came from. By file: a rename (Stashpad's
   *  own, of a note-shaped file) mustn't lose it. */
  private fromInbox = new Map<TFile, string>();
  /** 0.653.43 (review (n) r13 M1, M3): files the user cancelled, skipped or
   *  undid. The automatic sweep and the orphan fix skip them. */
  readonly leftAlone: LeftAlone;
  private pendingFolders = new Map<string, number>();
  /** 0.79.10: paths Stashpad is itself moving (e.g. an Undo restoring an
   *  archived original back to the root). The create/rename event those
   *  moves fire would otherwise re-trigger auto-import. Entries auto-expire. */
  private suppressed = new Set<string>();
  /** 0.79.15: the auto-importer ignores all events until armed. Obsidian
   *  replays a `create` for every existing file on startup; without this
   *  the whole vault looked like a giant "drop". Armed a beat after
   *  layout-ready, once that storm has passed. */
  private armed = false;
  /** Nesting depth of suspendFor() calls. While above zero the watcher ignores
   *  everything.
   *
   *  The Stashpad-app importer creates thousands of files inside a Stashpad
   *  folder, and every one of them fires the create watcher this service listens
   *  to. Those notes already carry their own id and parent links; adoption would
   *  mint FRESH ids over the top, which is precisely the failure that orphans a
   *  note's children. Asking the user to remember a global toggle before a
   *  one-shot operation is not a safeguard, so the operation disarms it itself. */
  private suspendDepth = 0;
  setArmed(v: boolean): void { this.armed = v; }
  /** 0.84.10: lets the .stash root-drop watcher (in main) skip the startup
   *  create-storm too — without this it would auto-import every pre-existing
   *  root-level .stash on each launch. */
  isArmed(): boolean { return this.armed; }

  /** True while a bulk operation has the watcher suspended. */
  isSuspended(): boolean { return this.suspendDepth > 0; }

  /** Run `fn` with the drop-watcher disarmed, restoring it afterwards even if
   *  `fn` throws — an import that fails half way must not leave auto-import off.
   *  Nestable, so callers do not have to know about each other. */
  async suspendFor<T>(fn: () => Promise<T>): Promise<T> {
    this.suspendDepth++;
    try {
      return await fn();
    } finally {
      this.suspendDepth = Math.max(0, this.suspendDepth - 1);
    }
  }
  private drainTimer: number | null = null;
  private draining = false;
  /** 0.653.29 (review (n) r7 M2): the files the running drain has taken. */
  private inDrain = new Set<TFile>();

  /** 0.653.29 (review (n) r7 M2): a file the drop import will handle (queued,
   *  from the inbox, or taken by the running drain). The orphan fix leaves it
   *  alone: adopting it in place skipped the import (no log, no Undo), and a
   *  cancelled "Import many files?" left it changed while saying "left as-is". */
  owns(file: TFile): boolean {
    return this.pending.has(file.path) || this.fromInbox.has(file) || this.inDrain.has(file);
  }
  /** 0.653.26 (review (n) r6 M2): a loose-file sweep is running. The drop
   *  importer (drain) and the sweep take turns: nothing coordinated them, so
   *  both imported the same files — twice, or behind an open "Import many
   *  files?" dialog the user then cancelled. */
  private sweeping = 0;
  private static DEBOUNCE_MS = 900;
  private static BATCH_CONFIRM_AT = 8;

  constructor(private plugin: StashpadPlugin) { this.leftAlone = new LeftAlone(plugin.app); }

  /** A reserved subfolder name: the fixed set plus the configured export and drop folders.
   *  ONLY for a direct child of a Stashpad folder (the export folder lives there).
   *  Don't use it for nested folders of a dropped folder, or for a Stashpad
   *  folder's own name: a plain-word export setting ("Exports", "pdf") would then
   *  swallow a user's real folder of that name. */
  private isReservedSubfolder(name: string): boolean {
    // 0.653.43: the import drop folder too. Called "Inbox", it was itself imported
    // as a folder of notes and archived, with whatever had been put back in it.
    const drop = (this.plugin.settings.importDropFolder || "").trim().replace(/^\/+|\/+$/g, "");
    return RESERVED_SUBFOLDERS.has(name) || name === exportSubfolderName(this.plugin.settings.exportFolder) || (!!drop && name === drop);
  }

  private get app() { return this.plugin.app; }

  /** 0.136.0: import originals live in the folder's own archive subfolder,
   *  dated: `<folder>/archive/_imported/<date>/`. The date segment follows the
   *  user's date-format preference, sanitized for path safety (e.g. the "us"
   *  format's slashes become dashes). */
  private importedOriginalsDir(folder: string): string {
    const raw = formatDateOnly(Date.now(), this.plugin.settings);
    const seg = raw.replace(/[/\\:]+/g, "-").replace(/\s+/g, " ").trim() || "undated";
    return `${folder}/archive/_imported/${seg}`;
  }

  /** Called from the vault create/rename watcher. Cheap pre-filter, then
   *  queue + (re)arm the debounced drain. */
  enqueue(file: TFile): void {
    if (this.suspendDepth > 0) return;
    if (!this.armed) return;
    if (!this.plugin.settings.autoImport) return;
    if (!this.isEligiblePath(file)) return;
    this.pending.set(file.path, Date.now());
    this.arm();
  }

  /** 0.629.0 (secure folders step 5): true when `f` is a secure folder or has
   *  one somewhere inside it. A folder import (a dropped folder, or the loose
   *  folder sweep run by auto-import and Rebootstrap) must never take one: its
   *  Home would become a note of the outer folder and its encrypted notes
   *  would be moved to _archive. Secure folders don't nest in a Stashpad
   *  folder (design §10b), but one moved in outside Obsidian or arriving by
   *  sync can still land there. */
  /** 0.629.0: holdsSecureFolder, and when it says yes, tell the user once per
   *  folder per session (the 5-minute sweep would otherwise repeat it, and a
   *  silent skip looks like import is broken). Names only. */
  private refusesSecure(f: TFolder): boolean {
    // 0.637.0 (Convert to secure folder, blind review round 33): a folder in
    // one being converted (its new `_trash` or files folder, made before the
    // folder is on hold) is the run's own: never imported. Silent.
    if (isConverting(f.parent?.path ?? "")) return true;
    if (!this.holdsSecureFolder(f)) return false;
    if (!this.secureRefusalShown.has(f.path)) {
      this.secureRefusalShown.add(f.path);
      const name = f.name, into = f.parent?.name || "this folder";
      notify(`“${name}” is or holds a secure folder, so it wasn't imported into “${into}”. Secure folders can't sit inside a Stashpad folder: move it out to open it.`);
    }
    return true;
  }
  private secureRefusalShown = new Set<string>();

  /** 0.629.0: a file or folder arriving INSIDE a dropped folder that is still
   *  waiting to be imported means the folder is still being copied: start the
   *  wait again, so the queue decides once the copy has settled. Otherwise a
   *  slow copy of a secure folder (its plain Home first, its encrypted notes
   *  later) could be imported before it can be recognised. */
  noteArrivalInside(path: string): void {
    if (!this.pendingFolders.size) return;
    for (const f of this.pendingFolders.keys()) {
      if (path.startsWith(`${f}/`)) { this.pendingFolders.set(f, Date.now()); this.arm(); return; }
    }
  }

  private holdsSecureFolder(f: TFolder): boolean {
    if (this.plugin.secureFolderOf(f.path)) return true;
    const p = f.path.replace(/\/+$/, "").toLowerCase();
    // Only secure folders that are actually there below it: a marker can
    // outlive its folder (deleted, renamed elsewhere), and a stale one must
    // not quietly stop an ordinary import at one of its old parents.
    return this.plugin.secureMarkerFolders().some((s) =>
      s.toLowerCase().startsWith(`${p}/`) && this.app.vault.getAbstractFileByPath(s) instanceof TFolder);
  }

  /** 0.79.2: a folder dropped directly into a Stashpad folder root. Its
   *  files are imported (flattened) and the whole original folder is then
   *  moved to `_archive`. Non-reserved direct children of a Stashpad root
   *  only. */
  enqueueFolder(folder: TFolder): void {
    if (this.suspendDepth > 0) return;
    if (!this.armed) return;
    if (!this.plugin.settings.autoImport) return;
    if (this.suppressed.has(folder.path)) return;
    const parent = folder.parent?.path?.replace(/\/+$/, "") ?? "";
    if (!this.plugin.discoverStashpadFolders().includes(parent)) return;
    if (this.plugin.secureFolderOf(parent)) return;   // 0.618.0: the secure hold
    if (this.isReservedSubfolder(folder.name)) return;
    if (this.refusesSecure(folder)) return;   // 0.629.0: never take a secure folder apart
    this.pendingFolders.set(folder.path, Date.now());
    this.arm();
  }

  private arm(): void {
    if (this.drainTimer != null) window.clearTimeout(this.drainTimer);
    this.drainTimer = window.setTimeout(() => void this.drain(), ImportService.DEBOUNCE_MS);
  }

  /** 0.465.0 (/dump, user's call): the designated import DROP subfolder is an
   *  always-on import inbox — a place you deliberately put things to import — so a
   *  LOOSE file dropped there imports into the parent Stashpad folder **regardless
   *  of the `autoImport` setting**, mirroring how a `.stash` dropped there already
   *  imports unconditionally. (Root auto-import stays gated on `autoImport`; this
   *  is the deliberate exception for the one folder the user chose for imports.)
   *
   *  True when `file` is a loose (non-archive) importable file whose PARENT folder
   *  is a discovered Stashpad folder's `importDropFolder` subfolder. */
  isDropInboxLooseFile(file: TFile): boolean {
    if (this.suspendDepth > 0 || !this.armed) return false;
    if (this.suppressed.has(file.path)) return false;
    // .stash / .edtz / .stashenc etc. are handled by their own paths, not this one.
    if (NON_NOTE_EXTENSIONS.has(file.extension)) return false;
    const dropSub = (this.plugin.settings.importDropFolder || "").trim().replace(/^\/+|\/+$/g, "");
    if (!dropSub) return false;
    const parent = file.parent;
    if (!parent || parent.name !== dropSub) return false;
    const grand = parent.parent?.path?.replace(/\/+$/, "") ?? "";
    if (this.plugin.secureFolderOf(grand)) return false;   // 0.618.0: the secure hold
    return this.plugin.discoverStashpadFolders().includes(grand);
  }

  /** Import a loose file from the import drop subfolder into its PARENT Stashpad
   *  folder, bypassing the `autoImport` gate. Moves it up to the folder root first
   *  (the per-file importers target `file.parent`), then drains — so it reuses the
   *  whole normal pipeline (dedup prompt, archiving, undo log, announce). */
  async importDropInboxFile(file: TFile): Promise<void> {
    const grand = file.parent?.parent?.path?.replace(/\/+$/, "") ?? "";
    if (!grand) return;
    const dest = this.uniqueVaultPath(`${grand}/${file.name}`);
    const home = file.path;
    try {
      // Suppress the ORIGINAL path only; the moved file must stay importable.
      this.suppress(home, 60000);
      await this.move(file, dest);
    } catch (e) {
      console.warn("[Stashpad] drop-inbox move failed", home, e);
      return;
    } finally { this.suppressed.delete(home); } // 0.653.43: the next file of that name is a new drop
    const moved = this.app.vault.getAbstractFileByPath(dest);
    if (!(moved instanceof TFile)) return;
    // Drive the import ourselves — with autoImport off, the rename event's
    // enqueue() no-ops, so this is the only thing that imports it.
    this.fromInbox.set(moved, home);
    this.pending.set(dest, Date.now());
    this.arm();
  }

  /** Rename, and come back only once the file is there. While Obsidian updates the
   *  links for one rename it puts off any other, and that other call returns
   *  before its file has moved (0.653.43): of several files dropped in the import
   *  folder at once, every second one was given up on and left in the folder
   *  root, a live note under its own id. Throws when the move doesn't land. */
  private async move(f: TAbstractFile, to: string): Promise<void> {
    const from = f.path, until = Date.now() + 10 * 60_000; // Obsidian may be waiting on its "Update links?" question
    await this.app.fileManager.renameFile(f, to);
    for (let ms = 20; f.path === from && from !== to; ms = Math.min(ms * 2, 500)) {
      if (Date.now() > until || this.app.vault.getAbstractFileByPath(from) !== f) throw new Error(`couldn't move ${from}`);
      await new Promise((r) => window.setTimeout(r, ms));
    }
  }

  /** 0.653.43 (review (n) r13 M2): put a file from the import drop folder back
   *  there. It was moved up to the folder root before the questions were asked;
   *  left there after Skip, Cancel or an undo, a note file was live with its own
   *  id, often a second note with the same one. */
  private async returnToInbox(file: TFile, home: string): Promise<boolean> {
    if (this.app.vault.getAbstractFileByPath(file.path) !== file) return false;
    const root = home.split("/").slice(0, -2).join("/"); // never bring back a folder renamed or made secure since
    if (!this.app.vault.getFolderByPath(root) || this.plugin.secureFolderOf(root)) return false;
    try {
      await this.ensureFolder(home.slice(0, home.lastIndexOf("/")));
      const back = this.uniqueVaultPath(home);
      this.suppress(back, 60000);
      this.leftAlone.add([back]); // or the next start would adopt it from there
      await this.move(file, back);
      return true;
    } catch (e) { console.warn("[Stashpad] couldn't put back in the import folder", file.path, e); return false; }
  }

  /** The drop folder's path for a file moved up to its folder's root, following
   *  a rename of the folder while a question was open. */
  private homeOf(f: TFile, homes: Map<TFile, string>): string | null {
    const home = homes.get(f);
    return home ? [f.parent?.path?.replace(/\/+$/, "") ?? "", ...home.split("/").slice(-2)].join("/") : null;
  }

  /** The user said no to these: remember it, and put inbox files back. Returns
   *  what to add to the notice ("" when none came from the drop folder). */
  private async leaveAlone(paths: string[], files: TFile[], homes: Map<TFile, string>): Promise<string> {
    let back = 0, dir = "";
    const stay = [...paths];
    for (const f of files) {
      const home = this.homeOf(f, homes);
      if (home && await this.returnToInbox(f, home)) { back++; dir = home.split("/").slice(-2, -1)[0] ?? ""; }
      else stay.push(f.path);
    }
    this.leftAlone.add(stay);
    return back ? ` ${back === 1 ? "One is" : `${back} are`} back in “${dir}”.` : "";
  }

  /** `<base>` if free, else `<base-without-ext> 2.<ext>`, `… 3.<ext>`, … so a
   *  moved drop-inbox file never clobbers an existing file in the folder root. */
  private uniqueVaultPath(path: string): string {
    if (!this.app.vault.getAbstractFileByPath(path)) return path;
    const dot = path.lastIndexOf(".");
    const stem = dot > path.lastIndexOf("/") ? path.slice(0, dot) : path;
    const ext = dot > path.lastIndexOf("/") ? path.slice(dot) : "";
    for (let n = 2; n < 10000; n++) {
      const cand = `${stem} ${n}${ext}`;
      if (!this.app.vault.getAbstractFileByPath(cand)) return cand;
    }
    return `${stem} ${Date.now()}${ext}`;
  }

  /** Path-level eligibility (no content read): the file sits directly in a
   *  discovered Stashpad folder ROOT (not a reserved subfolder), and isn't
   *  a .stash archive (those have their own importer) or our own .edtz. */
  /** Suppress auto-import for `path` for `ttl` ms — used around our own
   *  moves (undo restores) and for Stashpad-created notes so the resulting
   *  vault event doesn't re-import the file. 0.79.20: public + tunable TTL;
   *  createNoteUnder uses a long window because on a slow network drive the
   *  create event (and the frontmatter flush its id-check needs) can lag
   *  well past a few seconds. */
  /** 0.653.16 (review (n) r2 H1): is `path` being written by the importer
   *  itself (a staged bundle, a created note)? The drop watcher skips it. */
  isSuppressed(path: string): boolean { return this.suppressed.has(path); }

  /** 0.653.16 (review (n) r2 H1): one import per .stash file at a time — the
   *  drop watcher, the loose sweep and a composer drop could each pick up the
   *  same bundle and import every note twice. Returns false when taken. */
  private stashInFlight = new Set<string>();
  claimStash(path: string): boolean {
    if (this.stashInFlight.has(path)) return false;
    this.stashInFlight.add(path);
    return true;
  }
  releaseStash(path: string): void { this.stashInFlight.delete(path); }

  suppress(path: string, ttl = 4000): void {
    this.suppressed.add(path);
    window.setTimeout(() => this.suppressed.delete(path), ttl);
  }

  /** Create a note file, suppressing auto-import for it first — the notes
   *  the importer itself creates must never be re-imported (same slow-drive
   *  frontmatter-flush race as composer-created notes). */
  private async createNote(path: string, content: string): Promise<void> {
    this.suppress(path, 60000);
    markMadeHere(path); // 0.653.40 (review (p) r2 M3)
    await this.app.vault.create(path, content);
  }

  private isEligiblePath(file: TFile): boolean {
    if (this.suppressed.has(file.path)) return false;
    if (NON_NOTE_EXTENSIONS.has(file.extension)) return false;
    const dir = file.parent?.path?.replace(/\/+$/, "") ?? "";
    const base = dir.split("/").pop() ?? "";
    if (RESERVED_SUBFOLDERS.has(base)) return false;
    if (this.plugin.secureFolderOf(dir)) return false;   // 0.618.0: the secure hold
    return this.plugin.discoverStashpadFolders().includes(dir);
  }

  /** Re-validate at drain time. A markdown file that already has a Stashpad
   *  `id` is an existing note (or one we just created) — skip it. 0.79.18:
   *  read the frontmatter FROM DISK rather than the metadata cache. The
   *  cache lags badly on mobile, so an existing note (re)appearing via a
   *  rename event — e.g. Stashpad's own slug-rename after an edit — looked
   *  id-less and got "imported" again, archiving + cloning it in an endless
   *  loop. Reading the file is authoritative and breaks that. */
  private async isStillImportable(file: TFile): Promise<boolean> {
    if (!this.isEligiblePath(file)) return false;
    if (this.fromInbox.has(file)) return true; // 0.653.26: see fromInbox
    if (file.extension === "md") {
      try {
        const text = await this.app.vault.read(file);
        const { fm } = splitForImport(text);
        if (fm && readId(fm.id)) return false;   // 0.527.0: a bare all-digit id is still an id
        // Phase 2 review (n) round 1: YAML that doesn't parse (`title: a: b`)
        // reads as no frontmatter at all, so an existing note looked new and
        // was archived and re-created under a fresh id. A plain `id:` line in
        // the frontmatter block still marks it as a note.
        if (frontmatterHasIdLine(text)) return false;
        // Phase 2 review (n) round 3 H1: other shapes of a DAMAGED existing
        // note — `id: ""`, a block with `parent` / `created` but no id, or a
        // wiped block on a file named `<slug>-<id>.md` that the folder's
        // structure snapshot knows. Importing archived it and re-created it
        // at the top level under a fresh id, orphaning its children, and the
        // snapshot repair (keyed by path) couldn't find it any more.
        if (fm && ("id" in fm || "parent" in fm || "created" in fm)) return false;
        // Phase 2 review (n) round 3 H2: the OKF `index.md` Stashpad writes
        // itself. Imported, its new note triggered another OKF rebuild, which
        // wrote index.md again — a new note every few seconds, forever.
        if (file.name === "index.md" && isOkfIndexText(text)) return false;
        if (parseIdFromFilename(file.basename) && await this.snapshotKnows(file)) return false;
      } catch { /* unreadable — fall through and let the import try */ }
    }
    return true;
  }

  /** 0.653.41 (review (n) r12 M1): a markdown file the import declined because
   *  it carries note properties but no id (a web clipping with `created`). It is
   *  given its id in place, as with auto-import off: the orphan fix had skipped
   *  it because the importer owned it, so it never became a note and nothing
   *  said so. A damaged note the folder's snapshot knows is left for the
   *  snapshot repair, which still has its real id. */
  private async adoptDeclined(files: TFile[]): Promise<void> {
    for (const f of files) {
      try {
        if (f.extension !== "md" || this.owns(f)) continue;
        if (this.app.vault.getAbstractFileByPath(f.path) !== f || !this.isEligiblePath(f)) continue;
        if (readId(this.app.metadataCache.getFileCache(f)?.frontmatter?.id)) continue; // an ordinary note: no read
        const text = await this.app.vault.read(f);
        const { fm } = splitFrontmatter(text);
        if (!fm || readId(fm.id) || !("id" in fm || "parent" in fm || "created" in fm)) continue;
        if (await this.snapshotKnows(f)) continue;
        await this.plugin.fixOrphanParentForFile(f);
      } catch (e) { console.warn("[Stashpad] couldn't adopt", f.path, e); }
    }
  }

  /** True when the file's folder has a structure snapshot that lists this path. */
  private async snapshotKnows(file: TFile): Promise<boolean> {
    try {
      const snap = await this.plugin.structureStore.load(file.parent?.path ?? "");
      return !!snap && indexByPath(snap).has(file.path);
    } catch { return false; }
  }

  private async drain(): Promise<void> {
    this.drainTimer = null;
    if (this.draining) return;
    if (this.sweeping > 0) { this.arm(); return; } // 0.653.26: after the sweep
    this.draining = true;
    const declined: TFile[] = [];
    try {
      const paths = [...this.pending.keys()];
      this.pending.clear();
      const candidates = paths
        .map((p) => this.app.vault.getAbstractFileByPath(p))
        .filter((f): f is TFile => f instanceof TFile);
      // 0.653.26 (review (n) r6 M3): inbox files wherever they are now.
      for (const f of this.fromInbox.keys()) if (!candidates.includes(f) && this.app.vault.getAbstractFileByPath(f.path) === f) candidates.push(f);
      const files: TFile[] = [];
      for (const f of candidates) {
        if (await this.isStillImportable(f)) files.push(f);
        else declined.push(f);
      }
      const inbox = files.filter((f) => this.fromInbox.has(f));
      const homes = new Map<TFile, string>();
      for (const f of inbox) homes.set(f, this.fromInbox.get(f) ?? "");
      for (const f of candidates) this.fromInbox.delete(f); // only the ones this pass handled
      for (const f of files) this.inDrain.add(f);

      // Eligible dropped folders, with their (non-empty) file lists.
      const folderPaths = [...this.pendingFolders.keys()];
      this.pendingFolders.clear();
      const folders = folderPaths
        .map((p) => this.app.vault.getAbstractFileByPath(p))
        // 0.629.0: checked again here, not only when queued: a copied secure
        // folder's encrypted notes can arrive after the folder itself.
        .filter((f): f is TFolder => f instanceof TFolder && !this.refusesSecure(f))
        .map((f) => ({ folder: f, files: this.filesUnder(f.path) }))
        .filter((x) => x.files.length > 0);   // skip empty folders (e.g. manual mkdir)

      const folderFileCount = folders.reduce((n, x) => n + x.files.length, 0);
      let total = files.length + folderFileCount;
      if (total === 0) return;

      // 0.79.3: de-dupe top-level files against the import log. If any look
      // like a file we've imported before (same name + size), pause and
      // ask before proceeding.
      await this.plugin.importLog.load();
      let importFiles = files;
      const replaced: Array<{ path: string; content: string }> = [];
      const folderOf = (f: TFile): string => (f.parent?.path ?? "").replace(/\/+$/, "");
      const dupes = files.filter((f) => this.plugin.importLog.findDuplicate(f.name, f.stat?.size ?? null, folderOf(f)));
      // Phase 2 review (n) round 1: "Replace existing" only DECIDES here. The
      // old notes are trashed after the "Import many files?" confirm below, so
      // cancelling that leaves them as the notice says.
      let replaceDupes: TFile[] = [];
      if (dupes.length > 0) {
        const names = dupes.slice(0, 5).map((f) => `• ${f.name}`).join("\n");
        const more = dupes.length > 5 ? `\n…and ${dupes.length - 5} more` : "";
        const choice = await this.dupChoice(
          `${dupes.length} of these look like files you've imported before:\n${names}${more}\n\n` +
          `Replace the existing notes, skip the duplicates, or import them anyway as new notes?`,
        );
        if (choice === "skip") {
          const dupSet = new Set(dupes.map((f) => f.path));
          importFiles = files.filter((f) => !dupSet.has(f.path));
          const back = await this.leaveAlone([], dupes, homes);
          if (importFiles.length === 0 && folders.length === 0) {
            notify(`Skipped ${dupes.length} duplicate file(s) — nothing new to import.${back}`);
            return;
          }
        } else if (choice === "replace") {
          replaceDupes = dupes;
        }
        // "anyway" falls through — import everything as new notes.
      }
      total = importFiles.length + folderFileCount;

      // Large-batch guard — "whoa buddy, N files?".
      if (total >= ImportService.BATCH_CONFIRM_AT) {
        const folderNote = folders.length
          ? ` (incl. ${folders.length} folder${folders.length === 1 ? "" : "s"})`
          : "";
        const ok = await this.confirm(
          "Import many files?",
          `You're about to auto-import ${total} files into Stashpad${folderNote}. Proceed?\n` +
          `Markdown becomes notes (originals archived); other files move to _attachments with a linking note. Dropped folders move to _archive.`,
          "Import all",
        );
        if (!ok) {
          const back = await this.leaveAlone(folders.map((x) => x.folder.path), importFiles, homes);
          notify(`Import cancelled — ${total} file(s) left as-is.${back}`);
          return;
        }
      }

      // Archive-then-trash the previous import's notes (captured for undo),
      // then import the new files normally below. Only notes still inside the
      // file's own folder, and never a note that now has children of its own
      // (trashing it would orphan them): those are kept and counted.
      let keptWithChildren = 0;
      let replaceFolder: string | null = null;
      for (const f of replaceDupes) {
        const folder = folderOf(f);
        replaceFolder ??= folder;
        const prior = this.plugin.importLog.findDuplicate(f.name, f.stat?.size ?? null, folder);
        for (const np of prior?.notePaths ?? []) {
          if (!np.startsWith(`${folder}/`)) continue;
          const ex = this.app.vault.getAbstractFileByPath(np);
          if (!(ex instanceof TFile)) continue;
          if (this.hasChildrenIn(folder, ex)) { keptWithChildren++; continue; }
          try {
            replaced.push({ path: np, content: await this.app.vault.read(ex) });
            await trashVaultFile(this.app, ex);
          } catch (e) { console.warn("[Stashpad] replace: couldn't remove prior note", np, e); }
        }
      }
      if (keptWithChildren) {
        notify(`${keptWithChildren} earlier note${keptWithChildren === 1 ? " was" : "s were"} kept rather than replaced, because ${keptWithChildren === 1 ? "it has" : "they have"} notes nested under ${keptWithChildren === 1 ? "it" : "them"}.`);
      }

      const records: ImportRecord[] = [];
      // 0.653.16 (review (n) r2 M3): a file that failed is reported, not just
      // logged to the console, and never counted as imported.
      const failedNames: string[] = [];
      const adopt = await this.inboxAdoption(inbox.filter((f) => importFiles.includes(f)));
      for (const f of importFiles) {
        // 0.653.29 (review (n) r7 M1): checked again right before: a manual
        // sweep (Import loose files, Rebootstrap) may have taken it while a
        // dialog above waited — importing it again made a second note.
        if (this.app.vault.getAbstractFileByPath(f.path) !== f || !this.isEligiblePath(f)) continue;
        try {
          const size = f.stat?.size ?? null;
          const rec = f.extension === "md"
            ? await this.importMarkdown(f, adopt.get(f.path))
            : await this.importOtherFile(f);
          if (rec) {
            const home = homes.get(f);
            if (home && rec.kind !== "folder") rec.inboxPath = home;
            records.push(rec);
            this.plugin.importLog.append({
              ts: new Date().toISOString(), folder: rec.folder, kind: rec.kind,
              originalName: f.name, size, sourcePath: f.path,
              notePaths: rec.kind === "folder" ? rec.notePaths : [rec.notePath],
            });
          }
        } catch (e) {
          console.warn("[Stashpad] import failed", f.path, e);
          failedNames.push(f.name);
          // Still where it was moved up to: not left there as a live note.
          const home = this.homeOf(f, homes);
          if (home && this.isEligiblePath(f)) await this.returnToInbox(f, home);
        }
      }
      for (const { folder } of folders) {
        // 0.629.0: checked once more right before the import: a confirm or a
        // duplicate question above can wait on the user while a slow copy's
        // .stashsec (or its Home's secure mark) arrives.
        if (this.refusesSecure(folder)) continue;
        if (this.app.vault.getAbstractFileByPath(folder.path) !== folder) continue; // 0.653.29: see above
        try {
          const rec = await this.importFolder(folder);
          if (rec && rec.kind === "folder") {
            records.push(rec);
            this.plugin.importLog.append({
              ts: new Date().toISOString(), folder: rec.folder, kind: "folder",
              originalName: rec.originalName, size: null, sourcePath: folder.path,
              notePaths: rec.notePaths,
            });
          }
        } catch (e) {
          console.warn("[Stashpad] folder import failed", folder.path, e);
          failedNames.push(`${folder.name}/`);
        }
      }
      if (records.length > 0 || replaced.length > 0) this.announce(records, replaced, failedNames, replaceFolder);
      else if (failedNames.length) this.reportFailed(failedNames);
    } finally {
      this.draining = false;
      this.inDrain.clear();
      // 0.653.40: files dropped while this pass ran (or waited on a question)
      // had their timer fire into the `draining` check above and were stranded,
      // which also kept the loose-file sweep from running anywhere.
      if (this.drainTimer == null && (this.pending.size > 0 || this.pendingFolders.size > 0)) this.arm();
      if (declined.length) void this.adoptDeclined(declined); // now that nothing here owns them
    }
  }

  /** Markdown: archive the untouched original to `_archive/`, then create a
   *  Stashpad-shaped clone (frontmatter filled in) in the folder root. */
  /** 0.199.5: preserve an imported markdown file's ORIGINAL FILENAME by
   *  prepending it to the body as an H1 + blank line. Stashpad renames the
   *  clone to a slug of its first line, so before this the filename was
   *  simply lost. Skipped when the note already opens with an equivalent
   *  line (compared as slugs, so "My Note" matches "my-note"), and callers
   *  skip it for Stashpad-origin files (their filename is just slug+id, not
   *  user information). */
  private withTitleHeading(basename: string, body: string): string {
    const name = basename.trim();
    if (!name) return body;
    const firstLine = (body.split(/\r?\n/).find((l) => l.trim()) ?? "").trim().replace(/^#+\s*/, "");
    const same = (a: string, b: string): boolean => {
      const sa = bodyToSlug(a) || a.toLowerCase();
      const sb = bodyToSlug(b) || b.toLowerCase();
      return !!sa && sa === sb;
    };
    if (same(firstLine, name)) return body;
    return `# ${name}\n\n${body.replace(/^\n+/, "")}`;
  }

  /** 0.653.35 (review (n) r9 M4): the id and parent for each note file from the
   *  import inbox (see inbox-adopt.ts), by path. Files already moved up to the
   *  folder root; plain markdown (no id) isn't in the result. */
  private async inboxAdoption(files: TFile[]): Promise<Map<string, { id: string; parent: string }>> {
    const out = new Map<string, { id: string; parent: string }>();
    const byRoot = new Map<string, InboxNote[]>();
    for (const f of files) {
      if (f.extension !== "md") continue;
      let fm: Record<string, unknown>;
      try { fm = splitFrontmatter(await this.app.vault.read(f)).fm; } catch { continue; }
      const id = readId(fm.id);
      if (!id) continue;
      const root = f.parent?.path?.replace(/\/+$/, "") ?? "";
      (byRoot.get(root) ?? byRoot.set(root, []).get(root)!).push({ key: f.path, id, parent: readId(fm.parent) });
    }
    const dropped = new Set(files.map((f) => f.path));
    for (const [root, notes] of byRoot) {
      const live = new Map<string, string | null>();
      for (const c of this.app.vault.getFolderByPath(root)?.children ?? []) {
        if (!(c instanceof TFile) || c.extension !== "md" || dropped.has(c.path)) continue;
        const fm = this.app.metadataCache.getFileCache(c)?.frontmatter;
        // The name carries the id too, for a note the cache hasn't read yet.
        const id = readId(fm?.id) ?? parseIdFromFilename(c.basename);
        if (id) live.set(id, readId(fm?.parent));
      }
      const registry = this.claimRegistry(root);
      for (const [path, plan] of planInboxAdoption(notes, live, () => this.plugin.mintNoteId())) {
        registry.add(plan.id);
        out.set(path, plan);
      }
    }
    return out;
  }

  private async importMarkdown(file: TFile, adopt?: { id: string; parent: string }): Promise<ImportRecord | null> {
    const folder = file.parent!.path.replace(/\/+$/, "");
    const raw = await this.app.vault.read(file);
    const { fm, body } = splitForImport(raw);

    // 0.136.0: archive the original verbatim under the folder's own
    // archive/_imported/<date>/ (unique name). Date follows the user's
    // date-format preference, path-sanitized.
    const archiveDir = this.importedOriginalsDir(folder);
    await this.ensureFolder(archiveDir);
    const archivePath = await this.uniquePath(archiveDir, file.name);
    await this.move(file, archivePath);
    // 0.79.21: conflict guard — if the archive move didn't actually land,
    // ABORT before creating the clone. Otherwise we'd produce a clone while
    // the original is lost (the pre-0.79.10 .archive dot-folder failure).
    if (!(this.app.vault.getAbstractFileByPath(archivePath) instanceof TFile)) {
      throw new Error(`archive move failed for ${file.path} — import aborted to avoid data loss`);
    }

    // Build the clone's frontmatter: keep the user's non-reserved keys,
    // then stamp Stashpad's structural fields.
    const cloneFm: Record<string, any> = {};
    for (const [k, v] of Object.entries(fm)) {
      if (!RESERVED_FRONTMATTER.includes(k)) cloneFm[k] = v;
    }
    cloneFm.id = adopt?.id ?? this.plugin.mintNoteId();
    cloneFm.parent = adopt?.parent ?? ROOT_ID;
    // 0.79.21: preserve the original timestamps — don't stamp "now" over a
    // note that already has a created/modified (e.g. re-imported export).
    const t = this.preservedTimes(fm, file);
    cloneFm.created = t.created;
    if (t.modified) cloneFm.modified = t.modified;
    cloneFm.attachments = Array.isArray(fm.attachments) ? fm.attachments : [];
    // 0.88.0: RETAIN the source's authorship on import. `author`/`contributors`
    // are normally reserved/stripped, but an imported note should keep WHO
    // wrote it — the importer only becomes a contributor once they edit it.
    if (fm.author !== undefined) cloneFm.author = fm.author;
    if (fm.contributors !== undefined) cloneFm.contributors = fm.contributors;
    cloneFm.imported = true; // mark as imported (the "imported only" view filter)

    // 0.199.5: keep the filename as an H1 (unless Stashpad-origin — its
    // filename is just slug+id — or the note already opens with it).
    const finalBody = readId(fm.id) ? body : this.withTitleHeading(file.basename, body);
    const slug = bodyToSlug(finalBody) || file.basename;
    const notePath = await this.uniquePath(folder, buildFilename(slug, cloneFm.id, this.datePrefix(cloneFm.created)));
    await this.createNote(notePath, serializeNote(cloneFm, finalBody));
    return { kind: "md", folder, archivePath, notePath, originalName: file.name };
  }

  /** Non-markdown: move the file into `_attachments`, then create a note
   *  that links it (link in the body + path in `attachments` frontmatter).
   *  No embed — a custom embed comes later. */
  private async importOtherFile(file: TFile): Promise<ImportRecord | null> {
    const folder = file.parent!.path.replace(/\/+$/, "");
    const attachDir = `${folder}/_attachments`;
    await this.ensureFolder(attachDir);
    const attachmentPath = await this.uniquePath(attachDir, file.name);
    await this.move(file, attachmentPath);

    const title = file.basename;
    const id = this.plugin.mintNoteId();
    const fm: Record<string, any> = {
      id,
      parent: ROOT_ID,
      created: new Date().toISOString(),
      // 0.79.18: attachments stored as internal links (not plain text).
      attachments: [toAttachmentLink(attachmentPath)],
      imported: true, // 0.88.0: mark as imported (the "imported only" view filter)
    };
    // 0.79.18: embed the attachment (! prefix) so it previews inline.
    const body = `${title}\n\n![[${attachmentPath}]]\n`;
    const slug = bodyToSlug(title) || title;
    const notePath = await this.uniquePath(folder, buildFilename(slug, id, this.datePrefix(fm.created)));
    await this.createNote(notePath, serializeNote(fm, body));
    return { kind: "file", folder, attachmentPath, notePath, originalName: file.name };
  }

  /** Choose the created/modified to stamp on an imported note: prefer the
   *  source frontmatter's own values; else fall back to the file's
   *  filesystem ctime/mtime (usually survives a rename, far better than
   *  "now"); else, only as a last resort, now. */
  private preservedTimes(fm: Record<string, any>, file: TFile): { created: string; modified: string | null } {
    const valid = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && !Number.isNaN(Date.parse(v));
    const created = valid(fm.created) ? fm.created
      : (file.stat?.ctime ? new Date(file.stat.ctime).toISOString() : new Date().toISOString());
    const modified = valid(fm.modified) ? fm.modified
      : (file.stat?.mtime ? new Date(file.stat.mtime).toISOString() : null);
    return { created, modified };
  }

  /** All files anywhere under `folderPath` (recursive). */
  private filesUnder(folderPath: string): TFile[] {
    const prefix = folderPath.replace(/\/+$/, "") + "/";
    return this.app.vault.getFiles().filter((f) => f.path.startsWith(prefix));
  }

  /** Import a dropped folder by REBUILDING its hierarchy as a note tree:
   *  the folder becomes a parent note, each subfolder a nested parent note,
   *  and each file a child note (markdown → clone of its content; other →
   *  a note that links to the file). The ENTIRE original folder is moved to
   *  `_archive` first (no `_attachments` copying — non-md notes link to the
   *  archived file), so the original tree is preserved verbatim while the
   *  rebuilt note tree mirrors it. */
  private async importFolder(folder: TFolder): Promise<ImportRecord | null> {
    const root = folder.parent!.path.replace(/\/+$/, "");
    const name = folder.name;
    // Move the whole folder into archive/_imported/<date>/ first; we then
    // build notes by reading from its archived location, so non-md notes link
    // to the final (archived) path and md content is cloned from there.
    const archiveDir = this.importedOriginalsDir(root);
    await this.ensureFolder(archiveDir);
    const archivePath = await this.uniquePath(archiveDir, name);
    await this.move(folder, archivePath);
    const archived = this.app.vault.getAbstractFileByPath(archivePath);

    // 0.84.5: ids already present in the destination Stashpad, so a nested
    // note that's ALREADY a Stashpad note can keep its id (identity-preserving
    // adoption) unless that id would collide with an existing note — then it's
    // re-id'd as a copy. Seeded from disk-backed notes in `root`; ids we create
    // during this import are added as we go so the imported set is internally
    // collision-free too.
    const existingIds = new Set<string>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      // Live Stashpad notes are flat at the folder root — only those count as
      // "existing". Excludes the just-archived original (now under _archive/)
      // and anything in reserved subfolders, so an adopted note's own id isn't
      // mistaken for a collision against its archived copy.
      if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== root) continue;
      const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
      { const r = readId(id); if (r) existingIds.add(r); } // (n) r3 M1: all-digit ids too
    }
    // 0.653.20 (review (n) r4 M1): + ids another import into this folder took
    // moments ago (the metadata cache hasn't parsed those notes yet), and the
    // ids this one keeps go into the shared registry. Two copies of one folder
    // dropped together kept the same ids twice.
    const registry = this.claimRegistry(root);
    for (const r of registry) existingIds.add(r);
    const before = new Set(existingIds);
    const renames: string[] = []; // reserved-folder merge collisions (link risk)

    const notePaths: string[] = [];
    // Top parent note represents the dropped folder itself.
    const rootNoteId = await this.createFolderNote(root, name, ROOT_ID, notePaths, existingIds);
    try {
      if (archived instanceof TFolder) {
        await this.buildNotesFromArchive(archived, root, rootNoteId, notePaths, existingIds, renames);
      }
    } finally {
      for (const r of existingIds) if (!before.has(r)) registry.add(r);
    }
    // 0.84.5: warn if merging a pasted folder's reserved subfolders into the
    // destination's reserved folders had to rename on a name collision — a
    // renamed attachment can leave a note's ![[link]] pointing at the wrong
    // (pre-existing) file.
    if (renames.length) {
      notify(`Stashpad: ${renames.length} attachment name collision(s) renamed on import — check ![[links]] in the imported notes.`);
    }
    return { kind: "folder", folder: root, archivePath, notePaths, attachmentPaths: [], originalName: name };
  }

  /** Create a "parent note" for a folder (a titled Stashpad note under
   *  `parentId`). Returns its id so children can point at it. */
  private async createFolderNote(root: string, title: string, parentId: string, notePaths: string[], existingIds: Set<string>): Promise<string> {
    const id = this.plugin.mintNoteId();
    existingIds.add(id);
    const fm: Record<string, any> = {
      id, parent: parentId, created: new Date().toISOString(), attachments: [],
    };
    const slug = bodyToSlug(title) || title;
    const notePath = await this.uniquePath(root, buildFilename(slug, id, this.datePrefix(fm.created)));
    await this.createNote(notePath, serializeNote(fm, `${title}\n`));
    notePaths.push(notePath);
    return id;
  }

  /** Move the files of a reserved-named subfolder inside an imported folder
   *  (e.g. a pasted `_attachments/`) into the destination Stashpad's same-named
   *  reserved folder, preserving any sub-structure. Keeps original filenames;
   *  suffixes only on a true collision (recorded in `renames`, since a rename
   *  can break a note's ![[link]] to that file). 0.84.5. */
  private async mergeReservedFolder(src: TFolder, destDir: string, renames: string[], moved: Map<string, string>, key: string): Promise<void> {
    await this.ensureFolder(destDir);
    for (const child of [...src.children]) {
      if (child instanceof TFolder) {
        await this.mergeReservedFolder(child, `${destDir}/${child.name}`, renames, moved, `${key}/${child.name}`);
      } else if (child instanceof TFile) {
        let target = `${destDir}/${child.name}`;
        if (await this.app.vault.adapter.exists(target)) {
          target = await this.uniquePath(destDir, child.name);
          renames.push(`${child.name} → ${target.split("/").pop()}`);
        }
        const from = `${key}/${child.name}`; // before the move changes child.name
        await this.move(child, target);
        moved.set(from, target);
      }
    }
  }

  /** Walk an archived folder, creating child notes under `parentId`:
   *  reserved-named subfolders → merged into the destination reserved folder;
   *  other subfolders → nested parent notes (recursed); markdown → adopted
   *  (keeps a pre-existing Stashpad id) or cloned; other files → a linking note. */
  private async buildNotesFromArchive(archivedFolder: TFolder, root: string, parentId: string, notePaths: string[], existingIds: Set<string>, renames: string[], movedAbove: MovedFiles = new Map()): Promise<void> {
    // Phase 2 review (n) round 3 M3: a dropped copy of a Stashpad folder keeps
    // its nesting. Ids are assigned for every note at this level first, so a
    // note whose `parent` is another note dropped with it goes under that
    // note (under its new id, if it had to be re-id'd); before, every note
    // was put straight under the folder note.
    const mdPlan = new Map<TFile, { fm: Record<string, any>; body: string; incomingId: string | null; id: string; oldParent: string | null }>();
    const idMap = new Map<string, string>();   // incoming id → id in the destination
    for (const child of archivedFolder.children) {
      if (!(child instanceof TFile) || child.extension !== "md") continue;
      const { fm, body } = splitForImport(await this.app.vault.read(child));
      const incomingId = readId(fm.id); // (n) r3 M1
      const id = incomingId && !existingIds.has(incomingId) ? incomingId : this.plugin.mintNoteId();
      existingIds.add(id);
      this.claimRegistry(root).add(id); // 0.653.20: seen by a concurrent .stash import at once
      if (incomingId && !idMap.has(incomingId)) idMap.set(incomingId, id);
      mdPlan.set(child, { fm, body, incomingId, id, oldParent: readId(fm.parent) });
    }
    // A parent inside this batch only when following parents ends outside it
    // (a cycle in the dropped notes would otherwise detach them from the tree).
    const oldParentOf = new Map<string, string | null>();
    for (const pl of mdPlan.values()) if (pl.incomingId) oldParentOf.set(pl.incomingId, pl.oldParent);
    const parentFor = (pl: { oldParent: string | null; id: string }): string => {
      const target = pl.oldParent ? idMap.get(pl.oldParent) : undefined;
      if (!target || target === pl.id) return parentId;
      const seen = new Set<string>();
      for (let cur: string | null | undefined = pl.oldParent; cur && idMap.has(cur); cur = oldParentOf.get(cur)) {
        if (seen.has(cur)) return parentId;
        seen.add(cur);
      }
      return target;
    };
    // 0.653.26 (review (n) r6 M4): `archive` / `trash` are ordinary words. Only
    // a dropped STASHPAD folder (its notes carry ids) has machine-managed ones
    // to merge into the destination's; in a plain folder they're the user's
    // own folders, imported as notes like any other (they were moved into the
    // destination's archive/trash, out of reach of the import's Undo).
    const isStashpadFolder = [...mdPlan.values()].some((pl) => !!pl.incomingId);
    const mergeAsReserved = (name: string): boolean =>
      RESERVED_SUBFOLDERS.has(name) && (isStashpadFolder || (name !== "archive" && name !== "trash"));
    // 0.84.5: merge a pasted folder's own reserved subfolder into the
    // destination's — don't turn _attachments/_archive/etc. into notes.
    // 0.653.37 (review (n) r10 M3): before any note is written, and the notes'
    // links follow the files (they kept the old path: broken images).
    const moved = new Map<string, string>(movedAbove);
    for (const child of [...archivedFolder.children]) {
      if (child instanceof TFolder && mergeAsReserved(child.name)) {
        await this.mergeReservedFolder(child, `${root}/${child.name}`, renames, moved, child.name);
      }
    }
    const there = (p: string): boolean => this.app.vault.getAbstractFileByPath(p) instanceof TFile;
    for (const child of [...archivedFolder.children]) {
      if (child instanceof TFolder) {
        if (!mergeAsReserved(child.name)) {
          const childId = await this.createFolderNote(root, child.name, parentId, notePaths, existingIds);
          await this.buildNotesFromArchive(child, root, childId, notePaths, existingIds, renames, moved);
        }
      } else if (child instanceof TFile) {
        if (child.extension === "md") {
          const pl = mdPlan.get(child);
          if (!pl) continue;
          const { fm, body, incomingId, id } = pl;
          const cloneFm: Record<string, any> = {};
          for (const [k, v] of Object.entries(fm)) {
            if (!RESERVED_FRONTMATTER.includes(k)) cloneFm[k] = v;
          }
          // 0.84.5: identity-preserving adoption — if this is ALREADY a
          // Stashpad note (has an id) and that id is free in the destination,
          // keep it; otherwise (no id, or id-collision) mint a fresh one.
          cloneFm.id = id;
          cloneFm.parent = parentFor(pl);
          const t = this.preservedTimes(fm, child);
          cloneFm.created = t.created;
          if (t.modified) cloneFm.modified = t.modified;
          cloneFm.attachments = (Array.isArray(fm.attachments) ? fm.attachments as unknown[] : []).map((a) =>
            typeof a !== "string" ? a : a.includes("[[") ? remapMovedLinks(a, moved, there) : movedPathOf(a, moved, there) ?? a);
          // 0.199.5: same filename-preserving H1 as importMarkdown; skipped
          // for Stashpad-origin notes (incomingId — filename is slug+id).
          const own = remapMovedLinks(body, moved, there);
          const finalBody = incomingId ? own : this.withTitleHeading(child.basename, own);
          const slug = bodyToSlug(finalBody) || child.basename;
          const notePath = await this.uniquePath(root, buildFilename(slug, cloneFm.id, this.datePrefix(cloneFm.created)));
          await this.createNote(notePath, serializeNote(cloneFm, finalBody));
          notePaths.push(notePath);
        } else if (NON_NOTE_EXTENSIONS.has(child.extension)) {
          // 0.84.9: never turn a nested .edtz / .stash into a linking note —
          // leave it in the archived copy. .edtz must always be skipped.
          continue;
        } else {
          // Link the archived file (no _attachments copy).
          const id = this.plugin.mintNoteId();
          const fm: Record<string, any> = {
            id, parent: parentId, created: new Date().toISOString(),
            attachments: [toAttachmentLink(child.path)],
          };
          const body = `${child.basename}\n\n![[${child.path}]]\n`;
          const slug = bodyToSlug(child.basename) || child.basename;
          const notePath = await this.uniquePath(root, buildFilename(slug, id, this.datePrefix(fm.created)));
          await this.createNote(notePath, serializeNote(fm, body));
          notePaths.push(notePath);
        }
      }
    }
  }

  /** Note path(s) a record produced. */
  private recordNotePaths(r: ImportRecord): string[] {
    return r.kind === "folder" ? r.notePaths : [r.notePath];
  }

  /** Summary notification + an Undo that reverses the whole batch
   *  (including any notes replaced via the de-dupe "Replace existing"). */
  /** 0.653.16 (review (n) r2 M3): files that could not be imported. */
  private reportFailed(names: string[]): void {
    const list = names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");
    notify(`Couldn't import ${names.length} file${names.length === 1 ? "" : "s"}: ${list}. ${names.length === 1 ? "It was" : "They were"} left where you dropped ${names.length === 1 ? "it" : "them"} where possible; the developer console has the details.`, 0);
  }

  private announce(records: ImportRecord[], replaced: Array<{ path: string; content: string }> = [], failedNames: string[] = [], replaceFolder: string | null = null): void {
    // 0.653.16 (review (n) r2 M3): with every new import failed, the folder
    // comes from the replaced notes, so Undo can still bring them back.
    const folder = (records[0]?.folder) ?? replaceFolder ?? "";
    const n = records.length;
    const repNote = replaced.length ? `, replaced ${replaced.length}` : "";
    const failNote = failedNames.length ? ` ${failedNames.length} couldn't be imported (${failedNames.slice(0, 3).join(", ")}${failedNames.length > 3 ? ", …" : ""}).` : "";
    // Undo once, whether triggered by the button or Mod+Z — guard so a
    // double-fire (button + undo stack) is a no-op the second time.
    let undone = false;
    const doUndo = async () => { if (undone) return; undone = true; await this.undo(records, replaced); };
    // 0.79.10: persistent (duration 0) so the user can actually click
    // Undo — the prior toast auto-dismissed before they could react.
    this.plugin.notifications.show({
      message: `Imported ${n} file${n === 1 ? "" : "s"}${repNote} into \`${folder.split("/").pop()}\`.${failNote}`,
      kind: failedNames.length ? "warning" : "success",
      category: "import",
      duration: 0,
      folder,
      affectedPaths: records.flatMap((r) => this.recordNotePaths(r)),
      open: folder ? { folder, button: "Go to folder" } : undefined,
      actions: [{ label: "Undo import", onClick: () => void doUndo() }],
    });
    // Also put it on the folder's undo stack so Mod+Z / the undo command
    // reverses the import. Redo is a no-op (re-importing would need the
    // trashed clones' content; the persistent notice is the real path).
    if (folder) {
      this.plugin.getUndoStack(folder).push({
        label: `Import ${n} file${n === 1 ? "" : "s"}`,
        undo: async () => { await doUndo(); },
        redo: async () => { /* re-import not supported; drop the files again */ },
      });
    }
  }

  /** Reverse a batch: trash the created notes, restore each original (move
   *  the archived markdown / file / folder back), and recreate any notes
   *  that "Replace existing" removed. */
  private async undo(records: ImportRecord[], replaced: Array<{ path: string; content: string }> = []): Promise<void> {
    // 0.637.0 (blind review round 50): nothing goes back into a folder that
    // was made a secure folder since (or is being converted). The import's
    // notice stays on screen, and another folder's undo history can hold an
    // import whose "Replace existing" removed a note in it: undoing would
    // write that note, or move the imported original, back in as plain
    // text. Those parts are skipped and said; the rest is undone.
    const sealedFolders = new Set<string>();
    const intoSecure = (path: string): boolean => {
      const at = this.plugin.secureFolderOf(path);
      if (at) { sealedFolders.add(at); return true; }
      const parts = path.replace(/^\/+|\/+$/g, "").split("/");
      for (let i = parts.length; i > 0; i--) {
        const dir = parts.slice(0, i).join("/");
        if (isConverting(dir)) { sealedFolders.add(dir); return true; }
      }
      return false;
    };
    let skipped = 0;
    // Phase 2 review (n) round 3 M4: the Undo stays on screen, so by the time
    // it's clicked the person may have put notes under an imported one.
    // Those imported notes (and the imported notes above them) stay; only the
    // rest of the import is undone.
    const keep = this.importedNotesToKeep(records.flatMap((r) => this.recordNotePaths(r)));
    let kept = 0;
    for (const r of records) {
      if (intoSecure(r.folder)) { skipped++; continue; }
      if (r.kind !== "folder" && keep.has(r.notePath)) { kept++; continue; }
      try {
        if (r.kind === "md") {
          const note = this.app.vault.getAbstractFileByPath(r.notePath);
          if (note instanceof TFile) await trashVaultFile(this.app, note);
          const archived = this.app.vault.getAbstractFileByPath(r.archivePath);
          if (archived instanceof TFile) await this.restoreOriginal(archived, r.folder, r.originalName, r.inboxPath);
        } else if (r.kind === "file") {
          const note = this.app.vault.getAbstractFileByPath(r.notePath);
          if (note instanceof TFile) await trashVaultFile(this.app, note);
          const moved = this.app.vault.getAbstractFileByPath(r.attachmentPath);
          if (moved instanceof TFile) await this.restoreOriginal(moved, r.folder, r.originalName, r.inboxPath);
        } else {
          // folder: trash the created notes + copied attachments, then
          // move the archived folder back to the root.
          const keepHere = r.notePaths.filter((np) => keep.has(np));
          kept += keepHere.length;
          for (const np of r.notePaths) {
            if (keep.has(np)) continue;
            const n = this.app.vault.getAbstractFileByPath(np);
            if (n instanceof TFile) await trashVaultFile(this.app, n);
          }
          for (const ap of r.attachmentPaths) {
            const a = this.app.vault.getAbstractFileByPath(ap);
            if (a instanceof TFile) await trashVaultFile(this.app, a);
          }
          const archived = this.app.vault.getAbstractFileByPath(r.archivePath);
          // Part of it is still in use: the original stays archived, so the
          // kept notes aren't there twice.
          if (archived instanceof TFolder && !keepHere.length) {
            const back = await this.uniquePath(r.folder, r.originalName);
            this.suppress(back);
            this.leftAlone.add([back]);
            await this.move(archived, back);
          }
        }
      } catch (e) {
        console.warn("[Stashpad] import undo failed", r, e);
      }
    }
    // Recreate any notes that "Replace existing" removed.
    for (const rep of replaced) {
      if (intoSecure(rep.path)) { skipped++; continue; }
      try {
        if (!(await this.app.vault.adapter.exists(rep.path))) {
          markMadeHere(rep.path);
          await this.app.vault.create(rep.path, rep.content);
        }
      } catch (e) {
        console.warn("[Stashpad] import undo: couldn't restore replaced note", rep.path, e);
      }
    }
    const keptNote = kept ? ` ${kept} imported note${kept === 1 ? " has" : "s have"} notes you added under ${kept === 1 ? "it" : "them"} since, so ${kept === 1 ? "it was" : "they were"} kept.` : "";
    if (!skipped) { notify(`Undid import of ${records.length} file(s).${keptNote}`, kept ? 10000 : undefined); return; }
    const names = [...sealedFolders].map((x) => `“${x.split("/").pop() ?? x}”`).join(", ");
    notify(skipped === records.length + replaced.length
      ? `Nothing to undo: ${names} ${sealedFolders.size === 1 ? "is a secure folder now" : "are secure folders now"}.`
      : `Undid the import, except ${skipped} part${skipped === 1 ? "" : "s"} in ${names}, which ${sealedFolders.size === 1 ? "is a secure folder now" : "are secure folders now"} (left as ${skipped === 1 ? "it is" : "they are"}).`, 10000);
  }

  /** Undo: the untouched original back where it was dropped, and left alone there
   *  (0.653.43: the orphan fix stamped an id into it, the sweep imported it again). */
  private async restoreOriginal(file: TFile, folder: string, name: string, inboxPath?: string): Promise<void> {
    if (inboxPath && await this.returnToInbox(file, inboxPath)) return;
    const back = await this.uniquePath(folder, name);
    this.suppress(back);
    this.leftAlone.add([back]);
    await this.move(file, back);
  }

  /** 0.79.4 / 0.80.1: open the OS file picker, copy the chosen files into
   *  `folder`, then import them DIRECTLY (not via the watcher) so this works
   *  regardless of the auto-import toggle. Uses an <input type=file> so it
   *  works on desktop AND mobile (native file/photo picker). */
  pickFilesInto(folder: string): void {
    // 0.653.35 (review (n) r9 M1): as every other import, never into a secure
    // folder (this writes plain notes and files). Asked again once files are
    // picked: the mark can sync in while the picker is open.
    const refused = (): boolean => {
      if (!this.plugin.secureOrConvertingFolderOf(folder)) return false;
      notify(`“${folder.split("/").pop() || folder}” is a secure folder, so files can't be imported into it: they would be stored unencrypted.`, 8000);
      return true;
    };
    if (refused()) return;
    const input = activeDocument.createElement("input");
    input.type = "file";
    input.multiple = true;
    input.setCssStyles({ display: "none" });
    input.onchange = async () => {
      const picked = Array.from(input.files ?? []);
      input.remove();
      if (picked.length === 0 || refused()) return;
      // 1) write each picked file into the folder root (suppressed so the
      //    watcher, if armed, doesn't ALSO process it — we import below).
      const written: TFile[] = [];
      for (const file of picked) {
        try {
          const buf = await file.arrayBuffer();
          const dest = await this.uniquePath(folder, file.name);
          this.suppress(dest, 60000);
          await this.app.vault.createBinary(dest, buf);
          const tf = this.app.vault.getAbstractFileByPath(dest);
          if (tf instanceof TFile) written.push(tf);
        } catch (e) {
          console.warn("[Stashpad] file-picker write failed", file.name, e);
        }
      }
      if (written.length === 0) return;
      // 2) import the written files directly.
      await this.plugin.importLog.load();
      const records: ImportRecord[] = [];
      for (const f of written) {
        try {
          const size = f.stat?.size ?? null;
          const rec = f.extension === "md" ? await this.importMarkdown(f) : await this.importOtherFile(f);
          if (rec) {
            records.push(rec);
            this.plugin.importLog.append({
              ts: new Date().toISOString(), folder: rec.folder, kind: rec.kind,
              originalName: f.name, size, sourcePath: f.path,
              notePaths: rec.kind === "folder" ? rec.notePaths : [rec.notePath],
            });
          }
        } catch (e) {
          console.warn("[Stashpad] file-picker import failed", f.path, e);
        }
      }
      if (records.length > 0) this.announce(records, []);
    };
    document.body.appendChild(input);
    input.click();
  }

  /** 0.79.5: rebootstrap provision — import any pre-existing LOOSE files
   *  sitting directly in `folder`'s root (files that predate auto-import:
   *  not Stashpad notes, not in a reserved subfolder). Same handling as a
   *  drop (md → clone+archive; other → _attachments + linking note), and
   *  logged. No batch confirm — this is an explicit repair action. Returns
   *  the number imported. This is what lets us retire "Everything" mode:
   *  once loose files are swept into notes, there's nothing left for that
   *  mode to surface. */
  async importLooseFilesIn(folder: string, guard: SweepGuard & { auto?: boolean } = {}): Promise<number> {
    const root = folder.replace(/\/+$/, "");
    const candidates = this.app.vault.getFiles()
      .filter((f) => (f.parent?.path?.replace(/\/+$/, "") ?? "") === root && !guard.skip?.(f));
    const files: TFile[] = [], declined: TFile[] = [];
    for (const f of candidates) {
      if (guard.auto && this.leftAlone.has(f.path)) continue;
      if (await this.isStillImportable(f)) files.push(f);
      else declined.push(f);
    }
    // Only the manual command: the rebootstrap does its own frontmatter pass,
    // and the automatic sweep runs unasked over every folder.
    if (!guard.auto && !guard.made) await this.adoptDeclined(declined);
    if (guard.auto) this.leftAlone.prune(root, (p) => !!this.app.vault.getAbstractFileByPath(p));
    if (files.length === 0) return 0;
    await this.plugin.importLog.load();
    // 0.653.43 (review (n) r13 M1): a drop asks about a file that looks imported
    // before; the automatic sweep can't ask, so it leaves it and says so once.
    if (guard.auto) {
      const again = files.filter((f) => this.plugin.importLog.findDuplicate(f.name, f.stat?.size ?? null, root));
      if (again.length) {
        this.leftAlone.add(again.map((f) => f.path));
        files.splice(0, files.length, ...files.filter((f) => !again.includes(f)));
        this.plugin.notifications.show({
          message: `${again.length === 1 ? `“${again[0].name}” looks` : `${again.length} files look`} like something you've imported into \`${root.split("/").pop()}\` before, so ${again.length === 1 ? "it was" : "they were"} left in the folder. “Import loose files” brings ${again.length === 1 ? "it" : "them"} in.`,
          kind: "info", category: "import", folder: root,
        });
      }
    }
    let n = 0;
    for (const f of files) {
      try {
        const size = f.stat?.size ?? null;
        const rec = f.extension === "md" ? await this.importMarkdown(f) : await this.importOtherFile(f);
        if (rec) {
          n++;
          const notePaths = rec.kind === "folder" ? rec.notePaths : [rec.notePath];
          for (const p of notePaths) guard.made?.add(p);
          this.plugin.importLog.append({
            ts: new Date().toISOString(), folder: rec.folder, kind: rec.kind,
            originalName: f.name, size, sourcePath: f.path,
            notePaths,
          });
        }
      } catch (e) {
        console.warn("[Stashpad] loose-file import failed", f.path, e);
      }
    }
    return n;
  }

  /** 0.84.4: companion to importLooseFilesIn — convert top-level NON-reserved
   *  subfolders of `folder` into nested note trees via importFolder (folder →
   *  parent note under ROOT, contents recursed into children, original
   *  archived to _archive). Only the direct subfolders are enumerated here;
   *  importFolder recurses each subtree itself. Used by the manual
   *  "import loose files" command so a folder pasted in via Finder (which the
   *  live watcher's create event often misses) still gets converted. Returns
   *  the number of folders imported. No batch confirm — explicit action. */
  async importLooseFoldersIn(folder: string, guard: SweepGuard & { auto?: boolean } = {}): Promise<number> {
    const root = folder.replace(/\/+$/, "");
    const rootFolder = this.app.vault.getAbstractFileByPath(root);
    if (!(rootFolder instanceof TFolder)) return 0;
    // 0.604.1: a folder still arriving waits whole. Importing it would read
    // children that may be half written and then move the folder away.
    const skip = guard.skip;
    const stillArriving = (f: TFolder): boolean => !!skip && (skip(f)
      || f.children.some((c) => (c instanceof TFolder ? stillArriving(c) : skip(c))));
    const subs = rootFolder.children.filter(
      (c): c is TFolder => c instanceof TFolder && !this.isReservedSubfolder(c.name) && !stillArriving(c) && !this.refusesSecure(c)
        && !(guard.auto && this.leftAlone.has(c.path)),
    );
    if (subs.length === 0) return 0;
    await this.plugin.importLog.load();
    let n = 0;
    for (const sub of subs) {
      const sourcePath = sub.path;
      try {
        const rec = await this.importFolder(sub);
        if (rec && rec.kind === "folder") {
          n++;
          for (const p of rec.notePaths) guard.made?.add(p);
          this.plugin.importLog.append({
            ts: new Date().toISOString(), folder: rec.folder, kind: rec.kind,
            originalName: sub.name, size: null, sourcePath,
            notePaths: rec.notePaths,
          });
        }
      } catch (e) {
        console.warn("[Stashpad] loose-folder import failed", sourcePath, e);
      }
    }
    return n;
  }

  /** 0.84.8: top-level loose `.stash` files → imported via the dedicated stash
   *  path (NOT treated as a note — isEligiblePath excludes .stash). The live
   *  drop-watcher only catches `.stash` via Obsidian vault `create` events,
   *  which an external Finder/Explorer copy often doesn't fire — so this is the
   *  reliable manual fallback. Encrypted stashes prompt for the password
   *  (resolveStashBytes); decryption feeds the unchanged importStashZip. Source
   *  is trashed on success (left in place on cancel/failure). Returns count. */
  /** 0.84.12 (option C): encrypted .stash files found during an AUTOMATIC
   *  sweep are NOT decrypted inline (a background sweep must never pop a
   *  blocking password modal, least of all at startup). Their paths are parked
   *  here; the sweep surfaces a single non-blocking "N encrypted bundles
   *  waiting" notification with Import-now / snooze actions. The manual command
   *  ignores this (always prompts immediately). Cleared on plugin reload. */
  /** 0.653.21 (review (n) r5 H1): path → the Stashpad folder it imports INTO.
   *  A bundle dropped in `X/_imports` belongs to X; "Import now" took the
   *  bundle's own parent (`X/_imports`), so the id-clash and skip-unchanged
   *  checks ran against an empty folder and every note landed in X again
   *  under the same id. */
  private pendingEncryptedStashes = new Map<string, string>();
  /** While `Date.now() < this`, the sweep won't re-show the pending-encrypted
   *  notification (snooze). 0 = show on next sweep. */
  private encryptedNotifySnoozeUntil = 0;

  /** Encrypted bundles parked by auto sweeps and still on disk. */
  pendingEncryptedPaths(): string[] {
    for (const p of [...this.pendingEncryptedStashes.keys()]) {
      if (!(this.app.vault.getAbstractFileByPath(p) instanceof TFile)) this.pendingEncryptedStashes.delete(p);
    }
    return [...this.pendingEncryptedStashes.keys()];
  }
  /** 0.84.17: drop a path from the encrypted-waiting queue — called whenever
   *  ANY import path handles the file (e.g. the user manually imports a parked
   *  bundle via the import picker after choosing "Remind me later"), so the
   *  reminder never resurfaces an already-imported bundle. The notification also
   *  disk-checks via pendingEncryptedPaths(); this just keeps the in-memory set
   *  accurate immediately rather than relying on the lazy prune. */
  clearPendingEncrypted(path: string): void { this.pendingEncryptedStashes.delete(path); }
  shouldNotifyEncrypted(): boolean { return Date.now() >= this.encryptedNotifySnoozeUntil; }
  snoozeEncryptedNotify(ms: number): void { this.encryptedNotifySnoozeUntil = ms === Infinity ? Number.MAX_SAFE_INTEGER : Date.now() + ms; }

  /** 0.84.16: park an encrypted .stash the LIVE drop-watcher just saw, so it's
   *  surfaced via the same non-blocking notification as the sweep (no immediate
   *  modal). Returns true if newly added; the caller resets the snooze so a
   *  freshly-dropped file notifies right away even if a prior snooze is active. */
  parkEncrypted(path: string, destRoot: string): boolean {
    if (this.pendingEncryptedStashes.has(path)) return false;
    this.pendingEncryptedStashes.set(path, destRoot.replace(/\/+$/, ""));
    this.encryptedNotifySnoozeUntil = 0; // a brand-new arrival should surface now
    return true;
  }

  /** Import the encrypted bundles parked by auto sweeps / live drops, prompting
   *  for each password (user-initiated via the notification's "Import now"). The
   *  prompt offers "Remind me later"; choosing it (`onLater`) reschedules and
   *  stops the batch. Returns the count imported + whether the user rescheduled. */
  async importPendingEncrypted(): Promise<{ imported: number; rescheduled: boolean }> {
    let imported = 0;
    let rescheduled = false;
    for (const p of this.pendingEncryptedPaths()) {
      const file = this.app.vault.getAbstractFileByPath(p);
      if (!(file instanceof TFile)) continue;
      const root = this.pendingEncryptedStashes.get(p) ?? file.parent?.path?.replace(/\/+$/, "") ?? "";
      const ok = await this.importOneStash(file, root, this.liveRootIds(root), false, {
        allowLater: true,
        onLater: () => { rescheduled = true; this.snoozeEncryptedNotify(60 * 60 * 1000); },
      });
      if (ok) imported++;
      if (rescheduled) break;
    }
    return { imported, rescheduled };
  }

  /** Live-note ids flat at a folder root (so importStashZip renames id
   *  collisions). Excludes archived / reserved-subfolder copies. */
  private liveRootIds(root: string): Set<string> {
    const ids = new Set<string>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== root) continue;
      const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
      { const r = readId(id); if (r) ids.add(r); } // (n) r3 M1
    }
    return ids;
  }

  /** Import one .stash file into `root`. In `auto` mode an encrypted bundle is
   *  parked (no prompt) and returns false; a plain one imports. In manual mode
   *  encrypted bundles prompt for the password. Trashes the source on success.
   *  Returns true iff imported. */
  private async importOneStash(
    file: TFile, root: string, existingIds: Set<string>, auto: boolean,
    promptOpts: { allowLater?: boolean; onLater?: () => void } = {},
    made?: Set<string>,
  ): Promise<boolean> {
    const path = file.path; // moving the bundle aside changes file.path
    if (!this.claimStash(path)) return false;
    try { return await this.importOneStashClaimed(file, root, existingIds, auto, promptOpts, made); }
    finally { this.releaseStash(path); }
  }

  private async importOneStashClaimed(
    file: TFile, root: string, existingIds: Set<string>, auto: boolean,
    promptOpts: { allowLater?: boolean; onLater?: () => void },
    made?: Set<string>,
  ): Promise<boolean> {
    try {
      const rawBytes = new Uint8Array(await this.app.vault.readBinary(file));
      if (auto && isEncryptedStash(rawBytes)) {
        this.pendingEncryptedStashes.set(file.path, root); // defer — surfaced by the sweep
        return false;
      }
      // 0.85.4: try a passphrase remembered for this filename before prompting.
      const buf = await resolveStashBytes(this.app, rawBytes, { ...promptOpts, secretId: secretIdForStashName(file.basename) });
      if (!buf) return false; // cancelled / "remind me later" — leave the file
      const summary = await importStashZip(this.app, buf, root, existingIds, { stripReserved: true, skipUnchanged: true, claimInto: this.claimRegistry(root) });
      for (const p of summary.notePaths) made?.add(p); // 0.605.2
      // Merge any hex→name color aliases the bundle carried (e.g. from the web
      // importer) into the destination folder, so the names show in the color UI.
      if (summary.colorAliases) {
        for (const [hex, name] of Object.entries(summary.colorAliases)) {
          try { await this.plugin.setColorAlias(root, hex, name); } catch { /* non-fatal */ }
        }
      }
      // Phase 2 review (n) round 1: a bundle that imported only in part is
      // kept (moved aside with the reasons) instead of trashed, and says so.
      if (summary.warnings.length) await this.keepPartialImport(file, root, summary.warnings, summary.notesWritten);
      else try { await trashVaultFile(this.app, file); } catch { /* ignore */ }
      this.pendingEncryptedStashes.delete(file.path);
      try {
        await this.plugin.newLog().append({
          type: "stash_import",
          id: ROOT_ID,
          payload: {
            from: file.path, into: root,
            noteCount: summary.notesWritten,
            attachmentsWritten: summary.attachmentsWritten,
            collisionsRenamed: summary.collisionsRenamed,
            loose: true,
          },
        });
      } catch { /* ignore */ }
      return true;
    } catch (e) {
      console.warn("[Stashpad] loose .stash import failed", file.path, e);
      await this.quarantineFailedImport(file, root, e);
      return false;
    }
  }

  /** 0.268.5: move a bundle we could not read into `_failed-imports/`, with a
   *  note saying why.
   *
   *  A failure used to be left exactly where it was. That is right about not
   *  destroying it and wrong about everything else: it sits among your notes,
   *  it looks identical to a bundle that is merely waiting for a password, and
   *  the sweep finds it again on every pass and fails again, forever.
   *
   *  `_failed-imports` is a reserved subfolder, so the sweep stops seeing it.
   *  The file is MOVED rather than deleted, because we could not read it and
   *  therefore cannot know what it was worth.
   *
   *  Only genuine read and parse failures reach here. A cancelled password
   *  prompt returns earlier without throwing, so choosing "not now" never
   *  quarantines anything. */
  /** Phase 2 review (n) round 1: a `.stash` whose import skipped or failed
   *  some notes. The notes that did import stay; the bundle is moved to
   *  `_failed-imports/` with the reasons (never trashed, since it is the only
   *  copy of what didn't come across), and a warning names the count. Shared
   *  by the loose sweep, the drop-watcher and the Import command. */
  async keepPartialImport(file: TFile, root: string, warnings: string[], written: number): Promise<void> {
    const shown = warnings.slice(0, 5).join("; ") + (warnings.length > 5 ? `; and ${warnings.length - 5} more` : "");
    await this.quarantineFailedImport(file, root, new Error(
      `Imported ${written} note${written === 1 ? "" : "s"}, but ${warnings.length} problem${warnings.length === 1 ? "" : "s"}: ${shown}`,
    ), true);
    this.plugin.notifications.show({
      message: `Imported ${written} note${written === 1 ? "" : "s"} from ${file.name}, but ${warnings.length} item${warnings.length === 1 ? "" : "s"} could not be brought in. The bundle was kept in “_failed-imports” with the details.`,
      kind: "warning",
      category: "import",
      folder: root,
    });
  }

  /** True when some note in `folder` names `file`'s id as its parent. */
  /** Imported note paths to keep on undo: any with a child that this import
   *  didn't create, plus the imported notes above those. */
  importedNotesToKeep(paths: string[]): Set<string> {
    const batch = new Set(paths);
    const dirOf = (p: string): string => p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
    const key = (dir: string, id: string): string => `${dir}\u0000${id}`; // ids are per folder
    const idOf = new Map<string, string>();       // folder+id → imported path
    const parentOf = new Map<string, string>();   // imported path → parent id
    for (const p of paths) {
      const f = this.app.vault.getAbstractFileByPath(p);
      const fm = f instanceof TFile ? this.app.metadataCache.getFileCache(f)?.frontmatter : undefined;
      const id = readId(fm?.id);
      if (id) idOf.set(key(dirOf(p), id), p);
      const par = readId(fm?.parent);
      if (par) parentOf.set(p, par);
    }
    const keep = new Set<string>();
    if (!idOf.size) return keep;
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (batch.has(f.path)) continue;
      const par = readId(this.app.metadataCache.getFileCache(f)?.frontmatter?.parent);
      const dir = dirOf(f.path);
      let at = par ? idOf.get(key(dir, par)) : undefined;
      while (at && !keep.has(at)) {
        keep.add(at);
        const up = parentOf.get(at);
        at = up ? idOf.get(key(dir, up)) : undefined;
      }
    }
    return keep;
  }

  private hasChildrenIn(folder: string, file: TFile): boolean {
    const id = readId(this.app.metadataCache.getFileCache(file)?.frontmatter?.id);
    if (!id) return false;
    const prefix = `${folder}/`;
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (f === file || !f.path.startsWith(prefix)) continue;
      if (readId(this.app.metadataCache.getFileCache(f)?.frontmatter?.parent) === id) return true;
    }
    return false;
  }

  /** Returns where the bundle is now. */
  async quarantineFailedImport(file: TFile, root: string, err: unknown, partial = false): Promise<string> {
    try {
      const dir = root ? `${root}/_failed-imports` : "_failed-imports";
      if (!(this.app.vault.getAbstractFileByPath(dir) instanceof TFolder)) {
        await this.app.vault.createFolder(dir).catch(() => { /* raced or exists */ });
      }
      let dest = `${dir}/${file.name}`;
      for (let i = 2; this.app.vault.getAbstractFileByPath(dest); i++) {
        dest = `${dir}/${file.basename}-${i}.${file.extension}`;
      }
      await this.move(file, dest);
      // A sibling MARKDOWN file with real frontmatter, not a .txt.
      //
      // The trade-off, decided deliberately: `_failed-imports` is reserved to
      // STASHPAD, not to Obsidian, so a .md here does show up in the quick
      // switcher, search and the graph, where a .txt would have stayed quiet.
      // In exchange the record is queryable — `type: stashpad-failed-import`
      // gives a Base something to filter on, so "everything that failed to
      // import, when, and why" is a view rather than a folder you go and read.
      // A failure record with structured fields is worth more than a silent
      // one, and anyone who disagrees can exclude the folder in Obsidian's
      // own settings.
      //
      // NO `id` and NO `parent`, deliberately. Those two fields are what make
      // a file a Stashpad NOTE; without them this can never be adopted into
      // the tree, appear in the list, or be counted by folder discovery.
      const reason = err instanceof Error ? err.message : String(err);
      const noteName = dest.replace(/\.[^.]+$/, "") + ".error.md";
      // 0.532.0: the shared escape — an error message can carry a Windows path
      // (backslashes) or a newline, which the old quote-only escape broke on.
      const yaml = yamlQuote;
      await this.app.vault.create(noteName,
        [
          `---`,
          `type: stashpad-failed-import`,
          `file: ${yaml(file.name)}`,
          `folder: ${yaml(root)}`,
          `failedAt: ${new Date().toISOString()}`,
          `reason: ${yaml(reason)}`,
          `---`,
          ``,
          ...(partial ? [
            `# ${file.name} was only partly imported`,
            ``,
            `Some notes from this bundle could not be brought in, so the bundle`,
            `was kept here instead of being deleted. The notes that did import are`,
            `in **${root || "the folder above"}**.`,
            ``,
            `**What happened:** ${reason}`,
            ``,
            `Moving the \`.stash\` file back imports every note again, including`,
            `the ones already there (as renamed copies).`,
          ] : [
            `# Could not import ${file.name}`,
            ``,
            `Stashpad could not read this bundle, so it was moved here instead of`,
            `being imported. Nothing was deleted.`,
            ``,
            `**Reason:** ${reason}`,
            ``,
            `Move the \`.stash\` file back into **${root || "the folder above"}** to try`,
            `again, or delete both files if you no longer need it.`,
          ]),
        ].join("\n"),
      ).catch(() => { /* the move is what matters; the record is a courtesy */ });
    } catch (e2) {
      // Quarantine failing must never turn a failed import into a crash. The
      // file simply stays where it was, which is the old behaviour.
      console.warn("[Stashpad] could not quarantine a failed import", file.path, e2);
    }
    return file.path; // a rename updates it
  }

  /** 0.268.1: route a batch of DROPPED files.
   *
   *  The composer dropzone used to hand every file to the attachment path, so a
   *  `.stash` was written into `_attachments` and linked as a file. It was never
   *  imported, never prompted for a password, and could not be rescued later
   *  either, because `_attachments` is a reserved subfolder the sweep skips by
   *  design. Dropping the same bundle into the folder itself behaved completely
   *  differently, which is the worse kind of inconsistency: the surface inside
   *  the plugin was the one that did the wrong thing.
   *
   *  PARTITION FIRST, act second, so the caller can describe what happened in
   *  one sentence instead of narrating file by file:
   *    - plaintext bundle  -> imported now
   *    - encrypted bundle  -> staged and PARKED, never prompted inline
   *    - anything else     -> handed back to `attach`
   *
   *  Encrypted bundles deliberately do not prompt here. A drop is not consent to
   *  a password modal, least of all several in a row for a multi-file drop. They
   *  join the queue that already exists, and the user answers once, when they
   *  choose to.
   *
   *  Staging goes to the folder ROOT rather than `_attachments`, or the parked
   *  bundle would sit somewhere the importer refuses to look. */
  async routeDroppedFiles(
    files: File[],
    folder: string,
    attach: (f: File) => Promise<string | null>,
  ): Promise<{ imported: number; parked: number; attached: number; failed: number; links: string[] }> {
    const root = (folder || "").replace(/\/+$/, "");
    const out = { imported: 0, parked: 0, attached: 0, failed: 0, links: [] as string[] };
    const existingIds = this.liveRootIds(root);

    for (const f of files) {
      if (!/\.stash$/i.test(f.name)) {
        const link = await attach(f);
        if (link) { out.links.push(link); out.attached++; } else out.failed++;
        continue;
      }
      try {
        const bytes = new Uint8Array(await f.arrayBuffer());
        const staged = await this.stageBundle(root, f.name, bytes);
        if (!staged) { out.failed++; continue; }
        if (isEncryptedStash(bytes)) {
          this.parkEncrypted(staged.path, root);
          out.parked++;
          continue;
        }
        const ok = await this.importOneStash(staged, root, existingIds, false);
        if (ok) out.imported++; else out.failed++;
      } catch (e) {
        console.warn("[Stashpad] dropped .stash could not be routed", f.name, e);
        out.failed++;
      }
    }
    return out;
  }

  /** Write dropped bundle bytes into the folder root under a free name.
   *
   *  Suppressed first: the drop-watcher is listening for exactly this file
   *  appearing, and without it the watcher and this method would both try to
   *  import the same bundle. */
  private async stageBundle(root: string, name: string, bytes: Uint8Array): Promise<TFile | null> {
    const safe = name.replace(/[^\w.-]+/g, "_").replace(/\.stash$/i, "");
    let path = root ? `${root}/${safe}.stash` : `${safe}.stash`;
    for (let i = 2; this.app.vault.getAbstractFileByPath(path); i++) {
      path = root ? `${root}/${safe}-${i}.stash` : `${safe}-${i}.stash`;
    }
    this.suppress(path, 60000);
    await this.app.vault.createBinary(path, bytes.buffer as ArrayBuffer);
    const f = this.app.vault.getAbstractFileByPath(path);
    return f instanceof TFile ? f : null;
  }

  async importLooseStashesIn(folder: string, opts: { auto?: boolean } & SweepGuard = {}): Promise<number> {
    const root = folder.replace(/\/+$/, "");
    const stashes = this.app.vault.getFiles().filter(
      (f) => (f.parent?.path?.replace(/\/+$/, "") ?? "") === root && f.extension === STASH_EXT && !opts.skip?.(f),
    );
    if (stashes.length === 0) return 0;
    const existingIds = this.liveRootIds(root);
    let n = 0;
    for (const file of stashes) {
      if (await this.importOneStash(file, root, existingIds, !!opts.auto, {}, opts.made)) n++;
    }
    return n;
  }

  /** 0.84.7: single definition of "sweep all loose content in a folder" —
   *  top-level loose FILES → notes, top-level non-reserved SUBFOLDERS → nested
   *  note trees, and loose `.stash` files → stash-import. Both the manual
   *  "import loose files & folders" command and rebootstrap's provisioning step
   *  call this, so the import behavior (and any fix to it) stays in ONE place
   *  for both. Returns per-kind counts. */
  async importLooseInto(folder: string, opts: { auto?: boolean } & SweepGuard = {}): Promise<{ files: number; folders: number; stashes: number }> {
    // 0.618.0: nothing is imported into a secure folder before step 4 (rebootstrap,
    // the manual import and the periodic sweep all come through here).
    if (this.plugin.secureFolderOf(folder)) return { files: 0, folders: 0, stashes: 0 };
    // 0.653.26 (review (n) r6 M2): the periodic sweep waits for a drop import
    // that is pending or running (its dialog may be open); the next sweep
    // picks up whatever that import leaves.
    if (opts.auto && (this.draining || this.pending.size > 0 || this.pendingFolders.size > 0)) return { files: 0, folders: 0, stashes: 0 };
    // 0.653.29 (review (n) r7 M1): a manual sweep (the command, Rebootstrap)
    // waits for a running drop import (its dialog may be open), so the two
    // never import the same files. A queued one re-arms after the sweep.
    if (this.draining) {
      notify("Waiting for the import in progress to finish…");
      while (this.draining) await new Promise((r) => window.setTimeout(r, 250));
    }
    this.sweeping++;
    try {
      const files = await this.importLooseFilesIn(folder, opts);
      const folders = await this.importLooseFoldersIn(folder, opts);
      const stashes = await this.importLooseStashesIn(folder, opts);
      return { files, folders, stashes };
    } finally { this.sweeping--; }
  }

  /** Best default destination: the active Stashpad view's folder, else the
   *  first discovered folder, else null. */
  defaultDestination(): string | null {
    const active = this.plugin.lastActiveStashpadLeaf?.view as any;
    const f = active?.noteFolder as string | undefined;
    if (f && this.plugin.discoverStashpadFolders().includes(f)) return f;
    return this.plugin.discoverStashpadFolders()[0] ?? null;
  }

  // --- helpers ---

  private confirm(title: string, message: string, confirmText: string): Promise<boolean> {
    return new Promise((resolve) => {
      new ConfirmModal(this.app, title, message, confirmText, resolve).open();
    });
  }

  private dupChoice(message: string): Promise<"anyway" | "replace" | "skip"> {
    return new Promise((resolve) => {
      new ImportDupChoiceModal(this.app, message, resolve).open();
    });
  }

  private async ensureFolder(dir: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      try { if (!(await adapter.exists(cur))) await adapter.mkdir(cur); }
      catch (e) { if (!/already exists/i.test((e as Error).message)) throw e; }
    }
  }

  /** Return `dir/name`, suffixing the stem with -1, -2, … until free. */
  /** 0.580.0: date-time file-name prefix from the note's created stamp. */
  private datePrefix(created: unknown): string {
    return datePrefixFor(this.plugin.settings, createdMsOf(created) ?? Date.now());
  }

  private async uniquePath(dir: string, name: string): Promise<string> {
    const adapter = this.app.vault.adapter;
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    let candidate = `${dir}/${name}`;
    let i = 0;
    while (await adapter.exists(candidate)) {
      i += 1;
      candidate = `${dir}/${stem}-${i}${ext}`;
    }
    return candidate;
  }
}
