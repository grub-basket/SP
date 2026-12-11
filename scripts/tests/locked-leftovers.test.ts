// Run via `node scripts/tests/run.mjs`.
// 0.644.0 (D, group 1): what "Clean up leftovers…" may move to the trash and
// what it keeps (src/locked-leftover-rules.ts), and the window's words.
import { classifyLeftovers, leftoverWords, removalLeftoverWords, ORPHAN_PARTS_MIN_AGE_MS, type LeftoverFacts } from "../../src/locked-leftover-rules";
import { killedWriteTempOld } from "../../src/locked-group";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const NOW = 1_800_000_000_000;
const id = (c: string): string => c.repeat(32).slice(0, 32);
const A = id("a"), B = id("b"), C = id("c"), D = id("d"), E = id("e");
const base = (): LeftoverFacts => ({ refs: {}, oldCopies: [], opens: {}, partDirs: [], tmps: [], twice: [], claims: [] });
const kinds = (p: ReturnType<typeof classifyLeftovers>) => ({
  remove: p.remove.map((i) => [i.kind, ...i.paths]),
  keep: p.keep.map((k) => [k.kind, k.path]),
});

// ---- old copies and remainders ----
{
  const f = base();
  f.oldCopies = [
    { path: "F/_old-bundles/r-unread.stashold", id: null, isIndex: true },          // a remainder (by bytes)
    { path: "F/_old-bundles/conflict (1).stashold", id: null, isIndex: true },      // a conflict-named remainder
    { path: "F/_old-bundles/junk.stashold", id: null, isIndex: false },             // no id in its name
    { path: `F/_old-bundles/${A}.stashold`, id: A, isIndex: null },                 // unreadable
    { path: `F/_old-bundles/${B}.stashold`, id: B, isIndex: false },                // used nowhere
    { path: `F/_old-bundles/${C}.stashold`, id: C, isIndex: false },                // split, opens
    { path: `F/_old-bundles/${C} (1).stashold`, id: C, isIndex: false },            // its conflict copy
    { path: `F/_old-bundles/${D}.stashold`, id: D, isIndex: false },                // split, damaged
    { path: `F/_old-bundles/${E}.stashold`, id: E, isIndex: false },                // split, not checked
  ];
  f.refs = {
    [C]: [{ path: "F/c.stashenc", kind: "live" }],
    [D]: [{ path: "F/d.stashenc", kind: "live" }],
    [E]: [{ path: "F/e.stashenc", kind: "live" }],
  };
  f.opens = { "F/c.stashenc": true, "F/d.stashenc": false, "F/e.stashenc": null };
  const p = classifyLeftovers(f, NOW);
  eq(kinds(p), {
    remove: [["old-copy", `F/_old-bundles/${B}.stashold`], ["old-copy", `F/_old-bundles/${C}.stashold`], ["old-copy", `F/_old-bundles/${C} (1).stashold`]],
    keep: [
      ["remainder", "F/_old-bundles/r-unread.stashold"], ["remainder", "F/_old-bundles/conflict (1).stashold"],
      ["old-copy-kept", "F/_old-bundles/junk.stashold"], ["old-copy-kept", `F/_old-bundles/${A}.stashold`],
      ["old-copy-kept", `F/_old-bundles/${D}.stashold`], ["old-copy-unchecked", `F/_old-bundles/${E}.stashold`],
    ],
  }, "remainders kept by bytes whatever the name; old copies removable only when unused or their split opens");
  assert(!p.busy, "not busy");
}
{
  // An old copy whose group has a remainder, or is a split cut short: kept.
  const f = base();
  f.oldCopies = [{ path: `F/_old-bundles/${A}.stashold`, id: A, isIndex: false }, { path: `F/_old-bundles/${B}.stashold`, id: B, isIndex: false }];
  f.refs = { [A]: [{ path: "F/a.stashenc", kind: "live" }, { path: `F/_old-bundles/${A}-unread.stashold`, kind: "remainder" }], [B]: [{ path: "F/b.stashsplit", kind: "tmp" }] };
  f.opens = { "F/a.stashenc": true };
  eq(kinds(classifyLeftovers(f, NOW)).keep.map((k) => k[0]), ["old-copy-kept", "old-copy-kept"], "a remainder or a temporary index of its group keeps it");
  // A trash copy that opens: the old copy is spare.
  f.oldCopies = [{ path: `F/_old-bundles/${C}.stashold`, id: C, isIndex: false }];
  f.refs = { [C]: [{ path: "F/trash/c.stashenc", kind: "trash" }] };
  f.opens = { "F/trash/c.stashenc": true };
  eq(kinds(classifyLeftovers(f, NOW)).remove, [["old-copy", `F/_old-bundles/${C}.stashold`]], "its group deleted to the folder's trash and opening: removable");
  // Named by a locked note somewhere outside the folder (not checked): kept.
  f.refs = { [C]: [{ path: "Other/c.stashenc", kind: "live" }] };
  f.opens = {};
  eq(kinds(classifyLeftovers(f, NOW)).keep, [["old-copy-unchecked", `F/_old-bundles/${C}.stashold`]], "a group outside the folder isn't checked: kept");
}

