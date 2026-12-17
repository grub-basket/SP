// 0.634.0: secure folders step 7 — "Set your own password" and the second half
// of "Forgot your password? Use the recovery key" (design §4, Q2-A, Q3-A).
// The window that asks for the password; the work is
// EncryptionService.setSecureFolderPassword. Opened from the folder's row in
// Settings → Encryption and, after the recovery key opened a folder that has a
// password of its own, from the unlock window (plugin.ensureFolderUnlocked).
// Nothing typed here is kept anywhere but the key file (as a lock, Argon2id)
// and this device's keychain; notices name the folder, never the password.
import type StashpadPlugin from "./main";
import { EncryptionPasswordModal, RecoveryKeyModal } from "./modals";
import { SECURE_PASSWORD_MIN, securePasswordProblem } from "./recovery-key";
import { clearRecoveryKeySaved, markRecoveryKeySaved } from "./secure-key-reminder";
import { MAKE_RK_UNKNOWN, REWRITE_STALE } from "./folder-keystore";
import { notify } from "./notify";
import { ownPasswordBusy, replaceKeyBusy } from "./secure-busy";

/** 0.639.0: "change-no-key" = "Change password…" for a converted folder that
 *  opens with the person's own password and has no recovery key. */
export type OwnPasswordReason = "set" | "change" | "forgot" | "change-no-key";

// Slashes only: the service's cleanFolder doesn't trim spaces either, and a
// folder name may start or end with one (review round 2).
const clean = (p: string): string => (p ?? "").replace(/^\/+|\/+$/g, "");
const baseName = (p: string): string => clean(p).split("/").pop() || clean(p);

/** Folders with a set-password window open, or about to (review round 7).
 *  Round 62: shared (secure-busy.ts), so Replace key can refuse while it's held. */
const openFor = ownPasswordBusy;

/** The window's words for each way in. A change must keep the honest limit
 *  (an old key file plus the old password still opens the folder). `keeps`:
 *  this device keeps the folder's password in its keychain; "kept" (0.634.1):
 *  the person chose "Keep the saved one" in this flow's unlock window. */
export function ownPasswordWords(reason: OwnPasswordReason, name: string, keeps: boolean | "kept"): { title: string; intro: string; submit: string } {
  const lock = "The recovery key keeps working, so keep it safe. Nothing in the folder is rewritten: only the lock on its key changes.";
  const here = keeps === "kept"
    ? "As you chose, this device keeps what it had saved; your new password isn't saved here."
    : keeps
    ? "This device keeps your password in its keychain."
    : "This device doesn't keep this folder's password in its keychain, so you'll type yours here each time.";
  if (reason === "change-no-key") {
    return {
      title: `Change the password for “${name}”`,
      intro: `Choose a new password of at least ${SECURE_PASSWORD_MIN} characters. This folder has no recovery key, so the new password will be the only way to open it: save it in your password manager first. Nothing in the folder is rewritten: only the lock on its key changes. Your old password stops working once this change reaches your other devices; each of them then asks for the new one. This doesn't lock out someone who has an old copy of this folder's key file and the old password: for that, use “Replace key” in Encryption settings. ${here}`,
      submit: "Change password",
    };
  }
  if (reason === "change") {
    return {
      title: `Change your password for “${name}”`,
      intro: `Choose a new password of at least ${SECURE_PASSWORD_MIN} characters. ${lock} Your old password stops working once this change reaches your other devices: one that also saved the recovery key keeps opening the folder with it, and one that saved only the old password asks for the new one. This doesn't lock out someone who has an old copy of this folder's key file and the old password: for that, use “Replace key” in Encryption settings. ${here}`,
      submit: "Change password",
    };
  }
  if (reason === "forgot") {
    return {
      title: `Choose a new password for “${name}”`,
      intro: `The recovery key opened the folder. Choose a new password of at least ${SECURE_PASSWORD_MIN} characters to open it with from now on. The recovery key stays the same and keeps working. Your forgotten password stops working once you set a new one; if you cancel, it keeps working. ${here}`,
      submit: "Set password",
    };
  }
  return {
    title: `Set your own password for “${name}”`,
    intro: `Choose a password of at least ${SECURE_PASSWORD_MIN} characters to open this folder with. ${lock} Your other devices keep opening it with the recovery key they saved. ${here}`,
    submit: "Set password",
  };
}

