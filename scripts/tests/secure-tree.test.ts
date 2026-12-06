/* Pure tests for src/secure-tree.ts (0.620.3: a secure folder's tree from its
 * sealed headers). */
import { SECURE_POSITION_STEP, buildSecureTree, compareSecureSiblings, nextSecurePosition, secureSubtreeIds, secureTitleFromBody, secureTrashRestorePlan } from "../../src/secure-tree";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const R = "__root__";
const e = (id: string, parent = R, position?: number, created = "2026-11-28T10:00:00.000Z") => ({ id, parent, position, created });

{
  const t = buildSecureTree([
    e("b", R, 2048), e("a", R, 1024), e("c", R, undefined, "2026-11-28T09:00:00.000Z"),
    e("d", R, undefined, "2026-11-28T08:00:00.000Z"), e("k1", "a", 1024), e("k2", "a", 512),
  ]);
  __eq(t.get(R)!.children, ["a", "b", "d", "c"], "positioned first, by position; then by created");
  __eq(t.get("a")!.children, ["k2", "k1"], "children ordered by position");
  __eq(t.get("k1")!.parent, "a", "parent kept");
}
{
  const t = buildSecureTree([e("x", "x"), e("y", "missing"), e(R, R)]);
  __eq(t.get("x")!.parent, R, "a note naming itself as parent hangs off ROOT");
  __eq(t.get("y")!.parent, R, "a note whose parent isn't there hangs off ROOT");
  __eq(t.get(R)!.children.sort(), ["x", "y"], "both shown; an entry with the ROOT id is ignored");
}
{
  const t = buildSecureTree([e("a", "b"), e("b", "a"), e("c", "b")]);
  const top = t.get(R)!.children;
  __eq(top.length, 1, "a two-note cycle is broken: one of them goes to ROOT");
  const all = [...t.values()].filter((n) => n.id !== R);
  // Every node reaches ROOT.
  for (const n of all) {
    let p = n.parent, hops = 0;
    while (p && p !== R && hops < 10) { p = t.get(p)!.parent; hops++; }
    __assert(p === R, `${n.id} reaches ROOT`);
  }
}
{
  // Blind review: a note leading INTO a cycle keeps its parent, whatever the input order.
  const orders = [
    [e("c", "b"), e("a", "b"), e("b", "a")],
    [e("a", "b"), e("b", "a"), e("c", "b")],
    [e("b", "a"), e("c", "b"), e("a", "b")],
  ];
  const shapes = orders.map((o) => { const t = buildSecureTree(o); return ["a", "b", "c"].map((id) => `${id}<${t.get(id)!.parent}`).join(" "); });
  __eq(new Set(shapes).size, 1, "the same tree whatever order the headers came in");
  __eq(buildSecureTree(orders[0]).get("c")!.parent, "b", "c keeps its real parent b");
  const tail = buildSecureTree([e("t", "x"), e("x", "y"), e("y", "z"), e("z", "x")]);
  __eq(tail.get("t")!.parent, "x", "a tail into a 3-cycle keeps its parent");
  __eq([..."xyz"].filter((id) => tail.get(id)!.parent === R).length, 1, "exactly one cycle member goes to ROOT");
}
{
  __eq(compareSecureSiblings(e("a", R, 5), e("b", R, 5)), -1, "same position and created: by id");
  __eq(nextSecurePosition([]), SECURE_POSITION_STEP, "first note");
  __eq(nextSecurePosition([e("a", R, 1024), e("b", R, 4096)]), 4096 + SECURE_POSITION_STEP, "after the last positioned sibling");
  __eq(nextSecurePosition([e("a", R, 1024), e("u")]), undefined, "an unpositioned sibling: no position, so it sorts last by created");
  const t = buildSecureTree([e("a", R, 1024), e("u", R, undefined, "2026-11-28T09:00:00.000Z"), e("new", R, undefined, "2026-11-28T11:00:00.000Z")]);
  __eq(t.get(R)!.children, ["a", "u", "new"], "and it does land last");
}
{
  __eq(secureTitleFromBody("Plain first line\nmore"), "Plain first line", "first line");
  __eq(secureTitleFromBody("\n\n## Heading\nbody"), "Heading", "blank lines and heading marks skipped");
  __eq(secureTitleFromBody("- [ ] buy milk"), "buy milk", "list + task marks");
  __eq(secureTitleFromBody("> quoted"), "quoted", "quote mark");
  __eq(secureTitleFromBody("   \n  "), "Untitled", "no words");
  __eq(secureTitleFromBody("x".repeat(300)).length, 200, "capped at 200");
}

