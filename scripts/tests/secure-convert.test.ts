// Run via `node scripts/tests/run.mjs`.
// 0.637.0: secure folders step 9 — the pure half of "Convert to secure folder"
// (src/secure-convert.ts): the sealed header a converted note gets, how ids
// and sibling order carry over, how a `.stash` entry map splits into notes and
// their files, and the window words. Negative controls next to each rule.
import {
  secureFmFrom, secureTagsFrom, secureHeaderFor, newIdSpace, secureIdFor, parentFor, positionFrom,
  parseBundle, parentsFirst, secureTypeForName, convertAnalysisWords, convertOutcomeWords, convertIntroWords,
  isConvertedOldCopy, isConvertedChangedCopy, embedIsOwnNote, yamlHasComment, rawFrontmatterOf, jsonWithoutFolderRecords, plainListTitle, splitLogWithoutFolder, SiblingPlanner, namesFolder, jsonlWithoutFolder, textNamesFolder, textLogWithoutFolder, settingsWithoutFolder, parseOrderSidecar, parseSortSidecar, type ConvertAnalysis, type LockedRootPlace, type SiblingKeys,
} from "../../src/secure-convert";
import { SECURE_HEADER_OWNED_KEYS } from "../../src/secure-note-format";
import { SECURE_MAX_TAG_LENGTH } from "../../src/secure-tags";
import { ROOT_ID } from "../../src/types";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

// --- frontmatter -----------------------------------------------------------------
const fm0: Record<string, unknown> = {
  id: "abc", parent: "__root__", created: "2026-01-01T00:00:00.000Z", modified: "2026-01-02T00:00:00.000Z",
  attachments: ["[[x.png]]"], parentLink: "[[Home]]", children: ["[[c]]"], position: 3,
  tags: ["work", "#Plans", "work"], task: true, color: "#ff0000", due: "2026-02-01", completed: false,
  author: "Me", when: new Date("2026-03-04T05:06:07.000Z"), fn: () => 1, title: "plain title",
};
const sfm = secureFmFrom(fm0);
for (const k of [...SECURE_HEADER_OWNED_KEYS, "tags", "task"]) assert(!Object.prototype.hasOwnProperty.call(sfm, k), `fm drops ${k}`);
eq(sfm.title, "plain title", "a note's own title property is kept (round 7)");
{
  // A frontmatter key literally named __proto__ (JSON.parse makes it an own key).
  const evil = JSON.parse('{"__proto__": {"polluted": true}, "ok": 1}') as Record<string, unknown>;
  const out = secureFmFrom(evil);
  assert(!Object.prototype.hasOwnProperty.call(out, "__proto__"), "an own __proto__ key is dropped");
  assert(!(({}) as Record<string, unknown>).polluted, "no prototype pollution");
  eq(out.ok, 1, "the rest kept");
  eq(out["__proto__ (kept)"], { polluted: true }, "its value kept under a free name (round 8)");
}
{
  // Round 8: the person's own values under a name the header owns, or that
  // the header would lose, are kept under "<name> (kept)" instead of dropped.
  const out = secureFmFrom({ files: ["a"], bodyTags: "x", constructor: 1, prototype: 2, "files (kept)": "theirs" });
  eq(out["files (kept)"], "theirs", "an existing \"(kept)\" key stays as it was");
  eq(out["files (kept 2)"], ["a"], "files moves to the next free name");
  eq(out["bodyTags (kept)"], "x", "bodyTags kept");
  eq(out["constructor (kept)"], 1, "constructor kept");
  eq(out["prototype (kept)"], 2, "prototype kept");
  for (const k of ["files", "bodyTags", "constructor", "prototype"]) assert(!Object.prototype.hasOwnProperty.call(out, k), `no own ${k}`);
  const long = "t".repeat(SECURE_MAX_TAG_LENGTH + 1);
  eq(secureFmFrom({ tags: ["ok", long] })["tags (kept)"], ["ok", long], "a tag too long for a secure tag keeps the whole list");
  eq(secureFmFrom({ tags: ["ok", { a: 1 }] })["tags (kept)"], ["ok", { a: 1 }], "a tag that isn't text keeps the whole list");
  assert(!("tags (kept)" in secureFmFrom({ tags: ["ok", 3] })), "plain tags go to the header only");
  // Round 48: any non-empty completed is done in the plain list: true here, the value kept.
  { const o = secureFmFrom({ completed: "2024-05-01" }); eq([o.completed, o["completed (kept)"]], [true, "2024-05-01"], "completed: a date → done, kept"); }
  eq(secureFmFrom({ completed: true }).completed, true, "control: true stays true");
  assert(!("completed (kept)" in secureFmFrom({ completed: false })), "control: false isn't kept twice");
  // Round 44: "Task" (another case) isn't a task in the plain list: not a secure tag, the list kept.
  eq(secureTagsFrom({ tags: ["Task", "work"] }), ["work"], "Task in another case isn't made a task");
  eq(secureFmFrom({ tags: ["Task", "work"] })["tags (kept)"], ["Task", "work"], "and the list is kept as written");
  eq(secureTagsFrom({ tags: ["task"] }), ["task"], "control: exactly task stays a task");
  // Round 45: the plain list's own test decides (one "#" dropped, nothing trimmed).
  eq(secureTagsFrom({ tags: ["##task", " task", "#task"] }), ["task"], "##task and ' task' aren't tasks there; #task is");
  assert(!!secureFmFrom({ tags: ["##task"] })["tags (kept)"], "and such a list is kept");
  // Round 31: tags differing only in case (one secure tag) keep the list; the same spelling twice doesn't.
  eq(secureFmFrom({ tags: ["Project", "project"] })["tags (kept)"], ["Project", "project"], "case variants keep the whole list");
  assert(!("tags (kept)" in secureFmFrom({ tags: ["Project", "#Project"] })), "control: the same tag with a # isn't lossy");
  // Round 31: YAML comments: the block kept as written.
  assert(yamlHasComment("status: draft  # waiting on legal"), "a trailing comment");
  assert(yamlHasComment("# a note\nstatus: x"), "a comment line");
  assert(!yamlHasComment("url: https://x.test/#top\ntag: a#b"), "control: a URL anchor, a # inside a word");
  // Round 38: an apostrophe in the value doesn't hide the comment.
  assert(yamlHasComment("status: it's done # Bob's call"), "apostrophes around a comment");
  assert(yamlHasComment("title: \"a #b\""), "a # after a space in quotes: kept too (an extra copy, harmless)");
  eq(rawFrontmatterOf("---\nid: a\nx: 1 # c\n---\nbody"), "id: a\nx: 1 # c", "the raw block");
  eq(rawFrontmatterOf("no frontmatter"), null, "no block: null");
  eq(secureFmFrom({ status: "draft" }, "status: draft  # waiting on legal")["frontmatter (kept)"], "status: draft  # waiting on legal", "the commented block kept");
  assert(!("frontmatter (kept)" in secureFmFrom({ status: "draft" })), "control: nothing kept without comments");
  eq(secureFmFrom({ tags: 5 })["tags (kept)"], 5, "a lone number for tags (the header reads only lists and text) is kept");
  eq(secureFmFrom({ task: "yes" })["task (kept)"], "yes", "a task value other than true/false is kept");
  assert(!("task (kept)" in secureFmFrom({ task: false })), "task: false is the default, not kept");
  assert(!("task (kept)" in secureFmFrom({ task: true })), "task: true becomes the task tag");
  for (const k of ["id", "parent", "position", "created", "modified", "attachments", "parentLink", "children", "okfParent", "okfChildren"]) {
    assert(!Object.keys(secureFmFrom({ [k]: "v" })).length, `Stashpad's own ${k} is dropped, not kept`);
  }
}
eq(sfm.color, "#ff0000", "colour kept");
eq(sfm.due, "2026-02-01", "due kept");
eq(sfm.completed, false, "completed kept (false is a value)");
eq(sfm.author, "Me", "author kept");
eq(sfm.when, "2026-03-04T05:06:07.000Z", "a YAML date becomes its ISO text");
assert(!("fn" in sfm), "a function is dropped");
eq(JSON.parse(JSON.stringify(sfm)), sfm, "fm is plain JSON");

