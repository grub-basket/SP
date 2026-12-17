/** 0.560.0: moving a note's subtree OUT into another Stashpad folder, and
 *  Unfold (the durable reverse of src/folder-fold.ts).
 *
 *  `moveSubtreeToFolder` is the shared piece: it carries a note's subtree —
 *  plaintext through `crossFolderPaste` (cut), locked children through
 *  `relockBundleInto` (re-encrypted under the new folder's key) — into
 *  another folder, optionally DISSOLVING the note itself so its children
 *  become the new folder's top level. Unfold uses it to put a fold's container
 *  back as its own folder; "Split this note out into its own Stashpad"
 *  (0.562.0) uses it too.
 *
 *  Unfold works from the fold manifest the fold left in the archived folder,
 *  so it survives a reload (the in-memory undo stack does not): the archived
 *  folder goes back to its old path, everything under the container note —
 *  including notes added since the fold — moves back as its top level, and
 *  the archive / trash / attachment / author files the fold moved come home.
 *  Undo of an Unfold puts the fold back. */
import { trashVaultFile } from "./trash";
import { Modal, Setting, SuggestModal, TFile, TFolder, type App } from "obsidian";
import { buildHomeFilename } from "./view-helpers";
import { openFolderSetup } from "./folder-setup-modal";
import type StashpadPlugin from "./main";
import type { ReEncryptWatchEntry } from "./settings";
import { readId } from "./id-service";
import { FolderKeystore } from "./folder-keystore";
import { ROOT_ID, siftMatch, type StashpadId } from "./types";
import { undoListEntry, undoRefusedWords, type OperationUndoResult } from "./undo-stack";
import { readFolderSubtreeNodes, readLockedMeta, type SubtreeNode } from "./encryption-ops";
import { noteEditedSince, serializeNote, splitFrontmatter } from "./stash-package";
import { ConfirmModal } from "./modals";
import { inLockBatch, type LockBatch } from "./lock-batch";
import { notify } from "./notify";
import { safeFileName } from "./safe-filename";
import {
  FOLD_MANIFEST, FOLD_SUBFOLDER_PREFIX, ensureFolder, isEncryptedFile, remapLockedRegistry, removeEmptyFolders,
  runUndoSteps, transferReEncryptWatch, uniqueFilePath, type FoldDirMapEntry, type FoldManifest, type UndoStep,
} from "./folder-fold";
import { writeOwnProps } from "./own-props-write";

const clean = (p: string): string => (p || "").replace(/^\/+|\/+$/g, "");
const baseName = (p: string): string => clean(p).split("/").pop() || clean(p);

export interface SubtreeMoveResult {
  movedRootIds: StashpadId[];
  idRemap: Record<string, string>;
  noteCount: number;
  relocked: number;
  /** Locked children that stayed where they were, with the reason. */
  left: string[];
  /** Locked children whose re-lock failed twice — UNLOCKED in the new folder. */
  plaintext: string[];
  /** 0.648.0 (review round 2): how many of the files the move made changed
   *  (or went) since; an Undo asks before running any step. */
  changedSinceMove?: () => Promise<number>;
  /** Third fix review of round 2: notes put under the moved notes since (an
   *  Undo would leave them without a parent). */
  addedUnderSince?: () => number;
  /** Fourth fix review of round 2: ids `addedUnderSince` doesn't count (the
   *  moved notes, the notes already under them, the roots of locked notes
   *  this move left unlocked). The unmerge adds the archived notes it moves
   *  back and its own unlocked archive roots. Fifth fix review: id to the
   *  path it's let off at (null: anywhere), see plugin.notesPutUnder. */
  ownUnder: Map<string, string | null>;
  /** Sixth fix review of round 2: the notes `addedUnderSince` counts under
   *  (the moved notes). The unmerge adds the archived notes it moves back,
   *  which its Undo takes away again. */
  underParents: Set<string>;
  /** Eleventh fix review: true when a file is at the path of a note this move
   *  removed (it came back since, edited: sync, or restored by hand). The
   *  Undo writes its old copy there, over the edits: it asks first. */
  takenChecks: Array<() => Promise<boolean>>;
  /** Ninth fix review: the roots a failed re-lock left unlocked (the Undo
   *  leaves them and says so; once locked by hand they don't count). */
  leftoverRoots: Set<string>;
  /** Fix review of round 2: takes the edit check's baseline again. Called by
   *  the operation when it is fully done, so its own later writes (re-locks,
   *  the Home note) don't read as "edited since". */
  rebaselineMove?: () => Promise<void>;
  /** Fix review of round 2: each re-locked note's own Undo conditions
   *  (relockBundleInto's `check`), asked before any step runs. */
  relockChecks: Array<() => Promise<string | null>>;
}

/** Ids of `rootId` and every note under it, from a folder snapshot. */
function subtreeIds(nodes: readonly SubtreeNode[], rootId: StashpadId): Set<string> {
  const kids = new Map<string, SubtreeNode[]>();
  for (const n of nodes) {
    const p = n.parent === null ? "" : String(n.parent);
    (kids.get(p) ?? kids.set(p, []).get(p)!).push(n);
  }
  const out = new Set<string>([String(rootId)]);
  const queue = [String(rootId)];
  while (queue.length) {
    const id = queue.shift()!;
    for (const k of kids.get(id) ?? []) {
      if (out.has(String(k.id))) continue; // cycle guard
      out.add(String(k.id));
      queue.push(String(k.id));
    }
  }
  return out;
}

/** Move note `rootId` (and everything under it) from `from` to `to`'s top
 *  level. `dissolveRoot`: the note itself is removed (to the trash, restorable
 *  by undo) and its CHILDREN become top-level notes instead. `skipIds`: direct
 *  children to leave out (Unfold drops the fold's own settings note).
 *  Each completed step pushes its undo onto the CALLER's `undoSteps` as it
 *  goes, so a throw half-way still leaves the caller able to roll back what
 *  already happened (0.562.1 — the list used to come back only on success). */
export async function moveSubtreeToFolder(
  plugin: StashpadPlugin, fromRaw: string, rootId: StashpadId, toRaw: string,
  opts: { dissolveRoot: boolean; skipIds?: StashpadId[]; batch: LockBatch },
  undoSteps: UndoStep[],
): Promise<SubtreeMoveResult> {
  const app = plugin.app;
  const from = clean(fromRaw);
  const to = clean(toRaw);
  const nodes = await readFolderSubtreeNodes(app, from);
  const root = nodes.find((n) => String(n.id) === String(rootId));
  if (!root) throw new Error("that note isn't in the folder any more");
  const ids = subtreeIds(nodes, rootId);
  const skip = new Set((opts.skipIds ?? []).map(String));
  const pasteRoots = (opts.dissolveRoot
    ? nodes.filter((n) => String(n.parent) === String(rootId) && !skip.has(String(n.id)))
    : [root]
  ).sort((a, b) => (a.created || "").localeCompare(b.created || "")).map((n) => n.id);

  const result: SubtreeMoveResult = { movedRootIds: [], idRemap: {}, noteCount: 0, relocked: 0, left: [], plaintext: [], relockChecks: [], ownUnder: new Map<string, string | null>(), underParents: new Set<string>(), leftoverRoots: new Set<string>(), takenChecks: [] };
  if (pasteRoots.length) {
    const res = await plugin.crossFolderPaste(from, pasteRoots, to, ROOT_ID, "cut");
    if (!res) throw new Error("the notes couldn't be moved");
    // forceUndo: the unmerge/split Undo asks before running any step, and a
    // rollback must not stop half-way (fix review of round 2).
    undoSteps.push({ label: "move the notes back", run: res.forceUndo });
    result.changedSinceMove = res.changedSinceMove;
    // Not the roots of locked children this move left unlocked (below): the
    // Undo leaves those where they are and says so.
    for (const id of Object.values(res.idRemap ?? {})) result.underParents.add(String(id));
    for (const [id, at] of res.ownUnder) result.ownUnder.set(id, at);
    // Sixth fix review: and notes locked under them since (res.lockedBase
    // is taken again by rebaselineMove when the operation is done).
    result.addedUnderSince = () => plugin.notesPutUnder(to, result.underParents, result.ownUnder, res.lockedBase(), result.leftoverRoots);
    result.rebaselineMove = res.rebaseline;
    result.movedRootIds = res.rootIds;
    result.noteCount = res.noteCount;
    result.idRemap = Object.fromEntries(Object.entries(res.idRemap ?? {}).filter(([a, b]) => a !== b));
    // Unlocked-by-the-user notes keep their "re-lock me" reminders.
    undoSteps.push(transferReEncryptWatch(plugin, from, to, ids, result.idRemap));
  }

  // Locked children: blobs directly in `from` whose parent is in the subtree.
  for (const b of app.vault.getFiles().filter((f) => f.parent?.path === from && f.extension === "stashenc")) {
    const meta = await readLockedMeta(app, b.path);
    if (!meta?.parentId || !ids.has(String(meta.parentId))) continue;
    if (skip.has(String(meta.rootId))) continue;
    const r = await plugin.relockBundleInto(b.path, to, { reparentTo: ROOT_ID, parentRemap: result.idRemap, batch: opts.batch });
    if (r.status === "moved" && r.undo) { result.relocked++; undoSteps.push({ label: `put “${b.basename}” back`, run: r.undo }); if (r.check) result.relockChecks.push(r.check); }
    else if (r.status === "plaintext") { result.plaintext.push(`${b.basename}: ${r.reason}`); if (r.rootId) { result.ownUnder.set(String(r.rootId), null); result.leftoverRoots.add(String(r.rootId)); } }
    else result.left.push(`${b.basename}: ${r.reason}`);
  }

  if (opts.dissolveRoot && root.file instanceof TFile) {
    const snap = await plugin.snapshotPaths([root.file.path]);
    await trashVaultFile(app, root.file);
    undoSteps.push({ label: "bring the note back", run: async () => { await plugin.restoreSnapshot(snap); } });
    result.takenChecks.push(takenSince(app, snap));
  }
  return result;
}

