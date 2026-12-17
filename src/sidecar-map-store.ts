import type { App } from "obsidian";
import { inSecureFolder } from "./secure-write-guard";

type Adapter = App["vault"]["adapter"];
/** What a store did to one parent's entry since its last write: from the entry
 *  on disk (undefined = none) to the new one. Kept as a step rather than a
 *  value, so "take this child out" still works on an order another tab saved
 *  meanwhile. */
type Change<V> = (onDisk: V | undefined) => V | undefined;

/** One write at a time per sidecar file, across every store on the vault: each
 *  Stashpad tab has its own store, and the write reads the file first. */
const QUEUES = new WeakMap<Adapter, Map<string, Promise<void>>>();
function inTurn(adapter: Adapter, path: string, fn: () => Promise<void>): Promise<void> {
  let m = QUEUES.get(adapter);
  if (!m) { m = new Map(); QUEUES.set(adapter, m); }
  const queue = m;
  const run = (queue.get(path) ?? Promise.resolve()).then(fn);
  const tail = run.catch(() => undefined);
  queue.set(path, tail);
  void tail.then(() => { if (queue.get(path) === tail) queue.delete(path); });
  return run;
}

/** The part of a store another one talks to (onOtherSave). */
interface Listener {
  otherSaved(fileName: string, folder: string, saved: Record<string, unknown>): void;
  loadedMap(fileName: string, folder: string): Record<string, unknown> | null;
}
const LISTENING = new WeakMap<Adapter, Set<Listener>>();

/** 0.663.0: a `{ parentId: value }` map kept in one hidden JSON file per
 *  Stashpad folder, shared by OrderStore and SortStore (they were two copies of
 *  this). The rules, each one a past bug:
 *
 *  - The disk is the base of every write; only what this store changed since
 *    its last write goes on top (0.653.1). Another tab or device may have saved
 *    other parents since this store loaded.
 *  - Two tabs' writes take turns (inTurn), reading included.
 *  - A file that can't be READ (a share that dropped out) is left alone and the
 *    changes wait for a later write. One that reads but isn't a map (half
 *    synced, cut short) is replaced by what this store has loaded (0.663.4),
 *    else by what another tab has (0.674.2), unless there is nothing to write
 *    (0.211.8). Reading one doesn't count as loading it.
 *  - A change made while load() runs goes on top of what it loads.
 *  - Nothing is written into a folder that's gone (0.541.1) or secure (0.620.1). */
export abstract class SidecarMapStore<V> implements Listener {
  private cache = new Map<string, Record<string, V>>();
  private changes = new Map<string, Map<string, Change<V>>>();
  /** Folders whose cache started from the file (not just from a change made
   *  before load()). */
  private loaded = new Set<string>();
  private loading = new Map<string, Promise<void>>();
  private timers = new Map<string, number>();
  private retries = new Map<string, number>();
  private heard: ((folder: string) => void) | null = null;

  private static readonly SAVE_MS = 150;
  private static readonly RETRY_MS = 3000;
  private static readonly MAX_RETRIES = 5;

  /** `label` is for log lines only. */
  constructor(protected app: App, private fileName: string, private label: string) {}

  /** One entry as read from the file, or undefined to skip it. */
  protected abstract parse(v: unknown): V | undefined;
  /** Whether an entry is worth a line in the file (the default isn't). */
  protected abstract isSaved(v: V): boolean;

  private get adapter(): Adapter { return this.app.vault.adapter; }

  /** The file's map; {} when there is none or it isn't one. Throws when a file
   *  that's there can't be read. `broken`: it's there but isn't a map. */
  private async readFile(folder: string): Promise<{ map: Record<string, V>; there: boolean; broken: boolean }> {
    const path = `${folder}/${this.fileName}`;
    if (!(await this.adapter.exists(path))) return { map: {}, there: false, broken: false };
    const text = await this.adapter.read(path);
    const map: Record<string, V> = {};
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { parsed = null; }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { map, there: true, broken: true };
    for (const [k, raw] of Object.entries(parsed)) {
      const v = this.parse(raw);
      if (v !== undefined) map[k] = v;
    }
    return { map, there: true, broken: false };
  }

  private withChanges(folder: string, map: Record<string, V>): Record<string, V> {
    const out = { ...map };
    for (const [k, change] of this.changes.get(folder) ?? []) {
      const v = change(out[k]);
      if (v === undefined) delete out[k]; else out[k] = v;
    }
    return out;
  }

