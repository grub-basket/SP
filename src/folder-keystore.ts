import type { App } from "obsidian";
import { encryptStash, decryptStash, type StashKdf } from "./stash-crypto";
import { newId } from "./id-service";

/** Per-folder key file (`<folder>/.stashkey`) — the decentralized replacement for
 *  the central `.stashpad/keys.json`. Each encrypted folder owns one; it holds the
 *  folder DEK wrapped under the folder password (and, optionally, a recovery
 *  password). It travels WITH the folder it protects, so there is no shared,
 *  cross-folder, sync-raced file. See `docs/encryption-keyfile-removal-plan.md`.
 *
 *  This module is storage + wrap/unwrap ONLY — it does not manage sessions or
 *  wire into EncryptionService yet (that's Phase 2b, with a keyfile fallback).
 *
 *  Everything stored is either public or DEK-wrapped-under-a-password (Argon2id),
 *  so it's safe to sync. The DEK never leaves memory unwrapped. */

/** Exported so every path that BUNDLES or PURGES a folder can exclude it by the
 *  same constant the writer uses. Hardcoding ".stashkey" in a filter is how
 *  0.209.4's data-loss bug happened. */
export const KEYFILE_NAME = ".stashkey";

/** 0.615.0: a VISIBLE copy of the key file, written next to `.stashkey` with the
 *  same contents. Obsidian Sync never syncs a file whose name starts with a dot,
 *  so `.stashkey` stayed on the device that encrypted the folder; on every other
 *  device the folder had no key and no password could open it. This copy is an
 *  ordinary vault file, so Obsidian Sync carries it (with "Sync all other types"
 *  on, which the `.stashenc` bundles need anyway). The `_` prefix keeps
 *  Stashpad's importer away from it.
 *
 *  Rules: `.stashkey` stays the primary and is never removed or rewritten by the
 *  copy logic. `read()` uses whichever of the two is newer, so a password changed
 *  on another device (which only the copy can carry here) takes effect.
 *  Exported for the same reason as KEYFILE_NAME: every path that bundles, moves
 *  or purges a folder must name it by this constant. */
export const KEY_COPY_NAME = "_stashpad-key.stashkey";

/** Hidden staging + rollback names for the copy's atomic write. Dot-prefixed so a
 *  half-written copy is never indexed or synced. NOT `._…`: on macOS that prefix
 *  marks AppleDouble metadata files, which some tools delete on sight. */
export const KEY_COPY_TMP = ".stashpad-key-copy.tmp";
export const KEY_COPY_BAK = ".stashpad-key-copy.bak";

/** Every file name the keystore may leave in a folder. Paths that bundle, encrypt
 *  or purge a folder's files must skip all of these. */
export const KEYSTORE_FILE_NAMES: readonly string[] = [
  KEYFILE_NAME, `${KEYFILE_NAME}.tmp`, `${KEYFILE_NAME}.bak`,
  KEY_COPY_NAME, KEY_COPY_TMP, KEY_COPY_BAK,
];

/** True if `path` (vault-relative) names one of the keystore's own files. */
export function isKeystoreFile(path: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return KEYSTORE_FILE_NAMES.includes(name);
}

const DEK_LEN = 32; // 256-bit folder key (matches EncryptionService.DEK_LEN)

export interface StashKeySlot {
  id: string;
  /** Human label: "Folder password" (primary) or "Recovery password". */
  label: string;
  /** base64 of `encryptStash(dek, password).data` — DEK wrapped under this slot's password. */
  wrapped: string;
  /** KDF the wrap used (embedded in the blob too; kept for display/debug). */
  kdf: StashKdf;
  createdAt: string;
  /** True for the optional recovery slot (an ALTERNATE password that unlocks the
   *  same DEK). Absent/false on the primary slot. */
  recovery?: boolean;
}

export interface StashKey {
  v: 1;
  /** Stable id for this folder key (per-folder keychain id + labels). */
  keyId: string;
  /** Last-known folder path — identity is the file's LOCATION, this is for labels. */
  folderPath: string;
  /** slots[0] is the primary; an optional `recovery: true` slot may follow. */
  slots: StashKeySlot[];
  createdAt: string;
  /** 0.615.0: stamped on every write. Tie-breaker only; see `rev`. Absent on files
   *  written before 0.615.0. */
  updatedAt?: string;
  /** 0.615.0: revision, one higher than every key file on disk at write time.
   *  Decides which of `.stashkey` and its visible copy is newer without trusting
   *  device clocks: a change made on another device is always built on the file
   *  it read there, so it carries a higher number. Absent (= 0) before 0.615.0. */
  rev?: number;
}

