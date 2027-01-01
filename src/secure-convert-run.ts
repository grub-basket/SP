// 0.637.0: secure folders step 9, "Convert to secure folder" (design §10).
// Settings only (Encryption → the folder): a read-only look, the folder's
// name typed to confirm, then one group at a time. Pure rules and words:
// src/secure-convert.ts.
//
// The order is what keeps it safe:
//  1. While the folder is still lockable, every note, locked group and
//     deleted group is written as sealed `.stashsec` notes (+ `.stashatt`
//     files) with the folder's own key, and each is read back (the stores do
//     that). Plain notes are bundled exactly the way Lock bundles them
//     (buildStashEntries: attachments, Edit History companions), so the same
//     reader handles plain, locked and deleted notes. Once the first sealed
//     note is there, the folder is on the secure hold (0.620.1: a folder with
//     encrypted notes in it holds), so nothing writes plain notes into it.
//  2. A check that nothing changed meanwhile (notes, files, locked files).
//     Anything changed: everything written is taken away again, the folder
//     is exactly as it was.
//  3. The switch, the one commit point: the synced secure marker naming the
//     folder's EXISTING key id, saved. From here the folder is secure.
//  4. Afterwards: the plain originals are removed the way Lock removes them
//     (purgeSubtreePlaintext: only files that were bundled and haven't
//     changed since), the old locked files (still sealed) move into
//     `_old-key/converted/` for "Remove the old copy", and Stashpad's own
//     plain bookkeeping for the folder goes.
// Notices and console lines carry counts only, never a title or a name.
import { FuzzySuggestModal, Modal, Platform, TFile, type App, type TAbstractFile } from "obsidian";
import type StashpadPlugin from "./main";
import { EditHistoryRefusal, lockCompanionExts, packedHistoryPath, withEditHistory } from "./edit-history";
import { ConfirmModal, TypeToConfirmModal } from "./modals";
import { notify } from "./notify";
import { forgetRecentFiles } from "./recent-files";
import { RESERVED_FRONTMATTER, ROOT_ID, STASHPAD_SIDECAR_FILES, STASHPAD_VIEW_TYPE, isStashpadSidecar, type StashpadId } from "./types";
import { newId } from "./id-service";
import { readId } from "./id-service";
import { SecureNoteStore, isSecureNoteStagingFile } from "./secure-note-store";
import { SecureFileStore, isSecureFileStagingFile } from "./secure-file-store";
import {
  SECURE_MAX_BODY_BYTES, SECURE_NOTE_EXT, SECURE_TRASH_DIR, encodeSecureNote, secureNoteFileName, type SecureKey,
} from "./secure-note-format";
import {
  SECURE_FILE_EXT, SECURE_FILE_MAX_BYTES, SECURE_FILES_DIR, cleanSecureFileName, cleanSecureFileType,
  newSecureFileId, secureFilePath, secureFileTrashPath, type SecureFileInfo, type SecureFileRef,
} from "./secure-file-format";
import { SECURE_OLD_KEY_DIR } from "./secure-rekey";
import { secureTrashNameRefusal } from "./secure-folder-rules";
import { SECURE_HOME_EXPLAINER, homeBodyIsDefault, homeMarkOf, replaceHomeBody, splitFrontmatter as splitHome } from "./secure-home-mark";
import {
  CONVERT_JOURNAL, CONVERT_OLD_DIR, convertAnalysisWords, convertIntroWords, convertOutcomeWords, embedIsOwnNote, newIdSpace, parentFor,
  CONVERT_CHANGED_PREFIX, isConvertedChangedCopy, rawFrontmatterOf, yamlHasComment, jsonWithoutFolderRecords, jsonlWithoutFolder, textLogWithoutFolder, textNamesFolder, parentsFirst, plainListTitle, splitLogWithoutFolder, parseBundle, secureHeaderFor, secureIdFor, secureTypeForName, settingsWithoutFolder, SiblingPlanner,
  parseOrderSidecar, parseSortSidecar,
  type ConvertAnalysis, type ConvertReport, type IdSpace, type LockedRootPlace, type SiblingKeys,
} from "./secure-convert";
import {
  STASHENC_EXT, STASHMETA_EXT, STASHPACK_EXT, companionFilesFor, filesToEncrypt, gatherSubtreeCompanions,
  purgeBundledPlaintext, readDeletedMeta, readFolderSubtreeNodes, unlockRawFolderInto, StoredTwiceError, type SubtreeNode,
} from "./encryption-ops";
import {
  LOCKED_PARTS_DIR, OLD_BUNDLES_DIR, SPLIT_TMP_EXT, groupDirOf, isGroupIndex, readLockedEntries,
} from "./locked-group";
import { decryptWithKey, encryptWithKey, isEncryptedStash } from "./stash-crypto";
import { buildStashEntries, ownDocumentsShown, resolveNoteAttachmentFiles, splitFrontmatter } from "./stash-package";
import { OWN_BUNDLE_CAPS, unzipFiles, zipFiles } from "./zip";
import { isKeystoreFile } from "./folder-keystore";
import { SORT_MODES_ORDER } from "./sort-store";
import { SettingsBackupStore } from "./settings-backup";
import { deletedFilesGoTo, trashPath } from "./trash";
import { isConverting, startConverting, stopConverting } from "./convert-busy";
import { isSplitting, otherDeviceSplitting } from "./locked-split";
import { CLAIM_EXT } from "./split-claim";

const clean = (p: string): string => (p ?? "").replace(/^\/+|\/+$/g, "");
const baseName = (p: string): string => clean(p).split("/").pop() || clean(p);
type Adapter = App["vault"]["adapter"];

/** Folders with a conversion running on this device: src/convert-busy.ts
 *  (Lock and Split ask it too). */
const busy = { has: isConverting, add: startConverting, delete: stopConverting };
/** Round 24: where a folder being converted was renamed or moved to during
 *  the run (it, or a folder above it), so a take-back follows its files. */
const movedDuringRun = new Map<string, string>();
const MOVED_DURING_RUN = "The folder was renamed or moved while it was being converted. Nothing was changed: convert it again under its new name.";

/** Files an operating system or file manager drops into any folder. */
const OS_JUNK = new Set([".DS_Store", "desktop.ini", "Thumbs.db", ".localized"]);
/** Stashpad's import / export folders (and the old archive names). Files in
 *  them are plain copies: they stop the conversion until moved. */
const IO_DIRS = new Set(["_imports", "_exports", "_processed", "_failed-imports", "_archive", ".archive"]);
/** Plain bookkeeping files Stashpad keeps in a folder (order, sort,
 *  structure snapshot): removed after the switch (isStashpadSidecar). */

/** Every file and folder under `dir`. `tooDeep`: something deeper than the
 *  walk goes (the look refuses then: it can't vouch for what it didn't see). */
async function listAll(a: Adapter, dir: string, depth = 0): Promise<{ files: string[]; folders: string[]; tooDeep: boolean; failed: boolean }> {
  const out = { files: [] as string[], folders: [] as string[], tooDeep: false, failed: false };
  if (depth > 12) { out.tooDeep = true; return out; }
  let l: { files: string[]; folders: string[] };
  // Blind review round 6: a listing that fails says so (a missing folder
  // isn't a failure): "empty" must never be guessed from an error.
  try { l = await a.list(dir); } catch { out.failed = await a.exists(dir).catch(() => true); return out; }
  out.files.push(...l.files);
  for (const d of l.folders) {
    out.folders.push(d);
    const sub = await listAll(a, d, depth + 1);
    out.files.push(...sub.files);
    out.folders.push(...sub.folders);
    if (sub.tooDeep) out.tooDeep = true;
    if (sub.failed) out.failed = true;
  }
  return out;
}
/** Remove `dir` only when it holds no file at any depth: its empty
 *  subfolders first (deepest first), each without recursion, so a folder
 *  that isn't empty (or couldn't be listed) is never removed with what's in
 *  it (blind review round 6). True when it's gone. */
async function removeEmptyTree(a: Adapter, dir: string): Promise<boolean> {
  try {
    if (!(await a.exists(dir))) return true;
    const l = await listAll(a, dir);
    if (l.failed || l.tooDeep || l.files.length) return false;
    // Obsidian's desktop adapter does `rmdir(path, false)` with a plain `rm`,
    // which refuses every folder (EISDIR, seen live). So each folder,
    // deepest first, is listed AGAIN right before it goes, and only one that
    // lists as holding nothing at all is removed (the recursive call, on a
    // folder just shown empty).
    for (const d of [...l.folders, dir].sort((x, y) => y.length - x.length)) {
      let now: { files: string[]; folders: string[] };
      try { now = await a.list(d); } catch { return false; }
      if (now.files.length || now.folders.length) return false;
      // Round 25: to the trash, not a recursive rmdir: a file that synced in
      // since the listing just above stays recoverable.
      if (!(await a.trashSystem(d))) await a.trashLocal(d);
    }
    return !(await a.exists(dir));
  } catch { return false; }
}
const extOf = (p: string): string => { const n = p.slice(p.lastIndexOf("/") + 1); const i = n.lastIndexOf("."); return i <= 0 ? "" : n.slice(i + 1).toLowerCase(); };
async function statOf(a: Adapter, p: string): Promise<string> {
  try { const s = await a.stat(p); return s ? `${s.mtime}:${s.size}` : "gone"; } catch { return "gone"; }
}
/** 0.648.0 (blind review C2-2): a sidecar's text, null when there's no file,
 *  false when one is there but couldn't be read. */
async function sidecarTextOf(a: Adapter, p: string): Promise<string | null | false> {
  try { return (await a.exists(p)) ? await a.read(p) : null; } catch { return false; }
}
async function removeQuiet(a: Adapter, p: string): Promise<boolean> {
  try { if (await a.exists(p)) await a.remove(p); return !(await a.exists(p)); } catch { return false; }
}
async function ensureDir(app: App, dir: string, root?: string): Promise<void> {
  const a = app.vault.adapter;
  if (await a.exists(dir)) return;
  // Blind review round 59: the tidy-up works on the path it started with; a
  // folder renamed meanwhile must not get its old path back (an empty
  // `<old name>/_old-key/converted`, or a sealed batch landing there).
  if (root !== undefined && !(await a.exists(root))) throw new Error("the folder was moved");
  try { await app.vault.createFolder(dir); }
  catch (e) { if (!(await a.exists(dir))) throw e; }
}

/** Everything the look and the run need to know about the folder. */
interface ConvertScan {
  analysis: ConvertAnalysis;
  keyId: string;
  /** Plain notes, the Home note left out. */
  nodes: SubtreeNode[];
  home: TFile | null;
  /** The Home note's body when it's the person's own text, else null. */
  homeText: string | null;
  locked: string[];
  trashSealed: string[];
  trashPlain: string[];
  /** Sealed files a conversion cut short left (replaced). */
  leftovers: string[];
  /** Stashpad's plain bookkeeping in the folder, removed after the switch. */
  bookkeeping: string[];
  /** Stashpad's note history (past versions): sealed into the old copy. */
  historyFiles: string[];
  /** Round 16: the split's kept old copies (and their parts) in `_old-bundles`,
   *  as the look saw them: only these move aside with the old copy. */
  oldBundleFiles: string[];
}

/** Round 20: `_deleted/` groups (the vault's older Deleted notes) that came
 *  from `f`: by their plain origin, or, with `dek` (the folder's key), by the
 *  sealed one a hidden-title delete keeps. */
async function oldDeletedFrom(plugin: StashpadPlugin, f: string, dek: Uint8Array | null, keyId?: string): Promise<string[]> {
  const out: string[] = [];
  for (const tf of plugin.app.vault.getFiles()) {
    if (tf.extension !== STASHENC_EXT || !(tf.path.startsWith("_deleted/"))) continue;
    const meta = await readDeletedMeta(plugin.app, tf.path);
    if (!meta || meta.kind !== "deleted") continue;
    let origin = clean(meta.originalFolder ?? "");
    if (!origin && meta.originalFolderEnc && dek && (!keyId || (meta as { keyId?: string }).keyId === keyId)) {
      try { origin = clean(new TextDecoder().decode(await decryptWithKey(fromB64(meta.originalFolderEnc), dek))); } catch { /* another key */ }
    }
    if (origin && (origin === f || origin.startsWith(`${f}/`))) out.push(tf.path);
  }
  return out;
}

/** 0.637.0: the read-only look (§10's analysis). Reads files, writes nothing,
 *  needs no key. Null when the folder has no password of its own. */
