// 0.634.1: the words for the unlock window's "this device already has it
// saved" choice (Replace it / Keep the saved one / Forget it on this device).
// User decisions 2026-12-02: Replace by default; Forget removes the saved
// password and Stashpad's backup copies of it for real; on a secure folder it
// removes the saved recovery key too, except while that folder's "recovery
// key not saved yet" reminder is on; and the window must stress that
// forgetting may leave copies elsewhere (system backups, other devices,
// copies of the vault). Pure (no `obsidian`), so the wording is unit-tested.
import { keySavePending, type SecureMarker } from "./secure-folder-rules";

const ELSEWHERE = "This may not remove every copy: your system or keychain may keep backups of its own (Time Machine, iCloud Keychain and the like), another device may have it saved, and backups or copies of this vault or of Obsidian's settings may hold one too.";

/** The window's `savedChoice` for a folder whose key `owner` owns. `prefs` is
 *  settings' folderEncPrefs (only the secure marker is read). `line`
 *  (0.635.0): the folder's key line on this device
 *  (EncryptionService.secureKeyLine), so after a Replace key the reminder
 *  rule judges the CURRENT key's recovery key, not the marker's first key.
 *  `noRecoveryKey` (0.639.0): a secure folder that opens with the person's
 *  own password and has no recovery key (a converted folder): worded like an
 *  ordinary folder, since there's no recovery key to mention or to lose. */
export function unlockSavedChoice(
  secure: boolean,
  owner: string,
  prefs: Record<string, { secure?: SecureMarker } | undefined>,
  line?: readonly string[] | null,
  noRecoveryKey = false,
  recoveryKeyHere = true,
): { heading: string; forgetNote: string; forgetBlocked: string | null } {
  if (!secure || noRecoveryKey) {
    return {
      heading: "This device already has a password saved for this folder.",
      forgetNote: `Forgets this folder's password on this device, with the backup copies Stashpad kept in its keychain. ${ELSEWHERE} The password still opens the folder wherever it's typed.`,
      forgetBlocked: null,
    };
  }
  return {
    heading: "This device already has this folder's password or recovery key saved.",
    forgetNote: `Forgets this folder's password and its recovery key on this device, with the backup copies Stashpad kept in its keychain. “Show recovery key” stops working here, so make sure the recovery key is saved somewhere else. ${ELSEWHERE} The password and the recovery key still open the folder wherever they're typed.`,
    // 0.639.0 (review round 64): only on a device that holds a recovery key
    // (`recoveryKeyHere`): one that never had it can't hold its only copy,
    // and "Save it…" there finds nothing, so the advice couldn't be followed.
    forgetBlocked: keySavePending(prefs[owner]?.secure, line) && recoveryKeyHere
      ? "Forget isn't available while the “recovery key not saved yet” reminder is on: this device may hold the only copy of the recovery key. Save it first (Settings → Encryption, with the folder selected)."
      : null,
  };
}
