/* 0.653.10 (Phase 2 review (o) round 1, M5): undo / redo of a frontmatter-only
 * change that leaves LATER changes alone.
 *
 * The task undos (Toggle complete, the row checkbox, Set due date / Snooze)
 * wrote their whole "before" snapshot back, whatever had happened since: undo
 * a completion after snoozing the task elsewhere and the snooze was lost; undo
 * one made before another device completed it and the task reopened. Each key
 * now goes back only while it still holds what the step wrote. Pure, so the
 * rule is unit-tested (scripts/tests/fm-undo.test.ts). */

import { FOCUS_DONE_KEY, FOCUS_ROLLED_KEY } from "./focus-time";
import { REPEAT_DAY_KEY, REOPENED_KEY, AUTO_DONE_KEY } from "./recurrence";

export type FmSnap = Record<string, unknown>;

/** Every key completing / un-completing a task can touch (task-complete-fm). */
export const TASK_UNDO_KEYS: readonly string[] = ["completed", "completedAt", "due", "missed", "missedAt", FOCUS_DONE_KEY, FOCUS_ROLLED_KEY, REPEAT_DAY_KEY, REOPENED_KEY, AUTO_DONE_KEY, "outcome", "failedAt", "tags"];

/** The keys' current values (absent = undefined), deep-copied. */
export function snapKeys(fm: Record<string, unknown>, keys: readonly string[]): FmSnap {
  const out: FmSnap = {};
  for (const k of keys) out[k] = k in fm && fm[k] !== undefined ? clone(fm[k]) : undefined;
  return out;
}

/** Same value as far as YAML is concerned (absent and null differ: YAML keeps
 *  an empty `key:` line, which Obsidian reads as a property with no value). */
export function sameFmValue(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Put `to` back for every key that still holds `from` (what the step being
 *  reversed left there). A key changed since is left alone; returned, so the
 *  caller can say a later change was kept. A key already at `to` is not
 *  reported. */
export function restoreKeys(fm: Record<string, unknown>, keys: readonly string[], to: FmSnap, from: FmSnap): string[] {
  const kept: string[] = [];
  const changed = new Set<string>();
  for (const k of keys) {
    const cur = k in fm ? fm[k] : undefined;
    if (k === "tags" && sameFmValue(to[k], from[k])) continue; // 0.665.1: this step didn't touch them
    if (!sameFmValue(cur, to[k]) && !sameFmValue(cur, from[k])) changed.add(k);
  }
  // 0.653.19 (review (o) r5 M1): keys that only mean something together go
  // back together or not at all. A completion redone since (Focus, the board,
  // another device) leaves `completed: true` as this step wrote it but a new
  // `completedAt`; taking `completed` back alone left the task open with a
  // stray `completedAt` (and the caller then took back the LATER completion's
  // copy).
  for (const g of KEY_GROUPS) if (g.some((k) => changed.has(k))) for (const k of g) if (keys.includes(k)) changed.add(k);
  for (const k of keys) {
    const cur = k in fm ? fm[k] : undefined;
    if (sameFmValue(cur, to[k])) continue;
    if (changed.has(k)) { kept.push(k); continue; }
    if (sameFmValue(to[k], from[k])) continue;
    if (to[k] === undefined) delete fm[k]; else fm[k] = clone(to[k]);
  }
  return kept;
}

/** Keys restored as one: see restoreKeys. */
const KEY_GROUPS: readonly (readonly string[])[] = [["completed", "completedAt"], ["missed", "missedAt"]];

/** 0.653.19: did restoreKeys leave the completion as something made since?
 *  Then the undo mustn't take back (or re-make) occurrence copies either. */
export function completionKept(kept: readonly string[], rolled = false): boolean {
  // 0.653.24 (review (o) r7 M2): a roll-forward / archive completion writes
  // `due`, not `completed` — a due changed since (a later roll) is a later
  // completion too, and its archive snapshot must stay.
  return kept.includes("completed") || kept.includes("completedAt") || (rolled && kept.includes("due"));
}

function clone<T>(v: T): T {
  try { return structuredClone(v); } catch { return v; }
}
