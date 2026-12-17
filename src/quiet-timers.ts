/** 0.712.3: work for later that mustn't run while a note is being locked: one that
 *  changes meanwhile stays readable. One timer per name; a new one replaces it. */
import type StashpadPlugin from "./main";

export class QuietTimers {
  /** How often it looks whether the lock is done. */
  static readonly LOOK_MS = 1000;
  private timers = new Map<string, number>();
  stopped = false;
  constructor(private plugin: StashpadPlugin) {}

  later(name: string, ms: number, job: () => void): void {
    const was = this.timers.get(name);
    if (was !== undefined) window.clearTimeout(was);
    if (this.stopped) return;
    this.timers.set(name, window.setTimeout(() => {
      this.timers.delete(name);
      if (this.plugin.history.lockRunning() || this.plugin.versions.packing()) this.later(name, QuietTimers.LOOK_MS, job);
      else job();
    }, ms));
  }
  has(name: string): boolean { return this.timers.has(name); }
  stop(): void { this.stopped = true; for (const t of this.timers.values()) window.clearTimeout(t); this.timers.clear(); }
}