// --------------------------------------------------------------- Unfold ----

/** The fold manifest for a folded folder (by its OLD path), or null. Read from
 *  the shell the SETTINGS name (never one the manifest names). */
export async function readFoldManifest(plugin: StashpadPlugin, src: string): Promise<FoldManifest | null> {
  const map = plugin.settings.foldedFolders ?? {};
  const key = clean(src);
  const fold = Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
  if (!fold) return null;
  try { return JSON.parse(await plugin.app.vault.adapter.read(`${fold.shell}/${FOLD_MANIFEST}`)) as FoldManifest; }
  catch { return null; }
}

/** Where each of the old folder's archive/trash folders went: the manifest's
 *  dirMap (0.562.1+), its `bases` (0.560–0.562.0), or — for 0.558/0.559
 *  manifests — worked out from what it moved / re-locked. */
function foldDirMap(plugin: StashpadPlugin, m: FoldManifest): FoldDirMapEntry[] {
  if (m.dirMap) return m.dirMap;
  const out: FoldDirMapEntry[] = [];
  if (m.bases) {
    for (const kind of ["archive", "trash"] as const) if (m.bases[kind]) out.push({ from: `${m.src}/${kind}`, to: m.bases[kind]! });
    return out;
  }
  const name = baseName(m.src);
  const cands = [
    ...m.moved.map((x) => x.to.slice(0, x.to.lastIndexOf("/"))),
    ...(plugin.settings.lockedSubtrees ?? []).map((l) => clean(l.folder)),
  ];
  for (const kind of ["archive", "trash"] as const) {
    const top = `${m.dest}/${kind}/`;
    // Exactly from-<name> or from-<name> <n> (a unique suffix) — not from-<name> Other.
    const re = new RegExp(`^${(FOLD_SUBFOLDER_PREFIX + name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}( \\d+)?$`);
    const hit = cands.map((c) => (c.startsWith(top) ? c.slice(top.length).split("/")[0] : "")).find((seg) => re.test(seg));
    if (hit) out.push({ from: `${m.src}/${kind}`, to: `${top}${hit}` });
  }
  return out;
}

/** Drop anything in a manifest that points outside what a fold of `src` into
 *  `dest` could have touched — the manifest is a plain file in the vault, so a
 *  tampered or synced-in one must not steer Unfold at arbitrary paths. */
function sanitizeManifest(m: FoldManifest, src: string, dest: string, dirMap: FoldDirMapEntry[]): { dirMap: FoldDirMapEntry[]; moved: FoldManifest["moved"]; settingsNotePath: string | null } {
  const under = (p: unknown, root: string): boolean => typeof p === "string" && p.startsWith(`${root}/`) && !p.split("/").some((x) => x === ".." || x === ".");
  const okDir = dirMap.filter((d) => ["archive", "trash"].some((k) =>
    (d.from === `${src}/${k}` || (under(d.from, `${src}/${k}`) && (d.from.split("/").pop() ?? "").startsWith(FOLD_SUBFOLDER_PREFIX)))
    && under(d.to, `${dest}/${k}`) && (d.to.split("/").pop() ?? "").startsWith(FOLD_SUBFOLDER_PREFIX)
    && d.to.split("/").length === `${dest}/${k}`.split("/").length + 1));
  const moved = (Array.isArray(m.moved) ? m.moved : []).filter((x) => under(x.from, src)
    && (under(x.to, `${dest}/_attachments`) || under(x.to, `${dest}/_authors`) || under(x.to, `${dest}/archive`) || under(x.to, `${dest}/trash`)));
  const settingsNotePath = under(m.settingsNotePath, dest) && String(m.settingsNotePath).endsWith(".md")
    && String(m.settingsNotePath).split("/").length === dest.split("/").length + 1 ? m.settingsNotePath : null;
  const dropped = dirMap.length - okDir.length + (m.moved?.length ?? 0) - moved.length + (m.settingsNotePath && !settingsNotePath ? 1 : 0);
  if (dropped) console.warn(`[Stashpad] unfold: ignored ${dropped} manifest entr${dropped === 1 ? "y" : "ies"} outside the fold's folders`);
  return { dirMap: okDir, moved, settingsNotePath };
}

/** Why `src` can't be unfolded right now, or null. */
export async function unfoldRefusal(plugin: StashpadPlugin, src: string, m: FoldManifest | null): Promise<string | null> {
  const a = plugin.app.vault.adapter;
  if (!m) return `No merge record found for “${baseName(src)}”.`;
  const fold = plugin.settings.foldedFolders?.[src];
  // The manifest must describe THIS fold (it's a plain, editable file).
  if (!fold || m.src !== src || m.dest !== fold.into || m.shell !== fold.shell || String(m.containerId) !== String(fold.containerId)) {
    return `The merge record for “${baseName(src)}” doesn't match — not unmerging it automatically.`;
  }
  if (await a.exists(src)) return `A folder called “${src}” exists again — rename or move it first.`;
  if (!(await a.exists(m.shell))) return `The archived folder “${m.shell}” is gone, so there's nothing to bring back.`;
  if (!(plugin.app.vault.getAbstractFileByPath(m.dest) instanceof TFolder)) return `“${m.dest}” (where it was merged) no longer exists.`;
  return null;
}

/** `undo` resolves `false` when it refused (edited since; see FoldResult). */
export interface UnfoldResult { noteCount: number; relocked: number; problems: string[]; undo: () => Promise<OperationUndoResult> }

