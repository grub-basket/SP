// Run via `node scripts/tests/run.mjs`.
// 0.634.0: secure folders step 7, "Set your own password". The pure slot logic
// (src/folder-keystore.ts: recoveryKeySlotOf, ownPasswordSlots, hasOwnPassword)
// and the password rule (src/recovery-key.ts: securePasswordProblem), plus a
// REAL Argon2id round trip: the folder key wrapped under the recovery key and
// under an own password, both open it, the recovery key's slot survives a
// change byte for byte, and the old own password stops working.
// (folder-keystore.ts is bundled with the crypto stub, as in every test; this
// file imports the real stash-crypto itself.)
import {
  FolderKeystore, recoveryKeySlotOf, ownPasswordSlots, hasOwnPassword, CANT_TELL_RECOVERY_KEY, RECOVERY_KEY_HELD,
  OWN_PASSWORD_LABEL, RECOVERY_KEY_LABEL, type StashKey, type StashKeySlot,
  convertedKeyIdsOf, ownPasswordOnly, withRecoveryKeySlot, NOT_PASSWORD_ONLY,
} from "../../src/folder-keystore";
import { SECURE_PASSWORD_MIN, securePasswordProblem, generateRecoveryKey } from "../../src/recovery-key";
import { encryptStash, decryptStash } from "../../src/stash-crypto";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const slot = (id: string, extra: Partial<StashKeySlot> = {}): StashKeySlot =>
  ({ id, label: "Folder password", wrapped: `w-${id}`, kdf: { id: "argon2id" } as any, createdAt: "2026-12-01T00:00:00Z", ...extra });
const key = (slots: StashKeySlot[]): StashKey => ({ v: 1, keyId: "K1", folderPath: "Sec", slots, createdAt: "2026-12-01T00:00:00Z" });
const throws = (f: () => unknown, msg: string): void => {
  let threw = "";
  try { f(); } catch (e) { threw = (e as Error).message; }
  eq(threw, CANT_TELL_RECOVERY_KEY, msg);
};

// ---- the password rule ----
{
  eq(SECURE_PASSWORD_MIN, 20, "minimum is 20 (user decision 2026-12-01)");
  assert(securePasswordProblem("a".repeat(19)) !== null, "19 characters refused");
  eq(securePasswordProblem("correct horse battery"), null, "21 characters with spaces accepted");
  eq(securePasswordProblem("x".repeat(20)), null, "exactly 20 accepted");
  assert(securePasswordProblem(" ".repeat(25)) !== null, "only spaces refused");
  const rk = generateRecoveryKey();
  assert(securePasswordProblem(rk) !== null, "a recovery key (canonical) refused as an own password");
  assert(securePasswordProblem(rk.toLowerCase()) !== null, "a recovery key typed lowercase refused too");
  assert(securePasswordProblem(rk.replace(/-/g, " ")) !== null, "a recovery key with spaces refused too");
  const msg = securePasswordProblem(rk) ?? "";
  assert(!msg.includes(rk) && !msg.includes(rk.slice(0, 4)), "the refusal never repeats the key");
  assert(securePasswordProblem(undefined as unknown as string) !== null, "not a string → refused, no throw");
}

// ---- first time: the generated key's single slot moves behind the password ----
{
  const k = slot("gen1");
  const sk = key([k]);
  eq(hasOwnPassword(sk), false, "a fresh secure key has no own password");
  const kept = recoveryKeySlotOf(sk);
  eq([kept.id, kept.wrapped, kept.createdAt, (kept.kdf as any).id], [k.id, k.wrapped, k.createdAt, "argon2id"], "the key's slot is kept exactly (id, wrap, date, kdf)");
  eq([kept.recovery, kept.recoveryKey, kept.label], [true, true, RECOVERY_KEY_LABEL], "marked recovery + recoveryKey, relabelled");
  const p = slot("own1", { label: OWN_PASSWORD_LABEL, recovery: true, recoveryKey: true } as any);
  const out = ownPasswordSlots(sk, p);
  eq(out.map((s) => s.id), ["own1", "gen1"], "new password first (the primary), then the key");
  eq([out[0].recovery, out[0].recoveryKey], [undefined, undefined], "the primary never carries the recovery marks");
  assert(hasOwnPassword({ slots: out }), "now has an own password");
  eq(sk.slots[0].recoveryKey, undefined, "pure: the input key file isn't changed");
}

