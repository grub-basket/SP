import { nextDueOnComplete, parseRepeatMode, recurrenceFor, stampRepeatDay, runningOccurrenceStart, successorId, parseDuration, failGraceMs, REPEAT_DAY_KEY, REOPENED_KEY, AUTO_DONE_KEY } from "./recurrence";
import { readId } from "./id-service";
import { parseDueString, nextDueValue, isBareDateDue, dueDeadlineMs, dueMsOf } from "./due-warmth";
import { writeCompletedFm, fmAddTag, fmRemoveTag } from "./types";
import { FOCUS_DATE_KEY, FOCUS_DONE_KEY, FOCUS_ROLLED_KEY, dayKey, normFocusDate } from "./focus-time";

/* 0.578.0: the PURE half of task completion (no Obsidian runtime import), so
 * scripts/tests can exercise every repeat mode. The I/O half (spawn / archive /
 * a one-call toggle) is in task-complete.ts, which re-exports this. */

/** 0.578.0: what marking ONE task complete did, so the caller can finish the
 *  job after the frontmatter write (spawn / archive) and build its undo. */
export interface CompletionPlan {
  /** `due` before the write (raw), for undo and the archive snapshot. */
  dueBefore: string | null;
  /** roll-forward / archive modes: the note's new due (it is NOT completed). */
  rolledTo: string | null;
  /** complete / interval modes: the due of the occurrence to spawn after the write. */
  spawnNextIso: string | null;
  /** 0.653.20 (review (o) r6 M2): interval mode — the fixed id and creation time
   *  the interval sweep gives the same occurrence, so a tick here and a sweep on
   *  another device write ONE file, not two open copies. */
  spawnFixed?: { id: string; createdMs: number };
  /** archive mode: file a completed snapshot into archive/ after the write. */
  archive: boolean;
  /** 0.696.4: the due stayed the same: which such tick this was, once filed. */
  again?: { n?: number; last?: boolean };
  /** 0.687.1 (RL-2): the task's rule for the notes under it (repeat-children-rules). */
  children?: string;
  /** When the next occurrence is due (ms), for a toast; null = not repeating. */
  nextWhen: number | null;
}

/** 0.578.0: THE way to mark a task complete, respecting its `repeat`. Runs
 *  INSIDE a processFrontMatter callback. Extracted from the Stashpad list's
 *  cmdToggleComplete so every surface (list, Focus view, Tasks panel / Daily
 *  review, kanban Status column) completes a repeating task the same way —
 *  before this, only the list rolled it forward or spawned the next one; ticking
 *  it anywhere else left a daily task done forever with no next occurrence.
 *
 *   - not repeating          → completed: true (+ completedAt)
 *   - complete / interval    → this occurrence stays done; caller spawns the next
 *   - rollForward / archive  → the same note moves to its next due, not completed.
 *     If it's on today's Focus list (or left over from an earlier day's) it gets
 *     `focusDone: <today>`, so the Focus view shows it done for today and it
 *     isn't offered as an unfinished leftover.
 *   - already completed      → no-op (never re-spawns / re-rolls). */
