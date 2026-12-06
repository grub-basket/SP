// Run via `node scripts/tests/run.mjs`.
// 0.635.0: secure folders step 7, "Replace key". The replacement key file
// (src/secure-key-replace.ts, REAL crypto: previous keys locked under the new
// key, the proof, the slots) and the read-only key ring in the note and file
// decoders (secureKeyFor).
import {
  previousKeysOf, wrapPreviousKeys, unwrapPreviousKeys, makeReplaceProof, checkReplaceProof,
  directlyReplaced, pickReplacementKeyId, buildReplacementKey, keychainKey6, TOO_MANY_REPLACEMENTS,
  type RingKey,
} from "../../src/secure-key-replace";
import {
  recoveryKeySlotOf, hasOwnPassword, supersedes, replacedIds, MAX_REPLACED_KEYS, OWN_PASSWORD_LABEL, RECOVERY_KEY_LABEL,
  type StashKey,
} from "../../src/folder-keystore";
import { generateRecoveryKey } from "../../src/recovery-key";
import { decryptStash } from "../../src/stash-crypto";
import {
  encodeSecureNote, decodeSecureNote, decodeSecureHeader, parseSecureFile, secureKeyFor,
  type SecureKey, type SecureNoteHeader,
} from "../../src/secure-note-format";
import { encodeSecureFile, decodeSecureFile, inspectSecureFile, type SecureFileInfo } from "../../src/secure-file-format";
import { ROOT_ID } from "../../src/types";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const rnd = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));
const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
const oldKey = (over: Partial<StashKey> = {}): StashKey => ({
  v: 1, keyId: "k1aaaaaa", folderPath: "Sec", createdAt: "2026-12-01T00:00:00Z",
  slots: [{ id: "s1", label: "Recovery key", wrapped: "x", kdf: "argon2id", createdAt: "2026-12-01T00:00:00Z" }],
  ...over,
});
const opens = async (wrapped: string, secret: string, dek: Uint8Array): Promise<boolean> => {
  try { return same(await decryptStash(new Uint8Array(Buffer.from(wrapped, "base64")), secret), dek); } catch { return false; }
};

// ---- previousKeysOf: malformed entries never break the file ----
{
  eq(previousKeysOf({ keyId: "a" }), [], "absent → none");
  eq(previousKeysOf({ keyId: "a", previousKeys: "junk" as any }), [], "not a list → none");
  eq(previousKeysOf({ keyId: "a", previousKeys: [null, 5, { keyId: "b" }, { keyId: "", wrapped: "w" }, { keyId: "a", wrapped: "w" },
    { keyId: "c", wrapped: "w1" }, { keyId: "c", wrapped: "w2" }, { keyId: "x".repeat(65), wrapped: "w" }, { keyId: "d", wrapped: "w3" }] as any }),
    [{ keyId: "c", wrapped: "w1" }, { keyId: "d", wrapped: "w3" }], "keeps well-formed, first of each id, never its own id");
}

// ---- previous keys round trip; locked to both ids ----
{
  const newDek = rnd(), k1 = rnd(), k0 = rnd();
  const prev = await wrapPreviousKeys("knew0001", newDek, [{ keyId: "k1", dek: k1 }, { keyId: "k0", dek: k0 }, { keyId: "k1", dek: k1 }, { keyId: "knew0001", dek: newDek }]);
  eq(prev.map((p) => p.keyId), ["k1", "k0"], "one entry per key, never the key itself");
  const back = await unwrapPreviousKeys({ keyId: "knew0001", previousKeys: prev }, newDek);
  eq(back.failed, [], "all open with the new key");
  assert(same(back.keys[0].dek, k1) && same(back.keys[1].dek, k0), "the same bytes come back");
  const wrong = await unwrapPreviousKeys({ keyId: "knew0001", previousKeys: prev }, rnd());
  eq([wrong.keys.length, wrong.failed], [0, ["k1", "k0"]], "another key opens none");
  // Moved to another key file (a different id) or relabelled: refused by the AAD.
  const moved = await unwrapPreviousKeys({ keyId: "kother01", previousKeys: prev }, newDek);
  eq(moved.failed, ["k1", "k0"], "an entry moved to another key id doesn't open");
  const relabel = await unwrapPreviousKeys({ keyId: "knew0001", previousKeys: [{ keyId: "k0", wrapped: prev[0].wrapped }] }, newDek);
  eq(relabel.failed, ["k0"], "an entry relabelled as another key doesn't open");
  const damaged = await unwrapPreviousKeys({ keyId: "knew0001", previousKeys: [{ keyId: "k1", wrapped: "!!notbase64" }] }, newDek);
  eq(damaged.failed, ["k1"], "a damaged entry is reported, not thrown");
  let threw = false;
  try { await wrapPreviousKeys("n", newDek, [{ keyId: "short", dek: new Uint8Array(5) }]); } catch { threw = true; }
  assert(threw, "a wrong-length old key is refused when wrapping");
}

