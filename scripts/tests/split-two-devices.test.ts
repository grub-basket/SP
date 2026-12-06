// Run via `node scripts/tests/run.mjs`.
// 0.643.0 (D, group 3): two devices splitting the same folder. The claim file
// (src/split-claim.ts: who may go), and splitOneBundle touching only this
// device's own files (src/locked-group.ts SplitDeviceCtx), on a fake disk:
// another device's temporary index (fresh / stale, with or without the
// bundle), the locked file replaced mid-split, the temporary index replaced
// before the rename, another device's index at the path during put-back; and
// the "stored twice" signature.
import {
  writeGroup, splitOneBundle, splitTmpPath, groupIdOf, groupDirFor, partPath, readLockedEntries, sealGroup, openGroupIndex,
  groupSignature, findStoredTwice, FOREIGN_TMP_STALE_MS, OLD_BUNDLES_DIR, type GroupAdapter, type SplitDeviceCtx,
} from "../../src/locked-group";
import {
  parseClaim, claimVerdict, claimFresh, readOtherClaims, writeClaim, removeClaim, claimPath, claimDir, CLAIM_STALE_MS,
  type SplitClaim, type ClaimSeen,
} from "../../src/split-claim";
import { encryptWithKey } from "../../src/stash-crypto";
import { zipFiles } from "../../src/zip";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
const enc = new TextEncoder();
const K = crypto.getRandomValues(new Uint8Array(32));
const same = (a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): boolean => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);

function fakeAdapter() {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const parentsOf = (p: string): string[] => { const out: string[] = []; const s = p.split("/"); for (let i = 1; i < s.length; i++) out.push(s.slice(0, i).join("/")); return out; };
  const a: GroupAdapter = {
    async exists(p) { return files.has(p) || dirs.has(p); },
    async readBinary(p) { const b = files.get(p); if (!b) throw new Error("ENOENT"); return b.slice().buffer as ArrayBuffer; },
    async writeBinary(p, d) { for (const q of parentsOf(p)) if (!dirs.has(q)) throw new Error(`no folder ${q}`); files.set(p, new Uint8Array(d.slice(0))); },
    async remove(p) { if (!files.delete(p)) throw new Error("ENOENT"); },
    async mkdir(p) { for (const q of [...parentsOf(p), p]) dirs.add(q); },
    async rmdir(p, recursive) {
      const inside = [...files.keys()].filter((f) => f.startsWith(`${p}/`));
      const sub = [...dirs].filter((d) => d.startsWith(`${p}/`));
      if (!recursive && (inside.length || sub.length)) throw new Error("not empty");
      for (const f of inside) files.delete(f);
      for (const d of sub) dirs.delete(d);
      dirs.delete(p);
    },
    async list(p) {
      const kids = (xs: Iterable<string>) => [...xs].filter((x) => x.startsWith(`${p}/`) && !x.slice(p.length + 1).includes("/"));
      return { files: kids(files.keys()), folders: kids(dirs) };
    },
    async rename(from, to) {
      if (files.has(to) || dirs.has(to)) throw new Error("exists");
      if (files.has(from)) { files.set(to, files.get(from)!); files.delete(from); for (const q of parentsOf(to)) dirs.add(q); return; }
      if (!dirs.has(from)) throw new Error("ENOENT");
      for (const f of [...files.keys()]) if (f.startsWith(`${from}/`)) { files.set(to + f.slice(from.length), files.get(f)!); files.delete(f); }
      for (const d of [...dirs]) if (d === from || d.startsWith(`${from}/`)) { dirs.delete(d); dirs.add(to + d.slice(from.length)); }
    },
  };
  return { a, files, dirs };
}

const entries = (tag = "x"): Record<string, Uint8Array> => ({
  "manifest.json": enc.encode(JSON.stringify({ stashSchema: 1, rootIds: ["a"] })),
  "notes/a.md": enc.encode(`---\nid: a\nparent: __root__\n---\nAlpha ${tag}`),
  "notes/b.md": enc.encode(`---\nid: b\nparent: a\n---\nBeta ${tag}`),
});
async function classic(a: GroupAdapter, path: string, e = entries()): Promise<Uint8Array> {
  const dir = path.slice(0, path.lastIndexOf("/"));
  if (!(await a.exists(dir))) await a.mkdir(dir);
  const bytes = await encryptWithKey(await zipFiles(Object.entries(e).map(([name, data]) => ({ name, data }))), K);
  await a.writeBinary(path, bytes.slice().buffer as ArrayBuffer);
  return bytes;
}
/** This device: knows only the ids it marked. Time is `now`; a file's age
 *  comes from `ages` (ms), unknown otherwise. */
