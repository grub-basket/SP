// 0.648.18 (confirming round 3 of pair (h)): a folder renamed onto the name of
// a folder deleted earlier. EncryptionService.renameFolderPath lets the renamed
// folder's entries replace what the deleted folder left under that name (the
// index keeps a deleted folder's key until its next walk), and keyFileLineOnDisk
// reads the key file at a path from the disk, which the settings remap uses to
// settle two folderEncPrefs entries meeting there.
import { fakeApp } from "./fake-app";
import { EncryptionService } from "../../src/encryption-service";
import { markerKeyIdOf } from "../../src/secure-home-mark";
import { EncPrefsMoves } from "../../src/enc-prefs-moves";
import { movedMarkerPath } from "../../src/folder-remap";

(globalThis as any).window ??= { setTimeout, clearTimeout };
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const key = (id: string, folder: string, replaces?: string[]) => ({ v: 1, keyId: id, folderPath: folder, slots: [{ id: "s1", label: "Folder password", wrapped: "AAAA" }], createdAt: "2026-12-01T00:00:00Z", ...(replaces ? { replaces } : {}) });
const putKey = (f: ReturnType<typeof fakeApp>, folder: string, id: string, replaces?: string[]) => {
  f.putText(`${folder}/.stashkey`, JSON.stringify(key(id, folder, replaces)));
  f.putText(`${folder}/_stashpad-key.stashkey`, JSON.stringify(key(id, folder, replaces)));
};
const deleteFolder = (f: ReturnType<typeof fakeApp>, folder: string) => {
  for (const p of [...f.files.keys()]) if (p === folder || p.startsWith(`${folder}/`)) f.files.delete(p);
  for (const d of [...f.dirs]) if (d === folder || d.startsWith(`${folder}/`)) f.dirs.delete(d);
};
/** remapFolderPathInSettings' folderEncPrefs step, as main.ts runs it. */
async function remapPrefs(enc: EncryptionService, prefs: Record<string, any>, from: string, to: string): Promise<Record<string, any>> {
  const moves = new EncPrefsMoves<any>();
  let out = moves.remap(prefs, (p) => movedMarkerPath(p, from, to, () => false) ?? p);
  await moves.settle(async (p) => (await enc.keyFileLineOnDisk(p)) ?? null, () => out, (n) => { out = n; });
  return out;
}
const idx = (enc: EncryptionService, folder: string): string | null => ((enc as any).folderKeyFiles.get(folder)?.keyId ?? null);

// ---- The reviewer's case: secure "Diary" (K0) deleted, then secure "Journal"
// (K1, sealed notes) renamed to "Diary" before the index's next walk.
{
  const f = fakeApp();
  putKey(f, "Diary", "k0diary0");
  putKey(f, "Journal", "k1journl");
  f.putBytes("Journal/0001.stashsec", new Uint8Array([1, 2, 3]));
  let prefs: Record<string, any> = { Diary: { secure: { keyId: "k0diary0" } }, Journal: { secure: { keyId: "k1journl" } } };
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, (folder, keyId) => markerKeyIdOf(folder, prefs as any, {}) === keyId);
  await enc.whenKeysReady();
  eq(idx(enc, "Journal"), "k1journl", "before: Journal's key is indexed");
  eq(idx(enc, "Diary"), "k0diary0", "before: Diary's key is indexed");
  deleteFolder(f, "Diary");
  eq(idx(enc, "Diary"), "k0diary0", "a deleted folder's key stays in the index until the next walk (what the rename met)");
  await f.app.vault.adapter.rename("Journal", "Diary");
  enc.renameFolderPath("Journal", "Diary");
  eq(idx(enc, "Diary"), "k1journl", "the renamed folder's key replaces the deleted folder's under the new name");
  eq(idx(enc, "Journal"), null, "nothing left under the old name");
  eq(await enc.keyFileLineOnDisk("Diary"), ["k1journl"], "the disk read finds the renamed folder's key");
  prefs = await remapPrefs(enc, prefs, "Journal", "Diary");
  eq(prefs.Diary?.secure?.keyId, "k1journl", "the renamed folder keeps its own secure marker (old entry first)");
  eq(Object.keys(prefs), ["Diary"], "one entry");
  assert(enc.isSecureFolderKey("Diary"), "the renamed folder is a secure folder with its key right away");
  await enc.refreshStashKeyIndex();
  eq(idx(enc, "Diary"), "k1journl", "after the next walk: still its own key");
  assert(enc.isSecureFolderKey("Diary"), "after the next walk: still a secure folder");
}

