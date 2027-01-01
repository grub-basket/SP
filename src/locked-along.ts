/** RL-5 (0.686.0): a locked note goes along when the note above it is moved,
 *  merged, deleted or archived. Its folder's password is asked for FIRST, and
 *  nothing happens without it; afterwards the person is offered to lock it
 *  again where it is now. Before this, the locked file stayed in the old
 *  folder and showed at its Home.
 *
 *  Order, for every caller: `unlockAlong` (asks, unlocks) → the action →
 *  `offerLockAgain`, or `relockAlong` when the action didn't happen. */
import { followSet, goesBy } from "./undo-follow";
import { TFile } from "obsidian";
import type StashpadPlugin from "./main";
import { inNoteTree, ROOT_ID, type StashpadId } from "./types";
import { readFolderSubtreeNodes, readLockedMeta, sidecarPath, type LockedMeta } from "./encryption-ops";
import { readId, sameId } from "./id-service";
import { companionMoves, idsUnder, type LockedHere, lockedAt } from "./locked-along-rules";
import { editHistoryRefusal } from "./edit-history";
import { inLockBatch, type LockBatch } from "./lock-batch";
import { ConfirmModal } from "./modals";
import { notify } from "./notify";
import { bringBack, canRedo, followIds, followsIds, type PutAway, sayGone } from "./undo-lock";
import { UndoRefused } from "./undo-stack";

export type AlongVerb = "moved" | "merged" | "deleted" | "archived";

/** One note that was locked and is readable for the action's sake. */
interface AlongItem { rootId: StashpadId; title: string; prevSibling: StashpadId | null; ids: StashpadId[] }
export interface TakenAlong {
  folder: string; items: AlongItem[];
  /** 0.686.1: where each of their notes was last seen (id → path), so that what
   *  another plugin keeps beside it (Edit History) can follow it. */
  files?: Map<StashpadId, string>;
  /** 0.686.2: set while its folder counts as busy (see `busy`). */
  held?: boolean;
}
/** Every note that was inside one of the locked files. */
export const wasLocked = (t: TakenAlong): Set<StashpadId> => new Set(t.items.flatMap((i) => i.ids));

/** 0.713.1: what an undo-list entry keeps ids in besides its own notes: the locked
 *  notes that went along, and the notes above (`around`). See followsIds. */
export function alongGoBy(along: TakenAlong | null | undefined, around: Set<StashpadId>): { ids: () => string[]; follow: (renames: ReadonlyMap<string, string>) => void } {
  const rows = goesBy(along?.items ?? [], "rootId", "prevSibling", "ids");
  return { ids: () => [...rows.ids(), ...around], follow: (renames) => { rows.follow(renames); followSet(around, renames); } };
}

const clean = (f: string): string => f.replace(/\/+$/, "");
const nameOf = (f: string): string => f.split("/").pop() || f;

/** Every locked file of `at` this device knows of. */
async function lockedIn(plugin: StashpadPlugin, at: string): Promise<LockedHere[]> {
  const byBlob = new Map<string, LockedHere>();
  for (const e of plugin.settings.lockedSubtrees ?? []) {
    if (clean(e.folder ?? "") === at) byBlob.set(e.blob, { blob: e.blob, parentId: e.parentId ?? null, title: e.title ?? "", prevSibling: e.prevSibling ?? null, rootId: e.rootId ?? null });
  }
  // Locked on another device since this one started: only its sidecar knows.
  for (const f of plugin.app.vault.getFiles()) {
    if (f.extension !== "stashenc" || byBlob.has(f.path) || clean(f.parent?.path ?? "") !== at) continue;
    const m = await readLockedMeta(plugin.app, f.path);
    if (m) byBlob.set(f.path, { blob: f.path, parentId: readId(m.parentId), title: m.title ?? "", prevSibling: readId(m.prevSibling), rootId: readId(m.rootId) });
  }
  return [...byBlob.values()];
}

