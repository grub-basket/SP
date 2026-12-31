// 0.708.0 (RL-17): "Open the old copy as a new folder…". Replace key keeps the
// folder's files from before it in `_old-key/<old key id>/`, with the old key
// file. This makes a separate secure folder from them. Pure: no `obsidian`
// import (the windows and the vault side are in secure-old-copy-open.ts), so
// which version is taken, what can't be, and what's said is unit-tested.
//
// The new folder gets a key id of its OWN over the old key's bytes. The old id
// is retired on every device that saw the replacement (nothing sealed with it
// opens there again, on purpose), so a plain copy of the files wouldn't open.
// With the same bytes the old key file's locks keep working, so the old
// password and the old recovery key both open the new folder. Each file names
// its key id inside its authenticated part, so each is opened and sealed again
// in memory; nothing readable is written.
//
// Note and file ids stay as they are: each secure folder has its own list, and
// a secure folder duplicated in Finder keeps its ids too.
import { replacedIds, type StashKey } from "./folder-keystore";
import { isKeptConflictPath, resealFrom, type RekeyItem, type RekeyKind } from "./secure-rekey";
import { SECURE_TRASH_DIR, decodeSecureHeader, secureKeyFor, secureNoteIdFromPath, type SecureKey } from "./secure-note-format";
import { ROOT_ID } from "./types";

// ---- names -------------------------------------------------------------------

/** The hidden folder a copy is built in, next to where it will be. Never shown
 *  by Obsidian and never read as a secure folder (isOldCopyStaging), so a copy
 *  cut short by the app closing can't look finished. */
const STAGING_PREFIX = ".stashpad-old-copy-";
export const oldCopyStagingName = (keyId: string): string => `${STAGING_PREFIX}${keyId}`;
export const isOldCopyStaging = (path: string): boolean => (path.split("/").pop() ?? "").startsWith(STAGING_PREFIX);

/** `<name> (old copy)`, then `(old copy 2)`, …: the first that `taken` (names
 *  in lower case) doesn't have. */
export function oldCopyFolderName(name: string, taken: ReadonlySet<string>): string {
  for (let n = 1; ; n++) {
    const s = `${name} (old copy${n === 1 ? "" : ` ${n}`})`;
    if (!taken.has(s.toLowerCase())) return s;
  }
}

// ---- the key -----------------------------------------------------------------

/** The new folder's key file, from the old one: the same locks, a new id, and
 *  nothing about which keys came before or after. `only`: the old file doesn't
 *  match its signature, so just the lock that was opened is kept. */
export function copiedKeyFile(old: StashKey, opts: { keyId: string; folder: string; now: string; only: string | null }): StashKey {
  const live = old.slots.filter((s) => !s.label?.startsWith("[deprecated]"));
  const opened = live.find((s) => s.id === opts.only);
  const slots = opts.only === null ? live : opened ? [{ ...opened }] : [];
  if (!slots.length) throw new Error("the old key file has no usable lock");
  if (opts.only !== null) { delete slots[0].recovery; delete slots[0].recoveryKey; }
  return { v: 1, keyId: opts.keyId, folderPath: opts.folder, slots, createdAt: opts.now };
}

/** When the key `keyId` was replaced: the date of the key that says so. */
export function replacedOn(keyId: string, keys: readonly StashKey[]): string | null {
  return keys.find((k) => replacedIds(k).slice(-1)[0] === keyId)?.createdAt ?? null;
}

// ---- which file becomes which -------------------------------------------------

/** One note or file of the new folder, and the kept versions it can come from,
 *  best first. */
export interface OldCopyTarget { rel: string; kind: RekeyKind; from: RekeyItem[] }

/** The old copy's files as the new folder's. Replace key numbers a second old
 *  version of the same file (`name~2.ext`) and marks one that was damaged or
 *  replaced ("(conflicted copy)"). The plain name is the file as it was when
 *  its key was replaced, so it goes first; the others stand in when it won't open. */
