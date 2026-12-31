import type { App } from "obsidian";
import { encryptStash, decryptStash, type StashKdf } from "./stash-crypto";
import { newId } from "./id-service";
import { checkKeyFile, countedRev, MAX_REV, nextLine, nextRev, signKeyFile, type KeySigner } from "./key-file-seal";

/** Per-folder key file (`<folder>/.stashkey`) — the decentralized replacement for
 *  the central `.stashpad/keys.json`. Each encrypted folder owns one; it holds the
 *  folder DEK wrapped under the folder password (and, optionally, a recovery
 *  password). It travels WITH the folder it protects, so there is no shared,
 *  cross-folder, sync-raced file. See `docs/encryption-keyfile-removal-plan.md`.
 *
 *  This module is storage + wrap/unwrap ONLY — it does not manage sessions or
 *  wire into EncryptionService yet (that's Phase 2b, with a keyfile fallback).
 *
 *  Everything stored is either public or DEK-wrapped-under-a-password (Argon2id),
 *  so it's safe to sync. The DEK never leaves memory unwrapped. */

/** Exported so every path that BUNDLES or PURGES a folder can exclude it by the
 *  same constant the writer uses. Hardcoding ".stashkey" in a filter is how
 *  0.209.4's data-loss bug happened. */
export const KEYFILE_NAME = ".stashkey";

/** 0.615.0: a VISIBLE copy of the key file, written next to `.stashkey` with the
 *  same contents. Obsidian Sync never syncs a file whose name starts with a dot,
 *  so `.stashkey` stayed on the device that encrypted the folder; on every other
 *  device the folder had no key and no password could open it. This copy is an
 *  ordinary vault file, so Obsidian Sync carries it (with "Sync all other types"
 *  on, which the `.stashenc` bundles need anyway). The `_` prefix keeps
 *  Stashpad's importer away from it.
 *
 *  Rules: `.stashkey` stays the primary and is never removed or rewritten by the
 *  copy logic. `read()` uses whichever of the two is newer, so a password changed
 *  on another device (which only the copy can carry here) takes effect.
 *  Exported for the same reason as KEYFILE_NAME: every path that bundles, moves
 *  or purges a folder must name it by this constant. */
export const KEY_COPY_NAME = "_stashpad-key.stashkey";

/** Hidden staging + rollback names for the copy's atomic write. Dot-prefixed so a
 *  half-written copy is never indexed or synced. NOT `._…`: on macOS that prefix
 *  marks AppleDouble metadata files, which some tools delete on sight. */
export const KEY_COPY_TMP = ".stashpad-key-copy.tmp";
export const KEY_COPY_BAK = ".stashpad-key-copy.bak";

/** Every file name the keystore may leave in a folder. Paths that bundle, encrypt
 *  or purge a folder's files must skip all of these. */
export const KEYSTORE_FILE_NAMES: readonly string[] = [
  KEYFILE_NAME, `${KEYFILE_NAME}.tmp`, `${KEYFILE_NAME}.bak`,
  KEY_COPY_NAME, KEY_COPY_TMP, KEY_COPY_BAK,
];

/** True if `path` (vault-relative) names one of the keystore's own files. */
export function isKeystoreFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return KEYSTORE_FILE_NAMES.includes(name);
}

const DEK_LEN = 32; // 256-bit folder key (matches EncryptionService.DEK_LEN)

export interface StashKeySlot {
  id: string;
  /** Human label: "Folder password" (primary) or "Recovery password". */
  label: string;
  /** base64 of `encryptStash(dek, password).data` — DEK wrapped under this slot's password. */
  wrapped: string;
  /** KDF the wrap used (embedded in the blob too; kept for display/debug). */
  kdf: StashKdf;
  createdAt: string;
  /** True for the optional recovery slot (an ALTERNATE password that unlocks the
   *  same DEK). Absent/false on the primary slot. */
  recovery?: boolean;
  /** 0.634.0: true on a secure folder's GENERATED recovery key once the person
   *  has set their own password ("Set your own password"): the key's slot moves
   *  behind the new primary, unchanged, and is marked so a later change can
   *  tell it apart from the password. Always together with `recovery: true`,
   *  so older builds (which keep `recovery` slots on a password change and try
   *  every slot on unlock) keep it working. Absent while the generated key is
   *  still the only slot. */
  recoveryKey?: boolean;
}

/** 0.634.0: labels for a secure folder's two slots (display only; nothing
 *  matches on them). */
export const OWN_PASSWORD_LABEL = "Your password";
export const RECOVERY_KEY_LABEL = "Recovery key";

/** 0.634.0: refusal when a key file's slots don't have a shape "Set your own
 *  password" knows. Guessing would risk dropping the generated key. */
export const CANT_TELL_RECOVERY_KEY = "Stashpad can't tell which lock on this folder's key is the recovery key, so it won't change the password. Nothing was changed.";

/** 0.634.0: refusal when Argon2id didn't run for an own password. */
export const ARGON2_NEEDED = "This device couldn't run the strong password lock (Argon2id) just now, so your password wasn't set: it would have been locked with the weaker fallback. Nothing was changed. Close other apps and try again.";

/** 0.634.0 (blind review): refusal for the ordinary recovery-PASSWORD
 *  actions on a key that holds a secure folder's recovery key. Since 0.634.0
 *  that key's slot is a `recovery` slot, and setRecovery / removeRecovery act
 *  on every `recovery` slot: they would replace or drop it. Reachable only
 *  where the folder isn't treated as secure (a forgotten marker). */
export const RECOVERY_KEY_HELD = "This folder's key holds a secure folder's recovery key, and a recovery password would replace it. Nothing was changed.";

/** 0.634.0: true once the person has set their own password on this key (a
 *  slot is marked as the generated recovery key). */
export function hasOwnPassword(sk: Pick<StashKey, "slots">): boolean {
  return Array.isArray(sk.slots) && sk.slots.some((s) => !!s && s.recoveryKey === true);
}

/** 0.639.0: the key ids of every folder made secure by converting it: the
 *  values of `settings.convertedSecureFolders` (0.637.0; synced, merged by
 *  union, never pruned). Anything that isn't a key-id-sized string is
 *  ignored. */
export function convertedKeyIdsOf(raw: unknown): Set<string> {
  const out = new Set<string>();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const v of Object.values(raw as Record<string, unknown>)) {
    if (typeof v === "string" && v.length > 0 && v.length <= 64) out.add(v);
  }
  return out;
}

/** 0.639.0: the key has exactly one slot and it's an ordinary one (not a
 *  recovery password, not a marked recovery key). That's both a fresh
 *  secure folder's key (the slot is the generated recovery key) and a
 *  converted folder's (the slot is the person's own password); only
 *  ownPasswordOnly can tell them apart. */
function oneOrdinarySlot(sk: Pick<StashKey, "slots">): boolean {
  const slots = Array.isArray(sk.slots) ? sk.slots : [];
  if (slots.length !== 1) return false;
  const s = slots[0];
  return !!s && typeof s === "object" && !s.recovery && s.recoveryKey !== true;
}

/** 0.639.0: a secure folder's key whose one lock is the person's OWN
 *  password, with no recovery key: the folder was converted from a lockable
 *  folder (0.637.0 keeps the key file exactly as it was), so its key id is in
 *  `converted` (convertedKeyIdsOf), and nothing has added a recovery key
 *  since. The key file alone can't tell (same shape and label as a fresh
 *  secure folder's generated key). A key made by Replace key has a new id,
 *  so it's never read this way. hasOwnPassword covers the folder once a
 *  recovery key is added ("Make a recovery key…"). Pure. */
export function ownPasswordOnly(sk: Pick<StashKey, "keyId" | "slots">, converted: ReadonlySet<string>): boolean {
  return oneOrdinarySlot(sk) && typeof sk.keyId === "string" && converted.has(sk.keyId);
}

/** 0.639.0: refusal when "Make a recovery key…" or the no-recovery-key
 *  password change meets a key that isn't one ordinary slot (a recovery key
 *  made on another device has arrived, say). */
export const NOT_PASSWORD_ONLY = "This folder's key isn't locked with your password alone any more (a recovery key may have been added on another device). Nothing was changed. Close this and look again.";

/** 0.639.0 (review rounds 14-15): "Make a recovery key…" wrote the key file,
 *  the write reported a failure, and the file couldn't be read back: the
 *  recovery key may or may not be in it. The caller shows this as it is (it's
 *  not a failure). */
/** 0.639.0 (review rounds 34-35): unlockStrict couldn't tell whether a value
 *  opens the key (a check failed for a reason other than a wrong password), or
 *  a keychain read failed during Make's checks. */
export const KEY_CHECK_FAILED = "Stashpad couldn't check this device's saved passwords just now (it may be short of memory, or the keychain didn't answer), so nothing was changed. Try again.";
/** 0.639.0 (review round 49): an error from write() that is known to have
 *  changed nothing on disk (a refusal before writing, a failed staging step,
 *  or the target put back byte for byte). Callers that otherwise judge a
 *  failed write by reading the file back (Make, Change password) use it when
 *  the file can't be read: "nothing written", not "can't tell". */
