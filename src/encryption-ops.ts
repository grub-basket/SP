import { App, Notice, TFile } from "obsidian";
import { FolderKeystore, isKeystoreFile } from "./folder-keystore";
import { trashVaultFile } from "./trash";
import { historyFolderRefusal, lockCompanionExts, withEditHistory } from "./edit-history";
import { buildStashZip, importStashZip, importFromFileMap, splitFrontmatter, resolveNoteAttachmentFiles, ownDocumentsShown } from "./stash-package";
import { holdBackSet, writeGroup, readLockedEntries, removeGroupDir, removeIndexParts, groupDirOf, groupDirSharedWith, groupDirFor, partPath, sealRemainderIndex, splitTmpPath, sameBytes, isGroupIndex, groupIdOf, OLD_BUNDLES_DIR, STASHOLD_EXT, REMAINDER_ALWAYS, type GroupIndex } from "./locked-group";
import { encryptWithKey, decryptWithKey, isEncryptedStash } from "./stash-crypto";
import { inNoteTree, ROOT_ID, type StashpadId } from "./types";
import { dirOf, nestedStashpadOf, notesElsewhere, reachIn, rightIn, withoutShadowed, type ElsewhereKind, type StashpadNotes } from "./stashpad-notes";
import { inSecureFolder } from "./secure-write-guard";
import { newId, readId } from "./id-service";
import { heldBackParents, splitRejoin, pickRejoinTarget, rejoinWouldCycle, sameInstant, type NoteLink, type RejoinPair, type RejoinCandidate } from "./locked-rejoin";
import { OWN_BUNDLE_CAPS, unzipCapsProblem, unzipFiles, zipFiles } from "./zip";
import { safeFileName } from "./safe-filename";
import { titleFromBasename } from "./slug-service";
import { deriveCleanTitle } from "./alias-service";
import type { LockedAway } from "./lock-records";
import { fsCodeWords, fsErrorCode, fsLikeError } from "./fs-error-words";
import { writeOwnProps } from "./own-props-write";

/** In-vault locked-bundle extension (NOT `.stash` — `.stash` is an export to
 *  import; `.stashenc` is locked-in-place and must never auto-import). */
export const STASHENC_EXT = "stashenc";
/** Plaintext sidecar (`<blob>.stashmeta`) holding the placeholder metadata
 *  (parent/title/count/created/order). The durable source of truth for rendering
 *  the 🔒 stub in the right spot — survives a lost settings registry AND travels
 *  with the blob across devices. Never the note contents (those stay encrypted). */
export const STASHMETA_EXT = "stashmeta";
/** Plaintext trash-bundle extension — an UNENCRYPTED zip of a Stashpad subtree,
 *  parked in `<folder>/trash/` so a DEFAULT (encryption-off) delete is still
 *  recoverable from the Trash view. Same sidecar + restore shape as the encrypted
 *  `.stashenc` path, minus the crypto. Distinct ext so the encrypted-only
 *  listing/rotation code never picks these up. 0.145.0 */
export const STASHPACK_EXT = "stashpack";
export interface LockedMeta {
  v: number; parentId: string | null; title: string; count: number; created: string; rootId: string; prevSibling: string | null;
  /** 0.306.0 (encrypted-pins P1): per-note pin/task state surfaced from the
   *  bundled notes so pins + due tasks aren't silently lost behind the lock.
   *  Plaintext, so it rides the SAME hide-titles gate as `title`: when titles
   *  are hidden this is omitted entirely (the state still lives inside the
   *  encrypted blob). Absent on older bundles — readers treat it as optional. */
  items?: LockedItemState[];
  /** Fast filter: at least one surfaced item is pinned. */
  bundlePinned?: boolean;
  /** 0.653.48: every note in the bundle, so another device can tell which of its
   *  own version histories belong to a locked note (history-sweep.ts). Ids say
   *  nothing about the notes, so hidden titles don't leave them out. */
  ids?: string[];
  /** 0.713.0: this lock's own random mark, and the marks of the locked files that
   *  hung off its notes then. When its notes come back under new ids those files go
   *  along, and not another note's (locked-along.ts, lockedFollow). */
  mark?: string;
  under?: string[];
  /** 0.713.0: the parent the note inside still names, when `parentId` was changed
   *  since because that parent came back under a new id. */
  parentWas?: string;
}

/** 0.306.0: the subset of a locked note's frontmatter that is safe (per the
 *  hide-titles gate) to advertise in the PLAINTEXT sidecar. Never carries body,
 *  assignees, tags, or child titles. */
export interface LockedItemState {
  id: string;
  pinned?: boolean;
  pinnedAt?: number;
  /** "top" | "bottom" (legacy `true` == "top"). */
  listPinned?: string | boolean;
  task?: boolean;
  due?: string;
  completed?: boolean;
}
export function sidecarPath(blobPath: string): string { return blobPath.replace(/\.(stashenc|stashpack)$/, `.${STASHMETA_EXT}`); }
export async function readLockedMeta(app: App, blobPath: string): Promise<LockedMeta | null> {
  try { return JSON.parse(await app.vault.adapter.read(sidecarPath(blobPath))) as LockedMeta; }
  catch { return null; }
}
/** 0.713.0: StashImportOptions.parentNow, from the sidecar of a put-away note. */
function parentNow(m: { parentId: string | null; parentWas?: string } | null): { parentNow?: { was: string; now: string } } {
  const was = readId(m?.parentWas), now = readId(m?.parentId);
  return was && now && was !== now ? { parentNow: { was, now } } : {};
}

type PutHistory = (folder: string, id: string, raw: string) => Promise<string | null>;
/** 0.653.46 (review (p) r5 H1): the notes' version history while they're
 *  locked or sent to the encrypted trash. NoteHistoryStore is the real one. */
export interface LockHistory {
  takeForLock(folder: string, id: string): Promise<string | null>;
  removeLocked(folder: string, id: string): Promise<string[]>;
  endLock(folder: string, id: string): void;
}
const historyFolderOf = (f: TFile): string => f.path.slice(0, Math.max(0, f.path.lastIndexOf("/")));
/** Waits between the later tries of dropSidecarIds. */
const SIDECAR_LATER = [15_000, 60_000, 300_000, 900_000];
/** 0.653.50 (review (p) r7 M1): `ids` is what lets history-sweep.ts remove a
 *  note's versions, here too. Not for a note whose versions, or text, are still
 *  on the disk because they aren't in the locked file. */
async function dropSidecarIds(app: App, blobPath: string, notIn: ReadonlySet<string>, later?: readonly number[], file?: TFile): Promise<void> {
  const made = file?.stat.mtime;
  // 0.660.2 (review low L223): tried again when a sync app or a network drive
  // has the file for a moment. While the list is wrong, the next start removes
  // the versions that were kept and reported.
  const waits = later ?? [200, 800, 3200];
  for (let i = 0; ; i++) {
    if (later) {
      await new Promise((r) => window.setTimeout(r, waits[i]));
      // 0.675.1: renamed or moved meanwhile: the list went with it.
      blobPath = file?.path ?? blobPath;
      // Unlocked meanwhile: nothing to correct, and it mustn't come back.
      const now = app.vault.getAbstractFileByPath(blobPath);
      if (!now) return;
      // 0.676.0: nor when the note was locked again there since: that locked
      // file has its own list, right as it is.
      if (file && now !== file && now instanceof TFile && now.stat.mtime !== made) return;
    }
    const p = sidecarPath(blobPath);
    try {
      const m = JSON.parse(await app.vault.adapter.read(p)) as { ids?: string[] };
      if (!Array.isArray(m.ids)) return;
      m.ids = m.ids.filter((x) => !notIn.has(x));
      await app.vault.adapter.write(p, JSON.stringify(m));
      return;
    } catch (e) {
      if (i >= waits.length - (later ? 1 : 0)) {
        console.warn("[Stashpad] couldn't update a locked file's note list", e);
        // 0.675.0: on in the background, then the user hears of it.
        if (!later) {
          const blob = app.vault.getAbstractFileByPath(blobPath);
          void dropSidecarIds(app, blobPath, notIn, SIDECAR_LATER, blob instanceof TFile ? blob : undefined);
        }
        else new Notice(`Stashpad couldn't correct the note list of a locked file (${p}). Until it can, the version history kept for ${notIn.size === 1 ? "a note" : `${notIn.size} notes`} beside it may be removed the next time Obsidian starts.`, 0);
        return;
      }
      if (!later) await new Promise((r) => window.setTimeout(r, waits[i]));
    }
  }
}
/** Run `work` with the notes' history in hand, then remove the history of every
 *  note whose plain file went. What couldn't be removed joins `unpurged`. */
async function withHistory<R extends { unpurged: string[]; blobPath: string }>(
  app: App, notes: readonly { id: StashpadId; file: TFile }[], history: LockHistory | undefined, work: (byPath: Map<string, string>) => Promise<R>,
): Promise<R> {
  const at = notes.map((n) => ({ path: n.file.path, folder: historyFolderOf(n.file), id: String(n.id) })), byPath = new Map<string, string>();
  try {
    if (history) for (const n of at) { const h = await history.takeForLock(n.folder, n.id); if (h !== null) byPath.set(n.path, h); }
    const r = await work(byPath);
    if (!history) return r;
    const kept = new Set(r.unpurged), left: string[] = [], notIn = new Set<string>();
    for (const n of at) {
      const still = kept.has(n.path) ? [] : await history.removeLocked(n.folder, n.id);
      left.push(...still);
      if (still.length || kept.has(n.path)) notIn.add(n.id);
    }
    if (notIn.size) await dropSidecarIds(app, r.blobPath, notIn);
    if (left.length) console.warn("[Stashpad] couldn't remove a locked note's version history", left);
    return { ...r, unpurged: [...r.unpurged, ...left] };
  } finally {
    if (history) for (const n of at) history.endLock(n.folder, n.id);
  }
}

export interface LockResult {
  blobPath: string;
  noteCount: number;
  rootId: StashpadId;
  /** Parent id of the locked root, to anchor a placeholder later. */
  parentId: StashpadId | null;
  title: string;
  /** Root note's `created` — lets the placeholder slot back into list order. */
  created: string;
  /** Plaintext files that could NOT be removed (delete failed, or the file was
   *  edited after bundling). Non-empty = the lock succeeded but readable copies
   *  remain on disk — callers must warn the user loudly. */
  unpurged: string[];
  /** 0.678.1: canvases and bases the notes show, left as they are (readable). */
  stillReadable: string[];
  /** 0.710.3: notes that belong with it and weren't taken (`leaveElsewhere`). */
  left: SubtreeNode[];
  /** 0.692.3 (T3203): what really went, for clearing it from the record files. */
  away: LockedAway;
}

export interface SubtreeNode {
  id: StashpadId; file: TFile; parent: StashpadId | null; created: string;
  /** 0.710.1: in a Stashpad of its own inside the folder that was read: that one. */
  nestedIn?: string;
  /** 0.306.0: pin/task state carried out to the sidecar on lock (P1). */
  pinned?: boolean; pinnedAt?: number; listPinned?: string | boolean;
  task?: boolean; due?: string; completed?: boolean;
}

/** 0.517.9: one disk read of every note of the Stashpad `folder` — the scan
 *  `collectSubtree` used to repeat on every call, moved out. A caller
 *  collecting K roots in a loop reads this once and passes it to each
 *  `collectSubtree`, so a K-root copy/cut/paste/export reads the folder once
 *  instead of K times. Cleans the path itself: a raw path with a trailing slash
 *  would otherwise match zero files and silently collect nothing. The result is
 *  a point-in-time snapshot — only reuse it within ONE read-only pass (never
 *  across a trash/import, an undo/redo closure, or a later call).
 *  0.710.0 (N1): the notes in its plain subfolders too, which its list shows
 *  (stashpad-notes.ts). It read only those right in the folder, so a child in a
 *  subfolder was left behind by a move and stayed readable after a lock.
 *  `scope`: "stashpad" (default): one note per id, the one right in the folder
 *  first. "folder": only those right in it. A caller that mustn't miss a copy, or
 *  a note in a nested Stashpad, asks a FolderReader. */
export async function readFolderSubtreeNodes(app: App, folder: string, scope: "stashpad" | "folder" = "stashpad"): Promise<SubtreeNode[]> {
  const { own } = await new FolderReader(app, folder, { flat: scope === "folder" }).now();
  return withoutShadowed(folder, own);
}

/** 0.710.1: the notes of a Stashpad folder for ONE action: the check before it
 *  and every note it takes ask the same reader. Each `now()` reads only what
 *  changed since the last (by the file's time and size), so deleting ten notes
 *  reads the folder once, and a note put under the tenth meanwhile is still seen. */
export class FolderReader {
  private had = new Map<string, { mtime: number; size: number; node: SubtreeNode | null }>();
  /** `flat`: only the notes right in the folder. `parsed`: to show something, not to
   *  act on it: those right in the folder aren't read either when Obsidian knows them. */
  constructor(readonly app: App, readonly folder: string, private readonly how: { flat?: boolean; parsed?: boolean } = {}) {}

  async now(): Promise<StashpadNotes<SubtreeNode>> {
    const at = this.folder.replace(/\/+$/, "");
    const had = this.had;
    this.had = new Map();
    const nodes: SubtreeNode[] = [], homes = new Set<string>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const here = rightIn(at, f.path);
      if (!here && (this.how.flat || !inNoteTree(at, f.path) || inSecureFolder(f.path))) continue;
      const { mtime, size } = f.stat, was = had.get(f.path);
      let node: SubtreeNode | null;
      if (was && was.mtime === mtime && was.size === size) node = was.node;
      else {
        // Those right in the folder are what goes into a bundle: from disk. One
        // in a subfolder mostly isn't a note of this Stashpad at all.
        let fm = here && !this.how.parsed ? null : parsedFrontmatter(this.app, f);
        try { fm ??= splitFrontmatter(await this.app.vault.read(f)).fm; } catch { continue; }
        node = nodeOf(f, fm);
      }
      this.had.set(f.path, { mtime, size, node });
      if (!node) continue;
      nodes.push({ ...node, file: f });
      if (!here && node.id === ROOT_ID) homes.add(dirOf(f.path));
    }
    const own: SubtreeNode[] = [], below: SubtreeNode[] = [], nested: SubtreeNode[] = [];
    for (const n of nodes) {
      const home = nestedStashpadOf(at, n.file.path, homes);
      if (home !== null) nested.push({ ...n, nestedIn: home });
      else (rightIn(at, n.file.path) ? own : below).push(n);
    }
    return { own: [...own, ...below], nested };
  }
}

/** A file's properties as Obsidian has them parsed, or null when it must be read:
 *  the cache is behind after an edit or an import, and a note missed here would
 *  stay behind, readable. It isn't behind when what it parsed had the time and
 *  size the file has now, which is how Obsidian itself decides whether to parse a
 *  file again (and how Publish and Sync decide whether to use the cache). */
function parsedFrontmatter(app: App, f: TFile): Record<string, unknown> | null {
  const cache = app.metadataCache as typeof app.metadataCache & { getFileInfo?(path: string): { mtime: number; size: number } | undefined };
  const parsed = cache.getFileInfo?.(f.path);
  if (!parsed || parsed.mtime !== f.stat.mtime || parsed.size !== f.stat.size) return null;
  const c = cache.getFileCache(f);
  if (!c) return null;
  // A properties block it couldn't make sense of: look for ourselves.
  return c.frontmatter ?? (c.sections?.some((s) => s.type === "yaml") ? null : {});
}

function nodeOf(f: TFile, fm: Record<string, unknown>): SubtreeNode | null {
  // 0.527.1: readId: a bare all-digit id/parent (YAML number) is still an
  // id. With typeof it was skipped, so a lock left that note out of the
  // bundle (plaintext left behind) and its children looked parentless.
  const nodeId = readId(fm.id);
  // 0.648.0 (review round 1): an EMPTY id is no id either. It used to be
  // collected (and so bundled and purged by a lock), while the importer skips
  // a note without an id, so an unlock lost it for good.
  if (nodeId === null || nodeId === "") return null;
  return {
    id: nodeId, file: f,
    parent: readId(fm.parent),
    created: typeof fm.created === "string" ? fm.created : typeof fm.created === "number" ? String(fm.created) : "",
    // 0.306.0: capture pin/task state so lockSubtree can surface it (P1).
    pinned: fm.pinned === true || undefined,
    pinnedAt: typeof fm.pinnedAt === "number" ? fm.pinnedAt : undefined,
    listPinned: (typeof fm.listPinned === "string" || fm.listPinned === true) ? (fm.listPinned) : undefined,
    task: fm.task === true || undefined,
    due: typeof fm.due === "string" ? fm.due : (typeof fm.due === "number" ? new Date(fm.due).toISOString() : undefined),
    completed: fm.completed === true || undefined,
  };
}

/** Collect a note + all its descendants within `folder` by walking frontmatter
 *  `parent` links. Returns the root note and the rest, plus the root's parent.
 *  0.517.9: `inFolder` is an optional `readFolderSubtreeNodes(app, folder)` result
 *  for the SAME folder, read once by a multi-root caller's loop; omitted,
 *  the folder is read here exactly as before. Only read from, never mutated. */
