// 0.635.0: secure folders step 7, "Replace key" (design §4, Q1-A, Q2-A): the
// windows. The work is plugin.replaceSecureKeyNow (the new key,
// EncryptionService.replaceSecureFolderKey), plugin.runSecureRekey (every file
// encrypted again, src/secure-rekey.ts) and plugin.removeSecureOldCopy.
// Order: what it does and doesn't do → (a new password) → the new key → the §5
// screen with the NEW recovery key → the re-encrypt, with Stop → "Remove the
// old copy now" or "Later". Nothing typed or shown here is kept anywhere but
// the key file (as locks) and this device's keychain; notices name the folder
// and counts only.
import { Modal, type App } from "obsidian";
import type StashpadPlugin from "./main";
import { ConfirmModal, EncryptionPasswordModal, RecoveryKeyModal } from "./modals";
import { SECURE_PASSWORD_MIN, securePasswordProblem } from "./recovery-key";
import { markRecoveryKeySaved } from "./secure-key-reminder";
import { SECURE_OLD_KEY_DIR, isKeptConflictPath, rekeyLeft, type RekeyReport } from "./secure-rekey";
import { deletedFilesGoTo } from "./trash";
import { notify } from "./notify";
import { isConverting } from "./convert-busy";
import { ownPasswordBusy, replaceKeyBusy } from "./secure-busy";

const clean = (p: string): string => (p ?? "").replace(/^\/+|\/+$/g, "");
const baseName = (p: string): string => clean(p).split("/").pop() || clean(p);

/** Folders with a Replace key (or Continue, or Remove) window open or running.
 *  0.639.0 (review round 62): shared (secure-busy.ts) with the password /
 *  Make a recovery key windows, which refuse while it's held. */
const busyFor = replaceKeyBusy;

/** The first window's words. Honest about the limits (design §4): it protects
 *  what's written from now on; copies that already exist elsewhere still open
 *  with the old secrets. Pure, for the unit test. */
export function replaceKeyWords(name: string, hasOwn: boolean): { title: string; paragraphs: string[] } {
  return {
    title: `Replace the key for “${name}”`,
    paragraphs: [
      `Use this if this folder's password or recovery key may have got out. Stashpad gives the folder a new key, locked with a new recovery key${hasOwn ? " and a new password you choose" : " (and a password of your own, if you choose one)"}, then encrypts every note and attached file again with it, one at a time. Before each file is changed, a copy of it as it was is kept in the folder's “${SECURE_OLD_KEY_DIR}” folder, so nothing is lost if something goes wrong. When it's done, you can remove that copy.`,
      "What this protects: everything written from now on, and the files themselves once the old copy is removed. Copies that already exist elsewhere, in backups or in your sync service's history, still open with the old password or recovery key.",
      "Update Stashpad on all your devices first: a device on an older version keeps using the old key. Do this on one device only (two devices replacing the key at the same time would each make a different one). Each of your other devices then asks once for the new password or recovery key.",
      // 0.648.0 (review round 1): every note is written again, so an edit made
      // meanwhile on a device that hasn't synced yet can lose out to the
      // re-encrypted copy when sync settles (the kept copy is of THIS device's
      // version).
      "Before you start, let every device finish syncing this folder, and don't edit it on another device until this is done: a change that hasn't reached this device yet can be replaced by the re-encrypted copy when sync catches up.",
      "The folder closes while this runs and opens again when it's done. You can stop part-way and continue later from Encryption settings.",
    ],
  };
}

/** Where "Remove the old copy" sends it, in words (Obsidian's "Deleted
 *  files" setting), like Delete forever's. */
function oldCopyDestination(app: App): string {
  const where = deletedFilesGoTo(app);
  return where === "local" ? "It goes to this vault's .trash folder, still encrypted."
    : where === "none" ? "Obsidian is set to delete files permanently, so it's gone for good."
      : "It goes to your computer's trash, still encrypted.";
}

