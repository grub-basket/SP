import { App, ItemView, Menu, Platform, TFile, WorkspaceLeaf, setIcon, type EventRef } from "obsidian";
import { notify } from "./notify";
import { returnToOriginOnClose } from "./leaf-return";
import type StashpadPlugin from "./main";
import {
  ROOT_ID,
  STASHPAD_PANELS_VIEW_TYPE,
  STASHPAD_VIEW_TYPE,
  fmHasTag,
  parseAssignees,
  parseAuthorRef,
  type PinnedNoteRef,
  type StashpadId,
} from "./types";
import { formatDateOnly, formatTimeOnly } from "./format";
import { dueDeadlineMs, isBareDateDue } from "./due-warmth";
import { readId, sameId } from "./id-service";
import { PinAliasModal } from "./modals";
import { collectTasks as collectTasksShared, titleFromTaskFile, type TaskItem } from "./task-collect";
import { isFailedTask } from "./task-render";
import { TaskReviewModal } from "./task-review-modal";
import { toggleTaskFile } from "./task-complete";

/** 0.74.3: render a child-count badge into `host` (replaces the old
 *  caret expander in the Pinned + detail panels). Collapsed shows a
 *  muted badge; expanded adds .is-expanded for the accent tint. Count
 *  caps at "99+" so triple-digit subtrees stay compact. Shared by
 *  StashpadPanelsView + StashpadDetailView so the two outline UIs
 *  stay visually identical. */
export function renderCountBadge(host: HTMLElement, count: number, expanded: boolean): void {
  const badge = host.createSpan({ cls: "stashpad-count-badge" });
  if (expanded) badge.addClass("is-expanded");
  badge.setText(count > 99 ? "99+" : String(count));
}

/** 0.524.1 (perf P44): lets a sidebar view skip a scheduled rebuild while it is
 *  hidden (a background tab: an ancestor is display:none, so offsetParent is
 *  null) and run it the moment it is shown. Desktop only: on mobile the gate is
 *  off and every tick renders as before. A closed mobile drawer IS display:none
 *  (Obsidian hides it once the close animation ends), so without that check the
 *  owed render would run on the first frame of opening the drawer, mid-swipe.
 *  That path was never part of this design or its tests, so it is left alone.
 *  Shared by StashpadPanelsView + StashpadFolderPanelView.
 *
 *  The first try (0.519.4) was reverted after live testing: when a tab was
 *  hidden and shown again within one frame (shown from a requestAnimationFrame
 *  callback queued after the skipped tick), no observer ever saw its size
 *  change, so neither Obsidian's onResize nor a rAF re-check fired once it was
 *  visible, and the panel kept old content. Here EVERY skip re-arms a
 *  ResizeObserver on the view's container: unobserve + observe resets its last
 *  reported size to 0x0. The browser checks observed sizes after all of a
 *  frame's rAF callbacks and before paint, so the observer fires at that check
 *  if the view is visible by then, or later when the view gets a size. Either
 *  way the render lands before the shown panel is painted. Obsidian's onResize
 *  is a second trigger. Each trigger re-checks visibility, so an early or extra
 *  fire just waits for the next one. */
export class ShowRenderGate {
  /** A render was skipped while hidden and is owed on the next show. */
  private renderWhenShown = false;
  private ro: ResizeObserver | null = null;
  private roWin: Window | null = null;
  constructor(private view: ItemView, private renderNow: () => void) {}

  /** Call from the render tick, AFTER the isConnected check. Returns true when
   *  the view is hidden and the render is owed until it is shown. Always false
   *  on mobile (see the class comment). */
  deferWhileHidden(): boolean {
    if (Platform.isMobile) return false;
    const el = this.view.containerEl;
    if (el.offsetParent) return false;
    // The observer must come from the view's OWN window: one from the main
    // window may not see layout in a popout.
    const win = el.ownerDocument?.defaultView ?? window;
    const RO = win.ResizeObserver;
    if (typeof RO !== "function") return false; // no way to hear the show, so render now
    if (!this.ro || this.roWin !== win) {
      this.ro?.disconnect();
      const ro = new RO(() => this.renderIfShown());
      this.view.register(() => ro.disconnect());
      this.ro = ro;
      this.roWin = win;
    }
    // observe() on an element that is already observed does nothing in
    // Chromium, so unobserve first, or its last reported size never resets.
    this.ro.unobserve(el);
    this.ro.observe(el);
    this.renderWhenShown = true;
    return true;
  }

  /** Call from the view's onResize; also the observer's callback. Does nothing
   *  unless a render is owed AND the view is visible right now. */
  renderIfShown(): void {
    if (!this.renderWhenShown) return;
    const el = this.view.containerEl;
    if (!el.isConnected || !el.offsetParent) return;
    this.renderWhenShown = false;
    this.ro?.unobserve(el);
    // This can run inside Obsidian's resize pass; a render error must not stop
    // the other leaves from being resized.
    try { this.renderNow(); } catch (e) { console.warn("[Stashpad] panel render on show failed", e); }
  }
}

/** 0.76.2: one task row in the Tasks panel. */
// TaskItem now lives in ./task-collect (shared with the Daily-review modal).

/** Panel ids registered with the StashpadPanelsView. Future panels
 *  (e.g. recent activity, search results, attachments) add to this
 *  union; the master-panel button bar surfaces one button per id. */
export type PanelId = "pinned" | "shared" | "tasks";

/** Per-panel metadata used by the master button bar. */
export const PANEL_REGISTRY: Record<PanelId, { label: string; icon: string }> = {
  pinned: { label: "Pinned", icon: "pin" },
  // 0.70.0: Shared panel — surfaces notes you authored that have
  // contributors AND notes in folders whose home you authored but
  // someone else wrote.
  shared: { label: "Shared", icon: "users" },
  // 0.71.30: Tasks panel — lists notes whose frontmatter has
  // `completed: true` or any `due` key. Grouped by folder.
  tasks: { label: "Tasks", icon: "check-circle-2" },
};

/** Sidebar view containing every Stashpad panel. The top of the view
 *  is the master button bar (one button per registered panel); the
 *  rest is whichever panel is currently active. 0.68.0. */
export class StashpadPanelsView extends ItemView {
  private activePanel: PanelId = "pinned";
  /** 0.310.0: when set, this leaf is a STANDALONE view of just this one panel
   *  (no globals, no switcher) — opened in the main area from the launcher. Null
   *  = the normal combined sidebar view. Persisted via get/setState. */
  private singlePanel: PanelId | null = null;
  setSinglePanel(id: PanelId): void {
    this.singlePanel = id;
    this.activePanel = id;
    if (this.containerEl.isConnected) this.render();
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
  }
  getState(): Record<string, unknown> {
    return { ...super.getState(), singlePanel: this.singlePanel, activePanel: this.activePanel };
  }
  async setState(state: unknown, result: unknown): Promise<void> {
    const s = state as { singlePanel?: PanelId; activePanel?: PanelId } | null;
    if (s && typeof s.singlePanel === "string") this.singlePanel = s.singlePanel;
    if (s && typeof s.activePanel === "string") this.activePanel = s.activePanel;
    await (super.setState as (st: unknown, r: unknown) => Promise<void>)(state, result);
    if (this.containerEl.isConnected) this.render();
  }
  /** 0.76.4: active sub-filter within the Tasks panel. "all" stacks
   *  every section; the others show just that bucket. Per-session. */
  private taskFilter: "all" | "overdue" | "today" | "upcoming" | "nodate" | "completed" | "failed" = "all";
  /** 0.78.2: assignment sub-filter, combined with taskFilter via AND.
   *  Fixed buckets ("all"/"mine"/"others"/"byme"/"unassigned") or a
   *  per-person filter encoded as "person:<authorId>" (0.78.3). */
  private taskAssignFilter: string = "all";
  /** 0.88.1: folder sub-filter for the Tasks panel, AND-combined with the
   *  status + assignment filters. "all" = every Stashpad folder, else a
   *  specific folder path. */
  private taskFolderFilter: string = "all";
  /** 0.73.11: programmatic panel switch. Called by the per-panel
   *  command-palette entries so the sidebar lands on the right tab
   *  when invoked from the keyboard. */
  setActivePanel(id: PanelId): void {
    this.activePanel = id;
    if (this.containerEl.isConnected) this.render();
  }
  /** Ids of pinned-note rows that are currently expanded into their
   *  subtree outline. Non-persistent; resets on view re-open. */
  private expanded = new Set<string>();

  constructor(leaf: WorkspaceLeaf, private plugin: StashpadPlugin) {
    super(leaf);
  }

  getViewType(): string { return STASHPAD_PANELS_VIEW_TYPE; }
  getDisplayText(): string {
    // 0.310.0: a single-panel view names itself after that panel.
    if (this.singlePanel) return PANEL_REGISTRY[this.singlePanel].label;
    return "Stashpad panels";
  }
  getIcon(): string {
    if (this.singlePanel) return PANEL_REGISTRY[this.singlePanel].icon;
    return "panel-left";
  }

