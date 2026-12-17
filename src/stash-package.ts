import { App, type TAbstractFile, TFile, parseYaml, stringifyYaml } from "obsidian";
import { markMadeHere } from "./local-arrivals";
import { OWN_BUNDLE_CAPS, UNTRUSTED_CAPS, bytesToStr, unzipFiles, zipFiles, type ZipEntry } from "./zip";
import { importedCopyId, importedCopyOf, newId, readId } from "./id-service";
import { claimLanded, type IdClaims } from "./claimed-ids";
import { adoptOrder, orderAmong } from "./order-store";
import { holdsNoPlain, inSecureFolder, noPlainReason } from "./secure-write-guard";
import { ROOT_ID, RESERVED_FRONTMATTER, attachmentLinkPath, inNoteTree, toAttachmentLink, type StashpadId } from "./types";
import { rightIn } from "./stashpad-notes";
import { frontmatterParts, importedNoteText, lockedNoteText } from "./frontmatter-patch";
import { fsCodeWords } from "./fs-error-words";
import { attachmentStampMs } from "./slug-service";
import { attachmentList, attachmentRefParts } from "./attachment-refs";

/** 0.637.3: Obsidian's YAML functions, for patchFrontmatter. */
const YAML = { parse: parseYaml, stringify: stringifyYaml };

export const STASH_EXT = "stash";
export const SCHEMA_VERSION = 1;

/** 0.77.11 (security): collapse a ZIP entry name to a safe, single-segment
 *  filename — defends against zip-slip. A crafted .stash could contain
 *  entries like `attachments/../../../.obsidian/evil.js`; without this the
 *  `..` segments would let the write escape the destination folder (and
 *  potentially the vault). We keep only the final path segment and reject
 *  anything that's empty or still dot-only. Returns "" to signal "skip". */
export function safeZipEntryName(name: string): string {
  // Last segment after either separator; drops all directory components,
  // which also neutralises any `..` parts.
  const base = name.split(/[\\/]/).pop() ?? "";
  const trimmed = base.trim();
  if (!trimmed || trimmed === "." || trimmed === "..") return "";
  // Belt-and-suspenders: no separators survive.
  // 0.648.0 (review round 2, H): `..` INSIDE one name (`final..png`) is an
  // ordinary file name: it can't climb out of a folder once the directories
  // are gone (only a whole `.` / `..` can, refused above). Rejecting it lost
  // such an attachment for good: the lock bundled and purged it, the unlock
  // skipped it silently and then removed the locked copy. And the name is
  // kept as it is (a leading/trailing space trimmed away no longer matched
  // the note's link or its companions' stem).
  if (trimmed.includes("/") || trimmed.includes("\\")) return "";
  return base;
}
// 0.209.1: the lookahead requires a non-space target, so `![[  ]]` is not
// collected as an attachment named "  " (which then failed to resolve and
// emitted a spurious "Missing attachment" warning on every export).
// 0.211.4 (F1): `[` is excluded from every class so a run of unterminated `![[`
// can't be rescanned quadratically. Previously each `![[` position scanned forward
// to the next `]`, so a note full of `![[` cost O(n²): measured 754ms at 60KB,
// 12.1s at 240KB, a clean 4x per doubling — an outright freeze on the main thread
// during export/import, reachable from any note body. Excluding `[` bounds each
// attempt at the next bracket, which makes it linear (960KB: 3ms). This is also
// strictly more correct, since an Obsidian link target cannot contain `[` or `]`;
// verified behaviour-identical to the old pattern across the alias, space, path,
// empty-target and adjacent-link cases.
const ATTACHMENT_LINK_RE = /!\[\[(?=[^[\]|]*[^\s[\]|])([^[\]|]+)(?:\|[^[\]]+)?\]\]/g;
/** The same, and plain links too: group 1 is the `!`, group 2 the target. */
const ANY_LINK_RE = /(!?)\[\[(?=[^[\]|]*[^\s[\]|])([^[\]|]+)(?:\|[^[\]]+)?\]\]/g;

export interface StashManifest {
  stashSchema: number;
  exportedAt: string;
  sourceFolder: string;
  noteCount: number;
  rootIds: StashpadId[];
  /** Optional hex→friendly-name map (e.g. from the web importer). Merged into
   *  the destination folder's color aliases on import so the names show in the
   *  plugin's color UI. Keys are lowercase `#rrggbb`. */
  colorAliases?: Record<string, string>;
  /** 0.277.0: plaintext companion/sidecar files (e.g. Edit History's `.edtz`)
   *  bundled ALONGSIDE their owning note so encryption doesn't leave them
   *  readable on disk. Each record maps a stored `companions/<i>` entry to the
   *  note it belongs to (`noteStem` = the note's zip-entry basename) and carries
   *  the companion's original filename so unlock can re-pair it by extension.
   *  Only populated on encryption paths (notes carry a `companions` list); plain
   *  exports never set it. */
  companions?: { i: number; noteStem: string; name: string; /** 0.653.46: the note's version history, not a file beside it. */ history?: true }[];
  /** 0.451.0: companion sidecars for BUNDLED ATTACHMENTS (incl. embedded canvas/
   *  base — a text file the history plugin versions too). Paired by the
   *  attachment's zip BUNDLE name (`attName`, e.g. `diagram.svg`) rather than a
   *  note stem, so unlock restores each next to the possibly-renamed attachment.
   *  `name` is the companion's original filename; ext = name minus `attName`. */
  attachmentCompanions?: { i: number; attName: string; name: string }[];
  /** 0.523.8: bundle attachment name → the vault PATH its bytes were read from.
   *  Written only for lock/trash bundles (the builder got `bundledAttachmentPaths`),
   *  never for shareable `.stash` exports or cross-vault payloads. Restore/unlock
   *  reuses an existing file only at THIS path, not any same-name file in the vault. */
  attachmentOrigins?: Record<string, string>;
  /** 0.653.51: the notes' plain links to bundled files were rewritten too, so the
   *  import points them at its copies. Without it they're as the note had them. */
  linkedFiles?: true;
  /** 0.666.1: the manual order under the bundled notes (parent id → child ids). */
  order?: Record<string, string[]>;
  /** 0.666.1: note entry → links in it to a file the bundle doesn't hold, but whose
   *  name is also a bundled file's (`!` in front: an embed). The import leaves them
   *  as they are; it pointed them at the other note's file. */
  asWritten?: Record<string, string[]>;
}

/** Options shared by importStashZip / importFromFileMap. */
/** The import was called off (see `refuses`, and `stopIfHeld` in the importer).
 *  Nothing is wrong with the bundle: it stays where it is. What was already
 *  written is removed again; `leftBehind` is how many files couldn't be. */
export class ImportRefused extends Error {
  leftBehind = 0;
}

export interface StashImportOptions {
  /** 0.653.46: puts a note's version history from a locked file back (see
   *  NoteHistoryStore.putBack). Returns the file it created, or null. */
  putHistory?: (folder: string, id: string, raw: string) => Promise<string | null>;
  /** Phase 2 review (n) round 1: a set SHARED by every import into one folder
   *  in this session. Its ids count as taken, and every id this import hands
   *  out is added to it in the same synchronous step that claims it, so two
   *  imports running back to back or at the same time (the metadata cache
   *  has not seen the first one's notes yet) never give two notes one id. */
  claimInto?: IdClaims;
  /** 0.695.3: the ids of notes inside the folder's locked files. They're in use
   *  (unlocking brings them back), but nothing can be filed under them. */
  lockedIds?: () => Promise<Iterable<string>>;
  /** 0.653.16 (review (n) r2 M4): a note whose id is already in the folder
   *  with the same text is skipped (its children still go under it) rather
   *  than written again as a renamed copy, so re-importing a bundle adds only
   *  what's new. A note that differs still comes in as a renamed copy. */
  skipUnchanged?: boolean;
  /** 0.666.3: asked when it's this import's turn: why it can't go ahead any
   *  more (the folder became a secure folder, the bundle was moved), or null. */
  refuses?: () => string | null;
  dedupeExisting?: boolean;
  forceNewIds?: boolean;
  reparentRootsTo?: StashpadId | null;
  stripReserved?: boolean;
  /** 0.523.8: is this folder a Stashpad folder? Lets the dedupe fallback for
   *  bundles WITHOUT `attachmentOrigins` skip another Stashpad folder's own
   *  `<folder>/_attachments/` store, while a non-Stashpad folder that happens to
   *  be named `_attachments` (e.g. a universal attachment folder) stays reusable.
   *  Omitted → no skip (the pre-0.523.8 vault-wide lookup). */
  isStashpadFolder?: (folder: string) => boolean;
  /** 0.637.1 (Convert to secure folder, blind review round 58): a file on
   *  disk this says true for is never reused (a copy is written instead): a
   *  plain file still inside a secure folder, which the person is told to
   *  remove, must not become what an unlocked note elsewhere links to. */
  noReuse?: (path: string) => boolean;
  /** 0.642.0 (D, group 2a): the `import_date` to stamp (ISO). A partial unlock
   *  records it in its sealed remainder BEFORE importing, so the notes it
   *  restores without their parent can be found again later. Default: now. */
  importDate?: string;
  /** 0.642.0: parent ids a partial unlock held back. A note whose parent is
   *  one of these lands at the top (it rejoins that parent when it comes
   *  back), never under a note already in the folder that shares the id. */
  heldBackParents?: ReadonlySet<string>;
  /** 0.711.2 (unlock and restore): is this note in the Stashpad, readable or possibly
   *  locked (parentIsIn)? Then the note under it keeps it as its parent. Asked when it
   *  isn't right in the folder; not when the caller says where the top notes go. */
  parentHere?: (id: string) => Promise<boolean>;
  /** 0.713.0 (unlock): the note `was`, which a top note of the bundle names as its
   *  parent, has the id `now`. A note with the id `was` is another one. */
  parentNow?: { was: string; now: string };
  /** 0.648.0 (continuous review, round 1): OUT-param. Every file this import
   *  creates (attachments, their companions, notes, note companions) is
   *  pushed here the moment it lands, so a caller whose import must be all or
   *  nothing (unlock, encrypted-trash restore: the locked copy holds them all)
   *  can remove exactly what it wrote, also when the import throws part-way. */
  createdPaths?: string[];
  /** 0.648.0 (fix review): the zip is one of Stashpad's own lock / trash
   *  bundles (importStashZip unzips it with OWN_BUNDLE_CAPS). */
  ownBundle?: boolean;
}

