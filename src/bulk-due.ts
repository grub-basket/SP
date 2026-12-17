/* What a due-picker result writes, to one note or to several (pure). */
import { parseAssignees, parseAuthorRef } from "./types";
import { setPickedDue } from "./recurrence";

type Person = { id: string; name: string };
/** What the user added to and took off the list the picker showed. */
export interface ListChange<T> { add: T[]; remove: T[] }

const tagText = (t: string): string => t.trim().replace(/^#+/, "");
const tagKey = (t: string): string => tagText(t).toLowerCase();
const personKey = (a: Person): string => a.id || a.name.toLowerCase();

/** `off`: ones only some of the notes had, taken off all of them. */
function listChange<T>(shown: T[], now: T[], key: (x: T) => string, off: T[] = []): ListChange<T> | undefined {
  const was = new Set(shown.map(key)), is = new Set(now.map(key));
  const add = now.filter((x) => key(x) && !was.has(key(x))), remove = [...shown, ...off].filter((x) => key(x) && !is.has(key(x)));
  return add.length || remove.length ? { add, remove } : undefined;
}

const splitTags = (raw: unknown): string[] =>
  (Array.isArray(raw) ? raw.map(String) : typeof raw === "string" ? raw.split(/[,\s]+/) : []).map(tagText).filter(Boolean);

/** Same tag or person, as the picker and the writers compare them. */
export const sameTag = (a: string, b: string): boolean => tagKey(a) === tagKey(b);
export const samePerson = (a: Person, b: Person): boolean => personKey(a) === personKey(b);

/** What the picker opens with: what every note has, and what only some have.
 *  0.696.0 (T3120): it opened with note #1's lists, so a tag or person #1
 *  already had couldn't be put on the others. One note: `some…` is empty. */
export interface PickerLists { tags: string[]; someTags: string[]; people: Person[]; somePeople: Person[] }
export function pickerLists(fms: ReadonlyArray<Record<string, unknown> | null | undefined>): PickerLists {
  const split = <T>(lists: T[][], key: (x: T) => string): [T[], T[]] => {
    const seen = new Map<string, { x: T; n: number }>();
    for (const l of lists) {
      const here = new Set<string>();
      for (const x of l) {
        const k = key(x);
        if (!k || here.has(k)) continue;
        here.add(k);
        const s = seen.get(k);
        if (s) s.n++; else seen.set(k, { x, n: 1 });
      }
    }
    const all = [...seen.values()];
    return [all.filter((s) => s.n === lists.length).map((s) => s.x), all.filter((s) => s.n < lists.length).map((s) => s.x)];
  };
  const [tags, someTags] = split(fms.map((m) => splitTags(m?.tags)), tagKey);
  const [people, somePeople] = split(fms.map((m) => parseAssignees(m ?? {})), personKey);
  return { tags, someTags, people, somePeople };
}

/** One note's own `tags` value with the change applied; its other tags stay. */
export function changeTags(raw: unknown, ch: ListChange<string>): string[] {
  const own = splitTags(raw);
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

/** The repeat and reminder fields of the picker. */
export interface RecurFields { repeat?: string; repeatMode?: string; autoDoneAfter?: string; remindEvery?: string; failIfOverdue?: boolean; failAfter?: string; repeatChildren?: string }

/** The fields that differ from what the picker showed when it opened. The mode
 *  goes with the rule: it means nothing without one. */
export function changedRecur(shown: RecurFields, now: RecurFields): RecurFields {
  const out: RecurFields = {};
  if (now.repeat !== shown.repeat || (now.repeat && now.repeatMode !== shown.repeatMode)) {
    out.repeatMode = now.repeat ? now.repeatMode : "";
    if (now.repeat !== shown.repeat) out.repeat = now.repeat;
  }
  if (now.autoDoneAfter !== shown.autoDoneAfter) out.autoDoneAfter = now.autoDoneAfter;
  if (now.remindEvery !== shown.remindEvery) out.remindEvery = now.remindEvery;
  if (now.failIfOverdue !== shown.failIfOverdue) out.failIfOverdue = now.failIfOverdue;
  if (now.failAfter !== shown.failAfter) out.failAfter = now.failAfter;
  if (now.repeatChildren !== shown.repeatChildren) out.repeatChildren = now.repeatChildren;
  return out;
}

/** What a due-picker result writes, to one note or several: only what the user
 *  changed. `undefined` = each note keeps its own.
 *  0.653.20 / 0.653.40 / 0.653.42 made it so for several notes (they got note
 *  #1's tags, people and date). 0.665.2: for one note too. Every field was
 *  written back as it was when the picker opened, over a roll, a completion or
 *  a tag that arrived meanwhile. */
export interface DuePickChanges { iso: string | null | undefined; recur: RecurFields; color: string | null | undefined; tags?: ListChange<string>; people?: ListChange<Person> }
/** `ownTags`, `ownPeople`: what every note had as the picker opened (pickerLists).
 *  `shownColor`: the color it showed; undefined = the notes have different ones,
 *  or it showed none. An untouched color comes back as undefined then.
 *  A person the picker suggested (the author) isn't in `ownPeople`, so it's written. */
export function duePickChanges(
  r: { iso: string | null; dueTouched?: boolean; assignees: Person[]; assigneesOff?: Person[]; tags?: string[]; tagsOff?: string[]; color?: string | null } & RecurFields,
  ownTags: string[], ownPeople: Person[], shownColor: string | null | undefined,
): DuePickChanges {
  const recur: RecurFields = {};
  for (const k of ["repeat", "repeatMode", "autoDoneAfter", "remindEvery", "failIfOverdue", "failAfter", "repeatChildren"] as const) if (r[k] !== undefined) Object.assign(recur, { [k]: r[k] });
  return {
    iso: r.dueTouched ? r.iso : undefined,
    recur,
    color: r.color === shownColor ? undefined : r.color,
    tags: r.tags === undefined ? undefined : listChange(ownTags, r.tags, tagKey, r.tagsOff),
    people: listChange(ownPeople, r.assignees, personKey, r.assigneesOff),
  };
}

/** Nothing to write: the user changed nothing. */
export function noPickChanges(c: DuePickChanges): boolean {
  return c.iso === undefined && c.color === undefined && !c.tags && !c.people && Object.keys(c.recur).length === 0;
}

/** Write the changes into one note's frontmatter (inside processFrontMatter).
 *  A due, a rule or a person makes it a task; clearing them doesn't undo that.
 *  `link` writes an added person, `me` is the assigner's link. */
export function applyDuePick(m: Record<string, unknown>, c: DuePickChanges, link: (a: Person) => string, me: string | null): void {
  if (c.iso !== undefined) { setPickedDue(m, c.iso); if (c.iso !== null) m.task = true; }
  for (const k of ["repeat", "repeatMode", "autoDoneAfter", "remindEvery", "failAfter", "repeatChildren"] as const) {
    if (c.recur[k] === undefined) continue;
    const val = c.recur[k].trim();
    if (val) { m[k] = val; m.task = true; } else delete m[k];
  }
  if (c.recur.failIfOverdue) { m.failIfOverdue = true; m.task = true; }
  else if (c.recur.failIfOverdue === false) delete m.failIfOverdue;
  if (c.people) {
    const had = new Set(parseAssignees(m).map((a) => a.id));
    const next = changePeople(m.assignedTo, c.people, link);
    if (next.length) m.assignedTo = next;
    else { delete m.assignedTo; delete m.assignedBy; }
    if (c.people.add.length) {
      m.task = true;
      if (me && c.people.add.some((a) => !had.has(a.id))) m.assignedBy = me;
    }
  }
  if (c.tags) {
    const next = changeTags(m.tags, c.tags);
    if (next.length) m.tags = next; else delete m.tags;
  }
  if (c.color) m.color = c.color;
  else if (c.color === null) delete m.color;
}
