import type { App } from "obsidian";
import {
  SECURE_FILE_MAX_FILE_BYTES, decodeSecureFile, encodeSecureFile, inspectSecureFile, isSecureFileId,
  secureFileIdFromPath, secureFilePath,
  type SecureFileInfo, type SecureFilePrefix,
} from "./secure-file-format";
import type { SecureKey, SecureResult } from "./secure-note-format";

/** 0.630.0 — reading and writing a secure folder's attached files
 *  (`.stashatt`, format: secure-file-format.ts).
 *
 *  A file is written ONCE, under a new random id, and never rewritten, so the
 *  rules are simpler than a note's (secure-note-store.ts):
 *  1. Refuse when a file with that id is already there (never replace one).
 *  2. Seal, stage into a hidden temp file (`.<id>.stashatt.tmp`: Obsidian
 *     neither indexes nor syncs dot files) and read it back byte for byte.
 *  3. Rename the temp into place (or, where rename isn't allowed, write
 *     straight to the final name), then check the size on disk. A file that
 *     didn't land intact is removed (it was new; nothing else is lost).
 *  The sealed bytes are NOT opened again in memory before writing (a note's
 *  are): for a 100 MB file that would hold two more copies of it at once. The
 *  format's unit tests cover the sealing; the read-back covers the disk.
 *
 *  Moves (into the folder's trash and back) keep the bytes as they are. */

/** The hidden staging name for a file path: `.<name>.tmp` in the same folder. */
export function secureFileStagingPath(path: string): string {
  const slash = path.lastIndexOf("/");
  return `${slash >= 0 ? path.slice(0, slash + 1) : ""}.${path.slice(slash + 1)}.tmp`;
}

/** True if `path` names a secure file's staging copy (0.635.0: or the
 *  backup a Replace key re-encrypt keeps while it writes, secure-rekey-io.ts). */
export function isSecureFileStagingFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return /^\.[a-z0-9][a-z0-9_-]{0,63}\.stashatt\.(tmp|bak)$/.test(name);
}

