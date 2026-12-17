// Run via `node scripts/tests/run.mjs`.
// 0.675.0 (leftover review lows): folder keys that follow late, key changes whose
// write reports an error, old-key backups, and histories of notes sharing an id.
import { fakeApp } from "./fake-app";
import { TFile } from "obsidian";
import { EncryptionService } from "../../src/encryption-service";
import { lockSubtree } from "../../src/encryption-ops";
import { HistorySweep } from "../../src/history-sweep";
import { NoteHistoryStore } from "../../src/note-history";
import { SecureNoteStore, landedInstead, secureNoteStagingPaths } from "../../src/secure-note-store";
import { encodeSecureNote, type SecureKey } from "../../src/secure-note-format";
import { encodeSecureFile } from "../../src/secure-file-format";
import { SecureRekeyIO } from "../../src/secure-rekey-io";
import { RekeyWaits } from "../../src/secure-rekey-waits";
import { rekeyBackupPath, rekeyItems, rekeyOne } from "../../src/secure-rekey";

const G = globalThis as any;
G.window ??= { setTimeout, clearTimeout };
const assert = G.__assert as (c: boolean, m: string) => void;
const eq = G.__eq as (a: unknown, b: unknown, m: string) => void;
const errOf = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); return "ok"; } catch (e) { return (e as Error).message; } };
const same = (a: Uint8Array | undefined, b: Uint8Array): boolean => !!a && Buffer.from(a).equals(Buffer.from(b));

const HID = ".stashkey", COPY = "_stashpad-key.stashkey";
const key = (id: string, folder: string, extra: object = {}) => ({ v: 1, keyId: id, folderPath: folder, slots: [{ id: "s1", label: "Folder password", wrapped: "AAAA" }], createdAt: "2026-12-01T00:00:00Z", ...extra });
const put = (f: ReturnType<typeof fakeApp>, folder: string, id: string, names = [HID, COPY], extra: object = {}) => { for (const n of names) f.putText(`${folder}/${n}`, JSON.stringify(key(id, folder, extra))); };
const service = async (f: ReturnType<typeof fakeApp>): Promise<any> => { const e = new EncryptionService(f.app as any, () => ({}) as any, async () => undefined, () => false); await e.whenKeysReady(); return e; };
const unlock = (e: any, folder: string, id: string): void => { e.folderSessionKeys.set(folder, new Uint8Array(32).fill(7)); e.folderSessionKeyIds.set(folder, id); };

// ---- a deleted keyed folder that sync puts back file by file ----
{
  const f = fakeApp(); f.mkdirs("D"); put(f, "D", "k1");
  const e = await service(f);
  unlock(e, "D", "k1");
  for (const n of [HID, COPY]) f.files.delete(`D/${n}`);
  await e.folderCreated("D");
  eq(e.folderKeyFiles.has("D"), false, "setup: the folder is back without its key file");
  put(f, "D", "k1", [COPY]);
  await e.keyCopyArrived("D");
  eq([e.folderKeyFiles.get("D")?.keyId, e.folderSessionKeys.has("D")], ["k1", false], "its key is known as soon as the file comes in; it still asks for the password");
}

// ---- following a moved folder ----
{ // the keyed subfolder comes later than its parent
  const f = fakeApp(); f.mkdirs("Old/sub"); f.mkdirs("New"); put(f, "Old/sub", "k1", [HID]); f.putText("New/a.md", "x");
  const e = await service(f);
  await e.followMovedFolder("Old", "New");
  assert(f.files.has(`Old/sub/${HID}`), "setup: nowhere to put the subfolder's key yet");
  assert(e.followTimer !== null, "and another try is waiting");
  f.mkdirs("New/sub");
  await e.followLate();
  eq([f.files.has(`New/sub/${HID}`), f.files.has(`Old/sub/${HID}`), e.folderKeyFiles.get("New/sub")?.keyId], [true, false, "k1"], "a subfolder that came later gets its key");
  e.scheduleFollow(0); eq(e.followTimer, null, "and nothing is left to try");
}
{ // the new place was loaded from an older copy
  const f = fakeApp(); f.mkdirs("Old"); f.mkdirs("New");
  put(f, "Old", "k1", [HID], { rev: 5, slots: [{ id: "s9", label: "Folder password", wrapped: "NEWER" }] }); put(f, "New", "k1", [COPY], { rev: 2 });
  const e = await service(f);
  eq(e.folderKeyFiles.get("New")?.rev, 2, "setup: the older copy is loaded");
  await e.followMovedFolder("Old", "New");
  eq(e.folderKeyFiles.get("New")?.rev, 5, "the newer key left behind is loaded at once");
  e.scheduleFollow(99);
}
{ // a folder picked by hand
  const f = fakeApp(); for (const d of ["Old", "Plain", "Keyed", "None"]) f.mkdirs(d);
  put(f, "Old", "k1", [HID]); put(f, "Keyed", "k2");
  const e = await service(f);
  eq([await e.followMovesKey("Old", "Plain"), await e.followMovesKey("Old", "Keyed"), await e.followMovesKey("None", "Plain")], [true, false, false], "asked only when a key would move into a place without one");
}

