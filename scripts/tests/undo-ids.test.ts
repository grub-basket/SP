/* 0.712.1: a note that an Undo brings back under a new id (another note has its id by
 * now) is the one the Redo takes; a Redo with nothing left to do is done; and a locked
 * file that was moved or deleted is said. Real locks, the five routes that share it. */
(globalThis as any).window ??= globalThis;
if (!(globalThis as any).window.localStorage) Object.defineProperty((globalThis as any).window, "localStorage", { value: { getItem: () => null, setItem: () => undefined }, configurable: true });
import { fakeApp } from "./fake-app";
import StashpadPlugin from "../../src/main";
import { offerLockAgain } from "../../src/locked-along";
import { setNotifySink } from "../../src/notify";
import { lockNotes } from "../../src/readable/lock-notes";
import { StructureSnapshotStore } from "../../src/structure-snapshot";
import { bringBack, canRedo, followIds } from "../../src/undo-lock";
import { UndoRefused } from "../../src/undo-stack";
import { StashpadView } from "../../src/view";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const K = crypto.getRandomValues(new Uint8Array(32)), none = (): undefined => undefined;
const note = (id: string, parent: string | null, text = id): string => `---\nid: "${id}"\nparent: ${parent}\n---\n${text}\n`;
const said: string[] = [];
setNotifySink({ show: (m: any) => { said.push(m.message); return null; } } as any);

const world = () => {
  const f = fakeApp(), app = f.app as any; for (const d of ["S", "S/archive", "S/trash", "Elsewhere"]) f.mkdirs(d);
  f.putText("S/Home.md", note("__root__", null));
  f.putText("S/up.md", note("upup", "__root__")); f.putText("S/a-aaaa.md", note("aaaa", "upup", "mine")); f.putText("S/k-kkkk.md", note("kkkk", "aaaa", "my kid")); f.putText("S/b-bbbb.md", note("bbbb", "upup"));
  app.metadataCache.getFileCache = (q: any) => (f.files.has(q.path) && q.path.endsWith(".md") ? { frontmatter: f.fm(q.path) } : null);
  app.metadataCache.on = app.vault.on = () => ({}); app.workspace.iterateAllLeaves = none;
  const x: any = Object.create(StashpadPlugin.prototype), undo: any[] = [], prevs: string[] = [], shown: any[] = [];
  const own = {
    app, settings: { lockedSubtrees: [], folderEncPrefs: { S: {} }, writeRecoveryLinks: false, reEncryptWatch: [] },
    notifications: { show: (m: any) => { shown.push(m); return null; } }, secureFolderOf: () => null, secureOrConvertingFolderOf: () => null, isArchiveFolder: () => false, refreshOpenViewsForFolder: none, newLog: () => ({ append: async () => undefined }),
    ensureFolderUnlocked: async () => new Uint8Array(K), pendingEncBlobs: new Set(), goneEncBlobs: new Set(), stillReadable: { add: none }, lockRecords: { add: none }, replies: { wentAway: none, unlocked: none }, saveSettings: async () => undefined,
    encryption: { isConfigured: () => true, hasFolderKey: () => true, isFolderUnlocked: () => true, recheckFolderKeyOnDisk: async () => true, whenKeysReady: async () => undefined, folderKeyEntry: () => ({ keyId: "k" }), folderPathByKeyId: () => "S" },
    findOrphanedCompanions: () => [], isFileObscured: () => false, noteTitleIn: () => "a", reEncryptDisplayTitle: () => "a", restoringTrash: new Set(), parentHereIn: () => async () => true, stashpadFolderTest: () => (d: string) => d === "S", splitCopyHasTwin: async () => false,
    structureStore: new StructureSnapshotStore(app), history: undefined, putHistory: undefined, watchReEncrypt: none, unwatchReEncrypt: none, reEncryptWatching: () => [], foldContainerForTrashBlob: () => null,
    archiveEncryptFor: () => true, everyStashpad: () => ["S"], historySweep: { lockedFiles: { all: async () => [] } }, getUndoStack: () => ({ push: (u: any) => undo.push(u) }),
  };
  for (const [k, value] of Object.entries(own)) Object.defineProperty(x, k, { value, writable: true, configurable: true });
  Object.defineProperty(x, "links", { value: { wentAway: none, cameBack: none, clear: async () => undefined, settled: async () => undefined } });
  const lock = x.lockNoteSubtree; Object.defineProperty(x, "lockNoteSubtree", { value: (d: string, id: string, prev: string | null, o: any) => { prevs.push(`${id.slice(0, 4)}<${prev ?? ""}`); return lock.call(x, d, id, prev, o); } });
  const nodes: Record<string, any> = { upup: { id: "upup", parent: "__root__" }, aaaa: { id: "aaaa", parent: "upup" }, bbbb: { id: "bbbb", parent: "upup" } };
  const v: any = Object.create(StashpadView.prototype), two = [nodes.aaaa, nodes.bbbb];
  let along: any = { folder: "S", items: [] };
  Object.assign(v, { plugin: x, noteFolder: "S", app, tree: { get: (id: string) => nodes[id], rebuild: none, getChildren: () => [] }, order: { getOrder: () => ["aaaa", "bbbb"] }, log: { append: async () => undefined }, pick: { moveOn: none }, render: none, nonePicked: () => false, getActionTargets: () => two, takeLockedAlong: async () => along, countDescendants: () => 0, pushUndo: (_f: string, u: any) => { undo.push(u); } });
  const go = async (way: "undo" | "redo"): Promise<string> => { try { await undo.at(-1)[way](); return "done"; } catch (q) { return q instanceof UndoRefused ? `refused: ${q.message}` : String((q as Error).stack); } };
  const md = (): string[] => [...f.files.keys()].filter((p) => p.endsWith(".md") && !/Home|up\.md/.test(p)).map((p) => `${p.split("/").slice(0, -1).join("/")}:${String(f.fm(p).id).replace(/-.{4}-Imported/, "+")}`).sort();
  const blobs = (): string[] => [...f.files.keys()].filter((p) => p.endsWith(".stashenc")).sort();
  const blobOf = (id: string): string => blobs().find((b) => JSON.parse(f.text(b.replace("stashenc", "stashmeta"))!).rootId === id)!;
  return { f, x, v, two, undo, prevs, shown, go, md, blobs, blobOf, along: (a: any) => { along = a; } };
};
type W = ReturnType<typeof world>;