// ---- parts folders nothing names: the 7-day boundary ----
{
  const f = base();
  f.partDirs = [
    { path: `F/_locked/${A}`, id: A, newest: NOW - ORPHAN_PARTS_MIN_AGE_MS },        // exactly a week: removable
    { path: `F/_locked/${B}`, id: B, newest: NOW - ORPHAN_PARTS_MIN_AGE_MS + 1 },    // a ms short: kept
    { path: `F/_locked/${C}`, id: C, newest: null },                                  // age unknown: kept
    { path: `F/_locked/${D}`, id: D, newest: NOW - 30 * 86400_000 },                  // named by a locked note: not listed
  ];
  f.refs = { [D]: [{ path: "F/d.stashenc", kind: "live" }] };
  eq(kinds(classifyLeftovers(f, NOW)), {
    remove: [["orphan-parts", `F/_locked/${A}`]],
    keep: [["recent-parts", `F/_locked/${B}`], ["recent-parts", `F/_locked/${C}`]],
  }, "only orphan parts a week old or more go; parts in use aren't listed at all");
}

// ---- split temporary indexes ----
{
  const f = base();
  f.tmps = [
    { path: "F/a.stashsplit", id: A, blobThere: true, parkedThere: false, foreignFresh: false },   // dropped by the next split
    { path: "F/b.stashsplit", id: B, blobThere: false, parkedThere: true, foreignFresh: false },   // can be finished
    { path: "F/c.stashsplit", id: C, blobThere: true, parkedThere: false, foreignFresh: true },    // another device's, fresh
    { path: "F/d.stashsplit", id: D, blobThere: true, parkedThere: false, foreignFresh: false },   // dropped, but its parts are named elsewhere
  ];
  f.refs = { [A]: [{ path: "F/a.stashsplit", kind: "tmp" }], [D]: [{ path: "F/d.stashsplit", kind: "tmp" }, { path: "F/x.stashenc", kind: "live" }] };
  f.partDirs = [{ path: `F/_locked/${A}`, id: A, newest: NOW }, { path: `F/_locked/${D}`, id: D, newest: NOW }];
  eq(kinds(classifyLeftovers(f, NOW)), {
    remove: [["dropped-split", "F/a.stashsplit", `F/_locked/${A}`], ["dropped-split", "F/d.stashsplit"]],
    keep: [["unfinished-split", "F/b.stashsplit"], ["unfinished-split", "F/c.stashsplit"]],
  }, "a temp index goes with its parts only when nothing else names them; one that can be finished or is another device's stays");
  // Blind review: the locked file came back under the old name AND the old
  // copy was parked: the temp may hold the only readable copy, so it stays.
  f.tmps = [{ path: "F/a.stashsplit", id: A, blobThere: true, parkedThere: true, foreignFresh: false }];
  eq(kinds(classifyLeftovers(f, NOW)), { remove: [], keep: [["split-name-taken", "F/a.stashsplit"]] }, "a temp with a parked copy stays even when a locked file has its name again");
  assert(!leftoverWords("F", classifyLeftovers(f, NOW)).keep.join(" ").includes("Split into separate files"), "and isn't sent to Split, which can't finish it");
  // 0.647.0: the locked file there is the temp's OWN finished split (same
  // group): the temp is a spare copy; it goes, the shared parts stay.
  f.tmps = [{ path: "F/a.stashsplit", id: A, blobThere: true, parkedThere: true, foreignFresh: false, blobSameGroup: true }];
  f.refs = { [A]: [{ path: "F/a.stashsplit", kind: "tmp" }, { path: "F/a.stashenc", kind: "live" }] };
  f.partDirs = [{ path: `F/_locked/${A}`, id: A, newest: NOW }];
  eq(kinds(classifyLeftovers(f, NOW)).remove, [["dropped-split", "F/a.stashsplit"]], "a temp whose own split finished goes without the shared parts");
  f.tmps[0].foreignFresh = true;
  eq(kinds(classifyLeftovers(f, NOW)).remove, [], "unless it's another device's fresh one");
  f.refs = {}; f.partDirs = [];
}

