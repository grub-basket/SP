/** 0.653.35 (review (n) r9 M4): where a note dropped in a folder's import
 *  inbox lands. Every one got a new id and the top level, so a note dragged
 *  there by accident lost the notes filed under it, and a group of notes from
 *  another folder lost its nesting. As a dropped folder (importFolder): a note
 *  keeps its id when no note in the folder has it, and its parent when that
 *  note is in the folder or came in the same drop. Pure. */
import { ROOT_ID } from "./types";

export interface InboxNote { key: string; id: string | null; parent: string | null }

export function planInboxAdoption(
  notes: InboxNote[],
  /** id → parent of every note now in the folder (the dropped ones left out). */
  live: ReadonlyMap<string, string | null>,
  mint: () => string,
  /** Ids inside locked files (0.695.3): in use, but nothing can go under them. */
  locked: Iterable<string> = [],
): Map<string, { id: string; parent: string }> {
  const taken = new Set([...live.keys(), ...locked]);
  const idMap = new Map<string, string>(); // the id it came with → the id it gets
  const ids = new Map<string, string>();
  for (const n of notes) {
    const id = n.id && n.id !== ROOT_ID && !taken.has(n.id) ? n.id : mint();
    taken.add(id);
    ids.set(n.key, id);
    if (n.id && n.id !== ROOT_ID && !idMap.has(n.id)) idMap.set(n.id, id);
  }
  const parentOf = new Map<string, string | null>(live);
  for (const n of notes) {
    const own = n.parent && n.parent !== ROOT_ID ? n.parent : null;
    // In the same drop first: its parent may have had to take a new id.
    parentOf.set(ids.get(n.key)!, own ? idMap.get(own) ?? (live.has(own) ? own : null) : null);
  }
  const out = new Map<string, { id: string; parent: string }>();
  for (const n of notes) {
    const id = ids.get(n.key)!;
    // Damaged parents that lead round in a circle would hide the note.
    const seen = new Set([id]);
    for (let cur = parentOf.get(id); cur && cur !== ROOT_ID; cur = parentOf.get(cur)) {
      if (seen.has(cur)) { parentOf.set(id, null); break; }
      seen.add(cur);
    }
    out.set(n.key, { id, parent: parentOf.get(id) ?? ROOT_ID });
  }
  return out;
}
