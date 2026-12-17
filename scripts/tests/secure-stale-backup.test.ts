// Run via `node scripts/tests/run.mjs`.
// Continuous review, confirming round 2 of pair (e), secure formats + session.
// (M) A hidden `.bak` left after a save was refused (or by a crash, or a move)
// stood in for the note the next time its file was damaged: a newer version
// arriving cut short by sync showed that OLDER version with no warning, and a
// save started from it replaced the newer file without a conflict. Now the
// backup goes once a whole version supersedes it, and the session never takes
// a backup older than the version it already has.
// (L) A passing read error dropped a listed note (its edit then said
// "deleted"). (L) An attachment whose rename threw after it moved the file was
// refused and left on no note.

import { encodeSecureNote, type SecureKey, type SecureNoteHeader } from "../../src/secure-note-format";
import { SecureNoteStore, secureNoteStagingPaths } from "../../src/secure-note-store";
import { SecureSession, type SecureSessionDeps } from "../../src/secure-session";
import { SecureFileStore } from "../../src/secure-file-store";
import type { SecureFileInfo } from "../../src/secure-file-format";
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const KEY: SecureKey = { keyId: "k1", dek: new Uint8Array(32).fill(7) };
const hdr = (id: string, title: string): SecureNoteHeader => ({ v: 1, id, parent: "__root__" as any, created: "2026-01-01T00:00:00Z", title, tags: [], links: [], attachments: [], fm: {} });
const note = (id: string, body: string) => ({ header: hdr(id, body), body });
const P = "Sec/abc123.stashsec";
const { bak } = secureNoteStagingPaths(P);
const tick = () => new Promise((r) => setTimeout(r, 0));
// A read's backup clean-up isn't awaited (fix review 5): let it run.
const settle = async () => { for (let i = 0; i < 60; i++) await tick(); };
const hex = (u: Uint8Array) => Buffer.from(u).toString("hex");
const codeOf = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); return "ok"; } catch (e) { return (e as { code?: string }).code ?? (e as Error).message; } };

function fakeStore() {
  const fs = new Map<string, Uint8Array>();
  const o: { beforeWrite?: (p: string) => void; afterWrite?: (p: string) => void; failRename?: (from: string) => boolean; size?: Map<string, number>; reads: string[] } = { reads: [] };
  const adapter = {
    async exists(p: string) { await tick(); return fs.has(p); },
    async stat(p: string) { await tick(); return fs.has(p) ? { type: "file", size: o.size?.get(p) ?? fs.get(p)!.length } : null; },
    async readBinary(p: string) { await tick(); o.reads.push(p); if (!fs.has(p)) throw new Error("ENOENT"); return fs.get(p)!.slice().buffer; },
    async writeBinary(p: string, d: ArrayBuffer) { await tick(); o.beforeWrite?.(p); fs.set(p, new Uint8Array(d.slice(0))); o.afterWrite?.(p); },
    async rename(a: string, c: string) { await tick(); if (o.failRename?.(a)) throw new Error("EBUSY"); if (!fs.has(a)) throw new Error("ENOENT"); if (fs.has(c)) throw new Error("Destination file already exists!"); fs.set(c, fs.get(a)!); fs.delete(a); },
    async remove(p: string) { await tick(); fs.delete(p); },
  };
  const app = { vault: { adapter, getAbstractFileByPath: () => null, createFolder: async () => {} } } as any;
  return { s: new SecureNoteStore(app), fs, o };
}

// ---- the reviewer's scenario: refused save, then a newer version cut short ----
{
  const { s, fs, o } = fakeStore();
  const wA = await s.write("Sec", KEY, note("abc123", "A text"));
  const saveA = wA.prefix.saveId;
  const bBytes = await encodeSecureNote(note("abc123", "B text (another device)"), KEY);
  // B lands right after this save writes its backup (before its last look).
  o.beforeWrite = (p) => { if (p === bak) { o.beforeWrite = undefined; setTimeout(() => fs.set(P, bBytes), 0); } };
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "A edited"), expectSaveId: saveA })), "conflict", "setup: the save is refused (B landed)");
  assert(!fs.has(bak), "B is whole, so the backup of A is gone");
  const cBytes = await encodeSecureNote(note("abc123", "C text (third device)"), KEY);
  const cCut = cBytes.slice(0, cBytes.length - 40);
  fs.set(P, cCut.slice());
  const rC = await s.read(P, KEY);
  assert(!rC.ok, "C cut short isn't answered from an old backup");
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "edit of A"), expectSaveId: saveA })), "conflict", "a save expecting A is refused");
  eq(hex(fs.get(P)!), hex(cCut), "and C's file is left as it is");
}

// ---- refused while the other version is DAMAGED: the backup stays as its fallback ----
{
  const { s, fs, o } = fakeStore();
  const wA = await s.write("Sec", KEY, note("abc123", "A text"));
  const bBytes = await encodeSecureNote(note("abc123", "B text (still arriving)"), KEY);
  const bCut = bBytes.slice(0, bBytes.length - 30);
  o.beforeWrite = (p) => { if (p === bak) { o.beforeWrite = undefined; setTimeout(() => fs.set(P, bCut), 0); } };
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "A edited"), expectSaveId: wA.prefix.saveId })), "conflict", "setup: refused");
  assert(fs.has(bak), "B is cut short: the backup of A stays");
  const r = await s.read(P, KEY);
  assert(r.ok && r.value.fromBackup && r.value.body === "A text", "and answers for the damaged file, as before");
}

// ---- Rule 5: another whole version lands right after the write ----
{
  const { s, fs, o } = fakeStore();
  const wA = await s.write("Sec", KEY, note("abc123", "A text"));
  const bBytes = await encodeSecureNote(note("abc123", "B landed after ours"), KEY);
  let landed = false;
  o.afterWrite = (p) => { if (p === P && !landed) { landed = true; fs.set(P, bBytes); } };
  // Rename is how ours lands; make the write path run (rename refused onto an existing file).
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "A edited"), expectSaveId: wA.prefix.saveId })), "conflict", "setup: theirs kept, ours refused");
  assert(landed, "setup: theirs landed after our write");
  eq(hex(fs.get(P)!), hex(bBytes), "theirs stays");
  assert(!fs.has(bak), "and the backup of A, superseded by a whole version, is gone");
}

// ---- opening a note removes a backup it supersedes; keeps one of this very version ----
{
  const { s, fs } = fakeStore();
  const old = await encodeSecureNote(note("abc123", "older"), KEY);
  await s.write("Sec", KEY, note("abc123", "current"));
  fs.set(bak, old.slice());
  const r = await s.read(P, KEY);
  assert(r.ok && !r.value.fromBackup && r.value.body === "current", "the note opens");
  await settle();
  assert(!fs.has(bak), "a backup of an older version is removed");
  fs.set(bak, fs.get(P)!.slice());
  await s.read(P, KEY);
  await settle();
  assert(fs.has(bak), "a backup of the version there (a save about to replace it) stays");
}
{
  // A re-key's copy of the old-key version (same hidden name) isn't the note
  // store's to remove: it can't stand in for this note's reads anyway.
  const { s, fs } = fakeStore();
  const OLDKEY: SecureKey = { keyId: "k0", dek: new Uint8Array(32).fill(3) };
  await s.write("Sec", KEY, note("abc123", "resealed under the new key"));
  const oldCopy = await encodeSecureNote(note("abc123", "old-key version"), OLDKEY);
  fs.set(bak, oldCopy.slice());
  const r = await s.read(P, KEY);
  assert(r.ok && !r.value.fromBackup, "the note opens");
  await settle();
  eq(hex(fs.get(bak) ?? new Uint8Array()), hex(oldCopy), "a backup under another key stays");
}

// ---- move: a backup already at the destination is NOT removed (fix review 1) ----
// A damaged note that opens only from its backup is deleted, and the backup's
// rename throws (a sync client's lock), so the backup stays at the live path.
// Undo moves the note back with no backup coming along: the one there is the
// same note's only good copy and must rejoin it.
{
  const { s, fs, o } = fakeStore();
  const good = await encodeSecureNote(note("abc123", "good version"), KEY);
  const later = await encodeSecureNote(note("abc123", "a later version, cut short"), KEY);
  fs.set(P, later.slice(0, later.length - 25));
  fs.set(bak, good.slice());
  const r0 = await s.read(P, KEY);
  assert(r0.ok && r0.value.fromBackup && r0.value.body === "good version", "setup: the damaged note opens from its backup");
  const T = "Sec/_trash/abc123.stashsec";
  o.failRename = (from) => from === bak;
  let moved = "ok";
  try { await s.move(P, T); } catch (e) { moved = (e as Error).message; }
  o.failRename = undefined;
  assert(fs.has(T) && fs.has(bak), `setup: the note moved, its backup stayed behind (${moved})`);
  await s.move(T, P);
  const r1 = await s.read(P, KEY);
  assert(r1.ok && r1.value.fromBackup && r1.value.body === "good version", "after Undo the note still opens from its backup");
}