class ReplaceKeyIntroModal extends Modal {
  private chosen: "password" | "recovery-only" | null = null;
  constructor(app: App, private name: string, private hasOwn: boolean, private onChoose: (c: "password" | "recovery-only" | null) => void) { super(app); }
  onOpen(): void {
    const w = replaceKeyWords(this.name, this.hasOwn);
    this.modalEl.addClass("stashpad-export-modal", "stashpad-replace-key-modal");
    this.titleEl.setText(w.title);
    for (const p of w.paragraphs) this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: p });
    const row = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    const pick = (c: "password" | "recovery-only"): void => { this.chosen = c; this.close(); };
    if (this.hasOwn) {
      row.createEl("button", { cls: "mod-cta", text: "Choose a new password…" }).onclick = () => pick("password");
    } else {
      row.createEl("button", { cls: "mod-cta", text: "Replace key" }).onclick = () => pick("recovery-only");
      row.createEl("button", { text: "Choose a password too…" }).onclick = () => pick("password");
    }
    row.createEl("button", { text: "Cancel" }).onclick = () => this.close();
  }
  onClose(): void {
    this.contentEl.empty();
    const c = this.chosen;
    this.chosen = null;
    this.onChoose(c);
  }
}

/** Progress over a folder's files, with Stop. Closing it (Esc, the ×) stops
 *  too: the file in hand finishes, then the run ends. 0.708.0: shared with
 *  "Open the old copy" (secure-old-copy-open.ts). */
export class RekeyProgressModal extends Modal {
  stop = false;
  private line!: HTMLElement;
  private running = true;
  constructor(app: App, private title: string, private about: string) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("stashpad-export-modal", "stashpad-rekey-modal");
    this.titleEl.setText(this.title);
    this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: this.about });
    this.line = this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: "Looking at the folder's files…", attr: { role: "status", "aria-live": "polite" } });
    const row = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    const stopBtn = row.createEl("button", { text: "Stop" });
    stopBtn.onclick = () => { this.stop = true; stopBtn.disabled = true; this.line.setText("Stopping after this file…"); };
  }
  say(line: string): void {
    if (this.line?.isConnected && !this.stop) this.line.setText(line);
  }
  finish(): void { this.running = false; this.close(); }
  onClose(): void {
    if (this.running) this.stop = true;
    this.contentEl.empty();
  }
}

/** 0.682.0 (RL-6): damaged files left for one round. */
export function rekeyArrivingWords(n: number, missing = 0): string {
  const gone = missing ? ` ${missing === 1 ? "1 file that was" : `${missing} files that were`} damaged before ${missing === 1 ? "isn't" : "aren't"} there just now, which can be your sync replacing ${missing === 1 ? "it" : "them"}. Continue again in a minute.` : "";
  if (!n) return gone;
  const one = n === 1;
  return ` ${one ? "1 file is" : `${n} files are`} empty or damaged: a newer version from another device may still be arriving. Let your sync finish, wait a minute, then Continue. If ${one ? "it hasn't" : "they haven't"} changed by then, this device's older copy is put back and both versions are kept.${gone}`;
}
/** 0.682.0: older versions kept as notes. */
export function rekeyCopiesWords(n: number): string {
  if (!n) return "";
  return ` A newer version of ${n === 1 ? "1 note" : `${n} notes`} arrived while it was waiting; this device's older version is kept next to ${n === 1 ? "it" : "each"}, marked “conflicted copy”.`;
}

/** The run, its progress window, then the outcome: Now / Later for the old
 *  copy when every file is done, or where to continue when not. */