// ---- The settle reads the DISK even when the index is stale (a folder moved
// by sync: followMovedFolder doesn't re-key the index), in both entry orders.
for (const order of ["old-first", "own-first"] as const) {
  const f = fakeApp();
  putKey(f, "Diary", "k0diary0");
  putKey(f, "Journal", "k1journl");
  const own = { secure: { keyId: "k1journl" } }, old = { secure: { keyId: "k0diary0" } };
  let prefs: Record<string, any> = order === "old-first" ? { Diary: old, Journal: own } : { Journal: own, Diary: old };
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, (folder, keyId) => markerKeyIdOf(folder, prefs as any, {}) === keyId);
  await enc.whenKeysReady();
  deleteFolder(f, "Diary");
  await f.app.vault.adapter.rename("Journal", "Diary");
  // No renameFolderPath: the index still says Diary = K0.
  eq(idx(enc, "Diary"), "k0diary0", `${order}: the index is stale at the new path`);
  prefs = await remapPrefs(enc, prefs, "Journal", "Diary");
  eq(prefs.Diary?.secure?.keyId, "k1journl", `${order}: settled by the key on disk, not the stale index`);
}

// ---- Variant: the deleted folder was an ordinary password folder whose plain
// entry is left; the renamed secure folder's marker isn't dropped.
{
  const f = fakeApp();
  putKey(f, "Diary", "k0diary0");
  putKey(f, "Journal", "k1journl");
  let prefs: Record<string, any> = { Diary: { encryptArchived: true }, Journal: { secure: { keyId: "k1journl" } } };
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, (folder, keyId) => markerKeyIdOf(folder, prefs as any, {}) === keyId);
  await enc.whenKeysReady();
  deleteFolder(f, "Diary");
  await f.app.vault.adapter.rename("Journal", "Diary");
  enc.renameFolderPath("Journal", "Diary");
  prefs = await remapPrefs(enc, prefs, "Journal", "Diary");
  eq(prefs.Diary, { secure: { keyId: "k1journl" } }, "variant: the secure marker is kept over the old plain entry");
}

// ---- keyFileLineOnDisk: lineage newest first; null with no key or an unreadable one.
{
  const f = fakeApp();
  putKey(f, "R", "knew0000", ["kold0000", "kmid0000"]);
  f.mkdirs("Plain");
  f.putText("Bad/.stashkey", "not json");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  eq(await enc.keyFileLineOnDisk("R"), ["knew0000", "kmid0000", "kold0000"], "a replacing key: its id, then the ids it replaced, newest first");
  eq(await enc.keyFileLineOnDisk("Plain"), null, "no key file: null");
  eq(await enc.keyFileLineOnDisk("Bad"), null, "an unreadable key file: null");
  eq(await enc.keyFileLineOnDisk("Missing"), null, "no folder: null");
}

