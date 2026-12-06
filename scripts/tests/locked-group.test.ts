// Run via `node scripts/tests/run.mjs`.
// 0.636.0: secure folders step 8, split locked subtrees (src/locked-group.ts).
// REAL crypto, a fake vault adapter: the format (index + parts, what binds a
// part to its group), a damaged / swapped / missing part costing one entry,
// the write order (nothing referenced until the index exists), and
// "Split into separate files" on one bundle: done, again, cut short and
// finished, cut short and dropped, a non-note bundle, a wrong key, a bad write.
import {
  sealGroup, openGroupIndex, writeGroup, readGroupEntries, readLockedEntries, readLockedZip, groupIdOf, groupDirFor, partPath, sealRemainderIndex,
  isGroupIndex, isLockedSubtreeFile, lockedSubtreeFiles, snapshotLockedSubtree, restoreLockedSnapshot, removeGroupDir,
  splitOneBundle, splitTmpPath, isParkedOneFileBundle, setGroupDirLocator, lockedSubtreeOpensFully, LOCKED_PARTS_DIR, OLD_BUNDLES_DIR,
  type GroupAdapter,
} from "../../src/locked-group";
import { encryptWithKey } from "../../src/stash-crypto";
import { zipFiles, unzipFiles } from "../../src/zip";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const rnd = (): Uint8Array => crypto.getRandomValues(new Uint8Array(32));
const enc = new TextEncoder();
const same = (a: Uint8Array | null | undefined, b: Uint8Array | null | undefined): boolean => !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]);
const K = rnd();
const OTHER = rnd();

function fakeAdapter() {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>();
  const hooks = { corruptWritesTo: null as RegExp | null, failRenameTo: null as RegExp | null };
  const parentsOf = (p: string): string[] => { const out: string[] = []; const s = p.split("/"); for (let i = 1; i < s.length; i++) out.push(s.slice(0, i).join("/")); return out; };
  const a: GroupAdapter = {
    async exists(p) { return files.has(p) || dirs.has(p); },
    async readBinary(p) { const b = files.get(p); if (!b) throw new Error("ENOENT"); return b.slice().buffer as ArrayBuffer; },
    async writeBinary(p, d) {
      for (const q of parentsOf(p)) if (!dirs.has(q)) throw new Error(`no folder ${q}`);
      let b = new Uint8Array(d.slice(0));
      if (hooks.corruptWritesTo?.test(p) && b.length) { b = b.slice(); b[b.length - 1] ^= 1; }
      files.set(p, b);
    },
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
      if (hooks.failRenameTo?.test(to)) throw new Error("rename refused");
      if (files.has(to) || dirs.has(to)) throw new Error("exists");
      if (files.has(from)) { files.set(to, files.get(from)!); files.delete(from); return; }
      if (!dirs.has(from)) throw new Error("ENOENT");
      for (const f of [...files.keys()]) if (f.startsWith(`${from}/`)) { files.set(to + f.slice(from.length), files.get(f)!); files.delete(f); }
      for (const d of [...dirs]) if (d === from || d.startsWith(`${from}/`)) { dirs.delete(d); dirs.add(to + d.slice(from.length)); }
      for (const q of parentsOf(to)) dirs.add(q);
    },
  };
  return { a, files, dirs, hooks };
}

const manifest = enc.encode(JSON.stringify({ stashSchema: 1, notes: 2 }));
const PIC = crypto.getRandomValues(new Uint8Array(5000));
const entries = (): Record<string, Uint8Array> => ({
  "manifest.json": manifest,
  "notes/a.md": enc.encode("---\nid: a\nparent: __root__\n---\nAlpha body"),
  "notes/b.md": enc.encode("---\nid: b\nparent: a\n---\nBeta body"),
  "attachments/pic.png": PIC.slice(),
});
const sameEntries = (x: Record<string, Uint8Array>, y: Record<string, Uint8Array>): boolean =>
  Object.keys(x).length === Object.keys(y).length && Object.keys(x).every((k) => same(x[k], y[k]));

