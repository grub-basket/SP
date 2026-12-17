// Run via `node scripts/tests/run.mjs`.
// 0.615.0: the visible key copy (`_stashpad-key.stashkey`) next to `.stashkey`.
// The headline guarantee under test: making copies never deletes, moves or
// rewrites the original `.stashkey`.
import {
  FolderKeystore, KEYFILE_NAME, KEY_COPY_NAME, KEY_COPY_TMP, KEY_COPY_BAK, COPY_STALE_MS, KEY_CHECK_FAILED, wroteNothing,
  isKeystoreFile, keyRev, keyStamp, pickKeyFile, type StashKey,
} from "../../src/folder-keystore";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

/** In-memory adapter that logs every call. `failWrites` makes writes to the
 *  listed paths throw. */
function fakeApp(files: Record<string, string> = {}, failWrites: string[] = [], mtimes: Record<string, number> = {},
  beforeWrite?: (path: string, fs: Map<string, string>) => Promise<void>) {
  const fs = new Map(Object.entries(files));
  const mt = new Map(Object.entries(mtimes));
  const log: string[] = [];
  const tick = () => new Promise((r) => setTimeout(r, 0));   // real adapters are async: let other work interleave
  const adapter = {
    async exists(p: string) { await tick(); log.push(`exists ${p}`); return fs.has(p); },
    async read(p: string) { await tick(); log.push(`read ${p}`); if (!fs.has(p)) throw new Error("ENOENT"); return fs.get(p)!; },
    async write(p: string, d: string) { await tick(); if (beforeWrite) await beforeWrite(p, fs); log.push(`write ${p}`); if (failWrites.includes(p)) throw new Error("EACCES"); fs.set(p, d); mt.set(p, Date.now()); },
    async rename(a: string, b: string) { await tick(); log.push(`rename ${a} ${b}`); if (!fs.has(a)) throw new Error("ENOENT"); fs.set(b, fs.get(a)!); fs.delete(a); mt.set(b, Date.now()); },
    async remove(p: string) { await tick(); log.push(`remove ${p}`); fs.delete(p); },
    async stat(p: string) { await tick(); log.push(`stat ${p}`); return fs.has(p) ? { mtime: mt.get(p) ?? Date.now(), ctime: 0, size: fs.get(p)!.length, type: "file" } : null; },
    async list(dir: string) {
      await tick(); log.push(`list ${dir}`);
      const files: string[] = [], folders = new Set<string>();
      for (const p of fs.keys()) {
        if (!p.startsWith(dir + "/")) continue;
        const rest = p.slice(dir.length + 1);
        if (rest.includes("/")) folders.add(`${dir}/${rest.split("/")[0]}`); else files.push(p);
      }
      return { files, folders: [...folders] };
    },
  };
  return { app: { vault: { adapter } } as any, fs, log };
}

const slot = (id: string, at: string) => ({ id, label: "Folder password", wrapped: "d3JhcHBlZA==", kdf: { id: "argon2id" } as any, createdAt: at });
const key = (keyId: string, at: string, extra: Partial<StashKey> = {}): StashKey =>
  ({ v: 1, keyId, folderPath: "F", slots: [slot("s1", at)], createdAt: at, ...extra });
const json = (sk: StashKey) => JSON.stringify(sk, null, 2);

const P = `F/${KEYFILE_NAME}`;
const C = `F/${KEY_COPY_NAME}`;
const N = "F/Home-F.md";            // a visible note: a live folder, not a leftover
/** Ops that CHANGE a path (anything but exists/read). */
const mutations = (log: string[], path: string) =>
  log.filter((l) => !l.startsWith("exists ") && !l.startsWith("read ") && !l.startsWith("stat ") && l.split(" ").includes(path));
const writesOnly = (log: string[]) => log.filter((l) => !l.startsWith("exists ") && !l.startsWith("read ") && !l.startsWith("stat "));

// ---- names ----
for (const n of [".stashkey", ".stashkey.tmp", ".stashkey.bak", KEY_COPY_NAME, KEY_COPY_TMP, KEY_COPY_BAK]) {
  assert(isKeystoreFile(`Some/Folder/${n}`), `isKeystoreFile matches ${n}`);
  assert(isKeystoreFile(n), `isKeystoreFile matches bare ${n}`);
}
for (const n of ["note.md", `${KEY_COPY_NAME}.md`, "x.stashkey", "stashkey", "Folder/.stashkeys"]) {
  assert(!isKeystoreFile(`F/${n}`), `isKeystoreFile rejects ${n}`);
}
assert(!KEY_COPY_NAME.startsWith("."), "the copy is NOT a dot file (Obsidian Sync skips dot files)");
assert(KEY_COPY_TMP.startsWith(".") && KEY_COPY_BAK.startsWith("."), "the copy's staging files stay hidden");
assert(!KEY_COPY_TMP.startsWith("._") && !KEY_COPY_BAK.startsWith("._"), "staging names avoid macOS AppleDouble '._' prefix");

// ---- pickKeyFile / keyStamp ----
const old = key("K", "2026-01-01T00:00:00.000Z");
const newer = key("K", "2026-01-01T00:00:00.000Z", { updatedAt: "2026-06-01T00:00:00.000Z" });
eq(keyStamp(old), "2026-01-01T00:00:00.000Z", "stamp falls back to createdAt");
eq(keyStamp({ ...old, slots: [slot("a", "2026-01-01T00:00:00.000Z"), slot("b", "2026-03-01T00:00:00.000Z")] }), "2026-03-01T00:00:00.000Z", "stamp uses the newest slot");
eq(pickKeyFile(old, null)?.from, "primary", "only primary → primary");
eq(pickKeyFile(null, old)?.from, "copy", "only copy → copy (Obsidian Sync device)");
eq(pickKeyFile(null, null), null, "neither → null");
eq(pickKeyFile(old, newer)?.from, "copy", "newer copy wins (password changed on another device)");
eq(pickKeyFile(newer, old)?.from, "primary", "newer primary wins");
eq(pickKeyFile(old, old)?.from, "primary", "tie → primary");
eq(pickKeyFile(old, key("OTHER", "2027-01-01T00:00:00.000Z"))?.from, "primary", "different key ids → primary, never mixed");
// revision beats the clock: a change built on top of the other file wins even if
// its device's clock is behind
const aheadClock = key("K", "2026-01-01T00:00:00.000Z", { rev: 2, updatedAt: "2030-01-01T00:00:00.000Z" });
const behindClock = key("K", "2026-01-01T00:00:00.000Z", { rev: 3, updatedAt: "2025-01-01T00:00:00.000Z" });
eq(pickKeyFile(aheadClock, behindClock)?.from, "copy", "higher rev wins over a later clock");
eq(pickKeyFile(behindClock, aheadClock)?.from, "primary", "higher rev wins (primary side)");
eq(keyRev(old), 0, "pre-0.615 file = rev 0");

