/* 0.736.0: Edit History keeps every note's history in files of its own. Before a
 * note is encrypted its history is put next to it, goes into the locked file and
 * comes back with it. The plugin is a stand-in that keeps what EditHistoryApi
 * promises; the locks are the real ones, on the in-memory vault. */
import { fakeApp } from "./fake-app";
import { deleteEncryptSubtree, lockRawFolder, lockSubtree, restoreDeleted, unlockBundle, unlockRawFolder } from "../../src/encryption-ops";
import { EditHistoryRefusal, editHistoryRefusal, historyFolderRefusal, lockCompanionExts, withEditHistory } from "../../src/edit-history";
import { encryptPlainFiles, moveOutOfSecure } from "../../src/secure-import-run";
import { planImport } from "../../src/secure-import";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
declare const __assert: (c: unknown, m: string) => void;
(globalThis as any).window ??= globalThis;
const K = crypto.getRandomValues(new Uint8Array(32));
const EDTH = "Edit History/Mac-aaaaaa/recent.edth";

function world(plugin: "on" | "off" | "old" | "newer" = "on") {
  const w = fakeApp(), app = w.app as any;
  w.putText("Team/top-aaaaaa.md", "---\nid: aaaaaa\nparent: __root__\n---\nnow ![[Team/_attachments/plan.txt]]");
  w.putText("Team/sub-bbbbbb.md", "---\nid: bbbbbb\nparent: aaaaaa\n---\nchild");
  w.putText("Team/other-cccccc.md", "---\nid: cccccc\nparent: __root__\n---\nother");
  w.putText("Team/_attachments/plan.txt", "plan");
  w.putText("Raw/a.md", "raw");
  w.putText(EDTH, "");
  const get = app.vault.getAbstractFileByPath;
  app.vault.getAbstractFileByPath = (p: string) => { const f = get(p); if (p === "Team" && f) f.children = [...w.files.keys()].filter((x) => /^Team\/[^/]+$/.test(x)).map((x) => get(x)); return f; };
  app.metadataCache.getFileCache = (f: any) => w.files.has(f.path) ? { frontmatter: f.path.endsWith(".md") ? w.fm(f.path) : undefined } : null;
  app.metadataCache.getFirstLinkpathDest = (p: string) => get(p);
  const history = new Map<string, string>(["Team/top-aaaaaa.md", "Team/sub-bbbbbb.md", "Team/other-cccccc.md", "Team/_attachments/plan.txt", "Raw/a.md"].map((p) => [p, `secret of ${p}`]));
  const save = () => w.putText(EDTH, JSON.stringify([...history]));
  save();
  const takeIn = () => { for (const p of [...w.files.keys()]) if (p.endsWith(".edtz")) { history.set(p.slice(0, -5), w.text(p)!); w.files.delete(p); } save(); };
  const calls: string[][] = [];
  const api = {
    version: plugin === "newer" ? 2 : 1, fail: "",
    async lock<T>(paths: string[], task: () => Promise<T>): Promise<T> {
      calls.push([...paths].sort());
      if (this.fail) throw new Error(this.fail);
      for (const p of paths) if (history.has(p)) { w.putText(`${p}.edtz`, history.get(p)!); history.delete(p); }
      save();
      try { return await task(); } finally { takeIn(); }
    },
  };
  app.plugins = { plugins: plugin === "off" ? {} : { "edit-history": plugin === "old" ? {} : { api } } };
  const leak = (of: RegExp) => [...w.files.keys()].filter((p) => new RegExp(`secret of (${of.source})`).test(w.text(p) ?? ""));
  return { w, app, history, calls, api, leak, takeIn };
}
const TREE = /Team\/(top|sub)|Team\/_att/;
const lock = (app: any, exts: string[] = [".edtz"], split = false) => lockSubtree(app, "Team", "aaaaaa" as any, K, null, false, undefined, exts, { split });
const failure = async (p: Promise<unknown>): Promise<any> => p.then(() => null, (e) => e);

