// Run via `node scripts/tests/run.mjs`.
// Continuous review, confirming round of pair (e): a note being edited got two
// file events close together, and its save was asked for while the first read
// still ran. The queued second read looked for the save only after the first
// read ended, found the save (which was waiting for that second read) and the
// two waited on each other for good: the edit was never saved, and lock()
// never ended (the key stayed, the text stayed in memory). Every load and save
// now waits only on what was queued before it.

import { SecureSession, secureDraftClearedWords, type SecureSessionDeps } from "../../src/secure-session";
import type { SecureNoteHeader } from "../../src/secure-note-format";
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const F = "Sec";
const K = "key11111";
const hdr = (id: string): SecureNoteHeader => ({ v: 1, id, parent: "__root__", created: "2026-11-28T10:00:00.000Z", title: "t", tags: [], links: [], attachments: [], fm: {} } as any);
type FF = { saveId: string; header: SecureNoteHeader; body: string };

async function scenario(viaLock: boolean) {
  const files = new Map<string, FF>();
  let inspectGate: Promise<void> | null = null;
  let seq = 0;
  const prefix = (f: FF) => ({ version: 1, noteId: f.header.id, keyId: K, saveId: f.saveId, extensions: [] });
  const deps: SecureSessionDeps = {
    listNotes: (folder) => [...files.keys()].filter((p) => p.startsWith(folder + "/")),
    notePath: (folder, id) => `${folder}/${id}.stashsec`,
    async inspect(p) { if (inspectGate) await inspectGate; const f = files.get(p); return f ? { ok: true, value: prefix(f) } : { ok: false, reason: "missing", detail: "" }; },
    async readHeader(p) { const f = files.get(p); return f ? { ok: true, value: { prefix: prefix(f), header: f.header, fromBackup: false } } : { ok: false, reason: "missing", detail: "" }; },
    async read(p) { const f = files.get(p); return f ? { ok: true, value: { prefix: prefix(f), header: f.header, body: f.body, fromBackup: false } } : { ok: false, reason: "missing", detail: "" }; },
    async write(folder, _k, note) {
      const path = `${folder}/${note.header.id}.stashsec`;
      const cur = files.get(path);
      if (typeof note.expectSaveId === "string" && cur?.saveId !== note.expectSaveId) throw Object.assign(new Error("changed"), { code: "conflict" });
      const f = { saveId: `s${++seq}`, header: note.header, body: note.body };
      files.set(path, f);
      return { path, prefix: prefix(f) };
    },
  } as SecureSessionDeps;
  const P = `${F}/n1.stashsec`;
  files.set(P, { saveId: "s0", header: hdr("n1"), body: "old" });
  const s = new SecureSession(F, { keyId: K, dek: new Uint8Array(32).fill(7) }, deps, 1 << 20);
  await s.open();
  const b = await s.beginEdit("n1", "spare1");
  assert(b.ok, "the edit began");
  let release!: () => void;
  inspectGate = new Promise<void>((r) => { release = r; });
  void s.fileEvent("modify", P);   // first read: runs, held in inspect
  void s.fileEvent("modify", P);   // second read: queued behind it
  s.stageEdit("new text typed");
  const timeout = (ms: number) => new Promise<string>((r) => setTimeout(() => r("TIMEOUT"), ms));
  let flushed = "skipped";
  let lock: Promise<void>;
  if (viaLock) {
    lock = s.lock();                // the lock's own save of the edit
    inspectGate = null; release();
  } else {
    const flush = s.flushEdit();    // the autosave / Done
    inspectGate = null; release();
    flushed = await Promise.race([flush.then(() => "done", (e: Error) => "error " + e.message), timeout(1000)]);
    lock = s.lock();
  }
  const locked = await Promise.race([lock.then(() => "done"), timeout(1000)]);
  return { flushed, locked, state: s.state, keyGone: s.keyId === null, onDisk: files.get(P)!.body };
}

{
  const r = await scenario(false);
  eq(r.flushed, "done", "the edit's save finishes (no wait on each other)");
  eq(r.locked, "done", "and the lock finishes after it");
  eq(r.onDisk, "new text typed", "the typed text is on disk");
  assert(r.state === "locked" && r.keyGone, "locked, key dropped");
}
{
  const r = await scenario(true);
  eq(r.locked, "done", "a lock that saves the edit itself finishes too");
  eq(r.onDisk, "new text typed", "with the typed text on disk");
  assert(r.state === "locked" && r.keyGone, "locked, key dropped");
}

