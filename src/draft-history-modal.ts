/** 0.721.0: the Draft history window (draft-history.ts). The only place its
 *  entries are ever shown. */
import { type App, Modal, moment, Setting, TFolder } from "obsidian";
import type { HistoryItem, HistoryLocked } from "./draft-history";
import type StashpadPlugin from "./main";
import { ConfirmModal } from "./modals";
import { notify } from "./notify";
import { siftMatch } from "./types";

const nameOf = (f: string): string => f.split("/").pop() || f || "Vault";
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export class DraftHistoryModal extends Modal {
  private items: HistoryItem[] = [];
  private locked: HistoryLocked[] = [];
  private query = "";
  private closed = false;
  /** Secure folders whose key this window opened: locked again when it closes,
   *  unless the folder itself was opened meanwhile. */
  private opened = new Set<string>();
  constructor(app: App, private plugin: StashpadPlugin) { super(app); }

  /** The windows open now, for `keysClosing`. */
  private static open_ = new Set<DraftHistoryModal>();
  /** A key is about to be dropped: what it opened leaves the screen, and what's
   *  still readable is listed again once it's gone. */
  static keysClosing(): void {
    for (const w of DraftHistoryModal.open_) {
      w.items = w.items.filter((i) => !i.locked);
      w.render();
      window.setTimeout(() => { if (!w.closed) void w.reload(); }, 0);
    }
  }

  onOpen(): void {
    DraftHistoryModal.open_.add(this);
    this.titleEl.setText("Draft history");
    this.modalEl.addClass("stashpad-drafts-modal");
    this.contentEl.createDiv({ cls: "stashpad-drafts-help", text: "Loading…" });
    void this.reload();
  }
  onClose(): void {
    this.closed = true;
    DraftHistoryModal.open_.delete(this);
    this.items = [];
    this.contentEl.empty();
    for (const f of this.opened) this.plugin.lockKeyIfNoSession(f);
  }
  private async reload(): Promise<void> {
    const h = this.plugin.draftHistory;
    await this.plugin.encryption.whenKeysReady().catch(() => { /* listed as locked */ });
    try { ({ items: this.items, locked: this.locked } = await h.list()); }
    catch (e) {
      if (this.closed) return;
      this.contentEl.empty();
      this.contentEl.createDiv({ cls: "stashpad-drafts-empty", text: `The draft history couldn't be read: ${(e as Error).message}` });
      return;
    }
    if (!this.closed) this.render();
  }

  private render(): void {
    const c = this.contentEl;
    c.empty();
    const days = this.plugin.settings.draftHistoryDays;
    c.createDiv({ cls: "stashpad-drafts-help", text: `Text you typed in a composer on this device and didn't send, newest first, kept for ${plural(days, "day", "days")}. Nothing here comes back by itself. Entries of folders with a password are encrypted with that folder's key.` });
    if (this.plugin.settings.draftHistory === false) c.createDiv({ cls: "stashpad-drafts-help", text: "Draft history is off, so nothing new is added. Turn it on in Settings → Stashpad." });
    if (!this.items.length && !this.locked.length) { c.createDiv({ cls: "stashpad-drafts-empty", text: "Nothing in the history yet." }); return; }
    if (this.items.length > 5) {
      const search = c.createEl("input", { cls: "stashpad-drafts-search", attr: { type: "search", placeholder: "Search the history", "aria-label": "Search the history" } });
      search.value = this.query;
      search.addEventListener("input", () => { this.query = search.value; this.fill(list); });
    }
    for (const l of this.locked) this.renderLocked(c, l);
    const list = c.createDiv({ cls: "stashpad-drafts-history" });
    this.fill(list);
    new Setting(c).addButton((b) => b.setButtonText("Clear history…").onClick(() => {
      confirmClearHistory(this.app, this.plugin, () => { if (!this.closed) void this.reload(); });
    }));
  }

  private fill(list: HTMLElement): void {
    list.empty();
    const shown = this.items.filter((i) => siftMatch(this.query, `${i.text} ${i.folder}`));
    if (!shown.length && this.items.length) list.createDiv({ cls: "stashpad-drafts-empty", text: "No entries match." });
    // Two folders can share a name: those show their whole path.
    const shared = (f: string): boolean => this.items.some((i) => i.folder !== f && nameOf(i.folder) === nameOf(f));
    for (const i of shown) this.renderItem(list, i, shared(i.folder) ? i.folder : nameOf(i.folder));
  }

  private renderItem(list: HTMLElement, i: HistoryItem, where: string): void {
    const row = list.createDiv({ cls: "stashpad-drafts-row" });
    const ago = (moment as unknown as (ms: number) => { fromNow: () => string })(i.saved).fromNow();
    row.createDiv({ cls: "stashpad-drafts-meta" }).createSpan({ text: [where, ago, ...(i.locked ? ["encrypted"] : [])].join("  ·  ") });
    const lines = i.text.trim().split(/\r?\n/), short = lines.slice(0, 3).join(" ⏎ ");
    const cut = lines.length > 3 || short.length > 220;
    const text = row.createDiv({ cls: "stashpad-drafts-preview", text: short.length > 220 ? `${short.slice(0, 220)}…` : short + (lines.length > 3 ? " …" : "") });
    const actions = row.createDiv({ cls: "stashpad-drafts-actions" });
    if (!this.plugin.secureFolderOf(i.folder) && this.app.vault.getAbstractFileByPath(i.folder) instanceof TFolder) {
      const back = actions.createEl("button", { cls: "mod-cta", text: "Put back in composer" });
      back.onclick = () => { void this.plugin.putHistoryBack(i.folder, i.text).then(() => this.close(), (e: unknown) => notify(`Couldn't put it back: ${(e as Error).message}`)); };
    }
    actions.createEl("button", { text: "Copy" }).onclick = () => { void navigator.clipboard?.writeText(i.text).then(() => notify("Copied.")); };
    if (cut) {
      const more = actions.createEl("button", { text: "Show all" });
      more.onclick = () => { text.setText(i.text.trim()); text.addClass("is-full"); more.remove(); };
    }
    actions.createEl("button", { text: "Delete" }).onclick = () => { void this.plugin.draftHistory.remove(i.ids).then(() => this.reload(), () => notify("Couldn't delete it.")); };
  }

  private renderLocked(c: HTMLElement, l: HistoryLocked): void {
    const n = plural(l.ids.length, "entry", "entries"), row = c.createDiv({ cls: "stashpad-drafts-row" });
    const f = l.folder;
    row.createDiv({ cls: "stashpad-drafts-preview", text: f === null
      ? `${n} can't be opened now. If a folder's key was replaced on another device, unlock that folder and look again. Otherwise the key isn't in this vault.`
      : `${n} in “${nameOf(f)}” ${l.ids.length === 1 ? "is" : "are"} locked.` });
    const actions = row.createDiv({ cls: "stashpad-drafts-actions" });
    if (f !== null) actions.createEl("button", { cls: "mod-cta", text: "Unlock" }).onclick = () => { void this.unlock(f); };
    actions.createEl("button", { text: "Delete" }).onclick = () => {
      new ConfirmModal(this.app, `Delete ${n}?`, "You can't see what's in them while they're locked, and they can't be brought back.", "Delete",
        (ok) => { if (ok) void this.plugin.draftHistory.remove(l.ids).then(() => { if (!this.closed) void this.reload(); }, () => notify("Couldn't delete them.")); }).open();
    };
  }
  private async unlock(folder: string): Promise<void> {
    const dek = await this.plugin.ensureFolderUnlocked(folder);
    if (!dek) return;
    dek.fill(0);
    if (this.plugin.encryption.isSecureFolderKey(folder)) {
      if (this.closed) { this.plugin.lockKeyIfNoSession(folder); return; }
      this.opened.add(folder);
    }
    if (!this.closed) await this.reload();
  }
}

export function confirmClearHistory(app: App, plugin: StashpadPlugin, done: () => void = () => { /* nothing open */ }): void {
  new ConfirmModal(app, "Clear the draft history?", "Everything in this device's draft history is deleted, locked entries too. It can't be brought back. Your drafts and notes stay.", "Clear history",
    (ok) => { if (ok) void plugin.draftHistory.clear().then(() => { notify("Draft history cleared."); done(); }, (e: unknown) => notify(`Couldn't clear all of it: ${(e as Error).message}`)); }).open();
}
