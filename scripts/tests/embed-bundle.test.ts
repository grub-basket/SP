/* Embeds with a page or a size, and same-named files, through export + import
 * (0.653.39, phase 2 review (n) round 11 M1, M2, L1). */
import { fakeApp } from "./fake-app";
import { TFile } from "obsidian";
import { attachmentRefParts } from "../../src/attachment-refs";
import { buildFilteredZip, buildStashEntries, importFromFileMap, isAttachedFile, ownDocumentsShown, renameEmbeds, resolveNoteAttachmentFiles } from "../../src/stash-package";
import { buildOkfBundleFiles } from "../../src/okf-export";
import { unzipFiles } from "../../src/zip";
import { remapMovedLinks } from "../../src/moved-links";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const te = new TextEncoder(), td = new TextDecoder();

__eq(["x.png", "d.pdf#page=2", "x.png\\", "d.pdf#page=2\\", "#h"].map((r) => Object.values(attachmentRefParts(r))),
  [["x.png", ""], ["d.pdf", "#page=2"], ["x.png", "\\"], ["d.pdf", "#page=2\\"], ["", "#h"]], "the file part and the rest");
__eq(renameEmbeds("![[A/x.png]] ![[x.png\\|50]] ![[y]]", new Map([["A/x.png", "x.png"], ["x.png\\", "$&.png"]])),
  "![[x.png]] ![[$&.png\\|50]] ![[y]]", "one pass, names taken literally");