// ---- blind review: something couldn't be read ----
{
  const f = base();
  f.oldCopies = [{ path: `F/_old-bundles/${A}.stashold`, id: A, isIndex: false }];
  f.partDirs = [{ path: `F/_locked/${B}`, id: B, newest: NOW - 30 * 86400_000 }];
  f.tmps = [{ path: "F/z.stashsplit", id: null, blobThere: false, parkedThere: false, foreignFresh: false }];
  eq(kinds(classifyLeftovers(f, NOW)).remove.map((x) => x[0]), ["old-copy", "dropped-split", "orphan-parts"], "control: all readable, unnamed leftovers go");
  f.unreadable = true;
  eq(kinds(classifyLeftovers(f, NOW)), {
    remove: [],
    keep: [["blocked-unreadable", `F/_old-bundles/${A}.stashold`], ["blocked-unreadable", "F/z.stashsplit"], ["blocked-unreadable", `F/_locked/${B}`]],
  }, "a locked file that can't be read may name these groups: nothing is called unused");
  assert(leftoverWords("F", classifyLeftovers(f, NOW)).keep.some((w) => w.includes("couldn't be read")), "the window says why they stay");
  // Old copies a readable, whole split names still go.
  f.oldCopies = [{ path: `F/_old-bundles/${C}.stashold`, id: C, isIndex: false }];
  f.partDirs = []; f.tmps = [];
  f.refs = { [C]: [{ path: "F/c.stashenc", kind: "live" }] };
  f.opens = { "F/c.stashenc": true };
  eq(kinds(classifyLeftovers(f, NOW)).remove, [["old-copy", `F/_old-bundles/${C}.stashold`]], "an old copy whose split opens completely still goes");
  // Re-review: a dropped temp WITH an id still goes, but not its parts
  // (the unreadable file may be the group's live index).
  f.oldCopies = []; f.refs = { [A]: [{ path: "F/n.stashsplit", kind: "tmp" }] };
  f.tmps = [{ path: "F/n.stashsplit", id: A, blobThere: false, parkedThere: false, foreignFresh: false }];
  f.partDirs = [{ path: `F/_locked/${A}`, id: A, newest: NOW - 30 * 86400_000 }];
  eq(kinds(classifyLeftovers(f, NOW)), { remove: [["dropped-split", "F/n.stashsplit"]], keep: [] }, "blind: a dropped temp goes but its parts stay (still named by the temp, so not listed)");
  // Stored twice while blind: the extra copy goes, its own parts stay.
  f.tmps = []; f.partDirs = [{ path: `F/_locked/${B}`, id: B, newest: NOW }];
  f.twice = [[{ path: "F/b.stashenc", id: B, primary: false }, { path: "F/c.stashenc", id: C, primary: true }]];
  f.refs = { [B]: [{ path: "F/b.stashenc", kind: "live" }], [C]: [{ path: "F/c.stashenc", kind: "live" }] };
  f.opens = { "F/b.stashenc": true, "F/c.stashenc": true };
  eq(kinds(classifyLeftovers(f, NOW)).remove, [["stored-twice", "F/b.stashenc"]], "blind: a stored-twice extra goes without its parts");
  f.twice = []; f.refs = {}; f.opens = {}; f.partDirs = [];
  // A remainder (by name or bytes) or an unknown old copy: kept as before.
  f.oldCopies = [{ path: `F/_old-bundles/${D}-unread.stashold`, id: D, isIndex: true }, { path: `F/_old-bundles/${A}.stashold`, id: A, isIndex: null }];
  eq(kinds(classifyLeftovers(f, NOW)).keep, [["remainder", `F/_old-bundles/${D}-unread.stashold`], ["old-copy-kept", `F/_old-bundles/${A}.stashold`]], "remainder and unknown old copy stay");
}

