import type StashpadPlugin from "../main";
import { NoteHistoryStore } from "../note-history";
import { readGoneId } from "../vault-versions";
import { storedVersions } from "./stored-versions";
import type { Look, ReadableItem, ReadableKind } from "./types";
import { notes, versionsItem, type VersionRef } from "./version-files";

/** Versions still readable after their note was encrypted: the disk refused to
 *  remove them, or a sync service brought them back. */
export const stuckVersions: ReadableKind = {
  id: "stuck-versions",
  heading: "Earlier versions that couldn't be removed",
  why: "Their notes are encrypted, but these are still on the disk: it refused to remove them, or a sync service brought them back.",
  count: (n) => `earlier versions of ${notes(n)} that couldn't be removed`,
  find: async (plugin, look) => [...await storedVersions(plugin, look, "stuck"), ...await inSecureFolders(plugin), ...await ofOrdinaryNotes(plugin, look)],
};

async function inSecureFolders(plugin: StashpadPlugin): Promise<ReadableItem[]> {
  const out: ReadableItem[] = [];
  for (const at of plugin.secureMarkerFolders()) {
    const { live, parked } = await plugin.history.stored(at);
    const refs = [...new Set([...live, ...parked])].map((id) => ({ at, id, label: `Note ${id}` }));
    if (refs.length) out.push(versionsItem(plugin, `secure:${at}`, at, refs));
  }
  return out;
}

/** Ordinary notes' versions go by the note's path: for one in an encrypted folder
 *  that path isn't shown. */
async function ofOrdinaryNotes(plugin: StashpadPlugin, look: Look): Promise<ReadableItem[]> {
  const { VAULT, GONE } = NoteHistoryStore, by = new Map<string, VersionRef[]>();
  for (const at of [VAULT, GONE]) {
    let ids: string[] = [];
    try { ids = await plugin.history.storedInVault(at); } catch { continue; }
    for (const id of ids) {
      const path = at === GONE ? readGoneId(id)?.path : id;
      if (!path || plugin.app.vault.getAbstractFileByPath(path)) continue;
      const low = path.toLowerCase(), folder = plugin.secureFolderOf(path) ?? look.whole.find((f) => low.startsWith(`${f.toLowerCase()}/`));
      if (!folder) continue;
      const refs = by.get(folder) ?? [];
      refs.push({ at, id, label: `Note ${refs.length + 1}` });
      by.set(folder, refs);
    }
  }
  return [...by].map(([folder, refs]) => versionsItem(plugin, `ordinary:${folder}`, folder, refs));
}
