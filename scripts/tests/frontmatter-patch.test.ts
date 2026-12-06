// Run via `node scripts/tests/run.mjs`.
// 0.637.3: patchFrontmatter (src/frontmatter-patch.ts) changes a few top-level
// keys and keeps every other line of a note's frontmatter as written, so Lock
// and unlock stop dropping comment lines. Obsidian's parseYaml / stringifyYaml
// aren't available here; the `yaml` package (in the pnpm store, pulled in by the
// dev tools) stands in. The live test covers Obsidian's own functions.
import { patchFrontmatter, lockedNoteText, importedNoteText, frontmatterParts, type YamlFns } from "../../src/frontmatter-patch";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const store = resolve("node_modules/.pnpm");
const dir = readdirSync(store).find((d) => /^yaml@2\./.test(d));
assert(!!dir, "the yaml package is in the pnpm store (a dev-tool dependency)");
const lib = await import(pathToFileURL(join(store, dir!, "node_modules/yaml/dist/index.js")).href);
// The options Obsidian 1.15.1's stringifyYaml passes to this same library (read
// from its app bundle by the 0.637.3 blind review). With the library's defaults
// a self-referencing alias would write fine; with Obsidian's it throws, which is
// the case the cyclic tests below are about.
const OBSIDIAN_STRINGIFY = { nullStr: "", lineWidth: 0, aliasDuplicateObjects: false };
const Y: YamlFns = { parse: (s) => lib.parse(s), stringify: (v) => lib.stringify(v, OBSIDIAN_STRINGIFY) };
const fmOf = (s: string) => Y.parse(s.slice(3, s.indexOf("\n---", 3)).replace(/^\n/, "")) as Record<string, unknown>;

// --- Lock: replace `attachments`, keep the comments -----------------------------
const note = [
  "---",
  "id: abc123",
  "parent: root",
  "# owner: Bob",
  'ticket: "issue #42"',
  "attachments: []",
  "created: 2026-12-01",
  "---",
  "Body line",
  "",
].join("\n");
const locked = patchFrontmatter(note, { attachments: ["x.png", "y-2.png"] }, Y);
assert(locked !== null, "a plain block patches");
assert(locked!.includes("\n# owner: Bob\n"), "the comment line is kept");
assert(locked!.includes('\nticket: "issue #42"\n'), "a quoted value with # is kept as written");
assert(locked!.includes("\ncreated: 2026-12-01\n"), "the key after the replaced one is kept");
assert(locked!.endsWith("---\nBody line\n"), "the body is untouched");
eq(fmOf(locked!).attachments, ["x.png", "y-2.png"], "attachments carry the new list");
eq(fmOf(locked!).ticket, "issue #42", "other values unchanged");
assert(locked!.indexOf("# owner") < locked!.indexOf("attachments:"), "key order kept (attachments stays in place)");

// --- Unlock: id, parent, import_date (new key), attachments, new body ---------------
const unlocked = patchFrontmatter(locked!, {
  id: "new999", parent: "p42", import_date: "2026-12-03T23:40:00.000Z", attachments: ["[[_attachments/x.png]]"],
}, Y, "Body line\n![[_attachments/x.png]]\n");
assert(unlocked !== null, "the unlock set patches");
assert(unlocked!.includes("\n# owner: Bob\n"), "comment survives the round trip");
const u = fmOf(unlocked!);
eq([u.id, u.parent, u.import_date], ["new999", "p42", "2026-12-03T23:40:00.000Z"], "id, parent, import_date set");
eq(u.attachments, ["[[_attachments/x.png]]"], "attachments relinked");
assert(unlocked!.endsWith("---\nBody line\n![[_attachments/x.png]]\n"), "body replaced");
assert(/\nimport_date: [^\n]+\n---\n/.test(unlocked!), "a missing key is added at the end of the block");
assert(unlocked!.startsWith("---\nid: new999\nparent: p42\n# owner: Bob\n"), "replaced keys stay where they were");

