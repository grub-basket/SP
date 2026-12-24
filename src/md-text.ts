/** Small rules about Markdown text that the composer, the split, the text import
 *  and the send clean-ups share (0.664.3). Pure: no Obsidian imports. */

import { charBefore, matchesUnless } from "./regex-guard";
/** Follows fenced code blocks line by line: ``` or ~~~, at any indent. A block
 *  ends at a bare run of the same character at least as long, or runs to the
 *  end. A line like "```code``` and more" is inline code, not a fence. 0.697.1
 *  (blind review): a block can open right after a list marker ("- ```js", "1. ```");
 *  missed, its closing fence was read as one that opens. It can't close after one.
 *  0.697.2: such a block also ends with its item, at a line indented less than the
 *  item's text. Only a bare closing fence may stand further left. */
export class FenceTracker {
  private fence: string | null = null;
  /** Whether the last line opened a block. */
  opened = false;
  private itemIndent = 0; // where the text of the block's list item starts; 0: not in one
  /** Whether the block the last line belonged to is still open after it. */
  get open(): boolean { return this.fence !== null; }
  /** Take the next line: true when it belongs to a code block, fences included. */
  next(line: string): boolean {
    this.opened = false;
    if (this.fence) {
      const m = /^\s*(`{3,}|~{3,})\s*$/.exec(line);
      const closes = !!m && m[1][0] === this.fence[0] && m[1].length >= this.fence.length;
      if (closes || !line.trim() || widthOf(/^\s*/.exec(line)![0]) >= this.itemIndent) {
        if (closes) this.fence = null;
        return true;
      }
      this.fence = null; // the item ended, and its code with it: read the line as any other
    }
    const m = /^(\s*(?:(?:[-*+]|\d{1,9}[.)])\s+)*)(`{3,}|~{3,})(.*)$/.exec(line);
    if (!m || (m[2][0] === "`" && m[3].includes("`"))) return false;
    this.fence = m[2];
    this.itemIndent = m[1].trim() ? widthOf(m[1]) : 0;
    this.opened = true;
    return true;
  }
}

/** How wide the start of a line is, a tab going on to the next fourth column. */
function widthOf(start: string): number {
  let w = 0;
  for (const c of start) w += c === "\t" ? 4 - (w % 4) : 1;
  return w;
}

/** `text` without blank lines at its start and without blank space at its end.
 *  The first line keeps its indent: it can be a nested item or indented code. */
export const trimBlock = (text: string): string => text.replace(/^(?:[^\S\n]*\n)+/, "").replace(/\s+$/, "");

/** Where the line holding `at` starts. At 0 it's 0: lastIndexOf("\n", -1) still
 *  looks at index 0, so on a blank first line it gave the second one (0.697.0). */
export const lineStart = (text: string, at: number): number => (at <= 0 ? 0 : text.lastIndexOf("\n", at - 1) + 1);

/** The inline code in `line`: a run of backticks up to the next run as long. */
export function codeSpans(line: string): { start: number; end: number; ticks: number }[] {
  return matchesUnless(line, /(`+)(?!`)(?:.*?[^`])\1(?!`)/g, (c) => /[`\\]/.test(charBefore(c))).map((m) => ({ start: m.index, end: m.index + m[0].length, ticks: m[1].length }));
}

/** Cut `text` at `at`. A cut inside a line takes the spaces at the cut away; a
 *  cut at a line's start leaves that line's indent. */
export function cutAt(text: string, at: number): [string, string] {
  const before = text.slice(0, at), after = text.slice(at);
  const midLine = before.slice(before.lastIndexOf("\n") + 1).trim() !== "";
  return [before.replace(/\s+$/, ""), trimBlock(midLine ? after.replace(/^[^\S\n]+/, "") : after)];
}

/** FenceTracker for whole notes: also follows a block in a quote or callout, which
 *  ends with it. */
class NoteFences {
  private fences = new FenceTracker();
  private quoted = false;
  next(line: string): boolean {
    const inQuote = /^\s*>/.test(line);
    if (this.fences.open && this.quoted && !inQuote) this.fences = new FenceTracker(); // the quote ended, and its code with it
    if (!this.fences.open) this.quoted = inQuote;
    return this.fences.next(this.quoted ? line.replace(/^(?:\s*>)+/, "") : line);
  }
}

/** Whether the end of `before` is inside a code block or inline code. With `after`, the
 *  text that follows, inline code has to end there too (0.712.2): one backtick earlier
 *  on the line is only a backtick. */
export function endsInCode(before: string, after?: string): boolean {
  const lines = before.split("\n"), fences = new NoteFences();
  let inFence = false;
  for (const line of lines) inFence = fences.next(line);
  const open = lines[lines.length - 1].replace(/(`+)(?!`)[^`]*\1(?!`)/g, "");
  if (inFence || after === undefined) return inFence || open.includes("`");
  const ends = new Set((/^.*/.exec(after)![0].match(/`+/g) ?? []).map((t) => t.length));
  return (open.match(/`+/g) ?? []).some((t) => ends.has(t.length));
}

/** `text`, as long as before, with its code blanked out: fenced blocks (in a quote or
 *  callout too) and inline code. `found` gets each piece of inline code. */
export function blankCode(text: string, found?: (start: number, end: number, ticks: number) => void): string {
  const blank = (s: string): string => "\0".repeat(s.length);
  const fences = new NoteFences();
  let at = 0;
  return text.split("\n").map((line) => {
    const start = at;
    at += line.length + 1;
    if (fences.next(line)) return blank(line);
    let out = line;
    for (const c of codeSpans(line)) {
      found?.(start + c.start, start + c.end, c.ticks);
      out = out.slice(0, c.start) + blank(line.slice(c.start, c.end)) + out.slice(c.end);
    }
    return out;
  }).join("\n");
}

const WEB = String.raw`(?:https?:)?\/\/`;
const ALT = String.raw`(?:\\.|[^\\[\]]|\[[^[\]]*\])*`; // a picture's description, one pair of brackets deep
const PICTURE = new RegExp(String.raw`!\[${ALT}\]\(\s*<?${WEB}[^)\n]*\)`, "gi");
const REF_PICTURE = new RegExp(String.raw`!\[(${ALT})\](?!\()(?:\[([^[\]]*)\])?`, "g");
const WEB_REF = new RegExp(String.raw`^[ \t>]*\[([^[\]]+)\]:\s*<?${WEB}`, "gim");
const ATTRIBUTE = String.raw`([^\s"'<>\/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'<>][^\s<>]*(?=[\s>]|$)))?`;
const TAG = new RegExp(String.raw`<([a-z][\w-]*)((?:[\s\/]+${ATTRIBUTE})*)[\s\/]*>`, "gi");
/** The elements on which an attribute loads something by itself. Not script or link:
 *  Obsidian takes those out when it shows a note. */
const LOADS = new Map(Object.entries({
  src: /^(img|image|video|audio|source|track|iframe|frame|embed|input)$/i,
  srcset: /^(img|image|source)$/i,
  poster: /^video$/i,
  data: /^object$/i,
  background: /^(body|table|thead|tbody|tfoot|tr|td|th)$/i,
  href: /^(image|use)$/i,
  "xlink:href": /^(image|use)$/i,
}));

/** Whether this one tag fetches something from the web. */
function tagLoads(tag: string, attributes: string): boolean {
  for (const [, name, quoted] of attributes.matchAll(new RegExp(ATTRIBUTE, "g"))) {
    const key = name.toLowerCase(), value = (quoted ?? "").replace(/^["']|["']$/g, "");
    if (key === "style" ? new RegExp(String.raw`url\(\s*(?:["']|&quot;|&#39;)?\s*${WEB}`, "i").test(value)
      : !!LOADS.get(key)?.test(tag) && new RegExp((key === "srcset" ? String.raw`(?:^|[\s,])` : String.raw`^\s*`) + WEB, "i").test(value)) return true;
  }
  return false;
}

/** `md` with the marks of web pictures, and of HTML that fetches from the web, made
 *  plain text: a last look at what is pasted into a secure folder, where showing a
 *  note would download them (0.697.2). Obsidian's converter escapes nothing, so a
 *  page's text can be a picture. A help, not a barrier: one typed by hand loads.
 *  0.697.3 (blind review): text that can't load anything stays as it is; that goes
 *  for code, and for every picture or tag without a web address of its own. */
export function withoutWebPictures(md: string): string {
  const marks = blankCode(md).replace(/<!--[\s\S]*?-->/g, (c) => "\0".repeat(c.length));
  const label = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();
  const refs = new Set([...marks.matchAll(WEB_REF)].map((m) => label(m[1])));
  const cuts = [...marks.matchAll(PICTURE)].map((m) => m.index);
  if (refs.size) for (const m of marks.matchAll(REF_PICTURE)) if (refs.has(label(m[2] || m[1]))) cuts.push(m.index);
  for (const m of marks.matchAll(TAG)) if (tagLoads(m[1], m[2])) cuts.push(m.index);
  let out = md;
  for (const at of cuts.sort((a, b) => b - a)) {
    if (/\\*$/.exec(md.slice(0, at))![0].length % 2) continue; // plain text already
    out = out.slice(0, at) + (md[at] === "<" ? "&lt;" : "\\!") + out.slice(at + 1);
  }
  return out;
}
