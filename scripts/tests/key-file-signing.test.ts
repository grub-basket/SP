// Run via `node scripts/tests/run.mjs`.
// 0.683.0 (RL-7, RL-10): key files signed with the folder's key, the newest
// change wins on every device, and the device whose change lost says so.
import { fakeApp } from "./fake-app";
import { EncryptionService } from "../../src/encryption-service";
import { KEYFILE_NAME, KEY_COPY_NAME, laterFile, type StashKey } from "../../src/folder-keystore";
import { checkKeyFile, keySigner, lineOf, nextLine, nextRev, signKeyFile, MAX_REV, countedRev } from "../../src/key-file-seal";
import { judgeKeyFile, KnownKeyFiles } from "../../src/known-key-files";
(globalThis as any).window ??= { setTimeout, clearTimeout };
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;

const P = `F/${KEYFILE_NAME}`, C = `F/${KEY_COPY_NAME}`;
const slot = (id: string) => ({ id, label: "Folder password", wrapped: "d3JhcHBlZA==", createdAt: "2026-01-01T00:00:00Z" });
const base = { v: 1, keyId: "k1", folderPath: "F", slots: [slot("a")], createdAt: "2026-01-01T00:00:00Z", rev: 100, line: [1] } as unknown as StashKey;

// ---- the signature ----
{
  const dek = new Uint8Array(32).fill(7), signer = await keySigner(dek);
  const sk = { ...base, sig: await signKeyFile(base, signer) } as StashKey;
  eq(await checkKeyFile(sk, signer), "ok", "a signed file checks");
  eq(await checkKeyFile({ ...sk, folderPath: "Renamed" }, signer), "ok", "a renamed folder keeps it good");
  { const before = { ...base } as StashKey; delete before.line;
    eq([await checkKeyFile(before, signer), await checkKeyFile(base, signer), await checkKeyFile({ ...before, rev: 1.7e12 }, signer)], ["none", "bad", "bad"], "no signature: only good for a file from before there were any"); }
  for (const [label, changed] of [["number", { rev: 101 }], ["date", { updatedAt: "2027-01-01T00:00:00Z" }], ["line", { line: [1, 2] }], ["lock", { slots: [slot("b")] }],
    ["older keys", { previousKeys: [{ keyId: "x" }] }], ["replaced keys", { replaces: ["x"] }], ["proof", { proof: "x" }], ["key id", { keyId: "k2" }]] as const)
    eq(await checkKeyFile({ ...sk, ...(changed as object) } as StashKey, signer), "bad", `another ${label}: not good any more`);
  eq(await checkKeyFile(sk, await keySigner(new Uint8Array(32).fill(8))), "bad", "another key's signature isn't good");
  for (const sig of [5, "", "???", "x".repeat(200)]) eq(await checkKeyFile({ ...sk, sig } as unknown as StashKey, signer), "bad", "junk as a signature");
  let threw = false; try { await keySigner(new Uint8Array(5)); } catch { threw = true; }
  assert(threw, "a key of the wrong size can't sign");
}

// ---- numbers ----
eq([nextRev([3], 1000), nextRev([5000], 1000), nextRev([], NaN), nextRev([2], MAX_REV * 2)], [1000, 5001, 1, 3], "the clock, but always above what it's built on");
eq(nextLine({ line: [1, 2] }, 5), [1, 2, 5], "the line grows");
eq(lineOf({ line: [1, "x", -1, 2.5, 7] }), [1, 7], "junk in the line is dropped");
eq(nextLine({ line: Array.from({ length: 40 }, (_, i) => i + 1) }, 99).length, 24, "and it's capped");
eq([countedRev(5e13, "bad", 1000), countedRev(5e13, "none", 1000), countedRev(5e13, "ok", 1000)], [0, 0, 5e13], "a forged number far ahead doesn't count");

// ---- which one wins: the same answer on both sides ----
{
  const a = { ...base, slots: [slot("x")] } as StashKey, b = { ...base, slots: [slot("y")] } as StashKey;
  eq(laterFile(a, b) !== laterFile(b, a), true, "two changes with one number: exactly one is later");
  eq([laterFile(a, a), laterFile({ ...a, rev: 101 }, b), laterFile(b, { ...a, rev: 101 })], [false, true, false], "else the higher number");
}

