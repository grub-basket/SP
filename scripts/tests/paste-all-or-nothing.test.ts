// Run via `node scripts/tests/run.mjs`.
// Phase 2 (l), 0.653.0: an internal paste between folders (cut / copy, and the
// split-out / merge that run on it) is all or nothing. crossFolderPaste asks
// pasteImportFailure whether the import wrote everything; a cut used to trash
// the originals even when a note, attachment or sidecar wasn't written.
import { fakeApp } from "./fake-app";
import { importFromFileMap, importStashZip, buildStashZip, pasteImportFailure, firstSharedId, type ImportSummary } from "../../src/stash-package";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
const te = new TextEncoder();
const manifest = (): Uint8Array => te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r1"] }));
const note = (fm: string, body = "text"): Uint8Array => te.encode(`---\n${fm}\n---\n${body}\n`);
const opts = (): any => ({ dedupeExisting: false, forceNewIds: false, reparentRootsTo: "__root__", ownBundle: true, createdPaths: [] as string[] });
const asError = (e: unknown): Error => (e instanceof Error ? e : new Error(String(e)));

// 1. Everything written: no failure.
{
  const f = fakeApp(); f.mkdirs("Dest");
  const s = await importFromFileMap(f.app, {
    "manifest.json": manifest(),
    "notes/root-r1.md": note("id: r1\nparent: __root__\ncreated: 2026-01-01T00:00:00Z"),
    "notes/child-c1.md": note("id: c1\nparent: r1\ncreated: 2026-01-01T00:00:01Z"),
  }, "Dest", new Set(), opts());
  eq(s.notesWritten, 2, "both notes written");
  eq(pasteImportFailure(s, 2), null, "a complete import is not a failure");
}

// 2. One note's write fails: the import goes on and only warns. The paste
//    must still count it as a failure (a cut would otherwise trash the
//    unwritten child's original).
{
  const f = fakeApp(); f.mkdirs("Dest");
  f.hooks.failCreate = (p: string) => p.includes("child");
  const s = await importFromFileMap(f.app, {
    "manifest.json": manifest(),
    "notes/root-r1.md": note("id: r1\nparent: __root__\ncreated: 2026-01-01T00:00:00Z"),
    "notes/child-c1.md": note("id: c1\nparent: r1\ncreated: 2026-01-01T00:00:01Z", "IMPORTANT child body"),
  }, "Dest", new Set(), opts());
  eq(s.notesWritten, 1, "the import resolved with one of two notes written");
  assert(!!s.idRemap["c1"], "and the unwritten child is still in idRemap (why the old check passed)");
  const why = pasteImportFailure(s, 2);
  assert(why !== null && /child-c1/.test(why), `a failed note write fails the paste (got ${why})`);
}

// 3. An attachment write throws out of the import: crossFolderPaste catches
//    it into an Error, which fails the paste.
{
  const f = fakeApp(); f.mkdirs("Dest");
  f.hooks.failCreate = (p: string) => p.includes("_attachments");
  let caught: Error | ImportSummary;
  try {
    caught = await importFromFileMap(f.app, {
      "manifest.json": manifest(),
      "notes/root-r1.md": note("id: r1\nparent: __root__\ncreated: 2026-01-01T00:00:00Z", "![[pic.png]]"),
      "attachments/pic.png": new Uint8Array([1, 2, 3]),
    }, "Dest", new Set(), opts());
  } catch (e) { caught = asError(e); }
  assert(caught instanceof Error, "an attachment write that throws rejects the import");
  assert(pasteImportFailure(caught, 1) !== null, "a rejected import fails the paste");
  eq(pasteImportFailure(new Error(""), 1), "the copies couldn't be written", "an empty error message still fails with words");
}

// 4. A note missing from the bundle (no warning at all): fewer notes than
//    were sent fails the paste.
{
  const f = fakeApp(); f.mkdirs("Dest");
  const s = await importFromFileMap(f.app, {
    "manifest.json": manifest(),
    "notes/root-r1.md": note("id: r1\nparent: __root__\ncreated: 2026-01-01T00:00:00Z"),
  }, "Dest", new Set(), opts());
  eq(s.warnings.length, 0, "no warning for a note that was never in the bundle");
  eq(pasteImportFailure(s, 2), "1 of the 2 notes weren't written", "a short count fails the paste");
}