// ---- a backup can't vouch for a damaged file that names another version (fix review 1) ----
// A crash left N whole with a stale backup O; the next session listed it by
// header only (no clean-up) and another device's newer M arrives cut short.
// A fresh session (no save ids) reads O from the backup; a save expecting O
// must not replace M.
{
  const { s, fs } = fakeStore();
  const O = await encodeSecureNote(note("abc123", "O, older"), KEY);
  const M = await encodeSecureNote(note("abc123", "M, newer from another device"), KEY);
  const mCut = M.slice(0, M.length - 30);
  fs.set(P, mCut.slice());
  fs.set(bak, O.slice());
  const r = await s.read(P, KEY);
  assert(r.ok && r.value.fromBackup, "the backup still answers the read (an interrupted save looks the same)");
  const oId = r.ok ? r.value.prefix.saveId : "";
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "edit of O"), expectSaveId: oId })), "conflict", "a save expecting the backup's version is a conflict");
  eq(hex(fs.get(P)!), hex(mCut), "M is left as it is");
  eq(await codeOf(() => s.write("Sec", KEY, note("abc123", "overwrite chosen"))), "ok", "Overwrite (no expectation) still can");
}
{
  // A file cut so short its prefix is gone names no version: the backup still vouches (as before).
  const { s, fs } = fakeStore();
  const O = await encodeSecureNote(note("abc123", "O"), KEY);
  fs.set(P, new Uint8Array([0x53, 0x54, 0x41]));
  fs.set(bak, O.slice());
  const r = await s.read(P, KEY);
  assert(r.ok && r.value.fromBackup, "setup: answered from the backup");
  // Confirming round 4 (e), 0.648.13: only from a caller that first knew the
  // note through that stand-in (expectStandIn); one that read O from the whole
  // file before it emptied may be meeting another device's version arriving.
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "edit"), expectSaveId: r.ok ? r.value.prefix.saveId : "" })), "conflict", "a save expecting the backup, not from its stand-in: a conflict");
  eq(hex(fs.get(P)!), "535441", "and the file is left as it is");
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "edit"), expectSaveId: r.ok ? r.value.prefix.saveId : "", expectStandIn: true })), "ok", "a save expecting the backup goes through from its stand-in");
}

// ---- our own save that broke off, retried: a repair, not a conflict (fix review 2) ----
// Obsidian refuses a rename onto an existing file, so every save of an
// existing note writes over it in place. That write is cut short and the
// put-back fails too: the file is our cut-short S1, the backup S0, and the
// staged S1 kept. In this run the read answers S0 from the backup (fix
// review 6: the edit still holds S0), and the retry expecting S0 must go
// through (it's ours, not a version arriving from elsewhere: remembered in
// memory).
{
  const { s, fs, o } = fakeStore();
  const w0 = await s.write("Sec", KEY, note("abc123", "S0 text"));
  let n = 0;
  o.afterWrite = (p) => { if (p === P && ++n === 1) { const u = fs.get(P)!; fs.set(P, u.slice(0, u.length - 40)); throw new Error("EIO: share dropped"); } };
  o.beforeWrite = (p) => { if (p === P && n >= 1) throw new Error("EIO: share still down"); };
  const first = await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "S1 text"), expectSaveId: w0.prefix.saveId }));
  o.afterWrite = undefined; o.beforeWrite = undefined;
  assert(first !== "ok" && /hidden backup/.test(first), "setup: the save broke off, the previous version kept in the backup");
  const rd = await s.read(P, KEY);
  assert(rd.ok && rd.value.fromBackup && rd.value.body === "S0 text", "in this run the note reads S0 from the backup, as the edit expects (fix review 6)");
  await settle();
  eq([(await s.inspect(P)).ok, fs.has(secureNoteStagingPaths(P).tmp)], [false, true], "and the read didn't put the staged S1 in place");
  const retry = await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "S1 text, retried"), expectSaveId: w0.prefix.saveId }));
  eq(retry, "ok", "the retry of our own broken-off save repairs the note");
  const after = await s.read(P, KEY);
  assert(after.ok && !after.value.fromBackup && after.value.body === "S1 text, retried", "and the note holds the retried text");
  eq(fs.has(bak), false, "the backup went with the repair");
}

// ---- after a restart: the app was killed while a save wrote over the file (fix reviews 3, 5, 6) ----
// On disk: our cut-short S1, the backup S0, and the save's staged copy of S1
// (kept until the new bytes are proven in place). A new store (nothing in
// memory) reads S1, the text typed before the kill, from the staged copy, and
// (fix review 6) puts that copy in place over the cut-short file. A save made
// before any read and expecting S0 is a conflict: a staged copy can't say
// whose it is (hidden files sync too); one expecting S1 goes through.
{
  const { s, fs } = fakeStore();
  const { tmp } = secureNoteStagingPaths(P);
  const w0 = await s.write("Sec", KEY, note("abc123", "S0 text"));
  const s0 = fs.get(P)!.slice();
  const s1 = await encodeSecureNote(note("abc123", "S1 text"), KEY);
  const killed = () => { fs.set(P, s1.slice(0, s1.length - 40)); fs.set(bak, s0.slice()); fs.set(tmp, s1.slice()); };
  killed();
  const app2 = { vault: { adapter: (s as any).a, getAbstractFileByPath: () => null, createFolder: async () => {} } } as any;
  // A save before any read: expecting S0 is a conflict.
  const early = new SecureNoteStore(app2);
  eq(await codeOf(() => early.write("Sec", KEY, { ...note("abc123", "from S0"), expectSaveId: w0.prefix.saveId })), "conflict", "a save expecting S0 is a conflict");
  eq(hex(fs.get(P)!), hex(s1), "and leaves the file holding S1 (the staged copy put in place first), whole");
  killed();
  const fresh = new SecureNoteStore(app2);
  const rd = await fresh.read(P, KEY);
  assert(rd.ok && !rd.value.fromBackup && rd.value.body === "S1 text", "after the restart the note reads S1 (the newest text) from its staged copy");
  await settle();
  eq(hex(fs.get(P)!), hex(s1), "fix review 6: the read put the staged S1 in place");
  eq([fs.has(tmp), fs.has(bak)], [false, false], "and the staged copy and the superseded backup are gone");
  killed();
  const h = await new SecureNoteStore(app2).readHeader(P, KEY);
  assert(h.ok && !h.value.fromBackup && h.value.header.title === "S1 text", "the list shows S1 too");
  await settle();
  eq(hex(fs.get(P)!), hex(s1), "and listing repairs the file as well");
  const s1Save = rd.ok ? rd.value.prefix.saveId : "";
  const w = await codeOf(() => fresh.write("Sec", KEY, { ...note("abc123", "edited after restart"), expectSaveId: s1Save }));
  eq(w, "ok", "the save expecting S1 goes through");
  const after = await fresh.read(P, KEY);
  assert(after.ok && !after.value.fromBackup && after.value.body === "edited after restart", "and the note holds the new text");
  eq([fs.has(tmp), fs.has(bak)], [false, false], "the staged copy and the backup are gone");
  // The same files without the staged copy: the backup answers, and a save from it is a conflict.
  killed(); fs.delete(tmp);
  const fresh2 = new SecureNoteStore(app2);
  const rd2 = await fresh2.read(P, KEY);
  assert(rd2.ok && rd2.value.fromBackup && rd2.value.prefix.saveId === w0.prefix.saveId, "control: without it, S0 from the backup");
  eq(await codeOf(() => fresh2.write("Sec", KEY, { ...note("abc123", "x"), expectSaveId: w0.prefix.saveId })), "conflict", "control: and a save from it, a conflict");
  // A staged copy of ANOTHER version doesn't answer, and isn't put in place.
  killed(); fs.set(tmp, (await encodeSecureNote(note("abc123", "S2 text"), KEY)).slice());
  const rd3 = await new SecureNoteStore(app2).read(P, KEY);
  assert(rd3.ok && rd3.value.fromBackup && rd3.value.body === "S0 text", "control: a staged copy of another version doesn't answer");
  await settle();
  eq(hex(fs.get(P)!), hex(s1.slice(0, s1.length - 40)), "control: and the cut-short file is left as it is");
}