export async function collectSubtree(app: App, folder: string, rootId: StashpadId, inFolder?: readonly SubtreeNode[]): Promise<{
  rootNote: SubtreeNode; descendants: SubtreeNode[]; parentId: StashpadId | null;
} | null> {
  const nodes = inFolder ?? await readFolderSubtreeNodes(app, folder);
  const root = nodes.find((n) => n.id === rootId);
  if (!root) return null;

  // BFS down the parent graph.
  const childrenOf = new Map<StashpadId, SubtreeNode[]>();
  for (const n of nodes) {
    if (!n.parent) continue;
    const arr = childrenOf.get(n.parent) ?? [];
    arr.push(n); childrenOf.set(n.parent, arr);
  }
  const descendants: SubtreeNode[] = [];
  const seen = new Set<StashpadId>([rootId]);
  let frontier = [rootId];
  while (frontier.length) {
    const next: StashpadId[] = [];
    for (const id of frontier) {
      for (const c of childrenOf.get(id) ?? []) {
        if (seen.has(c.id)) continue; // cycle guard
        seen.add(c.id); descendants.push(c); next.push(c.id);
      }
    }
    frontier = next;
  }
  return { rootNote: root, descendants, parentId: root.parent };
}

/** 0.710.0 (N1): some notes would be left behind: see notesElsewhere. Nothing has
 *  been written yet. */
export class NotesInSubfoldersError extends Error {
  constructor(readonly notes: readonly SubtreeNode[], readonly kind: ElsewhereKind) { super("Some of these notes are in a subfolder."); }
}

/** The notes that stop `rootIds` from being locked, deleted or moved, or null:
 *  asked for all of them before the first one goes. Reads nothing when no note
 *  is in a subfolder. `opts`: as notesElsewhere's. */
export async function stoppedBySubfolders(reader: FolderReader, rootIds: readonly StashpadId[], opts: { bundle: boolean; into?: string; nestedToo?: boolean }): Promise<NotesInSubfoldersError | null> {
  const { app, folder } = reader;
  if (!app.vault.getMarkdownFiles().some((f) => !rightIn(folder, f.path) && inNoteTree(folder, f.path))) return null;
  const e = notesElsewhere(folder, reachIn(folder, await reader.now())(rootIds), opts);
  return e ? new NotesInSubfoldersError(e.notes, rootIds.length > 1 && (e.kind === "itself" || e.kind === "under") ? "picked" : e.kind) : null;
}

/** A note and everything under it, for a bundle. Every file with one of their ids
 *  must be right in `folder` (else NotesInSubfoldersError). `leaveElsewhere`:
 *  take those right in it, for putting back what was locked before; `left` are the
 *  others. Only when the note itself isn't there is it refused too. */
async function collectForBundle(app: App, folder: string, rootId: StashpadId, reader?: FolderReader, leaveElsewhere = false): Promise<(NonNullable<Awaited<ReturnType<typeof collectSubtree>>> & { left: SubtreeNode[] }) | null> {
  const notes = await (reader ?? new FolderReader(app, folder)).now(), reach = reachIn(folder, notes)([rootId]);
  const elsewhere = notesElsewhere(folder, reach, { bundle: true });
  const sub = await collectSubtree(app, folder, rootId, notes.own.filter((n) => rightIn(folder, n.file.path)));
  if (elsewhere && (!leaveElsewhere || !sub)) throw new NotesInSubfoldersError(elsewhere.notes, elsewhere.kind);
  if (!sub) return null;
  const all = [sub.rootNote, ...sub.descendants], goes = new Set(all.map((n) => n.file.path)), ids = new Set(all.map((n) => n.id));
  // 0.711.0: also a second file of one that goes, right in the folder (a sync conflict).
  const beside = notes.own.filter((n) => ids.has(n.id) && rightIn(folder, n.file.path));
  return { ...sub, left: [...new Set([...reach.taken, ...reach.nested, ...reach.copies, ...reach.beyond, ...beside])].filter((n) => !goes.has(n.file.path)) };
}

/** 0.277.0: resolve a plaintext companion/sidecar file's siblings — a third-party
 *  plugin writes a history file next to the note/attachment (e.g. Edit History's
 *  `.edtz`). These ride inside the encrypted bundle and are purged alongside the
 *  owner so encryption doesn't leave its history readable on disk.
 *
 *  0.451.0: match BOTH naming conventions in the SAME folder, per configured ext:
 *    - `<file.name><ext>`      — Edit History et al. append after the FULL
 *      filename, so `Foo.md` → `Foo.md.edtz`, `diagram.svg` → `diagram.svg.edtz`.
 *      (The old code matched only `<basename><ext>` = `Foo.edtz`, which NEVER
 *      matched Edit History's real output — the note-companion feature silently
 *      caught nothing with the default `.edtz`.)
 *    - `<file.basename><ext>`  — plugins that drop the source extension first.
 *  Works for notes AND attachments (same-folder, owner-name-prefixed sidecar). */
export function companionFilesFor(app: App, file: TFile, exts: string[]): TFile[] {
  if (!exts?.length) return [];
  const parent = file.parent?.path ?? "";
  const dir = parent === "/" ? "" : parent;
  const out: TFile[] = [];
  const seen = new Set<string>();
  const stems = file.name === file.basename ? [file.name] : [file.name, file.basename];
  for (const raw of exts) {
    const ext = (raw ?? "").trim();
    if (!ext) continue;
    const withDot = ext.startsWith(".") ? ext : `.${ext}`;
    for (const stem of stems) {
      const path = dir ? `${dir}/${stem}${withDot}` : `${stem}${withDot}`;
      if (seen.has(path)) continue;
      seen.add(path);
      const af = app.vault.getAbstractFileByPath(path);
      if (af instanceof TFile) out.push(af);
    }
  }
  return out;
}

/** The notes and every file they show: what has companions of its own. */
export async function filesToEncrypt(app: App, notes: readonly { file: TFile }[]): Promise<string[]> {
  const out = new Set(notes.map((n) => n.file.path));
  for (const n of notes) for (const f of await resolveNoteAttachmentFiles(app, n.file)) out.add(f.path);
  return [...out];
}

/** withHistory, with the history Edit History has of them next to them too. */
async function withAllHistory<R extends { unpurged: string[]; blobPath: string }>(
  app: App, notes: readonly { id: StashpadId; file: TFile }[], history: LockHistory | undefined, work: (byPath: Map<string, string>) => Promise<R>,
): Promise<R> {
  return withEditHistory(app, () => filesToEncrypt(app, notes), () => withHistory(app, notes, history, work));
}

/** 0.451.0: gather every plaintext companion the subtree owns (notes AND their
 *  attachments — incl. embedded canvas/base) plus mtime baselines, in ONE walk so
 *  the three bundle builders (lock / delete-encrypt / delete-plaintext) stay in
 *  lockstep. The bundle set === the purge set: a companion bundled but not purged
 *  leaves the leak; one purged but not bundled loses the history.
 *
 *  Note companions are exclusive to their note by construction. Attachment
 *  companions carry their owning attachment's path so the purge can honor the
 *  SAME shared-attachment rule the attachment bytes get (a shared attachment stays
 *  plaintext, so its history must stay too). */
export async function gatherSubtreeCompanions(
  app: App, allNodes: { file: TFile }[], companionExts: string[],
): Promise<{
  companionsByPath: Map<string, TFile[]>;
  attachmentCompanionsByPath: Map<string, TFile[]>;
  noteCompanions: TFile[];
  attachmentCompanions: { file: TFile; attPath: string }[];
  mtimes: Map<string, number>;
}> {
  const companionsByPath = new Map<string, TFile[]>();
  const attachmentCompanionsByPath = new Map<string, TFile[]>();
  const noteCompanions: TFile[] = [];
  const attachmentCompanions: { file: TFile; attPath: string }[] = [];
  const mtimes = new Map<string, number>();
  const baseline = async (path: string): Promise<void> => {
    try { const st = await app.vault.adapter.stat(path); if (st) mtimes.set(path, st.mtime); } catch { /* no baseline */ }
  };
  const attSeen = new Set<string>(); // an attachment referenced by N notes → scan once
  // A companion path lands in exactly ONE list. Notes take precedence, so a rare
  // ambiguous basename sidecar (e.g. `x.edtz` claimable by both a `x.md` note and
  // an `x.svg` attachment) isn't bundled twice or double-deleted (a stale second
  // delete would spuriously report the already-gone file as still-readable).
  const claimed = new Set<string>();
  for (const n of allNodes) {
    await baseline(n.file.path);
    const comps = companionFilesFor(app, n.file, companionExts);
    const noteOwn: TFile[] = [];
    for (const cf of comps) {
      if (claimed.has(cf.path)) continue;
      claimed.add(cf.path);
      noteOwn.push(cf); noteCompanions.push(cf); await baseline(cf.path);
    }
    companionsByPath.set(n.file.path, noteOwn);
  }
  for (const n of allNodes) {
    for (const af of await resolveNoteAttachmentFiles(app, n.file)) {
      await baseline(af.path);
      if (attSeen.has(af.path)) continue;
      attSeen.add(af.path);
      const attOwn: TFile[] = [];
      for (const cf of companionFilesFor(app, af, companionExts)) {
        if (claimed.has(cf.path)) continue;
        claimed.add(cf.path);
        attOwn.push(cf); attachmentCompanions.push({ file: cf, attPath: af.path }); await baseline(cf.path);
      }
      if (attOwn.length) attachmentCompanionsByPath.set(af.path, attOwn);
    }
  }
  return { companionsByPath, attachmentCompanionsByPath, noteCompanions, attachmentCompanions, mtimes };
}

/** Reject a sidecar/dest folder that could escape the vault (sidecars are
 *  plaintext JSON anyone can edit — a tampered `originalFolder` of `../..` or
 *  an absolute/drive path must never become a write destination). Returns the
 *  cleaned folder, or null if it's unsafe/empty. */
function safeVaultFolder(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/\/+$/, "");
  if (!cleaned) return null;
  if (cleaned.startsWith("/") || cleaned.includes("\\") || /^[a-zA-Z]:/.test(cleaned)) return null;
  if (cleaned.split("/").some((seg) => seg === ".." || seg === ".")) return null;
  return cleaned;
}

/** Write the encrypted blob, then READ IT BACK and byte-compare — the in-memory
 *  round-trip proves the encryption, but only this proves the bytes that landed
 *  on disk (network drives / sync clients can truncate or corrupt a write, and
 *  we permanently delete the plaintext right after). Removes a bad blob and
 *  throws so no plaintext is touched. */
/** Read a file an operation is about to open or bundle. A failure says
 *  which kind of file without its name or path (fourth fix review of round
 *  2: the raw error reached "Couldn't restore: …" whole). */
async function readQuiet(app: App, path: string, what: string, outcome: string): Promise<ArrayBuffer> {
  try { return await app.vault.adapter.readBinary(path); }
  catch (e) {
    console.warn(`[Stashpad] couldn't read ${what}`, path, e);
    throw new Error(`Couldn't read ${what}${fsCodeWords(e)}. ${outcome}`);
  }
}

async function writeBlobVerified(app: App, blobPath: string, blob: Uint8Array): Promise<void> {
  // Fifth fix review of round 2: the raw error names the locked file's path
  // (its title, with titles shown): to the console, the code to the notice.
  // Every caller picks a path nothing is at; a partial file is removed only
  // when nothing was there before the write.
  let existed = true;
  try { existed = await app.vault.adapter.exists(blobPath); } catch { /* keep: never remove */ }
  try { await app.vault.adapter.writeBinary(blobPath, blob as unknown as ArrayBuffer); }
  catch (e) {
    console.warn("[Stashpad] couldn't write the encrypted file", blobPath, e);
    try { if (!existed && await app.vault.adapter.exists(blobPath)) await app.vault.adapter.remove(blobPath); } catch { /* a partial file stays; nothing was deleted */ }
    throw new Error(`Couldn't write the encrypted file${fsCodeWords(e) || " (disk full, or a name this system won't accept?)"}. Nothing was deleted.`);
  }
  let onDisk: Uint8Array;
  try { onDisk = new Uint8Array(await app.vault.adapter.readBinary(blobPath)); }
  catch (e) { console.warn("[Stashpad] couldn't read back the encrypted file", blobPath, e); throw new Error(`Couldn't read back the encrypted file to verify it${fsCodeWords(e)}. Nothing was deleted.`); }
  let ok = onDisk.length === blob.length;
  if (ok) for (let i = 0; i < blob.length; i++) { if (onDisk[i] !== blob[i]) { ok = false; break; } }
  if (!ok) {
    try { await app.vault.adapter.remove(blobPath); } catch { /* leave the bad blob; plaintext is intact */ }
    throw new Error("The encrypted file on disk doesn't match what was written (bad write?). Nothing was deleted.");
  }
}

function titleFromFile(file: TFile): string {
  return titleFromBasename(file.basename).trim() || file.basename;
}
function safeBlobBase(title: string): string {
  return safeFileName(title, { max: 60, fallback: "locked" });
}

/** PERMANENTLY delete a subtree's plaintext: the note files AND the attachments
 *  referenced ONLY by this subtree (shared ones are kept). The encrypted blob is
 *  the recoverable copy. We use `vault.delete`, NOT trashFile/trash — those honor
 *  the user's "Deleted files" setting and would leave a readable plaintext copy in
 *  the system trash OR the vault's `.trash/` (which can sync), defeating the
 *  encryption. Exclusivity is computed from the live `resolvedLinks` graph BEFORE
 *  anything is deleted (it needs the notes present). Shared by lock + delete-encrypt.
 *
 *  `mtimes` is each note's mtime captured when the bundle was BUILT: a file
 *  edited in the window between bundling and this purge (other pane, coworker
 *  on a shared drive, sync client) is NOT deleted — the blob holds the stale
 *  content and deleting would destroy the newer edit irreversibly. Skipped and
 *  failed deletions are returned so callers can warn loudly: a file we report
 *  as "locked" but couldn't remove is still readable plaintext on disk.
 *
 *  0.516.0 INVARIANT: purge set ⊆ bundle set. The attachment candidates are
 *  re-resolved from the LIVE notes here (exclusivity needs the current link
 *  graph), so an attachment embedded AFTER the bundle was built (other pane,
 *  coworker on a share, sync) used to show up with no mtime baseline, fall
 *  through the guard, and get `vault.delete`d — permanently, while not in the
 *  blob. Now an attachment is deleted only if the builder WROTE it
 *  (`bundledAttachmentPaths`) AND gather baselined it (`mtimes`, so the change
 *  guard can vouch the bytes on disk are the bundled ones). Anything else is kept
 *  and reported in `unpurged`; its companions follow it. A normal lock/delete is
 *  unchanged: gather baselines every attachment it resolves and the builder
 *  bundles the same set, so every candidate passes both tests. */
/** 0.637.0: the same purge for Convert to secure folder (secure-convert-run.ts),
 *  which bundles the folder's plain notes the way Lock does, then removes them
 *  once the folder has switched. Same rules, nothing loosened. */
