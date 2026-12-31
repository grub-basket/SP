import { App, Component, ItemView, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { type Fm } from "./obsidian-internals";
import { notify } from "./notify";
import type StashpadPlugin from "./main";
import { renderCountBadge } from "./panels-view";
import { ComposerAutocomplete } from "./composer-autocomplete";
import { KeptText, ownText, watchText, type KeepTarget, type TextWindow } from "./kept-text";
import { formatDateTime, formatDateOnly } from "./format";
import { parseDueString, isBareDateDue } from "./due-warmth";
import { titleFromBasename } from "./slug-service";
import { ReblurTimers, reblurDelayMs } from "./obscure-reblur";
import { isAnyModalOpen } from "./view-helpers";
import { renderWithCovers } from "./embed-sources";
import {
  ROOT_ID,
  STASHPAD_DETAIL_VIEW_TYPE,
  STASHPAD_VIEW_TYPE,
  fmHasTag,
  type StashpadId,
  type TreeNode,
} from "./types";
import type { TreeIndex } from "./tree-index";

/** A valid #RGB / #RRGGBB color. Read-path guard so untrusted frontmatter
 *  (shared/imported notes) can't slip a `url(...)` or other CSS value into an
 *  inline style. The write path already enforces #RRGGBB. */
function isHexColor(s: string): boolean {
  return /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(s);
}

type DetailSelection = { folder: string; id: StashpadId; file: TFile };

/** The parts of a Stashpad view the panel uses (some are private there). */
type DetailHostView = {
  getViewType?: () => string;
  tree: TreeIndex;
  noteFolder: string;
  focusId: StashpadId;
  createNoteUnder?: (body: string, parent: StashpadId | null) => Promise<StashpadId | null>;
  reorderToTarget?: (ids: StashpadId[], target: StashpadId, place: "before" | "after") => Promise<unknown>;
  openNoteMenu?: (e: MouseEvent, node: TreeNode) => void;
  toggleCompletedForNode?: (node: TreeNode) => Promise<void>;
  navigateTo?: (id: StashpadId) => void;
};

/** 0.612.0: where a detail panel gets its note from. The right-sidebar panel
 *  follows whichever Stashpad tab was used last; the split pane inside a
 *  Stashpad view follows only that view. */
export interface DetailSource {
  /** The Stashpad view whose tree the panel reads and whose actions it calls. */
  view(): unknown;
  /** That view, but only while its tab is still open (the focus fallback). */
  liveView(): unknown;
  /** The cursored (else first selected) note of the view. */
  selection(): DetailSelection | null;
  /** True inside a Stashpad view: the panel ignores other tabs and keeps no
   *  "last viewed" copy (its own tab closing takes the panel with it). */
  embedded: boolean;
  /** The leaf the panel itself lives in, so activating it never re-renders. */
  ownLeaf: WorkspaceLeaf | null;
}

/** 0.74.1: detail panel. Mirrors the cursored note in a Stashpad view —
 *  title + rendered body + metadata + children list + a composer that adds
 *  children. 0.612.0: a Component rendered into any host, so the same panel is
 *  the right-sidebar view (StashpadDetailView below) and the split pane inside
 *  a Stashpad view.
 *
 *  Live updates on (a) selection changes inside a Stashpad view (via the
 *  plugin's selection-listener registry), (b) file modify events for the
 *  currently-displayed note, and (c) workspace active-leaf-change (sidebar
 *  only). */
export class DetailPanel extends Component implements TextWindow {
  /** Path of the note currently displayed. Used to detect whether a
   *  vault.modify event is relevant to this panel. */
  private displayedPath: string | null = null;
  /** Per-render child component that owns the rendered markdown's sub-components
   *  (embeds, code-block processors). Unloaded + replaced each render so they
   *  don't accumulate on the view for its whole lifetime. 0.140.12 */
  private bodyComponent: Component | null = null;
  private unsubscribeSelection: (() => void) | null = null;
  /** Coalesces a burst of selection/modify events into one render. */
  private renderTimer: number | null = null;
  /** 0.122.5 (#12): re-entrancy guard. render() is async (awaits cachedRead +
   *  MarkdownRenderer); without this, two overlapping renders (fast level/tab
   *  switches) both append a composer to the live root → stacked input boxes.
   *  Each render captures a token; after an await it aborts if superseded. */
  private renderToken = 0;
  /** 0.272.4: path of the obscured note the user revealed in this panel, if any.
   *  A different note re-blurs (reveal is per-note, in-memory). */
  private detailObscureRevealed: string | null = null;
  /** 0.587.0: the obscured note's scroll area in the CURRENT render (null when
   *  the shown note isn't obscured), and whether a mouse is resting on it — so
   *  the re-blur timer can hold, and cover it again without a re-render (which
   *  would rebuild the composer under someone typing). */
  private detailObscureEl: { path: string; el: HTMLElement } | null = null;
  private detailMouseOver = false;
  /** 0.587.0: the delay setting changed — re-time the running countdown. */
  retimeObscureReblur(): void { this.detailReblur.retime(); }
  private detailReblur = new ReblurTimers<string>({
    delayMs: () => reblurDelayMs(this.plugin.settings.obscureReblurSeconds),
    isRevealed: (path) => this.detailObscureRevealed === path,
    // Held by a resting mouse, an open pop-up, or typing in the panel's
    // composer (it sits below the note, outside the covered area, and writes
    // a child of the note you are looking at).
    isHeld: () => {
      const doc = this.containerEl.ownerDocument;
      if (this.detailMouseOver && doc.hasFocus()) return true;
      if (this.composerInputEl && doc.activeElement === this.composerInputEl) return true;
      return isAnyModalOpen(this.containerEl);
    },
    reblur: (path) => {
      this.detailObscureRevealed = null;
      if (this.detailObscureEl?.path === path) this.detailObscureEl.el.addClass("is-obscured");
    },
    setTimer: (fn, ms) => window.setTimeout(fn, ms),
    clearTimer: (h) => window.clearTimeout(h as number),
  });
  /** 0.74.2: ids of children-list rows currently expanded into their
   *  own subtrees — same pattern as StashpadPanelsView.expanded. Key
   *  is "<folder>|<id>" so expansion state is scoped per folder
   *  (re-rendering for a different cursored note in the same folder
   *  preserves expansions; switching folders effectively resets).
   *  Non-persistent; resets on view re-open. */
  private expanded = new Set<string>();
  /** 0.74.4: simplified composer. Creates a CHILD of the currently-
   *  displayed note via the active Stashpad view's createNoteUnder.
   *  Draft text is preserved across re-renders but keyed to the
   *  displayed note id — switching notes starts a fresh draft. */
  private composerAutocomplete: ComposerAutocomplete | null = null;
  private composerInputEl: HTMLTextAreaElement | null = null;
  private composerDraft = "";
  private composerDraftForId: string | null = null;
  /** 0.656.2: the folder of the note `composerDraft` was typed for. */
  private get composerDraftFolder(): string | null { return this.draftHome?.() ?? null; }
  private set composerDraftFolder(f: string | null) {
    if (f !== this.composerDraftFolder) this.draftHome = f === null ? null : this.plugin.followingFolder(f);
  }
  /** 0.673.1 (review lows): through a rename: the box's text was taken for
   *  another note's then, and kept as a draft of the old folder name. */
  private draftHome: (() => string) | null = null;
  /** 0.656.2: what a send is writing right now, and the note it was typed for. */
  private sending: { text: string; id: string; folder: () => string } | null = null;
  /** The part of it that is this box's: none once the box is another note's
   *  (0.673.1: a box starting with the same words lost them). */
  private get sendingText(): string | null {
    const s = this.sending;
    return s && s.id === this.composerDraftForId && s.folder() === this.composerDraftFolder ? s.text : null;
  }

  /** 0.656.2 (TODO L282): the box's text is about to go (the panel shows
   *  another note, or closes): keep it as a draft of its note's folder.
   *  Text a send is still writing is left to that send (it keeps its own
   *  text if it fails), so nothing is kept twice. */
  private keepLeftover(): void {
    const folder = this.composerDraftFolder;
    const text = ownText(this.sendingText, this.composerDraft.trimStart());
    this.composerDraft = "";
    // 0.656.3: into the copy kept while typing (one draft, not two).
    if (folder && text) void this.kept.save(text, false, this.keepTarget(folder));
    else if (folder && this.sendingText === null) this.kept.drop(this.keepTarget(folder)); // else the send settles it
    this.kept = new KeptText(); // the next note's box starts its own copy
  }

  /** 0.656.3: a copy of the box's text kept as a draft while it's there (on a
   *  pause in typing, when Obsidian loses focus, quits or reloads), so a quit
   *  doesn't lose it. Leaving the note, closing, and a failed send reuse it. */
  private kept = new KeptText();
  private unwatchText: (() => void) | null = null;
  private keepTarget(folder: string): KeepTarget {
    return {
      keepOnClose: (text, copy) => this.plugin.keepAsDraft(folder, text, "Your side panel text", copy),
      dropKept: (id, text) => this.plugin.dropKeptCopy(id, text),
    };
  }
  /** TextWindow: keep the box's own text (not what a send is writing). */
  async keepText(quiet: boolean): Promise<void> {
    const folder = this.composerDraftFolder;
    if (!folder) return;
    const text = ownText(this.sendingText, this.composerDraft.trimStart());
    if (text) await this.kept.save(text, quiet, this.keepTarget(folder));
    else if (this.sendingText === null) this.kept.drop(this.keepTarget(folder));
  }
  keeps(id: string): boolean { return this.kept.has(id); }
  letGo(): void { this.kept.letGo(); }
  /** 0.74.6: the note the panel is LOCKED to. Survives content
   *  changes (reorder/edit) so a background reorder doesn't yank the
   *  panel off the note being reordered. Cleared on a genuine
   *  selection change (arrow/click/navigate), after which the panel
   *  re-locks to the live cursor. */
  private displayedId: string | null = null;
  private unsubscribeContent: (() => void) | null = null;

  constructor(private plugin: StashpadPlugin, private host: HTMLElement, private source: DetailSource) {
    super();
  }

  private get app(): App { return this.plugin.app; }
  private get containerEl(): HTMLElement { return this.host; }

  /** 0.220.0: the last note the panel actually displayed, kept so closing the
   *  Stashpad tab leaves a readable copy of what you were last looking at
   *  instead of an empty panel. Marked as retained in the UI so it is never
   *  mistaken for a live selection. */
  private lastShown: { folder: string; id: StashpadId; path: string } | null = null;
  private showingRetained = false;

  onload(): void {
    this.unwatchText = watchText(this, this.host);
    void this.render();
    // Genuine selection change → unlock so the panel re-locks to the
    // new live cursor on the next render.
    // 0.612.0: an embedded panel ignores events another tab sent (it would
    // otherwise re-render — and rebuild its composer under someone typing —
    // on every render of every tab). Events with no source still count.
    const foreign = (source: unknown): boolean =>
      this.source.embedded && source != null && source !== this.source.view();
    this.unsubscribeSelection = this.plugin.onStashpadSelectionChange((source) => {
      if (foreign(source)) return;
      this.displayedId = null;
      this.scheduleRender();
    });
    // Content change (reorder / edit / child added) → re-render but
    // STAY on the locked note.
    this.unsubscribeContent = this.plugin.onStashpadContentChange((source) => {
      if (foreign(source)) return;
      this.scheduleRender();
    });
    // 0.74.8: only re-render on leaf changes that activate a DIFFERENT
    // Stashpad view (to follow its selection). Crucially, do NOT
    // re-render when WE become the active leaf — that fired the moment
    // the user clicked into the panel, rebuilt the whole DOM, and ate
    // the click (the "everything needs two clicks" bug). Activation of
    // a real Stashpad view is also covered by the selection-changed
    // notification, so this is just a belt-and-suspenders follow.
    // 0.612.0: an embedded panel follows only its own view, so it skips both.
    if (!this.source.embedded) {
      this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
        if (!leaf || leaf === this.source.ownLeaf) return;
        if (leaf.view?.getViewType?.() !== STASHPAD_VIEW_TYPE) return;
        this.scheduleRender();
      }));
      // 0.220.0: tabs opening/closing/moving. Without this, closing the Stashpad
      // tab the panel was following left it showing that tab's last selection
      // forever — the leaf reference outlives the tab, so nothing invalidated it.
      // Debounced through scheduleRender, and re-rendering is cheap, so reacting
      // to every layout change is fine.
      this.registerEvent(this.app.workspace.on("layout-change", () => this.scheduleRender()));
    }
    this.registerEvent(this.app.vault.on("modify", (file) => {
      if (this.displayedPath && file.path === this.displayedPath) this.scheduleRender();
    }));
    // Keep tracking the note across a rename (slug re-slug on body edit, or an
    // external/Sync rename) so the panel doesn't silently stop live-updating
    // when its path changes out from under it. 0.140.12
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (this.displayedPath && oldPath === this.displayedPath) {
        this.displayedPath = file.path;
        this.scheduleRender();
      }
    }));
    this.registerEvent(this.app.metadataCache.on("changed", (file) => {
      if (this.displayedPath && file.path === this.displayedPath) this.scheduleRender();
    }));
  }

  onunload(): void {
    // A render still awaiting a file read sees a stale token and stops, rather
    // than attaching a markdown component to this unloaded panel.
    this.renderToken++;
    this.unsubscribeSelection?.();
    this.unsubscribeSelection = null;
    this.unsubscribeContent?.();
    this.unsubscribeContent = null;
    this.composerAutocomplete?.detach();
    this.composerAutocomplete = null;
    this.composerInputEl = null;
    this.keepLeftover(); // 0.656.2: closing the panel keeps the box's text
    this.unwatchText?.();
    this.unwatchText = null;
    this.detailReblur.clear();
    this.detailObscureEl = null;
    if (this.renderTimer != null) {
      window.clearTimeout(this.renderTimer);
      this.renderTimer = null;
    }
  }

  private scheduleRender(): void {
    if (this.renderTimer != null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      if (this.containerEl.isConnected) void this.render();
    }, 60);
  }

  /** 0.74.6: resolve which note the panel should display. When locked
   *  to a specific id (displayedId), resolve it from the active view's
   *  tree so reorders/edits that move the live cursor don't switch the
   *  panel. Falls back to the live cursor (and re-locks) when there's
   *  no lock or the locked note has vanished. */
  private resolveDisplayed(): { folder: string; id: StashpadId; file: TFile } | null {
    if (this.displayedId) {
      const view = this.source.view() as DetailHostView | null;
      if (view?.getViewType?.() === STASHPAD_VIEW_TYPE && view.tree?.get) {
        const node = view.tree.get(this.displayedId);
        if (node?.file) {
          return { folder: view.noteFolder, id: this.displayedId, file: node.file };
        }
      }
      // Locked note is gone (deleted / folder switched) — unlock.
      this.displayedId = null;
    }
    const sel = this.source.selection();
    if (sel) { this.displayedId = sel.id; return sel; }
    // 0.122.5 (#12b): nothing selected — fall back to the focused PARENT note so
    // the panel previews the current level instead of "no note selected". Not
    // pinned (no displayedId): re-derived each render, so selecting a child
    // immediately takes over. Home (ROOT, no file) falls through to empty.
    // Only a leaf that is STILL OPEN — a closed tab keeps its view object alive
    // with its last focus intact, which is exactly the stale panel this fixes.
    const view = this.source.liveView() as DetailHostView | null;
    if (view?.getViewType?.() === STASHPAD_VIEW_TYPE && view.tree?.get && view.focusId) {
      const node = view.tree.get(view.focusId);
      if (node?.file) return { folder: view.noteFolder, id: view.focusId, file: node.file };
    }
    // An embedded panel's tab IS the source, so there is nothing to retain.
    if (this.source.embedded) return null;
    // 0.220.0: nothing live. Rather than blanking, fall back to a COPY of what
    // was last previewed — provided the file still exists, so a deleted note
    // still clears properly. Flagged as retained so the UI can say so.
    if (this.lastShown) {
      const f = this.app.vault.getAbstractFileByPath(this.lastShown.path);
      if (f instanceof TFile) {
        this.showingRetained = true;
        return { folder: this.lastShown.folder, id: this.lastShown.id, file: f };
      }
      this.lastShown = null;   // the note is gone — don't keep pointing at it
    }
    return null;
  }

  private async render(): Promise<void> {
    const token = ++this.renderToken;
    const root = this.host;
    // 0.74.4: preserve composer focus + caret across the rebuild so a
    // re-render mid-typing doesn't drop the user out of the textarea.
    const composerHadFocus = !!this.composerInputEl && document.activeElement === this.composerInputEl;
    const composerCaret = this.composerInputEl?.selectionStart ?? null;
    // Tear down the old autocomplete — its textarea is about to be
    // destroyed by root.empty().
    this.composerAutocomplete?.detach();
    this.composerAutocomplete = null;
    this.composerInputEl = null;
    root.empty();
    root.addClass("stashpad-detail-root");

    this.showingRetained = false;
    const sel = this.resolveDisplayed();
    // 0.692.2 (T3243): another note is shown, so cover the one revealed here again.
    if (this.detailObscureRevealed !== null && this.detailObscureRevealed !== sel?.file.path) {
      this.detailObscureRevealed = null;
      this.detailReblur.clear();
    }
    if (!sel) {
      this.displayedPath = null;
      this.lastShown = null;
      const empty = root.createDiv({ cls: "stashpad-detail-empty" });
      setIcon(empty.createSpan({ cls: "stashpad-detail-empty-icon" }), "panel-right");
      empty.createSpan({ cls: "stashpad-detail-empty-text",
        text: this.source.embedded
          ? "No note selected. Tap or cursor a note in the list to see its details here."
          : "No Stashpad note selected. Cursor or click a note in a Stashpad list to inspect it here." });
      return;
    }

    // 0.618.0: a note in a secure folder (only its plain Home exists before
    // step 4). The panel's note menu, task tick and composer would write to it,
    // so show nothing to act on, the same as the list's hold panel.
    const secureAt = this.plugin.secureFolderOf(sel.folder);
    if (secureAt) {
      this.displayedPath = null;
      this.lastShown = null;
      const empty = root.createDiv({ cls: "stashpad-detail-empty" });
      setIcon(empty.createSpan({ cls: "stashpad-detail-empty-icon" }), "shield");
      empty.createSpan({ cls: "stashpad-detail-empty-text",
        text: `“${secureAt.split("/").pop() || secureAt}” is a secure folder. Its notes can't be shown or edited here until a later version.` });
      return;
    }

    const file = sel.file;
    this.displayedPath = file.path;
    // Remember it for the retained fallback — but only when it is a LIVE
    // selection, or the retained copy would keep refreshing its own timestamp.
    if (!this.showingRetained) this.lastShown = { folder: sel.folder, id: sel.id, path: file.path };
    if (this.showingRetained) {
      const note = root.createDiv({ cls: "stashpad-detail-retained" });
      setIcon(note.createSpan({ cls: "stashpad-detail-retained-icon" }), "history");
      note.createSpan({
        text: "Last viewed — the Stashpad tab this came from is closed. Open a Stashpad list to resume live updates.",
      });
    }
    const fm = (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {});

    // 0.74.7: scrollable content area. Header / body / footer /
    // children live here and scroll; the composer is a pinned sibling
    // below (flex column on the root keeps it anchored to the bottom
    // and lets it ride up as the panel shrinks).
    const scroll = root.createDiv({ cls: "stashpad-detail-scroll" });

    // 0.272.4: the detail panel obscures with the note, like the list does —
    // otherwise a blurred note is plainly readable the moment the cursor lands
    // on it. Tap to reveal (per file, in-memory); a different note re-blurs.
    // 0.407.0: mirror the list's conceal METHOD so "solid / shape" conceal
    // applies here too (the detail panel only ever blurred). The class rides on
    // the panel root; the CSS has a solid variant scoped under it.
    root.toggleClass("obscure-solid", this.plugin.settings.obscureStyle === "solid");
    // 0.587.0: the tap-to-reveal listener now goes on even when the note is
    // already revealed, because the re-blur timer can cover it again without
    // a re-render and it must still be tappable then.
    this.detailObscureEl = null;
    this.detailMouseOver = false;
    if (this.plugin.isFileObscured(file)) {
      const path = file.path;
      this.detailObscureEl = { path, el: scroll };
      if (this.detailObscureRevealed !== path) scroll.addClass("is-obscured");
      scroll.addEventListener("click", (e) => {
        if (!scroll.hasClass("is-obscured")) return;
        if ((e.target as HTMLElement | null)?.closest("button, a, input")) return;
        this.detailObscureRevealed = path;
        scroll.removeClass("is-obscured");
        this.detailReblur.start(path);
      });
      // Using the revealed note restarts its countdown; a resting mouse holds it.
      scroll.addEventListener("pointermove", (e) => {
        if (e.pointerType === "mouse") this.detailMouseOver = true;
        this.detailReblur.touch(path);
      });
      scroll.addEventListener("pointerleave", () => { this.detailMouseOver = false; });
      for (const type of ["pointerdown", "wheel", "touchmove", "keydown", "input"] as const) {
        scroll.addEventListener(type, () => this.detailReblur.touch(path), { passive: true });
      }
    }

    // Header — title + small metadata row + open-in-tab button.
    const header = scroll.createDiv({ cls: "stashpad-detail-header" });
    const titleRow = header.createDiv({ cls: "stashpad-detail-titlerow" });
    titleRow.createDiv({ cls: "stashpad-detail-title", text: this.titleFor(file) });
    const openBtn = titleRow.createEl("button", { cls: "stashpad-detail-open-btn", attr: { "aria-label": "Open in Stashpad tab" } });
    setIcon(openBtn, "arrow-up-right");
    openBtn.title = "Open this note in a new Stashpad tab";
    openBtn.onclick = () => { void this.openInStashpad(sel.folder, sel.id); };

    const metaRow = header.createDiv({ cls: "stashpad-detail-metarow" });
    if (sel.folder) metaRow.createSpan({ cls: "stashpad-detail-meta-chip", text: sel.folder.split("/").pop() || sel.folder });
    if (typeof fm.color === "string" && isHexColor(fm.color)) {
      // Validate on READ, not just write: a shared/imported note carrying
      // `color: url(http://attacker/pixel)` would otherwise trigger an external
      // fetch (CSS tracking/exfil) when this panel renders it. (0.140.6 review.)
      const c = metaRow.createSpan({ cls: "stashpad-detail-meta-color" });
      c.style.background = fm.color;
      c.title = fm.color;
    }
    if (fm.completed === true) metaRow.createSpan({ cls: "stashpad-detail-meta-chip is-completed", text: "✓ completed" });
    if (typeof fm.due === "string" || typeof fm.due === "number") {
      const dueMs = typeof fm.due === "number" ? fm.due : parseDueString(String(fm.due));
      const dueLabel = Number.isNaN(dueMs) ? String(fm.due)
        : isBareDateDue(fm.due) ? formatDateOnly(dueMs, this.plugin.settings) : formatDateTime(dueMs, this.plugin.settings);
      metaRow.createSpan({ cls: "stashpad-detail-meta-chip is-due", text: `due ${dueLabel}` });
    }
    if (Array.isArray(fm.tags)) {
      for (const tag of fm.tags.filter((t: unknown): t is string => typeof t === "string")) {
        metaRow.createSpan({ cls: "stashpad-detail-meta-tag", text: `#${tag.replace(/^#/, "")}` });
      }
    }

    // Body — rendered markdown of the note.
    const bodyWrap = scroll.createDiv({ cls: "stashpad-detail-body" });
    try {
      const raw = await this.app.vault.cachedRead(file);
      if (token !== this.renderToken) return; // superseded or unloaded while reading
      const stripped = this.stripFrontmatter(raw);
      // Unload the previous render's markdown sub-components before making new
      // ones; passing a fresh child Component (not `this`) means they're tied to
      // this render, not the whole view lifetime. 0.140.12
      if (this.bodyComponent) { this.removeChild(this.bodyComponent); this.bodyComponent = null; }
      const bodyComp = new Component();
      this.addChild(bodyComp);
      this.bodyComponent = bodyComp;
      await renderWithCovers(this.app, stripped, bodyWrap, file.path, bodyComp);
    } catch (e) {
      bodyWrap.createDiv({ cls: "stashpad-detail-error", text: `Couldn't read \`${file.path}\`: ${(e as Error).message}` });
    }

    // 0.122.5 (#12): a newer render started while we awaited — abort so we don't
    // append a second composer (etc.) onto the root it already rebuilt.
    if (token !== this.renderToken) return;

    // Footer metadata — author, contributors, modified, children count.
    this.renderFooterMeta(scroll, file, fm, sel);

    // Children list — every direct child of this note (in tree order).
    this.renderChildren(scroll, sel.folder, sel.id);

    // Composer — pinned at the bottom of the panel (sibling of the
    // scroll area, not inside it).
    this.renderComposer(root, sel);

    // Restore composer focus + caret if the rebuild interrupted typing.
    // (Capture into a local — renderComposer reassigns the field, which TS's
    // flow analysis loses across the call, narrowing it to `never`.)
    const input = this.composerInputEl as HTMLTextAreaElement | null;
    if (composerHadFocus && input) {
      input.focus();
      if (composerCaret != null) {
        const c = Math.min(composerCaret, input.value.length);
        try { input.setSelectionRange(c, c); } catch { /* noop */ }
      }
    }
  }

  /** 0.74.4: simplified composer — textarea + send + the shared
   *  #/[[/@ autocomplete. Submitting creates a CHILD of the displayed
   *  note via the active Stashpad view's createNoteUnder, so the new
   *  note lands exactly where the panel context implies. */
  private renderComposer(parent: HTMLElement, sel: { folder: string; id: StashpadId; file: TFile }): void {
    const composer = parent.createDiv({ cls: "stashpad-detail-composer" });
    const ta = composer.createEl("textarea", {
      cls: "stashpad-detail-composer-input",
      attr: { placeholder: "Add a child note…", rows: "2" },
    });
    this.composerInputEl = ta;
    // Restore the draft only when it belongs to the displayed note.
    // 0.656.2: by folder too (legacy number ids repeat across folders).
    if (this.composerDraftForId === sel.id && this.composerDraftFolder === sel.folder) {
      ta.value = this.composerDraft;
    } else {
      this.keepLeftover();
      this.composerDraftForId = sel.id;
    }
    this.composerDraftFolder = sel.folder;
    const home = this.plugin.followingFolder(sel.folder); // 0.677.0: renamed since, before the panel redrew
    ta.addEventListener("input", () => {
      this.composerDraft = ta.value;
      this.composerDraftForId = sel.id;
      this.composerDraftFolder = home();
    });
    ta.addEventListener("keydown", (e) => {
      // Enter submits; Shift+Enter inserts a newline. Skip while an
      // IME composition or the autocomplete popover is active (the
      // popover handles its own Enter to accept a suggestion).
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        if (this.composerAutocomplete?.isOpen?.()) return;
        e.preventDefault();
        void this.submitComposer(sel);
      }
    });
    // 0.74.7: full-width send button BELOW the textarea. Plus icon +
    // explicit label so the action ("add a child note") is unambiguous.
    const sendBtn = composer.createEl("button", { cls: "stashpad-detail-composer-send", attr: { "aria-label": "Add child note" } });
    setIcon(sendBtn.createSpan({ cls: "stashpad-detail-composer-send-icon" }), "plus");
    sendBtn.createSpan({ cls: "stashpad-detail-composer-send-text", text: "Add child note" });
    sendBtn.title = "Add child note (Enter)";
    sendBtn.onclick = () => void this.submitComposer(sel);

    // Attach the shared composer autocomplete (# tags, [[ links, @…).
    // 0.202.0: Enter submits here, Shift+Enter inserts a newline.
    this.composerAutocomplete = new ComposerAutocomplete(this.app, ta, { insertsNewline: (e) => e.shiftKey });
    this.composerAutocomplete.attach();
  }

  /** 0.653.41: a note is being written; a second Enter waits for it. */
  private submitting = false;

  private async submitComposer(sel: { folder: string; id: StashpadId; file: TFile }): Promise<void> {
    const text = (this.composerInputEl?.value ?? "").trim();
    if (!text || this.submitting) return;
    const view = this.source.view() as DetailHostView | null;
    if (!view || view.getViewType?.() !== STASHPAD_VIEW_TYPE || typeof view.createNoteUnder !== "function") {
      notify("Open a Stashpad view to add notes.");
      return;
    }
    // createNoteUnder is view-private but callable at runtime; the
    // explicit parentOverride (sel.id) makes the new note a child of
    // the displayed note regardless of the view's current focus.
    // 0.653.41 (review (m) r13 M3): null = refused or failed (it said why).
    // The box was cleared all the same, and the text was lost.
    let id: StashpadId | null = null;
    this.submitting = true;
    // The box's own folder: `sel` can still have the name from before a rename.
    const home = (this.composerDraftForId === sel.id && this.draftHome) || this.plugin.followingFolder(sel.folder);
    this.sending = { text, id: sel.id, folder: home };
    const kept = this.kept, settled = kept.hold(); // leaving the note hands the box a new copy; this one is the send's
    try {
      id = await view.createNoteUnder(text, sel.id);
    } catch (e) {
      notify(`Couldn't add note: ${(e as Error).message}`);
    } finally { this.submitting = false; this.sending = null; settled(); }
    const here = this.composerDraftForId === sel.id && this.composerDraftFolder === home();
    if (id === null) {
      // The panel moved on (its leftover was kept without this text), or the
      // box no longer holds it: keep it as a draft.
      // (Mid-render the box is null: its saved copy, composerDraft, counts.)
      if (!here || !(this.composerInputEl?.value ?? this.composerDraft).trimStart().startsWith(text)) await kept.save(text, false, this.keepTarget(home()));
      if (here) void this.keepText(true); // the box's copy follows what it holds
      return;
    }
    if (kept !== this.kept) kept.drop(this.keepTarget(home())); // a copy that held the sent text
    if (!here) return;
    // Clear what was sent (text typed since stays), re-render to show the new
    // child, and keep focus in the composer for rapid successive entry.
    const now = this.composerInputEl?.value ?? this.composerDraft;
    const left = now.trim() === text ? "" : now.trimStart().startsWith(text) ? now.trimStart().slice(text.length).trimStart() : now;
    this.composerDraft = left;
    if (this.composerInputEl) this.composerInputEl.value = left;
    void this.keepText(true); // what's left; nothing: the copy goes
    await this.render();
    window.setTimeout(() => this.composerInputEl?.focus(), 0);
  }

  /** Sub-section that lists the note's direct children with an
   *  outline-style expander (chevron toggle) on each row that has
   *  grandchildren. 0.74.2 — same pattern as the Pinned panel's
   *  renderPinnedSubtree. Click a label to navigate the active
   *  Stashpad view to that child. */
  private renderChildren(parent: HTMLElement, folder: string, noteId: StashpadId): void {
    const view = this.source.view() as DetailHostView | null;
    if (!view || view.getViewType?.() !== STASHPAD_VIEW_TYPE) return;
    const tree = view.tree;
    if (!tree?.getChildren) return;
    const children = tree.getChildren(noteId) as Array<{ id: string; file: TFile | null }>;
    if (!children || children.length === 0) return;
    const section = parent.createDiv({ cls: "stashpad-detail-children" });
    section.createDiv({ cls: "stashpad-detail-children-header", text: `Children (${children.length})` });
    const list = section.createDiv({ cls: "stashpad-detail-children-list" });
    for (const child of children) {
      if (!child.file) continue;
      this.renderDetailChildRow(list, view, tree, folder, child, 0);
    }
  }

  /** Recursive renderer for one row in the children outline. Handles
   *  expansion via a chevron toggle on rows that have descendants —
   *  toggling adds/removes the child's id to/from this.expanded and
   *  re-renders. Indent depth scales by 16px per level, matching the
   *  Pinned panel convention. */
  private renderDetailChildRow(
    parent: HTMLElement,
    view: DetailHostView,
    tree: TreeIndex,
    folder: string,
    node: { id: string; file: TFile | null },
    depth: number,
    seen: Set<string> = new Set(),
  ): void {
    if (!node.file) return;
    // Cycle guard: a corrupted tree whose parent chain loops would otherwise
    // recurse forever and blow the stack when the row is expanded. (0.140.6)
    if (seen.has(node.id)) return;
    const fm = (this.app.metadataCache.getFileCache(node.file)?.frontmatter ?? {});
    const color = typeof fm.color === "string" && isHexColor(fm.color) ? fm.color : null;
    const completed = fm.completed === true;
    const grandchildren = tree.getChildren(node.id) as Array<{ id: string; file: TFile | null }>;
    const hasGrandkids = grandchildren.length > 0;
    const key = `${folder}|${node.id}`;
    const isExpanded = this.expanded.has(key);

    const row = parent.createDiv({ cls: "stashpad-detail-child-row" });
    if (completed) row.addClass("is-completed");
    if (depth > 0) row.style.paddingLeft = `${depth * 16}px`;

    // 0.74.5: HTML5 drag-reorder. Carries the dragged note id; the
    // drop delegates to the active view's reorderToTarget (tree-based,
    // so it works regardless of the view's current focus). Dropping
    // in the top half = before the target, bottom half = after.
    row.draggable = true;
    row.dataset.id = node.id;
    row.addEventListener("dragstart", (e) => {
      e.dataTransfer?.setData("text/plain", node.id);
      if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
      row.addClass("is-dragging");
    });
    row.addEventListener("dragend", () => row.removeClass("is-dragging"));
    row.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
      const rect = row.getBoundingClientRect();
      const before = (e.clientY - rect.top) < rect.height / 2;
      row.toggleClass("drop-before", before);
      row.toggleClass("drop-after", !before);
    });
    row.addEventListener("dragleave", () => {
      row.removeClass("drop-before");
      row.removeClass("drop-after");
    });
    row.addEventListener("drop", (e) => {
      e.preventDefault();
      row.removeClass("drop-before");
      row.removeClass("drop-after");
      const draggedId = e.dataTransfer?.getData("text/plain");
      if (!draggedId || draggedId === node.id) return;
      const rect = row.getBoundingClientRect();
      const before = (e.clientY - rect.top) < rect.height / 2;
      if (typeof view.reorderToTarget === "function") {
        void view.reorderToTarget([draggedId], node.id, before ? "before" : "after");
      }
    });

    // 0.74.5: full context menu — delegate to the active view's
    // openNoteMenu, which normalizes selection to the right-clicked
    // node before building the menu (so every cmd* action targets
    // this child). Identical menu to the main list.
    row.oncontextmenu = (e) => {
      e.preventDefault();
      const treeNode = tree.get(node.id);
      if (treeNode && typeof view.openNoteMenu === "function") {
        view.openNoteMenu(e, treeNode);
      }
    };

    // 0.74.3: child-count badge instead of a caret. Collapsed = muted
    // count, expanded = accent tint (children listed below). Empty
    // slot for childless rows keeps titles aligned.
    const toggle = row.createSpan({ cls: "stashpad-detail-child-toggle" });
    if (hasGrandkids) {
      renderCountBadge(toggle, grandchildren.length, isExpanded);
      toggle.onclick = (e) => {
        e.stopPropagation();
        if (this.expanded.has(key)) this.expanded.delete(key);
        else this.expanded.add(key);
        void this.render();
      };
    }

    // 0.76.10: task checkbox when the child is a task. Click toggles
    // `completed` via the active view (shared undo/log path).
    const isTask = fmHasTag(fm, "task") || fm.task === true || fm.completed !== undefined;
    if (isTask) {
      const cb = row.createSpan({ cls: "stashpad-detail-child-checkbox" });
      setIcon(cb, completed ? "square-check-big" : "square");
      cb.title = completed ? "Mark not done" : "Mark done";
      // 0.76.12: checkbox owns its pointer events — never selects or
      // navigates the row.
      cb.addEventListener("mousedown", (e) => e.stopPropagation());
      cb.addEventListener("dblclick", (e) => { e.preventDefault(); e.stopPropagation(); });
      cb.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        const treeNode = tree.get(node.id);
        if (treeNode && typeof view.toggleCompletedForNode === "function") {
          void view.toggleCompletedForNode(treeNode);
        }
      };
    }

    const icon = row.createSpan({ cls: "stashpad-detail-child-icon" });
    setIcon(icon, hasGrandkids ? "folder-tree" : "file-text");
    if (color) icon.style.color = color;

    const label = row.createSpan({ cls: "stashpad-detail-child-title", text: this.plugin.isFileObscured(node.file) ? "Hidden note" : this.titleFor(node.file) });
    label.onclick = () => { if (view?.navigateTo) view.navigateTo(node.id); };

    if (hasGrandkids && isExpanded) {
      const nextSeen = new Set(seen).add(node.id);
      for (const grandchild of grandchildren) {
        this.renderDetailChildRow(parent, view, tree, folder, grandchild, depth + 1, nextSeen);
      }
    }
  }

  /** Author / contributors / last-edit / path footer. Each piece is
   *  optional — we skip the line if there's nothing to show. */
  private renderFooterMeta(parent: HTMLElement, file: TFile, fm: Fm, sel: { folder: string; id: StashpadId }): void {
    const meta = parent.createDiv({ cls: "stashpad-detail-footer-meta" });
    const lines: Array<{ label: string; value: string }> = [];
    if (typeof fm.author === "string" && fm.author) lines.push({ label: "Author", value: this.stripWikiLink(fm.author) });
    if (Array.isArray(fm.contributors)) {
      const list = fm.contributors
        .filter((c: unknown): c is string => typeof c === "string")
        .map((c: string) => this.stripWikiLink(c));
      if (list.length > 0) lines.push({ label: "Contributors", value: list.join(", ") });
    }
    if (typeof fm.created === "string") lines.push({ label: "Created", value: this.formatTime(fm.created) });
    // 0.593.0: "Edited" (the row footer's word) under Created, and only for a
    // real edit: a `modified` within a second of `created` is the creation
    // stamp, which would just repeat the line above.
    if (typeof fm.modified === "string") {
      const m = Date.parse(fm.modified);
      const c = typeof fm.created === "string" ? Date.parse(fm.created) : NaN;
      const sameAsCreated = !Number.isNaN(m) && !Number.isNaN(c) && m - c < 1000;
      if (!sameAsCreated) lines.push({ label: "Edited", value: this.formatTime(fm.modified) });
    }
    lines.push({ label: "Path", value: file.path });
    lines.push({ label: "ID", value: sel.id });
    if (lines.length === 0) { meta.remove(); return; }
    for (const line of lines) {
      const row = meta.createDiv({ cls: "stashpad-detail-meta-line" });
      row.createSpan({ cls: "stashpad-detail-meta-key", text: line.label });
      row.createSpan({ cls: "stashpad-detail-meta-val", text: line.value });
    }
  }

  // ---------- Helpers ----------

  /** 0.653.58: "Cover everything" covers a note revealed here as well. */
  refreshObscured(): void { this.detailObscureRevealed = null; this.scheduleRender(); }

  private titleFor(file: TFile): string {
    // Strip the trailing -id suffix that Stashpad slug filenames carry.
    return titleFromBasename(file.basename);
  }

  private stripFrontmatter(raw: string): string {
    if (!raw.startsWith("---")) return raw;
    const end = raw.indexOf("\n---", 3);
    if (end < 0) return raw;
    return raw.slice(end + 4).replace(/^\n+/, "");
  }

  private stripWikiLink(s: string): string {
    // Convert [[path|display]] or [[path]] to a friendly display string.
    const m = s.match(/^\[\[(.+?)(?:\|(.+))?\]\]$/);
    if (m) return m[2] ?? (m[1].split("/").pop() ?? m[1]).replace(/\.md$/, "");
    return s;
  }

  private formatTime(iso: string): string {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return iso;
    // 0.76.6: honour the user's date format + timezone prefs instead
    // of the verbose default toLocaleString().
    return formatDateTime(t, this.plugin.settings);
  }

  private async openInStashpad(folder: string, id: StashpadId): Promise<void> {
    try {
      // Navigate the returned leaf — the MRU pointer can still be the old tab.
      const leaf = await this.plugin.activateViewForFolder(folder);
      if (id !== ROOT_ID) this.plugin.navigateLeafTo(leaf, folder, id);
    } catch (e) {
      notify(`Couldn't open: ${(e as Error).message}`);
    }
  }
}

