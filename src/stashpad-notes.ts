/** 0.710.0: which notes belong to a Stashpad folder, in one place.
 *
 *  A Stashpad's list takes in the notes right in its folder and those in its
 *  plain subfolders (collectMarkdown). Everything that acted on "a note and what
 *  is under it" read only the files right in the folder, so a child stored in a
 *  subfolder was left behind without a word: readable after its parent was
 *  locked, without a parent after a move.
 *
 *  The rule: a note is this Stashpad's when it's right in the folder, or in a
 *  subfolder that isn't reserved (archive, trash, `_attachments`...) and isn't a
 *  Stashpad of its own (it has its own Home) or inside one. Pure, no Obsidian. */
import { inNoteTree, isInReservedSubfolder, owningFolder, ROOT_ID } from "./types";

const clean = (p: string): string => p.replace(/^\/+|\/+$/g, "");

/** The folder a file is in ("" for the top of the vault). */
export const dirOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Whether `path` is right in `folder`, not in a subfolder. */
export const rightIn = (folder: string, path: string): boolean => dirOf(path) === folder.replace(/\/+$/, "");

/** The Stashpad of its own, in a subfolder of `folder`, that the file at `path`
 *  is in (the innermost), or null. `homes`: the folders with a Home right in them. */
export function nestedStashpadOf(folder: string, path: string, homes: ReadonlySet<string>): string | null {
  const top = folder.replace(/\/+$/, "");
  for (let d = dirOf(path); d.length > top.length; d = dirOf(d)) if (homes.has(d)) return d;
  return null;
}

/** Whether the note at `path` is one of the Stashpad folder `folder`'s. */
export function belongsToStashpad(folder: string, path: string, homes: ReadonlySet<string>): boolean {
  return rightIn(folder, path) || (inNoteTree(folder, path) && nestedStashpadOf(folder, path, homes) === null);
}

/** The Stashpad folder whose list shows the notes in `dir`, or null. `homes` as
 *  above; `known`: the folders Stashpad lists (discovery). A folder with notes but
 *  no Home counts as known, so inside a Stashpad that has one it's that Stashpad's
 *  subfolder. One whose Stashpad isn't listed (a hidden `_Private`) has none. */
export function stashpadFolderOf(dir: string, homes: ReadonlySet<string>, known: ReadonlySet<string>): string | null {
  const at = clean(dir);
  if (isInReservedSubfolder(at)) return null;
  const home = owningFolder(at, homes);
  if (home !== null) return known.has(home) ? home : null;
  return owningFolder(at, known);
}

/** Notes by id, without a copy in a subfolder of one right in the folder: that
 *  one is the note. Two copies in subfolders both stay, for the caller to refuse. */
export function withoutShadowed<T extends { id: string; file: { path: string } }>(folder: string, nodes: readonly T[]): T[] {
  const own = new Set(nodes.filter((n) => rightIn(folder, n.file.path)).map((n) => n.id));
  return nodes.filter((n) => rightIn(folder, n.file.path) || !own.has(n.id));
}

/** What was read of a Stashpad folder: its own notes (every copy of an id, those
 *  right in the folder first), and the notes in Stashpads of their own inside it. */
export interface StashpadNotes<T> { own: readonly T[]; nested: readonly T[] }
interface Placed { id: string; parent: string | null; file: { path: string }; /** nestedStashpadOf */ nestedIn?: string }

/** What an action on some notes would take and what it would miss. `taken`: the
 *  folder's own notes, each once. `nested`: notes the list shows under them (or
 *  picked themselves) that a Stashpad of its own inside this folder holds; one
 *  whose parent is in that Stashpad too is that one's. `copies`: other files in
 *  subfolders with an id of `taken`. `beyond`: the folder's own notes the list
 *  shows under a nested one. */
export interface Reach<T> { taken: T[]; nested: T[]; copies: T[]; beyond: T[] }