eq(secureTagsFrom(fm0), ["work", "Plans", "task"], "list tags, # dropped, deduped, task added");
eq(secureTagsFrom({ tags: "a, b c" }), ["a", "b", "c"], "a string of tags splits");
eq(secureTagsFrom({ task: "yes" }), [], "task must be exactly true");
eq(secureTagsFrom({ tags: [1, null, "x"] }), ["1", "x"], "numbers kept as text, junk dropped");
eq(secureTagsFrom({}), [], "no tags");

// --- header ------------------------------------------------------------------------
const files = [{ id: "f1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", name: "x.png", type: "image/png", size: 3 }];
const h = secureHeaderFor({ fm: fm0, body: "# Hello world\nmore #inline", id: "abc", parent: ROOT_ID, position: 2048, files, now: "NOW" });
eq(h.v, 1, "v1");
eq(h.id, "abc", "id");
eq(h.parent, ROOT_ID, "parent");
eq(h.position, 2048, "position");
eq(h.created, "2026-01-01T00:00:00.000Z", "created from fm");
eq(h.modified, "2026-01-02T00:00:00.000Z", "modified from fm");
eq(h.title, "Hello world", "title from the text, not the frontmatter");
eq(h.tags, ["work", "Plans", "task"], "own tags");
eq(h.bodyTags, ["inline"], "body tags worked out");
eq(h.attachments, [files[0].id], "attachments follow files");
eq(h.files, files, "files");
eq(h.links, [], "no links");
const h2 = secureHeaderFor({ fm: { created: 1700000000000 }, body: "", id: "q", parent: "p", files: [], now: "NOW" });
eq(h2.created, new Date(1700000000000).toISOString(), "numeric created → ISO");
assert(!("modified" in h2), "no modified when none");
assert(!("position" in h2), "no position when none");
assert(!("files" in h2), "no files key without files");
assert(!("bodyTags" in h2), "no body tags without any");
eq(h2.title, "Untitled", "empty text → Untitled");
eq(secureHeaderFor({ fm: {}, body: "x", id: "q", parent: "p", files: [], now: "NOW" }).created, "NOW", "created falls back to now");
eq(secureHeaderFor({ fm: { created: "" }, body: "x", id: "q", parent: "p", files: [], now: "NOW" }).created, "NOW", "empty created falls back");

// --- ids -----------------------------------------------------------------------------
{
  const s = newIdSpace();
  let n = 0;
  const mint = () => `m${++n}`;
  eq(secureIdFor("abc", s, mint), "abc", "a usable id is kept");
  eq(secureIdFor("abc", s, mint), "m1", "a taken id gets a new one");
  eq(secureIdFor("ABC", s, mint), "m2", "an id a secure note can't use gets a new one");
  eq(secureIdFor(null, s, mint), "m3", "no id → new");
  eq(secureIdFor("../x", s, mint), "m4", "path-like id → new");
  let threw = false;
  try { secureIdFor(null, s, () => "abc"); } catch { threw = true; }
  assert(threw, "a mint that only repeats taken ids gives up");
  const t = newIdSpace();
  let k = 0;
  eq(secureIdFor("abc", t, () => `t${++k}`, s.taken), "t1", "a deleted note never takes a live note's id");
  eq(secureIdFor("zz", t, () => `t${++k}`, s.taken), "zz", "a free id is kept in the trash too");
  assert(!s.taken.has("t1"), "the avoided set isn't written to");
}

