import { App, TFile } from "obsidian";
import { inSecureFolder } from "./secure-write-guard";

/** One captured version of a note's BODY (frontmatter excluded). Short keys keep
 *  the JSONL small: t=timestamp(ms), a=authorId, n=authorName, b=body. */
export interface NoteHistoryEntry {
  t: number;
  a: string;
  n: string;
  b: string;
}

/** 0.339.0: a compact line-level diff (LCS) from `a` (an older version) to `b`
 *  (usually the current note). Returns rows tagged same / del (in a, not b) /
 *  add (in b, not a) for the history viewer. Bodies are small, so O(n·m) is fine. */
export function lineDiff(a: string, b: string): { type: "same" | "add" | "del"; text: string }[] {
  const A = a.split("\n"), B = b.split("\n");
  const n = A.length, m = B.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = A[i] === B[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  const out: { type: "same" | "add" | "del"; text: string }[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ type: "same", text: A[i] }); i++; j++; }
    else if (lcs[i + 1][j] >= lcs[i][j + 1]) { out.push({ type: "del", text: A[i] }); i++; }
    else { out.push({ type: "add", text: B[j] }); j++; }
  }
  while (i < n) { out.push({ type: "del", text: A[i] }); i++; }
  while (j < m) { out.push({ type: "add", text: B[j] }); j++; }
  return out;
}

/** Read the stored lines, skipping corrupt ones. */
export function parseHistory(raw: string): NoteHistoryEntry[] {
  const out: NoteHistoryEntry[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e.t === "number" && typeof e.b === "string") out.push(e);
    } catch { /* skip a corrupt line */ }
  }
  return out;
}

/** Two stored histories of one note as one: every version once, oldest first, the newest `cap` kept. */
export function mergeHistory(a: NoteHistoryEntry[], b: NoteHistoryEntry[], cap: number): NoteHistoryEntry[] {
  const seen = new Set<string>(), out: NoteHistoryEntry[] = [];
  for (const e of [...a, ...b]) {
    const k = `${e.t}\0${e.b}`;
    if (!seen.has(k)) { seen.add(k); out.push(e); }
  }
  return out.sort((x, y) => x.t - y.t).slice(-Math.max(2, cap));
}
const historyText = (es: NoteHistoryEntry[]): string => es.map((e) => JSON.stringify(e)).join("\n") + "\n";

/** 0.337.0: lightweight per-note version history. Each Stashpad folder keeps its
 *  notes' past bodies in `<folder>/.stashpad/history/<id>.jsonl` (append-style,
 *  capped + deduped), so you can see "what did this note say yesterday", diff a
 *  past version, and restore it. Stored WITH the notes (per folder) so it travels
 *  with a synced/backed-up vault.
 *
 *  This is Stashpad's OWN thorough-individual history; for keystroke-level history
 *  the settings point users to the Edit History community plugin. */
export class NoteHistoryStore {
  constructor(private app: App, private cap: () => number) {}

  /** 0.653.42 (review (p) r3 M1): one job at a time per note id. A note's file
   *  deleted and created again at once (how a rename on another computer
   *  arrives) looked for the parked history before it had been parked. */
  private jobs = new Map<string, Promise<unknown>>();
  private inTurn<T>(id: string, job: () => Promise<T>): Promise<T> {
    const p = (this.jobs.get(id) ?? Promise.resolve()).then(job, job);
    this.jobs.set(id, p);
    const done = (): void => { if (this.jobs.get(id) === p) this.jobs.delete(id); };
    p.then(done, done);
    return p;
  }

  /** How long a deleted note's history stays put, in case the note comes straight back. */
  static TRASH_DELAY_MS = 5000;
  private trashTimers = new Map<string, number>();
  /** Park the history of a note whose file was deleted, unless by then the
   *  folder has the note again (`isBack`). Several tabs may each ask. */
  trashSoon(folder: string, id: string, isBack: () => boolean): void {
    const key = this.bodyKey(folder, id), old = this.trashTimers.get(key);
    if (old !== undefined) window.clearTimeout(old);
    this.trashTimers.set(key, window.setTimeout(() => {
      this.trashTimers.delete(key);
      if (!isBack()) void this.trashHistory(folder, id);
    }, NoteHistoryStore.TRASH_DELAY_MS));
  }
  /** On unload. A history left in place is still found if the note comes back. */
  cancelPending(): void {
    for (const t of this.trashTimers.values()) window.clearTimeout(t);
    this.trashTimers.clear();
  }

