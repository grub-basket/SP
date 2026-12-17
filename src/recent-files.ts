/** Obsidian's recent-files list (saved in `.obsidian/workspace.json`) keeps the path of
 *  every file it saw, deleted or not (its tracker handles renames, not deletes), and a
 *  note's file is named after its title. Internal (there is no public way to change it):
 *  best effort, never fatal. Moved here from secure-convert-run.ts in 0.712.3. */
import type { App } from "obsidian";

/** Drop the paths for which `ours` is true and whose file is gone, or for which
 *  `always` is true, then save the layout. */
export async function forgetRecentFiles(app: App, ours: (path: string) => boolean, always: (path: string) => boolean = () => false): Promise<void> {
  try {
    const list = (app.workspace as unknown as { recentFileTracker?: { lastOpenFiles?: unknown } }).recentFileTracker?.lastOpenFiles;
    if (!Array.isArray(list)) return;
    const drop = new Set<unknown>();
    for (const p of [...list] as unknown[]) if (typeof p === "string" && ours(p) && (always(p) || !(await app.vault.adapter.exists(p)))) drop.add(p);
    if (!drop.size) return;
    list.splice(0, list.length, ...(list as unknown[]).filter((p) => !drop.has(p)));
    app.workspace.requestSaveLayout();
  } catch { /* Obsidian's own list; nothing of ours depends on it */ }
}
