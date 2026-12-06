/** 0.632.0 — the #tags written in a secure note's text.
 *
 *  A plain note's #tags are found by Obsidian (metadataCache) and Search
 *  finds the note by them. Obsidian never reads a secure note's text, so the
 *  #tags in it are worked out here, on every save, and kept in the note's
 *  SEALED header as `bodyTags` (never on disk in the clear). The header's
 *  own `tags` list is separate: it holds the tags set on the note itself
 *  ("task", which makes it a task, as a plain note's frontmatter tag does).
 *  Search, Find and the Search picker use both lists (secureNoteTags); only
 *  `tags` decides whether a note is a task, as in the plain list, where an
 *  inline #task doesn't make a task either.
 *
 *  Which text counts as a tag follows Obsidian's own rule: `#` at the start
 *  of a line or after a space, then letters, digits, `_`, `-`, `/` (and
 *  other non-punctuation characters such as emoji), with at least one
 *  character that isn't a digit. Tags inside code (fenced blocks, `inline
 *  code`) and %%comments%% don't count. Matched without case (the first
 *  spelling is kept); at most SECURE_MAX_BODY_TAGS, each at most
 *  SECURE_MAX_TAG_LENGTH characters (longer ones are left out).
 *
 *  Pure (no `obsidian` import): scripts/tests/secure-tags.test.ts. */
import type { SecureNoteHeader } from "./secure-note-format";

export const SECURE_MAX_BODY_TAGS = 200;
export const SECURE_MAX_TAG_LENGTH = 200;

/** Whether `c` ends a tag: white space, any punctuation except `_`, `-` and
 *  `/` (ASCII and Unicode alike, e.g. a full stop, a comma, CJK punctuation),
 *  and the ASCII symbols $ + < = > ^ | ~ and the backtick. Other symbols (emoji) stay in
 *  the tag, as in Obsidian. */
const isStop = (c: string): boolean =>
  /\s/u.test(c) || (/\p{P}/u.test(c) && c !== "_" && c !== "-" && c !== "/") || "$+<=>^`|~".includes(c);

/** What hidden text is replaced with: a character that ends a tag and isn't
 *  white space, so neither a tag inside code nor a `#` right after code or a
 *  comment ("`code`#tag") counts (blind review). Line breaks are kept. */
const HIDE = "|";