async function rekeyWithProgress(plugin: StashpadPlugin, f: string): Promise<void> {
  const name = baseName(f);
  const win = new RekeyProgressModal(plugin.app, `Encrypting “${name}” with its new key`,
    "One file at a time. Each file's old version is kept first, so stopping is always safe: what isn't done yet still opens with the old key, and you can continue later.");
  win.open();
  let report: RekeyReport | null = null;
  try {
    report = await plugin.runSecureRekey(f, { onProgress: (r) => win.say(`${r.seen} of ${r.total} files looked at · ${r.counts.done + r.counts.restored} encrypted again`), shouldStop: () => win.stop });
  } catch (e) {
    win.finish();
    notify(`Couldn't encrypt “${name}” again with its new key: ${(e as Error).message} Its files still open; continue in Encryption settings.`, 15000);
    return;
  }
  win.finish();
  if (!report) return;
  const left = rekeyLeft(report);
  const encrypted = report.counts.done + report.counts.restored;
  const odd = report.counts.damaged + report.counts["other-key"];
  const oddLine = odd ? ` ${odd === 1 ? "1 file that" : `${odd} files that`} couldn't be opened here ${odd === 1 ? "was" : "were"} left as ${odd === 1 ? "it was" : "they were"}.` : "";
  // Fix review 7: damaged files put back to an earlier version, this run or
  // an earlier one (a "restored" file opens on the next run and counts as
  // current): their damaged bytes are kept in the old copy as "conflicted copy".
  let keptDamaged = 0;
  try { keptDamaged = await plugin.secureRekeyIO.oldCopyCount(f, isKeptConflictPath); } catch { keptDamaged = 0; }
  const restored = Math.max(report.counts.restored, keptDamaged);
  // Fix review 8: a kept damaged version doesn't mean its file was put back
  // (the re-seal can still stop after keeping it: changed meanwhile, a write
  // failed, another device's version landed), so the two are said apart.
  const back = report.counts.restored;
  const restoredLine = (back ? ` ${back === 1 ? "1 file was" : `${back} files were`} damaged and ${back === 1 ? "was" : "were"} put back to ${back === 1 ? "its" : "their"} earlier saved version.` : "")
    + (keptDamaged ? ` The old copy keeps ${keptDamaged === 1 ? "1 version" : `${keptDamaged} versions`} of damaged or replaced files (named “conflicted copy” or “.damaged”) that ${keptDamaged === 1 ? "isn't" : "aren't"} anywhere else, so don't remove it until you've checked ${keptDamaged === 1 ? "it" : "them"}.` : "");
  const arrivingLine = rekeyArrivingWords(report.arriving, report.missing);
  const copiesLine = rekeyCopiesWords(report.copies);
  if (report.stopped || left > 0) {
    if (restored > 0 || report.counts.damaged > 0) plugin.keepSecureOldCopyForNow(f);
    notify(`${report.stopped ? "Stopped." : `${left === 1 ? "1 file" : `${left} files`} couldn't be done this time (changed meanwhile, or a write failed).`} ${encrypted} of ${report.total} files are encrypted with the new key now; the rest still open with the old key. Continue in Encryption settings.${arrivingLine}${copiesLine}${oddLine}${restoredLine}`, restored || report.arriving || report.missing || report.copies ? 0 : 15000);
    return;
  }
  const n = await plugin.secureOldCopyCount(f);
  // Review round 1: a file that couldn't be opened may have its only good
  // version in the old copy (a write cut short, or damage from before). Then
  // nothing claims "every file is done" and Remove isn't offered here.
  // Confirming round (g): a damaged file put back from its backup holds an
  // earlier version now; the damaged (possibly newer) bytes are only in that
  // copy, so it's kept the same way.
  if (report.counts.damaged > 0 || restored > 0) {
    plugin.keepSecureOldCopyForNow(f);
    const which = report.counts.damaged > 0 && restored > 0 ? "those files" : (report.counts.damaged || restored) === 1 ? "that file" : "those files";
    notify(`${encrypted} of ${report.total} files in “${name}” are encrypted with its new key now.${copiesLine}${oddLine}${restoredLine} The copy in its “${SECURE_OLD_KEY_DIR}” folder may hold the only good version of ${which}, so it's kept.`, 0);
    return;
  }
  if (!n) { notify(`Every file in “${name}” is encrypted with its new key now.${copiesLine}${oddLine}`, report.copies ? 0 : 8000); return; }
  await new Promise<void>((resolve) => {
    new ConfirmModal(plugin.app, "Remove the copy under the old key?",
      `Every note and file in “${name}” is encrypted with its new key now.${copiesLine}${oddLine} The copy of its files from before is in its “${SECURE_OLD_KEY_DIR}” folder (${n === 1 ? "1 file" : `${n} files`}); until it's removed, the old password or recovery key opens that copy. ${oldCopyDestination(plugin.app)} Remove it once your notes open with the new key, here and on your other devices. You can also remove it later in Encryption settings.`,
      "Remove the old copy now",
      (ok) => {
        if (!ok) {
          plugin.keepSecureOldCopyForNow(f);
          notify(`Kept the old copy for “${name}”. Remove it later in Encryption settings.`, 8000);
          resolve();
          return;
        }
        void plugin.removeSecureOldCopy(f).then(
          () => { notify(`Removed the old copy from “${name}”.`, 6000); resolve(); },
          (e: unknown) => { notify(`Couldn't remove the old copy from “${name}”: ${(e as Error)?.message ?? "error"}. Try again in Encryption settings.`, 12000); resolve(); },
        );
      }, "Later", true).open();
  });
}

/** Settings' "Replace key…" for the open secure folder `folder`. */
export function openReplaceSecureKey(plugin: StashpadPlugin, folder: string, onDone?: () => void): void {
  const f = clean(folder);
  const name = baseName(f);
  if (busyFor.has(f)) return;
  // 0.639.0 (review round 62): not while a password window or "Make a
  // recovery key…" is busy on it (a failed Make puts the old key's `-rk`
  // entry back, which a Replace key landing in between had retired).
  if (ownPasswordBusy.has(f)) { notify(`“${name}” is still being worked on (a recovery key or a password change). Replace its key once that's done.`, 6000); return; }
  if (!plugin.encryption.isFolderUnlocked(f)) { notify(`Open “${name}” first, then replace its key.`); return; }
  const release = busyFor.hold(f);
  const done = (): void => { release(); onDone?.(); };
  // 0.639.0: a converted folder with no recovery key opens with the person's
  // own password: like a folder with a password of its own, it gets a new
  // password with its new key (never the generated key alone, which would
  // quietly stop the password working), and the new recovery key is its first.
  const noRk = plugin.encryption.secureNoRecoveryKey(f);
  // Round 4: `withPassword` when the new key also has a password, so the
  // save screen and its Skip confirm don't call the key "the only way" in.
  const afterKey = (r: { recoveryKey: string; wasForgotten: boolean }, withPassword: boolean): void => {
    new RecoveryKeyModal(plugin.app, name, async () => r.recoveryKey, {
      canSkip: true,                                   // replaceSecureKeyNow checked it's in the keychain
      newKey: true,
      firstKey: noRk,
      onChoice: (c) => {
        r.recoveryKey = "";
        // 0.634.1 interplay: this device had been told to forget the folder's
        // password. The new key's secrets were kept here so they couldn't be
        // lost; they're forgotten again once the new recovery key is checked
        // as saved, now ("I saved it") or later (the reminder's "Save it…",
        // or typing it to unlock): secureRecoveryKeyChecked. Review round 2:
        // the unlock window never shows while they open the folder, so
        // "forget it there" wasn't a way.
        // Review round 5: never after Skip (this device's copy may be the only
        // one; settings must not later offer to forget it).
        if (r.wasForgotten && (c === "saved" || c === "later")) plugin.forgetSecureKeyWhenSaved(f);
        if (c === "saved" || c === "skipped") void markRecoveryKeySaved(plugin, f, c === "saved" ? "checked" : "skipped");
        if (r.wasForgotten && c === "later") notify(`This device keeps the new key for “${name}” in its keychain until you've saved the new recovery key elsewhere (Encryption settings → “Save it…”); then, as you'd chosen, it forgets it here again.`, 12000);
        else if (r.wasForgotten && c !== "saved") notify(`You chose not to save the new recovery key for “${name}” elsewhere, so this device keeps it in its keychain: it may be its only copy.`, 12000);
        void rekeyWithProgress(plugin, f).finally(done);
      },
    }, { withPassword }).open();
  };
  new ReplaceKeyIntroModal(plugin.app, name, plugin.encryption.secureHasOwnPassword(f) || noRk, (choice) => {
    if (!choice) { done(); return; }
    if (choice === "recovery-only") {
      notify(`Making a new key for “${name}”…`, 4000);
      void plugin.replaceSecureKeyNow(f, null).then((r) => afterKey(r, false), (e: unknown) => {
        notify(`Couldn't replace the key for “${name}”: ${(e as Error)?.message ?? "error"}`, 12000);
        done();
      });
      return;
    }
    let working = false, closed = false, ok = false;
    new EncryptionPasswordModal(plugin.app, {
      mode: "setup",
      offerKeychain: false,
      title: `New password for “${name}”`,
      intro: `Choose a password of at least ${SECURE_PASSWORD_MIN} characters that you've never used for this folder. The new key is locked with it and with a new recovery key, shown next. Then the folder's files are encrypted again with the new key.`,
      submitText: "Replace key",
      minLength: SECURE_PASSWORD_MIN,
      copyGenerated: false,
      generatedNotice: "Generated. Press Copy to put it in your password manager before you go on, or Show to read it.",
      // 0.639.0 (review round 34): as every secure-folder password window
      // (round 33): on a device told to forget the folder's secrets, the
      // forget after saving the recovery key would leave it nowhere.
      requireGeneratedSeen: "Press Copy and put it in your password manager (or Show and write it down) before you go on.",
      suiteText: "Locked with Argon2id + AES-256-GCM. If this device can't run Argon2id at that moment, nothing changes.",
      onCancel: () => { closed = true; if (!working && !ok) done(); },
      onSubmit: async ({ next }) => {
        if (!next) return "Enter a password.";
        const problem = securePasswordProblem(next);
        if (problem) return problem;
        working = true;
        let r: { recoveryKey: string; wasForgotten: boolean };
        try { r = await plugin.replaceSecureKeyNow(f, next); }
        catch (e) {
          working = false;
          // 0.639.0 (review round 47): closed while "Working…": the window's
          // error line is gone, so the outcome is shown as a notice.
          const msg = (e as Error).message;
          if (closed) { notify(`Couldn't replace the key for “${name}”: ${msg}`, 0); done(); }
          return msg;
        }
        working = false;
        ok = true;
        afterKey(r, true);
        return null;
      },
    }).open();
  }).open();
}

/** Settings' "Continue…": encrypt what's still on the old key. */
export function openContinueSecureRekey(plugin: StashpadPlugin, folder: string, onDone?: () => void): void {
  const f = clean(folder);
  if (busyFor.has(f)) return;
  const release = busyFor.hold(f);
  void (async () => {
    // Review round 4: asks for the password here when the key is locked,
    // rather than "unlock it above first" (an unlocked key without a session
    // has no idle lock).
    if (!plugin.encryption.isFolderUnlocked(f)) {
      const dek = await plugin.ensureFolderUnlocked(f);
      if (!dek) return;
      dek.fill(0);
    }
    await rekeyWithProgress(plugin, f);
  })().finally(() => { release(); onDone?.(); });
}

/** Settings' "Remove the old copy…". */
export async function openRemoveSecureOldCopy(plugin: StashpadPlugin, folder: string, onDone?: () => void): Promise<void> {
  const f = clean(folder);
  const name = baseName(f);
  if (busyFor.has(f)) return;
  // 0.662.0: "Finish converting" moves files into the old copy as it goes.
  const converting = (): boolean => {
    if (!isConverting(f)) return false;
    notify(`“${name}” is still being converted to a secure folder. Remove the old copy when that's done.`);
    return true;
  };
  if (converting()) return;
  const release = busyFor.hold(f);
  let n = 0;
  try { n = await plugin.secureOldCopyCount(f); } catch { n = 0; }
  if (!n) { release(); notify(`“${name}” has no old copy.`); onDone?.(); return; }
  const unfinished = plugin.secureRekeyUnfinished(f);
  // Review round 1: notes that won't open in the folder may have their only
  // good version in the copy.
  const broken = (plugin.secureSessionFor(f)?.problems() ?? []).filter((x) => x.reason !== "conflict-copy" && x.reason !== "other-key").length;
  // Fix review 7: damaged files that Replace key put back to an earlier
  // version open fine now, so problems() doesn't list them; their damaged
  // bytes are only in the copy (named “conflicted copy, damaged”).
  let keptDamaged = 0;
  try { keptDamaged = await plugin.secureRekeyIO.oldCopyCount(f, isKeptConflictPath); } catch { keptDamaged = 0; }
  new ConfirmModal(plugin.app, "Remove the copy under the old key?",
    `“${name}” keeps ${n === 1 ? "1 file" : `${n} files`} from before its key was replaced, in its “${SECURE_OLD_KEY_DIR}” folder. Until they're removed, the old password or recovery key opens them.${unfinished ? " Replacing the key isn't finished: the files still on the old key stay in the folder and keep opening (only the copy goes)." : ""}${broken ? ` ${broken === 1 ? "1 note's file" : `${broken} notes' files`} in the folder can't be read: the copy may hold ${broken === 1 ? "its" : "their"} only good version, so check before removing it.` : ""}${keptDamaged ? ` It also keeps ${keptDamaged === 1 ? "1 version" : `${keptDamaged} versions`} of damaged or replaced files found when the key was replaced (named “conflicted copy” or “.damaged”) that ${keptDamaged === 1 ? "isn't" : "aren't"} anywhere else, so check before removing it.` : ""} ${oldCopyDestination(plugin.app)}`,
    "Remove the old copy",
    (ok) => {
      if (!ok || converting()) { release(); return; }
      void plugin.removeSecureOldCopy(f).then(
        () => { notify(`Removed the old copy from “${name}”.`, 6000); },
        (e: unknown) => { notify(`Couldn't remove the old copy from “${name}”: ${(e as Error)?.message ?? "error"}`, 12000); },
      ).finally(() => { release(); onDone?.(); });
    }, "Cancel", true).open();
}
