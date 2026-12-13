/* Phase 2 review (o) round 1, M3 / M5 (0.653.10): a task undo puts back only
 * the keys still as the step left them — a snooze or a completion made since
 * survives the undo. */
import { snapKeys, restoreKeys, sameFmValue, TASK_UNDO_KEYS } from "../../src/fm-undo";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const K = ["completed", "completedAt", "due"];
const fm: Record<string, unknown> = { completed: false, due: "2026-12-10" };
const before = snapKeys(fm, K);
fm.completed = true; fm.completedAt = "2026-12-10T10:00:00Z";
const wrote = snapKeys(fm, K);

// plain undo
{
  const cur = { ...fm };
  __eq(restoreKeys(cur, K, before, wrote), [], "nothing kept");
  __eq(cur, { completed: false, due: "2026-12-10" }, "back to before; completedAt gone");
  restoreKeys(cur, K, wrote, before);
  __eq(cur, { completed: true, due: "2026-12-10", completedAt: "2026-12-10T10:00:00Z" }, "redo re-applies");
}
// a snooze since the completion stays; the completion still goes back
{
  const cur = { ...fm, due: "2026-12-12" };
  __eq(restoreKeys(cur, K, before, wrote), ["due"], "the later due is kept and reported");
  __eq([cur.completed, cur.due, "completedAt" in cur], [false, "2026-12-12", false], "rest restored");
}
// reopened elsewhere since: already at the target, nothing reported
{
  const cur: Record<string, unknown> = { completed: false, due: "2026-12-10" };
  __eq(restoreKeys(cur, K, before, wrote), [], "already there");
}
// arrays compare by value, absent ≠ null
__eq(sameFmValue(["a", "b"], ["a", "b"]), true, "arrays by value");
__eq(sameFmValue(undefined, null), false, "absent is not null");
__eq(TASK_UNDO_KEYS.includes("completedAt"), true, "completedAt is covered");

// 0.653.19 (review (o) r5 M1): completed + completedAt go back together.
{
  const completionKept = (k: string[]): boolean => k.includes("completed") || k.includes("completedAt");
  const before = { completed: undefined, completedAt: undefined };
  const wrote = { completed: true, completedAt: "t1" };
  const cur: Record<string, unknown> = { completed: true, completedAt: "t2" }; // re-completed since
  const kept = restoreKeys(cur, ["completed", "completedAt"], before, wrote);
  __eq([cur.completed, cur.completedAt, completionKept(kept)], [true, "t2", true], "a later completion stays whole");
  const cur2: Record<string, unknown> = { completed: true, completedAt: "t1" };
  const kept2 = restoreKeys(cur2, ["completed", "completedAt"], before, wrote);
  __eq([cur2.completed, cur2.completedAt, completionKept(kept2)], [undefined, undefined, false], "untouched completion goes back");
}
