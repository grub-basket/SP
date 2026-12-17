import type { App } from "obsidian";
import { OwedFolders } from "./owed-folders";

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

/** Is the import about the folder `f` (its notes went there, or it came from there)? */
function about(e: ImportLogEntry, f: string): boolean {
  const inside = (p: unknown): boolean => typeof p === "string" && (p === f || p.startsWith(`${f}/`));
  return inside(e.folder) || (e.notePaths ?? []).some(inside) || inside(e.sourcePath);
}

/** 0.79.3: append-only import history, persisted as `import-log.jsonl` in
 *  the plugin private dir (next to log.jsonl / authors.json). Backs the
 *  de-dupe prompt ("this looks like a file you imported before") and a
 *  user-facing viewer so you can see / reference what you've imported. */
export class ImportLog {
  private readonly path: string;
  private entries: ImportLogEntry[] = [];
  /** 0.711.0, as in the link log: the read in flight, or the one that finished;
   *  null when there was none or it failed. */
  private loading: Promise<void> | null = null;
  /** The file's history is in `entries`. Until then a rewrite would drop it. */
  private ready = false;
  /** The file doesn't hold what `entries` does: the next write (or load) does it. */
  private rewriteOwed = false;
  /** 0.712.2: the names locks took out before the file was read, still to go from it. */
  private nameless: ((e: ImportLogEntry) => ImportLogEntry)[] = [];
  /** Folders to forget that the file may still name. */
  private owed: OwedFolders;
  private dirOk = false;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private app: App, baseDir: string) {
    this.path = `${baseDir.replace(/\/+$/, "")}/import-log.jsonl`;
    this.owed = new OwedFolders(app, "stashpad-import-log-owed");
  }

  getPath(): string { return this.path; }

  /** Resolves once the file is read. A read that fails is tried again next time
   *  (0.711.0: it counted as an empty history for the rest of the session). */
  load(): Promise<void> {
    if (this.ready && this.rewriteOwed) this.queueWrite("rewrite");
    return this.loading ??= this.read();
  }

  private async read(): Promise<void> {
    await this.writeChain;
    let raw = "";
    try {
      const adapter = this.app.vault.adapter;
      if (await adapter.exists(this.path)) raw = await adapter.read(this.path);
    } catch (e) {
      console.warn("[Stashpad] import log load failed", e);
      this.loading = null;
      return;
    }
    // Anything logged meanwhile is newer, and may be in the file already.
    const since = new Set(this.entries.map((e) => JSON.stringify(e))), before: ImportLogEntry[] = [];
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim() || since.has(line)) continue;
      try { const e = JSON.parse(line) as ImportLogEntry; if (e) before.push(e); } catch { /* skip bad line */ }
    }
    const owed = this.owed.now();
    const kept = before.filter((e) => ![...owed].some(([f, at]) => about(e, f) && !(Date.parse(e.ts) > Date.parse(at))));
    const read = kept.map((e) => this.nameless.reduce((x, f) => f(x), e));
    this.nameless = [];
    if (kept.length !== before.length || read.some((e, i) => e !== kept[i])) this.rewriteOwed = true;
    this.entries = [...read, ...this.entries];
    this.ready = true;
    if (this.rewriteOwed) this.queueWrite("rewrite");
    else this.owed.paid(owed);
  }

  /** Is there a folder the file may still name, from an earlier try? */
  owes(): boolean { return this.owed.any(); }

  /** Newest-first snapshot. */
  recent(): ImportLogEntry[] {
    return [...this.entries].reverse();
  }

  /** A prior import with the same name AND size (the heuristic for "you
   *  probably already imported this"). Size match avoids flagging two
   *  genuinely different files that happen to share a name. */
  findDuplicate(name: string, size: number | null, folder?: string): ImportLogEntry | null {
    // 0.660.0 (review lows L170, L331): both sizes have to be known. An entry
    // without one (a dropped folder) matched any file of that name, and
    // "Replace" then trashed every note that folder had brought in.
    if (size == null) return null;
    // Phase 2 review (n) round 1: with a folder, only an import INTO that
    // folder counts. "Replace existing" trashes the match's notes, and a
    // same-named file imported into another Stashpad folder is not this one.
    const want = folder?.replace(/\/+$/, "");
    for (let i = this.entries.length - 1; i >= 0; i--) {
      const e = this.entries[i];
      if (want !== undefined && (e.folder ?? "").replace(/\/+$/, "") !== want) continue;
      if (e.kind !== "folder" && e.originalName === name && e.size === size) return e;
    }
    return null;
  }

  /** Cap so a heavy drop-folder auto-import user can't grow the in-memory
   *  array (and the on-disk jsonl, re-read whole on startup) without bound.
   *  Newest entries win. 0.140.4 (review). */
  private static readonly MAX_ENTRIES = 5000;

  append(entry: ImportLogEntry): void {
    this.entries.push(entry);
    const overflow = this.ready && this.entries.length > ImportLog.MAX_ENTRIES;
    if (overflow) this.entries = this.entries.slice(-ImportLog.MAX_ENTRIES);
    // Overflowing, the whole trimmed log is written, so the file tracks the
    // capped array instead of appending forever.
    this.queueWrite(overflow ? "rewrite" : entry);
  }

  private queueWrite(what: ImportLogEntry | "rewrite"): void {
    if (what === "rewrite" && !this.ready) { this.rewriteOwed = true; return; }
    this.writeChain = this.writeChain.then(async () => {
      const all = what === "rewrite" || (this.ready && this.rewriteOwed);
      try {
        await this.ensureDir();
        if (all) {
          const owed = this.owed.now();
          const body = this.entries.map((e) => JSON.stringify(e)).join("\n");
          await this.app.vault.adapter.write(this.path, body ? body + "\n" : "");
          this.rewriteOwed = false;
          this.owed.paid(owed);
        } else {
          await this.app.vault.adapter.append(this.path, JSON.stringify(what) + "\n");
        }
      } catch (e) {
        console.warn("[Stashpad] import log write failed", (e as Error)?.name ?? "error");
        if (all) this.rewriteOwed = true;
      }
    });
  }

  /** 0.637.0 (Convert to secure folder, blind review round 10): drop every
   *  import into `folder` (original file names and the notes' paths, which
   *  carry their titles), on disk too. Resolves once the file no longer has them.
   *  0.711.0: rejects when it couldn't be read or saved (that went unsaid, and they
   *  stayed for good); the next good read or write does it, after a restart too. */
  async forgetFolder(folder: string): Promise<void> {
    const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
    if (!f) return;
    const owed = this.owed.add(f), keep = this.entries.filter((e) => !about(e, f));
    if (keep.length !== this.entries.length) { this.entries = keep; this.queueWrite("rewrite"); }
    await this.writeChain;
    await this.load(); // takes what is owed out of what it reads, and tries again what failed
    await this.writeChain;
    if (!this.ready || this.rewriteOwed) throw new Error("the import log couldn't be read or saved");
    this.owed.paid(owed);
  }

  /** 0.712.2: notes were locked: their imports stay, without the names (`change`
   *  returns the same object where there is nothing to take out). Rejects as
   *  forgetFolder does; only this session knows what is still to go then. */
  async forgetNames(change: (e: ImportLogEntry) => ImportLogEntry): Promise<void> {
    if (!this.ready) this.nameless.push(change);
    const next = this.entries.map(change);
    if (next.some((e, i) => e !== this.entries[i])) { this.entries = next; this.queueWrite("rewrite"); }
    await this.writeChain;
    await this.load();
    await this.writeChain;
    if (!this.ready || this.rewriteOwed) throw new Error("the import log couldn't be read or saved");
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
