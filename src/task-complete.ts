import type { App, TFile } from "obsidian";
import { spawnNextOccurrence, archiveOccurrenceSnapshot, retractOccurrences, ownId, retractedCreated, type RetractResult } from "./recurrence-spawn";
import { notify } from "./notify";
import { applyCompleteFm, applyUncompleteFm, type CompletionPlan } from "./task-complete-fm";
import { parseDueString } from "./due-warmth";
import { successorId } from "./recurrence";

/** 0.653.17: does the file's `due` still match the due a list row showed? */
export function sameDue(raw: unknown, shownMs: number | null): boolean {
  return dueMsOf(raw) === shownMs;
}

/** A `due` value as epoch ms, read as task-collect reads it: a raw epoch
 *  number as-is, else parsed. */
export function dueMsOf(raw: unknown): number | null {
  const t = typeof raw === "number" ? (Number.isFinite(raw) && raw >= 1e11 ? raw : NaN)
    : raw != null && String(raw).trim() ? parseDueString(String(raw)) : NaN;
  return Number.isFinite(t) ? t : null;
}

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

/** After the write: spawn the next occurrence and/or file the archive snapshot.
 *  Returns the spawned note (null if none / it failed — spawnNextOccurrence logs). */
export async function finishCompletion(app: App, file: TFile, plan: CompletionPlan, mintId: () => string): Promise<TFile | null> {
  let spawned: TFile | null = null;
  if (plan.spawnNextIso) {
    const fx = plan.spawnFixed; // 0.653.20 (review (o) r6 M2): same file the sweep would write
    spawned = await spawnNextOccurrence(app, file, plan.spawnNextIso, fx ? () => fx.id : mintId, fx ? { createdMs: fx.createdMs } : undefined);
  }
  if (plan.archive) await archiveOccurrenceSnapshot(app, file, plan.dueBefore, mintId);
  return spawned;
}

/** 0.653.10 (review (o) H1): reverse the I/O half of a completion — for the
 *  undo of a completion that had `plan`. Takes back the spawned occurrence
 *  and/or the archive snapshot (untouched ones only; see retractOccurrences). */
export async function undoCompletionCopies(app: App, file: TFile, plan: CompletionPlan | null): Promise<RetractResult> {
  if (!plan || (!plan.spawnNextIso && !plan.archive)) return { removedDues: [], removedSnapshots: 0, kept: 0 };
  const res = await retractOccurrences(app, file, { spawn: !!plan.spawnNextIso, archiveDue: plan.archive ? plan.dueBefore : false });
  reportKept(res);
  return res;
}

/** 0.653.10 (review (o) H1): after a task was UN-completed — take back the
 *  open next occurrence its completion spawned. Returns what was removed, so
 *  an undo of the un-complete can re-spawn it (respawnOccurrences). */
export async function afterUncomplete(app: App, file: TFile, spare?: ReadonlySet<string>): Promise<RetractResult> {
  const res = await retractOccurrences(app, file, { spawn: true, spare });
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
  await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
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
  await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
    if (shownCompleted !== undefined && (fm.completed === true) !== shownCompleted) { stale = true; return; }
    if (shownDueMs !== undefined && !sameDue(fm.due, shownDueMs)) { stale = true; return; }
    if (fm.completed === true) { applyUncompleteFm(fm); reopened = true; }
    else plan = applyCompleteFm(fm);
  });
  if (plan) await finishCompletion(app, file, plan, mintId);
  else if (reopened) await afterUncomplete(app, file); // 0.653.10 (review (o) H1)
  return stale ? "stale" : plan;
}
