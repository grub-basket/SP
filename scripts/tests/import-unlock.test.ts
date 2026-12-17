// Run via `node scripts/tests/run.mjs`.
// 0.648.0 (continuous review, round 1): the importer and the unlock / restore
// paths against an in-memory vault (fake-app.ts, REAL crypto):
// - an unlock / encrypted-trash restore is all or nothing: a note that won't
//   write leaves the locked copy untouched and removes what was written;
// - untrusted imports ignore companion records (a raw `.md` "companion");
// - numeric ids / parents, a non-string attachments entry, a renamed file name
//   with a `/` in the id, a note without an id;
// - unzipCapsProblem; lockedSnapshotInPlace.
import { fakeApp } from "./fake-app";
import { importFromFileMap, noteEditedSince } from "../../src/stash-package";
import { unlockBundle, restoreDeleted, restorePlaintextDeleted, IncompleteImportError, LockedFileReplacedError, readFolderSubtreeNodes } from "../../src/encryption-ops";
import { encryptWithKey } from "../../src/stash-crypto";
import { zipFiles, unzipFiles, unzipCapsProblem, OWN_BUNDLE_CAPS, UNTRUSTED_CAPS } from "../../src/zip";
import { snapshotLockedSubtree, lockedSnapshotInPlace, writeGroup, groupIdOf, isGroupIndex } from "../../src/locked-group";
import { LockedFiles } from "../../src/locked-files";
import { parentIsIn } from "../../src/parent-here";
import { zipSync } from "fflate";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
const te = new TextEncoder();
const K = crypto.getRandomValues(new Uint8Array(32));
const manifest = (extra: Record<string, unknown> = {}): Uint8Array => te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r1"], ...extra }));
const note = (fm: string, body = "text"): Uint8Array => te.encode(`---\n${fm}\n---\n${body}\n`);

async function expectThrow(p: Promise<unknown>, cls: Function | null, msg: string): Promise<Error> {
  try { await p; } catch (e) { if (cls) assert(e instanceof cls, `${msg}: wrong error ${(e as Error)?.constructor?.name}: ${(e as Error)?.message}`); return e as Error; }
  assert(false, `${msg}: expected a throw`);
  throw new Error("unreachable");
}

// ---- untrusted imports ignore companion records ----
{
  const f = fakeApp(); f.mkdirs("D");
  const entries = {
    "manifest.json": manifest({ companions: [{ i: 0, noteStem: "a", name: "a-x.md" }], attachmentCompanions: [{ i: 1, attName: "p.png", name: "p.png.md" }] }),
    "notes/a.md": note("id: a\nparent: __root__"),
    "attachments/p.png": new Uint8Array([1, 2, 3]),
    "companions/0": te.encode("---\nid: evil\npinned: true\n---\nX"),
    "companions/1": te.encode("---\nid: evil2\n---\nY"),
  };
  const s = await importFromFileMap(f.app, entries, "D", new Set(), { stripReserved: true });
  eq(s.notesWritten, 1, "untrusted: the note itself lands");
  assert(!f.files.has("D/a-x.md"), "untrusted: no raw note from a companion record");
  assert(![...f.files.keys()].some((p) => p.endsWith(".png.md")), "untrusted: no attachment companion");
  const g = fakeApp(); g.mkdirs("D");
  await importFromFileMap(g.app, entries, "D", new Set(), {});
  assert(g.files.has("D/a-x.md"), "trusted (own bundle): note companions still restored");
}

// ---- review round 2 (H): `..` inside one file name is an ordinary name ----
{
  const { safeZipEntryName } = await import("../../src/stash-package");
  eq(safeZipEntryName("final..png"), "final..png", "`..` inside a name is kept");
  eq(safeZipEntryName("a..b..c.md"), "a..b..c.md", "several `..` inside a name are kept");
  eq(safeZipEntryName("../../etc/passwd"), "passwd", "directories are still dropped");
  eq(safeZipEntryName(".."), "", "a whole `..` is refused");
  eq(safeZipEntryName("x/.."), "", "a trailing `..` segment is refused");
  eq(safeZipEntryName("."), "", "a whole `.` is refused");
  eq(safeZipEntryName("   "), "", "spaces only: refused");
  eq(safeZipEntryName(" spaced.png"), " spaced.png", "the name is kept as it is (no trimming)");
  // A lock bundled and purged `final..png`; the unlock must bring it back.
  const f = fakeApp(); f.mkdirs("D");
  const png = new Uint8Array([137, 80, 78, 71, 1, 2, 3]);
  const s = await importFromFileMap(f.app, {
    "manifest.json": manifest(),
    "notes/a.md": note("id: r1\nparent: __root__\nattachments:\n  - \"final..png\"", "![[final..png]]"),
    "attachments/final..png": png,
  }, "D", new Set(), {});
  eq(s.warnings, [], "no warnings");
  assert([...f.files.keys()].some((p) => p.endsWith("/final..png")), `the attachment named with \`..\` was written (${[...f.files.keys()].join(", ")})`);
  // A truly unusable name is skipped WITH a warning, so an unlock refuses.
  const g = fakeApp(); g.mkdirs("D");
  const s2 = await importFromFileMap(g.app, {
    "manifest.json": manifest(),
    "notes/a.md": note("id: r1\nparent: __root__"),
    "attachments/..": png,
  }, "D", new Set(), {});
  assert(s2.warnings.some((w) => w.includes("Skipped attachment")), `an unusable attachment name is reported (${JSON.stringify(s2.warnings)})`);
}

