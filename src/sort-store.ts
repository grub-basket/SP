import type { App } from "obsidian";
import { STASHPAD_SIDECAR_FILES, type StashpadId } from "./types";
import { SidecarMapStore } from "./sidecar-map-store";

/** Per-folder sort modes: a `{ parentId: SortMode }` map in `<folder>/.stashpad-sort.json`, loaded
 *  on view bootstrap and consulted by the tree's orderProvider.
 *
 *  - "manual" is the default and is NEVER persisted (on disk it's the
 *    absence of an entry). In memory, choosing Manual — from the sort menu
 *    or the drag/keyboard auto-flip — stores an explicit "manual" value
 *    (0.526.1), which the next write turns into no entry.
 *  - Any non-manual mode is persisted explicitly so navigating away and
 *    back restores the user's chosen sort for each parent independently.
 *  - Granularity is per-parent — each parent in the tree carries its own
 *    sort mode (or falls through to manual). The home/root parent uses
 *    ROOT_ID as its key. */
export type SortMode =
  | "manual"
  | "created-asc"
  | "created-desc"
  | "modified-asc"
  | "modified-desc"
  | "title-az"
  | "title-za";

export const SORT_MODE_LABELS: Record<SortMode, string> = {
  "manual": "Manual",
  "created-asc": "Created — oldest first",
  "created-desc": "Created — newest first",
  "modified-asc": "Modified — oldest first",
  "modified-desc": "Modified — newest first",
  "title-az": "Title — A→Z",
  "title-za": "Title — Z→A",
};

export const SORT_MODES_ORDER: SortMode[] = [
  "manual",
  "created-asc", "created-desc",
  "modified-asc", "modified-desc",
  "title-az", "title-za",
];

const VALID_MODES = new Set<string>(SORT_MODES_ORDER);

const SORT_FILE = STASHPAD_SIDECAR_FILES[1]; // see types.ts

/** "manual" may be in memory as this session's explicit choice (setMode); it is
 *  never written to disk. Loading, merging and saving: SidecarMapStore. */
export class SortStore extends SidecarMapStore<SortMode> {
  constructor(app: App) { super(app, SORT_FILE, "sort"); }

  protected parse(v: unknown): SortMode | undefined {
    return typeof v === "string" && VALID_MODES.has(v) ? v as SortMode : undefined;
  }
  protected isSaved(v: SortMode): boolean { return v !== "manual"; }

  /** Get a parent's sort mode. Falls back to "manual" when no entry exists. */
  getMode(folder: string, parentId: StashpadId): SortMode {
    return this.entry(folder, String(parentId)) ?? "manual";
  }
  setMode(folder: string, parentId: StashpadId, mode: SortMode): void {
    this.replace(folder, String(parentId), mode);
  }
}
