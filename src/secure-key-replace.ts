// 0.635.0: secure folders step 7, "Replace key" (design §4, Q1-A, Q2-A). The
// key-file half of it, pure (no `obsidian` import, no vault access), so
// scripts/tests/secure-key-replace.test.ts can run it with the REAL crypto
// (folder-keystore.ts is bundled with a crypto stub in the tests; this module
// isn't).
//
// A replacement key file is an ordinary StashKey (folder-keystore.ts) with:
// - a NEW folder key (DEK) and key id;
// - `replaces`: the 0.633.0 line (every key it replaced, the one it directly
//   replaced last), so every device adopts it over the old one;
// - `previousKeys`: every older folder key, each locked under the NEW key
//   (Q2-A: kept for good). Whoever opens the new key can read notes and files
//   still sealed with an older one: the re-encrypt goes one file at a time and
//   can be stopped, and a device that was offline may still write with the old
//   key for a while;
// - `proof`: an HMAC under the key it directly replaced, over its own id, that
//   key's id and its `previousKeys`. A device that holds the old key in memory
//   checks it before adopting the new file, so a key file planted by someone
//   without the old key (only write access to the synced files) is refused
//   there. Someone who has the OLD password can make a valid one; that is the
//   case Replace key exists to end, and it ends once the new key is in place
//   (a later planted key must prove the NEW key, which they don't have);
// - slots: the person's new password (Argon2id only) and the NEW recovery key
//   (Q1-A), in 0.634.0's shape; or the new recovery key alone, in a fresh
//   secure folder's shape, when no password was chosen.
//
// Nothing here writes anything. Keys arrive and leave as byte arrays the caller
// owns and zeroes.
import { encryptStash, encryptWithKey, decryptWithKey } from "./stash-crypto";
import { newId } from "./id-service";
import {
  ARGON2_NEEDED, OWN_PASSWORD_LABEL, RECOVERY_KEY_LABEL, MAX_REPLACED_KEYS,
  replacedIds, replacesLineFor, type StashKey, type StashKeySlot, type StashPreviousKey,
} from "./folder-keystore";

const DEK_LEN = 32;

/** A folder key in memory: its id and its 32 bytes. */
export interface RingKey { keyId: string; dek: Uint8Array }

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function unb64(s: string): Uint8Array | null {
  try {
    const bin = atob(s);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch { return null; }
}
const iso = (): string => new Date().toISOString();
const enc = new TextEncoder();
const okId = (x: unknown): x is string => typeof x === "string" && x.length > 0 && x.length <= 64;
const bs = (u: Uint8Array): BufferSource => u as unknown as BufferSource;

/** The six characters of a key id that its keychain names carry
 *  (recovery-key.ts folderKeychainId). */
export function keychainKey6(keyId: string): string {
  return (keyId || "").toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6);
}

/** `sk`'s previous keys, cleaned: well-formed entries only (an id of 1–64
 *  characters that isn't `sk`'s own, a string), no repeated ids, in the
 *  order stored. A malformed field reads as "none"; it never makes the key
 *  file unreadable. */
export function previousKeysOf(sk: Pick<StashKey, "keyId"> & { previousKeys?: unknown }): StashPreviousKey[] {
  const r = sk.previousKeys;
  if (!Array.isArray(r)) return [];
  const seen = new Set<string>();
  const out: StashPreviousKey[] = [];
  for (const x of r as unknown[]) {
    const e = x as { keyId?: unknown; wrapped?: unknown } | null;
    if (!e || typeof e !== "object" || !okId(e.keyId) || typeof e.wrapped !== "string" || !e.wrapped) continue;
    if (e.keyId === sk.keyId || seen.has(e.keyId)) continue;
    seen.add(e.keyId);
    out.push({ keyId: e.keyId, wrapped: e.wrapped });
  }
  return out;
}

/** The extra authenticated data an old key is locked with: both ids, so an
 *  entry can't be moved to another key file or relabelled as another key. */
function prevAad(newKeyId: string, oldKeyId: string): Uint8Array {
  return enc.encode(`stashpad-prev-key-v1\n${newKeyId}\n${oldKeyId}`);
}

