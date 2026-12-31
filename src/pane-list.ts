import { Component, Menu, TFile, TFolder, setIcon } from "obsidian";
import type StashpadPlugin from "./main";
import { TreeIndex } from "./tree-index";
import { ROOT_ID, type StashpadId, type TreeNode } from "./types";
import { titleFromBasename } from "./slug-service";
import { ComposerAutocomplete } from "./composer-autocomplete";
import { renderCountBadge } from "./panels-view";
import { notify } from "./notify";

export interface PaneListState { folder: string; focusId: StashpadId }

/** The parts of the owning Stashpad view the list uses (some are private there). */
type PaneOwner = {
  noteFolder?: string;
  sortStore?: { getMode?: (folder: string, parent: StashpadId) => string };
  order?: { getOrder?: (folder: string, parent: StashpadId) => string[] | undefined };
  navigateTo?: (id: StashpadId) => void;
  createNoteUnder?: (body: string, parent: StashpadId, opts: { record: boolean; targetFolder: string; keepComposer: boolean; noSentNotice: boolean }) => Promise<StashpadId | null>;
} | null | undefined;

export interface PaneListHost {
  /** The Stashpad view the pane lives in. Note creation goes through its
   *  createNoteUnder (templates, undo, folder guards all apply). */
  owner(): unknown;
  state(): PaneListState;
  /** Save a new folder / level with the tab. */
  setState(s: PaneListState): void;
}

/** 0.613.0: a second, lighter Stashpad list for the side pane — any folder,
 *  any level, with its own composer. Tap a note to go into it, the up arrow to
 *  go back out, the folder button to switch folders, ↗ to open that note in
 *  the main list (or a new tab for another folder).
 *
 *  It keeps its OWN TreeIndex for its folder (the main list's tree only covers
 *  the main list's folder), kept live by the same metadata-cache hook the view
 *  uses. The composer is built once and never re-rendered, so typing in it
 *  (and the phone keyboard) survives every list refresh. */
export class PaneList extends Component {
  private tree: TreeIndex;
  private detachHook: (() => void) | null = null;
  private renderTimer: number | null = null;
  private titleEl!: HTMLElement;
  private upBtn!: HTMLButtonElement;
  private listEl!: HTMLElement;
  private inputEl!: HTMLTextAreaElement;
  private autocomplete: ComposerAutocomplete | null = null;
  private submitting = false;
  /** The folder `tree` was last rebuilt for; the saved folder can change under
   *  us (setState on a live tab, a folder rename, "follow the main list"). */
  private builtFolder: string | null = null;
  /** Set once the metadata cache has finished a pass since load. Before that a
   *  missing level may just not be parsed yet, so it isn't reset for good. */
  private cacheSettled = false;
  private unsubscribeOwner: (() => void) | null = null;

  constructor(private plugin: StashpadPlugin, private host: HTMLElement, private opts: PaneListHost) {
    super();
    this.tree = new TreeIndex(plugin.app);
  }

  private get folder(): string { return this.opts.state().folder; }
  private get focusId(): StashpadId { return this.opts.state().focusId; }