// ---- change: only the own password is replaced ----
{
  const sk = key([slot("own1", { label: OWN_PASSWORD_LABEL }), slot("gen1", { label: RECOVERY_KEY_LABEL, recovery: true, recoveryKey: true })]);
  const out = ownPasswordSlots(sk, slot("own2", { label: OWN_PASSWORD_LABEL }));
  eq(out.map((s) => s.id), ["own2", "gen1"], "old own password dropped, key kept");
  eq(out[1].wrapped, "w-gen1", "key's wrap unchanged");
  // Just the marked key (own password slot somehow gone): still fine.
  eq(ownPasswordSlots(key([slot("gen1", { recovery: true, recoveryKey: true })]), slot("own3")).map((s) => s.id), ["own3", "gen1"], "[K] alone → [new, K]");
}

// ---- shapes it refuses rather than guess ----
{
  throws(() => recoveryKeySlotOf(key([])), "no slots");
  throws(() => recoveryKeySlotOf(key([slot("a"), slot("b")])), "two unmarked slots (which is the key?)");
  throws(() => recoveryKeySlotOf(key([slot("a"), slot("r", { recovery: true })])), "0.617.0 test build: key + recovery password");
  throws(() => recoveryKeySlotOf(key([slot("r", { recovery: true })])), "a lone recovery-password slot");
  throws(() => recoveryKeySlotOf(key([slot("a", { recovery: true, recoveryKey: true }), slot("b", { recovery: true, recoveryKey: true })])), "two marked keys");
  throws(() => recoveryKeySlotOf(key([slot("p"), slot("k", { recovery: true, recoveryKey: true }), slot("x")])), "three slots");
  throws(() => recoveryKeySlotOf(key([slot("p", { recovery: true }), slot("k", { recovery: true, recoveryKey: true })])), "marked key + a recovery password");
  throws(() => recoveryKeySlotOf(key([null as any])), "a broken slot");
  throws(() => ownPasswordSlots(key([slot("gen1")]), slot("gen1")), "a new slot reusing the key slot's id");
}

// ---- blind review: the keystore's own refusals, before any crypto ----
// (FolderKeystore here is bundled with the crypto STUB, which throws if
// reached: a refusal that comes back with our message proves it fired first.)
{
  const ks = new FolderKeystore({ vault: { adapter: {} } } as any);
  const withKey = key([slot("own1", { label: OWN_PASSWORD_LABEL }), slot("gen1", { recovery: true, recoveryKey: true })]);
  let msg = "";
  try { ks.removeRecovery(withKey); } catch (e) { msg = (e as Error).message; }
  eq(msg, RECOVERY_KEY_HELD, "removeRecovery refuses a key holding the recovery key");
  msg = "";
  try { await ks.setRecovery(withKey, new Uint8Array(32), "some recovery password"); } catch (e) { msg = (e as Error).message; }
  eq(msg, RECOVERY_KEY_HELD, "setRecovery refuses it too, before the slow part");
  // An ordinary folder (no marked slot) is unaffected.
  const ordinary = key([slot("p"), slot("r", { recovery: true })]);
  eq(ks.removeRecovery(ordinary).slots.map((s) => s.id), ["p"], "ordinary folder: removeRecovery still works");
  msg = "";
  try { await ks.setOwnPassword(key([slot("a"), slot("b")]), new Uint8Array(32), "x".repeat(25)); } catch (e) { msg = (e as Error).message; }
  eq(msg, CANT_TELL_RECOVERY_KEY, "setOwnPassword refuses an unknown shape before any Argon2id run");
}