/** A key file's revision (0 before 0.615.0). */
export function keyRev(sk: StashKey): number {
  return typeof sk.rev === "number" && Number.isFinite(sk.rev) && sk.rev > 0 ? Math.floor(sk.rev) : 0;
}

/** When a key file was last written: `updatedAt`, else the newest slot or
 *  creation time (files from before 0.615.0). ISO strings compare correctly as
 *  strings. Only breaks ties between equal revisions. */
export function keyStamp(sk: StashKey): string {
  if (typeof sk.updatedAt === "string") return sk.updatedAt;
  let s = typeof sk.createdAt === "string" ? sk.createdAt : "";
  for (const slot of sk.slots) if (typeof slot.createdAt === "string" && slot.createdAt > s) s = slot.createdAt;
  return s;
}

/** Which of the two key files `read()` should use. Pure, for tests.
 *  - only one readable → that one;
 *  - different keyIds → the primary (two unrelated keys; never mix them up);
 *  - otherwise the higher revision, then the later stamp, the primary on a tie. */
export function pickKeyFile(primary: StashKey | null, copy: StashKey | null): { sk: StashKey; from: "primary" | "copy" } | null {
  if (primary && !copy) return { sk: primary, from: "primary" };
  if (copy && !primary) return { sk: copy, from: "copy" };
  if (!primary || !copy) return null;
  if (primary.keyId !== copy.keyId) return { sk: primary, from: "primary" };
  const rp = keyRev(primary), rc = keyRev(copy);
  if (rc !== rp) return rc > rp ? { sk: copy, from: "copy" } : { sk: primary, from: "primary" };
  return keyStamp(copy) > keyStamp(primary) ? { sk: copy, from: "copy" } : { sk: primary, from: "primary" };
}

/** A copy that has been unreadable for this long is not "still arriving by sync";
 *  ensureCopy() may replace it with this device's key. */
export const COPY_STALE_MS = 10 * 60 * 1000;

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function unb64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const iso = (): string => new Date().toISOString();

export class FolderKeystore {
  constructor(private app: App) {}
  private get a() { return this.app.vault.adapter; }

  /** 0.615.0: one key operation per folder at a time. write() and ensureCopy()
   *  share the copy's staging files, and the startup backfill can overlap a
   *  password change; without this, one could stage over the other or put older
   *  bytes back over a copy that was just written. */
  private locks = new Map<string, Promise<void>>();
  private withLock<T>(folder: string, fn: () => Promise<T>): Promise<T> {
    const k = folder.replace(/\/+$/, "");
    const prev = this.locks.get(k) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.then(() => undefined, () => undefined);
    this.locks.set(k, tail);
    void tail.then(() => { if (this.locks.get(k) === tail) this.locks.delete(k); });
    return run;
  }

  keyPath(folder: string): string {
    return `${folder.replace(/\/+$/, "")}/${KEYFILE_NAME}`;
  }

  /** 0.615.0: the visible copy's path (see KEY_COPY_NAME). */
  copyPath(folder: string): string {
    return `${folder.replace(/\/+$/, "")}/${KEY_COPY_NAME}`;
  }

  private validate(j: unknown): j is StashKey {
    const k = j as StashKey;
    return !!k && k.v === 1 && typeof k.keyId === "string" && typeof k.folderPath === "string"
      && Array.isArray(k.slots) && k.slots.every((s) => s && typeof s.wrapped === "string" && typeof s.id === "string");
  }

  /** Read + parse one key file. Never throws — null on absent/corrupt. */
  private async readPath(path: string): Promise<StashKey | null> {
    try {
      if (!(await this.a.exists(path))) return null;
      const j = JSON.parse(await this.a.read(path));
      return this.validate(j) ? j : null;
    } catch { return null; }
  }

  /** Read a folder's key: `.stashkey` and its visible copy, whichever is newer
   *  (see pickKeyFile). Never throws — null when neither is present and valid.
   *  0.615.0: before this, only `.stashkey` was read. */
  async read(folder: string): Promise<StashKey | null> {
    return (await this.readWithSource(folder))?.sk ?? null;
  }