/** The locked notes under `roots` in `folder` (`direct`: only those right under
 *  one of them, for a merge, where notes further down keep their parent). */
export async function lockedUnder(plugin: StashpadPlugin, folder: string, roots: readonly StashpadId[], direct = false): Promise<LockedHere[]> {
  const at = clean(folder);
  const nested = (await lockedIn(plugin, at)).filter((e) => e.parentId && e.parentId !== ROOT_ID);
  if (!nested.length) return []; // the usual case: no note is read
  const ids = direct ? new Set(roots.map(String)) : idsUnder(await readFolderSubtreeNodes(plugin.app, at), roots);
  const out: LockedHere[] = [];
  // An entry whose file is gone (unlocked on another device) holds nothing back.
  for (const e of lockedAt(nested, ids)) if (await plugin.app.vault.adapter.exists(e.blob)) out.push(e);
  return out;
}

/** 0.713.0: how a locked file is named in LockedMeta.under: its mark, or its top note
 *  for one made before there were marks. */
const markOf = (m: LockedMeta): string => m.mark ?? `id:${readId(m.rootId) ?? ""}`;

/** 0.713.0: the marks of the locked files right under the notes `ids` of `folder`. */
export async function marksUnder(plugin: StashpadPlugin, folder: string, ids: ReadonlySet<string>): Promise<string[]> {
  const out: string[] = [];
  for (const e of lockedAt(await lockedIn(plugin, clean(folder)), ids)) { const m = await readLockedMeta(plugin.app, e.blob); if (m) out.push(markOf(m)); }
  return out;
}

/** 0.713.1: the note in `blob` was locked while the note above it was locked already
 *  (it was unlocked on its own, and locked again): that one's file names it too. Not
 *  when a note here has that id: it can be under either. */
export async function joinUnder(plugin: StashpadPlugin, blob: string): Promise<void> {
  const m = await readLockedMeta(plugin.app, blob), parent = readId(m?.parentId), dir = blob.replace(/\/?[^/]*$/, "");
  if (!m || !parent || parent === ROOT_ID) return;
  const above = (await plugin.historySweep.lockedFiles.all()).filter((l) => l.dir === dir && l.blob !== blob && !l.deleted && l.ids.includes(parent));
  if (above.length !== 1 || (await plugin.idsInFolder(dir)).has(parent)) return;
  const a = await readLockedMeta(plugin.app, above[0].blob), mark = markOf(m);
  if (!a || a.under?.includes(mark)) return;
  await plugin.app.vault.adapter.write(sidecarPath(above[0].blob), JSON.stringify({ ...a, under: [...(a.under ?? []), mark] }));
}

/** 0.713.0: a locked file was opened and its notes have new ids. The locked files
 *  that were under them (`under`: their marks) name the old ones, so they'd show, and
 *  later open, under the other notes that have those ids now. */
export async function lockedFollow(plugin: StashpadPlugin, folder: string, under: readonly string[], idRemap: Record<string, StashpadId>): Promise<void> {
  const renames = new Map(Object.entries(idRemap).filter(([was, now]) => was !== now));
  if (!under.length || !renames.size) return;
  for (const e of await lockedIn(plugin, clean(folder))) {
    if (!e.parentId || !renames.has(e.parentId)) continue;
    const m = await readLockedMeta(plugin.app, e.blob);
    if (m && under.includes(markOf(m))) await parentFollows(plugin, e.blob, renames);
  }
}

/** 0.713.0: the note above a put-away one (locked, or deleted into a file) has a new
 *  id: its sidecar says so, and it opens under that note (parentNow). */
