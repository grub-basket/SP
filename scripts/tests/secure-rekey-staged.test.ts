// Run via `node scripts/tests/run.mjs`.
// Continuous review, confirming round 4 of pair (e), 0.648.13: Replace key
// (and Continue) re-sealed a cut-short note from its hidden backup even when
// the whole newest version was its staged copy (a save cut short in the first
// bytes of its write in place). The re-seal then staged over that `.tmp`, and
// the newest version was gone from everywhere. Now the staged copy that
// stands for the cut-short file (the note store's own read rule) comes first.

import { encodeSecureNote, decodeSecureNote, parseSecureFile, type SecureKey, type SecureNoteHeader } from "../../src/secure-note-format";
import { secureNoteStagingPaths, SecureNoteStore } from "../../src/secure-note-store";
import { SecureRekeyIO } from "../../src/secure-rekey-io";
import { rekeyOne } from "../../src/secure-rekey";
import { RekeyWaits } from "../../src/secure-rekey-waits";
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const K1: SecureKey = { keyId: "k1", dek: new Uint8Array(32).fill(7) };
const K2: SecureKey = { keyId: "k2", dek: new Uint8Array(32).fill(9), previous: [{ keyId: "k1", dek: new Uint8Array(32).fill(7) }] } as SecureKey;
const hdr = (id: string, title: string): SecureNoteHeader => ({ v: 1, id, parent: "__root__" as any, created: "2026-01-01T00:00:00Z", title, tags: [], links: [], attachments: [], fm: {} });
const note = (id: string, body: string) => ({ header: hdr(id, body), body });
const P = "Sec/abc123.stashsec";
const { bak, tmp } = secureNoteStagingPaths(P);
const OLD = "Sec/_old-key/k1/abc123.stashsec";
const DAMAGED = "Sec/_old-key/k1/abc123 (conflicted copy, damaged).stashsec";
/** A file that was already waited for (0.682.0). */
const READY = { unchanged: async () => true, wait: async () => {}, olderOf: async () => null, done: async () => {}, absent: async () => 0 } as unknown as RekeyWaits;
const tick = () => new Promise((r) => setTimeout(r, 0));
const hex = (u: Uint8Array | undefined) => (u ? Buffer.from(u).toString("hex") : "none");

class Killed extends Error {}
/** `o.killOn(op, path, n)` true: that step throws and so does every later one
 *  (the app is gone). `o.cutOn(path, n)` true: that write lands cut to 30
 *  bytes (`o.cutLen`) and throws (a write broken off). `o.failOn(path, n)`:
 *  that write throws and changes nothing. `n` counts that op on that path. */
function world() {
  const fs = new Map<string, Uint8Array>();
  const o: { killOn?: (op: string, p: string, n: number) => boolean; cutOn?: (p: string, n: number) => boolean; quietCutOn?: (p: string, n: number) => boolean; failOn?: (p: string, n: number) => boolean; cutLen?: number; dead?: boolean } = {};
  const seen = new Map<string, number>();
  const step = (op: string, p: string): number => { const k = `${op} ${p}`; const n = (seen.get(k) ?? 0) + 1; seen.set(k, n); if (o.dead || o.killOn?.(op, p, n)) { o.dead = true; throw new Killed("killed"); } return n; };
  const adapter: any = {
    async exists(p: string) { await tick(); return fs.has(p) || [...fs.keys()].some((k) => k.startsWith(p + "/")); },
    async stat(p: string) { await tick(); return fs.has(p) ? { type: "file", size: fs.get(p)!.length } : null; },
    async readBinary(p: string) { await tick(); step("read", p); if (!fs.has(p)) throw new Error("ENOENT"); return fs.get(p)!.slice().buffer; },
    async writeBinary(p: string, d: ArrayBuffer) {
      await tick(); const n = step("write", p);
      const u = new Uint8Array(d.slice(0));
      if (o.failOn?.(p, n)) throw new Error("write refused");
      if (o.cutOn?.(p, n)) { fs.set(p, u.slice(0, o.cutLen ?? 30)); throw new Error("write broke off"); }
      if (o.quietCutOn?.(p, n)) { fs.set(p, u.slice(0, o.cutLen ?? 30)); return; }
      fs.set(p, u);
    },
    async rename(a: string, c: string) { await tick(); step("rename", c); if (!fs.has(a)) throw new Error("ENOENT"); if (fs.has(c)) throw new Error("Destination file already exists!"); fs.set(c, fs.get(a)!); fs.delete(a); },
    async remove(p: string) { await tick(); step("remove", p); fs.delete(p); },
    async mkdir() { await tick(); },
  };
  const app = { vault: { adapter, getAbstractFileByPath: () => null, createFolder: async () => {} } } as any;
  return { fs, o, io: new SecureRekeyIO(app), app };
}
const item = { path: P, rel: "abc123.stashsec", kind: "note" as const };
const bodyAt = async (fs: Map<string, Uint8Array>, p: string, k: SecureKey): Promise<string> => {
  const b = fs.get(p);
  if (!b) return "(none)";
  const r = await decodeSecureNote(b, k, { expectedNoteId: "abc123" });
  return r.ok ? r.value.body : `(${r.reason})`;
};