  /** `read()`, plus which file the answer came from. */
  async readWithSource(folder: string): Promise<{ sk: StashKey; from: "primary" | "copy" } | null> {
    const primary = await this.readPath(this.keyPath(folder));
    const copy = await this.readPath(this.copyPath(folder));
    return pickKeyFile(primary, copy);
  }

  /** True if a key FILE is present (even if corrupt) — `.stashkey` or its visible
   *  copy. Mirrors KeyfileStore.hasAnyFile so callers can distinguish
   *  "unreadable" from "absent" and refuse to clobber a real-but-unreadable key. */
  async hasFile(folder: string): Promise<boolean> {
    try {
      if (await this.a.exists(this.keyPath(folder))) return true;
      return await this.a.exists(this.copyPath(folder));
    } catch { return false; }
  }

  /** Atomic write: temp file, READ-BACK VERIFY, then rename over the target (safe on
   *  network drives / a crash mid-write corrupts only the temp). Mirrors
   *  KeyfileStore.save (0.140.18). Throws if the key could not be persisted intact —
   *  callers must not treat a failure here as success, because the caller's next act
   *  is usually to encrypt content against this key.
   *
   *  0.211.3 — this file is the ONLY copy of a folder's wrapped key. Losing it makes
   *  every encrypted note in the folder permanently unreadable, so the ordering rules
   *  are strict:
   *
   *  1. NEVER remove the existing key file before a replacement is confirmed on disk.
   *     The old fallback did `remove(path)` then `rename(tmp, path)`; a crash, a
   *     network-drive stall or a permissions error in that window left the folder with
   *     NO key file at all. Where rename-over-existing isn't supported we now write
   *     straight over the path instead — `adapter.write` truncates and writes in one
   *     step, so there is no moment when the key is simply absent.
   *  2. Keep a `.stashkey.bak` of the previous good key across the overwrite, and
   *     restore from it if the final read-back doesn't match. That covers the case
   *     rule 1 can't: a write that starts, truncates, and then fails.
   *  3. Verify by reading back and comparing bytes, both for the temp and for the
   *     final file. A silently truncated write is the failure mode that matters here,
   *     and only a compare catches it. */
  async write(folder: string, sk: StashKey): Promise<void> {
    return this.withLock(folder, async () => {
      const path = this.keyPath(folder);
      // 0.615.0: number this write above every key file on disk for this key, so
      // read() can tell it from an older file without trusting clocks.
      const primary = await this.readPath(path);
      const copy = await this.readPath(this.copyPath(folder));
      const rev = Math.max(
        keyRev(sk),
        primary && primary.keyId === sk.keyId ? keyRev(primary) : 0,
        copy && copy.keyId === sk.keyId ? keyRev(copy) : 0,
      ) + 1;
      const body = JSON.stringify({ ...sk, rev, updatedAt: iso() }, null, 2);
      await this.writeAtomic(path, `${path}.tmp`, `${path}.bak`, body);
      // 0.615.0: then the visible copy, with the SAME bytes. Its failure never
      // fails the write: the primary is on disk and verified, which is everything
      // this device needs; backfillKeyCopies() retries a missing copy next start.
      // Never replace a readable copy that holds a DIFFERENT key: on a device that
      // only has the copy, it may be the only file of that key.
      if (copy && copy.keyId !== sk.keyId) {
        console.warn(`[Stashpad] ${this.copyPath(folder)} holds a different key than the one just written; left it alone.`);
        return;
      }
      await this.writeCopy(folder, body);
    });
  }

  /** Write the visible copy (KEY_COPY_NAME) atomically, staging through hidden
   *  files. Returns false (and logs) instead of throwing. */
  private async writeCopy(folder: string, body: string): Promise<boolean> {
    const base = folder.replace(/\/+$/, "");
    try {
      await this.writeAtomic(this.copyPath(base), `${base}/${KEY_COPY_TMP}`, `${base}/${KEY_COPY_BAK}`, body);
      return true;
    } catch (e) {
      console.warn(`[Stashpad] couldn't write the sync copy of a folder key (${this.copyPath(base)}): ${(e as Error).message}`);
      return false;
    }
  }