/** Asks Reach for any number of notes of one folder, indexing it once. */
export function reachIn<T extends Placed>(folder: string, notes: StashpadNotes<T>): (rootIds: readonly string[]) => Reach<T> {
  // A note goes by its id, or by its id within the nested Stashpad it's in.
  const key = (n: T): string => n.nestedIn === undefined ? n.id : `${n.nestedIn}\n${n.id}`;
  const push = <V>(m: Map<string, V[]>, k: string, v: V): void => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
  const byKey = new Map<string, T[]>(), nestedKey = new Map<string, string>();
  for (const n of notes.own.filter((x) => rightIn(folder, x.file.path))) push(byKey, key(n), n);
  for (const n of notes.own.filter((x) => !rightIn(folder, x.file.path))) push(byKey, key(n), n);
  for (const n of notes.nested) { push(byKey, key(n), n); if (!nestedKey.has(n.id)) nestedKey.set(n.id, key(n)); }
  const keyOf = (id: string): string | undefined => byKey.has(id) ? id : nestedKey.get(id);
  const kids = new Map<string, T[]>();
  for (const n of [...notes.own, ...notes.nested]) {
    if (!n.parent || n.parent === ROOT_ID || n.id === ROOT_ID) continue;
    const beside = `${n.nestedIn}\n${n.parent}`;
    const up = n.nestedIn !== undefined && byKey.has(beside) ? beside : keyOf(n.parent);
    if (up !== undefined) push(kids, up, n);
  }
  const isNested = (k: string): boolean => byKey.get(k)![0].nestedIn !== undefined;
  const walk = (from: Iterable<string>, into: (n: T) => boolean): Set<string> => {
    const seen = new Set(from);
    for (const k of seen) for (const c of kids.get(k) ?? []) if (into(c)) seen.add(key(c)); // a Set takes in what is added while it's walked
    return seen;
  };
  return (rootIds) => {
    const roots = [...new Set(rootIds)].map(keyOf).filter((k): k is string => k !== undefined);
    const mineKeys = walk(roots.filter((k) => !isNested(k)), (c) => c.nestedIn === undefined), mine = [...mineKeys].map((k) => byKey.get(k)!);
    const all = walk([...roots, ...mine.map((l) => key(l[0]))], () => true);
    return {
      taken: mine.map((l) => l[0]),
      nested: [...all].filter(isNested).flatMap((k) => byKey.get(k)!),
      copies: mine.flatMap((l) => l.slice(1)).filter((n) => !rightIn(folder, n.file.path)),
      beyond: [...all].filter((k) => !isNested(k) && !mineKeys.has(k)).flatMap((k) => byKey.get(k)!),
    };
  };
}

export interface NoteElsewhere { title: string; path: string }

const quoted = (s: string): string => `“${s}”`;
const last = (p: string): string => clean(p).split("/").pop() || p;

/** "“A” in “Ideas”, “B” in “Ideas/Old” and 2 more". `folder` null: of several
 *  Stashpads, so with the whole path of each. */
