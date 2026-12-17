/* 0.674.1: undoing a move between folders is all or nothing; a note's twin left
 * behind stops a paste; a merge's Undo refuses after a properties-only edit. */
(globalThis as any).window ??= globalThis;
import { fakeApp } from "./fake-app";
import StashpadPlugin from "../../src/main";
import { StashpadView } from "../../src/view";
import { UndoRefused, UndoStack } from "../../src/undo-stack";
import { setNotifySink } from "../../src/notify";
import type { TFile } from "obsidian";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const note = (id: string, parent: string, extra = ""): string => `---\nid: ${id}\nparent: ${parent}\n${extra}---\n${id}\n`;

async function run(): Promise<void> {
  { // T3308
    const f = fakeApp(), a = f.app as any;
    let bad = "";
    a.fileManager.renameFile = async (x: TFile, to: string) => { if (to === bad) throw new Error("EBUSY"); await a.vault.adapter.rename(x.path, to); x.path = to; };
    f.mkdirs("A"); f.mkdirs("B");
    const put = () => { f.putText("B/r.md", note("r", "b")); f.putText("B/c.md", note("c", "r")); };
    const v: any = Object.create(StashpadView.prototype);
    const said: string[] = [];
    Object.assign(v, { app: a, tree: { rebuild: () => undefined }, render: () => undefined, plugin: { noteWriteFailure: () => undefined }, refuseUndo: (m: string) => { said.push(m); throw new UndoRefused(m); } });
    const moves = () => [["r", true], ["c", false]].map(([id, root]) => ({ id, f: a.vault.getAbstractFileByPath(`B/${id}.md`), to: `A/${id}.md`, root: root ? { from: "b", to: "a" } : null }));
    const here = () => [...f.files.keys()].sort();
    put(); bad = "A/c.md";
    let refused = false;
    try { await v.relocateAll(moves(), "undone"); } catch (e) { refused = e instanceof UndoRefused; }
    __eq([refused, here(), f.fm("B/r.md").parent], [true, ["B/c.md", "B/r.md"], "b"], "a failure part-way: everything is back, the step can be tried again");
    __eq(said[0].startsWith("Nothing was undone: “c”"), true, "and it says so");
    bad = "";
    await v.relocateAll(moves(), "undone");
    __eq([here(), f.fm("A/r.md").parent], [["A/c.md", "A/r.md"], "a"], "the second try moves them");
  }
  { // T3304
    const f = fakeApp();
    f.putText("A/p.md", note("p", "__root__")); f.putText("A/c.md", note("c", "p")); f.putText("A/c copy.md", note("c", "p")); f.mkdirs("B");
    const shown: string[] = [];
    const pl: any = Object.create(StashpadPlugin.prototype);
    Object.defineProperty(pl, "app", { value: f.app });
    Object.defineProperty(pl, "notifications", { value: { show: (m: any) => { shown.push(m.message); } } });
    Object.assign(pl, { secureFolderOf: () => null, isArchiveFolder: () => false });
    for (const mode of ["cut", "copy"]) {
      let r: unknown = "threw";
      try { r = await pl.crossFolderPaste("A", ["p"], "B", "__root__", mode); } catch { /* went on past the check */ }
      __eq(r, null, `two files with one id under one parent: the ${mode} is refused`);
    }
    __eq([shown.length, shown[0].includes("same id (c)"), f.files.size], [2, true, 3], "both say why; nothing is written");
  }
  // T3301
  for (const edit of [false, true]) {
    const f = fakeApp(), a = f.app as any;
    setNotifySink({ show: () => null } as any);
    f.putText("A/t.md", note("t", "__root__", "color: red\nwhen: 2026-12-01\ntags:\n  - x\n")); f.putText("A/s.md", `---\nid: t\nparent: __root__\nmood: ok\n---\nother\n`);
    a.metadataCache.getFileCache = (x: TFile) => { try { return { frontmatter: f.fm(x.path) }; } catch { return null; } };
    a.vault.process = async (x: TFile, fn: (s: string) => string) => {
      await a.vault.adapter.write(x.path, fn(await a.vault.read(x)));
      if (edit) await a.vault.adapter.write(x.path, (await a.vault.read(x)).replace("color: red", "color: blue"));
    };
    a.vault.modify = (x: TFile, s: string) => a.vault.adapter.write(x.path, s);
    const st = new UndoStack();
    const pl: any = Object.create(StashpadPlugin.prototype);
    Object.defineProperty(pl, "app", { value: a });
    Object.assign(pl, { getUndoStack: () => st, settings: {}, newLog: () => ({ append: async () => undefined }) });
    Object.defineProperty(pl, "notifications", { value: { show: () => undefined } });
    __eq(await pl.mergeDuplicateCopy("A/s.md", "A/t.md", "A"), true, "merged");
    let refused = false;
    try { await st.undo(); } catch (e) { refused = e instanceof UndoRefused; }
    __eq([refused, f.fm("A/t.md").color, f.files.has("A/s.md")], edit ? [true, "blue", false] : [false, "red", true],
      edit ? "properties edited during the merge: the Undo refuses and keeps them" : "no edit: the Undo puts both back");
    setNotifySink(null);
  }
}
await run();
