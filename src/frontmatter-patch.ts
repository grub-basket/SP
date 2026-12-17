/** 0.637.3: change a few top-level keys of a note's frontmatter and keep every
 *  other line exactly as the person wrote it: comments, key order, quoting and
 *  blank lines.
 *
 *  Why: Lock (bundling notes into a `.stash` / `.stashenc`) and unlock / restore
 *  (writing them back) used to parse the whole frontmatter block and write it
 *  back with `stringifyYaml`. YAML comments don't survive that, so a lock and
 *  unlock trip lost every `# …` line in a note's properties for good. Both sides
 *  only ever need to change a handful of keys (`attachments` on the way in;
 *  `id`, `parent`, `import_date`, `attachments` on the way out), so they now
 *  splice just those keys into the text.
 *
 *  Safety: the result is parsed again the same way `splitFrontmatter` reads a
 *  note, and it must come out as exactly the old properties with the new values
 *  (and the expected body). If anything about the block is unusual (a quoted
 *  key, a key written twice, a comment inside a list being replaced, a value
 *  that doesn't round-trip, a parse error), this returns null and the caller
 *  falls back to the old full rewrite, which loses comments but keeps every
 *  value. So the worst case is today's behaviour, never a wrong value.
 *
 *  Pure (YAML functions are passed in), so it unit-tests without Obsidian. */

export interface YamlFns {
  parse: (text: string) => unknown;
  stringify: (value: unknown) => string;
}

/** Lock's side (`rewriteFrontmatterAttachmentList` in stash-package.ts, for a
 *  note that has an `attachments` list: the notes the old code rewrote): the
 *  text the note goes into a bundle with. `fullRewrite` (the old whole-block
 *  rewrite) is ALWAYS run first and its result is the fallback: it throws
 *  exactly where Lock used to throw (frontmatter `stringifyYaml` can't write),
 *  so Lock still fails before anything is trashed, and never makes a bundle that
 *  unlock (whose fallback is that same rewrite) can't write back. Pure so the
 *  order is unit-tested (blind review round 2). */
export function lockedNoteText(
  md: string, oldList: readonly unknown[], newList: readonly unknown[],
  yaml: YamlFns, fullRewrite: () => string,
): string {
  const full = fullRewrite();
  if (newList.length === oldList.length && newList.every((v, i) => v === oldList[i])) return md;
  return patchFrontmatter(md, { attachments: newList }, yaml) ?? full;
}

/** The import's side (`importFromFileMap`): a TRUSTED import (unlock, restore,
 *  same-vault paste) keeps the stored text and changes only `set`; an
 *  UNTRUSTED one (`stripReserved`: a dropped `.stash`, a cross-vault paste)
 *  always does the full rewrite, which is where reserved keys are dropped. Never
 *  route an untrusted import through patchFrontmatter: it keeps the bundle's
 *  text, so a reserved key the filter didn't see would survive. */
export function importedNoteText(
  raw: string, set: Record<string, unknown>, body: string, untrusted: boolean,
  yaml: YamlFns, fullRewrite: () => string,
): string {
  if (untrusted) return fullRewrite();
  return patchFrontmatter(raw, set, yaml, body) ?? fullRewrite();
}

/** 0.640.0: where a note's frontmatter block and body are, as text. The ONE
 *  split behind both `splitFrontmatter` (stash-package.ts) and `split` below,
 *  so they can't drift apart. The block runs from the opening `---` to the
 *  first `\n---`; `yamlRaw` is that text and `after` what follows the closing
 *  fence, byte for byte. `yamlText` is what to parse: one leading line break
 *  and one trailing `\r` trimmed. With Windows line endings (CRLF) the block's
 *  last line ends in a bare `\r` (the `\n` belongs to the fence), and
 *  Obsidian's YAML reader kept it in that value: a last key `parent` detached
 *  the note from its parent after a lock and unlock, `id` orphaned its
 *  children. `body` is `after` minus one leading line break (`\r\n` too; a
 *  CRLF body used to start with a stray blank line). Null when there's no
 *  closed block. Pure. */
