// Run via `node scripts/tests/run.mjs`.
// 0.635.0: secure folders step 7, "Replace key", the re-encrypt
// (src/secure-rekey.ts). REAL crypto, a fake vault: the order of the steps
// (old copy kept and checked before anything is overwritten, a file changed
// meanwhile skipped, a failed write leaving the file as it was), the outcomes,
// running again (continue), stopping, and the path helpers.
import {
  SECURE_OLD_KEY_DIR, oldKeyDir, oldKeyDirName, secureOldKeyOwner, inOldKeyDir, rekeyItems, rekeyOne, runRekey, rekeyLeft, rekeyBackupPath,
  keptDamagedName, isKeptDamagedPath,
  type RekeyDeps,
} from "../../src/secure-rekey";
import { encodeSecureNote, decodeSecureNote, parseSecureFile, type SecureKey, type SecureNoteHeader } from "../../src/secure-note-format";
import { encodeSecureFile, decodeSecureFile, inspectSecureFile, type SecureFileInfo } from "../../src/secure-file-format";
import { ROOT_ID } from "../../src/types";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const rnd = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));
const same = (a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): boolean => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
const F = "Vault/Sec";
const K0: SecureKey = { keyId: "k0", dek: rnd() };
const K1: SecureKey = { keyId: "k1", dek: rnd() };
const K2: SecureKey = { keyId: "k2", dek: rnd(), previous: [K1, K0] };
const STRANGE: SecureKey = { keyId: "kx", dek: rnd() };
const hdr = (id: string): SecureNoteHeader => ({ v: 1, id, parent: ROOT_ID, created: "2026-12-02T00:00:00Z", title: `T ${id}`, tags: ["a"], links: [], attachments: [], fm: { color: "red" } });
const note = (id: string, key: SecureKey) => encodeSecureNote({ header: hdr(id), body: `body of ${id}` }, key);
const fid = (c: string) => c.repeat(32);
const info = (id: string, data: Uint8Array): SecureFileInfo => ({ v: 1, id, name: "f.bin", type: "application/octet-stream", size: data.length, created: "2026-12-02T00:00:00Z" });

function fakeVault() {
  const files = new Map<string, Uint8Array>();
  const log: string[] = [];
  const hooks = { beforeRead: null as ((path: string, n: number) => void) | null, failReplace: false, failKeep: false };
  const reads = new Map<string, number>();
  const deps: RekeyDeps = {
    async read(path) {
      const n = (reads.get(path) ?? 0) + 1;
      reads.set(path, n);
      hooks.beforeRead?.(path, n);
      const b = files.get(path);
      return b ? b.slice() : null;
    },
    async exists(path) { return files.has(path); },
    async keep(path, bytes) {
      if (hooks.failKeep) throw new Error("disk full");
      if (files.has(path)) throw new Error("exists");
      files.set(path, bytes.slice());
      log.push(`keep ${path}`);
    },
    async replace(path, next, prev, opts) {
      if (hooks.failReplace) throw new Error("write refused");
      if (!same(files.get(path), prev)) throw new Error("not what was read");
      files.set(path, next.slice());
      log.push(`replace ${path}${opts?.fromBackup ? " fromBackup" : ""}`);
    },
    async place(path, bytes, prev) {
      if (!same(files.get(path), prev)) return "changed";
      files.set(path, bytes.slice());
      log.push(`place ${path}`);
      return "placed";
    },
  };
  return { files, log, hooks, deps };
}

