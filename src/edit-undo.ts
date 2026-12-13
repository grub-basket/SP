/* Undo of ONE edit that leaves later edits alone (0.653.38, phase 2 review).
 * Pure; unit-tested in scripts/tests/edit-undo.test.ts. */

import { sameFmValue } from "./fm-undo";

const asList = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);

/** A list property (contributors, assignees) that an edit took from `before` to
 *  `after` and that now reads `cur`: take back only what that edit added and
 *  put back only what it removed. (p) r1 M6: the undo of Attribute to bot and
 *  of a merged author wrote the whole old list, dropping people added since. */
export function undoListEdit(cur: unknown, before: unknown, after: unknown): unknown {
  if (sameFmValue(cur, after)) return before;
  const b = asList(before), a = asList(after);
  const out = asList(cur).filter((x) => !a.includes(x) || b.includes(x));
  b.forEach((x, i) => { if (!a.includes(x) && !out.includes(x)) out.splice(Math.min(i, out.length), 0, x); });
  return out.length ? out : Array.isArray(before) ? [] : undefined;
}

/** The same for a single value: back to `before` only if it's still `after`. */
export function undoValueEdit(cur: unknown, before: unknown, after: unknown): unknown {
  return sameFmValue(cur, after) ? before : cur;
}

/** Set `key` to `v`, or remove it when `v` is undefined. */
export function putKey(fm: Record<string, unknown>, key: string, v: unknown): void {
  if (v === undefined) delete fm[key]; else fm[key] = v;
}

/** (p) r1 H1: swap one line of `text` back. `at` = where it was; a line moved by
 *  edits above it is found by its text if exactly one line has it. Null when it
 *  can't be told which line is meant (edited, gone, or several the same). */
export function swapLine(text: string, at: number, now: string, to: string): string | null {
  const lines = text.split("\n");
  const bare = (s: string): string => s.replace(/\r$/, "");
  let i = -1;
  const hits = lines.flatMap((l, n) => (bare(l) === now ? [n] : []));
  if (hits.length === 1) i = hits[0];
  else if (hits.includes(at)) i = at;
  if (i < 0) return null;
  lines[i] = to + (lines[i].endsWith("\r") ? "\r" : "");
  return lines.join("\n");
}