// ---- format ----
{
  const g = await sealGroup(entries(), K);
  assert(isGroupIndex(g.index) && isLockedSubtreeFile(g.index), "an index is recognised");
  eq(groupIdOf(g.index), g.groupId, "the plain group id reads without the key");
  eq(g.parts.length, 3, "manifest.json is inline; notes and the attachment get a part each");
  for (const p of g.parts) eq(groupIdOf(p.bytes), g.groupId, "each part carries the group id");
  const idx = await openGroupIndex(g.index, K);
  eq(idx.entries.map((e) => e.name), ["attachments/pic.png", "manifest.json", "notes/a.md", "notes/b.md"], "entries in a stable order");
  let threw = false; try { await openGroupIndex(g.index, OTHER); } catch { threw = true; }
  assert(threw, "another key doesn't open the index");
  // The plain group id is authenticated: point the index at another group.
  const g2 = await sealGroup(entries(), K);
  const forged = g.index.slice(); forged.set(new TextEncoder().encode(g2.groupId), 10);
  threw = false; try { await openGroupIndex(forged, K); } catch { threw = true; }
  assert(threw, "an index edited to name another group doesn't open");
  const plain = new TextDecoder("latin1").decode(g.index) + g.parts.map((p) => new TextDecoder("latin1").decode(p.bytes)).join("");
  assert(!plain.includes("Alpha body") && !plain.includes("notes/a.md") && !plain.includes("pic.png"), "no text or entry name in the clear");
}

// ---- write / read / damage ----
{
  const { a, files, hooks } = fakeAdapter();
  await a.mkdir("F");
  const r = await writeGroup(a, "F/x.stashenc", entries(), K);
  eq(r.groupDir, `F/${LOCKED_PARTS_DIR}/${r.groupId}`, "parts go in <dir>/_locked/<group id>");
  eq(r.parts, 3, "three parts written");
  const back = await readLockedEntries(a, "F/x.stashenc", K);
  assert(back.split && back.damaged.length === 0 && sameEntries(back.entries, entries()), "reads back the same entries, byte for byte");
  const zip = await readLockedZip(a, "F/x.stashenc", K);
  assert(sameEntries(await unzipFiles(zip), entries()), "readLockedZip rebuilds the same package");
  const files0 = await lockedSubtreeFiles(a, "F/x.stashenc");
  eq(files0.length, 4, "lockedSubtreeFiles: the index and three parts");

  // A damaged part costs exactly that entry.
  const p1 = partPath(r.groupDir, 1);
  const saved = files.get(p1)!.slice();
  const bad = saved.slice(); bad[bad.length - 5] ^= 0xff; files.set(p1, bad);
  const dmg = await readGroupEntries(a, "F/x.stashenc", K);
  eq(dmg.damaged.length, 1, "one damaged part → one lost entry");
  eq(Object.keys(dmg.entries).length, 3, "the other three entries still open");
  let threw = false; try { await readLockedZip(a, "F/x.stashenc", K); } catch { threw = true; }
  assert(threw, "an export refuses a group with a damaged part");
  eq(dmg.missing.length, 0, "a damaged part isn't counted as missing");
  assert(!(await lockedSubtreeOpensFully(a, "F/x.stashenc", K)), "a group with a damaged part doesn't open fully");
  // A missing part, too, and told apart (an unlock waits for it).
  files.delete(p1);
  const miss = await readGroupEntries(a, "F/x.stashenc", K);
  eq([miss.damaged.length, miss.missing.length], [1, 1], "a missing part → one lost entry, counted as missing");
  // A part from another group under the same number doesn't pass.
  const other = await sealGroup(entries(), K);
  files.set(p1, other.parts[1].bytes);
  eq((await readGroupEntries(a, "F/x.stashenc", K)).damaged.length, 1, "another group's part is refused");
  // Swapping two parts of the same group doesn't pass either.
  files.set(p1, saved);
  const p2 = partPath(r.groupDir, 2);
  const s2 = files.get(p2)!;
  files.set(p2, saved); files.set(p1, s2);
  eq((await readGroupEntries(a, "F/x.stashenc", K)).damaged.length, 2, "swapped parts are both refused");
  files.set(p1, saved); files.set(p2, s2);
  eq((await readGroupEntries(a, "F/x.stashenc", K)).damaged.length, 0, "put back: all open again");
  assert(await lockedSubtreeOpensFully(a, "F/x.stashenc", K) && !(await lockedSubtreeOpensFully(a, "F/x.stashenc", OTHER)), "opens fully with its key only");

  // A bad write: nothing is left referencing anything, and it says so.
  hooks.corruptWritesTo = /\.stashpart$/;
  threw = false; try { await writeGroup(a, "F/y.stashenc", entries(), K); } catch { threw = true; }
  hooks.corruptWritesTo = null;
  assert(threw, "a part that doesn't read back fails the write");
  assert(!files.has("F/y.stashenc"), "no index is left after a failed write");
  eq([...files.keys()].filter((p) => p.startsWith(`F/${LOCKED_PARTS_DIR}/`) && !p.startsWith(r.groupDir)).length, 0, "and its parts are removed");
  hooks.corruptWritesTo = /y\.stashenc$/;
  threw = false; try { await writeGroup(a, "F/y.stashenc", entries(), K); } catch { threw = true; }
  hooks.corruptWritesTo = null;
  assert(threw && !files.has("F/y.stashenc"), "an index that doesn't read back is removed too");

  // Refuses to write over an existing file.
  threw = false; try { await writeGroup(a, "F/x.stashenc", entries(), K); } catch { threw = true; }
  assert(threw, "never writes over an existing locked file");

  // Snapshot + restore puts every file back, parts before the index.
  const snap = await snapshotLockedSubtree(a, "F/x.stashenc", "F/x.stashmeta");
  assert(!!snap && snap.files.length === 4, "snapshot: index + three parts (no sidecar here)");
  await a.remove("F/x.stashenc");
  await removeGroupDir(a, r.groupDir);
  assert(!(await a.exists(r.groupDir)) && !(await a.exists(`F/${LOCKED_PARTS_DIR}`)), "removeGroupDir also tidies an emptied _locked");
  await restoreLockedSnapshot(a, snap!, "F/x.stashenc");
  assert(sameEntries((await readLockedEntries(a, "F/x.stashenc", K)).entries, entries()), "restored group opens the same");

  // An index moved on its own still finds its parts through the locator.
  await a.mkdir("G");
  await a.rename("F/x.stashenc", "G/x.stashenc");
  eq((await readLockedEntries(a, "G/x.stashenc", K)).damaged.length, 3, "without the locator a moved index finds no parts");
  setGroupDirLocator((id) => (id === r.groupId ? r.groupDir : null));
  eq((await readLockedEntries(a, "G/x.stashenc", K)).damaged.length, 0, "with it, the parts are found where they are");
  setGroupDirLocator(() => "Elsewhere/not-a-group-dir");
  eq((await readLockedEntries(a, "G/x.stashenc", K)).damaged.length, 3, "a locator answer that isn't a _locked/<id> folder is ignored");
  setGroupDirLocator(null);
}