// ---- write: both files, same bytes, primary first ----
{
  const { app, fs, log } = fakeApp();
  await new FolderKeystore(app, undefined, () => 0).write("F", old);
  assert(fs.has(P) && fs.has(C), "write creates .stashkey and the visible copy");
  eq(fs.get(C), fs.get(P), "copy is byte-identical to .stashkey");
  assert(typeof JSON.parse(fs.get(P)!).updatedAt === "string", "write stamps updatedAt");
  const firstCopyWrite = log.findIndex((l) => /^(write|rename) /.test(l) && (l.includes(C) || l.includes(KEY_COPY_TMP)));
  assert(firstCopyWrite > log.findIndex((l) => l === `rename ${P}.tmp ${P}`), "primary is placed before the copy is written");
  assert(![...fs.keys()].some((k) => k.endsWith(".tmp") || k.endsWith(".bak")), "no staging files left behind");
  assert(log.some((l) => l === `write F/${KEY_COPY_TMP}`), "copy is staged through the hidden temp file");
}

// ---- write: revision climbs above every file on disk ----
{
  const { app, fs } = fakeApp({ [P]: json(key("K", "2026-01-01T00:00:00.000Z", { rev: 4 })), [C]: json(key("K", "2026-01-01T00:00:00.000Z", { rev: 7 })) });
  await new FolderKeystore(app, undefined, () => 0).write("F", key("K", "2026-01-01T00:00:00.000Z", { rev: 4 }));   // built on a stale copy
  eq(JSON.parse(fs.get(P)!).rev, 8, "write's rev is one above the highest on disk (7), not its own base (4)");
  eq(fs.get(C), fs.get(P), "both files carry the new rev");
}

// ---- write: never replaces a readable copy that holds a DIFFERENT key ----
{
  const other = json(key("OTHER", "2026-01-01T00:00:00.000Z"));
  const { app, fs } = fakeApp({ [C]: other });
  const warn = console.warn; console.warn = () => {};
  try { await new FolderKeystore(app, undefined, () => 0).write("F", old); } finally { console.warn = warn; }
  eq(fs.get(C), other, "a copy holding another key survives a write");
  eq(JSON.parse(fs.get(P)!).keyId, "K", "the primary is still written");
}

// ---- write + backfill at the same moment: the lock keeps them apart ----
// Worst interleaving, forced: the backfill reads the OLD primary, sees no copy,
// and is paused right before staging its copy while a password change writes both
// files; then it resumes. Without the per-folder lock it would put the old bytes
// back over the new copy. (With the lock the pause just times out, because the
// password change is waiting its turn.)
{
  const raw = json(old);
  const NEW = "2026-05-01T00:00:00.000Z";
  let paused = false;
  const gate = async (p: string, files: Map<string, string>) => {
    if (paused || p !== `F/${KEY_COPY_TMP}`) return;
    paused = true;                                   // only the FIRST copy staging (the backfill's)
    for (let i = 0; i < 300; i++) {
      if ((files.get(C) ?? "").includes(NEW)) return; // the password change has landed its copy
      await new Promise((r) => setTimeout(r, 0));
    }
  };
  const { app, fs } = fakeApp({ [P]: raw, [N]: "note" }, [], {}, gate);
  const ks = new FolderKeystore(app, undefined, () => 0);
  await Promise.all([ks.ensureCopy("F"), ks.write("F", key("K", NEW))]);
  eq(fs.get(C), fs.get(P), "after racing a backfill and a write, the copy matches the primary");
  assert(fs.get(P)!.includes(NEW), "the write's content won");
  assert(![...fs.keys()].some((k) => k.endsWith(".tmp") || k.endsWith(".bak")), "no staging files left after the race");
}

// ---- write: a failing copy never fails the write or harms the primary ----
{
  const { app, fs } = fakeApp({}, [`F/${KEY_COPY_TMP}`]);
  let threw = false;
  const warn = console.warn; console.warn = () => {};
  try { await new FolderKeystore(app, undefined, () => 0).write("F", old); } catch { threw = true; } finally { console.warn = warn; }
  assert(!threw, "a copy failure doesn't throw");
  assert(fs.has(P) && JSON.parse(fs.get(P)!).keyId === "K", "primary written despite copy failure");
  assert(!fs.has(C), "no half copy");
}

// ---- write: the error says "restored" only when it was (0.639.0 review round 29) ----
// The new file is renamed into place, its read-back fails; putting the old one
// back then fails too (first case) or works (second case).
for (const restoreFails of [true, false]) {
  const { app, fs } = fakeApp({ [P]: json(old) }, restoreFails ? [P] : []);
  const a = app.vault.adapter;
  const read0 = a.read.bind(a), ren0 = a.rename.bind(a);
  let placed = false, failedOnce = false;
  a.rename = async (x: string, y: string) => { await ren0(x, y); if (y === P) placed = true; };
  a.read = async (p: string) => {
    if (p === P && placed && !failedOnce) { failedOnce = true; throw new Error("EIO"); }
    return read0(p);
  };
  const next = key("K", "2026-02-01T00:00:00.000Z", { slots: [slot("s2", "2026-02-01T00:00:00.000Z")] });
  let msg = "", nothing = false;
  try { await new FolderKeystore(app, undefined, () => 0).write("F", next); } catch (e) { msg = (e as Error).message; nothing = wroteNothing(e); }
  eq(nothing, !restoreFails, `round 49: wroteNothing is ${!restoreFails} when the restore ${restoreFails ? "failed" : "worked"}`);
  if (restoreFails) {
    assert(/failed too/.test(msg) && !/was restored/.test(msg), `restore failed → the error doesn't say restored (${msg})`);
    assert(fs.get(P)!.includes('"s2"'), "…and the new key is what's on disk");
  } else {
    assert(/was restored/.test(msg), `restore worked → the error says restored (${msg})`);
    assert(fs.get(P)!.includes('"s1"') && !fs.get(P)!.includes('"s2"'), "…and the old key is back on disk");
  }
}

// Round 30: no previous hidden file (a copy-only device), the new one placed,
// its read-back failing: the error doesn't say none was created.
{
  const { app, fs } = fakeApp({ [C]: json(old) });
  const a = app.vault.adapter;
  const read0 = a.read.bind(a), ren0 = a.rename.bind(a);
  let placed = false, failedOnce = false;
  a.rename = async (x: string, y: string) => { await ren0(x, y); if (y === P) placed = true; };
  a.read = async (p: string) => {
    if (p === P && placed && !failedOnce) { failedOnce = true; throw new Error("EIO"); }
    return read0(p);
  };
  let msg = "";
  try { await new FolderKeystore(app, undefined, () => 0).write("F", old); } catch (e) { msg = (e as Error).message; }
  assert(/may have been left in place/.test(msg) && !/No key file was created/.test(msg), `placed, no previous file → not "none created" (${msg})`);
  assert(fs.has(P), "…and the file is there");
}

// ---- unlockStrict (0.639.0 review round 34) ----
// The unit-test crypto stub's decryptStash throws a plain Error: a check that
// couldn't run (as Argon2id short of memory), not a wrong password
// (OperationError). unlock() reads it as "no match"; unlockStrict() must not.
{
  const { app } = fakeApp();
  const ks = new FolderKeystore(app, undefined, () => 0);
  eq(await ks.unlock(old, "pw"), null, "unlock: a check that couldn't run reads as no match");
  let msg = "";
  try { await ks.unlockStrict(old, "pw"); } catch (e) { msg = (e as Error).message; }
  eq(msg, KEY_CHECK_FAILED, "unlockStrict: a check that couldn't run throws KEY_CHECK_FAILED");
  eq(await ks.unlockStrict({ ...old, slots: [] }, "pw"), null, "unlockStrict: no slots → no match, no throw");
}

