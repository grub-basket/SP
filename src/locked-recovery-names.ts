/** A hidden name is in the recovery files too (structure-snapshot.ts): of every Stashpad
 *  above the note, and of any it was in before. 0.712.3: a lock waits for its own folder
 *  and those above it only. The others follow in the background, one at a time, and stay
 *  owed until they're done, after a restart too. */
import type StashpadPlugin from "./main";
import { notify } from "./notify";
import { readOwed, saveOwed } from "./owed-names";
import { QuietTimers } from "./quiet-timers";

const KEY = "stashpad-locked-names-owed-files";
const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf("/")));

/** Said once per start, without the name. */
export function stillInRecoveryMessage(files: number): string {
  return `⚠️ The name of a note you encrypted can still be read in ${files === 1 ? "1 recovery file" : `${files} recovery files`} of Stashpad's, because ${
    files === 1 ? "that file" : "those files"} couldn't be changed. Stashpad will try again, at the latest the next time you open Obsidian.`;
}

/** `path`: null when it's from before this start. `folder`: the one the note was in. */
interface Name { id: string; folder: string; path: string | null }

export class LockedRecoveryNames {
  static readonly AGAIN_MS: readonly number[] = [5_000, 15_000, 60_000, 300_000];
  private owed = new Set<Name>();
  /** Not cleaned yet while a lock waits. */
  private fresh = new Set<Name>();
  /** Folders that have none of the owed names any more. A new name starts a new one. */
  private done = new Set<string>();
  private again = 0;
  private told = false;
  private savedAt = 0;
  private sweeping = false;
  private timers: QuietTimers;

  constructor(private plugin: StashpadPlugin) {
    this.timers = new QuietTimers(plugin);
    for (const { id, folder } of readOwed(plugin.app, KEY)) this.owed.add({ id, folder, path: null });
  }

  atStart(): void { if (this.owed.size) this.soon(0); }
  wentAway(ids: readonly string[], paths: readonly string[]): void {
    ids.forEach((id, i) => { const n = { id, folder: parentOf(paths[i]), path: paths[i] }; this.owed.add(n); this.fresh.add(n); });
    this.done = new Set(); this.again = 0;
    if (Date.now() - this.savedAt > 1000) this.save(); // else `clear` does, at the end of a batch
  }
  stop(): void { this.timers.stop(); }

  /** The folders of what just went, and those above them. Awaited by the lock. */
  async clear(): Promise<void> {
    if (this.timers.stopped || !this.fresh.size) return;
    const folders = this.above(this.fresh);
    this.fresh = new Set();
    this.save(); // before anything is written: it can be closed meanwhile
    this.say((await this.clean(folders)).failed);
    this.soon(0);
  }

  /** Every Stashpad. Not in turn with the locks: the next one mustn't wait for it. */
  private async sweep(): Promise<void> {
    if (this.sweeping) return; // it goes on by itself when there is more
    this.sweeping = true;
    const names = [...this.owed];
    let left = { failed: 1, waiting: 0 };
    try {
      const folders = this.above(names);
      for (const f of this.plugin.discoverStashpadFolders()) folders.add(f.replace(/\/+$/, ""));
      left = await this.clean(folders);
      if (this.timers.stopped) return;
      if (!left.failed && !left.waiting) { for (const n of names) this.owed.delete(n); this.save(); }
      this.say(left.failed);
    } catch (e) { console.warn("[Stashpad] recovery files of encrypted notes", (e as Error)?.name); }
    finally { this.sweeping = false; }
    if (!this.owed.size) return;
    // After the last one it stays owed, for the next lock or the next start.
    const ms = left.failed || left.waiting ? LockedRecoveryNames.AGAIN_MS[this.again++] : 0;
    if (ms !== undefined) this.soon(ms);
  }
  private soon(ms: number): void { this.timers.later("sweep", ms, () => void this.sweep()); }

  /** How many files may still have one of the names: they couldn't be changed, or are
   *  looked at once more first. */
  private async clean(folders: Iterable<string>): Promise<{ failed: number; waiting: number }> {
    const { done } = this, ids = new Set<string>(), paths = new Set<string>();
    for (const n of this.owed) { ids.add(n.id); if (n.path) paths.add(n.path); }
    const all = { failed: 0, waiting: 0 };
    for (const f of folders) {
      if (this.timers.stopped) break;
      if (!f || done.has(f)) continue;
      const left = await this.plugin.structureStore.forgetNotes(f, ids, paths);
      all.failed += left.failed; all.waiting += left.waiting;
      if (!left.failed && !left.waiting) done.add(f);
    }
    return all;
  }
  private above(names: Iterable<Name>): Set<string> {
    const out = new Set<string>();
    for (const n of names) for (let d = n.folder; d && !out.has(d); d = parentOf(d)) out.add(d);
    return out;
  }
  private say(failed: number): void {
    if (!failed || this.told) return;
    this.told = true;
    notify(stillInRecoveryMessage(failed), 0);
  }
  private save(): void {
    if (this.timers.stopped) return; // a new one has read it by now
    this.savedAt = Date.now();
    saveOwed(this.plugin.app, KEY, [...this.owed].map((n) => ({ ...n, hidden: true })));
  }
}
