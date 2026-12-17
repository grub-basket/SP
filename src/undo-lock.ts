import type { App } from "obsidian";
import { readLockedMeta } from "./encryption-ops";
import { readId, sameId } from "./id-service";
import type StashpadPlugin from "./main";
import { lockedIds, parentFollows } from "./locked-along";
import { notify } from "./notify";
import { inNoteTree, type StashpadId } from "./types";
import { followRows, type Renames } from "./undo-follow";
import { takesIn, UndoRefused } from "./undo-stack";

/** A note (with those under it) that an action locked, archived or deleted into one
 *  file. `blob` is null once the Undo has brought it back, `rootId` is then the id it
 *  came back with (`unsure`: that isn't known). `prevSibling`: the note before it. */
export interface PutAway { rootId: StashpadId; blob: string | null; prevSibling?: StashpadId | null; unsure?: boolean }

/** What an unlock or a restore says: `idRemap` has every note it wrote. */
export interface Opened { ok: boolean; idRemap: Record<string, StashpadId> }

/** 0.712.1: a note comes back under a new id when another note has its id by now. What
 *  names it goes by the new one from then on, or it would name that other note. */
export function followIds(items: readonly { rootId: StashpadId; prevSibling?: StashpadId | null; ids?: StashpadId[] }[], idRemap: Record<string, StashpadId>): void {
  const now = (id: StashpadId): StashpadId => (Object.prototype.hasOwnProperty.call(idRemap, id) ? idRemap[id] : id);
  for (const it of items) {
    it.rootId = now(it.rootId);
    if (it.prevSibling) it.prevSibling = now(it.prevSibling);
    if (it.ids) it.ids = it.ids.map(now);
  }
}

/** 0.711.3: is that file no longer there, or another note's by now? Asked of the
 *  disk. One that can't be checked is still there. */
export async function isGone(app: App, rootId: StashpadId, blob: string): Promise<boolean> {
  if (!(await app.vault.adapter.exists(blob).catch(() => true))) return true;
  const holds = readId((await readLockedMeta(app, blob))?.rootId);
  return !!holds && !sameId(holds, rootId);
}

/** 0.713.0: what an undo-list entry about `items` says and does when notes come back
 *  under new ids (UndoAction). `more`: what else it keeps ids in. */
export function followsIds(plugin: StashpadPlugin, items: readonly PutAway[], more?: { ids: () => Iterable<string>; follow: (renames: Renames) => void }): { ids: () => string[]; away: () => Promise<string[]>; follow: (renames: Renames) => Promise<void> } {
  const { app } = plugin;
  return {
    ids: () => [...items.map((it) => String(it.rootId)), ...(more?.ids() ?? [])],
    away: async () => {
      const out: string[] = [];
      for (const it of items) if (it.blob && !(await isGone(app, it.rootId, it.blob))) out.push(it.rootId, ...((await readLockedMeta(app, it.blob))?.ids ?? []));
      return out;
    },
    follow: async (renames) => {
      // 0.713.6: one this entry brought back already (an Undo that did part of it): can't be told.
      if (items.some((it) => !it.blob && renames.has(it.rootId))) throw new Error("a note that is back can be either");
      for (const it of items) if (it.blob && !(await isGone(app, it.rootId, it.blob))) await parentFollows(plugin, it.blob, renames);
      followRows(items, renames, "rootId", "prevSibling");
      more?.follow(renames);
    },
  };
}

/** Take out what someone has brought back since without the Undo: neither the Undo
 *  nor a Redo after it has anything to do with it. For notes not inside each other.
 *  Returns what it took out, for sayGone. */
export async function dropGone(app: App, items: PutAway[]): Promise<PutAway[]> {
  const gone: PutAway[] = [];
  for (const it of [...items]) if (it.blob && await isGone(app, it.rootId, it.blob)) gone.push(...items.splice(items.indexOf(it), 1));
  return gone;
}

/** Bring back those still put away, the last one first. `stay`: how many stay (the
 *  Undo isn't done then, and the next one tries those). One that is gone is taken out
 *  (`gone`), but not while another stays: a locked note can be inside a locked one.
 *  `idRemap`: the ids the notes have now; `items` go by it already. */
