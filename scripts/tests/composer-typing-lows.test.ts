/* 0.664.3 (review lows, composer group 3): text rewritten on typing or saving. */
(globalThis as any).window ??= globalThis;
import { fixDuplicatedEmphasisOpeners as fix, pairBrackets } from "../../src/emphasis-fix";
import { MarkdownInput, straightenCurlyQuotes } from "../../src/markdown-input";
import { ComposerAutocomplete } from "../../src/composer-autocomplete";
import { splitIntoChunks } from "../../src/view-helpers";
import { CHECKBOX_START, hasMixedCheckboxLines, isCheckboxLine, parseImport, splitCheckboxAware, DEFAULT_IMPORT_OPTIONS } from "../../src/text-importer";
import { getSettings } from "../../src/settings";
import * as T from "../../src/md-text";

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const __eq: (a: unknown, b: unknown, m: string) => void;

// L70, L126: the send clean-up leaves code and single closers alone.
for (const keep of ["see:\n\n    a = ***b** c\n", "\t***x**", "**1*", "==mark= x", "***bold** then italic*", "x = ''y'"]) __eq(fix(keep), keep, `unchanged: ${JSON.stringify(keep)}`);
__eq(fix("- a\n    - ***b**"), "- a\n    - **b**", "a nested list item is still cleaned up");
__eq(pairBrackets("a:\n\n    m = [[[1]]]"), "a:\n\n    m = [[[1]]]", "brackets in indented code stay");
__eq(fix("```x``` is ***b**"), "```x``` is **b**", "inline triple backticks don't open a block");
__eq(straightenCurlyQuotes("“Don’t” [[Don’t stop]] ‘x’"), "\"Don't\" [[Don’t stop]] 'x'", "a link keeps its note's name");

// L245, L234: what a split cuts.
__eq(splitIntoChunks("```code``` one\ntwo", "lines"), ["```code``` one", "two"], "inline triple backticks don't swallow the next line");
__eq(splitIntoChunks("a\n~~~\nx\n\ny\n~~~\nb", "lines"), ["a", "~~~\nx\n\ny\n~~~", "b"], "a ~~~ block stays whole (lines)");
__eq(splitIntoChunks("~~~\nx\n\ny\n~~~\n\nb", "paragraphs"), ["~~~\nx\n\ny\n~~~", "b"], "and by paragraph");
__eq(splitIntoChunks("````\n```\n# no\n````\n# yes\nt", "headings"), ["````\n```\n# no\n````", "# yes\nt"], "and by heading, with a fence inside a longer one");
__eq(splitIntoChunks("a\n\n    code\n    more", "paragraphs"), ["a", "    code\n    more"], "a paragraph keeps its first line's indent");
__eq(splitIntoChunks("\n a \n\n\nb\n", "lines"), ["a", "b"], "lines are trimmed as before");
__eq(splitIntoChunks("```\nopen", "lines"), ["```\nopen"], "an unclosed block is one chunk");
__eq(splitCheckboxAware("one\n\ntwo\n\n- [ ] t\n\nthree"), ["one\n\ntwo", "- [ ] t", "three"], "paragraphs beside checkboxes stay apart");
__eq(hasMixedCheckboxLines("text\n~~~\n- [ ] x\n~~~"), false, "a checkbox in a ~~~ block isn't one");
__eq(parseImport("a\n~~~\nx\n  y\n~~~\nb", { ...DEFAULT_IMPORT_OPTIONS, keepCodeBlocks: true }).map((n) => n.body), ["a\n~~~\nx\n  y\n~~~", "b"], "the text import keeps ~~~ blocks whole");

// L308: Go code isn't a checkbox.
for (const go of ["[]string{\"a\"}", "[]*pkg.T{}", "[]byte(\"x\")"]) __eq([CHECKBOX_START.test(go), parseImport(go, DEFAULT_IMPORT_OPTIONS)[0].body], [false, go], `not a task: ${go}`);
__eq([isCheckboxLine("[]milk"), isCheckboxLine("[] call(mom)"), isCheckboxLine("[ ] string{"), parseImport("[x] done", DEFAULT_IMPORT_OPTIONS)[0].body], [true, true, true, "[x] done"], "checkboxes still are");

