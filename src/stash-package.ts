import { App, TFile, parseYaml, stringifyYaml } from "obsidian";
import { OWN_BUNDLE_CAPS, UNTRUSTED_CAPS, bytesToStr, unzipFiles, zipFiles, type ZipEntry } from "./zip";
import { newId, readId } from "./id-service";
import { inSecureFolder } from "./secure-write-guard";
import { ROOT_ID, RESERVED_FRONTMATTER, attachmentLinkPath, toAttachmentLink, type StashpadId } from "./types";
import { frontmatterParts, importedNoteText, lockedNoteText } from "./frontmatter-patch";
import { fsCodeWords } from "./fs-error-words";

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
  companions?: { i: number; noteStem: string; name: string }[];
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
}

/** Options shared by importStashZip / importFromFileMap. */
export interface StashImportOptions {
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
}

export interface ImportSummary {
  notesWritten: number;
  attachmentsWritten: number;
  collisionsRenamed: number;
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
  const attBundleName = new Map<string, string>(); // vault path -> bundle name
  const takenAttNames = new Set<string>();
  const bundleNameFor = (af: TFile): string => {
    const existing = attBundleName.get(af.path);
    if (existing) return existing;
    let name = af.name;
    for (let i = 2; takenAttNames.has(name); i++) name = uniqueAttachmentName(af.name, i);
    takenAttNames.add(name);
    attBundleName.set(af.path, name);
    return name;
  };
  const warnings: string[] = [];
  const usedNoteNames = new Set<string>();
  // 0.277.0: companion sidecars are collected as we walk notes and appended after
  // the attachments so their `companions/<i>` indices are stable.
  const companionEntries: ZipEntry[] = [];
  const companionManifest: { i: number; noteStem: string; name: string }[] = [];
  // 0.451.0: attachment companions, keyed by the attachment's BUNDLE name so the
  // manifest stays stable if the same attachment is referenced by several notes.
  const attCompanionManifest: { i: number; attName: string; name: string }[] = [];
  const attCompanionsSeen = new Set<string>(); // bundle names already scanned
  const attCompanionsByPath = input.attachmentCompanionsByPath ?? new Map<string, TFile[]>();

