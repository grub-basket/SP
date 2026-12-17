// Run via `node scripts/tests/run.mjs`.
// 0.662.0 (review lows, batch A7): folder keys that changed, moved or went
// while something else was going on.
import { fakeApp } from "./fake-app";
import { EncryptionService } from "../../src/encryption-service";
import { purgeBundledPlaintext } from "../../src/encryption-ops";

(globalThis as any).window ??= { setTimeout, clearTimeout };
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
const errOf = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); return "ok"; } catch (e) { return (e as Error).message; } };

const key = (id: string, folder: string, extra: object = {}) => ({ v: 1, keyId: id, folderPath: folder, slots: [{ id: "s1", label: "Folder password", wrapped: "AAAA" }], createdAt: "2026-12-01T00:00:00Z", ...extra });
const HID = ".stashkey", COPY = "_stashpad-key.stashkey";
const put = (f: ReturnType<typeof fakeApp>, folder: string, id: string, names = [HID, COPY], extra: object = {}) => { for (const n of names) f.putText(`${folder}/${n}`, JSON.stringify(key(id, folder, extra))); };
const service = async (f: ReturnType<typeof fakeApp>): Promise<any> => { const e = new EncryptionService(f.app as any, () => ({}) as any, async () => undefined, () => false); await e.whenKeysReady(); return e; };
const unlock = (e: any, folder: string, id: string): Uint8Array => { const d = new Uint8Array(32).fill(7); e.folderSessionKeys.set(folder, d); e.folderSessionKeyIds.set(folder, id); return d; };

// ---- L353, L376: a password change while the key changes, or the folder locks ----
for (const [what, method, call] of [
  ["password change", "changePassword", (e: any) => e.changeFolderPassword("P", "new password")],
  ["recovery password", "setRecovery", (e: any) => e.setFolderRecoveryPassword("P", "new password")],
] as const) {
  for (const during of ["nothing", "another device's change", "a lock"] as const) {
    const f = fakeApp();
    f.mkdirs("P");
    put(f, "P", "k1");
    const e = await service(f);
    const live = unlock(e, "P", "k1");
    let used: number[] = [];
    e.folderKeystore[method] = async (sk: any, dek: Uint8Array) => {
      if (during === "a lock") live.fill(0);
      if (during === "another device's change") put(f, "P", "k1", [HID, COPY], { rev: 5, slots: [{ id: "s9", label: "Folder password", wrapped: "THEIRS" }] });
      used = [...dek];
      return { ...sk, slots: [...sk.slots, { id: "s2", label: "new", wrapped: "BBBB" }] };
    };
    const r = await errOf(() => call(e));
    const disk = JSON.parse(await f.app.vault.adapter.read(`P/${HID}`));
    if (during === "another device's change") {
      assert(/changed while the password/.test(r), `${what}: refused when the key file changed meanwhile (${r})`);
      eq(disk.slots[0].wrapped, "THEIRS", `${what}: and the other device's key file stays`);
    } else {
      eq(r, "ok", `${what}, during it ${during}: goes through`);
      eq(used, new Array(32).fill(7), `${what}, during it ${during}: the real key is what's locked`);
      eq(disk.slots.length, 2, `${what}, during it ${during}: written`);
    }
  }
}

// ---- L379: a folder renamed while its key file is being read ----
{
  const f = fakeApp();
  f.mkdirs("Old");
  const e = await service(f);
  put(f, "Old", "k1");
  const read = e.folderKeystore.read.bind(e.folderKeystore);
  let raced = false;
  e.folderKeystore.read = async (p: string) => {
    const sk = await read(p);
    if (p === "Old" && !raced) { raced = true; await f.app.vault.adapter.rename("Old", "New"); e.renameFolderPath("Old", "New"); }
    return sk;
  };
  await e.probeFolderChain("Old");
  assert(raced && !e.folderKeyFiles.has("Old"), "a key read before the rename isn't filed under the old name");
  eq(await e.probeFolderChain("New"), true, "and the new name finds it");
}

// ---- L373: a folder made where a keyed one was deleted ----
for (const back of [false, true]) {
  const f = fakeApp();
  f.mkdirs("D");
  put(f, "D", "k1");
  const e = await service(f);
  const live = unlock(e, "D", "k1");
  if (!back) for (const n of [HID, COPY]) f.files.delete(`D/${n}`);       // the new D has none
  const get = (f.app as any).vault.getAbstractFileByPath;
  (f.app as any).vault.getAbstractFileByPath = (p: string) => (p === "D" ? { path: "D", children: [] } : get(p));
  await e.folderCreated("D");
  eq([e.folderKeyFiles.has("D"), e.folderSessionKeys.has("D"), live[0]], back ? [true, true, 7] : [false, false, 0], back ? "a folder that came back with its key keeps it, unlocked" : "a new folder isn't keyed by the deleted one, and that key is wiped");
}

