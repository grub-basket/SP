// Run via `node scripts/tests/run.mjs`.
// 0.677.2 (leftover review lows, batch C): "Import loose files" says what it
// couldn't import and what it put right, and the app import keeps the text of a
// section note whatever the order of the file.
(globalThis as any).window ??= globalThis;
import { fakeApp } from "./fake-app";
import { ImportService } from "../../src/import-service";
import { LeftAlone } from "../../src/left-alone";
import { buildAppImport, DEFAULT_APP_IMPORT_OPTIONS } from "../../src/stashpad-app-importer";
import { setNotifySink } from "../../src/notify";
import { TFile } from "obsidian";

const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
const said: string[] = [];
setNotifySink({ show: (m: { message: string }) => { said.push(m.message); return null; } } as any);

const run = async (): Promise<void> => {
  const f = fakeApp(), a = f.app as any;
  a.metadataCache.getFileCache = (x: TFile) => { try { return { frontmatter: f.fm(x.path) }; } catch { return null; } };
  // As in Obsidian, one object per file (the fake makes a new one each time).
  const same = new Map<string, TFile>(), get = a.vault.getAbstractFileByPath, all = a.vault.getFiles;
  const one = (x: any): any => { if (!(x instanceof TFile)) return x; if (!same.has(x.path)) same.set(x.path, x); return same.get(x.path); };
  a.vault.getAbstractFileByPath = (p: string) => one(get(p)); a.vault.getFiles = () => all().map(one);
  f.mkdirs("S/_imports"); f.putText("S/bad.txt", "x"); f.putText("S/lost.md", "---\nparent: __root__\ncreated: 2026-01-01\n---\nlost");
  const store: Record<string, unknown> = {};
  const left = new LeftAlone({ loadLocalStorage: (k: string) => store[k], saveLocalStorage: (k: string, v: unknown) => { store[k] = v; } });
  const s: any = Object.create(ImportService.prototype);
  Object.assign(s, {
    plugin: {
      app: a, settings: { importDropFolder: "_imports" }, secureFolderOf: () => null, discoverStashpadFolders: () => ["S"], lostIdentityOf: async () => null,
      fixOrphanParentForFile: async (x: TFile) => { f.putText(x.path, "---\nid: lost1\nparent: __root__\n---\nlost"); },
      importLog: { load: async () => undefined, findDuplicate: () => null, append: () => undefined },
    },
    suppressed: new Set(), fromInbox: new Map(), pending: new Map(), pendingFolders: new Map(), sweeping: 0, failedTold: new Set(), leftAlone: left,
    owns: () => false, importOtherFile: async () => { throw new Error("EBUSY"); }, importLooseFoldersIn: async () => 0, liveRootIds: () => new Set(),
  });
  left.add(["S/_imports/gone.md", "S/gone.md", "T/gone.md"]);
  const r = await s.importLooseInto("S");
  eq([r.files, r.failed, r.adopted], [0, 1, 1], "one file failed, one note put right");
  eq([said.length, said[0]?.includes("bad.txt")], [1, true], "the failed file is named");
  said.length = 0; s.failedTold.clear();
  await s.importLooseInto("S", { auto: true }); await s.importLooseInto("S", { auto: true });
  eq(said.length, 1, "the periodic sweep says it once");
  eq([left.has("S/gone.md"), left.has("S/_imports/gone.md"), left.has("T/gone.md")], [false, false, true], "files gone from the import folder are forgotten too");

  const home = { id: "TR", text: "written in Trash", children: ["x"], root: "TRASH", specialType: "TRASH" }, x = { id: "x", text: "x", children: [], root: "TRASH" };
  const loose = { id: "d", text: "detached", children: [], root: "TRASH" };
  for (const list of [[home, x, loose], [loose, home, x]]) {
    const { notes } = buildAppImport(list, { ...DEFAULT_APP_IMPORT_OPTIONS, addTags: false });
    eq(notes.map((n) => [n.body, n.parentIndex]), [["written in Trash", null], ["x", 0], ["detached", 0]], `the section's own text comes in (${list[0].id} first)`);
  }
  const second = { id: "TR2", text: "another Trash", children: ["y"], root: "TRASH", specialType: "TRASH" }, y = { id: "y", text: "y", children: [], root: "TRASH" };
  eq(buildAppImport([home, x, second, y], { ...DEFAULT_APP_IMPORT_OPTIONS, addTags: false }).notes.map((n) => [n.body, n.parentIndex]),
    [["written in Trash", null], ["x", 0], ["another Trash", 0], ["y", 0]], "a second container's text comes in too");
};
await run();
export {};
