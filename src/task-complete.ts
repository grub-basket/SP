import type { App, TFile } from "obsidian";
import { spawnNextOccurrence, archiveOccurrenceSnapshot, retractOccurrences, ownId, retractedCreated, type RetractResult } from "./recurrence-spawn";
import { carryChildren, uncarryChildren } from "./repeat-children";
import { notify } from "./notify";
import { inSecureFolder } from "./secure-write-guard";
import { applyAutoDoneFm, applyCompleteFm, applyMissFm, applyUncompleteFm, revertMissFm, sweepVerdict, type CompletionPlan } from "./task-complete-fm";
import { dueMsOf } from "./due-warmth";
import { successorId, AUTO_DONE_KEY } from "./recurrence";
import { writeOwnProps } from "./own-props-write";

/** 0.653.17: does the file's `due` still match the due a list row showed? */
export function sameDue(raw: unknown, shownMs: number | null): boolean {
  return dueMsOf(raw) === shownMs;
}

export { dueMsOf };

/** 0.653.34 (review (o) r10 M1): the due the surface is showing right now
 *  (it draws from the metadata cache). A completion passes it to the write,
 *  which refuses when the FILE has moved on: a roll-forward task stays not
 *  completed after a roll, so a double click (the second lands after the
 *  first write but before the cache catches up) or a stale selection rolled
 *  it a second time, skipping an occurrence. */
export function shownDueMs(app: App, file: TFile): number | null | undefined {
  // Not parsed yet (a note made a moment ago): nothing was shown to compare.
  const fm = app.metadataCache.getFileCache(file)?.frontmatter;
  return fm ? dueMsOf(fm.due) : undefined;
}

export const STALE_TASK_MESSAGE = "That task changed since it was shown (it was completed or moved on elsewhere), so nothing was changed.";

export { applyCompleteFm, applyUncompleteFm, type CompletionPlan, type RetractResult };

/** 0.665.1: the copies of one task are made and taken back one step at a time. An
 *  untick while the tick's copy was still being written found none to take back. */
const turns = new Map<string, Promise<unknown>>();
function inTurn<T>(file: TFile, fn: () => Promise<T>): Promise<T> {
  const key = file.path;
  const run = (turns.get(key) ?? Promise.resolve()).then(fn, fn);
  turns.set(key, run);
  const done = (): void => { if (turns.get(key) === run) turns.delete(key); };
  run.then(done, done);
  return run;
}

/** A "when done" task ticked twice in a day moves to the due it already had. */
const keptDue = (plan: CompletionPlan): boolean => plan.rolledTo != null && plan.rolledTo === plan.dueBefore;

/** After the write: spawn the next occurrence and/or file the archive snapshot.
 *  Returns the spawned note (null if none / it failed — spawnNextOccurrence logs). */
export function finishCompletion(app: App, file: TFile, plan: CompletionPlan, mintId: () => string): Promise<TFile | null> {
  return inTurn(file, async () => {
    const { spawned } = await makeCopies(app, file, plan, mintId);
    if (plan.spawnNextIso && !spawned && !inSecureFolder(file.path)) notify("The task is done, but its next occurrence couldn't be created. Untick it and tick it again to retry.", { kind: "error" });
    return spawned;
  });
}
async function makeCopies(app: App, file: TFile, plan: CompletionPlan, mintId: () => string, missedMs?: number): Promise<{ spawned: TFile | null; archived: TFile | null }> {
  let spawned: TFile | null = null, archived: TFile | null = null;
  if (plan.spawnNextIso) {
    const fx = plan.spawnFixed; // 0.653.20 (review (o) r6 M2): same file the sweep would write
    spawned = await spawnNextOccurrence(app, file, plan.spawnNextIso, fx ? () => fx.id : mintId, fx ? { createdMs: fx.createdMs } : undefined);
  }
  if (plan.archive) archived = await archiveOccurrenceSnapshot(app, file, plan.dueBefore, mintId, missedMs, keptDue(plan) ? (plan.again ??= {}) : undefined);
  // 0.687.1 (RL-2): the notes under it. A miss that will be put back (no copy) leaves them.
  // (With a next one, spawnNextOccurrence moved them.)
  if (plan.children && plan.rolledTo != null && (archived || missedMs == null)) {
    const id = await ownId(app, file);
    if (id) await carryChildren(app, file, id, { rule: plan.children, dueBefore: plan.dueBefore, dueNext: plan.rolledTo, to: null });
  }
  return { spawned, archived };
}

