/* Phase 2 review (o) round 1, H1 (0.653.10): un-completing a repeating task,
 * or undoing its completion, takes back the next occurrence / archive snapshot
 * the completion made, so tick → untick → tick leaves ONE open copy. A copy
 * the person already worked in is kept. */
import { fakeApp } from "./fake-app";
import { toggleTaskFile, finishCompletion, undoCompletionCopies, afterUncomplete, respawnOccurrences, applyCompleteFm } from "../../src/task-complete";
import { RESERVED_FRONTMATTER } from "../../src/types";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const SRC = "F/do-dishes-abc123.md";
const task = (mode: string, extra = "") =>
  `---\nid: abc123\nparent: __root__\ncreated: 2026-10-01T00:00:00.000Z\ntags: [task]\ncompleted: false\ndue: 2026-12-10\nrepeat: daily\nrepeatMode: ${mode}\n${extra}---\nDo the dishes\n`;
const notes = (fx: ReturnType<typeof fakeApp>, dir = "F/") => [...fx.files.keys()].filter((k) => k.startsWith(dir) && k.endsWith(".md")).sort();

let n = 0;
const mint = () => `zz${String(++n).padStart(4, "0")}`;

// 1. tick → untick → tick: one open next occurrence, not two.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("complete"));
  const f = app.vault.getAbstractFileByPath(SRC);
  await toggleTaskFile(app, f, mint);
  const afterTick = notes(fx);
  __eq(afterTick.length, 2, "tick spawns the next occurrence");
  const spawned = afterTick.find((k) => k !== SRC)!;
  __eq(fx.fm(spawned).spawnedFrom, "abc123", "the spawned copy names its source");
  await toggleTaskFile(app, f, mint);
  __eq(notes(fx), [SRC], "untick takes the untouched copy back");
  __eq(fx.trashed, [spawned], "to the trash");
  await toggleTaskFile(app, f, mint);
  const open = notes(fx).filter((k) => k !== SRC && fx.fm(k).completed !== true);
  __eq(open.length, 1, "tick again: exactly one open next occurrence");
}

// 2. a copy the person edited is kept.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("complete"));
  const f = app.vault.getAbstractFileByPath(SRC);
  await toggleTaskFile(app, f, mint);
  const spawned = notes(fx).find((k) => k !== SRC)!;
  fx.putText(spawned, fx.text(spawned)!.replace("Do the dishes", "Do the dishes and the pans"));
  const res = await afterUncomplete(app, f);
  __eq([res.kept, res.removedDues.length, notes(fx).length], [1, 0, 2], "an edited copy stays");
}

// 3. a LATER occurrence that's already completed is history, never taken back.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("complete"));
  fx.putText("F/do-dishes-old999.md", task("complete").replace("id: abc123", "id: old999\nspawnedFrom: abc123").replace("completed: false", "completed: true"));
  const res = await afterUncomplete(app, app.vault.getAbstractFileByPath(SRC));
  __eq([res.removedDues.length, res.kept, notes(fx).length], [0, 0, 2], "completed occurrence untouched");
}

// 4. spawning twice for the same due makes one copy (double tick / redo).
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("complete"));
  const f = app.vault.getAbstractFileByPath(SRC);
  const plan = { dueBefore: "2026-12-10", rolledTo: null, spawnNextIso: "2026-12-11", archive: false, nextWhen: 1 };
  const a = await finishCompletion(app, f, plan, mint);
  const b = await finishCompletion(app, f, plan, mint);
  __eq([notes(fx).length, a?.path === b?.path], [2, true], "the second spawn hands back the first");
}

// 5. archive mode: undo takes back THIS due's snapshot, not an older one.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("archive"));
  fx.putText("F/archive/do-dishes-arc111.md", task("archive").replace("id: abc123", "id: arc111\narchivedFrom: abc123").replace("due: 2026-12-10", "due: 2026-12-09").replace("completed: false", "completed: true"));
  const f = app.vault.getAbstractFileByPath(SRC);
  let plan: any = null;
  await app.fileManager.processFrontMatter(f, (fm: any) => { plan = applyCompleteFm(fm); });
  await finishCompletion(app, f, plan, mint);
  __eq(notes(fx, "F/archive/").length, 2, "the snapshot is filed");
  // the undo restores the due first, as the callers do
  await app.fileManager.processFrontMatter(f, (fm: any) => { fm.due = "2026-12-10"; });
  const res = await undoCompletionCopies(app, f, plan);
  __eq([res.removedSnapshots, notes(fx, "F/archive/")], [1, ["F/archive/do-dishes-arc111.md"]], "only this occurrence's snapshot goes");
}

