/* Where a change to a note came from (0.653.42, phase 2 review (p) round 3). */

/** True when the change being announced is a save made inside this app
 *  (Obsidian's editor, Stashpad, another plugin). Sync and other programs write
 *  the file without it. `saving` is Obsidian's own marker, a flag or a count and
 *  not in the typings; without it every change counts as made here, as before. */
export function savedByThisApp(file: object): boolean {
  const s = (file as { saving?: unknown }).saving;
  return s === undefined || !!s;
}

/** True while Obsidian Sync is writing this file (0.653.44, review (p) r4 M1). It
 *  saves through the same calls an edit does, so `saving` is set for it too. Not
 *  in the typings; when either field is missing, the answer is no. */
export function beingSynced(app: object, path: string): boolean {
  const sync = (app as { internalPlugins?: { plugins?: Record<string, { instance?: { syncingPath?: unknown; syncStatus?: unknown } } | undefined> } })
    .internalPlugins?.plugins?.sync?.instance;
  return !!sync && sync.syncingPath === path && typeof sync.syncStatus === "string" && /^(Downloading|Merging) /.test(sync.syncStatus);
}

/** Settles when Obsidian is through with the links to what was just renamed, its
 *  question about them included. Not in the typings; without it there's nothing
 *  to wait for. */
export function linkUpdates(app: object): Promise<unknown> | undefined {
  const p = (app as { fileManager?: { updateQueue?: { promise?: unknown } } }).fileManager?.updateQueue?.promise;
  return p instanceof Promise ? p : undefined;
}

/** True when two texts differ at most in what their links point to. */
export function onlyLinksDiffer(a: string, b: string): boolean {
  const plain = (s: string): string => s.replace(/\[\[[^\]\n]*\]\]/g, "[[]]").replace(/\]\([^)\n]*\)/g, "]()").replace(/\s+$/, "");
  return plain(a) === plain(b);
}

/** A link's last part, the way a short link names its note: no folder, no .md, any case. */
const shortName = (p: string): string => p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "").toLowerCase();

/** Notes and files renamed in the last few seconds, under both names, so a
 *  rewrite of the links to them can be told from an edit. */
export class RecentRenames {
  static KEEP_MS = 15_000;
  private until = new Map<string, number>();
  private from = new Map<string, string>();
  /** Short name → until when. While a rename is under way Obsidian lists a link
   *  to the note as unresolved, as written: usually just its name. */
  private names = new Map<string, number>();
  /** Renames whose links aren't rewritten yet: nothing runs out until they are. */
  private waiting = new Set<object>();

  /** `linksDone`: settles when Obsidian has rewritten the links, or won't. 0.707.0:
   *  the seconds count from there. It can ask first ("Update links?"), and an
   *  answer a minute later came too late: the rewrite was taken for an edit. */
  add(oldPath: string, newPath: string, linksDone?: Promise<unknown>): void {
    this.prune();
    this.keep(oldPath, newPath);
    if (!linksDone) return;
    const mine = {};
    this.waiting.add(mine);
    const done = (): void => { this.waiting.delete(mine); this.keep(oldPath, newPath); };
    linksDone.then(done, done);
  }
  private keep(oldPath: string, newPath: string): void {
    const t = Date.now() + RecentRenames.KEEP_MS;
    for (const p of [oldPath, newPath]) {
      this.until.delete(p); this.until.set(p, t);
      this.names.delete(shortName(p)); this.names.set(shortName(p), t);
    }
    this.from.set(newPath, oldPath);
  }

  /** Does `path` link to something just renamed? The two maps are Obsidian's resolved and unresolved links. */
  linkedFrom(path: string, resolved: Record<string, Record<string, number>>, unresolved: Record<string, Record<string, number>>): boolean {
    this.prune();
    if (!this.until.size) return false;
    for (const src of [path, this.from.get(path)]) {
      if (!src) continue;
      for (const t of Object.keys(resolved[src] ?? {})) if (this.until.has(t)) return true;
      for (const t of Object.keys(unresolved[src] ?? {})) if (this.names.has(shortName(t))) return true;
    }
    return false;
  }

  private prune(): void { // oldest first, so it stops at the first one still fresh
    if (this.waiting.size) return;
    const now = Date.now();
    for (const [p, t] of this.until) { if (t > now) break; this.until.delete(p); this.from.delete(p); }
    for (const [n, t] of this.names) { if (t > now) break; this.names.delete(n); }
  }
}