export type UnwrittenError = Error & { nothingWritten?: boolean };
function unwritten(message: string): UnwrittenError {
  const e: UnwrittenError = new Error(message);
  e.nothingWritten = true;
  return e;
}
/** True for an error write() raised before changing anything on disk. */
export function wroteNothing(e: unknown): boolean {
  return !!(e as UnwrittenError | null)?.nothingWritten;
}

/** 0.639.0 (review round 40): "Write it again" found a newer key file than
 *  the one it would write (a later change from another device): nothing
 *  written, and the button isn't offered again. */
export const REWRITE_STALE = "This folder's key file has changed since (probably on another device), so there's nothing to write again. Look at the folder in Encryption settings.";
// Round 59: the copy of the key file that syncs is never written on this
// path (write() puts the hidden file first), and nothing brings it up to
// date later, so the text says so and names the step that does.
export const MAKE_RK_UNKNOWN = "Stashpad couldn't read this folder's key file back after writing it, so it can't tell whether the recovery key was added. The key is kept in this device's keychain. Restart Obsidian and look at the folder in Encryption settings: if it says the recovery key isn't saved yet, use “Save it…” there. Your other devices may not have the recovery key even then; to give every device the same key file, use “Replace key…” there too.";

/** 0.639.0: the slots after "Make a recovery key…": the person's password,
 *  unchanged, then the new recovery key, marked as one (0.634.0's shape, so
 *  every rule for a secure folder with its own password applies from then
 *  on). Throws NOT_PASSWORD_ONLY unless the key is one ordinary slot. Pure. */
export function withRecoveryKeySlot(sk: Pick<StashKey, "slots">, key: StashKeySlot): StashKeySlot[] {
  if (!oneOrdinarySlot(sk)) throw new Error(NOT_PASSWORD_ONLY);
  if (key.id === sk.slots[0].id) throw new Error(NOT_PASSWORD_ONLY);
  return [sk.slots[0], { ...key, label: RECOVERY_KEY_LABEL, recovery: true, recoveryKey: true }];
}

/** 0.634.0: the generated key's slot as it must be kept when a secure folder
 *  gets (or changes) its own password, or throws CANT_TELL_RECOVERY_KEY.
 *  Two shapes are known:
 *  - FIRST TIME: exactly one slot, not a `recovery` slot. Since 0.617.1 a
 *    secure folder's key is made with one slot (the generated key) and the
 *    recovery-password actions are refused on it, so that slot IS the key.
 *  - CHANGE: exactly one slot marked `recoveryKey`, plus at most one other
 *    slot (the current own password), which isn't a `recovery` slot.
 *  Anything else (two marked slots; a 0.617.0 test build's recovery password
 *  next to the key; extra slots) is refused rather than guessed at.
 *  The returned slot keeps its id, wrap, KDF and date exactly; it only gains
 *  `recovery: true, recoveryKey: true` and the "Recovery key" label. Pure. */
export function recoveryKeySlotOf(sk: Pick<StashKey, "slots">): StashKeySlot {
  const slots = Array.isArray(sk.slots) ? sk.slots : [];
  if (slots.some((s) => !s || typeof s !== "object")) throw new Error(CANT_TELL_RECOVERY_KEY);
  const marked = slots.filter((s) => s.recoveryKey === true);
  let key: StashKeySlot;
  if (marked.length === 0) {
    if (slots.length !== 1 || slots[0].recovery) throw new Error(CANT_TELL_RECOVERY_KEY);
    key = slots[0];
  } else {
    if (marked.length !== 1 || slots.length > 2) throw new Error(CANT_TELL_RECOVERY_KEY);
    key = marked[0];
    const other = slots.find((s) => s !== key);
    if (other && (other.recovery || other.recoveryKey)) throw new Error(CANT_TELL_RECOVERY_KEY);
  }
  return { ...key, label: RECOVERY_KEY_LABEL, recovery: true, recoveryKey: true };
}

/** 0.634.0: a secure folder's slots after "Set your own password": the new
 *  password first (the primary), then the generated key, kept (see
 *  recoveryKeySlotOf, which throws when it can't tell). The old own password,
 *  if any, is dropped: that's the change. Pure. */
export function ownPasswordSlots(sk: Pick<StashKey, "slots">, newPrimary: StashKeySlot): StashKeySlot[] {
  const key = recoveryKeySlotOf(sk);
  if (newPrimary.id === key.id) throw new Error(CANT_TELL_RECOVERY_KEY);
  const primary: StashKeySlot = { ...newPrimary };
  delete primary.recovery;
  delete primary.recoveryKey;
  return [primary, key];
}

export interface StashKey {
  v: 1;
  /** Stable id for this folder key (per-folder keychain id + labels). */
  keyId: string;
  /** Last-known folder path — identity is the file's LOCATION, this is for labels. */
  folderPath: string;
  /** slots[0] is the primary; an optional `recovery: true` slot may follow. */
  slots: StashKeySlot[];
  createdAt: string;
  /** 0.615.0: stamped on every write. Tie-breaker only; see `rev`. Absent on files
   *  written before 0.615.0. */
  updatedAt?: string;
  /** 0.615.0: revision, one higher than every key file on disk at write time.
   *  0.683.0: the writing device's clock in ms, always higher than those files
   *  (key-file-seal.ts). Decides which of `.stashkey` and its visible copy is newer without trusting
   *  device clocks: a change made on another device is always built on the file
   *  it read there, so it carries a higher number. Absent (= 0) before 0.615.0. */
  rev?: number;
  /** 0.633.0: the ids of every key this key replaced, oldest first (secure
   *  folders' "Replace key"). A device whose hidden `.stashkey` still holds one
   *  of these adopts this key when it arrives as the visible copy, instead of
   *  keeping the old one (different key ids → the primary, before 0.633.0). The
   *  whole line is kept, not just the last one, so a device that missed a
   *  replacement in between still recognises the newest key. Read only through
   *  replacedIds(): a malformed value counts as "replaces nothing", it never
   *  makes the file unreadable. Absent on every key made before 0.633.0. */
  replaces?: string[];
  /** 0.635.0 (Replace key, Q2-A): every older folder key, each locked under
   *  THIS key (secure-key-replace.ts), kept for good, so whoever opens this key
   *  can still read notes and files sealed with an older one. Read only through
   *  previousKeysOf(): a malformed value reads as "none", never makes the file
   *  unreadable. Kept as is by every slot change (they spread the key). */
  previousKeys?: StashPreviousKey[];
  /** 0.635.0: HMAC under the key this one directly replaced, over this key's
   *  id, that key's id and `previousKeys` (secure-key-replace.ts
   *  checkReplaceProof). Proves the maker had the old key. */
  proof?: string;
  /** 0.683.0: the numbers (`rev`) this file was built on, newest last, and its
   *  signature under the folder's key (key-file-seal.ts). Read only through
   *  lineOf() and checkKeyFile(). */
  line?: number[];
  sig?: string;
}

/** 0.635.0: one older folder key inside a replacement key file. */
export interface StashPreviousKey {
  keyId: string;
  /** base64 of a raw-key STASHENC envelope of the old 32-byte key, sealed with
   *  the key file's own key (both ids in the authenticated data). */
  wrapped: string;
}

/** A key file's revision (0 before 0.615.0). */
/** Confirming review 5: whether `sk` is the key `checked` names (same id, same
 *  or older revision) or one it replaced: what "Remove all encryption" removes
 *  for a folder checked with `checked`. One rule for the files and the index. */
export function isCheckedOrOlder(sk: StashKey | null | undefined, checked: StashKey): boolean {
  if (!sk) return false;
  // Confirming review 9: an EQUAL revision counts only with the same content
  // (two devices can each write the next revision: a password change here, a
  // conversion to secure there; the other one is a different key now).
  const k = keyRev(sk), c = keyRev(checked);
  if (sk.keyId === checked.keyId && (k < c || (k === c && sameKeyBody(sk, checked)))) return true;
  return supersedes(checked, sk);
}

function sameKeyBody(a: StashKey, b: StashKey): boolean {
  const body = (k: StashKey) => JSON.stringify([k.slots, k.replaces ?? [], k.previousKeys ?? [], k.proof ?? null, k.updatedAt ?? null]);
  return body(a) === body(b);
}

export function keyRev(sk: StashKey): number {
  return typeof sk.rev === "number" && Number.isFinite(sk.rev) && sk.rev > 0 && sk.rev <= MAX_REV ? Math.floor(sk.rev) : 0;
}

/** 0.683.0: is `a` a later file of the same key than `b`? By number, then date,
 *  then content, so every device picks the same one of two changes that got the
 *  same number (before 0.683.0). False both ways only when they say the same. */
