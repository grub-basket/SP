// Run via `node scripts/tests/run.mjs`.
// Phase 2 (k) round 2, 0.653.1: two Stashpad tabs on one folder each have their
// own OrderStore / SortStore and load the sidecar once. A save used to keep
// every parent the store had cached, so tab 2 saving one parent's order wrote
// its stale copy of every other parent's order over tab 1's newer one (the
// same through sync, across devices). A save now starts from the disk and
// puts back only the parents this store changed.
import { fakeApp } from "./fake-app";
import { OrderStore } from "../../src/order-store";
import { SortStore } from "../../src/sort-store";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

// 1. OrderStore, the reviewer's scenario.
{
  const fa = fakeApp();
  fa.mkdirs("F");
  fa.putText("F/.stashpad-order.json", JSON.stringify({ P: ["a", "b", "c"], Q: ["x", "y"] }));
  const tab1 = new OrderStore(fa.app), tab2 = new OrderStore(fa.app);
  await tab1.load("F"); await tab2.load("F");
  tab1.setOrder("F", "P", ["c", "b", "a"]);
  await tab1.flush("F");
  tab2.setOrder("F", "Q", ["y", "x"]);
  await tab2.flush("F");
  const disk = JSON.parse(fa.text("F/.stashpad-order.json")!);
  eq(disk.P, ["c", "b", "a"], "tab 1's order for P survives tab 2's save");
  eq(disk.Q, ["y", "x"], "tab 2's order for Q is saved");
  eq(tab2.getOrder("F", "P"), ["c", "b", "a"], "tab 2 picks up P's newer order with its save");
}

// 2. OrderStore: removeChild / appendChild count as changes to their parent;
// a parent another tab emptied (removed from the file) isn't brought back.
{
  const fa = fakeApp();
  fa.mkdirs("F");
  fa.putText("F/.stashpad-order.json", JSON.stringify({ P: ["a", "b"], Q: ["x", "y"], R: ["r1"] }));
  const tab1 = new OrderStore(fa.app), tab2 = new OrderStore(fa.app);
  await tab1.load("F"); await tab2.load("F");
  tab1.setOrder("F", "R", []);           // emptied: the file drops R
  await tab1.flush("F");
  tab2.removeChild("F", "b");            // changes P
  tab2.appendChild("F", "Q", "z");       // changes Q
  await tab2.flush("F");
  const disk = JSON.parse(fa.text("F/.stashpad-order.json")!);
  eq(disk.P, ["a"], "removeChild's parent written");
  eq(disk.Q, ["x", "y", "z"], "appendChild's parent written");
  assert(!("R" in disk), "a parent emptied by another tab isn't written back");
}

// 3. OrderStore: a change made before load() resolved still merges with the
// file (0.140.3), and an unreadable file is still kept rather than deleted.
{
  const fa = fakeApp();
  fa.mkdirs("F");
  fa.putText("F/.stashpad-order.json", JSON.stringify({ P: ["a", "b"] }));
  const s = new OrderStore(fa.app);
  s.setOrder("F", "Q", ["q1"]);
  await s.flush("F");
  const disk = JSON.parse(fa.text("F/.stashpad-order.json")!);
  eq(disk.P, ["a", "b"], "untouched parent kept when the cache was seeded before load");
  eq(disk.Q, ["q1"], "the early change is written");
  fa.putText("F/.stashpad-order.json", "{ not json");
  const t = new OrderStore(fa.app);
  await t.load("F");
  await t.flush("F");
  eq(fa.text("F/.stashpad-order.json"), "{ not json", "an unreadable sidecar is left alone");
}

// 4. SortStore: same scenario, plus a "manual" pick removing only its own entry.
{
  const fa = fakeApp();
  fa.mkdirs("F");
  fa.putText("F/.stashpad-sort.json", JSON.stringify({ P: "title-az", Q: "created-desc" }));
  const tab1 = new SortStore(fa.app), tab2 = new SortStore(fa.app);
  await tab1.load("F"); await tab2.load("F");
  tab1.setMode("F", "P", "modified-desc");
  await tab1.flush("F");
  tab2.setMode("F", "Q", "manual");
  await tab2.flush("F");
  const disk = JSON.parse(fa.text("F/.stashpad-sort.json")!);
  eq(disk.P, "modified-desc", "tab 1's mode for P survives tab 2's save");
  assert(!("Q" in disk), "tab 2's Manual for Q is saved as no entry");
  eq(tab2.getMode("F", "P"), "modified-desc", "tab 2 picks up P's newer mode");
  eq(tab2.getMode("F", "Q"), "manual", "and still reads Q as manual");
}