const v1 = await encodeSecureNote(note("abc123", "V1 older text"), K1);
const v2 = await encodeSecureNote(note("abc123", "V2 newest text"), K1);

// ---- cut short in its first bytes: the staged V2 stands in ----
{
  const { fs, io } = world();
  fs.set(P, v2.slice(0, 10)); fs.set(tmp, v2.slice()); fs.set(bak, v1.slice());
  const res = await rekeyOne("Sec", item, K2, io, READY);
  eq(res.outcome, "restored", "a stand-in, as the store shows it: restored (the damage kept)");
  eq(await bodyAt(fs, P, K2), "V2 newest text", "the note now holds V2, sealed with the new key");
  eq(hex(fs.get(OLD)), hex(v2), "the old copy is the staged V2's own bytes");
  eq(hex(fs.get(DAMAGED)), hex(v2.slice(0, 10)), "and the cut-short file is kept next to it");
  eq([fs.has(tmp), fs.has(bak)], [false, false], "nothing is left next to the note");
}

// ---- cut short naming V2: the staged copy IS that version ----
{
  const { fs, io } = world();
  fs.set(P, v2.slice(0, v2.length - 40)); fs.set(tmp, v2.slice()); fs.set(bak, v1.slice());
  const res = await rekeyOne("Sec", item, K2, io, READY);
  eq(res.outcome, "done", "the version itself: done");
  eq(await bodyAt(fs, P, K2), "V2 newest text", "the note holds V2 on the new key");
  eq(hex(fs.get(OLD)), hex(v2), "the old copy is V2");
  eq(fs.has(DAMAGED), false, "no damaged copy (the file was only V2 cut short)");
}

// ---- the staged copy is already on the new key (a re-seal cut short): left as it is ----
{
  const { fs, io } = world();
  const v2new = await encodeSecureNote(note("abc123", "V2 newest text"), { keyId: "k2", dek: K2.dek });
  fs.set(P, v2new.slice(0, 10)); fs.set(tmp, v2new.slice()); fs.set(bak, v1.slice());
  const res = await rekeyOne("Sec", item, K2, io, READY);
  eq(res.outcome, "current", "nothing to re-seal");
  eq([hex(fs.get(P)), hex(fs.get(tmp)), hex(fs.get(bak))], [hex(v2new.slice(0, 10)), hex(v2new), hex(v1)], "and nothing is touched: the older backup never replaces it");
  eq(fs.has(OLD), false, "no old copy made");
}