// ---- renameFolderPath: session maps, subfolders. The unlocked sessions and
// the probe cache under the new name are always a deleted folder's (never
// filled from the disk) and are replaced; the index is, when it holds keys of
// the renamed folder.
{
  const f = fakeApp();
  putKey(f, "A", "kaaaaaaa");
  putKey(f, "B", "kbbbbbbb");
  putKey(f, "B/sub", "kbsubbbb");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  const sessions = (enc as any).folderSessionKeys as Map<string, unknown>;
  const ids = (enc as any).folderSessionKeyIds as Map<string, string>;
  const probes = (enc as any).negativeProbes as Map<string, unknown>;
  // B was unlocked before it was deleted; A is locked (no session).
  const staleKey = new Uint8Array([9]);
  sessions.set("B", staleKey); ids.set("B", "kbbbbbbb");
  probes.set("A/x", true); probes.set("B/y", true);
  deleteFolder(f, "B");
  await f.app.vault.adapter.rename("A", "B");
  enc.renameFolderPath("A", "B");
  eq(idx(enc, "B"), "kaaaaaaa", "index: the renamed folder's key at the new name");
  eq(idx(enc, "B/sub"), null, "index: a deleted subfolder's key under the new name is gone too");
  eq(idx(enc, "A"), null, "index: nothing at the old name");
  eq(sessions.has("B"), false, "sessions: the deleted folder's unlocked key under the new name is gone (the renamed folder was locked)");
  assert(!enc.isFolderUnlocked("B"), "the renamed folder isn't unlocked with the deleted folder's key");
  eq(staleKey, new Uint8Array([0]), "sessions: and its bytes zeroed");
  eq(ids.has("B"), false, "session ids: gone with it");
  assert(!enc.isSecureFolderKey("B"), "no marker here: not secure (sanity)");
  eq([...probes.keys()].sort(), ["B/x"], "probe cache: the renamed folder's entry moved, the deleted folder's under the new name gone");

  // A renamed folder that was unlocked: its session replaces the deleted one's.
  const g = fakeApp();
  putKey(g, "C", "kccccccc");
  putKey(g, "D", "kddddddd");
  const e2 = new EncryptionService(g.app, () => ({}) as any, async () => undefined, () => false);
  await e2.whenKeysReady();
  const s2 = (e2 as any).folderSessionKeys as Map<string, unknown>;
  const i2 = (e2 as any).folderSessionKeyIds as Map<string, string>;
  s2.set("C", new Uint8Array([1])); i2.set("C", "kccccccc");
  s2.set("D", new Uint8Array([2])); i2.set("D", "kddddddd");
  deleteFolder(g, "D");
  await g.app.vault.adapter.rename("C", "D");
  e2.renameFolderPath("C", "D");
  eq(s2.get("D"), new Uint8Array([1]), "sessions: the renamed folder's unlocked key replaces the deleted folder's");
  eq(i2.get("D"), "kccccccc", "session ids: the renamed folder's");
  eq(s2.has("C") || i2.has("C"), false, "sessions: nothing at the old name");
  assert(e2.isFolderUnlocked("D"), "the renamed folder stays unlocked with its own key");
  eq(e2.getFolderKey("D"), new Uint8Array([1]), "and that key is its own");

  // Rings (a Replace key's older keys): the deleted folder's under the new name
  // are zeroed and dropped; the renamed folder's move; shared bytes aren't zeroed.
  const r = fakeApp();
  putKey(r, "P", "kppppppp");
  putKey(r, "Q", "kqqqqqqq");
  const e5 = new EncryptionService(r.app, () => ({}) as any, async () => undefined, () => false);
  await e5.whenKeysReady();
  const rings = (e5 as any).folderSessionRings as Map<string, { keyId: string; dek: Uint8Array }[]>;
  const s5 = (e5 as any).folderSessionKeys as Map<string, Uint8Array>;
  const shared = new Uint8Array([7]), pOld = new Uint8Array([5]), qOld = new Uint8Array([6]);
  rings.set("P", [{ keyId: "kpold000", dek: pOld }, { keyId: "kshared0", dek: shared }]);
  rings.set("Q", [{ keyId: "kqold000", dek: qOld }, { keyId: "kshared0", dek: shared }]);
  s5.set("P", new Uint8Array([3]));
  deleteFolder(r, "Q");
  await r.app.vault.adapter.rename("P", "Q");
  e5.renameFolderPath("P", "Q");
  eq(rings.get("Q")?.map((x) => x.keyId), ["kpold000", "kshared0"], "rings: the renamed folder's ring at the new name");
  eq(rings.has("P"), false, "rings: nothing at the old name");
  eq(qOld, new Uint8Array([0]), "rings: the deleted folder's older key zeroed");
  eq(pOld, new Uint8Array([5]), "rings: the renamed folder's older key intact");
  eq(shared, new Uint8Array([7]), "rings: bytes both held aren't zeroed");
  eq(s5.get("Q"), new Uint8Array([3]), "sessions: the renamed folder's key moved intact");

  // The index re-read from the disk after the rename (before the rename event
  // reached here): it holds nothing under the old name and the right key under
  // the new one, which is left alone.
  const w = fakeApp();
  putKey(w, "S", "ksssssss");
  const e6 = new EncryptionService(w.app, () => ({}) as any, async () => undefined, () => false);
  await e6.whenKeysReady();
  await w.app.vault.adapter.rename("S", "T");
  await e6.refreshStashKeyIndex();
  eq(idx(e6, "T"), "ksssssss", "walked after the rename: the key at the new name");
  e6.renameFolderPath("S", "T");
  eq(idx(e6, "T"), "ksssssss", "the rename event after that walk leaves the index's key at the new name");

  // Control: an ordinary rename onto a free name moves everything, as before.
  const h = fakeApp();
  putKey(h, "E", "keeeeeee");
  const e3 = new EncryptionService(h.app, () => ({}) as any, async () => undefined, () => false);
  await e3.whenKeysReady();
  await h.app.vault.adapter.rename("E", "F");
  e3.renameFolderPath("E", "F");
  eq(idx(e3, "F"), "keeeeeee", "control: a rename onto a free name moves the key");
  eq(idx(e3, "E"), null, "control: nothing at the old name");
  // Control: a name that only shares a prefix is untouched.
  const k = fakeApp();
  putKey(k, "G", "kggggggg");
  putKey(k, "Hx", "khxxxxxx");
  const e4 = new EncryptionService(k.app, () => ({}) as any, async () => undefined, () => false);
  await e4.whenKeysReady();
  await k.app.vault.adapter.rename("G", "H");
  e4.renameFolderPath("G", "H");
  eq(idx(e4, "Hx"), "khxxxxxx", "control: a folder whose name only starts with the new name keeps its key");
  eq(idx(e4, "H"), "kggggggg", "control: the renamed folder's key at its new name");
}