function device(now = 1_000_000_000_000, ages: Record<string, number> = {}) {
  const mine = new Set<string>();
  const ctx: SplitDeviceCtx = {
    ours: (g) => mine.has(g),
    markOurs: (g) => { mine.add(g); },
    now: () => now,
    mtime: async (p) => (p in ages ? now - ages[p] : null),
  };
  return { ctx, mine };
}

// ---- another device's fresh temporary index next to the bundle: not touched ----
{
  const { a, files } = fakeAdapter();
  const before = await classic(a, "F/n.stashenc");
  const foreign = await writeGroup(a, splitTmpPath("F/n.stashenc"), entries(), K);
  const snapshot = new Map(files);
  const d = device(Date.now(), { [splitTmpPath("F/n.stashenc")]: 5 * 60 * 1000 });
  eq((await splitOneBundle(a, "F/n.stashenc", K, d.ctx)).outcome, "elsewhere", "a fresh foreign temp index: elsewhere");
  assert(files.size === snapshot.size && [...snapshot].every(([k, v]) => same(files.get(k), v)), "nothing changed on disk");
  assert(same(files.get("F/n.stashenc"), before) && files.has(partPath(foreign.groupDir, 0)), "bundle and the foreign parts as they were");
  // Its age unknown: same answer (never guessed stale).
  eq((await splitOneBundle(a, "F/n.stashenc", K, device().ctx)).outcome, "elsewhere", "a foreign temp index of unknown age: elsewhere");
}

// ---- another device's STALE temporary index: dropped, its parts kept; split goes on ----
{
  const { a, files } = fakeAdapter();
  await classic(a, "F/s.stashenc");
  const foreign = await writeGroup(a, splitTmpPath("F/s.stashenc"), entries(), K);
  const d = device(Date.now(), { [splitTmpPath("F/s.stashenc")]: FOREIGN_TMP_STALE_MS + 60_000 });
  const r = await splitOneBundle(a, "F/s.stashenc", K, d.ctx);
  eq(r.outcome, "done", "a stale foreign temp index doesn't hold the split up");
  assert(files.has(partPath(foreign.groupDir, 0)), "its parts are kept (Clean up decides, not a guess)");
  assert(d.mine.size === 1 && d.mine.has(groupIdOf(files.get("F/s.stashenc")!)!), "the new group is recorded as this device's");
}

// ---- the bundle gone, another device's fresh temp index (it parked its old copy): not touched ----
{
  const { a, files } = fakeAdapter();
  await classic(a, "F/g.stashenc");
  const other = device(Date.now());
  // The other device's split, stopped right after parking (its rename never ran).
  const realRename = a.rename.bind(a);
  a.rename = async (from, to) => { if (to === "F/g.stashenc") throw new Error("crash"); await realRename(from, to); };
  eq((await splitOneBundle(a, "F/g.stashenc", K, other.ctx)).outcome, "failed", "the other device's run stops after parking");
  a.rename = realRename;
  assert(!files.has("F/g.stashenc") && files.has(splitTmpPath("F/g.stashenc")), "only its temp index and parked copy are there");
  const snapshot = new Map(files);
  const me = device(Date.now(), { [splitTmpPath("F/g.stashenc")]: 60_000 });
  eq((await splitOneBundle(a, "F/g.stashenc", K, me.ctx)).outcome, "elsewhere", "this device leaves the other's unfinished split alone");
  assert(files.size === snapshot.size, "nothing changed");
  // The other device itself finishes it.
  eq((await splitOneBundle(a, "F/g.stashenc", K, other.ctx)).outcome, "resumed", "its own device finishes it");
}

// ---- this device's own leftover (crash after parking): finished here ----
{
  const { a, files } = fakeAdapter();
  await classic(a, "F/o.stashenc");
  const me = device(Date.now());
  const realRename = a.rename.bind(a);
  a.rename = async (from, to) => { if (to === "F/o.stashenc") throw new Error("crash"); await realRename(from, to); };
  await splitOneBundle(a, "F/o.stashenc", K, me.ctx);
  a.rename = realRename;
  eq((await splitOneBundle(a, "F/o.stashenc", K, me.ctx)).outcome, "resumed", "own leftover: resumed");
  assert((await readLockedEntries(a, "F/o.stashenc", K)).damaged.length === 0 && files.has("F/o.stashenc"), "and it opens");
}

