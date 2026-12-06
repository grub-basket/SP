// 0.635.0: secure folders step 7, "Replace key": the vault side of the
// re-encrypt (src/secure-rekey.ts holds the order of the steps and is unit
// tested; this is the reading and writing it asks for), plus the `_old-key/`
// folder: the parked old key file, its size, and "Remove the old copy".
import type { App, TAbstractFile } from "obsidian";
import type { StashKey } from "./folder-keystore";
import {
  OLD_KEY_FILE_NAME, SECURE_OLD_KEY_DIR, oldKeyDir, rekeyBackupPath, rekeyItems, type RekeyDeps, type RekeyItem,
} from "./secure-rekey";
import { SECURE_TRASH_DIR } from "./secure-note-format";
import { SECURE_FILES_DIR } from "./secure-file-format";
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


export class SecureRekeyIO implements RekeyDeps {
  constructor(private app: App) {}
  private get a(): Adapter { return this.app.vault.adapter; }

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
    // Never remove the file first: rename over it, or (where that isn't
    // allowed) write straight over it.
    let placed = false;
    try { await this.a.rename(tmp, path); placed = true; }
    catch {
      try { await this.a.writeBinary(path, bufferOf(next)); placed = true; } catch { /* checked below */ }
      await drop(tmp);
    }
    let ok = false;
    try { ok = placed && same(new Uint8Array(await this.a.readBinary(path)), next); } catch { ok = false; }
    if (ok) { await drop(bak); return; }
    let restored = false;
    try {
      await this.a.writeBinary(path, bufferOf(prev));
      restored = same(new Uint8Array(await this.a.readBinary(path)), prev);
    } catch { restored = false; }
    // The backup stays when the old bytes couldn't be put back, and always
    // when it was the good version this re-seal came from.
    if (restored && !opts.fromBackup) await drop(bak);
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
  async parkOldKey(owner: string, old: StashKey): Promise<void> {
    const bytes = new TextEncoder().encode(JSON.stringify(old, null, 2));
    const dir = oldKeyDir(owner, old.keyId);
    const dot = OLD_KEY_FILE_NAME.lastIndexOf(".");
    for (let n = 1; n <= 50; n++) {
      const name = n === 1 ? OLD_KEY_FILE_NAME : `${OLD_KEY_FILE_NAME.slice(0, dot)}~${n}${OLD_KEY_FILE_NAME.slice(dot)}`;
      const path = `${dir}/${name}`;
      if (!(await this.a.exists(path))) { await this.keep(path, bytes); return; }
      const there = await this.read(path);
      if (there && same(there, bytes)) return;
    }
    throw new Error("too many old key files");
  }

  /** `<folder>/_old-key`. */
  oldCopyPath(folder: string): string { return `${clean(folder)}/${SECURE_OLD_KEY_DIR}`; }

  /** How many files `_old-key/` holds (every level), or 0 when it isn't
   *  there. Lists only; reads nothing. */
  async oldCopyCount(folder: string): Promise<number> {
    const root = this.oldCopyPath(folder);
    let n = 0;
    const walk = async (dir: string, depth: number): Promise<void> => {
      if (depth > 6) return;
      let l: { files?: string[]; folders?: string[] };
      try { l = await this.a.list(dir); } catch { return; }
      n += (l.files ?? []).length;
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
