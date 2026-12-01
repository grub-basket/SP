/** 0.620.2 — an open secure folder (secure folders step 4b, commit 3).
 *
 *  One session per unlocked secure folder, held by the plugin. It keeps:
 *  - a COPY of the folder key (zeroed on lock);
 *  - the index of note headers (id, parent, position, created, title, tags…),
 *    built by opening every note's sealed header (never its body);
 *  - the notes that couldn't be opened, with why (decision Q13-A: the list
 *    shows "N notes couldn't be opened" and a Details button): sync conflict
 *    copies (`abc (1).stashsec`), damaged files, notes sealed with another key,
 *    files from a newer version;
 *  - a byte-capped cache of decrypted bodies (and their rendered HTML), so a
 *    note's text is decrypted only when its row is on screen and dropped again
 *    under memory pressure. A note bigger than the cap is shown, not kept;
 *  - the composer's unsent text, in memory only (Q7-A).
 *
 *  Changes on disk (another device's save, a sync, a delete) arrive through
 *  `fileEvent`. Each indexed note remembers the save id of the version it was
 *  read from; an event whose file still carries that save id changed nothing
 *  (that is how this session's own saves are recognised: `saveNote` records
 *  the new save id before the vault event is looked at, and an event that
 *  arrives while a save to the same file is in flight waits for it).
 *
 *  Pure: no `obsidian` import. The vault and the note store come in as
 *  `SecureSessionDeps`, so scripts/tests/secure-session.test.ts can drive it. */
import {
  isSecureNotePath, secureNoteIdFromPath,
  type SecureFailure, type SecureKey, type SecureNoteHeader, type SecureNoteInput, type SecurePrefix,
  type SecureResult,
} from "./secure-note-format";
import { buildSecureTree, secureSubtreeIds, secureTitleFromBody } from "./secure-tree";
import { SecureHistory, type SecureHistoryEntry } from "./secure-history";
import { ROOT_ID } from "./types";

/** 0.623.0: why an edit couldn't be saved. "conflict": the note was changed
 *  (another device, another tab) since the version the edit started from;
 *  "gone": it was deleted; "locked": the folder locked. */
export class SecureEditError extends Error {
  constructor(readonly kind: "conflict" | "gone" | "locked", message: string) { super(message); }
}

/** 0.623.0: the note being edited in a secure folder (memory only; a lock
 *  saves it first, then drops it). One per folder: both tabs on the folder
 *  show the same edit. */
export interface SecureEdit {
  id: string;
  /** The text when editing began: what one undo puts back. */
  readonly before: string;
  /** The latest text typed. */
  text: string;
  /** The text last saved (starts as `before`). */
  saved: string;
  /** The save id the next save expects to find on disk: the version this edit
   *  read or last wrote. Anything else there means someone else changed it. */
  expect: string;
  /** Where the text goes as a NEW note if the lock's save finds the note
   *  changed elsewhere or deleted (so a lock never loses typed text), and the
   *  id that new note gets (minted up front: the session can't mint ids). */
  readonly parent: string;
  readonly spareId: string;
  /** An autosave found the note changed elsewhere, or deleted: autosave stops
   *  and the tab asks what to do (resolveEdit). */
  stuck: "conflict" | "gone" | null;
}

/** updateNote's options. `expect`: the save id the note must still have;
 *  `expectText`: a different save id is still fine when the note's text
 *  (cached) is exactly this; `force`: overwrite whatever is there. */
export interface SecureUpdateOpts { expect?: string; expectText?: string; force?: boolean }

/** What the session needs from the vault and the note store. */
export interface SecureSessionDeps {
  /** Every `.stashsec` file directly in `folder` (vault paths). */
  listNotes(folder: string): string[];
  notePath(folder: string, noteId: string): string;
  inspect(path: string): Promise<SecureResult<SecurePrefix>>;
  readHeader(path: string, key: SecureKey): Promise<SecureResult<{ prefix: SecurePrefix; header: SecureNoteHeader; fromBackup: boolean }>>;
  read(path: string, key: SecureKey): Promise<SecureResult<{ prefix: SecurePrefix; header: SecureNoteHeader; body: string; fromBackup: boolean }>>;
  write(folder: string, key: SecureKey, note: SecureNoteInput): Promise<{ path: string; prefix: SecurePrefix }>;
  /** 0.623.0: timers for the edit autosave (the plugin passes the window's;
   *  tests pass their own). Without them an edit saves only when flushed. */
  setTimer?(fn: () => void, ms: number): number;
  clearTimer?(handle: number): void;
  /** 0.623.0: where a deleted note goes (`<folder>/_trash/<id>.stashsec`),
   *  and the move there and back (bytes unchanged; an existing destination
   *  is refused with an error whose `code` is "exists"). */
  trashPath?(folder: string, noteId: string): string;
  move?(from: string, to: string): Promise<void>;
}

/** 0.623.0: one note a delete moved, for its undo. */
export interface SecureTrashed { id: string; from: string; to: string }

/** A note that couldn't be opened, for the "couldn't be opened" Details list.
 *  `reason` is the store's failure, or "conflict-copy" for a file whose name
 *  isn't a note id (a sync conflict copy). */
export interface SecureProblem { path: string; reason: SecureFailure | "conflict-copy"; detail: string }

export type SecureSessionState = "opening" | "open" | "locked";

// ---------------------------------------------------------------- body cache

interface CachedBody { text: string; html: string | null; bytes: number }