export function whereTheyAre(folder: string | null, notes: readonly NoteElsewhere[], most = 3): string {
  const at = (path: string): string => folder === null ? dirOf(path) : dirOf(path).slice(folder.replace(/\/+$/, "").length + 1) || last(folder);
  const parts = notes.slice(0, most).map((n) => `${n.title ? quoted(n.title) : "a note"} in ${quoted(at(n.path))}`);
  if (notes.length > most) parts.push(`${notes.length - most} more`);
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** How the notes stand to the one being locked: it's one of them, they're under
 *  it, or they're second files with the id of one that would go. "picked": among
 *  several notes and those under them. "nested": under what was picked, in a
 *  Stashpad of its own inside the folder; "nestedItself": picked there. */
export type ElsewhereKind = "itself" | "under" | "copy" | "picked" | "nested" | "nestedItself";
/** Goes into a bundle; "archive" is the encrypted archive, "encrypt" a lock the
 *  list of readable text can't offer yet. */
export type BundleVerb = "lock" | "delete" | "archive" | "encrypt";
/** Takes plain subfolders' notes along; "send" is a cut for another vault. */
export type MoveVerb = "move" | "split" | "merge" | "unmerge" | "send";
const BUNDLE_BACK: Record<BundleVerb, string> = { lock: "Unlocking", delete: "Restoring", archive: "Unlocking", encrypt: "Unlocking" };
const REFUSED: Record<BundleVerb | MoveVerb, string> = {
  lock: "Nothing was locked", delete: "Nothing was deleted", archive: "Nothing was archived", encrypt: "It can't be encrypted yet",
  move: "Nothing was moved", split: "Nothing was split out", merge: "Nothing was merged", unmerge: "Nothing was unmerged",
  send: "Cut, but not for another vault",
};
export const isBundleVerb = (v: BundleVerb | MoveVerb): v is BundleVerb => v in BUNDLE_BACK;

/** The notes that would be left behind, and how to speak of them, or null. A
 *  bundle holds no folders, so for one (`bundle`) that is every note that isn't
 *  right in `folder`. A move takes those in plain subfolders along; `into`: where
 *  to (what is there already stays with the notes that arrive, but not a second
 *  file of one of them); `nestedToo`: it takes what nested Stashpads hold along. Each kind is only named once the ones before are gone. */
export function notesElsewhere<T extends Placed>(folder: string, r: Reach<T>, opts: { bundle: boolean; into?: string; nestedToo?: boolean }): { notes: T[]; kind: ElsewhereKind } | null {
  const nested = opts.nestedToo ? [] : r.nested.filter((n) => n.nestedIn !== opts.into?.replace(/\/+$/, ""));
  if (nested.length) return { notes: nested, kind: r.taken.length ? "nested" : "nestedItself" };
  const away = opts.bundle ? r.taken.filter((n) => !rightIn(folder, n.file.path)) : [];
  if (away.length) return { notes: away, kind: away[0] === r.taken[0] ? "itself" : "under" };
  // The list shows one file of an id; a second one isn't taken.
  const ids = new Set(r.taken.map((n) => n.id));
  const second = opts.nestedToo ? [...r.nested, ...r.beyond].filter((n) => ids.has(n.id) || !ids.add(n.id)) : [];
  const copies = [...r.copies, ...second];
  return copies.length ? { notes: copies, kind: "copy" } : null;
}

/** Why nothing was locked, deleted, moved... */
export function inSubfoldersMessage(folder: string, notes: readonly NoteElsewhere[], verb: BundleVerb | MoveVerb, kind: ElsewhereKind): string {
  const into = quoted(last(folder)), one = notes.length === 1, them = one ? "it" : "them", where = whereTheyAre(folder, notes);
  const stay = `${one ? "It" : "They"} would stay ${verb === "lock" || verb === "archive" || verb === "encrypt" ? "readable" : "behind"}.`;
  if (kind === "copy") {
    return `${REFUSED[verb]}: ${one ? "a second file" : `${notes.length} second files`} with the same id ${one ? "is" : "are"} in a subfolder: ${where}. ${stay} Move ${them} out of ${into}, or remove ${them}, then try again.`;
  }
  if (kind === "nested" || kind === "nestedItself") {
    const what = kind === "nestedItself" ? (one ? "this note" : `${notes.length} of these notes`) : `${one ? "a note" : `${notes.length} notes`} under ${verb === "merge" ? "this folder's notes" : "what you picked"}`;
    return `${REFUSED[verb]}: ${what} ${one ? "is" : "are"} in a subfolder that is a Stashpad of its own: ${where}. `
      + (kind === "nestedItself" ? "Open that Stashpad and do it there." : `${stay} Open that Stashpad and move ${them} into ${into} first, then try again.`);
  }
  const who = kind === "picked" ? `${one ? "one" : notes.length} of these notes (with those under them) ${one ? "is" : "are"}`
    : kind === "under" ? `${one ? "a note" : `${notes.length} notes`} under this one ${one ? "is" : "are"}`
    : one ? "this note is" : `this note and ${notes.length - 1} under it are`;
  return `${REFUSED[verb]}: ${who} in a subfolder: ${where}. ${BUNDLE_BACK[verb as BundleVerb]} would put ${them} right in ${into} instead. Move ${them} there first, then try again.`;
}

/** Said after a lock that wasn't refused over what it couldn't take. `copies`:
 *  second files with the id of a note it did take. */
export function staysReadableMessage(folder: string, under: readonly NoteElsewhere[], copies: readonly NoteElsewhere[]): string {
  const into = quoted(last(folder)), one = under.length === 1;
  return `A note in ${into} is locked, but not everything that belongs to it.`
    + (under.length ? ` ${one ? "A note" : `${under.length} notes`} under it ${one ? "stays" : "stay"} readable: ${whereTheyAre(folder, under)}. To lock ${one ? "it" : "them"} too, unlock the note in ${into}, move what is in a subfolder next to it, and lock it again.` : "")
    + secondFilesStay(folder, copies);
}
const secondFilesStay = (folder: string | null, copies: readonly NoteElsewhere[]): string => {
  const one = copies.length === 1, them = one ? "it" : "them";
  return copies.length ? ` ${one ? "A second file" : `${copies.length} second files`} with the same id ${one ? "stays" : "stay"} readable: ${whereTheyAre(folder, copies)}. Move ${them} out of ${folder === null ? "that Stashpad" : quoted(last(folder))}, or remove ${them}.` : "";
};

/** The same after several locks, or of a whole folder. `folder` null: in several.
 *  `left`: in a subfolder, or under or above one that is. */
export function stillReadableMessage(folder: string | null, left: readonly NoteElsewhere[], copies: readonly NoteElsewhere[]): string {
  const one = left.length === 1, them = one ? "it" : "them", into = folder === null ? "the Stashpad's own folder" : quoted(last(folder));
  return "Not everything is locked."
    + (left.length ? ` ${one ? "A note stays" : `${left.length} notes stay`} readable: ${whereTheyAre(folder, left)}. ${one ? "It's" : "They're"} in a subfolder, or ${one ? "belongs" : "belong"} with a note that is. To lock ${them}, move what is in a subfolder into ${into}. If the note above ${them} is locked now, unlock that one first, and lock it again after.` : "")
    + secondFilesStay(folder, copies);
}

/** Said after a copy or an export that left some out; "" when it has them all. */
export function notInCopyMessage(folder: string, nested: readonly NoteElsewhere[], copies: readonly NoteElsewhere[]): string {
  const s = (l: readonly NoteElsewhere[]): string => l.length === 1 ? "is" : "are";
  return (nested.length ? ` Not in it: ${whereTheyAre(folder, nested)}, which ${s(nested)} in a Stashpad of its own.` : "")
    + (copies.length ? ` ${copies.length === 1 ? "A second file" : `${copies.length} second files`} with the same id ${s(copies)}n't in it: ${whereTheyAre(folder, copies)}.` : "");
}

/** What Lock folder does. A bundle takes a top-level note and all under it, so
 *  one that would leave a note behind isn't locked (notesElsewhere). `away`: the
 *  notes in subfolders, which stay readable; `held`: those right in the folder
 *  that stay readable with them. `again` (0.710.3): an earlier lock is put back, so
 *  every top-level note is locked, with what can go along: `held` are then those
 *  that may stay, for LockBatch to see which did (0.711.0: it guessed here, too low
 *  when a note had a locked file already and so wasn't locked again). */
export function planFolderLock<T extends Placed>(folder: string, notes: StashpadNotes<T>, again = false): { roots: string[]; away: T[]; held: T[] } {
  const reach = reachIn(folder, notes);
  const here = (n: T): boolean => n.id !== ROOT_ID && rightIn(folder, n.file.path);
  const tops: T[] = [], stay: T[] = [], under: T[] = [], nested = new Set<T>();
  for (const n of notes.own) {
    if (!here(n)) continue;
    if (n.parent !== null && n.parent !== ROOT_ID) { under.push(n); continue; }
    const r = reach([n.id]);
    (notesElsewhere(folder, r, { bundle: true }) ? stay : tops).push(n);
    r.nested.forEach((x) => nested.add(x));
  }
  const plain = notes.own.filter((n) => n.id !== ROOT_ID && !rightIn(folder, n.file.path));
  // One under a nested Stashpad's note isn't under any top-level one here.
  const ownIds = new Set(notes.own.map((n) => n.id)), nestedIds = new Set(notes.nested.map((n) => n.id));
  const apart = under.filter((n) => !ownIds.has(n.parent!) && nestedIds.has(n.parent!)), above = new Set(apart.map((n) => n.parent));
  for (const n of notes.nested) if (above.has(n.id)) nested.add(n);
  const away = [...plain, ...nested], roots = (again ? [...tops, ...stay] : tops).map((n) => n.id);
  if (!away.length) return { roots, away, held: [] };
  return { roots, away, held: reach([...stay, ...away, ...apart].map((n) => n.id)).taken.filter(here) };
}

/** Said before Lock folder starts. `held`: how many notes right in the folder
 *  stay readable because of those in subfolders. */
export function folderLockMessage(folder: string, away: readonly NoteElsewhere[], held: number): string {
  const into = quoted(last(folder)), one = away.length === 1;
  return `${one ? "A note" : `${away.length} notes`} in subfolders of ${into} can't be locked from here and ${one ? "stays" : "stay"} readable: ${whereTheyAre(folder, away)}.`
    + (held ? ` So ${held === 1 ? "does a note" : `do ${held} notes`} in ${into} that ${held === 1 ? "has" : "have"} one under ${held === 1 ? "it" : "them"} or above ${held === 1 ? "it" : "them"}.` : "")
    + ` To lock ${one && !held ? "it" : "them"}, move the notes from the subfolders into ${into}.`;
}
