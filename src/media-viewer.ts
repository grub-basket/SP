import { parseExtList } from "./typed-settings";
import { copyText } from "./cross-vault-clipboard";
import { App, Component, MarkdownRenderer, Menu, Modal, Platform, TFile, setIcon } from "obsidian";
import { notify } from "./notify";
import { buildFileActions } from "./notifications";
import { fileKindFor, isImageExt } from "./file-kinds";
import { attachmentRefParts, pageOfRef } from "./attachment-refs";
import { renderWithCovers } from "./embed-sources";

/** How the viewer presents the note's files.
 *  - `view`     one file large, thin filmstrip of the rest (the default)
 *  - `grid`     no stage; a grid of thumbnails, for picking from many
 *  - `details`  no stage; a sortable table of name / type / size / modified,
 *               i.e. Windows Explorer's Details view */
export type ViewerMode = "view" | "grid" | "details";

/** Extensions the viewer renders inline. Kept local rather than imported from
 *  view.ts so the viewer has no dependency on the list. */
export const VIEWER_IMG_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"]);
/** 0.236.0: rendered inline via an <iframe> on the vault resource URL, which is
 *  what Obsidian's own PDF view does under the hood. Deliberately NOT reaching
 *  into Obsidian's internal PDF component — that is not public API and would
 *  break on any internal rename. The trade is that the iframe brings the
 *  browser's own PDF chrome (its page controls and zoom), so the viewer's zoom
 *  and rotate do not apply and are hidden for PDFs. */
export const VIEWER_PDF_EXT = new Set(["pdf"]);
/** How long a PDF slide stays on screen before its file is loaded. */
const PDF_SETTLE_MS = 200;

/** 0.476.2: the reading-column width (42rem) the preview's reading-width toggle
 *  caps text AND images to. Images are transform-scaled, so this feeds fitScale
 *  rather than a CSS max-width. */
const READING_WIDTH_PX = 42 * 16;
/** Rendered as text. A LIST rather than byte-sniffing: wrongly painting a
 *  binary as text is far more jarring than showing a file card. */
export const VIEWER_TEXT_EXT = new Set([
  "md", "txt", "csv", "tsv", "log", "json", "yaml", "yml", "toml", "xml",
  "html", "css", "scss", "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb",
  "go", "rs", "java", "c", "h", "cpp", "sh", "swift", "kt", "php", "sql",
  "ini", "conf", "env", "srt", "vtt",
]);

/** 0.453.0: rendered via Obsidian's own embed (`![[file]]`) — a `.base` shows its
 *  live table view on the stage. Notes (`.md`) have their own richer note slide,
 *  so they're not here.
 *
 *  Canvas is deliberately NOT here: Obsidian renders `![[x.canvas]]` as a
 *  file-embed TITLE card (not the node graph) in any MarkdownRenderer/embed
 *  context — the real graph needs a live WorkspaceLeaf. So canvas would only ever
 *  flash a title then fall back; instead it gets a proper identity card
 *  immediately (see file-kinds.ts). Revisit if Obsidian gains leaf-free canvas
 *  rendering. */
export const VIEWER_EMBED_EXT = new Set(["base"]);

/** JSONCanvas node — the subset the read-only preview reads (see renderCanvasSlide).
 *  https://jsoncanvas.org */
interface CanvasNode {
  id: string;
  type?: "text" | "file" | "link" | "group";
  x: number; y: number; width?: number; height?: number;
  color?: string;
  text?: string; file?: string; url?: string; label?: string;
}
/** JSONCanvas edge — endpoints (by node id) + optional side/colour. */
interface CanvasEdge {
  id: string;
  fromNode: string; toNode: string;
  fromSide?: string; toSide?: string;
  color?: string; label?: string;
}

/** True when the viewer can actually RENDER this extension (image, PDF, text, or
 *  an Obsidian embed) as opposed to only describing it on a card. */
export function viewerRenders(ext: string): boolean {
  const e = ext.toLowerCase().replace(/^\.+/, "");
  return VIEWER_IMG_EXT.has(e) || VIEWER_PDF_EXT.has(e) || VIEWER_TEXT_EXT.has(e) || VIEWER_EMBED_EXT.has(e);
}

/** How much text the preview shows before collapsing. Smaller on a phone:
 *  2000 characters is roughly 25 lines on a 390px screen, which is a wall of
 *  text rather than a preview. */
export function textPreviewChars(isMobile: boolean): number {
  return isMobile ? 800 : 2000;
}

const MIN_SCALE = 0.1;
const MAX_SCALE = 40;
/** One wheel notch. Multiplicative so each notch feels the same at any zoom —
 *  additive steps crawl when zoomed out and lurch when zoomed in. */
const WHEEL_STEP = 1.15;
const BUTTON_STEP = 1.4;

export interface MediaItem {
  /** The file part of its link, used for the caption and the file type. */
  path: string;
  /** The link as the note has it (`doc.pdf#page=2`). */
  link: string;
  /** The PDF page the link names. */
  page?: number;
  /** Resolved file. Null when the link is broken — the viewer still lists it
   *  and says so, rather than silently skipping it. */
  file: TFile | null;
  /** 0.374.0: when set, this slide is the NOTE ITSELF (not an attachment) —
   *  rendered as scrollable markdown as slide 0 of the preview. `body` is the
   *  raw markdown (frontmatter stripped); `title` labels the rail + caption.
   *  0.376.0: `actions` renders the note's row action buttons (react / quick /
   *  custom / ⋮) into a host in the caption — the view owns their behavior. */
  note?: {
    id: string; title: string; body: string;
    actions?: (host: HTMLElement) => void;
    /** 0.377.0: open the parent note in a new tab (undefined at the top level). */
    onJumpToParent?: () => void;
    /** 0.444.0: reveal this note in the large-text overlay (the view owns it). */
    onLargeText?: () => void;
  };
}

/** A large overlay for previewing a note's attachments: a rail of every file on
 *  the left/bottom, the selected one rendered large, with zoom, rotation and
 *  pan.
 *
 *  Zoom and pan live on an OUTER wrapper; rotation lives on the INNER image.
 *  Splitting them keeps the cursor-anchored zoom maths exact — if rotation were
 *  on the same element, the wheel handler would have to un-rotate the cursor
 *  point before solving for the new translation, which is where this kind of
 *  code usually goes subtly wrong.
 */
/** 0.554.5: Showcase spot comments (📍) on the file being viewed — so the
 *  preview says a picture isn't "clean", lists the comments, and offers to add
 *  one. Pins themselves live only in the Showcase (one pin surface). */
export interface SpotComments {
  list(file: TFile): Array<{ id: string; author: string; text: string; resolved: boolean; page?: number; pinned: boolean }>;
  /** Show this comment in the Showcase (the viewer closes first). */
  open(id: string): void;
  /** Start a new 📍 comment on this file in the Showcase. */
  comment(file: TFile): void;
}

export class MediaViewerModal extends Modal {
  private items: MediaItem[];
  private idx: number;

  // View transform for the CURRENT item. Reset on navigation.
  private scale = 1;
  private tx = 0;
  private ty = 0;
  private rotation = 0;

  private stageEl!: HTMLElement;
  private panEl!: HTMLElement;
  private mediaEl: HTMLElement | null = null;
  /** 0.371.0: owns the secondary PDF render (Obsidian's own viewer, via a
   *  markdown embed) when the primary app:// iframe can't read the file — e.g. a
   *  Windows network-user drive where app:// resources come back empty. Unloaded
   *  on the next slide / on close so PDF.js tears down. */
  private pdfEmbedComponent: Component | null = null;
  /** 0.374.0: owns the note-slide markdown render (MarkdownRenderer child), so
   *  its embeds/widgets are torn down on the next slide / on close. */
  private noteComponent: Component | null = null;
  /** 0.453.0: owns the canvas/base embed slide's MarkdownRenderer child so the
   *  embed (and its canvas/base widgets) is torn down on the next slide / close. */
  private embedComponent: Component | null = null;
  private captionEl!: HTMLElement;
  /** 0.376.1: per-slide host at the END of the bottom toolbar for the note's
   *  relayed row buttons (react / quick / custom / ⋮) — repopulated in show(). */
  private noteActionsEl!: HTMLElement;
  private zoomLabelEl!: HTMLElement;
  private railEl!: HTMLElement;
  private transformBtns: HTMLElement[] = [];
  /** 0.377.0: per-slide toolbar buttons (shown/hidden by slide in show()). */
  private fileBtns: HTMLElement[] = [];   // any file: save / reveal-in-fs / reveal-in-nav
  private readWidthBtn!: HTMLElement;     // NOTE SLIDE only (acts on the rendered note)
  private largeTextBtn!: HTMLElement;     // NOTE SLIDE only (0.444.0)
  private copyLinkBtn!: HTMLElement;      // note-LEVEL: copy a link to the note
  private jumpParentBtn!: HTMLElement;    // note-LEVEL: open the note's parent
  private pdfSwitchBtn!: HTMLElement;     // PDF SLIDE only: switch render engine
  /** 0.389.0: how to render a PDF slide. "auto" probes the native app:// resource
   *  and falls back to Obsidian's embed; "native" forces the app:// iframe (its
   *  browser PDF chrome allows text selection); "obsidian" forces Obsidian's own
   *  PDF viewer (works where app:// serves blank, e.g. a Windows network-USER
   *  drive). Sticky across slides within a viewer session; the switch button
   *  cycles it. */
  private pdfRenderMode: "auto" | "native" | "obsidian" = "auto";
  private mouseNavHandler?: (e: MouseEvent) => void;
  private mouseNavTarget?: Window;
  /** 0.377.1: the modal's note item (slide 0), if opened from a note — its
   *  note-level buttons (copy-link / jump-parent / relayed actions) persist on
   *  every slide, since the whole preview is about this one note. */
  private noteItem: MediaItem | null = null;
  private immersive = false;
  private noteNarrow = true;              // note / text slide starts at a readable width
  private imgNarrow = false;              // 0.476.2: images start fit-to-window; toggle narrows them
  private naturalW = 0;
  private naturalH = 0;
  /** Set once the current item has been sized, so "fit" is not computed against
   *  a zero-height image that has not decoded yet. */
  private sized = false;
  private mode: ViewerMode = "view";
  /** 0.460.0: image-crop overlay state. The crop frame lives in STAGE (screen)
   *  coordinates and does NOT move when the image is panned/zoomed behind it —
   *  iOS-Photos style — so pinch-zoom/pan stay live for framing and the frame is
   *  mapped back through the current transform only at confirm time. */
  private cropBtn!: HTMLElement;
  private cropping = false;
  private cropOverlayEl: HTMLElement | null = null;
  private cropBoxEl: HTMLElement | null = null;
  private cropRect: { x: number; y: number; w: number; h: number } | null = null;
  private bodyEl!: HTMLElement;
  private browseEl!: HTMLElement;
  private modeBtns: Partial<Record<ViewerMode, HTMLElement>> = {};
  /** Details-view sort. Name ascending is the only sane default — size or date
   *  as a default would hide the alphabetical order people scan by. */
  private sortKey: "name" | "type" | "size" | "modified" = "name";
  private sortAsc = true;

  constructor(
    app: App,
    items: MediaItem[],
    startIndex: number,
    private onOpenInTab: (file: TFile) => void,
    private spot?: SpotComments,
  ) {
    super(app);
    this.items = items;
    this.idx = Math.max(0, Math.min(startIndex, items.length - 1));
  }

