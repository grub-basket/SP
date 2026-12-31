import { App } from "obsidian";

/** Settings Stashpad writes by itself while you work: they go into a backup, but
 *  a change in only these isn't worth one (0.693.2: they used up all twenty). */
const CHURN: ReadonlySet<string> = new Set([
  "settingsRev", "settingsSeen", "recentFolders", "lastUsedFolder", "lastCaptureFolder",
  "composerDrafts", "deletedDrafts", "draftAppendTargets", "reEncryptWatch", "tidyTabsLastRun", "numericIdQuoteSweepLastRun",
]);
/** Two settings with the same signature need only one backup. */
export function backupSignature(core: Record<string, unknown>): string {
  return JSON.stringify(Object.keys(core).filter((k) => !CHURN.has(k) && core[k] !== undefined).sort().map((k) => [k, core[k]]));
}

export interface BackupHost {
  /** Make one, if something worth it changed. False: there was nothing to keep. */
  backUp(): Promise<boolean>;
  now(): number;
  later(fn: () => void, ms: number): number;
  cancel(id: number): void;
}
/** When to back up (0.693.2, T3176): 90 s after a change, and then at most every
 *  15 minutes. More changes don't put it off: typing used to, so a busy day had
 *  no backup. Timers come from the caller, so this can be tested. */
export class BackupSchedule {
  private timer: number | null = null;
  private last = -Infinity;
  private making: Promise<void> | null = null;
  constructor(private host: BackupHost, private first = 90_000, private gap = 15 * 60_000) {}

  changed(): void {
    if (this.timer !== null) return;
    this.timer = this.host.later(() => { this.timer = null; void this.run(); }, Math.max(this.first, this.last + this.gap - this.host.now()));
  }
  /** One is due later, or being made. */
  get waiting(): boolean { return this.timer !== null || this.making !== null; }
  /** One is being made right now. */
  get busy(): boolean { return this.making !== null; }

  /** Closing: the one that's still waiting, now (or the one being made). `hidden`: the app only went to
   *  the background (a phone may end it there), so not sooner than the gap. */
  async flush(hidden = false): Promise<void> {
    if (!hidden) await this.making;
    if (this.timer === null || (hidden && this.host.now() < this.last + this.gap)) return;
    this.stop();
    await this.run();
  }
  stop(): void { if (this.timer !== null) { this.host.cancel(this.timer); this.timer = null; } }

  private run(): Promise<void> {
    const run: Promise<void> = Promise.all([this.making, this.make()]).then(() => { if (this.making === run) this.making = null; });
    return this.making = run;
  }
  private async make(): Promise<void> {
    try { if (await this.host.backUp()) this.last = this.host.now(); }
    catch (e) { console.warn("[Stashpad] couldn't back up the settings", e); }
  }
}

/** 0.341.0: device-local settings backups. Snapshots of the core settings
 *  (data.json) are written per device into a dot-prefixed vault folder that
 *  Obsidian Sync doesn't carry between devices — so when a synced device
 *  overwrites this vault's settings, you can restore this device's last-good
 *  version. Capped per device. Best-effort throughout (never blocks a save). */
export class SettingsBackupStore {
  private root = ".stashpad-settings-backups";
  constructor(private app: App, private cap = 20) {}

  private dir(device: string): string { return `${this.root}/${device.replace(/[^\w.-]+/g, "_")}`; }

  private async ensureDir(dir: string): Promise<void> {
    const a = this.app.vault.adapter;
    let cur = "";
    for (const part of dir.split("/")) {
      cur = cur ? `${cur}/${part}` : part;
      try { if (!(await a.exists(cur))) await a.mkdir(cur); } catch { /* concurrent */ }
    }
  }

  /** The signature of each device's newest backup (read from it once). */
  private newest = new Map<string, string>();
  /** A backup, unless nothing worth one changed since the newest. */
  async saveIfChanged(device: string, core: Record<string, unknown>): Promise<boolean> {
    const sig = backupSignature(core);
    if (await this.isNewest(device, core) || !(await this.save(device, core))) return false;
    this.newest.set(device, sig);
    return true;
  }

  /** The device's newest backup holds these settings. */
  async isNewest(device: string, core: Record<string, unknown>): Promise<boolean> {
    if (!this.newest.has(device)) {
      const last = (await this.list()).find((d) => d.device === this.dir(device).slice(this.root.length + 1))?.backups[0];
      const was = last ? await this.read(last.path) : null;
      if (!this.newest.has(device)) this.newest.set(device, was ? backupSignature(was) : ""); // not over one made meanwhile
    }
    return this.newest.get(device) === backupSignature(core);
  }

  async save(device: string, core: Record<string, unknown>): Promise<boolean> {
    try {
      const dir = this.dir(device);
      await this.ensureDir(dir);
      await this.app.vault.adapter.write(`${dir}/${Date.now()}.json`, JSON.stringify(core));
      await this.prune(device);
      return true;
    } catch { return false; /* best-effort */ }
  }

  private async prune(device: string): Promise<void> {
    try {
      const dir = this.dir(device);
      const l = await this.app.vault.adapter.list(dir);
      const files = (l.files ?? []).filter((f) => f.endsWith(".json")).sort(); // ts-named → lexical == chronological
      for (let i = 0; i < files.length - this.cap; i++) await this.app.vault.adapter.remove(files[i]);
    } catch { /* ignore */ }
  }

  /** Backups grouped by device, newest first within each. */
  async list(): Promise<{ device: string; backups: { ts: number; path: string }[] }[]> {
    try {
      if (!(await this.app.vault.adapter.exists(this.root))) return [];
      const top = await this.app.vault.adapter.list(this.root);
      const out: { device: string; backups: { ts: number; path: string }[] }[] = [];
      for (const d of (top.folders ?? [])) {
        const device = d.split("/").pop() ?? d;
        const l = await this.app.vault.adapter.list(d);
        const backups = (l.files ?? [])
          .filter((f) => f.endsWith(".json"))
          .map((p) => ({ ts: parseInt((p.split("/").pop() ?? "").replace(".json", ""), 10) || 0, path: p }))
          .sort((a, b) => b.ts - a.ts);
        if (backups.length) out.push({ device, backups });
      }
      return out;
    } catch { return []; }
  }

  /** 0.637.0 (Convert to secure folder, blind review round 10): rewrite every
   *  device's backups through `fn` (it returns the changed copy, or null when
   *  nothing in that backup changes). Best effort; returns how many changed. */
  async rewriteAll(fn: (core: Record<string, unknown>) => Record<string, unknown> | null): Promise<number> {
    let n = 0;
    for (const d of await this.list()) {
      for (const b of d.backups) {
        try {
          const core = await this.read(b.path);
          if (!core) continue;
          const next = fn(core);
          if (!next) continue;
          await this.app.vault.adapter.write(b.path, JSON.stringify(next));
          n++;
        } catch { /* best effort */ }
      }
    }
    return n;
  }

  async read(path: string): Promise<Record<string, unknown> | null> {
    try { return JSON.parse(await this.app.vault.adapter.read(path)) as Record<string, unknown> | null; } catch { return null; }
  }
}