// ---- a kill during the save after a restart doesn't lose S1 (fix review 6) ----
// After a kill (cut-short S1, staged S1, backup S0) the read's repair fails
// once (a write error). The next save stages its own copy over the staged
// path, and the app is killed right then. Before, the disk was the cut-short
// S1, the new staged copy (another version) and S0: S0 showed with no sign
// and S1 was gone. Now the save puts the staged S1 in place before staging.
{
  const { s, fs, o } = fakeStore();
  const { tmp } = secureNoteStagingPaths(P);
  await s.write("Sec", KEY, note("abc123", "S0 text"));
  const s0 = fs.get(P)!.slice();
  const s1 = await encodeSecureNote(note("abc123", "S1 text"), KEY);
  fs.set(P, s1.slice(0, s1.length - 40)); fs.set(bak, s0.slice()); fs.set(tmp, s1.slice());
  const app2 = { vault: { adapter: (s as any).a, getAbstractFileByPath: () => null, createFolder: async () => {} } } as any;
  const fresh = new SecureNoteStore(app2);
  let failed = false;
  o.beforeWrite = (p) => { if (p === P && !failed) { failed = true; throw new Error("EIO once"); } };
  const rd = await fresh.read(P, KEY);
  await settle();
  o.beforeWrite = undefined;
  assert(rd.ok && rd.value.body === "S1 text" && failed && fs.has(tmp), "setup: the read gives S1 and its repair failed (the staged copy kept)");
  let snap: Map<string, Uint8Array> | null = null;
  o.afterWrite = (p) => { if (p === tmp && !snap) snap = new Map([...fs].map(([k, v]) => [k, v.slice()])); };
  const w = await codeOf(() => fresh.write("Sec", KEY, { ...note("abc123", "S2 text"), expectSaveId: rd.ok ? rd.value.prefix.saveId : "" }));
  o.afterWrite = undefined;
  eq(w, "ok", "setup: the save itself goes through");
  assert(snap !== null, "setup: the disk was captured as the save staged its copy");
  // A restart from the disk as it was at that moment.
  fs.clear(); for (const [k, v] of snap!) fs.set(k, v);
  const back = await new SecureNoteStore(app2).read(P, KEY);
  assert(back.ok && back.value.body === "S1 text" && !back.value.fromBackup, "killed while staging: the note still reads S1, not the older S0");
}

// ---- the read's repair breaking off in its first bytes doesn't lose S1 (fix review 7) ----
// After a kill: our cut-short S1, staged S1, backup S0; the read gives S1 and
// queues its repair. The share empties the file, then the write fails: the
// file now names no version at all. Before, reads then gave the older S0 from
// the backup (silently, after a restart), the edit's save expecting S1 was a
// conflict, and a save expecting S0 went through and removed the staged S1:
// the only whole copy of the newest text. Now the staged copy still stands in
// while the file is cut short before naming any version.
{
  const { s, fs, o } = fakeStore();
  const { tmp } = secureNoteStagingPaths(P);
  const w0 = await s.write("Sec", KEY, note("abc123", "S0 text"));
  const s0 = fs.get(P)!.slice();
  const s1 = await encodeSecureNote(note("abc123", "S1 text"), KEY);
  fs.set(P, s1.slice(0, s1.length - 40)); fs.set(bak, s0.slice()); fs.set(tmp, s1.slice());
  // Every write of the note's file empties it, then fails.
  const emptyThenFail = (p: string) => { if (p === P) { fs.set(P, new Uint8Array(0)); throw new Error("EIO after truncating"); } };
  o.beforeWrite = emptyThenFail;
  const rd = await s.read(P, KEY);
  await settle();
  assert(rd.ok && !rd.value.fromBackup && rd.value.body === "S1 text", "setup: the read gives S1 from the staged copy");
  eq([fs.get(P)!.length, hex(fs.get(tmp)!), hex(fs.get(bak)!)], [0, hex(s1), hex(s0)], "setup: its repair emptied the file and failed; the staged S1 and the backup stay");
  const again = await s.read(P, KEY);
  assert(again.ok && again.value.body === "S1 text", "fix review 7: the next read still gives S1, not the older S0");
  assert(again.ok && again.value.fromBackup, "round 3 (e): as a stand-in (the file names no version)");
  await settle();
  eq(fs.get(P)!.length, 0, "round 3 (e): and that read writes nothing over the file");
  // A save from S0 is a conflict, even though the save's own repair fails too.
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "from S0"), expectSaveId: w0.prefix.saveId })), "conflict", "fix review 7: a save expecting S0 is a conflict");
  eq(hex(fs.get(tmp) ?? new Uint8Array(0)), hex(s1), "fix review 7: and the staged S1 is still there after it");
  o.beforeWrite = undefined;
  const s1Save = rd.ok ? rd.value.prefix.saveId : "";
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "S2, edited from S1"), expectSaveId: s1Save })), "ok", "fix review 7: the edit's save expecting S1 goes through");
  const after = await s.read(P, KEY);
  assert(after.ok && !after.value.fromBackup && after.value.body === "S2, edited from S1", "and the note holds the edit");
  eq([fs.has(tmp), fs.has(bak)], [false, false], "the staged copy and the backup are gone");
}

// ---- after a restart: a file cut short before naming any version (fix review 7) ----
// The disk as the failed repair (or a save's in-place write that broke off in
// its first bytes) left it: an empty file, or one cut inside its plain prefix,
// the staged S1 and the backup S0. A new store reads S1 (as a stand-in, round
// 3 (e)) and writes nothing; a save from S1 puts it right; a save before any
// read expecting S0 is a conflict and changes nothing.
for (const cut of ["empty", "inside the prefix"] as const) {
  const { s, fs } = fakeStore();
  const { tmp } = secureNoteStagingPaths(P);
  const w0 = await s.write("Sec", KEY, note("abc123", "S0 text"));
  const s0 = fs.get(P)!.slice();
  const s1 = await encodeSecureNote(note("abc123", "S1 text"), KEY);
  const broken = cut === "empty" ? new Uint8Array(0) : s1.slice(0, 12);
  const killed = () => { fs.set(P, broken.slice()); fs.set(bak, s0.slice()); fs.set(tmp, s1.slice()); };
  const app2 = { vault: { adapter: (s as any).a, getAbstractFileByPath: () => null, createFolder: async () => {} } } as any;
  killed();
  eq(await codeOf(() => new SecureNoteStore(app2).write("Sec", KEY, { ...note("abc123", "from S0"), expectSaveId: w0.prefix.saveId })), "conflict", `${cut}: a save expecting S0 before any read is a conflict`);
  eq([hex(fs.get(P) ?? new Uint8Array(0)), hex(fs.get(tmp) ?? new Uint8Array(0))], [hex(broken), hex(s1)], `${cut}: and changes nothing: the file as it was, the staged S1 kept (round 3 (e))`);
  killed();
  const fresh = new SecureNoteStore(app2);
  const rd = await fresh.read(P, KEY);
  assert(rd.ok && rd.value.body === "S1 text", `${cut}: after the restart the note reads S1, not the older S0`);
  assert(rd.ok && rd.value.fromBackup, `${cut}: as a stand-in (round 3 (e))`);
  await settle();
  eq([hex(fs.get(P) ?? new Uint8Array(0)), hex(fs.get(tmp) ?? new Uint8Array(0)), hex(fs.get(bak) ?? new Uint8Array(0))], [hex(broken), hex(s1), hex(s0)], `${cut}: the read writes nothing (round 3 (e))`);
  const s1Save = rd.ok ? rd.value.prefix.saveId : "";
  // Confirming round 4 (e), 0.648.13: from a session that first knew the note
  // through that stand-in (it passes expectStandIn); a caller that didn't is
  // refused and changes nothing.
  eq(await codeOf(() => fresh.write("Sec", KEY, { ...note("abc123", "edited from S1"), expectSaveId: s1Save })), "conflict", `${cut}: a save from S1, not from its stand-in: a conflict`);
  eq([hex(fs.get(P) ?? new Uint8Array(0)), hex(fs.get(tmp) ?? new Uint8Array(0))], [hex(broken), hex(s1)], `${cut}: and changes nothing`);
  eq(await codeOf(() => fresh.write("Sec", KEY, { ...note("abc123", "edited from S1"), expectSaveId: s1Save, expectStandIn: true })), "ok", `${cut}: a save from S1 goes through`);
  const done = await fresh.read(P, KEY);
  assert(done.ok && !done.value.fromBackup && done.value.body === "edited from S1", `${cut}: and the note holds it`);
  await settle();
  eq([fs.has(tmp), fs.has(bak)], [false, false], `${cut}: and the staged copy and the backup are gone`);
  // Controls: no staged copy, or one of another note, and the backup answers as before.
  killed(); fs.delete(tmp);
  const c1 = await new SecureNoteStore(app2).read(P, KEY);
  assert(c1.ok && c1.value.fromBackup && c1.value.body === "S0 text", `${cut} control: without a staged copy, S0 from the backup`);
  killed(); fs.set(tmp, (await encodeSecureNote(note("def456", "another note"), KEY)).slice());
  const c2 = await new SecureNoteStore(app2).read(P, KEY);
  assert(c2.ok && c2.value.fromBackup && c2.value.body === "S0 text", `${cut} control: a staged copy of another note doesn't answer`);
  await settle();
  eq(hex(fs.get(P)!), hex(broken), `${cut} control: and isn't put in place`);
}

