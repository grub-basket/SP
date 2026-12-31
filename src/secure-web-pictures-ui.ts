/** 0.714.0 (RL-19): what a web picture in a secure note looks like, and what its buttons
 *  do (the rules are at the top of secure-web-pictures.ts). One per secure tab. */
import { finishRenderMath, loadMathJax, Menu, Modal, moment, renderMath, sanitizeHTMLToDom, setIcon, type App } from "obsidian";
import { getFromWeb } from "./link-preview/fetch";
import { notify } from "./notify";
import { SECURE_FILE_MAX_BYTES, type SecureFileRef } from "./secure-file-format";
import { SecureFileViewer, secureFileSize, type SecurePreviews } from "./secure-files-ui";
import type { SecureSession } from "./secure-session";
import { copiesOf, CSS_LOADS, cutWeb, loadedAt, MATH, pictureName, pictureType, siteOf, type WebPicture } from "./secure-web-pictures";

/** Obsidian's HTML cleaner, which it shares with plugins as `window.DOMPurify`. */
interface Cleaner {
  addHook(when: "afterSanitizeAttributes", look: (el: Element) => void): void;
  removeHook(when: "afterSanitizeAttributes", look: (el: Element) => void): unknown;
}

/** Do `render` (it draws a note with MarkdownRenderer) with everything that fetches from
 *  the web taken out of the note before it's on the page (secure-web-pictures.ts). What was
 *  taken out is in `found`. False: that can't be done here, and nothing was drawn. */
export function withoutWeb(render: () => Promise<void>, found: WebPicture[]): boolean {
  const cleaner = (window as unknown as { DOMPurify?: Cleaner }).DOMPurify;
  if (!cleaner?.addHook || !cleaner.removeHook) return false;
  let into: WebPicture[] = [], looked = 0;
  const look = (el: Element): void => { looked++; cutWeb(el, document.baseURI, into); };
  const stop = (): void => { cleaner.removeHook("afterSanitizeAttributes", look); };
  cleaner.addHook("afterSanitizeAttributes", look);
  let done: Promise<void>;
  try {
    // Does it work in this Obsidian? On something that loads nothing either way.
    const test = sanitizeHTMLToDom("<span background=\"https://stashpad.invalid/\"></span>");
    if (!looked || test.querySelector("[background]")) { stop(); return false; }
    into = found; looked = 0;
    done = render();
  } catch (e) { stop(); throw e; }
  // Obsidian cleans a note at once, before `render` has its promise: other notes that are
  // drawn later aren't looked at. Should that change, look until it's done.
  if (looked) stop(); else void done.then(stop, stop);
  done.catch((e: unknown) => { console.warn("[Stashpad] a secure note wasn't drawn", (e as Error)?.name); });
  return true;
}

type Filter = (safe: unknown, value: string) => unknown;
/** MathJax's filters, once seen to be used (a macro in a note can spoil the trial later). */
let trusted: object | null = null;

/** `tex` drawn with nothing in it that loads (and no links), or null: that can't be done
 *  here, or not without what it loads. MathJax gives every address and style to a filter
 *  when it has worked the formula out, so however it was written. Obsidian's lets web
 *  addresses through: ours is used for this one only. */
function mathWithoutWeb(tex: string, block: boolean): HTMLElement | null {
  const filters = (window as unknown as { MathJax?: { startup?: { document?: { safe?: { filterMethods?: Record<string, Filter> } } } } })
    .MathJax?.startup?.document?.safe?.filterMethods;
  const { filterURL, filterStyles } = filters ?? {};
  if (!filters || !filterURL || !filterStyles) return null;
  const used = new Set<string>();
  filters.filterURL = () => { used.add("url"); return null; };
  filters.filterStyles = (safe, value) => { used.add("style"); const v = filterStyles.call(filters, safe, value); return typeof v === "string" && CSS_LOADS.test(v) ? null : v; };
  try {
    // Does it work in this Obsidian? On something that loads nothing either way.
    if (trusted !== filters) renderMath("\\href{about:blank}{\\style{color:red}{x}}", false);
    if (used.size === 2) trusted = filters;
    return trusted === filters ? renderMath(tex, block) : null;
  } catch { return null; } finally { filters.filterURL = filterURL; filters.filterStyles = filterStyles; }
}

