import { App } from "obsidian";
import { inSecureFolder } from "./secure-write-guard";

/** One captured version of a note's BODY (frontmatter excluded). Short keys keep
 *  the JSONL small: t=timestamp(ms), a=authorId, n=authorName, b=body. */
export interface NoteHistoryEntry {
  t: number;
  a: string;
  n: string;
  b: string;
}

export interface DiffRow { type: "same" | "add" | "del"; text: string }
/** Line pairs one comparison table may have (four bytes each). */
const TABLE = 4_000_000;
/** 0.339.0: a line-level diff from `a` (an older version) to `b` (usually the
 *  current note): same / del (in a, not b) / add (in b, not a), for the history
 *  viewer. 0.699.0: what's the same at the start and the end is set aside first,
 *  and a middle too big for a table is cut at the lines that are in each text
 *  once; a full table for two notes of 15,000 lines took 2 GB. */
export function lineDiff(a: string, b: string): DiffRow[] {
  const A = a.split("\n"), B = b.split("\n"), out: DiffRow[] = [];
  const put = (type: DiffRow["type"], from: string[], lo: number, hi: number): void => { for (let k = lo; k < hi; k++) out.push({ type, text: from[k] }); };
  const part = (i: number, n: number, j: number, m: number): void => {
    while (i < n && j < m && A[i] === B[j]) { out.push({ type: "same", text: A[i] }); i++; j++; }
    let tail = 0;
    while (n > i && m > j && A[n - 1] === B[m - 1]) { n--; m--; tail++; }
    const cuts = i < n && j < m && (n - i) * (m - j) > TABLE ? anchors(A, i, n, B, j, m) : null;
    if (i === n || j === m || cuts?.length === 0) { put("del", A, i, n); put("add", B, j, m); }
    else if (cuts) {
      for (const [x, y] of cuts) { part(i, x, j, y); out.push({ type: "same", text: A[x] }); i = x + 1; j = y + 1; }
      part(i, n, j, m);
    } else table(A, i, n, B, j, m, out);
    put("same", A, n, n + tail);
  };
  part(0, A.length, 0, B.length);
  return out;
}
function table(A: string[], i0: number, i1: number, B: string[], j0: number, j1: number, out: DiffRow[]): void {
  const n = i1 - i0, m = j1 - j0, w = m + 1, lcs = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    lcs[i * w + j] = A[i0 + i] === B[j0 + j] ? lcs[(i + 1) * w + j + 1] + 1 : Math.max(lcs[(i + 1) * w + j], lcs[i * w + j + 1]);
  }
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && A[i0 + i] === B[j0 + j]) { out.push({ type: "same", text: A[i0 + i] }); i++; j++; }
    else if (j === m || (i < n && lcs[(i + 1) * w + j] >= lcs[i * w + j + 1])) out.push({ type: "del", text: A[i0 + i++] });
    else out.push({ type: "add", text: B[j0 + j++] });
  }
}
/** Pairs of lines that are in each part exactly once, the most that keep their order. */
function anchors(A: string[], i0: number, i1: number, B: string[], j0: number, j1: number): [number, number][] {
  const once = (L: string[], lo: number, hi: number): Map<string, number> => { const at = new Map<string, number>(); for (let k = lo; k < hi; k++) at.set(L[k], at.has(L[k]) ? -1 : k); return at; };
  const inB = once(B, j0, j1), pairs: [number, number][] = [];
  for (const [line, i] of once(A, i0, i1)) { const j = inB.get(line) ?? -1; if (i >= 0 && j >= 0) pairs.push([i, j]); }
  pairs.sort((x, y) => x[0] - y[0]);
  const ends: number[] = [], prev: number[] = [];   // the longest run of rising j
  pairs.forEach(([, j], k) => {
    let lo = 0, hi = ends.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pairs[ends[mid]][1] < j) lo = mid + 1; else hi = mid; }
    prev[k] = lo ? ends[lo - 1] : -1; ends[lo] = k;
  });
  const out: [number, number][] = [];
  for (let k = ends.length ? ends[ends.length - 1] : -1; k >= 0; k = prev[k]) out.push(pairs[k]);
  return out.reverse();
}
/** 0.699.0: what the window draws of a diff. Of a long one only the changes with
 *  some lines around them, and at most `max` rows: each is three elements. */
