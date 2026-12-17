/* Two authors made one, in a note's properties (0.667.0: out of main.ts, and the
 * reactions and "assigned by" go along). Pure; tests: scripts/tests/author-merge.test.ts. */
import { undoListEdit, undoValueEdit, putKey } from "./edit-undo";
import { reactionsToList, readReactions } from "./reactions-map";
import { parseAuthorRef } from "./types";

type Fm = Record<string, unknown>;
const LISTS = ["contributors", "assignedTo", "reactions", "attachmentReactions"] as const;
const VALUES = ["author", "assignedBy"] as const;

const refOf = (v: unknown): string | null => parseAuthorRef(v)?.id ?? null;
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
/** "<emoji>:<id>:<path>" in its three parts. */
const attParts = (e: unknown): [string, string, string] | null => {
  const m = typeof e === "string" ? /^([^:]+):([^:]+):(.*)$/s.exec(e) : null;
  return m ? [m[1], m[2], m[3]] : null;
};

/** Is author `id` named anywhere in a note's properties? */
export function namesAuthor(fm: Fm | null | undefined, id: string): boolean {
  if (!fm) return false;
  return refOf(fm.author) === id || refOf(fm.assignedBy) === id
    || listOf(fm.contributors).some((x) => refOf(x) === id) || listOf(fm.assignedTo).some((x) => refOf(x) === id)
    || Object.values(readReactions(fm)).some((ids) => ids.includes(id))
    || listOf(fm.attachmentReactions).some((e) => attParts(e)?.[1] === id);
}

/** Put `to` in the place of author `from`, each person once per list. `link`
 *  makes the new link out of the old one (it keeps the old one's folder). */
export function mergeAuthorIn(fm: Fm, from: string, to: string, link: (old: string) => string): void {
  const swap = (v: unknown): unknown => (refOf(v) === from ? link(v as string) : v);
  for (const k of VALUES) if (fm[k] !== undefined) fm[k] = swap(fm[k]);
  const once = (v: unknown, seen: Set<string>): unknown[] => listOf(v).map(swap).filter((x) => {
    const id = refOf(x);
    if (!id) return true; // not an author link: stays
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  const author = refOf(fm.author);
  if (Array.isArray(fm.contributors) || refOf(fm.contributors) === from) fm.contributors = once(fm.contributors, new Set(author ? [author] : []));
  if (Array.isArray(fm.assignedTo)) fm.assignedTo = once(fm.assignedTo, new Set());
  else if (fm.assignedTo !== undefined) fm.assignedTo = swap(fm.assignedTo);
  const reacted = readReactions(fm);
  if (Object.values(reacted).some((ids) => ids.includes(from))) {
    for (const e of Object.keys(reacted)) reacted[e] = [...new Set(reacted[e].map((x) => (x === from ? to : x)))];
    fm.reactions = reactionsToList(reacted);
  }
  if (listOf(fm.attachmentReactions).some((e) => attParts(e)?.[1] === from)) {
    fm.attachmentReactions = [...new Set(listOf(fm.attachmentReactions).map((e) => {
      const p = attParts(e);
      return p?.[1] === from ? `${p[0]}:${to}:${p[2]}` : e;
    }))];
  }
}

/** Reactions in the old form (an object) as a list: an undo works entry by entry. */
function listReactions(fm: Fm): void {
  if (fm.reactions && typeof fm.reactions === "object" && !Array.isArray(fm.reactions)) fm.reactions = reactionsToList(readReactions(fm));
}
/** What an edit of these properties can change, copied (for its undo). */
export function creditOf(fm: Fm): Fm {
  const out: Fm = {};
  listReactions(fm);
  for (const k of [...VALUES, ...LISTS]) out[k] = Array.isArray(fm[k]) ? [...fm[k] as unknown[]] : fm[k];
  return out;
}
/** Take back what went from `before` to `after`, and nothing done since. */
export function undoCredit(fm: Fm, before: Fm, after: Fm): void {
  listReactions(fm);
  for (const k of VALUES) putKey(fm, k, undoValueEdit(fm[k], before[k], after[k]));
  for (const k of LISTS) putKey(fm, k, undoListEdit(fm[k], before[k], after[k]));
}