export function frontmatterParts(content: string): { yamlRaw: string; yamlText: string; after: string; body: string } | null {
  if (typeof content !== "string") return null;
  // Blind review round 3: the opening fence is a line of its own ("---"),
  // as Obsidian reads it. A note whose first line merely starts with three
  // dashes ("--- Agenda ---", "----", "---|---") has no frontmatter (the LF
  // patterns this replaced required that too). Trailing spaces after the
  // dashes are still accepted, as the old "starts with ---" check did;
  // Obsidian itself wants a bare "---" (round 4), so such a note has no id
  // there and never reaches the flows that care.
  const open = /^---[ \t]*\r?\n/.exec(content);
  if (!open) return null;
  const end = closingFence(content, open[0].length - 1);
  if (end < 0) return null;
  const yamlRaw = content.slice(3, end);
  const after = content.slice(end + 4);
  return { yamlRaw, yamlText: yamlRaw.replace(/^\r?\n/, "").replace(/\r$/, ""), after, body: after.replace(/^\r?\n/, "") };
}

/** Where the block's closing `---` starts (its line break), or -1. 0.677.1: a
 *  line of its own, like the opening one and as Obsidian reads it: a property's
 *  text line that starts with dashes ("---- old ----") closed the block there,
 *  and the properties after it were taken for the note's text. */
function closingFence(text: string, from: number): number {
  const at = text.slice(from).search(/\n---[ \t]*(?:\r?\n|$)/);
  return at < 0 ? -1 : from + at;
}

/** 0.658.1: where a writer that replaces a note's BODY must cut, so the
 *  frontmatter block is carried over untouched. `fm` runs from the start of
 *  the file to the end of the closing `---` (its line ending stays at the
 *  start of `body`, so `fm + body` is the file again); `{ fm: "" }` means the
 *  note has no frontmatter; null means a block was opened and never closed,
 *  and nothing should be written (cutting anywhere would drop the id).
 *
 *  A byte-order mark and blank lines / spaces before the opening fence count
 *  as part of the block. The readers that take a note's body for display or
 *  merging (`stripFrontmatter`) already skip those, so a writer that wanted
 *  the file to start with exactly "---" took such a block for body text and
 *  wrote the note back without it: id and parent gone (TODO L33, merge).
 *  The opening fence must be a line of its own, as in frontmatterParts. */
export function frontmatterSplitForWrite(md: string): { fm: string; body: string } | null {
  const open = /^\uFEFF?\s*?---[ \t]*\r?\n/.exec(md);
  if (!open) return { fm: "", body: md };
  const close = closingFence(md, open[0].length - 1);
  // Unclosed: "don't write" only for a block that opens on the first line,
  // as before. After blank lines, a lone `---` is a divider in a note with
  // no frontmatter (0.658.2, review of 0.658.1: such a note refused to save).
  if (close < 0) return /^\uFEFF?---/.test(md) ? null : { fm: "", body: md };
  return { fm: md.slice(0, close + 4), body: md.slice(close + 4) };
}

/** `splitFrontmatter`'s reading (frontmatterParts), plus the raw text the
 *  patch works on. Null when there is no closed block or the YAML doesn't
 *  parse to a plain object. */
function split(content: string, parse: YamlFns["parse"]): { fm: Record<string, unknown>; body: string; yamlRaw: string; after: string } | null {
  const parts = frontmatterParts(content);
  if (!parts) return null;
  let fm: unknown;
  try { fm = parse(parts.yamlText); } catch { return null; }
  if (fm === null || fm === undefined) fm = {};
  if (typeof fm !== "object" || Array.isArray(fm)) return null;
  return { fm: fm as Record<string, unknown>, body: parts.body, yamlRaw: parts.yamlRaw, after: parts.after };
}