export async function parentFollows(plugin: StashpadPlugin, blob: string, renames: ReadonlyMap<string, string>): Promise<void> {
  const m = await readLockedMeta(plugin.app, blob), was = readId(m?.parentId), parentId = was ? renames.get(was) : undefined;
  if (!m || !was || !parentId) return;
  const prevSibling = renames.get(readId(m.prevSibling) ?? "") ?? m.prevSibling;
  try { await plugin.app.vault.adapter.write(sidecarPath(blob), JSON.stringify({ ...m, parentId, parentWas: m.parentWas ?? was, prevSibling })); }
  catch (e) { console.warn("[Stashpad] a locked note couldn't follow the note above it", e); return; }
  const all = plugin.settings.lockedSubtrees ?? [];
  if (!all.some((r) => r.blob === blob)) return;
  plugin.settings.lockedSubtrees = all.map((r) => (r.blob === blob ? { ...r, parentId: parentId, prevSibling: prevSibling } : r));
  await plugin.saveSettings();
}

/** 0.695.3: the ids of every note inside a locked file of `folder` (or of a plain
 *  subfolder, as its tree takes those in). They're still in use: an import that
 *  took one made the person's own note come back from unlocking as a renamed
 *  copy. A locked file without a list (older than 0.653.48) gives the ids it
 *  does name. `under`: without the note each file is of, only those under it. */
export async function lockedIds(plugin: StashpadPlugin, folder: string, under = false): Promise<Set<string>> {
  const roots = new Map<string, unknown>();
  // The vault's own list is behind for a moment after a lock; the registry isn't.
  for (const e of plugin.settings.lockedSubtrees ?? []) if (inNoteTree(folder, e.blob)) roots.set(e.blob, e.rootId);
  for (const f of plugin.app.vault.getFiles()) if (f.extension === "stashenc" && inNoteTree(folder, f.path) && !roots.has(f.path)) roots.set(f.path, null);
  const out = new Set<string>();
  for (const [blob, rootId] of roots) {
    if (!(await plugin.app.vault.adapter.exists(blob))) continue; // unlocked on another device
    const m = await readLockedMeta(plugin.app, blob);
    for (const x of [rootId, m?.rootId, ...(Array.isArray(m?.ids) ? m.ids : []), ...(Array.isArray(m?.items) ? m.items.map((i) => i?.id) : [])]) {
      const id = readId(x);
      if (id && id !== ROOT_ID && !(under && (sameId(id, rootId) || sameId(id, m?.rootId)))) out.add(id);
    }
  }
  return out;
}

/** Folders with such an action running, from the password to its end (0.686.2:
 *  it was only until the unlock was done; a second key press then found nothing
 *  locked and took the ordinary way, the readable trash included). `relockAlong`
 *  and `offerLockAgain` end it: every action that got notes ends in one of them. */
const busy = new Set<string>();
const release = (t: TakenAlong): void => { if (t.held) { t.held = false; busy.delete(t.folder); } };

/** 0.686.3: what's left to do once the action has happened. The folder is free
 *  afterwards, also when `work` throws before it gets to `offerLockAgain`. */
export async function finishAlong(taken: TakenAlong, work: () => Promise<void>): Promise<void> {
  try { await work(); } finally { release(taken); }
}

/** 0.686.3: an Undo that brings back notes that were locked has them readable
 *  until it has locked them again; its folder is busy as for the action. */
export async function undoAlong(taken: TakenAlong | null, work: () => Promise<void>): Promise<void> {
  if (!taken?.items.length) { await work(); return; }
  if (busy.has(taken.folder)) throw new UndoRefused("Something is still running in that folder. Try again in a moment.", true, true);
  busy.add(taken.folder);
  try { await work(); } finally { busy.delete(taken.folder); }
}

/** Another such action is running in `folder`: do nothing. Ask AFTER lockedUnder. */
export function alongRunning(folder: string): boolean {
  return busy.has(clean(folder));
}

/** Ask for the password and unlock what's locked under `roots`. Null: it didn't
 *  happen (cancelled, or a file wouldn't open), everything is as it was, and the
 *  person has been told. `dest`: the folder the notes go to, when that's another
 *  one: if it has no password, they're told first that the note will be readable
 *  there. */
