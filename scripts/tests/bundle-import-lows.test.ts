/* Review lows, .stash imports (0.666.1): order, clashing names, one import at a
 * time, failed files, freed ids, changed properties. */
import { fakeApp } from "./fake-app";
import { buildStashEntries, importFromFileMap, splitFrontmatter } from "../../src/stash-package";
import { TFile } from "obsidian";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const te = new TextEncoder(), td = new TextDecoder();
type Files = Record<string, Uint8Array>;
const note = (id: string, body: string, parent = "__root__", more = ""): Uint8Array => te.encode(`---\nid: ${id}\nparent: ${parent}\n${more}---\n${body}\n`);
const bundle = (files: Record<string, Uint8Array | string>, manifest: Record<string, unknown> = {}): Files => ({
  "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: [], ...manifest })),
  ...Object.fromEntries(Object.entries(files).map(([k, v]) => [k, typeof v === "string" ? te.encode(v) : v])),
});
type F = ReturnType<typeof fakeApp>;
const load = (f: F, b: Files, reg = new Set<string>()) => importFromFileMap(f.app as any, b, "D", new Set(), { stripReserved: true, skipUnchanged: true, claimInto: reg });
const pics = (f: F): string[] => [...f.files.keys()].filter((p) => p.startsWith("D/_attachments/")).sort();
const bodyOf = (f: F, id: string): string => { for (const p of f.files.keys()) if (p.startsWith("D/") && p.endsWith(".md") && f.fm(p).id === id) return splitFrontmatter(f.text(p)!).body.trim(); return "(none)"; };