export function purgeBundledPlaintext(
  app: App, all: { file: TFile }[], mtimes: Map<string, number> | undefined, companions: TFile[],
  attachmentCompanions: { file: TFile; attPath: string }[], bundledAttachmentPaths: Set<string> | undefined,
  /** Blind review round 56: note companion path → its note's path. */
  companionOwner?: ReadonlyMap<string, string>,
  /** 0.662.0: the folder being converted. Attached files OUTSIDE it go where
   *  deleted files go, not for good: another note's link to one may not be
   *  known yet (the sweep after this has the same rule). */
  folder?: string,
): Promise<{ unpurged: string[]; trashed: number }> {
  // Blind review round 9: the folder is secure by now, so the purge's
  // warnings carry no file path (a note's file name is its title).
  return purgeSubtreePlaintext(app, all, mtimes, companions, attachmentCompanions, bundledAttachmentPaths, true, true, companionOwner, folder);
}
async function purgeSubtreePlaintext(
  app: App, all: { file: TFile }[], mtimes?: Map<string, number>,
  /** 0.277.0: plaintext companion sidecars (already bundled into the blob) to
   *  delete alongside the notes. Companions are exclusive to their note by
   *  construction (basename-matched), so no shared-attachment check applies —
   *  but the same mid-op edit guard does (skip a companion changed since it was
   *  bundled; its newer bytes aren't in the blob). */
  companions: TFile[] = [],
  /** 0.451.0: companions of the subtree's attachments. Purged with the SAME
   *  shared-attachment rule as the attachment bytes — a companion of an attachment
   *  we KEEP (because an external note also links it) must stay plaintext too, or
   *  we'd destroy the still-present file's history. */
  attachmentCompanions: { file: TFile; attPath: string }[] = [],
  /** 0.516.0: vault paths of the attachments the bundle builder actually wrote
   *  (`ExportInput.bundledAttachmentPaths`). See the invariant above. */
  bundledAttachmentPaths?: Set<string>,
  /** 0.637.0: log the warnings without paths or error details (Convert to
   *  secure folder runs this after the folder has switched). */
  quiet = false,
  /** 0.637.0 (Convert to secure folder, blind review round 29): a note or
   *  companion with no baseline at its CURRENT path (the folder was renamed
   *  meanwhile, so the paths moved), or whose time can't be read, is kept,
   *  never deleted unchecked. Round 32: attachments and their companions too. */
  strict = false,
  /** 0.637.0 (round 56): with `strict`, note companion path → its note's
   *  path: a companion (Edit History) of a note kept below stays with it. */
  companionOwner?: ReadonlyMap<string, string>,
  /** 0.662.0: see purgeBundledPlaintext. Absent (Lock): everything goes for
   *  good, as ever: the point is that no readable copy stays. */
  trashOutside?: string,
): Promise<{ unpurged: string[]; trashed: number }> {
  let trashed = 0;
  const removeAttached = async (x: TFile): Promise<void> => {
    if (trashOutside === undefined || x.path.startsWith(`${trashOutside}/`)) { await app.vault.delete(x); return; }
    await trashVaultFile(app, x);
    trashed++;
  };
  const warn = (msg: string, ...rest: unknown[]): void => { if (quiet) console.warn(msg); else console.warn(msg, ...rest); };
  // 0.516.0: membership test for attachments (and, via their owner, attachment
  // companions). Each half is skipped only when its source wasn't supplied; every
  // caller supplies both, and a caller that forgot the bundle set still gets the
  // baseline half (gather baselines exactly what it saw before the bundle read).
  const inBundle = (path: string): boolean =>
    (!bundledAttachmentPaths || bundledAttachmentPaths.has(path)) && (!mtimes || mtimes.has(path));
  const subtreePaths = new Set(all.map((n) => n.file.path));
  const subtreeAtts = new Map<string, TFile>();
  for (const n of all) {
    for (const af of await resolveNoteAttachmentFiles(app, n.file)) subtreeAtts.set(af.path, af);
  }
  const sharedExternally = new Set<string>();
  const resolved = app.metadataCache.resolvedLinks ?? {};
  for (const notePath of Object.keys(resolved)) {
    if (subtreePaths.has(notePath)) continue; // a subtree note referencing it isn't "shared"
    for (const target of Object.keys(resolved[notePath] ?? {})) {
      if (subtreeAtts.has(target)) sharedExternally.add(target);
    }
  }
  const unpurged: string[] = [];
  for (const n of all) {
    const baseline = mtimes?.get(n.file.path);
    if (strict && mtimes && baseline == null) { warn("[Stashpad] note moved since it was bundled — keeping plaintext", n.file.path); unpurged.push(n.file.path); continue; }
    if (baseline != null) {
      try {
        const st = await app.vault.adapter.stat(n.file.path);
        if (st && st.mtime !== baseline) {
          warn("[Stashpad] note changed since it was bundled — keeping plaintext", n.file.path);
          unpurged.push(n.file.path);
          continue;
        }
        if (strict && !st) { unpurged.push(n.file.path); continue; }
      } catch { if (strict) { unpurged.push(n.file.path); continue; } /* stat failed — fall through and let delete try */ }
    }
    try { await app.vault.delete(n.file); }
    catch (e) { warn("[Stashpad] couldn't delete plaintext note", n.file.path, e); unpurged.push(n.file.path); }
  }
  // 0.637.0 (Convert to secure folder, blind review round 51): a note kept
  // above (changed since it was bundled, unreadable, or not removable) is
  // still a plain note using its attached files: they stay with it, as for a
  // note outside the subtree (moved out, it would otherwise lose them).
  // Only for the strict purge, so Lock is unchanged.
  const keptNotes = new Set(strict ? unpurged : []);
  if (strict) {
    for (const n of all) {
      if (!keptNotes.has(n.file.path)) continue;
      for (const target of Object.keys(resolved[n.file.path] ?? {})) if (subtreeAtts.has(target)) sharedExternally.add(target);
      try { for (const af of await resolveNoteAttachmentFiles(app, n.file)) if (subtreeAtts.has(af.path)) sharedExternally.add(af.path); }
      catch { /* its cached links above are used */ }
    }
  }
  for (const [path, af] of subtreeAtts) {
    if (sharedExternally.has(path)) continue;
    // 0.516.0: not in the bundle (embedded after it was built, or never
    // baselined) — deleting it would be permanent with no copy in the blob.
    if (!inBundle(path)) {
      warn("[Stashpad] attachment isn't in the bundle (embedded after it was built) — keeping plaintext", path);
      unpurged.push(path);
      continue;
    }
    // Same mid-lock-edit guard as notes: if the attachment changed since it was
    // baselined (re-pasted image, sync write) its newer bytes aren't in the blob
    // — keep the plaintext rather than destroy the newer copy. (0.140.8)
    const baseline = mtimes?.get(path);
    if (strict && mtimes && baseline == null) { unpurged.push(path); continue; }   // round 32: see `strict`
    if (baseline != null) {
      try {
        const st = await app.vault.adapter.stat(path);
        if (st && st.mtime !== baseline) {
          warn("[Stashpad] attachment changed since it was bundled — keeping plaintext", path);
          unpurged.push(path);
          continue;
        }
        if (strict && !st) { unpurged.push(path); continue; }
      } catch { if (strict) { unpurged.push(path); continue; } /* stat failed — fall through and let delete try */ }
    }
    try { await removeAttached(af); }
    catch (e) { warn("[Stashpad] couldn't delete exclusive attachment", path, e); unpurged.push(path); }
  }
  // Companion sidecars: same mid-op edit guard, then permanent delete (the blob
  // holds the recoverable copy). A companion we can't remove is still readable
  // plaintext, so it's reported as unpurged like any other. EXCEPTION (0.451.0):
  // if it's ALREADY gone, that's success not failure — the history plugin itself
  // (Edit History) deletes its `.edtz` as a side effect of the note delete above,
  // so it's frequently gone before we get here; reporting it unpurged would wrongly
  // claim readable plaintext remains.
  for (const cf of companions) {
    // 0.637.0 (round 56): a kept note (strict purge) keeps its own history:
    // a newer copy of it may still be on its way from another device.
    const owner = strict ? companionOwner?.get(cf.path) : undefined;
    if (owner && keptNotes.has(owner)) continue;
    if (!(await app.vault.adapter.exists(cf.path))) continue; // already removed = purged
    const baseline = mtimes?.get(cf.path);
    if (strict && mtimes && baseline == null) { unpurged.push(cf.path); continue; }   // round 29: see `strict`
    if (baseline != null) {
      try {
        const st = await app.vault.adapter.stat(cf.path);
        if (st && st.mtime !== baseline) {
          warn("[Stashpad] companion changed since it was bundled — keeping plaintext", cf.path);
          unpurged.push(cf.path);
          continue;
        }
        if (strict && !st) { unpurged.push(cf.path); continue; }
      } catch { if (strict) { unpurged.push(cf.path); continue; } /* stat failed — fall through and let delete try */ }
    }
    try { await app.vault.delete(cf); }
    catch (e) {
      // Lost a race with the history plugin between the exists check and here? If
      // it's gone now, it's purged; only a still-present file is a real leak.
      if (await app.vault.adapter.exists(cf.path)) { warn("[Stashpad] couldn't delete companion sidecar", cf.path, e); unpurged.push(cf.path); }
    }
  }
  // 0.451.0: attachment companions — skip those whose attachment is shared with an
  // external note (that attachment stays plaintext, so its history must too),
  // otherwise same mid-op edit guard + permanent delete.
  for (const { file: cf, attPath } of attachmentCompanions) {
    if (sharedExternally.has(attPath)) continue;
    if (!(await app.vault.adapter.exists(cf.path))) continue; // already removed = purged
    // 0.516.0: these come from gather, but the builder bundles them only when it
    // bundles their attachment — an embed removed between gather and the bundle
    // read leaves the companion OUT of the blob. Follow the owner's membership.
    if (!inBundle(attPath)) {
      warn("[Stashpad] attachment companion's attachment isn't in the bundle — keeping plaintext", cf.path);
      unpurged.push(cf.path);
      continue;
    }
    const baseline = mtimes?.get(cf.path);
    if (strict && mtimes && baseline == null) { unpurged.push(cf.path); continue; }   // round 32: see `strict`
    if (baseline != null) {
      try {
        const st = await app.vault.adapter.stat(cf.path);
        if (st && st.mtime !== baseline) {
          warn("[Stashpad] attachment companion changed since it was bundled — keeping plaintext", cf.path);
          unpurged.push(cf.path);
          continue;
        }
        if (strict && !st) { unpurged.push(cf.path); continue; }
      } catch { if (strict) { unpurged.push(cf.path); continue; } /* stat failed — fall through and let delete try */ }
    }
    try { await removeAttached(cf); }
    catch (e) {
      if (await app.vault.adapter.exists(cf.path)) { warn("[Stashpad] couldn't delete attachment companion", cf.path, e); unpurged.push(cf.path); }
    }
  }
  return { unpurged, trashed };
}

/** 0.648.0 (review round 1): refuse, before anything is written or removed,
 *  a bundle that unzipFiles would refuse to open again (the decompression-bomb
 *  caps): it would become the only copy of what it holds. */
function assertZipReopens(zip: Uint8Array, verb: "lock" | "delete" | "encrypt"): void {
  const problem = unzipCapsProblem(zip);
  if (problem) throw new Error(`Too big to ${verb}: ${problem}, so it couldn't be opened again. Nothing was changed.`);
}

/** 0.678.1: canvases and bases these notes show that stay as they are. */
async function documentsLeftReadable(app: App, nodes: { file: TFile }[]): Promise<string[]> {
  const out = new Set<string>();
  for (const n of nodes) for (const p of await ownDocumentsShown(app, n.file)) out.add(p);
  return [...out];
}

/** Lock a subtree into one `.stashenc` bundle, encrypted with `dek`. RAM-first:
 *  build + encrypt in memory, write the blob, **verify it round-trips**, and only
 *  THEN trash the plaintext note files. Returns info for a placeholder. */
export async function lockSubtree(
  app: App, folder: string, rootId: StashpadId, dek: Uint8Array, prevSibling: StashpadId | null = null,
  hideTitle = false, blobFolder?: string, companionExts: string[] = [],
  /** 0.636.0: write a split locked subtree (one sealed file per note,
   *  locked-group.ts) instead of one `.stashenc` bundle. */
  lockOpts: { split?: boolean; history?: LockHistory; /** See collectForBundle. */ leaveElsewhere?: boolean; /** The action's, when it takes several notes. */ reader?: FolderReader; /** 0.713.0: see LockedMeta.under. */ marksUnder?: (ids: ReadonlySet<string>) => Promise<string[]> } = {},
): Promise<LockResult> {
  const sub = await collectForBundle(app, folder, rootId, lockOpts.reader, lockOpts.leaveElsewhere);
  if (!sub) throw new Error("Couldn't find that note to lock.");
  const all = [sub.rootNote, ...sub.descendants];
  const r = await withAllHistory(app, all, lockOpts.history, (historyByPath) =>
    lockCollected(app, folder, rootId, dek, prevSibling, hideTitle, blobFolder, lockCompanionExts(app, companionExts), lockOpts, sub, historyByPath));
  return { ...r, left: sub.left };
}
async function lockCollected(
  app: App, folder: string, rootId: StashpadId, dek: Uint8Array, prevSibling: StashpadId | null, hideTitle: boolean,
  blobFolder: string | undefined, companionExts: string[], lockOpts: { split?: boolean; marksUnder?: (ids: ReadonlySet<string>) => Promise<string[]> },
  sub: NonNullable<Awaited<ReturnType<typeof collectSubtree>>>, historyByPath: ReadonlyMap<string, string>,
): Promise<Omit<LockResult, "left">> {
  const { rootNote, descendants, parentId } = sub;

  // Baseline mtimes BEFORE bundling — purge skips any file edited after this
  // point (its newer content isn't in the blob and must not be destroyed).
  const allNodes = [rootNote, ...descendants];
  const stillReadable = await documentsLeftReadable(app, allNodes);
  // 0.277.0/0.451.0: resolve companions for the notes AND their attachments in one
  // walk, with mtime baselines — purge skips any file edited after this point (its
  // newer content isn't in the blob and must not be destroyed).
  const { companionsByPath, attachmentCompanionsByPath, noteCompanions: allCompanions, attachmentCompanions, mtimes } =
    await gatherSubtreeCompanions(app, allNodes, companionExts);

  // 0.516.0: the builder fills this with the attachments it actually wrote; the
  // purge may only permanently delete those (purge set ⊆ bundle set).
  const bundledAttachmentPaths = new Set<string>();
  const zip = await buildStashZip(app, {
    historyByPath,
    rootNotes: [{ id: rootNote.id, file: rootNote.file, companions: companionsByPath.get(rootNote.file.path) }],
    allDescendants: descendants.map((d) => ({ id: d.id, file: d.file, companions: companionsByPath.get(d.file.path) })),
    sourceFolder: folder,
    attachmentCompanionsByPath,
    bundledAttachmentPaths,
  });
  assertZipReopens(zip, "lock");
  // One-file bundle: sealed and checked in memory here. Split: sealed and
  // checked part by part, from disk, inside writeGroup (below).
  let blob: Uint8Array | null = null;
  if (!lockOpts.split) {
    blob = await encryptWithKey(zip, dek);
    // Verify the blob round-trips BEFORE destroying any plaintext — full byte
    // equality, not just length, since we PERMANENTLY delete the originals below
    // (the blob is the only surviving copy, so it must be provably decryptable).
    const back = await decryptWithKey(blob, dek);
    if (back.length !== zip.length) throw new Error("Encryption self-check failed (size mismatch).");
    for (let i = 0; i < zip.length; i++) {
      if (back[i] !== zip[i]) throw new Error("Encryption self-check failed (content mismatch).");
    }
  }

  // Write the blob next to the originals (unique name) — or into `blobFolder`
  // when given (archive: read+delete from the source folder, but the encrypted
  // blob lives in the archive folder so the 🔒 stub appears there).
  const cleaned = (blobFolder ?? folder).replace(/\/+$/, "");
  if (blobFolder && !(await app.vault.adapter.exists(cleaned))) await app.vault.adapter.mkdir(cleaned);
  // When hiding titles, name the blob opaquely (by rootId) so the FILENAME doesn't
  // leak the note title on disk / in sync. Otherwise use a readable title-based name.
  const base = hideTitle ? safeBlobBase(rootId) : safeBlobBase(titleFromFile(rootNote.file));
  let blobPath = `${cleaned}/${base}.${STASHENC_EXT}`;
  // 0.636.0 (blind review round 3): also never take the name of a split cut
  // short (its `.stashsplit` is waiting to become this `.stashenc`).
  const taken = async (p: string): Promise<boolean> => await app.vault.adapter.exists(p) || await app.vault.adapter.exists(splitTmpPath(p));
  for (let n = 1; await taken(blobPath); n++) blobPath = `${cleaned}/${base} (${n}).${STASHENC_EXT}`;
  if (blob) await writeBlobVerified(app, blobPath, blob);
  else await writeGroup(app.vault.adapter, blobPath, await unzipFiles(zip, OWN_BUNDLE_CAPS), dek);

  // Write the plaintext sidecar (placeholder metadata) BEFORE trashing originals.
  const all = allNodes;
  const titles = await titlesOf(app, all);   // read while the notes are there
  // 0.306.0 (encrypted-pins P1): surface each note's pin/task state to the
  // plaintext sidecar so pins + due tasks stay visible while locked. Gated by
  // the SAME hide-titles switch as `title` — when hiding, omit `items` entirely
  // (the state still lives inside the encrypted blob and round-trips on unlock).
  let items: LockedItemState[] | undefined;
  let bundlePinned: boolean | undefined;
  if (!hideTitle) {
    const surfaced: LockedItemState[] = [];
    for (const n of all) {
      const anyState = n.pinned || n.pinnedAt != null || n.listPinned != null || n.task || n.due != null || n.completed;
      if (!anyState) continue;
      const it: LockedItemState = { id: n.id };
      if (n.pinned) it.pinned = true;
      if (n.pinnedAt != null) it.pinnedAt = n.pinnedAt;
      if (n.listPinned != null) it.listPinned = n.listPinned;
      if (n.task) it.task = true;
      if (n.due != null) it.due = n.due;
      if (n.completed) it.completed = true;
      surfaced.push(it);
    }
    if (surfaced.length) { items = surfaced; bundlePinned = surfaced.some((i) => i.pinned) || undefined; }
  }
  const under = await lockOpts.marksUnder?.(new Set(all.map((n) => String(n.id)))).catch((e: unknown) => { console.warn("[Stashpad] lock: the locked files under it weren't read", e); return []; }) ?? [];
  const meta: LockedMeta = {
    // Empty title when hiding — the real title lives ONLY inside the encrypted
    // blob. Placement uses parentId/rootId/prevSibling, so "" doesn't break it.
    v: items ? 2 : 1, parentId, title: hideTitle ? "" : titleFromFile(rootNote.file), count: all.length,
    created: rootNote.created, rootId, prevSibling, ids: all.map((n) => String(n.id)), mark: newId(16), ...(under.length ? { under } : {}),
    ...(items ? { items, bundlePinned } : {}),
  };
  try { await app.vault.adapter.write(sidecarPath(blobPath), JSON.stringify(meta)); }
  catch (e) { console.warn("[Stashpad] couldn't write lock sidecar", e); }

  // Blob + sidecar written + verified byte-for-byte (in memory AND on disk) —
  // now PERMANENTLY delete the plaintext originals (notes + subtree-exclusive
  // attachments). The blob is the recoverable copy. See purgeSubtreePlaintext
  // for the why-not-trash rationale.
  const { unpurged } = await purgeSubtreePlaintext(app, all, mtimes, allCompanions, attachmentCompanions, bundledAttachmentPaths);

  return { blobPath, noteCount: all.length, rootId, parentId, title: meta.title, created: rootNote.created, unpurged, stillReadable,
    away: await goneOf(app, folder, all, titles, [...bundledAttachmentPaths, ...pathsOf(allCompanions, attachmentCompanions)], new Set(unpurged)) };
}