// 0.675.1 (blind review): what a late try must leave alone
for (const how of ["visible file left in the old place", "its own hidden key there"]) {
  const f = fakeApp(); f.mkdirs("Old"); f.mkdirs("New"); put(f, "Old", "k1", [HID]);
  const vis = how.startsWith("visible"); if (vis) f.putText("Old/a.md", "x");
  put(f, "New", "k1", vis ? [COPY] : [HID, COPY]);
  const e = await service(f); unlock(e, "Old", "k1");
  await e.followMovedFolder("Old", "New");
  assert(e.folderSessionKeys.has("New"), `${how}: setup: open after the follow`);
  e.lockFolder("New"); await e.followLate();
  eq(e.folderSessionKeys.has("New"), false, `${how}: a folder locked since stays locked`);
  await e.removeFolderKeyFile("New"); f.files.delete("Old/a.md"); await e.followLate();
  eq([e.folderKeyFiles.has("New"), f.files.has(`New/${HID}`)], [false, false], `${how}: encryption removed since stays removed`);
  e.scheduleFollow(99);
}
{ // the parent is locked before its subfolder comes
  const f = fakeApp(); f.mkdirs("Old/sub"); f.mkdirs("New"); put(f, "Old", "k0", [HID]); put(f, "Old/sub", "k1", [HID]); f.putText("New/a.md", "x");
  const e = await service(f); unlock(e, "Old", "k0"); unlock(e, "Old/sub", "k1");
  await e.followMovedFolder("Old", "New"); e.lockFolder("New");
  f.mkdirs("New/sub"); await e.followLate();
  eq([e.folderKeyFiles.get("New/sub")?.keyId, e.folderSessionKeys.has("New/sub")], ["k1", false], "a late subfolder of a locked folder gets its key, not an open session");
  e.scheduleFollow(99);
}
{ // a key file this device refused
  const f = fakeApp(); f.mkdirs("Old"); f.mkdirs("New"); put(f, "Old", "k1", [HID]); put(f, "New", "k1");
  const e = await service(f); unlock(e, "New", "k1");
  put(f, "New", "planted", [COPY], { rev: 9, replaces: ["k1"], previousKeys: [{ keyId: "k1", wrapped: "AAAA" }] });
  await e.followMovedFolder("Old", "New"); await e.followLate();
  eq([e.folderKeyFiles.get("New")?.keyId, e.isFolderUnlocked("New")], ["k1", true], "a planted key file isn't loaded by following");
  e.scheduleFollow(99);
}

// 0.676.0: following again, moving on, and refused key files
for (const what of ["locked", "encryption removed"]) { // "Open New" clicked a second time
  const f = fakeApp(); f.mkdirs("Old"); f.mkdirs("New"); put(f, "Old", "k1", [HID]); f.putText("Old/a.md", "x"); put(f, "New", "k1", [COPY]);
  const e = await service(f); unlock(e, "Old", "k1");
  await e.followMovedFolder("Old", "New");
  assert(e.folderSessionKeys.has("New"), `${what}: setup: open after the first follow`);
  if (what === "locked") e.lockFolder("New"); else { await e.removeFolderKeyFile("New"); f.files.delete("Old/a.md"); }
  for (const m of e.followed) m.at -= 2 * 3_600_000;   // long after the tries stopped
  e.scheduleFollow(0); eq(e.followTimer, null, `${what}: the tries end after an hour`);
  if (what !== "locked") eq(await e.followMovesKey("Old", "New"), false, "nothing to ask about: no key would move");
  await e.followMovedFolder("Old", "New"); await e.followLate();
  eq([e.folderSessionKeys.has("New"), e.folderKeyFiles.has("New")], [false, what === "locked"], `${what}: stays so when the folder is followed again`);
  e.scheduleFollow(99);
}
{ // a newer hidden key stays behind at first
  const f = fakeApp(); f.mkdirs("Old"); f.mkdirs("New"); f.putText("Old/a.md", "x");
  put(f, "Old", "k1", [HID], { rev: 5 }); put(f, "New", "k1", [COPY], { rev: 2 });
  const e = await service(f);
  await e.followMovedFolder("Old", "New");
  eq(e.folderKeyFiles.get("New")?.rev, 2, "setup: the older copy, while the old place has a file");
  f.files.delete("Old/a.md"); await e.followLate();
  eq([e.folderKeyFiles.get("New")?.rev, f.files.has(`Old/${HID}`)], [5, false], "once the old place is empty, its newer key comes along");
  e.scheduleFollow(99);
}
for (const how of ["by sync", "renamed here"]) { // A to B, then B to C
  const f = fakeApp(); for (const d of ["A/sub", "B", "C"]) f.mkdirs(d); put(f, "A/sub", "k1", [HID]); f.putText("B/a.md", "x");
  const e = await service(f); unlock(e, "A/sub", "k1");
  await e.followMovedFolder("A", "B"); e.lockFolder("B/sub");
  if (how === "by sync") await e.followMovedFolder("B", "C"); else e.renameFolderPath("B", "C");
  f.mkdirs("C/sub"); await e.followLate();
  eq([e.folderKeyFiles.get("C/sub")?.keyId, f.files.has(`C/sub/${HID}`), e.folderSessionKeys.has("C/sub")], ["k1", true, false], `moved twice (${how}): the late subfolder gets its key in the last place, still locked`);
  e.scheduleFollow(99);
}
for (const how of ["followed", "its copy arrived"]) { // a refused key file where the index knows nothing
  const f = fakeApp(); f.mkdirs("Old"); f.mkdirs("New"); put(f, "Old", "k1", [HID]);
  const e = await service(f); unlock(e, "Old", "k1"); e.rejectedKeys.add("planted");
  put(f, "New", "planted", [COPY], { rev: 9, replaces: ["k1"], previousKeys: [{ keyId: "k1", wrapped: "AAAA" }] });
  if (how === "followed") await e.followMovedFolder("Old", "New"); else await e.keyCopyArrived("New");
  eq([e.folderKeyFiles.get("New")?.keyId, e.folderSessionKeys.has("New")], how === "followed" ? ["k1", true] : [undefined, false], `a key file refused here isn't loaded in a new place (${how})`);
  e.scheduleFollow(99);
}