// ---- the proof ----
{
  const d1 = rnd();
  const base = { keyId: "k2", replaces: ["k0", "k1"], previousKeys: [{ keyId: "k1", wrapped: "AAAA" }] };
  eq(directlyReplaced(base), "k1", "the last of the line is the key directly replaced");
  eq(await checkReplaceProof({ keyId: "k1" }, d1), "none", "a key that replaces nothing has nothing to check");
  const proof = await makeReplaceProof(base, d1);
  eq(await checkReplaceProof({ ...base, proof }, d1), "ok", "made with the old key → ok");
  eq(await checkReplaceProof({ ...base, proof }, rnd()), "bad", "checked with another key → bad");
  eq(await checkReplaceProof(base, d1), "bad", "a replacing key without a proof → bad");
  eq(await checkReplaceProof({ ...base, proof: "x" }, d1), "bad", "malformed → bad");
  eq(await checkReplaceProof({ ...base, keyId: "k3", proof }, d1), "bad", "copied onto another key id → bad");
  eq(await checkReplaceProof({ ...base, previousKeys: [{ keyId: "k1", wrapped: "BBBB" }], proof }, d1), "bad", "previous keys swapped → bad");
  eq(await checkReplaceProof({ ...base, replaces: ["k0", "k1", "k9"], proof }, d1), "bad", "a longer line (directly replacing another key) → bad");
  // Slots aren't covered: a later password change keeps the proof.
  eq(await checkReplaceProof({ ...base, slots: [{ id: "new" }], proof } as any, d1), "ok", "a slot change keeps it valid");
}

// ---- the new key id never shares its keychain characters with the line ----
{
  const old = oldKey({ keyId: "abcdef12", replaces: ["zyxwvu99"] });
  const tries = ["abcdefzz", "zyxwvuaa", "qrstuv11"];
  eq(pickReplacementKeyId(old, () => tries.shift()!), "qrstuv11", "skips ids whose first six characters a line key has");
  eq(keychainKey6("Ab-Cd_EF12"), "abcdef", "keychain characters: lowercase letters and digits, six");
}

// ---- the replacement key itself (real Argon2id) ----
{
  const d1 = rnd(), d0 = rnd();
  const old = oldKey({ replaces: ["k0aaaaaa"] });
  const ring: RingKey[] = [{ keyId: old.keyId, dek: d1 }, { keyId: "k0aaaaaa", dek: d0 }];
  const rk = generateRecoveryKey();
  const pw = "a brand new password for the folder";

  // With a password: 0.634.0's shape.
  const a = await buildReplacementKey(old, ring, { recoveryKey: rk, password: pw });
  assert(a.sk.keyId !== old.keyId && !replacedIds(old).includes(a.sk.keyId), "a new key id");
  eq(a.sk.replaces, ["k0aaaaaa", "k1aaaaaa"], "replaces the old line, the old key last");
  assert(supersedes(a.sk, old), "the new key supersedes the old one (0.633.0 rules)");
  eq(a.sk.slots.map((s) => [s.label, !!s.recovery, !!s.recoveryKey]), [[OWN_PASSWORD_LABEL, false, false], [RECOVERY_KEY_LABEL, true, true]], "slots: own password, then the marked recovery key");
  eq(a.sk.slots[0].kdf, "argon2id", "the own password is locked with Argon2id");
  assert(hasOwnPassword(a.sk), "counts as having an own password");
  eq(recoveryKeySlotOf(a.sk).id, a.sk.slots[1].id, "0.634.0 finds its recovery key (a later change keeps it)");
  assert(await opens(a.sk.slots[0].wrapped, pw, a.dek), "the new password opens the new key");
  assert(await opens(a.sk.slots[1].wrapped, rk, a.dek), "the new recovery key opens the new key");
  assert(!same(a.dek, d1), "a different folder key");
  const back = await unwrapPreviousKeys(a.sk, a.dek);
  eq(back.keys.map((k) => k.keyId), ["k1aaaaaa", "k0aaaaaa"], "carries the old key and the one before it");
  assert(same(back.keys[0].dek, d1) && same(back.keys[1].dek, d0), "with their real bytes");
  eq(await checkReplaceProof(a.sk, d1), "ok", "its proof checks with the old key");
  eq(await checkReplaceProof(a.sk, d0), "bad", "and not with an older one");

  // Without a password: a fresh secure folder's shape.
  const b = await buildReplacementKey(old, ring, { recoveryKey: rk });
  eq(b.sk.slots.length, 1, "one slot");
  eq([!!b.sk.slots[0].recovery, !!b.sk.slots[0].recoveryKey], [false, false], "the generated key as the only (primary) slot");
  assert(!hasOwnPassword(b.sk), "no own password yet");
  eq(recoveryKeySlotOf(b.sk).id, b.sk.slots[0].id, "\"Set your own password\" later finds the key (first-time shape)");
  assert(await opens(b.sk.slots[0].wrapped, rk, b.dek), "the recovery key opens it");

  // Refusals.
  const refuses = async (f: () => Promise<unknown>, m: string): Promise<void> => {
    let threw = false;
    try { await f(); } catch { threw = true; }
    assert(threw, m);
  };
  await refuses(() => buildReplacementKey(old, [{ keyId: "other", dek: d1 }], { recoveryKey: rk }), "the old key must come first");
  await refuses(() => buildReplacementKey(old, [], { recoveryKey: rk }), "an empty ring");
  const carrying = { ...old, previousKeys: [{ keyId: "k0aaaaaa", wrapped: "w" }] };
  await refuses(() => buildReplacementKey(carrying, [{ keyId: old.keyId, dek: d1 }], { recoveryKey: rk }), "an older key the old file carries must be in the ring");
  let msg = "";
  const full = oldKey({ replaces: Array.from({ length: MAX_REPLACED_KEYS }, (_, i) => `r${i}`) });
  try { await buildReplacementKey(full, [{ keyId: full.keyId, dek: d1 }], { recoveryKey: rk }); } catch (e) { msg = (e as Error).message; }
  eq(msg, TOO_MANY_REPLACEMENTS, "a full line is refused (the oldest would fall off)");
}