const pathsOf = (ofNotes: readonly TFile[], ofAttachments: readonly { file: TFile }[]): string[] => [...ofNotes, ...ofAttachments.map((c) => c.file)].map((f) => f.path);
type NamedNote = { id: StashpadId; file: TFile };
async function titlesOf(app: App, notes: readonly NamedNote[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (const n of notes) out.set(n.file.path, [titleFromFile(n.file), await deriveCleanTitle(app, n.file).catch(() => null) ?? ""]);
  return out;
}

/** 0.692.3 (T3203): the notes and other files of a lock whose plain file is gone. */
async function goneOf(
  app: App, folder: string, notes: readonly NamedNote[], titles: ReadonlyMap<string, string[]>, files: readonly string[], kept: ReadonlySet<string>,
): Promise<LockedAway> {
  const gone = notes.filter((n) => !kept.has(n.file.path));
  const atts: string[] = [];
  for (const p of files) if (!kept.has(p) && !(await app.vault.adapter.exists(p).catch(() => true))) atts.push(p);
  return { folder, ids: gone.map((n) => String(n.id)), paths: [...gone.map((n) => n.file.path), ...atts], titles: gone.flatMap((n) => titles.get(n.file.path) ?? []) };
}

/** Unlock a `.stashenc` bundle back into a folder (decrypt → importStashZip), then
 *  remove the blob. Defaults to the blob's own folder; pass `destFolder` to restore
 *  elsewhere (e.g. archive-undo restores the blob back to its SOURCE folder). */
export async function unlockBundle(
  app: App, blobPath: string, dek: Uint8Array, existingIds: Set<StashpadId>, destFolder?: string,
  isStashpadFolder?: (folder: string) => boolean,
  /** 0.558.1: where the bundle's root lands when its parent isn't in the
   *  destination (a fold relocking into another folder). Default: unchanged. */
  opts: { reparentRootsTo?: StashpadId | null; allowMissing?: boolean; noReuse?: (path: string) => boolean; putHistory?: PutHistory; parentHere?: (id: string) => Promise<boolean> } = {},
): Promise<UnlockBundleResult> {
  // 0.636.0: a one-file bundle or a split subtree (locked-group.ts). Throws on
  // a wrong key / tampered bundle / unreadable index, before anything changes.
  const locked = await readLockedEntries(app.vault.adapter, blobPath, dek);
  // Blind review rounds 1–3: a part that won't open here (not synced yet,
  // still being written by the sync service, or damaged) refuses the unlock
  // and changes nothing, unless the person chose "Unlock what's here". Then
  // what's readable comes back and ONLY the rest is parked (it can be put
  // back from Encryption settings once the missing files arrive).
  if (locked.damaged.length && !opts.allowMissing) throw new UnreadablePartsError(locked.missing.length, locked.damaged.length - locked.missing.length);
  // Current callers pass trusted blob-derived paths, but reject traversal /
  // absolute destinations anyway in case a future caller plumbs sidecar data.
  const folder = safeVaultFolder(destFolder) ?? blobPath.replace(/\/[^/]*$/, "");
  // 0.636.0, "Unlock what's here" (blind review round 4): hold back whatever
  // can't be restored WHOLE (an unread note's companions, an unread
  // companion's note; an attachment and its companions together), and write
  // the remainder for it BEFORE importing anything, so a failure there changes
  // nothing and nothing is ever imported twice.
  let toImport = locked.entries;
  let parked: ParkedRemainder | null = null;
  // 0.642.0 (D, group 2a): one stamp for this import, known before it runs,
  // so the remainder can name the notes restored without their parent.
  const importDate = new Date().toISOString();
  // Pairs an earlier partial unlock left in this (put back) index.
  const carried = locked.index?.rejoin ?? [];
  let heldParents: Set<string> | undefined;
  let waiting = 0;
  if (locked.damaged.length && locked.index) {
    // Group 2b: an unread note's attachments held back with it, the first
    // time only (not for a remainder).
    const held = holdBackSet(Object.keys(locked.entries).concat(locked.damaged), locked.entries["manifest.json"], locked.damaged, locked.entries, !locked.index.remainder);
    toImport = Object.fromEntries(Object.entries(locked.entries).filter(([n]) => n === "manifest.json" || !held.has(n)));
    const restored = noteLinksIn(toImport);
    // A remainder: notes an earlier unlock restored are in the folder now, so
    // a child of one of them isn't waiting (blind review, 0.642.0).
    const fresh = heldBackParents(restored, rootIdsIn(locked.entries["manifest.json"]), locked.index.remainder ? existingIds : undefined).map((p) => ({ ...p, at: importDate }));
    heldParents = new Set(fresh.map((p) => p.parent));
    waiting = fresh.length;
    // Pairs whose parent is still held back wait in the new remainder too.
    const later = splitRejoin(carried, new Set(restored.map((n) => n.id))).later;
    parked = await writeRemainder(app, blobPath, locked.index, [...held], dek, [...later, ...fresh], locked.raw); // throws: nothing changed
  }
  // dedupeExisting: a SHARED attachment's original wasn't trashed on lock, so
  // reuse it instead of writing a duplicate copy into _attachments on unlock.
  // 0.523.8: only at its recorded origin path (older bundles: never another
  // Stashpad folder's _attachments), so a same-name twin elsewhere isn't linked.
  let summary: Awaited<ReturnType<typeof importFromFileMap>>;
  // 0.648.0 (review round 1): all or nothing. The locked copy is the only
  // copy, and the importer turns a failed write (disk full, a name this system
  // refuses, a file in use) into a warning and carries on. The locked file was
  // then removed anyway and the note that didn't land was gone for good. Now
  // anything short of a clean import removes exactly the files it created
  // (they're all still in the locked copy) and refuses, changing nothing.
  const created: string[] = [];
  const followed = parentNow(await readLockedMeta(app, blobPath));
  try {
    summary = await importFromFileMap(app, toImport, folder, existingIds, {
      ...followed,
      dedupeExisting: true, isStashpadFolder, importDate, createdPaths: created,
      ...(opts.reparentRootsTo ? { reparentRootsTo: opts.reparentRootsTo } : {}),
      ...(opts.noReuse ? { noReuse: opts.noReuse } : {}),
      ...(opts.putHistory ? { putHistory: opts.putHistory } : {}),
      ...(opts.parentHere ? { parentHere: opts.parentHere } : {}),
      ...(heldParents?.size ? { heldBackParents: heldParents } : {}),
    });
    assertCompleteImport(summary, toImport);
  } catch (e) {
    const left = await removeCreated(app, created);
    if (parked) await parked.undo();
    throw withLeftovers(e, left);
  }
  // Group 2a: notes an earlier partial unlock restored without their parent
  // go back under it now that it's here (only where nothing has moved them).
  // Never fails the unlock: the notes are in; at worst they stay at the top.
  // Fix review R2-A: only once nothing can undo this unlock any more (after
  // the locked file is gone): an undone unlock removed the parent and left
  // the children it had moved pointing at it.
  let rejoined = 0;
  const rejoin = async (): Promise<void> => {
    if (!carried.length) return;
    try { rejoined = await rejoinHeldBackChildren(app, folder, carried, summary.idRemap, summary.notePaths); }
    catch (e) { console.warn("[Stashpad] couldn't move notes back under their parent", e); }
  };
  // Phase 1 round 2 (slice c): the locked file must still be the one
  // decrypted above. With hidden titles its name comes from the root id, so
  // the same note unlocked and locked again on another device lands on this
  // very path, and that copy syncing in while this import ran was then
  // removed (a one-file bundle gone; a split one's index, its parts left
  // with nothing naming them). Replaced: what this wrote is removed again
  // (old copies of notes the new locked file holds), the new file is kept.
  if (await lockedFileState(app, blobPath, locked.raw) === "changed") {
    const left = await removeCreated(app, created);
    if (parked) await parked.undo();
    throw new LockedFileReplacedError(left);
  }
  if (parked) {
    await rejoin();   // parked.finish never removes the notes (a stuck locked file keeps them)
    await parked.finish();
    return { notesWritten: summary.notesWritten, restoredTo: folder, idRemap: summary.idRemap, createdPaths: created, damaged: locked.damaged.length, keptWith: Math.max(0, parked.held - locked.damaged.length), parkedAt: parked.path, waiting, rejoined };
  }
  // 0.648.0 (review round 2): all or nothing here too. The locked file that
  // won't go (a sync client holding it: EBUSY) used to leave the plain copies
  // beside it with nothing saying so (a merge reported it "stayed", an
  // unlock "couldn't unlock"); now they're removed again and it says so.
  // Fix review R2-A: unless it's already gone (then the notes are kept).
  await removeBundleOrUndo(app, blobPath, () => removeCreated(app, created));
  await rejoin();
  try { await app.vault.adapter.remove(sidecarPath(blobPath)); } catch { /* sidecar may not exist */ }
  // 0.648.0 (review round 1): a split group's own parts only, then the folder
  // if that left it empty. The folder can be shared: a remainder put back
  // while the whole index of the same group is still there (an "Unlock
  // what's here" cut short) names the same `_locked/<id>/`, and removing it
  // whole lost the notes only that other index still held.
  if (locked.index) await removeIndexParts(app.vault.adapter, locked.groupDir, locked.index);
  else await removeGroupDir(app.vault.adapter, locked.groupDir);
  return { notesWritten: summary.notesWritten, restoredTo: folder, idRemap: summary.idRemap, createdPaths: created, damaged: 0, rejoined };
}

/** 0.648.0 (review round 1): an unlock or encrypted-trash restore that
 *  couldn't write everything in the locked copy. The files it did write were
 *  removed again and the locked copy is untouched. Counts only: the
 *  importer's warnings name files (titles), so they stay out of notices. */
export class IncompleteImportError extends Error {
  constructor(readonly written: number, readonly expected: number, readonly problems: number, readonly leftBehind = 0) {
    super(`${problems === 1 ? "1 file" : `${problems} files`} in it couldn't be written here (disk full, a name this system won't accept, or a file in use?), so nothing was brought back and the encrypted copy is kept as it was. ${leftBehind
      ? `${leftBehind === 1 ? "1 file" : `${leftBehind} files`} it had already written couldn't be removed again (listed in the developer console): delete ${leftBehind === 1 ? "it" : "them"} before trying again, or the notes come back twice.`
      : `${written === 1 ? "The 1 note it had already written was" : `The ${written} notes it had already written were`} removed again. Try again once that's sorted out.`}`);
  }
}

/** Every `notes/*.md` entry in `entries` came back, with no warning
 *  (a note, an attached file's companion or a note's companion that
 *  didn't land). Throws IncompleteImportError otherwise. */
function assertCompleteImport(summary: { notesWritten: number; warnings: string[] }, entries: Record<string, Uint8Array>): void {
  const expected = Object.keys(entries).filter((n) => n.startsWith("notes/") && n.endsWith(".md")).length;
  if (summary.warnings.length === 0 && summary.notesWritten === expected) return;
  console.warn(`[Stashpad] an unlock / restore didn't write everything (${summary.notesWritten} of ${expected} notes, ${summary.warnings.length} problem(s)); undoing it`);
  throw new IncompleteImportError(summary.notesWritten, expected, Math.max(1, summary.warnings.length));
}

/** Remove the files an all-or-nothing import created (newest first). Plain
 *  copies of what the locked copy still holds: removed for good (never to a
 *  trash, where plaintext would linger), as a lock's purge does. */
async function removeCreated(app: App, created: readonly string[]): Promise<number> {
  let left = 0;
  for (const p of [...created].reverse()) {
    try { await app.vault.adapter.remove(p); } catch (e) { left++; console.warn("[Stashpad] couldn't remove a file an unfinished unlock wrote", p, e); }
  }
  return left;
}

/** Phase 1 round 2 (slice c): is the locked file at `path` still the one
 *  read as `was`? Unreadable counts as changed (keep it, undo the unlock:
 *  the safe side when it can't be told). */
async function lockedFileState(app: App, path: string, was: Uint8Array): Promise<"same" | "gone" | "changed"> {
  const a = app.vault.adapter;
  try {
    if (!(await a.exists(path))) return "gone";
    return sameBytes(new Uint8Array(await a.readBinary(path)), was) ? "same" : "changed";
  } catch { return "changed"; }
}

/** Phase 1 round 2 (slice c): the locked file was replaced while the unlock
 *  ran (the note locked again on another device, at the same path). */
export class LockedFileReplacedError extends Error {
  /** `what`: "trash" for an encrypted trash item being restored (fix review
   *  of slice c), "folder" for a folder locked with "Encrypt with Stashpad". */
  constructor(readonly leftBehind = 0, readonly kept = false, what: "locked" | "trash" | "plaintrash" | "folder" = "locked") {
    const trash = what === "trash" || what === "plaintrash";
    const file = what === "trash" ? "encrypted trash item" : what === "plaintrash" ? "trash item" : what === "folder" ? "locked folder file" : "locked file";
    const again = trash ? "deleted again on another device?" : "locked again on another device?";
    const verb = trash ? "restored" : "unlocked";
    super(kept
      ? `The readable notes are back, but the ${file} was replaced while this ran (${again}), so the new one was kept. The two may hold some of the same notes: check before deleting either.`
      : `The ${file} was replaced while it was being ${verb} (${again}), so the new one was kept and nothing was brought back. ${leftBehind
        ? `${leftBehind === 1 ? "1 file" : `${leftBehind} files`} it had already written couldn't be removed again (listed in the developer console): delete ${leftBehind === 1 ? "it" : "them"} before trying the new one.`
        : `${trash ? "Restore" : "Unlock"} it again to get the new copy.`}`);
  }
}

/** 0.648.1 (fix review R2-A): remove the bundle an unlock / restore has just
 *  written out. If it won't go (a sync client holding it), what was written is
 *  undone (`undoWritten`, returning how many couldn't be removed) and this
 *  throws, so a retry doesn't bring everything back twice. If it's already
 *  gone (removed meanwhile), what was written is the only copy left: kept. */
async function removeBundleOrUndo(app: App, blobPath: string, undoWritten: () => Promise<number>, what = "encrypted file"): Promise<void> {
  try { await app.vault.adapter.remove(blobPath); return; }
  catch (e) {
    let still = true;
    try { still = await app.vault.adapter.exists(blobPath); } catch { still = true; }
    if (!still) return;
    const left = await undoWritten();
    // Fix review of slice (c): the raw error names the file (its title, with
    // titles shown) and its full path: to the console, the code only here.
    console.warn("[Stashpad] unlock / restore: couldn't remove the encrypted file", e);
    // Seventh fix review: the words for its own code (not "in use" for all).
    throw new Error(`Couldn't remove the ${what} after writing out what it holds${fsCodeWords(e)}, so that was undone: ${left ? `${left} of the files it wrote couldn't be removed again (plain copies; the ${what} still holds them)` : "the files it wrote were removed again"}. The ${what} is unchanged.`);
  }
}

/** The import's error, telling the person when some of what it wrote is
 *  still there (fix review: it said "removed again" regardless). */
function withLeftovers(e0: unknown, left: number, copy = "encrypted copy"): unknown {
  // Phase 1 round 2 (slice c): a raw error from a file write names the file
  // (an attachment's name, a note's file name) and goes straight into the
  // "Couldn't unlock: …" notice. The error to the console; the notice gets
  // the reason without the name.
  let e = e0;
  // Fix review of slice (c): only an error that looks like a file system
  // one (an error code, or a path in the message). The package's own
  // refusals ("Unsupported .stash schema: v2": update Stashpad) keep their
  // words, which say what to do.
  const fsLike = fsLikeError(e);
  if (fsLike && e instanceof Error && !(e instanceof IncompleteImportError) && !(e instanceof UnreadablePartsError)) {
    console.warn("[Stashpad] unlock / restore: a step failed, so what it wrote was removed again", e);
    const code = fsErrorCode(e);
    e = new Error(`a file in it couldn't be written here${code ? ` (${code})` : " (disk full, a name this system won't accept, or a file in use?)"}, so nothing was brought back and the ${copy} is kept as it was`);
  }
  if (left <= 0) return e;
  if (e instanceof IncompleteImportError) return new IncompleteImportError(e.written, e.expected, e.problems, left);
  // 0.648.0 (review round 2): a raw error (a file write that threw) says so
  // too: a retry would otherwise bring those notes back twice.
  return new Error(`${e instanceof Error ? e.message : String(e)} — and ${left === 1 ? "one file" : `${left} files`} it had already written couldn't be removed again (plain copies; the ${copy === "encrypted copy" ? "locked copy" : copy} still holds ${left === 1 ? "it" : "them"}, so delete ${left === 1 ? "it" : "them"} before trying again).`);
}

export interface UnlockBundleResult {
  notesWritten: number;
  restoredTo: string;
  idRemap: Record<string, StashpadId>;
  /** 0.648.0: every file the unlock created (notes, attachments, companions),
   *  so a caller that has to undo it (relockBundleInto) removes only those. */
  createdPaths: string[];
  /** Files that couldn't be read ("Unlock what's here" only). */
  damaged: number;
  /** 0.642.0: files held back with them so nothing comes back in pieces. */
  keptWith?: number;
  parkedAt?: string;
  /** 0.642.0: notes restored without their parent (at the top for now). */
  waiting?: number;
  /** 0.642.0: notes an earlier partial unlock restored, moved back under
   *  their parent by this one. */
  rejoined?: number;
}

/** 0.642.0: each note entry's id and parent (frontmatter), for heldBackParents. */
function noteLinksIn(entries: Record<string, Uint8Array>): NoteLink[] {
  const out: NoteLink[] = [];
  const td = new TextDecoder();
  for (const [name, bytes] of Object.entries(entries)) {
    if (!name.startsWith("notes/") || !name.endsWith(".md")) continue;
    try {
      const fm = splitFrontmatter(td.decode(bytes)).fm;
      const id = readId(fm.id);
      if (id) out.push({ id, parent: readId(fm.parent) });
    } catch { /* unreadable text: the importer skips it too */ }
  }
  return out;
}

/** 0.642.0: the package's root ids (manifest.json), or none. */
function rootIdsIn(manifest: Uint8Array | undefined): unknown[] {
  try {
    const m = JSON.parse(new TextDecoder().decode(manifest)) as { rootIds?: unknown };
    return Array.isArray(m.rootIds) ? m.rootIds : [];
  } catch { return []; }
}

/** 0.642.0 (D, group 2a): move the notes `pairs` name back under their
 *  parent, for each parent this import brought back (`idRemap`). A note moves
 *  only if exactly one note directly in `folder` has its id (or the clash
 *  rename) and the import date the first unlock gave it, it's still at the top
 *  level, and the move closes no loop. Anything else is left as it is. The
 *  frontmatter is read from disk for the notes this import wrote (`fresh`:
 *  the metadata cache lags them) and for anything the cache doesn't have yet;
 *  the target is re-read from disk right before it's changed. Returns how many
 *  moved. */
async function rejoinHeldBackChildren(app: App, folder: string, pairs: readonly RejoinPair[], idRemap: Record<string, StashpadId>, fresh: readonly string[]): Promise<number> {
  const due = pairs.filter((p) => idRemap[p.parent] !== undefined);
  if (!due.length) return 0;
  const clean = folder.replace(/\/+$/, "");
  const freshSet = new Set(fresh);
  const notes: RejoinCandidate[] = [];
  for (const f of app.vault.getMarkdownFiles()) {
    if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== clean) continue;
    let fm: Record<string, unknown> | undefined = freshSet.has(f.path) ? undefined : app.metadataCache.getFileCache(f)?.frontmatter;
    if (!fm) { try { fm = splitFrontmatter(await app.vault.read(f)).fm; } catch { continue; } }
    const id = readId(fm.id);
    if (id) notes.push({ path: f.path, id, parent: readId(fm.parent), importDate: fm.import_date });
  }
  const parentOf = new Map<string, string | null>();
  for (const n of notes) if (!parentOf.has(n.id)) parentOf.set(n.id, n.parent);
  let moved = 0;
  for (const p of due) {
    const newParent = String(idRemap[p.parent]);
    const target = pickRejoinTarget(notes, p);
    if (!target || rejoinWouldCycle((id) => parentOf.get(id), target.id, newParent)) continue;
    const file = app.vault.getAbstractFileByPath(target.path);
    if (!(file instanceof TFile)) continue;
    try {
      const disk = splitFrontmatter(await app.vault.read(file)).fm;
      const dp = readId(disk.parent);
      if (readId(disk.id) !== target.id || (dp && dp !== ROOT_ID) || !sameInstant(disk.import_date, p.at)) continue;
      await writeOwnProps(app, file, (fm) => { fm.parent = newParent; });
      target.parent = newParent;
      parentOf.set(target.id, newParent);
      moved++;
    } catch (e) { console.warn("[Stashpad] couldn't move a note back under its parent", target.path, e); }
  }
  return moved;
}

/** 0.636.0: a split subtree with files that won't open on this device (not
 *  there, or there but not opening). Unlock refuses with this (nothing changed)
 *  unless the caller passes `allowMissing`, after asking the person. */
/** 0.647.0: an unlock refused because the locked notes are stored twice
 *  (main.ts splitCopyHasTwin), so bulk unlocks can say so. */
export class StoredTwiceError extends Error {}

export class UnreadablePartsError extends Error {
  constructor(readonly missing: number, readonly damaged: number) {
    const n = missing + damaged;
    super(`${n === 1 ? "1 of its files can't" : `${n} of its files can't`} be read on this device (${missing && !damaged ? "not synced here yet" : "not synced here yet, still being written, or damaged"}). Nothing was changed.`);
  }
}

interface ParkedRemainder { path: string; held: number; finish: () => Promise<void>; undo: () => Promise<void>; }

/** 0.636.0: step one of parking what an "Unlock what's here" doesn't restore:
 *  a remainder index (sealRemainderIndex: inline entries + the held-back ones,
 *  same group id and part numbers) written and read back as
 *  `<dir>/_old-bundles/<groupId>-unread.stashold`, or in place as
 *  `<dir>/<groupId>-unread.stashold` if that fails. Its own name: the split's
 *  parked old copy is `<groupId>.stashold` and must never be touched here
 *  (blind review round 4). Throws if neither could be written: nothing changed.
 *  `undo` removes only what this wrote; `finish` (after the import) removes the
 *  restored entries' parts, moves the held parts beside the remainder, then
 *  removes the live index and its sidecar, so it can't be unlocked twice. */
async function writeRemainder(app: App, blobPath: string, index: GroupIndex, held: readonly string[], dek: Uint8Array, rejoin: readonly RejoinPair[] = [], indexBytes?: Uint8Array): Promise<ParkedRemainder> {
  const a = app.vault.adapter;
  const i = blobPath.lastIndexOf("/");
  const dir = i < 0 ? "" : blobPath.slice(0, i);
  const id = index.groupId;
  const groupDir = await groupDirOf(a, blobPath);
  // 0.642.0: with the notes waiting to rejoin a parent kept in it.
  const remainder = await sealRemainderIndex(index, held, dek, rejoin);
  const name = `${id}-unread.${STASHOLD_EXT}`;
  const writeChecked = async (path: string): Promise<void> => {
    if (await a.exists(path)) throw new Error("already parked");
    await a.writeBinary(path, remainder.slice().buffer);
    const back = new Uint8Array(await a.readBinary(path));
    if (!sameBytes(back, remainder)) { try { await a.remove(path); } catch { /* */ } throw new Error("the parked copy didn't read back"); }
  };
  const parkDir = `${dir ? `${dir}/` : ""}${OLD_BUNDLES_DIR}`;
  let to = `${parkDir}/${name}`;
  try {
    if (!(await a.exists(parkDir))) await a.mkdir(parkDir);
    await writeChecked(to);
  } catch {
    to = `${dir ? `${dir}/` : ""}${name}`;
    // Fourth fix review of round 2: a raw write error names the folder's
    // path; the notice gets the code (its own refusals keep their words).
    try { await writeChecked(to); }
    catch (e) {
      if (!fsLikeError(e)) throw e;
      console.warn("[Stashpad] couldn't keep the unopened part of a locked file", to, e);
      throw new Error(`Couldn't keep the notes that can't be opened yet beside the locked file${fsCodeWords(e)}, so nothing was changed.`);
    }
  }
  // 0.648.0 (review round 1): the package files the remainder keeps (its
  // manifest may be a part) keep their parts too; `held` still counts only
  // what was held back.
  const keep = new Set([...held, ...REMAINDER_ALWAYS]);
  // Phase 1 round 2 (slice c): only the remainder THIS wrote. Another
  // device's of the same note has the same name and can sync over it; that
  // one may be the only copy naming notes unread there too.
  const dropOwnRemainder = async (): Promise<void> => {
    try {
      if (sameBytes(new Uint8Array(await a.readBinary(to)), remainder)) await a.remove(to);
      else console.warn("[Stashpad] partial unlock: the remainder file was replaced (another device's?), so it was kept", to);
    } catch { /* gone, or unreadable: leave it (it only duplicates sealed parts) */ }
  };
  return {
    path: to,
    held: new Set(held).size,
    undo: dropOwnRemainder,
    finish: async () => {
      // Phase 1 round 2 (slice c): two devices running "Unlock what's here"
      // on the same note write the SAME remainder name. The one that
      // finished first removed the index, and that (with its remainder, at
      // `to`) can sync in while this import runs. Then the index is gone,
      // not stuck: what's at `to` may be the other device's remainder, the
      // only thing naming notes unread on both, and the parts are its to
      // tidy. Keep both and touch nothing (it was removed with them still
      // named, the import here is done).
      if (!(await a.exists(blobPath))) return;
      // Replaced at this path since the check before the import finished (a
      // re-lock on another device, at the same name): keep it.
      if (indexBytes && await lockedFileState(app, blobPath, indexBytes) === "changed") {
        await dropOwnRemainder();
        throw new LockedFileReplacedError(0, true);
      }
      // Blind review round 5: the live index goes FIRST (so the locked note
      // can't be unlocked twice). If it can't be removed, stop here with the
      // group whole: the notes are back, nothing else changed, and the caller
      // says to delete the locked note rather than unlock it again.
      try { await a.remove(blobPath); }
      catch {
        // Gone after all (see above): keep what's at `to`.
        let gone = false;
        try { gone = !(await a.exists(blobPath)); } catch { /* treat as stuck */ }
        if (gone) return;
        // The remainder would only duplicate the still-whole group (and lose
        // its parts if that group is later deleted): drop what this wrote.
        await dropOwnRemainder();
        throw new LockedFileStuckError();
      }
      try { if (await a.exists(sidecarPath(blobPath))) await a.remove(sidecarPath(blobPath)); } catch { /* optional */ }
      if (groupDir && await a.exists(groupDir)) {
        for (const e of index.entries) if (e.part !== undefined && !keep.has(e.name)) { try { await a.remove(partPath(groupDir, e.part)); } catch { /* not there */ } }
        const parkedParts = groupDirFor(to, id);
        if (parkedParts !== groupDir) {
          try {
            const partsParent = parkedParts.slice(0, parkedParts.lastIndexOf("/"));
            if (!(await a.exists(partsParent))) await a.mkdir(partsParent);
            // Round 7: never delete a parts folder here. Moved → only the
            // emptied `_locked` around it is tidied; not moved (the place is
            // taken) → the held parts stay put and the locator finds them.
            if (!(await a.exists(parkedParts))) {
              await a.rename(groupDir, parkedParts);
              await removeGroupDir(a, groupDir); // groupDir is gone: tidies an emptied `_locked` only
            }
          } catch { /* the parts stay put; the locator still finds them */ }
        }
      }
    },
  };
}

/** 0.636.0 (blind review round 5): a partial unlock restored its notes but
 *  couldn't remove the locked file. Nothing else changed; unlocking it again
 *  would bring the same notes back twice. */
export class LockedFileStuckError extends Error {
  constructor() {
    super("The readable notes are back, but the locked file couldn't be removed (in use by a sync app?). Delete that locked note instead of unlocking it again, or it brings the same notes back twice.");
  }
}

/** 0.636.0: parked split groups (from "Unlock what's here") in `folder` and
 *  its archive: each `.stashold` that is a split index, in `_old-bundles/` or
 *  in place. */
export async function parkedGroupsIn(app: App, inScope: (path: string) => boolean): Promise<string[]> {
  const out: string[] = [];
  for (const f of app.vault.getFiles()) {
    if (f.extension !== STASHOLD_EXT || !inScope(f.path)) continue;
    try { if (isGroupIndex(new Uint8Array(await app.vault.adapter.readBinary(f.path)))) out.push(f.path); } catch { /* unreadable */ }
  }
  return out.sort();
}

/** 0.636.0: put a parked split group back as a locked note: its parts go back
 *  to `<dir>/_locked/<groupId>/` (merged with any that arrived there by sync
 *  since; a file already there wins), then the index becomes
 *  `<dir>/<groupId>.stashenc`. `<dir>` is the folder `_old-bundles` sits in (or
 *  the parked file's own folder for one parked in place). Unlocking it then
 *  imports only what didn't come back before. */
export async function restoreParkedGroup(app: App, parkedPath: string): Promise<string> {
  const a = app.vault.adapter;
  const bytes = new Uint8Array(await a.readBinary(parkedPath));
  const id = groupIdOf(bytes);
  if (!isGroupIndex(bytes) || !id) throw new Error("Not a parked locked-note group.");
  const pdir = parkedPath.slice(0, parkedPath.lastIndexOf("/"));
  const dir = pdir.endsWith(`/${OLD_BUNDLES_DIR}`) ? pdir.slice(0, -OLD_BUNDLES_DIR.length - 1) : pdir === OLD_BUNDLES_DIR ? "" : pdir;
  const target = `${dir ? `${dir}/` : ""}${id}.${STASHENC_EXT}`;
  if (await a.exists(target)) throw new Error("A locked note with that id is already there.");
  const from = groupDirFor(parkedPath, id);
  const into = groupDirFor(target, id);
  if (from !== into && await a.exists(from)) {
    if (!(await a.exists(into))) {
      const parent = into.slice(0, into.lastIndexOf("/"));
      if (!(await a.exists(parent))) await a.mkdir(parent);
      await a.rename(from, into);
    } else {
      // Blind review rounds 6–7: all or nothing. A file of the same name that
      // arrived meanwhile must be byte-identical to the parked one; anything
      // that differs (or anything unexpected in the parked folder) refuses the
      // put-back BEFORE anything moves, so the group stays parked and listed.
      const listing = await a.list(from);
      if (listing.folders.length) throw new Error("Its kept files folder holds something unexpected; nothing was changed.");
      const plan: { f: string; to: string; same: boolean }[] = [];
      for (const f of listing.files) {
        const to = `${into}/${f.slice(f.lastIndexOf("/") + 1)}`;
        if (!(await a.exists(to))) { plan.push({ f, to, same: false }); continue; }
        if (!sameBytes(new Uint8Array(await a.readBinary(f)), new Uint8Array(await a.readBinary(to)))) {
          throw new Error("A file of this group arrived since and differs from the kept copy; nothing was changed. Sort it out by hand, then put it back.");
        }
        plan.push({ f, to, same: true });
      }
      for (const s of plan) { if (s.same) await a.remove(s.f); else await a.rename(s.f, s.to); }
      // Round 8: non-recursive, so anything that appeared meanwhile stays.
      try { await a.rmdir(from, false); } catch { /* not empty: leave it */ }
      if (!(await a.exists(from))) await removeGroupDir(a, from); // only tidies an emptied `_locked`
    }
  }
  await a.rename(parkedPath, target);
  return target;
}
// ---------------- Phase 5: encrypted trash (`_deleted/`) ----------------

/** Vault-level store for encrypted-deleted notes. Reserved + excluded from
 *  Stashpad/Obsidian scanning. The ONLY trash location Stashpad fully controls
 *  (vs the system/OS trash), so it can encrypt + list + restore from here. */
export const DELETED_DIR = "_deleted";
export interface DeletedMeta {
  /** "deleted" = a Stashpad note bundle (importStashZip on restore).
   *  "rawtrash" = a raw zip of Obsidian's `.trash/` tree from the backfill
   *  command (plain unzip back into `.trash/` on restore). */
  v: number; kind: "deleted" | "rawtrash" | "rawfolder";
  /** Folder the note was deleted FROM — where Restore puts it back. EMPTY when
   *  titles are hidden (the sidecar is plaintext; the origin would leak where a
   *  hidden note came from) — `originalFolderEnc` carries it instead. */
  originalFolder: string;
  /** Base64 of `encryptWithKey(utf8(originalFolder), dek)` — set when titles
   *  are hidden so Restore can still find the origin without leaking it. */
  originalFolderEnc?: string;
  parentId: string | null; title: string; count: number; created: string;
  rootId: string; deletedAt: string;
  /** 0.653.48: as LockedMeta.ids. */
  ids?: string[];
  /** 0.713.0: as LockedMeta.parentWas. */
  parentWas?: string;
  /** Per-folder trash keys: the FOLDER key id this blob was encrypted under
   *  (plaintext — just an identifier, safe to expose). Absent ⇒ encrypted under the
   *  vault DEK (legacy / vault-keyed folders). Restore resolves the right key by this
   *  id; rotation re-encrypts the trash blobs whose keyId matches the rotated key. */
  keyId?: string;
  /** false ⇒ this is an UNENCRYPTED plaintext trash bundle (`.stashpack`, a default
   *  encryption-off delete). Absent/true ⇒ encrypted `.stashenc` blob. Restore skips
   *  key resolution + decrypt when false. 0.145.0 */
  encrypted?: boolean;
}

function bytesToB64(bytes: Uint8Array): string {
  let s = ""; for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64); const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** The restore destination for a deleted blob: plaintext `originalFolder`, or
 *  the encrypted one (hidden-titles delete) when a dek is at hand. Tampered /
 *  unsafe values are rejected (sidecars are editable plaintext). */
export async function deletedRestoreDest(app: App, blobPath: string, meta: DeletedMeta | null, dek?: Uint8Array): Promise<string> {
  let origin = safeVaultFolder(meta?.originalFolder);
  if (!origin && meta?.originalFolderEnc && dek) {
    try { origin = safeVaultFolder(new TextDecoder().decode(await decryptWithKey(b64ToBytes(meta.originalFolderEnc), dek))); }
    catch { origin = null; } // wrong key / tampered — fall back
  }
  const blobDir = blobPath.replace(/\/[^/]*$/, "");
  // 0.140.1: for a PER-FOLDER trash blob (`X/trash/…`) whose sidecar origin no
  // longer exists, the blob's OWN location is authoritative — the trash travels
  // with its folder on rename (A→B moves A/trash into B/trash), so a stale
  // sidecar `originalFolder: A` would resurrect a dead folder A and restore
  // there instead of B. Prefer the blob's parent folder in that case.
  const trashDir = perFolderTrashDirOf(blobDir);
  const trashParent = trashDir ? trashDir.replace(/\/?trash$/, "") : "";
  if (origin && trashParent && origin !== trashParent && !(await app.vault.adapter.exists(origin))) {
    origin = trashParent || null;
  }
  // 0.558.0: a folded folder's merged trash (`<f>/trash/from-<name>/`) now
  // belongs to <f> — its sidecars still name the old folder, so the blob's
  // location wins outright (a NEW folder reusing the old name must not get it).
  if (trashParent && trashDir !== blobDir) origin = trashParent;
  if (origin) {
    // Recreate a missing origin folder rather than falling back: for trash
    // blobs the fallback would be `_deleted/` itself — decrypted plaintext
    // dumped INTO the (reserved, hidden-from-discovery) trash store, stranded.
    if (!(await app.vault.adapter.exists(origin))) await app.vault.adapter.mkdir(origin);
    return origin;
  }
  if (blobDir === DELETED_DIR || blobDir.startsWith(`${DELETED_DIR}/`)) {
    throw new Error("This deleted note's origin folder is unknown (missing or tampered sidecar) — can't restore it safely. The encrypted copy was kept.");
  }
  // 0.137.0: a per-folder trash blob with no usable sidecar restores to the
  // trash's PARENT folder (that IS its origin) — never into the reserved
  // trash/ dir itself, where the plaintext would be hidden from every list.
  if (perFolderTrashDirOf(blobDir)) {
    const parent = perFolderTrashDirOf(blobDir).replace(/\/?trash$/, "");
    if (parent) { if (!(await app.vault.adapter.exists(parent))) await app.vault.adapter.mkdir(parent); return parent; }
    throw new Error("This deleted note's origin folder is unknown (missing or tampered sidecar) — can't restore it safely. The encrypted copy was kept.");
  }
  return blobDir;
}

// 0.112.2: `anyStashencOnDisk()` (a full recursive adapter walk) was removed —
// it took minutes on big vaults and its premise was wrong. Empirically (Claude
// Dev Vault, pendingEncBlobs empty): `vault.getFiles()` DOES return
// `_deleted/*.stashenc` (it's a normal, fully-indexed folder), so the old
// comment "`_deleted/` blobs aren't indexed" was stale. The only location
// `getFiles()` misses is the `.trash/` DOT-folder, which `plugin.encryptionState`
// + `encryptionStateStrict` now handle directly. Use those instead.

/** Encrypt-delete a subtree into `_deleted/` (recoverable, encrypted), then
 *  permanently delete the plaintext. Mirrors lockSubtree but the blob lives in the
 *  trash store + the sidecar records the original folder so Restore can put it
 *  back. `deletedAt` is passed in (callers stamp it — keeps this pure-ish). */
export async function deleteEncryptSubtree(
  app: App, folder: string, rootId: StashpadId, dek: Uint8Array, deletedAt: string, hideTitle = false, keyId?: string,
  /** 0.137.0: where the blob lands. Defaults to the legacy vault-level
   *  `_deleted/`; per-folder trash passes `<folder>/trash`. */
  destDir: string = DELETED_DIR,
  /** 0.277.0: companion sidecar extensions to bundle + purge with each note. */
  companionExts: string[] = [],
  history?: LockHistory,
  reader?: FolderReader,
): Promise<TrashedSubtree> {
  const sub = await collectForBundle(app, folder, rootId, reader);
  if (!sub) throw new Error("Couldn't find that note to delete.");
  const all = [sub.rootNote, ...sub.descendants];
  return withAllHistory(app, all, history, (historyByPath) =>
    deleteEncryptCollected(app, folder, rootId, dek, deletedAt, hideTitle, keyId, destDir, lockCompanionExts(app, companionExts), sub, historyByPath));
}
type TrashedSubtree = { blobPath: string; noteCount: number; rootId: StashpadId; originalFolder: string; title: string; unpurged: string[]; /** As LockResult.stillReadable. */ stillReadable: string[]; away: LockedAway; parentId: StashpadId | null };
async function deleteEncryptCollected(
  app: App, folder: string, rootId: StashpadId, dek: Uint8Array, deletedAt: string, hideTitle: boolean, keyId: string | undefined,
  destDir: string, companionExts: string[], sub: NonNullable<Awaited<ReturnType<typeof collectSubtree>>>, historyByPath: ReadonlyMap<string, string>,
): Promise<TrashedSubtree> {
  const { rootNote, descendants, parentId } = sub;

  const allNodes = [rootNote, ...descendants];
  const stillReadable = await documentsLeftReadable(app, allNodes);
  // 0.277.0/0.451.0: companions for the notes AND their attachments + mtime baselines.
  const { companionsByPath, attachmentCompanionsByPath, noteCompanions: allCompanions, attachmentCompanions, mtimes } =
    await gatherSubtreeCompanions(app, allNodes, companionExts);

  // 0.516.0: purge set ⊆ bundle set — see lockSubtree / purgeSubtreePlaintext.
  const bundledAttachmentPaths = new Set<string>();
  const zip = await buildStashZip(app, {
    historyByPath,
    rootNotes: [{ id: rootNote.id, file: rootNote.file, companions: companionsByPath.get(rootNote.file.path) }],
    allDescendants: descendants.map((d) => ({ id: d.id, file: d.file, companions: companionsByPath.get(d.file.path) })),
    sourceFolder: folder,
    attachmentCompanionsByPath,
    bundledAttachmentPaths,
  });
  assertZipReopens(zip, "delete");
  const blob = await encryptWithKey(zip, dek);
  // Byte-for-byte verify before deleting the only plaintext copy.
  const back = await decryptWithKey(blob, dek);
  if (back.length !== zip.length) throw new Error("Encryption self-check failed (size).");
  for (let i = 0; i < zip.length; i++) if (back[i] !== zip[i]) throw new Error("Encryption self-check failed (content).");

  // 0.137.0: dest may be nested (X/trash) — mkdir intermediates.
  {
    const parts = destDir.replace(/\/+$/, "").split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) { cur = cur ? `${cur}/${p}` : p; try { if (!(await app.vault.adapter.exists(cur))) await app.vault.adapter.mkdir(cur); } catch { /* race */ } }
  }
  const cleanedFolder = folder.replace(/\/+$/, "");
  const folderSlug = cleanedFolder.split("/").pop() || "vault";
  // Readable name groups by folder; opaque (rootId) when hiding titles.
  const base = hideTitle ? safeBlobBase(rootId) : safeBlobBase(`${folderSlug} ${titleFromFile(rootNote.file)}`);
  let blobPath = `${destDir}/${base}.${STASHENC_EXT}`;
  for (let n = 1; await app.vault.adapter.exists(blobPath); n++) blobPath = `${destDir}/${base} (${n}).${STASHENC_EXT}`;
  await writeBlobVerified(app, blobPath, blob);

  const all = allNodes;
  // Hidden titles → the plaintext sidecar must not reveal the origin folder
  // either; store it encrypted instead (decrypted on restore with the dek).
  const meta: DeletedMeta = {
    v: 1, kind: "deleted",
    originalFolder: hideTitle ? "" : cleanedFolder,
    ...(hideTitle ? { originalFolderEnc: bytesToB64(await encryptWithKey(new TextEncoder().encode(cleanedFolder), dek)) } : {}),
    parentId,
    title: hideTitle ? "" : titleFromFile(rootNote.file), count: all.length,
    created: rootNote.created, rootId, deletedAt, ids: all.map((n) => String(n.id)),
    ...(keyId ? { keyId } : {}),
  };
  try { await app.vault.adapter.write(sidecarPath(blobPath), JSON.stringify(meta)); }
  catch (e) {
    // The sidecar carries the restore metadata (origin folder + parent). Without
    // it a _deleted/ blob is UNRESTORABLE from the UI (deletedRestoreDest hard-
    // throws). Purging here would strand the content. Roll back the blob and
    // fail the op — the note stays intact as plaintext, nothing lost. (0.140.8)
    console.warn("[Stashpad] couldn't write deleted sidecar — aborting delete, keeping plaintext", e);
    try { await app.vault.adapter.remove(blobPath); } catch { /* leave orphan blob; plaintext is safe */ }
    throw new Error("Couldn't write trash metadata — the note was NOT deleted (kept intact).");
  }

  const titles = await titlesOf(app, all);   // read while the notes are there
  const { unpurged } = await purgeSubtreePlaintext(app, all, mtimes, allCompanions, attachmentCompanions, bundledAttachmentPaths);
  return { blobPath, noteCount: all.length, rootId, originalFolder: cleanedFolder, title: meta.title, unpurged, stillReadable, parentId,
    away: await goneOf(app, cleanedFolder, all, titles, [...bundledAttachmentPaths, ...pathsOf(allCompanions, attachmentCompanions)], new Set(unpurged)) };
}

/** Restore an encrypted-deleted bundle back into its ORIGINAL folder (from the
 *  sidecar), then remove the blob + sidecar. Falls back to the blob's own dir if
 *  the sidecar/originalFolder is missing. */
export async function restoreDeleted(
  app: App, blobPath: string, dek: Uint8Array, existingIds: Set<StashpadId>,
  isStashpadFolder?: (folder: string) => boolean,
  /** 0.637.1 (Convert to secure folder, blind review round 60): files never
   *  reused (StashImportOptions.noReuse). */
  noReuse?: (path: string) => boolean,
  putHistory?: PutHistory,
  /** 0.711.2: StashImportOptions.parentHere. */
  parentHere?: (id: string) => Promise<boolean>,
): Promise<{ notesWritten: number; restoredTo: string; idRemap: Record<string, StashpadId> }> {
  const blob = new Uint8Array(await readQuiet(app, blobPath, "the encrypted file", "Nothing was changed."));
  if (!isEncryptedStash(blob)) throw new Error("Not an encrypted bundle.");
  const meta = await readDeletedMeta(app, blobPath);
  // Sanitized + decrypts the hidden-titles origin; tampered sidecar values
  // can't redirect decrypted plaintext outside the vault.
  const dest = await deletedRestoreDest(app, blobPath, meta, dek);
  const entries = await unzipFiles(await decryptWithKey(blob, dek), OWN_BUNDLE_CAPS);
  // 0.648.0 (review round 1): all or nothing, as unlockBundle (the trash copy
  // is the only copy).
  const created: string[] = [];
  let summary: Awaited<ReturnType<typeof importFromFileMap>>;
  try {
    summary = await importFromFileMap(app, entries, dest, existingIds, { ...parentNow(meta), dedupeExisting: true, isStashpadFolder, createdPaths: created,...(noReuse ? { noReuse } : {}), ...(putHistory ? { putHistory } : {}), ...(parentHere ? { parentHere } : {}) });
    assertCompleteImport(summary, entries);
  } catch (e) {
    throw withLeftovers(e, await removeCreated(app, created));
  }
  // Fix review of slice (c): still the trash item decrypted above? With
  // hidden titles its name is the root id, so the note restored, edited and
  // deleted again on another device lands on this path; removing it lost
  // that edited copy. Replaced: what this wrote is removed again, the new
  // trash item (and its sidecar) kept.
  if (await lockedFileState(app, blobPath, blob) === "changed") {
    throw new LockedFileReplacedError(await removeCreated(app, created), false, "trash");
  }
  // Fix review R2-A: a bundle that won't go undoes the restore (a retry
  // brought the notes back twice under renamed ids).
  await removeBundleOrUndo(app, blobPath, () => removeCreated(app, created));
  try { await app.vault.adapter.remove(sidecarPath(blobPath)); } catch { /* may not exist */ }
  // 0.648.0 (review round 1): the id map too, so the caller watches the id
  // the root came back with (an id clash renames it).
  return { notesWritten: summary.notesWritten, restoredTo: dest, idRemap: summary.idRemap };
}

export async function readDeletedMeta(app: App, blobPath: string): Promise<DeletedMeta | null> {
  try { return JSON.parse(await app.vault.adapter.read(sidecarPath(blobPath))) as DeletedMeta; }
  catch { return null; }
}

/** DEFAULT (encryption-off) delete: bundle a subtree into an UNENCRYPTED `.stashpack`
 *  zip in `destDir` (`<folder>/trash/`), write the restore sidecar, then permanently
 *  delete the plaintext originals. The bundle is the recoverable copy (Trash view →
 *  restore). Mirrors `deleteEncryptSubtree` with the crypto removed — same
 *  build-verify-sidecar-purge ordering, so the plaintext is only removed after the
 *  bundle is confirmed on disk AND its sidecar written. No title-hiding (there's
 *  nothing to hide — it's plaintext). */
export async function deletePlaintextSubtree(
  app: App, folder: string, rootId: StashpadId, deletedAt: string, destDir: string,
  /** 0.277.0: companion sidecars ride into the plaintext bundle + are removed with
   *  the note, so a deleted note never strands its `.edtz` (and restore brings it
   *  back). Plaintext bundle, so this is about correctness/cleanup, not secrecy. */
  companionExts: string[] = [],
  reader?: FolderReader,
): Promise<{ blobPath: string; noteCount: number; rootId: StashpadId; originalFolder: string; title: string; unpurged: string[] }> {
  const sub = await collectForBundle(app, folder, rootId, reader);
  if (!sub) throw new Error("Couldn't find that note to delete.");
  const { rootNote, descendants, parentId } = sub;

  const allNodes = [rootNote, ...descendants];
  // 0.277.0/0.451.0: companions for the notes AND their attachments + mtime baselines.
  const { companionsByPath, attachmentCompanionsByPath, noteCompanions: allCompanions, attachmentCompanions, mtimes } =
    await gatherSubtreeCompanions(app, allNodes, companionExts);

  // 0.516.0: purge set ⊆ bundle set — see lockSubtree / purgeSubtreePlaintext.
  const bundledAttachmentPaths = new Set<string>();
  const zip = await buildStashZip(app, {
    rootNotes: [{ id: rootNote.id, file: rootNote.file, companions: companionsByPath.get(rootNote.file.path) }],
    allDescendants: descendants.map((d) => ({ id: d.id, file: d.file, companions: companionsByPath.get(d.file.path) })),
    sourceFolder: folder,
    attachmentCompanionsByPath,
    bundledAttachmentPaths,
  });

  assertZipReopens(zip, "delete");

  // dest may be nested (X/trash) — mkdir intermediates.
  {
    const parts = destDir.replace(/\/+$/, "").split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) { cur = cur ? `${cur}/${p}` : p; try { if (!(await app.vault.adapter.exists(cur))) await app.vault.adapter.mkdir(cur); } catch { /* race */ } }
  }
  const cleanedFolder = folder.replace(/\/+$/, "");
  const folderSlug = cleanedFolder.split("/").pop() || "vault";
  const base = safeBlobBase(`${folderSlug} ${titleFromFile(rootNote.file)}`);
  let blobPath = `${destDir}/${base}.${STASHPACK_EXT}`;
  for (let n = 1; await app.vault.adapter.exists(blobPath); n++) blobPath = `${destDir}/${base} (${n}).${STASHPACK_EXT}`;
  await writeBlobVerified(app, blobPath, zip);

  const meta: DeletedMeta = {
    v: 1, kind: "deleted",
    originalFolder: cleanedFolder,
    parentId,
    title: titleFromFile(rootNote.file), count: allNodes.length,
    created: rootNote.created, rootId, deletedAt, ids: allNodes.map((n) => String(n.id)),
    encrypted: false,
  };
  try { await app.vault.adapter.write(sidecarPath(blobPath), JSON.stringify(meta)); }
  catch (e) {
    // Same guarantee as the encrypted path: without the sidecar the bundle is
    // unrestorable from the UI, so roll back the bundle and keep the plaintext.
    console.warn("[Stashpad] couldn't write trash sidecar — aborting delete, keeping plaintext", e);
    try { await app.vault.adapter.remove(blobPath); } catch { /* leave orphan bundle; plaintext is safe */ }
    throw new Error("Couldn't write trash metadata — the note was NOT deleted (kept intact).");
  }

  const { unpurged } = await purgeSubtreePlaintext(app, allNodes, mtimes, allCompanions, attachmentCompanions, bundledAttachmentPaths);
  return { blobPath, noteCount: allNodes.length, rootId, originalFolder: cleanedFolder, title: meta.title, unpurged };
}

