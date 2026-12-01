import { App, TFile } from "obsidian";
import { FolderKeystore, isKeystoreFile } from "./folder-keystore";
import { buildStashZip, importStashZip, splitFrontmatter, resolveNoteAttachmentFiles } from "./stash-package";
import { encryptWithKey, decryptWithKey, isEncryptedStash } from "./stash-crypto";
import { type StashpadId } from "./types";
import { readId } from "./id-service";
import { unzipFiles, zipFiles } from "./zip";
import { safeFileName } from "./safe-filename";
import { titleFromBasename } from "./slug-service";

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
function sidecarPath(blobPath: string): string { return blobPath.replace(/\.(stashenc|stashpack)$/, `.${STASHMETA_EXT}`); }
export async function readLockedMeta(app: App, blobPath: string): Promise<LockedMeta | null> {
  try { return JSON.parse(await app.vault.adapter.read(sidecarPath(blobPath))) as LockedMeta; }
  catch { return null; }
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
}

export interface SubtreeNode {
  id: StashpadId; file: TFile; parent: StashpadId | null; created: string;
  /** 0.306.0: pin/task state carried out to the sidecar on lock (P1). */
  pinned?: boolean; pinnedAt?: number; listPinned?: string | boolean;
  task?: boolean; due?: string; completed?: boolean;
}

/** 0.517.9: one disk read of every Stashpad note directly in `folder` — the scan
 *  `collectSubtree` used to repeat on every call, moved out unchanged. A caller
 *  collecting K roots in a loop reads this once and passes it to each
 *  `collectSubtree`, so a K-root copy/cut/paste/export reads the folder once
 *  instead of K times. Cleans the path itself: a raw path with a trailing slash
 *  would otherwise match zero files and silently collect nothing. The result is
 *  a point-in-time snapshot — only reuse it within ONE read-only pass (never
 *  across a trash/import, an undo/redo closure, or a later call). */