// ---- controls: the backup as before ----
{
  // No staged copy.
  const { fs, io } = world();
  fs.set(P, v2.slice(0, 10)); fs.set(bak, v1.slice());
  eq((await rekeyOne("Sec", item, K2, io, READY)).outcome, "restored", "control: no staged copy: re-sealed from the backup");
  eq(await bodyAt(fs, P, K2), "V1 older text", "control: holding V1");
  eq(hex(fs.get(DAMAGED)), hex(v2.slice(0, 10)), "control: the damage kept");
}
{
  // A staged copy of ANOTHER version than the one the file names: not used.
  const { fs, io } = world();
  const v3 = await encodeSecureNote(note("abc123", "V3 arriving"), K1);
  fs.set(P, v3.slice(0, v3.length - 40)); fs.set(tmp, v2.slice()); fs.set(bak, v1.slice());
  // Confirming round 6 (e), 0.648.16: nor the backup: the file names a
  // version after it (another device's, arriving), and the store refuses a
  // save from the backup's version over it. Left for a later run.
  eq((await rekeyOne("Sec", item, K2, io, new RekeyWaits())).outcome, "changed", "control: a staged copy naming another version doesn't stand in, nor the backup over an arriving version");
  eq([hex(fs.get(P)), hex(fs.get(tmp)), hex(fs.get(bak))], [hex(v3.slice(0, v3.length - 40)), hex(v2), hex(v1)], "control: nothing written");
}
{
  // A staged copy of another note: not used.
  const { fs, io } = world();
  const other = await encodeSecureNote(note("zzz999", "another note"), K1);
  fs.set(P, v2.slice(0, 10)); fs.set(tmp, other.slice()); fs.set(bak, v1.slice());
  eq((await rekeyOne("Sec", item, K2, io, READY)).outcome, "restored", "control: another note's staged copy doesn't stand in");
  eq(await bodyAt(fs, P, K2), "V1 older text", "control: from the backup");
}
{
  // A whole file: the staged copy (a stale leftover) plays no part.
  const { fs, io } = world();
  fs.set(P, v1.slice()); fs.set(tmp, v2.slice());
  eq((await rekeyOne("Sec", item, K2, io, READY)).outcome, "done", "control: a whole file is re-sealed from itself");
  eq(await bodyAt(fs, P, K2), "V1 older text", "control: holding its own text");
  assert(!fs.has(DAMAGED), "control: no damaged copy");
}

// ======== Confirming round 5 (e), 0.648.15 ========
// Re-sealing straight from the staged copy staged the new bytes over that
// `.tmp`: killed after that, the store showed the older backup; a write in
// place that broke off (old bytes put back) removed the `.tmp`. Now the staged
// copy is put in place first and the whole file is re-sealed like any other.
const storeBody = async (fs: Map<string, Uint8Array>): Promise<string> => {
  const w = world(); for (const [k, v] of fs) w.fs.set(k, v);
  const r = await new SecureNoteStore(w.app).read(P, K2);
  return r.ok ? r.value.body : `(${r.reason})`;
};
const startCutNamingV2 = (fs: Map<string, Uint8Array>) => { fs.set(P, v2.slice(0, v2.length - 40)); fs.set(tmp, v2.slice()); fs.set(bak, v1.slice()); };
const startCutFirstBytes = (fs: Map<string, Uint8Array>) => { fs.set(P, v2.slice(0, 10)); fs.set(tmp, v2.slice()); fs.set(bak, v1.slice()); };
for (const [label, start] of [["cut naming V2", startCutNamingV2], ["cut in the first bytes", startCutFirstBytes]] as const) {
  // Killed at each step that writes or renames, then Continue.
  const killPoints: Array<[string, (op: string, p: string, n: number) => boolean]> = [
    ["the staged copy put in place", (op, p) => op === "write" && p === P],
    ["the old copy kept", (op, p) => op === "write" && p === OLD],
    ["the re-seal staged", (op, p, n) => op === "write" && p === tmp],
    ["the backup written", (op, p) => op === "write" && p === bak],
    ["the rename onto the note", (op, p) => op === "rename" && p === P],
    ["the re-seal written in place", (op, p, n) => op === "write" && p === P && n === 2],
    ["the staging removed", (op, p) => op === "remove" && p === tmp],
  ];
  for (const [at, killOn] of killPoints) {
    const { fs, o, io } = world();
    start(fs);
    o.killOn = killOn;
    await rekeyOne("Sec", item, K2, io, READY);
    eq(await storeBody(fs), "V2 newest text", `${label}, killed at ${at}: the store still shows V2`);
    const w2 = world(); for (const [k, v] of fs) w2.fs.set(k, v);
    const res2 = await rekeyOne("Sec", item, K2, w2.io, READY);
    assert(["done", "restored", "current"].includes(res2.outcome), `${label}, killed at ${at}: Continue finishes (${res2.outcome})`);
    eq(await storeBody(w2.fs), "V2 newest text", `${label}, killed at ${at}: after Continue the note is V2`);
  }
  // The staged copy's write in place breaks off: nothing lost, tried again.
  {
    const { fs, o, io } = world();
    start(fs);
    o.cutOn = (p, n) => p === P && n === 1;
    const res = await rekeyOne("Sec", item, K2, io, READY);
    eq(res.outcome, "failed", `${label}: putting the staged copy in place broke off: failed, tried again later`);
    eq(hex(fs.get(tmp)), hex(v2), `${label}: the staged V2 untouched`);
    eq(await storeBody(fs), "V2 newest text", `${label}: the store still shows V2`);
    const res2 = await rekeyOne("Sec", item, K2, io, READY);
    assert(res2.outcome === "done" || res2.outcome === "restored", `${label}: the next run finishes`);
    eq(await bodyAt(fs, P, K2), "V2 newest text", `${label}: then the note is V2 on the new key`);
  }
  // The staged copy's write lands cut short without an error: caught by its read-back.
  {
    const { fs, o, io } = world();
    start(fs);
    o.quietCutOn = (p, n) => p === P && n === 1;
    const res = await rekeyOne("Sec", item, K2, io, READY);
    eq(res.outcome, "failed", `${label}: the staged copy landing cut short unnoticed by the write: failed (its read-back)`);
    eq(hex(fs.get(tmp)), hex(v2), `${label}: the staged V2 still untouched`);
  }
  // The re-seal's write in place breaks off and the old bytes go back (the reviewer's case).
  {
    const { fs, o, io } = world();
    start(fs);
    o.cutOn = (p, n) => p === P && n === 2;
    const res = await rekeyOne("Sec", item, K2, io, READY);
    eq(res.outcome, "failed", `${label}: the re-seal's write broke off: failed`);
    eq(await bodyAt(fs, P, K1), "V2 newest text", `${label}: the note is V2 whole, still on the old key`);
    eq(await storeBody(fs), "V2 newest text", `${label}: the store shows V2`);
    const res2 = await rekeyOne("Sec", item, K2, io, READY);
    eq(res2.outcome, "done", `${label}: the next run re-seals the whole V2: done`);
    eq(await bodyAt(fs, P, K2), "V2 newest text", `${label}: V2 on the new key`);
    eq([fs.has(tmp), fs.has(bak)], [false, false], `${label}: nothing left`);
  }
}
{
  // Another device's version lands between the read and putting the staged copy in place.
  const { fs, io } = world();
  startCutNamingV2(fs);
  const v3 = await encodeSecureNote(note("abc123", "V3 from another device"), K1);
  const realRead = io.read.bind(io);
  let swapped = false;
  (io as any).read = async (p: string) => { const r = await realRead(p); if (p === tmp && !swapped) { swapped = true; fs.set(P, v3.slice()); } return r; };
  const res = await rekeyOne("Sec", item, K2, io, READY);
  eq(res.outcome, "changed", "a version landing before the staged copy goes in: changed, nothing written over it");
  eq(hex(fs.get(P)), hex(v3), "their V3 stays");
}

