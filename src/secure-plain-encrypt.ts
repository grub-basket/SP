import { Modal, Setting, SuggestModal, type App, type TFile } from "obsidian";
import type StashpadPlugin from "./main";
import { EditHistoryRefusal, withEditHistory } from "./edit-history";
import { notify } from "./notify";
import { scrubRecentFiles } from "./secure-convert-run";
import { importedFileOf, importedWords, nameOf } from "./secure-import";
import { encryptPlainFiles, moveOutOfSecure, type ImportChecks, type ImportRun } from "./secure-import-run";
import { plainMark } from "./secure-plain-files";
import { holdsNoPlain } from "./secure-write-guard";
import { siftMatch } from "./types";

/** 0.689.0 (RL-12): when plain files in a secure folder are encrypted: by itself
 *  while the folder is unlocked (the setting "Files added to a secure folder"), or
 *  when the person says so. How it's done is secure-import-run.ts. */
export class SecurePlainEncrypter {
  private runs = new Map<string, Promise<unknown>>();
  private timers = new Map<string, number>();
  /** By folder: what each file looked like at the last look. */
  private looks = new Map<string, Map<string, string>>();
  /** Files that couldn't be done, as they looked: not tried again by itself until they change. */
  private gaveUp = new Map<string, string>();
  /** By folder: what there was at the last run. */
  private lastRun = new Map<string, string>();
  /** By folder: why Edit History didn't let them be encrypted, as said. */
  private cant = new Map<string, string>();
  private static readonly SETTLE_MS = 10_000;
  private static readonly OPEN_IN_TAB_MS = 15_000;

  constructor(private plugin: StashpadPlugin) {}
  private get app(): App { return this.plugin.app; }

  /** True when plain files in `at` are dealt with here without asking; looks at them soon. */
  takes(at: string): boolean {
    if (this.plugin.settings.secureAutoEncrypt === false || !this.plugin.secureSessionFor(at)?.isOpen) return false;
    this.soon(at);
    return true;
  }
  opened(at: string): void { this.takes(at); }

  private soon(at: string, ms = SecurePlainEncrypter.SETTLE_MS): void {
    if (this.timers.has(at)) return;
    const t = window.setTimeout(() => {
      this.timers.delete(at);
      void this.look(at).catch((e) => console.warn("[Stashpad] couldn't look for plain files in a secure folder", (e as Error)?.name));
    }, ms);
    this.timers.set(at, t);
    this.plugin.register(() => window.clearTimeout(t));
  }

  private openInTab(f: TFile): boolean {
    let open = false;
    this.app.workspace.iterateAllLeaves((l) => { if ((l.view as { file?: TFile | null }).file === f || (l.getViewState().state as { file?: unknown } | undefined)?.file === f.path) open = true; });
    return open;
  }

  /** All of them once none has changed since the last look, so that a note and its
   *  pictures go together. One that's open in a tab waits until it's closed. */
  private async look(at: string): Promise<void> {
    if (this.plugin.settings.secureAutoEncrypt === false || !this.plugin.secureSessionFor(at)?.isOpen) { 
      // Locked (or set to ask) while they were waited for: say so after all.
      this.looks.delete(at);
      const left = await this.plugin.plainFilesInSecure(at);
      if (left?.length) this.plugin.showPlainFileWarning(at, left, false);
      return;
    }
    // Which files notes elsewhere use is known only once Obsidian has read them all.
    if (this.plugin.vaultIndexing()) { this.soon(at, SecurePlainEncrypter.OPEN_IN_TAB_MS); return; }
    const files = await this.plugin.plainFilesInSecure(at);
    if (!files) { this.soon(at, SecurePlainEncrypter.OPEN_IN_TAB_MS); return; }
    const before = this.looks.get(at), now = new Map<string, string>();
    for (const f of files) {
      const st = await this.app.vault.adapter.stat(f.path).catch(() => null);
      if (st) now.set(f.path, `${st.mtime}-${st.size}`);
    }
    this.looks.set(at, now);
    const todo = files.filter((f) => now.has(f.path) && this.gaveUp.get(f.path) !== now.get(f.path));
    if (!todo.length) { this.looks.delete(at); this.lastRun.delete(at); return; }
    if (todo.some((f) => before?.get(f.path) !== now.get(f.path))) { this.soon(at); return; }
    // The same files, the same ones open: another run would do the same again.
    const open = (): string => JSON.stringify(files.map((f) => this.openInTab(f)));
    const openNow = open(), state = JSON.stringify(files.map((f) => [f.path, now.get(f.path)])) + openNow;
    if (this.lastRun.get(at) === state || todo.every((f) => this.openInTab(f))) { this.soon(at, SecurePlainEncrypter.OPEN_IN_TAB_MS); return; }
    // All of them, also the ones given up on: what's new can belong to one of those.
    const r = await this.run(at, files, { waits: (f) => this.openInTab(f), mayRemove: async (f) => !this.openInTab(f) }, true);
    // Locked before it began: the next look says so. Locked half-way: unlocking looks again.
    // Remembered only when all that's left is waiting for a tab that was open all along:
    // a file that comes back later, or a tab open for a moment, must be looked at again.
    if (r && r.waiting && !r.stopped && !r.changed && openNow.includes("true") && open() === openNow) this.lastRun.set(at, state); else this.lastRun.delete(at);
    if (!r) { this.soon(at); return; }
    for (const f of r.refused) { const was = now.get(f.path); if (was) this.gaveUp.set(f.path, was); }
    if (!r.stopped && files.some((f) => this.app.vault.getAbstractFileByPath(f.path) === f && this.gaveUp.get(f.path) !== now.get(f.path))) this.soon(at, SecurePlainEncrypter.OPEN_IN_TAB_MS);
  }