// ---- what to believe ----
{
  const signed = { ...base, sig: "s" } as StashKey, later = { ...base, rev: 200 } as StashKey, earlier = { ...base, rev: 50 } as StashKey;
  eq([judgeKeyFile(later, "ok", null), judgeKeyFile(later, "none", null), judgeKeyFile(later, "bad", null)], ["take", "take", "warn"], "nothing known here");
  eq([judgeKeyFile({ ...later, sig: "t" }, "ok", signed), judgeKeyFile(later, "none", signed), judgeKeyFile(later, "bad", signed)], ["take", "forged", "forged"], "a signed one is known");
  eq([judgeKeyFile(earlier, "ok", signed), judgeKeyFile(signed, "bad", signed)], ["old", "take"], "an earlier one; the very same one");
  eq([judgeKeyFile(later, "none", base), judgeKeyFile(earlier, "none", base)], ["take", "old"], "before any signature: by number");
  eq([judgeKeyFile(later, "bad", base), judgeKeyFile(earlier, "ok", base)], ["warn", "take"], "only an unsigned one known: a wrong signature warns, a good one is always later");
}

// ---- this device's own changes ----
{
  const store: Record<string, unknown> = {};
  const io = { load: (k: string) => store[k], save: (k: string, v: unknown) => { store[k] = JSON.parse(JSON.stringify(v)); } };
  const k = new KnownKeyFiles(io);
  k.wrote("F", { ...base, rev: 10, line: [] }, 10, "password");
  k.wrote("F", { ...base, rev: 20, line: [10] }, 20, "recovery key");
  const again = new KnownKeyFiles(io);                          // a restart
  eq(again.get("F", "k1")?.rev, 20, "remembered over a restart");
  eq(again.get("F", "other"), null, "only for that key");
  again.move("F", "G/F");
  eq([again.get("F", "k1"), again.get("G/F", "k1")?.rev], [null, 20], "goes along with the folder");
  eq(again.confirm("G/F", { ...base, rev: 30, line: [10] }, 30), ["recovery key"], "built on the password change, not on the recovery key");
  eq(again.confirm("G/F", { ...base, rev: 40, line: [10, 30] }, 40), [], "said once");
  again.forget("G/F");
  eq(again.get("G/F", "k1"), null, "forgotten with the folder's key");
  eq(new KnownKeyFiles({ load: () => ({ F: 3, G: { v: 1 }, H: null }), save: () => { throw new Error("full"); } }).get("F", "k1"), null, "junk in storage is skipped");
}

// ---- two devices ----
function device(files?: Map<string, Uint8Array>) {
  const f = fakeApp(); f.mkdirs("F"); f.putText("F/Home.md", "x");
  const local: Record<string, string> = {};
  (f.app as any).loadLocalStorage = (k: string) => (k in local ? JSON.parse(local[k]) : null);
  (f.app as any).saveLocalStorage = (k: string, v: unknown) => { local[k] = JSON.stringify(v); };
  for (const p of [P, C]) if (files?.has(p)) f.files.set(p, files.get(p)!.slice());
  let cfg: any = {};
  const said: string[] = [];
  const start = async () => {
    const enc = new EncryptionService(f.app, () => cfg, async (c: any) => { cfg = { ...cfg, ...(c ?? {}) }; }, () => false);
    enc.onKeyChangeLost = (_folder, what) => { said.push(`lost ${what}`); };
    enc.onKeyFileDoubted = (_folder, what) => { said.push(what); };
    await enc.whenKeysReady();
    return enc;
  };
  return { f, said, start };
}
type Dev = ReturnType<typeof device>;
/** Sync: `from`'s visible copy arrives at `to`. */
const sync = (from: Dev, to: Dev) => { to.f.files.set(C, from.f.files.get(C)!.slice()); };
const onDisk = (d: Dev, p = C) => JSON.parse(new TextDecoder().decode(d.f.files.get(p)!)) as StashKey;
const put = (d: Dev, sk: StashKey) => { for (const p of [P, C]) d.f.putText(p, JSON.stringify(sk, null, 2)); };
const warn = console.warn; console.warn = () => {};
const ONE = "password-one-long", X2 = "password-of-x-long", Y2 = "password-of-y-long";