export async function readFolderSubtreeNodes(app: App, folder: string): Promise<SubtreeNode[]> {
  const cleaned = folder.replace(/\/+$/, "");
  const nodes: SubtreeNode[] = [];
  // Read frontmatter from DISK, not metadataCache — the cache can lag right
  // after edits/imports, and an under-read here would bundle an INCOMPLETE
  // subtree (leaving children orphaned or stranded). Disk is authoritative.
  for (const f of app.vault.getMarkdownFiles()) {
    if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== cleaned) continue;
    let fm: Record<string, unknown>;
    try { fm = splitFrontmatter(await app.vault.read(f)).fm; } catch { continue; }
    // 0.527.1: readId — a bare all-digit id/parent (YAML number) is still an
    // id. With typeof it was skipped, so a lock left that note out of the
    // bundle (plaintext left behind) and its children looked parentless.
    const nodeId = readId(fm.id);
    if (nodeId === null) continue;
    nodes.push({
      id: nodeId, file: f,
      parent: readId(fm.parent),
      created: typeof fm.created === "string" ? fm.created : typeof fm.created === "number" ? String(fm.created) : "",
      // 0.306.0: capture pin/task state so lockSubtree can surface it (P1).
      pinned: fm.pinned === true || undefined,
      pinnedAt: typeof fm.pinnedAt === "number" ? fm.pinnedAt : undefined,
      listPinned: (typeof fm.listPinned === "string" || fm.listPinned === true) ? (fm.listPinned as string | boolean) : undefined,
      task: fm.task === true || undefined,
      due: typeof fm.due === "string" ? fm.due : (typeof fm.due === "number" ? new Date(fm.due).toISOString() : undefined),
      completed: fm.completed === true || undefined,
    });
  }
  return nodes;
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
async function writeBlobVerified(app: App, blobPath: string, blob: Uint8Array): Promise<void> {
  await app.vault.adapter.writeBinary(blobPath, blob as unknown as ArrayBuffer);
  let onDisk: Uint8Array;
  try { onDisk = new Uint8Array(await app.vault.adapter.readBinary(blobPath)); }
  catch (e) { throw new Error(`Couldn't read back the encrypted file to verify it (${(e as Error).message}). Nothing was deleted.`); }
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
): Promise<{ unpurged: string[] }> {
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
    if (baseline != null) {
      try {
        const st = await app.vault.adapter.stat(n.file.path);
        if (st && st.mtime !== baseline) {
          console.warn("[Stashpad] note changed since it was bundled — keeping plaintext", n.file.path);
          unpurged.push(n.file.path);
          continue;
        }
      } catch { /* stat failed — fall through and let delete try */ }
    }
    try { await app.vault.delete(n.file); }
    catch (e) { console.warn("[Stashpad] couldn't delete plaintext note", n.file.path, e); unpurged.push(n.file.path); }
  }
  for (const [path, af] of subtreeAtts) {
    if (sharedExternally.has(path)) continue;
    // 0.516.0: not in the bundle (embedded after it was built, or never
    // baselined) — deleting it would be permanent with no copy in the blob.
    if (!inBundle(path)) {
      console.warn("[Stashpad] attachment isn't in the bundle (embedded after it was built) — keeping plaintext", path);
      unpurged.push(path);
      continue;
    }
    // Same mid-lock-edit guard as notes: if the attachment changed since it was
    // baselined (re-pasted image, sync write) its newer bytes aren't in the blob
    // — keep the plaintext rather than destroy the newer copy. (0.140.8)
    const baseline = mtimes?.get(path);
    if (baseline != null) {
      try {
        const st = await app.vault.adapter.stat(path);
        if (st && st.mtime !== baseline) {
          console.warn("[Stashpad] attachment changed since it was bundled — keeping plaintext", path);
          unpurged.push(path);
          continue;
        }
      } catch { /* stat failed — fall through and let delete try */ }
    }
    try { await app.vault.delete(af); }
    catch (e) { console.warn("[Stashpad] couldn't delete exclusive attachment", path, e); unpurged.push(path); }
  }
  // Companion sidecars: same mid-op edit guard, then permanent delete (the blob
  // holds the recoverable copy). A companion we can't remove is still readable
  // plaintext, so it's reported as unpurged like any other. EXCEPTION (0.451.0):
  // if it's ALREADY gone, that's success not failure — the history plugin itself
  // (Edit History) deletes its `.edtz` as a side effect of the note delete above,
  // so it's frequently gone before we get here; reporting it unpurged would wrongly
  // claim readable plaintext remains.
  for (const cf of companions) {
    if (!(await app.vault.adapter.exists(cf.path))) continue; // already removed = purged
    const baseline = mtimes?.get(cf.path);
    if (baseline != null) {
      try {
        const st = await app.vault.adapter.stat(cf.path);
        if (st && st.mtime !== baseline) {
          console.warn("[Stashpad] companion changed since it was bundled — keeping plaintext", cf.path);
          unpurged.push(cf.path);
          continue;
        }
      } catch { /* stat failed — fall through and let delete try */ }
    }
    try { await app.vault.delete(cf); }
    catch (e) {
      // Lost a race with the history plugin between the exists check and here? If
      // it's gone now, it's purged; only a still-present file is a real leak.
      if (await app.vault.adapter.exists(cf.path)) { console.warn("[Stashpad] couldn't delete companion sidecar", cf.path, e); unpurged.push(cf.path); }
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
      console.warn("[Stashpad] attachment companion's attachment isn't in the bundle — keeping plaintext", cf.path);
      unpurged.push(cf.path);
      continue;
    }
    const baseline = mtimes?.get(cf.path);
    if (baseline != null) {
      try {
        const st = await app.vault.adapter.stat(cf.path);
        if (st && st.mtime !== baseline) {
          console.warn("[Stashpad] attachment companion changed since it was bundled — keeping plaintext", cf.path);
          unpurged.push(cf.path);
          continue;
        }
      } catch { /* stat failed — fall through and let delete try */ }
    }
    try { await app.vault.delete(cf); }
    catch (e) {
      if (await app.vault.adapter.exists(cf.path)) { console.warn("[Stashpad] couldn't delete attachment companion", cf.path, e); unpurged.push(cf.path); }
    }
  }
  return { unpurged };
}

