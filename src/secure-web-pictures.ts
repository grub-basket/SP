/** 0.714.0 (RL-19): pictures from the web in a secure folder's notes. Showing a note
 *  fetches nothing: each web picture is a place with a "Load picture" button, and once
 *  loaded the note shows a copy kept in the folder, encrypted like its other files. The
 *  note's text stays as it was written.
 *
 *  Obsidian cleans a note's HTML (DOMPurify) in a document that loads nothing, and only
 *  then puts it on the page, where an `<img>` starts loading at once. While a secure note
 *  is drawn, `withoutWeb` (secure-web-pictures-ui.ts) has every element looked at there by
 *  `cutWeb`: as the browser read it, so it doesn't matter how the text spelled it.
 *
 *  A copy is a file of the note whose entry says where it came from (SecureFileRef.web).
 *  Several with the same address are its versions, and the latest is the one shown: a
 *  refresh only ever adds one. No `obsidian` import: the drawing is in secure-web-pictures-ui.ts. */
import type { SecureFileRef } from "./secure-file-format";

export interface WebPicture {
  url: string;
  alt: string;
  width?: number;
  /** Not a picture (a frame, a video): it's shown as a link. */
  link?: true;
}

/** On an element that stands for one of the pictures: which. */
export const PLACE = "data-stashpad-web-picture";

/** The address `value` fetches from when an element on the page at `base` has it: whole.
 *  Null: nothing on the web (the vault's own files, data in the note, no address at all). */
export function webAddress(value: string, base: string): string | null {
  const v = value.replace(/[\t\n\r]/g, "").replace(/^[\0-\x20]+/, "");
  let url: URL, page: URL;
  try { page = new URL(base); url = new URL(/^[\\/]{2}/.test(v) ? `https:${v}` : v, page); } catch { return null; }
  if (/^(?:app|capacitor|data|blob|about|javascript):$/.test(url.protocol)) return null;
  if (url.protocol === "file:" && !url.host) return null; // on this device; with a host it's a network share
  return url.protocol === page.protocol && url.host === page.host ? null : url.href;
}

/** Attributes that load what they name, on whatever element. (`href` also on all but links.) */
const LOADS = /^(?:src|srcset|imagesrcset|poster|background|data|lowsrc|dynsrc|(?:xlink:)?href)$/;
/** CSS that can load something. A backslash can spell any of it another way, and `<` starts a
 *  drawing (a callout's `--callout-icon`). */
