import { ItemView, TFile, WorkspaceLeaf, setIcon, type Menu, type ViewStateResult } from "obsidian";
import { addCopyTabLinkItem } from "./tab-link-menu";
import { notify } from "./notify";
import { snapKeys, restoreKeys, completionKept, TASK_UNDO_KEYS, type FmSnap } from "./fm-undo";
import type StashpadPlugin from "./main";
import { STASHPAD_KANBAN_VIEW_TYPE, type StashpadId, fmAddTag, fmRemoveTag, writeCompletedFm } from "./types";
import { collectIndexRows, type IndexRow } from "./aggregate-index";
import { ColorPickerModal } from "./modals";
import { applyCompleteFm, applyUncompleteFm, finishCompletion, undoCompletionCopies, afterUncomplete, respawnOccurrences, sameDue, STALE_TASK_MESSAGE, type CompletionPlan } from "./task-complete";
import { FOCUS_DONE_KEY } from "./focus-time";
import { returnToOriginOnClose } from "./leaf-return";
import { settleNewTab } from "./view-helpers";
import { goneNotes, liveNote } from "./live-note";
import { writeOwnProps } from "./own-props-write";

/** Which note dimension the board pivots on. Deliberately Stashpad's own
 *  first-class fields (not a generic Bases property engine). Due-buckets deferred. */
type GroupBy = "color" | "tag" | "status";
interface KanbanState { folder?: string | null; groupBy?: GroupBy; showNone?: boolean }

/** A board card = an index row plus the note's task state (`completed` isn't on
 *  IndexRow). completed: true = done, false = a to-do task, undefined = not a task. */
type Card = IndexRow & { completed?: boolean };

/** Sentinel column key for cards that lack the grouping property. */
const NONE = "__none__";
const norm = (s: string): string => s.trim().toLowerCase();

const GROUP_LABELS: Record<GroupBy, string> = { color: "Color", tag: "Tag", status: "Status" };
const NONE_LABEL: Record<GroupBy, string> = { color: "No color", tag: "No tag", status: "Not a task" };

/** 0.364.0 / 0.364.1: KANBAN BOARD — pivot a folder's notes into columns by a
 *  chosen dimension (Color, Tag, or Status), drag a card between columns to
 *  change that property, undoably. Not a generic Bases-style property engine:
 *  Stashpad is a tree of notes with a few first-class dimensions, so the board
 *  pivots on those.
 *
 *  - Color:  columns = palette (default+custom) ∪ colors in use; drop sets color.
 *  - Tag:    columns = tags in use; a card shows in EACH of its tag columns;
 *            dropping moves it (removes the source column's tag, adds the target).
 *  - Status: columns = To do / Done (from the `completed` frontmatter); drop
 *            checks/unchecks the task. The "Not a task" pile is the None column.
 *
 *  The None column (cards lacking the property) is HIDDEN by default — a big pile
 *  of uncategorised notes is usually noise — with a one-tap reveal in the bar so
 *  the board never silently hides everything (common for Color). */