/** Lock a subtree into one `.stashenc` bundle, encrypted with `dek`. RAM-first:
 *  build + encrypt in memory, write the blob, **verify it round-trips**, and only
 *  THEN trash the plaintext note files. Returns info for a placeholder. */
export async function lockSubtree(
  app: App, folder: string, rootId: StashpadId, dek: Uint8Array, prevSibling: StashpadId | null = null,
  hideTitle = false, blobFolder?: string, companionExts: string[] = [],
): Promise<LockResult> {
  const sub = await collectSubtree(app, folder, rootId);
  if (!sub) throw new Error("Couldn't find that note to lock.");
  const { rootNote, descendants, parentId } = sub;

  // Baseline mtimes BEFORE bundling — purge skips any file edited after this
  // point (its newer content isn't in the blob and must not be destroyed).
  const allNodes = [rootNote, ...descendants];
  // 0.277.0/0.451.0: resolve companions for the notes AND their attachments in one
  // walk, with mtime baselines — purge skips any file edited after this point (its
  // newer content isn't in the blob and must not be destroyed).
  const { companionsByPath, attachmentCompanionsByPath, noteCompanions: allCompanions, attachmentCompanions, mtimes } =
    await gatherSubtreeCompanions(app, allNodes, companionExts);

  // 0.516.0: the builder fills this with the attachments it actually wrote; the
  // purge may only permanently delete those (purge set ⊆ bundle set).
  const bundledAttachmentPaths = new Set<string>();
  const zip = await buildStashZip(app, {
    rootNotes: [{ id: rootNote.id, file: rootNote.file, companions: companionsByPath.get(rootNote.file.path) }],
    allDescendants: descendants.map((d) => ({ id: d.id, file: d.file, companions: companionsByPath.get(d.file.path) })),
    sourceFolder: folder,
    attachmentCompanionsByPath,
    bundledAttachmentPaths,
  });
  const blob = await encryptWithKey(zip, dek);

  // Verify the blob round-trips BEFORE destroying any plaintext — full byte
  // equality, not just length, since we PERMANENTLY delete the originals below
  // (the blob is the only surviving copy, so it must be provably decryptable).
  const back = await decryptWithKey(blob, dek);
  if (back.length !== zip.length) throw new Error("Encryption self-check failed (size mismatch).");
  for (let i = 0; i < zip.length; i++) {
    if (back[i] !== zip[i]) throw new Error("Encryption self-check failed (content mismatch).");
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
  for (let n = 1; await app.vault.adapter.exists(blobPath); n++) blobPath = `${cleaned}/${base} (${n}).${STASHENC_EXT}`;
  await writeBlobVerified(app, blobPath, blob);

  // Write the plaintext sidecar (placeholder metadata) BEFORE trashing originals.
  const all = allNodes;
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
  const meta: LockedMeta = {
    // Empty title when hiding — the real title lives ONLY inside the encrypted
    // blob. Placement uses parentId/rootId/prevSibling, so "" doesn't break it.
    v: items ? 2 : 1, parentId, title: hideTitle ? "" : titleFromFile(rootNote.file), count: all.length,
    created: rootNote.created, rootId, prevSibling,
    ...(items ? { items, bundlePinned } : {}),
  };
  try { await app.vault.adapter.write(sidecarPath(blobPath), JSON.stringify(meta)); }
  catch (e) { console.warn("[Stashpad] couldn't write lock sidecar", e); }

  // Blob + sidecar written + verified byte-for-byte (in memory AND on disk) —
  // now PERMANENTLY delete the plaintext originals (notes + subtree-exclusive
  // attachments). The blob is the recoverable copy. See purgeSubtreePlaintext
  // for the why-not-trash rationale.
  const { unpurged } = await purgeSubtreePlaintext(app, all, mtimes, allCompanions, attachmentCompanions, bundledAttachmentPaths);

  return { blobPath, noteCount: all.length, rootId, parentId, title: meta.title, created: rootNote.created, unpurged };
}

/** Unlock a `.stashenc` bundle back into a folder (decrypt → importStashZip), then
 *  remove the blob. Defaults to the blob's own folder; pass `destFolder` to restore
 *  elsewhere (e.g. archive-undo restores the blob back to its SOURCE folder). */
export async function unlockBundle(
  app: App, blobPath: string, dek: Uint8Array, existingIds: Set<StashpadId>, destFolder?: string,
  isStashpadFolder?: (folder: string) => boolean,
  /** 0.558.1: where the bundle's root lands when its parent isn't in the
   *  destination (a fold relocking into another folder). Default: unchanged. */
  opts: { reparentRootsTo?: StashpadId | null } = {},
): Promise<{ notesWritten: number; restoredTo: string; idRemap: Record<string, StashpadId> }> {
  const blob = new Uint8Array(await app.vault.adapter.readBinary(blobPath));
  if (!isEncryptedStash(blob)) throw new Error("Not an encrypted bundle.");
  const zip = await decryptWithKey(blob, dek); // throws on wrong key / tampering
  // Current callers pass trusted blob-derived paths, but reject traversal /
  // absolute destinations anyway in case a future caller plumbs sidecar data.
  const folder = safeVaultFolder(destFolder) ?? blobPath.replace(/\/[^/]*$/, "");
  // dedupeExisting: a SHARED attachment's original wasn't trashed on lock, so
  // reuse it instead of writing a duplicate copy into _attachments on unlock.
  // 0.523.8: only at its recorded origin path (older bundles: never another
  // Stashpad folder's _attachments), so a same-name twin elsewhere isn't linked.
  const summary = await importStashZip(app, zip, folder, existingIds, { dedupeExisting: true, isStashpadFolder, ...(opts.reparentRootsTo ? { reparentRootsTo: opts.reparentRootsTo } : {}) });
  await app.vault.adapter.remove(blobPath);
  try { await app.vault.adapter.remove(sidecarPath(blobPath)); } catch { /* sidecar may not exist */ }
  return { notesWritten: summary.notesWritten, restoredTo: folder, idRemap: summary.idRemap };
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
): Promise<{ blobPath: string; noteCount: number; rootId: StashpadId; originalFolder: string; title: string; unpurged: string[] }> {
  const sub = await collectSubtree(app, folder, rootId);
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
    created: rootNote.created, rootId, deletedAt,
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

  const { unpurged } = await purgeSubtreePlaintext(app, all, mtimes, allCompanions, attachmentCompanions, bundledAttachmentPaths);
  return { blobPath, noteCount: all.length, rootId, originalFolder: cleanedFolder, title: meta.title, unpurged };
}

/** Restore an encrypted-deleted bundle back into its ORIGINAL folder (from the
 *  sidecar), then remove the blob + sidecar. Falls back to the blob's own dir if
 *  the sidecar/originalFolder is missing. */
export async function restoreDeleted(
  app: App, blobPath: string, dek: Uint8Array, existingIds: Set<StashpadId>,
  isStashpadFolder?: (folder: string) => boolean,
): Promise<{ notesWritten: number; restoredTo: string }> {
  const blob = new Uint8Array(await app.vault.adapter.readBinary(blobPath));
  if (!isEncryptedStash(blob)) throw new Error("Not an encrypted bundle.");
  const meta = await readDeletedMeta(app, blobPath);
  // Sanitized + decrypts the hidden-titles origin; tampered sidecar values
  // can't redirect decrypted plaintext outside the vault.
  const dest = await deletedRestoreDest(app, blobPath, meta, dek);
  const zip = await decryptWithKey(blob, dek);
  const summary = await importStashZip(app, zip, dest, existingIds, { dedupeExisting: true, isStashpadFolder });
  await app.vault.adapter.remove(blobPath);
  try { await app.vault.adapter.remove(sidecarPath(blobPath)); } catch { /* may not exist */ }
  return { notesWritten: summary.notesWritten, restoredTo: dest };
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
): Promise<{ blobPath: string; noteCount: number; rootId: StashpadId; originalFolder: string; title: string; unpurged: string[] }> {
  const sub = await collectSubtree(app, folder, rootId);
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
    created: rootNote.created, rootId, deletedAt,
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
): Promise<{ notesWritten: number; restoredTo: string; bundleKept: boolean; warnings: string[] }> {
  const zip = new Uint8Array(await app.vault.adapter.readBinary(blobPath));
  const meta = await readDeletedMeta(app, blobPath);
  // No dek: plaintext bundles never hide their origin, so `originalFolder` (or the
  // blob's own trash-parent fallback) is always the source of truth.
  const dest = await deletedRestoreDest(app, blobPath, meta);
  const summary = await importStashZip(app, zip, dest, existingIds, { dedupeExisting: true, isStashpadFolder, ...(reparentRootsTo ? { reparentRootsTo } : {}) });
  // 0.211.6 (L3): the bundle is the ONLY copy of these notes — it was previously
  // removed unconditionally, so an import that wrote nothing, or skipped entries,
  // destroyed the notes it failed to restore. Since 0.211.4 a per-note write failure
  // is a warning rather than a throw, which makes an incomplete-but-not-thrown restore
  // a real shape. Keep the bundle unless the restore was clean and actually produced
  // notes; a leftover bundle is a visible, retryable item in the trash view, whereas a
  // deleted one is gone.
  const clean = summary.notesWritten > 0 && summary.warnings.length === 0;
  if (clean) {
    await app.vault.adapter.remove(blobPath);
    try { await app.vault.adapter.remove(sidecarPath(blobPath)); } catch { /* may not exist */ }
  } else {
    console.warn("[Stashpad] keeping the trash bundle — restore was incomplete", blobPath, summary.warnings);
  }
  return { notesWritten: summary.notesWritten, restoredTo: dest, bundleKept: !clean, warnings: summary.warnings };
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
export async function purgeDeletedBlob(app: App, blobPath: string): Promise<void> {
  await app.vault.adapter.remove(blobPath);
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
    zipEntries.push({ name: `files/${rel}`, data: await app.vault.adapter.readBinary(path) });
    try { const st = await app.vault.adapter.stat(path); if (st) mtimes.set(path, st.mtime); } catch { /* no baseline */ }
  }
  const zipBytes = await zipFiles(zipEntries);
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
  const blob = new Uint8Array(await app.vault.adapter.readBinary(blobPath));
  if (!isEncryptedStash(blob)) throw new Error("Not an encrypted bundle.");
  const zipBytes = await decryptWithKey(blob, dek);
  const zip = await unzipFiles(zipBytes);
  let written = 0;
  for (const [name, entry] of Object.entries(zip)) {
    if (!name.startsWith("files/")) continue;
    const rel = safeTrashRelPath(name.slice("files/".length));
    if (!rel) { console.warn("[Stashpad] skipped unsafe trash entry", name); continue; }
    const dir = `${OBSIDIAN_TRASH_DIR}/${rel}`.split("/").slice(0, -1).join("/");
    let cur = "";
    for (const seg of dir.split("/")) {
      cur = cur ? `${cur}/${seg}` : seg;
      if (!(await app.vault.adapter.exists(cur))) await app.vault.adapter.mkdir(cur);
    }
    let dest = `${OBSIDIAN_TRASH_DIR}/${rel}`;
    for (let n = 1; await app.vault.adapter.exists(dest); n++) {
      dest = `${OBSIDIAN_TRASH_DIR}/${rel.replace(/(\.[^./]*)?$/, ` (${n})$1`)}`;
    }
    await app.vault.adapter.writeBinary(dest, entry.buffer as ArrayBuffer);
    written++;
  }
  await app.vault.adapter.remove(blobPath);
  try { await app.vault.adapter.remove(sidecarPath(blobPath)); } catch { /* may not exist */ }
  return { filesWritten: written };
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
export async function lockRawFolder(app: App, folder: string, dek: Uint8Array, keyId: string | undefined, stamp: string): Promise<{ blobPath: string; fileCount: number; unpurged: string[] }> {
  const cleaned = folder.replace(/\/+$/, "");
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
  const files = (await listFilesRecursive(app, cleaned)).filter((f) =>
    !f.endsWith(`.${STASHENC_EXT}`)
    && !f.endsWith(`.${STASHMETA_EXT}`)
    && !isKeystoreFile(f));
  if (files.length === 0) throw new Error("This folder has no files to encrypt.");
  const entries: { name: string; data: ArrayBuffer }[] = [];
  const mtimes = new Map<string, number>();
  for (const p of files) {
    entries.push({ name: `files/${p.slice(cleaned.length + 1)}`, data: await app.vault.adapter.readBinary(p) });
    try { const st = await app.vault.adapter.stat(p); if (st) mtimes.set(p, st.mtime); } catch { /* no baseline */ }
  }
  const zipBytes = await zipFiles(entries);
  const blob = await encryptWithKey(zipBytes, dek);
  const back = await decryptWithKey(blob, dek);
  if (back.length !== zipBytes.length) throw new Error("Encryption self-check failed (size).");
  for (let i = 0; i < zipBytes.length; i++) if (back[i] !== zipBytes[i]) throw new Error("Encryption self-check failed (content).");
  const base = safeBlobBase(cleaned.split("/").pop() || "folder");
  let blobPath = `${cleaned}/${base}.${STASHENC_EXT}`;
  for (let n = 1; await app.vault.adapter.exists(blobPath); n++) blobPath = `${cleaned}/${base} (${n}).${STASHENC_EXT}`;
  await writeBlobVerified(app, blobPath, blob);
  const meta: DeletedMeta = { v: 1, kind: "rawfolder", originalFolder: cleaned, parentId: null, title: cleaned.split("/").pop() || "", count: files.length, created: stamp, rootId: "", deletedAt: stamp, ...(keyId ? { keyId } : {}) };
  try { await app.vault.adapter.write(sidecarPath(blobPath), JSON.stringify(meta)); } catch (e) { console.warn("[Stashpad] couldn't write rawfolder sidecar", e); }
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
  return { blobPath, fileCount: files.length, unpurged };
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
  let baseline: number | null = null;
  try { const st = await app.vault.adapter.stat(filePath); if (st) baseline = st.mtime; } catch { /* no baseline */ }
  const entries = [{ name: `files/${name}`, data: await app.vault.adapter.readBinary(filePath) }];
  const zipBytes = await zipFiles(entries);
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
    throw new Error(`Encrypted the companion but couldn't remove its plaintext (${(e as Error).message}).`);
  }
  return { blobPath };
}

/** Decrypt a kind:"rawfolder" bundle back into its folder, then remove the blob +
 *  sidecar. Existing files are never overwritten (suffix). */
export async function unlockRawFolder(app: App, blobPath: string, dek: Uint8Array): Promise<{ filesWritten: number; folder: string }> {
  const blob = new Uint8Array(await app.vault.adapter.readBinary(blobPath));
  if (!isEncryptedStash(blob)) throw new Error("Not an encrypted bundle.");
  const meta = await readDeletedMeta(app, blobPath);
  const folder = safeVaultFolder(meta?.originalFolder) ?? blobPath.replace(/\/[^/]*$/, "");
  const zipBytes = await decryptWithKey(blob, dek);
  const zip = await unzipFiles(zipBytes);
  let written = 0;
  for (const [name, entry] of Object.entries(zip)) {
    if (!name.startsWith("files/")) continue;
    const rel = safeTrashRelPath(name.slice("files/".length));
    if (!rel) { console.warn("[Stashpad] skipped unsafe folder entry", name); continue; }
    const dir = `${folder}/${rel}`.split("/").slice(0, -1).join("/");
    let cur = "";
    for (const seg of dir.split("/")) { cur = cur ? `${cur}/${seg}` : seg; if (cur && !(await app.vault.adapter.exists(cur))) await app.vault.adapter.mkdir(cur); }
    let dest = `${folder}/${rel}`;
    for (let n = 1; await app.vault.adapter.exists(dest); n++) dest = `${folder}/${rel.replace(/(\.[^./]*)?$/, ` (${n})$1`)}`;
    await app.vault.adapter.writeBinary(dest, entry.buffer as ArrayBuffer);
    written++;
  }
  await app.vault.adapter.remove(blobPath);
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
  return out;
}
