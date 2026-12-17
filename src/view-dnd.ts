import type { StashpadId, TreeNode } from "./types";

/** The view members the DnD machinery calls back into. The live
 *  `StashpadView` satisfies this (passed as `this`). Kept deliberately
 *  small: the drag UI owns its own placeholder/zone state, and hands the
 *  actual move/reorder work back to the view's `reorderToTarget` (which
 *  stays in the view because it drives the selection/cursor/render core). */
export interface DnDHost {
  listEl: HTMLElement | null;
  readonly selection: ReadonlySet<StashpadId>;
  reorderToTarget(
    sourceIds: StashpadId[],
    targetId: StashpadId,
    position: "before" | "after" | "into",
  ): Promise<void>;
}

/** Owns the drag-and-drop row interaction extracted from StashpadView:
 *  the per-drag source/placeholder state, the dragstart/over/leave/drop
 *  wiring, the animated drop placeholder, and the three-zone hit test.
 *  Behavior is identical to when this lived inline in the view. */
/** 0.294.0 (perf): one cached row's geometry, in LIST coordinates
 *  (`offsetTop`-based, so the numbers survive scrolling the list). */
interface RowGeom { el: HTMLElement; top: number; bottom: number }

/** 0.294.0 (perf): the latest dragover, deferred to the next animation frame. */
type PendingOver =
  | { kind: "row"; row: HTMLElement; clientY: number }
  | { kind: "list"; clientY: number };

export class ViewDnD {
  private dragSourceIds: StashpadId[] | null = null;
  private dragPlaceholder: HTMLElement | null = null;
  private dragRowHeight = 0;

  // 0.294.0 (perf): drag-over used to do `querySelectorAll(".stashpad-note")` +
  // one `getBoundingClientRect()` per row on EVERY dragover event (~60/s, up to
  // ~400 forced layout reads per event on a big list), plus a whole-list query
  // in `clearDropIndicators()`. Now: the row geometry is cached once per drag in
  // list coordinates, the gap hit test is a binary search, the indicator element
  // is tracked in a field, and the work runs at most once per animation frame.
  private rowCache: RowGeom[] | null = null;
  // 0.496.0: a companion Map (element -> geometry) lived here to give the
  // ROW-level hit test an O(1) lookup. That hit test now latches the row's own
  // rect when the cursor enters it (see `zoneAnchor`), so nothing read the Map
  // any more — it was one Map write per row on every cache rebuild, i.e. up to
  // once per frame mid-drag, feeding nothing. Removed. `rowCache` (the sorted
  // array) is still live: the LIST-level gap hit test binary searches it.
  /** Constant offset between the list's border-box top and the origin
   *  `offsetTop` is measured from (border/padding, or a positioned ancestor). */
  private cacheOrigin = 0;
  /** Cheap staleness signature: child count + first child identity. */
  private cacheChildCount = -1;
  private cacheFirstChild: Element | null = null;
  /** Total content height when the cache was built — catches a row growing or
   *  shrinking mid-drag (late markdown / image decode / an expand toggle)
   *  without any child-count change. */
  private cacheScrollHeight = -1;
  /** The single element currently carrying `.drop-into` (if any). */
  private dropIntoEl: HTMLElement | null = null;
  /** Latest un-processed dragover, drained in a rAF. */
  private pendingOver: PendingOver | null = null;
  private overRaf = 0;

  constructor(private host: DnDHost) {}

  /** Build (or rebuild) the row-geometry cache from the live DOM. One pass of
   *  `offsetTop`/`offsetHeight` reads + two rects, done at most once per frame. */
  private buildRowCache(list: HTMLElement): void {
    const rows: RowGeom[] = [];
    for (const child of Array.from(list.children)) {
      if (!child.classList.contains("stashpad-note")) continue;
      const el = child as HTMLElement;
      const top = el.offsetTop;
      const geom = { el, top, bottom: top + el.offsetHeight };
      rows.push(geom);
    }
    this.rowCache = rows;
    this.cacheChildCount = list.childElementCount;
    this.cacheFirstChild = list.firstElementChild;
    this.cacheScrollHeight = list.scrollHeight;
    if (rows.length > 0) {
      // rect.top === listRect.top + origin - scrollTop + offsetTop  →  solve for origin.
      const first = rows[0];
      this.cacheOrigin = first.el.getBoundingClientRect().top
        - list.getBoundingClientRect().top + list.scrollTop - first.top;
    } else {
      this.cacheOrigin = 0;
    }
  }

