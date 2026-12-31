/** 0.650.0: Stashpad's search hotkeys (Search, Search in parent, Find in list)
 *  from the tabs that aren't a Stashpad list: Focus, Kanban, the aggregate
 *  tabs (calendar, heatmap, timeline, watchlist, …), trash, log, notifications
 *  and the sidebar panels.
 *
 *  Those bindings used to live only in `StashpadView.onDocKeyDown`, which
 *  returns early unless its own leaf is the active one — so from any other
 *  Stashpad tab the chord did nothing (or fell through to Obsidian).
 *
 *  Routing matches the sidebar panel's Search button (`openSearchFromPanel`):
 *  the search runs on the last-active Stashpad list tab, else the first open
 *  one, else a freshly opened default tab. Find in list focuses the tab's own
 *  search box when it has one; with no list to filter it runs Search instead.
 *
 *  The showcase tab is left out on purpose: it owns Mod+F (find on the page). */
import { Scope, type App, type EventRef, type KeymapEventHandler, type WorkspaceLeaf } from "obsidian";
import {
  STASHPAD_VIEW_TYPE, STASHPAD_FOCUS_VIEW_TYPE, STASHPAD_KANBAN_VIEW_TYPE,
  STASHPAD_AGGREGATE_VIEW_TYPE, STASHPAD_TRASH_VIEW_TYPE, STASHPAD_LOG_VIEW_TYPE,
  STASHPAD_NOTIFICATIONS_VIEW_TYPE, STASHPAD_PANELS_VIEW_TYPE,
  STASHPAD_FOLDER_PANEL_VIEW_TYPE, STASHPAD_DETAIL_VIEW_TYPE,
} from "./types";
import { isTypingKey, matchBinding } from "./view-keys";
import { isAnyModalOpen } from "./view-helpers";
import { preferredStashpadLeaf, type LeafRecencyHost } from "./leaf-lookup";

/** View types that get the search hotkeys from here. */
export const OTHER_VIEW_SEARCH_TYPES: ReadonlySet<string> = new Set([
  STASHPAD_FOCUS_VIEW_TYPE,
  STASHPAD_KANBAN_VIEW_TYPE,
  STASHPAD_AGGREGATE_VIEW_TYPE,
  STASHPAD_TRASH_VIEW_TYPE,
  STASHPAD_LOG_VIEW_TYPE,
  STASHPAD_NOTIFICATIONS_VIEW_TYPE,
  STASHPAD_PANELS_VIEW_TYPE,
  STASHPAD_FOLDER_PANEL_VIEW_TYPE,
  STASHPAD_DETAIL_VIEW_TYPE,
]);

type Binding = { primary: string; secondary: string; preferRight: boolean; useBoth?: boolean };

export interface OtherViewSearchHost extends LeafRecencyHost {
  app: App;
  settings: { bindings: Record<string, Binding | undefined>; searchOpensInNewTab?: boolean };
  activateView(opts: { reveal: boolean }): Promise<void>;
  callOnView(v: unknown, method: string, ...args: unknown[]): void;
}

type Action = "search" | "searchInParent" | "findInList";

/** Which search action a keydown asks for, if any. */
function actionFor(e: KeyboardEvent, b: Record<string, Binding | undefined>): Action | null {
  if (matchBinding(e, b.search)) return "search";
  if (matchBinding(e, b.searchInParent)) return "searchInParent";
  if (matchBinding(e, b.findInList)) return "findInList";
  return null;
}

/** The tab's own search box, for Find in list (the aggregate tabs have one). */
function ownSearchInput(leaf: WorkspaceLeaf): HTMLInputElement | null {
  const root = (leaf.view as unknown as { containerEl?: HTMLElement }).containerEl;
  return root?.querySelector<HTMLInputElement>(
    'input[type="search"], input[type="text"][placeholder^="Search"], input[type="text"][placeholder^="Filter"]',
  ) ?? null;
}

/** The part of a Stashpad view this looks at. */
type SearchList = { getViewType?: () => string };

/** The Stashpad list tab the search runs on. Reveals it only when the result
 *  will open in that same tab (Search opens in a new tab by default), so
 *  cancelling the search leaves you where you were. */
async function targetList(host: OtherViewSearchHost): Promise<SearchList | null> {
  const reveal = host.settings.searchOpensInNewTab === false;
  let leaf = preferredStashpadLeaf(host.app, host);
  if (!leaf) {
    await host.activateView({ reveal: true });
    leaf = preferredStashpadLeaf(host.app, host);
    if (!leaf) return null;
  } else if (reveal) {
    await host.app.workspace.revealLeaf(leaf);
    // revealLeaf shows the tab but leaves the old tab as the ACTIVE leaf
    // (measured), so keys would still route as if Focus were in front.
    host.app.workspace.setActiveLeaf(leaf, { focus: false });
  }
  // Obsidian 1.7+: a background tab's view is a stub until loaded.
  const l = leaf as WorkspaceLeaf & { isDeferred?: boolean; loadIfDeferred?: () => Promise<void> };
  if (l.isDeferred && l.loadIfDeferred) await l.loadIfDeferred();
  const v = leaf.view as SearchList | undefined;
  return v?.getViewType?.() === STASHPAD_VIEW_TYPE ? v : null;
}