// 6. the un-complete's undo re-spawns what it took back.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("complete"));
  const f = app.vault.getAbstractFileByPath(SRC);
  await toggleTaskFile(app, f, mint);
  await app.fileManager.processFrontMatter(f, (fm: any) => { fm.completed = false; });
  const res = await afterUncomplete(app, f);
  await app.fileManager.processFrontMatter(f, (fm: any) => { fm.completed = true; });
  await respawnOccurrences(app, f, res.removedDues, mint);
  const back = notes(fx).filter((k) => k !== SRC);
  __eq([back.length, back[0] && fx.fm(back[0]).spawnedFrom], [1, "abc123"], "re-spawned, still linked");
}

// 7. clones / templates never carry the link.
__eq(["spawnedFrom", "archivedFrom"].every((k) => RESERVED_FRONTMATTER.includes(k)), true, "keys are reserved");

// 8. the copy is written with its own id in one create — never a copy of the
//    source (which carried the source's id until a second write fixed it).
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("complete"));
  const created: string[] = [];
  const realCreate = app.vault.create.bind(app.vault);
  app.vault.copy = async () => { throw new Error("copy used"); };
  app.vault.create = async (p: string, text: string) => { created.push(text); return realCreate(p, text); };
  await toggleTaskFile(app, app.vault.getAbstractFileByPath(SRC), mint);
  __eq([created.length, created.every((t) => !t.includes("id: abc123"))], [1, true], "one create, never with the source's id");
  __eq(fx.text(notes(fx).find((k) => k !== SRC)!)!.endsWith("---\nDo the dishes\n"), true, "body kept exactly");
}

// ---- Phase 2 review (o) round 2 (0.653.12) ----

// 9. (M1) a copy changed only in its frontmatter (due moved, put on Focus) is kept.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("complete"));
  const f = app.vault.getAbstractFileByPath(SRC);
  await toggleTaskFile(app, f, mint);
  const spawned = notes(fx).find((k) => k !== SRC)!;
  await app.fileManager.processFrontMatter(app.vault.getAbstractFileByPath(spawned), (fm: any) => { fm.due = "2026-12-20"; fm.focusDate = "2026-12-11"; });
  const res = await afterUncomplete(app, f);
  __eq([res.kept, notes(fx).length], [1, 2], "a copy with frontmatter changes stays");
}

// 10. (M3) the source's text edited after the tick: the untouched copy still goes.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("complete"));
  const f = app.vault.getAbstractFileByPath(SRC);
  await toggleTaskFile(app, f, mint);
  fx.putText(SRC, fx.text(SRC)!.replace("Do the dishes", "Do the dishes (used new soap)"));
  const res = await afterUncomplete(app, f);
  __eq([res.kept, res.removedDues.length, notes(fx)], [0, 1, [SRC]], "untouched copy taken back despite the source edit");
}

// 11. (M2) archive: filing the snapshot twice for one completion files one.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("archive"));
  const f = app.vault.getAbstractFileByPath(SRC);
  let plan: any = null;
  await app.fileManager.processFrontMatter(f, (fm: any) => { plan = applyCompleteFm(fm); });
  await finishCompletion(app, f, plan, mint);
  await finishCompletion(app, f, plan, mint);
  __eq(notes(fx, "F/archive/").length, 1, "one snapshot per completed due");
}

// 12. (M2) a kept copy whose due was moved: completing again doesn't make a second open copy.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("complete"));
  const f = app.vault.getAbstractFileByPath(SRC);
  const plan = { dueBefore: "2026-12-10", rolledTo: null, spawnNextIso: "2026-12-11", archive: false, nextWhen: 1 };
  const a = await finishCompletion(app, f, plan, mint);
  await app.fileManager.processFrontMatter(a, (fm: any) => { fm.due = "2026-12-15"; });
  await finishCompletion(app, f, plan, mint);
  __eq(notes(fx).filter((k) => k !== SRC && fx.fm(k).completed !== true).length, 1, "still one open occurrence");
}
__eq(RESERVED_FRONTMATTER.includes("occurrenceSig"), true, "the fingerprint key is reserved");

// ---- Phase 2 review (o) round 3 (0.653.12) ----

// 13. (M3) archive with no due: one snapshot, and undo takes it back.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("archive").replace("due: 2026-12-10\n", ""));
  const f = app.vault.getAbstractFileByPath(SRC);
  let plan: any = null;
  await app.fileManager.processFrontMatter(f, (fm: any) => { plan = applyCompleteFm(fm); });
  await finishCompletion(app, f, plan, mint);
  await finishCompletion(app, f, plan, mint);
  __eq(notes(fx, "F/archive/").length, 1, "no-due archive: one snapshot");
  const res = await undoCompletionCopies(app, f, plan);
  __eq([res.removedSnapshots, notes(fx, "F/archive/").length], [1, 0], "no-due archive: undo takes it back");
}