  /** 0.346.0: in-memory cache of the LAST captured body per `<folder>\0<id>`.
   *  capture() consults this BEFORE touching disk: an unchanged body is a no-op,
   *  so we skip both the read AND the write, removing the redundant disk read that
   *  otherwise ran on every capture attempt (the "silent I/O" concern). It only
   *  ever suppresses writes that would be exact repeats, so it can't drop a
   *  distinct version; a cold cache just falls through to the existing disk check. */
  private lastBody = new Map<string, string>();
  private bodyKey(folder: string, id: string): string {
    return `${folder}\0${id}`;
  }

  private dir(folder: string): string {
    return `${folder.replace(/\/+$/, "")}/.stashpad/history`;
  }
  private path(folder: string, id: string): string {
    return `${this.dir(folder)}/${id}.jsonl`;
  }
  /** 0.355.0: holding area for a trashed note's history — see trashHistory. */
  private trashDir(folder: string): string {
    return `${this.dir(folder)}/_trashed`;
  }
  private trashPath(folder: string, id: string): string {
    return `${this.trashDir(folder)}/${id}.jsonl`;
  }

  /** Folders a note's file went from this session, per id. */
  private leftBehind = new Map<string, Set<string>>();
  noteLeft(folder: string, id: string): void {
    const at = this.leftBehind.get(id);
    if (at) at.add(folder); else this.leftBehind.set(id, new Set([folder]));
  }
  /** Is the note's file in the folder, by the disk? The vault's own list can be
   *  minutes old on a shared drive. Null when that can't be read. */
  private async noteOnDisk(folder: string, id: string): Promise<boolean | null> {
    try { return (await this.app.vault.adapter.list(folder)).files.some((p) => p.endsWith(`-${id}.md`)); } catch { return null; }
  }
  /** Asked before a lock: names (noteLeft) the folders with versions of a note
   *  that moved while Obsidian was closed (HistorySweep.beforeLock). */
  beforeLock: ((id: string) => Promise<void>) | null = null;
  /** Per note being locked: folders whose versions couldn't be brought over. */
  private missed = new Map<string, string[]>();
  /** Versions a lock here couldn't take along (removeLocked): never swept. */
  private notSealed = new Set<string>();

  // ---- 0.653.46 (review (p) r5 H1): locking. The versions are plain copies of
  // the note's text, so they go into the locked file with it and leave the disk.
  /** Notes being locked: nothing is written for them until `endLock`. */
  private locking = new Map<string, Map<string, string>>(); // key → path → text taken