// ---- path helpers ----
{
  eq(oldKeyDir("Vault/Sec/", "k1"), `Vault/Sec/${SECURE_OLD_KEY_DIR}/k1`, "old copies go in <folder>/_old-key/<key id>");
  eq(oldKeyDirName("../../x"), "______x", "a planted key id can't climb out of _old-key");
  eq(oldKeyDirName(""), "key", "an empty key id gets a name");
  eq(secureOldKeyOwner("Vault/Sec/_old-key/k1/abc.stashsec"), "Vault/Sec", "an old copy counts for its secure folder");
  eq(secureOldKeyOwner("Vault/Sec/_old-key/k1/_trash/abc.stashsec"), "Vault/Sec", "an old trashed copy too");
  eq(secureOldKeyOwner("Vault/Sec/_old-key/k1/_attachments/x.stashatt"), "Vault/Sec", "an old file copy too");
  eq(secureOldKeyOwner("Vault/Sec/abc.stashsec"), null, "an ordinary note isn't an old copy");
  eq(secureOldKeyOwner("Vault/Sec/_old-key/abc.stashsec"), null, "not the shape the re-encrypt writes");
  eq(secureOldKeyOwner("Vault/Sec/_old-key/k1/other/abc.stashsec"), null, "not the shape the re-encrypt writes (other subfolder)");
  assert(inOldKeyDir("Vault/Sec", "Vault/Sec/_old-key") && inOldKeyDir("Vault/Sec", "Vault/Sec/_old-key/k1/x"), "inOldKeyDir: the folder and inside it");
  assert(!inOldKeyDir("Vault/Sec", "Vault/Sec/_old-keys/x") && !inOldKeyDir("Vault/Sec", "Vault/Sec/x"), "inOldKeyDir: nothing else");
  const items = rekeyItems(F, {
    notes: [`${F}/a.stashsec`, `${F}/.a.stashsec.tmp`, `${F}/sub/b.stashsec`, `${F}/c.md`],
    trashNotes: [`${F}/_trash/d.stashsec`],
    files: [`${F}/_attachments/${fid("e")}.stashatt`, `${F}/_attachments/x.stashsec`],
    trashFiles: [`${F}/_trash/${fid("f")}.stashatt`],
  });
  eq(items.map((i) => [i.rel, i.kind]), [["a.stashsec", "note"], ["_trash/d.stashsec", "note"], [`_attachments/${fid("e")}.stashatt`, "file"], [`_trash/${fid("f")}.stashatt`, "file"]],
    "the folder's notes, trashed notes, files and trashed files; staging files, subfolders and other types left out");
}

// ---- a full run ----
{
  const { files, log, deps } = fakeVault();
  const put = async (path: string, bytes: Promise<Uint8Array> | Uint8Array) => { files.set(path, await bytes); };
  await put(`${F}/n1.stashsec`, note("n1", K1));
  await put(`${F}/n2.stashsec`, note("n2", { keyId: "k2", dek: K2.dek }));
  await put(`${F}/n1 (1).stashsec`, note("n1", K1));                      // a sync conflict copy
  await put(`${F}/_trash/t1.stashsec`, note("t1", K1));
  await put(`${F}/bad.stashsec`, new Uint8Array([1, 2, 3]));
  await put(`${F}/odd.stashsec`, note("odd", STRANGE));
  const data = crypto.getRandomValues(new Uint8Array(5000));
  await put(`${F}/_attachments/${fid("a")}.stashatt`, encodeSecureFile(info(fid("a"), data), data, K0));
  await put(`${F}/_trash/${fid("b")}.stashatt`, encodeSecureFile(info(fid("b"), data), data, K1));
  const before = new Map([...files].map(([p, b]) => [p, b.slice()]));
  const items = rekeyItems(F, {
    notes: [...files.keys()].filter((p) => p.startsWith(`${F}/`) && !p.slice(F.length + 1).includes("/")),
    trashNotes: [...files.keys()].filter((p) => p.startsWith(`${F}/_trash/`) && p.endsWith(".stashsec")),
    files: [...files.keys()].filter((p) => p.startsWith(`${F}/_attachments/`)),
    trashFiles: [...files.keys()].filter((p) => p.startsWith(`${F}/_trash/`) && p.endsWith(".stashatt")),
  });
  const ticks: number[] = [];
  const r = await runRekey(F, items, K2, deps, { onProgress: (x) => ticks.push(x.seen) });
  eq(r.counts, { done: 5, restored: 0, current: 1, gone: 0, changed: 0, "other-key": 1, damaged: 1, failed: 0 }, "outcomes: 5 re-sealed, 1 already current, 1 strange key and 1 damaged left");
  eq([r.seen, r.total, r.stopped, rekeyLeft(r)], [8, 8, false, 0], "every file seen, nothing left for later");
  eq(ticks, [1, 2, 3, 4, 5, 6, 7, 8], "progress after each file");
  // Every re-sealed file: the old bytes kept first, then replaced.
  for (const rel of ["n1.stashsec", "n1 (1).stashsec", "_trash/t1.stashsec"]) {
    const keptAt = `${F}/_old-key/k1/${rel}`;
    assert(same(files.get(keptAt), before.get(`${F}/${rel}`)), `old copy of ${rel} kept byte for byte under _old-key/k1`);
    assert(log.indexOf(`keep ${keptAt}`) < log.indexOf(`replace ${F}/${rel}`), `${rel}: kept BEFORE it was replaced`);
    const p = parseSecureFile(files.get(`${F}/${rel}`)!);
    assert(p.ok && p.value.prefix.keyId === "k2", `${rel} is now sealed with the current key`);
  }
  const n1 = await decodeSecureNote(files.get(`${F}/n1.stashsec`)!, { keyId: "k2", dek: K2.dek }, { expectedNoteId: "n1" });
  assert(n1.ok && n1.value.body === "body of n1" && JSON.stringify(n1.value.header) === JSON.stringify(hdr("n1")), "and opens with the current key alone, the same note");
  assert(same(files.get(`${F}/_old-key/k0/_attachments/${fid("a")}.stashatt`), before.get(`${F}/_attachments/${fid("a")}.stashatt`)), "a file sealed with an even older key goes under that key's folder");
  const fa = await decodeSecureFile(files.get(`${F}/_attachments/${fid("a")}.stashatt`)!, { keyId: "k2", dek: K2.dek });
  assert(fa.ok && same(fa.value.data, data), "a re-sealed file gives back the same bytes");
  const ib = inspectSecureFile(files.get(`${F}/_trash/${fid("b")}.stashatt`)!);
  assert(ib.ok && ib.value.keyId === "k2", "a trashed file is re-sealed too");
  for (const p of [`${F}/n2.stashsec`, `${F}/bad.stashsec`, `${F}/odd.stashsec`]) assert(same(files.get(p), before.get(p)), `${p.slice(F.length + 1)} left exactly as it was`);
  assert(![...files.keys()].some((p) => p.includes("/_old-key/") && (p.endsWith("n2.stashsec") || p.endsWith("bad.stashsec") || p.endsWith("odd.stashsec"))), "nothing copied for files that weren't re-sealed");

  // Running again (Continue): nothing to do, no copy made twice.
  const keepsBefore = log.filter((l) => l.startsWith("keep")).length;
  const r2 = await runRekey(F, items, K2, deps);
  eq([r2.counts.done, r2.counts.current], [0, 6], "a second run finds everything on the current key");
  eq(log.filter((l) => l.startsWith("keep")).length, keepsBefore, "and writes no more copies");
}

