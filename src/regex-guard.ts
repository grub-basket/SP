/** Regex matching with a check on what comes BEFORE each match: what a leading
 *  `(?<!…)` does. iOS before 16.4 can't parse a lookbehind, and one it can't
 *  parse stops the whole plugin from loading, so none may be written in `src/`. */

/** The character just before a match ("" at the start of the text). A whole one:
 *  some letters and all emoji take up two places in a string. */
export const charBefore = (m: RegExpExecArray): string => /[\uD800-\uDBFF]?[^]$/.exec(m.input.slice(Math.max(0, m.index - 2), m.index))?.[0] ?? "";

/** Every match of `re` (a `g` regex) that `skip` doesn't turn down. A match turned
 *  down uses up nothing: the search goes on from the next character, as it does
 *  after a failed lookbehind. */
export function matchesUnless(text: string, re: RegExp, skip: (m: RegExpExecArray) => boolean): RegExpExecArray[] {
  const out: RegExpExecArray[] = [];
  const search = new RegExp(re.source, re.flags); // its own lastIndex
  // A `u` regex started halfway into a character goes back to its start.
  const next = (at: number): number => at + (search.unicode && (text.codePointAt(at) ?? 0) > 0xffff ? 2 : 1);
  for (let m = search.exec(text); m; m = search.exec(text)) {
    if (skip(m)) { search.lastIndex = next(m.index); continue; }
    out.push(m);
    if (!m[0]) search.lastIndex = next(m.index); // an empty match would be found forever
  }
  return out;
}

/** `text` with every match `matchesUnless` finds replaced by what `by` returns. */
export function replaceUnless(text: string, re: RegExp, skip: (m: RegExpExecArray) => boolean, by: (m: RegExpExecArray) => string): string {
  let out = "", from = 0;
  for (const m of matchesUnless(text, re, skip)) {
    out += text.slice(from, m.index) + by(m);
    from = m.index + m[0].length;
  }
  return out + text.slice(from);
}
