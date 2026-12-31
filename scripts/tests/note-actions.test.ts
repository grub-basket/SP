/* Pure tests for src/note-actions.ts */
import {
  DEFAULT_ROW_BUTTONS, DEFAULT_MOBILE_ROW_BUTTONS, deriveMobileRowButtons, rowButtonsFor, seedRowOnlyButtons,
  reachableMenuIds, insertMissingDefaults, missingContextBuiltins, reconcileZapDefaults, zapDefaultSignatures,
  ZAP_DEFAULT_ORDER, DEFAULT_ZAP_SUBMENUS, actionRunsHere, menuItemShowsHere, cleanMenuPlatforms,
  doubleClickActionFor, DOUBLE_CLICK_ACTIONS,
} from "../../src/note-actions";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

// 0.579.0: an install with no saved mobile list gets the row it had before the
// list existed — React plus the custom buttons from the desktop list, never the
// desktop-only built-ins.
__eq(deriveMobileRowButtons(DEFAULT_ROW_BUTTONS), ["react", "quick", "preview"], "default desktop list → React, Star menu, Preview (the old mobile row)");
// 0.581.2: Star / Preview follow the desktop list while the mobile list is unset.
__eq(deriveMobileRowButtons(["edit", "react", "makeChild", "quick", "copy"]), ["react", "copy", "quick"], "Preview off on desktop → off on mobile; makeChild never derived; customs before the star");
__eq(deriveMobileRowButtons(["edit", "focus", "reply", "react", "copy", "cmd:app:open-settings"]), ["react", "copy", "cmd:app:open-settings"], "customs carried over in order");
__eq(deriveMobileRowButtons(["copy", "edit"]), ["react", "copy"], "React stays even if hidden on desktop (it always showed on mobile before)");
__eq(deriveMobileRowButtons([]), ["react"], "empty desktop list → just React");
// rowButtonsFor: desktop reads itemButtons; mobile reads its own list once set,
// and is DERIVED from the current desktop list while unset (never stale).
__eq(rowButtonsFor({ itemButtons: ["edit", "copy"] }, false), ["edit", "copy"], "desktop = itemButtons");
__eq(rowButtonsFor({ itemButtons: ["edit", "copy"] }, true), ["react", "copy"], "unset mobile derives from desktop");
__eq(rowButtonsFor({ itemButtons: ["edit", "move"] }, true), ["react", "move"], "…and follows a later desktop change");
__eq(rowButtonsFor({ itemButtons: ["edit", "copy"], itemButtonsMobile: ["copy"] }, true), ["copy"], "a saved mobile list wins (React hidden)");
__eq(rowButtonsFor({ itemButtons: ["edit"], itemButtonsMobile: [] }, true), [], "an EMPTY saved mobile list means no buttons, not unset");
__eq(rowButtonsFor({}, true), ["react", "quick", "preview"], "nothing loaded → default mobile row");
// 0.581.2: seedRowOnlyButtons appends the former fixed slots to SAVED lists,
// once, in their old visual order; Preview only if its old toggle was on.
__eq(seedRowOnlyButtons(["edit", "focus", "reply", "react", "copy"], false, true), ["edit", "focus", "reply", "react", "copy", "makeChild", "preview", "quick"], "desktop: appended after everything, old order");
__eq(seedRowOnlyButtons(["react", "copy"], true, true), ["react", "copy", "quick", "preview"], "mobile: Star then Preview");
__eq(seedRowOnlyButtons(["edit"], false, false), ["edit", "makeChild", "quick"], "old Preview toggle off → Preview starts hidden");
__eq(seedRowOnlyButtons(["quick", "edit"], false, true), ["quick", "edit"], "a list holding any of them was already upgraded (maybe on another device): untouched, so a hide sticks");
__eq(seedRowOnlyButtons(["react", "preview"], true, true), ["react", "preview"], "mobile: same rule");
__eq(seedRowOnlyButtons(["react", "makeChild"], true, true), ["react", "makeChild"], "mobile: Make child counts too (the mobile editor offers it)");
__eq(seedRowOnlyButtons([], false, true), ["makeChild", "preview", "quick"], "an all-hidden list still gets the slots it always showed");
__assert(DEFAULT_MOBILE_ROW_BUTTONS.every((id) => DEFAULT_ROW_BUTTONS.includes(id)), "mobile defaults are built-ins the settings editor always lists");

// --- 0.734.0: double-click / double-tap actions ------------------------------
__eq(doubleClickActionFor({}, false), "focus", "nothing saved: go inside the note");
const dbl = { doubleClickAction: "edit", doubleTapAction: "none" };
__eq([doubleClickActionFor(dbl, false), doubleClickActionFor(dbl, true)], ["edit", "none"], "desktop and mobile are separate");
__eq(doubleClickActionFor({ doubleTapAction: "cmd:app:open-settings" }, true), "cmd:app:open-settings", "an Obsidian command is kept, installed or not");
for (const bad of ["fromANewerVersion", "makeChild", "cmd:", "", 3, null]) __eq(doubleClickActionFor({ doubleClickAction: bad }, false), "focus", `${String(bad)}: the default`);
__assert(["edit", "focus", "preview", "quick"].every((id) => DOUBLE_CLICK_ACTIONS.some((a) => a.id === id)), "edit, focus, preview and the star menu are offered");
__eq(new Set(DOUBLE_CLICK_ACTIONS.map((a) => a.id)).size, DOUBLE_CLICK_ACTIONS.length, "no action is offered twice");

// --- 0.579.2: built-ins reaching customized menus ---------------------------

