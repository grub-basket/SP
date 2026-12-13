/** Text typed in a window that isn't the composer (edit / split, floating
 *  capture), kept as a draft while the window is open.
 *
 *  0.653.57 (review (m) r20 M2): quitting and reloading don't close tabs or
 *  windows, so an open one lost its text. Each keeps a copy as a draft when you
 *  pause, when Obsidian loses focus, and on quit; saving, sending or discarding
 *  takes the copy away again. 0.653.60 (round 22 M1): the floating capture
 *  window too, so this moved here from modals.ts. */

/** The draft that holds an open window's unsaved text. `id` is filled in (at
 *  once, not after the save) by the first keepOnClose. */
export interface KeptCopy { id?: string; quiet: boolean;
  /** What was last put in that draft. Other text there: somebody else's now. */
  wrote?: string }

/** Where the text goes. */
export interface KeepTarget {
  keepOnClose?: (text: string, copy?: KeptCopy) => void | Promise<void>;
  dropKept?: (id: string, text: string) => void;
}

/** One window's copy. */
export class KeptText {
  private copy: KeptCopy = { quiet: true };
  private text = "";
  /** `quiet`: the window stays open, so say nothing, and a save or discard
   *  takes the draft away again. Otherwise the draft stays. */
  async save(text: string, quiet: boolean, to: KeepTarget): Promise<void> {
    if (!to.keepOnClose || (quiet && text === this.text)) return;
    const copy = this.copy;
    copy.quiet = quiet;
    this.text = text;
    const done = to.keepOnClose(text, copy);
    if (!quiet) this.letGo(); // it stays
    await done;
  }
  drop(to: KeepTarget): void {
    if (this.copy.id) to.dropKept?.(this.copy.id, this.text);
    this.letGo();
  }
  has(id: string): boolean { return this.copy.id === id; }
  letGo(): void { this.copy = { quiet: true }; this.text = ""; }
}

/** A window with text in it. */
export interface TextWindow { keepText(quiet: boolean): Promise<void>; keeps(id: string): boolean; letGo(): void }
const open = new Set<TextWindow>();

/** On quit: every open window's text. */
export async function keepOpenTexts(): Promise<void> {
  await Promise.allSettled([...open].map((w) => w.keepText(true)));
}
/** 0.653.59 (review (m) r21 M1): a draft belongs to an open window or to a
 *  composer, never both: typing in one, or discarding it, took the other's text.
 *  Is it a window's? */
export const isOpenWindowsDraft = (id: string): boolean => [...open].some((w) => w.keeps(id));
/** A composer takes this draft over: the window starts another one. */
export function letGoOfDraft(id: string): void { for (const w of open) if (w.keeps(id)) w.letGo(); }

/** Keep `w`'s text while it's open: on a pause in typing in `host`, and when
 *  Obsidian loses focus, is hidden or reloads. Returns what stops it. */
export function watchText(w: TextWindow, host: HTMLElement): () => void {
  const doc = host.ownerDocument, win = doc.defaultView ?? window;
  let timer = 0;
  const keep = (): void => { win.clearTimeout(timer); void w.keepText(true); };
  const typed = (): void => { win.clearTimeout(timer); timer = win.setTimeout(keep, 4000); };
  const hidden = (): void => { if (doc.visibilityState === "hidden") keep(); };
  host.addEventListener("input", typed);
  win.addEventListener("blur", keep);
  win.addEventListener("beforeunload", keep);
  doc.addEventListener("visibilitychange", hidden);
  open.add(w);
  return () => {
    win.clearTimeout(timer);
    host.removeEventListener("input", typed);
    win.removeEventListener("blur", keep);
    win.removeEventListener("beforeunload", keep);
    doc.removeEventListener("visibilitychange", hidden);
    open.delete(w);
  };
}
