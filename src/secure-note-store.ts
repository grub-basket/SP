import type { App } from "obsidian";
import {
  SECURE_MAX_FILE_BYTES, decodeSecureHeader, decodeSecureNote, encodeSecureNote, isSecureNoteId,
  parseSecureFile, secureNoteFileName, secureNoteIdFromPath,
  type SecureFailure, type SecureKey, type SecureNoteHeader, type SecureNoteInput, type SecurePrefix,
  type SecureResult,
} from "./secure-note-format";

/** 0.616.0 — secure folders, step 1: reading and writing `.stashsec` notes
 *  (format: secure-note-format.ts). The write rules copy the key file's
 *  (folder-keystore.ts writeAtomic), because a secure note has no plain `.md` to
 *  fall back on:
 *
 *  1. Seal, then open the sealed bytes again IN MEMORY and compare with the
 *     input before touching the disk.
 *  2. Stage into a hidden temp file and read it back byte for byte.
 *  0. Join the note's save queue when write() is called, before sealing, so
 *     saves land in the order they were asked for.
 *  3. Keep the current file as a hidden `.bak` (read back too) before replacing
 *     it. If the current file can't be read or backed up, refuse: never replace
 *     what couldn't be kept. A current file that won't decrypt never replaces a
 *     `.bak` that does. A save that names the version it replaces
 *     (`expectSaveId`) is refused when the file there is another one.
 *  4. Rename the temp over the note, or (where rename onto an existing file
 *     isn't allowed) write straight over it. Never remove the note first.
 *  5. Read the note back. If it isn't exactly the new bytes, put the old bytes
 *     back and throw.
 *  6. Remove the `.bak`.
 *
 *  Staging names are dot-prefixed, so Obsidian neither indexes nor syncs them.
 *  A read whose file is damaged falls back to the `.bak` when one is there
 *  (`fromBackup: true` says so). It never does for a missing file (that could
 *  bring back a note deleted on another device), a file sealed with another key,
 *  a file whose name doesn't match its note, or a newer format. */

/** The hidden staging names for a note path: `.<name>.tmp` and `.<name>.bak` in
 *  the same folder. */
export function secureNoteStagingPaths(path: string): { tmp: string; bak: string } {
  const slash = path.lastIndexOf("/");
  const dir = slash >= 0 ? path.slice(0, slash + 1) : "";
  const name = path.slice(slash + 1);
  return { tmp: `${dir}.${name}.tmp`, bak: `${dir}.${name}.bak` };
}

/** True if `path` names a secure note's staging file. Paths that bundle, move or
 *  purge a folder's files must treat these like the note itself. */
export function isSecureNoteStagingFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return /^\.[a-z0-9][a-z0-9_-]{0,63}\.stashsec\.(tmp|bak)$/.test(name);
}

/** Reasons a read may be answered from the `.bak`: the file is there but
 *  damaged. */
const BACKUP_REASONS: ReadonlySet<SecureFailure> = new Set<SecureFailure>([
  "io", "not-stashsec", "truncated", "malformed", "oversized", "decrypt-failed", "bad-header", "bad-body",
]);
/** Whether a failure is one the `.bak` may answer for (BACKUP_REASONS).
 *  Replace key asks the same question before it restores from a backup:
 *  a newer format, an unknown critical extension or a name mismatch is a
 *  file this version can't read, not a damaged one. */
export function isBackupReason(reason: string | undefined): boolean {
  return reason !== undefined && BACKUP_REASONS.has(reason as SecureFailure);
}

type Adapter = App["vault"]["adapter"];

/** A note to save (SecureNoteStore.write). 0.648.0 (blind review G1):
 *  `expectSaveId` is the version the caller read and means to replace. A
 *  string: the file there must still carry that save id (a save another device
 *  made since, its vault event not handled yet, is never written over);
 *  `null`: no file may be there (a new note); left out: no check (an
 *  overwrite the person chose, "Keep mine"). A refusal throws an error whose
 *  `code` is "conflict" (a different version is there) or "gone" (nothing is
 *  there any more), with nothing changed. It travels on the note itself, not
 *  as a write option, so every wrapper that hands the note on keeps it. */
export interface SecureNoteSave extends SecureNoteInput {
  expectSaveId?: string | null;
  /** Confirming round 4 (e), 0.648.13: the caller first knew `expectSaveId`
   *  from a stand-in (a read answered from the staged copy or the backup while
   *  the file named no version), not from the file itself. Only then may a
   *  file that names no version be taken for that version from a copy left
   *  next to it (or when this device's own save of it broke off in this run):
   *  otherwise the empty file may be another device's newer version arriving,
   *  and a copy left behind by an earlier save says nothing about it. */
  expectStandIn?: boolean;
}

/** The save id in `bytes`' plain prefix, or null when it can't be read. A file
 *  damaged after its prefix still has one. */
function saveIdIn(bytes: Uint8Array): string | null {
  const p = parseSecureFile(bytes);
  return p.ok ? p.value.prefix.saveId : p.prefix?.saveId ?? null;
}

/** 0.661.3: what `after`, read back where version `ours` of a note was just
 *  written over `prev` and isn't there, is: another version that landed
 *  meanwhile ("whole", or in a format this version can't read), the beginning
 *  of one still arriving ("partial"), or neither (null: our own write broken
 *  off, or damage). One answer for the save here and for Replace key, so the
 *  two can't drift. When `prev` was itself cut short, its own version counts
 *  as another: whole, or further along, it's the rest of that download.
 *  0.675.0: so it does when `prev` has the right shape but doesn't open
 *  (`prevOpens` false): the same version landing with other bytes is the intact
 *  one. The caller has checked that `after` isn't `prev`. */
