/* Pure tests for src/regex-guard.ts, and for the code that used a regex lookbehind
 * before 0.720.1 (iOS before 16.4 can't parse one): each must still read text as the
 * lookbehind did. Node can parse them, so the old patterns are the reference here. */
import { readdirSync, readFileSync } from "node:fs";
import { charBefore, matchesUnless, replaceUnless } from "../../src/regex-guard";
import { codeSpans } from "../../src/md-text";
import { splitRow } from "../../src/md-tables";
import { stripInlineMarkdown } from "../../src/slug-service";
import { expandShortcodes } from "../../src/emoji-shortcodes";
import { splitAttachments } from "../../src/attachment-refs";
import { nonLinkRanges } from "../../src/attachment-split-core";
import { parseFormatSpans } from "../../src/formatting-toolbar";
import { parseNaturalDate } from "../../src/natural-date";
import { fixDuplicatedEmphasisOpeners } from "../../src/emphasis-fix";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const after = (re: RegExp) => (m: RegExpExecArray): boolean => re.test(charBefore(m));
const found = (ms: Iterable<RegExpMatchArray>): unknown[] => [...ms].map((m) => [m.index, ...m]);

// The helper itself.
__eq(found(matchesUnless("aXaaX", /a/g, after(/a/))), [[0, "a"], [2, "a"]], "a match turned down doesn't use up the next");
__eq(found(matchesUnless("ab", /x*/g, () => false)).length, 3, "empty matches end");
__eq(charBefore(/a/.exec("a")!), "", "nothing before the start");
__eq(charBefore(/a/.exec("x𝒜a")!), "𝒜", "a letter two places long comes back whole");
__eq(charBefore(/a/.exec("\na")!), "\n", "a line break is a character too");
__eq(matchesUnless("😀😀", /./gu, () => true).length, 0, "turning down a two-place character still moves on");
__eq(matchesUnless("😀b", /x*/gu, () => false).map((m) => m.index), [0, 2, 3], "and so does an empty match at one");
__eq(replaceUnless("a-b $1", /[ab]/g, after(/-/), () => "$&"), "$&-b $1", "a replacement is taken as it is");
const shared = /a/g; shared.lastIndex = 2;
__eq(matchesUnless("aaa", shared, () => false).length, 3, "starts at the beginning");
__eq(shared.lastIndex, 2, "leaves the regex it was given alone");