// ---- stored twice ----
{
  const f = base();
  // Same index twice (a conflict copy: same group id, shared parts).
  // Two separate splits of the same notes (own parts each).
  f.twice = [
    [{ path: "F/a (1).stashenc", id: A, primary: false }, { path: "F/a.stashenc", id: A, primary: false }],
    [{ path: "F/b.stashenc", id: B, primary: false }, { path: "F/c.stashenc", id: C, primary: true }],
  ];
  f.refs = { [A]: [{ path: "F/a.stashenc", kind: "live" }, { path: "F/a (1).stashenc", kind: "live" }], [B]: [{ path: "F/b.stashenc", kind: "live" }], [C]: [{ path: "F/c.stashenc", kind: "live" }] };
  f.partDirs = [{ path: `F/_locked/${A}`, id: A, newest: NOW }, { path: `F/_locked/${B}`, id: B, newest: NOW }, { path: `F/_locked/${C}`, id: C, newest: NOW }];
  f.opens = { "F/a.stashenc": true, "F/a (1).stashenc": true, "F/b.stashenc": true, "F/c.stashenc": true };
  eq(kinds(classifyLeftovers(f, NOW)).remove, [["stored-twice", "F/a (1).stashenc"], ["stored-twice", "F/b.stashenc", `F/_locked/${B}`]],
    "the conflict-named copy goes (its parts are shared, so they stay); of two splits the one with a sidecar stays and the other goes with its own parts");
  // 0.648.0 (review round 1): the copy that stays is chosen the same way on
  // every device; if it doesn't open completely HERE, nothing in its set goes
  // (it may just be waiting for its parts), never the other one instead.
  f.opens = { "F/a.stashenc": true, "F/a (1).stashenc": true, "F/b.stashenc": true, "F/c.stashenc": false };
  eq(kinds(classifyLeftovers(f, NOW)).remove, [["stored-twice", "F/a (1).stashenc"]], "the keeper doesn't open completely here: nothing in that set goes");
  // Two devices, each with its own split opening and the other's parts not
  // there yet: they agree on the keeper (X, with the sidecar). On B (only Y
  // opens) nothing goes; on A (X opens) Y goes. Never both.
  {
    const X = "a".repeat(32), Y = "b".repeat(32);
    const g = base();
    g.twice = [[{ path: "F/n.stashenc", id: X, primary: true }, { path: "F/n (1).stashenc", id: Y, primary: false }]];
    g.refs = { [X]: [{ path: "F/n.stashenc", kind: "live" }], [Y]: [{ path: "F/n (1).stashenc", kind: "live" }] };
    g.partDirs = [{ path: `F/_locked/${X}`, id: X, newest: NOW }, { path: `F/_locked/${Y}`, id: Y, newest: NOW }];
    g.opens = { "F/n.stashenc": false, "F/n (1).stashenc": true };   // device B
    eq(kinds(classifyLeftovers(g, NOW)).remove, [], "device B: its own copy opens, the keeper doesn't yet: nothing goes");
    g.opens = { "F/n.stashenc": true, "F/n (1).stashenc": false };   // device A
    eq(kinds(classifyLeftovers(g, NOW)).remove, [["stored-twice", "F/n (1).stashenc", `F/_locked/${Y}`]], "device A: the other copy goes; the keeper is the same one");
  }
  // Fix review: a garbage temp seen here for a day is a dropped split (the
  // file only), and (scan side) it no longer sets `unreadable`.
  {
    const g = base();
    g.tmps = [{ path: "F/n.stashsplit", id: null, blobThere: true, parkedThere: false, foreignFresh: false, garbageOld: true }];
    eq(kinds(classifyLeftovers(g, NOW)).remove, [["dropped-split", "F/n.stashsplit"]], "garbage temp: the file alone goes");
    g.tmps = [{ path: "F/n.stashsplit", id: null, blobThere: true, parkedThere: false, foreignFresh: false }];
    g.unreadable = true;
    eq(kinds(classifyLeftovers(g, NOW)).remove, [], "an unknown temp (not proven garbage) still stays");
  }
  // Fix review (scan side): which temps count as old killed-write garbage.
  {
    const DAY = 24 * 3600 * 1000;
    const st = (size: number, mtime: number, ctime: number) => ({ stat: async () => ({ size, mtime, ctime }) });
    const empty = new Uint8Array(0), cut = new TextEncoder().encode("STASH");
    assert(await killedWriteTempOld(st(0, NOW - 2 * DAY, NOW - 2 * DAY), "t", empty, NOW), "empty, two days unchanged: garbage");
    assert(await killedWriteTempOld(st(5, NOW - 2 * DAY, NOW - 2 * DAY), "t", cut, NOW), "cut-short header, two days: garbage");
    assert(!(await killedWriteTempOld(st(0, NOW - 2 * DAY, NOW - 60_000), "t", empty, NOW)), "created here a minute ago (synced in, old modified time): not yet");
    assert(!(await killedWriteTempOld(st(0, NOW - 60_000, NOW - 2 * DAY), "t", empty, NOW)), "modified a minute ago: not yet");
    assert(!(await killedWriteTempOld(st(4096, NOW - 2 * DAY, NOW - 2 * DAY), "t", cut, NOW)), "a short read of a bigger file: not");
    assert(!(await killedWriteTempOld({ stat: async () => null }, "t", empty, NOW)), "no stat: not");
    assert(!(await killedWriteTempOld({ stat: async () => { throw new Error("EIO"); } }, "t", empty, NOW)), "stat fails: not");
    assert(!(await killedWriteTempOld(st(0, NaN, NOW - 2 * DAY), "t", empty, NOW)), "a time missing: not");
    assert(!(await killedWriteTempOld(st(0, NOW - 2 * DAY, NOW - 2 * DAY), "t", null, NOW)), "nothing read: not");
  }
  // Fix review: the keeper rule is one shared function (Clean up and the
  // unlock's stored-twice refusal ask the same question).
  {
    const { storedTwiceKeeper } = await import("../../src/locked-leftover-rules");
    eq(storedTwiceKeeper([{ path: "F/n (1).stashenc", primary: false }, { path: "F/n.stashenc", primary: false }])?.path, "F/n.stashenc", "no sidecar anywhere: the name without a conflict suffix");
    eq(storedTwiceKeeper([{ path: "F/n.stashenc", primary: false }, { path: "F/n (1).stashenc", primary: true }])?.path, "F/n (1).stashenc", "the one with the sidecar wins");
    eq(storedTwiceKeeper([{ path: "F/b.stashenc", primary: false }, { path: "F/a.stashenc", primary: false }])?.path, "F/a.stashenc", "else the first by path");
    eq(storedTwiceKeeper([]), null, "nothing: null");
  }
  // 0.648.0 (review round 1): an old copy whose group nothing names yet, but
  // whose parts folder is recent (a remainder still syncing in): kept.
  {
    const G = "c".repeat(32);
    const g = base();
    g.oldCopies = [{ path: `F/_old-bundles/${G}.stashold`, id: G, isIndex: false }];
    g.partDirs = [{ path: `F/_locked/${G}`, id: G, newest: NOW - 1000 }];
    eq(kinds(classifyLeftovers(g, NOW)).remove, [], "parts of its group still arriving: the old copy stays");
    g.partDirs = [{ path: `F/_locked/${G}`, id: G, newest: null }];
    eq(kinds(classifyLeftovers(g, NOW)).remove, [], "parts of unknown age: the old copy stays");
    g.partDirs = [{ path: `F/_locked/${G}`, id: G, newest: NOW - 8 * 24 * 3600 * 1000 }];
    eq(kinds(classifyLeftovers(g, NOW)).remove.map((r) => r[0]).sort(), ["old-copy", "orphan-parts"], "a week on with nothing naming the group: both go");
  }
  // Neither opens completely, or not checked: nothing in the set goes.
  f.opens = { "F/a.stashenc": null, "F/a (1).stashenc": false, "F/b.stashenc": false, "F/c.stashenc": false };
  eq(kinds(classifyLeftovers(f, NOW)).remove, [], "no copy that opens completely: both stay");
}

