import type { Plugin } from "obsidian";
import { notify } from "./notify";
import {  } from "obsidian";
import {
  CONFIG_FILES, CONFIG_KEYS, CONFIG_POINTER_KEY, CONFIG_SUBFOLDERS,
  CONFIG_SENTINEL, CONFIG_SENTINEL_BODY, CONFIG_BACKUP_FILE,
} from "./config-layout";

import { LIST_KEYS, mergeSetting, SEEN_KEY, SettingsSync, type SyncHost } from "./settings-sync";

/** 0.189.0 — persistence layer for plugin settings, split across several files.
 *
 *  Everything used to live in one `data.json`: 94 keys, ~15 KB, rewritten in full by
 *  all 85 `saveSettings()` call sites. Ticking a task rewrote your hotkeys, and one
 *  stale write from a synced device could clobber every domain at once.
 *
 *  This store keeps the IN-MEMORY settings object exactly as it was — callers still
 *  read `plugin.settings.x` and call `saveSettings()` — and changes only where each
 *  key lands on disk:
 *
 *    data.json      everything that must sync across devices (core prefs, hotkeys,
 *                   folder-panel pins, encryption state). Obsidian-native, written
 *                   via saveData, and still guarded by COLLISION_PROTECTED_KEYS.
 *    history.json   per-device reminder/draft churn. Device-local by design.
 *
 *  Two properties matter:
 *    1. A save only rewrites files whose contents ACTUALLY changed (the churn win) —
 *       so ticking a task no longer rewrites your hotkeys, and a reminder firing no
 *       longer rewrites your whole settings blob.
 *    2. Each file is guarded independently against a concurrent writer (a second
 *       Obsidian window on the same vault): before writing we re-read the file, and
 *       for any key WE didn't change but disk did, we adopt disk's value instead of
 *       clobbering it — the same rule as COLLISION_PROTECTED_KEYS, per file. */

/** Keys moved OUT of data.json. Anything not listed here stays in data.json.
 *
 *  SCOPE IS DELIBERATELY NARROW: Obsidian Sync only syncs `<pluginDir>/data.json`
 *  (learned the hard way in 0.113.0 — a relocated copy meant keybindings and pinned
 *  folders stopped propagating between devices). So anything that must sync —
 *  hotkeys, folder-panel pins, encryption prefs, core toggles — STAYS in data.json.
 *  Only per-device, machine-written churn moves out; that state is arguably wrong to
 *  sync anyway (one device's "already notified you about this reminder" shouldn't
 *  silence another's). */
export const SPLIT_FILES: Record<string, readonly string[]> = {
  "history.json": ["notifiedDueKeys", "persistReminderLog", "lastSubmitted", "drafts", "focusTimer", "focusOrder"],
};

/** Flat list of every key that no longer belongs in data.json. */
export const MOVED_KEYS: readonly string[] = Object.values(SPLIT_FILES).flat();

/** Filename of the one-time pre-split backup. Never overwritten once created. */
export const BACKUP_FILE = "data.json.pre-split.bak";

type Bag = Record<string, unknown>;

/** 0.653.54: what reading one of our files found. "Absent", "damaged" and
 *  "can't be read right now" used to look the same (null), so a file that
 *  failed to read once was treated as empty and written over. */
export type FileRead =
  | { state: "ok"; bag: Bag; raw: string }
  | { state: "absent" }
  | { state: "damaged"; raw: string }
  | { state: "unreadable" };

/** The config folder and mirrors a data.json names. */
export function pointerOf(core: Bag): { folder: string | null; mirrors: string[] } {
  const v = core[CONFIG_POINTER_KEY];
  const folder = typeof v === "string" && v.trim() ? v.trim() : null;
  const m = core["configMirrors"];
  return { folder, mirrors: folder && Array.isArray(m) ? (m as unknown[]).filter((x): x is string => typeof x === "string" && !!x && x !== folder) : [] };
}

/** `found`: nothing was done, because the folder already holds settings that
 *  differ from this device's. `unread`: these files can't be read here. */
export interface ConfigFolderResult { ok: boolean; error?: string; oldFolder?: string; found?: boolean; unread?: string[] }
const NOT_LOADED: ConfigFolderResult = { ok: false, error: "your settings file couldn't be read when Stashpad started. Fix that and restart Obsidian first" };

const isBag = (v: unknown): v is Bag => !!v && typeof v === "object" && !Array.isArray(v);
const parseBag = (raw: string): Bag | null => {
  try { const p: unknown = JSON.parse(raw); return isBag(p) ? p : null; } catch { return null; }
};

/** 0.653.54: `theirs` is the first sight of a file we hadn't been able to read,
 *  `ours` what we showed meanwhile, `base` what we started from. The file wins;
 *  entries the person added meanwhile are kept beside it. */
export function keepAdditions(theirs: unknown, ours: unknown, base: unknown): unknown {
  if (isBag(theirs) && isBag(ours)) {
    const was = isBag(base) ? base : {};
    const out: Bag = { ...theirs };
    for (const [k, v] of Object.entries(ours)) {
      if (!Object.prototype.hasOwnProperty.call(out, k) && JSON.stringify(v) !== JSON.stringify(was[k])) out[k] = v;
    }
    return out;
  }
  const idOf = (v: unknown): unknown => (isBag(v) ? v.id : undefined);
  if (Array.isArray(theirs) && Array.isArray(ours) && ours.length && ours.every((v) => idOf(v) !== undefined)) {
    const was = new Set((Array.isArray(base) ? base as unknown[] : []).map((v) => JSON.stringify(v)));
    const have = new Set((theirs as unknown[]).map(idOf));
    return [...(theirs as unknown[]), ...(ours as unknown[]).filter((v) => !have.has(idOf(v)) && !was.has(JSON.stringify(v)))];
  }
  return theirs;
}

/** Reported back to the caller so it can notify / refresh UI for adopted domains. */
export interface AdoptionReport {
  /** file → keys whose on-disk value we adopted instead of overwriting. */
  adopted: Record<string, string[]>;
  /** True when anything at all was adopted. */
  any: boolean;
  /** 0.693.1: files whose change isn't on disk: they couldn't be read or written. */
  unsaved?: string[];
}

export class SettingsStore {
  /** key → JSON of the value as we last read/wrote it. The arbiter for "did WE
   *  change this, or did disk?" — same idea as the old settingsBaseline. */
  private baseline: Record<string, string | undefined> = {};
  /** file → last known rev (monotonic, bumped on each write of that file). */
  private revs = new Map<string, number>();
  /** 0.378.0: the in-vault config folder ("" / null = off, everything classic).
   *  Set from the data.json pointer at load, or by enable/disable/relocate. */
  private configFolder: string | null = null;
  /** 0.579.5: true when the config folder is enabled but was NOT present at load
   *  (deleted, or not synced to this device yet) — its keys are showing defaults.
   *  Load-time migrations that would record "seen" state against those defaults
   *  (the ⚡-menu reconcile) skip the launch. */
  configFolderUnavailableAtLoad = false;
  /** 0.379.0: additional folders that config WRITES fan out to — redundant,
   *  synced mirrors (e.g. the previous folder kept after a relocate). Read is
   *  always from the primary `configFolder`; mirrors are write-only backups. */
  private configMirrors: string[] = [];

