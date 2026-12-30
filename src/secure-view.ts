/** 0.620.4 — what a Stashpad tab shows for an open secure folder (secure
 *  folders step 4b, commit 5).
 *
 *  The normal list render assumes a Markdown file behind every row (titles
 *  from the render cache, bodies through NoteBodyRenderer's persisted cache,
 *  drag and drop, filters, sidecars). A secure folder has none of that, so its
 *  tab draws this instead, from the folder's SecureSession:
 *  - "Unlocking…" (n of N headers read) while the quiet keychain unlock and
 *    the header read run (decision Q3-B);
 *  - the Locked screen with an Unlock button after a lock, or when this
 *    device's keychain couldn't open it;
 *  - the list: the folder name and a Lock button, a line for notes that
 *    couldn't be opened with a Details window (Q13-A), a breadcrumb when
 *    zoomed into a note, and the rows. A row shows its sealed title until it
 *    is on screen; then its body is decrypted (session.readBody, memory only)
 *    and rendered with Obsidian's MarkdownRenderer. Nothing here writes a
 *    file, a cache or a setting. Clicking a row zooms into it.
 *  The composer (adding notes) and the keyboard come in later 4b commits. */
import { Component, Menu, Modal, Platform, SuggestModal, getLinkpath, moment, resolveSubpath, setIcon, type App } from "obsidian";
import { secureReorderAmong, secureReorderPositions, type SecureHeaderPatch } from "./secure-header-patch";
import {
  hoistSecurePinned, isSecureColor, secureColorPatch, secureCompletePatch, secureIsCompleted, secureIsTaskTagged, secureListPinPatch,
  secureFindHaystack, secureNoteColor, securePinAt, securePinEdge, secureShowsTick, secureTaskPatch, type SecurePinEdge,
} from "./secure-note-state";
import { secureNoteTags, withBodyTags } from "./secure-tags";
import { ColorPickerModal } from "./modals";
import { setIconSafe } from "./view-helpers";
import type { SecureSession, SecureProblem, SecureEdit } from "./secure-session";
import type { SecureHistoryEntry } from "./secure-history";
import { MarkdownInput } from "./markdown-input";
import type { CommandBindingMap } from "./settings";
import { isTypingKey, matchBinding } from "./view-keys";
import { notify } from "./notify";
import { isSecureNoteId, type SecureNoteHeader } from "./secure-note-format";
import { buildSecureTree, nextSecurePosition, secureSubtreeIds, secureTitleFromBody, type SecureTreeEntry, type SecureTreeNode } from "./secure-tree";
import { deletedFilesGoTo } from "./trash";
import { renderWithCovers } from "./embed-sources";
import { placeWebPictures, type WebPicture } from "./secure-web-pictures";
import { drawMath, SecureWebPictures, withoutWeb } from "./secure-web-pictures-ui";
import { SECURE_FILE_MAX_BYTES, secureFileTooBigMessage, type SecureFileRef } from "./secure-file-format";
import {
  SecureFileViewer, SecurePreviews, filesInTransfer, hideShownCopies, loadSecurePreviews, renderSecureFileStrip, securePreviewCap, transferHasFiles,
  type SecureStripOpts,
} from "./secure-files-ui";
import { transferIsRichText } from "./clipboard-kind";
import { pasteTextInto } from "./rich-paste";
import type { TreeIndex } from "./tree-index";
import { ROOT_ID, siftMatch, type StashpadId, type TreeNode } from "./types";

/** The palette commands a secure tab runs its own way (main.ts
 *  SECURE_METHOD_ROUTES → view.secureListCommand). */
export type SecureListRoute = "edit" | "editZoomed" | "delete" | "undo" | "redo" | "trash"
  | "moveUp" | "moveDown" | "moveTop" | "moveBottom" | "outdent" | "nest" | "move"
  | "color" | "task" | "complete" | "pin" | "find" | "search" | "searchHere";

/** 0.626.0: "Move under…" for a secure note: the folder's own notes (titles
 *  from the session, memory only) plus its top level. Sift matching (every
 *  word, any order). Nothing is remembered: no recent searches. */
/** 0.628.0: also the Search picker (go to a note), with `extra` (its tags)
 *  matched but not shown. */
interface SecureMoveTarget { id: string; title: string; where: string; extra?: string }
class SecureMovePicker extends SuggestModal<SecureMoveTarget> {
  private unsub: (() => void) | null = null;
  constructor(app: App, session: SecureSession, private targets: SecureMoveTarget[], private chosen: (id: string) => void,
    placeholder = "Move under… (type to find a note)") {
    super(app);
    this.setPlaceholder(placeholder);
    this.emptyStateText = "No note matches.";
    // 0.626.0 (blind review): the folder locking (idle, background, Lock in
    // another tab) closes it: its list is every title in the folder.
    this.unsub = session.onChange(() => { if (!session.isOpen || session.isLocking) this.close(); });
  }
  onClose(): void {
    super.onClose();
    this.unsub?.();
    this.unsub = null;
    this.targets = [];
  }
  getSuggestions(query: string): SecureMoveTarget[] {
    const q = query.trim();
    const out = q ? this.targets.filter((t) => siftMatch(q, `${t.title} ${t.where} ${t.extra ?? ""}`)) : this.targets;
    return out.slice(0, 200);
  }
  renderSuggestion(t: SecureMoveTarget, el: HTMLElement): void {
    el.createDiv({ text: t.title });
    if (t.where) el.createDiv({ cls: "stashpad-secure-move-where", text: t.where });
  }
  onChooseSuggestion(t: SecureMoveTarget): void { this.chosen(t.id); }
}

/** What the secure screen needs from its tab. */
export interface SecureViewHost {
  app: App;
  root: HTMLElement;
  tree: TreeIndex;
  getFocus(): StashpadId;
  setFocus(id: StashpadId): void;
  requestRender(): void;
  /** 0.731.0: the tab's compact mode (one line per row), and its switch. */
  isCompact(): boolean;
  toggleCompact(): void;
  /** Plugin calls. */
  sessionFor(folder: string): SecureSession | null;
  open(folder: string, prompt: boolean, onProgress: () => void): Promise<SecureSession | null>;
  lock(folder: string): Promise<void>;
  /** This run: locked by the person (Lock button / command / idle). */
  isLockedHere(folder: string): boolean;
  /** 0.639.0: the folder opens with the person's own password and has no
   *  recovery key (a converted folder); optional, false when absent. */
  noRecoveryKey?(folder: string): boolean;
  setLockedHere(folder: string, locked: boolean): void;
  /** 0.631.0: why no secure folder can be opened right now (the Locked
   *  screen shows it and keeps Unlock off), or null. */
  openBlockedReason?(): string | null;
  /** The Home note's path (MarkdownRenderer resolves links against it). */
  homePath(folder: string): string;
  /** A fresh note id (the plugin's, unique across the vault's notes). */
  mintId(): string;
  /** Put keyboard focus on the tab itself (the list). */
  focusRoot(): void;
  /** 0.717.0: the "focus composer after send" setting. */
  focusAfterSend(): boolean;
  /** The folder's tab was used (the idle lock counts from here). False when
   *  it had already been idle past the limit, so it locked instead. */
  markUsed(folder: string): boolean;
  /** 0.627.0: the saved custom colours (settings.customPalette). A colour is
   *  only a hex value, never a note's text, so the colour picker may add to
   *  and remove from it from a secure folder too. */
  palette(): string[];
  addPaletteColor(color: string): Promise<void>;
  removePaletteColor(color: string): Promise<string[]>;
}

const REASONS: Record<string, string> = {
  "conflict-copy": "a copy made by a sync conflict",
  "decrypt-failed": "damaged, or changed outside Stashpad",
  "truncated": "incomplete (the file was cut short)",
  "malformed": "damaged",
  "other-key": "sealed with a different key for this folder",
  "unsupported-version": "made by a newer version of Stashpad",
  "unsupported-feature": "made by a newer version of Stashpad",
  "oversized": "too large to open",
  "id-mismatch": "renamed outside Stashpad",
  "bad-header": "damaged",
  "bad-body": "damaged",
  "not-stashsec": "not a secure note",
  "io": "couldn't be read",
  "missing": "missing",
};
export function problemReason(p: SecureProblem): string {
  return REASONS[p.reason] ?? p.reason;
}

class SecureProblemsModal extends Modal {
  constructor(app: App, private folderName: string, private problems: SecureProblem[], private inTrash = false) { super(app); }
  onOpen(): void {
    this.titleEl.setText(this.inTrash
      ? `Deleted notes in “${this.folderName}” that couldn't be opened`
      : `Notes in “${this.folderName}” with a problem`);
    const p = this.contentEl.createEl("p", { cls: "setting-item-description" });
    p.setText(this.inTrash
      ? "These files are in the secure folder's deleted notes, but they couldn't be opened, so they can't be restored here. They are left exactly as they are; Empty deleted notes removes them too."
      : "These files are in the secure folder, but they couldn't be read. A note marked “shown from a copy” is in the list, but its text may be an older version.");
    const list = this.contentEl.createEl("ul", { cls: "stashpad-secure-problems-list" });
    for (const x of this.problems) {
      const li = list.createEl("li");
      li.createEl("code", { text: x.path.split("/").pop() ?? x.path });
      li.appendText(` — ${problemReason(x)}${x.shown ? " (shown from a copy)" : ""}`);
    }
  }
  onClose(): void { this.contentEl.empty(); }
}

/** 0.623.0: "Delete this note and the notes inside it?" (a count, no title). */
class SecureConfirmDeleteModal extends Modal {
  private answered = false;
  constructor(app: App, private total: number, private done: (yes: boolean) => void) { super(app); }
  onOpen(): void {
    this.titleEl.setText("Delete notes?");
    this.contentEl.createEl("p", {
      text: `This deletes ${this.total} notes: the note and everything inside it. They go to the secure folder's trash, still encrypted. Undo brings them back until the folder locks.`,
    });
    const actions = this.contentEl.createDiv({ cls: "modal-button-container" });
    const yes = actions.createEl("button", { text: `Delete ${this.total} notes`, cls: "mod-warning" });
    const no = actions.createEl("button", { text: "Cancel" });
    yes.addEventListener("click", () => { this.answer(true); });
    no.addEventListener("click", () => { this.answer(false); });
    window.setTimeout(() => no.focus(), 0);
  }
  private answer(yes: boolean): void {
    if (this.answered) return;
    this.answered = true;
    this.done(yes);
    this.close();
  }
  onClose(): void { this.contentEl.empty(); this.answer(false); }
}
function confirmSecureDelete(app: App, total: number): Promise<boolean> {
  return new Promise((resolve) => new SecureConfirmDeleteModal(app, total, resolve).open());
}

/** 0.625.0: a yes / no question for the Deleted notes screen (counts and
 *  kinds only, never a title: the dialog is on screen, but nothing in it may
 *  name a note). Cancel has the focus. */
class SecureAskModal extends Modal {
  private answered = false;
  constructor(app: App, private q: { title: string; text: string; yes: string; danger: boolean }, private done: (yes: boolean) => void) { super(app); }
  onOpen(): void {
    this.titleEl.setText(this.q.title);
    for (const para of this.q.text.split("\n")) this.contentEl.createEl("p", { text: para });
    const actions = this.contentEl.createDiv({ cls: "modal-button-container" });
    const yes = actions.createEl("button", { text: this.q.yes, cls: this.q.danger ? "mod-warning" : "mod-cta" });
    const no = actions.createEl("button", { text: "Cancel" });
    yes.addEventListener("click", () => { this.answer(true); });
    no.addEventListener("click", () => { this.answer(false); });
    window.setTimeout(() => no.focus(), 0);
  }
  private answer(yes: boolean): void {
    if (this.answered) return;
    this.answered = true;
    this.done(yes);
    this.close();
  }
  onClose(): void { this.contentEl.empty(); this.answer(false); }
}
function askSecure(app: App, q: { title: string; text: string; yes: string; danger: boolean }): Promise<boolean> {
  return new Promise((resolve) => new SecureAskModal(app, q, resolve).open());
}

/** "1 note" / "3 notes". */
const notesN = (n: number): string => (n === 1 ? "1 note" : `${n} notes`);

/** 0.625.0: a deleted note's last change (its `modified`, else `created`).
 *  The sealed header has no "deleted at": a delete moves the file byte for
 *  byte, so nothing records when (decision D3, docs/security-findings.md). */
function lastChanged(h: SecureNoteHeader | undefined): string {
  return String(h?.modified || h?.created || "");
}
function trashTitle(h: SecureNoteHeader | undefined): string {
  return h?.title?.trim() || "Untitled";
}
/** "Last changed 30 Nov 2026 21:40 · 3 deleted notes inside ›" */
function trashMeta(h: SecureNoteHeader | undefined, inside: number): string {
  const at = lastChanged(h);
  // Obsidian types `moment` as the namespace (not callable), as trash-view.ts notes.
  const momentFn = moment as unknown as (x: string) => { isValid(): boolean; format(f: string): string };
  const m = at ? momentFn(at) : null;
  const parts = [m && m.isValid() ? `Last changed ${m.format("lll")}` : "Last change not known"];
  if (inside > 0) parts.push(`${inside === 1 ? "1 deleted note" : `${inside} deleted notes`} inside ›`);
  return parts.join(" · ");
}

/** 0.625.0: where "Delete forever" sends a file, in words (Obsidian's
 *  "Deleted files" setting). */
function purgeDestination(app: App, n: number): string {
  const where = deletedFilesGoTo(app);
  const they = n === 1 ? "It goes" : "They go";
  const it = n === 1 ? "it" : "them";
  const dest = where === "local" ? `${they} to this vault's .trash folder, still encrypted.`
    : where === "none" ? `Obsidian is set to delete files permanently, so ${n === 1 ? "it's" : "they're"} gone for good.`
      : `${they} to your computer's trash, still encrypted.`;
  return `${dest} Stashpad can't bring ${it} back, and Undo doesn't either.`;
}

export class SecureListView {
  private bound: SecureSession | null = null;
  private unsub: (() => void) | null = null;
  private opening: Promise<SecureSession | null> | null = null;
  /** This run, the quiet open didn't work (no key in the keychain). Applies
   *  to `folder` only (reset when the tab moves). */
  private needsUnlock = false;
  private observer: IntersectionObserver | null = null;
  /** Owns this render's MarkdownRenderer children; unloaded on the next
   *  render, on lock and on detach, so no rendered body outlives its screen
   *  (blind review: hung off the tab, they piled up until it closed). */
  private renderComp: Component | null = null;
  /** 0.628.0: the list's rows: their element, what they were built for, and
   *  the component their rendered texts hang off (a child of renderComp). */
  private listEl: HTMLElement | null = null;
  private listFor: { folder: string; session: SecureSession; focusId: StashpadId } | null = null;
  private listComp: Component | null = null;
  private folder = "";

  constructor(private host: SecureViewHost) {}

  private freshRenderComponent(): Component {
    this.renderComp?.unload();
    const c = new Component();
    c.load();
    this.renderComp = c;
    return c;
  }

  /** Draw the folder's screen. */
  render(folder: string): void {
    // 0.623.7: held while an IME composition runs in the composer box (an
    // accented letter, Japanese / Chinese / Korean input): emptying the screen
    // takes the box out of the page, which ends the composition. An edit's
    // autosave redraws every few seconds while typing, so a pause while
    // picking a word would lose it. The redraw runs when the composition ends
    // (or a click on the screen moves on from it, or after MAX_HOLD_MS);
    // never held across a lock or a change of folder. A draw that isn't held
    // ends the composition anyway, so it stops following it.
    if (this.holdForComposition(folder)) { this.startHold(); return; }
    this.renderHeld = false;
    this.composingIn = null;
    if (folder !== this.folder) { this.detach(); this.folder = folder; }
    const h = this.host;
    const root = h.root;
    this.observer?.disconnect();
    this.observer = null;
    this.renderComp?.unload();
    this.renderComp = null;
    this.listComp = null;
    this.listEl = null;
    this.listFor = null;
    this.captureComposer();
    this.captureFind();
    // 0.622.1: the list was on screen until now (a lock just replaced it):
    // remember when, so every Locked draw in the next moment (a lock redraws
    // more than once) keeps Unlock off.
    // performance.now: a steady clock (a clock moved back must not stretch it).
    if (this.listShown && h.isLockedHere(folder)) this.lockedOverListAt = performance.now();
    this.listShown = false;
    root.empty();
    const name = folder.split("/").pop() || folder;
    const session = h.sessionFor(folder);
    // No composer on the Locked / Unlocking screens: a caret kept for one
    // must not grab focus on a much later redraw.
    if (!session?.isOpen || h.isLockedHere(folder)) { this.dropKept(); this.dropParked(); this.closeTrash(); this.dropFind(); this.dropPreviews(); }
    if (h.isLockedHere(folder) || (!session && this.needsUnlock)) {
      this.unbind();
      this.renderLocked(root, folder, name);
      return;
    }
    if (!session || !session.isOpen) {
      this.unbind();
      if (!session && !this.opening) this.startOpen(folder, false);
      this.renderUnlocking(root, name, session);
      return;
    }
    this.bind(session, folder);
    this.listShown = true;
    // 0.625.0: the Deleted notes screen, while this tab asked for it.
    if (this.trashMode) this.renderTrash(root, folder, name, session);
    else this.renderList(root, folder, name, session);
  }

  /** The tab left the folder, or closed: let go of the session, the tree,
   *  the rendered bodies and any open in flight. */
  detach(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.renderComp?.unload();
    this.renderComp = null;
    this.listComp = null;
    this.listEl = null;
    this.listFor = null;
    this.composerInput?.detach();
    this.composerInput = null;
    this.composerBox = null;
    this.composerTa = null;
    this.composerSession = null;
    this.composerKey = "";
    this.dropKept();
    this.dropParked();
    this.focusEditBox = false;
    this.focusEditId = null;
    this.composingIn = null;
    this.renderHeld = false;
    this.unwatchPresses?.();
    this.cursorId = null;
    this.listShown = false;
    this.closeTrash();
    this.dropFind();
    this.dropPreviews();
    this.unbind();
    this.opening = null;                               // its result is ignored (see startOpen)
    this.needsUnlock = false;
    this.folder = "";
  }

  // ------------------------------------------------- 0.631.0: attached files
  /** Decrypted picture previews for the session this tab shows (memory only;
   *  dropped on lock, when the tab moves, and when it closes). */
  private previews: SecurePreviews | null = null;
  private previewsFor: SecureSession | null = null;
  private previewsOf(session: SecureSession): SecurePreviews {
    if (this.previews && this.previewsFor === session) return this.previews;
    this.dropPreviews();
    this.previews = new SecurePreviews(securePreviewCap(Platform.isMobile));
    this.previewsFor = session;
    return this.previews;
  }
  private dropPreviews(): void {
    this.previews?.clear();
    this.previews = null;
    this.webPictures = null;
    this.previewsFor = null;
  }
  /** 0.714.0: the web pictures in the notes' texts, for the same session. */
  private webPictures: SecureWebPictures | null = null;
  private webPicturesOf(session: SecureSession): SecureWebPictures {
    const previews = this.previewsOf(session); // another session's go with it
    return this.webPictures ??= new SecureWebPictures({ app: this.host.app, session, previews, passRedraws: () => this.passRedraws() });
  }
  /** Files being sealed right now, from this tab (a line in the box says so). */
  private addingFiles = 0;