// ---- the locked file replaced by sync while this device was splitting it ----
{
  const { a, files } = fakeAdapter();
  await classic(a, "F/r.stashenc");
  const foreignIndex = (await sealGroup(entries(), K)).index;
  const me = device(Date.now());
  const realWrite = a.writeBinary.bind(a);
  let armed = true;
  a.writeBinary = async (p, d) => {
    await realWrite(p, d);
    if (armed && p === splitTmpPath("F/r.stashenc")) { armed = false; files.set("F/r.stashenc", foreignIndex.slice()); }
  };
  const r = await splitOneBundle(a, "F/r.stashenc", K, me.ctx);
  a.writeBinary = realWrite;
  eq(r.outcome, "elsewhere", "the file changed under the split: elsewhere");
  assert(same(files.get("F/r.stashenc"), foreignIndex), "the other device's index is left at the path");
  assert(!files.has(splitTmpPath("F/r.stashenc")), "this device's temp index is dropped");
  const myGroup = [...me.mine][0];
  assert(!files.has(partPath(groupDirFor("F/r.stashenc", myGroup), 0)), "and its parts");
  assert(![...files.keys()].some((k) => k.includes(OLD_BUNDLES_DIR)), "nothing was parked");
}

// ---- the temporary index replaced by sync before the rename: never renamed; old bundle back ----
{
  const { a, files } = fakeAdapter();
  const before = await classic(a, "F/t.stashenc");
  const foreignTmp = (await sealGroup(entries(), K)).index;
  const me = device(Date.now());
  const realRename = a.rename.bind(a);
  a.rename = async (from, to) => {
    await realRename(from, to);
    if (from === "F/t.stashenc" && to.endsWith(".stashold")) files.set(splitTmpPath("F/t.stashenc"), foreignTmp.slice());
  };
  const r = await splitOneBundle(a, "F/t.stashenc", K, me.ctx);
  a.rename = realRename;
  eq(r.outcome, "failed", "a replaced temp index fails the split");
  assert(same(files.get("F/t.stashenc"), before), "the old bundle is back at its path");
  assert(same(files.get(splitTmpPath("F/t.stashenc")), foreignTmp), "the other device's temp index is left as it is");
  const myGroup = [...me.mine][0];
  assert(files.has(partPath(groupDirFor("F/t.stashenc", myGroup), 0)), "this split's parts stay too (foreign files seen: nothing removed on a guess)");
}

// ---- put-back finds another device's index at the path: never moves it ----
{
  const { a, files } = fakeAdapter();
  await classic(a, "F/p.stashenc");
  const foreignIndex = (await sealGroup(entries(), K)).index;
  const me = device(Date.now());
  const realRename = a.rename.bind(a);
  a.rename = async (from, to) => {
    await realRename(from, to);
    // Right after this split's index lands, sync puts the other device's there.
    if (to === "F/p.stashenc" && from.endsWith(".stashsplit")) files.set("F/p.stashenc", foreignIndex.slice());
  };
  const r = await splitOneBundle(a, "F/p.stashenc", K, me.ctx);
  a.rename = realRename;
  eq(r.outcome, "failed", "read-back of a foreign index fails");
  assert(same(files.get("F/p.stashenc"), foreignIndex), "the foreign index is never moved");
  const myGroup = [...me.mine][0];
  assert(files.has(`F/${OLD_BUNDLES_DIR}/${myGroup}.stashold`), "the old bundle stays parked (never zero copies)");
}

// ---- markOurs comes before anything is written for the group ----
{
  const { a } = fakeAdapter();
  await classic(a, "F/m.stashenc");
  const marked: string[] = [];
  let firstWriteSawMark = false;
  const ctx: SplitDeviceCtx = { ours: (g) => marked.includes(g), markOurs: (g) => { marked.push(g); }, now: () => Date.now(), mtime: async () => null };
  const realWrite = a.writeBinary.bind(a);
  a.writeBinary = async (p, d) => { if (p.endsWith(".stashpart") && !firstWriteSawMark) firstWriteSawMark = marked.length === 1 && p.includes(marked[0]); await realWrite(p, d); };
  eq((await splitOneBundle(a, "F/m.stashenc", K, ctx)).outcome, "done", "split");
  assert(firstWriteSawMark, "the group id was this device's before its first part was written");
}

// ---- without a device context: single-device behaviour as before ----
{
  const { a } = fakeAdapter();
  await classic(a, "F/z.stashenc");
  await writeGroup(a, splitTmpPath("F/z.stashenc"), entries(), K);
  eq((await splitOneBundle(a, "F/z.stashenc", K)).outcome, "done", "no context: a leftover is dropped and the split done, as in 0.636.0");
}

