/* Which ids an import may use (0.695.1): a note that's gone frees its id, one in a
 * plain subfolder keeps it, and a note that came in as a renamed copy is
 * recognised the next time. */
(globalThis as any).window ??= globalThis;
import { fakeApp } from "./fake-app";
import { ClaimedIds } from "../../src/claimed-ids";
import { importedCopyId, importedCopyOf } from "../../src/id-service";
import { ImportService } from "../../src/import-service";
import { lockedIds } from "../../src/locked-along";
import { importFromFileMap } from "../../src/stash-package";
import { inNoteTree } from "../../src/types";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const te = new TextEncoder();
const note = (id: string, body: string, parent = "__root__"): string => `---\nid: ${id}\nparent: ${parent}\n---\n${body}\n`;
const bundle = (notes: Record<string, string>): Record<string, Uint8Array> => ({
  "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: [] })),
  ...Object.fromEntries(Object.entries(notes).map(([k, v]) => [`notes/${k}.md`, te.encode(v)])),
});
type F = ReturnType<typeof fakeApp>;
const load = (f: F, b: Record<string, Uint8Array>, reg = new ClaimedIds()) =>
  importFromFileMap(f.app as any, b, "D", new Set(), { stripReserved: true, skipUnchanged: true, claimInto: reg });
const tree = (f: F): Record<string, unknown> => Object.fromEntries([...f.files.keys()].filter((p) => p.endsWith(".md")).map((p) => [String(f.fm(p).id), f.fm(p).parent]));

