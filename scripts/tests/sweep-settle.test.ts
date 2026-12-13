/* The task sweep waits for Sync before it writes (src/sweep-settle.ts). */
import { obsidianSyncState, SweepSettle, type SyncState } from "../../src/sweep-settle";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const run = (steps: [number, SyncState][]) => { const s = new SweepSettle(0); return steps.map(([m, st]) => s.mayWrite(m * 60_000, st)); };
__eq(run([[0.1, ""], [0.9, ""], [1.1, ""], [6, ""]]), [false, false, true, true], "no Sync: it waits a minute");
__eq(run([[0.1, "synced"]]), [true], "Sync has caught up at launch: no wait");
__eq(run([[0.1, "busy"], [5, "busy"], [10, "synced"], [15, "busy"], [20, "synced"]]), [false, false, true, false, true], "waits while Sync works");
__eq(run([[5, "synced"], [300, "synced"], [300.3, "synced"], [300.6, "synced"]]), [true, false, false, true], "after a sleep Sync's old answer doesn't count yet");
__eq(run([[5, ""], [300, ""], [300.6, ""], [301.1, ""]]), [true, false, false, true], "after a sleep without Sync: a minute again");
__eq(run([0, 5, 10, 15, 20, 25, 29, 30, 35].map((m) => [m, "busy"])), [false, false, false, false, false, false, false, true, true], "a sync that never finishes holds it half an hour");
{
  const s = new SweepSettle(0); s.askNow();
  __eq([s.mayWrite(6000, "busy"), s.mayWrite(21_000, "busy")], [true, false], "asked for by hand: at once, that one time");
  __eq([s.soon(21_000), s.soon(4 * 60_000), s.slept(60_000), s.slept(10 * 60_000)], [true, false, false, true], "when to look again");
}
const app = (enabled: boolean, getStatus?: () => unknown, ready?: boolean) => ({ internalPlugins: { plugins: { sync: { enabled, instance: { getStatus, ready } } } } });
__eq(["syncing", "uninitialized", "error", "paused", "disconnected"].map((x) => obsidianSyncState(app(true, () => x, true))), ["busy", "busy", "busy", "", ""], "Sync's words");
__eq([obsidianSyncState(app(true, () => "synced", true)), obsidianSyncState(app(true, () => "synced", false)), obsidianSyncState(app(true, () => "synced"))], ["synced", "", ""], "synced counts only once the server has answered");
__eq([obsidianSyncState(app(false, () => "uninitialized")), obsidianSyncState(app(true)), obsidianSyncState({}), obsidianSyncState(app(true, () => { throw new Error("x"); }))], ["", "", "", ""], "nothing to read");
