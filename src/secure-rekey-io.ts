// 0.635.0: secure folders step 7, "Replace key": the vault side of the
// re-encrypt (src/secure-rekey.ts holds the order of the steps and is unit
// tested; this is the reading and writing it asks for), plus the `_old-key/`
// folder: the parked old key file, its size, and "Remove the old copy".
import type { App, TAbstractFile } from "obsidian";
import type { StashKey } from "./folder-keystore";
import {
  OLD_KEY_FILE_NAME, SECURE_OLD_KEY_DIR, oldKeyDir, rekeyBackupPath, rekeyItems, type RekeyDeps, type RekeyItem,
} from "./secure-rekey";
import { SECURE_TRASH_DIR, parseSecureFile, secureNoteIdFromPath } from "./secure-note-format";
import { SECURE_FILES_DIR, inspectSecureFile } from "./secure-file-format";
import { landedInstead } from "./secure-note-store";
import { deletedFilesGoTo, trashVaultFile } from "./trash";

type Adapter = App["vault"]["adapter"];
const clean = (p: string): string => (p ?? "").replace(/^\/+|\/+$/g, "");

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function bufferOf(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}
/** `.<name>.tmp` next to `path`: the same hidden staging name the note and
 *  file stores use, so every scan that skips their staging files skips it. */
function stagingPath(path: string): string {
  const i = path.lastIndexOf("/");
  return `${i >= 0 ? path.slice(0, i + 1) : ""}.${path.slice(i + 1)}.tmp`;
}


/** Whether `bytes` are a complete sealed file that belongs at `path` (its
 *  shape; nothing is decrypted). */
function wholeFileOf(path: string, bytes: Uint8Array): boolean {
  const id = secureNoteIdFromPath(path);
  const p = parseSecureFile(bytes);
  // 0.675.0: a sync conflict copy of a note isn't named by its id.
  if (id === null) return p.ok || inspectSecureFile(bytes).ok;
  return p.ok && p.value.prefix.noteId === id;
}

export class SecureRekeyIO implements RekeyDeps {
  constructor(private app: App) {}
  private get a(): Adapter { return this.app.vault.adapter; }
  /** Confirming round 6 (e), 0.648.16: `path` → the save ids of this run's
   *  re-seals of it whose write broke off with the old bytes not put back
   *  (the backup holds the same text). In memory only. */
  private cutShort = new Map<string, Set<string>>();

  ownCutShort(path: string, saveId: string): boolean {
    return this.cutShort.get(path)?.has(saveId) ?? false;
  }

  async read(path: string): Promise<Uint8Array | null> {
    try {
      if (!(await this.a.exists(path))) return null;
      return new Uint8Array(await this.a.readBinary(path));
    } catch (e) {
      // Gone since the exists() check (sync): "not there", like the stores.
      try { if (!(await this.a.exists(path))) return null; } catch { /* below */ }
      throw e;
    }
  }

  exists(path: string): Promise<boolean> { return this.a.exists(path); }

  /** Make `dir` and every folder above it that's missing, one at a time. */
  private async ensureDir(dir: string): Promise<void> {
    const parts = clean(dir).split("/").filter(Boolean);
    for (let i = 1; i <= parts.length; i++) {
      const p = parts.slice(0, i).join("/");
      if (await this.a.exists(p)) continue;
      try { await this.app.vault.createFolder(p); }
      catch (e) { if (!(await this.a.exists(p))) throw e; }   // made meanwhile is fine
    }
  }

  async keep(path: string, bytes: Uint8Array): Promise<void> {
    const i = path.lastIndexOf("/");
    if (i > 0) await this.ensureDir(path.slice(0, i));
    if (await this.a.exists(path)) throw new Error("a file is already there");
    await this.a.writeBinary(path, bufferOf(bytes));
    let ok = false;
    try { ok = same(new Uint8Array(await this.a.readBinary(path)), bytes); } catch { ok = false; }
    if (!ok) {
      // It was new: whatever landed there is ours.
      try { await this.a.remove(path); } catch { /* a stray partial copy, still sealed */ }
      throw new Error("the copy didn't land intact");
    }
  }

  async place(path: string, bytes: Uint8Array, prev: Uint8Array): Promise<"placed" | "changed" | "failed"> {
    let now: Uint8Array;
    try { now = new Uint8Array(await this.a.readBinary(path)); } catch { return "changed"; }
    if (!same(now, prev)) return "changed";
    try { await this.a.writeBinary(path, bufferOf(bytes)); } catch { return "failed"; }
    try { return same(new Uint8Array(await this.a.readBinary(path)), bytes) ? "placed" : "failed"; } catch { return "failed"; }
  }

  async dropBackup(path: string, bytes: Uint8Array): Promise<void> {
    const bak = rekeyBackupPath(path);
    const now = await this.read(bak);
    if (now && same(now, bytes)) await this.a.remove(bak);
  }

