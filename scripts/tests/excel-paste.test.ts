/* Pure tests for src/excel-paste.ts (spreadsheet clipboard → Markdown). */
import { parseSpreadsheetTSV, gridToMarkdown } from "../../src/excel-paste";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

// --- TSV parsing -----------------------------------------------------------

__eq(
  parseSpreadsheetTSV("Name\tAge\nAlice\t30\nBob\t5"),
  [["Name", "Age"], ["Alice", "30"], ["Bob", "5"]],
  "basic TSV → grid",
);

// CRLF row endings normalize.
__eq(
  parseSpreadsheetTSV("a\tb\r\nc\td"),
  [["a", "b"], ["c", "d"]],
  "CRLF rows normalize",
);

// A quoted cell with an embedded newline stays one cell (newline preserved).
__eq(
  parseSpreadsheetTSV('h1\th2\n"line1\nline2"\tx'),
  [["h1", "h2"], ["line1\nline2", "x"]],
  "quoted multi-line cell survives the row split",
);

// Excel escapes an embedded double-quote as "" inside a quoted cell.
__eq(
  parseSpreadsheetTSV('a\tb\n"say ""hi"""\tz'),
  [["a", "b"], ['say "hi"', "z"]],
  "escaped double-quotes unescape",
);

// --- Markdown building ------------------------------------------------------

const basic = gridToMarkdown([["Name", "Age"], ["Alice", "30"], ["Bob", "5"]]);
__eq(
  basic,
  [
    "| Name  | Age |",
    "| ----- | --- |",
    "| Alice | 30  |",
    "| Bob   | 5   |",
  ].join("\n"),
  "grid → padded GFM table (min-3 columns, aligned to widest)",
);

// Pipes inside a cell are escaped; intra-cell newlines become <br>.
__eq(
  gridToMarkdown([["a", "b"], ["x|y", "one\ntwo"]]),
  [
    "| a    | b          |",
    "| ---- | ---------- |",
    "| x\\|y | one<br>two |",
  ].join("\n"),
  "pipe escaped, newline → <br>",
);

// The ^l/^c/^r header prefix sets per-column alignment and is stripped.
__eq(
  gridToMarkdown([["^cName", "^rQty"], ["Widget", "10"]]),
  [
    "| Name   | Qty |",
    "| :----: | --: |",
    "| Widget | 10  |",
  ].join("\n"),
  "center/right alignment from ^c / ^r header prefix",
);

// Ragged rows are padded out to the widest row.
__eq(
  gridToMarkdown([["a", "b", "c"], ["1"]]),
  [
    "| a   | b   | c   |",
    "| --- | --- | --- |",
    "| 1   |     |     |",
  ].join("\n"),
  "ragged rows padded to a rectangle",
);

// A single column is data, not a table: return its lines, not a 1-col table.
__eq(gridToMarkdown([["one"], ["two"], ["three"]]), "one\ntwo\nthree", "single column → plain lines");

// Nothing tabular → null (caller falls through to file/image handling).
__assert(gridToMarkdown([]) === null, "empty grid → null");
__assert(gridToMarkdown([[""], [""]]) === null, "blank single column → null");

// 0.653.28 (review (m) r7 M1): only a whole-table paste converts.
{
  const { clipboardToMarkdownTable, isRectangular } = await import("../../src/excel-paste");
  const dt = (plain: string, html: string): DataTransfer => ({ getData: (t: string) => (t === "text/plain" ? plain : t === "text/html" ? html : "") }) as unknown as DataTransfer;
  const tbl = "<table><tr><td>Name</td><td>Age</td></tr><tr><td>Alice</td><td>30</td></tr></table>";
  // a spreadsheet range still converts
  const md = clipboardToMarkdownTable(dt("Name\tAge\nAlice\t30", tbl));
  __eq(!!md && md.includes("| Name") && md.includes("Alice"), true, "a range converts");
  // a web page: prose around the table → no conversion (normal paste runs)
  const page = "Intro paragraph about it.\n\nName\tAge\nAlice\t30\n\n\"Quoted,\" she said.\nOutro";
  __eq(clipboardToMarkdownTable(dt(page, `<p>Intro</p>${tbl}<p>Quoted</p>`)), null, "prose + table: not converted");
  __eq(isRectangular([["a", "b"], ["c", "d"]]), true, "rectangular");
  __eq(isRectangular([["Intro"], ["a", "b"]]), false, "a one-cell prose row isn't");
  __eq(isRectangular([["a", "b"], [""], ["c", "d"]]), true, "blank rows ignored");
  __eq(isRectangular([["solo"]]), false, "one column isn't a range by itself");
}

// 0.653.30 (review (m) r8 M1): a blank top-left or last cell is still a range.
{
  const { clipboardToMarkdownTable } = await import("../../src/excel-paste");
  const dt = (plain: string): DataTransfer => ({ getData: (t: string) => (t === "text/plain" ? plain : t === "text/html" ? "<table><tr><td>x</td></tr></table>" : "") }) as unknown as DataTransfer;
  const corner = clipboardToMarkdownTable(dt("\tQ1\tQ2\r\nNorth\t1\t2\r\nSouth\t3\t4\r\n"));
  __eq(!!corner && corner.includes("Q1") && corner.includes("North"), true, "blank corner converts");
  const last = clipboardToMarkdownTable(dt("Region\tQ1\tQ2\r\nNorth\t1\t2\r\nSouth\t3\t\r\n"));
  __eq(!!last && last.includes("South"), true, "blank last cell converts");
}

// 0.653.35 (review (m) r10 M1): text copied from Obsidian's own editor is
// Markdown already, so neither conversion touches it.
{
  const { clipboardToMarkdownTable, isObsidianCopy } = await import("../../src/excel-paste");
  const dt = (plain: string, html: string): DataTransfer => ({ getData: (t: string) => (t === "text/plain" ? plain : t === "text/html" ? html : "") }) as unknown as DataTransfer;
  const tbl = "<table><tr><td>A</td><td>B</td></tr><tr><td>N</td><td>2</td></tr></table>";
  const md = "A\tB\n[[N]]\t2"; // tabs: the old code converted this
  __eq(clipboardToMarkdownTable(dt(md, `<!-- obsidian -->${tbl}`)), null, "Obsidian's own table: pasted as it is");
  __eq(!!clipboardToMarkdownTable(dt(md, tbl)), true, "the same without the marker converts");
  __eq(isObsidianCopy(dt("", `<!-- obsidian -->${tbl}`)), false, "no plain text to paste: still converted");
}