// ---- numeric ids and parents ----
{
  const f = fakeApp(); f.mkdirs("D");
  // A bare all-digit id clashes with the folder's "7" → renamed; its child
  // (parent: 7, a YAML number) follows the RENAMED parent, not the other note.
  const s = await importFromFileMap(f.app, {
    "manifest.json": manifest(),
    "notes/p.md": note("id: 7\nparent: __root__"),
    "notes/c.md": note("id: c1\nparent: 7"),
  }, "D", new Set(["7"]), {});
  eq(s.collisionsRenamed, 1, "numeric id: clash detected");
  const renamed = s.idRemap["7"];
  assert(typeof renamed === "string" && renamed !== "7" && renamed.startsWith("7-"), `numeric id renamed (${renamed})`);
  const child = s.notePaths.find((p) => f.text(p)!.includes("c1"))!;
  eq(String(f.fm(child).parent), renamed, "numeric parent: follows the renamed parent inside the bundle");
}

// ---- a non-string attachments entry, a `/` in an id, a note with no id ----
{
  const f = fakeApp(); f.mkdirs("D");
  const s = await importFromFileMap(f.app, {
    "manifest.json": manifest(),
    "notes/n.md": note("id: a/b\nparent: __root__\nattachments:\n  - [[x.png]]"),
    "notes/m.md": note("parent: __root__"),
  }, "D", new Set(["a/b"]), {});
  eq(s.warnings, [], "no warnings (nested-list attachment kept, id-less note given an id)");
  eq(s.notesWritten, 2, "both notes written");
  for (const p of s.notePaths) assert(p.startsWith("D/") && !p.slice(2).includes("/"), `renamed file stays directly in the folder (${p})`);
  const m = s.notePaths.find((p) => p.endsWith("/m.md"));
  assert(!!m && typeof f.fm(m).id === "string" && (f.fm(m).id as string).length > 0, "trusted: a note without an id comes back with a fresh one, same name");
  const u = fakeApp(); u.mkdirs("D");
  const su = await importFromFileMap(u.app, { "manifest.json": manifest(), "notes/m.md": note("parent: __root__") }, "D", new Set(), { stripReserved: true });
  eq(su.notesWritten, 0, "untrusted: a note without an id is skipped");
  eq(su.warnings.length, 1, "untrusted: and warned");
}

// ---- createdPaths lists every file the import made ----
{
  const f = fakeApp(); f.mkdirs("D");
  const created: string[] = [];
  await importFromFileMap(f.app, { "manifest.json": manifest(), "notes/a.md": note("id: a"), "attachments/p.png": new Uint8Array([9]) }, "D", new Set(), { createdPaths: created });
  eq(created.sort(), ["D/_attachments/p.png", "D/a.md"], "createdPaths: attachment + note");
}