/** Lock each key of `ring` under `dek` (the new key `keyId`). */
export async function wrapPreviousKeys(keyId: string, dek: Uint8Array, ring: readonly RingKey[]): Promise<StashPreviousKey[]> {
  const out: StashPreviousKey[] = [];
  const seen = new Set<string>();
  for (const k of ring) {
    if (!okId(k.keyId) || k.keyId === keyId || seen.has(k.keyId)) continue;
    if (!(k.dek instanceof Uint8Array) || k.dek.length !== DEK_LEN) throw new Error("A previous folder key isn't 32 bytes.");
    seen.add(k.keyId);
    out.push({ keyId: k.keyId, wrapped: b64(await encryptWithKey(k.dek, dek, prevAad(keyId, k.keyId))) });
  }
  return out;
}

/** Open `sk`'s previous keys with its own `dek`. `keys`: the ones that opened
 *  (the caller owns and zeroes them); `failed`: the ids that didn't (damaged,
 *  or not locked under this key). */
export async function unwrapPreviousKeys(sk: Pick<StashKey, "keyId"> & { previousKeys?: unknown }, dek: Uint8Array): Promise<{ keys: RingKey[]; failed: string[] }> {
  const keys: RingKey[] = [];
  const failed: string[] = [];
  for (const p of previousKeysOf(sk)) {
    const bytes = unb64(p.wrapped);
    let k: Uint8Array | null = null;
    if (bytes) {
      try { k = await decryptWithKey(bytes, dek, prevAad(sk.keyId, p.keyId)); } catch { k = null; }
    }
    if (k && k.length === DEK_LEN) keys.push({ keyId: p.keyId, dek: k });
    else { k?.fill(0); failed.push(p.keyId); }
  }
  return { keys, failed };
}

/** The key `sk` directly replaced (the last of its `replaces` line), or null. */
export function directlyReplaced(sk: Pick<StashKey, "keyId"> & { replaces?: unknown }): string | null {
  const line = replacedIds(sk);
  return line.length ? line[line.length - 1] : null;
}

/** What the proof covers: the new key's id, the id of the key it directly
 *  replaced, and its previous keys exactly as stored (cleaned). Slots aren't
 *  covered: a later password change keeps the proof valid. */
function proofMessage(sk: Pick<StashKey, "keyId"> & { replaces?: unknown; previousKeys?: unknown }, direct: string): Uint8Array {
  const prev = previousKeysOf(sk).map((p) => `${p.keyId}:${p.wrapped}`).join("\n");
  return enc.encode(`stashpad-replace-proof-v1\n${sk.keyId}\n${direct}\n${prev}`);
}

async function hmacKey(dek: Uint8Array): Promise<CryptoKey> {
  if (!(dek instanceof Uint8Array) || dek.length !== DEK_LEN) throw new Error("A folder key must be 32 bytes.");
  return crypto.subtle.importKey("raw", bs(dek), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}

/** The proof for `sk` (which must replace something), made with the key it
 *  directly replaced. */
export async function makeReplaceProof(sk: Pick<StashKey, "keyId"> & { replaces?: unknown; previousKeys?: unknown }, directDek: Uint8Array): Promise<string> {
  const direct = directlyReplaced(sk);
  if (!direct) throw new Error("This key doesn't replace another one.");
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(directDek), bs(proofMessage(sk, direct)));
  return b64(new Uint8Array(sig));
}

/** Check `sk`'s proof with `directDek`, which must be the key `sk` directly
 *  replaced. "ok": it was made with that key; "bad": it wasn't, or it's
 *  missing or malformed (every key Replace key makes carries one, so a
 *  replacing key without one wasn't made by it); "none": `sk` replaces
 *  nothing, so there's nothing to check. */
export async function checkReplaceProof(sk: Pick<StashKey, "keyId"> & { replaces?: unknown; previousKeys?: unknown; proof?: unknown }, directDek: Uint8Array): Promise<"ok" | "bad" | "none"> {
  const direct = directlyReplaced(sk);
  if (!direct) return "none";
  if (typeof sk.proof !== "string") return "bad";
  const sig = unb64(sk.proof);
  if (!sig || sig.length !== 32) return "bad";
  try {
    return (await crypto.subtle.verify("HMAC", await hmacKey(directDek), bs(sig), bs(proofMessage(sk, direct)))) ? "ok" : "bad";
  } catch { return "bad"; }
}

