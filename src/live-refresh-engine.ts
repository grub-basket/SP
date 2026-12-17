// Copied verbatim from Shared Drive Refresh (src/engine.ts).
// Keep the two copies in sync: fix a bug in one, fix it in both.

/**
 * Shared Drive Refresh: the check engine.
 *
 * Obsidian learns about changed files from the operating system's file
 * watcher. On a network drive (a Windows mapped drive in particular) that
 * watcher often misses changes made from other computers, so a coworker's new,
 * edited or deleted note stays invisible until Obsidian restarts.
 *
 * This engine lists folders on disk, compares them with what Obsidian already
 * knows, and asks Obsidian to re-read only the paths that differ. Obsidian then
 * updates its own index, so every view (the file list, search, Bases, other
 * plugins) catches up by itself.
 *
 * It never writes, moves or deletes anything on disk. Its only action is
 * asking Obsidian to look at a path again.
 *
 * Safety rules, because a network share can drop out at any moment:
 * - Nothing is done unless the vault's top folder can be listed, both before
 *   the check and again right before anything is re-read.
 * - A folder whose listing fails is left exactly as Obsidian has it.
 * - Many failures in a row stop the check: the share is probably down.
 * - A path is dropped from Obsidian only after two listings, at least
 *   `confirmRemovalMs` apart, both show it gone. Obsidian checks the disk once
 *   more itself before dropping anything.
 *
 * This file has no Obsidian imports, so it can be unit-tested and copied into
 * other plugins (Stashpad carries a copy). Keep copies in sync.
 */

/** One entry of a folder listing. */
export interface DirEntry {
  /** The name exactly as the disk spells it. */
  name: string;
  /** "other": links, devices and the like; left as Obsidian has them. */
  kind: "file" | "folder" | "other";
}

export interface DiskStat {
  /** Modified time in ms, rounded the way Obsidian rounds it. */
  mtime: number;
  size: number;
}

/** Reading the disk. Paths are real paths relative to the vault root ("" = root). */
export interface DiskIo {
  /** Lists one folder. Must throw on any error: an empty result means the folder is empty. */
  list(realFolder: string): Promise<DirEntry[]>;
  /**
   * A folder's own modified time (ms). It changes when something inside is
   * added, deleted or renamed (not when a file's text changes), so an
   * unchanged time lets a check skip listing the folder. Optional; throws on error.
   */
  folderMtime?(realFolder: string): Promise<number | null>;
  /**
   * Whether a file or folder is there, asked directly rather than through a
   * listing. A second, separate look before anything is dropped. Optional;
   * throws on error.
   */
  exists?(realPath: string): Promise<boolean>;
  /** null only when the file no longer exists (or is no longer a file). Throws on any other error. */
  stat(realPath: string): Promise<DiskStat | null>;
}

/** What Obsidian holds for a vault path. */
export type Known =
  | { kind: "file"; mtime: number; size: number }
  | { kind: "folder" }
  | null;

/** Obsidian's side. Paths are vault paths ("" = the vault root). */
export interface VaultSide {
  known(path: string): Known;
  /** The vault paths Obsidian lists directly inside a folder it knows. */
  childrenOf(folder: string): string[];
  /** The real path on disk for a vault path Obsidian knows. */
  realPathOf(path: string): string;
  /**
   * Ask Obsidian to re-read one path. It adds, updates or drops the path from
   * its index, whichever the disk shows. `realPath` is how the disk spells it.
   */
  reread(path: string, realPath: string): Promise<void>;
}

/** A folder to check. */
export interface WorkItem {
  /** Vault path ("" = vault root). */
  folder: string;
  /** Real path on disk, relative to the vault root. */
  real: string;
  /** Also check every subfolder below it. */
  deep: boolean;
}

/** What one plugin keeps between checks. */
export class EngineState {
  /** Paths a listing showed missing, with when that was first seen. */
  readonly missingSince = new Map<string, number>();
  /** Failed attempts to add a path that is on disk. */
  readonly addAttempts = new Map<string, number>();
  /** Paths Obsidian won't add however often it's asked (a name it can't use, say), with when that was given up. Asked once more at each full listing: a busy share is over by then. */
  readonly unresolvable = new Map<string, number>();
  /**
   * Each folder's own modified time when it was last listed and fully dealt
   * with, and when that was. `settled`: listed twice with this same time,
   * far enough apart that the second listing can't have been out of date.
   */
  readonly listedMtime = new Map<string, { mtime: number; at: number; settled: boolean }>();