/** A stable text form for comparing parsed values (object keys sorted). */
function canon(v: unknown): string {
  const norm = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(norm);
    if (x instanceof Date) return { __date: x.getTime() };
    if (x && typeof x === "object") {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(x as object).sort()) out[k] = norm((x as Record<string, unknown>)[k]);
      return out;
    }
    if (typeof x === "number" && Number.isNaN(x)) return { __nan: true };
    return x;
  };
  return JSON.stringify(norm(v));
}

const PLAIN_KEY = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** A line that still belongs to the value of the key above it: blank, indented,
 *  or a block-sequence item written at column 0 (`- item`). A comment or a new
 *  key at column 0 ends the value. */
function continues(line: string): boolean {
  return line.trim() === "" || /^[ \t]/.test(line) || /^-(?:[ \t\r]|$)/.test(line);
}

/**
 * `content` with each key in `set` changed (a value of `undefined` removes the
 * key), everything else kept as written. A key not in the block is added at its
 * end. With `body` given, the note's body is replaced too (the text after the
 * closing fence keeps its own first-line ending). Returns null when the edit
 * can't be made safely; see the file comment. Never throws: callers run it in
 * the middle of a lock or an import, where a throw would stop the whole run
 * (a YAML alias that refers to itself, for one, would recurse in `canon`).
 */
export function patchFrontmatter(
  content: string,
  set: Record<string, unknown>,
  yaml: YamlFns,
  body?: string,
): string | null {
  try { return patch(content, set, yaml, body); } catch { return null; }
}

function patch(content: string, set: Record<string, unknown>, yaml: YamlFns, body?: string): string | null {
  const orig = split(content, yaml.parse);
  if (!orig) return null;
  // lines[0] is the rest of the opening fence line: never touched.
  const lines = orig.yamlRaw.split("\n");
  const cr = lines.some((l) => l.endsWith("\r")) ? "\r" : "";
  for (const [key, value] of Object.entries(set)) {
    if (!PLAIN_KEY.test(key)) return null;
    // A key whose value isn't changing is left exactly as written, comments on
    // or under its line included (blind review: `id: abc # keep me` lost its
    // comment on every unlock, since an unlock with no id clash sets the same id).
    const has = Object.prototype.hasOwnProperty.call(orig.fm, key);
    if (value === undefined ? !has : has && canon(orig.fm[key]) === canon(value)) continue;
    const re = new RegExp(`^${key}[ \\t]*:(?=[ \\t\\r]|$)`);
    const at: number[] = [];
    for (let i = 1; i < lines.length; i++) if (re.test(lines[i])) at.push(i);
    if (at.length > 1) return null;
    let repl: string[] = [];
    if (value !== undefined) {
      let text: string;
      try { text = yaml.stringify({ [key]: value }); } catch { return null; }
      repl = text.replace(/\s+$/, "").split("\n").map((l) => l + cr);
    }
    if (at.length === 1) {
      const start = at[0];
      let stop = start + 1;
      while (stop < lines.length && continues(lines[stop])) stop++;
      while (stop - 1 > start && lines[stop - 1].trim() === "") stop--; // trailing blanks stay
      lines.splice(start, stop - start, ...repl);
    } else {
      // Not found as a plain key at column 0. If the parsed block has it anyway
      // (quoted, or written some other way), don't add a second copy.
      if (Object.prototype.hasOwnProperty.call(orig.fm, key)) return null;
      lines.push(...repl);
    }
  }
  const newBody = body ?? orig.body;
  // 0.640.0: the closing fence keeps its own line ending (`\r\n` too).
  const lead = /^\r?\n/.exec(orig.after)?.[0] ?? "";
  const out = `---${lines.join("\n")}\n---${lead}${newBody}`;

  // Read it back the way a note is read, and require exactly what we meant.
  const check = split(out, yaml.parse);
  if (!check || check.body !== newBody) return null;
  const want: Record<string, unknown> = { ...orig.fm };
  for (const [k, v] of Object.entries(set)) {
    if (v === undefined) delete want[k];
    else want[k] = v;
  }
  if (canon(check.fm) !== canon(want)) return null;
  return out;
}
