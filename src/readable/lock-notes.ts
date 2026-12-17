/** Lock readable notes from the list, each with the notes under it. */
import { TFile } from "obsidian";
import type StashpadPlugin from "../main";
import { readId, sameId } from "../id-service";
import { inLockBatch, type LockBatch } from "../lock-batch";
import { OrderStore } from "../order-store";
import { ROOT_ID, type StashpadId } from "../types";
import { canRedo, followsIds, undoLock, type PutAway } from "../undo-lock";
import { UndoRefused } from "../undo-stack";
import { homeOf } from "./rules";

export interface NoteRef { path: string; id: string }
const dirOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf("/")));

export interface Locked {
  /** Encrypted, and the readable file is gone from the disk. */
  locked: number;
  /** Still readable (the lock failed, which was said then). */
  left: number;
  /** Nowhere to be found: deleted meanwhile. */
  lost: number;
  /** A folder wasn't unlocked. */
  refused: boolean;
}

/** The readable files that can be the note now: the one at its path, or where it was
 *  renamed or moved to since it was listed (those in its own Stashpad first). */
function filesOf(plugin: StashpadPlugin, r: NoteRef): { files: TFile[]; near: boolean } {
  const { vault, metadataCache } = plugin.app, folders = plugin.everyStashpad(), home = homeOf(r.path, folders);
  const is = (f: unknown): f is TFile => f instanceof TFile && sameId(metadataCache.getFileCache(f)?.frontmatter?.id, r.id);
  const at = vault.getAbstractFileByPath(r.path);
  if (is(at)) return { files: [at], near: true };
  const all = vault.getMarkdownFiles().filter(is), mine = all.filter((f) => homeOf(f.path, folders) === home);
  return mine.length ? { files: mine, near: true } : { files: all, near: false };
}

export function lockNotes(plugin: StashpadPlugin, refs: readonly NoteRef[]): Promise<Locked> {
  return inLockBatch(plugin, (batch) => lockEach(plugin, refs, batch));
}
async function lockEach(plugin: StashpadPlugin, refs: readonly NoteRef[], batch: LockBatch): Promise<Locked> {
  const orders = new Map<string, Record<string, string[]>>(), closed = new Set<string>(), blobs = new Map<string, PutAway[]>();
  const a = plugin.app.vault.adapter, out: Locked = { locked: 0, left: 0, lost: 0, refused: false };
  /** What the locks here took, the notes under each as well. */
  const took = new Set<string>();
  for (const r of refs) {
    if (took.has(r.id) && !(await a.exists(r.path))) { out.locked++; continue; }
    const { files, near } = filesOf(plugin, r), f = files.length === 1 ? files[0] : null;
    const held = !near && (await plugin.historySweep.lockedFiles.all()).some((l) => !l.deleted && (l.ids.includes(r.id) || l.rootId === r.id));
    if (!files.length) { out[await a.exists(r.path) ? "left" : held ? "locked" : "lost"]++; continue; }
    // Copies, and nothing says which one it was; or it's encrypted, and this is another one.
    if (!f || held) { out.left++; continue; }
    const path = f.path, dir = dirOf(path), fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter;
    if (closed.has(dir)) { out.left++; continue; }
    // Asked once per folder, not once per note.
    if (!(await plugin.ensureFolderUnlocked(dir))) { closed.add(dir); out.left++; continue; }
    if (!orders.has(dir)) orders.set(dir, await new OrderStore(plugin.app).load(dir) as Record<string, string[]>);
    const order = orders.get(dir)?.[readId(fm?.parent) ?? ROOT_ID] ?? [], at = order.indexOf(r.id), prev = (at > 0 ? order[at - 1] : null) as StashpadId | null;
    const done = await plugin.lockNoteSubtree(dir, r.id as StashpadId, prev, { silent: true, batch });
    if (!done) { out.left++; continue; }
    for (const id of done.away.ids) took.add(id);
    if (done.unpurged.includes(path) || await a.exists(path)) out.left++; else out.locked++;
    blobs.set(dir, [...(blobs.get(dir) ?? []), { blob: done.blobPath, rootId: r.id as StashpadId, prevSibling: prev }]);
  }
  for (const [dir, items] of blobs) {
    plugin.refreshOpenViewsForFolder(dir);
    plugin.getUndoStack(dir).push({
      label: `Lock ${items.length === 1 ? "a note" : `${items.length} notes`}`,
      ...followsIds(plugin, items),
      undo: () => undoLock(plugin, dir, items, () => plugin.refreshOpenViewsForFolder(dir)),
      redo: async () => {
        if (!canRedo(items)) return; // 0.712.1
        await inLockBatch(plugin, async (again) => { for (const it of items) it.blob = (await plugin.lockNoteSubtree(dir, it.rootId, it.prevSibling ?? null, { silent: true, batch: again }))?.blobPath ?? null; });
        plugin.refreshOpenViewsForFolder(dir);
        if (!items.some((it) => it.blob)) throw new UndoRefused("Nothing was locked again.", false, true);
      },
    });
  }
  return { ...out, refused: closed.size > 0 };
}
