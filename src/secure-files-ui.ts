/** 0.631.0 — secure folders step 6: what a secure folder's attached files look
 *  like on screen (design §6, §7; decisions A–F of 2026-12-01).
 *
 *  - A strip of chips under a note's text (A1): an icon (or, for a picture
 *    under 5 MB, a small preview: F), the name and the size. Click opens the
 *    viewer; the edit box's chips also have × (take it off the note).
 *  - The viewer (C): pictures, PDFs, audio, video, and short text files, from
 *    the file decrypted into memory; a `blob:` link made for it is revoked
 *    when the viewer closes or the folder locks. Nothing is written anywhere.
 *  - Previews: decrypted only while their note is on screen, kept in a small
 *    byte-capped cache owned by the tab (revoked when it lets go, on lock and
 *    when the tab leaves the folder).
 *  No "save a copy" (D): a file never leaves the secure folder from here. The
 *  chips can't be dragged out, and their pictures have no context menu. */
import { Modal, Platform, setIcon, type App } from "obsidian";
import type { SecureSession } from "./secure-session";
import type { SecureFileRef } from "./secure-file-format";

/** Pictures this size or smaller get a preview on their chip (F). */
export const SECURE_PREVIEW_MAX_BYTES = 5 * 1024 * 1024;
/** Previews decrypted at once, at most (bytes of the files): a tab's cache. */
export function securePreviewCap(mobile: boolean): number { return (mobile ? 6 : 24) * 1024 * 1024; }
/** Text files shown in the viewer up to this size. */
const TEXT_PREVIEW_MAX = 2 * 1024 * 1024;

/** Picture types a browser shows in an `<img>` (scripts never run there). */
const PICTURE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/avif", "image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon"]);

export function isSecurePicture(ref: Pick<SecureFileRef, "type">): boolean { return PICTURE_TYPES.has(ref.type); }

function isTextLike(ref: Pick<SecureFileRef, "type" | "name">): boolean {
  if (ref.type.startsWith("text/") || ref.type === "application/json") return true;
  return !ref.type && /\.(txt|md|csv|json|log)$/i.test(ref.name);
}

/** "12 KB", "3.4 MB". */
export function secureFileSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  const mb = n / 1024 / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export function secureFileIcon(ref: Pick<SecureFileRef, "type" | "name">): string {
  const t = ref.type;
  if (t.startsWith("image/")) return "image";
  if (t === "application/pdf") return "file-text";
  if (t.startsWith("audio/")) return "music";
  if (t.startsWith("video/")) return "video";
  if (isTextLike(ref)) return "file-text";
  if (/zip|compressed|tar|gzip/.test(t)) return "file-archive";
  return "file";
}

/** The files a paste or drop carries, and whether it carried a folder
 *  (folders can't be added to a secure folder). Read synchronously, during
 *  the event (entries are only valid then). */
export function filesInTransfer(dt: DataTransfer | null): { files: File[]; folders: number } {
  if (!dt) return { files: [], folders: 0 };
  let folders = 0;
  const skip = new Set<number>();
  const items = Array.from(dt.items ?? []);
  items.forEach((it, i) => {
    if (it.kind !== "file") return;
    const entry = (it as DataTransferItem & { webkitGetAsEntry?: () => { isDirectory?: boolean } | null }).webkitGetAsEntry?.();
    if (entry?.isDirectory) { folders++; skip.add(i); }
  });
  let files = Array.from(dt.files ?? []);
  // A folder shows up in `files` too (an empty File); drop those.
  if (skip.size && files.length === items.filter((it) => it.kind === "file").length) {
    const fileItems = items.map((it, i) => ({ it, i })).filter(({ it }) => it.kind === "file");
    files = files.filter((_, k) => !skip.has(fileItems[k]?.i ?? -1));
  }
  // Screenshots pasted on some platforms come only as items, not `files`.
  if (!files.length && !folders) {
    for (const it of items) {
      if (it.kind !== "file") continue;
      const f = it.getAsFile();
      if (f) files.push(f);
    }
  }
  return { files, folders };
}

/** Whether a drag or paste carries files at all. */
export function transferHasFiles(dt: DataTransfer | null): boolean {
  return !!dt && Array.from(dt.types ?? []).includes("Files");
}

/** 0.631.0 (blind review): text from an app that also puts a picture of it
 *  on the clipboard (Word, Excel, Pages, a web page): it carries rich text
 *  (`text/html`) AND words, and is pasted as text. A file copied in Finder /
 *  Explorer, a screenshot or a picture copied from a browser has no words
 *  with it (or no rich text), and is added as a file. */
export function transferIsRichText(dt: DataTransfer | null): boolean {
  if (!dt) return false;
  const types = Array.from(dt.types ?? []);
  if (!types.includes("text/html")) return false;
  let text = "", html = "";
  try { text = dt.getData("text/plain") ?? ""; html = dt.getData("text/html") ?? ""; } catch { return false; }
  // (Blind review round 2) A picture copied or dragged out of a web page also
  // carries `text/html` (just an <img>) and its address as plain text: that
  // is a picture, not words. Rich text has words in its HTML too.
  return text.trim() !== "" && htmlHasWords(html);
}

