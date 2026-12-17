/** The version files of the Stashpads that belong to a locked note. */
import type StashpadPlugin from "../main";
import type { LockedFile } from "../locked-files";
import { versionsOf } from "./rules";
import type { Look, ReadableItem } from "./types";
import { versionsItem, type VersionRef } from "./version-files";

export async function storedVersions(plugin: StashpadPlugin, look: Look, kind: "old" | "stuck"): Promise<ReadableItem[]> {
  const out: ReadableItem[] = [];
  if (!look.locked.length) return out;
  for (const folder of new Set([...look.folders, ...look.locked.filter((l) => !l.deleted && !l.raw).map((l) => l.dir)])) {
    if (plugin.secureFolderOf(folder)) continue;
    const { live, parked } = await plugin.history.stored(folder);
    const refs: VersionRef[] = [], files = new Set<LockedFile>();
    let unsure = 0;
    for (const id of new Set([...live, ...parked])) {
      const of = versionsOf(id, folder, look);
      if (of?.kind !== kind) continue;
      if (!of.sure) unsure++;
      for (const l of of.files) files.add(l);
      refs.push({ at: folder, id, label: `Note ${id}` });
    }
    if (!refs.length) continue;
    const can = [...files].some((l) => !l.deleted && !l.raw);
    out.push(versionsItem(plugin, `${kind}:${folder}`, folder, refs, {
      note: unsure ? `${unsure === refs.length ? (unsure === 1 ? "It" : "They") : `${unsure} of them`} may also belong to ${unsure === 1 ? "a note that was" : "notes that were"} deleted.` : undefined,
      ...(can ? { seal: { look, files: [...files] } } : {}),
    }));
  }
  return out;
}