  onOpen(): void {
    this.modalEl.addClass("stashpad-media-modal");
    // 0.415.0: mouse BACK / FORWARD buttons page the rail (prev / next slide)
    // while the viewer is open. Registered on the modal's own window in the
    // CAPTURE phase and torn down in onClose. preventDefault on the aux-button
    // mousedown suppresses Chromium's native history navigation; the matching
    // auxclick is swallowed too. (The viewer also has ArrowLeft/ArrowRight.)
    this.mouseNavTarget = this.modalEl.ownerDocument.defaultView ?? window;
    this.mouseNavHandler = (e: MouseEvent): void => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.type === "mousedown") this.go(e.button === 3 ? -1 : 1);
    };
    for (const type of ["mousedown", "mouseup", "auxclick"]) {
      this.mouseNavTarget.addEventListener(type, this.mouseNavHandler as EventListener, true);
    }
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("stashpad-media-root");

    // --- header: caption + actions ---
    const header = contentEl.createDiv({ cls: "stashpad-media-header" });
    this.captionEl = header.createDiv({ cls: "stashpad-media-caption" });
    // 0.554.5: the 📍 comments row (filled per slide by renderSpots).
    this.spotsEl = contentEl.createDiv({ cls: "stashpad-media-spots" });
    this.spotsEl.hide();

    // --- body: holds EITHER the stage+rail (view mode) or a browse surface ---
    this.bodyEl = contentEl.createDiv({ cls: "stashpad-media-body" });
    this.stageEl = this.bodyEl.createDiv({ cls: "stashpad-media-stage" });
    this.panEl = this.stageEl.createDiv({ cls: "stashpad-media-pan" });
    this.browseEl = this.bodyEl.createDiv({ cls: "stashpad-media-browse is-hidden" });

    // --- toolbar: its own row above the rail ---
    // Deliberately NOT in the header: up there the controls crowd Obsidian's
    // close X, so a mis-tap closes the viewer instead of zooming. Along the
    // bottom they also fall in easy thumb reach on a phone.
    const actions = contentEl.createDiv({ cls: "stashpad-media-actions" });
    const act = (icon: string, title: string, fn: () => void): HTMLButtonElement => {
      const b = actions.createEl("button", { cls: "stashpad-media-btn" });
      setIcon(b, icon);
      b.title = title;
      b.setAttr("aria-label", title);
      // The stage owns pointer gestures; a button press must never start a pan.
      b.onmousedown = (e) => e.stopPropagation();
      b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); fn(); };
      return b;
    };

    // Kept so the toolbar can hide the transform controls for content that
    // manages its own zoom (a PDF frame) instead of showing dead buttons.
    this.transformBtns = [];
    this.transformBtns.push(act("zoom-out", "Zoom out (−)", () => this.zoomBy(1 / BUTTON_STEP)));
    this.zoomLabelEl = actions.createDiv({ cls: "stashpad-media-zoom" });
    // Click the percentage to toggle between fit and 1:1 — the two zoom levels
    // anyone actually wants, without hunting for a menu.
    this.zoomLabelEl.title = "Click to toggle fit / 100%";
    this.zoomLabelEl.onclick = () => {
      if (Math.abs(this.scale - 1) < 0.01) this.fit();
      else this.setScaleAboutCenter(1);
    };
    this.transformBtns.push(act("zoom-in", "Zoom in (+)", () => this.zoomBy(BUTTON_STEP)));
    this.transformBtns.push(act("rotate-ccw", "Rotate left (Shift+R)", () => this.rotate(-90)));
    this.transformBtns.push(act("rotate-cw", "Rotate right (R)", () => this.rotate(90)));
    this.transformBtns.push(act("maximize", "Fit to window (0)", () => this.fit()));
    // 0.460.0: crop — RASTER images only (svg/other slides hide it). Managed on
    // its own, not in transformBtns, so show() can gate it per-slide by type.
    this.cropBtn = act("crop", "Crop image", () => this.toggleCrop());
    this.cropBtn.toggleClass("is-hidden", true);
    act("external-link", "Open in a new tab", () => {
      const f = this.items[this.idx]?.file;
      if (f) { this.close(); this.onOpenInTab(f); }
    });
    // 0.412.0: open the current file in a NEW Obsidian window (popout), so it can
    // sit alongside the list. Note or attachment alike.
    act("picture-in-picture-2", "Open in a new window", () => {
      const f = this.items[this.idx]?.file;
      if (!f) return;
      this.close();
      try {
        const leaf = this.app.workspace.openPopoutLeaf();
        void leaf.openFile(f, { active: true });
      } catch { this.onOpenInTab(f); } // fall back to a tab if popouts are unavailable
    });
    // 0.443.0 (/dump): open the current file in the OS default app (desktop only —
    // openWithDefaultApp doesn't exist on mobile).
    if (!Platform.isMobile) {
      act("app-window", "Open in the default app", () => {
        const f = this.items[this.idx]?.file;
        if (!f) return;
        this.close();
        try { (this.app as unknown as { openWithDefaultApp?: (p: string) => void }).openWithDefaultApp?.(f.path); } catch { /* ignore */ }
      });
    }
    // 0.444.0 (/dump): reveal the current NOTE slide in the large-text overlay.
    // Only meaningful on a note slide; the handler no-ops on attachment slides.
    this.largeTextBtn = act("scan-text", "Reveal in large text", () => {
      const n = this.current()?.note;
      if (n?.onLargeText) { this.close(); n.onLargeText(); }
    });
    // 0.272.4: copy — the image itself to the clipboard for images, the
    // attachment link for anything else.
    act("copy", "Copy (note/text as text, image to clipboard, else a link)", () => void this.copyCurrent());

    // 0.377.0: reading-width (note slide) + copy-link (note-level).
    try { this.noteNarrow = window.localStorage.getItem("stashpad-preview-narrow") !== "0"; } catch { /* default true */ }
    try { this.imgNarrow = window.localStorage.getItem("stashpad-preview-img-narrow") === "1"; } catch { /* default false */ }
    this.readWidthBtn = act("text", "Toggle reading width / stretch", () => this.toggleReadingWidth());
    this.copyLinkBtn = act("link", "Copy a link to this note", () => void this.copyNoteLink());
    this.jumpParentBtn = act("corner-left-up", "Open the parent note in a new tab", () => {
      const jump = this.noteItem?.note?.onJumpToParent;
      if (jump) { this.close(); jump(); }
    });
    // 0.377.0: save / reveal — for ANY file (note .md or attachment).
    this.fileBtns = [];
    this.fileBtns.push(act("download", "Save a copy…", () => void this.saveCurrent()));
    this.fileBtns.push(act("folder-open", "Show in the system file manager", () => this.revealInSystem()));
    this.fileBtns.push(act("panel-left", "Show in Obsidian's file explorer", () => this.revealInObsidian()));
    // 0.389.0: switch how the current PDF renders — auto → native (browser PDF
    // chrome, allows text selection) → Obsidian's own viewer (works where the
    // native app:// resource comes back blank, e.g. a Windows network-user
    // drive). PDF slides only. Sticky across slides.
    this.pdfSwitchBtn = act("refresh-cw", "Switch PDF render", () => this.cyclePdfRender());
    // 0.377.0: immersive — hide the chrome for distraction-free reading.
    act("maximize", "Immersive (hide the chrome)", () => this.toggleImmersive());

    // View-mode switch. Only meaningful with more than one file — with a single
    // attachment there is nothing to browse, so the whole group is omitted
    // rather than shown as three buttons that all do the same thing.
    if (this.items.length > 1) {
      actions.createDiv({ cls: "stashpad-media-sep" });
      const modeBtn = (m: ViewerMode, icon: string, label: string): void => {
        const b = act(icon, label, () => this.setMode(m));
        b.addClass("stashpad-media-mode");
        this.modeBtns[m] = b;
      };
      modeBtn("view", "image", "Viewer");
      modeBtn("grid", "layout-grid", "Grid");
      modeBtn("details", "list", "Details");
    }

    // 0.376.1: the note's relayed row buttons live at the END of this toolbar, so
    // they sit in the same line as the other controls. Repopulated per slide.
    this.noteActionsEl = actions.createDiv({ cls: "stashpad-media-noteactions stashpad-note-actions is-hidden" });

    // --- prev / next ---
    const nav = (dir: -1 | 1, icon: string, title: string): void => {
      const b = this.stageEl.createEl("button", { cls: `stashpad-media-nav is-${dir < 0 ? "prev" : "next"}` });
      setIcon(b, icon);
      b.title = title;
      b.onmousedown = (e) => e.stopPropagation();
      b.onclick = (e) => { e.preventDefault(); e.stopPropagation(); this.go(dir); };
    };
    if (this.items.length > 1) {
      nav(-1, "chevron-left", "Previous (←)");
      nav(1, "chevron-right", "Next (→)");
    }

    // --- rail ---
    this.railEl = contentEl.createDiv({ cls: "stashpad-media-rail" });
    if (this.items.length <= 1) this.railEl.addClass("is-hidden");

    // 0.377.1: the note item (slide 0, when opened from a note) drives the
    // note-level buttons on every slide.
    this.noteItem = this.items.find((i) => !!i.note) ?? null;
    this.wireGestures();
    this.buildRail();
    this.show();
    this.setMode(this.mode);

    // Take the keyboard so +/-/0/R and the arrows work without a click first.
    // Deferred a tick: focusing during onOpen races Obsidian's own modal focus.
    window.setTimeout(() => this.stageEl.focus(), 0);
  }

  onClose(): void {
    if (this.mouseNavTarget && this.mouseNavHandler) {
      for (const type of ["mousedown", "mouseup", "auxclick"]) {
        this.mouseNavTarget.removeEventListener(type, this.mouseNavHandler as EventListener, true);
      }
    }
    this.mouseNavHandler = undefined;
    this.mouseNavTarget = undefined;
    this.slideNo++;
    this.disposePdfEmbed();
    this.disposeNoteRender();
    this.disposeEmbed();
    this.contentEl.empty();
  }

  /** Tear down the canvas/base embed slide's render, if any. */
  private disposeEmbed(): void {
    if (this.embedComponent) {
      try { this.embedComponent.unload(); } catch { /* ignore */ }
      this.embedComponent = null;
    }
  }

  /** Tear down the note-slide markdown render, if any. */
  private disposeNoteRender(): void {
    if (this.noteComponent) {
      try { this.noteComponent.unload(); } catch { /* ignore */ }
      this.noteComponent = null;
    }
  }

  /** 0.374.0: render the note's own markdown into the stage — scrollable, no
   *  zoom/pan (it's text, not an image). Reuses Obsidian's MarkdownRenderer so
   *  embeds, callouts, tags and links render exactly as in a note. */
  private async renderNoteSlide(note: { id: string; title: string; body: string }): Promise<void> {
    this.mediaEl = null;
    this.sized = true;
    this.scale = 1; this.tx = 0; this.ty = 0;
    this.panEl.addClass("is-note");
    this.applyTransform();
    const host = this.panEl.createDiv({ cls: "stashpad-media-note markdown-rendered" });
    host.toggleClass("is-narrow", this.noteNarrow);
    const comp = new Component();
    comp.load();
    this.noteComponent = comp;
    try {
      const src = this.current()?.file?.path ?? "";
      await renderWithCovers(this.app, note.body || "*(empty note)*", host, src, comp);
    } catch {
      host.setText(note.body);
    }
  }

  /** 0.453.0: render a `.base` (its live table view) via Obsidian's own embed —
   *  the same `![[file]]` mechanism a note uses, so it looks exactly like the base
   *  embedded in a note. Read-only preview, scrollable (its own scroll, no
   *  zoom/pan), consistent with the PDF/text slides. Falls back to the file-fact
   *  card + open-in-tab hatch if the embed throws rather than leaving a blank pane. */
  private async renderEmbedSlide(file: TFile, ext: string, name: string): Promise<void> {
    const live = this.slideGuard();
    this.mediaEl = null;
    this.sized = true;
    this.scale = 1; this.tx = 0; this.ty = 0;
    this.panEl.addClass("is-frame");
    this.applyTransform();
    const host = this.panEl.createDiv({ cls: "stashpad-media-embed markdown-rendered" });
    const comp = new Component();
    comp.load();
    this.embedComponent = comp;
    try {
      await MarkdownRenderer.render(this.app, `![[${file.path}]]`, host, file.path, comp);
    } catch {
      if (live()) this.showFileCard(file, ext, name);
    }
  }

  /** 0.453.0: replace the stage with the labelled file-fact card + an
   *  open-in-a-new-tab escape hatch — the fallback when a slide can't render
   *  (unpreviewable type, or a canvas/base embed that didn't paint). */
  private showFileCard(file: TFile, ext: string, name: string): void {
    this.disposeEmbed();
    this.panEl.empty();
    this.panEl.removeClass("is-frame");
    const ph = this.panEl.createDiv({ cls: "stashpad-media-placeholder" });
    this.renderFileFacts(ph, file, ext);
    ph.createDiv({ cls: "stashpad-media-ph-name", text: name });
    const open = ph.createEl("button", { cls: "mod-cta", text: "Open in a new tab" });
    open.onclick = (e) => {
      e.stopPropagation();
      const f = this.current()?.file;
      if (f) { this.close(); this.onOpenInTab(f); }
    };
    this.mediaEl = null;
    this.sized = true;
    this.scale = 1; this.tx = 0; this.ty = 0;
    this.panEl.addClass("is-placeholder");
    this.applyTransform();
  }

  /** 0.454.0: our OWN read-only canvas preview. Obsidian only renders an embedded
   *  `![[x.canvas]]` as a title card (the node graph needs a live editor leaf), so
   *  instead we parse the canvas JSON ourselves and draw a scaled, fit-to-stage
   *  overview: each node in place (text rendered as markdown, files/links/groups
   *  labelled, colours preserved) with edges as connecting lines. Read-only — the
   *  "Open canvas" button on the badge is the way to the real, editable canvas.
   *  Malformed JSON or an empty canvas falls back to the file-fact card. */
  private async renderCanvasSlide(file: TFile, name: string): Promise<void> {
    const live = this.slideGuard();
    this.mediaEl = null;
    this.sized = true;
    this.scale = 1; this.tx = 0; this.ty = 0;
    this.panEl.addClass("is-frame");
    this.applyTransform();

    let data: { nodes?: unknown; edges?: unknown };
    try { data = JSON.parse(await this.app.vault.cachedRead(file)); }
    catch { if (live()) this.showFileCard(file, "canvas", name); return; }
    // 0.678.0: the user may have moved on during the read; drawn anyway, the
    // canvas ended up on top of the slide they went to.
    if (!live()) return;
    const nodes = (Array.isArray(data?.nodes) ? data.nodes : []) as CanvasNode[];
    const edges = (Array.isArray(data?.edges) ? data.edges : []) as CanvasEdge[];
    const geom = (n: CanvasNode) => ({
      x: n.x, y: n.y,
      w: typeof n.width === "number" ? n.width : 250,
      h: typeof n.height === "number" ? n.height : 60,
    });
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const n of nodes) {
      if (typeof n.x !== "number" || typeof n.y !== "number") continue;
      const g = geom(n);
      minX = Math.min(minX, g.x); minY = Math.min(minY, g.y);
      maxX = Math.max(maxX, g.x + g.w); maxY = Math.max(maxY, g.y + g.h);
    }
    if (!isFinite(minX)) { this.showFileCard(file, "canvas", name); return; }

    const PAD = 48;
    const contentW = (maxX - minX) + PAD * 2;
    const contentH = (maxY - minY) + PAD * 2;
    const ox = -minX + PAD, oy = -minY + PAD;

    const host = this.panEl.createDiv({ cls: "stashpad-canvas-preview" });
    const space = host.createDiv({ cls: "stashpad-canvas-space" });
    space.style.width = `${contentW}px`;
    space.style.height = `${contentH}px`;

    // Edges first (behind nodes), as one SVG in canvas coordinate space.
    const NS = "http://www.w3.org/2000/svg";
    const svg = activeDocument.createElementNS(NS, "svg");
    svg.classList.add("stashpad-canvas-edges");
    svg.setAttribute("width", `${contentW}`);
    svg.setAttribute("height", `${contentH}`);
    space.appendChild(svg);
    const byId = new Map<string, CanvasNode>();
    for (const n of nodes) if (typeof n.id === "string") byId.set(n.id, n);
    const sidePoint = (n: CanvasNode, side?: string): { x: number; y: number } => {
      const g = geom(n);
      const cx = g.x + g.w / 2, cy = g.y + g.h / 2;
      if (side === "top") return { x: cx, y: g.y };
      if (side === "bottom") return { x: cx, y: g.y + g.h };
      if (side === "left") return { x: g.x, y: cy };
      if (side === "right") return { x: g.x + g.w, y: cy };
      return { x: cx, y: cy };
    };
    for (const e of edges) {
      const a = byId.get(e.fromNode), b = byId.get(e.toNode);
      if (!a || !b || typeof a.x !== "number" || typeof b.x !== "number") continue;
      const p1 = sidePoint(a, e.fromSide), p2 = sidePoint(b, e.toSide);
      const line = activeDocument.createElementNS(NS, "line");
      line.setAttribute("x1", `${p1.x + ox}`); line.setAttribute("y1", `${p1.y + oy}`);
      line.setAttribute("x2", `${p2.x + ox}`); line.setAttribute("y2", `${p2.y + oy}`);
      line.classList.add("stashpad-canvas-edge");
      const col = this.canvasColor(e.color);
      if (col) line.setAttribute("stroke", col);
      svg.appendChild(line);
    }

    // Nodes: groups first so they sit behind the cards that live inside them.
    const comp = new Component();
    comp.load();
    this.embedComponent = comp;
    const MAX_MD = 60;
    let mdCount = 0;
    const ordered = [...nodes].sort((a, b) => (a.type === "group" ? 0 : 1) - (b.type === "group" ? 0 : 1));
    for (const n of ordered) {
      if (typeof n.x !== "number" || typeof n.y !== "number") continue;
      const g = geom(n);
      const el = space.createDiv({ cls: `stashpad-canvas-node type-${n.type || "text"}` });
      el.style.left = `${g.x + ox}px`;
      el.style.top = `${g.y + oy}px`;
      el.style.width = `${g.w}px`;
      el.style.height = `${g.h}px`;
      const col = this.canvasColor(n.color);
      if (col) { el.style.borderColor = col; if (n.type !== "group") el.style.setProperty("--sp-canvas-accent", col); }
      if (n.type === "group") {
        if (n.label) el.createDiv({ cls: "stashpad-canvas-grouplabel", text: String(n.label) });
      } else if (n.type === "file") {
        const row = el.createDiv({ cls: "stashpad-canvas-file" });
        const ic = row.createSpan({ cls: "stashpad-canvas-fileicon" });
        const fext = String(n.file || "").split(".").pop() || "";
        setIcon(ic, fileKindFor(fext).icon);
        row.createSpan({ text: String(n.file || "").split("/").pop() || "file" });
      } else if (n.type === "link") {
        el.createDiv({ cls: "stashpad-canvas-link", text: String(n.url || "") });
      } else {
        const body = el.createDiv({ cls: "stashpad-canvas-text markdown-rendered" });
        const txt = String(n.text ?? "");
        if (txt && mdCount < MAX_MD) {
          mdCount++;
          try { await renderWithCovers(this.app, txt, body, file.path, comp); }
          catch { body.setText(txt); }
          if (!live()) return;
        } else body.setText(txt);
      }
    }

    // Fit the whole thing into the stage (scale from centre; never blow tiny
    // canvases up past 1.25x). Re-run on the next frame in case the stage hadn't
    // been laid out yet when we measured.
    const fit = (): void => {
      const availW = this.panEl.clientWidth || 800;
      const availH = this.panEl.clientHeight || 600;
      const s = Math.min(availW / contentW, availH / contentH, 1.25);
      space.style.transform = `scale(${s})`;
    };
    fit();
    window.requestAnimationFrame(fit);

    // Read-only badge + the escape hatch to the real, editable canvas.
    const badge = host.createDiv({ cls: "stashpad-canvas-badge" });
    const nCount = nodes.length, eCount = edges.length;
    badge.createSpan({ text: `Canvas · ${nCount} node${nCount === 1 ? "" : "s"}${eCount ? ` · ${eCount} edge${eCount === 1 ? "" : "s"}` : ""} · read-only` });
    const openBtn = badge.createEl("button", { cls: "stashpad-canvas-open", text: "Open canvas" });
    openBtn.onclick = (e) => {
      e.stopPropagation();
      const f = this.current()?.file;
      if (f) { this.close(); this.onOpenInTab(f); }
    };
  }

  /** JSONCanvas node/edge colour → a CSS colour. `"1".."6"` are Obsidian's canvas
   *  presets; a `#hex` is used verbatim; anything else → null (theme default). */
  private canvasColor(c: unknown): string | null {
    if (typeof c !== "string" || !c) return null;
    // Strict hex only — the value lands in inline styles / a CSS custom property,
    // so never pass an arbitrary string from the (user-editable) canvas JSON.
    if (/^#[0-9a-fA-F]{3,8}$/.test(c)) return c;
    const presets: Record<string, string> = {
      "1": "#fb464c", "2": "#e9973f", "3": "#e0de71",
      "4": "#44cf6e", "5": "#53dfdd", "6": "#a882ff",
    };
    return presets[c] ?? null;
  }

  /** 0.377.0: toggle the current slide between reading width and full width.
   *  0.476.2: images have their OWN state (`imgNarrow`, default full so a photo
   *  still opens fit-to-window) so stretching a photo doesn't also widen your
   *  text preview, and vice-versa. The button acts on whichever is current. */
  private toggleReadingWidth(): void {
    if (this.mediaEl instanceof HTMLImageElement) {
      this.imgNarrow = !this.imgNarrow;
      try { window.localStorage.setItem("stashpad-preview-img-narrow", this.imgNarrow ? "1" : "0"); } catch { /* ignore */ }
      this.fit(); // re-fit to (or away from) the reading-column cap
      return;
    }
    this.noteNarrow = !this.noteNarrow;
    try { window.localStorage.setItem("stashpad-preview-narrow", this.noteNarrow ? "1" : "0"); } catch { /* ignore */ }
    // Applies to whichever text-like slide is current — note or text file.
    this.panEl.querySelector(".stashpad-media-note")?.toggleClass("is-narrow", this.noteNarrow);
    this.panEl.querySelector(".stashpad-media-textwrap")?.toggleClass("is-narrow", this.noteNarrow);
  }

  /** 0.377.0: copy an Obsidian link to the note this preview is about. */
  private async copyNoteLink(): Promise<void> {
    const file = this.noteItem?.file;
    if (!file) return;
    if (await copyText(`[[${file.path}]]`)) notify("Link copied.");
  }

  /** 0.377.0: save a copy of the current file to disk (a plain browser download,
   *  which the desktop app resolves to the OS save flow). */
  private async saveCurrent(): Promise<void> {
    const file = this.current()?.file;
    if (!file) return;
    try {
      const data = await this.app.vault.readBinary(file);
      const url = URL.createObjectURL(new Blob([data]));
      const a = activeDocument.createElement("a");
      a.href = url;
      a.download = file.name;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    } catch (e) {
      notify(`Couldn't save the file: ${(e as Error).message}`);
    }
  }

  /** 0.377.0: reveal the current file in the OS file manager (desktop only). */
  private revealInSystem(): void {
    const file = this.current()?.file;
    if (!file) return;
    const base = (this.app.vault.adapter as unknown as { getBasePath?: () => string }).getBasePath?.();
    const shell = (window as unknown as { require?: (m: string) => { shell?: { showItemInFolder?: (p: string) => void } } }).require?.("electron")?.shell;
    if (base && shell?.showItemInFolder) shell.showItemInFolder(`${base}/${file.path}`);
    else notify("Only available on the desktop app.");
  }

  /** 0.377.0: reveal the current file in Obsidian's own file-explorer sidebar. */
  private revealInObsidian(): void {
    const file = this.current()?.file;
    if (!file) return;
    const fe = (this.app as unknown as { internalPlugins?: { getPluginById?: (id: string) => { instance?: { revealInFolder?: (f: TFile) => void } } } }).internalPlugins?.getPluginById?.("file-explorer");
    if (fe?.instance?.revealInFolder) { this.close(); fe.instance.revealInFolder(file); }
    else notify("The file explorer isn't available.");
  }

  /** 0.377.0: immersive mode — hide the header/toolbar/rail for a clean read. */
  private toggleImmersive(): void {
    this.immersive = !this.immersive;
    this.modalEl.toggleClass("is-immersive", this.immersive);
  }

  /** Tear down the secondary Obsidian PDF embed (unloads PDF.js), if any. */
  private disposePdfEmbed(): void {
    if (this.pdfEmbedComponent) {
      try { this.pdfEmbedComponent.unload(); } catch { /* ignore */ }
      this.pdfEmbedComponent = null;
    }
  }

  /** Counts slides shown; closing counts as one. */
  private slideNo = 0;
  /** Ask while a slide is drawn: is it still the one on screen? Guards async work
   *  against the user moving on mid-flight. By turn, not by file (0.678.0): away
   *  and back to the same file is a new slide, and both would draw. */
  private slideGuard(): () => boolean { const n = this.slideNo; return () => n === this.slideNo; }

  /** 0.371.0: PDF loading in three layers.
   *   1. PRIMARY — point the iframe at the native `app://` resource (fast, and
   *      the viewer's own title bar shows the real filename). Works everywhere
   *      the resource handler can read the file.
   *   2. SECONDARY — when a probe of that resource comes back empty / errors
   *      (seen on a Windows network-USER drive, where `app://` serves nothing
   *      even though the file is readable), fall back to Obsidian's OWN PDF
   *      viewer via a markdown embed (`![[file]]`). That reads through
   *      Obsidian's file layer — the same path its normal PDF tab uses, which
   *      the user confirmed works on those drives.
   *   3. TERTIARY — if even the embed can't resolve the file, show a fallback
   *      card with "Open in a new tab" + "Retry" rather than a blank pane.
   *  Guards throughout against the user navigating to another slide mid-flight. */
  /** 0.389.0: cycle the PDF render engine (auto → native → obsidian → auto) and
   *  re-render the current slide. A short notice names the mode picked. */
  private cyclePdfRender(): void {
    const order: Array<typeof this.pdfRenderMode> = ["auto", "native", "obsidian"];
    this.pdfRenderMode = order[(order.indexOf(this.pdfRenderMode) + 1) % order.length];
    const label = this.pdfRenderMode === "auto" ? "Auto" : this.pdfRenderMode === "native" ? "Native (selectable text)" : "Obsidian viewer";
    notify(`PDF render: ${label}`);
    this.show();
  }

  private async loadPdfFrame(frame: HTMLIFrameElement, file: TFile, ext: string, name: string): Promise<void> {
    const live = this.slideGuard();
    const page = this.current()?.page;
    const rp = this.app.vault.getResourcePath(file);

    // Forced Obsidian embed — skip the native iframe entirely (used where the
    // app:// resource serves blank). Remove the empty iframe first.
    if (this.pdfRenderMode === "obsidian") {
      frame.remove();
      if (await this.renderPdfViaObsidian(file)) return;
      if (!live()) return;
      this.showPdfFallback(file, ext, name, "Obsidian's PDF viewer couldn't resolve this file. It may still be syncing to this device.");
      return;
    }

    // 0.678.0: not for a slide only passed by. A frame taken away as its load
    // starts makes Obsidian's main process throw (it reads the gone frame's
    // origin), and the user gets a system error box that blocks the app.
    await new Promise((r) => window.setTimeout(r, PDF_SETTLE_MS));
    if (!live()) return;

    frame.src = page ? `${rp}#page=${page}` : rp; // primary / native
    // Forced native — the browser PDF chrome (which allows text selection). No
    // probe, no fallback: the user chose this explicitly.
    if (this.pdfRenderMode === "native") return;

    // Auto: probe the native resource; fall back to Obsidian's viewer, then a card.
    let primaryOk = false;
    try {
      const resp = await fetch(rp);
      primaryOk = resp.ok && (await resp.blob()).size > 0;
    } catch { primaryOk = false; }
    if (primaryOk || !live()) return;

    // Secondary: Obsidian's own viewer.
    if (await this.renderPdfViaObsidian(file)) return;
    if (!live()) return;

    // Tertiary: fallback card.
    this.showPdfFallback(file, ext, name, "This PDF couldn't be loaded for preview. It may still be syncing to this device.");
  }

  /** Secondary PDF render: Obsidian's own PDF viewer, embedded via
   *  MarkdownRenderer. Returns true when the embed resolved the file. */
  private async renderPdfViaObsidian(file: TFile): Promise<boolean> {
    const live = this.slideGuard();
    const page = this.current()?.page;
    try {
      this.disposePdfEmbed();
      this.panEl.empty();
      this.panEl.removeClass("is-placeholder");
      this.panEl.addClass("is-frame");
      const host = this.panEl.createDiv({ cls: "stashpad-media-pdf-embed markdown-rendered" });
      const comp = new Component();
      comp.load();
      this.pdfEmbedComponent = comp;
      await MarkdownRenderer.render(this.app, `![[${file.path}${page ? `#page=${page}` : ""}]]`, host, file.path, comp);
      // Embeds resolve asynchronously; give Obsidian a moment to populate.
      await new Promise((r) => window.setTimeout(r, 300));
      if (!live()) return true; // navigated away — treat as handled
      const embed = host.querySelector(".internal-embed");
      // Resolved (link found) and not marked unresolved → the PDF viewer will
      // paint even if PDF.js hasn't finished its first page yet.
      return !!embed && !embed.classList.contains("is-unresolved");
    } catch {
      return false;
    }
  }

  /** Tertiary fallback card. */
  private showPdfFallback(file: TFile, ext: string, name: string, hint: string): void {
    this.disposePdfEmbed();
    this.panEl.empty();
    this.panEl.removeClass("is-frame");
    const ph = this.panEl.createDiv({ cls: "stashpad-media-placeholder" });
    this.renderFileFacts(ph, file, ext);
    ph.createDiv({ cls: "stashpad-media-ph-name", text: name });
    ph.createDiv({ cls: "stashpad-media-ph-hint", text: hint });
    const actions = ph.createDiv({ cls: "stashpad-media-ph-actions" });
    const openBtn = actions.createEl("button", { cls: "mod-cta", text: "Open in a new tab" });
    openBtn.onclick = (e) => { e.stopPropagation(); this.close(); this.onOpenInTab(file); };
    const retryBtn = actions.createEl("button", { text: "Retry" });
    retryBtn.onclick = (e) => { e.stopPropagation(); this.show(); };
    this.mediaEl = null;
    this.sized = true;
    this.scale = 1; this.tx = 0; this.ty = 0;
    this.panEl.addClass("is-placeholder");
    this.applyTransform();
  }

  /** 0.272.4: right-click menu for the (non-pdf) stage — Copy + Open. */
  private openStageMenu(e: MouseEvent, file: TFile): void {
    const m = new Menu();
    m.addItem((i) => i.setTitle("Copy image").setIcon("copy").onClick(() => void this.copyCurrent()));
    m.addItem((i) => i.setTitle("Open in a new tab").setIcon("external-link").onClick(() => { this.close(); this.onOpenInTab(file); }));
    m.showAtMouseEvent(e);
  }

  /** Copy the current item: the IMAGE itself to the clipboard for an image, or
   *  the attachment link for anything else. */
  private async copyCurrent(): Promise<void> {
    const item = this.items[this.idx];
    // 0.474.1: the NOTE slide copies the note's TEXT (it used to copy a `![[…]]`
    // link — the copy button only ever handled images/links). `note.body` is the
    // already-frontmatter-stripped markdown shown on the slide.
    if (item?.note) {
      if (await copyText(item.note.body ?? "")) notify("Note text copied.");
      return;
    }
    const file = item?.file;
    if (!file) { notify("Nothing to copy."); return; }
    const ext = file.extension.toLowerCase();
    if (VIEWER_IMG_EXT.has(ext) && this.mediaEl instanceof HTMLImageElement && this.mediaEl.naturalWidth) {
      try {
        const canvas = activeDocument.createElement("canvas");
        canvas.width = this.mediaEl.naturalWidth;
        canvas.height = this.mediaEl.naturalHeight;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("no drawing context");
        ctx.drawImage(this.mediaEl, 0, 0);
        const blob: Blob = await new Promise((res, rej) =>
          canvas.toBlob((b) => (b ? res(b) : rej(new Error("could not encode the image"))), "image/png"));
        await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
        notify("Image copied to the clipboard.");
      } catch (err) {
        notify(`Couldn't copy the image: ${(err as Error).message}`);
      }
      return;
    }
    // 0.474.1: text-based attachments (md/txt/csv/json/code/…) copy their
    // CONTENTS, not a link — the button used to copy `![[file]]` for everything
    // that wasn't an image, which was useless for a text file you wanted to grab.
    if (VIEWER_TEXT_EXT.has(ext)) {
      try { if (await copyText(await this.app.vault.cachedRead(file))) notify("Text copied."); }
      catch { notify("Couldn't copy the file text."); }
      return;
    }
    // Everything else (PDF, other embeds, binaries): copy an embed link.
    if (await copyText(`![[${file.path}]]`)) notify("Attachment link copied.");
  }

  // ---------- items ----------

  private current(): MediaItem | null { return this.items[this.idx] ?? null; }

  private spotsEl: HTMLElement | null = null;
  /** 0.554.5: "📍 3 comments on this file ▾" (a list; pick one to see it in the
   *  Showcase) + "📍 Comment on this". Only for an image or PDF slide, and only
   *  when the opener passed a SpotComments hook. */
  private renderSpots(item: MediaItem | null): void {
    const el = this.spotsEl;
    if (!el) return;
    el.empty();
    const file = item && !item.note ? item.file : null;
    const ext = file?.extension.toLowerCase() ?? "";
    if (!this.spot || !file || !(isImageExt(ext) || ext === "pdf")) { el.hide(); return; }
    const spot = this.spot;
    const list = spot.list(file);
    el.show();
    if (list.length) {
      const open = list.filter((c) => !c.resolved).length;
      const b = el.createEl("button", { cls: "stashpad-media-spots-btn", attr: { "aria-haspopup": "menu" } });
      b.createSpan({ text: "📍", attr: { "aria-hidden": "true" } });
      b.createSpan({ text: `${list.length} comment${list.length === 1 ? "" : "s"} on this file${open ? ` · ${open} to resolve` : ""}` });
      b.createSpan({ text: "▾", attr: { "aria-hidden": "true" } });
      b.onclick = () => {
        const m = new Menu();
        list.forEach((c) => m.addItem((it) => it
          .setTitle(`${c.author}: ${Array.from(c.text).slice(0, 60).join("")}${c.page ? ` · p. ${c.page}` : ""}${c.resolved ? " ✓" : ""}`)
          .setIcon(c.resolved ? "check-circle-2" : c.pinned ? "map-pin" : "message-square")
          .onClick(() => { this.close(); spot.open(c.id); })));
        const r = b.getBoundingClientRect();
        m.showAtPosition({ x: r.left, y: r.bottom + 4 }, b.doc);
      };
    } else {
      el.createSpan({ cls: "stashpad-media-spots-none", text: "No comments on this file yet." });
    }
    const add = el.createEl("button", { cls: "stashpad-media-spots-btn" });
    add.createSpan({ text: "📍", attr: { "aria-hidden": "true" } });
    add.createSpan({ text: "Comment on this" });
    add.setAttr("aria-label", "Comment on this: opens the Showcase, then click the spot");
    add.onclick = () => { this.close(); spot.comment(file); };
  }

  private go(dir: -1 | 1): void {
    // Cropping is a modal sub-mode: paging away would silently drop the frame.
    if (this.cropping) return;
    if (this.items.length < 2) return;
    // Wrap: a rail is a loop, and hitting a dead end on a 2-image note is worse
    // than wrapping.
    this.idx = (this.idx + dir + this.items.length) % this.items.length;
    this.show();
  }

  private show(): void {
    this.slideNo++;
    const item = this.current();
    this.disposePdfEmbed();
    this.disposeNoteRender();
    this.disposeEmbed();
    this.panEl.empty();
    this.panEl.removeClass("is-placeholder");
    this.panEl.removeClass("is-frame");
    this.panEl.removeClass("is-note");
    this.mediaEl = null;
    this.sized = false;
    this.rotation = 0;
    this.naturalW = 0;
    this.naturalH = 0;

    // 0.374.0: a note slide (slide 0 of a note preview) captions with the note's
    // title, not a filename.
    const name = item ? (item.note ? item.note.title : mediaItemName(item)) : "";
    this.captionEl.empty();
    this.captionEl.createSpan({ cls: "stashpad-media-name", text: name });
    this.renderSpots(item);
    if (this.items.length > 1) {
      this.captionEl.createSpan({
        cls: "stashpad-media-count",
        text: `${this.idx + 1} / ${this.items.length}`,
      });
    }
    // 0.376.1: relay the note's row action buttons (react / quick / custom / ⋮)
    // into the END of the bottom toolbar for a note slide, so they line up with
    // the other controls. Cleared/hidden for attachment slides.
    // 0.377.1: note-LEVEL controls persist on EVERY slide (the whole preview is
    // about one note) — the relayed action cluster, copy-link and jump-parent
    // stay put whether you're on the note or one of its attachments. The action
    // cluster is populated once.
    const nc = this.noteItem;
    if (nc?.note?.actions && !this.noteActionsEl.childElementCount) nc.note.actions(this.noteActionsEl);
    this.noteActionsEl.toggleClass("is-hidden", !nc);
    this.copyLinkBtn.toggleClass("is-hidden", !nc);
    this.jumpParentBtn.toggleClass("is-hidden", !nc?.note?.onJumpToParent);
    // 0.474.2 / 0.476.2: reading width applies to the note slide, text-file slides
    // AND images — all otherwise span the whole stage.
    const rwExt = item?.file?.extension.toLowerCase() ?? "";
    const readWidthApplies = !!item?.note || VIEWER_TEXT_EXT.has(rwExt) || VIEWER_IMG_EXT.has(rwExt);
    this.readWidthBtn.toggleClass("is-hidden", !readWidthApplies);
    this.largeTextBtn.toggleClass("is-hidden", !item?.note?.onLargeText);
    // Save / reveal apply to the CURRENT file — note `.md` or attachment alike.
    for (const b of this.fileBtns) b.toggleClass("is-hidden", !item?.file);
    // Switch-render is PDF-only; shown in the PDF branch below, hidden elsewhere.
    this.pdfSwitchBtn.toggleClass("is-hidden", true);
    // Crop is raster-image only; revealed in the image branch below. A slide
    // change while cropping tears the frame down first (it lives in screen space
    // and would otherwise hang over the next slide).
    if (this.cropping) this.exitCrop();
    this.cropBtn.toggleClass("is-hidden", true);

    if (!item) return;
    const ext = (item.path.split(".").pop() ?? "").toLowerCase();

    // 0.374.0: the NOTE ITSELF — render its markdown, scrollable, as the stage.
    if (item.note) {
      void this.renderNoteSlide(item.note);
      this.paintRailSelection();
      return;
    }

    if (!item.file) {
      // Broken link — say so rather than showing an empty stage that reads as
      // a rendering bug.
      // 0.245.0: a broken link opens the viewer like anything else rather than
      // bouncing the click — the modal is where you find out WHY it is broken,
      // and it is also how you reach the rest of the note's files.
      const miss = this.panEl.createDiv({ cls: "stashpad-media-placeholder" });
      this.renderFileFacts(miss, null, item.path.split(".").pop() ?? "");
      miss.createDiv({ cls: "stashpad-media-ph-name", text: item.path });
      this.sized = true;
      this.scale = 1; this.tx = 0; this.ty = 0;
      this.panEl.addClass("is-placeholder");
      this.applyTransform();
      this.paintRailSelection();
      return;
    }

    if (VIEWER_IMG_EXT.has(ext)) {
      const img = this.panEl.createEl("img", { cls: "stashpad-media-img" });
      img.src = this.app.vault.getResourcePath(item.file);
      img.alt = item.path;
      img.draggable = false;
      this.mediaEl = img;
      // 0.272.4: right-click an image → Copy (a PDF is an iframe with its own
      // menu, so this is images / other non-pdf stage content only).
      img.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); if (item.file) this.openStageMenu(e, item.file); };
      // 0.460.0: crop is offered for RASTER images only — cropping rasterizes via
      // <canvas> + createImageBitmap, which is unreliable for SVG (and a GIF
      // yields a single static frame, which is fine).
      this.cropBtn.toggleClass("is-hidden", ext === "svg");
      const live = this.slideGuard();
      const onReady = (): void => {
        if (!live()) return;
        this.naturalW = img.naturalWidth || img.clientWidth;
        this.naturalH = img.naturalHeight || img.clientHeight;
        this.sized = true;
        this.fit();
      };
      if (img.complete && img.naturalWidth) onReady();
      else {
        img.onload = onReady;
        // A decode failure must not leave a blank stage with no explanation.
        img.onerror = () => {
          if (!live()) return;
          this.panEl.empty();
          const bad = this.panEl.createDiv({ cls: "stashpad-media-placeholder" });
          bad.createDiv({ cls: "stashpad-media-ph-ext", text: ext.toUpperCase() || "?" });
          bad.createDiv({ cls: "stashpad-media-ph-name", text: `Couldn't display ${name}` });
          this.mediaEl = null;
          this.sized = true;
          this.scale = 1; this.tx = 0; this.ty = 0;
          this.panEl.addClass("is-placeholder");
          this.applyTransform();
        };
      }
    } else if (VIEWER_PDF_EXT.has(ext)) {
      this.pdfSwitchBtn.toggleClass("is-hidden", false);
      const frame = this.panEl.createEl("iframe", { cls: "stashpad-media-pdf" });
      frame.setAttr("title", name);
      // The embedded viewer owns its own scrolling, paging and zoom. Our
      // transform must stay at identity or we would be scaling a scaled
      // viewer, and the toolbar's zoom/rotate are meaningless here — they are
      // hidden rather than left present and inert.
      this.mediaEl = null;
      this.sized = true;
      this.scale = 1; this.tx = 0; this.ty = 0;
      this.panEl.addClass("is-frame");
      this.applyTransform();
      // 0.371.0: load the PDF through an in-memory blob rather than pointing the
      // iframe straight at the `app://` resource path. Two payoffs: (1) it
      // sidesteps a class of "renders in a tab but the preview is blank"
      // failures seen on synced / network vaults, where the cache-busted
      // resource URL serves an empty response even though the bytes are on disk;
      // (2) when the bytes genuinely can't be read (still syncing, permission
      // dropped), the fetch fails and we show a real fallback with an escape
      // hatch instead of a silently blank pane.
      void this.loadPdfFrame(frame, item.file, ext, name);
    } else if (ext === "canvas") {
      void this.renderCanvasSlide(item.file, name);
    } else if (VIEWER_EMBED_EXT.has(ext)) {
      void this.renderEmbedSlide(item.file, ext, name);
    } else if (VIEWER_TEXT_EXT.has(ext)) {
      void this.showTextPreview(item.file, ext);
    } else {
      // Non-image, non-PDF, non-text, non-embed: a labelled card plus the escape
      // hatch. (Placeholders are laid out by flexbox inside a stage-sized box, so
      // they need no transform of their own.)
      this.showFileCard(item.file, ext, name);
    }
    this.paintRailSelection();
  }

  /** Text slide: a first-class stage alongside image and PDF, so prev/next and
   *  the rail land on it normally instead of it being a special case.
   *
   *  Sliced BEFORE it reaches the DOM — dropping a multi-megabyte log into a
   *  <pre> in one go is what makes a viewer feel broken, and a preview is for
   *  recognition, not reading. Expanded, the text SCROLLS inside its own box
   *  rather than growing the modal, so the toolbar and rail stay put. */
  private async showTextPreview(file: TFile, ext: string): Promise<void> {
    const live = this.slideGuard();
    const cap = textPreviewChars(Platform.isMobile);
    const wrap = this.panEl.createDiv({ cls: "stashpad-media-textwrap" });
    wrap.toggleClass("is-narrow", this.noteNarrow); // 0.474.2: reading width for text files too
    this.renderFileFacts(wrap, file, ext);
    const pre = wrap.createEl("pre", { cls: "stashpad-media-text" });
    const code = pre.createEl("code");
    code.setText("Loading\u2026");
    // Transform controls act on mediaEl; a text slide has none, so they hide
    // themselves exactly as they do for a PDF.
    this.mediaEl = null;
    this.sized = true;
    this.scale = 1; this.tx = 0; this.ty = 0;
    this.panEl.addClass("is-frame");
    this.applyTransform();

    let raw = "";
    try { raw = await this.app.vault.cachedRead(file); }
    catch { code.setText("Couldn't read this file."); return; }
    // The user may have navigated while the read was in flight.
    if (!live()) return;

    const truncated = raw.length > cap;
    let expanded = false;
    const paint = (): void => { code.setText(expanded || !truncated ? raw : raw.slice(0, cap)); };
    paint();
    if (!truncated) return;

    const bar = wrap.createDiv({ cls: "stashpad-media-textmore" });
    const btn = bar.createEl("button", { cls: "stashpad-media-textbtn" });
    const count = bar.createSpan({ cls: "stashpad-media-textcount" });
    const sync = (): void => {
      btn.setText(expanded ? "Show less" : "Show all");
      count.setText(expanded
        ? `${raw.length.toLocaleString()} characters`
        : `showing ${cap.toLocaleString()} of ${raw.length.toLocaleString()}`);
    };
    sync();
    btn.onclick = (e) => {
      e.stopPropagation();
      expanded = !expanded;
      paint();
      sync();
      if (!expanded) pre.scrollTop = 0;
    };
  }

  /** Name / type / size / modified for a file the viewer cannot show as an
   *  image. Shared by the text slide, the generic card and the missing-file
   *  case so all three say the same things in the same order. */
  private renderFileFacts(host: HTMLElement, file: TFile | null, ext: string): void {
    const kind = fileKindFor(ext);
    const strip = host.createDiv({ cls: "stashpad-media-facts" });
    const icon = strip.createDiv({ cls: "stashpad-media-factsicon" });
    icon.style.setProperty("--stashpad-file-color", kind.color);
    setIcon(icon, kind.icon);
    const meta = strip.createDiv({ cls: "stashpad-media-factsmeta" });
    meta.createDiv({ cls: "stashpad-media-factstype", text: file ? kind.label : "Missing file" });
    meta.createDiv({
      cls: "stashpad-media-factsline",
      text: file
        ? `${formatBytes(file.stat.size)} \u00b7 modified ${formatWhen(file.stat.mtime)}`
        : "This attachment could not be found in the vault.",
    });
  }

  // ---------- view modes ----------

  private setMode(m: ViewerMode): void {
    this.mode = m;
    const browsing = m !== "view";
    this.stageEl.toggleClass("is-hidden", browsing);
    this.railEl.toggleClass("is-hidden", browsing || this.items.length <= 1);
    this.browseEl.toggleClass("is-hidden", !browsing);
    // 0.554.5: the 📍 row describes the slide on stage — not shown while browsing.
    this.spotsEl?.toggleClass("is-hidden", browsing);
    for (const key of Object.keys(this.modeBtns) as ViewerMode[]) {
      this.modeBtns[key]?.toggleClass("is-active", key === m);
    }
    // Zoom/rotate belong to the stage; in a browse mode they act on something
    // that is not on screen, so hide them rather than leave them inert.
    for (const b of this.transformBtns) b.toggleClass("is-hidden", browsing || !this.mediaEl);
    this.zoomLabelEl.toggleClass("is-hidden", browsing || !this.mediaEl);
    if (m === "grid") this.buildGrid();
    else if (m === "details") this.buildDetails();
    else this.applyTransform();
  }

  /** Open a file from a browse view: switch back to viewing it. Browsing is for
   *  FINDING; the moment you pick something you want to look at it. */
  private openFromBrowse(i: number): void {
    this.idx = i;
    this.setMode("view");
    this.show();
  }

  private buildGrid(): void {
    this.browseEl.empty();
    this.browseEl.removeClass("is-details");
    const grid = this.browseEl.createDiv({ cls: "stashpad-media-grid" });
    this.items.forEach((item, i) => {
      const cell = grid.createDiv({ cls: "stashpad-media-gridcell" });
      if (i === this.idx) cell.addClass("is-active");
      const ext = (item.path.split(".").pop() ?? "").toLowerCase();
      const thumb = cell.createDiv({ cls: "stashpad-media-gridthumb" });
      if (item.file && VIEWER_IMG_EXT.has(ext)) {
        const img = thumb.createEl("img");
        img.src = this.app.vault.getResourcePath(item.file);
        img.draggable = false;
        img.alt = item.path;
      } else {
        const kind = fileKindFor(ext);
        thumb.style.setProperty("--stashpad-file-color", kind.color);
        thumb.addClass("is-badge");
        setIcon(thumb, kind.icon);
      }
      cell.createDiv({ cls: "stashpad-media-gridname", text: mediaItemName(item) });
      if (!item.file) cell.addClass("is-missing");
      cell.onclick = (e) => { e.stopPropagation(); this.openFromBrowse(i); };
    });
  }

  /** Windows Explorer's Details view: one row per file, sortable columns. */
  private buildDetails(): void {
    this.browseEl.empty();
    this.browseEl.addClass("is-details");
    const table = this.browseEl.createDiv({ cls: "stashpad-media-details" });

    const head = table.createDiv({ cls: "stashpad-media-detailrow is-head" });
    const COLS: Array<[typeof this.sortKey, string]> = [
      ["name", "Name"], ["type", "Type"], ["size", "Size"], ["modified", "Modified"],
    ];
    for (const [key, label] of COLS) {
      const th = head.createDiv({ cls: `stashpad-media-cell is-${key}` });
      th.setText(label);
      if (this.sortKey === key) th.createSpan({ cls: "stashpad-media-sortcaret", text: this.sortAsc ? " ▲" : " ▼" });
      th.onclick = (e) => {
        e.stopPropagation();
        // Clicking the active column flips direction; a new column starts
        // ascending — the behaviour every file manager has.
        if (this.sortKey === key) this.sortAsc = !this.sortAsc;
        else { this.sortKey = key; this.sortAsc = true; }
        this.buildDetails();
      };
    }

    // Sort INDICES, not the items array — this.idx points into the original
    // order, and reordering the array under it would select the wrong file.
    const order = this.items.map((_, i) => i);
    const kindOf = (i: number) => fileKindFor(this.items[i].path.split(".").pop() ?? "").label;
    const sizeOf = (i: number) => this.items[i].file?.stat.size ?? -1;
    const mtimeOf = (i: number) => this.items[i].file?.stat.mtime ?? -1;
    const nameOf = (i: number) => (this.items[i].path.split("/").pop() ?? "").toLowerCase();
    order.sort((a, b) => {
      let r = 0;
      if (this.sortKey === "name") r = nameOf(a).localeCompare(nameOf(b));
      else if (this.sortKey === "type") r = kindOf(a).localeCompare(kindOf(b)) || nameOf(a).localeCompare(nameOf(b));
      else if (this.sortKey === "size") r = sizeOf(a) - sizeOf(b);
      else r = mtimeOf(a) - mtimeOf(b);
      return this.sortAsc ? r : -r;
    });

    for (const i of order) {
      const item = this.items[i];
      const ext = (item.path.split(".").pop() ?? "").toLowerCase();
      const kind = fileKindFor(ext);
      const row = table.createDiv({ cls: "stashpad-media-detailrow" });
      if (i === this.idx) row.addClass("is-active");
      if (!item.file) row.addClass("is-missing");

      const nameCell = row.createDiv({ cls: "stashpad-media-cell is-name" });
      const icon = nameCell.createDiv({ cls: "stashpad-media-detailicon" });
      icon.style.setProperty("--stashpad-file-color", kind.color);
      setIcon(icon, kind.icon);
      nameCell.createSpan({ text: mediaItemName(item) });

      row.createDiv({ cls: "stashpad-media-cell is-type", text: item.file ? kind.label : "Missing" });
      row.createDiv({ cls: "stashpad-media-cell is-size", text: item.file ? formatBytes(item.file.stat.size) : "—" });
      row.createDiv({ cls: "stashpad-media-cell is-modified", text: item.file ? formatWhen(item.file.stat.mtime) : "—" });

      row.onclick = (e) => { e.stopPropagation(); this.openFromBrowse(i); };
    }
  }

  // ---------- rail ----------

  private buildRail(): void {
    this.railEl.empty();
    this.items.forEach((item, i) => {
      const cell = this.railEl.createDiv({ cls: "stashpad-media-railcell" });
      cell.title = item.path;
      const ext = (item.path.split(".").pop() ?? "").toLowerCase();
      if (item.note) {
        // 0.374.0: the note-itself slide — a distinct badge + the note title, so
        // it reads as "the note" rather than a `.md` file in the rail.
        // 0.467.0 (/dump): the accent file-text icon already reads as "the note",
        // so the "NOTE" caps label under it was redundant — use the icon alone.
        const badge = cell.createDiv({ cls: "stashpad-media-railbadge is-note" });
        setIcon(badge, "file-text");
        cell.title = item.note.title;
        cell.onclick = (e) => { e.stopPropagation(); this.idx = i; this.show(); };
        return;
      }
      if (item.file && VIEWER_IMG_EXT.has(ext)) {
        const t = cell.createEl("img", { cls: "stashpad-media-railimg" });
        t.src = this.app.vault.getResourcePath(item.file);
        t.draggable = false;
        t.alt = item.path;
      } else {
        // 0.239.0: the same typed badge the note's rail uses, so a file looks
        // the same in both places instead of being a coloured icon in one and
        // four grey letters in the other.
        const kind = fileKindFor(ext);
        const badge = cell.createDiv({ cls: "stashpad-media-railbadge" });
        badge.style.setProperty("--stashpad-file-color", kind.color);
        setIcon(badge, kind.icon);
        badge.createSpan({ cls: "stashpad-media-railext", text: (ext || "?").toUpperCase() });
        cell.title = `${mediaItemName(item)} — ${kind.label}`;
        if (!item.file) cell.addClass("is-missing");
      }
      cell.onclick = (e) => {
        e.stopPropagation();
        this.idx = i;
        this.show();
      };
    });
  }

  private paintRailSelection(): void {
    const cells = Array.from(this.railEl.children) as HTMLElement[];
    cells.forEach((c, i) => c.toggleClass("is-active", i === this.idx));
    cells[this.idx]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  // ---------- transform ----------

  private applyTransform(): void {
    // Outer element: pan + zoom, origin at 0 0 so the wheel maths below is a
    // straight linear solve.
    this.panEl.style.transform = `translate(${this.tx}px, ${this.ty}px) scale(${this.scale})`;
    // Inner element: rotation only, about its own centre.
    if (this.mediaEl) this.mediaEl.style.transform = `rotate(${this.rotation}deg)`;
    this.zoomLabelEl.setText(`${Math.round(this.scale * 100)}%`);
    // Transform controls only make sense for content WE transform.
    const transformable = !!this.mediaEl;
    for (const b of this.transformBtns) b.toggleClass("is-hidden", !transformable);
    this.zoomLabelEl.toggleClass("is-hidden", !transformable);
    this.stageEl.toggleClass("is-zoomed", this.scale > this.fitScale() + 0.001);
  }

  /** Scale at which the current image fits the stage, accounting for rotation
   *  (a 90°-rotated image swaps the axes it has to fit within). */
  private fitScale(): number {
    if (!this.naturalW || !this.naturalH) return 1;
    const r = this.stageEl.getBoundingClientRect();
    if (!r.width || !r.height) return 1;
    const quarterTurned = Math.abs(this.rotation % 180) === 90;
    const w = quarterTurned ? this.naturalH : this.naturalW;
    const h = quarterTurned ? this.naturalW : this.naturalH;
    // 0.476.2: the reading-width toggle constrains IMAGES too — cap the fit WIDTH
    // to the reading column so a photo doesn't span the whole window. Toggle off
    // (noteNarrow=false) restores full fit-to-window. Images only; a note/text
    // slide has no mediaEl and narrows via CSS instead.
    const fitW = (this.mediaEl instanceof HTMLImageElement && this.imgNarrow)
      ? Math.min(r.width, READING_WIDTH_PX)
      : r.width;
    // Never scale a small image UP to fill the stage — blowing a 40px icon up
    // to full screen is not "fit", it is a blurry mess.
    return Math.min(fitW / w, r.height / h, 1);
  }

  /** Fit AND centre. Centring is separate from scaling on purpose: the pan
   *  element is absolutely positioned at the stage's top-left, so setting a fit
   *  scale alone leaves the image hugging the corner with dead space below it.
   *
   *  Centring the LAYOUT box also centres the rotated image: CSS rotation about
   *  `center center` does not move the element's centre, and rotation lives on
   *  the inner img whose layout box stays naturalW x naturalH regardless. */
  private fit(): void {
    if (!this.sized) return;
    this.scale = this.fitScale();
    this.centerInStage();
    this.applyTransform();
  }

  private centerInStage(): void {
    const r = this.stageEl.getBoundingClientRect();
    if (!this.naturalW || !this.naturalH || !r.width) { this.tx = 0; this.ty = 0; return; }
    this.tx = (r.width - this.naturalW * this.scale) / 2;
    this.ty = (r.height - this.naturalH * this.scale) / 2;
  }

  /** Set an absolute scale, keeping the stage centre fixed. */
  private setScaleAboutCenter(next: number): void {
    const r = this.stageEl.getBoundingClientRect();
    this.zoomAbout(next, r.width / 2, r.height / 2);
  }

  private zoomBy(factor: number): void {
    const r = this.stageEl.getBoundingClientRect();
    this.zoomAbout(this.scale * factor, r.width / 2, r.height / 2);
  }

  /** The core of cursor-anchored zoom: the point (px, py) — in STAGE
   *  coordinates — must sit on the same pixel of the image before and after.
   *
   *  A point p maps to `p * scale + t`. Requiring the image point under the
   *  cursor to be unchanged gives `t' = p - (p - t) * (next / scale)`.
   *  That is what makes scrolling over a corner zoom INTO that corner rather
   *  than into the middle. */
  private zoomAbout(nextRaw: number, px: number, py: number): void {
    const next = Math.max(MIN_SCALE, Math.min(MAX_SCALE, nextRaw));
    if (next === this.scale) return;
    const k = next / this.scale;
    this.tx = px - (px - this.tx) * k;
    this.ty = py - (py - this.ty) * k;
    this.scale = next;
    this.applyTransform();
  }

  private rotate(deg: number): void {
    this.rotation = (this.rotation + deg) % 360;
    if (this.rotation < 0) this.rotation += 360;
    // Re-fit after a quarter turn: the image now has to fit a different axis,
    // and leaving the old scale usually pushes it off-stage.
    this.fit();
  }

  // ---------- crop ----------

  private toggleCrop(): void {
    if (this.cropping) { this.exitCrop(); return; }
    if (!this.mediaEl || !this.sized) return;
    this.enterCrop();
  }

  private enterCrop(): void {
    this.cropping = true;
    this.stageEl.addClass("is-cropping");
    this.cropBtn.addClass("is-active");
    // Seed the frame from the image's on-screen footprint (inset ~8%), clamped to
    // the stage — so it starts over the picture, not the letterboxed background.
    // Rotation swaps the footprint's axes. You then drag/resize it, and pinch/pan
    // the image behind it.
    const r = this.stageEl.getBoundingClientRect();
    const quarter = Math.abs(this.rotation % 180) === 90;
    const imgW = (quarter ? this.naturalH : this.naturalW) * this.scale;
    const imgH = (quarter ? this.naturalW : this.naturalH) * this.scale;
    // Image is centered by centerInStage(); its footprint centers on the stage.
    const fx = Math.max(0, (r.width - imgW) / 2);
    const fy = Math.max(0, (r.height - imgH) / 2);
    const fw = Math.min(imgW, r.width);
    const fh = Math.min(imgH, r.height);
    const w = Math.round(fw * 0.84);
    const h = Math.round(fh * 0.84);
    this.cropRect = {
      x: Math.round(fx + (fw - w) / 2),
      y: Math.round(fy + (fh - h) / 2),
      w: Math.max(32, w),
      h: Math.max(32, h),
    };
    this.buildCropOverlay();
  }

  private exitCrop(): void {
    this.cropping = false;
    this.stageEl.removeClass("is-cropping");
    this.cropBtn.removeClass("is-active");
    this.cropOverlayEl?.remove();
    this.cropOverlayEl = null;
    this.cropBoxEl = null;
    this.cropRect = null;
  }

  private buildCropOverlay(): void {
    const overlay = this.stageEl.createDiv({ cls: "stashpad-crop-overlay" });
    this.cropOverlayEl = overlay;
    const box = overlay.createDiv({ cls: "stashpad-crop-box" });
    this.cropBoxEl = box;
    box.createDiv({ cls: "stashpad-crop-grid" });
    for (const corner of ["nw", "ne", "sw", "se"]) {
      box.createDiv({ cls: `stashpad-crop-handle is-${corner}` });
    }
    // Action bar (bottom-center of the stage) — reachable on mobile, where the
    // toolbar Crop button is a mode toggle and this is where you commit/cancel.
    const bar = overlay.createDiv({ cls: "stashpad-crop-bar" });
    const cancel = bar.createEl("button", { cls: "stashpad-crop-cancel", text: "Cancel" });
    cancel.onmousedown = (e) => e.stopPropagation();
    cancel.onclick = (e) => { e.preventDefault(); e.stopPropagation(); this.exitCrop(); };
    const done = bar.createEl("button", { cls: "mod-cta stashpad-crop-done", text: "Crop" });
    done.onmousedown = (e) => e.stopPropagation();
    done.onclick = (e) => { e.preventDefault(); e.stopPropagation(); void this.confirmCrop(); };
    this.wireCropDrag(box);
    this.layoutCropBox();
  }

  private layoutCropBox(): void {
    const b = this.cropBoxEl, c = this.cropRect;
    if (!b || !c) return;
    b.style.left = `${c.x}px`;
    b.style.top = `${c.y}px`;
    b.style.width = `${c.w}px`;
    b.style.height = `${c.h}px`;
  }

  /** Move the frame (drag its body) or resize it (drag a corner handle), both
   *  clamped inside the stage with a minimum size. The frame is screen-space, so
   *  none of this touches the image transform — pan/pinch stay live underneath. */
  private wireCropDrag(box: HTMLElement): void {
    const MIN = 32;
    const start = (e: PointerEvent, corner: "" | "nw" | "ne" | "sw" | "se"): void => {
      e.preventDefault();
      e.stopPropagation();
      const c0 = { ...(this.cropRect as { x: number; y: number; w: number; h: number }) };
      const sx = e.clientX, sy = e.clientY;
      const sr = this.stageEl.getBoundingClientRect();
      const move = (ev: PointerEvent): void => {
        const dx = ev.clientX - sx, dy = ev.clientY - sy;
        let { x, y, w, h } = c0;
        if (!corner) {
          x = Math.max(0, Math.min(c0.x + dx, sr.width - c0.w));
          y = Math.max(0, Math.min(c0.y + dy, sr.height - c0.h));
        } else {
          if (corner.includes("w")) { const nx = Math.max(0, Math.min(c0.x + dx, c0.x + c0.w - MIN)); w = c0.x + c0.w - nx; x = nx; }
          if (corner.includes("e")) { w = Math.max(MIN, Math.min(c0.w + dx, sr.width - c0.x)); }
          if (corner.includes("n")) { const ny = Math.max(0, Math.min(c0.y + dy, c0.y + c0.h - MIN)); h = c0.y + c0.h - ny; y = ny; }
          if (corner.includes("s")) { h = Math.max(MIN, Math.min(c0.h + dy, sr.height - c0.y)); }
        }
        this.cropRect = { x, y, w, h };
        this.layoutCropBox();
      };
      const up = (): void => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    };
    box.addEventListener("pointerdown", (e) => start(e, ""));
    for (const h of Array.from(box.querySelectorAll<HTMLElement>(".stashpad-crop-handle"))) {
      const corner = (h.className.match(/is-(nw|ne|sw|se)/)?.[1] ?? "") as "" | "nw" | "ne" | "sw" | "se";
      h.addEventListener("pointerdown", (e) => start(e, corner));
    }
  }

  /** Map the screen-space crop frame back through the CURRENT pan/zoom/rotation
   *  and write the result as a NEW file next to the source (never overwriting the
   *  original). Reads the source bytes (not the tainted app:// resource) so the
   *  canvas stays exportable, and honors rotation by replaying the same transform
   *  CSS applies. Output is full-resolution: the frame's natural-pixel size. */
  private async confirmCrop(): Promise<void> {
    const file = this.current()?.file;
    const c = this.cropRect;
    if (!file || !c || !this.mediaEl) { this.exitCrop(); return; }
    try {
      const buf = await this.app.vault.readBinary(file);
      const bmp = await createImageBitmap(new Blob([buf]));
      const scale = this.scale;
      // The crop frame, in the pan element's LOCAL space (before pan/zoom) — the
      // space the (rotated) image is painted in. `stage = t + scale * local`.
      const plx = (c.x - this.tx) / scale;
      const ply = (c.y - this.ty) / scale;
      const ow = Math.max(1, Math.round(c.w / scale));
      const oh = Math.max(1, Math.round(c.h / scale));
      const canvas = activeDocument.createElement("canvas");
      canvas.width = ow;
      canvas.height = oh;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no 2d context");
      // Offset so the frame's top-left maps to the canvas origin, then replay the
      // CSS rotation (about the image's own center) before drawing the image.
      ctx.translate(-plx, -ply);
      const cx = bmp.width / 2, cy = bmp.height / 2;
      ctx.translate(cx, cy);
      ctx.rotate((this.rotation * Math.PI) / 180);
      ctx.translate(-cx, -cy);
      ctx.drawImage(bmp, 0, 0);
      bmp.close?.();
      const outBlob = await new Promise<Blob | null>((res) => canvas.toBlob((b) => res(b), "image/png"));
      if (!outBlob) throw new Error("toBlob returned null");
      const outBuf = await outBlob.arrayBuffer();
      const path = await this.uniqueCropPath(file);
      const created = await this.app.vault.createBinary(path, outBuf);
      this.exitCrop();
      notify(`Cropped image saved — **${created.name}**`, {
        category: "attachment",
        affectedPaths: [created.path],
        actions: buildFileActions(this.app, created.path, Platform.isMobile),
      });
    } catch (err) {
      console.warn("[Stashpad] crop failed", err);
      notify("Couldn't crop that image.", { kind: "error", category: "system" });
    }
  }

  /** `<base>-crop.png` beside the source, disambiguated with `-2`, `-3`, … so a
   *  repeat crop never clobbers an earlier one. */
  private async uniqueCropPath(file: TFile): Promise<string> {
    const dir = file.parent?.path && file.parent.path !== "/" ? `${file.parent.path}/` : "";
    const mk = (n: number): string => `${dir}${file.basename}-crop${n <= 1 ? "" : `-${n}`}.png`;
    let n = 1;
    while (this.app.vault.getAbstractFileByPath(mk(n))) n += 1;
    return mk(n);
  }

  // ---------- gestures ----------

  private wireGestures(): void {
    const stage = this.stageEl;
    stage.tabIndex = 0;

    stage.addEventListener("wheel", (e: WheelEvent) => {
      // Always consume: letting the wheel through scrolls the modal behind.
      e.preventDefault();
      e.stopPropagation();
      if (!this.sized || !this.mediaEl) return;
      const r = stage.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      // deltaY is negative when scrolling up / pinching out on a trackpad.
      const factor = e.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP;
      this.zoomAbout(this.scale * factor, px, py);
    }, { passive: false });

    // --- pan + pinch (pointer events, so mouse and touch share one path) ---
    // Every active pointer is tracked, because a pinch is simply "two pointers
    // down" and the second one can arrive after a pan is already underway.
    const pts = new Map<number, { x: number; y: number; t: number }>();
    let panning = false;
    let startX = 0, startY = 0, startTx = 0, startTy = 0;
    // Pinch state, captured when the second pointer lands.
    let pinchDist0 = 0;
    let pinchScale0 = 1;

    const stagePoint = (e: { clientX: number; clientY: number }): { x: number; y: number; t: number } => {
      const r = stage.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top, t: Date.now() };
    };

    /** Drop pointers we have not heard from recently.
     *
     *  A real gesture is continuous, so anything stale is a pointer whose
     *  pointerup/pointercancel never arrived — a lost capture, a window blur
     *  mid-gesture, the OS stealing the touch. Because `twoPointers()` takes
     *  the first two in INSERTION order, one such leak sits at the front and
     *  front-runs every later pinch, scaling against a distance measured in a
     *  gesture that ended long ago. That produced a 92x jump straight into the
     *  scale clamp the first time this was tested. Purging on a fresh
     *  pointerdown is what makes the pinch robust rather than dependent on
     *  perfect cleanup. */
    /** setPointerCapture / releasePointerCapture THROW (NotFoundError) when the
     *  pointer id is not currently active — a pointer released between the
     *  event firing and the handler running, a synthetic event, a device that
     *  reports an id we never saw down. Capture is a nice-to-have (it keeps a
     *  drag alive when the cursor leaves the stage); losing it must never abort
     *  the handler. It threw here and killed every line after it, so pinch never
     *  initialised at all. */
    const capture = (id: number): void => {
      try { stage.setPointerCapture(id); } catch { /* not capturable — fine */ }
    };
    const release = (id: number): void => {
      try { if (stage.hasPointerCapture(id)) stage.releasePointerCapture(id); } catch { /* ignore */ }
    };

    const purgeStale = (): void => {
      const now = Date.now();
      for (const [id, p] of Array.from(pts.entries())) {
        if (now - p.t > 1500) pts.delete(id);
      }
    };
    const twoPointers = (): Array<{ x: number; y: number }> => Array.from(pts.values()).slice(0, 2);
    const dist = (a: { x: number; y: number }, b: { x: number; y: number }): number =>
      Math.hypot(a.x - b.x, a.y - b.y);
    const mid = (a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number } =>
      ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

    /** Identity of the current pointer PAIR. The pinch baseline is keyed on
     *  this so it re-establishes itself whenever the pair changes.
     *
     *  Deriving the baseline only on "the second pointerdown" was fragile: a
     *  pointerup that never arrives (pointercancel, a lost capture, the window
     *  losing focus mid-gesture) leaves a stale id in the map, and because
     *  `twoPointers()` takes the first two in INSERTION order that stale entry
     *  then front-runs every later pinch — silently scaling against a distance
     *  and a scale from a gesture that finished minutes ago. Re-keying makes it
     *  self-healing instead of depending on perfect cleanup. */
    let pinchKey = "";
    const currentPinchKey = (): string => Array.from(pts.keys()).slice(0, 2).sort().join(":");

    const beginPinch = (): void => {
      const [a, b] = twoPointers();
      if (!a || !b) return;
      const d = dist(a, b);
      // A zero/NaN baseline would divide into an absurd ratio and slam the
      // scale into its clamp, which is exactly how this failed the first time.
      if (!Number.isFinite(d) || d <= 0) return;
      pinchKey = currentPinchKey();
      pinchDist0 = d;
      pinchScale0 = this.scale;
      // A pinch supersedes any pan in progress; otherwise the first finger
      // keeps dragging while the second one scales and the image skates away.
      panning = false;
    };

    stage.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      if (!this.mediaEl) return;
      purgeStale();
      pts.set(e.pointerId, stagePoint(e));
      if (pts.size >= 2) { beginPinch(); capture(e.pointerId); return; }
      panning = true;
      startX = e.clientX; startY = e.clientY;
      startTx = this.tx; startTy = this.ty;
      stage.addClass("is-panning");
      // Capture LAST: it is the one call here that can throw, and nothing below
      // it should be skipped if it does.
      capture(e.pointerId);
    });

    stage.addEventListener("pointermove", (e: PointerEvent) => {
      if (!pts.has(e.pointerId)) return;
      pts.set(e.pointerId, stagePoint(e));

      if (pts.size >= 2) {
        const [a, b] = twoPointers();
        if (!a || !b) return;
        // Re-baseline ONLY when the pair genuinely changed (a finger lifted and
        // another landed). Doing it on every first move would measure the
        // spread AFTER a finger had already travelled, losing the initial
        // distance and under-reporting the zoom.
        if (pinchKey !== currentPinchKey() || pinchDist0 <= 0) { beginPinch(); return; }
        const m = mid(a, b);
        // Anchor the zoom on the midpoint between the fingers — the same solve
        // the wheel handler uses, so pinch and scroll agree about what "zoom
        // here" means.
        this.zoomAbout(pinchScale0 * (dist(a, b) / pinchDist0), m.x, m.y);
        return;
      }

      if (!panning) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      this.tx = startTx + dx;
      this.ty = startTy + dy;
      this.applyTransform();
    });

    const endPointer = (e: PointerEvent): void => {
      if (!pts.has(e.pointerId)) return;
      pts.delete(e.pointerId);
      release(e.pointerId);
      pinchKey = "";
      pinchDist0 = 0;
      if (pts.size === 1) {
        // Lifting one finger of a pinch hands control back to a pan, re-based
        // on the finger still down — without this the image jumps by whatever
        // the old pan origin was.
        const [only] = twoPointers();
        const r = stage.getBoundingClientRect();
        startX = r.left + only.x; startY = r.top + only.y;
        startTx = this.tx; startTy = this.ty;
        panning = true;
      } else if (pts.size === 0) {
        panning = false;
        stage.removeClass("is-panning");
      }
    };
    stage.addEventListener("pointerup", endPointer);
    stage.addEventListener("pointercancel", endPointer);

    // Double-click toggles fit / 100% at the clicked point — the standard
    // image-viewer gesture.
    stage.addEventListener("dblclick", (e: MouseEvent) => {
      e.preventDefault();
      if (!this.sized || !this.mediaEl) return;
      const r = stage.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      if (Math.abs(this.scale - this.fitScale()) < 0.001) this.zoomAbout(1, px, py);
      else this.fit();
    });

    stage.addEventListener("keydown", (e: KeyboardEvent) => {
      // While cropping: Enter commits, Escape cancels, arrows don't page slides.
      // Zoom/rotate keys still fall through so you can frame with the keyboard.
      if (this.cropping) {
        if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); void this.confirmCrop(); return; }
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.exitCrop(); return; }
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); return; }
      }
      let handled = true;
      switch (e.key) {
        case "+": case "=": this.zoomBy(BUTTON_STEP); break;
        case "-": case "_": this.zoomBy(1 / BUTTON_STEP); break;
        case "0": this.fit(); break;
        case "1": this.setScaleAboutCenter(1); break;
        case "r": this.rotate(e.shiftKey ? -90 : 90); break;
        case "R": this.rotate(-90); break;
        case "ArrowLeft": this.go(-1); break;
        case "ArrowRight": this.go(1); break;
        default: handled = false;
      }
      if (handled) { e.preventDefault(); e.stopPropagation(); }
    });

    // 0.514.0: clicking INSIDE the viewer never closes it — not the image and
    // not the empty stage around it (the user kept dismissing it by accident).
    // Close via a click OUTSIDE the modal (Obsidian's own modal-bg handler),
    // Esc, or the close button. The stage click-to-close handler that lived
    // here is gone, along with the pan-distance and press-origin guards it
    // needed (0.513.0's pointer-capture retargeting fix).
  }
}

