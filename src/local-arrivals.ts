/* 0.653.38 (phase 2 review (p) r1 M2): notes THIS device just wrote into a
 * folder although someone else made them: unlocked, imported, pasted from
 * another vault, put back by an undo. The team-note poll can't tell them from a
 * teammate's new note (an old note arriving late is news too), so it announced
 * every one, each in a notice that stays until it's closed. */

const KEEP_MS = 60 * 60 * 1000;
const made = new Map<string, number>();

/** Call before (or right after) writing the note at `path`. */
export function markMadeHere(path: string, now = Date.now()): void {
  if (made.size > 2000) for (const [p, at] of made) if (now - at > KEEP_MS) made.delete(p);
  made.set(path, now);
}

export function madeHere(path: string, now = Date.now()): boolean {
  const at = made.get(path);
  return at !== undefined && now - at <= KEEP_MS;
}

/** A slug rename before anyone asked: the mark follows. */
export function madeHereRenamed(from: string, to: string): void {
  const at = made.get(from);
  if (at === undefined) return;
  made.delete(from);
  made.set(to, at);
}
