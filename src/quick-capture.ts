import { App, Modal, Platform, setIcon } from "obsidian";
import { notify } from "./notify";
import type StashpadPlugin from "./main";
import { ComposerAutocomplete } from "./composer-autocomplete";
import { renderFormattingToolbar } from "./formatting-toolbar";
import { getSettings } from "./settings";
import { KeptText, leftAfterSend, ownText, watchText, type KeepTarget, type KeptCopy, type TextWindow } from "./kept-text";

/** 0.330.0: global quick-capture. A hotkey pops this small box from anywhere in
 *  Obsidian; you type a note, optionally drop/attach files, pick which Stashpad
 *  it files into, and it dismisses. Creation + attachment import are routed
 *  through a view for the chosen folder (see StashpadPlugin.runQuickCapture), so
 *  they reuse the exact composer paths — no divergent note writer.
 *
 *  Files are STAGED (kept as File objects) and imported at submit time into the
 *  chosen folder's _attachments, so switching the destination before sending
 *  never strands an attachment in the wrong folder. */
export class QuickCaptureModal extends Modal implements TextWindow {
  private staged: File[] = [];
  private folder: string;
  private textEl: HTMLTextAreaElement | null = null;
  private chipsEl: HTMLElement | null = null;
  private autocomplete: ComposerAutocomplete | null = null;
  private submitting = false;
  /** 0.364.2: split-on-newlines toggle (composer parity), seeded from the setting. */
  private split: boolean;
  /** 0.656.3: a copy of the text kept as a draft while the box is open (on a
   *  pause in typing, when Obsidian loses focus, quits or reloads), so a quit
   *  doesn't lose it. Closing and a failed save reuse the same draft. */
  private kept = new KeptText();
  private unwatch: (() => void) | null = null;
  /** The folder the copy was last kept in. */
  private keptIn: string | null = null;

  constructor(app: App, private plugin: StashpadPlugin) {
    super(app);
    const folders = plugin.discoverStashpadFolders();
    const last = plugin.settings.lastCaptureFolder;
    this.folder = last && folders.includes(last) ? last : (folders[0] ?? "");
    this.split = getSettings().splitOnLines;
  }