  for (const n of allNotes) {
    const md = await readForBundle(() => app.vault.read(n.file), n.file.path, "a note");
    let rewritten = md;
    const refs = extractAttachmentRefs(md);
    const bodyPaths = new Set<string>(); // 0.520.0: gates the frontmatter self-heal
    for (const ref of refs) {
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
      const byPath = app.vault.getAbstractFileByPath(ref);
      const af = app.metadataCache.getFirstLinkpathDest(ref, n.file.path)
        ?? (byPath instanceof TFile ? byPath : null);
      if (!af) {
        warnings.push(`Missing attachment "${ref}" in ${n.file.path}`);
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
      rewritten = rewriteAttachmentRef(rewritten, ref, basename);
    }
    // Also normalize attachments: list in frontmatter to bare basenames.
    rewritten = rewriteFrontmatterAttachmentList(rewritten, app, n.file.path, bundleNameFor, bodyPaths);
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
  }

  for (const [name, buf] of collectedAtts) {
    entries.push({ name: `attachments/${name}`, data: buf });
  }
  for (const e of companionEntries) entries.push(e);

  const manifest: StashManifest = {
    stashSchema: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    sourceFolder: input.sourceFolder,
    noteCount: allNotes.length,
    rootIds: input.rootNotes.map((n) => n.id),
    ...(companionManifest.length ? { companions: companionManifest } : {}),
    ...(attCompanionManifest.length ? { attachmentCompanions: attCompanionManifest } : {}),
    ...(input.bundledAttachmentPaths ? { attachmentOrigins: Object.fromEntries(attOrigins) } : {}),
  };
  entries.push({ name: "manifest.json", data: JSON.stringify(manifest, null, 2) });

  if (warnings.length) {
    entries.push({ name: "warnings.txt", data: warnings.join("\n") });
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
): Promise<Uint8Array> {
  const entries: ZipEntry[] = [];
  const collectedAtts = new Map<string, ArrayBuffer>();
  const warnings: string[] = [];
  const usedNames = new Set<string>();
  // 0.211.4 (F2): same path-vs-basename identity fix as buildStashZip above —
  // two attachments sharing a name in different folders must not collapse into one
  // bundle entry, silently giving the second note the first note's file.
  const attBundleName = new Map<string, string>();
  const takenAttNames = new Set<string>();
  const bundleNameFor = (af: TFile): string => {
    const existing = attBundleName.get(af.path);
    if (existing) return existing;
    let name = af.name;
    for (let i = 2; takenAttNames.has(name); i++) name = uniqueAttachmentName(af.name, i);
    takenAttNames.add(name);
    attBundleName.set(af.path, name);
    return name;
  };

  for (const n of notes) {
    let md = await readForBundle(() => app.vault.read(n.file), n.file.path, "a note");
    // Collect + rewrite attachments before filtering (frontmatter-only has no
    // body to reference them, so skip that case).
    if (content !== "frontmatter") {
      const bodyPaths = new Set<string>(); // 0.520.0: gates the frontmatter self-heal
      for (const ref of extractAttachmentRefs(md)) {
        const af = app.metadataCache.getFirstLinkpathDest(ref, n.file.path);
        if (!af) { warnings.push(`Missing attachment "${ref}" in ${n.file.path}`); continue; }
        const basename = bundleNameFor(af);
        if (!collectedAtts.has(basename)) collectedAtts.set(basename, await readForBundle(() => app.vault.readBinary(af), af.path, "an attached file"));
        bodyPaths.add(af.path);
        md = rewriteAttachmentRef(md, ref, basename);
      }
      md = rewriteFrontmatterAttachmentList(md, app, n.file.path, bundleNameFor, bodyPaths);
    }
    const data = filterNoteContent(md, content);
    // Flat, collision-free filenames (the subtree may span nested folders).
    let name = n.file.name;
    while (usedNames.has(name)) name = `${n.file.basename}-${newId(4)}.md`;
    usedNames.add(name);
    entries.push({ name: `notes/${name}`, data });
  }

  for (const [name, buf] of collectedAtts) entries.push({ name: `attachments/${name}`, data: buf });
  if (warnings.length) entries.push({ name: "warnings.txt", data: warnings.join("\n") });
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
export async function importFromFileMap(
  app: App,
  zip: Record<string, Uint8Array>,
  destFolder: string,
  existingIds: Set<StashpadId>,
  opts: StashImportOptions = {},
): Promise<ImportSummary> {
  const manifestBytes = zip["manifest.json"];
  if (!manifestBytes) throw new Error("Not a valid .stash package: missing manifest.json");
  const manifest = JSON.parse(bytesToStr(manifestBytes)) as StashManifest;
  if (typeof manifest.stashSchema !== "number" || manifest.stashSchema > SCHEMA_VERSION) {
    throw new Error(`Unsupported .stash schema: v${manifest.stashSchema}`);
  }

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
      || safeZipEntryName(`${(fm.id as string) || "imported-" + newId(4)}.md`)
      || `imported-${newId(4)}.md`;
    parsed.push({ originalName: safeName, fm, body, raw: content });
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
  const takenIds = new Set<StashpadId>(existingIds);
  const claim = (candidate: StashpadId, oldId: StashpadId): StashpadId => {
    let id = candidate;
    while (takenIds.has(id)) id = `${oldId}-${newId(4)}-Imported`;
    takenIds.add(id);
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
    let newIdVal: StashpadId;
    if (opts.forceNewIds) {
      newIdVal = claim(newId(6), oldId); // cross-folder COPY → a fresh identity (not a same-id twin)
    } else if (takenIds.has(oldId)) {
      newIdVal = claim(`${oldId}-${newId(4)}-Imported`, oldId);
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
  let folderEnsured = false;
  for (const [name, bytes] of attEntries) {
    const basename = safeZipEntryName(name.slice("attachments/".length));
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
    const defaultPath = `${attachmentsFolder}/${basename}`;
    if (await app.vault.adapter.exists(defaultPath)) candidates.push(defaultPath);
    let reused: string | null = null;
    for (const cand of candidates) {
      // Round 58: write a copy instead. Round 62: for every import (a
      // cross-vault paste too), never a file inside a secure folder.
      if (opts.noReuse?.(cand) || inSecureFolder(cand)) continue;
      try {
        if (sameBytes(new Uint8Array(await app.vault.adapter.readBinary(cand)), zipBytes)) { reused = cand; break; }
      } catch { /* unreadable candidate — fall through to writing a copy */ }
    }
    if (reused) { attRoute.set(basename, reused); continue; } // identical → reuse, no copy
    // Different content (or nothing on disk yet): write to a unique _attachments path.
    let destPath = defaultPath;
    for (let n = 1; await app.vault.adapter.exists(destPath); n++) destPath = `${attachmentsFolder}/${uniqueAttachmentName(basename, n)}`;
    attRoute.set(basename, destPath);
    if (!folderEnsured) { await ensureFolder(app, attachmentsFolder); folderEnsured = true; }
    await app.vault.createBinary(destPath, zipBytes.buffer as ArrayBuffer);
    opts.createdPaths?.push(destPath);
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
      try { await app.vault.createBinary(compPath, data.slice().buffer as ArrayBuffer); opts.createdPaths?.push(compPath); }
      catch (e) { warnings.push(`Couldn't restore attachment companion for ${attName} — ${(e as Error).message}`); }
    }
  }

  // 0.277.0: index companion sidecars by their owning note's entry stem, so each
  // note can restore its companions after it lands (and follow the note's new
  // basename if the note was renamed on a collision). `ext` is the companion
  // filename minus the note stem (e.g. `.edtz`); a malformed record that doesn't
  // start with the stem falls back to the file's own extension.
  const companionsByStem = new Map<string, { ext: string; data: Uint8Array }[]>();
  // 0.648.0: trusted imports only (see the attachment companions above).
  if (!opts.stripReserved && Array.isArray(manifest.companions)) {
    for (const c of manifest.companions) {
      const data = zip[`companions/${c.i}`];
      if (!data) continue;
      const stem = String(c.noteStem ?? "");
      const fullName = String(c.name ?? "");
      if (!stem || !fullName) continue;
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
    const newIdVal = assigned.get(p); // per-note (F3), not idRemap.get(oldId)
    if (!newIdVal) { warnings.push(`Skipped ${p.originalName} — no id in frontmatter`); continue; }

    // 0.648.0 (review round 1): readId here too, so a `parent:` that YAML
    // turned into a number still finds its parent INSIDE the bundle (idRemap
    // keys are strings); it used to miss it and land at the top.
    const oldParent = readId(p.fm.parent);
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
      newParent = existingIds.has(oldParent) && !held ? oldParent : (opts.reparentRootsTo ?? ROOT_ID);
    }

    // Rewrite body: ![[basename]] -> ![[<routed path>]] (the _attachments copy,
    // or a reused existing file when deduping).
    const rewrittenBody = rewriteImportedAttachmentLinks(p.body, attRoute, attachmentsFolder);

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
      if (Array.isArray(p.fm.attachments)) filtered.attachments = p.fm.attachments;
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
        const bn = baseFileName(attachmentLinkPath(a));
        return toAttachmentLink(attRoute.get(bn) ?? `${attachmentsFolder}/${bn}`);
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
      await app.vault.create(outPath, finalContent);
      opts.createdPaths?.push(outPath);
      notePathsWritten.push(outPath);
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
        try { await app.vault.createBinary(compPath, comp.data.slice().buffer as ArrayBuffer); opts.createdPaths?.push(compPath); }
        catch (e) { warnings.push(`Couldn't restore companion ${compName} — ${(e as Error).message}`); }
      }
    } catch (e) {
      warnings.push(`Couldn't write ${p.originalName} — ${(e as Error).message}`);
    }
  }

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

  return { notesWritten, notePaths: notePathsWritten, attachmentsWritten, collisionsRenamed, warnings, colorAliases, idRemap: Object.fromEntries(idRemap) };
}

// ---------------- Helpers ----------------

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
    const af = app.metadataCache.getFirstLinkpathDest(ref, file.path);
    if (af && !seen.has(af.path)) { seen.add(af.path); out.push(af); }
  }
  return out;
}