  /** 0.607.0: keys the store must NEVER adopt from a split file — the plugin
   *  merges them itself (folder icons, entry by entry; see folder-icon-merge.ts).
   *  A wholesale adoption there would put the other device's stale copy in
   *  memory, and could not be told apart from a local edit made meanwhile.
   *  Loading still reads them normally. */
  private selfMerged = new Set<string>();
  setSelfMergedKeys(keys: readonly string[]): void { this.selfMerged = new Set(keys); }

  /** 0.607.0: make the next saveSplit write the file holding `keys`, even though
   *  our values equal what we last wrote: the file on disk has fallen behind them
   *  (e.g. an older build rewrote it and dropped a key it doesn't know). */
  forgetBaseline(keys: readonly string[]): void {
    for (const k of keys) delete this.baseline[k];
  }

  /** 0.653.56: which saves each file has in it, and our lists merged into one
   *  that lacks ours. data.json and the config files; history.json is this
   *  device's own. */
  private sync: SettingsSync;
  constructor(private plugin: Plugin, host?: SyncHost) {
    let kept: unknown = null;
    this.sync = new SettingsSync(host ?? { device: () => "here", load: () => kept, save: (v) => { kept = v; } });
  }
  /** file → its text when last settled: the same text has nothing new. */
  private settledRaw = new Map<string, string>();
  /** A file just read → what to take from it. */
  private take(file: string, bag: Bag, raw: string): Bag {
    if (file in SPLIT_FILES) return bag;
    if (this.settledRaw.get(file) === raw && !this.sync.isBehind(file)) { const out = { ...bag }; delete out[SEEN_KEY]; return out; }
    this.settledRaw.set(file, raw);
    return this.sync.settle(file, bag, file === "data.json");
  }
  /** data.json lacks lists of ours: write it with the next save. */
  coreBehind(): boolean { return this.sync.isBehind("data.json"); }
  /** Any file does. */
  anyBehind(): boolean { return this.sync.anyBehind(); }
  /** A folder became secure: keep no copy of what other devices had about it. */
  dropOthersLists(): void { this.sync.dropOthers(); }
  /** Mark settings about to be put in data.json by hand (a restored backup) as
   *  chosen: they replace every device's, not merge with them. */
  markChosen(core: Bag): void { core[SEEN_KEY] = this.sync.stamp("data.json"); }

  private dir(): string {
    // manifest.dir is `.obsidian/plugins/stashpad` (or the user's configDir equivalent).
    return this.plugin.manifest.dir ?? "";
  }

  /** 0.378.0: config-folder files resolve UNDER the config folder; everything
   *  else (data.json, history.json) stays in the plugin dir. */
  private pathFor(file: string): string {
    if (this.configFolder && file in CONFIG_FILES) return `${this.configFolder}/${file}`;
    return `${this.dir()}/${file}`;
  }

  /** 0.378.0: current config-folder path (null when off) — for the settings UI. */
  getConfigFolder(): string | null { return this.configFolder; }

  /** 0.379.0: the mirror folders (redundant synced copies) — for the settings UI. */
  getConfigMirrors(): string[] { return [...this.configMirrors]; }

  /** 0.379.0: every folder config lives in right now — primary + mirrors. Used to
   *  exclude them all from note scanning / link autocomplete. */
  configPaths(): string[] {
    return [this.configFolder, ...this.configMirrors].filter((f): f is string => !!f);
  }