export interface ExportInput {
  /** Notes to export. Children of these notes will be auto-included.
   *  `companions` (0.277.0) are plaintext sidecars for that note (resolved by the
   *  caller) that ride INSIDE the bundle so encryption protects them too. */
  rootNotes: { id: StashpadId; file: TFile; companions?: TFile[] }[];
  /** Children-of-roots resolver (recursive walk handled by caller). */
  allDescendants: { id: StashpadId; file: TFile; companions?: TFile[] }[];
  /** Folder the source notes live in (for the manifest). */
  sourceFolder: string;
  /** 0.451.0: companion sidecars for the subtree's ATTACHMENTS, keyed by the
   *  attachment's vault PATH (resolved by the caller — encryption paths only).
   *  Bundled next to the attachment binary and restored beside it on unlock so an
   *  attachment's edit history isn't left readable on disk. */
  attachmentCompanionsByPath?: Map<string, TFile[]>;
  /** 0.653.46 (lock / encrypted trash only): note path → its version history. */
  historyByPath?: ReadonlyMap<string, string>;
  /** 0.637.0 (Convert to secure folder, blind review round 31): told each
   *  note's text as read, before the bundle rewrites its frontmatter (that
   *  rewrite drops YAML comments). Round 55: with the note's bundle entry
   *  (`notes/<name>`, unique in the bundle), so the caller can match the text
   *  to exactly that entry (two notes can share an id). */
  onNoteText?: (file: TFile, md: string, entry: string) => void;
  /** 0.516.0: OUT-param (encryption/trash paths only). When given, the builder
   *  adds the vault PATH of every attachment whose bytes it actually wrote into
   *  the bundle. The plaintext purge uses it as its membership test: it may only
   *  permanently delete an attachment that is IN the bundle. Frontmatter-only
   *  `attachments:` entries get a bundle NAME but no bytes, so they're not added. */
  bundledAttachmentPaths?: Set<string>;
  /** 0.653.49 (review (n) r16 M1; exports only): also bundle files attached as
   *  plain links (`[[report.pdf]]`, "Embed attached files" off). A lock leaves
   *  them where they are, and the link with them. */
  linkedFiles?: boolean;
  /** OUT: one line per file the bundle names but doesn't hold (as in warnings.txt). */
  leftOut?: string[];
}

export interface ImportSummary {
  notesWritten: number;
  attachmentsWritten: number;
  collisionsRenamed: number;
  /** 0.653.16: notes skipped because the folder already has them unchanged. */
  alreadyPresent?: number;
  warnings: string[];
  /** Hex→name aliases from the manifest, for the caller to merge into the
   *  destination folder's color aliases (importStashZip has no settings access). */
  colorAliases?: Record<string, string>;
  /** Old id → new id mapping applied on import (identity for kept ids). Lets a
   *  caller (e.g. cross-folder paste) locate the written roots by their source id. */
  idRemap: Record<string, string>;
  /** 0.201.0: vault paths of every note file this import wrote, in write
   *  order. The authoritative list for undo — the tree/metadata cache lags
   *  fresh creates, so deriving paths from it can silently miss files. */
  notePaths: string[];
}

interface ParsedNote {
  originalName: string;
  /** Its entry name in the bundle, without `notes/`. */
  entry: string;
  fm: Record<string, any>;
  body: string;
  /** 0.637.3: the entry's text as stored, so a trusted import can keep the
   *  frontmatter as written (patchFrontmatter) instead of re-serializing it. */
  raw: string;
}

// ---------------- Export ----------------

/** 0.342.0: build the .stash file entries (notes/*, attachments/*, manifest.json)
 *  WITHOUT zipping — so a caller can write them to a folder instead of a zip
 *  (the folder-based cross-vault transfer avoids zip/unzip). buildStashZip is
 *  just this + zipFiles. */
export async function buildStashEntries(app: App, input: ExportInput): Promise<ZipEntry[]> {
  const entries: ZipEntry[] = [];
  const allNotes = dedupeById([...input.rootNotes, ...input.allDescendants]);
  const collectedAtts = new Map<string, ArrayBuffer>(); // BUNDLE name -> binary
  const attOrigins = new Map<string, string>(); // BUNDLE name -> vault path (lock/trash only)
  // 0.211.4 (F2): identity is the vault PATH, not the basename. Two distinct
  // attachments can share a name in different folders (Assets/A/diagram.png and
  // Assets/B/diagram.png); keying the bundle by basename dropped the second and
  // rewrote BOTH notes' links to the one name, so the second note silently
  // rendered the first note's image and the real file never left the vault.
  // Distinct paths now get distinct bundle names, disambiguated on collision, and
  // each note's link is rewritten to the name its own file actually got.
  const bundleNameFor = bundleNamer();
  const warnings: string[] = [];
  const left = new Map<string, string[]>(); // note entry → links to files not in the bundle
  const usedNoteNames = new Set<string>();
  // 0.277.0: companion sidecars are collected as we walk notes and appended after
  // the attachments so their `companions/<i>` indices are stable.
  const companionEntries: ZipEntry[] = [];
  const companionManifest: NonNullable<StashManifest["companions"]> = [];
  // 0.451.0: attachment companions, keyed by the attachment's BUNDLE name so the
  // manifest stays stable if the same attachment is referenced by several notes.
  const attCompanionManifest: { i: number; attName: string; name: string }[] = [];
  const attCompanionsSeen = new Set<string>(); // bundle names already scanned
  const attCompanionsByPath = input.attachmentCompanionsByPath ?? new Map<string, TFile[]>();

  for (const n of allNotes) {
    const md = await readForBundle(() => app.vault.read(n.file), n.file.path, "a note");
    const links = input.linkedFiles ? linkedFileRefs(app, md, n.file.path) : new Map<string, TFile>();
    const refs = [...extractAttachmentRefs(md).map((ref) => ({ ref, to: undefined as TFile | undefined })), ...[...links].map(([ref, to]) => ({ ref, to }))];
    const names = new Map<string, string>(), linkNames = new Map<string, string>();
    const bodyPaths = new Set<string>(); // 0.520.0: gates the frontmatter self-heal
    for (const { ref, to } of refs) {
      if (to && !isAttachedFile(to) && !bodyPaths.has(to.path)) { warnings.push(notBundled(ref, n.file.path)); continue; }
      // 0.209.0: defensive path fallback, NOT a fix for a demonstrated bug.
      // Trynalist's rendering notes report that getFirstLinkpathDest misses a
      // full path with a non-markdown extension; measured against Obsidian
      // 1.13.2 that is NOT true — it resolved "Alpha/Assets/diagram.png",
      // "/Alpha/...", mismatched case and embedded spaces, and the shapes it did
      // miss ("./x.png", "%20"-encoded) miss the path lookup too, so the fallback
      // never changed an outcome in testing. Kept because it costs nothing and
      // does cover the one case linkpath resolution genuinely can't: a file the
      // metadata cache has not indexed yet. Do not read this as "there was a
      // bug here".
      // getAbstractFileByPath can hand back a FOLDER, so narrow before using it
      // as an attachment (the compiler caught this — a folder would otherwise
      // have been zipped as if it were a file).
      const af = to ?? attachmentForRef(app, ref, n.file.path);
      if (!af) {
        const why = unbundledEmbed(app, ref, n.file.path, !!input.linkedFiles);
        if (why) warnings.push(why);
        continue;
      }
      const basename = bundleNameFor(af);
      if (!collectedAtts.has(basename)) {
        collectedAtts.set(basename, await readForBundle(() => app.vault.readBinary(af), af.path, "an attached file"));
      }
      // 0.516.0: record AFTER the read succeeded — a bundle name maps to exactly one
      // path, so this path's bytes are now in the bundle (and so are the companions
      // bundled just below, which ride only with a bundled attachment).
      input.bundledAttachmentPaths?.add(af.path);
      // 0.523.8: lock/trash bundles also record WHERE the bytes came from, so
      // restore can reuse the kept shared original and nothing else.
      if (input.bundledAttachmentPaths) attOrigins.set(basename, af.path);
      bodyPaths.add(af.path);
      // 0.451.0: bundle this attachment's plaintext companions ONCE (an attachment
      // referenced by several notes is collected once; scan its companions once
      // too). Keyed by the attachment's bundle name so unlock re-pairs it even if
      // the attachment was renamed on a collision.
      if (!attCompanionsSeen.has(basename)) {
        attCompanionsSeen.add(basename);
        for (const cf of attCompanionsByPath.get(af.path) ?? []) {
          const idx = companionEntries.length;
          companionEntries.push({ name: `companions/${idx}`, data: await readForBundle(() => app.vault.readBinary(cf), cf.path, "a note's companion file") });
          attCompanionManifest.push({ i: idx, attName: basename, name: cf.name });
        }
      }
      // Rewrite: ![[some/path/foo.png]] -> ![[foo.png]] (or foo-2.png if another
      // file already claimed that name in this bundle).
      (to ? linkNames : names).set(ref, basename);
    }
    // Also normalize attachments: list in frontmatter to bare basenames.
    const rewritten = rewriteFrontmatterAttachmentList(renameLinks(renameEmbeds(md, names), linkNames), app, n.file.path, bundleNameFor, bodyPaths);
    // 0.211.8: flat, collision-free entry names — the same guard buildFilteredZip has.
    // A subtree can span nested folders, so two notes CAN share a filename; without
    // this, the second entry overwrites the first in the zip and that note is simply
    // absent from the bundle. Not reachable today (Stashpad's own filenames carry a
    // unique id suffix), but the export accepts whatever is on disk and the cost of
    // being wrong here is a silently missing note.
    let entryName = n.file.name;
    while (usedNoteNames.has(entryName)) entryName = `${n.file.basename}-${newId(4)}.md`;
    usedNoteNames.add(entryName);
    entries.push({ name: `notes/${entryName}`, data: rewritten });
    left.set(entryName, [
      ...extractAttachmentRefs(md).filter((r) => !names.has(r)).map((r) => `!${r}`),
      ...(input.linkedFiles ? plainRefs(md.slice(bodyStart(md))).filter((r) => !linkNames.has(r)) : []),
    ]);
    // `md` is still the text as read (the rewrites went to `rewritten`).
    try { input.onNoteText?.(n.file, md, `notes/${entryName}`); } catch { /* the caller's own business */ }

    // 0.277.0: bundle this note's plaintext companions (resolved by the caller —
    // encryption paths only). Each rides as an opaque `companions/<i>` binary; the
    // manifest keeps the note-entry stem + original filename so unlock can re-pair
    // it to the (possibly renamed) note and restore it by extension.
    for (const cf of n.companions ?? []) {
      const idx = companionEntries.length;
      companionEntries.push({ name: `companions/${idx}`, data: await readForBundle(() => app.vault.readBinary(cf), cf.path, "a note's companion file") });
      companionManifest.push({ i: idx, noteStem: entryName.replace(/\.md$/, ""), name: cf.name });
    }
    const history = input.historyByPath?.get(n.file.path);
    if (history !== undefined) {
      const idx = companionEntries.length;
      companionEntries.push({ name: `companions/${idx}`, data: history });
      companionManifest.push({ i: idx, noteStem: entryName.replace(/\.md$/, ""), name: "history.jsonl", history: true });
    }
  }

  for (const [name, buf] of collectedAtts) {
    entries.push({ name: `attachments/${name}`, data: buf });
  }
  for (const e of companionEntries) entries.push(e);

  const asWritten: Record<string, string[]> = {};
  for (const [entry, refs] of left) {
    const clash = refs.filter((r) => collectedAtts.has(attachmentRefParts(r.replace(/^!/, "")).path));
    if (clash.length) asWritten[entry] = clash;
  }
  // A lock keeps its notes' ids, so the folder's own order file still fits them.
  const order = input.linkedFiles ? await orderAmong(app, input.sourceFolder, new Set(allNotes.map((n) => n.id))) : {};

  const manifest: StashManifest = {
    stashSchema: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    sourceFolder: input.sourceFolder,
    noteCount: allNotes.length,
    rootIds: input.rootNotes.map((n) => n.id),
    ...(Object.keys(order).length ? { order } : {}),
    ...(Object.keys(asWritten).length ? { asWritten } : {}),
    ...(input.linkedFiles ? { linkedFiles: true as const } : {}),
    ...(companionManifest.length ? { companions: companionManifest } : {}),
    ...(attCompanionManifest.length ? { attachmentCompanions: attCompanionManifest } : {}),
    ...(input.bundledAttachmentPaths ? { attachmentOrigins: Object.fromEntries(attOrigins) } : {}),
  };
  entries.push({ name: "manifest.json", data: JSON.stringify(manifest, null, 2) });

  if (warnings.length) {
    entries.push({ name: "warnings.txt", data: warnings.join("\n") });
    input.leftOut?.push(...warnings);
  }

  return entries;
}

