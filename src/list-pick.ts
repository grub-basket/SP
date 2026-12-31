import type { StashpadId } from "./types";

/** 0.691.8: what is picked in one list. Exactly one of these is true:
 *
 *  - nothing is picked;
 *  - one or more ROWS are picked (one of them carries the cursor ring);
 *  - the cursor ring is on a row that isn't selected (what is left when a
 *    command used up the selection);
 *  - the HEADING is picked: the note the list is inside, drawn at the top.
 *
 *  `ids`, `cursorIdx`, `headingId`, `first` and `last` are only ever read from
 *  outside; every change goes through one of the methods, which sets all of them
 *  together. They used to be separate fields of the view that each caller set by
 *  hand, and whenever two of them disagreed a command went to a note that wasn't
 *  highlighted, usually the one the list was inside, with everything under it.
 *
 *  A pick is always something the list SHOWS: `setRows` is told what is on
 *  screen at every redraw and lets go of anything that isn't there, whatever the
 *  reason it went (a filter, a sync, another tab, a move, an undo).
 *
 *  No Obsidian and no DOM in here: the unit tests drive it directly. */
export class ListPick {
  private rows: readonly StashpadId[] = [];
  private at = new Map<StashpadId, number>();
  /** Which list the rows belong to (folder, note, context view). */
  private level = "";
  private picked = new Set<StashpadId>();
  private cursorId: StashpadId | null = null;
  private heading: StashpadId | null = null;
  private firstId: StashpadId | null = null;
  private lastId: StashpadId | null = null;
  /** Row number of the last pick, while nothing is picked: the arrow keys go on
   *  from there. -1: nowhere. */
  private place = -1;
  /** The note whose pick ended because it left the list. Picked again if it
   *  comes back before anything else is picked (a new note can drop out of the
   *  list for a moment while Obsidian reads its file). */
  private lost: StashpadId | null = null;
  private aimed: StashpadId | null = null;

  /** Everything picked, the heading included. */
  get ids(): ReadonlySet<StashpadId> { return this.picked; }
  /** The row with the cursor ring, -1 when there is none. */
  get cursorIdx(): number { return this.cursorId === null ? -1 : this.at.get(this.cursorId) ?? -1; }
  get headingId(): StashpadId | null { return this.heading; }
  /** Where the selection started: what Escape and Shift+arrow go by. */
  get first(): StashpadId | null { return this.firstId; }
  /** The last note picked; still known after the pick has ended. */
  get last(): StashpadId | null { return this.lastId; }
  get nothing(): boolean { return this.cursorId === null && this.heading === null && !this.picked.size; }

  /** The picked rows, top to bottom. */
  get rowIds(): StashpadId[] {
    if (this.heading !== null) return [];
    if (!this.picked.size) return this.cursorIdx >= 0 ? [this.cursorId!] : [];
    return [...this.picked].filter((id) => this.at.has(id)).sort((a, b) => this.at.get(a)! - this.at.get(b)!);
  }

  // --- the one setter; everything below ends here

  private set(next: { ids?: Iterable<StashpadId>; cursor?: StashpadId | null; heading?: StashpadId | null; first?: StashpadId | null; last?: StashpadId | null; place?: number }): void {
    this.picked = new Set(next.ids ?? []);
    this.cursorId = next.cursor ?? null;
    this.heading = next.heading ?? null;
    this.firstId = next.first ?? null;
    if (next.last !== undefined) this.lastId = next.last;
    this.place = next.place ?? -1;
    this.lost = null;
    this.aimed = null;
  }

  // --- picking

