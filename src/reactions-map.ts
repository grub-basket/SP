/* The `reactions` property of a note, read and written. Pure. */

export type ReactionMap = Record<string, string[]>;

/** Read a note's reactions map defensively (frontmatter is user-writable). Accepts
 *  the LIST format `["<emoji>:<authorId>", ...]` (Obsidian recognizes list
 *  properties, so no "unrecognized property type" warning) AND the legacy object
 *  format `{ "<emoji>": ["<id>"] }` for notes reacted before the switch. */
export function readReactions(fm: Record<string, unknown> | undefined | null): ReactionMap {
  const raw = fm?.reactions;
  // No prototype: a hand-edited "constructor:x" found Object's own one and threw,
  // which stopped the whole list drawing (0.653.38, review (p) r1 L6).
  const out = Object.create(null) as ReactionMap;
  const add = (emoji: string, id: string): void => {
    if (!emoji || !id) return;
    (out[emoji] ??= []);
    if (!out[emoji].includes(id)) out[emoji].push(id);
  };
  if (Array.isArray(raw)) {
    for (const entry of raw) {
      if (typeof entry !== "string") continue;
      const i = entry.indexOf(":");
      if (i <= 0) continue; // an emoji never starts with ":", and needs an id after
      add(entry.slice(0, i).trim(), entry.slice(i + 1).trim());
    }
  } else if (raw && typeof raw === "object") {
    for (const [emoji, ids] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof emoji !== "string" || !Array.isArray(ids)) continue;
      for (const id of ids) if (typeof id === "string") add(emoji.trim(), id.trim());
    }
  }
  for (const k of Object.keys(out)) if (!out[k].length) delete out[k];
  return out;
}

/** Serialize a reaction map to the LIST frontmatter format. */
export function reactionsToList(map: ReactionMap): string[] {
  const list: string[] = [];
  for (const [emoji, ids] of Object.entries(map)) for (const id of ids) list.push(`${emoji}:${id}`);
  return list;
}