function rewriteAttachmentRef(md: string, oldRef: string, basename: string): string {
  // Replace exactly inside ![[...]] occurrences only.
  return md.replace(new RegExp(`!\\[\\[${escapeRegex(oldRef)}(\\|[^\\]]+)?\\]\\]`, "g"),
    (_m, alias) => `![[${basename}${alias ?? ""}]]`);
}

/** Insert `-<n>` before the extension: `foo.png` + 2 -> `foo-2.png`. Used to give
 *  a same-named-but-different-content attachment a unique slot on unlock/import. */
function uniqueAttachmentName(basename: string, n: number): string {
  const dot = basename.lastIndexOf(".");
  return dot > 0 ? `${basename.slice(0, dot)}-${n}${basename.slice(dot)}` : `${basename}-${n}`;
}

function rewriteImportedAttachmentLinks(body: string, attRoute: Map<string, string>, attachmentsFolder: string): string {
  return body.replace(ATTACHMENT_LINK_RE, (match, ref: string, _aliasRaw) => {
    // If ref already contains a slash, leave it alone (assume the importer wants a specific path).
    if (ref.includes("/")) return match;
    // Point at the routed path (reused existing file when deduping, else the
    // _attachments copy). Fall back to _attachments for a ref that wasn't bundled.
    const target = attRoute.get(ref) ?? `${attachmentsFolder}/${ref}`;
    return match.replace(ref, target);
  });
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
  const remapped = (split.fm.attachments as string[]).map((a) => {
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

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
 *  Frontmatter that doesn't parse reads as empty, so it counts as changed. */
export function noteEditedSince(now: string, was: string): boolean {
  const a = splitFrontmatter(now);
  const b = splitFrontmatter(was);
  const body = (s: string): string => s.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  if (body(a.body) !== body(b.body)) return true;
  const own = (fm: Record<string, unknown>): Record<string, unknown> =>
    Object.fromEntries(Object.entries(fm ?? {}).filter(([k]) => !BACKGROUND_FRONTMATTER.has(k)));
  const was0 = own(b.fm);
  // Fix review of round 2: the OKF pass FILLS these when a note lacks them
  // (okf.ts), seconds after any file event, and the user owns them after. So
  // one that `was` didn't have is the background fill, not an edit; one it
  // had is compared like any other key (changed or removed = an edit).
  const now0 = Object.fromEntries(Object.entries(own(a.fm))
    .filter(([k]) => !(OKF_FILLED.has(k) && !(k in was0))));
  return stableJson(now0) !== stableJson(was0);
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