export async function scanConvert(plugin: StashpadPlugin, folder: string): Promise<ConvertScan | null> {
  const app = plugin.app;
  const a = app.vault.adapter;
  const f = clean(folder);
  const info = plugin.encryption.convertKeyInfo(f);
  if (!info) return null;
  const blockers: string[] = [];
  const names = new Set<string>();
  const block = (why: string, name?: string): void => {
    if (!blockers.includes(why)) blockers.push(why);
    if (name) names.add(name);
  };
  const rel = (p: string): string => p.slice(f.length + 1);

  if (plugin.settingsUnsaveable()) block("Stashpad couldn't read its settings file when it started, so it can't save the switch. Fix or restore that file and restart first.");
  // Blind review round 1: also the Home note's mark (synced with the notes,
  // so it can arrive before the settings that carry the marker) and this
  // device's remembered mark. Another device may have converted it already.
  if (plugin.settings.folderEncPrefs?.[f]?.secure || plugin.secureMarkerKeyId(f)) block("It's already a secure folder (it may have been converted on another device).");
  const nameRefusal = secureTrashNameRefusal(f);
  if (nameRefusal) block(nameRefusal);
  if (info.recoveryPassword) block("It has a recovery password, which secure folders don't use. Remove the recovery password first (or keep the folder lockable).");
  // Round 20: deleted notes of this folder kept in the vault's older Deleted
  // notes store (`_deleted/`, from before each folder had its own trash): a
  // restore into a secure folder is refused, so they'd be stuck there.
  for (const p of await oldDeletedFrom(plugin, f, null)) block("Some of its deleted notes are in the vault's older Deleted notes (from before each folder had its own). Restore them, or delete them for good, first.", p.slice(p.lastIndexOf("/") + 1));
  for (const sub of plugin.discoverStashpadFolders()) {
    if (sub !== f && sub.startsWith(`${f}/`)) block("Another Stashpad folder is inside it. Move it out first.", rel(sub));
  }
  const drafts = Object.values(plugin.settings.composerDrafts ?? {}).filter((d) => {
    const df = clean((d as { folder?: string }).folder ?? "");
    return (df === f || df.startsWith(`${f}/`)) && (!!(d as { sealed?: unknown }).sealed || (typeof (d as { text?: string }).text === "string" && !!(d as { text: string }).text.trim()));
  });
  if (drafts.length) block(`It has unsent text (${drafts.length === 1 ? "1 draft" : `${drafts.length} drafts`}). Send or discard it first.`);

  // Notes, the Home note, attachments and companions.
  const all = await readFolderSubtreeNodes(app, f, "folder");
  const homes = all.filter((n) => n.id === ROOT_ID);
  if (homes.length > 1) block("It has two Home notes. Remove one first.");
  const home = homes[0]?.file ?? null;
  let homeText: string | null = null;
  if (home) {
    if (homeMarkOf(app.metadataCache.getFileCache(home)?.frontmatter) !== null) {
      block("It's already a secure folder (it may have been converted on another device).");
    }
    // Round 16: the Home stays a plain note: properties of the person's own
    // on it (a description, tags) would stay readable. Stashpad's own are fine.
    const own = new Set<string>([...RESERVED_FRONTMATTER, "okfParent", "okfChildren"]);
    const extra = Object.keys(app.metadataCache.getFileCache(home)?.frontmatter ?? {}).filter((k) => !own.has(k));
    for (const k of extra) block("The Home note has properties of its own, which would stay readable. Move them into a note first.", k);
    try {
      const body = splitHome(await app.vault.read(home))?.body ?? null;
      if (body !== null && !homeBodyIsDefault(body)) homeText = body;
      // Blind review round 62: its text becomes a secure note, so the same
      // size limit (refused here with a reason, not mid-run).
      if (homeText !== null && new TextEncoder().encode(homeText).length > SECURE_MAX_BODY_BYTES) {
        block(`The Home note's own text is bigger than ${SECURE_MAX_BODY_BYTES / 1024 / 1024} MB, the limit for a secure note. Move most of it into notes first.`);
      }
      // Its text becomes a note, but files it shows would be left behind plain.
      if (homeText !== null && (await resolveNoteAttachmentFiles(app, home)).length) {
        block("The Home note's text shows attached files. Move that text and its files into a note first.");
      }
    } catch { block("The Home note couldn't be read."); }
  }
  const nodes = all.filter((n) => n.id !== ROOT_ID);
  const notePaths = new Set(all.map((n) => n.file.path));
  const exts = lockCompanionExts(app, plugin.settings.encryptCompanionExts);
  const companionPaths = new Set<string>();
  const attPaths = new Set<string>();
  // Round 12: the Home note's and the author pages' own companions (an Edit
  // History file, say) hold their earlier text: sealed into the old copy
  // with the note history, then removed.
  const sideFiles = new Set<string>();
  if (home) for (const c of companionFilesFor(app, home, exts)) sideFiles.add(c.path);
  for (const c of authorPagesIn(app, f)) for (const x of companionFilesFor(app, c, exts)) sideFiles.add(x.path);
  let totalBytes = 0;
  /** Round 15: each note's own bytes and its attached files', for the size of
   *  its whole top-level group (held in memory whole while it's converted). */
  const noteBytes = new Map<string, number>();
  for (const n of nodes) {
    for (const c of companionFilesFor(app, n.file, exts)) companionPaths.add(c.path);
    let own = n.file.stat?.size ?? 0;
    // Blind review round 39: a note too big for a secure note is refused here,
    // not after every group before it was sealed.
    if (own > SECURE_MAX_BODY_BYTES) block(`A note in it is bigger than ${SECURE_MAX_BODY_BYTES / 1024 / 1024} MB, the limit for a secure note. Split it, or move it to a normal folder, first.`, rel(n.file.path));
    let atts: TFile[] = [];
    try { atts = await resolveNoteAttachmentFiles(app, n.file); } catch { block("A note couldn't be read.", rel(n.file.path)); }
    for (const af of atts) {
      // Blind review round 1: an embedded NOTE (![[Other note]]) comes back
      // as an "attachment". One of this folder's notes is converted (and
      // removed) as a note; anything else would be removed with the folder's
      // notes as Lock does, though it isn't the folder's.
      if (af.extension === "md") {
        if (!notePaths.has(af.path) || af.path === home?.path) block("A note shows (embeds) a note that isn't one of this folder's notes. Change the embed into a link first.", af.path.startsWith(`${f}/`) ? rel(af.path) : af.name);
        continue;
      }
      own += af.stat.size;
      if (attPaths.has(af.path)) continue;
      attPaths.add(af.path);
      for (const c of companionFilesFor(app, af, exts)) companionPaths.add(c.path);
      totalBytes += af.stat.size;
      if (af.stat.size > SECURE_FILE_MAX_BYTES) block("An attached file is bigger than 100 MB, the limit for a secure folder. Move it to a normal folder first.", af.path.startsWith(`${f}/`) ? rel(af.path) : af.name);
    }
    noteBytes.set(n.id, (noteBytes.get(n.id) ?? 0) + own);
  }
  const documentsOutside = new Set<string>();
  for (const n of all) {
    try { for (const p of await ownDocumentsShown(app, n.file)) if (!p.startsWith(`${f}/`)) documentsOutside.add(p); }
    catch { /* unreadable: a blocker already */ }
  }
  for (const p of companionPaths) {
    const tf = app.vault.getAbstractFileByPath(p);
    if (tf instanceof TFile && tf.stat.size > SECURE_FILE_MAX_BYTES) block("An attached file is bigger than 100 MB, the limit for a secure folder. Move it to a normal folder first.", rel(p));
  }
  // Links from outside: to a note (that link stops working), to a file in the
  // folder (it would have to stay plain: refused).
  let linksIn = 0;
  const resolved = app.metadataCache.resolvedLinks ?? {};
  for (const [src, targets] of Object.entries(resolved)) {
    if (notePaths.has(src) || src === f || src.startsWith(`${f}/`)) continue;
    let toNote = false;
    for (const t of Object.keys(targets ?? {})) {
      if (!t.startsWith(`${f}/`)) continue;
      if (t.endsWith(".md")) toNote = true;
      else block("A file in it is also used by a note outside it, so it would have to stay in plain text. Move the file out, or remove the link, first.", rel(t));
    }
    if (toNote) linksIn++;
  }
  // Blind review round 61: other folders whose new-note template is a note
  // in this one (the template is converted, and their setting goes with the
  // folder's records): said, so they can pick another.
  let templatesIn = 0;
  for (const [usedBy, tpl] of Object.entries(plugin.settings.noteTemplates ?? {})) {
    const t = typeof tpl === "string" ? tpl.replace(/^\/+/, "") : "";
    const u = usedBy.replace(/^\/+|\/+$/g, "");
    if (t.startsWith(`${f}/`) && u !== f && !u.startsWith(`${f}/`)) templatesIn++;
  }

  // Every other file in the folder.
  const locked: string[] = [];
  const trashSealed: string[] = [];
  const trashPlain: string[] = [];
  const leftovers: string[] = [];
  const bookkeeping: string[] = [];
  const partFiles: string[] = [];
  const historyFiles: string[] = [];
  const oldBundleFiles: string[] = [];
  let lockedSplit = 0;
  let largestBytes = 0;
  // Round 15: the biggest group of plain notes (a top-level note with every
  // note under it and their attached files) counts for the memory too.
  {
    const parentOf = new Map(nodes.map((n) => [n.id, n.parent]));
    const topOf = new Map<string, string>();
    const top = (id: string): string => {
      const seen = new Set<string>();
      let cur = id;
      while (true) {
        const known = topOf.get(cur);
        if (known !== undefined) { cur = known; break; }
        const p = parentOf.get(cur);
        if (!p || p === ROOT_ID || p === cur || !parentOf.has(p) || seen.has(cur)) break;
        seen.add(cur);
        cur = p;
      }
      for (const s2 of seen) topOf.set(s2, cur);
      topOf.set(id, cur);
      return cur;
    };
    const groupBytes = new Map<string, number>();
    for (const [id, b] of noteBytes) { const t = top(id); groupBytes.set(t, (groupBytes.get(t) ?? 0) + b); }
    for (const b of groupBytes.values()) largestBytes = Math.max(largestBytes, b);
  }
  const tree = await listAll(a, f);
  if (tree.tooDeep) block("It has folders nested too deep to check. Move them out first.");
  if (tree.failed) block("Stashpad couldn't list everything in it just now. Try again.");
  // Blind review round 4: folders too, even empty ones: a folder's name is
  // plain text the secure folder would keep. Only Stashpad's own are fine.
  const OWN_DIRS = new Set<string>([SECURE_FILES_DIR, SECURE_TRASH_DIR, LOCKED_PARTS_DIR, OLD_BUNDLES_DIR, "trash", ".stashpad", "_authors", "archive", SECURE_OLD_KEY_DIR, ...IO_DIRS]);
  // Round 15: a subfolder the folder's own attached files sit in (Obsidian's
  // "In subfolder under current folder") is theirs, not another folder.
  const attDirs = new Set<string>();
  for (const p of [...attPaths, ...companionPaths]) {
    if (!p.startsWith(`${f}/`)) continue;
    for (let d = p.slice(0, p.lastIndexOf("/")); d.length > f.length; d = d.slice(0, d.lastIndexOf("/"))) attDirs.add(d);
  }
  for (const d of tree.folders) {
    const top = rel(d).split("/")[0];
    if (!OWN_DIRS.has(top) && !attDirs.has(d)) block("Other folders are inside it. Move them out first.", top);
  }
  const sizeOf = async (p: string): Promise<number> => { try { return (await a.stat(p))?.size ?? 0; } catch { return 0; } };
  // 0.643.0: another device's split claim in force (src/split-claim.ts).
  const splitClaimInForce = !!(await otherDeviceSplitting(plugin, f));
  for (const p of tree.files) {
    const r = rel(p);
    const parts = r.split("/");
    const top = parts[0];
    const name = parts[parts.length - 1];
    const ext = extOf(p);
    // Blind review round 6: a file manager's own files (.DS_Store keeps file
    // names, which are titles here; Thumbs.db keeps thumbnails of pictures)
    // aren't left behind: removed after the switch with the bookkeeping.
    if (OS_JUNK.has(name)) { bookkeeping.push(p); continue; }
    if (sideFiles.has(p)) { historyFiles.push(p); continue; }
    if (parts.length === 1) {
      // The journal and its staged copy (a write cut short leaves the latter,
      // blind review round 5): runConvert decides about them.
      if (isKeystoreFile(p) || name === CONVERT_JOURNAL || name === `${CONVERT_JOURNAL}.tmp` || name === `${CONVERT_JOURNAL}.log`) continue;
      if (notePaths.has(p) || companionPaths.has(p) || attPaths.has(p)) continue;
      if (ext === STASHENC_EXT) {
        // Blind review round 4: a locked single file or folder (its sidecar
        // says kind "rawfolder") isn't a group of notes: the run couldn't read it.
        const meta = await readDeletedMeta(app, p);
        if (meta?.kind && meta.kind !== "deleted") { block("A locked file in it is a locked single file or folder, not a group of notes. Unlock it or move it out first.", r); continue; }
        locked.push(p);
        continue;
      }
      if (ext === STASHMETA_EXT || isStashpadSidecar(p)) { bookkeeping.push(p); continue; }
      if (ext === SPLIT_TMP_EXT) { block("A split into separate files was cut short here. Finish it first (Split into separate files; “Clean up leftovers…” shows if it can simply go or can't be finished from here).") ; continue; }
      if (ext === SECURE_NOTE_EXT || isSecureNoteStagingFile(p)) { leftovers.push(p); continue; }
      block("Some files in it aren't notes or attached files. Move them out first.", r);
      continue;
    }
    if (top === SECURE_FILES_DIR) {
      if (ext === SECURE_FILE_EXT || isSecureFileStagingFile(p)) { leftovers.push(p); continue; }
      if (attPaths.has(p) || companionPaths.has(p)) continue;
      block("Some attached files aren't embedded in any of its notes (a plain link, or a link to a page or part of a file, doesn't count). Embed them in a note, or move them out of the folder, first.", r);
      continue;
    }
    if (top === SECURE_TRASH_DIR) {
      if (ext === SECURE_NOTE_EXT || ext === SECURE_FILE_EXT || isSecureNoteStagingFile(p) || isSecureFileStagingFile(p)) { leftovers.push(p); continue; }
      block("Some files in it aren't notes or attached files. Move them out first.", r);
      continue;
    }
    // A split group's parts: they go with their locked note (checked below
    // against the groups found, blind review round 3).
    if (top === LOCKED_PARTS_DIR) { partFiles.push(p); continue; }
    if (top === OLD_BUNDLES_DIR) {
      if (ext === SPLIT_TMP_EXT) block("A split into separate files was cut short here. Finish it first (Split into separate files; “Clean up leftovers…” shows if it can simply go or can't be finished from here).");
      else if (ext === CLAIM_EXT) {
        // 0.643.0: a device's "splitting this folder" claim. Another device's,
        // still in force: wait for its split. Otherwise (this device's left
        // by a crash, or gone stale) it's bookkeeping, removed after the switch.
        if (splitClaimInForce) { block("Another device is splitting this folder into separate files right now. Wait for it to finish there first."); continue; }
        bookkeeping.push(p);
        continue;
      }
      else if (ext === "stasholdmeta") bookkeeping.push(p);  // an older build's plain sidecar copy: removed
      else if (ext === "stashold") {
        // Blind review round 9: a parked split group waiting to be put back
        // (a sync app's conflict copy too, whatever its name) is told apart
        // by its bytes, not its name: parked with the old copy, it could be
        // removed with it although it holds notes no other copy has. The
        // split's own old copies are one-file bundles and are kept, sealed.
        let parkedGroup = false;
        try { parkedGroup = isGroupIndex(new Uint8Array(await a.readBinary(p))); } catch { block("A locked file couldn't be read.", r); continue; }
        if (parkedGroup || /-unread/i.test(name)) block("Some locked notes couldn't be read when they were unlocked and are waiting to be put back. Put them back and unlock them first (Put back unread notes).");
      }
      else if (ext === "stashpart") { /* the split's old copies' parts: kept, still sealed */ }
      else { block("Its “_old-bundles” folder holds files that aren't kept locked notes. Move them out first.", r); continue; }
      if (ext === "stashold" || ext === "stashpart") oldBundleFiles.push(p);
      continue;
    }
    if (top === "trash") {
      if (parts.includes(LOCKED_PARTS_DIR)) { partFiles.push(p); continue; }
      // Sidecars: plain titles of deleted groups. Removed after the switch
      // (a sealed group's goes when it's parked, a plain one's with it).
      if (ext === STASHMETA_EXT) { bookkeeping.push(p); continue; }
      if (ext === SPLIT_TMP_EXT) { block("A split into separate files was cut short here. Finish it first (Split into separate files; “Clean up leftovers…” shows if it can simply go or can't be finished from here)."); continue; }
      if (ext === STASHENC_EXT || ext === STASHPACK_EXT) {
        const meta = await readDeletedMeta(app, p);
        if (meta && meta.kind !== "deleted") { block("Its trash holds a deleted folder or Obsidian trash, not deleted notes. Restore or delete it first (Deleted notes).", r); continue; }
        if (ext === STASHENC_EXT && meta?.keyId && meta.keyId !== info.keyId) { block("Its trash holds deleted notes locked with another key. Restore or delete them first (Deleted notes).", r); continue; }
        if (ext === STASHENC_EXT) { trashSealed.push(p); largestBytes = Math.max(largestBytes, await sizeOf(p)); }
        else trashPlain.push(p);
        continue;
      }
      block("Its trash holds files that aren't deleted notes. Move them out first.", r);
      continue;
    }
    if (top === "archive") { block("It has archived notes, and secure folders don't have an archive yet. Move them back first, or to another folder."); continue; }
    // The note history (past versions of the notes, `.stashpad/history/`) is
    // sealed into the old copy, not dropped (blind review round 4); the rest
    // of `.stashpad` (logs) is bookkeeping.
    if (top === ".stashpad") { if (parts[1] === "history") historyFiles.push(p); else bookkeeping.push(p); continue; }
    // Blind review round 5: only an UNTOUCHED author page is Stashpad's own to
    // remove (the same test as the leftover clean-up); one with the person's
    // own text in it is theirs.
    if (top === "_authors") {
      if (ext === "md" && await plugin.isUntouchedAuthorPageAt(p)) bookkeeping.push(p);
      else block("A page in its “_authors” folder has text of its own (or isn't an author page). Move it out first.", r);
      continue;
    }
    if (IO_DIRS.has(top)) { block("Stashpad's import or export folders in it still hold files. Move them out first.", r); continue; }
    // A lockable folder has no `_old-key` of its own (secure folders keep old
    // copies there): files in one aren't Stashpad's.
    if (top === SECURE_OLD_KEY_DIR) { block("A folder named “_old-key” in it holds files. Move them out first.", r); continue; }
    if (companionPaths.has(p) || attPaths.has(p)) continue;  // an attachment kept in a subfolder of its own
    // Round 21: a file no note embeds, in a folder of the notes' attached files.
    if (attDirs.has(p.slice(0, p.lastIndexOf("/")))) { block("Some attached files aren't embedded in any of its notes (a plain link, or a link to a page or part of a file, doesn't count). Embed them in a note, or move them out of the folder, first.", r); continue; }
    block("Other folders are inside it. Move them out first.", parts.slice(0, -1).join("/"));
  }
  // Locked groups: which kind, and how big (the biggest is opened whole).
  const groupDirs = new Set<string>();
  for (const p of [...locked, ...trashSealed]) {
    let head: Uint8Array | null = null;
    try { head = new Uint8Array(await a.readBinary(p)); } catch { block("A locked file couldn't be read.", rel(p)); continue; }
    if (isGroupIndex(head)) {
      if (locked.includes(p)) lockedSplit++;
      let total = 0;
      const dir = await groupDirOf(a, p);
      if (dir) { groupDirs.add(dir); for (const part of (await listAll(a, dir)).files) total += await sizeOf(part); }
      largestBytes = Math.max(largestBytes, total);
    } else if (isEncryptedStash(head)) largestBytes = Math.max(largestBytes, head.length);
    else block(locked.includes(p) ? "A locked file isn't a locked group of notes. Unlock it or move it out first." : "Its trash holds files that aren't deleted notes. Move them out first.", rel(p));
  }
  // Blind review round 3: every part must belong to one of those groups. A
  // part without its locked note (its index still syncing, or left by a lock
  // cut short) would otherwise be moved aside unread, and removed with the
  // old copy later.
  for (const p of partFiles) {
    const dir = p.slice(0, p.lastIndexOf("/"));
    if (!groupDirs.has(dir) || extOf(p) !== "stashpart") block("Some files of locked notes are here without their locked note (still syncing, or left by a lock that was cut short). Wait for them to sync, or remove them if a lock was cut short, first.", rel(dir));
  }
  // Sealed files with no journal here at all: not this device's leftovers (the
  // run checks the journal itself, with the key, before removing any).
  if (leftovers.length && !(await hasConvertJournal(plugin, f))) {
    block("It already holds encrypted notes this device didn't write. It may have been converted on another device whose change hasn't reached this one yet: wait for it to sync.");
  }
  let freeBytes: number | null = null;
  if (Platform.isDesktopApp) {
    try {
      const os = (window as unknown as { require?: (m: string) => { freemem?: () => number } }).require?.("os");
      freeBytes = typeof os?.freemem === "function" ? os.freemem() : null;
    } catch { freeBytes = null; }
  }
  return {
    analysis: {
      notes: nodes.length, locked: locked.length, lockedSplit, trashSealed: trashSealed.length, trashPlain: trashPlain.length,
      files: attPaths.size, totalBytes, largestBytes, freeBytes, homeText: homeText !== null, linksIn, templatesIn, documentsOutside: documentsOutside.size, leftovers: leftovers.length, history: historyFiles.length,
      blockers, blockerNames: [...names].sort(),
    },
    keyId: info.keyId, nodes, home, homeText, locked: locked.sort(), trashSealed: trashSealed.sort(), trashPlain: trashPlain.sort(),
    leftovers, bookkeeping, historyFiles, oldBundleFiles,
  };
}

// ------------------------------------------------------------ the journal ----
// Blind review round 1. A hidden file in the folder, sealed with the folder
// key (STASHENC envelope: nothing in it is readable without the key), saying
// which DEVICE is converting the folder and, from just before the switch, the
// clean-up still to do. It answers two questions nothing else can:
//  - Are the sealed files already in a (still lockable) folder this run's
//    own leftovers? Only when this device's journal is there. Without it they
//    may be another device's finished conversion whose switch (settings, Home
//    mark) hasn't arrived yet, and removing them would delete that folder's
//    notes everywhere once synced.
//  - Was the run cut short AFTER the switch? Then "Finish converting" in
//    Settings does the clean-up from the plan (same guards as the run).

export { CONVERT_JOURNAL };
const journalPath = (f: string): string => `${f}/${CONVERT_JOURNAL}`;

/** Blind review round 2: paths in the journal are relative to the folder
 *  ("@/…") when they're inside it, so a folder renamed after a run cut short
 *  still finishes on the right files (and a new folder that reuses the old
 *  name is never touched); a path outside it stays a vault path. */
/** An error's kind for the console, never its text (a file-system error names
 *  the path, and a plain note's file name is its title). Blind review round 9. */
function errKind(e: unknown): string {
  const x = e as { name?: unknown; code?: unknown } | null;
  return [x?.name, x?.code].filter((v) => typeof v === "string" && v).join(" ") || "error";
}

// Blind review round 41: a marker no vault path can hold (a top-level folder
// named "@" made "@/x" ambiguous). JSON writes it as \u0000, so the sealed
// journal and its log stay plain text inside.
const REL = "\u0000/";
const relOf = (f: string, p: string): string => (p.startsWith(`${f}/`) ? REL + p.slice(f.length + 1) : p);
const absOf = (f: string, r: string): string => (r.startsWith(REL) ? `${f}/${r.slice(REL.length)}` : r);
async function hashBytes(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}
async function hashOf(a: Adapter, p: string): Promise<string | null> {
  try { return await hashBytes(new Uint8Array(await a.readBinary(p))); } catch { return null; }
}

/** 0.669.3: is the locked file at `p` still the one converted? By its time and
 *  size (`stat`), and when those differ by its bytes: sync tools rewrite times.
 *  Without a `hash` (couldn't be read, or an older record) the times decide. */
export async function sameLockedFile(a: Adapter, p: string, stat: string, hash?: string | null): Promise<boolean> {
  if (await statOf(a, p) === stat) return true;
  return !!hash && await hashOf(a, p) === hash;
}

/** What's left to do after the switch (sealed in the journal; paths as relOf). */
interface CleanupPlan {
  /** Blind review round 36: the folder's path when it was converted (a
   *  Finish converting after a rename clears records under that name too). */
  folder?: string;
  notes: string[];
  mtimes: [string, number][];
  noteCompanions: string[];
  attachmentCompanions: [string, string][];
  bundled: string[];
  /** Plain trash bundles, their size + mtime when they were converted, and
   *  (0.669.3) a hash of their bytes. */
  trashPlain: [string, string, (string | null)?][];
  sealed: string[];
  /** Round 10: each sealed file's size and time when it was converted (relOf
   *  path → statOf, and since 0.669.3 a hash): one changed since isn't moved aside with the old copy. */
  sealedStat?: [string, string, (string | null)?][];
  /** Round 16: the split's kept old copies in `_old-bundles` the look saw. */
  oldBundles?: string[];
  bookkeeping: string[];
  /** Stashpad's note history files (past versions): sealed into the old
   *  copy, then removed (blind review round 4). */
  history: string[];
  home: string | null;
  homeText: string | null;
  counts: { notes: number; trashed: number; files: number; history?: boolean };
  /** The converted notes' titles and old file names (sealed here): notices
   *  that name one but carry no folder are dropped from the history too. */
  titles?: string[];
  /** The keychain name this device saved the password under before the
   *  switch, for "Finish converting" (blind review round 4). */
  kcBefore?: string | null;
}
/** `written` (blind review round 2): every sealed file this run wrote, with
 *  a SHA-256 of its bytes (null: planned, not written yet). Only a file
 *  whose bytes still match is ever taken away again: another device's note
 *  of the same id (ids carry over, so paths can be the same) is never
 *  removed. */
interface ConvertJournal { v: 1; device: string; phase: "writing" | "cleanup"; at: string; written?: [string, string | null][]; plan?: CleanupPlan }

/** Round 14: this run's own sealed files are taken away into the trash
 *  (Obsidian's "Deleted files" setting: the system trash, the vault's
 *  `.trash`, or for good when that's what the person chose), never deleted
 *  outright. When two devices convert a folder at once and a sync keeps the
 *  last write at a shared path (ids carry over), a file this run wrote may
 *  have become the only copy of a note: then it's still in the trash,
 *  sealed. (Round 13 kept them in the folder instead, which a rename during
 *  the run also set off, leaving the folder stuck.) 0.644.0: the helper moved
 *  to src/trash.ts (`trashPath`), shared with Clean up leftovers. */
const trashOwn = trashPath;

/** Blind review round 4: the journal is rewritten once per group, so it is
 *  written like a key file: the new copy staged and read back in
 *  `.stashconvert.tmp`, then put in place; a cut-short write leaves the
 *  previous journal or the staged copy, never a half-written one (the reader
 *  falls back to the staged copy). */
const journalTmp = (f: string): string => `${journalPath(f)}.tmp`;
/** Round 12: the list of files the run wrote, kept apart from the journal as
 *  an append-only log of sealed lines, `[relOf path, hash | null]` or
 *  `[relOf path, "-"]` (gone from the list). Rewriting the whole list into the
 *  journal for every group cost a big folder the square of its size. */
const journalLog = (f: string): string => `${journalPath(f)}.log`;
function toB64(u: Uint8Array): string {
  let t = "";
  for (let i = 0; i < u.length; i += 0x8000) t += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(t);
}
function fromB64(t: string): Uint8Array {
  const raw = atob(t);
  const u = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) u[i] = raw.charCodeAt(i);
  return u;
}
type WrittenLine = [string, string | null | "-"];
async function appendWritten(a: Adapter, f: string, dek: Uint8Array, lines: readonly WrittenLine[]): Promise<void> {
  if (!lines.length) return;
  let text = "";
  for (const l of lines) text += `${toB64(await encryptWithKey(new TextEncoder().encode(JSON.stringify(l)), dek))}\n`;
  const p = journalLog(f);
  // A fresh line first: an append cut short earlier can't run into this one.
  if (await a.exists(p)) await a.append(p, `\n${text}`); else await a.write(p, text);
}
/** `written` with the log's lines applied in order (later lines win). A line
 *  that won't open (a write cut short) is skipped: it was appended before
 *  its file was put in place, so that file was never written. */