const routes: [string, boolean, (w: W) => Promise<unknown>][] = [
  ["lock", true, (w) => w.v.cmdLockSelection()],
  ["archive", false, (w) => w.v.archiveSources(w.two, "S/archive")],
  ["encrypted delete", false, (w) => w.v.secureDeleteSources(w.two)],
  ["the readable list", true, async (w) => { w.f.putText("S/.stashpad/order.json", "{}"); await lockNotes(w.x, [{ path: "S/a-aaaa.md", id: "aaaa" }, { path: "S/b-bbbb.md", id: "bbbb" }]); }],
  ["lock again", true, async (w) => {
    await offerLockAgain(w.x, { folder: "S", items: [{ rootId: "bbbb", title: "b", prevSibling: "aaaa", ids: ["bbbb"] }, { rootId: "aaaa", title: "a", prevSibling: null, ids: ["aaaa", "kkkk"] }] } as any, "S", "S");
    w.shown.at(-1).actions[0].onClick(); for (let i = 0; i < 200 && !w.undo.length; i++) await new Promise((r) => setTimeout(r, 2));
  }],
];
const run = async (): Promise<void> => {
  const ALL = ["S:aaaa", "S:bbbb", "S:kkkk"];
  for (const [what, , act] of routes) {
    { // 1. Another note has its id when it comes back.
      const w = world(); await act(w); said.length = 0;
      __eq([w.md(), w.blobs().length, w.undo.length], [[], 2, 1], `${what}: both are away`);
      const other = note("aaaa", "__root__", "somebody else's  \n"), kid = note("kkkk", "aaaa", "her kid");
      w.f.putText("S/other.md", other); w.f.putText("S/otherkid.md", kid);
      __eq([await w.go("undo"), w.md()], ["done", [...ALL.slice(0, 1), "S:aaaa+", "S:bbbb", "S:kkkk", "S:kkkk+"]], `${what}: it came back as another note`);
      w.prevs.length = 0;
      __eq([await w.go("redo"), w.md(), w.f.text("S/other.md"), w.f.text("S/otherkid.md"), w.blobs().length], ["done", ["S:aaaa", "S:kkkk"], other, kid, 2], `${what}: the Redo takes the note that came back, not the other one`);
      if (what === "lock" || what === "lock again") __eq(w.prevs.find((p) => p.startsWith("bbbb"))?.endsWith("-Imported"), true, `${what}: and the place after it is after that one`);
      __eq([await w.go("undo"), w.md().length, await w.go("redo"), w.md(), w.f.text("S/other.md") === other], ["done", 5, "done", ["S:aaaa", "S:kkkk"], true], `${what}: again and again`);
      __eq(said, [], `${what}: nothing to say`);
    }
    { // 2. Everything was brought back by hand.
      const w = world(); await act(w); said.length = 0;
      for (const id of ["aaaa", "bbbb"]) { const b = w.blobOf(id); __eq(what === "encrypted delete" ? await w.x.restoreDeletedAt(b, { silent: true }) : await w.x.unlockBundleAt(b, { silent: true }), true, "by hand"); }
      const now = w.md();
      __eq([await w.go("undo"), await w.go("redo"), w.md(), w.blobs(), said], ["done", "done", now, [], []], `${what}: nothing left to undo or redo, and nothing is said`);
    }
    { // 3. The locked files were moved or deleted.
      const w = world(); await act(w); said.length = 0;
      const a = w.blobOf("aaaa"), b = w.blobOf("bbbb"); for (const p of [a, a.replace("stashenc", "stashmeta")]) { w.f.files.set(p.replace(/^.*\//, "Elsewhere/"), w.f.files.get(p)!); w.f.files.delete(p); }
      __eq([await w.go("undo"), w.md(), said.splice(0)], ["done", ["S:bbbb"], ["A note wasn't brought back: its file isn't where Stashpad had put it. It was moved, renamed or deleted since."]], `${what}: said, and it counts as done`);
      __eq([await w.go("redo"), w.md(), await w.go("undo"), said.splice(0)], ["done", [], "done", []], `${what}: the rest goes on, and it isn't said again`);
      const w2 = world(); await act(w2); said.length = 0; for (const p of [...w2.f.files.keys()]) if (/stash(enc|meta)$/.test(p)) w2.f.files.delete(p);
      __eq([await w2.go("undo"), said.length, said[0]?.startsWith("2 notes weren't")], ["done", 1, true], `${what}: one message for two`); void b;
    }
  }
  for (const [what, , act] of routes) if (what !== "encrypted delete") { // 0.712.2: unlocked by hand, and somewhere else by now.
    const away = async (): Promise<W> => { const w = world(); w.f.mkdirs("S/Ideas"); await act(w); for (const id of ["aaaa", "bbbb"]) await w.x.unlockBundleAt(w.blobOf(id), { silent: true }); return w; };
    const w = await away(); await w.x.lockNoteSubtree("S", "upup", null, { silent: true, leaveElsewhere: true }); said.length = 0;
    await w.go("undo"); __eq(said.filter((m) => m.includes("brought back")), [], `${what}: locked with the note above it: it isn't said to be gone`);
    const v = await away(); for (const p of [...v.f.files.keys()]) if (/S\/[ab]-(aaaa|bbbb)/.test(p)) { v.f.putText(p.replace("S/", "S/Ideas/"), v.f.text(p)!); v.f.files.delete(p); } said.length = 0;
    __eq([await v.go("undo"), said], ["done", []], `${what}: moved to a plain subfolder: nothing is said`);
  }
  { // But a locked file that only has another name by now is still said.
    const w = world(); await routes[0][2](w); said.length = 0; const b = w.blobOf("aaaa"); for (const p of [b, b.replace("stashenc", "stashmeta")]) { w.f.files.set(p.replace("S/", "S/renamed-"), w.f.files.get(p)!); w.f.files.delete(p); }
    __eq([await w.go("undo"), said.length], ["done", 1], "renamed in its folder: said");
  }
  { // 1, for a note above that is locked since, and locked notes that went along.
    for (const [what, , act] of routes.slice(1, 3)) {
      const w = world(); w.along({ folder: "S", items: [{ rootId: "kkkk", title: "k", prevSibling: null, ids: ["kkkk"] }] }); await act(w);
      const other = note("aaaa", "__root__"), kid = note("kkkk", "aaaa", "her kid"); w.f.putText("S/other.md", other); w.f.putText("S/otherkid.md", kid);
      __eq([await w.go("undo"), w.md(), w.blobs().length], ["done", ["S:aaaa", "S:aaaa+", "S:bbbb", "S:kkkk"], 1], `${what}: the note that was locked under it is locked again, under its new id`);
      __eq([w.f.text("S/otherkid.md"), w.f.text("S/other.md")], [kid, other], `${what}: not the other one`);
      // The other note is locked by its owner: that has nothing to do with this Redo.
      await w.x.lockNoteSubtree("S", "aaaa", null, { silent: true, leaveElsewhere: true }); said.length = 0;
      __eq([await w.go("redo"), said], ["done", []], `${what}: the other note being locked doesn't stop it`);
    }
  }
  { // The moved file is said on the next Undo when a first one was refused.
    const w = world(); await routes[1][2](w); said.length = 0; for (const p of [...w.f.files.keys()]) if (p.startsWith(w.blobOf("aaaa")?.replace(".stashenc", ".") ?? "-")) w.f.files.delete(p);
    await w.x.lockNoteSubtree("S", "upup", null, { silent: true, leaveElsewhere: true });
    __eq([(await w.go("undo")).startsWith("refused"), said.splice(0).length, (await w.x.unlockBundleAt(w.blobOf("upup"), { silent: true })), await w.go("undo"), said.length], [true, 1, true, "done", 1], "refused first: said once it's done");
  }
  for (const [what, , act] of routes) { // An id that can't be known: no Redo, on every route.
    const w = world(); await act(w); for (const k of ["unlockBundleAtResult", "restoreDeletedAtResult"]) { const had = w.x[k]; Object.defineProperty(w.x, k, { value: async (...a: unknown[]) => ({ ...(await had.apply(w.x, a)), idRemap: {} }) }); }
    __eq([await w.go("undo"), (await w.go("redo")).startsWith("refused: Nothing was redone"), w.md()], ["done", true, ALL], `${what}: not known which one, so nothing is taken`);
  }
  { // The ordinary delete, with its trash emptied.
    const w = world(); await w.v.plaintextDeleteToStashpadTrash(w.two); said.length = 0;
    for (const p of [...w.f.files.keys()]) if (/stash(pack|meta)$/.test(p)) w.f.files.delete(p);
    __eq([w.md(), await w.go("undo"), said.length, await w.go("redo")], [[], "done", 1, "done"], "an emptied trash: said");
  }
  { // The pieces.
    const app = world().f.app, items: any = [{ rootId: "aaaa", blob: null }, { rootId: "bbbb", blob: "S/x.stashenc", prevSibling: "aaaa", ids: ["bbbb", "aaaa"] }];
    followIds(items, { aaaa: "zz" } as any); __eq(items.map((i: any) => [i.rootId, i.prevSibling, i.ids]), [["zz", undefined, undefined], ["bbbb", "zz", ["bbbb", "zz"]]], "followed");
    app.vault.adapter.exists = async () => true;
    await bringBack(app, items, async () => ({ ok: true, idRemap: {} }));
    let msg = ""; try { canRedo(items); } catch (e) { msg = (e as UndoRefused).unsaid ? (e as Error).message : ""; }
    __eq([msg.startsWith("Nothing was redone"), canRedo([]), canRedo([{ rootId: "a", blob: null } as any])], [true, false, true], "an id that isn't known: the Redo refuses");
  }
};
await run();
