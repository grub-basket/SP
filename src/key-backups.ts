import type { StashKey } from "./folder-keystore";

/** 0.684.0 (RL-7, RL-10): the key file a folder had before each change of its
 *  password, recovery key or key, so "Go back to an earlier password…" can bring
 *  an earlier lock back. They're files in the plugin's folder: outside the notes,
 *  and not carried by Obsidian Sync.
 *
 *  A backup holds only what the key file held: the folder's key, locked with the
 *  passwords of that time. So it opens with the OLD password, as any synced copy
 *  or version of the key file does; only Replace key shuts an old password out. */
export interface KeyBackup { v: 1; at: string; folder: string; before: KeyChange; file: StashKey }
/** What was about to be done to the key file. */
export type KeyChange = "password" | "recovery key" | "recovery password" | "no recovery password" | "key" | "unsigned locks" | "earlier password" | "forgotten";

export interface KeyBackupFiles {
  exists(p: string): Promise<boolean>;
  mkdir(p: string): Promise<void>;
  list(p: string): Promise<{ files: string[] }>;
  read(p: string): Promise<string>;
  write(p: string, text: string): Promise<void>;
  remove(p: string): Promise<void>;
}

/** Kept per key; the oldest go first. */
export const KEY_BACKUPS_KEPT = 30;

/** The key id comes from a file anyone could have altered. */
const safe = (keyId: string): string => keyId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "key";

function parse(text: string): KeyBackup | null {
  try {
    const b = JSON.parse(text) as KeyBackup | null;
    const k = b?.file;
    return b?.v === 1 && typeof b.at === "string" && typeof b.folder === "string" && k?.v === 1 && typeof k.keyId === "string"
      && Array.isArray(k.slots) && k.slots.length > 0 && k.slots.every((s) => !!s && typeof s.wrapped === "string") ? b : null;
  } catch { return null; }
}

export class KeyBackups {
  constructor(private a: KeyBackupFiles, private dir: () => string) {}

  /** Save `file` and read it back. Throws when it isn't there afterwards, exactly
   *  as it was: the caller then changes nothing. */
  async save(folder: string, file: StashKey, before: KeyChange, now = Date.now()): Promise<void> {
    const dir = this.dir();
    if (!dir) throw new Error("there's no folder for it");
    const last = (await this.of(file.keyId))[0];
    // Just read back, so it's there. A forgotten key is still saved under that
    // name (0.684.5): it's how forgetReplacedKeyBackups knows to keep it.
    if (last && JSON.stringify(last.file) === JSON.stringify(file) && (before !== "forgotten" || last.before === before)) return;
    if (!(await this.a.exists(dir))) await this.a.mkdir(dir);
    const body = JSON.stringify({ v: 1, at: new Date(now).toISOString(), folder, before, file } satisfies KeyBackup, null, 2);
    // Always after the newest one, also when this device's clock went back.
    const path = `${dir}/${safe(file.keyId)}-${Math.max(now, ((await this.paths(file.keyId))[0]?.n ?? 0) + 1)}.json`;
    await this.a.write(path, body);
    if (await this.a.read(path) !== body) throw new Error("it didn't read back as written");
    await this.prune(file.keyId).catch((e: unknown) => console.warn("[Stashpad] couldn't remove the oldest key backups", e));
  }

  /** The backups of key `keyId`, newest first. One that doesn't read is left out. */
  async of(keyId: string): Promise<KeyBackup[]> {
    const out: KeyBackup[] = [];
    for (const { p } of await this.paths(keyId)) {
      const b = await this.a.read(p).then(parse, () => null);
      if (b && b.file.keyId === keyId) out.push(b);
    }
    return out;
  }

  /** Keys whose old copies were removed (Replace key): their locks go too. */
  async forget(keyIds: readonly string[]): Promise<void> {
    for (const id of keyIds) for (const { p } of await this.paths(id)) await this.a.remove(p);
  }

  private async paths(keyId: string): Promise<{ p: string; n: number }[]> {
    const dir = this.dir();
    if (!dir || !(await this.a.exists(dir))) return [];
    const mine = new RegExp(`(?:^|/)${safe(keyId)}-(\\d+)\\.json$`);
    return (await this.a.list(dir)).files.map((p) => ({ p, n: Number(mine.exec(p)?.[1] ?? NaN) })).filter((x) => !Number.isNaN(x.n))
      .sort((x, y) => y.n - x.n);
  }

  private async prune(keyId: string): Promise<void> {
    for (const { p } of (await this.paths(keyId)).slice(KEY_BACKUPS_KEPT)) await this.a.remove(p);
  }
}

/** The question when a backup couldn't be saved. */
export function backupFailedWords(name: string, why: string): { title: string; text: string } {
  return {
    title: `Couldn't back up the key of “${name}”`,
    text: `Before changing a folder's password or key, Stashpad saves the key file as it is now, so you can go back to it. That didn't work just now (${why}). Nothing has been changed yet. You can try again, or make the change without a backup: then you can't go back to the earlier password if something goes wrong.`,
  };
}
