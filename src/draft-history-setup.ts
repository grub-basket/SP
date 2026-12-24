/** 0.721.0: the Draft history's side of the plugin: where its files are, which
 *  key a folder's entries use, and putting an entry back. Rules: draft-history.ts. */
import { DraftHistory, type HistoryKey } from "./draft-history";
import type StashpadPlugin from "./main";

export const DRAFT_HISTORY_ROOT = ".stashpad-draft-history";

export function createDraftHistory(plugin: StashpadPlugin): DraftHistory {
  // Until every key is known, a folder with one can look like it has none.
  let ready = false;
  void plugin.encryption.whenKeysReady().then(() => { ready = true; }, () => { /* nothing is recorded */ });
  const keyFor = (folder: string): HistoryKey => {
    if (!ready) return { state: "closed", unknown: true };
    const k = plugin.draftKey(folder);
    if (k.state === "none") return plugin.secureFolderOf(folder) ? { state: "closed" } : k;
    if (k.state === "closed") return { state: "closed" };
    const owner = plugin.encryption.owningFolder(folder);
    if (owner === null) { k.dek.fill(0); return { state: "closed" }; }
    return { ...k, owner };
  };
  return new DraftHistory({
    files: plugin.app.vault.adapter,
    root: DRAFT_HISTORY_ROOT,
    device: () => plugin.deviceId(),
    now: () => Date.now(),
    newId: () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    on: () => plugin.settings.draftHistory !== false,
    days: () => { const n = Number(plugin.settings.draftHistoryDays); return n > 0 ? n : 30; },
    keyFor,
    keyById: (id) => {
      const dek = plugin.encryption.openKeyById(id);
      if (dek) return { dek };
      // A secure folder's earlier key, from before Replace key.
      for (const f of plugin.encryption.ownKeyFolders()) {
        const now = plugin.encryption.getSecureKey(f);
        if (!now) continue;
        const old = now.previous?.find((k) => k.keyId === id)?.dek.slice();
        for (const k of now.previous ?? []) k.dek.fill(0);
        if (old) return { dek: old, current: { keyId: now.keyId, dek: now.dek } };
        now.dek.fill(0);
      }
      return null;
    },
    folderOfKey: (id) => ready ? plugin.encryption.folderPathByKeyId(id) : null,
  });
}
