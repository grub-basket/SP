// Run via `node scripts/tests/run.mjs`.
// 0.682.0 (RL-6): Replace key finds a file empty, cut short or half rewritten.
// It waits one round before it puts this device's older copy back, and never
// drops either version (src/secure-rekey-waits.ts, secure-conflict-note.ts).
import { encodeSecureNote, decodeSecureNote, parseSecureFile, type SecureKey, type SecureNoteHeader } from "../../src/secure-note-format";
import { encodeSecureFile, type SecureFileInfo } from "../../src/secure-file-format";
import { secureNoteStagingPaths } from "../../src/secure-note-store";
import { SecureRekeyIO } from "../../src/secure-rekey-io";
import { rekeyOne, runRekey, rekeyLeft, rekeyBackupPath } from "../../src/secure-rekey";
import { RekeyWaits, REKEY_WAIT_MS } from "../../src/secure-rekey-waits";
import { conflictCopyBody, conflictCopyId } from "../../src/secure-conflict-note";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
const hex = (u: Uint8Array | undefined) => (u ? Buffer.from(u).toString("hex") : "none");

const K1: SecureKey = { keyId: "k1", dek: new Uint8Array(32).fill(7) };
const K2: SecureKey = { keyId: "k2", dek: new Uint8Array(32).fill(9), previous: [{ keyId: "k1", dek: new Uint8Array(32).fill(7) }] } as SecureKey;
const hdr = (title: string): SecureNoteHeader => ({ v: 1, id: "abc123", parent: "par111" as any, position: 3, created: "2026-01-01T00:00:00Z", title, tags: ["task"], links: [], attachments: [], fm: { due: "2026-12-20" } });
const seal = (body: string, key: SecureKey = K1) => encodeSecureNote({ header: hdr(body), body }, key);
const P = "Sec/abc123.stashsec";
const { bak, tmp } = secureNoteStagingPaths(P);
const OLD = "Sec/_old-key/k1/abc123.stashsec";
const KEPT = "Sec/_old-key/k1/abc123 (conflicted copy).stashsec";
const DAMAGED = "Sec/_old-key/k1/abc123 (conflicted copy, damaged).stashsec";
const item = { path: P, rel: "abc123.stashsec", kind: "note" as const };

function world() {
  const fs = new Map<string, Uint8Array>();
  const adapter = {
    async exists(p: string) { return fs.has(p) || [...fs.keys()].some((k) => k.startsWith(`${p}/`)); },
    async readBinary(p: string) { if (!fs.has(p)) throw new Error("ENOENT"); return fs.get(p)!.slice().buffer; },
    async writeBinary(p: string, d: ArrayBuffer) { fs.set(p, new Uint8Array(d.slice(0))); },
    async rename(a: string, c: string) { if (fs.has(c)) throw new Error("exists"); fs.set(c, fs.get(a)!); fs.delete(a); },
    async remove(p: string) { fs.delete(p); },
  };
  const clock = { t: 1_000_000 };
  return { fs, clock, io: new SecureRekeyIO({ vault: { adapter, createFolder: async () => {} } } as any), waits: (saved?: unknown) => new RekeyWaits(saved, () => clock.t) };
}
const bodyAt = async (b: Uint8Array | undefined, id = "abc123"): Promise<string> => {
  if (!b) return "(none)";
  const r = await decodeSecureNote(b, K2, { expectedNoteId: id });
  return r.ok ? r.value.body : `(${r.reason})`;
};
const notes = (fs: Map<string, Uint8Array>) => [...fs.keys()].filter((p) => /^Sec\/[^./][^/]*\.stashsec$/.test(p));

const v1 = await seal("V1 older"), v2 = await seal("V2 newer");
const half = v2.slice(); half.set(v1.subarray(v1.length - 12), v2.length - 12);   // same length, another version's tail
const FOUND: Array<[string, Uint8Array]> = [["empty", new Uint8Array(0)], ["cut before it names a version", v2.slice(0, 10)], ["cut short naming a newer version", v2.slice(0, v2.length - 30)], ["half rewritten at the same length", half]];