/** Fifth fix review of round 2: a read for a bundle (lock, delete to the
 *  trash, export, move) that fails says which kind of file, with the error's
 *  code only: the raw error names the file and its full path, and reached
 *  "Couldn't lock: …" whole. The full error goes to the console. */
async function readForBundle<T>(read: () => Promise<T>, path: string, what: string): Promise<T> {
  try { return await read(); }
  catch (e) {
    console.warn(`[Stashpad] couldn't read ${what} for the bundle`, path, e);
    throw new Error(`Couldn't read ${what} to put in the bundle${fsCodeWords(e)}. Nothing was changed.`);
  }
}

export async function buildStashZip(app: App, input: ExportInput): Promise<Uint8Array> {
  return zipFiles(await buildStashEntries(app, input), 6);
}

/** 0.167.0: build a PLAIN .zip (no manifest, not re-importable) of the given
 *  notes, filtered by ExportContent, WITH their referenced attachments. Reuses
 *  buildStashZip's attachment collection + link-rewrite so `![[path]]` becomes
 *  `![[basename]]` and the binaries ride along under `attachments/`. Frontmatter-
 *  only skips attachments (no body → nothing to view). Notes land under `notes/`. */
export async function buildFilteredZip(
  app: App,
  notes: { file: TFile }[],
  content: ExportContent,
  leftOut?: string[],
): Promise<Uint8Array> {
  const entries: ZipEntry[] = [];
  const collectedAtts = new Map<string, ArrayBuffer>();
  const warnings: string[] = [];
  const usedNames = new Set<string>();
  // 0.211.4 (F2): same path-vs-basename identity fix as buildStashZip above —
  // two attachments sharing a name in different folders must not collapse into one
  // bundle entry, silently giving the second note the first note's file.
  const bundleNameFor = bundleNamer();

  for (const n of notes) {
    let md = await readForBundle(() => app.vault.read(n.file), n.file.path, "a note");
    // Collect + rewrite attachments before filtering (frontmatter-only has no
    // body to reference them, so skip that case).
    if (content !== "frontmatter") {
      const bodyPaths = new Set<string>(); // 0.520.0: gates the frontmatter self-heal
      const names = new Map<string, string>();
      for (const ref of extractAttachmentRefs(md)) {
        const af = attachmentForRef(app, ref, n.file.path);
        if (!af) { const why = unbundledEmbed(app, ref, n.file.path, true); if (why) warnings.push(why); continue; }
        const basename = bundleNameFor(af);
        if (!collectedAtts.has(basename)) collectedAtts.set(basename, await readForBundle(() => app.vault.readBinary(af), af.path, "an attached file"));
        bodyPaths.add(af.path);
        names.set(ref, basename);
      }
      const linkNames = new Map<string, string>();
      for (const [ref, af] of linkedFileRefs(app, md, n.file.path)) { // 0.653.49, as buildStashEntries
        if (!isAttachedFile(af) && !bodyPaths.has(af.path)) { warnings.push(notBundled(ref, n.file.path)); continue; }
        const basename = bundleNameFor(af);
        if (!collectedAtts.has(basename)) collectedAtts.set(basename, await readForBundle(() => app.vault.readBinary(af), af.path, "an attached file"));
        bodyPaths.add(af.path);
        linkNames.set(ref, basename);
      }
      md = rewriteFrontmatterAttachmentList(renameLinks(renameEmbeds(md, names), linkNames), app, n.file.path, bundleNameFor, bodyPaths);
    }
    const data = filterNoteContent(md, content);
    // Flat, collision-free filenames (the subtree may span nested folders).
    let name = n.file.name;
    while (usedNames.has(name)) name = `${n.file.basename}-${newId(4)}.md`;
    usedNames.add(name);
    entries.push({ name: `notes/${name}`, data });
  }

  for (const [name, buf] of collectedAtts) entries.push({ name: `attachments/${name}`, data: buf });
  if (warnings.length) { entries.push({ name: "warnings.txt", data: warnings.join("\n") }); leftOut?.push(...warnings); }
  return zipFiles(entries, 6);
}

// ---------------- Import ----------------

export async function importStashZip(
  app: App,
  buf: ArrayBuffer | Uint8Array,
  destFolder: string,
  existingIds: Set<StashpadId>,
  opts: StashImportOptions = {},
): Promise<ImportSummary> {
  // 0.648.0 (fix review): Stashpad's own trash bundle opens with the caps it
  // was built under; anything from outside keeps the tight ones.
  return importFromFileMap(app, await unzipFiles(buf, opts.ownBundle ? OWN_BUNDLE_CAPS : UNTRUSTED_CAPS), destFolder, existingIds, opts);
}

/** 0.342.0: import from a PRE-UNZIPPED file map (name → bytes) — the shared core
 *  of importStashZip. The folder-based cross-vault transfer reads a staged folder
 *  into a map and imports it here, reusing all the id/parent/attachment remap +
 *  zip-slip-safe naming without ever zipping/unzipping. */
/** 0.666.1: one import at a time per folder (bundles and dropped folders). Two at
 *  once checked ids, notes and attachment names against a folder the other was
 *  still writing into: notes came in twice, or the second import failed on a file
 *  the first had just made (TODO L95, L185, L214). */
const TURNS = new WeakMap<App, Map<string, Promise<unknown>>>();
export function importTurn<T>(app: App, folder: string, run: () => Promise<T>): Promise<T> {
  let turns = TURNS.get(app);
  if (!turns) { turns = new Map(); TURNS.set(app, turns); }
  const mine = (turns.get(folder) ?? Promise.resolve()).then(run);
  turns.set(folder, mine.catch(() => undefined));
  return mine;
}

/** A Stashpad folder's live notes, by id, as they are now. A file the metadata
 *  cache hasn't read yet (just written or synced in) is read from disk. 0.695.1
 *  (T3135): those in plain subfolders too (`deep`), which the folder's tree takes
 *  in: an import brought in a second note with the id of one there. A note right
 *  in the folder comes first; a subfolder's own Home isn't this folder's.
 *  `unread`: gets the paths of those that couldn't be read. */
export async function liveNotesById(app: App, folder: string, deep: boolean, unread?: string[]): Promise<Map<StashpadId, TFile>> {
  const out = new Map<StashpadId, TFile>();
  const own = (f: TFile): boolean => rightIn(folder, f.path);
  const notes = app.vault.getMarkdownFiles().filter((f) => deep ? inNoteTree(folder, f.path) : own(f));
  for (const f of [...notes.filter(own), ...notes.filter((f) => !own(f))]) {
    const cache = app.metadataCache.getFileCache(f);
    let id: string | null = null;
    if (cache) id = readId(cache.frontmatter?.id);
    else { try { id = readId(splitFrontmatter(await app.vault.read(f)).fm.id); } catch { unread?.push(f.path); } }
    if (id && !out.has(id) && (id !== ROOT_ID || own(f))) out.set(id, f);
  }
  return out;
}

/** Whether the note on disk has every property the bundle's note has, the same.
 *  Stashpad's own fields aside: an import doesn't take those from outside. */
function hasOwnFields(onDisk: Record<string, unknown>, bundled: Record<string, unknown>): boolean {
  return Object.entries(bundled).every(([k, v]) =>
    k === "import_date" || k === "imported" || RESERVED_FRONTMATTER.includes(k) || JSON.stringify(onDisk[k]) === JSON.stringify(v));
}

export function importFromFileMap(
  app: App,
  zip: Record<string, Uint8Array>,
  destFolder: string,
  existingIds: Set<StashpadId>,
  opts: StashImportOptions = {},
): Promise<ImportSummary> {
  return importTurn(app, destFolder, async () => {
    const no = opts.refuses?.();
    if (no) throw new ImportRefused(no);
    const claimed = new Set<StashpadId>(), written = new Set<StashpadId>();
    // A caller that passes its own list removes the files itself.
    const made = opts.createdPaths ?? [], wrote: Wrote = { texts: new Map(), files: new Map() };
    try { return await importFromFileMapImpl(app, zip, destFolder, existingIds, { ...opts, createdPaths: made }, claimed, written, wrote); }
    catch (e) {
      if (e instanceof ImportRefused) {
        written.clear();
        if (!opts.createdPaths) e.leftBehind = await removeWritten(app, destFolder, made, wrote);
      }
      throw e;
    }
    // A note that wasn't written leaves its id free: trying again in the same
    // session gave it another one, and its children lost their parent (L167).
    finally { for (const id of claimed) if (!written.has(id)) opts.claimInto?.delete(id); }
  });
}

/** Remove the plain files an import wrote into a folder that became a secure
 *  folder meanwhile. Not to the trash, which can be a synced folder in the vault:
 *  the bundle (or the vault they were copied from) still has them. A note whose
 *  text was changed since (`texts`: as written) stays. 0.672.3 (review): each
 *  file is found where it is NOW: Stashpad renames a note when its first line
 *  is edited, and one that moved was skipped and not counted. One moved out to
 *  a folder that isn't secure stays there. Returns how many are still in the
 *  secure folder. */
async function removeWritten(app: App, destFolder: string, paths: readonly string[], wrote: Wrote): Promise<number> {
  let left = 0;
  const a = app.vault.adapter, bodyOf = (t: string): string => splitFrontmatter(t).body.trim();
  for (const made of [...paths].reverse()) {
    const p = wrote.files.get(made)?.path ?? made;
    try {
      if (!(await a.exists(p)) || (!p.startsWith(`${destFolder}/`) && !holdsNoPlain(p))) continue;
      const was = wrote.texts.get(made);
      if (was !== undefined && bodyOf(await a.read(p)) !== bodyOf(was)) {
        left++;
        console.warn("[Stashpad] a stopped import left a note that was changed since", p);
        continue;
      }
      await a.remove(p);
    }
    catch (e) { left++; console.warn("[Stashpad] couldn't remove a file a stopped import wrote", p, e); }
  }
  return left;
}

/** What an import has written, by the path it was written at: each note's text,
 *  and the file itself (its `path` follows a rename). */
interface Wrote { texts: Map<string, string>; files: Map<string, TAbstractFile> }