export function laterFile(a: StashKey, b: StashKey): boolean {
  // 0.683.3: a signed file is later than an unsigned one, whatever their numbers:
  // nothing takes the signature off again, except someone altering the file.
  const sa = a.sig !== undefined, sb = b.sig !== undefined;
  if (sa !== sb) return sa;
  const ra = keyRev(a), rb = keyRev(b);
  if (ra !== rb) return ra > rb;
  const ta = keyStamp(a), tb = keyStamp(b);
  if (ta !== tb) return ta > tb;
  const body = (k: StashKey): string => JSON.stringify([k.slots, k.replaces ?? [], k.previousKeys ?? [], k.proof ?? null, k.line ?? [], k.sig ?? null]);
  return body(a) > body(b);
}

/** 0.633.0: how many replaced key ids a key file keeps (the newest ones). */
export const MAX_REPLACED_KEYS = 32;

/** 0.633.0: the key ids `sk` says it replaced, cleaned: strings of 1–64
 *  characters, never its own id, no repeats, at most MAX_REPLACED_KEYS (the
 *  newest). Anything else in the field is ignored. */
export function replacedIds(sk: Pick<StashKey, "keyId"> & { replaces?: unknown }): string[] {
  const r = sk.replaces;
  if (!Array.isArray(r)) return [];
  // From the newest end, stopping at the cap: one pass however long (or
  // malformed) the list is. It runs on every secure check (blind review: the
  // first version was quadratic on a long list).
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = r.length - 1; i >= 0 && out.length < MAX_REPLACED_KEYS; i--) {
    const x: unknown = r[i];
    if (typeof x !== "string" || !x || x.length > 64 || x === sk.keyId || seen.has(x)) continue;
    seen.add(x);
    out.push(x);
  }
  return out.reverse();
}

/** 0.633.0: true when `newer` replaced `older` (a key file or a key id): its
 *  `replaces` names it, and `older` doesn't also claim to replace `newer` (two
 *  files naming each other are garbage, and garbage never wins). Never true for
 *  the same key id. */
export function supersedes(newer: StashKey, older: StashKey | string): boolean {
  const olderId = typeof older === "string" ? older : older.keyId;
  if (!olderId || olderId === newer.keyId) return false;
  if (!replacedIds(newer).includes(olderId)) return false;
  if (typeof older !== "string" && replacedIds(older).includes(newer.keyId)) return false;
  return true;
}

/** Confirming round 4 (g), 0.648.14 (pure, for tests): `newer` is a later key
 *  file than `older`: a key that replaced it, or a later file of the same key
 *  (laterFile). */
export function newerKeyFile(newer: StashKey, older: StashKey): boolean {
  return supersedes(newer, older) || (newer.keyId === older.keyId && laterFile(newer, older));
}

/** 0.633.0: the `replaces` line for a key that replaces `old`: everything `old`
 *  replaced, then `old` itself (newest last, capped). For "Replace key". */
export function replacesLineFor(old: StashKey): string[] {
  return [...replacedIds(old).filter((id) => id !== old.keyId), old.keyId].slice(-MAX_REPLACED_KEYS);
}

/** 0.633.0: the key ids a secure mark may name for this key to be the marked
 *  folder's key: its own, then every key it replaced. */
export function keyLineage(sk: Pick<StashKey, "keyId"> & { replaces?: unknown }): string[] {
  return [sk.keyId, ...replacedIds(sk)];
}

/** 0.615.1 / 0.633.0 (pure, for tests): may EncryptionService.reloadFolderKey
 *  replace the loaded key `now` with the key just read from disk?
 *  - an identical file: no;
 *  - a step back (isStepBack: an older revision of the same key, or a key `now`
 *    replaced) while the visible copy looks mid-sync (`copyMidSync`, see
 *    FolderKeystore.copyLooksMidSync): no. read() returns the older hidden
 *    `.stashkey` then, and the newer file is still arriving (0.615.1, and
 *    0.633.0 for replaced keys);
 *  - a step back otherwise (the copy is gone, readable, or damaged for a
 *    while): the disk is the truth, taken like any other change (0.633.0 review
 *    round 2: keeping the loaded key there kept a key no file holds any more);
 *  - if the entry changed while the disk was being read (`changedMeanwhile`):
 *    only a strictly newer revision, or a key that replaced `now`;
 *  - otherwise yes (a newer revision, or a different key: the walk would load
 *    it too). */
export function shouldReloadKey(now: StashKey, disk: StashKey, changedMeanwhile: boolean, copyMidSync: boolean): boolean {
  if (JSON.stringify(disk) === JSON.stringify(now)) return false;
  if (isStepBack(now, disk) && copyMidSync) return false;
  const sameKey = disk.keyId === now.keyId;
  const forward = (sameKey && laterFile(disk, now)) || supersedes(disk, now);
  if (changedMeanwhile && !forward) return false;
  return true;
}

/** 0.633.0 (pure, for tests): the key just read from disk is a step BACK from
 *  the key already loaded for that folder: a key the loaded one replaced, or an
 *  older revision of the same key. Happens while the visible copy is half-synced
 *  and unreadable (read() then returns the older hidden `.stashkey`), and also
 *  when the copy is really gone. Publishers keep the loaded key only in the
 *  first case (the copy looks mid-sync): reloadFolderKey via shouldReloadKey,
 *  and the whole-index publish after a walk or the registry fast path. */
export function isStepBack(loaded: StashKey, fromDisk: StashKey): boolean {
  if (supersedes(loaded, fromDisk)) return true;
  return loaded.keyId === fromDisk.keyId && laterFile(loaded, fromDisk);
}

/** When a key file was last written: `updatedAt`, else the newest slot or
 *  creation time (files from before 0.615.0). ISO strings compare correctly as
 *  strings. Only breaks ties between equal revisions. */
export function keyStamp(sk: StashKey): string {
  if (typeof sk.updatedAt === "string") return sk.updatedAt;
  let s = typeof sk.createdAt === "string" ? sk.createdAt : "";
  for (const slot of sk.slots) if (typeof slot.createdAt === "string" && slot.createdAt > s) s = slot.createdAt;
  return s;
}

/** Which of the two key files `read()` should use. Pure, for tests.
 *  - only one readable → that one;
 *  - different keyIds → the one that replaced the other (0.633.0: Replace key
 *    on another device reaches this one only as the visible copy), else the
 *    primary (two unrelated keys; never mix them up);
 *  - otherwise the later file (laterFile), the primary when they're the same. */
export function pickKeyFile(primary: StashKey | null, copy: StashKey | null): { sk: StashKey; from: "primary" | "copy" } | null {
  if (primary && !copy) return { sk: primary, from: "primary" };
  if (copy && !primary) return { sk: copy, from: "copy" };
  if (!primary || !copy) return null;
  if (primary.keyId !== copy.keyId) {
    if (supersedes(copy, primary)) return { sk: copy, from: "copy" };
    return { sk: primary, from: "primary" };
  }
  return laterFile(copy, primary) ? { sk: copy, from: "copy" } : { sk: primary, from: "primary" };
}

/** A copy that this device has seen unreadable (the same bytes) for this long
 *  is not "still arriving by sync"; ensureCopy() and write() may replace it
 *  with this device's key (copyLooksMidSync). */
