// Run via `node scripts/tests/run.mjs`.
// Phase 2 (k) round 3, 0.653.2: after a frontmatter wipe, fix-orphans / adopt /
// the auto-fix gives the note a fresh id at the SAME path. The structure
// snapshot kept the old id's entry forever (its file still exists: the RETENTION
// rule), and indexByPath let the later entry for a path win, which was the
// retained one. So the next wipe repaired the note back to its OLD id and
// parent, orphaning the children it had gained since. Now a retained entry
// whose file a live note sits at is dropped, and a live entry always wins the
// path lookup.
import { fakeApp } from "./fake-app";
import { StructureSnapshotStore, indexByPath, type StructureSnapshot } from "../../src/structure-snapshot";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
if (!(globalThis as any).window) (globalThis as any).window = globalThis;

const PATH = "F/Note-abcdef.md";

// 1. The reviewer's scenario: the note is re-id'd at the same path.
{
  const fa = fakeApp();
  fa.putText(PATH, "---\nid: yyyyyy\nparent: __root__\n---\nbody");
  const store = new StructureSnapshotStore(fa.app);
  store.schedule("F", () => ({ abcdef: { parent: "pppppp", path: PATH } }));
  await store.flush("F");
  store.schedule("F", () => ({ yyyyyy: { parent: null, path: PATH } }));
  await store.flush("F");
  const snap = await store.load("F");
  assert(!!snap, "the snapshot loads");
  eq(Object.keys(snap!.notes), ["yyyyyy"], "the old id's entry for a file a live note owns is dropped");
  eq(indexByPath(snap!).get(PATH)?.id, "yyyyyy", "the path lookup gives the live id");
}

// 2. RETENTION still holds: a note that left the tree (wiped) keeps its entry
//    while its file exists, and the lookup finds it.
{
  const fa = fakeApp();
  fa.putText(PATH, "body with no frontmatter");
  fa.putText("F/Other-qqqqqq.md", "---\nid: qqqqqq\nparent: __root__\n---\nother");
  const store = new StructureSnapshotStore(fa.app);
  store.schedule("F", () => ({ abcdef: { parent: "pppppp", path: PATH }, qqqqqq: { parent: null, path: "F/Other-qqqqqq.md" } }));
  await store.flush("F");
  store.schedule("F", () => ({ qqqqqq: { parent: null, path: "F/Other-qqqqqq.md" } }));
  await store.flush("F");
  const snap = await store.load("F");
  assert(!!snap?.notes.abcdef, "a wiped note's entry is kept while its file exists");
  assert(!!snap?.notes.abcdef?.missing, "and marked missing");
  eq(indexByPath(snap!).get(PATH)?.id, "abcdef", "the lookup finds the wiped note's last id");
  eq(snap?.notes.abcdef?.parent, "pppppp", "with its last parent");
}

// 3. A snapshot written before this fix can already hold both; the live entry
//    wins in either order.
{
  const live = { parent: null, path: PATH };
  const ghost = { parent: "pppppp", path: PATH, missing: "2026-12-01T00:00:00.000Z" };
  const a = { schema: 1, folder: "F", notes: { yyyyyy: live, abcdef: ghost } } as unknown as StructureSnapshot;
  const b = { schema: 1, folder: "F", notes: { abcdef: ghost, yyyyyy: live } } as unknown as StructureSnapshot;
  eq(indexByPath(a).get(PATH)?.id, "yyyyyy", "live entry first, retained after: the live one wins");
  eq(indexByPath(b).get(PATH)?.id, "yyyyyy", "retained entry first, live after: the live one wins");
  const twoGhosts = { schema: 1, folder: "F", notes: { abcdef: ghost, cccccc: { ...ghost, parent: "zzzzzz" } } } as unknown as StructureSnapshot;
  assert(!!indexByPath(twoGhosts).get(PATH), "two retained entries for a path still give one");
}