// ---- claims ----
{
  const f = base();
  f.claims = [{ path: "F/_old-bundles/split-x.stashclaim", inForce: false }];
  eq(kinds(classifyLeftovers(f, NOW)).remove, [["stale-claim", "F/_old-bundles/split-x.stashclaim"]], "a stale claim goes");
  f.claims.push({ path: "F/_old-bundles/split-y.stashclaim", inForce: true });
  assert(classifyLeftovers(f, NOW).busy, "a claim in force: busy (nothing is done)");
}

// ---- the words: kinds and counts, never names ----
{
  const f = base();
  f.oldCopies = [{ path: `F/_old-bundles/${B}.stashold`, id: B, isIndex: false }, { path: "F/_old-bundles/Secret title-unread.stashold", id: null, isIndex: true }];
  f.partDirs = [{ path: `F/_locked/${A}`, id: A, newest: NOW - 8 * 86400_000 }, { path: `F/_locked/${C}`, id: C, newest: NOW }];
  const w = leftoverWords("Work", classifyLeftovers(f, NOW));
  eq(w.count, 2, "two things to move");
  assert(w.remove.length === 2 && w.keep.length === 2, "two lines each");
  const all = [...w.remove, ...w.keep].join(" ");
  assert(!/Secret|title|stashold|_locked|[0-9a-f]{32}/.test(all), "no file names, ids or titles in the words");
  assert(/Put back unread notes/.test(all), "points a remainder to Put back");
  const none = leftoverWords("Work", classifyLeftovers(base(), NOW));
  eq(none, { remove: [], keep: [], count: 0 }, "nothing: no lines");
}

// ---- 0.645.0: Remove all encryption's words for the leftovers it trashes ----
{
  eq(removalLeftoverWords({ oldCopies: [], sidecars: [], claims: [], partDirs: [] }), "", "nothing left: no words");
  const w = removalLeftoverWords({ oldCopies: ["F/_old-bundles/Secret.stashold", "G/_old-bundles/x.stashold"], sidecars: ["F/_old-bundles/a.stasholdmeta"], claims: ["F/_old-bundles/split-d.stashclaim"], partDirs: [`F/_locked/${A}`] });
  eq(w, " Also moved to the trash first: 2 old encrypted copies left by splits, 1 set of encrypted pieces no locked note uses, 2 small bookkeeping files. Nothing can open them once the key is gone.", "kinds and counts");
  assert(!/Secret|stashold|_locked|[0-9a-f]{32}/.test(w), "no names or ids");
  eq(removalLeftoverWords({ oldCopies: ["a"], sidecars: [], claims: [], partDirs: [] }), " Also moved to the trash first: 1 old encrypted copy a split left. Nothing can open them once the key is gone.", "one");
}