export const COPY_STALE_MS = 10 * 60 * 1000;

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const iso = (): string => new Date().toISOString();
/** 0.633.0: a cheap fingerprint (FNV-1a) to tell one unreadable copy from the next. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16);
}

export class FolderKeystore {
  /** `clock` (0.633.0): this session's monotonic clock, for copyLooksMidSync;
   *  tests pass their own. */
  constructor(private app: App, private clock: () => number = () => performance.now(), private wall: () => number = () => Date.now()) {}
  private get a() { return this.app.vault.adapter; }

  /** 0.615.0: one key operation per folder at a time. write() and ensureCopy()
   *  share the copy's staging files, and the startup backfill can overlap a
   *  password change; without this, one could stage over the other or put older
   *  bytes back over a copy that was just written. */
  private locks = new Map<string, Promise<void>>();
  private withLock<T>(folder: string, fn: () => Promise<T>): Promise<T> {
    const k = folder.replace(/\/+$/, "");
    const prev = this.locks.get(k) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => undefined, () => undefined);
    this.locks.set(k, tail);
    void tail.then(() => { if (this.locks.get(k) === tail) this.locks.delete(k); });
    return run;
  }

  keyPath(folder: string): string {
    return `${folder.replace(/\/+$/, "")}/${KEYFILE_NAME}`;
  }

  /** 0.615.0: the visible copy's path (see KEY_COPY_NAME). */
  copyPath(folder: string): string {
    return `${folder.replace(/\/+$/, "")}/${KEY_COPY_NAME}`;
  }

  private validate(j: unknown): j is StashKey {
    const k = j as StashKey;
    return !!k && k.v === 1 && typeof k.keyId === "string" && typeof k.folderPath === "string"
      && Array.isArray(k.slots) && k.slots.every((s) => s && typeof s.wrapped === "string" && typeof s.id === "string");
  }

  /** Read + parse one key file. Never throws — null on absent/corrupt. */
  /** 0.639.0 (review round 51): a key file's text (from readCopyText /
   *  readPrimaryText) parsed and checked as read() does, or null. */
  parseKeyText(text: string | null | undefined): StashKey | null {
    if (!text) return null;
    try { const j = JSON.parse(text) as unknown; return this.validate(j) ? j : null; } catch { return null; }
  }

  private async readPath(path: string): Promise<StashKey | null> {
    try {
      if (!(await this.a.exists(path))) return null;
      const j = JSON.parse(await this.a.read(path)) as unknown;
      if (!this.validate(j)) return null;
      this.unreadableSince.delete(path);     // 0.633.0: a readable copy ends any "unreadable" record (copyLooksMidSync)
      return j;
    } catch { return null; }
  }

  /** 0.708.0: a key file kept under another name (Replace key's parked one). */
  readAt(path: string): Promise<StashKey | null> { return this.readPath(path); }

  /** Read a folder's key: `.stashkey` and its visible copy, whichever is newer
   *  (see pickKeyFile). Never throws — null when neither is present and valid.
   *  0.615.0: before this, only `.stashkey` was read. */
  async read(folder: string): Promise<StashKey | null> {
    return (await this.readWithSource(folder))?.sk ?? null;
  }

  /** 0.635.0: just the visible copy (null when absent or unreadable). */
  async readCopy(folder: string): Promise<StashKey | null> {
    return this.readPath(this.copyPath(folder));
  }

  /** 0.639.0 (review round 18): just the hidden `.stashkey` (null when
   *  absent or unreadable). write() puts it first and the copy after, so
   *  after a failed write this is the file that says whether it landed;
   *  read() could fall back to the older copy. */
  /** 0.639.0 (review round 39): the hidden `.stashkey`'s text as it is, or
   *  null when absent or unreadable. Compared before and after a failed
   *  write: the same text means nothing was written, even when it doesn't
   *  parse (a hidden file damaged before, the visible copy in use). */
  async readPrimaryText(folder: string): Promise<string | null> {
    try { return await this.a.read(this.keyPath(folder)); } catch { return null; }
  }

  /** 0.639.0 (review round 41): the visible copy's text as it is; null when
   *  there is no copy. Round 54: `undefined` when it couldn't be read (tried
   *  twice), which callers must not mistake for "no copy". */
  async readCopyText(folder: string): Promise<string | null | undefined> {
    const p = this.copyPath(folder);
    for (let i = 0; i < 2; i++) {
      try { return (await this.a.exists(p)) ? await this.a.read(p) : null; } catch { /* once more */ }
    }
    return undefined;
  }

  async readPrimary(folder: string): Promise<StashKey | null> {
    return this.readPath(this.keyPath(folder));
  }

  /** 0.639.0 (review round 20): the hidden `.stashkey` exists (readable or
   *  not). A device that only ever had the visible copy (Obsidian Sync never
   *  carries the hidden file) has none until a write makes one. True when it
   *  can't tell (the safe side for its caller: "unknown"). */
  async hasPrimary(folder: string): Promise<boolean> {
    try { return await this.a.exists(this.keyPath(folder)); } catch { return true; }
  }

  /** `read()`, plus which file the answer came from. */
  async readWithSource(folder: string): Promise<{ sk: StashKey; from: "primary" | "copy" } | null> {
    const primary = await this.readPath(this.keyPath(folder));
    const copy = await this.readPath(this.copyPath(folder));
    return pickKeyFile(primary, copy);
  }

  /** True if a key FILE is present (even if corrupt) — `.stashkey` or its visible
   *  copy. Mirrors KeyfileStore.hasAnyFile so callers can distinguish
   *  "unreadable" from "absent" and refuse to clobber a real-but-unreadable key. */
  async hasFile(folder: string): Promise<boolean> {
    try {
      if (await this.a.exists(this.keyPath(folder))) return true;
      return await this.a.exists(this.copyPath(folder));
    } catch { return false; }
  }

  /** Atomic write: temp file, READ-BACK VERIFY, then rename over the target (safe on
   *  network drives / a crash mid-write corrupts only the temp). Mirrors
   *  KeyfileStore.save (0.140.18). Throws if the key could not be persisted intact —
   *  callers must not treat a failure here as success, because the caller's next act
   *  is usually to encrypt content against this key.
   *
   *  0.211.3 — this file is the ONLY copy of a folder's wrapped key. Losing it makes
   *  every encrypted note in the folder permanently unreadable, so the ordering rules
   *  are strict:
   *
   *  1. NEVER remove the existing key file before a replacement is confirmed on disk.
   *     The old fallback did `remove(path)` then `rename(tmp, path)`; a crash, a
   *     network-drive stall or a permissions error in that window left the folder with
   *     NO key file at all. Where rename-over-existing isn't supported we now write
   *     straight over the path instead — `adapter.write` truncates and writes in one
   *     step, so there is no moment when the key is simply absent.
   *  2. Keep a `.stashkey.bak` of the previous good key across the overwrite, and
   *     restore from it if the final read-back doesn't match. That covers the case
   *     rule 1 can't: a write that starts, truncates, and then fails.
   *  3. Verify by reading back and comparing bytes, both for the temp and for the
   *     final file. A silently truncated write is the failure mode that matters here,
   *     and only a compare catches it. */
  /** Returns the key file as written (0.669.6): the caller loads THAT, not `sk`,
   *  whose revision is one behind: an older file put back then looked as new. */
  /** `signer` (0.683.0): the folder's key, to sign the file with; null when
   *  there is none at hand (the file is then written without a signature). */
  async write(folder: string, sk: StashKey, signer: KeySigner | null): Promise<StashKey> {
    return this.withLock(folder, async () => {
      const path = this.keyPath(folder);
      // 0.615.0: number this write above every key file on disk for this key, so
      // read() can tell it from an older file without trusting clocks.
      const primary = await this.readPath(path);
      let copy = await this.readPath(this.copyPath(folder));
      // 0.633.0: never put back a key that a file on disk says it replaced. The
      // callers already refuse (freshKeyFor checks the disk key against the
      // session's), this keeps a stale caller from undoing a Replace key.
      for (const f of [primary, copy]) {
        if (f && supersedes(f, sk)) throw unwritten("This folder's key was replaced. Nothing was changed.");
      }
      // 0.633.0 (blind review): a copy that exists but can't be read may still be
      // arriving by sync, possibly a key that replaced this one, which the check
      // above can't see. Overwriting it would send this key back over it to every
      // device. Refuse; nothing is written. Once this device has seen it
      // unreadable for COPY_STALE_MS it counts as damaged, and the write repairs
      // it as before (copyLooksMidSync).
      if (!copy) {
        const cs = await this.copyState(folder);
        if (cs.state === "arriving") {
          throw unwritten("This folder's key file can't be read right now (it may still be arriving by sync). Nothing was changed. Try again in a few minutes.");
        }
        // Fix review 7: it reads on this second look (it finished arriving, or
        // the first read failed for a moment): the same checks as any readable
        // copy, so a key that replaced this one is never written over.
        if (cs.state === "readable" && cs.copy) {
          copy = cs.copy;
          if (supersedes(copy, sk)) throw unwritten("This folder's key was replaced. Nothing was changed.");
        }
      }
      // 0.683.0: a file on disk with a forged number doesn't count.
      const now = this.wall();
      const on = [keyRev(sk)];
      for (const f of [primary, copy]) {
        if (f && f.keyId === sk.keyId) on.push(countedRev(keyRev(f), signer ? await checkKeyFile(f, signer) : "none", now));
      }
      // 0.683.3: an unsigned one (an old key list converted) says nothing about
      // when it was changed, so it isn't numbered by the clock.
      const next: StashKey = signer
        ? { ...sk, rev: nextRev(on, now), updatedAt: new Date(now).toISOString(), line: nextLine(sk, keyRev(sk)) }
        : { ...sk, rev: Math.max(0, ...on) + 1, updatedAt: new Date(now).toISOString() };
      delete next.sig;
      if (signer) next.sig = await signKeyFile(next, signer); else delete next.line;
      const body = JSON.stringify(next, null, 2);
      // 0.669.5: made here, as good as opened. Before the write: one that throws
      // can still have landed.
      const written = JSON.parse(body) as StashKey;
      this.markOpened(written);
      await this.writeAtomic(path, `${path}.tmp`, `${path}.bak`, body);
      // 0.615.0: then the visible copy, with the SAME bytes. Its failure never
      // fails the write: the primary is on disk and verified, which is everything
      // this device needs; backfillKeyCopies() retries a missing copy next start.
      // Never replace a readable copy that holds a DIFFERENT key: on a device that
      // only has the copy, it may be the only file of that key. 0.633.0: unless
      // this key replaced it. Then the copy MUST move on, or the new key would
      // stay in the hidden `.stashkey`, which Obsidian Sync never carries.
      if (copy && copy.keyId !== sk.keyId && !supersedes(sk, copy)) {
        console.warn(`[Stashpad] ${this.copyPath(folder)} holds a different key than the one just written; left it alone.`);
        return written;
      }
      await this.writeCopy(folder, body);
      return written;
    });
  }

  /** Write the visible copy (KEY_COPY_NAME) atomically, staging through hidden
   *  files. Returns false (and logs) instead of throwing. */
  private async writeCopy(folder: string, body: string): Promise<boolean> {
    const base = folder.replace(/\/+$/, "");
    try {
      await this.writeAtomic(this.copyPath(base), `${base}/${KEY_COPY_TMP}`, `${base}/${KEY_COPY_BAK}`, body);
      this.unreadableSince.delete(this.copyPath(base));   // 0.633.0: written and verified → readable
      return true;
    } catch (e) {
      console.warn(`[Stashpad] couldn't write the sync copy of a folder key (${this.copyPath(base)}): ${(e as Error).message}`);
      return false;
    }
  }

  /** 0.615.0: give an existing key its visible copy. `.stashkey` is read, never
   *  written, moved or removed. The copy gets the primary's exact bytes.
   *
   *  It only fills a GAP: it creates a missing copy, and replaces a copy that has
   *  been unreadable for COPY_STALE_MS. A readable copy is never overwritten, even
   *  an older-looking one: it may carry a change made on another device, and
   *  write() keeps both files in step on this one. A copy holding a DIFFERENT key
   *  is left alone (it could be the only file of that key on some device).
   *  0.633.0, one exception: a copy holding a key the primary REPLACED is brought
   *  forward ("upgraded"). That's a Replace key on this device whose copy write
   *  failed; without this the new key would never reach the other devices.
   *
   *  Confirming round 2 (g), 0.648.10: `upgradeOnly` writes only that upgrade
   *  (reloadFolderKey, when another device's older key lands as the copy).
   *  `loaded` is the key this device has loaded for the folder: when it's
   *  newer than `.stashkey` (a key that replaced it, or a later revision of
   *  it: a device that took a Replace key from the copy keeps its old hidden
   *  file), a missing or damaged copy is NOT created or repaired from
   *  `.stashkey`, since that would send the replaced key to every device.
   *  0.669.5: it only ever goes out itself when it was opened here (wasOpened). */
  async ensureCopy(folder: string, opts: { upgradeOnly?: boolean; loaded?: StashKey | null; retired?: ReadonlySet<string> } = {}): Promise<"created" | "repaired" | "upgraded" | "current" | "skipped" | "waiting"> {
    return this.withLock(folder, async () => {
      const primaryPath = this.keyPath(folder);
      const copyPath = this.copyPath(folder);
      let raw: string;
      let primary: StashKey | null = null;
      try {
        if (!(await this.a.exists(primaryPath))) return "skipped";
        raw = await this.a.read(primaryPath);
        const j = JSON.parse(raw) as unknown;
        primary = this.validate(j) ? j : null;
      } catch { return "skipped"; }
      if (!primary) return "skipped";          // never spread an unreadable key
      if (this.unsureFiles.has(JSON.stringify(primary))) return "skipped";   // 0.683.2: nor one whose signature is wrong
      const loaded = opts.loaded ?? null;
      // Confirming round 3 (g), 0.648.12: also a key this device has retired
      // (it opened a key that replaced it): at start, with no readable copy,
      // the loaded key IS the stale `.stashkey`, so `loaded` can't tell.
      const newerLoaded = !!loaded && (supersedes(loaded, primary)
        || (loaded.keyId === primary.keyId && laterFile(loaded, primary)));
      const behind = newerLoaded || !!opts.retired?.has(primary.keyId);
      const holdBack = (): "skipped" => {
        console.warn(`[Stashpad] ${primaryPath} is older than the key loaded for this folder; not writing it as the sync copy.`);
        return "skipped";
      };

      let copyExists = false;
      try { copyExists = await this.a.exists(copyPath); } catch { return "skipped"; }
      if (!copyExists) {
        if (opts.upgradeOnly) return "skipped";
        // 0.669.2: the loaded key was opened here (0.669.4: itself; a retired
        // `.stashkey` only says some key that replaced it was), and no file holds it any more: it makes the copy, or after a restart
        // only the retired key would be found and the folder stay locked.
        const opened = newerLoaded && loaded && this.wasOpened(loaded) && opts.retired?.has(primary.keyId) && !opts.retired.has(loaded.keyId) ? loaded : null;
        if (behind && !opened) return holdBack();
        // A folder holding nothing visible is a leftover, e.g. a folder renamed or
        // removed on another device: sync moved everything visible and left the
        // hidden `.stashkey` behind. A copy there would sync the dead folder back
        // to every device.
        if (await this.onlyHiddenFiles(folder)) return "skipped";
        return (await this.writeCopy(folder, opened ? JSON.stringify(opened, null, 2) : raw)) ? "created" : "skipped";
      }

      const judge = async (copy: StashKey): Promise<"upgraded" | "current" | "skipped"> => {
        // Confirming round 3 (g): not `.stashkey` when the loaded key is
        // newer than it (a later revision, or a key that replaced it, taken
        // from the copy): writing the older one would undo that change on
        // every device. The loaded key goes back instead, when it too is newer
        // than the copy (the copy held it before, so nothing new is trusted);
        // a retired key never goes out.
        // Confirming round 4 (g), 0.648.14: also an OLDER REVISION of the same
        // key in the copy (another device's offline change at a lower
        // revision won the sync, or a device made the copy from its stale
        // `.stashkey`): the newer revision goes back, so the copy converges on
        // the highest one. Before, the same key id counted as current, and
        // every device with only the copy kept the older password for good.
        if (newerKeyFile(primary, copy)) {
          if (newerLoaded && loaded && this.wasOpened(loaded) && newerKeyFile(loaded, copy) && !opts.retired?.has(loaded.keyId)) {
            return (await this.writeCopy(folder, JSON.stringify(loaded, null, 2))) ? "upgraded" : "skipped";
          }
          if (behind) return holdBack();
          // 0.683.1: a signed copy of the same key isn't written over with a
          // `.stashkey` that was never opened here: its higher number can't be
          // checked while the folder is locked. Opening the folder settles it
          // (putBackIfDoubted, then putLoadedBack).
          if (copy.keyId === primary.keyId && copy.sig !== undefined && !this.wasOpened(primary)) return "skipped";
          return (await this.writeCopy(folder, raw)) ? "upgraded" : "skipped";
        }
        // The copy replaced the primary's key: the expected state on a device
        // that adopted a Replace key from sync. Only an unrelated key is odd.
        if (copy.keyId !== primary.keyId && !supersedes(copy, primary)) console.warn(`[Stashpad] ${copyPath} holds a different key than ${primaryPath}; leaving both alone.`);
        return "current";
      };
      let copy: StashKey | null = null;
      try {
        const j = JSON.parse(await this.a.read(copyPath)) as unknown;
        copy = this.validate(j) ? j : null;
      } catch { copy = null; }
      if (copy) return judge(copy);
      // Present but unreadable: probably still arriving by sync, possibly a key
      // that REPLACED this one, or a newer revision of it. Confirming round (g):
      // timed as write() does (copyLooksMidSync: this device's own clock, the
      // same unreadable bytes for COPY_STALE_MS), never by the file's modified
      // time. Obsidian Sync gives a downloaded file the SENDING device's time,
      // so a change made there more than COPY_STALE_MS before this device
      // synced looked "long unreadable" the moment it started arriving, and
      // was replaced with this device's older key, which then synced back.
      // "waiting": the caller looks again once COPY_STALE_MS has passed.
      // Fix review 7: only "stale" counts as damage. A copy that reads on this
      // second look (it just finished arriving, or the first read failed for a
      // moment) is judged like any readable copy; one gone between the checks
      // is never written back.
      const cs = await this.copyState(folder);
      if (cs.state === "readable" && cs.copy) return judge(cs.copy);
      if (opts.upgradeOnly) return "skipped";
      if (cs.state === "arriving") {
        console.warn(`[Stashpad] ${copyPath} can't be read (it may still be syncing); will check again later.`);
        return "waiting";
      }
      if (cs.state !== "stale") return "skipped";
      if (behind) return holdBack();
      console.warn(`[Stashpad] ${copyPath} has been unreadable for a while; replacing it with this device's key.`);
      return (await this.writeCopy(folder, raw)) ? "repaired" : "skipped";
    });
  }

  /** Confirming round 3 (g), 0.648.12: after this device OPENED `sk` (its
   *  password or recovery key unlocked that very key file), bring the hidden
   *  `.stashkey` up to it, when it's older (a key `sk` replaced, or an earlier
   *  revision of the same key) and the visible copy holds exactly `sk`: the
   *  copy's own bytes, so both files match. Before, a device that took a
   *  newer key from sync kept its old hidden file for good, and every later
   *  repair of a missing or damaged copy (or an upgrade) sent that old key back
   *  out. Only after an unlock: taking a key merely because it arrived would
   *  let a planted file replace the real one here. A device with no hidden
   *  file (only the copy) is left so. Never throws. */
  /** Confirming round 4 (g), 0.648.14: write the key loaded for `folder` back
   *  as the visible copy, when the copy now holds an older key file than it (a
   *  key it replaced, or a lower revision of it) and `.stashkey` isn't newer
   *  than it either (then ensureCopy's upgrade is the one to run). Only a
   *  key file opened or made here (0.669.5, wasOpened): one that merely arrived
   *  may be the bad one, and the older copy the good one put back. A retired key never goes out. Under the folder's lock;
   *  the files are read again there. "failed" (0.669.2): it should have gone
   *  back, but couldn't be written. */
  async putLoadedBack(folder: string, loaded: StashKey, retired?: ReadonlySet<string>): Promise<"upgraded" | "failed" | "skipped"> {
    if (retired?.has(loaded.keyId) || !this.wasOpened(loaded)) return "skipped";
    return this.withLock(folder, async () => {
      try {
        const copyPath = this.copyPath(folder);
        const cj = JSON.parse(await this.a.read(copyPath)) as unknown;
        if (!this.validate(cj)) return "skipped";
        const copy = cj;
        if (!newerKeyFile(loaded, copy)) return "skipped";
        const primaryPath = this.keyPath(folder);
        if (await this.a.exists(primaryPath)) {
          try {
            const pj = JSON.parse(await this.a.read(primaryPath)) as unknown;
            if (this.validate(pj) && newerKeyFile(pj, loaded)) return "skipped";
          } catch { /* an unreadable `.stashkey` isn't newer */ }
        }
        return (await this.writeCopy(folder, JSON.stringify(loaded, null, 2))) ? "upgraded" : "failed";
      } catch { return "skipped"; }
    });
  }

  /** 0.683.0: put `sk`, the last key file this device confirmed, back over files
   *  of the same key that aren't believed: `doubted`, and any earlier one (0.683.2:
   *  or one whose key `sk` replaced). Any
   *  other file (another key, one that just arrived, one that can't be read) is
   *  left alone, to be judged when it's read. `doubted` may name another key id
   *  (altered). Never throws; false when it couldn't be written. */
  async putConfirmedBack(folder: string, sk: StashKey, doubted: StashKey): Promise<boolean> {
    return this.withLock(folder, async () => {
      const body = JSON.stringify(sk, null, 2);
      this.markOpened(sk);
      const path = this.keyPath(folder);
      try {
        const primary = await this.readPath(path), copy = await this.readPath(this.copyPath(folder));
        const other = (f: StashKey | null): boolean => !!f && JSON.stringify(f) !== JSON.stringify(sk)
          && (JSON.stringify(f) === JSON.stringify(doubted) || (f.keyId === sk.keyId && laterFile(sk, f)) || supersedes(sk, f));
        if (other(primary)) await this.writeAtomic(path, `${path}.tmp`, `${path}.bak`, body);
        return other(copy) ? await this.writeCopy(folder, body) : true;
      } catch (e) { console.warn(`[Stashpad] couldn't put the key file of ${folder} back`, e); return false; }
    });
  }

  /** 0.683.1: both key files as they are now (null: none, or it can't be read). */
  async readBoth(folder: string): Promise<{ primary: StashKey | null; copy: StashKey | null }> {
    const read = async (p: string): Promise<StashKey | null> => { try { return await this.readPath(p); } catch { return null; } };
    return { primary: await read(this.keyPath(folder)), copy: await read(this.copyPath(folder)) };
  }

  async catchUpHidden(folder: string, sk: StashKey): Promise<"updated" | "current" | "skipped"> {
    return this.withLock(folder, async () => {
      const primaryPath = this.keyPath(folder);
      let primary: StashKey | null = null;
      try {
        if (!(await this.a.exists(primaryPath))) return "skipped";
        const j = JSON.parse(await this.a.read(primaryPath)) as unknown;
        primary = this.validate(j) ? j : null;
      } catch { return "skipped"; }
      if (!primary) return "skipped";
      const older = supersedes(sk, primary) || (sk.keyId === primary.keyId && laterFile(sk, primary));
      if (!older) return "current";
      let text: string;
      let copy: StashKey | null = null;
      try {
        text = await this.a.read(this.copyPath(folder));
        const j = JSON.parse(text) as unknown;
        copy = this.validate(j) ? j : null;
      } catch { return "skipped"; }
      if (!copy || copy.keyId !== sk.keyId || keyRev(copy) !== keyRev(sk)
        || JSON.stringify(copy.slots) !== JSON.stringify(sk.slots) || copy.sig !== sk.sig) return "skipped";
      try {
        await this.writeAtomic(primaryPath, `${primaryPath}.tmp`, `${primaryPath}.bak`, text);
        return "updated";
      } catch (e) {
        console.warn(`[Stashpad] couldn't bring ${primaryPath} up to the folder's key: ${(e as Error).message}`);
        return "skipped";
      }
    });
  }

  /** Confirming round (g): after a key change made on THIS device (a new
   *  password), bring the visible copy (the file sync carries) up to the
   *  primary just written, if write() couldn't. Only a copy that is missing,
   *  an OLDER revision of the same key, a key this one replaced, or seen
   *  unreadable for COPY_STALE_MS is written; a newer copy, another key, or
   *  one that may still be arriving is left alone. ensureCopy never touches an
   *  older readable copy (it may carry another device's change; this is only
   *  for the change just made here). True when the copy now holds the
   *  primary's exact bytes. Never throws. */
  async bringCopyUpToDate(folder: string): Promise<"current" | "failed" | "elsewhere"> {
    try {
      return await this.withLock(folder, async () => {
        const primaryPath = this.keyPath(folder);
        const copyPath = this.copyPath(folder);
        if (!(await this.a.exists(primaryPath))) return "failed";
        const raw = await this.a.read(primaryPath);
        const pj = JSON.parse(raw) as unknown;
        if (!this.validate(pj)) return "failed";
        const primary = pj;
        const put = async (): Promise<"current" | "failed"> => ((await this.writeCopy(folder, raw)) ? "current" : "failed");
        // "elsewhere" (fix review 7): the copy holds another device's change
        // (a newer revision, another key, the key that replaced this one), so
        // writing again here won't help; the caller says so.
        const judge = async (copy: StashKey): Promise<"current" | "failed" | "elsewhere"> => {
          if (JSON.stringify(copy) === JSON.stringify(primary)) return "current";
          const older = copy.keyId === primary.keyId && laterFile(primary, copy);
          return older || supersedes(primary, copy) ? put() : "elsewhere";
        };
        let copyRaw: string | null = null;
        if (await this.a.exists(copyPath)) { try { copyRaw = await this.a.read(copyPath); } catch { copyRaw = null; } }
        else return put();
        if (copyRaw === raw) return "current";
        if (copyRaw !== null) {
          try { const j = JSON.parse(copyRaw) as unknown; if (this.validate(j)) return judge(j); } catch { /* unreadable */ }
        }
        // Unreadable on the first read: only "stale" is damage. One that reads
        // now (just finished arriving, or a passing read error) is judged like
        // any readable copy, never written over as damage.
        const cs = await this.copyState(folder);
        if (cs.state === "readable" && cs.copy) return judge(cs.copy);
        if (cs.state === "absent") return put();
        return cs.state === "stale" ? put() : "failed";
      });
    } catch { return "failed"; }
  }

  /** 0.669.4: key files opened on this device in this run, or (0.669.5) made on
   *  it: whole, as one string each (nothing secret in them). Only one of these
   *  is ever written back over an older file. */
  private openedFiles = new Set<string>();
  /** 0.683.2: opened, but its signature is wrong: never sent out. */
  markUnsure(sk: StashKey): void { this.unsureFiles.add(JSON.stringify(sk)); }
  private unsureFiles = new Set<string>();
  markOpened(sk: StashKey): void { this.openedFiles.add(JSON.stringify(sk)); }
  wasOpened(sk: StashKey): boolean { return this.openedFiles.has(JSON.stringify(sk)); }

  /** 0.633.0: copy path → when THIS device first saw it present but unreadable
   *  (this session's clock) and a fingerprint of what it held then. See
   *  copyLooksMidSync. Cleared whenever the copy is found absent, read
   *  successfully (readPath, which every read and write goes through) or written
   *  (writeCopy); review round 3: clearing it only inside copyLooksMidSync left a
   *  record from an earlier, settled sync that made the next arrival look old. */
  private unreadableSince = new Map<string, { first: number; sig: string }>();

  /** 0.633.0 (blind review round 2): the visible copy is present but can't be
   *  read, and this device first saw it that way less than COPY_STALE_MS ago:
   *  probably a file still arriving by sync, which may be a key that REPLACED
   *  the one this device has. Timed by this session's own clock, never the
   *  file's modified time: Obsidian Sync writes a downloaded file with the
   *  SENDING device's mtime, so that says nothing about when it arrived, and a
   *  sender whose clock runs ahead would make it look "recent" for good. A copy
   *  that's absent or readable clears the record. Used by write() (refuse rather
   *  than overwrite it) and by EncryptionService (keep the loaded key rather than
   *  step back to the older hidden file). Bounded: after COPY_STALE_MS of the SAME
   *  unreadable bytes it counts as damaged, not arriving; different bytes (a new
   *  arrival, or one still growing) start the clock again. */
  async copyLooksMidSync(folder: string): Promise<boolean> {
    return (await this.copyState(folder)).state === "arriving";
  }

  /** Fix review 7: what copyLooksMidSync found, told apart. "absent": no copy;
   *  "readable": it reads now (`copy` is it), so the caller must judge it as a
   *  readable copy (key id, revision, replaces), never as damage; "arriving":
   *  unreadable and first seen that way (these bytes) less than COPY_STALE_MS
   *  ago; "stale": the same unreadable bytes for COPY_STALE_MS, so damaged.
   *  Only "stale" may be written over as damage: a copy whose first read
   *  failed (half-arrived, or a passing read error) and that reads on this
   *  look may be a newer revision or a key that replaced this one. */
  async copyState(folder: string): Promise<{ state: "absent" | "readable" | "arriving" | "stale"; copy?: StashKey }> {
    const p = this.copyPath(folder);
    let present = true;
    try { present = await this.a.exists(p); } catch { present = true; }   // can't tell → assume it's there
    if (!present) { this.unreadableSince.delete(p); return { state: "absent" }; }
    let raw: string | null = null;
    try { raw = await this.a.read(p); } catch { raw = null; }
    if (raw !== null) {
      try {
        const j = JSON.parse(raw) as unknown;
        if (this.validate(j)) { this.unreadableSince.delete(p); return { state: "readable", copy: j }; }
      } catch { /* unreadable */ }
    }
    const sig = raw === null ? "(can't read)" : `${raw.length}:${fnv1a(raw)}`;
    const t = this.clock();
    const rec = this.unreadableSince.get(p);
    if (!rec || rec.sig !== sig) { this.unreadableSince.set(p, { first: t, sig }); return { state: "arriving" }; }
    return { state: t - rec.first < COPY_STALE_MS ? "arriving" : "stale" };
  }

  /** True when `folder` contains no visible file or subfolder (dot-named entries
   *  don't count). False if it can't be listed, so an error never blocks a copy. */
  /** 0.662.0: `from` was moved to `to` by sync, which carries only visible
   *  files: bring the hidden `.stashkey` left in the empty shell along, when
   *  the new place has none and no copy of another key. Returns the key file
   *  in the new place now, or null. Nothing is ever written over. */
  async moveLeftBehindKey(from: string, to: string): Promise<StashKey | null> {
    return this.withLock(to, async () => {
      const there = await this.read(to);
      const left = await this.readPath(this.keyPath(from));
      const fits = !there || (left && (keyLineage(there).includes(left.keyId) || keyLineage(left).includes(there.keyId)));
      if (left && fits && !(await this.a.exists(this.keyPath(to))) && await this.noVisibleFiles(from)
        && (there || !(await this.a.exists(this.copyPath(to))))) {
        try { await this.a.rename(this.keyPath(from), this.keyPath(to)); } catch { /* it stays where it was */ }
      }
      return this.read(to);
    });
  }

  /** 0.662.2: nothing but hidden files, at any depth: sync removes files, and
   *  can leave the empty folders. False when a listing fails. */
  async noVisibleFiles(folder: string): Promise<boolean> {
    const visible = (p: string) => !p.slice(p.lastIndexOf("/") + 1).startsWith(".");
    try {
      const todo = [folder.replace(/\/+$/, "")];
      for (let d = todo.pop(); d !== undefined; d = todo.pop()) {
        const l = await this.a.list(d);
        if ((l.files ?? []).some(visible)) return false;
        todo.push(...(l.folders ?? []).filter(visible));
      }
      return true;
    } catch { return false; }
  }

  async onlyHiddenFiles(folder: string): Promise<boolean> {
    const base = folder.replace(/\/+$/, "");
    try {
      const l = await this.a.list(base);
      const visible = (p: string) => !p.slice(p.lastIndexOf("/") + 1).startsWith(".");
      return !(l.files ?? []).some(visible) && !(l.folders ?? []).some(visible);
    } catch { return false; }
  }

  /** The staged, verified, rollback-protected write behind `write()` — see the
   *  rules on `write()`. Throws if `path` could not be written intact. */
  private async writeAtomic(path: string, tmp: string, bak: string, body: string): Promise<void> {
    // Stage into the temp file and prove it landed intact BEFORE touching the target.
    try {
      await this.a.write(tmp, body);
      if ((await this.a.read(tmp)) !== body) throw new Error("verify failed");
    } catch (e) {
      try { if (await this.a.exists(tmp)) await this.a.remove(tmp); } catch { /* best-effort */ }
      throw unwritten(`Couldn't stage the folder key file (${path}): ${(e as Error).message}. Nothing was changed.`);
    }

    // Preserve the previous good key so a failed overwrite is recoverable.
    let hadPrev = false;
    let prevBody: string | null = null;    // round 52: kept in memory for the restore
    try {
      if (await this.a.exists(path)) {
        const prev = await this.a.read(path);
        // Round 53: `hadPrev` = there was an old file to put back (kept in
        // memory), whether or not its `.bak` write works.
        if (prev) { prevBody = prev; hadPrev = true; await this.a.write(bak, prev); }
      }
    } catch { /* best-effort — a missing backup must not block the write */ }

    let placed = false;
    try { await this.a.rename(tmp, path); placed = true; }
    catch {
      // rename-over-existing is unsupported by some adapters. Write over the target
      // directly rather than removing it first — see rule 1 above.
      try { await this.a.write(path, body); placed = true; } catch { /* verified below */ }
      try { if (await this.a.exists(tmp)) await this.a.remove(tmp); } catch { /* best-effort */ }
    }

    // Final read-back. If the target is wrong, put the old key back rather than
    // leaving the folder with a truncated or absent key file.
    let ok = false;
    try { ok = placed && (await this.a.read(path)) === body; } catch { ok = false; }
    if (!ok) {
      // 0.639.0 (review round 29): say "restored" only when putting it back worked.
      let restored = false;
      // Round 51: "restored" only when the file reads back as the old one.
      if (hadPrev) {
        // Round 52: from the copy in memory, checked against it (the `.bak`
        // write is never read back and could itself be damaged).
        try {
          const body0 = prevBody ?? await this.a.read(bak);
          await this.a.write(path, body0);
          restored = prevBody !== null && (await this.a.read(path)) === prevBody;
        } catch { /* nothing more we can do */ }
      }
      // Round 30: with no previous file, a new one may still have been placed.
      const what = restored ? "The previous key was restored."
        : hadPrev ? "Putting the previous key back failed too, so the file may hold the new key."
        : placed ? "A new key file may have been left in place."
        : "No key file was created.";
      const err = new Error(`Couldn't write the folder key file (${path}). ${what} Don't encrypt this folder until this is resolved.`);
      // Round 49: put back as it was (byte for byte) = nothing written.
      if (restored) (err as UnwrittenError).nothingWritten = true;
      throw err;
    }
    try { if (await this.a.exists(bak)) await this.a.remove(bak); } catch { /* harmless leftover */ }
  }

  /** Delete a folder's key file (used by remove-encryption). Swallows "not found".
   *  0.615.0: the visible copy too, or the folder would still look encrypted.
   *  Confirming review of round 2: with `checked` (the key the caller
   *  checked), a file holding another key (or one that can't be read, e.g.
   *  still syncing in) is kept: a key that replaced the checked one since
   *  (Replace key, or another device making the folder secure) was erased
   *  with its copy. Confirming review 2: a file holding a key the checked
   *  one REPLACED goes too (a device that adopted a Replace key from sync
   *  has the old key in `.stashkey`): kept, it came back at the next start.
   *  Returns the paths kept. */
  async remove(folder: string, checked?: StashKey): Promise<string[]> {
    return this.withLock(folder, async () => {
      const kept: string[] = [];
      const paths = [this.keyPath(folder), this.copyPath(folder)];
      let toRemove = paths;
      if (checked !== undefined) {
        // Read both first. Confirming review 6: a folder with ANY file kept (one
        // it can't read, a different or newer key) keeps BOTH: deleting the
        // other file left the folder "kept" on a key no file held any more,
        // and notes locked under it this session couldn't be opened after a
        // restart. The folder stays encrypted, so nothing is half-removed.
        const seen: Array<{ path: string; kind: "absent" | "unreadable" | "match" | "other" }> = [];
        for (const path of paths) {
          let text: string | null = null;
          try { if (await this.a.exists(path)) text = await this.a.read(path); } catch { seen.push({ path, kind: "unreadable" }); continue; }
          if (text === null) { seen.push({ path, kind: "absent" }); continue; }
          const sk = this.parseKeyText(text);
          // Confirming review 4: and a NEWER revision of the checked key (a
          // folder converted to secure keeps its key id and bumps the rev).
          seen.push({ path, kind: !sk ? "unreadable" : isCheckedOrOlder(sk, checked) ? "match" : "other" });
        }
        if (seen.some((x) => x.kind === "unreadable" || x.kind === "other")) return seen.filter((x) => x.kind !== "absent").map((x) => x.path);
        toRemove = seen.filter((x) => x.kind === "match").map((x) => x.path);
      }
      for (let i = 0; i < toRemove.length; i++) {
        const path = toRemove[i];
        try { await this.a.remove(path); continue; } catch { /* failed, or already gone: checked */ }
        // Confirming review 3: a delete that failed (a sync client holding
        // the file: EBUSY) left the key while the caller said it was gone,
        // and it came back at the next start. Still there = kept. Confirming
        // review 10: only after a FAILED delete; one that worked is trusted
        // (Windows "delete pending" and a stale share cache still report the
        // file, which kept the folder on a key no file held). And it stops
        // there: the hidden file failing left the copy deleted, so devices
        // that only had the copy lost the key while this one kept it.
        // Confirming review 11: stopping is for the checked removal only;
        // without a checked key (the migration's rollback) every file is
        // still tried, as before.
        let still = true;
        try { still = await this.a.exists(path); } catch { still = true; }
        if (!still) continue;
        if (checked === undefined) { kept.push(path); continue; }
        kept.push(...toRemove.slice(i)); break;
      }
      return kept;
    });
  }

  // ---- crypto (pure; no session state) --------------------------------------

  /** Mint a fresh DEK, wrap it under `password`, and build the StashKey to persist.
   *  Returns the StashKey AND the raw DEK (caller caches it in the session, then
   *  should zero its copy when done). */
  async create(folder: string, password: string, keyId?: string): Promise<{ sk: StashKey; dek: Uint8Array }> {
    if (!password) throw new Error("Password required.");
    const dek = crypto.getRandomValues(new Uint8Array(DEK_LEN));
    const w = await encryptStash(dek, password);
    const sk: StashKey = {
      v: 1,
      keyId: keyId ?? newId(8),
      folderPath: folder.replace(/\/+$/, ""),
      slots: [{ id: newId(8), label: "Folder password", wrapped: b64(w.data), kdf: w.kdf, createdAt: iso() }],
      createdAt: iso(),
    };
    return { sk, dek };
  }

  /** Try every slot's wrap against `password`; return the DEK (caller owns/zeros)
   *  or null. Rejects a wrong-length unwrapped DEK rather than using garbage as an
   *  AES key (matches EncryptionService's guard). */
  async unlock(sk: StashKey, password: string): Promise<Uint8Array | null> {
    for (const slot of sk.slots) {
      try {
        const dek = await decryptStash(unb64(slot.wrapped), password);
        if (dek.length !== DEK_LEN) { dek.fill(0); continue; }
        return dek;
      } catch { /* wrong password for this slot — try the next */ }
    }
    return null;
  }

  /** 0.639.0 (review round 34): as unlock(), but a check that couldn't RUN is
   *  not read as "wrong password". A wrong password fails AES-GCM's tag check
   *  (OperationError); anything else (Argon2id short of memory, a damaged
   *  slot) throws KEY_CHECK_FAILED when no slot opened. For decisions where
   *  "doesn't open" changes what happens next (Make a recovery key's "does
   *  this device keep the password"). */
  async unlockStrict(sk: StashKey, password: string): Promise<Uint8Array | null> {
    let unsure = false;
    for (const slot of sk.slots) {
      try {
        const dek = await decryptStash(unb64(slot.wrapped), password);
        if (dek.length !== DEK_LEN) { dek.fill(0); continue; }
        return dek;
      } catch (e) {
        if ((e as { name?: unknown } | null)?.name !== "OperationError") unsure = true;
      }
    }
    if (unsure) throw new Error(KEY_CHECK_FAILED);
    return null;
  }

  /** Re-wrap the PRIMARY slot under a new password. Content is untouched — the DEK
   *  is unchanged, only its wrap changes (instant password change). The recovery
   *  slot, if any, is preserved (it still wraps the same DEK). */
  async changePassword(sk: StashKey, dek: Uint8Array, newPassword: string): Promise<StashKey> {
    if (!newPassword) throw new Error("Password required.");
    const w = await encryptStash(dek, newPassword);
    const others = sk.slots.filter((s) => s.recovery);
    const primary: StashKeySlot = { id: newId(8), label: "Folder password", wrapped: b64(w.data), kdf: w.kdf, createdAt: iso() };
    return { ...sk, slots: [primary, ...others] };
  }

  /** 0.634.0: a secure folder's "Set your own password": lock the SAME DEK with
   *  `password` as the new primary and keep the generated key's slot unchanged
   *  behind it (ownPasswordSlots). Content is untouched. The slot shape is
   *  checked BEFORE the Argon2id run, so a refusal is quick. The caller has
   *  checked the password (securePasswordProblem) and that `dek` is this key's. */
  async setOwnPassword(sk: StashKey, dek: Uint8Array, password: string): Promise<StashKey> {
    if (!password) throw new Error("Password required.");
    recoveryKeySlotOf(sk);                               // throws before the slow part
    const w = await encryptStash(dek, password);
    // Blind review: encryptStash quietly falls back to PBKDF2 when Argon2id
    // fails (e.g. its memory can't be had on a phone just then). A person's
    // own password is far weaker than the generated key, and this key file
    // syncs to every device, so it must get the strong lock or none.
    if (w.kdf !== "argon2id") { w.data.fill(0); throw new Error(ARGON2_NEEDED); }
    const primary: StashKeySlot = { id: newId(8), label: OWN_PASSWORD_LABEL, wrapped: b64(w.data), kdf: w.kdf, createdAt: iso() };
    return { ...sk, slots: ownPasswordSlots(sk, primary) };
  }

  /** 0.639.0: "Make a recovery key…" for a secure folder whose one lock is
   *  the person's own password (ownPasswordOnly; the caller checks the
   *  converted list). Locks the SAME key with `recoveryKey` too, as a marked
   *  recovery-key slot behind the password (withRecoveryKeySlot). Nothing is
   *  re-encrypted, the password's slot is kept byte for byte. No Argon2id
   *  requirement: the key is generated (as Replace key's). The shape is
   *  checked before the slow lock step. */
  async addRecoveryKey(sk: StashKey, dek: Uint8Array, recoveryKey: string): Promise<StashKey> {
    if (!recoveryKey) throw new Error("Recovery key required.");
    if (!oneOrdinarySlot(sk)) throw new Error(NOT_PASSWORD_ONLY);   // before the slow part
    const w = await encryptStash(dek, recoveryKey);
    const slot: StashKeySlot = { id: newId(8), label: RECOVERY_KEY_LABEL, wrapped: b64(w.data), kdf: w.kdf, createdAt: iso() };
    return { ...sk, slots: withRecoveryKeySlot(sk, slot) };
  }

  /** 0.639.0: "Change password…" for a secure folder whose one lock is the
   *  person's own password and that has no recovery key (ownPasswordOnly):
   *  the one slot is replaced by `password`'s, so the old password stops
   *  opening it. Content is untouched. Argon2id or nothing, as
   *  setOwnPassword. The shape is checked before the slow lock step. */
  async replaceOwnPasswordOnly(sk: StashKey, dek: Uint8Array, password: string): Promise<StashKey> {
    if (!password) throw new Error("Password required.");
    if (!oneOrdinarySlot(sk)) throw new Error(NOT_PASSWORD_ONLY);   // before the slow part
    const w = await encryptStash(dek, password);
    if (w.kdf !== "argon2id") { w.data.fill(0); throw new Error(ARGON2_NEEDED); }
    const primary: StashKeySlot = { id: newId(8), label: OWN_PASSWORD_LABEL, wrapped: b64(w.data), kdf: w.kdf, createdAt: iso() };
    return { ...sk, slots: [primary] };
  }

  /** Add or replace the OPTIONAL recovery slot (a second password that unlocks the
   *  same DEK). Decision #2 in the plan — start with recovery, simplify later. */
  async setRecovery(sk: StashKey, dek: Uint8Array, recoveryPassword: string): Promise<StashKey> {
    if (!recoveryPassword) throw new Error("Recovery password required.");
    if (hasOwnPassword(sk)) throw new Error(RECOVERY_KEY_HELD);   // 0.634.0
    const w = await encryptStash(dek, recoveryPassword);
    const primary = sk.slots.filter((s) => !s.recovery);
    const rec: StashKeySlot = { id: newId(8), label: "Recovery password", wrapped: b64(w.data), kdf: w.kdf, createdAt: iso(), recovery: true };
    return { ...sk, slots: [...primary, rec] };
  }

  /** Drop the recovery slot (keeps only the primary password). */
  removeRecovery(sk: StashKey): StashKey {
    if (hasOwnPassword(sk)) throw new Error(RECOVERY_KEY_HELD);   // 0.634.0
    return { ...sk, slots: sk.slots.filter((s) => !s.recovery) };
  }

  hasRecovery(sk: StashKey): boolean {
    return sk.slots.some((s) => s.recovery);
  }
}