for (const [label, found] of FOUND) {
  // Round 1: left. Too soon: left. A round later and unchanged: put back.
  const { fs, io, clock, waits } = world();
  fs.set(P, found.slice()); fs.set(bak, v1.slice());
  const w = waits();
  const a = await runRekey("Sec", [item], K2, io, w);
  eq([a.counts.changed, a.arriving, rekeyLeft(a)], [1, 1, 1], `${label}: the first round waits`);
  eq([hex(fs.get(P)), hex(fs.get(KEPT)), fs.has(DAMAGED)], [hex(found), hex(v1), false], `${label}: the file is left, the older copy kept safe`);
  clock.t += REKEY_WAIT_MS - 1;
  eq((await rekeyOne("Sec", item, K2, io, w)).outcome, "changed", `${label}: pressed again too soon: still waits`);
  clock.t += 1;
  // The record survives a restart.
  const again = waits(JSON.parse(JSON.stringify(w.record())));
  const b = await runRekey("Sec", [item], K2, io, again);
  eq([b.counts.restored, b.arriving, rekeyLeft(b)], [1, 0, 0], `${label}: unchanged a round later: the older copy is back`);
  eq(await bodyAt(fs.get(P)), "V1 older", `${label}: with its text, on the new key`);
  eq(hex(fs.get(DAMAGED)), found.length ? hex(found) : "none", `${label}: what was there is kept (unless it was empty)`);
  eq([again.record(), fs.has(bak), fs.has(KEPT), hex(fs.get(OLD))], [null, false, false, hex(v1)], `${label}: nothing is waiting any more, no warning left`);
}

{
  // It went on arriving: the wait starts over, then the whole version is there.
  const { fs, io, clock, waits } = world();
  fs.set(P, v2.slice(0, 10)); fs.set(bak, v1.slice());
  const w = waits();
  await rekeyOne("Sec", item, K2, io, w);
  clock.t += REKEY_WAIT_MS; fs.set(P, v2.slice(0, 60));
  eq((await rekeyOne("Sec", item, K2, io, w)).outcome, "changed", "more of it arrived: waits again");
  clock.t += REKEY_WAIT_MS; fs.set(P, v2.slice());
  fs.delete(bak);                                    // opened meanwhile: the store dropped the backup
  const r = await runRekey("Sec", [item], K2, io, w);
  eq([r.counts.done, r.copies], [1, 1], "arrived whole: re-sealed, and the older version became a note");
  eq(await bodyAt(fs.get(P)), "V2 newer", "the note is the newer version");
  const id = await conflictCopyId((parseSecureFile(v1) as any).value.prefix.saveId);
  eq(notes(fs).sort(), [P, `Sec/${id}.stashsec`].sort(), "one copy next to it");
  const c = await decodeSecureNote(fs.get(`Sec/${id}.stashsec`)!, { keyId: "k2", dek: K2.dek }, { expectedNoteId: id });
  assert(c.ok && /^V1 older \(conflicted copy \d{4}-\d{2}-\d{2}\)$/.test(c.value.body), "with the older text, marked");
  assert(c.ok && c.value.header.title === c.value.body && c.value.header.parent === "par111" && c.value.header.position === 3 && c.value.header.fm.due === "2026-12-20", "in the same place, with its properties");
  eq((await runRekey("Sec", [item], K2, io, w)).copies, 0, "another run makes no second copy");
}
{
  // The version that arrived is already on the new key, or says the same.
  const { fs, io, waits } = world();
  fs.set(P, new Uint8Array(0)); fs.set(bak, v1.slice());
  const w = waits();
  await rekeyOne("Sec", item, K2, io, w);
  fs.set(P, (await seal("V2 newer", K2)).slice());
  const r = await rekeyOne("Sec", item, K2, io, w);
  eq([r.outcome, r.copied, notes(fs).length], ["current", true, 2], "arrived on the new key: the older one is kept too");
  const s = world();
  s.fs.set(P, new Uint8Array(0)); s.fs.set(bak, v1.slice());
  const w2 = s.waits();
  await rekeyOne("Sec", item, K2, s.io, w2);
  s.fs.set(P, (await seal("V1 older")).slice());
  eq([(await rekeyOne("Sec", item, K2, s.io, w2)).copied, notes(s.fs).length, w2.record()], [false, 1, null], "the same text arrived: no copy");
}
{
  // A trashed note: no new note in the folder; the old copy has it.
  const { fs, io, waits } = world();
  const t = { path: "Sec/_trash/abc123.stashsec", rel: "_trash/abc123.stashsec", kind: "note" as const };
  fs.set(t.path, new Uint8Array(0)); fs.set(rekeyBackupPath(t.path), v1.slice());
  const w = waits();
  await rekeyOne("Sec", t, K2, io, w);
  fs.set(t.path, v2.slice());
  eq([(await rekeyOne("Sec", t, K2, io, w)).copied, notes(fs).length, hex(fs.get("Sec/_old-key/k1/_trash/abc123 (conflicted copy).stashsec"))], [false, 0, hex(v1)], "a trashed note's older version stays in the old copy");
}
{
  // A staged copy of a third version next to it isn't staged over unkept.
  const { fs, io, clock, waits } = world();
  const v3 = await seal("V3 arriving");
  fs.set(P, v3.slice(0, v3.length - 30)); fs.set(tmp, v2.slice()); fs.set(bak, v1.slice());
  const w = waits();
  await rekeyOne("Sec", item, K2, io, w); clock.t += REKEY_WAIT_MS;
  eq((await rekeyOne("Sec", item, K2, io, w)).outcome, "restored", "a round later: put back");
  eq(hex(fs.get("Sec/_old-key/k1/abc123 (conflicted copy)~2.stashsec")), hex(v2), "and the version staged next to it is kept");
}
{
  // A staged stand-in waits too; a file that names the backup's own version doesn't.
  const { fs, io, waits } = world();
  fs.set(P, v2.slice(0, 10)); fs.set(tmp, v2.slice()); fs.set(bak, v1.slice());
  eq([(await rekeyOne("Sec", item, K2, io, waits())).outcome, hex(fs.get(P)), hex(fs.get(tmp)), hex(fs.get(KEPT))], ["changed", hex(v2.slice(0, 10)), hex(v2), hex(v2)], "the staged copy waits a round, kept safe");
  const s = world();
  const rot = v1.slice(); rot[rot.length - 3] ^= 1;
  s.fs.set(P, rot); s.fs.set(bak, v1.slice());
  eq((await rekeyOne("Sec", item, K2, s.io, s.waits())).outcome, "restored", "damage to the very version the backup holds: repaired at once");
}
{
  // An attached file.
  const { fs, io, clock, waits } = world();
  const id = "a".repeat(32), path = `Sec/_attachments/${id}.stashatt`, data = new Uint8Array([1, 2, 3]);
  const info: SecureFileInfo = { v: 1, id, name: "f.bin", type: "application/octet-stream", size: 3, created: "2026-12-02T00:00:00Z" };
  const good = await encodeSecureFile(info, data, K1), it = { path, rel: `_attachments/${id}.stashatt`, kind: "file" as const };
  fs.set(path, good.slice(0, 20)); fs.set(rekeyBackupPath(path), good.slice());
  const w = waits();
  eq((await rekeyOne("Sec", it, K2, io, w)).outcome, "changed", "an attached file waits too");
  clock.t += REKEY_WAIT_MS;
  eq((await rekeyOne("Sec", it, K2, io, w)).outcome, "restored", "and is put back a round later");
}
{
  // The record: a clock set back waits again; junk is ignored; nothing names a note.
  const { clock, waits } = world();
  const w = waits(); await w.wait("abc123.stashsec", v1, "_old-key/k1/abc123.stashsec");
  clock.t -= 10 * REKEY_WAIT_MS;
  eq(await w.unchanged("abc123.stashsec", v1), false, "a clock set back: not yet");
  await w.wait("abc123.stashsec", v1, "_old-key/k1/abc123.stashsec");
  clock.t += REKEY_WAIT_MS;
  eq(await w.unchanged("abc123.stashsec", v1), true, "and it doesn't wait for ever");
  for (const junk of [null, 3, [], { a: null, b: { print: 1 } }]) eq(waits(junk).record(), null, "junk record ignored");
}

