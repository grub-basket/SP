/** What belongs to which locked file (0.709.0). Pure. */
import { leavesOut, type LockedFile } from "../locked-files";
import { inNoteTree, isInReservedSubfolder } from "../types";
import type { Look } from "./types";

/** The Stashpad a path belongs to: an archive or trash counts as the folder it's of. */
export function homeOf(path: string, folders: readonly string[]): string {
  let best = "";
  for (const f of folders) if ((path === f || path.startsWith(`${f}/`)) && f.length > best.length && !isInReservedSubfolder(f)) best = f;
  return best || path.replace(/\/(archive|trash)(\/.*)?$/, "");
}

export function lookOf(locked: readonly LockedFile[], notes: ReadonlyMap<string, readonly string[]>, folders: readonly string[], secure: readonly string[] = []): Look {
  const holds = new Map<string, LockedFile[]>();
  for (const l of locked) for (const id of new Set([...l.ids, ...(l.rootId ? [l.rootId] : [])])) {
    const at = holds.get(id);
    if (at) at.push(l); else holds.set(id, [l]);
  }
  return { locked, holds, notes, folders, whole: [...secure, ...locked.flatMap((l) => (l.whole ? [l.whole] : []))] };
}

/** Whose versions a version file holds, when its note isn't readable anywhere.
 *  - "old": locked before 0.653.46, which left them where they were.
 *  - "stuck": locked since, and still here.
 *  `sure` is false when a locked file here doesn't say all it holds, so it may be
 *  a note from in there, or one that was deleted. Null: nothing locked claims it. */
export function versionsOf(id: string, folder: string, look: Look): { kind: "old" | "stuck"; sure: boolean; files: readonly LockedFile[] } | null {
  if (look.notes.has(id)) return null;
  const named = look.holds.get(id) ?? [];
  if (named.length) return { kind: named.some((l) => l.listed) ? "stuck" : "old", sure: true, files: named };
  const home = homeOf(folder, look.folders);
  const maybe = look.locked.filter((l) => leavesOut(l) && homeOf(l.dir, look.folders) === home);
  return maybe.length ? { kind: maybe.some((l) => !l.listed) ? "old" : "stuck", sure: false, files: maybe } : null;
}

/** Should this readable note be in a locked file of its Stashpad, or of one
 *  around or inside it (a plain folder with notes in it counts as one): is it
 *  named by the file, or is the note it's under in there? */
export function leftByLock(note: { path: string; id: string; parent: string | null }, look: Look): boolean {
  const home = homeOf(note.path, look.folders);
  const here = (ls: readonly LockedFile[] | undefined): boolean => !!ls?.some((l) => { const h = homeOf(l.dir, look.folders); return h === home || h.startsWith(`${home}/`) || home.startsWith(`${h}/`); });
  return here(look.holds.get(note.id)) || (!!note.parent && !look.notes.has(note.parent) && here(look.holds.get(note.parent)));
}

/** 0.710.2: the folder the note above this one is locked in, when that isn't the
 *  note's own: locked in its own folder, it comes back without that parent. Not one
 *  in the Stashpad that shows the note (`stashpadOf`), where it's found (0.711.2,
 *  parentIsIn): then there's nothing to say. */
export function parentLockedIn(note: { path: string; parent: string | null }, look: Look, stashpadOf: (dir: string) => string | null): string | null {
  if (!note.parent || look.notes.has(note.parent)) return null;
  const dirs = (look.holds.get(note.parent) ?? []).filter((l) => !l.deleted).map((l) => l.dir), own = note.path.slice(0, Math.max(0, note.path.lastIndexOf("/")));
  const at = stashpadOf(own) ?? own;
  return dirs.length && !dirs.some((d) => inNoteTree(at, `${d}/x`)) ? dirs[0] : null;
}

/** An id that puts versions elsewhere than in the folder they're listed from. */
export const strayId = (id: string): boolean => /[\\/]/.test(id);
const some = (parts: readonly string[]): string => parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
/** The one message at startup. It's kept in the notification history: counts only. */
export const startMessage = (counts: readonly string[]): string =>
  `Some readable text belongs to something encrypted: ${some(counts)}. Decide what happens to it in the list in Encryption settings.`;