async function withLog(a: Adapter, f: string, dek: Uint8Array, written: readonly [string, string | null][] | undefined): Promise<[string, string | null][]> {
  const m = new Map<string, string | null>(written ?? []);
  let text = "";
  try { if (await a.exists(journalLog(f))) text = await a.read(journalLog(f)); } catch { /* none readable: the journal's own list */ }
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const l = JSON.parse(new TextDecoder().decode(await decryptWithKey(fromB64(line.trim()), dek))) as unknown;
      if (!Array.isArray(l) || typeof l[0] !== "string") continue;
      if (l[1] === "-") m.delete(l[0]);
      else if (l[1] === null || typeof l[1] === "string") m.set(l[0], l[1]);
    } catch { /* torn or foreign: skipped */ }
  }
  return [...m];
}
async function writeJournal(a: Adapter, f: string, dek: Uint8Array, j: ConvertJournal): Promise<void> {
  const bytes = await encryptWithKey(new TextEncoder().encode(JSON.stringify(j)), dek);
  const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const same = async (p: string): Promise<boolean> => {
    try { const back = new Uint8Array(await a.readBinary(p)); return back.length === bytes.length && back.every((b, i) => b === bytes[i]); } catch { return false; }
  };
  const p = journalPath(f), tmp = journalTmp(f);
  await a.writeBinary(tmp, buf);
  if (!(await same(tmp))) throw new ConvertRefusal("Stashpad couldn't save its notes on the conversion. Nothing was changed.");
  let placed = false;
  try { if (await a.exists(p)) await a.remove(p); await a.rename(tmp, p); placed = true; } catch { /* below */ }
  if (!placed) { await a.writeBinary(p, buf); }
  if (!(await same(p))) throw new ConvertRefusal("Stashpad couldn't save its notes on the conversion. Nothing was changed.");
  await removeQuiet(a, tmp);
}
/** The journal, null when there is none, "other" when it opens but names
 *  another device, "damaged" when it's there but opens with this key in
 *  neither copy (written with another key, or damaged). */
async function readJournal(a: Adapter, f: string, deks: Uint8Array | readonly Uint8Array[]): Promise<ConvertJournal | null | "damaged"> {
  // Blind review round 9: a secure folder's key may have been replaced since
  // (on another device, which doesn't see this hidden file): its earlier
  // keys open the journal too.
  const keys = deks instanceof Uint8Array ? [deks] : deks;
  const one = async (p: string): Promise<{ j: ConvertJournal; dek: Uint8Array } | null | "damaged"> => {
    if (!(await a.exists(p))) return null;
    let bytes: Uint8Array;
    try { bytes = new Uint8Array(await a.readBinary(p)); } catch { return "damaged"; }
    for (const dek of keys) {
      try {
        const j = JSON.parse(new TextDecoder().decode(await decryptWithKey(bytes, dek))) as ConvertJournal;
        if (j?.v !== 1 || typeof j.device !== "string" || (j.phase !== "writing" && j.phase !== "cleanup")) return "damaged";
        return { j, dek };
      } catch { /* the next key */ }
    }
    return "damaged";
  };
  let main = await one(journalPath(f));
  if (!main || main === "damaged") {
    const staged = await one(journalTmp(f));
    if (staged && staged !== "damaged") main = staged;
    else main = main ?? staged;
  }
  if (!main || main === "damaged") return main;
  // Round 12: the files the run wrote, from the log beside it.
  main.j.written = await withLog(a, f, main.dek, main.j.written);
  return main.j;
}
/** Is there a journal in `folder` (no key needed: for the Settings row). */
export async function hasConvertJournal(plugin: StashpadPlugin, folder: string): Promise<boolean> {
  const f = clean(folder);
  try { return await plugin.app.vault.adapter.exists(journalPath(f)) || await plugin.app.vault.adapter.exists(journalTmp(f)); } catch { return false; }
}
/** Remove the journal (both copies) and its log (first: a log left alone is
 *  only ever read with a journal). */
async function dropJournal(a: Adapter, f: string): Promise<boolean> {
  const ok0 = await removeQuiet(a, journalLog(f));
  const ok1 = await removeQuiet(a, journalPath(f));
  const ok2 = await removeQuiet(a, journalTmp(f));
  return ok0 && ok1 && ok2;
}

export interface ConvertProgress { done: number; total: number; }
/** A reason written here, for the person: no titles, no paths. Only these
 *  are shown (the notification log is persisted); anything else thrown on
 *  the way (an Obsidian or file-system error can carry a note's path) is
 *  shown as "something unexpected" and goes to the console only. */
export class ConvertRefusal extends Error {}
/** Thrown when the folder changed while it was being converted (nothing switched). */
export class ConvertChangedError extends ConvertRefusal {}
/** Round 22: a reason that already says what the take-back left (so it
 *  isn't taken back, or said, twice). */
class ConvertLeftRefusal extends ConvertRefusal {}

/** One run of the conversion, for the key `key`. Writes the sealed copies,
 *  checks, switches, cleans up. Throws before the switch with everything it
 *  wrote taken away again; returns null when stopped before the switch. */