const D = "2026-12-16", M = `(conflicted copy ${D})`;
for (const [body, want] of [
  ["Shopping\n- milk", `Shopping ${M}\n- milk`], ["\n# Title  \nx", `\n# Title ${M}\nx`], ["- [ ] call", `- [ ] call ${M}`], ["", M], ["a\r\nb", `a ${M}\r\nb`],
  ["```js\nx\n```", `${M}\n\n\`\`\`js\nx\n\`\`\``], ["| a |\n|---|", `${M}\n\n| a |\n|---|`], ["---\nx", `${M}\n\n---\nx`], ["![[pic.png]]", `${M}\n\n![[pic.png]]`],
] as const) eq(conflictCopyBody(body, D), want, `marked: ${JSON.stringify(body)}`);

// 0.682.1: the blind review of 0.682.0.
const KEPT2 = "Sec/_old-key/k1/abc123 (conflicted copy)~2.stashsec";
{
  // A third version staged next to the note, then the newest arrives whole.
  const { fs, io, waits } = world();
  const v3 = await seal("V3 newest");
  fs.set(P, v3.slice(0, v3.length - 30)); fs.set(tmp, v2.slice()); fs.set(bak, v1.slice());
  const w = waits();
  await runRekey("Sec", [item], K2, io, w);
  eq(hex(fs.get(KEPT2)), hex(v2), "the staged version is kept when the wait starts");
  fs.set(P, v3.slice());
  const r = await runRekey("Sec", [item], K2, io, w);
  eq([await bodyAt(fs.get(P)), r.copies, hex(fs.get(KEPT2)), hex(fs.get(KEPT)) === hex(v1)], ["V3 newest", 1, hex(v2), false], "all three versions are there");
}
{
  // A staged version next to a whole note (no wait at all) is kept too; one that says the same isn't.
  const { fs, io, waits } = world();
  fs.set(P, v1.slice()); fs.set(tmp, v2.slice());
  await rekeyOne("Sec", item, K2, io, waits());
  eq(hex(fs.get(KEPT)), hex(v2), "a staged version of a whole note is kept");
  const s = world();
  s.fs.set(P, v1.slice()); s.fs.set(tmp, (await seal("V1 older")).slice());
  await rekeyOne("Sec", item, K2, s.io, s.waits());
  eq(s.fs.has(KEPT), false, "one that says the same isn't");
}
{
  // A trashed note's older version is marked, so removing the old copy warns.
  const { fs, io, waits } = world();
  const t = { path: "Sec/_trash/abc123.stashsec", rel: "_trash/abc123.stashsec", kind: "note" as const };
  fs.set(t.path, new Uint8Array(0)); fs.set(rekeyBackupPath(t.path), v1.slice());
  const w = waits();
  await runRekey("Sec", [t], K2, io, w); fs.set(t.path, v2.slice()); await runRekey("Sec", [t], K2, io, w);
  eq([hex(fs.get("Sec/_old-key/k1/_trash/abc123 (conflicted copy).stashsec")), w.record()], [hex(v1), null], "a trashed note's older version is marked");
}
{
  // Not there during a run (sync deletes, then creates): still waited for.
  const { fs, io, clock, waits } = world();
  fs.set(P, new Uint8Array(0)); fs.set(bak, v1.slice());
  const w = waits();
  await runRekey("Sec", [item], K2, io, w);
  fs.delete(P);
  const a = await runRekey("Sec", [], K2, io, w);
  eq([a.missing, rekeyLeft(a), w.record() !== null], [1, 1, true], "a file that's away just now isn't finished");
  fs.set(P, v2.slice());
  const b = await runRekey("Sec", [item], K2, io, w);
  eq([b.copies, rekeyLeft(b), w.record()], [1, 0, null], "back with the newer version: both kept");
  // Really deleted: given up after a round, the older version marked.
  const s = world();
  s.fs.set(P, new Uint8Array(0)); s.fs.set(bak, v1.slice());
  const w2 = s.waits();
  await runRekey("Sec", [item], K2, s.io, w2); s.fs.delete(P);
  await runRekey("Sec", [], K2, s.io, w2); s.clock.t += REKEY_WAIT_MS;
  eq([rekeyLeft(await runRekey("Sec", [], K2, s.io, w2)), w2.record(), hex(s.fs.get(KEPT))], [0, null, hex(v1)], "deleted elsewhere: finished, the older version marked");
}
{
  // Full length, on the new key, its end not written yet: not "current".
  const { fs, io, clock, waits } = world();
  const v2n = await seal("V2 newer", K2), part = v2n.slice(); part.fill(0, v2n.length - 12);
  fs.set(P, v2n.slice(0, 60)); fs.set(bak, v1.slice());
  const w = waits();
  await runRekey("Sec", [item], K2, io, w);
  clock.t += REKEY_WAIT_MS; fs.set(P, part); fs.delete(bak);
  const r = await runRekey("Sec", [item], K2, io, w);
  eq([r.counts.current, r.arriving, rekeyLeft(r)], [0, 1, 1], "it doesn't open: still waited for");
  fs.set(P, v2n.slice());
  const b = await runRekey("Sec", [item], K2, io, w);
  eq([b.counts.current, b.copies, rekeyLeft(b)], [1, 1, 0], "then whole: both kept");
  // Never completed, and the backup is gone: the older copy kept at the start goes back.
  const s = world();
  s.fs.set(P, part.slice()); s.fs.set(OLD, v1.slice());
  const w2 = s.waits(); await w2.wait(item.rel, part, "_old-key/k1/abc123.stashsec"); s.clock.t += REKEY_WAIT_MS;
  eq([(await rekeyOne("Sec", item, K2, s.io, w2)).outcome, await bodyAt(s.fs.get(P)), hex(s.fs.get(DAMAGED))], ["restored", "V1 older", hex(part)], "never completed: the older copy is back, what was there kept");
}
{
  // A conflict copy cut short by a crash is written again.
  const { fs, io, waits } = world();
  fs.set(P, new Uint8Array(0)); fs.set(bak, v1.slice());
  const w = waits();
  await rekeyOne("Sec", item, K2, io, w);
  const id = await conflictCopyId((parseSecureFile(v1) as any).value.prefix.saveId), C = `Sec/${id}.stashsec`;
  fs.set(C, v1.slice(0, 40)); fs.set(P, v2.slice());
  await rekeyOne("Sec", item, K2, io, w);
  assert((await bodyAt(fs.get(C), id)).startsWith("V1 older (conflicted copy"), "a half-written conflict copy is completed");
}

