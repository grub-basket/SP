/**
 * 0.624.0: notes whose current text arrived from another computer.
 *
 * On a network drive, a teammate's edit can reach this computer before their
 * own Stashpad stamps it (their `modified` / contributor write comes a few
 * seconds later). Live refresh (Stashpad's, or the Shared Drive Refresh
 * plugin's) picks up the edit on its own, so without this the authorship
 * tracker here took it for a local edit: it added this user as a contributor,
 * moved `modified`, saved a history version under this name and scheduled a
 * rename, all writes to a note someone else was working on, which could even
 * land on top of their newer typing.
 *
 * Both live refreshes announce a re-read that changed something with
 * REREAD_EVENT on the workspace. main.ts records the note's BODY (text below
 * the frontmatter) at that moment; anything that would treat an edit as this
 * computer's checks `arrivedFromElsewhere` first. The body, not the whole
 * file, so a frontmatter change made here afterwards (a colour, a tick) doesn't
 * hide the arrival; a body edit made here afterwards (different body) is
 * still treated as local.
 */

/** Fired on app.workspace with the vault path; keep in sync with live-refresh-io.ts. */
export const REREAD_EVENT = "shared-drive-refresh:reread";

/** Long enough for the contributor stamp (seconds) and the slug rename (30 s). */
const KEEP_MS = 10 * 60 * 1000;
/** While the arrived text is being read: a slow drive can take longer than the 1.5 s attachment sync. */
const READING_MS = 15 * 1000;

/** Text below the frontmatter, the same way the view strips it (view.ts stripFrontmatter). */
export function bodyOf(md: string): string {
  const text = md.replace(/^\uFEFF/, "");
  const m = text.match(/^\s*---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/);
  return m ? text.slice(m[0].length) : text;
}

/**
 * Each announcement gets a number, so when two reads of one path overlap
 * (both live refreshes on at once) the newest one wins whichever finishes first.
 */
let seq = 0;
const arrived = new Map<string, { body: string; at: number; token: number }>();
/** Paths announced but whose text hasn't been read yet. */
const reading = new Map<string, { at: number; token: number }>();
/** When each read under way started (by its number). */
const startedAt = new Map<number, number>();
/** Renames of notes with a record or a read under way, so a read that finishes after its note was renamed lands on the new path. */
const renamedTo = new Map<string, { path: string; at: number }>();

function prune(now: number): void {
  for (const [p, e] of arrived) if (now - e.at > KEEP_MS) arrived.delete(p);
  for (const [p, r] of reading) if (now - r.at > READING_MS) reading.delete(p);
  for (const [t, at] of startedAt) if (now - at > READING_MS) startedAt.delete(t);
  for (const [p, r] of renamedTo) if (now - r.at > READING_MS) renamedTo.delete(p);
}

/** Where `path` is now, following only renames made after `since` (the read's start). */
function currentPath(path: string, since: number): string {
  let p = path;
  for (let i = 0; i < 20; i++) {
    const r = renamedTo.get(p);
    if (!r || r.at < since) return p;
    p = r.path;
  }
  return p;
}

/** Call as soon as the re-read is announced, before reading the text. Returns the read's number. */
export function noteArrivalPending(path: string): number {
  const token = ++seq;
  const now = Date.now();
  reading.set(path, { at: now, token });
  startedAt.set(token, now);
  return token;
}

export function noteArrived(path: string, raw: string, token: number): void {
  const now = Date.now();
  prune(now);
  const target = currentPath(path, startedAt.get(token) ?? now);
  startedAt.delete(token);
  const cur = arrived.get(target);
  if (!cur || cur.token < token) arrived.set(target, { body: bodyOf(raw), at: now, token });
  const r = reading.get(target);
  if (r && r.token <= token) reading.delete(target);
}

/** The text couldn't be read: stop treating the path as arriving (unless a newer read is under way). */
export function noteArrivalFailed(path: string, token: number): void {
  const target = currentPath(path, startedAt.get(token) ?? Date.now());
  startedAt.delete(token);
  const r = reading.get(target);
  if (r && r.token <= token) reading.delete(target);
}

/** A note renamed or moved here keeps its record under the new path. */
export function renameArrived(oldPath: string, newPath: string): void {
  if (oldPath === newPath) return;
  const now = Date.now();
  prune(now);
  // Only notes that have something to carry: every other rename in the vault is ignored.
  if (!arrived.has(oldPath) && !reading.has(oldPath)) return;
  renamedTo.set(oldPath, { path: newPath, at: now });
  for (const map of [arrived, reading] as Map<string, unknown>[]) {
    if (map.has(oldPath)) {
      map.set(newPath, map.get(oldPath));
      map.delete(oldPath);
    }
  }
}

/**
 * True when the body of `raw` is exactly the body that last arrived for
 * `path` from another computer, or that text is still being read (then the
 * edit is taken as from elsewhere, to be safe).
 */
export function arrivedFromElsewhere(path: string, raw: string): boolean {
  const r = reading.get(path);
  if (r !== undefined && Date.now() - r.at <= READING_MS) return true;
  const e = arrived.get(path);
  return e !== undefined && e.body === bodyOf(raw) && Date.now() - e.at <= KEEP_MS;
}