async function importFromFileMapImpl(
  app: App,
  zip: Record<string, Uint8Array>,
  destFolder: string,
  existingIds: Set<StashpadId>,
  opts: StashImportOptions,
  claimed: Set<StashpadId>,
  written: Set<StashpadId>,
  wrote: Wrote,
): Promise<ImportSummary> {
  const track = (path: string): void => {
    opts.createdPaths?.push(path);
    const file = app.vault.getAbstractFileByPath(path);
    if (file) wrote.files.set(path, file);
  };
  const manifestBytes = zip["manifest.json"];
  if (!manifestBytes) throw new Error("Not a valid .stash package: missing manifest.json");
  const manifest = JSON.parse(bytesToStr(manifestBytes)) as StashManifest;
  if (typeof manifest.stashSchema !== "number" || manifest.stashSchema > SCHEMA_VERSION) {
    throw new Error(`Unsupported .stash schema: v${manifest.stashSchema}`);
  }

  // 0.672.0: asked before every file and once after the last. The folder can
  // become a secure folder (its mark syncs in, or it's converted) while a long
  // bundle is being written, and the rest of it went in unencrypted.
  const stopIfHeld = (): void => {
    if (holdsNoPlain(destFolder)) throw new ImportRefused(`“${destFolder.split("/").pop() || destFolder}” ${noPlainReason(destFolder)}`);
  };
  stopIfHeld();
  await ensureFolder(app, destFolder);

  // Read all note entries.
  const noteEntries = Object.entries(zip).filter(
    ([name]) => name.startsWith("notes/") && name.endsWith(".md"),
  );
  const parsed: ParsedNote[] = [];
  for (const [name, bytes] of noteEntries) {
    const content = bytesToStr(bytes);
    const { fm, body } = splitFrontmatter(content);
    // Security: flatten to a safe single-segment name (zip-slip defense).
    // Fall back to the note id (or a generated name) if the entry name is
    // empty/traversal-only; a later collision check still de-dupes.
    // Defense-in-depth: run the id fallback through safeZipEntryName too, so a
    // future change to the note-entry filter can't let an attacker-controlled
    // YAML `id` (e.g. "../../evil") escape the destination. Today the fallback
    // is unreachable (note entries always end in .md), but don't rely on that.
    const safeName = safeZipEntryName(name.slice("notes/".length))
      || safeZipEntryName(`${readId(fm.id) || "imported-" + newId(4)}.md`)
      || `imported-${newId(4)}.md`;
    parsed.push({ originalName: safeName, entry: name.slice("notes/".length), fm, body, raw: content });
  }

  // Build id remap (collision-aware).
  const idRemap = new Map<StashpadId, StashpadId>();
  // 0.211.4 (F3): the assignment must be per NOTE, not per old id. A bundle can
  // legitimately contain two notes carrying the same `id` (hand-edited frontmatter, a
  // bundle concatenated from two exports, a duplicated file). Keyed only by old id,
  // the second note OVERWROTE the first's entry, so both were then written with the
  // SAME new id — an id collision in the destination folder, where the tree keys by
  // id and one of the two notes becomes unreachable. Each parsed note now gets its
  // own identity, checked against ids already taken on disk AND ids handed out
  // earlier in this same import.
  const assigned = new Map<ParsedNote, StashpadId>();
  // 0.653.16 (review (n) r2 M4): which notes the folder already has unchanged.
  // Read BEFORE the claim registry below (no await may sit between those).
  // With the id it has here: 0.695.1 (T3133), one that came in as a renamed copy
  // is recognised too. It got another copy every time its bundle was imported.
  const unchanged = new Map<ParsedNote, StashpadId>();
  // 0.653.37: where those notes' attachments are (bundle name → vault path), so
  // the same file isn't written again beside a renamed one.
  const hereAs = new Map<string, string>();
  // 0.653.21 (review (n) r5 M2): the folder's ids as they are on disk, always —
  // they're taken even when the caller's id set is stale (a note just synced
  // in or restored, one made by another import path): a note kept its id next
  // to an edited note on disk with the same id.
  // 0.695.3: subfolders only for a bundle from outside. A note moved up from a
  // Stashpad inside this folder is still there while it's written here, and
  // came in as a renamed copy; what's unlocked or restored has its own id too.
  const byId = await liveNotesById(app, destFolder, !!opts.stripReserved);
  const locked = await opts.lockedIds?.() ?? [];
  const norm = (b: string): string => b.replace(/\r\n/g, "\n").trim();
  if (opts.skipUnchanged && !opts.forceNewIds) {
    const copies = new Map<StashpadId, StashpadId[]>();
    for (const id of byId.keys()) {
      const of = importedCopyOf(id);
      if (of) copies.set(of, [...copies.get(of) ?? [], id]);
    }
    const candidates = (p: ParsedNote): StashpadId[] => {
      const oldId = readId(p.fm.id);
      return oldId ? [oldId, ...copies.get(oldId) ?? []] : [];
    };
    for (const p of parsed) for (const id of candidates(p)) {
      // 0.653.20 (review (n) r4 M2): by what's on disk — the caller's id set
      // can be stale (two copies of one bundle dropped together: the second
      // found nothing present and wrote every note again as a renamed copy).
      const f = byId.get(id);
      // One in a subfolder can be another Stashpad's: not "already in" this one.
      if (!f || !rightIn(destFolder, f.path)) continue;
      try {
        const now = splitFrontmatter(await app.vault.read(f));
        const mine = await sameNoteBody(app, zip, norm(now.body), norm(p.body), f.path);
        if (!mine || !hasOwnFields(now.fm, p.fm)) continue;
        unchanged.set(p, id);
        for (const [name, path] of mine) if (!hereAs.has(name)) hereAs.set(name, path);
        break;
      } catch { /* differs: copy */ }
    }
  }
  let alreadyPresent = 0;
  const takenIds = new Set<StashpadId>(existingIds);
  for (const id of byId.keys()) takenIds.add(id); // 0.653.21 (n) r5 M2
  for (const id of locked) takenIds.add(id);
  // Read here, with no await between this and the claims below.
  if (opts.claimInto) for (const id of opts.claimInto) takenIds.add(id);
  const claim = (candidate: StashpadId, oldId: StashpadId): StashpadId => {
    let id = candidate;
    while (takenIds.has(id)) id = importedCopyId(oldId);
    takenIds.add(id);
    claimed.add(id);
    opts.claimInto?.add(id);
    return id;
  };
  let collisionsRenamed = 0;
  for (const p of parsed) {
    // 0.648.0 (review round 1): readId — a bare all-digit `id:` is a YAML
    // number; compared raw it never matched the folder's string ids, so a
    // clash wasn't renamed and two notes ended up sharing an id.
    const oldId = readId(p.fm.id);
    if (!oldId) {
      // 0.648.0: a TRUSTED import (unlock, restore, internal paste) brings a
      // note without an id back under a fresh one instead of skipping it: the
      // bundle is the only copy, and an unlock is now all or nothing.
      if (!opts.stripReserved) assigned.set(p, claim(newId(6), "note"));
      continue;
    }
    const here = unchanged.get(p);
    if (here) {
      alreadyPresent++;
      if (!idRemap.has(oldId)) idRemap.set(oldId, here);
      continue;
    }
    let newIdVal: StashpadId;
    if (opts.forceNewIds) {
      newIdVal = claim(newId(6), oldId); // cross-folder COPY → a fresh identity (not a same-id twin)
    } else if (takenIds.has(oldId)) {
      newIdVal = claim(importedCopyId(oldId), oldId);
      collisionsRenamed++;
    } else {
      newIdVal = claim(oldId, oldId);
    }
    assigned.set(p, newIdVal);
    // The returned map stays old→new for the caller's root lookup and for parent
    // remapping below. With a duplicated old id the parent link is ambiguous by
    // construction, so first-wins: don't let a later duplicate silently reparent the
    // children of the earlier note.
    if (!idRemap.has(oldId)) idRemap.set(oldId, newIdVal);
  }

  const importDate = opts.importDate ?? new Date().toISOString();
  const warnings: string[] = [];
  const attachmentsFolder = `${destFolder}/_attachments`;

  // Write attachments first so notes referencing them land on disk first.
  let attachmentsWritten = 0;
  const attEntries = Object.entries(zip).filter(
    ([name]) => name.startsWith("attachments/"),
  );
  // basename -> the path the note links should point at. We dedupe by CONTENT,
  // not just name: an existing same-named file is reused ONLY if its bytes match
  // (a real shared attachment). A same-named-but-DIFFERENT file is a genuine
  // collision — we write the bundled copy under a unique name (foo-1.png, foo-2…)
  // so the note links to the CORRECT content. (dedupeExisting widens the "already
  // here?" check beyond _attachments, e.g. a shared original left in place on lock.)
  //
  // 0.523.8: byte equality proves the CONTENT matches, not that it's the file the
  // note linked. A cross-folder paste leaves an identical same-name twin in the
  // other folder's _attachments, and the old vault-wide name lookup relinked the
  // restored note to it. So a bundle that recorded origins (lock/trash) may reuse
  // a file ONLY at its original path. A bundle without origins (pre-0.523.8 trash
  // or lock, cross-vault paste) keeps the name lookup but skips ANOTHER Stashpad
  // folder's own `_attachments/` store. A miss writes a fresh copy below.
  const attRoute = new Map<string, string>();
  // Origins are trusted only from our own lock/trash bundles: an untrusted payload
  // (stripReserved, e.g. cross-vault clipboard) can't steer which file gets linked.
  const rawOrigins = opts.dedupeExisting && !opts.stripReserved ? manifest.attachmentOrigins : undefined;
  const origins: Record<string, unknown> | null =
    rawOrigins && typeof rawOrigins === "object" && !Array.isArray(rawOrigins) ? rawOrigins : null;
  // Read-only lookup; only an indexed vault FILE counts (no traversal, no config dir).
  const originOf = (bundleName: string): string | null => {
    if (!origins || !Object.prototype.hasOwnProperty.call(origins, bundleName)) return null;
    const o = origins[bundleName];
    if (typeof o !== "string" || !o) return null;
    const f = app.vault.getAbstractFileByPath(o);
    return f instanceof TFile ? f.path : null;
  };
  // True for a file inside another Stashpad folder's `<folder>/_attachments/`
  // (the destination's own store stays eligible). Only the caller knows which
  // folders are Stashpads; a non-Stashpad `…/_attachments/` folder is still reused.
  const ownStore = `${attachmentsFolder}/`;
  const ownerIsStashpad = new Map<string, boolean>();
  const inOtherStashpadStore = (path: string): boolean => {
    const isStashpad = opts.isStashpadFolder;
    if (!isStashpad || !path.includes("/_attachments/") || path.startsWith(ownStore)) return false;
    const segs = path.split("/");
    for (let i = 1; i < segs.length - 1; i++) {
      if (segs[i] !== "_attachments") continue;
      const owner = segs.slice(0, i).join("/");
      let hit = ownerIsStashpad.get(owner);
      if (hit === undefined) { hit = isStashpad(owner); ownerIsStashpad.set(owner, hit); }
      if (hit) return true;
    }
    return false;
  };
  let existingByName: Map<string, string> | null = null;
  if (opts.dedupeExisting && !origins) {
    existingByName = new Map();
    for (const tf of app.vault.getFiles()) {
      if (existingByName.has(tf.name) || inOtherStashpadStore(tf.path)) continue;
      existingByName.set(tf.name, tf.path);
    }
  }
  const sameBytes = (a: Uint8Array, b: Uint8Array) => {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
    return true;
  };
  /** May this file stand in for the bundled one? Round 58: not when the caller
   *  says no. Round 62: for every import (a cross-vault paste too), never a file
   *  inside a secure folder. Unreadable → no, a copy is written. */
  const isSame = async (path: string, bytes: Uint8Array): Promise<boolean> => {
    if (opts.noReuse?.(path) || inSecureFolder(path)) return false;
    try { return sameBytes(new Uint8Array(await app.vault.adapter.readBinary(path)), bytes); } catch { return false; }
  };
  // Two files of one name in different subfolders of `attachments/` (not a bundle
  // Stashpad makes): a link with the subfolder finds its own file, one with just
  // the name the first (L335).
  const route = (rel: string, basename: string, path: string): void => {
    attRoute.set(rel, path);
    if (!attRoute.has(basename)) attRoute.set(basename, path);
  };
  let folderEnsured = false;
  for (const [name, bytes] of attEntries) {
    const rel = name.slice("attachments/".length);
    const basename = safeZipEntryName(rel);
    // Empty or a whole `.` / `..`: skipped, but said (review round 2): an
    // unlock / restore then refuses as incomplete instead of removing the
    // locked copy with this file still in it.
    if (!basename) { warnings.push(`Skipped attachment "${name.slice("attachments/".length)}" — not a usable file name`); continue; }
    const zipBytes = bytes;
    // Candidates already on disk: the recorded original path (or, for a bundle
    // without origins, the scoped name match) and the default _attachments slot.
    // Reuse the first whose CONTENT is identical.
    const candidates: string[] = [];
    const vaultMatch = origins ? originOf(basename) : existingByName?.get(basename);
    if (vaultMatch) candidates.push(vaultMatch);
    const here = hereAs.get(basename);
    if (here && !inOtherStashpadStore(here)) candidates.push(here);
    const defaultPath = `${attachmentsFolder}/${basename}`;
    if (await app.vault.adapter.exists(defaultPath)) candidates.push(defaultPath);
    let reused: string | null = null;
    for (const cand of candidates) {
      if (await isSame(cand, zipBytes)) { reused = cand; break; }
    }
    if (reused) { route(rel, basename, reused); continue; } // identical → reuse, no copy
    // Different content (or nothing on disk yet): write to a unique _attachments path.
    let destPath = defaultPath;
    for (let n = 1; await app.vault.adapter.exists(destPath); n++) {
      // A copy an earlier import of this bundle made under such a name (L148).
      if (n > 1 && await isSame(destPath, zipBytes)) { reused = destPath; break; }
      destPath = `${attachmentsFolder}/${uniqueAttachmentName(basename, n)}`;
    }
    if (reused) { route(rel, basename, reused); continue; }
    stopIfHeld();
    // One file that can't be written is a warning, as a note is (L184): it
    // stopped the whole import, again on every try. Our own bundles (unlock,
    // restore, paste) are all or nothing, so there it still stops.
    try {
      if (!folderEnsured) { await ensureFolder(app, attachmentsFolder); folderEnsured = true; }
      await app.vault.createBinary(destPath, zipBytes.buffer as ArrayBuffer);
    } catch (e) { if (!opts.stripReserved) throw e; warnings.push(`Couldn't write attachment "${basename}" — ${(e as Error).message}`); continue; }
    route(rel, basename, destPath);
    track(destPath);
    attachmentsWritten++;
  }

  // 0.451.0: restore ATTACHMENT companions next to the (possibly renamed / reused)
  // attachment they belong to. `attRoute` maps a bundle name → the final vault
  // path the note links now point at; the companion sits beside it as
  // `<final attachment path><ext>`. ext = companion name minus its bundle
  // `attName` (falls back to the file's own extension); reject a separator in the
  // derived ext so a tampered manifest can't escape the attachment's folder.
  // 0.648.0 (review round 1): only for TRUSTED imports. Companions are written
  // by Stashpad's own lock / trash bundles only; an untrusted payload (a
  // `.stash` from outside, a cross-vault paste) could otherwise name a
  // "companion" whose ext ends in `.md` and drop a raw note with any
  // frontmatter, past the reserved-field stripping and the id-clash renaming.
  if (!opts.stripReserved && Array.isArray(manifest.attachmentCompanions)) {
    for (const c of manifest.attachmentCompanions) {
      const data = zip[`companions/${c.i}`];
      if (!data) continue;
      const attName = String(c.attName ?? "");
      const fullName = String(c.name ?? "");
      if (!attName || !fullName) continue;
      const finalPath = attRoute.get(attName);
      if (!finalPath) continue; // its attachment wasn't written (missing/skip)
      let ext = fullName.startsWith(attName) ? fullName.slice(attName.length) : fullName.slice(fullName.lastIndexOf("."));
      if (!ext || ext.includes("/") || ext.includes("\\")) continue;
      let compPath = `${finalPath}${ext}`;
      // Never clobber: if a companion already sits there, uniquify before the ext.
      for (let n = 1; await app.vault.adapter.exists(compPath); n++) compPath = `${finalPath}-${n}${ext}`;
      stopIfHeld();
      try { await app.vault.createBinary(compPath, data.slice().buffer as ArrayBuffer); track(compPath); }
      catch (e) { warnings.push(`Couldn't restore attachment companion for ${attName} — ${(e as Error).message}`); }
    }
  }

  // 0.277.0: index companion sidecars by their owning note's entry stem, so each
  // note can restore its companions after it lands (and follow the note's new
  // basename if the note was renamed on a collision). `ext` is the companion
  // filename minus the note stem (e.g. `.edtz`); a malformed record that doesn't
  // start with the stem falls back to the file's own extension.
  const companionsByStem = new Map<string, { ext: string; data: Uint8Array }[]>();
  const historyByStem = new Map<string, Uint8Array>(); // 0.653.46
  // 0.648.0: trusted imports only (see the attachment companions above).
  if (!opts.stripReserved && Array.isArray(manifest.companions)) {
    for (const c of manifest.companions) {
      const data = zip[`companions/${c.i}`];
      if (!data) continue;
      const stem = String(c.noteStem ?? "");
      const fullName = String(c.name ?? "");
      if (!stem || !fullName) continue;
      if (c.history) { historyByStem.set(stem, data); continue; }
      const ext = fullName.startsWith(stem) ? fullName.slice(stem.length) : fullName.slice(fullName.lastIndexOf("."));
      if (!ext) continue;
      const arr = companionsByStem.get(stem) ?? [];
      arr.push({ ext, data });
      companionsByStem.set(stem, arr);
    }
  }

  // Write notes with remapped ids/parents and import_date.
  let notesWritten = 0;
  const notePathsWritten: string[] = [];
  for (const p of parsed) {
    const oldId = readId(p.fm.id);   // 0.648.0: readId (see the remap loop)
    if (unchanged.has(p)) continue;   // 0.653.16: already in the folder
    const newIdVal = assigned.get(p); // per-note (F3), not idRemap.get(oldId)
    if (!newIdVal) { warnings.push(`Skipped ${p.originalName} — no id in frontmatter`); continue; }

    // 0.648.0 (review round 1): readId here too, so a `parent:` that YAML
    // turned into a number still finds its parent INSIDE the bundle (idRemap
    // keys are strings); it used to miss it and land at the top.
    const named = readId(p.fm.parent);
    const oldParent = named && named === opts.parentNow?.was && !idRemap.has(named) ? opts.parentNow.now : named; // 0.713.0
    let newParent: string | null = oldParent;
    if (!oldParent || oldParent === ROOT_ID) {
      // Top-level in the source → a bundle root. Honor reparentRootsTo (cross-
      // folder paste nests the pasted root where the cursor was); otherwise keep
      // it at ROOT as before.
      newParent = opts.reparentRootsTo ?? oldParent ?? ROOT_ID;
    } else if (idRemap.has(oldParent)) {
      newParent = idRemap.get(oldParent)!; // internal edge — remap to the moved parent
    } else {
      // Parent isn't in this bundle. If it already EXISTS in the destination
      // (e.g. UNLOCK: the locked subtree's parent stayed in the vault), keep the
      // link so nesting is restored; otherwise it's a bundle root → reparent/ROOT.
      // 0.642.0: unless a partial unlock held that parent back: then a note
      // here with the same id is a different note.
      // 0.647.0 (review low): the destination's ids are strings, so read a
      // `parent:` that YAML turned into a number the same way (readId), as
      // heldBackParents does; it was compared raw and missed its parent.
      const held = opts.heldBackParents?.has(oldParent) ?? false;
      // 0.653.26 (review (n) r6 M1): the caller's id set can be stale (one set
      // reused across several bundles dropped or swept together): a parent
      // on disk now (byId) or claimed by an import into this folder counts too.
      const present = existingIds.has(oldParent) || byId.has(oldParent) || (opts.claimInto?.has(oldParent as StashpadId) ?? false)
        || (opts.reparentRootsTo === undefined && (await opts.parentHere?.(oldParent) ?? false));
      newParent = present && !held ? oldParent : (opts.reparentRootsTo ?? ROOT_ID);
    }

    // Rewrite body: ![[basename]] -> ![[<routed path>]] (the _attachments copy,
    // or a reused existing file when deduping).
    const rewrittenBody = rewriteImportedAttachmentLinks(p.body, attRoute, manifest.linkedFiles === true, manifest.asWritten?.[p.entry]);

    // For UNTRUSTED imports (external `.stash` bundles) strip reserved
    // frontmatter the same way the markdown drop-import does, so a crafted
    // bundle can't inject pin/due/assignee/position/parentLink state or forge
    // structural fields. Authorship (who wrote it) and the original timestamps
    // are retained; attachments are kept for the link-remap below. Trusted
    // callers (unlock/restore, internal cut-paste) omit stripReserved so their
    // own notes keep every field intact. (0.140.6 review — documented invariant.)
    let srcFm: Record<string, any> = p.fm;
    if (opts.stripReserved) {
      const filtered: Record<string, any> = {};
      for (const [k, v] of Object.entries(p.fm)) {
        if (!RESERVED_FRONTMATTER.includes(k)) filtered[k] = v;
      }
      if (p.fm.author !== undefined) filtered.author = p.fm.author;
      if (p.fm.contributors !== undefined) filtered.contributors = p.fm.contributors;
      if (p.fm.created !== undefined) filtered.created = p.fm.created;
      if (p.fm.modified !== undefined) filtered.modified = p.fm.modified;
      // 0.695.2 (T3171): one written as plain text is a list of one.
      const list = attachmentList(p.fm.attachments);
      if (list.length || Array.isArray(p.fm.attachments)) filtered.attachments = list;
      srcFm = filtered;
    }
    const newFm: Record<string, any> = {
      ...srcFm,
      id: newIdVal,
      parent: newParent,
      import_date: importDate,
    };
    if (Array.isArray(newFm.attachments)) {
      // 0.79.18: attachments may be wikilinks now — normalize to a path,
      // re-root into the export's attachments folder, re-wrap as a link.
      // 0.648.0 (review round 1): an entry that isn't a string (unquoted
      // `- [[x.png]]` is a nested YAML list) is kept as written; it used to
      // throw here, outside the per-note try, stopping the import part-way.
      newFm.attachments = (newFm.attachments as unknown[]).map((a) => {
        if (typeof a !== "string") return a;
        const bn = baseFileName(attachmentLinkPath(a)), to = attRoute.get(bn);
        // An export leaves a plain-text one as it is and may not have its file.
        if (!to && !Array.isArray(p.fm.attachments)) return a;
        return toAttachmentLink(to ?? `${attachmentsFolder}/${bn}`);
      });
    }

    // 0.637.3: a trusted import (unlock, restore, internal paste) changes only
    // the keys it has to and keeps the rest of the frontmatter as written, so
    // comment lines survive a lock → unlock trip. An untrusted import keeps the
    // full rewrite: it drops reserved keys, and nothing about an outside
    // bundle's text needs keeping. patchFrontmatter returns null when it can't
    // be sure of the result; then the full rewrite runs as before. The rule
    // lives in importedNoteText (src/frontmatter-patch.ts, unit-tested).
    const set: Record<string, unknown> = { id: newIdVal, parent: newParent, import_date: importDate };
    if (Array.isArray(newFm.attachments)) set.attachments = newFm.attachments;
    const finalContent = importedNoteText(p.raw, set, rewrittenBody, !!opts.stripReserved, YAML,
      () => serializeNote(newFm, rewrittenBody));

    // Filename: prefer original; if id changed, replace short id suffix; if collision on disk, suffix.
    // 0.648.0 (review round 1): the renamed name is run through the zip-slip
    // sanitiser too (an id is any string: `../x` or `a/b` would otherwise put
    // a `/` or `..` in the name), and a note that had no id keeps its name.
    let outName = !oldId || newIdVal === oldId ? p.originalName : remixFilename(p.originalName, oldId, newIdVal);
    outName = safeZipEntryName(outName) || `imported-${newId(4)}.md`;
    if (!outName.endsWith(".md")) outName = `${outName}.md`;
    let outPath = `${destFolder}/${outName}`;
    // 0.211.4 (F6): one unwritable note must not abort the whole import. Previously a
    // throw here (a name the filesystem rejects, a permissions error, a full disk)
    // escaped importStashZip with notes already on disk, while the cross-vault paste
    // handler reported "nothing was changed" — untrue, and for a CUT the source vault
    // was then asked to delete originals for an import that had actually stopped
    // halfway. Record the failure as a warning and carry on: the remaining notes still
    // land, the summary reports what didn't, and because the cut ACK is gated on an
    // empty warnings list (F4) a partial import can no longer license deleting the
    // originals. Not a rollback — deleting the notes that DID import would be its own
    // data loss — but an accurate, non-silent partial result.
    try {
      if (await app.vault.adapter.exists(outPath)) {
        const stem = outName.replace(/\.md$/, "");
        outName = `${stem}-${newId(4)}.md`;
        outPath = `${destFolder}/${outName}`;
      }
      stopIfHeld();
      markMadeHere(outPath);
      await app.vault.create(outPath, finalContent);
      track(outPath);
      wrote.texts.set(outPath, finalContent);
      notePathsWritten.push(outPath);
      written.add(newIdVal);
      claimLanded(app, opts.claimInto, destFolder, newIdVal, wrote.files.get(outPath));
      notesWritten++;

      // 0.277.0: restore this note's companion sidecars next to it, named after
      // the note's FINAL basename (so Edit History etc. re-pair by basename even
      // if the note was renamed on a collision). Never clobber an existing file;
      // sanitize the final name for zip-slip. A companion failure is a warning —
      // the note is already safely on disk.
      const outStem = outName.replace(/\.md$/, "");
      const noteStem = p.originalName.replace(/\.md$/, "");
      for (const comp of companionsByStem.get(noteStem) ?? []) {
        let compName = safeZipEntryName(`${outStem}${comp.ext}`) || `${newId(6)}${comp.ext}`;
        let compPath = `${destFolder}/${compName}`;
        for (let n = 1; await app.vault.adapter.exists(compPath); n++) {
          compName = safeZipEntryName(`${outStem}-${n}${comp.ext}`) || `${newId(6)}${comp.ext}`;
          compPath = `${destFolder}/${compName}`;
        }
        stopIfHeld();
        try { await app.vault.createBinary(compPath, comp.data.slice().buffer as ArrayBuffer); track(compPath); }
        catch (e) { warnings.push(`Couldn't restore companion ${compName} — ${(e as Error).message}`); }
      }
      const history = historyByStem.get(noteStem);
      if (history) {
        stopIfHeld();
        try {
          if (!opts.putHistory) throw new Error("no place for it");
          const made = await opts.putHistory(destFolder, newIdVal, bytesToStr(history));
          if (made) track(made);
        } catch (e) { warnings.push(`Couldn't restore a note's version history — ${(e as Error).message}`); }
      }
    } catch (e) {
      if (e instanceof ImportRefused) throw e;
      warnings.push(`Couldn't write ${p.originalName} — ${(e as Error).message}`);
    }
  }
  stopIfHeld(); // it turned while the last file was being written

  // The manual order of the notes this import made, under their new ids. A note
  // that was already here keeps the order it has (L63).
  await adoptOrder(app, destFolder, manifest.order, (old) => idRemap.get(old), written);

  // Surface sanitized hex→name aliases (lowercase #rrggbb keys) for the caller
  // to merge into the destination folder's color settings.
  let colorAliases: Record<string, string> | undefined;
  if (manifest.colorAliases && typeof manifest.colorAliases === "object") {
    const clean: Record<string, string> = {};
    for (const [hex, name] of Object.entries(manifest.colorAliases)) {
      const h = String(hex).trim().toLowerCase();
      const n = String(name ?? "").trim();
      if (/^#([0-9a-f]{6})$/.test(h) && n) clean[h] = n.slice(0, 60);
    }
    if (Object.keys(clean).length) colorAliases = clean;
  }

  return { notesWritten, notePaths: notePathsWritten, attachmentsWritten, collisionsRenamed, alreadyPresent, warnings, colorAliases, idRemap: Object.fromEntries(idRemap) };
}

// ---------------- Helpers ----------------

/** Phase 2 (l), 0.653.0: why an internal paste (cut or copy between folders,
 *  and the split-out / merge that run on it) must not finish, or null when
 *  everything arrived. `expected` is how many distinct note files were sent.
 *  The import records a note, attachment or sidecar it couldn't write as a
 *  warning and goes on, and an attachment write can throw out of it; a cut
 *  that then trashed the originals lost whatever wasn't written. Any warning
 *  counts: the bundle was built from this vault a moment ago, so a warning is
 *  a write that failed, not a quirk of someone else's file. */
export function pasteImportFailure(summary: ImportSummary | Error, expected: number): string | null {
  if (summary instanceof Error) return summary.message || "the copies couldn't be written";
  if (summary.warnings.length) return summary.warnings[0];
  if (summary.notesWritten < expected) return `${expected - summary.notesWritten} of the ${expected} notes weren't written`;
  return null;
}

/** 0.658.4 (TODO L387): an id carried by two different files in what a
 *  bundle is built from (a sync conflict copy, a duplicate under another
 *  parent). dedupeById keeps the first; the other note isn't in the bundle.
 *  Returns the first such id with both paths, or null. The same file listed
 *  twice (a note and its parent both selected) is not a clash. Pure. */
export function firstSharedId(items: readonly { id: string; file: { path: string } }[]): { id: string; paths: [string, string] } | null {
  const at = new Map<string, string>();
  for (const it of items) {
    const was = at.get(it.id);
    if (was === undefined) at.set(it.id, it.file.path);
    else if (was !== it.file.path) return { id: it.id, paths: [was, it.file.path] };
  }
  return null;
}

function dedupeById<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const it of items) {
    if (seen.has(it.id)) continue;
    seen.add(it.id);
    out.push(it);
  }
  return out;
}

