/* 0.666.2 (review lows, area n): the pasted-text importer and the Stashpad
 * desktop app importer. */
import { parseImport, nearestMade, DEFAULT_IMPORT_OPTIONS } from "../../src/text-importer";
import { buildAppImport, doneBody, looksLikeNotesJson, DEFAULT_APP_IMPORT_OPTIONS } from "../../src/stashpad-app-importer";
import { readAppImports, unindexedProperties } from "../../src/app-import-index";
import { fakeApp } from "./fake-app";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const bodies = (text: string, o = {}): string[] => parseImport(text, { ...DEFAULT_IMPORT_OPTIONS, ...o }).map((n) => n.body);
const names = (r: ReturnType<typeof buildAppImport>): string[] =>
  r.notes.map((n) => `${n.sourceId || `(${n.sectionRoot})`}<${n.parentIndex === null ? (n.existingParentSourceId ? `=${n.existingParentSourceId}` : "-") : r.notes[n.parentIndex].sourceId || `(${r.notes[n.parentIndex].sectionRoot})`}`);

async function run(): Promise<void> {
  // L250
  __eq(bodies("- milk\n1. eggs", { detectLists: false, parseMeta: true }), ["- milk", "1. eggs"], "L250: list markers stay when stripping is off");
  __eq(bodies("- [x] eggs\n- [color: red] red", { detectLists: false, parseMeta: true }), ["[x] eggs", "red"], "L250: a task or color still reads past its marker");

  // L251
  __eq([doneBody("plain"), doneBody("[ ] a\n[ ] b"), doneBody("- [ ] a"), doneBody("[x] a"), doneBody("[X](http://a.b) c")],
    ["[x] plain", "[x] a\n[ ] b", "- [x] a", "[x] a", "[x] [X](http://a.b) c"], "L251: a done note is ticked, with its own checkbox too");

  const opts = { ...DEFAULT_APP_IMPORT_OPTIONS, addTags: false };
  const flat = { ...opts, sectionParents: false, groupOrphans: false };

  // L252
  const damaged = [null, { id: "A", text: "a", children: [null, "B"], parents: [null] }, 7, { id: "B", text: null, children: null, parents: "x" }];
  __eq(looksLikeNotesJson(damaged), true, "L252: a file starting with a damaged entry is still an export");
  const r1 = buildAppImport(damaged, flat);
  __eq([names(r1), r1.warnings.filter((w) => w.includes("damaged")).length], [["A<-", "B<A"], 1], "L252: damaged entries are skipped and said");

  // L309
  const loop = [
    { id: "HOME", text: "", children: ["A"], root: "HOME", specialType: "HOME" }, { id: "A", text: "a", children: [], root: "HOME" },
    { id: "leaf", text: "l", children: [], root: "HOME" }, { id: "P", text: "p", children: ["Q"], root: "HOME" }, { id: "Q", text: "q", children: ["P", "leaf"], root: "HOME" },
  ];
  const r2 = buildAppImport(loop, flat);
  __eq([names(r2), r2.warnings.filter((w) => w.includes("circle")).length], [["A<-", "Q<-", "P<Q", "leaf<Q"], 1], "L309: notes in a parent loop come in");
  const trashLoop = loop.map((n) => (n.id === "P" || n.id === "Q" || n.id === "leaf") ? { ...n, root: "TRASH" } : n);
  __eq(names(buildAppImport(trashLoop, { ...flat, roots: ["HOME"] })), ["A<-"], "L309: but not from a section that isn't wanted");
  __eq(buildAppImport([{ id: "T", text: "", children: ["t1"], root: "TRASH", specialType: "TRASH" }, { id: "t1", text: "x", children: [], root: "TRASH" }], { ...flat, roots: ["HOME"] }).warnings.length, 0, "L309: an unwanted section isn't taken for a loop");

  // L310
  const written = [{ id: "HOME", text: "written in Home", children: ["A"], root: "HOME", specialType: "HOME" }, { id: "A", text: "a", children: [] }];
  __eq(names(buildAppImport(written, flat)), ["HOME<-", "A<-"], "L310: text in a section's root note comes in without section notes");

  const blank = [{ id: "TRASH", text: " ", children: [], root: "TRASH", specialType: "TRASH" }];
  __eq(buildAppImport(blank, opts).notes[0].body.split("\n")[0], "Stashpad Trash (deleted in the app)", "a section note without text is named after its section");

  // L105, L183: "old" is archived, its parent "top" is in the list
  const delta = [
    { id: "HOME", text: "", children: ["top"], root: "HOME", specialType: "HOME" },
    { id: "top", text: "t", children: ["old"] }, { id: "old", text: "o", children: ["new"] }, { id: "new", text: "n", children: [] },
  ];
  const had = new Set(["HOME", "top", "old"]);
  __eq(names(buildAppImport(delta, flat, had)), ["new<=old"], "a new note goes under the note an earlier import made");
  __eq(names(buildAppImport(delta, flat, had, new Set(["old"]))), ["new<=top"], "L183: under the next one up when that one is archived");

  // L104
  const tree = [{ parentIndex: null }, { parentIndex: 0 }, { parentIndex: 1 }];
  __eq([nearestMade(tree, ["a", null], 2), nearestMade(tree, [null, null], 2), nearestMade(tree, ["a", "b"], 2)],
    [{ id: "a", top: 1 }, { id: null, top: 0 }, { id: "b", top: 2 }], "L104: a note whose parent failed goes under the nearest one that was made");

  // L112, L123
  const w = fakeApp();
  const note = (path: string, fm: string): void => w.putText(path, `---\n${fm}\n---\nx`);
  w.mkdirs("N/archive");
  note("N/a.md", "id: aaaaa1\nstashpadAppId: one"); note("N/archive/b.md", "id: bbbbb1\nstashpadAppId: two");
  note("N/archive/a.md", "id: aaaaa2\nstashpadAppId: one"); note("N/s.md", "id: 12345678\nstashpadAppSectionRoot: TRASH");
  note("Other/c.md", "id: ccccc1\nstashpadAppId: three");
  const at = readAppImports(w.app, "N", await unindexedProperties(w.app, "N"));
  __eq([[...at.here], [...at.away], [...at.sections], at.reference], [[["one", "aaaaa1"]], ["two"], [["TRASH", "12345678"]], false], "L112, L123: read from disk before the index has them, all-digit ids too");
}

await run();
export {};