// ---- unlock: all or nothing ----
async function lockedFile(f: ReturnType<typeof fakeApp>, path: string, entries: Record<string, Uint8Array>): Promise<void> {
  const zip = await zipFiles(Object.entries(entries).map(([name, data]) => ({ name, data })));
  f.putBytes(path, await encryptWithKey(zip, K));
}
const bundle = {
  "manifest.json": manifest(),
  "notes/r1.md": note("id: r1\nparent: __root__"),
  "notes/k1.md": note("id: k1\nparent: r1"),
  "attachments/p.png": new Uint8Array([7, 7]),
};
{
  const f = fakeApp();
  await lockedFile(f, "F/x.stashenc", bundle);
  f.putText("F/x.stashmeta", "{}");
  const before = new Set(f.files.keys());
  f.hooks.failCreate = (p) => p.endsWith("/k1.md");
  const e = await expectThrow(unlockBundle(f.app, "F/x.stashenc", K, new Set()), IncompleteImportError, "unlock with a note that won't write");
  assert(!/k1|r1|p\.png/.test(e.message), "the refusal names no file (counts only)");
  eq([...f.files.keys()].sort(), [...before].sort(), "nothing changed: locked file + sidecar kept, written note + attachment removed");
  f.hooks.failCreate = () => false;
  const r = await unlockBundle(f.app, "F/x.stashenc", K, new Set());
  eq(r.notesWritten, 2, "retry: everything comes back");
  assert(!f.files.has("F/x.stashenc") && !f.files.has("F/x.stashmeta"), "retry: locked file + sidecar removed");
  eq(r.createdPaths.length, 3, "retry: createdPaths = 2 notes + 1 attachment");
}
{
  // An encrypted-trash restore: same rule, and the id map comes back.
  const f = fakeApp();
  f.mkdirs("F");
  await lockedFile(f, "F/trash/x.stashenc", bundle);
  f.putText("F/trash/x.stashmeta", JSON.stringify({ v: 1, kind: "deleted", originalFolder: "F", parentId: null, title: "", count: 2, created: "", rootId: "r1", deletedAt: "" }));
  f.hooks.failCreate = (p) => p.endsWith("/r1.md");
  await expectThrow(restoreDeleted(f.app, "F/trash/x.stashenc", K, new Set()), IncompleteImportError, "restore with a note that won't write");
  assert(f.files.has("F/trash/x.stashenc"), "restore refused: the trash copy is kept");
  assert(![...f.files.keys()].some((p) => p.endsWith(".md")), "restore refused: no note left behind");
  f.hooks.failCreate = () => false;
  const r = await restoreDeleted(f.app, "F/trash/x.stashenc", K, new Set(["r1"]));
  assert(r.idRemap["r1"] && r.idRemap["r1"] !== "r1", "restore: idRemap names the renamed root (id clash)");
  assert(!f.files.has("F/trash/x.stashenc"), "restore: trash copy removed after a clean import");
}

// ---- a lock never bundles a note with an EMPTY id ----
{
  const f = fakeApp();
  f.putText("F/a.md", "---\nid: r1\nparent: __root__\n---\nx\n");
  f.putText("F/b.md", "---\nid: \"\"\nparent: r1\n---\ny\n");
  const nodes = await readFolderSubtreeNodes(f.app, "F");
  eq(nodes.map((n) => n.id), ["r1"], "an empty id isn't a note id (not collected, so never bundled or purged)");
}

// ---- unzipCapsProblem ----
{
  const ok = zipSync({ "a.txt": te.encode("hello") });
  eq(unzipCapsProblem(ok), null, "a small zip opens");
  // Claim a huge uncompressed size in the central directory (offset 24 of the
  // central file header): the caps read only that, nothing is inflated.
  const patch = (zip: Uint8Array, size: number): Uint8Array => {
    const z = zip.slice();
    for (let i = z.length - 22; i >= 0; i--) {
      if (z[i] === 0x50 && z[i + 1] === 0x4b && z[i + 2] === 0x01 && z[i + 3] === 0x02) {
        new DataView(z.buffer).setUint32(i + 24, size, true);
      }
    }
    return z;
  };
  // The tight caps (anything from outside).
  assert(/one file in it is 300 MB/.test(unzipCapsProblem(patch(ok, 300 * 1048576), UNTRUSTED_CAPS) ?? ""), "untrusted: one entry over 256 MiB");
  const three = zipSync({ "a": te.encode("1"), "b": te.encode("2"), "c": te.encode("3") });
  assert(/comes to 765 MB/.test(unzipCapsProblem(patch(three, 255 * 1048576), UNTRUSTED_CAPS) ?? ""), "untrusted: over 512 MiB in all");
  const many: Record<string, Uint8Array> = {};
  for (let i = 0; i < 20001; i++) many[`f${i}`] = new Uint8Array(0);
  assert(/20001 files/.test(unzipCapsProblem(zipSync(many, { level: 0 }), UNTRUSTED_CAPS) ?? ""), "untrusted: over 20,000 files");
  // Stashpad's own bundles (the default: what every lock / trash builder checks
  // against, and what their readers use): a 300 MB attachment is fine.
  eq(unzipCapsProblem(patch(ok, 300 * 1048576)), null, "own bundle: 300 MB opens");
  eq(unzipCapsProblem(zipSync(many, { level: 0 })), null, "own bundle: 20,001 files open");
  assert(/one file in it is 1100 MB/.test(unzipCapsProblem(patch(ok, 1100 * 1048576)) ?? ""), "own bundle: one entry over 1 GiB");
  assert(/comes to 2400 MB/.test(unzipCapsProblem(patch(three, 800 * 1048576)) ?? ""), "own bundle: over 2 GiB in all");
  // The readers agree with the check (no bundle a builder accepts that its reader refuses).
  let opened = true; try { await unzipFiles(patch(ok, 300 * 1048576), OWN_BUNDLE_CAPS); } catch (e) { opened = !/zip bomb/.test(String(e)); }
  assert(opened, "own-bundle reader doesn't refuse a 300 MB entry on size");
  let refused = false; try { await unzipFiles(patch(ok, 300 * 1048576)); } catch (e) { refused = /zip bomb/.test(String(e)); }
  assert(refused, "the default (untrusted) reader still does");
  eq(unzipCapsProblem(te.encode("not a zip")), "it couldn't be read back as a zip", "not a zip");
}