  /** The note's versions for a locked file (the parked ones too), or null. A file
   *  that can't be read is found again, and reported, by `removeLocked`. */
  async takeForLock(folder: string, id: string): Promise<string | null> {
    // 0.653.50 (review (p) r7 M1): the versions still in a folder the note left
    // (a move on another device arrives as a delete and a create) belong in it too.
    const key = this.bodyKey(folder, id), took = new Map<string, string>(), missed: string[] = [];
    try { await this.beforeLock?.(id); } catch { /* what it named so far */ }
    for (const from of [...this.leftBehind.get(id) ?? []]) {
      if (from === folder) continue;
      const there = await this.noteOnDisk(from, id);
      if (there === null || (!there && !(await this.moveTo(from, folder, id)))) missed.push(from);
    }
    this.missed.set(key, missed);
    this.locking.set(key, took);
    return this.inTurn(id, async () => {
      const adapter = this.app.vault.adapter;
      for (const p of [this.trashPath(folder, id), this.path(folder, id)]) {
        try { if (await adapter.exists(p)) took.set(p, await adapter.read(p)); } catch { /* see above */ }
      }
      const texts = [...took.values()];
      if (texts.length < 2) return texts[0] ?? null;
      return historyText(mergeHistory(parseHistory(texts[0]), parseHistory(texts[1]), this.cap()));
    });
  }
  /** The note's plain file is gone: remove its versions as well, for good. Returns
   *  the files still there (not readable, or changed since they were taken). */
  async removeLocked(folder: string, id: string): Promise<string[]> {
    const took = this.locking.get(this.bodyKey(folder, id));
    return this.inTurn(id, async () => {
      const adapter = this.app.vault.adapter, left: string[] = [];
      for (const p of [this.trashPath(folder, id), this.path(folder, id)]) {
        try {
          if (!(await adapter.exists(p))) continue;
          if (took?.has(p) && await adapter.read(p) === took.get(p)) { await adapter.remove(p); continue; }
        } catch { /* left */ }
        left.push(p);
      }
      this.lastBody.delete(this.bodyKey(folder, id));
      if (left.length) this.notSealed.add(this.bodyKey(folder, id));
      // 0.653.52 (review (p) r8 L1): the ones that couldn't be brought over too.
      for (const from of this.missed.get(this.bodyKey(folder, id)) ?? []) {
        const still: string[] = [];
        for (const p of [this.trashPath(from, id), this.path(from, id)]) {
          try { if (await adapter.exists(p)) still.push(p); } catch { still.push(p); }
        }
        if (still.length) this.notSealed.add(this.bodyKey(from, id));
        left.push(...still);
      }
      return left;
    });
  }
  /** 0.653.48: the note is in a locked file made elsewhere (history-sweep.ts). */
  async purge(folder: string, id: string): Promise<void> {
    await this.inTurn(id, async () => {
      const key = this.bodyKey(folder, id);
      if (this.locking.has(key) || this.notSealed.has(key) || await this.noteOnDisk(folder, id) !== false) return;
      for (const p of [this.trashPath(folder, id), this.path(folder, id)]) {
        try { if (await this.app.vault.adapter.exists(p)) await this.app.vault.adapter.remove(p); } catch { /* next start tries again */ }
      }
      this.lastBody.delete(this.bodyKey(folder, id));
    });
  }
  /** The note ids with versions stored in a folder: in place, and parked. */
  async stored(folder: string): Promise<{ live: string[]; parked: string[] }> {
    const ids = async (dir: string): Promise<string[]> => {
      try {
        if (!(await this.app.vault.adapter.exists(dir))) return [];
        return (await this.app.vault.adapter.list(dir)).files.filter((p) => p.endsWith(".jsonl")).map((p) => p.slice(p.lastIndexOf("/") + 1, -6));
      } catch { return []; }
    };
    const live = await ids(this.dir(folder));
    return { live, parked: await ids(this.trashDir(folder)) };
  }
  endLock(folder: string, id: string): void { this.locking.delete(this.bodyKey(folder, id)); this.missed.delete(this.bodyKey(folder, id)); }

  /** Versions out of a locked file. Returns the file it made, or null when they
   *  were merged into one already there. Throws when they can't be written. */
  async putBack(folder: string, id: string, raw: string): Promise<string | null> {
    return this.inTurn(id, async () => {
      const adapter = this.app.vault.adapter, p = this.path(folder, id);
      const there = await adapter.exists(p) ? parseHistory(await adapter.read(p)) : null;
      await this.writeEnsuringDir(this.dir(folder), p, there ? historyText(mergeHistory(there, parseHistory(raw), this.cap())) : raw);
      this.lastBody.delete(this.bodyKey(folder, id));
      return there ? null : p;
    });
  }

  // (0.489.0: the old `ensureDir(folder)` wrapper is gone — every writer now goes
  // through `writeEnsuringDir`, which ensures the directory AND recovers from a
  // stale memo. A bare "ensure then write" is the shape that lost a version.)

