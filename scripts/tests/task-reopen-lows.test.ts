/* 0.665.1 (review lows, tasks): reopening a task, the copies a tick makes, and
 * what the sweep does by itself. */
import { fakeApp } from "./fake-app";
import { toggleTaskFile, completeTaskFile, finishCompletion, afterUncomplete, autoCompleteFile } from "../../src/task-complete";
import { applyCompleteFm, applyUncompleteFm, applyFailFm, applyAutoDoneFm, sweepVerdict } from "../../src/task-complete-fm";
import { missOccurrence, spawnNextOccurrence, occurrenceSig } from "../../src/recurrence-spawn";
import { snapKeys, restoreKeys, TASK_UNDO_KEYS } from "../../src/fm-undo";
import { setPickedDue, successorId } from "../../src/recurrence";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
async function run(): Promise<void> {
  const setup = (files: Record<string, string>): any => {
    const fx = fakeApp(); const app: any = fx.app; let n = 0;
    app.metadataCache.getFileCache = (f: any) => (fx.files.has(f.path) ? { frontmatter: fx.fm(f.path) } : null);
    for (const [p, fm] of Object.entries(files)) fx.putText(p, `---\n${fm}\n---\nDishes\n`);
    return { fx, app, get: (p: string) => app.vault.getAbstractFileByPath(p), mint: () => `mm000${++n}`, list: () => [...fx.files.keys()].filter((p: string) => p.endsWith(".md")).sort() };
  };
  const A = "F/dishes-aaa111.md", base = "id: aaa111\nparent: __root__\ndue: 2099-04-01\nrepeat: daily\ntags: [task]\ncompleted: false";

  // L66, L314, L113 / L135 / L175: what reopening leaves.
  const un = (fm: Record<string, unknown>): Record<string, unknown> => { applyUncompleteFm(fm); return fm; };
  __eq(un({ completed: true, completedAt: "x" }), { completed: false }, "a task only by its checkbox stays one");
  __eq(un({ text: 1 }), { text: 1 }, "a note that isn't done isn't made a task");
  const failed: Record<string, unknown> = { due: "2026-01-01", tags: ["task", "home"], completed: false };
  const was = snapKeys(failed, TASK_UNDO_KEYS);
  applyFailFm(failed, 0);
  __eq([failed.tags, failed.outcome, failed.completed], [["task", "home", "failed"], "failed", true], "failed by the sweep");
  __eq(un(failed), { due: "2026-01-01", tags: ["task", "home"], completed: false, reopened: true }, "reopened: not failed any more, and left open");
  __eq(un({ completed: true, tags: ["failed"] }), { completed: false, tags: ["failed"] }, "a tag the user wrote stays");
  __eq(was.tags, ["task", "home"], "undo keeps the tags too");
  { // a tag added since the step is neither lost nor reported
    const fm: Record<string, unknown> = { tags: ["task"], completed: false };
    const b = snapKeys(fm, TASK_UNDO_KEYS); applyCompleteFm(fm); const w = snapKeys(fm, TASK_UNDO_KEYS);
    fm.tags = ["task", "new"];
    __eq([restoreKeys(fm, TASK_UNDO_KEYS, b, w), fm.tags, fm.completed], [[], ["task", "new"], false], "undo leaves a later tag alone");
  }
  const picked: Record<string, unknown> = { due: "2026-01-01", reopened: true }; setPickedDue(picked, "2026-01-05");
  __eq(picked, { due: "2026-01-05" }, "a new due: the sweep looks after it again");

  { // L114: a missed occurrence reopened; the one after it stays
    const { app, fx, get, list } = setup({ [A]: `${base.replace("2099-04-01", "2026-04-01")}\nrepeatMode: interval` });
    const next = { iso: "2026-04-02", id: successorId("aaa111"), createdMs: 1 };
    __eq(await missOccurrence(app, get(A), 5, "2026-04-01", next), true, "closed as missed");
    const B = list().find((p: string) => p !== A)!;
    __eq([fx.fm(B).completed, fx.fm(A).missed], [false, true], "the next one is an open task");
    await toggleTaskFile(app, get(A), () => "x");
    __eq([list().length, fx.fm(A).reopened, fx.fm(A).missed], [2, true, undefined], "reopened: both open");
    await toggleTaskFile(app, get(A), () => "x");
    __eq([list().length, fx.fm(A).reopened], [2, true], "done: no third one");
    await toggleTaskFile(app, get(A), () => "x");
    __eq([list().length, fx.fm(A).reopened], [2, true], "and unticked again: both still open");
  }
  { // L89 / L133
    const { app, get, list } = setup({ [A]: `${base}\nrepeatMode: interval` });
    __eq([await missOccurrence(app, get(A), 5, "2099-03-31", { iso: "x", id: "y", createdMs: 1 }), list().length], [false, 1], "snoozed since the sweep read it: left alone");
    await app.fileManager.processFrontMatter(get(A), (m: any) => { delete m.repeat; });
    __eq(await missOccurrence(app, get(A), 5, "2099-04-01", { iso: "x", id: "y", createdMs: 1 }), false, "its repeat taken off since: left alone");
  }
  { // L155
    const { app, fx, get, list } = setup({ [A]: `${base}\nrepeatMode: interval` });
    fx.hooks.failCreate = () => true;
    let threw = false;
    try { await missOccurrence(app, get(A), 5, "2099-04-01", { iso: "2099-04-02", id: "zz1234", createdMs: 1 }); } catch { threw = true; }
    __eq([threw, list().length, fx.fm(A).completed, fx.fm(A).missed], [true, 1, false, undefined], "no next one could be written: still open, tried again");
  }
  { // L288: an untick while the tick's copy is being written
    const { app, get, list, mint } = setup({ [A]: `${base}\nrepeatMode: complete` });
    const create = app.vault.create.bind(app.vault);
    app.vault.create = async (...a: any[]) => { await new Promise((r) => setTimeout(r, 30)); return create(...a); };
    const tick = completeTaskFile(app, get(A), mint);
    await new Promise((r) => setTimeout(r, 10));
    await toggleTaskFile(app, get(A), mint);
    await tick;
    __eq(list(), [A], "untick takes it back all the same");
  }
  { // L154: a done task in the archive, unticked there
    const B = "F/dishes-bbb222.md", AA = "F/archive/dishes-aaa111.md";
    const { app, fx, get, list, mint } = setup({ [A]: `${base}\nrepeatMode: complete` });
    await toggleTaskFile(app, get(A), mint);
    const copy = list().find((p: string) => p !== A)!;
    await app.vault.adapter.mkdir("F/archive"); await app.vault.adapter.rename(A, AA);
    await toggleTaskFile(app, get(AA), mint);
    __eq([list(), B in fx.files], [[AA], false], `takes back ${copy ? "its copy" : "nothing"}`);
  }
  { // L174: the snapshot is there but not indexed yet
    const { app, get, list, mint } = setup({ [A]: `${base}\nrepeatMode: archive` });
    const plan: any = { dueBefore: "2099-04-01", rolledTo: "2099-04-02", spawnNextIso: null, archive: true, nextWhen: 1 };
    await finishCompletion(app, get(A), plan, mint);
    const folder = app.vault.getAbstractFileByPath.bind(app.vault);
    app.vault.getAbstractFileByPath = (p: string) => (p === "F/archive" ? null : folder(p));
    await finishCompletion(app, get(A), plan, mint);
    __eq(list().length, 2, "one snapshot");
  }
  { // L173: another note already has the fixed id
    const id = successorId("aaa111");
    const { app, get, fx } = setup({ [A]: base, [`F/other-${id}.md`]: `id: ${id}\nparent: __root__` });
    const c = await spawnNextOccurrence(app, get(A), "2099-04-02", () => id, { createdMs: 1 });
    __eq(c != null && fx.fm(c.path).id !== id, true, "a fresh id instead");
  }
  { // L196: the pins go with the open one, and come back; reactions and the import id stay put
    const own = 'reactions:\n  x: [me]\nstashpadAppId: app1';
    const { app, fx, get, list, mint } = setup({ [A]: `${base}\nrepeatMode: complete\nlistPinned: bottom\npinned: true\npinnedAt: 5\npinAlias: Chores\n${own}` });
    const pins = (p: string) => ["listPinned", "pinned", "pinnedAt", "pinAlias", "stashpadAppId"].map((k) => fx.fm(p)[k] ?? null);
    const before = pins(A);
    await toggleTaskFile(app, get(A), mint);
    const B = list().find((p: string) => p !== A)!;
    __eq([pins(A), pins(B), fx.fm(B).reactions ?? null], [[null, null, null, null, "app1"], ["bottom", true, 5, "Chores", null], null], "ticked: the next one is pinned, the done one isn't");
    await toggleTaskFile(app, get(A), mint);
    __eq([list().length, pins(A)], [1, before], "unticked: pinned again");
    const z = setup({ [A]: `${base}\nrepeatMode: archive\npinned: true\npinnedAt: 5\n${own}` });
    await toggleTaskFile(z.app, z.get(A), z.mint);
    const S = z.list().find((p: string) => p !== A)!;
    __eq([z.fx.fm(A).pinned, z.fx.fm(S).pinned ?? null, z.fx.fm(S).stashpadAppId ?? null], [true, null, null], "archived copy: not pinned");
  }
  { // 0.665.3: your own tick and untick of an "Auto-complete after" task, and the sweep's
    const auto = `${base.replace("2099-04-01", "2026-04-01")}\nrepeatMode: complete\nautoDoneAfter: 1h\npinned: true`;
    const { app, fx, get, list, mint } = setup({ [A]: auto });
    await toggleTaskFile(app, get(A), mint); await toggleTaskFile(app, get(A), mint);
    __eq([list(), fx.fm(A).reopened, fx.fm(A).pinned], [[A], "late", true], "your own late tick unticked: the copy goes, the pin is back, the sweep leaves it");
    await toggleTaskFile(app, get(A), mint); await toggleTaskFile(app, get(A), mint);
    __eq([list(), fx.fm(A).reopened], [[A], "late"], "and again");
    const now = Date.now();
    await autoCompleteFile(app, get(A), now, mint);
    __eq(fx.fm(A).completed, false, "left open");
    await app.fileManager.processFrontMatter(get(A), (m: any) => setPickedDue(m, "2026-04-02"));
    await autoCompleteFile(app, get(A), now, mint);
    __eq([list().length, fx.fm(A).completed, fx.fm(A).autoDone], [2, true, true], "the sweep's: done, with a next one");
    const B = list().find((p: string) => p !== A)!;
    __eq([fx.fm(B).autoDone, fx.fm(B).completed], [undefined, false], "the next one is clean");
    await toggleTaskFile(app, get(A), mint);
    __eq([list().length, fx.fm(A).reopened, fx.fm(A).autoDone], [2, true, undefined], "reopened: stays open, both kept");
    await autoCompleteFile(app, get(A), now, mint);
    __eq(fx.fm(A).completed, false, "and the sweep leaves it");

    const z = setup({ [A]: auto }); z.fx.hooks.failCreate = () => true;
    let threw = false;
    try { await autoCompleteFile(z.app, z.get(A), now, z.mint); } catch { threw = true; }
    __eq([threw, z.fx.fm(A).completed, z.fx.fm(A).autoDone, sweepVerdict(z.fx.fm(A), now)], [true, false, undefined, "resolve"], "no next one could be written: tried again");
  }
  { // the user's own tick, before and after the deadline
    const at = (h: number) => new Date(2026, 5, 10, h).getTime(), due = new Date(at(9)).toISOString();
    const un2 = (o: object, h: number) => { const m: Record<string, unknown> = { due, completed: true, completedAt: "x", ...o }; applyUncompleteFm(m, at(h)); return [m.reopened ?? null, sweepVerdict(m, at(h))]; };
    __eq([un2({ autoDoneAfter: "1h" }, 8), un2({ autoDoneAfter: "1h" }, 12), un2({ failIfOverdue: true }, 12), un2({}, 12)], [[null, null], ["late", null], ["late", null], [null, null]], "reopened after the deadline: stays open");
  }
  for (const extra of ["", "\nautoDoneAfter: 1h"]) { // 0.665.5: an interval task ticked on time, unticked after its window
    const { app, fx, get, list, mint } = setup({ [A]: `${base.replace("2099-04-01", "2026-04-01")}\nrepeatMode: interval${extra}` });
    await toggleTaskFile(app, get(A), mint); await toggleTaskFile(app, get(A), mint);
    __eq([list().length, fx.fm(A).completed, fx.fm(A).reopened, sweepVerdict(fx.fm(A), Date.now())], [2, false, true, null], `interval${extra ? " with auto-complete" : ""}: it stays open and the series goes on`);
    const z = setup({ [A]: `${base}\nrepeatMode: interval${extra}` });
    await toggleTaskFile(z.app, z.get(A), z.mint); await toggleTaskFile(z.app, z.get(A), z.mint);
    __eq([z.list().length, z.fx.fm(A).reopened], [1, undefined], "inside its window: the copy is taken back");
  }
  { // read again inside the write
    const now = new Date(2026, 5, 10, 12).getTime(), past = new Date(2026, 5, 10, 9).toISOString();
    __eq([{ due: past, failIfOverdue: true, autoDoneAfter: "1h" }, { failIfOverdue: true }, { due: past }, { due: past, failIfOverdue: true, reopened: true }, { due: past, failIfOverdue: true, completed: true },
      { due: past, failIfOverdue: true, repeat: "daily" }, { due: past, autoDoneAfter: "1h" }, { due: past, autoDoneAfter: "5h" }, { due: "2026-06-10", failIfOverdue: true }].map((m) => sweepVerdict(m, now)),
    ["fail", null, null, null, null, null, "resolve", null, null], "what the sweep closes by itself");
    const f: Record<string, unknown> = { due: past, repeat: "daily", focusDate: "2026-06-10" };
    applyAutoDoneFm(f, now);
    __eq([(f.focusRolled as any)?.auto, f.autoDone], [true, undefined], "a roll by the sweep is marked for Focus");
  }
  { // ticked and unticked inside the archive; a folder that is itself called archive
    const AA = "F/archive/dishes-aaa111.md", T = "archive/dishes-aaa111.md";
    const { app, get, list, mint } = setup({ [AA]: `${base}\nrepeatMode: complete` });
    await toggleTaskFile(app, get(AA), mint); const two = list().length; await toggleTaskFile(app, get(AA), mint);
    __eq([two, list()], [2, [AA]], "in the archive: its copy is found and taken back");
    const y = setup({ [T]: `${base}\nrepeatMode: archive` });
    await toggleTaskFile(y.app, y.get(T), y.mint);
    __eq(y.list().map((p: string) => p.split("/").slice(0, -1).join("/")), ["archive/archive", "archive"], "a folder named archive: the snapshot goes in its own archive");
  }
  { // pinned again, ticked again: the copy that was kept gets the pin
    const { app, fx, get, list, mint } = setup({ [A]: `${base}\nrepeatMode: complete` });
    await toggleTaskFile(app, get(A), mint);
    const B = list().find((p: string) => p !== A)!;
    fx.putText(B, fx.text(B)!.replace("Dishes", "Dishes and pans"));
    await toggleTaskFile(app, get(A), mint);
    await app.fileManager.processFrontMatter(get(A), (m: any) => { m.pinned = true; });
    await toggleTaskFile(app, get(A), mint);
    __eq([list().length, fx.fm(A).pinned, fx.fm(B).pinned], [2, undefined, true], "the pin follows to a kept copy");
  }
  // L290
  __eq(occurrenceSig({ due: "x", okfChildren: ["a"] }, "b"), occurrenceSig({ due: "x" }, "b"), "links Stashpad writes aren't an edit");
  { // L81 / L109: the folder, not the vault
    // (a note of its own: the ones above were unticked already, which allows one look)
    const A = "F/dishes-ccc333.md";
    const { app, get, mint } = setup({ [A]: `${base.replace("aaa111", "ccc333")}\nrepeatMode: complete` });
    let walks = 0; const all = app.vault.getMarkdownFiles; app.vault.getMarkdownFiles = () => { walks++; return all(); };
    await toggleTaskFile(app, get(A), mint); await afterUncomplete(app, get(A)); await toggleTaskFile(app, get(A), mint);
    __eq(walks, 0, "no walk over every note, also ticked again after its next one was taken back");
  }
}
await run(); export {};