  private stripOpts(session: SecureSession): SecureStripOpts {
    return {
      session,
      previews: this.previewsOf(session),
      onOpen: (ref) => {
        if (!session.isOpen || session.isLocking) return;
        new SecureFileViewer(this.host.app, session, ref).open();
      },
    };
  }

  /** Seal `list` into the folder (each its own `.stashatt`), then: onto note
   *  `note` (one header change; `keepEdit` when it's the note in the edit
   *  box), or into the new-note box's files. Files over 100 MB are refused.
   *  Notices give counts, never names. Resolves to how many were added. */
  private async addFiles(session: SecureSession, list: readonly File[], onto: { note?: string; keepEdit?: boolean }): Promise<number> {
    if (!list.length || !session.isOpen || session.isLocking) return 0;
    const refs: SecureFileRef[] = [];
    let tooBig = 0, failed = 0;
    this.addingFiles++;
    this.repaintComposerFiles();
    try {
      for (const f of list) {
        if (f.size > SECURE_FILE_MAX_BYTES) { tooBig++; continue; }
        if (!session.isOpen || session.isLocking) break;
        try {
          const data = new Uint8Array(await f.arrayBuffer());
          refs.push(await session.addFile({ name: f.name, type: f.type, data }));
        } catch {
          if (session.isLocking) break;
          failed++;
        }
      }
      if (session.isLocking) {
        // Locked meanwhile: what was sealed is on no note; the lock (or this)
        // deletes it.
        await session.discardFiles(refs.map((r) => r.id));
        return 0;
      }
      if (refs.length) {
        if (onto.note) {
          try { await session.attachFiles(onto.note, refs, { keepEdit: onto.keepEdit }); }
          catch (e) {
            notify(`Couldn't add ${refs.length === 1 ? "the file" : "the files"}: ${(e as Error).message}`);
            return 0;
          }
        } else {
          session.setPendingFiles([...session.pendingFiles, ...refs]);
        }
      }
    } finally {
      this.addingFiles--;
      this.repaintComposerFiles();
    }
    if (tooBig) notify(tooBig === 1 && list.length === 1 ? secureFileTooBigMessage()
      : `${tooBig === 1 ? "1 file is" : `${tooBig} files are`} too big for a secure folder (the limit is ${SECURE_FILE_MAX_BYTES / 1024 / 1024} MB). Keep ${tooBig === 1 ? "it" : "them"} in a normal folder.`);
    if (failed) notify(`${failed === 1 ? "1 file" : `${failed} files`} couldn't be added.`);
    return refs.length;
  }

  /** Take a pending file out of the new-note box (it is on no note: its
   *  sealed file is deleted). */
  private async dropPending(session: SecureSession, ref: SecureFileRef): Promise<void> {
    // 0.631.0 (blind review): only while it's still waiting. Another tab on
    // the folder may have sent it with a note a moment ago (its chip here
    // was drawn before that).
    if (!session.pendingFiles.some((f) => f.id === ref.id)) { this.repaintComposerFiles(); return; }
    session.setPendingFiles(session.pendingFiles.filter((f) => f.id !== ref.id));
    this.repaintComposerFiles();
    await session.discardFiles([ref.id]);
  }

  /** Take a file off a note (into the folder's trash; Undo puts it back). */
  private async removeFileFrom(session: SecureSession, id: StashpadId, ref: SecureFileRef, keepEdit: boolean): Promise<void> {
    if (!session.isOpen || session.isLocking) return;
    this.passRedraws();
    try { await session.removeFile(id, ref.id, { keepEdit }); }
    catch (e) { notify(`Couldn't remove the file: ${(e as Error).message}`); }
  }

  /** Ask for files from this device (the system's file picker): read straight
   *  into memory, never copied into the vault. Resolves to what was picked
   *  (nothing when cancelled). */
  private pickFiles(at: HTMLElement): Promise<File[]> {
    return new Promise((resolve) => {
      const input = at.ownerDocument.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.addClass("stashpad-secure-file-input");
      at.ownerDocument.body.appendChild(input);
      let done = false;
      const finish = (files: File[]): void => {
        if (done) return;
        done = true;
        input.remove();
        resolve(files);
      };
      input.addEventListener("change", () => finish(Array.from(input.files ?? [])));
      input.addEventListener("cancel", () => finish([]));
      input.click();
    });
  }

  /** Paste and drop of files on a box: sealed onto `onto()` (null: ignored).
   *  A folder is refused (its files have to be added one by one). 0.697.1 (blind
   *  review): pasted text keeps its formatting, as in the other boxes; it only
   *  goes into the box, and no picture linked from the web comes along (showing
   *  it would download it). Plain text and drags of text are left alone. */
  private takeFilesIn(ta: HTMLTextAreaElement, onto: () => { session: SecureSession; note?: string; keepEdit?: boolean; after?: () => void } | null): void {
    const take = (dt: DataTransfer | null, e: Event): void => {
      // Rich text that also carries a picture of itself (Office, a web page)
      // stays text: the box's own paste / drop takes it.
      if (!transferHasFiles(dt) || transferIsRichText(dt)) return;
      e.preventDefault();
      e.stopPropagation();
      const { files, folders } = filesInTransfer(dt);
      if (folders) notify("Folders can't be added to a secure folder. Add the files inside them instead.");
      const o = onto();
      if (!o || !files.length) return;
      void this.addFiles(o.session, files, o).then((n) => { if (n) o.after?.(); });
    };
    ta.addEventListener("paste", (e) => {
      if (e.clipboardData && pasteTextInto(ta, e.clipboardData, this.host.app, true)) {
        e.preventDefault();
        e.stopPropagation();
      } else take(e.clipboardData, e);
    });
    ta.addEventListener("drop", (e) => take(e.dataTransfer, e));
    ta.addEventListener("dragover", (e) => {
      if (!transferHasFiles(e.dataTransfer)) return;
      e.preventDefault();
      try { e.dataTransfer!.dropEffect = "copy"; } catch { /* read-only on some drags */ }
    });
  }

  /** The files strip of the composer box on screen (the new-note box's
   *  pending files, or the edited note's files with ×), redrawn in place. */
  private repaintComposerFiles(): void {
    const box = this.composerBox, session = this.composerSession;
    if (box && session) this.paintComposerFiles(box, session);
  }
  private paintComposerFiles(box: HTMLElement, session: SecureSession): void {
    const host = box.querySelector<HTMLElement>(":scope > .stashpad-secure-box-files");
    if (!host) return;
    host.empty();
    const target = box.dataset.fileTarget ?? "";
    let files: readonly SecureFileRef[] = [];
    let onRemove: ((ref: SecureFileRef) => void) | undefined;
    if (target === "new") {
      files = session.pendingFiles;
      onRemove = (ref) => { void this.dropPending(session, ref); };
    } else if (target.startsWith("edit:")) {
      const id = target.slice(5);
      files = session.header(id)?.files ?? [];
      onRemove = (ref) => { void this.removeFileFrom(session, id, ref, true); };
    }
    if (files.length) {
      const opts = { ...this.stripOpts(session), onRemove };
      const st = renderSecureFileStrip(host, files, opts);
      loadSecurePreviews(st, files, opts);
    }
    if (this.addingFiles > 0) host.createDiv({ cls: "stashpad-secure-files-busy", text: "Encrypting files…" });
    host.toggleClass("is-empty", !files.length && this.addingFiles === 0);
    // Send waits for files being sealed (they'd miss the note otherwise).
    const send = box.querySelector<HTMLButtonElement>(".stashpad-secure-send");
    if (send) send.toggleClass("is-waiting", this.addingFiles > 0);
  }

  /** The paperclip ("Add files…") of a box. */
  private attachButton(parent: HTMLElement, run: (files: File[]) => void): HTMLButtonElement {
    const clip = parent.createEl("button", { cls: "clickable-icon stashpad-secure-attach" });
    setIcon(clip, "paperclip");
    clip.setAttr("aria-label", "Add files…");
    clip.addEventListener("click", (e) => {
      e.preventDefault();
      void this.pickFiles(clip).then((files) => { if (files.length) run(files); });
    });
    return clip;
  }

  private startOpen(folder: string, prompt: boolean): void {
    const h = this.host;
    const p = h.open(folder, prompt, () => { if (this.folder === folder) h.requestRender(); });
    this.opening = p;
    // Only the open this tab is still waiting for, for the folder it still
    // shows, may change what it shows (blind review: an open of X landed on
    // the tab after it moved to Y).
    const mine = (): boolean => this.opening === p && this.folder === folder;
    void p.then((s) => {
      if (!mine()) return;
      this.opening = null;
      this.needsUnlock = !s;
      if (s) h.setLockedHere(folder, false);
      h.requestRender();
    }, () => {
      if (!mine()) return;
      this.opening = null;
      this.needsUnlock = true;
      h.requestRender();
    });
  }

  private bind(session: SecureSession, folder: string): void {
    // 0.623.13: bound already AND the tree still reads this session. A rebuild
    // for another folder drops the tree's secure source (an undo closure
    // from another tab rebuilds the folder it captured; review round 5): the
    // tree is pointed back here, or the list would draw that folder's notes.
    if (this.bound === session && this.host.tree.isSecure) return;
    this.unbind();
    this.bound = session;
    const tree = this.host.tree;
    tree.setSecureSource(() => session.headerList(), folder);
    tree.rebuild(folder);
    this.unsub = session.onChange(() => {
      // Only while this tab still shows this session: a late change must never
      // point the tree back at the folder the tab has left (blind review).
      if (this.bound !== session) return;
      // 0.623.15: a tree that something rebuilt for another folder (with no
      // redraw since) isn't rebuilt here; the draw's bind() points it back.
      if (tree.isSecure) tree.rebuild(folder);
      // 0.628.0: Find's text matches are for the notes as they were: read
      // again (a note edited, moved or arriving by sync may match or not now).
      if (this.findText !== null) {
        this.findGen++;                                  // a read under way is dropped
        if (this.findHits) this.findHits.fresh = false;  // and run again (unchanged notes reused)
      }
      this.host.requestRender();
    });
    // 0.623.2: another box (another tab, a pop-out) typed into the same edit:
    // this tab's edit box shows that text at once, so it can never later save
    // its own older copy over it (blind review). The caret goes to the end.
    const unsubEdit = session.onEditText((source) => {
      if (this.bound !== session) return;
      const e = session.editing;
      const live = this.composerTa;
      const ta = live ?? this.kept?.ta ?? null;
      if (!e || !ta || ta === source) return;
      const key = live ? this.composerKey : this.kept?.key;
      if (key !== `edit:${e.id}` || ta.value === e.text) return;
      ta.value = e.text;
      if (this.kept && this.kept.ta === ta) this.kept.value = e.text;
    });
    const unsubChange = this.unsub;
    this.unsub = () => { unsubChange(); unsubEdit(); };
    // A focus that isn't in this tree (another folder's, a deleted note) draws
    // as the folder's top level (renderList falls back to ROOT).
  }

  private unbind(): void {
    this.unsub?.();
    this.unsub = null;
    if (this.bound || this.host.tree.isSecure) {
      this.bound = null;
      this.host.tree.setSecureSource(null);
      this.host.tree.rebuild();
    }
  }

  private panel(root: HTMLElement, title: string): HTMLElement {
    const box = root.createDiv({ cls: "stashpad-zerostate stashpad-secure-panel" });
    const t = box.createDiv({ cls: "stashpad-zerostate-title" });
    const icon = t.createSpan({ cls: "stashpad-secure-panel-icon" });
    setIcon(icon, "lock");
    t.createSpan({ text: title });
    return box;
  }

  private renderUnlocking(root: HTMLElement, name: string, session: SecureSession | null): void {
    const box = this.panel(root, `Opening “${name}”…`);
    const pr = session?.progress;
    const text = pr && pr.total > 0 ? `Unlocking: ${pr.done} of ${pr.total} notes` : "Unlocking…";
    box.createDiv({ cls: "stashpad-zerostate-body stashpad-secure-progress", text });
  }

  /** When a lock last replaced the list on this tab (0 = not lately). */
  private lockedOverListAt = -Infinity;
  private static readonly UNLOCK_HOLD_MS = 800;
  /** How long after a lock Unlock wants a press that started on it. */
  private static readonly UNLOCK_PRESS_MS = 3000;

  /** For a moment after a lock replaced the list, the Unlock button stays
   *  off, so the click or tap that locked an idle folder (or a double-click's
   *  second click) can't reopen it through the keychain (0.622.1, blind
   *  review). Time-based: a lock redraws this screen more than once. */
  private renderLocked(root: HTMLElement, folder: string, name: string): void {
    const box = this.panel(root, `“${name}” is locked`);
    // 0.631.0: no secure folder can be opened this run (the startup-snapshot
    // guard was given up): say why, and no Unlock.
    const blocked = this.host.openBlockedReason?.() ?? null;
    box.createDiv({
      cls: "stashpad-zerostate-body",
      text: blocked ?? (this.needsUnlock && !this.host.isLockedHere(folder)
        ? (this.host.noRecoveryKey?.(folder)
          ? "This device's keychain doesn't have its key. Unlock it with the folder's password."
          : "This device's keychain doesn't have its key. Unlock it with the folder's password or recovery key.")
        : "Its notes are encrypted. Unlock it to see them."),
    });
    if (blocked) return;
    const actions = box.createDiv({ cls: "stashpad-zerostate-actions" });
    const btn = actions.createEl("button", { text: "Unlock", cls: "mod-cta" });
    const hold = Math.min(SecureListView.UNLOCK_HOLD_MS, SecureListView.UNLOCK_HOLD_MS - (performance.now() - this.lockedOverListAt));
    if (hold > 0) {
      btn.disabled = true;
      btn.ownerDocument.defaultView?.setTimeout(() => { if (btn.isConnected) btn.disabled = false; }, hold);
    }
    // In the first moments after a lock, a pointer press must START on the
    // button (third blind review: on a phone, a long tap that began on the
    // list before it locked was aimed at whatever was under the finger when
    // it lifted). Later, any click works: a screen reader may activate the
    // button with no press at all (fourth review). A click from the keyboard
    // (Enter / Space: detail 0) never needs one.
    let pressed = false;
    btn.addEventListener("pointerdown", () => { pressed = true; });
    btn.addEventListener("click", (e) => {
      const fresh = performance.now() - this.lockedOverListAt < SecureListView.UNLOCK_PRESS_MS;
      if (fresh && e.detail !== 0 && !pressed) return;
      pressed = false;
      btn.disabled = true;
      this.needsUnlock = false;
      this.startOpen(folder, true);
      this.host.setLockedHere(folder, false);           // other tabs on the folder redraw too
      this.host.requestRender();
    });
  }