/** Whether HTML has any text once its tags are taken out (an <img> alone
 *  has none). Read as a string only; never parsed into the page. */
function htmlHasWords(html: string): boolean {
  const words = html
    .replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;|&#160;/gi, " ");
  return words.trim() !== "";
}

// ------------------------------------------------------------------ previews

/** A tab's decrypted picture previews: file id → `blob:` link, least recently
 *  used dropped (and revoked) past the cap. Memory only. */
export class SecurePreviews {
  private map = new Map<string, { url: string; bytes: number }>();
  private loading = new Map<string, Promise<string | null>>();
  private total = 0;
  private gen = 0;
  constructor(readonly capBytes: number) {}

  get bytes(): number { return this.total; }

  /** The preview of `ref` (decrypting it when needed), or null when it isn't a
   *  small picture, won't open, or the cache was cleared meanwhile. */
  get(session: SecureSession, ref: SecureFileRef): Promise<string | null> {
    if (!isSecurePicture(ref) || ref.size > SECURE_PREVIEW_MAX_BYTES || ref.size > this.capBytes) return Promise.resolve(null);
    const hit = this.map.get(ref.id);
    if (hit) { this.map.delete(ref.id); this.map.set(ref.id, hit); return Promise.resolve(hit.url); }
    const pending = this.loading.get(ref.id);
    if (pending) return pending;
    const g = this.gen;
    const p = session.readFile(ref.id).then((r) => {
      if (g !== this.gen || !r.ok || !isSecurePicture(r.value.info)) return null;
      const url = URL.createObjectURL(new Blob([r.value.data as BlobPart], { type: r.value.info.type }));
      this.map.set(ref.id, { url, bytes: r.value.data.length });
      this.total += r.value.data.length;
      for (const [k, e] of this.map) {
        if (this.total <= this.capBytes || k === ref.id) break;
        this.map.delete(k); this.total -= e.bytes;
        URL.revokeObjectURL(e.url);
      }
      return url;
    }, () => null).finally(() => { if (this.loading.get(ref.id) === p) this.loading.delete(ref.id); });
    this.loading.set(ref.id, p);
    return p;
  }

  /** Drop every preview (revoking its link). Loads under way are ignored. */
  clear(): void {
    this.gen++;
    for (const e of this.map.values()) URL.revokeObjectURL(e.url);
    this.map.clear();
    this.loading.clear();
    this.total = 0;
  }
}

// --------------------------------------------------------------------- chips

export interface SecureStripOpts {
  /** Open the viewer for a file. */
  onOpen(ref: SecureFileRef): void;
  /** When given, each chip has × (take it off). */
  onRemove?(ref: SecureFileRef): void;
  /** Where small pictures get their previews (null: icons only). */
  previews: SecurePreviews | null;
  session: SecureSession;
}

/** Draw `files` as a strip of chips in `parent`. Previews are NOT decrypted
 *  here: call loadSecurePreviews(strip) once the strip is on screen. */
export function renderSecureFileStrip(parent: HTMLElement, files: readonly SecureFileRef[], opts: SecureStripOpts): HTMLElement {
  const strip = parent.createDiv({ cls: "stashpad-secure-files" });
  strip.setAttr("role", "list");
  strip.setAttr("aria-label", files.length === 1 ? "1 attached file" : `${files.length} attached files`);
  // Nothing in here can be dragged out of the secure folder (a picture's
  // `blob:` link dragged to the desktop or another app would be a copy).
  strip.addEventListener("dragstart", (e) => { e.preventDefault(); e.stopPropagation(); });
  // No context menu on a chip or its picture ("Copy image", "Save image as").
  strip.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); });
  for (const ref of files) {
    const chip = strip.createDiv({ cls: "stashpad-secure-file" });
    chip.setAttr("role", "listitem");
    chip.dataset.fileId = ref.id;
    const open = chip.createEl("button", { cls: "stashpad-secure-file-open" });
    open.draggable = false;
    open.setAttr("aria-label", `Open ${ref.name}, ${secureFileSize(ref.size)}`);
    const pic = open.createSpan({ cls: "stashpad-secure-file-icon" });
    setIcon(pic, secureFileIcon(ref));
    if (opts.previews && isSecurePicture(ref) && ref.size <= SECURE_PREVIEW_MAX_BYTES) chip.dataset.preview = "1";
    open.createSpan({ cls: "stashpad-secure-file-name", text: ref.name });
    open.createSpan({ cls: "stashpad-secure-file-size", text: secureFileSize(ref.size) });
    open.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); opts.onOpen(ref); });
    if (opts.onRemove) {
      const rm = chip.createEl("button", { cls: "clickable-icon stashpad-secure-file-remove" });
      setIcon(rm, "x");
      rm.setAttr("aria-label", `Remove ${ref.name}`);
      const remove = opts.onRemove;
      rm.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); remove(ref); });
    }
  }
  return strip;
}

/** Decrypt and show the previews of the pictures in `strip` (memory only).
 *  Each lands only while its chip is still on the page. */
