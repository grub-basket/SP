// Run via `node scripts/tests/run.mjs`.
// 0.684.0 (RL-7, RL-10): the key file is saved and read back before every change
// of a password, recovery key or key, and an earlier password can be brought back.
import { fakeApp } from "./fake-app";
import { EncryptionService } from "../../src/encryption-service";
import { KEYFILE_NAME, KEY_COPY_NAME, type StashKey } from "../../src/folder-keystore";
import { KeyBackups, KEY_BACKUPS_KEPT } from "../../src/key-backups";
(globalThis as any).window ??= { setTimeout, clearTimeout };
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const warn = console.warn; console.warn = () => {};

const P = `F/${KEYFILE_NAME}`, C = `F/${KEY_COPY_NAME}`, DIR = ".obsidian/plugins/stashpad/key-backups";
const ONE = "password-one-long", TWO = "password-two-long", THREE = "password-three-long", REC = "recovery-pass-long";
const tick = () => new Promise((r) => setTimeout(r, 4));

async function device(secure: (id: string) => boolean = () => false) {
  const f = fakeApp(); f.mkdirs("F"); f.mkdirs(".obsidian/plugins/stashpad"); f.putText("F/Home.md", "x");
  const local: Record<string, string> = {}, sec: Record<string, string> = {}; let cfg: any = {};
  Object.assign(f.app as any, { appId: "v1", loadLocalStorage: (k: string) => (k in local ? JSON.parse(local[k]) : null), saveLocalStorage: (k: string, v: unknown) => { local[k] = JSON.stringify(v); },
    secretStorage: { getSecret: (k: string) => sec[k] ?? null, setSecret: (k: string, v: string) => { sec[k] = v; }, listSecrets: () => Object.keys(sec) } });
  const asked: string[] = []; const d = { f, sec, asked, on: true, answer: "stop" as "again" | "without" | "stop", enc: null as unknown as EncryptionService };
  const e = new EncryptionService(f.app, () => cfg, async (c: any) => { cfg = { ...cfg, ...(c ?? {}) }; }, (_f, id) => secure(id));
  e.keyBackups = new KeyBackups((f.app as any).vault.adapter, () => DIR); e.backUpKeys = () => d.on;
  e.onBackupFailed = async (_folder, why) => { asked.push(why); const a = d.answer; if (a === "again") d.answer = "stop"; return a; };
  await e.whenKeysReady(); d.enc = e;
  return d;
}
const onDisk = (d: { f: any }, p = C) => JSON.parse(new TextDecoder().decode(d.f.files.get(p)!)) as StashKey;
const saved = (d: { f: any }) => [...d.f.files.keys()].filter((p: string) => p.startsWith(`${DIR}/`));
const fails = async (p: Promise<unknown>): Promise<string> => p.then(() => "", (e: Error) => e.message);