// ---- real crypto: both locks open the same key; a change keeps the key's lock ----
{
  const dek = crypto.getRandomValues(new Uint8Array(32));
  const rk = generateRecoveryKey();
  const wrap = async (pw: string, id: string): Promise<StashKeySlot> => {
    const w = await encryptStash(dek, pw);
    return { id, label: "Folder password", wrapped: Buffer.from(w.data).toString("base64"), kdf: w.kdf, createdAt: new Date().toISOString() };
  };
  const opens = async (s: StashKeySlot, pw: string): Promise<boolean> => {
    try {
      const out = await decryptStash(new Uint8Array(Buffer.from(s.wrapped, "base64")), pw);
      return out.length === 32 && out.every((b, i) => b === dek[i]);
    } catch { return false; }
  };
  const sk0 = key([await wrap(rk, "gen1")]);
  const pw1 = "my own first password!";
  const sk1 = key(ownPasswordSlots(sk0, await wrap(pw1, "own1")));
  assert(await opens(sk1.slots[0], pw1), "own password opens the folder key");
  assert(await opens(sk1.slots[1], rk), "recovery key still opens it");
  assert(!(await opens(sk1.slots[0], rk)), "the primary isn't the recovery key");
  const pw2 = "a different own password";
  const sk2 = key(ownPasswordSlots(sk1, await wrap(pw2, "own2")));
  eq(sk2.slots[1].wrapped, sk0.slots[0].wrapped, "after two changes the key's wrap is the original, byte for byte");
  assert(await opens(sk2.slots[0], pw2), "the new password opens it");
  assert(await opens(sk2.slots[1], rk), "the recovery key still opens it");
  assert(!sk2.slots.some((s) => s.id === "own1"), "the first own password's lock is gone");
}

// ---- 0.639.0: converted folders (own password, no recovery key) ----
{
  // convertedKeyIdsOf: the values of settings.convertedSecureFolders.
  const ids = convertedKeyIdsOf({ "Conv\u0000K1": "K1", "Old": "K9", bad: 7, empty: "", long: "x".repeat(65) });
  eq([...ids].sort(), ["K1", "K9"], "key ids from the values; non-strings, empty and over-long ignored");
  eq(convertedKeyIdsOf(undefined).size, 0, "no setting → none");
  eq(convertedKeyIdsOf(["K1"]).size, 0, "an array isn't the map → none");
  eq(convertedKeyIdsOf(null).size, 0, "null → none");

  const one = key([slot("pw1")]);
  assert(ownPasswordOnly(one, new Set(["K1"])), "one plain slot, key id converted → the person's password");
  assert(!ownPasswordOnly(one, new Set(["K2"])), "a key id never converted → a fresh secure folder's generated key");
  assert(!ownPasswordOnly(one, new Set()), "no converted list → never");
  assert(!ownPasswordOnly(key([slot("pw1", { recovery: true })]), new Set(["K1"])), "a recovery slot alone → not this shape");
  assert(!ownPasswordOnly(key([slot("pw1", { recoveryKey: true } as any)]), new Set(["K1"])), "a marked slot alone → not this shape");
  const two = key([slot("pw1"), slot("rk1", { recovery: true, recoveryKey: true })]);
  assert(!ownPasswordOnly(two, new Set(["K1"])), "password + recovery key → hasOwnPassword's job, not this");
  assert(hasOwnPassword(two), "…and hasOwnPassword covers it");
  assert(!ownPasswordOnly({ keyId: "K1", slots: [null as any] }, new Set(["K1"])), "a broken slot → no, no throw");
  assert(!ownPasswordOnly({ keyId: "K1", slots: undefined as any }, new Set(["K1"])), "no slots → no, no throw");

  // withRecoveryKeySlot: the password kept exactly, the key behind it, marked.
  const pw = slot("pw1");
  const out = withRecoveryKeySlot(key([pw]), slot("rk1"));
  eq(out.map((x) => x.id), ["pw1", "rk1"], "password first, then the new recovery key");
  eq(out[0], pw, "the password's slot is kept byte for byte (same object, unchanged)");
  eq([out[1].recovery, out[1].recoveryKey, out[1].label], [true, true, RECOVERY_KEY_LABEL], "the new key is marked as the recovery key");
  assert(hasOwnPassword({ slots: out }), "afterwards: the 0.634.0 shape (own password + recovery key)");
  eq(recoveryKeySlotOf({ slots: out }).id, "rk1", "…and a later password change keeps the new recovery key");
  const thr = (f: () => unknown, m: string): void => {
    let got = "";
    try { f(); } catch (e) { got = (e as Error).message; }
    eq(got, NOT_PASSWORD_ONLY, m);
  };
  thr(() => withRecoveryKeySlot(two, slot("rk2")), "refused when a recovery key is already there");
  thr(() => withRecoveryKeySlot(key([slot("a"), slot("b")]), slot("rk2")), "refused on two slots");
  thr(() => withRecoveryKeySlot(key([slot("a", { recovery: true })]), slot("rk2")), "refused on a recovery-password slot");
  thr(() => withRecoveryKeySlot(key([pw]), slot("pw1")), "refused when the new slot reuses the password's id");
}