// ---- 0.648.19 (confirming round 4 of pair (h)): Obsidian fires the rename
// event for the folder and then for every folder inside it. The inner calls
// find nothing to move and must change nothing.
{
  const f = fakeApp();
  f.mkdirs("Personal");
  putKey(f, "Personal/Journal", "kjournal");
  putKey(f, "Personal/Work", "kwork000");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  const sessions = (enc as any).folderSessionKeys as Map<string, Uint8Array>;
  const ids = (enc as any).folderSessionKeyIds as Map<string, string>;
  const rings = (enc as any).folderSessionRings as Map<string, { keyId: string; dek: Uint8Array }[]>;
  const jKey = new Uint8Array([4, 4, 4]), jOld = new Uint8Array([8]);
  sessions.set("Personal/Journal", jKey); ids.set("Personal/Journal", "kjournal");
  rings.set("Personal/Journal", [{ keyId: "kjold000", dek: jOld }]);
  await f.app.vault.adapter.rename("Personal", "Private");
  enc.renameFolderPath("Personal", "Private");
  enc.renameFolderPath("Personal/Journal", "Private/Journal");
  enc.renameFolderPath("Personal/Work", "Private/Work");
  await enc.renameCheck;
  eq(idx(enc, "Private/Journal"), "kjournal", "inner events: the inner folder's key stays at its new name");
  eq(idx(enc, "Private/Work"), "kwork000", "inner events: a locked inner folder's key too");
  assert(enc.isFolderUnlocked("Private/Journal"), "inner events: the unlocked inner folder stays unlocked");
  eq(jKey, new Uint8Array([4, 4, 4]), "inner events: its key bytes aren't zeroed");
  eq(enc.getFolderKey("Private/Journal"), new Uint8Array([4, 4, 4]), "inner events: and it's still its key");
  eq(jOld, new Uint8Array([8]), "inner events: its ring's older key isn't zeroed");
  eq(rings.get("Private/Journal")?.length, 1, "inner events: its ring stays");
  eq([...sessions.keys()], ["Private/Journal"], "inner events: no session left at the old name");
}

