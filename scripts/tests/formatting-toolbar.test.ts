// 0.697.0 (review lows T3130, T3231): the line buttons on a blank first line, and
// formatting looked for outside code only.
import { parseFormatSpans, prefixLine, setHeadingLevel } from "../../src/formatting-toolbar";
import { moveLines } from "../../src/markdown-input";
import { endsInCode, lineStart } from "../../src/md-text";
import { fixDuplicatedEmphasisOpeners } from "../../src/emphasis-fix";
import { DEFAULT_IMPORT_OPTIONS, parseImport, splitCheckboxAware } from "../../src/text-importer";
import { splitIntoChunks } from "../../src/view-helpers";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

__eq([lineStart("\nb", 0), lineStart("\nb", 1), lineStart("a\nb", 3), lineStart("a", 1), lineStart("", 0)], [0, 1, 2, 0, 0], "where a line starts");

const box = (value: string, at: number): HTMLTextAreaElement => ({
  value, selectionStart: at, selectionEnd: at, focus() { /* nothing */ },
  setSelectionRange(s: number, e: number) { this.selectionStart = s; this.selectionEnd = e; },
  setRangeText(t: string, s: number, e: number) { this.value = this.value.slice(0, s) + t + this.value.slice(e); },
  dispatchEvent: () => true,
  ownerDocument: { activeElement: null, execCommand: () => false, defaultView: globalThis },
}) as unknown as HTMLTextAreaElement;
{
  const h = box("\nsecond", 0);
  setHeadingLevel(h, 2);
  __eq([h.value, h.selectionStart], ["## \nsecond", 3], "Heading on the blank first line");
  setHeadingLevel(h, 2);
  __eq(h.value, "\nsecond", "and off again");
  const c = box("\nsecond", 0);
  prefixLine(c, "- [ ] ");
  __eq([c.value, c.selectionStart], ["- [ ] \nsecond", 6], "Checkbox on the blank first line");
  prefixLine(c, "- [ ] ");
  __eq(c.value, "\nsecond", "and off again");
  const two = box("a\nsecond", 4);
  setHeadingLevel(two, 1);
  __eq(two.value, "a\n# second", "another line, as before");
}
__eq(moveLines("\nb", 0, 0, 1)?.text, "b\n", "moving a blank first line");

const spans = (t: string): string[] => parseFormatSpans(t).map((s) => `${s.type}:${s.inner}`);
__eq(spans("**b** *i* ==h== ||s|| ~~x~~ `c` [[l]]"), ["bold:b", "italic:i", "highlight:h", "spoiler:s", "strikethrough:x", "code:c", "link:l"], "every kind");
__eq(spans("*one*\n```js\na * b * c; x == y == z\n```\n*two*"), ["italic:one", "italic:two"], "not in a code block");
__eq(spans("> [!note]\n> ```\n> a *b* c\n> ```\n> *two*\n\n*three*"), ["italic:two", "italic:three"], "nor in one inside a callout");
__eq(spans("> ```\n> a *b*\n*after*"), ["italic:after"], "a quote that ends takes its code block along");
__eq(spans("~~~\n> *a*\n> ~~~\n*b*\n~~~\n*c*"), ["italic:c"], "a quoted line inside a code block doesn't end it");
__eq(spans("`a * b` and *c*"), ["code:a * b", "italic:c"], "a mark in inline code isn't the start of one after it");
__eq(spans("**use `a*b` now**"), ["bold:use `a*b` now"], "formatting around code");
__eq(spans("``x `y` *z*`` *w*"), ["code:x `y` *z*", "italic:w"], "code in double backticks");
{
  const t = "``x `y` z``", s = parseFormatSpans(t)[0];
  __eq([s.open, s.close, t.slice(s.outerStart, s.outerEnd)], ["``", "``", t], "its own marks");
}