// Same round: an edit began from the text readBody answered, but read the
// version it expects one step later. A read of the note landing in between
// (another device's save) left the edit on the OLD text while expecting the
// NEW version, so saving it would replace theirs with no conflict. The edit
// now starts from one version: text and expected save id agree.
{
  const files = new Map<string, FF>();
  let seq = 0;
  const prefix = (f: FF) => ({ version: 1, noteId: f.header.id, keyId: K, saveId: f.saveId, extensions: [] });
  const deps = {
    listNotes: (folder: string) => [...files.keys()].filter((p) => p.startsWith(folder + "/")),
    notePath: (folder: string, id: string) => `${folder}/${id}.stashsec`,
    async inspect(p: string) { const f = files.get(p); return f ? { ok: true, value: prefix(f) } : { ok: false, reason: "missing", detail: "" }; },
    async readHeader(p: string) { const f = files.get(p); return f ? { ok: true, value: { prefix: prefix(f), header: f.header, fromBackup: false } } : { ok: false, reason: "missing", detail: "" }; },
    async read(p: string) { const f = files.get(p); return f ? { ok: true, value: { prefix: prefix(f), header: f.header, body: f.body, fromBackup: false } } : { ok: false, reason: "missing", detail: "" }; },
    async write(folder: string, _k: unknown, note: any) {
      const path = `${folder}/${note.header.id}.stashsec`;
      const f = { saveId: `s${++seq}`, header: note.header, body: note.body };
      files.set(path, f);
      return { path, prefix: prefix(f) };
    },
  } as unknown as SecureSessionDeps;
  const P = `${F}/n1.stashsec`;
  files.set(P, { saveId: "s0", header: hdr("n1"), body: "old" });
  const s = new SecureSession(F, { keyId: K, dek: new Uint8Array(32).fill(7) }, deps, 1 << 20);
  await s.open();
  const first = await s.readBody("n1");
  assert(first.ok && first.value === "old", "test setup: the old text is cached");
  const orig = s.readBody.bind(s);
  let landed = false;
  (s as any).readBody = async (id: string) => {
    const r = await orig(id);
    if (!landed) {
      landed = true;
      files.set(P, { saveId: "theirs", header: hdr("n1"), body: "their newer text" });
      await s.fileEvent("modify", P);       // their save is read in right after the answer
    }
    return r;
  };
  const b = await s.beginEdit("n1", "spare2");
  assert(landed, "test setup: their save landed while the edit began");
  assert(b.ok, "the edit began");
  if (b.ok) {
    eq(b.value.text, "their newer text", "the edit starts from the version now there");
    eq(b.value.expect, "theirs", "and expects that same version");
  }
}

// Same round: a lock that can't keep the new-note box's unsent text (0.685.0:
// nowhere to keep it here) says so; whitespace alone isn't worth a notice.
for (const [draft, said] of [["unsent words", "text"], ["  \n ", false], ["", false]] as const) {
  const files = new Map<string, FF>([[`${F}/n1.stashsec`, { saveId: "s0", header: hdr("n1"), body: "old" }]]);
  const prefix = (f: FF) => ({ version: 1, noteId: f.header.id, keyId: K, saveId: f.saveId, extensions: [] });
  const deps = {
    listNotes: (folder: string) => [...files.keys()].filter((p) => p.startsWith(folder + "/")),
    notePath: (folder: string, id: string) => `${folder}/${id}.stashsec`,
    async inspect(p: string) { const f = files.get(p)!; return { ok: true, value: prefix(f) }; },
    async readHeader(p: string) { const f = files.get(p)!; return { ok: true, value: { prefix: prefix(f), header: f.header, fromBackup: false } }; },
    async read(p: string) { const f = files.get(p)!; return { ok: true, value: { prefix: prefix(f), header: f.header, body: f.body, fromBackup: false } }; },
    async write() { throw new Error("not used"); },
  } as unknown as SecureSessionDeps;
  const s = new SecureSession(F, { keyId: K, dek: new Uint8Array(32).fill(7) }, deps, 1 << 20);
  await s.open();
  s.draft = draft;
  await s.lock();
  eq(s.clearedDraft, said, `a lock with ${JSON.stringify(draft)} in the new-note box ${said ? "says" : "doesn't say"} it was cleared`);
  eq(s.draft, "", "and the box is empty after the lock");
}
assert(secureDraftClearedWords("A/Sec", true, "text").startsWith("“Sec” locked."), "the notice names the folder only");
