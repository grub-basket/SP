/* Phase 2 review (o) round 1, H2 (0.653.10): day and week repeats step by
 * CALENDAR days, keeping the local clock time, across daylight-saving changes.
 * Runs in a DST zone whatever the machine's own (Node re-reads TZ when it's
 * set), and puts the zone back after. */
import { parseRecurrence, nextDueOnComplete } from "../../src/recurrence";
import { applyCompleteFm } from "../../src/task-complete-fm";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const prevTz = process.env.TZ;
process.env.TZ = "America/New_York";
try {
  const ymd = (ms: number): string => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${d.getMinutes()}`; };
  __eq(new Date(2026, 10, 1, 12).getTimezoneOffset() !== new Date(2026, 9, 31, 12).getTimezoneOffset(), true, "the zone really changes on 2026-11-01");

  // Every day of 2026 from local 09:00: "daily" lands on the next date, 09:00.
  const daily = parseRecurrence("daily")!;
  let bad = 0;
  for (let i = 0; i < 365; i++) {
    const t = new Date(2026, 0, 1 + i, 9, 0).getTime();
    if (ymd(daily.next(t)) !== ymd(new Date(2026, 0, 2 + i, 9, 0).getTime())) bad++;
  }
  __eq(bad, 0, "daily keeps 09:00 and steps one date, all year");

  const weekly = parseRecurrence("every 2 weeks")!;
  __eq(ymd(weekly.next(new Date(2026, 9, 29).getTime())), "2026-11-12 0:0", "every 2 weeks across the autumn change");
  __eq(ymd(parseRecurrence("every 3 days")!.next(new Date(2026, 2, 7, 9).getTime())), "2026-3-10 9:0", "every 3 days across the spring change");

  // The reviewer's cases, through the real completion path.
  const fm1: Record<string, unknown> = { completed: false, repeat: "daily", due: "2026-11-01" };
  applyCompleteFm(fm1, new Date(2026, 10, 1, 10).getTime());
  __eq(fm1.due, "2026-11-02", "a daily date-only task ticked on the change day rolls to the NEXT date");
  const fm2: Record<string, unknown> = { completed: false, repeat: "weekly", due: "2026-10-29", repeatMode: "complete" };
  __eq(applyCompleteFm(fm2, new Date(2026, 9, 29, 10).getTime()).spawnNextIso, "2026-11-05", "weekly stays on Thursday");
  const next = nextDueOnComplete(daily, new Date(2026, 2, 7, 9).getTime(), new Date(2026, 2, 7, 9, 30).getTime());
  __eq(new Date(next).getHours(), 9, "a 09:00 daily task stays 09:00 after the spring change");
} finally {
  if (prevTz === undefined) delete process.env.TZ; else process.env.TZ = prevTz;
}

// ---- Phase 2 review (o) round 2 M5 (0.653.12): month-end anchor ----
{
  const { applyCompleteFm } = await import("../../src/task-complete-fm");
  const roll = (due: string, repeat: string, times: number, extra: Record<string, unknown> = {}) => {
    const fm: Record<string, unknown> = { due, repeat, repeatMode: "rollForward", ...extra };
    const out: string[] = [];
    for (let i = 0; i < times; i++) {
      const [y, m, d] = String(fm.due).split("-").map(Number);
      applyCompleteFm(fm, new Date(y, m - 1, d, 12).getTime());
      out.push(String(fm.due));
    }
    return { out, fm };
  };
  const mo = roll("2027-01-31", "monthly", 4);
  __eq(mo.out, ["2027-02-28", "2027-03-31", "2027-04-30", "2027-05-31"], "monthly from the 31st returns to month end");
  __eq(mo.fm.repeatDay, undefined, "repeatDay cleared once back on the day");
  const yr = roll("2028-02-29", "yearly", 4);
  __eq(yr.out, ["2029-02-28", "2030-02-28", "2031-02-28", "2032-02-29"], "yearly from Feb 29 stays in February, back on the 29th in a leap year");
  const n2 = roll("2027-01-30", "every 1 month", 2);
  __eq(n2.out, ["2027-02-28", "2027-03-30"], "every N months keeps the 30th");
  const plain = roll("2027-01-15", "monthly", 2);
  __eq([plain.out, plain.fm.repeatDay], [["2027-02-15", "2027-03-15"], undefined], "an ordinary day needs no repeatDay");
}

// ---- Phase 2 review (o) round 3 (0.653.12) ----
{
  const { applyCompleteFm } = await import("../../src/task-complete-fm");
  const { parseRecurrence, runningOccurrenceStart } = await import("../../src/recurrence");
  // M1: repeatDay is stale once the user moved the due off the month end.
  const fm1: Record<string, unknown> = { due: "2027-02-15", repeat: "monthly", repeatMode: "rollForward", repeatDay: 31 };
  applyCompleteFm(fm1, new Date(2027, 1, 15, 12).getTime());
  __eq([fm1.due, fm1.repeatDay], ["2027-03-15", undefined], "a moved due anchors the next month");
  // H1: a missed daily interval occurrence: the next one is the window running now.
  const rec = parseRecurrence("daily")!;
  const mon = new Date(2026, 11, 7, 9).getTime(), tue = new Date(2026, 11, 8, 9).getTime();
  __eq(runningOccurrenceStart(rec, rec.next(mon), tue + 2 * 60000), tue, "missed Monday → Tuesday's occurrence, not Wednesday's");
  const thu = new Date(2026, 11, 10, 9).getTime();
  __eq(runningOccurrenceStart(rec, rec.next(mon), thu + 60000), thu, "several missed → the one running now");
}

// ---- Phase 2 review (o) round 4 (0.653.17) ----
{
  const { applyCompleteFm, applyUncompleteFm } = await import("../../src/task-complete-fm");
  const { parseRecurrence, nextDueOnComplete } = await import("../../src/recurrence");
  // H1: auto-resolve of a date-only daily task (runs just after midnight) → today.
  const rec = parseRecurrence("daily")!;
  const due = new Date(2026, 11, 9).getTime(), now = new Date(2026, 11, 10, 0, 1).getTime();
  __eq(new Date(nextDueOnComplete(rec, due, now, { todayCounts: true })).getDate(), 10, "auto-resolve date-only → today");
  __eq(new Date(nextDueOnComplete(rec, due, now)).getDate(), 11, "a late finish still rolls past today");
  // M1: re-ticking a missed interval occurrence on the next morning → the running one.
  const fm: Record<string, unknown> = { due: new Date(2026, 11, 7, 9).toISOString(), repeat: "daily", repeatMode: "interval", completed: true, missed: true, missedAt: "x" };
  applyUncompleteFm(fm);
  __eq([fm.missed, fm.missedAt, fm.completed], [undefined, undefined, undefined], "untick clears missed");
  const plan = applyCompleteFm(fm, new Date(2026, 11, 8, 10).getTime());
  __eq(new Date(Date.parse(plan.spawnNextIso!)).getDate(), 8, "re-tick spawns Tuesday (running), not Wednesday");
}

// 0.653.20 (review (o) r6 M2): a manual tick of an interval occurrence names its
// copy exactly as the sweep on another device would (same id, same created).
{
  const { applyCompleteFm } = await import("../../src/task-complete-fm");
  const { parseRecurrence, runningOccurrenceStart, successorId, nextDueValue } = { ...(await import("../../src/recurrence")), ...(await import("../../src/due-warmth")) } as any;
  const dueMs = new Date(2026, 11, 7, 9).getTime(), now = new Date(2026, 11, 8, 10).getTime();
  const fm: Record<string, unknown> = { id: "src123", due: new Date(dueMs).toISOString(), repeat: "daily", repeatMode: "interval" };
  const plan = applyCompleteFm(fm, now);
  // What main.ts checkDueReminders writes for the same occurrence:
  const recI = parseRecurrence("daily"), windowEnd = recI.next(dueMs);
  const nextIso = nextDueValue(new Date(dueMs).toISOString(), runningOccurrenceStart(recI, windowEnd, now));
  __eq(plan.spawnNextIso, nextIso, "same due as the sweep");
  __eq(plan.spawnFixed, { id: successorId("src123"), createdMs: windowEnd }, "same id + created as the sweep");
  // 0.653.24 (review (o) r7 M4): keep-each (complete) mode too: the same tick
  // on two devices names one copy.
  const mk = () => ({ id: "src123", due: new Date(dueMs).toISOString(), repeat: "daily", repeatMode: "complete" } as Record<string, unknown>);
  const p2 = applyCompleteFm(mk(), now), p2b = applyCompleteFm(mk(), now + 3_600_000);
  __eq(p2.spawnFixed?.id, successorId("src123"), "complete mode: fixed id");
  __eq(p2b.spawnFixed, p2.spawnFixed, "complete mode: a later tick on another device names the same copy");
  // 0.653.25 (review (o) r8 M4): created = the start of the tick's day, not the
  // next due (a late tick's copy landed weeks back, an on-time one in the future).
  const d0 = new Date(now); d0.setHours(0, 0, 0, 0);
  __eq(p2.spawnFixed?.createdMs, d0.getTime(), "complete mode: created = start of the tick's day");
  // 0.653.31 (review (o) r9 M1): a "when done" rule and a task with no due
  // name the same copy on two devices too (they got random ids).
  const wd = () => ({ id: "src123", due: new Date(dueMs).toISOString(), repeat: "every 3 days when done", repeatMode: "complete" } as Record<string, unknown>);
  const w1 = applyCompleteFm(wd(), now), w2 = applyCompleteFm(wd(), now + 3_600_000);
  __eq(!!w1.spawnFixed && w1.spawnFixed.id === w2.spawnFixed?.id, true, "when-done rule: two devices, one copy id");
  const nd = () => ({ id: "src123", repeat: "daily", repeatMode: "complete" } as Record<string, unknown>);
  const n1 = applyCompleteFm(nd(), now), n2 = applyCompleteFm(nd(), now + 3_600_000);
  __eq(!!n1.spawnFixed && n1.spawnFixed.id === n2.spawnFixed?.id, true, "no due: two devices, one copy id");
}

// 0.653.24 (review (o) r7 M2): a kept `due` counts as a kept completion only for a roll.
{
  const { completionKept } = await import("../../src/fm-undo");
  __eq(completionKept(["due"], true), true, "roll: a later roll kept");
  __eq(completionKept(["due"], false), false, "spawn mode: a due change isn't a completion");
  __eq(completionKept(["completedAt"]), true, "completedAt kept");
}