/** Open the "Set your own password" window for the secure folder `folder`.
 *  `onDone` runs after a password was set (e.g. to redraw settings).
 *  `opts.remember`: the "Remember on this device" box from the unlock window
 *  of the same flow (the Forgot link), so an unticked box is respected.
 *  `opts.keepSaved` (0.634.1): "Keep the saved one" was picked there, so the
 *  keychain isn't touched. */
/** 0.639.0 (review round 39): after Make's key-file write reached only this
 *  device's hidden file, a persistent notice with a button that writes the
 *  file again (both copies); offered again if that fails too. */
function offerRewrite(plugin: StashpadPlugin, folder: string, name: string, made: { keyId: string; slotId: string; copyText: string | null }): void {
  notify(`“${name}”'s recovery key works on this device, but the copy of its key file that syncs to your other devices couldn't be updated.`, {
    duration: 0,
    kind: "warning",
    actions: [{
      label: "Write it again",
      onClick: async () => {
        // Review round 65: under the one-window mark, so it can't run while
        // a password change (or Make, or Replace key) is saving on this
        // folder: its write would undo that change (same key id, higher rev).
        // Round 66: the marks under the folder's path NOW (rewriteKeyFile
        // finds it by its key; a rename since would check the old name).
        const at = plugin.encryption.folderOfKeyFile(made.keyId) ?? folder;
        if (openFor.has(at) || replaceKeyBusy.has(at)) {
          notifyBusy(name);
          offerRewrite(plugin, folder, name, made);
          return;
        }
        const release = openFor.hold(at);
        try {
          const r = await plugin.encryption.rewriteKeyFile(made);
          notify(r === "current"
            ? `“${name}”'s key file had already caught up; your other devices get the recovery key once it syncs.`
            : `“${name}”'s key file was written again; your other devices get the recovery key once it syncs.`, 8000);
        } catch (e) {
          const msg = (e as Error)?.message ?? "error";
          // Round 40: a newer key file since: nothing to write, no new offer.
          if (msg === REWRITE_STALE) { notify(`“${name}”: ${msg}`, 15000); return; }
          notify(`Couldn't write “${name}”'s key file: ${msg}`, 10000);
          // Round 41: a failed write may have changed the copy; offer again
          // only while it's still what Make left (else "changed since").
          offerRewrite(plugin, folder, name, made);
        } finally { release(); }
      },
    }],
  });
}

/** Review rounds 31-32: a click while the folder's one-window mark is held
 *  (Make a recovery key, or a password window) says so instead of nothing. */
function notifyBusy(name: string): void {
  notify(`“${name}” is still being worked on (a recovery key or a password change). Try again once that's done.`, 6000);
}