/** The sweep's "Auto-complete after" for one task. When its next occurrence can't
 *  be written it's opened again, so the next sweep retries (0.665.3; the series
 *  just stopped), as missOccurrence does. */
export async function autoCompleteFile(app: App, file: TFile, now: number, mintId: () => string): Promise<void> {
  let plan = null as CompletionPlan | null;
  await writeOwnProps(app, file, (fm: Record<string, unknown>) => {
    if (sweepVerdict(fm, now) === "resolve") plan = applyAutoDoneFm(fm, now);
  });
  const did = plan as CompletionPlan | null;
  if (!did) return;
  const { spawned } = await inTurn(file, () => makeCopies(app, file, did, mintId));
  if (!did.spawnNextIso || spawned || inSecureFolder(file.path)) return;
  await writeOwnProps(app, file, (fm: Record<string, unknown>) => {
    if (fm[AUTO_DONE_KEY] !== true) return; // reopened or redone meanwhile
    fm.completed = false; delete fm.completedAt; delete fm[AUTO_DONE_KEY];
  });
  throw new Error("couldn't create the next occurrence");
}

/** 0.687.0 (RL-1): the sweep's "Mark as failed if overdue" for a repeating task.
 *  False = nothing to do (done or rescheduled meanwhile). */
export async function missRepeatingFile(app: App, file: TFile, now: number, mintId: () => string): Promise<boolean> {
  if (inSecureFolder(file.path)) return false; // no plain copy is ever made there
  let did = null as ReturnType<typeof applyMissFm> | null;
  await writeOwnProps(app, file, (fm: Record<string, unknown>) => {
    if (sweepVerdict(fm, now) === "miss") did = applyMissFm(fm, now);
  });
  const miss = did as ReturnType<typeof applyMissFm> | null;
  if (!miss) return false;
  const { plan, before } = miss;
  const made = await inTurn(file, () => makeCopies(app, file, plan, mintId, now));
  if (made.spawned || made.archived) return true;
  await writeOwnProps(app, file, (fm: Record<string, unknown>) => revertMissFm(fm, plan, before));
  throw new Error(plan.archive ? "couldn't file the missed one in the archive" : "couldn't create the next occurrence");
}

/** 0.653.10 (review (o) H1): reverse the I/O half of a completion — for the
 *  undo of a completion that had `plan`. Takes back the spawned occurrence
 *  and/or the archive snapshot (untouched ones only; see retractOccurrences).
 *  `spare`: the notes undone in the same step, which were there before it. */
export async function undoCompletionCopies(app: App, file: TFile, plan: CompletionPlan | null, spare?: ReadonlySet<string>): Promise<RetractResult> {
  if (!plan || (!plan.spawnNextIso && !plan.archive && !plan.children)) return { removedDues: [], removedSnapshots: 0, kept: 0 };
  const res = await inTurn(file, async () => {
    const id = plan.children && plan.rolledTo != null ? await ownId(app, file) : null;
    if (id) await uncarryChildren(app, file, id, plan.dueBefore ?? "");
    return retractOccurrences(app, file, { spawn: !!plan.spawnNextIso, spare, archiveDue: plan.archive ? plan.dueBefore : false, again: keptDue(plan) ? (plan.again ??= { last: true }) : undefined });
  });
  reportKept(res);
  return res;
}

/** 0.653.10 (review (o) H1): after a task was UN-completed — take back the
 *  open next occurrence its completion spawned. Returns what was removed, so
 *  an undo of the un-complete can re-spawn it (respawnOccurrences). */