export function loadSecurePreviews(strip: HTMLElement, files: readonly SecureFileRef[], opts: Pick<SecureStripOpts, "previews" | "session">): void {
  const previews = opts.previews;
  if (!previews) return;
  for (const chip of Array.from(strip.querySelectorAll<HTMLElement>(".stashpad-secure-file[data-preview='1']"))) {
    const ref = files.find((f) => f.id === chip.dataset.fileId);
    if (!ref || chip.dataset.previewLoaded) continue;
    chip.dataset.previewLoaded = "1";
    void previews.get(opts.session, ref).then((url) => {
      if (!url || !chip.isConnected) return;
      const slot = chip.querySelector<HTMLElement>(".stashpad-secure-file-icon");
      if (!slot) return;
      slot.empty();
      slot.addClass("has-preview");
      const img = slot.createEl("img", { cls: "stashpad-secure-file-preview" });
      img.draggable = false;
      img.alt = "";
      img.src = url;
    });
  }
}

// -------------------------------------------------------------------- viewer

/** 0.631.0 (C): show one file of a secure folder, decrypted into memory. The
 *  `blob:` link is revoked when this closes; the folder locking closes it. */
export class SecureFileViewer extends Modal {
  private url: string | null = null;
  private unsub: (() => void) | null = null;
  private closed = false;

  constructor(app: App, private session: SecureSession, private ref: SecureFileRef) {
    super(app);
    this.unsub = session.onChange(() => { if (!session.isOpen || session.isLocking) this.close(); });
  }

  onOpen(): void {
    const { contentEl, ref } = this;
    this.modalEl.addClass("stashpad-secure-viewer-modal");
    this.titleEl.setText(ref.name);
    contentEl.addClass("stashpad-secure-viewer");
    contentEl.addEventListener("dragstart", (e) => { e.preventDefault(); e.stopPropagation(); });
    contentEl.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); });
    const meta = contentEl.createDiv({ cls: "stashpad-secure-viewer-meta", text: `${secureFileSize(ref.size)}${ref.type ? ` · ${ref.type}` : ""}` });
    meta.setAttr("aria-live", "polite");
    const body = contentEl.createDiv({ cls: "stashpad-secure-viewer-body" });
    body.createDiv({ cls: "stashpad-secure-viewer-wait", text: "Decrypting…" });
    void this.session.readFile(ref.id).then((r) => {
      if (this.closed) return;
      body.empty();
      if (!r.ok) {
        body.createDiv({ cls: "stashpad-secure-viewer-note", text: r.reason === "missing" ? "This file isn't here any more." : "This file couldn't be opened." });
        return;
      }
      const { info, data } = r.value;
      const type = info.type;
      const blobUrl = (): string => {
        this.url = URL.createObjectURL(new Blob([data as BlobPart], { type: type || "application/octet-stream" }));
        return this.url;
      };
      if (isSecurePicture(info)) {
        const img = body.createEl("img", { cls: "stashpad-secure-viewer-image" });
        img.draggable = false;
        img.alt = "";
        img.src = blobUrl();
      } else if (type === "application/pdf" && !Platform.isMobile) {
        const frame = body.createEl("iframe", { cls: "stashpad-secure-viewer-pdf" });
        frame.setAttr("title", "PDF");
        // 0.631.0 (blind review): the built-in PDF viewer's toolbar has
        // Download and Print, which would write an unencrypted copy (D: no
        // saving a copy). `#toolbar=0` opens it without that toolbar.
        frame.src = `${blobUrl()}#toolbar=0&navpanes=0`;
      } else if (type.startsWith("audio/")) {
        const a = body.createEl("audio", { cls: "stashpad-secure-viewer-audio" });
        a.controls = true;
        // (blind review) No Download in the player's own menu.
        a.setAttr("controlslist", "nodownload");
        a.src = blobUrl();
      } else if (type.startsWith("video/")) {
        const v = body.createEl("video", { cls: "stashpad-secure-viewer-video" });
        v.controls = true;
        v.setAttr("playsinline", "");
        v.setAttr("controlslist", "nodownload");
        v.disablePictureInPicture = true;
        v.src = blobUrl();
      } else if (isTextLike(info) && data.length <= TEXT_PREVIEW_MAX) {
        let text = "";
        try { text = new TextDecoder("utf-8", { fatal: false }).decode(data); } catch { text = ""; }
        body.createEl("pre", { cls: "stashpad-secure-viewer-text", text });
      } else {
        body.createDiv({
          cls: "stashpad-secure-viewer-note",
          text: type === "application/pdf"
            ? "PDFs can't be previewed on this device yet."
            : "No preview for this kind of file. It stays encrypted in this secure folder.",
        });
      }
    });
  }

  onClose(): void {
    this.closed = true;
    this.unsub?.();
    this.unsub = null;
    // Media elements first stop reading the link, then it goes.
    for (const m of Array.from(this.contentEl.querySelectorAll<HTMLMediaElement>("audio, video"))) {
      try { m.pause(); m.removeAttribute("src"); m.load(); } catch { /* already gone */ }
    }
    this.contentEl.empty();
    if (this.url) { URL.revokeObjectURL(this.url); this.url = null; }
  }
}