/** 0.74.1: right-sidebar detail view. Counterpart to the left-side panels view
 *  (Pinned/Shared/Tasks): left = navigation, right = current-row inspection.
 *  0.612.0: a thin shell around DetailPanel, following whichever Stashpad tab
 *  was used last. */
export class StashpadDetailView extends ItemView {
  private panel: DetailPanel | null = null;

  constructor(leaf: WorkspaceLeaf, private plugin: StashpadPlugin) {
    super(leaf);
  }

  getViewType(): string { return STASHPAD_DETAIL_VIEW_TYPE; }
  getDisplayText(): string { return "Stashpad detail"; }
  getIcon(): string { return "panel-right"; }

  /** 0.587.0: the delay setting changed — re-time the running countdown. */
  retimeObscureReblur(): void { this.panel?.retimeObscureReblur(); }

  async onOpen(): Promise<void> {
    const plugin = this.plugin;
    this.panel = new DetailPanel(plugin, this.contentEl, {
      view: () => plugin.lastActiveStashpadLeaf?.view ?? null,
      liveView: () => plugin.activeStashpadLeafIfOpen()?.view ?? null,
      selection: () => plugin.getActiveStashpadSelection(),
      embedded: false,
      ownLeaf: this.leaf,
    });
    this.addChild(this.panel);
    this.panel.load(); // no-op when addChild already loaded it
  }

  async onClose(): Promise<void> {
    if (this.panel) this.removeChild(this.panel);
    this.panel = null;
  }
}

/** Open the detail panel in the RIGHT sidebar. Reuses an existing
 *  leaf if one is already open. */
export async function openStashpadDetailView(app: App): Promise<void> {
  const existing = app.workspace.getLeavesOfType(STASHPAD_DETAIL_VIEW_TYPE);
  if (existing.length > 0) {
    void app.workspace.revealLeaf(existing[0]);
    return;
  }
  const leaf = app.workspace.getRightLeaf(false);
  if (!leaf) {
    notify("Stashpad: couldn't open the detail panel.");
    return;
  }
  await leaf.setViewState({ type: STASHPAD_DETAIL_VIEW_TYPE, active: true });
  void app.workspace.revealLeaf(leaf);
}
