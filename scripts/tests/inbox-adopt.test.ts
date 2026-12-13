/* planInboxAdoption (src/inbox-adopt.ts), phase 2 review (n) round 9 M4
 * (0.653.35): notes dropped in the import inbox keep their id and their place
 * when they can. */
import { planInboxAdoption } from "../../src/inbox-adopt";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const plan = (notes: [string, string | null, string | null][], live: [string, string | null][] = []): Record<string, string> => {
  let n = 0;
  const r = planInboxAdoption(notes.map(([key, id, parent]) => ({ key, id, parent })), new Map(live), () => `new${++n}`);
  return Object.fromEntries([...r].map(([k, v]) => [k, `${v.id}<${v.parent}`]));
};

__eq(plan([["m", "mid", "top"]], [["top", "__root__"], ["kid", "mid"]]), { m: "mid<top" }, "a live note dragged in: same id, same parent");
__eq(plan([["p", "P", "__root__"], ["c", "C", "P"]]), { p: "P<__root__", c: "C<P" }, "a foreign pair keeps its nesting");
__eq(plan([["c", "C", "P"], ["p", "P", "__root__"]]), { c: "C<P", p: "P<__root__" }, "in either order");
__eq(plan([["c", "C", "gone"]]), { c: "C<__root__" }, "a parent that isn't here: top level");
__eq(plan([["p", "P", null], ["c", "C", "P"]], [["P", "__root__"]]), { p: "new1<__root__", c: "C<new1" }, "a taken id: new one, its child follows it");
__eq(plan([["a", "X", null], ["b", "X", null]]), { a: "X<__root__", b: "new1<__root__" }, "two with one id never share it");
__eq(plan([["h", "__root__", null], ["c", "C", "__root__"]]), { h: "new1<__root__", c: "C<__root__" }, "a dropped Home note is never a second Home");
{
  const r = plan([["a", "A", "B"], ["b", "B", "A"]]);
  __eq(Object.values(r).filter((x) => x.endsWith("<__root__")).length, 1, "a circle is cut once, so both show");
}
__eq(plan([["a", "A", "L"]], [["L", "A"]]), { a: "A<__root__" }, "a circle through a live note is cut too");
__eq(plan([["a", "A", "A"]]), { a: "A<__root__" }, "its own parent: top level");
