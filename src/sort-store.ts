import type { App } from "obsidian";
import { STASHPAD_SIDECAR_FILES, type StashpadId } from "./types";
import { inSecureFolder } from "./secure-write-guard";

/** Per-folder sort-mode store. Mirrors the OrderStore pattern: maintains a
 *  `{ parentId: SortMode }` map in `<folder>/.stashpad-sort.json`, loaded
 *  on view bootstrap and consulted by the tree's orderProvider.
 *
 *  - "manual" is the default and is NEVER persisted (on disk it's the
 *    absence of an entry). In memory, choosing Manual — from the sort menu
 *    or the drag/keyboard auto-flip — stores an explicit "manual" value so
 *    doWrite's merge knows this session touched the parent (0.526.1).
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

export class SortStore {
  /** folder -> { parentId -> SortMode }. "manual" may appear here as a
   *  this-session marker (see setMode); it is never written to disk. */
  private cache = new Map<string, Record<string, SortMode>>();
  /** Phase 2 (k) round 2, 0.653.1: the parents this store changed since its
   *  last write (see OrderStore.dirty: a tab or device saving one parent's
   *  sort mode wrote its stale copy of every other parent's back). */
  private dirty = new Map<string, Set<string>>();

  constructor(private app: App) {}

  private touch(folder: string, parentId: string): void {
    let s = this.dirty.get(folder);
    if (!s) { s = new Set(); this.dirty.set(folder, s); }
    s.add(parentId);
  }

  /** Load the per-parent sort-mode map for a folder. Never throws. */
  async load(folder: string): Promise<Record<string, SortMode>> {
    if (this.cache.has(folder)) return this.cache.get(folder)!;
    const path = `${folder}/${SORT_FILE}`;
    const adapter = this.app.vault.adapter;
    const map: Record<string, SortMode> = {};
    try {
      if (await adapter.exists(path)) {
        const parsed = JSON.parse(await adapter.read(path));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === "string" && VALID_MODES.has(v)) map[k] = v as SortMode;
          }
        }
      }
    } catch (e) {
      console.warn("Stashpad: sort load failed", e);
    }
    this.cache.set(folder, map);
    return map;
  }

  /** Schedule a debounced write of the sort-mode map. See OrderStore.save for
   *  the rationale — same pattern, same window. */
  async save(folder: string): Promise<void> {
    if (inSecureFolder(folder)) return;   // 0.620.1: nothing plain in a secure folder
    this.scheduleWrite(folder);
  }

  /** Force any pending debounced write for `folder` to land NOW. Idempotent. */
  async flush(folder: string): Promise<void> {
    const t = this.pendingTimers.get(folder);
    if (t != null) {
      window.clearTimeout(t);
      this.pendingTimers.delete(folder);
    }
    await this.writeNow(folder);
  }

  /** 0.211.6 (L8): re-key this store when its FOLDER is renamed.
   *
   *  Everything here is keyed by folder path. Without this, a rename left a debounced
   *  write pointing at the OLD path, so the timer fired ~150ms later and wrote the
   *  sidecar back into a folder the user had just renamed away — recreating the old
   *  folder on disk — while the reorder/sort the user actually made was never written
   *  to the new one. The stale `cache` entry was also still live under the old key, so
   *  a NEW folder later created at that same path inherited the previous folder's
   *  state. Cancel the pending timer, move the cached value across, and re-arm the
   *  write against the new path. */
  handleFolderRename(oldFolder: string, newFolder: string): void {
    const from = oldFolder.replace(/\/+$/, "");
    const to = newFolder.replace(/\/+$/, "");
    if (from === to) return;
    const t = this.pendingTimers.get(from);
    if (t != null) { window.clearTimeout(t); this.pendingTimers.delete(from); }
    this.writeInFlight.delete(from);
    const d = this.dirty.get(from);
    if (d) { this.dirty.set(to, d); this.dirty.delete(from); }
    if (this.cache.has(from)) {
      this.cache.set(to, this.cache.get(from)!);
      this.cache.delete(from);
      // Only re-arm if a write was actually pending; otherwise this is just a cache move.
      if (t != null) this.scheduleWrite(to);
    }
  }

  private pendingTimers = new Map<string, number>();
  private writeInFlight = new Map<string, Promise<void>>();

  private scheduleWrite(folder: string): void {
    const existing = this.pendingTimers.get(folder);
    if (existing != null) window.clearTimeout(existing);
    const t = window.setTimeout(() => {
      this.pendingTimers.delete(folder);
      void this.writeNow(folder);
    }, 150);
    this.pendingTimers.set(folder, t);
  }

  private async writeNow(folder: string): Promise<void> {
    if (inSecureFolder(folder)) return;   // 0.620.1
    const prev = this.writeInFlight.get(folder) ?? Promise.resolve();
    const next = prev.then(() => this.doWrite(folder));
    this.writeInFlight.set(folder, next);
    try { await next; } finally {
      if (this.writeInFlight.get(folder) === next) this.writeInFlight.delete(folder);
    }
  }

  private async doWrite(folder: string): Promise<void> {
    const path = `${folder}/${SORT_FILE}`;
    const adapter = this.app.vault.adapter;
    // 0.140.3 (review): merge on-disk parents we didn't touch this session, so a
    // mutation before load() resolves can't clobber other parents' sort modes.
    // Phase 2 (k) round 2, 0.653.1: the disk is the base for every parent not in
    // `dirty`, so another tab's or device's newer mode for it isn't reverted.
    let disk: Record<string, SortMode> | null = null;
    let existedButUnreadable = false;
    try {
      // 0.541.1: write a missing sidecar only into a folder that still exists —
      // adapter.write would otherwise recreate a deleted/renamed folder. One
      // extra `exists` only when the sidecar is absent.
      if (!(await adapter.exists(path)) && !(await adapter.exists(folder))) return;
      disk = {};
      if (await adapter.exists(path)) {
        const parsed = JSON.parse(await adapter.read(path));
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [k, v] of Object.entries(parsed)) {
            if (typeof v === "string" && VALID_MODES.has(v as SortMode)) disk[k] = v as SortMode;
          }
        }
      }
    } catch {
      disk = null;
      // 0.211.8: an EXISTING file we couldn't read must not be deleted below. The
      // read is inside this try, so a JSON parse error or an I/O failure landed here
      // with `map` holding only whatever this session touched — which for an
      // untouched folder is nothing. The empty-map branch would then remove() the
      // sidecar, destroying every ordering/sort on disk purely because we failed to
      // parse it. Treat unreadable as "leave it exactly as it is".
      try { existedButUnreadable = await adapter.exists(path); } catch { existedButUnreadable = true; }
    }
    // 0.526.1: "manual" entries are in-memory markers only (see setMode). They
    // stayed in `map` through the merge above so it wouldn't copy the old
    // on-disk mode back over them; strip them here so disk keeps "manual = no
    // entry". The empty check runs on what we'd write, so a folder whose only
    // entries are manual removes the sidecar — unless it was unreadable.
    // No await from here to the cache update (see OrderStore.doWrite).
    const cached = this.cache.get(folder) ?? {};
    const touched = this.dirty.get(folder) ?? new Set<string>();
    this.dirty.delete(folder);
    const map: Record<string, SortMode> = disk ? { ...disk } : { ...cached };
    if (disk) for (const k of touched) { if (k in cached) map[k] = cached[k]; else delete map[k]; }
    const persisted: Record<string, SortMode> = {};
    for (const [k, v] of Object.entries(map)) if (v !== "manual") persisted[k] = v;
    // What the disk will say (a "manual" mark is the absence of an entry).
    this.cache.set(folder, { ...persisted });
    try {
      if (Object.keys(persisted).length === 0) {
        if (existedButUnreadable) {
          console.warn("Stashpad: sort sidecar unreadable — keeping it rather than deleting", path);
          return;
        }
        // Skip the exists() probe — remove() throws if it's missing, which
        // we swallow. One round-trip instead of two on a network drive.
        try { await adapter.remove(path); } catch { /* file already gone */ }
      } else {
        await adapter.write(path, JSON.stringify(persisted, null, 2));
      }
    } catch (e) {
      console.warn("Stashpad: sort save failed", e);
      // Not on disk: keep this store's changes and try them again next write.
      this.cache.set(folder, map);
      for (const k of touched) this.touch(folder, k);
    }
  }

  /** Get a parent's sort mode. Falls back to "manual" when no entry exists. */
  getMode(folder: string, parentId: StashpadId): SortMode {
    return this.cache.get(folder)?.[parentId] ?? "manual";
  }

  /** Set a parent's sort mode. "manual" is kept as an explicit value in memory
   *  and never written (doWrite strips it, so the json file stays compact).
   *
   *  0.526.1: this used to `delete` the entry for "manual". doWrite's 0.140.3
   *  merge copies every on-disk key that is missing from the cache, so the
   *  deleted parent got its old mode back from the sidecar on the next save
   *  (~150ms later) — picking Manual, or the drag/keyboard auto-flip to it,
   *  never stuck once another mode had been saved. An explicit value reads as
   *  "touched this session", which the merge already leaves alone. */
  setMode(folder: string, parentId: StashpadId, mode: SortMode): void {
    const map = this.cache.get(folder) ?? {};
    map[parentId] = mode;
    this.cache.set(folder, map);
    this.touch(folder, String(parentId));
  }

  /** Drop a parent's entry — used when a parent note is deleted. 0.526.1: marks
   *  it "manual" rather than deleting it, for the same reason as setMode — a
   *  deleted key would be copied back from disk by doWrite's merge. */
  removeParent(folder: string, parentId: StashpadId): void {
    const map = this.cache.get(folder);
    if (!map) return;
    map[parentId] = "manual";
    this.touch(folder, String(parentId));
  }

  invalidate(folder: string): void { this.cache.delete(folder); this.dirty.delete(folder); }
}