export class StashpadKanbanView extends ItemView {
  private folder: string | null = null;
  private groupBy: GroupBy = "color";
  private showNone = false;
  private rows: Card[] | null = null;
  /** 0.696.1 (T3159): goes up when the rows go stale, and with each render, so
   *  a slow read doesn't keep old rows or draw the board a second time. */
  private rowsRev = 0;
  private renderTurn = 0;
  private dragging: Card | null = null;
  /** The column a drag STARTED in, so a tag move knows which tag to remove. */
  private draggingFrom: string | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: StashpadPlugin) { super(leaf); }

  getViewType(): string { return STASHPAD_KANBAN_VIEW_TYPE; }
  getDisplayText(): string {
    return this.folder ? `Board — ${this.folder.split("/").pop() || this.folder}` : "Board — all notes";
  }
  getIcon(): string { return "columns-3"; }

  onPaneMenu(menu: Menu, source: string): void {
    super.onPaneMenu(menu, source);
    addCopyTabLinkItem(menu, this.plugin, this.leaf);
  }

  getState(): Record<string, unknown> {
    return { ...super.getState(), folder: this.folder, groupBy: this.groupBy, showNone: this.showNone };
  }
  async setState(state: KanbanState, result: unknown): Promise<void> {
    if (state) {
      if ("folder" in state) this.folder = state.folder ?? null;
      if (state.groupBy) this.groupBy = state.groupBy;
      if (typeof state.showNone === "boolean") this.showNone = state.showNone;
    }
    await super.setState(state, result as ViewStateResult);
    this.dropRows(); // scope changed → re-collect
    await this.render();
  }

  async onOpen(): Promise<void> {
    // 0.653.10 (review (o) M3): the board re-reads notes when one in its scope
    // changes elsewhere (the list, another device, a hand edit). It used to
    // show what it read when opened until Refresh — and dragging or undoing
    // from that stale card wrote stale values back.
    const inScope = (path: string): boolean => {
      if (!path.endsWith(".md")) return false;
      const f = this.cleanFolder(this.folder ?? "");
      const dir = path.slice(0, path.lastIndexOf("/"));
      // 0.653.25 (review (o) r8 M3): an unscoped board only reads Stashpad
      // folders' notes, so an edit to any other note can't change it (a
      // definite "not a Stashpad folder" from the warm memo; cold → refresh).
      if (!f) return this.plugin.stashpadFolderMemoHas(dir) !== false;
      return dir === f;
    };
    const changed = (path: string): void => {
      if (!inScope(path)) return;
      this.dropRows();
      // 0.653.25 (review (o) r8 M3): a board in a background tab re-read every
      // note on each save. Hidden: mark it and re-read when it's shown.
      if (!this.containerEl.offsetParent) { this.stale = true; return; }
      if (this.refreshTimer != null) window.clearTimeout(this.refreshTimer);
      this.refreshTimer = window.setTimeout(() => { this.refreshTimer = null; void this.render(); }, 300);
    };
    this.registerEvent(this.app.metadataCache.on("changed", (f) => changed(f.path)));
    this.registerEvent(this.app.vault.on("delete", (f) => changed(f.path)));
    this.registerEvent(this.app.vault.on("rename", (f, old) => { changed(f.path); changed(old); }));
    this.register(() => { if (this.refreshTimer != null) window.clearTimeout(this.refreshTimer); });
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf === this.leaf && this.stale) { this.stale = false; this.dropRows(); void this.render(); }
    }));
    await this.render();
  }
  private refreshTimer: number | null = null;
  /** 0.653.25: a change arrived while hidden; re-read when shown. */
  private stale = false;

  private cleanFolder(f: string): string { return (f || "").replace(/\/+$/, ""); }

  /** Persist a state change to the leaf so it survives a reload. */
  private persist(): void { this.app.workspace.requestSaveLayout(); }

  private dropRows(): void { this.rows = null; this.rowsRev++; }

  private async loadRows(): Promise<Card[]> {
    if (this.rows) return this.rows;
    const rev = this.rowsRev;
    const rows = await this.collect();
    if (rev === this.rowsRev) this.rows = rows; // else a note changed meanwhile: read again next time
    return rows;
  }

  private async collect(): Promise<Card[]> {
    const all = await collectIndexRows(this.app, this.plugin, {});
    const f = this.cleanFolder(this.folder ?? "");
    const scoped = f ? all.filter((r) => this.cleanFolder(r.folder) === f) : all;
    return scoped.map((r) => {
      const raw = this.app.metadataCache.getFileCache(r.file)?.frontmatter?.completed;
      const completed = raw === true ? true : raw === false ? false : undefined;
      return Object.assign({}, r, { completed }) as Card;
    });
  }

  // ---- per-dimension logic ----

  /** Ordered column keys, EXCLUDING the None sentinel (handled separately). */
  private columnKeys(rows: Card[]): string[] {
    const keys: string[] = [];
    const seen = new Set<string>();
    const add = (k: string): void => { if (!seen.has(k)) { seen.add(k); keys.push(k); } };
    if (this.groupBy === "color") {
      for (const c of ColorPickerModal.DEFAULT_PALETTE) add(norm(c));
      for (const c of (this.plugin.settings.customPalette ?? [])) if (/^#/.test(norm(c))) add(norm(c));
      for (const r of rows) if (r.color) add(norm(r.color));
    } else if (this.groupBy === "tag") {
      for (const t of [...new Set(rows.flatMap((r) => r.tags))].sort((a, b) => a.localeCompare(b))) add(t);
    } else {
      add("todo"); add("done");
    }
    return keys;
  }

  /** Which columns a card belongs to (empty ⇒ the None column). */
  private cardKeys(card: Card): string[] {
    if (this.groupBy === "color") return card.color ? [norm(card.color)] : [];
    if (this.groupBy === "tag") return card.tags.length ? card.tags.slice() : [];
    return card.completed === true ? ["done"] : card.completed === false ? ["todo"] : [];
  }

  private columnLabel(key: string): string {
    if (key === NONE) return NONE_LABEL[this.groupBy];
    if (this.groupBy === "color") { const a = this.folder ? this.plugin.getColorAlias(this.folder, key) : undefined; return a || key.toUpperCase(); }
    if (this.groupBy === "tag") return `#${key}`;
    return key === "done" ? "Done" : "To do";
  }

  /** Swatch color for a column header: a hex/CSS color, null = hollow ring, undefined = none. */
  private columnSwatch(key: string): string | null | undefined {
    if (this.groupBy === "color") return key === NONE ? null : key;
    if (this.groupBy === "status") return key === "done" ? "var(--color-green)" : key === "todo" ? "var(--text-faint)" : null;
    return undefined;
  }

  /** Apply a drag from `fromKey` (source column, may be null/None) to `toKey`. */
  private async applyDrop(card: Card, fromKey: string | null, toKey: string): Promise<void> {
    const file = card.file;
    let forward: (fm: Record<string, unknown>) => void;
    let backward: (fm: Record<string, unknown>) => void;
    let localFwd: () => void;
    let localBack: () => void;
    /** 0.578.0: run after the first forward write (spawn / archive a repeat). */
    let afterFirstWrite: (() => Promise<void>) | null = null;
    /** 0.653.10 (review (o) H1): I/O after an undo / redo write (take back or
     *  re-make a repeat's spawned occurrence / archive snapshot). */
    // 0.653.24 (review (o) r7 M1/M2): told what the undo/redo kept, so a
    // completion changed since keeps its copies.
    let afterUndo: ((kept: string[], f: TFile) => Promise<void>) | null = null;
    let afterRedo: ((kept: string[], f: TFile) => Promise<void>) | null = null;
    let stale = false; // 0.653.34: a completion refused (the task moved on)

    if (this.groupBy === "color") {
      const prev = card.color; const next = toKey === NONE ? null : toKey;
      forward = (fm) => { if (next) fm.color = next; else delete fm.color; };
      backward = (fm) => { if (prev) fm.color = prev; else delete fm.color; };
      localFwd = () => { card.color = next; }; localBack = () => { card.color = prev; };
    } else if (this.groupBy === "tag") {
      const from = fromKey && fromKey !== NONE ? fromKey : null;
      const to = toKey === NONE ? null : toKey;
      forward = (fm) => { if (from) fmRemoveTag(fm, from); if (to) fmAddTag(fm, to); };
      backward = (fm) => { if (to) fmRemoveTag(fm, to); if (from) fmAddTag(fm, from); };
      localFwd = () => { card.tags = card.tags.filter((t) => t !== from); if (to && !card.tags.includes(to)) card.tags.push(to); };
      localBack = () => { card.tags = card.tags.filter((t) => t !== to); if (from && !card.tags.includes(from)) card.tags.push(from); };
    } else {
      const prev = card.completed;
      const next: boolean | undefined = toKey === "done" ? true : toKey === "todo" ? false : undefined;
      const setFm = (fm: Record<string, unknown>, v: boolean | undefined): void => {
        if (v === true) { writeCompletedFm(fm, true); return; }
        applyUncompleteFm(fm); // 0.665.1: as everywhere: not missed, not failed
        if (v === false) fm.completed = false; // a to-do task (stays a task)
        else delete fm.completed; // not a task
      };
      if (next === true) {
        // 0.578.0: Done goes through applyCompleteFm, so a REPEATING task rolls
        // forward (stays To do, with its next due) or spawns its next occurrence,
        // exactly like the list. Undo restores the due + Focus stamp a roll changed.
        let plan: CompletionPlan | null = null;
        let before: { due: unknown; focusDone: unknown } | null = null;
        // 0.653.34 (review (o) r10 M1): not a task rolled since the board drew it.
        const shown = card.dueShown;
        forward = (fm) => {
          if (!sameDue(fm.due, shown) || fm.completed === true) { stale = true; return; }
          if (!before) before = { due: fm.due, focusDone: fm[FOCUS_DONE_KEY] };
          plan = applyCompleteFm(fm);
        };
        backward = (fm) => {
          if (plan?.rolledTo != null && before) {
            if (before.due === undefined) delete fm.due; else fm.due = before.due;
            if (before.focusDone === undefined) delete fm[FOCUS_DONE_KEY]; else fm[FOCUS_DONE_KEY] = before.focusDone;
          }
          setFm(fm, prev);
        };
        localFwd = () => { card.completed = plan?.rolledTo != null ? false : true; };
        localBack = () => { card.completed = prev; };
        afterFirstWrite = async () => {
          const first = plan as CompletionPlan | null;
          if (first && (first.spawnNextIso || first.archive || first.children)) {
            await finishCompletion(this.app, file, first, () => this.plugin.mintNoteId());
            this.dropRows(); // a new occurrence card exists now
            afterUndo = async (kept, f) => { if (completionKept(kept, first.rolledTo != null)) return; await undoCompletionCopies(this.app, f, first); this.dropRows(); };
            afterRedo = async (kept, f) => { if (completionKept(kept, first.rolledTo != null)) return; await finishCompletion(this.app, f, first, () => this.plugin.mintNoteId()); this.dropRows(); };
          }
        };
      } else {
        // 0.665.1: not a task finished or reopened since the board drew it.
        forward = (fm) => { if ((fm.completed === true) !== (prev === true)) { stale = true; return; } setFm(fm, next); };
        backward = (fm) => setFm(fm, prev);
        localFwd = () => { card.completed = next; }; localBack = () => { card.completed = prev; };
        if (prev === true) {
          // 0.653.10 (review (o) H1): out of Done takes back the occurrence
          // its completion spawned; undo re-makes it.
          let respawn: string[] = [];
          afterFirstWrite = async () => {
            respawn = (await afterUncomplete(this.app, file)).removedDues;
            if (respawn.length > 0) this.dropRows();
          };
          afterUndo = async (kept, f) => { if (completionKept(kept)) return; if (respawn.length > 0) { await respawnOccurrences(this.app, f, respawn, () => this.plugin.mintNoteId()); this.dropRows(); } };
          afterRedo = async (kept, f) => { if (completionKept(kept)) return; if (respawn.length > 0) { respawn = (await afterUncomplete(this.app, f)).removedDues; this.dropRows(); } };
        }
      }
    }

    // 0.653.10 (review (o) M3): undo / redo put back only the keys still as
    // the other side left them — the card's `prev` could be stale (completed
    // on another surface since), and writing it reopened the task.
    const KEYS = ["color", ...TASK_UNDO_KEYS];
    let before: FmSnap = {}, wrote: FmSnap = {};
    try {
      await writeOwnProps(this.app, file, (fm) => { before = snapKeys(fm, KEYS); forward(fm); wrote = snapKeys(fm, KEYS); });
    } catch (e) { notify(`Stashpad: couldn't update note (${(e as Error).message})`); return; }
    if (stale) { notify(STALE_TASK_MESSAGE); this.dropRows(); await this.render(); return; }
    void backward; // the inverse each branch spells out; undo now goes through restoreKeys (0.653.10)
    localFwd();
    if (afterFirstWrite) await afterFirstWrite();
    await this.render();
    const step = async (word: "Undo" | "Redo", to: FmSnap, from: FmSnap, after: typeof afterUndo, local: () => void): Promise<void> => {
      // 0.696.1 (T3122): by id when a synced rename replaced the file, and a
      // step that can't be done says so. It did nothing, without a word.
      const live = await liveNote(this.plugin, file, card.folder, card.id);
      if (!live) notify(goneNotes(1, 1));
      else {
        let kept: string[] = [];
        try {
          await writeOwnProps(this.app, live, (fm) => { kept = restoreKeys(fm, KEYS, to, from); });
          // 0.653.19 (review (o) r5 M1): a completion changed since keeps its copies.
          if (after) await after(kept, live);
          local();
        } catch (e) { notify(`Stashpad: couldn't update note (${(e as Error).message})`); }
        if (kept.length > 0) notify(`${word} kept a change made since.`);
      }
      this.dropRows(); await this.render();
    };
    this.plugin.getUndoStack(card.folder).push({
      label: "Board change",
      undo: () => step("Undo", before, wrote, afterUndo, localBack),
      redo: () => step("Redo", wrote, before, afterRedo, localFwd),
    });
  }

  // ---- render ----

  async render(): Promise<void> {
    const turn = ++this.renderTurn;
    const rows = await this.loadRows();
    if (turn !== this.renderTurn) return; // a newer render draws it
    const root = this.contentEl;
    root.empty();
    root.addClass("stashpad-kanban");

    // group
    const keys = this.columnKeys(rows);
    const byCol = new Map<string, Card[]>();
    for (const k of keys) byCol.set(k, []);
    const noneCards: Card[] = [];
    for (const card of rows) {
      const ks = this.cardKeys(card);
      if (!ks.length) { noneCards.push(card); continue; }
      for (const k of ks) { if (!byCol.has(k)) { byCol.set(k, []); keys.push(k); } byCol.get(k)!.push(card); }
    }

    // ---- header bar ----
    const bar = root.createDiv({ cls: "stashpad-kanban-bar" });
    bar.createEl("h3", { cls: "stashpad-kanban-title", text: this.getDisplayText() });
    bar.createSpan({ cls: "stashpad-kanban-count", text: `${rows.length} note${rows.length === 1 ? "" : "s"}` });

    // group-by picker
    const sel = bar.createEl("select", { cls: "stashpad-kanban-select", attr: { "aria-label": "Group by" } });
    for (const gb of ["color", "tag", "status"] as GroupBy[]) {
      const opt = sel.createEl("option", { text: `Group by: ${GROUP_LABELS[gb]}` });
      opt.value = gb; if (gb === this.groupBy) opt.selected = true;
    }
    sel.onchange = () => { this.groupBy = sel.value as GroupBy; this.persist(); void this.render(); };

    // reveal / hide the None column
    if (noneCards.length || this.showNone) {
      const toggle = bar.createEl("button", { cls: "stashpad-kanban-nonetoggle" });
      toggle.setText(this.showNone ? `Hide "${NONE_LABEL[this.groupBy]}"` : `Show "${NONE_LABEL[this.groupBy]}" (${noneCards.length})`);
      toggle.onclick = () => { this.showNone = !this.showNone; this.persist(); void this.render(); };
    }

    const refresh = bar.createEl("button", { cls: "stashpad-kanban-refresh", attr: { "aria-label": "Refresh" } });
    setIcon(refresh, "refresh-cw");
    refresh.onclick = () => { this.dropRows(); void this.render(); };

    // ---- board ----
    // 0.365.1: in-use columns FIRST (stable order within each band), then the
    // empty palette columns as compact stubs. Six empty full-height slabs
    // scattered among three live columns was the board's biggest eyesore — but
    // the empties must stay reachable as drop targets, so CSS keeps them as
    // narrow stubs that widen on hover / drag-over. None stays last: noisy pile.
    const board = root.createDiv({ cls: "stashpad-kanban-board" });
    // 0.365.2: only COLOR reorders used-first. Status is a workflow with a fixed
    // order (To do → Done) and tag columns are alphabetical — reordering those by
    // emptiness put "Done" before an empty "To do".
    const ordered = this.groupBy === "color"
      ? [...keys.filter((k) => (byCol.get(k)?.length ?? 0) > 0), ...keys.filter((k) => (byCol.get(k)?.length ?? 0) === 0)]
      : keys;
    for (const key of ordered) this.renderColumn(board, key, byCol.get(key) ?? []);
    if (this.showNone) this.renderColumn(board, NONE, noneCards);

    // 0.365.1: the empty-state hint keys off visible CARDS, not column count.
    // Color always renders its palette columns, so the old `!keys.length` gate
    // never fired there — the hint was dead for the very case it was written
    // for (a folder with no coloured notes opening to nine empty columns).
    const visibleCards = keys.reduce((n, k) => n + (byCol.get(k)?.length ?? 0), 0)
      + (this.showNone ? noneCards.length : 0);
    if (visibleCards === 0) {
      board.createDiv({
        cls: "stashpad-kanban-empty",
        text: noneCards.length
          ? `All ${noneCards.length} notes are in the hidden "${NONE_LABEL[this.groupBy]}" column — tap "Show" above to reveal them, then drag cards into a column.`
          : (this.folder ? "No notes in this folder yet." : "No notes yet."),
      });
    }
  }

  private renderColumn(board: HTMLElement, key: string, cards: Card[]): void {
    // Stubs are for the color palette's many optional columns only — an empty
    // "To do" should keep full width.
    const stub = this.groupBy === "color" && cards.length === 0 && key !== NONE;
    const col = board.createDiv({ cls: "stashpad-kanban-col" + (stub ? " is-empty" : "") });
    const head = col.createDiv({ cls: "stashpad-kanban-col-head" });
    const swatch = this.columnSwatch(key);
    if (swatch !== undefined) {
      const sw = head.createSpan({ cls: "stashpad-kanban-swatch" });
      if (swatch === null) sw.addClass("is-none"); else sw.style.background = swatch;
    }
    const label = this.columnLabel(key);
    // A raw hex title (no alias) is data, not a name: the swatch already carries
    // the colour, so the hex is set muted + mono rather than as a bold heading.
    const isHex = this.groupBy === "color" && key !== NONE && /^#/.test(label);
    head.createSpan({ cls: "stashpad-kanban-col-name" + (isHex ? " is-hex" : ""), text: label });
    head.createSpan({ cls: "stashpad-kanban-col-count", text: String(cards.length) });

    const list = col.createDiv({ cls: "stashpad-kanban-cards" });
    for (const card of cards) this.renderCard(list, card, key);

    col.addEventListener("dragover", (e) => { e.preventDefault(); col.addClass("is-dragover"); });
    col.addEventListener("dragleave", () => col.removeClass("is-dragover"));
    col.addEventListener("drop", (e) => {
      e.preventDefault();
      col.removeClass("is-dragover");
      const card = this.dragging; const from = this.draggingFrom;
      this.dragging = null; this.draggingFrom = null;
      if (!card) return;
      if (from === key) return; // dropped back into its own column
      void this.applyDrop(card, from, key);
    });
  }

  private renderCard(list: HTMLElement, card: Card, colKey: string): void {
    const el = list.createDiv({ cls: "stashpad-kanban-card" });
    if (card.color) el.style.borderLeftColor = card.color;
    el.createDiv({ cls: "stashpad-kanban-card-title", text: card.title || "Untitled" });
    if (card.tags.length) {
      const tagRow = el.createDiv({ cls: "stashpad-kanban-card-tags" });
      for (const t of card.tags.slice(0, 4)) tagRow.createSpan({ cls: "stashpad-kanban-tag", text: `#${t}` });
    }
    const reveal = (): void => void this.plugin.revealNoteByRef(card.folder, card.id as StashpadId);
    el.onclick = reveal;
    // 0.365.1: keyboard-reachable. Cards are plain divs, so without a role, a tab
    // stop and Enter / Space to open, the board was mouse/touch only.
    el.setAttr("tabindex", "0");
    el.setAttr("role", "button");
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); reveal(); } });
    el.setAttr("draggable", "true");
    el.addEventListener("dragstart", (e) => {
      this.dragging = card; this.draggingFrom = colKey; el.addClass("is-dragging");
      try { e.dataTransfer?.setData("text/plain", card.id); } catch { /* ignore */ }
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
    });
    el.addEventListener("dragend", () => { el.removeClass("is-dragging"); this.dragging = null; this.draggingFrom = null; });
  }
}

