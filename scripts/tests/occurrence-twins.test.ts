/* Phase 2 review (o) round 10 (0.653.34). M1: a completion made against an
 * outdated due is refused, so a roll-forward task isn't rolled twice. M2: the
 * two copies two devices make of one next occurrence settle to one. */
import { fakeApp } from "./fake-app";
import { completeTaskFile, shownDueMs, afterUncomplete } from "../../src/task-complete";
import { spawnNextOccurrence, settleTwinOccurrences } from "../../src/recurrence-spawn";
import { successorId } from "../../src/recurrence";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const SRC = "F/2026-12-01-0000-dishes-abc123.md";
const src = (mode: string) => `---\nid: abc123\nparent: __root__\ncreated: ${new Date(2026, 11, 1).toISOString()}\ntags: [task]\ncompleted: false\ndue: 2026-12-10\nrepeat: daily\nrepeatMode: ${mode}\n---\nDo the dishes\n`;
const mint = () => "zz0001";
const id = successorId("abc123");

// M1: the second of two clicks carries the due the row still showed.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, src("rollForward"));
  app.metadataCache.getFileCache = (x: { path: string }) => ({ frontmatter: fx.fm(x.path) });
  const f = app.vault.getAbstractFileByPath(SRC);
  const shown = shownDueMs(app, f);
  __eq(typeof shown, "number", "the shown due is read");
  const first = await completeTaskFile(app, f, mint, shown);
  const due1 = String(fx.fm(SRC).due);
  const second = await completeTaskFile(app, f, mint, shown);
  __eq([first !== "stale", second, String(fx.fm(SRC).due) === due1], [true, "stale", true], "second click: refused, due not rolled again");
  __eq((await completeTaskFile(app, f, mint, shownDueMs(app, f))) === "stale", false, "the due it has now completes");
}

/** Both devices tick the source before syncing; returns the two copies. */
async function twins(due2 = "2026-12-11") {
  const texts: [string, string][] = [];
  for (const [day, due] of [[10, "2026-12-11"], [11, due2]] as const) {
    const d = fakeApp(); d.putText(SRC, src("complete"));
    const c = await spawnNextOccurrence(d.app as any, (d.app as any).vault.getAbstractFileByPath(SRC), due, () => id, { createdMs: new Date(2026, 11, day).getTime() });
    texts.push([c!.path, d.text(c!.path)!]);
  }
  const fx = fakeApp();
  fx.putText(SRC, src("complete"));
  for (const [p, t] of texts) fx.putText(p, t);
  const all = (order: number[]) => order.map((i) => (fx.app as any).vault.getAbstractFileByPath(texts[i][0]));
  return { fx, a: texts[0][0], b: texts[1][0], all };
}

// M2: two untouched copies → the same one stays whichever order they're seen in.
for (const order of [[0, 1], [1, 0]]) {
  const { fx, a, b, all } = await twins("2026-12-12");
  __eq(a !== b, true, "two devices, two file names");
  __eq(await settleTwinOccurrences(fx.app as any, all(order)), 1, "one goes");
  __eq([fx.files.has(a), fx.trashed], [true, [b]], "the lower path stays, the other is in the trash");
}
// A copy someone worked in stays, even when it sorts last.
{
  const { fx, a, b, all } = await twins();
  fx.putText(b, fx.text(b)! + "my notes\n");
  await settleTwinOccurrences(fx.app as any, all([0, 1]));
  __eq([fx.files.has(b), fx.trashed], [true, [a]], "the edited copy stays");
}
// Two edited copies both stay.
{
  const { fx, a, b, all } = await twins();
  for (const p of [a, b]) fx.putText(p, fx.text(p)! + `${p}\n`);
  __eq([await settleTwinOccurrences(fx.app as any, all([0, 1])), fx.trashed], [0, []], "both edited: nothing removed");
}
// One copy alone, or one whose id was changed since the cache was read, is left.
{
  const { fx, b, all } = await twins();
  fx.putText(b, fx.text(b)!.replace(`id: ${id}`, "id: other1"));
  __eq([await settleTwinOccurrences(fx.app as any, all([0, 1])), fx.trashed], [0, []], "no longer the same id: nothing removed");
}

// 0.691.3 (T3151): the next one was moved to another Stashpad, then the task is unticked and ticked again.
for (const [what, moveTo, other, untick, made] of [
  ["moved to another Stashpad", "G/next.md", null, true, false],
  ["in a duplicate of the Stashpad, beside its own source", "G/next.md", "abc123", true, true],
  ["in a duplicate whose own source is gone", "G/next.md", "oth111", true, true],
  ["in a duplicate, and this is the first tick here", "G/next.md", null, false, true],
  ["in another Stashpad's trash", "G/trash/next.md", null, true, true],
] as const) {
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, src("complete")); fx.putText("F/other.md", "---\nid: oth111\n---\nx\n");
  fx.putText("F/home.md", "---\nid: __root__\n---\n"); fx.putText("G/home.md", "---\nid: __root__\n---\n");
  app.metadataCache.getFileCache = (x: { path: string }) => ({ frontmatter: fx.files.has(x.path) ? fx.fm(x.path) : undefined });
  const get = () => app.vault.getAbstractFileByPath(SRC), dir = what.includes("first") ? "H" : "F"; // a key of its own
  if (dir === "H") { fx.files.delete(SRC); fx.putText(SRC.replace("F/", "H/"), src("complete")); }
  const at = SRC.replace("F/", `${dir}/`), task = () => (dir === "H" ? app.vault.getAbstractFileByPath(at) : get());
  const opts = { createdMs: new Date(2026, 11, 10).getTime() };
  const first = await spawnNextOccurrence(app, task(), "2026-12-11", () => id, opts);
  if (untick) { // (worked in, so the untick leaves it; moved after that)
    fx.putText(first!.path, fx.text(first!.path)! + "mine\n");
    await afterUncomplete(app, task());
  }
  fx.putText(moveTo, fx.text(first!.path)!); fx.files.delete(first!.path);
  if (other) fx.putText("G/same.md", `---\nid: ${other}\n---\nx\n`);
  const again = await spawnNextOccurrence(app, task(), "2026-12-11", () => id, opts);
  __eq([again?.path === moveTo, fx.files.has(first!.path)], made ? [false, true] : [true, false], `the next one is ${what}: ${made ? "one is made here" : "that one is used, no second note with its id"}`);
}