export function landedInstead(after: Uint8Array, noteId: string, ours: string | null, prev: Uint8Array | null, prevOpens = true): "whole" | "partial" | null {
  const p = parseSecureFile(after);
  const prefix = p.ok ? p.value.prefix : p.prefix;
  if (!p.ok && !isBackupReason(p.reason)) return "whole";
  if (!prefix || prefix.noteId !== noteId || prefix.saveId === ours) return null;
  if (!p.ok && p.reason !== "truncated" && p.reason !== "malformed") return null;
  if (prev && prefix.saveId === saveIdIn(prev)
    && ((parseSecureFile(prev).ok && (prevOpens || !p.ok)) || (!p.ok && after.length <= prev.length))) return null;
  return p.ok ? "whole" : "partial";
}

/** A save refused because the file isn't the version expected (see
 *  SecureNoteSave). */
function refusal(code: "conflict" | "gone", message: string): Error {
  return Object.assign(new Error(message), { code });
}
/** True for an error a refused save throws: "conflict" or "gone" (see
 *  SecureNoteSave). */
export function isSecureSaveRefusal(e: unknown): e is Error & { code: "conflict" | "gone" } {
  const c = (e as { code?: unknown } | null)?.code;
  return e instanceof Error && (c === "conflict" || c === "gone");
}

/** One write per note path at a time, shared by every store on the same vault
 *  adapter (two writes to one note would otherwise stage over each other). */