// --- Keys whose value doesn't change are left exactly as written ------------------------
// The normal unlock sets the same id and parent (no id clash) and an unchanged
// `attachments: []`; their own comments must stay, inline or indented below.
const inline = [
  "---",
  "id: abc # keep me",
  "parent: root # top level",
  "attachments: [] # managed by Stashpad",
  "tags:",
  "  - a",
  "  # more to come",
  "---",
  "Body",
].join("\n");
const sameOut = patchFrontmatter(inline, { id: "abc", parent: "root", attachments: [], import_date: "2026-12-04T00:00:00.000Z" }, Y, "Body");
assert(sameOut !== null, "same-value keys patch");
assert(sameOut!.startsWith("---\nid: abc # keep me\nparent: root # top level\nattachments: [] # managed by Stashpad\ntags:\n  - a\n  # more to come\n"),
  "same-value keys keep their inline comments and the lines under them");
eq(fmOf(sameOut!).import_date, "2026-12-04T00:00:00.000Z", "the changed key is still written");
const listKeep = "---\nid: a\nattachments:\n  - x.png\n  # more to come\n---\nB";
eq(patchFrontmatter(listKeep, { attachments: ["x.png"] }, Y), listKeep, "an unchanged list keeps its indented comment (text untouched)");
const idChanged = patchFrontmatter(inline, { id: "new1" }, Y);
assert(idChanged !== null && idChanged.includes("\nid: new1\n") && idChanged.includes("parent: root # top level"),
  "a changed key is replaced (its own inline comment goes with it); the others stay as written");
eq(patchFrontmatter(inline, { nothere: undefined }, Y), inline, "removing a key that isn't there changes nothing");

// --- CRLF notes keep CRLF --------------------------------------------------------------
const crlf = note.replace(/\n/g, "\r\n");
const crlfOut = patchFrontmatter(crlf, { attachments: ["a.png"] }, Y);
assert(crlfOut !== null, "a CRLF note patches");
assert(crlfOut!.includes("\r\n# owner: Bob\r\n"), "CRLF comment kept");
const yamlPart = crlfOut!.slice(0, crlfOut!.indexOf("\n---", 3));
assert(!/[^\r]\n/.test(yamlPart.slice(4)), "every line in the block still ends in CRLF");
eq(fmOf(crlfOut!).attachments, ["a.png"], "CRLF value correct");
// The `---` / `\n---` split leaves a CRLF block's LAST line ending in a bare
// `\r`, and this YAML library keeps that `\r` in the value ("2026-12-01\r").
// Adding a key after that line turns the `\r` into a line ending, which changes
// the value, so the read-back check must refuse (the caller then does the full
// rewrite, as before). Whatever the library, the result is never a changed value.
// 0.640.0: the split trims that `\r` now (frontmatterParts), so the value read
// is clean and adding a key after the last line splices instead of refusing.
const fmClean = (s: string) => Y.parse(frontmatterParts(s)!.yamlText) as Record<string, unknown>;
const crlfAdd = patchFrontmatter(crlf, { import_date: "2026-12-03T00:00:00.000Z" }, Y);
assert(crlfAdd !== null, "0.640.0: adding after a CRLF block's last line splices (no full-rewrite fallback)");
eq(fmClean(crlfAdd!).created, fmClean(crlf).created, "…and the last line's value is unchanged");
assert(!String(fmClean(crlf).created).includes("\r"), "the last value read from a CRLF note has no stray \\r");
eq(fmClean(crlfAdd!).import_date, "2026-12-03T00:00:00.000Z", "…and the new key reads back right");
assert(crlfAdd!.includes("# owner: Bob"), "…with the comments kept");
assert(/\r\n---\r\nBody line/.test(crlfAdd!), "…and the closing fence keeps its CRLF ending before the body");