// ---- lockedSnapshotInPlace ----
{
  const f = fakeApp();
  f.putBytes("F/x.stashenc", new Uint8Array([1, 2, 3]));
  const a = f.app.vault.adapter as any;
  const snap = (await snapshotLockedSubtree(a, "F/x.stashenc", "F/x.stashmeta"))!;
  assert(await lockedSnapshotInPlace(a, snap, "F/x.stashenc"), "the same bytes: in place");
  f.putBytes("F/x.stashenc", new Uint8Array([1, 2, 4]));
  assert(!(await lockedSnapshotInPlace(a, snap, "F/x.stashenc")), "another locked note at that name: not in place");
  await a.remove("F/x.stashenc");
  assert(!(await lockedSnapshotInPlace(a, snap, "F/x.stashenc")), "gone: not in place");
}

// ---- fix review 2: a keyless purge keeps a parts folder another index uses ----
{
  const { writeGroup, openGroupIndex, sealRemainderIndex, readLockedEntries } = await import("../../src/locked-group");
  const { purgeDeletedBlob } = await import("../../src/encryption-ops");
  const f = fakeApp(); f.mkdirs("D");
  const a = f.app.vault.adapter as any;
  const ents = (): Record<string, Uint8Array> => ({
    "manifest.json": manifest(),
    "notes/a.md": note("id: r1\nparent: __root__", "Alpha"),
    "notes/b.md": note("id: b\nparent: r1", "Beta"),
  });
  const w = await writeGroup(a, "D/w.stashenc", ents(), K);
  const idx = await openGroupIndex(f.files.get("D/w.stashenc")!, K);
  f.putBytes("D/r.stashenc", await sealRemainderIndex(idx, ["notes/b.md"], K));
  await purgeDeletedBlob(f.app, "D/r.stashenc");
  assert(!f.files.has("D/r.stashenc"), "the purged index is gone");
  assert(await a.exists(w.groupDir), "the parts folder stays: the whole index next to it uses it");
  const whole = await readLockedEntries(a, "D/w.stashenc", K);
  eq(whole.damaged, [], "the whole copy still opens completely");
  await purgeDeletedBlob(f.app, "D/w.stashenc");
  assert(!(await a.exists(w.groupDir)), "with nobody else using it, the parts folder goes too");
}

// ---- review round 2: an unlock whose locked file won't go is undone ----
{
  const { lockSubtree, unlockBundle } = await import("../../src/encryption-ops");
  const f = fakeApp();
  f.putText("F/root-r1.md", "---\nid: r1\nparent: __root__\ncreated: 2026-01-01\nattachments: []\n---\nhello\n");
  const lock = await lockSubtree(f.app, "F", "r1", K, null, false, undefined, [], { split: false });
  const ad = f.app.vault.adapter as any;
  const realRemove = ad.remove.bind(ad);
  ad.remove = async (p: string) => { if (p === lock.blobPath) throw new Error("EBUSY: probe"); return realRemove(p); };
  await expectThrow(unlockBundle(f.app, lock.blobPath, K, new Set()), Error, "the locked file won't go: the unlock throws");
  ad.remove = realRemove;
  assert(f.files.has(lock.blobPath), "…the locked file is still there");
  eq([...f.files.keys()].filter((p) => p.endsWith(".md")), [], "…and no plain copy is left beside it");
  const r = await unlockBundle(f.app, lock.blobPath, K, new Set());
  eq(r.notesWritten, 1, "a retry unlocks it once");
}