// 0.676.1 (blind review): a place whose key went for another reason
for (const vis of [true, false]) { // deleted, then put back by sync
  const f = fakeApp(); f.mkdirs("Old"); f.mkdirs("New"); put(f, "Old", "k1", [HID]); if (vis) f.putText("Old/a.md", "x"); put(f, "New", "k1", vis ? [COPY] : [HID, COPY]);
  const e = await service(f); unlock(e, "Old", "k1");
  await e.followMovedFolder("Old", "New"); assert(e.folderSessionKeys.has("New"), "setup: open after the follow");
  for (const n of [HID, COPY]) f.files.delete(`New/${n}`);
  await e.folderCreated("New"); await e.followLate();
  eq([e.folderKeyFiles.has("New"), e.folderSessionKeys.has("New")], [false, false], "setup: back, its key file not yet");
  put(f, "New", "k1", [COPY]); await e.keyCopyArrived("New"); await e.followLate();
  eq([e.folderKeyFiles.get("New")?.keyId, e.folderSessionKeys.has("New")], ["k1", false], `a deleted folder that came back asks for its password (old place ${vis ? "has a file" : "empty"})`);
  e.scheduleFollow(99);
}
for (const how of ["deleted", "renamed"]) { // another folder takes its name
  const f = fakeApp(); f.mkdirs("Old/sub"); f.mkdirs("New/sub"); put(f, "Old/sub", "k1", [HID]); put(f, "New/sub", "k1");
  const e = await service(f); unlock(e, "Old/sub", "k1");
  await e.followMovedFolder("Old", "New"); assert(e.folderKeyFiles.has("New/sub"), "setup: keyed");
  for (const n of [HID, COPY]) { if (how === "renamed") put(f, "New/sub2", "k1", [n]); f.files.delete(`New/sub/${n}`); }
  if (how === "renamed") e.renameFolderPath("New/sub", "New/sub2"); else await e.folderCreated("New/sub");
  f.putText("New/sub/plain.md", "x"); await e.folderCreated("New/sub"); await e.followLate();
  eq([e.folderKeyFiles.has("New/sub"), f.files.has(`New/sub/${HID}`), f.files.has(`Old/sub/${HID}`)], [false, false, true], `${how}: a new folder of that name gets no key`);
  // 0.676.2: the renamed one is looked for under its new name, and has its key.
  eq(await e.followMovesKey("Old", "New"), how === "deleted", `${how}: following it by hand asks when a key would move`);
  if (how === "renamed") { await e.followMovedFolder("Old", "New"); eq([e.folderKeyFiles.has("New/sub"), f.files.has(`New/sub/${HID}`)], [false, false], "and gives the new folder nothing"); }
  e.scheduleFollow(99);
}

