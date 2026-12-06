import { encryptWithKey, decryptWithKey, isEncryptedStash } from "./stash-crypto";
import { unzipFiles, zipFiles } from "./zip";
import { cleanRejoin, type RejoinPair } from "./locked-rejoin";

/** 0.636.0 — secure folders step 8 (design §10a): a lockable folder's locked
 *  subtree split into one file per note.
 *
 *  Before 0.636.0 a locked subtree is ONE `.stashenc` file: the whole `.stash`
 *  zip (notes, attachments, companions, manifest) sealed with the folder key.
 *  A "split" locked subtree keeps the same `.stashenc` PATH as its handle
 *  (every caller, placeholder, panel, undo step and folder move finds a locked
 *  subtree by that path, and the `.stashmeta` sidecar next to it is unchanged),
 *  but the file there is now a small sealed INDEX, and each zip entry that
 *  holds a note, an attachment or a companion file is sealed on its own:
 *
 *    <dir>/<name>.stashenc                    the index ("STASHGRP")
 *    <dir>/<name>.stashmeta                   the plain sidecar, as before
 *    <dir>/_locked/<groupId>/<n>.stashpart    one sealed zip entry each
 *
 *  Unlock reads the index, opens every part and hands the SAME entry map the
 *  bundle used to hold to the unchanged importer (importFromFileMap), so every
 *  import guard still runs and the notes come back byte-for-byte. A damaged
 *  part loses that one entry; the rest still open.
 *
 *  Index file:
 *    [0..7]  magic "STASHGRP"
 *    [8]     version = 1
 *    [9]     group id length (32), then the group id (lowercase hex)
 *    [..]    sealed: STASHENC v2 raw-key envelope of the index JSON, GCM
 *            additional data = the bytes above (so the plain group id can't be
 *            edited to point the index at another group's parts)
 *  Part file:
 *    [0..7]  magic "STASHPRT"
 *    [8]     version = 1
 *    [9]     group id length, then the group id
 *    [..]    u32 part number
 *    [..]    sealed: STASHENC v2 raw-key envelope of the entry bytes, GCM
 *            additional data = the bytes above
 *  The index lists, per entry: its zip name, its part number (or the bytes
 *  inline, for manifest.json / warnings.txt), its size and its SHA-256. A part
 *  is accepted only if it opens with the right group id and number AND its
 *  bytes hash to what the index says.
 *
 *  What the plain bytes reveal: that a file is a split locked subtree or one of
 *  its parts, a random group id, the part number, and each part's size (as the
 *  old bundle revealed its total size). Never a title, name or path: the zip
 *  entry names are only inside the sealed index. */

export const STASHPART_EXT = "stashpart";
/** The folder (next to the index) holding each split subtree's parts. */
export const LOCKED_PARTS_DIR = "_locked";
/** Where "Split into separate files" parks the old one-file bundles. */
export const OLD_BUNDLES_DIR = "_old-bundles";
/** A parked old bundle: `<name>.stashold` (a `.stashenc` renamed, bytes
 *  unchanged) so nothing that scans for live `.stashenc` files picks it up. */
export const STASHOLD_EXT = "stashold";

const GRP_MAGIC = new Uint8Array([0x53, 0x54, 0x41, 0x53, 0x48, 0x47, 0x52, 0x50]); // "STASHGRP"
const PRT_MAGIC = new Uint8Array([0x53, 0x54, 0x41, 0x53, 0x48, 0x50, 0x52, 0x54]); // "STASHPRT"
const FORMAT_VERSION = 1;
const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

/** Entries kept inside the index instead of their own part: the package's
 *  own small text files, never a note or a file. */
const INLINE_ENTRIES = new Set(["manifest.json", "warnings.txt"]);
const MAX_INLINE_BYTES = 1024 * 1024;

export interface GroupEntry {
  /** The zip entry name. */
  name: string;
  /** The part number holding it; absent when `data` carries it inline. */
  part?: number;
  /** Base64 bytes, for the inline entries. */
  data?: string;
  size: number;
  /** Lowercase hex SHA-256 of the entry bytes. */
  sha256: string;
}
export interface GroupIndex {
  v: 1; groupId: string; entries: GroupEntry[];
  /** 0.642.0: what an "Unlock what's here" left behind (sealRemainderIndex),
   *  not a group as it was locked. Its next partial unlock no longer holds
   *  back attachments no restored note names (holdBackSet). */
  remainder?: true;
  /** 0.642.0: notes that partial unlock restored without their parent, to
   *  move back under it once it's unlocked (locked-rejoin.ts). Inside the
   *  sealed index only. Older builds ignore both fields. */
  rejoin?: RejoinPair[];
}

export function isGroupId(s: unknown): s is string { return typeof s === "string" && /^[0-9a-f]{32}$/.test(s); }
export function newGroupId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
}

