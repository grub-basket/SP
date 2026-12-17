// Run via `node scripts/tests/run.mjs`.
// 0.658.1 (TODO L33): frontmatterSplitForWrite is where cmdMerge and the
// body writers (edit save, checkbox toggle) cut a note so its frontmatter is
// carried over. A block after a byte-order mark or blank lines used to be taken
// for body text and written away (merged note lost its id and parent).
import { frontmatterSplitForWrite as split } from "../../src/frontmatter-patch";
declare const __assert: (c: unknown, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const FM = "---\nid: 1700000000000\nparent: null\n---";

// Plain note: unchanged behaviour.
{
  const md = `${FM}\nHello\n`;
  const s = split(md)!;
  __eq(s.fm, FM, "plain: fm ends at the closing fence");
  __eq(s.body, "\nHello\n", "plain: body keeps its first line ending");
  __eq(s.fm + s.body, md, "plain: fm + body is the file");
}

// BOM before the block: the block (BOM included) is fm.
{
  const md = `\uFEFF${FM}\nHello`;
  const s = split(md)!;
  __eq(s.fm, `\uFEFF${FM}`, "BOM: kept inside fm");
  __eq(s.body, "\nHello", "BOM: body is only the text");
  __eq(s.fm + s.body, md, "BOM: round trip");
}

// Blank lines / spaces before the block.
{
  const md = `\n  \n${FM}\r\nHello`;
  const s = split(md)!;
  __assert(s.fm.endsWith("---") && s.fm.includes("id: 1700000000000"), "leading whitespace: block kept in fm");
  __eq(s.body, "\r\nHello", "leading whitespace: body after the fence");
}

// CRLF block.
{
  const md = "---\r\nid: 1\r\n---\r\nBody";
  const s = split(md)!;
  __eq(s.fm, "---\r\nid: 1\r\n---", "CRLF: fm");
  __eq(s.body, "\r\nBody", "CRLF: body");
}

// No frontmatter.
{
  __eq(split("Just text\n---\nmore"), { fm: "", body: "Just text\n---\nmore" }, "no fm: whole file is body");
  __eq(split("--- Agenda ---\nx\n---\n"), { fm: "", body: "--- Agenda ---\nx\n---\n" }, "a first line that only starts with dashes isn't a fence");
  __eq(split(""), { fm: "", body: "" }, "empty file");
}

// Opened, never closed: don't write.
{
  __eq(split("---\nid: 1\nparent: null\n"), null, "unclosed: null");
  __eq(split("\uFEFF---\nid: 1\n"), null, "unclosed after BOM: null");
  // 0.658.2: after blank lines, an unclosed `---` is a divider, not a block.
  __eq(split("\n---\nSome text after a rule\n"), { fm: "", body: "\n---\nSome text after a rule\n" }, "blank line then a lone divider: no fm");
  __eq(split("  ---\nx"), { fm: "", body: "  ---\nx" }, "indented lone divider: no fm");
}