  /** Nothing is picked. The arrow keys go on from where the cursor was. */
  none(): void { this.set({ place: this.cursorIdx >= 0 ? this.cursorIdx : this.place }); }
  /** These notes are leaving the list: let go, if one of them was picked. */
  release(...ids: StashpadId[]): void { if (ids.some((id) => this.picked.has(id) || this.cursorId === id)) this.none(); }
  /** Nothing is picked and nothing is remembered: another folder. */
  reset(): void { this.set({ last: null }); }
  /** Exactly these rows (they may be rows of a list that is about to be drawn). */
  only(ids: readonly StashpadId[], cursor: StashpadId | undefined = ids[0], last: StashpadId | undefined = cursor): void {
    if (!ids.length) { this.none(); return; }
    this.set({ ids, cursor, first: ids[0], last });
  }
  /** These notes, as soon as the list shows them: the ones on screen now, or
   *  else nothing (or still the heading) until the first one turns up. */
  whenShown(ids: readonly StashpadId[]): void {
    const here = ids.filter((id) => this.at.has(id));
    if (here.length) { this.only(here); return; }
    // A copy of the open note lands next to it, not in here: its heading stays.
    if (this.heading === null) this.none();
    this.lost = ids[0] ?? null;
  }
  /** The heading, alone: a range of a note and its own children makes no sense
   *  to move, delete or copy. */
  onHeading(id: StashpadId): void { this.set({ ids: [id], heading: id, first: id, last: id }); }
  /** The selection is used up; the cursor stays where it is. */
  unselect(): void { if (this.heading === null) this.set({ cursor: this.cursorId, place: this.place }); }
  /** The picked notes were deleted, archived or the like: the ring goes to the
   *  row that takes their place, so the key can be pressed again. (They can have
   *  left the list, and the pick with them, before the command was done.) Notes
   *  that weren't the picked ones (a menu elsewhere) change nothing here. */
  moveOn(done: readonly { id: StashpadId }[]): void {
    const ids = new Set(done.map((n) => n.id));
    if (!this.nothing) { if ([...this.picked].some((id) => ids.has(id))) this.unselect(); }
    else if (this.lost !== null && ids.has(this.lost) && this.place >= 0 && this.rows.length) this.set({ cursor: this.rows[Math.min(this.place, this.rows.length - 1)] });
  }
  /** Escape: several selected go back to the one it started from. */
  collapse(): void {
    const to = this.firstId ?? this.picked.values().next().value as string | undefined;
    if (this.heading === null && to !== undefined) this.only([to]);
  }
  /** Shift+arrow onto row `idx`: everything from the first one picked to there. */
  extendTo(idx: number): void {
    const start = this.firstId ?? this.cursorId; // only the ring: from there
    const from = start === null ? undefined : this.at.get(start);
    if (from === undefined) { this.only([this.rows[idx]]); return; }
    this.set({ ids: this.between(from, idx), cursor: this.rows[idx], first: start, last: this.rows[idx] });
  }
  /** Shift+click on row `idx`: adds everything from the last one picked to
   *  there. False when there is none to start from. */
  rangeTo(idx: number): boolean {
    if (this.heading !== null || this.lastId === null) return false;
    const from = this.at.get(this.lastId), here = this.rows[idx];
    this.set({ ids: [...this.picked, ...(from === undefined ? [here] : this.between(from, idx))], cursor: here, first: this.picked.size ? this.firstId : this.lastId, last: here });
    return true;
  }
  /** The cursor onto one of the picked notes; they all stay picked. */
  point(id: StashpadId): void { if (this.heading === null && this.picked.has(id) && this.at.has(id)) this.set({ ids: this.picked, cursor: id, first: this.firstId, last: id }); }
  /** Mod+click, or a tap in select mode: adds the row, or takes it out. The
   *  cursor never stays on a row that was taken out. */
  toggle(id: StashpadId): void {
    const ids = this.heading === null ? new Set(this.picked) : new Set<StashpadId>();
    if (!ids.delete(id)) {
      this.set({ ids: ids.add(id), cursor: id, first: ids.size > 1 ? this.firstId : id, last: id });
      return;
    }
    if (!ids.size) { this.set({ last: null, place: this.at.get(id) ?? -1 }); return; }
    const last = this.lastId !== null && ids.has(this.lastId) ? this.lastId : [...ids][ids.size - 1];
    this.set({ ids, cursor: last, first: this.firstId !== null && ids.has(this.firstId) ? this.firstId : null, last });
  }
  private between(a: number, b: number): StashpadId[] { return this.rows.slice(Math.min(a, b), Math.max(a, b) + 1); }

  /** Where an arrow key goes (`hasHeading`: the list draws one). */
  step(dir: 1 | -1, hasHeading: boolean): number | "heading" | null {
    const last = this.rows.length - 1;
    if (last < 0) return hasHeading ? "heading" : null;
    const wrap = dir > 0 ? 0 : last;
    if (this.heading !== null) return wrap;
    let to: number;
    if (this.cursorIdx >= 0) to = this.cursorIdx + dir;
    else if (this.place >= 0) to = dir > 0 ? Math.min(this.place, last) : Math.min(this.place, last + 1) - 1;
    else to = dir > 0 ? 0 : -1;
    return to >= 0 && to <= last ? to : hasHeading ? "heading" : wrap;
  }

  // --- the list was redrawn

  /** These rows are on screen now, and `heading` (null: none is drawn). Whatever
   *  was picked and isn't there any more is let go. True when the pick changed. */
  setRows(rows: readonly StashpadId[], level: string, heading: StashpadId | null): boolean {
    const same = level === this.level, was = same ? this.cursorIdx : -1;
    this.rows = rows; this.level = level;
    this.at = new Map(rows.map((id, i) => [id, i]));
    if (!same) { this.place = -1; this.lost = null; }
    if (this.lastId !== null && !this.at.has(this.lastId) && this.lastId !== heading) this.lastId = null;
    if (this.nothing || this.heading === heading && heading !== null) {
      if (this.lost === null) return false;
      if (this.at.has(this.lost)) { this.only([this.lost]); return true; }
      if (this.lost !== heading || this.heading !== null) return false;
      this.onHeading(heading); return true;
    }
    if (this.heading !== null) {
      const gone = same ? this.heading : null;
      this.set({}); this.lost = gone; return true;
    }
    const kept = [...this.picked].filter((id) => this.at.has(id));
    const cursorHere = this.cursorId !== null && this.at.has(this.cursorId);
    if (kept.length === this.picked.size && cursorHere) return false;
    if (kept.length) {
      const first = this.firstId !== null && this.at.has(this.firstId) ? this.firstId : null;
      this.set({ ids: kept, cursor: cursorHere ? this.cursorId : rows.find((id) => kept.includes(id)), first });
      return true;
    }
    // Only a cursor, and its note went: the one that took its place has it now,
    // and shows it. A note that was SELECTED leaves nothing picked: the user
    // chose that one, not the next.
    if (!this.picked.size && was >= 0 && rows.length) {
      this.set({ cursor: rows[Math.min(was, rows.length - 1)] });
      return true;
    }
    const lost = same ? this.cursorId : null;
    this.set({ place: was >= 0 ? was : this.place });
    this.lost = lost;
    return true;
  }

  // --- a menu on a note that isn't in the list

  /** The preview window and the detail panel have a menu too, on a note this
   *  list may not show. The command its item starts acts on that note; the pick
   *  stays as it is, and the aim ends when the click has been handled. */
  aim(id: StashpadId): void { this.aimed = id; queueMicrotask(() => { if (this.aimed === id) this.aimed = null; }); }
  get aimedAt(): StashpadId | null { return this.aimed; }

  /** The pick as it is now; call the result to put it back. */
  keep(): () => void {
    const s = { ids: [...this.picked], cursor: this.cursorId, heading: this.heading, first: this.firstId, last: this.lastId, place: this.place };
    return () => this.set(s);
  }
}
