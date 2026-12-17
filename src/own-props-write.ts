/** Stashpad's own change of a note's properties, said to every open Stashpad tab
 *  (0.671.0): each runs its own modify handler, and one that isn't told takes the
 *  write for an edit made outside Stashpad: it logs it as one. Told only when the
 *  write changes something (an unchanged one fires no event), and taken back when
 *  it fails: a marker left over would hide a real outside edit for 2.5 s.
 *  0.707.0: every property write of Stashpad's goes through here, except where the
 *  handler has to look at the whole note again (a new id, a note just made): those
 *  use processFrontMatter as it is. */
import type { App, TFile } from "obsidian";
import { STASHPAD_VIEW_TYPE } from "./types";

interface Told { markFmSelfWrite?: (path: string, repainted?: boolean) => void; clearFmSelfWrite?: (path: string) => void }

export interface OwnPropsBy {
  /** The tab that writes, told even when it isn't among the open ones. */
  view?: Told;
  /** Who has nothing to redraw: "view" = that tab did it itself, "all" = it shows nowhere. */
  painted?: "view" | "all";
}

export async function writeOwnProps(app: App, file: TFile, change: (fm: Record<string, unknown>) => void, by: OwnPropsBy = {}): Promise<void> {
  const views = (): Set<Told> => {
    const out = new Set<Told>(by.view ? [by.view] : []);
    // A tab not shown since the start has no view yet, and no handler either.
    for (const leaf of app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      const v = leaf.view as unknown as Told | undefined;
      if (typeof v?.markFmSelfWrite === "function") out.add(v);
    }
    return out;
  };
  const path = file.path;
  let told = new Set<Told>();
  try {
    await app.fileManager.processFrontMatter(file, (fm: Record<string, unknown>) => {
      const before = JSON.stringify(fm);
      change(fm);
      if (JSON.stringify(fm) === before) return;
      told = views();
      for (const v of told) v.markFmSelfWrite?.(path, by.painted === "all" || (by.painted === "view" && v === by.view));
    });
  } catch (e) {
    for (const v of told) v.clearFmSelfWrite?.(path);
    throw e;
  }
}