// --- 0.640.0: frontmatterParts, the one split behind splitFrontmatter ----------------------
{
  const p = frontmatterParts("---\r\nid: a1\r\nparent: p1\r\n---\r\nBody\r\nmore\r\n")!;
  eq(p.yamlText, "id: a1\r\nparent: p1", "CRLF: leading line break and the last line's bare \\r trimmed");
  eq(p.body, "Body\r\nmore\r\n", "CRLF: the body loses only its leading \\r\\n");
  eq((Y.parse(p.yamlText) as any).parent, "p1", "CRLF: a last key `parent` reads clean (the note stays under its parent)");
  eq(p.yamlRaw, "\r\nid: a1\r\nparent: p1\r", "yamlRaw is byte for byte");
  eq(p.after, "\r\nBody\r\nmore\r\n", "after is byte for byte");
  const lf = frontmatterParts("---\nid: a1\nparent: p1\n---\nBody\n")!;
  eq([lf.yamlText, lf.body], ["id: a1\nparent: p1", "Body\n"], "LF notes read exactly as before");
  eq(frontmatterParts("---\nid: a\n---\n\nBody")!.body, "\nBody", "LF: a blank line the person wrote stays (only one break is the fence's)");
  eq(frontmatterParts("---\r\nid: a\r\n---\r\n\r\nBody")!.body, "\r\nBody", "CRLF: same");
  eq((Y.parse(frontmatterParts("---\r\nid: x9\r\n---\r\nB")!.yamlText) as any).id, "x9", "CRLF: a last key `id` reads clean (children aren't orphaned)");
  eq(frontmatterParts("no fence"), null, "no opening fence → null");
  eq(frontmatterParts("---\nid: a\nunclosed"), null, "no closing fence → null");
  eq(frontmatterParts(undefined as unknown as string), null, "not a string → null, no throw");
  // A CRLF block ending in a blank line, and a lone CR line ending at the end.
  eq(frontmatterParts("---\r\nid: a\r\n\r\n---\r\nB")!.yamlText, "id: a\r\n", "only ONE trailing \\r is trimmed");
  // Round 3: the opening fence must be a line of its own.
  for (const plain of ["--- Agenda ---\nSee https://a.com\n---\nNotes", "----\nx\n---\ny", "---|---\n1|2\n---\nz", "---x\n---\n"]) {
    eq(frontmatterParts(plain), null, `no frontmatter when the first line only starts with dashes: ${JSON.stringify(plain.slice(0, 12))}`);
  }
  eq(frontmatterParts("---  \nid: a\n---\nB")!.body, "B", "trailing spaces on the opening fence are fine");
  const empty = frontmatterParts("---\n---\nText\n---\nMore")!;
  eq([empty.yamlText, empty.body], ["", "Text\n---\nMore"], "an empty block is just the block (the body's own --- lines stay)");
  eq(frontmatterParts("---\r\n---\r\nText")!.body, "Text", "an empty CRLF block");
}

// --- Block lists at column 0 and indented, a blank line inside ---------------------------
const col0 = "---\nid: a\nattachments:\n- old1.png\n- old2.png\n# after the list\ntitle: x\n---\nB";
const col0Out = patchFrontmatter(col0, { attachments: ["n.png"] }, Y);
assert(col0Out !== null && col0Out.includes("\n# after the list\ntitle: x\n"), "column-0 list replaced, following comment kept");
assert(!col0Out!.includes("old1"), "old list items gone");
const indented = "---\nid: a\nattachments:\n  - old1.png\n\n  - old2.png\n\n# trailing note\n---\nB";
const indOut = patchFrontmatter(indented, { attachments: [] }, Y);
assert(indOut !== null && !indOut.includes("old2"), "an indented list with a blank line inside is replaced whole");
assert(indOut!.includes("\n\n# trailing note\n"), "the blank line and comment after the list stay");

// --- Removing a key ----------------------------------------------------------------------------
const removed = patchFrontmatter(note, { created: undefined }, Y);
assert(removed !== null && !removed.includes("created:") && removed.includes("# owner: Bob"), "undefined removes just that key");