  /** Rebuild the cache if the list changed under us: a re-render (different
   *  child count / first child), the placeholder being inserted or moved (which
   *  also changes the child count / order), or the placeholder still animating
   *  its height open (rows below it are still shifting). */
  private ensureRowCache(list: HTMLElement): RowGeom[] {
    let stale = this.rowCache === null
      || list.childElementCount !== this.cacheChildCount
      || list.firstElementChild !== this.cacheFirstChild
      || list.scrollHeight !== this.cacheScrollHeight;
    if (!stale) {
      const ph = this.dragPlaceholder;
      if (ph?.parentElement === list && ph.offsetHeight !== this.dragRowHeight) stale = true;
    }
    if (stale) this.buildRowCache(list);
    return this.rowCache ?? [];
  }

  /** Convert a viewport `clientY` into the cache's list coordinate space.
   *  One `getBoundingClientRect()` per processed event (not per row). */
  private toListY(list: HTMLElement, clientY: number): number {
    return clientY - list.getBoundingClientRect().top - this.cacheOrigin + list.scrollTop;
  }

  /** Binary search for the first row whose vertical midpoint is below `y`.
   *  Returns `rows.length` when the cursor is past every row. Same predicate as
   *  the old linear scan (`clientY < rect.top + rect.height / 2`), just in list
   *  coordinates and O(log N). */
  private firstRowBelow(rows: RowGeom[], y: number): number {
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const r = rows[mid];
      if (y < r.top + (r.bottom - r.top) / 2) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  /** Queue a dragover for processing on the next animation frame. */
  private scheduleOver(pending: PendingOver): void {
    this.pendingOver = pending;
    if (this.overRaf) return;
    this.overRaf = window.requestAnimationFrame(() => {
      this.overRaf = 0;
      const p = this.pendingOver;
      this.pendingOver = null;
      if (!p || !this.dragSourceIds) return;
      if (p.kind === "row") this.processRowOver(p.row, p.clientY);
      else this.processListOver(p.clientY);
    });
  }

  /** Process a queued dragover NOW. The gap-drop paths resolve their target
   *  from the placeholder's neighbours, so the placeholder must reflect the
   *  final cursor position rather than lag it by up to one frame. */
  private flushPendingOver(): void {
    const p = this.pendingOver;
    this.cancelPendingOver();
    if (!p || !this.dragSourceIds) return;
    if (p.kind === "row") this.processRowOver(p.row, p.clientY);
    else this.processListOver(p.clientY);
  }

  private cancelPendingOver(): void {
    if (this.overRaf) cancelAnimationFrame(this.overRaf);
    this.overRaf = 0;
    this.pendingOver = null;
  }

  private processRowOver(row: HTMLElement, clientY: number): void {
    if (!row.isConnected) return;
    const zone = this.dropZoneAtY(row, clientY);
    this.clearDropIndicators();
    if (zone === "drop-into") {
      this.removeDragPlaceholder();
      row.addClass("drop-into");
      this.dropIntoEl = row;
    } else {
      row.removeClass("drop-into");
      this.placePlaceholder(row, zone === "drop-above" ? "before" : "after");
    }
  }

  private processListOver(clientY: number): void {
    const list = this.host.listEl;
    if (!list) return;
    const rows = this.ensureRowCache(list);
    if (rows.length === 0) return;
    const y = this.toListY(list, clientY);
    const i = this.firstRowBelow(rows, y);
    if (i < rows.length) this.placePlaceholder(rows[i].el, "before");
    else this.placePlaceholder(rows[rows.length - 1].el, "after");
  }

  attachRowDnD(row: HTMLElement, node: TreeNode, _idx: number): void {
    row.addEventListener("dragstart", (e: DragEvent) => {
      const ids = this.host.selection.has(node.id) && this.host.selection.size > 1
        ? [...this.host.selection]
        : [node.id];
      this.dragSourceIds = ids;
      this.dragRowHeight = row.offsetHeight;
      row.addClass("is-dragging");
      // 0.294.0 (perf): fresh drag → drop any state from a previous one. The
      // one full-query clear happens here (see clearDropIndicators), so a stale
      // `.drop-into` left by an interrupted drag can't survive into this one.
      this.cancelPendingOver();
      this.rowCache = null;
      this.dropIntoEl = null;
      // 0.496.0: the latched zone bands belong to ONE drag over ONE row —
      // carrying them into the next drag would hit-test against a row position
      // that no longer exists.
      this.zoneAnchor = null;
      this.clearAllDropIndicators();
      // 0.496.0: a drag is in flight, so no row is prose to read — suppress row
      // text selection for the duration (see `.is-dragging-rows` in styles.css)
      // and drop any selection the press itself started.
      //
      // Both halves are needed and neither substitutes for the other: the class
      // stops a NEW selection extending across rows as the cursor sweeps, while
      // `removeAllRanges` clears one that was ALREADY made — `user-select: none`
      // does not retract an existing selection, so without this a stray
      // highlight from the mousedown survived the whole drag and the drop.
      this.host.listEl?.addClass("is-dragging-rows");
      this.clearStrayTextSelection();
      // Pre-create the placeholder once per drag (kept detached until first dragover).
      if (this.host.listEl) {
        this.dragPlaceholder = this.host.listEl.createDiv({ cls: "stashpad-drop-placeholder" });
        this.dragPlaceholder.setCssStyles({ height: "0px" });
        // Make the placeholder a valid drop target so dropping in the gap actually
        // fires a drop event (without this it'd be inert and the drop would be lost).
        this.dragPlaceholder.addEventListener("dragover", (de: DragEvent) => {
          if (!this.dragSourceIds) return;
          de.preventDefault();
          if (de.dataTransfer) de.dataTransfer.dropEffect = "move";
        });
        this.dragPlaceholder.addEventListener("drop", (de: DragEvent) => {
          if (!this.dragSourceIds || !this.dragPlaceholder) return;
          de.preventDefault();
          de.stopPropagation();
          this.flushPendingOver();
          const sources = this.dragSourceIds.slice();
          this.dragSourceIds = null;
          // Determine the target by looking at the row that comes AFTER the placeholder
          // (drop "before" that row). If placeholder is the last sibling, drop "after"
          // the row before it.
          const after = this.dragPlaceholder.nextElementSibling as HTMLElement | null;
          const before = this.dragPlaceholder.previousElementSibling as HTMLElement | null;
          this.removeDragPlaceholder();
          let targetId: string | undefined;
          let position: "before" | "after" = "before";
          if (after && after.classList.contains("stashpad-note")) {
            targetId = (after).dataset.id;
            position = "before";
          } else if (before && before.classList.contains("stashpad-note")) {
            targetId = (before).dataset.id;
            position = "after";
          }
          if (targetId) void this.host.reorderToTarget(sources, targetId, position);
        });
        this.dragPlaceholder.remove();
      }
      // Use text/plain — some Chromium versions don't initiate drag without a
      // standard MIME type set on dataTransfer.
      e.dataTransfer?.setData("text/plain", ids.join(","));
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        // Use the whole row as the drag image (not just the grip when that's the source).
        try { e.dataTransfer.setDragImage(row, 12, 12); } catch { /* ignore */ }
      }
    });
    row.addEventListener("dragend", () => {
      row.removeClass("is-dragging");
      // 0.294.0 (perf): a cancelled drag (Escape) lands here too — drop the
      // cache and any queued frame along with the indicator/placeholder.
      this.cancelPendingOver();
      this.clearDropIndicators();
      this.removeDragPlaceholder();
      this.rowCache = null;
      this.zoneAnchor = null;
      this.host.listEl?.removeClass("is-dragging-rows");
      this.dragSourceIds = null;
    });
    row.addEventListener("dragover", (e: DragEvent) => {
      if (!this.dragSourceIds) return;
      // preventDefault/dropEffect MUST stay synchronous on every event or the
      // browser rejects the drop; only the hit test + DOM work is throttled.
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      this.scheduleOver({ kind: "row", row, clientY: e.clientY });
    });
    row.addEventListener("dragleave", (e: DragEvent) => {
      // Only clear if we've actually left the row (not just moved over a child).
      const r = row.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
        row.removeClass("drop-into");
        if (this.dropIntoEl === row) this.dropIntoEl = null;
      }
    });
    row.addEventListener("drop", (e: DragEvent) => {
      if (!this.dragSourceIds) return;
      e.preventDefault();
      e.stopPropagation();
      this.cancelPendingOver();
      const sources = this.dragSourceIds.slice();
      this.dragSourceIds = null;
      // 0.496.0: the SAME latched bands the highlight used, so what you saw is
      // what you get. (Was a separate live-rect `dropZone`, which could
      // disagree by a zone once the placeholder had displaced the row.)
      const zone = this.dropZoneAtY(row, e.clientY);
      this.clearDropIndicators();
      this.removeDragPlaceholder();
      row.removeClass("is-dragging");
      if (zone === "drop-into") {
        void this.host.reorderToTarget(sources, node.id, "into");
      } else {
        void this.host.reorderToTarget(sources, node.id, zone === "drop-above" ? "before" : "after");
      }
    });
  }

  /** List-level drop handling for the gaps between/after rows (the per-row
   *  handlers cover drops directly onto a row). Lets the placeholder slide to
   *  a new gap as the cursor moves through empty list space, and resolves the
   *  final drop target from the placeholder's neighbours. */
  attachListDnD(list: HTMLElement): void {
    list.addEventListener("dragover", (e: DragEvent) => {
      if (!this.dragSourceIds) return;
      const t = e.target as HTMLElement | null;
      // If the cursor is over a row, the per-row handler decides (above/into/below).
      // BUT we still want to recompute when cursor is over the placeholder (so the
      // placeholder slides to a new gap as the user moves through the list).
      if (t && t.closest && t.closest(".stashpad-note")) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      // 0.294.0 (perf): the hit test (first row whose vertical midpoint is below
      // the cursor → drop before it; past every row → after the last) now runs
      // in processListOver, once per frame, off the cached geometry.
      this.scheduleOver({ kind: "list", clientY: e.clientY });
    });
    list.addEventListener("drop", (e: DragEvent) => {
      // Only handle if no nested target consumed it.
      if (!this.dragSourceIds) return;
      e.preventDefault();
      this.flushPendingOver();
      const sources = this.dragSourceIds.slice();
      this.dragSourceIds = null;
      if (!this.dragPlaceholder) return;
      const after = this.dragPlaceholder.nextElementSibling as HTMLElement | null;
      const before = this.dragPlaceholder.previousElementSibling as HTMLElement | null;
      this.removeDragPlaceholder();
      if (after && after.classList.contains("stashpad-note")) {
        const id = (after).dataset.id;
        if (id) void this.host.reorderToTarget(sources, id, "before");
      } else if (before && before.classList.contains("stashpad-note")) {
        const id = (before).dataset.id;
        if (id) void this.host.reorderToTarget(sources, id, "after");
      }
    });
  }

  private placePlaceholder(row: HTMLElement, where: "before" | "after"): void {
    if (!this.dragPlaceholder || !this.host.listEl) return;
    const sibling = where === "before" ? row : row.nextSibling;
    // Avoid redundant DOM moves (which would re-trigger animations).
    if (where === "before" && this.dragPlaceholder.nextSibling === row) return;
    if (where === "after" && this.dragPlaceholder.previousSibling === row) return;
    const wasMounted = !!this.dragPlaceholder.parentElement;
    this.host.listEl.insertBefore(this.dragPlaceholder, sibling);
    // 0.294.0 (perf): the insert/move shifts every row below it — the cached
    // geometry is now stale, so drop it and let the next event rebuild once.
    this.rowCache = null;
    // Always restore visibility — drop-into → drop-above transitions had been
    // leaving the placeholder at opacity 0 / height 0 from a previous animated remove.
    this.dragPlaceholder.setCssStyles({ opacity: "1" });
    if (!wasMounted) {
      this.dragPlaceholder.setCssStyles({ height: "0px" });
      // Force layout, then animate to full height.
      this.dragPlaceholder.getBoundingClientRect();
      this.dragPlaceholder.setCssStyles({ height: `${this.dragRowHeight}px` });
    } else {
      this.dragPlaceholder.setCssStyles({ height: `${this.dragRowHeight}px` });
    }
  }

  private removeDragPlaceholder(): void {
    if (!this.dragPlaceholder?.parentElement) return;
    const ph = this.dragPlaceholder;
    // Animate collapse, then remove. Keep a reference so a fast next-drag isn't
    // confused (we null out below regardless).
    ph.setCssStyles({ height: "0px", opacity: "0" });
    window.setTimeout(() => { if (ph.parentElement) ph.remove(); }, 150);
  }

  /** 0.496.0: the three-zone bands for the row the cursor is currently over,
   *  LATCHED in viewport coordinates when the cursor entered that row.
   *
   *  THIS IS THE FIX FOR "the green nest highlight never appears". The drop
   *  placeholder is a full-height item inserted INTO the list, and the dragged
   *  row stays in the flow (just dimmed) — so mounting the placeholder makes
   *  the list one row TALLER and shoves every row below it down by a whole row
   *  height. Hit-testing against the row's LIVE position then feeds the zone
   *  decision back into the layout it depends on:
   *
   *    cursor enters the row's top 30% ("insert above")
   *      → we mount the placeholder above the row
   *      → the row drops ~a full row height
   *      → the cursor is now above the row's top 30% again
   *      → still "insert above" … forever.
   *
   *  The row outruns the cursor, so `.drop-into` is never applied and a drop
   *  meant to nest silently reorders instead. Latching the bands on entry
   *  breaks the loop: our own placeholder can move the row, but it cannot move
   *  the bands, so walking the cursor down a row passes through all three zones
   *  exactly once.
   *
   *  Why it looked intermittent, and why it reproduced in one vault but not
   *  another: the size of the push depended on vertical slack. Before the
   *  `flex: 0 0 auto` fix in styles.css the placeholder was the only shrinkable
   *  item in the flex column, so on a list whose content already filled the
   *  pane it collapsed to its 4px borders — a ~10px push, which merely made
   *  the band narrow (measured: green reachable at 0.44–0.68 of the row instead
   *  of 0.30–0.70). Give the same 5-note folder a taller pane and the
   *  placeholder opened to its full 79px and the green highlight became
   *  reachable NOWHERE. Same notes, same code, different pane height.
   *
   *  Latched in VIEWPORT coordinates, and re-latched whenever the list's
   *  `scrollTop` moves, which is what makes this correct under Chromium's
   *  scroll anchoring. When the list is already scrollable, inserting content
   *  above the viewport bumps `scrollTop` to compensate and the row does NOT
   *  move on screen — so there is no push to correct for. Predicting the push
   *  arithmetically (placeholder height + row gap) got this backwards and broke
   *  the scrollable case; measuring the row's real position cannot. The
   *  `scrollTop` guard also keeps the bands tracking the row during drag
   *  auto-scroll, where the row really does move under a stationary cursor. */
  private zoneAnchor: { row: HTMLElement; top: number; height: number; scrollTop: number } | null = null;

  private anchorFor(row: HTMLElement, scrollTop: number): { top: number; height: number } {
    const a = this.zoneAnchor;
    if (a && a.row === row && a.scrollTop === scrollTop) return a;
    const rect = row.getBoundingClientRect();
    const next = { row, top: rect.top, height: rect.height, scrollTop };
    this.zoneAnchor = next;
    return next;
  }

  /** Three-zone hit test for drop position relative to a row's latched bands:
   *  top 30% → drop-above, middle 40% → drop-into, bottom 30% → drop-below.
   *
   *  One implementation, used for BOTH the dragover highlight and the drop
   *  itself (they used to be two near-identical methods, `dropZone` reading a
   *  live rect and `dropZoneAtY` reading the row cache). Sharing it is not just
   *  tidier: if the two disagreed by a zone, a drop could nest a note that the
   *  green highlight had said would be inserted above it. */
  private dropZoneAtY(row: HTMLElement, clientY: number): "drop-above" | "drop-into" | "drop-below" {
    const { top, height } = this.anchorFor(row, this.host.listEl?.scrollTop ?? 0);
    const y = clientY - top;
    if (y < height * 0.3) return "drop-above";
    if (y > height * 0.7) return "drop-below";
    return "drop-into";
  }

  /** 0.294.0 (perf): only the one element we actually marked gets cleared —
   *  no whole-list `querySelectorAll` per dragover. The full sweep is
   *  `clearAllDropIndicators`, run once at dragstart. */
  private clearDropIndicators(): void {
    if (this.dropIntoEl) {
      this.dropIntoEl.removeClass("drop-into");
      this.dropIntoEl = null;
    }
  }

  /** 0.496.0: drop a text selection that lives inside this list.
   *
   *  Scoped on purpose. A drag must not wipe a selection the user has somewhere
   *  else entirely — an open editor pane, another view, the composer — so this
   *  checks the selection's anchor is actually inside our list before clearing.
   *  A blanket `removeAllRanges()` would have been a silent data-loss-adjacent
   *  annoyance for anyone mid-edit in a split. */
  private clearStrayTextSelection(): void {
    const list = this.host.listEl;
    if (!list) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return;
    const anchor = sel.anchorNode;
    if (anchor && list.contains(anchor)) sel.removeAllRanges();
  }

  private clearAllDropIndicators(): void {
    if (!this.host.listEl) return;
    for (const el of Array.from(this.host.listEl.querySelectorAll(".drop-into"))) {
      (el as HTMLElement).removeClass("drop-into");
    }
  }
}
