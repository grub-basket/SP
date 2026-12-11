// Run via `node scripts/tests/run.mjs`.
// Continuous review, phase 1 round 2, pair (e): a lock whose save of the edit
// in progress failed with an ordinary write error (a full disk, a share that
// dropped, a backup that couldn't be staged) threw the typed text away
// without a word. It now tries the text once as a new note ("failed"), and
// otherwise says it's gone ("lost"); the lock goes ahead either way.

import { SecureSession, secureRescueWords, type SecureSessionDeps } from "../../src/secure-session";
import type { SecureNoteHeader, SecureKey } from "../../src/secure-note-format";
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const F = "Vault/Sec";
const hdr = (id: string, title: string): SecureNoteHeader => ({ v: 1, id, parent: "__root__", created: "2026-11-28T10:00:00.000Z", title, tags: [], links: [], attachments: [], fm: {} });

async function run(fail: "own" | "all" | "stuckCopyOnce" | "copyLands" | "noteLands", opts: { renamedTo?: string; readFromBackup?: boolean; readThrows?: boolean } = {}) {
  const files = new Map<string, { saveId: string; header: SecureNoteHeader; body: string }>();
  let failing = false;
  let sRef: SecureSession | null = null;
  const typedDuringCopy: boolean[] = [];
  const pre = (f: { saveId: string; header: SecureNoteHeader }, keyId = "k1") => ({ version: 1, noteId: f.header.id, keyId, saveId: f.saveId, extensions: [] });
  const deps: SecureSessionDeps = {
    listNotes: (folder) => [...files.keys()].filter((p) => p.slice(0, p.lastIndexOf("/")) === folder),
    notePath: (folder, id) => `${folder}/${id}.stashsec`,
    async inspect(path) { const f = files.get(path); if (!f) return { ok: false, reason: "missing", detail: "" }; return { ok: true, value: pre(f) }; },
    async readHeader(path) { const f = files.get(path)!; return { ok: true, value: { prefix: pre(f), header: f.header, fromBackup: false } }; },
    async read(path) {
      if (failing && opts.readThrows) throw new Error("EIO: read");
      const f = files.get(path); if (!f) return { ok: false, reason: "missing", detail: "" };
      return { ok: true, value: { prefix: pre(f), header: f.header, body: f.body, fromBackup: failing && !!opts.readFromBackup } };
    },
    writesGoTo: (folder) => (failing && opts.renamedTo ? opts.renamedTo : folder),
    async write(folder0, key, note) {
      const folder = failing && opts.renamedTo ? opts.renamedTo : folder0;
      const path = `${folder}/${note.header.id}.stashsec`;
      if (failing && fail === "stuckCopyOnce") {
        if (files.has(path) && note.expectSaveId && files.get(path)!.saveId !== note.expectSaveId) { const err: any = new Error("changed"); err.code = "conflict"; throw err; }
        if (!files.has(path)) { failing = false; throw new Error(`Couldn't stage ${path}: EIO. Nothing was changed.`); }
      } else if (failing && (fail === "copyLands" || fail === "noteLands")) {
        // Lands, then fails its own check (Rule 5's read-back and put-back).
        const lands = fail === "copyLands" ? !files.has(path) : files.has(path);
        if (lands) files.set(path, { saveId: "s" + Math.random(), header: note.header, body: note.body });
        throw new Error(`Couldn't read ${path} back after saving, and the previous version couldn't be put back.`);
      } else if (failing && (fail === "all" || files.has(path))) throw new Error(`Couldn't stage ${path}: EIO. Nothing was changed.`);
      // Typing while the rescue copy is written: does the box still take it?
      if (failing && !files.has(path) && sRef) { const before = sRef.editing?.text; sRef.stageEdit("typed during the copy"); typedDuringCopy.push(sRef.editing?.text !== before); }
      const saveId = "s" + Math.random();
      files.set(path, { saveId, header: note.header, body: note.body });
      return { path, prefix: { version: 1, noteId: note.header.id, keyId: key.keyId, saveId, extensions: [] } };
    },
  };
  files.set(`${F}/a.stashsec`, { saveId: "x1", header: hdr("a", "A"), body: "original" });
  const k: SecureKey = { keyId: "k1", dek: new Uint8Array(32).fill(7) };
  const s = new SecureSession(F, k, deps, 1 << 20);
  sRef = s;
  await s.open();
  const b = await s.beginEdit("a", "spare1");
  assert(b.ok, "the edit begins");
  s.stageEdit("original + typed text");
  if (fail === "stuckCopyOnce") files.get(`${F}/a.stashsec`)!.saveId = "theirs";   // another device saved
  if (opts.renamedTo) for (const [p, v] of [...files]) if (p.startsWith(`${F}/`)) { files.delete(p); files.set(opts.renamedTo + p.slice(F.length), v); }   // the rename itself
  failing = true;
  let threw = false;
  try { await s.lock(); } catch { threw = true; }
  return { threw, s, files, k, typedDuringCopy };
}

