import type { App } from "obsidian";
import { fnv1a } from "./folder-keystore";
import { ROOT_ID, STASHPAD_SIDECAR_FILES } from "./types";
import { inSecureFolder } from "./secure-write-guard";

/** 0.206.0: per-folder structure snapshot — a recovery sidecar.
 *
 *  WHY THIS EXISTS. A Stashpad note's place in the tree lives in its own
 *  frontmatter (`id` / `parent` / `created`). That's the right primary store —
 *  file-over-app, readable in ten years — but it has one failure mode: lose a
 *  note's frontmatter (a bad merge, an errant Find-and-Replace, a plugin that
 *  rewrites YAML, a sync conflict) and the note becomes an anonymous orphan.
 *  Its own recovery data went with the thing that broke.
 *
 *  `parentLink` / `children` were the first answer, but they're written INTO
 *  every note — so they die with it, they cost a write per affected note on
 *  every move (the dominant per-move cost on a network share, which is why
 *  they're toggleable), and they go stale.
 *
 *  This is the cheap complement: ONE file per folder holding the whole shape.
 *  A move rewrites one file instead of N notes, it survives a note losing its
 *  frontmatter entirely, and — the important part — it's keyed so a note can be
 *  found again by **path**, which is all that's left when the frontmatter is
 *  gone. `plugin.repairFolderFromSnapshot()` is the consumer.
 *
 *  Deliberately NOT the source of truth: if this file is missing, corrupt or
 *  stale, nothing breaks — the tree is still built from frontmatter, exactly as
 *  before. It's a photocopy, not the original. Same contract as the render
 *  cache: worst case it's useless, never harmful.
 *
 *  ── THE HAZARD THIS IS BUILT AROUND ──────────────────────────────────────
 *  A naive mirror of "the tree right now" DESTROYS ITSELF at the exact moment
 *  it's needed. Wipe a note's frontmatter → the metadata cache fires → the tree
 *  drops the note → the snapshot rewrites without it. The photocopy now records
 *  the damage, and the good copy is gone.
 *
 *  Two rules prevent that, and they're the whole reason this file is more than
 *  a `JSON.stringify(tree)`:
 *
 *  1. RETENTION — an entry is only dropped when its FILE IS ACTUALLY GONE from
 *     disk. A note that vanishes from the tree while its file still exists
 *     hasn't been deleted; it's been *damaged*, and its last-known position is
 *     precisely what recovery needs. Those entries are kept (and marked
 *     `missing`). File deleted → real deletion → pruned.
 *  2. GENERATION — the previous snapshot is rotated to `.prev.json` before each
 *     write, so even a bug in rule 1 still leaves one intact copy behind.
 *  ─────────────────────────────────────────────────────────────────────────
 *
 *  Dotfile (like `.stashpad-order.json`) so it stays out of the note list and
 *  out of Obsidian's file index; read/written through `vault.adapter`. */

const SNAPSHOT_FILE = STASHPAD_SIDECAR_FILES[2]; // see types.ts
/** One rotated generation, in case a bug ever defeats the retention rule. */
const PREV_FILE = STASHPAD_SIDECAR_FILES[3];
/** Bump when the shape changes incompatibly; a mismatch is discarded. */
const SCHEMA = 1;

export interface StructureEntry {
  /** Parent note id, or null for a top-level note. */
  parent: string | null;
  /** Vault path at the time of the snapshot — the key for recovering a note
   *  whose frontmatter (and therefore its id) is gone. */
  path: string;
  /** ISO created stamp, so a wiped note can be restored to its sort position. */
  created?: string;
  /** First line of the body, to identify a note by eye in the JSON. */
  title?: string;
  /** Set when the note left the tree but its file is still on disk — i.e. it
   *  looks damaged rather than deleted. ISO stamp of when we first noticed. */
  missing?: string;
}

export interface StructureSnapshot {
  schema: number;
  folder: string;
  updated: string;
  notes: Record<string, StructureEntry>;
}

/** Where the file of an entry is when the recovery file was copied with its folder:
 *  `from` is the folder it was written for, `to` the one it's in. */
export function pathInCopy(path: string, from: unknown, to: string): string {
  return typeof from === "string" && from && path.startsWith(`${from}/`) ? `${to}${path.slice(from.length)}` : `${to}/${path.slice(path.lastIndexOf("/") + 1)}`;
}