// ---- review round 2: raw folder bundles (lockRawFolder / unlockRawFolder) ----
{
  const { lockRawFolder, unlockRawFolder } = await import("../../src/encryption-ops");
  // A name the unlock can't write is refused at the lock, nothing changed.
  const f = fakeApp();
  f.putText("R/.stashkey", "{}");
  f.putBytes("R/a\\b.txt", new Uint8Array([1, 2, 3]));
  f.putBytes("R/ok.txt", new Uint8Array([4]));
  await expectThrow(lockRawFolder(f.app, "R", K, undefined, "2026-01-01"), Error, "a backslash name: lock refused");
  assert(f.files.has("R/a\\b.txt") && f.files.has("R/ok.txt"), "…and both files are still there");
  assert(![...f.files.keys()].some((p) => p.endsWith(".stashenc")), "…and no bundle was made");
  // A write failing part-way: nothing plain left, the bundle kept; a retry writes each file once.
  const g = fakeApp();
  g.putText("R/.stashkey", "{}");
  g.putBytes("R/a.txt", new Uint8Array([1]));
  g.putBytes("R/b.txt", new Uint8Array([2]));
  const r = await lockRawFolder(g.app, "R", K, undefined, "2026-01-01");
  g.hooks.failWrite = (p) => p === "R/b.txt";
  await expectThrow(unlockRawFolder(g.app, r.blobPath, K), Error, "a failing write: unlock throws");
  assert(!g.files.has("R/a.txt") && g.files.has(r.blobPath), "…the file it wrote is removed again and the bundle kept");
  g.hooks.failWrite = () => false;
  const u = await unlockRawFolder(g.app, r.blobPath, K);
  eq(u.filesWritten, 2, "the retry writes both");
  eq([...g.files.keys()].filter((p) => p.endsWith(".txt")).sort(), ["R/a.txt", "R/b.txt"], "…once each (no ` (1)` copies)");
  assert(!g.files.has(r.blobPath), "…and then removes the bundle");
  // Fix review R2-A: an older bundle holding a backslash name opens, that
  // file under a safe name; a bundle of notes isn't opened as files; a bundle
  // that won't go undoes the write; one already gone keeps what was written.
  const { encryptWithKey: enc2 } = await import("../../src/stash-crypto");
  const h = fakeApp(); h.putText("R/.stashkey", "{}");
  const old = await enc2(zipSync({ "files/a\\b.txt": new Uint8Array([1]), "files/ok.txt": new Uint8Array([2]) }), K);
  h.putBytes("R/old.stashenc", old);
  h.putText("R/old.stashmeta", JSON.stringify({ v: 1, kind: "rawfolder", originalFolder: "R" }));
  const o = await unlockRawFolder(h.app, "R/old.stashenc", K);
  eq(o.filesWritten, 2, "an older bundle with a backslash name opens");
  assert(h.files.has("R/a_b.txt") && h.files.has("R/ok.txt"), `…that file under a safe name (${[...h.files.keys()].join(", ")})`);
  const n = fakeApp(); n.putText("R/.stashkey", "{}");
  n.putBytes("R/n.stashenc", await enc2(zipSync({ "manifest.json": manifest(), "notes/a.md": note("id: r1\nparent: __root__") }), K));
  n.putText("R/n.stashmeta", JSON.stringify({ v: 1, kind: "rawfolder", originalFolder: "R" }));
  await expectThrow(unlockRawFolder(n.app, "R/n.stashenc", K), Error, "a bundle of notes isn't opened as plain files");
  assert(n.files.has("R/n.stashenc"), "…and isn't removed");
  const b2 = fakeApp(); b2.putText("R/.stashkey", "{}"); b2.putBytes("R/a.txt", new Uint8Array([1]));
  const rb = await lockRawFolder(b2.app, "R", K, undefined, "2026-01-01");
  const ad2 = b2.app.vault.adapter as any; const rm2 = ad2.remove.bind(ad2);
  ad2.remove = async (p: string) => { if (p === rb.blobPath) throw new Error("EBUSY"); return rm2(p); };
  await expectThrow(unlockRawFolder(b2.app, rb.blobPath, K), Error, "a bundle that won't go: unlock throws");
  ad2.remove = rm2;
  assert(!b2.files.has("R/a.txt") && b2.files.has(rb.blobPath), "…the file it wrote is removed again, the bundle kept");
  ad2.remove = async (p: string) => { if (p === rb.blobPath) { await rm2(p); throw new Error("ENOENT after all"); } return rm2(p); };
  const rg = await unlockRawFolder(b2.app, rb.blobPath, K);
  ad2.remove = rm2;
  assert(rg.filesWritten === 1 && b2.files.has("R/a.txt"), "a bundle already gone when removed: what was written is kept");
  // The config-folder refusal ignores letter case.
  const c = fakeApp(); c.putText("R/.stashkey", "{}"); c.putBytes("R/x.stashenc", await enc2(zipSync({ "files/x.txt": new Uint8Array([1]) }), K));
  c.putText("R/x.stashmeta", JSON.stringify({ v: 1, kind: "rawfolder", originalFolder: ".OBSIDIAN/plugins/x" }));
  await expectThrow(unlockRawFolder(c.app, "R/x.stashenc", K), Error, "config folder in other letter case: refused");
}

