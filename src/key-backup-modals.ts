import { Modal, type App } from "obsidian";
import type StashpadPlugin from "./main";
import { stripFsDetail } from "./fs-error-words";
import { backupFailedWords } from "./key-backups";
import { ConfirmModal, EncryptionPasswordModal } from "./modals";
import { notify } from "./notify";
import { ownPasswordBusy, replaceKeyBusy } from "./secure-busy";
import { lockedDrafts } from "./sealed-drafts";
import { openMakeRecoveryKey } from "./secure-own-password";

type Answer = "again" | "without" | "stop";

class BackupFailedModal extends Modal {
  private answer: Answer = "stop";                       // Escape, the ×: nothing is changed
  constructor(app: App, private folder: string, private why: string, private done: (a: Answer) => void) { super(app); }
  onOpen(): void {
    const w = backupFailedWords(this.folder.split("/").pop() || this.folder, this.why);
    this.modalEl.addClass("stashpad-export-modal");
    this.titleEl.setText(w.title);
    this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: w.text });
    const row = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    const button = (text: string, a: Answer): HTMLButtonElement => {
      const b = row.createEl("button", { text });
      b.addEventListener("click", () => { this.answer = a; this.close(); });
      return b;
    };
    const again = button("Try again", "again");
    again.addClass("mod-cta");
    button("Change it without a backup", "without");
    button("Cancel", "stop");
    again.focus();
  }
  onClose(): void { this.contentEl.empty(); this.done(this.answer); }
}

/** 0.684.0: a folder's key file couldn't be saved before a change. */
export function askBackupFailed(app: App, folder: string, why: string): Promise<Answer> {
  return new Promise((done) => new BackupFailedModal(app, folder, stripFsDetail(why), done).open());
}

const nameOf = (folder: string): string => folder.split("/").pop() || folder;
const BUSY = (name: string): string => `“${name}” is still being worked on (a password or key change). Try again once that's done.`;

/** A lockable folder's recovery password (0.142.1; moved here from settings). */
export function openSetFolderRecovery(plugin: StashpadPlugin, folder: string, onDone?: () => void): void {
  new EncryptionPasswordModal(plugin.app, {
    mode: "setup", offerKeychain: false, title: `Recovery password for “${nameOf(folder)}”`,
    intro: "A SECOND password that also unlocks this folder. Either one works, so it is exactly as sensitive as the main password. It only buys you anything if you store it SOMEWHERE ELSE — a different password manager, printed and filed, or with someone you trust; two entries in the same manager both vanish with that manager. Its other job: it survives a change of the main password, so on a SHARED folder it's your way back in if a collaborator rotates the password, and it can't go stale the way a saved copy of a rotated password does. Setting it again replaces any existing recovery password.",
    onSubmit: async ({ next }) => {
      if (!next) return "Enter a password.";
      try { await plugin.encryption.setFolderRecoveryPassword(folder, next); } catch (e) { return (e as Error).message; }
      notify("Recovery password set — keep it somewhere safe.");
      onDone?.();
      return null;
    },
  }).open();
}

/** 0.684.0 (RL-10): after a password change, a folder with one way in only gets
 *  the offer of a second one. */
export function suggestRecovery(plugin: StashpadPlugin, folder: string): void {
  const enc = plugin.encryption, name = nameOf(folder);
  const secure = enc.isSecureFolderKey(folder);
  if (secure ? !enc.secureNoRecoveryKey(folder) : enc.folderHasRecovery(folder)) return;
  notify(`That password is the only way into “${name}”. ${secure ? "A recovery key" : "A recovery password"}, kept somewhere else, still opens it if you forget this one.`, {
    duration: 20000,
    actions: [{
      label: secure ? "Make a recovery key…" : "Add a recovery password…",
      onClick: () => {
        if (secure) { void openMakeRecoveryKey(plugin, folder); return; }
        // Going back leaves the folder locked, and adding a lock needs it open.
        void plugin.ensureFolderUnlocked(folder).then((dek) => { if (dek) { dek.fill(0); openSetFolderRecovery(plugin, folder); } });
      },
    }],
  });
}