/** Open (or reveal) the kanban board for a folder — mirrors openAggregateView. */
export async function openKanbanView(plugin: StashpadPlugin, folder: string | null): Promise<void> {
  const { workspace } = plugin.app;
  const want = folder ? folder.replace(/\/+$/, "") : null;
  // 0.620.6: not ported to secure folders (it reads and edits plain notes).
  const secure = want ? plugin.secureFolderOf(want) : null;
  if (secure) { notify(`“${secure.split("/").pop() || secure}” is a secure folder. The board isn't available in it yet.`); return; }
  const existing = workspace.getLeavesOfType(STASHPAD_KANBAN_VIEW_TYPE)
    .find((l) => ((l.getViewState()?.state as { folder?: string | null } | undefined)?.folder ?? null) === want);
  if (existing) { workspace.revealLeaf(existing); return; }
  const originLeaf = workspace.getMostRecentLeaf();
  const leaf = workspace.getLeaf("tab");
  await leaf.setViewState({ type: STASHPAD_KANBAN_VIEW_TYPE, active: true, state: { folder: want } });
  workspace.revealLeaf(leaf);
  settleNewTab(workspace, originLeaf);
  returnToOriginOnClose(workspace, leaf, originLeaf, (ref) => plugin.registerEvent(ref));
}