export async function bringBack(app: App, items: PutAway[], open: (blob: string) => Promise<Opened>): Promise<{ stay: number; gone: PutAway[]; idRemap: Record<string, StashpadId> }> {
  let stay = 0;
  const gone: PutAway[] = [], idRemap: Record<string, StashpadId> = {};
  for (const it of [...items].reverse()) {
    if (!it.blob) continue;
    if (await isGone(app, it.rootId, it.blob)) { if (!stay) gone.push(...items.splice(items.indexOf(it), 1)); continue; }
    const r = await open(it.blob).catch((e: unknown) => { console.warn("[Stashpad] undo: one didn't come back", (e as Error)?.name); return null; });
    if (!r?.ok) { stay++; continue; }
    it.blob = null;
    it.unsure = !Object.prototype.hasOwnProperty.call(r.idRemap, it.rootId);
    Object.assign(idRemap, r.idRemap);
  }
  followIds(items, idRemap);
  return { stay, gone, idRemap };
}

/** 0.712.1: say which of `gone` can't be read either, where it would come back to or
 *  beside its locked file: that file was moved, renamed or deleted, not unlocked.
 *  0.712.2: in a plain subfolder there counts, and so does one that was unlocked and
 *  then locked inside the file of a note above it. 0.713.0: one that is still the
 *  top note of a locked file there isn't back, also when another note here has its id. Nor is one whose sidecar is
 *  still where it was: an unlock takes that away, a rename of the file alone doesn't. */
export async function sayGone(plugin: StashpadPlugin, folder: string, gone: readonly { rootId: StashpadId; blob: string | null }[]): Promise<void> {
  if (!gone.length) return;
  const dirs = new Set([folder.replace(/\/+$/, ""), ...gone.map((g) => (g.blob ?? "").replace(/\/?[^/]*$/, ""))]);
  const here = new Set<string>();
  for (const d of dirs) {
    for (const id of await plugin.idsInFolder(d)) here.add(id);
    for (const id of await lockedIds(plugin, d, true)) here.add(id);
    for (const f of plugin.app.vault.getMarkdownFiles()) {
      const id = inNoteTree(d, f.path) ? readId(plugin.app.metadataCache.getFileCache(f)?.frontmatter?.id) : null;
      if (id !== null) here.add(id);
    }
  }
  const still = new Set((await plugin.historySweep.lockedFiles.all()).filter((l) => [...dirs].some((d) => takesIn(d, l.dir))).map((l) => l.rootId));
  for (const g of gone) if (g.blob && sameId((await readLockedMeta(plugin.app, g.blob))?.rootId, g.rootId) && !(await plugin.app.vault.adapter.exists(g.blob).catch(() => true))) still.add(g.rootId);
  const n = gone.filter((g) => !here.has(g.rootId) || still.has(g.rootId)).length;
  if (n) notify(`${n === 1 ? "A note wasn't" : `${n} notes weren't`} brought back: ${n === 1 ? "its file isn't" : "their files aren't"} where Stashpad had put ${n === 1 ? "it" : "them"}. ${n === 1 ? "It was" : "They were"} moved, renamed or deleted since.`, 0);
}

/** 0.712.1: has the Redo anything to do? Not when everything was brought back by hand:
 *  it's done then. Throws when a note's id isn't known: the Redo goes by id and could
 *  take another note. `undo`: it's the Undo that locks again, after a Redo. */
export function canRedo(items: readonly PutAway[], undo = false): boolean {
  if (items.some((it) => it.unsure)) throw new UndoRefused(`Nothing was ${undo ? "undone" : "redone"}: Stashpad can't tell which note the ${undo ? "Redo" : "Undo"} brought back, and the ${undo ? "Undo" : "Redo"} could take another one.`, false, true);
  return items.length > 0;
}

/** 0.711.2: the Undo of locking some notes of `folder` (0.713.0: and the Redo of unlocking). `after`: always, to redraw. */
export async function undoLock(plugin: StashpadPlugin, folder: string, items: PutAway[], after: () => void): Promise<void> {
  const { stay, gone } = await bringBack(plugin.app, items, (b) => plugin.unlockBundleAtResult(b, { silent: true }));
  after();
  await sayGone(plugin, folder, gone);
  if (stay) throw new UndoRefused(`${stay === 1 ? "A note is" : `${stay} notes are`} still locked: unlocking didn't work.`, false, true);
}