async function convertWithKey(
  plugin: StashpadPlugin, f: string, key: SecureKey, scan: ConvertScan,
  opts: { onProgress?: (p: ConvertProgress) => void; shouldStop?: () => boolean },
): Promise<ConvertReport | null> {
  const app = plugin.app;
  const a = app.vault.adapter;
  const notes = new SecureNoteStore(app);
  const files = new SecureFileStore(app);
  const now = new Date().toISOString();
  const device = plugin.deviceId();
  /** Every sealed file this run wrote (relOf path → SHA-256), or planned (null). */
  const written = new Map<string, string | null>();
  /** The converted notes' titles and old file names (for the notification history sweep). */
  const titles = new Set<string>();
  const live: IdSpace = newIdSpace();
  const trash: IdSpace = newIdSpace();
  // Blind review round 9: the order the plain list shows (saved order, sort
  // modes, locked notes' places), kept as positions.
  // 0.648.0 (blind review C2-2): the two sidecars read strictly. One that's
  // there but won't read stops the run (below, where a stop takes back what
  // was written): converted in created-time order instead and removed after
  // the switch, the person's order would be lost for good. Their text is
  // kept for the change check right before the switch.
  const orderPath = `${f}/${STASHPAD_SIDECAR_FILES[0]}`, sortPath = `${f}/${STASHPAD_SIDECAR_FILES[1]}`;
  const sidecarText = new Map<string, string | null | false>();
  for (const p of [orderPath, sortPath]) sidecarText.set(p, await sidecarTextOf(a, p));
  const orderText = sidecarText.get(orderPath) ?? null, sortText = sidecarText.get(sortPath) ?? null;
  const orderMap = typeof orderText === "string" ? parseOrderSidecar(orderText) : orderText === null ? {} : null;
  const sortsRead = typeof sortText === "string" ? parseSortSidecar(sortText, SORT_MODES_ORDER) : sortText === null ? {} : null;
  const sidecarsUnreadable = orderMap === null || sortsRead === null;
  const sorts: Record<string, string> = sortsRead ?? {};
  const own = (m: object, k: string): boolean => Object.prototype.hasOwnProperty.call(m, k);
  const modeOf = (parent: string): string => (own(sorts, parent) ? sorts[parent] : "manual");
  const keyOf = (p: unknown): string => { const r = readId(p); return r && r !== "null" ? r : ROOT_ID; };
  const asText = (v: unknown): string => (v instanceof Date ? v.toISOString() : typeof v === "string" || typeof v === "number" ? String(v) : "");
  const plainKids = new Map<string, SiblingKeys[]>();
  const plainIds = new Set(scan.nodes.map((n) => n.id));
  for (const n of scan.nodes) {
    // Round 10: a note naming itself, or a parent that isn't here, hangs off
    // the top (in both lists): it's one of the top's notes.
    const pk = keyOf(n.parent);
    const parent = pk !== ROOT_ID && (pk === n.id || !plainIds.has(pk)) ? ROOT_ID : pk;
    const fm = app.metadataCache.getFileCache(n.file)?.frontmatter;
    let title = "";
    if (/^title-/.test(modeOf(parent))) {
      // Round 19: the title the plain list sorts by (its first heading, else
      // its first line, Markdown stripped).
      try { title = plainListTitle(splitFrontmatter(await app.vault.cachedRead(n.file)).body); } catch { /* sorts as untitled */ }
    }
    const list = plainKids.get(parent) ?? [];
    list.push({ id: n.id, created: asText(fm?.created ?? n.created), modified: asText(fm?.modified), title });
    plainKids.set(parent, list);
  }
  const lockedRoots: LockedRootPlace[] = [];
  /** Round 22: each locked file's registered parent (old id), for converting
   *  a parent's group before a group locked under one of its notes. */
  const blobParent = new Map<string, string>();
  try {
    const seenRoot = new Set<string>();
    for (const [parentId, items] of plugin.lockedSubtreesIndex(f)) {
      for (const it of items) {
        if (it.blob && !blobParent.has(it.blob)) blobParent.set(it.blob, keyOf(it.parentId ?? parentId));
        if (!it.rootId || seenRoot.has(it.rootId)) continue;
        // Listed at the top too when registered under a note: the note wins.
        const parent = keyOf(it.parentId ?? parentId);
        seenRoot.add(it.rootId);
        const t = it.created ? Date.parse(it.created) : NaN;
        lockedRoots.push({ rootId: it.rootId, parent, prevSibling: it.prevSibling ?? null, lockedAt: Number.isFinite(t) ? t : Number.POSITIVE_INFINITY });
      }
    }
  } catch { /* no places known: locked notes sort after the others */ }
  const siblings = new SiblingPlanner({
    order: (parent) => (orderMap && own(orderMap, parent) ? orderMap[parent].slice() : []),
    mode: modeOf,
    plainKids: (parent) => plainKids.get(parent) ?? [],
    lockedRoots,
  });
  let noteCount = 0, trashCount = 0, fileCount = 0, history = scan.historyFiles.length > 0;

  /** Round 12: what of `written` the log already has. */
  const logged = new Map<string, string | null>();
  /** Append to the log every change to `written` since the last flush. */
  const flushWritten = async (): Promise<void> => {
    const out: WrittenLine[] = [];
    for (const r of dirty) {
      if (written.has(r)) { const h = written.get(r) ?? null; if (!logged.has(r) || logged.get(r) !== h) out.push([r, h]); }
      else if (logged.has(r)) out.push([r, "-"]);
    }
    try { await appendWritten(a, f, key.dek, out); }
    catch { throw new ConvertRefusal("Stashpad couldn't save its notes on the conversion. Nothing was changed."); }
    for (const [r, h] of out) { if (h === "-") logged.delete(r); else logged.set(r, h); }
    dirty.clear();
  };
  /** Folders the run may create that weren't there before it. */
  const madeDirs: string[] = [];
  for (const d of [`${f}/${SECURE_TRASH_DIR}`, `${f}/${SECURE_FILES_DIR}`]) if (!(await a.exists(d))) madeDirs.push(d);
  /** Round 13: the entries changed since the log was last written, so a flush
   *  costs what changed, not the whole list (that was quadratic too). */
  const dirty = new Set<string>();
  const setWritten = (r: string, h: string | null): void => { written.set(r, h); dirty.add(r); };
  const dropWritten = (r: string): void => { written.delete(r); dirty.add(r); };
  const planPath = (p: string): void => { const r = relOf(f, p); if (!written.has(r)) setWritten(r, null); };
  const record = async (p: string): Promise<void> => {
    const h = await hashOf(a, p);
    if (!h) throw new Error("a sealed file couldn't be read back");
    setWritten(relOf(f, p), h);
  };
  /** Blind review round 9 / 12: a note's id usually carries over, so another
   *  device converting the same folder writes the same path. Each note is
   *  sealed first and its hash logged BEFORE it's in place (a group's at
   *  once), so a note the journal lists without one is never this run's.
   *  (Attached files have random ids.) */
  /** A sealed file is about to be written at `p`: nothing may be there (this
   *  run removed its own leftovers and never writes a path twice). Something
   *  there now came from elsewhere: another device converting too. */
  const mustBeFree = async (p: string): Promise<void> => {
    // Round 26: renamed or moved meanwhile: nothing more is written (a write
    // under the old path would make that folder again).
    if (movedDuringRun.has(f)) throw new ConvertRefusal(MOVED_DURING_RUN);
    if (await a.exists(p)) throw new ConvertChangedError("An encrypted note appeared in the folder while it was being converted (another device converting it too?), so it wasn't switched. Nothing was changed.");
  };

  /** Seal one file under the id planned for it; in the trash it moves
   *  beside the deleted notes. */
  /** What a sealed file says about itself (the same before and after it's written). */
  const fileInfoOf = (name: string, data: Uint8Array, fid: string): SecureFileInfo => {
    if (data.length > SECURE_FILE_MAX_BYTES) throw new ConvertRefusal("An attached file is bigger than 100 MB, the limit for a secure folder.");
    return { v: 1, id: fid, name: cleanSecureFileName(name), type: cleanSecureFileType(secureTypeForName(name)), size: data.length, created: now };
  };
  const sealFile = async (name: string, data: Uint8Array, dest: "live" | "trash", fid: string): Promise<SecureFileRef> => {
    const info = fileInfoOf(name, data, fid);
    await mustBeFree(secureFilePath(f, fid));
    const { path } = await files.write(f, key, info, data);
    await record(path);
    if (dest === "live") { fileCount++; return { id: info.id, name: info.name, type: info.type, size: info.size }; }
    const to = secureFileTrashPath(f, info.id, SECURE_TRASH_DIR);
    await mustBeFree(to);
    await files.move(path, to);
    await record(to);
    // Its first place is empty now: the list keeps only where it is, so the
    // check before the switch can ask every listed file to be there.
    dropWritten(relOf(f, path));
    return { id: info.id, name: info.name, type: info.type, size: info.size };
  };

  /** Write every note of one `.stash` entry map. `kind`: "plain" for the
   *  folder's own plain notes (bundled here), "sealed" for a locked or
   *  deleted group. */
  const convertEntries = async (entries: Record<string, Uint8Array>, dest: "live" | "trash", kind: "plain" | "sealed", rawFmByEntry?: ReadonlyMap<string, string>): Promise<void> => {
    let bundle: ReturnType<typeof parseBundle>;
    try { bundle = parseBundle(entries, (t) => splitFrontmatter(t)); }
    catch { throw new ConvertRefusal("A locked file in it isn't a locked group of notes (a locked single file or folder?). Unlock it or move it out first. Nothing was changed."); }
    if (!bundle.notes.length) return;
    if (bundle.history) history = true;
    // Round 31: a plain note's frontmatter comments, from its file as read
    // (the bundle's copy was rewritten without them). Blind review round 55:
    // for a plain note its own file always decides: the bundle's rewritten
    // block can look commented (a quoted value like "issue #42") and would
    // otherwise win with the comments already gone; and matched by bundle
    // entry, not id (two notes can share an id).
    if (kind === "plain") for (const n of bundle.notes) {
      const own = rawFmByEntry?.get(n.entry);
      if (own) n.rawFm = own; else delete n.rawFm;
    }
    const space = dest === "live" ? live : trash;
    const local = new Map<string, string>();
    const ids = new Map<(typeof bundle.notes)[number], string>();
    for (const n of bundle.notes) {
      const old = readId(n.fm.id);
      // Blind review round 1: a deleted note never takes an id a live note
      // has (its restore would be skipped as "taken").
      const id = secureIdFor(old, space, () => newId(8), dest === "trash" ? live.taken : undefined);
      ids.set(n, id);
      if (old && !local.has(old)) local.set(old, id);
      if (old && !space.remap.has(old)) space.remap.set(old, id);
    }
    // Attachments no note uses ride on the bundle's first top note.
    const top = bundle.notes.find((n) => { const o = readId(n.fm.id); return !!o && bundle.rootIds.includes(o); }) ?? bundle.notes[0];
    const destFolder = dest === "live" ? f : `${f}/${SECURE_TRASH_DIR}`;
    if (dest === "trash") await ensureDir(app, destFolder);
    // Plan the whole group first (note ids, file ids), so its paths are in
    // the journal before any of them is written: a run cut short mid-group
    // still knows these files are its own.
    const jobs: { n: (typeof bundle.notes)[number]; parent: string; position?: number; files: { name: string; data: Uint8Array; fid: string }[] }[] = [];
    for (const n of parentsFirst(bundle.notes)) {
      const old = readId(n.fm.id);
      const parentOld = readId(n.fm.parent);
      const mapped = parentFor(n.fm.parent, dest === "live" ? [local, live.remap] : [local, trash.remap, live.remap]);
      // Round 8: a note naming itself as its parent (or mapped onto itself)
      // hangs off the top, as the plain tree shows it; a sealed header refuses it.
      const parent = mapped === ids.get(n) ? ROOT_ID : mapped;
      // Round 10: among the siblings it will really have: a note whose parent
      // won't be in the folder (or is itself) hangs off the top.
      const planParent = parent === ROOT_ID || !parentOld || ![local, live.remap].some((m) => m.has(parentOld)) ? ROOT_ID : parentOld;
      const position = dest === "live"
        ? siblings.positionFor(planParent, { id: old ?? "", created: asText(n.fm.created), modified: asText(n.fm.modified), title: plainListTitle(n.body) })
        : undefined;
      const attNames = (n === top ? [...n.attachments, ...bundle.unused.filter((u) => !n.attachments.includes(u))] : n.attachments)
        // An embedded note (![[Other note]]) rides along as an "attachment".
        // From the folder's plain notes it's one of them (the look refuses any
        // other), converted as a note in its own right. In a locked or deleted
        // group it may be the ONLY copy (Lock removes an embedded note no other
        // note links): kept as a file unless that note is in the group itself.
        // (Blind review round 2.)
        // Round 7: "that note" by where it came from, not only its name.
        .filter((name) => !/\.md$/i.test(name) || (kind === "sealed" && !embedIsOwnNote(bundle, entries, name)));
      const fs: { name: string; data: Uint8Array; fid: string }[] = [];
      for (const name of attNames) {
        const data = entries[`attachments/${name}`];
        if (!data) continue;
        fs.push({ name, data, fid: newSecureFileId() });
        for (const i of bundle.attachmentCompanions.get(name) ?? []) {
          const c = entries[`companions/${i}`];
          if (c) fs.push({ name: bundle.companionNames.get(i) ?? `history-${i}`, data: c, fid: newSecureFileId() });
        }
      }
      for (const i of n.companions) {
        const c = entries[`companions/${i}`];
        if (c) fs.push({ name: bundle.companionNames.get(i) ?? `history-${i}`, data: c, fid: newSecureFileId() });
      }
      jobs.push({ n, parent, position, files: fs });
    }
    // Round 12: every note of the group sealed first (its attached files'
    // details are known before they're written), all their hashes logged in
    // one append, then each file and note put in place with exactly those
    // bytes (the store still proves they open back to the note).
    const cantSeal = "A note couldn't be sealed (it may be too big for a secure note, or its details don't fit one). Nothing was changed; the developer console has the details.";
    const sealed: { j: (typeof jobs)[number]; header: ReturnType<typeof secureHeaderFor>; bytes: Uint8Array; path: string }[] = [];
    for (const j of jobs) {
      const id = ids.get(j.n)!;
      const refs: SecureFileRef[] = j.files.map((x) => { const i = fileInfoOf(x.name, x.data, x.fid); return { id: i.id, name: i.name, type: i.type, size: i.size }; });
      const header = secureHeaderFor({ fm: j.n.fm, body: j.n.body, id, parent: j.parent, position: j.position, files: refs, now, ...(j.n.rawFm ? { rawFm: j.n.rawFm } : {}) });
      titles.add(header.title);
      titles.add(j.n.entry.slice(j.n.entry.lastIndexOf("/") + 1).replace(/\.md$/i, ""));
      let bytes: Uint8Array;
      try { bytes = await encodeSecureNote({ header, body: j.n.body }, key); }
      catch (e) { console.warn("[Stashpad] convert: a note couldn't be sealed", errKind(e)); throw new ConvertRefusal(cantSeal); }
      const path = notes.notePath(destFolder, id);
      planPath(path);
      setWritten(relOf(f, path), await hashBytes(bytes));
      for (const x of j.files) {
        planPath(secureFilePath(f, x.fid));
        if (dest === "trash") planPath(secureFileTrashPath(f, x.fid, SECURE_TRASH_DIR));
      }
      sealed.push({ j, header, bytes, path });
    }
    await flushWritten();
    for (const x of sealed) {
      for (const fl of x.j.files) await sealFile(fl.name, fl.data, dest, fl.fid);
      await mustBeFree(x.path);
      try { await notes.write(destFolder, key, { header: x.header, body: x.j.n.body }, { sealed: x.bytes }); }
      catch (e) { console.warn("[Stashpad] convert: a note couldn't be sealed", errKind(e)); throw new ConvertRefusal(cantSeal); }
      await record(x.path);
      if (dest === "live") noteCount++; else trashCount++;
    }
    await flushWritten();
  };

  /** Take every file this run wrote away again, but only while its bytes are
   *  still the ones written (anything else there now isn't this run's). The
   *  journal goes once nothing of ours is left; otherwise it stays (listing
   *  them), so this device's next run knows which files are its own. */
  /** Round 19: sealed files the last take-back had to leave (the folder stays
   *  on the secure hold until a run clears them): said, not "Nothing was changed". */
  let leftBehind = 0;
  /** Round 20: the folder became secure on another device meanwhile; this
   *  run's copies were kept in it. */
  let keptElsewhere = false;
  const takeBack = async (): Promise<void> => {
    // Round 13 / 14: the folder IS secure now (another device's switch, its
    // marker or Home mark here): these sealed notes are part of it. Nothing
    // is taken away; the journal stays.
    let elsewhere = !!plugin.settings.folderEncPrefs?.[f]?.secure || !!plugin.secureMarkerKeyId(f);
    if (!elsewhere && scan.home) {
      const hf = app.vault.getAbstractFileByPath(scan.home.path);
      if (hf instanceof TFile && homeMarkOf(app.metadataCache.getFileCache(hf)?.frontmatter) !== null) elsewhere = true;
    }
    if (elsewhere) {
      keptElsewhere = true;
      console.warn("[Stashpad] convert: stopped, and the folder was made secure elsewhere meanwhile; the encrypted files this run wrote are kept");
      try { await flushWritten(); } catch { /* the earlier list stays */ }
      return;
    }
    let left = 0;
    // Round 24: renamed or moved during the run: its files went with it.
    // Round 26: and a write after the rename may have made the old path
    // again (a files folder is created with its parents): both are looked at.
    const base = movedDuringRun.get(f) ?? f;
    const bases = base === f ? [f] : [base, f];
    for (const [r, h] of [...written].reverse()) {
      for (const b of bases) {
        const p = absOf(b, r);
        // Round 24: a hidden staging copy a write of this run left (its final
        // rename failed, e.g. the folder was renamed meanwhile): sealed, never
        // the only copy of anything.
        const slash = p.lastIndexOf("/");
        const stage = `${p.slice(0, slash + 1)}.${p.slice(slash + 1)}.tmp`;
        if (await a.exists(stage) && !(await trashOwn(app, stage))) left++;
        if (!(await a.exists(p))) continue;
        // Blind review round 3: a planned file that IS there but has no hash
        // (written, then reading it back failed) may be this run's: never
        // removed blind, but the journal stays listing it, so the folder isn't
        // left with a sealed file no journal claims (stuck on the hold).
        if (!h) { left++; continue; }
        const now = await hashOf(a, p);
        // Round 8: a file of this run's that can't be read right now (busy, a
        // share hiccup) may still be this run's: it stays, and so does the
        // journal listing it. Only different bytes mean it isn't ours any more.
        if (now === null) { left++; continue; }
        if (now !== h) continue;
        if (!(await trashOwn(app, p))) left++;
      }
    }
    leftBehind = left;
    if (!left) {
      for (const b of bases) await dropJournal(a, b);
      // Folders this run made, if nothing is in them (round 3 minor).
      for (const b of bases) for (const d of madeDirs) await removeEmptyTree(a, b + d.slice(f.length));
      // Round 26: the old path made again by a write after the rename, if
      // nothing is in it (to the trash).
      if (base !== f) await removeEmptyTree(a, f);
    } else { try { await flushWritten(); } catch { /* the earlier list stays */ } }
  };
  /** Round 19: a reason, with what the take-back had to leave said instead of
   *  "Nothing was changed". */
  const withLeft = (msg: string): string => {
    if (keptElsewhere) return `${msg.replace(/\s*Nothing was changed[^.]*\.?/g, "").replace(/\s*run it again\.?/i, "").trim()} The folder was made a secure folder on another device meanwhile, so this run stopped there; the encrypted copies it made stay in it (a note may show twice: delete the extra copy).`;
    if (!leftBehind) return msg;
    const what = leftBehind === 1 ? "One encrypted copy" : `${leftBehind} encrypted copies`;
    return `${msg.replace(/\s*Nothing was changed[^.]*\.?/g, "").trim()} ${what} it made couldn't be taken away yet, so the folder stays on hold: run Convert again to clear ${leftBehind === 1 ? "it" : "them"}.`;
  };
  /** Take everything back on Stop: null (nothing changed), or a reason when
   *  the take-back had to leave something. */
  const stopNow = async (): Promise<null> => {
    await takeBack();
    if (leftBehind || keptElsewhere) throw new ConvertLeftRefusal(withLeft("Stopped before the switch."));
    return null;
  };
  /** Take everything back on a failure, then rethrow (with what was left said). */
  const failWith = async (e: unknown): Promise<never> => {
    if (e instanceof ConvertLeftRefusal) throw e;   // a Stop inside a try already took back and said so
    await takeBack();
    // Round 24: renamed or moved meanwhile: that's why it stopped (not "a
    // note couldn't be sealed").
    if (movedDuringRun.has(f)) e = new ConvertRefusal(MOVED_DURING_RUN);
    if (!leftBehind && !keptElsewhere) throw e;
    if (e instanceof ConvertRefusal) throw new ConvertLeftRefusal(withLeft(e.message));
    console.warn("[Stashpad] convert failed", errKind(e));
    throw new ConvertLeftRefusal(withLeft("Something unexpected went wrong (the developer console has the details)."));
  };

  /** Blind review round 39: a note or file too big for a secure folder inside
   *  a locked or deleted group (the look can't open those): said where. */
  const inGroup = (e: unknown, deleted: boolean): unknown => {
    if (!(e instanceof ConvertRefusal) || e instanceof ConvertChangedError || e instanceof ConvertLeftRefusal) return e;
    if (!/couldn't be sealed|bigger than/.test(e.message)) return e;
    const where = deleted ? "a group of deleted notes in its trash (restore it first)" : "a locked group (unlock it first)";
    return new ConvertRefusal(`${e.message.replace(/\s*Nothing was changed[\s\S]*$/, "")} It's in ${where}: make that note smaller or move the file to a normal folder, then convert again. Nothing was changed.`);
  };

  // Plain notes: one top-level subtree at a time, bundled like Lock does.
  const nodes = scan.nodes;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const isTop = (n: SubtreeNode): boolean => !n.parent || n.parent === ROOT_ID || !byId.has(n.parent) || n.parent === n.id;
  const covered = new Set<string>();
  const groups: { root: SubtreeNode; descendants: SubtreeNode[] }[] = [];
  // Round 13: the parent map built once (collectSubtree builds it per call,
  // which for a flat folder is the square of its size); the same walk.
  const childrenOf = new Map<StashpadId, SubtreeNode[]>();
  for (const n of nodes) {
    if (!n.parent) continue;
    const arr = childrenOf.get(n.parent) ?? [];
    arr.push(n);
    childrenOf.set(n.parent, arr);
  }
  const descendantsOf = (rootId: StashpadId): SubtreeNode[] => {
    const out: SubtreeNode[] = [];
    const seen = new Set<StashpadId>([rootId]);
    let frontier: StashpadId[] = [rootId];
    while (frontier.length) {
      const next: StashpadId[] = [];
      for (const id of frontier) {
        for (const c of childrenOf.get(id) ?? []) {
          if (seen.has(c.id)) continue;   // cycle guard
          seen.add(c.id); out.push(c); next.push(c.id);
        }
      }
      frontier = next;
    }
    return out;
  };
  const addGroup = async (root: SubtreeNode): Promise<void> => {
    const desc = descendantsOf(root.id).filter((d) => !covered.has(d.file.path));
    covered.add(root.file.path);
    for (const d of desc) covered.add(d.file.path);
    groups.push({ root, descendants: desc });
  };
  const exts = lockCompanionExts(app, plugin.settings.encryptCompanionExts);
  let gathered!: Awaited<ReturnType<typeof gatherSubtreeCompanions>>;
  const blobStats = new Map<string, string>(), blobHashes = new Map<string, string | null>();
  // Blind review round 4: the journal is already down, so a failure here
  // (a note removed or unreadable right now) takes it back too.
  try {
    // 0.648.0 (C2-2): see sidecarText above.
    if (sidecarsUnreadable) throw new ConvertRefusal(`Stashpad couldn't read the folder's saved note order (its “${STASHPAD_SIDECAR_FILES[0]}” or “${STASHPAD_SIDECAR_FILES[1]}” file), so the notes' order couldn't be kept. Nothing was changed; try again, or if it keeps happening, fix or remove that file first.`);
    for (const n of nodes) if (isTop(n) && !covered.has(n.file.path)) await addGroup(n);
    // Notes in a parent cycle (no top note above them): each such loop as its own group.
    for (const n of nodes) if (!covered.has(n.file.path)) await addGroup(n);
    gathered = await gatherSubtreeCompanions(app, nodes.map((n) => ({ file: n.file })), exts);
    for (const p of [...scan.locked, ...scan.trashSealed, ...scan.trashPlain]) {
      // The time first: a change between the two fails the last look before the switch.
      blobStats.set(p, await statOf(a, p));
      blobHashes.set(p, await hashOf(a, p));
    }
  } catch (e) { await failWith(e); }
  const bundled = new Set<string>();
  const startNotes = new Map(nodes.map((n) => [n.file.path, n.id]));
  let plan: CleanupPlan | null = null;
  const total = groups.length + scan.locked.length + scan.trashSealed.length + scan.trashPlain.length + (scan.homeText !== null ? 1 : 0);
  let done = 0;
  const step = (): void => { done++; opts.onProgress?.({ done, total }); };
  opts.onProgress?.({ done, total });

  try {
    for (const g of groups) {
      if (opts.shouldStop?.()) return await stopNow();
      const groupBundled = new Set<string>();
      // Round 31: frontmatter blocks with comments, as written. Round 55: by
      // the note's bundle entry (unique in the bundle), not its id.
      const rawFmByEntry = new Map<string, string>();
      const entries = await buildStashEntries(app, {
        onNoteText: (_file, md, entry) => {
          const raw = rawFrontmatterOf(md);
          if (raw && yamlHasComment(raw)) rawFmByEntry.set(entry, raw);
        },
        rootNotes: [{ id: g.root.id, file: g.root.file, companions: gathered.companionsByPath.get(g.root.file.path) }],
        allDescendants: g.descendants.map((d) => ({ id: d.id, file: d.file, companions: gathered.companionsByPath.get(d.file.path) })),
        sourceFolder: f,
        attachmentCompanionsByPath: gathered.attachmentCompanionsByPath,
        // Round 13: this group's own set, merged below (sweeping the whole
        // run's set for embedded notes after every group was quadratic).
        bundledAttachmentPaths: groupBundled,
      });
      const map: Record<string, Uint8Array> = {};
      const enc = new TextEncoder();
      for (const e of entries) map[e.name] = typeof e.data === "string" ? enc.encode(e.data) : new Uint8Array(e.data);
      // An embedded note is a note (purged as one), never an attachment.
      for (const p of groupBundled) if (!/\.md$/i.test(p)) bundled.add(p);
      await convertEntries(map, "live", "plain", rawFmByEntry);
      step();
    }
    // Round 18: a locked or deleted group that doesn't open with this folder's
    // key (one sealed with an older vault key, say) is refused with a reason,
    // not "something unexpected".
    const openGroup = async (p: string): Promise<Awaited<ReturnType<typeof readLockedEntries>>> => {
      try { return await readLockedEntries(a, p, key.dek); }
      catch (e) {
        if (e instanceof ConvertRefusal) throw e;
        console.warn("[Stashpad] convert: a locked group didn't open", errKind(e));
        throw new ConvertRefusal("A locked note or a group of deleted notes in it doesn't open with this folder's password (it may have been locked with an older key). Unlock it, or delete it for good from Deleted notes, first. Nothing was changed.");
      }
    };
    // The Home note's own text becomes the first note at the top.
    if (scan.homeText !== null) {
      const id = secureIdFor(null, live, () => newId(8));
      // First at the top, before any note the list's order puts there.
      const header = secureHeaderFor({ fm: {}, body: scan.homeText, id, parent: ROOT_ID, position: -(2 ** 40), files: [], now });
      titles.add(header.title);
      const path = notes.notePath(f, id);
      const bytes = await encodeSecureNote({ header, body: scan.homeText }, key);
      planPath(path);
      setWritten(relOf(f, path), await hashBytes(bytes));
      await flushWritten();
      await mustBeFree(path);
      await notes.write(f, key, { header, body: scan.homeText }, { sealed: bytes });
      await record(path);
      await flushWritten();
      noteCount++;
      step();
    }
    // Round 22: parents first: a group locked under a note of another locked
    // group waits until that group's notes are converted, so its parent and
    // its place among its siblings are found (sorted by path, it could come
    // first and land at the top).
    const pendingLocked = [...scan.locked];
    while (pendingLocked.length) {
      if (opts.shouldStop?.()) return await stopNow();
      let at = pendingLocked.findIndex((bp) => { const par = blobParent.get(bp); return !par || par === ROOT_ID || plainIds.has(par) || live.remap.has(par); });
      if (at < 0) at = 0;
      const p = pendingLocked.splice(at, 1)[0];
      const r = await openGroup(p);
      if (r.damaged.length) throw new ConvertRefusal("A locked group in it doesn't open completely (a part is missing or damaged). Nothing was changed.");
      await convertEntries(r.entries, "live", "sealed").catch((e: unknown) => { throw inGroup(e, false); });
      step();
    }
    for (const p of scan.trashSealed) {
      if (opts.shouldStop?.()) return await stopNow();
      const r = await openGroup(p);
      if (r.damaged.length) throw new ConvertRefusal("A group of deleted notes in its trash doesn't open completely. Nothing was changed.");
      await convertEntries(r.entries, "trash", "sealed").catch((e: unknown) => { throw inGroup(e, true); });
      step();
    }
    for (const p of scan.trashPlain) {
      if (opts.shouldStop?.()) return await stopNow();
      await convertEntries(await unzipFiles(new Uint8Array(await a.readBinary(p)), OWN_BUNDLE_CAPS), "trash", "sealed").catch((e: unknown) => { throw inGroup(e, true); });
      step();
    }

    // Nothing may have changed meanwhile: the same notes, unchanged, and the
    // same locked files.
    const changed = async (): Promise<boolean> => {
      const now2 = await readFolderSubtreeNodes(app, f, "folder");
      const plainNow = now2.filter((n) => n.id !== ROOT_ID);
      if (plainNow.length !== startNotes.size) return true;
      for (const n of plainNow) if (startNotes.get(n.file.path) !== n.id) return true;
      for (const [p, m] of gathered.mtimes) {
        try { const s = await a.stat(p); if (!s || s.mtime !== m) return true; } catch { return true; }
      }
      for (const [p, s] of blobStats) if (await statOf(a, p) !== s) return true;
      // 0.648.0 (C2-2): the saved order and sort modes the positions came from.
      for (const [p, t] of sidecarText) if (await sidecarTextOf(a, p) !== t) return true;
      const again = await scanConvert(plugin, f);
      if (!again) return true;
      // Blind review round 2: anything the look would refuse now (a stray file
      // or folder that appeared) would be left plain after the switch.
      if (again.analysis.blockers.length) return true;
      if (again.locked.join("\n") !== scan.locked.join("\n") || again.trashSealed.join("\n") !== scan.trashSealed.join("\n") || again.trashPlain.join("\n") !== scan.trashPlain.join("\n")) return true;
      if (again.homeText !== scan.homeText) return true;
      lastLeftovers = again.leftovers;
      lastListing = await listingOf();
      lastBookkeeping = again.bookkeeping;   // round 7: the plan uses the latest look
      return false;
    };
    // Blind review round 6: another device converting the same folder at the
    // same time. Right before the switch: the journal still names this
    // device, every sealed file this run wrote is there with its bytes, and
    // no sealed file is in the folder that this run didn't write.
    let lastLeftovers: string[] = [];
    /** Round 20: the folder's own files and its trash's, as the last look saw
     *  them: one that appears after it (synced in during the slow check) would
     *  be left plain, or a delete lost. */
    const listingOf = async (): Promise<string> => {
      const names: string[] = [];
      for (const d of [f, `${f}/trash`]) {
        try { if (await a.exists(d)) names.push(...(await a.list(d)).files.filter((x) => !/\/\.stashconvert(\.tmp|\.log)?$/.test(x))); } catch { names.push(`?${d}`); }
      }
      return names.sort().join("\n");
    };
    let lastListing = "";
    let lastBookkeeping: string[] = scan.bookkeeping;
    const othersHere = async (): Promise<boolean> => {
      const jNow = await readJournal(a, f, key.dek);
      if (!jNow || jNow === "damaged" || jNow.device !== device) return true;
      for (const [r, h] of written) {
        if (!h) continue;
        if ((await hashOf(a, absOf(f, r))) !== h) return true;
      }
      for (const p of lastLeftovers) {
        if (isSecureNoteStagingFile(p) || isSecureFileStagingFile(p)) continue;
        const h = written.get(relOf(f, p));
        if (!h) return true;
      }
      return false;
    };
    // Blind review round 1: Stop counts until the switch, not only between groups.
    if (opts.shouldStop?.()) return await stopNow();
    // Round 12: changed() first: it takes the latest look, whose leftovers
    // othersHere() checks (round 11 had them the other way round, so that
    // check saw none). Then, as close to the switch as it can be, the quick
    // part again: every bundled note and file and every locked file still
    // has the time and size it had (othersHere reads every written file, which
    // takes a while in a big folder).
    const changedMsg = "Notes in the folder changed while it was being converted, so it wasn't switched. Nothing was changed; run it again.";
    if (await changed()) throw new ConvertChangedError(changedMsg);
    if (await othersHere()) throw new ConvertChangedError("Encrypted notes this conversion didn't write appeared in the folder (is another device converting it too?), so it wasn't switched. Nothing was changed. Convert on one device only.");
    for (const [p, m] of gathered.mtimes) {
      let same = false;
      try { const st = await a.stat(p); same = !!st && st.mtime === m; } catch { same = false; }
      if (!same) throw new ConvertChangedError(changedMsg);
    }
    for (const [p, st] of blobStats) if (await statOf(a, p) !== st) throw new ConvertChangedError(changedMsg);
    for (const [p, t] of sidecarText) if (await sidecarTextOf(a, p) !== t) throw new ConvertChangedError(changedMsg);   // C2-2
    if (await listingOf() !== lastListing) throw new ConvertChangedError(changedMsg);
    // Round 16: the key is still the one the run sealed with (another device
    // may have replaced the folder's password and key meanwhile: a marker
    // naming the old key would make the folder impossible to open).
    const keyNow = plugin.encryption.convertKeyInfo(f);
    if (!keyNow || keyNow.keyId !== key.keyId || keyNow.recoveryPassword) {
      throw new ConvertChangedError("The folder's password or key changed while it was being converted, so it wasn't switched. Nothing was changed; run it again.");
    }
    if (opts.shouldStop?.()) return await stopNow();
    // The clean-up plan, sealed, BEFORE the switch: a run cut short after it
    // can be finished from here.
    const R = (p: string): string => relOf(f, p);
    plan = {
      notes: nodes.map((n) => R(n.file.path)),
      mtimes: [...gathered.mtimes.entries()].map(([p, m]) => [R(p), m] as [string, number]),
      noteCompanions: gathered.noteCompanions.map((c) => R(c.path)),
      attachmentCompanions: gathered.attachmentCompanions.map((c) => [R(c.file.path), R(c.attPath)] as [string, string]),
      bundled: [...bundled].map(R),
      trashPlain: scan.trashPlain.map((p) => [R(p), blobStats.get(p) ?? "gone", blobHashes.get(p)] as [string, string, (string | null)?]),
      sealed: [...scan.locked, ...scan.trashSealed].map(R),
      sealedStat: [...scan.locked, ...scan.trashSealed].map((p) => [R(p), blobStats.get(p) ?? "gone", blobHashes.get(p)] as [string, string, (string | null)?]),
      oldBundles: scan.oldBundleFiles.map(R),
      bookkeeping: [...new Set([...scan.bookkeeping, ...lastBookkeeping])].map(R),
      history: scan.historyFiles.map(R),
      home: scan.home ? R(scan.home.path) : null, homeText: scan.homeText,
      folder: f,
      counts: { notes: noteCount, trashed: trashCount, files: fileCount, history },
      kcBefore: plugin.encryption.keychainIdNow(f),
      titles: [...titles, ...[...scan.locked, ...scan.trashSealed, ...scan.trashPlain].map((p) => p.slice(p.lastIndexOf("/") + 1).replace(/\.(stashenc|stashpack)$/, ""))],
    };
    await flushWritten();
    await writeJournal(a, f, key.dek, { v: 1, device, phase: "cleanup", at: new Date().toISOString(), written: [...written], plan });
    if (opts.shouldStop?.()) return await stopNow();
    // Round 27: renamed or moved since the last write: the switch would mark
    // the old path (its tidy-up would find nothing there).
    if (movedDuringRun.has(f)) throw new ConvertRefusal(MOVED_DURING_RUN);
  } catch (e) {
    await failWith(e);
  }
  if (!plan) throw new ConvertRefusal("The conversion stopped before its plan was saved. Nothing was changed.");

  // ---- the switch -------------------------------------------------------
  const kcBefore = plugin.encryption.keychainIdNow(f);
  const prevPrefs = plugin.settings.folderEncPrefs;
  const prevLocked = plugin.settings.lockedSubtrees;
  const prevPinned = plugin.settings.pinnedNotes;
  const prevSent = plugin.settings.lastSubmitted;
  const prevAppend = plugin.settings.draftAppendTargets;
  // Round 19: the save drops these too (settingsWithoutFolder): kept for a rollback.
  const prevTemplates = plugin.settings.noteTemplates;
  const prevFocus = plugin.settings.focusTimer;
  const convertedBlobs = new Set([...scan.locked, ...scan.trashSealed, ...scan.trashPlain]);
  const at = new Date().toISOString();
  // The lockable folder's own switches (encrypt content, hide file names,
  // re-lock after, split, archive and trash handling) mean nothing for a
  // secure folder, and some of them start locks: only the marker stays.
  plugin.settings.folderEncPrefs = {
    ...(prevPrefs ?? {}),
    [f]: {
      // "skipped": nothing to remind about. The folder keeps its password,
      // which opens it on any device (there is no generated recovery key).
      secure: { keyId: key.keyId, keySaved: { keyId: key.keyId, how: "skipped", at } },
    },
  };
  plugin.settings.lockedSubtrees = (prevLocked ?? []).filter((e) => !convertedBlobs.has(e.blob) && clean(e.folder ?? "") !== f);
  // Round 22: every device learns this folder was converted (its plain
  // records, if any, are cleared there too; a folder created secure's aren't).
  const prevConverted = plugin.settings.convertedSecureFolders;
  // Round 47: keyed by folder AND key (a later conversion at the same path,
  // after this one was renamed away, mustn't overwrite this entry).
  const convKey = `${f}\u0000${key.keyId}`;
  plugin.settings.convertedSecureFolders = { ...(prevConverted ?? {}), [convKey]: key.keyId };
  plugin.settings.pinnedNotes = (prevPinned ?? []).filter((p) => clean(p.folder ?? "") !== f);
  // Blind review round 1: the texts most recently sent here and the composer's
  // append target (a note's label and path) are plain text in settings.
  const withoutFolder = <T>(m: Record<string, T> | undefined, alsoAbout?: (v: T) => boolean): Record<string, T> => {
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(m ?? {})) if (clean(k) !== f && !clean(k).startsWith(`${f}/`) && !alsoAbout?.(v)) out[k] = v;
    return out;
  };
  plugin.settings.lastSubmitted = withoutFolder(prevSent);
  // Round 24: and another folder's composer appending to a note in this one.
  const inHere = (p: unknown): boolean => typeof p === "string" && (clean(p) === f || clean(p).startsWith(`${f}/`));
  const targetsHere = (v: { path?: string; folder?: string } | undefined): boolean => !!v && (inHere(v.folder) || inHere(v.path));
  plugin.settings.draftAppendTargets = withoutFolder(prevAppend, targetsHere);
  // Blind review round 2: every composer draft for the folder (the look
  // refused ones with text; an edit draft with none still carries the note's
  // markdown and title).
  const prevDrafts = plugin.settings.composerDrafts;
  // Round 17: one with text of the person's own (typed during the run) is
  // kept, as settingsWithoutFolder keeps it.
  plugin.settings.composerDrafts = Object.fromEntries(Object.entries(prevDrafts ?? {}).filter(([, d]) => {
    const df = clean((d as { folder?: string } | undefined)?.folder ?? "");
    const text = (d as { text?: unknown } | undefined)?.text;
    return (df !== f && !df.startsWith(`${f}/`)) || !!d?.sealed || (typeof text === "string" && !!text.trim());
  }));
  // Blind review round 4: a folder moved or renamed waits here for "Encrypt
  // again" (folder-encryption-move.ts); that would write lockable switches
  // back next to the secure marker.
  const prevPending = plugin.settings.encryptionPendingFolders;
  plugin.settings.encryptionPendingFolders = withoutFolder(prevPending);
  // Blind review round 5: groups unlocked earlier wait here to be locked
  // again ({ folder, rootId, title }: plain titles), and the re-lock timer
  // would try to lock notes in the now-secure folder.
  const prevWatch = plugin.settings.reEncryptWatch;
  plugin.settings.reEncryptWatch = (prevWatch ?? []).filter((e) => { const ef = clean(e.folder ?? ""); return ef !== f && !ef.startsWith(`${f}/`); });
  // Blind review round 52: the switched values of the keys the switch
  // changes, as this save is about to write them (see the rollback below).
  // Round 53: with the folder's entries dropped as that save drops them for
  // a secure folder (its note template, say, which the switch itself leaves).
  const switchedKeys = ["folderEncPrefs", "lockedSubtrees", "pinnedNotes", "lastSubmitted", "draftAppendTargets",
    "encryptionPendingFolders", "reEncryptWatch", "convertedSecureFolders", "noteTemplates", "focusTimer"] as const;
  const switchedStr: Record<string, string | undefined> = {};
  {
    const now = plugin.settings as unknown as Record<string, unknown>;
    const written = settingsWithoutFolder(now, f) ?? now;
    for (const k of switchedKeys) switchedStr[k] = JSON.stringify(written[k]);
  }
  try { await plugin.saveSettings(); }
  catch (e) {
    // Round 12: only what the switch took out for this folder goes back, into
    // the settings as they are NOW: anything else changed while the save was
    // in flight (a draft typed in another folder) is kept.
    const st = plugin.settings;
    const inF = (p: string | undefined): boolean => { const c = clean(p ?? ""); return c === f || c.startsWith(`${f}/`); };
    const backList = <T>(cur: T[] | undefined, prev: T[] | undefined, mine: (x: T) => boolean): T[] => [...(cur ?? []), ...(prev ?? []).filter(mine)];
    const backMap = <T>(cur: Record<string, T> | undefined, prev: Record<string, T> | undefined, mine: (k: string, v: T) => boolean): Record<string, T> => {
      const out: Record<string, T> = { ...(cur ?? {}) };
      for (const [k, v] of Object.entries(prev ?? {})) if (mine(k, v) && !Object.prototype.hasOwnProperty.call(out, k)) out[k] = v;
      return out;
    };
    const prefsNow = { ...(st.folderEncPrefs ?? {}) };
    if (prevPrefs && Object.prototype.hasOwnProperty.call(prevPrefs, f)) prefsNow[f] = prevPrefs[f]; else delete prefsNow[f];
    st.folderEncPrefs = prefsNow;
    st.lockedSubtrees = backList(st.lockedSubtrees, prevLocked, (x) => convertedBlobs.has(x.blob) || clean(x.folder ?? "") === f);
    st.pinnedNotes = backList(st.pinnedNotes, prevPinned, (x) => clean(x.folder ?? "") === f);
    st.lastSubmitted = backMap(st.lastSubmitted, prevSent, (k) => inF(k));
    st.draftAppendTargets = backMap(st.draftAppendTargets, prevAppend, (k, v) => inF(k) || targetsHere(v as { path?: string; folder?: string } | undefined));
    st.composerDrafts = backMap(st.composerDrafts, prevDrafts, (_k, d) => inF((d as { folder?: string } | undefined)?.folder));   // (kept ones are still there: backMap skips them)
    // Round 52: the failed save recorded the drafts it took out as deleted
    // (deletion records outrank a draft edited before them, and sync to the
    // other devices): the ones put back are stamped as edited now, so the
    // next save keeps them instead of deleting them again.
    {
      const drafts = { ...(st.composerDrafts ?? {}) } as Record<string, { modified?: number }>;
      const now = Date.now() + 1;
      let bumped = false;
      for (const [k, d] of Object.entries(prevDrafts ?? {})) {
        // Only the ones the switch took out (one with typed text was kept).
        const text = (d as { text?: unknown } | undefined)?.text;
        if (!inF((d as { folder?: string } | undefined)?.folder) || (typeof text === "string" && !!text.trim()) || drafts[k] !== d) continue;
        drafts[k] = { ...(d as object), modified: now };
        bumped = true;
      }
      if (bumped) st.composerDrafts = drafts as typeof prevDrafts;
    }
    st.encryptionPendingFolders = backMap(st.encryptionPendingFolders, prevPending, (k) => inF(k));
    st.reEncryptWatch = backList(st.reEncryptWatch, prevWatch, (x) => inF(x.folder));
    { const cs = { ...(st.convertedSecureFolders ?? {}) }; if (prevConverted && Object.prototype.hasOwnProperty.call(prevConverted, convKey)) cs[convKey] = prevConverted[convKey]; else delete cs[convKey]; st.convertedSecureFolders = cs; }
    st.noteTemplates = backMap(st.noteTemplates, prevTemplates, (k, v) => inF(k) || inF(typeof v === "string" ? v : undefined));
    if (!st.focusTimer && prevFocus && (inF(prevFocus.folder) || inF(prevFocus.path))) st.focusTimer = prevFocus;
    // Round 11: the failed save had already recorded the marker as added
    // here (and in this device's local copy, merged back at load): that
    // record follows the rollback now, not at the next save.
    plugin.resyncSecureMarkers();
    // Round 52: if that save did reach the disk, the next save would see
    // these keys as "unchanged here, changed on disk" against the baseline
    // from before the switch and copy the switched values back: they're
    // marked as edited here since the switched values instead, so the
    // rolled-back ones are what gets written.
    plugin.rebaseSettingsKeys(switchedStr);
    // Round 47: the failed save may have reached the disk anyway (its read-
    // back failed after the rename): the rolled-back settings are saved
    // again, so the switch doesn't stay on disk (or sync) without its notes.
    let rolledBack = false;
    try { await plugin.saveSettings(); rolledBack = true; } catch { /* the next save writes it */ }
    // 0.648.0 (blind review C2-3): that save failed too, so the settings on
    // disk may still be the switched ones (the folder secure after a
    // restart). Taking the sealed notes away now could leave a secure folder
    // with none: they stay, with the journal listing them (its plan is in
    // place for "Finish converting" if the folder turns out secure; a new
    // Convert clears them if it doesn't).
    if (!rolledBack) {
      try { await flushWritten(); } catch { /* the journal's list from before the switch stays */ }
      throw new ConvertLeftRefusal(`Couldn't save Stashpad's settings (${(e as Error).message}), and putting them back couldn't be saved either, so the folder may or may not have been switched. The encrypted copies of its notes are kept in it, and its plain notes are untouched. Restart Obsidian: if “${baseName(f)}” opens as a secure folder, finish it in Encryption settings → the folder → Finish converting; if not, run Convert again.`);
    }
    await failWith(new ConvertRefusal(`Couldn't save Stashpad's settings, so the folder wasn't switched (${(e as Error).message}). Nothing was changed.`));
  }

  // ---- after the switch -------------------------------------------------
  // Blind review round 9: nothing after the switch may throw out of here (the
  // outer handler would say "Nothing was changed"), and its warnings carry no
  // paths or error text (a plain note's file name is its title).
  // Round 27: this device clears its own records about the folder in this
  // run (and Finish converting does, if it's cut short): the later
  // once-per-device clean-up mustn't drop the notices that come after.
  try { plugin.markPlainRecordsForgotten(f, key.keyId); }
  catch (e) { console.warn("[Stashpad] convert: couldn't note the records as cleared", errKind(e)); }
  try { plugin.rememberSecureHomeMark(f, key.keyId); }
  catch (e) { console.warn("[Stashpad] convert: the Home mark couldn't be saved", errKind(e)); }
  try { await plugin.encryption.carrySavedPasswordToSecure(f, kcBefore); }
  catch (e) { console.warn("[Stashpad] convert: the saved password couldn't be moved to the secure name", errKind(e)); }
  const counts = { notes: noteCount, trashed: trashCount, files: fileCount, history };
  try {
    const r = await finishCleanup(plugin, f, plan, key.dek);
    // Round 22: a record that stays (something failed, said or not) means
    // there's a tidy-up to finish: said, with where. Round 27: renamed or
    // moved during the tidy-up: it worked on the old path; the record went
    // with the folder, so Finish converting is offered there.
    const still = movedDuringRun.has(f) || await hasConvertJournal(plugin, f);
    return { ...counts, ...r, ...(still ? { unfinished: true } : {}) };
  } catch (e) {
    // After the switch nothing is taken back: the folder IS secure. The plan
    // stays in the journal for "Finish converting".
    console.warn("[Stashpad] convert: tidying up after the switch stopped", errKind(e));
    // Round 37: this device's records are marked cleared at the switch: clear them now.
    await scrubAfterCutShort(plugin, f, plan);
    plugin.refreshOpenViewsForFolder(f);
    // 0.648.0 (C2-1): stopped waiting for Obsidian's index: said so.
    return { ...counts, unpurged: 0, parked: 0, unparked: 0, unfinished: true, ...(e instanceof IndexNotReadyError ? { indexBusy: true } : {}) };
  }
}

