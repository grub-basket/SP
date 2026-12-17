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
//
// A damaged file (0.682.0, RL-6): empty, cut short or half rewritten, it may be
// another device's version still syncing in. The first run that finds it only
// keeps this device's older copy in `_old-key/` and leaves the file. A later
// run that finds it unchanged puts the older copy back and keeps the damaged
// bytes ("… (conflicted copy, damaged)"); one that finds the whole newer
// version keeps the older one as a note of its own ("… (conflicted copy
// 2026-12-16)"). Neither version is dropped.
import {
  decodeSecureNote, encodeSecureNote, parseSecureFile, secureKeyFor, secureNoteIdFromPath,
  SECURE_TRASH_DIR, type SecureKey,
} from "./secure-note-format";
import {
  decodeSecureFile, encodeSecureFile, inspectSecureFile, secureFileIdFromPath, SECURE_FILES_DIR,
} from "./secure-file-format";
import { isBackupReason } from "./secure-note-store";
import { sealConflictCopy } from "./secure-conflict-note";
import type { RekeyWaits } from "./secure-rekey-waits";

/** The reserved subfolder of a secure folder that keeps the old copies (and
 *  the old key file) after Replace key, one subfolder per old key, until
 *  "Remove the old copy". */
export const SECURE_OLD_KEY_DIR = "_old-key";
/** The parked copy of the old key file, inside `_old-key/<old key id>/`.
 *  Not a name the keystore looks for, so it's never read as a folder key. */
export const OLD_KEY_FILE_NAME = "folder-key.json";
/** 0.648.0 (review round 1): `folder-key.json` or the numbered names
 *  parkOldKey uses when that one is taken (`folder-key~2.json` … `~50`). */
export function isParkedKeyFileName(name: string): boolean {
  return name === OLD_KEY_FILE_NAME || /^folder-key~([2-9]|[1-4]\d|50)\.json$/.test(name);
}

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
  /** Confirming round 5 (e), 0.648.15: write `bytes` straight over `path`,
   *  where `prev` (a file cut short) is now, as the note store's own repair
   *  puts a staged copy in place. "changed" when `path` no longer holds
   *  `prev` (nothing written); "failed" when the write or its read-back
   *  failed (the cut-short file may be cut differently now; the staged copy,
   *  untouched, still stands for it). Never stages, never touches `.tmp`. */
  place(path: string, bytes: Uint8Array, prev: Uint8Array): Promise<"placed" | "changed" | "failed">;
  /** Confirming round 6 (e), 0.648.16: true when `replace` wrote `path`
   *  this run, naming `saveId`, and that write broke off with the old bytes
   *  not put back: a note cut short naming it is this device's own re-seal,
   *  not another device's version arriving (as the note store's own
   *  broken-off saves). In memory only; absent = none. */
  ownCutShort?(path: string, saveId: string): boolean;
  /** 0.661.3: remove the hidden `.bak` next to `path`, if it still holds
   *  exactly `bytes` (clearOldKeyBackup). Absent = never removed. */
  dropBackup?(path: string, bytes: Uint8Array): Promise<void>;
  /** 0.682.2: remove a file of the old copy, if it still holds exactly `bytes`
   *  (unmarkOlder). Absent = never removed. */
  dropKept?(path: string, bytes: Uint8Array): Promise<void>;
}

/** The file is damaged but names the very version `older` holds whole: nothing
 *  newer can be arriving. Notes only (an attached file names no version). */
function namesSameVersion(item: RekeyItem, b0: Uint8Array, older: Uint8Array): boolean {
  if (item.kind !== "note") return false;
  const p = parseSecureFile(b0), q = parseSecureFile(older);
  const named = p.ok ? p.value.prefix.saveId : p.prefix?.saveId ?? null;
  return named !== null && q.ok && q.value.prefix.saveId === named;
}

/** The version a note file that was cut short names; null when it names none,
 *  isn't cut short, or isn't a note. */