async function run(host: OtherViewSearchHost, action: Action, leaf: WorkspaceLeaf): Promise<void> {
  if (action === "findInList") {
    const input = ownSearchInput(leaf);
    if (input) { input.focus(); input.select(); return; }
  }
  const v = await targetList(host);
  if (!v) return;
  // 0.650.1: through the plugin's command guards (refused folder, secure
  // folder routing), as the palette commands are. Calling the view directly
  // would open the plain search over a secure folder, whose Create writes an
  // unencrypted note into it.
  host.callOnView(v, action === "searchInParent" ? "openSearchInParentModal" : "openSearchModal");
}


/** 0.650.1: claim the chords through each tab's own keymap Scope (`view.scope`).
 *
 *  A capture-phase DOM listener isn't enough: Obsidian runs its own hotkeys
 *  from the keymap before any DOM handler, so a chord that is also an Obsidian
 *  hotkey never reaches it. Measured: Search in parent (Mod+Alt+F) collides
 *  with Obsidian's "Search & replace in current file", which swallowed it from
 *  the Focus tab.
 *
 *  Obsidian's workspace scope (each window's base scope) hands every key to the
 *  ACTIVE leaf's `view.scope` before the global hotkeys, so a scope set on the
 *  view is asked first, in whichever window the tab lives, and modals and menus
 *  still sit above it. (A first attempt pushed a scope on active-leaf-change;
 *  that had to guess the window and could land on top of an open modal.) The
 *  wildcard handler returns `false` (consumed) only for our chords and
 *  `undefined` for everything else, which then falls to the parent: the app
 *  scope with Obsidian's hotkeys, exactly as if the view had no scope.
 *
 *  None of these views sets a scope of its own today. If one ever does, ours
 *  is added to it rather than replacing it. */
export function installOtherViewSearchKeys(host: OtherViewSearchHost, register: (cb: () => void) => void, registerEvent: (ref: EventRef) => void): void {
  type ScopedView = { scope: Scope | null; getViewType(): string };
  // Per view, what we added. Weak, so a closed tab's view is freed with it.
  const attached = new WeakMap<object, { scope: Scope; ref: KeymapEventHandler; created: boolean }>();
  // One search at a time: a second press (or key repeat) while the first is
  // still bringing the list tab forward would otherwise open a second modal.
  // Bounded, so a run that never settles can't block the keys for good.
  let busyUntil = 0;
  const handler = (leaf: WorkspaceLeaf) => (e: KeyboardEvent): false | undefined => {
    if (isAnyModalOpen(e.target)) return undefined;
    if (isTypingKey(e)) return undefined; // 0.653.55
    const action = actionFor(e, host.settings.bindings ?? {});
    if (!action) return undefined;
    e.preventDefault();
    if (Date.now() < busyUntil) return false;
    busyUntil = Date.now() + 3000;
    run(host, action, leaf)
      .catch((err) => { console.error("Stashpad: search from this tab failed", err); })
      .finally(() => { busyUntil = 0; });
    return false;
  };
  const attach = (leaf: WorkspaceLeaf): void => {
    const view = leaf.view as unknown as ScopedView | undefined;
    if (!view || attached.has(view) || !OTHER_VIEW_SEARCH_TYPES.has(view.getViewType?.())) return;
    const created = !view.scope;
    const scope = view.scope ?? new Scope(host.app.scope);
    view.scope = scope;
    attached.set(view, { scope, ref: scope.register(null, null, handler(leaf)), created });
  };
  const attachAll = (): void => {
    host.app.workspace.iterateAllLeaves((l) => { attach(l); });
  };
  host.app.workspace.onLayoutReady(attachAll);
  registerEvent(host.app.workspace.on("layout-change", attachAll));
  registerEvent(host.app.workspace.on("active-leaf-change", (l) => { if (l) attach(l); }));
  // Unload: take our handler (and any scope we created) back off the open views.
  register(() => {
    host.app.workspace.iterateAllLeaves((l) => {
      const view = l.view as unknown as ScopedView | undefined;
      const a = view ? attached.get(view) : undefined;
      if (!view || !a) return;
      a.scope.unregister(a.ref);
      if (a.created && view.scope === a.scope) view.scope = null;
    });
  });
}