// ---- L375: following a folder moved by sync ----
{
  const f = fakeApp();
  f.mkdirs("Shell"); f.mkdirs("Moved");
  put(f, "Shell", "k1", [HID]);
  f.putText("Moved/a.md", "x");
  const e = await service(f);
  unlock(e, "Shell", "k1");
  await e.followMovedFolder("Shell", "Moved");
  eq([f.files.has(`Shell/${HID}`), f.files.has(`Moved/${HID}`)], [false, true], "the hidden key file left in the shell comes along");
  eq([e.folderKeyFiles.get("Moved")?.keyId, e.folderKeyFiles.has("Shell"), e.folderSessionKeys.has("Moved")], ["k1", false, true], "and so do the index and the open session");
}
{
  const f = fakeApp();
  f.mkdirs("Shell"); f.mkdirs("Moved");
  put(f, "Shell", "k1", [HID]);
  put(f, "Moved", "k2");
  const e = await service(f);
  await e.followMovedFolder("Shell", "Moved");
  eq([JSON.parse(await f.app.vault.adapter.read(`Moved/${HID}`)).keyId, f.files.has(`Shell/${HID}`), e.folderKeyFiles.get("Moved")?.keyId], ["k2", true, "k2"], "another key in the new place is never replaced");
}
{
  const f = fakeApp();
  f.mkdirs("Full"); f.mkdirs("Moved");
  put(f, "Full", "k1", [HID]);
  f.putText("Full/note.md", "still here");
  const e = await service(f);
  await e.followMovedFolder("Full", "Moved");
  assert(f.files.has(`Full/${HID}`) && e.folderKeyFiles.has("Full"), "a folder that still holds notes keeps its key");
}

// ---- 0.662.2 (blind review of this batch) ----
/** The vault's tree as the code asks it: every folder on disk but `hidden`. */
const tree = (f: ReturnType<typeof fakeApp>, hidden: string[] = []): void => {
  const get = (f.app as any).vault.getAbstractFileByPath;
  (f.app as any).vault.getAbstractFileByPath = (p: string) => (hidden.includes(p) ? null : f.dirs.has(p) ? { path: p, children: [] } : get(p));
};
{
  const f = fakeApp();
  f.mkdirs("Work/Secret");
  put(f, "Work", "k1"); put(f, "Work/Secret", "k2");
  const e = await service(f);
  unlock(e, "Work/Secret", "k2");
  tree(f, ["Work/Secret"]);
  await e.folderCreated("Work");
  assert(e.folderKeyFiles.has("Work/Secret") && e.folderSessionKeys.has("Work/Secret"), "a keyed subfolder not in the tree yet keeps its key when its parent comes back");
}
{
  const f = fakeApp();
  f.mkdirs("Old/_attachments"); f.mkdirs("Old/sub"); f.mkdirs("New/sub"); f.mkdirs("New/other");
  put(f, "Old", "k0", [HID]); put(f, "Old/sub", "k1", [HID]);
  put(f, "New/sub", "k2"); put(f, "New/other", "k3");
  f.putText("New/a.md", "x");
  const e = await service(f);
  unlock(e, "Old", "k0"); unlock(e, "Old/sub", "k1");
  const sub = unlock(e, "New/sub", "k2"); unlock(e, "New/other", "k3");
  tree(f);
  await e.followMovedFolder("Old", "New");
  assert(f.files.has(`New/${HID}`) && e.folderSessionKeys.has("New"), "an empty subfolder left in the shell doesn't hold the key back");
  eq([e.folderKeyFiles.get("New/sub")?.keyId, e.folderSessionKeyIds.get("New/sub"), sub[0], e.folderKeyFiles.get("New/other")?.keyId, e.folderSessionKeys.has("New/other")], ["k2", "k2", 7, "k3", true], "other keys in the new place, and their open sessions, stay");
  eq([e.folderKeyFiles.has("Old"), e.folderSessionKeys.has("Old")], [false, false], "nothing stays under the old name");
}
{
  const f = fakeApp();
  f.mkdirs("A/Old");
  put(f, "A/Old", "k1");
  const e = await service(f);
  const live = unlock(e, "A/Old", "k1");
  await f.app.vault.adapter.rename("A", "B");
  tree(f);
  await e.followMovedFolder("A/Old", "B/Old");
  eq([e.folderSessionKeys.get("B/Old")?.[0], e.folderSessionKeys.has("A/Old"), e.folderKeyFiles.has("A/Old"), live[0]], [7, false, false, 0], "the session follows when a parent folder moved, and the old one is wiped");
}

// ---- L383: Convert's clean-up of attached files outside the folder ----
for (const folder of ["Sec", undefined]) {
  const f = fakeApp();
  f.mkdirs("Sec"); f.mkdirs("Files");
  f.putText("Sec/in.png", "in"); f.putText("Files/out.png", "out");
  const v = (f.app as any).vault;
  const gone: string[] = [], trashed: string[] = [];
  v.delete = async (x: any) => { gone.push(x.path); f.files.delete(x.path); };
  (f.app as any).fileManager = { ...(f.app as any).fileManager, trashFile: async (x: any) => { trashed.push(x.path); f.files.delete(x.path); return true; } };
  const att = (p: string) => ({ file: v.getAbstractFileByPath(p), attPath: p });
  const mt = new Map<string, number>(); for (const p of ["Sec/in.png", "Files/out.png"]) mt.set(p, (await v.adapter.stat(p)).mtime);
  const r = await purgeBundledPlaintext(f.app as any, [], mt, [], [att("Sec/in.png"), att("Files/out.png")], new Set(["Sec/in.png", "Files/out.png"]), undefined, folder);
  eq([gone, trashed, r.trashed], folder ? [["Sec/in.png"], ["Files/out.png"], 1] : [["Sec/in.png", "Files/out.png"], [], 0], folder ? "a file outside the converted folder goes to the trash, and is counted" : "control: without a folder (Lock), removed as before");
}
