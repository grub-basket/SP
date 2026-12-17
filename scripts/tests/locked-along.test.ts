// RL-5 (0.686.0): which locked notes go along with a note, and that nothing
// happens when the password isn't given or one of them won't open.
(globalThis as any).window ??= globalThis;
import { companionMoves, idsUnder, lockedAt } from "../../src/locked-along-rules";
import { alongRunning, anyLocked, finishAlong, undoAlong, lockedUnder, offerLockAgain, relockAlong, unlockAlong } from "../../src/locked-along";
import { liveVault } from "./live-vault";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const n = (id: string, parent: string | null): any => ({ id, parent });
const nodes = [n("a", null), n("b", "a"), n("c", "b"), n("d", null), n("x", "y"), n("y", "x")];
__eq([...idsUnder(nodes, ["a"])].sort(), ["a", "b", "c"], "a note and everything under it");
__eq([...idsUnder(nodes, ["x"])].sort(), ["x", "y"], "a parent loop ends");
__eq([...idsUnder(nodes, ["a", "b"])].sort(), ["a", "b", "c"], "two roots, one under the other");
__eq(lockedAt([{ blob: "1", parentId: "c", title: "", prevSibling: null }, { blob: "2", parentId: "d", title: "", prevSibling: null }, { blob: "3", parentId: null, title: "", prevSibling: null }], new Set(["a", "b", "c"])).map((e) => e.blob), ["1"], "only those under them");
__eq(companionMoves("A/x.md", "B/y-1.md", ["edtz", " "]), [{ from: "A/x.md.edtz", to: "B/y-1.md.edtz" }, { from: "A/x.edtz", to: "B/y-1.edtz" }], "a note's history file goes where the note goes");

