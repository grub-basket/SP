/* Tick, untick, tick again (0.653.36, phase 2 review (o) round 11): a month-end
 * repeat keeps its day (M1), and reopening a finished task together with its
 * finished next one keeps both (L1). */
import { fakeApp } from "./fake-app";
import { applyCompleteFm, applyUncompleteFm, toggleTaskFile, afterUncomplete } from "../../src/task-complete";
import { FOCUS_DATE_KEY, FOCUS_ROLLED_KEY, dayKey } from "../../src/focus-time";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const setup = (): any => {
  const fx = fakeApp(); const app: any = fx.app; let n = 0;
  app.metadataCache.getFileCache = (f: any) => (fx.files.has(f.path) ? { frontmatter: fx.fm(f.path) } : null);
  return { fx, app, get: (p: string) => app.vault.getAbstractFileByPath(p), mint: () => `mm000${++n}`, others: (...x: string[]) => [...fx.files.keys()].filter((p: string) => !x.includes(p)) };
};

for (const mode of ["complete", "interval"]) {
  const { fx, app, get, mint, others } = setup();
  const P = "F/rent-aaa111.md";
  fx.putText(P, `---\nid: aaa111\nparent: __root__\ndue: 2099-04-30\nrepeat: monthly\nrepeatMode: ${mode}\nrepeatDay: 31\ntags: [task]\n---\nRent\n`);
  const next = (): unknown => others(P).map((p: string) => [fx.fm(p).due, fx.fm(p).repeatDay ?? null]);
  await toggleTaskFile(app, get(P), mint);
  __eq(next(), [["2099-05-31", null]], `${mode}: a "31st" task due Apr 30 comes next on May 31`);
  __eq(fx.fm(P).repeatDay, 31, `${mode}: the finished one keeps its day`);
  await toggleTaskFile(app, get(P), mint);
  __eq(next(), [], `${mode}: untick takes it back`);
  await toggleTaskFile(app, get(P), mint);
  __eq(next(), [["2099-05-31", null]], `${mode}: ticked again, still May 31`);
  const B = others(P)[0];
  await toggleTaskFile(app, get(B), mint);
  __eq(others(P, B).map((p: string) => [fx.fm(p).due, fx.fm(p).repeatDay]), [["2099-06-30", 31]], `${mode}: the copy works out its own day (June 30, day 31)`);
}

{ // Focus: what its untick needs to put the day back
  const now = new Date(2027, 3, 30, 10).getTime();
  const fm: Record<string, unknown> = { due: "2027-04-30", repeat: "monthly", repeatMode: "rollForward", repeatDay: 31, [FOCUS_DATE_KEY]: dayKey(now) };
  applyCompleteFm(fm, now);
  __eq([fm.due, fm.repeatDay, fm[FOCUS_ROLLED_KEY]], ["2027-05-31", undefined, { from: "2027-04-30", to: "2027-05-31", day: 31 }], "a roll remembers the day it dropped");
}

for (const spared of [true, false]) {
  const { fx, app, get, mint, others } = setup();
  const A = "F/dishes-aaa111.md";
  fx.putText(A, "---\nid: aaa111\nparent: __root__\ndue: 2099-04-01\nrepeat: daily\nrepeatMode: complete\ntags: [task]\n---\nDishes\n");
  await toggleTaskFile(app, get(A), mint);
  const B = others(A)[0];
  await toggleTaskFile(app, get(B), mint);
  const both = new Set([A, B]);
  for (const p of [B, A]) { // newest first
    await app.fileManager.processFrontMatter(get(p), (fm: any) => applyUncompleteFm(fm));
    await afterUncomplete(app, get(p), spared ? both : undefined);
  }
  __eq([...fx.files.keys()].sort(), spared ? [A, B].sort() : [A], spared ? "reopened together: both stay, only the third goes" : "control: without it the second is trashed");
}