// ---- Confirming round 6 (e), 0.648.16: never the backup's older version
// over one still arriving. A note cut short that names a version its backup
// doesn't is another device's, most likely still arriving by sync: the store
// refuses a save from the backup over it, and Replace key now leaves it too.
// Its own re-seal that broke off (the old bytes not put back) is not. ----
const saveIdOf = (u: Uint8Array | undefined): string | null => {
  if (!u) return null;
  const q = parseSecureFile(u);
  return q.ok ? q.value.prefix.saveId : (q.prefix?.saveId ?? null);
};
{
  // The reviewer's case: V2 arriving cut short, a backup of V1 next to it.
  const { fs, io, app } = world();
  const cut = v2.slice(0, v2.length - 40);
  fs.set(P, cut); fs.set(bak, v1.slice());
  const res = await rekeyOne("Sec", item, K2, io, new RekeyWaits());
  eq(res.outcome, "changed", "arriving: changed (left for a later run), not restored from the older backup");
  eq([hex(fs.get(P)), hex(fs.get(bak))], [hex(cut), hex(v1)], "arriving: nothing written over it, the backup untouched");
  eq([hex(fs.get("Sec/_old-key/k1/abc123 (conflicted copy).stashsec")), fs.has(DAMAGED), fs.has(tmp)], [hex(v1), false, false], "arriving: the older copy kept safe, no damaged copy, nothing staged");
  // The store says the same about this disk state.
  const v1id = saveIdOf(v1)!;
  let code = "ok";
  try { await new SecureNoteStore(app).write("Sec", K2, { ...note("abc123", "an edit of V1"), expectSaveId: v1id }); } catch (e) { code = (e as any).code ?? "err"; }
  eq(code, "conflict", "arriving: the store refuses a save from V1 over it too");
  // V2 lands whole: the next run re-seals V2.
  fs.set(P, v2.slice());
  const res2 = await rekeyOne("Sec", item, K2, io, READY);
  eq(res2.outcome, "done", "arrived whole: done");
  eq(await bodyAt(fs, P, K2), "V2 newest text", "arrived whole: V2 on the new key");
}
{
  // A backup naming the very version the file names is a whole copy of it.
  const { fs, io } = world();
  fs.set(P, v2.slice(0, v2.length - 40)); fs.set(bak, v2.slice());
  const res = await rekeyOne("Sec", item, K2, io, READY);
  eq(res.outcome, "restored", "a backup of that same version: re-sealed from it");
  eq(await bodyAt(fs, P, K2), "V2 newest text", "the same version: V2 on the new key");
}
{
  // Cut before naming any version: the backup as before (a no-version file is the Known case).
  const { fs, io } = world();
  fs.set(P, v2.slice(0, 10)); fs.set(bak, v1.slice());
  eq((await rekeyOne("Sec", item, K2, io, READY)).outcome, "restored", "no version named: from the backup as before");
}
{
  // This run's own re-seal: the write in place breaks off naming the new
  // bytes' save id, and putting the old bytes back fails too.
  const { fs, o, io, app } = world();
  fs.set(P, v1.slice());
  o.cutLen = v1.length - 40;
  o.cutOn = (p, n) => p === P && n === 1;
  o.failOn = (p, n) => p === P && n === 2;
  const res = await rekeyOne("Sec", item, K2, io, READY);
  eq(res.outcome, "failed", "own re-seal broken off, not put back: failed");
  const named = saveIdOf(fs.get(P));
  assert(named !== null && named !== saveIdOf(v1), "own re-seal: the file is cut short naming the new bytes' save id");
  eq([fs.has(tmp), hex(fs.get(bak))], [false, hex(v1)], "own re-seal: nothing staged, the backup is V1");
  const left = fs.get(P)!.slice();
  // After a restart (a new SecureRekeyIO) it's indistinguishable from an
  // arriving version: left (the Known case; saving the note over it heals it).
  const fresh = new SecureRekeyIO(app);
  eq((await rekeyOne("Sec", item, K2, fresh, new RekeyWaits())).outcome, "changed", "own re-seal after a restart: left, as arriving");
  eq(hex(fs.get(P)), hex(left), "own re-seal after a restart: nothing written");
  // In this run it's ours: re-sealed from the backup (the same text).
  o.cutOn = undefined; o.failOn = undefined;
  const res2 = await rekeyOne("Sec", item, K2, io, READY);
  eq(res2.outcome, "done", "own re-seal this run: re-sealed from the backup");
  eq(await bodyAt(fs, P, K2), "V1 older text", "own re-seal this run: V1's text on the new key");
  eq(fs.has(bak), false, "own re-seal this run: nothing left");
}
{
  // Another device's version cut short at the same path doesn't ride on our record.
  const { fs, o, io } = world();
  fs.set(P, v1.slice());
  o.cutLen = v1.length - 40;
  o.cutOn = (p, n) => p === P && n === 1;
  o.failOn = (p, n) => p === P && n === 2;
  await rekeyOne("Sec", item, K2, io, READY);
  o.cutOn = undefined; o.failOn = undefined;
  const theirs = await encodeSecureNote(note("abc123", "V3 from another device"), K2);
  const cut3 = theirs.slice(0, theirs.length - 40);
  fs.set(P, cut3);
  eq((await rekeyOne("Sec", item, K2, io, new RekeyWaits())).outcome, "changed", "a different version arriving after our broken-off write: left");
  eq(hex(fs.get(P)), hex(cut3), "theirs not written over");
}