// ---- the read-only key ring in the decoders ----
{
  const K1: SecureKey = { keyId: "k1", dek: rnd() };
  const K0: SecureKey = { keyId: "k0", dek: rnd() };
  const K2: SecureKey = { keyId: "k2", dek: rnd(), previous: [K1, K0] };
  const header: SecureNoteHeader = { v: 1, id: "note01", parent: ROOT_ID, created: "2026-12-02T00:00:00Z", title: "t", tags: [], links: [], attachments: [], fm: {} };
  const old = await encodeSecureNote({ header, body: "old text" }, K1);
  const r = await decodeSecureNote(old, K2, { expectedNoteId: "note01" });
  assert(r.ok && r.value.body === "old text" && r.value.prefix.keyId === "k1", "a note sealed with an older key opens through the ring");
  assert((await decodeSecureHeader(old, K2)).ok, "its header too");
  const none = await decodeSecureNote(old, { keyId: "k2", dek: K2.dek });
  assert(!none.ok && none.reason === "other-key", "without the ring: other-key, as before");
  const resealed = await encodeSecureNote({ header, body: "old text" }, K2);
  const p = parseSecureFile(resealed);
  assert(p.ok && p.value.prefix.keyId === "k2", "a write with the ring key seals with the CURRENT key");
  const r2 = await decodeSecureNote(resealed, { keyId: "k2", dek: K2.dek });
  assert(r2.ok && r2.value.body === "old text", "and opens with the current key alone");
  eq(secureKeyFor(K2, "k0"), K0, "secureKeyFor finds an older key");
  eq(secureKeyFor(K2, "k9"), null, "and nothing for a key not in the ring");
  eq(secureKeyFor({ keyId: "k2", dek: K2.dek, previous: [{ keyId: "k1", dek: new Uint8Array(5) }] }, "k1"), null, "a ring entry of the wrong length is never used");
  const wrongDek: SecureKey = { keyId: "k2", dek: K2.dek, previous: [{ keyId: "k1", dek: rnd() }] };
  const w = await decodeSecureNote(old, wrongDek);
  assert(!w.ok && w.reason === "decrypt-failed", "a ring entry with the wrong bytes: decrypt-failed, never garbage");

  const data = new TextEncoder().encode("file bytes");
  const info: SecureFileInfo = { v: 1, id: "f".repeat(32), name: "a.txt", type: "text/plain", size: data.length, created: "2026-12-02T00:00:00Z" };
  const fOld = await encodeSecureFile(info, data, K0);
  const fr = await decodeSecureFile(fOld, K2);
  assert(fr.ok && same(fr.value.data, data), "a file sealed with an older key opens through the ring");
  const fNew = await encodeSecureFile(info, data, K2);
  const fp = inspectSecureFile(fNew);
  assert(fp.ok && fp.value.keyId === "k2", "a file written with the ring key is sealed with the current key");
  const fNone = await decodeSecureFile(fOld, { keyId: "k2", dek: K2.dek });
  assert(!fNone.ok && fNone.reason === "other-key", "without the ring: other-key");
}