// A stand-in text box: types a key the way the browser would unless it's handled.
class Box {
  value = ""; selectionStart = 0; selectionEnd = 0;
  setSelectionRange(a: number, b: number): void { this.selectionStart = a; this.selectionEnd = b; }
  dispatchEvent(): boolean { return true; }
  insert(t: string): void { this.value = this.value.slice(0, this.selectionStart) + t + this.value.slice(this.selectionEnd); this.setSelectionRange(this.selectionStart + t.length, this.selectionStart + t.length); }
}
const s: any = getSettings(); const was = { ...s };
Object.assign(s, { autoPairBrackets: true, spoilerMarkup: true, tableAssists: false });
const app: any = { vault: { getConfig: () => undefined } };
const press = (m: any, b: Box, key: string): void => {
  let handled = false;
  m.onKeyDown({ key, isComposing: false, keyCode: 0, preventDefault: () => { handled = true; }, stopPropagation() { /* none */ } });
  if (!handled) b.insert(key === "Enter" ? "\n" : key);
};
const typed = (keys: string, start = ""): string => {
  const b = new Box(); b.insert(start); const m = new MarkdownInput(app, b as any, { insertsNewline: () => true });
  for (const k of keys) press(m, b, k);
  return b.value.slice(0, b.selectionStart) + "|" + b.value.slice(b.selectionStart);
};
// L206, L207, L321.
__eq(["a==1", "2**3", "x||y", "a == b"].map((t) => typed(t)), ["a==1|", "2**3|", "x||y|", "a == b|"], "an operator leaves no closing marker");
__eq(["***both***", "***wow!***", "**bold**", "say ==hi== ok", "~~~", "||s||"].map((t) => typed(t)), ["***both***|", "***wow!***|", "**bold**|", "say ==hi== ok|", "~~~|", "||s|||"], "a span typed whole comes out as typed");
__eq([typed("**"), typed("**", "note "), typed("**", "太")], ["**|**", "note **|**", "太**|**"], "a span still gets its closer, mid-sentence in Chinese too");
__eq(typed("**", "**bold"), "**bold**|", "closing a span whose opener was pasted adds no pair");

// L246: Enter right after the marker of an item with text.
const enterAt = (line: string, at: number): string => { const b = new Box(); b.value = line; b.setSelectionRange(at, at); press(new MarkdownInput(app, b as any, { insertsNewline: () => true }), b, "Enter"); return b.value.slice(0, b.selectionStart) + "|" + b.value.slice(b.selectionStart); };
__eq([enterAt("- text", 2), enterAt("- [x] done", 6), enterAt("  2. two", 5), enterAt("> q", 2)], ["- \n- |text", "- [ ] \n- [x] |done", "  2. \n  3. |two", "> \n> |q"], "a new empty item above, the item unchanged");
__eq([enterAt("- ", 2), enterAt("- text", 6)], ["|", "- text\n- |"], "an empty item still ends the list, and a full one continues it");

// L94, L180: snippets expand only after a typed space, and not in code.
{
  s.snippets = [{ trigger: "fyi", value: "for your information", enabled: true }];
  const run = (value: string, e?: unknown): string => {
    const b = new Box(); b.insert(value);
    const a: any = new ComposerAutocomplete(app, b as any);
    Object.assign(a, { close() { /* none */ }, detectTrigger: () => null });
    if (e) a.onInput(e); else a.onCompositionEnd();
    return b.value;
  };
  const ev = (inputType: string): unknown => ({ inputType, isComposing: false });
  const full = "for your information ";
  __eq([run("fyi ", ev("insertText")), run("fyi\n", ev("insertLineBreak")), run("fyi ")], [full, full.trimEnd() + "\n", full], "a typed space or line break, or an IME's, expands");
  __eq([run("fyi ", ev("deleteContentBackward")), run("fyi ", ev("insertFromPaste")), run("fyi ", {})], ["fyi ", "fyi ", "fyi "], "Backspace, paste and our own edits don't");
  __eq([run("`x fyi ", ev("insertText")), run("```\nfyi ", ev("insertText")), run("`x` fyi ", ev("insertText"))], ["`x fyi ", "```\nfyi ", "`x` " + full], "nor in code");
}
Object.assign(s, was);

// L203, L247: cutting a note.
__eq(T.cutAt("a\n    b\n    c", 2), ["a", "    b\n    c"], "a cut at a line's start keeps the indent");
__eq(T.cutAt("one two", 3), ["one", "two"], "a cut inside a line takes the space");
__eq(T.cutAt("one  \n\n  two  ", 3), ["one", "  two"], "and the blank lines after it");
export {};
