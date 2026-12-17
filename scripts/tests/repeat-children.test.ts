/* 0.687.1 (RL-2): what the notes under a repeating task do when it repeats. */
import { fakeApp } from "./fake-app";
import { toggleTaskFile, completeTaskFile, missRepeatingFile, undoCompletionCopies, finishCompletion, afterUncomplete, respawnOccurrences } from "../../src/task-complete";
import { childrenFirst, describeChildRule, formatChildRule, parseChildRule, shiftDue } from "../../src/repeat-children-rules";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

__eq([parseChildRule("open, Reopen"), parseChildRule(["done"]), parseChildRule(undefined)],
  [{ open: true, done: false, notes: false, reopen: true }, { open: false, done: true, notes: false, reopen: false }, { open: false, done: false, notes: false, reopen: false }], "read");
__eq([formatChildRule(parseChildRule("reopen,x,open")), formatChildRule(parseChildRule(""))], ["open, reopen", ""], "written");
__eq([shiftDue("2026-06-09", "2026-06-10", "2026-06-17"), shiftDue("2026-06-09", "2026-06-10T09:00", "2026-06-10T15:00"), shiftDue(undefined, "a", "b"), shiftDue("2026-06-09", null, "2026-06-17")],
  ["2026-06-16", null, null, null], "a date moves by whole days");
{ // 08:00 stays 08:00 over a clock change (in any time zone)
  const d = new Date(shiftDue(new Date(2026, 9, 20, 8).toISOString(), "2026-10-21", "2026-11-04")!);
  __eq([d.getMonth(), d.getDate(), d.getHours()], [10, 3, 8], "the time of day holds");
}
__eq([describeChildRule(parseChildRule("open, done, notes"), true), describeChildRule(parseChildRule(""), true), describeChildRule(parseChildRule("notes"), true)],
  ["Unfinished tasks, finished tasks and other notes move to the next one, with everything under them.", "They stay with the finished one.", "Other notes move to the next one, with everything under them. The rest stays with the finished one."], "in words");

