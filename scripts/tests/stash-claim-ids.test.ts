/* importFromFileMap's shared claim registry (Phase 2 review (n) round 1,
 * 0.653.9): two bundles with the same ids imported back to back, or at the
 * same time, before the metadata cache has seen the first, never give two
 * notes one id. */
import { fakeApp } from "./fake-app";
import { importFromFileMap, splitFrontmatter } from "../../src/stash-package";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const te = new TextEncoder();
const bundle = () => ({
  "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r1"] })),
  "notes/root-r1.md": te.encode("---\nid: r1\nparent: __root__\n---\nRoot\n"),
  "notes/kid-k1.md": te.encode("---\nid: k1\nparent: r1\n---\nKid\n"),
});

const idsOf = async (f: ReturnType<typeof fakeApp>, paths: string[]): Promise<string[]> => {
  const out: string[] = [];
  for (const p of paths) out.push(String(splitFrontmatter(await f.app.vault.adapter.read(p)).fm.id));
  return out;
};

// Back to back, the same stale existing-id set (what liveRootIds returns).
{
  const f = fakeApp(); f.mkdirs("D");
  const reg = new Set<string>();
  const s1 = await importFromFileMap(f.app as any, bundle(), "D", new Set(), { stripReserved: true, claimInto: reg });
  const s2 = await importFromFileMap(f.app as any, bundle(), "D", new Set(), { stripReserved: true, claimInto: reg });
  const ids = await idsOf(f, [...s1.notePaths, ...s2.notePaths]);
  __eq(ids.length, 4, "back to back: four notes written");
  __eq(new Set(ids).size, 4, "back to back: four distinct ids");
  __eq(s2.collisionsRenamed, 2, "back to back: second bundle renamed both");
  // The second bundle's kid still points at the second bundle's root.
  const k2 = splitFrontmatter(await f.app.vault.adapter.read(s2.notePaths.find((p) => /kid/.test(p))!)).fm;
  __eq(k2.parent, s2.idRemap.r1, "back to back: second kid under second root");
}

// At the same time.
{
  const f = fakeApp(); f.mkdirs("D");
  const reg = new Set<string>();
  const [s1, s2] = await Promise.all([
    importFromFileMap(f.app as any, bundle(), "D", new Set(), { stripReserved: true, claimInto: reg }),
    importFromFileMap(f.app as any, bundle(), "D", new Set(), { stripReserved: true, claimInto: reg }),
  ]);
  const ids = await idsOf(f, [...s1.notePaths, ...s2.notePaths]);
  __eq(new Set(ids).size, ids.length, "concurrent: distinct ids");
  __eq(ids.length, 4, "concurrent: four notes written");
}

// Phase 2 review (n) round 2 (0.653.16) M4: re-importing a bundle skips what's already there unchanged.
{
  const f = fakeApp(); f.mkdirs("D");
  const reg = new Set<string>();
  const s1 = await importFromFileMap(f.app as any, bundle(), "D", new Set(), { stripReserved: true, skipUnchanged: true, claimInto: reg });
  const b2: Record<string, Uint8Array> = { ...bundle(), "notes/new-n1.md": te.encode("---\nid: n1\nparent: r1\n---\nNew under root\n"), "notes/kid-k1.md": te.encode("---\nid: k1\nparent: r1\n---\nKid edited\n") };
  const s2 = await importFromFileMap(f.app as any, b2, "D", new Set(["r1", "k1"]), { stripReserved: true, skipUnchanged: true, claimInto: reg });
  __eq([s1.notesWritten, s2.notesWritten, s2.alreadyPresent, s2.collisionsRenamed], [2, 2, 1, 1], "unchanged root skipped; new note and edited kid written");
  const n1 = splitFrontmatter(await f.app.vault.adapter.read(s2.notePaths.find((p) => /new/.test(p))!)).fm;
  __eq(n1.parent, "r1", "new note goes under the existing root");
}

// 0.653.20 (review (n) r4 M2): the same bundle twice back to back with a stale
// (empty) existing-id set — the second adds nothing.
{
  const { fakeApp } = await import("./fake-app");
  const { importFromFileMap } = await import("../../src/stash-package");
  const te = new TextEncoder();
  const bundle = () => ({
    "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r1"] })),
    "notes/root-r1.md": te.encode("---\nid: r1\nparent: __root__\n---\nRoot\n"),
    "notes/kid-k1.md": te.encode("---\nid: k1\nparent: r1\n---\nKid\n"),
  });
  const f = fakeApp(); f.mkdirs("D");
  const reg = new Set<string>();
  await importFromFileMap(f.app as any, bundle(), "D", new Set(), { stripReserved: true, skipUnchanged: true, claimInto: reg });
  const s2 = await importFromFileMap(f.app as any, bundle(), "D", new Set(), { stripReserved: true, skipUnchanged: true, claimInto: reg });
  __eq([s2.notesWritten, s2.alreadyPresent], [0, 2], "second copy: nothing new");
}

