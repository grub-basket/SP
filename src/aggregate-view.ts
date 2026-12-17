import { ItemView, Menu, Platform, TFile, type TAbstractFile, WorkspaceLeaf, moment, setIcon, type ViewStateResult } from "obsidian";
import { addCopyTabLinkItem } from "./tab-link-menu";
import { notify } from "./notify";
import { copyText } from "./cross-vault-clipboard";
import type StashpadPlugin from "./main";
import { perf } from "./perf";
import { populateLockedMenu } from "./locked-menu";
import { STASHPAD_AGGREGATE_VIEW_TYPE, archiveSubfolderOf } from "./types";

/** One row of the locked-subtree registry (`settings.lockedSubtrees`). */
type LockedEntry = { folder: string; blob: string; parentId?: string | null; title?: string; count?: number; created?: string; rootId?: string; prevSibling?: string | null };
import { renderTaskTriage, defaultTaskTriageState, type TaskTriageState } from "./task-render";
import { renderMasterIndex, defaultIndexState, invalidateIndexRows, type IndexState } from "./aggregate-index";
import { renderTaskTimeline, defaultTimelineState, type TimelineState } from "./task-timeline";
import { renderDueCalendar, defaultDueCalendarState, type DueCalendarState } from "./due-calendar";
import { renderActivityHeatmap, defaultHeatmapState, type HeatmapState } from "./activity-heatmap";
import { renderAggModeBar, type AggMode } from "./agg-modes";
import { returnToOriginOnClose } from "./leaf-return";
import { settleNewTab } from "./view-helpers";
import { titleFromBasename } from "./slug-service";

// Obsidian types `moment` as a namespace (not callable); cast to a callable.
const momentFn = moment as unknown as (...args: unknown[]) => { fromNow: () => string };

export type AggregateMode = "encrypted" | "archived" | "tasks" | "watch" | "index" | "timeline" | "calendar" | "heatmap";

interface AggregateState { mode: AggregateMode }

/** Per-folder overhaul (Phase A): an on-the-fly "database" tab that lists notes by
 *  state across the WHOLE vault, so you can check everything at a glance. Two
 *  modes (set via view state):
 *
 *   - "encrypted" — every locked subtree (from `settings.lockedSubtrees`), grouped
 *     by the folder it lives in.
 *   - "archived"  — every archive folder (legacy `archiveFolders[]` ∪ the new
 *     per-folder `folderEncPrefs[f].archive`), with its locked-subtree count.
 *
 *  Read-only by design: notes stay in place (no physical aggregate folder, no
 *  cross-key re-encryption). Rows you can't decrypt show as locked, not content —
 *  this view never decrypts. Each row/group can OPEN the owning Stashpad folder.
 *  The "deleted" aggregate is the existing `StashpadTrashView`. */
export class StashpadAggregateView extends ItemView {
  private mode: AggregateMode = "encrypted";
  /** 0.126.2: filter state for the "tasks" mode (persists across re-renders). */
  private taskState: TaskTriageState = defaultTaskTriageState();
  /** 0.130.0: view mode for the "archived" tab (same chip set as Trash). */
  private archiveSubMode: AggMode = "byfolder";
  /** 0.273.0: facet state for the "index" (All notes) tab. */
  private indexState: IndexState = defaultIndexState();
  /** 0.273.1: filter state for the "timeline" tab. */
  private timelineState: TimelineState = defaultTimelineState();
  /** 0.274.0: state for the "calendar" (due calendar) tab. */
  private calendarState: DueCalendarState = defaultDueCalendarState();
  /** 0.274.0: state for the "heatmap" (activity heatmap) tab. */
  private heatmapState: HeatmapState = defaultHeatmapState();

  constructor(leaf: WorkspaceLeaf, private plugin: StashpadPlugin) { super(leaf); }