// 14. (M4) the interval sweep's spawn is the same file on two devices.
{
  const { spawnNextOccurrence, occurrenceId } = await import("../../src/recurrence-spawn");
  const one = async () => {
    const fx = fakeApp(); const app: any = fx.app;
    fx.putText(SRC, task("interval"));
    const id = occurrenceId("abc123", "2026-12-11");
    const c = await spawnNextOccurrence(app, app.vault.getAbstractFileByPath(SRC), "2026-12-11", () => id, { createdMs: Date.UTC(2026, 11, 11) });
    return { path: c!.path, text: fx.text(c!.path) };
  };
  const a = await one(), b = await one();
  __eq([a.path === b.path, a.text === b.text], [true, true], "same path and content on both devices");
  // the file already synced in (no spawnedFrom match yet) → reused, never a -2 twin
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("interval"));
  fx.putText(a.path, a.text!.replace("spawnedFrom: abc123", "spawnedFrom: other1"));
  const id = occurrenceId("abc123", "2026-12-11");
  const c = await spawnNextOccurrence(app, app.vault.getAbstractFileByPath(SRC), "2026-12-11", () => id, { createdMs: Date.UTC(2026, 11, 11) });
  __eq([c!.path, notes(fx).length], [a.path, 2], "existing fixed-id file reused");
}

// 15. (o r4 M2) a row drawn before the task rolled doesn't roll it again.
{
  const { toggleTaskFile } = await import("../../src/task-complete");
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("rollForward"));
  const f = app.vault.getAbstractFileByPath(SRC);
  const shownDue = Date.parse("2026-12-09T00:00:00");   // the row showed an older due
  const r = await toggleTaskFile(app, f, mint, false, shownDue);
  __eq([r, /due: 2026-12-10/.test(fx.text(SRC)!)], ["stale", true], "stale due → nothing written");
}

// 16. (o r5 H1) re-ticking an old occurrence whose successor is already DONE
//     makes no second copy.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("complete"));
  const f = app.vault.getAbstractFileByPath(SRC);
  await toggleTaskFile(app, f, mint);                        // A done → B
  const B = notes(fx).find((k) => k !== SRC)!;
  await toggleTaskFile(app, app.vault.getAbstractFileByPath(B), mint); // B done → C
  const before = notes(fx).length;                           // A, B, C
  await toggleTaskFile(app, f, mint);                        // untick A (B is done: kept)
  await toggleTaskFile(app, f, mint);                        // tick A again
  const open = notes(fx).filter((k) => fx.fm(k).completed !== true);
  __eq([notes(fx).length, open.length], [before, 1], "no new copy: only C open");
}

// 0.653.24 (review (o) r7 M3/M4): the spawned copy carries no completedAt, its
// id is fixed by (source, due) in keep-each mode, and a re-spawn keeps that id.
{
  const fx = fakeApp(); const app: any = fx.app;
  fx.putText(SRC, task("complete"));
  const f = app.vault.getAbstractFileByPath(SRC);
  await toggleTaskFile(app, f, mint);
  const copy = notes(fx).find((k) => k !== SRC)!;
  __eq(fx.fm(SRC).completedAt != null, true, "the source has its completion time");
  __eq(fx.fm(copy).completedAt, undefined, "the open copy has none");
  const id1 = String(fx.fm(copy).id);
  __eq(/^zz\d{4}$/.test(id1), false, "keep-each: not a minted (random) id");
  const res = await afterUncomplete(app, f);
  await respawnOccurrences(app, f, res.removedDues, mint);
  const again = notes(fx).find((k) => k !== SRC)!;
  __eq(String(fx.fm(again).id), id1, "a re-spawn keeps the same fixed id");
}

// 0.653.25 (review (o) r8 M2): the same archive completion on two devices
// (before sync) files ONE snapshot: the same id and path on both.
{
  const paths: string[] = [];
  for (const _dev of [1, 2]) {
    const fx = fakeApp(); const app: any = fx.app;
    fx.putText(SRC, task("archive"));
    const f = app.vault.getAbstractFileByPath(SRC);
    await toggleTaskFile(app, f, mint);
    paths.push(notes(fx, "F/archive/")[0]);
  }
  __eq(paths[0] != null && paths[0] === paths[1], true, "two devices: same snapshot path");
}