/** A key id for the replacement: new, and different in its first six
 *  characters (the part keychain names carry) from every key in `old`'s line,
 *  so the new key's keychain entries never share a name with an old key's. */
export function pickReplacementKeyId(old: Pick<StashKey, "keyId"> & { replaces?: unknown }, mint: () => string = () => newId(8)): string {
  const taken = new Set([old.keyId, ...replacedIds(old)].map(keychainKey6));
  for (let i = 0; i < 100; i++) {
    const id = mint();
    if (okId(id) && !taken.has(keychainKey6(id))) return id;
  }
  throw new Error("Couldn't pick a new key id.");
}

/** Refusal when a key has been replaced as often as a key file can record. */
export const TOO_MANY_REPLACEMENTS = `This folder's key has been replaced ${MAX_REPLACED_KEYS} times, as many as its key file can record. Nothing was changed.`;

/** Build the replacement for `old`: a new key locked with the new recovery
 *  key (and `password`, when given), replacing `old`, carrying every key of
 *  `ring` locked under the new key, with the proof made by `ring[0]`.
 *  `ring[0]` must be `old`'s own key; the rest are the keys `old` itself
 *  carried (unwrapPreviousKeys), every one of them, or the notes still sealed
 *  with a dropped one would stop opening. The caller has checked the password
 *  (securePasswordProblem, and that it doesn't open `old`). Returns the key
 *  file and the new DEK (the caller owns and zeroes it). */
export async function buildReplacementKey(
  old: StashKey,
  ring: readonly RingKey[],
  opts: { recoveryKey: string; password?: string | null; folderPath?: string; mintId?: () => string },
): Promise<{ sk: StashKey; dek: Uint8Array }> {
  if (!ring.length || ring[0].keyId !== old.keyId) throw new Error("The folder's own key must come first.");
  if (!opts.recoveryKey) throw new Error("A recovery key is needed.");
  const line = replacesLineFor(old);
  // replacesLineFor keeps the newest MAX_REPLACED_KEYS; past that, the oldest
  // id would fall off the line and devices still on it wouldn't adopt.
  if (replacedIds(old).length >= MAX_REPLACED_KEYS) throw new Error(TOO_MANY_REPLACEMENTS);
  // Every key `old` names must be in the ring: one left out would leave its
  // notes sealed with a key nobody holding the new key can open.
  const inRing = new Set(ring.map((k) => k.keyId));
  for (const p of previousKeysOf(old)) if (!inRing.has(p.keyId)) throw new Error("One of this folder's older keys couldn't be opened, so its key can't be replaced safely. Nothing was changed.");
  const keyId = pickReplacementKeyId(old, opts.mintId);
  const dek = crypto.getRandomValues(new Uint8Array(DEK_LEN));
  try {
    const slots: StashKeySlot[] = [];
    if (opts.password) {
      const w = await encryptStash(dek, opts.password);
      // As setOwnPassword (0.634.0): the person's own password gets the strong
      // lock or none; this key file syncs to every device.
      if (w.kdf !== "argon2id") { w.data.fill(0); throw new Error(ARGON2_NEEDED); }
      slots.push({ id: newId(8), label: OWN_PASSWORD_LABEL, wrapped: b64(w.data), kdf: w.kdf, createdAt: iso() });
    }
    const r = await encryptStash(dek, opts.recoveryKey);
    const rk: StashKeySlot = { id: newId(8), label: RECOVERY_KEY_LABEL, wrapped: b64(r.data), kdf: r.kdf, createdAt: iso() };
    // With a password, 0.634.0's shape [own password, marked recovery key];
    // without, a fresh secure folder's: the generated key as the one slot.
    slots.push(opts.password ? { ...rk, recovery: true, recoveryKey: true } : rk);
    const previousKeys = await wrapPreviousKeys(keyId, dek, ring);
    const base: StashKey = {
      v: 1,
      keyId,
      folderPath: (opts.folderPath ?? old.folderPath).replace(/\/+$/, ""),
      slots,
      createdAt: iso(),
      replaces: line,
      previousKeys,
    };
    const proof = await makeReplaceProof(base, ring[0].dek);
    return { sk: { ...base, proof }, dek };
  } catch (e) { dek.fill(0); throw e; }
}
