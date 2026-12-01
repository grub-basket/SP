/* Pure tests for src/secure-idle.ts (0.620.7: the idle lock across restarts). */
import { CLOCK_BACK_MS, DEFAULT_IDLE_LOCK_MIN, cleanIdleRecords, idleLimitMin, idleVerdict, startVerdict } from "../../src/secure-idle";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const MIN = 60_000;
const T = 1_800_000_000_000;

{
  __eq(cleanIdleRecords(null), {}, "null");
  __eq(cleanIdleRecords([1]), {}, "array");
  __eq(cleanIdleRecords({ a: { lastUsedAt: T, lockedAt: "x" }, b: { lockedAt: -1 }, c: 5, "": { lastUsedAt: T } }),
    { a: { lastUsedAt: T } }, "malformed fields and entries dropped");
}
{
  __eq(idleLimitMin(30), 30, "a number");
  __eq(idleLimitMin(0), 0, "off");
  __eq(idleLimitMin(-3), DEFAULT_IDLE_LOCK_MIN, "negative → default");
  __eq(idleLimitMin("15"), DEFAULT_IDLE_LOCK_MIN, "string → default");
  __eq(idleLimitMin(7.9), 7, "floored");
}
{
  __eq(idleVerdict(undefined, T, 15), "keep", "never used: keep");
  __eq(idleVerdict(T, T + 14 * MIN, 15), "keep", "under the limit");
  __eq(idleVerdict(T, T + 15 * MIN, 15), "idle", "at the limit");
  __eq(idleVerdict(T, T + 999 * MIN, 0), "keep", "off never idles");
  __eq(idleVerdict(T, T - CLOCK_BACK_MS, 15), "keep", "a small step back is fine");
  __eq(idleVerdict(T, T - CLOCK_BACK_MS - 1, 15), "clock-back", "a big step back locks");
  __eq(idleVerdict(T, T - CLOCK_BACK_MS - 1, 0), "clock-back", "even with the idle lock off");
}
{
  __eq(startVerdict(undefined, T, 15), "open", "nothing remembered");
  __eq(startVerdict({ lastUsedAt: T }, T + 5 * MIN, 15), "open", "used recently");
  __eq(startVerdict({ lastUsedAt: T }, T + 20 * MIN, 15), "idle", "idle since before the restart");
  __eq(startVerdict({ lastUsedAt: T }, T + 20 * MIN, 0), "open", "idle lock off");
  __eq(startVerdict({ lastUsedAt: T, lockedAt: T + MIN }, T + 2 * MIN, 15), "locked", "locked after last use");
  __eq(startVerdict({ lastUsedAt: T + 2 * MIN, lockedAt: T + MIN }, T + 3 * MIN, 15), "open", "used again after a lock");
  __eq(startVerdict({ lockedAt: T }, T + MIN, 15), "locked", "locked, never used since");
  __eq(startVerdict({ lastUsedAt: T }, T - 2 * MIN, 15), "clock-back", "clock moved back");
}
