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
 *  - the composer's unsent text (0.685.0: kept encrypted, deps.saveDraft).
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
  SECURE_TRASH_DIR, isSecureNotePath, secureKeyFor, secureNoteIdFromPath,
  type SecureExtension, type SecureFailure, type SecureKey, type SecureNoteHeader, type SecureNoteInput, type SecurePrefix,
  type SecureResult,
} from "./secure-note-format";
import type { ReadFrom, SecureNoteSave } from "./secure-note-store";
import { buildSecureTree, secureSubtreeIds, secureTitleFromBody, secureTrashRestorePlan, type SecureTreeNode } from "./secure-tree";
import { SecureHistory, type SecureHistoryEntry } from "./secure-history";
import { withBodyTags } from "./secure-tags";
import { applyHeaderPatch, isEmptyPatch, type SecureHeaderPatch } from "./secure-header-patch";
import {
  SECURE_FILE_MAX_BYTES, cleanSecureFileName, cleanSecureFileType, isSecureFilePath, newSecureFileId, secureFileIdFromPath,
  secureFilePath, secureFileTooBigMessage, secureFileTrashPath,
  type SecureFileInfo, type SecureFileRef,
} from "./secure-file-format";
import { ROOT_ID } from "./types";

/** 0.623.0: why an edit couldn't be saved. "conflict": the note was changed
 *  (another device, another tab) since the version the edit started from;
 *  "gone": it was deleted; "locked": the folder locked. */
/** What a lock did with the edit in progress, in words (folder name only:
 *  notices are kept in the notification log). `locked`: the folder was locked
 *  (the "Replace key" hold says it without "locked"). */
export function secureRescueWords(folder: string, how: "conflict" | "gone" | "failed" | "lost", locked: boolean, lostWhy: "conflict" | "gone" | "failed" | null = null): string {
  const name = folder.split("/").pop() || folder;
  const head = locked ? `“${name}” locked. Your edit` : `Your edit in “${name}”`;
  // Fix review 2: what the note holds depends on why the edit was stuck.
  if (how === "lost") {
    const tail = lostWhy === "gone" ? "Its note had been deleted." : lostWhy === "conflict" ? "The note keeps the version saved somewhere else." : "The note keeps its last saved version.";
    return `${locked ? `“${name}” locked, but your last edit` : `Your last edit in “${name}”`} couldn't be saved, and it's gone. ${tail}`;
  }
  if (how === "failed") return `${head} couldn't be saved over its note, so it was saved as a new note.`;
  return `${head} was saved as a new note, because the note had been ${how === "gone" ? "deleted" : "changed somewhere else"}.`;
}

/** Confirming round (e): the notice for a lock that cleared the new-note box.
 *  0.685.0: its text is kept now, so only when that failed, or for its files. */
export function secureDraftClearedWords(folder: string, locked: boolean, what: "text" | "files"): string {
  const name = folder.split("/").pop() || folder;
  return `${locked ? `“${name}” locked. The` : `“${name}” closed. The`} note you hadn't added yet (in the box for a new note) ${what === "text" ? "couldn't be kept, and it's gone" : "lost the files you'd added to it. Its text is kept, encrypted"}.`;
}

export class SecureEditError extends Error {
  constructor(readonly kind: "conflict" | "gone" | "locked", message: string) { super(message); }
}

/** 0.648.0 (blind review G1): the store refused a save because the file on
 *  disk isn't the version the save expected (SecureNoteSave.expectSaveId):
 *  "conflict" (another version is there) or "gone" (nothing is). Null for any
 *  other error. Read here, not imported, so this module needs no store. */
