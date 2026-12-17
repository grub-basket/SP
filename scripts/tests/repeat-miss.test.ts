/* 0.687.0 (RL-1): "Mark as failed if overdue" on a repeating task. */
import { fakeApp } from "./fake-app";
import { missRepeatingFile, toggleTaskFile } from "../../src/task-complete";
import { sweepVerdict } from "../../src/task-complete-fm";
import { failGraceMs, parseFailAfter, parseRecurrence } from "../../src/recurrence";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const H = 3600000, D = 24 * H;
const at = (d: number, h = 0, m = 0) => new Date(2026, 5, d, h, m).getTime();

__eq(["6h", "25%", "0", "0h", "", "soon", "12.5 %"].map(parseFailAfter), [{ ms: 6 * H }, { share: 0.25 }, { ms: 0 }, { ms: 0 }, null, null, { share: 0.125 }], "what Fail after says");
const g = (s: unknown, rule: string | null) => failGraceMs(s, rule ? parseRecurrence(rule) : null, at(10)) / H;
__eq([g("", "daily"), g("", "every 7 days"), g("50%", "daily"), g("3h", "daily"), g("0", "daily"), g("", null), g("2h", null), g("50%", null)],
  [6, 42, 12, 3, 0, 0, 2, 0], "grace: a quarter of the gap unless set; one-off tasks fail at the deadline");

// The verdict, around the moment.
const fm = (x: object) => ({ due: "2026-06-10T09:00", failIfOverdue: true, repeat: "daily", ...x }) as Record<string, unknown>;
__eq([sweepVerdict(fm({}), at(10, 14, 59)), sweepVerdict(fm({}), at(10, 15, 1)), sweepVerdict(fm({ failAfter: "0" }), at(10, 9, 1)),
  sweepVerdict(fm({ reopened: true }), at(12)), sweepVerdict(fm({ failIfOverdue: undefined }), at(12)), sweepVerdict(fm({ repeat: undefined, failAfter: "2h" }), at(10, 10)), sweepVerdict(fm({ repeat: undefined, failAfter: "2h" }), at(10, 12))],
  [null, "miss", "miss", null, null, null, "fail"], "missed only past deadline + grace");
__eq([sweepVerdict(fm({ due: "2026-06-10" }), at(11, 5)), sweepVerdict(fm({ due: "2026-06-10" }), at(11, 7))], [null, "miss"], "a date alone: from the end of its day");

async function run(): Promise<void> {
  const A = "F/trash-aaa111.md";
  const setup = (mode: string): any => {
    const fx = fakeApp(); const app: any = fx.app;
    app.metadataCache.getFileCache = (f: any) => (fx.files.has(f.path) ? { frontmatter: fx.fm(f.path) } : null);
    fx.putText(A, `---\nid: aaa111\nparent: __root__\ncreated: 2026-06-01T00:00:00.000Z\ndue: 2026-06-10\nrepeat: daily\nrepeatMode: ${mode}\nfailIfOverdue: true\nfailAfter: 6h\ntags: [task]\ncompleted: false\n---\nTrash out\n`);
    return { fx, app, f: app.vault.getAbstractFileByPath(A), others: () => [...fx.files.keys()].filter((p: string) => p.endsWith(".md") && p !== A) };
  };
  const now = at(13, 8); // three days later: the app was closed
  for (const mode of ["rollForward", "archive"]) {
    const { fx, app, f, others } = setup(mode);
    __eq(await missRepeatingFile(app, f, now, () => "m1"), true, `${mode}: missed`);
    const live = fx.fm(A), copy = fx.fm(others()[0]);
    __eq([live.completed, live.missed, sweepVerdict(live, now)], [false, undefined, null], `${mode}: the note is open on a date that isn't missed yet`);
    __eq([others().length, others()[0].startsWith("F/archive/"), copy.missed, copy.completed, copy.completedAt, copy.repeat, copy.failIfOverdue, copy.failAfter, String(copy.due).slice(0, 10)],
      [1, true, true, true, undefined, undefined, undefined, undefined, "2026-06-10"], `${mode}: one archived copy, marked missed, that never repeats`);
    __eq([await missRepeatingFile(app, f, now, () => "m2"), others().length], [false, 1], `${mode}: nothing more on the next sweep`);
  }
  for (const mode of ["complete", "interval"]) {
    const { fx, app, f, others } = setup(mode);
    await missRepeatingFile(app, f, now, () => "m1");
    const old = fx.fm(A), next = fx.fm(others()[0]);
    __eq([old.completed, old.missed, old.completedAt, others().length], [true, true, undefined, 1], `${mode}: this one is closed as missed`);
    __eq([next.completed, next.missed, next.failIfOverdue, next.failAfter, sweepVerdict(next, now)], [false, undefined, true, "6h", null], `${mode}: the next one is open with the same rule`);
    await toggleTaskFile(app, f, () => "x");
    __eq([fx.fm(A).completed, fx.fm(A).reopened, others().length, sweepVerdict(fx.fm(A), now + D)], [false, true, 1, null], `${mode}: reopened, it stays open and so does the next`);
  }
  // Nothing can be written: the task is as it was, for the next sweep.
  for (const mode of ["rollForward", "complete"]) {
    const { fx, app, f, others } = setup(mode);
    const before = fx.fm(A), err = console.error; console.error = () => {};
    app.vault.create = async () => { throw new Error("disk full"); };
    let threw = false;
    try { await missRepeatingFile(app, f, now, () => "m1"); } catch { threw = true; }
    console.error = err;
    __eq([threw, fx.fm(A), others().length], [true, before, 0], `${mode}: put back when the copy can't be written`);
  }
}
await run();