const v = liveVault();
const note = (id: string, parent: string): string => `---\nid: ${id}\nparent: ${parent}\n---\nbody`;
v.put("F/a.md", note("aaaa", "__root__")); v.put("F/b.md", note("bbbb", "aaaa")); v.put("F/d.md", note("dddd", "__root__"));
for (const b of ["one", "two", "top"]) v.put(`F/${b}.stashenc`, "x");
v.put("F/synced.stashenc", "x"); v.put("F/synced.stashmeta", JSON.stringify({ rootId: "ssss", parentId: "dddd", title: "S" }));
const calls: string[] = [];
let password = true, opens = (_: string): boolean => true;
const pl: any = {
  app: v.app, links: { clear: async () => undefined },
  settings: { lockedSubtrees: [
    { folder: "F", blob: "F/one.stashenc", title: "", rootId: "1111", parentId: "aaaa" },
    { folder: "F", blob: "F/two.stashenc", title: "T", rootId: "2222", parentId: "bbbb" },
    { folder: "F", blob: "F/top.stashenc", title: "Top", rootId: "3333", parentId: "__root__" },
    { folder: "F", blob: "F/gone.stashenc", title: "Gone", rootId: "4444", parentId: "aaaa" },
  ] },
  ensureFolderUnlocked: async () => (password ? new Uint8Array(1) : null),
  unlockBundleAtResult: async (blob: string) => {
    calls.push(`open ${blob}`);
    const e = pl.settings.lockedSubtrees.find((x: any) => x.blob === blob);
    if (!opens(blob)) return { ok: false, rootId: null, idRemap: {} };
    pl.settings.lockedSubtrees = pl.settings.lockedSubtrees.filter((x: any) => x !== e);
    v.put(`F/${e.rootId}.md`, note(e.rootId, e.parentId));
    return { ok: true, rootId: e.rootId, idRemap: {} };
  },
  idsInFolder: async () => new Set(["1111", "2222"]),
  lockNoteSubtree: async (_f: string, id: string, _p: unknown, o: any) => { calls.push(`lock ${id}${o.hideTitle ? " hidden" : ""}`); return { blobPath: `F/${id}.stashenc` }; },
};
await (async () => {
  const blobs = async (roots: string[], direct = false): Promise<string[]> => (await lockedUnder(pl, "F/", roots as any, direct)).map((e) => e.blob).sort();
  __eq(await blobs(["aaaa"]), ["F/one.stashenc", "F/two.stashenc"], "at any depth; one whose file is gone doesn't count");
  __eq(await blobs(["aaaa"], true), ["F/one.stashenc"], "a merge: only those right under it");
  __eq(await blobs(["dddd"]), ["F/synced.stashenc"], "one locked on another device, known by its sidecar");
  __eq((await unlockAlong(pl, "G", ["aaaa"] as any, "moved"))?.items, [], "nothing locked in the folder: go ahead");

  password = false;
  __eq([await unlockAlong(pl, "F", ["aaaa"] as any, "moved"), calls], [null, []], "no password: stop, nothing opened");
  password = true;
  opens = (b) => b !== "F/two.stashenc";
  const before = pl.settings.lockedSubtrees;
  __eq([await unlockAlong(pl, "F", ["aaaa"] as any, "moved"), calls.splice(0)], [null, ["open F/one.stashenc", "open F/two.stashenc", "lock 1111 hidden"]], "one won't open: stop, and the other is locked again with its name still hidden");
  pl.settings.lockedSubtrees = before; opens = () => true;

  const got = await unlockAlong(pl, "F", ["aaaa"] as any, "moved");
  __eq(got?.items.map((i) => i.rootId), ["1111", "2222"], "both opened");
  calls.length = 0;
  __eq([alongRunning("F"), await unlockAlong(pl, "F", ["aaaa"] as any, "deleted")], [true, null], "a second press while the first is still at it does nothing, with nothing locked left to see");
  __eq([await relockAlong(pl, got!), calls.splice(0)], [{ put: [{ rootId: "2222", blob: "F/2222.stashenc" }, { rootId: "1111", blob: "F/1111.stashenc" }], left: 0 }, ["lock 2222", "lock 1111 hidden"]], "locked again, the last one opened first");
  __eq([alongRunning("F"), (await unlockAlong(pl, "F", ["aaaa"] as any, "deleted"))?.items], [false, []], "and afterwards the folder is free");
  pl.idsInFolder = async () => new Set(["1111"]);
  __eq([(await relockAlong(pl, got!)).left, calls.splice(0)], [0, ["lock 1111 hidden"]], "one that left the folder isn't touched");
})();
// 0.686.4: a note that is itself the top of a locked file counts; one whose file is gone doesn't.
__eq([await anyLocked({ ...pl, settings: { lockedSubtrees: [{ folder: "F", blob: "F/top.stashenc", rootId: "3333" }, { folder: "F", blob: "F/gone.stashenc", rootId: "4444" }] } } as any, "F/", ["3333", "4444", "5555"] as any)], [1], "locked itself");
// 0.686.6: and one further down in a locked file, by the ids beside it.
{
  v.put("H/up.stashenc", "x"); v.put("H/up.stashmeta", JSON.stringify({ rootId: "top1", ids: ["top1", "deep2"] }));
  const q: any = { ...pl, settings: { lockedSubtrees: [{ folder: "H", blob: "H/up.stashenc", rootId: "top1" }] } };
  __eq([await anyLocked(q, "H", ["deep2"] as any), await anyLocked(q, "H", ["other"] as any), await anyLocked(q, "F", ["deep2"] as any)], [1, 0, 0], "locked inside another");
}
// 0.686.3: an Undo holds the folder too, and frees it when it fails.
{
  const t: any = { folder: "U", items: [{ rootId: "1", title: "", prevSibling: null, ids: ["1"] }] };
  let during = false;
  await undoAlong(t, async () => { during = alongRunning("U"); throw new Error("x"); }).catch(() => {});
  __eq([during, alongRunning("U")], [true, false], "busy during the Undo, free after it failed");
  const h: any = { ...t, folder: "F", held: true };
  let ran = false;
  await finishAlong(h, async () => { ran = true; throw new Error("x"); }).catch(() => {});
  __eq([ran, h.held], [true, false], "freed when the last part of an action fails");
}
// 0.711.3: the Undo of "Lock again" when one was unlocked by hand, and a note inside another.
{
  const w = liveVault(), undo: any[] = [], said: any[] = [], did: string[] = []; let opens = true;
  const here = new Set(["1111", "2222"]), blob = (id: string): string => `F/${id}.stashenc`;
  const q: any = {
    app: w.app, links: { clear: async () => undefined }, settings: { lockedSubtrees: [] }, saveSettings: async () => undefined, encryption: { recheckFolderKeyOnDisk: async () => true }, reEncryptWatching: () => [], watchReEncrypt: () => undefined,
    notifications: { show: (m: any) => { said.push(m); } }, refreshOpenViewsForFolder: () => undefined, getUndoStack: () => ({ push: (u: any) => undo.push(u) }), idsInFolder: async () => new Set(here),
    lockNoteSubtree: async (_d: string, id: string) => { did.push(`lock ${id}`); here.delete(id); w.put(blob(id), "x"); return { blobPath: blob(id) }; },
    unlockBundleAtResult: async (b: string) => { const id = b.slice(2, 6); did.push(`open ${id}`); if (!opens || !(await w.app.vault.adapter.exists(b))) return { ok: false, idRemap: {} }; await w.app.vault.adapter.remove(b); here.add(id); return { ok: true, idRemap: { [id]: id } }; },
  };
  await offerLockAgain(q, { folder: "F", items: ["1111", "2222"].map((rootId) => ({ rootId, title: "t", prevSibling: null, ids: [rootId] })) } as any, "F", "F");
  said[0].actions[0].onClick(); for (let i = 0; i < 60; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 20));
  const go = async (way: "undo" | "redo"): Promise<unknown> => { did.length = 0; let r = "done"; try { await undo[0][way](); } catch { r = "refused"; } return [r, ...did]; };
  await q.unlockBundleAtResult(blob("1111")); opens = false;
  __eq(await go("undo"), ["refused", "open 2222"], "only the one still locked is tried"); opens = true;
  __eq([await go("undo"), await go("redo"), [...here], await go("undo")], [["done", "open 2222"], ["done", "lock 2222"], ["1111"], ["done", "open 2222"]], "done, and the Redo leaves the other alone");
}