const LOCKS = new WeakMap<object, Map<string, Promise<void>>>();
function withLock<T>(adapter: object, path: string, fn: () => Promise<T>): Promise<T> {
  let m = LOCKS.get(adapter);
  if (!m) { m = new Map(); LOCKS.set(adapter, m); }
  const locks = m;
  const prev = locks.get(path) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  locks.set(path, tail);
  void tail.then(() => { if (locks.get(path) === tail) locks.delete(path); });
  return run;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** Fix reviews 2 and 5 of 0.648.8: save ids of this device's own saves, in
 *  this run, that broke off partway (written over the file in place, the old
 *  bytes not put back). A retry expecting the backup's version repairs those;
 *  a cut-short file naming any OTHER version came after the backup and is a
 *  conflict. In memory on purpose: a staged copy on disk can't say whose it
 *  is (hidden files sync too, so it may be another device's). After a
 *  restart the read answers that version from its staged copy instead (see
 *  readWith), so a save expects it. Save ids are random: one set serves every
 *  store; capped. */
const brokenOffSaves = new Set<string>();
/** Confirming round 4 (e), 0.648.13: for each note path where a save of this
 *  run broke off, the version its backup holds (the one the edit's retry
 *  expects). A file there naming no version is then this device's own write
 *  cut short, and the retry may repair it from the backup. Capped. */
const brokenOffAt = new Map<string, string>();
/** brokenOffAt for a write of ours that cut `path` short, its version still
 *  whole elsewhere (`saveId`). */
function rememberCutAt(path: string, saveId: string): void {
  brokenOffAt.delete(path);
  brokenOffAt.set(path, saveId);
  while (brokenOffAt.size > 200) {
    const first = brokenOffAt.keys().next().value as string | undefined;
    if (first === undefined) break;
    brokenOffAt.delete(first);
  }
}
/** 0.661.0: `left` is a write of one of `ours` broken off: its first bytes and
 *  no more. Anything else there after a failed write (the file never touched,
 *  another device's bytes) doesn't make a later file naming no version ours. */
function cutShortOf(left: Uint8Array, ...ours: Uint8Array[]): boolean {
  return ours.some((o) => left.length < o.length && sameBytes(left, o.subarray(0, left.length)));
}
function rememberBrokenOff(saveId: string, path?: string, before?: string | null): void {
  brokenOffSaves.delete(saveId);
  brokenOffSaves.add(saveId);
  while (brokenOffSaves.size > 200) {
    const first = brokenOffSaves.values().next().value as string | undefined;
    if (first === undefined) break;
    brokenOffSaves.delete(first);
  }
  if (path !== undefined) {
    if (before) rememberCutAt(path, before);
    else brokenOffAt.delete(path);
  }
}

/** An ArrayBuffer holding exactly `u`'s bytes (writeBinary takes a buffer). */
function bufferOf(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

/** Where a read's answer came from. `fromBackup`: a stand-in for the file.
 *  `repair` (0.669.0): the file is cut short and the staged copy of its very
 *  version answered; whether putting that in place worked. Never rejects.
 *  `damage` (0.669.4): with `fromBackup`, what's wrong with the file. */
export interface ReadFrom { fromBackup: boolean; damage?: SecureFailure; repair?: Promise<boolean> }

export class SecureNoteStore {
  constructor(private app: App) {}

  private get a(): Adapter { return this.app.vault.adapter; }

  notePath(folder: string, noteId: string): string {
    const base = folder.replace(/\/+$/, "");
    return base ? `${base}/${secureNoteFileName(noteId)}` : secureNoteFileName(noteId);
  }

  /** The file's bytes, or why they couldn't be had. Checks the size BEFORE
   *  reading so an oversized file is never pulled into memory. */
  private async bytesOf(path: string): Promise<SecureResult<Uint8Array>> {
    try {
      if (!(await this.a.exists(path))) return { ok: false, reason: "missing", detail: "no file" };
    } catch (e) { return { ok: false, reason: "io", detail: (e as Error).message }; }
    try {
      const st = await this.a.stat(path);
      if (st && st.size > SECURE_MAX_FILE_BYTES) return { ok: false, reason: "oversized", detail: `file is ${st.size} bytes, over the limit` };
    } catch (e) { return { ok: false, reason: "io", detail: (e as Error).message }; }
    try { return { ok: true, value: new Uint8Array(await this.a.readBinary(path)) }; }
    catch (e) {
      // Gone since the exists() check (deleted by sync, say) is "missing", not
      // damaged: a read must never answer a deleted note from its backup.
      try { if (!(await this.a.exists(path))) return { ok: false, reason: "missing", detail: "no file" }; } catch { /* io below */ }
      return { ok: false, reason: "io", detail: (e as Error).message };
    }
  }

  /** Read `path`, and if it's damaged and a `.bak` exists, the `.bak`. The
   *  `.bak` is checked against the NOTE's file name, so it can only ever answer
   *  for the note it was made from. */
  private async readWith<T>(path: string, decode: (bytes: Uint8Array, expected: string | null) => Promise<SecureResult<T>>): Promise<SecureResult<T & ReadFrom>> {
    const expected = secureNoteIdFromPath(path);
    const brokenBefore = brokenOffAt.get(path);
    const primary = await this.bytesOf(path);
    const first = primary.ok ? await decode(primary.value, expected) : primary;
    // 0.661.3: whole after all (the broken-off save never reached it, or it
    // was replaced since): a file emptying later isn't that save's doing.
    if (first.ok && brokenBefore !== undefined && brokenOffAt.get(path) === brokenBefore) brokenOffAt.delete(path);
    if (first.ok) return { ok: true, value: { ...first.value, fromBackup: false } };
    if (!BACKUP_REASONS.has(first.reason)) return first;
    // Fix review 5 of 0.648.8: a file CUT SHORT whose staged copy names the
    // same version: that copy is the version itself, whole (a save written
    // over the file in place that broke off, on this device or on another
    // whose hidden files sync). It answers as that version, not as a backup:
    // the newest text, which a save then expects.
    // Fix review 6: not for a save of THIS run that broke off
    // (brokenOffSaves): the edit still holds the version before it and its
    // retry expects that one (Rule 3 lets it repair), so the read answers
    // that version from the backup as before. Answering the broken-off
    // version made the session index it, and the edit's retry was refused
    // as "changed somewhere else" before the store was ever asked.
    // Fix review 7: also a file cut short BEFORE it names any version (an
    // in-place write, the read's own repair included, that broke off within
    // the first bytes) when a staged copy of this note is there: that copy is
    // at least as new as the backup (every save stages before it keeps a
    // backup), and is the only whole copy of a version the backup lacks.
    if (first.reason === "truncated" && primary.ok) {
      const named = saveIdIn(primary.value);
      const tmp = secureNoteStagingPaths(path).tmp;
      const staged = named === null || !brokenOffSaves.has(named) ? await this.bytesOf(tmp) : null;
      const id = staged?.ok ? saveIdIn(staged.value) : null;
      if (staged?.ok && id !== null && !brokenOffSaves.has(id) && (named === null || id === named)) {
        const whole = await decode(staged.value, expected);
        // Confirming round 3 (e), 0.648.11: with the file naming NO version,
        // the staged copy isn't known to be that version: a save whose staged
        // copy couldn't be removed afterwards (the removal is best effort, and
        // an app killed after the write in place skips it) leaves it there, an
        // older version, while another device's newer one is written over the
        // file (empty for a moment). So it answers as a stand-in, like the
        // backup (fromBackup): the session doesn't show it over a version it
        // already has, and nothing is written over the file from a read. A
        // save from it (Rule 3, stagedRead) puts it in place, but only from a
        // session that first knew the note through this stand-in (confirming
        // round 4: SecureNoteSave.expectStandIn); a header change likewise.
        if (whole.ok && named === null) {
          console.warn(`[Stashpad] ${path} is cut short before naming any version; showing the whole copy staged by its last save.`);
          return { ok: true, value: { ...whole.value, fromBackup: true, damage: first.reason } };
        }
        if (whole.ok) {
          console.warn(`[Stashpad] ${path} is cut short; showing the whole copy of that version staged by its save, and putting it in place.`);
          // Fix review 6: the cut-short file is repaired from it (queued
          // behind any save of this note, never awaited): left as it was,
          // the only whole copy was a hidden file, other devices couldn't
          // open the note, and a later save's staging wrote over it.
          const bytes = staged.value;
          const repair = withLock(this.a, path, () => this.placeStaged(path, tmp, id, bytes, false)).catch(() => false);
          return { ok: true, value: { ...whole.value, fromBackup: false, repair } };
        }
      }
    }
    const { bak } = secureNoteStagingPaths(path);
    const backup = await this.bytesOf(bak);
    if (!backup.ok) return first;
    const second = await decode(backup.value, expected);
    if (!second.ok) return first;
    console.warn(`[Stashpad] ${path} is damaged (${first.reason}); showing the copy kept from before its last save.`);
    return { ok: true, value: { ...second.value, fromBackup: true, damage: first.reason } };
  }

  /** What the plain prefix says (note id, key id, save id), without any key.
   *  "id-mismatch" when the file's name doesn't match the note inside. */
  async inspect(path: string): Promise<SecureResult<SecurePrefix>> {
    const b = await this.bytesOf(path);
    if (!b.ok) return b;
    const p = parseSecureFile(b.value);
    if (!p.ok) return p;
    const expected = secureNoteIdFromPath(path);
    if (expected !== p.value.prefix.noteId) {
      return { ok: false, reason: "id-mismatch", detail: `file name says ${expected ?? "(not a note name)"}, the note inside is ${p.value.prefix.noteId}`, prefix: p.value.prefix };
    }
    return { ok: true, value: p.value.prefix };
  }

  /** Open a note's header only (to list it). The body is not decrypted. */
  async readHeader(path: string, key: SecureKey): Promise<SecureResult<{ prefix: SecurePrefix; header: SecureNoteHeader } & ReadFrom>> {
    return this.readWith(path, (bytes, expected) => decodeSecureHeader(bytes, key, { expectedNoteId: expected }));
  }

  /** Open a whole note. */
  async read(path: string, key: SecureKey): Promise<SecureResult<{ prefix: SecurePrefix; header: SecureNoteHeader; body: string } & ReadFrom>> {
    const r = await this.readWith(path, (bytes, expected) => decodeSecureNote(bytes, key, { expectedNoteId: expected }));
    // Fix review 5: not awaited, so a read never waits behind a save queued
    // on this note (one stuck on a dead share, say). It never throws.
    if (r.ok && !r.value.fromBackup) void this.dropSupersededBackup(path, r.value.prefix.saveId);
    return r;
  }

  /** Confirming round 2 (e): a `.bak` older than a note that opens is never
   *  needed again (a backup only stands in for a DAMAGED file), and left in
   *  place it would answer for a later damaged version: a newer version
   *  arriving cut short by sync would show this old one, and a save from it
   *  would replace the newer file. Removed when the note (re-checked inside
   *  its queue, so never under a save in progress) still holds the version
   *  just read and the backup is another version. Body reads only (opening a
   *  note), so listing a folder costs nothing extra. Never throws. */
  private async dropSupersededBackup(path: string, saveId: string): Promise<void> {
    const { tmp, bak } = secureNoteStagingPaths(path);
    try {
      if (!(await this.a.exists(bak)) && !(await this.a.exists(tmp))) return;
      await withLock(this.a, path, async () => {
        const cur = await this.bytesOf(path);
        if (!cur.ok) return;
        const p = parseSecureFile(cur.value);                    // whole (exact lengths) and still the version read
        if (!p.ok || p.value.prefix.saveId !== saveId) return;
        // 0.661.0: a staged copy whose removal failed after its save is the
        // same bytes as the file: it goes, or it would answer later for a file
        // another device's newer version has just emptied. One holding any
        // OTHER version stays (hidden files sync: it may be a newer one).
        const t = await this.bytesOf(tmp);
        if (t.ok && sameBytes(t.value, cur.value)) await this.removeQuietly(tmp);
        const b = await this.bytesOf(bak);
        if (!b.ok || saveIdIn(b.value) === saveId) return;      // gone, or this very version
        // Only a backup under the note's own key: one under another key (a
        // re-key's copy of the old-key version, kept until its new bytes are
        // proven in place) can't stand in for this note's reads, and is the
        // re-key's to remove.
        const q = parseSecureFile(b.value);
        const bakKey = q.ok ? q.value.prefix.keyId : q.prefix?.keyId ?? null;
        if (bakKey !== p.value.prefix.keyId) return;
        await this.a.remove(bak);
      });
    } catch { /* a leftover backup; tried again on the next open */ }
  }

  /** Confirming round 2 (e): on a refused save, the backup stays only as the
   *  fallback for a version there now that's DAMAGED (still arriving, say).
   *  When what's there is whole (it opens, or it's another device's complete
   *  version this device can't open), the backup is superseded: it goes. */
  private async dropBackupIfSuperseded(bak: string, now: Uint8Array | null, key: SecureKey, noteId: string): Promise<void> {
    if (!now) return;
    const f = await this.failureWith(now, key, noteId);
    // Fix review 3: a file holding ANOTHER note isn't this note's newer
    // version; the backup may be this note's only copy.
    if (f === "id-mismatch") return;
    if (f === null || !BACKUP_REASONS.has(f)) await this.removeQuietly(bak);
  }

  /** Fix review 7 of 0.648.8: whether `file` is cut short in a way the staged
   *  copy of version `saveId` stands in for: it names that version, or it ends
   *  before naming any (an in-place write that broke off in its first bytes).
   *  A file naming another version is someone else's (still arriving). */
  private static stagedStandsIn(file: Uint8Array, saveId: string): boolean {
    const p = parseSecureFile(file);
    if (p.ok || p.reason !== "truncated") return false;
    const named = saveIdIn(file);
    return named === null || named === saveId;
  }

  /** Fix review 4 of 0.648.8: put back the staged copy of an earlier save of
   *  ours that broke off, while the file is still cut short as that version or
   *  before naming any (fix review 7: keyed on "still damaged", not on "names
   *  the id", which a write breaking off in its first bytes erases). Best
   *  effort. */
  private async keepLeftover(tmp: string, path: string, saveId: string, bytes: Uint8Array): Promise<void> {
    try {
      const now = await this.bytesOf(path);
      if (!now.ok || !SecureNoteStore.stagedStandsIn(now.value, saveId)) return;
      const t = await this.bytesOf(tmp);
      if (t.ok && sameBytes(t.value, bytes)) return;
      await this.a.writeBinary(tmp, bufferOf(bytes));
    } catch { /* the next save asks instead */ }
  }

  /** Fix review 6 of 0.648.8: put the staged copy of a version in place over
   *  the file it was staged for, while that file is still cut short as that
   *  version or before naming any (stagedStandsIn), and the staged copy is
   *  still exactly `bytes`. The staged copy goes only once the whole bytes are
   *  proven in place. A write that breaks off may leave a file naming no
   *  version at all (fix review 7), and the staged copy stays: reads, saves
   *  and keepLeftover all still treat it as the version. The caller holds the
   *  note's queue. Never throws.
   *  Confirming round 3 (e), 0.648.11: over a file naming no version only
   *  with `blankOk` (a save from this very version): the staged copy may be
   *  an older one left behind, and the empty file another device's version
   *  being written. */
  private async placeStaged(path: string, tmp: string, saveId: string, bytes: Uint8Array, blankOk: boolean): Promise<boolean> {
    try {
      const t = await this.bytesOf(tmp);
      if (!t.ok || !sameBytes(t.value, bytes)) return false;
      // 0.661.0: the note itself is looked at last, right before the write:
      // another device's whole version landing while the staged copy was read
      // used to be written over.
      const now = await this.bytesOf(path);
      if (!now.ok || !SecureNoteStore.stagedStandsIn(now.value, saveId)) return false;
      if (!blankOk && saveIdIn(now.value) === null) return false;
      // Confirming round 4 (e), 0.648.13: from here a failure may leave the
      // file cut short by this very write: a save expecting `saveId` may then
      // still repair it (brokenOffAt), as after one of its own saves.
      // 0.661.0: only when what's there now IS this write cut short.
      let left: Uint8Array | null = null;
      try { await this.a.writeBinary(path, bufferOf(bytes)); } catch { /* checked below */ }
      try { left = new Uint8Array(await this.a.readBinary(path)); } catch { left = null; }
      if (!left || !sameBytes(left, bytes)) {
        // Couldn't be looked at (the share went away mid-write): it may be.
        if (!left || (!sameBytes(left, now.value) && cutShortOf(left, bytes))) rememberCutAt(path, saveId);
        return false;
      }
      await this.removeQuietly(tmp);
      return true;
    } catch { return false; }
  }

  /** Seal and save one note as `<folder>/<header.id>.stashsec`, following the
   *  rules at the top of this file. Throws if the note could not be saved intact;
   *  the error says whether the previous version is still in place. With
   *  `note.expectSaveId` (SecureNoteSave), a file that isn't that version is
   *  refused (an error with `code` "conflict" / "gone"; isSecureSaveRefusal),
   *  nothing changed. */
  async write(
    folder: string, key: SecureKey, note: SecureNoteSave,
    /** 0.637.0 (Convert to secure folder, blind review rounds 9 and 12):
     *  bytes already sealed (encodeSecureNote) for exactly this note, so a
     *  caller can record their hash before the note is in place. Rule 1 still
     *  proves they open back to this note; otherwise nothing is written. */
    opts: { sealed?: Uint8Array } = {},
  ): Promise<{ path: string; prefix: SecurePrefix }> {
    const noteId = note.header.id;
    if (!isSecureNoteId(noteId)) throw new Error("Can't save a secure note without a valid id.");
    const path = this.notePath(folder, noteId);

    // Join this note's queue NOW, before any await: saves then land in the order
    // they were asked for. Taking the lock after sealing would order them by
    // whichever seal finished first, so a slow older save of a long note could
    // land after a newer short one and undo it.
    return withLock(this.a, path, async () => {
      // Rule 1: the sealed bytes must open back to exactly this note.
      const bytes = opts.sealed ?? await encodeSecureNote(note, key);
      const check = await decodeSecureNote(bytes, key, { expectedNoteId: noteId });
      const enc = new TextEncoder();
      if (!check.ok
        || JSON.stringify(check.value.header) !== JSON.stringify(note.header)
        || !sameBytes(enc.encode(check.value.body), enc.encode(note.body))) {
        throw new Error(`Couldn't save ${path}: the sealed note didn't open back to the same note. Nothing was changed.`);
      }
      const prefix = check.value.prefix;
      const { tmp, bak } = secureNoteStagingPaths(path);
      const expect = note.expectSaveId;
      // Confirming round 4 (e), 0.648.13: whether a file naming no version may
      // be taken for `expect` from a copy left next to it (SecureNoteSave).
      const standInOk = typeof expect === "string" && (note.expectStandIn === true || brokenOffAt.get(path) === expect);

      // Fix reviews 3-5 of 0.648.8: a staged copy left by an earlier save of
      // this note that broke off (the app killed while it wrote over the
      // file, or the old bytes couldn't be put back) is the whole version the
      // cut-short file names, and reads answer from it. This save's own
      // staging replaces it, so it's kept in memory and put back on any way
      // out of this save that didn't save, while the file still names it.
      let leftover: string | null = null;
      let leftoverBytes: Uint8Array | null = null;
      try {
        const t = await this.bytesOf(tmp);
        if (t.ok) { const tp = parseSecureFile(t.value); if (tp.ok && tp.value.prefix.noteId === noteId) { leftover = tp.value.prefix.saveId; leftoverBytes = t.value; } }
      } catch { leftover = null; }
      // Fix review 6: before this save stages over it, a leftover that the
      // cut-short file names (and that reads answer from: not a save of this
      // run) goes into place. Otherwise, from the staging until the new bytes
      // are proven, that version was only in memory: an app killed then left
      // the cut-short file, this save's staged copy (another version, which
      // doesn't answer) and an older backup, which then showed with no sign.
      // Fix review 7: `answers` = reads answer from this leftover while the
      // file is cut short as its version or before naming any (readWith's
      // rule exactly), so Rule 3 takes it, not the backup, as the version read.
      const answers = leftover !== null && leftoverBytes !== null && !brokenOffSaves.has(leftover)
        && await this.opensWith(leftoverBytes, key, noteId);
      // Confirming round 3 (e): over a file naming no version, only for a save
      // from that very version (a save expecting another is refused below,
      // and used to leave the staged copy, maybe an older one, as the file).
      // Confirming round 4 (e): and only for a caller that knew that version
      // from the stand-in itself (standInOk): one that read it from the whole
      // file, before it emptied, may be meeting another device's version.
      if (answers && leftover && leftoverBytes && expect !== null
        && await this.placeStaged(path, tmp, leftover, leftoverBytes, expect === leftover && standInOk)) {
        leftover = null; leftoverBytes = null;
      }
      let saved = false;
      try {

        // Rule 2: stage and prove it landed intact.
        try {
          await this.a.writeBinary(tmp, bufferOf(bytes));
          if (!sameBytes(new Uint8Array(await this.a.readBinary(tmp)), bytes)) throw new Error("read-back didn't match");
        } catch (e) {
          await this.removeQuietly(tmp);
          throw new Error(`Couldn't stage ${path}: ${(e as Error).message}. Nothing was changed.`);
        }

        // Rule 3: keep what's there now. 0.648.0 (blind review G1): with
        // `expectSaveId`, first make sure it IS the version the caller read,
        // here inside the note's queue, on the very bytes that would be kept.
        // (The session's own check uses its index, which hears of another
        // device's save only once that file's vault event is handled.)
        let prev: Uint8Array | null = null;
        let prevOpens = true;
        let wroteBak = false;
        try {
          const there = await this.a.exists(path);
          if (expect === null && there) throw refusal("conflict", `Couldn't save ${path}: a note with that id is already there. Nothing was changed.`);
          if (there) {
            // Whatever is there must fit in memory to be kept; a file over the
            // cap isn't one of ours, and it isn't ours to replace either.
            const st = await this.a.stat(path);
            if (st && st.size > SECURE_MAX_FILE_BYTES) throw new Error("the file there is too big to be a secure note");
            prev = new Uint8Array(await this.a.readBinary(path));
          }
          // "Opens" means decrypts with this key, not just parses: a file with
          // damaged ciphertext still has the right shape.
          const fail = prev !== null ? await this.failureWith(prev, key, noteId) : null;
          const opens = prev !== null && fail === null;
          prevOpens = opens;
          // Confirming round (e): "damaged" exactly as reads decide it
          // (BACKUP_REASONS). A file sealed with a key this device doesn't have
          // yet, or in a newer format, isn't damaged: it's another device's
          // version, never answered from the backup, and must not be replaced as
          // if it were the version read (a leftover backup used to let it be).
          const damaged = fail !== null && BACKUP_REASONS.has(fail);
          if (typeof expect === "string") {
            if (!prev) throw refusal("gone", `Couldn't save ${path}: it isn't there any more. Nothing was changed.`);
            // A damaged file was read from its backup (readWith): the backup is
            // the version the caller read. Fix review 1 of 0.648.8: not when
            // the file is CUT SHORT and names another version. A file cut short
            // keeps its prefix, and one naming a different save id is a version
            // that came after the backup: another device's, most likely still
            // arriving by sync (or a save of ours that broke off). Replacing it
            // from the backup's version is a conflict for the person to decide
            // (Overwrite still can). A whole file that doesn't decrypt (bit rot)
            // is repaired from the backup as before, and so (fix reviews 2-5)
            // is a save of this device's own that broke off in this run
            // (brokenOffSaves). After a restart the read answers that version
            // from its staged copy, so a save expects it (the first test).
            const there = saveIdIn(prev);
            // 0.661.0: also "malformed" naming another version: a sync tool
            // that rewrites the file without emptying it first leaves a new
            // beginning with the old version's tail until it's done.
            const arriving = (fail === "truncated" || fail === "malformed") && there !== null && !brokenOffSaves.has(there);
            // Fix review 7: cut short before naming any version, with a
            // staged copy reads answer from: that staged version is the one
            // read (not the backup's, which a save would otherwise accept and
            // then remove the only whole copy of the newer version).
            const stagedRead = fail === "truncated" && there === null && answers && leftover !== null;
            // Confirming round 4 (e), 0.648.13: a file naming NO version is
            // taken for the staged copy's or the backup's version only with
            // standInOk. A copy left behind (a clean-up removal that failed,
            // an app killed after the write, a put-back whose backup stayed)
            // can hold the very version read from the whole file; the file
            // emptying afterwards is then another device's version arriving,
            // which this save would have written over.
            // 0.661.3: nor when the staged copy is whole but can't be opened here
            // (another device's key): it may be the only copy of its version,
            // and this save's staging would replace it. Overwrite still can.
            const stagedLocked = there === null && leftover !== null && !answers && !brokenOffSaves.has(leftover);
            const same = there === expect
              || (stagedRead ? expect === leftover && standInOk
                : !stagedLocked && damaged && !arriving && (there !== null || standInOk) && await this.backupIs(bak, expect, key, noteId));
            if (!same) {
              // Fix review 4: as the later refusals, a backup a WHOLE other
              // version supersedes goes (damaged, or another note: it stays).
              await this.dropBackupIfSuperseded(bak, prev, key, noteId);
              throw refusal("conflict", `Couldn't save ${path}: it was changed somewhere else since it was read. Nothing was changed.`);
            }
          }
          // A DAMAGED current file doesn't replace a backup that opens: that
          // backup (left by an earlier interrupted save) may be the last good
          // copy. One that's only not ours to open (another key, a newer format:
          // an Overwrite the person chose) does become the backup, so an
          // Overwrite that fails halfway leaves THAT version to fall back on;
          // once the Overwrite is proven in place (Rule 6) the backup goes, as
          // with any save.
          if (prev && (opens || !damaged || !(await this.backupOpens(bak, key, noteId)))) {
            wroteBak = true;      // before the write: a write that fails halfway leaves a partial file
            await this.a.writeBinary(bak, bufferOf(prev));
            if (!sameBytes(new Uint8Array(await this.a.readBinary(bak)), prev)) throw new Error("backup read-back didn't match");
          }
        } catch (e) {
          await this.removeQuietly(tmp);
          // A half-written backup is no use to a later read.
          if (wroteBak) await this.removeQuietly(bak);
          if (isSecureSaveRefusal(e)) throw e;
          throw new Error(`Couldn't keep a copy of ${path} before saving: ${(e as Error).message}. Nothing was changed.`);
        }

        // Round 2 (e): look again right before the replace. Rule 3 checked the
        // version, then decrypted it and wrote and read back its backup (long
        // for a big note on a slow share); a save from another device landing
        // meanwhile was replaced, and the backup held the older version, so
        // theirs was gone. Now the window is the replace itself.
        if (expect !== undefined) {
          // Fix review: a file over the cap isn't read (as Rule 3), and one gone
          // meanwhile is refused as gone, not as changed. Fix review 2: the
          // backup Rule 3 wrote and read back is kept on a refusal: it holds
          // the version read, complete, and may have replaced an older backup
          // (the fallback if the other version turns out damaged).
          let changed: boolean;
          let gone = false;
          let nowBytes: Uint8Array | null = null;
          try {
            const nowThere = await this.a.exists(path);
            if (expect === null) changed = nowThere;
            else if (!nowThere || !prev) { changed = true; gone = !nowThere; }
            else {
              const st = await this.a.stat(path);
              if (!st) { changed = true; gone = true; }
              else if (st.size !== prev.length) changed = true;
              else {
                let now: Uint8Array | null = null;
                try { now = new Uint8Array(await this.a.readBinary(path)); }
                catch (e) { if (await this.a.exists(path)) throw e; }   // deleted since exists(): gone
                changed = !now || !sameBytes(now, prev);
                gone = !now;
                nowBytes = now;
              }
            }
          } catch (e) {
            await this.removeQuietly(tmp);
            throw new Error(`Couldn't save ${path}: it couldn't be checked again before saving (${(e as Error).message}). Nothing was changed.`);
          }
          if (changed) {
            await this.removeQuietly(tmp);
            if (gone) throw refusal("gone", `Couldn't save ${path}: it isn't there any more. Nothing was changed.`);
            // Confirming round 2 (e): the backup stays only while the version
            // there now is damaged (see dropBackupIfSuperseded).
            if (!nowBytes) { const b = await this.bytesOf(path); nowBytes = b.ok ? b.value : null; }   // fix review 1: the size cap
            await this.dropBackupIfSuperseded(bak, nowBytes, key, noteId);
            throw refusal("conflict", `Couldn't save ${path}: it was changed somewhere else since it was read. Nothing was changed.`);
          }
        }

        // Rule 4: put the new bytes in place without ever removing the note.
        // Fix review 3: written over in place, the staged copy stays until the
        // new bytes are proven (Rule 5): if the app is killed meanwhile, it
        // tells the next save that the cut-short file is this device's own.
        let placed = false;
        try { await this.a.rename(tmp, path); placed = true; }
        catch {
          try { await this.a.writeBinary(path, bufferOf(bytes)); placed = true; } catch { /* checked below */ }
        }

        // Rule 5: prove it, or put the old bytes back.
        let ok = false;
        let after: Uint8Array | null = null;
        try { after = new Uint8Array(await this.a.readBinary(path)); ok = placed && sameBytes(after, bytes); } catch { ok = false; }
        // Confirming round (e): what's there may be another device's whole
        // version that landed right after ours (complete, this note, a save id
        // that's neither ours nor the one replaced). Putting the old bytes back,
        // or removing a new note, would throw theirs away: it stays, and the
        // save is refused as changed elsewhere (the caller keeps its text).
        if (!ok && after && !sameBytes(after, prev ?? new Uint8Array(0))) {
          // 0.661.2: or the beginning of one, still arriving (it already names
          // its version). Cut shorter than that it can't be told from ours.
          if (landedInstead(after, noteId, prefix.saveId, prev, prevOpens)) {
            // The backup stays only if theirs is damaged (as for the refusal
            // above): the fallback for it. Theirs whole: superseded, it goes.
            await this.removeQuietly(tmp);
            await this.dropBackupIfSuperseded(bak, after, key, noteId);
            throw refusal("conflict", `Couldn't save ${path}: another version was saved there at the same moment, so it was kept and this one wasn't.`);
          }
        }
        if (!ok) {
          let restored = false;
          if (prev) {
            // 0.661.0: looked at even when this write fails too: a file no
            // write ever touched still holds the old bytes.
            let left: Uint8Array | null = null;
            try { await this.a.writeBinary(path, bufferOf(prev)); } catch { /* checked below */ }
            try { left = new Uint8Array(await this.a.readBinary(path)); restored = sameBytes(left, prev); } catch { restored = false; }
            // The backup this save made is now a duplicate of the restored file.
            // One left by an EARLIER save stays: it may be the last good copy.
            if (restored && wroteBak) await this.removeQuietly(bak);
            // Not put back: the file may be this save cut short. Its staged
            // copy stays (fix reviews 3 and 5: the whole version, which reads
            // answer from); put back, it goes.
            if (restored) await this.removeQuietly(tmp);
            else {
              // What the retry expects. 0.669.0: `prev` can itself be a save of
              // ours cut short (0.661.3), naming that save or nothing, so it's
              // the version this save expected; with none (Overwrite), the one
              // the kept backup holds.
              let before: string | null = typeof expect === "string" ? expect : null;
              if (!before && !wroteBak) { const b = await this.bytesOf(bak); if (b.ok) before = saveIdIn(b.value); }
              rememberBrokenOff(prefix.saveId, path, !left || cutShortOf(left, bytes, prev)
                ? before ?? saveIdIn(prev) ?? brokenOffAt.get(path) ?? null : null);
            }
          } else {
            await this.removeQuietly(tmp);
            // A new note that didn't land intact: don't leave a broken file
            // behind for the list to trip over. The caller still has the text.
            await this.removeQuietly(path);
          }
          throw new Error(`Couldn't save ${path}. ${prev
            ? (restored ? "The previous version was put back." : "The previous version is kept in the hidden backup next to it.")
            : "It was a new note, so nothing else changed."}`);
        }

        // Rule 6.
        await this.removeQuietly(tmp);
        await this.removeQuietly(bak);
        brokenOffAt.delete(path);
        saved = true;
        return { path, prefix };
      } finally {
        if (!saved && leftover && leftoverBytes) await this.keepLeftover(tmp, path, leftover, leftoverBytes);
      }
    });
  }

  /** 0.623.0: move a note file to `to` (into its folder's trash and back),
   *  with its hidden `.bak` if it has one (a note that only opens from its
   *  backup must not lose the good copy). The bytes don't change, so no key is
   *  needed and the note keeps its save id. Refuses when `to` already exists.
   *  Through the vault when Obsidian knows the file, so its index and sync see
   *  a move. Both paths' save queues are held (taken in path order, so two
   *  opposite moves can't wait on each other). */
  async move(from: string, to: string): Promise<void> {
    const [first, second] = [from, to].sort();
    return withLock(this.a, first, () => withLock(this.a, second, async () => {
      // `code: "exists"` lets a restore skip a note whose place was taken.
      if (await this.a.exists(to)) throw Object.assign(new Error(`Couldn't move ${from}: ${to} is already there.`), { code: "exists" });
      // `code: "missing"` (0.623.5): a restore skips a note whose trashed file
      // is gone (sync, or removed by hand); retrying could never bring it back.
      if (!(await this.a.exists(from))) throw Object.assign(new Error(`Couldn't move ${from}: it isn't there any more.`), { code: "missing" });
      const dir = to.slice(0, Math.max(0, to.lastIndexOf("/")));
      if (dir && !(await this.a.exists(dir))) {
        try { await this.app.vault.createFolder(dir); }
        catch (e) { if (!(await this.a.exists(dir))) throw e; }   // made meanwhile is fine
      }
      const f = this.app.vault.getAbstractFileByPath(from);
      // A TFile without importing the class (this module also runs in tests).
      if (f && "extension" in f) await this.app.vault.rename(f, to);
      else await this.a.rename(from, to);
      const fb = secureNoteStagingPaths(from).bak;
      const tb = secureNoteStagingPaths(to).bak;
      try {
        if (await this.a.exists(fb)) {
          if (await this.a.exists(tb)) await this.a.remove(tb);   // a stale one from an older move
          await this.a.rename(fb, tb);
        }
      } catch { /* the note itself moved; a backup left behind is only a leftover */ }
      // Fix review 4: a staged copy kept by a save that broke off goes with
      // the note (it says the cut-short file is this device's own).
      const ft = secureNoteStagingPaths(from).tmp;
      const tt = secureNoteStagingPaths(to).tmp;
      try {
        if (await this.a.exists(ft)) {
          if (await this.a.exists(tt)) await this.a.remove(tt);
          await this.a.rename(ft, tt);
        }
      } catch { /* a leftover; still sealed */ }
    }));
  }

  /** True if `bytes` open completely (header and body) as note `noteId` with `key`. */
  private async opensWith(bytes: Uint8Array, key: SecureKey, noteId: string): Promise<boolean> {
    return (await this.failureWith(bytes, key, noteId)) === null;
  }

  /** Why `bytes` don't open with `key` as note `noteId`, or null when they do. */
  private async failureWith(bytes: Uint8Array, key: SecureKey, noteId: string): Promise<SecureFailure | null> {
    const r = await decodeSecureNote(bytes, key, { expectedNoteId: noteId });
    return r.ok ? null : r.reason;
  }

  /** True if the backup at `bak` is there and opens with `key`. Never throws. */
  private async backupOpens(bak: string, key: SecureKey, noteId: string): Promise<boolean> {
    const b = await this.bytesOf(bak);
    return b.ok && await this.opensWith(b.value, key, noteId);
  }

  /** G1: true if the backup at `bak` is the version with save id `saveId` and
   *  opens with `key` (what a read answered from it). Never throws. */
  private async backupIs(bak: string, saveId: string, key: SecureKey, noteId: string): Promise<boolean> {
    const b = await this.bytesOf(bak);
    return b.ok && saveIdIn(b.value) === saveId && await this.opensWith(b.value, key, noteId);
  }

  private async removeQuietly(path: string): Promise<void> {
    try { if (await this.a.exists(path)) await this.a.remove(path); } catch { /* harmless leftover */ }
  }
}