// ---- 0.648.1 (fix review R2-B): noteEditedSince, asked before an Undo puts
// older copies back. Body edits and the person's own frontmatter count;
// Stashpad's background keys don't. ----
{
  const was = "---\nid: a\nparent: p\nmodified: 2026-01-01\nparentLink: \"[[P]]\"\ncolor: red\n---\nHello\n";
  assert(!noteEditedSince(was, was), "same text: not edited");
  assert(!noteEditedSince("---\ncolor: red\nparent: p\nid: a\n---\nHello\n", was), "keys reordered, background keys gone: not edited");
  assert(!noteEditedSince("---\r\nid: a\r\nparent: p\r\ncolor: red\r\nchildren:\r\n  - \"[[C]]\"\r\nmodified: 2026-02-02\r\nposition: 3\r\nstashpadFolderId: f1\r\n---\r\nHello\r\n\r\n", was),
    "CRLF, trailing blank line, re-written links / stamps / order / folder id: not edited");
  assert(noteEditedSince("---\nid: a\nparent: p\ncolor: red\n---\nHello world\n", was), "body changed: edited");
  assert(noteEditedSince("---\nid: a\nparent: p\ncolor: blue\n---\nHello\n", was), "colour changed: edited");
  assert(noteEditedSince("---\nid: a\nparent: p\ncolor: red\ndue: 2026-03-01\n---\nHello\n", was), "a due date set (reserved, but the person's): edited");
  assert(noteEditedSince("---\nid: a\nparent: p\ncolor: red\npinned: true\n---\nHello\n", was), "pinned (reserved, but the person's): edited");
  assert(noteEditedSince("---\nid: a\nparent: q\ncolor: red\n---\nHello\n", was), "moved under another parent: edited");
  assert(noteEditedSince("---\nid: a\nparent: p\ncolor: red\ntags:\n  - x\n---\nHello\n", was), "tags added: edited");
  assert(noteEditedSince("Hello\n", was), "frontmatter removed: edited");
  assert(noteEditedSince("---\nid: a\nparent: [p\n---\nHello\n", was), "frontmatter that no longer parses: edited");
  assert(!noteEditedSince("plain\n", "plain\n\n"), "no frontmatter either side, same text: not edited");
  assert(noteEditedSince("---\nid: a\nparent: p\ncolor: red\nlist:\n  - 2\n  - 1\n---\nHello\n", "---\nid: a\nparent: p\ncolor: red\nlist:\n  - 1\n  - 2\n---\nHello\n"),
    "a list re-ordered: edited (lists keep their order)");
  // Fix review of round 2: the OKF pass fills okfType / okfTitle /
  // okfTimestamp when a note lacks them, and the person owns them after.
  const filled = "---\nid: a\nparent: p\ncolor: red\nokfType: concept\nokfTitle: Hello\nokfTimestamp: 2026-01-01\nokfParent: \"[P](p.md)\"\n---\nHello\n";
  assert(!noteEditedSince(filled, was), "OKF filled the three keys it fills when missing: not edited");
  const hadOkf = "---\nid: a\nparent: p\ncolor: red\nokfType: concept\n---\nHello\n";
  assert(!noteEditedSince(hadOkf, hadOkf), "OKF keys it already had, unchanged: not edited");
  assert(noteEditedSince("---\nid: a\nparent: p\ncolor: red\nokfType: person\n---\nHello\n", hadOkf), "okfType the note had, changed: edited");
  assert(noteEditedSince("---\nid: a\nparent: p\ncolor: red\n---\nHello\n", hadOkf), "okfType the note had, removed: edited");
  assert(noteEditedSince("---\nid: a\nparent: p\ncolor: red\nokfDescription: x\n---\nHello\n", was), "okfDescription (never filled by OKF) added: edited");
}