// reachableMenuIds follows submenu references, recursively, cycle-safe.
{
  const subs = { a: { items: ["x", "submenu:b"] }, b: { items: ["y", "submenu:a"] }, orphan: { items: ["z"] } };
  const r = reachableMenuIds(["edit", "submenu:a"], subs, "submenu:");
  __assert(r.has("x") && r.has("y") && r.has("submenu:b"), "walks nested submenus");
  __assert(!r.has("z"), "an orphan submenu's items are not reachable");
}

// insertMissingDefaults puts a new id after its nearest earlier default.
__eq(insertMissingDefaults(["edit", "copy", "delete"], ["edit", "focus", "sep", "copy", "share", "delete"], ["share"]),
  ["edit", "copy", "share", "delete"], "after the nearest earlier default");
__eq(insertMissingDefaults(["copy", "edit"], ["edit", "focus", "copy"], ["focus"]),
  ["copy", "edit", "focus"], "anchors on the user's position of the earlier default");
__eq(insertMissingDefaults(["copy"], ["edit", "copy"], ["edit"]), ["edit", "copy"], "no earlier anchor → front");
__eq(insertMissingDefaults(["a"], ["a", "sep", "b", "c"], ["b", "c"]), ["a", "b", "c"], "several new ids keep default order; dividers aren't anchors");

// missingContextBuiltins: only for a CUSTOM order; anything reachable (top level
// or inside any reachable submenu) counts as present; dividers never count.
{
  const defaults = ["edit", "sep", "submenu:move", "copy", "submenu:appearance", "delete"];
  const subs = { move: { items: ["move"] }, appearance: { items: ["setColor"] }, mine: { items: ["copy"] } };
  __eq(missingContextBuiltins([], subs, defaults), [], "empty order = live default, nothing missing");
  __eq(missingContextBuiltins(["edit", "submenu:move", "submenu:mine", "delete"], subs, defaults),
    ["submenu:appearance"], "copy nested in a user submenu is present; the new built-in submenu is missing");
}

// reconcileZapDefaults
{
  const all = zapDefaultSignatures();
  __assert(all.includes("organize/addToFocus") && all.includes("move"), "signatures cover top level + submenu items");
  // Default menu (empty order, no overrides): nothing to change but seen gets recorded.
  const r0 = reconcileZapDefaults({});
  __eq(r0.order, [], "default menu stays default");
  __eq(r0.seen, all, "seen recorded");
  __assert(r0.changed, "first run writes seen");
  // A customized Organize (from 0.529, before addToFocus) gets it once.
  const organize = { ...DEFAULT_ZAP_SUBMENUS.organize, items: DEFAULT_ZAP_SUBMENUS.organize.items.filter((x) => x !== "addToFocus") };
  const r1 = reconcileZapDefaults({ zapSubmenus: { organize } });
  __eq(r1.submenus.organize.items, DEFAULT_ZAP_SUBMENUS.organize.items, "pre-tracking new default reaches a customized submenu, at its default spot");
  // …and if the user removes it afterwards, it stays removed.
  const r2 = reconcileZapDefaults({ zapSubmenus: { organize }, zapDefaultsSeen: r1.seen });
  __assert(!r2.submenus.organize.items.includes("addToFocus"), "a removed default is not re-added");
  __assert(!r2.changed, "converged: nothing to write");
  // Moved elsewhere by the user → not duplicated.
  const r3 = reconcileZapDefaults({ zapSubmenus: { organize }, zapMenuOrder: [...ZAP_DEFAULT_ORDER, "addToFocus"] });
  __assert(!r3.submenus.organize.items.includes("addToFocus"), "already reachable elsewhere → not added again");
  // A NEW top-level default lands in a custom order at its default spot.
  const seenWithoutRedo = all.filter((x) => x !== "redo");
  const r4 = reconcileZapDefaults({ zapMenuOrder: ["undo", "move", "delete"], zapDefaultsSeen: seenWithoutRedo });
  __eq(r4.order, ["undo", "redo", "move", "delete"], "new top-level default inserted after its anchor");
}

// 0.621.0: device-limited actions and per-item menu platforms.
{
  __assert(actionRunsHere("copy", true) && actionRunsHere("copy", false), "an ordinary action runs everywhere");
  __assert(actionRunsHere("copyOtherVault", false), "desktop-only action runs on desktop");
  __assert(!actionRunsHere("copyOtherVault", true), "desktop-only action is hidden on mobile");
  __assert(actionRunsHere("copyOtherVault", true, ["copyOtherVault"]), "…unless forced on");
  __assert(!actionRunsHere("cutOtherVault", true, ["copyOtherVault"]), "forcing one doesn't force another");
  __assert(menuItemShowsHere("copy", true, {}), "no platform choice → shows");
  __assert(!menuItemShowsHere("copy", true, { copy: "desktop" }), "desktop item hidden on mobile");
  __assert(menuItemShowsHere("copy", false, { copy: "desktop" }), "desktop item shown on desktop");
  __assert(!menuItemShowsHere("copy", false, { copy: "mobile" }), "mobile item hidden on desktop");
  __assert(!menuItemShowsHere("copyOtherVault", true, { copyOtherVault: "mobile" }), "a platform choice can't bring back an action that can't run here");
  __assert(menuItemShowsHere("copyOtherVault", true, { copyOtherVault: "mobile" }, ["copyOtherVault"]), "…but forcing does");
  __eq(cleanMenuPlatforms({ a: "desktop", b: "mobile", c: "both", d: 3 }), { a: "desktop", b: "mobile" }, "only desktop/mobile values kept");
  __eq(cleanMenuPlatforms({ a: "desktop", b: "mobile" }, ["b"]), { b: "mobile" }, "entries for items no longer in the menu dropped");
  __eq(cleanMenuPlatforms(null), {}, "junk → empty");
  __eq(cleanMenuPlatforms(["desktop"]), {}, "array → empty");
}