function saveRefusal(err: unknown): "conflict" | "gone" | null {
  const c = (err as { code?: unknown } | null)?.code;
  return err instanceof Error && (c === "conflict" || c === "gone") ? c : null;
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
 *  (cached) is exactly this; `force`: overwrite whatever is there.
 *  `expectFrom` (0.631.0): read the expected save id when the save RUNS, not
 *  when it was asked for (an edit's autosave: a file attached to the note
 *  while the save waited moves the edit's expected id on). */
export interface SecureUpdateOpts { expect?: string; expectText?: string; force?: boolean; expectFrom?: () => string }

/** What the session needs from the vault and the note store. */
export interface SecureSessionDeps {
  /** Every `.stashsec` file directly in `folder` (vault paths). */
  listNotes(folder: string): string[];
  notePath(folder: string, noteId: string): string;
  inspect(path: string): Promise<SecureResult<SecurePrefix>>;
  readHeader(path: string, key: SecureKey): Promise<SecureResult<{ prefix: SecurePrefix; header: SecureNoteHeader } & ReadFrom>>;
  read(path: string, key: SecureKey): Promise<SecureResult<{ prefix: SecurePrefix; header: SecureNoteHeader; body: string } & ReadFrom>>;
  /** Fix review 4 (round 2 (e)): where `folder`'s writes go now (a folder
   *  renamed while open: its new place; see main.ts deps.write). Optional:
   *  without it, the folder itself. */
  writesGoTo?(folder: string): string;
  /** 0.648.0 (G1): `note.expectSaveId` names the version on disk the save
   *  replaces (SecureNoteSave); a file that isn't that one is refused with an
   *  error whose `code` is "conflict" or "gone", nothing written. */
  write(folder: string, key: SecureKey, note: SecureNoteSave): Promise<{ path: string; prefix: SecurePrefix }>;
  /** 0.623.0: timers for the edit autosave (the plugin passes the window's;
   *  tests pass their own). Without them an edit saves only when flushed. */
  setTimer?(fn: () => void, ms: number): number;
  clearTimer?(handle: number): void;
  /** 0.623.0: where a deleted note goes (`<folder>/_trash/<id>.stashsec`),
   *  and the move there and back (bytes unchanged; an existing destination
   *  is refused with an error whose `code` is "exists"). */
  trashPath?: (folder: string, noteId: string) => string;
  move?: (from: string, to: string) => Promise<void>;
  /** 0.625.0: delete a file in the folder's trash for good, with its hidden
   *  `.bak` (Obsidian's "Deleted files" setting decides where it goes; it
   *  stays sealed). */
  purge?: (path: string) => Promise<void>;
  /** 0.631.0: attached files (secure-file-store.ts): write one (once, never
   *  replacing), open one, move one (trash and back; `code` "exists" /
   *  "missing" like `move`), whether one is there, every `.stashatt` directly
   *  in a folder, and delete one for good (still sealed). */
  writeFile?: (folder: string, key: SecureKey, info: SecureFileInfo, data: Uint8Array) => Promise<{ path: string }>;
  readFile?: (path: string, key: SecureKey) => Promise<SecureResult<{ info: SecureFileInfo; data: Uint8Array }>>;
  moveFile?: (from: string, to: string) => Promise<void>;
  fileExists?: (path: string) => Promise<boolean>;
  listFiles?(dir: string): string[];
  purgeFile?: (path: string) => Promise<void>;
  /** 0.685.0: the new-note box's unsent text, kept encrypted on this device
   *  (secure-drafts.ts; a folder renamed while open: under its new name).
   *  Without them it's in memory only. */
  saveDraft?(folder: string, key: SecureKey, text: string): Promise<void>;
  loadDraft?(folder: string, key: SecureKey): Promise<{ text: string; current: boolean } | null>;
  /** 0.721.0: the Draft history (draft-history.ts encrypts it with the folder's key). */
  typed?(who: object, folder: string, text: string): void;
  sent?(folder: string, text: string): void;
  leftBox?(who: object): void;
}

/** 0.623.0: one note a delete moved, for its undo. */
export interface SecureTrashed { id: string; from: string; to: string }

/** 0.625.0: one deleted note in the folder's trash (header only, memory only). */
export interface SecureTrashItem { id: string; path: string; header: SecureNoteHeader }

/** 0.625.0: what a restore from the trash screen did. `taken`: left in the
 *  trash because a note with that id is in the folder again (sync brought it
 *  back); `gone`: its file had gone from the trash meanwhile; `toTop`: came
 *  back at the folder's top level, because the note it was in isn't there. */
export interface SecureRestoreResult { restored: SecureTrashed[]; taken: number; gone: number; toTop: number }

/** A note that couldn't be opened, for the "couldn't be opened" Details list.
 *  `reason` is the store's failure, or "conflict-copy" for a file whose name
 *  isn't a note id (a sync conflict copy). */
export interface SecureProblem {
  path: string; reason: SecureFailure | "conflict-copy"; detail: string;
  /** 0.669.5: the note is shown all the same, from a copy kept next to its file. */
  shown?: true;
}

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
  /** Confirming round 4 (e), 0.648.13: notes this session first knew through a
   *  stand-in read, and that version (recordSave, standInFlag). */
  private standIns = new Map<string, string>();
  /** 0.635.0: notes in the list whose file is sealed with an OLDER key of the
   *  ring (Replace key not finished, or a device still on the old key wrote
   *  them since). Settings offers Continue while there are some. */
  private oldKeyIds = new Set<string>();
  /** 0.648.0 (blind review G4): note id → the unknown non-critical prefix
   *  extensions of the version indexed (only notes that have any). The
   *  format keeps them: every re-seal of the note carries them on. */
  private prefixExts = new Map<string, SecureExtension[]>();
  /** Confirming round 4 (e), 0.648.13: `fromBackup` = read as a stand-in
   *  (the store's readWith). A note this session first knows through a
   *  stand-in is marked (standIns), and only its saves tell the store so
   *  (SecureNoteSave.expectStandIn); a stand-in of the version already known
   *  from the file itself leaves that as it was. */
  private recordSave(id: string, prefix: SecurePrefix, fromBackup = false): void {
    if (!fromBackup) this.standIns.delete(id);
    else if (this.saveIds.get(id) !== prefix.saveId) this.standIns.set(id, prefix.saveId);
    this.saveIds.set(id, prefix.saveId);
    if (this.key && prefix.keyId !== this.key.keyId) this.oldKeyIds.add(id); else this.oldKeyIds.delete(id);
    if (prefix.extensions?.length) this.prefixExts.set(id, prefix.extensions); else this.prefixExts.delete(id);
  }
  /** Confirming round 4 (e), 0.648.13: `{ expectStandIn: true }` when this
   *  session first knew `id` at version `saveId` through a stand-in. */
  private standInFlag(id: string, saveId: string | null | undefined): { expectStandIn?: true } {
    return saveId && this.standIns.get(id) === saveId ? { expectStandIn: true } : {};
  }
  /** The extensions to carry into a re-seal of `id` (none: left out). */
  private extsFor(exts: readonly SecureExtension[] | undefined): { extensions?: SecureExtension[] } {
    return exts?.length ? { extensions: [...exts] } : {};
  }
  /** 0.635.0: how many listed notes are still sealed with an older key. */
  oldKeyNoteCount(): number { return this.oldKeyIds.size; }
  /** path → why it couldn't be opened. */
  private problemsByPath = new Map<string, SecureProblem>();
  readonly bodies: BodyCache;
  /** The composer's unsent text. 0.685.0: kept encrypted a moment after the last
   *  keystroke and on lock, and back when the folder opens again. */
  get draft(): string { return this.draftText; }
  /** The new-note box lost focus: the Draft history takes the last characters. */
  leftBox(): void { this.deps.leftBox?.(this); }
  set draft(text: string) {
    if (text === this.draftText) return;
    this.draftText = text;
    if (!this.isLocking) this.deps.typed?.(this, this.folder, text);
    this.stageDraft();
  }
  private draftText = "";
  /** Text being sent: not in the box any more, and in no note yet. */
  private sendingText = "";
  /** 0.685.3: text kept earlier that couldn't be put in the box (it couldn't be
   *  read when the folder opened, or something was typed by then). It stays kept,
   *  and is in the box the next time. */
  private earlierText = "";
  private sendRun: Promise<void> | null = null;
  /** What's on disk (null: not known). */
  private draftOnDisk: string | null = null;
  private draftRead = false;
  private draftTimer: number | null = null;
  private draftChain: Promise<void> = Promise.resolve();
  private unsent(): string { return [this.earlierText, this.sendingText, this.draftText].filter((t) => t.trim()).join("\n"); }
  private stageDraft(): void {
    if (!this.deps.saveDraft || !this.deps.setTimer || this.isLocking) return;
    if (this.draftTimer !== null) this.deps.clearTimer?.(this.draftTimer);
    this.draftTimer = this.deps.setTimer(() => {
      this.draftTimer = null;
      void this.keepDraft().catch((e: unknown) => console.warn("[Stashpad] couldn't keep a secure folder's unsent text yet", e));
    }, SecureSession.AUTOSAVE_MS);
  }
  /** Write the unsent text, if it changed. One at a time. */
  private keepDraft(): Promise<void> {
    const run = this.draftChain.catch(() => { /* its own caller's */ }).then(async () => {
      const key = this.key;
      if (!this.unsent() && !this.draftRead) return;     // locked while opening: what's kept stays
      if (key && !this.draftRead && this.deps.loadDraft) {   // never over something that wasn't read
        const kept = await this.deps.loadDraft(this.folder, key);
        if (!this.draftRead) { this.draftRead = true; this.setEarlier(kept?.text); }
      }
      const text = this.unsent();
      if (!key || !this.deps.saveDraft || text === this.draftOnDisk) return;
      this.draftOnDisk = null;
      await this.deps.saveDraft(this.folder, key, text);
      this.draftOnDisk = text;
    });
    this.draftChain = run;
    run.catch(() => { /* handled by the caller; the chain itself isn't an unhandled rejection */ });
    return run;
  }
  private setEarlier(text: string | undefined): void { if (text && text !== this.draftText) this.earlierText = text; }
  /** 0.685.0: save a new note whose text left the box. Until it's in, the text
   *  still counts as unsent: a lock that refuses the save keeps it. */
  async sendNote(note: SecureNoteInput, text: string): Promise<void> {
    this.sendingText = text;
    const run = (async () => {
      try { await this.saveNote(note); this.sendingText = ""; this.deps.sent?.(this.folder, text); }
      catch (e) { if (!this.isLocking) this.sendingText = ""; throw e; }
    })();
    this.sendRun = run;
    try { await run; } finally { if (this.sendRun === run) this.sendRun = null; this.stageDraft(); }
  }
  /** 0.623.0: the note being edited, or null (memory only). */
  editing: SecureEdit | null = null;
  /** 0.623.0: undo / redo for this folder (memory only, cleared on lock). */
  readonly history: SecureHistory;
  /** 0.623.0: set by lock() when the edit it saved had to go into a NEW note
   *  (the note had changed elsewhere, or was deleted), so the caller can say
   *  so. Read after lock() resolves. Round 2 (e): "failed" = saving it over
   *  its note failed (a write error), so it went into a new note; "lost" =
   *  that failed too, and the text is gone with the lock (the caller says so;
   *  plain text never stays behind). */
  rescuedEdit: "conflict" | "gone" | "failed" | "lost" | null = null;
  /** With rescuedEdit "lost": why the edit couldn't go over its note. */
  rescueLostWhy: "conflict" | "gone" | "failed" | null = null;
  /** Confirming round (e): what the lock cleared in the new-note box, so the
   *  caller says so: its text (it couldn't be kept), or only its files. Read
   *  after lock() resolves. */
  clearedDraft: "text" | "files" | false = false;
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
    // Our own copy. 0.635.0: with copies of the older keys too (Replace key's
    // read-only ring: notes and files sealed with one still open; every write
    // seals with the current key). All zeroed on lock.
    this.key = { keyId: key.keyId, dek: key.dek.slice(), previous: (key.previous ?? []).map((k) => ({ keyId: k.keyId, dek: k.dek.slice() })) };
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
  /** Locked, or a lock has begun (no new save or read starts). 0.648.0 (blind
   *  review V3): from the moment lock() is called, while it still saves the
   *  edit in progress, so screens showing the folder's text close at once. */
  get isLocking(): boolean { return this.lockBegun || this.closing || this.state === "locked"; }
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
    if (this.deps.loadDraft) {
      const kept = await this.deps.loadDraft(this.folder, this.key).catch((e: unknown) => { console.warn("[Stashpad] couldn't read a secure folder's unsent text", e); return undefined; });
      if (this.isLocked || this.closing) return;
      if (kept === undefined || this.draftRead) { /* asked again before anything is written; or that already happened */ }
      else if (!kept) { this.draftRead = true; if (!this.draftText) this.draftOnDisk = ""; }
      else if (this.draftText) { this.draftRead = true; this.setEarlier(kept.text); this.stageDraft(); }
      else {
        this.draftRead = true;
        this.draftText = kept.text;
        if (kept.current) this.draftOnDisk = kept.text; else this.stageDraft();
      }
    }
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
  /** 0.628.0: a note's version in this session: it goes up whenever the note
   *  is saved, changed elsewhere or deleted (Find reuses what it worked out
   *  for a note only while this stays the same). Read-only. */
  noteVersion(id: string): number { return this.gen(id); }
  /** path → the load of it in progress; loads of one file run one at a time,
   *  so a newer event's read never loses to an older one finishing later. */
  private loads = new Map<string, Promise<boolean>>();
  /** Set by lock() before it waits: no new save or read starts. */
  private closing = false;
  /** 0.648.0 (V3): set the moment lock() is called (before it saves the edit
   *  in progress, which `closing` waits for). */
  private lockBegun = false;
  /** Fix review (G3): set by lock() after its re-saves: the edit box's text
   *  is taken no more, so the last save has all of it. */
  private editFrozen = false;
  private lockPromise: Promise<void> | null = null;

  /** Load `path` after any load of it in progress and any save to it.
   *  Confirming round (e): both captured NOW, when the load is queued. A save
   *  queued after it waits for it (runUpdate), so looking for the save later
   *  (after the previous load) made the two wait on each other for good: the
   *  edit was never saved and lock() never ended (key kept, text in memory).
   *  Everything waits only on what was queued before it. */
  private queueLoad(path: string): Promise<boolean> {
    const prevLoad = this.loads.get(path);
    const pending = this.inFlight.get(path);
    const run = (async () => {
      if (prevLoad) { try { await prevLoad; } catch { /* its own error */ } }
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
        this.standIns.delete(id);                      // 0.669.0: the file itself holds that version now
        return this.clearProblem(path);                // unchanged (our own save, or a no-op event)
      }
      if (!secureKeyFor(key, pre.value.keyId)) {           // 0.635.0: or an older key of the ring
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
      return this.failOrKeep(id, path, r.reason, r.detail);
    }
    if (this.olderBackup(id, r.value)) {
      // Confirming round 2 (e): the file is damaged (a newer version still
      // arriving, say) and its backup is OLDER than the version this session
      // already has: not shown, and the entry stays as it was (a save from it
      // is refused as changed elsewhere). Read again on the file's next change.
      return this.setProblem({ path, reason: "truncated", detail: "can't be read right now (damaged, or perhaps still arriving by sync); the older copy kept from before isn't shown" });
    }
    this.headers.set(id, r.value.header);
    this.recordSave(id, r.value.prefix, r.value.fromBackup);
    this.bodies.delete(id);
    if (r.value.fromBackup) this.noteStandIn(path, r.value.damage);
    else this.problemsByPath.delete(path);
    this.bump(id);
    this.watchRepair(id, path, r.value.repair);
    return true;
  }
  /** 0.669.0: a file cut short, shown from its staged copy, that couldn't be
   *  repaired: say so, or nothing did until the next save. A repair that worked,
   *  or a version that landed instead, has its own file event. */
  private watchRepair(id: string, path: string, repair: Promise<boolean> | undefined): void {
    const key = this.key, g = this.gen(id);
    const stale = (): boolean => this.key !== key || this.closing || this.gen(id) !== g;
    void repair?.then(async (worked) => {
      if (worked || stale()) return;
      const now = await this.deps.inspect(path);
      if (stale() || now.ok || now.reason !== "truncated") return;
      if (this.setProblem({ path, reason: "truncated", detail: "its file is cut short and couldn't be repaired yet; the whole copy kept next to it is shown", shown: true })) this.changed();
    }).catch(() => { /* the next read looks again */ });
  }

  /** 0.669.4: a note shown from the copy kept before its last save: its file is
   *  damaged, and the text may be an older one, so it's a problem from the first
   *  look. A read error already listed stays until the file itself reads. */
  private noteStandIn(path: string, damage: SecureFailure | undefined): void {
    const cur = this.problemsByPath.get(path);
    if (cur?.reason === "io") { this.setProblem({ ...cur, shown: true }); return; }
    this.setProblem({ path, reason: damage ?? "truncated", detail: "its file is damaged; the copy kept from before its last save is shown", shown: true });
  }
  private setProblem(p: SecureProblem): boolean {
    const cur = this.problemsByPath.get(p.path);
    if (cur && cur.reason === p.reason && cur.detail === p.detail && cur.shown === p.shown) return false;
    this.problemsByPath.set(p.path, p);
    return true;
  }
  private clearProblem(path: string): boolean {
    return this.problemsByPath.delete(path);
  }
  /** Confirming round 2 (e): a read answered from the hidden backup, of a
   *  version other than the one this session last had for the note (which
   *  came later: the backup is never newer than what replaced it). */
  private olderBackup(id: string, v: { fromBackup?: boolean; prefix: { saveId: string } }): boolean {
    return !!v.fromBackup && this.saveIds.has(id) && this.saveIds.get(id) !== v.prefix.saveId;
  }
  /** Confirming round 2 (e): a read that failed with an I/O error (a network
   *  share's hiccup) on a note already listed keeps it listed: dropping it made
   *  the edit's next save say "deleted somewhere else". Fix review 1: the error
   *  is still noted (cleared by the next good read), so one that persists
   *  shows. Anything else fails it (by design: an unreadable note leaves the
   *  list and shows among the problems; fix review 6 of 0.648.8, Known). */
  private failOrKeep(id: string, path: string, reason: SecureFailure, detail: string): boolean {
    if (reason === "io" && this.headers.has(id)) {
      const shown = this.problemsByPath.get(path)?.shown;   // 0.669.6: still shown from its copy
      return this.setProblem({ path, reason, detail, ...(shown ? { shown } : {}) });
    }
    return this.failId(id, path, reason, detail);
  }
  /** A note that was readable (or new) now isn't: out of the list, into problems. */
  private failId(id: string, path: string, reason: SecureFailure, detail: string): boolean {
    const had = this.headers.delete(id);
    this.saveIds.delete(id);
    this.standIns.delete(id);
    this.oldKeyIds.delete(id);
    this.prefixExts.delete(id);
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
      this.standIns.delete(id);
      this.oldKeyIds.delete(id);
      this.prefixExts.delete(id);
      this.bodies.delete(id);
      this.bump(id);
    }
    return changed;
  }

  /** A vault event for a file in this folder or its trash. `oldPath` for a
   *  rename. */
  async fileEvent(kind: "create" | "modify" | "delete" | "rename", path: string, oldPath?: string): Promise<void> {
    if (this.isLocked || this.closing) return;
    let changed = false;
    if (kind === "rename" && oldPath && this.inFolder(oldPath)) changed = this.dropPath(oldPath) || changed;
    if (this.inFolder(path)) {
      if (kind === "delete") changed = this.dropPath(path) || changed;
      else changed = (await this.queueLoad(path)) || changed;
    }
    // 0.625.0: the trash. Read into the trash index only once the Deleted
    // notes screen asked for it; before that, only whether the trash has any
    // files matters (the bar's Deleted notes button).
    const touchesTrash = this.inTrash(path) || (kind === "rename" && !!oldPath && this.inTrash(oldPath));
    if (touchesTrash) {
      if (this.trashIdx) {
        if (kind === "rename" && oldPath && this.inTrash(oldPath)) changed = this.dropTrashPath(oldPath) || changed;
        if (this.inTrash(path)) {
          if (kind === "delete") changed = this.dropTrashPath(path) || changed;
          else changed = (await this.queueTrashLoad(path)) || changed;
        }
      }
      changed = this.noteTrashCount() || changed;
    }
    // 0.631.0: an attached file arriving in or leaving the trash only changes
    // whether the trash has anything (the bar's button).
    if (this.inTrashFiles(path) || (!!oldPath && this.inTrashFiles(oldPath))) changed = this.noteTrashCount() || changed;
    if (changed && !this.isLocked) this.changed();
  }

  // ------------------------------------------------------------ 0.625.0 trash
  // The Deleted notes screen. Deleted notes sit in `<folder>/_trash/`, still
  // sealed (trashNotes). Their HEADERS are read (never their bodies) into an
  // index of their own when the screen first asks (loadTrash), kept up to date
  // from vault events and this session's own moves, and dropped on lock like
  // everything else. Titles stay in memory only.

  /** The folder's trash subfolder. */
  get trashDir(): string { return this.folder ? `${this.folder}/${SECURE_TRASH_DIR}` : SECURE_TRASH_DIR; }

  /** A `.stashsec` path directly in this folder's trash. */
  private inTrash(path: string): boolean {
    if (!isSecureNotePath(path)) return false;
    const i = path.lastIndexOf("/");
    return (i < 0 ? "" : path.slice(0, i)) === this.trashDir;
  }

  /** id → the deleted note's file and header; null until loadTrash. */
  private trashIdx: Map<string, { path: string; header: SecureNoteHeader; saveId: string }> | null = null;
  private trashProblemsByPath = new Map<string, SecureProblem>();
  private trashGens = new Map<string, number>();
  private trashLoads = new Map<string, Promise<boolean>>();
  private trashLoading: Promise<void> | null = null;
  /** The trash has been read (loadTrash finished). */
  trashReady = false;
  /** Deleted notes read so far / to read, while the trash loads. */
  trashProgress = { done: 0, total: 0 };
  /** Whether the trash had files when last looked (the bar's button). */
  private trashHadFiles: boolean | null = null;

  /** How many files are in the folder's trash (vault index; nothing read).
   *  0.631.0: attached files there count too (Empty deletes them). */
  trashFileCount(): number {
    return this.isLocking ? 0 : this.deps.listNotes(this.trashDir).length + (this.deps.listFiles?.(this.trashDir).length ?? 0);
  }
  /** Whether the trash holds any file (the bar's Deleted notes button). */
  trashHasFiles(): boolean {
    this.trashHadFiles = this.trashFileCount() > 0;
    return this.trashHadFiles;
  }
  /** After a trash event: whether the button's answer flipped (a redraw is
   *  needed). One redraw per flip, not per file (a delete of 500 notes sends
   *  500 events). */
  private noteTrashCount(): boolean {
    const was = this.trashHadFiles;
    const now = this.trashFileCount() > 0;
    this.trashHadFiles = now;
    return was !== now;
  }

  private trashGen(path: string): number { return this.trashGens.get(path) ?? 0; }
  private bumpTrash(path: string): void { this.trashGens.set(path, this.trashGen(path) + 1); }

  /** Read every deleted note's header into the trash index (once; later
   *  changes arrive as events). Notes that can't be opened go to
   *  trashProblems(). */
  loadTrash(onProgress?: () => void): Promise<void> {
    if (this.trashLoading) return this.trashLoading;
    const key = this.key;
    if (!key || this.isLocking) return Promise.resolve();
    this.trashIdx = new Map();
    this.trashProblemsByPath.clear();
    this.trashReady = false;
    const run = (async () => {
      const paths = this.deps.listNotes(this.trashDir).filter((p) => this.inTrash(p));
      this.trashProgress = { done: 0, total: paths.length };
      for (const p of paths) {
        if (this.key !== key || this.isLocking) return;
        await this.queueTrashLoad(p);
        this.trashProgress.done++;
        onProgress?.();
      }
      if (this.key !== key || this.isLocking) return;
      this.trashReady = true;
      this.noteTrashCount();
      this.changed();
    })();
    this.trashLoading = run;
    return run;
  }

  /** Every deleted note read so far (copies; the headers are shared). */
  trashList(): SecureTrashItem[] {
    return [...(this.trashIdx?.entries() ?? [])].map(([id, e]) => ({ id, path: e.path, header: e.header }));
  }
  /** Files in the trash that couldn't be opened. */
  trashProblems(): SecureProblem[] {
    return [...this.trashProblemsByPath.values()].sort((a, b) => a.path.localeCompare(b.path));
  }
  /** The trash's own tree (deleted notes whose parent isn't deleted too are
   *  its top level). */
  trashTree(): Map<string, SecureTreeNode> {
    return buildSecureTree(this.trashList().map((t) => t.header));
  }
  /** What restoring `ids` would bring back (see secureTrashRestorePlan). */
  planTrashRestore(ids: readonly string[]): { ids: string[]; ancestors: number } {
    return secureTrashRestorePlan(this.trashTree(), ids);
  }

  /** Load one trash file after any load of it in progress and any move of it. */
  private queueTrashLoad(path: string): Promise<boolean> {
    const prevLoad = this.trashLoads.get(path);
    const run = (async () => {
      if (prevLoad) { try { await prevLoad; } catch { /* its own error */ } }
      const pending = this.inFlight.get(path);
      if (pending) { try { await pending; } catch { /* the move's own error */ } }
      return this.loadTrashPath(path);
    })();
    this.trashLoads.set(path, run);
    run.finally(() => { if (this.trashLoads.get(path) === run) this.trashLoads.delete(path); }).catch(() => { /* the caller's */ });
    return run;
  }

  /** (Re)read one trash file's header. Returns whether anything changed. */
  private async loadTrashPath(path: string): Promise<boolean> {
    const key = this.key;
    if (!key || this.closing || !this.trashIdx) return false;
    const id = secureNoteIdFromPath(path);
    if (!id) return this.setTrashProblem({ path, reason: "conflict-copy", detail: "a copy made by a sync conflict (its name isn't a note id)" });
    const g = this.trashGen(path);
    const stale = (): boolean => this.key !== key || this.closing || !this.trashIdx || this.trashGen(path) !== g;
    const pre = await this.deps.inspect(path);
    if (stale()) return false;
    if (pre.ok) {
      const cur = this.trashIdx.get(id);
      if (cur && cur.path === path && cur.saveId === pre.value.saveId) return this.trashProblemsByPath.delete(path);
      if (!secureKeyFor(key, pre.value.keyId)) return this.failTrash(id, path, "other-key", "sealed with a different folder key");
    } else if (pre.reason === "missing") {
      return this.dropTrashPath(path);
    } else if (pre.reason === "id-mismatch") {
      return this.failTrash(id, path, pre.reason, pre.detail);
    }
    const r = await this.deps.readHeader(path, key);
    if (stale()) return false;
    if (!r.ok) {
      if (r.reason === "missing") return this.dropTrashPath(path);
      return this.failTrash(id, path, r.reason, r.detail);
    }
    this.trashIdx.set(id, { path, header: r.value.header, saveId: r.value.prefix.saveId });
    this.trashProblemsByPath.delete(path);
    this.bumpTrash(path);
    return true;
  }

  private setTrashProblem(p: SecureProblem): boolean {
    const cur = this.trashProblemsByPath.get(p.path);
    if (cur && cur.reason === p.reason && cur.detail === p.detail) return false;
    this.trashProblemsByPath.set(p.path, p);
    return true;
  }
  private failTrash(id: string, path: string, reason: SecureFailure, detail: string): boolean {
    const cur = this.trashIdx?.get(id);
    const had = !!cur && cur.path === path;
    if (had) this.trashIdx!.delete(id);
    this.bumpTrash(path);
    return this.setTrashProblem({ path, reason, detail }) || had;
  }
  /** The trash file is gone (restored, deleted for good, synced away). */
  private dropTrashPath(path: string): boolean {
    let changed = this.trashProblemsByPath.delete(path);
    const id = secureNoteIdFromPath(path);
    const cur = id ? this.trashIdx?.get(id) : undefined;
    if (id && cur && cur.path === path) { this.trashIdx!.delete(id); changed = true; }
    this.bumpTrash(path);
    return changed;
  }

  /** 0.625.0: restore deleted notes from the Deleted notes screen. Each of
   *  `ids` comes back with the deleted notes inside it, and the deleted notes
   *  it was in (planTrashRestore), parents first, byte for byte (no
   *  re-sealing). One that can't come back (its place is taken, or its file
   *  went meanwhile) stays where it is and is counted. Adds one undo entry
   *  ("Restore N notes": undo sends them back to the trash).
   *  `maxAncestors`: how many notes-it-was-in the person agreed to bring
   *  back (the screen's question); a plan that grew meanwhile is refused. */
  restoreFromTrash(ids: readonly string[], onEntry?: (e: SecureHistoryEntry) => void,
    opts: { maxAncestors?: number } = {}): Promise<SecureRestoreResult> {
    return this.track(this.restoreFromTrashNow(ids, onEntry, opts));
  }
  private async restoreFromTrashNow(ids: readonly string[], onEntry: ((e: SecureHistoryEntry) => void) | undefined,
    opts: { maxAncestors?: number }): Promise<SecureRestoreResult> {
    const move = this.deps.move;
    if (!move) throw new Error("Restoring isn't available here.");
    if (!this.key || this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
    if (!this.trashIdx) throw new Error("The deleted notes haven't been read yet.");
    // 0.625.0 (blind review): planned with nothing in flight, and no await
    // between the plan and runMoves holding the paths (trashNotes' rule). A
    // delete of the note's parent still running would otherwise finish after
    // the note came back, leaving it pointing at a parent in the trash; once
    // it has finished, the plan includes that parent.
    while (this.inFlight.size) await Promise.allSettled([...this.inFlight.values()]);
    if (!this.key || this.isLocking || !this.trashIdx) throw new SecureEditError("locked", "The secure folder is locked.");
    const plan = this.planTrashRestore(ids);
    if (opts.maxAncestors !== undefined && plan.ancestors > opts.maxAncestors) {
      throw new SecureEditError("conflict", "The deleted notes changed meanwhile. Look again, then restore.");
    }
    // As trashNotes records them (from: the note's place, to: the trash),
    // deepest first; restoreNotes reverses that.
    const moved: SecureTrashed[] = [];
    for (const id of plan.ids) {
      const t = this.trashIdx.get(id);
      if (t) moved.push({ id, from: this.deps.notePath(this.folder, id), to: t.path });
    }
    const empty: SecureRestoreResult = { restored: [], taken: 0, gone: 0, toTop: 0 };
    if (!moved.length) return empty;
    const skipped: { id: string; code: string }[] = [];
    let done: SecureTrashed[];
    try {
      done = await this.restoreNotes(moved, skipped);
    } catch (err) {
      // A move failed and the ones already back couldn't all be put in the
      // trash again (`leftMoved`): those are restored. Read them in now (the
      // list shows them; they can be deleted again as usual), then report.
      const left = (err as { leftMoved?: SecureTrashed[] } | null)?.leftMoved ?? [];
      for (const d of left) { try { await this.queueLoad(d.to); } catch { /* its file event reads it in */ } }
      if (left.length && !this.isLocked) this.changed();
      throw err;
    }
    const back = new Set(done.map((d) => d.id));
    const restored = moved.filter((m) => back.has(m.id));
    const entry = this.deleteEntry(restored, move, "restore");
    if (!this.isLocking) onEntry?.(entry);
    this.pushHistory(entry);
    let toTop = 0;
    for (const m of restored) {
      const p = this.headers.get(m.id)?.parent;
      if (p && p !== ROOT_ID && !this.headers.has(p)) toTop++;
    }
    return {
      restored,
      taken: skipped.filter((s) => s.code === "exists").length,
      gone: skipped.filter((s) => s.code === "missing").length,
      toTop,
    };
  }

  /** 0.625.0: the trash files "Delete forever" on `ids` takes: each with
   *  every deleted note inside it (not the notes it was in). Worked out when
   *  the question is asked, so the purge deletes exactly what was counted
   *  (blind review: worked out after the confirm, a note arriving meanwhile
   *  would be deleted unseen). */
  trashPurgePaths(ids: readonly string[]): string[] {
    if (!this.trashIdx) return [];
    return secureSubtreeIds(this.trashTree(), ids).map((id) => this.trashIdx!.get(id)?.path).filter((p): p is string => !!p);
  }
  /** Every file in the trash now ("Empty", the unreadable ones too). */
  trashAllPaths(): string[] {
    return this.isLocking ? [] : this.deps.listNotes(this.trashDir).filter((p) => this.inTrash(p));
  }

  /** 0.625.0: delete these trash files for good (from trashPurgePaths /
   *  trashAllPaths, taken when the question was asked; anything not in this
   *  folder's trash is skipped). They go where Obsidian's "Deleted files"
   *  setting sends them, still sealed. Not undoable; undo entries that would
   *  bring one back skip it. Held like a move, so a restore or lock waits for
   *  it. `gone`: files no longer there (restored or deleted elsewhere
   *  meanwhile; the store's "missing"), not counted as deleted. */
  async purgeTrash(paths: readonly string[], opts: { looseFiles?: readonly string[]; onFiles?: (purged: number) => void } = {}):
    Promise<{ purged: number; failed: number; gone: number }> {
    const purge = this.deps.purge;
    if (!purge) throw new Error("Deleting for good isn't available here.");
    if (!this.key || this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
    const list = [...new Set(paths)].filter((p) => this.inTrash(p));
    // 0.631.0: the deleted notes' files go with them (worked out now, from
    // the trash index, before the notes are gone). `looseFiles` (Empty): the
    // trash's files on no note, as COUNTED when the question was asked
    // (trashRemovedFiles), by path (a sync conflict copy has no id).
    const files = this.trashFilesOf(list);
    const loose = [...new Set(opts.looseFiles ?? [])].filter((p) => this.inTrashFiles(p));
    if (!list.length) {
      // (Not `onFiles?.(await …)`: an optional call skips its arguments too.)
      const n = await this.purgeFileSet(files, loose);
      opts.onFiles?.(n);
      return { purged: 0, failed: 0, gone: 0 };
    }
    const token = `\u0000purge:${++this.moveSeq}`;
    const prior = new Map(list.map((p) => [p, this.inFlight.get(p)]));
    let purged = 0, failed = 0, gone = 0;
    const run = (async () => {
      for (const p of list) {
        const pending = prior.get(p);
        if (pending) { try { await pending; } catch { /* its own error */ } }
        try {
          await purge(p);
          purged++;
          this.dropTrashPath(p);
        } catch (e) {
          if ((e as { code?: string } | null)?.code === "missing") { gone++; this.dropTrashPath(p); }
          else failed++;
        }
      }
    })();
    const held = [token, ...list];
    for (const p of held) this.inFlight.set(p, run);
    try { await run; } finally { for (const p of held) if (this.inFlight.get(p) === run) this.inFlight.delete(p); }
    // 0.631.0: then the files (a note that failed to go keeps its files: only
    // files no note lists, in the folder or still in the trash, go).
    if ((files.length || loose.length) && this.key && !this.isLocking) {
      try {
        const n = await this.purgeFileSet(files, loose);
        opts.onFiles?.(n);
      } catch { /* sealed leftovers; Empty takes them later */ }
    }
    this.noteTrashCount();
    if (!this.isLocked) this.changed();
    return { purged, failed, gone };
  }

  // ------------------------------------------------- 0.631.0: attached files
  // Each attached file is its own sealed `.stashatt` (secure-file-format.ts),
  // in `<folder>/_attachments/` while its note is in the folder and in the
  // folder's `_trash/` while its note is deleted (or after it was taken off
  // its note). The note's sealed header lists them (`files`: id, name, type,
  // size), so showing them reads nothing; opening one decrypts it into memory
  // only. Names and types never leave memory except sealed.

  /** The new-note box's files (memory only): written already (sealed), not
   *  on any note yet. Sent with the next new note; deleted on lock. Change it
   *  through setPendingFiles, so every tab on the folder redraws its box. */
  pendingFiles: SecureFileRef[] = [];
  setPendingFiles(list: readonly SecureFileRef[]): void {
    this.pendingFiles = [...list];
    if (!this.isLocking) this.changed();
  }
  /** Files a change is busy with right now: on a note being saved (not in
   *  the index yet), on notes being moved to the trash or back (between
   *  leaving one index and arriving in the other), on a header change adding
   *  or removing them (an undo of "Remove file"). A cleanup must not take
   *  them for files on no note (blind review: × in a second tab during a send
   *  deleted the file just sent; round 2: Empty during a restore or an undo
   *  deleted the files coming back). id → how many changes hold it. */
  private busyFiles = new Map<string, number>();
  /** Hold `ids` until the returned release is called (once). */
  private pinFiles(ids: readonly string[]): () => void {
    for (const id of ids) this.busyFiles.set(id, (this.busyFiles.get(id) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const id of ids) {
        const n = (this.busyFiles.get(id) ?? 1) - 1;
        if (n > 0) this.busyFiles.set(id, n); else this.busyFiles.delete(id);
      }
    };
  }

  filePath(id: string): string { return secureFilePath(this.folder, id); }
  fileTrashPath(id: string): string { return secureFileTrashPath(this.folder, id, SECURE_TRASH_DIR); }

  /** A `.stashatt` path directly in this folder's trash. */
  private inTrashFiles(path: string): boolean {
    if (!isSecureFilePath(path)) return false;
    const i = path.lastIndexOf("/");
    return (i < 0 ? "" : path.slice(0, i)) === this.trashDir;
  }

  /** Seal one file into the folder (`_attachments/<new id>.stashatt`), on no
   *  note yet. Refuses a file over the cap (design §7) and a locked folder.
   *  Held like a save, so a lock waits for it; a lock that began meanwhile
   *  takes the file away again. Resolves to its reference. */
  async addFile(input: { name: string; type: string; data: Uint8Array }): Promise<SecureFileRef> {
    const write = this.deps.writeFile;
    if (!write) throw new Error("Files can't be added here.");
    const key = this.key;
    if (!key || this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
    if (input.data.length > SECURE_FILE_MAX_BYTES) throw new Error(secureFileTooBigMessage());
    const ref: SecureFileRef = {
      id: newSecureFileId(), name: cleanSecureFileName(input.name), type: cleanSecureFileType(input.type), size: input.data.length,
    };
    const info: SecureFileInfo = { v: 1, ...ref, created: new Date().toISOString() };
    const path = this.filePath(ref.id);
    const run = write(this.folder, key, info, input.data);
    this.inFlight.set(path, run);
    try { await run; } finally { if (this.inFlight.get(path) === run) this.inFlight.delete(path); }
    if (this.key !== key || this.isLocking) {
      await this.discardFiles([ref.id]);
      throw new SecureEditError("locked", "The secure folder is locked.");
    }
    return ref;
  }

  /** 0.689.0: the id for the note made from a plain file found here: the same on
   *  every device for the same path and contents (two devices that both encrypt it
   *  make one note), and no one without the folder's key can check a guess. */
  async importId(path: string, data: Uint8Array): Promise<string> {
    if (!this.key || this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
    const dek = this.key.dek.slice();
    try {
      const k = await crypto.subtle.importKey("raw", dek, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const sum = new Uint8Array(await crypto.subtle.digest("SHA-256", data as unknown as BufferSource));
      const label = new TextEncoder().encode(`stashpad-import-id-v1\n${path}\n`);
      const msg = new Uint8Array(label.length + sum.length);
      msg.set(label); msg.set(sum, label.length);
      const mac = new Uint8Array(await crypto.subtle.sign("HMAC", k, msg));
      return `i${Array.from(mac.slice(0, 13), (b) => (b % 36).toString(36)).join("")}`;
    } finally { dek.fill(0); }
  }

  /** 0.689.1: a note's text as it is in its own file now: never from memory, nor
   *  from the older backup that can stand in for a damaged file. */
  async bodyOnDisk(id: string): Promise<string | null> {
    const key = this.key;
    if (!key || this.isLocking) return null;
    const r = await this.deps.read(this.deps.notePath(this.folder, id), key);
    return this.key === key && r.ok && !r.value.fromBackup ? r.value.body : null;
  }

  /** Delete files that are on no note (a pending file taken off the box, a
   *  file whose note couldn't be saved), wherever they are. Best effort;
   *  resolves to how many went. Never one a note in the folder lists. */
  async discardFiles(ids: readonly string[]): Promise<number> {
    const purge = this.deps.purgeFile;
    if (!purge) return 0;
    const onNote = this.listedFileIds();
    let n = 0;
    for (const id of ids) {
      if (onNote.has(id)) continue;
      for (const p of [this.filePath(id), this.fileTrashPath(id)]) {
        try { if (await this.fileThere(p)) { await purge(p); n++; } } catch { /* a sealed leftover; nothing else to do */ }
      }
    }
    return n;
  }

  private async fileThere(path: string): Promise<boolean> {
    try { return (await this.deps.fileExists?.(path)) ?? false; } catch { return false; }
  }

  /** (Blind review round 4) True only when file `id` is surely in neither
   *  place: each look answered "not there". A look that fails (a network
   *  share's hiccup) or no way to look means "can't tell": not gone. */
  private async fileSurelyGone(id: string): Promise<boolean> {
    const exists = this.deps.fileExists;
    if (!exists) return false;
    for (const p of [this.filePath(id), this.fileTrashPath(id)]) {
      try { if (await exists(p)) return false; } catch { return false; }
    }
    return true;
  }

  /** Put file `id` in its live place or in the trash, when it's in the other
   *  one. Best effort; true when it moved. */
  private async placeFile(id: string, where: "live" | "trash"): Promise<boolean> {
    const move = this.deps.moveFile;
    if (!move) return false;
    const live = this.filePath(id), trash = this.fileTrashPath(id);
    const [from, to] = where === "live" ? [trash, live] : [live, trash];
    try {
      if (await this.fileThere(to) || !(await this.fileThere(from))) return false;
      await move(from, to);
      return true;
    } catch { return false; }
  }

  /** 0.631.0: add files (already sealed by addFile) to note `noteId`: one
   *  sealed header change, one undo entry ("Add file"; undo takes them off
   *  again, into the trash). `keepEdit`: the note may be the one being
   *  edited (the edit box), and stays so. When the change fails, the files
   *  are deleted (they are on no note). */
  async attachFiles(noteId: string, refs: readonly SecureFileRef[], opts: { keepEdit?: boolean; label?: string } = {}): Promise<number> {
    if (!refs.length) return 0;
    try {
      const n = await this.changeHeaders([{ id: noteId, patch: { filesAdd: [...refs] } }],
        opts.label ?? (refs.length === 1 ? "Add file" : `Add ${refs.length} files`), opts);
      if (!n) await this.discardFiles(refs.map((r) => r.id));
      return n;
    } catch (err) {
      await this.discardFiles(refs.map((r) => r.id));
      throw err;
    }
  }

  /** 0.631.0: take file `fileId` off note `noteId` (into the folder's trash,
   *  still sealed). One undo entry ("Remove file") puts it back. */
  removeFile(noteId: string, fileId: string, opts: { keepEdit?: boolean } = {}): Promise<number> {
    return this.changeHeaders([{ id: noteId, patch: { filesRemove: [fileId] } }], "Remove file", opts);
  }

  /** 0.631.0: open file `id` (its live place, else the trash) into memory.
   *  Fails like the store does ("missing" when it's in neither place). */
  async readFile(id: string): Promise<SecureResult<{ info: SecureFileInfo; data: Uint8Array }>> {
    const read = this.deps.readFile;
    const key = this.key;
    const locked: SecureResult<{ info: SecureFileInfo; data: Uint8Array }> = { ok: false, reason: "io", detail: "the folder is locked" };
    if (!read || !key || this.isLocking) return locked;
    let r = await read(this.filePath(id), key);
    if (!r.ok && r.reason === "missing" && this.key === key) r = await read(this.fileTrashPath(id), key);
    if (this.key !== key || this.isLocking) return locked;
    return r;
  }

  /** 0.631.0: every file id a note lists, in the folder or (once the trash
   *  was read) in its trash. No cleanup deletes one of these. */
  private listedFileIds(): Set<string> {
    const ids = new Set(this.headerList().flatMap((h) => (h.files ?? []).map((f) => f.id)));
    for (const t of this.trashIdx?.values() ?? []) for (const f of t.header.files ?? []) ids.add(f.id);
    for (const id of this.busyFiles.keys()) ids.add(id);
    return ids;
  }

  /** 0.631.0: the `.stashatt` files in the trash that no note lists, in the
   *  folder or in the trash (files taken off notes; a sync conflict copy,
   *  whose name isn't an id). Only once the trash has been read (the Deleted
   *  notes screen): before that a deleted note's files can't be told apart,
   *  so none count. Empty deletes them; the screen counts them. */
  trashRemovedFiles(): string[] {
    if (this.isLocking || !this.trashIdx || !this.trashReady) return [];
    const listed = this.listedFileIds();
    return (this.deps.listFiles?.(this.trashDir) ?? []).filter((p) => {
      if (!this.inTrashFiles(p)) return false;
      const id = secureFileIdFromPath(p);
      return !id || !listed.has(id);
    });
  }

  /** 0.631.0: delete files for good (still sealed): `ids` wherever they are,
   *  and the trash files at `paths`; never one a note lists (checked now,
   *  after any purge of notes). Not undoable. Resolves to how many went. */
  private async purgeFileSet(ids: readonly string[], paths: readonly string[]): Promise<number> {
    const purge = this.deps.purgeFile;
    if (!purge) return 0;
    if (!this.key || this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
    const listed = this.listedFileIds();
    const targets = new Set<string>();
    for (const id of new Set(ids)) {
      if (!listed.has(id)) { targets.add(this.filePath(id)); targets.add(this.fileTrashPath(id)); }
    }
    for (const p of paths) {
      const id = secureFileIdFromPath(p);
      if (this.inTrashFiles(p) && (!id || !listed.has(id))) targets.add(p);
    }
    let purged = 0;
    // (Blind review round 3) Held like a save in flight: a header change (an
    // undo of "Remove file") waits for it instead of writing the file back
    // onto a note while it is being deleted. Nothing here waits on in-flight
    // work, so this can't wait for itself.
    const run = (async () => {
      for (const p of targets) {
        if (!(await this.fileThere(p))) continue;
        // (Blind review round 2) Checked again right before each: a restore
        // or an undo that began meanwhile has pinned its files (busyFiles).
        const id = secureFileIdFromPath(p);
        if (id && this.listedFileIds().has(id)) continue;
        try { await purge(p); purged++; } catch { /* a sealed leftover */ }
      }
    })();
    const token = `\u0000filepurge:${++this.moveSeq}`;
    this.inFlight.set(token, run);
    try { await run; } finally { if (this.inFlight.get(token) === run) this.inFlight.delete(token); }
    if (this.noteTrashCount() && !this.isLocked) this.changed();
    return purged;
  }

  /** 0.631.0: the files of the deleted notes at `paths` (from the trash
   *  index), taken before they're deleted for good, so purgeFiles can follow. */
  trashFilesOf(paths: readonly string[]): string[] {
    if (!this.trashIdx) return [];
    const want = new Set(paths);
    return [...this.trashIdx.values()].filter((t) => want.has(t.path)).flatMap((t) => (t.header.files ?? []).map((f) => f.id));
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
        const changed = r.reason === "missing" ? this.dropPath(path) : this.failOrKeep(id, path, r.reason, r.detail);
        if (changed) this.changed();
        return r;
      }
      // Confirming round 2 (e): an older backup standing in for a damaged file
      // isn't shown or cached (see loadPath).
      if (this.olderBackup(id, r.value)) {
        return { ok: false, reason: "truncated", detail: "This note's file can't be read right now (damaged, or perhaps still arriving by sync). The older copy kept from before isn't shown; try again in a moment." };
      }
      // Nothing overtook the read, so this is the file as it is now: newer than
      // the index when its event hasn't been handled yet.
      if (this.saveIds.get(id) !== r.value.prefix.saveId) {
        this.headers.set(id, r.value.header);
        this.recordSave(id, r.value.prefix, r.value.fromBackup);
        if (r.value.fromBackup) this.noteStandIn(path, r.value.damage);
        else this.problemsByPath.delete(path);
        this.bump(id);
        this.changed();
      } else if (!r.value.fromBackup) {
        this.standIns.delete(id);                     // 0.669.0: as loadPath
        if (this.clearProblem(path)) this.changed();   // fix reviews 3 and 5: a good read of the file clears its problem (one answered from the backup doesn't)
      }
      this.watchRepair(id, path, r.value.repair);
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
    // 0.631.0: its files count as on a note from now on (listedFileIds).
    const release = this.pinFiles((note.header.files ?? []).map((f) => f.id));
    /** The version the save expected to replace (null: none), for its error. */
    let expected: string | null = null;
    const run = (async () => {
      if (prev) { try { await prev; } catch { /* earlier save's own error */ } }
      if (parentMove) { try { await parentMove; } catch { /* its own error */ } }
      // lock() zeroes the key only once nothing is in flight, and this save is;
      // checked again anyway so a zeroed key can never reach the store.
      if (this.key !== key) throw new Error("The secure folder is locked.");
      if (parent && parent !== ROOT_ID && !this.headers.has(parent)) throw new Error("The note it goes under was deleted.");
      // 0.648.0 (G1): the version indexed, or (a new note) none: a file that
      // arrived since (another device, its event not handled yet) is refused,
      // never written over. G4: an indexed note's extensions carry on.
      expected = this.saveIds.get(id) ?? null;
      return this.deps.write(this.folder, key, {
        ...note, ...(note.extensions ? {} : this.extsFor(this.prefixExts.get(id))), expectSaveId: expected,
        ...this.standInFlag(id, expected),
      });
    })();
    this.inFlight.set(path, run);
    try {
      let res: { path: string; prefix: SecurePrefix };
      try { res = await run; }
      catch (err) {
        throw this.asEditError(err, path, {
          conflict: expected === null
            ? "A note with the same id is already in the folder (from another device?). Try again."
            : "The note was changed somewhere else.",
          gone: "The note was deleted.",
        });
      }
      if (this.key !== key) return;                    // locked right after: written, nothing to update
      this.headers.set(id, note.header);
      this.recordSave(id, res.prefix);
      this.problemsByPath.delete(path);
      this.bodies.set(id, note.body);
      this.bump(id);
      this.changed();
    } finally {
      if (this.inFlight.get(path) === run) this.inFlight.delete(path);
      release();
    }
  }

  /** 0.623.0: the save id of the indexed version of `id`, or null. */
  saveIdOf(id: string): string | null { return this.saveIds.get(id) ?? null; }

  /** 0.648.0 (blind review G1): a save the store refused because the file at
   *  `path` isn't the version expected, as the SecureEditError the callers
   *  know (an edit's autosave goes "stuck"); the file is read again so the
   *  index catches up (its vault event may not have been handled yet). Any
   *  other error comes back as it is. */
  private asEditError(err: unknown, path: string, words: { conflict: string; gone: string }): unknown {
    const kind = saveRefusal(err);
    if (!kind) return err;
    if (!this.isLocking) void this.queueLoad(path).then((c) => { if (c && !this.isLocked) this.changed(); }, () => { /* its event reads it */ });
    return new SecureEditError(kind, words[kind]);
  }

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
      const expect = opts.expectFrom ? opts.expectFrom() : opts.expect;
      if (!opts.force && expect !== undefined && this.saveIds.get(id) !== expect) {
        // 0.623.1: a newer save that put back exactly the text expected (an
        // edit here that was Cancelled after its autosave) isn't a conflict.
        const c = this.bodies.get(id);
        if (opts.expectText === undefined || !c || c.text !== opts.expectText) {
          throw new SecureEditError("conflict", "The note was changed somewhere else.");
        }
      }
      const cached = this.bodies.get(id);
      if (cached && cached.text === body) return null;  // nothing to write
      // 0.632.0: the #tags in the new text go into the header with it.
      note = { header: withBodyTags({ ...cur, title: secureTitleFromBody(body), modified: new Date().toISOString() }, body), body };
      // 0.648.0 (G1): the store checks that the file is still the version
      // indexed (the check above only knows what the index knows), unless the
      // person chose to overwrite (`force`). G4: its extensions carry on.
      return this.deps.write(this.folder, key, {
        ...note, ...this.extsFor(this.prefixExts.get(id)),
        ...(opts.force ? {} : { expectSaveId: this.saveIds.get(id), ...this.standInFlag(id, this.saveIds.get(id)) }),
      });
    })();
    this.inFlight.set(path, run);
    try {
      let res: { path: string; prefix: SecurePrefix } | null;
      try { res = await run; }
      catch (err) { throw this.asEditError(err, path, { conflict: "The note was changed somewhere else.", gone: "The note was deleted." }); }
      if (!res || !note || this.key !== key) return false;
      const written: SecureNoteInput = note;
      this.headers.set(id, written.header);
      this.recordSave(id, res.prefix);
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
    // Confirming round (e): the text and the version it expects must be the
    // same version. A read of the note finishing between readBody's answer
    // and this code changed the version, not the text: the edit then started
    // from the old text yet expected the newer save, and could replace it
    // with no conflict. So a note whose version moved during the read is
    // read again.
    let r: SecureResult<string> | null = null;
    for (let attempt = 0; attempt < 4 && !r; attempt++) {
      const g = this.gen(id);
      const got = await this.readBody(id);
      if (!got.ok) return got;
      if (this.gen(id) === g) r = got;
    }
    if (!r || !r.ok) return { ok: false, reason: "io", detail: "the note kept changing while it was opened; try again" };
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
    // 0.648.0 (blind review G3): still taken while a lock that has begun saves
    // the edit (its save loops until it has the latest text); refused only
    // once the lock stops saving.
    if (!e || this.closing || this.isLocked || this.editFrozen) return;
    const changedText = e.text !== text;
    e.text = text;
    // 0.623.2: every other box showing this edit (another tab, a pop-out)
    // takes the new text at once, so none of them can later save its older
    // copy over it (blind review). Not a full change notice: that would
    // redraw every tab on each keystroke.
    if (changedText) for (const fn of [...this.editTextListeners]) { try { fn(source); } catch { /* a listener's own error */ } }
    this.stopEditTimer();
    if (e.stuck || e.text === e.saved) return;
    // A lock under way saves it itself (no autosave timer outlives it).
    if (this.lockBegun || !this.deps.setTimer) return;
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
      // 0.631.0: the expected save id is read when the save runs: a file
      // attached to this note meanwhile (changeHeaders, keepEdit) moved it on.
      await this.runUpdate(key, e.id, text, { expect: e.expect, expectFrom: () => e.expect });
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
  /** Fix review 3: where the edit's text is on disk after saves that threw
   *  (a write can land, then fail its read-back and its put-back): "note" (its
   *  own note holds it), "copy" (the spare note does), or null. Opened with
   *  the key, never a backup's copy. Never throws. */
  private async editTextOnDisk(e: SecureEdit): Promise<"note" | "copy" | null> {
    const key = this.key;
    if (!key) return null;
    // Fix review 4: where the writes went (a folder renamed while open).
    let folder = this.folder;
    try { folder = this.deps.writesGoTo?.(this.folder) ?? this.folder; } catch { /* the folder itself */ }
    for (const [where, id] of [["note", e.id], ["copy", e.spareId]] as const) {
      try {
        const r = await this.deps.read(this.deps.notePath(folder, id), key);
        if (r.ok && !r.value.fromBackup && r.value.body === e.text) return where;
      } catch { /* not readable: not there */ }
    }
    return null;
  }

  private async saveCopy(e: SecureEdit, forLock: boolean): Promise<void> {
    const key = this.key;
    if (!key) throw new SecureEditError("locked", "The secure folder is locked.");
    if (!forLock && this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
    const parent = e.parent !== ROOT_ID && !this.headers.has(e.parent) ? ROOT_ID : e.parent;
    const header: SecureNoteHeader = withBodyTags({
      v: 1, id: e.spareId, parent, created: new Date().toISOString(),
      title: secureTitleFromBody(e.text), tags: [], links: [], attachments: [], fm: {},
    }, e.text);
    const path = this.deps.notePath(this.folder, e.spareId);
    const prev = this.inFlight.get(path);
    const run = (async () => {
      if (prev) { try { await prev; } catch { /* its own error */ } }
      if (this.key !== key) throw new SecureEditError("locked", "The secure folder is locked.");
      // 0.648.0 (G1): a new note: never written over a file already there.
      return this.deps.write(this.folder, key, { header, body: e.text, expectSaveId: null });
    })();
    this.inFlight.set(path, run);
    try {
      let res: { path: string; prefix: SecurePrefix };
      try { res = await run; }
      catch (err) { throw this.asEditError(err, path, { conflict: "A note with the same id is already in the folder.", gone: "The note was deleted." }); }
      if (this.key !== key) return;
      this.headers.set(e.spareId, header);
      this.recordSave(e.spareId, res.prefix);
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
    // 0.648.0 (G3): a lock under way saves the edit itself, then drops it.
    // Ending it here (Done pressed meanwhile) would drop text the lock hasn't
    // saved yet: this save refuses once the lock has begun.
    if (this.lockBegun) return;
    if (!discard) await this.flushEdit();
    if (this.editing !== e || this.lockBegun) return;   // (a lock that began during the save: the same)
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
  trashNotes(roots: readonly string[], onEntry?: (e: SecureHistoryEntry) => void): Promise<SecureTrashed[]> {
    return this.track(this.trashNotesNow(roots, onEntry));
  }
  private async trashNotesNow(roots: readonly string[], onEntry?: (e: SecureHistoryEntry) => void): Promise<SecureTrashed[]> {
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
  private deleteEntry(moved: readonly SecureTrashed[], move: (from: string, to: string) => Promise<void>,
    kind: "delete" | "restore" = "delete"): SecureHistoryEntry {
    /** What the entry acts on now: all of `moved` until an undo skipped some,
     *  plus (0.625.0) notes added under them that a move into the trash took
     *  along. */
    let current: readonly SecureTrashed[] = moved;
    /** Back out of the trash (a delete's undo, a restore's redo). */
    const bringBack = async (): Promise<void> => {
      const attempt = current;
      try {
        const done = await this.restoreNotes(attempt);
        // 0.623.6: redo moves only the notes that came back (a skipped one,
        // gone or its place taken, would fail the redo every time; sixth review).
        const backIds = new Set(done.map((d) => d.id));
        current = attempt.filter((m) => backIds.has(m.id));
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
          const still = attempt.filter((m) => !back.has(m.id));
          // The entry first: reading the returned notes in may fail too, and
          // must not cost the rest their undo (sixth review).
          if (still.length) this.pushHistory(this.deleteEntry(still, move), { keepRedo: true });
          for (const d of left) { try { await this.queueLoad(d.to); } catch { /* its file event reads it in */ } }
          if (left.length) this.changed();
        }
        throw err;
      }
    };
    /** Into the trash again (a delete's redo, a restore's undo). */
    const sendAgain = async (): Promise<void> => {
      const trashPath = this.deps.trashPath;
      if (!trashPath) throw new Error("Deleting isn't available here.");
      // 0.625.0 (blind review): worked out with nothing in flight and no
      // await before runMoves holds the paths (trashNotes' rule), from the
      // notes as they are NOW: a note added under one of them since (a new
      // note under a restored one, then Undo) goes along, or it would stay in
      // the folder pointing at a parent in the trash. Notes no longer in the
      // folder (deleted again by hand) are left out.
      while (this.inFlight.size) await Promise.allSettled([...this.inFlight.values()]);
      if (!this.key || this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
      const known = new Map(current.map((m) => [m.id, m]));
      const live = current.filter((m) => this.headers.has(m.id)).map((m) => m.id);
      if (!live.length) throw new SecureEditError("conflict", "Those notes aren't in the folder any more.");
      const ids = secureSubtreeIds(buildSecureTree(this.headerList()), live);
      if (this.editing && ids.includes(this.editing.id)) throw new Error("Finish the edit of that note first.");
      const batch = ids.map((id) => known.get(id) ?? { id, from: this.deps.notePath(this.folder, id), to: trashPath(this.folder, id) });
      let again: SecureTrashed[] | null;
      try {
        again = await this.runMoves(batch.map((m) => ({ ...m })), move);
      } catch (err) {
        throw this.strandedInTrash(err, move, { newChange: false });
      }
      if (!again) throw new SecureEditError("locked", "The secure folder is locked.");
      current = batch;
    };
    // 0.625.0: a restore from the Deleted notes screen is the same pair the
    // other way round. A recovery entry made inside either (notes left in the
    // trash by a move that failed halfway) is a delete entry: its undo brings
    // them back.
    const noun = kind === "delete" ? "Delete" : "Restore";
    return {
      // 0.623.7: counts what the entry acts on NOW. History reads the label
      // after running an undo, so an undo that skipped a note (its trashed
      // file gone, or its place taken) says how many came back, and the redo
      // how many it deletes again (it used to keep saying the first count).
      get label(): string { return current.length === 1 ? `${noun} note` : `${noun} ${current.length} notes`; },
      bytes: 64 * moved.length,
      undo: kind === "delete" ? bringBack : sendAgain,
      redo: kind === "delete" ? sendAgain : bringBack,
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
  async restoreNotes(moved: readonly SecureTrashed[], skipped: { id: string; code: string }[] = []): Promise<SecureTrashed[]> {
    const move = this.deps.move;
    if (!move) throw new Error("Restoring isn't available here.");
    if (!this.key || this.isLocking) throw new SecureEditError("locked", "The secure folder is locked.");
    const back = [...moved].reverse().map((m) => ({ id: m.id, from: m.to, to: m.from }));
    const done = await this.runMoves(back, move, { skipTaken: true, reload: true, skipped });
    if (done === null) throw new SecureEditError("locked", "The secure folder is locked.");
    if (!done.length && back.length) {
      // 0.625.0: every one of them was deleted for good (Deleted notes screen,
      // or another device) since: say so, not "their place is taken".
      throw new SecureEditError("conflict", skipped.length && skipped.every((s) => s.code === "missing")
        ? (back.length === 1 ? "That note was deleted for good." : "Those notes were deleted for good.")
        : "Those notes are back already, or their place is taken.");
    }
    return done;                                       // (0.623.6: which came back, not a count)
  }

  /** Run a batch of moves as one save in flight (lock() waits for it).
   *  `skipTaken`: a move whose destination exists is skipped instead of
   *  failing the batch. `reload`: the moved-to paths are in this folder, so
   *  read them into the index; otherwise the moved-from paths leave it.
   *  Null when a lock began before it started. */
  private async runMoves(batch: { id: string; from: string; to: string }[], move: (from: string, to: string) => Promise<void>,
    opts: { skipTaken?: boolean; reload?: boolean; skipped?: { id: string; code: string }[] } = {}): Promise<SecureTrashed[] | null> {
    // 0.631.0 (blind review round 2): the moving notes' files are busy from
    // now until the notes are listed again (a restored note is read back in
    // after its move, and its files placed after that): Empty must not take
    // them for files on no note in between.
    const release = this.pinFiles(batch.flatMap((m) =>
      ((this.headers.get(m.id) ?? this.trashIdx?.get(m.id)?.header)?.files ?? []).map((f) => f.id)));
    try { return await this.runMovesNow(batch, move, opts); } finally { release(); }
  }
  private async runMovesNow(batch: { id: string; from: string; to: string }[], move: (from: string, to: string) => Promise<void>,
    opts: { skipTaken?: boolean; reload?: boolean; skipped?: { id: string; code: string }[] }): Promise<SecureTrashed[] | null> {
    const key = this.key;
    if (!key || this.isLocking) return null;
    const token = `\u0000moves:${++this.moveSeq}`;
    const done: SecureTrashed[] = [];
    // Saves already in flight to these notes, taken BEFORE this batch holds
    // their paths (below), or it would wait for itself.
    const prior = new Map(batch.map((m) => [m.from, this.inFlight.get(m.from)]));
    // 0.631.0: each note's files, as known before it moves (a deleted note
    // leaves the index; a restored one is read in again afterwards).
    const filesBefore = new Map(batch.map((m) => [m.id, (this.headers.get(m.id) ?? this.trashIdx?.get(m.id)?.header)?.files ?? []]));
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
          if (opts.skipTaken && (code === "exists" || code === "missing")) { opts.skipped?.push({ id: m.id, code }); continue; }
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
      // 0.625.0: the trash index (once the Deleted notes screen read it)
      // follows this session's own moves: a note leaving the trash leaves it
      // at once, and a note going in is listed with the header and save id it
      // had (so its vault event, which finds that save id, reads nothing).
      if (this.trashIdx && this.inTrash(d.from)) this.dropTrashPath(d.from);
      if (this.trashIdx && this.inTrash(d.to)) {
        const hd = this.headers.get(d.id), sid = this.saveIds.get(d.id);
        if (hd && sid) {
          this.trashIdx.set(d.id, { path: d.to, header: hd, saveId: sid });
          this.trashProblemsByPath.delete(d.to);
          this.bumpTrash(d.to);
        } else {
          void this.queueTrashLoad(d.to).then((c) => { if (c && !this.isLocked) this.changed(); }, () => { /* listed by its event */ });
        }
      }
      if (opts.reload) await this.queueLoad(d.to);
      else { this.dropPath(d.from); }
    }
    // 0.631.0: a note's files go with it: into the folder's trash when it is
    // deleted, back out when it is restored. Best effort (reading a file looks
    // in both places, so a move that fails loses nothing).
    for (const d of done) {
      const toTrash = this.inTrash(d.to);
      const files = (toTrash ? undefined : this.headers.get(d.id)?.files) ?? filesBefore.get(d.id) ?? [];
      for (const f of files) await this.placeFile(f.id, toTrash ? "trash" : "live");
    }
    this.noteTrashCount();
    this.changed();
    return done;
  }
  private moveSeq = 0;

  // ---------------------------------------------- 0.626.0: header changes
  /** 0.626.0 (step 4d): change header fields of notes (move, reorder,
   *  colour, task, pin). Each note is read again from disk, patched
   *  (applyHeaderPatch: field by field) and sealed again with its body
   *  unchanged, so a change made on another device to anything else in the
   *  note is kept. Worked out with nothing in flight and no await before the
   *  writes hold their paths (trashNotes' rule). Refused when a note isn't in
   *  the folder, a new parent isn't a note here (or the top level), or a move
   *  would put a note inside itself. All or nothing: if a write fails, the
   *  notes already changed get their old values back. One undo entry,
   *  `label` (a kind and a count, never a title); its undo writes back only
   *  the fields it changed. An edit of one of these notes is saved and ended
   *  first. Resolves to how many notes changed. */
  changeHeaders(changes: readonly { id: string; patch: SecureHeaderPatch }[], label: string,
    opts: { keepEdit?: boolean } = {}): Promise<number> {
    return this.track(this.changeHeadersNow(changes, label, opts.keepEdit ? "keep" : "end"));
  }
  private async changeHeadersNow(changes: readonly { id: string; patch: SecureHeaderPatch }[], label: string,
    mode: "end" | "keep"): Promise<number> {
    const done = await this.runHeaderChanges(changes, mode);
    if (!done.length) return 0;
    const fwd = done.map((d) => ({ id: d.id, patch: d.forward }));
    const inv = [...done].reverse().map((d) => ({ id: d.id, patch: d.inverse }));
    this.pushHistory({
      label,
      bytes: 256 * done.length,
      undo: async () => { await this.runHeaderChanges(inv, "refuse"); },
      redo: async () => { await this.runHeaderChanges(fwd, "refuse"); },
    });
    return done.length;
  }

  /** `mode` for a note being edited: "end" saves and ends the edit first (a
   *  new change from the list); "keep" (0.631.0: a file attached to the note
   *  in the edit box) leaves the edit running, its expected save id moving on
   *  to the change's write; "refuse" (an undo / redo) refuses. */
  private async runHeaderChanges(changes: readonly { id: string; patch: SecureHeaderPatch }[], mode: "end" | "keep" | "refuse"):
    Promise<{ id: string; forward: SecureHeaderPatch; inverse: SecureHeaderPatch }[]> {
    // 0.631.0 (blind review round 2): files a change adds or takes off are
    // busy until it has written and placed them (an undo of "Remove file"
    // lists the file only once its write lands): Empty must not take them.
    const release = this.pinFiles(changes.flatMap((c) => [...(c.patch.filesAdd ?? []).map((f) => f.id), ...(c.patch.filesRemove ?? [])]));
    try { return await this.runHeaderChangesNow(changes, mode); } finally { release(); }
  }
  private async runHeaderChangesNow(changes: readonly { id: string; patch: SecureHeaderPatch }[], mode: "end" | "keep" | "refuse"):
    Promise<{ id: string; forward: SecureHeaderPatch; inverse: SecureHeaderPatch }[]> {
    const locked = (): SecureEditError => new SecureEditError("locked", "The secure folder is locked.");
    if (!this.key || this.isLocking) throw locked();
    let list = changes.filter((c) => !isEmptyPatch(c.patch));
    if (!list.length) return [];
    const ids = list.map((c) => c.id);
    if (new Set(ids).size !== ids.length) throw new Error("A note can only be changed once in one step.");
    /** A new change (not an undo / redo). */
    const endEdit = mode !== "refuse";
    for (;;) {
      while (this.inFlight.size) await Promise.allSettled([...this.inFlight.values()]);
      if (!this.key || this.isLocking) throw locked();
      if (!this.editing || !ids.includes(this.editing.id) || mode === "keep") break;
      if (mode === "refuse") throw new Error("Finish the edit of that note first.");
      await this.endEdit();
      if (this.editing && ids.includes(this.editing.id)) throw new Error("Finish the edit of that note first.");
    }
    // 0.631.0 (blind review round 3): a file being put back on a note (an
    // undo of "Remove file", a redo of "Add file") must still be there: Empty
    // may have deleted it for good. Missing ones are left out; a change that
    // was only those is refused ("gone"), as a restore of a note deleted for
    // good is. Checked with nothing in flight, and checked again when
    // something began meanwhile (no await may sit between the last wait and
    // the writes below holding their paths).
    if (list.some((c) => c.patch.filesAdd?.length)) {
      for (;;) {
        const checked: typeof list = [];
        let dropped = 0;
        for (const c of list) {
          const add = c.patch.filesAdd;
          if (!add?.length) { checked.push(c); continue; }
          const keep: SecureFileRef[] = [];
          for (const f of add) {
            if (!(await this.fileSurelyGone(f.id))) keep.push(f);
          }
          dropped += add.length - keep.length;
          const patch = keep.length === add.length ? c.patch : { ...c.patch, filesAdd: keep };
          if (!isEmptyPatch(patch)) checked.push({ id: c.id, patch });
        }
        if (!this.key || this.isLocking) throw locked();
        if (this.inFlight.size) {
          while (this.inFlight.size) await Promise.allSettled([...this.inFlight.values()]);
          if (!this.key || this.isLocking) throw locked();
          continue;
        }
        if (!checked.length) throw new SecureEditError("gone", dropped === 1 ? "That file was deleted for good." : "Those files were deleted for good.");
        list = checked;
        break;
      }
    }
    // Checked against the index as it is now (nothing in flight).
    for (const c of list) {
      if (!this.headers.has(c.id)) throw new SecureEditError("gone", "That note isn't in the folder any more.");
      const np = c.patch.parent;
      if (np === undefined) continue;
      if (np === c.id) throw new Error("A note can't go inside itself.");
      if (np !== ROOT_ID && !this.headers.has(np)) {
        // 0.626.0 (blind review): an undo / redo may put back a parent that
        // isn't in the folder (a note shown at the top level because its
        // parent is gone for good): it shows at the top level again. Never
        // one in this folder's trash, so no note points into the trash (the
        // 0.625.0 rule). A new move always names a note that's here.
        const inTrash = this.deps.listNotes(this.trashDir).some((p) => secureNoteIdFromPath(p) === np);
        if (endEdit || inTrash) throw new SecureEditError("gone", "The note it would go under isn't in the folder any more.");
      }
    }
    const parentOf = new Map(this.headerList().map((h) => [h.id, h.parent || ROOT_ID]));
    for (const c of list) if (c.patch.parent !== undefined) parentOf.set(c.id, c.patch.parent);
    for (const c of list) {
      if (c.patch.parent === undefined) continue;
      let p = parentOf.get(c.id);
      for (let i = 0; p && p !== ROOT_ID && i <= parentOf.size; i++) {
        if (p === c.id) throw new Error("A note can't go inside a note that's inside it.");
        p = parentOf.get(p);
      }
    }
    const key = this.key;
    const done: { id: string; forward: SecureHeaderPatch; inverse: SecureHeaderPatch; path: string }[] = [];
    /** Anything was written (a change, or a put-back): listeners are told. */
    let touched = false;
    /** Write one note's patch (read fresh, patch, seal) and index the result. */
    const writeOne = async (id: string, patch: SecureHeaderPatch): Promise<{ inverse: SecureHeaderPatch; changed: boolean }> => {
      const path = this.deps.notePath(this.folder, id);
      const r = await this.deps.read(path, key);
      if (this.key !== key) throw locked();
      if (!r.ok) {
        throw r.reason === "missing"
          ? new SecureEditError("gone", "That note isn't in the folder any more.")
          : new Error("A note couldn't be opened to change it.");
      }
      // Fix review 2 of 0.648.8: never over a backup older than the version
      // this session holds (the patch would carry the older text).
      if (this.olderBackup(id, r.value)) throw new Error("A note couldn't be changed: its file can't be read right now (damaged, or perhaps still arriving by sync). Try again in a moment.");
      const { next, inverse, changed } = applyHeaderPatch(r.value.header, patch);
      if (!changed) return { inverse, changed };
      // 0.648.0 (G1): only over the version just read (another device's save
      // landing between the read and this write is refused, never lost). G4:
      // its extensions carry on.
      let res: { path: string; prefix: SecurePrefix };
      try {
        // Confirming round 4 (e), 0.648.13: read as a stand-in, the store
        // takes it for the file only when this session first knew the note
        // through that stand-in (standInFlag); otherwise the empty file may be
        // another device's version arriving, and the change is refused.
        res = await this.deps.write(this.folder, key, {
          header: next, body: r.value.body, ...this.extsFor(r.value.prefix.extensions), expectSaveId: r.value.prefix.saveId,
          ...(r.value.fromBackup ? this.standInFlag(id, r.value.prefix.saveId) : {}),
        });
      } catch (err) {
        throw this.asEditError(err, path, { conflict: "That note was changed somewhere else meanwhile. Try again.", gone: "That note isn't in the folder any more." });
      }
      touched = true;
      if (this.key !== key) return { inverse, changed };
      // 0.626.0 (blind review): an edit of this note that began from the
      // version just read (begun while this change ran) moves on to the new
      // one: same text, only header fields changed. Otherwise its next
      // autosave would call this device's own move "changed somewhere else".
      const e = this.editing;
      if (e && e.id === id && e.expect === r.value.prefix.saveId) e.expect = res.prefix.saveId;
      this.headers.set(id, next);
      this.recordSave(id, res.prefix);
      this.problemsByPath.delete(path);
      this.bodies.set(id, r.value.body);
      this.bump(id);
      return { inverse, changed };
    };
    const run = (async () => {
      try {
        for (const c of list) {
          const w = await writeOne(c.id, c.patch);
          if (w.changed) done.push({ id: c.id, forward: c.patch, inverse: w.inverse, path: this.deps.notePath(this.folder, c.id) });
        }
      } catch (err) {
        // All or nothing: put back what this step changed, newest first. A
        // note that can't be put back keeps the new value (it is a real,
        // sealed note either way) and the error says so.
        let stuck = 0;
        for (const d of [...done].reverse()) {
          try { await writeOne(d.id, d.inverse); } catch { stuck++; }
        }
        done.length = 0;
        if (stuck) throw new Error(`${(err as Error)?.message ?? String(err)} ${stuck === 1 ? "1 note" : `${stuck} notes`} kept the change.`);
        throw err;
      }
    })();
    const held = [`\u0000headers:${++this.moveSeq}`, ...ids.map((id) => this.deps.notePath(this.folder, id))];
    for (const p of held) this.inFlight.set(p, run);
    try {
      await run;
    } finally {
      for (const p of held) if (this.inFlight.get(p) === run) this.inFlight.delete(p);
      // 0.626.0 (blind review): also when it failed. A note that couldn't be
      // put back is indexed at its new place, and the list must show it there
      // (the next move works out positions from what is shown).
      if (touched && !this.isLocked) this.changed();
    }
    // 0.631.0: a file taken off a note goes to the folder's trash (still
    // sealed); one put back on (an undo) comes out of it. Best effort: reading
    // a file looks in both places, so a move that fails loses nothing.
    let placed = false;
    for (const d of done) {
      for (const fid of d.inverse.filesRemove ?? []) placed = (await this.placeFile(fid, "live")) || placed;
      for (const f of d.inverse.filesAdd ?? []) placed = (await this.placeFile(f.id, "trash")) || placed;
    }
    if (placed && this.noteTrashCount() && !this.isLocked) this.changed();
    return done.map(({ id, forward, inverse }) => ({ id, forward, inverse }));
  }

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
    await this.settlePending();
    if (this.isLocking) return null;
    if (this.editing) await this.endEdit();
    if (this.editing) return null;                     // a stuck edit has to be settled first
    try { return await this.history.undo(); } finally { if (!this.isLocked) this.changed(); }
  }
  async redo(): Promise<string | null> {
    await this.settlePending();
    if (this.isLocking) return null;
    if (this.editing) await this.endEdit();
    if (this.editing) return null;
    try { return await this.history.redo(); } finally { if (!this.isLocked) this.changed(); }
  }

  /** 0.626.0 (blind review): changes still running that push an undo entry
   *  when they finish (a delete, a restore, a header change). Undo and redo
   *  wait for them first: Mod+Z pressed during one used to undo the change
   *  BEFORE it, and that change then lost its redo (the new entry's push
   *  counts as a newer change). */
  private pendingOps = new Set<Promise<unknown>>();
  private track<T>(p: Promise<T>): Promise<T> {
    this.pendingOps.add(p);
    // Registered first, so the set is up to date when a waiter resumes.
    const done = (): void => { this.pendingOps.delete(p); };
    p.then(done, done);
    return p;
  }
  private async settlePending(): Promise<void> {
    while (this.pendingOps.size) await Promise.allSettled([...this.pendingOps]);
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
    this.rescueLostWhy = null;
    this.clearedDraft = false;
    // 0.648.0 (blind review V3): the lock has begun (isLocking) from here, and
    // listeners hear it below, before the edit's save is waited for: a file
    // viewer or the Move / Search picker showing the folder's pictures or
    // titles closes now, not once a slow save has finished.
    this.lockBegun = true;
    this.lockPromise = (async () => {
      this.stopEditTimer();
      const e = this.editing;
      if (e && this.key) {
        let saveFailed = false;
        try {
          // After any edit save already running, never alongside it.
          await this.editChain;
          // 0.648.0 (blind review G3): text typed while a save ran is saved
          // too (stageEdit still takes it): again until the latest text is in.
          // Bounded, so typing that never stops can't hold the lock open.
          for (let i = 0; i < 5 && this.editing === e && !e.stuck && e.text !== e.saved; i++) await this.flushOnce(true);
          // Fix review: then the box stops taking text, and what it has is
          // saved once more, so nothing typed during those saves is dropped
          // (typing that kept up with five saves no longer outruns the lock).
          this.editFrozen = true;
          if (this.editing === e && !e.stuck && e.text !== e.saved) await this.flushOnce(true);
          if (e.stuck && e.text !== e.saved) { await this.saveCopy(e, true); this.rescuedEdit = e.stuck; }
        } catch { saveFailed = true; }
        // Round 2 (e): any other failure (a write error: a full disk, a share
        // that dropped, a backup that couldn't be staged) used to end here
        // silently, and the lock threw the typed text away. Try it once as a
        // new note (a new file needs no backup of the old one); either way
        // the caller says what happened. The lock goes ahead regardless.
        if (saveFailed && this.key && e.text !== e.saved) {
          // Fix review 2: the box stops taking text here too (a first save
          // that failed skipped the freeze above), so the copy has all of it.
          this.editFrozen = true;
          // Fix review: a stuck edit whose first copy failed keeps its own
          // reason (the note changed or went), not "couldn't be saved over".
          try { await this.saveCopy(e, true); this.rescuedEdit = e.stuck ?? "failed"; }
          catch {
            // Fix review 3: a write can land and then fail its own check, so
            // look before saying it's gone: the copy holds the text = saved as
            // a new note; its own note does = saved, nothing to say.
            const where = await this.editTextOnDisk(e);
            if (where === "copy") this.rescuedEdit = e.stuck ?? "failed";
            else if (where === null) { this.rescuedEdit = "lost"; this.rescueLostWhy = e.stuck ?? "failed"; }
          }
        }
      }
      this.closing = true;
      while (this.inFlight.size) await Promise.allSettled([...this.inFlight.values()]);
      // 0.685.0: the unsent text, before the key goes. With a note still being
      // sent, only once that's decided: in, or refused by this lock.
      if (this.draftTimer !== null) { this.deps.clearTimer?.(this.draftTimer); this.draftTimer = null; }
      if (this.sendRun) await Promise.allSettled([this.sendRun]);
      if (this.deps.saveDraft && this.key) {
        for (let i = 0; i < 2 && this.draftOnDisk !== this.unsent(); i++) {
          await this.keepDraft().catch((e: unknown) => console.warn("[Stashpad] couldn't keep a secure folder's unsent text", e));
        }
      }
      if (this.key) {
        this.key.dek.fill(0);
        for (const k of this.key.previous ?? []) k.dek.fill(0);   // 0.635.0: the older keys too
      }
      this.key = null;
      this.state = "locked";
      // 0.631.0: files waiting in the new-note box are dropped with its text
      // (Q7-A): their sealed files are deleted (they are on no note). Taken
      // while the index still says which files notes list (never one of those).
      const pending = this.pendingFiles.map((f) => f.id);
      const left = this.unsent();
      this.clearedDraft = left !== "" && left !== this.draftOnDisk ? "text" : pending.length ? "files" : false;
      this.pendingFiles = [];
      if (pending.length) { try { await this.discardFiles(pending); } catch { /* sealed leftovers */ } }
      this.headers.clear();
      this.saveIds.clear();
      this.standIns.clear();
      this.oldKeyIds.clear();
      this.prefixExts.clear();
      this.problemsByPath.clear();
      this.bodies.clear();
      this.draftText = "";
      this.sendingText = "";
      this.draftOnDisk = null;
      this.editing = null;
      this.history.clear();
      this.progress = { done: 0, total: 0 };
      // 0.625.0: the trash index (deleted notes' titles) goes too.
      this.trashIdx = null;
      this.trashProblemsByPath.clear();
      this.trashReady = false;
      this.trashProgress = { done: 0, total: 0 };
      this.changed();
      this.listeners.clear();
      this.editTextListeners.clear();
    })();
    // V3: told now (the body above runs on its own once it has waited for the
    // edit's save; with nothing to wait for it has already finished, and its
    // listeners are gone: this is then only a version bump).
    this.changed();
    return this.lockPromise;
  }
}