// ---- a staged copy left behind is never taken over a newer version (confirming round 3 (e)) ----
// This device saved A2, but removing its staged copy failed, so it's still
// there. Another device's B arrives and is listed; then C is written over the
// file by sync, which is empty for a moment. The read must not answer A2 as
// the note's version, nor write it over the file; a save expecting B must not
// leave A2 as the file; a header change (a tag) must not be made over A2.
{
  const { s: store, fs } = fakeStore();
  const { tmp } = secureNoteStagingPaths(P);
  await store.write("Sec", KEY, note("abc123", "A1 text"));
  const a1 = await store.read(P, KEY);
  await store.write("Sec", KEY, { ...note("abc123", "A2 text"), expectSaveId: a1.ok ? a1.value.prefix.saveId : "" });
  const a2bytes = fs.get(P)!.slice();
  const deps = {
    listNotes: (folder: string) => [...fs.keys()].filter((p) => p.startsWith(folder + "/") && p.endsWith(".stashsec") && !p.slice(folder.length + 1).startsWith(".") && !p.slice(folder.length + 1).includes("/")),
    notePath: (folder: string, id: string) => store.notePath(folder, id),
    inspect: (p: string) => store.inspect(p),
    readHeader: (p: string, k: SecureKey) => store.readHeader(p, k),
    read: (p: string, k: SecureKey) => store.read(p, k),
    write: (f: string, k: SecureKey, n: any) => store.write(f, k, n),
  } as unknown as SecureSessionDeps;
  const ss = new SecureSession("Sec", KEY, deps, 1 << 20);
  await ss.open();
  fs.set(tmp, a2bytes.slice());                     // the staged copy whose removal failed
  const bBytes = await encodeSecureNote(note("abc123", "B text"), KEY);
  fs.set(P, bBytes.slice());                        // another device's B arrives
  await ss.fileEvent("modify", P);
  eq(ss.header("abc123")?.title, "B text", "setup: B is listed");
  const bPre = await store.inspect(P);
  const bId = bPre.ok ? bPre.value.saveId : "";
  fs.set(P, new Uint8Array(0));                     // C being written over it: empty for a moment
  await ss.fileEvent("modify", P);
  eq(ss.header("abc123")?.title, "B text", "the list keeps B, not the staged A2");
  const rd = await store.read(P, KEY);
  assert(rd.ok && rd.value.fromBackup && rd.value.body === "A2 text", "the read answers A2 only as a stand-in");
  await settle();
  eq(fs.get(P)!.length, 0, "and neither the event nor the read wrote A2 over the file");
  const body = await ss.readBody("abc123");
  assert(!body.ok, "opening the note doesn't show A2 as its text");
  eq(await codeOf(() => ss.changeHeaders([{ id: "abc123", patch: { tagsAdd: ["task"] } }], "Add tag")), "A note couldn't be changed: its file can't be read right now (damaged, or perhaps still arriving by sync). Try again in a moment.", "a tag isn't added over A2");
  eq(fs.get(P)!.length, 0, "and the file is still as sync left it");
  eq(await codeOf(() => store.write("Sec", KEY, { ...note("abc123", "from B"), expectSaveId: bId })), "conflict", "a save expecting B (the version listed) is a conflict");
  eq([fs.get(P)?.length, hex(fs.get(tmp) ?? new Uint8Array(0))], [0, hex(a2bytes)], "and leaves the file as it was, not A2 (the staged copy stays)");
  const cBytes = await encodeSecureNote(note("abc123", "C text"), KEY);
  fs.set(P, cBytes.slice());                        // C finishes arriving
  await ss.fileEvent("modify", P);
  eq(ss.header("abc123")?.title, "C text", "C is listed once it's whole");
  const rc = await store.read(P, KEY);
  assert(rc.ok && !rc.value.fromBackup && rc.value.body === "C text", "and reads as itself");
}

// ---- a save of this run that broke off in its first bytes: the retry repairs (fix review 7) ----
// Rule 4's in-place write empties the file and fails, and so does putting the
// old bytes back. In this run the edit still holds S0, so reads give S0 from
// the backup and the retry expecting S0 goes through.
{
  const { s, fs, o } = fakeStore();
  const { tmp } = secureNoteStagingPaths(P);
  const w0 = await s.write("Sec", KEY, note("abc123", "S0 text"));
  o.beforeWrite = (p) => { if (p === P) { fs.set(P, new Uint8Array(0)); throw new Error("EIO after truncating"); } };
  const first = await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "S1 text"), expectSaveId: w0.prefix.saveId }));
  o.beforeWrite = undefined;
  assert(first !== "ok" && first !== "conflict" && fs.get(P)!.length === 0 && fs.has(tmp), "setup: the save broke off, the file is empty, its staged copy stays");
  const rd = await s.read(P, KEY);
  assert(rd.ok && rd.value.fromBackup && rd.value.body === "S0 text", "in this run the note reads S0 from the backup");
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "S1 text, retried"), expectSaveId: w0.prefix.saveId })), "ok", "the retry expecting S0 goes through");
  const after = await s.read(P, KEY);
  assert(after.ok && !after.value.fromBackup && after.value.body === "S1 text, retried", "and the note holds the retried text");
  eq([fs.has(tmp), fs.has(bak)], [false, false], "nothing is left behind");
}

// ---- a repair that fails once keeps the staged copy for the next try (fix reviews 4, 5) ----
// After a kill: our cut-short S1, backup S0, staged S1; the read gives S1. The
// repair save stages its own copy (replacing the staged S1), then its write
// fails and the file is put back (still the cut-short S1), or its staging
// fails. Either way the staged S1 is put back: reads still show S1, and the
// next save still repairs.
for (const how of ["write", "staging"] as const) {
  const { s, fs, o } = fakeStore();
  const { tmp } = secureNoteStagingPaths(P);
  await s.write("Sec", KEY, note("abc123", "S0 text"));
  const s0 = fs.get(P)!.slice();
  const s1 = await encodeSecureNote(note("abc123", "S1 text"), KEY);
  fs.set(P, s1.slice(0, s1.length - 40)); fs.set(bak, s0.slice()); fs.set(tmp, s1.slice());
  // Fix review 6: the read and the save each try to put the staged S1 in
  // place first; the note's file can't be written at all here, so neither can.
  let thrown = false;
  o.beforeWrite = (p) => {
    if (p === P) throw new Error("EIO: the note's file can't be written");
    if (how === "staging" && !thrown && p === tmp) { thrown = true; throw new Error("EIO once"); }
  };
  const rd = await s.read(P, KEY);
  assert(rd.ok && rd.value.body === "S1 text", `setup (${how}): the read gives S1`);
  const s1Save = rd.ok ? rd.value.prefix.saveId : "";
  if (how === "write") thrown = true;
  const first = await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "repair 1"), expectSaveId: s1Save }));
  o.beforeWrite = undefined;
  assert(first !== "ok" && thrown, `setup (${how}): the first repair fails`);
  eq(hex(fs.get(tmp) ?? new Uint8Array(0)), hex(s1), `${how}: the staged S1 is back`);
  const again = await s.read(P, KEY);
  assert(again.ok && again.value.body === "S1 text", `${how}: and reads still show S1`);
  const second = await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "repair 2"), expectSaveId: s1Save }));
  eq(second, "ok", `${how}: the next save still repairs the note`);
  eq(fs.has(tmp), false, `${how}: and then the staged copy goes`);
}

// ---- a read never waits behind a save queued on its note (fix review 5) ----
{
  const { s, fs } = fakeStore();
  const w0 = await s.write("Sec", KEY, note("abc123", "S0 text"));
  const ad = (s as any).a;
  const orig = ad.writeBinary;
  let open!: () => void;
  const gate = new Promise<void>((r) => { open = r; });
  ad.writeBinary = async function (p: string, d: ArrayBuffer) { if (p === P) await gate; return orig.call(this, p, d); };
  const saving = s.write("Sec", KEY, { ...note("abc123", "S1 text"), expectSaveId: w0.prefix.saveId });
  for (let i = 0; i < 200 && !fs.has(bak); i++) await tick();
  assert(fs.has(bak), "setup: the save is under way (its backup written), stuck on the note's file");
  const raced = await Promise.race([s.read(P, KEY).then(() => "read"), new Promise((r) => setTimeout(() => r("waited"), 300))]);
  eq(raced, "read", "the read answers without waiting for the save");
  open();
  await saving;
  ad.writeBinary = orig;
}

// ---- Rule 3's refusal: a whole other version supersedes the backup; another note doesn't (fix review 4) ----
{
  const { s, fs } = fakeStore();
  const w0 = await s.write("Sec", KEY, note("abc123", "S0 text"));
  fs.set(bak, fs.get(P)!.slice());                                       // a stale backup of S0
  fs.set(P, (await encodeSecureNote(note("abc123", "B whole"), KEY)).slice());
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "mine"), expectSaveId: w0.prefix.saveId })), "conflict", "setup: refused at the version check");
  eq(fs.has(bak), false, "the backup a whole newer version supersedes goes");
  fs.set(bak, (await encodeSecureNote(note("abc123", "S0 text"), KEY)).slice());
  fs.set(P, (await encodeSecureNote(note("zzz999", "a different note"), KEY)).slice());
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "mine"), expectSaveId: w0.prefix.saveId })), "conflict", "setup: refused (another note there)");
  eq(fs.has(bak), true, "a file holding another note doesn't supersede it");
}