// Each old pattern against its replacement, on text made of the pieces that matter.
const midWord = after(/[\w-]/);
const CASES: [string, RegExp, RegExp, (m: RegExpExecArray) => boolean, string[]][] = [
  ["file link", /(?<!!)\[\[(?=[^\]|]*[^\s\]|])([^\]|]+)(?:\|[^\]]+)?\]\]/g, /\[\[(?=[^\]|]*[^\s\]|])([^\]|]+)(?:\|[^\]]+)?\]\]/g, after(/!/), ["!", "[[", "]]", "[", "]", "|", "a", " ", "a.png"]],
  ["inline code", /(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g, /(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g, after(/`/), ["`", "`", "``", "a", " ", "\n", "\\"]],
  ["code span", /(?<![`\\])(`+)(?!`)(?:.*?[^`])\1(?!`)/g, /(`+)(?!`)(?:.*?[^`])\1(?!`)/g, after(/[`\\]/), ["`", "`", "``", "a", " ", "\n", "\\"]],
  ["shortcode", /(?<!\d):([a-z0-9][a-z0-9_+-]{0,30}):/gi, /:([a-z0-9][a-z0-9_+-]{0,30}):/gi, after(/\d/), [":", ":", "1", "a", "cat", "_", " "]],
  ["italic", /(?<!\*)\*([^*\n]+?)\*(?!\*)/g, /\*([^*\n]+?)\*(?!\*)/g, after(/\*/), ["*", "*", "**", "a", " ", "\n"]],
  ["*emphasis*", /(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])/g, /\*(?!\s)([^*\n]*?[^*\s])\*(?![\w*])/g, after(/[\w*]/), ["*", "*", "**", "a", " ", ".", "\n"]],
  ["_emphasis_", /(?<![\w_])_(?!\s)([^_\n]+?)(?<!\s)_(?![\w_])/g, /_(?!\s)([^_\n]*?[^_\s])_(?![\w_])/g, after(/\w/), ["_", "_", "__", "a", " ", ".", "\n"]],
  ["time", /(?:\b(at)\s+)?(?<![\d.])(\d{1,2})(?:([:.])(\d{2})(?!\.?\d))?(?!\.\d)\s*(am|pm|a\.m\.|p\.m\.)?(?!\w)/gi, /(?:\b(at)\s+)?(\d{1,2})(?:([:.])(\d{2})(?!\.?\d))?(?!\.\d)\s*(am|pm|a\.m\.|p\.m\.)?(?!\w)/gi, (c) => !c[1] && /[\d.]/.test(charBefore(c)), ["at", " ", " ", "1", "9", "30", ".", ":", "pm", "a.m.", "x"]],
  ["dotted time", /(?<![\d.]|\b(?:on|the)\s)(\d{1,2})\.(\d{2})(?![\d.])/g, /(\d{1,2})\.(\d{2})(?![\d.])/g, (c) => /(?:[\d.]|\b(?:on|the)\s)$/.test(c.input.slice(0, c.index)), ["on", "the", " ", " ", "9.30", "12.15", "9", "12", "30", ".", "x"]],
  ["search filter", /(?<![\w-])(in|before|after|on):\s*(?:\[([^\]]*)\]|([^]*?)(?=\s+(?:in|before|after|on):|$))/gi, /(in|before|after|on):\s*(?:\[([^\]]*)\]|([^]*?)(?=\s+(?:in|before|after|on):|$))/gi, midWord, ["in:", "on:", "before:", "In:", " ", " ", "-", "[", "]", "a", "\n"]],
];
let seed = 7201;
const pick = (n: number): number => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return Math.floor(((t ^ (t >>> 14)) >>> 0) / 4294967296 * n); };
const text = (bits: string[]): string => Array.from({ length: 1 + pick(14) }, () => bits[pick(bits.length)]).join("");
for (const [name, old, now, skip, bits] of CASES) {
  let matched = 0, wrong = "";
  for (let i = 0; i < 20000 && !wrong; i++) {
    const t = text(bits), a = found(t.matchAll(old)), b = found(matchesUnless(t, now, skip));
    if (a.length) matched++;
    if (JSON.stringify(a) !== JSON.stringify(b)) wrong = t;
  }
  __eq(wrong, "", `${name}: reads as the lookbehind did`);
  __assert(matched > 500, `${name}: the made-up text has matches in it (${matched})`);
}
let pipes = "";
for (let i = 0; i < 20000 && !pipes; i++) {
  const t = text(["|", "\\", "a"]);
  if (t.replace(/(?<!\\)\|/g, "\\|") !== t.replace(/\\?\|/g, "\\|")) pipes = t;
}
__eq(pipes, "", "a link's pipe: escaped once");

// No lookbehind anywhere in src/. The store check reads only literals, and missed one
// built from a string (emphasis-fix.ts, which runs on every send).
const files = (readdirSync("src", { recursive: true }) as string[]).filter((f) => f.endsWith(".ts"));
__assert(files.length > 100, "src/ is being read");
for (const f of files) {
  const lines = readFileSync(`src/${f}`, "utf8").split("\n").filter((l) => !/^\s*(\*|\/\/|\/\*)/.test(l));
  __eq(lines.filter((l) => /\(\?<[!=]/.test(l)), [], `${f}: no lookbehind`);
}

// And where they're used.
__eq(codeSpans("a \\`no` `yes`").map((s) => [s.start, s.end]), [[6, 9]], "codeSpans: an escaped backtick opens nothing");
__eq(splitRow("| [[a|b]] | c |"), ["[[a\\|b]]", "c"], "splitRow: a link's pipe comes back escaped");
__eq(stripInlineMarkdown("*a* snake_case_x _b_ 2 * 3 * 4"), "a snake_case_x b 2 * 3 * 4", "stripInlineMarkdown");
__eq(expandShortcodes("10:00:15 :cat::dog:", false).text, "10:00:15 🐱🐶", "expandShortcodes: side by side, and not in a time");
__eq(splitAttachments("[[a.png]] ![[Note]]").attachments, ["a.png"], "splitAttachments");
__eq(nonLinkRanges("x `` a`b `` y"), [[2, 11]], "nonLinkRanges");
__eq(parseFormatSpans("**b** *i*").map((s) => s.type), ["bold", "italic"], "parseFormatSpans: bold isn't italic");
const now = new Date(2026, 11, 23, 8).getTime();
__eq(fixDuplicatedEmphasisOpeners("***b** x***b** 𝒜***b** 😀***b**"), "**b** x***b** 𝒜***b** 😀**b**", "the send clean-up: not after a letter, of any size");
__assert(!!parseNaturalDate("tomorrow 9.30", { now }) && !!parseNaturalDate("today at 3", { now }), "parseNaturalDate: a dotted time, and one after at");