// 0.676.2 (second blind review)
for (const copyCame of [false, true]) { // renamed before it got its key
  const f = fakeApp(); f.mkdirs("Old/sub"); f.mkdirs("New/sub"); put(f, "Old/sub", "k1", [HID]); f.putText("Old/sub/a.md", "x");
  const e = await service(f); unlock(e, "Old/sub", "k1");
  await e.followMovedFolder("Old", "New"); eq(e.folderKeyFiles.has("New/sub"), false, "setup: no key there yet");
  f.mkdirs("New/sub2"); e.renameFolderPath("New/sub", "New/sub2");
  f.putText("New/sub/plain.md", "x"); await e.folderCreated("New/sub");
  if (copyCame) { put(f, "New/sub2", "k1", [COPY]); await e.keyCopyArrived("New/sub2"); }
  f.files.delete("Old/sub/a.md"); await e.followLate();
  eq([f.files.has(`New/sub/${HID}`), e.folderKeyFiles.has("New/sub"), e.folderSessionKeys.has("New/sub")], [false, false, false], `a new folder of the old name gets no key and isn't open (copy came: ${copyCame})`);
  eq([f.files.has(`New/sub2/${HID}`), e.folderKeyFiles.get("New/sub2")?.keyId], [true, "k1"], "the renamed one gets it");
  e.scheduleFollow(99);
}
{ // the folder above both is renamed
  const f = fakeApp(); f.mkdirs("W/Old/sub"); f.mkdirs("W/New"); put(f, "W/Old/sub", "k1", [HID]);
  const e = await service(f);
  await e.followMovedFolder("W/Old", "W/New");
  f.mkdirs("Job/Old/sub"); f.mkdirs("Job/New/sub"); put(f, "Job/Old/sub", "k1", [HID]); f.files.delete(`W/Old/sub/${HID}`);
  e.renameFolderPath("W", "Job"); await e.keyChecksDone?.();
  e.scheduleFollow(0); assert(e.followTimer !== null, "still trying under the new name");
  await e.followLate();
  eq([f.files.has(`Job/New/sub/${HID}`), e.folderKeyFiles.get("Job/New/sub")?.keyId], [true, "k1"], "a late subfolder gets its key there");
  e.scheduleFollow(99);
}
for (const how of ["parent renamed", "followed elsewhere in between"]) { // what was locked stays locked
  const f = fakeApp(); const W = how === "parent renamed" ? "Job" : "W";
  f.mkdirs("W/Old"); f.mkdirs("W/New"); f.mkdirs("W/Other"); put(f, "W/Old", "k1", [HID]); f.putText("W/Old/a.md", "x"); put(f, "W/New", "k1", [COPY]);
  const e = await service(f); unlock(e, "W/Old", "k1");
  await e.followMovedFolder("W/Old", "W/New"); assert(e.folderSessionKeys.has("W/New"), "setup: open");
  e.lockFolder("W/New");
  if (W === "Job") {
    f.mkdirs("Job/Old"); f.mkdirs("Job/New"); put(f, "Job/Old", "k1", [HID]); f.putText("Job/Old/a.md", "x"); put(f, "Job/New", "k1", [COPY]);
    for (const n of [`W/Old/${HID}`, "W/Old/a.md", `W/New/${COPY}`]) f.files.delete(n);
    e.renameFolderPath("W", "Job");
  } else await e.followMovedFolder("W/Old", "W/Other");
  assert(e.folderSessionKeys.has(`${W}/Old`), "setup: the old place is still open");
  await e.followMovedFolder(`${W}/Old`, `${W}/New`);
  eq(e.folderSessionKeys.has(`${W}/New`), false, `${how}: the locked folder doesn't open again`);
  e.scheduleFollow(99);
}
{ // a place picked by hand is the place, whatever was renamed away from its name
  const f = fakeApp(); f.mkdirs("Old"); f.mkdirs("New"); put(f, "Old", "k1", [HID]); f.putText("Old/a.md", "x");
  const e = await service(f);
  await e.followMovedFolder("Old", "New"); f.mkdirs("N2"); e.renameFolderPath("New", "N2");
  f.files.delete("Old/a.md"); await e.followMovedFolder("Old", "New");
  eq([f.files.has(`New/${HID}`), f.files.has(`N2/${HID}`)], [true, false], "the key goes to the folder picked");
  e.scheduleFollow(99);
}
// 0.676.3 (third blind review): wherever the subfolder goes, and back
for (const [what, go, want] of [
  ["moved out and renamed there", async (f: any, e: any) => { f.mkdirs("X/sub"); e.renameFolderPath("New/sub", "X/sub"); f.mkdirs("X/sub2"); e.renameFolderPath("X/sub", "X/sub2"); }, "X/sub2"],
  ["moved out and back", async (f: any, e: any) => { f.mkdirs("X/sub"); e.renameFolderPath("New/sub", "X/sub"); e.lastFolderRename = null; e.renameFolderPath("X/sub", "New/sub"); }, "New/sub"],
  ["followed elsewhere and back", async (f: any, e: any) => { f.mkdirs("New/x"); e.renameFolderPath("New/sub", "New/x"); f.mkdirs("Other"); await e.followMovedFolder("Old", "Other"); await e.followMovedFolder("Old", "New"); }, "New/x"],
  ["renamed while another place was followed", async (f: any, e: any) => { f.mkdirs("Other"); await e.followMovedFolder("Old", "Other"); f.mkdirs("New/x"); e.renameFolderPath("New/sub", "New/x"); await e.followMovedFolder("Old", "New"); }, "New/x"],
  ["another folder picked at the old name", async (f: any, e: any) => { f.mkdirs("New/x"); e.renameFolderPath("New/sub", "New/x"); f.mkdirs("N2/x"); e.renameFolderPath("New", "N2"); await e.followMovedFolder("Old", "New"); }, "New/sub"],
] as [string, (f: any, e: any) => Promise<void>, string][]) {
  const f = fakeApp(); f.mkdirs("Old/sub"); f.mkdirs("New/sub"); put(f, "Old/sub", "k1", [HID]); f.putText("Old/sub/a.md", "x");
  const e = await service(f); unlock(e, "Old/sub", "k1");
  await e.followMovedFolder("Old", "New"); await go(f, e);
  for (const d of ["X/sub", "New/sub", "New/x"]) f.mkdirs(d);   // ordinary folders at the other names
  f.files.delete("Old/sub/a.md");
  await e.followLate();
  eq([...f.files.keys()].filter((p: string) => p.endsWith(HID)), [`${want}/${HID}`], `${what}: the key is in ${want}`);
  eq([...e.folderSessionKeys.keys()], [want], `${what}: and only it is open`);
  e.scheduleFollow(99);
}
{ // what is asked about is where the key would go
  const f = fakeApp(); f.mkdirs("Old/sub"); f.mkdirs("New/sub"); put(f, "Old/sub", "k1", [HID]); f.putText("Old/sub/a.md", "x");
  const e = await service(f); await e.followMovedFolder("Old", "New");
  f.mkdirs("New/x"); e.renameFolderPath("New/sub", "New/x"); put(f, "New/sub", "k2");
  f.mkdirs("Other"); await e.followMovedFolder("Old", "Other");
  eq(await e.followMovesKey("Old", "New"), true, "a key would move into New/x, though New/sub has one");
  e.scheduleFollow(99);
}
{ // a refused visible copy isn't what a fresh look loads
  const f = fakeApp(); f.mkdirs("R"); put(f, "R", "k1", [HID]); put(f, "R", "bad", [COPY], { rev: 9 });
  const e = await service(f); e.rejectedKeys.add("bad"); e.folderKeyFiles.clear(); e.negativeProbes.clear();
  await e.probeFolderChain("R");
  eq(e.folderKeyFiles.get("R")?.keyId, "k1", "the good key is loaded");
  f.files.delete(`R/${HID}`); e.folderKeyFiles.clear(); await e.probeFolderChain("R");
  eq(e.folderKeyFiles.get("R")?.keyId, "bad", "with only a refused one, the folder still counts as keyed");
}