async function run(): Promise<void> {
  const A = "F/shop-aaa111.md", note = (id: string, parent: string, x: string) => `---\nid: ${id}\nparent: ${parent}\n${x}\n---\n${id}\n`;
  const OPEN = "task: true\ncompleted: false", DONE = "task: true\ncompleted: true\ncompletedAt: 2026-06-09T10:00:00.000Z";
  const setup = (mode: string, rule: string): any => {
    const fx = fakeApp(); const app: any = fx.app;
    app.metadataCache.getFileCache = (f: any) => (fx.files.has(f.path) ? { frontmatter: fx.fm(f.path) } : null);
    fx.putText(A, note("aaa111", "__root__", `due: 2099-06-10\nrepeat: every 7 days\nrepeatMode: ${mode}\n${rule ? `repeatChildren: ${rule}\n` : ""}task: true\ncompleted: false`));
    const kids: Record<string, string> = {
      open1: note("open1", "aaa111", OPEN), done1: note("done1", "aaa111", `${DONE}\ndue: 2099-06-09`), plain1: note("plain1", "aaa111", "x: 1"),
      deep1: note("deep1", "open1", DONE), deep2: note("deep2", "plain1", DONE), fail1: note("fail1", "aaa111", `${DONE}\noutcome: failed\nfailedAt: x\ntags: [failed]`),
      rep1: note("rep1", "aaa111", `${DONE}\nrepeat: daily\nrepeatMode: complete`), other: note("other", "__root__", DONE),
    };
    for (const [k, t] of Object.entries(kids)) fx.putText(`F/${k}.md`, t);
    const all = () => Object.fromEntries(Object.keys(kids).map((k) => [k, Object.fromEntries(Object.entries(fx.fm(`F/${k}.md`) as object).sort(([x], [y]) => (x < y ? -1 : 1)))])) as any;
    const next = () => [...fx.files.keys()].find((p: string) => p.startsWith("F/shop-") && p !== A);
    return { fx, app, f: app.vault.getAbstractFileByPath(A), all, next, nextId: () => fx.fm(next()).id };
  };
  const mint = () => "m1";
  const at = (all: any) => Object.entries(all).map(([k, m]: any) => `${k}<${m.parent}${m.completed === undefined ? "" : m.completed ? " x" : " o"}`);

  { // no rule: as before
    const z = setup("complete", ""); const before = z.all();
    await toggleTaskFile(z.app, z.f, mint);
    __eq(z.all(), before, "no rule: nothing under it is touched");
  }
  { // everything, reopened, then the tick taken back
    const z = setup("complete", "open, done, notes, reopen"); const before = z.all();
    await toggleTaskFile(z.app, z.f, mint);
    const n = z.nextId();
    __eq(at(z.all()), [`open1<${n} o`, `done1<${n} o`, `plain1<${n}`, "deep1<open1 o", "deep2<plain1 o", `fail1<${n} o`, "rep1<aaa111 x", "other<__root__ x"], "all moved and open again; another repeat's finished one stays");
    __eq([z.all().done1.due, z.all().done1.completedAt, z.all().fail1.outcome, z.all().fail1.tags, z.all().fail1.reopened], ["2099-06-16", undefined, undefined, undefined, undefined], "its due goes along; no longer failed");
    await toggleTaskFile(z.app, z.f, mint);
    __eq([z.all(), z.next()], [before, undefined], "unticked: every note is as it was, the next one is gone");
    await toggleTaskFile(z.app, z.f, mint);
    __eq(at(z.all())[0], `open1<${z.nextId()} o`, "ticked again: moved again");
  }
  { // only unfinished tasks
    const z = setup("interval", "open");
    await toggleTaskFile(z.app, z.f, mint); const n = z.nextId();
    __eq(at(z.all()), [`open1<${n} o`, "done1<aaa111 x", "plain1<aaa111", "deep1<open1 x", "deep2<plain1 x", "fail1<aaa111 x", "rep1<aaa111 x", "other<__root__ x"], "only the unfinished one moves, with what's under it");
  }
  { // a note done, or one moved, since: kept that way when the tick is taken back
    const z = setup("complete", "open, done, reopen");
    await toggleTaskFile(z.app, z.f, mint);
    await completeTaskFile(z.app, z.app.vault.getAbstractFileByPath("F/done1.md"), mint);
    const when = z.all().done1.completedAt;
    await z.app.fileManager.processFrontMatter(z.app.vault.getAbstractFileByPath("F/open1.md"), (m: any) => { m.parent = "other"; });
    await toggleTaskFile(z.app, z.f, mint);
    __eq([z.all().done1.parent, z.all().done1.completed, z.all().done1.completedAt === when, z.all().open1.parent, z.all().done1.repeatCarried?.map((c: any) => c.back === when)], ["aaa111", true, true, "other", [true]], "later changes stay");
  }
  { // a note the user put under the next one keeps it, and all its notes
    const z = setup("complete", "open");
    await toggleTaskFile(z.app, z.f, mint); const n = z.nextId();
    z.fx.putText("F/mine.md", note("mine", n, "x: 1"));
    await toggleTaskFile(z.app, z.f, mint);
    __eq([z.nextId(), z.all().open1.parent], [n, n], "the next one was used: it stays, with what moved there");
  }
  for (const mode of ["rollForward", "archive"]) { // the same note goes on
    const z = setup(mode, "open, done, notes, reopen"); const before = z.all();
    const plan: any = await completeTaskFile(z.app, z.f, mint);
    __eq(at(z.all()), ["open1<aaa111 o", "done1<aaa111 o", "plain1<aaa111", "deep1<open1 o", "deep2<plain1 o", "fail1<aaa111 o", "rep1<aaa111 x", "other<__root__ x"], `${mode}: finished ones are open again, nothing moves`);
    const after = z.all();
    await undoCompletionCopies(z.app, z.f, plan);
    __eq(z.all(), before, `${mode}: undo`);
    await finishCompletion(z.app, z.f, plan, mint);
    __eq(z.all(), after, `${mode}: redo`);
  }
  { // undo of an untick
    const z = setup("complete", "open, reopen");
    await toggleTaskFile(z.app, z.f, mint); const after = at(z.all());
    await z.app.fileManager.processFrontMatter(z.f, (m: any) => { m.completed = false; });
    const { removedDues } = await afterUncomplete(z.app, z.f);
    await z.app.fileManager.processFrontMatter(z.f, (m: any) => { m.completed = true; });
    await respawnOccurrences(z.app, z.f, removedDues, mint);
    __eq(at(z.all()), after, "undoing an untick moves them to the next one again");
  }
  { // 0.687.2: the finished one got another due before the tick was taken back
    const z = setup("complete", "open, done, notes"); const before = z.all();
    await toggleTaskFile(z.app, z.f, mint);
    await z.app.fileManager.processFrontMatter(z.f, (m: any) => { m.due = "2099-06-12"; });
    await toggleTaskFile(z.app, z.f, mint);
    __eq([z.all(), z.next()], [before, undefined], "another due: they still come back");
  }
  { // one can't be put back: the next one stays, with it
    const z = setup("complete", "open, notes");
    await toggleTaskFile(z.app, z.f, mint); const n = z.nextId(), pfm = z.app.fileManager.processFrontMatter, warn = console.warn;
    console.warn = () => {};
    z.app.fileManager.processFrontMatter = async (f: any, fn: any) => { if (f.path === "F/open1.md") throw new Error("busy"); return pfm.call(z.app.fileManager, f, fn); };
    await toggleTaskFile(z.app, z.f, mint); console.warn = warn;
    __eq([z.nextId(), z.all().open1.parent, z.all().plain1.parent], [n, n, "aaa111"], "the next one isn't trashed under a note");
  }
  { // two times in a row, taken back one after the other
    const z = setup("complete", "open"); const before = z.all();
    await toggleTaskFile(z.app, z.f, mint); const second = z.next(), f2 = z.app.vault.getAbstractFileByPath(second), n2 = z.nextId();
    await toggleTaskFile(z.app, f2, mint);
    const n3 = z.all().open1.parent;
    await toggleTaskFile(z.app, f2, mint); const mid = z.all().open1.parent;
    await toggleTaskFile(z.app, z.f, mint);
    __eq([n3 !== n2 && n3 !== "aaa111", mid === n2, z.all(), z.next()], [true, true, before, undefined], "back twice");
  }
  { // the same note, twice, with a task under it done in between
    const z = setup("rollForward", "reopen"); const before = z.all();
    const one: any = await completeTaskFile(z.app, z.f, mint);
    await completeTaskFile(z.app, z.app.vault.getAbstractFileByPath("F/done1.md"), mint); const mid = z.all();
    const two: any = await completeTaskFile(z.app, z.f, mint);
    __eq([z.all().done1.completed, z.all().done1.due], [false, "2099-06-23"], "opened again, a week further");
    await undoCompletionCopies(z.app, z.f, two);
    __eq(z.all(), mid, "back once");
    await z.app.fileManager.processFrontMatter(z.app.vault.getAbstractFileByPath("F/done1.md"), (m: any) => { m.completed = false; delete m.completedAt; });
    await undoCompletionCopies(z.app, z.f, one);
    __eq(z.all(), before, "back twice, the same note");
  }
  { // a missed one reopened and done late: its next one is there already, with its share
    const z = setup("complete", "open, done, reopen");
    await z.app.fileManager.processFrontMatter(z.f, (m: any) => { m.due = "2026-01-01"; m.failIfOverdue = true; });
    await missRepeatingFile(z.app, z.f, Date.now(), mint); const n = z.nextId();
    await toggleTaskFile(z.app, z.f, mint); // reopened
    z.fx.putText("F/late.md", note("late", "aaa111", OPEN));
    await toggleTaskFile(z.app, z.f, mint); // done late
    __eq([z.fx.fm("F/late.md").parent, z.all().open1.parent, z.nextId()], ["aaa111", n, n], "what's under it now stays with it");
  }
  for (const [rule, mode] of [["done, reopen", "complete"], ["open", "complete"], ["reopen", "rollForward"]]) { // 0.687.3: finished for the next time, then the tick taken back and made again
    const z = setup(mode, rule), id = rule === "open" ? "open1" : "done1";
    const plan: any = await completeTaskFile(z.app, z.f, mint), kid = z.app.vault.getAbstractFileByPath(`F/${id}.md`);
    await completeTaskFile(z.app, kid, mint);
    const done = { ...z.all()[id], repeatCarried: 0 };
    for (let i = 0; i < 2; i++) {
      if (mode === "complete") await toggleTaskFile(z.app, z.f, mint); else await undoCompletionCopies(z.app, z.f, plan);
      __eq([z.all()[id].parent, z.all()[id].completed, z.all()[id].due], ["aaa111", true, done.due], `${mode}, ${rule}: back, still finished`);
      if (mode === "complete") await toggleTaskFile(z.app, z.f, mint); else await finishCompletion(z.app, z.f, plan, mint);
      __eq({ ...z.all()[id], repeatCarried: 0 }, done, `${mode}, ${rule}: there again, still finished, same due`);
    }
  }
  { // 0.687.4: two times, done in between: both ticks taken back, and made again
    const z = setup("complete", "open"), kid = () => z.all().open1;
    await toggleTaskFile(z.app, z.f, mint); const n2 = z.nextId(), f2 = z.app.vault.getAbstractFileByPath(z.next());
    await toggleTaskFile(z.app, f2, mint); const n3 = kid().parent;
    await completeTaskFile(z.app, z.app.vault.getAbstractFileByPath("F/open1.md"), mint);
    await toggleTaskFile(z.app, f2, mint); const a = kid().parent;
    await toggleTaskFile(z.app, z.f, mint);
    __eq([a, kid().parent, kid().completed, z.next()], [n2, "aaa111", true, undefined], "back twice, still finished");
    await toggleTaskFile(z.app, z.f, mint); const b = kid().parent;
    await toggleTaskFile(z.app, z.app.vault.getAbstractFileByPath(z.next()), mint);
    __eq([b, kid().parent, kid().completed], [n2, n3, true], "there again, twice");
  }
  { // 0.687.4: finished ahead, taken back, then done again for this time: opened for the next
    const z = setup("complete", "done, reopen"), kid = z.app.vault.getAbstractFileByPath("F/done1.md");
    await toggleTaskFile(z.app, z.f, mint); await completeTaskFile(z.app, kid, mint); await toggleTaskFile(z.app, z.f, mint);
    await z.app.fileManager.processFrontMatter(kid, (m: any) => { m.completedAt = "2099-01-01T00:00:00.000Z"; });
    await toggleTaskFile(z.app, z.f, mint);
    __eq([z.all().done1.parent, z.all().done1.completed], [z.nextId(), false], "another finish: opened again");
  }
  { // 0.687.4: its next one is there already: nothing goes there
    const z = setup("complete", "open");
    await toggleTaskFile(z.app, z.f, mint); const n = z.nextId();
    await z.app.fileManager.processFrontMatter(z.f, (m: any) => { m.completed = false; delete m.completedAt; });
    z.fx.putText("F/late.md", note("late", "aaa111", OPEN));
    const plan: any = await completeTaskFile(z.app, z.f, mint);
    __eq([z.fx.fm("F/late.md").parent, z.nextId()], ["aaa111", n], "a next one made before gets no more");
    await undoCompletionCopies(z.app, z.f, plan, new Set([z.f.path, z.next()]));
    __eq([z.fx.fm("F/late.md").parent, z.all().open1.parent], ["aaa111", n], "and its undo moves nothing");
  }
  { // 0.687.3: one the cache hasn't read yet moves too
    const z = setup("complete", "open"), get = z.app.metadataCache.getFileCache;
    z.app.metadataCache.getFileCache = (f: any) => (f.path === "F/open1.md" ? null : get(f));
    await toggleTaskFile(z.app, z.f, mint);
    __eq(z.all().open1.parent, z.nextId(), "not in the cache: read from the file");
  }
  { // 0.687.3: a task and its next one, both open, ticked and undone in one step
    const z = setup("complete", "");
    await toggleTaskFile(z.app, z.f, mint); const second = z.next(), f2 = z.app.vault.getAbstractFileByPath(second);
    await z.app.fileManager.processFrontMatter(z.f, (m: any) => { m.completed = false; delete m.completedAt; });
    const plan: any = await completeTaskFile(z.app, z.f, mint);
    await undoCompletionCopies(z.app, z.f, plan, new Set([z.f.path, f2.path]));
    __eq(z.next(), second, "the next one was there before: it stays");
  }
  { // ticked together: the ones under it first
    const up: Record<string, string | null> = { a: null, b: "a", c: "b", d: null, x: "y", y: "x" };
    __eq([childrenFirst(["a", "b", "d", "c"], (k) => k, (k) => up[k]), childrenFirst(["x", "a"], (k) => k, (k) => up[k])], [["c", "b", "a", "d"], ["x", "a"]], "deepest first, else as they were; a loop ends");
  }
  { // missed: the same rule; and nothing when no copy can be made
    const past = async (z: any) => z.app.fileManager.processFrontMatter(z.f, (m: any) => { m.due = "2026-01-01"; m.failIfOverdue = true; });
    const z = setup("complete", "open"); await past(z);
    await missRepeatingFile(z.app, z.f, Date.now(), mint);
    __eq(z.all().open1.parent, z.nextId(), "missed: they move too");
    const y = setup("archive", "reopen"); await past(y); const before = y.all(), err = console.error; console.error = () => {};
    y.app.vault.create = async () => { throw new Error("full"); };
    await missRepeatingFile(y.app, y.f, Date.now(), mint).catch(() => {}); console.error = err;
    __eq(y.all(), before, "not written: the notes under it are left alone");
  }
}
await run();