export async function unlockAlong(
  plugin: StashpadPlugin, folder: string, roots: readonly StashpadId[], verb: AlongVerb,
  opts: { direct?: boolean; dest?: string } = {},
): Promise<TakenAlong | null> {
  const at = clean(folder);
  const taken: TakenAlong = { folder: at, items: [] };
  let found = await lockedUnder(plugin, at, roots, opts.direct);
  if (busy.has(at)) return null; // pressed twice
  if (!found.length) return taken;
  // They couldn't be locked again.
  const why = editHistoryRefusal(plugin.app);
  if (why) { notify(why, 15000); return null; }
  busy.add(at);
  try {
    if (opts.dest && !(await plugin.encryption.recheckFolderKeyOnDisk(clean(opts.dest))) && !(await confirmReadableThere(plugin, clean(opts.dest), found.length))) return null;
    const one = found.length === 1;
    if (!(await plugin.ensureFolderUnlocked(at, `There ${one ? "is a locked note" : `are ${found.length} locked notes`} under what's being ${verb}. Enter this folder's password to take ${one ? "it" : "them"} along. If you cancel, nothing is ${verb}.`))) {
      notify(`Nothing was ${verb}: ${one ? "a locked note under it needs" : `${found.length} locked notes under it need`} the folder's password first.`);
      return null;
    }
    const tried = new Set<string>();
    // Again after each round: an unlocked note can have locked notes under it.
    while (found.length) {
      for (const e of found) {
        tried.add(e.blob);
        const r = await plugin.unlockBundleAtResult(e.blob, { silent: true });
        if (!r.ok || !r.rootId) {
          await relockAlong(plugin, taken);
          notify(`Nothing was ${verb}: a locked note under it couldn't be unlocked.`);
          return null;
        }
        taken.items.push({ rootId: r.rootId, title: e.title, prevSibling: e.prevSibling, ids: [r.rootId, ...Object.values(r.idRemap)] });
      }
      found = opts.direct ? [] : (await lockedUnder(plugin, at, roots)).filter((e) => !tried.has(e.blob));
    }
    const ids = wasLocked(taken);
    taken.files = new Map((await readFolderSubtreeNodes(plugin.app, at)).filter((n) => ids.has(n.id)).map((n) => [n.id, n.file.path]));
    taken.held = true;
    return taken;
  } catch (e) {
    await relockAlong(plugin, taken); // 0.686.3
    throw e;
  } finally { if (!taken.held) busy.delete(at); }
}

function confirmReadableThere(plugin: StashpadPlugin, dest: string, n: number): Promise<boolean> {
  const it = n === 1 ? "it" : "they";
  return new Promise((resolve) => {
    new ConfirmModal(plugin.app, n === 1 ? "A locked note would become readable" : `${n} locked notes would become readable`,
      `There ${n === 1 ? "is a locked note" : `are ${n} locked notes`} under what you're moving, and “${nameOf(dest)}” has no password, so ${it} can't stay locked there.\nTo keep ${n === 1 ? "it" : "them"} locked, cancel and give “${nameOf(dest)}” a password first (Settings → Stashpad → Encryption).`,
      "Move and leave readable", resolve, "Cancel", true).open();
  });
}

/** 0.686.1: a note that was locked had its companion files (Edit History's whole
 *  text history) locked with it, and a move only takes the note. They go to the
 *  note's new place, or they'd stay readable in the old one. */
