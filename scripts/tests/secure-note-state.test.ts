/* Pure tests for src/secure-note-state.ts (0.627.0: a secure note's colour,
 * task state and list pin; the order pinned rows are shown in). */
import {
  hoistSecurePinned, isSecureColor, secureColorPatch, secureCompletePatch, secureIsCompleted,
  secureFindHaystack, secureIsTaskTagged, secureListPinPatch, secureNoteColor, securePinAt, securePinEdge, secureShowsTick, secureTaskPatch,
} from "../../src/secure-note-state";
import { applyHeaderPatch } from "../../src/secure-header-patch";
import { siftMatch } from "../../src/types";
import type { SecureNoteHeader } from "../../src/secure-note-format";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const H = (over: Partial<SecureNoteHeader> = {}): SecureNoteHeader => ({
  v: 1, id: "a1", parent: "__root__", created: "2026-11-30T10:00:00.000Z", title: "T",
  tags: [], links: [], attachments: [], fm: {}, ...over,
});
const NOW = "2026-11-30T12:00:00.000Z";

// ---- colour ----
{
  __eq(["#abc", "#AABBCC", "#aabbcc80", " #abc "].map(isSecureColor), [true, true, true, true], "hex colours (3, 6, 8 digits, any case, padded)");
  __eq(["red", "#ab", "#abcd", "#aabbccd", "url(x)", "#abc;color:red", 5, null].map(isSecureColor),
    [false, false, false, false, false, false, false, false], "anything else is not a colour");
  __eq(secureNoteColor(H({ fm: { color: " #FF0000 " } })), "#FF0000", "read and trimmed");
  __eq(secureNoteColor(H({ fm: { color: "red; background: url(x)" } })), null, "a non-hex value reads as no colour");
  __eq(secureNoteColor(undefined), null, "no header: no colour");
  __eq(secureColorPatch("#00ff00"), { fm: { color: "#00ff00" } }, "set");
  __eq(secureColorPatch(null), { fm: { color: null } }, "clear");
  let threw = false;
  try { secureColorPatch("blue"); } catch { threw = true; }
  __assert(threw, "a bad colour is refused, never stored");
  const r = applyHeaderPatch(H({ fm: { color: "#111111" } }), secureColorPatch(null));
  __eq([r.next.fm, r.inverse], [{}, { fm: { color: "#111111" } }], "clearing removes the key; undo puts it back");
}

// ---- task ----
{
  __eq([secureIsTaskTagged(H({ tags: ["Task"] })), secureIsTaskTagged(H({ fm: { task: true } })), secureIsTaskTagged(H())],
    [true, true, false], "tagged: the tag (any case) or the old task: true");
  __eq([secureShowsTick(H({ fm: { completed: false } })), secureShowsTick(H({ tags: ["task"] })), secureShowsTick(H())],
    [true, true, false], "a tick box: tagged, or carrying completed");
  __eq([secureIsCompleted(H({ fm: { completed: true } })), secureIsCompleted(H({ fm: { completed: "true" } })), secureIsCompleted(H({ fm: { completed: false } }))],
    [true, false, false], "complete only when completed is true");

  const make = applyHeaderPatch(H({ tags: ["idea"], fm: { task: true } }), secureTaskPatch(H(), true));
  __eq([make.next.tags, make.next.fm], [["idea", "task"], { completed: false }], "make: tag added, empty tick box, the old flag dropped");
  const back = applyHeaderPatch(make.next, make.inverse);
  __eq([back.next.tags, back.next.fm], [["idea"], { task: true }], "undo of make puts back exactly what was there");

  const done = H({ fm: { completed: true, completedAt: NOW } });
  __eq(secureTaskPatch(done, true), { tagsAdd: ["task"], fm: { task: null } }, "make keeps an existing completed value");
  const un = applyHeaderPatch(H({ tags: ["TASK", "x"], fm: { completed: true, completedAt: NOW, due: "d" } }), secureTaskPatch(null, false));
  __eq([un.next.tags, un.next.fm], [["x"], { due: "d" }], "unmake: tag, completed and completedAt go; other keys stay");
}

// ---- complete ----
{
  const on = applyHeaderPatch(H({ tags: ["task"], fm: { completed: false } }), secureCompletePatch(true, NOW));
  __eq(on.next.fm, { completed: true, completedAt: NOW }, "tick: completed + when");
  __eq(on.inverse, { fm: { completed: false, completedAt: null } }, "undo: back to an empty box, no stamp");
  const off = applyHeaderPatch(on.next, secureCompletePatch(false, NOW));
  __eq(off.next.fm, {}, "untick removes both");
}