// ---- 0.639.0: the keystore's refusals come before any crypto (crypto stub) ----
{
  const ks = new FolderKeystore({ vault: { adapter: {} } } as any);
  const two = key([slot("pw1"), slot("rk1", { recovery: true, recoveryKey: true })]);
  let msg = "";
  try { await ks.addRecoveryKey(two, new Uint8Array(32), generateRecoveryKey()); } catch (e) { msg = (e as Error).message; }
  eq(msg, NOT_PASSWORD_ONLY, "addRecoveryKey refuses a key that already has a recovery key, before the slow part");
  msg = "";
  try { await ks.replaceOwnPasswordOnly(two, new Uint8Array(32), "x".repeat(25)); } catch (e) { msg = (e as Error).message; }
  eq(msg, NOT_PASSWORD_ONLY, "replaceOwnPasswordOnly refuses it too, before the slow part");
  msg = "";
  try { await ks.replaceOwnPasswordOnly(key([slot("a")]), new Uint8Array(32), ""); } catch (e) { msg = (e as Error).message; }
  eq(msg, "Password required.", "an empty password refused first");
}

// ---- 0.639.0, real crypto: a converted folder gets a recovery key; a change of its password ----
{
  const dek = crypto.getRandomValues(new Uint8Array(32));
  const wrap = async (pw: string, id: string): Promise<StashKeySlot> => {
    const w = await encryptStash(dek, pw);
    return { id, label: "Folder password", wrapped: Buffer.from(w.data).toString("base64"), kdf: w.kdf, createdAt: new Date().toISOString() };
  };
  const opens = async (s: StashKeySlot, pw: string): Promise<boolean> => {
    try {
      const out = await decryptStash(new Uint8Array(Buffer.from(s.wrapped, "base64")), pw);
      return out.length === 32 && out.every((b, i) => b === dek[i]);
    } catch { return false; }
  };
  const pw = "the lockable folder's password";
  const conv = key([await wrap(pw, "pw1")]);
  const rk = generateRecoveryKey();
  const made = key(withRecoveryKeySlot(conv, await wrap(rk, "rk1")));
  assert(await opens(made.slots[0], pw), "after Make a recovery key: the password still opens it");
  assert(await opens(made.slots[1], rk), "…and the new recovery key opens it");
  eq(made.slots[0].wrapped, conv.slots[0].wrapped, "the password's lock is unchanged");
  // Change password (no recovery key): the one slot is replaced.
  const pw2 = "a brand new own password";
  const changed = key([await wrap(pw2, "pw2")]);
  assert(await opens(changed.slots[0], pw2), "the new password opens it");
  assert(!(await opens(changed.slots[0], pw)), "the old password doesn't");
}