export function oldCopyTargets(items: readonly RekeyItem[]): OldCopyTarget[] {
  const by = new Map<string, OldCopyTarget & { ranks: number[] }>();
  for (const item of items) {
    const m = /^(.*?)(~\d+)?(\.[^./]*)$/.exec(item.rel);
    if (!m) continue;
    const kept = isKeptConflictPath(item.rel);
    const stem = kept ? m[1].replace(/(\.damaged| \(conflicted copy(, damaged)?\))$/, "") : m[1];
    const rel = stem + m[3];
    const rank = (kept ? 1000 : 0) + (m[2] ? Number(m[2].slice(1)) : 1);
    const t = by.get(rel) ?? { rel, kind: item.kind, from: [], ranks: [] };
    const at = t.ranks.findIndex((r) => r > rank);
    t.from.splice(at < 0 ? t.from.length : at, 0, item);
    t.ranks.splice(at < 0 ? t.ranks.length : at, 0, rank);
    by.set(rel, t);
  }
  // Deleted ones last: a note kept in both places is one that's there.
  const trash = (t: OldCopyTarget): number => (t.rel.startsWith(`${SECURE_TRASH_DIR}/`) ? 1 : 0);
  return [...by.values()].map(({ rel, kind, from }) => ({ rel, kind, from })).sort((a, b) => trash(a) - trash(b));
}

export interface OldCopyCounts { notes: number; files: number; trashed: number }
export function countTargets(targets: readonly OldCopyTarget[]): OldCopyCounts {
  const c: OldCopyCounts = { notes: 0, files: 0, trashed: 0 };
  for (const t of targets) c[t.rel.startsWith(`${SECURE_TRASH_DIR}/`) ? "trashed" : t.kind === "note" ? "notes" : "files"]++;
  return c;
}

const nameOf = (rel: string): string => rel.slice(rel.lastIndexOf("/") + 1);

/** The folder's own files that this old copy doesn't have. */
export interface LeftInFolder {
  /** One is sealed with the old key and opens: Replace key isn't finished. */
  pending: boolean;
  /** Sealed with the old key, or one before it, but damaged. */
  damaged: RekeyItem[];
  /** 0.708.1: too damaged to say which key they had, or they can't be read. */
  unreadable: RekeyItem[];
  /** 0.708.1: still on a key from before the old one, as far as can be told. */
  onOlder: RekeyItem[];
}
/** `old.previous`: the keys before it, as far as the old key opens them;
 *  `olderKeyIds`: all their ids. Reads each file whole: Obsidian can't read
 *  just the start of one. Stopped: what was found so far. */
export async function leftOnOldKey(
  items: readonly RekeyItem[], inCopy: ReadonlySet<string>, old: SecureKey, read: (path: string) => Promise<Uint8Array | null>,
  opts: { olderKeyIds?: readonly string[]; shouldStop?: () => boolean; onProgress?: (seen: number, total: number) => void } = {},
): Promise<LeftInFolder> {
  const left: LeftInFolder = { pending: false, damaged: [], unreadable: [], onOlder: [] };
  // By name: it may have moved to Deleted notes since, and be in the copy.
  const names = new Set([...inCopy].map(nameOf));
  const list = (to: RekeyItem[], i: RekeyItem): void => { if (!names.has(nameOf(i.rel))) to.push(i); };
  // Any key but the old one: a file that names the old key is then re-sealed.
  const key: SecureKey = { keyId: `${old.keyId}-check`, dek: old.dek, previous: [old, ...(old.previous ?? [])] };
  const look = items.filter((i) => !inCopy.has(i.rel));
  for (const [n, item] of look.entries()) {
    if (opts.shouldStop?.()) break;
    opts.onProgress?.(n + 1, look.length);
    let bytes: Uint8Array | null = null;
    try { bytes = await read(item.path); } catch { /* 0.708.2: one file that can't be read doesn't end it */ }
    if (!bytes) { list(left.unreadable, item); continue; }
    const r = await resealFrom(item, bytes, key);
    if (r.kind === "current") continue;
    if (r.kind === "ok" && r.keyId === old.keyId) return { ...left, pending: true };
    if (r.keyId === undefined) list(left.unreadable, item);
    else if (r.kind === "damaged" && secureKeyFor(key, r.keyId)) list(left.damaged, item);
    else if (r.kind === "ok" || opts.olderKeyIds?.includes(r.keyId)) list(left.onOlder, item);
  }
  return left;
}

// ---- a copy that holds only part of the folder (0.708.1) ------------------------

/** When a key is replaced again before the first Replace key was finished, the
 *  files that one hadn't reached go to the copy of the key they still had, and
 *  the copy in between never held them. A file that comes back later on an old
 *  key (a device that was offline) ends up there too, though, and nothing on
 *  disk tells the two apart: so this says where files are, never why. Told
 *  from names alone, so it works with the folder locked and for a replacement
 *  done on another device. */
