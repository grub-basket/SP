// The Edit History plugin keeps the history of all notes in a few files of its
// own (`.edth`, one folder per device), so encrypting a note leaves its earlier
// text readable in them. Before anything is encrypted it's asked to put the
// history of those files next to each one (`<file>.edtz`), where it's encrypted
// with it as any companion, and to remove it from this device's files (others do
// the same once they sync). When a note
// is unlocked its `.edtz` comes back with it, and Edit History takes it in by
// itself. Its side: EditHistoryApi in that plugin's src/api.ts.
import type { App } from "obsidian";

export const EDIT_HISTORY_FILE_EXT = "edth";
const PACKED_EXT = ".edtz";
/** The fork's id, and the community store's. */
const PLUGIN_IDS = ["edit-history", "edit-history-antonio-tejada"];
const API_VERSION = 1;

interface EditHistoryApi {
  version: number;
  /** No history is saved while `task` runs, and it must never be called again
   *  inside it. Rejects without running it, with a message for the user. */
  lock<T>(paths: string[], task: () => Promise<T>): Promise<T>;
}

/** The history can't be taken out, so nothing was encrypted. */
export class EditHistoryRefusal extends Error {}

function enabledApi(app: App): EditHistoryApi | "none" | "off" {
  const plugins = (app as unknown as { plugins?: { plugins?: Record<string, { api?: Partial<EditHistoryApi> } | undefined> } }).plugins?.plugins ?? {};
  const found = PLUGIN_IDS.map((id) => plugins[id]).filter((p) => !!p);
  if (!found.length) return "off";
  const api = found.find((p) => p?.api?.version === API_VERSION && typeof p.api.lock === "function")?.api;
  return (api as EditHistoryApi | undefined) ?? "none";
}

const hasHistoryFiles = (app: App): boolean => app.vault.getFiles().some((f) => f.extension === EDIT_HISTORY_FILE_EXT);

/** Why nothing can be encrypted now, for an action that changes something before
 *  it gets to withEditHistory (it unlocks notes, or sets a password). */
export function editHistoryRefusal(app: App): string | null {
  const api = enabledApi(app);
  if (typeof api !== "string" || !hasHistoryFiles(app)) return null;
  return api === "off"
    ? "Edit History is turned off, and its files hold earlier versions of your notes that would stay readable. Turn it on, or delete its history folder if you don't need it, then try again. Nothing was changed."
    : "This version of Edit History can't encrypt the history of a note with it, so earlier versions would stay readable. Update Edit History and Stashpad, then try again. Nothing was changed.";
}

/** Why `folder` can't be encrypted as one file: it holds the history of every
 *  note in the vault, and other devices write in it. */
export function historyFolderRefusal(app: App, folder: string): string | null {
  return app.vault.getFiles().some((f) => f.extension === EDIT_HISTORY_FILE_EXT && f.path.startsWith(`${folder}/`))
    ? "Edit History keeps its files in this folder, so it can't be encrypted as a whole. Pick another history folder in its settings first." : null;
}

/** Run `task`, which encrypts the files that `filesOf` gives (every one whose
 *  history has to go with it), with their history next to them. Refuses when
 *  there is history that only an Edit History that's off, or another version,
 *  could take out. */
export async function withEditHistory<T>(app: App, filesOf: () => readonly string[] | Promise<readonly string[]>, task: () => Promise<T>): Promise<T> {
  const why = editHistoryRefusal(app), api = enabledApi(app);
  if (why) throw new EditHistoryRefusal(why);
  if (typeof api === "string") return task();
  let started = false;
  try {
    const paths = new Set(await filesOf());
    return await api.lock([...paths], async () => {
      // It may have waited for another lock. What was renamed or added since
      // has its history somewhere else.
      if ((await filesOf()).some((p) => !paths.has(p) && packedHistoryOwner(p) === null)) throw new Error("Some of these files were renamed or added just now, so try again.");
      started = true;
      return task();
    });
  } catch (e) {
    if (started) throw e;
    throw new EditHistoryRefusal(`${(e as Error).message.replace(/\.?$/, ".")} Nothing was changed.`);
  }
}

/** The companion extensions to encrypt, from the setting. Edit History's own is
 *  always one while it has files here: withEditHistory puts the history in them. */
export function lockCompanionExts(app: App, exts: readonly string[] | undefined): string[] {
  const all = [...(exts ?? [])];
  const has = all.some((e) => `.${(e ?? "").trim().replace(/^\./, "")}`.toLowerCase() === PACKED_EXT);
  return has || (typeof enabledApi(app) === "string" && !hasHistoryFiles(app)) ? all : [...all, PACKED_EXT];
}

/** Where Edit History puts the history of `path`. */
export const packedHistoryPath = (path: string): string => `${path}${PACKED_EXT}`;
/** The file that the history in `path` is of, or null if it isn't one. */
export const packedHistoryOwner = (path: string): string | null => path.endsWith(PACKED_EXT) ? path.slice(0, -PACKED_EXT.length) : null;
