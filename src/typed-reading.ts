/* RL-8: an input that interprets what's typed says in words how it reads it, before
 * it's saved. Pure: the words only; typed-reading-line.ts shows them. Each reader
 * must be given the SAME parser that saves the value. */

export interface Reading { text: string; /** something typed isn't used */ bad?: boolean }

const NONE: Reading = { text: "" };

/** "a, b and c" */
export function inWords(items: string[], last = "and"): string {
  return items.length > 1 ? `${items.slice(0, -1).join(", ")} ${last} ${items[items.length - 1]}` : items[0] ?? "";
}

/** A list: every item as it's understood, and what's left out. `read` gives the
 *  words for one item, or null when it can't be used. */
export function readList(raw: string, read: (item: string) => string | null, o: { split?: RegExp; lead?: string; empty?: string; bad?: string } = {}): Reading {
  const items = raw.split(o.split ?? /,/).map((s) => s.trim()).filter(Boolean);
  if (items.length === 0) return o.empty ? { text: `→ ${o.empty}` } : NONE;
  const good: string[] = [], bad: string[] = [];
  for (const it of items) {
    const w = read(it);
    if (w == null) { if (!bad.includes(it)) bad.push(it); } else if (!good.includes(w)) good.push(w);
  }
  const parts: string[] = [];
  if (good.length) parts.push(`→ ${o.lead ?? ""}${inWords(good)}`);
  if (bad.length) parts.push(`${o.bad ?? (good.length ? "Left out" : "Not understood")}: ${bad.map((b) => `“${b}”`).join(", ")}`);
  return bad.length ? { text: parts.join(". "), bad: true } : { text: parts[0] };
}

export interface ReadFilters { in?: string; before?: number; after?: number; on?: { start: number; end: number } }
/** The dates and note a search is narrowed to. `date` writes a time in words.
 *  `unread`: the filters whose date wasn't understood; that text is searched for
 *  as plain words, so say so. */
export function readSearch(f: ReadFilters, unread: readonly string[], date: (ms: number) => string): Reading {
  const parts: string[] = [], bad = [...new Set(unread)];
  if (f.in) parts.push(`under “${f.in}”`);
  if (f.after != null) parts.push(`from ${date(f.after)}`);
  if (f.before != null) parts.push(`before ${date(f.before)}`);
  if (f.on) parts.push(f.on.end - f.on.start <= 120_000 ? `at ${date(f.on.start + 60_000)}` : `on ${date(f.on.start)}`);
  if (bad.length) parts.push(`no date understood after ${inWords(bad.map((b) => `“${b}:”`))}`);
  return parts.length ? { text: `→ ${parts.join(", ")}`, ...(bad.length ? { bad: true } : {}) } : NONE;
}