// 5. A selection holding a note AND a note under it: the subtree is gathered
//    twice, the bundle carries each note once. Counted by distinct file (as
//    crossFolderPaste does), that's a complete paste, not a refusal.
{
  const f = fakeApp();
  f.putText("Src/root-r1.md", "---\nid: r1\nparent: __root__\ncreated: 2026-01-01T00:00:00Z\n---\nroot\n");
  f.putText("Src/child-c1.md", "---\nid: c1\nparent: r1\ncreated: 2026-01-01T00:00:01Z\n---\nchild\n");
  f.mkdirs("Dest");
  const r1 = f.app.vault.getAbstractFileByPath("Src/root-r1.md") as any;
  const c1 = f.app.vault.getAbstractFileByPath("Src/child-c1.md") as any;
  const rootNotes = [{ id: "r1", file: r1 }, { id: "c1", file: c1 }];
  const allDescendants = [{ id: "c1", file: c1 }];
  const zip = await buildStashZip(f.app, { rootNotes, allDescendants, sourceFolder: "Src" });
  const s = await importStashZip(f.app, zip, "Dest", new Set(), opts());
  const sent = [...rootNotes, ...allDescendants].map((n) => n.file.path);
  eq(s.notesWritten, 2, "the bundle carried each note once");
  eq(pasteImportFailure(s, new Set(sent).size), null, "counted by distinct file, the paste is complete");
  assert(pasteImportFailure(s, sent.length) !== null, "(counted with the duplicate it would have refused: why the count is by file)");
}

// 6. 0.658.4 (TODO L387): two DIFFERENT files with one id (a sync conflict
//    copy under another parent). The bundle keeps the first; counted by
//    distinct file, the paste refuses, so a cut trashes nothing.
//    crossFolderPaste now refuses before building, saying why (firstSharedId).
{
  const f = fakeApp();
  f.putText("Src/a-r1.md", "---\nid: r1\nparent: __root__\ncreated: 2026-01-01T00:00:00Z\n---\na\n");
  f.putText("Src/b-r2.md", "---\nid: r2\nparent: __root__\ncreated: 2026-01-01T00:00:01Z\n---\nb\n");
  f.putText("Src/dup-x1.md", "---\nid: x1\nparent: r1\ncreated: 2026-01-01T00:00:02Z\n---\nunder a\n");
  f.putText("Src/dup-x1 (conflict).md", "---\nid: x1\nparent: r2\ncreated: 2026-01-01T00:00:02Z\n---\nunder b\n");
  f.mkdirs("Dest");
  const g = (p: string): any => f.app.vault.getAbstractFileByPath(p);
  const rootNotes = [{ id: "r1", file: g("Src/a-r1.md") }, { id: "r2", file: g("Src/b-r2.md") }];
  const allDescendants = [{ id: "x1", file: g("Src/dup-x1.md") }, { id: "x1", file: g("Src/dup-x1 (conflict).md") }];
  const items = [...rootNotes, ...allDescendants];
  eq(firstSharedId(items), { id: "x1", paths: ["Src/dup-x1.md", "Src/dup-x1 (conflict).md"] }, "the clash is found, with both files");
  const zip = await buildStashZip(f.app, { rootNotes, allDescendants, sourceFolder: "Src" });
  const s = await importStashZip(f.app, zip, "Dest", new Set(), opts());
  eq(s.notesWritten, 3, "the bundle carried only one of the two");
  assert(pasteImportFailure(s, new Set(items.map((n) => n.file.path)).size) !== null, "so the paste is refused and nothing is trashed");
}

// 7. firstSharedId: the same file listed twice (note + its parent selected) isn't a clash.
{
  const a = { path: "S/a.md" }, b = { path: "S/b.md" };
  eq(firstSharedId([{ id: "a", file: a }, { id: "b", file: b }, { id: "a", file: a }]), null, "same file twice: fine");
  eq(firstSharedId([]), null, "empty");
}