  /** 0.489.0 (perf): directories this store has already created or confirmed this
   *  session. `mkdirp` ran its full `exists`-then-`mkdir` ladder on EVERY capture —
   *  measured at 3 adapter ops per note create, for a directory chain that cannot
   *  have gone away since the last note a moment earlier. Free on an SSD; at the
   *  300-600ms/op measured on the user's network share, ~1-2s of dead time per note.
   *
   *  Same shape as `StashpadLog`'s existing `dirOk` flag (log.ts) — that store
   *  already solved this; the pattern is copied rather than invented, widened to a
   *  Set because this one writes into several directories (per-folder history plus
   *  each folder's `_trashed`).
   *
   *  A stale entry is NOT harmless, and the first version of this memo got it wrong:
   *  if the history directory is deleted underneath us, skipping the `mkdir` makes
   *  `adapter.write` fail into `capture`'s best-effort catch and the version is
   *  SILENTLY LOST. A live test proved it (delete the dir, capture, no file). Obsidian
   *  fires no vault events for dotfolders — the same reason `.stashkey` needs a walk —
   *  so the memo cannot be invalidated reactively. Every write therefore goes through
   *  `writeEnsuringDir`, which on failure drops the memo, re-creates the chain and
   *  retries once. That makes the memo genuinely self-correcting: the fast path costs
   *  nothing, and the slow path is only ever taken when something really did vanish.
   *  Nothing about WHAT gets written changes. */
  private ensuredDirs = new Set<string>();

  /** Write into a directory this store owns, ensuring the directory first and
   *  RECOVERING if the memo turned out to be stale. Retries exactly once — a second
   *  failure is a real error (permissions, full disk, read-only share) and is
   *  rethrown so the caller's own error handling decides, rather than being hidden
   *  behind an infinite retry. */
  private async writeEnsuringDir(dir: string, path: string, data: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    await this.mkdirp(dir);
    try {
      await adapter.write(path, data);
      return;
    } catch (first) {
      // The directory we believed in is gone. Forget it (and its descendants, since
      // a parent delete takes them too), rebuild, and try again.
      for (const d of [...this.ensuredDirs]) {
        if (d === dir || d.startsWith(`${dir}/`) || dir.startsWith(`${d}/`)) this.ensuredDirs.delete(d);
      }
      await this.mkdirp(dir);
      try {
        await adapter.write(path, data);
      } catch {
        throw first;
      }
    }
  }

  /** 0.355.0: mkdir -p for an arbitrary vault-relative directory path. */
  private async mkdirp(dir: string): Promise<void> {
    if (this.ensuredDirs.has(dir)) return;
    const adapter = this.app.vault.adapter;
    const parts = dir.split("/");
    // 0.541.1: only `.stashpad/…` and below may be created. Everything above it
    // is the Stashpad folder itself (and its parents); if that is gone the
    // folder was deleted or renamed, and recreating it here is how an empty
    // copy kept reappearing under the old name.
    const own = parts.indexOf(".stashpad");
    let cur = "";
    for (const [i, p] of parts.entries()) {
      cur = cur ? `${cur}/${p}` : p;
      if (own > 0 && i < own) {
        if (!this.ensuredDirs.has(cur) && !(await adapter.exists(cur))) throw new Error(`Stashpad folder is gone: ${cur}`);
        this.ensuredDirs.add(cur);
        continue;
      }
      try { if (!(await adapter.exists(cur))) await adapter.mkdir(cur); } catch { /* concurrent create */ }
      // Remember each ANCESTOR too, so ensuring `<f>/.stashpad/history/_trashed`
      // after `<f>/.stashpad/history` costs one step rather than the whole ladder.
      this.ensuredDirs.add(cur);
    }
  }