// --- parents -------------------------------------------------------------------------
{
  const local = new Map([["a", "a"], ["B", "n1"]]);
  const outer = new Map([["p", "p2"]]);
  eq(parentFor(null, [local]), ROOT_ID, "no parent → ROOT");
  eq(parentFor("__root__", [local]), ROOT_ID, "ROOT stays ROOT");
  eq(parentFor("null", [local]), ROOT_ID, "the text null → ROOT");
  eq(parentFor("B", [local, outer]), "n1", "mapped in the bundle");
  eq(parentFor("p", [local, outer]), "p2", "mapped outside the bundle");
  eq(parentFor("zz", [local, outer]), "zz", "an unseen usable id is kept");
  eq(parentFor("ZZ", [local, outer]), ROOT_ID, "an unseen unusable id → ROOT");
  eq(parentFor(489944, [new Map([["489944", "q"]])]), "q", "a YAML number id is read as text");
}

// --- positions -----------------------------------------------------------------------
eq(positionFrom(["a", "b", "c"], "c"), 3072, "third → 3 steps");
eq(positionFrom(["a"], "a"), 1024, "first → one step");
eq(positionFrom(["a"], "z"), undefined, "not listed → none");
eq(positionFrom(undefined, "a"), undefined, "no order → none");
eq(positionFrom(["a"], null), undefined, "no id → none");

// --- sibling order (blind review round 9) ----------------------------------------
{
  const K = (id: string, created: string, extra: Partial<SiblingKeys> = {}): SiblingKeys => ({ id, created, modified: "", title: id, ...extra });
  const ranks = (pl: SiblingPlanner, parent: string, keys: SiblingKeys[]): string[] =>
    keys.map((k) => ({ id: k.id, p: pl.positionFor(parent, k) })).sort((x, y) => (x.p ?? Infinity) - (y.p ?? Infinity)).map((x) => x.id);
  const kids = [K("a", "1"), K("b", "2"), K("c", "3")];
  const roots: LockedRootPlace[] = [
    { rootId: "L", parent: "P", prevSibling: "a", lockedAt: 5 },
    { rootId: "M", parent: "P", prevSibling: "L", lockedAt: 6 },          // anchored to another locked note
    { rootId: "N", parent: "P", prevSibling: "gone", lockedAt: 7 },       // anchor gone → last
    { rootId: "F", parent: "P", prevSibling: null, lockedAt: 8 },         // first
  ];
  const pl = new SiblingPlanner({ order: (p) => (p === "P" ? ["c", "a", "L"] : p === "G" ? ["y", "x"] : []), mode: () => "manual", plainKids: (p) => (p === "P" ? kids : []), lockedRoots: roots });
  eq(ranks(pl, "P", [...kids, K("L", "9"), K("M", "9"), K("N", "9"), K("F", "9")]), ["F", "c", "a", "L", "M", "b", "N"],
    "manual: saved order first, unlisted by created, locked notes after their left neighbour (chained), a lost anchor last");
  eq(ranks(pl, "G", [K("x", "1"), K("y", "2"), K("z", "0")]), ["y", "x", "z"], "a parent inside a group: its saved order, unlisted after");
  eq(pl.positionFor("G", K("z", "0")), undefined, "unlisted inside a group: no position (sorts after, by created)");
  eq(pl.positionFor("P", K("", "1")), undefined, "no id → none");
  // Negative control: the old rule (saved order only) put L where the saved
  // order had it and lost every other locked note's place.
  assert(positionFrom(["c", "a", "L"], "M") === undefined, "control: the saved order alone has no place for M");
  const two = new SiblingPlanner({ order: () => [], mode: () => "manual", plainKids: () => [K("a", "1")], lockedRoots: [
    { rootId: "L2", parent: ROOT_ID, prevSibling: "a", lockedAt: 2 }, { rootId: "L1", parent: ROOT_ID, prevSibling: "a", lockedAt: 1 }] });
  eq(ranks(two, ROOT_ID, [K("L2", "9"), K("a", "1"), K("L1", "9")]), ["a", "L1", "L2"], "two locked on one anchor: the older nearest it");
  // Round 37: the saved order still holds a deleted note's id (A), the locked
  // note's left neighbour: the plain list shows C then the locked B, not B first.
  const stale = new SiblingPlanner({ order: () => ["A", "B", "C"], mode: () => "manual", plainKids: () => [K("C", "1")], lockedRoots: [
    { rootId: "B", parent: ROOT_ID, prevSibling: "A", lockedAt: 1 }] });
  eq(ranks(stale, ROOT_ID, [K("B", "9"), K("C", "1")]), ["C", "B"], "a left neighbour only the saved order still names: last, as the plain list");

  // Sort modes: the plain list's sort, a locked note slotted between the
  // notes it sorts between (its keys known only when its group is read).
  const desc = new SiblingPlanner({ order: () => ["a", "b"], mode: () => "created-desc", plainKids: () => [K("a", "2026-01-01"), K("b", "2026-03-01")], lockedRoots: [] });
  const pa = desc.positionFor(ROOT_ID, K("a", "2026-01-01"))!, pb = desc.positionFor(ROOT_ID, K("b", "2026-03-01"))!;
  assert(pb < pa, "created-desc: newer first (not the saved order)");
  const pr = desc.positionFor(ROOT_ID, K("r", "2026-02-01"))!;
  assert(pb < pr && pr < pa, "a locked note sorted between its neighbours");
  const pz = desc.positionFor(ROOT_ID, K("z", "2027-01-01"))!;
  assert(pz < pb, "a newest locked note goes first");
  eq(desc.positionFor(ROOT_ID, K("a", "2026-01-01")), pa, "a position, once given, stays");
  // Round 10: a locked note whose place the plain list records goes where
  // that list draws it under a sorted parent: before the first note created
  // after it (here none: last), not where the sort would put it.
  const lz = new SiblingPlanner({ order: () => [], mode: () => "created-desc", plainKids: () => [K("a", "2026-01-01"), K("b", "2026-03-01")],
    lockedRoots: [{ rootId: "z", parent: ROOT_ID, prevSibling: null, lockedAt: Date.parse("2027-01-01") }] });
  eq(ranks(lz, ROOT_ID, [K("z", "2027-01-01"), K("a", "2026-01-01"), K("b", "2026-03-01")]), ["b", "a", "z"], "a recorded locked note as the plain list draws it");
  const lf = new SiblingPlanner({ order: () => [], mode: () => "created-asc", plainKids: () => [K("a", "2026-01-01"), K("b", "2026-03-01")],
    lockedRoots: [{ rootId: "z", parent: ROOT_ID, prevSibling: null, lockedAt: Date.parse("2026-02-01") }] });
  eq(ranks(lf, ROOT_ID, [K("z", "2026-02-01"), K("a", "2026-01-01"), K("b", "2026-03-01")]), ["a", "z", "b"], "created-asc: between, by created");
  // Round 15: Lock folder anchors each locked note to the one before it; a
  // long chain is placed in order and quickly (it was worse than quadratic).
  {
    const n = 3000;
    const chain: LockedRootPlace[] = Array.from({ length: n }, (_, i) => ({ rootId: `L${i}`, parent: ROOT_ID, prevSibling: i === 0 ? "a" : `L${i - 1}`, lockedAt: i }));
    const t0 = Date.now();
    const cp = new SiblingPlanner({ order: () => ["a", "b"], mode: () => "manual", plainKids: () => [K("a", "1"), K("b", "2")], lockedRoots: chain });
    const pa2 = cp.positionFor(ROOT_ID, K("a", "1"))!, pb2 = cp.positionFor(ROOT_ID, K("b", "2"))!;
    const pl0 = cp.positionFor(ROOT_ID, K("L0", "9"))!, plN = cp.positionFor(ROOT_ID, K(`L${n - 1}`, "9"))!;
    assert(Date.now() - t0 < 2000, "a 3000-long chain placed in under 2 s");
    assert(pa2 < pl0 && pl0 < plN && plN < pb2, "the chain sits after its anchor, in order, before the next note");
    let inOrder = true;
    for (let i = 1; i < n; i++) if (!(cp.positionFor(ROOT_ID, K(`L${i - 1}`, "9"))! < cp.positionFor(ROOT_ID, K(`L${i}`, "9"))!)) { inOrder = false; break; }
    assert(inOrder, "every link of the chain after the one before it");
  }
  const az = new SiblingPlanner({ order: () => [], mode: () => "title-az", plainKids: () => [K("n10", "1", { title: "Item 10" }), K("n2", "2", { title: "item 2" })], lockedRoots: [] });
  assert(az.positionFor(ROOT_ID, K("n2", "2", { title: "item 2" }))! < az.positionFor(ROOT_ID, K("n10", "1", { title: "Item 10" }))!, "title A→Z: numeric, case-insensitive");
  const mod = new SiblingPlanner({ order: () => [], mode: () => "modified-desc", plainKids: () => [K("a", "1", { modified: "5" }), K("b", "2")], lockedRoots: [] });
  assert(mod.positionFor(ROOT_ID, K("a", "1", { modified: "5" }))! < mod.positionFor(ROOT_ID, K("b", "2"))!, "modified-desc: falls back to created when there's no modified");
}