  /** 0.379.0: stop mirroring to `folder` (leaves the folder on disk). */
  async removeConfigMirror(folder: string, settings: Bag): Promise<ConfigFolderResult> {
    if (this.loadFailed()) return NOT_LOADED;
    try {
      this.configMirrors = this.configMirrors.filter((m) => m !== folder);
      settings["configMirrors"] = [...this.configMirrors];
      await this.writeCoreWithPointer(settings, this.configFolder ?? "");
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  }

  /** 0.379.2: start mirroring to `folder` — create + sentinel it, add it to the
   *  list, and populate it now (a full config write fans out to it). Symmetric
   *  with removeConfigMirror. Requires the config folder to be on, and the folder
   *  to be a different, valid path. 0.653.54: one that already holds other
   *  settings is refused, not written over. */
  async addConfigMirror(folder: string, settings: Bag): Promise<ConfigFolderResult> {
    if (this.loadFailed()) return NOT_LOADED;
    if (!this.configFolder) return { ok: false, error: "the config folder is off" };
    const clean = folder.trim().replace(/^\/+|\/+$/g, "");
    if (!clean) return { ok: false, error: "empty folder" };
    if (clean === this.configFolder) return { ok: false, error: "that's already the primary config folder" };
    if (this.configMirrors.includes(clean)) return { ok: true }; // already mirroring
    if (this.unseenConfig().length) return { ok: false, error: `${this.unseenConfig().join(", ")} in the config folder can't be read on this device yet` };
    try {
      const there = await this.lookIntoFolder(clean, settings);
      if (there.bad.length || there.differs) return { ok: false, error: "that folder already holds other Stashpad settings. Choose an empty folder, or delete the settings in it first" };
      await this.ensureConfigFolder(clean);
      if (!(await this.sentinelPresent(clean))) return { ok: false, error: "couldn't create the folder or its sentinel" };
      this.configMirrors = [...this.configMirrors, clean];
      settings["configMirrors"] = [...this.configMirrors];
      await this.writeAllConfigFiles(settings); // fans out to the new mirror, populating it
      await this.writeCoreWithPointer(settings, this.configFolder);
      return { ok: true };
    } catch (e) {
      this.configMirrors = this.configMirrors.filter((m) => m !== clean); // roll back
      settings["configMirrors"] = [...this.configMirrors];
      return { ok: false, error: (e as Error).message };
    }
  }

  /** 0.653.54: what a folder's config files hold already, before we write there.
   *  `differs`: some setting in them isn't what this device has. */
  async lookIntoFolder(folder: string, settings: Bag): Promise<{ bags: Record<string, Bag>; differs: boolean; bad: string[] }> {
    const bags: Record<string, Bag> = {};
    const bad: string[] = [];
    let differs = false;
    for (const [file, keys] of Object.entries(CONFIG_FILES)) {
      const r = await this.readFile(`${folder}/${file}`);
      if (r.state === "absent") continue;
      if (r.state !== "ok") { bad.push(file.split("/").pop() ?? file); continue; }
      bags[file] = r.bag;
      if (keys.some((k) => r.bag[k] !== undefined && JSON.stringify(r.bag[k]) !== JSON.stringify(settings[k]))) differs = true;
    }
    return { bags, differs, bad };
  }

  /** Names of the config files this device hasn't been able to read. */
  unseenConfig(): string[] {
    return [...this.unseen].filter((f) => f in CONFIG_FILES).map((f) => f.split("/").pop() ?? f);
  }

  /** 0.653.54: the folder setting changed OUTSIDE this device's own switches:
   *  another device turned it on, off or moved it, or a backup was restored.
   *  Only the pointer used to be taken over while this store kept its old
   *  folder, so the next save left the lists out of data.json for good.
   *  `core` is the data.json that says so. */
  followPointer(core: Bag): void {
    const { folder, mirrors } = pointerOf(core);
    this.configFolder = folder;
    this.configMirrors = mirrors;
    for (const file of Object.keys(CONFIG_FILES)) this.unseen.delete(file);
    if (!folder) this.sync.forget(Object.keys(CONFIG_FILES));
    this.settledRaw.clear();
    for (const [file, keys] of Object.entries(CONFIG_FILES)) {
      if (folder) {
        // Read from the new place like a file seen for the first time: it wins,
        // and what was changed here and not saved yet is kept beside it.
        this.unseen.add(file);
        this.revs.set(file, 0);
      } else {
        // The lists live in data.json again. One that isn't in it (an older
        // build wrote it) goes in with our next save.
        for (const k of keys) if (core[k] === undefined) delete this.baseline[k];
      }
    }
  }

  /** 0.653.54: the config folder, or a folder above it, was renamed or moved:
   *  the files went along, so only the paths change. */
  setConfigPaths(folder: string, mirrors: readonly string[]): void {
    this.configFolder = folder || null;
    this.configMirrors = mirrors.filter((m) => m !== folder);
  }

  /** 0.378.0: the split files ACTIVE right now — history.json always, plus the
   *  config-folder files when the folder is enabled. */
  private activeFiles(): [string, readonly string[]][] {
    const out: [string, readonly string[]][] = Object.entries(SPLIT_FILES);
    if (this.configFolder) out.push(...Object.entries(CONFIG_FILES));
    return out;
  }

  /** 0.378.0: every key that lives OUTSIDE data.json right now — history.json's
   *  always, plus the config keys when the folder is on. Used to build the
   *  data.json payload (moved keys are excluded from it). */
  movedKeys(): Set<string> {
    const s = new Set<string>(MOVED_KEYS);
    if (this.configFolder) for (const k of CONFIG_KEYS) s.add(k);
    return s;
  }

  /** Every file this store owns, data.json included. */
  fileNames(): string[] {
    return ["data.json", ...this.activeFiles().map(([f]) => f)];
  }

  /** Absolute-ish vault paths for all owned files — used by the external-change watcher. */
  watchPaths(): string[] {
    return this.fileNames().map((f) => this.pathFor(f));
  }

  /** 0.653.54: config files whose contents we haven't seen since the start
   *  (not synced yet, damaged, or unreadable), and history.json when it couldn't
   *  be read. Memory holds defaults for their keys, so nothing here may count as
   *  the person's edit: see baselineUnseen, takeUnseen and saveSplit. */
  private unseen = new Set<string>();

  /** Read one file, trying again when it can't be read or parsed: another
   *  program may hold it, or be halfway through writing it. */
  private async readFile(path: string, waits: readonly number[] = [0, 60, 240]): Promise<FileRead> {
    const a = this.plugin.app.vault.adapter;
    let last: FileRead = { state: "unreadable" };
    for (const ms of waits) {
      if (ms) await new Promise<void>((done) => window.setTimeout(done, ms));
      try {
        if (!(await a.exists(path))) return { state: "absent" };
        const raw = await a.read(path);
        const bag = parseBag(raw);
        if (bag) return { state: "ok", bag, raw };
        last = { state: "damaged", raw };
      } catch { last = { state: "unreadable" }; }
    }
    return last;
  }

  /** At start only: a save cut short leaves the target empty or half written and
   *  the complete text in its .tmp (see place). Use that, and finish the save. */
  private async readAtStart(path: string): Promise<FileRead> {
    const r = await this.readFile(path, [0, 60, 240, 700]);
    if (r.state === "ok" || r.state === "unreadable") return r;
    const tmp = `${path}.tmp`;
    const staged = await this.readFile(tmp, [0]);
    if (staged.state !== "ok") return r;
    if (r.state === "damaged") await this.keepDamagedCopy(path, r.raw);
    // NOT atomicWrite: that would stage again, over the only good copy.
    try { await this.place(path, tmp, staged.raw); } catch (e) { console.warn(`[Stashpad] couldn't finish the interrupted save of ${path}`, e); }
    return staged;
  }

  /** Keep a copy of a file that can't be parsed, in the plugin folder. Named by
   *  its content, so the same damaged file is only copied once. Returns the
   *  copy's name, or null (nothing in it, or it couldn't be written). */
  private async keepDamagedCopy(path: string, raw: string): Promise<string | null> {
    if (!raw.trim()) return null;
    const name = `${path.split("/").pop()}.corrupt-${SettingsStore.hash(raw)}`;
    const a = this.plugin.app.vault.adapter;
    try {
      const copy = `${this.dir()}/${name}`;
      if (!(await a.exists(copy))) await a.write(copy, raw);
      return name;
    } catch { return null; }
  }

  /** data.json as it is on disk now, before a save merges with it. Null when
   *  there is none, or it's damaged (ours replaces it; a copy is kept). Throws
   *  when it can't be read: saving then could wipe what another device wrote. */
  async readCoreForSave(): Promise<Bag | null> {
    const path = this.pathFor("data.json");
    const r = await this.readFile(path);
    if (r.state === "ok") return this.take("data.json", r.bag, r.raw);
    if (r.state === "unreadable") throw new Error("Stashpad couldn't read its settings file, so it didn't save over it.");
    if (r.state === "damaged") await this.keepDamagedCopy(path, r.raw);
    return null;
  }

  private async readSplit(file: string): Promise<Bag | null> {
    const r = await this.readFile(this.pathFor(file));
    return r.state === "ok" ? r.bag : null;
  }

  /** Call once the settings are complete after loadAll: for the files we
   *  haven't seen, what memory holds now is the starting point, not an edit. */
  baselineUnseen(settings: Bag): void {
    for (const [file, keys] of this.activeFiles()) if (this.unseen.has(file)) this.snapshotKeys(settings, keys);
  }

  /** First sight of a file that was in `unseen`: take it, keeping what the
   *  person added here meanwhile (those keys stay dirty). Returns the keys that
   *  changed in memory. */
  private takeUnseen(file: string, keys: readonly string[], disk: Bag, settings: Bag): string[] {
    const adopted: string[] = [];
    for (const k of keys) {
      if (this.selfMerged.has(k) || disk[k] === undefined) continue;
      const ours = JSON.stringify(settings[k]);
      const was = this.baseline[k];
      const next = ours === was ? disk[k] : keepAdditions(disk[k], settings[k], was === undefined ? undefined : JSON.parse(was));
      this.baseline[k] = JSON.stringify(disk[k]);
      if (JSON.stringify(next) === ours) continue;
      settings[k] = next;
      adopted.push(k);
    }
    this.unseen.delete(file);
    return adopted;
  }

  /** 0.607.0: read the split file that holds `key` right now (null when the key
   *  lives in data.json, or the file is absent/unreadable). Read-only. Lets the
   *  folder-icon merge compare against the other device's copy BEFORE a save
   *  writes over it — saveSplit only adopts keys we didn't change. */
  async readSplitOwning(key: string): Promise<Bag | null> {
    for (const [file, keys] of this.activeFiles()) {
      if (keys.includes(key)) return this.readSplit(file);
    }
    return null;
  }

  private async writeSplit(file: string, payload: Bag, rev: number): Promise<void> {
    const seen = file in SPLIT_FILES ? null : this.sync.stamp(file);
    const body = JSON.stringify({ ...payload, rev, ...(seen ? { [SEEN_KEY]: seen } : {}) }, null, 2);
    await this.atomicWrite(this.pathFor(file), body);
    if (seen) { this.sync.saved(file, seen, JSON.parse(body) as Bag); this.settledRaw.delete(file); }
    // 0.379.0: fan a config-file write out to every mirror folder (best-effort —
    // a mirror failing must never fail the primary write). A mirror without its
    // sentinel is skipped, same guard as the primary.
    if (this.configFolder && file in CONFIG_FILES && this.configMirrors.length) {
      for (const mirror of this.configMirrors) {
        if (!mirror || mirror === this.configFolder) continue;
        try {
          if (await this.sentinelPresent(mirror)) await this.atomicWrite(`${mirror}/${file}`, body);
        } catch { /* mirror is a redundant backup — ignore its failures */ }
      }
    }
  }

  /** 0.349.0: stage into a temp file, verify the bytes landed, then put them in
   *  place. 0.653.54: Obsidian refuses to rename over an existing file, so in
   *  practice every save but the first writes straight over the target, and being
   *  killed there leaves it empty. What makes that safe is the temp file: it
   *  holds the complete text until the target has been read back intact, and
   *  loading finishes such a save from it (readAtStart). */
  private async atomicWrite(path: string, body: string): Promise<void> {
    const a = this.plugin.app.vault.adapter;
    const tmp = `${path}.tmp`;
    // Stage + verify before touching the live file.
    await a.write(tmp, body);
    if ((await a.read(tmp)) !== body) {
      try { if (await a.exists(tmp)) await a.remove(tmp); } catch { /* best-effort */ }
      throw new Error(`Couldn't stage ${path} (verify failed).`);
    }
    await this.place(path, tmp, body);
  }

  /** Put the staged `body` at `path`. The temp file goes only once the target
   *  reads back intact: until then it may be the only complete copy. */
  private async place(path: string, tmp: string, body: string): Promise<void> {
    const a = this.plugin.app.vault.adapter;
    try { await a.rename(tmp, path); }
    catch { try { await a.write(path, body); } catch { /* verified below */ } }
    let landed = false;
    try { landed = (await a.read(path)) === body; } catch { /* not landed */ }
    if (!landed) throw new Error(`Couldn't write ${path} intact.`);
    try { if (await a.exists(tmp)) await a.remove(tmp); } catch { /* best-effort */ }
  }

  /** 0.685.1 (L249): `composerDrafts` as data.json may hold them (protected
   *  folders' encrypted). */
  sealDrafts: ((drafts: unknown) => Promise<unknown>) | null = null;

  /** 0.349.0: atomically write the data.json-owned core (replaces the plugin's
   *  non-atomic saveData for the settings blob). */
  async saveCore(core: Bag): Promise<void> {
    if (this.sealDrafts) core = { ...core, composerDrafts: await this.sealDrafts(core.composerDrafts) }; // 0.685.1: here, so no writer of data.json can skip it
    const seen = this.sync.stamp("data.json");
    const body = JSON.stringify({ ...core, [SEEN_KEY]: seen });
    // 0.600.2: remembered BEFORE the write. The vault modify event for this very
    // write fires while atomicWrite is still running, so the sync watcher used to
    // compare the new file against the PREVIOUS text, call our own write
    // "foreign", and adopt its values over anything changed in memory since this
    // save began. In a burst of saves that silently reverted the newest change
    // (seen live: an encrypted folder's "encrypt again" reminder vanished right
    // after a move). The last few texts are kept because saves queue back to back.
    this.ownCoreTexts.push(body);
    if (this.ownCoreTexts.length > 8) this.ownCoreTexts.shift();
    await this.atomicWrite(this.pathFor("data.json"), body);
    this.lastCoreText = body;
    // 0.600.3: re-baseline from exactly what was WRITTEN. The caller used to do
    // it afterwards from the LIVE settings object, which by then could hold a
    // change made while this write was in flight; that change was then counted
    // as saved (coreDirty false, so the next save skipped the file), and the
    // save after it saw the older file as "another device changed it" and put
    // the old value back. Seen live: an encrypted folder's reminder vanished.
    try {
      const written = JSON.parse(body) as Bag;
      this.markCoreSaved(written);
      this.sync.saved("data.json", seen, written);
      this.settledRaw.delete("data.json"); // an older file landing again is to be merged again
    } catch { /* body is our own JSON */ }
  }

  /** 0.586.0: the exact data.json text we last wrote, so the sync watcher can
   *  skip its full pass when the "change" is just our own write landing (it
   *  fires after every save, typing included). */
  private lastCoreText: string | null = null;
  /** 0.600.2: the texts of our most recent writes, including one still in flight. */
  private ownCoreTexts: string[] = [];

  /** 0.586.0: data.json as it is on disk now, or null when it is ours (one of the
   *  texts we just wrote or are writing) or unreadable. */
  async readCoreIfForeign(): Promise<Bag | null> {
    let raw: string;
    try { raw = await this.plugin.app.vault.adapter.read(this.pathFor("data.json")); } catch { return null; }
    if (raw === this.lastCoreText || this.ownCoreTexts.includes(raw)) return null;
    const bag = parseBag(raw);
    return bag && !this.corruptDataJson ? this.take("data.json", bag, raw) : bag;
  }

  /** djb2 hash of a string → short hex, for naming a corrupt backup by CONTENT so an
   *  unchanged corrupt file is never backed up twice (was: `Date.now()` every load). */
  private static hash(s: string): string {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
    return (h >>> 0).toString(16);
  }

  private static pick(src: Bag, keys: readonly string[]): Bag {
    const out: Bag = {};
    for (const k of keys) if (src[k] !== undefined) out[k] = src[k];
    return out;
  }

  private snapshotKeys(src: Bag, keys: readonly string[]): void {
    for (const k of keys) this.baseline[k] = JSON.stringify(src[k]);
  }

  /** Read every file and merge into ONE object with the historic settings shape.
   *  Split files win over data.json (data.json's copies are stale leftovers from
   *  before migration); a missing split file falls back to data.json's copy, so a
   *  deleted/unreadable file never reads as "user cleared these settings".
   *
   *  Returns whatever `loadData()` returns (Obsidian types it loosely) so callers
   *  keep indexing it dynamically for legacy-key migrations — deriving the type from
   *  Plugin["loadData"] avoids writing an explicit `any`, which the community-plugin
   *  review rejects — as it does any lint-suppression directive for it. */
  /** 0.209.5: set when data.json existed but could not be parsed. The plugin must
   *  NOT save while this is true — a save would write defaults over a file the user
   *  can still recover by hand. Read via `loadFailed()`. */
  private corruptDataJson = false;
  loadFailed(): boolean { return this.corruptDataJson; }
  /** 0.653.59: this session began without our settings (no file, or it was empty
   *  or damaged), so "no config folder" in memory isn't anybody's choice. */
  startedWithout = false;

  async loadAll(): ReturnType<Plugin["loadData"]> {
    // 0.209.5 DATA LOSS FIX: distinguish "absent" from "unparseable".
    //
    // This used to be `(await loadData()) ?? {}`. Obsidian's loadData() returns null
    // for BOTH cases, so a truncated data.json (crash or sync mid-write — the writes
    // here are not atomic) silently became `{}`, spread over DEFAULT_SETTINGS, and
    // was baselined as empty. Every key then read dirty and the next save wrote
    // defaults OVER the still-recoverable file: hotkeys, templates, colour aliases,
    // folder pins, and settings.encryption (the key-derivation identity) all gone,
    // with the evidence destroyed. Every OTHER store in this file already guards
    // exactly this (see readSplit: "NEVER to empty"); data.json, the most valuable
    // file, was the only one that did not.
    //
    // So: read it ourselves first. If it parses, or is genuinely absent, carry on as
    // before. If it is present but corrupt, preserve a copy, refuse to save for the
    // rest of the session, and tell the user rather than quietly resetting them.
    // 0.653.54: an interrupted save is finished from its .tmp first (readAtStart),
    // and "can't be read right now" is no longer taken for "no settings".
    const core = await this.readAtStart(this.pathFor("data.json"));
    if (core.state === "unreadable") {
      this.corruptDataJson = true;
      notify(
        "Stashpad: your settings file (data.json) couldn't be read just now; another program may be using it.\n"
        + "Settings are showing defaults, and Stashpad won't save any settings this session, so the file stays as it is. "
        + "Restart Obsidian to try again.",
        0,
      );
    } else if (core.state === "damaged" && core.raw.trim() === "") {
      // 0.349.0: EMPTY, and no temp file either: nothing to recover, so start from
      // defaults and let the next save fill it. 0.653.54: say so.
      try { await this.plugin.app.vault.adapter.remove(this.pathFor("data.json")); } catch { /* harmless if it lingers */ }
      notify(
        "Stashpad: your settings file (data.json) was empty. Stashpad put back what this device remembers; some settings may be back to defaults.\n"
        + "You can bring back an earlier copy with the command “Restore settings from a backup”.",
        0,
      );
    } else if (core.state === "damaged") {
      this.corruptDataJson = true;
      const copy = await this.keepDamagedCopy(this.pathFor("data.json"), core.raw);
      notify(
        "Stashpad: your settings file (data.json) is damaged and could not be read.\n"
        + (copy ? `A copy was saved as ${copy}.\n` : "")
        + "Settings are showing defaults for now and Stashpad will NOT save over the "
        + "damaged file this session, so it stays recoverable. Restart after restoring "
        + "a backup, or reconfigure and restart to start saving again.",
        0,
      );
    }
    // 0.653.56: another device's copy may have replaced ours while we were closed.
    const emptied = core.state === "damaged" && !core.raw.trim();
    if (core.state === "absent") this.sync.forget(["data.json"]);
    const base: Bag = core.state === "ok" ? this.take("data.json", core.bag, core.raw) : emptied ? this.sync.settle("data.json", {}, true) : {};
    this.startedWithout = !Object.keys(base).length;
    const merged: Bag = { ...base };

    // 0.378.0: resolve the config-folder pointer BEFORE reading split files, so
    // activeFiles() includes the config files. Trust the pointer only if the
    // folder + sentinel are present (on a device where the folder hasn't synced
    // yet, read what's there and let the values fill in as it arrives — never
    // auto-revert, which would fight the sync).
    const pointer = pointerOf(base);
    this.configFolder = pointer.folder;
    this.configMirrors = pointer.mirrors;
    this.configFolderUnavailableAtLoad = false;
    if (this.configFolder && !(await this.sentinelPresent(this.configFolder))) {
      this.configFolderUnavailableAtLoad = true;
      // The folder is enabled but not present (deleted, or not synced to this
      // device yet). Reads fall back to defaults and — because the sentinel
      // guard skips writes to a missing folder — edits to these settings won't
      // persist until it returns. Tell the user rather than let that be silent;
      // no data is lost (the config files, once they arrive, are untouched).
      notify(
        `Stashpad: the config folder "${this.configFolder}" isn't available yet.\n`
        + "Snippets, saved views, menus, templates and per-folder appearance are "
        + "showing defaults, and changes to them won't be saved until the folder "
        + "syncs to this device.",
        0,
      );
    }

    if (!this.configFolder) this.sync.forget(Object.keys(CONFIG_FILES));
    this.unseen.clear();
    const bad: string[] = [];
    for (const [file, keys] of this.activeFiles()) {
      const r = await this.readAtStart(this.pathFor(file));
      this.revs.set(file, r.state === "ok" && typeof r.bag.rev === "number" ? r.bag.rev : 0);
      if (r.state === "ok") {
        const bag = this.take(file, r.bag, r.raw);
        for (const k of keys) if (bag[k] !== undefined) merged[k] = bag[k];
        continue;
      }
      // 0.653.54: nothing seen of this file yet. A config file that's merely
      // late, or damaged, must not be answered with defaults.
      const isConfig = file in CONFIG_FILES;
      if (isConfig || r.state === "unreadable") this.unseen.add(file);
      const copy = r.state === "damaged" ? await this.keepDamagedCopy(this.pathFor(file), r.raw) : null;
      if (isConfig && r.state !== "absent") {
        bad.push(`${file.split("/").pop()} ${r.state === "damaged" ? "is damaged" : "couldn't be read"}${copy ? ` (a copy was saved as ${copy} in the plugin's folder)` : ""}`);
      }
    }
    if (bad.length) {
      notify(
        `Stashpad: in the config folder "${this.configFolder}", ${bad.join("; ")}.\n`
        + "Those settings are showing defaults, and Stashpad won't write over the file while it's like that. "
        + "Repair it or let it sync again and Stashpad picks it up. To start over with defaults, delete the file.",
        0,
      );
    }
    // The menus are showing defaults: the same launch-time skips apply as when
    // the whole folder is missing.
    if (this.unseen.has("menus/menus.json")) this.configFolderUnavailableAtLoad = true;

    // One-time migration: data.json still carrying HISTORY-split keys means this
    // is a pre-split install (or a partial migration that was interrupted).
    const leftovers = MOVED_KEYS.filter((k) => base[k] !== undefined);
    if (leftovers.length) await this.migrate(base, merged);
    // 0.378.0: an interrupted config migration can leave config keys in BOTH
    // data.json and the config files. The config-file copy already won the merge
    // above; finish the strip so data.json shrinks as intended.
    if (this.configFolder && CONFIG_KEYS.some((k) => base[k] !== undefined)) {
      await this.stripConfigKeysFromDataJson(base);
    }

    this.snapshotKeys(merged, Object.keys(merged));
    this.revs.set("data.json", typeof merged.settingsRev === "number" ? (merged.settingsRev as number) : 0);
    return merged;
  }

  /** Move the split keys out of data.json, after taking a full one-time backup.
   *  Idempotent: once data.json no longer carries the keys this never runs again. */
  private async migrate(base: Bag, merged: Bag): Promise<void> {
    const adapter = this.plugin.app.vault.adapter;
    try {
      // 1. Full backup FIRST — nothing destructive happens before this lands.
      const backupPath = this.pathFor(BACKUP_FILE);
      if (!(await adapter.exists(backupPath))) {
        await adapter.write(backupPath, JSON.stringify(base, null, 2));
      }

      // 2. Write each split file from the merged view.
      for (const [file, keys] of Object.entries(SPLIT_FILES)) {
        const payload = SettingsStore.pick(merged, keys);
        // Don't create an empty file for a domain this vault never used.
        if (Object.keys(payload).length === 0) continue;
        await this.writeSplit(file, payload, (this.revs.get(file) ?? 0) + 1);
        this.revs.set(file, (this.revs.get(file) ?? 0) + 1);
      }

      // 3. Strip the moved keys from data.json and rewrite it.
      const stripped: Bag = {};
      const moved = new Set(MOVED_KEYS);
      for (const [k, v] of Object.entries(base)) if (!moved.has(k)) stripped[k] = v;
      this.markChosen(stripped); // the same lists, minus the moved keys: not an emptied file
      await this.plugin.saveData(stripped);
      console.debug(`[Stashpad] settings split: moved ${MOVED_KEYS.length} keys out of data.json (backup: ${BACKUP_FILE}).`);
    } catch (e) {
      // A failed migration is survivable: data.json still holds everything, and the
      // merged in-memory view is correct, so the app runs normally and we retry next load.
      console.error("[Stashpad] settings split migration failed — continuing on data.json.", e);
    }
  }

  /** Write the SPLIT files (data.json stays the caller's job — it still runs through
   *  the collision-protected guardedSave in main.ts). Files whose contents didn't
   *  change are skipped entirely; concurrent edits we'd otherwise clobber are adopted. */
  async saveSplit(settings: Bag): Promise<AdoptionReport> {
    const report: AdoptionReport = { adopted: {}, any: false, unsaved: [] };
    const dirty = (file: string, keys: readonly string[]): boolean => this.sync.isBehind(file) || keys.some((k) => JSON.stringify(settings[k]) !== this.baseline[k]);

    for (const [file, keys] of this.activeFiles()) {
      const isConfig = file in CONFIG_FILES;
      const r = await this.readFile(this.pathFor(file));
      // 0.653.54: can't tell what's in it, so don't write over it. Our change
      // stays unsaved and goes with a later save.
      if (r.state === "unreadable") {
        console.warn(`[Stashpad] ${file} can't be read; not saving it now.`);
        if (dirty(file, keys)) report.unsaved?.push(file);
        continue;
      }
      if (r.state === "damaged") {
        // A config file never seen whole is left alone (loadAll said so).
        // Otherwise memory holds the good contents and ours may replace it.
        if (isConfig && this.unseen.has(file)) continue;
        await this.keepDamagedCopy(this.pathFor(file), r.raw);
      }

      // Collision guard: adopt any key WE didn't touch but disk did.
      if (r.state === "ok") {
        const disk = this.take(file, r.bag, r.raw);
        let adopted: string[] = [];
        if (this.unseen.has(file)) adopted = this.takeUnseen(file, keys, disk, settings);
        else for (const k of keys) {
          if (this.selfMerged.has(k)) continue; // 0.607.0: the plugin merges these itself
          if (disk[k] === undefined) continue;
          const theirs = JSON.stringify(disk[k]), was = this.baseline[k];
          if (theirs === was) continue;
          if (JSON.stringify(settings[k]) !== was) {
            this.baseline[k] = theirs; // looked at: ours is a change to this now, also when the write below fails
            // 0.653.56: changed on both sides: item by item.
            if (!LIST_KEYS.has(k)) continue;
            const both = mergeSetting(was === undefined ? undefined : JSON.parse(was), settings[k], disk[k], "ours");
            if (JSON.stringify(both) === JSON.stringify(settings[k])) continue;
            settings[k] = both;
            adopted.push(k);
            continue;
          }
          settings[k] = disk[k];
          this.baseline[k] = theirs;
          adopted.push(k);
        }
        if (adopted.length) {
          report.adopted[file] = adopted;
          report.any = true;
        }
        const diskRev = typeof disk.rev === "number" ? disk.rev : 0;
        if (diskRev > (this.revs.get(file) ?? 0)) this.revs.set(file, diskRev);
      }

      // 0.378.0: never scatter config into a folder that isn't ours — the
      // sentinel must be present. If it's gone (folder deleted/renamed), skip
      // the config write this round; the keys stay safe in memory + data.json
      // fallback until the folder returns or the user reverts.
      if (isConfig && !(await this.sentinelPresent(this.configFolder))) continue;
      // Nothing of ours to persist for this domain → don't touch the file at all.
      // (After the awaits above, so a change made during them goes along.)
      if (!dirty(file, keys)) continue;

      const payload = SettingsStore.pick(settings, keys);
      if (Object.keys(payload).length === 0) continue; // never write an empty domain over a populated one
      const rev = (this.revs.get(file) ?? 0) + 1;
      // 0.653.54: baseline from what is WRITTEN, not from the live settings after
      // the write: a change made meanwhile counted as saved, and the save after
      // it took the older value back from the file (0.600.3, for these files).
      const written = keys.map((k) => [k, JSON.stringify(settings[k])] as const);
      // One that can't be written doesn't keep the next ones from being saved.
      try { await this.writeSplit(file, payload, rev); }
      catch (e) { console.warn(`[Stashpad] couldn't save ${file}`, e); report.unsaved?.push(file); continue; }
      this.revs.set(file, rev);
      this.unseen.delete(file);
      for (const [k, v] of written) this.baseline[k] = v;
    }

    return report;
  }

  /** Did any key that still lives in data.json change since we last read/wrote it?
   *  Lets the caller skip the data.json write entirely when only per-device churn
   *  moved — so a reminder firing no longer rewrites your hotkeys. `settingsRev` is
   *  excluded because it's bookkeeping we bump *because* of a write, not a reason
   *  to write. */
  /** 0.292.0 (perf): `cur` is an optional cache of already-computed
   *  JSON.stringify(settings[k]) for the NON-MOVED keys, so a caller that has
   *  just stringified every key (guardedSave) doesn't pay for it twice. A miss
   *  falls back to stringifying, so the result is identical either way. */
  coreDirty(settings: Bag, cur?: Map<string, string>): boolean {
    const moved = new Set(MOVED_KEYS);
    for (const k of Object.keys(settings)) {
      if (moved.has(k) || k === "settingsRev") continue;
      const s = cur?.get(k) ?? JSON.stringify(settings[k]);
      if (s !== this.baseline[k]) return true;
    }
    return false;
  }

  /** 0.586.0: the JSON of `key` as we last wrote (or loaded) it. Lets the sync
   *  watcher tell "another device wrote this" from "our own write landing". */
  savedJson(key: string): string | undefined { return this.baseline[key]; }

  /** 0.693.8: the caller read `key` in data.json and dealt with it: this is what
   *  the file holds now. Without it, setting an adopted value back to what it was
   *  looked like no change at all and wasn't written (coreDirty). */
  fileHolds(key: string, json: string | undefined): void { this.baseline[key] = json; }

  /** 0.693.1 (T3216): what the files hold for each of these settings, for the
   *  next save to tell an edit here from one elsewhere. After a save, this and
   *  never the live settings or what they were when it began: either can differ
   *  from what was written, and then our own write looks like another device's. */
  savedAll(settings: Bag): Record<string, string | undefined> {
    return Object.fromEntries(Object.keys(settings).filter((k) => k !== "settingsRev").map((k) => [k, this.baseline[k]]));
  }

  /** Re-baseline the data.json-owned keys after the caller writes them. */
  markCoreSaved(settings: Bag): void {
    const moved = this.movedKeys();
    // 0.693.1: one that isn't in the file any more has nothing saved. (Its old
    // value here made every later save count as a change.)
    for (const k of Object.keys(this.baseline)) if (!moved.has(k) && settings[k] === undefined) delete this.baseline[k];
    this.snapshotKeys(settings, Object.keys(settings).filter((k) => !MOVED_KEYS.includes(k)));
  }

  /** An outside writer (other window / synced device) touched one of our files:
   *  re-read it and adopt any key that differs from our baseline and that we didn't
   *  change ourselves. Returns which keys changed so the caller can refresh UI. */
  async adoptExternal(settings: Bag): Promise<AdoptionReport> {
    const report: AdoptionReport = { adopted: {}, any: false };
    for (const [file, keys] of this.activeFiles()) {
      const r = await this.readFile(this.pathFor(file));
      if (r.state !== "ok") continue;
      let disk = r.bag;
      const diskRev = typeof disk.rev === "number" ? disk.rev : 0;
      const first = this.unseen.has(file);
      // Our own write, or nothing newer. 0.653.56: two devices saving at once write
      // the same rev; the counters tell.
      if (!first && diskRev <= (this.revs.get(file) ?? 0) && (!disk[SEEN_KEY] || this.sync.isOld(file, disk))) continue;
      disk = this.take(file, disk, r.raw);
      let adopted: string[] = [];
      if (first) adopted = this.takeUnseen(file, keys, disk, settings);
      else for (const k of keys) {
        if (this.selfMerged.has(k)) continue; // 0.607.0: the plugin merges these itself
        if (disk[k] === undefined) continue;
        const theirs = JSON.stringify(disk[k]);
        const ours = JSON.stringify(settings[k]);
        if (theirs !== ours) {
          if (ours !== this.baseline[k]) continue; // 0.653.54: our unsaved edit; the next save settles it
          settings[k] = disk[k];
          adopted.push(k);
        }
        this.baseline[k] = theirs;
      }
      this.revs.set(file, Math.max(diskRev, this.revs.get(file) ?? 0));
      if (adopted.length) {
        report.adopted[file] = adopted;
        report.any = true;
      }
    }
    return report;
  }

  /** Re-baseline everything (after an external adoption or a forced reload). */
  rebaseline(settings: Bag): void {
    this.snapshotKeys(settings, Object.keys(settings));
  }

  // ---------- config folder (0.378.0) ----------

  /** True when the config folder's sentinel is present — the write guard. */
  private async sentinelPresent(folder: string | null): Promise<boolean> {
    if (!folder) return false;
    try { return await this.plugin.app.vault.adapter.exists(`${folder}/${CONFIG_SENTINEL}`); }
    catch { return false; }
  }

  /** Create the config folder (recursively), its category subfolders, and the
   *  sentinel file. Idempotent. */
  private async ensureConfigFolder(folder: string): Promise<void> {
    const a = this.plugin.app.vault.adapter;
    const mkChain = async (path: string): Promise<void> => {
      let cur = "";
      for (const seg of path.split("/").filter(Boolean)) {
        cur = cur ? `${cur}/${seg}` : seg;
        try { if (!(await a.exists(cur))) await a.mkdir(cur); } catch { /* concurrent */ }
      }
    };
    await mkChain(folder);
    for (const sub of CONFIG_SUBFOLDERS) await mkChain(`${folder}/${sub}`);
    const sentinel = `${folder}/${CONFIG_SENTINEL}`;
    try { if (!(await a.exists(sentinel))) await a.write(sentinel, CONFIG_SENTINEL_BODY); } catch { /* below */ }
  }

  /** Rewrite data.json without the config keys — finishes an interrupted
   *  migration on load. Keeps the pointer + everything else. */
  private async stripConfigKeysFromDataJson(base: Bag): Promise<void> {
    try {
      const drop = new Set<string>(CONFIG_KEYS);
      const stripped: Bag = {};
      for (const [k, v] of Object.entries(base)) if (!drop.has(k)) stripped[k] = v;
      stripped[CONFIG_POINTER_KEY] = this.configFolder ?? "";
      await this.saveCore(stripped);
    } catch (e) { console.warn("[Stashpad] couldn't finish config strip on load", e); }
  }

  /** Write + verify each category file from the live settings, into whatever
   *  `this.configFolder` currently points at. Throws on the first failure. */
  private async writeAllConfigFiles(settings: Bag): Promise<void> {
    for (const [file, keys] of Object.entries(CONFIG_FILES)) {
      const payload = SettingsStore.pick(settings, keys);
      const written = keys.map((k) => [k, JSON.stringify(settings[k])] as const);
      const rev = (this.revs.get(file) ?? 0) + 1;
      await this.writeSplit(file, payload, rev); // atomicWrite verifies the bytes landed
      this.revs.set(file, rev);
      this.unseen.delete(file);
      for (const [k, v] of written) this.baseline[k] = v;
    }
  }

  /** Build the data.json payload = settings minus the currently-moved keys, plus
   *  the pointer, and write it atomically. */
  private async writeCoreWithPointer(settings: Bag, pointer: string): Promise<void> {
    const moved = this.movedKeys();
    const core: Bag = {};
    for (const [k, v] of Object.entries(settings)) if (!moved.has(k)) core[k] = v;
    core[CONFIG_POINTER_KEY] = pointer;
    await this.saveCore(core);
  }

  /** 0.653.54: the folder being switched to may already hold settings: another
   *  device's, synced here, or our own from before it was turned off. They used
   *  to be written over with this device's (often empty) lists. Now nothing
   *  happens unless the caller says to use them; then they replace ours. */
  private async takeFolder(folder: string, settings: Bag, useExisting: boolean): Promise<ConfigFolderResult> {
    const there = await this.lookIntoFolder(folder, settings);
    if (there.bad.length) return { ok: false, error: `${there.bad.join(", ")} in that folder can't be read. Repair or delete it first` };
    if (there.differs && !useExisting) return { ok: false, found: true, error: "that folder already holds Stashpad settings" };
    if (there.differs) {
      // Ours as they are now, so this can be undone by hand.
      const now = JSON.stringify(SettingsStore.pick(settings, CONFIG_KEYS), null, 2);
      await this.plugin.app.vault.adapter.write(`${this.dir()}/${CONFIG_BACKUP_FILE}-${SettingsStore.hash(now)}`, now);
    }
    if (!this.configFolder) this.sync.forget(Object.keys(CONFIG_FILES));
    for (const [file, keys] of Object.entries(CONFIG_FILES)) {
      const bag = there.bags[file];
      if (!bag) continue;
      this.sync.adopt(file, bag);
      for (const k of keys) if (!this.selfMerged.has(k) && bag[k] !== undefined) settings[k] = bag[k];
      // Above the folder's own count, so other devices see our write as newer.
      this.revs.set(file, Math.max(this.revs.get(file) ?? 0, typeof bag.rev === "number" ? bag.rev : 0));
    }
    return { ok: true };
  }

  /** ENABLE: back up data.json, copy every category out + verify, THEN set the
   *  pointer and strip the moved keys from data.json. Nothing is authoritative
   *  until the pointer write at the end — a failure anywhere leaves data.json
   *  intact and the folder ignored. Reversible via disableConfigFolder. */
  async enableConfigFolder(folder: string, settings: Bag, useExisting = false): Promise<ConfigFolderResult> {
    if (this.loadFailed()) return NOT_LOADED;
    const a = this.plugin.app.vault.adapter;
    const clean = folder.trim().replace(/^\/+|\/+$/g, "");
    if (!clean) return { ok: false, error: "empty folder" };
    const prev = this.configFolder, prevMirrors = this.configMirrors;
    try {
      const took = await this.takeFolder(clean, settings, useExisting);
      if (!took.ok) return took;
      await this.ensureConfigFolder(clean);
      if (!(await this.sentinelPresent(clean))) return { ok: false, error: "couldn't create the folder or its sentinel" };
      // One-time backup of data.json (never overwrite an existing backup).
      try {
        const backup = `${this.dir()}/${CONFIG_BACKUP_FILE}`;
        const dataPath = `${this.dir()}/data.json`;
        if (!(await a.exists(backup)) && await a.exists(dataPath)) await a.write(backup, await a.read(dataPath));
      } catch { /* best-effort */ }
      this.configFolder = clean; // so pathFor + movedKeys resolve to the folder
      this.configMirrors = []; // fresh enable starts with no mirrors
      await this.writeAllConfigFiles(settings);
      settings[CONFIG_POINTER_KEY] = clean;
      settings["configMirrors"] = [];
      await this.writeCoreWithPointer(settings, clean); // strips moved keys from data.json
      console.debug(`[Stashpad] config folder enabled → ${clean}`);
      return { ok: true };
    } catch (e) {
      // The pointer isn't on disk: full rollback, and the lists go (back) into
      // data.json with the next save.
      this.configFolder = prev; this.configMirrors = prevMirrors;
      settings[CONFIG_POINTER_KEY] = prev ?? ""; settings["configMirrors"] = [...prevMirrors];
      this.forgetBaseline(CONFIG_KEYS);
      return { ok: false, error: `couldn't write the config files: ${(e as Error).message}` };
    }
  }

  /** DISABLE: move the config keys back INTO data.json, clear the pointer. The
   *  in-memory `settings` already holds the current values, so we just rewrite
   *  data.json with them and drop the pointer. Leaves the folder in place.
   *  0.653.54: not for files this device never read: memory has defaults for
   *  those, and they would replace every device's lists. `anyway` overrides. */
  async disableConfigFolder(settings: Bag, anyway = false): Promise<ConfigFolderResult> {
    if (this.loadFailed()) return NOT_LOADED;
    const unread = this.unseenConfig();
    if (unread.length && !anyway) return { ok: false, unread, error: `${unread.join(", ")} can't be read on this device` };
    const prev = this.configFolder, prevMirrors = this.configMirrors;
    try {
      this.configFolder = null; // movedKeys() now excludes the config keys
      this.configMirrors = []; // 0.379.0: mirrors are meaningless once off
      settings[CONFIG_POINTER_KEY] = "";
      settings["configMirrors"] = [];
      await this.writeCoreWithPointer(settings, ""); // config keys ride back into data.json
      for (const file of Object.keys(CONFIG_FILES)) this.unseen.delete(file);
      this.sync.forget(Object.keys(CONFIG_FILES));
      console.debug("[Stashpad] config folder disabled → back to data.json");
      return { ok: true };
    } catch (e) {
      this.configFolder = prev; this.configMirrors = prevMirrors;
      settings[CONFIG_POINTER_KEY] = prev ?? ""; settings["configMirrors"] = [...prevMirrors];
      return { ok: false, error: (e as Error).message };
    }
  }

  /** RELOCATE: copy every category into the new folder + verify, then repoint.
   *  Leaves the old folder for the caller to offer to remove. */
  async relocateConfigFolder(newFolder: string, settings: Bag, useExisting = false): Promise<ConfigFolderResult> {
    if (this.loadFailed()) return NOT_LOADED;
    const clean = newFolder.trim().replace(/^\/+|\/+$/g, "");
    if (!clean) return { ok: false, error: "empty folder" };
    if (!this.configFolder) return this.enableConfigFolder(clean, settings, useExisting);
    const old = this.configFolder, oldMirrors = this.configMirrors;
    if (clean === old) return { ok: true };
    const unread = this.unseenConfig();
    if (unread.length) return { ok: false, unread, error: `${unread.join(", ")} in the current folder can't be read on this device yet` };
    try {
      const took = await this.takeFolder(clean, settings, useExisting);
      if (!took.ok) return took;
      await this.ensureConfigFolder(clean);
      if (!(await this.sentinelPresent(clean))) return { ok: false, error: "couldn't create the new folder" };
      // 0.379.0: keep the OLD folder as a synced mirror rather than orphaning
      // it — writes fan out to it (it already has its sentinel + files), it stays
      // ignored, and it syncs alongside the new one as a redundant backup.
      const mirrors = [...oldMirrors.filter((m) => m !== clean && m !== old), old];
      this.configFolder = clean;
      this.configMirrors = mirrors;
      await this.writeAllConfigFiles(settings); // fans out to the mirror(s) too
      settings[CONFIG_POINTER_KEY] = clean;
      settings["configMirrors"] = mirrors;
      await this.writeCoreWithPointer(settings, clean);
      console.debug(`[Stashpad] config folder relocated ${old} → ${clean} (old kept as mirror)`);
      return { ok: true, oldFolder: old };
    } catch (e) {
      this.configFolder = old; this.configMirrors = oldMirrors; // roll back
      settings[CONFIG_POINTER_KEY] = old; settings["configMirrors"] = [...oldMirrors];
      this.forgetBaseline(CONFIG_KEYS); // the old folder gets what we hold with the next save
      return { ok: false, error: (e as Error).message };
    }
  }
}