const run = async (): Promise<void> => {
  for (const split of [false, true]) for (const exts of [[".edtz"], []]) {
    const { w, app, history, calls, leak, takeIn } = world(), tag = `${split ? "split" : "one file"}, ${exts.length ? "" : "not "}in the setting`;
    const before = new Map(history);
    const r = await lock(app, exts, split);
    __eq([calls.length, calls[0]], [1, ["Team/_attachments/plan.txt", "Team/sub-bbbbbb.md", "Team/top-aaaaaa.md"]], `${tag}: asked once, for the notes and their files`);
    __eq([r.unpurged, leak(TREE)], [[], []], `${tag}: nothing of it is readable`);
    __eq(history.get("Team/other-cccccc.md"), "secret of Team/other-cccccc.md", `${tag}: other notes keep theirs`);
    await unlockBundle(app, r.blobPath, K, new Set(), undefined, undefined, {});
    takeIn();
    __eq([...history].sort(), [...before].sort(), `${tag}: unlocking brings it back (an attachment's too)`);
    __assert(![...w.files.keys()].some((p) => p.endsWith(".edtz")), `${tag}: nothing left over`);
  }
  { // the encrypted trash
    const { app, history, leak, takeIn } = world();
    const r = await deleteEncryptSubtree(app, "Team", "aaaaaa" as any, K, "2026-12-31T00:00:00Z", false, undefined, "Team/trash", []);
    __eq([r.unpurged, leak(TREE)], [[], []], "encrypted trash: nothing of it is readable");
    await restoreDeleted(app, r.blobPath, K, new Set());
    takeIn();
    __eq(history.get("Team/sub-bbbbbb.md"), "secret of Team/sub-bbbbbb.md", "restoring brings it back");
  }
  { // a whole folder
    const { w, app, history, calls, leak, takeIn } = world();
    w.putText("Raw/.stashkey", "key");
    const r = await lockRawFolder(app, "Raw", K, undefined, "2026-12-31T00:00:00Z");
    __eq([calls, r.unpurged, leak(/Raw/)], [[["Raw/a.md"]], [], []], "a whole folder: nothing of it is readable");
    await unlockRawFolder(app, r.blobPath, K);
    takeIn();
    __eq(history.get("Raw/a.md"), "secret of Raw/a.md", "and back");
    w.putText("Raw/Edit History/Mac/recent.edth", "x");
    __assert(/Edit History keeps its files/.test((await failure(lockRawFolder(app, "Raw", K, undefined, "x")))?.message), "never the history folder itself");
  }
  { // it can't be taken out: nothing happens
    for (const plugin of ["off", "old", "newer"] as const) {
      const { w, app } = world(plugin), was = [...w.files.keys()].join();
      const e = await failure(lock(app));
      __assert(e instanceof EditHistoryRefusal, `${plugin}: refused`);
      __eq(e.message.includes(plugin === "off" ? "turned off" : "Update"), true, `${plugin}: says why`);
      __eq([...w.files.keys()].join(), was, `${plugin}: nothing changed`);
      __assert(await failure(deleteEncryptSubtree(app, "Team", "aaaaaa" as any, K, "x", false, undefined, "Team/trash", [])) instanceof EditHistoryRefusal, `${plugin}: nor the encrypted trash`);
    }
    const { w, app, api } = world();
    api.fail = "Edit History can't lock the history: disk full";
    const e = await failure(lock(app));
    __eq([e instanceof EditHistoryRefusal, e.message], [true, "Edit History can't lock the history: disk full. Nothing was changed."], "its own reason is passed on");
    __assert(w.files.has("Team/top-aaaaaa.md"), "and the note stays");
  }
  { // no history files: as before, whatever is installed
    for (const plugin of ["off", "old"] as const) {
      const { w, app } = world(plugin);
      w.files.delete(EDTH);
      __eq([(await lock(app)).unpurged, lockCompanionExts(app, [])], [[], []], `${plugin}, no history files: locks as always`);
    }
  }
  { // the lock itself fails: its own error, and the history is back
    const { app, w, history, leak } = world();
    w.hooks.failWrite = (p: string) => p.endsWith(".stashenc");
    const said = console.warn, err = console.error;
    console.warn = console.error = () => {};
    const e = await failure(lock(app));
    console.warn = said; console.error = err;
    __assert(e && !(e instanceof EditHistoryRefusal), "a failed lock isn't taken for a refusal");
    __eq([history.size, leak(TREE)], [5, [EDTH]], "and the history is back where it was");
  }
  { // it waited for another lock, and a note got a file meanwhile
    const { w, app, api, history } = world(), real = api.lock;
    w.putText("Team/_attachments/late.txt", "late");
    api.lock = function (paths: string[], task: () => Promise<any>) { w.putText("Team/sub-bbbbbb.md", "---\nid: bbbbbb\nparent: aaaaaa\n---\nchild ![[Team/_attachments/late.txt]]"); return real.call(this, paths, task); } as any;
    const e = await failure(lock(app));
    __eq([/just now/.test(e?.message), [...w.files.keys()].some((f) => f.endsWith(".stashenc")), history.size], [true, false, 5], "nothing is locked without the history of a file it didn't ask for");
    api.lock = real;
    __eq((await lock(app)).unpurged, [], "and the next time it works");
    api.lock = function (paths: string[], task: () => Promise<any>) { w.putText("Raw/new.md", "moved in"); return real.call(this, paths, task); } as any;
    __eq([/just now/.test((await failure(lockRawFolder(app, "Raw", K, undefined, "x")))?.message), w.text("Raw/a.md"), w.text("Raw/new.md")], [true, "raw", "moved in"], "nor a whole folder");
  }
  { // files put in a secure folder: a note with a picture, and a file on its own
    const { w, app, history, leak } = world(), at = "Sec", dec = (b: Uint8Array) => new TextDecoder().decode(b);
    const files: Record<string, string> = { "Sec/trip.md": "see ![[Sec/pic.txt]]", "Sec/pic.txt": "pic", "Sec/list.csv": "list" };
    const drop = () => { for (const [p, t] of Object.entries(files)) { w.putText(p, t); history.set(p, `secret of ${p}`); } w.putText(EDTH, JSON.stringify([...history])); };
    drop();
    app.metadataCache.resolvedLinks = {};
    const headers = new Map<string, any>(), bodies = new Map<string, string>(), sealed = new Map<string, any>();
    const session: any = {
      isOpen: true, isLocking: false, headerList: () => [...headers.values()], header: (id: string) => headers.get(id) ?? null,
      importId: async (p: string, b: Uint8Array) => `id-${p}-${dec(b)}`, bodyOnDisk: async (id: string) => bodies.get(id) ?? null,
      addFile: async (f: any) => { const id = `f${sealed.size}`; sealed.set(id, f); return { id, name: f.name, type: f.type, size: f.data.length }; },
      readFile: async (id: string) => sealed.has(id) ? { ok: true, value: { data: sealed.get(id).data } } : { ok: false },
      discardFiles: async () => 0, saveNote: async ({ header, body }: any) => { headers.set(header.id, header); bodies.set(header.id, body); },
    };
    const go = (o = {}) => { const fs = Object.keys(files).map((p) => app.vault.getAbstractFileByPath(p)).filter(Boolean); return withEditHistory(app, () => fs.map((f: any) => f.path), () => encryptPlainFiles(app, at, session, fs, o)); };
    const notes = () => [...headers.values()].map((h) => (h.files ?? []).map((f: any) => [f.name, dec(sealed.get(f.id).data)])).sort((x, y) => x.length - y.length);

    const open = await go({ mayRemove: async (f: any) => f.path !== "Sec/pic.txt" });
    __eq([open.encrypted, open.changed, [...history.keys()].filter((p) => p.startsWith("Sec/")).sort()], [1, 2, ["Sec/pic.txt", "Sec/trip.md"]], "what stays readable keeps its history");
    __eq(w.files.has("Sec/trip.md.edtz"), false, "and has nothing left next to it");
    history.set("Sec/trip.md", "secret of Sec/trip.md, longer");
    const r = await go();
    __eq([r.encrypted, r.failed, r.tooBig, leak(/Sec/), [...w.files.keys()].filter((p) => p.startsWith("Sec/"))], [2, 0, 0, [], []], "nothing of them is readable, and only the files are counted");
    __eq(headers.size, 2, "the note made before is used, not made twice");
    __eq(notes()[0], [["list.csv", "list"], ["list.csv.edtz", "secret of Sec/list.csv"]], "a file's history is in its note");
    __eq(notes()[1].map((x: string[]) => x[1]).sort(), ["pic", "secret of Sec/pic.txt", "secret of Sec/trip.md", "secret of Sec/trip.md, longer"], "a note has its own and its picture's, and what came since");
    // Moved out to a folder with other files of those names: the history goes with its own file.
    Object.assign(session, { readBody: async (id: string) => ({ ok: true, value: bodies.get(id) }), saveIdOf: () => 1, trashNotes: async (ids: string[]) => { for (const id of ids) headers.delete(id); return ids; } });
    w.putText("Out/trip.md", "other"); w.putText("Out/list.csv", "other"); w.putText("Out/trip 2.md.edtz", "of a note that's gone");
    const moved = await moveOutOfSecure(app, session, [...headers.keys()], "Out");
    __eq([moved.moved, moved.failed], [2, 0], "both are moved out");
    __eq(Object.fromEntries([...w.files.keys()].filter((p) => p.startsWith("Out/")).sort().map((p) => [p, w.text(p)])), {
      "Out/list 2.csv": "list", "Out/list 2.csv.edtz": "secret of Sec/list.csv", "Out/list.csv": "other", "Out/pic.txt": "pic", "Out/pic.txt.edtz": "secret of Sec/pic.txt",
      "Out/trip 2.md.edtz": "of a note that's gone", "Out/trip 3.md": w.text("Out/trip 3.md"), "Out/trip 3.md 2.edtz": "secret of Sec/trip.md", "Out/trip 3.md.edtz": "secret of Sec/trip.md, longer", "Out/trip.md": "other",
    }, "each history is next to its own file, with the name that one got");
    { // two attached files with one name keep their own
      headers.clear(); bodies.clear();
      for (const k of Object.keys(files)) { delete files[k]; w.files.delete(k); }
      for (const d of ["a", "b"]) files[`Sec/${d}/pic.txt`] = `pic ${d}`;
      files["Sec/two.md"] = "![[Sec/a/pic.txt]] ![[Sec/b/pic.txt]]";
      drop();
      const two = await go();
      __eq([two.encrypted, notes()[0]?.slice().sort()], [3, [["pic 2.txt", "pic b"], ["pic 2.txt.edtz", "secret of Sec/b/pic.txt"], ["pic.txt", "pic a"], ["pic.txt.edtz", "secret of Sec/a/pic.txt"], ["two.md.edtz", "secret of Sec/two.md"]]], "a file that got another name has its history under that one");
    }
    drop(); delete app.plugins.plugins["edit-history"];
    __assert(await failure(go()) instanceof EditHistoryRefusal && Object.keys(files).every((p) => w.files.has(p)), "Edit History off: they stay as they are");
  }
  __eq(planImport([{ rel: "a.csv", attached: ["a.csv.edtz"] }, { rel: "a.csv.edtz" }]).map((p) => [p.key, p.files]), [["a.csv", ["a.csv", "a.csv.edtz"]]], "history goes with any file");
  { // asked before anything else is changed
    const no = (k: "on" | "off" | "old") => editHistoryRefusal(world(k).app);
    __eq([no("on"), /turned off/.test(no("off")!), /Update/.test(no("old")!)], [null, true, true], "the same answer beforehand");
    const { app } = world();
    __eq([historyFolderRefusal(app, "Team"), !!historyFolderRefusal(app, "Edit History"), historyFolderRefusal(app, "Edit")], [null, true, null], "only a folder that has its files");
  }
  const { app } = world();
  __eq([lockCompanionExts(app, ["edtz "]), lockCompanionExts(app, [".x"]), lockCompanionExts(app, undefined)], [["edtz "], [".x", ".edtz"], [".edtz"]], "its extension is always one");
};
await run();
