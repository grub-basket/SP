// Copied from Shared Drive Refresh (src/obsidian-io.ts); only the engine import differs.
// Keep the two copies in sync.

import { App, FileSystemAdapter, Platform, TFile, TFolder } from "obsidian";

/** The parts of Node's directory entry used here (no Node import needed). */
interface Dirent {
  name: string;
  isDirectory(): boolean;
  isFile(): boolean;
}
import type { DirEntry, DiskIo, Known, VaultSide } from "./live-refresh-engine";

/**
 * The parts of Obsidian's desktop file adapter this plugin uses that aren't in
 * its public typings. Each is checked before use.
 */
interface AdapterInternals {
  fsPromises?: {
    readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>;
    stat(path: string): Promise<{ isFile(): boolean; isDirectory(): boolean; mtimeMs: number; size: number }>;
    readFile(path: string, encoding: "utf8"): Promise<string>;
  };
  /** Re-reads one vault path, queued behind the adapter's own writes and renames. */
  update?(path: string): Promise<void>;
  /** The real path Obsidian uses on disk for a vault path. */
  getRealPath?(path: string): string;
  /** Re-reads a path given its real spelling on disk; must run inside `queue`. */
  reconcileFile?(realPath: string, path: string, immediate?: boolean): Promise<void>;
  /** What `update` runs inside the queue: re-read one vault path. */
  reconcileInternalFile?(path: string): Promise<void>;
  queue?<T>(fn: () => Promise<T>): Promise<T>;
  /** Node's path module, which the adapter keeps (so this file needs no Node import). */
  path?: { join(...parts: string[]): string };
}

/**
 * A network share that stops answering can leave a file call hanging for a
 * minute or more. Past this, the call counts as failed so the check can finish
 * and say the drive is unreachable. (The call itself can't be cancelled.)
 */
const DISK_TIMEOUT_MS = 15000;

/** Fired on app.workspace with the vault path after each re-read (see reread below). */
export const REREAD_EVENT = "shared-drive-refresh:reread";

function timed<T>(work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(Object.assign(new Error("The drive didn't answer in time"), { code: "ETIMEDOUT" }));
    }, DISK_TIMEOUT_MS);
    work.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function sameKnown(a: Known, b: Known): boolean {
  if (a === null || b === null) return a === b;
  if (a.kind === "file" && b.kind === "file") return a.mtime === b.mtime && a.size === b.size;
  return a.kind === b.kind;
}

