/* 0.665.0 (review lows, tasks): when the next occurrence of a repeat is due. */
import { parseRecurrence, nextDueOnComplete, runningOccurrenceStart, occurrencesBetween, recurrenceFor, setPickedDue } from "../../src/recurrence";
import { applyCompleteFm } from "../../src/task-complete-fm";
import { parseDueString } from "../../src/due-warmth";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
async function run(): Promise<void> {
  const at = (y: number, m: number, d: number, h = 0, mi = 0): number => new Date(y, m - 1, d, h, mi).getTime();
  const roll = (fm: Record<string, unknown>, now: number, doneAt?: number): string => { const p = applyCompleteFm(fm, now, doneAt); return String(p.spawnNextIso ?? p.rolledTo); };
  const now = at(2026, 12, 10, 8);
  // L91 / L134 (user decision 2026-12-13): today's occurrence hasn't happened yet.
  for (const repeatMode of ["rollForward", "complete", "archive", "interval"]) __eq(roll({ due: "2026-12-09", repeat: "daily", repeatMode }, now), "2026-12-10", `${repeatMode}: yesterday's daily task done this morning is next due today`);
  __eq(roll({ due: "2026-12-10", repeat: "daily" }, now), "2026-12-11", "today's done today: tomorrow");
  __eq(roll({ due: "2026-12-12", repeat: "daily" }, now), "2026-12-13", "done early: the day after its due");
  __eq(roll({ due: "2026-12-01", repeat: "every 4 days" }, now), "2026-12-13", "keeps its rhythm when today isn't one of its days");
  __eq(roll({ due: "2026-12-09", repeat: "daily when done" }, now), "2026-12-11", "when done: counts from today");
  __eq(roll({ due: new Date(at(2026, 12, 9, 20)).toISOString(), repeat: "daily" }, now), new Date(at(2026, 12, 10, 20)).toISOString(), "a timed one: this evening");
  // L270
  const hourly = parseRecurrence("hourly")!;
  __eq(nextDueOnComplete(hourly, at(2026, 12, 9), at(2026, 12, 10, 8, 30), { dateOnly: true }), at(2026, 12, 10, 9), "an hourly rule on a date-only due: the next hour, not this morning");
  // L136: no limit on how far behind a rule in minutes can be, and the beat is kept.
  const five = parseRecurrence("every 5 minutes")!;
  __eq(runningOccurrenceStart(five, at(2026, 12, 1), at(2026, 12, 10, 8, 3)), at(2026, 12, 10, 8), "nine days behind");
  __eq(runningOccurrenceStart(five, at(2026, 12, 10, 8), at(2026, 12, 10, 8, 3)), at(2026, 12, 10, 8), "not behind");
  __eq(nextDueOnComplete(five, at(2025, 12, 1, 0, 2), at(2026, 12, 10, 8, 3)), at(2026, 12, 10, 8, 7), "a year behind");
  // L101 / L82
  const day = (t: number): string => new Date(t).toDateString().slice(4, 10);
  __eq(occurrencesBetween(parseRecurrence("daily")!, at(2020, 1, 1), at(2026, 12, 1), at(2026, 12, 3)).map(day), ["Dec 01", "Dec 02", "Dec 03"], "seven years overdue still shows");
  __eq(occurrencesBetween(parseRecurrence("daily")!, at(2026, 12, 2), at(2026, 12, 1), at(2026, 12, 4)).map(day), ["Dec 03", "Dec 04"], "never the due itself");
  __eq(occurrencesBetween(recurrenceFor("monthly", { repeatDay: 31 }, at(2026, 2, 28)).rec!, at(2026, 2, 28), at(2026, 3, 1), at(2026, 5, 31)).map(day), ["Mar 31", "Apr 30", "May 31"], "a month-end task in a short month");
  // L316 / L292: a due written as a number.
  const n = at(2026, 12, 9, 20);
  __eq([parseDueString(String(n)), Number.isNaN(parseDueString("20271212"))], [n, true], "the digits of a time are that time, a short number isn't");
  __eq(roll({ due: n, repeat: "weekly" }, now), new Date(at(2026, 12, 16, 20)).toISOString(), "repeats from its due");
  // L291
  const moved: Record<string, unknown> = { due: "2026-03-31", repeat: "monthly", repeatDay: 31 };
  setPickedDue(moved, "2026-04-30");
  __eq([moved.repeatDay, roll(moved, at(2026, 4, 30, 9))], [undefined, "2026-05-30"], "a due picked by hand sets the day");
  const same: Record<string, unknown> = { due: "2026-02-28", repeatDay: 31 };
  setPickedDue(same, "2026-02-28");
  __eq(same.repeatDay, 31, "the same due: the day stays");
  // L156
  __eq(roll({ due: "2026-11-20", repeat: "every 30 days when done" }, now, at(2026, 12, 1, 12)), "2026-12-31", "counts from the day it was done");
}
await run(); export {};