/** Restore a plaintext trash bundle (`.stashpack`) back into its origin folder,
 *  then remove the bundle + sidecar. No key, no decrypt — mirrors `restoreDeleted`
 *  minus the crypto. */
export async function restorePlaintextDeleted(
  app: App, blobPath: string, existingIds: Set<StashpadId>,
  isStashpadFolder?: (folder: string) => boolean,
  /** 0.558.0: a folded folder's trash restores under its container note
   *  (instead of the destination's top level) — see src/folder-fold.ts. */
  reparentRootsTo?: StashpadId | null,
  /** 0.637.1 (round 60): files never reused (StashImportOptions.noReuse). */
  noReuse?: (path: string) => boolean,
  /** 0.711.2: StashImportOptions.parentHere. */
  parentHere?: (id: string) => Promise<boolean>,
): Promise<{ notesWritten: number; restoredTo: string; idRemap: Record<string, StashpadId> }> {
  const zip = new Uint8Array(await readQuiet(app, blobPath, "the trash file", "Nothing was changed."));
  const meta = await readDeletedMeta(app, blobPath);
  // No dek: plaintext bundles never hide their origin, so `originalFolder` (or the
  // blob's own trash-parent fallback) is always the source of truth.
  const dest = await deletedRestoreDest(app, blobPath, meta);
  // Fifth fix review of round 2: a failed import removes what it wrote and
  // says so without the raw error (as the encrypted restore does).
  // Seventh fix review: counted before anything is written (an unzip that
  // throws after the import left its notes behind).
  const expected = Object.keys(await unzipFiles(zip, OWN_BUNDLE_CAPS)).filter((n) => n.startsWith("notes/") && n.endsWith(".md")).length;
  // Tenth fix review: before the import (which wrote its attachments, and a
  // leftover one it couldn't remove went unmentioned).
  if (expected === 0) throw new Error("There are no notes in it to restore. The trash item is kept as it was.");
  const created: string[] = [];
  let summary: Awaited<ReturnType<typeof importStashZip>>;
  try {
    summary = await importStashZip(app, zip, dest, existingIds, { ...parentNow(meta), dedupeExisting: true, isStashpadFolder, ownBundle: true, createdPaths: created, ...(reparentRootsTo ? { reparentRootsTo } : {}), ...(noReuse ? { noReuse } : {}), ...(parentHere ? { parentHere } : {}) });
  } catch (e) {
    throw withLeftovers(e, await removeCreated(app, created), "trash item");
  }
  // Sixth fix review of round 2: all or nothing, as the encrypted restore.
  // An incomplete restore used to KEEP what it wrote next to the bundle, and
  // the retry it asked for wrote those notes a second time (a root note
  // twice). What it wrote is removed again; the bundle stays as it was.
  if (summary.warnings.length > 0 || summary.notesWritten !== expected) {
    console.warn(`[Stashpad] a plain trash restore didn't write everything (${summary.notesWritten} of ${expected} notes); undoing it`, summary.warnings);
    const left = await removeCreated(app, created);
    const problems = Math.max(1, summary.warnings.length);
    throw new Error(`${problems === 1 ? "1 file" : `${problems} files`} in it couldn't be written here (disk full, a name this system won't accept, or a file in use?), so nothing was brought back and the trash item is kept as it was. ${left
      ? `${left === 1 ? "1 file" : `${left} files`} it had already written couldn't be removed again (listed in the developer console): delete ${left === 1 ? "it" : "them"} before trying again, or the notes come back twice.`
      : "What it had already written was removed again. Try again once that's sorted out."}`);
  }
  // Seventh fix review: still the trash item read above? Its name comes from
  // the folder and the note's title, so the note restored, edited and deleted
  // again on another device lands on this path; removing it lost that copy.
  // Replaced: what this wrote is removed again, the new trash item kept (as
  // the encrypted restore).
  if (await lockedFileState(app, blobPath, zip) === "changed") {
    throw new LockedFileReplacedError(await removeCreated(app, created), false, "plaintrash");
  }
  // 0.211.6 (L3): the bundle is the ONLY copy of these notes, so it goes only
  // after a complete restore (above). Fifth fix review of round 2: a bundle
  // that won't go (a sync client holding it) undoes the restore instead of
  // leaving the notes twice (a retry brought them back again).
  await removeBundleOrUndo(app, blobPath, () => removeCreated(app, created), "trash file");
  try { await app.vault.adapter.remove(sidecarPath(blobPath)); } catch { /* may not exist */ }
  return { notesWritten: summary.notesWritten, restoredTo: dest, idRemap: summary.idRemap };
}

/** List plaintext trash bundles (`.stashpack`) across the given per-folder trash
 *  dirs. Kept separate from `listDeletedBlobs` (encrypted-only) so rotation /
 *  re-encrypt / removal code never mistakes a plaintext bundle for an encrypted one. */
export async function listPlaintextTrashBundles(app: App, dirs: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const dir of dirs) {
    try {
      out.push(...(await listTrashDirFiles(app, dir)).filter((f) => f.endsWith(`.${STASHPACK_EXT}`)));
    } catch { /* skip unreadable dir */ }
  }
  return out;
}

/** Permanently delete an encrypted-trash item: the `.stashenc` blob AND its
 *  `.stashmeta` sidecar. No decrypt, no restore — the content is GONE forever.
 *  Callers MUST confirm first (it's irreversible). 0.112.3. */
export async function purgeDeletedBlob(
  app: App, blobPath: string, alsoCheck: readonly string[] = [],
  readHead?: (p: string, n: number) => Promise<Uint8Array | null>,
): Promise<void> {
  // 0.636.0: a split locked subtree's parts go too (found before the index goes).
  const groupDir = await groupDirOf(app.vault.adapter, blobPath, readHead);
  // Fix review 2: not while another locked file uses the same parts folder
  // (a put-back remainder next to the whole copy): this purge has no key to
  // tell its own parts apart, so they stay as sealed leftovers. `alsoCheck`
  // (fix review 4: the locked-notes registry) finds one in a third folder;
  // `readHead` (fix review 5: the plugin's readFirstBytes) reads only each
  // neighbour's header where the platform can.
  const sharedWith = groupDir ? await groupDirSharedWith(app.vault.adapter, blobPath, groupDir, alsoCheck, undefined, readHead) : null;
  await app.vault.adapter.remove(blobPath);
  if (!sharedWith) await removeGroupDir(app.vault.adapter, groupDir);
  try { await app.vault.adapter.remove(sidecarPath(blobPath)); } catch { /* sidecar may not exist */ }
}

// ------- v2 backfill: encrypt Obsidian's pre-existing plaintext trash -------

/** Obsidian's in-vault trash folder ("Deleted files" → "Move to vault trash"). */
export const OBSIDIAN_TRASH_DIR = ".trash";

async function listFilesRecursive(app: App, dir: string): Promise<string[]> {
  const out: string[] = [];
  const queue = [dir];
  while (queue.length) {
    const d = queue.shift()!;
    let listing;
    try { listing = await app.vault.adapter.list(d); } catch { continue; }
    out.push(...listing.files);
    queue.push(...listing.folders);
  }
  return out;
}

/** A `.trash/` zip entry's relative path, validated segment-by-segment (the
 *  blob could be tampered with like any sidecar — never let an entry escape
 *  `.trash/`). Returns null for unsafe names. */
function safeTrashRelPath(name: string): string | null {
  const segs = name.split("/").filter(Boolean);
  if (segs.length === 0) return null;
  for (const s of segs) {
    if (s === ".." || s === "." || s.includes("\\") || /^[a-zA-Z]:/.test(s)) return null;
  }
  return segs.join("/");
}

/** v2 backfill ("Encrypt existing trash"): sweep everything in Obsidian's
 *  plaintext `.trash/` into ONE encrypted blob in `_deleted/`, then permanently
 *  remove the plaintext. `.trash` contents are arbitrary files (not Stashpad
 *  bundles), so the blob is a RAW zip of the tree, marked kind:"rawtrash";
 *  restore unzips it back into `.trash/`. Same safety rails as lock: read-back
 *  blob verify before any delete, mtime guard, unpurged reporting. Returns
 *  null when `.trash/` has nothing in it. */
export async function backfillTrashEncrypt(
  app: App, dek: Uint8Array, deletedAt: string, hideTitle = false,
): Promise<{ blobPath: string; fileCount: number; unpurged: string[] } | null> {
  if (!(await app.vault.adapter.exists(OBSIDIAN_TRASH_DIR))) return null;
  const files = await listFilesRecursive(app, OBSIDIAN_TRASH_DIR);
  if (files.length === 0) return null;

  const zipEntries: { name: string; data: ArrayBuffer }[] = [];
  const mtimes = new Map<string, number>();
  for (const path of files) {
    const rel = path.slice(OBSIDIAN_TRASH_DIR.length + 1);
    zipEntries.push({ name: `files/${rel}`, data: await readQuiet(app, path, "a file in Obsidian's trash", "Nothing was encrypted.") });
    try { const st = await app.vault.adapter.stat(path); if (st) mtimes.set(path, st.mtime); } catch { /* no baseline */ }
  }
  const zipBytes = await zipFiles(zipEntries);
  assertZipReopens(zipBytes, "encrypt");   // 0.648.0 (fix review): like every other builder
  const blob = await encryptWithKey(zipBytes, dek);
  const back = await decryptWithKey(blob, dek);
  if (back.length !== zipBytes.length) throw new Error("Encryption self-check failed (size).");
  for (let i = 0; i < zipBytes.length; i++) if (back[i] !== zipBytes[i]) throw new Error("Encryption self-check failed (content).");

  if (!(await app.vault.adapter.exists(DELETED_DIR))) await app.vault.adapter.mkdir(DELETED_DIR);
  const base = hideTitle ? safeBlobBase(`trash-${deletedAt.replace(/[^0-9]/g, "").slice(0, 14)}`) : safeBlobBase("Obsidian trash backfill");
  let blobPath = `${DELETED_DIR}/${base}.${STASHENC_EXT}`;
  for (let n = 1; await app.vault.adapter.exists(blobPath); n++) blobPath = `${DELETED_DIR}/${base} (${n}).${STASHENC_EXT}`;
  await writeBlobVerified(app, blobPath, blob);

  const meta: DeletedMeta = {
    v: 1, kind: "rawtrash", originalFolder: OBSIDIAN_TRASH_DIR, parentId: null,
    title: hideTitle ? "" : "Obsidian trash (backfill)", count: files.length,
    created: deletedAt, rootId: "", deletedAt,
  };
  try { await app.vault.adapter.write(sidecarPath(blobPath), JSON.stringify(meta)); }
  catch (e) { console.warn("[Stashpad] couldn't write backfill sidecar", e); }

  // Permanently remove the plaintext trash files (same rationale + rails as
  // purgeSubtreePlaintext — but these aren't TFiles, so adapter.remove).
  const unpurged: string[] = [];
  for (const path of files) {
    const baseline = mtimes.get(path);
    try {
      if (baseline != null) {
        const st = await app.vault.adapter.stat(path);
        if (st && st.mtime !== baseline) { unpurged.push(path); continue; }
      }
      await app.vault.adapter.remove(path);
    } catch (e) { console.warn("[Stashpad] couldn't delete trash file", path, e); unpurged.push(path); }
  }
  return { blobPath, fileCount: files.length, unpurged };
}

/** Restore a kind:"rawtrash" blob: decrypt + unzip back into `.trash/`, then
 *  remove the blob + sidecar. Existing files are never overwritten (suffix). */
export async function restoreRawTrash(app: App, blobPath: string, dek: Uint8Array): Promise<{ filesWritten: number }> {
  const blob = new Uint8Array(await readQuiet(app, blobPath, "the encrypted file", "Nothing was changed."));
  if (!isEncryptedStash(blob)) throw new Error("Not an encrypted bundle.");
  const zipBytes = await decryptWithKey(blob, dek);
  const zip = await unzipFiles(zipBytes, OWN_BUNDLE_CAPS);   // 0.648.0: Stashpad's own bundle
  const written = await writeRawFilesAllOrNothing(app, zip, OBSIDIAN_TRASH_DIR);
  await removeBundleOrUndo(app, blobPath, () => removeRawWritten(app, written));
  try { await app.vault.adapter.remove(sidecarPath(blobPath)); } catch { /* may not exist */ }
  return { filesWritten: written.length };
}

/** 0.648.0 (review round 2): a raw bundle's files (`files/<rel path>`) written
 *  under `root`, all or nothing. Every name is checked first (a bundle with
 *  a name the writer refuses writes nothing: it used to skip that file and
 *  then remove the bundle, so the file was gone); existing files are never
 *  overwritten (a ` (n)` suffix); if a write fails, every file written is
 *  removed again (newest first, for good: plain copies of what the bundle
 *  still holds) and the error says whether any couldn't be. The caller
 *  removes the bundle only after this returns. */
async function writeRawFilesAllOrNothing(app: App, zip: Record<string, Uint8Array>, root: string): Promise<string[]> {
  // Fix review R2-A: plain files only. A bundle of notes behind a sidecar
  // saying "rawfolder" wrote nothing and was then removed: the notes were gone.
  if (Object.keys(zip).some((k) => !k.startsWith("files/"))) {
    throw new Error("It holds notes, not plain files, so it wasn't unlocked as a folder. Nothing was changed.");
  }
  const plan: { rel: string; data: Uint8Array }[] = [];
  let renamed = 0;
  for (const [name, data] of Object.entries(zip)) {
    const raw = name.slice("files/".length);
    // Fix review R2-A: a name an older version bundled that this one won't
    // write as is (a `\`, a `c:`-like part) is written under a safe name
    // (`_` in their place) rather than refused: refusing made the whole
    // bundle, every other file in it too, impossible to open. Only a `.` /
    // `..` part (never made by a lock: a tampered bundle) refuses.
    let rel = safeTrashRelPath(raw);
    if (!rel) {
      const segs = raw.split("/").filter(Boolean);
      if (!segs.length || segs.some((s) => s === "." || s === "..")) { console.warn("[Stashpad] unsafe file name in an encrypted folder bundle", raw); throw new Error("It holds a file whose name can't be written here (listed in the developer console), so nothing was written and the encrypted copy is kept."); }
      rel = segs.map((s) => s.replace(/\\/g, "_").replace(/^([a-zA-Z]):/, "$1_")).join("/");
      renamed++;
    }
    plan.push({ rel, data });
  }
  if (!plan.length) throw new Error("It holds no files, so nothing was written and the encrypted copy is kept.");
  if (renamed) console.warn(`[Stashpad] ${renamed} file name(s) in an encrypted folder couldn't be written as they were: written with "_" in place of the backslash or drive-like part`);
  const created: string[] = [];
  try {
    for (const { rel, data } of plan) {
      const dir = `${root}/${rel}`.split("/").slice(0, -1).join("/");
      let cur = "";
      for (const seg of dir.split("/")) { cur = cur ? `${cur}/${seg}` : seg; if (cur && !(await app.vault.adapter.exists(cur))) await app.vault.adapter.mkdir(cur); }
      let dest = `${root}/${rel}`;
      for (let n = 1; await app.vault.adapter.exists(dest); n++) dest = `${root}/${rel.replace(/(\.[^./]*)?$/, ` (${n})$1`)}`;
      await app.vault.adapter.writeBinary(dest, data.slice().buffer);
      created.push(dest);
    }
  } catch (e) {
    let left = 0;
    for (const p of [...created].reverse()) { try { await app.vault.adapter.remove(p); } catch { left++; } }
    console.warn("[Stashpad] couldn't write every file, so what was written is removed again", e);
    throw new Error(`Couldn't write every file${fsCodeWords(e) || " (disk full, a name this system won't accept, or a file in use?)"}, so the encrypted copy is kept. ${left ? `${left} of the files already written couldn't be removed again (plain copies; the encrypted copy still holds them).` : "The files already written were removed again."}`);
  }
  return created;
}

/** Remove raw files a write made (newest first); how many couldn't be. */
async function removeRawWritten(app: App, created: readonly string[]): Promise<number> {
  let left = 0;
  for (const p of [...created].reverse()) { try { await app.vault.adapter.remove(p); } catch { left++; } }
  return left;
}

// (keyfile-removal Phase 4 / 0.142.0: the Phase-B key-rotation blob helpers
// — writeRotatedBlob / rewrapDeletedSidecar / deletedBlobsForKeyId /
// commitRotatedBlob / cleanupRotTemps / listRotTemps — were removed with DEK
// rotation. `.stashenc.rot` temps are no longer produced.)

// ---- Generic (non-Stashpad) folder encryption: bundle a whole folder ----

/** Encrypt an ARBITRARY folder (any file types, not Stashpad notes) into a single
 *  `.stashenc` bundle living inside the folder, then delete the originals. Reuses the
 *  raw-zip path (like the trash backfill). `keyId` is the folder key it's encrypted
 *  under (stamped in the sidecar so decrypt resolves the right key). */
export async function lockRawFolder(app: App, folder: string, dek: Uint8Array, keyId: string | undefined, stamp: string): Promise<{ blobPath: string; fileCount: number; unpurged: string[]; away: LockedAway }> {
  const cleaned = folder.replace(/^\/+|\/+$/g, "");
  // 0.648.0 (review round 1): never the vault itself (its path is ""), and
  // never Obsidian's config folder or anything inside it: a raw bundle of
  // those would sweep up every file in the vault, the plugin's own code and
  // settings included, and then delete the originals.
  const config = app.vault.configDir.replace(/^\/+|\/+$/g, "");
  if (!cleaned || cleaned === config || cleaned.startsWith(`${config}/`)) throw new Error("That folder can't be encrypted as a whole.");
  const why = historyFolderRefusal(app, cleaned);
  if (why) throw new Error(why);
  return withEditHistory(app, () => rawFilesIn(app, cleaned), () => lockRawFiles(app, cleaned, dek, keyId, stamp));
}

async function rawFilesIn(app: App, cleaned: string): Promise<string[]> {
  // 0.209.4 CRITICAL FIX: NEVER bundle (and therefore never purge) the folder's own
  // `.stashkey`. It lives INSIDE the folder, and listFilesRecursive walks
  // `adapter.list()` — the adapter, which returns dotfiles even though
  // `vault.getAbstractFileByPath()` does not (verified live). Before this filter,
  // encrypting a raw folder zipped the only wrap of the DEK into the blob and then
  // deleted it. Decrypt kept working for the rest of the session because the DEK is
  // cached in `folderSessionKeys`, so the failure only appeared after a restart —
  // at which point the content was permanently undecryptable. Any new sidecar that
  // holds key material must be added here too.
  // 0.615.0: `isKeystoreFile` names every file the keystore writes: `.stashkey`,
  // its visible copy `_stashpad-key.stashkey`, and the `.tmp`/`.bak` staging and
  // rollback files of both. Encrypting any of them would wrap the key under itself
  // and make the folder unrecoverable, exactly as encrypting `.stashkey` would.
  return (await listFilesRecursive(app, cleaned)).filter((f) =>
    !f.endsWith(`.${STASHENC_EXT}`)
    && !f.endsWith(`.${STASHMETA_EXT}`)
    && !isKeystoreFile(f));
}

async function lockRawFiles(app: App, cleaned: string, dek: Uint8Array, keyId: string | undefined, stamp: string): Promise<{ blobPath: string; fileCount: number; unpurged: string[]; away: LockedAway }> {
  const files = await rawFilesIn(app, cleaned);
  if (files.length === 0) throw new Error("This folder has no files to encrypt.");
  // 0.648.0 (review round 2): never bundle (and purge) a file its own unlock
  // refuses to write (a `\` in a name, a `c:`-like segment: legal on macOS
  // and Linux): it was lost for good at the unlock. Refused before anything
  // changes.
  const unwritable = files.filter((p) => !safeTrashRelPath(p.slice(cleaned.length + 1)));
  if (unwritable.length) {
    console.warn("[Stashpad] files whose names a folder bundle can't hold", unwritable);
    throw new Error(`${unwritable.length === 1 ? "A file" : `${unwritable.length} files`} in this folder ${unwritable.length === 1 ? "has a name" : "have names"} an encrypted folder can't hold (a backslash, or a part like “c:”). Rename ${unwritable.length === 1 ? "it" : "them"} first (listed in the developer console). Nothing was changed.`);
  }
  const entries: { name: string; data: ArrayBuffer }[] = [];
  const mtimes = new Map<string, number>();
  for (const p of files) {
    entries.push({ name: `files/${p.slice(cleaned.length + 1)}`, data: await readQuiet(app, p, "a file in this folder", "Nothing was encrypted.") });
    try { const st = await app.vault.adapter.stat(p); if (st) mtimes.set(p, st.mtime); } catch { /* no baseline */ }
  }
  const zipBytes = await zipFiles(entries);
  assertZipReopens(zipBytes, "encrypt");
  const blob = await encryptWithKey(zipBytes, dek);
  const back = await decryptWithKey(blob, dek);
  if (back.length !== zipBytes.length) throw new Error("Encryption self-check failed (size).");
  for (let i = 0; i < zipBytes.length; i++) if (back[i] !== zipBytes[i]) throw new Error("Encryption self-check failed (content).");
  const base = safeBlobBase(cleaned.split("/").pop() || "folder");
  let blobPath = `${cleaned}/${base}.${STASHENC_EXT}`;
  for (let n = 1; await app.vault.adapter.exists(blobPath); n++) blobPath = `${cleaned}/${base} (${n}).${STASHENC_EXT}`;
  await writeBlobVerified(app, blobPath, blob);
  const meta: DeletedMeta = { v: 1, kind: "rawfolder", originalFolder: cleaned, parentId: null, title: cleaned.split("/").pop() || "", count: files.length, created: stamp, rootId: "", deletedAt: stamp, ...(keyId ? { keyId } : {}) };
  try { await app.vault.adapter.write(sidecarPath(blobPath), JSON.stringify(meta)); }
  catch (e) {
    // 0.648.0 (review round 1): the sidecar's `kind: "rawfolder"` is the only
    // way "Decrypt with Stashpad" finds this bundle (rawFolderBlobIn,
    // listRawFolderBlobs). Without it the files were deleted and the bundle
    // looked like nothing at all. Same rule as the trash deletes (0.140.8):
    // roll the bundle back and keep the files.
    console.warn("[Stashpad] couldn't write rawfolder sidecar — aborting, keeping the files", e);
    try { await app.vault.adapter.remove(blobPath); } catch { /* an orphan bundle; the files are safe */ }
    throw new Error("Couldn't write the encrypted folder's bookkeeping file, so nothing was encrypted (the files are kept as they were).");
  }
  // Second guard, independent of the filter above: if the folder key is not still
  // readable at this point, something removed or swallowed it and deleting the
  // originals would strand the blob forever. Fail loudly with the plaintext intact
  // rather than completing a lock nobody can undo.
  if (!(await new FolderKeystore(app).hasFile(cleaned))) {
    throw new Error(
      "Refusing to finish encrypting: this folder's key file (.stashkey) is missing, "
      + "so the encrypted bundle could never be opened. Nothing was deleted.",
    );
  }
  const notes: NamedNote[] = files.flatMap((p) => {
    const file = app.vault.getAbstractFileByPath(p);
    const id = file instanceof TFile ? readId(app.metadataCache.getFileCache(file)?.frontmatter?.id) : null;
    return file instanceof TFile && id ? [{ id, file }] : [];
  });
  const titles = await titlesOf(app, notes);   // read while the notes are there
  const unpurged: string[] = [];
  for (const p of files) {
    const baseline = mtimes.get(p);
    try {
      if (baseline != null) { const st = await app.vault.adapter.stat(p); if (st && st.mtime !== baseline) { unpurged.push(p); continue; } }
      await app.vault.adapter.remove(p);
    } catch (e) { console.warn("[Stashpad] couldn't delete file", p, e); unpurged.push(p); }
  }
  // Gap 5: prune subdirectories emptied by the deletion (deepest first) so the folder
  // isn't left full of hollow dirs. Never touch `cleaned` itself (it holds the blob).
  if (unpurged.length === 0) {
    const subdirs = [...new Set(files.map((p) => p.slice(0, p.lastIndexOf("/"))))]
      .filter((d) => d.length > cleaned.length)
      .sort((a, b) => b.length - a.length);
    for (const d of subdirs) {
      // rmdir's 2nd arg must be `true` even for an empty dir — with `false` the adapter
      // calls file-`rm` and fails EISDIR. We've already confirmed it's empty, so recursing
      // removes nothing extra.
      try { const l = await app.vault.adapter.list(d); if (!l.files.length && !l.folders.length) await app.vault.adapter.rmdir(d, true); } catch { /* keep non-empty/locked dirs */ }
    }
  }
  return { blobPath, fileCount: files.length, unpurged, away: await goneOf(app, cleaned, notes, titles, files.filter((p) => !titles.has(p)), new Set(unpurged)) };
}

/** 0.277.1: encrypt a SINGLE loose file in place into a standalone `.stashenc`
 *  (kind:"rawfolder", so the existing `unlockRawFolder` + "Decrypt a folder
 *  bundle…" picker restore it), then delete the plaintext. Used by the orphaned-
 *  companion sweep for the rare case where a plaintext companion's owning note is
 *  gone entirely (no blob to fold it into) — it still gets protected rather than
 *  left readable or deleted. RAM-first + verify-before-purge, like every lock. */
export async function lockLooseFile(
  app: App, filePath: string, dek: Uint8Array, keyId: string | undefined, stamp: string,
): Promise<{ blobPath: string }> {
  const folder = filePath.replace(/\/[^/]*$/, "").replace(/\/+$/, "");
  const name = filePath.slice(filePath.lastIndexOf("/") + 1);
  if (!name) throw new Error("Bad companion path.");
  // 0.648.0 (review round 2): not a name its unlock refuses (see lockRawFolder).
  if (!safeTrashRelPath(name)) throw new Error("This file's name can't be held in an encrypted bundle (a backslash, or a part like “c:”). Nothing was changed.");
  let baseline: number | null = null;
  try { const st = await app.vault.adapter.stat(filePath); if (st) baseline = st.mtime; } catch { /* no baseline */ }
  const entries = [{ name: `files/${name}`, data: await readQuiet(app, filePath, "the file", "Nothing was encrypted.") }];
  const zipBytes = await zipFiles(entries);
  assertZipReopens(zipBytes, "encrypt");
  const blob = await encryptWithKey(zipBytes, dek);
  const back = await decryptWithKey(blob, dek);
  if (back.length !== zipBytes.length) throw new Error("Encryption self-check failed (size).");
  for (let i = 0; i < zipBytes.length; i++) if (back[i] !== zipBytes[i]) throw new Error("Encryption self-check failed (content).");
  const base = safeBlobBase(name.replace(/\.[^./]*$/, "") || "companion");
  let blobPath = `${folder}/${base}.${STASHENC_EXT}`;
  for (let n = 1; await app.vault.adapter.exists(blobPath); n++) blobPath = `${folder}/${base} (${n}).${STASHENC_EXT}`;
  await writeBlobVerified(app, blobPath, blob);
  const meta: DeletedMeta = { v: 1, kind: "rawfolder", originalFolder: folder, parentId: null, title: name, count: 1, created: stamp, rootId: "", deletedAt: stamp, ...(keyId ? { keyId } : {}) };
  try { await app.vault.adapter.write(sidecarPath(blobPath), JSON.stringify(meta)); }
  catch (e) {
    console.warn("[Stashpad] couldn't write loose-companion sidecar — aborting, keeping plaintext", e);
    try { await app.vault.adapter.remove(blobPath); } catch { /* leave orphan blob; plaintext safe */ }
    throw new Error("Couldn't write companion metadata — nothing was deleted.");
  }
  // Mid-op edit guard: don't destroy a newer copy than the one we bundled.
  if (baseline != null) {
    try { const st = await app.vault.adapter.stat(filePath); if (st && st.mtime !== baseline) throw new Error("changed"); }
    catch (e) {
      if ((e as Error).message === "changed") {
        console.warn("[Stashpad] companion changed mid-lock — keeping plaintext", filePath);
        try { await app.vault.adapter.remove(blobPath); await app.vault.adapter.remove(sidecarPath(blobPath)); } catch { /* */ }
        throw new Error("The companion changed during encryption — nothing was deleted.");
      }
    }
  }
  try { await app.vault.adapter.remove(filePath); }
  catch (e) {
    // Blob is good but plaintext couldn't be removed — surface, don't silently claim success.
    console.warn("[Stashpad] couldn't delete plaintext companion after locking", filePath, e);
    throw new Error(`Encrypted the companion but couldn't remove its plaintext${fsCodeWords(e)}.`);
  }
  return { blobPath };
}

/** Decrypt a kind:"rawfolder" bundle back into its folder, then remove the blob +
 *  sidecar. Existing files are never overwritten (suffix). */
export async function unlockRawFolder(app: App, blobPath: string, dek: Uint8Array): Promise<{ filesWritten: number; folder: string }> {
  const blob = new Uint8Array(await readQuiet(app, blobPath, "the encrypted file", "Nothing was changed."));
  if (!isEncryptedStash(blob)) throw new Error("Not an encrypted bundle.");
  const meta = await readDeletedMeta(app, blobPath);
  const folder = safeVaultFolder(meta?.originalFolder) ?? blobPath.replace(/\/[^/]*$/, "");
  // 0.648.0 (review round 2): never into Obsidian's config folder (the
  // sidecar is plain and syncs: a hand-edited `originalFolder` could aim
  // the files there), the same folder the lock refuses.
  // Fix review R2-A: case-insensitive (macOS and Windows disks are).
  const config = app.vault.configDir.replace(/^\/+|\/+$/g, "").toLowerCase();
  const target = folder.toLowerCase();
  if (target === config || target.startsWith(`${config}/`)) throw new Error("This encrypted folder's bookkeeping file points into Obsidian's settings folder, so it wasn't unlocked there. Nothing was changed.");
  const zipBytes = await decryptWithKey(blob, dek);
  const zip = await unzipFiles(zipBytes, OWN_BUNDLE_CAPS);   // 0.648.0: Stashpad's own bundle
  return await writeRawFolderFiles(app, blobPath, zip, folder, blob);
}

/** 0.637.0 (Convert to secure folder, blind review round 56): a kind
 *  "rawfolder" / "rawtrash" bundle (a locked single file or folder) opened
 *  with the first of `deks` that opens it, its files written into
 *  `destFolder` instead of where they came from (a secure folder's "Locked
 *  files from another device": its key is the only one that opens it, and
 *  the secure folder can't hold its files). Null: no key opens it, or it
 *  isn't a readable bundle (nothing written). "notes": it opens but holds
 *  something besides plain files (a group of notes under a wrong sidecar):
 *  nothing written, the caller unlocks it as notes (written as files, the
 *  bundle would be removed with its notes in no file). Throws: it stopped
 *  part-way. */
export async function unlockRawFolderInto(app: App, blobPath: string, deks: readonly Uint8Array[], destFolder: string): Promise<{ filesWritten: number; folder: string } | "notes" | null> {
  const blob = new Uint8Array(await readQuiet(app, blobPath, "the encrypted file", "Nothing was changed."));
  if (!isEncryptedStash(blob)) return null;
  for (const dek of deks) {
    let zip: Awaited<ReturnType<typeof unzipFiles>>;
    try { zip = await unzipFiles(await decryptWithKey(blob, dek), OWN_BUNDLE_CAPS); } catch { continue; }
    if (Object.keys(zip).some((k) => !k.startsWith("files/"))) return "notes";
    return await writeRawFolderFiles(app, blobPath, zip, destFolder.replace(/^\/+|\/+$/g, ""), blob);
  }
  return null;
}

async function writeRawFolderFiles(app: App, blobPath: string, zip: Awaited<ReturnType<typeof unzipFiles>>, folder: string, was: Uint8Array): Promise<{ filesWritten: number; folder: string }> {
  // 0.648.0 (review round 2): all or nothing, every name checked first.
  const created = await writeRawFilesAllOrNothing(app, zip, folder);
  const written = created.length;
  // Fix review of slice (c): still the locked file decrypted (the folder
  // locked again on another device lands on the same path)? Replaced: what
  // this wrote is removed again, the new one kept.
  if (await lockedFileState(app, blobPath, was) === "changed") {
    throw new LockedFileReplacedError(await removeRawWritten(app, created), false, "folder");
  }
  await removeBundleOrUndo(app, blobPath, () => removeRawWritten(app, created));
  try { await app.vault.adapter.remove(sidecarPath(blobPath)); } catch { /* */ }
  return { filesWritten: written, folder };
}

/** The kind:"rawfolder" blob in a folder (the bundle from lockRawFolder), or null. */
export async function rawFolderBlobIn(app: App, folder: string): Promise<string | null> {
  const cleaned = folder.replace(/\/+$/, "");
  try {
    const listing = await app.vault.adapter.list(cleaned);
    for (const f of listing.files) {
      if (!f.endsWith(`.${STASHENC_EXT}`)) continue;
      const m = await readDeletedMeta(app, f);
      if (m?.kind === "rawfolder") return f;
    }
  } catch { /* no folder */ }
  return null;
}

/** Every kind:"rawfolder" bundle in the vault, as {folder, blobPath}. Scans the
 *  `.stashenc` files Obsidian has indexed and keeps those whose sidecar is rawfolder.
 *  Used by the command-palette "Decrypt a folder bundle…" picker (gap 4). */
export async function listRawFolderBlobs(app: App): Promise<{ folder: string; blobPath: string }[]> {
  const out: { folder: string; blobPath: string }[] = [];
  for (const f of app.vault.getFiles()) {
    if (f.extension !== STASHENC_EXT) continue;
    try { const m = await readDeletedMeta(app, f.path); if (m?.kind === "rawfolder") out.push({ folder: f.parent?.path?.replace(/\/+$/, "") ?? "", blobPath: f.path }); } catch { /* skip */ }
  }
  return out;
}

/** 0.137.0: a Stashpad folder's own trash subfolder (per-folder trash). */
export function trashSubfolderOf(folder: string): string {
  return `${(folder || "").replace(/\/+$/, "")}/trash`;
}

/** 0.558.0: the trash dir a blob's directory belongs to, or "" when it isn't
 *  a per-folder trash. Covers `<f>/trash` and one level down for a folded
 *  folder's trash (`<f>/trash/from-<name>`, see src/folder-fold.ts). */
export function perFolderTrashDirOf(dir: string): string {
  const d = (dir || "").replace(/\/+$/, "");
  if (/(^|\/)trash$/.test(d)) return d;
  const m = /^(.*(?:^|\/)trash)\/from-[^/]+$/.exec(d);
  return m ? m[1] : "";
}

/** List `dir` and its `from-*` subfolders (a folded folder's merged trash). */
async function listTrashDirFiles(app: App, dir: string): Promise<string[]> {
  if (!(await app.vault.adapter.exists(dir))) return [];
  const listing = await app.vault.adapter.list(dir);
  const out = [...listing.files];
  for (const sub of listing.folders) {
    if (!/\/from-[^/]+$/.test(sub)) continue;
    try { out.push(...(await app.vault.adapter.list(sub)).files); } catch { /* skip unreadable */ }
  }
  return out;
}

/** All encrypted-deleted blob paths: the legacy vault-level `_deleted/` UNION
 *  (0.137.0) every per-folder `trash/` subfolder passed in `extraDirs`. */
export async function listDeletedBlobs(app: App, extraDirs: string[] = []): Promise<string[]> {
  const out: string[] = [];
  for (const dir of [DELETED_DIR, ...extraDirs]) {
    try {
      // Per-folder trash also looks one level down (a folded folder's from-*).
      const files = dir === DELETED_DIR
        ? (await app.vault.adapter.exists(dir) ? (await app.vault.adapter.list(dir)).files : [])
        : await listTrashDirFiles(app, dir);
      out.push(...files.filter((f) => f.endsWith(`.${STASHENC_EXT}`)));
    } catch { /* skip unreadable dir */ }
  }
  // Seventh fix review: once each (a `_deleted/<sub>` dir and its `from-*`
  // both listed it; "Discard trash" purged it twice, and the second failed).
  return [...new Set(out)];
}