{
  const { threw, s, files, k, typedDuringCopy } = await run("own");
  eq(typedDuringCopy, [false], "the box stops taking text while the rescue copy is written (fix review 2)");
  assert(!threw && s.state === "locked", "write error over the note: the lock still goes ahead");
  eq(s.rescuedEdit, "failed", "write error over the note: said, and saved as a new note");
  eq(files.get(`${F}/spare1.stashsec`)?.body, "original + typed text", "the typed text is in the new note");
  eq(files.get(`${F}/a.stashsec`)?.body, "original", "the note keeps its last saved version");
  assert((s as any).key === null && k.dek.some((x) => x !== 0), "the session's own key copy is gone after the rescue save (the caller's key is the caller's)");
}
{
  const { threw, s, files } = await run("all");
  assert(!threw && s.state === "locked", "no write works: the lock still goes ahead");
  eq(s.rescuedEdit, "lost", "no write works: said, not silent");
  eq(s.rescueLostWhy, "failed", "and why: saving over the note failed");
  assert(!files.has(`${F}/spare1.stashsec`), "no write works: nothing was written");
  eq(s.editing, null, "no write works: the text isn't kept in memory");
}
{
  eq(secureRescueWords("V/Sec", "lost", true, "failed"), "“Sec” locked, but your last edit couldn't be saved, and it's gone. The note keeps its last saved version.", "words: lost");
  eq(secureRescueWords("V/Sec", "lost", true, "gone"), "“Sec” locked, but your last edit couldn't be saved, and it's gone. Its note had been deleted.", "words: lost, note deleted (fix review 2)");
  eq(secureRescueWords("V/Sec", "lost", false, "conflict"), "Your last edit in “Sec” couldn't be saved, and it's gone. The note keeps the version saved somewhere else.", "words: lost, changed elsewhere (fix review 2)");
  eq(secureRescueWords("V/Sec", "failed", false), "Your edit in “Sec” couldn't be saved over its note, so it was saved as a new note.", "words: failed, Replace key hold");
  eq(secureRescueWords("V/Sec", "gone", true), "“Sec” locked. Your edit was saved as a new note, because the note had been deleted.", "words: gone, as before");
  eq(secureRescueWords("V/Sec", "conflict", true), "“Sec” locked. Your edit was saved as a new note, because the note had been changed somewhere else.", "words: conflict, as before");
}
{
  // Fix review: a stuck edit (the note changed elsewhere) whose first copy
  // failed, saved by the retry, keeps its own reason.
  const { s, files } = await run("stuckCopyOnce");
  eq(s.rescuedEdit, "conflict", "stuck edit, first copy failed, retry saved it: said as 'changed somewhere else'");
  eq(files.get(`${F}/spare1.stashsec`)?.body, "original + typed text", "the typed text is in the new note");
}
{
  // Fix review 3: the copy landed but its check failed: not "lost".
  const { s, files } = await run("copyLands");
  eq(s.rescuedEdit, "failed", "the rescue copy landed though its write reported an error: said as saved as a new note, not lost");
  eq(files.get(`${F}/spare1.stashsec`)?.body, "original + typed text", "and it is there");
}
{
  // Fix review 3: the save over the note landed but its check failed, and the
  // copy failed too: the note holds the text, so nothing is lost or said.
  const { s, files } = await run("noteLands");
  eq(s.rescuedEdit, null, "the note itself holds the text: no 'lost' notice");
  eq(files.get(`${F}/a.stashsec`)?.body, "original + typed text", "the note holds the typed text");
  assert(s.state === "locked", "and the lock went ahead");
}
{
  // Fix review 4: the folder was renamed while open; the copy landed in the
  // new place though its write threw: found there, not "lost".
  const { s, files } = await run("copyLands", { renamedTo: "Vault/Renamed" });
  eq(s.rescuedEdit, "failed", "renamed folder: the copy in the new place is found");
  eq(files.get("Vault/Renamed/spare1.stashsec")?.body, "original + typed text", "and it is there");
}
{
  // A matching body that came from a backup's copy doesn't count; a read that
  // throws doesn't either: "lost", and the lock still goes ahead.
  const a = await run("copyLands", { readFromBackup: true });
  eq(a.s.rescuedEdit, "lost", "text only in a backup's copy: not counted as saved");
  const b = await run("copyLands", { readThrows: true });
  eq(b.s.rescuedEdit, "lost", "the reads throw: lost, said");
  assert(b.s.state === "locked" && (b.s as any).key === null, "and the lock still went ahead, its key copy gone");
}

