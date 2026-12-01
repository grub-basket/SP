// Run via `node scripts/tests/run.mjs`.
// 0.615.0: the visible key copy (`_stashpad-key.stashkey`) next to `.stashkey`.
// The headline guarantee under test: making copies never deletes, moves or
// rewrites the original `.stashkey`.
import {
  FolderKeystore, KEYFILE_NAME, KEY_COPY_NAME, KEY_COPY_TMP, KEY_COPY_BAK, COPY_STALE_MS,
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
  await new FolderKeystore(app).write("F", old);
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
  await new FolderKeystore(app).write("F", key("K", "2026-01-01T00:00:00.000Z", { rev: 4 }));   // built on a stale copy
  eq(JSON.parse(fs.get(P)!).rev, 8, "write's rev is one above the highest on disk (7), not its own base (4)");
  eq(fs.get(C), fs.get(P), "both files carry the new rev");
}

// ---- write: never replaces a readable copy that holds a DIFFERENT key ----
{
  const other = json(key("OTHER", "2026-01-01T00:00:00.000Z"));
  const { app, fs } = fakeApp({ [C]: other });
  const warn = console.warn; console.warn = () => {};
  try { await new FolderKeystore(app).write("F", old); } finally { console.warn = warn; }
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
  const ks = new FolderKeystore(app);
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
  try { await new FolderKeystore(app).write("F", old); } catch { threw = true; } finally { console.warn = warn; }
  assert(!threw, "a copy failure doesn't throw");
  assert(fs.has(P) && JSON.parse(fs.get(P)!).keyId === "K", "primary written despite copy failure");
  assert(!fs.has(C), "no half copy");
}

// ---- write: a failing PRIMARY still throws (unchanged behaviour) ----
{
  const { app } = fakeApp({}, [`${P}.tmp`]);
  let threw = false;
  try { await new FolderKeystore(app).write("F", old); } catch { threw = true; }
  assert(threw, "a primary failure still throws");
}

// ---- read / hasFile ----
{
  const { app } = fakeApp({ [C]: json(old) });
  const ks = new FolderKeystore(app);
  eq((await ks.read("F"))?.keyId, "K", "read finds a copy-only key (Obsidian Sync device)");
  assert(await ks.hasFile("F"), "hasFile sees a copy-only key");
}
{
  const { app } = fakeApp({ [P]: json(old), [C]: json(newer) });
  eq((await new FolderKeystore(app).readWithSource("F"))?.from, "copy", "read uses the newer copy");
}
{
  const { app } = fakeApp({ [P]: json(old), [C]: "{ not json" });
  eq((await new FolderKeystore(app).readWithSource("F"))?.from, "primary", "a corrupt copy falls back to .stashkey");
}
{
  const { app } = fakeApp({ [P]: "{ not json", [C]: json(old) });
  eq((await new FolderKeystore(app).readWithSource("F"))?.from, "copy", "a corrupt .stashkey falls back to the copy");
}
{
  const { app } = fakeApp({});
  assert(!(await new FolderKeystore(app).hasFile("F")), "hasFile false with neither");
}

