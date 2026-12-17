/** A settings save that didn't land is tried again (0.693.1, T3217). Another
 *  program holding the file used to mean: not saved, nobody told, and nothing
 *  saved it until the next change. The person is told once per outage, and only
 *  when it lasts. Timers come from the caller, so this can be tested. */

export interface SaveRetryHost {
  save(): Promise<void>;
  tell(what: "failing" | "saved"): void;
  now(): number;
  later(fn: () => void, ms: number): number;
  cancel(id: number): void;
}
const WAITS = [2_000, 5_000, 15_000, 30_000, 60_000];
/** Shorter than this, and nobody needs to know. */
const TELL_AFTER_MS = 20_000;

export class SaveRetry {
  private timer: number | null = null;
  private tries = 0;
  private since = 0;
  private told = false;
  private stopped = false;
  constructor(private host: SaveRetryHost) {}

  /** Something isn't on disk yet. */
  get waiting(): boolean { return this.timer !== null; }

  /** Every save that failed ends up here: ours, and any in between. */
  failed(): void {
    if (this.stopped) return;
    const now = this.host.now();
    if (!this.since) this.since = now;
    if (!this.told && now - this.since >= TELL_AFTER_MS) { this.told = true; this.host.tell("failing"); }
    if (this.timer !== null) return;
    this.timer = this.host.later(() => { this.timer = null; void this.again(); }, WAITS[Math.min(this.tries++, WAITS.length - 1)]);
  }

  /** A save landed: it holds everything, whoever asked for it. */
  landed(): void {
    this.clear();
    if (this.told) this.host.tell("saved");
    this.told = false; this.tries = 0; this.since = 0;
  }

  /** Closing: one last try, if one is still waiting. */
  async flush(): Promise<void> { if (this.waiting) { this.clear(); await this.again(); } }
  stop(): void { this.stopped = true; this.clear(); }

  private clear(): void { if (this.timer !== null) { this.host.cancel(this.timer); this.timer = null; } }
  private async again(): Promise<void> { try { await this.host.save(); } catch { /* failed() has heard, and waits again */ } }
}