/** Draw the formulas in `root` that withoutWeb kept from Obsidian. Safe to call again. */
export function drawMath(root: HTMLElement): void {
  const all = Array.from(root.querySelectorAll<HTMLElement>(`.${MATH}`));
  if (!all.length) return;
  for (const el of all) el.removeClass(MATH);
  void loadMathJax().then(() => {
    for (const el of all) {
      const drawn = mathWithoutWeb(el.textContent ?? "", el.hasClass("math-block"));
      if (!drawn) continue; // it stays text
      el.empty();
      el.appendChild(drawn);
      el.addClasses(["math", "is-loaded"]);
    }
    return finishRenderMath();
  }).catch((e: unknown) => { console.warn("[Stashpad] math in a secure note wasn't drawn", (e as Error)?.name); });
}

type Fetched = { data: Uint8Array; type: string } | { why: string };

/** Download the picture at `url`. Only called when the person asked for it. */
async function download(url: string): Promise<Fetched> {
  let data: Uint8Array;
  try {
    const r = await getFromWeb(url, "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8", { private: true });
    if (r.status >= 400) return { why: r.status === 404 || r.status === 410 ? "it isn't there any more" : `the site answered with an error (${r.status})` };
    data = new Uint8Array(r.arrayBuffer);
  } catch { return { why: "the site didn't answer" }; }
  if (data.length > SECURE_FILE_MAX_BYTES) return { why: `it's over the limit of ${SECURE_FILE_MAX_BYTES / 1024 / 1024} MB` };
  const type = pictureType(data);
  if (!type || !(await opens(data, type))) return { why: "what's at that address isn't a picture" };
  return { data, type };
}

/** Whether `data` can be shown: a download cut short must not become the copy that's
 *  shown. Not with `img.decode()`: in a window that isn't visible it never answers. */