export function applyCompleteFm(
  fm: Record<string, unknown>, now = Date.now(),
  /** 0.665.0: when it was done, if not now (the timeline's "Completed on"). */
  doneAt?: number,
): CompletionPlan {
  const dueBefore = fm.due != null ? String((fm as { due?: string }).due) : null;
  const plan: CompletionPlan = { dueBefore, rolledTo: null, spawnNextIso: null, archive: false, nextWhen: null };
  // Already done → nothing to do. Without this, re-completing a finished
  // "keep each occurrence" task (bulk Complete over a selection, the timeline's
  // set-completion-date) spawned ANOTHER next occurrence every time.
  if (fm.completed === true) return plan;
  delete fm[AUTO_DONE_KEY];
  const oldDue = fm.due != null ? parseDueString(String((fm as { due?: string }).due)) : NaN;
  const { rec, anchorDay } = recurrenceFor(fm.repeat as string | undefined, fm, Number.isFinite(oldDue) ? oldDue : null);
  if (!rec) { writeCompletedFm(fm, true); return plan; }
  const mode = parseRepeatMode(fm.repeatMode);
  if (fm.repeatChildren) plan.children = String((fm as { repeatChildren?: string }).repeatChildren);
  // 0.653.17 (review (o) r4 M1): an interval task's next occurrence is the
  // one running now, not the first after now — re-ticking a missed Monday on
  // Tuesday morning spawned Wednesday, losing Tuesday's.
  const next = mode === "interval" && rec.anchor !== "completion" && Number.isFinite(oldDue)
    ? runningOccurrenceStart(rec, rec.next(oldDue), now)
    : nextDueOnComplete(rec, Number.isFinite(oldDue) ? oldDue : null, now, { dateOnly: isBareDateDue(fm.due), doneAt });
  const nextIso = nextDueValue(fm.due, next, rec.timed); // 0.546.2: date-only stays date-only
  plan.nextWhen = next;
  if (mode === "complete" || mode === "interval") {
    // This occurrence is genuinely finished — it stays completed, and a fresh
    // incomplete one is created for the next interval.
    writeCompletedFm(fm, true);
    delete fm.missed;
    plan.spawnNextIso = nextIso;
    const srcId = readId(fm.id);
    // 0.653.24 (review (o) r7 M4): keep-each (complete) mode too — the same
    // occurrence ticked on two devices before sync spawned two open copies
    // with random ids. When the next due comes from the due (not from the
    // completion time), the copy's id and creation time are fixed by the
    // source and the due, so both devices write one file.
    // 0.653.31 (review (o) r9 M1): every source has ONE successor, so its id is
    // fixed by the source alone (successorId) — also for a "when done" rule
    // and a task without a due, whose next due differs per device (they got
    // random ids: two open copies after sync).
    if (srcId) {
      // 0.653.25 (review (o) r8 M4): created — interval mode matches the sweep
      // (the window's end); otherwise the start of the day it was ticked
      // (rec.next(oldDue) put a late tick's copy weeks back in the tree, an
      // on-time one in the future).
      const day = new Date(now); day.setHours(0, 0, 0, 0);
      const fromDue = rec.anchor !== "completion" && Number.isFinite(oldDue);
      plan.spawnFixed = { id: successorId(srcId), createdMs: mode === "interval" && fromDue ? rec.next(oldDue) : day.getTime() };
    }
  } else {
    // rollForward / archive: the same note moves to the next date, with its
    // month-end day (0.653.12). Only here: the finished note of the modes above
    // keeps its own (0.653.36, review (o) r11 M1: it was replaced by the next
    // one's, so untick + tick moved a "31st" task to the 30th for good); the
    // spawned copy works out its own (spawnNextOccurrence).
    const dayBefore = fm[REPEAT_DAY_KEY];
    stampRepeatDay(fm, anchorDay, next);
    delete fm[REOPENED_KEY];
    fm.due = nextIso;
    // Not completed — but an explicit `completed: false` (the to-do marker the
    // kanban Status board and Focus write) stays, or the task would drop out of
    // the board's To do column on the next refresh.
    if (fm.completed !== false) delete fm.completed;
    plan.rolledTo = nextIso;
    plan.archive = mode === "archive";
    // On today's Focus list — or a leftover from an earlier day's list — it's
    // done for today: stamp it, so it shows under Done and leaves the banner.
    const today = dayKey(now);
    const on = normFocusDate(fm[FOCUS_DATE_KEY]);
    if (on && on <= today) {
      fm[FOCUS_DONE_KEY] = today;
      // 0.653.25 (review (o) r8 M1): what a Focus untick reverses.
      if (dueBefore != null) fm[FOCUS_ROLLED_KEY] = { from: dueBefore, to: nextIso, ...(dayBefore != null ? { day: dayBefore } : {}) };
      else delete fm[FOCUS_ROLLED_KEY];
    }
  }
  return plan;
}

/** Un-complete inside a processFrontMatter callback. It stays a task
 *  (`completed: false`, as Focus and the board's To do column write it): with the
 *  key gone, a note that was a task only by that key stopped being one. No longer
 *  missed (0.653.17) or failed either. */
export function applyUncompleteFm(fm: Record<string, unknown>, now: number = Date.now()): void {
  delete fm[FOCUS_DONE_KEY];
  if (fm.completed !== true) return;
  fm.completed = false;
  delete fm.completedAt;
  const failed = fm.outcome === "failed";
  if (fm.missed === true || failed || fm[AUTO_DONE_KEY] === true) fm[REOPENED_KEY] = true;
  delete fm[AUTO_DONE_KEY];
  delete fm.missed;
  delete fm.missedAt;
  if (failed) {
    delete fm.outcome;
    delete fm.failedAt;
    fmRemoveTag(fm, "failed");
  }
  // The user's own tick, taken back when the sweep would close the task again. An
  // interval series goes on without this one, so there its next one stays (0.665.5).
  const windowEnd = intervalWindowEnd(fm);
  if (sweepVerdict(fm, now) || (windowEnd != null && now >= windowEnd && fm[REOPENED_KEY] == null)) fm[REOPENED_KEY] = windowEnd != null ? true : "late";
}

