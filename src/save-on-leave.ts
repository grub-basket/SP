import { editedList, sameList } from "./live-list";

type TextField = HTMLInputElement | HTMLTextAreaElement;

/** Save a text field when the person is done with it: on leaving it or Enter
 *  (a new line in a text box), and not while typing: a half-typed name would be
 *  used meanwhile, in some fields to find or create a folder. Only looked at: not
 *  saved, so what another device changed while the page was open stays.
 *  `save` gets the text the field showed before. Returns "save it now".
 *  Enter that picks a suggestion never gets here (Obsidian stops it first). */
export function saveOnLeave(input: TextField, save: (was: string) => unknown): () => void {
  let shown = input.value;
  const commit = (): void => {
    if (typed === commit) typed = null;
    if (input.value === shown) return;
    void save(shown);
    shown = input.value;   // after save(), which may tidy the text or put the old one back
  };
  input.addEventListener("focus", () => { shown = input.value; });
  input.addEventListener("blur", commit);
  input.addEventListener("input", () => {
    // A window closed with the cursor in it sends no blur.
    if (typed !== commit) { saveTyped(); input.ownerDocument.defaultView?.addEventListener("pagehide", saveTyped, { once: true }); }
    typed = commit;
    // Picked from the suggestions after the focus already left.
    if (input.ownerDocument.activeElement !== input) commit();
  });
  if (input.tagName !== "TEXTAREA") {
    (input as HTMLInputElement).addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } });
  }
  return commit;
}

/** The same for a list typed as text. Only what the person added and removed is
 *  applied, to the list as it is now: another device may have changed it since
 *  the field was filled in. */
export function saveListOnLeave(input: TextField, list: {
  parse: (text: string) => string[];
  show: (items: readonly string[]) => string;
  now: () => readonly string[];
  save: (items: string[]) => unknown;
}): () => void {
  const { parse, show, now, save } = list;
  return saveOnLeave(input, (was) => save(editedList(parse(show(now())), parse(was), parse(input.value))));
}

/** The same for a setting that keeps the text itself. */
export function editedText(now: string, was: string, typedText: string, parse: (text: string) => string[]): string {
  return sameList(parse(now), parse(was)) ? typedText : editedList(parse(now), parse(was), parse(typedText)).join(", ");
}

/** A folder name that can be refused because of what another field holds. `paint`
 *  updates the line that says why; `saved` is told when this one is saved.
 *  Returns the look again for when that other field changed: a refused name
 *  that's fine now is saved. */
export function saveUsable<T extends { problem?: string }>(input: HTMLInputElement, read: (text: string) => T, paint: () => void, save: (value: T) => unknown, saved: () => void): () => void {
  let refused = false;
  const tryIt = (): unknown => {
    const value = read(input.value);
    refused = !!value.problem;
    if (refused) return;
    const done = save(value);
    saved();
    return done;
  };
  saveOnLeave(input, tryIt);
  return () => {
    if (!input.isConnected) return;   // a page that's gone
    paint();
    if (refused && !read(input.value).problem) tryIt();
  };
}

let typed: (() => void) | null = null;
/** Something is typed that isn't saved yet. */
export const isTyping = (): boolean => !!typed;
/** The settings close, Obsidian quits or goes to the background: save the field
 *  that's still being typed in. */
export function saveTyped(): void { typed?.(); }