export class StructureSnapshotStore {
  private timers = new Map<string, number>();
  /** 0.294.0 (perf): pending holds a BUILDER, not a built snapshot. The caller
   *  used to walk the whole tree and allocate a ~400-entry Record before every
   *  schedule() call — so a burst of 20 metadata events built the object 20
   *  times and threw 19 away. The thunk is evaluated in flush(), which is also
   *  exactly when we want it: the write then reflects the FINAL tree state
   *  rather than the state at the first event of the burst. */
  private pending = new Map<string, () => Record<string, StructureEntry>>();
  private writeChain: Promise<void> = Promise.resolve();
  /** Debounce: structure changes arrive in bursts (a drag, a multi-move, an
   *  import). One write per quiet period, not one per mutation. */
  private static SAVE_DEBOUNCE_MS = 4000;

  /** Recovery files that couldn't be read as JSON, until the next look: which content
   *  (no text of it), and when. */
  private unreadable = new Map<string, { mark: string; at: number }>();
  /** A sync service may still be writing it: it's given this long at least. */
  private static LOOK_AGAIN_MS = 3000;

  constructor(private app: App) {}

  private pathFor(folder: string): string {
    return `${folder.replace(/\/+$/, "")}/${SNAPSHOT_FILE}`;
  }

  /** Read a folder's snapshot. Null when absent/unreadable/wrong schema —
   *  callers must treat every one of those as "no snapshot", never an error. */
  async load(folder: string): Promise<StructureSnapshot | null> {
    return (await this.readLive(folder)).parsed;
  }

  /** 0.491.0 (perf): ONE read of the live snapshot, returning both the raw bytes and
   *  the parsed value.
   *
   *  A flush has two consumers for the very same file: `mergeWithPrevious` needs it
   *  PARSED (for the retention set) and the rotation needs it RAW (to copy verbatim
   *  into `.prev.json`). Each used to do its own `exists` + `read`, so every snapshot
   *  write cost 6 adapter ops where 4 do — measured, and on a network share at
   *  300-600ms/op that is ~0.6-1.2s of pure duplication per write.
   *
   *  This is NOT a cache: nothing is retained across operations, so there is no
   *  staleness window to reason about. It is strictly more correct than reading
   *  twice — the old code could read different bytes for the merge and the rotation
   *  if the file changed in between (a sync landing mid-flush), and then rotate a
   *  generation that did not match what the merge was based on.
   *
   *  Contract, unchanged from the old `load()`: `parsed` is null for absent AND for
   *  unreadable/wrong-schema alike. `raw` distinguishes them — null means the file is
   *  genuinely absent, a string means it exists but did not parse, which is what the
   *  rotation needs in order to refuse to rotate garbage. */
  private async readLive(folder: string): Promise<{ raw: string | null; parsed: StructureSnapshot | null }> {
    const path = this.pathFor(folder);
    const adapter = this.app.vault.adapter;
    try {
      if (!(await adapter.exists(path))) return { raw: null, parsed: null };
      const raw = await adapter.read(path);
      try {
        const p = JSON.parse(raw) as StructureSnapshot;
        return { raw, parsed: (p && p.schema === SCHEMA && p.notes) ? p : null };
      } catch {
        return { raw, parsed: null };          // exists, but corrupt — do NOT rotate it
      }
    } catch (e) {
      console.warn("[Stashpad] structure snapshot load failed", e);
      return { raw: null, parsed: null };
    }
  }

