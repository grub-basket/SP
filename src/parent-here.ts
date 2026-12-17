/** Is the note a note is under still there? (0.711.2) One answer for everything that
 *  would otherwise put it at Home for good: a note that arrives from another folder,
 *  one that is unlocked, and one that is restored from the trash. */
import type { App } from "obsidian";
import type { LockedFiles } from "./locked-files";
import { liveNotesById } from "./stash-package";

/** Whether the note `id` is in the Stashpad folder `folder` (its plain subfolders and
 *  the Stashpads inside it too, as its list shows those; not its archive or trash):
 *  readable, or possibly in a locked file. What can't be read may be it.
 *  `known`, `except`: LockedFiles.mayHold. */
export async function parentIsIn(app: App, locked: LockedFiles, folder: string, id: string, known: readonly string[] = [], except?: string): Promise<boolean> {
  const readable = async (): Promise<boolean> => {
    const unread: string[] = [];
    return (await liveNotesById(app, folder, true, unread)).has(id) || unread.length > 0;
  };
  // Looked for again after: it can be unlocked while the locked files are read.
  return await readable() || await locked.mayHold(id, folder, known, except) || await readable();
}