// ---- a key change whose write reports an error ----
for (const [what, call] of [
  ["password change", (e: any) => e.changeFolderPassword("P", "new")],
  ["recovery password", (e: any) => e.setFolderRecoveryPassword("P", "new")],
  ["recovery password removed", (e: any) => e.removeFolderRecoveryPassword("P")],
] as const) for (const landed of [true, false]) {
  const f = fakeApp(); f.mkdirs("P");
  put(f, "P", "k1", [HID, COPY], { slots: [{ id: "s1", label: "Folder password", wrapped: "AAAA" }, { id: "r1", kind: "recovery", label: "Recovery", wrapped: "RRRR" }] });
  const e = await service(f); unlock(e, "P", "k1");
  const ks = e.folderKeystore, before = JSON.stringify(e.folderKeyFiles.get("P"));
  const next = (sk: any) => ({ ...sk, slots: [{ id: "s2", label: "new", wrapped: "BBBB" }] });
  ks.changePassword = async (sk: any) => next(sk); ks.setRecovery = async (sk: any) => next(sk); ks.removeRecovery = next; ks.hasRecovery = () => true;
  ks.write = async (_o: string, sk: any) => { if (landed) f.putText(`P/${HID}`, JSON.stringify({ ...sk, rev: 1 })); throw new Error("read-back failed"); };
  const r = await errOf(() => call(e));
  if (landed) {
    eq([r, e.folderKeyFiles.get("P")?.slots[0].id, e.folderKeyFiles.get("P")?.rev], ["ok", "s2", 1], `${what}: in place though the write complained: loaded`);
    eq(JSON.parse(f.text(`P/${COPY}`)!).slots[0].id, "s2", `${what}: and the copy that syncs has it`);
  } else eq([r, JSON.stringify(e.folderKeyFiles.get("P"))], ["read-back failed", before], `${what}: not in place: the error is passed on, the old key stays loaded`);
}

