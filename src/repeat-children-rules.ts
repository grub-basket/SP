import { readId } from "./id-service";
import { fmHasTag, fmAddTag } from "./types";
import { applyUncompleteFm } from "./task-complete-fm";
import { REOPENED_KEY, AUTO_DONE_KEY } from "./recurrence";
import { FOCUS_DONE_KEY } from "./focus-time";
import { dueMsOf, isBareDateDue, nextDueValue } from "./due-warmth";
import { snapKeys, type FmSnap } from "./fm-undo";

/* 0.687.1 (RL-2): what the notes under a repeating task do when it repeats. Set
 * per task, in `repeatChildren`: a list of the words below. Nothing set = they
 * stay where they are, untouched. The file half is repeat-children.ts. */

export const REPEAT_CHILDREN_KEY = "repeatChildren";
export interface ChildRule {
  /** Which of the notes right under it move to the next one (with all under them). */
  open: boolean; done: boolean; notes: boolean;
  /** Finished tasks under it are opened again for the next time. */
  reopen: boolean;
}
export function parseChildRule(v: unknown): ChildRule {
  const on = new Set((Array.isArray(v) ? v.map(String) : String((v ?? "") as string).split(",")).map((s) => s.trim().toLowerCase()));
  return { open: on.has("open"), done: on.has("done"), notes: on.has("notes"), reopen: on.has("reopen") };
}
export function formatChildRule(r: ChildRule): string {
  return (["open", "done", "notes", "reopen"] as const).filter((k) => r[k]).join(", ");
}

/** In words, for the due window. `keepsEach`: the next one is a new note. */
export function describeChildRule(r: ChildRule, keepsEach: boolean): string {
  const again = "Finished tasks are opened again, with their due dates moved on by as much.";
  if (!keepsEach) return r.reopen ? `${again} Everything stays under this note.` : "Everything stays under this note, as it is.";
  const go = [r.open && "unfinished tasks", r.done && "finished tasks", r.notes && "other notes"].filter((x): x is string => !!x);
  if (go.length === 0) return "They stay with the finished one.";
  const list = go.length > 1 ? `${go.slice(0, -1).join(", ")} and ${go[go.length - 1]}` : go[0];
  return `${list[0].toUpperCase()}${list.slice(1)} move to the next one, with everything under them. ${go.length < 3 ? "The rest stays with the finished one. " : ""}${r.reopen ? again.replace("Finished tasks", "Finished tasks that go along") : ""}`.trim();
}

const isTask = (fm: Record<string, unknown>): boolean => fmHasTag(fm, "task") || fm.task === true || fm.completed !== undefined;
/** A repeating task looks after itself and the notes under it. */
export const repeatsItself = (fm: Record<string, unknown>): boolean => !!fm.repeat;

/** Does this note, right under the task, move to the next one? A finished time of
 *  another repeating task is history and stays. */
export function childMoves(r: ChildRule, fm: Record<string, unknown>): boolean {
  if (!isTask(fm)) return r.notes;
  return fm.completed === true ? r.done && !repeatsItself(fm) : r.open;
}

/** On a note changed here: for which times of which task, and what it was, so that
 *  taking a tick back puts it back. The latest last: ticks are taken back one after
 *  the other, and each needs its own. */
export const CARRIED_KEY = "repeatCarried";
const CARRIED_MAX = 5;
interface Carried {
  from: string;
  /** Which time: the next one's id, or on a task that keeps its note the due it had. */
  step: string;
  /** It went from `from` to the note `step`. */ moved?: boolean;
  due?: string; was?: FmSnap;
  /** It was finished already when it moved. */ done?: boolean;
  /** 0.687.3: taken back, but finished since for that next time: when the task is
   *  ticked again it goes along as it is, not opened again. Which finish that was: done again since, it's a task like any other. */ back?: string;
}
const marksOf = (fm: Record<string, unknown> | null | undefined): Carried[] =>
  (Array.isArray(fm?.[CARRIED_KEY]) ? fm[CARRIED_KEY] as Carried[] : []).filter((c) => c && typeof c === "object" && c.from != null);