// ---- changed meanwhile, failed writes, a second old copy, stop ----
{
  const { files, hooks, deps, log } = fakeVault();
  const path = `${F}/n1.stashsec`;
  files.set(path, await note("n1", K1));
  const item = { path, rel: "n1.stashsec", kind: "note" as const };
  // Another device's save lands between the first read and the overwrite.
  const theirs = await note("n1", K1);
  hooks.beforeRead = (p, n) => { if (p === path && n === 2) files.set(path, theirs); };
  const c = await rekeyOne(F, item, K2, deps);
  eq(c.outcome, "changed", "changed meanwhile → skipped");
  assert(same(files.get(path), theirs), "their save is left in place");
  hooks.beforeRead = null;
  // Next run: their version has its own old copy, next to the first one.
  const d = await rekeyOne(F, item, K2, deps);
  eq(d.outcome, "done", "the next run re-seals it");
  assert(files.has(`${F}/_old-key/k1/n1.stashsec`) && same(files.get(`${F}/_old-key/k1/n1~2.stashsec`), theirs), "both old versions kept (n1, n1~2)");

  files.set(path, await note("n1", K1));
  const was = files.get(path)!.slice();
  hooks.failReplace = true;
  const e = await rekeyOne(F, item, K2, deps);
  eq(e.outcome, "failed", "a refused write → failed");
  assert(same(files.get(path), was), "the file is as it was");
  hooks.failReplace = false;
  hooks.failKeep = true;
  files.set(path, await note("n1", K1));
  const was2 = files.get(path)!.slice();
  const g = await rekeyOne(F, item, K2, deps);
  eq(g.outcome, "failed", "the old copy couldn't be kept → failed");
  assert(same(files.get(path), was2), "and nothing was overwritten");
  hooks.failKeep = false;

  // Review round 1: a note cut short mid-write whose hidden backup holds the
  // old-key version → re-sealed from the backup; the backup's bytes are the
  // old copy kept.
  {
    const good = await note("n1", K1);
    files.set(path, good.slice(0, 40));                  // truncated
    files.set(rekeyBackupPath(path), good);
    const before = [...files.keys()].filter((p) => p.includes("/_old-key/")).length;
    const h = await rekeyOne(F, item, K2, deps);
    // Confirming round (g): "restored", not "done": the file now holds the
    // EARLIER version, and the damaged bytes are only in the old copy.
    eq(h.outcome, "restored", "a cut-short note is re-sealed from its backup, reported as restored");
    assert(log[log.length - 1] === `replace ${path} fromBackup`, "and the write is told so (its good backup is never written over: review round 2)");
    const back = await decodeSecureNote(files.get(path)!, { keyId: "k2", dek: K2.dek }, { expectedNoteId: "n1" });
    assert(back.ok && back.value.body === "body of n1", "with the backup's content, under the current key");
    const kept = [...files.entries()].filter(([p]) => p.includes("/_old-key/")).slice(before).map(([, b]) => b);
    assert(kept.some((b) => same(b, good)), "the backup's bytes are kept as the old copy");
    // Round 2 (g): the damaged file itself is kept too, under its own name.
    const keptD = [...files.entries()].filter(([p]) => p.includes("/_old-key/") && p.includes(".damaged"));
    assert(keptD.length === 1 && same(keptD[0][1], good.slice(0, 40)), "and the damaged file's own bytes, as <name>.damaged<ext>");
    assert(keptD.length === 1 && keptD[0][0].endsWith(".damaged.stashsec"), "named so it keeps its extension");
    files.delete(rekeyBackupPath(path));
    files.set(path, new Uint8Array([9, 9, 9]));
    eq((await rekeyOne(F, item, K2, deps)).outcome, "damaged", "damaged with no usable backup → left, damaged");
  }

  // Review round 1: an attached file with a sync conflict copy's name is
  // re-sealed too (its name isn't a file id).
  {
    const d = new TextEncoder().encode("conflict file");
    const cpath = `${F}/_attachments/${fid("c")} (1).stashatt`;
    files.set(cpath, await encodeSecureFile(info(fid("c"), d), d, K1));
    const r = await rekeyOne(F, { path: cpath, rel: `_attachments/${fid("c")} (1).stashatt`, kind: "file" }, K2, deps);
    eq(r.outcome, "done", "a conflict-named file is re-sealed");
    const ci = inspectSecureFile(files.get(cpath)!);
    assert(ci.ok && ci.value.keyId === "k2", "with the current key");
  }

  // gone
  files.delete(path);
  eq((await rekeyOne(F, item, K2, deps)).outcome, "gone", "not there → gone");

  // stop
  for (const id of ["s1", "s2", "s3"]) files.set(`${F}/${id}.stashsec`, await note(id, K1));
  const items = ["s1", "s2", "s3"].map((id) => ({ path: `${F}/${id}.stashsec`, rel: `${id}.stashsec`, kind: "note" as const }));
  let n = 0;
  const r = await runRekey(F, items, K2, deps, { shouldStop: () => n++ >= 1 });
  eq([r.seen, r.stopped, r.counts.done], [1, true, 1], "Stop ends the run after the file in hand");
  const p3 = parseSecureFile(files.get(`${F}/s3.stashsec`)!);
  assert(p3.ok && p3.value.prefix.keyId === "k1", "files not reached keep their old key (and still open through the ring)");
}