/** Obsidian 1.15.1's link lookup, close enough for these names: a full path, else a file name. */
const app = () => {
  const f = fakeApp();
  (f.app as any).metadataCache.getFirstLinkpathDest = (p: string) => {
    const all = f.app.vault.getFiles(), low = p.toLowerCase();
    const hit = (n: string) => all.find((x) => x.path.toLowerCase() === n) ?? all.find((x) => x.name.toLowerCase() === n || x.path.toLowerCase().endsWith(`/${n}`));
    return hit(low) ?? hit(`${low}.md`) ?? null;
  };
  return f;
};
async function trip(files: Record<string, string>, body: string, linkedFiles = false, again = false) {
  const f = app();
  for (const [p, t] of Object.entries(files)) f.putBytes(p, te.encode(t));
  f.putBytes("S/n-n1.md", te.encode(`---\nid: n1\nparent: __root__\nattachments: []\n---\n${body}\n`)); f.mkdirs("D");
  const file = f.app.vault.getAbstractFileByPath("S/n-n1.md") as TFile;
  const node = { id: "n1" as never, file };
  const leftOut: string[] = [];
  const entries = await buildStashEntries(f.app, { rootNotes: [node], allDescendants: [], sourceFolder: "S", linkedFiles, leftOut } as any);
  const map = Object.fromEntries(entries.map((e) => [e.name, typeof e.data === "string" ? te.encode(e.data) : new Uint8Array(e.data as ArrayBuffer)]));
  const used = (await resolveNoteAttachmentFiles(f.app, file)).map((x) => x.path).sort();
  const s = await importFromFileMap(f.app, map, "D", new Set(), { dedupeExisting: false } as any);
  const twice = again ? (await importFromFileMap(f.app, map, "D", new Set(), { dedupeExisting: false, skipUnchanged: true } as any)).notesWritten : -1;
  const out = f.text(s.notePaths[0])!.split("---\n")[2].trim();
  const shows = [...out.matchAll(/!\[\[([^\]|#\\]+)/g)].map((m) => f.files.has(m[1]) ? td.decode(f.files.get(m[1])!) : "(as written)");
  return { in: Object.keys(map).filter((k) => k.startsWith("attachments/")).sort(), used, out, shows, warn: !!map["warnings.txt"], leftOut, twice };
}
const PDF = { "S/_attachments/doc.pdf": "PDF" };
for (const ref of ["doc.pdf", "doc.pdf#page=2", "S/_attachments/doc.pdf#page=2"]) {
  const r = await trip(PDF, `![[${ref}]]`);
  __eq([r.in, r.used, r.shows, r.warn], [["attachments/doc.pdf"], ["S/_attachments/doc.pdf"], ["PDF"], false], `${ref}: in the bundle, and shown after`);
  __eq(r.out, `![[D/_attachments/doc.pdf${ref.includes("#") ? "#page=2" : ""}]]`, `${ref}: the page is kept`);
}
{
  const r = await trip({ "S/_attachments/x.png": "X" }, "| ![[x.png\\|100]] | b |");
  __eq([r.in, r.out], [["attachments/x.png"], "| ![[D/_attachments/x.png\\|100]] | b |"], "a size in a table");
}
for (const body of ["![[A/x.png]] then ![[x.png]]", "![[x.png]] then ![[A/x.png]]", "![[A/x.png]] ![[x.png]] ![[A/x.png|9]]"]) {
  const r = await trip({ "A/x.png": "FROM-A", "x.png": "FROM-ROOT" }, body);
  __eq(r.shows, [...body.matchAll(/\[\[(A\/)?x/g)].map((m) => (m[1] ? "FROM-A" : "FROM-ROOT")), `${body}: each shows its own picture`);
}
{
  const r = await trip({ "S/_attachments/price$$.png": "X" }, "![[price$$.png]]");
  __eq(r.out, "![[D/_attachments/price$$.png]]", "a $ in the name");
  const n = await trip({ "S/Other.md": "# H" }, "![[Other#H]] ![[#Mine]] ![[gone.png]]");
  __eq([n.in, n.out, n.warn], [[], "![[Other#H]] ![[#Mine]] ![[gone.png]]", true], "part of a note and a missing file stay as written");
}
{
  const f = app(); f.putBytes("S/_attachments/doc.pdf", te.encode("PDF"));
  f.putBytes("S/n-n1.md", te.encode("---\nid: n1\n---\n![[doc.pdf#page=2]]\n"));
  const z = td.decode(await buildFilteredZip(f.app, [{ id: "n1", file: f.app.vault.getAbstractFileByPath("S/n-n1.md") }] as any, "full" as any) as any);
  __eq([z.includes("attachments/doc.pdf"), z.includes("warnings.txt")], [true, false], "the plain zip too");
}
__eq(remapMovedLinks("| ![[B/_attachments/x.png\\|100]] |", new Map([["_attachments/x.png", "S/_attachments/x.png"]]), () => false),
  "| ![[S/_attachments/x.png\\|100]] |", "a dropped folder's picture in a table");

/* Files attached as plain links (0.653.49, round 16 M1). */
{
  const files = { "S/_attachments/doc.pdf": "PDF", "S/_attachments/x.png": "X", "Work/pay.pdf": "PRIVATE", "S/Idea.md": "# i" };
  const body = "see [[doc.pdf|the report]] [[S/_attachments/doc.pdf#page=2]] ![[x.png]] [[x.png]] [[Idea]] [[Not yet]] [[pay.pdf]]";
  const r = await trip(files, body, true, true);
  __eq(r.in, ["attachments/doc.pdf", "attachments/x.png"], "linked attachments are in the bundle, another file isn't");
  __eq(r.out, "see [[D/_attachments/doc.pdf|the report]] [[D/_attachments/doc.pdf#page=2]] ![[D/_attachments/x.png]] [[D/_attachments/x.png]] [[Idea]] [[Not yet]] [[pay.pdf]]", "and linked after the import");
  __eq([r.leftOut.length, r.leftOut[0]?.includes("pay.pdf")], [1, true], "the one left out is named");
  __eq(r.twice, 0, "importing it again adds nothing");
  const lock = await trip(files, body);
  __eq([lock.in, lock.used, lock.leftOut], [["attachments/x.png"], ["S/_attachments/x.png"], []], "other bundles as before");
  const f = app(); for (const [p, t] of Object.entries(files)) f.putBytes(p, te.encode(t));
  f.putBytes("S/n-n1.md", te.encode(`---\nid: n1\n---\n${body}\n`));
  const file = f.app.vault.getAbstractFileByPath("S/n-n1.md") as TFile, out: string[] = [];
  const z = await unzipFiles(await buildFilteredZip(f.app, [{ file }], "full" as any, out));
  __eq([Object.keys(z).filter((k) => k.startsWith("att")).sort(), out.length], [["attachments/doc.pdf", "attachments/x.png"], 1], "the plain zip");
  const okf = await buildOkfBundleFiles(f.app, [file], "S", new Set(["n1"]));
  const md = td.decode(okf.find((e) => e.name === "n-n1.md")!.data);
  __eq([okf.filter((e) => e.name.startsWith("_att")).map((e) => e.name).sort(), md.includes("[the report](_attachments/doc.pdf)"), md.includes("![the report]"), md.includes("PRIVATE")], [["_attachments/doc.pdf", "_attachments/x.png"], true, false, false], "OKF");
}
// Attachments kept in one shared folder or the vault root: by the composer's upload stamp.
const att = (path: string, mtime = 0) => { const name = path.split("/").pop()!, extension = name.split(".").pop()!; return isAttachedFile({ path, name, extension, stat: { mtime } } as any); };
const noDigit = parseInt("mabcdefg", 36);
__eq([att("S/_attachments/a.pdf"), att("Files/report-mj3k2a9x.pdf"), att("report-mabcdefg.pdf", noDigit), att("report-mabcdefg.pdf", noDigit - 9e9), att("acme-invoices.pdf", Date.now()), att("Work/2026-pay.pdf"), att("my_attachments/a.pdf")],
  [true, true, true, false, false, false, false], "which linked files count as attached");

// Links in properties (0.653.51, round 17 M1): never bundled or rewritten as plain links.
{
  const props = `id: n1\nparent: __root__\nattachments:\n  - "[[S/_attachments/x.png]]"\ncover: [[x.png]]\nsource: "[[S/_attachments/doc.pdf]]"`;
  const f = app(); for (const [p, x] of Object.entries({ "S/_attachments/x.png": "X", "x.png": "ROOT", "S/_attachments/doc.pdf": "PDF", "Pics/y.png": "Y" })) f.putBytes(p, te.encode(x));
  f.putBytes("S/n-n1.md", te.encode(`---\n${props}\n---\n![[S/_attachments/x.png]] ![[Pics/y.png]] [[Pics/y.png]] [[S/_attachments/x.png|x]]\n`)); f.mkdirs("D");
  const file = f.app.vault.getAbstractFileByPath("S/n-n1.md") as TFile;
  const okf = td.decode((await buildOkfBundleFiles(f.app, [file], "S", new Set(["n1"]))).find((e) => e.name === "n-n1.md")!.data);
  __eq([okf.includes('- "[[S/_attachments/x.png]]"'), okf.includes("cover: [[x.png]]"), okf.includes('source: "[[S/_attachments/doc.pdf]]"'), okf.includes("[x](_attachments/x.png)"), okf.includes(" [y.png](_attachments/y.png)")], [true, true, true, true, true], "OKF leaves the properties alone");
  const leftOut: string[] = [], entries = await buildStashEntries(f.app, { rootNotes: [{ id: "n1" as never, file }], allDescendants: [], sourceFolder: "S", linkedFiles: true, leftOut } as any);
  const map = Object.fromEntries(entries.map((e) => [e.name, typeof e.data === "string" ? te.encode(e.data) : new Uint8Array(e.data as ArrayBuffer)]));
  const note = td.decode(map["notes/n-n1.md"]);
  __eq([Object.keys(map).filter((k) => k.startsWith("att")).sort(), leftOut], [["attachments/x.png", "attachments/y.png"], []], "only what the text attaches, and no false warning");
  __eq([note.includes("cover: [[x.png]]"), note.includes('source: "[[S/_attachments/doc.pdf]]"')], [true, true], ".stash leaves the other properties alone");
  const list = /attachments:\n((?: *- .*\n)+)/.exec(note)![1]; __eq([list.includes("x.png"), list.includes("x-2.png")], [true, false], "its attachments list names the bundled file");
  const z = await unzipFiles(await buildFilteredZip(f.app, [{ file }], "full" as any)); const zn = td.decode(z["notes/n-n1.md"]);
  __eq([zn.includes("cover: [[x.png]]"), zn.includes("x-2.png")], [true, false], "the plain zip too");
}
{ // a bundle made without linked files (a paste inside the vault): its plain links stay as they were
  const r = await trip({ "A/x.png": "A", "S/_attachments/x.png": "S" }, "![[A/x.png]] [[x.png]]");
  __eq(r.out, "![[D/_attachments/x.png]] [[x.png]]", "a plain link isn't pointed at another file's copy");
}

// Canvases and bases are documents of their own (0.678.1, RL-4), unless kept in _attachments.
{
  const files = { "S/Board.canvas": "{}", "Work/Tasks.base": "b", "S/_attachments/Kept.canvas": "{k}", "S/_attachments/x.png": "X" };
  const body = "![[Board.canvas]] ![[Work/Tasks.base]] ![[Kept.canvas]] ![[x.png]]";
  const after = "![[Board.canvas]] ![[Work/Tasks.base]] ![[D/_attachments/Kept.canvas]] ![[D/_attachments/x.png]]";
  const r = await trip(files, body); // a move, a lock or the trash
  __eq([r.in, r.used, r.out], [["attachments/Kept.canvas", "attachments/x.png"], ["S/_attachments/Kept.canvas", "S/_attachments/x.png"], after], "a move or a lock leaves them in place, and the embeds as links");
  __eq([r.warn, r.leftOut], [false, []], "with nothing to warn about: they're still in this vault");
  const e = await trip(files, body, true); // an export
  __eq([e.in, e.out], [["attachments/Kept.canvas", "attachments/x.png"], after], "an export too");
  __eq([e.leftOut.length, e.leftOut.some((w) => w.includes("Board.canvas")), e.leftOut.some((w) => w.includes("Tasks.base"))], [2, true, true], "which says they aren't in it");
  const f = app(); for (const [p, x] of Object.entries({ ...files, "S/Idea.md": "# i" })) f.putBytes(p, te.encode(x));
  f.putBytes("S/n-n1.md", te.encode(`---\nid: n1\n---\n${body} ![[Board.canvas]] ![[Idea]] ![[gone.canvas]]\n`));
  const file = f.app.vault.getAbstractFileByPath("S/n-n1.md") as TFile, out: string[] = [];
  __eq((await ownDocumentsShown(f.app, file)).sort(), ["S/Board.canvas", "Work/Tasks.base"], "what a lock names as still readable");
  await buildFilteredZip(f.app, [{ file }], "full" as any, out);
  __eq(out.filter((w) => w.includes("isn't an attachment")).length, 2, "the plain zip says so too");
}

// T3172 (0.692.0): an OKF bundle holds what a note attaches, never the notes it shows.
{
  const files = { "S/Other.md": "---\nid: o1\n---\nPRIVATE # H", "Work/Diary.md": "PRIVATE", "S/Board.canvas": "PRIVATE", "Tasks.base": "PRIVATE", "S/_attachments/kept.md": "KEPT", "S/_attachments/x.png": "X" };
  const body = "![[Other]] ![[Other#H]] ![[Work/Diary|My diary]] ![[ Other ]] ![[#Mine]]\n![[Board.canvas]] ![[Tasks.base]] ![[gone.png]] ![[kept]] ![[x.png|60]]";
  const f = app(); for (const [p, x] of Object.entries(files)) f.putBytes(p, te.encode(x));
  f.putBytes("S/n-n1.md", te.encode(`---\nid: n1\n---\n${body}\n`));
  const left: string[] = [];
  const okf = await buildOkfBundleFiles(f.app, [f.app.vault.getAbstractFileByPath("S/n-n1.md") as TFile], "S", new Set(["n1"]), left);
  __eq(okf.map((e) => e.name).filter((n) => n.startsWith("_att")).sort(), ["_attachments/kept.md", "_attachments/x.png"], "OKF: only attachments are copied");
  __eq(okf.some((e) => td.decode(e.data).includes("PRIVATE")), false, "OKF: no embedded note's text anywhere in the bundle");
  const md = td.decode(okf.find((e) => e.name === "n-n1.md")!.data).split("---\n")[2].trim();
  __eq(md, "![[Other]] ![[Other#H]] ![[Work/Diary|My diary]] ![[ Other ]] ![[#Mine]]\n![[Board.canvas]] ![[Tasks.base]] ![[gone.png]] ![kept.md](_attachments/kept.md) ![60](_attachments/x.png)", "OKF: an embedded note stays as written");
  __eq([left.length, ["Board.canvas", "Tasks.base", "gone.png"].every((n) => left.some((w) => w.includes(n)))], [3, true], "OKF: what is left out is named, notes aren't");
}