// --- bundles -------------------------------------------------------------------------
const enc = new TextEncoder();
const split = (t: string): { fm: Record<string, unknown>; body: string } => {
  // A tiny frontmatter reader for the test (key: value, and key: [a, b]).
  if (!t.startsWith("---\n")) return { fm: {}, body: t };
  const end = t.indexOf("\n---", 4);
  const fm: Record<string, unknown> = {};
  for (const line of t.slice(4, end).split("\n")) {
    const m = /^(\w+):\s*(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2];
    fm[m[1]] = v.startsWith("[") ? v.slice(1, -1).split(",").map((x) => x.trim()).filter(Boolean) : v;
  }
  return { fm, body: t.slice(end + 5).replace(/^\n/, "") };
};
const bundle: Record<string, Uint8Array> = {
  "manifest.json": enc.encode(JSON.stringify({
    stashSchema: 1, rootIds: ["r1"],
    companions: [{ i: 0, noteStem: "child", name: "child.md.edtz" }, { i: 9, noteStem: "child", name: "gone" }],
    attachmentCompanions: [{ i: 1, attName: "pic.png", name: "pic.png.edtz" }],
  })),
  "notes/root.md": enc.encode("---\nid: r1\nparent: __root__\n---\nRoot text ![[pic.png]] and ![[Folder/pic.png|alias]]"),
  "notes/child.md": enc.encode("---\nid: c1\nparent: r1\nattachments: [[[doc.pdf]]]\n---\nChild"),
  "attachments/pic.png": new Uint8Array([1]),
  "attachments/doc.pdf": new Uint8Array([2]),
  "attachments/spare.txt": new Uint8Array([3]),
  "companions/0": new Uint8Array([4]),
  "companions/1": new Uint8Array([5]),
};
const pb = parseBundle(bundle, split);
eq(pb.notes.map((n) => n.entry), ["notes/child.md", "notes/root.md"], "notes found (sorted by entry)");
const root = pb.notes.find((n) => n.entry === "notes/root.md")!;
const child = pb.notes.find((n) => n.entry === "notes/child.md")!;
eq(root.attachments, ["pic.png"], "embeds by name and by path collapse to one attachment");
eq(child.attachments, ["doc.pdf"], "a frontmatter-listed attachment counts");
eq(child.companions, [0], "the note's companion (a missing entry ignored)");
eq(root.companions, [], "no companions on the root");
eq([...pb.attachmentCompanions.entries()], [["pic.png", [1]]], "attachment companions by bundle name");
eq(pb.companionNames.get(0), "child.md.edtz", "companion name kept");
eq(pb.unused, ["spare.txt"], "an attachment no note uses");
eq(pb.rootIds, ["r1"], "manifest roots");
{ // 0.707.2: a locked note's versions aren't an attached file
  const b = parseBundle({ "manifest.json": enc.encode(JSON.stringify({ companions: [{ i: 0, noteStem: "a", name: "a.md.edtz" }, { i: 1, noteStem: "a", name: "history.jsonl", history: true }] })),
    "notes/a.md": enc.encode("---\nid: a1\n---\nA"), "companions/0": enc.encode("x"), "companions/1": enc.encode("{}") }, split);
  eq([b.notes[0].companions, [...b.companionNames.values()], b.history, pb.history], [[0], ["a.md.edtz"], true, false], "versions left out but known about, the file beside it kept");
}
let threw = false;
try { parseBundle({ "notes/a.md": enc.encode("x") }, split); } catch { threw = true; }
assert(threw, "no manifest → not a note package");
threw = false;
try { parseBundle({ "manifest.json": enc.encode("{nope") }, split); } catch { threw = true; }
assert(threw, "an unreadable manifest refuses");
eq(parseBundle({ "manifest.json": enc.encode("{}") }, split).notes, [], "an empty package has no notes");