function cutShortSaveId(item: RekeyItem, b0: Uint8Array): string | null {
  if (item.kind !== "note") return null;
  const p = parseSecureFile(b0);
  // 0.661.1: "malformed" too, as the store: a rewrite in place that doesn't
  // empty the file first leaves the old version's tail until it's done.
  if (p.ok || (p.reason !== "truncated" && p.reason !== "malformed")) return null;
  return p.prefix?.saveId ?? null;
}

/** The name a version that couldn't stay in place is kept under in the old
 *  copy: `<name> (conflicted copy, damaged)<ext>`, or without "damaged" for a
 *  whole one. 0.682.0: was `<name>.damaged<ext>`. */
export function keptConflictName(name: string, damaged = true): string {
  const dot = name.lastIndexOf(".");
  const mark = damaged ? " (conflicted copy, damaged)" : " (conflicted copy)";
  return dot > 0 ? `${name.slice(0, dot)}${mark}${name.slice(dot)}` : `${name}${mark}`;
}
function conflictItem(item: RekeyItem, damaged = true): RekeyItem {
  const cut = item.rel.lastIndexOf("/") + 1;
  return { ...item, rel: item.rel.slice(0, cut) + keptConflictName(item.rel.slice(cut), damaged) };
}
/** Fix review 7: a path in the old copy that is such a kept version.
 *  A "restored" file isn't recorded anywhere else, and on a later run it
 *  opens (it's counted as current), so the old copy's own files are what
 *  tell Replace key and "Remove the old copy" that it holds the only copy of
 *  a damaged, possibly newer, version. */
export function isKeptConflictPath(path: string): boolean {
  // Fix review 8: and the numbered names keepOldCopy picks when the name is
  // taken (`abc.damaged~2.stashsec`; `noext~2.damaged` already ends so).
  return /(\.damaged| \(conflicted copy(, damaged)?\))(~\d+)?(\.[^./]*)?$/.test(path.slice(path.lastIndexOf("/") + 1));
}

/** Why a damaged file is left for a later run (counted in the report). */
const REKEY_ARRIVING = "another version of this file may still be arriving";

export type RekeyOutcome =
  | "done"        // re-sealed with the current key, old copy kept
  | "restored"    // confirming round (g): the file was damaged and was re-sealed
                  // from its backup (an earlier version); the damaged bytes are
                  // kept in the old copy (keptConflictName)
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

/** Confirming round 4 (e), 0.648.13: `.<name>.tmp` next to `path`, the
 *  staged copy the note store (and secure-rekey-io.ts) writes before it
 *  replaces a file. */
export function rekeyStagingPath(path: string): string {
  const i = path.lastIndexOf("/");
  return `${i >= 0 ? path.slice(0, i + 1) : ""}.${path.slice(i + 1)}.tmp`;
}

/** Confirming round 4 (e), 0.648.13: the staged copy that stands for a note
 *  file cut short, by the note store's own read rule (readWith): the file
 *  ends early (truncated) and the staged copy is this note, whole in shape,
 *  and names the version the file names, or the file names none. `whole`:
 *  the file names that version, so the staged copy IS it (the store answers
 *  it as the file); otherwise it only stands in (the store shows it as a
 *  stand-in, like the backup). Null when nothing stands in. */
