// 0.618.0: secure folders step 3 — "save your recovery key" (design §5).
// "Remind me later" on the §5 screen leaves the folder's synced marker without
// `keySaved`; while that's so, this module reminds:
// - a notice at start-up, only on a device whose keychain has the key (the
//   only place it can be shown; step-3 Q4-A);
// - a list at the top of Encryption settings (src/settings.ts);
// - the first item of the folder's gear menu (src/folder-menu.ts).
// "I saved it" (paste-back matched) and "Skip" (typed phrase) set `keySaved`
// for the marker's CURRENT key id, which ends all three. The same shape as the
// 0.600.2 "encrypt again" reminder in src/folder-encryption-move.ts.
// The recovery key itself is never put in settings, a notice, a log or a URL:
// it's read from the keychain only when the §5 screen opens.
import type StashpadPlugin from "./main";
import { RecoveryKeyModal, openSkipRecoveryKeyConfirm } from "./modals";
import { keySavePending, keySavedIdFor, pendingKeyFolders, type SecureKeySaved, type SecureMarker } from "./secure-folder-rules";
import { notify } from "./notify";

// 0.639.0 (blind review): slashes only, as the create and convert flows store
// the folder (a name may start or end with a space); trimming missed its marker.
const clean = (p: string): string => (p ?? "").replace(/^\/+|\/+$/g, "");
const baseName = (p: string): string => clean(p).split("/").pop() || clean(p);

/** The visible reminder notice per marker, keyed by its key id (which follows
 *  the folder through renames, unlike its path). */
const openNotices = new Map<string, { hide(): void }>();

function hideNoticeFor(keyId: string | undefined): void {
  if (!keyId) return;
  openNotices.get(keyId)?.hide();
  openNotices.delete(keyId);
}

/** Record that the recovery key for `folder`'s CURRENT key was saved
 *  ("checked") or skipped. Ends every reminder for it. No-op without a marker. */
export async function markRecoveryKeySaved(plugin: StashpadPlugin, folder: string, how: SecureKeySaved["how"], opts: { typedToUnlock?: boolean } = {}): Promise<void> {
  const f = clean(folder);
  const prefs = plugin.settings.folderEncPrefs ?? {};
  const cur = prefs[f];
  const m = cur?.secure;
  if (!m) return;
  // 0.635.0 (review round 2): a device waiting to forget the folder's
  // secrets until the new recovery key is saved elsewhere does it now.
  // Typed into an unlock window: that window's own Replace / Keep / Forget
  // answer (0.634.1) is the person's latest word on this device, so the
  // earlier "forget" waiting here is dropped, not acted on.
  if (how === "checked") void plugin.secureRecoveryKeyChecked?.(f, { drop: !!opts.typedToUnlock });
  else plugin.secureRecoveryKeySkipped?.(f);           // review round 6: a skip drops it
  hideNoticeFor(m.keyId);
  // 0.635.0: the CURRENT key's id (a replaced key's line), not the marker's.
  const line = plugin.encryption?.secureKeyLine?.(f) ?? null;
  if (!keySavePending(m, line) && m.keySaved?.how === how) return;
  const keySaved: SecureKeySaved = { keyId: keySavedIdFor(m, line), how, at: new Date().toISOString() };
  plugin.settings.folderEncPrefs = { ...prefs, [f]: { ...cur, secure: { ...m, keySaved } } };
  await plugin.saveSettings();
}

/** 0.639.0: the folder's recovery key counts as "not saved yet" again (its
 *  marker loses `keySaved`), so every reminder applies. For "Make a recovery
 *  key…": the key id doesn't change, and a converted folder's marker records
 *  "skipped" for it (there was no recovery key to save). The marker merge
 *  stamps the change on save. No-op without a marker or a record. */
export async function clearRecoveryKeySaved(plugin: StashpadPlugin, folder: string, keyId?: string): Promise<void> {
  const f = clean(folder);
  const prefs = plugin.settings.folderEncPrefs ?? {};
  const cur = prefs[f];
  const m = cur?.secure;
  if (!m || !m.keySaved) return;
  // 0.639.0 (review round 21): only a record about `keyId` (the key a
  // recovery key is being added to): one about another key (a Replace key's,
  // synced in before its key file) is that key's, and stays.
  if (keyId !== undefined && m.keySaved.keyId !== keyId) return;
  const secure: SecureMarker = { keyId: m.keyId };
  plugin.settings.folderEncPrefs = { ...prefs, [f]: { ...cur, secure } };
  await plugin.saveSettings();
}