type Adapter = App["vault"]["adapter"];

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
function bufferOf(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

export class SecureFileStore {
  constructor(private app: App) {}
  private get a(): Adapter { return this.app.vault.adapter; }

  filePath(folder: string, fileId: string): string { return secureFilePath(folder, fileId); }

  /** The file's bytes, or why not. Checks the size BEFORE reading, so an
   *  oversized file is never pulled into memory. */
  private async bytesOf(path: string): Promise<SecureResult<Uint8Array>> {
    try {
      if (!(await this.a.exists(path))) return { ok: false, reason: "missing", detail: "no file" };
      const st = await this.a.stat(path);
      if (st && st.size > SECURE_FILE_MAX_FILE_BYTES) return { ok: false, reason: "oversized", detail: `file is ${st.size} bytes, over the limit` };
    } catch (e) { return { ok: false, reason: "io", detail: (e as Error).message }; }
    try { return { ok: true, value: new Uint8Array(await this.a.readBinary(path)) }; }
    catch (e) {
      try { if (!(await this.a.exists(path))) return { ok: false, reason: "missing", detail: "no file" }; } catch { /* io below */ }
      return { ok: false, reason: "io", detail: (e as Error).message };
    }
  }

  /** What the plain prefix of the file at `path` says (no key needed).
   *  "id-mismatch" when the name doesn't match the id inside. */
  async inspect(path: string): Promise<SecureResult<SecureFilePrefix>> {
    const b = await this.bytesOf(path);
    if (!b.ok) return b;
    const p = inspectSecureFile(b.value);
    if (!p.ok) return p;
    const expected = secureFileIdFromPath(path);
    if (expected !== p.value.fileId) return { ok: false, reason: "id-mismatch", detail: "the file's name doesn't match the file inside" };
    return p;
  }

  /** Open the file at `path`: its info and its bytes (memory only). */
  async read(path: string, key: SecureKey): Promise<SecureResult<{ info: SecureFileInfo; data: Uint8Array }>> {
    const b = await this.bytesOf(path);
    if (!b.ok) return b;
    const r = await decodeSecureFile(b.value, key, { expectedFileId: secureFileIdFromPath(path) });
    if (!r.ok) return r;
    return { ok: true, value: { info: r.value.info, data: r.value.data } };
  }

  /** Seal `data` and write it as `<folder>/_attachments/<info.id>.stashatt`,
   *  following the rules at the top of this file. Throws when it couldn't be
   *  written intact (nothing is left behind then). */
  async write(folder: string, key: SecureKey, info: SecureFileInfo, data: Uint8Array): Promise<{ path: string }> {
    if (!isSecureFileId(info.id)) throw new Error("Can't save a file without a valid id.");
    const path = this.filePath(folder, info.id);
    const tmp = secureFileStagingPath(path);
    if (await this.a.exists(path)) throw new Error("A file with that id is already there.");
    const bytes = await encodeSecureFile(info, data, key);
    const dir = path.slice(0, Math.max(0, path.lastIndexOf("/")));
    if (dir && !(await this.a.exists(dir))) {
      try { await this.app.vault.createFolder(dir); }
      catch (e) { if (!(await this.a.exists(dir))) throw new Error(`Couldn't make the folder for the file: ${(e as Error).message}`); }
    }
    try {
      await this.a.writeBinary(tmp, bufferOf(bytes));
      if (!sameBytes(new Uint8Array(await this.a.readBinary(tmp)), bytes)) throw new Error("read-back didn't match");
    } catch (e) {
      await this.removeQuietly(tmp);
      throw new Error(`Couldn't save the file: ${(e as Error).message}.`);
    }
    // Made meanwhile (another device's sync with the same random id is all but
    // impossible; checked anyway, never replaced).
    if (await this.a.exists(path)) { await this.removeQuietly(tmp); throw new Error("A file with that id is already there."); }
    let placed = false;
    /** We wrote (or started writing) the final name ourselves. */
    let wroteFinal = false;
    try { await this.a.rename(tmp, path); placed = true; }
    catch {
      // 0.630.0 (blind review): a rename refused because the name is TAKEN
      // (a file appeared there meanwhile) is not "rename isn't allowed": the
      // fallback would write over that file. Refuse instead.
      if (await this.a.exists(path)) {
        // Confirming round 2 (e): unless what's there is exactly ours (a
        // rename that threw after it moved the file, on a share that timed
        // out): then it's in place, and refusing left it on no note.
        let ours = false;
        try {
          const st = await this.a.stat(path);   // fix review 2: size first, then the bytes
          ours = !!st && st.size === bytes.length && sameBytes(new Uint8Array(await this.a.readBinary(path)), bytes);
        } catch { ours = false; }
        await this.removeQuietly(tmp);
        if (!ours) throw new Error("A file with that id is already there.");
        placed = true;
      } else {
        wroteFinal = true;
        try { await this.a.writeBinary(path, bufferOf(bytes)); placed = true; } catch { /* checked below */ }
        await this.removeQuietly(tmp);
      }
    }
    let ok = false;
    try {
      const st = placed ? await this.a.stat(path) : null;
      ok = !!st && st.size === bytes.length;
    } catch { ok = false; }
    if (!ok) {
      // 0.630.0 (blind review): also when the fallback write THREW partway (a
      // full disk leaves a cut-short file): the name was free when it began,
      // so whatever is there now is ours.
      if (placed || wroteFinal) await this.removeQuietly(path);
      throw new Error("Couldn't save the file: it didn't land intact.");
    }
    return { path };
  }

  /** Move a file (into its folder's trash and back). Bytes unchanged. Refuses
   *  with `code: "exists"` when `to` is taken and `code: "missing"` when
   *  `from` is gone. Through the vault when Obsidian knows the file. */
  async move(from: string, to: string): Promise<void> {
    if (await this.a.exists(to)) throw Object.assign(new Error("The file's new place is taken."), { code: "exists" });
    if (!(await this.a.exists(from))) throw Object.assign(new Error("The file isn't there any more."), { code: "missing" });
    const dir = to.slice(0, Math.max(0, to.lastIndexOf("/")));
    if (dir && !(await this.a.exists(dir))) {
      try { await this.app.vault.createFolder(dir); }
      catch (e) { if (!(await this.a.exists(dir))) throw e; }
    }
    const f = this.app.vault.getAbstractFileByPath(from);
    if (f && "extension" in f) await this.app.vault.rename(f, to);
    else await this.a.rename(from, to);
  }

  private async removeQuietly(path: string): Promise<void> {
    try { if (await this.a.exists(path)) await this.a.remove(path); } catch { /* harmless leftover */ }
  }
}