export const CSS_LOADS = /[\\<]|(?:url|src|image|image-set|cross-fade)\s*\(/i;
/** A part of the same drawing: `url(#a)`. */
const CSS_OWN = /url\(\s*(["']?)#[^"'()\\]*\1\s*\)/gi;

/** On a formula, in place of Obsidian's class `math`: drawMath (secure-web-pictures-ui.ts)
 *  draws it. Its text can't tell whether it loads anything: `\U{5C}` spells a backslash, and
 *  a macro can come from another note. */
export const MATH = "stashpad-secure-math";
/** What Obsidian itself draws from an element's text once the note has been cleaned, some of
 *  it again each time it comes into view: by class, and the text with which that can load
 *  something. Such an element stays text. Looked up in Obsidian 1.15.1:
 *  - a diagram (lib/pele.min.js): a flowchart node's `@{ img: … }`, and math (`$$`) in its
 *    labels. It takes `%%{…}%%` out first, which can join up anything, so that isn't drawn
 *    either; nor is a spelled-out `$`. It drops `url()` and the like itself;
 *  - a base: `image()` and `html()` in a formula, the cover of a card. */
const DRAWN_LATER: readonly (readonly [string, RegExp])[] = [
  ["language-mermaid", /@[\s\S]*\{|\$[\s\S]*\$|%%\{|\\(?:[xu]|\r?\n)|[#&ﬂ][#°]*(?:0*36|x0*24|dollar)\b/i],
  ["language-base", /image|html|\\/i],
];

/** Written as a picture, Obsidian shows these as a player or a post. */
const VIDEO = /^https?:\/\/(?:www\.|m\.|mobile\.)?(?:youtube\.com|youtu\.be|twitter\.com|x\.com)\//;

/** The bit of an Element that cutWeb needs. */
export interface Cuttable {
  readonly tagName: string;
  readonly attributes: ArrayLike<{ readonly name: string; readonly value: string }>;
  readonly parentElement: Cuttable | null;
  readonly textContent: string | null;
  readonly childElementCount: number;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
}

/** Take out of `el` what would fetch from the web. A picture, frame, video or sound that
 *  is left with nothing gets a PLACE, and is added to `found`. */
export function cutWeb(el: Cuttable, base: string, found: WebPicture[]): void {
  const tag = el.tagName.toLowerCase();
  if (found.length === 0 || !(Number(el.getAttribute(PLACE)) < found.length)) el.removeAttribute(PLACE); // the note's own
  // (With elements in it, it isn't from Markdown, and what's left of its text after the
  // cleaning isn't known yet.)
  const kinds = (el.getAttribute("class") ?? "").split(/\s+/);
  const stays = DRAWN_LATER.filter(([kind, loads]) => kinds.includes(kind) && (el.childElementCount > 0 || loads.test(el.textContent ?? ""))).map(([kind]) => kind);
  if (stays.length || kinds.includes("math")) el.setAttribute("class", kinds.filter((k) => !stays.includes(k)).map((k) => (k === "math" ? MATH : k)).join(" "));
  // A callout's icon is drawn later too: a name, or a whole drawing as text.
  if (/[^\w-]/.test(el.getAttribute("data-callout-icon") ?? "")) el.removeAttribute("data-callout-icon");
  let url: string | null = null;
  for (const { name, value } of Array.from(el.attributes)) {
    const key = name.toLowerCase();
    if (LOADS.test(key)) {
      if (key.endsWith("href") && (tag === "a" || tag === "area")) continue;
      const web = (key.endsWith("srcset") ? value.split(/[\s,]+/) : [value]).map((v) => (v ? webAddress(v, base) : null)).find((u) => u !== null);
      if (!web) continue;
      el.removeAttribute(name);
      if (key === "src" || url === null) url = web;
    } else if (!/^(?:alt|title|aria-|data-|class$|id$)/.test(key) && CSS_LOADS.test(value.replace(CSS_OWN, ""))) el.removeAttribute(name);
  }
  if (url === null) return;
  const alt = (el.getAttribute("alt") ?? "").replace(/\s+/g, " ").trim(), width = Number(el.getAttribute("width"));
  if (tag === "img") {
    if (!el.getAttribute("src")) place(el, VIDEO.test(url) ? { url, alt, link: true } : { url, alt, ...(width > 0 ? { width } : {}) }, found);
    return;
  }
  if (kinds.includes("internal-embed")) { place(el, { url, alt, link: true }, found); return; }
  const whole = tag === "source" || tag === "track" ? el.parentElement : el;
  if (whole && /^(?:iframe|video|audio|object|embed)$/i.test(whole.tagName) && whole.getAttribute(PLACE) === null) place(whole, { url, alt, link: true }, found);
}
function place(el: Cuttable, p: WebPicture, found: WebPicture[]): void {
  el.setAttribute(PLACE, String(found.length));
  found.push(p);
}

/** Put `draw`'s elements where cutWeb took something out. Safe to call again. */
export function placeWebPictures(root: HTMLElement, pictures: readonly WebPicture[], draw: (p: WebPicture) => HTMLElement): void {
  root.querySelectorAll<HTMLElement>(`[${PLACE}]`).forEach((el) => {
    const p = pictures[Number(el.getAttribute(PLACE))];
    el.removeAttribute(PLACE);
    if (p) el.replaceWith(draw(p));
  });
}

/** When a copy was made the one that's shown; "" for a file that isn't a web picture's. */
const since = (f: SecureFileRef): string => (typeof f.web?.at === "string" ? f.web.at : "");
/** The address a file of a note was loaded from, or null. */
export const webSource = (f: SecureFileRef): string | null => (typeof f.web?.url === "string" && since(f) ? f.web.url : null);
/** When a copy was downloaded. */
export const loadedAt = (f: SecureFileRef): string => (typeof f.web?.got === "string" ? f.web.got : since(f));

/** The copies among a note's files of the picture at `url`: the last is the one shown. */
export function copiesOf(files: readonly SecureFileRef[] | undefined, url: string): SecureFileRef[] {
  return (files ?? []).filter((f) => webSource(f) === url).sort((a, b) => (since(a) < since(b) ? -1 : since(a) > since(b) ? 1 : a.id < b.id ? -1 : 1));
}

/** The kind of picture `data` is, by its first bytes: what a site says it is can be wrong,
 *  and a site that lost a picture often answers with a page. Null: not a picture. */
export function pictureType(data: Uint8Array): string | null {
  const ascii = (from: number, to: number): string => String.fromCharCode(...data.subarray(from, to));
  if (data[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (/^GIF8[79]a/.test(ascii(0, 6))) return "image/gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 8) === "ftyp" && /avi[fs]/.test(ascii(8, 32))) return "image/avif";
  if (ascii(0, 2) === "BM" && data.length > 26) return "image/bmp";
  if (data[0] === 0 && data[1] === 0 && data[2] === 1 && data[3] === 0) return "image/x-icon";
  const start = new TextDecoder().decode(data.subarray(0, 4096)).replace(/^﻿?\s*(?:<\?xml[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE\s+svg[^>]*>|\s+)*/i, "");
  return /^<svg[\s>]/i.test(start) ? "image/svg+xml" : null;
}

const ENDINGS: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp", "image/avif": "avif", "image/bmp": "bmp", "image/x-icon": "ico", "image/svg+xml": "svg" };
/** A file name for the picture from `url`. */
export function pictureName(url: string, type: string): string {
  let last = "";
  try { last = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? ""); } catch { /* no name in it */ }
  const base = last.replace(/\.[a-z0-9]{1,5}$/i, "").slice(0, 100) || "picture";
  return `${base}.${ENDINGS[type] ?? "img"}`;
}

/** The site of `url`, to say where a picture comes from. */
export function siteOf(url: string): string {
  try { return new URL(url).host.replace(/^www\./, ""); } catch { return "the web"; }
}