  onload(): void {
    const root = this.host;
    root.empty();
    root.addClass("stashpad-pane-list");

    const head = root.createDiv({ cls: "stashpad-pane-list-head" });
    this.upBtn = head.createEl("button", { cls: "clickable-icon stashpad-pane-list-up", attr: { "aria-label": "Up one level" } });
    setIcon(this.upBtn, "arrow-up");
    this.upBtn.addEventListener("click", () => this.goUp());
    this.titleEl = head.createDiv({ cls: "stashpad-pane-list-title" });
    const folderBtn = head.createEl("button", { cls: "clickable-icon stashpad-pane-list-folder", attr: { "aria-label": "Switch folder" } });
    setIcon(folderBtn, "folder");
    folderBtn.addEventListener("click", (e) => this.openFolderMenu(e));

    this.listEl = root.createDiv({ cls: "stashpad-pane-list-rows" });

    const composer = root.createDiv({ cls: "stashpad-pane-list-composer" });
    this.inputEl = composer.createEl("textarea", {
      cls: "stashpad-pane-list-input stashpad-md-input",
      attr: { rows: "2", placeholder: "New note here…" },
    });
    this.inputEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        if (this.autocomplete?.isOpen?.()) return;
        e.preventDefault();
        void this.submit();
      }
    });
    const send = composer.createEl("button", { cls: "stashpad-pane-list-send mod-cta", attr: { "aria-label": "Add note" } });
    setIcon(send, "arrow-up");
    send.addEventListener("mousedown", (e) => e.preventDefault()); // keep the keyboard up
    send.addEventListener("click", () => void this.submit());
    this.autocomplete = new ComposerAutocomplete(this.plugin.app, this.inputEl, { insertsNewline: (e) => e.shiftKey });
    this.autocomplete.attach();

    this.ensureTree();
    this.detachHook = this.tree.hookMetadataCache(() => this.scheduleRender());
    // Cold start / sync burst: the first rebuild can run before the cache has
    // parsed the folder. Catch up when it settles (the main list does the same).
    this.cacheSettled = !!(this.plugin.app.metadataCache as unknown as { resolved?: boolean }).resolved;
    this.registerEvent(this.plugin.app.metadataCache.on("resolved", () => {
      this.cacheSettled = true;
      if (this.builtFolder != null) this.tree.rebuild(this.builtFolder);
      this.scheduleRender();
    }));
    // A folder rename: keep pointing at it under its new name, rather than
    // letting the next note recreate the old (empty) folder.
    this.registerEvent(this.plugin.app.vault.on("rename", (file, oldPath) => {
      if (!(file instanceof TFolder)) return;
      const cur = this.opts.state().folder;
      if (cur !== oldPath && !cur.startsWith(oldPath + "/")) return;
      this.opts.setState({ folder: file.path + cur.slice(oldPath.length), focusId: this.focusId });
      this.scheduleRender();
    }));
    // The main list switching folders matters when the pane follows it.
    this.unsubscribeOwner = this.plugin.onStashpadContentChange((source) => {
      if (source === this.opts.owner()) this.scheduleRender();
    });
    this.renderList(true);
  }

  /** Does the folder still exist? A missing one must never be written to:
   *  createNoteUnder would recreate it. */
  private folderExists(folder: string): boolean {
    return this.plugin.app.vault.getAbstractFileByPath(folder) instanceof TFolder;
  }

  /** Rebuild the tree when the folder to show isn't the one it was built for. */
  private ensureTree(): void {
    const folder = this.folder;
    if (this.builtFolder === folder) return;
    this.builtFolder = folder;
    this.tree.rebuild(folder);
  }

  /** The level to show and write under: the saved one if the tree has it. */
  private currentFocus(): StashpadId {
    const f = this.focusId;
    return f !== ROOT_ID && !this.tree.get(f) ? ROOT_ID : f;
  }

  onunload(): void {
    this.unsubscribeOwner?.();
    this.unsubscribeOwner = null;
    this.detachHook?.();
    this.detachHook = null;
    this.autocomplete?.detach();
    this.autocomplete = null;
    if (this.renderTimer != null) window.clearTimeout(this.renderTimer);
    this.renderTimer = null;
  }

  private scheduleRender(): void {
    if (this.renderTimer != null) return;
    this.renderTimer = window.setTimeout(() => {
      this.renderTimer = null;
      if (this.host.isConnected) this.renderList(false);
    }, 80);
  }

  private titleOf(node: TreeNode | undefined): string {
    return node?.file ? titleFromBasename(node.file.basename) : "";
  }

  /** Children of `parentId` in the folder's manual order when one is set,
   *  else the tree's own (creation) order — the main list's sort modes need
   *  that list's own state, so they aren't reproduced here. */
  private childrenOf(parentId: StashpadId): TreeNode[] {
    const kids = this.tree.getChildren(parentId).filter((n) => n.file);
    const owner = this.opts.owner() as PaneOwner;
    try {
      if (owner?.sortStore?.getMode?.(this.folder, parentId) === "manual") {
        const order: string[] = owner.order?.getOrder?.(this.folder, parentId) ?? [];
        if (order.length) {
          const pos = new Map(order.map((id, i) => [id, i]));
          return [...kids].sort((a, b) => (pos.get(a.id) ?? Infinity) - (pos.get(b.id) ?? Infinity));
        }
      }
    } catch { /* fall back to tree order */ }
    return kids;
  }

  private renderList(scrollToEnd: boolean): void {
    this.ensureTree();
    const missing = !this.folderExists(this.folder);
    const focus = this.currentFocus();
    // The level we were on is gone (deleted, moved out): back to the top — but
    // only once the cache has settled, or a cold start would forget the level.
    if (focus !== this.focusId && this.cacheSettled) {
      this.opts.setState({ folder: this.folder, focusId: ROOT_ID });
    }
    this.inputEl.disabled = missing;
    const folderName = this.folder.split("/").pop() || this.folder || "Stashpad";
    const here = focus === ROOT_ID ? folderName : (this.titleOf(this.tree.get(focus)) || folderName);
    this.titleEl.setText(here);
    this.titleEl.setAttr("title", focus === ROOT_ID ? this.folder : `${folderName} › ${here}`);
    this.upBtn.disabled = focus === ROOT_ID;
    this.inputEl.placeholder = focus === ROOT_ID ? `New note in ${folderName}…` : `New note under ${here}…`;

    const atEnd = scrollToEnd || this.listEl.scrollHeight - this.listEl.scrollTop - this.listEl.clientHeight < 8;
    const keepTop = this.listEl.scrollTop;
    this.listEl.empty();
    const kids = missing ? [] : this.childrenOf(focus);
    if (missing) {
      this.listEl.createDiv({ cls: "stashpad-pane-list-empty", text: "This folder was moved, renamed or deleted. Pick another with the folder button." });
    } else if (!kids.length) {
      this.listEl.createDiv({ cls: "stashpad-pane-list-empty", text: focus === ROOT_ID ? "No notes in this folder yet." : "No notes under this one yet." });
    }
    for (const node of kids) this.renderRow(node);
    // Chat-style like the main list: newest at the bottom, so stay pinned to
    // the bottom unless the user had scrolled up.
    this.listEl.scrollTop = atEnd ? this.listEl.scrollHeight : keepTop;
  }

  private renderRow(node: TreeNode): void {
    const file = node.file;
    if (!(file instanceof TFile)) return;
    const grandkids = this.tree.getChildren(node.id).filter((n) => n.file).length;
    const row = this.listEl.createDiv({ cls: "stashpad-pane-list-row" });
    const fm = (this.plugin.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
    if (fm.completed === true) row.addClass("is-completed");
    const label = row.createDiv({ cls: "stashpad-pane-list-row-title", text: this.titleOf(node) || file.basename });
    label.setAttr("title", "Open this note's level");
    if (grandkids > 0) renderCountBadge(row.createSpan({ cls: "stashpad-pane-list-row-count" }), grandkids, false);
    const open = row.createEl("button", { cls: "clickable-icon stashpad-pane-list-row-open", attr: { "aria-label": "Open in the main list" } });
    setIcon(open, "arrow-up-right");
    open.addEventListener("click", (e) => { e.stopPropagation(); void this.openInMain(node.id); });
    row.addEventListener("click", () => this.goInto(node.id));
  }

  private goInto(id: StashpadId): void {
    this.opts.setState({ folder: this.folder, focusId: id });
    this.renderList(true);
  }

  private goUp(): void {
    const node = this.tree.get(this.currentFocus());
    const parent = (node?.parent) ?? ROOT_ID;
    this.opts.setState({ folder: this.folder, focusId: this.tree.get(parent) ? parent : ROOT_ID });
    this.renderList(true);
  }

  setFolder(folder: string): void {
    if (folder === this.folder) return;
    this.opts.setState({ folder, focusId: ROOT_ID });
    this.renderList(true);
  }

  private openFolderMenu(e: MouseEvent): void {
    const current = this.folder;
    const owner = this.opts.owner() as PaneOwner;
    const menu = new Menu();
    const label = (f: string): string => f.split("/").pop() || f || "Stashpad";
    const add = (f: string, note?: string): void => {
      menu.addItem((i) => i.setTitle(note ? `${label(f)} (${note})` : label(f))
        .setIcon(this.plugin.getFolderIcon(f) ?? "folder")
        .setChecked(f === current)
        .onClick(() => this.setFolder(f)));
    };
    const mainFolder: string = owner?.noteFolder ?? "";
    if (mainFolder) add(mainFolder, "main list");
    for (const f of this.plugin.quickDestinationFolders(mainFolder)) if (f !== mainFolder) add(f);
    if (current && current !== mainFolder && !this.plugin.quickDestinationFolders(mainFolder).includes(current)) add(current);
    const btn = e.currentTarget as HTMLElement | null;
    if (e.detail === 0 && btn) {
      const r = btn.getBoundingClientRect();
      menu.showAtPosition({ x: r.left, y: r.bottom });
    } else {
      menu.showAtMouseEvent(e);
    }
  }

  private async openInMain(id: StashpadId): Promise<void> {
    const owner = this.opts.owner() as PaneOwner;
    try {
      if (owner?.noteFolder === this.folder && typeof owner.navigateTo === "function") {
        owner.navigateTo(id);
        return;
      }
      // Another folder: a fresh tab, so the main list stays where it is.
      const leaf = await this.plugin.activateViewForFolder(this.folder);
      this.plugin.navigateLeafTo(leaf, this.folder, id);
    } catch (err) {
      notify(`Couldn't open: ${(err as Error).message}`);
    }
  }

  private async submit(): Promise<void> {
    const text = this.inputEl.value.trim();
    if (!text || this.submitting) return;
    const owner = this.opts.owner() as PaneOwner;
    if (typeof owner?.createNoteUnder !== "function") return;
    this.ensureTree();
    if (!this.folderExists(this.folder)) {
      notify("This folder was moved, renamed or deleted. Pick another with the folder button.");
      return;
    }
    this.submitting = true;
    try {
      const id = await owner.createNoteUnder(text, this.currentFocus(), {
        record: true,
        targetFolder: this.folder,
        keepComposer: true,     // undo must not touch the MAIN composer's draft
        noSentNotice: true,     // you can see it land right here
      });
      if (id) {
        this.inputEl.value = "";
        this.inputEl.dispatchEvent(new Event("input"));
      }
    } catch (err) {
      notify(`Couldn't add note: ${(err as Error).message}`);
    } finally {
      this.submitting = false;
    }
  }
}