  onOpen(): void {
    const { contentEl, modalEl, titleEl } = this;
    modalEl.addClass("stashpad-quickcapture-modal");
    titleEl.setText("Quick capture");
    contentEl.empty();

    const folders = this.plugin.discoverStashpadFolders();
    if (folders.length === 0) {
      contentEl.createEl("p", { text: "No Stashpad folders found yet. Open a Stashpad folder first, then capture into it." });
      const close = contentEl.createEl("button", { cls: "mod-cta", text: "OK" });
      close.onclick = () => this.close();
      return;
    }

    // The text box.
    const ta = contentEl.createEl("textarea", { cls: "stashpad-qc-input", attr: { placeholder: "Capture a note…  (Ctrl/Cmd+Enter to save)", rows: "4" } });
    this.textEl = ta;
    // Composer parity: [[ / # / @ autocomplete. Enter inserts a newline here;
    // Mod+Enter submits (handled below), so list continuation always applies.
    this.autocomplete = new ComposerAutocomplete(this.app, ta, { insertsNewline: () => true });
    this.autocomplete.attach();
    this.unwatch = watchText(this, ta);

    // 0.364.2: formatting toolbar — composer/edit-modal parity, so quick capture
    // gets the same snippet + bold/highlight/etc. buttons. Full-width row above
    // the textarea (scrolls horizontally on mobile); gated on the same setting.
    // No "Modify formatting" inspector here — this is a fresh note, not an edit.
    if (getSettings().showComposerToolbar) {
      const bar = renderFormattingToolbar(contentEl, () => this.textEl, {
        app: this.app,
        snippets: getSettings().snippets,
        toolbarButtons: getSettings().toolbarButtons,
        spoilers: getSettings().spoilerMarkup,
        titleFor: () => (this.textEl?.value ?? "").split(/\r?\n/).find((l) => l.trim())?.trim(),
      });
      contentEl.insertBefore(bar, ta);
    }

    // Staged-attachment chips.
    this.chipsEl = contentEl.createDiv({ cls: "stashpad-qc-chips" });
    this.renderChips();

    // 0.364.2: destination row moved to the BOTTOM (above the buttons).
    const destRow = contentEl.createDiv({ cls: "stashpad-qc-dest" });
    destRow.createSpan({ cls: "stashpad-qc-dest-label", text: "File into" });
    const select = destRow.createEl("select", { cls: "stashpad-qc-select dropdown" });
    for (const f of folders) {
      const opt = select.createEl("option", { text: f, value: f });
      if (f === this.folder) opt.selected = true;
    }
    select.onchange = () => { this.folder = select.value; };

    // Action row: split toggle + attach (left) + Cancel/Save (right).
    const actions = contentEl.createDiv({ cls: "stashpad-qc-actions" });
    // 0.364.2: split-on-newlines toggle — composer parity. Each line/paragraph
    // (per the split mode) files as its own note.
    // Same "list-end" icon the composer's split toggle uses, plus the word, so it
    // reads like Attach beside it. Attach sits immediately to its right.
    const splitBtn = actions.createEl("button", { cls: "stashpad-qc-split", attr: { "aria-label": "Split into separate notes" } });
    setIcon(splitBtn, "list-end");
    splitBtn.createSpan({ text: " Split" });
    const syncSplit = (): void => {
      splitBtn.toggleClass("is-active", this.split);
      splitBtn.title = this.split ? "Split ON — each line becomes its own note (click to turn off)" : "Split into separate notes (each line → a note)";
    };
    syncSplit();
    splitBtn.onclick = () => { this.split = !this.split; syncSplit(); this.textEl?.focus(); };
    const attachBtn = actions.createEl("button", { cls: "stashpad-qc-attach", attr: { "aria-label": "Attach files" } });
    setIcon(attachBtn, "paperclip");
    attachBtn.createSpan({ text: " Attach" });
    const fileInput = actions.createEl("input", { cls: "stashpad-qc-fileinput", attr: { type: "file", multiple: "true" } });
    attachBtn.onclick = () => fileInput.click();
    fileInput.onchange = () => {
      if (fileInput.files) for (const f of Array.from(fileInput.files)) this.staged.push(f);
      fileInput.value = "";
      this.renderChips();
    };

    const cancel = actions.createEl("button", { text: "Cancel" });
    cancel.onclick = () => this.close();
    const save = actions.createEl("button", { cls: "mod-cta", text: "Save" });
    save.onclick = () => void this.submit();

    // Mod+Enter submits from the textarea.
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void this.submit();
      }
    });

    // Drag-and-drop anywhere on the modal stages the dropped files.
    const stop = (e: DragEvent): void => { e.preventDefault(); e.stopPropagation(); };
    contentEl.addEventListener("dragover", (e) => { stop(e); modalEl.addClass("is-drag-over"); });
    contentEl.addEventListener("dragleave", (e) => { stop(e); modalEl.removeClass("is-drag-over"); });
    contentEl.addEventListener("drop", (e) => {
      stop(e);
      modalEl.removeClass("is-drag-over");
      const dt = e.dataTransfer;
      if (dt?.files) for (const f of Array.from(dt.files)) this.staged.push(f);
      this.renderChips();
    });

    window.setTimeout(() => ta.focus(), 0);
  }

  private renderChips(): void {
    const host = this.chipsEl;
    if (!host) return;
    host.empty();
    host.toggleClass("is-empty", this.staged.length === 0);
    this.staged.forEach((f, i) => {
      const chip = host.createDiv({ cls: "stashpad-qc-chip" });
      const icon = chip.createSpan({ cls: "stashpad-qc-chip-icon" });
      setIcon(icon, "paperclip");
      chip.createSpan({ cls: "stashpad-qc-chip-name", text: f.name });
      const del = chip.createEl("button", { cls: "stashpad-qc-chip-del", text: "✕", attr: { "aria-label": "Remove attachment" } });
      del.onclick = () => { this.staged.splice(i, 1); this.renderChips(); };
    });
  }

  /** 0.656.0 (review lows L211): the text and files a running save is writing.
   *  Closing meanwhile keeps only what was added beyond them; the save keeps
   *  its own text as a draft if it then fails. */
  private inFlight: string | null = null;
  private inFlightFiles: File[] = [];
  /** Files a save that then failed had imported already. */
  private imported = new Map<File, { folder: string; link: string }>();
  private closed = false;

  /** Where the box's copy goes: a draft of the folder picked right now. */
  private target(folder: string = this.folder): KeepTarget {
    return {
      keepOnClose: (text, copy) => this.plugin.keepAsDraft(folder, text, "Your quick capture text", copy),
      dropKept: (id, text) => this.plugin.dropKeptCopy(id, text),
    };
  }
  /** TextWindow: keep the box's own text (not what a save is writing). */
  async keepText(quiet: boolean): Promise<void> {
    if (!this.folder || this.closed) return;
    const text = ownText(this.inFlight, this.textEl?.value ?? "");
    // The folder picked changed since the copy was kept: it moves there.
    if (this.keptIn && this.keptIn !== this.folder) this.kept.drop(this.target(this.keptIn));
    this.keptIn = text ? this.folder : null;
    if (text) await this.kept.save(text, quiet, this.target());
    else if (this.inFlight === null) this.kept.drop(this.target()); // else the save settles it
  }
  keeps(id: string): boolean { return this.kept.has(id); }
  letGo(): void { this.kept.letGo(); }

  private async submit(): Promise<void> {
    if (this.submitting) return;
    const ta = this.textEl;
    const before = ta?.value ?? "";
    const text = before.trim();
    if (!text && this.staged.length === 0) { notify("Nothing to capture."); return; }
    if (!this.folder) { notify("Pick a Stashpad to capture into."); return; }
    const folder = this.folder;
    // A copy: files dropped during the save are the box's, not this save's.
    const files = [...this.staged];
    const kept = this.kept; // closing hands the box a new copy; this one is the save's
    this.submitting = true;
    this.inFlight = before;
    this.inFlightFiles = files;
    const settled = kept.hold();
    let ok = false;
    try {
      ok = await this.plugin.runQuickCapture(folder, text, files, this.split, this.imported);
    } catch (e) {
      notify(`Quick capture failed: ${(e as Error).message}`);
    } finally { settled(); }
    const closed = this.closed;
    // 0.656.0: only what was saved leaves the box, BEFORE the save counts as
    // done (review: a second Save or an Esc in between sent or kept it again).
    // Text typed or files dropped during a slow save (attachment import) stay.
    if (ok && !closed) {
      this.staged = this.staged.filter((f) => !files.includes(f));
      if (ta) ta.value = leftAfterSend(before, ta.value);
      this.renderChips();
    }
    this.submitting = false;
    this.inFlight = null;
    this.inFlightFiles = [];
    if (!ok) {
      // Closed while saving: onClose kept only what was added since (or all
      // of it, when the saved part was edited: then it's kept already). A save
      // that failed keeps its own text now.
      if (closed && text && !this.closeKeptAll) {
        // 0.673.1 (review lows): closing kept what was added since as a draft of
        // its own. One draft of all of it instead, unless that one was changed.
        const part = this.closeKept, copy = await part?.copy;
        const whole = !!part && !!copy?.id && this.plugin.dropKeptCopy(copy.id, copy.wrote ?? "");
        await kept.save(whole ? part.all : text, false, this.target(folder));
      }
      else if (!closed) void this.keepText(true); // the box still holds it: its copy follows
      // Review r2: closing didn't count the files this save held; say so now.
      if (closed && files.length) notify(`${files.length === 1 ? "The attached file wasn't" : `${files.length} attached files weren't`} saved: attach ${files.length === 1 ? "it" : "them"} again to capture ${files.length === 1 ? "it" : "them"}.`);
      return; // open: the text stays in the box
    }
    if (closed) kept.drop(this.target(folder)); // a copy that held the saved text
    else void this.keepText(true); // what's left in the box; nothing: the copy goes
    this.plugin.settings.lastCaptureFolder = folder;
    try { await this.plugin.persistSettingsQuiet("quick-capture"); } catch { /* goes with the next save */ }
    if (this.closed) return;
    if (!(ta?.value ?? "").trim() && this.staged.length === 0) { this.close(); return; }
    notify("Saved. What you added while it was saving is still in the box.");
    ta?.focus();
  }

  /** Closed during a save, with the saved part edited: the draft holds all of it. */
  private closeKeptAll = false;
  /** Closed during a save: the draft of what was added since, and all of the box. */
  private closeKept: { copy: Promise<KeptCopy | undefined>; all: string } | null = null;

  /** 0.656.0 (review lows L72, L139, L283): Esc, Cancel, the X or a tap outside
   *  used to throw the text away. It's kept as a draft of the chosen folder
   *  (floating capture does the same); staged files can't be, so it says so. */
  onClose(): void {
    const now = this.textEl?.value ?? "";
    const text = ownText(this.inFlight, now);
    // Review r3: only when the saved text is still in it (replaced: it isn't).
    this.closeKeptAll = this.inFlight !== null && !!text && !now.startsWith(this.inFlight) && now.includes(this.inFlight.trim());
    const files = this.staged.filter((f) => !this.inFlightFiles.includes(f)).length;
    // 0.656.3: into the copy kept while it was open (one draft, not two).
    if (text && this.folder) {
      const copy = this.kept.save(text, false, this.target());
      if (this.inFlight !== null && now.startsWith(this.inFlight)) this.closeKept = { copy, all: now.trim() };
    }
    else if (this.inFlight === null && this.folder) this.kept.drop(this.target()); // else the save settles it
    if (this.inFlight === null) this.kept = new KeptText();
    this.unwatch?.();
    this.unwatch = null;
    if (files) notify(`${files === 1 ? "The attached file wasn't" : `${files} attached files weren't`} saved: attach ${files === 1 ? "it" : "them"} again to capture ${files === 1 ? "it" : "them"}.`);
    this.closed = true;
    this.autocomplete?.detach();
    this.autocomplete = null;
    this.contentEl.empty();
    void Platform.isMobile;
  }
}