  /** The button: all of them, now. */
  async encryptNow(at: string): Promise<void> {
    if (!this.plugin.secureSessionFor(at)?.isOpen) {
      if (!(await this.plugin.openSecureSession(at, { prompt: true }))) return;
      this.plugin.setSecureLockedHere(at, false);
    }
    await this.runs.get(at)?.catch(() => null);
    await this.saveTabs((f) => f.path.startsWith(`${at}/`));
    const slow = window.setTimeout(() => notify("Obsidian is still reading the vault. The files are encrypted right after that."), 3000);
    await new Promise<void>((done) => this.plugin.whenVaultIndexed(done, null));
    window.clearTimeout(slow);
    const files = await this.plugin.plainFilesInSecure(at);
    if (!files) { notify("This folder is still being made into a secure folder. Try again when that's done."); return; }
    if (files.length) { if (!(await this.run(at, files, { mayRemove: async (f) => { await this.saveTabs((x) => x === f); return true; } }, false)) && !this.plugin.secureSessionFor(at)?.isOpen) notify("The folder was locked before anything was encrypted."); } else notify("There are no readable files left in it.");
  }

  /** What's typed in a tab may not be in the file yet. */
  private async saveTabs(of: (f: TFile) => boolean): Promise<void> {
    const saves: Promise<unknown>[] = [];
    this.app.workspace.iterateAllLeaves((l) => {
      const v = l.view as { file?: TFile | null; save?: () => Promise<void> };
      if (v.file && of(v.file) && typeof v.save === "function") saves.push(v.save().catch(() => null));
    });
    await Promise.all(saves);
  }

  private static readonly TOLD_KEY = "stashpad-secure-plain-refused";
  /** By folder: a mark of the refused files last told about. */
  private told(): Record<string, string> {
    try { const v: unknown = this.app.loadLocalStorage(SecurePlainEncrypter.TOLD_KEY); return v && typeof v === "object" ? v as Record<string, string> : {}; } catch { return {}; }
  }

  /** One at a time per folder. */
  private async run(at: string, files: TFile[], checks: ImportChecks, byItself: boolean): Promise<ImportRun | null> {
    const before = this.runs.get(at);
    const p = (async () => {
      await before?.catch(() => null);
      const session = this.plugin.secureSessionFor(at);
      const there = files.filter((f) => this.app.vault.getAbstractFileByPath(f.path) === f && this.plugin.secureFolderOf(f.path) === at);
      if (!session?.isOpen || session.isLocking || !there.length) return null;
      const went = this.plugin.replies.namesOf(there);
      let r: ImportRun;
      try { r = await withEditHistory(this.app, () => there.map((f) => f.path), () => encryptPlainFiles(this.app, at, session, there, checks)); }
      catch (e) {
        if (!(e instanceof EditHistoryRefusal)) throw e;
        // It's tried again by itself; said once.
        if (!byItself || this.cant.get(at) !== e.message) notify(`The files added to “${at.split("/").pop() || at}” can't be encrypted yet. ${e.message}`, 0);
        this.cant.set(at, e.message);
        return null;
      }
      this.cant.delete(at);
      this.plugin.replies.wentAway(went);   // 0.709.3: the ones still here are left alone
      await scrubRecentFiles(this.app, at);
      const quiet = !r.made.length && !r.changed && !r.stopped;
      if (quiet && !r.refused.length) return r; // they all wait
      // Files that can never be taken: told once on this device, not at every start.
      if (quiet && byItself && this.told()[at] === plainMark(r.refused)) return r;
      try { this.app.saveLocalStorage(SecurePlainEncrypter.TOLD_KEY, { ...this.told(), [at]: plainMark(r.refused) }); } catch { /* told again next time */ }
      const w = importedWords(at.split("/").pop() || at, r);
      this.plugin.notifications.show({
        message: w.text, kind: w.warn ? "warning" : "info", category: "system", folder: at, duration: 0,
        actions: r.made.length ? [{ label: "Review", onClick: () => this.review(at, r.made) }] : [],
      });
      return r;
    })();
    this.runs.set(at, p);
    try { return await p; } finally { if (this.runs.get(at) === p) this.runs.delete(at); }
  }