/** UTF-16 size, roughly what the strings cost in memory. */
const sizeOf = (s: string | null): number => (s ? s.length * 2 : 0);

/** A byte-capped LRU of decrypted note bodies (and their rendered HTML).
 *  Text and HTML both count. An entry bigger than the whole cap is refused
 *  (`set` returns false): the caller shows it without keeping it. */
export class BodyCache {
  private map = new Map<string, CachedBody>();
  private total = 0;
  constructor(readonly capBytes: number) {}

  get bytes(): number { return this.total; }
  get size(): number { return this.map.size; }
  has(id: string): boolean { return this.map.has(id); }

  get(id: string): { text: string; html: string | null } | null {
    const e = this.map.get(id);
    if (!e) return null;
    this.map.delete(id); this.map.set(id, e);          // most recently used last
    return { text: e.text, html: e.html };
  }

  /** Keep `text` (and `html`) for `id`. False when it is bigger than the cap
   *  (nothing kept, any older entry for `id` dropped). */
  set(id: string, text: string, html: string | null = null): boolean {
    this.delete(id);
    const bytes = sizeOf(text) + sizeOf(html);
    if (bytes > this.capBytes) return false;
    this.map.set(id, { text, html, bytes });
    this.total += bytes;
    for (const [k, e] of this.map) {
      if (this.total <= this.capBytes) break;
      this.map.delete(k); this.total -= e.bytes;
    }
    return true;
  }

  /** Add rendered HTML to a cached body (counted; may evict). */
  setHtml(id: string, html: string): boolean {
    const e = this.map.get(id);
    if (!e) return false;
    return this.set(id, e.text, html);
  }

  delete(id: string): void {
    const e = this.map.get(id);
    if (!e) return;
    this.map.delete(id); this.total -= e.bytes;
  }

  clear(): void { this.map.clear(); this.total = 0; }
}

// ---------------------------------------------------------------- session

/** 32 MB on desktop, 8 MB on a phone (design §9). */
export function bodyCacheCap(mobile: boolean): number {
  return (mobile ? 8 : 32) * 1024 * 1024;
}

export class SecureSession {
  readonly folder: string;
  private key: SecureKey | null;
  private deps: SecureSessionDeps;
  state: SecureSessionState = "opening";
  /** Notes read so far / to read, while opening ("Unlocking n of N"). */
  progress = { done: 0, total: 0 };

  private headers = new Map<string, SecureNoteHeader>();
  /** note id → the save id of the version indexed. */
  private saveIds = new Map<string, string>();
  /** path → why it couldn't be opened. */
  private problemsByPath = new Map<string, SecureProblem>();
  readonly bodies: BodyCache;
  /** The composer's unsent text (memory only, cleared on lock). */
  draft = "";
  /** 0.623.0: the note being edited, or null (memory only). */
  editing: SecureEdit | null = null;
  /** 0.623.0: undo / redo for this folder (memory only, cleared on lock). */
  readonly history: SecureHistory;
  /** 0.623.0: set by lock() when the edit it saved had to go into a NEW note
   *  (the note had changed elsewhere, or was deleted), so the caller can say
   *  so. Read after lock() resolves. */
  rescuedEdit: "conflict" | "gone" | null = null;
  /** Autosave delay after the last keystroke (design §9: a crash loses
   *  seconds, not the session). */
  static AUTOSAVE_MS = 2000;
  private editTimer: number | null = null;
  /** Edit saves run one after another (each expects the save id the one
   *  before it wrote). */
  private editChain: Promise<void> = Promise.resolve();

  /** path → the save to it in flight (events for that path wait for it). */
  private inFlight = new Map<string, Promise<unknown>>();
  private listeners = new Set<() => void>();
  /** Bumped by every change listeners should repaint for. */
  version = 0;

  constructor(folder: string, key: SecureKey, deps: SecureSessionDeps, cacheCapBytes: number) {
    this.folder = folder.replace(/^\/+|\/+$/g, "");
    this.key = { keyId: key.keyId, dek: key.dek.slice() };   // our own copy
    this.deps = deps;
    this.bodies = new BodyCache(cacheCapBytes);
    // An edit entry keeps two copies of a note's text: cap the history at a
    // quarter of the body cache, so both together stay near the device's cap.
    this.history = new SecureHistory(30, Math.max(1024 * 1024, Math.floor(cacheCapBytes / 4)));
  }

  get isOpen(): boolean { return this.state === "open"; }
  /** Read through a getter so TypeScript doesn't keep a narrowed `state`
   *  across an await (lock() can run meanwhile). */
  get isLocked(): boolean { return this.state === "locked"; }
  /** Locked, or a lock has begun (no new save or read starts). */
  get isLocking(): boolean { return this.closing || this.state === "locked"; }
  get keyId(): string | null { return this.key?.keyId ?? null; }