// Fix review 7: the kept damaged file's name, and recognising it in the old
// copy (what tells Replace key and "Remove the old copy" it holds the only
// copy of a damaged version, on any later run).
eq(keptDamagedName("abc.stashsec"), "abc.damaged.stashsec", "a damaged file keeps its extension");
eq(keptDamagedName("noext"), "noext.damaged", "a name with no extension");
for (const p of ["Sec/_old-key/k1/abc.damaged.stashsec", "Sec/_old-key/k1/sub/report.pdf.damaged.stashatt", "Sec/_old-key/k1/noext.damaged"]) {
  assert(isKeptDamagedPath(p), `kept damaged file recognised: ${p}`);
}
for (const p of ["Sec/_old-key/k1/abc.stashsec", "Sec/_old-key/k1.damaged/abc.stashsec", "Sec/_old-key/k1/damaged.stashsec", "Sec/_old-key/k1/abc.damagedx.stashsec"]) {
  assert(!isKeptDamagedPath(p), `not a kept damaged file: ${p}`);
}
assert(isKeptDamagedPath(`Sec/_old-key/k1/${keptDamagedName("x.y.stashsec")}`), "every name keptDamagedName makes is recognised");
// Fix review 8: the numbered names keepOldCopy picks when the name is taken.
for (const p of ["Sec/_old-key/k1/abc.damaged~2.stashsec", "Sec/_old-key/k1/noext~3.damaged", "Sec/_old-key/k1/abc.damaged~12"]) {
  assert(isKeptDamagedPath(p), `numbered kept damaged file recognised: ${p}`);
}
assert(!isKeptDamagedPath("Sec/_old-key/k1/abc~2.stashsec"), "a numbered ordinary file isn't");
