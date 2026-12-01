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
import { Component, MarkdownRenderer, Modal, Platform, getLinkpath, setIcon, type App } from "obsidian";
import type { SecureSession, SecureProblem, SecureEdit } from "./secure-session";
import type { SecureHistoryEntry } from "./secure-history";
import { MarkdownInput } from "./markdown-input";
import type { CommandBindingMap } from "./settings";
import { matchBinding } from "./view-keys";
import { notify } from "./notify";
import { isSecureNoteId, type SecureNoteHeader } from "./secure-note-format";
import { nextSecurePosition, secureTitleFromBody } from "./secure-tree";
import type { TreeIndex } from "./tree-index";
import { ROOT_ID, type StashpadId, type TreeNode } from "./types";

/** What the secure screen needs from its tab. */
export interface SecureViewHost {
  app: App;
  root: HTMLElement;
  tree: TreeIndex;
  getFocus(): StashpadId;
  setFocus(id: StashpadId): void;
  requestRender(): void;
  /** Plugin calls. */
  sessionFor(folder: string): SecureSession | null;
  open(folder: string, prompt: boolean, onProgress: () => void): Promise<SecureSession | null>;
  lock(folder: string): Promise<void>;
  /** This run: locked by the person (Lock button / command / idle). */
  isLockedHere(folder: string): boolean;
  setLockedHere(folder: string, locked: boolean): void;
  /** The Home note's path (MarkdownRenderer resolves links against it). */
  homePath(folder: string): string;
  /** A fresh note id (the plugin's, unique across the vault's notes). */
  mintId(): string;
  /** Put keyboard focus on the tab itself (the list). */
  focusRoot(): void;
  /** The folder's tab was used (the idle lock counts from here). False when
   *  it had already been idle past the limit, so it locked instead. */
  markUsed(folder: string): boolean;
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
  constructor(app: App, private folderName: string, private problems: SecureProblem[]) { super(app); }
  onOpen(): void {
    this.titleEl.setText(`Notes in “${this.folderName}” that couldn't be opened`);
    const p = this.contentEl.createEl("p", { cls: "setting-item-description" });
    p.setText("These files are in the secure folder, but they couldn't be opened. They are left exactly as they are.");
    const list = this.contentEl.createEl("ul", { cls: "stashpad-secure-problems-list" });
    for (const x of this.problems) {
      const li = list.createEl("li");
      li.createEl("code", { text: x.path.split("/").pop() ?? x.path });
      li.appendText(` — ${problemReason(x)}`);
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
    this.captureComposer();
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
    if (!session?.isOpen || h.isLockedHere(folder)) { this.dropKept(); this.dropParked(); }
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
    this.renderList(root, folder, name, session);
  }

  /** The tab left the folder, or closed: let go of the session, the tree,
   *  the rendered bodies and any open in flight. */
  detach(): void {
    this.observer?.disconnect();
    this.observer = null;
    this.renderComp?.unload();
    this.renderComp = null;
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
    this.unbind();
    this.opening = null;                               // its result is ignored (see startOpen)
    this.needsUnlock = false;
    this.folder = "";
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
    box.createDiv({
      cls: "stashpad-zerostate-body",
      text: this.needsUnlock && !this.host.isLockedHere(folder)
        ? "This device's keychain doesn't have its key. Unlock it with the folder's password or recovery key."
        : "Its notes are encrypted. Unlock it to see them.",
    });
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
      const embed = el.closest<HTMLElement>(".internal-embed");
      if (embed) {
        const src = embed.getAttribute("src") ?? "";
        if (!src || !exists(src)) { block(); missing(); }
        return;                                         // an existing embed keeps its own behaviour
      }
      const a = el.closest<HTMLAnchorElement>("a.internal-link");
      if (!a) return;
      block();
      const target = a.dataset.href ?? a.getAttribute("href") ?? "";
      if (!target) return;
      if (!exists(target)) { missing(); return; }
      void h.app.workspace.openLinkText(target, h.homePath(folder), true);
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
    const lockBtn = tools.createEl("button", { cls: "stashpad-secure-lock", text: "Lock" });
    lockBtn.setAttr("aria-label", `Lock “${name}”`);
    lockBtn.addEventListener("click", () => {
      lockBtn.disabled = true;
      h.setLockedHere(folder, true);
      void h.lock(folder).then(() => h.requestRender());
    });

    const problems = session.problems();
    if (problems.length) {
      const line = wrap.createDiv({ cls: "stashpad-secure-problems" });
      line.createSpan({ text: problems.length === 1 ? "1 note couldn't be opened." : `${problems.length} notes couldn't be opened.` });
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
      this.fillBody(heading.createDiv({ cls: "stashpad-secure-heading-body" }), folder, session, focus);
      // 0.623.0: Edit and Delete for the note zoomed into (on a phone, the
      // only way to them: there are no keys).
      const ha = heading.createDiv({ cls: "stashpad-secure-heading-actions" });
      const editBtn = ha.createEl("button", { cls: "stashpad-secure-heading-edit", text: "Edit" });
      setIcon(editBtn.createSpan({ cls: "stashpad-secure-btn-icon" }), "pencil");
      editBtn.prepend(editBtn.lastChild as Node);
      editBtn.addEventListener("click", () => { void this.startEdit(focus.id); });
      const delBtn = ha.createEl("button", { cls: "stashpad-secure-heading-delete", text: "Delete" });
      setIcon(delBtn.createSpan({ cls: "stashpad-secure-btn-icon" }), "trash-2");
      delBtn.prepend(delBtn.lastChild as Node);
      delBtn.addEventListener("click", () => { void this.deleteNotes([focus.id]); });
    }

    const list = wrap.createDiv({ cls: "stashpad-secure-list" });
    const kids = h.tree.getChildren(focus.id);
    this.renderComposer(wrap, session, focus);
    if (!kids.length) {
      list.createDiv({
        cls: "stashpad-secure-empty",
        text: focus.id === ROOT_ID ? "No notes in this secure folder yet." : "No notes under this one yet.",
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
        if (id && text && session.header(id)) this.fillBody(text, folder, session, { id });
      }
    }, { root: null, rootMargin: "200px 0px" });
    kids.forEach((node, i) => {
      const row = list.createDiv({ cls: "stashpad-note stashpad-secure-row" });
      row.dataset.id = node.id;
      row.toggleClass("is-editing", session.editing?.id === node.id);
      const text = row.createDiv({ cls: "stashpad-note-text" });
      text.setText(this.titleOf(session, node));
      if (node.children.length) {
        const more = row.createDiv({ cls: "stashpad-secure-children" });
        more.setText(node.children.length === 1 ? "1 note inside ›" : `${node.children.length} notes inside ›`);
      }
      row.addEventListener("click", (e) => {
        // Links inside the rendered body keep working.
        if ((e.target as HTMLElement).closest("a")) return;
        h.setFocus(node.id);
      });
      // The first screenful decrypts at once; the rest as they scroll into
      // view. (The observer's first report waits for a paint, which Obsidian
      // holds back while its window is in the background.)
      if (i < SecureListView.EAGER_ROWS) this.fillBody(text, folder, session, node);
      else this.observer?.observe(row);
    });
    if (this.cursorId && !kids.some((n) => n.id === this.cursorId)) this.cursorId = null;
    this.paintCursor(false);
  }
  private static readonly EAGER_ROWS = 40;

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
    this.ensureTree();
    const t = e.target as HTMLElement | null;
    const plain = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    const box = this.composerTa;
    if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.isContentEditable)) {
      if (box && t === box && ((plain && e.key === "Escape") || matchBinding(e, b.focusList))) {
        box.blur();
        h.focusRoot();
        if (!this.cursorId) this.cursorId = h.tree.getChildren(this.focusNode().id)[0]?.id ?? null;
        this.paintCursor(true);
        return true;
      }
      return false;
    }
    const focus = this.focusNode();
    const kids = h.tree.getChildren(focus.id).map((n) => n.id);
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
    // Escape on a button (Lock, Details, Send): back to the list.
    if (plain && e.key === "Escape") { if (t && t !== h.root) h.focusRoot(); return true; }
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
   *  through plain-file paths). Unsent text lives in session.draft only
   *  (memory, cleared on lock: Q7-A), never in the synced composer drafts.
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
  private composingIn: HTMLTextAreaElement | null = null;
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
    if (!ta || folder !== this.folder || !this.listShown || ta !== this.composerTa) return false;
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

  /** Follow IME compositions in a composer box (see render). */
  private trackComposition(ta: HTMLTextAreaElement): void {
    this.watchPresses(ta.ownerDocument);
    const end = (): void => { if (this.composingIn === ta) this.releaseComposition(ta.ownerDocument); };
    ta.addEventListener("compositionstart", () => { this.composingIn = ta; });
    ta.addEventListener("compositionend", end);
    ta.addEventListener("blur", end);
    // A key pressed with no composition running: one ended without its event.
    ta.addEventListener("keydown", (e) => { if (!e.isComposing) end(); });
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

  /** Files pasted or dropped into a secure box are refused (they would be
   *  saved as plain attachments). */
  private refuseFilesIn(ta: HTMLTextAreaElement): void {
    const refuseFiles = (dt: DataTransfer | null, e: Event): void => {
      if (!dt || !Array.from(dt.types).includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      notify("Files can't be added to a secure folder yet. Only text.");
    };
    ta.addEventListener("paste", (e) => refuseFiles(e.clipboardData, e));
    ta.addEventListener("drop", (e) => refuseFiles(e.dataTransfer, e));
    ta.addEventListener("dragover", (e) => { if (e.dataTransfer && Array.from(e.dataTransfer.types).includes("Files")) e.preventDefault(); });
  }

  private buildNewComposer(wrap: HTMLElement, session: SecureSession, focus: TreeNode, key: string): HTMLTextAreaElement {
    const h = this.host;
    const box = wrap.createDiv({ cls: "stashpad-secure-composer" });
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
    const send = box.createEl("button", { text: "Send", cls: "mod-cta stashpad-secure-send" });
    const md = new MarkdownInput(h.app, ta, { insertsNewline: (e) => e.shiftKey || Platform.isMobile });
    md.attach();
    this.setLive(box, ta, md, session, key);
    // session.draft is the folder's last typed text, for a box drawn fresh. A
    // box redrawn in place keeps ITS OWN text (captureComposer): two tabs on
    // one folder each keep theirs (blind review: one send wiped the other).
    ta.addEventListener("input", () => { session.draft = ta.value; });
    this.refuseFilesIn(ta);
    this.trackComposition(ta);
    let sending = false;
    const submit = async (): Promise<void> => {
      const text = ta.value;
      const body = text.replace(/\s+$/, "");
      if (!body.trim() || sending) return;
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
        const header: SecureNoteHeader = {
          v: 1, id, parent: focus.id, created: new Date().toISOString(),
          title: secureTitleFromBody(body), tags: [], links: [], attachments: [], fm: {},
          ...(position !== undefined ? { position } : {}),
        };
        await session.saveNote({ header, body });
      } catch (e) {
        // Locked meanwhile: the lock dropped the draft on purpose (Q7-A).
        if (session.isLocking) {
          notify("Couldn't save the note: the secure folder was locked.");
        } else {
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
    send.addEventListener("click", () => { void submit(); });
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
    const cancel = actions.createEl("button", { text: "Cancel", cls: "stashpad-secure-edit-cancel" });
    const done = actions.createEl("button", { text: "Done", cls: "mod-cta stashpad-secure-edit-done" });
    const ta = box.createEl("textarea", { cls: "stashpad-secure-input" });
    ta.rows = 4;
    ta.placeholder = "The note's text…";
    ta.value = edit.text;
    ta.setAttr("aria-label", "Edit the note");
    const md = new MarkdownInput(h.app, ta, { insertsNewline: (e) => e.shiftKey || Platform.isMobile });
    md.attach();
    this.setLive(box, ta, md, session, key);
    const mine = (): SecureEdit | null => (session.editing?.id === id ? session.editing : null);
    // Blank text isn't saved (a note is never emptied by accident): Done asks
    // for some text or a delete instead.
    ta.addEventListener("input", () => { if (mine() && ta.value.trim()) session.stageEdit(ta.value, ta); });
    this.refuseFilesIn(ta);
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
        ? "This note was deleted somewhere else while you were editing it."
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
    if (h.tree.getChildren(this.focusNode().id).some((n) => n.id === id)) this.cursorId = id;
    h.focusRoot();
    this.paintCursor(true);
  }

  /** 0.623.0: start editing `id` (a row, or the note zoomed into). */
  async startEdit(id: StashpadId): Promise<void> {
    this.ensureTree();
    const session = this.bound;
    if (!session || !this.listShown || id === ROOT_ID || !session.header(id)) return;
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
    const kids = this.host.tree.getChildren(this.focusNode().id);
    if (this.cursorId && kids.some((n) => n.id === this.cursorId)) return this.cursorId;
    const f = this.focusNode().id;
    return f === ROOT_ID ? null : f;
  }

  /** Commands (main.ts call(): SECURE_METHOD_ROUTES). */
  cmdEdit(): void {
    this.ensureTree();
    const id = this.targetId();
    if (!id) { notify("Pick a note to edit first (move the cursor to it, or open it)."); return; }
    void this.startEdit(id);
  }
  cmdEditZoomed(): void {
    this.ensureTree();
    const f = this.focusNode().id;
    if (f === ROOT_ID) { notify("Open a note first: this edits the note you're in."); return; }
    void this.startEdit(f);
  }
  cmdDelete(): void {
    this.ensureTree();
    const id = this.targetId();
    if (!id) { notify("Pick a note to delete first (move the cursor to it, or open it)."); return; }
    void this.deleteNotes([id]);
  }

  /** 0.623.0: undo / redo the folder's newest change. The notice names what
   *  kind of change it was, never the note (the notification history is
   *  saved to disk). */
  async undoRedo(which: "undo" | "redo", session: SecureSession | null = this.bound): Promise<void> {
    this.ensureTree();
    if (!session || !session.isOpen || session.isLocking) { notify(which === "undo" ? "Nothing to undo." : "Nothing to redo."); return; }
    if (session.editing?.stuck) { notify("First choose what to do with the edit that was changed or deleted somewhere else."); return; }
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
    if (!session || !this.listShown || !ids.length) return;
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
    const childrenBefore = new Map(zoomChain.map((x) => [x, h.tree.getChildren(x).map((n) => n.id)]));
    const kids = h.tree.getChildren(this.focusNode().id).map((n) => n.id);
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
          void this.undoRedo("undo", session);
        },
      }],
    });
  }

  private composerInput: MarkdownInput | null = null;
  /** The composer box currently on screen, and the session it writes to. */
  private composerBox: HTMLElement | null = null;
  private composerTa: HTMLTextAreaElement | null = null;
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
  private fillBody(el: HTMLElement, folder: string, session: SecureSession, node: { id: StashpadId }): void {
    const comp = this.renderComp;
    if (!comp) return;
    const cached = session.bodies.get(node.id);
    const paint = (body: string): void => {
      // Only into this render's screen (a newer render unloaded `comp`).
      if (!el.isConnected || comp !== this.renderComp) return;
      el.empty();
      void MarkdownRenderer.render(this.host.app, body, el, this.host.homePath(folder), comp);
    };
    if (cached) { paint(cached.text); return; }
    if (!el.hasChildNodes()) el.setText(this.titleOf(session, node));
    void session.readBody(node.id).then((r) => {
      if (r.ok) paint(r.value);
      else if (el.isConnected) { el.empty(); el.createSpan({ cls: "stashpad-secure-unreadable", text: "This note couldn't be opened." }); }
    });
  }
}
