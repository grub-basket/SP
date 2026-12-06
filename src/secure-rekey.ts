// 0.635.0: secure folders step 7, "Replace key", the re-encrypt (design §4
// steps 2–4). Pure: no `obsidian` import; the vault comes in as RekeyDeps
// (src/secure-rekey-io.ts for the app, a fake in
// scripts/tests/secure-rekey.test.ts), so the order of every step is tested.
//
// After EncryptionService.replaceSecureFolderKey wrote the new key file (which
// carries every older key, so nothing stops opening at any point), each sealed
// file of the folder is gone through, ONE AT A TIME (memory stays at about
// three copies of one file):
//   1. read it; its plain prefix says which key sealed it. Already the
//      current key → nothing to do. A key outside the ring → left alone,
//      counted (it never opened here either);
//   2. open it with the ring (secureKeyFor picks the key); damaged → left;
//   3. copy its bytes, unchanged, into `<folder>/_old-key/<old key id>/`
//      under the same relative path, and read the copy back;
//   4. seal the same note or file with the current key and open THAT in
//      memory, checking it gives back exactly what was read;
//   5. read the file again: changed since step 1 (another device's save
//      arriving) → skipped, retried by the next run;
//   6. put the new bytes in place (staged, read back; the old bytes put back
//      if that fails).
// At every moment each file opens with one of the keys the new key carries.
// The to-do list is simply every file whose prefix names an older key, so a
// stopped or interrupted run is continued by running again.
import {
  decodeSecureNote, encodeSecureNote, parseSecureFile, secureKeyFor, secureNoteIdFromPath,
  SECURE_TRASH_DIR, type SecureKey,
} from "./secure-note-format";
import {
  decodeSecureFile, encodeSecureFile, inspectSecureFile, secureFileIdFromPath, SECURE_FILES_DIR,
} from "./secure-file-format";

/** The reserved subfolder of a secure folder that keeps the old copies (and
 *  the old key file) after Replace key, one subfolder per old key, until
 *  "Remove the old copy". */
export const SECURE_OLD_KEY_DIR = "_old-key";
/** The parked copy of the old key file, inside `_old-key/<old key id>/`.
 *  Not a name the keystore looks for, so it's never read as a folder key. */
export const OLD_KEY_FILE_NAME = "folder-key.json";

const clean = (p: string): string => (p ?? "").replace(/^\/+|\/+$/g, "");

/** A folder-safe name for a key id inside `_old-key/`. Key ids come from key
 *  files, which anyone with write access could fill with anything ("../x");
 *  only letters, digits, `_` and `-` survive. */
export function oldKeyDirName(keyId: string): string {
  const s = (keyId ?? "").replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  return s || "key";
}
/** `<folder>/_old-key/<old key id>`. */
export function oldKeyDir(folder: string, keyId: string): string {
  const f = clean(folder);
  return `${f ? `${f}/` : ""}${SECURE_OLD_KEY_DIR}/${oldKeyDirName(keyId)}`;
}

/** The secure folder a path inside its `_old-key/` belongs to, or null. The
 *  shapes the re-encrypt writes: `<f>/_old-key/<k>/<file>` and
 *  `<f>/_old-key/<k>/_trash|_attachments/<file>`. For the sealed-file count
 *  (a copy there counts for its secure folder, never makes `_old-key/<k>` a
 *  secure folder of its own). */
export function secureOldKeyOwner(path: string): string | null {
  const parts = clean(path).split("/");
  for (let i = parts.length - 3; i >= 1; i--) {
    if (parts[i] !== SECURE_OLD_KEY_DIR) continue;
    const rest = parts.length - i;
    if (rest === 3 || (rest === 4 && (parts[i + 2] === SECURE_TRASH_DIR || parts[i + 2] === SECURE_FILES_DIR))) {
      return parts.slice(0, i).join("/");
    }
  }
  return null;
}

/** True if `path` is `<folder>/_old-key` or inside it. */
export function inOldKeyDir(folder: string, path: string): boolean {
  const base = `${clean(folder)}/${SECURE_OLD_KEY_DIR}`;
  const p = clean(path);
  return p === base || p.startsWith(`${base}/`);
}

export type RekeyKind = "note" | "file";
/** One sealed file to go through. `rel`: its path inside the folder. */
export interface RekeyItem { path: string; rel: string; kind: RekeyKind }

/** The files the re-encrypt goes through, from the four listings (paths
 *  directly in `<folder>`, `_trash/`, `_attachments/`, and the trash's
 *  files). Anything outside those places, or with the wrong extension, is
 *  left out. */