async function stagedStandIn(item: RekeyItem, b0: Uint8Array, deps: RekeyDeps): Promise<{ bytes: Uint8Array; whole: boolean } | "unreadable" | null> {
  if (item.kind !== "note") return null;
  const p = parseSecureFile(b0);
  if (p.ok || p.reason !== "truncated") return null;
  const named = p.prefix?.saveId ?? null;
  const staged = await deps.read(rekeyStagingPath(item.path));
  if (!staged) return null;
  const q = parseSecureFile(staged);
  // 0.661.2: in a format this version can't read: it may be the only copy of
  // a newer version, so nothing is staged over it.
  if (!q.ok && named === null && !isBackupReason(q.reason)) return "unreadable";
  if (!q.ok || q.value.prefix.noteId !== secureNoteIdFromPath(item.path)) return null;
  if (named !== null && q.value.prefix.saveId !== named) return null;
  return { bytes: staged, whole: named !== null };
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
  | { kind: "current" | "other-key" | "damaged" | "failed"; detail?: string; keyId?: string };

/** Open `src` (a note's or a file's bytes) with the ring and seal the same
 *  content with the CURRENT key only, checked by opening it again in memory.
 *  Writes nothing. `keyId` when it isn't ok: the key it names, if it still
 *  names one. Also how "Open the old copy" moves files to another key. */
export async function resealFrom(item: RekeyItem, src: Uint8Array, key: SecureKey): Promise<Resealed> {
  // Seal with the current key only (never let a ring slip into a write).
  const current: SecureKey = { keyId: key.keyId, dek: key.dek };
  if (item.kind === "note") {
    const p = parseSecureFile(src);
    if (!p.ok) return { kind: "damaged", detail: p.reason, keyId: p.prefix?.keyId };
    const keyId = p.value.prefix.keyId;
    if (keyId === key.keyId) return { kind: "current" };
    if (!secureKeyFor(key, keyId)) return { kind: "other-key", keyId };
    // A sync conflict copy's name isn't a note id: re-sealed as it is,
    // without the name check (it was listed as a problem before and stays one).
    const named = secureNoteIdFromPath(item.path);
    const r = await decodeSecureNote(src, key, named === null ? {} : { expectedNoteId: named });
    if (!r.ok) return { kind: "damaged", detail: r.reason, keyId };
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
  if (!secureKeyFor(key, keyId)) return { kind: "other-key", keyId };
  // As for notes (review round 1): a sync conflict copy's name isn't a file
  // id, so it's re-sealed without the name check rather than left behind.
  const namedFile = secureFileIdFromPath(item.path);
  const r = await decodeSecureFile(src, key, namedFile === null ? {} : { expectedFileId: namedFile });
  if (!r.ok) return { kind: "damaged", detail: r.reason, keyId };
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

/** 0.661.3: a note already on the current key can still have a hidden backup
 *  on an older one (kept by an earlier run while another device's version was
 *  arriving). It stayed readable with the replaced key until the note's next
 *  save. Once the note itself opens, the backup joins the old copies and
 *  goes. Best effort; the next run looks again. */
async function clearOldKeyBackup(folder: string, item: RekeyItem, b0: Uint8Array, key: SecureKey, deps: RekeyDeps): Promise<void> {
  if (!deps.dropBackup) return;
  try {
    const bak = await deps.read(rekeyBackupPath(item.path));
    if (!bak) return;
    // 0.675.0: attachments and sync conflict copies too. A conflict copy isn't
    // named by its id: the file itself says which note it is.
    let bakKey: string;
    let opens: () => Promise<boolean>;
    if (item.kind === "note") {
      const p = parseSecureFile(bak), cur = parseSecureFile(b0);
      if (!p.ok || !cur.ok) return;
      const id = secureNoteIdFromPath(item.path) ?? cur.value.prefix.noteId;
      if (p.value.prefix.noteId !== id) return;
      bakKey = p.value.prefix.keyId;
      opens = async () => (await decodeSecureNote(b0, key, { expectedNoteId: id })).ok;
    } else {
      const p = inspectSecureFile(bak);
      if (!p.ok) return;
      const id = secureFileIdFromPath(item.path);
      bakKey = p.value.keyId;
      opens = async () => (await decodeSecureFile(b0, key, id === null ? {} : { expectedFileId: id })).ok;
    }
    if (bakKey === key.keyId || !secureKeyFor(key, bakKey) || !(await opens())) return;
    await keepOldCopy(folder, bakKey, item, bak, deps);
    await deps.dropBackup(item.path, bak);
  } catch { /* left for the next run */ }
}

/** Go through one file (the steps at the top of this module). Never throws:
 *  every problem is an outcome, and a "failed" one leaves the file as it was.
 *  Review round 1: a file that won't open but whose hidden backup holds an
 *  older-key version that does (a re-seal or a save cut short by a crash) is
 *  re-sealed from the backup, and the backup's bytes are the old copy kept. */
export async function rekeyOne(folder: string, item: RekeyItem, key: SecureKey, deps: RekeyDeps, waits: RekeyWaits): Promise<{ outcome: RekeyOutcome; detail?: string; copied?: boolean }> {
  let copied = false;
  /** Repairing `b0` from `older` waits one round (see the top); true: wait. */
  const mustWait = async (b0: Uint8Array, older: Uint8Array, keyId: string): Promise<boolean> => {
    if (await waits.unchanged(item.rel, b0)) return false;
    const kept = await keepOldCopy(folder, keyId, conflictItem(item, false), older, deps);
    await keepStaged(folder, keyId, item, older, key, deps);
    await waits.wait(item.rel, b0, kept.slice(clean(folder).length + 1));
    return true;
  };
  try {
    let b0 = await deps.read(item.path);
    if (!b0) return { outcome: "gone" };
    let src = b0;
    let r = await resealFrom(item, b0, key);
    // 0.682.1: a file being waited for counts as there once it OPENS: one of
    // its full length can still be missing its end.
    const waited = await waits.olderOf(item.rel);
    if (r.kind === "current" && waited !== null) {
      const why = await wontOpen(item, b0, key);
      if (why) r = { kind: "damaged", detail: why };
    }
    /** The staged copy was put in place as a stand-in (the cut-short file
     *  named no version): the note now holds an earlier version. */
    let restoredFromStaged = false;
    // 0.655.1 (pair e, round 7): only real damage is answered from the staged
    // copy or the backup, as the note store does (BACKUP_REASONS). A newer
    // format, an unknown critical extension or a name mismatch is a file this
    // version can't read; restoring the backup would put an older version
    // over another device's newer one. Left as it is, reported "damaged".
    const repairable = r.kind === "damaged" && isBackupReason(r.detail);
    if (r.kind === "ok" || r.kind === "current") copied = await keepBeside(folder, item, b0, key, deps, waits);
    if (repairable) {
      // Confirming round 4 (e), 0.648.13: first the staged copy that stands
      // for the cut-short file (as the store reads it): a save cut short in
      // its first bytes leaves the newest version only there, and the backup
      // holds the one before. Re-sealing from the backup and staging over the
      // `.tmp` destroyed that version. Already sealed with this key (a re-seal
      // or a later save cut short): nothing to re-seal, and the older backup
      // must not replace it.
      // Confirming round 5 (e), 0.648.15: the staged copy is first put in
      // place, as the store's own repair does, and the note is then re-sealed
      // from that whole file like any other. Re-sealing straight from it
      // staged the new bytes over that `.tmp` (the only whole copy): killed
      // after that, the new bytes (a new save id) no longer stood for the
      // cut-short file and the store showed the older backup; and a write in
      // place that broke off, with the old bytes put back, then removed the
      // `.tmp`. Either way the note went back to its older text.
      const staged = await stagedStandIn(item, b0, deps);
      if (staged === "unreadable") return { outcome: "damaged", detail: "a newer copy next to it can't be read by this version of Stashpad" };
      if (staged) {
        const rs = await resealFrom(item, staged.bytes, key);
        if (rs.kind === "current") {
          if (waited !== null) await waits.done(item.rel);
          return { outcome: "current" };
        }
        // 0.661.1: whole, but it can't be re-sealed here (another device's
        // key, or the check failed): it stays. Going on to the backup staged
        // over it, and it may be the only copy of its version.
        if (rs.kind === "other-key" || rs.kind === "failed") return { outcome: rs.kind, detail: rs.detail };
        if (rs.kind === "ok") {
          // A file cut short before naming any version may be a newer save cut
          // short: kept as the damaged copy (as from the backup) first.
          if (!staged.whole) {
            if (await mustWait(b0, staged.bytes, rs.keyId)) return { outcome: "changed", detail: REKEY_ARRIVING };
            if (b0.length) await keepOldCopy(folder, rs.keyId, conflictItem(item), b0, deps);
          }
          const placed = await deps.place(item.path, staged.bytes, b0);
          if (placed === "changed") return { outcome: "changed" };
          if (placed === "failed") return { outcome: "failed", detail: "couldn't put the staged copy in place" };
          b0 = staged.bytes; src = b0; r = rs; restoredFromStaged = !staged.whole;
        }
      }
    }
    // 0.671.0: this run's own re-seal that broke off: the backup is what it was
    // made from, so nothing is lost or put back to an earlier text.
    const cutId = cutShortSaveId(item, b0);
    const own = cutId !== null && (deps.ownCutShort?.(item.path, cutId) ?? false);
    if (repairable && r.kind === "damaged") {
      // 0.682.1: or the older copy kept when the wait began (the backup can be
      // gone: the note was whole in between).
      const bb = await deps.read(rekeyBackupPath(item.path)) ?? (waited !== null ? await readOlder(clean(folder), waited, deps) : null);
      if (bb) {
        const rb = await resealFrom(item, bb, key);
        if (rb.kind === "ok") {
          // Confirming round 6 (e), 0.648.16: never at once over a version that
          // may still be arriving.
          if (!own && !namesSameVersion(item, b0, bb) && await mustWait(b0, bb, rb.keyId)) return { outcome: "changed", detail: REKEY_ARRIVING };
          src = bb; r = rb;
        }
      }
    }
    if (r.kind === "current") await clearOldKeyBackup(folder, item, b0, key, deps);
    if (r.kind !== "ok") {
      // Left as it is for good: the older version stays marked in the old copy.
      if (waited !== null && (r.kind === "damaged" || r.kind === "other-key")) await waits.done(item.rel);
      return { outcome: r.kind, detail: r.detail, copied };
    }
    // The old version, unchanged, verified on disk BEFORE anything is
    // overwritten.
    await keepOldCopy(folder, r.keyId, item, src, deps);
    await keepStaged(folder, r.keyId, item, src, key, deps);
    // Round 2 (g): re-sealed from the backup, the damaged file itself is kept
    // too (keptConflictName, next to that copy). The first screen promises
    // a copy of each file as it was, and the damage can be a newer edit cut
    // short by sync that only these bytes still hold. Not kept = not changed.
    // From a staged copy, the damaged file was kept above (when it named no
    // version) before the staged copy was put in place.
    // An empty file holds nothing to keep.
    if (src !== b0 && !own && b0.length) await keepOldCopy(folder, r.keyId, conflictItem(item), b0, deps);
    const res = await putInPlace(item, b0, r.b1, deps, src !== b0, restoredFromStaged ? "restored" : own ? "done" : undefined);
    if (res.outcome !== "changed" && res.outcome !== "gone") {
      if (waited !== null && (res.outcome === "restored" || res.outcome === "done")) {
        const older = await readOlder(clean(folder), waited, deps);
        if (older && same(older, src)) await unmarkOlder(clean(folder), waited, deps);
      }
      await waits.done(item.rel);
    }
    return { ...res, copied };
  } catch (e) {
    return { outcome: "failed", detail: (e as Error)?.message || "error", copied };
  }
}

/** 0.682.1: the version staged next to the note (`.tmp`), kept in the old copy
 *  before anything is staged over it, unless it says the same as `src`. It can
 *  be the only copy of a version (the store leaves another version's there). */
async function keepStaged(folder: string, keyId: string, item: RekeyItem, src: Uint8Array, key: SecureKey, deps: RekeyDeps): Promise<void> {
  if (item.kind !== "note") return;
  const left = await deps.read(rekeyStagingPath(item.path));
  if (!left || same(left, src)) return;
  const q = parseSecureFile(left), p = parseSecureFile(src);
  if (!q.ok && isBackupReason(q.reason)) return;          // cut short itself: nothing to keep
  if (q.ok && p.ok) {
    if (q.value.prefix.saveId === p.value.prefix.saveId) return;
    const a = await decodeSecureNote(left, key), b = await decodeSecureNote(src, key);
    if (a.ok && b.ok && a.value.body === b.value.body && JSON.stringify(a.value.header) === JSON.stringify(b.value.header)) return;
  }
  await keepOldCopy(folder, keyId, conflictItem(item, false), left, deps);
}

/** 0.682.2: the older version kept when a wait began is marked "(conflicted
 *  copy)" from the start, so a run that breaks off, or "Remove the old copy"
 *  meanwhile, always knows it's there. This takes the marked copy away once the
 *  same text is safe elsewhere: back in place, or in a note of its own. */
async function unmarkOlder(f: string, at: string, deps: RekeyDeps): Promise<void> {
  const bytes = await readOlder(f, at, deps);
  if (!bytes || !isKeptConflictPath(at)) return;
  try { await deps.dropKept?.(`${f}/${at}`, bytes); } catch { /* it stays: one warning too many */ }
}
async function readOlder(f: string, at: string, deps: RekeyDeps): Promise<Uint8Array | null> {
  return inOldKeyDir(f, `${f}/${at}`) && !at.split("/").includes("..") ? deps.read(`${f}/${at}`) : null;
}

/** Why `b0` doesn't open, or null when it does. */
async function wontOpen(item: RekeyItem, b0: Uint8Array, key: SecureKey): Promise<string | null> {
  const id = item.kind === "note" ? secureNoteIdFromPath(item.path) : secureFileIdFromPath(item.path);
  const r = item.kind === "note" ? await decodeSecureNote(b0, key, id === null ? {} : { expectedNoteId: id })
    : await decodeSecureFile(b0, key, id === null ? {} : { expectedFileId: id });
  return r.ok ? null : r.reason;
}

/** 0.682.0: the file is whole and opens. Had a run been waiting for it, the
 *  older version kept then becomes a note next to it, when it says something
 *  else. A trashed note's or an attached file's stays marked in the old copy.
 *  Returns whether a note was made. */
async function keepBeside(folder: string, item: RekeyItem, b0: Uint8Array, key: SecureKey, deps: RekeyDeps, waits: RekeyWaits): Promise<boolean> {
  const at = await waits.olderOf(item.rel);
  if (at === null) return false;
  const f = clean(folder), id = secureNoteIdFromPath(item.path);
  // 0.682.2: the old copy can have been removed meanwhile; the backup next to
  // the file may still hold it.
  const kept = await readOlder(f, at, deps), older = kept ?? await deps.read(rekeyBackupPath(item.path));
  let made = false, safe = false;
  if (older && item.kind === "note" && id !== null) {
    const d = new Date(), two = (n: number): string => String(n).padStart(2, "0");
    const copy = await sealConflictCopy(older, b0, id, key, `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`);
    if (!copy) safe = true;
    else if (copy !== "unopened" && !item.rel.includes("/")) {
      const name = `${copy.id}.stashsec`, path = `${f}/${name}`;
      const there = await deps.read(path);
      // 0.682.1: one that doesn't open is this copy, cut short by a crash.
      if (there && await wontOpen({ path, rel: name, kind: "note" }, there, key)) { await deps.replace(path, copy.bytes, there, { fromBackup: true }); made = true; }
      else if (!there && !(await deps.exists(path)) && !(await deps.exists(`${f}/${SECURE_TRASH_DIR}/${name}`))) { await deps.keep(path, copy.bytes); made = true; }
      safe = true;
    }
  } else if (older && item.kind === "file") safe = await sameFile(older, b0, key);
  if (safe) await unmarkOlder(f, at, deps);
  // 0.682.3: only the backup has it, and putting the new version in place writes
  // over that: back into the old copy, marked.
  else if (older && !kept) await keepOldCopy(folder, at.split("/")[1], conflictItem(item, false), older, deps);
  await waits.done(item.rel);
  return made;
}

async function sameFile(a: Uint8Array, b: Uint8Array, key: SecureKey): Promise<boolean> {
  const x = await decodeSecureFile(a, key, {}), y = await decodeSecureFile(b, key, {});
  return x.ok && y.ok && same(x.value.data, y.value.data);
}

async function putInPlace(item: RekeyItem, b0: Uint8Array, b1: Uint8Array, deps: RekeyDeps, fromBackup: boolean, outcome?: RekeyOutcome): Promise<{ outcome: RekeyOutcome; detail?: string }> {
  const now = await deps.read(item.path);
  if (!now) return { outcome: "gone" };
  if (!same(now, b0)) return { outcome: "changed" };
  await deps.replace(item.path, b1, b0, fromBackup ? { fromBackup: true } : undefined);
  // Confirming round (g): from the backup, the file now holds an EARLIER
  // version, and the newer (damaged) bytes are only in the old copy: not
  // "done", or the old copy could be removed as if nothing were lost.
  // Confirming round 5 (e): `outcome` "restored" when the staged copy put in
  // place stood in for a file that named no version.
  return { outcome: outcome ?? (fromBackup ? "restored" : "done") };
}

export interface RekeyReport {
  /** Files looked at so far / to look at. */
  seen: number;
  total: number;
  counts: Record<RekeyOutcome, number>;
  /** Of `counts.changed`: damaged files left for one round, in case a newer
   *  version is still arriving (0.682.0). */
  arriving: number;
  /** Files waited for that aren't there just now (sync can replace a file by
   *  deleting it first): looked for again by a later run (0.682.1). */
  missing: number;
  /** Older versions kept as notes of their own, next to one that arrived. */
  copies: number;
  /** True when the run ended early (shouldStop). */
  stopped: boolean;
}

/** Files that still need a later run: changed meanwhile, or failed. Damaged
 *  and other-key files are left for good (they never opened here). */
export function rekeyLeft(r: RekeyReport): number {
  return r.counts.changed + r.counts.failed + r.missing;
}

/** Go through `items` one at a time. `shouldStop` is asked before each file
 *  (the person pressed Stop, or the folder locked). */
export async function runRekey(
  folder: string, items: readonly RekeyItem[], key: SecureKey, deps: RekeyDeps, waits: RekeyWaits,
  opts: { shouldStop?: () => boolean; onProgress?: (r: RekeyReport) => void } = {},
): Promise<RekeyReport> {
  const counts: Record<RekeyOutcome, number> = { done: 0, restored: 0, current: 0, gone: 0, changed: 0, "other-key": 0, damaged: 0, failed: 0 };
  const report: RekeyReport = { seen: 0, total: items.length, counts, arriving: 0, missing: 0, copies: 0, stopped: false };
  for (const item of items) {
    if (opts.shouldStop?.()) { report.stopped = true; break; }
    const { outcome, detail, copied } = await rekeyOne(folder, item, key, deps, waits);
    counts[outcome]++;
    if (detail === REKEY_ARRIVING) report.arriving++;
    if (copied) report.copies++;
    // Kinds and counts only: never a path, a title, a key id or an error
    // message (which can carry a path) in a log.
    if (outcome === "failed") console.warn(`[Stashpad] re-encrypting a ${item.kind} in a secure folder failed; it was left as it was.`);
    report.seen++;
    opts.onProgress?.(report);
  }
  if (!report.stopped) {
    // Deleted elsewhere: the version kept here stays marked in the old copy.
    report.missing = await waits.absent(await Promise.all(items.map(async (i) => (await deps.exists(i.path)) ? i.rel : "")));
  }
  return report;
}
