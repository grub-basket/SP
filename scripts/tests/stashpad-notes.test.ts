/* 0.710.0: notes in plain subfolders of a Stashpad folder: which Stashpad they
 * belong to, and that a lock, a move or an unlock never leaves one behind unsaid. */
(globalThis as any).window ??= globalThis;
if (!(globalThis as any).window.localStorage) Object.defineProperty((globalThis as any).window, "localStorage", { value: { getItem: () => null }, configurable: true });
import { fakeApp } from "./fake-app";
import { liveVault } from "./live-vault";
import StashpadPlugin from "../../src/main";
import { collectTasks } from "../../src/task-collect";
import { foldStashpadFolder } from "../../src/folder-fold";
import { splitNoteOut } from "../../src/folder-split";
import { setNotifySink } from "../../src/notify";
import { UndoRefused } from "../../src/undo-stack";
import { Notice } from "obsidian";
import { encryptPendingFolder } from "../../src/folder-encryption-move";
import { LockedFiles } from "../../src/locked-files";
import { parentIsIn } from "../../src/parent-here";
import { lockNotes } from "../../src/readable/lock-notes";
import { ReEncryptScheduler } from "../../src/reencrypt-scheduler";
import { StashpadView } from "../../src/view";
import { inLockBatch } from "../../src/lock-batch";
import { relockAlong } from "../../src/locked-along";
import { belongsToStashpad, folderLockMessage, inSubfoldersMessage, notInCopyMessage, planFolderLock, reachIn, stashpadFolderOf, whereTheyAre } from "../../src/stashpad-notes";
import { FolderReader, NotesInSubfoldersError, collectSubtree, deleteEncryptSubtree, deletePlaintextSubtree, lockSubtree, readFolderSubtreeNodes, stoppedBySubfolders, unlockBundle } from "../../src/encryption-ops";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const K = crypto.getRandomValues(new Uint8Array(32));
const note = (id: string | number, parent: string, extra = ""): string => `---\nid: ${id}\nparent: ${parent}\n${extra}---\n${id}\n`;
const set = (...s: string[]): Set<string> => new Set(s);

// Whose notes they are.
const homes = set("S", "S/Own");
__eq(["S/a.md", "S/Ideas/a.md", "S/Ideas/Old/a.md", "S/_drafts/a.md", "S/Own/a.md", "S/Own/Sub/a.md", "S/_archive/a.md", "S/trash/a.md", "T/a.md", "Sx/a.md"].map((p) => belongsToStashpad("S/", p, homes)),
  [true, true, true, true, false, false, false, false, false, false], "its own and its plain subfolders', not a nested Stashpad's, reserved or others'");
const known = set("S", "S/Ideas", "S/Own", "Bare", "Bare/Sub");
__eq(["S", "S/Ideas", "S/Ideas/Old", "S/_drafts", "S/Own", "S/Own/Sub", "S/_archive/x", "Plain", "Bare/Sub"].map((d) => stashpadFolderOf(d, homes, known)),
  ["S", "S", "S", "S", "S/Own", "S/Own", null, null, "Bare/Sub"], "a subfolder that is listed but has no Home belongs to the Stashpad around it");
__eq(stashpadFolderOf("_P/Ideas", set("_P"), set("_P/Ideas")), null, "inside a Stashpad that's hidden from the lists: hidden too");

// Lock folder.
const n = (id: string, parent: string | null, path: string, nestedIn?: string): any => ({ id, parent, file: { path }, nestedIn });
const split = (nodes: any[]) => ({ own: nodes.filter((x) => !x.nestedIn), nested: nodes.filter((x) => x.nestedIn) });
const plan = (nodes: any[]): unknown => { const p = planFolderLock("S", split(nodes)); return [p.roots, p.away.map((x: any) => x.file.path), p.held.map((x: any) => x.id).sort()]; };
__eq(plan([n("__root__", null, "S/H.md"), n("a", "__root__", "S/a.md"), n("b", "a", "S/b.md"), n("c", null, "S/c.md")]), [["a", "c"], [], []], "no subfolders: every top note");
__eq(plan([n("a", "__root__", "S/a.md"), n("b", "a", "S/b.md"), n("x", "b", "S/I/x.md"), n("c", null, "S/c.md"), n("y", "x", "S/y.md")]), [["c"], ["S/I/x.md"], ["a", "b", "y"]], "a note in a subfolder keeps those above and under it readable, and only those");
__eq(plan([n("a", "__root__", "S/a.md"), n("a", "__root__", "S/I/a.md"), n("c", null, "S/c.md")]), [["c"], ["S/I/a.md"], ["a"]], "so does a second file with a note's id");
__eq(plan([n("x", "__root__", "S/I/x.md"), n("c", null, "S/c.md")]), [["c"], ["S/I/x.md"], []], "a top note that is in a subfolder itself");

// 0.710.1: and what a Stashpad of its own inside the folder holds under its notes.
const O = "S/Own";
__eq(plan([n("a", null, "S/a.md"), n("b", "a", "S/b.md"), n("o", "b", "S/Own/o.md", O), n("c", null, "S/c.md"), n("e", "q", "S/e.md"), n("q", "__root__", "S/Own/q.md", O), n("z", "__root__", "S/Own/z.md", O)]),
  [["c"], ["S/Own/o.md", "S/Own/q.md"], ["a", "b", "e"]], "those under one of its notes, and above one, keep it readable; the rest of that Stashpad isn't named");
const reach = (nodes: any[], ...ids: string[]): unknown => { const r = reachIn("S", split(nodes))(ids); return [r.taken, r.nested, r.copies].map((l) => l.map((x: any) => x.file.path)); };
__eq(reach([n("a", null, "S/a.md"), n("o", "a", "S/Own/o.md", O), n("p", "o", "S/Own/p.md", O), n("h", "p", "S/h.md")], "a"), [["S/a.md"], ["S/Own/o.md", "S/Own/p.md"], []], "under it, however deep");
__eq(reach([n("a", null, "S/a.md"), n("b", "a", "S/b.md"), n("a", null, "S/Own/a.md", O), n("b", "a", "S/Own/b.md", O)], "a"), [["S/a.md", "S/b.md"], [], []], "a whole copy of the notes there is that Stashpad's");
__eq(reach([n("a", "b", "S/a.md"), n("b", "a", "S/b.md"), n("o", "b", "S/Own/o.md", O)], "a"), [["S/a.md", "S/b.md"], ["S/Own/o.md"], []], "a loop of parents ends");
__eq(reach([n("a", null, "S/I/a.md"), n("a", null, "S/a.md"), n("o", null, "S/Own/o.md", O)], "a", "o", "gone"), [["S/a.md"], ["S/Own/o.md"], ["S/I/a.md"]], "second files, and one picked there");