/** When the sweep calls this occurrence missed: the end of its interval. Null =
 *  not a "new one every interval" task with a due. */
export function intervalWindowEnd(fm: Record<string, unknown>): number | null {
  const due = dueMsOf(fm.due);
  if (due == null || parseRepeatMode(fm.repeatMode) !== "interval") return null;
  const { rec } = recurrenceFor(fm.repeat as string | undefined, fm, due);
  return rec ? rec.next(due) : null;
}

/** 0.665.3: what the sweep should do by itself to a task whose due has passed.
 *  Asked of the cache to pick the notes, and again of the file inside the write
 *  (its due, or the option itself, may have changed a moment before).
 *  "fail": 0.305.0, a one-off with "Mark as failed if overdue"; it wins over
 *  "resolve" (0.140.0, "Auto-complete after").
 *  "miss": 0.687.0 (RL-1), the same option on a repeating task: this time is
 *  closed as missed and the next one is made. The interval mode also does that
 *  by itself when the next one starts (intervalWindowEnd).
 *  0.546.2: all count from the DEADLINE, the end of the day for a bare date. */
export function sweepVerdict(fm: Record<string, unknown>, now: number): "fail" | "miss" | "resolve" | null {
  if (fm.completed === true || fm[REOPENED_KEY] != null) return null;
  const due = dueMsOf(fm.due);
  if (due == null) return null;
  const deadline = dueDeadlineMs(due, fm.due);
  if (fm.failIfOverdue === true) {
    const { rec } = recurrenceFor(fm.repeat as string | undefined, fm, due);
    if (now > deadline + failGraceMs(fm.failAfter, rec, due)) return rec ? "miss" : "fail";
  }
  const grace = parseDuration(fm.autoDoneAfter as string | undefined);
  return grace != null && now >= deadline + grace ? "resolve" : null;
}

/** Complete a task the way ticking it would, marked as the sweep's doing. */
export function applyAutoDoneFm(fm: Record<string, unknown>, now: number): CompletionPlan {
  const plan = applyCompleteFm(fm, now);
  if (fm.completed === true) fm[AUTO_DONE_KEY] = true;
  const rolled = fm[FOCUS_ROLLED_KEY];
  if (plan.rolledTo != null && rolled && typeof rolled === "object") fm[FOCUS_ROLLED_KEY] = { ...rolled, auto: true };
  return plan;
}

/** 0.687.0 (RL-1): close this time of a repeating task as missed. A mode that
 *  keeps each one: the note stays, done and flagged, and the caller makes the
 *  next. A rolling one: the note moves to its next date and the caller files a
 *  copy flagged as missed in the archive, or the miss would leave no trace.
 *  `before`: to put it back when that copy can't be written. */
export function applyMissFm(fm: Record<string, unknown>, now: number): { plan: CompletionPlan; before: Record<string, unknown> } {
  const before = Object.fromEntries(MISS_KEYS.map((k) => [k, fm[k]]));
  const plan = applyCompleteFm(fm, now);
  if (plan.rolledTo != null) {
    plan.archive = true;
    for (const k of [FOCUS_DONE_KEY, FOCUS_ROLLED_KEY]) if (before[k] === undefined) delete fm[k]; else fm[k] = before[k]; // not done today
  } else {
    delete fm.completedAt;
    fm.missed = true;
    fm.missedAt = new Date(now).toISOString();
  }
  return { plan, before };
}
/** What applyMissFm can change. */
const MISS_KEYS = ["due", "completed", "completedAt", "missed", "missedAt", REPEAT_DAY_KEY, REOPENED_KEY, AUTO_DONE_KEY, FOCUS_DONE_KEY, FOCUS_ROLLED_KEY];
/** Take a miss back (its copy couldn't be written), so the next sweep retries.
 *  Not once the task has changed again. */
export function revertMissFm(fm: Record<string, unknown>, plan: CompletionPlan, before: Record<string, unknown>): void {
  if (plan.rolledTo != null ? String((fm as { due?: string }).due ?? "") !== plan.rolledTo : fm.missed !== true) return;
  for (const k of MISS_KEYS) if (before[k] === undefined) delete fm[k]; else fm[k] = before[k];
}

/** 0.305.0: the sweep's auto-FAIL of a one-off task past its due: done, tagged
 *  "failed" and stamped, so the missed deadline is on the record. */
export function applyFailFm(fm: Record<string, unknown>, now: number): void {
  writeCompletedFm(fm, true);
  fmAddTag(fm, "failed");
  fm.outcome = "failed";
  fm.failedAt = new Date(now).toISOString();
}