export function rekeyItems(folder: string, lists: { notes: readonly string[]; trashNotes: readonly string[]; files: readonly string[]; trashFiles: readonly string[] }): RekeyItem[] {
  const f = clean(folder);
  const out: RekeyItem[] = [];
  const add = (paths: readonly string[], dir: string, ext: string, kind: RekeyKind): void => {
    const base = dir ? `${f}/${dir}` : f;
    for (const p of paths) {
      const i = p.lastIndexOf("/");
      const name = p.slice(i + 1);
      if (p.slice(0, i) !== base || name.startsWith(".") || !name.endsWith(ext)) continue;
      out.push({ path: p, rel: dir ? `${dir}/${name}` : name, kind });
    }
  };
  add(lists.notes, "", ".stashsec", "note");
  add(lists.trashNotes, SECURE_TRASH_DIR, ".stashsec", "note");
  add(lists.files, SECURE_FILES_DIR, ".stashatt", "file");
  add(lists.trashFiles, SECURE_TRASH_DIR, ".stashatt", "file");
  return out;
}

/** What the re-encrypt needs from the vault. */
export interface RekeyDeps {
  /** The file's bytes, or null when it isn't there. */
  read(path: string): Promise<Uint8Array | null>;
  exists(path: string): Promise<boolean>;
  /** Write `bytes` as a NEW file at `path` (making its folders), read it back
   *  and throw unless exactly those bytes are there. Never replaces a file. */
  keep(path: string, bytes: Uint8Array): Promise<void>;
  /** Put `next` at `path`, where `prev` is now: staged, read back; when that
   *  fails, `prev` is put back. Throws when `next` isn't there afterwards.
   *  `fromBackup` (review round 2): `next` was made from the file's hidden
   *  `.bak`, the only good version on disk: that backup must not be written
   *  over (with the damaged `prev`) nor dropped unless `next` is in place. */
  replace(path: string, next: Uint8Array, prev: Uint8Array, opts?: { fromBackup?: boolean }): Promise<void>;
}

export type RekeyOutcome =
  | "done"        // re-sealed with the current key, old copy kept
  | "current"     // already sealed with the current key
  | "gone"        // not there any more
  | "changed"     // changed while it was being re-sealed; the next run retries
  | "other-key"   // sealed with a key outside the ring; left as it is
  | "damaged"     // won't open; left as it is
  | "failed";     // a write or check failed; left as it was

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));
}

/** Where the old copy of `item` (sealed with `keyId`) goes: its relative path
 *  under `_old-key/<keyId>/`, or a numbered sibling (`name~2.ext`, …) when a
 *  different old copy is already there (a later run after another device
 *  wrote the file with the old key again). Returns the path whose copy holds
 *  exactly `bytes`, writing it if needed. */
async function keepOldCopy(folder: string, keyId: string, item: RekeyItem, bytes: Uint8Array, deps: RekeyDeps): Promise<string> {
  const dir = oldKeyDir(folder, keyId);
  const slash = item.rel.lastIndexOf("/");
  const sub = slash >= 0 ? item.rel.slice(0, slash + 1) : "";
  const name = item.rel.slice(slash + 1);
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 1; n <= 50; n++) {
    const path = `${dir}/${sub}${n === 1 ? name : `${stem}~${n}${ext}`}`;
    if (!(await deps.exists(path))) { await deps.keep(path, bytes); return path; }
    const there = await deps.read(path);
    if (there && same(there, bytes)) return path;
  }
  throw new Error("too many old copies of this file");
}

/** `.<name>.bak` next to `path`: the backup the note store keeps while it
 *  saves, and the one secure-rekey-io.ts keeps while it re-seals (a write cut
 *  short leaves the old bytes there). */
export function rekeyBackupPath(path: string): string {
  const i = path.lastIndexOf("/");
  return `${i >= 0 ? path.slice(0, i + 1) : ""}.${path.slice(i + 1)}.bak`;
}

type Resealed =
  | { kind: "ok"; keyId: string; b1: Uint8Array }
  | { kind: "current" | "other-key" | "damaged" | "failed"; detail?: string };

/** Open `src` (a note's or a file's bytes) with the ring and seal the same
 *  content with the CURRENT key only, checked by opening it again in memory.
 *  Writes nothing. */