// The words.
const e = (title: string, path: string) => ({ title, path });
__eq(whereTheyAre("S", [e("A", "S/I/a.md"), e("", "S/I/J/b.md"), e("C", "S/I/c.md"), e("D", "S/I/d.md")]), "“A” in “I”, a note in “I/J”, “C” in “I” and 1 more", "named, a covered one not");
__eq(inSubfoldersMessage("P/S", [e("A", "P/S/I/a.md")], "lock", "under"), "Nothing was locked: a note under this one is in a subfolder: “A” in “I”. Unlocking would put it right in “S” instead. Move it there first, then try again.", "lock");
__eq(inSubfoldersMessage("S", [e("R", "S/I/r.md")], "delete", "itself").startsWith("Nothing was deleted: this note is in a subfolder"), true, "delete");
__eq(inSubfoldersMessage("S", [e("R", "S/I/r.md")], "archive", "picked").startsWith("Nothing was archived: one of these notes (with those under them) is in a subfolder"), true, "several picked, archive");
__eq(inSubfoldersMessage("S", [e("C", "S/Own/c.md")], "lock", "nested"), "Nothing was locked: a note under what you picked is in a subfolder that is a Stashpad of its own: “C” in “Own”. It would stay readable. Open that Stashpad and move it into “S” first, then try again.", "a nested Stashpad's");
__eq(inSubfoldersMessage("S", [e("C", "S/Own/c.md")], "move", "nestedItself"), "Nothing was moved: this note is in a subfolder that is a Stashpad of its own: “C” in “Own”. Open that Stashpad and do it there.", "picked there");
__eq(inSubfoldersMessage("S", [e("C", "S/I/c.md")], "move", "copy"), "Nothing was moved: a second file with the same id is in a subfolder: “C” in “I”. It would stay behind. Move it out of “S”, or remove it, then try again.", "a move with a second file");
__eq([notInCopyMessage("S", [], []), notInCopyMessage("S", [e("C", "S/Own/c.md")], [e("D", "S/I/d.md"), e("E", "S/I/e.md")])], ["", " Not in it: “C” in “Own”, which is in a Stashpad of its own. 2 second files with the same id aren't in it: “D” in “I” and “E” in “I”."], "a copy");
__eq(folderLockMessage("S", [e("A", "S/I/a.md")], 1), "A note in subfolders of “S” can't be locked from here and stays readable: “A” in “I”. So does a note in “S” that has one under it or above it. To lock them, move the notes from the subfolders into “S”.", "lock folder");

