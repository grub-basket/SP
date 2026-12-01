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
import { keySavePending, pendingKeyFolders, type SecureKeySaved } from "./secure-folder-rules";
import { notify } from "./notify";

const clean = (p: string): string => (p ?? "").trim().replace(/^\/+|\/+$/g, "");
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
export async function markRecoveryKeySaved(plugin: StashpadPlugin, folder: string, how: SecureKeySaved["how"]): Promise<void> {
  const f = clean(folder);
  const prefs = plugin.settings.folderEncPrefs ?? {};
  const cur = prefs[f];
  const m = cur?.secure;
  if (!m) return;
  hideNoticeFor(m.keyId);
  if (!keySavePending(m) && m.keySaved?.how === how) return;
  const keySaved: SecureKeySaved = { keyId: m.keyId, how, at: new Date().toISOString() };
  plugin.settings.folderEncPrefs = { ...prefs, [f]: { ...cur, secure: { ...m, keySaved } } };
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
  }).open();
}

/** Encryption settings' "Stop reminding…": the same typed-phrase confirm as the
 *  §5 screen's Skip, so the warnings can't be bypassed from settings. */
export function confirmSkipRecoveryKey(plugin: StashpadPlugin, folder: string, onDone?: () => void): void {
  const f = clean(folder);
  openSkipRecoveryKeyConfirm(plugin.app, baseName(f), async () => {
    await markRecoveryKeySaved(plugin, f, "skipped");
    onDone?.();
  });
}

/** One reminder notice for `folder` (replaces an old one for the same key). */
export function showRecoveryKeyReminder(plugin: StashpadPlugin, folder: string): void {
  const f = clean(folder);
  const m = plugin.settings.folderEncPrefs?.[f]?.secure;
  if (!keySavePending(m)) return;
  hideNoticeFor(m!.keyId);
  const n = plugin.notifications.show({
    message: `🔑 The recovery key for **${baseName(f)}** isn't saved yet. Save it in your password manager: it's the only way to open this secure folder on another device or after a reset.`,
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
  const folders = pendingKeyFolders(plugin.settings.folderEncPrefs);
  if (!folders.length) return;
  try { await plugin.encryption?.whenKeysReady?.(); } catch { /* fall through: the check below then says no */ }
  for (const f of folders) {
    if (!plugin.app.vault.getAbstractFileByPath(f)) continue;
    if (!plugin.encryption?.hasSavedRecoveryKey?.(f)) continue;
    showRecoveryKeyReminder(plugin, f);
  }
}