// --- Values that only look like comments, block scalars, key prefixes ---------------------
const scalar = "---\nid: a\nnotes: |\n  line one\n  # part of the text, not a comment\nidx: 7\nattachments: []\n---\nB";
const scOut = patchFrontmatter(scalar, { id: "b", attachments: ["q.png"] }, Y);
assert(scOut !== null, "block scalar note patches");
eq(fmOf(scOut!).notes, "line one\n# part of the text, not a comment\n", "block scalar kept verbatim");
eq(fmOf(scOut!).idx, 7, "a key that starts with the same letters (idx) is not touched");

// --- Empty block, no block, unclosed block ------------------------------------------------------
const empty = patchFrontmatter("---\n---\nBody", { id: "z" }, Y);
assert(empty !== null && fmOf(empty).id === "z" && empty.endsWith("\n---\nBody"), "an empty block gets the key");
eq(patchFrontmatter("No frontmatter here", { id: "z" }, Y), null, "no block → null (caller falls back)");
eq(patchFrontmatter("---\nid: a\nBody without a closing fence", { id: "z" }, Y), null, "unclosed block → null");

// --- Refusals: the caller falls back to the full rewrite ---------------------------------------
eq(patchFrontmatter('---\n"id": a\nattachments: []\n---\nB', { id: "b" }, Y), null, "a quoted key isn't edited (no second copy added)");
eq(patchFrontmatter("---\nid: a\nattachments:\n- a.png\n# inside\n- b.png\n---\nB", { attachments: [] }, Y), null,
  "a column-0 comment inside the replaced list → null (the rest of the list would dangle)");
eq(patchFrontmatter("---\nid: a\nid: b\n---\nB", { id: "c" }, Y), null, "a key written twice → null");
eq(patchFrontmatter("---\nid: [unclosed\n---\nB", { id: "c" }, Y), null, "a parse error → null");
eq(patchFrontmatter(note, { "weird key": 1 }, Y), null, "a key that isn't a plain name → null");
eq(patchFrontmatter("---\nid: a\nanchor: &x 1\nref: *x\n---\nB", { anchor: 2 }, Y), null,
  "replacing an anchor another key refers to → null (the alias would break)");

// Never throws, whatever the block holds: a self-referencing alias parses to a
// cyclic value, which the comparison can't walk. The caller must get null (and
// do its full rewrite), not an exception in the middle of a lock or an unlock.
let threw = false, cyc: string | null = "unset";
try { cyc = patchFrontmatter("---\nid: a\nloop: &x [1, *x]\nattachments: []\n---\nB", { attachments: ["n.png"] }, Y); } catch { threw = true; }
assert(!threw, "a cyclic alias doesn't throw");
eq(cyc, null, "a cyclic alias → null");
// With Obsidian's options the stringify of a cyclic value throws; the helper
// still returns null. (stash-package's Lock side builds the old full rewrite
// first, so such a note fails Lock before anything is trashed, as it always did;
// that part is checked live, the module needs Obsidian.)
let stringifyThrows = false;
try { Y.stringify({ loop: Y.parse("&x [1, *x]") }); } catch { stringifyThrows = true; }
assert(stringifyThrows, "Obsidian's stringify options throw on a self-referencing alias (the Lock-side guard's premise)");
const throwing: YamlFns = { parse: () => { throw new Error("boom"); }, stringify: Y.stringify };
eq(patchFrontmatter(note, { id: "b" }, throwing), null, "a parser that throws → null, not an exception");

// The read-back check is what makes a wrong splice impossible: a stringify that
// writes a different value must be refused, not written.
const lying: YamlFns = { parse: Y.parse, stringify: (v) => Y.stringify(v).replace(/x\.png/, "WRONG.png") };
eq(patchFrontmatter(note, { attachments: ["x.png"] }, lying), null, "a value that doesn't read back → null");
const lyingBody = patchFrontmatter("---\nid: a\n---", { id: "b" }, Y, "\nstarts with a newline");
eq(lyingBody, null, "a body that wouldn't read back the same (leading newline eaten) → null");

