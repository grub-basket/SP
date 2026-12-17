/* 0.689.0 (RL-12): plain files in a secure folder become encrypted notes, and back. */
import { IMPORTED_KEY, heldBack, linkTargets, pointLinks, importedWords, noteFromText, planImport, textFromNote } from "../../src/secure-import";
import { secureHeaderFor } from "../../src/secure-convert";
import { splitForImport, serializeNote } from "../../src/stash-package";
import { ROOT_ID } from "../../src/types";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
declare const __assert: (c: unknown, m: string) => void;

const n = (rel: string, id: string | null = null, parent: string | null = null, attached: string[] = []) => ({ rel, note: { id, parent }, attached });
const plan = (f: Parameters<typeof planImport>[0]) => planImport(f).map((p) => [p.key, p.kind, p.parent, p.files]);

__eq(plan([n("a.md"), { rel: "b.pdf" }]), [["a.md", "note", null, []], ["b.pdf", "file", null, ["b.pdf"]]], "a note and a file");
__eq(plan([n("trip.md", null, null, ["pic.png", "elsewhere.png"]), { rel: "pic.png" }]), [["trip.md", "note", null, ["pic.png"]]], "an attached file goes with its note");
__eq(plan([n("a.md", null, null, ["p.png"]), n("b.md", null, null, ["p.png"]), { rel: "p.png" }]).map((x) => x[3]), [["p.png"], ["p.png"]], "attached to two notes: with both");
__eq(plan([n("a.md", null, null, ["b.md"]), n("b.md")]).length, 2, "an embedded note is a note of its own");
__eq(plan([n("d/e/x.md"), { rel: "d/y.txt" }]), [["d/", "folder", null, []], ["d/e/", "folder", "d/", []], ["d/e/x.md", "note", "d/e/", []], ["d/y.txt", "file", "d/", ["d/y.txt"]]], "folders become notes, parents first");
__eq(plan([n("d/x.md", null, null, ["d/_attachments/p.png"]), { rel: "d/_attachments/p.png" }]).map((x) => x[0]), ["d/", "d/x.md"], "no note for a folder with nothing of its own");
__eq(plan([{ rel: "_attachments/p.png" }]), [["_attachments/p.png", "file", null, ["_attachments/p.png"]]], "nor for an attachments folder");
__eq(plan([n("a.md", "c1", "p1"), n("z.md", "p1", ROOT_ID)]), [["z.md", "note", null, []], ["a.md", "note", "z.md", []]], "Stashpad's own notes keep their parents");
__eq(plan([n("a.md", "a1", "b1"), n("b.md", "b1", "a1"), n("c.md", "c1", "a1")]).map((x) => [x[0], x[2]]), [["a.md", null], ["b.md", null], ["c.md", "a.md"]], "a loop of parents is cut");
__eq(plan([n("a.md", "a1", "a1"), n("b.md", "gone", "nowhere")]).map((x) => x[2]), [null, null], "its own parent, or one that isn't here");
const long = Array.from({ length: 20_000 }, (_, i) => n(`n${String(i).padStart(5, "0")}.md`, `i${i}`, i < 19_999 ? `i${i + 1}` : null));
__eq([planImport(long).length, planImport(long)[0].key], [20_000, "n19999.md"], "a very deep tree");

const held = (f: Parameters<typeof planImport>[0], ...busy: string[]) => [...heldBack(planImport(f), (r) => busy.includes(r))].sort();
const trip = [n("a.md", "a1", null, ["p.png", "q.png"]), n("b.md", null, null, ["q.png"]), n("c.md", "c1", "a1"), n("d/e.md"), { rel: "p.png" }, { rel: "q.png" }, { rel: "z.pdf" }];
__eq(held(trip), [], "nothing is open");
__eq(held(trip, "p.png"), ["a.md", "b.md", "c.md", "p.png", "q.png"], "an open picture: its note waits, the note sharing a picture, and what's under them");
__eq(held(trip, "b.md"), ["a.md", "b.md", "c.md", "p.png", "q.png"], "and the other way round");
__eq([held(trip, "d/e.md"), held(trip, "z.pdf"), held(trip, "c.md")], [["d/e.md"], ["z.pdf"], ["c.md"]], "nothing else waits");
__eq(held(planImport(long).length ? long : [], "n19999.md").length, 20_000, "a very deep tree waits for its top");