// ---- Phase 1 round 2 (slice c): an unlock never removes a locked file that
// was replaced at its path while it ran (the note locked again on another
// device: with hidden titles the name comes from the root id). The new file
// is kept and what the unlock wrote is removed again. ----
{
  const ents = (r: string, tag: string): Record<string, Uint8Array> => ({
    "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: [r] })),
    [`notes/${r}.md`]: note(`id: ${r}\nparent: __root__`, `Root ${tag}`),
    [`notes/${r}-k.md`]: note(`id: ${r}k\nparent: ${r}`, `Kid ${tag}`),
  });
  for (const variant of ["full", "partial"]) {
    const f = fakeApp(); f.mkdirs("F");
    const w1 = await writeGroup(f.app.vault.adapter as any, "F/r1.stashenc", ents("r1", "OLD"), K);
    if (variant === "partial") f.files.delete([...f.files.keys()].find((p) => p.startsWith(w1.groupDir + "/"))!);
    const other = fakeApp(); other.mkdirs("F");
    const w2 = await writeGroup(other.app.vault.adapter as any, "F/r1.stashenc", ents("r1", "NEW"), K);
    let swapped = false;
    f.hooks.failCreate = (p) => {
      if (!swapped && p.endsWith(".md")) { swapped = true; for (const [path, bytes] of other.files) f.putBytes(path, bytes); }
      return false;
    };
    await expectThrow(unlockBundle(f.app, "F/r1.stashenc", K, new Set(), undefined, undefined, { allowMissing: true }), LockedFileReplacedError, `${variant}: replaced mid-unlock refuses`);
    assert(swapped, `${variant}: the swap happened during the import`);
    const idx = f.files.get("F/r1.stashenc");
    assert(!!idx && isGroupIndex(idx) && groupIdOf(idx) === w2.groupId, `${variant}: the other device's index is kept`);
    assert([...f.files.keys()].some((p) => p.includes(`/_locked/${w2.groupId}/`)), `${variant}: …and its parts`);
    assert(![...f.files.keys()].some((p) => p.endsWith(".md")), `${variant}: the old plain copies the unlock wrote are removed again`);
    assert(![...f.files.keys()].some((p) => p.endsWith("-unread.stashold")), `${variant}: no remainder left behind`);
  }
  // One-file bundle replaced the same way.
  const g = fakeApp(); g.mkdirs("G");
  g.putBytes("G/r2.stashenc", await encryptWithKey(zipSync({ "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r2"] })), "notes/r2.md": note("id: r2\nparent: __root__", "old") }), K));
  const newer = await encryptWithKey(zipSync({ "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r2"] })), "notes/r2.md": note("id: r2\nparent: __root__", "new") }), K);
  let sw = false;
  g.hooks.failCreate = (p) => { if (!sw && p.endsWith(".md")) { sw = true; g.putBytes("G/r2.stashenc", newer); } return false; };
  await expectThrow(unlockBundle(g.app, "G/r2.stashenc", K, new Set()), LockedFileReplacedError, "one-file bundle replaced mid-unlock refuses");
  const kept = g.files.get("G/r2.stashenc");
  assert(!!kept && kept.length === newer.length && kept.every((b, i) => b === newer[i]), "…the new one-file bundle is kept");
  assert(![...g.files.keys()].some((p) => p.endsWith(".md")), "…and the old plain copy removed again");
  // Unchanged: the unlock goes through as before.
  const h = fakeApp(); h.mkdirs("H");
  await writeGroup(h.app.vault.adapter as any, "H/r3.stashenc", ents("r3", "X"), K);
  const rh = await unlockBundle(h.app, "H/r3.stashenc", K, new Set());
  assert(rh.notesWritten === 2 && !h.files.has("H/r3.stashenc"), "an unlock nobody touched still finishes");
}

// ---- Phase 1 round 2 (slice c): two devices run "Unlock what's here" on
// the same note. The first to finish removes the index and leaves its
// remainder at the SAME name; that syncing in mid-import must not make the
// second remove it (the only file naming notes unread on both). ----
{
  const ents: Record<string, Uint8Array> = {
    "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r1"] })),
    "notes/a.md": note("id: r1\nparent: __root__", "Root"),
    "notes/b.md": note("id: kk\nparent: r1", "Kid that never synced here"),
  };
  const B = fakeApp(); B.mkdirs("F");
  const w = await writeGroup(B.app.vault.adapter as any, "F/x.stashenc", ents, K);
  const kidPart = `${w.groupDir}/1.stashpart`;
  const A = fakeApp(); A.mkdirs("F");
  for (const [p, b] of B.files) if (p !== kidPart) A.putBytes(p, b);
  B.files.delete(kidPart);
  const rb = await unlockBundle(B.app, "F/x.stashenc", K, new Set(), undefined, undefined, { allowMissing: true });
  assert(!!rb.parkedAt, "B parks a remainder");
  const bChanges = [...B.files.entries()];
  let synced = false;
  A.hooks.failCreate = (p) => {
    if (!synced && p.endsWith(".md")) {
      synced = true;
      A.files.delete("F/x.stashenc");
      for (const k of [...A.files.keys()]) if (k.startsWith(w.groupDir + "/")) A.files.delete(k);
      for (const [p2, b] of bChanges) if (!p2.endsWith(".md")) A.putBytes(p2, b);
    }
    return false;
  };
  const ra = await unlockBundle(A.app, "F/x.stashenc", K, new Set(), undefined, undefined, { allowMissing: true });
  assert(synced, "B's changes arrived during A's import");
  assert(ra.notesWritten === 1, "A's readable note is back");
  const naming = [...A.files.entries()].filter(([p, b]) => (p.endsWith(".stashenc") || p.endsWith(".stashold")) && isGroupIndex(b) && groupIdOf(b) === w.groupId);
  assert(naming.length >= 1, "a file still names the group (B's remainder isn't removed)");
}