  /** Change one parent's entry, here now and on disk with the next write (call
   *  save() after). */
  protected change(folder: string, parentId: string, step: Change<V>): void {
    const map = { ...(this.cache.get(folder) ?? {}) };
    const v = step(map[parentId]);
    if (v === undefined) delete map[parentId]; else map[parentId] = v;
    this.cache.set(folder, map);
    let of = this.changes.get(folder);
    if (!of) { of = new Map(); this.changes.set(folder, of); }
    const before = of.get(parentId);
    of.set(parentId, before ? (d) => step(before(d)) : step);
  }
  /** The same for a whole new value, whatever was there. */
  protected replace(folder: string, parentId: string, v: V | undefined): void {
    this.change(folder, parentId, () => v);
    this.changes.get(folder)?.set(parentId, () => v);   // what came before it no longer matters
  }
  protected entry(folder: string, parentId: string): V | undefined { return this.cache.get(folder)?.[parentId]; }
  protected entries(folder: string): [string, V][] { return Object.entries(this.cache.get(folder) ?? {}); }

  /** The folder's map, read once. Never throws. */
  async load(folder: string): Promise<Record<string, V>> {
    if (!this.loaded.has(folder)) {
      let run = this.loading.get(folder);
      if (!run) {
        run = this.readIn(folder);
        this.loading.set(folder, run);
        const mine = run;
        void mine.then(() => { if (this.loading.get(folder) === mine) this.loading.delete(folder); });
      }
      await run;
    }
    return this.cache.get(folder) ?? {};
  }
  private async readIn(folder: string): Promise<void> {
    try {
      const { map, broken } = await this.readFile(folder);
      // Renamed or dropped meanwhile, or a write has read the file already.
      if (!this.loading.has(folder) || this.loaded.has(folder)) return;
      const theirs = broken ? this.fromOtherTab(folder) : null;
      this.cache.set(folder, this.withChanges(folder, theirs ?? map));
      if (!broken || theirs) this.loaded.add(folder);
    } catch (e) { console.warn(`Stashpad: ${this.label} load failed`, e); }   // the next load asks again
  }

  /** What another open tab has loaded for this folder, for a broken file. */
  private fromOtherTab(folder: string): Record<string, V> | null {
    for (const other of LISTENING.get(this.adapter) ?? []) {
      const m = other !== this ? other.loadedMap(this.fileName, folder) : null;
      if (m) return m as Record<string, V>;
    }
    return null;
  }
  loadedMap(fileName: string, folder: string): Record<string, unknown> | null {
    return fileName === this.fileName && this.loaded.has(folder) ? { ...this.cache.get(folder) } : null;
  }

  /** Write soon. A short wait collapses bursts (a held-down reorder key, quick
   *  drags) into one round trip, which matters on a network drive. */
  async save(folder: string): Promise<void> {
    // 0.620.1: a secure folder's order lives in its sealed note headers.
    if (!inSecureFolder(folder)) this.writeIn(folder, SidecarMapStore.SAVE_MS);
  }

  private writeIn(folder: string, ms: number): void {
    const t = this.timers.get(folder);
    if (t != null) window.clearTimeout(t);
    this.timers.set(folder, window.setTimeout(() => {
      this.timers.delete(folder);
      void this.write(folder);
    }, ms));
  }

  /** Write what's pending NOW (a view closing during the wait). */
  async flush(folder: string): Promise<void> {
    const t = this.timers.get(folder);
    if (t != null) { window.clearTimeout(t); this.timers.delete(folder); }
    await this.write(folder);
  }

  private write(folder: string): Promise<void> {
    if (inSecureFolder(folder) || !this.changes.get(folder)?.size) return Promise.resolve();
    return inTurn(this.adapter, `${folder}/${this.fileName}`, () => this.doWrite(folder));
  }

