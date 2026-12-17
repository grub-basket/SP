/* Due picker for several notes, and hour / minute repeats on a date-only due
 * (0.653.40, phase 2 review (o) round 13 M1, M2). */
import { applyDuePick, changedRecur, duePickChanges, noPickChanges, changePeople, changeTags, pickerLists } from "../../src/bulk-due";
import { nextDueValue, parseDueString } from "../../src/due-warmth";
import { parseRecurrence, runningOccurrenceStart } from "../../src/recurrence";
import { applyCompleteFm } from "../../src/task-complete-fm";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const A = "2026-12-12T09:00:00.000Z", ann = { id: "ann", name: "Ann" };
const pick = (_n: number, r: object) => duePickChanges({ iso: A, assignees: [], tags: [], ...r } as any, [], [], undefined);
__eq(pick(3, { assignees: [ann] }).iso, undefined, "several, date untouched: each keeps its own");
__eq(pick(3, { assignees: [ann] }).people, { add: [ann], remove: [] }, "the person still goes on all");
// 0.653.42 (review (o) r14 M1): only what was added or removed reaches each note.
{
  const bob = { id: "bobbob", name: "Bob" }, cy = { id: "cycycy", name: "Cy" }, ana = { id: "anaana", name: "Ana" };
  const link = (a: { id: string; name: string }) => `[[F/_authors/${a.name}-${a.id}.md|${a.name}]]`;
  const b = duePickChanges({ iso: null, assignees: [bob, ana], tags: ["task", "urgent"] }, ["task", "home"], [bob], undefined);
  __eq(changeTags(["task", "home"], b.tags!), ["task", "urgent"], "#1: added and removed");
  __eq(changeTags(["task", "work", "clientX"], b.tags!), ["task", "work", "clientX", "urgent"], "#2 keeps its own tags");
  __eq(changeTags("#work, Home", b.tags!), ["work", "urgent"], "tags as plain text; case doesn't matter");
  __eq(changeTags(undefined, b.tags!), ["urgent"], "no tags yet");
  __eq(changeTags(["URGENT"], b.tags!), ["URGENT"], "already there: not twice");
  __eq(changePeople([link(cy)], b.people!, link), [link(cy), link(ana)], "#2 keeps its own person");
  __eq(changePeople(undefined, b.people!, link), [link(ana)], "#3 gets only the new one, not #1's");
  __eq(changePeople(link(ana), b.people!, link), [link(ana)], "already on it");
  const off = duePickChanges({ iso: null, assignees: [], tags: ["task"] }, ["task"], [bob], undefined);
  __eq([changePeople([link(cy), link(bob)], off.people!, link), off.tags], [[link(cy)], undefined], "taking Bob off takes only Bob off");
  __eq([noPickChanges(pick(3, {})), noPickChanges(b), noPickChanges(pick(3, { iso: null, dueTouched: true })), noPickChanges(pick(1, {}))], [true, false, false, true], "nothing changed is known as such");
}
__eq(pick(3, { iso: null }).iso, undefined, "several, #1 has no date: nobody loses theirs");
__eq(pick(3, { iso: null, dueTouched: true }).iso, null, "Clear then Set clears all");
__eq(pick(3, { dueTouched: true }).iso, A, "a date set here goes on all, even #1's own");
__eq([pick(1, {}).iso, pick(1, { iso: null }).iso], [undefined, undefined], "one note: an untouched date isn't written either");
// 0.665.2: one note that changed while the picker was open (L117, L172).
{
  const link = (a: { id: string; name: string }) => `[[F/_authors/${a.name}-${a.id}.md|${a.name}]]`;
  const shown = { repeat: "daily", repeatMode: "rollForward", autoDoneAfter: "", remindEvery: "", failIfOverdue: false };
  const write = (now: Record<string, unknown>, r: object, rec: object = shown, own: any[] = []) => {
    const fm = { ...now };
    applyDuePick(fm, duePickChanges({ iso: "2026-12-10", assignees: own, tags: ["task"], ...r, ...changedRecur(shown, rec as any) } as any, ["task"], own, undefined), link, "[[me]]");
    return fm;
  };
  const rolled = { due: "2026-12-11", repeat: "weekly", tags: ["task", "new"], assignedTo: [link(ann)], completed: false };
  __eq(write(rolled, { tags: ["task", "urgent"] }), { ...rolled, tags: ["task", "new", "urgent"] }, "a tag added: the roll, the rule, the other tag and the person stay");
  __eq(write(rolled, { iso: "2026-12-20", dueTouched: true }).due, "2026-12-20", "a date set here wins");
  const cy = { id: "cycycy", name: "Cy" };
  __eq(write({ due: "2026-12-10" }, { assignees: [cy] }), { due: "2026-12-10", assignedTo: [link(cy)], task: true, assignedBy: "[[me]]" }, "a person makes it a task");
  const c = (o: object) => changedRecur(shown, { ...shown, ...o });
  __eq([c({}), c({ repeatMode: "archive" }), c({ repeat: "weekly" }), c({ repeat: "" })],
    [{}, { repeatMode: "archive" }, { repeatMode: "rollForward", repeat: "weekly" }, { repeatMode: "", repeat: "" }], "repeat: only what changed, the mode with its rule");
  __eq(write({ repeat: "daily", repeatMode: "archive", due: "x" }, {}, { ...shown, repeat: "" }), { due: "x" }, "rule taken off: its mode goes too");
  __eq(write({ failIfOverdue: true }, {}, { ...shown, remindEvery: "2h" }), { failIfOverdue: true, remindEvery: "2h", task: true }, "an untouched checkbox isn't written");
  __eq([write({}, {}, { ...shown, failAfter: "6h" }), write({ failAfter: "6h", due: "x" }, {}, { ...shown, failAfter: "" })], [{ failAfter: "6h", task: true }, { due: "x" }], "Fail after: written, and cleared when emptied");
}

