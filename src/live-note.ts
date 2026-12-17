/* The file a note lives in NOW, for a step (undo, redo) that remembers an older one. */
import { TFile, type App } from "obsidian";
import { readId, sameId } from "./id-service";

/** What finding a note by id needs from the plugin. */
export interface NoteFinder {
  app: App;
  resolveNoteFileInFolder(folder: string, id: string): TFile | null;
  findNoteFileOnDisk(folder: string, id: string): Promise<TFile | null>;
}

/** `file` itself while the vault still has it (a rename made here keeps the
 *  same one). A rename that arrives by sync is a delete and a create, so the
 *  remembered file is dead: then the note with that id in `folder`, by the
 *  metadata cache, or by reading when it isn't parsed yet. Null = gone.
 *  0.696.1 (T3122). */
export async function liveNote(finder: NoteFinder, file: TFile, folder: string, id: string | null): Promise<TFile | null> {
  if (finder.app.vault.getAbstractFileByPath(file.path) === file) return file;
  if (!id) return null;
  return finder.resolveNoteFileInFolder(folder, id) ?? await finder.findNoteFileOnDisk(folder, id);
}

/** The note at `file`'s path, for something that waited. A delete and its Undo leave
 *  another file there, and the remembered one has no folder any more: a rename that
 *  asks it for one ends in the vault root. Null: gone, or another note than `id`.
 *  0.712.0. */
export function sameNoteNow(app: App, file: TFile, id: string | null): TFile | null {
  const now = app.vault.getAbstractFileByPath(file.path);
  if (!(now instanceof TFile) || !now.parent) return null;
  if (now === file) return now;
  return id !== null && sameId(readId(app.metadataCache.getFileCache(now)?.frontmatter?.id), id) ? now : null;
}

/** Said when `n` of the `total` notes a step was about are gone. */
export const goneNotes = (n: number, total: number): string =>
  total === 1 ? "The note this changed isn't there anymore, so nothing was done."
    : `${n} of the ${total} notes this changed ${n === 1 ? "isn't there anymore and was" : "aren't there anymore and were"} skipped.`;
