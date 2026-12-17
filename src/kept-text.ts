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
  /** Resolves to whether it was still that text, and went. */
  dropKept?: (id: string, text: string) => void | boolean;
  /** What else goes along with the text (a picked reply): changed, it's kept again. */
  along?: unknown;
}

/** One window's copy. */
export class KeptText {
  private copy: KeptCopy = { quiet: true };
  private text = "";
  private along: unknown = undefined;
  /** `quiet`: the window stays open, so say nothing, and a save or discard
   *  takes the draft away again. Otherwise the draft stays. Returns the copy. */
  async save(text: string, quiet: boolean, to: KeepTarget): Promise<KeptCopy | undefined> {
    if (!to.keepOnClose || (quiet && text === this.text && to.along === this.along)) return undefined;
    const copy = this.copy;
    copy.quiet = quiet;
    this.text = text;
    this.along = to.along;
    const done = to.keepOnClose(text, copy);
    if (!quiet) this.letGo(); // it stays
    await done;
    return copy;
  }
  /** 0.673.1 (review lows): a send is writing this copy's text, and its window
   *  may close or move on meanwhile. The copy stays the send's until it's over
   *  (call what this returns): a composer that took it over lost its draft when
   *  the send then dropped the copy. */
  hold(): () => void { settling.add(this); return () => settling.delete(this); }
  drop(to: KeepTarget): void {
    if (this.copy.id) to.dropKept?.(this.copy.id, this.text);
    this.letGo();
  }
  has(id: string): boolean { return this.copy.id === id; }
  letGo(): void { this.copy = { quiet: true }; this.text = ""; this.along = undefined; }
}

/** 0.656.0: what stays in a box once `sent` (its text when the save started) was
 *  written and it now holds `now`: what was typed during the save, after the sent
 *  text or (0.664.0, review lows L325) on its own in front of it. Text changed in
 *  the middle meanwhile can't be told apart, so all of it stays. */
export function leftAfterSend(sent: string, now: string): string {
  if (now === sent) return "";
  if (now.startsWith(sent)) return now.slice(sent.length).replace(/^\s+/, "");
  // "un" typed in front of "happy" changed the word: only text set apart by a
  // space or a new line is something else.
  const front = sent && now.endsWith(sent) ? now.slice(0, -sent.length) : "";
  return /\s$/.test(front) ? front.trimEnd() : now;
}

/** 0.656.0: a box's own text while `inFlight` (null: nothing) is being written:
 *  that part is the save's to keep, closing keeps only the rest. Text in front of
 *  it keeps all of it: should the save fail, that's one draft, in its order. */
export function ownText(inFlight: string | null, now: string): string {
  return (inFlight !== null && now.startsWith(inFlight) ? now.slice(inFlight.length) : now).trim();
}

/** 0.664.0 (review lows L76, L323): `text` with its links to files that were
 *  moved (`moves`: old path → new path) pointing at where they are now. Matches
 *  whole paths: `a.png` isn't `a.png.bak`. */
export function relinkMoved(text: string, moves: ReadonlyMap<string, string>): string {
  let out = text;
  for (const [from, to] of moves) out = out.split(`[[${from}]]`).join(`[[${to}]]`).split(`[[${from}|`).join(`[[${to}|`);
  return out;
}

/** A window with text in it. */
export interface TextWindow { keepText(quiet: boolean): Promise<void>; keeps(id: string): boolean; letGo(): void }
const open = new Set<TextWindow>();
/** Copies whose send is still running (KeptText.hold). */
const settling = new Set<KeptText>();

/** On quit: every open window's text. */
export async function keepOpenTexts(): Promise<void> {
  await Promise.allSettled([...open].map((w) => w.keepText(true)));
}
/** 0.653.59 (review (m) r21 M1): a draft belongs to an open window or to a
 *  composer, never both: typing in one, or discarding it, took the other's text.
 *  Is it a window's? */
export const isOpenWindowsDraft = (id: string): boolean => [...open].some((w) => w.keeps(id)) || [...settling].some((k) => k.has(id));
/** A composer takes this draft over: the window starts another one. */
export function letGoOfDraft(id: string): void {
  for (const w of open) if (w.keeps(id)) w.letGo();
  for (const k of settling) if (k.has(id)) k.letGo();
}

/** Keep `w`'s text while it's open: on a pause in typing in `host`, and when
 *  Obsidian loses focus, is hidden or reloads. Returns what stops it. */
export function watchText(w: TextWindow, host: HTMLElement): () => void {
  let off = listen(w, host);
  // 0.691.2 (review lows): the tab moved to another window: the old one's blur
  // and reload say nothing about this text any more.
  const unmove = host.onWindowMigrated?.(() => { off(); off = listen(w, host); void w.keepText(true); });
  open.add(w);
  return () => { off(); unmove?.(); open.delete(w); };
}
function listen(w: TextWindow, host: HTMLElement): () => void {
  const doc = host.ownerDocument, win = doc.defaultView ?? window;
  let timer = 0;
  const keep = (): void => { win.clearTimeout(timer); void w.keepText(true); };
  const typed = (): void => { win.clearTimeout(timer); timer = win.setTimeout(keep, 4000); };
  const hidden = (): void => { if (doc.visibilityState === "hidden") keep(); };
  host.addEventListener("input", typed);
  win.addEventListener("blur", keep);
  win.addEventListener("beforeunload", keep);
  doc.addEventListener("visibilitychange", hidden);
  return () => {
    win.clearTimeout(timer);
    host.removeEventListener("input", typed);
    win.removeEventListener("blur", keep);
    win.removeEventListener("beforeunload", keep);
    doc.removeEventListener("visibilitychange", hidden);
  };
}