async function run(): Promise<void> {
  __eq([importedCopyOf(importedCopyId("ab")), importedCopyOf("a-b"), importedCopyOf(importedCopyId(importedCopyId("x")))?.startsWith("x-")], ["ab", null, true], "a copy's id tells which note it was");
  __eq([inNoteTree("D", "D/a.md"), inNoteTree("D", "D/Sub/a.md"), inNoteTree("D", "D/archive/a.md"), inNoteTree("D", "D/Sub/_attachments/a.md"), inNoteTree("D", "Dx/a.md")], [true, true, false, false, false], "what a folder's tree takes in");
  { // the register itself
    const r = new ClaimedIds(); let there = true;
    r.add("a"); r.add("b"); r.landed("b", () => there);
    __eq([...r], ["a", "b"], "claimed, and landed");
    r.release("a"); r.release("b");
    __eq([r.has("a"), r.has("b")], [false, true], "only a claim that never landed is given back");
    there = false;
    __eq([r.has("b"), [...r]], [false, []], "its note is gone: free");
  }
  const two = bundle({ "p-p1": note("p1", "Parent"), "c-c1": note("c1", "Child", "p1") });
  { // T3132: imported, deleted, imported again in the same session
    const f = fakeApp(); f.mkdirs("D"); const reg = new ClaimedIds();
    await load(f, two, reg);
    for (const p of [...f.files.keys()]) f.files.delete(p);
    const s = await load(f, two, reg);
    __eq([s.collisionsRenamed, tree(f)], [0, { p1: "__root__", c1: "p1" }], "again after a delete: the notes have their own ids");
    const t = await load(f, bundle({ "q-c1": note("c1", "Another") }), reg);
    __eq(t.collisionsRenamed, 1, "one that's there still keeps its id");
  }
  { // T3167: a later bundle with only the child, its parent deleted since
    const f = fakeApp(); f.mkdirs("D"); const reg = new ClaimedIds();
    await load(f, two, reg);
    for (const p of [...f.files.keys()]) f.files.delete(p);
    await load(f, bundle({ "c-c1": note("c1", "Child", "p1") }), reg);
    __eq(tree(f), { c1: "__root__" }, "a child isn't put under a note that's gone");
  }
  { // T3135: the id is taken by a note in a plain subfolder
    const f = fakeApp(); f.mkdirs("D/Sub"); f.mkdirs("D/archive");
    f.putText("D/Sub/x.md", note("p1", "Mine")); f.putText("D/Sub/Home.md", note("__root__", "Home")); f.putText("D/archive/y.md", note("c1", "Archived"));
    const s = await load(f, two);
    __eq([s.collisionsRenamed, importedCopyOf(s.idRemap.p1), s.idRemap.c1], [1, "p1", "c1"], "a subfolder's note keeps its id; an archived one doesn't count");
    __eq(tree(f).c1 === "c1" ? "?" : f.fm(s.notePaths.find((p) => p.includes("c-c1"))!).parent, s.idRemap.p1, "the child goes under the one it came with");
    // the same text in a subfolder may be another Stashpad's: it still comes in
    const g = fakeApp(); g.mkdirs("D/Sub"); g.putText("D/Sub/p.md", note("p1", "Parent"));
    __eq((await load(g, two)).notesWritten, 2, "a note in a subfolder isn't taken for one that's already in");
  }
  { // T3133: came in as a renamed copy, the bundle imported again
    const f = fakeApp(); f.mkdirs("D");
    f.putText("D/p.md", note("p1", "Parent, changed here"));
    const a = await load(f, two), b = await load(f, two);
    __eq([a.notesWritten, b.notesWritten, b.alreadyPresent, b.idRemap.p1], [2, 0, 2, a.idRemap.p1], "a renamed copy is recognised");
    const c = await load(f, { ...two, "notes/n-n1.md": te.encode(note("n1", "New", "p1")) });
    __eq([c.notesWritten, f.fm(c.notePaths[0]).parent], [1, a.idRemap.p1], "a new note goes under the copy");
  }
  { // T3135 and T3132 for notes dropped in the import inbox
    const f = fakeApp(); const a = f.app as any;
    a.metadataCache.getFileCache = (x: { path: string }) => { try { return { frontmatter: f.fm(x.path) }; } catch { return null; } };
    const s: any = Object.create(ImportService.prototype);
    let n = 0;
    Object.assign(s, { plugin: { app: a, settings: {}, mintNoteId: () => `new${++n}` }, claimedIds: new Map() });
    f.mkdirs("D/Sub"); f.putText("D/Sub/x.md", note("p1", "Mine")); f.putText("D/drop.md", note("p1", "Dropped")); f.putText("D/kid.md", note("k", "Kid", "p1"));
    const plan = await s.inboxAdoption([a.vault.getAbstractFileByPath("D/drop.md"), a.vault.getAbstractFileByPath("D/kid.md")]);
    __eq([...plan].map(([p, v]: [string, any]) => `${p} ${v.id}<${v.parent}`), ["D/drop.md new1<__root__", "D/kid.md k<new1"], "inbox: an id in a subfolder is taken");
    __eq([s.claimRegistry("D").has("k"), s.claimRegistry("D").has("p1")], [true, false], "inbox: the new ids are claimed");
  }
}
/** A cut from a Stashpad inside the folder (main.ts crossFolderPaste): trusted, its notes still on disk. */
async function moves(): Promise<void> {
  const f = fakeApp(); f.mkdirs("D/Sub"); f.putText("D/Sub/a.md", note("a1", "A"));
  const s = await importFromFileMap(f.app as any, bundle({ "a-a1": note("a1", "A") }), "D", new Set(), { dedupeExisting: false, ownBundle: true });
  __eq(s.idRemap, { a1: "a1" }, "a note moved up from a Stashpad inside the folder keeps its id");
  const t = await importFromFileMap(f.app as any, bundle({ "b-a1": note("a1", "B") }), "D", new Set(), { dedupeExisting: false, ownBundle: true });
  __eq(t.collisionsRenamed, 1, "one right in the folder still counts");
}
/** Notes inside a locked file (0.695.3). */
async function locked(): Promise<void> {
  const f = fakeApp(); const a = f.app as any; f.mkdirs("D/archive"); f.mkdirs("D/Sub");
  const lock = (p: string, meta: unknown): void => { f.putText(`${p}.stashenc`, "x"); if (meta) f.putText(`${p}.stashmeta`, JSON.stringify(meta)); };
  lock("D/one", { rootId: "p1", ids: ["p1", "c1"] });
  lock("D/Sub/old", { rootId: 7, items: [{ id: "i1" }] });
  lock("D/archive/z", { rootId: "z1", ids: ["z1"] });
  lock("D/bare", null);
  const plugin: any = { app: a, mintNoteId: () => "new1", settings: { lockedSubtrees: [{ blob: "D/bare.stashenc", rootId: "b1" }, { blob: "D/gone.stashenc", rootId: "g1" }] } };
  __eq([...await lockedIds(plugin, "D")].sort(), ["7", "b1", "c1", "i1", "p1"], "ids in locked files: listed, or at least the top note's; not archived or gone ones");
  const s: any = Object.create(ImportService.prototype);
  Object.assign(s, { plugin, claimedIds: new Map() }); s.refusesBundle = () => () => null;
  const r = await importFromFileMap(a, bundle({ "p-p1": note("p1", "Parent"), "k-k1": note("k1", "Kid", "c1") }), "D", new Set(), s.bundleOptions({ path: "D/x.stash" }, "D"));
  __eq([importedCopyOf(r.idRemap.p1), r.idRemap.k1, f.fm(r.notePaths.find((p) => p.includes("k-k1"))!).parent], ["p1", "k1", "__root__"], "a locked note's id is taken, and nothing is filed under it");
  f.putText("D/drop.md", note("p1", "Dropped", "c1"));
  a.metadataCache.getFileCache = () => null;
  const plan = await s.inboxAdoption([a.vault.getAbstractFileByPath("D/drop.md")]);
  __eq([...plan.values()], [{ id: "new1", parent: "__root__" }], "the same for the import folder");
}
await run();
await moves();
await locked();
