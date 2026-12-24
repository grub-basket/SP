import { Modal, TFile, type App } from "obsidian";
import { notify } from "./notify";
import { revealInFileExplorer } from "./notifications";

/** The plain files in the secure folder `at` (RL-12). Encrypting them is a button
 *  of the list in Encryption settings (src/readable/secure-files.ts). */
export class PlainFilesModal extends Modal {
  /** `nameOf`: null when the name is covered. */
  constructor(app: App, private at: string, private files: readonly TFile[], private nameOf: (f: TFile) => string | null) { super(app); }
  onOpen(): void {
    const one = this.files.length === 1;
    this.titleEl.setText(`Not encrypted in “${this.at.split("/").pop() || this.at}”`);
    this.contentEl.createEl("p", {
      cls: "setting-item-description",
      text: `Anyone who has the vault can read ${one ? "this file" : "these files"}. Encrypt ${one ? "it" : "them"}, or move ${one ? "it" : "them"} to another folder.`,
    });
    const list = this.contentEl.createEl("ul", { cls: "stashpad-secure-plain-list" });
    for (const f of this.files) {
      const li = list.createEl("li");
      const name = this.nameOf(f);
      li.createSpan({ cls: "stashpad-secure-plain-name", text: name === null ? "A covered note" : f.path.slice(this.at.length + 1) });
      const btn = li.createEl("button", { text: "Show in file list" });
      btn.setAttr("aria-label", `Show ${name ?? "the covered note"} in the file list`);
      btn.addEventListener("click", () => void (async () => {
        const there = this.app.vault.getAbstractFileByPath(f.path);
        if (!(there instanceof TFile)) { li.remove(); notify("That file isn't there any more."); return; }
        if (await revealInFileExplorer(this.app, there)) this.close();
        else notify("Obsidian's file list is turned off. Turn on “Files” under Settings → Core plugins.");
      })());
    }
  }
  onClose(): void { this.contentEl.empty(); }
}