// ---- list pin ----
{
  __eq([securePinEdge(H({ fm: { listPinned: true } })), securePinEdge(H({ fm: { listPinned: "top" } })),
    securePinEdge(H({ fm: { listPinned: "bottom" } })), securePinEdge(H({ fm: { listPinned: "side" } })), securePinEdge(H())],
  ["top", "top", "bottom", null, null], "edges (true = top, as the plain list reads it)");
  __eq([securePinAt(H({ fm: { listPinnedAt: NOW } })), securePinAt(H({ fm: { listPinnedAt: "nope" } })), securePinAt(H())],
    [Date.parse(NOW), 0, 0], "pin time, 0 when unknown");

  const p1 = secureListPinPatch(H(), "top", NOW);
  __eq(p1, { patch: { fm: { listPinned: "top", listPinnedAt: NOW } }, pinned: true }, "pin: edge + when");
  const pinned = H({ fm: { listPinned: "top", listPinnedAt: "2026-01-01T00:00:00.000Z" } });
  __eq(secureListPinPatch(pinned, "top", NOW), { patch: { fm: { listPinned: null, listPinnedAt: null } }, pinned: false }, "same edge again: unpin");
  __eq(secureListPinPatch(pinned, "bottom", NOW), { patch: { fm: { listPinned: "bottom" } }, pinned: true }, "other edge: moved, first pin time kept");
  const r = applyHeaderPatch(pinned, secureListPinPatch(pinned, "top", NOW).patch);
  __eq(applyHeaderPatch(r.next, r.inverse).next.fm, pinned.fm, "undo of an unpin restores edge and time");
}

// ---- hoisting ----
{
  const edge: Record<string, "top" | "bottom" | null> = { a: null, b: "bottom", c: "top", d: null, e: "top", f: "bottom" };
  const at: Record<string, number> = { b: 5, c: 30, e: 10, f: 1 };
  const out = hoistSecurePinned(["a", "b", "c", "d", "e", "f"], (id) => edge[id] ?? null, (id) => at[id] ?? 0);
  __eq(out, ["e", "c", "a", "d", "f", "b"], "top pins by pin time, then the rest in order, then bottom pins by pin time");
  const same = hoistSecurePinned(["x", "y", "z"], (id) => (id === "x" ? null : "top"), () => 0);
  __eq(same, ["y", "z", "x"], "equal pin times keep their order");
  const ids = ["p", "q"];
  const none = hoistSecurePinned(ids, () => null, () => 0);
  __eq(none, ["p", "q"], "nothing pinned: the same order");
  __assert(none !== ids, "and a copy, never the input array");
}

// ---- find (0.628.0) ----
{
  const h = H({ title: "Budget for Q3", tags: ["work", "idea"] });
  __eq(secureFindHaystack(h), "Budget for Q3 #work #idea ", "title and tags as #tag");
  __eq(secureFindHaystack(h, "the numbers"), "Budget for Q3 #work #idea the numbers", "plus the text when given");
  __eq(secureFindHaystack(undefined, "x"), "x", "no header: just the text");
  __assert(siftMatch("q3 idea", secureFindHaystack(h)), "words from title and tags, any order");
  __assert(siftMatch("#work", secureFindHaystack(h)), "a #tag query");
  __assert(siftMatch("budget numbers", secureFindHaystack(h, "the numbers")), "a word from the title and one from the text together");
  __assert(!siftMatch("numbers", secureFindHaystack(h)), "the text only when given");
}

// ---- 0.632.0: the recolour notice's secure part (counts only) ----
{
  const { secureRecolorSummary } = await import("../../src/secure-note-state");
  __eq(secureRecolorSummary({ notes: 0, folders: 0, locked: 0, unavailable: 0, failed: 0 }), "", "nothing to say");
  __eq(secureRecolorSummary({ notes: 3, folders: 1, locked: 0, unavailable: 0, failed: 0 }), "3 notes in 1 open secure folder", "changed");
  __eq(secureRecolorSummary({ notes: 1, folders: 2, locked: 1, unavailable: 0, failed: 0 }),
    "1 note in 2 open secure folders; 1 locked secure folder was left as it was (unlock and recolor again to change it)", "changed and one locked");
  __eq(secureRecolorSummary({ notes: 0, folders: 0, locked: 2, unavailable: 0, failed: 1 }),
    "2 locked secure folders were left as they were (unlock and recolor again to change them); 1 secure folder couldn't be changed", "locked and failed");
  __eq(secureRecolorSummary({ notes: 0, folders: 0, locked: 0, unavailable: 2, failed: 0 }),
    "2 secure folders that can't be opened on this device right now kept their colors", "can't be opened here: no unlock advice");
}