  async onOpen(): Promise<void> {
    this.render();
    // Re-render when notes change, so newly-pinned items / renamed
    // titles / color changes reflect promptly.
    this.registerEvent(this.app.metadataCache.on("changed", (f) => {
      if (this.activePanel === "tasks" && !this.tasksCareAbout(f)) return;
      this.scheduleRender();
    }));
    this.registerEvent(this.app.vault.on("rename", () => this.scheduleRender()));
    this.registerEvent(this.app.vault.on("delete", () => this.scheduleRender()));
    // 0.71.26: re-render when the user switches to a different
    // Stashpad tab so the pinned-notes panel can float that folder's
    // group to the top of the list.
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf && leaf.view.getViewType() === STASHPAD_VIEW_TYPE) this.scheduleRender();
    }));
  }

  private renderTimer: number | null = null;
  /** 0.524.1 (perf P44): a vault event while this view is a hidden tab no
   *  longer rebuilds it; the rebuild runs when the view is shown. The render
   *  on show supersedes any tick still pending, so that tick is cancelled. */
  private showGate = new ShowRenderGate(this, () => {
    if (this.renderTimer != null) { window.clearTimeout(this.renderTimer); this.renderTimer = null; }
    this.render();
  });
  private scheduleRender(): void {
    if (this.renderTimer != null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      if (!this.containerEl.isConnected) return;
      if (this.showGate.deferWhileHidden()) return;
      this.render();
    }, 80);
  }
  /** 0.524.1 (perf P44): Obsidian calls this when the view is laid out, which
   *  includes being shown. Runs a render skipped while hidden. */
  onResize(): void {
    super.onResize();
    this.showGate.renderIfShown();
  }

  private render(): void {
    const root = this.contentEl;
    root.empty();
    root.addClass("stashpad-panels-root");
    // 0.310.0: single-panel mode — a standalone full-tab view of ONE panel
    // (Pinned / Shared), opened in the main area from the launcher. Skips the
    // globals row + panel switcher and renders only that panel's body, reusing
    // the exact same render methods as the combined sidebar view. This is the
    // path toward deprecating the combined panel: each panel gets its own view.
    if (this.singlePanel) {
      root.addClass("stashpad-panels-single");
      this.activePanel = this.singlePanel;
      const body = root.createDiv({ cls: "stashpad-panels-body" });
      if (this.activePanel === "pinned") this.renderPinnedPanel(body);
      else if (this.activePanel === "shared") this.renderSharedPanel(body);
      else if (this.activePanel === "tasks") this.renderTasksPanel(body);
      return;
    }
    // 0.68.3: panel-independent actions row. Lives ABOVE the master
    // button bar and isn't tied to any panel — Search is the first
    // inhabitant; more global actions land here later. Full-width for
    // easy reachability; layout/grouping is provisional.
    const globals = root.createDiv({ cls: "stashpad-panels-globals" });
    const searchBtn = globals.createEl("button", { cls: "stashpad-panels-global-btn" });
    setIcon(searchBtn.createSpan({ cls: "stashpad-panels-global-btn-icon" }), "search");
    searchBtn.createSpan({ cls: "stashpad-panels-global-btn-text", text: "Search" });
    searchBtn.onclick = () => this.openSearchFromPanel();

    // 0.71.32: Folder Switcher — full-width global button just below
    // Search. Delegates to the plugin's openFolderPicker so the same
    // modal opens whether the user invokes it from the view header,
    // the command palette, or here.
    const folderBtn = globals.createEl("button", { cls: "stashpad-panels-global-btn" });
    setIcon(folderBtn.createSpan({ cls: "stashpad-panels-global-btn-icon" }), "folder-tree");
    folderBtn.createSpan({ cls: "stashpad-panels-global-btn-text", text: "Folder Switcher" });
    folderBtn.onclick = () => this.plugin.openFolderPicker();

    // 0.302.0: View launcher — full-width global button that opens the
    // view-launcher modal (added 0.301.0). Runs the registered command
    // so it stays in sync with the palette / hotkey entry point.
    const launcherBtn = globals.createEl("button", { cls: "stashpad-panels-global-btn" });
    setIcon(launcherBtn.createSpan({ cls: "stashpad-panels-global-btn-icon" }), "layout-grid");
    launcherBtn.createSpan({ cls: "stashpad-panels-global-btn-text", text: "Launch View" });
    launcherBtn.onclick = () => {
      (this.app as any).commands?.executeCommandById?.("stashpad:stashpad-open-view-launcher");
    };

    // 0.71.31: Log + Notifications share a row underneath Search —
    // they're sibling diagnostic shortcuts so they live side-by-side.
    const diagRow = globals.createDiv({ cls: "stashpad-panels-globals-row" });
    const logBtn = diagRow.createEl("button", { cls: "stashpad-panels-global-btn" });
    setIcon(logBtn.createSpan({ cls: "stashpad-panels-global-btn-icon" }), "scroll-text");
    logBtn.createSpan({ cls: "stashpad-panels-global-btn-text", text: "Log" });
    logBtn.onclick = () => this.openLogFromPanel();

    const notifBtn = diagRow.createEl("button", { cls: "stashpad-panels-global-btn" });
    setIcon(notifBtn.createSpan({ cls: "stashpad-panels-global-btn-icon" }), "bell");
    notifBtn.createSpan({ cls: "stashpad-panels-global-btn-text", text: "Notifications" });
    notifBtn.onclick = () => this.openNotificationsFromPanel();

    // 0.71.30: Completed-notes shortcut moved into the dedicated Tasks
    // panel below; no global button anymore.

    // Master button bar — one button per registered panel.
    const bar = root.createDiv({ cls: "stashpad-panels-bar" });
    for (const id of Object.keys(PANEL_REGISTRY) as PanelId[]) {
      const meta = PANEL_REGISTRY[id];
      const btn = bar.createEl("button", { cls: "stashpad-panels-bar-btn" });
      setIcon(btn.createSpan({ cls: "stashpad-panels-bar-btn-icon" }), meta.icon);
      btn.createSpan({ cls: "stashpad-panels-bar-btn-text", text: meta.label });
      if (this.activePanel === id) btn.addClass("is-active");
      btn.onclick = () => {
        if (this.activePanel === id) return;
        this.activePanel = id;
        this.render();
      };
    }
    const body = root.createDiv({ cls: "stashpad-panels-body" });
    if (this.activePanel === "pinned") this.renderPinnedPanel(body);
    else if (this.activePanel === "shared") this.renderSharedPanel(body);
    else if (this.activePanel === "tasks") this.renderTasksPanel(body);
  }

  // ---------- Pinned Notes panel ----------

  private openPinnedOptionsMenu(e: MouseEvent): void {
    const cur = this.plugin.settings.folderPanelPinnedGrouping ?? "pin-order";
    const menu = new Menu();
    menu.addItem((i: any) => i.setTitle("Sort by pin order").setChecked(cur === "pin-order")
      .onClick(() => void this.setPinnedGrouping("pin-order")));
    menu.addItem((i: any) => i.setTitle("Group by folder").setChecked(cur === "folder")
      .onClick(() => void this.setPinnedGrouping("folder")));
    menu.addItem((i: any) => i.setTitle("Folder tabs").setChecked(cur === "tabs")
      .onClick(() => void this.setPinnedGrouping("tabs")));
    menu.showAtMouseEvent(e);
  }

  private async setPinnedGrouping(mode: "pin-order" | "folder" | "tabs"): Promise<void> {
    if ((this.plugin.settings.folderPanelPinnedGrouping ?? "pin-order") === mode) return;
    this.plugin.settings.folderPanelPinnedGrouping = mode;
    await this.plugin.saveSettings();
    this.render();
  }

  /** 0.518.6 (perf P37): markdown files bucketed by parent dir, alive ONLY for
   *  the duration of one synchronous renderPinnedPanel() (null otherwise). A
   *  Pinned render used to walk the whole vault once per pin (findFileFor),
   *  once per pin again for its child count, and once per expanded child and
   *  per visible subtree row (childrenOf); now this panel walks it once (the
   *  plugin's listPinnedNotes still does its own walk). Keyed with the exact
   *  dir expression findFileFor / childrenOf compare against, so lookups by the
   *  raw folder argument match the old per-file test; each bucket keeps
   *  getMarkdownFiles order, so findFileFor still returns the same first match.
   *  Built here rather than in render() so the Shared and Tasks panels don't
   *  pay for it. Callers outside a Pinned render see null and fall back to the
   *  live walk. Never hand a bucket out or sort it in place. Same pattern as the
   *  folder panel's P08 index. */
  private filesByDir: Map<string, TFile[]> | null = null;

  private renderPinnedPanel(parent: HTMLElement): void {
    // 0.518.6 (perf P37): the try/finally covers the whole panel body,
    // including its early returns, so the snapshot can't outlive this
    // synchronous render even when a step throws. The fire-and-forget
    // locked-pins append never reads it.
    try {
      const byDir = new Map<string, TFile[]>();
      for (const f of this.app.vault.getMarkdownFiles()) {
        const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
        let bucket = byDir.get(dir);
        if (!bucket) { bucket = []; byDir.set(dir, bucket); }
        bucket.push(f);
      }
      this.filesByDir = byDir;
      this.renderPinnedPanelBody(parent);
    } finally {
      this.filesByDir = null;
    }
  }

  private renderPinnedPanelBody(parent: HTMLElement): void {
    const list = parent.createDiv({ cls: "stashpad-panel-pinned" });
    // 0.306.0 (encrypted-pins P1): append any LOCKED pinned bundles below the
    // live pins. Async (reads the plaintext .stashmeta sidecars) + fire-and-
    // forget, so it lands after whichever sync path below renders — including
    // the empty-state early return, which it clears if locked pins exist.
    void this.appendLockedPins(list);
    // Flat mode wants the per-row folder badge (no headers for context); grouped
    // mode hides it (the group header already names the folder).
    if ((this.plugin.settings.folderPanelPinnedGrouping ?? "pin-order") !== "folder") list.addClass("is-flat");

    // Home row + view-options button on one line: Home tucks to its content
    // width, the options button (sort by pin order / group by folder) sits to
    // its right and fills the rest of the row.
    const headRow = list.createDiv({ cls: "stashpad-pinned-headrow" });
    const homeRow = headRow.createEl("button", { cls: "stashpad-pinned-row stashpad-pinned-home" });
    const hIcon = homeRow.createSpan({ cls: "stashpad-pinned-icon" });
    setIcon(hIcon, "home");
    homeRow.createSpan({ cls: "stashpad-pinned-label", text: "Home" });
    homeRow.onclick = () => this.openHomeFromPanel();
    const optsBtn = headRow.createEl("button", { cls: "stashpad-folderpanel-iconbtn stashpad-pinned-opts" });
    setIcon(optsBtn, "list");
    optsBtn.setAttr("aria-label", "Pinned view options");
    optsBtn.onclick = (e) => { e.stopPropagation(); this.openPinnedOptionsMenu(e); };

    // 0.86.3: pins now come from note frontmatter (synced), ordered by pinnedAt.
    const pins = this.plugin.listPinnedNotes();
    if (pins.length === 0) {
      const empty = list.createDiv({ cls: "stashpad-pinned-empty" });
      empty.setText("No pinned notes yet — right-click a note and choose “Pin to sidebar.”");
      return;
    }

    // 0.95.2: "Sort by pin order" = flat list; "Group by folder" = the original
    // per-Stashpad grouping (shared setting with the folder panel's Pinned list).
    const grouping = this.plugin.settings.folderPanelPinnedGrouping ?? "pin-order";
    // 0.321.3: Folder tabs — a strip of per-folder tabs (+ All) filtering the
    // pins; the active tab is shared per device with the sidebar panel.
    if (grouping === "tabs") {
      const folders = [...new Set(pins.map((p) => p.folder))];
      let active = "";
      try { const t = this.app.loadLocalStorage("stashpad-pinned-tab"); active = typeof t === "string" && folders.includes(t) ? t : ""; } catch { /* ignore */ }
      const tabs = list.createDiv({ cls: "stashpad-pinned-tabs" });
      const mkTab = (folder: string, label: string) => {
        const t = tabs.createDiv({ cls: "stashpad-pinned-tab" + (folder === active ? " is-active" : ""), text: label });
        if (folder) t.setAttr("title", folder);
        t.createSpan({ cls: "stashpad-pinned-tab-count", text: String(pins.filter((p) => !folder || p.folder === folder).length) });
        t.onclick = () => { try { this.app.saveLocalStorage("stashpad-pinned-tab", folder); } catch { /* ignore */ } this.render(); };
      };
      mkTab("", "All");
      for (const f of folders) mkTab(f, f.split("/").pop() || f);
      const shown = active ? pins.filter((p) => p.folder === active) : pins;
      if (shown.length === 0) { list.createDiv({ cls: "stashpad-pinned-empty", text: "No pins in this folder." }); return; }
      shown.forEach((pin) => this.renderPinnedRow(list, pin, pins.indexOf(pin)));
      return;
    }
    if (grouping !== "folder") {
      pins.forEach((pin, idx) => this.renderPinnedRow(list, pin, idx));
      return;
    }

    // 0.71.26: group pins by folder so the user can scan by Stashpad
    // instead of a single flat list. Groups are ordered by first
    // appearance in `pinnedNotes` (so manual reorders within a folder
    // still survive), and within a group pins keep their stable
    // pinnedAt order from listPinnedNotes().
    // 0.302.0: the MRU Stashpad's folder is NO LONGER floated to the
    // top. Floating keyed the group order off last-accessed, so simply
    // clicking a pinned note (which makes its folder the MRU and fires
    // active-leaf-change → re-render) yanked that group to the top and
    // reordered the whole list on every click. The group order is now
    // stable by first appearance; the MRU folder is still highlighted
    // via `is-active-folder` below, but its position never changes.
    const groups = new Map<string, { pin: PinnedNoteRef; idx: number }[]>();
    pins.forEach((pin, idx) => {
      let bucket = groups.get(pin.folder);
      if (!bucket) { bucket = []; groups.set(pin.folder, bucket); }
      bucket.push({ pin, idx });
    });
    const mruFolder = (this.plugin.lastActiveStashpadLeaf?.view as any)?.noteFolder as string | undefined;
    const order = Array.from(groups.keys());

    for (const folder of order) {
      const folderName = folder.split("/").pop() || folder;
      const header = list.createDiv({ cls: "stashpad-pinned-group-header" });
      if (folder === mruFolder) header.addClass("is-active-folder");
      header.createSpan({ cls: "stashpad-pinned-group-name", text: folderName });
      const bucket = groups.get(folder) ?? [];
      for (const { pin, idx } of bucket) this.renderPinnedRow(list, pin, idx);
    }
  }

  /** 0.306.0 (encrypted-pins P1, read side): render LOCKED pinned bundles as
   *  read-only rows under a "Locked" header. Reads only the plaintext sidecar
   *  (via plugin.listLockedPins) — never decrypts. Clicking a row opens the
   *  unlock flow for that bundle. Bundle-level + title from the bundle root
   *  (child titles are never surfaced), matching the write-side leak gate. */
  private async appendLockedPins(list: HTMLElement): Promise<void> {
    let locked: Awaited<ReturnType<StashpadPlugin["listLockedPins"]>>;
    try { locked = await this.plugin.listLockedPins(); } catch { return; }
    if (!locked.length || !list.isConnected) return;
    // If locked pins are the ONLY pins, drop the "no pins yet" empty message.
    list.querySelector(".stashpad-pinned-empty")?.remove();
    const header = list.createDiv({ cls: "stashpad-pinned-group-header" });
    header.createSpan({ cls: "stashpad-pinned-group-name", text: "Locked" });
    for (const lp of locked) {
      const row = list.createDiv({ cls: "stashpad-pinned-row stashpad-pinned-locked" });
      setIcon(row.createSpan({ cls: "stashpad-pinned-icon" }), "lock");
      row.createSpan({ cls: "stashpad-pinned-label", text: lp.title });
      row.createSpan({ cls: "stashpad-pinned-locked-badge", text: lp.folder.split("/").pop() || lp.folder });
      row.setAttr("aria-label", `Locked pinned note in ${lp.folder} — click to unlock`);
      row.setAttr("title", "Locked — click to unlock");
      row.onclick = () => { void this.plugin.unlockBundleAt(lp.blobPath); };
    }
  }

  private renderPinnedRow(parent: HTMLElement, pin: PinnedNoteRef, idx: number): void {
    const file = this.findFileFor(pin);
    if (!file) return; // pin's target was deleted; silently skip
    const fm = (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as any;
    const title = this.titleFromFile(file);
    const color = typeof fm.color === "string" ? fm.color : null;
    const completed = fm.completed === true;
    const childCount = this.childrenOf(pin.folder, pin.id, false).length;
    const hasChildren = childCount > 0;
    const isExpanded = this.expanded.has(`${pin.folder}|${pin.id}`);

    const row = parent.createDiv({ cls: "stashpad-pinned-row" });
    if (color) row.addClass("has-color");
    if (completed) row.addClass("is-completed");
    // 0.68.1: HTML5 drag-reorder. Set draggable on the row + bind
    // dragstart / dragover / drop so the user can rearrange pins.
    row.draggable = true;
    row.dataset.pinIdx = String(idx);
    row.addEventListener("dragstart", (e) => {
      e.dataTransfer?.setData("text/plain", String(idx));
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      row.addClass("is-dragging");
    });
    row.addEventListener("dragend", () => row.removeClass("is-dragging"));
    row.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      // Visual indicator: top or bottom half decides before/after.
      const rect = row.getBoundingClientRect();
      const before = (e.clientY - rect.top) < rect.height / 2;
      row.toggleClass("drop-before", before);
      row.toggleClass("drop-after", !before);
    });
    row.addEventListener("dragleave", () => {
      row.removeClass("drop-before");
      row.removeClass("drop-after");
    });
    row.addEventListener("drop", (e) => {
      e.preventDefault();
      row.removeClass("drop-before");
      row.removeClass("drop-after");
      const fromIdx = parseInt(e.dataTransfer?.getData("text/plain") ?? "", 10);
      if (!Number.isFinite(fromIdx) || fromIdx === idx) return;
      const rect = row.getBoundingClientRect();
      const before = (e.clientY - rect.top) < rect.height / 2;
      void this.reorderPin(fromIdx, before ? idx : idx + 1);
    });

    // 0.74.3: child-count badge replaces the caret. Collapsed = muted
    // badge with the count; expanded = accent-tinted badge (children
    // are listed below). Childless rows keep an empty slot so titles
    // stay aligned. Click toggles expansion.
    const toggle = row.createSpan({ cls: "stashpad-pinned-toggle" });
    if (hasChildren) {
      renderCountBadge(toggle, childCount, isExpanded);
      toggle.onclick = (e) => {
        e.stopPropagation();
        const k = `${pin.folder}|${pin.id}`;
        if (this.expanded.has(k)) this.expanded.delete(k);
        else this.expanded.add(k);
        this.render();
      };
    }
    const icon = row.createSpan({ cls: "stashpad-pinned-icon" });
    // 0.68.1: parent notes get a different icon (folder-tree) than
    // childless ones (file-text) so the user can scan the list and
    // tell at a glance which entries have substructure.
    setIcon(icon, hasChildren ? "folder-tree" : "file-text");
    if (color) icon.style.color = color;
    // 0.461.0: pin nickname (pinAlias) — shown instead of the title, real title
    // as tooltip. Mirrors the folder panel so both pinned surfaces agree.
    const alias = typeof fm.pinAlias === "string" && fm.pinAlias.trim() && !this.plugin.isFileObscured(file) ? fm.pinAlias.trim() : null;
    const label = row.createSpan({ cls: "stashpad-pinned-label", text: alias ?? title });
    if (alias) { label.addClass("has-alias"); label.title = title; }
    label.onclick = () => this.openPinFromPanel(pin);
    // Folder badge — small subtitle so the user knows which Stashpad
    // a pinned note lives in.
    const folderName = pin.folder.split("/").pop() || pin.folder;
    row.createSpan({ cls: "stashpad-pinned-folder", text: folderName });
    row.oncontextmenu = (e) => {
      e.preventDefault();
      const menu = new Menu();
      menu.addItem((it: any) => it.setTitle(alias ? "Rename nickname…" : "Set nickname…").setIcon("text-cursor-input").onClick(() => {
        new PinAliasModal(this.app, title, alias ?? "", (v) => void this.plugin.setPinAlias(pin, v)).open();
      }));
      if (alias) {
        menu.addItem((it: any) => it.setTitle("Clear nickname").setIcon("eraser").onClick(() => {
          void this.plugin.setPinAlias(pin, "");
        }));
      }
      menu.addItem((it: any) => it.setTitle("Unpin from sidebar").setIcon("pin-off").onClick(() => {
        void this.plugin.unpinNote(pin);
      }));
      menu.showAtMouseEvent(e);
    };

    if (hasChildren && isExpanded) {
      const childrenBox = parent.createDiv({ cls: "stashpad-pinned-children" });
      this.renderPinnedSubtree(childrenBox, pin.folder, pin.id, 1);
    }
  }

  /** Move a pin to a new position by rewriting its `pinnedAt` to fall between
   *  the items it lands between (0.86.3 — order is the synced pinnedAt key). */
  private async reorderPin(fromIdx: number, toIdx: number): Promise<void> {
    const list = this.plugin.listPinnedNotes();
    if (fromIdx < 0 || fromIdx >= list.length) return;
    const moved = list[fromIdx];
    const without = list.filter((_, i) => i !== fromIdx);
    const insertAt = Math.max(0, Math.min(toIdx > fromIdx ? toIdx - 1 : toIdx, without.length));
    const prev = without[insertAt - 1];
    const next = without[insertAt];
    let at: number;
    if (!prev && !next) at = Date.now();
    else if (!prev) at = next.pinnedAt - 1000;
    else if (!next) at = prev.pinnedAt + 1000;
    else at = (prev.pinnedAt + next.pinnedAt) / 2;
    try {
      await this.app.fileManager.processFrontMatter(moved.file, (fm: any) => { fm.pinnedAt = at; });
    } catch (e) { console.warn("[Stashpad] pin reorder failed", e); }
    this.render();
  }

  /** Recursively render a pin's subtree as an indented outline. */
  private renderPinnedSubtree(parent: HTMLElement, folder: string, parentId: StashpadId, depth: number): void {
    const children = this.childrenOf(folder, parentId);
    for (const child of children) {
      const fm = (this.app.metadataCache.getFileCache(child)?.frontmatter ?? {}) as any;
      const childId = readId(fm.id);   // 0.527.0: a bare all-digit id is an id
      if (!childId) continue;
      const color = typeof fm.color === "string" ? fm.color : null;
      const completed = fm.completed === true;
      const grandkidCount = this.childrenOf(folder, childId, false).length;
      const hasGrandkids = grandkidCount > 0;
      const isExpanded = this.expanded.has(`${folder}|${childId}`);
      const row = parent.createDiv({ cls: "stashpad-pinned-subrow" });
      if (completed) row.addClass("is-completed");
      row.style.paddingLeft = `${depth * 16}px`;
      const toggle = row.createSpan({ cls: "stashpad-pinned-toggle" });
      if (hasGrandkids) {
        renderCountBadge(toggle, grandkidCount, isExpanded);
        toggle.onclick = (e) => {
          e.stopPropagation();
          const k = `${folder}|${childId}`;
          if (this.expanded.has(k)) this.expanded.delete(k);
          else this.expanded.add(k);
          this.render();
        };
      }
      const icon = row.createSpan({ cls: "stashpad-pinned-icon" });
      setIcon(icon, "file-text");
      if (color) icon.style.color = color;
      const label = row.createSpan({ cls: "stashpad-pinned-label", text: this.titleFromFile(child) });
      label.onclick = () => this.openPinFromPanel({ folder, id: childId });
      if (hasGrandkids && isExpanded) {
        this.renderPinnedSubtree(parent, folder, childId, depth + 1);
      }
    }
  }

  // ---------- Helpers ----------

  /** Find the file backing a {folder, id} reference. During a Pinned render
   *  it scans only the pin's folder bucket from filesByDir (0.518.6);
   *  outside one it walks every markdown file in the vault once per call. */
  private findFileFor(pin: PinnedNoteRef): TFile | null {
    // 0.518.6 (perf P37): during a Pinned render, scan only the pin's folder
    // bucket (looked up by the raw pin.folder the dir test compares against,
    // in getMarkdownFiles order, so the same first match wins); otherwise the
    // live whole-vault walk as before.
    const src = this.filesByDir ? (this.filesByDir.get(pin.folder) ?? []) : this.app.vault.getMarkdownFiles();
    for (const f of src) {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (dir !== pin.folder) continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as any;
      if (sameId(fm?.id, pin.id)) return f;   // 0.527.0: lockstep with plugin.fileForPin
    }
    return null;
  }

  /** Children of a given id within a folder — files whose
   *  frontmatter.parent matches. 0.518.6 (perf P37): callers that only read
   *  `.length` (the child-count badges) pass `sort = false` to skip the
   *  created-date sort; the set of files is identical either way. */
  private childrenOf(folder: string, parentId: StashpadId, sort = true): TFile[] {
    const out: TFile[] = [];
    // 0.518.6 (perf P37): during a Pinned render, walk only this folder's
    // bucket (looked up by the RAW `folder`, exactly what the dir test below
    // compares against); otherwise the live whole-vault walk as before. The
    // dir test stays for that fallback. Matches always go into a fresh `out`,
    // so the sort below never reorders a bucket.
    const src = this.filesByDir ? (this.filesByDir.get(folder) ?? []) : this.app.vault.getMarkdownFiles();
    for (const f of src) {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (dir !== folder) continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as any;
      if (!fm || !readId(fm.id)) continue;
      const p = fm.parent;
      // 0.527.0: sameId — `parent: 42` (number) and "42" are the same parent.
      if (sameId(p, parentId) || (parentId === ROOT_ID && (p == null || p === ROOT_ID))) {
        // Skip the home note itself when listing children of root.
        if (fm.id === ROOT_ID) continue;
        out.push(f);
      }
    }
    if (!sort) return out;
    // Sort by created (created frontmatter ascending), fallback to filename.
    out.sort((a, b) => {
      const fmA = this.app.metadataCache.getFileCache(a)?.frontmatter as any;
      const fmB = this.app.metadataCache.getFileCache(b)?.frontmatter as any;
      const ca = String(fmA?.created ?? "");
      const cb = String(fmB?.created ?? "");
      return ca.localeCompare(cb);
    });
    return out;
  }

  /** Display title from a TFile — strip the trailing "-id" suffix and
   *  un-hyphenate. */
  refreshObscured(): void { this.render(); }
  private titleFromFile(file: TFile): string {
    if (this.plugin.isFileObscured(file)) return "Hidden note"; // 0.653.58 (review (r) r1 M5)
    const id = this.app.metadataCache.getFileCache(file)?.frontmatter?.id;
    return titleFromTaskFile(file, typeof id === "string" ? id : null);
  }

  // ---------- Actions ----------

  /** Search button → open the search modal on the MRU Stashpad view
   *  (set by the plugin's active-leaf-change listener). Falls back to
   *  any open Stashpad leaf, then to activating the default view. */
  private async openSearchFromPanel(): Promise<void> {
    const target = await this.resolveTargetStashpad();
    // 0.650.1: through the command guards, so a secure or refused folder gets
    // its own search route (or a refusal) rather than the plain search.
    if (target) this.plugin.callOnView(target, "openSearchModal");
  }

  /** 0.71.25: Log button → open the plugin-wide log.
   *  0.315.0: opens the dedicated log tab (StashpadLogView) via the existing
   *  command, so the wiring lives in one place and matches the notifications
   *  button below. Folder-independent (log captures actions across every
   *  Stashpad). */
  private openLogFromPanel(): void {
    (this.app as any).commands?.executeCommandById?.("stashpad:stashpad-open-log");
  }

  /** 0.71.25: Notifications button → open the in-memory notification
   *  history modal. Delegates to the existing command so the wiring
   *  (author resolver, log-open callback) stays in one place. */
  private openNotificationsFromPanel(): void {
    (this.app as any).commands?.executeCommandById?.("stashpad:stashpad-open-notification-history");
  }

  /** Home button → navigate the MRU Stashpad to its root. */
  private async openHomeFromPanel(): Promise<void> {
    const target = await this.resolveTargetStashpad();
    if (target && typeof (target).navigateTo === "function") {
      (target).navigateTo(ROOT_ID);
    }
  }

  /** Click on a pin → REUSE an existing tab on the pin's folder if there is
   *  one (deferred included), else open a new tab; then navigate to the note.
   *  0.99.2: unified with the folder-panel pins + file reveals via
   *  revealNoteByRef (reverses 0.68.1's always-new-tab, per user request). */
  private async openPinFromPanel(pin: PinnedNoteRef): Promise<void> {
    await this.plugin.revealNoteByRef(pin.folder, pin.id);
  }

  /** Resolve a Stashpad view to target for sidebar actions:
   *    1. The plugin's MRU pointer (set on active-leaf-change).
   *    2. The currently-active leaf if it IS a Stashpad.
   *    3. Any open Stashpad leaf — reveal it.
   *    4. Activate the default Stashpad. */
  private async resolveTargetStashpad(): Promise<any | null> {
    const mru = this.plugin.lastActiveStashpadLeaf;
    if (mru && mru.view.getViewType() === STASHPAD_VIEW_TYPE) {
      this.app.workspace.revealLeaf(mru);
      return mru.view;
    }
    const active = this.findActiveStashpad();
    if (active) return active;
    const leaves = this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE);
    if (leaves.length > 0) {
      this.app.workspace.revealLeaf(leaves[0]);
      return leaves[0].view;
    }
    await this.plugin.activateView({ reveal: true });
    return this.findActiveStashpad();
  }

  private findActiveStashpad(): any | null {
    const leaf = this.app.workspace.activeLeaf;
    if (leaf && leaf.view.getViewType() === STASHPAD_VIEW_TYPE) return leaf.view;
    return null;
  }

  // ---------- Shared panel (0.70.0) ----------

  /** Active author-filter id. "all" = no filter; "mine" = author is me;
   *  "others" = author is not me; or a specific authorId string. */
  private sharedAuthorFilter: string = "all";
  /** Toggle: only show notes that have at least one contributor.
   *  Off by default; combined with the author filter via AND. */
  private sharedContribOnly: boolean = false;

  private renderSharedPanel(parent: HTMLElement): void {
    const list = parent.createDiv({ cls: "stashpad-panel-shared" });
    const myId = (this.plugin.settings.authorId ?? "").trim();
    if (!myId) {
      list.createDiv({ cls: "stashpad-shared-empty" })
        .setText("Set an author name in Stashpad settings to populate Shared.");
      return;
    }
    const shared = this.collectSharedNotes(myId);
    // Distinct author ids present in the result set — fed to the
    // author-filter dropdown so users can narrow to a specific person.
    const authorSet = new Map<string, string>(); // id → display name
    for (const s of shared) {
      const aid = s.authorId;
      if (aid && !authorSet.has(aid)) authorSet.set(aid, s.authorDisplay || aid);
    }

    // Filter chips row.
    const filtersRow = list.createDiv({ cls: "stashpad-shared-filters" });
    const mkChip = (label: string, active: boolean, onClick: () => void) => {
      const c = filtersRow.createEl("button", { cls: "stashpad-shared-chip", text: label });
      if (active) c.addClass("is-active");
      c.onclick = onClick;
      return c;
    };
    mkChip("All", this.sharedAuthorFilter === "all", () => {
      this.sharedAuthorFilter = "all";
      this.render();
    });
    mkChip("Mine", this.sharedAuthorFilter === "mine", () => {
      this.sharedAuthorFilter = "mine";
      this.render();
    });
    mkChip("Others", this.sharedAuthorFilter === "others", () => {
      this.sharedAuthorFilter = "others";
      this.render();
    });
    // Author-specific filter: a small dropdown when 2+ distinct authors
    // appear in the result set. Otherwise the All/Mine/Others chips
    // are sufficient.
    if (authorSet.size > 1) {
      const sel = filtersRow.createEl("select", { cls: "stashpad-shared-author-select" });
      const optAll = sel.createEl("option", { text: "Any author" });
      optAll.value = "__any__";
      for (const [id, name] of authorSet) {
        const o = sel.createEl("option", { text: name });
        o.value = id;
      }
      const current = ["all", "mine", "others"].includes(this.sharedAuthorFilter)
        ? "__any__"
        : this.sharedAuthorFilter;
      sel.value = current;
      sel.onchange = () => {
        const v = sel.value;
        if (v === "__any__") this.sharedAuthorFilter = "all";
        else this.sharedAuthorFilter = v;
        this.render();
      };
    }
    // Toggle: "Has contributors" — when on, only notes with >=1 contrib
    // appear. Off = no filter on contributor count.
    const contribBtn = filtersRow.createEl("button", {
      cls: "stashpad-shared-chip",
      text: "Has contributors",
    });
    if (this.sharedContribOnly) contribBtn.addClass("is-active");
    contribBtn.onclick = () => {
      this.sharedContribOnly = !this.sharedContribOnly;
      this.render();
    };

    // Apply filters.
    const filtered = shared.filter((s) => {
      if (this.sharedContribOnly && s.contributorCount === 0) return false;
      switch (this.sharedAuthorFilter) {
        case "all": return true;
        case "mine": return s.authorId === myId;
        case "others": return s.authorId !== myId;
        default: return s.authorId === this.sharedAuthorFilter;
      }
    });

    if (filtered.length === 0) {
      list.createDiv({ cls: "stashpad-shared-empty" })
        .setText("No shared notes match the current filters.");
      return;
    }

    // Render rows. Reuse the pinned-row visual styling — color icon +
    // title + folder badge. Click navigates to that note in the MRU
    // Stashpad tab (or activates one).
    for (const s of filtered) {
      const row = list.createDiv({ cls: "stashpad-pinned-row stashpad-shared-row" });
      const icon = row.createSpan({ cls: "stashpad-pinned-icon" });
      setIcon(icon, "users");
      if (s.color) icon.style.color = s.color;
      const label = row.createSpan({ cls: "stashpad-pinned-label", text: s.title });
      label.onclick = () => this.openSharedFromPanel(s.folder, s.id);
      const folderName = s.folder.split("/").pop() || s.folder;
      row.createSpan({ cls: "stashpad-pinned-folder", text: folderName });
      // Author byline beneath the title (shown when not "Mine" view).
      if (s.authorDisplay) {
        const meta = row.createSpan({ cls: "stashpad-shared-meta" });
        meta.setText(
          s.authorId === myId
            ? `you · ${s.contributorCount} contributor${s.contributorCount === 1 ? "" : "s"}`
            : `by ${s.authorDisplay}${s.contributorCount > 0 ? ` · ${s.contributorCount} contributor${s.contributorCount === 1 ? "" : "s"}` : ""}`,
        );
      }
    }
  }

  /** Walk every searchable Stashpad folder and collect notes that
   *  match the "shared" criteria:
   *    - The note has at least one contributor in frontmatter, OR
   *    - The user authored the home (root) note of the folder AND the
   *      note in question is NOT authored by the user.
   *  The two conditions are OR'd so the panel surfaces both
   *  "things I started that others worked on" and "things others
   *  added to a folder I own." */
  private collectSharedNotes(myId: string): Array<{
    file: TFile;
    folder: string;
    id: string;
    title: string;
    color: string | null;
    authorId: string | null;
    authorDisplay: string;
    contributorCount: number;
  }> {
    const folders = this.plugin.discoverStashpadFolders();
    const folderSet = new Set(folders);
    // First pass: find the home-note author per folder (the root note
    // is the one whose `id` frontmatter is ROOT_ID).
    const homeAuthorByFolder = new Map<string, string | null>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (!folderSet.has(dir)) continue;
      const fm = (this.app.metadataCache.getFileCache(f)?.frontmatter ?? {}) as any;
      if (fm.id !== ROOT_ID) continue;
      homeAuthorByFolder.set(dir, this.extractAuthorId(fm.author));
    }

    const out: Array<{
      file: TFile;
      folder: string;
      id: string;
      title: string;
      color: string | null;
      authorId: string | null;
      authorDisplay: string;
      contributorCount: number;
    }> = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (!folderSet.has(dir)) continue;
      // Skip _authors subfolder bookkeeping files.
      if (dir.endsWith("/_authors") || f.path.includes("/_authors/")) continue;
      const fm = (this.app.metadataCache.getFileCache(f)?.frontmatter ?? {}) as any;
      if (typeof fm.id !== "string") continue;
      // Skip the home note itself — it surfaces elsewhere via Home row.
      if (fm.id === ROOT_ID) continue;
      const authorId = this.extractAuthorId(fm.author);
      const contributors: string[] = Array.isArray(fm.contributors)
        ? fm.contributors.filter((c: any) => typeof c === "string")
        : [];
      const homeAuthor = homeAuthorByFolder.get(dir) ?? null;
      const hasContributors = contributors.length > 0;
      const ownsFolder = homeAuthor === myId;
      const someoneElseWroteIt = authorId !== null && authorId !== myId;
      const isShared = hasContributors || (ownsFolder && someoneElseWroteIt);
      if (!isShared) continue;
      const title = this.titleFromFile(f);
      const color = typeof fm.color === "string" ? fm.color : null;
      out.push({
        file: f,
        folder: dir,
        id: fm.id,
        title,
        color,
        authorId,
        authorDisplay: this.extractAuthorDisplay(fm.author) || (authorId ?? ""),
        contributorCount: contributors.length,
      });
    }
    // Newest first by frontmatter `modified` (fall back to `created`).
    out.sort((a, b) => {
      const fmA = (this.app.metadataCache.getFileCache(a.file)?.frontmatter ?? {}) as any;
      const fmB = (this.app.metadataCache.getFileCache(b.file)?.frontmatter ?? {}) as any;
      const tA = String(fmA.modified ?? fmA.created ?? "");
      const tB = String(fmB.modified ?? fmB.created ?? "");
      return tB.localeCompare(tA);
    });
    return out;
  }

  /** Extract the author ID from a frontmatter author value (wikilink or
   *  plain string). Mirrors the regex used in view.ts:3366. */
  private extractAuthorId(raw: unknown): string | null {
    if (typeof raw !== "string") return null;
    const m = raw.match(/-([a-z0-9]{4,12})(?:\.md)?(?:\||\]\])/i);
    return m ? m[1] : null;
  }

  /** Extract the display name portion of a `[[_authors/<name>-<id>]]`
   *  or `[[_authors/<name>-<id>|alias]]` reference. */
  private extractAuthorDisplay(raw: unknown): string {
    if (typeof raw !== "string") return "";
    // If aliased ([[...|alias]]), use the alias.
    const aliased = raw.match(/\|([^\]]+)\]\]/);
    if (aliased) return aliased[1].trim();
    // Otherwise, strip wikilink syntax + path + trailing id.
    const m = raw.match(/_authors\/([^\]|]+)-[a-z0-9]{4,12}/i);
    if (m) return m[1].replace(/[-_]/g, " ").trim();
    return "";
  }

  /** Navigate to a shared note: open the folder (in a new tab if it's
   *  not the active one) and navigate to the note. */
  private async openSharedFromPanel(folder: string, id: StashpadId): Promise<void> {
    await this.plugin.revealNoteByRef(folder, id); // reuse-or-open, unified
  }

  // ---------- Tasks panel (0.71.30) ----------

  /** 0.76.2: scan every Stashpad folder for tasks and bucket them by
   *  due-window status: Overdue / Due today / Upcoming / No date /
   *  Completed. Within each section, sort by due-date ascending
   *  (undated by title). Each row carries a folder chip since tasks
   *  span folders now (v1 grouped by folder; v2 groups by status). */
  /** 0.306.0 (encrypted-pins P1, read side): render LOCKED tasks as read-only
   *  rows under a "Locked" header. Reads only the plaintext sidecar (never
   *  decrypts); click opens the unlock flow. Bundle-level; shows the earliest
   *  incomplete due + an open-count. */
  private async appendLockedTasks(list: HTMLElement): Promise<void> {
    let locked: Awaited<ReturnType<StashpadPlugin["listLockedTasks"]>>;
    try { locked = await this.plugin.listLockedTasks(); } catch { return; }
    if (!locked.length || !list.isConnected) return;
    list.querySelector(".stashpad-tasks-empty")?.remove();
    const header = list.createDiv({ cls: "stashpad-review-section is-locked" });
    setIcon(header.createSpan({ cls: "stashpad-review-section-icon" }), "lock");
    header.createSpan({ cls: "stashpad-review-section-name", text: "Locked" });
    header.createSpan({ cls: "stashpad-review-section-count", text: String(locked.length) });
    for (const lt of locked) {
      const row = list.createDiv({ cls: "stashpad-task-row stashpad-task-locked" });
      setIcon(row.createSpan({ cls: "stashpad-task-lockicon" }), "lock");
      const main = row.createDiv({ cls: "stashpad-task-main" });
      main.createDiv({ cls: "stashpad-task-title", text: lt.title });
      const meta = main.createDiv({ cls: "stashpad-task-meta" });
      const bits: string[] = [lt.folder.split("/").pop() || lt.folder];
      if (lt.due != null) bits.push(`due ${formatDateOnly(lt.due, this.plugin.settings)}`);
      if (lt.openTasks > 1) bits.push(`${lt.openTasks} open`);
      meta.setText(bits.join(" · "));
      row.setAttr("aria-label", `Locked task in ${lt.folder} — click to unlock`);
      row.setAttr("title", "Locked — click to unlock");
      row.onclick = () => { void this.plugin.unlockBundleAt(lt.blobPath); };
    }
  }

  private renderTasksPanel(parent: HTMLElement): void {
    const list = parent.createDiv({ cls: "stashpad-panel-tasks" });
    // 0.306.0 (encrypted-pins P1): append any LOCKED tasks read-only below the
    // live tasks, so a due task isn't lost behind the lock. Async + fire-and-
    // forget (reads plaintext sidecars); clears the empty state if locked tasks
    // are the only ones.
    void this.appendLockedTasks(list);
    // 0.126.0: open the roomier Daily-review modal (the panel is cramped).
    const reviewBar = list.createDiv({ cls: "stashpad-task-review-bar" });
    const reviewBtn = reviewBar.createEl("button", { cls: "stashpad-task-review-open" });
    setIcon(reviewBtn.createSpan({ cls: "stashpad-btn-icon" }), "maximize-2");
    reviewBtn.createSpan({ text: "Daily review" });
    reviewBtn.onclick = () => new TaskReviewModal(this.app, this.plugin).open();
    const allTasks = this.collectTasks();
    if (allTasks.length === 0) {
      list.createDiv({ cls: "stashpad-tasks-empty" })
        .setText("No tasks yet — press G on a note to mark it a task, or D to give it a due date.");
      return;
    }

    // 0.78.2: assignment filter (AND-combined with the status filter
    // below). "me" = the local author id.
    const meId = (this.plugin.settings.authorId ?? "").trim();
    const isMine = (t: TaskItem) => !!meId && t.assignedTo.some((a) => a.id === meId);
    const assignMatches = (t: TaskItem): boolean => {
      const f = this.taskAssignFilter;
      if (f.startsWith("person:")) {
        const pid = f.slice("person:".length);
        return t.assignedTo.some((a) => a.id === pid);
      }
      switch (f) {
        case "mine": return isMine(t);
        case "others": return t.assignedTo.length > 0 && !isMine(t);
        case "byme": return !!meId && t.assignedBy?.id === meId;
        case "unassigned": return t.assignedTo.length === 0;
        default: return true;
      }
    };
    // Distinct people across all tasks (assignees + assigners), for the
    // per-person filter options. Sorted by name; "me" excluded from the
    // per-person list since "Assigned to me" already covers it.
    const people = new Map<string, string>();
    for (const t of allTasks) {
      for (const a of t.assignedTo) if (a.id !== meId) people.set(a.id, a.name);
      if (t.assignedBy && t.assignedBy.id !== meId) people.set(t.assignedBy.id, t.assignedBy.name);
    }
    const personOpts = [...people.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name));

    // Dropdown chip for the assignment filter.
    const assignBar = list.createDiv({ cls: "stashpad-task-assign-bar" });
    assignBar.createSpan({ cls: "stashpad-task-assign-label", text: "Assignment" });
    const sel = assignBar.createEl("select", { cls: "stashpad-task-assign-select" });
    const labelFor = (val: string): string => {
      const fixed: Record<string, string> = {
        all: "Everyone", mine: "Assigned to me", others: "Assigned to others",
        byme: "Assigned by me", unassigned: "Unassigned",
      };
      if (val.startsWith("person:")) return people.get(val.slice(7)) ?? "Person";
      return fixed[val] ?? val;
    };
    const addOpt = (val: string): void => {
      const o = sel.createEl("option", { text: labelFor(val), value: val });
      if (this.taskAssignFilter === val) o.selected = true;
    };
    for (const v of ["all", "mine", "others", "byme", "unassigned"]) addOpt(v);
    if (personOpts.length > 0) {
      const grp = sel.createEl("optgroup");
      grp.setAttr("label", "By person");
      for (const p of personOpts) {
        const o = grp.createEl("option", { text: p.name, value: `person:${p.id}` });
        if (this.taskAssignFilter === `person:${p.id}`) o.selected = true;
      }
    }
    sel.onchange = () => { this.taskAssignFilter = sel.value; this.render(); };

    // 0.88.1: Folder filter dropdown (AND-combined). Distinct folders across
    // all tasks; "all" shows every folder. Reset to "all" if the previously
    // selected folder no longer has any tasks.
    const folders = [...new Set(allTasks.map((t) => t.folder))].sort((a, b) => a.localeCompare(b));
    if (this.taskFolderFilter !== "all" && !folders.includes(this.taskFolderFilter)) this.taskFolderFilter = "all";
    const folderBar = list.createDiv({ cls: "stashpad-task-assign-bar" });
    folderBar.createSpan({ cls: "stashpad-task-assign-label", text: "Folder" });
    const fsel = folderBar.createEl("select", { cls: "stashpad-task-assign-select" });
    const allOpt = fsel.createEl("option", { text: "All folders", value: "all" });
    if (this.taskFolderFilter === "all") allOpt.selected = true;
    for (const f of folders) {
      const o = fsel.createEl("option", { text: f.split("/").pop() || f, value: f });
      if (this.taskFolderFilter === f) o.selected = true;
    }
    fsel.onchange = () => { this.taskFolderFilter = fsel.value; this.render(); };
    const folderMatches = (t: TaskItem): boolean => this.taskFolderFilter === "all" || t.folder === this.taskFolderFilter;

    const tasks = allTasks.filter((t) => assignMatches(t) && folderMatches(t));
    if (tasks.length === 0) {
      list.createDiv({ cls: "stashpad-tasks-empty" })
        .setText(`No tasks match the current filters.`);
      return;
    }

    // Local day boundaries (so "today" is calendar-day, not 24h).
    const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
    const startTodayMs = startToday.getTime();
    const endTodayMs = startTodayMs + 24 * 60 * 60 * 1000;

    type Section = "overdue" | "today" | "upcoming" | "nodate" | "completed" | "failed";
    const buckets: Record<Section, TaskItem[]> = {
      overdue: [], today: [], upcoming: [], nodate: [], completed: [], failed: [],
    };
    for (const t of tasks) {
      if (isFailedTask(t)) { buckets.failed.push(t); continue; } // 0.308.0
      if (t.completed) { buckets.completed.push(t); continue; }
      if (t.due == null) { buckets.nodate.push(t); continue; }
      if (t.due < startTodayMs) buckets.overdue.push(t);
      else if (t.due < endTodayMs) buckets.today.push(t);
      else buckets.upcoming.push(t);
    }

    const byDue = (a: TaskItem, b: TaskItem): number => {
      if (a.due == null && b.due == null) return a.title.localeCompare(b.title);
      if (a.due == null) return 1;
      if (b.due == null) return -1;
      return a.due - b.due;
    };

    const SECTIONS: Array<{ key: Section; label: string; icon: string }> = [
      { key: "overdue",   label: "Overdue",   icon: "alert-circle" },
      { key: "today",     label: "Due today", icon: "calendar-clock" },
      { key: "upcoming",  label: "Upcoming",  icon: "calendar" },
      { key: "nodate",    label: "No date",   icon: "inbox" },
      { key: "completed", label: "Completed", icon: "check-circle-2" },
      { key: "failed",    label: "Failed",    icon: "circle-x" },
    ];

    // 0.76.4: filter button bar. "All" stacks every non-empty section;
    // a specific filter shows just that bucket. The active filter is
    // remembered per-session. Each button carries its bucket count.
    const filterBar = list.createDiv({ cls: "stashpad-task-filters" });
    const total = tasks.length;
    const mkFilterBtn = (key: typeof this.taskFilter, label: string, count: number) => {
      const btn = filterBar.createEl("button", { cls: "stashpad-task-filter" });
      if (this.taskFilter === key) btn.addClass("is-active");
      btn.createSpan({ cls: "stashpad-task-filter-label", text: label });
      btn.createSpan({ cls: "stashpad-task-filter-count", text: String(count) });
      btn.onclick = () => { this.taskFilter = key; this.render(); };
    };
    mkFilterBtn("all", "All", total);
    mkFilterBtn("overdue", "Overdue", buckets.overdue.length);
    mkFilterBtn("today", "Today", buckets.today.length);
    mkFilterBtn("upcoming", "Upcoming", buckets.upcoming.length);
    mkFilterBtn("nodate", "No date", buckets.nodate.length);
    mkFilterBtn("completed", "Done", buckets.completed.length);

    // Which sections to render: all (stacked) or the single filtered one.
    const showSections = this.taskFilter === "all"
      ? SECTIONS
      : SECTIONS.filter((s) => s.key === this.taskFilter);

    let any = false;
    for (const sec of showSections) {
      const items = buckets[sec.key];
      if (items.length === 0) continue;
      any = true;
      // Completed sorts newest-due first; everything else soonest-first.
      items.sort(sec.key === "completed" ? (a, b) => byDue(b, a) : byDue);
      // In single-filter mode the button already names the bucket, so
      // the in-list section header is redundant — skip it.
      if (this.taskFilter === "all") {
        const header = list.createDiv({ cls: `stashpad-task-section-header is-${sec.key}` });
        setIcon(header.createSpan({ cls: "stashpad-task-section-icon" }), sec.icon);
        header.createSpan({ cls: "stashpad-task-section-name", text: sec.label });
        header.createSpan({ cls: "stashpad-task-section-count", text: String(items.length) });
      }
      for (const t of items) this.renderTaskRow(list, t, sec.key === "today");
    }
    // 0.76.4: a filtered view with no items in that bucket gets a
    // tailored empty line instead of looking broken.
    if (!any && this.taskFilter !== "all") {
      list.createDiv({ cls: "stashpad-tasks-empty" })
        .setText(`Nothing in "${showSections[0]?.label ?? this.taskFilter}".`);
      return;
    }
    // collectTasks returned items but all fell outside the buckets
    // (shouldn't happen) — guard so the panel never looks empty wrongly.
    if (!any) {
      list.createDiv({ cls: "stashpad-tasks-empty" }).setText("No tasks to show.");
    }
  }

  private taskTitle(t: TaskItem): string { return t.file && this.plugin.isFileObscured(t.file) ? "Hidden note" : t.title; }
  private renderTaskRow(parent: HTMLElement, t: TaskItem, isToday: boolean): void {
    const row = parent.createDiv({ cls: "stashpad-pinned-row stashpad-task-row" });
    if (t.color) row.addClass("has-color");
    if (t.completed) row.addClass("is-completed");
    // 0.76.3: clickable checkbox — unfilled (square) when open, filled
    // (square-check-big) when done. Click toggles `completed` directly.
    const icon = row.createSpan({ cls: "stashpad-pinned-icon stashpad-task-checkbox" });
    setIcon(icon, t.completed ? "square-check-big" : "square");
    if (t.color) icon.style.color = t.color;
    icon.title = t.completed ? "Mark not done" : "Mark done";
    icon.onclick = (e) => {
      e.stopPropagation();
      void this.toggleTaskCompleted(t);
    };
    const label = row.createSpan({ cls: "stashpad-pinned-label", text: this.taskTitle(t) });
    label.onclick = () => this.openTaskFromPanel(t.folder, t.id);
    // Folder chip — tasks span folders in the status-grouped view.
    row.createSpan({ cls: "stashpad-task-folder", text: t.folder.split("/").pop() || t.folder });
    if (t.due != null) {
      const due = row.createSpan({ cls: "stashpad-task-due", text: this.formatDueShort(t.due, isToday, t.dueRaw) });
      // Past-due (and not done) gets the warning tint even inside the
      // "Due today" section (time has passed today). 0.546.2: a date-only due
      // lapses at the END of its day (dueDeadlineMs), as in task-render.ts.
      if (dueDeadlineMs(t.due, t.dueRaw) < Date.now() && !t.completed) due.addClass("is-overdue");
    } else if (t.dueRaw) {
      // Unparseable due string — show it raw rather than dropping it.
      row.createSpan({ cls: "stashpad-task-due", text: t.dueRaw });
    }
    // 0.78.2: assignee chips. Show each assignee's first name (or initials
    // when there are several) so you can see who owns the task at a glance.
    if (t.assignedTo.length > 0) {
      const meId = (this.plugin.settings.authorId ?? "").trim();
      const wrap = row.createSpan({ cls: "stashpad-task-assignees" });
      for (const a of t.assignedTo) {
        const chip = wrap.createSpan({ cls: "stashpad-task-assignee" });
        if (meId && a.id === meId) chip.addClass("is-me");
        // 0.78.5: always show initials to save row space; hover reveals
        // the full name.
        chip.setText(this.initials(a.name));
        chip.title = meId && a.id === meId ? `${a.name} (you)` : a.name;
      }
    }
    // 0.125.0: snooze button — reschedule the due date via the existing
    // due-date picker (date-only). Sits at the row end.
    const snoozeBtn = row.createEl("button", { cls: "stashpad-task-snooze" });
    setIcon(snoozeBtn, "alarm-clock");
    snoozeBtn.title = "Snooze — reschedule due date";
    snoozeBtn.onclick = (e) => { e.stopPropagation(); this.snoozeTask(t); };
    row.oncontextmenu = (e) => {
      e.preventDefault();
      const menu = new Menu();
      menu.addItem((it: any) => it.setTitle("Open").setIcon("arrow-right").onClick(() => {
        void this.openTaskFromPanel(t.folder, t.id);
      }));
      menu.addItem((it: any) => it.setTitle("Snooze (reschedule)…").setIcon("alarm-clock").onClick(() => {
        this.snoozeTask(t);
      }));
      menu.showAtMouseEvent(e);
    };
  }

  /** 0.125.0: Snooze a task straight from the panel — opens the shared
   *  due-date picker (date-only, no assignee section) pre-filled with the
   *  current due, and writes the new due directly (mirrors toggleTaskCompleted;
   *  reschedule-only, so assignees are untouched). */
  private snoozeTask(t: TaskItem): void {
    // 0.304.0: unified picker — same full due/schedule modal as the list, so
    // rescheduling from a panel can also touch recurrence/assignees/tags (all
    // pre-filled, so a plain reschedule leaves them intact).
    const folder = t.file.parent?.path ?? "";
    void this.plugin.openFullDuePicker(t.file, folder, {}, () => this.scheduleRender());
  }

  /** 0.76.6: compact due label honouring the user's display format +
   *  timezone. Time-only for today's tasks; date-only otherwise. */
  private formatDueShort(dueMs: number, isToday: boolean, raw?: string | null): string {
    // 0.546.2: a date-only due has no time — "Today", not "12:00 AM".
    return isToday
      ? (isBareDateDue(raw) ? "Today" : formatTimeOnly(dueMs, this.plugin.settings))
      : formatDateOnly(dueMs, this.plugin.settings);
  }

  private async openTaskFromPanel(folder: string, id: StashpadId): Promise<void> {
    await this.plugin.revealNoteByRef(folder, id); // reuse-or-open, unified
  }

  /** 0.76.3: flip a task's `completed` field straight from the panel
   *  checkbox — no need to open the note. Re-renders so the row moves
   *  to/from the Completed section. 0.578.0: through toggleTaskFile, so a
   *  REPEATING task rolls forward / spawns its next occurrence like the list. */
  private async toggleTaskCompleted(t: TaskItem): Promise<void> {
    try {
      // 0.653.10 (review (o) M4): toggle from the state the row SHOWS.
      if (await toggleTaskFile(this.app, t.file, () => this.plugin.mintNoteId(), t.completed, t.due) === "stale") notify("That task changed since the list was drawn. The list is updated.");
    } catch (e) {
      notify(`Couldn't update task: ${(e as Error).message}`);
      return;
    }
    this.scheduleRender();
  }

  /** First-letter initials (up to 2) for a name, for compact assignee
   *  chips when a task has several assignees. */
  private initials(name: string): string {
    const parts = name.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  private collectTasks(): TaskItem[] {
    const tasks = collectTasksShared(this.app, this.plugin);
    this.shownTaskPaths = new Set(tasks.map((t) => t.file.path));
    return tasks;
  }

  /** 0.653.31 (review (o) r9 M2): the notes the last Tasks render listed. */
  private shownTaskPaths = new Set<string>();
  /** 0.653.31 (review (o) r9 M2): could this note's change alter the Tasks
   *  panel? A visible panel re-read the whole vault (and every locked bundle's
   *  sidecar) on every save of ANY note. Only a note in a Stashpad folder
   *  (cold discovery memo → yes) that is a task now, or was one when last
   *  shown, can. */
  private tasksCareAbout(f: TFile): boolean {
    if (this.shownTaskPaths.has(f.path)) return true;
    if (this.plugin.stashpadFolderMemoHas((f.parent?.path ?? "").replace(/\/+$/, "")) === false) return false;
    const fm = (this.app.metadataCache.getFileCache(f)?.frontmatter ?? {}) as Record<string, unknown>;
    return fmHasTag(fm, "task") || fm.task === true || fm.completed !== undefined || fm.due != null;
  }
}

