/* What a due-picker result writes to one note or to several (pure). */
import { parseAuthorRef } from "./types";

type Person = { id: string; name: string };
/** What the user added to and took off the list the picker showed. */
export interface ListChange<T> { add: T[]; remove: T[] }
export interface BulkListChanges { tags?: ListChange<string>; people?: ListChange<Person> }

const tagText = (t: string): string => t.trim().replace(/^#+/, "");
const tagKey = (t: string): string => tagText(t).toLowerCase();
const personKey = (a: Person): string => a.id || a.name.toLowerCase();

function listChange<T>(shown: T[], now: T[], key: (x: T) => string): ListChange<T> | undefined {
  const was = new Set(shown.map(key)), is = new Set(now.map(key));
  const add = now.filter((x) => key(x) && !was.has(key(x))), remove = shown.filter((x) => key(x) && !is.has(key(x)));
  return add.length || remove.length ? { add, remove } : undefined;
}

/** One note's own `tags` value with the change applied; its other tags stay. */
export function changeTags(raw: unknown, ch: ListChange<string>): string[] {
  const own = (Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(/[,\s]+/) : []).map(tagText).filter(Boolean);
  const gone = new Set(ch.remove.map(tagKey));
  const out = own.filter((t) => !gone.has(tagKey(t)));
  for (const t of ch.add.map(tagText)) if (t && !out.some((x) => tagKey(x) === tagKey(t))) out.push(t);
  return out;
}

/** One note's own `assignedTo` value with the change applied; everyone else on it stays. `link` writes an added person. */
export function changePeople(raw: unknown, ch: ListChange<Person>, link: (a: Person) => string): string[] {
  const own = (Array.isArray(raw) ? raw : raw != null && raw !== "" ? [raw] : []).map(String);
  const keyOf = (r: string): string => { const p = parseAuthorRef(r); return p ? personKey(p) : r; };
  const gone = new Set(ch.remove.map(personKey));
  const out = own.filter((r) => !gone.has(keyOf(r)));
  for (const a of ch.add) if (!out.some((r) => keyOf(r) === personKey(a))) out.push(link(a));
  return out;
}

/** 0.653.20 (review (o) r6 H1): what a due-picker result writes. For one
 *  note, everything it shows. For several, the picker shows note #1's tags and
 *  assignees and hides recurrence: an untouched field then leaves each note's
 *  own value alone (before, every note got #1's tags and assignees and lost its
 *  repeat rule).
 *  0.653.40 (review (o) r13 M1): the due too (`iso` undefined = each note keeps
 *  its own). Adding a person to three tasks gave all three #1's date.
 *  0.653.42 (review (o) r14 M1): for tags and people, only what was added or
 *  removed goes to each note (`changes`). Adding a tag to three notes replaced
 *  the other two's own tags with #1's. */
export function bulkDuePick(
  n: number,
  r: { iso: string | null; dueTouched?: boolean; assignees: Person[]; repeat?: string; autoDoneAfter?: string; remindEvery?: string; repeatMode?: string; failIfOverdue?: boolean; tags?: string[]; color?: string | null },
  shownTags: string[], shownAssignees: Person[], shownColor: string | null | undefined,
): { iso: string | null | undefined; assignees: Person[] | null; recur: { repeat?: string; autoDoneAfter?: string; remindEvery?: string; repeatMode?: string; failIfOverdue?: boolean } | undefined; tags: string[] | undefined; color: string | null | undefined; changes?: BulkListChanges } {
  const recur = { repeat: r.repeat, autoDoneAfter: r.autoDoneAfter, remindEvery: r.remindEvery, repeatMode: r.repeatMode, failIfOverdue: r.failIfOverdue };
  // shownColor undefined = the picker had no colour section: colour untouched.
  if (n <= 1) return { iso: r.iso, assignees: r.assignees, recur, tags: r.tags, color: shownColor === undefined ? undefined : r.color };
  return {
    iso: r.dueTouched ? r.iso : undefined,
    assignees: null,
    recur: undefined,                       // hidden for several notes: never written
    tags: undefined,
    color: shownColor === undefined || r.color === shownColor ? undefined : r.color,
    changes: { tags: r.tags === undefined ? undefined : listChange(shownTags, r.tags, tagKey), people: listChange(shownAssignees, r.assignees, personKey) },
  };
}

/** Nothing to write: several notes, and the user changed nothing. */
export function bulkPickIsEmpty(b: ReturnType<typeof bulkDuePick>): boolean {
  return b.iso === undefined && b.assignees === null && !b.recur && b.tags === undefined && b.color === undefined && !b.changes?.tags && !b.changes?.people;
}