  /** 0.211.6 (L7): take notes whose name is hidden by a lock out of BOTH the live
   *  snapshot and the rotated `.prev.json`.
   *
   *  The snapshot records each note's title so a repair can show something meaningful,
   *  and `.prev.json` keeps a generation indefinitely and syncs it to every device:
   *  filename-hiding was defeated by a recovery sidecar next to the encrypted blob.
   *
   *  0.712.0: the whole entry goes, not just its `title`: the `path` is the file's name.
   *  Nothing is lost, since the next write lets go of such an entry anyway
   *  (mergeWithPrevious). By the notes' ids and `paths`, since 0.712.3 one folder at a
   *  time: a lock waits for few of them (locked-recovery-names.ts). An entry whose file
   *  is there stays: the note in a copy of the folder has the same id, and a folder
   *  copied outside Stashpad brought a recovery file with the old folder's paths.
   *  A file that isn't whole JSON can't repair anything, so one with such a note in it
   *  is removed, but only when a later look finds the same content (0.712.4: one bad read
   *  isn't enough). Nothing is rotated then: a readable `.prev.json` is what the next
   *  write builds on. Returns how many files still name one because they couldn't be
   *  changed, and how many are to be looked at again. */
  async forgetNotes(folder: string, ids: ReadonlySet<string>, paths: ReadonlySet<string>): Promise<{ failed: number; waiting: number }> {
    const adapter = this.app.vault.adapter, f = folder.replace(/\/+$/, "");
    const left = { failed: 0, waiting: 0 };
    if (!f) return left;
    const seen = new Map<string, boolean>(); // both copies have nearly the same paths
    const there = async (path: string): Promise<boolean> => {
      let is = seen.get(path);
      if (is === undefined) seen.set(path, is = await adapter.exists(path));
      return is;
    };
    const scrub = async (path: string): Promise<void> => {
      const was = this.unreadable.get(path);
      try {
        if (!(await adapter.exists(path))) { this.unreadable.delete(path); return; }
        const raw = await adapter.read(path);
        let snap: StructureSnapshot;
        try { snap = JSON.parse(raw) as StructureSnapshot; }
        catch {
          const mark = `${raw.length}:${fnv1a(raw)}`;
          if (was?.mark !== mark) this.unreadable.set(path, { mark, at: Date.now() });
          if (was?.mark !== mark || Date.now() - was.at < StructureSnapshotStore.LOOK_AGAIN_MS) { left.waiting++; return; }
          if ([...ids, ...paths].some((x) => raw.includes(JSON.stringify(x)))) await adapter.remove(path);
          this.unreadable.delete(path);
          return;
        }
        this.unreadable.delete(path);
        let changed = false;
        for (const [id, entry] of Object.entries(snap?.notes ?? {})) {
          if (!ids.has(id) && !paths.has(entry?.path)) continue;
          if (entry?.path && (await there(entry.path) || await there(pathInCopy(entry.path, snap.folder, f)))) continue;
          delete snap.notes[id];
          changed = true;
        }
        if (changed) await adapter.write(path, JSON.stringify(snap, null, 1));
      } catch (e) {
        console.warn("[Stashpad] couldn't take a hidden name out of", path, (e as Error)?.name);
        left.failed++;
      }
    };
    // First what is waiting: it can still have the name, and would put it back.
    await this.flush(f);
    // 0.663.1 (L15): in turn with the snapshot writes, both copies at once. Between a
    // write's read and its rotation, the titles came back through `.prev.json`.
    this.writeChain = this.writeChain.then(async () => {
      for (const p of [this.pathFor(f), this.prevPathFor(f)]) await scrub(p);
    });
    await this.writeChain;
    return left;
  }

  /** Queue a write for `folder` (debounced + coalesced). `build` is called once,
   *  when the debounce fires — see the note on `pending`. */
  schedule(folder: string, build: () => Record<string, StructureEntry>): void {
    const cleaned = folder.replace(/\/+$/, "");
    if (!cleaned) return;
    if (inSecureFolder(cleaned)) return;   // 0.620.1: it lists titles in plain JSON
    this.pending.set(cleaned, build);
    if (this.timers.has(cleaned)) return;
    const t = window.setTimeout(() => {
      this.timers.delete(cleaned);
      void this.flush(cleaned);
    }, StructureSnapshotStore.SAVE_DEBOUNCE_MS);
    this.timers.set(cleaned, t);
  }