// ---- write: a failing PRIMARY still throws (unchanged behaviour) ----
{
  const { app } = fakeApp({}, [`${P}.tmp`]);
  let threw = false, nothing = false;
  try { await new FolderKeystore(app, undefined, () => 0).write("F", old); } catch (e) { threw = true; nothing = wroteNothing(e); }
  assert(threw, "a primary failure still throws");
  assert(nothing, "round 49: a failed staging step is marked as having written nothing");
}

// ---- read / hasFile ----
{
  const { app } = fakeApp({ [C]: json(old) });
  const ks = new FolderKeystore(app, undefined, () => 0);
  eq((await ks.read("F"))?.keyId, "K", "read finds a copy-only key (Obsidian Sync device)");
  assert(await ks.hasFile("F"), "hasFile sees a copy-only key");
}
{
  const { app } = fakeApp({ [P]: json(old), [C]: json(newer) });
  eq((await new FolderKeystore(app, undefined, () => 0).readWithSource("F"))?.from, "copy", "read uses the newer copy");
}
{
  const { app } = fakeApp({ [P]: json(old), [C]: "{ not json" });
  eq((await new FolderKeystore(app, undefined, () => 0).readWithSource("F"))?.from, "primary", "a corrupt copy falls back to .stashkey");
}
{
  const { app } = fakeApp({ [P]: "{ not json", [C]: json(old) });
  eq((await new FolderKeystore(app, undefined, () => 0).readWithSource("F"))?.from, "copy", "a corrupt .stashkey falls back to the copy");
}
{
  const { app } = fakeApp({});
  assert(!(await new FolderKeystore(app, undefined, () => 0).hasFile("F")), "hasFile false with neither");
}

// ---- ensureCopy: the backfill. NEVER touches the primary. ----
{
  const raw = json(old);
  const { app, fs, log } = fakeApp({ [P]: raw, [N]: "note" });
  eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "created", "missing copy → created");
  eq(fs.get(C), raw, "copy gets the primary's exact bytes");
  eq(fs.get(P), raw, "primary unchanged");
  eq(mutations(log, P), [], "primary never written, renamed or removed");
}
{
  // Leftover: renamed/removed on another device; only hidden files stayed behind.
  const { app, fs, log } = fakeApp({ [P]: json(old), "F/.stashpad-structure.json": "{}", "F/.stashpad/log/x.jsonl": "" });
  eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "skipped", "folder with only hidden files → no copy");
  assert(!fs.has(C), "no copy synced back into a dead folder");
  eq(writesOnly(log).filter((l) => !l.startsWith("list ")), [], "no writes at all");
}
{
  // A live raw-encrypted folder (bundle, no notes) still gets its copy.
  const { app, fs } = fakeApp({ [P]: json(old), "F/F.stashenc": "x", "F/F.stashmeta": "{}" });
  eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "created", "raw-encrypted folder → created");
  assert(fs.has(C), "raw-encrypted folder gets the copy");
}
{
  const raw = json(old);
  const { app, fs, log } = fakeApp({ [P]: raw, [C]: raw });
  eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "current", "identical copy → current");
  eq(writesOnly(log), [], "current → no writes at all");
  eq(fs.get(P), raw, "primary unchanged");
}
{
  const { app, fs, log } = fakeApp({ [P]: json(old), [C]: json(newer) });
  eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "current", "newer copy (from another device) is left alone");
  eq(fs.get(C), json(newer), "newer copy unchanged");
  eq(mutations(log, P), [], "primary untouched");
}
{
  // 0.683.0: two files with the same number: the later date is the one, so every
  // device ends up on the same password (before, the two were left to differ).
  const olderCopy = key("K", "2025-01-01T00:00:00.000Z");
  const { app, fs, log } = fakeApp({ [P]: json(newer), [C]: json(olderCopy) });
  eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "upgraded", "same number, older date in the copy: the later file goes over it");
  eq(fs.get(C), json(newer), "the copy says the same as the later one");
  eq(mutations(log, P), [], "primary untouched");
}
{
  const other = json(key("OTHER", "2020-01-01T00:00:00.000Z"));
  const warn = console.warn; console.warn = () => {};
  const { app, fs, log } = fakeApp({ [P]: json(old), [C]: other });
  try { eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "current", "copy with a different key → left alone"); } finally { console.warn = warn; }
  eq(fs.get(C), other, "a copy holding another key is never overwritten");
  eq(mutations(log, P), [], "primary untouched");
}
{
  const warn = console.warn; console.warn = () => {};
  const { app, fs } = fakeApp({ [P]: json(old), [C]: "{ half-synced" }, [], { [C]: Date.now() - 1000 });
  try { eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "waiting", "recently-changed unreadable copy (maybe mid-sync) → waiting"); } finally { console.warn = warn; }
  eq(fs.get(C), "{ half-synced", "unreadable copy left alone while it may be syncing");
}
{
  // Confirming round (g): the file's modified time doesn't count. Obsidian
  // Sync keeps the SENDING device's time, so a copy still arriving can look
  // long unchanged; it's only "damaged" once THIS device has seen the same
  // unreadable bytes for COPY_STALE_MS.
  const raw = json(old);
  const warn = console.warn; console.warn = () => {};
  let now = 1_000_000;
  const { app, fs, log } = fakeApp({ [P]: raw, [C]: "{ damaged" }, [], { [C]: Date.now() - COPY_STALE_MS - 60_000 });
  const ks = new FolderKeystore(app, () => now);
  try {
    eq(await ks.ensureCopy("F"), "waiting", "an unreadable copy with an OLD file time is not replaced at first sight");
    eq(fs.get(C), "{ damaged", "and left alone");
    now += COPY_STALE_MS - 1000;
    eq(await ks.ensureCopy("F"), "waiting", "still waiting just under COPY_STALE_MS");
    fs.set(C, "{ damaged, and growing");
    now += 5000;
    eq(await ks.ensureCopy("F"), "waiting", "different bytes (still arriving) start the wait again");
    now += COPY_STALE_MS + 1000;
    eq(await ks.ensureCopy("F"), "repaired", "the same unreadable bytes for COPY_STALE_MS → repaired");
  } finally { console.warn = warn; }
  eq(fs.get(C), raw, "repaired copy = primary bytes");
  eq(mutations(log, P), [], "primary untouched on repair");
}
{
  // A half-arrived copy of a key that REPLACED this one, whose (sender) time
  // is old: never replaced with the older key at first sight.
  const warn = console.warn; console.warn = () => {};
  const full = json(old);
  const { app, fs } = fakeApp({ [P]: json(old), [C]: full.slice(0, full.length >> 1) }, [], { [C]: Date.now() - 30 * 60_000 });
  try { eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "waiting", "half-arrived copy, old sender time → waiting"); } finally { console.warn = warn; }
  eq(fs.get(C), full.slice(0, full.length >> 1), "left as it is");
}
{
  const { app, fs } = fakeApp({ [C]: json(old) });
  eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "skipped", "copy-only device → skipped");
  assert(!fs.has(P), "ensureCopy never creates a .stashkey");
}
{
  const { app, fs } = fakeApp({ [P]: "{ corrupt" });
  eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "skipped", "unreadable primary → skipped");
  assert(!fs.has(C), "an unreadable key is never copied");
  eq(fs.get(P), "{ corrupt", "unreadable primary left alone");
}