/** 0.658.3 (TODO L8), 0.658.5: is a file a note embeds one of its
 *  attachments (carried in its bundle, trashed or locked with it)? Not when
 *  it's another note: `![[Some note]]` transcludes a note, it doesn't attach
 *  one. A note nothing else linked to was trashed along with the note that
 *  showed it (delete with "also delete attachments", cross-folder cut), and a
 *  lock bundled it and deleted the original. A markdown file counts as an
 *  attachment only inside an `_attachments` folder, where Stashpad keeps a
 *  dropped .md / .txt it was asked to attach. 0.678.1 (RL-4, the user's
 *  choice): the same for a canvas and a base, documents of their own too. Any
 *  other file type is an attachment as before. Pure. */
export function countsAsAttachment(path: string): boolean {
  return !isDocument(path) || inAttachmentsFolder(path);
}

/** A file Obsidian edits as a document: a note, a canvas or a base. Pure. */
function isDocument(path: string): boolean {
  return /\.(md|canvas|base)$/i.test(path);
}

/** The file sits in an `_attachments` folder (at any depth). Pure. */
export function inAttachmentsFolder(path: string): boolean {
  return path.split("/").slice(0, -1).includes("_attachments");
}

/** The file an embed points at, whatever it is. */
function embedTarget(app: App, ref: string, notePath: string): TFile | null {
  const { path } = attachmentRefParts(ref);
  if (!path.trim()) return null; // `![[#heading]]`: the note itself
  const byPath = app.vault.getAbstractFileByPath(path);
  return app.metadataCache.getFirstLinkpathDest(path, notePath) ?? (byPath instanceof TFile ? byPath : null);
}