// ---- stored twice ----
{
  const g1 = await openGroupIndex((await sealGroup(entries("one"), K)).index, K);
  const g2 = await openGroupIndex((await sealGroup(entries("one"), K)).index, K);
  const g3 = await openGroupIndex((await sealGroup(entries("three"), K)).index, K);
  assert(g1.groupId !== g2.groupId, "two separate splits");
  eq(groupSignature(g1), groupSignature(g2), "the same notes: the same signature");
  assert(groupSignature(g1) !== groupSignature(g3), "other notes: another signature");
  eq(findStoredTwice([{ path: "F/b.stashenc", signature: groupSignature(g1) }, { path: "F/a (1).stashenc", signature: groupSignature(g2) }, { path: "F/c.stashenc", signature: groupSignature(g3) }]),
    [["F/a (1).stashenc", "F/b.stashenc"]], "one pair found, paths sorted");
  eq(findStoredTwice([]), [], "none");
}

// ---- the claim ----
{
  const now = 1_700_000_000_000;
  const c = (device: string, startedAt: number, refreshedAt = startedAt): SplitClaim => ({ v: 1, device, name: `${device} name`, startedAt, refreshedAt });
  const seen = (claim: SplitClaim | null, mtime: number | null = null): ClaimSeen => ({ path: "F/_old-bundles/x.stashclaim", claim, mtime });
  eq(parseClaim("nope"), null, "not JSON");
  eq(parseClaim(JSON.stringify({ v: 1, device: "d" })), null, "no start");
  eq(parseClaim(JSON.stringify({ v: 1, device: "d", startedAt: 5 })), { v: 1, device: "d", name: "d", startedAt: 5, refreshedAt: 5 }, "name and refresh default");
  eq(claimVerdict(null, [], now), { go: true }, "nobody else: go");
  eq(claimVerdict(null, [seen(c("b", now - 60_000))], now), { go: false, by: { name: "b name", startedAt: now - 60_000 } }, "another device's fresh claim refuses, named");
  eq(claimVerdict(null, [seen(c("b", now - 3 * 3600_000))], now), { go: true }, "a stale claim doesn't");
  eq(claimVerdict(null, [seen(c("b", now - 3 * 3600_000, now - 10 * 60_000))], now).go, false, "an old start refreshed lately still holds");
  assert(!claimFresh(seen(c("b", now - CLAIM_STALE_MS)), now) && claimFresh(seen(c("b", now - CLAIM_STALE_MS + 1)), now), "2 hours exactly is stale");
  const me = c("a", now - 20_000);
  eq(claimVerdict(me, [seen(c("b", now - 10_000))], now), { go: true }, "written at once: the earlier start goes ahead");
  eq(claimVerdict(me, [seen(c("b", now - 30_000))], now).go, false, "the other started first: this one stops");
  eq(claimVerdict(c("b", now), [seen(c("a", now))], now).go, false, "a tie: the lower device id goes ahead (a)");
  eq(claimVerdict(c("a", now), [seen(c("b", now))], now).go, true, "a tie: a goes ahead");
  eq(claimVerdict(me, [seen(null, now - 60_000)], now), { go: false, by: { name: "another device", startedAt: null } }, "an unreadable recent claim refuses");
  eq(claimVerdict(me, [seen(null, null)], now).go, false, "an unreadable claim of unknown age refuses");
  eq(claimVerdict(me, [seen(null, now - 3 * 3600_000)], now).go, true, "an unreadable old one doesn't");
}

// ---- claim files on disk ----
{
  const { a, files, dirs } = fakeAdapter();
  await a.mkdir("F");
  const now = Date.now();
  await writeClaim(a, "F", { v: 1, device: "desktop-ab12", name: "Laptop", startedAt: now, refreshedAt: now });
  await writeClaim(a, "F", { v: 1, device: "phone-zz99", name: "Phone", startedAt: now - 5, refreshedAt: now - 5 });
  eq(claimPath("F", "desktop-ab12"), "F/_old-bundles/split-desktop-ab12.stashclaim", "path");
  eq(claimPath("F", "../x y"), "F/_old-bundles/split-___x_y.stashclaim", "a device id never escapes its folder");
  const others = await readOtherClaims(a, "F", "desktop-ab12", async () => null);
  eq(others.map((o) => o.claim?.device), ["phone-zz99"], "own claim left out");
  // Own claim under a conflict-copy name: still own.
  files.set("F/_old-bundles/split-desktop-ab12 (1).stashclaim", files.get(claimPath("F", "desktop-ab12"))!.slice());
  eq((await readOtherClaims(a, "F", "desktop-ab12", async () => null)).length, 1, "own claim under another name left out");
  await removeClaim(a, "F", "desktop-ab12");
  assert(!files.has(claimPath("F", "desktop-ab12")), "removed");
  await removeClaim(a, "F", "phone-zz99");
  files.delete("F/_old-bundles/split-desktop-ab12 (1).stashclaim");
  await removeClaim(a, "F", "nobody");
  assert(!dirs.has(claimDir("F")), "an emptied _old-bundles is tidied");
  eq(await readOtherClaims(a, "F", "x", async () => null), [], "no folder: none");
}
