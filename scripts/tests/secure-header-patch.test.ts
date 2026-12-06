/* Pure tests for src/secure-header-patch.ts (0.626.0: patching a secure note's
 * sealed header; positions for a reorder). */
import { applyHeaderPatch, isEmptyPatch, secureReorderAmong, secureReorderPositions, sortedSiblings } from "../../src/secure-header-patch";
import type { SecureNoteHeader } from "../../src/secure-note-format";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const H = (over: Partial<SecureNoteHeader> = {}): SecureNoteHeader => ({
  v: 1, id: "a1", parent: "__root__", created: "2026-11-30T10:00:00.000Z", title: "T",
  tags: ["idea"], links: [], attachments: [], fm: { color: "#ff0000", due: "2026-12-01" }, ...over,
});

// ---- applyHeaderPatch ----
{
  const h = H({ position: 1024 });
  const r = applyHeaderPatch(h, { parent: "p2", position: 2048 });
  __eq([r.next.parent, r.next.position, r.changed], ["p2", 2048, true], "parent and position");
  __eq(r.inverse, { parent: "__root__", position: 1024 }, "the inverse names the old values");
  __eq([h.parent, h.position], ["__root__", 1024], "the input header is untouched");
  const back = applyHeaderPatch(r.next, r.inverse);
  __eq([back.next.parent, back.next.position], ["__root__", 1024], "the inverse puts it back");
}
{
  const r = applyHeaderPatch(H(), { position: 512 });
  __eq(r.inverse, { position: null }, "no position before: the inverse removes it");
  const back = applyHeaderPatch(r.next, r.inverse);
  __assert(!("position" in back.next), "and removing leaves no key");
  __eq(applyHeaderPatch(H({ position: 7 }), { position: 7 }).changed, false, "same value: no change");
}
{
  const r = applyHeaderPatch(H(), { tagsAdd: ["task", "IDEA"], tagsRemove: ["nope"] });
  __eq(r.next.tags, ["idea", "task"], "a tag added once, matched without case; a missing remove is fine");
  __eq(r.inverse, { tagsRemove: ["task"] }, "the inverse removes only what was added");
  const r2 = applyHeaderPatch(r.next, { tagsRemove: ["TASK"] });
  __eq([r2.next.tags, r2.inverse], [["idea"], { tagsAdd: ["task"] }], "removed by name; the inverse adds it back as it was");
}
{
  const r = applyHeaderPatch(H(), { fm: { color: "#00ff00", completed: true, due: null } });
  __eq(r.next.fm, { color: "#00ff00", completed: true }, "set, add and remove fm keys");
  __eq(r.inverse, { fm: { color: "#ff0000", completed: null, due: "2026-12-01" } }, "the inverse per key");
  __eq(applyHeaderPatch(r.next, r.inverse).next.fm, { color: "#ff0000", due: "2026-12-01" }, "back as it was");
  let threw = 0;
  for (const k of ["parent", "id", "position", "created", "title", "tags", "__proto__", "constructor", "children"]) {
    try { applyHeaderPatch(H(), { fm: { [k]: "x" } }); } catch { threw++; }
  }
  __eq(threw, 9, "fm can't reach the keys the header owns, nor prototype keys");
  __eq(applyHeaderPatch(H(), { fm: { color: "#ff0000" } }).changed, false, "same fm value: no change");
}
{
  __assert(isEmptyPatch({}) && isEmptyPatch({ tagsAdd: [], fm: {} }), "empty patches");
  __assert(!isEmptyPatch({ position: null }) && !isEmptyPatch({ fm: { a: 1 } }), "non-empty patches");
}

