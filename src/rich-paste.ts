import { htmlToMarkdown, type App } from "obsidian";
import { clipboardToMarkdownTable, isObsidianCopy, tableForCaret } from "./excel-paste";
import { leavesPictures, pastedFiles, plainForCode, withoutPictures } from "./clipboard-kind";
import { editText } from "./edit-text";
import { endsInCode, withoutWebPictures } from "./md-text";
import { notify } from "./notify";

/** Formatting tags whose presence means the HTML clipboard flavor carries
 *  something worth converting (bold/links/headings/lists/etc.). If none are
 *  present the paste is effectively plain text and we let the native
 *  plain-text paste run — converting plain text through htmlToMarkdown would
 *  needlessly escape characters like `*`, `_`, `#`. 0.664.4 (review lows L128):
 *  not `<br>`: the plain text has those line breaks, and a code editor's copy,
 *  which is all spans and breaks, lost its indents. */
const FORMATTING_TAGS = "a, strong, b, em, i, u, s, del, mark, h1, h2, h3, h4, h5, h6, ul, ol, li, code, pre, blockquote, img, table, thead, tbody, tr, td, th, hr";

/** Convert a clipboard's rich (text/html) flavor to Markdown so formatting
 *  copied from a chat, web page, or document survives a paste into one of
 *  Stashpad's plain <textarea> surfaces.
 *
 *  Returns null (→ caller lets the native plain-text paste through) when:
 *   - there's no text/html flavor,
 *   - Obsidian's "Auto convert HTML" is off (0.664.4, review lows L142),
 *   - it was copied from Obsidian's own editor (text/plain is the Markdown),
 *   - the HTML has no real formatting (see FORMATTING_TAGS),
 *   - conversion fails or yields nothing,
 *   - the result collapses to exactly the plain-text flavor (no gain).
 *
 *  An app that copies Markdown itself (text/markdown) gets that pasted as it is.
 *
 *  Note: spreadsheet/table-only pastes are handled earlier by
 *  clipboardToMarkdownTable (excel-paste.ts); this covers general rich text.
 *  The composer (view.ts) calls this itself; the edit window and secure folders
 *  go through pasteTextInto below: keep the two in sync. `noPictures`: see
 *  withoutPictures. Nothing is written anywhere (secure folders rely on it). */
export function richClipboardToMarkdown(data: DataTransfer, app: App, noPictures = false): string | null {
  const html = data.getData("text/html");
  if (!html || isObsidianCopy(data)) return null;
  if ((app.vault as { getConfig?: (k: string) => unknown }).getConfig?.("autoConvertHtml") === false) return null;
  try {
    const { body } = withoutPictures(html, noPictures);
    if (!body.querySelector(FORMATTING_TAGS)) return null;
    const own = noPictures ? "" : data.getData("text/markdown"); // it can hold pictures too
    if (own?.trim()) return own;
    const md = htmlToMarkdown(body).trim();
    if (!md) return null;
    const plain = (data.getData("text/plain") ?? "").trim();
    if (md === plain) return null;
    return md;
  } catch {
    return null;
  }
}

/** 0.697.1 (blind review): say so when pictures copied with the text stay behind.
 *  Not for Obsidian's own copies: their Markdown is pasted, pictures included. */
export function tellLeftPictures(data: DataTransfer, noPictures = false, left = false): void {
  if (left || (leavesPictures(data, noPictures) && !isObsidianCopy(data))) notify("Pictures in the copied text weren't pasted. Copy them one at a time.");
}

/** 0.712.2: with the backticks around it, pasted text can end code it's pasted into, or
 *  its own, and a web picture in it would be shown. Then both go in as plain text. */
function noneLoads(before: string, text: string, after: string): string {
  const loads = (s: string): number => withoutWebPictures(s).length - s.length; // each one made plain is longer
  return loads(before + text + after) > loads(before + after) ? withoutWebPictures(text.replace(/`/g, "\\`")) : text;
}

/** Paste the clipboard's words into `ta` at the caret: a spreadsheet's cells as a
 *  table, formatted text as Markdown, and inside code the plain text. False: the caller does the
 *  rest (the files, or the browser's own plain paste). Shared by the edit window and secure folders. */
export function pasteTextInto(ta: HTMLTextAreaElement, data: DataTransfer, app: App, noPictures = false): boolean {
  const start = ta.selectionStart ?? ta.value.length, end = ta.selectionEnd ?? ta.value.length;
  if (data.getData("text/html") && endsInCode(ta.value.slice(0, start), ta.value.slice(end))) {
    let plain = plainForCode(data);
    if (plain && noPictures) plain = noneLoads(ta.value.slice(0, start), plain, ta.value.slice(end));
    if (plain) editText(ta, start, end, plain, start + plain.length);
    return !!plain;
  }
  const table = clipboardToMarkdownTable(data), files = pastedFiles(data).length > 0;
  let text = table ? tableForCaret(ta.value, start, end, table)
    : files ? null : richClipboardToMarkdown(data, app, noPictures);
  let left = false;
  if (noPictures && text) text = withoutWebPictures(text);
  else if (noPictures && !files && data.getData("text/html") && !isObsidianCopy(data)) {
    // Copied from a page or an app: its plain text can be a picture as well (or hold
    // a picture's description that is). Obsidian's own copies go in as they are.
    const plain = data.getData("text/plain").replace(/\r\n/g, "\n"), safe = withoutWebPictures(plain);
    if (safe !== plain) { text = safe; left = true; }
  }
  tellLeftPictures(data, noPictures, left);
  if (!text) return false;
  if (noPictures) text = noneLoads(ta.value.slice(0, start), text, ta.value.slice(end));
  editText(ta, start, end, text, start + text.length);
  return true;
}