// 0.653.21 (review (n) r5 M1): the same bundle twice at the same time (shared
// registry) — the second adds nothing.
{
  const { fakeApp } = await import("./fake-app");
  const { importFromFileMap } = await import("../../src/stash-package");
  const te = new TextEncoder();
  const bundle = () => ({
    "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r1"] })),
    "notes/root-r1.md": te.encode("---\nid: r1\nparent: __root__\n---\nRoot\n"),
    "notes/kid-k1.md": te.encode("---\nid: k1\nparent: r1\n---\nKid\n"),
  });
  const f = fakeApp(); f.mkdirs("D");
  const reg = new Set<string>();
  const [s1, s2] = await Promise.all([
    importFromFileMap(f.app as any, bundle(), "D", new Set(), { stripReserved: true, skipUnchanged: true, claimInto: reg }),
    importFromFileMap(f.app as any, bundle(), "D", new Set(), { stripReserved: true, skipUnchanged: true, claimInto: reg }),
  ]);
  __eq([s1.notesWritten + s2.notesWritten, s1.alreadyPresent + s2.alreadyPresent], [2, 2], "concurrent copies: each note once");
  // Once both finished, a later re-import of an EDITED bundle is still a copy (no stale in-flight entry).
  const b3 = bundle(); b3["notes/kid-k1.md"] = te.encode("---\nid: k1\nparent: r1\n---\nKid v2\n");
  const s3 = await importFromFileMap(f.app as any, b3, "D", new Set(), { stripReserved: true, skipUnchanged: true, claimInto: reg });
  __eq([s3.notesWritten, s3.alreadyPresent], [1, 1], "later edited copy: kid written as a copy");
}

// 0.653.21 (review (n) r5 M2): a note on disk whose id the caller's set lacks
// (stale) is still a clash: the bundle's copy is renamed, never a second k1.
{
  const { fakeApp } = await import("./fake-app");
  const { importFromFileMap, splitFrontmatter } = await import("../../src/stash-package");
  const te = new TextEncoder();
  const f = fakeApp(); f.mkdirs("D");
  await f.app.vault.create("D/kid-k1.md", "---\nid: k1\nparent: __root__\n---\nKid edited on the other device\n");
  const b = {
    "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["k1"] })),
    "notes/kid-k1.md": te.encode("---\nid: k1\nparent: __root__\n---\nKid\n"),
  };
  for (const skip of [true, false]) {
    const s = await importFromFileMap(f.app as any, b, "D", new Set(), { stripReserved: true, skipUnchanged: skip, claimInto: new Set() });
    __eq(s.collisionsRenamed, 1, `stale id set (skipUnchanged ${skip}): renamed`);
  }
  let k1 = 0;
  for (const p of f.app.vault.getMarkdownFiles()) if (String(splitFrontmatter(await f.app.vault.adapter.read(p.path)).fm.id) === "k1") k1++;
  __eq(k1, 1, "one note with id k1");
}

// 0.653.26 (review (n) r6 M1): two bundles imported with ONE stale id set —
// a note whose parent came in with the first bundle nests under it.
{
  const { fakeApp: fa } = await import("./fake-app");
  const { importFromFileMap: imp, splitFrontmatter: sf } = await import("../../src/stash-package");
  const te = new TextEncoder();
  const A = { "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r1"] })), "notes/root-r1.md": te.encode("---\nid: r1\nparent: __root__\n---\nRoot\n") };
  const B = { "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["k1"] })), "notes/kid-k1.md": te.encode("---\nid: k1\nparent: r1\n---\nKid\n") };
  const f = fa(); f.mkdirs("D");
  const reg = new Set<string>(), stale = new Set<string>();
  await imp(f.app as any, A, "D", stale as any, { stripReserved: true, skipUnchanged: true, claimInto: reg as any });
  const s2 = await imp(f.app as any, B, "D", stale as any, { stripReserved: true, skipUnchanged: true, claimInto: reg as any });
  __eq(sf(await f.app.vault.adapter.read(s2.notePaths[0])).fm.parent, "r1", "stale set: the kid nests under r1 from the first bundle");
}