  clear(): void {
    this.missingSince.clear();
    this.addAttempts.clear();
    this.unresolvable.clear();
    this.listedMtime.clear();
  }
}

export interface CheckOptions {
  /** True for paths to leave alone (the user's skip list, excluded files). Hidden paths are always left alone. */
  skip?(path: string): boolean;
  /** True when edits to this file should be checked (one stat per file). */
  checkEdits(path: string): boolean;
  /** Most folders looked at in this check; the rest come back in `remaining`. */
  folderBudget: number;
  /** Most files statted in this check. */
  statBudget: number;
  /** Folders listed at the same time. */
  folderConcurrency?: number;
  /** Files statted at the same time. */
  statConcurrency?: number;
  /** Folder listings that may fail in a row before the check stops. */
  maxFailuresInRow?: number;
  /** A missing path is dropped once two listings this far apart both show it gone. */
  confirmRemovalMs?: number;
  /** An unchanged folder is still listed in full once this long has passed since its last listing. */
  relistAfterMs?: number;
  now?(): number;
  /** Checked between steps: unloading, or the user turned checking off. */
  shouldStop?(): boolean;
}

export interface CheckResult {
  /** The vault's top folder couldn't be listed: nothing was done. */
  unreachable: boolean;
  /** Stopped after too many failed listings in a row: nothing was re-read. */
  aborted: boolean;
  foldersListed: number;
  /** Folders whose own modified time showed nothing added, deleted or renamed, so they weren't listed. */
  foldersUnchanged: number;
  filesChecked: number;
  added: number;
  changed: number;
  removed: number;
  /** Folders not reached (budget, stop or abort). Pass them to the next check to continue. */
  remaining: WorkItem[];
  /** Folders whose listing failed; their contents were left as they were. */
  failed: string[];
  /** True when the stat budget left some files unchecked. */
  capped: boolean;
  /** Folders where something was added, changed or removed. */
  activeFolders: Set<string>;
  /** Folders holding paths that wait for a second look before they're dropped. */
  pendingRemovalFolders: Set<string>;
}

const DEFAULT_CONFIRM_MS = 5000;
/** Every folder is listed in full at least this often, whatever its modified time says. */
const DEFAULT_RELIST_MS = 10 * 60 * 1000;
/** Windows keeps network folder details for about 10 s; a changed folder is listed again after this. */
const SETTLE_MS = 30 * 1000;

function errorCode(err: unknown): unknown {
  return (err as { code?: unknown } | null)?.code;
}
/** At most this many items missing from one folder are dropped without a second look. */
const MAX_QUICK_REMOVALS = 5;
/** A first sighting of a missing path older than this no longer counts. */
const FORGET_MISSING_MS = 6 * 3600 * 1000;
/** Tries to add a path before it counts as one Obsidian won't take. */
const MAX_ADD_ATTEMPTS = 3;

/** Paths Obsidian keeps out of the vault: anything with a part starting with a dot. */
export function isHiddenPath(path: string): boolean {
  return path !== "" && path.split("/").some((part) => part.startsWith("."));
}

export function parentOf(path: string): string {
  const i = path.lastIndexOf("/");
  return i === -1 ? "" : path.slice(0, i);
}

export function joinPath(folder: string, name: string): string {
  return folder === "" ? name : `${folder}/${name}`;
}

/** How Obsidian spells a name from disk in vault paths. */
export function vaultName(raw: string): string {
  return raw.replace(/\u00A0|\u202F/g, " ").normalize("NFC");
}

function depth(path: string): number {
  return path === "" ? 0 : path.split("/").length;
}

function emptyResult(): CheckResult {
  return {
    unreachable: false,
    aborted: false,
    foldersListed: 0,
    foldersUnchanged: 0,
    filesChecked: 0,
    added: 0,
    changed: 0,
    removed: 0,
    remaining: [],
    failed: [],
    capped: false,
    activeFolders: new Set(),
    pendingRemovalFolders: new Set(),
  };
}