// ---- a move takes the staged copy along (fix review 4) ----
{
  const { s, fs } = fakeStore();
  const { tmp } = secureNoteStagingPaths(P);
  await s.write("Sec", KEY, note("abc123", "S0 text"));
  const s1 = await encodeSecureNote(note("abc123", "S1 text"), KEY);
  fs.set(tmp, s1.slice());
  const P2 = "Sec/_trash/abc123.stashsec";
  await s.move(P, P2);
  eq([fs.has(tmp), hex(fs.get(secureNoteStagingPaths(P2).tmp) ?? new Uint8Array(0))], [false, hex(s1)], "the staged copy moved with the note");
}

// ---- a refused save over a file holding ANOTHER note keeps the backup (fix review 3) ----
// The save copies S0 to the backup; before it writes, a file holding a
// different note lands at the path. Refused, and the backup (now this note's
// only copy) stays: that file isn't a newer version of this note.
{
  const { s, fs, o } = fakeStore();
  const w0 = await s.write("Sec", KEY, note("abc123", "S0 text"));
  const other = (await encodeSecureNote(note("zzz999", "a different note"), KEY)).slice();
  o.afterWrite = (p) => { if (p === bak) { o.afterWrite = undefined; fs.set(P, other); } };
  const res = await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "mine"), expectSaveId: w0.prefix.saveId }));
  assert(res === "conflict", "setup: the save is refused");
  eq(hex(fs.get(P)!), hex(other), "setup: the other file is left as it is");
  eq(fs.has(bak), true, "the backup (this note's only copy) stays");
}

// ---- refusal: theirs under another key (whole) → backup goes; theirs decrypt-failed → stays ----
{
  const { s, fs, o } = fakeStore();
  const wA = await s.write("Sec", KEY, note("abc123", "A"));
  const other = await encodeSecureNote(note("abc123", "theirs, another key"), { keyId: "k9", dek: new Uint8Array(32).fill(5) });
  o.beforeWrite = (p) => { if (p === bak) { o.beforeWrite = undefined; setTimeout(() => fs.set(P, other), 0); } };
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "A2"), expectSaveId: wA.prefix.saveId })), "conflict", "setup: refused (another key's version landed)");
  assert(!fs.has(bak), "another key's whole version: the backup goes (it's not damage)");
}
{
  const { s, fs, o } = fakeStore();
  const wA = await s.write("Sec", KEY, note("abc123", "A"));
  const theirs = await encodeSecureNote(note("abc123", "theirs, bit-rotted"), KEY);
  const rot = theirs.slice(); rot[rot.length - 5] ^= 0xff;   // parses, doesn't decrypt
  let landed = false;
  o.afterWrite = (p) => { if (p === P && !landed) { landed = true; fs.set(P, rot); } };
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "A2"), expectSaveId: wA.prefix.saveId })), "conflict", "setup: Rule 5 refusal");
  assert(fs.has(bak), "theirs doesn't decrypt (damaged): the backup stays as its fallback");
}
{
  // The size cap: an oversized file landing is not read whole to decide.
  const { s, fs, o } = fakeStore();
  const wA = await s.write("Sec", KEY, note("abc123", "A"));
  const big = await encodeSecureNote(note("abc123", "a file reported as huge"), KEY);
  o.beforeWrite = (p) => { if (p === bak) { o.beforeWrite = undefined; setTimeout(() => { fs.set(P, big); o.size = new Map([[P, 70 * 1024 * 1024]]); o.reads.length = 0; }, 0); } };
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "A2"), expectSaveId: wA.prefix.saveId })), "conflict", "setup: refused");
  eq(o.reads.filter((x) => x === P).length, 0, "the oversized file isn't read");
  assert(fs.has(bak), "and the backup stays (nothing known about what's there)");
}

// ---- the session: an older backup isn't taken; a read error keeps the note ----
{
  type FF = { saveId: string; body: string };
  const files = new Map<string, FF>();
  let answer: "normal" | "backup" | "io" | "backupSame" = "normal";
  const BACKUP: FF = { saveId: "s0", body: "OLD backup text" };
  const pref = (f: FF) => ({ version: 1, noteId: "n1", keyId: "k1", saveId: f.saveId, extensions: [] });
  const deps = {
    listNotes: (folder: string) => [...files.keys()].filter((p) => p.startsWith(folder + "/")),
    notePath: (folder: string, id: string) => `${folder}/${id}.stashsec`,
    async inspect(p: string) {
      if (answer === "io") return { ok: false, reason: "io", detail: "EBUSY" };
      if (answer === "backup") return { ok: false, reason: "truncated", detail: "ends early" };
      const f = files.get(p); return f ? { ok: true, value: pref(f) } : { ok: false, reason: "missing", detail: "" };
    },
    async readHeader(p: string) {
      if (answer === "io") return { ok: false, reason: "io", detail: "EBUSY" };
      const f = answer === "backup" ? BACKUP : files.get(p);
      return f ? { ok: true, value: { prefix: pref(f), header: hdr("n1", f.body), fromBackup: answer === "backup" } } : { ok: false, reason: "missing", detail: "" };
    },
    async read(p: string) {
      if (answer === "io") return { ok: false, reason: "io", detail: "EBUSY" };
      const f = answer === "backup" ? BACKUP : files.get(p);
      return f ? { ok: true, value: { prefix: pref(f), header: hdr("n1", f.body), body: f.body, fromBackup: answer === "backup" || answer === "backupSame" } } : { ok: false, reason: "missing", detail: "" };
    },
    async write() { throw new Error("not used"); },
  } as unknown as SecureSessionDeps;
  const NP = "Sec/n1.stashsec";
  files.set(NP, { saveId: "s1", body: "B newer text" });
  const s = new SecureSession("Sec", { keyId: "k1", dek: new Uint8Array(32).fill(7) }, deps, 1 << 20);
  await s.open();
  eq(s.header("n1")?.title, "B newer text", "setup: B listed");
  answer = "backup";
  await s.fileEvent("modify", NP);
  eq(s.header("n1")?.title, "B newer text", "a damaged file's OLDER backup isn't taken into the list");
  assert(s.problems().some((x) => x.path === NP && x.reason === "truncated"), "the damage is noted");
  const body = await s.readBody("n1");
  assert(!body.ok, "and its text isn't shown");
  answer = "io";
  await s.fileEvent("modify", NP);
  assert(s.header("n1") !== null, "a passing read error keeps the note listed");
  assert(s.problems().some((x) => x.path === NP && x.reason === "io"), "and the error is noted");
  answer = "normal";
  files.set(NP, { saveId: "s2", body: "B newer text" });
  await s.fileEvent("modify", NP);
  assert(!s.problems().some((x) => x.path === NP), "the next good read clears it");
  files.set(NP, { saveId: "s1", body: "B newer text" });
  await s.fileEvent("modify", NP);
  const again = await s.readBody("n1");
  assert(again.ok && again.value === "B newer text", "and it reads normally once the error passes");
  // Fix review 3: a read error while opening the text, then a good read: cleared.
  {
    const s3 = new SecureSession("Sec", { keyId: "k1", dek: new Uint8Array(32).fill(7) }, deps, 1 << 20);
    answer = "normal";
    await s3.open();
    answer = "io";
    const bad = await s3.readBody("n1");
    assert(!bad.ok && s3.problems().some((x) => x.path === NP && x.reason === "io"), "setup: the read error is noted");
    answer = "normal";
    const good = await s3.readBody("n1");
    assert(good.ok, "setup: the next read works");
    assert(!s3.problems().some((x) => x.path === NP), "and clears the read error");
  }
  // Fix review 5: a body read answered from the backup (same version) doesn't
  // clear it (the file still fails); a good read clears a "damaged" problem too.
  {
    const s4 = new SecureSession("Sec", { keyId: "k1", dek: new Uint8Array(32).fill(7) }, deps, 1 << 20);
    answer = "normal";
    await s4.open();
    answer = "io";
    await s4.readBody("n1");
    answer = "backupSame";
    const viaBak = await s4.readBody("n1");
    assert(viaBak.ok, "setup: the backup answers the same version");
    assert(s4.problems().some((x) => x.path === NP && x.reason === "io"), "a read answered from the backup doesn't clear the error");
    const s5 = new SecureSession("Sec", { keyId: "k1", dek: new Uint8Array(32).fill(7) }, deps, 1 << 20);
    answer = "normal";
    await s5.open();
    answer = "backup";
    await s5.fileEvent("modify", NP);
    assert(s5.problems().some((x) => x.path === NP && x.reason === "truncated"), "setup: the damage is noted");
    answer = "normal";
    const good = await s5.readBody("n1");
    assert(good.ok && !s5.problems().some((x) => x.path === NP), "a good read of the file clears it");
  }
  // A session that never saw a version: the backup is all there is (an interrupted save).
  files.set(NP, { saveId: "s1", body: "B newer text" });
  const s2 = new SecureSession("Sec", { keyId: "k1", dek: new Uint8Array(32).fill(7) }, deps, 1 << 20);
  answer = "backup";
  await s2.open();
  eq(s2.header("n1")?.title, "OLD backup text", "with nothing seen before, the backup still answers (as before)");
}