// ---- an unlock puts the synced copy right first, then the hidden file ----
{
  const src = EncryptionService.prototype as any, calls: string[] = [];
  const f = fakeApp(); f.mkdirs("U");
  const e = await service(f);
  const { encryptStash } = await import("../../src/stash-crypto");
  const w = await encryptStash(new Uint8Array(32).fill(9), "pw"), b64 = Buffer.from(w.data).toString("base64");
  const slot = { id: "s1", label: "Folder password", wrapped: b64, kdf: w.kdf };
  put(f, "U", "k1", [HID, COPY], { rev: 1, slots: [{ ...slot, id: "old" }] });
  await e.refreshStashKeyIndex(); await e.whenKeysReady();
  e.folderKeyFiles.set("U", key("k1", "U", { rev: 3, slots: [slot] }));
  for (const m of ["putLoadedBack", "catchUpHidden"]) { const was = e.folderKeystore[m].bind(e.folderKeystore); e.folderKeystore[m] = async (...a: unknown[]) => { const r = await was(...a); calls.push(`${m} ${r}`); return r; }; }
  assert(await src.unlockWithLoadedKeyOnce.call(e, "U", "pw", false), "setup: it opens");
  eq(calls, ["putLoadedBack upgraded", "catchUpHidden updated"], "both files take the key just opened, in one go");
  eq([HID, COPY].map((n) => JSON.parse(f.text(`U/${n}`)!).rev), [3, 3], "on the disk");
}

// ---- the same version landing intact over a damaged one ----
const K1: SecureKey = { keyId: "key00001", dek: new Uint8Array(32).fill(3) };
const K2: SecureKey = { keyId: "key00002", dek: new Uint8Array(32).fill(5), previous: [K1] } as SecureKey;
const note = (id: string, body: string): any => ({ header: { v: 1, id, parent: "__root__", created: "2026-12-10T10:00:00.000Z", title: "T", tags: [], links: [], attachments: [], fm: {} }, body });
const N = "Sec/abc123.stashsec";
{
  const whole = await encodeSecureNote(note("abc123", "the text"), K1), rot = whole.slice(); rot[rot.length - 5] ^= 0xff;
  eq([landedInstead(whole, "abc123", "mine", rot, false), landedInstead(rot, "abc123", "mine", whole, true)], ["whole", null], "the intact one counts as theirs; damage over an intact one doesn't");
  const f = fakeApp(); f.mkdirs("Sec"); f.files.set(N, rot.slice());
  const a = f.app.vault.adapter as any, wb = a.writeBinary; let landed = false;
  a.writeBinary = async (p: string, d: ArrayBuffer) => { await wb.call(a, p, d); if (p === N && !landed) { landed = true; f.files.set(N, whole.slice()); } };
  const r = await errOf(() => new SecureNoteStore(f.app as any).write("Sec", K1, note("abc123", "an overwrite")));
  assert(landed && /another version/.test(r), `the save is refused (${r})`);
  assert(same(f.files.get(N), whole), "and the intact file stays, not the damaged one");
}