/** The ATTACHMENT an embed names, or null. A note, or a part of one
 *  (`![[Note#heading]]`), a canvas or a base isn't (countsAsAttachment). Every
 *  bundle, trash and lock path asks here, so they agree. */
export function attachmentForRef(app: App, ref: string, notePath: string): TFile | null {
  const af = embedTarget(app, ref, notePath);
  if (!af) return null;
  if (!countsAsAttachment(af.path) || (af.extension === "md" && attachmentRefParts(ref).rest)) return null;
  return af;
}

/** What to say of an embed the bundle has no file for, or null for nothing.
 *  0.658.5: one that shows a note (or part of one) is left as a link, which still
 *  resolves by name after a move. So is a canvas or a base (0.678.1), but an
 *  export (`tell`) says it isn't in there: before, it was. */
export function unbundledEmbed(app: App, ref: string, notePath: string, tell: boolean): string | null {
  const af = embedTarget(app, ref, notePath);
  if (!af) return `Missing attachment "${ref}" in ${notePath}`;
  return tell && af.extension !== "md" ? notBundled(ref, notePath) : null;
}

/** Point each embed whose target is in `names` at its new name, keeping the
 *  `#page=2` / `|size` after it. 0.653.39 (review (n) r11 M2): in ONE pass. One
 *  ref at a time, `![[A/x.png]]` became `![[x.png]]` and the replace for the
 *  other x.png (now x-2.png) then hit both: the first showed the wrong picture. */