  private async review(at: string, ids: readonly string[]): Promise<void> {
    const s = this.plugin.secureSessionFor(at);
    if (!s?.isOpen) {
      if (!(await this.plugin.openSecureSession(at, { prompt: true }))) return;
      this.plugin.setSecureLockedHere(at, false);
    }
    new ReviewImportedModal(this.plugin, at, ids).open();
  }
}

/** What was just encrypted, by name; the ticked ones can be moved out again. */
class ReviewImportedModal extends Modal {
  private off: (() => void) | null = null;
  constructor(private plugin: StashpadPlugin, private at: string, private ids: readonly string[]) { super(plugin.app); }
  onOpen(): void {
    const session = this.plugin.secureSessionFor(this.at), folder = this.at.split("/").pop() || this.at;
    const notes = this.ids.map((id) => session?.header(id)).filter((h) => !!h);
    this.titleEl.setText(`Encrypted in “${folder}”`);
    if (!session?.isOpen || !notes.length) { this.contentEl.createEl("p", { text: "These notes aren't in the folder any more." }); return; }
    // Names show only while the folder is unlocked.
    this.off = session.onChange(() => { if (session.isLocking) this.close(); });
    this.contentEl.createEl("p", { cls: "setting-item-description", text: "Was one of these put here by mistake? Tick it and move it to another folder, where it's an ordinary, readable file again." });
    const list = this.contentEl.createEl("ul", { cls: "stashpad-secure-plain-list" }), picked = new Set<string>();
    for (const h of notes) {
      const row = list.createEl("li").createEl("label", { cls: "stashpad-secure-review-row" });
      const box = row.createEl("input", { type: "checkbox" });
      row.createSpan({ cls: "stashpad-secure-plain-name", text: importedFileOf(h)?.path ?? h.title });
      box.addEventListener("change", () => { if (box.checked) picked.add(h.id); else picked.delete(h.id); paint(); });
    }
    let move: HTMLButtonElement | null = null;
    const paint = (): void => { if (move) { move.disabled = !picked.size; move.setText(picked.size > 1 ? `Move ${picked.size} files out…` : "Move out…"); } };
    new Setting(this.contentEl)
      .addButton((b) => { move = b.buttonEl; b.onClick(() => { const ids = [...picked]; this.close(); this.moveOut(ids); }); })
      .addButton((b) => b.setButtonText("Keep all").setCta().onClick(() => this.close()));
    paint();
  }
  onClose(): void { this.off?.(); this.off = null; this.contentEl.empty(); }

  private moveOut(ids: string[]): void {
    const { plugin, at } = this;
    new MoveOutPicker(this.app, ids.length, (dest) => void (async () => {
      const session = plugin.secureSessionFor(at);
      if (!session?.isOpen) { notify("The folder is locked. Nothing was moved."); return; }
      const r = await moveOutOfSecure(plugin.app, session, ids, dest);
      plugin.replies.movedOut(r.paths);
      const where = dest ? `“${dest.split("/").pop()}”` : "the top level of the vault", parts: string[] = [];
      const n = (k: number): string => `${k} note${k === 1 ? "" : "s"}`;
      parts.push(r.moved ? `Moved ${r.moved} file${r.moved === 1 ? "" : "s"} to ${where}, readable again. The encrypted ${r.moved === 1 ? "note is" : "notes are"} in the secure folder's Deleted notes.` : "Nothing was moved.");
      if (r.above) parts.push(`${n(r.above)} stayed: there are other notes under ${r.above === 1 ? "it" : "them"}.`);
      if (r.failed) parts.push(`${n(r.failed)} couldn't be moved and ${r.failed === 1 ? "is" : "are"} still encrypted there.`);
      if (r.stopped) parts.push("The folder was locked before the rest were moved.");
      notify(parts.join(" "), 10000);
    })()).open();
  }
}

class MoveOutPicker extends SuggestModal<string> {
  constructor(app: App, n: number, private onPick: (dest: string) => void) {
    super(app);
    this.setPlaceholder(`Move ${n === 1 ? "it" : `${n} files`} to which folder?`);
    this.emptyStateText = "No folder with that name.";
  }
  getSuggestions(query: string): string[] {
    const q = query.trim();
    return ["", ...this.app.vault.getAllFolders().map((f) => f.path).filter((p) => p && p !== "/").sort((a, b) => a.localeCompare(b))]
      .filter((p) => !holdsNoPlain(p) && (!q || siftMatch(q, p || "Vault root"))).slice(0, 200);
  }
  renderSuggestion(p: string, el: HTMLElement): void {
    el.createDiv({ text: p ? nameOf(p) : "Vault root" });
    if (p.includes("/")) el.createEl("small", { text: p, cls: "stashpad-fold-target-path" });
  }
  onChooseSuggestion(p: string): void { this.onPick(p); }
}
