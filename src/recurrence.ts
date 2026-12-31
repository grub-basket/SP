/** 0.140.0: recurring + persistent reminders. Hand-rolled (no rrule dep) parser
 *  for the natural-language recurrence patterns people actually type, plus the
 *  duration parser the auto-complete / persistent-reminder features share.
 *
 *  Frontmatter contract (all optional, on any task note):
 *   - `repeat`:  a recurrence rule string (see parseRecurrence). A trailing
 *                "when done" anchors the next occurrence to the COMPLETION time
 *                instead of the due time (toothbrush-every-30-days case).
 *   - `autoDoneAfter`: a duration ("1h" / "2d" / "30m"). Once the task is this
 *                long past due, it auto-marks complete (un-failable tasks).
 *   - `remindEvery`:   a duration. Re-notify this often until done (persistent).
 */

const UNIT_MS: Record<string, number> = {
  min: 60_000, minute: 60_000, m: 60_000,
  h: 3_600_000, hr: 3_600_000, hour: 3_600_000,
  d: 86_400_000, day: 86_400_000,
  w: 604_800_000, wk: 604_800_000, week: 604_800_000,
};

/** "30m" / "2 hours" / "1d" / "90 min" → milliseconds. null if unparseable. */
export function parseDuration(s: string | number | null | undefined): number | null {
  if (typeof s === "number") return s > 0 ? s : null;
  if (!s) return null;
  const m = String(s).trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*([a-z]+)?$/);
  if (!m) return null;
  const n = parseFloat(m[1]);
  const unit = (m[2] || "min").replace(/s$/, "");
  const ms = UNIT_MS[unit];
  return ms && n > 0 ? n * ms : null;
}

/** 0.687.0 (RL-1): what "Fail after" says: a duration, a share of the time
 *  between two repeats ("25%"), or 0 for right at the deadline. Null: neither. */
export function parseFailAfter(s: unknown): { ms: number } | { share: number } | null {
  const t = String(s ?? "").trim().toLowerCase();
  if (/^0+\s*(%|[a-z]+)?$/.test(t)) return { ms: 0 };
  const pct = t.match(/^(\d+(?:\.\d+)?)\s*%$/);
  if (pct) return { share: parseFloat(pct[1]) / 100 };
  const ms = parseDuration(t);
  return ms == null ? null : { ms };
}
/** Blank on a repeating task: a quarter of the time between two repeats. A daily
 *  one fails 6 hours after its deadline, a weekly one after 42. */
export const FAIL_SHARE = 0.25;
/** How long after its deadline a task with "Mark as failed if overdue" fails. A
 *  share means nothing on a one-off task, which fails at its deadline unless it
 *  has a duration. */
export function failGraceMs(failAfter: unknown, rec: Recurrence | null, dueMs: number): number {
  const set = parseFailAfter(failAfter);
  if (set && "ms" in set) return set.ms;
  if (!rec) return 0;
  const ms = Math.max(0, rec.next(dueMs) - dueMs) * (set ? set.share : FAIL_SHARE);
  const unit = ms >= 3 * UNIT_MS.d ? UNIT_MS.d : ms >= UNIT_MS.h ? UNIT_MS.h : UNIT_MS.min; // a round number
  return Math.round(ms / unit) * unit;
}

