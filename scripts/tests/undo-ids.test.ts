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
import { deleteLockedBundleWithUndo } from "../../src/locked-menu";
import { goesBy } from "../../src/undo-follow";
import { bringBack, canRedo, followIds, sayGone } from "../../src/undo-lock";
import { type UndoAction, UndoRefused, UndoStack } from "../../src/undo-stack";
import { LockedFiles } from "../../src/locked-files";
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
  const x: any = Object.create(StashpadPlugin.prototype), undo: any[] = [], prevs: string[] = [], shown: any[] = [], stack = new UndoStack(), push = (u: any): void => { undo.push(u); stack.push(u); };
  const own = {
    app, settings: { lockedSubtrees: [], folderEncPrefs: { S: {} }, writeRecoveryLinks: false, reEncryptWatch: [] },
    notifications: { show: (m: any) => { shown.push(m); return null; } }, secureFolderOf: () => null, secureOrConvertingFolderOf: () => null, isArchiveFolder: () => false, refreshOpenViewsForFolder: none, newLog: () => ({ append: async () => undefined }),
    ensureFolderUnlocked: async () => new Uint8Array(K), pendingEncBlobs: new Set(), goneEncBlobs: new Set(), stillReadable: { add: none }, lockRecords: { add: none }, replies: { wentAway: none, unlocked: none }, saveSettings: async () => undefined,
    encryption: { isConfigured: () => true, hasFolderKey: () => true, isFolderUnlocked: () => true, recheckFolderKeyOnDisk: async () => true, whenKeysReady: async () => undefined, folderKeyEntry: () => ({ keyId: "k" }), folderPathByKeyId: () => "S" },
    findOrphanedCompanions: () => [], isFileObscured: () => false, noteTitleIn: () => "a", reEncryptDisplayTitle: () => "a", restoringTrash: new Set(), parentHereIn: () => async () => true, stashpadFolderTest: () => (d: string) => d === "S", splitCopyHasTwin: async () => false,
    structureStore: new StructureSnapshotStore(app), history: undefined, putHistory: undefined, watchReEncrypt: none, unwatchReEncrypt: none, reEncryptWatching: () => [], foldContainerForTrashBlob: () => null,
    archiveEncryptFor: () => true, everyStashpad: () => ["S"], historySweep: { lockedFiles: new LockedFiles(app) }, undoStacks: new Map([["S", stack]]), getUndoStack: () => ({ push }),
  };
  for (const [k, value] of Object.entries(own)) Object.defineProperty(x, k, { value, writable: true, configurable: true });
  Object.defineProperty(x, "links", { value: { wentAway: none, cameBack: none, clear: async () => undefined, settled: async () => undefined } });
  const lock = x.lockNoteSubtree; Object.defineProperty(x, "lockNoteSubtree", { value: (d: string, id: string, prev: string | null, o: any) => { prevs.push(`${id.slice(0, 4)}<${prev ?? ""}`); return lock.call(x, d, id, prev, o); } });
  const nodes: Record<string, any> = { upup: { id: "upup", parent: "__root__" }, aaaa: { id: "aaaa", parent: "upup" }, bbbb: { id: "bbbb", parent: "upup" } };
  const v: any = Object.create(StashpadView.prototype), two = [nodes.aaaa, nodes.bbbb];
  let along: any = { folder: "S", items: [] };
  Object.assign(v, { plugin: x, noteFolder: "S", app, tree: { get: (id: string) => nodes[id], rebuild: none, getChildren: () => [] }, order: { getOrder: () => ["aaaa", "bbbb"] }, log: { append: async () => undefined }, pick: { moveOn: none }, render: none, nonePicked: () => false, getActionTargets: () => two, takeLockedAlong: async () => along, countDescendants: () => 0, pushUndo: (_f: string, u: any) => push(u) });
  const go = async (way: "undo" | "redo"): Promise<string> => { try { await undo.at(-1)[way](); return "done"; } catch (q) { return q instanceof UndoRefused ? `refused: ${q.message}` : String((q as Error).stack); } };
  const md = (): string[] => [...f.files.keys()].filter((p) => p.endsWith(".md") && !/Home|up\.md/.test(p)).map((p) => `${p.split("/").slice(0, -1).join("/")}:${String(f.fm(p).id).replace(/-.{4}-Imported/, "+")}`).sort();
  const blobs = (): string[] => [...f.files.keys()].filter((p) => p.endsWith(".stashenc")).sort();
  const blobOf = (id: string): string => blobs().find((b) => JSON.parse(f.text(b.replace("stashenc", "stashmeta"))!).rootId === id)!;
  /** As the keys do it: whatever is newest on the folder's list. */
  const press = async (way: "undo" | "redo"): Promise<string> => { try { return (await stack[way]())?.label ?? "nothing"; } catch (q) { return q instanceof UndoRefused ? `refused: ${q.message}` : String((q as Error).stack); } };
  /** Each note's parent, by its text; a new id ends in "+". */
  const under = (): Record<string, string> => Object.fromEntries([...f.files.keys()].filter((p) => p.endsWith(".md") && !/Home|up\.md/.test(p)).map((p) => [f.text(p)!.split("---\n")[2].trim(), String(f.fm(p).parent).replace(/-.{4}-Imported/, "+")]).sort());
  return { f, x, v, two, undo, prevs, stack, press, under, shown, go, md, blobs, blobOf, along: (a: any) => { along = a; } };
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
  // 0.713.0: what the older steps of the list are about has a new id.
  for (const [what, del] of [["encrypted delete", "secureDeleteSources"], ["plain delete", "plaintextDeleteToStashpadTrash"]] as const) {
    const w = world(), other = note("aaaa", "__root__", "hers"); w.two.pop();
    let pin = "aaaa"; w.stack.push({ label: "pin", undo: async () => undefined, redo: async () => undefined, follow: (m) => { pin = m.get(pin) ?? pin; } });
    w.v.pushUnlockUndo("S", "aaaa", null); await w.v[del](w.two); w.f.putText("S/other.md", other);
    await w.press("undo"); __eq(w.md(), ["S:aaaa", "S:aaaa+", "S:bbbb", "S:kkkk"], `${what}: back under a new id`);
    // 0.713.6: the steps before it are stopped: whether they mean this note or the other can't be told for sure.
    const now = w.md(), tries: string[] = []; for (let i = 0; i < 4; i++) tries.push((await w.press("undo")).slice(0, 8));
    __eq([tries, w.md(), pin, w.f.text("S/other.md") === other], [["refused:", "refused:", "refused:", "refused:"], now, "aaaa", true], `${what}: the steps before it change neither note`);
  }
  for (const del of ["secureDeleteSources", "plaintextDeleteToStashpadTrash"]) { // A note deleted on its own, and then the one above it.
    const w = world(), kid = { id: "kkkk", parent: "aaaa" }; w.two.pop();
    await w.v[del]([kid]); await w.v[del](w.two); w.f.putText("S/other.md", note("aaaa", "__root__", "hers"));
    await w.press("undo"); await w.press("undo");
    __eq(w.under(), { bbbb: "upup", hers: "__root__", mine: "upup", "my kid": "aaaa+" }, `${del}: it comes back under its own note`);
  }
  { // 0.713.6: an Undo that did part of it: its Redo doesn't take the other note.
    const w = world(); await w.v.cmdLockSelection(); const b = w.blobOf("aaaa"), had = w.x.unlockBundleAtResult;
    w.stack.push({ label: "x", undo: async () => undefined }); await w.stack.undo();
    Object.defineProperty(w.x, "unlockBundleAtResult", { value: (p: string, o: any) => (p === b ? had.call(w.x, p, o) : Promise.resolve({ ok: false, idRemap: {} })), configurable: true });
    __eq((await w.press("undo")).startsWith("refused"), true, "one is still locked"); Object.defineProperty(w.x, "unlockBundleAtResult", { value: had, configurable: true });
    const kept = w.f.text("S/a-aaaa.md")!; w.f.files.delete("S/a-aaaa.md"); w.f.putText("S/other.md", note("aaaa", "__root__", "hers")); await w.v.secureDeleteSources([{ id: "aaaa", parent: "__root__" }]); w.f.putText("S/a-aaaa.md", kept);
    await w.press("undo"); const before = w.under(); const locked = w.blobs(); for (let i = 0; i < 3; i++) await w.press("undo");
    __eq([before.hers, w.under().hers, w.under().mine], ["__root__", "__root__", "upup"], "both are here");
    await w.press("redo"); __eq([w.under().hers, w.under().mine], [undefined, "upup"], "its own delete can be redone");
    for (let i = 0; i < 3; i++) await w.press("redo"); __eq([w.under().mine, w.blobs().filter((x) => !x.includes("trash") && !locked.includes(x))], ["upup", []], "nothing else was locked");
  }
  for (const marks of [true, false]) { // Locked on its own, and then the one above it; opened by hand.
    const w = world(); await w.x.lockNoteSubtree("S", "kkkk", null, { silent: true });
    const kid = w.blobOf("kkkk"), side = kid.replace("stashenc", "stashmeta"), read = (p: string): any => JSON.parse(w.f.text(p)!);
    if (!marks) { const { mark: _m, ...old } = read(side); w.f.putText(side, JSON.stringify(old)); }
    await w.x.lockNoteSubtree("S", "aaaa", null, { silent: true });
    w.f.putText("S/other.md", note("aaaa", "__root__", "hers")); w.f.putText("S/hk.md", note("hhhh", "aaaa", "her kid"));
    await w.x.lockNoteSubtree("S", "hhhh", null, { silent: true });
    const r = await w.x.unlockBundleAtResult(w.blobOf("aaaa"), { silent: true }), mine = r.idRemap.aaaa;
    const reg = (b: string): any => w.x.settings.lockedSubtrees.find((e: any) => e.blob === b);
    __eq([mine !== "aaaa", read(side).parentId === mine, reg(kid).parentId === mine, read(w.blobOf("hhhh").replace("stashenc", "stashmeta")).parentId, reg(w.blobOf("hhhh")).parentId], [true, true, true, "aaaa", "aaaa"], `the locked note goes along, the other one's doesn't (marks: ${marks})`);
    await w.x.unlockBundleAtResult(kid, { silent: true }); await w.x.unlockBundleAtResult(w.blobOf("hhhh"), { silent: true });
    __eq(w.under(), { bbbb: "upup", "her kid": "aaaa", hers: "__root__", mine: "upup", "my kid": "aaaa+" }, `and each opens under its own note (marks: ${marks})`);
  }
  for (const del of ["secureDeleteSources", "plaintextDeleteToStashpadTrash"]) { // 0.713.1: what's left to redo, when it was made after the note was unlocked again.
    const w = world(), other = note("aaaa", "__root__", "hers"); w.two.pop();
    await w.v.cmdLockSelection(); const r = await w.x.unlockBundleAtResult(w.blobOf("aaaa"), { silent: true }); w.v.pushUnlockUndo("S", r.rootId, null);
    await w.v[del](w.two); await w.press("undo"); await w.press("undo"); w.f.putText("S/other.md", other);
    __eq([(await w.press("undo")).startsWith("Lock"), w.md(), (await w.press("redo")).startsWith("Lock")], [true, ["S:aaaa", "S:aaaa+", "S:bbbb", "S:kkkk"], true], `${del}: locked, unlocked, deleted, and undone to the lock`);
    const rest = []; for (let i = 0; i < 4; i++) rest.push((await w.press("redo")).slice(0, 8));
    __eq([rest, w.f.text("S/other.md") === other, w.blobs().length], [["refused:", "refused:", "refused:", "refused:"], true, 1], `${del}: the rest is stopped, not done to the other note`);
  }
  { // Locked again on its own while the note above it was locked.
    const w = world(), L = (id: string) => w.x.lockNoteSubtree("S", id, null, { silent: true }), U = (id: string) => w.x.unlockBundleAtResult(w.blobOf(id), { silent: true });
    await L("kkkk"); w.two.pop(); await w.v.cmdLockSelection(); await U("kkkk"); await L("kkkk");
    w.f.putText("S/other.md", note("aaaa", "__root__", "hers")); await w.press("undo"); await U("kkkk");
    __eq(w.under(), { bbbb: "upup", hers: "__root__", mine: "upup", "my kid": "aaaa+" }, "locked again under a locked note: it goes along too");
  }
  { // 0.713.2: a step that goes by id, and by path when that isn't found.
    const w = world(), hits: unknown[] = [], rows = [{ id: "aaaa", path: "S/a-aaaa.md" }]; w.two.pop();
    w.stack.push({ label: "Color", ...goesBy(rows, "id"), undo: async () => { hits.push(rows[0].id.startsWith("aaaa-"), w.v.fileForNote(rows[0].id, rows[0].path)); } });
    await w.v.cmdLockSelection(); w.f.putText("S/a-aaaa.md", note("aaaa", "__root__", "hers")); await w.press("undo"); await w.press("undo");
    __eq(hits, [], "stopped: it can't get at the other note at its old path");
  }
  { // 0.713.2: "Lock again" in the folder the notes were archived to is on the list of the one they came from.
    const w = world(); w.f.mkdirs("D"); w.f.putText("D/c-cccc.md", note("cccc", "__root__", "my c")); let ran = 0;
    w.stack.push({ label: "Archive", undo: async () => { ran++; } });
    await offerLockAgain(w.x, { folder: "D", items: [{ rootId: "cccc", title: "c", prevSibling: null, ids: ["cccc"] }] } as any, "D", "S");
    w.shown.at(-1).actions[0].onClick(); for (let i = 0; i < 300 && !w.undo.length; i++) await new Promise((r) => setTimeout(r, 2));
    w.f.putText("D/c-cccc.md", note("cccc", "__root__", "hers")); await w.press("undo");
    __eq([(await w.press("undo")).startsWith("refused"), ran], [true, 0], "another folder's list is told too");
  }
  { // 0.713.3: so is the list of the folder it comes back in, when it isn't the one running.
    const w = world(), d = new UndoStack(); w.f.mkdirs("D"); w.f.putText("D/c-cccc.md", note("cccc", "__root__", "my c")); w.x.undoStacks.set("D", d); let ran = 0;
    d.push({ label: "other", ids: () => ["zzzz"], undo: async () => { ran++; } }); d.push({ label: "Unlock note", ids: () => ["cccc"], undo: async () => { ran += 10; } });
    await offerLockAgain(w.x, { folder: "D", items: [{ rootId: "cccc", title: "c", prevSibling: null, ids: ["cccc"] }] } as any, "D", "S");
    w.shown.at(-1).actions[0].onClick(); for (let i = 0; i < 300 && !w.undo.length; i++) await new Promise((r) => setTimeout(r, 2));
    w.f.putText("D/c-cccc.md", note("cccc", "__root__", "hers")); await w.press("undo");
    const tries: string[] = []; for (let i = 0; i < 3; i++) { try { tries.push((await d.undo())?.label ?? ""); } catch (q) { tries.push((q as Error).name); } }
    __eq([tries, ran], [["UndoRefused", "UndoRefused", "other"], 1], "stopped, and set aside the second time; a step about another note goes on");
  }
  { // 0.713.4: opened by hand in D: a step on another list that reaches D is stopped (a move there), one that doesn't isn't.
    const w = world(), d = new UndoStack(), ran: string[] = []; w.f.mkdirs("D"); w.f.putText("D/c-cccc.md", note("cccc", "__root__", "my c")); w.x.undoStacks.set("D", d);
    const step = (label: string, o: object): void => w.stack.push({ label, undo: async () => { ran.push(label); }, ...o });
    step("plain", {}); step("by id", { ids: () => ["cccc"] }); step("other id", { ids: () => ["zzzz"], folders: ["D"] }); step("move", { folders: ["/D/"] });
    await w.x.lockNoteSubtree("D", "cccc", null, { silent: true }); w.f.putText("D/hers.md", note("cccc", "__root__", "hers")); await w.x.unlockBundleAtResult(w.blobOf("cccc"), { silent: true });
    const tries: string[] = []; for (let i = 0; i < 6; i++) tries.push((await w.press("undo")).slice(0, 8));
    __eq([tries, ran], [["refused:", "refused:", "other id", "refused:", "refused:", "plain"], ["other id", "plain"]], "steps that reach there");
  }
  for (const del of ["secureDeleteSources", "plaintextDeleteToStashpadTrash"]) { // 0.713.5: the OTHER note comes back under a new id, after mine was opened by hand.
    const w = world(); w.two.pop(); w.v.pushUnlockUndo("S", "aaaa", null); await w.v.cmdLockSelection(); const b = w.blobOf("aaaa");
    w.f.putText("S/other.md", note("aaaa", "__root__", "hers")); await w.v[del](w.two); await w.x.unlockBundleAtResult(b, { silent: true });
    await w.press("undo"); __eq([w.under().mine, w.under().hers], ["upup", "__root__"], "both are here");
    for (let i = 0; i < 4; i++) __eq((await w.press("undo")).startsWith("refused"), true, "the steps before could mean either");
    __eq([w.under().mine, w.under().hers], ["upup", "__root__"], "neither was locked");
  }
  for (const del of ["secureDeleteSources", "plaintextDeleteToStashpadTrash"]) for (const back of ["the button", "a move"]) { // 0.713.6: mine came back in a way the list knows nothing of, and then the other note does.
    const w = world(); w.two.pop(); w.v.pushUnlockUndo("S", "aaaa", null); const mine = w.f.text("S/a-aaaa.md")!; let here = false;
    if (back === "the button") w.stack.push({ label: "Delete", ids: () => ["aaaa"], away: () => (here ? [] : ["aaaa"]), follow: () => undefined, undo: async () => undefined });
    else w.stack.push({ label: "Move", folders: ["D"], undo: async () => undefined });
    w.f.files.delete("S/a-aaaa.md"); w.f.putText("S/other.md", note("aaaa", "__root__", "hers")); await w.v[del](w.two); here = true; w.f.putText("S/a-aaaa.md", mine);
    await w.press("undo"); const both = w.under(); for (let i = 0; i < 5; i++) await w.press("undo");
    __eq([both.hers, w.under(), w.blobs().filter((b) => !b.includes("trash"))], ["__root__", both, []], `${del}, back by ${back}: neither is locked`);
  }
  { // 0.713.5: a plain subfolder's notes are on the list of the Stashpad they're in.
    const w = world(); let ran = 0; w.f.mkdirs("S/Ideas"); w.f.putText("S/Ideas/c-cccc.md", note("cccc", "__root__", "my c")); w.stack.push({ label: "React", undo: async () => { ran++; } });
    await w.x.lockNoteSubtree("S/Ideas", "cccc", null, { silent: true }); w.f.putText("S/Ideas/hers.md", note("cccc", "__root__", "hers")); await w.x.unlockBundleAtResult(w.blobOf("cccc"), { silent: true });
    __eq([(await w.press("undo")).startsWith("refused"), ran], [true, 0], "stopped too");
  }
  { // 0.713.5: a locked copy in another Stashpad says nothing about the note here.
    const w = world(); w.two.pop(); await w.v.cmdLockSelection(); await w.x.unlockBundleAtResult(w.blobOf("aaaa"), { silent: true });
    w.f.mkdirs("S2"); w.f.putText("S2/a-aaaa.md", note("aaaa", "__root__", "copy")); await w.x.lockNoteSubtree("S2", "aaaa", null, { silent: true }); said.length = 0;
    await w.press("undo"); __eq(said, [], "it's back, and nothing says it isn't");
  }
  { // 0.713.3: opened by hand under a new id: the steps before it can't be about the other note.
    const w = world(); let ran = 0; w.two.pop(); w.stack.push({ label: "Color", ids: () => ["aaaa"], follow: () => undefined, undo: async () => { ran++; } });
    await w.x.lockNoteSubtree("S", "aaaa", null, { silent: true }); w.f.putText("S/other.md", note("aaaa", "__root__", "hers")); await w.x.unlockBundleAtResult(w.blobOf("aaaa"), { silent: true });
    __eq([(await w.press("undo")).startsWith("refused"), ran], [true, 0], "a manual unlock stops them too");
  }
  { // 0.713.3: a locked note deleted from its menu, put back after the note above it has a new id.
    const w = world(); await w.x.lockNoteSubtree("S", "kkkk", null, { silent: true }); const b = w.blobOf("kkkk");
    await deleteLockedBundleWithUndo(w.x.app, w.x, { blob: b, folder: "S", count: 1 } as any, none); w.two.pop(); await w.v.cmdLockSelection();
    w.f.putText("S/other.md", note("aaaa", "__root__", "hers")); await w.press("undo"); __eq(await w.press("undo"), "Delete encrypted note", "put back");
    await w.x.unlockBundleAtResult(w.blobOf("kkkk"), { silent: true }); __eq([w.under()["my kid"], w.under().mine], ["aaaa+", "upup"], "it's under its own note");
  }
  { // Only the locked file was renamed, not what's beside it.
    const w = world(); w.two.pop(); await w.v.cmdLockSelection(); const b = w.blobOf("aaaa"); w.f.files.set("S/renamed.stashenc", w.f.files.get(b)!); w.f.files.delete(b);
    w.f.putText("S/other.md", note("aaaa", "__root__", "hers")); said.length = 0; await w.press("undo"); __eq(said.length, 1, "renamed without its sidecar: said");
  }
  { // A Redo that doesn't unlock isn't done.
    const w = world(); w.v.pushUnlockUndo("S", "aaaa", null); await w.press("undo");
    const had = w.x.unlockBundleAtResult; Object.defineProperty(w.x, "unlockBundleAtResult", { value: async () => ({ ok: false, idRemap: {} }), configurable: true });
    __eq([(await w.press("redo")).startsWith("refused: A note is still locked"), w.stack.canRedo(), w.blobs().length], [true, true, 1], "still locked: said, and it stays on the list");
    Object.defineProperty(w.x, "unlockBundleAtResult", { value: had, configurable: true });
    __eq([await w.press("redo"), w.blobs().length], ["Unlock note", 0], "and works the next time");
  }
  { // Its file has another name, and another note has its id.
    const w = world(); await w.x.lockNoteSubtree("S", "aaaa", null, { silent: true }); w.f.putText("S/other.md", note("aaaa", "__root__", "hers")); said.length = 0;
    await sayGone(w.x, "S", [{ rootId: "aaaa" as any, blob: "S/old-name.stashenc" }]); __eq(said.length, 1, "still locked: said");
  }
  { // The list itself.
    const s = new UndoStack(), got: string[] = [], m = new Map([["a", "a2"]]), e = (label: string, o: Partial<UndoAction> = {}): void => s.push({ label, undo: async () => { got.push(label); }, redo: async () => { got.push(`re-${label}`); }, ...o });
    const f = (label: string) => ({ away: () => ["z"], follow: (r: ReadonlyMap<string, string>) => { got.push(`${label}:${[...r.keys()].join()}`); } });
    await s.cameBackAs(m); e("can't tell"); e("other", { ids: () => ["b"] }); e("about a", { ids: () => ["a"] }); e("follows", f("follows")); e("run", { undo: () => s.cameBackAs(m), redo: () => s.cameBackAs(m) });
    const step = async (way: "undo" | "redo"): Promise<string> => { try { return (await s[way]())!.label; } catch (q) { return (q as UndoRefused).setAside ? "set aside" : (q as UndoRefused).unsaid ? "refused" : "?"; } };
    __eq([await step("undo"), await step("undo"), await step("undo"), await step("undo"), await step("undo"), await step("undo"), got], ["run", "follows", "refused", "set aside", "other", "refused", ["follows:a", "follows", "other"]], "each goes by the new id, or is stopped");
    const t = new UndoStack(); got.length = 0;
    t.push({ label: "older", undo: async () => undefined, ...f("older") }); t.push({ label: "has its own a away", undo: async () => undefined, ...f("away"), away: () => ["a"] }); t.push({ label: "newer", undo: async () => undefined, ...f("newer") });
    t.push({ label: "run", undo: () => t.cameBackAs(m), redo: () => t.cameBackAs(m) }); t.push({ label: "later", undo: async () => undefined, redo: async () => undefined, ...f("later") });
    await t.undo(); await t.undo(); __eq(got.splice(0), ["newer:a"], "an Undo: not past one that has another note of that id away, and not what is left to redo");
    await t.redo(); __eq(got, ["newer:a", "later:a"], "a Redo: what is left to redo too");
    let why = ""; try { await t.redo(); } catch (q) { why = (q as Error).message; } __eq(why.length > 0, true, "but one an Undo left to redo can mean either note: stopped");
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