  async dropKept(path: string, bytes: Uint8Array): Promise<void> {
    const now = await this.read(path);
    if (now && same(now, bytes) && path.includes(`/${SECURE_OLD_KEY_DIR}/`)) await this.a.remove(path);
  }

  async replace(path: string, next: Uint8Array, prev: Uint8Array, opts: { fromBackup?: boolean } = {}): Promise<void> {
    const tmp = stagingPath(path);
    const bak = rekeyBackupPath(path);
    const drop = async (p: string): Promise<void> => { try { if (await this.a.exists(p)) await this.a.remove(p); } catch { /* harmless */ } };
    try {
      await this.a.writeBinary(tmp, bufferOf(next));
      if (!same(new Uint8Array(await this.a.readBinary(tmp)), next)) throw new Error("read-back didn't match");
    } catch (e) {
      await drop(tmp);
      throw new Error(`couldn't stage the new version: ${(e as Error).message}`);
    }
    // Review round 1: Obsidian 1.15.1's adapter refuses a rename onto an
    // existing file, so the file is written over in place below. A crash or a
    // phone killing the app mid-write would leave it cut short; a hidden
    // `.bak` of the old bytes (the note store's own backup name, which its
    // reads fall back to) is kept until the new bytes are proven in place.
    // Review round 2: when `next` was made FROM that backup (the file itself
    // is damaged), the backup is the good version and stays as it is.
    if (!opts.fromBackup) {
      try {
        await this.a.writeBinary(bak, bufferOf(prev));
        if (!same(new Uint8Array(await this.a.readBinary(bak)), prev)) throw new Error("backup read-back didn't match");
      } catch (e) {
        await drop(tmp);
        await drop(bak);
        throw new Error(`couldn't keep a backup before writing: ${(e as Error).message}`);
      }
    }
    // 0.661.1: look again right before the write. Staging and keeping the
    // backup take a while for a big file or a slow share, and another
    // device's version landing meanwhile was written over (a note deleted
    // meanwhile came back).
    let now: Uint8Array | null = null;
    let unread = false;
    try { now = await this.read(path); } catch { unread = true; }
    if (unread || !now || !same(now, prev)) {
      await drop(tmp);
      // The backup goes once what's there is whole, or (our own) when the
      // file is gone: the old bytes are in `_old-key` (keepOldCopy runs
      // first). 0.661.2: it stays while the other version is only partly
      // there, as in the note store: until it's whole, reads need it.
      if (now ? wholeFileOf(path, now) : !unread && !opts.fromBackup) await drop(bak);
      throw new Error(unread ? "the file couldn't be checked again before writing; it was left as it is"
        : now ? "another version was saved meanwhile; it was kept, and this one wasn't re-encrypted"
          : "the file was deleted meanwhile");
    }
    // Never remove the file first: rename over it, or (where that isn't
    // allowed) write straight over it.
    let placed = false;
    try { await this.a.rename(tmp, path); placed = true; }
    catch {
      try { await this.a.writeBinary(path, bufferOf(next)); placed = true; } catch { /* checked below */ }
      await drop(tmp);
    }
    let ok = false;
    let after: Uint8Array | null = null;
    try { after = new Uint8Array(await this.a.readBinary(path)); ok = placed && same(after, next); } catch { ok = false; }
    if (ok) { await drop(bak); return; }
    // Fix review 6 (as the note store's Rule 5): another device's whole
    // version of the note that landed right after this write isn't written
    // over with the old bytes; it stays and this re-seal fails (the note is
    // tried again, or counted, by the caller). Fix review 7: also when
    // re-sealing from the backup: there `prev` is the damaged file (often a
    // download cut short), and the whole version landing is the very one it
    // was cut from. Our own bytes, and a cut-short write of ours, never get
    // here (`same(after, prev)`, and parsing needs the exact lengths).
    if (after && !same(after, prev)) {
      const id = secureNoteIdFromPath(path);
      const q = parseSecureFile(next);
      // 0.661.2: or the beginning of one, still arriving (landedInstead).
      const ours = q.ok ? q.value.prefix.saveId : null;
      const theirs = id ? landedInstead(after, id, ours, prev, !opts.fromBackup) : null;
      if (theirs) {
        // Fix review 7: the hidden backup holds the old-key version, which is
        // kept in `_old-key` already (keepOldCopy runs first: the file's own
        // bytes, or, from the backup, the backup's); left here it would stay
        // readable with the old key, and the note (on the new key now) is
        // never re-sealed again to clear it. Fix review 8: from the backup
        // too (their whole version replaces the damage it stood in for).
        // 0.675.1 (blind review): not when only `prev` not opening says it's
        // theirs: nothing here can tell whether these bytes open. The next run
        // clears it once the note does (clearOldKeyBackup).
        if (theirs === "whole" && (!opts.fromBackup || landedInstead(after, id!, ours, prev) === "whole")) await drop(bak);
        throw new Error("another version of this note was saved at the same moment; it was kept, and this one wasn't re-encrypted");
      }
    }
    let restored = false;
    try {
      await this.a.writeBinary(path, bufferOf(prev));
      restored = same(new Uint8Array(await this.a.readBinary(path)), prev);
    } catch { restored = false; }
    // The backup stays when the old bytes couldn't be put back, and always
    // when it was the good version this re-seal came from.
    if (restored && !opts.fromBackup) await drop(bak);
    // Confirming round 6 (e), 0.648.16: not put back, the note may be left
    // cut short naming the new bytes' save id: remembered as ours, so the
    // next try re-seals from the backup (the same text) rather than taking
    // it for another device's version arriving.
    if (!restored) {
      const q = parseSecureFile(next);
      if (q.ok) {
        const ids = this.cutShort.get(path) ?? new Set<string>();
        ids.add(q.value.prefix.saveId);
        this.cutShort.set(path, ids);
      }
    }
    throw new Error(restored ? "the new version didn't land intact; the old one was put back" : "the new version didn't land intact; the old one is in the hidden backup next to it and in _old-key");
  }