  private renderList(root: HTMLElement, folder: string, name: string, session: SecureSession): void {
    const h = this.host;
    this.freshRenderComponent();
    const wrap = root.createDiv({ cls: "stashpad-secure-view" });
    // 0.622.1: which folder this screen shows, for the plugin's window-wide
    // idle check (it drops an input only when meant for the folder it locked).
    wrap.dataset.secureFolder = folder.replace(/^\/+|\/+$/g, "");
    // 0.620.7 (Q12-A): use of THIS tab keeps the folder open: a click or tap,
    // the wheel, a scroll, typing. (Keys reach markUsed through the view's
    // secure key handler.) The listeners go with the screen on each redraw.
    // 0.622.1: a click or tap after the folder had been idle past the limit
    // locks it (markUsed says so) and does nothing else: the click is blocked
    // on THIS screen only (a pan or right-click that makes no click leaves
    // nothing armed), and the Locked screen that replaces it keeps its Unlock
    // button off for a moment (renderLocked), so neither this click nor a
    // double-click's second one can reopen the folder.
    let stale = false;
    wrap.addEventListener("pointerdown", (e) => {
      stale = !h.markUsed(folder);
      if (stale) e.preventDefault();
    }, { capture: true });
    const used = (): void => { h.markUsed(folder); };
    wrap.addEventListener("wheel", used, { passive: true });
    wrap.addEventListener("input", used);
    wrap.addEventListener("scroll", used, { capture: true, passive: true });
    // Links in a note's rendered text: [[internal]] ones open like Obsidian's
    // own (rendered Markdown here has no reading view to handle them).
    // 0.622.1: only a link to a note that EXISTS. openLinkText creates a
    // missing note, and its file name would be the link text: secure text in
    // a plain file name, maybe even inside this folder (blind review). The
    // same for an embed of a missing note (`![[x]]`): Obsidian's "Click to
    // create" box has its own click listener, so this runs in the CAPTURE
    // phase, before anything inside the note. Tags open nothing: a search for
    // one is kept in the workspace layout.
    wrap.addEventListener("click", (e) => {
      // 0.623.7: a click on something that DOES something (a row, a
      // breadcrumb, a button) while a composition is open: the redraws it
      // causes in the next moment aren't held (on a phone such a tap may
      // neither take focus from the box nor end the composition; review).
      // A tap on plain text or empty space changes nothing: the composition
      // is still followed, so the next autosave still waits (review round 3).
      const comp = this.composingIn;
      if (comp && e.target !== comp && (e.target as HTMLElement).closest?.("button, a, .stashpad-secure-row")) {
        this.passUntil = performance.now() + SecureListView.PASS_AFTER_CLICK_MS;
      }
      const block = (): void => { e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation(); };
      if (stale) { stale = false; block(); return; }
      const el = e.target as HTMLElement;
      const exists = (target: string): boolean =>
        !!h.app.metadataCache.getFirstLinkpathDest(getLinkpath(target), h.homePath(folder));
      const missing = (): void => { notify("That link points to a note that doesn't exist. Notes can't be made from a secure folder's links."); };
      if (el.closest("a.tag")) { block(); return; }
      // obsidian:// links (search, new note with content…) would carry secure
      // text into a saved search or a plain note, like a tag would.
      const ext = el.closest<HTMLAnchorElement>("a[href]");
      if (ext && /^obsidian:/i.test(ext.getAttribute("href") ?? "")) {
        block();
        notify("Obsidian links can't be opened from a secure folder.");
        return;
      }
      // 0.648.0 (blind review V2): a link to a part of the note itself
      // (`[[#Heading]]`, `[[#^block]]`, `![[#…]]`) has no file name, and
      // Obsidian resolves that against the Home note: opening it would show
      // the plain Home note with this note's heading as its subpath, kept in
      // the workspace's recent history. It stays within the note instead.
      const withinNote = (t: string): boolean => /^\s*[#^]/.test(t) || getLinkpath(t).trim() === "";
      const embed = el.closest<HTMLElement>(".internal-embed");
      if (embed) {
        const src = embed.getAttribute("src") ?? "";
        if (src && withinNote(src)) { block(); return; }
        if (!src || !exists(src)) { block(); missing(); }
        return;                                         // an existing embed keeps its own behaviour
      }
      const a = el.closest<HTMLAnchorElement>("a.internal-link");
      if (!a) return;
      block();
      const target = a.dataset.href ?? a.getAttribute("href") ?? "";
      if (!target) return;
      if (withinNote(target)) { this.scrollWithinNote(a, target); return; }
      if (!exists(target)) { missing(); return; }
      // Fix review (V2): `[[Plain note#words]]` passes "words" on as the
      // subpath, kept in the workspace's recent history: words written only
      // in this secure note unless the plain note really has that heading or
      // block. Kept only then; otherwise just the note opens.
      void h.app.workspace.openLinkText(this.plainLinkTarget(target, h.homePath(folder)), h.homePath(folder), true);
    }, { capture: true });
    // A middle-click fires auxclick, not click, and its default opens the
    // link in a new window, which hands an obsidian:// link to Obsidian's URI
    // handler (fourth review). Tags and internal links go nowhere that way,
    // but are held back too for the same reasons as above.
    wrap.addEventListener("auxclick", (e) => {
      const el = e.target as HTMLElement;
      const a = el.closest<HTMLAnchorElement>("a[href]");
      const held = !!el.closest(".internal-embed")
        || (!!a && (a.matches("a.tag, a.internal-link") || /^obsidian:/i.test(a.getAttribute("href") ?? "")));
      if (!held) return;                                // a web link opens as usual
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
    }, { capture: true });

    const bar = wrap.createDiv({ cls: "stashpad-secure-bar" });
    const title = bar.createDiv({ cls: "stashpad-secure-bar-title" });
    setIcon(title.createSpan({ cls: "stashpad-secure-bar-icon" }), "lock");
    title.createSpan({ text: name });
    // 0.623.0: Undo / Redo of this folder's own history (memory only, gone
    // on lock), shown only when there is something to undo or redo.
    const tools = bar.createDiv({ cls: "stashpad-secure-bar-tools" });
    const hist = session.history;
    const histBtn = (icon: string, label: string, run: () => void): void => {
      const b = tools.createEl("button", { cls: "clickable-icon stashpad-secure-history-btn" });
      setIcon(b, icon);
      b.setAttr("aria-label", label);
      b.addEventListener("click", run);
    };
    if (hist.canUndo) histBtn("undo-2", "Undo", () => { void this.undoRedo("undo"); });
    if (hist.canRedo) histBtn("redo-2", "Redo", () => { void this.undoRedo("redo"); });
    // 0.625.0: the folder's deleted notes (its `_trash`), only while there
    // are some. Counting files reads nothing.
    if (session.trashHasFiles()) histBtn("trash-2", "Deleted notes", () => { void this.showDeletedNotes(); });
    // 0.628.0: Find in this list (on a phone, the way to it).
    histBtn("search", "Find in this list", () => { this.toggleFind(); });
    // 0.731.0: only while it's on, as in a plain folder's breadcrumb row.
    if (h.isCompact()) histBtn("panel-top", "Exit compact mode", () => { h.toggleCompact(); });
    this.lockButton(tools, folder, name);

    const problems = session.problems();
    if (problems.length) {
      const line = wrap.createDiv({ cls: "stashpad-secure-problems" });
      const shown = problems.filter((p) => p.shown).length, closed = problems.length - shown;
      line.createSpan({ text: [
        closed ? `${closed === 1 ? "1 note" : `${closed} notes`} couldn't be opened.` : "",
        shown ? `${shown === 1 ? "1 note's file" : `${shown} notes' files`} can't be read: a copy is shown, which may be an older version.` : "",
      ].filter(Boolean).join(" ") });
      const det = line.createEl("button", { text: "Details", cls: "stashpad-secure-problems-details" });
      det.addEventListener("click", () => new SecureProblemsModal(h.app, name, problems).open());
    }

    const focus = h.tree.get(h.getFocus()) ?? h.tree.getRoot();
    if (focus.id !== ROOT_ID) {
      const crumbs = wrap.createDiv({ cls: "stashpad-secure-crumbs" });
      const home = crumbs.createEl("a", { text: name, href: "#" });
      home.addEventListener("click", (e) => { e.preventDefault(); h.setFocus(ROOT_ID); });
      for (const n of h.tree.pathTo(focus.id)) {
        crumbs.createSpan({ cls: "stashpad-secure-crumb-sep", text: " › " });
        if (n.id === focus.id) { crumbs.createSpan({ cls: "stashpad-secure-crumb-current", text: this.titleOf(session, n) }); continue; }
        const a = crumbs.createEl("a", { text: this.titleOf(session, n), href: "#" });
        a.addEventListener("click", (e) => { e.preventDefault(); h.setFocus(n.id); });
      }
      const heading = wrap.createDiv({ cls: "stashpad-secure-heading" });
      heading.toggleClass("is-editing", session.editing?.id === focus.id);
      // 0.627.0: the note's colour (a stripe), as on its row.
      this.paintColor(heading, session, focus.id, false);
      const fhd = session.header(focus.id);
      heading.toggleClass("is-completed", secureIsCompleted(fhd));
      const headingBody = heading.createDiv({ cls: "stashpad-secure-heading-body" });
      // 0.631.0: the note's attached files (A1: chips under its text).
      const hfiles = fhd?.files ?? [];
      if (hfiles.length) {
        const opts = this.stripOpts(session);
        const strip = renderSecureFileStrip(heading, hfiles, opts);
        hideShownCopies(strip, hfiles, null);
        loadSecurePreviews(strip, hfiles, opts);
      }
      this.fillBody(headingBody, folder, session, focus); // it looks for the strip
      // 0.623.0: Edit and Delete for the note zoomed into (on a phone, the
      // only way to them: there are no keys).
      const ha = heading.createDiv({ cls: "stashpad-secure-heading-actions" });
      // 0.627.0: a task's tick box, on the left of the buttons.
      if (secureShowsTick(fhd)) this.tickBox(ha, focus.id, secureIsCompleted(fhd));
      const editBtn = ha.createEl("button", { cls: "stashpad-secure-heading-edit", text: "Edit" });
      setIcon(editBtn.createSpan({ cls: "stashpad-secure-btn-icon" }), "pencil");
      editBtn.prepend(editBtn.lastChild as Node);
      editBtn.addEventListener("click", () => { void this.startEdit(focus.id); });
      const delBtn = ha.createEl("button", { cls: "stashpad-secure-heading-delete", text: "Delete" });
      setIcon(delBtn.createSpan({ cls: "stashpad-secure-btn-icon" }), "trash-2");
      delBtn.prepend(delBtn.lastChild as Node);
      delBtn.addEventListener("click", () => { void this.deleteNotes([focus.id]); });
      // 0.627.0: colour, task, pin and Move under… for the note zoomed into
      // (on a phone, the way to them: no keys, no right-click).
      const moreBtn = ha.createEl("button", { cls: "clickable-icon stashpad-secure-heading-more" });
      setIcon(moreBtn, "more-horizontal");
      moreBtn.setAttr("aria-label", "More actions for this note");
      moreBtn.addEventListener("click", (e) => { e.preventDefault(); this.noteMenu(focus.id, moreBtn, false); });
    }

    // 0.628.0: the Find bar, above the list it filters.
    if (this.findText !== null) this.renderFindBar(wrap, session, focus.id);
    const list = wrap.createDiv({ cls: "stashpad-secure-list" });
    this.renderComposer(wrap, session, focus);
    // 0.628.0: the rows come from fillList, which Find also calls on its own
    // (refreshList), so typing in the Find box never redraws the screen
    // (review: the box left the page on each redraw, ending an IME
    // composition, and on a phone maybe the keyboard).
    this.listEl = list;
    this.listFor = { folder, session, focusId: focus.id };
    this.fillList(list, folder, session, focus);
  }

  /** Build `list`'s rows for `focus`: the rows as shown (pinned at the ends;
   *  0.628.0: only Find's matches while it has text). Called by the full draw
   *  and by refreshList. The rows' rendered texts hang off their own
   *  component, unloaded when the rows are rebuilt. */
  private fillList(list: HTMLElement, folder: string, session: SecureSession, focus: TreeNode): void {
    const h = this.host;
    this.observer?.disconnect();
    this.observer = null;
    if (this.listComp) { this.renderComp?.removeChild(this.listComp); this.listComp = null; }
    if (this.renderComp) { const c = new Component(); this.renderComp.addChild(c); this.listComp = c; }
    const comp = this.listComp ?? undefined;
    list.empty();
    // 0.627.0: as shown (pinned notes at the ends), the same order the keys use.
    const kids = this.shownKids(focus.id);
    if (!kids.length) {
      // 0.648.0 (blind review V1): no row is shown (Find matched none), so a
      // cursor on a row Find hid goes too: Delete / Edit / Move must never act
      // on a note that isn't on screen.
      this.cursorId = null;
      list.createDiv({
        cls: "stashpad-secure-empty",
        text: this.findQuery() ? "No notes in this list match."
          : focus.id === ROOT_ID ? "No notes in this secure folder yet." : "No notes under this one yet.",
      });
      return;
    }
    this.observer = new IntersectionObserver((entries) => {
      for (const en of entries) {
        if (!en.isIntersecting) continue;
        const el = en.target as HTMLElement;
        this.observer?.unobserve(el);
        // 0.623.16: by the row's id, from the session (not the tab's tree,
        // which something may have rebuilt for another folder meanwhile).
        const id = el.dataset.id ?? "";
        const text = el.querySelector<HTMLElement>(".stashpad-note-text");
        if (id && text && session.header(id)) this.fillBody(text, folder, session, { id }, comp);
        // 0.631.0 (F): picture previews only once the row is on screen.
        const strip = el.querySelector<HTMLElement>(".stashpad-secure-files");
        if (id && strip) loadSecurePreviews(strip, session.header(id)?.files ?? [], this.stripOpts(session));
      }
    }, { root: null, rootMargin: "200px 0px" });
    // 0.731.0: a compact row is one line, so it keeps the title set below; the
    // rendered note and its file previews have no room there.
    const compact = h.isCompact();
    kids.forEach((node, i) => {
      const hd = session.header(node.id);
      const row = list.createDiv({ cls: "stashpad-note stashpad-secure-row" });
      row.dataset.id = node.id;
      row.toggleClass("is-editing", session.editing?.id === node.id);
      // 0.627.0: a task's tick box; done notes struck through; the colour (or
      // a faded stripe from the nearest coloured note above); a pin badge.
      const done = secureIsCompleted(hd);
      if (secureShowsTick(hd)) this.tickBox(row, node.id, done);
      row.toggleClass("is-completed", done);
      this.paintColor(row, session, node.id, true);
      const text = row.createDiv({ cls: "stashpad-note-text" });
      text.setText(this.titleOf(session, node));
      // 0.631.0 (A1): the note's attached files, as chips under its text.
      const rowFiles = hd?.files ?? [];
      const strip = rowFiles.length ? renderSecureFileStrip(row, rowFiles, this.stripOpts(session)) : null;
      hideShownCopies(strip, rowFiles, null);
      row.toggleClass("has-files", !!strip);
      if (node.children.length) {
        const more = row.createDiv({ cls: "stashpad-secure-children" });
        more.setText(node.children.length === 1 ? "1 note inside ›" : `${node.children.length} notes inside ›`);
      }
      const edge = securePinEdge(hd);
      row.toggleClass("is-list-pinned", !!edge);
      if (edge) {
        const pin = row.createSpan({ cls: `stashpad-note-listpin ${edge === "bottom" ? "is-pinned-bottom" : "is-pinned-top"}` });
        setIcon(pin, "pin");
        pin.setAttr("aria-label", `Pinned to the ${edge} of the list`);
      }
      row.addEventListener("click", (e) => {
        // Links inside the rendered body keep working; the tick box is its own;
        // 0.631.0: so are the file chips (they open the viewer).
        if ((e.target as HTMLElement).closest("a, .stashpad-note-task-checkbox, .stashpad-secure-files")) return;
        h.setFocus(node.id);
      });
      // 0.627.0: right-click: the note's actions (the cursor moves to it, so
      // it's clear which note they're for). A link keeps its own menu.
      row.addEventListener("contextmenu", (e) => {
        if ((e.target as HTMLElement).closest("a")) return;
        e.preventDefault();
        e.stopPropagation();
        this.cursorId = node.id;
        this.paintCursor(false);
        this.noteMenu(node.id, e, true);
      });
      // The first screenful decrypts at once; the rest as they scroll into
      // view. (The observer's first report waits for a paint, which Obsidian
      // holds back while its window is in the background.)
      if (compact) return;
      if (i < SecureListView.EAGER_ROWS) {
        this.fillBody(text, folder, session, node, comp);
        if (strip) loadSecurePreviews(strip, rowFiles, this.stripOpts(session));
      } else this.observer?.observe(row);
    });
    if (this.cursorId && !kids.some((n) => n.id === this.cursorId)) this.cursorId = null;
    this.paintCursor(false);
  }
  private static readonly EAGER_ROWS = 40;

  /** 0.627.0: `parent`'s children AS SHOWN: notes pinned to the top first
   *  (in the order they were pinned), the rest in the tree's order, notes
   *  pinned to the bottom last. The ONE order the draw, the cursor keys,
   *  reorder, nest and the delete's cursor fix-up all use. */
  private shownKids(parent: StashpadId): TreeNode[] {
    const kids = this.host.tree.getChildren(parent);
    const session = this.bound;
    if (!session) return kids;
    const byId = new Map(kids.map((n) => [n.id, n]));
    const shown = hoistSecurePinned(kids.map((n) => n.id),
      (id) => securePinEdge(session.header(id)),
      (id) => securePinAt(session.header(id)))
      .map((id) => byId.get(id)!);
    const q = this.findQuery();
    return q ? shown.filter((n) => this.findMatches(session, n.id, q)) : shown;
  }

  /** Fix review (V2): the link text to open for a link from a secure note to
   *  a PLAIN note: its subpath (`#Heading`, `#^block`) only when that note
   *  really has that heading or block (then it's the plain note's own text,
   *  not this secure note's); otherwise just the note. */
  private plainLinkTarget(target: string, sourcePath: string): string {
    const hash = target.indexOf("#");
    if (hash < 0) return target;
    const linkpath = getLinkpath(target);
    const dest = this.host.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath);
    const cache = dest ? this.host.app.metadataCache.getFileCache(dest) : null;
    // Fix review: Obsidian's own matching (case, spacing, nested headings),
    // so a heading or block it would open is kept.
    let real = false;
    try { real = !!cache && !!resolveSubpath(cache, target.slice(hash)); } catch { real = false; }
    return real ? target : linkpath;
  }

  /** 0.648.0 (blind review V2): a link to a heading of the note it's in
   *  (`[[#Heading]]`; nested `#A#B` names the last one): scroll to that
   *  heading in the note's rendered text, when it's there. A block link, or a
   *  heading that isn't shown, does nothing. Never opens anything. */
  private scrollWithinNote(from: HTMLElement, target: string): void {
    const sub = target.slice(target.indexOf("#") + 1).trim();
    if (!sub || sub.startsWith("^")) return;
    const want = (sub.split("#").pop() ?? "").trim().toLowerCase();
    const body = from.closest<HTMLElement>(".stashpad-note-text, .stashpad-secure-heading-body");
    if (!want || !body) return;
    for (const hEl of Array.from(body.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"))) {
      if ((hEl.dataset.heading ?? hEl.textContent ?? "").trim().toLowerCase() === want) { hEl.scrollIntoView({ block: "nearest" }); return; }
    }
  }

  /** 0.627.0: a note's colour on `el` (its row, or the heading of the note
   *  zoomed into): its own, else (rows only) a faded stripe from the nearest
   *  coloured note above it, as the plain list does. Only hex colours are
   *  drawn (secureNoteColor). */
  private paintColor(el: HTMLElement, session: SecureSession, id: StashpadId, inherit: boolean): void {
    const own = secureNoteColor(session.header(id));
    if (own) {
      el.addClass("has-color");
      el.style.setProperty("--stashpad-note-color", own);
      return;
    }
    if (!inherit) return;
    const tree = this.host.tree;
    const seen = new Set<StashpadId>([id]);
    let p = tree.get(id)?.parent ?? null;
    for (let depth = 1; p && p !== ROOT_ID && !seen.has(p) && depth <= 64; depth++) {
      seen.add(p);
      const c = secureNoteColor(session.header(p));
      if (c) {
        el.addClass("has-inherited-color");
        el.style.setProperty("--stashpad-inherited-color", c);
        el.style.setProperty("--stashpad-inherited-depth", String(depth));
        return;
      }
      p = tree.get(p)?.parent ?? null;
    }
  }

  /** 0.627.0: a task's tick box (a row's, or the zoomed note's). A click
   *  ticks / unticks that note; it never opens the row. */
  private tickBox(parent: HTMLElement, id: StashpadId, done: boolean): void {
    const cb = parent.createSpan({ cls: "stashpad-note-task-checkbox stashpad-secure-tick" });
    setIconSafe(cb, done ? "square-check-big" : "square", done ? "☑" : "☐");
    const label = done ? "Mark not done" : "Mark done";
    cb.setAttr("role", "checkbox");
    cb.setAttr("aria-checked", done ? "true" : "false");
    cb.setAttr("aria-label", label);
    cb.title = label;
    cb.addEventListener("dblclick", (e) => { e.preventDefault(); e.stopPropagation(); });
    cb.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.passRedraws();
      void this.toggleComplete(id, !done);
    });
  }

  /** 0.627.0: a tick box or a menu item was used: the redraws its change
   *  causes in the next moment aren't held for a composition in the
   *  composer, so the screen shows the result (blind review: a phone's
   *  predictive text keeps a composition open; the box looked unticked). */
  private passRedraws(): void {
    this.passUntil = performance.now() + SecureListView.PASS_AFTER_CLICK_MS;
  }

  /** 0.627.0: a note's actions in a menu: right-click on a row (with Edit and
   *  Delete), or the "⋯" button of the note zoomed into (which has its own
   *  Edit and Delete buttons). Item names are kinds of action, never a title. */
  private noteMenu(id: StashpadId, at: MouseEvent | HTMLElement, withEditDelete: boolean): void {
    const session = this.bound;
    if (!session || !this.listShown || this.trashMode || !session.isOpen || session.isLocking) return;
    const hd = session.header(id);
    if (!hd) return;
    const menu = new Menu();
    // Each item: its redraw passes a held composition (passRedraws), and a
    // toggle asks for the state the menu showed (`want`), never a re-toggle.
    const item = (title: string, icon: string, run: () => void, warn = false): void => {
      menu.addItem((i) => { i.setTitle(title).setIcon(icon).onClick(() => { this.passRedraws(); run(); }); if (warn) i.setWarning(true); });
    };
    if (withEditDelete) item("Edit", "pencil", () => { void this.startEdit(id); });
    item("Set color…", "palette", () => { this.cmdSetColor(id); });
    const tagged = secureIsTaskTagged(hd);
    item(tagged ? "Unmark as task" : "Mark as task", "square-check-big", () => { void this.toggleTask(id, !tagged); });
    if (secureShowsTick(hd)) {
      const done = secureIsCompleted(hd);
      item(done ? "Mark not done" : "Mark done", done ? "square" : "check", () => { void this.toggleComplete(id, !done); });
    }
    const edge = securePinEdge(hd);
    item(edge === "top" ? "Unpin from top of list" : "Pin to top of list", "pin", () => { void this.toggleListPin("top", id, edge !== "top"); });
    item(edge === "bottom" ? "Unpin from bottom of list" : "Pin to bottom of list", "pin", () => { void this.toggleListPin("bottom", id, edge !== "bottom"); });
    menu.addSeparator();
    // 0.631.0: files from this device, sealed straight onto the note (B).
    item("Add files…", "paperclip", () => {
      void this.pickFiles(this.host.root).then((files) => {
        if (files.length && this.bound === session) void this.addFiles(session, files, { note: id, keepEdit: true });
      });
    });
    item("Move under…", "folder-input", () => { this.openMovePicker(id); });
    if (withEditDelete) {
      menu.addSeparator();
      item("Delete", "trash-2", () => { void this.deleteNotes([id]); }, true);
    }
    if ("clientX" in at) { menu.showAtMouseEvent(at); return; }
    const r = at.getBoundingClientRect();
    menu.showAtPosition({ x: r.left, y: r.bottom }, at.ownerDocument);
  }

  /** The bar's Lock button (the list and the Deleted notes screen). */
  private lockButton(tools: HTMLElement, folder: string, name: string): void {
    const h = this.host;
    const lockBtn = tools.createEl("button", { cls: "stashpad-secure-lock", text: "Lock" });
    lockBtn.setAttr("aria-label", `Lock “${name}”`);
    lockBtn.addEventListener("click", () => {
      lockBtn.disabled = true;
      h.setLockedHere(folder, true);
      void h.lock(folder).then(() => h.requestRender());
    });
  }

  // ------------------------------------------------ 0.625.0: Deleted notes
  // The folder's `_trash`: deleted notes, still sealed (step 4c moves them
  // there). Drawn in this tab in place of the list, from the session's trash
  // index (headers only, memory only, gone on lock). Titles appear on this
  // screen only: dialogs and notices carry counts. NOT the plain Trash tab
  // (trash-view.ts), which restores plain notes and never sees these.

  /** This tab shows the Deleted notes screen. */
  private trashMode = false;
  /** The deleted note the screen is looking inside (null: its top level). */
  private trashZoom: string | null = null;
  /** The keyboard cursor on the screen (a row's id). */
  private trashCursor: string | null = null;
  /** A restore / delete forever is running from this tab. */
  private trashBusy = false;
  /** When the trash's loading progress last redrew (performance.now). */
  private trashProgressAt = 0;

  private closeTrash(): void {
    this.trashMode = false;
    this.trashZoom = null;
    this.trashCursor = null;
  }

  /** Open the Deleted notes screen (bar button, command). An edit in
   *  progress is finished first (saved, its undo kept): its box leaves the
   *  screen. A stuck one has to be settled first. */
  async showDeletedNotes(): Promise<void> {
    const session = this.bound;
    if (!session || !this.listShown || !session.isOpen || session.isLocking) { notify("This tab isn't showing an open secure folder."); return; }
    if (this.trashMode) return;
    if (session.editing) {
      try { await session.endEdit(); } catch (e) { notify(`Couldn't save the edit: ${(e as Error).message}`); return; }
      if (session.editing) { notify("First choose what to do with the edit that was changed or deleted somewhere else."); return; }
      if (this.bound !== session || !session.isOpen) return;
    }
    this.dropFind();
    this.trashMode = true;
    this.trashZoom = null;
    this.trashCursor = null;
    this.host.requestRender();
    this.host.focusRoot();
  }

  /** Back to the notes. */
  private leaveDeletedNotes(): void {
    this.closeTrash();
    this.host.requestRender();
    this.host.focusRoot();
  }

  /** The rows the screen shows now: the trash tree's children of the note
   *  looked inside, newest change first. */
  private trashRows(session: SecureSession): { tree: Map<string, SecureTreeNode>; zoom: string | null; rows: SecureNoteHeader[] } {
    const tree = session.trashTree();
    if (this.trashZoom && !tree.has(this.trashZoom)) this.trashZoom = null;   // restored, or gone
    const zoom = this.trashZoom;
    const items = new Map(session.trashList().map((t) => [t.id, t.header]));
    const rows = (tree.get(zoom ?? ROOT_ID)?.children ?? [])
      .map((id) => items.get(id))
      .filter((x): x is SecureNoteHeader => !!x)
      .sort((a, b) => lastChanged(b).localeCompare(lastChanged(a)) || a.id.localeCompare(b.id));
    return { tree, zoom, rows };
  }

  private renderTrash(root: HTMLElement, folder: string, name: string, session: SecureSession): void {
    const h = this.host;
    const wrap = root.createDiv({ cls: "stashpad-secure-view stashpad-secure-trash" });
    wrap.dataset.secureFolder = folder.replace(/^\/+|\/+$/g, "");
    // Use of this screen keeps the folder open, and a click after the idle
    // limit locks it and does nothing else (as on the list, 0.622.1).
    let stale = false;
    wrap.addEventListener("pointerdown", (e) => {
      stale = !h.markUsed(folder);
      if (stale) e.preventDefault();
    }, { capture: true });
    wrap.addEventListener("click", (e) => {
      if (!stale) return;
      stale = false;
      e.preventDefault(); e.stopPropagation(); e.stopImmediatePropagation();
    }, { capture: true });
    const used = (): void => { h.markUsed(folder); };
    wrap.addEventListener("wheel", used, { passive: true });
    wrap.addEventListener("scroll", used, { capture: true, passive: true });

    const bar = wrap.createDiv({ cls: "stashpad-secure-bar" });
    const title = bar.createDiv({ cls: "stashpad-secure-bar-title" });
    setIcon(title.createSpan({ cls: "stashpad-secure-bar-icon" }), "trash-2");
    // Short: on a phone the bar also holds Back and Lock (the folder's name is
    // on the tab, and in the screen reader label).
    title.createSpan({ text: "Deleted notes" });
    title.setAttr("aria-label", `Deleted notes in “${name}”`);
    const tools = bar.createDiv({ cls: "stashpad-secure-bar-tools" });
    const histBtn = (icon: string, label: string, run: () => void): void => {
      const b = tools.createEl("button", { cls: "clickable-icon stashpad-secure-history-btn" });
      setIcon(b, icon);
      b.setAttr("aria-label", label);
      b.addEventListener("click", run);
    };
    if (session.history.canUndo) histBtn("undo-2", "Undo", () => { void this.undoRedo("undo"); });
    if (session.history.canRedo) histBtn("redo-2", "Redo", () => { void this.undoRedo("redo"); });
    const back = tools.createEl("button", { cls: "stashpad-secure-trash-back", text: "Back to notes" });
    back.addEventListener("click", () => { this.leaveDeletedNotes(); });
    this.lockButton(tools, folder, name);

    if (!session.trashReady) {
      // Read once per session (later changes arrive as events); progress
      // redraws at most every 150 ms. The session announces the end itself
      // (a change), which redraws this tab.
      void session.loadTrash(() => {
        if (this.bound !== session || !this.trashMode) return;
        const now = performance.now();
        if (now - this.trashProgressAt < 150) return;
        this.trashProgressAt = now;
        h.requestRender();
      });
      const pr = session.trashProgress;
      wrap.createDiv({
        cls: "stashpad-secure-empty stashpad-secure-progress",
        text: pr.total > 0 ? `Reading the deleted notes: ${pr.done} of ${pr.total}` : "Reading the deleted notes…",
      });
      return;
    }

    wrap.createDiv({
      cls: "stashpad-secure-trash-help",
      text: "Deleted notes stay here, still encrypted, until you restore them or delete them forever. A note comes back with the deleted notes inside it, and with its attached files.",
    });
    // 0.631.0: files taken off notes wait here too (Empty deletes them).
    const removedFiles = session.trashRemovedFiles().length;
    if (removedFiles) {
      wrap.createDiv({
        cls: "stashpad-secure-trash-help",
        text: `${removedFiles === 1 ? "1 file taken off a note is" : `${removedFiles} files taken off notes are`} here too, still encrypted. Undo puts a file back while this folder is open; Empty deletes ${removedFiles === 1 ? "it" : "them"} for good.`,
      });
    }
    const problems = session.trashProblems();
    if (problems.length) {
      const line = wrap.createDiv({ cls: "stashpad-secure-problems" });
      line.createSpan({ text: problems.length === 1 ? "1 deleted note couldn't be opened." : `${problems.length} deleted notes couldn't be opened.` });
      const det = line.createEl("button", { text: "Details", cls: "stashpad-secure-problems-details" });
      det.addEventListener("click", () => new SecureProblemsModal(h.app, name, problems, true).open());
    }

    const { tree, zoom, rows } = this.trashRows(session);
    const inside = (id: string): number => secureSubtreeIds(tree, [id]).length - 1;
    const items = new Map(session.trashList().map((t) => [t.id, t.header]));
    if (zoom) {
      const crumbs = wrap.createDiv({ cls: "stashpad-secure-crumbs" });
      const top = crumbs.createEl("a", { text: "Deleted notes", href: "#" });
      top.addEventListener("click", (e) => { e.preventDefault(); this.trashZoom = null; this.trashCursor = null; h.requestRender(); });
      const chain: string[] = [];
      for (let p: string | null = zoom; p && p !== ROOT_ID && chain.length < tree.size; p = tree.get(p)?.parent ?? null) chain.unshift(p);
      for (const id of chain) {
        crumbs.createSpan({ cls: "stashpad-secure-crumb-sep", text: " › " });
        const t = trashTitle(items.get(id));
        if (id === zoom) { crumbs.createSpan({ cls: "stashpad-secure-crumb-current", text: t }); continue; }
        const a = crumbs.createEl("a", { text: t, href: "#" });
        a.addEventListener("click", (e) => { e.preventDefault(); this.trashZoom = id; this.trashCursor = null; h.requestRender(); });
      }
      const heading = wrap.createDiv({ cls: "stashpad-secure-heading stashpad-secure-trash-heading" });
      const hd = items.get(zoom);
      heading.createDiv({ cls: "stashpad-secure-trash-title", text: trashTitle(hd) });
      heading.createDiv({ cls: "stashpad-secure-trash-meta", text: trashMeta(hd, inside(zoom)) });
      this.trashActions(heading.createDiv({ cls: "stashpad-secure-heading-actions" }), zoom);
    }

    const list = wrap.createDiv({ cls: "stashpad-secure-list" });
    if (!rows.length) {
      list.createDiv({ cls: "stashpad-secure-empty", text: zoom ? "No other deleted notes inside this one." : "No deleted notes." });
    }
    for (const hd of rows) {
      const n = inside(hd.id);
      const row = list.createDiv({ cls: "stashpad-note stashpad-secure-row stashpad-secure-trash-row" });
      row.dataset.id = hd.id;
      const main = row.createDiv({ cls: "stashpad-secure-trash-main" });
      main.createDiv({ cls: "stashpad-secure-trash-title", text: trashTitle(hd) });
      main.createDiv({ cls: "stashpad-secure-trash-meta", text: trashMeta(hd, n) });
      this.trashActions(row.createDiv({ cls: "stashpad-secure-heading-actions" }), hd.id);
      if (n > 0) {
        row.addClass("has-inside");
        row.addEventListener("click", (e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          this.trashZoom = hd.id;
          this.trashCursor = null;
          h.requestRender();
        });
      }
    }
    if (!zoom && session.trashFileCount() > 0) {
      const foot = wrap.createDiv({ cls: "stashpad-secure-trash-foot" });
      const empty = foot.createEl("button", { cls: "stashpad-secure-trash-empty", text: "Empty deleted notes…" });
      empty.addEventListener("click", () => { void this.purgeDeleted("all"); });
    }
    if (this.trashCursor && !rows.some((r) => r.id === this.trashCursor)) this.trashCursor = null;
    this.paintTrashCursor(false);
  }

  /** A deleted note's Restore and Delete forever buttons. */
  private trashActions(box: HTMLElement, id: string): void {
    const restore = box.createEl("button", { cls: "stashpad-secure-trash-restore", text: "Restore" });
    setIcon(restore.createSpan({ cls: "stashpad-secure-btn-icon" }), "rotate-ccw");
    restore.prepend(restore.lastChild as Node);
    restore.addEventListener("click", () => { void this.restoreDeleted(id); });
    const purge = box.createEl("button", { cls: "stashpad-secure-trash-purge", text: "Delete forever" });
    setIcon(purge.createSpan({ cls: "stashpad-secure-btn-icon" }), "trash-2");
    purge.prepend(purge.lastChild as Node);
    purge.addEventListener("click", () => { void this.purgeDeleted([id]); });
    if (this.trashBusy) restore.disabled = purge.disabled = true;
  }

  private paintTrashCursor(scroll: boolean): void {
    for (const r of Array.from(this.host.root.querySelectorAll<HTMLElement>(".stashpad-secure-trash-row"))) {
      const on = r.dataset.id === this.trashCursor;
      r.toggleClass("is-cursor", on);
      if (on && scroll) r.scrollIntoView({ block: "nearest" });
    }
  }

  /** Restore `id` (with its deleted notes inside; with the deleted notes it
   *  was in too, after asking). The notice gives counts and an Undo for this
   *  restore only. */
  private async restoreDeleted(id: string): Promise<void> {
    const session = this.bound;
    if (!session || !this.trashMode || !session.isOpen || session.isLocking || this.trashBusy) return;
    const plan = session.planTrashRestore([id]);
    if (!plan.ids.length) return;
    if (plan.ancestors > 0) {
      const ok = await askSecure(this.host.app, {
        title: "Restore with the notes it was in?",
        text: `This note was inside ${plan.ancestors === 1 ? "a deleted note" : `${plan.ancestors} deleted notes`}. ${plan.ancestors === 1 ? "That note comes" : "Those notes come"} back too, so it has somewhere to go, but without ${plan.ancestors === 1 ? "its" : "their"} other deleted notes.\nThis restores ${notesN(plan.ids.length)} in all.`,
        yes: `Restore ${notesN(plan.ids.length)}`,
        danger: false,
      });
      if (!ok || this.bound !== session || !session.isOpen || session.isLocking) return;
    }
    this.trashBusy = true;
    this.host.requestRender();
    let entry: SecureHistoryEntry | null = null;
    try {
      // The number of notes-it-was-in agreed to above (0 without the
      // question): a plan that grew meanwhile is refused (blind review).
      const r = await session.restoreFromTrash([id], (e) => { entry = e; }, { maxAncestors: plan.ancestors });
      const n = r.restored.length;
      if (!n) {
        notify(r.taken ? "Nothing was restored: a note with the same id is already in the folder."
          : "Nothing was restored: that note had already left Deleted notes (restored or deleted somewhere else).");
        return;
      }
      const parts = [`Restored ${notesN(n)}.`];
      if (r.toTop) parts.push(r.toTop === n
        ? `${n === 1 ? "It's" : "They're"} at the top of the folder: the note ${n === 1 ? "it was" : "they were"} in isn't there any more.`
        : `${r.toTop} of them ${r.toTop === 1 ? "is" : "are"} at the top of the folder: the note ${r.toTop === 1 ? "it was" : "they were"} in isn't there any more.`);
      if (r.taken) parts.push(`${notesN(r.taken)} stayed in Deleted notes: a note with the same id is back in the folder.`);
      if (r.gone) parts.push(`${notesN(r.gone)} had already left Deleted notes (restored or deleted for good somewhere else).`);
      notify(parts.join(" "), {
        actions: [{
          label: "Undo",
          onClick: () => {
            if (!session.isOpen || session.isLocking || !entry || session.history.top !== entry) {
              notify("That restore can't be undone from here any more.");
              return;
            }
            if (session.editing) { notify("Finish the edit first (Done), then undo the restore."); return; }
            void this.undoRedo("undo", session, entry);
          },
        }],
      });
    } catch (e) {
      notify(`Couldn't restore: ${(e as Error).message}`);
    } finally {
      this.trashBusy = false;
      if (this.bound === session) this.host.requestRender();
    }
  }

  /** Delete forever: `ids` with their deleted notes inside, or "all" (every
   *  file in the trash, the unreadable ones too). Asks first. */
  private async purgeDeleted(target: string[] | "all"): Promise<void> {
    const session = this.bound;
    if (!session || !this.trashMode || !session.isOpen || session.isLocking || this.trashBusy) return;
    // The files are fixed now, when the question is asked: only what was
    // counted is deleted (blind review: a note arriving while the dialog was
    // open was deleted unseen).
    const paths = target === "all" ? session.trashAllPaths() : session.trashPurgePaths(target);
    const total = paths.length;
    // 0.631.0: Empty also takes the files taken off notes (on no note): the
    // ones counted NOW (blind review: worked out after the confirm, a note
    // deleted meanwhile with its file could lose that file).
    const loosePaths = target === "all" ? session.trashRemovedFiles() : [];
    const loose = loosePaths.length;
    if (!total && !loose) return;
    const filesN = (n: number): string => (n === 1 ? "1 file" : `${n} files`);
    const unreadable = target === "all" ? session.trashProblems().filter((pr) => paths.includes(pr.path)).length : 0;
    const notesPart = total === 1 ? "the 1 note" : `all ${total} notes`;
    const what = target === "all"
      ? total
        ? `This deletes ${notesPart} in Deleted notes for good${unreadable ? `, including ${unreadable} that couldn't be opened` : ""}, with their attached files${loose ? `, and ${filesN(loose)} taken off notes` : ""}.`
        : `This deletes ${filesN(loose)} taken off notes for good.`
      : total === 1 ? "This deletes the note for good, with its attached files." : `This deletes ${total} notes for good: the note and the deleted notes inside it, with their attached files.`;
    const ok = await askSecure(this.host.app, {
      title: target === "all" ? "Empty deleted notes?" : "Delete forever?",
      text: `${what}\n${purgeDestination(this.host.app, total + loose)}`,
      yes: target === "all" ? (total ? `Delete ${notesN(total)} forever` : `Delete ${filesN(loose)} forever`) : total === 1 ? "Delete forever" : `Delete ${total} notes forever`,
      danger: true,
    });
    if (!ok || this.bound !== session || !session.isOpen || session.isLocking) return;
    this.trashBusy = true;
    this.host.requestRender();
    try {
      let filesGone = 0;
      const r = await session.purgeTrash(paths, { looseFiles: loosePaths, onFiles: (n) => { filesGone = n; } });
      // (Blind review round 2) Files deleted say so even when no note went
      // (the counted notes were restored or deleted elsewhere meanwhile).
      const parts = [r.purged ? `Deleted ${notesN(r.purged)} for good.`
        : filesGone ? `Deleted ${filesN(filesGone)} for good.`
        : total ? "Nothing was deleted." : "Nothing was deleted: those files are on a note again, or already gone."];
      if (r.gone) parts.push(`${notesN(r.gone)} had already left Deleted notes (restored or deleted somewhere else).`);
      if (r.failed) parts.push(`${notesN(r.failed)} couldn't be deleted.`);
      notify(parts.join(" "));
    } catch (e) {
      notify(`Couldn't delete: ${(e as Error).message}`);
    } finally {
      this.trashBusy = false;
      if (this.bound === session) this.host.requestRender();
    }
  }

  /** Keys on the Deleted notes screen: Up / Down / jump to top or bottom move
   *  the cursor; Enter or Right looks inside a note with deleted notes in it;
   *  Left, Backspace or Escape go back up (from the top: back to the notes);
   *  Undo / Redo as on the list. Edit and Delete say what to use instead. */
  private handleTrashKey(e: KeyboardEvent, b: CommandBindingMap): boolean {
    const h = this.host;
    const session = this.bound;
    if (!session) return false;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable)) return false;
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    if (matchBinding(e, b.redo)) { void this.undoRedo("redo"); return true; }
    if (matchBinding(e, b.undo)) { void this.undoRedo("undo"); return true; }
    if (matchBinding(e, b.editParent) || matchBinding(e, b.edit) || matchBinding(e, b.editInComposer) || matchBinding(e, b.delete)) {
      notify("This is Deleted notes: use Restore or Delete forever, or go back to the notes.");
      return true;
    }
    if (!session.trashReady) return plain && e.key === "Escape" ? (this.leaveDeletedNotes(), true) : false;
    const { tree, zoom, rows } = this.trashRows(session);
    const ids = rows.map((r) => r.id);
    const at = this.trashCursor ? ids.indexOf(this.trashCursor) : -1;
    const moveTo = (i: number): boolean => {
      if (!ids.length) return true;
      this.trashCursor = ids[Math.max(0, Math.min(ids.length - 1, i))];
      this.paintTrashCursor(true);
      return true;
    };
    if (plain && e.key === "ArrowDown") return moveTo(at < 0 ? 0 : at + 1);
    if (plain && e.key === "ArrowUp") return moveTo(at < 0 ? ids.length - 1 : at - 1);
    if (matchBinding(e, b.jumpToTop)) return moveTo(0);
    if (matchBinding(e, b.jumpToBottom)) return moveTo(ids.length - 1);
    if (plain && (e.key === "ArrowRight" || e.key === "Enter")) {
      // Enter on a focused button presses the button.
      if (t && t.tagName === "BUTTON") return false;
      if (at >= 0 && (tree.get(ids[at])?.children.length ?? 0) > 0) { this.trashZoom = ids[at]; this.trashCursor = null; h.requestRender(); }
      return true;
    }
    if (plain && (e.key === "ArrowLeft" || e.key === "Backspace" || e.key === "Escape")) {
      if (e.key === "Escape" && t && t !== h.root && t.tagName === "BUTTON") { h.focusRoot(); return true; }
      if (zoom) {
        const up = tree.get(zoom)?.parent ?? null;
        this.trashCursor = zoom;
        this.trashZoom = up && up !== ROOT_ID ? up : null;
        h.requestRender();
      } else {
        this.leaveDeletedNotes();
      }
      return true;
    }
    if (matchBinding(e, b.toggleExpand) || matchBinding(e, b.expandAll) || matchBinding(e, b.collapseAll)) return true;
    return false;
  }

  /** 0.620.6: the keyboard cursor (a row of the list on screen), or null. */
  private cursorId: StashpadId | null = null;
  /** The list (not Locked / Unlocking) is what's on screen. */
  private listShown = false;

  private paintCursor(scroll: boolean): void {
    for (const r of Array.from(this.host.root.querySelectorAll<HTMLElement>(".stashpad-secure-row"))) {
      const on = r.dataset.id === this.cursorId;
      r.toggleClass("is-cursor", on);
      if (on && scroll) r.scrollIntoView({ block: "nearest" });
    }
  }

  /** 0.620.6 (step 4b, commit 7): the open list's own keys, called by the
   *  view's secure key handler. True when the key was used here.
   *  In the list: Up/Down and Home/End (jumpToTop/Bottom) move the cursor;
   *  Right or Enter opens the cursor's note; Left or Backspace goes up a
   *  level (the cursor lands on the note you were in); Space writes in the
   *  composer; Escape and show more/less (bodies show in full here) are
   *  taken and do nothing. In the composer: Escape or focusList returns to
   *  the list; everything else is the composer's own. */
  handleKey(e: KeyboardEvent, b: CommandBindingMap): boolean {
    const h = this.host;
    if (!this.listShown || !this.bound) return false;
    // 0.625.0: the Deleted notes screen has keys of its own.
    if (this.trashMode) return this.handleTrashKey(e, b);
    this.ensureTree();
    const t = e.target as HTMLElement | null;
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    const box = this.composerTa;
    if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable)) {
      // 0.648.0 (blind review V4): a key that's part of an IME composition
      // (Escape cancels the composition) belongs to the box, in every box:
      // the new-note and edit boxes too, not just Find. Otherwise focus went
      // to the list and the next keystrokes ran as list shortcuts.
      // ("Process": the key Chromium reports for one, keyCode 229.)
      if (e.isComposing || e.key === "Process") return false;
      // 0.628.0: the Find box: Escape closes Find; Down or Enter goes to the
      // list (the cursor on the first match). The find / search chords work
      // from any box here, as they do from the plain composer.
      const fb = this.findBar?.input;
      if (fb && t === fb && !e.isComposing) {
        if (plain && e.key === "Escape") { this.closeFind(); return true; }
        if (plain && (e.key === "ArrowDown" || e.key === "Enter")) {
          if (this.findDebounce !== null) this.flushFind();
          fb.blur();
          h.focusRoot();
          this.cursorId = this.shownKids(this.focusNode().id)[0]?.id ?? null;
          this.paintCursor(true);
          return true;
        }
      }
      const typing = isTypingKey(e); // 0.653.55: a letter set as one of these is text here
      if (!typing && matchBinding(e, b.findInList)) { this.toggleFind(); return true; }
      if (!typing && matchBinding(e, b.searchInParent)) { this.openFindPicker("here"); return true; }
      if (!typing && matchBinding(e, b.search)) { this.openFindPicker("folder"); return true; }
      if (box && t === box && ((plain && e.key === "Escape") || (!typing && matchBinding(e, b.focusList)))) {
        box.blur();
        h.focusRoot();
        if (!this.cursorId) this.cursorId = this.shownKids(this.focusNode().id)[0]?.id ?? null;
        this.paintCursor(true);
        return true;
      }
      return false;
    }
    const focus = this.focusNode();
    const kids = this.shownKids(focus.id).map((n) => n.id);
    const at = this.cursorId ? kids.indexOf(this.cursorId) : -1;
    const moveTo = (i: number): boolean => {
      if (!kids.length) return true;
      this.cursorId = kids[Math.max(0, Math.min(kids.length - 1, i))];
      this.paintCursor(true);
      return true;
    };
    // 0.623.0 (step 4c). Shift+E before E (a binding written "E" may also
    // match the shifted key), Mod+Backspace before the plain Backspace.
    if (matchBinding(e, b.editParent)) { this.cmdEditZoomed(); return true; }
    if (matchBinding(e, b.edit) || matchBinding(e, b.editInComposer)) { this.cmdEdit(); return true; }
    if (matchBinding(e, b.delete)) { this.cmdDelete(); return true; }
    if (matchBinding(e, b.redo)) { void this.undoRedo("redo"); return true; }
    if (matchBinding(e, b.undo)) { void this.undoRedo("undo"); return true; }
    // 0.626.0 (step 4d): reorder (Mod+Shift+arrow before Mod+arrow), outdent,
    // move under…
    if (matchBinding(e, b.moveToTop)) { void this.reorder("top"); return true; }
    if (matchBinding(e, b.moveToBottom)) { void this.reorder("bottom"); return true; }
    if (matchBinding(e, b.moveUp)) { void this.reorder("up"); return true; }
    if (matchBinding(e, b.moveDown)) { void this.reorder("down"); return true; }
    if (matchBinding(e, b.outdent)) { void this.outdent(); return true; }
    if (matchBinding(e, b.move) || matchBinding(e, b.pickMove)) { this.openMovePicker(); return true; }
    // 0.627.0: colour, task, tick (Mod+Enter / X: before plain Enter below),
    // pin to the top / bottom of the list.
    if (matchBinding(e, b.setColor)) { this.cmdSetColor(); return true; }
    if (matchBinding(e, b.toggleTask)) { void this.toggleTask(); return true; }
    if (matchBinding(e, b.toggleComplete)) { void this.toggleComplete(); return true; }
    if (matchBinding(e, b.listPin)) { void this.toggleListPin("top"); return true; }
    if (matchBinding(e, b.listPinBottom)) { void this.toggleListPin("bottom"); return true; }
    // 0.628.0: Find in this list; Search (the whole folder, or inside the
    // note zoomed into) opens a picker that goes to the note.
    if (matchBinding(e, b.findInList)) { this.toggleFind(); return true; }
    if (matchBinding(e, b.searchInParent)) { this.openFindPicker("here"); return true; }
    if (matchBinding(e, b.search)) { this.openFindPicker("folder"); return true; }
    if (plain && e.key === "ArrowDown") return moveTo(at < 0 ? 0 : at + 1);
    if (plain && e.key === "ArrowUp") return moveTo(at < 0 ? kids.length - 1 : at - 1);
    if (matchBinding(e, b.jumpToTop)) return moveTo(0);
    if (matchBinding(e, b.jumpToBottom)) return moveTo(kids.length - 1);
    if (plain && (e.key === "ArrowRight" || e.key === "Enter")) {
      if (at >= 0) { this.cursorId = null; h.setFocus(kids[at]); }
      return true;
    }
    if (plain && (e.key === "ArrowLeft" || e.key === "Backspace")) {
      if (focus.id !== ROOT_ID) { this.cursorId = focus.id; h.setFocus(focus.parent ?? ROOT_ID); }
      return true;
    }
    if (plain && e.key === " ") {
      if (box) { box.focus(); box.setSelectionRange(box.value.length, box.value.length); }
      return true;
    }
    // Escape on a button (Lock, Details, Send): back to the list. 0.628.0:
    // in the list with Find open, Escape closes Find.
    if (plain && e.key === "Escape") {
      if (t && t !== h.root) h.focusRoot();
      else if (this.findText !== null) this.closeFind();
      return true;
    }
    if (matchBinding(e, b.toggleExpand) || matchBinding(e, b.expandAll) || matchBinding(e, b.collapseAll)) return true;
    return false;
  }

  private focusNode(): TreeNode {
    return this.host.tree.get(this.host.getFocus()) ?? this.host.tree.getRoot();
  }

  /** 0.623.15: before an action reads the tab's tree (a key, Edit, Delete
   *  and its count, Undo / Redo), make sure it still reads this session.
   *  Something can rebuild it for another folder without a redraw (an undo's
   *  colour repaint run from another tab): Delete would then count no notes
   *  inside and skip its confirm (blind review). A draw points it back
   *  (bind). */
  private ensureTree(): void {
    if (this.bound && this.listShown && !this.host.tree.isSecure) this.host.requestRender();
  }

  /** 0.620.5: the secure composer (step 4b, commit 6). A plain textarea with
   *  the Markdown typing helpers (MarkdownInput) and nothing else: no slash
   *  commands, link or tag suggestions, templates or attachments (they route
   *  through plain-file paths). Unsent text lives in session.draft (0.685.0:
   *  kept encrypted on this device), never in the synced composer drafts.
   *  Files pasted or dropped are refused. Enter sends (Shift+Enter, or Enter
   *  on a phone, adds a line); the new note goes at the end of the note this
   *  tab is zoomed into, sealed through session.saveNote. */
  private renderComposer(wrap: HTMLElement, session: SecureSession, focus: TreeNode): void {
    const edit = session.editing;
    const key = edit ? `edit:${edit.id}` : `new:${focus.id}`;
    if (edit?.stuck) this.renderStuckBar(wrap, session, edit);
    // 0.623.0: a redraw (an autosave, another device's change) puts back the
    // SAME box when it is still for the same thing, so the caret, the
    // textarea's own undo and a half-typed accent survive (an edit's autosave
    // redraws every few seconds while typing).
    // A request to put the caret in the edit box (startEdit) is used by THIS
    // draw or dropped: never left to grab focus on a much later one.
    const wantFocus = this.focusEditBox && !!edit && edit.id === this.focusEditId;
    this.focusEditBox = false;
    this.focusEditId = null;
    // A parked box belongs to one session: never kept while another shows.
    if (this.parked && this.parked.session !== session) this.dropParked();
    let k = this.kept;
    this.kept = null;
    // The new-note box parked while an edit had the composer comes back as it
    // was (its own half-typed text: another tab's may differ; review).
    if (!edit && !k?.key.startsWith("new:") && this.parked?.session === session && this.parked.key === key) {
      if (k) k.md.detach();
      k = this.parked;
      this.parked = null;
    }
    if (k && k.session === session && k.key === key && k.ta.ownerDocument === wrap.ownerDocument) {
      wrap.appendChild(k.box);
      this.setLive(k.box, k.ta, k.md, session, key);
      // 0.631.0: the box's files may have changed (a file added or removed,
      // a note sent, an undo).
      this.paintComposerFiles(k.box, session);
      // Another tab on the folder typed into the same edit: show its text,
      // unless this box is the one being typed in.
      if (edit && !k.focused && k.ta.value !== edit.text) k.ta.value = edit.text;
      if (k.focused) { k.ta.focus({ preventScroll: true }); k.ta.setSelectionRange(Math.min(k.start, k.ta.value.length), Math.min(k.end, k.ta.value.length)); }
      else if (wantFocus) { k.ta.focus({ preventScroll: true }); k.ta.setSelectionRange(k.ta.value.length, k.ta.value.length); }
      return;
    }
    if (edit && k && k.session === session && k.key.startsWith("new:")) {
      // Park the new-note box (not thrown away) until the edit ends.
      this.dropParked();
      this.parked = k;
    } else {
      k?.md.detach();
    }
    if (edit) {
      const ta = this.buildEditComposer(wrap, session, edit, key);
      if (wantFocus || (!!k && k.focused && k.key === key)) { ta.focus({ preventScroll: true }); ta.setSelectionRange(ta.value.length, ta.value.length); }
      return;
    }
    // A box parked for another zoom (the tab moved while editing): its text
    // comes into the box rebuilt below.
    const parkedText = this.parked?.session === session ? this.parked.ta.value : null;
    this.dropParked();
    const ta = this.buildNewComposer(wrap, session, focus, key);
    // A redraw (a zoom, a lock elsewhere…) keeps the new-note box's own text,
    // and its caret and focus when it had them. Never an edit's text: that
    // stays the note's.
    if (k && k.session === session && k.key.startsWith("new:")) {
      ta.value = k.value;
      if (k.focused) { ta.focus(); ta.setSelectionRange(Math.min(k.start, ta.value.length), Math.min(k.end, ta.value.length)); }
    } else if (parkedText !== null) {
      ta.value = parkedText;
    }
  }
  /** The new-note box set aside while an edit has the composer. */
  private parked: SecureListView["kept"] = null;
  private dropParked(): void {
    this.parked?.md.detach();
    this.parked = null;
  }

  /** The composer box now on screen. */
  private setLive(box: HTMLElement, ta: HTMLTextAreaElement, md: MarkdownInput, session: SecureSession, key: string): void {
    this.composerBox = box;
    this.composerTa = ta;
    this.composerInput = md;
    this.composerSession = session;
    this.composerKey = key;
  }

  /** 0.623.7: the composer box an IME composition is running in, or null.
   *  Cleared by any draw that isn't held (it moves or drops the box). */
  private composingIn: HTMLTextAreaElement | HTMLInputElement | null = null;
  /** A redraw was held back for that composition (render). */
  private renderHeld = false;
  /** When the current hold began (performance.now). */
  private heldSince = 0;
  /** A hold never lasts longer than this: an Android keyboard can keep a word
   *  open with nobody typing, and the "changed somewhere else" bar or a note
   *  arriving by sync must show eventually (blind review). */
  private static readonly MAX_HOLD_MS = 15_000;
  /** Until when redraws pass even during a composition: a click on a row or
   *  a button asked for them (the wrap's click listener). Long enough for
   *  the async ones (Edit, Undo: a session change a moment later). */
  private passUntil = 0;
  private static readonly PASS_AFTER_CLICK_MS = 1000;

  /** Whether render(folder) waits for the composition in this screen's box. */
  private holdForComposition(folder: string): boolean {
    const ta = this.composingIn;
    if (!ta || folder !== this.folder || !this.listShown || (ta !== this.composerTa && ta !== this.findBar?.input)) return false;
    if (!ta.isConnected || ta.ownerDocument.activeElement !== ta) return false;
    if (performance.now() < this.passUntil) return false;
    if (this.renderHeld && performance.now() - this.heldSince >= SecureListView.MAX_HOLD_MS) return false;
    const s = this.host.sessionFor(folder);
    return !!s && s === this.bound && s.isOpen && !s.isLocking && !this.host.isLockedHere(folder);
  }

  /** Called by render when it holds: start the hold's clock, and draw anyway
   *  once MAX_HOLD_MS has passed, even with no new change to ask for it. */
  private startHold(): void {
    if (this.renderHeld) return;
    this.renderHeld = true;
    const since = this.heldSince = performance.now();
    this.composingIn?.ownerDocument.defaultView?.setTimeout(() => {
      if (this.renderHeld && this.heldSince === since) this.host.requestRender();
    }, SecureListView.MAX_HOLD_MS + 50);
  }

  /** Follow IME compositions in a composer box (see render). 0.628.0: and in
   *  the Find box (a full redraw would take it out of the page). */
  private trackComposition(ta: HTMLTextAreaElement | HTMLInputElement): void {
    this.watchPresses(ta.ownerDocument);
    const end = (): void => { if (this.composingIn === ta) this.releaseComposition(ta.ownerDocument); };
    ta.addEventListener("compositionstart", () => { this.composingIn = ta; });
    ta.addEventListener("compositionend", end);
    ta.addEventListener("blur", end);
    // A key pressed with no composition running: one ended without its event.
    ta.addEventListener("keydown", (e) => { if (!(e as KeyboardEvent).isComposing) end(); });
  }

  /** The composition is over (or the person moved on from it): stop holding,
   *  and run a held redraw. */
  private releaseComposition(doc: Document): void {
    this.composingIn = null;
    this.flushHeldRender(doc);
  }

  /** Run the redraw held for a composition. Right away, unless a press is
   *  under way: a press elsewhere blurs the box and ends the composition
   *  while it is still down, and redrawing then would replace the row or
   *  button being pressed, so its click would never arrive. Then just after
   *  the last release (the click follows the release in the same task), or
   *  when the window loses focus (a release may never arrive then). No fixed
   *  timeout: a long press or a slow drag-select must not be cut off (review
   *  round 3); the hold's own MAX_HOLD_MS still bounds it. */
  private flushHeldRender(doc: Document): void {
    if (!this.renderHeld) return;
    const win = doc.defaultView;
    if (!win) { this.renderHeld = false; this.host.requestRender(); return; }
    const run = (): void => {
      if (!this.renderHeld || this.composingIn) return;     // drawn meanwhile, or held again
      this.renderHeld = false;
      this.host.requestRender();
    };
    if (this.pressDoc !== doc || !this.presses.size) { win.setTimeout(run, 0); return; }
    let done = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      doc.removeEventListener("pointerup", onRelease, true);
      doc.removeEventListener("pointercancel", onRelease, true);
      win.removeEventListener("blur", finish);
      win.setTimeout(run, 0);                              // after the click's own handlers
    };
    // Every press released (another finger may still be down). The press
    // watcher's own listeners were added first, so `presses` is current here.
    const onRelease = (): void => { if (!this.presses.size) finish(); };
    doc.addEventListener("pointerup", onRelease, true);
    doc.addEventListener("pointercancel", onRelease, true);
    win.addEventListener("blur", finish);
  }

