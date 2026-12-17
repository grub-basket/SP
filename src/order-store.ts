import type { App } from "obsidian";
import { STASHPAD_SIDECAR_FILES, type StashpadId } from "./types";
import { readId } from "./id-service";
import { SidecarMapStore } from "./sidecar-map-store";

// Canonical name lives in types.ts (STASHPAD_SIDECAR_FILES) so the list a
// sibling plugin mirrors can never drift from what we actually write.
const ORDER_FILE = STASHPAD_SIDECAR_FILES[0];

/** 0.527.0: read one parent's order array from the sidecar, as TEXT ids.
 *
 *  An entry written by an older build (or by hand) may be the number 42 for a
 *  note whose YAML id is the bare `42`. The old rule kept a parent's order only
 *  if EVERY entry was a string, so one such entry silently dropped that
 *  parent's whole manual order on reload. Now a number is read as its digit
 *  string (readId), matching the text keys TreeIndex uses. Anything that is
 *  neither (null, an object) is skipped on its own rather than discarding the
 *  rest. Returns null only when `v` is not an array at all. */
function orderIds(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const x of v) {
    const id = readId(x);
    if (id !== null && id !== "") out.push(id);
  }
  return out;
}

/** Per-folder manual order: a `{ parentId: [childId, ...] }` map in
 *  `<folder>/.stashpad-order.json`. Children present in the map sort by their
 *  position in the array; children NOT in the map fall back to their
 *  created-timestamp order, sorted after the explicit ones. Loading, merging
 *  and saving: SidecarMapStore. */
export class OrderStore extends SidecarMapStore<string[]> {
  constructor(app: App) { super(app, ORDER_FILE, "order"); }

  protected parse(v: unknown): string[] | undefined { return orderIds(v) ?? undefined; }
  protected isSaved(v: string[]): boolean { return v.length > 0; }

  /** Get the explicit order for a parent (may be empty). Synchronous — caller must load first. */
  getOrder(folder: string, parentId: StashpadId): string[] {
    return this.entry(folder, String(parentId))?.slice() ?? [];
  }

  /** Replace the order for a parent. */
  setOrder(folder: string, parentId: StashpadId, ids: string[]): void {
    this.replace(folder, String(parentId), ids.slice());
  }

  /** 0.653.3: forget a parent's manual order (back to the default sort), on disk
   *  too with the next write. The Undo of a parent's FIRST reorder. */
  clearOrder(folder: string, parentId: StashpadId): void {
    this.replace(folder, String(parentId), undefined);
  }

  /** Append a child to the parent's order (no-op if already present). */
  appendChild(folder: string, parentId: StashpadId, childId: StashpadId): void {
    this.change(folder, String(parentId), (d) => (d?.includes(childId) ? d : [...(d ?? []), childId]));
  }

  /** Remove a child from any parent's order (used on delete / move). */
  removeChild(folder: string, childId: StashpadId): void {
    for (const [k, ids] of this.entries(folder)) {
      if (ids.includes(childId)) this.change(folder, k, (d) => d?.filter((x) => x !== childId));
    }
  }
}

/** The manual orders among these notes, for a bundle that carries them (0.666.1). */
export async function orderAmong(app: App, folder: string, ids: ReadonlySet<StashpadId>): Promise<Record<string, string[]>> {
  const out: Record<string, string[]> = {};
  for (const [parent, kids] of Object.entries(await new OrderStore(app).load(folder))) {
    const among = ids.has(parent) ? kids.filter((k) => ids.has(k)) : [];
    if (among.length) out[parent] = among;
  }
  return out;
}

/** Give imported notes the manual order they had (0.666.1). `order` is as read
 *  from a bundle or a dropped folder's sidecar, so anything; `newId` maps the ids
 *  in it. Only parents in `made` (the notes this import wrote) get one. */
export async function adoptOrder(
  app: App, folder: string, order: unknown, newId: (old: string) => string | undefined, made: ReadonlySet<string>,
): Promise<void> {
  if (!order || typeof order !== "object" || Array.isArray(order)) return;
  const store = new OrderStore(app);
  let any = false;
  for (const [old, v] of Object.entries(order)) {
    const parent = newId(old), kids = (orderIds(v) ?? []).map(newId).filter((x): x is string => !!x);
    if (!parent || !made.has(parent) || !kids.length) continue;
    store.setOrder(folder, parent, [...new Set(kids)]);
    any = true;
  }
  if (any) await store.flush(folder);
}

/** Sort children using an explicit-order array; unknown ids fall to the end
 *  in their existing order (typically created-timestamp order). */
export function sortChildrenByOrder<T extends { id: string }>(children: T[], order: string[]): T[] {
  if (!order.length) return children;
  const positions = new Map<string, number>();
  order.forEach((id, i) => positions.set(id, i));
  return children.slice().sort((a, b) => {
    const pa = positions.has(a.id) ? positions.get(a.id)! : Infinity;
    const pb = positions.has(b.id) ? positions.get(b.id)! : Infinity;
    if (pa !== pb) return pa - pb;
    return 0; // stable: rely on input order for ties (already sorted by created)
  });
}