  /** The folder's sealed files, for runRekey. Throws when a folder that's
   *  there can't be listed (review round 1: reading that as "empty" ended a
   *  run as finished with files still on the old key). */
  async items(folder: string): Promise<RekeyItem[]> {
    const f = clean(folder);
    const ls = async (dir: string): Promise<string[]> => {
      if (dir !== f && !(await this.a.exists(dir))) return [];
      try { return (await this.a.list(dir)).files ?? []; }
      catch (e) { throw new Error(`couldn't list the folder's files: ${(e as Error)?.message ?? "error"}`); }
    };
    const trash = await ls(`${f}/${SECURE_TRASH_DIR}`);
    return rekeyItems(f, {
      notes: await ls(f),
      trashNotes: trash,
      files: await ls(`${f}/${SECURE_FILES_DIR}`),
      trashFiles: trash,
    });
  }

  /** Keep a copy of the old key file in `_old-key/<old key id>/` (before the
   *  new key is written over it). Locked under the old password: it opens
   *  only the old copies next to it, with what opened the folder before. */
  /** 0.648.0 (review round 1): resolves with the path it WROTE (null when an
   *  identical copy was already there), so a Replace key that fails after this
   *  step removes it again: it holds the CURRENT key with the current
   *  password slots, and after a later password change it would still open
   *  the folder with the old password, on every device it syncs to. */
  async parkOldKey(owner: string, old: StashKey): Promise<string | null> {
    const bytes = new TextEncoder().encode(JSON.stringify(old, null, 2));
    const dir = oldKeyDir(owner, old.keyId);
    const dot = OLD_KEY_FILE_NAME.lastIndexOf(".");
    for (let n = 1; n <= 50; n++) {
      const name = n === 1 ? OLD_KEY_FILE_NAME : `${OLD_KEY_FILE_NAME.slice(0, dot)}~${n}${OLD_KEY_FILE_NAME.slice(dot)}`;
      const path = `${dir}/${name}`;
      if (!(await this.a.exists(path))) { await this.keep(path, bytes); return path; }
      const there = await this.read(path);
      if (there && same(there, bytes)) return null;
    }
    throw new Error("too many old key files");
  }

  /** `<folder>/_old-key`. */
  oldCopyPath(folder: string): string { return `${clean(folder)}/${SECURE_OLD_KEY_DIR}`; }

  /** How many files `_old-key/` holds (every level), or 0 when it isn't
   *  there. Lists only; reads nothing. `match` (fix review 7): count only the
   *  files whose path it accepts (e.g. the kept damaged files). */
  async oldCopyCount(folder: string, match?: (path: string) => boolean): Promise<number> {
    const root = this.oldCopyPath(folder);
    let n = 0;
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 6) return;
      let l: { files?: string[]; folders?: string[] };
      try { l = await this.a.list(dir); } catch { return; }
      n += match ? (l.files ?? []).filter(match).length : (l.files ?? []).length;
      for (const d of l.folders ?? []) await walk(d, depth + 1);
    };
    try { if (!(await this.a.exists(root))) return 0; } catch { return 0; }
    await walk(root, 0);
    return n;
  }

  /** "Remove the old copy": `_old-key/` goes where Obsidian's "Deleted files"
   *  setting sends deleted files (like "Delete forever"; still encrypted).
   *  Throws when it's still there afterwards. */
  async removeOldCopy(folder: string): Promise<void> {
    const path = this.oldCopyPath(folder);
    if (!(await this.a.exists(path))) return;
    const tf: TAbstractFile | null = this.app.vault.getAbstractFileByPath(path);
    if (tf) await trashVaultFile(this.app, tf);
    else {
      // Not in Obsidian's index (yet): through the adapter, the same way.
      const where = deletedFilesGoTo(this.app);
      if (where === "none") await this.a.rmdir(path, true);
      else if (!(where === "system" && await this.a.trashSystem(path))) await this.a.trashLocal(path);
    }
    if (await this.a.exists(path)) throw new Error("the folder is still there");
  }
}