/** 0.684.0 (RL-7): "Go back to an earlier password…". */
export async function openGoBack(plugin: StashpadPlugin, folder: string, onDone?: () => void): Promise<void> {
  const enc = plugin.encryption, name = nameOf(folder);
  const busy = (): boolean => ownPasswordBusy.has(folder) || replaceKeyBusy.has(folder) || plugin.isSecureReplacing(folder) || plugin.isSecureRekeyRunning(folder);
  if (busy()) { notify(BUSY(name)); return; }
  const release = ownPasswordBusy.hold(folder);
  let saving = false, closed = false;
  try {
    const kept = await enc.keyBackupsFor(folder), missing = await enc.keyFileGone(folder);
    if (!kept.length && !missing) {
      release();
      notify(`This device has no earlier key file for “${name}”. One is saved each time its password or key is changed here.`, 8000);
      return;
    }
    const day = (at: string): string => new Date(at).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
    const first = kept.length ? day(kept[kept.length - 1].at) : "", last = kept.length ? day(kept[0].at) : "";
    const has = !kept.length ? "" : ` This device has ${kept.length === 1 ? `one earlier key file, saved ${last}` : `${kept.length} earlier key files, saved ${first === last ? last : `from ${first} to ${last}`}`}.`;
    new EncryptionPasswordModal(plugin.app, {
      mode: "unlock", offerKeychain: false, title: missing ? `Bring back the key file of “${name}”` : `Go back to an earlier password for “${name}”`,
      intro: missing
        ? `The key file of “${name}” isn't there any more. If it may still be syncing, wait for that first. Otherwise type the folder's password, or one it had before: Stashpad makes the key file again from what this device remembers.${has}`
        : `Type a password that opened this folder before. It will open the folder again, here and on your other devices once they sync, and the password it has now stops working. The notes don't change.${has}`,
      currentPlaceholder: missing ? "Password" : "Earlier password",
      submitText: missing ? "Bring it back" : "Go back to it",
      onSubmit: async ({ current }) => {
        if (!current) return "Enter the earlier password.";
        saving = true;
        try {
          const r = await enc.goBackToSecret(folder, current);
          notify(`${r.kind === "password" ? `“${name}” opens with that password again.` : `That ${enc.isSecureFolderKey(folder) ? "recovery key" : "recovery password"} opens “${name}” again.`}${r.copyCurrent ? "" : " But the folder's synced key file couldn't be updated, so your other devices don't have this change yet."}`, r.copyCurrent ? 8000 : 0);
          if (r.kind === "password") suggestRecovery(plugin, folder);
        } catch (e) {
          const msg = (e as Error).message;
          if (closed) notify(`“${name}”: ${msg}`, 0);
          return msg;
        } finally { saving = false; if (closed) release(); }
        release();
        onDone?.();
        return null;
      },
      onCancel: () => { closed = true; if (!saving) release(); },
    }).open();
  } catch (e) { release(); notify((e as Error).message); }
}

/** 0.684.2: the key of `folder` whose file is missing is forgotten, after asking. */
export function openForgetKey(plugin: StashpadPlugin, folder: string, done: (forgotten: boolean) => void): void {
  // 0.685.5: say what else only this key can open.
  const id = plugin.encryption.missingKeyId(folder);
  const drafts = [...lockedDrafts(plugin.settings.composerDrafts).values()].flat().filter((d) => d.sealed?.keyId === id).length;
  const also = [drafts ? `${drafts} unsent draft${drafts === 1 ? "" : "s"}` : "", id && plugin.settings.keptFolderSettings[id] ? "the folder's saved colour names, templates and views" : ""].filter(Boolean);
  new ConfirmModal(plugin.app, "Forget the old key?",
    `If any notes in “${nameOf(folder)}” are still locked with it, Stashpad can't open them any more, with any password.${also.length ? ` The same goes for ${also.join(" and ")}.` : ""} Only do this when its encryption was removed on purpose, or there's nothing locked in it. A copy of the old key file stays in Stashpad's plugin folder, under key-backups.`,
    "Forget it", (yes) => {
      if (!yes) { done(false); return; }
      void plugin.encryption.forgetMissingKey(folder).then((id) => plugin.draftsReadable(new Map([[folder, id]]))).then(() => done(true), (e: unknown) => { notify((e as Error).message); done(false); });
    }, "Cancel", true).open();
}

class MissingKeyModal extends Modal {
  private answer: "back" | "forget" | null = null;
  constructor(app: App, private folder: string, private done: (a: "back" | "forget" | null) => void) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("stashpad-export-modal");
    this.titleEl.setText(`The key file of “${nameOf(this.folder)}” is missing`);
    this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: "This folder had a password before, but its key file isn't there any more. If it may still be syncing, wait for that. Otherwise bring it back (you need the folder's password), or forget the old key to start over with a new one." });
    const row = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    const button = (text: string, a: "back" | "forget" | null): HTMLButtonElement => {
      const b = row.createEl("button", { text });
      b.addEventListener("click", () => { this.answer = a; this.close(); });
      return b;
    };
    const back = button("Bring back the key file…", "back");
    back.addClass("mod-cta");
    button("Forget the old key…", "forget");
    button("Cancel", null);
    back.focus();
  }
  onClose(): void { this.contentEl.empty(); this.done(this.answer); }
}

/** 0.684.3: before `folder` gets a new key: is one missing, here or on a parent?
 *  Asks on the spot (Settings lists only Stashpad folders). True: go ahead. */
export async function settleMissingKey(plugin: StashpadPlugin, folder: string, broughtBack?: () => void): Promise<boolean> {
  for (;;) {                                             // a parent can have one missing too
    const owner = await plugin.encryption.missingKeyOwner(folder);
    if (owner === null) return true;
    const answer = await new Promise<"back" | "forget" | null>((done) => new MissingKeyModal(plugin.app, owner, done).open());
    if (answer === "back") void openGoBack(plugin, owner, broughtBack);
    if (answer !== "forget" || !(await new Promise<boolean>((done) => openForgetKey(plugin, owner, done)))) return false;
  }
}