// 5. Phase 2 (l) round 4, 0.653.3: the Undo of a parent's FIRST manual reorder
//    forgets the order (clearOrder). It used to delete the entry from the
//    cache directly, which the dirty-tracked write never saw: the forward
//    order stayed on disk and came back into the cache.
{
  const fa = fakeApp();
  fa.mkdirs("F");
  fa.putText("F/.stashpad-order.json", JSON.stringify({ Q: ["x", "y"] }));
  const order = new OrderStore(fa.app);
  await order.load("F");
  order.setOrder("F", "P", ["b", "a"]);
  await order.flush("F");
  eq(JSON.parse(fa.text("F/.stashpad-order.json")!).P, ["b", "a"], "the first reorder of P is saved");
  order.clearOrder("F", "P");
  await order.flush("F");
  const disk = JSON.parse(fa.text("F/.stashpad-order.json")!);
  assert(!("P" in disk), "its Undo removes P's order from disk");
  eq(order.getOrder("F", "P"), [], "and from the cache");
  eq(disk.Q, ["x", "y"], "another parent's order is untouched");
}

// 0.663.0 (review lows L26, L37, L44, L52): the shared SidecarMapStore. Timers
// are collected, not run: each test writes with flush().
const g = globalThis as any;
const hadWindow = g.window;
g.window = { setTimeout: () => 1, clearTimeout: () => {} };
const ORDER = "F/.stashpad-order.json";
const quiet = async (fn: () => Promise<void>): Promise<void> => {
  const w = console.warn; console.warn = () => {};
  try { await fn(); } finally { console.warn = w; }
};
const setup = (map: unknown): { fa: ReturnType<typeof fakeApp>; adapter: any; disk: () => any } => {
  const fa = fakeApp();
  fa.mkdirs("F");
  fa.putText(ORDER, JSON.stringify(map));
  return { fa, adapter: fa.app.vault.adapter as any, disk: () => JSON.parse(fa.text(ORDER)!) };
};

// 6. L37: two tabs writing at the same moment take turns.
{
  const { fa, disk } = setup({ P: ["a", "b"], Q: ["x", "y"] });
  const t1 = new OrderStore(fa.app), t2 = new OrderStore(fa.app);
  await t1.load("F"); await t2.load("F");
  t1.setOrder("F", "P", ["b", "a"]);
  t2.setOrder("F", "Q", ["y", "x"]);
  await Promise.all([t1.flush("F"), t2.flush("F")]);
  eq(disk(), { P: ["b", "a"], Q: ["y", "x"] }, "both tabs' changes land when they save together");
}

// 7. L44: a file that can't be read is left alone, and the change isn't lost.
await quiet(async () => {
  const { fa, adapter, disk } = setup({ P: ["a", "b"], Q: ["x", "y"] });
  const t1 = new OrderStore(fa.app), t2 = new OrderStore(fa.app);
  await t2.load("F");
  t1.setOrder("F", "P", ["b", "a"]); await t1.flush("F");   // t2 hasn't seen this
  const read = adapter.read;
  adapter.read = async () => { throw new Error("EIO"); };
  t2.setOrder("F", "Q", ["y", "x"]);
  await t2.flush("F");
  adapter.read = read;
  eq(disk(), { P: ["b", "a"], Q: ["x", "y"] }, "nothing is written over a file that can't be read");
  await t2.flush("F");
  eq(disk(), { P: ["b", "a"], Q: ["y", "x"] }, "the change goes out with the next write");

  // `exists` says no for a file that's there.
  const exists = adapter.exists;
  adapter.exists = async (p: string) => (p === ORDER ? false : exists(p));
  t2.setOrder("F", "Q", ["z"]);
  await t2.flush("F");
  adapter.exists = exists;
  eq(disk().P, ["b", "a"], "a false 'not there' doesn't drop the other parents");
});

// 8. L52: a change made while load() is reading stays.
{
  const { fa, adapter, disk } = setup({ P: ["a", "b"], Q: ["x"] });
  const t = new OrderStore(fa.app);
  const read = adapter.read;
  let go = (): void => {};
  const held = new Promise<void>((r) => { go = r; });
  adapter.read = async (p: string) => { const s = await read(p); await held; return s; };
  const loading = t.load("F");
  await Promise.resolve();
  t.setOrder("F", "P", ["b", "a"]);
  go();
  await loading;
  adapter.read = read;
  eq(t.getOrder("F", "P"), ["b", "a"], "a reorder made while loading isn't replaced");
  eq(t.getOrder("F", "Q"), ["x"], "and the rest is loaded");
  await t.flush("F");
  eq(disk(), { P: ["b", "a"], Q: ["x"] }, "and it reaches the file");
}

// 9. L26: taking a child out works on the order another tab saved meanwhile.
{
  const { fa, disk } = setup({ P: ["a", "b", "c"] });
  const t1 = new OrderStore(fa.app), t2 = new OrderStore(fa.app);
  await t1.load("F"); await t2.load("F");
  t1.setOrder("F", "P", ["c", "b", "a"]); await t1.flush("F");
  t2.removeChild("F", "b"); await t2.flush("F");
  eq(disk().P, ["c", "a"], "the other tab's order is kept, less the child");
}

