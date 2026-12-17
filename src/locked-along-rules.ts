/** The pure part of locked-along.ts: which locked notes hang off which notes. */
import type { StashpadId } from "./types";

export interface LockedHere { blob: string; parentId: StashpadId | null; title: string; prevSibling: StashpadId | null; rootId?: StashpadId | null }

/** `roots` and every note under them. Safe with a parent loop. */
export function idsUnder(nodes: readonly { id: StashpadId; parent: StashpadId | null }[], roots: readonly StashpadId[]): Set<string> {
  const kids = new Map<string, string[]>();
  for (const n of nodes) {
    if (n.parent === null) continue;
    const p = String(n.parent), list = kids.get(p);
    if (list) list.push(String(n.id)); else kids.set(p, [String(n.id)]);
  }
  const out = new Set<string>();
  const todo = roots.map(String);
  while (todo.length) {
    const id = todo.pop()!;
    if (out.has(id)) continue;
    out.add(id);
    todo.push(...(kids.get(id) ?? []));
  }
  return out;
}

/** The entries that hang off one of `ids`. */
export const lockedAt = (entries: readonly LockedHere[], ids: ReadonlySet<string>): LockedHere[] =>
  entries.filter((e) => e.parentId !== null && ids.has(String(e.parentId)));

/** 0.686.1: where a note's companion files (Edit History's `.edtz`…) go when the
 *  note goes from `from` to `to`. Both namings companionFilesFor knows. */
export function companionMoves(from: string, to: string, exts: readonly string[]): { from: string; to: string }[] {
  const bare = (p: string): string => p.replace(/\.[^./]+$/, "");
  const out: { from: string; to: string }[] = [];
  for (const raw of exts) {
    const t = raw?.trim();
    if (!t) continue;
    const ext = t.startsWith(".") ? t : `.${t}`;
    out.push({ from: from + ext, to: to + ext });
    if (bare(from) !== from) out.push({ from: bare(from) + ext, to: bare(to) + ext });
  }
  return out;
}
