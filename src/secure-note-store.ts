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
 *     `.bak` that does.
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

type Adapter = App["vault"]["adapter"];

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

/** An ArrayBuffer holding exactly `u`'s bytes (writeBinary takes a buffer). */
function bufferOf(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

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
  private async readWith<T>(path: string, decode: (bytes: Uint8Array, expected: string | null) => Promise<SecureResult<T>>): Promise<SecureResult<T & { fromBackup: boolean }>> {
    const expected = secureNoteIdFromPath(path);
    const primary = await this.bytesOf(path);
    const first = primary.ok ? await decode(primary.value, expected) : primary;
    if (first.ok) return { ok: true, value: { ...first.value, fromBackup: false } };
    if (!BACKUP_REASONS.has(first.reason)) return first;
    const { bak } = secureNoteStagingPaths(path);
    const backup = await this.bytesOf(bak);
    if (!backup.ok) return first;
    const second = await decode(backup.value, expected);
    if (!second.ok) return first;
    console.warn(`[Stashpad] ${path} is damaged (${first.reason}); showing the copy kept from before its last save.`);
    return { ok: true, value: { ...second.value, fromBackup: true } };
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
  async readHeader(path: string, key: SecureKey): Promise<SecureResult<{ prefix: SecurePrefix; header: SecureNoteHeader; fromBackup: boolean }>> {
    return this.readWith(path, (bytes, expected) => decodeSecureHeader(bytes, key, { expectedNoteId: expected }));
  }

  /** Open a whole note. */
  async read(path: string, key: SecureKey): Promise<SecureResult<{ prefix: SecurePrefix; header: SecureNoteHeader; body: string; fromBackup: boolean }>> {
    return this.readWith(path, (bytes, expected) => decodeSecureNote(bytes, key, { expectedNoteId: expected }));
  }

  /** Seal and save one note as `<folder>/<header.id>.stashsec`, following the
   *  rules at the top of this file. Throws if the note could not be saved intact;
   *  the error says whether the previous version is still in place. */
  async write(
    folder: string, key: SecureKey, note: SecureNoteInput,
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

      // Rule 2: stage and prove it landed intact.
      try {
        await this.a.writeBinary(tmp, bufferOf(bytes));
        if (!sameBytes(new Uint8Array(await this.a.readBinary(tmp)), bytes)) throw new Error("read-back didn't match");
      } catch (e) {
        await this.removeQuietly(tmp);
        throw new Error(`Couldn't stage ${path}: ${(e as Error).message}. Nothing was changed.`);
      }

      // Rule 3: keep what's there now.
      let prev: Uint8Array | null = null;
      let wroteBak = false;
      try {
        if (await this.a.exists(path)) {
          // Whatever is there must fit in memory to be kept; a file over the
          // cap isn't one of ours, and it isn't ours to replace either.
          const st = await this.a.stat(path);
          if (st && st.size > SECURE_MAX_FILE_BYTES) throw new Error("the file there is too big to be a secure note");
          prev = new Uint8Array(await this.a.readBinary(path));
          // A current file that won't OPEN doesn't replace a backup that does:
          // that backup (left by an earlier interrupted save) may be the last
          // good copy. "Opens" means decrypts with this key, not just parses: a
          // file with damaged ciphertext still has the right shape.
          if (await this.opensWith(prev, key, noteId) || !(await this.backupOpens(bak, key, noteId))) {
            wroteBak = true;      // before the write: a write that fails halfway leaves a partial file
            await this.a.writeBinary(bak, bufferOf(prev));
            if (!sameBytes(new Uint8Array(await this.a.readBinary(bak)), prev)) throw new Error("backup read-back didn't match");
          }
        }
      } catch (e) {
        await this.removeQuietly(tmp);
        // A half-written backup is no use to a later read.
        if (wroteBak) await this.removeQuietly(bak);
        throw new Error(`Couldn't keep a copy of ${path} before saving: ${(e as Error).message}. Nothing was changed.`);
      }

      // Rule 4: put the new bytes in place without ever removing the note.
      let placed = false;
      try { await this.a.rename(tmp, path); placed = true; }
      catch {
        try { await this.a.writeBinary(path, bufferOf(bytes)); placed = true; } catch { /* checked below */ }
        await this.removeQuietly(tmp);
      }

      // Rule 5: prove it, or put the old bytes back.
      let ok = false;
      try { ok = placed && sameBytes(new Uint8Array(await this.a.readBinary(path)), bytes); } catch { ok = false; }
      if (!ok) {
        let restored = false;
        if (prev) {
          try {
            await this.a.writeBinary(path, bufferOf(prev));
            restored = sameBytes(new Uint8Array(await this.a.readBinary(path)), prev);
          } catch { restored = false; }
          // The backup this save made is now a duplicate of the restored file.
          // One left by an EARLIER save stays: it may be the last good copy.
          if (restored && wroteBak) await this.removeQuietly(bak);
        } else {
          // A new note that didn't land intact: don't leave a broken file
          // behind for the list to trip over. The caller still has the text.
          await this.removeQuietly(path);
        }
        throw new Error(`Couldn't save ${path}. ${prev
          ? (restored ? "The previous version was put back." : "The previous version is kept in the hidden backup next to it.")
          : "It was a new note, so nothing else changed."}`);
      }

      // Rule 6.
      await this.removeQuietly(bak);
      return { path, prefix };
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
    }));
  }

  /** True if `bytes` open completely (header and body) as note `noteId` with `key`. */
  private async opensWith(bytes: Uint8Array, key: SecureKey, noteId: string): Promise<boolean> {
    return (await decodeSecureNote(bytes, key, { expectedNoteId: noteId })).ok;
  }

  /** True if the backup at `bak` is there and opens with `key`. Never throws. */
  private async backupOpens(bak: string, key: SecureKey, noteId: string): Promise<boolean> {
    const b = await this.bytesOf(bak);
    return b.ok && await this.opensWith(b.value, key, noteId);
  }

  private async removeQuietly(path: string): Promise<void> {
    try { if (await this.a.exists(path)) await this.a.remove(path); } catch { /* harmless leftover */ }
  }
}