  /** 0.615.0: give an existing key its visible copy. `.stashkey` is read, never
   *  written, moved or removed. The copy gets the primary's exact bytes.
   *
   *  It only fills a GAP: it creates a missing copy, and replaces a copy that has
   *  been unreadable for COPY_STALE_MS. A readable copy is never overwritten, even
   *  an older-looking one: it may carry a change made on another device, and
   *  write() keeps both files in step on this one. A copy holding a DIFFERENT key
   *  is left alone (it could be the only file of that key on some device). */
  async ensureCopy(folder: string): Promise<"created" | "repaired" | "current" | "skipped"> {
    return this.withLock(folder, async () => {
      const primaryPath = this.keyPath(folder);
      const copyPath = this.copyPath(folder);
      let raw: string;
      let primary: StashKey | null = null;
      try {
        if (!(await this.a.exists(primaryPath))) return "skipped";
        raw = await this.a.read(primaryPath);
        const j = JSON.parse(raw);
        primary = this.validate(j) ? j : null;
      } catch { return "skipped"; }
      if (!primary) return "skipped";          // never spread an unreadable key

      let copyExists = false;
      try { copyExists = await this.a.exists(copyPath); } catch { return "skipped"; }
      if (!copyExists) {
        // A folder holding nothing visible is a leftover, e.g. a folder renamed or
        // removed on another device: sync moved everything visible and left the
        // hidden `.stashkey` behind. A copy there would sync the dead folder back
        // to every device.
        if (await this.onlyHiddenFiles(folder)) return "skipped";
        return (await this.writeCopy(folder, raw)) ? "created" : "skipped";
      }

      let copy: StashKey | null = null;
      try {
        const j = JSON.parse(await this.a.read(copyPath));
        copy = this.validate(j) ? j : null;
      } catch { copy = null; }
      if (copy) {
        if (copy.keyId !== primary.keyId) console.warn(`[Stashpad] ${copyPath} holds a different key than ${primaryPath}; leaving both alone.`);
        return "current";
      }
      // Present but unreadable. Recently changed → probably still arriving by sync.
      let mtime = 0;
      try { mtime = (await this.a.stat(copyPath))?.mtime ?? 0; } catch { mtime = 0; }
      if (!mtime || Date.now() - mtime < COPY_STALE_MS) {
        console.warn(`[Stashpad] ${copyPath} can't be read (it may still be syncing); will check again next start.`);
        return "skipped";
      }
      console.warn(`[Stashpad] ${copyPath} has been unreadable for a while; replacing it with this device's key.`);
      return (await this.writeCopy(folder, raw)) ? "repaired" : "skipped";
    });
  }

  /** True when `folder` contains no visible file or subfolder (dot-named entries
   *  don't count). False if it can't be listed, so an error never blocks a copy. */
  private async onlyHiddenFiles(folder: string): Promise<boolean> {
    const base = folder.replace(/\/+$/, "");
    try {
      const l = await this.a.list(base);
      const visible = (p: string) => !p.slice(p.lastIndexOf("/") + 1).startsWith(".");
      return !(l.files ?? []).some(visible) && !(l.folders ?? []).some(visible);
    } catch { return false; }
  }

  /** The staged, verified, rollback-protected write behind `write()` — see the
   *  rules on `write()`. Throws if `path` could not be written intact. */
  private async writeAtomic(path: string, tmp: string, bak: string, body: string): Promise<void> {
    // Stage into the temp file and prove it landed intact BEFORE touching the target.
    try {
      await this.a.write(tmp, body);
      if ((await this.a.read(tmp)) !== body) throw new Error("verify failed");
    } catch (e) {
      try { if (await this.a.exists(tmp)) await this.a.remove(tmp); } catch { /* best-effort */ }
      throw new Error(`Couldn't stage the folder key file (${path}): ${(e as Error).message}. Nothing was changed.`);
    }

    // Preserve the previous good key so a failed overwrite is recoverable.
    let hadPrev = false;
    try {
      if (await this.a.exists(path)) {
        const prev = await this.a.read(path);
        if (prev) { await this.a.write(bak, prev); hadPrev = true; }
      }
    } catch { /* best-effort — a missing backup must not block the write */ }

    let placed = false;
    try { await this.a.rename(tmp, path); placed = true; }
    catch {
      // rename-over-existing is unsupported by some adapters. Write over the target
      // directly rather than removing it first — see rule 1 above.
      try { await this.a.write(path, body); placed = true; } catch { /* verified below */ }
      try { if (await this.a.exists(tmp)) await this.a.remove(tmp); } catch { /* best-effort */ }
    }

    // Final read-back. If the target is wrong, put the old key back rather than
    // leaving the folder with a truncated or absent key file.
    let ok = false;
    try { ok = placed && (await this.a.read(path)) === body; } catch { ok = false; }
    if (!ok) {
      if (hadPrev) { try { await this.a.write(path, await this.a.read(bak)); } catch { /* nothing more we can do */ } }
      throw new Error(`Couldn't write the folder key file (${path}). ${hadPrev ? "The previous key was restored." : "No key file was created."} Don't encrypt this folder until this is resolved.`);
    }
    try { if (await this.a.exists(bak)) await this.a.remove(bak); } catch { /* harmless leftover */ }
  }

