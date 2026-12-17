/** Where folders sit in the folder switcher: pinned, sunk or hidden. Taking a
 *  deleted folder out of those lists, and putting it back with the Undo
 *  (0.693.0: it used to come back without its place, on every device). Pure. */

export interface PlacementLists {
  folderPanelPinned?: string[];
  folderPanelDownranked?: string[];
  folderPanelHidden?: string[];
  folderPanelPinnedAt?: Record<string, number>;
}
const LISTS = ["folderPanelPinned", "folderPanelDownranked", "folderPanelHidden"] as const;

export interface TakenPlace { list: (typeof LISTS)[number]; folder: string; index: number; /** its key in the pin order */ at?: number }

/** Take `folder` and everything under it out of the lists. Returns what was
 *  there, for putPlacementBack; empty: nothing changed. */
export function takePlacement(s: PlacementLists, folder: string): TakenPlace[] {
  const taken: TakenPlace[] = [], within = (f: string): boolean => f === folder || f.startsWith(`${folder}/`);
  for (const list of LISTS) {
    const had = s[list] ?? [];
    if (!had.some(within)) continue;
    had.forEach((f, index) => { if (within(f)) taken.push({ list, folder: f, index, ...(list === "folderPanelPinned" && typeof s.folderPanelPinnedAt?.[f] === "number" ? { at: s.folderPanelPinnedAt[f] } : {}) }); });
    s[list] = had.filter((f) => !within(f));
  }
  if (taken.some((t) => t.at !== undefined)) s.folderPanelPinnedAt = Object.fromEntries(Object.entries(s.folderPanelPinnedAt ?? {}).filter(([f]) => !within(f)));
  return taken;
}

/** The folder is back. One that has a place again by now keeps that; changes
 *  made to other folders meanwhile stay. Returns whether anything changed. */
export function putPlacementBack(s: PlacementLists, taken: readonly TakenPlace[]): boolean {
  const placed = new Set(LISTS.flatMap((l) => s[l] ?? []));
  let changed = false;
  for (const t of taken) {
    if (placed.has(t.folder)) continue;
    const list = [...(s[t.list] ?? [])];
    list.splice(Math.min(t.index, list.length), 0, t.folder);
    s[t.list] = list;
    if (t.at !== undefined) s.folderPanelPinnedAt = { ...s.folderPanelPinnedAt, [t.folder]: t.at };
    changed = true;
  }
  return changed;
}
