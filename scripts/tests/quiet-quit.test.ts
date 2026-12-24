/* 0.723.0: Obsidian shows "Saving..." when a plugin adds a task on quit, so
 * Stashpad adds one only when something is unsaved. */
(globalThis as any).window ??= globalThis;
import StashpadPlugin from "../../src/main";
import { BackupSchedule, SettingsBackupStore, backupSignature } from "../../src/settings-backup";
import { LockRecords } from "../../src/lock-records";

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

async function run(): Promise<void> {
  // The settings writes: every way into the queue is counted, a failed one too.
  {
    const p: any = Object.create(StashpadPlugin.prototype); let end: () => void = () => undefined, fail = false;
    Object.assign(p, {
      writeChain: Promise.resolve(), trailingWrite: null, settingsWrites: 0, savesSinceWrite: 0, unshownSave: false, reloadHeld: false, trace: () => undefined,
      saveRetry: { waiting: false, landed() { this.waiting = false; }, failed() { this.waiting = true; } }, backupSchedule: { waiting: false },
      guardedSave: () => new Promise<boolean>((ok, no) => { end = () => fail ? no(new Error("EBUSY")) : ok(true); }),
    });
    __eq(p.settingsUnsaved(), false, "nothing to save");
    const w = p.queueWrite();
    __eq(p.settingsUnsaved(), true, "a write counts from the moment it's queued");
    await tick(); const w2 = p.queueWrite(); end(); await w; await tick();
    __eq(p.settingsUnsaved(), true, "the next one still runs");
    end(); await w2; await tick();
    __eq([p.settingsUnsaved(), p.settingsWrites], [false, 0], "both are done");
    fail = true; const w3 = p.queueWrite().catch(() => "failed"); await tick(); end();
    __eq([await w3, (await tick(), p.settingsWrites), p.settingsUnsaved()], ["failed", 0, true], "a failed one is over, and waits to be tried again");
    p.saveRetry.waiting = false; p.reloadHeld = true;
    __eq(p.settingsUnsaved(), true, "a close Stashpad stopped itself needs a task to go on");
  }
  // The backup: due or being made.
  {
    let made: (v: boolean) => void = () => undefined;
    const b = new BackupSchedule({ backUp: () => new Promise((r) => { made = r; }), now: () => 0, later: () => 1, cancel: () => undefined });
    const seen = [b.waiting]; b.changed(); seen.push(b.waiting);
    const f = b.flush(); await tick(); seen.push(b.waiting);
    let closed = false; const f2 = b.flush().then(() => { closed = true; }); await tick(); seen.push(closed);
    made(true); await f; await f2; seen.push(b.waiting);
    __eq(seen, [false, true, true, false, false], "waiting from the change until it's made, and closing waits for one being made");
  }
  // A draft or another folder doesn't make one due.
  {
    const files = new Map<string, string>(); let broken = false, due = 0, stopped = 0;
    const adapter = { exists: async () => true, mkdir: async () => undefined, remove: async () => undefined, read: async (f: string) => files.get(f)!,
      write: async (f: string, t: string) => { if (broken) throw new Error("EBUSY"); files.set(f, t); },
      list: async (d: string) => d.includes("/") ? { files: [...files.keys()], folders: [] } : { files: [], folders: files.size ? [`${d}/me`] : [] } };
    const p: any = Object.create(StashpadPlugin.prototype), backUp = (): Promise<boolean> => p.backUpSettings();
    Object.assign(p, { settings: {}, backedUp: null, lastSavedCore: null, _settingsBackup: new SettingsBackupStore({ vault: { adapter } } as any), deviceId: () => "me", backupCopyOf: async (c: any) => ({ ...c }), backupSchedule: { changed: () => { due++; }, stop: () => { stopped++; } } });
    p.scheduleSettingsBackup({ authorName: "Ann" }); __eq(due, 1, "a first save: one is due");
    broken = true; await backUp(); p.scheduleSettingsBackup({ authorName: "Ann" }); __eq(due, 2, "it couldn't be written: still due");
    broken = false; __eq(await backUp(), true, "written");
    p.scheduleSettingsBackup({ authorName: "Ann", recentFolders: ["B"], composerDrafts: { x: { text: "1" } } }); __eq(due, 2, "a draft and another folder: none due");
    p.scheduleSettingsBackup({ authorName: "Bo" }); __eq(due, 3, "a changed setting: due");
    // The next session: only what the last backup doesn't have makes one due.
    const start = (): void => { p.backedUp = null; p.lastSavedCore = null; p._settingsBackup = new SettingsBackupStore({ vault: { adapter } } as any); due = stopped = 0; };
    start(); p.scheduleSettingsBackup({ authorName: "Ann", lastUsedFolder: "C" }); __eq(due, 1, "due until it's looked up"); await tick(); await tick();
    __eq(stopped, 1, "dropped once it's looked up");
    p.scheduleSettingsBackup({ authorName: "Ann", lastUsedFolder: "D" }); __eq(due, 1, "the last session's backup has it: none due");
    start(); p.scheduleSettingsBackup({ authorName: "Bo" }); await tick(); await tick(); __eq([due, stopped], [1, 0], "a changed setting stays due");
    start(); p.scheduleSettingsBackup({ authorName: "Ann" }); p.scheduleSettingsBackup({ authorName: "Bo" }); await tick(); await tick(); __eq(stopped, 0, "nor is one dropped that changed while looking");
    start(); p.scheduleSettingsBackup({ authorName: "Bo" }); await tick(); await tick(); p.scheduleSettingsBackup({ authorName: "Ann" }); await tick(); await tick(); __eq(stopped, 1, "changed first thing and changed back: none due");
    start(); p.backupSchedule.busy = true; p.scheduleSettingsBackup({ authorName: "Ann" }); await tick(); await tick(); __eq(stopped, 0, "nor is one dropped while another is made");
    p.backupSchedule.busy = false; p.backedUp = backupSignature({ authorName: "Ann" }); due = stopped = 0;
    p.scheduleSettingsBackup({ authorName: "Bo" }); p.scheduleSettingsBackup({ authorName: "Ann" }); __eq([due, stopped], [1, 1], "changed and changed back: none due");
    p.backupSchedule.busy = true; p.scheduleSettingsBackup({ authorName: "Ann" }); __eq([due, stopped], [2, 1], "changed back while another is made: due");
    p.backupSchedule.busy = false; p.settings.settingsBackups = false; p.scheduleSettingsBackup({ authorName: "Cy" }); __eq([due, stopped], [2, 2], "backups turned off: none due");
    p.settings.settingsBackups = true;
  }
  // The records of a locked note.
  {
    const r = new LockRecords({ adapter: { read: async () => { throw new Error("none"); }, exists: async () => false } as any, dir: () => "d", notesNow: () => new Map(), linkLog: () => ({ forgetTitles: async () => undefined }) as any, importLog: () => ({ forgetNames: async () => undefined }) as any, notifications: { rewriteHistory: () => undefined, show: () => undefined } as any });
    const seen = [r.unsaved]; r.add({ folder: "W", ids: ["1"], paths: ["W/a-1.md"], titles: ["A"] }); seen.push(r.unsaved);
    const f = r.flush(); await Promise.resolve(); seen.push(r.unsaved); await f; seen.push(r.unsaved);
    __eq(seen, [false, true, true, false], "to do, under way, done");
  }
  // Notifications: the handler itself.
  {
    const p: any = Object.create(StashpadPlugin.prototype); let onQuit: any = null, changed: () => void = () => undefined, locks = false; const wrote: string[] = [];
    const lockRecords = { unsaved: false, flush: async () => { lockRecords.unsaved = false; } };
    Object.defineProperties(p, { lockRecords: { value: lockRecords }, notifications: { value: { historyLoaded: true, changedBeforeLoad: false, onChange: (f: any) => { changed = f; }, recent: () => [{ message: "hi" }] } } });
    Object.assign(p, { notifSaveTimer: null, notifWriting: null, notificationsPath: () => "d/n.json", registerEvent: () => undefined, locksOnQuit: () => locks,
      app: { workspace: { on: (_n: string, f: any) => { onQuit = f; } }, vault: { adapter: { exists: async () => true, write: async (_p: string, t: string) => { await tick(); wrote.push(t); } } } },
    });
    await p.attachNotificationPersistence();
    const quit = async (): Promise<number> => { const t: Promise<void>[] = []; onQuit({ add: (f: any) => { t.push(f()); } }); await Promise.all(t); return t.length; };
    __eq(await quit(), 0, "nothing new: no task");
    changed(); __eq([await quit(), wrote.length], [1, 1], "a notice from the last second is written");
    __eq(await quit(), 0, "and then nothing is left");
    void p.persistNotificationHistory(); __eq([wrote.length, await quit(), wrote.length], [1, 1, 2], "a write under way is waited for");
    __eq(await quit(), 0, "and is over");
    lockRecords.unsaved = true; __eq(await quit(), 1, "records to clear");
    locks = true; __eq(await quit(), 1, "a folder that locks on quit adds to both");
  }
}
await run();