/** Reverse a fold from its manifest. Null when refused or rolled back. */
export function unfoldStashpadFolder(plugin: StashpadPlugin, srcRaw: string): Promise<UnfoldResult | null> {
  return inLockBatch(plugin, (batch) => unfoldNow(plugin, srcRaw, batch));
}
async function unfoldNow(plugin: StashpadPlugin, srcRaw: string, batch: LockBatch): Promise<UnfoldResult | null> {
  const app = plugin.app;
  const a = app.vault.adapter;
  const src = clean(srcRaw);
  const m = await readFoldManifest(plugin, src);
  const refusal = await unfoldRefusal(plugin, src, m);
  if (refusal || !m) { notify(refusal ?? "Can't unmerge."); return null; }
  const { dest, shell, containerId } = m;
  if (await plugin.stopForSubfolders(dest, [containerId], "unmerge")) return null;
  const name = baseName(src);
  const safe = sanitizeManifest(m, src, dest, foldDirMap(plugin, m));
  const steps: UndoStep[] = [];
  const createdDirs: string[] = [];
  const problems: string[] = [];
  let noteCount = 0;
  let relocked = 0;
  // Fix review 4: locked notes this unmerge left UNLOCKED (a re-lock failed
  // twice): a rollback doesn't lock them again, so its message mustn't say
  // nothing changed.
  let unlockedLeft = 0;
  // 0.648.0 (review round 2): the notes move's "changed since?" check, asked
  // by the Undo before it runs any step.
  let movedChanged: (() => Promise<number>) | null = null;
  let movedAdded: (() => number) | null = null;
  // Fourth fix review of round 2: what movedAdded leaves out (the move's
  // ownUnder); the archive step below adds its own notes to it.
  let movedOwn: Map<string, string | null> | null = null;
  let movedParents: Set<string> | null = null;
  let movedLeftovers: Set<string> | null = null;
  let movedRebaseline: (() => Promise<void>) | null = null;
  // Confirming review: the locked baseline when no moved notes gave one.
  let fallbackLockedBase: ReadonlyMap<string, string> | null = null;
  const relockChecks: Array<() => Promise<string | null>> = [];
  const takenChecks: Array<() => Promise<boolean>> = [];
  // Fix review 6: reminders written from now on are this unmerge's.
  const startedAt = new Date().toISOString();
  // Fix review 7/8: re-lock reminders (reEncryptWatch) of unlocked notes in
  // the unmerged folder. A rollback or an Undo archives the folder again by a
  // raw rename (src → shell): nothing re-points them for sure
  // (remapLockedRegistry moves only the locked-notes list; Obsidian may or may
  // not report the rename), and a "Previously encrypted" view redrawing
  // meanwhile prunes reminders whose notes it can't find. So they are taken
  // before, and put back naming the archived copy, held from pruning for a
  // while (Obsidian's file list may still show the notes at the old place).
  const remindersIn = (folder: string): ReEncryptWatchEntry[] =>
    (plugin.settings.reEncryptWatch ?? []).filter((w) => w.folder === folder).map((w) => ({ ...w }));
  // Fix review 9: only a reminder whose note went with the folder: one the
  // undo pointed elsewhere (a note moved back to the destination; its
  // reminder moved back with it) is left alone, and a reminder pruned meanwhile
  // comes back only when its note is on disk in the archived copy.
  // (remapLockedRegistry, in the archive step, already moves the rest.)
  // Returns whether the folder went back to the archive, and how many
  // reminders now name the archived copy.
  const followToShell = async (taken: readonly ReEncryptWatchEntry[]): Promise<{ rolled: boolean; atShell: number }> => {
    let rolled = false;
    try { rolled = !(await a.exists(src)) && await a.exists(shell); } catch { return { rolled: false, atShell: 0 }; }
    if (!rolled || !taken.length) return { rolled, atShell: 0 };
    // The ids of the notes now in the archived copy, from their frontmatter
    // (Fix review 10's live run: file names don't do: an id not in the
    // generated form, older or hand-made, isn't in one). Read from disk, as
    // Obsidian may not have seen the rename yet. Only on this rare path, and
    // the copy holds just what stayed behind. Null when the folder can't be
    // listed (then nothing is ruled out); an unreadable note is skipped.
    // Fix review 12: what was read is kept even when something wasn't: a
    // note whose id was found IS there; only a missing id with the read
    // incomplete (unlistable, or a note that couldn't be read: a cloud
    // placeholder) is unknown.
    const ids = new Set<string>();
    let complete = false;
    try {
      let unreadable = false;
      for (const p of (await a.list(shell)).files) {
        if (!p.endsWith(".md")) continue;
        try { const id = readId(splitFrontmatter(await a.read(p)).fm.id); if (id) ids.add(id); } catch { unreadable = true; }
      }
      complete = !unreadable;
    } catch { complete = false; }
    const holdUntil = Date.now() + 10 * 60_000;
    const list = [...(plugin.settings.reEncryptWatch ?? [])];
    let atShell = 0;
    for (const t of taken) {
      const id = String(t.rootId);
      const present = ids.has(id);
      // Known NOT to be in the archived copy (a note deleted after the
      // unmerge, its reminder not pruned yet): no hold, so the prune drops it
      // as before.
      if (complete && !present) {
        const j = list.findIndex((w) => String(w.rootId) === id && w.folder === shell);
        if (j >= 0) { const { holdUntil: _drop, ...unheld } = list[j]; list[j] = unheld; }
        continue;
      }
      // There, or unknown: it keeps a held reminder in the archived copy
      // (losing one is worse than a row that's pruned in 10 minutes), but the
      // message counts only notes known to be there.
      const i = list.findIndex((w) => String(w.rootId) === id && (w.folder === shell || w.folder === src));
      if (i >= 0) { list[i] = { ...list[i], folder: shell, holdUntil }; if (present) atShell++; continue; }
      // Its reminder went back to the destination with the note's move-back.
      // Fix review 11: judged by the NOTE: when the archived copy holds it
      // too (the move-back missed a renamed copy, or failed), it gets its own
      // reminder there (one per folder). Unknown: the move-back is trusted.
      if (!present && list.some((w) => String(w.rootId) === id && w.folder === dest)) continue;
      list.push({ ...t, folder: shell, holdUntil });
      if (present) atShell++;
    }
    plugin.settings.reEncryptWatch = list;
    try { await plugin.saveSettings(); } catch (e2) { console.warn("[Stashpad] unfold: couldn't save the re-lock reminders", e2); }
    return { rolled, atShell };
  };
  const keyScanIf = async (folder: string): Promise<void> => {
    if (await new FolderKeystore(app).hasFile(folder)) {        // 0.615.0: .stashkey or its copy
      try { await plugin.encryption.forceFullKeyScan(); } catch (e) { console.warn("[Stashpad] unfold: key re-scan failed", e); }
    }
  };
  const moveBack = async (fromPath: string, toPath: string, record: Array<{ from: string; to: string }>): Promise<void> => {
    const f = app.vault.getAbstractFileByPath(fromPath);
    if (!(f instanceof TFile)) return;
    await ensureFolder(app, toPath.slice(0, toPath.lastIndexOf("/")), createdDirs);
    const target = await uniqueFilePath(app, toPath);
    await app.fileManager.renameFile(f, target);
    record.push({ from: fromPath, to: target });
  };
  const fileMoves: Array<{ from: string; to: string }> = [];
  steps.push({ label: "remove the folders unfold made", run: () => removeEmptyFolders(app, createdDirs) });
  // Fix review 8: pushed right AFTER "archive the folder again" below, so it
  // runs right BEFORE it (steps undo newest first). It ran after it: the
  // folder had already gone back into the archive with these files inside,
  // so archive notes (and anything else moved back) stayed in the archived
  // copy instead of the destination, and Undo still said all was well.
  const moveFilesBack: UndoStep = {
    label: "move files back into the destination",
    run: async () => {
      for (const mv of [...fileMoves].reverse()) {
        const f = app.vault.getAbstractFileByPath(mv.to);
        if (!(f instanceof TFile) || await a.exists(mv.from)) continue;
        await ensureFolder(app, mv.from.slice(0, mv.from.lastIndexOf("/")));
        await app.fileManager.renameFile(f, mv.from);
      }
    },
  };

  try {
    // ---- 1. The archived folder goes back to its old path ----------------
    await ensureFolder(app, src.split("/").slice(0, -1).join("/"), createdDirs);
    plugin.suppressFolderDelete(shell);
    await a.rename(shell, src);
    // Fix review 11: its undo is registered right after the rename (below),
    // before the bookkeeping that can throw: a failed save used to leave the
    // folder out of the archive with nothing to put it back, and later
    // unmerges refused ("exists again").
    steps.push({
      label: "archive the folder again",
      critical: true,
      run: async () => {
        if (await a.exists(shell)) throw new Error(`“${shell}” exists again`);
        if (plugin.secureFolderOf(src)) throw new Error(`“${src}” is a secure folder now`);
        if (plugin.secureFolderOf(shell)) throw new Error(`“${shell}” is in a secure folder now`);
        plugin.closeStashpadTabsFor(src);
        plugin.suppressFolderDelete(src);
        await a.rename(src, shell);
        // Fix review 10: the records (locked notes, re-lock reminders) follow
        // only once the rename has happened, as in step 1 and the merge: they
        // used to move first and stayed naming the archived copy when the
        // rename failed, while the notes were still here.
        remapLockedRegistry(plugin, src, shell);
        // Fix review 11: the rename (this step's real work) is done: a failed
        // save of the bookkeeping must not fail the step and stop the rest
        // (the in-memory records are right; the next save writes them).
        try { await plugin.saveSettings(); } catch (e) { console.warn("[Stashpad] unfold undo: couldn't save the moved records", e); }
        await keyScanIf(shell);
        plugin.invalidateStashpadFoldersMemo();
      },
    });
    steps.push(moveFilesBack);
    remapLockedRegistry(plugin, shell, src);
    await plugin.saveSettings();
    await keyScanIf(src);
    plugin.invalidateStashpadFoldersMemo();

    // ---- 2. Everything under the container comes back as the top level ----
    // From disk, not the metadata cache (cold right after a reload), so the
    // settings note is never mistaken for an ordinary note and moved back.
    let settingsId: unknown = null;
    if (safe.settingsNotePath) {
      const f = app.vault.getAbstractFileByPath(safe.settingsNotePath);
      if (f instanceof TFile) {
        try { settingsId = splitFrontmatter(await app.vault.read(f)).fm.id ?? null; } catch { /* unreadable */ }
        if (settingsId !== null) {
          const snap = await plugin.snapshotPaths([f.path]);
          await trashVaultFile(app, f);
          steps.push({ label: "bring the settings note back", run: async () => { await plugin.restoreSnapshot(snap); } });
          takenChecks.push(takenSince(app, snap));
        }
      }
    }
    const containerThere = (await readFolderSubtreeNodes(app, dest)).some((n) => String(n.id) === String(containerId));
    if (containerThere) {
      const r = await moveSubtreeToFolder(plugin, dest, containerId, src, { dissolveRoot: true, skipIds: settingsId !== null ? [String(settingsId)] : [], batch }, steps);
      movedChanged = r.changedSinceMove ?? null;
      // Confirming review 2: a container with no plain children pastes
      // nothing, so the move gives no check; the archived notes moved back
      // below still need one (baseline taken when the unmerge ends).
      movedAdded = r.addedUnderSince ?? (() => plugin.notesPutUnder(src, r.underParents, r.ownUnder, fallbackLockedBase ?? undefined, r.leftoverRoots));
      movedOwn = r.ownUnder;
      movedParents = r.underParents;
      movedLeftovers = r.leftoverRoots;
      movedRebaseline = r.rebaselineMove ?? null;
      relockChecks.push(...r.relockChecks);
      takenChecks.push(...r.takenChecks);
      noteCount = r.noteCount;
      relocked += r.relocked;
      problems.push(...r.left, ...r.plaintext);
      // 0.648.0 (fix review): counts only in the notice; names to the console.
      if (r.plaintext.length) { unlockedLeft += r.plaintext.length; console.warn("[Stashpad] unmerge: now unlocked (re-locking failed)", r.plaintext); notify(`⚠️ Unmerge: ${r.plaintext.length} locked note${r.plaintext.length === 1 ? " is" : "s are"} now UNLOCKED in “${name}” — re-locking failed. Lock them by hand: listed in the “Previously encrypted” view.`, { duration: 0 }); }
    } else {
      problems.push(`the “${name}” note in “${baseName(dest)}” is gone, so no notes came back`);
      // Confirming review of round 2: the archived notes it moves back below
      // can still get notes put under them since; the Undo moves them back
      // into the archive without those. Asked like the moved notes are.
      const own = new Map<string, string | null>();
      const parents = new Set<string>();
      movedOwn = own; movedParents = parents;
      movedAdded = () => plugin.notesPutUnder(src, parents, own, fallbackLockedBase ?? undefined);
    }

    // ---- 3. Archive, trash, attachments, authors --------------------------
    const reparented: string[] = [];
    for (const d of safe.dirMap) {
      const isArchive = d.to.startsWith(`${dest}/archive/`);
      if (isArchive) {
        // Encrypted archive blobs re-lock under the old folder's key.
        for (const b of app.vault.getFiles().filter((f) => f.path.startsWith(`${d.to}/`) && f.extension === "stashenc")) {
          const rel = (b.parent?.path ?? d.to).slice(d.to.length);
          await ensureFolder(app, `${d.from}${rel}`, createdDirs);
          const r = await plugin.relockBundleInto(b.path, src, { reparentTo: ROOT_ID, blobFolder: `${d.from}${rel}`, batch });
          if (r.status === "moved" && r.undo) { relocked++; steps.push({ label: `put “${b.basename}” back`, run: r.undo }); if (r.check) relockChecks.push(r.check); }
          else {
            problems.push(`${b.basename}: ${r.reason}`);
            // Fix review 2 (M): archive re-locks that left notes UNLOCKED get
            // the same loud notice as the folder's own (step 2); they were one
            // more line in "N things didn't go as planned (developer console)",
            // which a phone can't show. Fix review 4: at once, like step 2, so
            // a later failure (rolled back) can't swallow it.
            if (r.status === "plaintext") {
              unlockedLeft++;
              // Fourth fix review of round 2: its root keeps a live parent
              // (a moved note) and is this unmerge's own, not "put under".
              if (r.rootId) { movedOwn?.set(String(r.rootId), null); movedLeftovers?.add(String(r.rootId)); }
              console.warn("[Stashpad] unmerge: archived notes now unlocked (re-locking failed)", b.path);
              notify(`⚠️ Unmerge: a locked archive file's notes are now UNLOCKED in “${name}” — re-locking failed. Lock them by hand: listed in the “Previously encrypted” view.`, { duration: 0 });
            }
          }
        }
      }
      const before = fileMoves.length;
      for (const f of app.vault.getFiles().filter((x) => x.path.startsWith(`${d.to}/`) && (!isArchive || !isEncryptedFile(app, x)))) {
        await moveBack(f.path, `${d.from}/${f.path.slice(d.to.length + 1)}`, fileMoves);
      }
      if (!isArchive) {
        // Confirming review of round 2: notes it moves back into the trash
        // folder are its own too (the merge counts them as its own), not
        // "put under since" (they refused every Undo of the unmerge).
        for (const mv of fileMoves.slice(before)) {
          if (!mv.to.endsWith(".md")) continue;
          const f = app.vault.getAbstractFileByPath(mv.to);
          if (!(f instanceof TFile)) continue;
          // Confirming review 3: and parents the Undo takes back (like the
          // archived notes below), and an entry already there (a moved note,
          // a leftover) isn't overwritten by a duplicate id here.
          try {
            const id = readId(splitFrontmatter(await app.vault.read(f)).fm.id);
            if (id) { if (!movedOwn?.has(String(id))) movedOwn?.set(String(id), mv.to); movedParents?.add(String(id)); }
          } catch { /* unreadable: counted if it hangs under a moved note */ }
        }
        continue;
      }
      for (const mv of fileMoves.slice(before)) {
        if (!mv.to.endsWith(".md")) continue;
        const f = app.vault.getAbstractFileByPath(mv.to);
        if (!(f instanceof TFile)) continue;
        const { fm } = splitFrontmatter(await app.vault.read(f));
        // Fourth fix review of round 2: the archived notes this unmerge moves
        // back are its own (an archived child of a moved note keeps that
        // note as its parent, and refused the Undo for good). Fifth fix
        // review: only while it stays there.
        const archivedId = readId(fm.id);
        // Sixth fix review: and a parent its Undo takes back (a note restored
        // from under it counts as put under it).
        // Confirming review 3: never over an entry already there (a moved
        // note's, a leftover's): a duplicate id refused every Undo.
        if (archivedId) { if (!movedOwn?.has(String(archivedId))) movedOwn?.set(String(archivedId), mv.to); movedParents?.add(String(archivedId)); }
        if (String(fm.parent) !== String(containerId)) continue;
        await writeOwnProps(app, f, (x) => { x.parent = ROOT_ID; });
        reparented.push(mv.to);
      }
    }
    steps.push({
      label: "point archived notes at the container again",
      run: async () => {
        for (const p of reparented) {
          const f = app.vault.getAbstractFileByPath(p);
          if (f instanceof TFile) await writeOwnProps(app, f, (x) => { x.parent = containerId; });
        }
      },
    });
    for (const mv of safe.moved) {
      if (!mv.to.startsWith(`${dest}/_attachments/`) && !mv.to.startsWith(`${dest}/_authors/`)) continue;
      await moveBack(mv.to, mv.from, fileMoves);
    }

    // ---- 4. Bookkeeping ----------------------------------------------------
    // Placement and default folder as they were before the fold — only this
    // folder's, never a whole-list snapshot.
    if (m.placement && m.placement !== "normal" && plugin.folderPlacement(src) === "normal") {
      await plugin.setFolderPlacement(src, m.placement);
      steps.push({ label: "un-pin / un-hide it again", run: () => plugin.setFolderPlacement(src, "normal") });
    }
    if (m.wasDefault && clean(plugin.settings.folder || "") === dest) {
      plugin.settings.folder = src;
      await plugin.saveSettings();
      steps.push({ label: "point the default folder at the destination again", run: async () => { if (clean(plugin.settings.folder || "") === src) { plugin.settings.folder = dest; await plugin.saveSettings(); } } });
    }
    const redirect = plugin.settings.foldedFolders?.[src];
    const r2 = { ...(plugin.settings.foldedFolders ?? {}) };
    delete r2[src];
    plugin.settings.foldedFolders = r2;
    await plugin.saveSettings();
    steps.push({
      label: "restore the link redirect",
      run: async () => {
        if (!redirect) return;
        plugin.settings.foldedFolders = { ...(plugin.settings.foldedFolders ?? {}), [src]: redirect };
        await plugin.saveSettings();
      },
    });
    // Keep the manifest as a record, renamed so it isn't read as a live fold.
    const done = `${src}/${FOLD_MANIFEST.replace(/\.json$/, ".unfolded.json")}`;
    try {
      if (await a.exists(`${src}/${FOLD_MANIFEST}`)) {
        await a.rename(`${src}/${FOLD_MANIFEST}`, done);
        steps.push({ label: "restore the fold manifest", run: async () => { if (await a.exists(done)) await a.rename(done, `${src}/${FOLD_MANIFEST}`); } });
      }
    } catch (e) { console.warn("[Stashpad] unfold: couldn't rename the manifest", e); }
    // The from-<name> folders, once empty.
    await removeEmptyFolders(app, safe.dirMap.map((d) => d.to));
    await removeEmptyFolders(app, [...new Set(safe.moved.map((x) => x.to.slice(0, x.to.lastIndexOf("/"))))]);

    plugin.invalidateStashpadFoldersMemo();
    plugin.refreshOpenViewsForFolder(dest);
    plugin.refreshOpenViewsForFolder(src);
    // Fix review of round 2: the baseline again, now the unmerge is done (the
    // re-locks after the paste rewrote some of the files it compares against).
    if (movedRebaseline) {
      try { await movedRebaseline(); } catch (e) { console.warn("[Stashpad] unmerge: couldn't re-read the moved notes for Undo", e); }
    }
    // Confirming review: with no moved notes (container gone), the baseline
    // is taken here: notes already under the archived notes now aren't "put
    // under since" while they stay where they are.
    if (!movedRebaseline) {
      fallbackLockedBase = plugin.lockedRootsNow();
      if (movedOwn && movedParents) for (const [id, path] of plugin.idsPutUnder(src, movedParents)) if (!movedOwn.has(id)) movedOwn.set(id, path);
    }
    let undone = false;
    // Fix review of round 2: one run at a time (toast Undo + Mod+Z).
    let undoing = false;
    const undoOnce = async (): Promise<OperationUndoResult> => {
        if (undone) { notify(`The unmerge of “${name}” was already undone.`); return; }
        // Still THIS unfold? A re-fold or a new folder at the archived path since
        // then makes the steps below wrong.
        const live = await a.exists(src) && !(await a.exists(shell)) && !plugin.settings.foldedFolders?.[src];
        // Round 30: made a secure folder since: folding it back would move its
        // encrypted notes into the archive and plain copies back.
        // Eleventh fix review: these are refusals (the list kept them as undone).
        if (plugin.secureFolderOf(src)) { const refused = `Nothing to undo: “${name}” is a secure folder now.`; notify(refused); return { refused }; }
        // Round 35: or the folder it was merged into is (its notes and locked
        // files would go back into it unencrypted, or with plain titles).
        if (plugin.secureFolderOf(dest)) { const refused = `Nothing to undo: “${baseName(dest)}” is a secure folder now.`; notify(refused); return { refused }; }
        // Review round 2: notes edited since would be replaced by their
        // pre-unmerge copies: refused, nothing changes.
        // Eleventh fix review: and a note it removed (the container, the
        // settings note) back at its path since: written over by the Undo.
        let takenBack = 0;
        if (live) for (const c of takenChecks) if (await c()) takenBack++;
        const changed = (live && movedChanged ? await movedChanged() : 0) + takenBack;
        // Fix review of round 2: and the locked notes it moved.
        let lockedChanged = 0;
        if (live) for (const c of relockChecks) if (await c()) lockedChanged++;
        // Third fix review of round 2: and notes put under the moved ones
        // since (they'd stay in the folder's archived copy without a parent).
        const added = live && movedAdded ? movedAdded() : 0;
        if (changed || lockedChanged || added) { const refused = undoRefusedWords("unmerge", changed, lockedChanged, added); notify(refused); return { refused }; }
        if (!live) { const refused = `Nothing to undo: “${name}” was merged again or changed since this unmerge.`; notify(refused); return { refused }; }
        undone = true;
        // Fix review 8: unlocked notes still in the folder go into the
        // archived copy with it; their reminders follow (see followToShell).
        const taken = remindersIn(src);
        const { failed, aborted } = await runUndoSteps(steps);
        const { atShell } = await followToShell(taken);
        plugin.invalidateStashpadFoldersMemo();
        plugin.refreshOpenViewsForFolder(dest);
        const still = atShell
          ? ` ${atShell === 1 ? "One unlocked note that was" : `${atShell} unlocked notes that were`} encrypted went with it into its archived copy, “${shell}”: lock ${atShell === 1 ? "it" : "them"} by hand (listed in “Previously encrypted”).`
          : "";
        notify((aborted
          ? `Stopped folding “${name}” back in: ${failed[failed.length - 1]} failed, and the rest depends on it — see the console.`
          : failed.length ? `Folded “${name}” back in, but some steps failed (${failed.join(", ")}) — see the console.` : `“${name}” is folded into “${baseName(dest)}” again.`) + still, still ? { duration: 0 } : undefined);
    };
    return {
      noteCount, relocked, problems,
      undo: async (): Promise<OperationUndoResult> => {
        if (undoing) { notify(`The Undo of the unmerge of “${name}” is already running.`); return "busy"; }
        undoing = true;
        try { return await undoOnce(); } finally { undoing = false; }
      },
    };
  } catch (e) {
    console.error("[Stashpad] unfold failed — rolling back", e);
    // Fix review 5/6/7: the re-lock reminders this unmerge wrote (notes it
    // left UNLOCKED), taken BEFORE the rollback: a "Previously encrypted" view
    // that redraws during it prunes reminders whose folder is gone. They count
    // whatever `unlockedLeft` says (a re-lock inside step 2's
    // moveSubtreeToFolder can write its reminder and then throw before
    // returning).
    const mine = (plugin.settings.reEncryptWatch ?? [])
      .filter((w) => (w.folder === src || w.folder === shell) && typeof w.unlockedAt === "string" && w.unlockedAt >= startedAt).length;
    const taken = remindersIn(src);
    const { failed } = await runUndoSteps(steps);
    plugin.invalidateStashpadFoldersMemo();
    plugin.refreshOpenViewsForFolder(dest);
    const { rolled: rolledToShell } = await followToShell(taken);
    const left = Math.max(unlockedLeft, mine);
    const seeAbove = unlockedLeft ? ` (see the warning${unlockedLeft === 1 ? "" : "s"} above)` : "";
    const where = left && rolledToShell ? ` ${left === 1 ? "It's" : "They're"} now in the merged folder's archived copy, “${shell}”.` : "";
    const leftWords = left === 1
      ? ` One locked note was left UNLOCKED before that${seeAbove} and stays unlocked: lock it by hand.${where}`
      : left > 1
        ? ` ${left} locked notes were left UNLOCKED before that${seeAbove} and stay unlocked: lock them by hand.${where}`
        : "";
    notify(`Couldn't unfold “${name}”: ${(e as Error).message}. ${failed.length ? `Rolling back also hit problems (${failed.join(", ")}) — see the console.` : left ? "Everything else was put back." : "Nothing was changed."}${leftWords}`, { duration: 0 });
    return null;
  }
}