// ---- secureReorderPositions ----
{
  const e = (id: string, position?: number) => ({ id, parent: "p", position, created: "2026-11-30T10:00:00.000Z" });
  const sib = [e("a", 1024), e("b", 2048), e("c", 3072)];
  __eq(secureReorderPositions(sib, "c", 0), [{ id: "c", position: 0 }], "to the top: one step before the first");
  __eq(secureReorderPositions(sib, "a", 9), [{ id: "a", position: 4096 }], "to the bottom (clamped): one step after the last");
  __eq(secureReorderPositions(sib, "c", 1), [{ id: "c", position: 1536 }], "between two: halfway, only the moving note changes");
  __eq(secureReorderPositions(sib, "b", 1), [], "already there: nothing");
  // no room: renumber
  const tight = [e("a", 1), e("b", 1 + 1e-9), e("c", 3)];
  const r = secureReorderPositions(tight, "c", 1);
  __eq(r.map((x) => x.id).sort(), ["a", "b", "c"], "no room between two: every one renumbered");
  const pos = new Map(r.map((x) => [x.id, x.position]));
  __assert(pos.get("a")! < pos.get("c")! && pos.get("c")! < pos.get("b")!, "in the new order");
  // a sibling with no position: renumber in the shown order
  const mixed = sortedSiblings([e("a", 1024), e("b"), e("c")]);
  __eq(mixed.map((x) => x.id), ["a", "b", "c"], "unpositioned sort after positioned");
  const r2 = secureReorderPositions(mixed, "c", 1);
  __eq(r2, [{ id: "c", position: 2048 }, { id: "b", position: 3072 }], "only the ones whose number changes (a keeps 1024)");
  // a note coming from elsewhere (not among the siblings yet)
  __eq(secureReorderPositions(sib, "z", 3, e("z")), [{ id: "z", position: 4096 }], "a newcomer appended at the end");
  __eq(secureReorderPositions([], "z", 0, e("z")), [{ id: "z", position: 1024 }], "an empty list");
  __eq(secureReorderPositions(sib, "nope", 0), [], "an unknown note and no entry: nothing");
}

// ---- secureReorderAmong (0.627.0 blind review: reorder among the unpinned rows) ----
{
  const e = (id: string, position?: number, created = "2026-11-30T10:00:00.000Z") => ({ id, parent: "p", position, created });
  // A, B, C with no positions (created order), B pinned: visible rows A, C.
  const base = sortedSiblings([e("a", undefined, "2026-11-30T10:00:01.000Z"), e("b", undefined, "2026-11-30T10:00:02.000Z"), e("c", undefined, "2026-11-30T10:00:03.000Z")]);
  const old = secureReorderPositions(base.filter((x) => x.id !== "b"), "a", 1);
  __assert(!old.some((x) => x.id === "b"), "negative control: working over the visible rows alone leaves the hidden B without a position");
  const r = secureReorderAmong(base, ["a", "c"], "a", 1);
  const pos = new Map(r.map((x) => [x.id, x.position]));
  __assert(pos.has("b"), "every sibling renumbered, the hidden one included");
  __assert(pos.get("b")! < pos.get("c")! && pos.get("c")! < pos.get("a")!, "A after C; B keeps its place before C");
}
{
  const e = (id: string, position?: number) => ({ id, parent: "p", position, created: "2026-11-30T10:00:00.000Z" });
  // A 1024, P 1536 (pinned), C 2048, D 3072: D between A and C as shown.
  const base = [e("a", 1024), e("p", 1536), e("c", 2048), e("d", 3072)];
  __eq(secureReorderPositions(base.filter((x) => x.id !== "p"), "d", 1), [{ id: "d", position: 1536 }],
    "negative control: over the visible rows alone, D lands on the hidden note's position");
  const r = secureReorderAmong(base, ["a", "c", "d"], "d", 1);
  __eq(r, [{ id: "d", position: 1792 }], "over all siblings: just before C, after the hidden P, a position of its own");
  __eq(secureReorderAmong(base, ["a", "c", "d"], "a", 1), [{ id: "a", position: 2560 }], "down one (past C): just before D");
  __eq(secureReorderAmong(base, ["a", "c", "d"], "a", 9), [{ id: "a", position: 4096 }], "to the bottom: after the last visible row");
  __eq(secureReorderAmong(base, ["a"], "a", 0), [], "the only visible row: nothing to do");
  __eq(secureReorderAmong(base, ["a", "c"], "zz", 0), [], "a note that isn't a sibling: nothing");
}