// --- embedded notes in a sealed group (round 7) -------------------------------------
{
  const e2: Record<string, Uint8Array> = {
    "manifest.json": enc.encode(JSON.stringify({ stashSchema: 1, rootIds: [], sourceFolder: "Lock/F", attachmentOrigins: { "X.md": "Projects/X.md", "Y.md": "Lock/F/Y.md" } })),
    "notes/X.md": enc.encode("---\nid: x1\n---\nthe group's own X"),
    "notes/Y.md": enc.encode("---\nid: y1\n---\nY"),
    "attachments/X.md": enc.encode("Projects' X, only copy"),
    "attachments/Y.md": enc.encode("Y"),
    "attachments/Z.md": enc.encode("Z"),
  };
  const b2 = parseBundle(e2, split);
  eq(b2.sourceFolder, "Lock/F", "source folder read");
  eq(embedIsOwnNote(b2, e2, "X.md"), false, "same name, from elsewhere: not the group's note (kept as a file)");
  eq(embedIsOwnNote(b2, e2, "Y.md"), true, "same name, from the group's folder: the group's own note");
  eq(embedIsOwnNote(b2, e2, "Z.md"), false, "no note of that name: kept as a file");
  const b3 = parseBundle({ ...e2, "manifest.json": enc.encode(JSON.stringify({ stashSchema: 1 })) }, split);
  eq(embedIsOwnNote(b3, e2, "X.md"), true, "no origins recorded (older bundle): by name, as before");
}

// --- parents first -------------------------------------------------------------------
{
  const mk = (id: string, parent: string) => ({ fm: { id, parent } });
  const ns = [mk("c", "b"), mk("b", "a"), mk("a", ROOT_ID), mk("x", "y"), mk("y", "x")];
  const order = parentsFirst(ns).map((n) => n.fm.id);
  eq(order.slice(0, 3), ["a", "b", "c"], "parents before children");
  eq(order.length, 5, "a cycle's notes are still all there");
  eq(new Set(order).size, 5, "each once");
}

// --- parked old copies -------------------------------------------------------------
eq(isConvertedOldCopy("A/S", "A/S/_old-key/converted/x1.stashenc"), true, "a parked bundle");
eq(isConvertedOldCopy("A/S", "A/S/_old-key/converted/_locked/g/0.stashpart"), true, "a parked part");
eq(isConvertedOldCopy("A/S", "A/S/_old-key/converted/_old-bundles/g.stashold"), true, "a split's old copy moved aside");
eq(isConvertedOldCopy("A/S", "a/s/_OLD-KEY/converted/x.STASHENC"), true, "case-insensitive");
eq(isConvertedOldCopy("A/S", "A/S/_old-key/converted/note.md"), false, "a plain note there is a plain file");
eq(isConvertedOldCopy("A/S", "A/S/_old-key/k1/x.stashenc"), false, "Replace key's own folder isn't the conversion's");
eq(isConvertedOldCopy("A/S", "A/S2/_old-key/converted/x.stashenc"), false, "another folder");
eq(isConvertedOldCopy("A/S", "A/S/_old-key/converted/../x.stashenc"), false, "no dot segments");

// --- types ---------------------------------------------------------------------------
eq(secureTypeForName("A.PNG"), "image/png", "by extension, any case");
eq(secureTypeForName("x.edtz"), "", "unknown → empty");
eq(secureTypeForName("noext"), "", "no extension → empty");

