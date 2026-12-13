/* Pure tests for src/emphasis-fix.ts (Phase 2 (m) round 1, 0.653.8). */
import { fixDuplicatedEmphasisOpeners as fix, pairBrackets } from "../../src/emphasis-fix";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

// The bug it exists for: a doubled opener before a shorter closer.
__eq(fix("***bold**"), "**bold**", "doubled bold opener trimmed");
__eq(fix("====hi=="), "==hi==", "doubled highlight opener trimmed");
__eq(fix('"""after"'), '"after"', "tripled quote opener trimmed");
__eq(fix("say ***bold** now"), "say **bold** now", "mid-sentence span trimmed");
__eq(fix("***a** and ***b**."), "**a** and **b**.", "two spans, trailing punctuation");
__eq(fix("``code`"), "`code`", "doubled backtick opener trimmed (no matching closer)");

// Valid markup is untouched.
__eq(fix("**bold**"), "**bold**", "symmetric span untouched");
__eq(fix("***bolditalic***"), "***bolditalic***", "symmetric triple untouched");
__eq(fix("****"), "****", "empty pair untouched");
__eq(fix("*i*"), "*i*", "single marker untouched");
__eq(fix('"hi"'), '"hi"', "quoted span untouched");

// The round 1 findings: ordinary text rewritten on send.
__eq(fix("if (a == b) x = 1"), "if (a == b) x = 1", "== comparison untouched");
for (const s of ["||Total|\n|---|---|\n|a|1|", "| a ||42|"]) __eq(fix(s), s, "a table row keeps its empty cell");
__eq(fix("cat log || echo fail | tee out"), "cat log || echo fail | tee out", "|| untouched");
__eq(fix("a === b && c = d"), "a === b && c = d", "=== untouched");
__eq(fix("x==y=z"), "x==y=z", "glued operators untouched");
__eq(fix("don''t do''it'"), "don''t do''it'", "apostrophes inside words untouched");

// Code is never touched.
__eq(fix("run `***x**` now"), "run `***x**` now", "inline code span untouched");
__eq(fix("```\n***x**\nif (a == b) c = d\n```\n***y**"), "```\n***x**\nif (a == b) c = d\n```\n**y**", "fenced block untouched, text after it fixed");
__eq(fix("~~~js\n====a==\n~~~"), "~~~js\n====a==\n~~~", "tilde fence untouched");
__eq(fix("```\nnever closed ***x**"), "```\nnever closed ***x**", "unclosed fence protects to the end");

// Multi-line text and CRLF keep their line breaks.
__eq(fix("line one\n***two**\nthree"), "line one\n**two**\nthree", "multi-line");
__eq(fix("a\r\n***b**\r\nc"), "a\r\n**b**\r\nc", "CRLF kept");

// 0.653.25 (review (m) r6 M1): paths and globs are not emphasis.
__eq(fix("ignore src/**/*.ts please"), "ignore src/**/*.ts please", "glob after a slash untouched");
__eq(fix("**/*.md"), "**/*.md", "leading glob untouched");
__eq(fix("path/**/x*.log"), "path/**/x*.log", "glob mid-path untouched");
__eq(fix("C:\\**\\*.txt"), "C:\\**\\*.txt", "backslash glob untouched");
// (m) r6 M2: valid nested emphasis is kept.
__eq(fix("***bold** then italic*"), "***bold** then italic*", "italic around a bold run kept");
__eq(fix("***Note:** this whole sentence is italic*"), "***Note:** this whole sentence is italic*", "nested Note kept");
__eq(fix("''quoted'"), "''quoted'", "apostrophes not treated as markers");
__eq(fix("x = ''y'"), "x = ''y'", "doubled apostrophe in code-ish text kept");
// still fixed: the slip with nothing closing later on the line.
__eq(fix("***bold** and more"), "**bold** and more", "slip with no later closer still trimmed");
__eq(fix("***a**\nthen *b*"), "**a**\nthen *b*", "a closer on the NEXT line doesn't count");
// 0.653.49 (review (m) r17 M1)
for (const keep of ["`arr[idx[map[0]]]`", "```js\nlet a = [[[1, 2], [3, 4]]];\n```", "- x\n    ```\n    [[[1]]]\n    ```", "[[Note]] [a](b)"]) __eq(pairBrackets(keep), keep, "brackets kept: " + keep);
__eq(pairBrackets("[[[Note]]] and `a[b[c[0]]]` [[[[x]]]]"), "[[Note]] and `a[b[c[0]]]` [[x]]", "prose is tidied around code");