/** Pick one of the folded folders (Sift-matched). */
class FoldedFolderModal extends SuggestModal<string> {
  constructor(app: App, private plugin: StashpadPlugin, private only: string | null, private onPick: (src: string) => void) {
    super(app);
    this.setPlaceholder("Unmerge which folder?");
  }
  getSuggestions(query: string): string[] {
    const q = query.trim();
    return Object.entries(this.plugin.settings.foldedFolders ?? {})
      .filter(([, f]) => !this.only || clean(f.into) === this.only)
      .map(([src]) => src)
      .filter((src) => !q || siftMatch(q, src));
  }
  renderSuggestion(src: string, el: HTMLElement): void {
    const f = this.plugin.settings.foldedFolders?.[src];
    el.createDiv({ text: baseName(src) });
    if (f) el.createEl("small", { text: `merged into ${baseName(f.into)} · ${new Date(f.at).toLocaleDateString()}` });
  }
  onChooseSuggestion(src: string): void { this.onPick(src); }
}

/** Entry point: pick (unless given) → confirm → unfold → notify with Undo / Open.
 *  `into` limits the picker to folders folded into that folder. */
export async function runUnfoldFlow(plugin: StashpadPlugin, srcRaw?: string, into?: string): Promise<void> {
  const go = async (src: string): Promise<void> => {
    const m = await readFoldManifest(plugin, src);
    const refusal = await unfoldRefusal(plugin, src, m);
    if (refusal || !m) { notify(refusal ?? "Can't unmerge."); return; }
    const name = baseName(src);
    new ConfirmModal(
      plugin.app,
      `Unmerge “${name}” out of “${baseName(m.dest)}”?`,
      `Everything under the “${name}” note in **${baseName(m.dest)}** — including notes added since — moves back into its own folder, **${src}**, as its top level.\n`
        + `Its archive, trash, attachments and locked notes come back too (locked notes re-lock with ${name}'s key; you may be asked for passwords).\n`
        + "You can undo this.",
      "Unmerge",
      (ok) => {
        if (!ok) return;
        void (async () => {
          const res = await unfoldStashpadFolder(plugin, src);
          if (!res) return;
          if (res.problems.length) console.warn("[Stashpad] unmerge: what didn't go as planned", res.problems);
          const undoButton = plugin.pushUndoWithButton(src, { label: `Unmerge “${name}”`, undo: undoListEntry(res.undo) });
          plugin.notifications.show({
            message: `Unmerged **${name}** — ${res.noteCount} note${res.noteCount === 1 ? "" : "s"} back in their own folder.`
              + (res.relocked ? ` ${res.relocked} locked note${res.relocked === 1 ? "" : "s"} re-locked with its key.` : "")
              // 0.648.0 (fix review): counts only (each line names a note); the list goes to the console.
              + (res.problems.length ? ` ${res.problems.length} thing${res.problems.length === 1 ? "" : "s"} didn't go as planned (listed in the developer console).` : ""),
            kind: res.problems.length ? "warning" : "success", category: "move", folder: src, duration: 0,
            open: { folder: src, button: "Open" },
            actions: [{ label: "Undo", onClick: undoButton }],
          });
          void plugin.activateViewForFolder(src);
        })();
      },
    ).open();
  };
  if (srcRaw) { await go(clean(srcRaw)); return; }
  const entries = Object.entries(plugin.settings.foldedFolders ?? {}).filter(([, f]) => !into || clean(f.into) === clean(into));
  if (!entries.length) { notify(into ? `Nothing has been merged into “${baseName(into)}”.` : "No merged folders to unmerge."); return; }
  new FoldedFolderModal(plugin.app, plugin, into ? clean(into) : null, (s) => void go(s)).open();
}