// ---- 0.711.1, 0.711.2: a note keeps its parent when it's unlocked or restored and that is
// in the same Stashpad: locked, or readable anywhere its list looks ----
{
  const bundle = await encryptWithKey(await zipFiles([{ name: "manifest.json", data: manifest() }, { name: "notes/c.md", data: note("id: r1\nparent: ppp") }]), K);
  const back = async (held: boolean, how: "unlock" | "restore" | "fold"): Promise<string> => {
    const f = fakeApp(); f.mkdirs("F"); f.mkdirs("F/trash"); const at = how === "restore" ? "F/trash/x.stashenc" : "F/x.stashenc"; f.files.set(at, bundle.slice());
    const asked = async (id: string): Promise<boolean> => held && id === "ppp";
    if (how === "restore") await restoreDeleted(f.app, at, K, new Set(), undefined, undefined, undefined, asked);
    else await unlockBundle(f.app, at, K, new Set(), undefined, undefined, { parentHere: asked, ...(how === "fold" ? { reparentRootsTo: "box" as any } : {}) });
    const md = [...f.files.keys()].find((p) => p.endsWith(".md"))!;
    return /^parent: "?([^"\n]*)/m.exec(new TextDecoder().decode(f.files.get(md)!))![1];
  };
  eq(await back(true, "unlock"), "ppp", "unlocked while its parent is locked: it keeps it");
  eq(await back(false, "unlock"), "__root__", "unlocked, its parent nowhere: the top");
  eq(await back(true, "restore"), "ppp", "restored while its parent is locked: it keeps it");
  eq(await back(false, "restore"), "__root__", "restored, its parent nowhere: the top");
  eq(await back(true, "fold"), "box", "a caller that says where it goes decides");

  // The whole answer, as the plugin gives it: C in S/Ideas, its parent somewhere in S.
  const plain = await zipFiles([{ name: "manifest.json", data: manifest() }, { name: "notes/c.md", data: note("id: r1\nparent: ppp") }]);
  for (const how of ["unlock", "restore", "plain trash"]) for (const [at, want] of [["S/p.md", "ppp"], ["S/Old/p.md", "ppp"], ["S/Ideas/Deep/p.md", "ppp"], ["S/p.stashenc", "ppp"], ["S/archive/p.md", "__root__"], ["Else/p.md", "__root__"]]) {
    const f = fakeApp(); for (const d of ["S/Ideas/Deep", "S/Ideas/trash", "S/Old", "S/archive", "Else"]) f.mkdirs(d);
    f.files.set(at, at.endsWith(".md") ? note("id: ppp\nparent: __root__") : new Uint8Array([1]));
    const blob = how === "unlock" ? "S/Ideas/c.stashenc" : how === "restore" ? "S/Ideas/trash/c.stashenc" : "S/Ideas/trash/c.stashpack";
    f.files.set(blob, (how === "plain trash" ? plain : bundle).slice());
    const here = (id: string): Promise<boolean> => parentIsIn(f.app, new LockedFiles(f.app), "S", id, [], blob);
    if (how === "unlock") await unlockBundle(f.app, blob, K, new Set(), undefined, undefined, { parentHere: here });
    else if (how === "restore") await restoreDeleted(f.app, blob, K, new Set(), undefined, undefined, undefined, here);
    else await restorePlaintextDeleted(f.app, blob, new Set(), undefined, null, undefined, here);
    const c = [...f.files.keys()].filter((p) => p.endsWith(".md") && p !== at);
    eq(c.length, 1, "it's back");
    eq(/^parent: "?([^"\n]*)/m.exec(new TextDecoder().decode(f.files.get(c[0])!))![1], want, `${how}, its parent in ${at}`);
  }
}