/** One check: list the given folders, then ask Obsidian to re-read whatever differs. */
export async function runCheck(
  io: DiskIo,
  vault: VaultSide,
  state: EngineState,
  items: WorkItem[],
  opts: CheckOptions
): Promise<CheckResult> {
  const result = emptyResult();
  const now = opts.now ?? Date.now;
  const stopped = (): boolean => opts.shouldStop?.() === true;
  const leaveAlone = (path: string): boolean => isHiddenPath(path) || (opts.skip?.(path) ?? false);
  // Node does at most four file operations at a time for the whole app. Staying
  // under that leaves room for Obsidian's own reads while a check runs.
  const folderConcurrency = Math.max(1, opts.folderConcurrency ?? 3);
  const statConcurrency = Math.max(1, opts.statConcurrency ?? 3);
  const maxFailuresInRow = Math.max(1, opts.maxFailuresInRow ?? 8);
  const confirmMs = opts.confirmRemovalMs ?? DEFAULT_CONFIRM_MS;

  // A disconnected share looks like every folder emptied. Do nothing unless
  // the vault's top folder can be listed.
  let rootListing: DirEntry[] | null;
  try {
    rootListing = await io.list("");
  } catch {
    result.unreachable = true;
    result.remaining = items.slice();
    return result;
  }

  const queue: WorkItem[] = [];
  const queued = new Map<string, boolean>(); // folder → deep
  const enqueue = (item: WorkItem): void => {
    const had = queued.get(item.folder);
    if (had === true || (had === false && !item.deep)) return;
    queued.set(item.folder, item.deep);
    queue.push(item);
  };
  for (const item of items) enqueue(item);

  const toAdd = new Map<string, string>(); // vault path → real path
  const toStat: { path: string; real: string; mtime: number; size: number }[] = [];
  /** Edited files, with the disk stat that showed the edit. */
  const toChange = new Map<string, { real: string; mtime: number; size: number }>();
  /**
   * quick: proven by a listing that lost only a few items; dropped without waiting.
   * caseTwin: the listing has the same name in a different case.
   */
  const missing = new Map<string, { real: string; quick: boolean; caseTwin?: boolean }>();
  let failuresInRow = 0;
  const checkStart = now();
  const relistMs = opts.relistAfterMs ?? DEFAULT_RELIST_MS;
  /** Folder times seen just before each listing; kept once everything found there is dealt with. */
  const listedTimes = new Map<string, number>();
  /** Folders with something left to settle; they must be listed again next time. */
  const unsettled = new Set<string>();
  const keepFolderTimes = (): void => {
    for (const [folder, mtime] of listedTimes) {
      if (unsettled.has(folder)) {
        state.listedMtime.delete(folder); // list it again next time
        continue;
      }
      const prev = state.listedMtime.get(folder);
      const settled = prev !== undefined && prev.mtime === mtime && (prev.settled || checkStart - prev.at >= SETTLE_MS);
      state.listedMtime.set(folder, { mtime, at: checkStart, settled });
    }
    for (const [folder, v] of state.listedMtime) if (checkStart - v.at >= relistMs) state.listedMtime.delete(folder);
  };

  const visit = async (item: WorkItem): Promise<void> => {
    const { folder, real, deep } = item;
    if (folder !== "" && leaveAlone(folder)) return;
    const known = vault.known(folder);
    // Only folders Obsidian lists. A new folder is added by its parent's
    // listing, and adding it brings in everything inside.
    if (!known || known.kind !== "folder") return;

    // Borrowed from Auto Refresh Explorer: a folder's own modified time
    // changes whenever something in it is added, deleted or renamed. While it
    // hasn't moved since the last full listing, Obsidian's list of the folder
    // is still right, so edits are checked from that list instead. The root is
    // always listed (that listing doubles as the reachability check).
    let folderTime: number | null = null;
    if (folder !== "" && io.folderMtime) {
      try {
        folderTime = await io.folderMtime(real);
      } catch {
        folderTime = null; // the listing below will tell whether the share is there
      }
      const last = state.listedMtime.get(folder);
      const sameTime = folderTime !== null && last !== undefined && last.mtime === folderTime;
      // Windows keeps a network folder's listing for a few seconds, so the
      // first listing after a change can be out of date. A changed folder is
      // listed once more after SETTLE_MS before its time is trusted.
      const settling = sameTime && !last!.settled && checkStart - last!.at >= SETTLE_MS;
      if (sameTime && !settling && checkStart - last!.at < relistMs) {
        result.foldersUnchanged++;
        failuresInRow = 0;
        for (const child of vault.childrenOf(folder)) {
          state.missingSince.delete(child); // nothing was removed from here
          if (leaveAlone(child)) continue;
          const had = vault.known(child);
          if (had?.kind === "folder") {
            if (deep) enqueue({ folder: child, real: vault.realPathOf(child), deep: true });
          } else if (had?.kind === "file" && opts.checkEdits(child)) {
            toStat.push({ path: child, real: vault.realPathOf(child), mtime: had.mtime, size: had.size });
          }
        }
        return;
      }
    }

    let entries: DirEntry[];
    try {
      if (folder === "" && rootListing) {
        entries = rootListing;
        rootListing = null; // used once; a second visit lists afresh
      } else {
        entries = await io.list(real);
      }
    } catch (err) {
      const code = errorCode(err);
      if (code === "ENOENT" || code === "ENOTDIR") {
        // Moved or deleted since its parent was listed: not a failure. Have
        // the parent looked at again soon, which drops it from Obsidian.
        result.pendingRemovalFolders.add(parentOf(folder));
        return;
      }
      result.failed.push(folder);
      // A folder this user may not open (common on a company share) is a
      // fact about the folder, not a sign the share is down.
      if (code === "EACCES" || code === "EPERM") return;
      if (++failuresInRow >= maxFailuresInRow) {
        // Many failures in a row. Stop only if the share itself is gone;
        // otherwise these are just folders that can't be read, and stopping
        // would hit the same ones again next time, forever.
        failuresInRow = 0;
        try {
          await io.list("");
        } catch {
          result.aborted = true;
        }
      }
      return;
    }
    failuresInRow = 0;
    result.foldersListed++;
    if (folderTime !== null) listedTimes.set(folder, folderTime);

    const present = new Set<string>();
    for (const entry of entries) {
      const path = joinPath(folder, vaultName(entry.name));
      const realPath = joinPath(real, entry.name);
      present.add(path);
      state.missingSince.delete(path);
      if (leaveAlone(path)) continue;
      const had = vault.known(path);
      // Links and other special entries (a DFS link or a cloud placeholder on
      // Windows) are taken as whatever Obsidian made of them. A new one goes
      // to Obsidian, which has its own guard against link loops.
      const kind = entry.kind === "other" ? had?.kind : entry.kind;
      if (kind === "folder" && had?.kind === "folder") {
        if (deep) enqueue({ folder: path, real: realPath, deep: true });
      } else if (kind === "file" && had?.kind === "file") {
        if (opts.checkEdits(path)) toStat.push({ path, real: realPath, mtime: had.mtime, size: had.size });
      } else if (checkStart - (state.unresolvable.get(path) ?? -Infinity) >= relistMs) {
        toAdd.set(path, realPath); // new, or a file that became a folder (or the reverse)
      }
    }
    // Gone from the disk: a later file of that name starts over.
    for (const path of [...state.unresolvable.keys(), ...state.addAttempts.keys()]) {
      if (parentOf(path) !== folder || present.has(path)) continue;
      state.unresolvable.delete(path);
      state.addAttempts.delete(path);
    }
    const children = vault.childrenOf(folder);
    const gone = children.filter((child) => !present.has(child) && !leaveAlone(child));
    // A few missing items is an ordinary delete or rename: act now, so a
    // renamed note never shows under both names. Many at once looks more like
    // a share hiccup, so those wait for a second listing.
    const ordinary = gone.length <= MAX_QUICK_REMOVALS && gone.length <= Math.max(1, children.length / 4);
    // A name that only changed case (Report.md → report.md) still "exists"
    // under the old spelling on Windows; noted so the removal isn't blocked.
    const lowerPresent = new Set([...present].map((p) => p.toLowerCase()));
    for (const child of gone) {
      missing.set(child, { real: vault.realPathOf(child), quick: ordinary, caseTwin: lowerPresent.has(child.toLowerCase()) });
    }
  };

  let taken = 0;
  while (queue.length && !result.aborted && !stopped()) {
    const n = Math.min(folderConcurrency, opts.folderBudget - taken, queue.length);
    if (n <= 0) break;
    const batch = queue.splice(0, n);
    taken += n;
    await Promise.all(batch.map(visit));
  }

  if (result.aborted || stopped()) {
    // Nothing was re-read, so next time this part starts over.
    result.remaining = items.slice();
    return result;
  }
  result.remaining = queue.splice(0);

  // Edits: one stat per known file the listings showed.
  if (toStat.length > opts.statBudget) {
    result.capped = true;
    // A different sample each time, so no note is always the one left out.
    for (let i = toStat.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [toStat[i], toStat[j]] = [toStat[j], toStat[i]];
    }
  }
  const stats = toStat.slice(0, Math.max(0, opts.statBudget));
  for (let i = 0; i < stats.length && !stopped(); i += statConcurrency) {
    await Promise.all(
      stats.slice(i, i + statConcurrency).map(async (f) => {
        let st: DiskStat | null;
        try {
          st = await io.stat(f.real);
        } catch {
          return; // can't tell: leave it as it is
        }
        result.filesChecked++;
        // Listed a moment ago, gone now: wait for the next listing to agree.
        if (!st) missing.set(f.path, { real: f.real, quick: false });
        else if (st.mtime !== f.mtime || st.size !== f.size) toChange.set(f.path, { real: f.real, mtime: st.mtime, size: st.size });
      })
    );
  }
  if (stopped()) {
    result.remaining = items.slice();
    return result;
  }

  // Anything else is dropped only on a second sighting at least confirmMs after the first.
  const t = now();
  const removals: [string, string, boolean][] = [];
  for (const [path, { real, quick, caseTwin }] of missing) {
    const first = state.missingSince.get(path);
    if (quick) {
      removals.push([path, real, caseTwin === true]);
    } else if (first === undefined) {
      state.missingSince.set(path, t);
      result.pendingRemovalFolders.add(parentOf(path));
      unsettled.add(parentOf(path));
    } else if (t - first >= confirmMs) {
      removals.push([path, real, caseTwin === true]);
    } else {
      result.pendingRemovalFolders.add(parentOf(path));
      unsettled.add(parentOf(path));
    }
  }
  for (const [path, first] of state.missingSince) {
    if (t - first > FORGET_MISSING_MS) state.missingSince.delete(path);
  }

  if (!removals.length && !toAdd.size && !toChange.size) {
    keepFolderTimes();
    return result;
  }

  // The share may have dropped while this check ran. Look once more.
  try {
    await io.list("");
  } catch {
    result.unreachable = true;
    result.remaining = items.slice();
    result.pendingRemovalFolders.clear();
    return result;
  }

  // Removals first, so a renamed note or folder never shows under both names.
  for (const [path, real, caseTwin] of removals) {
    if (stopped()) break;
    // Our own direct look first. On Windows, Obsidian's check before it drops
    // something reads the folder listing again, which could repeat a listing
    // that was wrong. A name that only changed case still answers to the old
    // spelling there, so that one is left to Obsidian.
    if (!caseTwin && io.exists) {
      let there: boolean;
      try {
        there = await io.exists(real);
      } catch {
        unsettled.add(parentOf(path));
        continue;
      }
      if (there) {
        state.missingSince.delete(path);
        unsettled.add(parentOf(path)); // the listing missed it; list again
        continue;
      }
    }
    try {
      await vault.reread(path, real);
    } catch {
      unsettled.add(parentOf(path));
      continue;
    }
    state.missingSince.delete(path);
    if (!vault.known(path)) {
      result.removed++;
      result.activeFolders.add(parentOf(path));
    } else {
      unsettled.add(parentOf(path)); // still on disk: that listing missed it, so list again
    }
  }

  // Parents before children, so a new folder exists before anything in it.
  const adds = [...toAdd].sort((a, b) => depth(a[0]) - depth(b[0]));
  for (const [path, real] of adds) {
    if (stopped()) break;
    const parent = parentOf(path);
    if (vault.known(parent)?.kind !== "folder") continue; // a new parent brought it in already
    const before = vault.known(path);
    try {
      await vault.reread(path, real);
    } catch {
      /* counted as a failed attempt below */
    }
    const after = vault.known(path);
    if (after && after.kind !== before?.kind) {
      result.added++;
      result.activeFolders.add(parent);
      state.addAttempts.delete(path);
      state.unresolvable.delete(path);
    } else if (!after) {
      unsettled.add(parent); // try again from a fresh listing
      const tries = (state.addAttempts.get(path) ?? 0) + 1;
      state.addAttempts.set(path, tries);
      if (tries >= MAX_ADD_ATTEMPTS) state.unresolvable.set(path, checkStart);
    }
  }

  for (const [path, { real, mtime, size }] of toChange) {
    if (stopped()) break;
    const before = vault.known(path);
    // Obsidian may already have this version: an edit saved here between the
    // folder's listing and the stat. Re-reading it then changes nothing and
    // would only tell other plugins it came from another computer.
    if (before?.kind === "file" && before.mtime === mtime && before.size === size) continue;
    try {
      await vault.reread(path, real);
    } catch {
      continue; // one unreadable file shouldn't stop the rest
    }
    const after = vault.known(path);
    // Counted only when Obsidian actually took in something new.
    if (
      before?.kind === "file" &&
      (after?.kind !== "file" || after.mtime !== before.mtime || after.size !== before.size)
    ) {
      result.changed++;
      result.activeFolders.add(parentOf(path));
    }
  }
  // Stopped part-way: some of what the listings found wasn't dealt with, so list them again.
  if (!stopped()) keepFolderTimes();
  return result;
}