/** Open the Stashpad panels view in the left sidebar — reuses an
 *  existing one if present, otherwise creates a new leaf. 0.68.0. */
export async function openStashpadPanelsView(app: App): Promise<void> {
  const existing = app.workspace.getLeavesOfType(STASHPAD_PANELS_VIEW_TYPE);
  if (existing.length > 0) {
    app.workspace.revealLeaf(existing[0]);
    return;
  }
  const leaf = app.workspace.getLeftLeaf(false);
  if (!leaf) {
    notify("Stashpad: couldn't open the panels view.");
    return;
  }
  await leaf.setViewState({ type: STASHPAD_PANELS_VIEW_TYPE, active: true });
  app.workspace.revealLeaf(leaf);
}

/** 0.310.0: open a STANDALONE single-panel view (Pinned / Shared / …) in the
 *  MAIN editor area — reuses an existing one on the same panel if present, else
 *  a new tab. Backs the launcher entries; the step toward deprecating the
 *  combined sidebar panel by giving each panel its own view. */
export async function openStashpadSinglePanel(
  app: App, panel: PanelId,
  // 0.486.0: optional so existing callers keep working; passed by main.ts so the
  // return-on-close listener is OWNED by the plugin and cleaned on unload.
  register?: (ref: EventRef) => void,
): Promise<void> {
  const existing = app.workspace.getLeavesOfType(STASHPAD_PANELS_VIEW_TYPE)
    .find((l) => (l.view as StashpadPanelsView)?.getState?.()?.singlePanel === panel);
  if (existing) {
    app.workspace.revealLeaf(existing);
    app.workspace.setActiveLeaf(existing, { focus: true });
    return;
  }
  const prev = app.workspace.activeLeaf;
  const leaf = app.workspace.getLeaf("tab");
  await leaf.setViewState({ type: STASHPAD_PANELS_VIEW_TYPE, active: true, state: { singlePanel: panel, activePanel: panel } });
  app.workspace.revealLeaf(leaf);
  returnToOriginOnClose(app.workspace, leaf, prev, register);
}