// ---- "Split into separate files" on one bundle ----
async function classic(a: GroupAdapter, path: string, ents: Record<string, Uint8Array>, key = K): Promise<Uint8Array> {
  const zip = await zipFiles(Object.entries(ents).map(([name, data]) => ({ name, data })));
  const blob = await encryptWithKey(zip, key);
  await a.writeBinary(path, blob.slice().buffer as ArrayBuffer);
  return blob;
}
{
  const { a, files, hooks } = fakeAdapter();
  await a.mkdir("F");
  const blob = await classic(a, "F/n.stashenc", entries());
  await a.writeBinary("F/n.stashmeta", enc.encode('{"v":1}').buffer as ArrayBuffer);
  const r = await splitOneBundle(a, "F/n.stashenc", K);
  eq(r.outcome, "done", "a one-file bundle is split");
  eq(r.parkedAt, `F/${OLD_BUNDLES_DIR}/${groupIdOf(files.get("F/n.stashenc")!)}.stashold`, "the old bundle is parked as <new group id>.stashold (no title in the name)");
  assert(same(files.get(r.parkedAt!), blob) && isParkedOneFileBundle(files.get(r.parkedAt!)!), "parked bytes unchanged");
  assert(![...files.keys()].some((k) => k.endsWith(".stasholdmeta")) && files.has("F/n.stashmeta"), "no sidecar copy parked; the sidecar stays with the handle");
  assert(!files.has(splitTmpPath("F/n.stashenc")), "no temporary index left");
  const back = await readLockedEntries(a, "F/n.stashenc", K);
  assert(back.split && sameEntries(back.entries, entries()), "the same path now opens split, same entries");
  eq((await splitOneBundle(a, "F/n.stashenc", K)).outcome, "already", "running again: already split");

  // Cut short after parking: the temporary index is finished.
  const blob2 = await classic(a, "F/m.stashenc", entries());
  const mg = await writeGroup(a, splitTmpPath("F/m.stashenc"), entries(), K);
  await a.rename("F/m.stashenc", `F/${OLD_BUNDLES_DIR}/${mg.groupId}.stashold`);
  eq((await splitOneBundle(a, "F/m.stashenc", K)).outcome, "resumed", "a split cut short after parking is finished");
  assert(sameEntries((await readLockedEntries(a, "F/m.stashenc", K)).entries, entries()) && same(files.get(`F/${OLD_BUNDLES_DIR}/${mg.groupId}.stashold`), blob2), "finished: opens split, old copy parked");
  // A leftover temporary index whose bundle was since unlocked or deleted (no
  // parked copy): dropped, never brought back.
  const stale = await writeGroup(a, splitTmpPath("F/s.stashenc"), entries(), K);
  eq((await splitOneBundle(a, "F/s.stashenc", K)).outcome, "missing", "a stale leftover with no parked copy: not resumed");
  assert(!files.has(splitTmpPath("F/s.stashenc")) && !files.has("F/s.stashenc") && !(await a.exists(stale.groupDir)), "and dropped");
  // A parked copy that doesn't hold the same notes: both kept, nothing renamed.
  const odd = await writeGroup(a, splitTmpPath("F/q.stashenc"), entries(), K);
  await classic(a, `F/${OLD_BUNDLES_DIR}/${odd.groupId}.stashold`, { ...entries(), "notes/extra.md": enc.encode("x") });
  eq((await splitOneBundle(a, "F/q.stashenc", K)).outcome, "failed", "a parked copy that doesn't match: failed");
  assert(files.has(splitTmpPath("F/q.stashenc")) && !files.has("F/q.stashenc"), "both kept, nothing renamed");
  // Round 3: a new lock took the name of a split cut short after parking: the
  // leftover holds OTHER notes, so it's kept (never discarded) and the run fails.
  await classic(a, "F/q.stashenc", entries());
  eq((await splitOneBundle(a, "F/q.stashenc", K)).outcome, "failed", "a leftover of other notes under a taken name: failed");
  assert(files.has(splitTmpPath("F/q.stashenc")) && (await readGroupEntries(a, splitTmpPath("F/q.stashenc"), K)).damaged.length === 0, "the leftover and its parts are kept");

  // Round 3: the remainder index after "Unlock what's here" lists only the
  // unread entries (plus the inline manifest), same group, same part numbers.
  {
    const g = await writeGroup(a, "F/r.stashenc", entries(), K);
    const full = (await readGroupEntries(a, "F/r.stashenc", K)).index;
    const rem = await sealRemainderIndex(full, ["notes/b.md"], K);
    eq(groupIdOf(rem), g.groupId, "same group id");
    const ri = await openGroupIndex(rem, K);
    eq(ri.entries.map((e) => e.name).sort(), ["manifest.json", "notes/b.md"], "only the unread entry and the manifest");
    eq(ri.entries.find((e) => e.name === "notes/b.md")!.part, full.entries.find((e) => e.name === "notes/b.md")!.part, "same part number");
    await a.remove("F/r.stashenc");
    await a.writeBinary("F/r.stashenc", rem.slice().buffer as ArrayBuffer);
    const back = await readLockedEntries(a, "F/r.stashenc", K);
    eq(Object.keys(back.entries).sort(), ["manifest.json", "notes/b.md"], "reading the remainder gives only those");
  }

  // Cut short before parking: the leftover is dropped and the split redone.
  await classic(a, "F/k.stashenc", entries());
  const left = await writeGroup(a, splitTmpPath("F/k.stashenc"), entries(), K);
  const rk = await splitOneBundle(a, "F/k.stashenc", K);
  eq(rk.outcome, "done", "a leftover temporary index with the bundle still there: redone");
  assert(!(await a.exists(left.groupDir)), "the leftover's parts are gone");

  // Not a note package (a single locked file): kept.
  const loose = await classic(a, "F/l.stashenc", { "files/x.pdf": enc.encode("pdf") });
  eq((await splitOneBundle(a, "F/l.stashenc", K)).outcome, "not-notes", "a non-note bundle is left as it is");
  assert(same(files.get("F/l.stashenc"), loose), "untouched");
  // Another key: kept.
  const foreign = await classic(a, "F/o.stashenc", entries(), OTHER);
  eq((await splitOneBundle(a, "F/o.stashenc", K)).outcome, "wont-open", "a bundle this key doesn't open is left as it is");
  assert(same(files.get("F/o.stashenc"), foreign), "untouched");
  eq((await splitOneBundle(a, "F/gone.stashenc", K)).outcome, "missing", "nothing there: missing");

  // A bad part write: failed, bundle exactly as before, nothing new left.
  const before = await classic(a, "F/w.stashenc", entries());
  const count = files.size;
  hooks.corruptWritesTo = /\.stashpart$/;
  eq((await splitOneBundle(a, "F/w.stashenc", K)).outcome, "failed", "a bad write fails the split");
  hooks.corruptWritesTo = null;
  assert(same(files.get("F/w.stashenc"), before) && files.size === count, "bundle untouched, nothing new left");
  // Parking refused: failed, bundle in place, new files dropped.
  hooks.failRenameTo = /stashold$/;
  eq((await splitOneBundle(a, "F/w.stashenc", K)).outcome, "failed", "parking refused fails the split");
  hooks.failRenameTo = null;
  assert(same(files.get("F/w.stashenc"), before) && files.size === count, "bundle untouched, nothing new left (parking refused)");
  // Putting the new index in place refused (and so is putting the old one
  // back): failed, but the new copy is KEPT as the temporary index, so the
  // notes never exist only as a parked copy; the next run finishes it.
  hooks.failRenameTo = /w\.stashenc$/;
  eq((await splitOneBundle(a, "F/w.stashenc", K)).outcome, "failed", "the last rename refused fails the split");
  hooks.failRenameTo = null;
  assert(!files.has("F/w.stashenc") && files.has(splitTmpPath("F/w.stashenc")), "nothing at the path, the new copy kept as the temporary index");
  assert(same(files.get(`F/${OLD_BUNDLES_DIR}/${groupIdOf(files.get(splitTmpPath("F/w.stashenc"))!)}.stashold`), before), "the old bundle is parked, unchanged");
  eq((await splitOneBundle(a, "F/w.stashenc", K)).outcome, "resumed", "the next run finishes it");
  assert(sameEntries((await readLockedEntries(a, "F/w.stashenc", K)).entries, entries()), "and it opens");
  // The read-back after the rename fails (a part damaged in between): the old
  // bundle goes back to its path and the new copy is dropped.
  const before2 = await classic(a, "F/v.stashenc", entries());
  const parkedBefore = [...files.keys()].filter((k) => k.endsWith(".stashold")).length;
  const realRename = a.rename.bind(a);
  let armed = true;
  a.rename = async (from, to) => {
    await realRename(from, to);
    if (armed && to === "F/v.stashenc" && from.endsWith(".stashsplit")) {
      armed = false;
      const id = groupIdOf(files.get("F/v.stashenc")!)!;
      const p0 = partPath(groupDirFor("F/v.stashenc", id), 0);
      const b = files.get(p0)!.slice(); b[b.length - 1] ^= 1; files.set(p0, b);
    }
  };
  eq((await splitOneBundle(a, "F/v.stashenc", K)).outcome, "failed", "a read-back mismatch fails the split");
  a.rename = realRename;
  assert(same(files.get("F/v.stashenc"), before2), "the old bundle is back at its path");
  assert(!files.has(splitTmpPath("F/v.stashenc")) && [...files.keys()].filter((k) => k.endsWith(".stashold")).length === parkedBefore, "no temporary index or parked copy left");
}

