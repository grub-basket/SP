/** 0.713.0: how the entries of an undo list go by a note's new id, when it came back
 *  under one because another note has its old id by now (UndoStack.cameBackAs). */
import { parseYaml, stringifyYaml } from "obsidian";
import { patchFrontmatter } from "./frontmatter-patch";
import { readId } from "./id-service";
import { splitFrontmatter } from "./stash-package";

export type Renames = ReadonlyMap<string, string>;

/** In each row, the ids under `keys` (one id, or a list of them). */
export function followRows<T extends object>(rows: readonly T[], renames: Renames, ...keys: (keyof T)[]): void {
  const now = (v: unknown): unknown => (typeof v === "string" ? renames.get(v) ?? v : Array.isArray(v) ? v.map(now) : v);
  for (const r of rows) for (const k of keys) r[k] = now(r[k]) as T[keyof T];
}

/** The ids under `keys` of `rows`, for an entry that goes by them (UndoAction.ids). */
export const idsIn = <T extends object>(rows: readonly T[], ...keys: (keyof T)[]): string[] =>
  rows.flatMap((r) => keys.flatMap((k) => r[k] as unknown as string | string[] | null)).filter((id) => typeof id === "string");
/** The same, for one that can have notes put away: it goes by their new ids too. */
export function goesBy<T extends object>(rows: readonly T[], ...keys: (keyof T)[]): { ids: () => string[]; follow: (renames: Renames) => void } {
  return { ids: () => idsIn(rows, ...keys), follow: (renames) => followRows(rows, renames, ...keys) };
}

/** In a list or a set of ids that an entry keeps. */
export function followList(ids: string[], renames: Renames): void {
  ids.forEach((id, i) => { ids[i] = renames.get(id) ?? id; });
}
export function followSet(ids: Set<string>, renames: Renames): void {
  const now = [...ids].map((id) => renames.get(id) ?? id);
  ids.clear();
  for (const id of now) ids.add(id);
}

/** In the saved text of notes: their own id, and the note they're under. */
export function followTexts(notes: readonly { content: string }[], renames: Renames): void {
  for (const n of notes) {
    const { fm } = splitFrontmatter(n.content), set: Record<string, string> = {};
    for (const k of ["id", "parent"]) { const to = renames.get(readId(fm[k]) ?? ""); if (to) set[k] = to; }
    if (!Object.keys(set).length) continue;
    const text = patchFrontmatter(n.content, set, { parse: parseYaml, stringify: stringifyYaml });
    if (text === null) throw new Error("a note's saved text keeps an old id"); // the entry is stopped (cameBackAs)
    n.content = text;
  }
}
