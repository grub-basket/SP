/** Does a paste or drop mean its words or its picture? Shared by the composer, the
 *  edit window and secure folders, so they all choose alike. No Obsidian imports.
 *
 *  Word, Excel, PowerPoint and OneNote put a picture of the copied text next to the
 *  text itself. A picture copied in a browser comes with HTML too, but that is only
 *  its <img>. A screenshot, or a file copied in Finder or Explorer, has no HTML. */

/** 0.631.0 (blind review): the words are meant: the HTML has words of its own, and
 *  there is plain text as well (a picture's address, with an HTML of only the <img>,
 *  is still a picture). */
export function transferIsRichText(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  if (!Array.from(dt.types ?? []).includes("text/html")) return false;
  let text = "", html = "";
  try { text = dt.getData("text/plain") ?? ""; html = dt.getData("text/html") ?? ""; } catch { return false; }
  return text.trim() !== "" && htmlHasWords(html);
}

/** The clipboard's HTML as a document of its own: nothing in it runs or loads.
 *  0.697.2 (blind review): tags were looked for in the string, and an apostrophe in
 *  the text or a comment hid the ones after it. */
const parse = (html: string): HTMLElement => new DOMParser().parseFromString(html, "text/html").body;

/** Whether HTML has any text of its own (an <img> alone has none). */
function htmlHasWords(html: string): boolean {
  const body = parse(html);
  body.querySelectorAll("script, style, title").forEach((el) => el.remove());
  return (body.textContent ?? "").trim() !== "";
}

/** The words of HTML with its lines, but none of its formatting. */
function wordsOf(html: string): string {
  const body = parse(html);
  body.querySelectorAll("script, style, title").forEach((el) => el.remove());
  body.querySelectorAll("br").forEach((el) => el.replaceWith("\n"));
  body.querySelectorAll("p, div, li, tr, pre, blockquote, h1, h2, h3, h4, h5, h6").forEach((el) => el.after("\n"));
  return (body.textContent ?? "").replace(/^\n+|\n+$/g, "");
}

/** 0.712.0: what formatted text pastes as inside code, where Markdown would be read
 *  as it's written: the plain text as it is. Without any, the words of the HTML.
 *  Null: nothing with formatting, or it's about a picture or a file. */
export function plainForCode(data: DataTransfer): string | null {
  const html = data.getData("text/html");
  if (!html || pastedFiles(data).length) return null;
  return data.getData("text/plain").replace(/\r\n/g, "\n") || wordsOf(html) || null;
}

/** The files a paste into a text box is about; none when it's about its words.
 *  Some systems list a screenshot only among the items, not the files. */
export function pastedFiles(data: DataTransfer): File[] {
  if (transferIsRichText(data)) return [];
  const files = Array.from(data.files ?? []);
  if (files.length) return files;
  return Array.from(data.items ?? []).filter((it) => it.kind === "file").map((it) => it.getAsFile()).filter((f): f is File => !!f);
}

/** `html` without the pictures it only points to on the disk of the app it came
 *  from (Word's temporary folder): as links they'd be broken, and show the path.
 *  With `all` (secure folders), without the rest too: a picture linked from the web
 *  is downloaded when the note is shown. Its description stays, as in plain text,
 *  unless it could be read as markup itself. `left`: some were taken out. */
export function withoutPictures(html: string, all = false): { body: HTMLElement; left: boolean } {
  const body = parse(html);
  let left = false;
  body.querySelectorAll("img").forEach((img) => {
    const local = /^\s*file:/i.test(img.getAttribute("src") ?? "");
    if (!local && !all) return;
    left = true;
    const alt = local ? "" : (img.getAttribute("alt") ?? "");
    img.replaceWith(/[<>[\]`]/.test(alt) ? "" : alt);
  });
  return { body, left };
}

/** Whether pasting the words leaves pictures behind that were copied with them. */
export const leavesPictures = (data: DataTransfer, all = false): boolean =>
  transferIsRichText(data) && withoutPictures(data.getData("text/html"), all).left;