export interface Elsewhere {
  /** In the folder now and not in this copy, but known from an older key. */
  part: { notes: number; files: number };
  /** Only in an older copy, and not in the folder either. */
  gone: { notes: number; files: number };
  /** The older copies (by key id) that hold the files in `part`, each file
   *  counted for the newest that has it. Newest first. */
  in: { keyId: string; count: number }[];
  /** How many of `part` are in no older copy, only in the folder itself. */
  inFolder: number;
  names: ReadonlySet<string>;
}
/** `older`: oldest first, as a key file lists them. */
export function onOlderKeys(
  targets: readonly OldCopyTarget[], older: readonly { keyId: string; items: readonly RekeyItem[] }[], now: readonly RekeyItem[], onOlder: readonly RekeyItem[],
): Elsewhere {
  const here = new Set(targets.map((t) => nameOf(t.rel))), there = new Set(now.map((i) => nameOf(i.rel)));
  const names = new Set<string>(), part = { notes: 0, files: 0 }, gone = { notes: 0, files: 0 };
  /** How many of `list` are in the folder and weren't seen before. */
  const add = (list: readonly { rel: string; kind: RekeyKind }[]): number => {
    let n = 0;
    for (const { rel, kind } of list) {
      const name = nameOf(rel);
      if (here.has(name) || names.has(name)) continue;
      names.add(name);
      (there.has(name) ? part : gone)[kind === "note" ? "notes" : "files"]++;
      if (there.has(name)) n++;
    }
    return n;
  };
  const found = [...older].reverse().map((o) => ({ keyId: o.keyId, count: add(oldCopyTargets(o.items)) })).filter((o) => o.count);
  return { in: found, inFolder: add(onOlder), part, gone, names };
}
export const isPart = (e: Elsewhere): boolean => e.part.notes + e.part.files > 0;

// ---- the copy -----------------------------------------------------------------

export interface OldCopyReport extends OldCopyCounts {
  seen: number;
  total: number;
  /** New files written, by path inside the folder. */
  written: string[];
  /** Nothing kept of these opens. */
  unreadable: OldCopyTarget[];
  /** Attached files a copied note names that aren't in the copy (gone, or in
   *  `unreadable` too). */
  missingFiles: { id: string; note: string; file: string }[];
  /** Notes whose note above isn't in the copy: they show at the top. */
  looseNotes: number;
  /** Other kept versions that were left in the old copy. */
  otherVersions: number;
  stopped: boolean;
}

/** Seal each target again for `key` (which holds the old key in its ring) and
 *  hand it to `write`, one at a time. A file that can't be read or opened is
 *  noted and the rest goes on; a failed write (a full disk) throws, and the
 *  caller throws the whole copy away. */
export async function copyOldFiles(
  targets: readonly OldCopyTarget[], key: SecureKey,
  deps: { read: (path: string) => Promise<Uint8Array | null>; write(rel: string, bytes: Uint8Array): Promise<void> },
  opts: { shouldStop?: () => boolean; onProgress?: (r: OldCopyReport) => void } = {},
): Promise<OldCopyReport> {
  const r: OldCopyReport = {
    seen: 0, total: targets.length, notes: 0, files: 0, trashed: 0, written: [],
    unreadable: [], missingFiles: [], looseNotes: 0, otherVersions: 0, stopped: false,
  };
  const done = new Set<string>();                        // file names written, in whichever place
  const heads: { id: string; parent: string; title: string; files: { id: string; name: string }[] }[] = [];
  const current: SecureKey = { keyId: key.keyId, dek: key.dek };
  for (const t of targets) {
    if (opts.shouldStop?.()) { r.stopped = true; return r; }
    const trashed = t.rel.startsWith(`${SECURE_TRASH_DIR}/`);
    if (done.has(nameOf(t.rel))) r.otherVersions += t.from.length;
    else {
      let sealed: Uint8Array | null = null;
      for (const from of t.from) {
        // The name the file will have, so one that belongs elsewhere is refused.
        sealed = await resealed({ path: t.rel, rel: t.rel, kind: t.kind }, from.path, key, deps.read);
        if (sealed) break;
      }
      if (!sealed) r.unreadable.push(t);
      else {
        await deps.write(t.rel, sealed);
        r.written.push(t.rel);
        done.add(nameOf(t.rel));
        r.otherVersions += t.from.length - 1;
        r[trashed ? "trashed" : t.kind === "note" ? "notes" : "files"]++;
        if (t.kind === "note" && !trashed && secureNoteIdFromPath(t.rel) !== null) {
          const h = await decodeSecureHeader(sealed, current);
          if (h.ok) {
            const { id, parent, title, files, attachments } = h.value.header;
            heads.push({ id, parent, title, files: files?.map((f) => ({ id: f.id, name: f.name })) ?? (attachments ?? []).map((a) => ({ id: a, name: "" })) });
          }
        }
      }
    }
    r.seen++;
    opts.onProgress?.(r);
  }
  // A note that only its deleted copy could stand for was found after all.
  r.unreadable = r.unreadable.filter((t) => !done.has(nameOf(t.rel)));
  const ids = new Set(heads.map((h) => h.id));
  for (const h of heads) {
    if (h.parent && h.parent !== ROOT_ID && !ids.has(h.parent)) r.looseNotes++;
    for (const f of h.files) if (!done.has(`${f.id}.stashatt`)) r.missingFiles.push({ id: f.id, note: h.title, file: f.name });
  }
  return r;
}