// ---- remove (remove-encryption): both go, or the folder would look encrypted ----
{
  const { app, fs } = fakeApp({ [P]: json(old), [C]: json(old) });
  await new FolderKeystore(app, undefined, () => 0).remove("F");
  assert(!fs.has(P) && !fs.has(C), "remove deletes .stashkey and the copy");
}

// ======================================================================
// 0.633.0: `replaces` — a key that replaced another (secure folders' Replace
// key). A device whose hidden `.stashkey` holds the old key must adopt the new
// key when it arrives as the visible copy; the device that replaced the key must
// be able to move its own visible copy on.
// ======================================================================
{
  const { replacedIds, supersedes, replacesLineFor, keyLineage, shouldReloadKey, MAX_REPLACED_KEYS } = await import("../../src/folder-keystore");
  const T = "2026-12-01T00:00:00.000Z";
  const K1 = key("K1", T);
  const K2 = key("K2", T, { replaces: ["K1"] });
  const K3 = key("K3", T, { replaces: ["K1", "K2"] });

  // ---- replacedIds: cleaning, never trusts the field's shape ----
  eq(replacedIds(K1), [], "no field → replaces nothing");
  eq(replacedIds({ keyId: "A", replaces: "K1" } as any), [], "a string, not an array → nothing");
  eq(replacedIds({ keyId: "A", replaces: { 0: "K1" } } as any), [], "an object → nothing");
  eq(replacedIds({ keyId: "A", replaces: ["K1", 7, null, "", "K1", "A", "x".repeat(65), "K2"] } as any), ["K1", "K2"],
    "non-strings, empties, repeats, its own id and over-long ids are dropped");
  const many = Array.from({ length: MAX_REPLACED_KEYS + 5 }, (_, i) => `id${i}`);
  const capped = replacedIds({ keyId: "A", replaces: many } as any);
  eq(capped.length, MAX_REPLACED_KEYS, "capped");
  eq(capped[capped.length - 1], `id${MAX_REPLACED_KEYS + 4}`, "the cap keeps the NEWEST ids");

  // ---- supersedes ----
  assert(supersedes(K2, K1) && supersedes(K2, "K1"), "K2 replaces K1 (file or id)");
  assert(!supersedes(K1, K2), "K1 doesn't replace K2");
  assert(!supersedes(K2, K2) && !supersedes(K2, "K2"), "a key never replaces itself");
  assert(supersedes(K3, K1) && supersedes(K3, K2), "K3 replaces every key on its line");
  const loopA = key("A", T, { replaces: ["B"] }), loopB = key("B", T, { replaces: ["A"] });
  assert(!supersedes(loopA, loopB) && !supersedes(loopB, loopA), "two files naming each other: neither wins");
  assert(!supersedes(key("X", T), "K1"), "an unrelated key replaces nothing");

  // ---- replacesLineFor / keyLineage ----
  eq(replacesLineFor(K1), ["K1"], "first replacement: the old key");
  eq(replacesLineFor(K2), ["K1", "K2"], "second: the whole line, newest last");
  eq(replacesLineFor(key("K", T, { replaces: many })).length, MAX_REPLACED_KEYS, "the line stays capped");
  eq(replacesLineFor(key("K", T, { replaces: many })).slice(-1), ["K"], "and keeps the old key itself last");
  eq(keyLineage(K3), ["K3", "K1", "K2"], "lineage: own id first, then the replaced ones");
  eq(keyLineage({ keyId: "K9" }), ["K9"], "no line: just its own id");

  // ---- pickKeyFile: the replacing key wins on either side ----
  eq(pickKeyFile(K1, K2)?.from, "copy", "old hidden key + new copy → the new copy (the fix)");
  eq(pickKeyFile(K2, K1)?.from, "primary", "new hidden key + old copy → the new primary");
  eq(pickKeyFile(K1, K3)?.from, "copy", "a device that missed K2 still adopts K3");
  eq(pickKeyFile(K2, K3)?.from, "copy", "K3 over K2");
  eq(pickKeyFile(loopA, loopB)?.from, "primary", "files naming each other → primary, as for unrelated keys");
  eq(pickKeyFile(K1, key("X", T))?.from, "primary", "unrelated keys → primary (unchanged)");
  // Negative control: the copy must actually NAME the old key.
  eq(pickKeyFile(K1, key("K2", T, { replaces: "K1" as any }))?.from, "primary", "a malformed line doesn't count");
  eq(pickKeyFile(K1, key("K2", T, { replaces: ["K0"] }))?.from, "primary", "a line naming another key doesn't count");
  // Higher rev on the old key doesn't win back: lineage first.
  eq(pickKeyFile(key("K1", T, { rev: 99 }), K2)?.from, "copy", "lineage beats a higher rev on the replaced key");

  // ---- read(): a device with only the old hidden key adopts the new copy ----
  {
    const { app } = fakeApp({ [P]: json(K1), [C]: json(K2) });
    const r = await new FolderKeystore(app, undefined, () => 0).readWithSource("F");
    eq(r?.sk.keyId, "K2", "read() returns the replacing key");
    eq(r?.from, "copy", "…from the visible copy");
  }
  {
    // The copy is mid-sync (unreadable): read() returns the old key. That's why
    // reloadFolderKey must refuse to go back (shouldReloadKey below).
    const { app } = fakeApp({ [P]: json(K1), [C]: "{ half" });
    eq((await new FolderKeystore(app, undefined, () => 0).read("F"))?.keyId, "K1", "half-synced copy → the old primary (documented)");
  }

  // ---- write(): the replacing key moves the copy on ----
  {
    const { app, fs } = fakeApp({ [P]: json(K1), [C]: json(K1), [N]: "note" });
    await new FolderKeystore(app, undefined, () => 0).write("F", K2);
    eq(JSON.parse(fs.get(P)!).keyId, "K2", "primary now holds the new key");
    eq(fs.get(C), fs.get(P), "the copy holding the REPLACED key is overwritten with the new key's bytes");
    eq(JSON.parse(fs.get(C)!).replaces, ["K1"], "the line travels with the copy");
  }
  {
    // Copy-only device (no .stashkey): the replacing key lands in both files.
    const { app, fs } = fakeApp({ [C]: json(K1) });
    await new FolderKeystore(app, undefined, () => 0).write("F", K2);
    eq(JSON.parse(fs.get(C)!).keyId, "K2", "copy-only device: copy moves on to the new key");
  }
  {
    // Unrelated key in the copy: still left alone (0.615.0 invariant).
    const other = json(key("X", T));
    const warn = console.warn; console.warn = () => {};
    const { app, fs } = fakeApp({ [C]: other });
    try { await new FolderKeystore(app, undefined, () => 0).write("F", K2); } finally { console.warn = warn; }
    eq(fs.get(C), other, "a copy holding an UNRELATED key still survives a write");
  }
  // ---- write(): never puts back a key that a file on disk replaced ----
  for (const [label, files, stale] of [
    ["the copy", { [P]: json(K1), [C]: json(K2) }, K1],
    ["the primary", { [P]: json(K2), [C]: json(K1) }, K1],
    ["a later key on the line", { [P]: json(K3) }, K2],
  ] as const) {
    const before = new Map(Object.entries(files));
    const { app, fs, log } = fakeApp({ ...files });
    let threw = false;
    try { await new FolderKeystore(app, undefined, () => 0).write("F", stale); } catch { threw = true; }
    assert(threw, `writing a replaced key refuses when ${label} holds the key that replaced it`);
    eq(writesOnly(log), [], `…and nothing is written (${label})`);
    for (const [p, v] of before) eq(fs.get(p), v, `…${p} unchanged (${label})`);
  }
  {
    // Negative control for the refusal: the same key (a password change on K2)
    // is not refused.
    const { app, fs } = fakeApp({ [P]: json(K2), [C]: json(K2) });
    await new FolderKeystore(app, undefined, () => 0).write("F", { ...K2, slots: [slot("s2", T)] });
    eq(JSON.parse(fs.get(P)!).slots[0].id, "s2", "a change to the current key still writes");
    eq(fs.get(C), fs.get(P), "…to both files");
  }

  // ---- ensureCopy(): brings a replaced copy forward, never back ----
  {
    const raw = json(K2);
    const { app, fs, log } = fakeApp({ [P]: raw, [C]: json(K1), [N]: "note" });
    eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "upgraded", "primary replaced the copy's key → upgraded");
    eq(fs.get(C), raw, "the copy now has the primary's exact bytes");
    eq(mutations(log, P), [], "primary never written, renamed or removed");
  }
  {
    const { app, fs, log } = fakeApp({ [P]: json(K1), [C]: json(K2), [N]: "note" });
    eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "current", "copy replaced the primary's key → left alone");
    eq(fs.get(C), json(K2), "the newer copy is never put back to the old key");
    eq(writesOnly(log), [], "no writes at all");
  }
  {
    const warn = console.warn; console.warn = () => {};
    const { app, fs, log } = fakeApp({ [P]: json(loopA), [C]: json(loopB), [N]: "note" });
    try { eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "current", "files naming each other → left alone"); } finally { console.warn = warn; }
    eq(fs.get(C), json(loopB), "copy unchanged");
    eq(writesOnly(log), [], "no writes at all");
  }

  // ---- shouldReloadKey (EncryptionService.reloadFolderKey's rules) ----
  // 4th argument: the visible copy looks mid-sync (present, unreadable, first
  // seen that way less than COPY_STALE_MS ago by this device).
  const K1r2 = key("K1", T, { rev: 2 });
  for (const mid of [false, true]) {
    assert(!shouldReloadKey(K1, K1, false, mid), `identical → no (mid-sync ${mid})`);
    assert(shouldReloadKey(K1, K1r2, false, mid), `newer revision → yes (mid-sync ${mid})`);
    assert(shouldReloadKey(K1, K2, false, mid), `a key that replaced the loaded one → yes (mid-sync ${mid})`);
    assert(shouldReloadKey(K1, K2, true, mid), `…even if the entry changed meanwhile (mid-sync ${mid})`);
    assert(shouldReloadKey(K1, K1r2, true, mid), `a newer revision, entry changed meanwhile → yes (mid-sync ${mid})`);
    assert(shouldReloadKey(K1, key("X", T), false, mid), `an unrelated key, entry unchanged → yes (unchanged from 0.615.1; mid-sync ${mid})`);
    assert(!shouldReloadKey(K1, key("X", T), true, mid), `an unrelated key, entry changed meanwhile → no (unchanged from 0.615.1; mid-sync ${mid})`);
  }
  // Steps back: refused only while the copy looks mid-sync (half-synced copy →
  // read() fell back to the old hidden file). With the copy gone or readable,
  // the disk is the truth (review round 2: otherwise a key no file holds stayed).
  assert(!shouldReloadKey(K1r2, K1, false, true), "older revision while the copy is mid-sync → no");
  assert(!shouldReloadKey(K2, K1, false, true), "back to a replaced key while the copy is mid-sync → no");
  assert(!shouldReloadKey(K3, K1, false, true) && !shouldReloadKey(K3, K2, false, true), "nowhere back on the line while mid-sync");
  assert(shouldReloadKey(K1r2, K1, false, false), "older revision, copy not mid-sync → the disk wins");
  assert(shouldReloadKey(K2, K1, false, false), "replaced key, copy gone → the disk wins (K2 is in no file any more)");
  assert(!shouldReloadKey(K2, K1, true, false), "…but not if the entry changed meanwhile (only forward wins then)");
}