export function renameEmbeds(md: string, names: ReadonlyMap<string, string>): string {
  if (!names.size) return md;
  return md.replace(ATTACHMENT_LINK_RE, (match: string, ref: string) => {
    const to = names.get(ref);
    return to === undefined ? match : `![[${to}${attachmentRefParts(ref).rest}${match.slice(3 + ref.length)}`;
  });
}

/** Where a note's text starts: 0.653.51 (review (n) r17 M1), plain links are only
 *  looked for, and changed, there. A property's link (`attachments:`, a cover) is
 *  not how a file is attached, and rewriting it broke the list or the YAML. */
export function bodyStart(md: string): number {
  const parts = frontmatterParts(md);
  return parts ? md.length - parts.after.length : 0;
}
/** renameEmbeds for the plain links in a note's text. */
function renameLinks(md: string, names: ReadonlyMap<string, string>): string {
  if (!names.size) return md;
  const from = bodyStart(md);
  return md.slice(0, from) + md.slice(from).replace(ANY_LINK_RE, (match: string, bang: string, ref: string) => {
    const to = bang ? undefined : names.get(ref);
    return to === undefined ? match : `[[${to}${attachmentRefParts(ref).rest}${match.slice(2 + ref.length)}`;
  });
}
function plainRefs(md: string): string[] {
  return [...new Set([...md.matchAll(ANY_LINK_RE)].filter((m) => !m[1]).map((m) => m[2]))];
}
/** 0.653.49: the files (not notes) a note names in plain links, by the link's target. */
function linkedFileRefs(app: App, md: string, notePath: string): Map<string, TFile> {
  const out = new Map<string, TFile>();
  for (const ref of plainRefs(md.slice(bodyStart(md)))) {
    const af = embedTarget(app, ref, notePath);
    if (af instanceof TFile && af.extension !== "md") out.set(ref, af);
  }
  return out;
}
/** Attached to a note (the composer, an import), not just any vault file a note
 *  points at: that one isn't sent along unasked. In an `_attachments` folder, or,
 *  with attachments kept elsewhere, named with the composer's upload stamp. A
 *  stamp without a digit could be a word (`acme-invoices.pdf`): then the file
 *  must also date from that moment. Never a document elsewhere (0.678.1). */
export function isAttachedFile(f: TFile): boolean {
  if (inAttachmentsFolder(f.path)) return true;
  if (!countsAsAttachment(f.path)) return false;
  const stem = f.extension ? f.name.slice(0, -f.extension.length - 1) : f.name, at = attachmentStampMs(stem);
  return at !== null && (/\d[^-]*$/.test(stem) || Math.abs((f.stat?.mtime ?? 0) - at) < 86_400_000);
}
export const notBundled = (ref: string, notePath: string): string => `Linked file "${ref}" isn't an attachment, so it isn't included (${notePath})`;

function extractAttachmentRefs(md: string): string[] {
  const out = new Set<string>();
  let m: RegExpExecArray | null;
  ATTACHMENT_LINK_RE.lastIndex = 0;
  while ((m = ATTACHMENT_LINK_RE.exec(md)) !== null) out.add(m[1]);
  return [...out];
}

/** Resolve the attachment files a note's body references — the SAME set the
 *  exporter bundles into the zip. Used by encryption to decide which attachment
 *  files are safe to trash on lock (they live inside the encrypted blob). */
export async function resolveNoteAttachmentFiles(app: App, file: TFile): Promise<TFile[]> {
  const md = await readForBundle(() => app.vault.read(file), file.path, "a note");
  const out: TFile[] = [];
  const seen = new Set<string>();
  for (const ref of extractAttachmentRefs(md)) {
    const af = attachmentForRef(app, ref, file.path);
    if (af && !seen.has(af.path)) { seen.add(af.path); out.push(af); }
  }
  return out;
}

/** 0.678.1 (RL-4): the canvases and bases a note shows (embeds) that are files of
 *  their own, so a lock leaves them as they are: readable. Whoever encrypts the note says so (still-readable.ts). */
export async function ownDocumentsShown(app: App, file: TFile): Promise<string[]> {
  const md = await readForBundle(() => app.vault.read(file), file.path, "a note");
  const out = new Set<string>();
  for (const ref of extractAttachmentRefs(md)) {
    const af = embedTarget(app, ref, file.path);
    if (af && af.extension !== "md" && !countsAsAttachment(af.path)) out.add(af.path);
  }
  return [...out];
}

/** Insert `-<n>` before the extension: `foo.png` + 2 -> `foo-2.png`. Used to give
 *  a same-named-but-different-content attachment a unique slot on unlock/import. */
/** One name per attached FILE (by its vault path) in a bundle or an assets folder.
 *  0.666.0 (TODO L313): `A.png` and `a.png` count as one name, since they're one
 *  file once unpacked on macOS or Windows. */
export function bundleNamer(): ((f: TFile) => string) & { has(path: string): boolean } {
  const byPath = new Map<string, string>(), taken = new Set<string>();
  const nameFor = (f: TFile): string => {
    let name = byPath.get(f.path);
    if (name !== undefined) return name;
    name = f.name;
    for (let i = 2; taken.has(name.toLowerCase()); i++) name = uniqueAttachmentName(f.name, i);
    taken.add(name.toLowerCase());
    byPath.set(f.path, name);
    return name;
  };
  return Object.assign(nameFor, { has: (path: string) => byPath.has(path) });
}

function uniqueAttachmentName(basename: string, n: number): string {
  const dot = basename.lastIndexOf(".");
  return dot > 0 ? `${basename.slice(0, dot)}-${n}${basename.slice(dot)}` : `${basename}-${n}`;
}

/** 0.653.37 (review (n) r10 M1): is the note on disk the bundle's note, unchanged?
 *  A bundle names its attachments by file name (`![[x.png]]`); importing writes
 *  their path (`![[D/_attachments/x.png]]`, or `x-1.png` beside another x.png),
 *  so comparing the text alone never matched a note with an attachment: every
 *  re-import made a second copy, and hung the bundle's new notes under it. The
 *  text around the embeds must be equal, and each bundled attachment the same
 *  file, byte for byte. Returns bundle name → vault path, or null when changed. */
async function sameNoteBody(
  app: App, zip: Record<string, Uint8Array>, onDisk: string, bundled: string, notePath: string,
): Promise<Map<string, string> | null> {
  const a = [...onDisk.matchAll(ANY_LINK_RE)], b = [...bundled.matchAll(ANY_LINK_RE)];
  const routes = new Map<string, string>();
  if (a.length !== b.length) return null;
  let ia = 0, ib = 0;
  for (let i = 0; i < a.length; i++) {
    const [la, bang, ra] = a[i], [lb, bangB, rb] = b[i], open = bang ? 3 : 2;
    if (bang !== bangB) return null;
    if (onDisk.slice(ia, a[i].index) !== bundled.slice(ib, b[i].index)) return null;
    ia = a[i].index + la.length; ib = b[i].index + lb.length;
    if (!bang && la === lb) continue; // a link to a note, or one left as written
    const pa = attachmentRefParts(ra).path, pb = attachmentRefParts(rb).path;
    const want = Object.prototype.hasOwnProperty.call(zip, `attachments/${pb}`) ? zip[`attachments/${pb}`] : null;
    if (!want) {
      // Not in the bundle (a note embed, a missing file): written as it was, or,
      // before 0.653.39, with the attachments folder in front of a bare name.
      if (la !== lb && !(ra.endsWith(`/_attachments/${rb}`) && la.slice(open + ra.length) === lb.slice(open + rb.length))) return null;
      continue;
    }
    if (la.slice(open + pa.length) !== lb.slice(open + pb.length)) return null; // the page / size / label after it
    const f = app.vault.getAbstractFileByPath(pa) ?? app.metadataCache.getFirstLinkpathDest(pa, notePath);
    if (!(f instanceof TFile)) return null;
    const got = new Uint8Array(await app.vault.adapter.readBinary(f.path));
    if (got.length !== want.length || got.some((x, j) => x !== want[j])) return null;
    if (!routes.has(pb)) routes.set(pb, f.path);
  }
  return onDisk.slice(ia) === bundled.slice(ib) ? routes : null;
}

/** Bundled names → where their file is now (a reused one, or the _attachments
 *  copy). A path, or a name the bundle has no file for (a note's embed, a file
 *  that was missing), stays as written: 0.653.39 (review (n) r11 M1), it used to
 *  get the attachments folder in front, which broke an embed that worked. */
function rewriteImportedAttachmentLinks(body: string, attRoute: ReadonlyMap<string, string>, links: boolean, asWritten?: unknown): string {
  const keep = new Set<unknown>(Array.isArray(asWritten) ? asWritten : []);
  const names = new Map<string, string>(), linkNames = new Map<string, string>();
  if (links) for (const ref of plainRefs(body)) {
    const to = attRoute.get(attachmentRefParts(ref).path);
    if (to && !keep.has(ref)) linkNames.set(ref, to);
  }
  for (const ref of extractAttachmentRefs(body)) {
    const to = attRoute.get(attachmentRefParts(ref).path);
    if (to && !keep.has(`!${ref}`)) names.set(ref, to);
  }
  return renameLinks(renameEmbeds(body, names), linkNames);
}

/** `nameFor` (0.211.4, F2) must be the SAME resolver the body rewrite used, or the
 *  frontmatter list and the body disagree: the body would point at `diagram-2.png`
 *  while `attachments:` still claimed `diagram.png`. Falls back to the bare basename
 *  when no resolver is supplied.
 *
 *  0.520.0: entries are `[[wikilinks]]` since 0.79.18, but the raw entry went
 *  straight to getFirstLinkpathDest, which resolves NOTHING with the brackets on
 *  (measured on Obsidian 1.14.0). The miss fell back to `baseFileName("[[a/x.png]]")`
 *  = `x.png]]`, and the import's toAttachmentLink wrapped that into
 *  `[[…/x.png]]]]` — one more `]]` per delete→restore / lock→unlock trip. Now
 *  the raw entry is tried first (exactly the old lookup, so anything that
 *  resolved before still maps to the same file, and a non-string still throws
 *  here, failing the export before anything is trashed), then the link-stripped
 *  form from the same attachmentLinkPath the view and the import side use.
 *
 *  `bodyPaths` = vault paths of the attachments THIS note's body embeds, as the
 *  caller's ref loop resolved and bundled them. It gates the self-heal below;
 *  omit it and no heal is attempted. */