// Lines that begin or end a block (Markdown's rules, closely enough for
// finding tags): a code span never reaches past a block's end.
const BLANK = /^\s*$/;
const HEADING = /^ {0,3}#{1,6}(?:\s|$)/;
const QUOTE = /^ {0,3}>/;
/** A quote line with nothing after the `>`: a paragraph break inside the quote. */
const QUOTE_BLANK = /^ {0,3}>\s*$/;
// List items at any indent (blind review round 4: Obsidian nests lists with
// a tab, or four spaces).
const BULLET = /^[ \t]*[-*+](?:\s|$)/;
const ORDERED = /^[ \t]*\d{1,9}[.)](?:\s|$)/;
const ORDERED_ONE = /^[ \t]*1[.)](?:\s|$)/;
/** A setext underline or a thematic break: always the last line of its block. */
const RULE = /^ {0,3}(?:=+|-{2,}|_{3,}|\*{3,}|(?:[-_*] *){3,})\s*$/;
const TABLE_ROW = /^ {0,3}\|/;
/** A code fence (any indent, as inside a list item); a backtick fence's
 *  info text may not hold a backtick. */
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
const fenceOf = (line: string): { ch: string; len: number } | null => {
  const m = FENCE.exec(line);
  if (!m || (m[1][0] === "`" && m[2].includes("`"))) return null;
  return { ch: m[1][0], len: m[1].length };
};
const closesFence = (line: string, f: { ch: string; len: number }): boolean => {
  const m = /^[ \t]*(`{3,}|~{3,})\s*$/.exec(line);
  return !!m && m[1][0] === f.ch && m[1].length >= f.len;
};

/** Whether `line` starts a new block after `prev` (in the block that began
 *  with `first`). */
function startsBlock(line: string, prev: string, first: string): boolean {
  if (BLANK.test(line) || BLANK.test(prev)) return true;
  if (fenceOf(line) || fenceOf(prev)) return true;
  if (HEADING.test(prev) || RULE.test(prev) || TABLE_ROW.test(prev) || TABLE_ROW.test(line)) return true;
  if (QUOTE_BLANK.test(line) || QUOTE_BLANK.test(prev)) return true;
  if (HEADING.test(line)) return true;
  if (QUOTE.test(line)) return !QUOTE.test(prev);    // one quoted paragraph is one block
  if (BULLET.test(line)) return true;
  // Only "1." may interrupt a paragraph; any number starts the next item of a list.
  if (ORDERED.test(line)) return ORDERED_ONE.test(line) || BULLET.test(first) || ORDERED.test(first);
  return false;                                      // a continuation (also a lazy one after a quote)
}

/** Remove what can't hold a tag: fenced code blocks, inline code spans and
 *  %%comments%% (line starts stay line starts). One left-to-right pass:
 *  whichever starts first, a fence, a code span or a comment, takes the text
 *  up to its end (blind review rounds 3 and 4: a backtick or a fence line
 *  inside a comment no longer reaches past it). A fence runs to its closing
 *  fence, or to the end. A code span is a run of N backticks up to the next
 *  run of exactly N in the same block (runs are whole runs; `\`` is a plain
 *  backtick); with none, the backticks are plain text. A comment runs to the
 *  next `%%`, or to the end of the note. */
function stripNonTagText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const text2 = lines.join("\n");
  const lineStart: number[] = [];
  {
    let off = 0;
    for (const l of lines) { lineStart.push(off); off += l.length + 1; }
  }
  // Where each line's block ends (an offset into the joined text).
  const blockEnd = new Array<number>(lines.length);
  {
    let start = 0, first = lines[0] ?? "";
    for (let i = 1; i <= lines.length; i++) {
      if (i === lines.length || startsBlock(lines[i], lines[i - 1], first)) {
        const end = i >= lines.length ? text2.length : lineStart[i] - 1;
        for (let k = start; k < i; k++) blockEnd[k] = end;
        start = i; first = lines[i] ?? "";
      }
    }
  }
  const out = text2.split("");
  const hideRange = (a: number, b: number): void => { for (let k = a; k < b; k++) if (out[k] !== "\n") out[k] = HIDE; };
  const runLen = (at: number): number => { let n = 0; while (text2[at + n] === "`") n++; return n; };
  let line = 0;
  for (let i = 0; i < text2.length; ) {
    while (line < lines.length - 1 && i >= lineStart[line + 1]) line++;
    if (i === lineStart[line]) {
      const f = fenceOf(lines[line]);
      if (f) {
        let j = line + 1;
        while (j < lines.length && !closesFence(lines[j], f)) j++;
        const end = j < lines.length ? lineStart[j] + lines[j].length : text2.length;
        hideRange(i, end);
        i = end;
        continue;
      }
    }
    const c = text2[i];
    if (c === "\\" && (text2[i + 1] === "`" || text2[i + 1] === "\\")) { i += 2; continue; }   // `\`` is a plain backtick
    if (c === "%" && text2[i + 1] === "%") {
      const close = text2.indexOf("%%", i + 2);
      const end = close < 0 ? text2.length : close + 2;
      hideRange(i, end);
      i = end;
      continue;
    }
    if (c === "`") {
      const n = runLen(i);
      const limit = blockEnd[line];
      let k = i + n, found = -1;
      while (k < limit) {
        if (text2[k] === "`") { const m = runLen(k); if (m === n) { found = k; break; } k += m; } else k++;
      }
      if (found >= 0 && found + n <= limit) { hideRange(i, found + n); i = found + n; } else i += n;
      continue;
    }
    i++;
  }
  return out.join("");
}

/** The #tags in `body`, without the `#`, in the order they first appear. */
export function secureBodyTags(body: string): string[] {
  if (typeof body !== "string" || !body.includes("#")) return [];
  const text = stripNonTagText(body);
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = text.indexOf("#"); i >= 0 && out.length < SECURE_MAX_BODY_TAGS; i = text.indexOf("#", i + 1)) {
    if (i > 0 && !/\s/u.test(text[i - 1])) continue;
    let j = i + 1;
    while (j < text.length && !isStop(text[j])) j++;
    let tag = text.slice(i + 1, j).replace(/\/+$/, "");
    if (!tag || /^[0-9/]+$/.test(tag)) continue;
    if ([...tag].length > SECURE_MAX_TAG_LENGTH) continue;
    tag = tag.normalize("NFC");
    const k = tag.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(tag);
  }
  return out;
}

/** `h` with `bodyTags` worked out from `body` (absent when there are none). */
export function withBodyTags(h: SecureNoteHeader, body: string): SecureNoteHeader {
  const tags = secureBodyTags(body);
  const next: SecureNoteHeader = { ...h };
  if (tags.length) next.bodyTags = tags; else delete next.bodyTags;
  return next;
}

/** Every tag of the note, for Search and Find: its own tags, then the ones in
 *  its text not already there (matched without case). */
export function secureNoteTags(h: SecureNoteHeader | undefined | null): string[] {
  if (!h) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const list of [h.tags, h.bodyTags]) {
    if (!Array.isArray(list)) continue;
    for (const t of list) {
      if (typeof t !== "string" || !t) continue;
      const k = t.toLowerCase();
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(t);
    }
  }
  return out;
}
