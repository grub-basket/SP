import { FenceTracker } from "./md-text";
import { charBefore, replaceUnless } from "./regex-guard";

/** 0.353.0: post-send cleanup for a mobile autopair bug: on some mobile
 *  keyboards, producing a closing emphasis pair leaves the OPENING marker
 *  doubled (`***bold**`, `====hi==`, `"""after"`). This trims an opening run
 *  that is LONGER than its closing run down to match. Symmetric spans
 *  (`**bold**`) and empty pairs (`****`) are left alone; single-marker inline
 *  (`*i*`) never matches (the opener must be 2+). Runs on send, behind the
 *  `fixAutopairDupOnSend` setting. Brackets are deliberately not covered.
 *
 *  Phase 2 (m) round 1, 0.653.8 (moved here from markdown-input.ts so it can
 *  be unit-tested). It matched any run of 2+ markers followed later by a
 *  shorter run, so it rewrote ordinary text on every send:
 *  `if (a == b) x = 1` became `if (a = b) x = 1`, `a || b | c` lost a pipe,
 *  `===` became `=`, including inside code. Now a run is only treated as an
 *  emphasis span the way Markdown reads one: the opener isn't glued to a
 *  letter, digit or another marker on its left and touches text on its right;
 *  the closer touches text on its left and isn't glued to a letter, digit or
 *  marker on its right. And nothing inside fenced code blocks or inline code
 *  spans is touched. */
export function fixDuplicatedEmphasisOpeners(text: string): string {
  return mapOutsideFences(text, (seg) => mapOutsideInlineCode(seg, fixSpans));
}

// 0.653.25 (review (m) r6 M2): no `'` — `''quoted'` and `x = ''y'` are ordinary
// text far more often than a doubled-apostrophe autopair slip.
// 0.653.47 (review (m) r16 M2): no `|`: `||Total|` is a table row with an empty
// cell, and it lost the cell.
const MARKERS = ["*", "~", "=", "`", '"'];

/** 0.201.2: three or more brackets in a row become a pair: nothing beyond `[[ ]]`
 *  is meant in prose. 0.653.49 (review (m) r17 M1): not in code (`a[b[c[0]]]`). */
export function pairBrackets(text: string): string {
  return mapOutsideFences(text, (seg) => mapOutsideInlineCode(seg, (s) => s.replace(/\[{3,}/g, "[[").replace(/\]{3,}/g, "]]")));
}

function fixSpans(seg: string): string {
  let out = seg;
  for (const m of MARKERS) {
    const e = m.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
    // <not after a word char or marker> <opener 2+> <starts with non-space>
    // <inner: no marker, no newline, ends with non-space> <closer 1+>
    // <not before a word char or marker>
    // 0.653.25 (review (m) r6 M1): not a path or glob — the opener isn't after
    // `/` or `\`, the inner text doesn't start with `/`, `\` or `.` nor end
    // with `/` or `\` (`src/**/*.ts`, `**/*.md` were rewritten to `*/`).
    const re = new RegExp(`(${e}{2,})(?=[^\\s/\\\\.${e}])([^${e}\\n]*[^\\s/\\\\${e}])(${e}+)(?![\\p{L}\\p{N}_${e}])`, "gu");
    const glued = new RegExp(`[\\p{L}\\p{N}_/\\\\${e}]`, "u");
    out = replaceUnless(out, re, (s) => glued.test(charBefore(s)), (s) => {
      const [full, open, inner, close] = s;
      if (open.length <= close.length) return full;
      // 0.664.3 (review lows L70): `*`, `~` and `=` are only paired two at a time,
      // so a single one isn't a closer whose opener was doubled (`**1*`, `==mark= x`).
      if (close.length === 1 && (m === "*" || m === "~" || m === "=")) return full;
      // 0.653.25 (review (m) r6 M2): nested emphasis — `***bold** then italic*`
      // closes the rest of the opener later on the line; that's valid, not a slip.
      const extra = open.length - close.length;
      const end = s.index + full.length;
      const eol = s.input.indexOf("\n", end);
      const rest = s.input.slice(end, eol < 0 ? undefined : eol);
      if (new RegExp(`[^\\s${e}]${e}{${extra}}(?![\\p{L}\\p{N}_${e}])`, "u").test(rest)) return full;
      return close + inner + close;
    });
  }
  return out;
}

/** Apply `f` to the text outside code blocks: fenced ones, and (0.664.3, review
 *  lows L70) ones indented by four spaces or a tab after a blank line. */
function mapOutsideFences(text: string, f: (s: string) => string): string {
  const out: string[] = [];
  let buf: string[] = [];
  const fences = new FenceTracker();
  const flush = (): void => { if (buf.length) { out.push(f(buf.join("\n"))); buf = []; } };
  let codeMayStart = true; // after a blank line, or going on from indented code
  for (const line of text.split("\n")) {
    const blank = line.trim() === "";
    const fenced = fences.next(line);
    const indented: boolean = !fenced && !blank && codeMayStart && /^(?: {4}| {0,3}\t)/.test(line);
    codeMayStart = blank || indented;
    if (fenced || indented) { flush(); out.push(line); } else buf.push(line);
  }
  flush();
  return out.join("\n");
}

/** Apply `f` to the text outside inline code spans: a run of N backticks up
 *  to the next run of exactly N. A run with no matching closer is plain text
 *  (so a doubled-backtick opener like ``code` can still be fixed). */
function mapOutsideInlineCode(seg: string, f: (s: string) => string): string {
  let out = "";
  let plainStart = 0;
  let i = 0;
  while (i < seg.length) {
    if (seg[i] !== "`") { i++; continue; }
    let j = i;
    while (j < seg.length && seg[j] === "`") j++;
    const run = j - i;
    let k = j;
    let close = -1;
    while (k < seg.length) {
      if (seg[k] !== "`") { k++; continue; }
      let e = k;
      while (e < seg.length && seg[e] === "`") e++;
      if (e - k === run) { close = k; break; }
      k = e;
    }
    if (close < 0) { i = j; continue; }
    out += f(seg.slice(plainStart, i)) + seg.slice(i, close + run);
    i = plainStart = close + run;
  }
  return out + f(seg.slice(plainStart));
}