const x = device(); const ex = await x.start();
await ex.setupFolderKey("F", ONE, "Folder password");
const first = onDisk(x);
assert(!!first.sig, "a new key file is signed");
const y = device(x.f.files); const ey = await y.start();
eq(await ey.unlockFolder("F", ONE), true, "setup: the second device opens it");
eq(await ex.unlockFolder("F", ONE), true, "setup: and the first");
{
  await ex.changeFolderPassword("F", X2);
  await new Promise((r) => setTimeout(r, 5));
  await ey.changeFolderPassword("F", Y2);                      // later, without seeing X's
  const fx = onDisk(x), fy = onDisk(y);
  assert((fy.rev ?? 0) > (fx.rev ?? 0), "setup: Y's is the later one");
  sync(y, x);
  await ex.reloadFolderKey("F");
  eq(x.said, ["lost password"], "X, where it's open, says its password was replaced");
  ex.lockFolder("F");
  eq([await ex.unlockFolder("F", X2), await ex.unlockFolder("F", ONE), await ex.unlockFolder("F", Y2)], [false, false, true], "only the newest password opens it");
  eq(x.said, ["lost password"], "and it's said once");
  // Y sees X's older one arrive: it goes back to its own, saying nothing.
  y.f.putText(C, JSON.stringify(fx, null, 2));
  await ey.reloadFolderKey("F");
  eq([onDisk(y).rev, y.said], [fy.rev, []], "Y stays on its own, and puts it back as the copy");
}
{
  // An old key file put back, as it was and with its number raised.
  const now = onDisk(x);
  for (const [label, file] of [["as it was", first], ["with a higher number", { ...first, rev: (now.rev ?? 0) + 1000 }], ["with its signature taken out", (() => { const { sig: _s, ...rest } = { ...first, rev: (now.rev ?? 0) + 1000 }; return rest as StashKey; })()]] as const) {
    const before = x.said.length;
    const e = await x.start();                                  // a restart: nothing loaded
    put(x, file); await e.forceFullKeyScan();
    eq(await e.unlockFolder("F", ONE), false, `an old key file ${label}: its password doesn't open the folder`);
    eq(e.takeUnlockRefusal("F"), "put-back", `${label}: and it says why`);
    eq([onDisk(x).rev, onDisk(x, P).rev], [now.rev, now.rev], `${label}: the last good one is back in both places`);
    eq(await e.unlockFolder("F", Y2), true, `${label}: the current password opens it`);
    eq(x.said.slice(before), label === "as it was" ? [] : ["put-back"], `${label}: said when it was altered`);
    put(x, now);
  }
}
{
  // The current password on a put-back file: no lock of it opens, the known file's does.
  const now = onDisk(x), e = await x.start();
  put(x, { ...first, rev: (now.rev ?? 0) + 1000 }); await e.forceFullKeyScan();
  eq(await e.unlockFolder("F", Y2), true, "the current password opens it straight away");
  eq(onDisk(x).rev, now.rev, "and the good file is back");
}
{
  // The password was changed on another device: the old one says so.
  await ex.reloadFolderKey("F"); await ex.unlockFolder("F", Y2);
  await new Promise((r) => setTimeout(r, 5));
  await ex.changeFolderPassword("F", "password-three-long");
  sync(x, y); ey.lockFolder("F");
  eq([await ey.unlockFolder("F", Y2), ey.takeUnlockRefusal("F")], [false, "changed-elsewhere"], "the former password: changed on another device");
  eq([await ey.unlockFolder("F", "password-three-long"), y.said], [true, []], "the new one opens it; Y lost nothing (it was built on)");
}
{
  // Altered while it's open: not adopted, not built on.
  const now = onDisk(y);
  put(y, { ...now, slots: first.slots, rev: (now.rev ?? 0) + 5000 } as StashKey);
  await ey.reloadFolderKey("F");
  eq([onDisk(y).rev, y.said], [now.rev, ["put-back"]], "altered while open: the good one goes back");
  await ey.changeFolderPassword("F", "password-four-long");
  eq(lineOf(onDisk(y)).includes(now.rev ?? -1), true, "the next change builds on the good one");
}
{
  // A third device that never opened it has nothing to compare with.
  const z = device(y.f.files), ez = await z.start();
  put(z, { ...onDisk(y), rev: (onDisk(y).rev ?? 0) + 1 }); await ez.forceFullKeyScan();
  eq([await ez.unlockFolder("F", "password-four-long"), z.said], [true, ["unsure"]], "opens, with a warning");
}
{
  // A genuine newer file that lands just then isn't written over.
  const now = onDisk(y), ks = (ey as any).folderKeystore;
  const newer = { ...now, rev: (now.rev ?? 0) + 10 } as StashKey, forged = { ...now, slots: first.slots, rev: (now.rev ?? 0) + 20 } as StashKey;
  y.f.putText(P, JSON.stringify(forged)); y.f.putText(C, JSON.stringify(newer));
  await ks.putConfirmedBack("F", now, forged);
  eq([onDisk(y, P).rev, onDisk(y, C).rev], [now.rev, newer.rev], "only the doubted file is replaced");
}
// ---- 0.683.1: the review's cases ----
const tick = () => new Promise((r) => setTimeout(r, 5));
async function changed() {                                      // ONE, then X2
  const a = device(), ea = await a.start();
  await ea.setupFolderKey("F", ONE, "p"); const old = onDisk(a);
  await tick(); await ea.changeFolderPassword("F", X2);
  return { a, ea, old, good: onDisk(a) };
}
for (const [label, bump] of [["by 1", 1], ["far", 5e12]] as const) {
  // A device that never opened the folder opens an altered old file first.
  const { a, ea, old, good } = await changed(), c = device(a.f.files);
  put(c, { ...old, rev: (good.rev ?? 0) + bump });
  let ec = await c.start();
  eq([await ec.unlockFolder("F", ONE), c.said], [true, ["unsure"]], `raised ${label}: nothing to hold it to: opens, with a warning`);
  sync(a, c); await ec.reloadFolderKey("F");
  eq([onDisk(c).rev, onDisk(c, P).rev], [good.rev, good.rev], `raised ${label}: the good file arrives: it's taken, and not written over`);
  ec.lockFolder("F");
  eq([await ec.unlockFolder("F", ONE), await ec.unlockFolder("F", X2)], [false, true], `raised ${label}: only the current password opens it now`);
  await tick(); await ea.changeFolderPassword("F", Y2); sync(a, c); await ec.reloadFolderKey("F"); ec.lockFolder("F");
  eq([await ec.unlockFolder("F", X2), await ec.unlockFolder("F", Y2), onDisk(c).rev], [false, true, onDisk(a).rev], `raised ${label}: and the next change is followed`);
  // After a restart, locked, the altered file still in the hidden place.
  put(c, { ...old, rev: (good.rev ?? 0) + bump }); sync(a, c); ec = await c.start(); await ec.forceFullKeyScan();
  eq([await ec.unlockFolder("F", Y2), onDisk(c, P).rev], [true, onDisk(a).rev], `raised ${label}: hidden file altered: the current password opens it`);
  const d = device(a.f.files); d.f.putText(P, JSON.stringify({ ...old, rev: (onDisk(a).rev ?? 0) + bump }));
  const ed = await d.start();                                   // nothing remembered here at all
  d.f.files.set(C, a.f.files.get(C)!.slice()); await ed.forceFullKeyScan();
  eq(await ed.unlockFolder("F", Y2), true, `raised ${label}: also where the folder was never opened`);
}
for (const both of [false, true]) {
  // An old file under another key id.
  const { a, old, good } = await changed(), bad = { ...old, keyId: "otherid1" } as StashKey, tag = both ? "both files" : "the copy only";
  if (both) put(a, bad); else { a.f.files.delete(P); a.f.putText(C, JSON.stringify(bad)); }
  const e = await a.start(); await e.forceFullKeyScan();
  eq([await e.unlockFolder("F", X2), e.takeUnlockRefusal("F"), onDisk(a).keyId], [false, "other-key", "otherid1"], `another key id, ${tag}: the current password says what's up, nothing is written`);
  eq([await e.unlockFolder("F", ONE), onDisk(a).rev], [false, good.rev], `another key id, ${tag}: the old password doesn't open it, and the good file is back`);
  eq(await e.unlockFolder("F", X2), true, `another key id, ${tag}: then the current one does`);
}
{
  // The same altered file twice while open: key changes still work.
  const { a, ea, old, good } = await changed(), bad = { ...old, rev: (good.rev ?? 0) + 1 };
  for (let n = 0; n < 2; n++) { a.f.putText(C, JSON.stringify(bad, null, 2)); await ea.reloadFolderKey("F"); }
  eq([onDisk(a).rev, a.said], [bad.rev, ["put-back"]], "it's answered and said once");
  await ea.changeFolderPassword("F", Y2);
  eq(lineOf(onDisk(a)).includes(good.rev ?? -1), true, "a change goes through, built on the good one");
  await ea.setFolderRecoveryPassword("F", "recovery-long-pass");
  // A put-back that couldn't be written is tried again.
  const now = onDisk(a), bad2 = { ...old, rev: (now.rev ?? 0) + 7 };
  a.f.putText(C, JSON.stringify(bad2)); (a.f as any).hooks.failWrite = () => true; await ea.reloadFolderKey("F");
  (a.f as any).hooks.failWrite = () => false; await ea.reloadFolderKey("F");
  eq(onDisk(a).rev, now.rev, "a put-back that failed is tried again");
}
{
  // Says it replaced a key, without carrying it.
  const { a, good } = await changed();
  put(a, { ...good, replaces: ["zz"], rev: (good.rev ?? 0) + 1 } as StashKey);
  const e = await a.start(); await e.forceFullKeyScan();
  eq([await e.unlockFolder("F", X2), onDisk(a).rev], [true, good.rev], "a made-up replacement: the good file is back, the password opens it");
}
{
  // Moved while Obsidian was closed: what's remembered goes along.
  const { a, old, good } = await changed();
  a.f.mkdirs("G"); for (const p of [...a.f.files.keys()]) if (p.startsWith("F/")) { a.f.files.set(`G/${p.slice(2)}`, a.f.files.get(p)!); a.f.files.delete(p); }
  (a.f as any).dirs?.delete("F"); await a.f.app.vault.adapter.rmdir("F", true).catch(() => {});
  for (const p of [P, C]) a.f.putText(p.replace("F/", "G/"), JSON.stringify(old));
  const e = await a.start(); await e.forceFullKeyScan();
  eq([await e.unlockFolder("G", X2), await e.unlockFolder("G", ONE), a.said], [false, true, ["older"]], "moved: an old file opens, and it says so");
}
// ---- 0.683.2: the second review's cases ----
{
  // A wrongly signed file is opened with the current password; its other lock is an old one.
  const a = device(), ea = await a.start(), REC = "old-recovery-long", REC2 = "new-recovery-long";
  await ea.setupFolderKey("F", ONE, "p"); await ea.setFolderRecoveryPassword("F", REC); const old = onDisk(a);
  await tick(); await ea.setFolderRecoveryPassword("F", REC2); await tick(); await ea.changeFolderPassword("F", X2); const good = onDisk(a);
  const mixed = { ...good, slots: [good.slots[0], old.slots[1]], rev: (good.rev ?? 0) + 1 } as StashKey;
  for (const how of ["password", "recovery password"]) {
    const c = device(a.f.files); put(c, mixed); const ec = await c.start(); await ec.forceFullKeyScan();
    eq([await ec.unlockFolder("F", X2), c.said], [true, ["unsure"]], "opens, with a warning");
    await tick(); if (how === "password") await ec.changeFolderPassword("F", Y2); else await ec.setFolderRecoveryPassword("F", "third-recovery-long");
    eq(onDisk(c).slots.length, how === "password" ? 1 : 2, `a new ${how}: the lock nobody vouched for is gone`);
    const b = device(a.f.files), eb = await b.start(); await eb.unlockFolder("F", X2);
    sync(c, b); await eb.reloadFolderKey("F"); eb.lockFolder("F");
    eq([await eb.unlockFolder("F", REC), await eb.unlockFolder("F", how === "password" ? Y2 : X2)], [false, true], `a new ${how}: the old recovery password stays dead elsewhere`);
  }
}
for (const open of [true, false]) {
  // Says it replaced this ordinary folder's key (and another): false.
  const { a, ea, old, good } = await changed(), tag = open ? "open" : "after a restart";
  a.f.putText(C, JSON.stringify({ ...old, keyId: "otherid1", rev: (good.rev ?? 0) + 1, replaces: [old.keyId, "zz"] }));
  let e = ea;
  if (open) { await ea.reloadFolderKey("F"); eq(onDisk(a).keyId, good.keyId, "a false replacement, open: put right"); await ea.changeFolderPassword("F", Y2); ea.lockFolder("F"); }
  else { e = await a.start(); await e.forceFullKeyScan(); }
  eq([await e.unlockFolder("F", open ? Y2 : X2), onDisk(a).keyId, onDisk(a, P).keyId], [true, good.keyId, good.keyId], `a false replacement, ${tag}: the current password opens it`);
}
{
  // Opened unsure with no visible copy: it isn't sent out.
  const { a, old, good } = await changed(), c = device(); void a;
  c.f.putText(P, JSON.stringify({ ...old, rev: (good.rev ?? 0) + 1 })); const ec = await c.start(); c.f.files.delete(C); await ec.forceFullKeyScan();
  await ec.unlockFolder("F", ONE); await ec.backfillKeyCopies();
  eq([c.said, c.f.files.has(C)], [["unsure"], false], "a wrongly signed file isn't made into the synced one");
}
{
  // Moved by Obsidian Sync: the hidden file stays behind.
  const { a, old } = await changed();
  a.f.mkdirs("G"); a.f.putText("G/Home.md", "x"); a.f.putText(`G/${KEY_COPY_NAME}`, JSON.stringify(old)); a.f.files.delete(C); a.f.files.delete("F/Home.md");
  const e = await a.start(); await e.forceFullKeyScan();
  eq([await e.unlockFolder("G", ONE), a.said], [true, ["older"]], "moved by sync: an old file opens, and it says so");
}
{
  // Replace key, then both files back to the old key.
  const f = fakeApp(); f.mkdirs("F"); f.putText("F/Home.md", "x");
  const local: Record<string, string> = {}, sec: Record<string, string> = {}; let cfg: any = {};
  Object.assign(f.app as any, { appId: "v1", loadLocalStorage: (k: string) => (k in local ? JSON.parse(local[k]) : null), saveLocalStorage: (k: string, v: unknown) => { local[k] = JSON.stringify(v); },
    secretStorage: { getSecret: (k: string) => sec[k] ?? null, setSecret: (k: string, v: string) => { sec[k] = v; }, listSecrets: () => Object.keys(sec) } });
  const proto = EncryptionService.prototype as any, was = proto.isSecureFolder; proto.isSecureFolder = (_f: string, id: string) => id === "secureid1";
  const start = async () => { const e = new EncryptionService(f.app, () => cfg, async (c: any) => { cfg = { ...cfg, ...(c ?? {}) }; }, () => true); await e.whenKeysReady(); return e; };
  const e = await start(), made = await e.createSecureFolderKey("F", "secureid1"), old = f.files.get(C)!.slice();
  await tick(); const r = await e.replaceSecureFolderKey("F", "brand-new-password-99-xyz", { parkOldKey: async () => null } as any);
  for (const p of [P, C]) f.files.set(p, old.slice());
  const e2 = await start(); await e2.forceFullKeyScan();
  eq([e2.isRetiredFolderKey("F"), await e2.unlockFolder("F", made.recoveryKey)], [true, false], "the old key is back on disk: never opened");
  const ids = [P, C].map((p) => JSON.parse(new TextDecoder().decode(f.files.get(p)!)).keyId);
  eq([ids, e2.isRetiredFolderKey("F"), await e2.unlockFolder("F", "brand-new-password-99-xyz")], [[r.newKeyId, r.newKeyId], false, true], "and the new key's file is put back");
  proto.isSecureFolder = was;
}
// ---- 0.683.3: the third review's cases ----
{
  const { a, good, old } = await changed(); await tick();
  const b = device(), eb = await b.start();                     // only the old key list here, A's files not yet
  (eb as any).kf = { v: 1, folderKeys: { F: { keyId: old.keyId, folderPath: "F", label: "F", createdAt: old.createdAt, passwordSlots: old.slots } } }; (eb as any).refresh = async () => {};
  eq([await eb.migrateKeyfileToStashKeys(), onDisk(b).rev, "line" in onDisk(b)], [1, 1, false], "a converted key list isn't numbered by the clock");
  sync(a, b); await eb.reloadFolderKey("F");
  eq([onDisk(b).rev, await eb.unlockFolder("F", ONE), await eb.unlockFolder("F", X2)], [good.rev, false, true], "and the real key file wins when it arrives");
}
for (const bare of [false, true]) {
  // The signature taken out, the number raised; `bare`: every trace of it gone.
  const { a, old, good } = await changed(), tag = bare ? "no trace of a signature" : "signature taken out";
  const bad = { ...old, rev: bare ? 9 : (good.rev ?? 0) + 5 } as StashKey; delete bad.sig; if (bare) delete bad.line;
  const c = device(a.f.files); put(c, bad); let ec = await c.start();
  eq([await ec.unlockFolder("F", ONE), c.said], [true, bare ? [] : ["unsure"]], `${tag}: opens where the folder is new`);
  for (let n = 0; n < 2; n++) { sync(a, c); await ec.reloadFolderKey("F"); eq(onDisk(c).rev, good.rev, `${tag}: the good file stays`); }
  ec.lockFolder("F"); eq([await ec.unlockFolder("F", ONE), await ec.unlockFolder("F", X2)], [false, true], `${tag}: only the current password`);
  put(c, bad); sync(a, c); ec = await c.start(); await ec.forceFullKeyScan(); await ec.backfillKeyCopies();
  eq([onDisk(c).rev, await ec.unlockFolder("F", X2)], [good.rev, true], `${tag}: nor after a restart`);
}
{
  // A swapped-in old lock, with the signature taken out, isn't vouched for either.
  const a = device(), ea = await a.start(); await ea.setupFolderKey("F", ONE, "p"); await ea.setFolderRecoveryPassword("F", "old-recovery-long"); const old = onDisk(a);
  await tick(); await ea.setFolderRecoveryPassword("F", "new-recovery-long"); const good = onDisk(a);
  const mixed = { ...good, slots: [good.slots[0], old.slots[1]], rev: (good.rev ?? 0) + 1 } as StashKey; delete mixed.sig;
  const c = device(a.f.files); put(c, mixed); const ec = await c.start(); await ec.unlockFolder("F", ONE); await tick(); await ec.changeFolderPassword("F", Y2);
  eq(onDisk(c).slots.length, 1, "signature taken out: only the lock that was opened is kept");
}
{
  // A duplicated folder keeps its own key file when the original is gone.
  const a = device(), ea = await a.start(); await ea.setupFolderKey("F", ONE, "p"); const dup = onDisk(a);
  a.f.mkdirs("F2"); a.f.putText("F2/Home.md", "x"); for (const n of [KEYFILE_NAME, KEY_COPY_NAME]) a.f.putText(`F2/${n}`, JSON.stringify(dup));
  await ea.forceFullKeyScan(); await tick(); await ea.changeFolderPassword("F", X2);
  await a.f.app.vault.adapter.rmdir("F", true); const e = await a.start(); await e.forceFullKeyScan();
  eq([await e.unlockFolder("F2", X2), await e.unlockFolder("F2", ONE), a.said], [false, true, ["older"]], "a duplicate keeps its own password");
}
{
  // A change taken by sync while open counts as opened here.
  const { a, ea } = await changed(), b = device(a.f.files), eb = await b.start(); await eb.unlockFolder("F", X2);
  await tick(); await ea.changeFolderPassword("F", Y2); sync(a, b); await eb.reloadFolderKey("F"); const now = onDisk(b);
  b.f.putText(C, JSON.stringify({ ...now, keyId: "otherid1", replaces: [now.keyId, "zz"] })); await eb.reloadFolderKey("F");
  eq(onDisk(b).keyId, now.keyId, "a false replacement after a synced change: put right");
  await eb.changeFolderPassword("F", X2);
}
// ---- 0.683.4: the fourth review's cases ----
{
  // The device opens the changed original first: nothing was remembered before.
  const a = device(), ea = await a.start(); await ea.setupFolderKey("F", ONE, "p"); const dup = onDisk(a);
  await tick(); await ea.changeFolderPassword("F", X2);
  const c = device(a.f.files); c.f.mkdirs("F2"); c.f.putText("F2/Home.md", "x"); for (const n of [KEYFILE_NAME, KEY_COPY_NAME]) c.f.putText(`F2/${n}`, JSON.stringify(dup));
  let e = await c.start(); await e.forceFullKeyScan(); eq(await e.unlockFolder("F", X2), true, "the original opens"); await tick();
  await c.f.app.vault.adapter.rmdir("F", true); e = await c.start(); await e.forceFullKeyScan();
  eq([await e.unlockFolder("F2", X2), await e.unlockFolder("F2", ONE), c.said], [false, true, ["older"]], "its duplicate keeps its own password here too");
}
// ---- 0.683.5: the fifth review's cases ----
for (const how of ["parent renamed while closed", "renamed here to the original's name"]) {
  const a = device(), ea = await a.start(); await ea.setupFolderKey("F", ONE, "p"); const dup = onDisk(a);
  const to = how.startsWith("parent") ? "Q/F2" : "F", from = "F2";
  const lay = (dir: string) => { a.f.mkdirs(dir); a.f.putText(`${dir}/Home.md`, "x"); for (const n of [KEYFILE_NAME, KEY_COPY_NAME]) a.f.putText(`${dir}/${n}`, JSON.stringify(dup)); };
  lay(from); await ea.forceFullKeyScan(); await tick(); await ea.changeFolderPassword("F", X2); const good = onDisk(a);
  await a.f.app.vault.adapter.rmdir("F", true); await a.f.app.vault.adapter.rmdir(from, true); lay(to);
  if (to === "F") ea.renameFolderPath(from, to); else { a.f.mkdirs("Q/F"); a.f.putText("Q/F/Home.md", "x"); a.f.putText(`Q/F/${KEY_COPY_NAME}`, JSON.stringify(good)); }
  const e = await a.start(); await e.forceFullKeyScan();
  eq([await e.unlockFolder(to, X2), await e.unlockFolder(to, ONE)], [false, true], `a duplicate, ${how}: keeps its own password`);
  eq(JSON.parse(new TextDecoder().decode(a.f.files.get(`${to}/${KEY_COPY_NAME}`)!)).rev, dup.rev, `a duplicate, ${how}: and its own key file`);
  if (to !== "F") eq(await e.unlockFolder("Q/F", X2), true, "and the original opens with the new one");
}
// ---- 0.683.6: the sixth review's cases ----
for (const open of [false, true]) for (const inside of ["", "Q/"]) for (const late of [false, true]) {
  // The original deleted and its duplicate renamed to its name, on another device: here a delete, then a create.
  const F = `${inside}F`, name = `renamed elsewhere to the original's name${open ? ", it was open" : ""}${inside && ", inside a folder"}${late ? ", its files there before it's reported" : ""}`;
  const a = device(); a.f.mkdirs(F); a.f.putText(`${F}/Home.md`, "x"); const ea = await a.start(), at = (n: string) => JSON.parse(new TextDecoder().decode(a.f.files.get(`${F}/${n}`)!));
  await ea.setupFolderKey(F, ONE, "p"); const dup = at(KEY_COPY_NAME); await tick(); await ea.changeFolderPassword(F, X2); if (!open) ea.lockFolder(F);
  await a.f.app.vault.adapter.rmdir(inside ? "Q" : "F", true); ea.folderDeleted(inside ? "Q" : "F");
  const told = async () => { if (inside) await ea.folderCreated("Q"); await ea.folderCreated(F); };   // as Obsidian reports it
  a.f.mkdirs(F); if (!late) await told();
  a.f.putText(`${F}/Home.md`, "x"); for (const n of [KEYFILE_NAME, KEY_COPY_NAME]) a.f.putText(`${F}/${n}`, JSON.stringify(dup));
  if (late) await Promise.all([told(), ea.keyCopyArrived(F), ea.reloadFolderKey(F)]);             // all at once, as it happens
  await ea.reloadFolderKey(F); ea.lockFolder(F); await ea.forceFullKeyScan();
  eq([await ea.unlockFolder(F, X2), await ea.unlockFolder(F, ONE), at(KEY_COPY_NAME).rev, at(KEYFILE_NAME).rev], [false, true, dup.rev, dup.rev], `a duplicate, ${name}: keeps its own password and key file`);
  if (!open) eq(a.said, ["older"], `a duplicate, ${name}: and it's said`);
}
{
  // Deleted and brought back as it was: protected again once it's opened.
  const { a, ea, old, good } = await changed(); ea.lockFolder("F");
  await a.f.app.vault.adapter.rmdir("F", true); ea.folderDeleted("F"); a.f.mkdirs("F"); await ea.folderCreated("F"); a.f.putText("F/Home.md", "x"); put(a, good); await ea.forceFullKeyScan();
  eq([await ea.unlockFolder("F", X2), a.said], [true, []], "deleted and brought back: opens, nothing said");
  ea.lockFolder("F"); put(a, old); await ea.forceFullKeyScan(); eq([await ea.unlockFolder("F", ONE), await ea.unlockFolder("F", X2)], [false, true], "and an old file is put right again");
}
{
  // Moved by sync, with an empty folder left in the old place: still said.
  const { a, old } = await changed();
  a.f.mkdirs("G"); a.f.putText("G/Home.md", "x"); a.f.putText(`G/${KEY_COPY_NAME}`, JSON.stringify(old)); a.f.files.delete(C); a.f.files.delete("F/Home.md"); a.f.mkdirs("F/_attachments");
  const e = await a.start(); await e.forceFullKeyScan();
  eq([await e.unlockFolder("G", ONE), a.said], [true, ["older"]], "moved, an empty folder left behind: it says so");
}
// ---- 0.683.7: the seventh review's case ----
{
  // A key walk that read the original's file before it was deleted publishes nothing.
  const { a, ea, old: dup } = await changed(); ea.lockFolder("F");
  const ad = a.f.app.vault.adapter as any, read = ad.read.bind(ad);
  let go!: () => void, reached!: () => void; const gate = new Promise<void>((r) => { go = r; }), at = new Promise<void>((r) => { reached = r; });
  let once = true;
  ad.read = async (p: string) => { const t = await read(p); if (once && p === C) { once = false; reached(); await gate; } return t; };
  const walk = ea.forceFullKeyScan(); await at;
  await ad.rmdir("F", true); ea.folderDeleted("F"); go(); await walk; ad.read = read;
  a.f.mkdirs("F"); a.f.putText("F/Home.md", "x"); put(a, dup); await Promise.all([ea.folderCreated("F"), ea.keyCopyArrived("F")]);
  await ea.reloadFolderKey("F"); await ea.forceFullKeyScan();
  eq([await ea.unlockFolder("F", X2), await ea.unlockFolder("F", ONE), onDisk(a).rev], [false, true, dup.rev], "deleted during a key walk: what takes its name keeps its own password");
}
console.warn = warn;