{
  const d = await device(), e = d.enc;
  await e.setupFolderKey("F", ONE, "p");
  eq(saved(d).length, 0, "a new key has nothing before it");
  const first = onDisk(d); await tick();
  await e.changeFolderPassword("F", TWO);
  const b = await e.keyBackupsFor("F");
  eq([b.length, b[0].before, b[0].folder, JSON.stringify(b[0].file) === JSON.stringify(first)], [1, "password", "F", true], "the file as it was is saved first");
  await tick(); await e.setFolderRecoveryPassword("F", REC); await tick();
  eq((await e.keyBackupsFor("F")).map((x) => x.before), ["recovery password", "password"], "newest first");
  e.lockFolder("F");

  // ---- going back, with the folder locked
  eq(await fails(e.goBackToSecret("F", "never-used-here")), "That doesn't open any earlier version of this folder's key on this device. Check it and try again.", "an unknown password");
  eq(await fails(e.goBackToSecret("F", TWO)), "That one opens the folder now, so there's nothing to go back to.", "the one it has");
  const before = onDisk(d); await tick();
  const r = await e.goBackToSecret("F", ONE);
  eq([r.kind, r.copyCurrent, e.isFolderUnlocked("F")], ["password", true, false], "the earlier password is back, and the folder isn't opened by it");
  const now = onDisk(d);
  eq([(now.rev ?? 0) > (before.rev ?? 0), now.slots.length, !!now.slots[1].recovery], [true, 2, true], "as a new change, with the recovery password made since");
  eq([await e.unlockFolder("F", TWO), await e.unlockFolder("F", ONE)], [false, true], "only the earlier password opens it"); e.lockFolder("F");
  eq(await e.unlockFolder("F", REC), true, "and the recovery password still does");
  await tick(); await e.goBackToSecret("F", TWO);
  eq(await e.unlockFolder("F", TWO), true, "and back again: going back was backed up too");

  // ---- a recovery password that was removed
  await tick(); await e.removeFolderRecoveryPassword("F");
  await e.changeFolderPassword("F", THREE); await tick(); e.lockFolder("F"); await e.goBackToSecret("F", TWO);
  eq([await e.unlockFolder("F", REC), onDisk(d).slots.length], [false, 1], "going back to a password doesn't bring back a recovery password that was removed");
  await tick(); eq((await e.goBackToSecret("F", REC)).kind, "recovery", "asked for by itself, it comes back");
  e.lockFolder("F"); eq([await e.unlockFolder("F", TWO), await e.unlockFolder("F", REC)], [true, true], "next to the password");
}
{
  // ---- the backup can't be saved
  const d = await device(), e = d.enc, adapter = (d.f.app as any).vault.adapter, write = adapter.write;
  await e.setupFolderKey("F", ONE, "p"); const was = JSON.stringify(onDisk(d)); await tick();
  adapter.write = async (p: string, t: string) => { if (p.startsWith(DIR)) throw new Error("disk full"); return write(p, t); };
  eq([await fails(e.changeFolderPassword("F", TWO)), JSON.stringify(onDisk(d)) === was, d.asked], ["The folder's key file couldn't be backed up first. Nothing was changed.", true, ["disk full"]], "stop: nothing is changed");
  adapter.write = async (p: string, t: string) => write(p, p.startsWith(DIR) ? t.slice(0, 40) : t);
  d.answer = "again";
  eq([!!(await fails(e.changeFolderPassword("F", TWO))), JSON.stringify(onDisk(d)) === was, d.asked.length], [true, true, 3], "one cut short counts as failed, and Try again tries again");
  d.answer = "without"; await e.changeFolderPassword("F", TWO); e.lockFolder("F");
  eq(await e.unlockFolder("F", TWO), true, "or it goes ahead without one");
  e.onBackupFailed = null;
  assert(!!(await fails(e.changeFolderPassword("F", THREE))), "nobody to ask: nothing is changed");
  d.on = false; const n = saved(d).length; await e.changeFolderPassword("F", THREE);
  eq(saved(d).length, n, "turned off: none is made");
}
{
  // ---- the key file is gone, or cut short
  const d = await device(), e = d.enc;
  await e.setupFolderKey("F", ONE, "p", true); await tick(); await e.changeFolderPassword("F", TWO, true);
  const kc = () => Object.values(d.sec).includes(ONE);
  e.lockFolder("F"); for (const p of [P, C]) d.f.files.delete(p);
  const gone = await fails(e.goBackToSecret("F", ONE));
  eq([gone, onDisk(d).slots.length, await e.unlockFolder("F", ONE)], ["", 1, true], "a missing key file is made again from the backup");
  assert(kc(), "and what's saved on this device opens it");
}
{
  // The same after a scan (a restart), with a recovery password made since.
  const d = await device(), e = d.enc, drop = () => { e.lockFolder("F"); for (const p of [P, C]) d.f.files.delete(p); };
  await e.setupFolderKey("F", ONE, "p"); await tick(); await e.changeFolderPassword("F", TWO); await tick(); await e.setFolderRecoveryPassword("F", REC); await tick();
  eq(e.keyFileMissing("F"), false, "its key file is there");
  drop(); await e.forceFullKeyScan();
  eq([e.hasOwnFolderKey("F"), e.keyFileMissing("F"), (await e.keyBackupsFor("F")).length], [false, true, 2], "a scan finds no key, but it's known to be missing");
  await e.goBackToSecret("F", REC);
  eq([await e.unlockFolder("F", TWO), await e.unlockFolder("F", REC), onDisk(d).slots.length], [true, true, 2], "what opened the last one puts that back, whole"); await tick();
  drop(); await e.forceFullKeyScan(); await e.goBackToSecret("F", ONE);
  eq([await e.unlockFolder("F", TWO), await e.unlockFolder("F", ONE), await e.unlockFolder("F", REC)], [false, true, true], "an earlier password keeps the recovery password made since"); await tick();
  // The key file turns up while it's checking.
  await e.changeFolderPassword("F", THREE); const late = [P, C].map((p) => d.f.files.get(p)!.slice()); drop();
  const store = e.keyBackups as KeyBackups, of = store.of.bind(store); store.of = async (id) => { d.f.files.set(P, late[0]); d.f.files.set(C, late[1]); return of(id); };
  assert(/arrived/.test(await fails(e.goBackToSecret("F", TWO))), "a key file that arrives meanwhile isn't written over"); store.of = of;
  eq(await e.unlockFolder("F", THREE), true, "it opens the folder");
}
{
  // ---- secure folders: the generated key stays, Replace key shuts the old one out
  let ids = new Set<string>(["sec1"]);
  const d = await device((id) => ids.has(id)), e = d.enc;
  const proto = e as any; proto.isSecureFolder = (_f: string, id: string) => ids.has(id);
  const made = await e.createSecureFolderKey("F", "sec1"); await tick();
  const A = "my-own-first-password-123", B = "my-own-second-password-456";
  await e.setSecureFolderPassword("F", A); await tick(); await e.setSecureFolderPassword("F", B); await tick();
  eq((await e.keyBackupsFor("F")).length, 2, "both changes are backed up");
  await e.goBackToSecret("F", A);
  const s = onDisk(d).slots; eq([s.length, !!s[0].recovery, s[1].recoveryKey], [2, false, true], "the recovery key stays");
  e.lockFolder("F"); eq([await e.unlockFolder("F", B), await e.unlockFolder("F", A)], [false, true], "the earlier password opens it"); e.lockFolder("F");
  eq(await e.unlockFolder("F", made.recoveryKey), true, "and so does the recovery key");
  await tick(); const r = await e.replaceSecureFolderKey("F", "brand-new-password-99-xyz", { parkOldKey: async () => null } as any); ids.add(r.newKeyId);
  const old = await (e.keyBackups as KeyBackups).of("sec1");
  eq(old[0].before, "key", "the old key is backed up before it's replaced");
  eq(await fails(e.goBackToSecret("F", A)), "That's from before the folder's key was replaced. Replacing the key shuts out everything that opened it before, so there's no going back to it.", "no going back past it");
  await e.forgetReplacedKeyBackups("F");
  eq((await (e.keyBackups as KeyBackups).of("sec1")).length, 0, "its backups go with the old copy");
}
{
  // ---- a new password while the old key file is missing
  const d = await device(), e = d.enc, drop = () => { e.lockFolder("F"); for (const p of [P, C]) d.f.files.delete(p); };
  await e.setupFolderKey("F", ONE, "p"); await tick(); drop();
  eq(await e.keyFileGone("F"), true, "noticed before the next scan too");
  await e.forceFullKeyScan();
  assert(/missing/.test(await fails(e.setupFolderKey("F", TWO, "p"))), "a new password doesn't take the place of the only copy");
  assert(/parent folder/.test(await fails(e.setupFolderKey("F/Sub", TWO, "p"))), "nor does a folder in it get one");
  await e.goBackToSecret("F", ONE); eq(await e.unlockFolder("F", ONE), true, "which can still be brought back"); await tick();
  assert(/there again/.test(await fails(e.forgetMissingKey("F"))), "a key that's there isn't forgotten");
  drop(); await e.forceFullKeyScan(); const id = e.knownKeys.any("F")!.keyId;
  await e.forgetMissingKey("F");
  eq([e.keyFileMissing("F"), (await (e.keyBackups as KeyBackups).of(id)).length > 0], [false, true], "forgotten on the person's word, saved first");
  await e.setupFolderKey("F", TWO, "p"); eq(await e.unlockFolder("F", TWO), true, "then a new password can be set");
}
{
  // ---- a folder deleted while Obsidian was closed: its remembered key blocks nothing
  const d = await device(), e = d.enc;
  await e.setupFolderKey("F", ONE, "p"); await tick(); e.lockFolder("F"); const id = onDisk(d).keyId;
  for (const p of [P, C]) d.f.files.delete(p);
  await e.forceFullKeyScan();
  assert(/parent folder/.test(await fails(e.assertFolderCanGetKey("F/New"))), "while it's there, it does");
  const ad = (e as any).app.vault.adapter, exists = ad.exists.bind(ad); ad.exists = async (p: string) => p !== "F" && exists(p);
  eq(await e.missingKeyOwner("F/New"), null, "gone: nothing to ask about");
  eq(await e.assertFolderCanGetKey("F/New"), "F/New", "and a folder can be made under its name"); ad.exists = exists;
  eq([e.keyFileMissing("F"), (await (e.keyBackups as KeyBackups).of(id)).map((b) => b.before)], [false, ["forgotten"]], "its key was saved and forgotten, so the parent made again doesn't block either");
}
{
  // ---- a forgotten key's copy is marked as one, also when the same file was just saved
  const d = await device(), e = d.enc, kb = e.keyBackups as KeyBackups;
  await e.setupFolderKey("F", ONE, "p"); await tick(); e.lockFolder("F"); const sk = onDisk(d);
  await kb.save("F", e.knownKeys.any("F")!, "key");
  for (const p of [P, C]) d.f.files.delete(p);
  await e.forceFullKeyScan(); await e.forgetMissingKey("F");
  eq((await kb.of(sk.keyId)).map((b) => b.before), ["forgotten", "key"], "so removing old copies leaves it");
  await kb.save("F", sk, "forgotten"); eq((await kb.of(sk.keyId)).length, 2, "once is enough");
}
{
  // ---- files gone, and the last one loaded isn't signed with the folder's key
  const d = await device(), e = d.enc;
  await e.setupFolderKey("F", ONE, "p"); await tick(); await e.setFolderRecoveryPassword("F", REC); await tick(); e.lockFolder("F");
  const good = onDisk(d); for (const p of [P, C]) d.f.files.delete(p);
  (e as any).folderKeyFiles.set("F", { ...good, rev: (good.rev ?? 0) + 1000, slots: [good.slots[0]] });
  await e.goBackToSecret("F", REC);
  eq([onDisk(d).slots.length, await e.unlockFolder("F", ONE), await e.unlockFolder("F", REC)], [2, true, true], "the confirmed one is brought back");
}
{
  // ---- the folder is locked while "couldn't back up" is open
  const d = await device(), e = d.enc;
  await e.setupFolderKey("F", ONE, "p"); await tick(); const was = onDisk(d).rev;
  (e.keyBackups as KeyBackups).save = async () => { throw new Error("full"); };
  e.onBackupFailed = async () => { e.lockFolder("F"); return "without"; };
  assert(/locked while/.test(await fails(e.changeFolderPassword("F", TWO))), "the change stops");
  eq(onDisk(d).rev, was, "and nothing was written");
}
{
  // ---- converted to a secure folder: its recovery password from before
  let isSecure = false;
  const d = await device(() => isSecure), e = d.enc;
  const long = "a-long-enough-recovery-pass-77";
  await e.setupFolderKey("F", ONE, "p"); await tick(); await e.setFolderRecoveryPassword("F", long); await tick(); await e.removeFolderRecoveryPassword("F"); await tick();
  isSecure = true; e.convertedKeyIds = () => new Set([onDisk(d).keyId]);
  eq((await e.goBackToSecret("F", long)).kind, "password", "it comes back as the password");
  eq([await e.unlockFolder("F", ONE), await e.unlockFolder("F", long), onDisk(d).slots.length], [false, true, 1], "the only lock"); await tick();
  await e.setSecureFolderPassword("F", "another-long-password-88"); await tick();
  assert(!!(await e.addSecureRecoveryKey("F")).recoveryKey, "and the password and the recovery key can still be changed"); await tick();
  await e.goBackToSecret("F", ONE);
  eq([onDisk(d).slots.length, onDisk(d).slots[1].recoveryKey], [2, true], "the recovery key made since stays");
}
{
  // ---- how many are kept; junk in the folder
  const f = fakeApp(); f.mkdirs("B"); const b = new KeyBackups((f.app as any).vault.adapter, () => "B");
  const file = (n: number) => ({ v: 1, keyId: "a/../b", folderPath: "F", createdAt: "", rev: n, slots: [{ id: "s", label: "", wrapped: "x", createdAt: "" }] }) as unknown as StashKey;
  for (let n = 1; n <= KEY_BACKUPS_KEPT + 3; n++) await b.save("F", file(n), "password", 1000);
  const all = await b.of("a/../b");
  eq([all.length, all[0].file.rev, all[all.length - 1].file.rev], [KEY_BACKUPS_KEPT, KEY_BACKUPS_KEPT + 3, 4], "the oldest go first, also within one moment");
  await b.save("F", file(KEY_BACKUPS_KEPT + 3), "password", 2000); eq((await b.of("a/../b")).length, KEY_BACKUPS_KEPT, "the same file twice is one backup");
  assert([...f.files.keys()].every((p) => p.startsWith("B/ab-")), "the key id can't lead out of the folder");
  f.putText("B/ab-9999999.json", "{"); eq((await b.of("a/../b"))[0].file.rev, KEY_BACKUPS_KEPT + 3, "a damaged one is passed over");
}
console.warn = warn;