  getViewType(): string { return STASHPAD_AGGREGATE_VIEW_TYPE; }
  getDisplayText(): string { return this.mode === "archived" ? "All archived" : this.mode === "tasks" ? "All tasks" : this.mode === "watch" ? "Previously encrypted" : this.mode === "index" ? "All notes" : this.mode === "timeline" ? "Task timeline" : this.mode === "calendar" ? "Due calendar" : this.mode === "heatmap" ? "Activity heatmap" : "All encrypted"; }
  getIcon(): string { return this.mode === "archived" ? "archive" : this.mode === "tasks" ? "square-check-big" : this.mode === "watch" ? "history" : this.mode === "index" ? "table" : this.mode === "timeline" ? "calendar-range" : this.mode === "calendar" ? "calendar" : this.mode === "heatmap" ? "activity" : "lock"; }

  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    addCopyTabLinkItem(menu, this.plugin, this.leaf);
  }

  getState(): Record<string, unknown> { return { ...super.getState(), mode: this.mode }; }
  async setState(state: AggregateState, result: unknown): Promise<void> {
    if (state?.mode === "archived" || state?.mode === "encrypted" || state?.mode === "tasks" || state?.mode === "watch" || state?.mode === "index" || state?.mode === "timeline" || state?.mode === "calendar" || state?.mode === "heatmap") this.mode = state.mode;
    await super.setState(state, result as ViewStateResult);
    // 0.274.1: the view is constructed with the default mode ("encrypted"), so
    // Obsidian reads the tab title as "All encrypted" before setState swaps the
    // mode in. Nothing re-reads getDisplayText() on a state change, so the tab
    // + view-header keep the stale title until the leaf next changes. Force a
    // refresh here (mirrors StashpadView.refreshHeaderTitle).
    this.refreshHeaderTitle();
    await this.render();
  }

  /** Force both the tab header and the in-view header title to re-read
   *  getDisplayText(); updateHeader() alone doesn't always repaint the DOM. */
  private refreshHeaderTitle(): void {
    const text = this.getDisplayText();
    try { (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.(); } catch { /* ignore */ }
    const headerEl = (this as unknown as { headerEl?: HTMLElement }).headerEl
      ?? this.containerEl.querySelector(".view-header") as HTMLElement | null;
    const titleEl = headerEl?.querySelector(".view-header-title") as HTMLElement | null;
    if (titleEl && titleEl.textContent !== text) titleEl.setText(text);
  }

  async onOpen(): Promise<void> {
    this.containerEl.addClass("stashpad-aggregate-view");
    // Refresh when locked bundles appear/disappear outside _deleted/, AND when
    // plain notes are archived/un-archived (the Archived tab lists plain .md in
    // any `archive/` subfolder — those changes are renames/creates, not .stashenc
    // events). 0.140.12: previously only .stashenc create/delete fired, so
    // .stashenc RENAMES and all plain-archive changes left the view stale.
    const touchEnc = (p: string) => p.endsWith(".stashenc") && !p.startsWith("_deleted/");
    const touchArchiveMd = (p: string) => p.endsWith(".md") && /(^|\/)archive\//.test(p);
    // 0.273.0: the "All notes" index reflects every plain note, so ANY .md
    // change refreshes it. Gated on the mode so the other tabs keep their
    // narrow triggers, and debounced by scheduleRender either way.
    // 0.274.0: the calendar + heatmap also read every plain note (calendar for
    // created/due/link days; heatmap resolves ids → titles), so any .md
    // create/delete/rename refreshes them too. Debounced by scheduleRender.
    // 0.653.10 (review (o) M4): + the Tasks tab, which showed a task's old
    // state (and its checkbox flipped the CURRENT one) until a manual refresh.
    const mdModes = () => this.mode === "index" || this.mode === "timeline" || this.mode === "calendar" || this.mode === "heatmap" || this.mode === "tasks";
    const touch = (p: string) => touchEnc(p) || touchArchiveMd(p) || (mdModes() && p.endsWith(".md"));
    this.registerEvent(this.app.vault.on("create", (f) => { if (touch(f.path)) this.scheduleRender(); }));
    this.registerEvent(this.app.vault.on("delete", (f) => { if (touch(f.path)) this.scheduleRender(); }));
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => { if (touch(f.path) || touch(oldPath)) this.scheduleRender(); }));
    // Edits change titles/tags/links/due — which the index, timeline, and
    // calendar all show. The heatmap re-reads the (possibly large) log on every
    // render, so it stays on the discrete create/delete/rename triggers + the
    // manual refresh button rather than firing on every keystroke-debounced edit.
    // 0.518.8 (perf): an edit to a note OUTSIDE every Stashpad folder can't
    // change these tabs — collectIndexRows only reads notes whose own folder is a
    // discovered Stashpad folder (exact match, so archive/ and other subfolders are
    // out too), collectTasks those in its plain subfolders as well (0.710.0) — yet typing in an ordinary note next to a
    // visible tab re-swept the whole vault on every save. Skip it, but only on
    // a definite "not listed" from the warm discovery memo: a cold memo
    // (`null`) falls through to the old render rather than walking the vault
    // per event. Known edge: a note edited in place to GAIN Stashpad's claim
    // signature is still unlisted at this point (the memo updates on the
    // metadata "changed" that follows), so its brand-new folder shows on the
    // next refresh or vault change instead.
    const edited = (f: TAbstractFile): void => {
      if ((this.mode === "index" || this.mode === "timeline" || this.mode === "calendar" || this.mode === "tasks") && f.path.endsWith(".md")
          && (this.mode === "index" ? this.plugin.stashpadFolderMemoHas(f.parent?.path ?? "") : this.plugin.stashpadFolderMemoCovers(f.parent?.path ?? "")) !== false) this.scheduleRender();
    };
    this.registerEvent(this.app.vault.on("modify", edited));
    // 0.696.1 (T3148): these tabs read the metadata cache, and the file event
    // comes before it. When reading the note took longer than the wait below,
    // the tab drew the old text and stayed that way until the next change.
    this.registerEvent(this.app.metadataCache.on("changed", edited));
    // 0.274.3 (perf): when this aggregate tab is in the BACKGROUND, a vault
    // mutation only marks it dirty — it does NOT recompute. The index/calendar/
    // heatmap each do a vault-wide sweep (cachedRead of every note; the heatmap
    // also reads the whole log), and running that on every edit/drag while the
    // user is working in the MAIN view was stealing the main thread and making
    // the list feel laggy. Recompute once when the tab is next shown.
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf === this.leaf && this.dirty) { this.dirty = false; void this.render(); }
    }));
    await this.render();
  }

  private renderPending = false;
  /** A vault change arrived while this tab was hidden; recompute on next show. */
  private dirty = false;

  /** Cheap check: a background tab's content has no layout box (an ancestor is
   *  display:none), so offsetParent is null. Avoids a vault-wide recompute for
   *  a view the user isn't even looking at. */
  private isVisible(): boolean {
    return !!this.containerEl.offsetParent;
  }

  private scheduleRender(): void {
    // 0.295.2 (perf): invalidate IMMEDIATELY, not at the debounced render.
    // Otherwise a facet toggle landing inside the 400ms window would repaint
    // from rows collected BEFORE the edit — visibly stale until the pending
    // render fired. Nulling here costs nothing during a burst (no paint happens
    // between events, so it's still one collect at the end) and makes any paint
    // in the window re-collect, exactly as it did before this cache existed.
    invalidateIndexRows(this.indexState);
    if (!this.isVisible()) { this.dirty = true; return; }
    if (this.renderPending) return;
    this.renderPending = true;
    // 0.274.3: 150 → 400ms so a burst (a drag that reparents several notes, or
    // a fast run of edits) coalesces into one sweep instead of several.
    window.setTimeout(() => { this.renderPending = false; void this.render(); }, 400);
  }

  private cleanFolder(p: string): string { return (p || "").replace(/\/+$/, ""); }

  /** 0.136.0: every folder's `archive/` subfolder that exists on disk, plus any
   *  LEGACY dedicated archive folders still present (pre-migration vaults). */
  private archiveFolders(): string[] {
    const set = new Set<string>();
    for (const f of this.plugin.discoverStashpadFolders()) {
      const sub = archiveSubfolderOf(f);
      if (this.plugin.app.vault.getAbstractFileByPath(sub)) set.add(sub);
    }
    for (const f of (this.plugin.settings.archiveFolders ?? [])) set.add(this.cleanFolder(f));
    const prefs = this.plugin.settings.folderEncPrefs ?? {};
    for (const [folder, p] of Object.entries(prefs)) if (p?.archive) set.add(this.cleanFolder(folder));
    return [...set].sort((a, b) => a.localeCompare(b));
  }

  async render(): Promise<void> {
    // 0.279.29 diag (perf flag): count how often each aggregate view recomputes.
    // A high count during an edit session = it's doing its vault-wide sweep on
    // every save and stealing the main thread — the suspected list-lag cause.
    perf.record(`aggregate.render.${this.mode}`, 0);
    this.dirty = false; // a full recompute satisfies any deferred-while-hidden change
    // 0.295.2 (perf): render() is the ONE funnel every data-change path goes
    // through — initial open, the debounced vault/metadata events (via
    // scheduleRender), the deferred-while-hidden `dirty` catch-up, the manual
    // refresh button, and a setState mode switch. So invalidating the master
    // index's row cache here is exactly "collect once per data change": the
    // index's own facet/sort/select/search toggles repaint from the cache
    // WITHOUT coming back through render(), and so no longer re-sweep the vault.
    invalidateIndexRows(this.indexState);
    const root = this.contentEl;
    root.empty();
    root.addClass("stashpad-aggregate-body");

    const header = root.createDiv({ cls: "stashpad-aggregate-header" });
    header.createEl("h3", { text: this.getDisplayText() });
    const refresh = header.createEl("button", { cls: "stashpad-trash-iconbtn" });
    setIcon(refresh, "refresh-cw");
    refresh.setAttr("aria-label", "Refresh");
    refresh.onclick = () => void this.render();

    if (this.mode === "tasks") {
      renderTaskTriage(root.createDiv(), this.app, this.plugin, this.taskState, {
        onOpen: (folder, id) => void this.plugin.revealNoteByRef(folder, id),
      });
      return;
    }
    if (this.mode === "index") {
      void renderMasterIndex(root.createDiv(), this.app, this.plugin, this.indexState, {
        onOpen: (folder, id) => void this.plugin.revealNoteByRef(folder, id),
      });
      return;
    }
    if (this.mode === "timeline") {
      renderTaskTimeline(root.createDiv(), this.app, this.plugin, this.timelineState, {
        onOpen: (folder, id) => void this.plugin.revealNoteByRef(folder, id),
      });
      return;
    }
    if (this.mode === "calendar") {
      void renderDueCalendar(root.createDiv(), this.app, this.plugin, this.calendarState, {
        onOpen: (folder, id) => void this.plugin.revealNoteByRef(folder, id),
      });
      return;
    }
    if (this.mode === "heatmap") {
      void renderActivityHeatmap(root.createDiv(), this.app, this.plugin, this.heatmapState, {
        onOpen: (folder, id) => void this.plugin.revealNoteByRef(folder, id),
      });
      return;
    }
    if (this.mode === "archived") { this.renderArchived(root); return; }
    if (this.mode === "watch") { this.renderWatch(root); return; }
    this.renderEncrypted(root);
  }

  private renderEncrypted(root: HTMLElement): void {
    const locked = this.plugin.settings.lockedSubtrees ?? [];
    if (locked.length === 0) {
      root.createDiv({ cls: "stashpad-trash-empty", text: "Nothing is encrypted yet. Lock a note or folder and it shows up here." });
      return;
    }
    // Group by the folder the blob lives in.
    const groups = new Map<string, typeof locked>();
    for (const e of locked) {
      const key = this.cleanFolder(e.folder) || "(vault root)";
      (groups.get(key) ?? groups.set(key, []).get(key)!).push(e);
    }
    const keys = [...groups.keys()].sort((a, b) => a.localeCompare(b));
    root.createDiv({ cls: "stashpad-aggregate-sub", text: `${locked.length} locked ${locked.length === 1 ? "item" : "items"} in ${keys.length} ${keys.length === 1 ? "folder" : "folders"}.` });

    for (const key of keys) {
      const group = root.createDiv({ cls: "stashpad-trash-group" });
      const head = group.createDiv({ cls: "stashpad-trash-group-head" });
      setIcon(head.createSpan({ cls: "stashpad-trash-group-icon" }), "folder");
      head.createSpan({ text: key.split("/").pop() || key });
      head.createSpan({ cls: "stashpad-trash-group-count", text: String(groups.get(key)!.length) });
      const open = head.createEl("button", { cls: "stashpad-trash-iconbtn", text: "Open" });
      open.onclick = () => void this.plugin.activateViewForFolder(key);

      for (const e of groups.get(key)!) {
        const row = group.createDiv({ cls: "stashpad-trash-row" });
        const main = row.createDiv({ cls: "stashpad-trash-row-main" });
        main.createSpan({ cls: "stashpad-trash-title", text: e.title || "Locked note" });
        const when = e.created ? `locked ${momentFn(e.created).fromNow()}` : "locked";
        const count = e.count > 1 ? ` · ${e.count} notes` : "";
        main.createSpan({ cls: "stashpad-trash-sub", text: when + count });
        const exp = row.createEl("button", { cls: "stashpad-trash-iconbtn", text: "Export" });
        exp.setAttr("aria-label", "Export to .stash (encrypted with a password you choose)");
        exp.onclick = () => void this.plugin.exportLockedSubtree(e.blob);
        const lock = row.createSpan({ cls: "stashpad-aggregate-lockbadge" });
        setIcon(lock, "lock");
        this.attachLockedRowMenu(row, e, { archived: false });
      }
    }
  }

  private renderArchived(root: HTMLElement): void {
    const folders = this.archiveFolders();
    if (folders.length === 0) {
      root.createDiv({ cls: "stashpad-trash-empty", text: "No archive folders yet. Toggle Archive on a folder to collect it here." });
      return;
    }
    const archiveSet = new Set(folders);
    const locked = this.plugin.settings.lockedSubtrees ?? [];
    // Group the locked subtrees that live in an archive folder, by folder — so this
    // mirrors "All encrypted": notes listed under each archive folder, not just a count.
    const byFolder = new Map<string, typeof locked>();
    for (const e of locked) {
      // 0.559.0: a folded folder's archive lives one level down
      // (`<f>/archive/from-<name>`, src/folder-fold.ts) — list it under `<f>/archive`.
      const raw = this.cleanFolder(e.folder);
      const f = /^(.*\/archive)\/from-[^/]+$/.exec(raw)?.[1] ?? raw;
      if (!archiveSet.has(f)) continue;
      (byFolder.get(f) ?? byFolder.set(f, []).get(f)!).push(e);
    }
    // 0.129.0: also the PLAIN (unencrypted) notes living in each archive folder —
    // the "All archived" view used to show only locked subtrees. Borrows the
    // per-row restore pattern from the unified trash view.
    const plainByFolder = new Map<string, TFile[]>();
    let plainTotal = 0;
    for (const folder of folders) {
      const notes = this.plugin.archivedPlainNotesIn(folder);
      plainByFolder.set(folder, notes);
      plainTotal += notes.length;
    }
    const lockedTotal = [...byFolder.values()].reduce((n, a) => n + a.length, 0);
    const total = plainTotal + lockedTotal;
    const allPlain = folders.flatMap((f) => plainByFolder.get(f) ?? []);
    const allLocked = folders.flatMap((f) => byFolder.get(f) ?? []);
    root.createDiv({ cls: "stashpad-aggregate-sub", text: `${folders.length} archive ${folders.length === 1 ? "folder" : "folders"}, ${total} archived ${total === 1 ? "item" : "items"} (${plainTotal} plain · ${lockedTotal} locked).` });

    // 0.130.0: same view-mode chips as the Trash tab.
    renderAggModeBar(root, this.archiveSubMode, { total, enc: lockedTotal, dec: plainTotal },
      (m) => { this.archiveSubMode = m; void this.render(); });
    const mode = this.archiveSubMode;

    if (mode === "mixed") {
      type U = { ts: number; kind: "plain" | "locked"; f?: TFile; e?: typeof locked[number] };
      const rows: U[] = [];
      for (const f of allPlain) rows.push({ ts: f.stat.mtime || 0, kind: "plain", f });
      for (const e of allLocked) rows.push({ ts: e.created ? (Date.parse(e.created) || 0) : 0, kind: "locked", e });
      rows.sort((a, b) => b.ts - a.ts);
      const group = root.createDiv({ cls: "stashpad-trash-group" });
      for (const u of rows) { if (u.kind === "plain" && u.f) this.archivePlainRow(group, u.f); else if (u.e) this.archiveLockedRow(group, u.e); }
      return;
    }

    if (mode === "byfolder") {
      for (const folder of folders) {
        const items = byFolder.get(folder) ?? [];
        const plain = plainByFolder.get(folder) ?? [];
        const group = root.createDiv({ cls: "stashpad-trash-group" });
        const head = group.createDiv({ cls: "stashpad-trash-group-head" });
        setIcon(head.createSpan({ cls: "stashpad-trash-group-icon" }), "archive");
        head.createSpan({ text: folder.split("/").pop() || folder });
        head.createSpan({ cls: "stashpad-trash-group-count", text: String(items.length + plain.length) });
        const open = head.createEl("button", { cls: "stashpad-trash-iconbtn", text: "Open" });
        open.onclick = () => void this.plugin.activateViewForFolder(folder);
        if (items.length === 0 && plain.length === 0) { group.createDiv({ cls: "stashpad-trash-sub", text: "No archived items." }); continue; }
        for (const f of plain) this.archivePlainRow(group, f);
        for (const e of items) this.archiveLockedRow(group, e);
      }
      return;
    }

    // separated / encrypted / unencrypted → flat kind sections.
    const showPlain = mode !== "encrypted" && allPlain.length > 0;
    const showLocked = mode !== "unencrypted" && allLocked.length > 0;
    if (!showPlain && !showLocked) { root.createDiv({ cls: "stashpad-trash-empty", text: "Nothing in this view." }); return; }
    if (showPlain) {
      const group = root.createDiv({ cls: "stashpad-trash-group" });
      const head = group.createDiv({ cls: "stashpad-trash-group-head" });
      setIcon(head.createSpan({ cls: "stashpad-trash-group-icon" }), "file-text");
      head.createSpan({ text: "Plain notes" });
      head.createSpan({ cls: "stashpad-trash-group-count", text: String(allPlain.length) });
      for (const f of allPlain) this.archivePlainRow(group, f);
    }
    if (showLocked) {
      const group = root.createDiv({ cls: "stashpad-trash-group" });
      const head = group.createDiv({ cls: "stashpad-trash-group-head" });
      setIcon(head.createSpan({ cls: "stashpad-trash-group-icon" }), "lock");
      head.createSpan({ text: "Locked (encrypted)" });
      head.createSpan({ cls: "stashpad-trash-group-count", text: String(allLocked.length) });
      for (const e of allLocked) this.archiveLockedRow(group, e);
    }
  }

  /** One plain archived note — Restore un-archives to the default folder. */
  private archivePlainRow(container: HTMLElement, f: TFile): void {
    const row = container.createDiv({ cls: "stashpad-trash-row" });
    const main = row.createDiv({ cls: "stashpad-trash-row-main" });
    main.createSpan({ cls: "stashpad-trash-title", text: titleFromBasename(f.basename).trim() || f.basename });
    main.createSpan({ cls: "stashpad-trash-sub", text: `archived ${momentFn(f.stat.mtime).fromNow()}` });
    const restore = row.createEl("button", { cls: "stashpad-trash-restore", text: "Restore" });
    setIcon(restore.createSpan({ cls: "stashpad-btn-icon" }), "rotate-ccw");
    restore.onclick = async () => { restore.disabled = true; const ok = await this.plugin.unarchiveNote(f); if (ok) void this.render(); else restore.disabled = false; };
    this.attachPlainRowMenu(row, f, restore);
  }

  /** ⋯ + right-click menu for a plain (unencrypted) archived note. Lighter than
   *  the locked menu — the full note menu lives in the folder view; here we just
   *  open, restore, and surface the file. */
  private attachPlainRowMenu(row: HTMLElement, f: TFile, restoreBtn: HTMLButtonElement): void {
    const buildMenu = (): Menu => {
      const menu = new Menu();
      menu.addItem((i) => i.setTitle("Open note").setIcon("file-text").onClick(() => void this.app.workspace.getLeaf(false).openFile(f)));
      menu.addItem((i) => i.setTitle("Restore (un-archive)").setIcon("rotate-ccw").onClick(() => restoreBtn.click()));
      menu.addSeparator();
      if (!Platform.isMobile) {
        menu.addItem((i) => i.setTitle("Show in Finder").setIcon("folder-open").onClick(() => {
          try {
            const shell = (window as unknown as { require?: (m: string) => { shell?: { showItemInFolder?: (p: string) => void } } }).require?.("electron")?.shell;
            const fullPath = (this.app.vault.adapter as unknown as { getFullPath?: (p: string) => string })?.getFullPath?.(f.path);
            if (fullPath && shell?.showItemInFolder) shell.showItemInFolder(fullPath);
          } catch (err) { console.warn("[Stashpad] showItemInFolder failed", err); }
        }));
      }
      menu.addItem((i) => i.setTitle("Copy file path").setIcon("copy").onClick(() => {
        let path = f.path;
        if (!Platform.isMobile) {
          try { path = (this.app.vault.adapter as unknown as { getFullPath?: (p: string) => string })?.getFullPath?.(f.path) || f.path; } catch { /* keep relative */ }
        }
        void copyText(path).then((ok) => { if (ok) notify("Path copied."); });
      }));
      return menu;
    };
    row.oncontextmenu = (evt: MouseEvent) => { evt.preventDefault(); buildMenu().showAtMouseEvent(evt); };
    const more = row.createEl("button", { cls: "stashpad-trash-iconbtn stashpad-agg-more" });
    setIcon(more, "ellipsis-vertical");
    more.setAttr("aria-label", "More actions");
    more.onclick = (evt) => { evt.stopPropagation(); buildMenu().showAtMouseEvent(evt as MouseEvent); };
  }

  /** One locked archived subtree — Restore (unlock, needs the password) + Export. */
  private archiveLockedRow(container: HTMLElement, e: LockedEntry): void {
    const row = container.createDiv({ cls: "stashpad-trash-row" });
    const main = row.createDiv({ cls: "stashpad-trash-row-main" });
    main.createSpan({ cls: "stashpad-trash-title", text: e.title || "Locked note" });
    const when = e.created ? `archived ${momentFn(e.created).fromNow()}` : "archived";
    const count = (e.count ?? 0) > 1 ? ` · ${e.count} notes` : "";
    main.createSpan({ cls: "stashpad-trash-sub", text: when + count });
    // 0.136.2: Restore on locked rows too (mirrors the trash view). Unlocks the
    // bundle (prompts for the password if needed) and restores the notes to the
    // archive's PARENT folder; a legacy dedicated-archive blob (no /archive/
    // segment) unlocks in place, as the placeholder's Unlock always did.
    const restore = row.createEl("button", { cls: "stashpad-trash-restore", text: "Restore" });
    setIcon(restore.createSpan({ cls: "stashpad-btn-icon" }), "rotate-ccw");
    restore.setAttr("aria-label", "Unlock and restore (needs the password)");
    restore.onclick = async () => {
      restore.disabled = true;
      const segs = e.blob.split("/");
      // lastIndexOf, not indexOf: the archive dir holding the blob is the one
      // NEAREST it. indexOf matched a higher-level folder literally named
      // "archive" (an "archive" folder at the vault root, or
      // Work/archive/Projects/archive/blob) → restored to the wrong parent. (0.140.7)
      const archIdx = segs.lastIndexOf("archive");
      const dest = archIdx > 0 ? segs.slice(0, archIdx).join("/") : undefined;
      const ok = await this.plugin.unlockBundleAt(e.blob, dest ? { destFolder: dest } : {});
      if (ok) void this.render(); else restore.disabled = false;
    };
    const exp = row.createEl("button", { cls: "stashpad-trash-iconbtn", text: "Export" });
    exp.setAttr("aria-label", "Export to .stash (encrypted with a password you choose)");
    exp.onclick = () => void this.plugin.exportLockedSubtree(e.blob);
    const lock = row.createSpan({ cls: "stashpad-aggregate-lockbadge" });
    setIcon(lock, "lock");
    this.attachLockedRowMenu(row, e, { archived: true });
  }

  /** Attach a ⋯ button + right-click menu to a locked-bundle row. Delegates to
   *  the shared `populateLockedMenu` builder (locked-menu.ts) — same source of
   *  truth as the folder-view locked menu. `fullParity: false` gives the trimmed
   *  aggregate item set; archived rows unlock-and-restore to the archive parent. */
  private attachLockedRowMenu(row: HTMLElement, e: LockedEntry, opts: { archived: boolean }): void {
    const buildMenu = (): Menu => {
      const menu = new Menu();
      populateLockedMenu(menu, {
        app: this.app,
        plugin: this.plugin,
        descriptor: { blob: e.blob, rootId: e.rootId, count: e.count ?? 1, folder: this.cleanFolder(e.folder) },
        unlockLabel: opts.archived ? "Unlock & restore" : "Decrypt (unlock)",
        onUnlock: async () => {
          let dest: string | undefined;
          if (opts.archived) {
            const segs = e.blob.split("/");
            const archIdx = segs.lastIndexOf("archive");
            dest = archIdx > 0 ? segs.slice(0, archIdx).join("/") : undefined;
          }
          const ok = await this.plugin.unlockBundleAt(e.blob, dest ? { destFolder: dest } : {});
          if (ok) void this.render();
        },
        onChange: () => void this.render(),
        fullParity: false,
        confirmDelete: false,
      });
      return menu;
    };
    row.oncontextmenu = (evt: MouseEvent) => { evt.preventDefault(); buildMenu().showAtMouseEvent(evt); };
    const more = row.createEl("button", { cls: "stashpad-trash-iconbtn stashpad-agg-more" });
    setIcon(more, "ellipsis-vertical");
    more.setAttr("aria-label", "More actions");
    more.onclick = (evt) => { evt.stopPropagation(); buildMenu().showAtMouseEvent(evt as MouseEvent); };
  }

  /** 0.138.0 "Previously encrypted": subtrees that WERE encrypted and are now
   *  plaintext (unlocked or restored from trash). Watching + a recoverable
   *  "Removed from watchlist" section; per-SUBTREE rows. */
  private watchFolderFilter = "";
  private watchViaFilter: "" | "unlock" | "restore" = "";
  private watchQuery = "";

  private renderWatch(root: HTMLElement): void {
    // 0.138.0: drop ghost entries (deleted / re-locked elsewhere) before showing.
    if (this.plugin.pruneReEncryptWatch()) void this.plugin.saveSettings();
    const all = this.plugin.settings.reEncryptWatch ?? [];
    const watching = all.filter((w) => !w.removed);
    const removed = all.filter((w) => w.removed);

    if (all.length === 0) {
      root.createDiv({ cls: "stashpad-trash-empty", text: "Nothing here yet. When you unlock an encrypted note (or restore one from the trash), it shows up here so you can re-encrypt it later." });
      return;
    }

    // Filter bar: folder + how-it-got-here + Sift search.
    const bar = root.createDiv({ cls: "stashpad-trash-modes" });
    const folderSel = bar.createEl("select", { cls: "dropdown" });
    folderSel.createEl("option", { value: "", text: "All folders" });
    for (const f of [...new Set(watching.map((w) => w.folder))].sort()) folderSel.createEl("option", { value: f, text: f });
    folderSel.value = this.watchFolderFilter;
    folderSel.onchange = () => { this.watchFolderFilter = folderSel.value; void this.render(); };
    const viaSel = bar.createEl("select", { cls: "dropdown" });
    viaSel.createEl("option", { value: "", text: "Unlocked + restored" });
    viaSel.createEl("option", { value: "unlock", text: "Unlocked" });
    viaSel.createEl("option", { value: "restore", text: "Restored from trash" });
    viaSel.value = this.watchViaFilter;
    viaSel.onchange = () => { this.watchViaFilter = viaSel.value as typeof this.watchViaFilter; void this.render(); };
    const search = bar.createEl("input", { type: "text", attr: { placeholder: "Search\u2026" } });
    search.value = this.watchQuery;
    search.oninput = () => { this.watchQuery = search.value; renderLists(); };

    // Sift: all tokens, any order, case-insensitive substring.
    const sift = (q: string, hay: string): boolean =>
      q.toLowerCase().split(/\s+/).filter(Boolean).every((t) => hay.toLowerCase().includes(t));
    const matches = (w: (typeof all)[number]): boolean =>
      (!this.watchFolderFilter || w.folder === this.watchFolderFilter)
      && (!this.watchViaFilter || w.via === this.watchViaFilter)
      && (!this.watchQuery.trim() || sift(this.watchQuery, `${w.title} ${w.folder}`));

    const save = async () => { await this.plugin.saveSettings(); void this.render(); };
    const row = (host: HTMLElement, w: (typeof all)[number], inRemoved: boolean): void => {
      const r = host.createDiv({ cls: "stashpad-trash-row" });
      const main = r.createDiv({ cls: "stashpad-trash-row-main" });
      main.createSpan({ cls: "stashpad-trash-title", text: this.plugin.reEncryptDisplayTitle(w) });
      const when = momentFn(w.unlockedAt).fromNow();
      const count = w.count > 1 ? ` \u00b7 ${w.count} notes` : "";
      main.createSpan({ cls: "stashpad-trash-sub", text: `${w.via === "restore" ? "restored" : "unlocked"} ${when} \u00b7 ${w.folder.split("/").pop() || w.folder}${count}` });
      if (!inRemoved) {
        const relock = r.createEl("button", { cls: "stashpad-trash-restore", text: "Re-encrypt" });
        setIcon(relock.createSpan({ cls: "stashpad-btn-icon" }), "lock");
        relock.onclick = async () => {
          relock.disabled = true;
          // 0.648.0 (review round 1): a hidden name stays hidden.
          const ok = await this.plugin.lockNoteSubtree(w.folder, w.rootId, null, { leaveElsewhere: true, ...(w.title === "" ? { hideTitle: true } : {}) });
          // Success clears the entry via the lock hook; either way, repaint truth.
          if (!ok) relock.disabled = false;
          void this.render();
        };
        // 0.139.0 per-note peek override: minutes until auto-re-encrypt. Blank =
        // inherit folder/global; 0 = off for this note.
        const peek = r.createEl("input", { type: "number", cls: "stashpad-watch-peek", attr: { placeholder: "auto", title: "Auto re-encrypt after N idle minutes (blank = folder/global default, 0 = off)", min: "0" } });
        peek.value = w.peekMin == null ? "" : String(w.peekMin);
        peek.onchange = () => { const s = peek.value.trim(); const n = Number(s); if (s === "") delete w.peekMin; else if (Number.isFinite(n) && n >= 0) w.peekMin = Math.floor(n); else { peek.value = w.peekMin == null ? "" : String(w.peekMin); return; } void this.plugin.saveSettings(); };
        const rm = r.createEl("button", { cls: "stashpad-trash-iconbtn" });
        setIcon(rm, "x");
        rm.setAttr("aria-label", "Remove from watchlist (recoverable below)");
        rm.onclick = () => { w.removed = true; w.removedAt = new Date().toISOString(); void save(); };
      } else {
        const un = r.createEl("button", { cls: "stashpad-trash-iconbtn", text: "Un-remove" });
        un.onclick = () => { delete w.removed; delete w.removedAt; void save(); };
      }
    };

    const listsHost = root.createDiv();
    const renderLists = (): void => {
      listsHost.empty();
      const shown = watching.filter(matches).sort((a, b) => (b.unlockedAt || "").localeCompare(a.unlockedAt || ""));
      const head = listsHost.createDiv({ cls: "stashpad-trash-group-head" });
      setIcon(head.createSpan({ cls: "stashpad-trash-group-icon" }), "history");
      head.createSpan({ text: "Watching" });
      head.createSpan({ cls: "stashpad-trash-group-count", text: String(shown.length) });
      if (watching.length > 0) {
        const sweep = head.createEl("button", { cls: "stashpad-trash-iconbtn", text: "Re-encrypt all applicable" });
        sweep.onclick = () => void this.plugin.encryptEverythingApplicable();
      }
      if (shown.length === 0) listsHost.createDiv({ cls: "stashpad-trash-sub", text: watching.length ? "No matches for the current filters." : "Nothing being watched." });
      const group = listsHost.createDiv({ cls: "stashpad-trash-group" });
      for (const w of shown) row(group, w, false);

      if (removed.length > 0) {
        const det = listsHost.createEl("details", { cls: "stashpad-watch-removed" });
        det.createEl("summary", { text: `Removed from watchlist (${removed.length})` });
        const rg = det.createDiv({ cls: "stashpad-trash-group" });
        for (const w of removed.filter(matches)) row(rg, w, true);
      }
    };
    renderLists();
  }

  async onClose(): Promise<void> { this.contentEl.empty(); }
}