// ---- 0.648.19: a folder with no key renamed onto the name of a password
// folder deleted moments earlier (its key still indexed, and unlocked).
{
  const f = fakeApp();
  putKey(f, "Private", "k0privat");
  f.mkdirs("Notes");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  const sessions = (enc as any).folderSessionKeys as Map<string, Uint8Array>;
  const ids = (enc as any).folderSessionKeyIds as Map<string, string>;
  const stale = new Uint8Array([6, 6]);
  sessions.set("Private", stale); ids.set("Private", "k0privat");
  deleteFolder(f, "Private");
  await f.app.vault.adapter.rename("Notes", "Private");
  enc.renameFolderPath("Notes", "Private");
  await enc.renameCheck;
  eq(idx(enc, "Private"), null, "plain onto deleted: the deleted folder's key is dropped from the index");
  assert(!enc.isFolderUnlocked("Private"), "plain onto deleted: not unlocked with the deleted folder's key");
  eq(enc.getFolderKey("Private"), null, "plain onto deleted: no key to seal with");
  eq(stale, new Uint8Array([0, 0]), "plain onto deleted: the deleted folder's key bytes zeroed");
  eq(sessions.has("Private") || ids.has("Private"), false, "plain onto deleted: its session gone");
}
// Secure variant: the renamed plain folder isn't taken as the deleted secure one.
{
  const f = fakeApp();
  putKey(f, "Diary", "k0diary0");
  f.mkdirs("Notes");
  let prefs: Record<string, any> = { Diary: { secure: { keyId: "k0diary0" } } };
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, (folder, keyId) => markerKeyIdOf(folder, prefs as any, {}) === keyId);
  await enc.whenKeysReady();
  assert(enc.isSecureFolderKey("Diary"), "before: Diary is secure");
  deleteFolder(f, "Diary");
  await f.app.vault.adapter.rename("Notes", "Diary");
  enc.renameFolderPath("Notes", "Diary");
  await enc.renameCheck;
  assert(!enc.isSecureFolderKey("Diary"), "secure variant: the renamed plain folder isn't judged by the deleted folder's key");
  void prefs;
}
// The index hadn't the renamed folder's key (not indexed yet) and held the
// deleted folder's: the disk shows another key, so the stale one goes.
{
  const f = fakeApp();
  putKey(f, "X", "k0xxxxxx");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  deleteFolder(f, "X");
  putKey(f, "Y", "k1yyyyyy");                 // made after the walk: not indexed
  await f.app.vault.adapter.rename("Y", "X");
  enc.renameFolderPath("Y", "X");
  await enc.renameCheck;
  eq(idx(enc, "X"), null, "unindexed renamed folder: the deleted folder's key isn't left as its key (the walk indexes its own)");
  await enc.refreshStashKeyIndex();
  eq(idx(enc, "X"), "k1yyyyyy", "unindexed renamed folder: the next walk finds its own key");
}
// A key file at the new name that doesn't read: nothing is known, left to the walk.
{
  const f = fakeApp();
  putKey(f, "U", "k0uuuuuu");
  f.mkdirs("V");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  deleteFolder(f, "U");
  f.putText("V/.stashkey", "not a key");
  await f.app.vault.adapter.rename("V", "U");
  enc.renameFolderPath("V", "U");
  await enc.renameCheck;
  eq(idx(enc, "U"), "k0uuuuuu", "unreadable key file at the new name: the index entry is left for the walk");
}
// Control: the index re-read after the rename (its key at the new name) is kept by the check.
{
  const f = fakeApp();
  putKey(f, "M", "kmmmmmmm");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  const sessions = (enc as any).folderSessionKeys as Map<string, Uint8Array>;
  const ids = (enc as any).folderSessionKeyIds as Map<string, string>;
  sessions.set("M", new Uint8Array([2])); ids.set("M", "kmmmmmmm");
  await f.app.vault.adapter.rename("M", "N");
  await enc.refreshStashKeyIndex();          // a walk ran between (synthetic order)
  enc.renameFolderPath("M", "N");
  await enc.renameCheck;
  eq(idx(enc, "N"), "kmmmmmmm", "control: the key the disk backs is kept");
  assert(enc.isFolderUnlocked("N"), "control: the renamed folder's session moves and is kept");
}

