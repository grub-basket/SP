import type { ComposerDraft } from "../types";
import type { ReadableItem, ReadableKind } from "./types";

const drafts = (n: number): string => (n === 1 ? "1 unsent draft" : `${n} unsent drafts`);

/** Drafts of a password-protected folder, saved while its key was closed. */
export const readableDrafts: ReadableKind = {
  id: "drafts",
  heading: "Unsent drafts of protected folders",
  why: "They were saved while the folder was locked, so they're readable in Stashpad's settings file. Unlocking the folder encrypts them.",
  count: (n) => `${drafts(n)} of a protected folder`,
  find: async (plugin) => {
    const by = new Map<string, ComposerDraft[]>();
    for (const d of plugin.draftsLeftReadable()) by.set(d.folder, [...(by.get(d.folder) ?? []), d]);
    return [...by].map(([folder, list]): ReadableItem => ({
      key: `drafts:${folder}`, size: list.length, where: folder, mark: list.map((d) => `${d.id} ${d.modified}`).sort().join("\0"), what: drafts(list.length),
      open: { label: "Open drafts", run: () => plugin.openComposerDrafts(folder) },
      encrypt: {
        label: "Unlock and encrypt",
        run: async () => {
          if (!(await plugin.ensureFolderUnlocked(folder))) return "";
          await plugin.openLockedDrafts();
          return plugin.draftsLeftReadable().some((d) => d.folder === folder) ? "They couldn't be encrypted, so they're still readable." : null;
        },
      },
      remove: {
        label: "Delete",
        warn: `${drafts(list.length)} ${list.length === 1 ? "is" : "are"} deleted for good. This can't be undone.`,
        run: async () => {
          const ids = new Set(list.map((d) => d.id));
          await plugin.deleteComposerDrafts([...ids]);
          return plugin.draftsLeftReadable().some((d) => ids.has(d.id)) ? "They couldn't be deleted, so they're still readable." : null;
        },
      },
    }));
  },
};