// ---- a header change (move, colour, tag) never goes over an older backup (fix review 2) ----
{
  type FF = { saveId: string; body: string };
  const files = new Map<string, FF>();
  let answer: "normal" | "backup" = "normal";
  const BACKUP: FF = { saveId: "s0", body: "OLD backup text" };
  const pref = (f: FF) => ({ version: 1, noteId: "n1", keyId: "k1", saveId: f.saveId, extensions: [] });
  let writes = 0;
  const deps = {
    listNotes: (folder: string) => [...files.keys()].filter((p) => p.startsWith(folder + "/")),
    notePath: (folder: string, id: string) => `${folder}/${id}.stashsec`,
    async inspect(p: string) { const f = files.get(p); return f ? { ok: true, value: pref(f) } : { ok: false, reason: "missing", detail: "" }; },
    async readHeader(p: string) { const f = files.get(p); return f ? { ok: true, value: { prefix: pref(f), header: hdr("n1", f.body), fromBackup: false } } : { ok: false, reason: "missing", detail: "" }; },
    async read(p: string) {
      const f = answer === "backup" ? BACKUP : files.get(p);
      return f ? { ok: true, value: { prefix: pref(f), header: hdr("n1", f.body), body: f.body, fromBackup: answer === "backup" } } : { ok: false, reason: "missing", detail: "" };
    },
    async write() { writes++; return { path: "Sec/n1.stashsec", prefix: pref({ saveId: "s9", body: "" }) }; },
  } as unknown as SecureSessionDeps;
  files.set("Sec/n1.stashsec", { saveId: "s1", body: "B newer text" });
  const s = new SecureSession("Sec", { keyId: "k1", dek: new Uint8Array(32).fill(7) }, deps, 1 << 20);
  await s.open();
  answer = "backup";
  const res = await codeOf(() => s.changeHeaders([{ id: "n1", patch: { tagsAdd: ["task"] } }], "Mark as task"));
  assert(res !== "ok" && /can't be read right now/.test(res), "a header change over an older backup is refused");
  eq(writes, 0, "and nothing is written (the older text would replace the newer)");
  answer = "normal";
  eq(await codeOf(() => s.changeHeaders([{ id: "n1", patch: { tagsAdd: ["task"] } }], "Mark as task")), "ok", "control: over the version it holds, it goes through");
  eq(writes, 1, "control: written once");
}

// ---- an attachment whose rename threw after it moved the file ----
{
  const fs = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const adapter = {
    async exists(p: string) { await tick(); return fs.has(p) || dirs.has(p); },
    async stat(p: string) { await tick(); return fs.has(p) ? { type: "file", size: fs.get(p)!.length } : null; },
    async readBinary(p: string) { await tick(); if (!fs.has(p)) throw new Error("ENOENT"); return fs.get(p)!.slice().buffer; },
    async writeBinary(p: string, d: ArrayBuffer) { await tick(); fs.set(p, new Uint8Array(d.slice(0))); },
    async rename(a: string, c: string) { await tick(); fs.set(c, fs.get(a)!); fs.delete(a); throw new Error("ETIMEDOUT"); },
    async remove(p: string) { await tick(); fs.delete(p); },
  };
  const app = { vault: { adapter, createFolder: async (p: string) => { dirs.add(p); } } } as any;
  const files = new SecureFileStore(app);
  const data = new TextEncoder().encode("picture bytes");
  const inf: SecureFileInfo = { v: 1, id: "f".repeat(32), name: "a.png", type: "image/png", size: data.length, created: "2026-12-10T10:00:00.000Z" };
  const res = await codeOf(() => files.write("Sec", KEY, inf, data));
  eq(res, "ok", "the file, moved by a rename that then threw, counts as saved");
  const placed = [...fs.keys()].filter((k) => k.endsWith(".stashatt"));
  eq(placed.length, 1, "one file in place, no staging copy left");
  const r = await files.read(placed[0], KEY);
  assert(r.ok, "and it opens");
}

// ---- the "is it ours" check reads the file there only when the size matches (fix review 2) ----
{
  const fs = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const reads: string[] = [];
  let finalPath = "";
  const adapter = {
    async exists(p: string) { await tick(); return fs.has(p) || dirs.has(p); },
    async stat(p: string) { await tick(); return fs.has(p) ? { type: "file", size: fs.get(p)!.length } : null; },
    async readBinary(p: string) { await tick(); reads.push(p); if (!fs.has(p)) throw new Error("ENOENT"); return fs.get(p)!.slice().buffer; },
    async writeBinary(p: string, d: ArrayBuffer) { await tick(); fs.set(p, new Uint8Array(d.slice(0))); },
    // Another device's (bigger) file lands at the final path; the rename throws.
    async rename(_a: string, c: string) { await tick(); finalPath = c; fs.set(c, new Uint8Array(5000).fill(1)); throw new Error("Destination file already exists!"); },
    async remove(p: string) { await tick(); fs.delete(p); },
  };
  const app = { vault: { adapter, createFolder: async (p: string) => { dirs.add(p); } } } as any;
  const files = new SecureFileStore(app);
  const data = new TextEncoder().encode("picture bytes");
  const inf: SecureFileInfo = { v: 1, id: "e".repeat(32), name: "b.png", type: "image/png", size: data.length, created: "2026-12-10T10:00:00.000Z" };
  const res = await codeOf(() => files.write("Sec", KEY, inf, data));
  assert(/already there/.test(res), "another file at that path: refused");
  assert(finalPath !== "" && !reads.includes(finalPath), "and that file (a different size) isn't read");
  eq(fs.get(finalPath)?.length, 5000, "and it's left as it was");
}

// ---- the session: retrying our own broken-off save, with the real store (fix review 6) ----
// The edit autosaves S1; the write over the file breaks off and the put-back
// fails. The in-place write raises a modify event. The list must keep S0 (the
// version the edit holds), and the edit's retry must repair the note, not be
// refused as "changed somewhere else" before the store is asked.
{
  const { s: store, fs, o } = fakeStore();
  await store.write("Sec", KEY, note("abc123", "S0 text"));
  const deps = {
    listNotes: (folder: string) => [...fs.keys()].filter((p) => p.startsWith(folder + "/") && p.endsWith(".stashsec") && !p.slice(folder.length + 1).startsWith(".") && !p.slice(folder.length + 1).includes("/")),
    notePath: (folder: string, id: string) => store.notePath(folder, id),
    inspect: (p: string) => store.inspect(p),
    readHeader: (p: string, k: SecureKey) => store.readHeader(p, k),
    read: (p: string, k: SecureKey) => store.read(p, k),
    write: (f: string, k: SecureKey, n: any) => store.write(f, k, n),
  } as unknown as SecureSessionDeps;
  const ss = new SecureSession("Sec", KEY, deps, 1 << 20);
  await ss.open();
  const be = await ss.beginEdit("abc123", "spare0000001");
  assert(be.ok, "setup: the edit begins");
  ss.stageEdit("S1 text");
  let n = 0;
  o.afterWrite = (p) => { if (p === P && ++n === 1) { const u = fs.get(P)!; fs.set(P, u.slice(0, u.length - 40)); throw new Error("EIO: share dropped"); } };
  o.beforeWrite = (p) => { if (p === P && n >= 1) throw new Error("EIO: share still down"); };
  let first = "ok";
  try { await ss.flushEdit(); } catch (e) { first = (e as Error).message; }
  o.afterWrite = undefined; o.beforeWrite = undefined;
  assert(first !== "ok" && fs.has(secureNoteStagingPaths(P).tmp), "setup: the save broke off, its staged copy kept");
  await ss.fileEvent("modify", P);
  eq(ss.header("abc123")?.title, "S0 text", "the list keeps S0, the version the edit holds");
  ss.stageEdit("S1 text plus more");
  let second = "ok";
  try { await ss.flushEdit(); } catch (e) { second = (e as Error).message; }
  eq(second, "ok", "the retry goes through");
  const r = await store.read(P, KEY);
  assert(r.ok && !r.value.fromBackup && r.value.body === "S1 text plus more", "and the note holds the retried text");
}


// ======== Confirming round 4 (e), 0.648.13 ========
// A copy left next to a note (a staged copy or a backup whose clean-up removal
// failed) can hold the very version on disk. When another device's version
// then starts arriving (the file empty for a moment), a save or a tag change
// from a session that read that version from the WHOLE file must be refused,
// as it is with nothing left behind; it used to put the left copy back and
// write over the arriving version. A session that first knew the note through
// the stand-in (after a restart) still saves from it.
{
  const kindOf = async (fn: () => Promise<unknown>): Promise<string> => { try { await fn(); return "ok"; } catch (e) { return (e as { kind?: string; code?: string }).kind ?? (e as { code?: string }).code ?? (e as Error).message; } };
  const sessionOn = (store: SecureNoteStore, fs: Map<string, Uint8Array>) => new SecureSession("Sec", KEY, {
    listNotes: (folder: string) => [...fs.keys()].filter((p) => p.startsWith(folder + "/") && p.endsWith(".stashsec") && !p.slice(folder.length + 1).startsWith(".") && !p.slice(folder.length + 1).includes("/")),
    notePath: (folder: string, id: string) => store.notePath(folder, id),
    inspect: (p: string) => store.inspect(p),
    readHeader: (p: string, k: SecureKey) => store.readHeader(p, k),
    read: (p: string, k: SecureKey) => store.read(p, k),
    write: (f: string, k: SecureKey, n: any) => store.write(f, k, n),
  } as unknown as SecureSessionDeps, 1 << 20);
  for (const left of ["staged copy", "backup"] as const) {
    const { s: store, fs } = fakeStore();
    const { tmp } = secureNoteStagingPaths(P);
    await store.write("Sec", KEY, note("abc123", "V1 text"));
    const v1 = fs.get(P)!.slice();
    const ss = sessionOn(store, fs);
    await ss.open();
    eq(ss.header("abc123")?.title, "V1 text", `${left}: setup: V1 is listed from the whole file`);
    fs.set(left === "staged copy" ? tmp : bak, v1.slice());   // left behind (its removal failed)
    fs.set(P, new Uint8Array(0));                            // another device's V2 starting to arrive
    await ss.fileEvent("modify", P);
    eq(ss.header("abc123")?.title, "V1 text", `${left}: the list still shows V1`);
    eq(await kindOf(() => ss.updateNote("abc123", "V3, edited here from V1")), "conflict", `${left}: an edit's save from V1 is refused as changed elsewhere`);
    eq(fs.get(P)!.length, 0, `${left}: and the arriving file isn't written over`);
    eq(hex(fs.get(left === "staged copy" ? tmp : bak) ?? new Uint8Array(0)), hex(v1), `${left}: the copy left behind is still there`);
    const tag = await kindOf(() => ss.changeHeaders([{ id: "abc123", patch: { tagsAdd: ["task"] } }], "Add tag"));
    assert(tag !== "ok", `${left}: a tag change is refused too (${tag})`);
    eq(fs.get(P)!.length, 0, `${left}: and still nothing is written over the file`);
    const v2 = await encodeSecureNote(note("abc123", "V2 from another device"), KEY);
    fs.set(P, v2.slice());                                   // V2 finishes arriving
    await ss.fileEvent("modify", P);
    eq(ss.header("abc123")?.title, "V2 from another device", `${left}: V2 is listed once whole`);
    // After a restart (a new session), the stand-in is all there is: a save from it goes through.
    fs.set(P, new Uint8Array(0));
    const fresh = sessionOn(new SecureNoteStore({ vault: { adapter: (store as any).a, getAbstractFileByPath: () => null, createFolder: async () => {} } } as any), fs);
    await fresh.open();
    eq(fresh.header("abc123")?.title, "V1 text", `${left}: control: a new session lists the stand-in V1`);
    eq(await kindOf(() => fresh.updateNote("abc123", "edited after a restart")), "ok", `${left}: control: and an edit's save from it goes through`);
    const after = await store.read(P, KEY);
    assert(after.ok && !after.value.fromBackup && after.value.body === "edited after a restart", `${left}: control: the note holds it`);
    await settle();
    eq([fs.has(tmp), fs.has(bak)], [false, false], `${left}: control: nothing is left next to it`);
  }
  // A tag change from a session that first knew the note through the stand-in goes through.
  {
    const { s: store, fs } = fakeStore();
    const { tmp } = secureNoteStagingPaths(P);
    await store.write("Sec", KEY, note("abc123", "V1 text"));
    fs.set(tmp, fs.get(P)!.slice());
    fs.set(P, new Uint8Array(0));
    const fresh = sessionOn(store, fs);
    await fresh.open();
    eq(await kindOf(() => fresh.changeHeaders([{ id: "abc123", patch: { tagsAdd: ["task"] } }], "Add tag")), "ok", "control: a tag change from the stand-in a new session listed goes through");
    eq(fresh.header("abc123")?.tags, ["task"], "control: and is listed");
  }
}

// ---- 0.661.0 (review lows, batch A6) ----
{
  // A whole version lands while the staged copy is read: not written over.
  const { s, fs } = fakeStore();
  const { tmp } = secureNoteStagingPaths(P);
  const v1 = await encodeSecureNote(note("abc123", "V1"), KEY);
  const v2 = await encodeSecureNote(note("abc123", "V2, another device"), KEY);
  fs.set(P, v1.slice(0, v1.length - 20)); fs.set(tmp, v1.slice());
  const a = (s as any).a; const read = a.readBinary; let n = 0;
  a.readBinary = async (p: string) => { const r = await read(p); if (p === tmp && ++n === 2) fs.set(P, v2.slice()); return r; };
  const r = await s.read(P, KEY);
  await settle();
  assert(r.ok && r.value.body === "V1" && n === 2, "setup: the staged V1 answers, and its repair ran");
  eq(hex(fs.get(P)!), hex(v2), "V2, landed during the repair, stays");
}
{
  // A staged copy that outlived its save goes once the note opens; another version's stays.
  const { s, fs } = fakeStore();
  const { tmp } = secureNoteStagingPaths(P);
  await s.write("Sec", KEY, note("abc123", "V1"));
  fs.set(tmp, fs.get(P)!.slice());
  await s.read(P, KEY); await settle();
  assert(!fs.has(tmp), "a staged copy identical to the note is removed");
  fs.set(tmp, await encodeSecureNote(note("abc123", "maybe newer"), KEY));
  await s.read(P, KEY); await settle();
  assert(fs.has(tmp), "one holding another version stays");
}
{
  // A save whose writes never touched the file isn't "broken off there".
  const { s, fs, o } = fakeStore();
  const w = await s.write("Sec", KEY, note("abc123", "V1"));
  const v1 = fs.get(P)!.slice();
  o.beforeWrite = (p) => { if (p === P) throw new Error("EACCES"); };
  assert(/put back/.test(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "edit"), expectSaveId: w.prefix.saveId }))), "the save fails, the old version in place");
  o.beforeWrite = undefined;
  eq([hex(fs.get(P)!) === hex(v1), fs.has(bak)], [true, false], "the note is untouched, no backup left");
  fs.set(bak, v1.slice());
  fs.set(P, new Uint8Array(0));                              // another device's version starting to arrive
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "edit"), expectSaveId: w.prefix.saveId })), "conflict", "a retry doesn't write over the arriving version");
  eq(fs.get(P)!.length, 0, "and the file is left alone");
}
{
  // A newer, shorter version being written over the old one without emptying it.
  const { s, fs } = fakeStore();
  const w = await s.write("Sec", KEY, note("abc123", "V1"));
  const v2 = await encodeSecureNote(note("abc123", "V2"), KEY);
  fs.set(bak, fs.get(P)!.slice());
  const half = new Uint8Array(v2.length + 9); half.set(v2);
  fs.set(P, half.slice());
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "edit of V1"), expectSaveId: w.prefix.saveId })), "conflict", "a save from V1 is refused over a half-rewritten V2");
  eq(hex(fs.get(P)!), hex(half), "and nothing is written over it");
}
{
  // 0.661.2: the share goes away mid-save (nothing can be read back): the retry still repairs.
  const { s, fs } = fakeStore();
  const w = await s.write("Sec", KEY, note("abc123", "V1"));
  const a = (s as any).a; const write = a.writeBinary, read = a.readBinary; let down = false;
  a.writeBinary = async (p: string, d: ArrayBuffer) => { if (p === P) { fs.set(P, new Uint8Array(0)); down = true; } if (down) throw new Error("EIO"); return write(p, d); };
  a.readBinary = async (p: string) => { if (down) throw new Error("EIO"); return read(p); };
  const edit = { ...note("abc123", "edit"), expectSaveId: w.prefix.saveId };
  assert((await codeOf(() => s.write("Sec", KEY, edit))) !== "ok", "setup: the save fails");
  a.writeBinary = write; a.readBinary = read; down = false;
  eq([fs.get(P)!.length, fs.has(bak)], [0, true], "setup: the note is empty, its backup kept");
  eq(await codeOf(() => s.write("Sec", KEY, edit)), "ok", "the retry goes through");
}
{
  // 0.661.2: another version starts arriving right after our write: not put back over.
  const { s, fs, o } = fakeStore();
  const w = await s.write("Sec", KEY, note("abc123", "V1"));
  const v2 = await encodeSecureNote(note("abc123", "V2"), KEY);
  const part = v2.slice(0, v2.length - 20); let once = false;
  o.afterWrite = (p) => { if (p === P && !once) { once = true; fs.set(P, part.slice()); } };
  eq(await codeOf(() => s.write("Sec", KEY, { ...note("abc123", "edit"), expectSaveId: w.prefix.saveId })), "conflict", "refused: another version is arriving");
  eq([hex(fs.get(P)!) === hex(part), fs.has(bak)], [true, true], "it's left to finish; the backup stays until then");
}
{
  // 0.661.3: the file is V2 cut short, the person chooses Overwrite, and the rest of V2 lands right after our write.
  const { s, fs, o } = fakeStore();
  const v2 = await encodeSecureNote(note("abc123", "V2"), KEY);
  fs.set(P, v2.slice(0, v2.length - 20)); let once = false;
  o.afterWrite = (p) => { if (p === P && !once) { once = true; fs.set(P, v2.slice()); } };
  eq(await codeOf(() => s.write("Sec", KEY, note("abc123", "mine"))), "conflict", "refused: the whole version landed");
  eq(hex(fs.get(P)!), hex(v2), "and it stays whole");
}
{
  // 0.661.3: a staged copy under a key this device lacks is never staged over by a save from the backup.
  const { s, fs } = fakeStore();
  const w = await s.write("Sec", KEY, note("abc123", "V1"));
  const v1 = fs.get(P)!.slice();
  const other = await encodeSecureNote(note("abc123", "theirs"), { keyId: "zzzzzzzz", dek: new Uint8Array(32).fill(9) });
  const tmpP = P.replace(/abc123\.stashsec$/, ".abc123.stashsec.tmp");
  fs.set(bak, v1); fs.set(tmpP, other.slice()); fs.set(P, new Uint8Array(0));
  const edit = { ...note("abc123", "edit"), expectSaveId: w.prefix.saveId, expectStandIn: true };
  eq(await codeOf(() => s.write("Sec", KEY, edit)), "conflict", "refused");
  eq(hex(fs.get(tmpP)!), hex(other), "the only whole copy of that version is still there");
}
for (const step of ["read whole in between", "twice"] as const) {
  // 0.661.3: after a save that broke off with nothing readable.
  const { s, fs } = fakeStore();
  const w = await s.write("Sec", KEY, note("abc123", "V1"));
  const a = (s as any).a; const write = a.writeBinary, read = a.readBinary; let down = false;
  const edit = { ...note("abc123", "edit"), expectSaveId: w.prefix.saveId };
  const breakOff = async (touch: boolean) => {
    a.writeBinary = async (p: string, d: ArrayBuffer) => { if (p === P) { if (touch) fs.set(P, new Uint8Array(0)); down = true; } if (down) throw new Error("EIO"); return write(p, d); };
    a.readBinary = async (p: string) => { if (down) throw new Error("EIO"); return read(p); };
    assert((await codeOf(() => s.write("Sec", KEY, edit))) !== "ok", "setup: broke off");
    a.writeBinary = write; a.readBinary = read; down = false;
  };
  if (step === "twice") {
    await breakOff(true); await breakOff(true);
    eq(await codeOf(() => s.write("Sec", KEY, edit)), "ok", "the third try still repairs");
  } else {
    await breakOff(false);
    const v1 = fs.get(P)!.slice();
    assert((await s.readHeader(P, KEY)).ok, "setup: the file was never touched");
    fs.set(bak, v1); fs.set(P, new Uint8Array(0));
    eq(await codeOf(() => s.write("Sec", KEY, edit)), "conflict", "a file emptying after it read whole is another version arriving");
  }
}