async function resealFrom(item: RekeyItem, src: Uint8Array, key: SecureKey): Promise<Resealed> {
  // Seal with the current key only (never let a ring slip into a write).
  const current: SecureKey = { keyId: key.keyId, dek: key.dek };
  if (item.kind === "note") {
    const p = parseSecureFile(src);
    if (!p.ok) return { kind: "damaged", detail: p.reason };
    const keyId = p.value.prefix.keyId;
    if (keyId === key.keyId) return { kind: "current" };
    if (!secureKeyFor(key, keyId)) return { kind: "other-key" };
    // A sync conflict copy's name isn't a note id: re-sealed as it is,
    // without the name check (it was listed as a problem before and stays one).
    const named = secureNoteIdFromPath(item.path);
    const r = await decodeSecureNote(src, key, named === null ? {} : { expectedNoteId: named });
    if (!r.ok) return { kind: "damaged", detail: r.reason };
    const b1 = await encodeSecureNote({ header: r.value.header, body: r.value.body, extensions: r.value.prefix.extensions }, current);
    const check = await decodeSecureNote(b1, current, { expectedNoteId: r.value.prefix.noteId });
    const enc = new TextEncoder();
    if (!check.ok || check.value.prefix.keyId !== key.keyId
      || JSON.stringify(check.value.header) !== JSON.stringify(r.value.header)
      || !same(enc.encode(check.value.body), enc.encode(r.value.body))) {
      return { kind: "failed", detail: "the re-sealed note didn't open back to the same note" };
    }
    return { kind: "ok", keyId, b1 };
  }
  const p = inspectSecureFile(src);
  if (!p.ok) return { kind: "damaged", detail: p.reason };
  const keyId = p.value.keyId;
  if (keyId === key.keyId) return { kind: "current" };
  if (!secureKeyFor(key, keyId)) return { kind: "other-key" };
  // As for notes (review round 1): a sync conflict copy's name isn't a file
  // id, so it's re-sealed without the name check rather than left behind.
  const namedFile = secureFileIdFromPath(item.path);
  const r = await decodeSecureFile(src, key, namedFile === null ? {} : { expectedFileId: namedFile });
  if (!r.ok) return { kind: "damaged", detail: r.reason };
  // A file can be 100 MB: keep only a hash of its bytes for the check, not
  // a second copy.
  const info = r.value.info;
  const want = await sha256(r.value.data);
  const b1 = await encodeSecureFile(info, r.value.data, current);
  const check = await decodeSecureFile(b1, current, { expectedFileId: info.id });
  if (!check.ok || JSON.stringify(check.value.info) !== JSON.stringify(info) || !same(await sha256(check.value.data), want)) {
    return { kind: "failed", detail: "the re-sealed file didn't open back to the same file" };
  }
  return { kind: "ok", keyId, b1 };
}

/** Go through one file (the steps at the top of this module). Never throws:
 *  every problem is an outcome, and a "failed" one leaves the file as it was.
 *  Review round 1: a file that won't open but whose hidden backup holds an
 *  older-key version that does (a re-seal or a save cut short by a crash) is
 *  re-sealed from the backup, and the backup's bytes are the old copy kept. */
export async function rekeyOne(folder: string, item: RekeyItem, key: SecureKey, deps: RekeyDeps): Promise<{ outcome: RekeyOutcome; detail?: string }> {
  try {
    const b0 = await deps.read(item.path);
    if (!b0) return { outcome: "gone" };
    let src = b0;
    let r = await resealFrom(item, b0, key);
    if (r.kind === "damaged") {
      const bb = await deps.read(rekeyBackupPath(item.path));
      if (bb) {
        const rb = await resealFrom(item, bb, key);
        if (rb.kind === "ok") { src = bb; r = rb; }
      }
    }
    if (r.kind !== "ok") return { outcome: r.kind, detail: r.detail };
    // The old version, unchanged, verified on disk BEFORE anything is
    // overwritten.
    await keepOldCopy(folder, r.keyId, item, src, deps);
    return await putInPlace(item, b0, r.b1, deps, src !== b0);
  } catch (e) {
    return { outcome: "failed", detail: (e as Error)?.message || "error" };
  }
}

async function putInPlace(item: RekeyItem, b0: Uint8Array, b1: Uint8Array, deps: RekeyDeps, fromBackup: boolean): Promise<{ outcome: RekeyOutcome; detail?: string }> {
  const now = await deps.read(item.path);
  if (!now) return { outcome: "gone" };
  if (!same(now, b0)) return { outcome: "changed" };
  await deps.replace(item.path, b1, b0, fromBackup ? { fromBackup: true } : undefined);
  return { outcome: "done" };
}

export interface RekeyReport {
  /** Files looked at so far / to look at. */
  seen: number;
  total: number;
  counts: Record<RekeyOutcome, number>;
  /** True when the run ended early (shouldStop). */
  stopped: boolean;
}

/** Files that still need a later run: changed meanwhile, or failed. Damaged
 *  and other-key files are left for good (they never opened here). */
export function rekeyLeft(r: RekeyReport): number {
  return r.counts.changed + r.counts.failed;
}

/** Go through `items` one at a time. `shouldStop` is asked before each file
 *  (the person pressed Stop, or the folder locked). */
export async function runRekey(
  folder: string, items: readonly RekeyItem[], key: SecureKey, deps: RekeyDeps,
  opts: { shouldStop?: () => boolean; onProgress?: (r: RekeyReport) => void } = {},
): Promise<RekeyReport> {
  const counts: Record<RekeyOutcome, number> = { done: 0, current: 0, gone: 0, changed: 0, "other-key": 0, damaged: 0, failed: 0 };
  const report: RekeyReport = { seen: 0, total: items.length, counts, stopped: false };
  for (const item of items) {
    if (opts.shouldStop?.()) { report.stopped = true; break; }
    const { outcome } = await rekeyOne(folder, item, key, deps);
    counts[outcome]++;
    // Kinds and counts only: never a path, a title, a key id or an error
    // message (which can carry a path) in a log.
    if (outcome === "failed") console.warn(`[Stashpad] re-encrypting a ${item.kind} in a secure folder failed; it was left as it was.`);
    report.seen++;
    opts.onProgress?.(report);
  }
  return report;
}