function startsWith(b: Uint8Array, m: Uint8Array): boolean {
  if (b.length < m.length) return false;
  for (let i = 0; i < m.length; i++) if (b[i] !== m[i]) return false;
  return true;
}
function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}
function u32(n: number): Uint8Array { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n); return b; }
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));
  return Array.from(h, (b) => b.toString(16).padStart(2, "0")).join("");
}
function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function indexPrefix(groupId: string): Uint8Array {
  return concat(GRP_MAGIC, new Uint8Array([FORMAT_VERSION, groupId.length]), enc.encode(groupId));
}
function partPrefix(groupId: string, n: number): Uint8Array {
  return concat(PRT_MAGIC, new Uint8Array([FORMAT_VERSION, groupId.length]), enc.encode(groupId), u32(n));
}

/** Is this the index of a split locked subtree? (Magic only; cheap.) */
export function isGroupIndex(bytes: Uint8Array): boolean { return startsWith(bytes, GRP_MAGIC); }
/** Either kind of locked subtree file: a one-file bundle or a split index. */
export function isLockedSubtreeFile(bytes: Uint8Array): boolean { return isEncryptedStash(bytes) || isGroupIndex(bytes); }

/** The plain group id in an index or a part, without the key. Null when the
 *  bytes aren't one, or the id isn't a valid one. */
export function groupIdOf(bytes: Uint8Array): string | null {
  if (!isGroupIndex(bytes) && !startsWith(bytes, PRT_MAGIC)) return null;
  if (bytes.length < 10 || bytes[8] !== FORMAT_VERSION) return null;
  const len = bytes[9];
  if (bytes.length < 10 + len) return null;
  let id: string;
  try { id = dec.decode(bytes.subarray(10, 10 + len)); } catch { return null; }
  return isGroupId(id) ? id : null;
}

/** `<dir of the index>/_locked/<groupId>` */
export function groupDirFor(indexPath: string, groupId: string): string {
  const i = indexPath.lastIndexOf("/");
  const dir = i < 0 ? "" : indexPath.slice(0, i);
  return `${dir ? `${dir}/` : ""}${LOCKED_PARTS_DIR}/${groupId}`;
}
export function partPath(groupDir: string, n: number): string { return `${groupDir}/${n}.${STASHPART_EXT}`; }

export interface SealedGroup {
  groupId: string;
  index: Uint8Array;
  /** Part number → sealed bytes, in part order. */
  parts: { n: number; bytes: Uint8Array }[];
}

/** Seal a `.stash` zip's entry map as a split group. Pure (no disk). */
export async function sealGroup(entries: Record<string, Uint8Array>, dek: Uint8Array, groupId = newGroupId()): Promise<SealedGroup> {
  if (!isGroupId(groupId)) throw new Error("Bad group id.");
  if (!entries["manifest.json"]) throw new Error("Not a Stashpad package (no manifest.json).");
  const index: GroupIndex = { v: 1, groupId, entries: [] };
  const parts: SealedGroup["parts"] = [];
  // Stable order so a re-seal of the same entries lays parts out the same way.
  for (const name of Object.keys(entries).sort()) {
    const data = entries[name];
    const sha = await sha256Hex(data);
    if (INLINE_ENTRIES.has(name) && data.length <= MAX_INLINE_BYTES) {
      index.entries.push({ name, data: b64(data), size: data.length, sha256: sha });
      continue;
    }
    const n = parts.length;
    parts.push({ n, bytes: concat(partPrefix(groupId, n), await encryptWithKey(data, dek, partPrefix(groupId, n))) });
    index.entries.push({ name, part: n, size: data.length, sha256: sha });
  }
  return { groupId, index: await sealIndex(index, dek), parts };
}

async function sealIndex(index: GroupIndex, dek: Uint8Array): Promise<Uint8Array> {
  const prefix = indexPrefix(index.groupId);
  return concat(prefix, await encryptWithKey(enc.encode(JSON.stringify(index)), dek, prefix));
}

/** 0.636.0 (blind review round 3): the index of what an "Unlock what's here"
 *  left behind: the package's own inline entries (manifest.json, which the
 *  importer needs) plus ONLY the entries that didn't come back, same group id,
 *  same part numbers. Put back and unlocked later, it imports just those, never
 *  the notes already restored. */
export async function sealRemainderIndex(index: GroupIndex, unreadNames: readonly string[], dek: Uint8Array, rejoin: readonly RejoinPair[] = []): Promise<Uint8Array> {
  const keep = new Set(unreadNames);
  // 0.642.0: marked as a remainder, carrying the notes waiting to rejoin a
  // parent that's still in here.
  const pairs = cleanRejoin(rejoin);
  return sealIndex({
    v: 1, groupId: index.groupId, entries: index.entries.filter((e) => e.part === undefined || keep.has(e.name)),
    remainder: true, ...(pairs.length ? { rejoin: pairs } : {}),
  }, dek);
}