/** 0.648.0 (blind review C2-1): Obsidian's link index wasn't in yet, so the
 *  tidy-up stopped before removing anything (which plain files a note outside
 *  the folder still uses comes from that index). The journal stays: "Finish
 *  converting" does it later. */
class IndexNotReadyError extends Error {}
/** The files whose history Edit History has to hand over before the tidy-up of
 *  a run that was cut short: the ones it converted, there or not, and the plain
 *  ones that keep their own text (the Home note and the author pages). */
function historyPathsOf(app: App, f: string, plan: CleanupPlan): string[] {
  const own = [...plan.notes, ...plan.bundled, ...(plan.home ? [plan.home] : [])].map((r) => absOf(f, r));
  return [...own, ...authorPagesIn(app, f).map((p) => p.path)];
}
function authorPagesIn(app: App, f: string): TFile[] {
  const dir = app.vault.getAbstractFileByPath(`${f}/_authors`) as { children?: TAbstractFile[] } | null;
  return (dir?.children ?? []).filter((c): c is TFile => c instanceof TFile && c.extension === "md");
}
/** How long the tidy-up waits for Obsidian's link index before stopping. */
const INDEX_WAIT_MS = 60_000;
/** True once Obsidian's link index is in (at once when it already is), false
 *  when it still isn't after `ms`. whenVaultIndexed's own cap would run the
 *  tidy-up anyway at that point, on a partial index (its doc: pass null for
 *  anything that writes), so it's asked without one and timed here. */
function vaultIndexedWithin(plugin: StashpadPlugin, ms: number): Promise<boolean> {
  return new Promise<boolean>((res) => {
    let settled = false;
    const timer = window.setTimeout(() => { if (!settled) { settled = true; res(false); } }, ms);
    plugin.whenVaultIndexed(() => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      res(true);
    }, null);
  });
}

/** Everything after the switch (best effort, counted), from the plan: the
 *  run's own last part, and "Finish converting" after a run cut short there.
 *  Removes the journal at the end. */