  /** Primary-button presses under way in this tab's window, by pointer id
   *  (watchPresses). Only the primary button: a right-click makes no click,
   *  and its release can go to a native menu instead. Forgotten when the
   *  window loses focus (a release may never arrive then). */
  private presses = new Set<number>();
  private pressDoc: Document | null = null;
  private unwatchPresses: (() => void) | null = null;

  /** Watch presses in `doc` (the composer box's window). The listeners go
   *  with this tab: detach() removes them (blind review: kept per window for
   *  good, they piled up with each plugin reload). */
  private watchPresses(doc: Document): void {
    if (this.pressDoc === doc) return;
    this.unwatchPresses?.();
    const win = doc.defaultView;
    const opts = { capture: true, passive: true } as const;
    const down = (e: PointerEvent): void => { if (e.button === 0) this.presses.add(e.pointerId); };
    const up = (e: PointerEvent): void => { this.presses.delete(e.pointerId); };
    const lost = (): void => { this.presses.clear(); };
    doc.addEventListener("pointerdown", down, opts);
    doc.addEventListener("pointerup", up, opts);
    doc.addEventListener("pointercancel", up, opts);
    win?.addEventListener("blur", lost);
    this.pressDoc = doc;
    this.unwatchPresses = () => {
      doc.removeEventListener("pointerdown", down, opts);
      doc.removeEventListener("pointerup", up, opts);
      doc.removeEventListener("pointercancel", up, opts);
      win?.removeEventListener("blur", lost);
      this.presses.clear();
      this.pressDoc = null;
      this.unwatchPresses = null;
    };
  }