// ---- 0.661.1 (review lows, batch A6) ----
{
  // The staged copy that stands in is sealed with a key this device lacks: kept.
  const { fs, io } = world();
  const v3 = await encodeSecureNote(note("abc123", "V3, another device's key"), { keyId: "k3", dek: new Uint8Array(32).fill(4) });
  fs.set(P, v3.slice(0, 10)); fs.set(tmp, v3.slice()); fs.set(bak, v1.slice());
  eq((await rekeyOne("Sec", item, K2, io, READY)).outcome, "other-key", "left for the other key");
  eq([hex(fs.get(P)), hex(fs.get(tmp)), hex(fs.get(bak))], [hex(v3.slice(0, 10)), hex(v3), hex(v1)], "nothing is touched");
}
{
  // A newer version being written over the old one without emptying it first.
  const { fs, io } = world();
  const half = new Uint8Array(v2.length + 9); half.set(v2);
  fs.set(P, half.slice()); fs.set(bak, v1.slice());
  eq((await rekeyOne("Sec", item, K2, io, new RekeyWaits())).outcome, "changed", "half-rewritten: still arriving, not restored from the backup");
  eq(hex(fs.get(P)), hex(half), "and left alone");
}
for (const what of ["another version lands", "the note is deleted"] as const) {
  const { fs, io, app } = world();
  fs.set(P, v1.slice());
  const a = app.vault.adapter; const write = a.writeBinary;
  a.writeBinary = async (p: string, d: ArrayBuffer) => { await write(p, d); if (p === bak) { if (what === "the note is deleted") fs.delete(P); else fs.set(P, v2.slice()); } };
  eq((await rekeyOne("Sec", item, K2, io, READY)).outcome, "failed", `${what} during the staging: left for the next run`);
  eq(hex(fs.get(P)), what === "the note is deleted" ? "none" : hex(v2), `${what}: what's there now stays`);
  eq([fs.has(tmp), fs.has(bak), hex(fs.get(OLD))], [false, false, hex(v1)], `${what}: nothing left next to it; the old copy is kept`);
}
for (const when of ["during the staging", "right after the write"] as const) {
  // 0.661.2: only the beginning of another version has landed.
  const { fs, io, app } = world();
  fs.set(P, v1.slice());
  const part = v2.slice(0, v2.length - 20);
  const a = app.vault.adapter; const write = a.writeBinary; let once = false;
  a.writeBinary = async (p: string, d: ArrayBuffer) => { await write(p, d); if (!once && p === (when === "during the staging" ? bak : P)) { once = true; fs.set(P, part.slice()); } };
  eq((await rekeyOne("Sec", item, K2, io, READY)).outcome, "failed", `half a version ${when}: left for the next run`);
  eq([hex(fs.get(P)), hex(fs.get(bak))], [hex(part), hex(v1)], `${when}: it's left to finish, and the backup stays for reads`);
}
{
  // 0.661.2: the staged copy is in a newer format.
  const { fs, io } = world();
  const newer = v2.slice(); newer[8] = 2;
  fs.set(P, v2.slice(0, 5)); fs.set(tmp, newer.slice()); fs.set(bak, v1.slice());
  eq((await rekeyOne("Sec", item, K2, io, READY)).outcome, "damaged", "left as it is");
  eq([hex(fs.get(tmp)), hex(fs.get(P))], [hex(newer), hex(v2.slice(0, 5))], "the newer copy is not staged over");
}
{
  // 0.661.3: re-sealed from the backup; the rest of the very version the file was cut from lands after our write.
  const { fs, io, app } = world();
  fs.set(P, v1.slice(0, v1.length - 20)); fs.set(bak, v1.slice());
  const a = app.vault.adapter; const write = a.writeBinary; let once = false;
  a.writeBinary = async (p: string, d: ArrayBuffer) => { await write(p, d); if (!once && p === P) { once = true; fs.set(P, v1.slice()); } };
  eq((await rekeyOne("Sec", item, K2, io, READY)).outcome, "failed", "left for the next run");
  eq(hex(fs.get(P)), hex(v1), "the whole version stays");
}
{
  // 0.661.3: a backup under the replaced key, next to a note already on the current one.
  const { fs, io } = world();
  fs.set(P, (await encodeSecureNote(note("abc123", "V3"), { keyId: K2.keyId, dek: K2.dek })).slice()); fs.set(bak, v1.slice());
  eq((await rekeyOne("Sec", item, K2, io, READY)).outcome, "current", "nothing to re-seal");
  eq([fs.has(bak), hex(fs.get(OLD))], [false, hex(v1)], "the backup joined the old copies");
}