await (async () => {
  const vault = () => {
    const f = fakeApp();
    f.mkdirs("S/Ideas"); f.mkdirs("S/Own"); f.mkdirs("S/_archive");
    f.putText("S/Home.md", note("__root__", "null"));
    f.putText("S/a.md", note("aaaa", "__root__")); f.putText("S/b.md", note("bbbb", "aaaa")); f.putText("S/z.md", note("zzzz", "__root__"));
    f.putText("S/Ideas/c.md", note(123456, "bbbb"));
    f.putText("S/Own/Home.md", note("__root__", "null")); f.putText("S/Own/o.md", note("oooo", "__root__"));
    f.putText("S/_archive/old.md", note("xxxx", "aaaa"));
    return f;
  };
  const all = (f: any): string => JSON.stringify([...f.files.entries()].map(([p, b]: any) => [p, new TextDecoder().decode(b)]).sort());
  const tries = async (p: () => Promise<unknown>): Promise<unknown> => { try { await p(); return "done"; } catch (x) { return x instanceof NotesInSubfoldersError ? [x.kind, x.notes.map((k) => k.file.path)] : String(x); } };
  {
    const f = vault();
    __eq((await readFolderSubtreeNodes(f.app, "S")).map((x) => x.file.path).sort(), ["S/Home.md", "S/Ideas/c.md", "S/a.md", "S/b.md", "S/z.md"], "read: the plain subfolder's, not the nested Stashpad's or the archive's");
    __eq((await readFolderSubtreeNodes(f.app, "S", "folder")).length, 4, "or only the folder's own");
    __eq((await collectSubtree(f.app, "S", "aaaa" as any))!.descendants.map((x) => x.id), ["bbbb", "123456"], "a note with all under it");
    const was = all(f);
    __eq(await tries(() => lockSubtree(f.app, "S", "aaaa" as any, K)), ["under", ["S/Ideas/c.md"]], "lock: refused, naming the one in the subfolder");
    __eq(await tries(() => lockSubtree(f.app, "S", "123456" as any, K)), ["itself", ["S/Ideas/c.md"]], "lock of that note itself");
    __eq(await tries(() => (deletePlaintextSubtree as any)(f.app, "S", "aaaa", "2026-12-16T00:00:00Z", "S/_archive")), ["under", ["S/Ideas/c.md"]], "delete to Stashpad's trash");
    const stop = async (...ids: string[]) => { const s = await stoppedBySubfolders(new FolderReader(f.app, "S"), ids as any, { bundle: true }); return s && [s.kind, s.notes.map((k) => k.file.path)]; };
    __eq([await stop("zzzz"), await stop("zzzz", "aaaa"), await stop("aaaa")], [null, ["picked", ["S/Ideas/c.md"]], ["under", ["S/Ideas/c.md"]]], "several notes: asked for all of them before the first");
    f.putText("S/Ideas/z.md", note("zzzz", "__root__"));
    __eq(await tries(() => lockSubtree(f.app, "S", "zzzz" as any, K)), ["copy", ["S/Ideas/z.md"]], "a readable second file of it");
    await f.app.vault.adapter.remove("S/Ideas/z.md");
    __eq(all(f), was, "and nothing was written or removed");
    await lockSubtree(f.app, "S", "bbbb" as any, K, null, false, undefined, [], { leaveElsewhere: true });
    __eq([f.files.has("S/b.md"), f.files.has("S/Ideas/c.md")], [false, true], "putting an earlier lock back leaves it, as that lock did");
  }
  { // A locked note whose parent is in a subfolder comes back under it.
    const f = vault();
    f.putText("S/d.md", note("dddd", "123456")); f.putText("S/e.md", note("eeee", "oooo"));
    const was = ["d", "e", "z"].map((x) => f.text(`S/${x}.md`));
    for (const id of ["dddd", "eeee", "zzzz"]) {
      const r = await lockSubtree(f.app, "S", id as any, K);
      __eq([r.noteCount, f.files.has(r.blobPath)], [1, true], `${id}: locked`);
      await unlockBundle(f.app, r.blobPath, K, new Set<any>(["__root__", "aaaa", "bbbb"]), undefined, undefined, { parentHere: (p) => parentIsIn(f.app, new LockedFiles(f.app), "S", p, [], r.blobPath) });
    }
    __eq(String(f.fm("S/d.md").parent), "123456", "unlock: still under its parent in the subfolder");
    __eq(f.fm("S/e.md").parent, "oooo", "and under one in a Stashpad inside it, as the list shows it (0.711.2)");
    __eq(["d", "e", "z"].map((x) => f.text(`S/${x}.md`)).map((t) => t!.replace(/^import_date: .*\n/m, "").replace('"123456"', "123456")), was, "and all are as before but for the date they came back");
  }

  // Pins and tasks of a subfolder are its Stashpad's.
  const v = liveVault();
  v.put("S/H.md", note("__root__", "null")); v.put("S/a.md", note("aaaa", "__root__", "pinned: true\n"));
  v.put("S/Ideas/i.md", note("iiii", "__root__", "pinned: true\ntask: true\n")); v.put("S/Ideas/a copy.md", note("aaaa", "__root__", "pinned: true\n"));
  v.put("S/_drafts/d.md", note("dddd", "iiii", "pinned: true\ntask: true\n"));
  v.put("S/Own/H.md", note("__root__", "null")); v.put("S/Own/o.md", note("oooo", "__root__", "pinned: true\ntask: true\n"));
  v.put("S/trash/t.md", note("tttt", "__root__", "pinned: true\ntask: true\n"));
  v.put("Loose/l.md", note("llll", "__root__", "pinned: true\ntask: true\n"));
  const pl: any = Object.create(StashpadPlugin.prototype);
  for (const [k, value] of Object.entries({ app: v.app, settings: {}, sidebarPinOverride: new Map(), discoverStashpadFolders: () => ["S", "S/Ideas", "S/Own"] })) Object.defineProperty(pl, k, { value, writable: true });
  __eq(pl.listPinnedNotes().map((p: any) => `${p.folder}:${p.id}:${p.file.path}`).sort(), ["S/Own:oooo:S/Own/o.md", "S:aaaa:S/a.md", "S:dddd:S/_drafts/d.md", "S:iiii:S/Ideas/i.md"], "pins: under the Stashpad whose list shows them, one row per note");
  __eq(collectTasks(v.app, pl).map((t) => `${t.folder}:${t.id}`).sort(), ["S/Own:oooo", "S:dddd", "S:iiii"], "tasks: the same");
  __eq(pl.notesByStashpad().get("S").map((x: any) => x.path), ["S/H.md", "S/a.md", "S/Ideas/i.md", "S/Ideas/a copy.md", "S/_drafts/d.md"], "its own notes first");
  const went: string[] = [], told: string[] = [];
  setNotifySink({ show: (m: any) => { told.push(m.message); return null; } } as any);
  pl.revealNoteByRef = async (folder: string, id: string) => { went.push(`${folder}:${id}`); };
  for (const p of ["S/Ideas/i.md", "S/Own/o.md", "S/Ideas/a copy.md"]) await pl.revealNoteInStashpad(v.file(p));
  __eq(went, ["S:iiii", "S/Own:oooo", "S:aaaa"], "opening one opens that Stashpad, with that note; a second file never makes its subfolder a Stashpad");
  __eq(told, ["“a copy” in “Ideas” has the same id as “a” in “S”, so that one is shown."], "and it says which one is shown");

  // ---- 0.710.1 (review of 0.710.0) ----
  const said: string[] = [];
  setNotifySink({ show: (m: any) => { said.push(m.message ?? m); return null; } } as any);
  const plugin = (f: any): any => {
    const x: any = Object.create(StashpadPlugin.prototype);
    f.app.metadataCache.getFileCache = (q: any) => { try { return { frontmatter: f.fm(q.path) }; } catch { return null; } };
    f.app.vault.modify = (q: any, s: string) => f.app.vault.adapter.write(q.path, s);
    for (const [k, value] of Object.entries({ app: f.app, links: { clear: async () => undefined, wentAway: () => undefined, cameBack: () => undefined, settled: async () => undefined }, notifications: { show: (m: any) => { said.push(m.message); return null; } }, settings: { lockedSubtrees: [], folderEncPrefs: {} }, secureFolderOf: () => null, isArchiveFolder: () => false, refreshOpenViewsForFolder: () => undefined })) Object.defineProperty(x, k, { value, writable: true });
    return x;
  };
  const take = (): string[] => said.splice(0).map((m) => m.split(". ")[0]);
  const NESTED = "a note under what you picked is in a subfolder that is a Stashpad of its own: “c” in “Ideas”";
  { // HIGH: a child in a subfolder that has its own Home.
    const f = fakeApp(); f.mkdirs("T");
    f.putText("S/H.md", note("__root__", "null")); f.putText("S/a.md", note("aaaa", "__root__")); f.putText("S/b.md", note("bbbb", "aaaa")); f.putText("S/z.md", note("zzzz", "__root__"));
    f.putText("S/Ideas/H.md", note("__root__", "null")); f.putText("S/Ideas/c.md", note(123456, "bbbb"));
    const x = plugin(f), was = all(f);
    for (const [what, go] of [
      ["lock", () => lockSubtree(f.app, "S", "aaaa" as any, K)], ["plain delete", () => (deletePlaintextSubtree as any)(f.app, "S", "aaaa", "2026-12-16T00:00:00Z", "S/trash")],
      ["secure delete", () => deleteEncryptSubtree(f.app, "S", "bbbb" as any, K, "2026-12-16T00:00:00Z")],
    ] as const) __eq(await tries(go), ["nested", ["S/Ideas/c.md"]], `${what}: refused, naming the note in the nested Stashpad`);
    __eq(await tries(() => lockSubtree(f.app, "S", "123456" as any, K)), ["nestedItself", ["S/Ideas/c.md"]], "lock of that one from the outer list");
    __eq([await x.crossFolderPaste("S", ["aaaa"], "T", "__root__", "cut"), take()], [null, [`Nothing was moved: ${NESTED}`]], "a move is refused");
    __eq([await splitNoteOut(x, "S", "bbbb" as any, "New"), take()], [null, [`Nothing was split out: ${NESTED}`]], "Split out, with the note right under the one split");
    x.heldMarkerPrefs = () => ({});
    __eq([await foldStashpadFolder(x, "S", "T"), take()], [null, ["Nothing was merged: a note under this folder's notes is in a subfolder that is a Stashpad of its own: “c” in “Ideas”"]], "a merge");
    __eq([all(f) === was, f.dirs.has("New")], [true, false], "none of them wrote anything");
    // Cutting into this folder's composer takes everything under them, and so does its Redo.
    __eq([await x.stopForSubfolders("S", ["aaaa"], "move", { nestedToo: true }), take()], [false, []], "a cut into this folder's composer goes on");
    const cut = ["S/a.md", "S/b.md", "S/Ideas/c.md"].map((p) => ({ id: String(f.fm(p).id), text: f.text(p)! }));
    __eq([await x.cutSubtreeChangedSince("S", ["aaaa"], cut), await x.cutSubtreeChangedSince("S", ["aaaa"], cut.slice(0, 2))], [{ added: 0, edited: 0 }, { added: 1, edited: 0 }], "its Redo knows the one in the nested Stashpad was cut too");
    const trash: string[] = [];
    f.putText("S/h.md", note("hhhh", "123456"));
    __eq((await x.cutSubtreeChangedSince("S", ["aaaa"], cut)).added, 1, "also a note here under the one in the nested Stashpad");
    (f.app as any).fileManager = { trashFile: async (q: any) => { trash.push(q.path); return true; } };
    await x.trashSubtrees("S", ["aaaa"], { keepAttachments: true, nestedToo: true });
    __eq(trash.sort(), ["S/Ideas/c.md", "S/a.md", "S/b.md", "S/h.md"], "and trashes them again");
    f.files.delete("S/h.md");
    f.putText("S/Ideas copy/H.md", note("__root__", "null")); f.putText("S/Ideas copy/c.md", note(123456, "bbbb"));
    __eq([await x.stopForSubfolders("S", ["aaaa"], "move", { nestedToo: true }), take().length, (await x.cutSubtreeChangedSince("S", ["aaaa"], cut)).added], [true, 1, 1], "a second file of one there stops it, and its Redo");
    f.files.delete("S/Ideas copy/H.md"); f.files.delete("S/Ideas copy/c.md");
    const copy = await x.crossFolderPaste("S", ["aaaa"], "T", "__root__", "copy");
    __eq([copy.noteCount, copy.notCopied], [2, " Not in it: “c” in “Ideas”, which is in a Stashpad of its own."], "a copy goes on, and says what isn't in it");
    const into = await x.crossFolderPaste("S", ["bbbb"], "S/Ideas", "__root__", "cut");
    __eq([into?.noteCount, f.fm("S/Ideas/c.md").parent, f.fm("S/Ideas/b.md").id, take()], [1, "bbbb", "bbbb", []], "moving the parent into that Stashpad brings them together");
    await lockSubtree(f.app, "S", "aaaa" as any, K);
    __eq(f.files.has("S/a.md"), false, "then nothing stops the rest");
  }
  { // MEDIUM 1 and LOW 3: a second file with the id in a plain subfolder.
    const f = fakeApp(); f.mkdirs("T");
    f.putText("S/H.md", note("__root__", "null")); f.putText("S/a.md", note("aaaa", "__root__")); f.putText("S/c.md", note("cccc", "aaaa")); f.putText("S/Ideas/c2.md", note("cccc", "aaaa", "x: edited\n"));
    f.putText("S/d.md", note("dddd", "__root__")); f.putText("S/Ideas/d2.md", note("dddd", "__root__")); f.putText("S/Ideas/k.md", note("kkkk", "dddd"));
    const x = plugin(f), was = all(f);
    x.heldMarkerPrefs = () => ({});
    __eq([await x.stopForSubfolders("S", ["aaaa"], "delete", { tip: " TIP" }), said.splice(0).some((m) => m.includes("TIP"))], [true, false], "no tip about a command that only takes the file shown");
    const second = (p: string): string => `a second file with the same id is in a subfolder: “${p}” in “Ideas”`;
    __eq([await x.crossFolderPaste("S", ["aaaa"], "T", "__root__", "cut"), take()], [null, [`Nothing was moved: ${second("c2")}`]], "a move");
    __eq([await splitNoteOut(x, "S", "aaaa" as any, "New"), take()], [null, [`Nothing was split out: ${second("c2")}`]], "Split out");
    __eq([await foldStashpadFolder(x, "S", "T"), take().length], [null, 1], "a merge");
    __eq([await x.crossFolderPaste("S", ["dddd"], "S/Ideas", "__root__", "cut"), take()], [null, [`Nothing was moved: ${second("d2")}`]], "a move into the folder that holds the second file");
    __eq(all(f), was, "none of them wrote anything");
    __eq((await x.crossFolderPaste("S", ["aaaa"], "T", "__root__", "copy"))?.notCopied, " A second file with the same id isn't in it: “c2” in “Ideas”.", "a copy says so");
    __eq((await x.cutSubtreeChangedSince("S", ["aaaa"], [{ id: "aaaa", text: f.text("S/a.md") }, { id: "cccc", text: f.text("S/c.md") }])).added, 1, "a cut finished later counts it as new, so deletes nothing");
  }
  { // MEDIUM 2: one read per action, and none of what can't matter.
    const f = fakeApp(), a = f.app as any;
    f.putText("S/H.md", note("__root__", "null"));
    for (let i = 0; i < 10; i++) { f.putText(`S/a${i}.md`, note(`aaa${i}`, "__root__")); f.putText(`S/b${i}.md`, note(`bbb${i}`, `aaa${i}`)); }
    for (let i = 0; i < 5000; i++) f.putText(`S/Big/${i}.md`, "plain\n");
    const parsed = new Map<string, any>();
    const index = (p: string): void => { const q = a.vault.getAbstractFileByPath(p); const has = f.text(p)!.startsWith("---"); parsed.set(p, { mtime: q.stat.mtime, size: q.stat.size, cache: has ? { frontmatter: f.fm(p) } : {} }); };
    for (const p of f.files.keys()) index(p);
    a.metadataCache.getFileInfo = (p: string) => parsed.get(p);
    a.metadataCache.getFileCache = (q: any) => parsed.get(q.path)?.cache ?? null;
    const reads: string[] = [], read = a.vault.read;
    a.vault.read = (q: any) => { reads.push(q.path); return read(q); };
    const count = (): [number, number] => { const l = reads.splice(0); return [l.filter((p) => p.startsWith("S/Big/")).length, l.length]; };
    const del = (id: string, reader?: FolderReader) => deletePlaintextSubtree(f.app, "S", id as any, "2026-12-16T00:00:00Z", "S/trash", [], reader);
    const one = new FolderReader(f.app, "S");
    __eq(await stoppedBySubfolders(one, ["aaa0"] as any, { bundle: true }), null, "nothing stops it");
    __eq(count(), [0, 21], "the check reads the folder's own 21 notes, none of the 5,000 in the subfolder");
    await del("aaa0", one);
    __eq([...new Set(reads)].sort(), ["S/a0.md", "S/b0.md"], "the delete after it only reads what it takes");
    const each = count()[1]; // making and checking the bundle
    const many = new FolderReader(f.app, "S"), ids = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => `aaa${i}`);
    await stoppedBySubfolders(many, ids as any, { bundle: true });
    for (const id of ids.slice(0, 8)) await del(id, many);
    __eq(count(), [0, 19 + 8 * each], "and eight of them read the folder once");
    // Behind: an edit, an import or a sync the cache hasn't parsed.
    f.putText("S/Big/7.md", note("cccc", "bbb9"));
    __eq([await tries(() => del("aaa9", many)), count()], [["under", ["S/Big/7.md"]], [1, 1]], "a file changed since it was parsed is read, also between two notes of one action");
    parsed.get("S/Big/7.md").cache = null; parsed.get("S/Big/7.md").mtime = a.vault.getAbstractFileByPath("S/Big/7.md").stat.mtime; parsed.get("S/Big/7.md").size = a.vault.getAbstractFileByPath("S/Big/7.md").stat.size;
    __eq([await tries(() => del("aaa9")), count()[0]], [["under", ["S/Big/7.md"]], 1], "so is one it knows of but has nothing for");
    parsed.get("S/Big/7.md").cache = { sections: [{ type: "yaml" }] };
    __eq([await tries(() => del("aaa9")), count()[0]], [["under", ["S/Big/7.md"]], 1], "and one whose properties it couldn't make out");
    index("S/Big/7.md");
    __eq([await tries(() => del("aaa9")), count()[0]], [["under", ["S/Big/7.md"]], 0], "parsed again: known without a read");
    delete a.metadataCache.getFileInfo;
    await tries(() => del("aaa9"));
    __eq(count()[0], 5000, "an Obsidian that can't say when it parsed a file: every one is read");
  }
  { // LOW 2: a Redo that was refused.
    const f = fakeApp(), x = plugin(f), done: any[] = [];
    f.putText("S/H.md", note("__root__", "null")); f.putText("S/a.md", note("aaaa", "__root__")); f.mkdirs("S/Ideas");
    const v: any = Object.create(StashpadView.prototype);
    const along = { folder: "S", items: [] };
    Object.assign(x, { archiveEncryptFor: () => true, lockNoteSubtree: async () => lock, encryptDeleteSubtree: async () => lock && "S/trash/x", unlockBundleAtResult: async () => ({ ok: true, idRemap: { aaaa: "aaaa" } }) });
    Object.defineProperty(x, "encryption", { value: { isConfigured: () => true } });
    let lock: any = { blobPath: "S/x.stashenc" };
    const a = { id: "aaaa", parent: "__root__", children: [], file: f.app.vault.getAbstractFileByPath("S/a.md") };
    Object.assign(v, { plugin: x, noteFolder: "S", app: f.app, tree: { get: () => undefined, rebuild: () => undefined, getChildren: () => [] }, order: { getOrder: () => [] }, log: { append: async () => undefined }, pick: { moveOn: () => undefined }, render: () => undefined, nonePicked: () => false, getActionTargets: () => [a], takeLockedAlong: async () => along, withNotesAbove: () => [], countDescendants: () => 0, pushUndo: (_f: string, u: any) => { done.push(u); } });
    x.settings.lockedSubtrees = [];
    await v.cmdLockSelection(); await v.archiveSources([a], "S/archive"); await v.secureDeleteSources([a]);
    const redo = async (u: any): Promise<string> => { try { await u.redo(); return "done"; } catch (q) { return q instanceof UndoRefused ? "refused" : String(q); } };
    __eq([done.map((u) => u.label), [await redo(done[0]), await redo(done[1]), await redo(done[2])]], [["Lock 1 stash", "Archive (1)", "Secure delete (1)"], ["done", "done", "done"]], "a Redo that went through");
    lock = null;
    __eq([await redo(done[0]), await redo(done[1]), await redo(done[2])], ["refused", "refused", "refused"], "nothing locked, archived or deleted: refused, so it can be tried again");
    lock = { blobPath: "S/x.stashenc" }; f.putText("S/Ideas/b.md", note("bbbb", "aaaa")); take();
    __eq([await redo(done[0]), await redo(done[1]), await redo(done[2]), take().map((m) => m.split(":")[0])], ["refused", "refused", "refused", ["Nothing was locked", "Nothing was archived", "Nothing was deleted"]], "a note put in a subfolder under it since: said, and refused");
    // 0.711.2, 0.711.3: an Undo of two that brought back only one, and one of two that
    // was brought back by hand before it. The locked files are real, what's in them isn't.
    done.length = 0; f.files.delete("S/Ideas/b.md"); f.files.delete("S/a.md"); f.mkdirs("S/trash"); f.mkdirs("S/archive");
    let made = 0, stuck = ""; const calls: string[] = [], inIt = new Map<string, string>();
    const away = (id: string): string => { const b = `S/trash/${++made}.stashenc`; calls.push(`lock ${id}`); f.putText(b, "x"); f.putText(b.replace("stashenc", "stashmeta"), JSON.stringify({ rootId: id })); f.files.delete(`S/${id}.md`); inIt.set(b, id); return b; };
    const open = async (b: string): Promise<boolean> => { const id = inIt.get(b)!; calls.push(`open ${id}`); if (id === stuck || !f.files.has(b)) return false; f.files.delete(b); f.files.delete(b.replace("stashenc", "stashmeta")); f.putText(`S/${id}.md`, note(id, "__root__")); return true; };
    const result = async (b: string) => ({ ok: await open(b), idRemap: { [inIt.get(b)!]: inIt.get(b)! } });
    for (const [k, value] of Object.entries({ historySweep: { lockedFiles: { all: async () => [] } }, lockNoteSubtree: async (_d: string, id: string) => ({ blobPath: away(id) }), encryptDeleteSubtree: async (_d: string, id: string) => away(id), plaintextDeleteSubtree: async (_d: string, id: string) => away(id), unlockBundleAtResult: result, restoreDeletedAtResult: result, restoreDeletedAt: open })) Object.defineProperty(x, k, { value });
    const two = ["aaaa", "zzzz"].map((id) => ({ ...a, id })); v.getActionTargets = () => two;
    const acts: [string, () => Promise<void>][] = [["lock", () => v.cmdLockSelection()], ["archive", () => v.archiveSources(two, "S/archive")], ["encrypted delete", () => v.secureDeleteSources(two)], ["delete", () => v.plaintextDeleteToStashpadTrash(two)]];
    for (const [what, act] of acts) {
      const start = async (): Promise<(way: "undo" | "redo") => Promise<string[]>> => {
        for (const n of two) f.putText(`S/${n.id}.md`, note(n.id, "__root__")); done.length = 0; await act(); const u = done.pop()!;
        return async (way) => { calls.length = 0; let r = "done"; try { await u[way](); } catch (q) { r = q instanceof UndoRefused ? (q.unsaid ? "refused" : `said: ${q.message}`) : String(q); } return [r, ...calls.slice().sort()]; };
      };
      const blobOf = (id: string): string => [...inIt].reverse().find(([b, i]) => i === id && f.files.has(b))![0];
      let go = await start(); stuck = "zzzz";
      __eq([await go("undo"), await go("undo")], [["refused", "open aaaa", "open zzzz"], ["refused", "open zzzz"]], `${what}: not done while one stays, and only that one is tried again`);
      stuck = ""; __eq([await go("undo"), await go("redo"), await go("undo")], [["done", "open zzzz"], ["done", "lock aaaa", "lock zzzz"], ["done", "open aaaa", "open zzzz"]], `${what}: done once it's back, and the Redo has both`);
      go = await start(); await open(blobOf("aaaa"));
      __eq([await go("undo"), await go("redo"), f.files.has("S/aaaa.md"), await go("undo")], [["done", "open zzzz"], ["done", "lock zzzz"], true, ["done", "open zzzz"]], `${what}: one brought back by hand is left alone, by the Redo too`);
      go = await start(); const was = blobOf("aaaa"); await open(was); f.putText(was, "y"); f.putText(was.replace("stashenc", "stashmeta"), JSON.stringify({ rootId: "other" }));
      __eq([await go("undo"), f.files.has(was)], [["done", "open zzzz"], true], `${what}: nor is another note's file opened that has that name now`);
      go = await start(); const had = f.app.vault.adapter.exists; f.app.vault.adapter.exists = async (p: string) => { if (p.endsWith(".stashenc")) throw new Error("EIO"); return had(p); }; stuck = "zzzz";
      __eq(await go("undo"), ["refused", "open aaaa", "open zzzz"], `${what}: one that can't be checked is still there`);
      f.app.vault.adapter.exists = had; stuck = "";
      for (const p of [...f.files.keys()]) if (/stash(enc|meta)$/.test(p)) f.files.delete(p); // the next one starts clean
    }
    take();
  }

  // ---- 0.710.3: a lock that puts an earlier one back is never refused ----
  {
    const C = "“c” in “Ideas”", M = (what: string, stays = "A note under it stays", them = "it"): string => `A note in “S” is locked, but not everything that belongs to it. ${stays} readable: ${what}. To lock ${them} too, unlock the note in “S”, move what is in a subfolder next to it, and lock it again.`;
    const MANY = (stays: string, what: string, into = "“S”"): string => `Not everything is locked. ${stays} readable: ${what}. They're in a subfolder, or belong with a note that is. To lock them, move what is in a subfolder into ${into}. If the note above them is locked now, unlock that one first, and lock it again after.`;
    const shown: [string, number | undefined][] = [];
    setNotifySink({ show: (m: any) => { shown.push([m.message, m.duration]); return null; } } as any);
    const world = (own = false) => {
      const f = fakeApp(); f.mkdirs("S/Ideas");
      f.putText("S/Home.md", note("__root__", "null")); f.putText("S/a.md", note("aaaa", "__root__")); f.putText("S/b.md", note("bbbb", "aaaa"));
      f.putText("S/Ideas/c.md", note(123456, "bbbb")); if (own) f.putText("S/Ideas/Home.md", note("__root__", "null"));
      f.putText("S/z.md", note("zzzz", "__root__"));
      const x = plugin(f);
      Object.assign(f.app, { workspace: { getLeavesOfType: () => [], iterateAllLeaves: () => undefined } });
      const more = {
        ensureFolderUnlocked: async () => new Uint8Array(K), pendingEncBlobs: new Set(), goneEncBlobs: new Set(), stillReadable: { add: () => undefined }, encryptedAway: () => undefined, saveSettings: async () => undefined,
        encryption: { isConfigured: () => true, hasFolderKey: () => true, isFolderUnlocked: () => true, recheckFolderKeyOnDisk: async () => true, whenKeysReady: async () => undefined },
        findOrphanedCompanions: () => [], archivedPlainNotesIn: () => [], isFileObscured: () => false, noteTitleIn: () => "a", reEncryptDisplayTitle: () => "a",
      };
      for (const [k, value] of Object.entries(more)) Object.defineProperty(x, k, { value, writable: true });
      x.settings.reEncryptWatch = [{ folder: "S", rootId: "aaaa", title: "a", count: 2, via: "unlock", unlockedAt: "2026-12-16T00:00:00Z" }];
      const md = (): string[] => [...f.files.keys()].filter((k) => k.endsWith(".md") && !k.endsWith("Home.md")).sort();
      const unlock = async (): Promise<void> => { const b = [...f.files.keys()].find((k) => k.endsWith(".stashenc") && k.startsWith("S/a"))!; await unlockBundle(f.app, b, K, new Set<any>(["__root__"])); };
      return { f, x, md, unlock, shown: () => shown.splice(0) };
    };
    const LEFT = ["S/Ideas/c.md", "S/z.md"];
    for (const own of [false, true]) { // the lock itself, plain subfolder and nested Stashpad
      const w = world(own), r = await w.x.lockNoteSubtree("S", "aaaa", null, { silent: true, leaveElsewhere: true });
      __eq([r?.noteCount, w.md(), w.shown()], [2, LEFT, [[M(C), 0]]], "putting a lock back: what can go goes, the rest is named, until it's dismissed");
      await w.unlock(); w.f.putText("S/y.md", note("yyyy", "123456"));
      await w.x.lockNoteSubtree("S", "aaaa", null, { silent: true, leaveElsewhere: true });
      __eq([w.md(), w.shown()[0]?.[0]], [["S/Ideas/c.md", "S/y.md", "S/z.md"], M("“c” in “Ideas” and “y” in “S”", "2 notes under it stay", "them")], "also one in the folder, under the one in the subfolder");
      await w.x.lockNoteSubtree("S", "zzzz", null, { silent: true, leaveElsewhere: true });
      __eq([w.md().includes("S/z.md"), w.shown()], [false, []], "nothing left: nothing said");
      __eq([await world(own).x.lockNoteSubtree("S", "aaaa", null, { silent: true }), w.shown().map(([m, d]) => [m.split(":")[0], d])], [null, [["Nothing was locked", 15000]]], "a lock asked for now is still refused");
    }
    {
      const w = world(); w.f.files.delete("S/Ideas/c.md"); w.f.putText("S/Ideas/b2.md", note("bbbb", "aaaa"));
      await w.x.lockNoteSubtree("S", "aaaa", null, { silent: true, leaveElsewhere: true });
      __eq([w.md(), w.shown()], [["S/Ideas/b2.md", "S/z.md"], [["A note in “S” is locked, but not everything that belongs to it. A second file with the same id stays readable: “b2” in “Ideas”. Move it out of “S”, or remove it.", 0]]], "a second file: named, and not to be moved next to the first");
    }
    { // Encrypt all, for a note on the list of those unlocked; and "Encrypt again" of a folder.
      const w = world(), all = w.x.collectEncryptAllCandidates();
      __eq([all.length, await inLockBatch(w.x, (b) => all[0].run(b)), w.md(), w.shown()], [1, true, LEFT, [[M(C), 0]]], "Encrypt all: a note that was unlocked");
      const v = world(); v.f.putText("S/y.md", note("yyyy", "123456"));
      __eq([await v.x.lockFolder("S"), v.md(), v.shown()[0][1]], [1, ["S/Ideas/c.md", "S/a.md", "S/b.md", "S/y.md"], 15000], "Lock folder: as before");
      v.shown(); const u = world(); u.f.putText("S/y.md", note("yyyy", "123456"));
      Object.defineProperty(u.x, "secureOrConvertingFolderOf", { value: () => null });
      u.x.settings.folderEncPrefs = { S: {} };
      await encryptPendingFolder(u.x, "S");
      __eq([u.md(), u.shown().filter(([m]) => m.includes("subfolder"))], [["S/Ideas/c.md", "S/y.md"], [[MANY("2 notes stay", "“c” in “Ideas” and “y” in “S”"), 0]]], "Encrypt again: everything that can be");
    }
    { // An arrival in an encrypted archive.
      const w = world(); for (const [k, value] of Object.entries({ isArchiveFolder: () => true, archiveEncryptFor: () => true })) Object.defineProperty(w.x, k, { value });
      await w.x.archiveSweep("S", ["S/a.md", "S/b.md"]);
      __eq([w.md(), w.shown()[0]], [LEFT, [M(C), 0]], "an arrival in the encrypted archive");
    }
    { // The idle one.
      const w = world(), ticks: (() => Promise<void>)[] = [], had = window.setInterval;
      const el: any = new Proxy({}, { get: (_t, k) => k === "onclick" ? undefined : () => el, set: () => true });
      (Notice.prototype as any).noticeEl = el;
      (window as any).setInterval = (fn: () => Promise<void>) => ticks.push(fn);
      for (const [k, value] of Object.entries({ registerInterval: () => undefined })) Object.defineProperty(w.x, k, { value });
      const s: any = new ReEncryptScheduler(w.x), idle = async (): Promise<[string, number | undefined][]> => {
        w.x.settings.reEncryptWatch = [{ folder: "S", rootId: "aaaa", title: "a", count: 2, via: "unlock", unlockedAt: "2026-12-16T00:00:00Z" }];
        s.countdownThenLock(w.x.settings.reEncryptWatch[0], "S aaaa"); const tick = ticks.pop()!;
        for (let i = 0; i < 10; i++) await tick();
        return w.shown();
      };
      __eq([await idle(), w.md(), w.x.settings.reEncryptWatch], [[[M(C), 0], ["Re-encrypted a.", undefined]], LEFT, []], "idle: locked, and what stays readable is said until it's dismissed");
      await w.unlock(); __eq([await idle(), w.md()], [[["Re-encrypted a.", undefined]], LEFT], "unlocked and idle again: locked again, and not said twice");
      await w.unlock(); w.f.putText("S/Ideas/d.md", note("dddd", "aaaa")); __eq((await idle()).length, 2, "another note stays readable: said");
      await w.unlock(); w.f.putText("S/Ideas/a.md", w.f.text("S/a.md")!); w.f.files.delete("S/a.md");
      __eq([(await idle()).map(([m, d]) => [m.split(":")[0], d]), (await idle()).length], [[["Nothing was locked", 0]], 0], "moved to a subfolder itself: said once, not after every idle wait");
      (window as any).setInterval = had;
    }
    { // Undo of "Unlock note".
      const w = world(); const r = await w.x.lockNoteSubtree("S", "aaaa", null, { silent: true, leaveElsewhere: true }); w.shown();
      Object.defineProperty(w.x, "unlockBundleAtResult", { value: async (b: string) => { const q = await unlockBundle(w.f.app, b, K, new Set<any>(["__root__"])); return { ok: true, rootId: "aaaa", idRemap: q.idRemap }; } });
      const clicks: any[] = [], undo: any[] = [];
      const el: any = new Proxy({}, { get: () => () => el, set: (_t, k, v) => { if (k === "onclick") clicks.push(v); return true; } });
      const v: any = Object.create(StashpadView.prototype);
      Object.assign(v, { plugin: w.x, noteFolder: "S", app: w.f.app, pick: { unselect: () => undefined }, order: { getOrder: () => [] }, sortStore: { getMode: () => "auto" }, tree: { getChildren: () => [] }, render: () => undefined, pushUndo: (_f: string, u: any) => undo.push(u) });
      try { v.renderLockedPlaceholder(el, { blob: r.blobPath, title: "a", count: 2, rootId: "aaaa", parentId: "__root__" }); } catch { /* the rest of the row needs a real page */ }
      await clicks[0]({ preventDefault: () => undefined, stopPropagation: () => undefined });
      __eq([undo[0]?.label, w.md().length], ["Unlock note", 4], "unlocked");
      await undo[0].undo();
      __eq([w.md(), w.shown()], [LEFT, [[M(C), 0]]], "Undo of an unlock: locked again, and what stays readable is named");
      await undo[0].redo(); __eq(w.md().length, 4, "and its Redo has the new locked file");
    }
    { // Encrypt in the list of readable text: its Redo.
      const w = world(); w.f.files.delete("S/Ideas/c.md"); const undo: any[] = [];
      for (const [k, value] of Object.entries({ everyStashpad: () => ["S"], historySweep: { lockedFiles: { all: async () => [] } }, getUndoStack: () => ({ push: (u: any) => undo.push(u) }), unlockBundleAtResult: async (b: string) => { if (!w.f.files.has(b)) return { ok: false, idRemap: {} }; return { ok: true, idRemap: (await unlockBundle(w.f.app, b, K, new Set<any>(["__root__"]))).idRemap }; } })) Object.defineProperty(w.x, k, { value });
      __eq((await lockNotes(w.x, [{ path: "S/a.md", id: "aaaa" }, { path: "S/z.md", id: "zzzz" }])).locked, 2, "both locked");
      const tries = async (what: "undo" | "redo"): Promise<string> => { try { await undo[0][what](); return "done"; } catch (q) { return q instanceof UndoRefused ? "refused" : String(q); } };
      __eq([await tries("undo"), w.md()], ["done", ["S/a.md", "S/b.md", "S/z.md"]], "undone");
      w.f.putText("S/Ideas/c.md", note(123456, "bbbb"));
      __eq([await tries("redo"), await tries("undo"), w.md()], ["done", "done", ["S/Ideas/c.md", "S/a.md", "S/b.md", "S/z.md"]], "a Redo that locks one of them: Undo only unlocks that one");
      w.f.putText("S/Ideas/y.md", note("yyyy", "zzzz"));
      __eq([await tries("redo"), w.md().length], ["refused", 5], "one that locks none is refused, so it stays on the list");
      w.f.files.delete("S/Ideas/c.md"); w.f.files.delete("S/Ideas/y.md");
      __eq([await tries("redo"), w.md()], ["done", []], "and works once nothing is in the way");
      // 0.711.0: an Undo that only unlocked one of the two.
      const blob = [...w.f.files.keys()].find((k) => k.startsWith("S/a") && k.endsWith(".stashenc"))!, kept = w.f.files.get(blob)!;
      w.f.files.set(blob, new Uint8Array([1])); // it doesn't open
      __eq([await tries("undo"), w.md()], ["refused", ["S/z.md"]], "one couldn't be unlocked");
      w.f.files.set(blob, kept);
      __eq([await tries("undo"), w.md()], ["done", ["S/a.md", "S/b.md", "S/z.md"]], "the next Undo only tries that one");
    }

    // ---- 0.711.0 ----
    shown.length = 0;
    { // 1: a second file of one that goes, right in the folder.
      const w = world(); w.f.files.delete("S/Ideas/c.md"); w.f.putText("S/b 2.md", note("bbbb", "aaaa", "x: 2\n"));
      const second = "A second file with the same id stays readable: “b 2” in “S”. Move it out of “S”, or remove it.";
      await w.x.lockNoteSubtree("S", "aaaa", null, { silent: true });
      __eq([w.md(), w.shown()], [["S/b 2.md", "S/z.md"], [[`A note in “S” is locked, but not everything that belongs to it. ${second}`, 15000]]], "a second file beside it: named, also for a lock that was asked for");
      const v = world(); v.f.files.delete("S/Ideas/c.md"); v.f.putText("S/a 2.md", note("aaaa", "__root__", "x: 2\n"));
      __eq([await v.x.lockFolder("S"), v.md(), v.shown().filter(([m]) => /second|Not everything/.test(m))], [3, [], []], "Lock folder takes both files of a top-level note: nothing to say");
      const u = world(); u.f.files.delete("S/Ideas/c.md"); u.f.putText("S/b 2.md", note("bbbb", "aaaa", "x: 2\n"));
      __eq([await u.x.lockFolder("S"), u.md(), u.shown().filter(([m]) => m.includes("second")).length], [2, ["S/b 2.md"], 1], "but not of one under it: named");
    }
    const several = (): ReturnType<typeof world> => {
      const w = world();
      w.f.putText("S/p.md", note("pppp", "__root__")); w.f.putText("S/q.md", note("qqqq", "__root__"));
      for (const id of ["z", "p", "q"]) w.f.putText(`S/Ideas/${id}1.md`, note(`${id}111`, `${id}${id}${id}${id}`));
      return w;
    };
    const FOUR = "“c” in “Ideas”, “z1” in “Ideas”, “p1” in “Ideas” and 1 more";
    { // 2 and 3: put back after a move.
      const w = several(); for (let i = 0; i < 50; i++) w.f.putText(`S/Big/${i}.md`, "plain\n");
      let reads = 0; const read = w.f.app.vault.read; (w.f.app.vault as any).read = (q: any) => { if (q.path.startsWith("S/Big/")) reads++; return read(q); };
      const items = ["qqqq", "pppp", "zzzz", "aaaa"].map((rootId) => ({ rootId, title: "t", prevSibling: null, ids: [rootId] }));
      const r = await relockAlong(w.x, { folder: "S", items } as any);
      __eq([r.put.length, r.left, w.shown()], [4, 0, [[MANY("4 notes stay", FOUR), 0]]], "four notes locked again: one message, with a few names and how many more");
      __eq(reads, 50, "and what is in the subfolders is read once, not once for each");
    }
    { // 3 and 6: Encrypt all, over two folders, one on the list of those unlocked as well.
      const w = several(); w.f.mkdirs("T"); w.f.putText("T/Home.md", note("__root__", "null")); w.f.putText("T/k.md", note("kkkk", "__root__")); w.f.putText("T/Sub/k1.md", note("kk11", "kkkk"));
      for (const [k, value] of Object.entries({ secureOrConvertingFolderOf: () => null, lockedRootsOnDisk: () => () => new Set(), findOrphanedCompanions: () => [] })) Object.defineProperty(w.x, k, { value });
      w.x.settings.folderEncPrefs = { S: { encryptContent: true }, T: { encryptContent: true } };
      const all = w.x.collectEncryptAllCandidates();
      await inLockBatch(w.x, async (b) => { for (const c of all) await c.run(b); });
      __eq([all.length, w.md()], [3, ["S/Ideas/c.md", "S/Ideas/p1.md", "S/Ideas/q1.md", "S/Ideas/z1.md", "T/Sub/k1.md"]], "Encrypt all takes what it can of both folders");
      __eq(w.shown().filter(([m]) => /readable/.test(m)), [[MANY("5 notes stay", "“c” in “S/Ideas”, “z1” in “S/Ideas”, “p1” in “S/Ideas” and 2 more", "the Stashpad's own folder"), 0]], "and says the rest once, with whole paths");
    }
    { // A note one lock left and a later one took isn't named; nor is anything when all went.
      const w = world(); await inLockBatch(w.x, async (batch) => {
        await w.x.lockNoteSubtree("S", "aaaa", null, { silent: true, leaveElsewhere: true, batch });
        await w.x.lockNoteSubtree("S/Ideas", "123456", null, { silent: true, leaveElsewhere: true, batch });
      });
      __eq([w.md(), w.shown()], [["S/z.md"], []], "taken by a later lock of the action: not named");
    }
    { // 4: a note with a locked file already isn't locked again, so it and what is under it stay.
      const w = world(); w.x.settings.folderEncPrefs = { S: {} };
      Object.defineProperty(w.x, "lockedRootsOnDisk", { value: () => () => new Set(["aaaa"]) });
      await w.x.lockFolder("S", true);
      __eq([w.md(), w.shown().filter(([m]) => /readable/.test(m))], [["S/Ideas/c.md", "S/a.md", "S/b.md"], [[MANY("3 notes stay", "“c” in “Ideas”, “a” in “S” and “b” in “S”"), 0]]], "all that stay readable are counted");
    }
  }
})();