// ------------------------------------------------------------ Split out ----

/** A folder name from a note's first line: markdown/heading marks and
 *  characters a path can't hold are dropped; empty → "Split note". */
function folderNameFromTitle(body: string): string {
  const first = (body.split("\n").find((l) => l.trim()) ?? "").replace(/^#+\s*/, "").replace(/[*_`~[\]]/g, "");
  return safeFileName(first, { max: 80, fallback: "Split note", linkSafe: true });
}

/** Ask for the new folder's name (prefilled from the note's title). */
class SplitOutModal extends Modal {
  private name: string;
  constructor(
    app: App, private from: string, private title: string, private counts: { children: number; locked: number },
    private onSubmit: (name: string) => void,
  ) {
    super(app);
    this.name = title;
  }
  onOpen(): void {
    this.modalEl.addClass("stashpad-compact-modal");
    this.titleEl.setText(`Split “${this.title}” out into its own folder?`);
    const c = this.contentEl;
    c.empty();
    const parent = this.from.includes("/") ? this.from.slice(0, this.from.lastIndexOf("/")) : "";
    c.createEl("p", { text: `A new Stashpad folder is made next to “${baseName(this.from)}”${parent ? ` (in ${parent})` : " (at the vault root)"}. The note's ${this.counts.children} child note${this.counts.children === 1 ? "" : "s"} become its top level, and the note's own text goes on its Home.` });
    if (this.counts.locked) {
      c.createEl("p", { cls: "mod-warning", text: `${this.counts.locked} locked note${this.counts.locked === 1 ? "" : "s"} under it stay in “${baseName(this.from)}”: the new folder has no encryption key yet.` });
    }
    let submit = (): void => {};
    new Setting(c).setName("Folder name").addText((t) => {
      t.setValue(this.name).onChange((v) => { this.name = v; });
      t.inputEl.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); submit(); } });
      window.setTimeout(() => { t.inputEl.focus(); t.inputEl.select(); }, 0);
    });
    c.createEl("p", { text: "You can undo this.", cls: "setting-item-description" });
    submit = () => {
      const n = safeFileName(this.name, { max: 80, linkSafe: true });
      if (!n) { notify("Give the folder a name."); return; }
      this.close();
      this.onSubmit(n);
    };
    new Setting(c)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) => b.setButtonText("Split out").setCta().onClick(() => submit()));
  }
  onClose(): void { this.contentEl.empty(); }
}

