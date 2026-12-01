/** 0.623.0 — a secure folder's undo / redo history (secure folders step 4c).
 *
 *  The normal undo stack (`plugin.getUndoStack(folder)`) can't be used: it
 *  outlives a lock, and its entries put notes back by writing them as plain
 *  Markdown. This one belongs to the folder's SecureSession, so it lives in
 *  memory only and goes when the folder locks (decision Q7-A). Its entries
 *  call back into the session, which seals every write.
 *
 *  Capped by entry count and by the text it holds (an edit entry keeps the
 *  note's text before and after), so a long editing session can't grow
 *  without bound. Labels never carry a note's title or text: the "Undid …"
 *  notice is kept in the notification history, which is saved to disk.
 *
 *  An entry whose undo or redo fails (the note changed on another device, or
 *  was deleted) is thrown away rather than put back for another try: trying
 *  again would fail the same way, and the person is told why.
 *
 *  Pure (no `obsidian` import): scripts/tests/secure-history.test.ts. */

export interface SecureHistoryEntry {
  /** Shown as "Undid: <label>". Never a title or any note text. */
  label: string;
  /** What the entry holds in memory (UTF-16 bytes of any text it keeps). */
  bytes: number;
  undo(): Promise<void>;
  redo(): Promise<void>;
}

export class SecureHistory {
  private past: SecureHistoryEntry[] = [];
  private future: SecureHistoryEntry[] = [];
  private total = 0;
  /** An undo or redo is running: a second one waits its turn by being refused
   *  (pressing Mod+Z twice fast must not run two entries against one file). */
  private busy = false;
  /** Bumped by push and clear: an undo / redo that was running across one
   *  doesn't put its entry back. */
  private gen = 0;

  constructor(readonly maxEntries = 30, readonly maxBytes = 8 * 1024 * 1024) {}

  get canUndo(): boolean { return this.past.length > 0 && !this.busy; }
  get canRedo(): boolean { return this.future.length > 0 && !this.busy; }
  get bytes(): number { return this.total; }
  get size(): number { return this.past.length + this.future.length; }
  /** 0.623.1: the entry the next undo would run (a delete's Undo button
   *  checks it is still its own), or null. */
  get top(): SecureHistoryEntry | null { return this.past[this.past.length - 1] ?? null; }

  /** Add a new entry. Clears redo. An entry bigger than the whole byte cap
   *  isn't kept (returns false); otherwise the oldest entries go until the
   *  caps hold. */
  push(e: SecureHistoryEntry, opts: { keepRedo?: boolean } = {}): boolean {
    this.gen++;
    // keepRedo (0.623.4): an entry that RECOVERS from a failed undo / redo
    // (notes left in the trash) isn't a new change: other undone changes keep
    // their redo.
    if (!opts.keepRedo) {
      for (const f of this.future) this.total -= f.bytes;
      this.future = [];
    }
    if (e.bytes > this.maxBytes) return false;
    this.past.push(e);
    this.total += e.bytes;
    while (this.past.length > 1 && (this.past.length > this.maxEntries || this.total > this.maxBytes)) {
      const old = this.past.shift()!;
      this.total -= old.bytes;
    }
    return true;
  }

  /** Undo the newest entry. Resolves to its label, or null when there is
   *  nothing to undo (or one is already running). A failing entry is dropped
   *  and its error rethrown. */
  async undo(): Promise<string | null> {
    if (this.busy || !this.past.length) return null;
    const e = this.past.pop()!;
    // Out of the count while it runs (a clear() meanwhile zeroes the rest);
    // counted again only if it is put back.
    this.total -= e.bytes;
    this.busy = true;
    const gen = this.gen;
    try {
      await e.undo();
      // 0.623.2: cleared (lock) or a new change pushed meanwhile: the entry
      // isn't put back (its text must not outlive the lock, and a redo of it
      // would run after the newer change; blind review).
      if (this.gen === gen) { this.future.push(e); this.total += e.bytes; }
      return e.label;
    } finally {
      this.busy = false;
    }
  }

  /** Redo the entry undone last. Same rules as undo(). */
  async redo(): Promise<string | null> {
    if (this.busy || !this.future.length) return null;
    const e = this.future.pop()!;
    this.total -= e.bytes;
    this.busy = true;
    const gen = this.gen;
    try {
      await e.redo();
      if (this.gen === gen) { this.past.push(e); this.total += e.bytes; }
      return e.label;
    } finally {
      this.busy = false;
    }
  }

  clear(): void {
    this.gen++;
    this.past = [];
    this.future = [];
    this.total = 0;
  }
}