// ---- 0.648.20 (confirming round 5 of pair (h)): the inner events change
// nothing, even when the disk fails then (a network share, sync rewriting the
// key file): no disk read happens for them.
{
  const f = fakeApp();
  f.mkdirs("A");
  putKey(f, "A/S", "kssssss0");
  putKey(f, "A/S/T", "ktttttt0");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  const sessions = (enc as any).folderSessionKeys as Map<string, Uint8Array>;
  const ids = (enc as any).folderSessionKeyIds as Map<string, string>;
  const sKey = new Uint8Array([4, 4, 4]), tKey = new Uint8Array([5, 5]);
  sessions.set("A/S", sKey); ids.set("A/S", "kssssss0");
  sessions.set("A/S/T", tKey); ids.set("A/S/T", "ktttttt0");
  await f.app.vault.adapter.rename("A", "B");
  // Obsidian's tree moves one path per event: until its own event, an inner
  // folder is still listed under its old path (the fake moves all at once).
  const vault = f.app.vault as any;
  const getNode = vault.getAbstractFileByPath;
  const oldPaths = new Set(["A/S", "A/S/T"]);
  vault.getAbstractFileByPath = (p: string) => (oldPaths.has(p) ? getNode("B" + p.slice(1)) : getNode(p));
  enc.renameFolderPath("A", "B");
  const ad = f.app.vault.adapter as any;
  const saved = { exists: ad.exists, read: ad.read, list: ad.list, stat: ad.stat };
  let reads = 0;
  const fail = async () => { reads++; throw new Error("EIO (injected)"); };
  ad.exists = fail; ad.read = fail; ad.list = fail; ad.stat = fail;
  try {
    // Deeper first: the inner events don't come in a fixed depth order, so
    // "A/S" is still in the tree when "A/S/T"'s event fires.
    oldPaths.delete("A/S/T");
    enc.renameFolderPath("A/S/T", "B/S/T");
    oldPaths.delete("A/S");
    enc.renameFolderPath("A/S", "B/S");
    await enc.renameCheck;
  } finally { Object.assign(ad, saved); vault.getAbstractFileByPath = getNode; }
  eq(reads, 0, "inner events while the disk fails: nothing is read");
  assert(enc.isFolderUnlocked("B/S") && enc.isFolderUnlocked("B/S/T"), "inner events while the disk fails: both inner folders stay unlocked");
  eq([sKey, tKey], [new Uint8Array([4, 4, 4]), new Uint8Array([5, 5])], "inner events while the disk fails: no key bytes zeroed");
  eq([idx(enc, "B/S"), idx(enc, "B/S/T")], ["kssssss0", "ktttttt0"], "inner events while the disk fails: both keys stay indexed");
}
// A real rename deeper in the vault (every folder above in place) is not
// taken for an inner event.
{
  const f = fakeApp();
  f.mkdirs("X/Y");
  putKey(f, "X/Y/A", "kxya0000");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  await f.app.vault.adapter.rename("X/Y/A", "X/Y/B");
  enc.renameFolderPath("X/Y/A", "X/Y/B");
  eq([idx(enc, "X/Y/B"), idx(enc, "X/Y/A")], ["kxya0000", null], "nested real rename: the key follows");
  // A move to another parent, the old parent still there.
  f.mkdirs("Z");
  await f.app.vault.adapter.rename("X/Y/B", "Z/B");
  enc.renameFolderPath("X/Y/B", "Z/B");
  eq([idx(enc, "Z/B"), idx(enc, "X/Y/B")], ["kxya0000", null], "move across folders: the key follows");
}

// ---- 0.648.20: the "no key here" cache under the new name is cleared even
// when the renamed folder has no entry in it (a regression in 0.648.19).
{
  const f = fakeApp();
  f.mkdirs("Y");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  const probes = (enc as any).negativeProbes as Map<string, unknown>;
  probes.set("Y", Date.now());
  deleteFolder(f, "Y");
  putKey(f, "X", "kxxxxxx1");               // keyed folder, made after the walk
  await f.app.vault.adapter.rename("X", "Y");
  enc.renameFolderPath("X", "Y");
  eq(probes.has("Y"), false, "probe cache: the deleted folder's 'no key' entry under the new name is gone");
}

