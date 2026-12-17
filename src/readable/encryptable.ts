import { FolderReader, type SubtreeNode } from "../encryption-ops";
import type StashpadPlugin from "../main";
import { dirOf, inSubfoldersMessage, notesElsewhere, reachIn, type Reach } from "../stashpad-notes";
import { encryptNote, nameFor } from "./left-notes";
import type { NoteRef } from "./lock-notes";
import type { ReadableItem } from "./types";

/** 0.710.2: for one look: the Encrypt button of a readable note, or, when its lock
 *  would be refused (a note under it is in a subfolder), what has to be moved first.
 *  Goes by what Obsidian knows of the notes: only a file it hasn't parsed is read. */
export function encryptable(plugin: StashpadPlugin): (ref: NoteRef) => Promise<Pick<ReadableItem, "encrypt" | "note">> {
  const reach = new Map<string, Promise<(ids: readonly string[]) => Reach<SubtreeNode>>>();
  return async (ref) => {
    const dir = dirOf(ref.path);
    if (!reach.has(dir)) reach.set(dir, new FolderReader(plugin.app, dir, { parsed: true }).now().then((notes) => reachIn(dir, notes)));
    const e = notesElsewhere(dir, (await reach.get(dir)!)([ref.id]), { bundle: true });
    if (!e) return { encrypt: { run: () => encryptNote(plugin, ref) } };
    const names = e.notes.map(({ file }) => ({ path: file.path, title: plugin.isFileObscured(file) ? "" : nameFor(plugin, file, false) }));
    return { note: inSubfoldersMessage(dir, names, "encrypt", e.kind) };
  };
}
