// Run via `node scripts/tests/run.mjs`.
// Continuous review, fix review 6: Replace key's re-encrypt (SecureRekeyIO.
// replace) put the old bytes back over whatever was there when its read-back
// didn't match, as the note store used to. Another device's whole version of
// the note that landed right after the write now stays, and the re-seal
// fails; a damaged write of ours is still put back.

import { SecureRekeyIO } from "../../src/secure-rekey-io";
import { rekeyBackupPath } from "../../src/secure-rekey";
import { encodeSecureNote, type SecureKey, type SecureNoteInput } from "../../src/secure-note-format";
import { ROOT_ID } from "../../src/types";
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const K1: SecureKey = { keyId: "key00001", dek: new Uint8Array(32).fill(3) };
const K2: SecureKey = { keyId: "key00002", dek: new Uint8Array(32).fill(5) };
const note = (body: string): SecureNoteInput => ({
  header: { v: 1, id: "abc123", parent: ROOT_ID, created: "2026-12-10T10:00:00.000Z", title: "T", tags: [], links: [], attachments: [], fm: {} } as any,
  body,
});
const hex = (u: Uint8Array) => Buffer.from(u).toString("hex");
const P = "Sec/abc123.stashsec";

function fakeApp() {
  const fs = new Map<string, Uint8Array>();
  const o: { afterWrite?: (p: string) => void; truncate?: (p: string) => boolean } = {};
  const adapter = {
    async exists(p: string) { return fs.has(p); },
    async readBinary(p: string) { if (!fs.has(p)) throw new Error("ENOENT"); return fs.get(p)!.slice().buffer; },
    async writeBinary(p: string, d: ArrayBuffer) {
      let u = new Uint8Array(d.slice(0));
      if (o.truncate?.(p)) { u = u.slice(0, u.length >> 1); o.truncate = undefined; }
      fs.set(p, u);
      o.afterWrite?.(p);
    },
    async rename(a: string, c: string) { if (fs.has(c)) throw new Error("Destination file already exists!"); fs.set(c, fs.get(a)!); fs.delete(a); },
    async remove(p: string) { fs.delete(p); },
  };
  return { app: { vault: { adapter } } as any, fs, o };
}
const errOf = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); return "ok"; } catch (e) { return (e as Error).message; } };

{
  const v = fakeApp();
  const io = new SecureRekeyIO(v.app);
  const prev = await encodeSecureNote(note("mine"), K1);
  const next = await encodeSecureNote(note("mine"), K2);
  const theirs = await encodeSecureNote(note("THEIRS"), K2);
  v.fs.set(P, prev.slice());
  let landed = false;
  v.o.afterWrite = (p) => { if (p === P && !landed) { landed = true; v.fs.set(P, theirs.slice()); } };
  const msg = await errOf(() => io.replace(P, next, prev));
  assert(landed, "test setup: their version landed right after the write");
  assert(/another version/.test(msg), "the re-seal fails, saying another version was kept");
  eq(hex(v.fs.get(P)!), hex(theirs), "their version stays in place");
  // Fix review 7: the hidden backup of the old-key version (kept in _old-key
  // by the caller) doesn't stay behind next to their version.
  assert(![...v.fs.keys()].some((k) => k !== P && k.startsWith("Sec/")), "no backup left next to it");
}
{
  // Fix review 7: re-sealing FROM the backup (the file was damaged, e.g. a
  // download cut short) and the whole version lands meanwhile: it stays, not
  // the damaged bytes.
  const v = fakeApp();
  const io = new SecureRekeyIO(v.app);
  const good = await encodeSecureNote(note("mine"), K1);
  const damaged = good.slice(0, 40);
  const next = await encodeSecureNote(note("mine"), K2);
  const theirs = await encodeSecureNote(note("THEIRS, complete"), K1);
  v.fs.set(P, damaged.slice());
  v.fs.set(rekeyBackupPath(P), good.slice());
  let landed = false;
  v.o.afterWrite = (p) => { if (p === P && !landed) { landed = true; v.fs.set(P, theirs.slice()); } };
  const msg = await errOf(() => io.replace(P, next, damaged, { fromBackup: true }));
  assert(landed && /another version/.test(msg), "from the backup too, the re-seal fails when another version lands");
  eq(hex(v.fs.get(P)!), hex(theirs), "and the complete version stays (not the damaged bytes)");
  // Fix review 8: the old-key backup it was re-sealed from (kept in _old-key
  // by the caller) doesn't stay next to their version either.
  assert(!v.fs.has(rekeyBackupPath(P)), "the old-key backup is removed");
}
{
  const v = fakeApp();
  const io = new SecureRekeyIO(v.app);
  const prev = await encodeSecureNote(note("mine"), K1);
  const next = await encodeSecureNote(note("mine"), K2);
  v.fs.set(P, prev.slice());
  v.o.truncate = (p) => p === P;
  const msg = await errOf(() => io.replace(P, next, prev));
  assert(/old one was put back/.test(msg), "a damaged write of ours fails");
  eq(hex(v.fs.get(P)!), hex(prev), "and the old bytes are put back, as before");
}
{
  const v = fakeApp();
  const io = new SecureRekeyIO(v.app);
  const prev = await encodeSecureNote(note("mine"), K1);
  const next = await encodeSecureNote(note("mine"), K2);
  v.fs.set(P, prev.slice());
  eq(await errOf(() => io.replace(P, next, prev)), "ok", "an ordinary re-seal goes through");
  eq(hex(v.fs.get(P)!), hex(next), "with the new bytes in place");
}

// Fix review 7: oldCopyCount with a filter counts only the matching files,
// at every level (used to find the kept `.damaged` files).
{
  const files = ["Sec/_old-key/k1/a.stashsec", "Sec/_old-key/k1/a.damaged.stashsec", "Sec/_old-key/k1/sub/b.damaged.stashatt", "Sec/_old-key/k1/sub/c.stashatt"];
  const adapter = {
    async exists(p: string) { return p === "Sec/_old-key" || files.some((f) => f.startsWith(p + "/")); },
    async list(dir: string) {
      const kids = files.filter((f) => f.startsWith(dir + "/")).map((f) => f.slice(dir.length + 1));
      return { files: kids.filter((k) => !k.includes("/")).map((k) => `${dir}/${k}`), folders: [...new Set(kids.filter((k) => k.includes("/")).map((k) => `${dir}/${k.split("/")[0]}`))] };
    },
  };
  const io = new SecureRekeyIO({ vault: { adapter } } as any);
  eq(await io.oldCopyCount("Sec"), 4, "every file in the old copy");
  eq(await io.oldCopyCount("Sec", (p) => /\.damaged\./.test(p)), 2, "only the matching ones, at every level");
}
