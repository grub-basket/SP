/* Settings backups (0.693.2, T3176): made while the person goes on working, not
 * only once they stop, and not used up by what Stashpad writes by itself. */
import { BackupSchedule, SettingsBackupStore, backupSignature } from "../../src/settings-backup";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const MIN = 60_000;
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

{
  const core = { authorName: "Ann", bindings: { a: 1 }, composerDrafts: { x: { text: "1" } }, recentFolders: ["A"], settingsRev: 1 };
  __eq(backupSignature(core) === backupSignature({ ...core, composerDrafts: {}, recentFolders: ["B", "A"], settingsRev: 9, lastUsedFolder: "B" }), true, "typing and switching folders aren't worth a backup");
  __eq(backupSignature(core) === backupSignature({ settingsRev: 1, bindings: { a: 1 }, authorName: "Ann" }), true, "nor is another order");
  __eq(backupSignature(core) === backupSignature({ ...core, bindings: { a: 2 } }), false, "a changed shortcut is");
}
{
  let t = 0, id = 0, worth = true;
  const timers = new Map<number, { at: number; fn: () => void }>(), made: number[] = [];
  const b = new BackupSchedule({ backUp: () => { if (worth) made.push(t / MIN); return Promise.resolve(worth); }, now: () => t,
    later: (fn, ms) => { timers.set(++id, { at: t + ms, fn }); return id; }, cancel: (n) => { timers.delete(n); } });
  const to = async (end: number, every = 0): Promise<void> => {
    while (t < end) {
      t = Math.min(end, t + 10_000);
      for (const [n, x] of [...timers]) if (x.at <= t) { timers.delete(n); x.fn(); await tick(); }
      if (every && t % every === 0) b.changed();
    }
  };
  b.changed();
  await to(40 * MIN, 20_000);
  __eq(made, [1.5, 16.5, 31.5], "a change every 20 seconds: a backup after 90 s, then every 15 minutes");
  await b.flush(true);
  __eq(made.length, 3, "going to the background isn't a reason for one sooner");
  await b.flush();
  __eq([made.length, timers.size], [4, 0], "closing is");
  await b.flush();
  __eq(made.length, 4, "nothing changed since: nothing more");
  t += 20 * MIN; b.changed(); await b.flush(true);
  __eq(made.length, 5, "in the background a due one doesn't wait its 90 s: a phone may end the app");
  worth = false; t += 20 * MIN; b.changed(); await to(t + 2 * MIN); worth = true; b.changed();
  await to(t + 2 * MIN);
  __eq(made.length, 6, "a look that found nothing to keep doesn't start the 15 minutes");
}
{
  const files = new Map<string, string>();
  const under = (d: string): string[] => [...files.keys()].filter((f) => f.startsWith(`${d}/`));
  const adapter = {
    exists: (p: string) => Promise.resolve(files.has(p) || under(p).length > 0), mkdir: () => Promise.resolve(),
    write: (p: string, s: string) => { files.set(p, s); return Promise.resolve(); }, read: (p: string) => Promise.resolve(files.get(p) ?? ""),
    remove: (p: string) => { files.delete(p); return Promise.resolve(); },
    list: (d: string) => Promise.resolve({ files: under(d).filter((f) => !f.slice(d.length + 1).includes("/")), folders: [...new Set(under(d).filter((f) => f.slice(d.length + 1).includes("/")).map((f) => `${d}/${f.slice(d.length + 1).split("/")[0]}`))] }),
  };
  const open = (): SettingsBackupStore => new SettingsBackupStore({ vault: { adapter } } as unknown as ConstructorParameters<typeof SettingsBackupStore>[0]);
  const one = open();
  __eq(await one.saveIfChanged("my mac", { mod: "a" }), true, "the first");
  __eq(await one.saveIfChanged("my mac", { mod: "a", recentFolders: ["X"] }), false, "the same settings");
  __eq(await open().saveIfChanged("my mac", { mod: "a" }), false, "also after a restart: compared with the newest file");
  await new Promise((r) => setTimeout(r, 3));
  __eq([await open().saveIfChanged("my mac", { mod: "b" }), files.size], [true, 2], "a change gets its own");
}