export async function afterUncomplete(app: App, file: TFile, spare?: ReadonlySet<string>): Promise<RetractResult> {
  const res = await inTurn(file, () => retractOccurrences(app, file, { spawn: true, spare }));
  reportKept(res);
  return res;
}

/** Re-create occurrences an un-complete took back (its undo / a redo of the
 *  completion). spawnNextOccurrence is idempotent per due. */
export async function respawnOccurrences(app: App, file: TFile, dues: readonly string[], mintId: () => string): Promise<void> {
  // 0.653.24 (review (o) r7 M4): the fixed id for that source and due, as the
  // tick and the sweep use (it minted a fresh one, so the re-made copy could
  // twin with another device's).
  const srcId = await ownId(app, file); // from disk: the cache may lag
  for (const d of dues) {
    if (!d) continue;
    if (srcId) {
      const id = successorId(srcId); // 0.653.31: as the tick and the sweep
      // 0.653.25 (review (o) r8 M4): the removed copy's own created time, so the
      // re-made copy matches the one the tick (or another device) wrote.
      const created = retractedCreated.get(`${srcId}|${d}`);
      await spawnNextOccurrence(app, file, d, () => id, created != null ? { createdMs: created } : undefined);
    } else await spawnNextOccurrence(app, file, d, mintId);
  }
}

function reportKept(res: RetractResult): void {
  if (res.kept > 0) notify(`The next occurrence was kept: it has been edited or has notes under it. Delete it yourself if it isn't wanted.`, { kind: "info" });
}

/** Complete one task (no toggle) — the bulk "Complete" in the All-notes index. */
export async function completeTaskFile(
  app: App, file: TFile, mintId: () => string,
  /** 0.653.34 (review (o) r10 M1): the due the row showed (shownDueMs). */
  shownDue?: number | null,
): Promise<CompletionPlan | "stale"> {
  let plan = null as CompletionPlan | null;
  let stale = false;
  await writeOwnProps(app, file, (fm: Record<string, unknown>) => {
    if (shownDue !== undefined && !sameDue(fm.due, shownDue)) { stale = true; return; }
    plan = applyCompleteFm(fm);
  });
  if (stale) return "stale";
  if (plan) await finishCompletion(app, file, plan, mintId);
  return plan ?? { dueBefore: null, rolledTo: null, spawnNextIso: null, archive: false, nextWhen: null };
}

/** Toggle one task's completion from a surface with no undo stack of its own
 *  (Tasks panel, Daily review): complete via applyCompleteFm + finishCompletion,
 *  or un-complete. Returns the plan when it completed, null when it un-completed. */
export async function toggleTaskFile(
  app: App, file: TFile, mintId: () => string,
  /** 0.653.10 (review (o) M4): the state the clicked checkbox SHOWED. When the
   *  file no longer matches (completed or reopened elsewhere since the list
   *  was drawn) nothing is written — flipping the file's CURRENT state would
   *  undo the other change — and the result says so (`stale`). */
  shownCompleted?: boolean,
  /** 0.653.17 (review (o) r4 M2): the due (ms, or null) the row SHOWED. A
   *  roll-forward task that rolled since stays not-completed, so comparing
   *  `completed` alone let an old row roll it a second time. */
  shownDueMs?: number | null,
): Promise<CompletionPlan | null | "stale"> {
  let plan = null as CompletionPlan | null; // assigned in the callback (keep TS from narrowing to null)
  let reopened = false;
  let stale = false;
  await writeOwnProps(app, file, (fm: Record<string, unknown>) => {
    if (shownCompleted !== undefined && (fm.completed === true) !== shownCompleted) { stale = true; return; }
    if (shownDueMs !== undefined && !sameDue(fm.due, shownDueMs)) { stale = true; return; }
    if (fm.completed === true) { applyUncompleteFm(fm); reopened = true; }
    else plan = applyCompleteFm(fm);
  });
  if (plan) await finishCompletion(app, file, plan, mintId);
  else if (reopened) await afterUncomplete(app, file); // 0.653.10 (review (o) H1)
  return stale ? "stale" : plan;
}