// ---- a save cut short twice, the first time after naming its version ----
{
  const f = fakeApp(); f.mkdirs("Sec");
  const s = new SecureNoteStore(f.app as any), first = await s.write("Sec", K1, note("abc123", "one"));
  const expectSaveId = first.prefix.saveId, a = f.app.vault.adapter as any, wb = a.writeBinary;
  const cuts = async (n: number): Promise<string> => {
    let hit = 0;
    a.writeBinary = async (p: string, d: ArrayBuffer) => { if (p !== N) return wb.call(a, p, d); if (!hit++) f.files.set(N, new Uint8Array(d).slice(0, n)); throw new Error("EIO"); };
    const r = await errOf(() => s.write("Sec", K1, { ...note("abc123", "two"), expectSaveId })); a.writeBinary = wb; return r;
  };
  const long = (f.files.get(N)!.length) - 20;
  assert(/Couldn't save/.test(await cuts(long)), "setup: cut short after naming its version");
  assert(/Couldn't save/.test(await cuts(6)), "setup: and again, before naming one");
  eq(await errOf(() => s.write("Sec", K1, { ...note("abc123", "two"), expectSaveId })), "ok", "the third try goes through");
}

// ---- Replace key: old-key backups of attachments and conflict copies ----
{
  const id = "a".repeat(32), data = new Uint8Array([1, 2, 3]), info: any = { v: 1, id, name: "f.bin", type: "application/octet-stream", size: 3, created: "2026-12-02T00:00:00Z" };
  for (const [what, name, old, cur] of [
    ["attachment", `_attachments/${id}.stashatt`, await encodeSecureFile(info, data, K1), await encodeSecureFile(info, data, K2)],
    ["conflict copy", "abc123 (conflicted copy).stashsec", await encodeSecureNote(note("abc123", "x"), K1), await encodeSecureNote(note("abc123", "x"), K2)],
    ["another note's backup", "abc123 (conflicted copy).stashsec", await encodeSecureNote(note("zzz999", "x"), K1), await encodeSecureNote(note("abc123", "x"), K2)],
  ] as const) {
    const f = fakeApp(), p = `Sec/${name}`, bak = rekeyBackupPath(p); f.mkdirs("Sec/_attachments");
    f.files.set(p, cur.slice()); f.files.set(bak, old.slice());
    const items = rekeyItems("Sec", { notes: name.startsWith("_") ? [] : [p], trashNotes: [], files: name.startsWith("_") ? [p] : [], trashFiles: [] });
    eq([items.length, (await rekeyOne("Sec", items[0], K2, new SecureRekeyIO(f.app as any), new RekeyWaits())).outcome], [1, "current"], `${what}: already on the new key`);
    const kept = [...f.files.entries()].filter(([x, b]) => x.includes("_old-key/") && same(b, old)).length;
    eq([f.files.has(bak), kept], what === "another note's backup" ? [true, 0] : [false, 1], `${what}: ${what === "another note's backup" ? "left alone" : "joins the old copies, and goes"}`);
  }
  // a conflict copy another device replaced meanwhile: its backup isn't left behind
  const f = fakeApp(), p = "Sec/abc123 (conflicted copy).stashsec"; f.mkdirs("Sec");
  const prev = await encodeSecureNote(note("abc123", "x"), K1), theirs = await encodeSecureNote(note("abc123", "theirs"), K2);
  f.files.set(p, prev.slice());
  const a = f.app.vault.adapter as any, wb = a.writeBinary;
  a.writeBinary = async (q: string, d: ArrayBuffer) => { await wb.call(a, q, d); if (q === rekeyBackupPath(p)) f.files.set(p, theirs.slice()); };
  assert(/another version/.test(await errOf(() => new SecureRekeyIO(f.app as any).replace(p, theirs, prev))), "setup: replaced meanwhile");
  assert(!f.files.has(rekeyBackupPath(p)), "the old-key backup of a conflict copy goes");
}

// 0.675.1 (blind review): re-sealing from the backup, and other bytes of the damaged version land: the backup stays
{
  const f = fakeApp(); f.mkdirs("Sec");
  const good = await encodeSecureNote(note("abc123", "x"), K1), rot = good.slice(), rot2 = good.slice(); rot[rot.length - 5] ^= 0xff; rot2[rot2.length - 6] ^= 0xff;
  const next = await encodeSecureNote(note("abc123", "x"), K2), bak = rekeyBackupPath(N);
  f.files.set(N, rot.slice()); f.files.set(bak, good.slice());
  const a = f.app.vault.adapter as any, wb = a.writeBinary; let landed = false;
  a.writeBinary = async (q: string, d: ArrayBuffer) => { await wb.call(a, q, d); if (q === N && !landed) { landed = true; f.files.set(N, rot2.slice()); } };
  const r = await errOf(() => new SecureRekeyIO(f.app as any).replace(N, next, rot, { fromBackup: true }));
  assert(landed && /another version/.test(r), `setup: they land (${r})`);
  assert(same(f.files.get(N), rot2) && same(f.files.get(bak), good), "they stay, and so does the good backup");
}

// ---- histories of notes that share an id ----
const later = (): number => Date.now() + 60_000;
const md = (id: string): string => `---\nid: ${id}\nparent: __root__\n---\nnow`;
const A = "Team/.stashpad/history/aaaaaa.jsonl", DEK = new Uint8Array(32).fill(4);
const world = () => {
  const w = fakeApp(), app = w.app as any;
  app.metadataCache.getFileCache = (f: any) => (w.files.has(f.path) ? { frontmatter: f.path.endsWith(".md") ? w.fm(f.path) : undefined } : null);
  const h = new NoteHistoryStore(app, () => 40), s = new HistorySweep(app, () => h, () => ["Team", "Else"]);
  const lock = (dir: string) => lockSubtree(app, dir, "aaaaaa" as any, DEK, null, false, undefined, [], { history: h });
  return { w, app, h, s, lock };
};
{ // locked, unlocked, a copy locked elsewhere, then deleted
  const x = world(); x.w.mkdirs("Else"); x.w.putText("Team/a-aaaaaa.md", md("aaaaaa")); await x.h.capture("Team", "aaaaaa", "old", null);
  const r = await x.lock("Team");
  for (const p of [r.blobPath, r.blobPath.replace("stashenc", "stashmeta")]) x.w.files.delete(p);
  x.w.putText("Team/a-aaaaaa.md", md("aaaaaa")); await x.h.putBack("Team", "aaaaaa", '{"t":1,"a":"","n":"","b":"old"}\n');
  x.w.putText("Else/a-aaaaaa.md", md("aaaaaa")); const r2 = await x.lock("Else");
  x.s.lockedCame(r2.blobPath.replace("stashenc", "stashmeta"));
  x.w.files.delete("Team/a-aaaaaa.md"); x.s.noteGone("Team/a-aaaaaa.md", "aaaaaa"); await x.s.run(later()); x.s.stop();
  assert(x.w.files.has(A), "a note unlocked again keeps its versions when only a copy is locked");
}
{ // two in one folder, one moves away by sync and is locked there
  const x = world(); x.w.mkdirs("Else"); x.w.putText("Team/a-aaaaaa.md", md("aaaaaa")); x.w.putText("Team/b-aaaaaa.md", md("aaaaaa")); await x.h.capture("Team", "aaaaaa", "old", null);
  x.w.files.delete("Team/b-aaaaaa.md"); x.s.noteGone("Team/b-aaaaaa.md", "aaaaaa"); x.w.putText("Else/b-aaaaaa.md", md("aaaaaa"));
  x.w.files.delete("Team/a-aaaaaa.md"); x.w.putText("Team/renamed.md", md("aaaaaa"));
  await x.lock("Else"); x.s.stop();
  assert(x.w.files.has(A), "the note that stayed keeps its versions");
}
for (const old of [true, false]) { // a locked copy there before this start
  const x = world(); x.w.mkdirs("Else"); x.w.putText("Else/a-aaaaaa.md", md("aaaaaa"));
  const r = await lockSubtree(x.app, "Else", "aaaaaa" as any, DEK, null, false, undefined, [], {});
  const get = x.app.vault.getAbstractFileByPath;
  x.app.vault.getAbstractFileByPath = (p: string) => { const f = get(p); if (p === r.blobPath && f instanceof TFile) f.stat.ctime = old ? Date.now() - 3 * 86_400_000 : Date.now(); return f; };
  x.w.putText("Team/a-aaaaaa.md", md("aaaaaa")); await x.h.capture("Team", "aaaaaa", "old", null);
  x.w.files.delete("Team/a-aaaaaa.md"); x.s.noteGone("Team/a-aaaaaa.md", "aaaaaa"); await x.s.run(later()); x.s.stop();
  eq(x.w.files.has(A), old, old ? "locked days ago: a copy, so this note's versions stay" : "locked just before this start: the same note, so they go");
}

// ---- a locked file's note list that can't be corrected for a while ----
for (const how of ["busy for a while", "busy for good", "unlocked meanwhile", "renamed meanwhile", "locked again meanwhile"]) {
  const x = world(); x.w.putText("Team/a-aaaaaa.md", md("aaaaaa")); await x.h.capture("Team", "aaaaaa", "old", null);
  const ad = x.app.vault.adapter, rd = ad.read, real = G.window, waits: number[] = []; let busy = 0, n = 0, created = 0;
  const limit = how !== "busy for good" && how !== "unlocked meanwhile" ? 5 : 99;
  let at = "";
  const rename = (): void => {   // as Obsidian: the same file object, under its new path
    const blob = [...x.w.files.keys()].find((p) => p.endsWith(".stashenc"))!, to = blob.replace(/[^/]+$/, "moved.stashenc"); x.app.vault.getAbstractFileByPath(blob);
    for (const e of ["stashenc", "stashmeta"]) { const a = blob.replace("stashenc", e), b = to.replace("stashenc", e); x.w.files.set(b, x.w.files.get(a)!); x.w.files.delete(a); }
    held.path = to; at = to;
  };
  const held = new TFile(); const get = x.app.vault.getAbstractFileByPath;
  if (how === "renamed meanwhile") x.app.vault.getAbstractFileByPath = (p: string) => { if (p.endsWith(".stashenc") && x.w.files.has(p)) { held.path = p; return held; } return get(p); };
  G.window = { ...real, setTimeout: (fn: () => void, ms: number) => { waits.push(ms); if (how === "renamed meanwhile" && ms === 15_000) rename(); if (how === "locked again meanwhile" && ms === 15_000) for (const p of [...x.w.files.keys()]) if (p.endsWith(".stashenc")) x.w.putBytes(p, x.w.files.get(p)!); if (how === "unlocked meanwhile" && ms === 15_000) for (const p of [...x.w.files.keys()]) if (/stash(enc|meta)$/.test(p)) x.w.files.delete(p); return setTimeout(fn, 0); }, clearTimeout };
  ad.read = async (q: string) => { if (q === A && !n++) throw new Error("EBUSY"); if (q.endsWith(".stashmeta") && busy++ < limit) throw new Error("EBUSY"); return rd.call(ad, q); };
  const wr = ad.write; ad.write = async (q: string, t: string) => { if (q.endsWith(".stashmeta")) created++; return wr.call(ad, q, t); };
  const r = await x.lock("Team"); created = 0;
  for (let i = 0; i < 60; i++) await new Promise((d) => setTimeout(d, 0));
  ad.read = rd; G.window = real;
  const meta = x.w.text((at || r.blobPath).replace("stashenc", "stashmeta"));
  if (how === "unlocked meanwhile") eq([meta ?? null, created], [null, 0], `${how}: the list isn't made again`);
  else eq([JSON.parse(meta!).ids.length, waits.slice(0, 4)], [how === "busy for good" || how === "locked again meanwhile" ? 1 : 0, [200, 800, 3200, 15_000]], `${how}: ${how === "locked again meanwhile" ? "the new lock's own list is left alone" : how !== "busy for good" ? "corrected later" : "still tried later"}`);
}