// ---- 0.669.0 (review lows, secure folders phase 1) ----
const sessionOn = async (s: SecureNoteStore, fs: Map<string, Uint8Array>) => {
  const ss = new SecureSession("Sec", KEY, {
    listNotes: () => [...fs.keys()].filter((p) => p === P),
    notePath: (f: string, id: string) => s.notePath(f, id), inspect: (p: string) => s.inspect(p),
    readHeader: (p: string, k: SecureKey) => s.readHeader(p, k), read: (p: string, k: SecureKey) => s.read(p, k),
    write: (f: string, k: SecureKey, n: any) => s.write(f, k, n),
  } as unknown as SecureSessionDeps, 1 << 20);
  await ss.open(); await settle();
  return ss;
};
for (const worked of [false, true]) {
  // The file is cut short; its staged copy answers, and the repair fails or works.
  const { s, fs, o } = fakeStore();
  const { tmp } = secureNoteStagingPaths(P);
  const v1 = await encodeSecureNote(note("abc123", "V1"), KEY);
  fs.set(P, v1.slice(0, v1.length - 20)); fs.set(tmp, v1.slice());
  if (!worked) o.beforeWrite = (p) => { if (p === P) throw new Error("EACCES"); };
  const ss = await sessionOn(s, fs);
  eq([ss.header("abc123")?.title, ss.problems().map((x) => x.reason)], ["V1", worked ? [] : ["truncated"]], worked ? "repaired: no problem" : "the repair failed: the note shows, and so does its problem");
  if (!worked) { o.beforeWrite = undefined; fs.set(P, v1.slice()); await ss.fileEvent("modify", P); eq(ss.problems().length, 0, "whole again: cleared"); }
}
{
  // 0.669.5 (second review): V2 is listed, a newer version arrives cut short, the backup holds V1: no copy is shown.
  const { s, fs } = fakeStore();
  const v1 = await encodeSecureNote(note("abc123", "V1"), KEY), v2 = await encodeSecureNote(note("abc123", "V2"), KEY), v3 = await encodeSecureNote(note("abc123", "V3"), KEY);
  fs.set(P, v2);
  const ss = await sessionOn(s, fs);
  fs.set(bak, v1); fs.set(P, v3.slice(0, v3.length - 20)); await ss.fileEvent("modify", P);
  eq([ss.header("abc123")?.title, ss.problems().map((x) => [x.reason, !!x.shown])], ["V2", [["truncated", false]]], "a refused older backup isn't called shown");
}
{
  // 0.669.4 (blind review): a damaged file with its backup there from the start.
  const { s, fs } = fakeStore();
  const v1 = await encodeSecureNote(note("abc123", "V1"), KEY);
  fs.set(P, v1.slice(0, v1.length - 20)); fs.set(bak, v1.slice());
  const ss = await sessionOn(s, fs);
  const p = ss.problems();
  eq([ss.header("abc123")?.title, p.map((x) => x.reason), p[0]?.shown], ["V1", ["truncated"], true], "shown from its backup: listed as a problem when the folder opens");
  fs.set(P, v1.slice()); await ss.fileEvent("modify", P);
  eq(ss.problems().length, 0, "whole again: cleared");
}
{
  // A problem noted for the file isn't cleared by its backup answering.
  const { s, fs } = fakeStore();
  const v1 = await encodeSecureNote(note("abc123", "V1"), KEY);
  fs.set(P, v1.slice(0, v1.length - 20));
  const ss = await sessionOn(s, fs);
  eq([ss.header("abc123"), ss.problems().length], [null, 1], "setup: it can't be opened");
  fs.set(bak, v1.slice()); await ss.fileEvent("modify", P);
  eq([ss.header("abc123")?.title, ss.problems().length], ["V1", 1], "its backup arrives: shown, its file still listed as damaged");
  eq([(await ss.readBody("abc123")).ok, ss.problems().length], [true, 1], "and after opening it too");
}
for (const how of ["event", "body"] as const) {
  // Known through a stand-in first, then read whole: an empty file later is another version arriving.
  const { s, fs } = fakeStore();
  const v1 = await encodeSecureNote(note("abc123", "V1"), KEY);
  fs.set(P, new Uint8Array(0)); fs.set(bak, v1.slice());
  const ss = await sessionOn(s, fs);
  eq((ss as any).standIns.size, 1, "setup: known through the backup");
  fs.set(P, v1.slice());
  if (how === "event") await ss.fileEvent("modify", P); else await ss.readBody("abc123");
  eq((ss as any).standIns.size, 0, `read whole (${how}): no longer a stand-in`);
}
for (const left of [0, 60]) {
  // Two saves in a row break off, the first leaving a file that names ITS version: the third try still works.
  const { s, fs } = fakeStore();
  const w = await s.write("Sec", KEY, note("abc123", "V1"));
  const a = (s as any).a; const write = a.writeBinary, rename = a.rename;
  const edit = { ...note("abc123", "edit"), expectSaveId: w.prefix.saveId };
  const breakOff = async (keep: number) => {
    a.rename = async () => { throw new Error("EBUSY"); };
    let mine: Uint8Array | null = null;
    a.writeBinary = async (p: string, d: ArrayBuffer) => { if (p !== P) return write(p, d); mine ??= new Uint8Array(d.slice(0)); fs.set(P, mine.slice(0, keep < 0 ? mine.length + keep : keep)); throw new Error("EIO"); };
    assert((await codeOf(() => s.write("Sec", KEY, edit))) !== "ok", "setup: broke off");
    a.writeBinary = write; a.rename = rename;
  };
  await breakOff(-20); await breakOff(left);
  eq(await codeOf(() => s.write("Sec", KEY, edit)), "ok", `the third try goes through (${left} bytes left there)`);
  const r = await s.read(P, KEY); assert(r.ok && r.value.body === "edit", "and the edit is saved");
}