export async function openSecureOwnPassword(plugin: StashpadPlugin, folder: string, reason: OwnPasswordReason, onDone?: () => void, opts: { remember?: boolean; keepSaved?: boolean } = {}): Promise<void> {
  const f = clean(folder);
  const name = baseName(f);
  // Review round 7: one window per folder. The window now opens after a
  // check (below), with nothing on screen meanwhile, so a second click could
  // open a second one whose wording predates the first one's change.
  if (openFor.has(f)) { notifyBusy(name); return; }
  // (Round 63: no Replace key check here. Round 62's race is Make's `-rk`
  // rollback alone; a password change that meets a Replace key is refused
  // by write(). And Continue holds the Replace key mark while its unlock
  // window's "Forgot your password?" follow-up opens this window.)
  const release = openFor.hold(f);
  let words: ReturnType<typeof ownPasswordWords>;
  try {
    // Async since review round 6: an entry under the folder's old name counts
    // only if it still opens the key (one Argon2id run, only when one exists).
    words = ownPasswordWords(reason, name, opts.keepSaved ? "kept" : await plugin.encryption.secureKeychainKeeps(f, opts));
  } catch (e) { release(); notify((e as Error).message); return; }
  // Review round 8: the window can be closed (Cancel, Esc, the backdrop)
  // while a save is still running ("Working…"); the mark is then released
  // only when that save ends, so a second window can't open mid-save.
  let saving = false, closed = false;
  new EncryptionPasswordModal(plugin.app, {
    onCancel: () => { closed = true; if (!saving) release(); },
    mode: "setup",
    offerKeychain: false,          // follows what this device already does (see setSecureFolderPassword)
    title: words.title,
    intro: words.intro,
    submitText: words.submit,
    minLength: SECURE_PASSWORD_MIN,
    // Review round 2: not copied by itself (clipboard history apps and
    // Universal Clipboard keep or send what's copied); the field's own Copy
    // button copies it when the person asks.
    copyGenerated: false,
    generatedNotice: "Generated. Press Copy to put it in your password manager before you set it, or Show to read it.",
    // Review round 33: nothing copies a generated one by itself, and with no
    // recovery key (or on a device that doesn't keep it) it could otherwise
    // exist nowhere once the folder locks. Every secure-folder password window.
    requireGeneratedSeen: reason === "change-no-key"
      ? "This password will be the only way into the folder. Press Copy and put it in your password manager (or Show and write it down) before you set it."
      : "Press Copy and put it in your password manager (or Show and write it down) before you set it.",
    // An own password is only ever set with Argon2id
    // (FolderKeystore.setOwnPassword refuses the PBKDF2 fallback), so the
    // usual "falls back to PBKDF2" line would be wrong here.
    suiteText: "Locked with Argon2id + AES-256-GCM. If this device can't run Argon2id at that moment, the password isn't set and nothing changes.",
    onSubmit: async ({ next }) => {
      if (!next) return "Enter a password.";
      const problem = securePasswordProblem(next);
      if (problem) return problem;
      let r: Awaited<ReturnType<typeof plugin.encryption.setSecureFolderPassword>>;
      saving = true;
      try { r = await plugin.encryption.setSecureFolderPassword(f, next, opts); }
      catch (e) {
        // Review round 47: the window may have been closed while it said
        // "Working…" (allowed, round 8); its error line is gone then, so the
        // outcome (e.g. "your new password is now in effect…") is a notice.
        const msg = (e as Error).message;
        if (closed) notify(`“${name}”: ${msg}`, 0);
        return msg;
      }
      finally { saving = false; if (closed) release(); }
      // 0.639.0: a folder with no recovery key says so instead.
      const lines = [r.noRecoveryKey
        ? `Password for “${name}” changed. It's the only way to open this folder: keep it safe, or make a recovery key in Encryption settings.`
        : r.changed
        ? `Password for “${name}” changed. The recovery key still opens it too.`
        : `Password for “${name}” set. The recovery key still opens it too.`];
      if (r.keychain === "kept") lines.push("As you chose, this device keeps what it had saved; your new password isn't saved here.");
      else if (r.keychain === "failed") lines.push("It couldn't be saved in this device's keychain, so you'll type it here each time.");
      else if (r.keychain === "not-kept") lines.push("This device doesn't keep this folder's password, so you'll type it here each time.");
      if (!r.recoveryKeyHere && !r.noRecoveryKey) lines.push("This device doesn't have the recovery key saved, so “Show recovery key” won't work here. Keep your own copy of it safe.");
      // Confirming round (g): the new password didn't reach the folder's
      // synced key file, so other devices still use the old one. Stays up.
      // Fix review 7: when the copy holds another device's change, setting it
      // again here doesn't help until sync settles; say that instead.
      if (!r.copyCurrent) lines.push(r.copyElsewhere
        ? `But the folder's synced key file holds a change made on another device, so your other devices don't get this password, and this device may switch to that change after a restart${r.noRecoveryKey ? " (keep the old password until this is settled)" : ""}. Once sync has finished on all of them, check which password opens the folder on each before changing it again.`
        : `But the folder's synced key file couldn't be updated, so your other devices still open it with the old password${r.noRecoveryKey ? " (keep it until this is fixed)" : ""}. Set the new password again once this device can save to the folder.`);
      notify(lines.join(" "), {
        duration: !r.copyCurrent ? 0 : lines.length > 1 || r.noRecoveryKey ? 15000 : 6000,
        // 0.684.0: the offer, not only the words.
        actions: r.noRecoveryKey ? [{ label: "Make a recovery key…", onClick: () => { void openMakeRecoveryKey(plugin, f); } }] : undefined,
      });
      release();
      onDone?.();
      return null;
    },
  }).open();
}

/** 0.639.0: Settings' "Make a recovery key…" for a converted secure folder
 *  that opens with the person's own password and has no recovery key
 *  (EncryptionService.secureNoRecoveryKey). Opens the folder first if it's
 *  locked, adds the new lock (EncryptionService.addSecureRecoveryKey: the
 *  same key, nothing encrypted again, the password keeps working), marks the
 *  reminder pending, then shows the §5 "save your recovery key" screen with
 *  the new key. Shares the one-window-per-folder mark with the password
 *  windows, so the two can't run on one folder at once. The key is never put
 *  anywhere but the key file (as a lock) and this device's keychain. */