/** Build the viewer's item list from a note's attachment paths. */
/** Human file size. Binary units, because that is what every file manager
 *  shows and a mismatch reads as a bug. */
function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024, u = 0;
  while (v >= 1024 && u < units.length - 1) { v /= 1024; u += 1; }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[u]}`;
}

/** Short absolute date. Deliberately NOT relative ("2 days ago") — a Details
 *  view is for comparing files, and relative times make two rows hard to rank. */
function formatWhen(ms: number): string {
  const d = new Date(ms);
  const now = new Date();
  const sameYear = d.getFullYear() === now.getFullYear();
  const date = d.toLocaleDateString(undefined, sameYear
    ? { month: "short", day: "numeric" }
    : { year: "numeric", month: "short", day: "numeric" });
  return `${date}, ${d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}`;
}

/** `from`: the note the links are in (a same-named file can exist elsewhere).
 *  One item per path, in order. 0.678.0: `doc.pdf#page=2` is doc.pdf, opened at
 *  page 2; looked up whole, it was shown as a missing file. */
export function mediaItemsFor(app: App, paths: string[], from = ""): MediaItem[] {
  return paths.map((link) => {
    const whole = app.metadataCache.getFirstLinkpathDest(link, from);
    const { path, rest } = attachmentRefParts(link);
    if (whole || !rest || !path) return { path: link, link, file: whole };
    return { path, link, file: app.metadataCache.getFirstLinkpathDest(path, from), page: pageOfRef(rest) ?? undefined };
  });
}