async function finishCleanup(plugin: StashpadPlugin, f: string, plan: CleanupPlan, dek: Uint8Array, finishing?: { switchedAt?: number }): Promise<{ unpurged: number; parked: number; unparked: number; unpurgedOutside: number; changedOutside: number; changedAfter: number; trashedOutside: number }> {
  const app = plugin.app;
  const a = app.vault.adapter;
  // The plain list's undo history holds snapshots of the plain notes; an undo
  // would write them back into the secure folder in the clear. Round 28: not
  // from "Finish converting" (the run did it; after a restart it's gone, and
  // what's there now is the secure folder's own).
  if (!finishing) plugin.forgetPlainUndo(f);
  // Round 2 / round 7: the persisted notification history names this
  // folder's notes by title ("Locked “…”"): its records for the folder go,
  // here so "Finish converting" does it too. Round 28: from Finish, only
  // the ones from before the switch.
  try { plugin.notifications.forgetFolder(f, plan.titles ?? [], finishing?.switchedAt); } catch { /* best effort */ }
  // Round 36: renamed since it was converted (a tidy-up cut short, then a
  // rename, then Finish): this device's records name the old path.
  const wasAt = plan.folder && clean(plan.folder) !== f ? clean(plan.folder) : null;
  if (wasAt) { try { plugin.notifications.forgetFolder(wasAt, plan.titles ?? [], finishing?.switchedAt); } catch { /* best effort */ } }
  // Blind review round 38: which files other notes link to comes from the
  // link index: after a restart it may still be filling (Finish converting
  // offered right away), and a file another note uses would look unused.
  // Round 42: after the notices are cleared (a quit during the wait would
  // leave them, with this device already marked done).
  // 0.648.0 (blind review C2-1): an index still filling after the wait stops
  // the tidy-up here, before anything is removed (it used to go ahead after a
  // minute anyway, and a file only a not-yet-indexed note outside the folder
  // embeds would look unused: removed for good). The journal stays.
  if (!(await vaultIndexedWithin(plugin, INDEX_WAIT_MS))) throw new IndexNotReadyError("Obsidian is still indexing the vault");
  const exts = lockCompanionExts(app, plugin.settings.encryptCompanionExts);
  const A = (r: string): string => absOf(f, r);
  if (plan.home) {
    try {
      const home = app.vault.getAbstractFileByPath(A(plan.home));
      if (home instanceof TFile) {
        if (plan.homeText !== null) {
          await app.vault.process(home, (t) => (splitHome(t)?.body === plan.homeText ? (replaceHomeBody(t, SECURE_HOME_EXPLAINER) ?? t) : t));
        }
        // Blind review round 1: the Home's recovery links name the top notes
        // by title (`children: [[…]]`); nothing maintains them in a secure folder.
        await app.fileManager.processFrontMatter(home, (fm: Record<string, unknown>) => {
          for (const k of ["children", "parentLink", "okfChildren", "okfParent"]) delete fm[k];
        });
      }
    } catch { console.warn("[Stashpad] convert: the Home note couldn't be tidied"); }
  }
  // (The Home's secure mark and text: repairSecureHome, once the folder is
  // no longer busy: the run and Finish converting call it then. Round 37.)

  const stillThere = new Set<string>();
  /** Removals that FAILED (not ones skipped on purpose): the journal stays
   *  for "Finish converting" while any did (blind review round 4). */
  let failed = 0;
  /** Round 10: a plain file OUTSIDE the folder that couldn't be removed is
   *  said, but doesn't keep the journal (a retry can't fix permissions, and
   *  the journal held would refuse Replace key for good). */
  const outsideLeft = new Set<string>();
  /** Kept outside the folder because they changed after they were sealed (not
   *  the ones another note uses): said, 0.671.0. */
  const changedOutside = new Set<string>();
  const fail = (p: string): void => { if (p === f || p.startsWith(`${f}/`)) failed++; else outsideLeft.add(p); };
  const oldDir = `${f}/${SECURE_OLD_KEY_DIR}/${CONVERT_OLD_DIR}`;
  // Blind review round 4: Stashpad's note history (past versions of the
  // notes) isn't dropped: sealed with the folder key into one old copy
  // (opened back and checked first), then the plain files go.
  // Round 5: BEFORE the purge. Deleting a note makes an open Stashpad tab
  // move its history file into `history/_trashed/`, out of the plan's paths:
  // sealed afterwards, it would be missed (and dropped 30 days later).
  // Every history file there now is sealed, wherever it sits under history/.
  const histList = await listAll(a, `${f}/.stashpad/history`);
  // Round 7: a listing that failed part-way can't vouch for having seen it all.
  if (histList.failed) failed++;
  const hist = histList.files;
  // Round 14: a set, not a list scan per plan entry (one history file per note).
  const histSet = new Set(hist);
  for (const r of plan.history ?? []) { const p = A(r); if (!histSet.has(p) && await a.exists(p)) { hist.push(p); histSet.add(p); } }
  // 0.648.0 (blind review C2-2): the plain list's saved order and sort modes
  // go into the same old copy (sealed) before they're removed with the rest
  // of the bookkeeping below: the true order stays recoverable.
  for (const nm of [STASHPAD_SIDECAR_FILES[0], STASHPAD_SIDECAR_FILES[1]]) {
    const p = `${f}/${nm}`;
    if (!histSet.has(p) && await a.exists(p)) { hist.push(p); histSet.add(p); }
  }
  // Cut short, Edit History took the notes' history back, and has put it next
  // to them again (see historyPathsOf). What was sealed with each note may not
  // have all of it, so it goes into the old copy.
  // The notes' own only once they're gone, below: one that stays keeps its history.
  if (finishing) {
    const sealedAs = new Map(plan.mtimes.map(([r, m]) => [A(r), m] as [string, number]));
    for (const owner of [...(plan.home ? [A(plan.home)] : []), ...authorPagesIn(app, f).map((p) => p.path)]) {
      const p = packedHistoryPath(owner);
      if (histSet.has(p) || !p.startsWith(`${f}/`)) continue;
      try { const st = await a.stat(p); if (st && st.mtime !== sealedAs.get(p)) { hist.push(p); histSet.add(p); } } catch { /* said below, as any file left */ }
    }
  }
  // Round 17: in batches of at most 16 MB (a big folder's whole history in
  // one zip, sealed and read back, could run a phone out of memory, and a
  // retry would meet the same wall).
  const BATCH = 16 * 1024 * 1024;
  const sealIntoOldCopy = async (paths: readonly string[]): Promise<void> => {
    const batches: string[][] = [];
    let cur: string[] = [], curBytes = 0;
    for (const p of paths) {
      let size = 0;
      try { size = (await a.stat(p))?.size ?? 0; } catch { /* counted as 0 */ }
      if (cur.length && curBytes + size > BATCH) { batches.push(cur); cur = []; curBytes = 0; }
      cur.push(p); curBytes += size;
    }
    if (cur.length) batches.push(cur);
    for (const batch of batches) {
      try {
        const entries: { name: string; data: ArrayBuffer }[] = [];
        for (const p of batch) entries.push({ name: p.slice(f.length + 1), data: await a.readBinary(p) });
        const zip = await zipFiles(entries, 6);
        entries.length = 0;
        const sealed = await encryptWithKey(zip, dek);
        const back = await decryptWithKey(sealed, dek);
        if (back.length !== zip.length || back.some((b, i) => b !== zip[i])) throw new Error("the sealed history didn't open back");
        await ensureDir(app, oldDir, f);
        const dest = await freePath(a, `${oldDir}/${newId(12)}.${STASHENC_EXT}`);
        await a.writeBinary(dest, sealed.buffer.slice(sealed.byteOffset, sealed.byteOffset + sealed.byteLength) as ArrayBuffer);
        const onDisk = new Uint8Array(await a.readBinary(dest));
        if (onDisk.length !== sealed.length || onDisk.some((b, i) => b !== sealed[i])) throw new Error("the sealed history didn't land intact");
        for (const p of batch) if (!(await removeQuiet(a, p))) { stillThere.add(p); failed++; }
      } catch {
        console.warn("[Stashpad] convert: some of the note history couldn't be sealed; it's left as it is");
        for (const p of batch) stillThere.add(p);
        failed++;
      }
    }
  };
  await sealIntoOldCopy(hist);

  const fileOf = (r: string): TFile | null => { const t = app.vault.getAbstractFileByPath(A(r)); return t instanceof TFile ? t : null; };
  const all = plan.notes.map(fileOf).filter((x): x is TFile => !!x).map((file) => ({ file }));
  const baseline = new Map(plan.mtimes.map(([r, m]) => [A(r), m] as [string, number]));
  // Blind review round 56: each note companion's note (by the rule the
  // gather used), so a note kept plain keeps its own Edit History file.
  const planCompanions = new Set(plan.noteCompanions.map(A));
  const companionOwner = new Map<string, string>();
  for (const { file } of all) {
    for (const c of companionFilesFor(app, file, exts)) if (planCompanions.has(c.path)) companionOwner.set(c.path, file.path);
  }
  // 0.709.2: replies elsewhere to these notes keep their titles and first lines.
  const went = plugin.replies.namesOf(all.map(({ file }) => file));
  const { unpurged, trashed } = await purgeBundledPlaintext(app, all, baseline, plan.noteCompanions.map(fileOf).filter((x): x is TFile => !!x),
    plan.attachmentCompanions.map(([p, att]) => ({ file: fileOf(p), attPath: A(att) })).filter((x): x is { file: TFile; attPath: string } => !!x.file),
    new Set(plan.bundled.map(A)), companionOwner, f);
  plugin.replies.wentAway(went);
  // Blind review round 2: the purge finds attachments through the notes still
  // on disk, so after a run cut short mid-purge, "Finish converting" would
  // never reach the attachments of notes already removed. Every bundled file
  // and companion still there is checked here directly, with the purge's own
  // rules: unchanged since the baseline and used by no note outside the plan.
  const noteSet = new Set(plan.notes.map(A));
  const resolved = app.metadataCache.resolvedLinks ?? {};
  // Round 13: every file a note outside the plan links to, gathered once (a
  // walk of the whole vault's links per file was its size times theirs).
  const linkedOutside = new Set<string>();
  // Round 51: a note of the plan the purge kept (changed since sealing, or
  // not removable) is still a plain note: the files it uses stay with it.
  const keptNotes: TFile[] = [];
  for (const r of plan.notes) { const t = app.vault.getAbstractFileByPath(A(r)); if (t instanceof TFile && await a.exists(t.path)) keptNotes.push(t); }
  const keptPaths = new Set(keptNotes.map((t) => t.path));
  for (const [src, t] of Object.entries(resolved)) if ((!noteSet.has(src) || keptPaths.has(src)) && t) for (const dst of Object.keys(t)) linkedOutside.add(dst);
  for (const t of keptNotes) {
    try { for (const af of await resolveNoteAttachmentFiles(app, t)) linkedOutside.add(af.path); } catch { /* its cached links above are used */ }
  }
  const usedOutside = (p: string): boolean => linkedOutside.has(p);
  // Only what is really still on disk counts (an embedded note is also an
  // "attachment" to the purge, kept as one but removed as a note). Round 5: a
  // file the purge should have removed (unchanged, not used outside) and
  // didn't is a FAILED removal: the journal stays for a retry.
  for (const p of unpurged) {
    if (!(await a.exists(p))) continue;
    stillThere.add(p);
    // Round 15: "used by a note outside" keeps an attached file, never a note
    // (notes are always removed): an unchanged note still here is a failure.
    try { const st = await a.stat(p); if (st && baseline.get(p) === st.mtime && (noteSet.has(p) || !usedOutside(p))) fail(p); else if (st && !p.startsWith(`${f}/`) && !usedOutside(p)) changedOutside.add(p); } catch { /* unreadable: counted above */ }
  }
  /** 0.648.0 (blind review C2-4): plain files outside the folder the sweep
   *  moved to the trash (still readable there): counted for the notice. */
  const trashKeepsThem = deletedFilesGoTo(app) !== "none";
  let trashedOutside = trashKeepsThem ? trashed : 0;   // 0.662.0: the purge's own count too
  const sweep = async (p: string): Promise<void> => {
    if (stillThere.has(p) || !(await a.exists(p))) return;
    let ok = false;
    try { const st = await a.stat(p); ok = !!st && baseline.get(p) === st.mtime && !usedOutside(p); } catch { ok = false; }
    if (!ok) { stillThere.add(p); if (!p.startsWith(`${f}/`) && !usedOutside(p)) changedOutside.add(p); return; }
    // Round 38: a file outside the folder goes to the trash (another note's
    // link to it may not be known yet), one inside it is removed.
    const inside = p.startsWith(`${f}/`);
    if (!(inside ? await removeQuiet(a, p) : await trashOwn(app, p))) { stillThere.add(p); fail(p); }
    else if (!inside && trashKeepsThem) trashedOutside++;
  };
  const companionsOfAtt = new Map<string, string[]>();
  for (const [c, att] of plan.attachmentCompanions) { const l = companionsOfAtt.get(att) ?? []; l.push(c); companionsOfAtt.set(att, l); }
  for (const r of plan.bundled) {
    await sweep(A(r));
    // Blind review round 3: the purge's rule for companions of an attachment:
    // they go only with it. An attachment kept (a note outside still uses it,
    // or it changed) keeps its edit history too.
    const kept = await a.exists(A(r));
    for (const c of companionsOfAtt.get(r) ?? []) {
      if (!kept) await sweep(A(c));
      else if (await a.exists(A(c))) stillThere.add(A(c));
    }
  }
  for (const r of plan.noteCompanions) {
    // Round 56: the companion of a note still here (kept plain) stays with
    // it, said like the note.
    const owner = companionOwner.get(A(r));
    if (owner && await a.exists(owner)) { if (await a.exists(A(r))) stillThere.add(A(r)); continue; }
    await sweep(A(r));
  }
  for (const r of plan.notes) if (await a.exists(A(r))) stillThere.add(A(r));
  // The history Edit History put back next to what's gone now (see above). A
  // file from outside the folder went to the trash, and so does its history.
  if (finishing) {
    const left: string[] = [];
    for (const owner of [...plan.notes, ...plan.bundled].map(A)) {
      const p = packedHistoryPath(owner);
      if (await a.exists(owner) || !(await a.exists(p))) continue;
      stillThere.delete(p); changedOutside.delete(p);
      if (p.startsWith(`${f}/`)) left.push(p);
      else if (!(await trashOwn(app, p))) fail(p);
      else if (trashKeepsThem) trashedOutside++;
    }
    await sealIntoOldCopy(left);
  }
  // Blind review round 3: a Home note whose own text came back (edited after
  // the check, or before a later "Finish") still holds plain text: said.
  if (plan.home) {
    try {
      const hp = A(plan.home);
      const body = (await a.exists(hp)) ? (splitHome(await a.read(hp))?.body ?? null) : null;
      if (body !== null && !homeBodyIsDefault(body)) stillThere.add(hp);
      // Round 12: a companion another plugin wrote for the Home after the
      // tidy-up changed it (it holds the Home's earlier text): said, but it
      // doesn't hold the journal (a retry would only set it off again).
      const hf = app.vault.getAbstractFileByPath(hp);
      if (hf instanceof TFile) for (const c of companionFilesFor(app, hf, exts)) if (await a.exists(c.path)) stillThere.add(c.path);
    } catch { /* unreadable: the next open's repair warns */ }
  }
  for (const [r, st, hash] of plan.trashPlain) {
    const p = A(r);
    if (!(await a.exists(p))) continue;
    // Converted as it was; a bundle changed since isn't removed.
    if (!(await sameLockedFile(a, p, st, hash))) { stillThere.add(p); continue; }
    if (!(await removeQuiet(a, p))) { stillThere.add(p); failed++; continue; }
    await removeQuiet(a, p.replace(/\.stashpack$/, `.${STASHMETA_EXT}`));
  }
  let parked = 0, unparked = 0, changedAfter = 0;
  const sealedStat = new Map((plan.sealedStat ?? []).map(([r, stat, hash]) => [r, { stat, hash }]));
  for (const r of plan.sealed) {
    const p = A(r);
    if (!(await a.exists(p))) continue;                 // moved already (a finish after a cut-short clean-up)
    // Round 10: changed since it was converted (another device locking it
    // again before the switch reached it): it holds what the secure folder
    // doesn't, so it isn't put with the old copy (Remove would delete it).
    const was = sealedStat.get(r);
    if (was !== undefined && !(await sameLockedFile(a, p, was.stat, was.hash))) {
      changedAfter++;
      // Its name is a title: it gets a random one where it is (a split
      // group's index finds its parts wherever it sits), and its parts stay.
      try {
        await renameAny(app, p, await freePath(a, `${p.slice(0, p.lastIndexOf("/"))}/${CONVERT_CHANGED_PREFIX}${newId(12)}.${STASHENC_EXT}`));
        await removeQuiet(a, p.replace(/\.stashenc$/, `.${STASHMETA_EXT}`));
      } catch {
        // Round 22: not renamed: it still has its title name, so it counts as a
        // file that couldn't be moved aside (said, and the record stays).
        console.warn("[Stashpad] convert: a changed locked file couldn't be renamed");
        changedAfter--; unparked++; failed++;
      }
      continue;
    }
    if (await parkSealed(app, p, oldDir)) parked++; else unparked++;
  }
  // Round 5: a history file that appeared after it was sealed (an open tab
  // writing or moving one meanwhile) is still plain: counted, not dropped.
  for (const p of (await listAll(a, `${f}/.stashpad/history`)).files) stillThere.add(p);
  // Round 7: a file manager's own files that appeared after the look (or
  // before a later Finish): removed with the rest of the bookkeeping.
  const junkNow = await listAll(a, f);
  for (const p of junkNow.files) {
    const nm = p.slice(p.lastIndexOf("/") + 1);
    if (OS_JUNK.has(nm) && !p.startsWith(`${oldDir}/`) && !(await removeQuiet(a, p))) { stillThere.add(p); failed++; }
  }
  // Plain bookkeeping (sidecars with titles, order, structure, log, author
  // pages, old `.stasholdmeta`) BEFORE the sealed folders below move.
  for (const r of plan.bookkeeping) {
    const p = A(r);
    // 0.648.0 (C2-2): an order or sort file whose sealing into the old copy
    // failed above stays (said, and the journal stays for a retry).
    if (stillThere.has(p)) continue;
    // Blind review round 6: an author page is checked again right before it
    // goes (text added since the look, or before a later Finish, is theirs).
    // (Round 7: only `.md` pages; an OS file in `_authors` is just removed.)
    const authorPage = /(^|\/)_authors\/[^/]*\.md$/i.test(r);
    if (authorPage && await a.exists(p) && !(await plugin.isUntouchedAuthorPageAt(p))) { stillThere.add(p); continue; }
    // Round 26: an author page goes to the trash, not removed for good: its
    // "untouched" check trusts the registry, which may have learned a
    // coworker's role from that very page (typed there by hand).
    if (authorPage) { if (!(await trashOwn(app, p))) { stillThere.add(p); failed++; } continue; }
    // Round 51: a sidecar whose locked file or trash bundle is still here
    // (not moved aside, or a plain bundle changed since it was converted)
    // stays with it: it records that file's title and where it came from,
    // for a later restore or unlock. (The file itself is said.)
    if (extOf(p) === STASHMETA_EXT) {
      const base = p.slice(0, -(STASHMETA_EXT.length + 1));
      if (await a.exists(`${base}.${STASHENC_EXT}`) || await a.exists(`${base}.${STASHPACK_EXT}`)) continue;
    }
    if (!(await removeQuiet(a, p))) { stillThere.add(p); failed++; }
  }
  // Blind review round 40: a plain file that appeared after the run listed
  // the folder (an Edit History file another plugin wrote right after an
  // edit, say) isn't in the plan: it isn't removed (it's newer than what was
  // sealed), but it is said, not passed over.
  try {
    const homeAt = plan.home ? A(plan.home) : null;
    // Round 44: a `.stashmeta` sidecar is plain (it holds a title): skipped
    // only beside its locked file (that one's row says what to do).
    const SEALED_EXTS = new Set(["stashsec", SECURE_FILE_EXT, "stashkey", "stashenc", "stashpart", "stashold", "stashsplit"]);
    for (const p of (await listAll(a, f)).files) {
      const rest = p.slice(f.length + 1);
      if (rest.startsWith(`${SECURE_OLD_KEY_DIR}/`) || rest.startsWith(`${SECURE_TRASH_DIR}/`)) continue;
      if (SEALED_EXTS.has(extOf(p)) || isKeystoreFile(p) || isSecureNoteStagingFile(p) || isSecureFileStagingFile(p)) continue;
      if (extOf(p) === "stashmeta" && await a.exists(p.replace(/\.stashmeta$/, `.${STASHENC_EXT}`))) continue;
      if (/^\.stashconvert(\.log|\.tmp)?$/.test(rest) || p === homeAt || OS_JUNK.has(p.slice(p.lastIndexOf("/") + 1))) continue;
      stillThere.add(p);
    }
  } catch { /* best effort: the next open's plain-file check warns */ }
  // Only plain files INSIDE the folder count: one kept outside it (an
  // attachment another note uses) isn't in the secure folder.
  const unpurgedCount = [...stillThere].filter((p) => p.startsWith(`${f}/`)).length;
  // Round 16: only what the look saw moves aside: the split's kept old
  // copies in `_old-bundles`, one by one. Parts still in `_locked` belong to a
  // locked file still in the folder (changed after converting, not movable,
  // or another device's newer lock): they stay with it. (Moving the whole
  // folders put such parts with the old copy, which "Remove" deletes.)
  for (const r of plan.oldBundles ?? []) {
    const p = A(r);
    if (!(await a.exists(p))) continue;
    const to = await freePath(a, `${oldDir}/old-bundles/${p.slice(`${f}/${OLD_BUNDLES_DIR}/`.length)}`);
    try {
      const dir = to.slice(0, to.lastIndexOf("/"));
      await ensureDir(app, `${f}/${SECURE_OLD_KEY_DIR}`, f);
      await ensureDir(app, oldDir, f);
      for (let d = oldDir, rest = dir.slice(oldDir.length + 1).split("/"); rest.length; ) { d = `${d}/${rest.shift()}`; await ensureDir(app, d, f); }
      await renameAny(app, p, to);
    } catch { console.warn("[Stashpad] convert: an old copy of a split locked note couldn't be moved aside"); unparked++; }
  }
  for (const d of [`${f}/${OLD_BUNDLES_DIR}`, `${f}/${LOCKED_PARTS_DIR}`, `${f}/trash/${LOCKED_PARTS_DIR}`]) await removeEmptyTree(a, d);
  await scrubRecentFiles(app, f);
  if (wasAt) await scrubRecentFiles(app, wasAt);
  // Folders left empty (their names are plain text too, blind review round 4):
  // Stashpad's own, and subfolders of `_attachments` the purge emptied. Only
  // folders with no file at any depth, never recursively (round 6).
  for (const d of [`${f}/.stashpad`, `${f}/_authors`, `${f}/trash`, `${f}/archive`, ...[...IO_DIRS].map((x) => `${f}/${x}`)]) await removeEmptyTree(a, d);
  const attDirs = await listAll(a, `${f}/${SECURE_FILES_DIR}`);
  if (!attDirs.failed) for (const d of [...attDirs.folders].sort((x, y) => y.length - x.length)) await removeEmptyTree(a, d);
  // Round 15: the subfolders the folder's own attached files sat in, emptied.
  const plainAttDirs = new Set<string>();
  for (const r of [...plan.bundled, ...plan.attachmentCompanions.map(([c]) => c)]) {
    const p = A(r);
    if (!p.startsWith(`${f}/`)) continue;
    for (let d = p.slice(0, p.lastIndexOf("/")); d.length > f.length; d = d.slice(0, d.lastIndexOf("/"))) plainAttDirs.add(d);
  }
  for (const d of [...plainAttDirs].sort((x, y) => y.length - x.length)) await removeEmptyTree(a, d);
  // Round 10: Stashpad's other records name the folder's notes too. Last, so
  // nothing the tidy-up itself set off lands after it.
  try { await scrubPlainRecords(plugin, f); } catch (e) { console.warn("[Stashpad] convert: Stashpad's own records couldn't all be tidied", errKind(e)); }
  if (wasAt) { try { await scrubPlainRecords(plugin, wasAt); } catch { /* best effort */ } }
  plugin.refreshOpenViewsForFolder(f);
  // Done: the journal (and the plan in it) goes, unless a removal or a move
  // FAILED: then it stays, so "Finish converting" can try again.
  if (!failed && !unparked) await dropJournal(a, f);
  return { unpurged: unpurgedCount, parked, unparked, unpurgedOutside: outsideLeft.size, changedOutside: changedOutside.size, changedAfter, trashedOutside };
}

/** Round 10: Stashpad's own records outside the folder that name its notes
 *  (a note's path carries its title): the action log and its state, the
 *  import and link logs (and cleared link logs), and this device's settings
 *  backups. Each best effort. Nothing the folder's notes need is in them. */
/** Round 16: what a device that didn't convert the folder (or did, in an
 *  earlier session) still keeps about it once it's secure: its notification
 *  records, Stashpad's logs and journals, this device's settings backups,
 *  Obsidian's recent files and the plain list's undo history. Each part best
 *  effort, each a no-op when there's nothing about the folder. */
export async function forgetPlainRecordsOf(plugin: StashpadPlugin, folder: string, opts: { keepUndo?: boolean } = {}): Promise<boolean> {
  const f = clean(folder);
  // Round 34: false when skipped (the caller doesn't mark it done then).
  if (!f || isConverting(f)) return false;
  if (!opts.keepUndo) { try { plugin.forgetPlainUndo(f); } catch { /* best effort */ } }
  // Round 18: every record about the folder (once per device: see the
  // caller); the marker's stamp isn't when it became secure (a recovery key
  // saved later re-stamps it), so no time cut-off.
  try { plugin.notifications.forgetFolder(f); } catch { /* best effort */ }
  try { await scrubPlainRecords(plugin, f); } catch { /* best effort */ }
  try { await scrubRecentFiles(plugin.app, f, true); } catch { /* best effort */ }
  return true;
}

/** Round 37: a tidy-up that stopped with an error: this device's records
 *  about the folder (under its name at converting too) are cleared anyway,
 *  since the run marked them cleared at its switch. Best effort. */
async function scrubAfterCutShort(plugin: StashpadPlugin, f: string, plan: CleanupPlan | null, notices?: { before?: number }): Promise<void> {
  const names = [f, ...(plan?.folder && clean(plan.folder) !== f ? [clean(plan.folder)] : [])];
  for (const n of names) {
    // Round 42: and the notices from before the switch (a record cleared
    // without its tidy-up having run them).
    if (notices) { try { plugin.notifications.forgetFolder(n, plan?.titles ?? [], notices.before); } catch { /* best effort */ } }
    try { await scrubPlainRecords(plugin, n); } catch { /* best effort */ }
    try { await scrubRecentFiles(plugin.app, n); } catch { /* best effort */ }
  }
}

/** Round 17: one clean-up at a time (two folders' rewrites of the same
 *  backup could otherwise put each other's entries back). */