async function companionsFollow(plugin: StashpadPlugin, taken: TakenAlong, folder: string, idRemap: Record<string, StashpadId>): Promise<void> {
  const exts = plugin.settings.encryptCompanionExts ?? [];
  if (!taken.files?.size || !exts.some((e) => e?.trim())) return;
  const { vault } = plugin.app;
  const now = new Map((await readFolderSubtreeNodes(plugin.app, folder)).map((n) => [n.id, n.file.path]));
  let left = 0;
  for (const [id, was] of taken.files) {
    const is = now.get(idRemap[id] ?? id);
    if (!is || is === was) continue;
    for (const m of companionMoves(was, is, exts)) {
      const f = vault.getAbstractFileByPath(m.from);
      if (!(f instanceof TFile)) continue; // none, or its own plugin moved it
      try {
        if (await vault.adapter.exists(m.to)) throw new Error("there's one there already");
        await vault.rename(f, m.to);
      } catch (e) { left++; console.warn("[Stashpad] a locked note's companion file stayed behind", e); }
    }
    taken.files.set(id, is);
  }
  if (left) notify(`${left === 1 ? "A history file" : `${left} history files`} of a note that was locked couldn't go along. ${left === 1 ? "It's" : "They're"} still readable in the old folder.`, 0);
}

/** 0.686.1, for a Redo: one locked under `ids` since the Undo would stay behind. */
export async function refuseIfLockedUnder(plugin: StashpadPlugin, folder: string, ids: readonly StashpadId[], direct = false): Promise<void> {
  if ((await lockedUnder(plugin, folder, ids, direct)).length) refuseLocked("redone");
}

/** 0.686.3: one of `ids`, which an Undo or Redo needs, was locked in `folder`
 *  since, so it can't be found by its file. */
export async function refuseIfLocked(plugin: StashpadPlugin, folder: string, ids: Iterable<StashpadId>, verb: "undone" | "redone"): Promise<void> {
  if (await anyLocked(plugin, folder, ids)) refuseLocked(verb);
}

/** 0.686.4: how many locked files in `folder` hold one of `ids`. 0.686.6: at any
 *  depth, by the list of ids beside the file (it had to be the file's top note,
 *  so a lock two levels up was missed). */
export async function anyLocked(plugin: StashpadPlugin, folder: string, ids: Iterable<StashpadId>): Promise<number> {
  const want = new Set(ids);
  let n = 0;
  for (const e of want.size ? await lockedIn(plugin, clean(folder)) : []) {
    const holds = (e.rootId && want.has(e.rootId)) || (await readLockedMeta(plugin.app, e.blob))?.ids?.some((id) => want.has(id));
    if (holds && await plugin.app.vault.adapter.exists(e.blob)) n++;
  }
  return n;
}

function refuseLocked(verb: "undone" | "redone"): never {
  const msg = `Nothing was ${verb}: one of these notes was locked since. Unlock it, then try again.`;
  notify(msg);
  throw new UndoRefused(msg);
}

/** Lock them again in `folder` (default: where they were), deepest first.
 *  `skip`: ids that belong to another note there. Returns what it locked, and
 *  how many are still readable (said here too). */
export async function relockAlong(plugin: StashpadPlugin, taken: TakenAlong, folder = taken.folder, skip?: ReadonlySet<StashpadId>): Promise<{ put: PutAway[]; left: number }> {
  try { return await inLockBatch(plugin, (batch) => relock(plugin, batch, taken, folder, skip)); } finally { release(taken); }
}
async function relock(plugin: StashpadPlugin, batch: LockBatch, taken: TakenAlong, folder: string, skip?: ReadonlySet<StashpadId>): Promise<{ put: PutAway[]; left: number }> {
  const put: PutAway[] = [];
  if (!taken.items.length) return { put, left: 0 };
  const here = await plugin.idsInFolder(folder);
  let left = 0;
  for (const it of [...taken.items].reverse()) {
    if (!here.has(it.rootId) || skip?.has(it.rootId)) continue;
    // A blank title on record: its name was hidden, and stays so.
    const r = await plugin.lockNoteSubtree(folder, it.rootId, it.prevSibling, { silent: true, leaveElsewhere: true, batch, ...(it.title === "" ? { hideTitle: true } : {}) });
    if (r) put.push({ rootId: it.rootId, blob: r.blobPath }); else left++;
  }
  if (left) notify(`${left === 1 ? "A note that was locked is" : `${left} notes that were locked are`} still readable in “${nameOf(folder)}”. Lock ${left === 1 ? "it" : "them"} again from the note's menu.`, 0);
  return { put, left };
}