async function opens(data: Uint8Array, type: string): Promise<boolean> {
  const blob = new Blob([data as BlobPart], { type });
  if (type !== "image/svg+xml") {
    try { (await createImageBitmap(blob)).close(); return true; } catch { return false; }
  }
  // Drawings can't be read that way. One that's cut short gives an error here.
  const url = URL.createObjectURL(blob), img = new Image();
  try {
    return await new Promise<boolean>((done) => { img.onload = () => done(true); img.onerror = () => done(false); img.src = url; });
  } finally { URL.revokeObjectURL(url); }
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
// Obsidian types `moment` as the namespace (not callable), as trash-view.ts notes.
const day = (f: SecureFileRef): string => (moment as unknown as (x: string) => { format(f: string): string })(loadedAt(f)).format("LL, LT");

export interface WebPictureDeps {
  app: App;
  session: SecureSession;
  previews: SecurePreviews;
  /** A button here was used: the redraw that follows shows its result at once. */
  passRedraws(): void;
}

/** A list with `.at`, which the ES2020 lib doesn't declare. */
type WithAt<T> = T[] & { at(index: number): T | undefined };

export class SecureWebPictures {
  /** Being downloaded now, and what went wrong last time: by note and address. */
  private loading = new Set<string>();
  private failed = new Map<string, string>();
  private drawn = new Map<string, Set<() => void>>();

  constructor(private d: WebPictureDeps) {}

  private get open(): boolean { return this.d.session.isOpen && !this.d.session.isLocking; }
  private copies(note: string, url: string): WithAt<SecureFileRef> { return copiesOf(this.d.session.header(note)?.files, url) as WithAt<SecureFileRef>; }

  /** The element for picture `p` of note `note`. It draws itself again when a download
   *  starts or fails. (One that worked changes the note, so the tab draws it again.) */
  draw(note: string, p: WebPicture, doc: Document): HTMLElement {
    if (p.link) {
      const a = doc.createElement("a");
      a.className = "external-link"; a.href = p.url; a.target = "_blank"; a.rel = "noopener nofollow"; a.textContent = p.alt || p.url;
      return a;
    }
    const el = doc.createElement("span"), key = `${note}\n${p.url}`;
    el.className = "stashpad-web-picture";
    // As for attached files: nothing is dragged or saved out of a secure folder.
    for (const what of ["dragstart", "contextmenu"]) el.addEventListener(what, (e) => { e.preventDefault(); e.stopPropagation(); });
    const paint = (): void => {
      el.empty();
      const last = this.copies(note, p.url).at(-1);
      el.toggleClass("is-saved", !!last);
      if (last) this.drawCopy(el, note, p, last); else this.drawPlace(el, note, p);
    };
    const all = this.drawn.get(key) ?? new Set();
    this.drawn.set(key, all);
    const again = (): void => { if (el.isConnected) paint(); else all.delete(again); };
    all.add(again);
    paint();
    return el;
  }
  private repaint(key: string): void { for (const again of [...this.drawn.get(key) ?? []]) again(); }

  /** Not loaded, or its copy can't be shown (`why`). */
  private drawPlace(el: HTMLElement, note: string, p: WebPicture, why = ""): void {
    const key = `${note}\n${p.url}`, busy = this.loading.has(key), site = siteOf(p.url);
    setIcon(el.createSpan({ cls: "stashpad-web-picture-icon" }), "image");
    const words = el.createSpan({ cls: "stashpad-web-picture-words" });
    words.createSpan({ cls: "stashpad-web-picture-name", text: p.alt || "Picture" });
    words.createSpan({ cls: "stashpad-web-picture-site", text: `from ${site}` });
    const wrong = why || this.failed.get(key);
    if (wrong && !busy) words.createSpan({ cls: "stashpad-web-picture-failed", text: wrong, attr: { role: "status" } });
    const b = this.button(el, busy ? "Loading…" : wrong ? "Try again" : "Load picture", () => { void this.load(note, p.url); });
    b.disabled = busy;
    b.setAttr("aria-label", busy ? "Loading the picture" : `${wrong ? "Try again: load" : "Load"} ${p.alt || "the picture"} from ${site}`);
    b.title = p.url;
  }

  private drawCopy(el: HTMLElement, note: string, p: WebPicture, ref: SecureFileRef): void {
    const view = el.createEl("button", { cls: "stashpad-web-picture-open" });
    view.setAttr("aria-label", `Open ${p.alt || "the picture"}`);
    view.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); if (this.open) new SecureFileViewer(this.d.app, this.d.session, ref).open(); });
    view.setText(`${p.alt || "Picture"} (${secureFileSize(ref.size)})`);
    void this.d.previews.get(this.d.session, ref).then(async (url) => {
      if (!view.isConnected) return;
      if (url) {
        view.empty();
        const img = view.createEl("img", { attr: { alt: p.alt } });
        img.draggable = false;
        if (p.width) img.width = p.width;
        img.src = url;
        return;
      }
      // Too big to be shown in the list, or its file isn't here (not synced yet, deleted).
      const r = await this.d.session.readFile(ref.id);
      if (r.ok || !view.isConnected || !this.open) return;
      el.empty(); el.removeClass("is-saved");
      this.drawPlace(el, note, p, r.reason === "missing" ? "The saved copy isn't on this device." : "The saved copy couldn't be opened.");
    });
    const more = el.createEl("button", { cls: "clickable-icon stashpad-web-picture-more" });
    setIcon(more, "more-horizontal");
    more.setAttr("aria-label", "More actions for this picture");
    more.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); this.menu(note, p.url, more); });
  }

  private button(parent: HTMLElement, text: string, run: () => void): HTMLButtonElement {
    const b = parent.createEl("button", { cls: "stashpad-web-picture-load", text });
    b.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); run(); });
    return b;
  }

  private menu(note: string, url: string, at: HTMLElement): void {
    if (!this.open) return;
    const copies = this.copies(note, url), last = copies.at(-1), menu = new Menu();
    if (!last) return;
    menu.addItem((i) => i.setTitle(`Loaded ${day(last)}`).setDisabled(true));
    menu.addItem((i) => i.setTitle(this.loading.has(`${note}\n${url}`) ? "Refreshing…" : "Refresh from the web").setIcon("refresh-cw").onClick(() => { void this.load(note, url); }));
    if (copies.length > 1) menu.addItem((i) => i.setTitle(`Earlier copies (${copies.length - 1})…`).setIcon("history").onClick(() => { new CopiesModal(this.d, copies, (f) => { void this.useCopy(note, f); }).open(); }));
    const r = at.getBoundingClientRect();
    menu.showAtPosition({ x: r.left, y: r.bottom + 4 }, at.ownerDocument);
  }

  /** Download the picture and keep it as the copy that's shown. The copies before it stay;
   *  when it can't be downloaded, or is the same, nothing changes. */
  private async load(note: string, url: string): Promise<void> {
    const key = `${note}\n${url}`, { session } = this.d;
    if (!this.open || this.loading.has(key)) return;
    const had = this.copies(note, url).at(-1);
    this.loading.add(key); this.failed.delete(key); this.repaint(key);
    if (had) notify("Getting the picture again…");
    const wrong = (why: string): void => {
      if (had) notify(`The picture wasn't refreshed: ${why}. The saved copy stays.`);
      else this.failed.set(key, `Couldn't load it: ${why}.`);
    };
    try {
      const got = await download(url);
      if (!this.open) return;
      if ("why" in got) { wrong(got.why); return; }
      const now = this.copies(note, url).at(-1), old = now ? await session.readFile(now.id) : null;
      if (old?.ok && same(old.value.data, got.data)) { notify("The picture hasn't changed: the saved copy stays."); return; }
      await this.keep(note, url, { name: pictureName(url, got.type), ...got });
      if (had) notify("Picture refreshed. The earlier copy is kept: “Earlier copies” in its menu.");
    } catch (e) {
      if (this.open) wrong(e instanceof Error && e.message ? e.message.replace(/\.$/, "") : "it couldn't be saved");
    } finally { this.loading.delete(key); this.repaint(key); }
  }

  /** Show an earlier copy again: as a new copy, so none is replaced and Undo takes it back. */
  private async useCopy(note: string, f: SecureFileRef): Promise<void> {
    const r = await this.d.session.readFile(f.id);
    if (!this.open) return;
    if (!r.ok) { notify(r.reason === "missing" ? "That copy isn't on this device." : "That copy couldn't be opened."); return; }
    try { await this.keep(note, f.web!.url, { name: f.name, type: f.type, data: r.value.data }, loadedAt(f)); }
    catch (e) { notify(`Couldn't use that copy: ${(e as Error).message}`); }
  }

  private async keep(note: string, url: string, file: { name: string; type: string; data: Uint8Array }, got?: string): Promise<void> {
    const ref = await this.d.session.addFile(file);
    // Later than the copy that's shown, also when another device's clock was ahead.
    const last = this.copies(note, url).at(-1)?.web?.at ?? "", now = new Date().toISOString();
    const at = last < now ? now : new Date(Date.parse(last) + 1).toISOString();
    this.d.passRedraws();
    await this.d.session.attachFiles(note, [{ ...ref, web: { url, at, ...(got ? { got } : {}) } }], { keepEdit: true, label: got ? "Use an earlier picture" : "Load picture" });
  }
}