  private async doWrite(folder: string): Promise<void> {
    const path = `${folder}/${this.fileName}`;
    let file: { map: Record<string, V>; there: boolean; broken: boolean };
    try {
      file = await this.readFile(folder);
      if (!file.there) {
        // 0.541.1: adapter.write would recreate a deleted or renamed folder.
        if (!(await this.adapter.exists(folder))) { this.tryLater(folder); return; }
        // Obsidian's `exists` also says no when the look itself failed; writing
        // then would drop every other parent's entry. The listing settles it.
        if ((await this.adapter.list(folder)).files.includes(path)) { this.tryLater(folder); return; }
      }
    } catch (e) {
      console.warn(`Stashpad: ${this.label} couldn't be read before saving; left as it is for now`, e);
      this.tryLater(folder);
      return;
    }
    // No await from here to the write: a change made while the file was read is
    // in `changes` already, and a later one starts a new set.
    const mine = this.changes.get(folder);
    if (!mine?.size) return;                             // written, or the folder was renamed, meanwhile
    const map: Record<string, V> = {};
    // The cache has the changes in it already.
    const now = file.broken && this.loaded.has(folder) ? this.cache.get(folder) ?? {} : this.withChanges(folder, (file.broken ? this.fromOtherTab(folder) : null) ?? file.map);
    for (const [k, v] of Object.entries(now)) if (this.isSaved(v)) map[k] = v;
    this.changes.delete(folder);
    this.cache.set(folder, map);
    this.loaded.add(folder);
    try {
      if (Object.keys(map).length) await this.adapter.write(path, JSON.stringify(map, null, 2));
      else if (file.broken) console.warn(`Stashpad: ${this.label} file unreadable; keeping it rather than deleting`, path);
      else if (file.there) { try { await this.adapter.remove(path); } catch { /* gone already */ } }
      this.retries.delete(folder);
    } catch (e) {
      console.warn(`Stashpad: ${this.label} save failed`, e);
      // Not on disk: under whatever changed since, for the next write.
      const since = this.changes.get(folder) ?? new Map<string, Change<V>>();
      for (const [k, step] of mine) { const after = since.get(k); since.set(k, after ? (d) => after(step(d)) : step); }
      this.changes.set(folder, since);
      this.tryLater(folder);
      return;
    }
    for (const other of LISTENING.get(this.adapter) ?? []) if (other !== this) other.otherSaved(this.fileName, folder, map);
  }

  /** The changes wait in `changes`; a few more tries, then the next save. */
  private tryLater(folder: string): void {
    const n = this.retries.get(folder) ?? 0;
    if (n >= SidecarMapStore.MAX_RETRIES) { this.retries.delete(folder); return; }
    this.retries.set(folder, n + 1);
    if (!this.timers.has(folder)) this.writeIn(folder, SidecarMapStore.RETRY_MS);
  }

  /** 0.663.0: call `fn` when another tab saved something different for a folder
   *  this store has loaded; by then it's in here too. Returns the way to stop. */
  onOtherSave(fn: (folder: string) => void): () => void {
    const set = LISTENING.get(this.adapter) ?? new Set<Listener>();
    LISTENING.set(this.adapter, set);
    this.heard = fn;
    set.add(this);
    return () => { this.heard = null; set.delete(this); };
  }
  otherSaved(fileName: string, folder: string, saved: Record<string, unknown>): void {
    // Not loaded but kept: what it read was broken (0.674.2), or it is loading.
    if (fileName !== this.fileName || !(this.loaded.has(folder) || this.cache.has(folder))) return;
    const before = JSON.stringify(this.cache.get(folder) ?? {});
    const now = this.withChanges(folder, saved as Record<string, V>);
    this.cache.set(folder, now);
    this.loaded.add(folder);
    if (JSON.stringify(now) !== before) this.heard?.(folder);
  }

  /** 0.211.6 (L8): the FOLDER was renamed: what's kept under its path moves
   *  along, and a pending write goes to the new place (it used to recreate the
   *  old folder). */
  handleFolderRename(oldFolder: string, newFolder: string): void {
    const from = oldFolder.replace(/\/+$/, "");
    const to = newFolder.replace(/\/+$/, "");
    if (from === to) return;
    const t = this.timers.get(from);
    if (t != null) { window.clearTimeout(t); this.timers.delete(from); }
    this.loading.delete(from);
    this.retries.delete(from);
    if (!this.cache.has(from)) return;
    this.cache.set(to, this.cache.get(from) ?? {});
    this.cache.delete(from);
    this.loaded.delete(to);
    if (this.loaded.delete(from)) this.loaded.add(to);
    const pending = this.changes.get(from);
    this.changes.delete(from);
    this.changes.delete(to);
    if (pending?.size) { this.changes.set(to, pending); this.writeIn(to, SidecarMapStore.SAVE_MS); }
  }

  /** Drop what's kept for a folder (the next load reads the file). */
  invalidate(folder: string): void {
    this.cache.delete(folder); this.changes.delete(folder); this.loaded.delete(folder); this.loading.delete(folder);
  }
}