/** `undo` resolves `false` when it refused (edited since; see FoldResult). */
export interface SplitOutResult { folder: string; noteCount: number; problems: string[]; undo: () => Promise<OperationUndoResult> }

/** The file of the note to split out, or null (said). 0.710.0 (T3249): from what
 *  the move itself reads, so a note in a plain subfolder is found too; it was
 *  looked for right in the folder only, and "isn't in the folder any more". */
async function fileToSplitOut(plugin: StashpadPlugin, from: string, noteId: StashpadId, nodes: readonly SubtreeNode[]): Promise<TFile | null> {
  const node = nodes.find((n) => String(n.id) === String(noteId));
  if (node) return node.file;
  const other = plugin.resolveNoteFileInFolder(from, noteId, { subfolders: true })?.parent?.path;
  notify(other ? `That note belongs to “${other}”, a Stashpad of its own. Open that folder to split it out.` : "That note isn't in the folder any more.");
  return null;
}

/** Move note `noteId` of `from` into a NEW Stashpad folder `target` (a path):
 *  its children become the top level, its own text goes on the new Home, and
 *  the note itself goes to the trash. Undo moves everything back and parks the
 *  new folder in the vault's .trash. Null when refused or rolled back. */
export function splitNoteOut(plugin: StashpadPlugin, fromRaw: string, noteId: StashpadId, target: string): Promise<SplitOutResult | null> {
  return inLockBatch(plugin, (batch) => splitNow(plugin, fromRaw, noteId, target, batch));
}
async function splitNow(plugin: StashpadPlugin, fromRaw: string, noteId: StashpadId, target: string, batch: LockBatch): Promise<SplitOutResult | null> {
  const app = plugin.app;
  const a = app.vault.adapter;
  const from = clean(fromRaw);
  if (await a.exists(target)) { notify(`“${target}” already exists — pick another name.`); return null; }
  const file = await fileToSplitOut(plugin, from, noteId, await readFolderSubtreeNodes(app, from));
  if (!file || await plugin.stopForSubfolders(from, [noteId], "split")) return null;
  const noteBody = splitFrontmatter(await app.vault.read(file)).body.replace(/\s+$/, "");
  const steps: UndoStep[] = [];
  let created: string;
  try {
    created = (await plugin.createNewStashpad(target)).folder;
  } catch (e) { notify(`Couldn't create “${target}”: ${(e as Error).message}`); return null; }
  // createNewStashpad can REDIRECT a refused name (e.g. to the vault root, or to
  // an existing Stashpad there). Never move notes into — or, on undo, park in
  // the trash — a folder this split didn't just make at the asked-for path.
  if (clean(created) !== clean(target)) {
    notify(`Couldn't make “${target}” (it would have become “${created}”), so nothing was split out.`);
    return null;
  }
  // Every file in the new folder (relative paths) apart from the Home note and
  // the bookkeeping Stashpad and the system write there by themselves.
  const filesInCreated = async (): Promise<string[]> => {
    const out: string[] = [];
    const walk = async (d: string): Promise<void> => {
      const l = await a.list(d);
      for (const p of l.files) {
        const rel = p.slice(created.length + 1);
        // Fix review of round 2: also the OKF pass's generated `index.md`
        // (written at the folder's top by itself when OKF is on) and macOS's
        // `.DS_Store` (at any depth, from opening the folder in Finder).
        if (rel === buildHomeFilename(created) || /^\.stashpad[^/]*$/.test(rel) || /^_authors\/[^/]+\.md$/.test(rel)
          || rel === "index.md" || /(^|\/)\.DS_Store$/.test(rel)) continue;
        out.push(rel);
      }
      for (const sub of l.folders) if (sub !== `${created}/.stashpad`) await walk(sub);
    };
    await walk(created);
    return out;
  };
  steps.push({
    label: "park the new folder in the trash",
    run: async () => {
      // Only an empty shell (Home + sidecars) is parked. If notes are still in
      // it — moving them back failed, or new ones were added since — leave it.
      // Round 30: never a secure folder (its notes aren't `.md` files).
      if (plugin.secureFolderOf(created)) throw new Error(`“${created}” is a secure folder now, so it was left in place`);
      // 0.648.0 (review round 2): everything on disk counts, not just plain
      // notes at its top: a password given to the new folder since and a note
      // locked with it (`.stashkey`, `.stashenc` + `.stashmeta`), notes
      // archived or deleted there since, would go to the trash whole. Only the
      // Home note and Stashpad's own bookkeeping (`.stashpad*` files, the
      // `.stashpad/` log folder) may be left. 0.648.1 (fix review R2-B): and
      // author stubs (`_authors/<name>-<id>.md`), which Stashpad writes by
      // itself the first time someone's name is stamped in a folder.
      const extra = await filesInCreated();
      if (extra.length) {
        console.warn("[Stashpad] split undo: the new folder holds files the split didn't leave there", extra);
        throw new Error(`“${created}” has ${extra.length} file${extra.length === 1 ? "" : "s"} the split didn't leave there (notes, locked notes, a password, archived or deleted notes added since), so it was left in place`);
      }
      plugin.closeStashpadTabsFor(created);
      plugin.suppressFolderDelete(created);
      plugin.knownStashpadFolders.delete(created);
      await ensureFolder(app, ".trash");
      const dest = await uniqueFilePath(app, `.trash/${baseName(created)}`);
      await a.rename(created, dest);
      plugin.invalidateStashpadFoldersMemo();
    },
  });
  // 0.648.1 (fix review R2-B): the new folder's Home note as the split left
  // it. An Undo parks the folder (Home and all) in `.trash` and brings the
  // original note back as it was, so text written into the Home since would
  // be lost from view: an edit refuses the Undo, like an edited moved note.
  const homePath = `${created}/${buildHomeFilename(created)}`;
  let homeText: string | null = null;
  const homeChanged = async (): Promise<boolean> => {
    if (homeText === null) return false;
    try { return noteEditedSince(await a.read(homePath), homeText); }
    catch { return true; }
  };
  try {
    // The note's own text becomes the new folder's Home body.
    if (noteBody) {
      const home = app.vault.getAbstractFileByPath(homePath);
      if (home instanceof TFile) {
        const { fm } = splitFrontmatter(await app.vault.read(home));
        await app.vault.modify(home, serializeNote(fm, `${noteBody}\n`));
      }
    }
    try { homeText = await a.read(homePath); } catch (e) { console.warn("[Stashpad] split: couldn't read the new Home note back", homePath, e); }
    const r = await moveSubtreeToFolder(plugin, from, noteId, created, { dissolveRoot: true, batch }, steps);
    const problems = [...r.left, ...r.plaintext];
    // 0.648.0 (fix review): counts only in the notice; names to the console.
    if (r.plaintext.length) { console.warn("[Stashpad] split: now unlocked (re-locking failed)", r.plaintext); notify(`⚠️ Split: ${r.plaintext.length} locked note${r.plaintext.length === 1 ? " is" : "s are"} now UNLOCKED in “${baseName(created)}” — re-locking failed. Lock them by hand: listed in the “Previously encrypted” view.`, { duration: 0 }); }
    plugin.invalidateStashpadFoldersMemo();
    plugin.refreshOpenViewsForFolder(from);
    // Fix review of round 2: the baseline again (and the Home note), now the
    // split is done, so its own writes after the paste aren't read as edits.
    if (r.rebaselineMove) {
      try { await r.rebaselineMove(); } catch (e) { console.warn("[Stashpad] split: couldn't re-read the moved notes for Undo", e); }
    }
    if (homeText !== null) {
      try { homeText = await a.read(homePath); } catch { /* gone: the Undo check counts it as changed */ }
    }
    // Fix review of round 2 (second): the files the split left in the new
    // folder. A file added since (a new note, a locked note, a password)
    // made the Undo's LAST step refuse to park the folder, after every
    // other step had already run: the notes were back, the folder stayed
    // with a Home repeating the note, and a note added under a moved one was
    // orphaned. Now asked before any step runs.
    let leftBySplit: Set<string> | null = null;
    // Ninth fix review of round 2: and the notes it left there, by id. A note
    // renamed since (its file name follows its first line) or locked by hand
    // (the notes a failed re-lock left unlocked: the person is told to) is
    // still one the split left, not a file added: those refused every Undo.
    const idsBySplit = new Map<string, string>();   // id -> the file it was in
    const noteIdAt = async (rel: string): Promise<string | null> => {
      try { return readId(splitFrontmatter(await a.read(`${created}/${rel}`)).fm.id) ?? null; } catch { return null; }
    };
    try {
      leftBySplit = new Set(await filesInCreated());
      for (const rel of leftBySplit) if (rel.endsWith(".md")) { const id = await noteIdAt(rel); if (id) idsBySplit.set(String(id), rel); }
    } catch (e) { console.warn("[Stashpad] split: couldn't list the new folder for Undo", e); }
    const leftoversStill = async (): Promise<number> => {
      if (!r.leftoverRoots.size) return 0;
      const found = new Set<string>();
      try {
        for (const rel of await filesInCreated()) {
          if (rel.endsWith(".md")) { const id = await noteIdAt(rel); if (id && r.leftoverRoots.has(String(id))) found.add(String(id)); }
          else if (rel.endsWith(".stashenc")) { const meta = await readLockedMeta(app, `${created}/${rel}`); if (meta?.rootId && r.leftoverRoots.has(String(meta.rootId))) found.add(String(meta.rootId)); }
        }
      } catch { return -1; }
      return found.size;
    };
    // Confirming review of round 2: -1 = couldn't check now, -2 = couldn't
    // list it when the split ended (for good: nothing to compare with). The
    // Undo refuses then: the last step lists it again and would stop after
    // every other step had run.
    const addedSinceSplit = async (): Promise<number> => {
      if (!leftBySplit) return -2;
      try {
        let n = 0;
        const now = await filesInCreated();
        const nowSet = new Set(now);
        // Eleventh fix review: only once the note's own file is gone (a
        // renamed note, or one locked by hand), and only one file per id: a
        // sync conflict copy or a duplicate carrying the same id is added.
        const used = new Set<string>();
        const ownGone = (id: string): boolean => { const was = idsBySplit.get(id); return !!was && !nowSet.has(was); };
        for (const rel of now) {
          if (leftBySplit.has(rel)) continue;
          if (rel.endsWith(".md")) {
            const id = await noteIdAt(rel);
            if (id && ownGone(String(id)) && !used.has(`md:${id}`)) { used.add(`md:${id}`); continue; }
          } else if (/\.(stashenc|stashmeta)$/.test(rel)) {
            const meta = await readLockedMeta(app, `${created}/${rel.replace(/\.stashmeta$/, ".stashenc")}`);
            const k = `${rel.endsWith(".stashmeta") ? "meta" : "enc"}:${meta?.rootId}`;
            if (meta?.rootId && ownGone(String(meta.rootId)) && !used.has(k)) { used.add(k); continue; }
          }
          n++;
        }
        return n;
      } catch { return -1; }
    };
    let undone = false;
    // Fix review of round 2: one run at a time (toast Undo + Mod+Z).
    let undoing = false;
    return {
      folder: created, noteCount: r.noteCount, problems,
      undo: async (): Promise<OperationUndoResult> => {
        if (undoing) { notify("The Undo of that split is already running."); return "busy"; }
        undoing = true;
        try {
        if (undone) { notify("That split was already undone."); return; }
        // 0.637.0 (Convert to secure folder, blind review round 30): the new
        // folder was made a secure folder since: its notes are encrypted ones
        // the steps below can't see (it would be parked in the trash whole,
        // and plain copies written back). Nothing to undo then.
        // Eleventh fix review: these are refusals (the list kept them as undone).
        if (plugin.secureFolderOf(created)) { const refused = `Nothing to undo: “${baseName(created)}” is a secure folder now.`; notify(refused); return { refused }; }
        // Round 35: or the folder it was split out of is (its notes would go back unencrypted).
        if (plugin.secureFolderOf(from)) { const refused = `Nothing to undo: “${baseName(from)}” is a secure folder now.`; notify(refused); return { refused }; }
        // Review round 2: notes edited since would be replaced by their
        // pre-split copies: refused, nothing changes.
        // Fix review R2-B: and the new folder's Home note.
        const exists = await a.exists(created);
        // Eleventh fix review: and the note it split out back at its path since.
        let taken = 0;
        if (exists) for (const c of r.takenChecks) if (await c()) taken++;
        const changed = exists
          ? (r.changedSinceMove ? await r.changedSinceMove() : 0) + (await homeChanged() ? 1 : 0) + taken
          : 0;
        // Fix review of round 2: and the locked notes it moved (one unlocked
        // in the new folder since can't go back: the Undo stopped half-way).
        let lockedChanged = 0;
        if (exists) for (const c of r.relockChecks) if (await c()) lockedChanged++;
        if (changed || lockedChanged) { const refused = undoRefusedWords("split", changed, lockedChanged); notify(refused); return { refused }; }
        // Fix review of round 2 (second): files added to the new folder since
        // (its last step would refuse to park it, after the rest had run).
        const added = exists ? await addedSinceSplit() : 0;
        const leftovers = exists && added === 0 ? await leftoversStill() : 0;
        if (added === -2) { const refused = `Can't undo this split: “${baseName(created)}” couldn't be read when the split finished, so what was added since can't be told apart. Move its notes back by hand.`; notify(refused); return { refused }; }
        if (added === -1 || leftovers === -1) { const refused = `Nothing was undone: “${baseName(created)}” couldn't be read to check what's in it now. Try again in a moment.`; notify(refused); return { refused }; }
        if (added) { const refused = `Nothing was undone: “${baseName(created)}” has ${added === 1 ? "a file" : `${added} files`} the split didn't leave there (a note, a locked note or a password added since). Move ${added === 1 ? "it" : "them"} out of that folder, then Undo again.`;
          notify(refused); return { refused }; }
        // Twelfth fix review of round 2: notes the split couldn't lock again
        // (left unlocked in the new folder) can't go to the trash with it:
        // the last step refused after the rest had run, blaming files "added
        // since". Asked first, in their own words.
        if (leftovers) { const refused = `Nothing was undone: “${baseName(created)}” still holds ${leftovers === 1 ? "a note" : `${leftovers} notes`} the split couldn't lock again. Move ${leftovers === 1 ? "it" : "them"} out of that folder (or lock ${leftovers === 1 ? "it" : "them"} elsewhere), then Undo again.`;
          notify(refused); return { refused }; }
        if (!exists) { const refused = `Nothing to undo: “${baseName(created)}” was moved or deleted since.`; notify(refused); return { refused }; }
        undone = true;
        const { failed } = await runUndoSteps(steps);
        plugin.invalidateStashpadFoldersMemo();
        plugin.refreshOpenViewsForFolder(from);
        notify(failed.length ? `Undid the split, but some steps failed (${failed.join(", ")}) — see the console.` : `Undid the split: the notes are back in “${baseName(from)}”.`);
        } finally { undoing = false; }
      },
    };
  } catch (e) {
    console.error("[Stashpad] split out failed — rolling back", e);
    const { failed } = await runUndoSteps(steps);
    plugin.refreshOpenViewsForFolder(from);
    notify(`Couldn't split it out: ${(e as Error).message}. ${failed.length ? `Rolling back also hit problems (${failed.join(", ")}).` : "Nothing was changed."}`, { duration: 0 });
    return null;
  }
}