export function diffToShow(diff: readonly DiffRow[], max = 3000, whole = 1000, around = 10): { type: DiffRow["type"] | "skip"; text: string }[] {
  if (diff.length <= whole) return [...diff];
  const near = new Uint8Array(diff.length);
  let until = -1;
  for (let k = 0; k < diff.length; k++) { if (diff[k].type !== "same") until = k + around; if (k <= until) near[k] = 1; }
  until = diff.length;
  for (let k = diff.length - 1; k >= 0; k--) { if (diff[k].type !== "same") until = k - around; if (k >= until && until < diff.length) near[k] = 1; }
  const out: { type: DiffRow["type"] | "skip"; text: string }[] = [], lines = (n: number): string => `${n.toLocaleString()} ${n === 1 ? "line" : "lines"}`;
  for (let k = 0; k < diff.length;) {
    if (out.length >= max) { out.push({ type: "skip", text: `… ${lines(diff.length - k)} more, not shown` }); break; }
    if (near[k]) { out.push(diff[k++]); continue; }
    const from = k;
    while (k < diff.length && !near[k]) k++;
    out.push({ type: "skip", text: `… ${lines(k - from)} unchanged` });
  }
  return out;
}

/** Read the stored lines, skipping corrupt ones. */
export function parseHistory(raw: string): NoteHistoryEntry[] {
  const out: NoteHistoryEntry[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line) as NoteHistoryEntry | null;
      if (e && typeof e.t === "number" && typeof e.b === "string") out.push(e);
    } catch { /* skip a corrupt line */ }
  }
  return out;
}

/** 0.699.0: how much text one note's versions may take together. The file is
 *  written whole each time: 40 versions of a 500 KB note were 20 MB a save. */
const MAX_STORED = 5_000_000;
/** The newest `cap` versions, fewer when they're that big, but always two. */
export function keepNewest(es: NoteHistoryEntry[], cap: number, max = MAX_STORED): NoteHistoryEntry[] {
  let from = es.length, size = 0;
  while (from > 0 && es.length - from < Math.max(2, cap)) {
    size += es[from - 1].b.length;
    if (size > max && es.length - from >= 2) break;
    from--;
  }
  return es.slice(from);
}
/** Two stored histories of one note as one: every version once, oldest first, as many as `keepNewest` keeps. */
export function mergeHistory(a: NoteHistoryEntry[], b: NoteHistoryEntry[], cap: number): NoteHistoryEntry[] {
  const seen = new Set<string>(), out: NoteHistoryEntry[] = [];
  for (const e of [...a, ...b]) {
    const k = `${e.t}\0${e.b}`;
    if (!seen.has(k)) { seen.add(k); out.push(e); }
  }
  return keepNewest(out.sort((x, y) => x.t - y.t), cap);
}
/** A text without blank lines before it and white space after it: versions that
 *  differ only in those are one. 0.699.2: the one rule for every place that asks;
 *  with two, a text counted as saved here and as missing in vault-versions.ts. */
const bare = (t: string): string => t.replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd();
export const sameText = (a: string, b: string): boolean => bare(a) === bare(b);
const dirOf = (p: string): string => p.slice(0, p.lastIndexOf("/"));

/** 0.691.1 (review lows): can this id name a file inside the history folder? A
 *  note's `id` is whatever its properties say, also in a note that came by sync or
 *  an import: `../../x` made versions be written, and removed, outside it. Slashes
 *  are fine (an ordinary note goes by its path), going up isn't; nor, for a
 *  Stashpad's note, the folder where deleted notes' versions are. */