// --- words ---------------------------------------------------------------------------
const base: ConvertAnalysis = {
  notes: 3, locked: 2, lockedSplit: 1, trashSealed: 1, trashPlain: 1, files: 2, totalBytes: 2048,
  largestBytes: 10 * 1024 * 1024, freeBytes: 1024, homeText: true, linksIn: 1, leftovers: 2, blockers: [], blockerNames: [],
};
const w = convertAnalysisWords("F", base);
assert(!w.blocked, "nothing in the way");
{ // 0.707.3: earlier versions, said before and after
  const said = (r: object) => convertAnalysisWords("F", { ...base, ...r }).lines.filter((l) => l.includes("earlier versions")).map((l) => l.startsWith("If "));
  eq([said({}), said({ history: 2 }), said({ locked: 0 }), said({ locked: 0, trashSealed: 0 })], [[true], [false], [true], []], "maybe in locked files, for sure beside the notes, or none");
  const out = (history: boolean) => convertOutcomeWords("F", { notes: 1, trashed: 0, files: 0, unpurged: 0, parked: 1, unparked: 0, history }).includes("Earlier versions");
  eq([out(true), out(false)], [true, false], "and in the report, when there were any");
}
assert(!!w.warn, "too little memory warns");
assert(w.lines.some((l) => l.includes("3 notes")), "counts notes");
assert(w.lines.some((l) => l.includes("2 locked groups") && l.includes("1 split")), "counts locked groups");
assert(w.lines.some((l) => l.includes("2 groups of deleted notes")), "counts the trash");
assert(w.lines.some((l) => l.includes("Home note")), "says the Home text moves");
assert(w.lines.some((l) => l.includes("stop working")), "warns about links in");
assert(convertAnalysisWords("F", { ...base, documentsOutside: 2 }).lines.some((l) => l.startsWith("2 canvases or bases outside") && l.includes("readable")), "0.678.2: says which documents stay readable");
assert(!w.lines.some((l) => l.includes("canvas")), "and nothing when there are none");
const w2 = convertAnalysisWords("F", { ...base, freeBytes: null, largestBytes: 0, blockers: ["x"] });
assert(w2.blocked, "a blocker blocks");
eq(w2.warn, null, "no memory warning without a locked file");
eq(convertAnalysisWords("F", { ...base, freeBytes: 1e12 }).warn, null, "enough memory: no warning");
assert(convertAnalysisWords("F", { ...base, history: 3 }).lines.some((l) => l.includes("history") && l.includes("encrypted")), "note history: kept, encrypted");
assert(!w.lines.some((l) => l.includes("history of earlier versions")), "no history line without history");
// Round 61: other folders using a note in it as their new-note template.
assert(convertAnalysisWords("F", { ...base, templatesIn: 2 }).lines.some((l) => l.includes("2 other folders use a note in it as their new-note template")), "templates used elsewhere: said");
assert(convertAnalysisWords("F", { ...base, templatesIn: 1 }).lines.some((l) => l.includes("1 other folder uses") && l.includes("That folder stops")), "one: singular");
assert(!w.lines.some((l) => l.includes("new-note template")), "no template line without one");
assert(convertIntroWords("F").some((p) => p.includes("File recovery")), "the plain-copies warning is in the intro (§10)");
const o = convertOutcomeWords("F", { notes: 1, trashed: 0, files: 1, unpurged: 0, parked: 0, unparked: 0 });
assert(o.includes("1 note") && o.includes("1 file") && !o.includes("Deleted"), "outcome counts");
assert(convertOutcomeWords("F", { notes: 2, trashed: 1, files: 0, unpurged: 2, parked: 1, unparked: 1 }).includes("still there in plain text"), "unpurged files are said");
assert(convertOutcomeWords("F", { notes: 1, trashed: 0, files: 0, unpurged: 0, parked: 0, unparked: 0, unfinished: true }).includes("Finish converting"), "a tidy-up that stopped points to Finish converting");
for (const s of [...convertIntroWords("Secret Name"), ...w.lines]) assert(!/BODY|TITLE/.test(s), "no note text in the words");

// --- Stashpad's own records (blind review round 10) ----------------------------
{
  const F = "Work/Pad";
  assert(namesFolder({ action: "create", payload: { path: "Work/Pad/Secret title.md" } }, F), "a note path in it, nested");
  assert(namesFolder({ folder: "Work/Pad" }, F), "the folder itself");
  assert(!namesFolder({ path: "Work/Pad2/x.md" }, F), "control: a folder whose name starts the same isn't it");
  assert(!namesFolder({ path: "Other/x.md", n: 3 }, F), "control: another folder");
  assert(!namesFolder({ folder: "Other", title: "Work/Pad" }, "Work/Pad"), "round 15: a title equal to the folder's path isn't it");
  assert(namesFolder({ folder: "/Work/Pad/" }, "Work/Pad"), "a folder field with slashes around it is it");
  const log = ['{"a":1,"path":"Work/Pad/T one.md"}', "not json", '{"a":2,"path":"Other/x.md"}', ""].join("\n");
  eq(jsonlWithoutFolder(log, F), ["not json", '{"a":2,"path":"Other/x.md"}', ""].join("\n"), "its lines go; other lines and non-JSON lines stay");
  eq(jsonlWithoutFolder('{"path":"Other/x.md"}\n', F), null, "nothing about it: unchanged");
  // Round 55: plain-text logs (errors.log, the debug trace).
  assert(textNamesFolder("[write] save-body Work/Pad/Secret title-ab12.md: EIO", F), "a failed write's path in it");
  assert(textNamesFolder("ENOENT: no such file or directory, open '/vault/base/Work/Pad/Secret.md'", F), "the whole path on disk");
  assert(textNamesFolder('+12ms write:fail {"op":"save-body","path":"Work/Pad/T.md"}', F), "a trace line's JSON");
  assert(!textNamesFolder("[write] create Work/Pad: EIO", F), "control: the folder's own bare path isn't a title");
  assert(!textNamesFolder("[write] save-body Work/Pad2/x.md: EIO", F), "control: a folder whose name starts the same");
  assert(!textNamesFolder("[write] save-body Other/x.md: EIO", F), "control: another folder");
  assert(textNamesFolder('{"path":"Q\\"s/x.md"}', 'Q"s'), "a folder name with a quote, JSON-escaped");
  assert(textNamesFolder("EIO: i/o error, open 'C:\\vault\\Work\\Pad\\Secret.md'", F), "a Windows path on disk");
  assert(textNamesFolder('{"message":"EIO: open \'C:\\\\vault\\\\Work\\\\Pad\\\\Secret.md\'"}', F), "a Windows path inside JSON");
  assert(!textNamesFolder("EIO: i/o error, open 'C:\\vault\\Work\\Pad2\\x.md'", F), "control: a Windows path in a folder whose name starts the same");
  const tr = ["+1ms render:sched", '+2ms write:fail {"path":"Work/Pad/T.md"} (x2)', "+3ms other"].join("\n");
  eq(textLogWithoutFolder(tr, F, "lines"), "+1ms render:sched\n+3ms other", "trace: its lines go");
  eq(textLogWithoutFolder(tr.replace("Work/Pad/", "Other/"), F, "lines"), null, "trace: nothing about it: unchanged");
  const el = [
    "2026-12-03T10:00:00.000Z · desktop · Stashpad 0.637.0\n[write] save-body Other/a.md: EIO\n  at x (plugin:stashpad:1:2)",
    "2026-12-03T10:01:00.000Z · desktop · Stashpad 0.637.0\n[write] save-body Work/Pad/Secret.md: EIO\nError: EIO\n    at y",
    "2026-12-03T10:02:00.000Z · desktop · Stashpad 0.637.0\n[error] boom",
  ].join("\n\n");
  eq(textLogWithoutFolder(el, F, "entries"), [el.split("\n\n")[0], el.split("\n\n")[2]].join("\n\n"), "errors.log: the whole entry goes (its stack too), the others stay");
  eq(textLogWithoutFolder(el.replace("Work/Pad/", "Other/"), F, "entries"), null, "errors.log: nothing about it: unchanged");
  // Two errors logged at once into a new file: glued, no separator (seen live).
  const glued = el.split("\n\n")[1] + el.split("\n\n")[0];
  eq(textLogWithoutFolder(glued, F, "entries"), el.split("\n\n")[0], "errors.log: a glued entry about another folder stays");
  eq(textLogWithoutFolder(el.split("\n\n")[0] + el.split("\n\n")[1], F, "entries"), el.split("\n\n")[0], "errors.log: glued the other way round too");
  const core = {
    lockedSubtrees: [{ folder: "Work/Pad", title: "T", blob: "Work/Pad/T.stashenc" }, { folder: "Other", title: "U", blob: "Other/U.stashenc" }],
    pinnedNotes: [{ folder: "Work/Pad", id: "a" }], reEncryptWatch: [{ folder: "Work/Pad/", rootId: "x", title: "T" }],
    lastSubmitted: { "Work/Pad": "text", Other: "keep" }, draftAppendTargets: { "Work/Pad": { label: "T" } },
    encryptionPendingFolders: { "Work/Pad": 1 }, composerDrafts: { k1: { folder: "Work/Pad", text: "  ", edit: { openMd: "T" } }, k1b: { folder: "Work/Pad", text: "typed" }, k2: { folder: "Other", text: "keep" } },
    focusTimer: { folder: "Work/Pad", path: "Work/Pad/T.md", title: "T" }, hotkeys: { x: 1 },
  };
  const out = settingsWithoutFolder(core, F)!;
  eq((out.lockedSubtrees as unknown[]).length, 1, "locked notes: its go");
  eq((out.pinnedNotes as unknown[]).length, 0, "pins: its go");
  eq((out.reEncryptWatch as unknown[]).length, 0, "re-lock watch: its go (a trailing slash too)");
  eq(out.lastSubmitted, { Other: "keep" }, "sent text: its go, others stay");
  eq(out.draftAppendTargets, {}, "append targets");
  eq(out.encryptionPendingFolders, {}, "pending Encrypt again");
  eq(Object.keys(out.composerDrafts as object), ["k1b", "k2"], "drafts: its empty one goes; one with typed text is kept (round 17)");
  // Round 59: a saved copy (backup, data.json.*) loses the typed one too; other folders' drafts stay.
  eq(Object.keys(settingsWithoutFolder(core, F, { copy: true })!.composerDrafts as object), ["k2"], "a copy: its typed draft goes too, another folder's stays");
  eq(out.focusTimer, null, "a focus timer on one of its notes goes");
  eq(out.hotkeys, { x: 1 }, "everything else kept");
  eq((core.pinnedNotes as unknown[]).length, 1, "the original isn't changed");
  eq(settingsWithoutFolder({ hotkeys: {}, pinnedNotes: [{ folder: "Other", id: "b" }] }, F), null, "nothing about it: null");
  const words = convertOutcomeWords("F", { notes: 1, trashed: 0, files: 0, unpurged: 0, parked: 0, unparked: 0, unpurgedOutside: 2, changedAfter: 1 });
  assert(words.includes("2 plain files outside the folder"), "outside leftovers said");
  assert(words.includes("1 locked file changed") && words.includes("Don't delete it"), "a changed locked file said, and kept");
}