/** Entry point from the note menus / command: name prompt → split → setup
 *  modal (unless turned off) → notification with Undo / Open. */
export async function runSplitOutFlow(plugin: StashpadPlugin, fromRaw: string, noteId: StashpadId): Promise<void> {
  const app = plugin.app;
  const from = clean(fromRaw);
  const nodes = await readFolderSubtreeNodes(app, from);
  const file = await fileToSplitOut(plugin, from, noteId, nodes);
  if (!file || await plugin.stopForSubfolders(from, [noteId], "split")) return;
  const body = splitFrontmatter(await app.vault.read(file)).body;
  const title = folderNameFromTitle(body);
  const ids = subtreeIds(nodes, noteId);
  const children = nodes.filter((n) => String(n.parent) === String(noteId)).length;
  let locked = 0;
  for (const b of app.vault.getFiles().filter((f) => f.parent?.path === from && f.extension === "stashenc")) {
    const meta = await readLockedMeta(app, b.path);
    if (meta?.parentId && ids.has(String(meta.parentId))) locked++;
  }
  new SplitOutModal(app, from, title, { children, locked }, (name) => void (async () => {
    const parent = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
    const target = parent ? `${parent}/${name}` : name;
    const res = await splitNoteOut(plugin, from, noteId, target);
    if (!res) return;
    if (res.problems.length) console.warn("[Stashpad] split out: what stayed behind", res.problems);
    const undoButton = plugin.pushUndoWithButton(from, { label: `Split “${name}” out`, undo: undoListEntry(res.undo) });
    plugin.notifications.show({
      message: `Split **${name}** out into its own folder — ${res.noteCount} note${res.noteCount === 1 ? "" : "s"} moved.`
        // 0.648.0 (fix review): counts only; the list goes to the console.
        + (res.problems.length ? ` ${res.problems.length} stayed behind (listed in the developer console).` : ""),
      kind: res.problems.length ? "warning" : "success", category: "move", folder: from, duration: 0,
      open: { folder: res.folder, button: "Open" },
      actions: [{ label: "Undo", onClick: undoButton }],
    });
    await plugin.activateViewForFolder(res.folder);
    if (plugin.settings.folderSetupOnCreate !== false) {
      openFolderSetup(plugin, res.folder, { mode: "new", intro: `Split out from “${baseName(from)}”.` });
    }
  })()).open();
}

/** Eleventh fix review of round 2: something at the path of a note an
 *  operation removed, different from the copy its Undo writes back there
 *  (the note came back since, edited: sync from an offline device, or
 *  restored from the trash by hand). */
function takenSince(app: App, snap: Array<{ path: string; binary: boolean; text?: string }>): () => Promise<boolean> {
  return async () => {
    for (const s of snap) {
      const f = app.vault.getAbstractFileByPath(s.path);
      if (!f) continue;
      if (!(f instanceof TFile) || s.binary) return true;
      try { if ((await app.vault.read(f)) !== s.text) return true; } catch { return true; }
    }
    return false;
  };
}
