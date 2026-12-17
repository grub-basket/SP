/* When the task sweep may write to notes by itself (0.653.46, phase 2 review (o)
 * round 16 M1). It marks overdue tasks failed, missed occurrences missed, and
 * un-failable ones done. Run seconds after launch, or when a laptop wakes, it
 * did that to a task another device had finished hours ago and Sync hadn't
 * brought yet, and the newer write won. So it waits for Obsidian Sync to say
 * it has caught up (half an hour at most, so a sync that never finishes doesn't
 * stop it for good), or a minute where nothing can say so. Reminders don't wait.
 *
 * 0.653.48 (round 17 M1): the wait was three minutes and the next sweep up to
 * five away, so a phone only ever opened briefly never did this work. */

/** How Obsidian Sync is doing: "synced" = connected and caught up, "busy" = still
 *  working, "" = it can't say (no Sync, paused, not connected, offline). `ready`
 *  (not in the typings) turns true once the server has answered; before that Sync
 *  already calls itself "synced". */
export type SyncState = "synced" | "busy" | "";
export function obsidianSyncState(app: object): SyncState {
  const sync = (app as { internalPlugins?: { plugins?: Record<string, { enabled?: unknown; instance?: { getStatus?: () => unknown; ready?: unknown } } | undefined> } }).internalPlugins?.plugins?.sync;
  if (!sync?.enabled) return "";
  try {
    const s = sync.instance?.getStatus?.();
    if (s === "synced") return sync.instance?.ready === true ? "synced" : "";
    return s === "syncing" || s === "uninitialized" || s === "error" ? "busy" : "";
  } catch { return ""; }
}

export class SweepSettle {
  /** Nothing can say whether other devices' changes have arrived. */
  static QUIET_MS = 60_000;
  /** Just woken: Sync can still hold the answer from before it slept. */
  static WAKE_MS = 30_000;
  static MAX_WAIT_MS = 30 * 60_000;
  /** Longer than this between two sweeps (they run every five minutes) = it slept. */
  static GAP_MS = 6.5 * 60_000; // 0.665.1: was 8, so a sleep of 5 to 8 minutes went unnoticed
  private last: number;
  private woke = false;
  private busySince: number | null = null;
  private asked = false;
  constructor(private since: number) { this.last = since; }

  /** Ask once per sweep. */
  mayWrite(now: number, sync: SyncState): boolean {
    if (this.slept(now)) { this.since = now; this.woke = true; this.busySince = null; }
    this.last = now;
    if (sync !== "busy") this.busySince = null; else this.busySince ??= now;
    if (this.asked) { this.asked = false; return true; }
    if (this.busySince !== null) return now - this.busySince >= SweepSettle.MAX_WAIT_MS;
    return now - this.since >= (sync !== "synced" ? SweepSettle.QUIET_MS : this.woke ? SweepSettle.WAKE_MS : 0);
  }
  /** No sweep for so long that the computer or phone must have slept. */
  slept(now: number): boolean { return now - this.last > SweepSettle.GAP_MS; }
  /** The wait is still young: look again soon, not at the next five minutes. */
  soon(now: number): boolean { return now - this.since < 3 * 60_000; }
  /** The user asked for the checks: the next sweep doesn't wait. */
  askNow(): void { this.asked = true; }
}