{
  assert(isConvertedChangedCopy("A/B", "A/B/_changed-abc123def456.stashenc"), "a changed copy at the top");
  assert(isConvertedChangedCopy("A/B", "A/B/trash/_changed-abc123.stashenc"), "a changed copy in trash/");
  assert(!isConvertedChangedCopy("A/B", "A/B/_changed-x.md"), "control: not a locked file");
  assert(!isConvertedChangedCopy("A/B", "A/B/sub/_changed-abc.stashenc"), "control: another subfolder");
  assert(isConvertedChangedCopy("A/B", "A/B/trash/from-Old Pad/_changed-abc123.stashenc"), "a changed copy in a folded folder's trash");
  assert(!isConvertedChangedCopy("A/B", "A/B/trash/_locked/_changed-abc123.stashenc"), "control: not in the parts folder");
  assert(!isConvertedChangedCopy("A/B", "A/BC/_changed-abc.stashenc"), "control: another folder");
  assert(!isConvertedChangedCopy("A/B", "A/B/My title.stashenc"), "control: a titled locked file");
}

{
  // Round 16: Stashpad's JSON record files.
  const F = "Work/Pad";
  const ren = { mode: "date", at: "T", renames: [{ from: "Work/Pad/A title.md", to: "Work/Pad/2026 A title.md" }, { from: "Other/x.md", to: "Other/y.md" }] };
  eq(jsonWithoutFolderRecords(ren, F), { mode: "date", at: "T", renames: [{ from: "Other/x.md", to: "Other/y.md" }] }, "a rename log keeps other folders' renames");
  const mig = { ts: "T", moves: [{ folder: "Work/Pad", from: "a", to: "b", ok: true }, { folder: "Other", from: "c", to: "d", ok: true }] };
  eq((jsonWithoutFolderRecords(mig, F) as { moves: unknown[] }).moves.length, 1, "a migration journal: its moves go (by folder field)");
  const st = { id1: { parent: null, path: "Work/Pad/T.md" }, id2: { parent: null, path: "Other/U.md" } };
  eq(jsonWithoutFolderRecords(st, F), { id2: { parent: null, path: "Other/U.md" } }, "a record map: its records go");
  eq(jsonWithoutFolderRecords({ ts: "T", moves: [{ from: "Other/x", to: "Other/y" }] }, F), null, "nothing about it: null");
  eq(jsonWithoutFolderRecords([{ path: "Work/Pad/x.md" }, { path: "Work/Pad2/y.md" }], F), [{ path: "Work/Pad2/y.md" }], "a top-level array; a look-alike folder kept");
  eq(jsonWithoutFolderRecords("Work/Pad/x", F), null, "not a record file: untouched");
}

