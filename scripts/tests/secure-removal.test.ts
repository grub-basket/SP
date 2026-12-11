// Run via `node scripts/tests/run.mjs`.
// Continuous review, phase 1 round 2, pair (d): "Remove all encryption" must
// never erase a key that still opens secure notes. Its guard used to read the
// synced settings by exact path only, so a folder known to be secure from this
// device's remembered Home mark (settings that don't sync), or from a marker
// spelled in another letter case, passed, and clear() deleted the key file
// AND its synced copy. secureKeyFoldersForRemoval asks the keys themselves,
// and counts any secure note on disk whose folder has a key here.

import { fakeApp } from "./fake-app";
import { EncryptionService } from "../../src/encryption-service";
import { markerKeyIdOf } from "../../src/secure-home-mark";
import { secureKeyFoldersForRemoval } from "../../src/secure-folder-rules";
import { freshPartsWords, type RemovalLeftovers } from "../../src/locked-leftover-rules";
(globalThis as any).window ??= { setTimeout, clearTimeout };
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const sk = { v: 1, keyId: "k1secret", folderPath: "Secret", slots: [{ id: "s1", label: "Folder password", wrapped: "AAAA" }], createdAt: "2026-12-01T00:00:00Z" };

async function setup(prefs: Record<string, any>, marks: Record<string, string>, opts: { note?: boolean } = {}) {
  const f = fakeApp();
  f.mkdirs("Secret/Sub");
  f.mkdirs("Plain");
  f.putText("Secret/.stashkey", JSON.stringify(sk));
  f.putText("Secret/_stashpad-key.stashkey", JSON.stringify(sk));
  f.putText("Plain/.stashkey", JSON.stringify({ ...sk, keyId: "k2plain", folderPath: "Plain" }));
  if (opts.note !== false) f.putBytes("Secret/Sub/0001.stashsec", new Uint8Array([1, 2, 3]));
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined,
    (folder, keyId) => markerKeyIdOf(folder, prefs as any, marks) === keyId);
  await enc.whenKeysReady();
  return { f, enc, paths: [...f.files.keys()] };
}

{
  // This device's remembered Home mark only (no synced marker).
  const { enc, paths } = await setup({}, { Secret: sk.keyId });
  eq(secureKeyFoldersForRemoval(enc, paths), ["Secret"], "Home mark only: the secure folder is found");
}

{
  // A synced marker spelled in another letter case.
  const { enc, paths } = await setup({ SECRET: { secure: { keyId: sk.keyId } } }, {});
  eq(secureKeyFoldersForRemoval(enc, paths), ["Secret"], "marker in another case: found (by the key and by its notes)");
}

{
  // No mark of any kind, but a secure note under a folder that has a key here.
  const { enc, paths } = await setup({}, {});
  assert(!enc.isSecureFolderKey("Secret"), "no mark: the key alone doesn't say secure");
  eq(secureKeyFoldersForRemoval(enc, paths), ["Secret"], "no mark: the .stashsec note under the keyed folder still blocks the removal");
}

{
  // Exact synced marker: found (the case the old guard handled).
  const { enc, paths } = await setup({ Secret: { secure: { keyId: sk.keyId } } }, {}, { note: false });
  eq(secureKeyFoldersForRemoval(enc, paths), ["Secret"], "exact marker, no notes yet: found");
}

{
  // Nothing secure: a lockable folder's key doesn't block it.
  const { enc } = await setup({}, {}, { note: false });
  eq(secureKeyFoldersForRemoval(enc, ["Plain/a.md", "Plain/b.stashenc"]), [], "nothing secure: nothing blocks");
  // A leftover secure note with no key above it has nothing to lose.
  eq(secureKeyFoldersForRemoval(enc, ["Elsewhere/0001.stashsec"]), [], "a secure note with no key above it: doesn't block");
}