export async function openMakeRecoveryKey(plugin: StashpadPlugin, folder: string, onDone?: () => void): Promise<void> {
  const f = clean(folder);
  const name = baseName(f);
  // Review round 31: say so rather than ignore a second click while this (or
  // a password window for the folder) is still working.
  const busy = (): void => { notifyBusy(name); };
  if (openFor.has(f)) { busy(); return; }
  // Round 62: a Replace key window open (not yet running) counts too.
  if (replaceKeyBusy.has(f) || plugin.isSecureReplacing(f) || plugin.isSecureRekeyRunning(f)) {
    notify(`“${name}” is having its key replaced. Make the recovery key once that's done.`);
    return;
  }
  // Review round 6: the "saved / skipped / remind me" record and the reminders
  // live in this folder's synced secure-folder settings. A device that only
  // knows the folder is secure from its Home note (settings not synced here)
  // couldn't record or remind, nor forget a kept key after it's saved.
  if (!plugin.settings.folderEncPrefs?.[f]?.secure) {
    notify(`This device doesn't have “${name}”'s secure-folder settings (they haven't synced here), so it can't keep track of a new recovery key. Make it on a device that has them.`, 12000);
    return;
  }
  // Round 18: refused at once when the folder has a recovery key by now
  // (made on another device): this window was drawn from an older view.
  if (!plugin.encryption.secureNoRecoveryKey(f)) {
    notify(`“${name}” has a recovery key now (made on another device, probably). Look at it again in Encryption settings.`, 10000);
    onDone?.();
    return;
  }
  let r: { recoveryKey: string; wasForgotten: boolean; keyId: string; copyPending: boolean; copyStale: boolean; copyUnknown: boolean; slotId: string; copyText: string | null };
  // Round 17: opened here only to make the key → locked again on the way out
  // (when no secure session has it open), or it would stay unlocked with no
  // idle lock.
  let openedHere = false, release: (() => void) | null = null;
  let prog: { hide(): void } | null = null;
  // Review round 33: by the key opened here, at wherever it is now: a rename
  // meanwhile (here or by sync) moves the unlocked key to the new path, and
  // locking the old path would leave it open with no idle lock.
  let openedKeyId: string | null = null;
  const relock = (): void => {
    if (!openedHere) return;
    // Round 38: the key opened here isn't unlocked anywhere any more (locked
    // already, or replaced meanwhile): nothing to lock. Falling back to the
    // path would lock whatever key it has now, e.g. a Replace key's.
    if (openedKeyId) { const now = plugin.encryption.unlockedPathOfKey(openedKeyId); if (now) plugin.lockKeyIfNoSession(now); return; }
    plugin.lockKeyIfNoSession(f);
  };
  try {
    // Round 18: the one-window mark is taken AFTER the unlock: the unlock
    // window's "Forgot your password?" follow-up opens the password window,
    // which shares the mark and would otherwise return without a word. (The
    // unlock window is modal, so this button can't be pressed again under it.)
    if (!plugin.encryption.isFolderUnlocked(f)) {
      const dek = await plugin.ensureFolderUnlocked(f);
      if (!dek) return;
      dek.fill(0);
      openedHere = true;
      openedKeyId = plugin.encryption.unlockedKeyIdOf(f);
      // Round 23: the unlock re-read the key file. If it has a recovery key
      // by now (made on another device), step aside: no mark and no re-lock,
      // so the unlock window's "Forgot your password?" follow-up (scheduled
      // to run just after this) finds the folder open and the mark free.
      if (!plugin.encryption.secureNoRecoveryKey(f)) {
        notify(`“${name}” has a recovery key now (made on another device, probably). Look at it again in Encryption settings.`, 10000);
        // Review round 58: locked again unless that follow-up took over (it
        // runs first, from a timer set before this; it takes the mark at
        // once). The window usually had no Forgot link (it was drawn for a
        // password-alone folder), and then nothing else would lock the key.
        // Round 61: and if it did take over, once it's closed (cancelled
        // included): checked every second, for up to 30 minutes. A folder
        // opened in a view meanwhile isn't locked (lockKeyIfNoSession).
        let tries = 0;
        const tick = (): void => {
          // 0.669.1: at wherever the folder is now (the mark moves with it).
          if (!openFor.has((openedKeyId && plugin.encryption.unlockedPathOfKey(openedKeyId)) || f)) { relock(); return; }
          if (++tries < 1800) window.setTimeout(tick, 1000);
        };
        window.setTimeout(tick, 0);
        onDone?.();
        return;
      }
    }
    // Round 19: another window holds the mark: leave the key as it is (that
    // one may be using it; it locks again itself if it opened it).
    if (openFor.has(f)) { busy(); return; }
    // Round 62: a Replace key window opened meanwhile (the unlock window was
    // up). Left open for it, as round 19 leaves it for another window (it
    // needs the folder open); Known: nothing locks it after that window closes.
    if (replaceKeyBusy.has(f)) { notify(`“${name}” is having its key replaced. Make the recovery key once that's done.`); return; }
    release = openFor.hold(f);
    // Round 31: making the key can take a while (one Argon2id run per value
    // saved on this device, to answer as auto-unlock would): say so, as
    // Replace key does, until the save screen (or an error) replaces it.
    prog = notify(`Making a recovery key for “${name}”…`, 0);
    // Round 7: the reminder is marked pending just before the key file is
    // written (beforeWrite), not after: while the folder has no recovery key
    // every reminder stays hidden, so marking it early is harmless.
    // Round 8: on a device that doesn't keep the password, the forget-after-
    // saving is arranged here too, before the write (a double failure there
    // never reaches the screen below).
    r = await plugin.encryption.addSecureRecoveryKey(f, {
      beforeWrite: async ({ keepsHere, keyId }) => {
        // Review round 48: the forget / skip helpers act on the folder's
        // CURRENT key (the index); a Replace key that loaded meanwhile would
        // get them instead (and Make's write is then refused anyway, so
        // nothing would take them back). Only for the key Make works on.
        if (plugin.encryption.secureKeyLine(f)?.[0] !== keyId) return;
        if (!keepsHere) plugin.forgetSecureKeyWhenSaved(f);
        // Round 16: a device that keeps the password drops a forget left
        // armed by an earlier attempt whose outcome was unknown (it would
        // otherwise fire on "I saved it" and remove what's kept here).
        else plugin.secureRecoveryKeySkipped(f);
        await clearRecoveryKeySaved(plugin, f, keyId);   // round 21: this key's record only
      },
      // Round 9: the key file was put back as it was (no recovery key): the
      // record goes back to "skipped" (nothing to remind about), which also
      // drops a forget arranged above (secureRecoveryKeySkipped).
      // Round 14: only for the key this call worked on: a Replace key that
      // landed meanwhile (the write's refusal) keeps its own reminder.
      afterRollback: async (keyId) => {
        if (plugin.encryption.secureKeyLine(f)?.[0] !== keyId) return;
        // Round 57: undo only what this device arranged: the forget-after-
        // saving (device-local). No synced "skipped" record any more: it
        // couldn't tell the record beforeWrite cleared from one another
        // device's successful Make cleared (Make keeps the key id), and
        // stamped now it switched that device's reminder off everywhere. The
        // folder still has no recovery key here, so its reminders are hidden
        // anyway, and a recovery key arriving from elsewhere reminds as it should.
        plugin.secureRecoveryKeySkipped(f);
      },
    });
  } catch (e) {
    prog?.hide();
    release?.();                  // never another window's mark
    // Round 15: an unknown outcome isn't a failure; it's shown as it is.
    const msg = (e as Error)?.message ?? "error";
    notify(msg === MAKE_RK_UNKNOWN ? `“${name}”: ${msg}` : `Couldn't make a recovery key for “${name}”: ${msg}`, msg === MAKE_RK_UNKNOWN ? 20000 : 12000);
    relock();
    onDone?.();
    return;
  }
  prog?.hide();
  // Round 38: the lock is in this device's key file, but the copy that syncs
  // to other devices couldn't be written (twice).
  // Round 39: a button that writes it again (the earlier advice, "Change your
  // password…" with the current one, failed for a converted folder's
  // password under the secure minimum).
  // Round 52: a copy changed elsewhere meanwhile gets no button (writing
  // over it would undo that change); once this device has that change, the
  // folder reads as "no recovery key" again and Make can be run again.
  // Round 54: the copy couldn't be read, so Stashpad can't tell whether it's
  // safe to write over: no button. Replace key (offered for this folder now
  // that it has a recovery key) gives every device one new key file.
  if (r.copyPending && r.copyUnknown) {
    notify(`“${name}”'s recovery key works on this device, but Stashpad couldn't read the copy of its key file that syncs to your other devices, so it may not have the recovery key. Your password still opens the folder everywhere. To give every device the recovery key, use “Replace key…” in Encryption settings.`, 0);
  } else if (r.copyPending && r.copyStale) {
    // Round 55: "Make again once this device has that change" never comes
    // when both files have the same revision (this device keeps its own):
    // Replace key is offered either way and gives every device one key file.
    notify(`“${name}”'s recovery key works on this device, but the copy of its key file that syncs to your other devices was changed elsewhere meanwhile, so Stashpad left it as it is. Your devices may now open it differently: to give every device the same key file again, use “Replace key…” in Encryption settings.`, 0);
  } else if (r.copyPending) offerRewrite(plugin, f, name, { keyId: r.keyId, slotId: r.slotId, copyText: r.copyText });
  // The folder has a recovery key now; until the person answers below it
  // counts as "not saved yet" (marked just before the write, above), so a
  // closed window or a quit still reminds.
  new RecoveryKeyModal(plugin.app, name, async () => r.recoveryKey, {
    canSkip: true,                                     // addSecureRecoveryKey checked it's in the keychain
    firstKey: true,
    onChoice: (c) => {
      r.recoveryKey = "";
      release?.();
      relock();
      // Review round 32: the answer is about the key made here. If the folder
      // has another key by now (Replace key on another device, while this
      // screen was open), recording it would land on THAT key's record (and,
      // stamped later, win the merge), silencing a reminder about a recovery
      // key nobody saved. Record nothing and say so; that key's reminder stands.
      if (plugin.encryption.secureKeyLine(f)?.[0] !== r.keyId) {
        // (Also when the folder moved meanwhile: no key line at the old path.)
        notify(`“${name}” changed while this window was open (a new key from another device, or the folder moved), so this answer wasn't recorded. Encryption settings still reminds you about any recovery key not saved yet.`, 12000);
        onDone?.();
        return;
      }
      // As Replace key (0.635.0): this device had been told to forget the
      // folder's secrets (0.634.1). The new key is kept here until it's
      // checked as saved elsewhere, then forgotten again; never after Skip.
      if (r.wasForgotten && (c === "saved" || c === "later")) plugin.forgetSecureKeyWhenSaved(f);
      // Round 61: "later" (and closing) saves settings too: beforeWrite's
      // cleared record ("not saved yet") may not have reached disk if that
      // save failed, and after a restart the old record would hide the
      // reminder for this recovery key.
      const recorded = c === "saved" || c === "skipped"
        ? markRecoveryKeySaved(plugin, f, c === "saved" ? "checked" : "skipped")
        : plugin.saveSettings();
      // Round 25: the closing notices and the redraw run even if saving the
      // answer to settings fails (with a notice saying so).
      void recorded.then(() => true, (e: unknown) => {
        notify(`Your answer for “${name}” couldn't be saved in Stashpad's settings (${(e as Error)?.message ?? "error"}); it may ask again.`, 10000);
        return false;
      }).then(() => {
        // Round 56: when the synced copy didn't get the new lock (the notice
        // shown with the save screen), "both open the folder" holds on this
        // device only.
        const both = r.copyPending
          ? "On this device your password and the recovery key both open the folder; your other devices may not have the recovery key yet (see the other notice)."
          : "Your password and the recovery key both open the folder.";
        if (c === "saved") notify(`Recovery key for “${name}” made and checked. ${both}`, r.copyPending ? 15000 : 8000);
        else notify(`Recovery key for “${name}” made. ${both}${c === "later" ? " You'll be reminded to save it." : ""}`, r.copyPending ? 15000 : 8000);
        if (r.wasForgotten && c === "skipped") notify(`You chose not to save the recovery key for “${name}” elsewhere, so this device keeps it in its keychain: it may be its only copy.`, 12000);
        // Round 5: say what the interim means on a device that doesn't keep
        // the folder's password (the unlock window and the password window
        // count the kept key as "this device keeps it" until then).
        else if (r.wasForgotten && c === "later") notify(`This device doesn't keep “${name}”'s password, so it keeps the recovery key only until you've saved it elsewhere (Encryption settings → “Save it…”), then forgets it here again. Until then the unlock window may offer to save what you type.`, 15000);
        onDone?.();
      });
    },
  }).open();
}
