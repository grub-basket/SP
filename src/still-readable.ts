/** 0.678.2 (RL-4): one message for the canvases and bases that encrypting a note
 *  leaves as they are, since they're files of their own (ownDocumentsShown in
 *  stash-package.ts). Every path that encrypts notes reports here, so none can
 *  forget, and a run over many notes says it once. No Obsidian imports. */

/** Counts only: the message is kept in the notification history, and a name would
 *  tell what a locked note shows. "" for none. */
export function stillReadableLine(n: number): string {
  if (!n) return "";
  const what = n === 1
    ? "A canvas or base shown in an encrypted note is a file of its own, so it stays readable."
    : `${n} canvases or bases shown in encrypted notes are files of their own, so they stay readable.`;
  return `${what} To encrypt one with its note, keep it in an _attachments folder.`;
}

export class StillReadableNotice {
  private pending = new Set<string>();
  private told = new Set<string>();
  private timer: number | null = null;

  /** `later` / `cancel`: the window's timers. A run that keeps reporting puts the
   *  message off until it's quiet for `waitMs`. */
  constructor(
    private show: (message: string) => void,
    private later: (fn: () => void, ms: number) => number,
    private cancel: (id: number) => void,
    private waitMs = 4000, // longer than one note takes to lock, or a run says it twice
  ) {}

  /** Each file is told about once per session: notes lock again on a timer. */
  add(paths: readonly string[]): void {
    for (const p of paths) if (!this.told.has(p)) this.pending.add(p);
    if (!this.pending.size) return; // (a note with none still puts a waiting message off)
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = this.later(() => this.flush(), this.waitMs);
  }

  private flush(): void {
    this.timer = null;
    const n = this.pending.size;
    for (const p of this.pending) this.told.add(p);
    this.pending.clear();
    this.show(stillReadableLine(n));
  }

  /** The plugin is unloading. */
  stop(): void { if (this.timer !== null) this.cancel(this.timer); this.timer = null; }
}
