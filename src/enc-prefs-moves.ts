import { settleRenamedEncPrefs } from "./secure-folder-rules";

type Prefs<T> = Record<string, T>;

/** `folderEncPrefs` after folder renames (0.669.1; before, main.ts waited for
 *  the disk first, and a second rename in that wait met the old paths).
 *
 *  `remap` moves every entry at once. Where entries meet on one path (one left
 *  by a deleted folder, or moved already by another device) it picks without
 *  the key file, which keeps a secure marker (the safe side), and remembers the
 *  candidates; a later rename takes them along. `settle`, called after every
 *  remap, reads the key file there and picks again. */
export class EncPrefsMoves<T extends { secure?: { keyId?: unknown } } | undefined> {
  private open = new Map<string, { entries: T[]; chosen: string }>();

  remap(prefs: Prefs<T>, remapOne: (path: string) => string): Prefs<T> {
    const met = new Map<string, T[]>();
    for (const [k, v] of Object.entries(prefs)) {
      const o = this.open.get(k), n = remapOne(k);
      met.set(n, [...(met.get(n) ?? []), ...(o && o.chosen === JSON.stringify(v) ? o.entries : [v])]);
    }
    this.open = new Map();
    const out: Prefs<T> = {};
    for (const [n, entries] of met) {
      out[n] = pick(entries, null);
      if (entries.length > 1) this.open.set(n, { entries, chosen: JSON.stringify(out[n]) });
    }
    return out;
  }

  /** `current` is asked after each read; an entry changed since is left. */
  async settle(lineOf: (path: string) => Promise<string[] | null>, current: () => Prefs<T> | undefined, set: (prefs: Prefs<T>) => void): Promise<void> {
    for (const [at, o] of [...this.open]) {
      const line = await lineOf(at).catch(() => null);
      if (this.open.get(at) !== o) continue;          // a rename since: its own settle has it
      this.open.delete(at);
      const now = current(), best = pick(o.entries, line);
      if (!now || JSON.stringify(now[at]) !== o.chosen || JSON.stringify(best) === o.chosen) continue;
      set({ ...now, [at]: best });
    }
  }
}

const pick = <T extends { secure?: { keyId?: unknown } } | undefined>(entries: T[], line: string[] | null): T =>
  entries.reduce((a, b) => settleRenamedEncPrefs(a, b, line));