  /** Append a version if the body actually changed since the last one. Prunes to
   *  the cap. Best-effort — a failure never blocks the edit that triggered it. */
  async capture(folder: string, id: string, body: string, author: { id: string; name: string } | null): Promise<void> {
    if (!folder || !id) return;
    // 0.620.1: history versions are plain copies of the body. A secure
    // folder's history is a later, encrypted feature (design §11).
    if (inSecureFolder(folder)) return;
    // 0.346.0: cheap in-memory guard BEFORE any disk I/O — if this body matches
    // the last one we captured for this note, it's a no-op, so skip read + write.
    // 0.597.2: compare WITHOUT trailing whitespace. An in-app save captures the
    // edited text as typed, and the authorship tracker then captures the same
    // edit as read back from the file, which ends in a newline — so every edit
    // was stored twice, one copy a "\n" longer. Stored text is unchanged.
    const same = (a: string | undefined, b: string) => a !== undefined && a.replace(/\s+$/, "") === b.replace(/\s+$/, "");
    const key = this.bodyKey(folder, id);
    if (same(this.lastBody.get(key), body)) return; // unchanged since last capture
    const at = Date.now();
    await this.inTurn(id, async () => { try {
      if (this.locking.has(key)) return; // 0.653.46: see takeForLock
      const prev = await this.read(folder, id);
      if (prev.length && same(prev[prev.length - 1].b, body)) { this.lastBody.set(key, body); return; } // unchanged
      const entry: NoteHistoryEntry = { t: at, a: author?.id ?? "", n: author?.name ?? "", b: body };
      let next = [...prev, entry];
      const cap = Math.max(2, this.cap());
      if (next.length > cap) next = next.slice(next.length - cap);
      await this.writeEnsuringDir(this.dir(folder), this.path(folder, id), historyText(next));
      this.lastBody.set(key, body); // 0.346.0: remember what we just wrote
    } catch { /* history is best-effort */ } });
  }