async function resealed(item: RekeyItem, path: string, key: SecureKey, read: (path: string) => Promise<Uint8Array | null>): Promise<Uint8Array | null> {
  try {
    const bytes = await read(path);
    const s = bytes && await resealFrom(item, bytes, key);
    return s && s.kind === "ok" ? s.b1 : null;
  } catch { return null; }                                // can't be read: the next version, or named in the report
}

// ---- words ----------------------------------------------------------------------

const many = (n: number, one: string, more: string): string => (n === 1 ? `1 ${one}` : `${n} ${more}`);

export function oldCopyCountWords(c: OldCopyCounts): string {
  const parts = [many(c.notes, "note", "notes")];
  if (c.files) parts.push(many(c.files, "attached file", "attached files"));
  if (c.trashed) parts.push(`${c.trashed} in Deleted notes`);
  return parts.length === 3 ? `${parts[0]}, ${parts[1]} and ${parts[2]}` : parts.join(" and ");
}

export const partWords = (c: { notes: number; files: number }): string =>
  [c.notes ? many(c.notes, "note", "notes") : "", c.files ? many(c.files, "attached file", "attached files") : ""].filter(Boolean).join(" and ");

export const NO_KEY_WORDS = "One of the old copies has no key file that can be read (it may still be syncing), so no password opens that one.";

/** What the folder has (or had) that this copy doesn't, and where it is. Only
 *  what the files show, no reason why. `copies`: for each of `e.in`, when its
 *  key was replaced (null: not known) and whether it has a key file. Empty = none. */
export function elsewhereWords(e: Elsewhere, copies: readonly { when: string | null; hasKey: boolean }[]): string[] {
  const out: string[] = [];
  if (isPart(e)) {
    const all = e.part.notes + e.part.files, one = all === 1;
    const of = (n: number): string => (n < all ? `${n} of them` : one ? "it" : "them");
    const where = e.in.map(({ count }, i) => {
      const { when, hasKey } = copies[i];
      return `An older copy${when ? ` (${when})` : ""} has ${of(count)}${hasKey ? `, and opens with the password or recovery key from before its key was replaced.` : ", but it has no key file that can be read (it may still be syncing), so no password opens it."}`;
    });
    if (e.inFolder) where.push(`${e.inFolder < all ? `${e.inFolder} of them ${e.inFolder === 1 ? "is" : "are"}` : one ? "It's" : "They're"} still encrypted with an older key in the folder itself.`);
    out.push([`${partWords(e.part)} that ${one ? "is" : "are"} in the folder now ${one ? "isn't" : "aren't"} in this copy.`, ...where].join(" "));
  }
  const gone = e.gone.notes + e.gone.files;
  if (gone) out.push(`${partWords(e.gone)} ${gone === 1 ? "is" : "are"} only in an older copy: not in this one, and not in the folder now.`);
  return out;
}

/** Why a missing file could go unnoticed, or null when that was checked. */
export type Unchecked = "locked" | "opening" | "no date" | null;
/** Only an open folder has its whole list of notes: while it's still opening,
 *  the list is empty or partly read. */
export const whyUnchecked = (when: string | null, session: { isOpen: boolean } | null): Unchecked =>
  !when ? "no date" : !session ? "locked" : session.isOpen ? null : "opening";