// --- The glue rules (blind review round 2): Lock's side -------------------------------------
// The old full rewrite runs FIRST, every time, so Lock throws wherever it used
// to, including when the text would otherwise be kept as it is.
let calls = 0;
const fullOk = () => { calls++; return "FULL"; };
const boom = () => { throw new Error("stringifyYaml can't write this"); };
eq(lockedNoteText(note, [], [], Y, fullOk), note, "unchanged list → the note as written");
eq(calls, 1, "…but the full rewrite still ran first");
let lockThrew = false;
try { lockedNoteText(note, [], [], Y, boom); } catch { lockThrew = true; }
assert(lockThrew, "unchanged list + a rewrite that throws → Lock throws (as before 0.637.3)");
// Same length, different entries: the usual Lock case (each entry remapped one
// for one to its bundle name, e.g. after a name clash). Blind review round 4:
// a length-only "unchanged" check survived every earlier test.
const remapNote = '---\nid: r1\n# kept\nattachments:\n  - "[[a/x.png]]"\n---\nB ![[a/x.png]]\n';
const remapOut = lockedNoteText(remapNote, ["[[a/x.png]]"], ["x-2.png"], Y, fullOk);
eq(fmOf(remapOut).attachments, ["x-2.png"], "same length, new entries → the new list goes into the bundle");
assert(remapOut.includes("\n# kept\n"), "…comments kept");
const lockChanged = lockedNoteText(note, [], ["p.png"], Y, fullOk);
assert(lockChanged.includes("# owner: Bob"), "changed list → spliced, comments kept");
eq(fmOf(lockChanged).attachments, ["p.png"], "changed list → the NEW list is what goes into the bundle");
eq(lockChanged.slice(lockChanged.indexOf("\n---", 3)), "\n---\nBody line\n", "changed list → body unchanged");
eq(lockedNoteText("---\nid: a\nattachments:\n- a.png\n# inside\n- b.png\n---\nB", ["a.png", "b.png"], [], Y, fullOk), "FULL",
  "changed list the splice refuses → the full rewrite's text");

// --- The glue rules: the import's side --------------------------------------------------------
const trustedSet = { id: "abc123", parent: "root", import_date: "2026-12-04T00:00:00.000Z", attachments: [] };
const untrustedOut = importedNoteText(note, trustedSet, "Body line\n", true, Y, () => "FULL-REWRITE");
eq(untrustedOut, "FULL-REWRITE", "an UNTRUSTED import always takes the full rewrite (where reserved keys are dropped), even when a splice would work");
const trustedOut = importedNoteText(note, trustedSet, "Body line\n", false, Y, () => "FULL-REWRITE");
assert(trustedOut !== "FULL-REWRITE" && trustedOut.includes("# owner: Bob"), "a trusted import keeps the text (comments) when the splice works");
// Blind review round 3: check the NEW values land, not just that comments stay.
const unlockSet = { id: "new77", parent: "p9", import_date: "2026-12-04T01:02:03.000Z", attachments: ["[[_attachments/x.png]]"] };
const unlockOut = importedNoteText(note, unlockSet, "New body ![[_attachments/x.png]]\n", false, Y, () => "FULL-REWRITE");
const uo = fmOf(unlockOut);
eq([uo.id, uo.parent, uo.import_date, uo.attachments], [unlockSet.id, unlockSet.parent, unlockSet.import_date, unlockSet.attachments],
  "a trusted import writes the new id, parent, import_date and attachments");
eq(uo.ticket, "issue #42", "…and keeps the other values");
eq(unlockOut.slice(unlockOut.indexOf("\n---", 3)), "\n---\nNew body ![[_attachments/x.png]]\n", "…and writes the new body");
assert(unlockOut.includes("# owner: Bob"), "…with the comments kept");
eq(importedNoteText("---\nid: a\nid: b\n---\nB", { id: "c" }, "B", false, Y, () => "FULL-REWRITE"), "FULL-REWRITE",
  "a trusted import whose splice is refused → the full rewrite");
