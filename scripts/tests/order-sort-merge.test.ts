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