function rewriteFrontmatterAttachmentList(
  md: string, app: App, notePath: string, nameFor?: (af: TFile) => string, bodyPaths?: ReadonlySet<string>,
): string {
  const split = splitFrontmatter(md);
  // A note with no `attachments` list goes in exactly as written, as it always
  // has (no rewrite at all). 0.637.3 kept it that way on purpose: making it run
  // the full rewrite too (blind review round 2) made a note stringifyYaml can't
  // write stop a secure-folder conversion, a `.stash` export or a plain export
  // that used to work (round 4), for a gap that's older and that Obsidian 1.15.1
  // doesn't even index its way into (it doesn't read such a note's id).
  if (!split.fm.attachments || !Array.isArray(split.fm.attachments)) return md;
  // "" means "the source note itself" to getFirstLinkpathDest; never let a
  // stripped `[[]]` / `[[#h]]` entry claim the note as its own attachment.
  const resolve = (p: string) => (p ? app.metadataCache.getFirstLinkpathDest(p, notePath) : null);
  // 0.658.7 (review of 0.658.5): an entry naming a NOTE (0.678.1: or a canvas or
  // base; outside `_attachments`)
  // isn't bundled since 0.658.5, so it is left out of the bundled list. Kept,
  // the import re-rooted it to `<dest>/_attachments/<name>.md`, a file that
  // doesn't exist. The body's embed still points at the note, and the next
  // body edit lists it again (syncAttachmentsFrontmatter).
  const isNote = (af: TFile | null): boolean => !!af && !countsAsAttachment(af.path);
  const entries = (split.fm.attachments as unknown[]).filter((a) => {
    if (typeof a !== "string") return true;
    return !isNote(app.metadataCache.getFirstLinkpathDest(a, notePath) ?? resolve(attachmentLinkPath(a)));
  }) as string[];
  const remapped = entries.map((a) => {
    const raw = app.metadataCache.getFirstLinkpathDest(a, notePath);
    if (raw) return nameFor ? nameFor(raw) : raw.name;
    const link = attachmentLinkPath(a);
    let af = resolve(link);
    // 0.520.0 self-heal for entries already damaged by the bug above
    // (`[[a/x.png]]]]]]`). Only taken when neither the entry as written nor its
    // link path resolves, AND the `]`-trimmed path resolves to a file this note's
    // BODY embeds. A damaged path is the import's fallback `_attachments/<name>`,
    // built without consulting where the bytes actually went (a collision rename
    // to x-1.png, or a vault-wide dedupe reuse), so on its own it can name an
    // unrelated same-named file. Requiring a body embed means a healed entry can
    // only name a file the note already embeds and bundles: it gets the body's own
    // bundle name and routes through the same attRoute entry on import, never the
    // fallback. Anything else is left alone: it no longer grows, and the next body
    // edit rewrites the list from the body (syncAttachmentsFrontmatter).
    if (!af && bodyPaths && link.endsWith("]")) {
      const healed = resolve(link.replace(/\]+$/, ""));
      if (healed && bodyPaths.has(healed.path)) af = healed;
    }
    return af ? (nameFor ? nameFor(af) : af.name) : baseFileName(link);
  });
  // 0.637.3: keep the note's frontmatter as written (comments included). Most
  // notes carry `attachments: []`, which this used to rewrite every time,
  // re-serializing the whole block and dropping every `# …` line. An unchanged
  // list now leaves the text alone; a changed one has only its own key spliced
  // in. patchFrontmatter returns null when it can't be sure of the result, and
  // then the full rewrite runs as before. The full rewrite is still BUILT
  // first, every time: it throws exactly where Lock used to throw, so Lock never
  // makes a bundle unlock can't write back (rule and tests: lockedNoteText in
  // src/frontmatter-patch.ts).
  return lockedNoteText(md, split.fm.attachments as unknown[], remapped, YAML,
    () => serializeNote({ ...split.fm, attachments: remapped }, split.body));
}

function baseFileName(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? p : p.slice(i + 1);
}

function remixFilename(originalName: string, oldId: string, newId: string): string {
  // Filenames look like "{slug}-{shortid}.md". Replace the trailing "-{oldId}" if present.
  if (originalName.includes(oldId)) return originalName.replace(oldId, newId);
  return originalName.replace(/\.md$/, `-${newId}.md`);
}

/** A note split into its parsed frontmatter and its body. Where the block and
 *  body are is `frontmatterParts` (frontmatter-patch.ts), shared with the
 *  patch's own reader. 0.640.0: that split now handles Windows line endings
 *  (CRLF): the stray `\r` it left on the block's last line was kept in that
 *  value (a last key `parent` detached the note from its parent after a lock
 *  and unlock, or a delete and restore; `id` orphaned its children), and the
 *  body started with a blank line. */
export function splitFrontmatter(content: string): { fm: Record<string, any>; body: string } {
  const parts = frontmatterParts(content);
  if (!parts) return { fm: {}, body: content };
  let fm: Record<string, any> = {};
  try { fm = (parseYaml(parts.yamlText) as Record<string, any>) ?? {}; } catch { fm = {}; }
  return { fm, body: parts.body };
}

/** 0.653.45 (review (n) r14 M1, M2): a file being imported, split the same way,
 *  except that a block which isn't a set of properties stays in the body: text
 *  or a list between two `---` rules, or YAML that doesn't parse (`title: Trip:
 *  plan`). It was written as properties "0", "1", … or dropped without a word. */
export function splitForImport(content: string): { fm: Record<string, any>; body: string } {
  const parts = frontmatterParts(content), whole = { fm: {}, body: content.replace(/^\uFEFF/, "") };
  if (!parts) return whole;
  let fm: unknown;
  try { fm = parseYaml(parts.yamlText); } catch { return whole; }
  // 0.653.47 ((n) r15 M1): nothing but `# …` lines is text too, a heading between two rules.
  if (fm === null || fm === undefined) return parts.yamlText.trim() ? whole : { fm: {}, body: parts.body };
  return typeof fm === "object" && !Array.isArray(fm) ? { fm: fm as Record<string, any>, body: parts.body } : whole;
}

/** 0.648.1 (review round 2, fix review R2-B): frontmatter Stashpad writes ON
 *  ITS OWN after a note moves, with nothing done by the person: the recovery
 *  links (FrontmatterSyncQueue, the OKF pass), the edit stamps (an edit that
 *  stamps them changes the body too), sibling order, the attachments list (a
 *  new attachment is a link in the body too) and a Home note's folder
 *  identity (written when the folder is first scanned). Deliberately NOT all
 *  of RESERVED_FRONTMATTER: that list also holds what the person sets by hand
 *  (a due date, assignees, reactions, a pin, blur, Focus), and an Undo that
 *  put the old copy back would quietly drop it. A key added there later
 *  counts as an edit until it's added here: a refused Undo, never a lost
 *  change. */
const BACKGROUND_FRONTMATTER: ReadonlySet<string> = new Set([
  "parentLink", "children", "okfParent", "okfChildren",
  "modified", "author", "contributors",
  "position", "attachments",
  // FOLDER_ID_KEY (folder-identity.ts), written out as RESERVED_FRONTMATTER
  // does: importing that module would pull its picker modal in here.
  "stashpadFolderId",
  // SIBLINGS_KEY (sheets-versions.ts): rewritten on every member of a fork
  // family whenever one is forked or deleted (0.657.4).
  "fork-siblings",
  // Stamped by importStashZip on every note it writes, so a note restored
  // from Stashpad's Trash (or unlocked) reads as unedited (0.657.6).
  "import_date",
]);
/** Keys the OKF pass fills only when missing (okf.ts); see noteEditedSince. */
const OKF_FILLED: ReadonlySet<string> = new Set(["okfType", "okfTitle", "okfTimestamp"]);

/** Key-order-free text of a parsed YAML value, for comparing two readings. */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(v ?? null);
}

/** 0.648.1 (fix review R2-B): did the person change this note since `was`
 *  was read? True when the body differs (line endings and trailing
 *  whitespace aside) or the frontmatter does once Stashpad's own background
 *  keys (BACKGROUND_FRONTMATTER) are dropped. Used before an Undo puts a
 *  note's older copy back (crossFolderPaste's changedSinceMove, a split's
 *  Home note, a merge's container note): a frontmatter-only change (a task
 *  ticked done, a colour, tags) counts, a re-written parent link doesn't.
 *  Frontmatter that doesn't parse reads as empty, so it counts as changed.
 *  0.695.3: `settle` gets each text that may differ (the body, a property's
 *  text) and returns `was` for a difference the caller knows isn't an edit. */
export function noteEditedSince(now: string, was: string, settle: (now: string, was: string) => string = (x) => x): boolean {
  const a = splitFrontmatter(now);
  const b = splitFrontmatter(was);
  const body = (s: string): string => s.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  if (settle(body(a.body), body(b.body)) !== body(b.body)) return true;
  const own = (fm: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(fm ?? {}).filter(([k]) => !BACKGROUND_FRONTMATTER.has(k)));
  const was0 = own(b.fm);
  // Fix review of round 2: the OKF pass FILLS these when a note lacks them
  // (okf.ts), seconds after any file event, and the user owns them after. So
  // one that `was` didn't have is the background fill, not an edit; one it
  // had is compared like any other key (changed or removed = an edit).
  const now0 = Object.fromEntries(Object.entries(own(a.fm))
    .filter(([k]) => !(OKF_FILLED.has(k) && !(k in was0))));
  const settled = (n: unknown, w: unknown): unknown => {
    if (typeof n === "string" && typeof w === "string") return settle(n, w);
    if (Array.isArray(n) && Array.isArray(w)) return n.map((x, i) => settled(x, w[i]));
    if (n && w && typeof n === "object" && typeof w === "object" && !(n instanceof Date)) return Object.fromEntries(Object.entries(n).map(([k, x]) => [k, settled(x, (w as Record<string, unknown>)[k])]));
    return n;
  };
  return stableJson(settled(now0, was0)) !== stableJson(was0);
}

export function serializeNote(fm: Record<string, any>, body: string): string {
  const yaml = stringifyYaml(fm).trimEnd();
  return `---\n${yaml}\n---\n${body}`;
}

/** 0.166.0: content scope for exports (a forum request). "full" is the whole
 *  note (the only re-importable option); "frontmatter" keeps just the leading
 *  `---` fenced block; "body" keeps just the content after it. Non-"full"
 *  exports are shareable plain zips, NOT re-importable .stash/OKF bundles — they
 *  drop the id/parent structure Stashpad needs to rebuild the tree. */
export type ExportContent = "full" | "frontmatter" | "body";

/** Apply an ExportContent filter to a note's RAW markdown. Works on raw text (no
 *  YAML parse/round-trip) so frontmatter isn't reformatted, reordered, or quoted
 *  differently than the user wrote it. A note with no frontmatter fence yields ""
 *  for "frontmatter" and the whole note for "body". */
export function filterNoteContent(content: string, mode: ExportContent): string {
  if (mode === "full") return content;
  const fence = content.match(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/);
  if (mode === "frontmatter") return fence ? fence[0] : "";
  // body: strip the leading frontmatter fence (if any) + any leading blank lines
  return fence ? content.slice(fence[0].length).replace(/^\s*\n/, "") : content;
}

async function ensureFolder(app: App, path: string): Promise<void> {
  if (!path) return;
  const adapter = app.vault.adapter;
  if (await adapter.exists(path)) return;
  try {
    await app.vault.createFolder(path);
  } catch (e) {
    // Race-safe: adapter.exists can lag the actual FS state on plugin
    // reload. Swallow the "Folder already exists" throw; rethrow
    // anything else.
    const msg = (e as Error)?.message ?? "";
    if (!/already exists/i.test(msg)) throw e;
  }
}