  private buildNewComposer(wrap: HTMLElement, session: SecureSession, focus: TreeNode, key: string): HTMLTextAreaElement {
    const h = this.host;
    const box = wrap.createDiv({ cls: "stashpad-secure-composer" });
    // 0.631.0: the files waiting to go with the next note (chips with ×).
    box.dataset.fileTarget = "new";
    box.createDiv({ cls: "stashpad-secure-box-files is-empty" });
    const ta = box.createEl("textarea", { cls: "stashpad-secure-input" });
    ta.rows = 2;
    // 0.622.1: a long title is shortened (in a narrow tab the hint was cut
    // off mid-line).
    // Cut by whole characters as people see them (an emoji, a flag or an
    // accented letter mustn't be split).
    const title = this.titleOf(session, focus);
    // (Intl.Segmenter is in every Obsidian's Chromium; this project's TS lib
    // predates its types.)
    const Seg = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: "grapheme" }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
    const chars = Seg ? Array.from(new Seg(undefined, { granularity: "grapheme" }).segment(title), (s) => s.segment) : Array.from(title);
    const t = chars.length > 24 ? `${chars.slice(0, 23).join("").trimEnd()}…` : chars.join("");
    ta.placeholder = focus.id === ROOT_ID ? "Add a note…" : `Add a note under “${t}”`;
    ta.value = session.draft;
    // 0.631.0: "Add files…" (B), left of Send.
    this.attachButton(box, (files) => { void this.addFiles(session, files, {}).then((n) => { if (n) sendIfEmpty(); }); });
    const send = box.createEl("button", { text: "Send", cls: "mod-cta stashpad-secure-send" });
    const md = new MarkdownInput(h.app, ta, { insertsNewline: (e) => e.shiftKey || Platform.isMobile });
    md.attach();
    this.setLive(box, ta, md, session, key);
    this.paintComposerFiles(box, session);
    // session.draft is the folder's last typed text, for a box drawn fresh. A
    // box redrawn in place keeps ITS OWN text (captureComposer): two tabs on
    // one folder each keep theirs (blind review: one send wiped the other).
    ta.addEventListener("input", () => { session.draft = ta.value; });
    ta.addEventListener("blur", () => session.leftBox());
    // 0.631.0: files pasted or dropped wait in the box for the next note; into
    // an EMPTY box they are sent at once, as a note named after the file.
    this.takeFilesIn(ta, () => ({ session, after: sendIfEmpty }));
    this.trackComposition(ta);
    let sending = false;
    /** Files added to an empty box go at once (a note named after them). */
    function sendIfEmpty(): void {
      if (ta.isConnected && !ta.value.trim() && session.pendingFiles.length) void submit();
    }
    const submit = async (): Promise<void> => {
      const text = ta.value;
      const body = text.replace(/\s+$/, "");
      // 0.631.0: the files waiting in the box go with this note. A note with
      // files and no text is named after them. Never while a file is still
      // being sealed (it would miss the note).
      const pending = [...session.pendingFiles];
      if ((!body.trim() && !pending.length) || sending) return;
      if (this.addingFiles > 0) { notify("Wait for the files to finish encrypting, then send."); return; }
      const noteBody = body.trim() ? body : pending.map((f) => f.name).join("\n");
      sending = true;
      send.disabled = true;
      // Cleared BEFORE the save: saveNote tells listeners (and so redraws this
      // screen, synchronously) before it returns, and that redraw refills the
      // box from the draft. Put back below if the save fails.
      session.draft = "";
      ta.value = "";
      // 0.623.16: the new note's position comes from the tree's children
      // below; a click on Send (the only way on a phone) never passed
      // through handleKey's ensureTree (review). 0.623.17: after the box is
      // cleared, so a redraw that builds a fresh box can't carry the text
      // being sent into it (sent twice, or doubled on a failure; review).
      // 0.623.18: inside the try, so a redraw that throws still puts the
      // text back (catch) and turns Send on again (finally).
      try {
        this.ensureTree();
        // Taken: an indexed note, or a file there that couldn't be opened
        // (saving would overwrite it; blind review).
        const taken = (x: string): boolean => !isSecureNoteId(x) || !!session.header(x)
          || session.problems().some((p) => (p.path.split("/").pop() ?? "").toLowerCase() === `${x.toLowerCase()}.stashsec`);
        let id = h.mintId();
        for (let i = 0; i < 5 && taken(id); i++) id = h.mintId();
        if (taken(id)) throw new Error("Couldn't make a new note id.");
        const siblings = h.tree.getChildren(focus.id).map((n) => {
          const hd = session.header(n.id);
          return { id: n.id, parent: focus.id, position: hd?.position, created: hd?.created ?? n.created };
        });
        const position = nextSecurePosition(siblings);
        const header: SecureNoteHeader = withBodyTags({
          v: 1, id, parent: focus.id, created: new Date().toISOString(),
          title: secureTitleFromBody(noteBody), tags: [], links: [], attachments: pending.map((f) => f.id), fm: {},
          ...(position !== undefined ? { position } : {}),
          ...(pending.length ? { files: pending } : {}),
        }, noteBody);
        // 0.631.0: the files leave the box BEFORE the save (as the text does):
        // a lock during the save deletes the box's files, and these are on
        // the note by then. Put back below if the save fails.
        if (pending.length) {
          const sent = new Set(pending.map((f) => f.id));
          session.setPendingFiles(session.pendingFiles.filter((f) => !sent.has(f.id)));
          this.repaintComposerFiles();
        }
        await session.sendNote({ header, body: noteBody }, text);
      } catch (e) {
        // Locked meanwhile: the lock kept the text (sendNote).
        if (session.isLocking) {
          notify(`Couldn't save the note: the secure folder was locked.${text.trim() ? " Its text is back in the box when you open the folder again." : ""}`);
          // 0.631.0: its files went with the draft (the note wasn't written,
          // so they are on no note).
          if (pending.length) void session.discardFiles(pending.map((f) => f.id));
        } else {
          // 0.631.0: the files come back into the box too.
          if (pending.length) {
            const back = new Set(session.pendingFiles.map((f) => f.id));
            session.setPendingFiles([...pending.filter((f) => !back.has(f.id)), ...session.pendingFiles]);
            this.repaintComposerFiles();
          }
          // The box on screen now if it is still this folder's (a redraw may
          // have replaced this one), else this one; anything typed into it
          // since is kept after the text. Never another folder's box (blind
          // review: the tab may have moved to another secure folder).
          // 0.623.17: only a NEW-NOTE box: while the save ran, an edit may
          // have taken the composer, and its box holds another note's text
          // (the failed note's text would be sealed into that note by the
          // next keystroke or Done; review). Then the new-note box parked
          // behind the edit takes it, and comes back when the edit ends.
          const liveIsNew = this.composerTa?.isConnected && this.composerSession === session && this.composerKey.startsWith("new:");
          const parked = this.parked?.session === session ? this.parked.ta : null;
          const live = liveIsNew && this.composerTa ? this.composerTa : (parked ?? ta);
          const merged = live.value ? `${text}\n${live.value}` : text;
          live.value = merged;
          if (live === parked && this.parked) this.parked.value = merged;
          session.draft = merged;
          notify(live.isConnected
            ? `Couldn't save the note: ${(e as Error).message} Your text is back in the box.`
            : live === parked
              ? `Couldn't save the note: ${(e as Error).message} Your text is kept in the new-note box; it comes back when the edit ends.`
              : `Couldn't save the note: ${(e as Error).message} Your text is kept for when you come back to this folder.`);
        }
      } finally {
        sending = false;
        send.disabled = false;
      }
    };
    send.addEventListener("click", () => {
      // 0.717.0 (mobile): a tap on Send no longer takes focus by itself, so with
      // "focus composer after send" off, put the keyboard away here (before the
      // send's redraw, which gives a focused box its focus back).
      if (Platform.isMobile && ta.value.trim() && !this.host.focusAfterSend()) ta.blur();
      void submit();
    });
    ta.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing || e.shiftKey || e.altKey || Platform.isMobile) return;
      e.preventDefault();
      void submit();
    });
    return ta;
  }

  /** 0.623.0 (step 4c): the composer while a note is being edited. Built
   *  here, never from NoteWorkbench, writeEditedBody or the normal composer's
   *  edit mode: each of those writes plain text (drafts in synced settings,
   *  history, render cache, the log, notifications with titles, plain undo).
   *  Typing goes to session.stageEdit (memory, sealed autosave); the folder's
   *  new-note draft (session.draft) is left alone. Done (or Enter on a
   *  computer) finishes the edit; Cancel puts the text from before back. */
  private buildEditComposer(wrap: HTMLElement, session: SecureSession, edit: SecureEdit, key: string): HTMLTextAreaElement {
    const h = this.host;
    const id = edit.id;
    const box = wrap.createDiv({ cls: "stashpad-secure-composer is-editing" });
    const head = box.createDiv({ cls: "stashpad-secure-edit-head" });
    const chip = head.createSpan({ cls: "stashpad-secure-edit-chip" });
    setIcon(chip.createSpan({ cls: "stashpad-secure-edit-chip-icon" }), "pencil");
    chip.createSpan({ text: "Editing" });
    const actions = head.createDiv({ cls: "stashpad-secure-edit-actions" });
    // 0.631.0: "Add files…" onto the note being edited (B); its files show
    // below with × (E). Both act on the note at once (each its own undo); the
    // edit keeps going.
    this.attachButton(actions, (files) => { void this.addFiles(session, files, { note: id, keepEdit: true }); });
    const cancel = actions.createEl("button", { text: "Cancel", cls: "stashpad-secure-edit-cancel" });
    const done = actions.createEl("button", { text: "Done", cls: "mod-cta stashpad-secure-edit-done" });
    box.dataset.fileTarget = `edit:${id}`;
    box.createDiv({ cls: "stashpad-secure-box-files is-empty" });
    const ta = box.createEl("textarea", { cls: "stashpad-secure-input" });
    ta.rows = 4;
    ta.placeholder = "The note's text…";
    ta.value = edit.text;
    ta.setAttr("aria-label", "Edit the note");
    const md = new MarkdownInput(h.app, ta, { insertsNewline: (e) => e.shiftKey || Platform.isMobile });
    md.attach();
    this.setLive(box, ta, md, session, key);
    this.paintComposerFiles(box, session);
    const mine = (): SecureEdit | null => (session.editing?.id === id ? session.editing : null);
    // Blank text isn't saved (a note is never emptied by accident): Done asks
    // for some text or a delete instead.
    ta.addEventListener("input", () => { if (mine() && ta.value.trim()) session.stageEdit(ta.value, ta); });
    // 0.631.0: files pasted or dropped go onto the note being edited.
    this.takeFilesIn(ta, () => (mine() ? { session, note: id, keepEdit: true } : null));
    this.trackComposition(ta);
    let busy = false;
    const finish = async (how: "done" | "cancel"): Promise<void> => {
      const e = mine();
      if (busy || !e) return;
      if (how === "done" && !ta.value.trim()) { notify("A note can't be empty. Delete it instead, or Cancel."); return; }
      busy = true;
      done.disabled = cancel.disabled = true;
      try {
        if (e.stuck) {
          // A stuck edit is settled from its bar; Cancel here drops it.
          if (how === "cancel") await session.resolveEdit("discard");
          else notify("This note was changed or deleted somewhere else. Choose what to do with your text above the box.");
        } else {
          session.stageEdit(how === "cancel" ? e.before : ta.value, ta);
          await session.endEdit();
        }
        if (!session.editing) this.backToList(id);
      } catch (err) {
        notify(`Couldn't save the edit: ${(err as Error).message}`);
      } finally {
        busy = false;
        if (done.isConnected) done.disabled = cancel.disabled = false;
      }
    };
    done.addEventListener("click", () => { void finish("done"); });
    cancel.addEventListener("click", () => { void finish("cancel"); });
    ta.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing || e.shiftKey || e.altKey || Platform.isMobile) return;
      e.preventDefault();
      void finish("done");
    });
    return ta;
  }

  /** 0.623.0: an autosave found the note changed on another device, or
   *  deleted: ask what to do with the typed text (titles never shown). */
  private renderStuckBar(wrap: HTMLElement, session: SecureSession, edit: SecureEdit): void {
    const bar = wrap.createDiv({ cls: "stashpad-secure-stuck" });
    bar.createDiv({
      cls: "stashpad-secure-stuck-text",
      text: edit.stuck === "gone"
        ? "While you were editing this note it was deleted somewhere else, or a new version of it only partly arrived."
        : "This note was changed somewhere else while you were editing it.",
    });
    const actions = bar.createDiv({ cls: "stashpad-secure-stuck-actions" });
    const choices: [string, "overwrite" | "copy" | "discard"][] = edit.stuck === "gone"
      ? [["Save as a new note", "copy"], ["Discard", "discard"]]
      : [["Keep mine", "overwrite"], ["Save mine as a new note", "copy"], ["Discard mine", "discard"]];
    const btns: HTMLButtonElement[] = [];
    for (const [label, how] of choices) {
      const b = actions.createEl("button", { text: label, cls: how === "discard" ? "stashpad-secure-stuck-discard" : "" });
      btns.push(b);
      b.addEventListener("click", () => {
        if (session.editing !== edit) return;
        for (const x of btns) x.disabled = true;
        void session.resolveEdit(how).then(() => {
          if (!session.editing) this.backToList(edit.id);
          if (how === "copy") notify("Your text was saved as a new note.");
        }, (err: unknown) => {
          for (const x of btns) if (x.isConnected) x.disabled = false;
          notify(`Couldn't do that: ${(err as Error).message}`);
        });
      });
    }
  }

  /** After an edit ends: keyboard focus back on the list, the cursor on the
   *  note when it is a row here. */
  private backToList(id: StashpadId): void {
    const h = this.host;
    if (this.shownKids(this.focusNode().id).some((n) => n.id === id)) this.cursorId = id;   // V1: a row shown
    h.focusRoot();
    this.paintCursor(true);
  }

  /** 0.623.0: start editing `id` (a row, or the note zoomed into). */
  async startEdit(id: StashpadId): Promise<void> {
    this.ensureTree();
    const session = this.bound;
    if (!session || !this.listShown || this.trashMode || id === ROOT_ID || !session.header(id)) return;
    // Set BEFORE beginEdit: its change notice redraws the tab at once, and
    // that draw (fresh box) or the next one (the same box kept) takes it.
    const ask = (): void => { this.focusEditBox = true; this.focusEditId = id; };
    if (session.editing?.id === id) { ask(); this.host.requestRender(); return; }
    ask();
    const r = await session.beginEdit(id, this.host.mintId());
    if (this.bound !== session) { this.focusEditBox = false; this.focusEditId = null; return; }
    if (!r.ok) {
      this.focusEditBox = false;
      this.focusEditId = null;
      notify(r.detail === "another note's edit has to be finished first"
        ? "Finish the other note's edit first (it was changed or deleted somewhere else)."
        : "This note couldn't be opened for editing.");
      return;
    }
    // When the draw already put the caret there, this keeps it (kept box,
    // focused); otherwise it puts it there now.
    if (this.composerTa?.ownerDocument.activeElement !== this.composerTa) ask();
    this.host.requestRender();
  }
  private focusEditBox = false;
  private focusEditId: StashpadId | null = null;

  /** 0.623.0: what Edit / Delete act on: the cursor row, else the note this
   *  tab is zoomed into (null at the folder's top level). */
  private targetId(): StashpadId | null {
    // 0.648.0 (blind review V1): the rows SHOWN (Find's matches), not every
    // child: a cursor left on a row Find hides acts on nothing.
    const kids = this.shownKids(this.focusNode().id);
    if (this.cursorId && kids.some((n) => n.id === this.cursorId)) return this.cursorId;
    // Fix review: while Find is filtering the list, only a row on screen is a
    // target. A redraw can drop the cursor when Find re-sorts its matches (a
    // changed note's verdict goes stale for a moment), and falling back to the
    // zoomed-in note then sent THAT note (and everything under it) to the trash.
    if (this.findQuery()) return null;
    const f = this.focusNode().id;
    return f === ROOT_ID ? null : f;
  }

  /** 0.625.0: true (and says so) while the Deleted notes screen is shown:
   *  the list's Edit / Delete don't act on it. */
  private refusedInTrash(): boolean {
    if (!this.trashMode) return false;
    notify("This is Deleted notes: use Restore or Delete forever, or go back to the notes.");
    return true;
  }

  /** Commands (main.ts call(): SECURE_METHOD_ROUTES). */
  cmdEdit(): void {
    if (this.refusedInTrash()) return;
    this.ensureTree();
    const id = this.targetId();
    if (!id) { notify("Pick a note to edit first (move the cursor to it, or open it)."); return; }
    void this.startEdit(id);
  }
  cmdEditZoomed(): void {
    if (this.refusedInTrash()) return;
    this.ensureTree();
    const f = this.focusNode().id;
    if (f === ROOT_ID) { notify("Open a note first: this edits the note you're in."); return; }
    void this.startEdit(f);
  }
  cmdDelete(): void {
    if (this.refusedInTrash()) return;
    this.ensureTree();
    const id = this.targetId();
    if (!id) { notify("Pick a note to delete first (move the cursor to it, or open it)."); return; }
    void this.deleteNotes([id]);
  }

  // ------------------------------------- 0.626.0 (step 4d): move and reorder
  // Each is a change of the note's sealed header (parent, position) through
  // session.changeHeaders: re-sealed with its body unchanged, one undo entry
  // (a kind, never a title). Positions come from secureReorderPositions over
  // the siblings AS SHOWN (the tree's order), so the note lands where it was
  // asked to.

  /** Structural changes from this tab run one after another (0.626.0 blind
   *  review: a second Mod+arrow pressed while one ran was dropped). Each
   *  works out its positions when its turn comes, from the order the list
   *  shows by then (a change redraws the tree before the next one starts). */
  private structChain: Promise<void> = Promise.resolve();

  /** What reorder / nest act on: the cursor row only (they move a row of the
   *  list on screen). */
  private cursorRow(): StashpadId | null {
    const kids = this.shownKids(this.focusNode().id);     // V1: as shown
    return this.cursorId && kids.some((n) => n.id === this.cursorId) ? this.cursorId : null;
  }

  /** 0.648.0 (blind review V5): the cursor row and the list it's in, as they
   *  are when a structural command is asked for (its change may wait its turn
   *  in structChain). */
  private askedRow(): { id: StashpadId | null; focus: StashpadId } {
    this.ensureTree();
    return { id: this.cursorRow(), focus: this.focusNode().id };
  }
  /** V5: `id` is still a row of list `focus`, and the tab still shows that
   *  list: else a queued change asked for there is dropped. */
  private stillShown(focus: StashpadId, id: StashpadId): boolean {
    return this.focusNode().id === focus && this.shownKids(focus).some((n) => n.id === id);
  }

  private entryOf(session: SecureSession, id: StashpadId, parent: StashpadId): SecureTreeEntry {
    const hd = session.header(id);
    return { id, parent, position: hd?.position, created: hd?.created ?? "" };
  }

  /** Queue one structural change (see structChain). When its turn comes it
   *  refuses on the Deleted notes screen or without an open list, and
   *  reports a failure (`failed`: what couldn't be done; 0.627.0: colour,
   *  task, tick and pin changes share the queue, so they run in order with
   *  moves). */
  private structural(run: (session: SecureSession) => Promise<void>, failed = "Couldn't move the note"): Promise<void> {
    // 0.648.0 (blind review V5): the session it was asked for, taken NOW: a
    // change queued behind a slow one never runs on another folder the tab
    // moved to meanwhile (the callers take their note the same way).
    const asked = this.bound;
    const next = this.structChain.then(async () => {
      if (this.refusedInTrash()) return;
      this.ensureTree();
      const session = this.bound;
      if (!session || session !== asked || !this.listShown || !session.isOpen || session.isLocking) return;
      if (session.editing?.stuck) { notify("First choose what to do with the edit that was changed or deleted somewhere else."); return; }
      try {
        await run(session);
      } catch (e) {
        notify(`${failed}: ${(e as Error).message}`);
      }
    });
    this.structChain = next.catch(() => { /* reported above */ });
    return next;
  }

  /** Put `id` under `parent` at `index` among its children as shown
   *  (default: last), and renumber them if needed. One undo entry. */
  private async moveNote(session: SecureSession, id: StashpadId, parent: StashpadId, index?: number): Promise<boolean> {
    const kids = this.host.tree.getChildren(parent).filter((n) => n.id !== id);
    const entries = kids.map((n) => this.entryOf(session, n.id, parent));
    const pos = secureReorderPositions(entries, id, index ?? entries.length, this.entryOf(session, id, parent));
    const changes = new Map<string, SecureHeaderPatch>(pos.map((p) => [p.id, { position: p.position }]));
    const cur = session.header(id);
    if (cur && (cur.parent || ROOT_ID) !== parent) changes.set(id, { ...(changes.get(id) ?? {}), parent });
    if (!changes.size) return false;
    await session.changeHeaders([...changes].map(([cid, patch]) => ({ id: cid, patch })), "Move note");
    return true;
  }

  /** Move the cursor row up / down / to the top / to the bottom of its list.
   *  0.627.0: among the notes that aren't pinned (pinned notes are drawn at
   *  the ends in the order they were pinned, so a position wouldn't move
   *  them; a pinned row says so instead). */
  reorder(dir: "up" | "down" | "top" | "bottom"): Promise<void> {
    // 0.648.0 (blind review V5): the row and the list it's in are the ones
    // when the key was pressed, not when the queued change gets its turn (a
    // cursor moved meanwhile, or another list opened, mustn't redirect it).
    const asked = this.askedRow();
    return this.structural(async (session) => {
      if (!asked.id) { notify("Put the cursor on a note first (arrow keys)."); return; }
      const id = asked.id;
      if (!this.stillShown(asked.focus, id)) return;
      if (securePinEdge(session.header(id))) { notify("A pinned note stays where it's pinned. Unpin it to move it."); return; }
      const parent = asked.focus;
      // In the tree's order (positions): the shown order minus the pinned rows
      // (0.628.0: and minus what Find hides; the note lands next to the row
      // it moved past, hidden notes keep their order: secureReorderAmong).
      const kids = this.shownKids(parent).filter((n) => !securePinEdge(session.header(n.id)));
      const i = kids.findIndex((n) => n.id === id);
      const last = kids.length - 1;
      const to = dir === "up" ? i - 1 : dir === "down" ? i + 1 : dir === "top" ? 0 : last;
      if (i < 0 || to < 0 || to > last || to === i) return;
      // Positions over ALL siblings (pinned ones too, in the tree's order), so
      // a renumbering never leaves a pinned note behind (blind review).
      const base = this.host.tree.getChildren(parent).map((n) => this.entryOf(session, n.id, parent));
      const pos = secureReorderAmong(base, kids.map((n) => n.id), id, to);
      if (!pos.length) return;
      await session.changeHeaders(pos.map((p) => ({ id: p.id, patch: { position: p.position } })), "Reorder note");
      if (this.bound === session) { this.cursorId = id; this.paintCursor(true); }
    });
  }

  /** Outdent: the cursor row (else the note zoomed into) moves up a level,
   *  just after the note it was in. */
  outdent(): Promise<void> {
    // 0.648.0 (blind review V5): the note (and the list shown) as they are
    // when it's asked for.
    const asked = this.askedRow();
    const target = this.targetId();
    return this.structural(async (session) => {
      const h = this.host;
      const id = target;
      if (!id) { notify("Put the cursor on a note first (arrow keys)."); return; }
      if (this.focusNode().id !== asked.focus || !session.header(id)) return;
      const parent = h.tree.get(id)?.parent ?? ROOT_ID;
      if (parent === ROOT_ID) { notify("That note is already at the top level."); return; }
      const grand = h.tree.get(parent)?.parent ?? ROOT_ID;
      const gk = h.tree.getChildren(grand).filter((n) => n.id !== id);
      const at = gk.findIndex((n) => n.id === parent);
      const kids = this.shownKids(this.focusNode().id).map((n) => n.id);
      const wasRow = asked.id === id;
      const ci = kids.indexOf(id);
      if (!(await this.moveNote(session, id, grand, at < 0 ? undefined : at + 1))) return;
      // A row that left this list: the cursor goes to its neighbour.
      if (this.bound === session && wasRow && grand !== this.focusNode().id) {
        this.cursorId = kids[ci + 1] ?? kids[ci - 1] ?? null;
        this.paintCursor(true);
      }
    });
  }

  /** Nest: the cursor row moves into the note just above / below it (last
   *  inside it). */
  nestIntoNeighbor(dir: "up" | "down"): Promise<void> {
    const asked = this.askedRow();                       // 0.648.0 (V5): as it was asked
    return this.structural(async (session) => {
      const h = this.host;
      const id = asked.id;
      if (!id) { notify("Put the cursor on a note first (arrow keys)."); return; }
      if (!this.stillShown(asked.focus, id)) return;
      const kids = this.shownKids(asked.focus);
      const i = kids.findIndex((n) => n.id === id);
      const into = kids[dir === "up" ? i - 1 : i + 1];
      if (!into) { notify(dir === "up" ? "No note above to move it into." : "No note below to move it into."); return; }
      if (!(await this.moveNote(session, id, into.id))) return;
      if (this.bound === session) { this.cursorId = into.id; this.paintCursor(true); }
    });
  }

  /** Move under…: pick the new parent (or the top level) from the folder's
   *  own notes. `only` (0.627.0: the note's menu), else the cursor row, else
   *  the note zoomed into. */
  openMovePicker(only?: StashpadId): void {
    if (this.refusedInTrash()) return;
    this.ensureTree();
    const h = this.host;
    const session = this.bound;
    if (!session || !this.listShown || !session.isOpen) return;
    const id = only !== undefined ? (session.header(only) ? only : null) : this.targetId();
    if (!id) { notify("Put the cursor on a note first (arrow keys), or open the note to move."); return; }
    const inside = new Set(secureSubtreeIds(buildSecureTree(session.headerList()), [id]));
    const name = this.folder.split("/").pop() || this.folder;
    const titleOf = (x: StashpadId): string => this.titleOf(session, { id: x });
    const targets: SecureMoveTarget[] = [{ id: ROOT_ID, title: `Top level of “${name}”`, where: "" }];
    for (const hd of session.headerList()) {
      if (inside.has(hd.id)) continue;
      const p = h.tree.get(hd.id)?.parent ?? ROOT_ID;
      targets.push({ id: hd.id, title: titleOf(hd.id), where: p === ROOT_ID ? "" : `in ${titleOf(p)}` });
    }
    const kids = this.shownKids(this.focusNode().id).map((n) => n.id);
    const wasRow = this.cursorRow() === id;
    new SecureMovePicker(h.app, session, targets, (to) => {
      void this.structural(async (s) => {
        if (s !== session) return;
        const cur = h.tree.get(id)?.parent ?? ROOT_ID;
        if (cur === to) { notify("It's already there."); return; }
        if (!(await this.moveNote(s, id, to))) return;
        if (this.bound === s && wasRow && to !== this.focusNode().id) {
          const ci = kids.indexOf(id);
          this.cursorId = kids[ci + 1] ?? kids[ci - 1] ?? null;
          this.paintCursor(true);
        }
      });
    }).open();
  }

  // ------------------------- 0.627.0 (step 4d): colour, task, tick, list pin
  // Header changes (fm keys and the `task` tag; src/secure-note-state.ts) on
  // ONE note: the one given (a menu, a tick box), else the cursor row, else
  // the note zoomed into. Worked out when the key is pressed, run in the
  // structural queue (in order with moves), one undo entry each, labelled
  // with a kind. No multi-select here (the secure list has none).

  /** The note a colour / task / tick / pin change is for (see above), or null
   *  (with a notice). Refuses on the Deleted notes screen. */
  private headerTarget(only?: StashpadId): StashpadId | null {
    if (this.refusedInTrash()) return null;
    this.ensureTree();
    const session = this.bound;
    if (!session || !this.listShown || !session.isOpen || session.isLocking) return null;
    const id = only !== undefined ? only : this.targetId();
    if (!id || id === ROOT_ID || !session.header(id)) {
      notify(only !== undefined ? "That note isn't in the folder any more." : "Pick a note first (move the cursor to it, or open it).");
      return null;
    }
    return id;
  }

  /** Run one header change for `id` in the queue: still there when its turn
   *  comes (else a notice), in the same session it was asked for. */
  private headerChange(id: StashpadId, failed: string, run: (s: SecureSession) => Promise<void>): Promise<void> {
    const asked = this.bound;
    return this.structural(async (s) => {
      if (s !== asked) return;
      if (!s.header(id)) { notify("That note isn't in the folder any more."); return; }
      await run(s);
    }, failed);
  }

  /** Set note color… (the same picker as the plain list; its saved colours
   *  are the plugin's custom palette). */
  cmdSetColor(only?: StashpadId): void {
    const id = this.headerTarget(only);
    const session = this.bound;
    if (!id || !session) return;
    const h = this.host;
    new ColorPickerModal(h.app, secureNoteColor(session.header(id)), h.palette(), (color, opts) => {
      this.passRedraws();
      void this.headerChange(id, "Couldn't change the color", async (s) => {
        await s.changeHeaders([{ id, patch: secureColorPatch(color) }], "Color change");
      });
      if (opts.addToPalette && isSecureColor(color)) void h.addPaletteColor(color.trim());
    }, (c) => h.removePaletteColor(c)).open();
  }

  // `want` (a tick box, a menu item): the state the person asked for, as the
  // screen showed it. Already so when the change runs: nothing is done. A
  // redraw can lag (one held for a composition in the composer), and toggling
  // from the note's state at run time would then flip it back (blind review).
  // Keys and palette commands toggle (no `want`).

  /** Mark as task / unmark (the `task` tag; an empty tick box). */
  toggleTask(only?: StashpadId, want?: boolean): Promise<void> {
    const id = this.headerTarget(only);
    if (!id) return Promise.resolve();
    return this.headerChange(id, "Couldn't change the note", async (s) => {
      const hd = s.header(id);
      const make = want ?? !secureIsTaskTagged(hd);
      if (make === secureIsTaskTagged(hd)) return;
      const n = await s.changeHeaders([{ id, patch: secureTaskPatch(hd, make) }], make ? "Mark as task" : "Unmark as task");
      if (n) notify(make ? "Marked as a task." : "No longer a task.");
    });
  }

  /** Tick / untick (Mod+Enter, X, a tick box). A note that isn't a task yet
   *  becomes one with a ticked box, as in the plain list. */
  toggleComplete(only?: StashpadId, want?: boolean): Promise<void> {
    const id = this.headerTarget(only);
    if (!id) return Promise.resolve();
    return this.headerChange(id, "Couldn't change the note", async (s) => {
      const on = want ?? !secureIsCompleted(s.header(id));
      if (on === secureIsCompleted(s.header(id))) return;
      await s.changeHeaders([{ id, patch: secureCompletePatch(on, new Date().toISOString()) }], on ? "Mark done" : "Mark not done");
    });
  }

  /** Pin to the top / bottom of its list, or unpin (same end again). The
   *  cursor stays on the note as it moves. `want`: pinned to `edge` or not. */
  toggleListPin(edge: SecurePinEdge, only?: StashpadId, want?: boolean): Promise<void> {
    const id = this.headerTarget(only);
    if (!id) return Promise.resolve();
    return this.headerChange(id, "Couldn't pin the note", async (s) => {
      if (want !== undefined && want === (securePinEdge(s.header(id)) === edge)) return;
      const { patch, pinned } = secureListPinPatch(s.header(id), edge, new Date().toISOString());
      const n = await s.changeHeaders([{ id, patch }], pinned ? (edge === "top" ? "Pin to top" : "Pin to bottom") : "Unpin");
      if (!n) return;
      notify(pinned ? `Pinned to the ${edge} of the list.` : "Unpinned.");
      if (this.bound === s && this.cursorId === id) this.paintCursor(true);
    });
  }

  // ------------------------------------------ 0.628.0 (step 4d): find, search
  // Find: a bar over the list that narrows it as you type (Sift: every word,
  // any order) over each note's title, tags and text. Titles and tags come
  // from the session's headers; the texts of the list on screen are read
  // (session.readBody: memory only, its byte-capped cache; the same as
  // scrolling down the list would) and give per-note verdicts, which the
  // rows and the keys both use (findMatches). The query lives only
  // here: never saved, no recent searches, no saved search, gone when the
  // folder locks, when the tab leaves the folder, and on Deleted notes. It
  // stays while you go in and out of notes (as the plain Find does).
  // Search (Mod+F; Mod+Alt+F inside the note zoomed into) opens a picker over
  // titles and tags that goes to the note picked.

  /** Find's text, or null when the bar is closed. */
  private findText: string | null = null;
  /** For `text` and one list (`parent`): each note's verdict (title, tags or
   *  TEXT matched) with the header it was worked out from. A note whose
   *  header has changed since (an edit, a move, a sync) is read again; the
   *  others are reused (review: every change re-read the whole list).
   *  `fresh` false: a change came in, so a read is due. */
  private findHits: { text: string; parent: StashpadId; verdicts: Map<StashpadId, { hd: SecureNoteHeader; ver: number; hit: boolean }>; fresh: boolean } | null = null;
  /** The bar, kept across redraws (so the caret and typing survive). */
  private findBar: { box: HTMLElement; input: HTMLInputElement; count: HTMLElement } | null = null;
  /** The box had focus when the screen was last emptied (and where the caret was). */
  private findFocus: { start: number | null; end: number | null } | null = null;
  private findDebounce: number | null = null;
  /** Bumped on every change of Find or of the folder, so a read under way is dropped. */
  private findGen = 0;

  /** The query (trimmed), or "" when Find is closed or empty. */
  private findQuery(): string {
    return (this.findText ?? "").trim();
  }

  /** Whether `id` matches `q`: the read's verdict while the note is as it was
   *  read, else its title and tags. Never the body cache (round 2 review: the
   *  read fills that cache as it goes, so the rows drawn before it and the
   *  keys / count after it disagreed, and the read's "anything changed?" test
   *  compared against the filled cache and never refreshed the rows). So
   *  this answer changes only when a header or version changes (a session
   *  change: full redraw) or the verdicts are replaced (readFindTexts:
   *  refreshList when any differs from what was drawn). */
  private findMatches(session: SecureSession, id: StashpadId, q: string): boolean {
    const hd = session.header(id);
    if (!hd) return false;
    const v = this.findHits && this.findHits.text === q ? this.findHits.verdicts.get(id) : undefined;
    if (v && v.hd === hd && v.ver === session.noteVersion(id)) return v.hit;
    return siftMatch(q, secureFindHaystack(hd));
  }

  /** Open Find (the box gets the caret), or close it. */
  toggleFind(): void {
    if (this.refusedInTrash()) return;
    if (!this.bound || !this.listShown) return;
    if (this.findText !== null) { this.closeFind(); return; }
    this.findText = "";
    this.findFocus = { start: 0, end: 0 };
    // The composer gives up the caret first, or the redraw would put it back
    // there after the Find box took it (round 2 review).
    const ta = this.composerTa;
    if (ta && ta.ownerDocument.activeElement === ta) ta.blur();
    this.host.requestRender();
  }

  /** Close Find: the full list again, the keys back on the list. */
  private closeFind(): void {
    this.dropFind();
    this.host.requestRender();
    this.host.focusRoot();
    this.paintCursor(true);
  }

  /** Forget Find (no redraw): the text, the matches, the bar. */
  private dropFind(): void {
    if (this.findDebounce !== null) { window.clearTimeout(this.findDebounce); this.findDebounce = null; }
    this.findGen++;
    this.findText = null;
    this.findHits = null;
    this.findFocus = null;
    if (this.findBar) {
      if (this.composingIn === this.findBar.input) this.composingIn = null;
      this.findBar.input.value = "";
      this.findBar.box.remove();
    }
    this.findBar = null;
  }

  /** Before the screen is emptied: did the Find box have the caret? */
  private captureFind(): void {
    const inp = this.findBar?.input;
    if (!inp || !inp.isConnected) return;
    if (inp.ownerDocument.activeElement === inp) this.findFocus = { start: inp.selectionStart, end: inp.selectionEnd };
  }

  private renderFindBar(wrap: HTMLElement, session: SecureSession, parent: StashpadId): void {
    let bar = this.findBar;
    if (bar && bar.box.ownerDocument !== wrap.ownerDocument) { bar.box.remove(); bar = this.findBar = null; }
    if (!bar) {
      const box = wrap.createDiv({ cls: "stashpad-secure-find" });
      setIcon(box.createSpan({ cls: "stashpad-secure-find-icon" }), "list-filter");
      const input = box.createEl("input", { cls: "stashpad-secure-find-input", attr: { type: "text", placeholder: "Find in this list…", spellcheck: "false", autocomplete: "off" } });
      input.setAttr("aria-label", "Find in this list");
      const count = box.createSpan({ cls: "stashpad-secure-find-count" });
      const clear = box.createEl("button", { cls: "clickable-icon stashpad-secure-find-clear" });
      setIcon(clear, "x");
      clear.setAttr("aria-label", "Clear Find, or close it when empty");
      input.value = this.findText ?? "";
      // An IME composition in the box holds full redraws (as in the composer);
      // typing itself only rebuilds the rows (refreshList).
      this.trackComposition(input);
      input.addEventListener("input", () => {
        if (this.findText === null) return;
        this.findText = input.value;
        this.findHits = null;
        this.findGen++;
        if (this.findDebounce !== null) window.clearTimeout(this.findDebounce);
        this.findDebounce = window.setTimeout(() => { this.flushFind(); }, 140);
      });
      clear.addEventListener("click", () => {
        if (input.value) {
          input.value = "";
          this.findText = "";
          this.findHits = null;
          this.findGen++;
          this.refreshList();
          input.focus({ preventScroll: true });
        } else {
          this.closeFind();
        }
      });
      bar = this.findBar = { box, input, count };
    }
    wrap.appendChild(bar.box);
    this.updateFindCount(parent);
    const f = this.findFocus;
    this.findFocus = null;
    if (f) {
      bar.input.focus({ preventScroll: true });
      const len = bar.input.value.length;
      bar.input.setSelectionRange(Math.min(f.start ?? len, len), Math.min(f.end ?? len, len));
    }
    this.scheduleFindRead(session, parent);
  }

  /** Find's count ("3 results"), from the rows `parent`'s list shows. */
  private updateFindCount(parent: StashpadId): void {
    const bar = this.findBar;
    if (!bar) return;
    const q = this.findQuery();
    const n = q ? this.shownKids(parent).length : 0;
    bar.count.setText(q ? (n === 0 ? "No results" : n === 1 ? "1 result" : `${n} results`) : "");
  }

  /** A read of the list's texts, when the query has text and the verdicts
   *  aren't for it (or a change came in). Starts after the current draw. */
  private scheduleFindRead(session: SecureSession, parent: StashpadId): void {
    const q = this.findQuery();
    const hits = this.findHits;
    if (!q || (hits && hits.text === q && hits.parent === parent && hits.fresh)) return;
    void this.readFindTexts(session, parent, q);
  }

  /** The debounced refresh after typing in the Find box: the rows only. */
  private flushFind(): void {
    if (this.findDebounce !== null) { window.clearTimeout(this.findDebounce); this.findDebounce = null; }
    if (this.findText === null || !this.bound) return;
    this.refreshList();
  }

  /** 0.628.0: rebuild just the list's rows and Find's count; the Find box,
   *  the composer and focus are left alone. A full redraw instead when the
   *  rows on screen aren't this list's any more. */
  private refreshList(): void {
    const h = this.host;
    const list = this.listEl, at = this.listFor, session = this.bound;
    if (!list || !list.isConnected || !at || !session || at.session !== session || !session.isOpen || session.isLocking
      || this.trashMode || !h.tree.isSecure) { h.requestRender(); return; }
    const focus = this.focusNode();
    if (focus.id !== at.focusId) { h.requestRender(); return; }
    this.fillList(list, at.folder, session, focus);
    this.updateFindCount(focus.id);
    this.scheduleFindRead(session, focus.id);
  }

  /** Read the texts of `parent`'s notes (memory only) and record which match
   *  `q`, reusing the verdicts of notes unchanged since; then refresh the
   *  rows when any verdict changed. Never inside a draw (it awaits first:
   *  review, a read with nothing to await redrew in the middle of one).
   *  Dropped when Find or the folder changed, Find closed, or the tab moved
   *  to another list. */
  private findReading: string | null = null;
  private async readFindTexts(session: SecureSession, parent: StashpadId, q: string): Promise<void> {
    const key = `${this.findGen}\u0000${parent}`;
    if (this.findReading === key) return;
    this.findReading = key;
    const gen = this.findGen;
    const live = (): boolean => this.findGen === gen && this.bound === session && session.isOpen && !session.isLocking
      && this.findQuery() === q && this.focusNode().id === parent;
    try {
      await Promise.resolve();
      if (!live()) return;
      const prev = this.findHits && this.findHits.text === q && this.findHits.parent === parent ? this.findHits.verdicts : null;
      const verdicts = new Map<StashpadId, { hd: SecureNoteHeader; ver: number; hit: boolean }>();
      let flipped = false;
      for (const n of this.host.tree.getChildren(parent)) {
        if (!live()) return;
        const hd = session.header(n.id);
        if (!hd) continue;
        const ver = session.noteVersion(n.id);
        const old = prev?.get(n.id);
        let hit: boolean;
        if (old && old.hd === hd && old.ver === ver) hit = old.hit;
        else if (siftMatch(q, secureFindHaystack(hd))) hit = true;
        else {
          const r = await session.readBody(n.id);
          if (!live()) return;
          hit = r.ok && siftMatch(q, secureFindHaystack(hd, r.value));
        }
        verdicts.set(n.id, { hd, ver, hit });
        if (hit !== this.findMatches(session, n.id, q)) flipped = true;
      }
      if (!live()) return;
      this.findHits = { text: q, parent, verdicts, fresh: true };
      if (flipped) this.refreshList();
    } finally {
      if (this.findReading === key) this.findReading = null;
    }
  }

  /** Search: pick a note by title or tag, from the whole folder ("folder")
   *  or from inside the note zoomed into ("here"; the whole folder at the
   *  top level), and go to it. */
  openFindPicker(scope: "folder" | "here"): void {
    if (this.refusedInTrash()) return;
    this.ensureTree();
    const h = this.host;
    const session = this.bound;
    if (!session || !this.listShown || !session.isOpen || session.isLocking) return;
    const zoom = this.focusNode().id;
    const within = scope === "here" && zoom !== ROOT_ID
      ? new Set(secureSubtreeIds(buildSecureTree(session.headerList()), [zoom]).filter((x) => x !== zoom))
      : null;
    const titleOf = (x: StashpadId): string => this.titleOf(session, { id: x });
    const targets: SecureMoveTarget[] = [];
    for (const hd of session.headerList()) {
      if (within && !within.has(hd.id)) continue;
      const p = h.tree.get(hd.id)?.parent ?? ROOT_ID;
      targets.push({
        id: hd.id, title: titleOf(hd.id), where: p === ROOT_ID ? "" : `in ${titleOf(p)}`,
        extra: secureNoteTags(hd).map((t) => `#${t}`).join(" "),
      });
    }
    const placeholder = within ? "Search inside this note… (type a title or #tag)" : "Search this secure folder… (type a title or #tag)";
    new SecureMovePicker(h.app, session, targets, (id) => { this.goToNote(session, id); }, placeholder).open();
  }

  /** Show `id` in its list, the cursor on it. Find closes when it would hide it. */
  private goToNote(session: SecureSession, id: StashpadId): void {
    if (this.bound !== session || !session.isOpen || !session.header(id)) return;
    if (this.findQuery() && !this.findMatches(session, id, this.findQuery())) this.dropFind();
    const parent = this.host.tree.get(id)?.parent ?? ROOT_ID;
    this.cursorId = id;
    this.host.setFocus(parent);
    this.host.focusRoot();
    this.paintCursor(true);
  }

  /** 0.623.0: undo / redo the folder's newest change. The notice names what
   *  kind of change it was, never the note (the notification history is
   *  saved to disk).
   *  0.627.0 (blind review): in the tab's structural queue, behind the
   *  changes already asked for (Mod+Down, then X, then Mod+Z undid the move
   *  while the queued tick landed after it and stayed). The session asked
   *  for is taken now. */
  undoRedo(which: "undo" | "redo", session: SecureSession | null = this.bound, expect?: SecureHistoryEntry | null): Promise<void> {
    // The edit open when it was asked for (the bar's Undo during an edit ends
    // and undoes that edit, as before). One begun while it waited is not
    // what was meant (review round 2).
    const editAtCall = session?.editing ?? null;
    const next = this.structChain.then(() => this.undoRedoNow(which, session, expect, editAtCall));
    this.structChain = next.catch(() => { /* reported in undoRedoNow */ });
    return next;
  }
  /** `expect`: a notice's Undo, for that one change only. Checked again when
   *  its turn comes: a change queued before it may have landed since. */
  private async undoRedoNow(which: "undo" | "redo", session: SecureSession | null, expect?: SecureHistoryEntry | null, editAtCall: SecureEdit | null = null): Promise<void> {
    this.ensureTree();
    if (!session || !session.isOpen || session.isLocking) { notify(which === "undo" ? "Nothing to undo." : "Nothing to redo."); return; }
    if (session.editing?.stuck) { notify("First choose what to do with the edit that was changed or deleted somewhere else."); return; }
    if (session.editing && session.editing !== editAtCall) { notify(`Finish the edit first (Done), then ${which}.`); return; }
    if (expect !== undefined && session.history.top !== expect) { notify("That change can't be undone from here any more."); return; }
    try {
      const label = which === "undo" ? await session.undo() : await session.redo();
      if (label) notify(`${which === "undo" ? "Undid" : "Redid"}: ${label}`);
      else notify(which === "undo" ? "Nothing to undo." : "Nothing to redo.");
    } catch (e) {
      notify(`Couldn't ${which}: ${(e as Error).message}`);
    }
  }

  /** 0.623.0 (step 4c): delete notes and everything inside them into the
   *  folder's encrypted trash (still sealed). A note with notes inside asks
   *  first. Afterwards the cursor moves to a neighbour, and a tab zoomed into
   *  a deleted note goes up to the nearest note still there. The notice
   *  carries a count and an Undo button, never a title. */
  async deleteNotes(ids: StashpadId[]): Promise<void> {
    this.ensureTree();
    const h = this.host;
    const session = this.bound;
    if (!session || !this.listShown || this.trashMode || !ids.length) return;
    const roots = ids.filter((id) => id !== ROOT_ID && !!session.header(id));
    if (!roots.length) return;
    const seen = new Set<StashpadId>();
    const count = (id: StashpadId): number => {
      if (seen.has(id)) return 0;
      seen.add(id);
      return 1 + h.tree.getChildren(id).reduce((n, c) => n + count(c.id), 0);
    };
    const total = roots.reduce((n, id) => n + count(id), 0);
    if (total > roots.length && !(await confirmSecureDelete(h.app, total))) return;
    if (this.bound !== session || !session.isOpen) return;
    this.ensureTree();                                  // 0.623.16: the dialog may have been open a while
    // Where to land afterwards, worked out before the tree changes: the
    // zoomed note, then its ancestors, then the top level.
    const zoomChain = [...h.tree.pathTo(h.getFocus()).map((n) => n.id).reverse(), ROOT_ID];
    const childrenBefore = new Map(zoomChain.map((x) => [x, this.shownKids(x).map((n) => n.id)]));
    const kids = this.shownKids(this.focusNode().id).map((n) => n.id);
    // Taken now: the delete's own redraw drops a cursor whose row is gone
    // before the fix-up below runs (live test).
    const cursorBefore = this.cursorId;
    const at = cursorBefore ? kids.indexOf(cursorBefore) : -1;
    /** The first note still there after `i` in `list`, else the one before. */
    const neighbour = (list: StashpadId[], i: number, gone: Set<StashpadId>): StashpadId | null =>
      list.slice(i + 1).find((x) => !gone.has(x)) ?? list.slice(0, Math.max(0, i)).reverse().find((x) => !gone.has(x)) ?? null;
    let moved: { id: string }[];
    // The delete's own undo entry, handed back by the session (reading
    // history.top afterwards could pick up another tab's newer change).
    let entry: SecureHistoryEntry | null = null;
    try {
      moved = await session.trashNotes(roots, (e) => { entry = e; });
    } catch (e) {
      notify(`Couldn't delete: ${(e as Error).message}`);
      return;
    }
    if (!moved.length) return;
    const gone = new Set(moved.map((m) => m.id));
    if (this.bound === session) {
      if (cursorBefore && gone.has(cursorBefore) && (!this.cursorId || this.cursorId === cursorBefore)) this.cursorId = neighbour(kids, at, gone);
      const li = zoomChain.findIndex((x) => x === ROOT_ID || (!gone.has(x) && !!h.tree.get(x)));
      const land = li >= 0 ? zoomChain[li] : ROOT_ID;
      if (land !== h.getFocus()) {
        // The tab was inside a deleted note: it goes up to `land`, the cursor
        // on the neighbour of the deleted note that held it.
        const sibs = childrenBefore.get(land) ?? [];
        this.cursorId = li > 0 ? neighbour(sibs, sibs.indexOf(zoomChain[li - 1]), gone) : null;
        h.setFocus(land);
      } else {
        h.requestRender();
      }
    }
    notify(moved.length === 1 ? "Deleted 1 note." : `Deleted ${moved.length} notes.`, {
      actions: [{
        label: "Undo",
        onClick: () => {
          // Only this delete: if something else was done since, Undo here
          // would undo that instead.
          if (!session.isOpen || session.isLocking || !entry || session.history.top !== entry) {
            notify("That delete can't be undone from here any more.");
            return;
          }
          // An edit in progress would become the newest change the moment
          // undo ends it, and that is what would be undone (blind review).
          if (session.editing) { notify("Finish the edit first (Done), then undo the delete."); return; }
          void this.undoRedo("undo", session, entry);
        },
      }],
    });
  }

  private composerInput: MarkdownInput | null = null;
  /** The composer box currently on screen, and the session it writes to. */
  private composerBox: HTMLElement | null = null;
  private composerTa: HTMLTextAreaElement | null = null;
  /** 0.717.0: the box and the list on screen, for the view's rule about which
   *  taps close the phone keyboard (StashpadView.onOpen). */
  get composerField(): HTMLTextAreaElement | null { return this.composerTa; }
  get listField(): HTMLElement | null { return this.listEl; }
  private composerSession: SecureSession | null = null;
  /** What the box is for: `new:<zoom id>` or `edit:<note id>`. */
  private composerKey = "";
  /** The box from before the screen was emptied, put back by the next draw
   *  when it is for the same thing (renderComposer). */
  private kept: {
    box: HTMLElement; ta: HTMLTextAreaElement; md: MarkdownInput; session: SecureSession; key: string;
    value: string; start: number; end: number; focused: boolean;
  } | null = null;
  /** Called before the screen is emptied: keep the composer box (its text,
   *  and its caret if it has focus). */
  private captureComposer(): void {
    const box = this.composerBox, ta = this.composerTa, md = this.composerInput, session = this.composerSession;
    const key = this.composerKey;
    this.composerBox = null;
    this.composerTa = null;
    this.composerInput = null;
    this.composerSession = null;
    this.composerKey = "";
    this.dropKept();
    if (!box || !ta || !md || !session) return;
    if (!ta.isConnected) { md.detach(); return; }
    // activeElement, not focus/blur events: a window in the background never
    // fires those, but its activeElement is still the box (live test).
    const focused = ta.ownerDocument.activeElement === ta;
    this.kept = { box, ta, md, session, key, value: ta.value, start: ta.selectionStart, end: ta.selectionEnd, focused };
  }
  private dropKept(): void {
    this.kept?.md.detach();
    this.kept = null;
  }

  private titleOf(session: SecureSession, node: { id: StashpadId }): string {
    return session.header(node.id)?.title?.trim() || "Untitled";
  }

  /** Decrypt `node`'s body (memory only) and render it into `el`. Only its
   *  id is used (0.623.16: the lazy loader passes just the row's id, so a
   *  tree rebuilt for another folder meanwhile can't leave rows unfilled). */
  private fillBody(el: HTMLElement, folder: string, session: SecureSession, node: { id: StashpadId }, into?: Component): void {
    const comp = into ?? this.renderComp;
    if (!comp) return;
    const cached = session.bodies.get(node.id);
    /** Not listed as attached: the saved copies of the pictures shown in the text. */
    const hideCopies = (urls: string[]): void => hideShownCopies(el.parentElement?.querySelector<HTMLElement>(":scope > .stashpad-secure-files") ?? null,
      session.header(node.id)?.files ?? [], new Set(urls));
    const paint = (body: string): void => {
      // Only into this render's screen (a newer render unloaded `comp`; 0.628.0:
      // or the rows were rebuilt, unloading their component).
      if (!el.isConnected || (comp !== this.renderComp && comp !== this.listComp)) return;
      el.empty();
      // 0.714.0 (RL-19): showing a note downloads no picture (secure-web-pictures.ts).
      const pictures: WebPicture[] = [], web = this.webPicturesOf(session);
      const drawn = withoutWeb(() => renderWithCovers(this.host.app, body, el, this.host.homePath(folder), comp,
        () => { placeWebPictures(el, pictures, (p) => web.draw(node.id, p, el.ownerDocument)); drawMath(el); }), pictures);
      if (!drawn) el.createDiv({ cls: "stashpad-secure-plain-body", text: body }); // never drawn in a way that could fetch
      hideCopies(pictures.map((p) => p.url));
    };
    if (cached) { paint(cached.text); return; }
    if (!el.hasChildNodes()) el.setText(this.titleOf(session, node));
    void session.readBody(node.id).then((r) => {
      if (r.ok) paint(r.value);
      else if (el.isConnected) { el.empty(); el.createSpan({ cls: "stashpad-secure-unreadable", text: "This note couldn't be opened." }); hideCopies([]); }
    });
  }
}
