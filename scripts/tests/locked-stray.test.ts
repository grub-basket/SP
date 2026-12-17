// 0.659.7: a locked note whose parent is gone shows once, at Home, with its own
// title; one whose parent is there shows only under it.
(globalThis as any).window ??= globalThis;
import StashpadPlugin from "../../src/main";
import { liveVault } from "./live-vault";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const v = liveVault();
const pl: any = Object.create(StashpadPlugin.prototype);
pl.app = v.app;
for (const n of ["kept", "stray", "synced", "top"]) v.put(`A/${n}.stashenc`, "x");
pl.settings = { lockedSubtrees: [
  { folder: "A", blob: "A/kept.stashenc", title: "Kept", rootId: "k1", parentId: "ppp", count: 1 },
  { folder: "A", blob: "A/stray.stashenc", title: "Stray", rootId: "s1", parentId: "gone", prevSibling: "k1", count: 3 },
  { folder: "A", blob: "A/top.stashenc", title: "Top", rootId: "t1", parentId: "__root__", prevSibling: "ppp", count: 1 },
] };
const there = (id: string): boolean => id === "ppp" || id === "__root__";
const at = (id: string, f?: (id: string) => boolean): unknown[] => pl.lockedSubtreesFor("A", id, f).map((x: any) => [x.title, x.rootId ?? null, x.parentId, x.prevSibling]);
__eq(at("ppp", there), [["Kept", "k1", "ppp", null]], "under its parent");
__eq(at("__root__", there), [["Stray", "s1", "__root__", "gone"], ["Top", "t1", "__root__", "ppp"], ["synced", null, "__root__", null]],
  "at Home: the stray with its title, the top-level one, one known only by its file; not the nested one again");
__eq(at("gone", there), [], "nothing under a parent that isn't there");
__eq(at("gone").length + at("__root__").length, 5, "callers that can't tell still get both places");