const links = "![[a/p.png|200]] [[doc.pdf#page=2]] ![x](pics/my%20p.png) [y](<b c.pdf#page=1>) [w](https://x.y/z.png) ![[p.png]] [n](mailto:a@b.c)";
__eq(linkTargets(links).map((l) => `${l.embed ? "!" : ""}${l.target}`), ["!a/p.png", "doc.pdf", "!p.png", "!pics/my p.png", "b c.pdf"], "links of every kind, not web addresses");
__eq(pointLinks(links, () => null), links, "left as they are");
__eq(pointLinks(links, (t) => ({ "a/p.png": "p.png", "pics/my p.png": "my p (1).png", "b c.pdf": "d e.pdf", "p.png": "p 2.png" } as Record<string, string>)[t] ?? null),
  "![[p.png|200]] [[doc.pdf#page=2]] ![x](my%20p%20%281%29.png) [y](<d e.pdf#page=1>) [w](https://x.y/z.png) ![[p 2.png]] [n](mailto:a@b.c)", "each to its own, in one pass");

const odd = "![](Screenshot%20(1).png) | ![[p.png\\|200]] | [z](a(b.png)";
__eq(linkTargets(odd).map((l) => l.target), ["p.png", "Screenshot (1).png"], "brackets in a name, and a size in a table");
__eq(pointLinks(odd, (t) => `n-${t}`), "![](n-Screenshot%20%281%29.png) | ![[n-p.png\\|200]] | [z](a(b.png)", "and those pointed elsewhere");

__eq(linkTargets(`![](data:image/png;base64,${"A".repeat(12_000_000)}) ![](x.png)`).map((l) => l.target), ["x.png"], "a big picture inside the text");

// there and back
const o = { write: serializeNote as never, read: (b: string) => splitForImport(b).fm };
const back = (rel: string, text: string, edit?: (h: ReturnType<typeof secureHeaderFor>, b: string) => [ReturnType<typeof secureHeaderFor>, string]) => {
  const { fm, body } = splitForImport(text), x = noteFromText(rel, text, fm, body);
  let h = secureHeaderFor({ fm: { ...fm, imported: true, [IMPORTED_KEY]: x.kept }, body: x.body, id: "abcd1234", parent: ROOT_ID, files: [], now: "2026-01-01T00:00:00.000Z" }), b = x.body;
  if (edit) [h, b] = edit(h, b);
  return { text: textFromNote(h, b, o), title: h.title };
};
for (const t of ["", "milk\neggs", "# list\nmilk", "\n\nlate start\n", "a\r\nb\r\n", "---\ntags: [a, 'b']\n# why\nprice:   4\n---\nbody\n", "---\r\nx: 1\r\n---\r\nwin\r\n", "---\nnot props\n---\ntext", "---\na: 1\n---\n"])
  __eq(back("sub/list.md", t).text, t, `as it was: ${JSON.stringify(t)}`);
__eq([back("list.md", "milk").title, back("list.md", "# List\nmilk").title, back("x-1234.md", "---\nid: abcd9999\n---\nmy note").title], ["list", "List", "my note"], "the file's name isn't lost, and isn't doubled");
__eq(back("l.md", "---\nk: 1\n---\nmilk", (h, b) => [h, `${b}\nmore`]).text, "---\nk: 1\n---\nmilk\nmore", "only the text edited: frontmatter as written");
const coloured = back("l.md", "---\nk: 1\ntags: [a]\n---\nmilk", (h, b) => [{ ...h, fm: { ...h.fm, color: "red" } }, b]).text;
__assert(/k: 1/.test(coloured) && /color: red/.test(coloured) && /- a/.test(coloured) && !/imported/.test(coloured) && coloured.endsWith("milk"), "its properties changed: written new, nothing lost");

const r = (x: object) => importedWords("Diary", { made: [], encrypted: 0, tooBig: 0, changed: 0, failed: 0, outside: 0, own: 0, used: 0, stopped: false, ...x });
__eq(r({ encrypted: 1 }), { text: "1 file in **Diary** was encrypted. The readable copy is gone.", warn: false }, "one, not named");
__eq(r({ encrypted: 2, tooBig: 1, outside: 2 }).text, "2 files in **Diary** were encrypted. The readable copies are gone. 1 file is too big for a secure folder and stays readable. 2 attached files are in another folder and stay readable there.", "what's left is said");
__assert(r({ failed: 1 }).warn && r({ failed: 1 }).text.startsWith("Nothing"), "nothing done");