let scrubChain: Promise<void> = Promise.resolve();
function scrubPlainRecords(plugin: StashpadPlugin, f: string): Promise<void> {
  const run = scrubChain.then(() => scrubPlainRecordsNow(plugin, f));
  scrubChain = run.catch(() => { /* the next one still runs */ });
  return run;
}
async function scrubPlainRecordsNow(plugin: StashpadPlugin, f: string): Promise<void> {
  const a = plugin.app.vault.adapter;
  try { await plugin.importLog.forgetFolder(f); } catch { /* done later */ }
  try { plugin.importService.leftAlone.forgetFolder(f); } catch { /* best effort */ }
  try { await plugin.draftHistory.forgetReadable(f); } catch { /* logged; encrypted when the folder opens */ }
  // 0.696.5: when its file can't be read or saved, it remembers that itself (both logs do).
  try { await plugin.linkLog.forgetFolder(f); } catch { /* done later */ }
  const dir = plugin.pluginPrivatePath();
  let files: string[] = [];
  // Round 16: every file under it, subfolders too (the rename logs).
  try { files = (await listAll(a, dir)).files; } catch { /* no private folder yet */ }
  const proc = (a as unknown as { process?: (path: string, fn: (t: string) => string) => Promise<string> }).process;
  const rewrite = async (p: string, fn: (t: string) => string | null): Promise<void> => {
    try {
      // Blind review round 30: a file with nothing about the folder isn't
      // written at all (a read-then-write could drop a line appended in
      // between); only one that changes is rewritten.
      const first = fn(await a.read(p));
      if (first === null) return;
      if (typeof proc === "function") await proc.call(a, p, (t: string) => fn(t) ?? t);
      else await a.write(p, first);
    } catch { /* best effort */ }
  };
  for (const p of files) {
    const nm = p.slice(p.lastIndexOf("/") + 1);
    // Blind review round 50: not the link-preview cache (one file per web
    // address, holding only the address and the page's own title and
    // description, never a note's path or title): a vault can have
    // thousands, and reading each one made this clean-up, which runs just
    // before the run's record is dropped, take minutes on a slow disk.
    if (p.startsWith(`${dir}/link-previews/`)) continue;
    // Round 16: the JSON record files (rename logs, migration journals). Not
    // the ones a store keeps in memory and saves itself (settings, the
    // notification history), nor the integrity state (below).
    if (/\.json$/i.test(nm) && !["data.json", "notifications.json", "state.json"].includes(nm)) {
      await rewrite(p, (t) => {
        let v: unknown;
        try { v = JSON.parse(t); } catch { return null; }
        const next = jsonWithoutFolderRecords(v, f);
        return next === null ? null : JSON.stringify(next, null, 2);
      });
      continue;
    }
    // The import and link logs went through their stores (their copies in memory too).
    if (!/\.jsonl$/i.test(nm) || nm === "import-log.jsonl" || nm === "link-log.jsonl") continue;
    // Round 30: through rewrite (a log with no line about the folder isn't
    // written at all).
    await rewrite(p, (t) => jsonlWithoutFolder(t, f));
  }
  try {
    const sp = `${dir}/state.json`;
    /** The integrity state without the folder's notes (null: unchanged or not JSON). */
    const without = (text: string): string | null => {
      let st: Record<string, { path?: unknown }>;
      try { st = JSON.parse(text) as Record<string, { path?: unknown }>; } catch { return null; }
      const keep: Record<string, unknown> = {};
      let gone = false;
      for (const [k, v] of Object.entries(st ?? {})) {
        const p = typeof v?.path === "string" ? v.path : "";
        if (p === f || p.startsWith(`${f}/`)) gone = true; else keep[k] = v;
      }
      return gone ? JSON.stringify(keep, null, 2) : null;
    };
    // Round 30: through rewrite (not written when nothing in it is about the folder).
    if (await a.exists(sp)) await rewrite(sp, without);
  } catch { /* best effort */ }
  // Round 59: copies, so their drafts for the folder go even with text.
  try { await new SettingsBackupStore(plugin.app).rewriteAll((core) => settingsWithoutFolder(core, f, { copy: true })); } catch { /* best effort */ }
  // Round 19: attachment-split logs, in other folders' archives, list the
  // copies made for this folder's notes by their paths (titles).
  for (const tf of plugin.app.vault.getFiles()) {
    if (!/\/_originals\/[^/]+\/split-[^/]*\.json$/.test(tf.path)) continue;
    await rewrite(tf.path, (t) => {
      let v: unknown;
      try { v = JSON.parse(t); } catch { return null; }
      const next = splitLogWithoutFolder(v, f);
      return next === null ? null : JSON.stringify(next, null, 2);
    });
  }
  // Round 17: the one-off copies of the settings file Stashpad keeps beside
  // it (before a migration, a corrupt file set aside) hold the same lists.
  // One that isn't readable JSON is left as it is.
  {
    const pluginDir = (plugin.manifest as { dir?: string }).dir ?? "";
    const dirs = [...new Set([pluginDir, dir].filter((d) => !!d))];
    for (const d of dirs) {
      let names: string[] = [];
      try { names = (await a.list(d)).files; } catch { continue; }
      for (const p of names) {
        const nm = p.slice(p.lastIndexOf("/") + 1);
        // Not the save's own staging copy (`data.json.tmp`), which a save in
        // flight renames into place.
        if (!/^data\.json\..+/.test(nm) || /\.tmp$/i.test(nm)) continue;
        await rewrite(p, (t) => {
          let v: unknown;
          try { v = JSON.parse(t); } catch { return null; }
          if (!v || typeof v !== "object" || Array.isArray(v)) return null;
          const next = settingsWithoutFolder(v as Record<string, unknown>, f, { copy: true });   // round 59
          return next ? JSON.stringify(next, null, 2) : null;
        });
      }
    }
  }
  // Blind review round 55: the error log (always on) and the debug trace
  // quote a failed write's path (a title) in plain text. Memory first, so a
  // trace flush in between writes the cleaned copy; then the files, each
  // written only when something in it goes.
  try { plugin.forgetDiagnosticLines((l) => textNamesFolder(l, f)); } catch { /* best effort */ }
  try {
    for (const { path, unit } of plugin.diagnosticLogFiles()) await rewrite(path, (t) => textLogWithoutFolder(t, f, unit));
  } catch { /* best effort */ }
  // A focus timer on one of its notes (its title shows in the status bar).
  try {
    const next = settingsWithoutFolder({ focusTimer: plugin.settings.focusTimer }, f);
    if (next) { plugin.settings.focusTimer = null; await plugin.saveSettings(); }
  } catch { /* best effort */ }
}

/** 0.637.0 (blind review round 1): Settings → "Finish converting": a run
 *  that was cut short after the switch left its sealed clean-up plan in the
 *  folder. Only on the device that ran it, with the secure folder open. */
export async function openFinishConvert(plugin: StashpadPlugin, folder: string, redraw: () => void): Promise<void> {
  const f = clean(folder);
  const name = baseName(f);
  if (busy.has(f)) { notify(`“${name}” is already being converted.`); return; }
  const key = plugin.encryption.getSecureKey(f);
  if (!key) { notify(`Open “${name}” first (unlock it), then finish converting it.`); return; }
  busy.add(f);
  // Blind review round 60: a rename while it runs (the index wait can take
  // a minute) is followed, as in the run itself: it works on the path it
  // started with, so a move means it isn't finished (said, with where).
  // Round 62: from the start (a rename during the record read counts too).
  const renameRef = plugin.app.vault.on("rename", (file, oldPath) => {
    const cur = movedDuringRun.get(f) ?? f;
    const o = clean(oldPath);
    if (o === cur || cur.startsWith(`${o}/`)) movedDuringRun.set(f, clean(file.path) + cur.slice(o.length));
  });
  const sayMoved = (): boolean => {
    const to = movedDuringRun.get(f);
    if (!to) return false;
    notify(`“${name}” was renamed or moved while it was being tidied up, so tidying up isn't finished: finish it at its new place, “${baseName(to)}” (Encryption settings → the folder → Finish converting).`, 0);
    return true;
  };
  /** Round 11: a record nothing here can finish still blocks Replace key and
   *  keeps this row: the person may clear it (files are never touched). */
  let offerClear: string | null = null;
  let finishPlan: CleanupPlan | null = null;
  try {
    const j = await readJournal(plugin.app.vault.adapter, f, [key.dek, ...(key.previous ?? []).map((k) => k.dek)]);
    if (sayMoved()) return;
    if (!j) { notify(`“${name}” has nothing left to finish.`); return; }
    if (j === "damaged") {
      offerClear = `Stashpad can't read the record of “${name}”'s conversion (damaged, or written with a key this device no longer has), so it can't finish it. Plain notes it didn't get to may still be in the folder, readable until you move or delete them. Clear the record?`;
      return;
    }
    if (j.device !== plugin.deviceId()) {
      offerClear = j.phase === "cleanup"
        ? `“${name}” was converted on another device, which keeps the record of what's left to tidy. Finish it there (Encryption settings → the folder → Finish converting). Only if that device is gone for good: clear the record here (plain notes it didn't get to may still be in the folder).`
        : `A conversion of “${name}” on another device stopped before its switch, and the folder has become secure since. The record of that run isn't needed. Clear it? (Encrypted files it left stay where they are.)`;
      return;
    }
    if (j.phase !== "cleanup" || !j.plan) {
      offerClear = `A conversion of “${name}” on this device stopped before its switch, and the folder has become secure since (on another device). The record of that run isn't needed. Clear it? (Encrypted files it left stay where they are.)`;
      return;
    }
    if (j.plan.kcBefore) {
      try { await plugin.encryption.carrySavedPasswordToSecure(f, j.plan.kcBefore); } catch { /* best effort */ }
    }
    finishPlan = j.plan;
    const at = Date.parse(j.at ?? "");
    // Round 62: moved during the steps above: the tidy-up would work on the
    // old path and find nothing (said as finished).
    if (sayMoved()) return;
    const plan = j.plan;
    const r = await withEditHistory(plugin.app, () => historyPathsOf(plugin.app, f, plan), () => finishCleanup(plugin, f, plan, key.dek, { switchedAt: Number.isFinite(at) ? at : undefined }));
    if (sayMoved()) return;
    notify(convertOutcomeWords(name, { ...j.plan.counts, ...r }), 15000);
    // Round 17: something inside the folder still won't go (a read-only
    // file, say), so the record stays, and with it Replace key's refusal:
    // the person may clear it (files stay as they are).
    if (await hasConvertJournal(plugin, f)) {
      offerClear = `Tidying up “${name}” still couldn't finish: some files in it couldn't be removed or moved aside (see the message above). You can try again later, or clear the record of what's left to tidy (the files stay as they are: plain ones stay readable until you move or delete them). An old locked file it couldn't move aside then shows under “Locked files from another device”, and Replace key waits for it: its notes are already in the secure folder, so move it out of the folder (or delete it) rather than unlocking it.`;
    }
  } catch (e) {
    // 0.648.0 (blind review C2-1): Obsidian's index isn't in yet (nothing was
    // removed): a wait, not a failure, so no offer to clear the record.
    if (e instanceof IndexNotReadyError) {
      notify(`Didn't finish converting “${name}” yet: Obsidian is still indexing the vault. Try again in a minute (Encryption settings → the folder → Finish converting).`, 10000);
      if (finishPlan) await scrubAfterCutShort(plugin, f, finishPlan);
      return;
    }
    // Nothing was touched either: on, or updated, it can be finished.
    if (e instanceof EditHistoryRefusal) {
      notify(`Didn't finish converting “${name}” yet. ${e.message}`, 0);
      if (finishPlan) await scrubAfterCutShort(plugin, f, finishPlan);
      return;
    }
    console.warn("[Stashpad] convert: finishing stopped", errKind(e));
    notify(`Didn't finish converting “${name}”: something unexpected went wrong (the developer console has the details).`, 10000);
    // Round 37: if it fails the same way each time, its record must not stay
    // for good: offered to clear (files stay as they are), and this device's
    // records about the folder are cleared now (marked so at the switch).
    if (finishPlan) await scrubAfterCutShort(plugin, f, finishPlan);
    offerClear = `Finishing “${name}” stopped with an unexpected error. You can try again later, or clear the record of what's left to tidy (the files stay as they are: plain ones stay readable until you move or delete them; Replace key works again once no locked file is left in it).`;
  } finally {
    plugin.app.vault.offref(renameRef);
    movedDuringRun.delete(f);
    key.dek.fill(0);
    for (const k of key.previous ?? []) k.dek.fill(0);
    busy.delete(f);
    // Round 37: the Home check waits while the folder is busy; now it isn't.
    void plugin.repairSecureHome(f).catch(() => { /* the next open does it */ });
    redraw();
    // Here, not after the block: the branches that set it return from inside it.
    if (offerClear) {
      new ConfirmModal(plugin.app, `Clear the conversion record of “${name}”?`, offerClear, "Clear the record", (ok) => {
        if (!ok) return;
        void (async () => {
          // Round 42: the record's time is about when the folder switched:
          // notices from before it go with the rest (later ones are the
          // secure folder's own).
          let before: number | undefined;
          try { before = (await plugin.app.vault.adapter.stat(journalPath(f)))?.mtime; } catch { before = undefined; }
          return { gone: await dropJournal(plugin.app.vault.adapter, f), before };
        })().then(async ({ gone, before }) => {
          // Round 40: this device's records about the folder (marked cleared
          // at the switch when it converted here) are cleared now too.
          if (gone) await scrubAfterCutShort(plugin, f, finishPlan, { before });
          notify(gone ? `Cleared the conversion record of “${name}”.` : `Couldn't clear the conversion record of “${name}”. Try again.`);
          redraw();
        });
      }, "Keep it").open();
    }
  }
}

/** The folder's paths that are gone now leave Obsidian's recent-files list
 *  (recent-files.ts) and its bookmarks: a lockable folder names its notes by
 *  title. Internal (there is no public setter): best effort, never fatal. */
export async function scrubRecentFiles(app: App, f: string, secureNow = false): Promise<void> {
  const ours = (p: string): boolean => p === f || p.startsWith(`${f}/`);
  // Blind review round 32: on a device that only learns of the switch by
  // sync, the plain files may not be gone yet (and this runs once): every
  // entry there that isn't a sealed file, a key file, the Home or the old
  // copy goes, whether or not it's still on disk.
  const always = (p: string): boolean => secureNow && !(["stashsec", "stashatt", "stashkey"].includes(extOf(p))
    || /^Home-[A-Za-z0-9_-]+\.md$/.test(p.slice(p.lastIndexOf("/") + 1)) || p.startsWith(`${f}/${SECURE_OLD_KEY_DIR}/`));
  await forgetRecentFiles(app, ours, always);
  // Blind review round 44: Obsidian's Bookmarks keep a removed note's path
  // (it follows renames, not deletes): the same rule as the recent files.
  try {
    type Item = { type?: string; path?: string; items?: Item[] };
    const inst = (app as unknown as { internalPlugins?: { plugins?: { bookmarks?: { instance?: { items?: Item[]; removeItem?: (i: Item) => void } } } } })
      .internalPlugins?.plugins?.bookmarks?.instance;
    if (!inst || typeof inst.removeItem !== "function") return;
    const drop: Item[] = [];
    const walk = async (items: Item[] | undefined): Promise<void> => {
      for (const it of items ?? []) {
        if (it?.type === "group") { await walk(it.items); continue; }
        const p = typeof it?.path === "string" ? it.path : null;
        if (it?.type !== "file" || !p || !ours(p)) continue;
        if (always(p) || !(await app.vault.adapter.exists(p))) drop.push(it);
      }
    };
    await walk(inst.items);
    for (const it of drop) inst.removeItem(it);
  } catch { /* Obsidian's own bookmarks; nothing of ours depends on them */ }
}

async function freePath(a: Adapter, want: string): Promise<string> {
  let p = want;
  for (let n = 2; await a.exists(p); n++) p = `${want}-${n}`;
  return p;
}
async function renameAny(app: App, from: string, to: string): Promise<void> {
  const tf: TAbstractFile | null = app.vault.getAbstractFileByPath(from);
  if (tf) await app.vault.rename(tf, to);
  else await app.vault.adapter.rename(from, to);
}
/** Move one sealed locked file (and a split group's parts) into `oldDir`
 *  under a random name: no title in the name, no sidecar copy (the sidecar is
 *  removed). True when it moved. */
async function parkSealed(app: App, blob: string, oldDir: string): Promise<boolean> {
  const a = app.vault.adapter;
  let movedTo: string | null = null;
  // The folder being converted (round 59: ensureDir won't bring back its
  // path after a rename).
  const owner = oldDir.slice(0, oldDir.length - `/${SECURE_OLD_KEY_DIR}/${CONVERT_OLD_DIR}`.length);
  try {
    const dir = await groupDirOf(a, blob);
    await ensureDir(app, oldDir, owner);
    const to = await freePath(a, `${oldDir}/${newId(12)}.${STASHENC_EXT}`);
    await renameAny(app, blob, to);
    movedTo = to;
    // Round 7: the parts are found anywhere in the vault (a moved index finds
    // them); only parts INSIDE the folder being converted move with it.
    // Another folder's parts stay where they are (its own index uses them).
    if (dir && dir.startsWith(`${owner}/`) && await a.exists(dir)) {
      await ensureDir(app, `${oldDir}/${LOCKED_PARTS_DIR}`, owner);
      await renameAny(app, dir, await freePath(a, `${oldDir}/${LOCKED_PARTS_DIR}/${dir.slice(dir.lastIndexOf("/") + 1)}`));
      await removeEmptyTree(a, dir.slice(0, dir.lastIndexOf("/")));
    }
    await removeQuiet(a, blob.replace(/\.stashenc$/, `.${STASHMETA_EXT}`));
    return true;
  } catch (e) {
    // No message: a vault error carries the old file's name, which may be a title.
    void e;
    console.warn("[Stashpad] convert: an old locked file couldn't be moved aside");
    // Round 22: its parts didn't follow: the index goes back beside them, so
    // the group stays whole where it was (and a later Finish finds it again).
    if (movedTo) { try { if (!(await a.exists(blob))) await renameAny(app, movedTo, blob); } catch { /* left where it is */ } }
    return false;
  }
}

/** 0.637.0: run the conversion (asks for the folder's password if it's
 *  locked). Null when cancelled or stopped before the switch. */