/** Was this the last thing done to the note here? */
export function carriedBy(fm: Record<string, unknown> | null | undefined, from: string, step: string): boolean {
  const c = marksOf(fm).pop();
  return !!c && c.back == null && isStep(c, from, step);
}
const finishOf = (fm: Record<string, unknown>): string => String((fm as { completedAt?: string }).completedAt ?? "");
const isStep = (c: Carried, from: string, step: string): boolean => String(c.from) === from && String(c.step ?? "") === step;
/** Finished for that next time already (Carried.back). */
export function finishedAhead(fm: Record<string, unknown>, from: string, step: string): boolean {
  return fm.completed === true && marksOf(fm).some((c) => c.back != null && c.back === finishOf(fm) && isStep(c, from, step));
}

const CHILD_KEYS = ["completed", "completedAt", "due", "missed", "missedAt", "outcome", "failedAt", REOPENED_KEY, AUTO_DONE_KEY, FOCUS_DONE_KEY];

/** A due moved on by as much as the repeating task's own: by whole days when it's
 *  days, so the time of day holds over a clock change. */
export function shiftDue(raw: unknown, from: unknown, to: unknown): string | null {
  const ms = dueMsOf(raw), a = dueMsOf(from), b = dueMsOf(to);
  if (ms == null || a == null || b == null) return null;
  const day = (t: number): number => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((day(b) - day(a)) / 86_400_000);
  if (days === 0 && isBareDateDue(raw)) return null;
  const d = new Date(ms);
  if (days !== 0) d.setDate(d.getDate() + days); else d.setTime(ms + b - a);
  return nextDueValue(raw, d.getTime());
}

export interface CarryStep { from: string; step: string; dueBefore: string | null; dueNext: string | null; /** it goes to the note `step` */ moves: boolean; reopen: boolean }
/** Move and/or reopen one note, inside its write. */
export function applyCarryFm(fm: Record<string, unknown>, s: CarryStep): void {
  const ahead = finishedAhead(fm, s.from, s.step), marks = marksOf(fm).filter((c) => c.back == null || !isStep(c, s.from, s.step));
  const reopen = s.reopen && fm.completed === true && !repeatsItself(fm) && !ahead;
  if (!reopen && !s.moves) return;
  const mark: Carried = { from: s.from, step: s.step };
  if (s.moves) { mark.moved = true; fm.parent = s.step; }
  if (reopen) {
    mark.was = Object.fromEntries(Object.entries(snapKeys(fm, CHILD_KEYS)).filter(([, v]) => v !== undefined));
    applyUncompleteFm(fm);
    delete fm[REOPENED_KEY]; // a new time: the sweep looks after it again
    const due = shiftDue(fm.due, s.dueBefore, s.dueNext);
    if (due) fm.due = due;
    if (fm.due != null) mark.due = String((fm as { due?: string }).due);
  }
  if (fm.completed === true && !ahead) mark.done = true;
  fm[CARRIED_KEY] = [...marks, mark].slice(-CARRIED_MAX);
}
/** Take that back, inside its write. A task worked on since (done again, another
 *  due) keeps that; a note moved elsewhere since stays there. */
export function revertCarryFm(fm: Record<string, unknown>, from: string, step: string): void {
  if (!carriedBy(fm, from, step)) return;
  const marks = marksOf(fm), c = marks.pop()!;
  if (fm.completed === true && !c.done) marks.unshift({ from, step, back: finishOf(fm) }); // in front: the last one is the move to take back next
  if (marks.length) fm[CARRIED_KEY] = marks; else delete fm[CARRIED_KEY];
  if (c.moved && readId(fm.parent) === step) fm.parent = from;
  if (!c.was || fm.completed === true || String((fm as { due?: string }).due ?? "") !== String(c.due ?? "")) return;
  for (const k of CHILD_KEYS) if (c.was[k] === undefined) delete fm[k]; else fm[k] = c.was[k];
  if (c.was.outcome === "failed") fmAddTag(fm, "failed");
}

/** Notes ticked together: the ones furthest down first, or a repeating task among
 *  them moves on before the tasks under it are done, and they'd be ticked for its
 *  next time. `parentKey` climbs one step from any note's key. */
export function childrenFirst<T>(items: readonly T[], key: (t: T) => string, parentKey: (key: string) => string | null | undefined): T[] {
  const depth = (t: T): number => {
    const seen = new Set<string>();
    for (let k: string | null | undefined = key(t); k && !seen.has(k); k = parentKey(k)) seen.add(k);
    return seen.size;
  };
  return items.map((t) => ({ t, d: depth(t) })).sort((a, b) => b.d - a.d).map((x) => x.t);
}
