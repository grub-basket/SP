import { parseRecurrence, nextDueOnComplete, parseRepeatMode, recurrenceFor, stampRepeatDay, runningOccurrenceStart, successorId, REPEAT_DAY_KEY } from "./recurrence";
import { readId } from "./id-service";
import { parseDueString, nextDueValue } from "./due-warmth";
import { writeCompletedFm } from "./types";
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
export function applyCompleteFm(fm: Record<string, unknown>, now = Date.now()): CompletionPlan {
  const dueBefore = fm.due != null ? String(fm.due) : null;
  const plan: CompletionPlan = { dueBefore, rolledTo: null, spawnNextIso: null, archive: false, nextWhen: null };
  // Already done → nothing to do. Without this, re-completing a finished
  // "keep each occurrence" task (bulk Complete over a selection, the timeline's
  // set-completion-date) spawned ANOTHER next occurrence every time.
  if (fm.completed === true) return plan;
  const oldDue = fm.due != null ? parseDueString(String(fm.due)) : NaN;
  const { rec, anchorDay } = recurrenceFor(fm.repeat as string | undefined, fm, Number.isFinite(oldDue) ? oldDue : null);
  if (!rec) { writeCompletedFm(fm, true); return plan; }
  const mode = parseRepeatMode(fm.repeatMode);
  // 0.653.17 (review (o) r4 M1): an interval task's next occurrence is the
  // one running now, not the first after now — re-ticking a missed Monday on
  // Tuesday morning spawned Wednesday, losing Tuesday's.
  const next = mode === "interval" && rec.anchor !== "completion" && Number.isFinite(oldDue)
    ? runningOccurrenceStart(rec, rec.next(oldDue), now)
    : nextDueOnComplete(rec, Number.isFinite(oldDue) ? oldDue : null, now);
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

/** Un-complete inside a processFrontMatter callback: the existing behaviour
 *  (drop `completed` / `completedAt`) plus the Focus "done today" stamp. */
export function applyUncompleteFm(fm: Record<string, unknown>): void {
  writeCompletedFm(fm, false);
  delete fm[FOCUS_DONE_KEY];
  // 0.653.17 (review (o) r4 M1): reopened is no longer missed. (The interval
  // sweep may still close a reopened PAST occurrence out again; since 0.653.19
  // spawnNextOccurrence then reuses the successor that exists, so no twin.)
  delete fm.missed;
  delete fm.missedAt;
}