/** The earlier copies of one picture: look at one, or show it in the note again. */
class CopiesModal extends Modal {
  private unsub: () => void;
  constructor(private d: WebPictureDeps, private copies: WithAt<SecureFileRef>, private use: (f: SecureFileRef) => void) {
    super(d.app);
    this.unsub = d.session.onChange(() => { if (!d.session.isOpen || d.session.isLocking) this.close(); });
  }
  onOpen(): void {
    this.titleEl.setText("Copies of this picture");
    this.contentEl.addClass("stashpad-web-copies");
    for (const what of ["dragstart", "contextmenu"]) this.contentEl.addEventListener(what, (e) => { e.preventDefault(); e.stopPropagation(); });
    // One that was used again is in the list once, at the date it was downloaded.
    const last = this.copies.at(-1)!, seen = new Set([loadedAt(last)]);
    const rows = [last, ...[...this.copies].reverse().filter((f) => !seen.has(loadedAt(f)) && seen.add(loadedAt(f)))];
    for (const f of rows) {
      const row = this.contentEl.createDiv({ cls: "stashpad-web-copy" }), pic = row.createDiv({ cls: "stashpad-web-copy-picture" });
      setIcon(pic, "image");
      void this.d.previews.get(this.d.session, f).then((url) => {
        if (!url || !pic.isConnected) return;
        pic.empty();
        const img = pic.createEl("img", { attr: { alt: "" } });
        img.draggable = false; img.src = url;
      });
      const words = row.createDiv({ cls: "stashpad-web-copy-words" });
      words.createDiv({ text: day(f) });
      words.createDiv({ cls: "stashpad-web-copy-size", text: `${secureFileSize(f.size)}${f === last ? ", shown in the note" : ""}` });
      const open = row.createEl("button", { text: "Open" });
      open.setAttr("aria-label", `Open the copy of ${day(f)}`);
      open.addEventListener("click", () => { new SecureFileViewer(this.d.app, this.d.session, f).open(); });
      if (f === last) continue;
      const use = row.createEl("button", { text: "Use this one" });
      use.setAttr("aria-label", `Show the copy of ${day(f)} in the note`);
      use.addEventListener("click", () => { this.close(); this.use(f); });
    }
  }
  onClose(): void { this.unsub(); this.contentEl.empty(); }
}