// ---- 0.633.0 blind review round 1 ----
{
  const { isStepBack, replacedIds, MAX_REPLACED_KEYS } = await import("../../src/folder-keystore");
  const T = "2026-12-01T00:00:00.000Z";
  const K1 = key("K1", T), K2 = key("K2", T, { replaces: ["K1"] });

  // isStepBack: what the whole-index publish (walk, registry fast path) keeps
  // while the copy looks mid-sync.
  assert(isStepBack(K2, K1), "walk read K1 while K2 is loaded → a step back");
  assert(isStepBack(key("K1", T, { rev: 5 }), key("K1", T, { rev: 3 })), "older revision of the same key → a step back");
  assert(!isStepBack(K1, K2), "walk found the replacing key → forward");
  assert(!isStepBack(key("K1", T, { rev: 3 }), key("K1", T, { rev: 5 })), "newer revision → forward");
  assert(!isStepBack(K1, key("X", T)), "an unrelated key → not a step back (take the walk's, unchanged)");
  assert(!isStepBack(K1, K1), "same file → not a step back");

  // write(): a copy that's present, unreadable and recent may be a replacing key
  // still arriving by sync. Refuse, write nothing.
  {
    const files = { [P]: json(K1), [C]: "{ half-synced K2" };
    const { app, fs, log } = fakeApp({ ...files }, [], { [C]: Date.now() - 2000 });
    let threw = false;
    try { await new FolderKeystore(app, undefined, () => 0).write("F", { ...K1, slots: [slot("s9", T)] }); } catch { threw = true; }
    assert(threw, "write refuses while an unreadable copy may still be syncing");
    eq(writesOnly(log), [], "…and writes nothing");
    eq(fs.get(C), files[C], "…copy untouched");
    eq(fs.get(P), files[P], "…primary untouched");
  }
  {
    // Review round 2: timed by THIS device's clock from when it first saw the
    // copy unreadable, never the file's mtime (Obsidian Sync keeps the sender's
    // mtime). A copy that stays unreadable for COPY_STALE_MS is damage, and the
    // next write repairs it. A far-future mtime (sender's clock ahead) and an old
    // mtime both behave the same.
    for (const [label, mtime] of [["an old mtime", Date.now() - COPY_STALE_MS - 60_000], ["a far-future mtime", Date.now() + 365 * 86_400_000]] as const) {
      let now = 1_000;
      const { app, fs } = fakeApp({ [P]: json(K1), [C]: "{ damaged" }, [], { [C]: mtime });
      const ks = new FolderKeystore(app, () => now);
      let first = false;
      try { await ks.write("F", K1); } catch { first = true; }
      assert(first, `first write over an unreadable copy is refused (${label})`);
      now += COPY_STALE_MS - 1_000;
      let second = false;
      try { await ks.write("F", K1); } catch { second = true; }
      assert(second, `…still refused just under COPY_STALE_MS later (${label})`);
      now += 2_000;
      await ks.write("F", K1);
      eq(fs.get(C), fs.get(P), `…then the write repairs it (${label}): never blocked for good`);
    }
  }
  {
    // copyLooksMidSync: absent and readable copies clear the record; a copy that
    // becomes readable and then unreadable again starts a new 10 minutes.
    let now = 0;
    const { app, fs } = fakeApp({ [P]: json(K1) });
    const ks = new FolderKeystore(app, () => now);
    assert(!(await ks.copyLooksMidSync("F")), "no copy → not mid-sync");
    fs.set(C, "{ half");
    assert(await ks.copyLooksMidSync("F"), "unreadable copy, first seen now → mid-sync");
    now += COPY_STALE_MS + 1;
    assert(!(await ks.copyLooksMidSync("F")), "…unreadable for COPY_STALE_MS → damaged, not mid-sync");
    fs.set(C, json(K1));
    assert(!(await ks.copyLooksMidSync("F")), "readable → not mid-sync (record cleared)");
    fs.set(C, "{ half again");
    assert(await ks.copyLooksMidSync("F"), "unreadable again → a new arrival, mid-sync");
  }
  {
    // Review round 3 (the reviewer's repro): a half-synced copy is recorded,
    // then the sync SETTLES and is read the normal way (read(), never
    // copyLooksMidSync). 30 minutes later another key arrives half-synced. It
    // must count as a new arrival, whether its partial bytes match the first
    // one's (tests the clearing in readPath) or not (tests the fingerprint).
    for (const second of ["{ half", "{ half, another key arriving"]) {
      let now = 0;
      const { app, fs, log } = fakeApp({ [P]: json(K1), [C]: "{ half" });
      const ks = new FolderKeystore(app, () => now);
      let r1 = false;
      try { await ks.write("F", K1); } catch { r1 = true; }
      assert(r1, "episode 1: write refused while the copy is half-synced");
      fs.set(C, json(K1));
      await ks.read("F");                      // settled, read normally
      now += 30 * 60_000;
      fs.set(C, second);
      const before = log.length;
      let r2 = false;
      try { await ks.write("F", K1); } catch { r2 = true; }
      assert(r2, `episode 2 (${second === "{ half" ? "same" : "different"} partial bytes): refused again, not taken for a long-damaged copy`);
      eq(fs.get(C), second, "…the arriving copy is untouched");
      eq(writesOnly(log.slice(before)), [], "…nothing written");
    }
  }
  {
    // The same unreadable bytes for COPY_STALE_MS = damaged; different bytes
    // (still growing, or a new file) start the clock again.
    let now = 0;
    const { app, fs } = fakeApp({ [P]: json(K1), [C]: "{ x" });
    const ks = new FolderKeystore(app, () => now);
    assert(await ks.copyLooksMidSync("F"), "unreadable, first seen → mid-sync");
    now += COPY_STALE_MS + 1;
    assert(!(await ks.copyLooksMidSync("F")), "same bytes for COPY_STALE_MS → damaged");
    fs.set(C, "{ xy");
    assert(await ks.copyLooksMidSync("F"), "different bytes → arriving again");
  }
  {
    // Review round 2: ensureCopy must never write back a copy that vanished
    // between its checks (sync deleted it): a removed key would be restored on
    // every device. The copy exists, then disappears as it's read.
    const { app, fs, log } = fakeApp({ [P]: json(K1), [C]: "{ half", [N]: "note" });
    const adapter = app.vault.adapter;
    const read0 = adapter.read.bind(adapter);
    adapter.read = async (p: string) => { if (p === C) { fs.delete(C); throw new Error("ENOENT"); } return read0(p); };
    const warn = console.warn; console.warn = () => {};
    try { eq(await new FolderKeystore(app, undefined, () => 0).ensureCopy("F"), "skipped", "copy vanished mid-check → skipped"); } finally { console.warn = warn; }
    assert(!fs.has(C), "…and not written back");
    eq(writesOnly(log), [], "…no writes at all");
  }
  {
    // No copy at all: written as before.
    const { app, fs } = fakeApp({ [P]: json(K1) });
    await new FolderKeystore(app, undefined, () => 0).write("F", K1);
    assert(fs.has(C), "missing copy → created by the write");
  }

  // replacedIds stays fast on a huge malformed list (was quadratic).
  const huge = { keyId: "A", replaces: Array.from({ length: 40_000 }, (_, i) => `id${i}`) } as any;
  const t0 = Date.now();
  for (let i = 0; i < 20; i++) replacedIds(huge);
  const ms = (Date.now() - t0) / 20;
  assert(ms < 20, `replacedIds on 40,000 ids takes ${ms.toFixed(1)} ms per call (want < 20)`);
  eq(replacedIds(huge).length, MAX_REPLACED_KEYS, "…and still keeps the newest 32");
  eq(replacedIds(huge)[0], `id${40_000 - MAX_REPLACED_KEYS}`, "…oldest kept first");
  const junk = { keyId: "A", replaces: Array.from({ length: 40_000 }, () => 7) } as any;
  eq(replacedIds(junk), [], "all junk → nothing (one pass)");
}