// ---- 0.648.20: the disk check acts on a clear answer only.
// A listing that fails tells nothing: the deleted folder's entry is left for
// the walk (its unlocked session is gone at once all the same).
{
  const f = fakeApp();
  putKey(f, "P", "k0pppppp");
  f.mkdirs("Q");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  const sessions = (enc as any).folderSessionKeys as Map<string, Uint8Array>;
  const ids = (enc as any).folderSessionKeyIds as Map<string, string>;
  const stale = new Uint8Array([3]);
  sessions.set("P", stale); ids.set("P", "k0pppppp");
  deleteFolder(f, "P");
  await f.app.vault.adapter.rename("Q", "P");
  const ad = f.app.vault.adapter as any;
  const saved = { read: ad.read, list: ad.list, exists: ad.exists };
  ad.read = async () => { throw new Error("EIO (injected)"); };
  ad.list = async () => { throw new Error("EIO (injected)"); };
  ad.exists = async () => false;            // Obsidian's exists on an error
  try {
    enc.renameFolderPath("Q", "P");
    eq(sessions.has("P"), false, "failing disk: the deleted folder's unlocked session is gone at once");
    eq(stale, new Uint8Array([0]), "failing disk: and its bytes zeroed");
    await enc.renameCheck;
  } finally { Object.assign(ad, saved); }
  eq(idx(enc, "P"), "k0pppppp", "failing disk: a listing that fails tells nothing, the entry is left for the walk");
  assert(!enc.isFolderUnlocked("P"), "failing disk: not unlocked with the deleted folder's key");
}
// A deleted subfolder's entry under the new name, where no folder is now: the
// vault's tree says so (a listing there would fail, as Obsidian's does).
{
  const f = fakeApp();
  putKey(f, "B", "k0bbbbbb");
  putKey(f, "B/sub", "k0bsub00");
  f.mkdirs("A");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  deleteFolder(f, "B");
  await f.app.vault.adapter.rename("A", "B");
  const ad = f.app.vault.adapter as any;
  const savedList = ad.list;
  ad.list = async (p: string) => { if (!(await ad.exists(p))) throw new Error(`ENOENT ${p}`); return savedList(p); };
  try {
    enc.renameFolderPath("A", "B");
    await enc.renameCheck;
  } finally { ad.list = savedList; }
  eq(idx(enc, "B"), null, "keyless folder onto a deleted one: the deleted folder's key is dropped");
  eq(idx(enc, "B/sub"), null, "keyless folder onto a deleted one: the deleted subfolder's key, with no folder there, is dropped too");
}

// ---- 0.669.2: sync makes the old outer folder again between Obsidian's outer and inner rename events ----
{
  const f = fakeApp();
  putKey(f, "A/S", "kinner00");
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  (enc as any).folderSessionKeys.set("A/S", new Uint8Array(32).fill(7));
  (enc as any).folderSessionKeyIds.set("A/S", "kinner00");
  await f.app.vault.adapter.rename("A", "B");
  (f.app as any).vault.getAbstractFileByPath = (p: string) => ({ path: p, children: [] });   // "A" is listed again
  enc.renameFolderPath("A", "B");
  enc.renameFolderPath("A/S", "B/S");                    // the inner event
  eq([idx(enc, "B/S"), (enc as any).folderSessionKeys.get("B/S")?.[0]], ["kinner00", 7], "the inner folder keeps its key, unlocked");
  enc.renameFolderPath("B/S", "B/T");
  eq([idx(enc, "B/T"), (enc as any).folderSessionKeys.get("B/T")?.[0]], ["kinner00", 7], "a real rename right after still moves it");
}

// ---- 0.693.3 (T3198): the names of the passwords saved on this device. The
// list in the settings syncs; another device's replaced it, and a saved
// password was no longer tried.
{
  const f = fakeApp(), local = new Map<string, unknown>();
  Object.assign(f.app, { loadLocalStorage: (k: string) => local.get(k) ?? null, saveLocalStorage: (k: string, v: unknown) => { local.set(k, v); } });
  let cfg: { knownKeychainIds?: string[] } = { knownKeychainIds: ["before-update"] };
  const open = () => new EncryptionService(f.app, () => cfg as any, async (c) => { cfg = c; }, () => false);
  const tried = (e: EncryptionService): string[] => [...(e as any).keychainCandidateIds()].sort();
  const enc = open();
  await enc.init();
  await (enc as any).recordKeychainIds(["saved-here"]);
  eq([...(cfg.knownKeychainIds ?? [])].sort(), ["before-update", "saved-here"], "still in the settings too");
  cfg = { knownKeychainIds: ["other-device"] };
  eq(tried(enc), ["before-update", "other-device", "saved-here"], "another device's list: ours are still tried, theirs too");
  eq(tried(open()), ["before-update", "other-device", "saved-here"], "also after a restart");
}
