/* Files the user told an import to leave alone (0.653.43, phase 2 review (n)
 * round 13 M1 and M3): a cancelled "Import many files?", "Skip duplicates", an
 * undone import. They stay loose in the folder, so the automatic sweep took
 * them anyway five minutes later, and the orphan fix stamped an id into an
 * original that undo had just put back.
 *
 * By path, per vault and device (local storage): another device never asked its
 * user. A path is forgotten when its file is deleted, moved elsewhere or gone; a
 * new name for it, or for a folder above it, is followed (0.695.0). Only automatic
 * work respects it: the import commands still take these files. */

/** The two local-storage calls of Obsidian's App this needs. */
export interface LocalStore {
  loadLocalStorage(key: string): unknown;
  saveLocalStorage(key: string, value: unknown): void;
}

export class LeftAlone {
  static KEY = "stashpad-import-left-alone";
  /** Newest win; one path each. */
  static MAX = 2000;
  private paths: Set<string> | null = null;

  constructor(private store: LocalStore) {}

  private get set(): Set<string> {
    if (!this.paths) {
      let v: unknown = null;
      try { v = this.store.loadLocalStorage(LeftAlone.KEY); } catch { /* start empty */ }
      this.paths = new Set(Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    }
    return this.paths;
  }

  private save(): void {
    const s = this.set;
    while (s.size > LeftAlone.MAX) { const first = s.values().next(); if (first.done) break; s.delete(first.value); }
    try { this.store.saveLocalStorage(LeftAlone.KEY, s.size ? [...s] : null); } catch { /* this session still has it */ }
  }

  has(path: string): boolean { return this.set.has(path); }

  add(paths: readonly string[]): void {
    if (!paths.length) return;
    for (const p of paths) { this.set.delete(p); this.set.add(p); }
    this.save();
  }

  forget(path: string): void { if (this.set.delete(path)) this.save(); }

  /** 0.695.0 (T3131): what was at `old` is at `now`. "Leave it alone" holds under a
   *  new name and in a renamed folder (`withFolder`: the folder it was in is
   *  gone). It was forgotten, and the next sweep imported the file after all.
   *  Moved to another folder, it's a new arrival there. Returns whether the one
   *  at `now` is left alone. */
  moved(old: string, now: string, withFolder: boolean): boolean {
    const dir = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf("/")));
    // The folder's own rename, told first, can have taken it along already.
    let left = withFolder && this.set.has(now), changed = false;
    for (const p of [...this.set]) {
      const inside = p.startsWith(`${old}/`);
      if (!inside && p !== old) continue;
      this.set.delete(p);
      changed = true;
      if (inside) this.set.add(now + p.slice(old.length));
      else if (withFolder || dir(old) === dir(now)) { this.set.add(now); left = true; }
    }
    if (changed) this.save();
    return left;
  }

  /** Everything in `folder` (it became a secure folder: its file names go). */
  forgetFolder(folder: string): void {
    const pre = `${folder.replace(/\/+$/, "")}/`;
    const gone = [...this.set].filter((p) => p.startsWith(pre));
    if (!gone.length) return;
    for (const p of gone) this.set.delete(p);
    this.save();
  }

  /** Drop paths directly in `folder` that `exists` says are gone (deleted while Obsidian was closed). */
  prune(folder: string, exists: (path: string) => boolean): void {
    const root = folder.replace(/\/+$/, "");
    const gone = [...this.set].filter((p) => p.slice(0, p.lastIndexOf("/")) === root && !exists(p));
    if (!gone.length) return;
    for (const p of gone) this.set.delete(p);
    this.save();
  }
}
