/** Replace [from, to) of a text box with `text`, select [selStart, selEnd), and
 *  fire one `input` event, like every edit Stashpad makes in a box the user types
 *  in (0.664.4, review lows L62). Setting `value` empties the browser's own undo
 *  history, so one auto-closed bracket or paste took away Mod+Z for everything
 *  typed before it. This goes in as an edit that can be undone; a box without
 *  focus, or a browser that refuses, still gets its text the plain way. */
export function editText(ta: HTMLTextAreaElement, from: number, to: number, text: string, selStart: number, selEnd = selStart): void {
  const want = ta.value.slice(0, from) + text + ta.value.slice(to);
  const doc = ta.ownerDocument;
  if (ta.value !== want && doc?.activeElement === ta && typeof doc.execCommand === "function") {
    // Its own events are held back: the listeners get the one below, once the
    // caret is where it belongs.
    const hold = (e: Event): void => e.stopImmediatePropagation();
    const win = doc.defaultView ?? window;
    win.addEventListener("beforeinput", hold, true);
    win.addEventListener("input", hold, true);
    try {
      ta.setSelectionRange(from, to);
      doc.execCommand(text ? "insertText" : "delete", false, text);
    } catch { /* set below */ }
    finally {
      win.removeEventListener("beforeinput", hold, true);
      win.removeEventListener("input", hold, true);
    }
  }
  if (ta.value !== want) ta.value = want;
  try { ta.setSelectionRange(selStart, selEnd); } catch { /* not on screen any more */ }
  ta.dispatchEvent(new Event("input", { bubbles: true }));
}