// ---- Confirming review of round 2: remove(folder, checked) ----
// Remove all encryption checks the vault, then erases the key files it
// checked. A key that replaced the checked one meanwhile (Replace key, or
// another device making the folder secure) must survive.
{
  const { app, fs } = fakeApp({ [P]: JSON.stringify(key("K1", "2026-01-01T00:00:00.000Z")), [C]: JSON.stringify(key("K1", "2026-01-01T00:00:00.000Z")) });
  const kept = await new FolderKeystore(app, undefined, () => 0).remove("F", key("K1", "2026-01-01T00:00:00.000Z"));
  assert(!fs.has(P) && !fs.has(C) && kept.length === 0, "remove(checked): the checked key's files go");
}
{
  const { app, fs } = fakeApp({ [P]: JSON.stringify(key("K2", "2026-01-01T00:00:00.000Z")), [C]: JSON.stringify(key("K1", "2026-01-01T00:00:00.000Z")) });
  const kept = await new FolderKeystore(app, undefined, () => 0).remove("F", key("K1", "2026-01-01T00:00:00.000Z"));
  // Confirming review 6: a folder with a file kept keeps both (the old copy
  // still holds the key the index may be on until the next walk).
  assert(fs.has(P) && fs.has(C), "remove(checked): a file holding another key stays, and so does the old copy");
  eq(kept, [P, C], "remove(checked): reports what it kept");
}
{
  const { app, fs } = fakeApp({ [P]: "{ half-synced", [C]: JSON.stringify(key("K1", "2026-01-01T00:00:00.000Z")) });
  const kept = await new FolderKeystore(app, undefined, () => 0).remove("F", key("K1", "2026-01-01T00:00:00.000Z"));
  assert(fs.has(P) && kept.includes(P), "remove(checked): a file it can't read is kept (it may be a new key arriving)");
  // Confirming review 6: and the readable copy of the checked key stays too
  // (the folder is kept; its key must still be on disk).
  assert(fs.has(C) && kept.includes(C), "remove(checked): one unreadable file keeps the readable copy too");
}
{
  const { app, fs } = fakeApp({ [P]: JSON.stringify(key("K2", "2026-01-01T00:00:00.000Z")) });
  await new FolderKeystore(app, undefined, () => 0).remove("F");
  assert(!fs.has(P), "remove() without a key id removes whatever is there (other callers unchanged)");
}
{
  // Confirming review 2: a device that adopted a Replace key from sync has
  // the OLD key in .stashkey and the new one in the copy. Removing the new
  // (checked) key removes the old one too; kept, it came back at the next
  // start and its copy synced to every device.
  const k2 = key("K2", "2026-02-01T00:00:00.000Z", { replaces: ["K1"] } as Partial<StashKey>);
  const { app, fs } = fakeApp({ [P]: JSON.stringify(key("K1", "2026-01-01T00:00:00.000Z")), [C]: JSON.stringify(k2) });
  const kept = await new FolderKeystore(app, undefined, () => 0).remove("F", k2);
  assert(!fs.has(P) && !fs.has(C) && kept.length === 0, "remove(checked): a key the checked one replaced goes too");
}
{
  // Confirming review 3: a delete that fails (a sync client holding the file)
  // is reported as kept, not as removed.
  const { app, fs } = fakeApp({ [P]: JSON.stringify(key("K1", "2026-01-01T00:00:00.000Z")), [C]: JSON.stringify(key("K1", "2026-01-01T00:00:00.000Z")) });
  const a = app.vault.adapter; const rm = a.remove;
  a.remove = async (p: string) => { if (p === C) throw new Error("EBUSY: resource busy or locked"); return rm(p); };
  const kept = await new FolderKeystore(app, undefined, () => 0).remove("F", key("K1", "2026-01-01T00:00:00.000Z"));
  a.remove = rm;
  assert(!fs.has(P) && fs.has(C), "remove(checked): the busy copy is still there");
  eq(kept, [C], "remove(checked): a file it couldn't delete is reported as kept");
}
{
  // Confirming review 4: a NEWER revision of the checked key (another device
  // converted the folder to secure: same key id, higher rev) stays; an older
  // or equal revision goes.
  const { app, fs } = fakeApp({ [P]: JSON.stringify(key("K1", "2026-01-01T00:00:00.000Z", { rev: 5 })), [C]: JSON.stringify(key("K1", "2026-01-01T00:00:00.000Z", { rev: 2 })) });
  const kept = await new FolderKeystore(app, undefined, () => 0).remove("F", key("K1", "2026-01-01T00:00:00.000Z", { rev: 3 }));
  assert(fs.has(P) && fs.has(C), "remove(checked): a newer revision stays, and the older copy with it");
  eq(kept, [P, C], "remove(checked): both are reported as kept");
}
{
  // Confirming review 8: a delete that worked followed by a check that fails
  // (a network share's stat erroring) isn't reported as kept.
  const { app, fs } = fakeApp({ [P]: JSON.stringify(key("K1", "2026-01-01T00:00:00.000Z")), [C]: JSON.stringify(key("K1", "2026-01-01T00:00:00.000Z")) });
  const a = app.vault.adapter; const ex = a.exists; let removed = false;
  const rm = a.remove; a.remove = async (p: string) => { await rm(p); if (p === C) removed = true; };
  a.exists = async (p: string) => { if (p === C && removed) throw new Error("EIO: i/o error, stat '/v/F/_stashpad-key.stashkey'"); return ex(p); };
  const kept = await new FolderKeystore(app, undefined, () => 0).remove("F", key("K1", "2026-01-01T00:00:00.000Z"));
  a.exists = ex; a.remove = rm;
  assert(!fs.has(P) && !fs.has(C), "remove(checked): both files went");
  eq(kept, [], "remove(checked): a failing check after a delete that worked isn't 'kept'");
}
{
  // Confirming review 9: an EQUAL revision with different content (another
  // device wrote its own next revision: converted to secure) keeps both; the
  // same revision with the same content goes.
  const k6 = key("K1", "2026-01-01T00:00:00.000Z", { rev: 6, updatedAt: "2026-12-10T10:00:00.000Z" } as Partial<StashKey>);
  const k6other = key("K1", "2026-01-01T00:00:00.000Z", { rev: 6, updatedAt: "2026-12-10T10:00:05.000Z" } as Partial<StashKey>);
  const { app, fs } = fakeApp({ [P]: JSON.stringify(k6), [C]: JSON.stringify(k6other) });
  const kept = await new FolderKeystore(app, undefined, () => 0).remove("F", k6);
  assert(fs.has(P) && fs.has(C), "remove(checked): same revision, different content: both stay");
  eq(kept, [P, C], "remove(checked): both reported as kept");
  const two = fakeApp({ [P]: JSON.stringify(k6), [C]: JSON.stringify(k6) });
  eq(await new FolderKeystore(two.app).remove("F", k6), [], "remove(checked): same revision, same content: removed");
}
{
  // Confirming review 10: the hidden file failing to delete stops there (the
  // copy stays, so a kept folder keeps both), and a delete that worked is
  // trusted even if the file still shows (Windows "delete pending").
  const k1 = key("K1", "2026-01-01T00:00:00.000Z");
  const one = fakeApp({ [P]: JSON.stringify(k1), [C]: JSON.stringify(k1) });
  const a1 = one.app.vault.adapter; const rm1 = a1.remove;
  a1.remove = async (p: string) => { if (p === P) throw new Error("EBUSY: resource busy or locked"); return rm1(p); };
  eq(await new FolderKeystore(one.app).remove("F", k1), [P, C], "remove(checked): a failed delete of the hidden file keeps both");
  assert(one.fs.has(P) && one.fs.has(C), "remove(checked): the copy wasn't deleted after the hidden file failed");
  // Confirming review 11: without a checked key (the migration's rollback)
  // the copy is still tried after the hidden file fails, as before.
  const roll = fakeApp({ [P]: JSON.stringify(k1), [C]: JSON.stringify(k1) });
  const ar = roll.app.vault.adapter; const rmr = ar.remove;
  ar.remove = async (p: string) => { if (p === P) throw new Error("EBUSY: resource busy or locked"); return rmr(p); };
  eq(await new FolderKeystore(roll.app).remove("F"), [P], "remove(): without a checked key the copy still goes after the hidden file fails");
  assert(roll.fs.has(P) && !roll.fs.has(C), "remove(): the copy went, the busy hidden file stayed");
  const two = fakeApp({ [P]: JSON.stringify(k1), [C]: JSON.stringify(k1) });
  const a2 = two.app.vault.adapter; const ex2 = a2.exists;
  a2.exists = async (p: string) => (p === C ? true : ex2(p));      // stale: still "there" after its delete
  eq(await new FolderKeystore(two.app).remove("F", k1), [], "remove(checked): a delete that worked is trusted");
}
{
  // ...but a key that replaced the checked one stays.
  const k2 = key("K2", "2026-02-01T00:00:00.000Z", { replaces: ["K1"] } as Partial<StashKey>);
  const { app, fs } = fakeApp({ [P]: JSON.stringify(k2) });
  const kept = await new FolderKeystore(app, undefined, () => 0).remove("F", key("K1", "2026-01-01T00:00:00.000Z"));
  assert(fs.has(P) && kept.length === 1, "remove(checked): a key that replaced the checked one stays");
}