/** Open a split index. Throws on a wrong key, a damaged index or a bad shape. */
export async function openGroupIndex(bytes: Uint8Array, dek: Uint8Array): Promise<GroupIndex> {
  const groupId = groupIdOf(bytes);
  if (!isGroupIndex(bytes) || !groupId) throw new Error("Not a split locked-note index.");
  const prefix = indexPrefix(groupId);
  const json = dec.decode(await decryptWithKey(bytes.subarray(prefix.length), dek, prefix));
  const idx = JSON.parse(json) as GroupIndex;
  if (!idx || idx.v !== 1 || idx.groupId !== groupId || !Array.isArray(idx.entries)) throw new Error("The locked-note index is damaged.");
  const names = new Set<string>(), nums = new Set<number>();
  for (const e of idx.entries) {
    if (!e || typeof e.name !== "string" || !e.name || names.has(e.name)) throw new Error("The locked-note index is damaged.");
    if (typeof e.size !== "number" || typeof e.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(e.sha256)) throw new Error("The locked-note index is damaged.");
    if (e.part === undefined) { if (typeof e.data !== "string") throw new Error("The locked-note index is damaged."); }
    else if (!Number.isInteger(e.part) || e.part < 0 || nums.has(e.part)) throw new Error("The locked-note index is damaged.");
    names.add(e.name);
    if (e.part !== undefined) nums.add(e.part);
  }
  // 0.642.0: the optional fields are cleaned, never trusted as they are: a
  // malformed one is dropped (the group still opens).
  const out: GroupIndex = { v: 1, groupId, entries: idx.entries };
  if (idx.remainder === true) out.remainder = true;
  const pairs = cleanRejoin(idx.rejoin);
  if (pairs.length) out.rejoin = pairs;
  return out;
}

/** Open one part. Returns null on ANY problem (missing, damaged, wrong group or
 *  number, hash mismatch): the caller counts it as one lost entry. */
export async function openPart(bytes: Uint8Array | null, entry: GroupEntry, groupId: string, dek: Uint8Array): Promise<Uint8Array | null> {
  if (!bytes || entry.part === undefined) return null;
  const prefix = partPrefix(groupId, entry.part);
  if (!startsWith(bytes, prefix)) return null;
  let data: Uint8Array;
  try { data = await decryptWithKey(bytes.subarray(prefix.length), dek, prefix); } catch { return null; }
  if (data.length !== entry.size || (await sha256Hex(data)) !== entry.sha256) return null;
  return data;
}

async function openInline(entry: GroupEntry): Promise<Uint8Array | null> {
  if (typeof entry.data !== "string") return null;
  let data: Uint8Array;
  try { data = unb64(entry.data); } catch { return null; }
  if (data.length !== entry.size || (await sha256Hex(data)) !== entry.sha256) return null;
  return data;
}

// ------------------------------------------------------------------ disk ----