export async function runConvert(
  plugin: StashpadPlugin, folder: string,
  opts: { onProgress?: (p: ConvertProgress) => void; shouldStop?: () => boolean } = {},
): Promise<ConvertReport | null> {
  const f = clean(folder);
  const scan0 = await scanConvert(plugin, f);
  if (!scan0) throw new ConvertRefusal("It doesn't have a password of its own.");
  if (scan0.analysis.blockers.length) throw new ConvertRefusal(scan0.analysis.blockers[0]);
  const dek = await plugin.ensureFolderUnlocked(f);
  if (!dek) return null;
  try {
    // Blind review round 9 (as Lock does, 0.211.6): queued parentLink /
    // children frontmatter writes land now, before the folder is read, not
    // after the run's baseline (a spurious "changed", or a note left plain).
    for (const leaf of plugin.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      const v = leaf.view as { flushFrontmatterSync?: () => Promise<void> };
      if (typeof v.flushFrontmatterSync === "function") { try { await v.flushFrontmatterSync(); } catch { /* the check before the switch still catches a late write */ } }
    }
    // For the whole run, its tidy-up included: until the plain notes are gone
    // their history has to stay out of Edit History's own files.
    const filesOf = async (): Promise<string[]> => {
      const notes = (await readFolderSubtreeNodes(plugin.app, f, "folder")).map((n) => ({ file: n.file }));
      return [...await filesToEncrypt(plugin.app, notes), ...authorPagesIn(plugin.app, f).map((p) => p.path)];
    };
    return await withEditHistory(plugin.app, filesOf, () => convertUnlocked(plugin, f, dek, opts))
      .catch((e: unknown) => { throw e instanceof EditHistoryRefusal ? new ConvertRefusal(e.message) : e; });
  } finally { dek.fill(0); }
}
async function convertUnlocked(
  plugin: StashpadPlugin, f: string, dek: Uint8Array,
  opts: { onProgress?: (p: ConvertProgress) => void; shouldStop?: () => boolean },
): Promise<ConvertReport | null> {
  // Scanned again with the key in hand: the folder may have changed while
  // the password was being typed.
  const scan = await scanConvert(plugin, f);
  if (!scan) throw new ConvertRefusal("It doesn't have a password of its own.");
  if (scan.analysis.blockers.length) throw new ConvertRefusal(scan.analysis.blockers[0]);
  if (plugin.encryption.convertKeyInfo(f)?.keyId !== scan.keyId) throw new ConvertRefusal("Its key changed meanwhile.");
  // Round 20: the same for a hidden-title delete, whose origin is sealed.
  if ((await oldDeletedFrom(plugin, f, dek, scan.keyId)).length) throw new ConvertRefusal("Some of its deleted notes are in the vault's older Deleted notes (from before each folder had its own). Restore them, or delete them for good, first. Nothing was changed.");
  const a = plugin.app.vault.adapter;
  // Blind review round 1: sealed files already here are removed only when
  // THIS device's journal says a run of its own left them. Otherwise they
  // may be another device's finished conversion (its switch not here yet).
  let j = await readJournal(a, f, dek);
  // Blind review round 63: a store's own hidden temp copies (`.….tmp`, left
  // by a run cut short while writing, on any device) aren't sealed files a
  // run left: they don't count below (they're dot files, so a person
  // following Help can't see them to move them out).
  const sealedLeftovers = scan.leftovers.filter((p) => !isSecureNoteStagingFile(p) && !isSecureFileStagingFile(p));
  // Blind review round 4: a record that won't open, with no sealed file in
  // the folder: there's nothing it could vouch for, so it's dropped (it
  // would otherwise block the folder for good). With sealed files, it stays.
  if (j === "damaged" && !sealedLeftovers.length) { await dropJournal(a, f); j = null; }
  if (j === "damaged") throw new ConvertRefusal("Stashpad can't read the record an earlier conversion of this folder left (it's damaged, or was written with another key), so it can't tell whose encrypted notes are in it. Nothing was changed.");
  // Blind review round 9: another device's run with nothing of it left
  // here (cut short, and its files moved out as Help says): this device
  // starts over. Another device still running it would find this run's
  // files and stop before its switch, and this one stops on its files the
  // same way: nothing plain goes before a switch. Round 12: whatever its
  // phase (a device that died after its plan, before its switch reached
  // here, left one in "cleanup" that nothing could ever clear otherwise;
  // its switch, if it ever arrives, finds this folder secure). Round 19: but
  // a record in its tidy-up phase may have synced ahead of that device's
  // switch and sealed files (a sync that carries hidden files): set aside
  // only once it's over a week old (that device died).
  if (j && j.device !== plugin.deviceId() && !sealedLeftovers.length) {
    const age = Date.now() - Date.parse(j.at ?? "");
    if (j.phase === "writing" || (Number.isFinite(age) && age > 7 * 24 * 60 * 60 * 1000)) j = null;
  }
  const mine = !!j && j.device === plugin.deviceId();
  const helpWay = "If you can't use that device any more, Settings → the “Help & Getting started” tab → Secure folders says how to start over here.";
  if (j && !mine) {
    throw new ConvertRefusal(j.phase === "cleanup"
      ? "Another device has converted this folder and its change hasn't fully reached this device yet: wait for it to sync. Nothing was changed. (If that device is gone for good, this device can start over a week after it converted.)"
      : `Another device is converting this folder, or was and was cut short. Finish it on that device; Stashpad here leaves it alone. ${helpWay}`);
  }
  const notMine = `It already holds encrypted notes this device didn't write. It may have been converted on another device whose change hasn't reached this one yet: wait for it to sync. Nothing was changed. ${helpWay}`;
  if (sealedLeftovers.length) {
    if (!j || !mine) throw new ConvertRefusal(notMine);
    // Blind review round 2: only files this device's journal lists, with
    // their bytes unchanged (an attached file planned with no hash yet: the
    // run was cut short while writing it, and its id is random, so it's this
    // run's). Anything else: not this run's, so nothing is removed.
    const listed = new Map((j.written ?? []).map(([r, h]) => [absOf(f, r), h] as [string, string | null]));
    for (const p of scan.leftovers) {
      if (isSecureNoteStagingFile(p) || isSecureFileStagingFile(p)) continue;   // a store's own hidden temp copy
      if (!listed.has(p)) throw new ConvertRefusal(notMine);
      const h = listed.get(p);
      // Blind review round 9: a note's hash is recorded before it's put in
      // place, so a NOTE listed without one (its id may be the same on
      // another device) isn't this run's. Only an attached file, whose id
      // is random, can be listed without a hash and still be this run's.
      if (!h && extOf(p) !== SECURE_FILE_EXT) throw new ConvertRefusal(notMine);
      if (h && (await hashOf(a, p)) !== h) throw new ConvertRefusal(notMine);
    }
    // Blind review round 3: all of them, or stop with the journal as it is
    // (a fresh one wouldn't list what's still here, and the run would then
    // meet it at a path it writes).
    let stuck = 0;
    // Round 14: into the trash (trashOwn), never deleted outright.
    for (const p of scan.leftovers) if (!(await trashOwn(plugin.app, p))) stuck++;
    if (stuck) throw new ConvertRefusal("Stashpad couldn't clear the encrypted files an earlier conversion here left. Nothing was changed; try again.");
  }
  // Round 63: hidden temp copies a cut-short run left (never a finished
  // file, still encrypted) go to the trash too; best effort (one that
  // stays is harmless: a store writing the same note replaces it).
  for (const p of scan.leftovers) {
    if (!isSecureNoteStagingFile(p) && !isSecureFileStagingFile(p)) continue;
    try { if (await a.exists(p)) await trashOwn(plugin.app, p); } catch { /* stays */ }
  }
  // The journal goes down BEFORE the first sealed file. Round 12: an earlier
  // run's list of files goes first (its files were cleared above).
  if (!(await removeQuiet(a, journalLog(f)))) throw new ConvertRefusal("Stashpad couldn't clear the record an earlier conversion here left. Nothing was changed; try again.");
  await writeJournal(a, f, dek, { v: 1, device: plugin.deviceId(), phase: "writing", at: new Date().toISOString() });
  return await convertWithKey(plugin, f, { keyId: scan.keyId, dek }, scan, opts);
}

// ------------------------------------------------------------------ windows ----

class ConvertLookModal extends Modal {
  private go = false;
  constructor(app: App, private name: string, private r: ConvertAnalysis, private onDone: (go: boolean) => void) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("stashpad-export-modal", "stashpad-split-modal");
    this.titleEl.setText(`Convert “${this.name}” to a secure folder`);
    for (const p of convertIntroWords(this.name)) this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: p });
    const w = convertAnalysisWords(this.name, this.r);
    const ul = this.contentEl.createEl("ul", { cls: "stashpad-export-desc stashpad-confirm-bullets" });
    for (const l of w.lines) ul.createEl("li", { text: l });
    if (w.blocked) {
      this.contentEl.createEl("p", { cls: "stashpad-export-desc stashpad-split-warn", text: "Not yet. First:" });
      const bl = this.contentEl.createEl("ul", { cls: "stashpad-export-desc stashpad-confirm-bullets" });
      for (const b of this.r.blockers) bl.createEl("li", { text: b });
      if (this.r.blockerNames.length) {
        const shown = this.r.blockerNames.slice(0, 12);
        this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: `In the folder: ${shown.join(", ")}${this.r.blockerNames.length > shown.length ? `, and ${this.r.blockerNames.length - shown.length} more` : ""}.` });
      }
    }
    if (w.warn) this.contentEl.createEl("p", { cls: "stashpad-export-desc stashpad-split-warn", text: w.warn });
    const row = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    if (!w.blocked) row.createEl("button", { cls: w.warn ? "" : "mod-cta", text: "Continue…" }).onclick = () => { this.go = true; this.close(); };
    row.createEl("button", { text: w.blocked ? "Close" : "Cancel" }).onclick = () => this.close();
  }
  onClose(): void { this.contentEl.empty(); const g = this.go; this.go = false; this.onDone(g); }
}

class ConvertProgressModal extends Modal {
  stop = false;
  private line!: HTMLElement;
  private running = true;
  constructor(app: App, private name: string) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("stashpad-export-modal", "stashpad-split-modal");
    this.titleEl.setText(`Converting “${this.name}”`);
    this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: "One group of notes at a time. Stopping before the end is safe: the encrypted copies made so far are taken away again and the folder stays as it was." });
    this.line = this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: "Looking at the folder…", attr: { role: "status", "aria-live": "polite" } });
    const row = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    const stopBtn = row.createEl("button", { text: "Stop" });
    stopBtn.onclick = () => { this.stop = true; stopBtn.disabled = true; this.line.setText("Stopping after this group…"); };
  }
  show(p: ConvertProgress): void {
    if (!this.line?.isConnected || this.stop) return;
    this.line.setText(p.done >= p.total ? "Checking and switching…" : `${p.done} of ${p.total} groups encrypted`);
  }
  finish(): void { this.running = false; this.close(); }
  onClose(): void { if (this.running) this.stop = true; this.contentEl.empty(); }
}

/** Settings → Encryption → the folder → "Convert to secure folder…". */
export async function openConvertFolder(plugin: StashpadPlugin, folder: string, redraw: () => void): Promise<void> {
  const f = clean(folder);
  const name = baseName(f);
  if (busy.has(f)) { notify(`“${name}” is already being converted.`); return; }
  const scan = await scanConvert(plugin, f);
  if (!scan) { notify(`Give “${name}” a password first (Set folder password…), then convert it. The folder keeps that password.`, 10000); return; }
  new ConvertLookModal(plugin.app, name, scan.analysis, (go) => {
    if (!go) return;
    new TypeToConfirmModal(plugin.app, {
      title: `Convert “${name}”?`,
      body: "Type the folder's name to make it a secure folder. Its notes are encrypted again one group at a time; the old locked files are kept until you remove them. This can't be turned back into a lockable folder from here.",
      phrase: name,
      confirmText: "Convert",
      onConfirm: async () => { await runWithProgress(plugin, f, redraw); },
    }).open();
  }).open();
}

async function runWithProgress(plugin: StashpadPlugin, f: string, redraw: () => void): Promise<void> {
  const name = baseName(f);
  if (busy.has(f)) { notify(`“${name}” is already being converted.`); return; }
  if (isSplitting(f)) { notify(`“${name}” is being split into separate files. Wait for it to finish.`); return; }
  busy.add(f);
  const win = new ConvertProgressModal(plugin.app, name);
  win.open();
  let report: ConvertReport | null = null;
  let failed = false;
  // Round 24: nothing stops a rename mid-run (the file explorer): follow it.
  const renameRef = plugin.app.vault.on("rename", (file, oldPath) => {
    const cur = movedDuringRun.get(f) ?? f;
    const o = clean(oldPath);
    if (o === cur || cur.startsWith(`${o}/`)) movedDuringRun.set(f, clean(file.path) + cur.slice(o.length));
  });
  try {
    report = await runConvert(plugin, f, { onProgress: (p) => win.show(p), shouldStop: () => win.stop });
  } catch (e) {
    failed = true;
    if (e instanceof ConvertRefusal) notify(`Didn't convert “${name}”: ${e.message}`, 15000);
    else {
      console.warn("[Stashpad] convert failed", errKind(e));
      notify(`Didn't convert “${name}”: something unexpected went wrong (the developer console has the details). Nothing was changed.`, 15000);
    }
  } finally {
    win.finish();
    plugin.app.vault.offref(renameRef);
    movedDuringRun.delete(f);
    busy.delete(f);
    // Round 37: the Home check waits while the folder is busy; now it isn't.
    if (report) void plugin.repairSecureHome(f).catch(() => { /* the next open does it */ });
  }
  redraw();
  if (failed) return;
  if (!report) { notify(`“${name}” wasn't converted. Nothing was changed.`); return; }
  const text = convertOutcomeWords(name, report);
  if (!report.parked || report.unfinished) { notify(text, report.unfinished ? 0 : 15000); return; }
  new ConfirmModal(plugin.app, `“${name}” is a secure folder`,
    `${text} The old locked files and the notes' earlier versions are kept, still encrypted, in its “${SECURE_OLD_KEY_DIR}” folder. Remove them now, or keep them until you've checked your notes open on all your devices.`,
    "Remove the old copy now", (ok) => {
      if (!ok) return;
      void plugin.removeSecureOldCopy(f)
        .then(() => notify(`Removed the old copy from “${name}”.`))
        .catch((e: Error) => notify(`Didn't remove the old copy from “${name}”: ${e.message}`, 10000))
        .finally(redraw);
    }, "Later").open();
}

/** 0.637.0 (blind review round 24): the locked files a conversion left as
 *  `_changed-…` (changed on another device after converting), at the
 *  folder's top or in its `trash/`. Round 25: and any other locked file
 *  there (one locked on a device that hadn't caught up, synced in after the
 *  tidy-up): a secure folder holds none of its own. */
export async function changedCopiesIn(plugin: StashpadPlugin, folder: string): Promise<string[]> {
  const a = plugin.app.vault.adapter;
  const f = clean(folder);
  const out: string[] = [];
  // Round 26: while this folder's tidy-up isn't finished, a locked file with
  // its own name may be one of the old ones it couldn't move aside yet
  // (Finish converting moves it): only the `_changed-` ones count then.
  const tidying = await hasConvertJournal(plugin, f);
  // Round 28: and a folded folder's merged trash (`trash/from-<name>/`).
  // Round 42: and anywhere else in the folder (an archived note locked on a
  // device that hadn't caught up lands in `archive/`), but the old copy and
  // a group's own parts.
  const where = (p: string): boolean => {
    const rest = p.slice(f.length + 1);
    return !rest.startsWith(`${SECURE_OLD_KEY_DIR}/`) && !rest.startsWith(`${SECURE_TRASH_DIR}/`) && !/(^|\/)_locked\//.test(rest);
  };
  const consider = (p: string): void => { if (isConvertedChangedCopy(f, p) || (!tidying && extOf(p) === STASHENC_EXT && where(p))) out.push(p); };
  try { for (const p of (await listAll(a, f)).files) consider(p); } catch { /* not there */ }
  return [...new Set(out)];
}

/** Round 24: a secure folder can't hold them as they are, and they're
 *  sealed with its key (another folder's key won't open them): unlock them
 *  into a plain folder the person picks. */
export async function openUnlockChanged(plugin: StashpadPlugin, folder: string, redraw: () => void): Promise<void> {
  const f = clean(folder);
  const files = await changedCopiesIn(plugin, f);
  if (!files.length) { notify("There are no locked files from another device left in it."); redraw(); return; }
  const targets = plugin.plainStashpadFolders().filter((x) => x !== f && !x.startsWith(`${f}/`));
  if (!targets.length) { notify("Make a normal Stashpad folder for them first, then try again."); return; }
  new ChangedTargetModal(plugin.app, targets, (dest) => {
    void (async () => {
      // Round 56: the picked folder may have become secure, or started
      // converting, since the list was made (both unlock paths write there).
      const destHeld = (() => { for (let cur = clean(dest); cur; cur = cur.includes("/") ? cur.slice(0, cur.lastIndexOf("/")) : "") if (isConverting(cur)) return true; return !!plugin.secureFolderOf(dest); })();
      if (destHeld) { notify(`“${baseName(dest)}” is a secure folder now, or being converted: pick a normal folder.`); return; }
      // Round 28: with the folder's key, or one from before a Replace key (a
      // device that hadn't caught up locked it with that one).
      const key = plugin.encryption.getSecureKey(f);
      if (!key) { notify(`Open “${baseName(f)}” first (unlock it), then try again.`); return; }
      const deks = [key.dek, ...(key.previous ?? []).map((k) => k.dek)];
      let ok = 0, bad = 0, partial = 0, alsoHere = 0, rawOk = 0, fromTrash = 0, twice = 0;
      try {
        for (const p of files) {
          // Round 54: a locked single file or folder (its sidecar says so)
          // isn't a group of notes. Round 56: moved out it wouldn't open (it's
          // sealed with this folder's key, which another folder doesn't use),
          // so its files are unlocked into the chosen folder too, as files.
          const meta = await readDeletedMeta(plugin.app, p);
          if (meta?.kind && meta.kind !== "deleted") {
            let r: Awaited<ReturnType<typeof unlockRawFolderInto>> = null;
            try { r = await unlockRawFolderInto(plugin.app, p, deks, dest); }
            catch (e) { partial++; console.warn("[Stashpad] unlock into a folder stopped part-way", errKind(e)); continue; }
            // Notes under a wrong sidecar: unlocked as notes, below. Blind
            // review round 64: so is one the raw path couldn't read at all
            // (a split group's index isn't a bundle): the notes path reads
            // split groups, and says "couldn't be unlocked" only when no key
            // opens it there either.
            if (r && r !== "notes") { rawOk++; await plugin.versions.unpackFrom(r.folder); continue; }
          }
          // One from the folder's trash holds deleted notes: they come back
          // as notes (said, so they can be deleted again there).
          const wasDeleted = p.slice(f.length + 1).startsWith("trash/");
          // Round 49: every one is unlocked. Note ids carry over through
          // converting and through unlocking and locking again on another
          // device, so a note the folder also holds may be the newer copy
          // here (round 48 skipped such files and turned real changes away).
          // How many it shares is only told.
          const shared = await notesAlsoHere(plugin, f, p, deks);
          // Round 47: false = nothing changed (no key opens it, or a part
          // won't read); thrown = it stopped part-way.
          try { if (await plugin.unlockLockedFileWith(p, dest, deks)) { ok++; alsoHere += shared; if (wasDeleted) fromTrash++; } else bad++; }
          // 0.647.0 (review low): a copy stored twice was refused before
          // anything changed: not "stopped part-way".
          catch (e) { if (e instanceof StoredTwiceError) twice++; else partial++; console.warn("[Stashpad] unlock into a folder stopped part-way", errKind(e)); }
        }
      } finally { for (const d of deks) d.fill(0); }
      const where = `“${baseName(dest)}”`;
      const n = (k: number): string => `${k} locked file${k === 1 ? "" : "s"}`;
      const parts: string[] = [];
      if (ok) parts.push(`Unlocked ${n(ok)} into ${where}, as plain notes there. Move what you need back into the secure folder.`);
      if (fromTrash) parts.push(`${fromTrash === 1 ? "One of them" : `${fromTrash} of them`} came from its trash: ${fromTrash === 1 ? "its notes had" : "their notes had"} been deleted and are back as notes in ${where}. Delete them there if you don't need them.`);
      if (alsoHere) parts.push(`${alsoHere} of ${alsoHere === 1 ? "those notes is" : "those notes are"} also in the secure folder (an earlier or later version): compare the two before moving ${alsoHere === 1 ? "it" : "them"} back.`);
      if (bad) parts.push(`${n(bad)} couldn't be unlocked and stay${bad === 1 ? "s" : ""} where ${bad === 1 ? "it was" : "they were"}, still encrypted.`);
      if (rawOk) parts.push(`${rawOk === 1 ? "A locked single file or folder" : `${rawOk} locked single files or folders`} (not notes) ${rawOk === 1 ? "was" : "were"} unlocked into ${where} as plain files.`);
      if (twice) parts.push(`${n(twice)} stayed as ${twice === 1 ? "it is" : "they are"}: ${twice === 1 ? "its notes are" : "their notes are"} stored twice (two devices split the folder at the same time), and unlocking both copies would bring every note back twice. Nothing changed for ${twice === 1 ? "it" : "them"}.`);
      if (partial) parts.push(`${n(partial)} stopped part-way: some of ${partial === 1 ? "its" : "their"} notes may already be in ${where} while the locked file is still here. Check ${where} before trying again.`);
      notify(parts.join(" ") || "Nothing was unlocked.", 12000);
      // Round 25: their names (titles) in Obsidian's recent files list go too.
      try { await scrubRecentFiles(plugin.app, f); } catch { /* best effort */ }
      redraw();
    })();
  }).open();
}

/** Round 49 (was round 48's old-copy test): how many of locked file
 *  `blob`'s notes this secure folder also holds sealed (same id). Ids carry
 *  over through converting and through unlocking and locking again on
 *  another device, so a match says nothing about which copy is newer: it's
 *  only told, never a reason to skip. Reading changes nothing. */
async function notesAlsoHere(plugin: StashpadPlugin, f: string, blob: string, deks: readonly Uint8Array[]): Promise<number> {
  const a = plugin.app.vault.adapter;
  for (const d of deks) {
    let r: Awaited<ReturnType<typeof readLockedEntries>>;
    try { r = await readLockedEntries(a, blob, d); } catch { continue; }
    let ids: string[];
    try { ids = parseBundle(r.entries, (t) => splitFrontmatter(t)).notes.map((n) => readId(n.fm.id)).filter((x): x is string => !!x); } catch { return 0; }
    let n = 0;
    for (const id of new Set(ids)) {
      try {
        if (await a.exists(`${f}/${secureNoteFileName(id)}`) || await a.exists(`${f}/${SECURE_TRASH_DIR}/${secureNoteFileName(id)}`)) n++;
      } catch { /* not counted */ }
    }
    return n;
  }
  return 0;
}

class ChangedTargetModal extends FuzzySuggestModal<string> {
  constructor(app: App, private folders: string[], private onChosen: (folder: string) => void) {
    super(app);
    this.setPlaceholder("Unlock them into which folder? (they come back as plain notes there)");
  }
  getItems(): string[] { return this.folders; }
  getItemText(folder: string): string {
    const last = folder.split("/").pop() ?? folder;
    return last === folder ? folder : `${last}  —  ${folder}`;
  }
  onChooseItem(folder: string): void { this.onChosen(folder); }
}