/** The §5 screen for a folder that already exists (reminder notice, gear
 *  menu, Encryption settings). Reads the key from this device's keychain. */
export function openSaveRecoveryKey(plugin: StashpadPlugin, folder: string, onDone?: () => void): void {
  const f = clean(folder);
  new RecoveryKeyModal(plugin.app, baseName(f), () => plugin.encryption.savedRecoveryKey(f), {
    canSkip: true,
    onChoice: (choice) => {
      if (choice === "saved") {
        void markRecoveryKeySaved(plugin, f, "checked").then(() => { notify(`Recovery key for “${baseName(f)}” checked. No more reminders.`); onDone?.(); });
      } else if (choice === "skipped") {
        void markRecoveryKeySaved(plugin, f, "skipped").then(() => onDone?.());
      }
    },
  }, { withPassword: plugin.encryption.secureHasOwnPassword(f) }).open();
}

/** Encryption settings' "Stop reminding…": the same typed-phrase confirm as the
 *  §5 screen's Skip, so the warnings can't be bypassed from settings. */
export function confirmSkipRecoveryKey(plugin: StashpadPlugin, folder: string, onDone?: () => void): void {
  const f = clean(folder);
  openSkipRecoveryKeyConfirm(plugin.app, baseName(f), async () => {
    await markRecoveryKeySaved(plugin, f, "skipped");
    onDone?.();
  }, { withPassword: !!plugin.encryption?.secureHasOwnPassword?.(f) });
}

/** One reminder notice for `folder` (replaces an old one for the same key). */
export function showRecoveryKeyReminder(plugin: StashpadPlugin, folder: string): void {
  const f = clean(folder);
  const m = plugin.settings.folderEncPrefs?.[f]?.secure;
  if (!keySavePending(m, plugin.encryption?.secureKeyLine?.(f))) return;
  hideNoticeFor(m!.keyId);
  const n = plugin.notifications.show({
    // 0.639.0 (blind review round 2): a folder with a password of its own
    // opens with that too, so the key isn't "the only way" in there.
    message: plugin.encryption?.secureHasOwnPassword?.(f)
      ? `🔑 The recovery key for **${baseName(f)}** isn't saved yet. Save it in your password manager, apart from your password: it opens this secure folder if you forget the password.`
      : `🔑 The recovery key for **${baseName(f)}** isn't saved yet. Save it in your password manager: it's the only way to open this secure folder on another device or after a reset.`,
    kind: "warning", category: "system", folder: f, duration: 0,
    actions: [
      { label: "Save it now", onClick: () => openSaveRecoveryKey(plugin, f) },
      { label: "Encryption settings", onClick: () => plugin.settingTab?.openSettingsPage("🔒 Encryption") },
    ],
  });
  if (n) openNotices.set(m!.keyId, n);
}

/** At start-up (called from onload, after the key index): one notice per
 *  secure folder still waiting, on devices whose keychain has its key. */
export async function remindUnsavedRecoveryKeys(plugin: StashpadPlugin): Promise<void> {
  if (!pendingKeyFolders(plugin.settings.folderEncPrefs).length && !hasSecureMarkers(plugin)) return;
  try { await plugin.encryption?.whenKeysReady?.(); } catch { /* fall through: the check below then says no */ }
  // 0.635.0: decided once the key files are known (a replaced key's line).
  const folders = pendingKeyFolders(plugin.settings.folderEncPrefs, (x) => plugin.encryption?.secureKeyLine?.(x) ?? null);
  for (const f of folders) {
    if (!plugin.app.vault.getAbstractFileByPath(f)) continue;
    if (!plugin.encryption?.hasSavedRecoveryKey?.(f)) continue;
    showRecoveryKeyReminder(plugin, f);
  }
}

/** 0.635.0: any secure marker in settings at all (the keys aren't known
 *  before whenKeysReady, so a replaced key can't be checked yet). */
function hasSecureMarkers(plugin: StashpadPlugin): boolean {
  return Object.values(plugin.settings.folderEncPrefs ?? {}).some((v) => !!v?.secure);
}