{
  // 0.682.2 (second review). Marked and recorded the moment the wait starts.
  const { fs, io, waits } = world();
  fs.set(P, new Uint8Array(0)); fs.set(bak, v1.slice());
  const w = waits();
  let saved: unknown = null;
  w.onWait = () => { saved = w.record(); };
  await rekeyOne("Sec", item, K2, io, w);
  eq([hex(fs.get(KEPT)), saved !== null], [hex(v1), true], "marked and saved before the run ends");
  // The old copy removed meanwhile: the backup next to the note still has it.
  fs.delete(KEPT); fs.set(P, v2.slice());
  const r = await runRekey("Sec", [item], K2, io, w);
  eq([r.copies, notes(fs).length], [1, 2], "the old copy removed meanwhile: both versions are there");
}
{
  // The record lost (the app was killed): the marked copy still warns.
  const { fs, io, waits } = world();
  fs.set(P, new Uint8Array(0)); fs.set(bak, v1.slice());
  await rekeyOne("Sec", item, K2, io, waits()); fs.set(P, v2.slice());
  await runRekey("Sec", [item], K2, io, waits());
  eq(hex(fs.get(KEPT)), hex(v1), "the record lost: the older version is still marked");
}
{
  // Answered from the staged newer version: the older one stays marked.
  const { fs, io, clock, waits } = world();
  fs.set(P, new Uint8Array(0)); fs.set(bak, v1.slice());
  const w = waits();
  await rekeyOne("Sec", item, K2, io, w);
  fs.set(tmp, v2.slice()); fs.set(P, v2.slice(0, v2.length - 30)); clock.t += REKEY_WAIT_MS;
  await runRekey("Sec", [item], K2, io, w);
  eq([await bodyAt(fs.get(P)), hex(fs.get(KEPT)), w.record()], ["V2 newer", hex(v1), null], "repaired from the staged version: the older one stays marked");
}
{
  // 0.682.3 (third review). The old copy removed meanwhile: an attached file's and
  // a trashed note's older version go back into it, marked, whichever key the
  // version that arrived was sealed with.
  const id = "b".repeat(32);
  const info = (n: number): SecureFileInfo => ({ v: 1, id, name: "f.bin", type: "application/octet-stream", size: n, created: "2026-12-02T00:00:00Z" });
  for (const now of [K1, K2]) for (const kind of ["file", "trash"] as const) {
    const it = kind === "file" ? { path: `Sec/_attachments/${id}.stashatt`, rel: `_attachments/${id}.stashatt`, kind: "file" as const } : { path: "Sec/_trash/abc123.stashsec", rel: "_trash/abc123.stashsec", kind: "note" as const };
    const a = kind === "file" ? await encodeSecureFile(info(1), new Uint8Array([1]), K1) : v1;
    const b = kind === "file" ? await encodeSecureFile(info(2), new Uint8Array([2, 2]), now) : await seal("V2 newer", now);
    const { fs, io, waits } = world();
    fs.set(it.path, new Uint8Array(0)); fs.set(rekeyBackupPath(it.path), a.slice());
    const w = waits();
    await rekeyOne("Sec", it, K2, io, w);
    for (const p of [...fs.keys()]) if (p.startsWith("Sec/_old-key/")) fs.delete(p);
    fs.set(it.path, b.slice());
    await runRekey("Sec", [it], K2, io, w);
    const marked = [...fs.keys()].filter((p) => p.startsWith("Sec/_old-key/k1/") && p.includes("(conflicted copy)"));
    eq([marked.length, hex(fs.get(marked[0])), w.record()], [1, hex(a), null], `${kind}, arrived with ${now.keyId}: the older version is kept, marked`);
  }
}