/** The adapter calls this module needs (Obsidian's DataAdapter fits). */
export interface GroupAdapter {
  exists(path: string): Promise<boolean>;
  readBinary(path: string): Promise<ArrayBuffer>;
  writeBinary(path: string, data: ArrayBuffer): Promise<void>;
  remove(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  rmdir(path: string, recursive: boolean): Promise<void>;
  list(path: string): Promise<{ files: string[]; folders: string[] }>;
  rename(from: string, to: string): Promise<void>;
}

/** Finds a group's parts folder anywhere in the vault, for an index that was
 *  moved without its `_locked/<groupId>` folder (a move in Obsidian's file
 *  explorer). Set by the plugin at load (it has the vault's file list); unset
 *  in tests, where a moved index simply reads as damaged. */
let groupDirLocator: ((groupId: string) => string | null) | null = null;
export function setGroupDirLocator(fn: ((groupId: string) => string | null) | null): void { groupDirLocator = fn; }

/** The parts folder for `groupId` next to `indexPath`, or wherever the locator
 *  finds it when it isn't there. */
async function resolveGroupDir(a: GroupAdapter, indexPath: string, groupId: string): Promise<string> {
  const here = groupDirFor(indexPath, groupId);
  if (await a.exists(here)) return here;
  const found = groupDirLocator?.(groupId) ?? null;
  const tail = `${LOCKED_PARTS_DIR}/${groupId}`;
  return found && (found === tail || found.endsWith(`/${tail}`)) ? found : here;
}

async function readOrNull(a: GroupAdapter, path: string): Promise<Uint8Array | null> {
  try { return new Uint8Array(await a.readBinary(path)); } catch { return null; }
}
async function ensureDir(a: GroupAdapter, dir: string): Promise<void> {
  const segs = dir.split("/").filter(Boolean);
  let cur = "";
  for (const s of segs) {
    cur = cur ? `${cur}/${s}` : s;
    if (!(await a.exists(cur))) await a.mkdir(cur);
  }
}
async function writeVerified(a: GroupAdapter, path: string, bytes: Uint8Array): Promise<void> {
  await a.writeBinary(path, bytes.slice().buffer as ArrayBuffer);
  const back = await readOrNull(a, path);
  if (!back || !sameBytes(back, bytes)) {
    // Never leave a half-written file behind (an index that won't open would
    // show as a locked note that can't be unlocked). 0.647.0 (review low):
    // unless what's there now is another group's file (another device's,
    // synced in over ours): that one isn't this write's to remove.
    // (Review low: a one-file locked bundle there is someone else's too.)
    const backId = back ? groupIdOf(back) : null;
    const theirs = !!back && (backId !== null ? backId !== groupIdOf(bytes) : isEncryptedStash(back) && !isEncryptedStash(bytes));
    if (!theirs) { try { await a.remove(path); } catch { /* the plaintext is still intact */ } }
    throw new Error("A locked file on disk doesn't match what was written (bad write?). Nothing was deleted.");
  }
}

/** Write a split locked subtree at `indexPath`: parts first (each read back and
 *  compared byte for byte), then every part opened from DISK and checked
 *  against the entries, and only then the index (also read back). The index is
 *  the commit point: until it exists, the parts are an unreferenced leftover
 *  and the plaintext is untouched. Throws (after removing what it wrote) on any
 *  failure. Returns the group directory. */
export async function writeGroup(a: GroupAdapter, indexPath: string, entries: Record<string, Uint8Array>, dek: Uint8Array, groupId?: string): Promise<{ groupId: string; groupDir: string; parts: number }> {
  if (await a.exists(indexPath)) throw new Error("A locked file already exists at that path.");
  // 0.643.0: a caller may pick the id first (the split records it as this
  // device's before anything is written).
  const g = await sealGroup(entries, dek, groupId ?? newGroupId());
  const dir = groupDirFor(indexPath, g.groupId);
  if (await a.exists(dir)) throw new Error("Locked-note group folder already exists.");
  try {
    await ensureDir(a, dir);
    for (const p of g.parts) await writeVerified(a, partPath(dir, p.n), p.bytes);
    // Full round trip from disk, with the index as written (not the input).
    const back = await readGroupEntries(a, indexPath, dek, g.index);
    if (back.damaged.length) throw new Error("Encryption self-check failed (a part didn't read back).");
    const names = Object.keys(entries);
    if (Object.keys(back.entries).length !== names.length) throw new Error("Encryption self-check failed (entry count).");
    for (const n of names) if (!back.entries[n] || !sameBytes(back.entries[n], entries[n])) throw new Error("Encryption self-check failed (content mismatch).");
    await writeVerified(a, indexPath, g.index);
  } catch (e) {
    try { if (await a.exists(indexPath)) { const cur = await readOrNull(a, indexPath); if (cur && sameBytes(cur, g.index)) await a.remove(indexPath); } } catch { /* leave */ }
    try { await a.rmdir(dir, true); } catch { /* leave the encrypted leftovers */ }
    throw e;
  }
  return { groupId: g.groupId, groupDir: dir, parts: g.parts.length };
}

/** Read a split subtree's entries. `indexBytes` lets a caller pass the index it
 *  already holds. `damaged` lists entry names that didn't open (missing part,
 *  damaged, wrong key, hash mismatch). Throws only if the INDEX won't open. */
export async function readGroupEntries(a: GroupAdapter, indexPath: string, dek: Uint8Array, indexBytes?: Uint8Array): Promise<{ entries: Record<string, Uint8Array>; damaged: string[]; missing: string[]; groupDir: string; index: GroupIndex }> {
  const bytes = indexBytes ?? await readOrNull(a, indexPath);
  if (!bytes) throw new Error("Couldn't read the locked file.");
  const index = await openGroupIndex(bytes, dek);
  const dir = await resolveGroupDir(a, indexPath, index.groupId);
  const entries: Record<string, Uint8Array> = {};
  const damaged: string[] = [];
  const missing: string[] = [];
  for (const e of index.entries) {
    let raw: Uint8Array | null = null;
    if (e.part !== undefined) {
      raw = await readOrNull(a, partPath(dir, e.part));
      // No file at all: most likely still on its way (a sync service can bring
      // the small index before its parts). Counted apart from "damaged" so an
      // unlock can wait instead of treating it as lost.
      if (!raw) { missing.push(e.name); damaged.push(e.name); continue; }
    }
    const data = e.part === undefined ? await openInline(e) : await openPart(raw, e, index.groupId, dek);
    if (data) entries[e.name] = data; else damaged.push(e.name);
  }
  return { entries, damaged, missing, groupDir: dir, index };
}

/** Either kind of locked subtree → its `.stash` entry map. A one-file bundle
 *  must open whole (as before); a split one reports damaged entries instead of
 *  failing. Throws on a wrong key / unreadable index / not a locked file. */
export async function readLockedEntries(a: GroupAdapter, blobPath: string, dek: Uint8Array): Promise<{ entries: Record<string, Uint8Array>; damaged: string[]; missing: string[]; split: boolean; groupDir?: string; index?: GroupIndex }> {
  const bytes = await readOrNull(a, blobPath);
  if (!bytes) throw new Error("Couldn't read the locked file.");
  if (isGroupIndex(bytes)) {
    const r = await readGroupEntries(a, blobPath, dek, bytes);
    return { entries: r.entries, damaged: r.damaged, missing: r.missing, split: true, groupDir: r.groupDir, index: r.index };
  }
  if (!isEncryptedStash(bytes)) throw new Error("Not an encrypted bundle.");
  const zip = await decryptWithKey(bytes, dek);
  return { entries: await unzipFiles(zip), damaged: [], missing: [], split: false };
}

/** Does a split subtree open completely (every part there and opening)? A
 *  one-file bundle: does it decrypt? False on any problem, never throws. */
export async function lockedSubtreeOpensFully(a: GroupAdapter, blobPath: string, dek: Uint8Array): Promise<boolean> {
  try { return (await readLockedEntries(a, blobPath, dek)).damaged.length === 0; } catch { return false; }
}

/** Either kind → `.stash` zip bytes (for export). Refuses a split subtree with
 *  damaged parts: an export should never quietly drop notes. */
export async function readLockedZip(a: GroupAdapter, blobPath: string, dek: Uint8Array): Promise<Uint8Array> {
  const bytes = await readOrNull(a, blobPath);
  if (bytes && isEncryptedStash(bytes)) return decryptWithKey(bytes, dek);
  const r = await readLockedEntries(a, blobPath, dek);
  if (r.damaged.length) throw new Error(`${r.damaged.length} of its files couldn't be read.`);
  return zipFiles(Object.entries(r.entries).map(([name, data]) => ({ name, data })), 0);
}

/** The group folder of a split subtree (from the index's plain group id), or
 *  null for a one-file bundle / unreadable file. Needs no key. */
export async function groupDirOf(a: GroupAdapter, blobPath: string): Promise<string | null> {
  const bytes = await readOrNull(a, blobPath);
  const id = bytes ? (isGroupIndex(bytes) ? groupIdOf(bytes) : null) : null;
  return id ? resolveGroupDir(a, blobPath, id) : null;
}

/** Every file of a locked subtree on disk except the sidecar: the `.stashenc`
 *  itself and, for a split one, each part. Needs no key. */
export async function lockedSubtreeFiles(a: GroupAdapter, blobPath: string): Promise<string[]> {
  const out = [blobPath];
  const dir = await groupDirOf(a, blobPath);
  if (dir && await a.exists(dir)) {
    try { for (const f of (await a.list(dir)).files) out.push(f); } catch { /* unlistable */ }
  }
  return out;
}

/** Remove a split subtree's parts (its group folder, and `_locked` when that
 *  leaves it empty). Call AFTER the index is gone or has been dealt with.
 *  Best effort: leftovers are sealed and harmless. */
export async function removeGroupDir(a: GroupAdapter, groupDir: string | null | undefined): Promise<void> {
  if (!groupDir) return;
  try { if (await a.exists(groupDir)) await a.rmdir(groupDir, true); } catch { /* sealed leftovers */ }
  const parent = groupDir.slice(0, groupDir.lastIndexOf("/"));
  try {
    if (await a.exists(parent)) {
      const l = await a.list(parent);
      if (!l.files.length && !l.folders.length) await a.rmdir(parent, false);
    }
  } catch { /* leave it */ }
}

/** Snapshot of every byte of a locked subtree (index or bundle, sidecar, parts)
 *  for an undo that must put it back exactly. */
export interface LockedSnapshot { files: { path: string; data: ArrayBuffer }[]; }
export async function snapshotLockedSubtree(a: GroupAdapter, blobPath: string, sidecarPath: string): Promise<LockedSnapshot | null> {
  const files: LockedSnapshot["files"] = [];
  for (const p of await lockedSubtreeFiles(a, blobPath)) {
    try { files.push({ path: p, data: await a.readBinary(p) }); }
    catch { if (p === blobPath) return null; /* a missing part stays missing */ }
  }
  try { if (await a.exists(sidecarPath)) files.push({ path: sidecarPath, data: await a.readBinary(sidecarPath) }); } catch { /* optional */ }
  return { files };
}
/** Put a snapshot back: parts first, the `.stashenc` itself LAST, so a crash
 *  half-way never leaves an index pointing at missing parts. Skips files that
 *  already exist. Throws if the `.stashenc` couldn't be written. */
export async function restoreLockedSnapshot(a: GroupAdapter, snap: LockedSnapshot, blobPath: string): Promise<void> {
  const ordered = [...snap.files.filter((f) => f.path !== blobPath), ...snap.files.filter((f) => f.path === blobPath)];
  for (const f of ordered) {
    if (await a.exists(f.path)) continue;
    const i = f.path.lastIndexOf("/");
    if (i > 0) await ensureDir(a, f.path.slice(0, i));
    await a.writeBinary(f.path, f.data);
  }
  if (!(await a.exists(blobPath))) throw new Error(`couldn't write ${blobPath} back`);
}

// ---------------------------------------------- "Split into separate files" ----

/** The new index is written here first, next to the old bundle; renamed onto
 *  the `.stashenc` path only once the old bundle is parked. Not `.stashenc`, so
 *  nothing treats a half-done split as a locked note. */
export const SPLIT_TMP_EXT = "stashsplit";
export function splitTmpPath(blobPath: string): string { return blobPath.replace(/\.stashenc$/, `.${SPLIT_TMP_EXT}`); }
export function oldBundlesDirFor(blobPath: string): string {
  const i = blobPath.lastIndexOf("/");
  return `${i < 0 ? "" : `${blobPath.slice(0, i)}/`}${OLD_BUNDLES_DIR}`;
}

export type SplitOutcome =
  | "done"        // split; the old bundle is parked
  | "resumed"     // a split cut short last time was finished
  | "already"     // it was split before
  | "not-notes"   // a locked file that isn't a note package (a single locked file); kept as it is
  | "wont-open"   // the folder key doesn't open it (another key, or damaged); kept as it is
  | "missing"     // nothing at that path any more
  | "elsewhere"   // 0.643.0: another device is splitting it right now; nothing touched
  | "failed";     // a write or a check failed; everything was put back as it was

/** 0.643.0 (D, group 3): what a split needs to know about THIS device, so it
 *  only ever finishes, drops or moves its own files. Two devices splitting the
 *  same folder each see the other's half-done files arrive by sync. */
export interface SplitDeviceCtx {
  /** Did this device start a split with this group id? */
  ours(groupId: string): boolean;
  /** Record a group id as this device's, BEFORE anything is written for it. */
  markOurs(groupId: string): void;
  now(): number;
  /** A file's last-modified time (ms), or null when it can't be told. */
  mtime(path: string): Promise<number | null>;
}
/** Without a context (older callers, tests of the single-device flow) every
 *  file counts as this device's, which is how 0.636.0 behaved. */
const ALL_OURS: SplitDeviceCtx = { ours: () => true, markOurs: () => undefined, now: () => Date.now(), mtime: async () => null };
/** Another device's leftover temporary index older than this may be finished
 *  or dropped here (that device stopped mid-way and didn't come back). */
export const FOREIGN_TMP_STALE_MS = 24 * 60 * 60 * 1000;

/** Drop a temporary index and its parts, but ONLY if it is still the one
 *  this split wrote (`expectId`): another device's, synced over it, is left
 *  exactly as it is (0.643.0). */
async function discardTmp(a: GroupAdapter, tmp: string, expectId: string | null): Promise<void> {
  if (!expectId) return;
  const bytes = await readOrNull(a, tmp);
  const id = bytes ? groupIdOf(bytes) : null;
  if (id !== expectId) return;
  try { await a.remove(tmp); } catch { /* leave it */ }
  await removeGroupDir(a, groupDirFor(tmp, id));
}

/** Split ONE one-file bundle in place (design §10a), keeping its `.stashenc`
 *  path. Order: decrypt in memory → write the parts and a new index under a
 *  temporary name (each read back; every part opened from disk and compared) →
 *  move the old bundle into `_old-bundles/<new group id>.stashold` (bytes
 *  unchanged; the sidecar stays with the handle) → rename the new index onto
 *  the `.stashenc` path → read the whole thing back once more. Any failure
 *  before the last step puts the old bundle back and drops the new files. Safe
 *  to run again: a leftover temporary index is finished (only if its parked old
 *  copy is there and holds the same entries) or dropped. */
export async function splitOneBundle(a: GroupAdapter, blobPath: string, dek: Uint8Array, ctx?: SplitDeviceCtx): Promise<{ outcome: SplitOutcome; parkedAt?: string; detail?: string }> {
  const own = ctx ?? ALL_OURS;
  const tmp = splitTmpPath(blobPath);
  const blobThere = await a.exists(blobPath);
  const tmpThere = await a.exists(tmp);
  // 0.643.0 (D, group 3): a temporary index this device didn't write, and
  // that's newer than a day (or whose age can't be told), belongs to another
  // device's split still going on: never finished, dropped or moved here.
  const foreignFresh = async (gid: string | null): Promise<boolean> => {
    if (gid && own.ours(gid)) return false;
    const m = await own.mtime(tmp);
    return m === null || own.now() - m < FOREIGN_TMP_STALE_MS;
  };
  if (!blobThere) {
    if (!tmpThere) return { outcome: "missing" };
    const tb0 = await readOrNull(a, tmp);
    const tgid = tb0 ? groupIdOf(tb0) : null;
    if (await foreignFresh(tgid)) return { outcome: "elsewhere" };
    // Cut short after the old bundle was parked? Only if the parked copy is
    // there (named by the new group's id) AND holds exactly the same entries
    // (blind review round 2: a leftover from a crash BEFORE parking, whose
    // bundle was later unlocked or deleted, must not bring the notes back).
    // Otherwise the leftover is dropped.
    try {
      const r = await readGroupEntries(a, tmp, dek);
      const parkedOld = `${oldBundlesDirFor(blobPath)}/${r.index.groupId}.${STASHOLD_EXT}`;
      const old = await readOrNull(a, parkedOld);
      let same = !!old && isEncryptedStash(old) && r.damaged.length === 0;
      if (same) {
        const oldEntries = await unzipFiles(await decryptWithKey(old!, dek));
        const names = Object.keys(oldEntries);
        same = names.length === Object.keys(r.entries).length && names.every((n) => r.entries[n] && sameBytes(r.entries[n], oldEntries[n]));
      }
      if (!same) {
        // A parked copy that doesn't match: keep both, never guess.
        if (old) return { outcome: "failed", detail: "the unfinished split and its old copy don't match" };
        // 0.643.0: another device's stale leftover loses only its index here;
        // its parts stay for "Clean up leftovers" (never removed on a guess).
        if (tgid && own.ours(tgid)) await discardTmp(a, tmp, tgid);
        else { try { await a.remove(tmp); } catch { /* leave it */ } }
        return { outcome: "missing" };
      }
      await a.rename(tmp, blobPath);
      return { outcome: "resumed", parkedAt: parkedOld };
    } catch (e) { return { outcome: "failed", detail: (e as Error).message }; }
  }
  const bytes = await readOrNull(a, blobPath);
  if (!bytes) return { outcome: "failed", detail: "couldn't read it" };
  if (tmpThere) {
    // Blind review round 3: a leftover whose old bundle was already parked is
    // a COPY of other notes (a new lock took the name meanwhile), not a
    // dropped attempt: discarding it would leave those notes only in the
    // parked copy. Keep both and say so.
    const tb = await readOrNull(a, tmp);
    const tid = tb ? groupIdOf(tb) : null;
    // 0.643.0: another device is splitting this one right now.
    if (await foreignFresh(tid)) return { outcome: "elsewhere" };
    if (tid && await a.exists(`${oldBundlesDirFor(blobPath)}/${tid}.${STASHOLD_EXT}`)) {
      return { outcome: "failed", detail: "an unfinished split of other notes uses this name" };
    }
    if (tid && own.ours(tid)) await discardTmp(a, tmp, tid);
    else { try { await a.remove(tmp); } catch { /* leave it */ } }
  }
  if (isGroupIndex(bytes)) return { outcome: "already" };
  if (!isEncryptedStash(bytes)) return { outcome: "wont-open" };
  let entries: Record<string, Uint8Array>;
  try { entries = await unzipFiles(await decryptWithKey(bytes, dek)); }
  catch { return { outcome: "wont-open" }; }
  if (!entries["manifest.json"]) return { outcome: "not-notes" };

  // 0.643.0: the id is chosen, and recorded as this device's, before anything
  // is written for it.
  const groupId = newGroupId();
  own.markOurs(groupId);
  try { await writeGroup(a, tmp, entries, dek, groupId); }
  catch (e) { return { outcome: "failed", detail: (e as Error).message }; }

  // 0.643.0: the locked file must still be the one decrypted above (another
  // device's split may have replaced it by sync meanwhile).
  const still = await readOrNull(a, blobPath);
  if (!still || !sameBytes(still, bytes)) {
    await discardTmp(a, tmp, groupId);
    return { outcome: "elsewhere", detail: "it changed while it was being split (another device?)" };
  }

  // Park the old bundle (rename: same bytes). Named by the NEW group's random
  // id: no title on disk (blind review round 2), and a resumed run can find
  // exactly the copy its temporary index replaced. No sidecar copy (it holds
  // the title and the live sidecar stays with the handle).
  const parkDir = oldBundlesDirFor(blobPath);
  const parked = `${parkDir}/${groupId}.${STASHOLD_EXT}`;
  try {
    await ensureDir(a, parkDir);
    if (await a.exists(parked)) throw new Error("an old copy with that id is already parked");
    await a.rename(blobPath, parked);
  } catch (e) {
    await discardTmp(a, tmp, groupId);
    return { outcome: "failed", detail: (e as Error).message };
  }
  // Put the old bundle back at its path. The new copy is dropped ONLY once the
  // old bundle is confirmed back: if putting it back fails too, the new copy
  // stays (as the temporary index, or at the path) so the locked notes never
  // exist only as a parked copy, and the next run finishes the split.
  // 0.643.0: an index at the path that isn't this split's (another device's)
  // is never moved: the old copy then stays parked and that index stands.
  const putBack = async (): Promise<void> => {
    if (await a.exists(blobPath)) {
      const cur = await readOrNull(a, blobPath);
      if (cur && isGroupIndex(cur)) {
        if (groupIdOf(cur) !== groupId) return;
        if (await a.exists(tmp)) return;
        await a.rename(blobPath, tmp);
      }
    }
    if (!(await a.exists(blobPath))) await a.rename(parked, blobPath);
    const now = await readOrNull(a, blobPath);
    if (now && isEncryptedStash(now) && !(await a.exists(parked))) await discardTmp(a, tmp, groupId);
  };
  try {
    // 0.643.0: the temporary index must still be this split's before it's
    // renamed onto the path (another device's, synced over it, never is).
    const tNow = await readOrNull(a, tmp);
    if (!tNow || groupIdOf(tNow) !== groupId) throw new Error("its new copy was replaced meanwhile (another device?)");
    await a.rename(tmp, blobPath);
    const back = await readLockedEntries(a, blobPath, dek);
    const names = Object.keys(entries);
    if (back.damaged.length || !back.split || Object.keys(back.entries).length !== names.length
      || names.some((n) => !back.entries[n] || !sameBytes(back.entries[n], entries[n]))) {
      throw new Error("the split copy didn't read back the same");
    }
  } catch (e) {
    try { await putBack(); } catch { /* both copies are kept; reported below */ }
    return { outcome: "failed", detail: (e as Error).message };
  }
  return { outcome: "done", parkedAt: parked };
}

/** Is this parked `.stashold` an old one-file bundle that "Split into separate
 *  files" put there (removable once the split is done), as opposed to a split
 *  subtree parked after an unlock that couldn't read every part (kept)? */
export function isParkedOneFileBundle(bytes: Uint8Array): boolean { return isEncryptedStash(bytes); }

/** 0.636.0 (blind review round 4): the entries a partial unlock must hold
 *  back so nothing is restored in pieces: the unread ones, plus a note's
 *  companions with the note (`manifest.companions`, paired by note stem) and an
 *  attachment's companions with the attachment (`attachmentCompanions`), in
 *  both directions, until nothing more is added. (The importer only re-pairs a
 *  companion with a note or attachment in the SAME import; alone it would be
 *  dropped.) Pure.
 *
 *  0.642.0 (D, group 2b), `holdUnclaimed`: an unread NOTE's own attachments
 *  can't be known (its text didn't open), so when a note is unread, every
 *  attachment that no note being restored names is held back with it (and
 *  its companions); one a restored note names still comes back. The caller
 *  passes it only for a group as locked, not for a remainder (`GroupIndex.
 *  remainder`): held back once, they're released by the next partial unlock
 *  rather than kept waiting for a note that may never open. */
export function holdBackSet(names: readonly string[], manifestBytes: Uint8Array | undefined, unread: readonly string[], readEntries?: Record<string, Uint8Array>, holdUnclaimed = false): Set<string> {
  const held = new Set(unread);
  // Round 5: a held-back attachment also holds back every READ note that
  // names it, so the importer links the two in one go (alone, a renamed
  // attachment would leave the note pointing at another file). One way only:
  // an unread note's attachments can't be known.
  const noteTexts: [string, string][] = [];
  if (readEntries) {
    const td = new TextDecoder();
    for (const [n, b] of Object.entries(readEntries)) if (n.startsWith("notes/")) { try { noteTexts.push([n, td.decode(b)]); } catch { /* skip */ } }
  }
  const holdNotesNaming = (): boolean => {
    let added = false;
    for (const h of [...held]) {
      if (!h.startsWith("attachments/")) continue;
      const att = h.slice("attachments/".length);
      for (const [n, text] of noteTexts) if (!held.has(n) && text.includes(att)) { held.add(n); added = true; }
    }
    return added;
  };
  let m: { companions?: { i: number; noteStem: string }[]; attachmentCompanions?: { i: number; attName: string }[] } = {};
  try { if (manifestBytes) m = JSON.parse(new TextDecoder().decode(manifestBytes)) as typeof m; } catch { /* no pairing info */ }
  const pairs: [string, string][] = [];
  for (const c of Array.isArray(m.companions) ? m.companions : []) pairs.push([`companions/${c.i}`, `notes/${String(c.noteStem)}.md`]);
  for (const c of Array.isArray(m.attachmentCompanions) ? m.attachmentCompanions : []) pairs.push([`companions/${c.i}`, `attachments/${String(c.attName)}`]);
  const known = new Set(names);
  // Group 2b: attachments no note being restored names, held while a note is
  // unread. Re-run each pass: holding a note back can leave one unclaimed.
  const unreadNote = holdUnclaimed && unread.some((n) => n.startsWith("notes/"));
  const holdUnclaimedAttachments = (): boolean => {
    if (!unreadNote) return false;
    let added = false;
    for (const n of names) {
      if (!n.startsWith("attachments/") || held.has(n)) continue;
      const att = n.slice("attachments/".length);
      if (noteTexts.some(([note, text]) => !held.has(note) && text.includes(att))) continue;
      held.add(n); added = true;
    }
    return added;
  };
  for (let changed = true; changed;) {
    changed = holdNotesNaming();
    if (holdUnclaimedAttachments()) changed = true;
    for (const [x, y] of pairs) {
      if (!known.has(x) || !known.has(y)) continue;
      if (held.has(x) !== held.has(y)) { held.add(x); held.add(y); changed = true; }
    }
  }
  return held;
}

/** 0.643.0 (D, group 3): what a group holds, independent of where and how it
 *  was split (group id, part numbers): each entry's name, size and SHA-256,
 *  sorted. Two indexes with the same signature hold the same notes. Pure. */
export function groupSignature(index: GroupIndex): string {
  return index.entries.map((e) => `${e.name}\u0000${e.size}\u0000${e.sha256}`).sort().join("\u0001");
}

/** 0.643.0: locked notes stored twice: two devices split the same one-file
 *  group at once and both copies arrived (one under a sync conflict name).
 *  Both open and hold the same notes; unlocking both would bring them back
 *  twice. Returns each set of paths (2+) sharing a signature, paths sorted.
 *  Pure. */
export function findStoredTwice(items: readonly { path: string; signature: string }[]): string[][] {
  const by = new Map<string, string[]>();
  for (const it of items) by.set(it.signature, [...(by.get(it.signature) ?? []), it.path]);
  return [...by.values()].filter((ps) => ps.length > 1).map((ps) => [...ps].sort()).sort((x, y) => x[0].localeCompare(y[0]));
}