// ---- 0.623.0: secureSubtreeIds (what a delete takes) ----
{
  // a ── b ── c        d
  //   └─ e
  const t = buildSecureTree([e("a", R, 1), e("b", "a", 1), e("c", "b", 1), e("e", "a", 2), e("d", R, 2)]);
  const ids = secureSubtreeIds(t, ["a"]);
  __eq(ids.sort(), ["a", "b", "c", "e"], "a note and everything under it");
  const order = secureSubtreeIds(t, ["a"]);
  __assert(order.indexOf("c") < order.indexOf("b") && order.indexOf("b") < order.indexOf("a") && order.indexOf("e") < order.indexOf("a"), "deepest first");
  __eq(secureSubtreeIds(t, ["b", "a", "b"]).length, 4, "overlapping roots: each note once");
  const o2 = secureSubtreeIds(t, ["b", "a"]);
  __assert(o2.indexOf("b") < o2.indexOf("a"), "a root listed before its own parent still comes first");
  __eq(secureSubtreeIds(t, [R, "nope", "d"]), ["d"], "ROOT and unknown ids skipped");
  const cyc = buildSecureTree([e("x", "y"), e("y", "x")]);
  __eq(secureSubtreeIds(cyc, ["x", "y"]).sort(), ["x", "y"], "a broken cycle: terminates, each once");
}

// ---- 0.625.0: what a restore from a secure folder's trash brings back ----
{
  // The trash's own tree: a1 ── b2 ── d4, a1 ── e5, and c3 alone; f6's parent
  // isn't in the trash (a live note, or gone), so it is a top-level group.
  const t = buildSecureTree([e("a1"), e("b2", "a1"), e("d4", "b2"), e("e5", "a1"), e("c3"), e("f6", "zz")]);
  __eq(secureTrashRestorePlan(t, ["a1"]), { ids: ["d4", "b2", "e5", "a1"], ancestors: 0 }, "a top note: with everything inside it, deepest first");
  __eq(secureTrashRestorePlan(t, ["b2"]), { ids: ["d4", "b2", "a1"], ancestors: 1 }, "a nested note: with what's inside it and the note it was in, not that note's other notes");
  __eq(secureTrashRestorePlan(t, ["d4"]), { ids: ["d4", "b2", "a1"], ancestors: 2 }, "two levels down: both notes above it");
  __eq(secureTrashRestorePlan(t, ["c3", "f6"]), { ids: ["c3", "f6"], ancestors: 0 }, "groups on their own");
  __eq(secureTrashRestorePlan(t, ["d4", "a1"]), { ids: ["d4", "b2", "e5", "a1"], ancestors: 0 }, "a chain already inside a picked note isn't counted as ancestors");
  __eq(secureTrashRestorePlan(t, ["nope", R]), { ids: [], ancestors: 0 }, "unknown ids and ROOT skipped");
  const cyc = buildSecureTree([e("x", "y"), e("y", "x"), e("z", "y")]);
  const pc = secureTrashRestorePlan(cyc, ["z"]);
  __eq([...pc.ids].sort(), ["x", "y", "z"], "a broken cycle: terminates, each once");
  __eq(pc.ids[0], "z", "deepest first even under a broken cycle");
}