// 0.696.0 (T3120): several notes, opened with what they share.
{
  const link = (a: { id: string; name: string }) => `[[F/_authors/${a.name}-${a.id}.md|${a.name}]]`;
  const bob = { id: "bobbob", name: "Bob" }, cy = { id: "cycycy", name: "Cy" };
  const notes: Record<string, unknown>[] = [
    { tags: ["task", "Home", "home"], assignedTo: [link(bob), link(cy)] },
    { tags: "#task, work", assignedTo: link(cy) },
    { tags: ["home", "task"], assignedTo: [link(cy)] },
  ];
  const l = pickerLists(notes);
  __eq(l, { tags: ["task"], someTags: ["Home", "work"], people: [cy], somePeople: [bob] }, "what all have, and what some have");
  __eq(pickerLists([notes[0]]), { tags: ["task", "Home"], someTags: [], people: [bob, cy], somePeople: [] }, "one note: nothing is on only some");
  __eq(pickerLists([notes[0], null]), { tags: [], someTags: ["task", "Home"], people: [], somePeople: [bob, cy] }, "a note with nothing yet");
  const run = (r: object, color: string | null | undefined = undefined) => {
    const c = duePickChanges({ iso: null, assignees: l.people, tags: l.tags, ...r }, l.tags, l.people, color);
    return notes.map((n) => { const m = structuredClone(n); applyDuePick(m, c, link, null); return m; });
  };
  __eq(run({ tags: ["task", "Home"] }).map((m) => m.tags), [["task", "Home", "home"], ["task", "work", "Home"], ["home", "task"]], "a tag #1 has goes on the others");
  __eq(run({ assignees: [cy, bob] }).map((m) => (m.assignedTo as string[]).length), [2, 2, 2], "so does a person");
  __eq(run({ tagsOff: ["Home"], assigneesOff: [bob] }).map((m) => [m.tags, m.assignedTo]),
    [[["task"], [link(cy)]], [["task", "work"], [link(cy)]], [["task"], [link(cy)]]], "taken off everywhere; the rest stays");
  __eq(run({}).map((m, i) => JSON.stringify(m) === JSON.stringify(notes[i])), [true, true, true], "untouched: nothing written");
  __eq([undefined, null, "#f00"].map((color) => duePickChanges({ iso: null, assignees: [], color }, [], [], undefined).color), [undefined, null, "#f00"], "mixed colors: kept, cleared, set");
}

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