{
  // The removal's refusal while young pieces wait for their locked file.
  const r: RemovalLeftovers = { oldCopies: [], sidecars: [], claims: [], partDirs: [], fresh: 2 };
  assert(freshPartsWords(r.fresh!).startsWith("2 folders of locked pieces changed in the last week and have no locked file"), "fresh words: plural");
  assert(freshPartsWords(1).includes("no locked file that opens it yet") && freshPartsWords(1).includes("a lock here didn't finish"), "fresh words: singular, and doesn't only blame another device");
}

{
  // Fix review (pair d): a secure note under a folder whose key copy is on
  // disk but not loaded into the key index yet; and a secure attachment.
  const { enc } = await setup({}, {}, { note: false });
  eq(secureKeyFoldersForRemoval(enc, ["Synced/_stashpad-key.stashkey", "Synced/Sub/0002.stashsec"]), ["Synced"], "key copy on disk, not indexed: the secure note still blocks");
  eq(secureKeyFoldersForRemoval(enc, ["Secret/_attachments/a.stashatt"]), ["Secret"], "a secure attachment counts as evidence");
  eq(secureKeyFoldersForRemoval(enc, ["Synced/_stashpad-key.stashkey"]), [], "a key copy alone (no secure files) doesn't say secure");
}

{
  // Fix review (pair d), the reviewer's race: a secure folder syncs in and its
  // key joins the index during clear()'s wait for the key walk. Asked inside
  // clear() (after the wait, against the same index), the removal refuses and
  // no key file is removed.
  const f = fakeApp();
  f.mkdirs("Plain"); f.mkdirs("Secret/Sub");
  f.putText("Plain/.stashkey", JSON.stringify({ ...sk, keyId: "k2plain", folderPath: "Plain" }));
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, (folder, keyId) => markerKeyIdOf(folder, {} as any, {}) === keyId);
  await enc.whenKeysReady();
  f.putText("Secret/.stashkey", JSON.stringify(sk));
  f.putText("Secret/_stashpad-key.stashkey", JSON.stringify(sk));
  f.putBytes("Secret/Sub/0001.stashsec", new Uint8Array([1, 2, 3]));
  void enc.refreshStashKeyIndex();
  const why = await enc.clear(() => { const s = secureKeyFoldersForRemoval(enc, [...f.files.keys()]); return s.length ? `secure: ${s.join(",")}` : null; });
  eq(why, { refused: "secure: Secret" }, "race: clear() refuses once the walk has published the secure key");
  assert(f.files.has("Secret/.stashkey") && f.files.has("Secret/_stashpad-key.stashkey"), "race: the secure folder's key files are untouched");
  assert(f.files.has("Plain/.stashkey"), "race: nothing else was removed either");
  // And with nothing to refuse, only the folders indexed when asked lose their key.
  const done = await enc.clear(() => null);
  assert("kept" in done && done.kept.length === 0 && !f.files.has("Plain/.stashkey"), "no refusal: the keys go");
}
{
  // Confirming review of round 2: a key that replaced the checked one after
  // the check (here: inside `refuse`, the last moment before the removal) is
  // kept, stays in the index, and is reported.
  const f = fakeApp();
  f.mkdirs("Plain");
  f.putText("Plain/.stashkey", JSON.stringify({ ...sk, keyId: "k2plain", folderPath: "Plain" }));
  const enc = new EncryptionService(f.app, () => ({}) as any, async () => undefined, (folder, keyId) => markerKeyIdOf(folder, {} as any, {}) === keyId);
  await enc.whenKeysReady();
  const res = await enc.clear(() => { f.putText("Plain/.stashkey", JSON.stringify({ ...sk, keyId: "k9new", folderPath: "Plain" })); return null; });
  eq((res as { kept: string[] }).kept, ["Plain"], "a key replaced after the check: reported as kept");
  assert(f.files.has("Plain/.stashkey") && new TextDecoder().decode(f.files.get("Plain/.stashkey")).includes("k9new"), "a key replaced after the check: its file stays");
}
{
  // Confirming review 5: a re-walk of the key index landing during the removal
  // used to make the "forget saved passwords" step resolve a removed subfolder
  // to its parent: the parent (whose busy copy kept its key) lost its saved
  // password and the subfolder's stayed. The secret names are worked out
  // before anything is removed now.
  const mk = (keyId: string, folderPath: string) => JSON.stringify({ v: 1, keyId, folderPath, slots: [{ id: "s1", label: "Folder password", wrapped: "AAAA" }], createdAt: "2026-12-01T00:00:00Z" });
  for (const raceWalk of [false, true]) {
    const f = fakeApp();
    f.mkdirs("A/B");
    f.putText("A/note.md", "x");
    for (const [dir, id] of [["A", "kA"], ["A/B", "kB"]] as const) { f.putText(`${dir}/.stashkey`, mk(id, dir)); f.putText(`${dir}/_stashpad-key.stashkey`, mk(id, dir)); }
    const secrets = new Map<string, string>();
    (f.app as any).secretStorage = {
      getSecret: (id: string) => secrets.get(id) ?? null,
      setSecret: async (id: string, v: string) => { if (v) secrets.set(id, v); else secrets.delete(id); },
      removeSecret: async (id: string) => { secrets.delete(id); },
    };
    const enc = new EncryptionService(f.app as any, () => ({}) as any, async () => undefined, () => false);
    await enc.whenKeysReady();
    const e = enc as any;
    const kcA = e.folderKcIdFor(enc.folderKeyEntry("A"));
    const kcB = e.folderKcIdFor(enc.folderKeyEntry("A/B"));
    secrets.set(kcA, "pwA"); secrets.set(kcB, "pwB");
    const a = (f.app as any).vault.adapter; const rm = a.remove;
    a.remove = async (p: string) => {
      if (p === "A/_stashpad-key.stashkey") throw new Error("EBUSY: resource busy or locked");
      await rm(p);
      if (raceWalk && p === "A/B/_stashpad-key.stashkey") await enc.refreshStashKeyIndex();
    };
    const res = await enc.clear(() => null);
    const tag = raceWalk ? " (re-walk during the removal)" : "";
    eq((res as { kept: string[] }).kept, ["A"], `busy copy: the parent is reported as kept${tag}`);
    assert(secrets.has(kcA), `the kept folder's saved password stays${tag}`);
    assert(!secrets.has(kcB), `the removed subfolder's saved password is forgotten${tag}`);
    assert(!!enc.folderKeyEntry("A"), `the kept folder stays in the index${tag}`);
  }
}
{
  // Confirming review 7: a local key write (recovery password, password
  // change) leaves the index on the key as it was before write() raised its
  // revision; "Remove all encryption" read the files as a newer revision and
  // kept the folder for no reason. Entries are brought up to disk first.
  const base = { v: 1, keyId: "k1plain", folderPath: "P", slots: [{ id: "s1", label: "Folder password", wrapped: "AAAA" }], createdAt: "2026-12-01T00:00:00Z" };
  const f = fakeApp();
  f.mkdirs("P");
  f.putText("P/.stashkey", JSON.stringify(base));
  f.putText("P/_stashpad-key.stashkey", JSON.stringify(base));
  const enc = new EncryptionService(f.app as any, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  const e = enc as any;
  const next = { ...base, slots: [...base.slots, { id: "s2", label: "Recovery password", wrapped: "BBBB" }] };
  await e.folderKeystore.write("P", next);
  e.rememberKeyFolder("P", next);
  const res = await enc.clear(() => null);
  eq(res, { kept: [], removed: 1 }, "a key this device just wrote isn't counted as changed");
  assert(!f.files.has("P/.stashkey") && !f.files.has("P/_stashpad-key.stashkey"), "its files go");
}
{
  // Confirming review 6: two folders holding the same key (one copied with its
  // key file). One is kept (its copy is busy), the other removed: forgetting
  // the removed folder's saved secrets (names go by key id) took the kept
  // folder's saved password too. A key a kept folder holds isn't forgotten.
  const mk = (folderPath: string) => JSON.stringify({ v: 1, keyId: "kShared", folderPath, slots: [{ id: "s1", label: "Folder password", wrapped: "AAAA" }], createdAt: "2026-12-01T00:00:00Z" });
  const f = fakeApp();
  f.mkdirs("X"); f.mkdirs("Y");
  for (const dir of ["X", "Y"]) { f.putText(`${dir}/.stashkey`, mk(dir)); f.putText(`${dir}/_stashpad-key.stashkey`, mk(dir)); }
  const secrets = new Map<string, string>();
  (f.app as any).secretStorage = {
    getSecret: (id: string) => secrets.get(id) ?? null,
    setSecret: async (id: string, v: string) => { if (v) secrets.set(id, v); else secrets.delete(id); },
    removeSecret: async (id: string) => { secrets.delete(id); },
  };
  const prefs: any = {};
  const enc = new EncryptionService(f.app as any, () => prefs, async () => undefined, () => false);
  await enc.whenKeysReady();
  const e = enc as any;
  const kcY = e.folderKcIdFor(enc.folderKeyEntry("Y"));
  secrets.set(kcY, "pwY");
  prefs.knownKeychainIds = [kcY];          // saved on this device (the known-names list)
  assert(e.folderSecretIds("X", true).includes(kcY), "shared key: the removed folder's secret names include the kept folder's (same key id)");
  const a = (f.app as any).vault.adapter; const rm = a.remove;
  a.remove = async (p: string) => { if (p === "Y/_stashpad-key.stashkey") throw new Error("EBUSY: resource busy or locked"); return rm(p); };
  const res = await enc.clear(() => null);
  eq((res as { kept: string[] }).kept, ["Y"], "shared key: the busy folder is kept");
  assert(!f.files.has("X/.stashkey") && !f.files.has("X/_stashpad-key.stashkey"), "shared key: the other folder's key files go");
  assert(secrets.has(kcY), "shared key: the kept folder's saved password stays");
}
{
  // Confirming review 12: a re-walk during the removal that can't read a kept
  // folder (busy, mid-sync) publishes an index holding only the removed one;
  // "every indexed folder was removed" then wiped the whole registry, the kept
  // folder included. A kept folder stays registered.
  const mk = (keyId: string, folderPath: string) => JSON.stringify({ v: 1, keyId, folderPath, slots: [{ id: "s1", label: "Folder password", wrapped: "AAAA" }], createdAt: "2026-12-01T00:00:00Z" });
  const f = fakeApp();
  f.mkdirs("A"); f.mkdirs("B");
  f.putText("A/_stashpad-key.stashkey", mk("kA", "A"));
  f.putText("B/.stashkey", mk("kB", "B")); f.putText("B/_stashpad-key.stashkey", mk("kB", "B"));
  const enc = new EncryptionService(f.app as any, () => ({}) as any, async () => undefined, () => false);
  await enc.whenKeysReady();
  const e = enc as any;
  const ckB = e.folderKeyFiles.get("B");
  const a = (f.app as any).vault.adapter; const rm = a.remove;
  a.remove = async (p: string) => {
    if (p === "A/_stashpad-key.stashkey") { e.publishIndex(new Map([["B", ckB]])); throw new Error("EBUSY: resource busy or locked"); }
    return rm(p);
  };
  const res = await enc.clear(() => null);
  a.remove = rm;
  eq(res, { kept: ["A"], removed: 1 }, "re-walk mid-removal: A kept, B removed");
  assert(e.registry().has("A"), "re-walk mid-removal: the kept folder stays in the registry");
  assert(enc.folderKeyEntry("A")?.keyId === "kA", "re-walk mid-removal: the kept folder is back in the key index (confirming review 13)");
  assert(!e.registry().has("B"), "re-walk mid-removal: the removed folder leaves the registry");
  assert(f.files.has("A/_stashpad-key.stashkey") && !f.files.has("B/.stashkey"), "re-walk mid-removal: files as expected");
}