/** Open (or reveal) an aggregate tab for the given mode. Reuses an existing tab of
 *  the same mode if one is open. */
export async function openAggregateView(plugin: StashpadPlugin, mode: AggregateMode): Promise<void> {
  const { workspace } = plugin.app;
  // Read mode from the LEAF's persisted view state, not the view instance — an
  // inactive leaf may hold a DeferredView whose getState() lacks `mode`, so the
  // old check missed a deferred existing tab and opened a duplicate. 0.140.17
  const existing = workspace.getLeavesOfType(STASHPAD_AGGREGATE_VIEW_TYPE)
    .find((l) => ((l.getViewState()?.state as { mode?: string } | undefined)?.mode) === mode);
  if (existing) { workspace.revealLeaf(existing); return; }
  // 0.133.0: remember the tab we opened from so closing this aggregate view
  // returns there, not to the tab on the right.
  const originLeaf = workspace.getMostRecentLeaf();
  const leaf = workspace.getLeaf("tab");
  await leaf.setViewState({ type: STASHPAD_AGGREGATE_VIEW_TYPE, active: true, state: { mode } });
  workspace.revealLeaf(leaf);
  settleNewTab(workspace, originLeaf); // 0.199.0 background-tabs behavior
  returnToOriginOnClose(workspace, leaf, originLeaf, (ref) => plugin.registerEvent(ref));
}
