/** The ids imports into one folder have handed out this session. The metadata
 *  cache lags behind fresh notes, so two bundles with the same ids, imported
 *  back to back, would both keep them.
 *
 *  0.695.1 (T3132, T3167): an id counts only while its note is there. One whose
 *  note was deleted, archived or moved out stayed taken until Obsidian was
 *  restarted: importing the bundle again gave every note a new id and an
 *  "-Imported" name, and a later bundle holding only a child was filed under a
 *  parent that was gone. */
import type { App, TAbstractFile } from "obsidian";
import { inNoteTree } from "./types";

/** What an importer needs of it. A plain Set does too (nothing is ever given back). */
export interface IdClaims extends Iterable<string> {
  has(id: string): boolean;
  add(id: string): unknown;
  delete(id: string): unknown;
  landed?(id: string, there: () => boolean): void;
}

export class ClaimedIds implements IdClaims {
  /** id → is its note still there? null: claimed, not written yet. */
  private ids = new Map<string, (() => boolean) | null>();

  has(id: string): boolean {
    const there = this.ids.get(id);
    if (there === undefined) return false;
    if (there === null || there()) return true;
    this.ids.delete(id);
    return false;
  }
  add(id: string): void { if (!this.has(id)) this.ids.set(id, null); }
  delete(id: string): void { this.ids.delete(id); }
  /** Its note is written; `there` says whether it still is. */
  landed(id: string, there: () => boolean): void { this.ids.set(id, there); }
  /** The import is over: a claim whose note was never written is given back. */
  release(id: string): void { if (this.ids.get(id) === null) this.ids.delete(id); }
  *[Symbol.iterator](): Iterator<string> { for (const id of [...this.ids.keys()]) if (this.has(id)) yield id; }
}

/** The note with `id` was just written: `file`, in `folder`. The object follows a
 *  rename; it counts for as long as it's one of the folder's notes. */
export function claimLanded(app: App, claims: IdClaims | undefined, folder: string, id: string, file: TAbstractFile | null | undefined): void {
  if (file) claims?.landed?.(id, () => !!app.vault.getAbstractFileByPath(file.path) && inNoteTree(folder, file.path));
}