// ---- ensureCopy: the backfill. NEVER touches the primary. ----
{
  const raw = json(old);
  const { app, fs, log } = fakeApp({ [P]: raw, [N]: "note" });
  eq(await new FolderKeystore(app).ensureCopy("F"), "created", "missing copy → created");
  eq(fs.get(C), raw, "copy gets the primary's exact bytes");
  eq(fs.get(P), raw, "primary unchanged");
  eq(mutations(log, P), [], "primary never written, renamed or removed");
}
{
  // Leftover: renamed/removed on another device; only hidden files stayed behind.
  const { app, fs, log } = fakeApp({ [P]: json(old), "F/.stashpad-structure.json": "{}", "F/.stashpad/log/x.jsonl": "" });
  eq(await new FolderKeystore(app).ensureCopy("F"), "skipped", "folder with only hidden files → no copy");
  assert(!fs.has(C), "no copy synced back into a dead folder");
  eq(writesOnly(log).filter((l) => !l.startsWith("list ")), [], "no writes at all");
}
{
  // A live raw-encrypted folder (bundle, no notes) still gets its copy.
  const { app, fs } = fakeApp({ [P]: json(old), "F/F.stashenc": "x", "F/F.stashmeta": "{}" });
  eq(await new FolderKeystore(app).ensureCopy("F"), "created", "raw-encrypted folder → created");
  assert(fs.has(C), "raw-encrypted folder gets the copy");
}
{
  const raw = json(old);
  const { app, fs, log } = fakeApp({ [P]: raw, [C]: raw });
  eq(await new FolderKeystore(app).ensureCopy("F"), "current", "identical copy → current");
  eq(writesOnly(log), [], "current → no writes at all");
  eq(fs.get(P), raw, "primary unchanged");
}
{
  const { app, fs, log } = fakeApp({ [P]: json(old), [C]: json(newer) });
  eq(await new FolderKeystore(app).ensureCopy("F"), "current", "newer copy (from another device) is left alone");
  eq(fs.get(C), json(newer), "newer copy unchanged");
  eq(mutations(log, P), [], "primary untouched");
}
{
  // An older-LOOKING copy is not overwritten either: with a skewed clock it may be
  // the other device's newer change (e.g. a removed recovery password).
  const olderCopy = key("K", "2025-01-01T00:00:00.000Z");
  const { app, fs, log } = fakeApp({ [P]: json(newer), [C]: json(olderCopy) });
  eq(await new FolderKeystore(app).ensureCopy("F"), "current", "older-looking readable copy → left alone");
  eq(fs.get(C), json(olderCopy), "copy not overwritten");
  eq(writesOnly(log), [], "no writes at all");
}
{
  const other = json(key("OTHER", "2020-01-01T00:00:00.000Z"));
  const warn = console.warn; console.warn = () => {};
  const { app, fs, log } = fakeApp({ [P]: json(old), [C]: other });
  try { eq(await new FolderKeystore(app).ensureCopy("F"), "current", "copy with a different key → left alone"); } finally { console.warn = warn; }
  eq(fs.get(C), other, "a copy holding another key is never overwritten");
  eq(mutations(log, P), [], "primary untouched");
}
{
  const warn = console.warn; console.warn = () => {};
  const { app, fs } = fakeApp({ [P]: json(old), [C]: "{ half-synced" }, [], { [C]: Date.now() - 1000 });
  try { eq(await new FolderKeystore(app).ensureCopy("F"), "skipped", "recently-changed unreadable copy (maybe mid-sync) → skipped"); } finally { console.warn = warn; }
  eq(fs.get(C), "{ half-synced", "unreadable copy left alone while it may be syncing");
}
{
  const raw = json(old);
  const warn = console.warn; console.warn = () => {};
  const { app, fs, log } = fakeApp({ [P]: raw, [C]: "{ damaged" }, [], { [C]: Date.now() - COPY_STALE_MS - 60_000 });
  try { eq(await new FolderKeystore(app).ensureCopy("F"), "repaired", "long-unreadable copy → repaired"); } finally { console.warn = warn; }
  eq(fs.get(C), raw, "repaired copy = primary bytes");
  eq(mutations(log, P), [], "primary untouched on repair");
}
{
  const { app, fs } = fakeApp({ [C]: json(old) });
  eq(await new FolderKeystore(app).ensureCopy("F"), "skipped", "copy-only device → skipped");
  assert(!fs.has(P), "ensureCopy never creates a .stashkey");
}
{
  const { app, fs } = fakeApp({ [P]: "{ corrupt" });
  eq(await new FolderKeystore(app).ensureCopy("F"), "skipped", "unreadable primary → skipped");
  assert(!fs.has(C), "an unreadable key is never copied");
  eq(fs.get(P), "{ corrupt", "unreadable primary left alone");
}

// ---- remove (remove-encryption): both go, or the folder would look encrypted ----
{
  const { app, fs } = fakeApp({ [P]: json(old), [C]: json(old) });
  await new FolderKeystore(app).remove("F");
  assert(!fs.has(P) && !fs.has(C), "remove deletes .stashkey and the copy");
}
