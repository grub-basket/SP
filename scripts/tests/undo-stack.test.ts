// Run via `node scripts/tests/run.mjs`.
// 0.648.1 (continuous review, fix review of round 2): the undo list's handling
// of an undo that REFUSED (UndoRefused): it stays on top (pressing Undo again
// asks again, never undoes an older action); refused twice in a row it is set
// aside, so a refusal that can't clear doesn't hide every older undo; a
// refused redo stays on the redo list; any other failure stays retryable.

import { UndoStack, UndoRefused, undoListEntry, undoRefusedWords, countPutUnder, countLockedPutUnder, lockedBaseline } from "../../src/undo-stack";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

async function caught(p: Promise<unknown>): Promise<unknown> {
  try { await p; return null; } catch (e) { return e; }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

{
  // One Undo / Redo at a time: a second press during a slow one doesn't undo
  // the next-older action (the running one is off the list while it runs).
  const s = new UndoStack();
  const log: string[] = [];
  s.push({ label: "older", undo: async () => { log.push("older"); } });
  s.push({ label: "merge", undo: async () => { await sleep(30); throw new UndoRefused("edited"); } });
  const [e1, e2] = await Promise.all([caught(s.undo()), caught(s.undo())]);
  assert(e1 instanceof UndoRefused && !(e1 as UndoRefused).busy, "race: the slow one refuses");
  assert(e2 instanceof UndoRefused && (e2 as UndoRefused).busy && (e2 as UndoRefused).unsaid, "race: the second press is a busy refusal the caller shows");
  eq(log, [], "race: the older action was NOT undone");
  eq(s.peekUndoLabel(), "merge", "race: the refused one is back on top");
  assert(!s.canRedo(), "race: nothing moved to redo");
  const r = await caught((async () => { const p = s.redo(); return p; })());
  assert(r === null, "redo with nothing to redo resolves (null)");
}

{
  // Refusals count only IN A ROW: refuse, ordinary failure, refuse = a first refusal.
  const s = new UndoStack();
  let mode = 0;
  const origErr = console.error; console.error = () => { /* expected */ };
  try {
    s.push({ label: "x", undo: async () => { if (mode === 1) throw new Error("EBUSY"); throw new UndoRefused("edited"); } });
    await caught(s.undo()); mode = 1; await caught(s.undo()); mode = 0;
    const e = await caught(s.undo());
    assert(e instanceof UndoRefused && !(e as UndoRefused).setAside, "refuse / fail / refuse: not set aside");
    eq(s.peekUndoLabel(), "x", "…and it stays on top");
  } finally { console.error = origErr; }
}

{
  const s = new UndoStack();
  const log: string[] = [];
  let refuse = true;
  s.push({ label: "older", undo: async () => { log.push("older"); } });
  s.push({ label: "move", undo: async () => { if (refuse) throw new UndoRefused("edited"); log.push("move"); } });
  const e1 = await caught(s.undo());
  assert(e1 instanceof UndoRefused && !(e1 as UndoRefused).setAside, "first refusal: thrown, not set aside");
  eq(s.peekUndoLabel(), "move", "…the refused action stays on top");
  assert(!s.canRedo(), "…and nothing moves to redo");
  refuse = false;
  await s.undo();
  eq(log, ["move"], "once the edit is put back, Undo runs it");
  eq(s.peekRedoLabel(), "move", "…and it moves to redo");
}

{
  const s = new UndoStack();
  const log: string[] = [];
  s.push({ label: "older", undo: async () => { log.push("older"); } });
  s.push({ label: "stuck", undo: async () => { throw new UndoRefused("locked note unlocked since"); } });
  await caught(s.undo());
  const e2 = await caught(s.undo());
  assert(e2 instanceof UndoRefused && (e2 as UndoRefused).setAside, "second refusal in a row: set aside");
  eq(s.peekUndoLabel(), "older", "…the older action is on top now");
  assert(!s.canRedo(), "…the set-aside action isn't redoable");
  await s.undo();
  eq(log, ["older"], "Undo now undoes the older action");
}

{
  // Live test of 0.648.3: the first reason cleared, a different one next is
  // still a first refusal; the same one again then sets it aside.
  const s = new UndoStack();
  let why = "a note was put under them";
  s.push({ label: "older", undo: async () => { /* */ } });
  s.push({ label: "move", undo: async () => { throw new UndoRefused(why); } });
  await caught(s.undo());
  why = "another file is where it goes back";
  const e2 = await caught(s.undo());
  assert(e2 instanceof UndoRefused && !(e2 as UndoRefused).setAside, "a different reason the second time: not set aside");
  eq(s.peekUndoLabel(), "move", "…it stays on top");
  const e3 = await caught(s.undo());
  assert(e3 instanceof UndoRefused && (e3 as UndoRefused).setAside, "the same reason twice in a row: set aside");
  eq(s.peekUndoLabel(), "older", "…the older action is on top now");
}

{
  // The same through undoListEntry (merge / unmerge / split): a refusal
  // returned as { refused } keeps its words for that comparison.
  const s = new UndoStack();
  let why = "a note was put under them";
  s.push({ label: "older", undo: async () => { /* */ } });
  s.push({ label: "merge", undo: undoListEntry(async () => ({ refused: why })) });
  const e1 = await caught(s.undo());
  eq((e1 as Error).message, "a note was put under them", "undoListEntry: the refusal carries the operation's words");
  why = "a moved note was edited";
  const e2 = await caught(s.undo());
  assert(e2 instanceof UndoRefused && !(e2 as UndoRefused).setAside, "undoListEntry: a new reason isn't a second refusal");
  const e3 = await caught(s.undo());
  assert(e3 instanceof UndoRefused && (e3 as UndoRefused).setAside, "undoListEntry: the same reason twice sets it aside");
}

{
  // A new action in between resets the count: the refusal after it is a first one.
  const s = new UndoStack();
  const stuck = { label: "stuck", undo: async () => { throw new UndoRefused("x"); } };
  s.push(stuck);
  await caught(s.undo());
  s.push({ label: "newer", undo: async () => { /* */ } });
  await s.undo();          // undoes "newer" (succeeds)
  const e = await caught(s.undo());
  assert(e instanceof UndoRefused && !(e as UndoRefused).setAside, "a success in between: the next refusal is a first one again");
  eq(s.peekUndoLabel(), "stuck", "…and it stays on top");
}

{
  // An ordinary failure stays retryable, never set aside.
  const s = new UndoStack();
  const origErr = console.error; console.error = () => { /* expected */ };
  try {
    s.push({ label: "flaky", undo: async () => { throw new Error("EBUSY"); } });
    await caught(s.undo());
    const e = await caught(s.undo());
    assert(e instanceof Error && !(e instanceof UndoRefused), "an ordinary failure is rethrown as is");
    eq(s.peekUndoLabel(), "flaky", "…and stays on top however often it fails");
  } finally { console.error = origErr; }
}

{
  // A refused redo stays on the redo list.
  const s = new UndoStack();
  let refuse = true;
  s.push({ label: "cut", undo: async () => { /* */ }, redo: async () => { if (refuse) throw new UndoRefused("source edited"); } });
  await s.undo();
  const e = await caught(s.redo());
  assert(e instanceof UndoRefused, "refused redo: thrown");
  eq(s.peekRedoLabel(), "cut", "…stays on the redo list");
  assert(!s.canUndo(), "…and isn't put back on the undo list");
  refuse = false;
  await s.redo();
  eq(s.peekUndoLabel(), "cut", "once allowed, Redo runs it");
}

{
  // "Already running" never counts toward setting an entry aside.
  const s = new UndoStack();
  let state: void | false | "busy" = "busy";
  s.push({ label: "older", undo: async () => { /* */ } });
  s.push({ label: "merge", undo: undoListEntry(async () => state) });
  for (let i = 0; i < 3; i++) {
    const e = await caught(s.undo());
    assert(e instanceof UndoRefused && (e as UndoRefused).busy && !(e as UndoRefused).setAside, `busy ${i + 1}: thrown as busy, not set aside`);
  }
  eq(s.peekUndoLabel(), "merge", "…the entry stays on top through any number of busy presses");
  state = false;
  const r1 = await caught(s.undo());
  assert(r1 instanceof UndoRefused && !(r1 as UndoRefused).busy && !(r1 as UndoRefused).setAside, "a real refusal after busy ones is a first refusal");
  state = undefined;
  await s.undo();
  eq(s.peekRedoLabel(), "merge", "undefined from the operation = undone");
}

{
  eq(undoRefusedWords("merge", 1), "Nothing was undone: a note the merge moved or made changed since, and undoing would put the older copies back over it (or trash it).", "message: one edited note");
  eq(undoRefusedWords("split", 0, 2), "Nothing was undone: 2 locked notes the split moved were unlocked or replaced since, so they can't go back as they were.", "message: locked notes only");
  assert(undoRefusedWords("unmerge", 2, 1).includes("; and a locked note the unmerge moved was unlocked"), "message: both");
}

{
  // Third fix review of round 2: an action pushed while an Undo runs (a note
  // typed during a slow merge check). Refused: the running entry goes back
  // UNDER the newer action, and doesn't count as "refused twice in a row".
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const s = new UndoStack();
  let undone = "";
  s.push({ label: "older", undo: async () => { undone += "older,"; } });
  s.push({ label: "merge", undo: async () => { await sleep(20); throw new UndoRefused("edited"); } });
  const p = caught(s.undo());
  await sleep(2);
  assert(s.isBusy(), "isBusy while the undo runs");
  s.push({ label: "new note", undo: async () => { undone += "new,"; } });
  const e = await p;
  assert(e instanceof UndoRefused && !(e as UndoRefused).setAside, "refused, not set aside");
  eq(s.peekUndoLabel(), "new note", "the newer action stays on top");
  await s.undo();
  eq(undone, "new,", "the next press undoes the newer action");
  const e2 = await caught(s.undo());
  assert(e2 instanceof UndoRefused && !(e2 as UndoRefused).setAside, "the merge's next refusal is a first one again (a newer action came between)");
  eq(s.peekUndoLabel(), "merge", "…and it stays on the list");
}

{
  // Undone while a newer action was pushed: nothing to redo (a push clears it).
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const s = new UndoStack();
  s.push({ label: "cut paste", undo: async () => { await sleep(20); }, redo: async () => { /* */ } });
  const q = s.undo();
  await sleep(2);
  s.push({ label: "new note", undo: async () => { /* */ } });
  await q;
  assert(!s.canRedo(), "no redo after a newer action");
  eq(s.peekUndoLabel(), "new note", "the newer action is on top");
}

{
  // Redone while a newer action was pushed: it goes under the newer action.
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const s = new UndoStack();
  s.push({ label: "paste", undo: async () => { /* */ }, redo: async () => { await sleep(20); } });
  await s.undo();
  const q = s.redo();
  await sleep(2);
  s.push({ label: "new note", undo: async () => { /* */ } });
  await q;
  eq(s.peekUndoLabel(), "new note", "redone under the newer action");
  await s.undo();
  eq(s.peekUndoLabel(), "paste", "…and it's next");
  // A refused Redo while a newer action came: dropped from the (cleared) redo list.
  const t = new UndoStack();
  t.push({ label: "paste", undo: async () => { /* */ }, redo: async () => { await sleep(20); throw new UndoRefused("taken"); } });
  await t.undo();
  const r = caught(t.redo());
  await sleep(2);
  t.push({ label: "new note", undo: async () => { /* */ } });
  await r;
  assert(!t.canRedo(), "a refused Redo isn't put back once a newer action cleared the redo list");
}

{
  // Third fix review of round 2: a notification's Undo button goes through
  // the list, and only while its entry is the newest.
  const s = new UndoStack();
  let ran = 0;
  const merge = { label: "merge", undo: async () => { ran++; } };
  s.push(merge);
  s.push({ label: "newer", undo: async () => { /* */ } });
  const e = await caught(s.undoIfNewest(merge));
  assert(e instanceof UndoRefused && (e as UndoRefused).unsaid && (e as UndoRefused).message.startsWith("Newer changes in this folder"), "not newest: refused with its own words");
  eq(ran, 0, "…and the merge's undo didn't run");
  eq(s.peekUndoLabel(), "newer", "…and the list is as it was");
  await s.undo();
  await s.undoIfNewest(merge);
  eq(ran, 1, "newest: it runs");
  eq(s.peekRedoLabel(), "merge", "…through the list (it can be redone)");
  const e2 = await caught(s.undoIfNewest(merge));
  assert(e2 instanceof UndoRefused && (e2 as UndoRefused).message.startsWith("That has already been undone"), "pressed again: already undone");
  eq(ran, 1, "…and it didn't run twice");
}

{
  assert(undoRefusedWords("merge", 0, 0, 2) === "Nothing was undone: 2 notes were put under the notes the merge moved since, and undoing would leave them without their parent.", "message: notes added under");
}

// Fifth fix review of round 2: a note already under the moved notes is let
// off only at the path it had (restored from the archive into the live list
// since, it counts); the moved notes themselves anywhere.
{
  const eq2 = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
  const own = new Map<string, string | null>([["m", null], ["c", "Y/archive/from-X/C.md"]]);
  eq2(countPutUnder(new Map([["c", "Y/archive/from-X/C.md"]]), own), 0, "archived child still in the archive: not counted");
  eq2(countPutUnder(new Map([["c", "Y/C.md"]]), own), 1, "archived child restored into the live list: counted");
  eq2(countPutUnder(new Map([["m", "Y/elsewhere/M.md"]]), own), 0, "a moved note: let off anywhere");
  eq2(countPutUnder(new Map([["n", "Y/New.md"], ["c", "Y/archive/from-X/C.md"]]), own), 1, "a new note: counted, the archived one not");
  eq2(countPutUnder(new Map(), own), 0, "nothing under them: 0");
}

// Seventh fix review of round 2: locked notes under the moved notes, by the
// parent each was locked under when the operation ended.
{
  const eq2 = (a: unknown, b: unknown, m: string) => { if (a !== b) throw new Error(`ASSERT FAILED: ${m}: expected ${String(b)}, got ${String(a)}`); (globalThis as { __passed?: number }).__passed = ((globalThis as { __passed?: number }).__passed ?? 0) + 1; };
  const parents = new Set(["m"]);
  const atEnd = [
    { blob: "S/L.stashenc", parentId: "p0", rootId: "l" },      // locked elsewhere when it ended
    { blob: "S/K.stashenc", parentId: "m", rootId: "k" },       // already locked under M
    { blob: "S/Old.stashenc", parentId: "m" },                  // old entry, no root id
  ];
  const base = lockedBaseline(atEnd);
  eq2(countLockedPutUnder(atEnd, "S", parents, base), 0, "locked: nothing changed: 0");
  const relocked = [{ ...atEnd[0], parentId: "m" }, atEnd[1], atEnd[2]];
  eq2(countLockedPutUnder(relocked, "S", parents, base), 1, "locked: unlocked, put under M and locked again (same root id): counted");
  const added = [...atEnd, { blob: "S/N.stashenc", parentId: "m", rootId: "n" }];
  eq2(countLockedPutUnder(added, "S", parents, base), 1, "locked: a note locked under M since: counted");
  eq2(countLockedPutUnder(added, "T", parents, base), 0, "locked: another folder: not counted");
  eq2(countLockedPutUnder(added, "S", parents, base, new Set(["n"])), 0, "locked: a leftover the Undo leaves behind (let off): not counted");
  eq2(countLockedPutUnder(added, "S", parents, base, new Set(["other"])), 1, "locked: let-off of another root doesn't let this one off");
  eq2(countLockedPutUnder([{ blob: "S/Old.stashenc", parentId: "x" }], "S", parents, base), 0, "locked: under another parent: not counted");
  eq2(countLockedPutUnder([{ blob: "S/Old2.stashenc", parentId: "m" }], "S", parents, base), 1, "locked: an old entry is followed by its file");
  eq2(countLockedPutUnder(added, "", parents, base), 1, "locked: the vault root folder covers everything");
}