async function run(): Promise<void> {
  { // L63: the manual order travels, under the new ids, for new notes only
    const f = fakeApp(); f.mkdirs("S"); f.mkdirs("D");
    for (const [id, par] of [["p", "__root__"], ["a", "p"], ["b", "p"], ["c", "p"]]) f.putText(`S/${id}.md`, td.decode(note(id, id, par)));
    f.putText("S/.stashpad-order.json", JSON.stringify({ p: ["c", "a", "gone", "b"], __root__: ["p"] }));
    const n = (id: string) => ({ id, file: f.app.vault.getAbstractFileByPath(`S/${id}.md`) as TFile });
    const entries = await buildStashEntries(f.app as any, { rootNotes: [n("p")], allDescendants: ["a", "b", "c"].map(n), sourceFolder: "S", linkedFiles: true });
    const b = Object.fromEntries(entries.map((e) => [e.name, typeof e.data === "string" ? te.encode(e.data) : new Uint8Array(e.data as ArrayBuffer)])) as Files;
    f.putText("D/a.md", td.decode(note("a", "another a")));
    const s = await load(f, b);
    __eq(JSON.parse(f.text("D/.stashpad-order.json") ?? "{}"), { p: ["c", s.idRemap.a, "b"] }, "order: kept, with the renamed note's new id");
    f.putText("D/.stashpad-order.json", JSON.stringify({ p: ["b", "c"] }));
    await load(f, b);
    __eq(JSON.parse(f.text("D/.stashpad-order.json")!).p, ["b", "c"], "order: a note that was already here keeps its own");
    for (const order of [[1], "x", { p: "c" }, { p: [{}, null] }]) { const g = fakeApp(); g.mkdirs("D"); await load(g, bundle({ "notes/p.md": note("p", "p") }, { order })); __eq(g.text("D/.stashpad-order.json"), null, `order: ${JSON.stringify(order)} is ignored`); }
  }
  { // L213: a link to a file left out isn't pointed at another note's file of that name
    const b = bundle({ "notes/x.md": note("x", "see [[cat.png]] and ![[cat.png]]"), "notes/y.md": note("y", "![[cat.png]]"), "attachments/cat.png": "CAT" },
      { linkedFiles: true, asWritten: { "x.md": ["cat.png"] } });
    const f = fakeApp(); f.mkdirs("D"); await load(f, b);
    __eq(bodyOf(f, "x"), "see [[cat.png]] and ![[D/_attachments/cat.png]]", "as written: only the link named stays");
  }
  { // L213, the export side; L102: `$` in a name
    const f = fakeApp(); f.mkdirs("S");
    f.putText("S/x.md", td.decode(note("x", "![[cat.png]] ![[S/_attachments/a$'b.png]]"))); f.putText("S/y.md", td.decode(note("y", "![[S/_attachments/cat.png]]")));
    f.putBytes("S/_attachments/cat.png", te.encode("CAT")); f.putBytes("S/_attachments/a$'b.png", te.encode("D"));
    const n = (id: string) => ({ id, file: f.app.vault.getAbstractFileByPath(`S/${id}.md`) as TFile });
    const entries = await buildStashEntries(f.app as any, { rootNotes: [n("x"), n("y")], allDescendants: [], sourceFolder: "S", linkedFiles: true });
    __eq(JSON.parse(entries.find((e) => e.name === "manifest.json")!.data as string).asWritten, { "x.md": ["!cat.png"] }, "export: names the link it couldn't follow");
    const b = Object.fromEntries(entries.map((e) => [e.name, typeof e.data === "string" ? te.encode(e.data) : new Uint8Array(e.data as ArrayBuffer)])) as Files;
    f.mkdirs("D"); await load(f, b);
    __eq(bodyOf(f, "x"), "![[cat.png]] ![[D/_attachments/a$'b.png]]", "import: left as it was; `$'` in a name is just a name");
  }
  { // L214: two bundles at once, each with its own pic.png
    const f = fakeApp(); f.mkdirs("D"); const reg = new Set<string>();
    const one = (id: string, pic: string) => bundle({ [`notes/${id}.md`]: note(id, "![[pic.png]]"), "attachments/pic.png": pic });
    const s = await Promise.all([load(f, one("a", "A"), reg), load(f, one("b", "B"), reg)]);
    __eq([s.map((x) => x.notesWritten), pics(f).map((p) => f.text(p))], [[1, 1], ["B", "A"]], "at once: both pictures in");
    __eq([bodyOf(f, "a"), bodyOf(f, "b")], ["![[D/_attachments/pic.png]]", "![[D/_attachments/pic-1.png]]"], "at once: each note shows its own");
  }
  { // L185, L167: the first of two copies fails: the second writes the notes, under their own ids
    const f = fakeApp(); f.mkdirs("D"); const reg = new Set<string>();
    const b = bundle({ "notes/r.md": note("r", "Root"), "notes/k.md": note("k", "Kid", "r") });
    let fails = 1; f.hooks.failCreate = (p) => p === "D/r.md" && fails-- > 0;
    const s = await Promise.all([load(f, b, reg), load(f, b, reg)]);
    __eq(s.map((x) => [x.notesWritten, x.warnings.length, x.collisionsRenamed]), [[1, 1, 0], [1, 0, 0]], "a failed note comes in with the next copy");
    __eq(bodyOf(f, "r"), "Root", "a failed note's id is free again");
  }
  { // L184: one picture that can't be written
    const f = fakeApp(); f.mkdirs("D"); f.hooks.failCreate = (p) => p.endsWith("bad.png");
    const b = bundle({ "notes/r.md": note("r", "![[bad.png]] ![[ok.png]]"), "attachments/bad.png": "B", "attachments/ok.png": "O" });
    const s = await load(f, b);
    __eq([s.notesWritten, s.attachmentsWritten, s.warnings.length, bodyOf(f, "r")], [1, 1, 1, "![[bad.png]] ![[D/_attachments/ok.png]]"], "a file that can't be written is a warning");
    let threw = false;
    try { await importFromFileMap(f.app as any, b, "D", new Set(), {}); } catch { threw = true; }
    __eq(threw, true, "our own bundles still stop");
  }
  { // L148: an edited note re-imported: its renamed picture isn't copied again
    const f = fakeApp(); f.mkdirs("D"); f.putBytes("D/_attachments/x.png", te.encode("someone else's"));
    for (const body of ["one", "two", "three"]) await load(f, bundle({ "notes/r.md": note("r", `${body} ![[x.png]]`), "attachments/x.png": "MINE" }));
    __eq(pics(f), ["D/_attachments/x-1.png", "D/_attachments/x.png"], "one copy of the renamed picture");
  }
  { // L311: only a property changed
    const f = fakeApp(); f.mkdirs("D");
    const b = (more: string) => bundle({ "notes/r.md": note("r", "Root", "__root__", more) });
    await load(f, b("tags: [a]\n"));
    const n = async (more: string) => { const s = await load(f, b(more)); return [s.notesWritten, s.alreadyPresent]; };
    __eq(await n("tags: [a]\ndue: 2026-01-01\n"), [0, 1], "properties: the same, Stashpad's own aside");
    __eq(await n("tags: [a, b]\n"), [1, 0], "properties: a changed one brings a copy");
  }
  { // L335: one name in two subfolders
    const f = fakeApp(); f.mkdirs("D");
    await load(f, bundle({ "notes/r.md": note("r", "![[p.png]] ![[b/p.png]]"), "attachments/a/p.png": "A", "attachments/b/p.png": "B" }));
    const shown = [...bodyOf(f, "r").matchAll(/!\[\[(.*?)\]\]/g)].map((m) => f.text(m[1]));
    __eq(shown, ["A", "B"], "each link shows its own file");
  }
  {
    // 0.666.3: the folder became a secure folder while this bundle waited its turn.
    const w = fakeApp(); w.mkdirs("S");
    const before = w.files.size;
    const err = await importFromFileMap(w.app, { "a.md": new TextEncoder().encode("---\nid: aaaaa9\nparent: __root__\n---\nx") }, "S", new Set(), { stripReserved: true, refuses: () => "it is a secure folder now" }).then(() => "", (e: Error) => e.message);
    __eq([err.includes("secure folder"), w.files.size - before], [true, 0], "nothing is written into a folder that refuses when it's the bundle's turn");
  }
}
await run();
export {};