  async read(folder: string, id: string): Promise<NoteHistoryEntry[]> {
    const p = this.path(folder, id);
    try {
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(p))) return [];
      const raw = await adapter.read(p);
      const out = parseHistory(raw);
      // 0.346.0: seed the last-body cache from disk (cheap — we already have it)
      // so a first capture after load can short-circuit without re-reading.
      if (out.length) this.lastBody.set(this.bodyKey(folder, id), out[out.length - 1].b);
      return out;
    } catch { return []; }
  }

  /** 0.351.0: the LAST recorded save for a note — author + time only — backing
   *  the folder "who last saved each note" overview. Reads the (small) jsonl and
   *  returns the newest entry's author/time; null when there's no history yet so
   *  the caller can fall back to the note's `author`/`modified` frontmatter. Bodies
   *  are parsed but not otherwise used, so this stays cheap even across a folder. */
  async lastSaved(folder: string, id: string): Promise<{ authorId: string; authorName: string; t: number } | null> {
    if (!folder || !id) return null;
    const entries = await this.read(folder, id);
    if (!entries.length) return null;
    // Append order is chronological, but pick the max `t` so an out-of-order or
    // clock-skewed line can't report a stale "last saved".
    let best = entries[0];
    for (const e of entries) if (e.t > best.t) best = e;
    return { authorId: best.a ?? "", authorName: best.n ?? "", t: best.t };
  }

  /** 0.339.0: delete a note's history file (call when the note is trashed). */
  async clear(folder: string, id: string): Promise<void> {
    if (!folder || !id) return;
    try {
      const p = this.path(folder, id);
      if (await this.app.vault.adapter.exists(p)) await this.app.vault.adapter.remove(p);
      this.lastBody.delete(this.bodyKey(folder, id)); // 0.346.0: drop stale cache
    } catch { /* best-effort */ }
  }

  /** 0.355.0: move a note's history into the folder's `_trashed` holding area
   *  instead of hard-deleting it, so restoring the note from the OS trash can
   *  re-attach its timeline (see restoreHistory). A copy already there for the
   *  same id is merged, not replaced (0.653.42). No-op when there's no active file.
   *  Best-effort — never blocks the delete that triggered it. */
  async trashHistory(folder: string, id: string): Promise<void> {
    if (!folder || !id) return;
    await this.inTurn(id, async () => { try {
      if (this.locking.has(this.bodyKey(folder, id))) return;
      const src = this.path(folder, id);
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(src))) return;              // nothing to trash
      const raw = await adapter.read(src);
      const dest = this.trashPath(folder, id);
      // mkdirp FIRST so the `exists(dest)` below can't be answered by a missing
      // parent, then write through the recovering helper (see `ensuredDirs`).
      await this.mkdirp(this.trashDir(folder));
      const kept = await adapter.exists(dest) ? parseHistory(await adapter.read(dest)) : [];
      await this.writeEnsuringDir(this.trashDir(folder), dest, kept.length ? historyText(mergeHistory(kept, parseHistory(raw), this.cap())) : raw);
      await adapter.remove(src);
      this.lastBody.delete(this.bodyKey(folder, id));         // active is gone
    } catch { /* best-effort */ } });
  }

  /** 0.355.0: re-attach a trashed note's history when the note reappears (e.g.
   *  restored from the OS trash / re-synced). Moves `_trashed/<id>.jsonl` back
   *  to the active path when a trashed copy exists; live history already there is
   *  merged with it, never replaced (0.653.42). Returns whether it restored. */
  async restoreHistory(folder: string, id: string): Promise<boolean> {
    if (!folder || !id) return false;
    return this.inTurn(id, async () => { try {
      const adapter = this.app.vault.adapter;
      const trashed = this.trashPath(folder, id);
      if (!(await adapter.exists(trashed))) return false;     // nothing to restore
      const active = this.path(folder, id);
      const live = await adapter.exists(active) ? parseHistory(await adapter.read(active)) : [];
      const raw = await adapter.read(trashed);
      await this.writeEnsuringDir(this.dir(folder), active, live.length ? historyText(mergeHistory(parseHistory(raw), live, this.cap())) : raw);
      await adapter.remove(trashed);
      this.lastBody.delete(this.bodyKey(folder, id));         // reseed lazily on next read
      return true;
    } catch { return false; } });
  }

  /** 0.355.0: drop `_trashed/*.jsonl` older than `maxAgeDays` (by file mtime),
   *  so the holding area can't grow without bound. Best-effort; called
   *  opportunistically (once on layout-ready). */
  async pruneTrashedHistory(folder: string, maxAgeDays = 30): Promise<void> {
    if (!folder) return;
    try {
      const adapter = this.app.vault.adapter;
      const dir = this.trashDir(folder);
      if (!(await adapter.exists(dir))) return;
      const listing = await adapter.list(dir);
      const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
      for (const p of listing.files) {
        if (!p.endsWith(".jsonl")) continue;
        try {
          const st = await adapter.stat(p);
          if (st && typeof st.mtime === "number" && st.mtime < cutoff) await adapter.remove(p);
        } catch { /* skip one */ }
      }
    } catch { /* best-effort */ }
  }

  /** 0.339.0: carry a note's history to a new folder when it moves between
   *  Stashpad folders, so the timeline survives the move. False when something
   *  stayed behind; a lock then tries again (takeForLock). */
  async moveTo(fromFolder: string, toFolder: string, id: string): Promise<boolean> {
    if (!fromFolder || !toFolder || !id || fromFolder === toFolder || inSecureFolder(toFolder)) return true; // as in capture
    return this.inTurn(id, async () => { try {
      for (const src of [this.trashPath(fromFolder, id), this.path(fromFolder, id)]) { // 0.653.50: the parked ones too
        if (!(await this.app.vault.adapter.exists(src))) continue;
        const raw = await this.app.vault.adapter.read(src), dest = this.path(toFolder, id);
        // 0.653.44 (review (p) r4 M3): versions already there are kept. A note
        // moved away and back, or edited before its history caught up, lost them.
        const there = await this.app.vault.adapter.exists(dest) ? parseHistory(await this.app.vault.adapter.read(dest)) : [];
        await this.writeEnsuringDir(this.dir(toFolder), dest, there.length ? historyText(mergeHistory(there, parseHistory(raw), this.cap())) : raw);
        await this.app.vault.adapter.remove(src);
      }
      this.lastBody.delete(this.bodyKey(fromFolder, id)); // both reseed on the next read
      this.lastBody.delete(this.bodyKey(toFolder, id));
      return true;
    } catch { this.noteLeft(fromFolder, id); return false; } });
  }

  /** History for a file, resolving its id + folder from the cache. */
  async readForFile(app: App, file: TFile): Promise<NoteHistoryEntry[]> {
    const id = (app.metadataCache.getFileCache(file)?.frontmatter as { id?: unknown } | undefined)?.id;
    const folder = file.parent?.path ?? "";
    if (typeof id !== "string" || !id) return [];
    return this.read(folder, id);
  }
}