  /** Write any pending snapshot for `folder` now. Called on view teardown so a
   *  close during the debounce window doesn't drop the latest shape. */
  async flush(folder?: string): Promise<void> {
    const keys = folder ? [folder.replace(/\/+$/, "")] : [...this.pending.keys()];
    for (const key of keys) {
      const timer = this.timers.get(key);
      if (timer != null) { window.clearTimeout(timer); this.timers.delete(key); }
      const build = this.pending.get(key);
      if (!build) continue;
      if (inSecureFolder(key)) { this.pending.delete(key); continue; }   // 0.620.1
      this.pending.delete(key);
      // 0.294.0 (perf): build here, once per debounce window. `updated` is
      // stamped at build time too, so it describes the shape being written.
      let snap: StructureSnapshot;
      try {
        snap = { schema: SCHEMA, folder: key, updated: new Date().toISOString(), notes: build() };
      } catch (e) {
        // A recovery aid must never take down whatever asked it to flush (view
        // teardown, plugin unload). A failed build just skips this generation;
        // the previous snapshot on disk is untouched.
        console.warn("[Stashpad] couldn't build structure snapshot", key, e);
        continue;
      }
      this.writeChain = this.writeChain.then(async () => {
        try {
          // An empty folder writes nothing rather than an empty map — a blank
          // snapshot would be indistinguishable from "everything was deleted"
          // and is exactly what you don't want to restore FROM.
          if (!Object.keys(snap.notes).length) return;
          const adapter = this.app.vault.adapter;
          const path = this.pathFor(key);
          // 0.491.0 (perf): read the live snapshot ONCE and serve both consumers from
          // it — the merge wants it parsed, the rotation wants it verbatim. This used
          // to be two independent `exists` + `read` pairs on the same file (6 ops per
          // write instead of 4), and they could see different bytes if a sync landed
          // between them.
          const live = await this.readLive(key);
          // 0.541.1: no sidecar on disk — make sure the FOLDER is still there
          // before writing one. adapter.write recreates missing parents, and this
          // timer outlives tab closes and folder switches: writing here is how a
          // deleted/renamed folder kept coming back, holding only this hidden file
          // (so it looked empty). Costs one `exists` only when the sidecar is
          // missing, never on the normal path.
          if (live.raw === null && !(await adapter.exists(key))) return;
          const merged = await this.mergeWithPrevious(key, snap, live.parsed);
          // Rotate before overwriting: one intact generation behind us.
          try {
            // 0.211.8: only rotate a snapshot that actually PARSES. Rotating an
            // unreadable one overwrites the last good generation with garbage, so a
            // single corrupt write would cost both copies — and `.prev.json` is the
            // fallback mergeWithPrevious relies on precisely when the live file is
            // unreadable. A corrupt current file is simply replaced below.
            // `raw !== null` means the file EXISTS; `parsed` means it also parsed.
            if (live.raw !== null) {
              if (live.parsed) await adapter.write(this.prevPathFor(key), live.raw);
              else console.warn("[Stashpad] not rotating an unreadable structure snapshot — keeping the previous generation", path);
            }
          } catch { /* rotation is best-effort; never block the write */ }
          await adapter.write(path, JSON.stringify(merged, null, 1));
        } catch (e) {
          console.warn("[Stashpad] structure snapshot save failed", e);
        }
      });
    }
    await this.writeChain;
  }