// ---- bringCopyUpToDate(): after a key change made HERE (confirming round (g)) ----
// A password change writes the primary; write() doesn't fail when only the
// visible copy (the file sync carries) couldn't be written, and ensureCopy
// leaves an older readable copy alone. This brings the copy up to the
// primary just written, but never over a newer copy, another key, or a copy
// that may still be arriving.
{
  const T = "2026-01-01T00:00:00.000Z";
  const quiet = async <R>(f: () => Promise<R>): Promise<R> => { const w = console.warn; console.warn = () => {}; try { return await f(); } finally { console.warn = w; } };
  {
    const prim = json(key("K", T, { rev: 3 }));
    const { app, fs, log } = fakeApp({ [P]: prim, [C]: json(key("K", T, { rev: 2 })), [N]: "x" });
    eq(await new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F"), "current", "an OLDER revision of the same key → brought up to date");
    eq(fs.get(C), prim, "the copy now holds the primary's exact bytes");
    eq(mutations(log, P), [], "the primary is never written");
  }
  {
    const newer = json(key("K", T, { rev: 5 }));
    const { app, fs } = fakeApp({ [P]: json(key("K", T, { rev: 3 })), [C]: newer, [N]: "x" });
    eq(await new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F"), "elsewhere", "a NEWER revision (another device's change) → left alone");
    eq(fs.get(C), newer, "…unchanged");
  }
  {
    const other = json(key("X", T, { rev: 1 }));
    const { app, fs } = fakeApp({ [P]: json(key("K", T, { rev: 3 })), [C]: other, [N]: "x" });
    eq(await new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F"), "elsewhere", "a copy of an unrelated key → left alone");
    eq(fs.get(C), other, "…unchanged");
  }
  {
    const prim = json(key("K2", T, { replaces: ["K"] }));
    const { app, fs } = fakeApp({ [P]: prim, [C]: json(key("K", T, { rev: 9 })), [N]: "x" });
    eq(await new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F"), "current", "a copy of a key the primary REPLACED → brought forward");
    eq(fs.get(C), prim, "…to the primary's bytes");
  }
  {
    const repl = json(key("K2", T, { replaces: ["K"] }));
    const { app, fs } = fakeApp({ [P]: json(key("K", T, { rev: 9 })), [C]: repl, [N]: "x" });
    eq(await new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F"), "elsewhere", "a copy of the key that replaced the primary's → left alone");
    eq(fs.get(C), repl, "…unchanged");
  }
  {
    const prim = json(key("K", T, { rev: 1 }));
    const { app, fs } = fakeApp({ [P]: prim, [N]: "x" });
    eq(await new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F"), "current", "a missing copy → created");
    eq(fs.get(C), prim, "…with the primary's bytes");
  }
  {
    const prim = json(key("K", T, { rev: 1 }));
    const { app, log } = fakeApp({ [P]: prim, [C]: prim, [N]: "x" });
    eq(await new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F"), "current", "an identical copy → current");
    eq(writesOnly(log), [], "…and nothing is written");
  }
  {
    const { app, fs } = fakeApp({ [P]: json(key("K", T, { rev: 3 })), [C]: "{ half", [N]: "x" }, [], { [C]: Date.now() - 60 * 60_000 });
    eq(await quiet(() => new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F")), "failed", "an unreadable copy first seen now (may be arriving), even with an old file time → left alone");
    eq(fs.get(C), "{ half", "…unchanged");
  }
  {
    const old = json(key("K", T, { rev: 2 }));
    const { app, fs } = fakeApp({ [P]: json(key("K", T, { rev: 3 })), [C]: old, [N]: "x" }, [C, `F/${KEY_COPY_TMP}`]);
    eq(await quiet(() => new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F")), "failed", "a copy write that fails → failed (the caller warns)");
    eq(fs.get(C), old, "…and the old copy is still there");
  }
  {
    const { app } = fakeApp({ [C]: json(key("K", T, { rev: 2 })), [N]: "x" });
    eq(await new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F"), "failed", "no primary (a copy-only device) → failed, nothing written");
  }
}

// ---- Fix review 7: a copy that reads on the SECOND look is never treated as damage ----
// The first read of the copy fails (still arriving, or a passing read error),
// and the look that judges "arriving or damaged" finds it readable. That copy
// may be a newer revision or a key that replaced this one: it must go through
// the readable-copy checks, not be written over.
{
  const T = "2026-01-01T00:00:00.000Z";
  const quiet = async <R>(f: () => Promise<R>): Promise<R> => { const w = console.warn; console.warn = () => {}; try { return await f(); } finally { console.warn = w; } };
  /** A fake whose copy reads change on the nth read of C. */
  const racing = (files: Record<string, string>, onRead: (n: number, fs: Map<string, string>) => void) => {
    const made = fakeApp(files);
    const ad = made.app.vault.adapter;
    const read0 = ad.read.bind(ad);
    let n = 0;
    ad.read = async (p: string) => { if (p === C) { n++; onRead(n, made.fs); } return read0(p); };
    return made;
  };
  {
    const repl = json(key("K2", T, { replaces: ["K"] }));
    const { app, fs } = racing({ [P]: json(key("K", T)), [C]: repl.slice(0, 20), [N]: "x" }, (n, fs) => { if (n === 2) fs.set(C, repl); });
    const r = await quiet(() => new FolderKeystore(app, undefined, () => 0).ensureCopy("F"));
    eq(r, "current", "ensureCopy: a half copy that finishes arriving (a key that REPLACED this one) is judged as readable");
    eq(fs.get(C), repl, "…and not written over with the older key");
  }
  {
    const newer = json(key("K", T, { rev: 9 }));
    const { app, fs } = racing({ [P]: json(key("K", T, { rev: 3 })), [C]: newer, [N]: "x" }, (n) => { if (n === 1) throw new Error("EBUSY"); });
    const r = await quiet(() => new FolderKeystore(app, undefined, () => 0).ensureCopy("F"));
    eq(r, "current", "ensureCopy: a passing read error, then a newer revision → current");
    eq(fs.get(C), newer, "…left alone");
  }
  {
    const newer = json(key("K", T, { rev: 9 }));
    const { app, fs } = racing({ [P]: json(key("K", T, { rev: 3 })), [C]: "{ half", [N]: "x" }, (n, fs) => { if (n === 2) fs.set(C, newer); });
    eq(await quiet(() => new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F")), "elsewhere", "bringCopyUpToDate: a copy that finishes arriving as a NEWER revision → elsewhere");
    eq(fs.get(C), newer, "…never written over");
  }
  {
    const older = json(key("K", T, { rev: 2 }));
    const prim = json(key("K", T, { rev: 3 }));
    const { app, fs } = racing({ [P]: prim, [C]: "{ half", [N]: "x" }, (n, fs) => { if (n === 2) fs.set(C, older); });
    eq(await quiet(() => new FolderKeystore(app, undefined, () => 0).bringCopyUpToDate("F")), "current", "bringCopyUpToDate: one that finishes arriving as an OLDER revision is brought up to date");
    eq(fs.get(C), prim, "…to the primary's bytes");
  }
  {
    // write(): the copy unreadable at its first read, readable (the key that
    // replaced this one) at the mid-sync check → refused, nothing written.
    const repl = json(key("K2", T, { replaces: ["K"] }));
    const { app, fs, log } = racing({ [P]: json(key("K", T, { rev: 1 })), [C]: repl.slice(0, 20), [N]: "x" }, (n, fs) => { if (n === 2) fs.set(C, repl); });
    let threw = false;
    try { await quiet(() => new FolderKeystore(app, undefined, () => 0).write("F", key("K", T, { rev: 1 }))); } catch { threw = true; }
    assert(threw, "write(): a copy that turns out to hold the key that replaced this one → refused");
    eq(writesOnly(log), [], "…nothing written");
    eq(fs.get(C), repl, "…the copy kept");
  }
}