/** After the action: the notes that were locked are readable in `dest`. Keep
 *  the "lock again" reminder on them there and offer to do it now. `undoFolder`:
 *  whose Undo list the action is on, so that Undo takes back the lock first. */
export async function offerLockAgain(plugin: StashpadPlugin, taken: TakenAlong, dest: string, undoFolder: string, idRemap: Record<string, StashpadId> = {}): Promise<void> {
  try { await offer(plugin, taken, dest, undoFolder, idRemap); } finally { release(taken); }
}
async function offer(plugin: StashpadPlugin, taken: TakenAlong, dest: string, undoFolder: string, idRemap: Record<string, StashpadId>): Promise<void> {
  if (!taken.items.length) return;
  const at = clean(dest);
  await companionsFollow(plugin, taken, at, idRemap);
  const here = await plugin.idsInFolder(at);
  const now: TakenAlong = { folder: at, items: taken.items.map((i) => ({ ...i, rootId: idRemap[i.rootId] ?? i.rootId })).filter((i) => here.has(i.rootId)) };
  if (!now.items.length || !(await plugin.encryption.recheckFolderKeyOnDisk(at))) return; // no password there: they agreed to that
  const was = new Map(plugin.reEncryptWatching().filter((w) => w.folder === taken.folder).map((w) => [w.rootId, w]));
  now.items.forEach((i) => {
    const before = taken.items.find((t) => (idRemap[t.rootId] ?? t.rootId) === i.rootId);
    plugin.watchReEncrypt({ folder: at, rootId: i.rootId, title: i.title, count: (before && was.get(before.rootId)?.count) ?? 1, via: "unlock" });
  });
  await plugin.saveSettings();
  const n = now.items.length;
  plugin.notifications.show({
    message: `${n === 1 ? "A note that was locked is" : `${n} notes that were locked are`} readable now, in “${nameOf(at)}”.`,
    kind: "warning", category: "system", folder: at, duration: 0,
    actions: [{ label: "Lock again", onClick: () => { void lockAgain(plugin, now, clean(undoFolder)); } }],
  });
}

async function lockAgain(plugin: StashpadPlugin, taken: TakenAlong, undoFolder: string): Promise<void> {
  const n = taken.items.length;
  const { put } = await relockAlong(plugin, taken);
  if (!put.length) return;
  const locked = put.length;
  plugin.refreshOpenViewsForFolder(taken.folder);
  plugin.getUndoStack(undoFolder).push({
    label: `Lock ${n === 1 ? "a note" : `${n} notes`} again`,
    ...followsIds(plugin, put, goesBy(taken.items, "rootId", "prevSibling", "ids")), folders: [taken.folder],
    undo: async () => {
      // Outermost first: the others are inside it.
      const { stay: left, gone, idRemap } = await bringBack(plugin.app, put, (b) => plugin.unlockBundleAtResult(b, { silent: true }));
      followIds(taken.items, idRemap); // 0.712.1
      plugin.refreshOpenViewsForFolder(taken.folder);
      await sayGone(plugin, taken.folder, gone);
      if (left) throw new UndoRefused("It couldn't be unlocked, so it's still locked.", false, true);
    },
    redo: async () => {
      if (!canRedo(put)) return; // 0.712.1
      // 0.711.3: not one that was unlocked by hand meanwhile.
      const again = (await relockAlong(plugin, { ...taken, items: taken.items.filter((i) => put.some((p) => p.rootId === i.rootId)) })).put;
      for (const p of put) p.blob = again.find((a) => a.rootId === p.rootId)?.blob ?? null;
      plugin.refreshOpenViewsForFolder(taken.folder);
    },
  });
  plugin.notifications.show({ message: `Locked ${locked === 1 ? "the note" : `${locked} notes`} again in “${nameOf(taken.folder)}”.`, kind: "success", category: "system", folder: taken.folder });
}