const becauseWords = (u: Unchecked, name: string): string => (u === "locked" ? `“${name}” is locked` : u === "opening" ? `“${name}” is still opening` : "no key file says when the key was replaced");
export const uncheckedWords = (u: Unchecked, name: string): string =>
  u ? `Stashpad couldn't check whether any notes are missing from it, because ${becauseWords(u, name)}.` : "";

/** The question before anything is made. */
export function oldCopyConfirmWords(
  name: string, target: string, c: OldCopyCounts, when: string | null, more: { elsewhere: readonly string[]; unchecked: Unchecked },
): string {
  return [
    `The old copy has ${oldCopyCountWords(c)}, as they were when the key was replaced${when ? ` (${when})` : ""}. Anything you added or changed after that isn't in it.`,
    ...more.elsewhere,
    ...(more.unchecked ? [`Stashpad can't check whether any notes are missing from this copy, because ${becauseWords(more.unchecked, name)}.${more.unchecked === "locked" ? " To have that checked, cancel, unlock the folder and start again." : more.unchecked === "opening" ? " To have that checked, cancel, wait until the folder is open and start again." : ""}`] : []),
    `Stashpad makes a separate secure folder from it, “${target}”, next to this one. It opens with the password or recovery key this folder had then.`,
    `“${name}” and its old copy stay as they are. If this folder is still syncing to this device, let that finish first.`,
  ].join("\n");
}

/** Titles of the open folder's notes that date from before the key was replaced
 *  and aren't in the old copy: their old file went missing (or they were
 *  brought in later, from elsewhere: the words say so). Not the ones an older
 *  copy has (`elsewhere`): those are told of on their own. */
export function absentFromCopy(
  now: readonly { id: string; title: string; created: string }[], targets: readonly OldCopyTarget[], when: string | null, elsewhere: ReadonlySet<string>,
): string[] {
  const at = Date.parse(when ?? "");
  if (Number.isNaN(at)) return [];
  const there = new Set([...targets.map((t) => t.rel), ...elsewhere].map((rel) => secureNoteIdFromPath(rel)));
  return now.filter((h) => Date.parse(h.created) < at && !there.has(h.id)).map((h) => h.title || "Untitled");
}

/** What's missing from a finished copy: lines for a window on screen only (they
 *  hold note titles and file names). Empty = everything came across.
 *  `titleOf`: what the open folder calls a note now, if it knows. */
export function oldCopyMissingLines(
  r: OldCopyReport, left: Pick<LeftInFolder, "damaged" | "unreadable">, absent: readonly string[], elsewhere: ReadonlySet<string>, titleOf: (id: string) => string | null,
): string[] {
  const out: string[] = [];
  const label = (rel: string, kind: RekeyKind): string => {
    const id = kind === "note" ? secureNoteIdFromPath(rel) : null;
    const title = id && titleOf(id);
    const where = rel.startsWith(`${SECURE_TRASH_DIR}/`) ? "deleted note" : "note";
    return title ? `the ${where} “${title}” (${nameOf(rel)})` : kind === "file" ? `an attached file (${nameOf(rel)})` : `a ${where} (${nameOf(rel)})`;
  };
  const named = new Set(r.missingFiles.map((m) => `${m.id}.stashatt`));
  for (const t of r.unreadable) if (!named.has(nameOf(t.rel))) out.push(`Couldn't be opened: ${label(t.rel, t.kind)}`);
  for (const d of left.damaged) out.push(`Damaged in the folder itself, and isn't in the old copy: ${label(d.rel, d.kind)}`);
  for (const d of left.unreadable) out.push(`Can't be read in the folder itself, and isn't in the old copy: ${label(d.rel, d.kind)}`);
  for (const m of r.missingFiles) out.push(`Attached file ${elsewhere.has(`${m.id}.stashatt`) ? "that isn't in this copy, only under an older key" : "missing or damaged"}: ${m.file ? `“${m.file}”` : "one file"} in “${m.note || "Untitled"}”`);
  if (absent.length) {
    const more = absent.length - 5;
    out.push(`Not in the old copy: ${absent.slice(0, 5).map((t) => `“${t}”`).join(", ")}${more > 0 ? ` and ${more} more` : ""}. ${absent.length === 1 ? "This note is" : "These notes are"} older than the key change, so the old file is missing, or the note came into this folder later.`);
  }
  if (r.looseNotes) out.push(`${many(r.looseNotes, "note is", "notes are")} at the top of the list, because the note above ${r.looseNotes === 1 ? "it" : "them"} isn't in the old copy.`);
  return out;
}