{
  // Round 19: titles as the plain list sorts them.
  eq(plainListTitle("**Zebra** notes\nmore"), "Zebra notes", "inline Markdown stripped");
  eq(plainListTitle("intro line\n\n## The Heading\ntext"), "The Heading", "the first heading wins, wherever it is");
  eq(plainListTitle("```\n# not a heading\n```\n## Real one"), "Real one", "a # inside a code fence isn't a heading; the real one after it is");
  eq(plainListTitle(""), "", "empty");
  // Sorted by these, "**Zebra** notes" comes after "Apple" (round 19's case).
  const z = new SiblingPlanner({ order: () => [], mode: () => "title-az", plainKids: () => [
    { id: "z", created: "1", modified: "", title: plainListTitle("**Zebra** notes") },
    { id: "a", created: "2", modified: "", title: plainListTitle("Apple") }], lockedRoots: [] });
  assert(z.positionFor(ROOT_ID, { id: "a", created: "2", modified: "", title: "Apple" })! < z.positionFor(ROOT_ID, { id: "z", created: "1", modified: "", title: "Zebra notes" })!, "Apple before Zebra");
  // Split logs: the copies made for the folder go, the entry and others stay.
  const log = { version: 1, runId: "r", entries: [{ original: "Other/a.png", holder: "Other", copies: [{ folder: "Work/Pad", path: "Work/Pad/a.png", notes: ["Work/Pad/T.md"] }, { folder: "Else", path: "Else/a.png", notes: ["Else/U.md"] }] }] };
  const nl = splitLogWithoutFolder(log, "Work/Pad") as { entries: { copies: unknown[] }[] };
  eq(nl.entries[0].copies.length, 1, "the folder's copy goes, another folder's stays");
  eq(splitLogWithoutFolder({ entries: [{ copies: [{ folder: "Else", notes: [] }] }] }, "Work/Pad"), null, "nothing about it: null");
  // Note templates.
  eq(settingsWithoutFolder({ noteTemplates: { "Work/Pad": "Work/Pad/Template.md", Other: "Other/T.md" } }, "Work/Pad"), { noteTemplates: { Other: "Other/T.md" } }, "its note template setting goes");
  // Round 24: another folder's composer appending to a note in it.
  const tg = (folder: string, path: string) => ({ id: "x", label: "T", path, folder, mode: "append" });
  eq(settingsWithoutFolder({ draftAppendTargets: { Other: tg("Work/Pad", "Work/Pad/Secret-x.md"), Else: tg("Else", "Else/Keep-y.md"), "Work/Pad": tg("Else", "Else/Keep-y.md") } }, "Work/Pad"),
    { draftAppendTargets: { Else: tg("Else", "Else/Keep-y.md") } }, "append targets: its own and ones pointing into it go");
  eq(settingsWithoutFolder({ draftAppendTargets: { Other: { id: "x", path: "Work/Pad/Secret-x.md", folder: "", mode: "append" } } }, "Work/Pad"),
    { draftAppendTargets: {} }, "append target matched by its path too");
}

// --- 0.648.0: continuous-review fixes (C2-1, C2-2, C2-4) --------------------------
{
  // C2-2: the order / sort sidecars are read strictly: a file that's there
  // but isn't a JSON object is null (the run refuses), never an empty order.
  eq(parseOrderSidecar('{"__root__":["a","b"],"a":[42,"c",null,""],"bad":"x"}'), { __root__: ["a", "b"], a: ["42", "c"] },
    "order: lists kept, a number read as its digits, junk entries and a non-list parent skipped");
  eq([parseOrderSidecar("{not json"), parseOrderSidecar("[1,2]"), parseOrderSidecar("null"), parseOrderSidecar('{"a":')], [null, null, null, null],
    "order: damaged, cut short, a list or null: unreadable (null), not an empty order");
  eq([parseOrderSidecar("{}"), parseOrderSidecar(""), parseOrderSidecar(" \n")], [{}, {}, {}], "order: an empty object, or an empty file, is an empty order (nothing to lose)");
  const evil = parseOrderSidecar('{"__proto__":["p"],"constructor":["c"]}');
  assert(!!evil && Object.getPrototypeOf(evil) === null && Array.isArray(evil["__proto__"]) && evil.constructor?.[0] === "c",
    "order: __proto__ / constructor are plain keys (no prototype pollution, no inherited lookups)");
  const modes = ["manual", "title-az", "created-desc"];
  eq(parseSortSidecar('{"__root__":"title-az","a":"bogus","b":3}', modes), { __root__: "title-az" }, "sort: only known modes kept");
  eq([parseSortSidecar("{oops", modes), parseSortSidecar('"x"', modes)], [null, null], "sort: unreadable is null");
  // C2-1 / C2-4: the outcome words.
  const base = { notes: 1, trashed: 0, files: 0, unpurged: 0, parked: 0, unparked: 0 };
  const busy = convertOutcomeWords("F", { ...base, unfinished: true, indexBusy: true });
  assert(busy.includes("still indexing") && busy.includes("Finish converting") && !busy.includes("stopped part-way"), "C2-1: an index still filling is said as such, with where to finish");
  assert(convertOutcomeWords("F", { ...base, unfinished: true }).includes("stopped part-way"), "C2-1: any other stop keeps its words");
  const one = convertOutcomeWords("F", { ...base, trashedOutside: 1 });
  const two = convertOutcomeWords("F", { ...base, trashedOutside: 2 });
  assert(one.includes("1 plain file outside the folder") && one.includes("was moved to the trash") && one.includes("readable"), "C2-4: one file moved to the trash outside is said");
  assert(two.includes("2 plain files outside the folder") && two.includes("were moved to the trash"), "C2-4: and several");
  assert(!convertOutcomeWords("F", base).includes("trash"), "C2-4: nothing said when none");
}