type Anchor = "due" | "completion";
export interface Recurrence {
  /** Advance `from` (ms) to the next occurrence AFTER it. */
  next: (from: number) => number;
  /** "when done" → anchor the roll to the completion time, not the old due. */
  anchor: Anchor;
  /** Human echo of what we parsed, for confirmation UI. */
  label: string;
  /** 0.653.12: steps by whole months / years from the due's day of month, so
   *  that day can be shortened by a short month (see `repeatDay`). */
  calendar?: boolean;
  /** 0.653.40: steps by minutes or hours, so its dues always need a time. */
  timed?: boolean;
  /** 0.665.0: the fixed step of a `timed` rule, in ms. */
  stepMs?: number;
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** 0.653.10 (review (o) H2): n CALENDAR days later, same local clock time. A
 *  fixed 24h step drifts across a daylight-saving change: a date-only weekly
 *  task slid a day each autumn, a daily one ticked on the change day rolled to
 *  the same date, and a 09:00 task became 10:00 after the spring change. */
export function addDays(ms: number, n: number): number {
  const d = new Date(ms);
  d.setDate(d.getDate() + n);
  return d.getTime();
}

/** n months later, on `anchorDay` (default: this date's day), clamped to the
 *  month's last day (Jan 31 + 1mo → Feb 28/29, not Mar 3). 0.653.12 (review
 *  (o) r2 M5): with the anchor, Feb 28 + 1mo is Mar 31 again for a task due on
 *  the 31st — it used to stay on the 28th for ever. */
function addMonths(ms: number, n: number, anchorDay?: number): number {
  const d = new Date(ms);
  const day = anchorDay ?? d.getDate();
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  d.setDate(Math.min(day, daysIn(d.getFullYear(), d.getMonth())));
  return d.getTime();
}
/** n years later, same month, clamped (Feb 29 → Feb 28, not Mar 1; back to
 *  Feb 29 in a leap year with the anchor). */
function addYears(ms: number, n: number, anchorDay?: number): number {
  const d = new Date(ms);
  const day = anchorDay ?? d.getDate();
  d.setDate(1);
  d.setFullYear(d.getFullYear() + n);
  d.setDate(Math.min(day, daysIn(d.getFullYear(), d.getMonth())));
  return d.getTime();
}
function daysIn(y: number, m: number): number { return new Date(y, m + 1, 0).getDate(); }

/** 0.653.12 (review (o) r2 M5): the day of month a month/year repeat is meant
 *  to land on, kept in `repeatDay` while a short month has moved the due off
 *  it. Read from `repeatDay` when set, else the old due's day. */
export const REPEAT_DAY_KEY = "repeatDay";
export function recurrenceFor(rule: string | null | undefined, fm: Record<string, unknown> | null | undefined, oldDueMs: number | null): { rec: Recurrence | null; anchorDay?: number } {
  const rec0 = parseRecurrence(rule);
  if (!rec0 || !rec0.calendar || rec0.anchor !== "due") return { rec: rec0 };
  const stored = Number(fm?.[REPEAT_DAY_KEY]);
  const old = oldDueMs != null && Number.isFinite(oldDueMs) ? new Date(oldDueMs) : null;
  // 0.653.12 (review (o) r3 M1): `repeatDay` counts only while the due is
  // still the short month's last day it was clamped to; a due the user moved
  // (Feb 28 → Feb 15) makes it stale, and the new due's day is the anchor.
  const storedHolds = Number.isInteger(stored) && stored >= 1 && stored <= 31 && old != null
    && stored > old.getDate() && old.getDate() === daysIn(old.getFullYear(), old.getMonth());
  const anchorDay = storedHolds ? stored : (old ? old.getDate() : undefined);
  return anchorDay ? { rec: parseRecurrence(rule, anchorDay), anchorDay } : { rec: rec0 };
}
/** Keep `repeatDay` only while the new due isn't on it (a short month). */
export function stampRepeatDay(fm: Record<string, unknown>, anchorDay: number | undefined, nextMs: number): void {
  if (anchorDay && new Date(nextMs).getDate() !== anchorDay) fm[REPEAT_DAY_KEY] = anchorDay;
  else delete fm[REPEAT_DAY_KEY];
}
/** 0.665.1: on a task the user reopened that the sweep would close again: the
 *  sweep leaves it open. `true` = the sweep had closed it (missed, failed, done by
 *  itself), and its next occurrence stays too. "late" (0.665.4) = the user's own
 *  tick, taken back after the deadline. It outlives a tick and an untick; gone
 *  once the task rolls, is skipped or gets another due. */
export const REOPENED_KEY = "reopened";
/** 0.665.3: on a task the sweep completed by itself ("Auto-complete after"), so
 *  reopening it is told apart from unticking your own tick. */
export const AUTO_DONE_KEY = "autoDone";
/** 0.665.0: a due the user picked. It starts its own month-end day: a "31st" task
 *  moved to April 30 by hand went on landing on the 31st. */
export function setPickedDue(fm: Record<string, unknown>, iso: string | null): void {
  if (String((fm as { due?: string }).due ?? "") !== (iso ?? "")) { delete fm[REPEAT_DAY_KEY]; delete fm[REOPENED_KEY]; }
  if (iso === null) delete fm.due; else fm.due = iso;
}
/** 0.203.0: short + initial forms, for the day-picker UI and rule labels. */
export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const WEEKDAY_INITIAL = ["S", "M", "T", "W", "T", "F", "S"];

/** Every spelling of a weekday we accept in a rule → its index. */
const WEEKDAY_ALIASES: Record<string, number> = {
  sun: 0, su: 0, sunday: 0,
  mon: 1, mo: 1, monday: 1,
  tue: 2, tues: 2, tu: 2, tuesday: 2,
  wed: 3, weds: 3, we: 3, wednesday: 3,
  thu: 4, thur: 4, thurs: 4, th: 4, thursday: 4,
  fri: 5, fr: 5, friday: 5,
  sat: 6, sa: 6, saturday: 6,
};

/** Parse "monday" / "mon, wed & fri" / "tue/thu" into sorted day indices.
 *  Returns null unless EVERY token is a weekday — so "weekday", "3 days" and
 *  other rules fall through to their own branches untouched. */
export function parseWeekdayList(s: string | null | undefined): number[] | null {
  const raw = String(s ?? "").trim().toLowerCase().replace(/^every\s+/, "");
  if (!raw) return null;
  const tokens = raw.split(/\s*(?:,|\/|&|\+|\band\b)\s*/).map((t) => t.trim()).filter(Boolean);
  if (!tokens.length) return null;
  const days = new Set<number>();
  for (const t of tokens) {
    const key = t.replace(/s$/, ""); // mondays → monday, weds → wed
    const d = WEEKDAY_ALIASES[t] ?? WEEKDAY_ALIASES[key];
    if (d === undefined) return null;
    days.add(d);
  }
  return [...days].sort((a, b) => a - b);
}

/** The next timestamp after `from` landing on one of `days`, keeping the
 *  time-of-day. Works for one day or many (a Mon/Wed/Fri chore hits whichever
 *  comes next). */
function nextInWeekdays(from: number, days: number[]): number {
  const set = new Set(days);
  for (let i = 1; i <= 7; i++) {
    const d = new Date(from);
    d.setDate(d.getDate() + i);
    if (set.has(d.getDay())) return d.getTime();
  }
  return from + UNIT_MS.week; // unreachable while `days` is non-empty
}

/** 0.204.0: parse "1st and 15th", "every 15th of the month", "1st, last".
 *  `-1` means the LAST day of the month. Returns null unless every token is a
 *  month day AND the rule is unambiguously monthly — an ordinal suffix ("15th")
 *  or an explicit "of the month" / "monthly" — so "every 3 days" never lands
 *  here. */
export function parseMonthDayList(s: string | null | undefined): number[] | null {
  let raw = String(s ?? "").trim().toLowerCase().replace(/^every\s+/, "");
  if (!raw) return null;
  const monthPhrase = /\bof\s+(the\s+)?month\b|\bmonthly\b/.test(raw);
  raw = raw.replace(/\bof\s+(the\s+)?month\b/g, "").replace(/\bmonthly\b/g, "")
    .replace(/\bon\s+the\b/g, " ").replace(/\bthe\b/g, " ").trim();
  if (!raw) return null;
  const tokens = raw.split(/\s*(?:,|\/|&|\+|\band\b)\s*/).map((t) => t.trim()).filter(Boolean);
  if (!tokens.length) return null;
  const days = new Set<number>();
  let ordinal = false;
  for (const t of tokens) {
    if (t === "last" || t === "last day" || t === "eom") { days.add(-1); ordinal = true; continue; }
    if (t === "first") { days.add(1); ordinal = true; continue; }
    const m = t.match(/^(\d{1,2})(st|nd|rd|th)?$/);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    if (n < 1 || n > 31) return null;
    if (m[2]) ordinal = true;
    days.add(n);
  }
  if (!ordinal && !monthPhrase) return null;
  return sortMonthDays([...days]);
}

/** Month days ascending, with "last" (-1) at the end where it reads naturally. */
function sortMonthDays(days: number[]): number[] {
  return [...new Set(days)].sort((a, b) => (a === -1 ? 99 : a) - (b === -1 ? 99 : b));
}

/** "1st" / "22nd" / "last day". For labels + the picker's help line. */
export function monthDayLabel(d: number): string {
  if (d === -1) return "last day";
  const rem100 = d % 100, rem10 = d % 10;
  const suffix = rem100 >= 11 && rem100 <= 13 ? "th" : rem10 === 1 ? "st" : rem10 === 2 ? "nd" : rem10 === 3 ? "rd" : "th";
  return `${d}${suffix}`;
}

/** The next timestamp after `from` landing on one of `days` (day-of-month;
 *  -1 = last day), keeping the time-of-day. A day that doesn't exist in a
 *  given month (the 31st of February) is skipped for that month rather than
 *  clamped — "the 31st" means the 31st. */
function nextInMonthDays(from: number, days: number[]): number {
  const base = new Date(from);
  for (let off = 0; off <= 48; off++) {
    const year = base.getFullYear();
    const month = base.getMonth() + off;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const candidates = sortMonthDays(days)
      .map((d) => (d === -1 ? daysInMonth : d))
      .filter((d) => d >= 1 && d <= daysInMonth)
      .sort((a, b) => a - b);
    for (const day of candidates) {
      const c = new Date(from);           // carries the time-of-day
      c.setFullYear(year, month, day);
      if (c.getTime() > from) return c.getTime();
    }
  }
  return addMonths(from, 1);
}

/** Rewrite `rule` so it repeats on exactly the month days `days` (-1 = last),
 *  preserving a trailing "when done" anchor. Empty clears a month-day rule and
 *  leaves other rules alone. Mirror of `withWeekdays`; because both rewrite the
 *  whole rule body, picking weekdays and month days are naturally exclusive. */
export function withMonthDays(rule: string | null | undefined, days: number[]): string {
  const raw = String(rule ?? "");
  const anchorM = raw.match(/\s*(when done|after completion|on completion|from completion)\s*$/i);
  const body = (anchorM ? raw.slice(0, anchorM.index) : raw).trim();
  const anchor = anchorM ? anchorM[1].trim() : "";
  const sorted = sortMonthDays(days.filter((d) => d === -1 || (d >= 1 && d <= 31)));
  if (!sorted.length) return parseMonthDayList(body) ? "" : raw;
  const next = `every ${sorted.map(monthDayLabel).join(", ")} of the month`;
  return anchor ? `${next} ${anchor}` : next;
}

/** Rewrite `rule` so it repeats on exactly `days`, preserving a trailing
 *  "when done" anchor. Empty `days` clears a weekday rule (and leaves any
 *  other kind of rule alone). Backs the day-picker in the due modal — the rule
 *  STRING stays the single source of truth, as with the anchor toggle. */
export function withWeekdays(rule: string | null | undefined, days: number[]): string {
  const raw = String(rule ?? "");
  const anchorM = raw.match(/\s*(when done|after completion|on completion|from completion)\s*$/i);
  const body = (anchorM ? raw.slice(0, anchorM.index) : raw).trim();
  const anchor = anchorM ? anchorM[1].trim() : "";
  const sorted = [...new Set(days)].filter((d) => d >= 0 && d <= 6).sort((a, b) => a - b);
  if (!sorted.length) return parseWeekdayList(body) ? "" : raw;
  const list = sorted.length === 1
    ? WEEKDAYS[sorted[0]]
    : sorted.map((d) => WEEKDAY_SHORT[d].toLowerCase()).join(", ");
  return anchor ? `every ${list} ${anchor}` : `every ${list}`;
}
function nextBusinessDay(from: number): number {
  const d = new Date(from);
  do { d.setDate(d.getDate() + 1); } while (d.getDay() === 0 || d.getDay() === 6);
  return d.getTime();
}

/** Parse a recurrence rule. Understood forms (case-insensitive, "every"
 *  optional): "daily" / "every day" / "every 3 days"; "weekly" / "every week" /
 *  "every 2 weeks"; "every weekday"; "every monday"; "every mon, wed & fri"; "monthly" / "every month" / "every 1st, 15th of the month" /
 *  "every 2 months" / "first of the month"; "yearly" / "every year"; "every N
 *  hours" / "every N minutes". A trailing "when done" / "after completion" sets
 *  the completion anchor. Returns null if nothing matched. */
export function parseRecurrence(rule: string | null | undefined, anchorDay?: number): Recurrence | null {
  if (!rule) return null;
  let s = String(rule).trim().toLowerCase();
  if (!s) return null;
  let anchor: Anchor = "due";
  if (/\b(when done|after completion|on completion|from completion)\b/.test(s)) {
    anchor = "completion";
    s = s.replace(/\b(when done|after completion|on completion|from completion)\b/g, "").trim();
  }
  s = s.replace(/^every\s+/, "").replace(/\s+/g, " ").trim();

  const mk = (next: (from: number) => number, label: string): Recurrence => ({ next, anchor, label });
  const mkTimed = (stepMs: number, label: string): Recurrence => ({ next: (f) => f + stepMs, anchor, label, timed: true, stepMs });
  const mkCal = (next: (from: number) => number, label: string): Recurrence => ({ next, anchor, label, calendar: true });

  // first of the month
  if (/^(first|1st) of (the )?month$/.test(s)) {
    return mk((from) => { const d = new Date(from); d.setMonth(d.getMonth() + 1, 1); return d.getTime(); }, "first of the month");
  }
  // weekday name(s) — one or many ("every monday", "every mon, wed & fri")
  const days = parseWeekdayList(s);
  if (days && days.length) {
    const label = days.length === 1
      ? `every ${WEEKDAYS[days[0]]}`
      : `every ${days.map((d) => WEEKDAY_SHORT[d].toLowerCase()).join(", ")}`;
    return mk((from) => nextInWeekdays(from, days), label);
  }
  if (s === "weekday" || s === "weekdays" || s === "business day" || s === "business days")
    return mk(nextBusinessDay, "every weekday");

  // month day(s) — "every 1st, 15th of the month", "every last day"
  const mdays = parseMonthDayList(s);
  if (mdays && mdays.length) {
    return mk((from) => nextInMonthDays(from, mdays), `every ${mdays.map(monthDayLabel).join(", ")} of the month`);
  }

  // bare keywords
  if (s === "daily" || s === "day") return mk((f) => addDays(f, 1), "every day");
  if (s === "weekly" || s === "week") return mk((f) => addDays(f, 7), "every week");
  if (s === "monthly" || s === "month") return mkCal((f) => addMonths(f, 1, anchorDay), "every month");
  if (s === "yearly" || s === "annually" || s === "year") return mkCal((f) => addYears(f, 1, anchorDay), "every year");
  if (s === "hourly" || s === "hour") return mkTimed(UNIT_MS.h, "every hour");

  // "N <unit>"
  const m = s.match(/^(\d+)\s*([a-z]+)$/);
  if (m) {
    const n = parseInt(m[1], 10);
    const unit = m[2].replace(/s$/, "");
    if (n > 0) {
      if (unit === "day") return mk((f) => addDays(f, n), `every ${n} days`);
      if (unit === "week" || unit === "wk") return mk((f) => addDays(f, 7 * n), `every ${n} weeks`);
      if (unit === "month" || unit === "mo") return mkCal((f) => addMonths(f, n, anchorDay), `every ${n} months`);
      if (unit === "year" || unit === "yr") return mkCal((f) => addYears(f, n, anchorDay), `every ${n} years`);
      if (unit === "hour" || unit === "hr" || unit === "h") return mkTimed(n * UNIT_MS.h, `every ${n} hours`);
      if (unit === "min" || unit === "minute" || unit === "m") return mkTimed(n * UNIT_MS.min, `every ${n} minutes`);
    }
  }
  return null;
}

/** The last occurrence at or before `upTo`, stepping from the occurrence `t`
 *  (`t` itself when the one after it is already later). */
function catchUp(rec: Recurrence, t: number, upTo: number): number {
  // 0.665.0: a rule in minutes or hours is worked out, not walked: it stopped
  // after a few hundred steps, so a laptop asleep for two days fell behind.
  if (rec.stepMs) return t < upTo ? t + Math.floor((upTo - t) / rec.stepMs) * rec.stepMs : t;
  for (let guard = 0, next = rec.next(t); next <= upTo && next > t && guard < 40_000; guard++, next = rec.next(t)) t = next;
  return t;
}

/** The next due timestamp for a repeating task being completed, skipped or
 *  resolved now. Rolls from the completion time when anchored "when done", else
 *  from the old due, to the first occurrence that hasn't happened yet.
 *  `dateOnly`: the old due has no time, so today's occurrence still counts as not
 *  happened (0.665.0, user decision 2026-12-13: a daily task due yesterday and
 *  done this morning is next due today). Not for a rule in hours or minutes,
 *  whose dues have a time. `doneAt`: when it was done, if not now. */
export function nextDueOnComplete(rec: Recurrence, oldDueMs: number | null, nowMs: number, opts: { dateOnly?: boolean; doneAt?: number } = {}): number {
  const next = rec.next(rec.anchor === "completion" ? opts.doneAt ?? nowMs : oldDueMs ?? nowMs);
  const gone = opts.dateOnly && !rec.timed ? new Date(nowMs).setHours(0, 0, 0, 0) - 1 : nowMs;
  return next > gone ? next : rec.next(catchUp(rec, next, gone));
}
/** 0.653.12 (review (o) r3 H1): the start of the interval occurrence running
 *  at `now`, given that the one ending at `windowEnd` was missed: windowEnd
 *  itself, unless later windows have begun too. */
export function runningOccurrenceStart(rec: Recurrence, windowEnd: number, now: number): number {
  return catchUp(rec, windowEnd, now);
}
/** The occurrences after `dueMs` from `from` up to `to`, for the calendar. */
export function occurrencesBetween(rec: Recurrence, dueMs: number, from: number, to: number): number[] {
  const out: number[] = [];
  for (let t = rec.next(catchUp(rec, dueMs, from - 1)), last = dueMs; t <= to && t > last; last = t, t = rec.next(t)) out.push(t);
  return out;
}

/** 0.197.0 — how a repeating task produces its next occurrence.
 *
 *  Until now there was exactly one behaviour: completing a repeating task re-dated
 *  the SAME note and cleared `completed` ("roll forward"). That repeats fine but
 *  leaves no trace — no record you did it last week, no sign you missed three. These
 *  modes add per-occurrence history; `rollForward` stays the default so existing
 *  repeating tasks don't silently change behaviour. */
export type RepeatMode = "rollForward" | "complete" | "interval" | "archive";

export const REPEAT_MODES: Array<{ id: RepeatMode; label: string; desc: string }> = [
  { id: "rollForward", label: "Roll forward (no history)", desc: "One note whose due date moves. Nothing is kept for past occurrences." },
  { id: "complete", label: "Keep each occurrence", desc: "Completing leaves that one done in the list and creates a fresh one for the next interval." },
  { id: "interval", label: "One per interval (mark misses)", desc: "A new occurrence every interval whether or not you finished the last. An unfinished one is closed out and flagged as missed." },
  { id: "archive", label: "Roll forward + archive", desc: "One live note as today, but each completion is archived so the history exists without cluttering the list." },
];

export function parseRepeatMode(v: unknown): RepeatMode {
  const s = typeof v === "string" ? v.trim().toLowerCase() : "";
  for (const m of REPEAT_MODES) if (m.id.toLowerCase() === s) return m.id;
  return "rollForward"; // legacy / unset
}

/** 0.653.12 (review (o) r3 M4): the id an interval occurrence's copy gets — the
 *  same on every device for the same source and due (sweep and manual tick). */
export function occurrenceId(srcId: string, dueIso: string): string {
  return `o${fnv36(`${srcId}|${dueIso}`)}`.slice(0, 12);
}
/** 0.653.31 (review (o) r9 M1): the id of a source's next occurrence. A source
 *  has one successor (spawnNextOccurrence's twin rule), so it's fixed by the
 *  source alone: the tick, the sweep and a re-spawn after an undo, on any
 *  device, name the same file even when they'd compute different next dues
 *  (a "when done" rule, no due). */
export function successorId(srcId: string): string {
  return occurrenceId(srcId, "next");
}
/** The id of the archive copy of one finished occurrence: one per source and due,
 *  so a redo, or the same tick on two devices, files one. A "when done" task
 *  ticked again on the same day keeps its due: the first such tick is `again` 1,
 *  the next 2, and so on. Those copies have ids of their own: one passed for the
 *  time that was still to come, which was then never filed (0.696.3, T3147). */
export const snapshotId = (srcId: string, dueIso: string, again = 0): string =>
  occurrenceId(srcId, `archive|${dueIso}${again ? `|again${again > 1 ? again : ""}` : ""}`);
/** More ticks of one task in one day than this aren't told apart. */
const MAX_AGAIN = 999;
/** Which tick (1, 2, …) each id of those copies is. */
export function againIds(srcId: string, dueIso: string): Map<string, number> {
  const out = new Map<string, number>();
  for (let n = 1; n <= MAX_AGAIN; n++) out.set(snapshotId(srcId, dueIso, n), n);
  return out;
}
function fnv36(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36).padStart(6, "0");
}
