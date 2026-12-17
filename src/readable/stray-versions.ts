import { homeOf, strayId } from "./rules";
import type { ReadableItem, ReadableKind } from "./types";
import { notes, versionsItem, type VersionRef } from "./version-files";

/** Versions of a note whose id has a slash in it (written by hand or by another
 *  app): they're outside the folder versions are kept in, so no look round finds them. */
export const strayVersions: ReadableKind = {
  id: "stray-versions",
  heading: "Earlier versions outside their usual folder",
  why: "The ids of these encrypted notes have a slash in them, which put their versions somewhere else.",
  count: (n) => `earlier versions of ${notes(n)} in an unusual place`,
  find: async (plugin, look) => {
    const by = new Map<string, VersionRef[]>(), out: ReadableItem[] = [];
    for (const [id, files] of look.holds) {
      if (!strayId(id) || look.notes.has(id)) continue;
      for (const folder of new Set(files.flatMap((l) => [l.dir, homeOf(l.dir, look.folders)]))) {
        // Only a file that has versions in it: one in a folder of yours can be anything.
        if (!(await plugin.history.everything(folder, id)).length) continue;
        const refs = by.get(folder) ?? [];
        refs.push({ at: folder, id, label: `Note ${id}` });
        by.set(folder, refs);
      }
    }
    for (const [folder, refs] of by) out.push(versionsItem(plugin, `stray:${folder}`, folder, refs));
    return out;
  },
};