// 10. A tab that listens has the other's save at once, with its own unsaved
// change on top; the same save again isn't news.
{
  const { fa } = setup({ P: ["a", "b"], Q: ["x", "y"] });
  const t1 = new OrderStore(fa.app), t2 = new OrderStore(fa.app);
  await t1.load("F"); await t2.load("F");
  const heard: string[] = [];
  const stop = t2.onOtherSave((f) => heard.push(f));
  t2.setOrder("F", "Q", ["y", "x"]);
  t1.setOrder("F", "P", ["b", "a"]); await t1.flush("F");
  eq(heard, ["F"], "told once");
  eq(t2.getOrder("F", "P"), ["b", "a"], "the other tab's order is here");
  eq(t2.getOrder("F", "Q"), ["y", "x"], "its own unsaved change stays");
  t1.setOrder("F", "P", ["b", "a"]); await t1.flush("F");
  eq(heard, ["F"], "an unchanged save says nothing");
  stop();
  t1.setOrder("F", "P", ["a", "b"]); await t1.flush("F");
  eq(heard, ["F"], "nothing after it stops listening");
}

// 11. A failed write keeps the change, under anything newer.
await quiet(async () => {
  const { fa, disk } = setup({ P: ["a", "b"] });
  const t = new OrderStore(fa.app);
  await t.load("F");
  fa.hooks.failWrite = () => true;
  t.appendChild("F", "P", "c"); await t.flush("F");
  fa.hooks.failWrite = () => false;
  t.removeChild("F", "a"); await t.flush("F");
  eq(disk().P, ["b", "c"], "the failed change and the newer one both land");
});

// 11b. 0.663.4: the file was cut short (a sync, a crash) after it was loaded:
// the next change repairs it with everything this tab has.
{
  const { fa, adapter, disk } = setup({ P: ["a", "b"], Q: ["x", "y"] });
  const t = new OrderStore(fa.app);
  await t.load("F");
  await adapter.write(ORDER, '{"P": ["a"');
  t.setOrder("F", "Q", ["y", "x"]); await t.flush("F");
  eq(disk(), { P: ["a", "b"], Q: ["y", "x"] }, "the other parents' orders come back");
  eq(t.getOrder("F", "P"), ["a", "b"], "and stay here");
}

// 11b2. 0.674.2: the same, with a second tab that only ever read the cut-short file.
for (const reopened of [true, false]) {
  const { fa, adapter, disk } = setup({ P: ["a", "b"], Q: ["x", "y"] });
  const first = new OrderStore(fa.app), second = new OrderStore(fa.app);
  const s1 = first.onOtherSave(() => undefined), s2 = second.onOtherSave(() => undefined);
  if (reopened) await first.load("F");
  await adapter.write(ORDER, '{"P": ["a"');
  await second.load("F");
  if (!reopened) { eq(second.getOrder("F", "P"), [], "nobody has it: nothing to show"); await adapter.write(ORDER, '{"P": ["a", "b"], "Q": ["x", "y"]}'); await second.load("F"); }
  eq(second.getOrder("F", "P"), ["a", "b"], reopened ? "the second tab has the first one's order" : "a later load reads the repaired file");
  second.setOrder("F", "Q", ["y", "x"]); await second.flush("F");
  eq(disk(), { P: ["a", "b"], Q: ["y", "x"] }, "its reorder keeps the other parents'");
  if (reopened) eq(first.getOrder("F", "P"), ["a", "b"], "and the first tab keeps them");
  s1(); s2();
}

// 11c. 0.663.4: "not there", and the folder can't be listed either: wait.
await quiet(async () => {
  const { fa, adapter, disk } = setup({ P: ["a", "b"], Q: ["x", "y"] });
  const t = new OrderStore(fa.app);
  await t.load("F");
  const { exists, list } = adapter as any;
  (adapter as any).exists = async (p: string) => (p === ORDER ? false : exists.call(adapter, p));
  (adapter as any).list = async () => { throw new Error("EIO"); };
  t.setOrder("F", "Q", ["y", "x"]); await t.flush("F");
  eq(disk(), { P: ["a", "b"], Q: ["x", "y"] }, "nothing is written over it");
  Object.assign(adapter as any, { exists, list });
  await t.flush("F");
  eq(disk(), { P: ["a", "b"], Q: ["y", "x"] }, "the change lands once the folder answers");
});

// 12. A renamed folder takes its unsaved change along.
{
  const { fa, adapter } = setup({ P: ["a", "b"] });
  const t = new OrderStore(fa.app);
  await t.load("F");
  t.setOrder("F", "P", ["b", "a"]);
  await adapter.rename("F", "G");
  t.handleFolderRename("F", "G");
  await t.flush("F"); await t.flush("G");
  eq(JSON.parse(fa.text("G/.stashpad-order.json")!).P, ["b", "a"], "saved in the new place");
  assert(!fa.dirs.has("F") && !fa.text(ORDER), "the old folder isn't made again");
}
g.window = hadWindow;