/** What an item is called: the file's name, and the page when its link names one. */
export function mediaItemName(item: MediaItem): string {
  return `${item.path.split("/").pop() || item.path}${item.page ? ` (page ${item.page})` : ""}`;
}

/** True when this attachment should open in the viewer rather than a tab.
 *  Non-images still open in the viewer when they sit alongside images, so the
 *  rail stays complete — the viewer offers "Open in a new tab" for them. */
/** Parse the user's comma-separated extension list.
 *
 *  Deliberately forgiving about how it is typed: `pdf, .png,JPG` and
 *  `.pdf,.png,.jpg` mean the same thing. Asking someone to remember whether a
 *  dot is required is a rule with no upside — strip it, lowercase, trim, and
 *  drop anything empty. Also accepts whitespace or semicolons as separators,
 *  since those are the obvious near-misses. */
export { parseExtList };

/** Extensions the viewer opens, as a set. Falls back to the built-in list when
 *  the setting is blank, so clearing the field cannot leave the viewer dead. */
export function viewerExtensions(raw: string): Set<string> {
  const parsed = parseExtList(raw);
  if (parsed.size > 0) return parsed;
  return new Set([...VIEWER_IMG_EXT, ...VIEWER_PDF_EXT]);
}

/** Should a click on `ext` open the viewer, given the note's OTHER attachments?
 *
 *  The rule is about the NOTE, not the clicked file. The viewer shows a rail of
 *  everything attached to that note, so if a zip sits beside a photo, opening
 *  the zip in a tab strands you away from the rail you were reaching for.
 *
 *  Order matters:
 *   1. an explicitly EXCLUDED type never opens the viewer — that is the opt-out
 *   2. `allTypes` on: everything else opens it
 *   3. otherwise: open when the clicked file is renderable, OR any sibling
 *      attachment on the same note is
 */
export function viewerHandles(
  ext: string,
  opts: { excluded: string; allTypes: boolean; siblingExts?: string[] },
): boolean {
  const e = ext.toLowerCase().replace(/^\.+/, "");
  if (parseExtList(opts.excluded).has(e)) return false;
  if (opts.allTypes) return true;
  if (viewerRenders(e)) return true;
  return (opts.siblingExts ?? []).some((x) => {
    const s2 = x.toLowerCase().replace(/^\.+/, "");
    return !parseExtList(opts.excluded).has(s2) && viewerRenders(s2);
  });
}