  /** 0.211.8: read the ROTATED generation (`.prev.json`). Used only as the fallback
   *  when the live snapshot is unreadable, so a corrupt file doesn't cost us the
   *  retention set. Same "null for anything wrong" contract as `load`. */
  private async loadPrevGeneration(folder: string): Promise<StructureSnapshot | null> {
    try {
      const path = this.prevPathFor(folder);
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(path))) return null;
      const parsed = JSON.parse(await adapter.read(path)) as StructureSnapshot;
      if (!parsed || parsed.schema !== SCHEMA || !parsed.notes) return null;
      return parsed;
    } catch { return null; }
  }

  private prevPathFor(folder: string): string {
    return `${folder.replace(/\/+$/, "")}/${PREV_FILE}`;
  }

  /** Fold the live shape into the stored one under the RETENTION rule: entries
   *  the tree no longer knows about are kept while their file still exists on
   *  disk (damaged, not deleted) and pruned once it's gone. This is what stops
   *  a frontmatter wipe from erasing its own recovery record. */
  /** `live` is the already-read live snapshot (0.491.0) — passed in rather than
   *  re-read here, so a flush touches the file once. Pass `undefined` from any caller
   *  that has not read it, and this falls back to reading it itself. */
  private async mergeWithPrevious(folder: string, next: StructureSnapshot, live?: StructureSnapshot | null): Promise<StructureSnapshot> {
    // 0.211.8: `load()` returns null for "absent" AND for "unreadable/wrong schema"
    // alike, and returning `next` on null threw away the RETENTION set — the entries
    // for notes whose file still exists but which have dropped out of the tree, i.e.
    // exactly the frontmatter-damage records this sidecar exists to hold. Worse, the
    // caller then wrote `next` over the file, so a single unparseable snapshot
    // permanently discarded the recovery data. Fall back to the rotated generation:
    // it's one write behind, and its retention entries are re-validated against disk
    // below anyway, so a stale one costs nothing.
    const prev = (live !== undefined ? live : await this.load(folder))
      ?? await this.loadPrevGeneration(folder);
    if (!prev) return next;
    const adapter = this.app.vault.adapter;
    const now = new Date().toISOString();
    const notes: Record<string, StructureEntry> = { ...next.notes };
    // Phase 2 (k) round 3, 0.653.2: a file a LIVE note sits at now isn't a
    // damaged note waiting for repair. After a wipe, fix-orphans / adopt / the
    // auto-fix gives the note a fresh id at the same path; the old entry was
    // kept forever (its file exists), and indexByPath let it win, so the next
    // wipe repaired the note back to its OLD id and parent, orphaning the
    // children it had gained under the new one.
    const livePaths = new Set(Object.values(next.notes).map((e) => e?.path).filter((p): p is string => !!p));
    let retained = 0;
    for (const [id, entry] of Object.entries(prev.notes)) {
      if (notes[id]) continue;              // still in the tree — the live entry wins
      if (!entry?.path) continue;
      if (livePaths.has(entry.path)) continue;   // that file is a live note now (see above)
      let onDisk = false;
      try { onDisk = await adapter.exists(entry.path); } catch { onDisk = false; }
      if (!onDisk) continue;                // really deleted — let it go
      notes[id] = { ...entry, missing: entry.missing ?? now };
      retained++;
    }
    if (retained) {
      console.debug(`[Stashpad] structure snapshot: kept ${retained} entr${retained === 1 ? "y" : "ies"} for note(s) whose file still exists but which left the tree (possible frontmatter damage) in "${folder}".`);
    }
    return { ...next, notes };
  }

  /** Cancel pending timers (plugin unload after an explicit flush). */
  dispose(): void {
    for (const t of this.timers.values()) window.clearTimeout(t);
    this.timers.clear();
  }
}

/** Path → { id, entry } for a loaded snapshot: the lookup a note whose
 *  frontmatter was wiped actually needs, since its path is all that survived. */
export function indexByPath(snap: StructureSnapshot): Map<string, { id: string; entry: StructureEntry }> {
  const out = new Map<string, { id: string; entry: StructureEntry }>();
  for (const [id, entry] of Object.entries(snap.notes)) {
    if (!entry?.path) continue;
    // Phase 2 (k) round 3, 0.653.2: a live entry beats a retained (`missing`)
    // one for the same file, whatever their order in the file (a snapshot
    // written before mergeWithPrevious dropped such entries can hold both).
    const prior = out.get(entry.path);
    if (prior && !prior.entry.missing && entry.missing) continue;
    out.set(entry.path, { id, entry });
  }
  return out;
}

/** 0.659.2 (review lows L21): the identity a note with NO id had before its
 *  frontmatter was lost, or null when the snapshot can't tell.
 *  - Its own filename (`<slug>-<id>.md`) names an id the snapshot knows: that's
 *    the note, even if it was renamed or moved within the folder since.
 *  - Otherwise by path, but only for a file that already existed when the
 *    snapshot was written. One created later at a deleted note's path is a
 *    different note that happens to have the same name.
 *  The caller still has to check that no live note has the id. */
export function lostIdentity(
  snap: StructureSnapshot,
  file: { path: string; filenameId: string | null; ctime: number },
): { id: string; entry: StructureEntry } | null {
  const named = file.filenameId && Object.prototype.hasOwnProperty.call(snap.notes, file.filenameId)
    ? snap.notes[file.filenameId] : null;
  if (file.filenameId && named) return { id: file.filenameId, entry: named };
  const hit = indexByPath(snap).get(file.path);
  return hit && file.ctime <= Date.parse(snap.updated) ? hit : null;
}

/** Normalize a snapshot parent to what frontmatter should carry. */
export function parentForFrontmatter(parent: string | null | undefined): string {
  return parent && parent !== ROOT_ID ? parent : ROOT_ID;
}
