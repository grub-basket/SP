/* Due picker for several notes, and hour / minute repeats on a date-only due
 * (0.653.40, phase 2 review (o) round 13 M1, M2). */
import { bulkDuePick, bulkPickIsEmpty, changePeople, changeTags } from "../../src/bulk-due";
import { nextDueValue, parseDueString } from "../../src/due-warmth";
import { parseRecurrence, runningOccurrenceStart } from "../../src/recurrence";
import { applyCompleteFm } from "../../src/task-complete-fm";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const A = "2026-12-12T09:00:00.000Z", ann = { id: "ann", name: "Ann" };
const pick = (n: number, r: object) => bulkDuePick(n, { iso: A, assignees: [], tags: [], ...r } as any, [], [], undefined);
__eq(pick(3, { assignees: [ann] }).iso, undefined, "several, date untouched: each keeps its own");
__eq(pick(3, { assignees: [ann] }).changes?.people, { add: [ann], remove: [] }, "the person still goes on all");
// 0.653.42 (review (o) r14 M1): only what was added or removed reaches each note.
{
  const bob = { id: "bobbob", name: "Bob" }, cy = { id: "cycycy", name: "Cy" }, ana = { id: "anaana", name: "Ana" };
  const link = (a: { id: string; name: string }) => `[[F/_authors/${a.name}-${a.id}.md|${a.name}]]`;
  const b = bulkDuePick(3, { iso: null, assignees: [bob, ana], tags: ["task", "urgent"] }, ["task", "home"], [bob], undefined);
  __eq([b.tags, b.assignees], [undefined, null], "several: no whole list is handed over");
  __eq(changeTags(["task", "home"], b.changes!.tags!), ["task", "urgent"], "#1: added and removed");
  __eq(changeTags(["task", "work", "clientX"], b.changes!.tags!), ["task", "work", "clientX", "urgent"], "#2 keeps its own tags");
  __eq(changeTags("#work, Home", b.changes!.tags!), ["work", "urgent"], "tags as plain text; case doesn't matter");
  __eq(changeTags(undefined, b.changes!.tags!), ["urgent"], "no tags yet");
  __eq(changeTags(["URGENT"], b.changes!.tags!), ["URGENT"], "already there: not twice");
  __eq(changePeople([link(cy)], b.changes!.people!, link), [link(cy), link(ana)], "#2 keeps its own person");
  __eq(changePeople(undefined, b.changes!.people!, link), [link(ana)], "#3 gets only the new one, not #1's");
  __eq(changePeople(link(ana), b.changes!.people!, link), [link(ana)], "already on it");
  const off = bulkDuePick(2, { iso: null, assignees: [], tags: ["task"] }, ["task"], [bob], undefined);
  __eq([changePeople([link(cy), link(bob)], off.changes!.people!, link), off.changes!.tags], [[link(cy)], undefined], "taking Bob off takes only Bob off");
  __eq([bulkPickIsEmpty(pick(3, {})), bulkPickIsEmpty(b), bulkPickIsEmpty(pick(3, { iso: null, dueTouched: true })), bulkPickIsEmpty(pick(1, {}))], [true, false, false, false], "nothing changed is known as such");
}
__eq(pick(3, { iso: null }).iso, undefined, "several, #1 has no date: nobody loses theirs");
__eq(pick(3, { iso: null, dueTouched: true }).iso, null, "Clear then Set clears all");
__eq(pick(3, { dueTouched: true }).iso, A, "a date set here goes on all, even #1's own");
__eq([pick(1, {}).iso, pick(1, { iso: null }).iso], [A, null], "one note: what the picker shows");

// A day-long "every 2 hours" interval task with a bare date, replayed as the sweep does it.
const day = "2026-12-11", at = (h: number, m = 0) => new Date(2026, 11, 11, h, m).getTime();
const replay = (rule: string): { made: number; due: string } => {
  const rec = parseRecurrence(rule)!;
  let due: string = day, made = 0;
  for (let t = at(7); t <= at(17); t += 5 * 60_000) {
    const ms = parseDueString(due);
    if (t < rec.next(ms)) continue;
    due = nextDueValue(due, runningOccurrenceStart(rec, rec.next(ms), t), rec.timed); made++;
  }
  return { made, due };
};
__eq(replay("every 2 hours"), { made: 6, due: new Date(at(16)).toISOString() }, "one per window, not one per sweep");
__eq(replay("daily"), { made: 0, due: day }, "a daily one waits for the day to end");
for (const [rule, timed] of [["hourly", true], ["every 2 hours", true], ["every 90 min", true], ["daily", false], ["weekly", false], ["every month", false]] as const)
  __eq(!!parseRecurrence(rule)!.timed, timed, `${rule}: ${timed ? "needs" : "doesn't need"} a time`);
__eq([nextDueValue(day, at(0) + 86_400_000), nextDueValue(day, at(14), true)], ["2026-12-12", new Date(at(14)).toISOString()], "date-only stays date-only unless the rule is timed");
{
  const fm: Record<string, unknown> = { id: "t1", due: day, repeat: "every 2 hours" };
  applyCompleteFm(fm, at(13));
  __eq(fm.due, new Date(at(14)).toISOString(), "ticking a rolling one moves it to the next slot");
}