  /** Delete a folder's key file (used by remove-encryption). Swallows "not found".
   *  0.615.0: the visible copy too, or the folder would still look encrypted. */
  async remove(folder: string): Promise<void> {
    return this.withLock(folder, async () => {
      try { await this.a.remove(this.keyPath(folder)); } catch { /* already gone */ }
      try { await this.a.remove(this.copyPath(folder)); } catch { /* already gone */ }
    });
  }

  // ---- crypto (pure; no session state) --------------------------------------

  /** Mint a fresh DEK, wrap it under `password`, and build the StashKey to persist.
   *  Returns the StashKey AND the raw DEK (caller caches it in the session, then
   *  should zero its copy when done). */
  async create(folder: string, password: string, keyId?: string): Promise<{ sk: StashKey; dek: Uint8Array }> {
    if (!password) throw new Error("Password required.");
    const dek = crypto.getRandomValues(new Uint8Array(DEK_LEN));
    const w = await encryptStash(dek, password);
    const sk: StashKey = {
      v: 1,
      keyId: keyId ?? newId(8),
      folderPath: folder.replace(/\/+$/, ""),
      slots: [{ id: newId(8), label: "Folder password", wrapped: b64(w.data), kdf: w.kdf, createdAt: iso() }],
      createdAt: iso(),
    };
    return { sk, dek };
  }

  /** Try every slot's wrap against `password`; return the DEK (caller owns/zeros)
   *  or null. Rejects a wrong-length unwrapped DEK rather than using garbage as an
   *  AES key (matches EncryptionService's guard). */
  async unlock(sk: StashKey, password: string): Promise<Uint8Array | null> {
    for (const slot of sk.slots) {
      try {
        const dek = await decryptStash(unb64(slot.wrapped), password);
        if (dek.length !== DEK_LEN) { dek.fill(0); continue; }
        return dek;
      } catch { /* wrong password for this slot — try the next */ }
    }
    return null;
  }

  /** Re-wrap the PRIMARY slot under a new password. Content is untouched — the DEK
   *  is unchanged, only its wrap changes (instant password change). The recovery
   *  slot, if any, is preserved (it still wraps the same DEK). */
  async changePassword(sk: StashKey, dek: Uint8Array, newPassword: string): Promise<StashKey> {
    if (!newPassword) throw new Error("Password required.");
    const w = await encryptStash(dek, newPassword);
    const others = sk.slots.filter((s) => s.recovery);
    const primary: StashKeySlot = { id: newId(8), label: "Folder password", wrapped: b64(w.data), kdf: w.kdf, createdAt: iso() };
    return { ...sk, slots: [primary, ...others] };
  }

  /** Add or replace the OPTIONAL recovery slot (a second password that unlocks the
   *  same DEK). Decision #2 in the plan — start with recovery, simplify later. */
  async setRecovery(sk: StashKey, dek: Uint8Array, recoveryPassword: string): Promise<StashKey> {
    if (!recoveryPassword) throw new Error("Recovery password required.");
    const w = await encryptStash(dek, recoveryPassword);
    const primary = sk.slots.filter((s) => !s.recovery);
    const rec: StashKeySlot = { id: newId(8), label: "Recovery password", wrapped: b64(w.data), kdf: w.kdf, createdAt: iso(), recovery: true };
    return { ...sk, slots: [...primary, rec] };
  }

  /** Drop the recovery slot (keeps only the primary password). */
  removeRecovery(sk: StashKey): StashKey {
    return { ...sk, slots: sk.slots.filter((s) => !s.recovery) };
  }

  hasRecovery(sk: StashKey): boolean {
    return sk.slots.some((s) => s.recovery);
  }
}