// 0.697.1 (blind review): a code block that opens right after a list marker.
for (const [open, body, close] of [["- ```js", "  ", "  ```"], ["1. ```", "   ", "   ```"], ["* ~~~", "  ", "  ~~~"], ["> - ```", ">   ", ">   ```"], ["- 2) ````", "     ", "     ````"]]) {
  __eq(spans(`*one*\n${open}\n${body}a *b* c\n${body}- \`\`\`\n${close}\n*two*`), ["italic:one", "italic:two"], `code after a list marker: ${open}`);
}
__eq(spans("- ```a``` *b*\n- *c*"), ["code:a", "italic:b", "italic:c"], "inline code after a list marker opens nothing");
__eq(spans("-```\n*a*"), ["italic:a"], "no space: not a list marker");
// The same rule where text is split, imported, typed and tidied.
__eq(splitIntoChunks("a\n- ```js\n  x\n\n  y\n  ```\nb", "lines"), ["a", "- ```js\n  x\n\n  y\n  ```", "b"], "split by line: the block stays whole");
__eq(splitCheckboxAware("- ```\n  - [ ] x\n  ```\n- [ ] y"), ["- ```\n  - [ ] x\n  ```", "- [ ] y"], "no tasks out of code");
__eq(parseImport("one\n- ```\n  x\n  ```\ntwo", DEFAULT_IMPORT_OPTIONS).map((n) => n.body), ["one\n- ```\n  x\n  ```", "two"], "imported with the note above, like any code block");
__eq([endsInCode("- ```\n  a"), endsInCode("- ```\n  a\n  ```\nb")], [true, false], "autocomplete stays out of it, and comes back after");
__eq(fixDuplicatedEmphasisOpeners("- ```\n  ***a**\n  ```\n***b**"), "- ```\n  ***a**\n  ```\n**b**", "a doubled mark is mended outside it only");

// 0.697.2 (blind review): the block ends with its list item, closed or not.
{
  const t = "- ~~~old plan~~~\n- [ ] buy milk\n- [ ] call Bob\nnotes";
  __eq(splitCheckboxAware(t), ["- ~~~old plan~~~", "- [ ] buy milk", "- [ ] call Bob", "notes"], "tasks after it are split");
  __eq(parseImport(t, DEFAULT_IMPORT_OPTIONS).length, 4, "and imported one by one");
  __eq(splitIntoChunks("- ```\n  x\nb\nc", "lines"), ["- ```\n  x", "b", "c"], "split by line, in order");
}
__eq(spans("- ```\n  a *b*\n\n  c *d*\nnext *e*"), ["italic:e"], "a blank line doesn't end it");
__eq(spans("- ```\n  a *b*\n```\n*c*"), ["italic:c"], "a closing fence further left closes it");
__eq(spans("-\t```\n\ta *b*\n\t```\n*c*"), ["italic:c"], "indented with tabs");
__eq(spans("  ```\na *b*\n```\n*c*"), ["italic:c"], "outside a list the indent says nothing");
__eq(splitIntoChunks("- ```\n  x\n- ```\n  y\n  ```\n- z", "lines"), ["- ```\n  x", "- ```\n  y\n  ```", "- z"], "two code items in a row are two pieces");
// 0.697.4: code in a quote.
__eq([endsInCode("> ```\n> a"), endsInCode("> ```\n> a\n> ```\n> b"), endsInCode("> ```\n> a\nb"), endsInCode("```\n> a"), endsInCode("> a `b")], [true, false, false, true, true], "whether the caret is in code, in a quote too");
// 0.712.2: with the text after the caret, inline code has to end on that line.
__eq([endsInCode("it's 5` ", " long"), endsInCode("`", "`"), endsInCode("a `b ", "c` d"), endsInCode("a ``b ", "c` d"), endsInCode("a ``b ", "c`` d"), endsInCode("a `b ", "c\nd`"), endsInCode("`a` ", "b`"), endsInCode("```\na", "")], [false, true, true, false, true, false, false, true], "one backtick is only a backtick");