  /** Subscribe to changes (index, problems, state). Returns the unsubscribe. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
  private changed(): void {
    this.version++;
    for (const fn of [...this.listeners]) { try { fn(); } catch { /* a listener's own problem */ } }
  }

  /** Every indexed header (a copy of the list; the headers themselves are
   *  shared, don't mutate them). */
  headerList(): SecureNoteHeader[] { return [...this.headers.values()]; }
  header(id: string): SecureNoteHeader | null { return this.headers.get(id) ?? null; }
  problems(): SecureProblem[] {
    return [...this.problemsByPath.values()].sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Open every note's header. Notes that fail go to problems(). Safe to call
   *  once; a locked session refuses. */
  async open(onProgress?: () => void): Promise<void> {
    if (this.state !== "opening" || !this.key) return;
    const paths = this.deps.listNotes(this.folder).filter((p) => this.inFolder(p));
    this.progress = { done: 0, total: paths.length };
    for (const p of paths) {
      if (this.isLocked || this.closing) return;       // locked while opening
      await this.queueLoad(p);
      this.progress.done++;
      onProgress?.();
    }
    if (this.isLocked || this.closing) return;
    this.state = "open";
    this.changed();
  }

  /** A `.stashsec` path directly in this folder (not a subfolder's). */
  private inFolder(path: string): boolean {
    if (!isSecureNotePath(path)) return false;
    const i = path.lastIndexOf("/");
    const dir = i < 0 ? "" : path.slice(0, i);
    return dir === this.folder;
  }

  /** note id → bumped on every change to that note's entry (a save, an event,
   *  a failure, a delete). A read that started before a bump is stale: it is
   *  thrown away (an event's) or done again (a body's), never written over the
   *  newer state (blind review: an old read finishing after a new save put the
   *  old title and text back). */
  private gens = new Map<string, number>();
  private gen(id: string): number { return this.gens.get(id) ?? 0; }
  private bump(id: string): void { this.gens.set(id, this.gen(id) + 1); }
  /** path → the load of it in progress; loads of one file run one at a time,
   *  so a newer event's read never loses to an older one finishing later. */
  private loads = new Map<string, Promise<boolean>>();
  /** Set by lock() before it waits: no new save or read starts. */
  private closing = false;
  private lockPromise: Promise<void> | null = null;

  /** Load `path` after any load of it in progress and any save to it. */
  private queueLoad(path: string): Promise<boolean> {
    const prevLoad = this.loads.get(path);
    const run = (async () => {
      if (prevLoad) { try { await prevLoad; } catch { /* its own error */ } }
      const pending = this.inFlight.get(path);
      if (pending) { try { await pending; } catch { /* the save's own error */ } }
      return this.loadPath(path);
    })();
    this.loads.set(path, run);
    // (.catch: the cleanup chain must not turn a load's error, which the
    // caller gets, into an unhandled rejection too.)
    run.finally(() => { if (this.loads.get(path) === run) this.loads.delete(path); }).catch(() => { /* the caller's */ });
    return run;
  }

  /** (Re)read one file into the index. Returns whether anything changed. */
  private async loadPath(path: string): Promise<boolean> {
    const key = this.key;
    if (!key || this.closing) return false;
    const id = secureNoteIdFromPath(path);
    if (!id) {
      return this.setProblem({ path, reason: "conflict-copy", detail: "a copy made by a sync conflict (its name isn't a note id)" });
    }
    const g = this.gen(id);
    const stale = (): boolean => this.key !== key || this.closing || this.gen(id) !== g;
    const pre = await this.deps.inspect(path);
    if (stale()) return false;
    if (pre.ok) {
      if (this.saveIds.get(id) === pre.value.saveId && this.headers.has(id)) {
        return this.clearProblem(path);                // unchanged (our own save, or a no-op event)
      }
      if (pre.value.keyId !== key.keyId) {
        return this.failId(id, path, "other-key", "sealed with a different folder key");
      }
    } else if (pre.reason === "missing") {
      return this.dropPath(path);
    } else if (pre.reason === "id-mismatch") {
      return this.failId(id, path, pre.reason, pre.detail);
    }
    // A damaged main file may still open from its hidden backup (an interrupted
    // save): readHeader falls back to it, inspect doesn't.
    const r = await this.deps.readHeader(path, key);
    if (stale()) return false;
    if (!r.ok) {
      if (r.reason === "missing") return this.dropPath(path);   // deleted while it was read
      return this.failId(id, path, r.reason, r.detail);
    }
    this.headers.set(id, r.value.header);
    this.saveIds.set(id, r.value.prefix.saveId);
    this.bodies.delete(id);
    this.problemsByPath.delete(path);
    this.bump(id);
    return true;
  }

  private setProblem(p: SecureProblem): boolean {
    const cur = this.problemsByPath.get(p.path);
    if (cur && cur.reason === p.reason && cur.detail === p.detail) return false;
    this.problemsByPath.set(p.path, p);
    return true;
  }
  private clearProblem(path: string): boolean {
    return this.problemsByPath.delete(path);
  }
  /** A note that was readable (or new) now isn't: out of the list, into problems. */
  private failId(id: string, path: string, reason: SecureFailure, detail: string): boolean {
    const had = this.headers.delete(id);
    this.saveIds.delete(id);
    this.bodies.delete(id);
    this.bump(id);
    return this.setProblem({ path, reason, detail }) || had;
  }
  /** The file is gone: drop its note and any problem it had. */
  private dropPath(path: string): boolean {
    const id = secureNoteIdFromPath(path);
    let changed = this.problemsByPath.delete(path);
    if (id) {
      changed = this.headers.delete(id) || changed;
      this.saveIds.delete(id);
      this.bodies.delete(id);
      this.bump(id);
    }
    return changed;
  }

  /** A vault event for a file in this folder. `oldPath` for a rename. */
  async fileEvent(kind: "create" | "modify" | "delete" | "rename", path: string, oldPath?: string): Promise<void> {
    if (this.isLocked || this.closing) return;
    let changed = false;
    if (kind === "rename" && oldPath && this.inFolder(oldPath)) changed = this.dropPath(oldPath) || changed;
    if (this.inFolder(path)) {
      if (kind === "delete") changed = this.dropPath(path) || changed;
      else changed = (await this.queueLoad(path)) || changed;
    }
    if (changed && !this.isLocked) this.changed();
  }

  /** The decrypted body of `id`: from the cache, else read (and cached when it
   *  fits). Fails like the store does; a failure also lists the note under
   *  problems(). A read that a save or change overtakes is done again. */
  async readBody(id: string): Promise<SecureResult<string>> {
    const path = this.deps.notePath(this.folder, id);
    const locked: SecureResult<string> = { ok: false, reason: "io", detail: "the folder is locked" };
    for (let attempt = 0; attempt < 4; attempt++) {
      const hit = this.bodies.get(id);
      if (hit) return { ok: true, value: hit.text };
      const key = this.key;
      if (!key || this.closing) return locked;
      const pending = this.inFlight.get(path);
      if (pending) { try { await pending; } catch { /* the save's own error */ } continue; }
      const g = this.gen(id);
      const r = await this.deps.read(path, key);
      if (this.key !== key || this.closing) return locked;
      if (this.gen(id) !== g) continue;               // overtaken by a save or event: read again
      if (!r.ok) {
        const changed = r.reason === "missing" ? this.dropPath(path) : this.failId(id, path, r.reason, r.detail);
        if (changed) this.changed();
        return r;
      }
      // Nothing overtook the read, so this is the file as it is now: newer than
      // the index when its event hasn't been handled yet.
      if (this.saveIds.get(id) !== r.value.prefix.saveId) {
        this.headers.set(id, r.value.header);
        this.saveIds.set(id, r.value.prefix.saveId);
        this.problemsByPath.delete(path);
        this.bump(id);
        this.changed();
      }
      this.bodies.set(id, r.value.body);
      return { ok: true, value: r.value.body };
    }
    return { ok: false, reason: "io", detail: "the note kept changing while it was being read" };
  }

  /** Seal and save a note (new or changed). The index, its save id and the
   *  body cache are updated from what was written, so the vault event that
   *  follows is recognised as this save. Throws like the store, and refuses
   *  once a lock has begun (a save queued behind one in flight would otherwise
   *  run after lock() zeroed the key, sealing the note under an all-zero key:
   *  blind review). */
  async saveNote(note: SecureNoteInput): Promise<void> {
    const key = this.key;
    if (!key || this.isLocked || this.closing) throw new Error("The secure folder is locked.");
    const id = note.header.id;
    const path = this.deps.notePath(this.folder, id);
    const prev = this.inFlight.get(path);
    // 0.623.2: a delete moving the parent holds its path; wait for it, then
    // refuse a parent that went (the new note would sit in the live folder
    // pointing at a note in the trash; blind review).
    const parent = note.header.parent;
    const parentMove = parent && parent !== ROOT_ID ? this.inFlight.get(this.deps.notePath(this.folder, parent)) : undefined;
    const run = (async () => {
      if (prev) { try { await prev; } catch { /* earlier save's own error */ } }
      if (parentMove) { try { await parentMove; } catch { /* its own error */ } }
      // lock() zeroes the key only once nothing is in flight, and this save is;
      // checked again anyway so a zeroed key can never reach the store.
      if (this.key !== key) throw new Error("The secure folder is locked.");
      if (parent && parent !== ROOT_ID && !this.headers.has(parent)) throw new Error("The note it goes under was deleted.");
      return this.deps.write(this.folder, key, note);
    })();
    this.inFlight.set(path, run);
    try {
      const res = await run;
      if (this.key !== key) return;                    // locked right after: written, nothing to update
      this.headers.set(id, note.header);
      this.saveIds.set(id, res.prefix.saveId);
      this.problemsByPath.delete(path);
      this.bodies.set(id, note.body);
      this.bump(id);
      this.changed();
    } finally {
      if (this.inFlight.get(path) === run) this.inFlight.delete(path);
    }
  }

  /** 0.623.0: the save id of the indexed version of `id`, or null. */
  saveIdOf(id: string): string | null { return this.saveIds.get(id) ?? null; }

  /** 0.623.0: save new text for an existing note. The header is taken from
   *  the index AT SAVE TIME (so a parent or position changed meanwhile is
   *  kept), with the title redone from the text and `modified` set.
   *  With `expect`, refuses (SecureEditError "conflict") when the indexed
   *  version isn't that save id, unless `force`. A note that isn't indexed any
   *  more is refused as "gone" and never written back. Text equal to the
   *  cached body writes nothing. Resolves true when it wrote.
   *  Runs after any save to the same file and any read of it already queued,
   *  so it decides against the newest state it can know. */
  async updateNote(id: string, body: string, opts: SecureUpdateOpts = {}): Promise<boolean> {
    const key = this.key;
    if (!key || this.isLocked || this.closing) throw new SecureEditError("locked", "The secure folder is locked.");
    return this.runUpdate(key, id, body, opts);
  }

  /** updateNote without the "lock has begun" refusal: lock() uses it to save
   *  the edit in progress before it zeroes the key. */
  private async runUpdate(key: SecureKey, id: string, body: string, opts: SecureUpdateOpts): Promise<boolean> {
    const path = this.deps.notePath(this.folder, id);
    const prev = this.inFlight.get(path);
    // Captured now: a load queued AFTER this save waits for it (queueLoad), so
    // waiting for that one here would wait for ourselves.
    const pendingLoad = this.loads.get(path);
    let note: SecureNoteInput | null = null;
    const run = (async () => {
      if (prev) { try { await prev; } catch { /* earlier save's own error */ } }
      if (pendingLoad) { try { await pendingLoad; } catch { /* the read's own error */ } }
      if (this.key !== key) throw new SecureEditError("locked", "The secure folder is locked.");
      const cur = this.headers.get(id);
      if (!cur) throw new SecureEditError("gone", "The note was deleted.");
      if (!opts.force && opts.expect !== undefined && this.saveIds.get(id) !== opts.expect) {
        // 0.623.1: a newer save that put back exactly the text expected (an
        // edit here that was Cancelled after its autosave) isn't a conflict.
        const c = this.bodies.get(id);
        if (opts.expectText === undefined || !c || c.text !== opts.expectText) {
          throw new SecureEditError("conflict", "The note was changed somewhere else.");
        }
      }
      const cached = this.bodies.get(id);
      if (cached && cached.text === body) return null;  // nothing to write
      note = { header: { ...cur, title: secureTitleFromBody(body), modified: new Date().toISOString() }, body };
      return this.deps.write(this.folder, key, note);
    })();
    this.inFlight.set(path, run);
    try {
      const res = await run;
      if (!res || !note || this.key !== key) return false;
      const written: SecureNoteInput = note;
      this.headers.set(id, written.header);
      this.saveIds.set(id, res.prefix.saveId);
      this.problemsByPath.delete(path);
      this.bodies.set(id, written.body);
      this.bump(id);
      this.changed();
      return true;
    } finally {
      if (this.inFlight.get(path) === run) this.inFlight.delete(path);
    }
  }

  /** 0.623.0: start editing `id`. Its text is read first (refused when it
   *  can't be). An edit of another note in progress is finished first (saved,
   *  and its undo entry kept). `spareId` is the id a rescue copy would get
   *  (see SecureEdit). */
  async beginEdit(id: string, spareId: string): Promise<SecureResult<SecureEdit>> {
    if (this.editing?.id === id) return { ok: true, value: this.editing };
    // 0.623.0 (UI): a stuck edit of another note stays until it is settled;
    // never hand back that other note's edit as if it were this one's.
    const busy = (): SecureResult<SecureEdit> | null => !this.editing ? null
      : this.editing.id === id ? { ok: true, value: this.editing }
      : { ok: false, reason: "io", detail: "another note's edit has to be finished first" };
    if (this.editing) {
      await this.endEdit();
      const b = busy();
      if (b) return b;
    }
    const r = await this.readBody(id);
    if (!r.ok) return r;
    const hd = this.headers.get(id);
    const expect = this.saveIds.get(id);
    if (!hd || !expect || this.isLocking) return { ok: false, reason: "io", detail: "the note isn't available" };
    const b = busy();                                  // another tab began one meanwhile
    if (b) return b;
    this.editing = { id, before: r.value, text: r.value, saved: r.value, expect, parent: hd.parent || ROOT_ID, spareId, stuck: null };
    this.changed();
    return { ok: true, value: this.editing };
  }

  private editTextListeners = new Set<(source: unknown) => void>();
  /** 0.623.2: told when the edit's text changes (with whoever staged it). */
  onEditText(fn: (source: unknown) => void): () => void {
    this.editTextListeners.add(fn);
    return () => { this.editTextListeners.delete(fn); };
  }

  /** 0.623.0: the edit's text changed: save it AUTOSAVE_MS after the last
   *  change. `source` (0.623.2) is passed to onEditText listeners, so the box
   *  that typed it can tell its own change from another box's. */
  stageEdit(text: string, source?: unknown): void {
    const e = this.editing;
    if (!e || this.isLocking) return;
    const changedText = e.text !== text;
    e.text = text;
    // 0.623.2: every other box showing this edit (another tab, a pop-out)
    // takes the new text at once, so none of them can later save its older
    // copy over it (blind review). Not a full change notice: that would
    // redraw every tab on each keystroke.
    if (changedText) for (const fn of [...this.editTextListeners]) { try { fn(source); } catch { /* a listener's own error */ } }
    this.stopEditTimer();
    if (e.stuck || e.text === e.saved) return;
    if (!this.deps.setTimer) return;
    this.editTimer = this.deps.setTimer(() => { this.editTimer = null; void this.flushEdit().catch(() => { /* reported through `stuck` */ }); }, SecureSession.AUTOSAVE_MS);
  }

  private stopEditTimer(): void {
    if (this.editTimer !== null) { this.deps.clearTimer?.(this.editTimer); this.editTimer = null; }
  }

  /** 0.623.0: save the edit's text now (if it changed). A note changed
   *  elsewhere or deleted marks the edit stuck (no error); other failures
   *  throw. Saves run in order. */
  flushEdit(): Promise<void> {
    this.stopEditTimer();
    const next = this.editChain.then(() => this.flushOnce(false));
    this.editChain = next.catch(() => { /* the caller gets the error */ });
    return next;
  }

  private async flushOnce(forLock: boolean): Promise<void> {
    const e = this.editing;
    const key = this.key;
    if (!e || !key || e.stuck || e.text === e.saved) return;
    if (!forLock && this.isLocking) return;
    const text = e.text;
    try {
      await this.runUpdate(key, e.id, text, { expect: e.expect });
      if (this.editing !== e) return;
      e.saved = text;
      e.expect = this.saveIds.get(e.id) ?? e.expect;
    } catch (err) {
      if (err instanceof SecureEditError && (err.kind === "conflict" || err.kind === "gone")) {
        if (this.editing === e) { e.stuck = err.kind; this.changed(); }
        return;
      }
      throw err;
    }
  }

  /** 0.623.0: settle a stuck edit. "overwrite": save the text over the newer
   *  version; "copy": save it as a new note (next to where the note was);
   *  "discard": drop the text. The edit ends afterwards. */
  async resolveEdit(how: "overwrite" | "copy" | "discard"): Promise<void> {
    const e = this.editing;
    if (!e) return;
    if (how === "overwrite" && e.stuck === "conflict") {
      await this.updateNote(e.id, e.text, { force: true });
      if (this.editing === e) { e.saved = e.text; e.expect = this.saveIds.get(e.id) ?? e.expect; e.stuck = null; }
      await this.endEdit();
      return;
    }
    if (how === "copy") await this.saveCopy(e, false);
    if (this.editing === e) { this.editing = null; this.changed(); }
  }

  /** Save an edit's text as a new note beside where its note was. */
  private async saveCopy(e: SecureEdit, forLock: boolean): Promise<void> {
    const key = this.key;
    if (!key) throw new SecureEditError("locked", "The secure folder is locked.");
    if (!forLock && this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
    const parent = e.parent !== ROOT_ID && !this.headers.has(e.parent) ? ROOT_ID : e.parent;
    const header: SecureNoteHeader = {
      v: 1, id: e.spareId, parent, created: new Date().toISOString(),
      title: secureTitleFromBody(e.text), tags: [], links: [], attachments: [], fm: {},
    };
    const path = this.deps.notePath(this.folder, e.spareId);
    const prev = this.inFlight.get(path);
    const run = (async () => {
      if (prev) { try { await prev; } catch { /* its own error */ } }
      if (this.key !== key) throw new SecureEditError("locked", "The secure folder is locked.");
      return this.deps.write(this.folder, key, { header, body: e.text });
    })();
    this.inFlight.set(path, run);
    try {
      const res = await run;
      if (this.key !== key) return;
      this.headers.set(e.spareId, header);
      this.saveIds.set(e.spareId, res.prefix.saveId);
      this.bodies.set(e.spareId, e.text);
      this.bump(e.spareId);
      this.changed();
    } finally {
      if (this.inFlight.get(path) === run) this.inFlight.delete(path);
    }
  }

  /** 0.623.0: finish the edit: save what's left, keep one undo entry for the
   *  whole edit (when the text changed), and drop it. A stuck edit stays (the
   *  tab still has to ask) unless `discard`. */
  async endEdit(discard = false): Promise<void> {
    const e = this.editing;
    if (!e) return;
    if (!discard) await this.flushEdit();
    if (this.editing !== e) return;
    if (e.stuck && !discard) return;
    this.editing = null;
    this.stopEditTimer();
    if (!discard && !e.stuck && e.saved !== e.before) this.pushEditHistory(e.id, e.before, e.saved, e.expect);
    this.changed();
  }

  private pushEditHistory(id: string, before: string, after: string, afterSaveId: string): void {
    let afterId = afterSaveId;
    let beforeId = "";
    this.pushHistory({
      label: "Edit note",
      bytes: (before.length + after.length) * 2,
      undo: async () => {
        await this.updateNote(id, before, { expect: afterId, expectText: after });
        beforeId = this.saveIds.get(id) ?? "";
      },
      redo: async () => {
        await this.updateNote(id, after, { expect: beforeId, expectText: before });
        afterId = this.saveIds.get(id) ?? "";
      },
    });
  }

  /** 0.623.0: delete notes: each root and everything under it moves, still
   *  sealed, into the folder's trash subfolder (deepest first). All or
   *  nothing: if one move fails, the ones done are moved back and it throws.
   *  An edit of one of them is saved and ended first (a stuck one refuses
   *  the delete). Adds one undo entry. Resolves to what moved. */
  async trashNotes(roots: readonly string[], onEntry?: (e: SecureHistoryEntry) => void): Promise<SecureTrashed[]> {
    const { move, trashPath } = this.deps;
    if (!move || !trashPath) throw new Error("Deleting isn't available here.");
    if (!this.key || this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
    // 0.623.3/0.623.4: nothing in flight when the notes to move are worked
    // out, and no await between that and runMoves holding their paths: a new
    // note being written under one of these roots is indexed and goes with
    // it, and one started later waits for the move and is refused (saveNote).
    // Otherwise it could land beside a parent that moved to the trash (third
    // and fourth reviews).
    let ids: string[] = [];
    for (;;) {
      while (this.inFlight.size) await Promise.allSettled([...this.inFlight.values()]);
      if (!this.key || this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
      ids = secureSubtreeIds(buildSecureTree(this.headerList()), roots);
      if (!ids.length) return [];
      if (!this.editing || !ids.includes(this.editing.id)) break;
      // An edit of one of them is saved and ended first (then look again).
      await this.endEdit();
      if (this.editing && ids.includes(this.editing.id)) throw new Error("Finish the edit of that note first.");
    }
    const batch = ids.map((id) => ({ id, from: this.deps.notePath(this.folder, id), to: trashPath(this.folder, id) }));
    let moved: SecureTrashed[] | null;
    try {
      moved = await this.runMoves(batch, move);
    } catch (err) {
      throw this.strandedInTrash(err, move, { newChange: true, onEntry });
    }
    if (!moved) return [];
    const entry = this.deleteEntry(moved, move);
    // 0.623.1: told to the caller before listeners run (pushHistory announces
    // a change), so its notice's Undo knows which entry is its own.
    if (!this.isLocking) onEntry?.(entry);
    this.pushHistory(entry);
    return moved;
  }

  /** The undo entry of a delete of `moved`. Its undo and its redo recover
   *  from a move that fails halfway (0.623.3, third review): notes left
   *  where they shouldn't be still get an undo entry, so none is stranded in
   *  the trash with no way back. */
  private deleteEntry(moved: readonly SecureTrashed[], move: (from: string, to: string) => Promise<void>): SecureHistoryEntry {
    /** What a redo moves: all of `moved` until an undo skipped some. */
    let current: readonly SecureTrashed[] = moved;
    return {
      // 0.623.7: counts what the entry acts on NOW. History reads the label
      // after running an undo, so an undo that skipped a note (its trashed
      // file gone, or its place taken) says how many came back, and the redo
      // how many it deletes again (it used to keep saying the first count).
      get label(): string { return current.length === 1 ? "Delete note" : `Delete ${current.length} notes`; },
      bytes: 64 * moved.length,
      undo: async () => {
        try {
          const done = await this.restoreNotes(moved);
          // 0.623.6: redo moves only the notes that came back (a skipped one,
          // gone or its place taken, would fail the redo every time; sixth review).
          const backIds = new Set(done.map((d) => d.id));
          current = moved.filter((m) => backIds.has(m.id));
        } catch (err) {
          // A restore that failed (a disk error, not "locked" / "their place is
          // taken", which a retry can't fix) put everything back in the trash
          // except `leftMoved` (those are back in the folder: read them in).
          // The rest keeps an undo entry, so trying again stays possible
          // (fourth review: a clean failure lost the entry, stranding them all).
          // Only when a MOVE failed (0.623.5: a failure reading the notes in
          // after they all came back must not push an entry for notes that
          // aren't in the trash any more; fifth review).
          if (this.key && !this.isLocking && !(err instanceof SecureEditError) && (err as { fromMove?: boolean } | null)?.fromMove) {
            const left = (err as { leftMoved?: SecureTrashed[] }).leftMoved ?? [];
            const back = new Set(left.map((d) => d.id));
            const still = moved.filter((m) => !back.has(m.id));
            // The entry first: reading the returned notes in may fail too, and
            // must not cost the rest their undo (sixth review).
            if (still.length) this.pushHistory(this.deleteEntry(still, move), { keepRedo: true });
            for (const d of left) { try { await this.queueLoad(d.to); } catch { /* its file event reads it in */ } }
            if (left.length) this.changed();
          }
          throw err;
        }
      },
      redo: async () => {
        let again: SecureTrashed[] | null;
        try {
          again = await this.runMoves(current.map((m) => ({ ...m })), move);
        } catch (err) {
          throw this.strandedInTrash(err, move, { newChange: false });
        }
        if (!again) throw new SecureEditError("locked", "The secure folder is locked.");
      },
    };
  }

  /** A delete (or its redo) failed halfway, and some notes that moved
   *  couldn't be put back (`leftMoved`): they leave the index and get an undo
   *  entry of their own, and the error returned says so. Any other error is
   *  returned as it was. */
  private strandedInTrash(err: unknown, move: (from: string, to: string) => Promise<void>,
    opts: { newChange: boolean; onEntry?: (e: SecureHistoryEntry) => void }): unknown {
    const onEntry = opts.onEntry;
    const left = (err as { leftMoved?: SecureTrashed[] } | null)?.leftMoved;
    if (!left?.length || !this.key || this.isLocking) return err;
    for (const d of left) this.dropPath(d.from);
    const entry = this.deleteEntry(left, move);
    onEntry?.(entry);
    // From a redo, the redo list isn't cleared for it (other undone changes
    // keep their redo); from a first delete it is, as for any new change.
    this.pushHistory(entry, { keepRedo: !opts.newChange });
    const msg = `${(err as Error)?.message ?? String(err)} ${left.length === 1 ? "1 note was" : `${left.length} notes were`} left in the trash; Undo brings ${left.length === 1 ? "it" : "them"} back.`;
    return Object.assign(new Error(msg), { leftMoved: left });
  }

  /** Bring deleted notes back from the trash (parents first). A note whose
   *  place was taken meanwhile (sync brought it back, say) is left in the
   *  trash; if none could come back it throws "conflict". */
  async restoreNotes(moved: readonly SecureTrashed[]): Promise<SecureTrashed[]> {
    const move = this.deps.move;
    if (!move) throw new Error("Restoring isn't available here.");
    if (!this.key || this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
    const back = [...moved].reverse().map((m) => ({ id: m.id, from: m.to, to: m.from }));
    const done = await this.runMoves(back, move, { skipTaken: true, reload: true });
    if (done === null) throw new SecureEditError("locked", "The secure folder is locked.");
    if (!done.length && back.length) throw new SecureEditError("conflict", "Those notes are back already, or their place is taken.");
    return done;                                       // (0.623.6: which came back, not a count)
  }

  /** Run a batch of moves as one save in flight (lock() waits for it).
   *  `skipTaken`: a move whose destination exists is skipped instead of
   *  failing the batch. `reload`: the moved-to paths are in this folder, so
   *  read them into the index; otherwise the moved-from paths leave it.
   *  Null when a lock began before it started. */
  private async runMoves(batch: { id: string; from: string; to: string }[], move: (from: string, to: string) => Promise<void>,
    opts: { skipTaken?: boolean; reload?: boolean } = {}): Promise<SecureTrashed[] | null> {
    const key = this.key;
    if (!key || this.isLocking) return null;
    const token = `\u0000moves:${++this.moveSeq}`;
    const done: SecureTrashed[] = [];
    // Saves already in flight to these notes, taken BEFORE this batch holds
    // their paths (below), or it would wait for itself.
    const prior = new Map(batch.map((m) => [m.from, this.inFlight.get(m.from)]));
    const run = (async () => {
      for (const m of batch) {
        // After any save to the same note.
        const pending = prior.get(m.from);
        if (pending) { try { await pending; } catch { /* its own error */ } }
        try {
          await move(m.from, m.to);
          done.push({ id: m.id, from: m.from, to: m.to });
        } catch (e) {
          // A restore skips a note whose place is taken, or (0.623.5) whose
          // trashed file is gone: neither can ever come back by retrying.
          const code = (e as { code?: string } | null)?.code;
          if (opts.skipTaken && (code === "exists" || code === "missing")) continue;
          // All or nothing: put back what this batch moved, newest first.
          // 0.623.2: one that can't be put back is reported on the error
          // (`leftMoved`), so the caller can still offer to undo it (blind
          // review: it was left in the trash with no way back from the UI).
          const left: SecureTrashed[] = [];
          for (const d of [...done].reverse()) { try { await move(d.to, d.from); } catch { left.push(d); } }
          if (e && typeof e === "object") {
            if (left.length) (e as { leftMoved?: SecureTrashed[] }).leftMoved = left.reverse();
            // 0.623.5: the failure was a move (not the reading-in after it).
            (e as { fromMove?: boolean }).fromMove = true;
          }
          throw e;
        }
      }
    })();
    // Held as a save in flight under every path it touches, so a save to one
    // of those notes waits for the move (and then finds the note gone) rather
    // than writing it back at its old place.
    const held = [token, ...batch.flatMap((m) => [m.from, m.to])];
    for (const p of held) this.inFlight.set(p, run);
    try { await run; } finally { for (const p of held) if (this.inFlight.get(p) === run) this.inFlight.delete(p); }
    if (this.key !== key) return done;                 // locked meanwhile: memory is cleared anyway
    for (const d of done) {
      if (opts.reload) await this.queueLoad(d.to);
      else { this.dropPath(d.from); }
    }
    this.changed();
    return done;
  }
  private moveSeq = 0;

  /** 0.623.0: add an undo entry (dropped once a lock has begun). */
  pushHistory(e: SecureHistoryEntry, opts: { keepRedo?: boolean } = {}): void {
    if (this.isLocking) return;
    this.history.push(e, opts);
    this.changed();                                    // the Undo button shows
  }

  /** 0.623.0: undo / redo the newest entry. Null when there was nothing to
   *  do (or the folder is locking). An entry that fails is dropped; its error
   *  is thrown. */
  async undo(): Promise<string | null> {
    if (this.isLocking) return null;
    if (this.editing) await this.endEdit();
    if (this.editing) return null;                     // a stuck edit has to be settled first
    try { return await this.history.undo(); } finally { if (!this.isLocked) this.changed(); }
  }
  async redo(): Promise<string | null> {
    if (this.isLocking) return null;
    if (this.editing) await this.endEdit();
    if (this.editing) return null;
    try { return await this.history.redo(); } finally { if (!this.isLocked) this.changed(); }
  }

  /** Lock: save the edit in progress first (into a new note when its note
   *  changed elsewhere or was deleted, so typed text is never lost), then
   *  refuse new saves and reads, wait until no save is in flight, zero the key
   *  copy and drop everything held in memory (index, bodies, problems, draft,
   *  edit, undo history) and tell listeners. The caller also locks the
   *  encryption service's key. Idempotent; concurrent calls share one lock. */
  lock(): Promise<void> {
    if (this.isLocked) return Promise.resolve();
    if (this.lockPromise) return this.lockPromise;
    this.rescuedEdit = null;
    this.lockPromise = (async () => {
      this.stopEditTimer();
      const e = this.editing;
      if (e && this.key) {
        try {
          // After any edit save already running, never alongside it.
          await this.editChain;
          await this.flushOnce(true);
          if (e.stuck && e.text !== e.saved) { await this.saveCopy(e, true); this.rescuedEdit = e.stuck; }
        } catch { /* the lock goes ahead; nothing more can be done here */ }
      }
      this.closing = true;
      while (this.inFlight.size) await Promise.allSettled([...this.inFlight.values()]);
      if (this.key) this.key.dek.fill(0);
      this.key = null;
      this.state = "locked";
      this.headers.clear();
      this.saveIds.clear();
      this.problemsByPath.clear();
      this.bodies.clear();
      this.draft = "";
      this.editing = null;
      this.history.clear();
      this.progress = { done: 0, total: 0 };
      this.changed();
      this.listeners.clear();
      this.editTextListeners.clear();
    })();
    return this.lockPromise;
  }
}