export function isHistoryId(id: unknown, inStashpad: boolean): id is string {
  // Windows drops dots and spaces at the end of a name: ".. " is "..".
  if (typeof id !== "string" || !id || /[\\\u0000-\u001f]/.test(id)) return false;
  const parts = id.split("/");
  return !parts.some((s) => /^[. ]*$/.test(s)) && !(inStashpad && /^_trashed[. ]*$/i.test(parts[0]) && parts.length > 1);
}
const historyText = (es: NoteHistoryEntry[]): string => es.map((e) => JSON.stringify(e)).join("\n") + "\n";

/** 0.709.0: where the versions of a note went whose id leads out of their folder
 *  ("../x", written by hand or another app): an older Obsidian followed it, a newer
 *  one refuses. Null outside `folder`, and back among the other notes' versions:
 *  that file isn't this note's. */
export function strayHistoryPath(folder: string, id: string): string | null {
  const top = `${folder}/.stashpad/history`, out: string[] = [];
  for (const seg of `${top}/${id}.jsonl`.split(/[\\/]/)) {
    if (seg === "..") { if (!out.length) return null; out.pop(); } else if (seg && seg !== ".") out.push(seg);
  }
  const p = out.join("/");
  return p.startsWith(`${folder}/`) && !p.startsWith(`${top}/`) ? p : null;
}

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
  /** 0.690.0: `also`, a second id the job touches: it waits for both, and what
   *  comes later for either waits for it. */
  private inTurn<T>(id: string, job: () => Promise<T>, also = id): Promise<T> {
    const ids = [...new Set([id, also])];
    const p = Promise.allSettled(ids.map((x) => this.jobs.get(x))).then(job);
    for (const x of ids) this.jobs.set(x, p);
    const done = (): void => { for (const x of ids) if (this.jobs.get(x) === p) this.jobs.delete(x); };
    p.then(done, done);
    return p;
  }

  // ---- 0.690.0 (RL-11): ordinary notes, outside any Stashpad. Two places for the
  // whole vault, given as the `folder`; the `id` is the note's path (in GONE, what
  // vault-versions.ts calls it). See that module for when things go there.
  static VAULT = "/";
  static GONE = "/gone";
  /** Where they are on disk (chosen at start: vault-versions.ts). */
  vaultDir = ".stashpad/history";
  /** Is a note being locked now, or was one a moment ago? */
  private lockEnded = 0;
  lockRunning(): boolean { return this.locking.size > 0 || Date.now() - this.lockEnded < 3000; }
  /** Everything stored for ordinary notes, by id. */
  async storedInVault(folder: string): Promise<string[]> {
    const top = this.dir(folder), out: string[] = [], walk = async (dir: string): Promise<void> => {
      const l = await this.app.vault.adapter.list(dir);
      for (const p of l.files) if (p.endsWith(".jsonl") && p.slice(p.lastIndexOf("/") + 1).includes(".md")) out.push(p.slice(top.length + 1, -6));
      for (const d of l.folders) await walk(d);
    };
    if (await this.app.vault.adapter.exists(top)) await walk(top);
    return out;
  }
  /** Delete versions for good. False when a file is still there. */
  async forget(folder: string, id: string): Promise<boolean> {
    if (!this.usable(folder, id)) return true;
    return this.inTurn(id, async () => {
      this.lastBody.delete(this.bodyKey(folder, id));
      const p = this.path(folder, id);
      try { if (await this.app.vault.adapter.exists(p)) await this.app.vault.adapter.remove(p); return true; } catch { return false; }
    });
  }
  /** 0.709.0: the files stored under this id, in place and parked. An id that
   *  leads out of the history folder has one at most, and never another note's. */
  private places(folder: string, id: string): string[] {
    if (!/(^|[\\/])\.\.([\\/]|$)/.test(id)) return [this.trashPath(folder, id), this.path(folder, id)];
    const p = strayHistoryPath(folder, id);
    return p ? [p] : [];
  }
  /** Everything stored under it. */
  async everything(folder: string, id: string): Promise<NoteHistoryEntry[]> {
    const out: NoteHistoryEntry[] = [];
    for (const p of this.places(folder, id)) {
      try { if (await this.app.vault.adapter.exists(p)) out.push(...parseHistory(await this.app.vault.adapter.read(p))); } catch { /* unreadable: what there is */ }
    }
    return out;
  }
  /** Is anything stored under it? Yes when the disk can't say. */
  async stores(folder: string, id: string): Promise<boolean> {
    for (const p of this.places(folder, id)) if (await this.app.vault.adapter.exists(p).catch(() => true)) return true;
    return false;
  }
  /** Remove it all for good. False when something is still there. */
  async discard(folder: string, id: string): Promise<boolean> {
    return this.inTurn(id, async () => {
      let gone = true;
      for (const p of this.places(folder, id)) {
        try { if (await this.app.vault.adapter.exists(p)) await this.app.vault.adapter.remove(p); } catch { gone = false; }
      }
      if (gone) this.notSealed.delete(this.bodyKey(folder, id));
      this.lastBody.delete(this.bodyKey(folder, id));
      return gone;
    });
  }
  /** The stored text as it is, or null. */
  async raw(folder: string, id: string): Promise<string | null> {
    if (!this.usable(folder, id)) return null;
    return this.inTurn(id, async () => {
      const p = this.path(folder, id);
      return await this.app.vault.adapter.exists(p) ? this.app.vault.adapter.read(p) : null;
    });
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
    if (folder === NoteHistoryStore.VAULT) return this.vaultDir;
    if (folder === NoteHistoryStore.GONE) return `${this.vaultDir}-deleted`;
    return `${folder.replace(/\/+$/, "")}/.stashpad/history`;
  }
  /** 0.691.1: a note whose id can't name a file has no versions. Every method that
   *  takes an id asks this; `path` and `trashPath` throw as the last word on it. */
  private usable(folder: string, id: string): boolean {
    return isHistoryId(id, folder !== NoteHistoryStore.VAULT && folder !== NoteHistoryStore.GONE);
  }
  private sure(folder: string, id: string): string {
    if (!this.usable(folder, id)) throw new Error("A note's id can't be used as a file name, so it has no version history.");
    return id;
  }
  private path(folder: string, id: string): string {
    return `${this.dir(folder)}/${this.sure(folder, id)}.jsonl`;
  }
  /** 0.355.0: holding area for a trashed note's history — see trashHistory. */
  private trashDir(folder: string): string {
    return `${this.dir(folder)}/_trashed`;
  }
  private trashPath(folder: string, id: string): string {
    return `${this.trashDir(folder)}/${this.sure(folder, id)}.jsonl`;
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
  /** Versions a lock here couldn't take along (removeLocked): not swept, until the
   *  note is back beside them. A later lock, here or elsewhere, is a new one. */
  private notSealed = new Set<string>();
  /** The note's file is in this folder (again): an unlock, a restore, a sync. */
  noteBack(folder: string, id: string): void {
    this.notSealed.delete(this.bodyKey(folder, id));
    this.leftBehind.get(id)?.delete(folder);
    this.lockedIn.get(id)?.delete(folder); // 0.675.0: not locked here any more
  }

  // ---- 0.653.46 (review (p) r5 H1): locking. The versions are plain copies of
  // the note's text, so they go into the locked file with it and leave the disk.
  /** Notes being locked: nothing is written for them until `endLock`. */
  private locking = new Map<string, Map<string, string>>(); // key → path → text taken

  /** The note's versions for a locked file (the parked ones too), or null. A file
   *  that can't be read is found again, and reported, by `removeLocked`. */
  async takeForLock(folder: string, id: string): Promise<string | null> {
    if (!this.usable(folder, id)) return null;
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
    if (!this.usable(folder, id)) return [];
    const took = this.locking.get(this.bodyKey(folder, id)), lockedIn = this.lockedIn.get(id);
    if (lockedIn) lockedIn.add(folder); else this.lockedIn.set(id, new Set([folder]));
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
      if (left.length) this.notSealed.add(this.bodyKey(folder, id)); else this.notSealed.delete(this.bodyKey(folder, id));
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
    if (!this.usable(folder, id)) return;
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
  /** Ids locked on this device this session, with the folders they were locked in. */
  private lockedIn = new Map<string, Set<string>>();
  lockedElsewhere(folder: string, id: string): boolean { const at = this.lockedIn.get(id); return !!at?.size && !at.has(folder); }
  endLock(folder: string, id: string): void { this.lockEnded = Date.now(); this.locking.delete(this.bodyKey(folder, id)); this.missed.delete(this.bodyKey(folder, id)); }

  /** Versions out of a locked file. Returns the file it made, or null when they
   *  were merged into one already there. Throws when they can't be written. */
  async putBack(folder: string, id: string, raw: string): Promise<string | null> {
    this.noteBack(folder, id);
    return this.inTurn(id, async () => {
      const adapter = this.app.vault.adapter, p = this.path(folder, id);
      const there = await adapter.exists(p) ? parseHistory(await adapter.read(p)) : null;
      await this.writeEnsuringDir(dirOf(p), p, there ? historyText(mergeHistory(there, parseHistory(raw), this.cap())) : raw);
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
    if (!folder || !this.usable(folder, id)) return;
    // 0.620.1: history versions are plain copies of the body. A secure
    // folder's history is a later, encrypted feature (design §11).
    if (inSecureFolder(folder)) return;
    // 0.346.0: cheap in-memory guard BEFORE any disk I/O — if this body matches
    // the last one we captured for this note, it's a no-op, so skip read + write.
    // 0.597.2: compare WITHOUT trailing whitespace. An in-app save captures the
    // edited text as typed, and the authorship tracker then captures the same
    // edit as read back from the file, which ends in a newline — so every edit
    // was stored twice, one copy a "\n" longer. Stored text is unchanged.
    const key = this.bodyKey(folder, id);
    const last = this.lastBody.get(key);
    if (last !== undefined && sameText(last, body)) return; // unchanged since last capture
    const at = Date.now();
    await this.inTurn(id, async () => { try {
      if (this.locking.has(key)) return; // 0.653.46: see takeForLock
      const prev = await this.read(folder, id, true);   // 0.690.6: unreadable just now isn't "none": writing would replace them all
      if (prev.length && sameText(prev[prev.length - 1].b, body)) return; // unchanged (read has remembered it)
      const entry: NoteHistoryEntry = { t: at, a: author?.id ?? "", n: author?.name ?? "", b: body };
      const p = this.path(folder, id);
      await this.writeEnsuringDir(dirOf(p), p, historyText(keepNewest([...prev, entry], this.cap())));
      this.remember(key, entry); // 0.346.0: what we just wrote
    } catch { /* history is best-effort */ } });
  }
  /** Keys whose newest version has nobody's name on it. */
  private unsigned = new Set<string>();
  private remember(key: string, last: NoteHistoryEntry): void {
    this.lastBody.set(key, last.b);
    if (last.a || last.n) this.unsigned.delete(key); else this.unsigned.add(key);
  }
  /** 0.707.1: this text is `author`'s edit. Its version can be there already with
   *  nobody's name, saved by a tab that only saw it arrive. Only the newest one,
   *  only when it's this very text, and never over another name. Ask it only for
   *  an edit known to be made here. */
  async sign(folder: string, id: string, body: string, author: { id: string; name: string }): Promise<void> {
    const key = this.bodyKey(folder, id);
    if (!this.unsigned.has(key)) return;
    await this.inTurn(id, async () => { try {
      if (this.locking.has(key)) return;
      const all = await this.read(folder, id, true), last = all[all.length - 1];
      if (!last || last.a || last.n || !sameText(last.b, body)) return;
      const signed = { ...last, a: author.id, n: author.name }, p = this.path(folder, id);
      await this.writeEnsuringDir(dirOf(p), p, historyText([...all.slice(0, -1), signed]));
      this.remember(key, signed);
    } catch { /* history is best-effort */ } });
  }

  /** `sure`: throws when the file is there and can't be read. */
  async read(folder: string, id: string, sure = false): Promise<NoteHistoryEntry[]> {
    if (!this.usable(folder, id)) return [];
    const p = this.path(folder, id);
    try {
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(p))) return [];
      const raw = await adapter.read(p);
      const out = parseHistory(raw);
      // 0.346.0: seed the last-body cache from disk (cheap — we already have it)
      // so a first capture after load can short-circuit without re-reading.
      if (out.length) this.remember(this.bodyKey(folder, id), out[out.length - 1]);
      return out;
    } catch (e) { if (sure) throw e; return []; }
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
    if (!folder || !this.usable(folder, id)) return;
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
    if (!folder || !this.usable(folder, id)) return;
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
    if (!folder || !this.usable(folder, id)) return false;
    return this.inTurn(id, async () => { try {
      if (this.locking.has(this.bodyKey(folder, id))) return false; // the lock has them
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
  async pruneTrashedHistory(folder: string, isBack: (id: string) => boolean, maxAgeDays = 30): Promise<void> {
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
          if (st && typeof st.mtime === "number" && st.mtime < cutoff && !isBack(p.slice(p.lastIndexOf("/") + 1, -6))) await adapter.remove(p);
        } catch { /* skip one */ }
      }
    } catch { /* best-effort */ }
  }

  /** 0.339.0: carry a note's history to a new folder when it moves between
   *  Stashpad folders, so the timeline survives the move. False when something
   *  stayed behind; a lock then tries again (takeForLock). `copy`: a note with the
   *  same id stays in the old folder, and keeps them as well. `toId`: what it's
   *  called there, when that's something else (ordinary notes go by their path). */
  async moveTo(fromFolder: string, toFolder: string, id: string, copy = false, toId = id): Promise<boolean> {
    if (!fromFolder || !toFolder || !this.usable(fromFolder, id) || (fromFolder === toFolder && id === toId) || inSecureFolder(toFolder)) return true; // as in capture
    return this.inTurn(id, async () => { try {
      const adapter = this.app.vault.adapter, plain = fromFolder === NoteHistoryStore.VAULT || fromFolder === NoteHistoryStore.GONE;
      for (const src of plain ? [this.path(fromFolder, id)] : [this.trashPath(fromFolder, id), this.path(fromFolder, id)]) { // 0.653.50: the parked ones too
        if (!(await adapter.exists(src))) continue;
        const raw = await adapter.read(src), dest = this.path(toFolder, toId);
        // Only capitals differ: on most disks that's one file, not two to merge.
        if (src.toLowerCase() === dest.toLowerCase()) { await this.mkdirp(dirOf(dest)); await adapter.rename(src, dest); continue; }
        // 0.653.44 (review (p) r4 M3): versions already there are kept. A note
        // moved away and back, or edited before its history caught up, lost them.
        const there = await adapter.exists(dest) ? parseHistory(await adapter.read(dest)) : [];
        await this.writeEnsuringDir(dirOf(dest), dest, there.length ? historyText(mergeHistory(there, parseHistory(raw), this.cap())) : raw);
        if (!copy) await adapter.remove(src);
      }
      this.lastBody.delete(this.bodyKey(fromFolder, id)); // both reseed on the next read
      this.lastBody.delete(this.bodyKey(toFolder, toId));
      return true;
    } catch { if (!copy && id === toId) this.noteLeft(fromFolder, id); return false; } }, toId);
  }
}
