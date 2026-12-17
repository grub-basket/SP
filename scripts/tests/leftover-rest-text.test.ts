/* 0.677.0: leftover review lows, group 5: tables with links, `^Revenue`, the
 * end of next year, and a reply picked in an edit window that is closed. */
(globalThis as any).window ??= globalThis;
import { detectTable, formatTable, splitRow } from "../../src/md-tables";
import { gridToMarkdown } from "../../src/excel-paste";
import { parseNaturalDate, formatNaturalDate } from "../../src/natural-date";
import { NoteWorkbench } from "../../src/modals";
import { KeptText } from "../../src/kept-text";
import { DetailPanel } from "../../src/detail-view";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

__eq(splitRow("| [[Note|Alias]] | b |"), ["[[Note\\|Alias]]", "b"], "a link's pipe doesn't cut the cell");
__eq(splitRow("| [[Note\\|Alias]] | ![[p.png|100]] | [[A]] |"), ["[[Note\\|Alias]]", "![[p.png\\|100]]", "[[A]]"], "escaped already, an image size, a plain link");
__eq(splitRow("| [[open | b]] x | c"), ["[[open \\| b]] x", "c"], "spaces around a link's pipe");
__eq(splitRow("| [[open | b | c |"), ["[[open", "b", "c"], "an unfinished link is just text");
__eq([splitRow("| `[[` | `]]` | link |"), splitRow("| [[ | ]] | x |")], [["`[[`", "`]]`", "link"], ["[[", "]]", "x"]], "a table about links keeps its cells");
__eq([splitRow("| [[ opens | ]] closes |"), splitRow("| [[Note|`x`]] | b |"), splitRow("| ![[a b.png|cap|100]] | [[N#H|x y]] |"), splitRow("| [[a]] | [[b|c]] | d |")],
  [["[[ opens", "]] closes"], ["[[Note\\|`x`]]", "b"], ["![[a b.png\\|cap\\|100]]", "[[N#H\\|x y]]"], ["[[a]]", "[[b\\|c]]", "d"]], "no alias, no link; code in an alias; two pipes; neighbours");
{
  const t = "| a | b |\n|---|---|\n| [[N|x]] | two |";
  const ctx = detectTable(t, t.indexOf("two"))!;
  __eq([ctx.caretCol, ctx.colCount], [1, 2], "the caret after a link is in the second column");
  const f = formatTable(ctx), r = f.textRange(2, 1);
  __eq([f.lines[2], f.lines.join("\n").slice(r.start, r.end)], ["| [[N\\|x]] | two |", "two"], "the row keeps its two cells");
}
__eq(gridToMarkdown([["^Revenue", "^rCost"], ["1", "2"]]), "| ^Revenue | Cost |\n| -------- | ---: |\n| 1        | 2    |", "^Revenue keeps its R, ^rCost still aligns");
{
  const at = (s: string): string | null => { const r = parseNaturalDate(s, { now: new Date(2026, 5, 15, 10).getTime() }); return r && formatNaturalDate(r); };
  __eq([at("end of next year"), at("start of next year"), at("the end of last year"), at("start of this year"), at("eo next year")],
    ["2027-12-31", "2027-01-01", "2025-12-31", "2026-01-01", "2027-12-31"], "the ends of other years");
  __eq([at("sep 12 of next year"), at("next year"), at("end of next month")], ["2027-09-12", "2027-06-15", "2026-07-31"], "other uses of next year as before");
}

async function run(): Promise<void> {
  const kept: unknown[] = [], A = { id: "a", title: "A", path: "A.md" };
  const w: any = Object.create(NoteWorkbench.prototype);
  Object.assign(w, { kept: new KeptText(), body: "body", cursorText: "body", cursorTextarea: { value: "body edited" }, pendingReply: undefined, writing: false, closedText: null, saved: null,
    cb: { keepOnClose: (t: string, c: any, reply: any) => { c.id ??= "d"; kept.push([t, reply ?? null]); }, dropKept: () => { kept.push("dropped"); } } });
  await w.keepText(true); await w.keepText(true);
  w.pendingReply = A; await w.keepText(true); await w.keepText(true);
  __eq(kept, [["body edited", null], ["body edited", A]], "a reply picked after the copy was made is kept too, once");
  w.cursorTextarea.value = "body"; kept.length = 0; await w.keepText(false);
  __eq(kept, [["body", A]], "only a reply picked: closing keeps it");

  // The side panel: typing between a folder rename and the panel's redraw.
  const moved: Record<string, string> = {};
  const el = (): any => { const l: Record<string, () => void> = {}; return { value: "", l, style: {}, addEventListener: (n: string, f: () => void) => { l[n] ??= f; }, createEl: () => el(), createDiv: () => el(), createSpan: () => el() }; };
  const p: any = new DetailPanel({ followingFolder: (f: string) => () => moved[f] ?? f, settings: {}, keepAsDraft: async () => { /* none */ }, dropKeptCopy: () => false, app: {} } as any, {} as any, {} as any);
  let ta: any; const box = el(); box.createEl = (t: string) => { const e = el(); if (t === "textarea") ta = e; return e; };
  try { p.renderComposer({ createDiv: () => box }, { folder: "Old", id: "n", file: {} }); } catch { /* the popup needs a real page; the box is wired by then */ }
  moved.Old = "New"; ta.value = "typed"; ta.l.input();
  __eq([p.composerDraftFolder, p.composerDraft], ["New", "typed"], "text typed right after a rename belongs to the folder's new name");
}
await run();
export {};