function isGone(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export interface ObsidianSides {
  io: DiskIo;
  vault: VaultSide;
}

/** Disk and vault access for the engine; null where this can't work (mobile, unusual adapters). */
export function obsidianSides(app: App): ObsidianSides | null {
  const adapter = app.vault.adapter;
  if (!Platform.isDesktopApp || !(adapter instanceof FileSystemAdapter)) return null;
  const internals = adapter as unknown as AdapterInternals;
  const fsp = internals.fsPromises;
  if (!fsp || typeof fsp.readdir !== "function" || typeof internals.update !== "function") return null;
  const update = internals.update.bind(adapter);
  const base = adapter.getBasePath();
  const pathModule = internals.path;
  // Node accepts "/" on Windows too, so the fallback is safe there.
  const join =
    pathModule && typeof pathModule.join === "function"
      ? (a: string, b: string) => pathModule.join(a, b)
      : (a: string, b: string) => `${a.replace(/[\\/]+$/, "")}/${b}`;
  const full = (real: string): string => (real === "" ? base : join(base, real));

  const io: DiskIo = {
    async list(real: string): Promise<DirEntry[]> {
      // File types come with the listing (no stat per entry), which matters on a big share.
      const entries = await timed(fsp.readdir(full(real), { withFileTypes: true }));
      return entries.map((d) => ({
        name: d.name,
        kind: d.isDirectory() ? "folder" : d.isFile() ? "file" : "other",
      }));
    },
    async stat(real: string) {
      try {
        const st = await timed(fsp.stat(full(real)));
        return st.isFile() ? { mtime: Math.round(st.mtimeMs), size: st.size } : null;
      } catch (err) {
        if (isGone(err)) return null;
        throw err;
      }
    },
    async exists(real: string): Promise<boolean> {
      try {
        await timed(fsp.stat(full(real)));
        return true;
      } catch (err) {
        if (isGone(err)) return false;
        throw err;
      }
    },
    async folderMtime(real: string): Promise<number | null> {
      try {
        const st = await timed(fsp.stat(full(real)));
        return st.isDirectory() ? Math.round(st.mtimeMs) : null;
      } catch (err) {
        if (isGone(err)) return null;
        throw err;
      }
    },
  };

  const lookup = (path: string) => (path === "" ? app.vault.getRoot() : app.vault.getAbstractFileByPath(path));
  const known = (path: string): Known => {
    const f = lookup(path);
    if (f instanceof TFile) return { kind: "file", mtime: f.stat.mtime, size: f.stat.size };
    if (f instanceof TFolder) return { kind: "folder" };
    return null;
  };

  const vault: VaultSide = {
    known,
    childrenOf(folder: string): string[] {
      const f = lookup(folder);
      return f instanceof TFolder ? f.children.map((c) => c.path) : [];
    },
    realPathOf(path: string): string {
      return typeof internals.getRealPath === "function" ? internals.getRealPath.call(adapter, path) : path;
    },
    async reread(path: string, real: string): Promise<void> {
      // What Obsidian had is read INSIDE the adapter's queue, in the same step
      // as the re-read: a save made here queues its own update ahead of us, so
      // by then it's counted as what Obsidian had, never as a change from
      // elsewhere. (Read outside the queue, a local save landing in between
      // would look like an arrival.)
      let before: Known = null;
      let changed = false;
      /** A changed note's text as it arrived, read in the same step (see below). */
      let text: string | undefined;
      const queue = typeof internals.queue === "function" ? internals.queue.bind(adapter) : null;
      const reconcileFile = typeof internals.reconcileFile === "function" ? internals.reconcileFile.bind(adapter) : null;
      const reconcileInternal =
        typeof internals.reconcileInternalFile === "function" ? internals.reconcileInternalFile.bind(adapter) : null;
      // After the re-read, still inside the step: did it change anything, and
      // if a note changed, its text straight from disk (not Obsidian's cache,
      // which a local save queued behind us can leave holding older text).
      const afterReread = async (): Promise<void> => {
        const after = known(path);
        changed = !sameKnown(before, after);
        if (changed && after?.kind === "file" && path.toLowerCase().endsWith(".md")) {
          const onDisk = typeof internals.getRealPath === "function" ? internals.getRealPath.call(adapter, path) : real;
          text = await timed(fsp.readFile(full(onDisk), "utf8")).catch(() => undefined);
        }
      };
      if (queue && reconcileFile && real !== path && !known(path)) {
        // A new name spelled differently on disk (a Mac writing decomposed
        // accents to the share, say): Obsidian has to be given the disk's spelling.
        await queue(async () => {
          before = known(path);
          await reconcileFile(real, path, true);
          await afterReread();
        });
      } else if (queue && reconcileInternal) {
        await queue(async () => {
          before = known(path);
          await reconcileInternal(path);
          await afterReread();
        });
      } else {
        before = known(path);
        await update(path);
        await afterReread();
      }
      // Tell other plugins this path changed on another computer, with the
      // note's text when it's a note. Stashpad uses it to never take a
      // teammate's edit for its own user's (it would stamp their name on it).
      // Only when the re-read actually changed what Obsidian had: if it already
      // had this version, the edit was made here, and calling it "from
      // elsewhere" would stop Stashpad stamping it.
      // Keep the event name in sync with Stashpad's src/arrived-elsewhere.ts.
      if (changed) app.workspace.trigger(REREAD_EVENT, path, text);
    },
  };
  return { io, vault };
}
