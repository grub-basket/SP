/* Pure tests for src/secure-history.ts (0.623.0: a secure folder's
 * memory-only undo / redo). */
import { SecureHistory, type SecureHistoryEntry } from "../../src/secure-history";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const log: string[] = [];
const entry = (name: string, bytes = 10, fail: "undo" | "redo" | null = null): SecureHistoryEntry => ({
  label: name, bytes,
  undo: async () => { if (fail === "undo") throw new Error(`${name} undo failed`); log.push(`undo ${name}`); },
  redo: async () => { if (fail === "redo") throw new Error(`${name} redo failed`); log.push(`redo ${name}`); },
});

const run = async () => {
  {
    const h = new SecureHistory(3, 100);
    __eq([h.canUndo, h.canRedo], [false, false], "empty");
    __eq(await h.undo(), null, "nothing to undo");
    h.push(entry("a")); h.push(entry("b"));
    __eq(await h.undo(), "b", "undoes the newest");
    __eq(await h.redo(), "b", "redo");
    __eq(log, ["undo b", "redo b"], "ran in order");
    await h.undo();
    h.push(entry("c"));
    __eq(h.canRedo, false, "a new entry clears redo");
    __eq(h.bytes, 20, "a and c counted, b's bytes gone with redo");
  }
  {
    const h = new SecureHistory(3, 1000);
    for (const n of ["1", "2", "3", "4", "5"]) h.push(entry(n));
    __eq(h.size, 3, "entry cap");
    log.length = 0;
    while (await h.undo()) { /* all */ }
    __eq(log, ["undo 5", "undo 4", "undo 3"], "the oldest went");
  }
  {
    const h = new SecureHistory(30, 100);
    h.push(entry("a", 60)); h.push(entry("b", 60));
    __eq([h.size, h.bytes], [1, 60], "byte cap drops the oldest");
    __eq(h.push(entry("huge", 101)), false, "bigger than the cap: not kept");
    __eq(h.size, 1, "still just b");
  }
  {
    const h = new SecureHistory();
    h.push(entry("ok")); h.push(entry("bad", 10, "undo"));
    let threw = false;
    try { await h.undo(); } catch { threw = true; }
    __assert(threw, "a failing undo throws");
    __eq([h.size, h.bytes], [1, 10], "and the failed entry is dropped, not kept for retrying");
    __eq(await h.undo(), "ok", "the next one still works");
    const h2 = new SecureHistory();
    h2.push(entry("r", 10, "redo"));
    await h2.undo();
    threw = false;
    try { await h2.redo(); } catch { threw = true; }
    __assert(threw && h2.size === 0, "a failing redo is dropped too");
  }
  {
    // A second undo while one runs is refused (no two entries against one file).
    let release!: () => void;
    const slow: SecureHistoryEntry = { label: "slow", bytes: 1, undo: () => new Promise<void>((r) => { release = r; }), redo: async () => { /* */ } };
    const h = new SecureHistory();
    h.push(entry("first")); h.push(slow);
    const p = h.undo();
    __eq(h.canUndo, false, "busy while running");
    __eq(await h.undo(), null, "a second undo is refused meanwhile");
    release();
    __eq(await p, "slow", "the first finishes");
    h.clear();
    __eq([h.size, h.bytes, h.canUndo], [0, 0, false], "clear");
  }
  {
    // 0.623.2: an undo running across a clear() (the lock) isn't put back,
    // and the byte count stays right.
    let release!: () => void;
    const slow: SecureHistoryEntry = { label: "slow", bytes: 7, undo: () => new Promise<void>((r) => { release = r; }), redo: async () => { /* */ } };
    const h = new SecureHistory();
    h.push(entry("a", 3)); h.push(slow);
    const p = h.undo();
    h.clear();
    release();
    await p;
    __eq([h.size, h.bytes, h.canRedo], [0, 0, false], "nothing comes back after a clear");
    // … nor across a push (a newer change): its redo would run after it
    let rel2!: () => void;
    const slow2: SecureHistoryEntry = { label: "slow2", bytes: 5, undo: () => new Promise<void>((r) => { rel2 = r; }), redo: async () => { /* */ } };
    const h2 = new SecureHistory();
    h2.push(slow2);
    const p2 = h2.undo();
    h2.push(entry("newer", 2));
    rel2();
    await p2;
    __eq([h2.size, h2.bytes, h2.canRedo, h2.top?.label], [1, 2, false, "newer"], "no redo of the older entry after a newer change");
  }
};
await run();
