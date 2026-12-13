import type { App } from "obsidian";

/** One recorded import. `sourcePath` is the vault path the file landed at
 *  when it was picked up (or the OS path when imported via the file
 *  picker, if known). `size` enables the name+size duplicate heuristic. */
export interface ImportLogEntry {
  ts: string;
  folder: string;
  kind: "md" | "file" | "folder";
  originalName: string;
  size: number | null;
  sourcePath: string | null;
  /** Resulting note path(s). One for md/file; many for a folder. */
  notePaths: string[];
}

/** 0.79.3: append-only import history, persisted as `import-log.jsonl` in
 *  the plugin private dir (next to log.jsonl / authors.json). Backs the
 *  de-dupe prompt ("this looks like a file you imported before") and a
 *  user-facing viewer so you can see / reference what you've imported. */
export class ImportLog {
  private readonly path: string;
  private entries: ImportLogEntry[] = [];
  private loaded = false;
  private dirOk = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private app: App, baseDir: string) {
    this.path = `${baseDir.replace(/\/+$/, "")}/import-log.jsonl`;
  }

  getPath(): string { return this.path; }

  async load(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const adapter = this.app.vault.adapter;
      if (await adapter.exists(this.path)) {
        const raw = await adapter.read(this.path);
        for (const line of raw.split(/\r?\n/)) {
          if (!line.trim()) continue;
          try { this.entries.push(JSON.parse(line)); } catch { /* skip bad line */ }
        }
      }
    } catch (e) {
      console.warn("[Stashpad] import log load failed", e);
    }
  }

  /** Newest-first snapshot. */
  recent(): ImportLogEntry[] {
    return [...this.entries].reverse();
  }

  /** A prior import with the same name AND size (the heuristic for "you
   *  probably already imported this"). Size match avoids flagging two
   *  genuinely different files that happen to share a name. */
  findDuplicate(name: string, size: number | null, folder?: string): ImportLogEntry | null {
    // Phase 2 review (n) round 1: with a folder, only an import INTO that
    // folder counts. "Replace existing" trashes the match's notes, and a
    // same-named file imported into another Stashpad folder is not this one.
    const want = folder?.replace(/\/+$/, "");
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (want !== undefined && (e.folder ?? "").replace(/\/+$/, "") !== want) continue;
      if (e.originalName === name && (size == null || e.size == null || e.size === size)) return e;
    }
    return null;
  }

  /** Cap so a heavy drop-folder auto-import user can't grow the in-memory
   *  array (and the on-disk jsonl, re-read whole on startup) without bound.
   *  Newest entries win. 0.140.4 (review). */
  private static readonly MAX_ENTRIES = 5000;

  append(entry: ImportLogEntry): void {
    this.entries.push(entry);
    const overflow = this.entries.length > ImportLog.MAX_ENTRIES;
    if (overflow) this.entries = this.entries.slice(-ImportLog.MAX_ENTRIES);
    this.writeChain = this.writeChain.then(async () => {
      try {
        await this.ensureDir();
        if (overflow) {
          // Rewrite the whole trimmed log so the file tracks the capped array
          // instead of appending forever.
          const body = this.entries.map((e) => JSON.stringify(e)).join("\n");
          await this.app.vault.adapter.write(this.path, body + "\n");
        } else {
          await this.app.vault.adapter.append(this.path, JSON.stringify(entry) + "\n");
        }
      } catch (e) {
        console.warn("[Stashpad] import log append failed", e);
      }
    });
  }

  /** 0.637.0 (Convert to secure folder, blind review round 10): drop every
   *  import into `folder` (original file names and the notes' paths, which
   *  carry their titles), on disk too. Loads first, so a rewrite never drops
   *  entries it hadn't read. Resolves once the rewrite has landed. */
  async forgetFolder(folder: string): Promise<number> {
    const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
    if (!f) return 0;
    await this.load();
    const inside = (p: unknown): boolean => typeof p === "string" && (p === f || p.startsWith(`${f}/`));
    const keep = this.entries.filter((e) => !inside(e.folder) && !(e.notePaths ?? []).some(inside) && !inside(e.sourcePath));
    const gone = this.entries.length - keep.length;
    if (!gone) return 0;
    this.entries = keep;
    this.writeChain = this.writeChain.then(async () => {
      try {
        await this.ensureDir();
        const body = this.entries.map((e) => JSON.stringify(e)).join("\n");
        await this.app.vault.adapter.write(this.path, body ? body + "\n" : "");
      } catch (e) {
        console.warn("[Stashpad] import log rewrite failed", (e as Error)?.name ?? "error");
      }
    });
    await this.writeChain;
    return gone;
  }

  private async ensureDir(): Promise<void> {
    if (this.dirOk) return;
    const adapter = this.app.vault.adapter;
    const dir = this.path.slice(0, this.path.lastIndexOf("/"));
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!(await adapter.exists(cur))) await adapter.mkdir(cur);
    }
    this.dirOk = true;
  }
}