// ---- round 4: what a partial unlock holds back together ----
{
  const { holdBackSet } = await import("../../src/locked-group");
  const man = enc.encode(JSON.stringify({ stashSchema: 1, companions: [{ i: 0, noteStem: "a", name: "a.edtz" }], attachmentCompanions: [{ i: 1, attName: "pic.png", name: "pic.png.edtz" }] }));
  const names = ["manifest.json", "notes/a.md", "notes/b.md", "companions/0", "companions/1", "attachments/pic.png"];
  eq([...holdBackSet(names, man, ["companions/0"])].sort(), ["companions/0", "notes/a.md"], "an unread note companion holds its note back");
  eq([...holdBackSet(names, man, ["notes/a.md"])].sort(), ["companions/0", "notes/a.md"], "an unread note holds its companion back");
  eq([...holdBackSet(names, man, ["attachments/pic.png"])].sort(), ["attachments/pic.png", "companions/1"], "an unread attachment holds its companion back");
  eq([...holdBackSet(names, man, ["companions/1"])].sort(), ["attachments/pic.png", "companions/1"], "an unread attachment companion holds its attachment back");
  eq([...holdBackSet(names, man, ["notes/b.md"])], ["notes/b.md"], "nothing else is pulled in");
  eq([...holdBackSet(names, enc.encode("not json"), ["companions/0"])], ["companions/0"], "a manifest without pairing info: just the unread entry");
}

// ---- round 5: a held-back attachment holds back the read notes naming it ----
{
  const { holdBackSet } = await import("../../src/locked-group");
  const man = enc.encode(JSON.stringify({ stashSchema: 1 }));
  const read = { "notes/a.md": enc.encode("see ![[pic.png]]"), "notes/b.md": enc.encode("nothing here"), "manifest.json": man };
  const names = [...Object.keys(read), "attachments/pic.png"];
  eq([...holdBackSet(names, man, ["attachments/pic.png"], read)].sort(), ["attachments/pic.png", "notes/a.md"], "the note naming the held attachment is held too");
  eq([...holdBackSet(names, man, ["notes/b.md"], read)], ["notes/b.md"], "a held note doesn't pull attachments it can't be seen to name");
}
