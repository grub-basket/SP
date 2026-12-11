/* Pure tests for src/secure-session.ts (0.620.2: an open secure folder). The
 * note store is faked: each file is { saveId, keyId, header, body } or a
 * failure, so the session's index / problems / events / lock logic is tested
 * without crypto (the store itself is covered by secure-note.test.ts). */
import { BodyCache, SecureEditError, SecureSession, bodyCacheCap, type SecureSessionDeps } from "../../src/secure-session";
import type { SecureExtension, SecureFailure, SecureKey, SecureNoteHeader } from "../../src/secure-note-format";
import type { SecureNoteSave } from "../../src/secure-note-store";
import type { SecureFileInfo } from "../../src/secure-file-format";
import { secureKeyFor, secureTrashOwner, secureTrashPath } from "../../src/secure-note-format";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const F = "Vault/Sec";
const K = "key11111";
const hdr = (id: string, title: string, parent = "__root__"): SecureNoteHeader =>
  ({ v: 1, id, parent, created: "2026-11-28T10:00:00.000Z", title, tags: [], links: [], attachments: [], fm: {} });

type FakeFile = { saveId: string; keyId: string; header: SecureNoteHeader; body: string; exts?: SecureExtension[] } | { fail: SecureFailure };

function fakeDeps() {
  const files = new Map<string, FakeFile>();
  const calls = { inspect: 0, readHeader: 0, read: 0, write: 0 };
  let saveSeq = 0;
  let writeGate: Promise<void> | null = null;
  const gates = { read: null as Promise<void> | null, readHeader: null as Promise<void> | null };
  /** path → a failure inspect reports while readHeader still works (a damaged
   *  main file with a good hidden backup). */
  const inspectFail = new Map<string, SecureFailure>();
  /** Every key a write was asked to seal with (copied). */
  const writeKeys: Uint8Array[] = [];
  /** 0.648.0 (G1): each write's expectSaveId, in order. */
  const expects: (string | null | undefined)[] = [];
  const deps: SecureSessionDeps = {
    listNotes: (folder) => [...files.keys()].filter((p) => p.endsWith(".stashsec") && p.slice(0, p.lastIndexOf("/")) === folder),
    notePath: (folder, id) => `${folder}/${id}.stashsec`,
    async inspect(path) {
      calls.inspect++;
      const bad = inspectFail.get(path);
      if (bad) return { ok: false, reason: bad, detail: bad };
      const f = files.get(path);
      if (!f) return { ok: false, reason: "missing", detail: "no file" };
      if ("fail" in f) return { ok: false, reason: f.fail, detail: f.fail };
      const name = path.slice(path.lastIndexOf("/") + 1, -".stashsec".length);
      if (name !== f.header.id) return { ok: false, reason: "id-mismatch", detail: "name" };
      return { ok: true, value: { version: 1, noteId: f.header.id, keyId: f.keyId, saveId: f.saveId, extensions: f.exts ?? [] } };
    },
    async readHeader(path, key) {
      calls.readHeader++;
      if (gates.readHeader) await gates.readHeader;
      const f = files.get(path);
      if (!f) return { ok: false, reason: "missing", detail: "no file" };
      if ("fail" in f) return { ok: false, reason: f.fail, detail: f.fail };
      if (!secureKeyFor(key, f.keyId)) return { ok: false, reason: "other-key", detail: "k" };   // 0.635.0: ring-aware
      return { ok: true, value: { prefix: { version: 1, noteId: f.header.id, keyId: f.keyId, saveId: f.saveId, extensions: f.exts ?? [] }, header: f.header, fromBackup: false } };
    },
    async read(path, key) {
      calls.read++;
      const snapshot = files.get(path);                 // the bytes as they were when the read began
      if (gates.read) await gates.read;
      const f = snapshot;
      if (!f) return { ok: false, reason: "missing", detail: "no file" };
      if ("fail" in f) return { ok: false, reason: f.fail, detail: f.fail };
      if (!secureKeyFor(key, f.keyId)) return { ok: false, reason: "other-key", detail: "k" };   // 0.635.0: ring-aware
      return { ok: true, value: { prefix: { version: 1, noteId: f.header.id, keyId: f.keyId, saveId: f.saveId, extensions: f.exts ?? [] }, header: f.header, body: f.body, fromBackup: false } };
    },
    async write(folder, key, note: SecureNoteSave) {
      calls.write++;
      if (writeGate) await writeGate;
      writeKeys.push(key.dek.slice());
      const path = `${folder}/${note.header.id}.stashsec`;
      // 0.648.0 (G1): like the store, a save naming the version it replaces
      // is refused when the file there isn't that one (nothing written).
      expects.push(note.expectSaveId);
      const cur = files.get(path);
      if (note.expectSaveId === null && cur) throw Object.assign(new Error("taken"), { code: "conflict" });
      if (typeof note.expectSaveId === "string") {
        if (!cur) throw Object.assign(new Error("gone"), { code: "gone" });
        if ("fail" in cur || cur.saveId !== note.expectSaveId) throw Object.assign(new Error("changed"), { code: "conflict" });
      }
      const saveId = `s${++saveSeq}`;
      files.set(path, { saveId, keyId: key.keyId, header: note.header, body: note.body, ...(note.extensions?.length ? { exts: note.extensions } : {}) });
      return { path, prefix: { version: 1, noteId: note.header.id, keyId: key.keyId, saveId, extensions: note.extensions ?? [] } };
    },
  };
  return { deps, files, calls, gates, inspectFail, writeKeys, expects, gate: (p: Promise<void> | null) => { writeGate = p; } };
}
const opened = () => { let release!: () => void; const p = new Promise<void>((r) => { release = r; }); return { p, release }; };

const key = (): SecureKey => ({ keyId: K, dek: new Uint8Array(32).fill(7) });

// ---- BodyCache ----
{
  const c = new BodyCache(100);
  __assert(c.set("a", "x".repeat(20)), "40 bytes fit");          // UTF-16: 2 bytes a char
  __assert(c.set("b", "y".repeat(20)), "80 bytes fit");
  __eq(c.bytes, 80, "bytes counted");
  c.get("a");                                                     // a is now the most recent
  __assert(c.set("c", "z".repeat(20)), "a third evicts the least recently used");
  __assert(c.has("a") && !c.has("b") && c.has("c"), "b (least recent) went, a stayed");
  __assert(!c.set("big", "q".repeat(51)), "bigger than the whole cap: refused");
  __assert(!c.has("big"), "and not kept");
  __assert(c.setHtml("a", "h".repeat(10)), "html counts too");
  __assert(c.bytes <= 100, "still under the cap");
  c.delete("a"); c.delete("nope");
  __eq(c.size, 1, "delete");
  c.clear();
  __eq([c.size, c.bytes], [0, 0], "clear");
  __eq(bodyCacheCap(false), 32 * 1024 * 1024, "desktop cap");
  __eq(bodyCacheCap(true), 8 * 1024 * 1024, "phone cap");
}

// ---- open: good notes indexed, the rest listed as problems ----
const run = async () => {
  // 0.635.0: a session opened with Replace key's read-only ring lists notes
  // sealed with an older key, reads their text, and seals every save with the
  // CURRENT key. A note sealed with a key outside the ring is still a problem.
  {
    const { deps, files, writeKeys } = fakeDeps();
    files.set(`${F}/n1.stashsec`, { saveId: "y1", keyId: "oldkey01", header: hdr("n1", "Old one"), body: "old body" });
    files.set(`${F}/n2.stashsec`, { saveId: "y2", keyId: K, header: hdr("n2", "New one"), body: "new body" });
    files.set(`${F}/n3.stashsec`, { saveId: "y3", keyId: "strange1", header: hdr("n3", "Stranger"), body: "" });
    const old = { keyId: "oldkey01", dek: new Uint8Array(32).fill(5) };
    const k: SecureKey = { keyId: K, dek: new Uint8Array(32).fill(7), previous: [old] };
    const s = new SecureSession(F, k, deps, 1000);
    await s.open();
    __eq(s.headerList().map((h) => h.title).sort(), ["New one", "Old one"], "notes on the current key and on an older one are listed");
    __eq(s.problems().map((p) => p.reason), ["other-key"], "a key outside the ring is still a problem");
    __eq(s.keyId, K, "the session's key is the current one");
    __eq(s.oldKeyNoteCount(), 1, "one listed note is still on the older key");
    const r = await s.readBody("n1");
    __assert(r.ok && r.value === "old body", "an old-key note's text opens");
    await s.updateNote("n1", "edited body");
    const f = files.get(`${F}/n1.stashsec`) as { keyId: string };
    __eq(f.keyId, K, "saving an old-key note seals it with the current key");
    __eq(s.oldKeyNoteCount(), 0, "and it no longer counts as on the older key");
    __assert(writeKeys[writeKeys.length - 1].every((b) => b === 7), "with the current key's bytes, never the old key's");
    await s.lock();
    __assert(old.dek.every((b) => b === 5) && k.dek.every((b) => b === 7), "the caller's keys are untouched (the session zeroed its own copies)");
  }
  {
    const { deps, files } = fakeDeps();
    files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: hdr("a1", "Alpha"), body: "alpha body" });
    files.set(`${F}/b2.stashsec`, { saveId: "x2", keyId: K, header: hdr("b2", "Beta", "a1"), body: "beta" });
    files.set(`${F}/a1 (1).stashsec`, { saveId: "x9", keyId: K, header: hdr("a1", "Alpha copy"), body: "" });
    files.set(`${F}/d4.stashsec`, { fail: "decrypt-failed" });
    files.set(`${F}/e5.stashsec`, { saveId: "x5", keyId: "otherkey", header: hdr("e5", "Other"), body: "" });
    files.set(`${F}/sub/f6.stashsec`, { saveId: "x6", keyId: K, header: hdr("f6", "Sub"), body: "" });
    files.set(`${F}/plain.md`, { saveId: "x7", keyId: K, header: hdr("plain", "md"), body: "" });
    const k = key();
    const s = new SecureSession(F, k, deps, 1000);
    let ticks = 0;
    await s.open(() => { ticks++; });
    __eq(s.state, "open", "opened");
    __eq(s.headerList().map((h) => h.title).sort(), ["Alpha", "Beta"], "only readable notes directly in the folder");
    __eq(s.problems().map((p) => p.reason), ["conflict-copy", "decrypt-failed", "other-key"], "conflict copy, damaged, other key");
    __eq([s.progress.done, s.progress.total, ticks], [5, 5, 5], "progress over the folder's .stashsec files only");
    __assert(s.header("b2")?.parent === "a1", "headers kept as read");

    // ---- events ----
    let changes = 0;
    s.onChange(() => { changes++; });
    await s.fileEvent("modify", `${F}/a1.stashsec`);
    __eq(changes, 0, "same save id: nothing changed");
    files.set(`${F}/a1.stashsec`, { saveId: "x1b", keyId: K, header: hdr("a1", "Alpha 2"), body: "new" });
    await s.readBody("a1");                                         // cache the old body first? (re-read below)
    files.set(`${F}/a1.stashsec`, { saveId: "x1c", keyId: K, header: hdr("a1", "Alpha 3"), body: "newer" });
    await s.fileEvent("modify", `${F}/a1.stashsec`);
    __eq(s.header("a1")?.title, "Alpha 3", "another device's save is read");
    __assert(!s.bodies.has("a1"), "its cached body is dropped");
    files.set(`${F}/c3.stashsec`, { saveId: "x3", keyId: K, header: hdr("c3", "Gamma"), body: "g" });
    await s.fileEvent("create", `${F}/c3.stashsec`);
    __eq(s.header("c3")?.title, "Gamma", "a synced-in note appears");
    files.delete(`${F}/c3.stashsec`);
    await s.fileEvent("delete", `${F}/c3.stashsec`);
    __eq(s.header("c3"), null, "a deleted note goes");
    files.set(`${F}/d4.stashsec`, { saveId: "x4", keyId: K, header: hdr("d4", "Delta"), body: "d" });
    await s.fileEvent("modify", `${F}/d4.stashsec`);
    __eq(s.header("d4")?.title, "Delta", "a damaged note fixed by a later sync is listed");
    __assert(!s.problems().some((p) => p.path.endsWith("d4.stashsec")), "and leaves the problems");
    files.set(`${F}/b2.stashsec`, { fail: "truncated" });
    await s.fileEvent("modify", `${F}/b2.stashsec`);
    __eq(s.header("b2"), null, "a note that turns unreadable leaves the list");
    __assert(s.problems().some((p) => p.reason === "truncated"), "and is listed as a problem");
    files.delete(`${F}/a1 (1).stashsec`);
    await s.fileEvent("delete", `${F}/a1 (1).stashsec`);
    __assert(!s.problems().some((p) => p.reason === "conflict-copy"), "a deleted conflict copy leaves the problems");
    await s.fileEvent("create", `${F}/sub/f7.stashsec`);
    __eq(s.header("f7"), null, "a subfolder's file is not this folder's");

    // ---- bodies ----
    const r = await s.readBody("a1");
    __assert(r.ok && r.value === "newer", "body decrypted on request");
    __assert(s.bodies.has("a1"), "and cached");
    files.set(`${F}/g7.stashsec`, { saveId: "x8", keyId: K, header: hdr("g7", "Big"), body: "B".repeat(600) });
    await s.fileEvent("create", `${F}/g7.stashsec`);
    const big = await s.readBody("g7");
    __assert(big.ok && big.value.length === 600, "a body bigger than the cap is still returned");
    __assert(!s.bodies.has("g7"), "but not kept");

    // ---- lock ----
    s.draft = "unsent";
    await s.lock();
    __eq(s.state, "locked", "locked");
    __eq([s.headerList().length, s.problems().length, s.bodies.size, s.draft], [0, 0, 0, ""], "everything dropped");
    __assert(k.dek.every((b) => b === 7), "the caller's key is untouched (the session zeroed its own copy)");
    let threw = false;
    try { await s.saveNote({ header: hdr("z9", "Z"), body: "z" }); } catch { threw = true; }
    __assert(threw, "no save after lock");
    const r2 = await s.readBody("a1");
    __assert(!r2.ok, "no read after lock");
  }

  // ---- our own saves are recognised; an event during a save waits for it ----
  {
    const { deps, files, calls, gate } = fakeDeps();
    files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: hdr("a1", "Alpha"), body: "a" });
    const s = new SecureSession(F, key(), deps, 1000);
    await s.open();
    const before = calls.readHeader;
    let release!: () => void;
    gate(new Promise<void>((r) => { release = r; }));
    const saving = s.saveNote({ header: hdr("n1", "New note"), body: "typed" });
    // The vault's create event fires while the write is still in flight.
    const event = s.fileEvent("create", `${F}/n1.stashsec`);
    release();
    await saving; await event;
    __eq(s.header("n1")?.title, "New note", "the saved note is indexed");
    __eq(calls.readHeader, before, "its own event didn't re-read it");
    __assert(s.bodies.has("n1"), "its body is cached from what was typed");
    gate(null);
    // 0.628.0: a save raises the note's version (Find reuses a verdict only
    // while it stays the same), even when the same header object is passed.
    const v1 = s.noteVersion("n1");
    const same = s.header("n1")!;
    await s.saveNote({ header: same, body: "typed again" });
    __assert(s.noteVersion("n1") > v1, "a save with the same header object still raises the note's version");
    await s.saveNote({ header: hdr("n1", "Renamed"), body: "typed 2" });
    await s.fileEvent("modify", `${F}/n1.stashsec`);
    __eq(calls.readHeader, before, "a second save's event is recognised too");
    // lock waits for a save in flight
    let release2!: () => void;
    gate(new Promise<void>((r) => { release2 = r; }));
    const saving2 = s.saveNote({ header: hdr("n2", "Two"), body: "2" });
    const locking = s.lock();
    let lockedEarly = s.state === "locked";
    release2();
    await saving2; await locking;
    __assert(!lockedEarly, "lock waits for the save in flight");
    __eq(s.state, "locked", "then locks");
    __eq(s.header("n2"), null, "and keeps nothing");
  }

  // ---- blind review 1: a save queued while lock() waits never seals with a zeroed key ----
  {
    const { deps, files, gate, writeKeys } = fakeDeps();
    files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: hdr("a1", "Alpha"), body: "a" });
    const s = new SecureSession(F, key(), deps, 1000);
    await s.open();
    const g = opened();
    gate(g.p);
    const saveA = s.saveNote({ header: hdr("a1", "A"), body: "a" });
    const locking = s.lock();
    let refused = false;
    try { await s.saveNote({ header: hdr("a1", "B"), body: "b" }); } catch { refused = true; }
    __assert(refused, "a save asked for after lock() began is refused");
    g.release();
    await saveA; await locking;
    __assert(writeKeys.length === 1, "only the save already in flight was written");
    __assert(writeKeys.every((k) => k.some((b) => b !== 0)), "never with a zeroed key");
    __eq(files.get(`${F}/a1.stashsec`) && "header" in files.get(`${F}/a1.stashsec`)! ? (files.get(`${F}/a1.stashsec`) as { header: SecureNoteHeader }).header.title : null, "A", "the in-flight save landed");
  }

  // ---- blind review 2: a read overtaken by a newer save never puts the old version back ----
  {
    const { deps, files, gates } = fakeDeps();
    files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: hdr("a1", "Old title"), body: "old body" });
    const s = new SecureSession(F, key(), deps, 1000);
    await s.open();
    const g = opened();
    gates.read = g.p;
    const reading = s.readBody("a1");                 // starts on the old bytes
    await Promise.resolve();
    gates.read = null;                                 // later reads aren't held
    await s.saveNote({ header: hdr("a1", "New title"), body: "new body" });
    g.release();
    const r = await reading;
    __eq(s.header("a1")?.title, "New title", "the index keeps the newer save");
    __assert(r.ok && r.value === "new body", "the overtaken read is answered with the current body");
    __eq(s.bodies.get("a1")?.text, "new body", "and the cache holds it");
  }

  // ---- blind review 2b: an event's header read overtaken by our save is dropped ----
  // 0.648.0 (G1): a save over a version the index hasn't seen yet (another
  // device's, its read still under way) is now refused by the store instead
  // of landing on it; the outside version is what ends up listed.
  {
    const { deps, files, gates } = fakeDeps();
    files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: hdr("a1", "Old"), body: "o" });
    const s = new SecureSession(F, key(), deps, 1000);
    await s.open();
    files.set(`${F}/a1.stashsec`, { saveId: "x2", keyId: K, header: hdr("a1", "Outside"), body: "x" });
    const g = opened();
    gates.readHeader = g.p;
    const ev = s.fileEvent("modify", `${F}/a1.stashsec`);
    await new Promise((r) => setTimeout(r, 0));
    gates.readHeader = null;
    let refused = "";
    try { await s.saveNote({ header: hdr("a1", "Ours"), body: "ours" }); } catch (e) { refused = e instanceof SecureEditError ? e.kind : "other"; }
    g.release();
    await ev;
    __eq(refused, "conflict", "our save over the unseen outside version is refused");
    __eq([s.header("a1")?.title, (files.get(`${F}/a1.stashsec`) as { body: string }).body], ["Outside", "x"], "the outside version is kept and listed");
  }

  // ---- blind review 4: a damaged main file that opens from its backup stays listed ----
  {
    const { deps, files, inspectFail } = fakeDeps();
    files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: hdr("a1", "Recovered"), body: "r" });
    inspectFail.set(`${F}/a1.stashsec`, "truncated");
    const s = new SecureSession(F, key(), deps, 1000);
    await s.open();
    __eq(s.header("a1")?.title, "Recovered", "read through the backup, not listed as damaged");
    __eq(s.problems().length, 0, "no problem listed");
  }

  // ---- blind review 5: a file deleted while its header was read leaves no problem ----
  {
    const { deps, files, gates } = fakeDeps();
    files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: hdr("a1", "Gone soon"), body: "g" });
    const s = new SecureSession(F, key(), deps, 1000);
    const g = opened();
    gates.readHeader = g.p;
    const opening = s.open();
    await new Promise((r) => setTimeout(r, 0));
    files.delete(`${F}/a1.stashsec`);
    g.release();
    await opening;
    __eq([s.headerList().length, s.problems().length], [0, 0], "no note and no stuck 'missing' problem");
  }

  // ---- lock while opening stops the open ----
  {
    const { deps, files } = fakeDeps();
    for (let i = 0; i < 5; i++) files.set(`${F}/n${i}.stashsec`, { saveId: `x${i}`, keyId: K, header: hdr(`n${i}`, `N${i}`), body: "" });
    const s = new SecureSession(F, key(), deps, 1000);
    let locked = false;
    await s.open(() => { if (!locked && s.progress.done === 2) { locked = true; void s.lock(); } });
    __eq(s.state, "locked", "a lock during opening wins");
    __eq(s.headerList().length, 0, "nothing kept");
  }
};
await run();

// ---- 0.623.0: editing, autosave, the lock's save, undo / redo ----
const run4c = async () => {
  const kindOf = async (p: Promise<unknown>): Promise<string> => {
    try { await p; return "ok"; } catch (e) { return e instanceof SecureEditError ? e.kind : `other: ${(e as Error).message}`; }
  };
  /** A session over one note "a1" (saveId x1), plus manual timers. */
  const setup = async () => {
    const t = fakeDeps();
    const timers: (() => void)[] = [];
    t.deps.setTimer = (fn) => { timers.push(fn); return timers.length; };
    t.deps.clearTimer = (h) => { timers[h - 1] = () => { /* cleared */ }; };
    t.files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: { ...hdr("a1", "Alpha"), position: 1024 }, body: "alpha" });
    const s = new SecureSession(F, key(), t.deps, 10_000);
    await s.open();
    const fire = () => { const fns = timers.splice(0); for (const f of fns) f(); };
    /** Another device saves a1 (new save id), and its event arrives. */
    const otherDevice = async (body: string, parent = "__root__") => {
      t.files.set(`${F}/a1.stashsec`, { saveId: "other", keyId: K, header: { ...hdr("a1", "Theirs", parent), position: 1024 }, body });
      await s.fileEvent("modify", `${F}/a1.stashsec`);
    };
    return { ...t, s, timers, fire, otherDevice };
  };
  const bodyOf = (files: Map<string, FakeFile>, id: string): string | undefined => {
    const f = files.get(`${F}/${id}.stashsec`);
    return f && !("fail" in f) ? f.body : undefined;
  };
  const fileOf = (files: Map<string, FakeFile>, id: string) => {
    const f = files.get(`${F}/${id}.stashsec`);
    if (!f || "fail" in f) throw new Error(`no file ${id}`);
    return f;
  };

  // updateNote: header from the index at save time; title redone; modified set
  {
    const { s, files, otherDevice } = await setup();
    files.set(`${F}/p9.stashsec`, { saveId: "p", keyId: K, header: hdr("p9", "Parent"), body: "parent" });
    await s.fileEvent("create", `${F}/p9.stashsec`);
    await otherDevice("theirs", "p9");                  // moved under p9 on another device
    __eq(await s.updateNote("a1", "# New title\nbody", { expect: "other" }), true, "written");
    const f = fileOf(files, "a1");
    __eq([f.header.parent, f.header.position, f.header.title, f.body], ["p9", 1024, "New title", "# New title\nbody"], "parent and position kept from the index, title from the text");
    __assert(typeof f.header.modified === "string", "modified set");
    __eq(s.saveIdOf("a1"), f.saveId, "index follows the save");
  }
  // 0.632.0: a save puts the text's #tags in the sealed header (bodyTags),
  // leaves the note's own tags alone, and drops them when the text has none.
  {
    const { s, files } = await setup();
    await s.changeHeaders([{ id: "a1", patch: { tagsAdd: ["task"] } }], "Mark as task");
    __eq(await s.updateNote("a1", "Alpha\nmilk #errand and `#code`"), true, "written");
    __eq([fileOf(files, "a1").header.tags, fileOf(files, "a1").header.bodyTags], [["task"], ["errand"]], "own tag kept, #tag from the text added, code skipped");
    __eq(s.header("a1")?.bodyTags, ["errand"], "the index has them too");
    __eq(await s.updateNote("a1", "Alpha\nno tags now"), true, "written again");
    __eq([fileOf(files, "a1").header.tags, "bodyTags" in fileOf(files, "a1").header], [["task"], false], "text without tags: bodyTags gone, task kept");
  }
  // 0.632.0: a rescue copy of a stuck edit gets its text's tags as well
  {
    const { s, files, otherDevice } = await setup();
    await s.beginEdit("a1", "spare1");
    await otherDevice("theirs");
    s.stageEdit("mine #rescued");
    await s.flushEdit();
    await s.resolveEdit("copy");
    __eq(fileOf(files, "spare1").header.bodyTags, ["rescued"], "the copy carries the #tag");
  }
  // conflict / force / unchanged / gone / locked
  {
    const { s, files, calls, otherDevice } = await setup();
    await otherDevice("theirs");
    const w = calls.write;
    __eq(await kindOf(s.updateNote("a1", "mine", { expect: "x1" })), "conflict", "changed elsewhere: refused");
    __eq([calls.write, bodyOf(files, "a1")], [w, "theirs"], "and nothing written");
    __eq(await s.updateNote("a1", "mine", { expect: "x1", force: true }), true, "force overwrites");
    __eq(bodyOf(files, "a1"), "mine", "overwritten");
    await s.readBody("a1");
    const w2 = calls.write;
    __eq(await s.updateNote("a1", "mine"), false, "same text as cached: nothing written");
    __eq(calls.write, w2, "no write");
    files.delete(`${F}/a1.stashsec`);
    await s.fileEvent("delete", `${F}/a1.stashsec`);
    __eq(await kindOf(s.updateNote("a1", "back?")), "gone", "a deleted note: refused");
    __assert(!files.has(`${F}/a1.stashsec`), "and never written back");
    await s.lock();
    __eq(await kindOf(s.updateNote("a1", "x")), "locked", "locked: refused");
  }
  // an update waits for a read of the same file already queued, so it sees the newer version
  {
    const { s, files, gates } = await setup();
    files.set(`${F}/a1.stashsec`, { saveId: "other", keyId: K, header: hdr("a1", "Theirs"), body: "theirs" });
    const g = opened();
    gates.readHeader = g.p;
    const ev = s.fileEvent("modify", `${F}/a1.stashsec`);
    const up = kindOf(s.updateNote("a1", "mine", { expect: "x1" }));
    await new Promise((r) => setTimeout(r, 0));
    g.release(); gates.readHeader = null;
    await ev;
    __eq(await up, "conflict", "the queued read landed first: the stale edit is refused");
    __eq(bodyOf(files, "a1"), "theirs", "their version kept");
  }
  // edit: autosave after the timer, one undo entry for the whole edit, undo / redo
  {
    const { s, files, fire, timers } = await setup();
    const r = await s.beginEdit("a1", "spare1");
    __assert(r.ok && s.editing?.before === "alpha", "edit begins with the note's text");
    s.stageEdit("alpha 1");
    s.stageEdit("alpha 12");
    __eq(bodyOf(files, "a1"), "alpha", "nothing saved before the delay");
    __eq(timers.length, 2, "each keystroke restarts the timer");
    fire();
    await s.flushEdit();                                // wait for the save the timer started
    __eq(bodyOf(files, "a1"), "alpha 12", "saved after the delay");
    s.stageEdit("alpha 123");
    await s.endEdit();
    __eq([bodyOf(files, "a1"), s.editing, s.history.size], ["alpha 123", null, 1], "ending saves the rest; one undo entry");
    __eq(await s.undo(), "Edit note", "undo (label carries no title)");
    __eq(bodyOf(files, "a1"), "alpha", "back to the text before the edit");
    __eq(await s.redo(), "Edit note", "redo");
    __eq(bodyOf(files, "a1"), "alpha 123", "and forward again");
  }
  // a stuck edit: changed elsewhere while editing
  {
    const { s, files, otherDevice } = await setup();
    await s.beginEdit("a1", "spare1");
    await otherDevice("theirs");
    s.stageEdit("mine");
    await s.flushEdit();
    __eq([s.editing?.stuck, bodyOf(files, "a1")], ["conflict", "theirs"], "autosave stops; their text kept");
    await s.endEdit();
    __assert(s.editing !== null, "a stuck edit doesn't end by itself");
    await s.resolveEdit("copy");
    __eq([s.editing, bodyOf(files, "spare1"), bodyOf(files, "a1")], [null, "mine", "theirs"], "copy: mine as a new note, theirs kept");
    __eq(s.header("spare1")?.parent, "__root__", "beside where the note was");
  }
  // 0.623.0 (UI): editing another note while one edit is stuck is refused,
  // never handed the stuck note's edit
  {
    const { s, otherDevice } = await setup();
    await s.saveNote({ header: { ...hdr("b2", "Beta"), position: 2048 }, body: "beta" });
    await s.beginEdit("a1", "spare1");
    await otherDevice("theirs");
    s.stageEdit("mine");
    await s.flushEdit();
    const r = await s.beginEdit("b2", "spare2");
    __assert(!r.ok, "refused while another note's edit is stuck");
    __eq(s.editing?.id, "a1", "the stuck edit stays");
    const again = await s.beginEdit("a1", "spare3");
    __assert(again.ok && again.value.id === "a1", "the stuck note itself can be reopened");
    await s.resolveEdit("discard");
    const ok = await s.beginEdit("b2", "spare2");
    __assert(ok.ok && ok.value.id === "b2", "once settled, another note can be edited");
  }
  // 0.623.1: an edit Cancelled after its autosave (same text, newer save id)
  // doesn't make the previous edit's undo a "conflict"; a real change
  // elsewhere still does
  {
    const { s, files, fire } = await setup();
    await s.beginEdit("a1", "spare1");
    s.stageEdit("v2");
    await s.endEdit();                                  // entry: alpha -> v2
    await s.beginEdit("a1", "spare1");
    s.stageEdit("v2 temp");
    fire();
    await s.flushEdit();                                // autosaved "v2 temp"
    s.stageEdit("v2");                                  // Cancel puts the text back
    await s.endEdit();
    __eq([bodyOf(files, "a1"), s.history.size], ["v2", 1], "cancel wrote v2 back, no new entry");
    __eq(await s.undo(), "Edit note", "the earlier edit still undoes");
    __eq(bodyOf(files, "a1"), "alpha", "back to alpha");
  }
  {
    const { s, otherDevice } = await setup();
    await s.beginEdit("a1", "spare1");
    s.stageEdit("v2");
    await s.endEdit();
    await otherDevice("theirs");
    let threw = "";
    try { await s.undo(); } catch (e) { threw = (e as { kind?: string }).kind ?? "?"; }
    __eq(threw, "conflict", "a different text from another device is still a conflict");
  }
  // 0.623.2: other boxes are told when the edit's text changes, with its source
  {
    const { s } = await setup();
    await s.beginEdit("a1", "spare1");
    const heard: unknown[] = [];
    const off = s.onEditText((src) => heard.push(src));
    const boxA = {}, boxB = {};
    s.stageEdit("alpha A", boxA);
    s.stageEdit("alpha A", boxB);                       // same text: nobody told
    s.stageEdit("alpha B", boxB);
    off();
    s.stageEdit("alpha C", boxA);
    __eq([heard.length, heard[0] === boxA, heard[1] === boxB], [2, true, true], "told on each change, with who typed it; not after unsubscribing");
    await s.endEdit(true);
  }
  // 0.623.1: history.top is the entry the next undo runs; changes are announced
  {
    const { s } = await setup();
    __eq(s.history.top, null, "nothing to undo yet");
    let changes = 0;
    s.onChange(() => { changes++; });
    await s.beginEdit("a1", "spare1");
    s.stageEdit("alpha!");
    changes = 0;
    await s.endEdit();
    const top = s.history.top;
    __assert(!!top && top.label === "Edit note" && changes > 0, "the edit's entry is on top, and listeners heard");
    changes = 0;
    await s.undo();
    __assert(s.history.top === null && changes > 0, "after undo it's gone from the top; listeners heard (the Undo button hides)");
  }
  {
    const { s, files, otherDevice } = await setup();
    await s.beginEdit("a1", "spare1");
    await otherDevice("theirs");
    s.stageEdit("mine");
    await s.flushEdit();
    await s.resolveEdit("overwrite");
    __eq([s.editing, bodyOf(files, "a1"), s.history.size], [null, "mine", 1], "overwrite: mine saved over theirs, one undo entry");
  }
  // the lock saves the edit in progress first
  {
    const { s, files } = await setup();
    await s.beginEdit("a1", "spare1");
    s.stageEdit("typed just before the lock");
    await s.lock();
    __eq(bodyOf(files, "a1"), "typed just before the lock", "saved, not lost");
    __eq([s.editing, s.history.size, s.rescuedEdit], [null, 0, null], "edit and history dropped");
  }
  {
    const { s, files } = await setup();
    await s.beginEdit("a1", "spare1");
    files.delete(`${F}/a1.stashsec`);
    await s.fileEvent("delete", `${F}/a1.stashsec`);
    s.stageEdit("typed into a deleted note");
    await s.lock();
    __eq([bodyOf(files, "spare1"), s.rescuedEdit], ["typed into a deleted note", "gone"], "a deleted note's edit: saved as a new note by the lock");
    __assert(!files.has(`${F}/a1.stashsec`), "the deleted note isn't brought back");
  }
  {
    const { s, files, otherDevice } = await setup();
    await s.beginEdit("a1", "spare1");
    await otherDevice("theirs");
    s.stageEdit("mine");                                // not saved yet: the lock finds the conflict
    await s.lock();
    __eq([bodyOf(files, "a1"), bodyOf(files, "spare1"), s.rescuedEdit], ["theirs", "mine", "conflict"], "conflict at lock: both kept");
  }
  // undo of an edit whose note changed elsewhere since: refused and dropped
  {
    const { s, files, otherDevice } = await setup();
    await s.beginEdit("a1", "spare1");
    s.stageEdit("mine");
    await s.endEdit();
    await otherDevice("theirs");
    __eq(await kindOf(s.undo()), "conflict", "undo refused");
    __eq([bodyOf(files, "a1"), s.history.size], ["theirs", 0], "their text kept; the entry dropped");
  }
  // history: no entry pushed once a lock begins; cleared by the lock
  {
    const { s } = await setup();
    s.pushHistory({ label: "x", bytes: 1, undo: async () => { /* */ }, redo: async () => { /* */ } });
    __eq(s.history.size, 1, "pushed while open");
    const l = s.lock();
    s.pushHistory({ label: "y", bytes: 1, undo: async () => { /* */ }, redo: async () => { /* */ } });
    await l;
    __eq([s.history.size, await s.undo()], [0, null], "cleared, and nothing to undo after the lock");
  }
};
await run4c();

// ---- 0.623.0: delete into the folder's trash, undo / redo ----
const runTrash = async () => {
  __eq(secureTrashPath("Vault/Sec", "ab12"), "Vault/Sec/_trash/ab12.stashsec", "trash path");
  __eq(secureTrashPath("", "ab12"), "_trash/ab12.stashsec", "trash path at the vault root");
  __eq(secureTrashOwner("Vault/Sec/_trash/ab12.stashsec"), "Vault/Sec", "a trashed note's secure folder");
  __eq(secureTrashOwner("_trash/ab12.stashsec"), "", "at the vault root");
  __eq([secureTrashOwner("Vault/Sec/ab12.stashsec"), secureTrashOwner("Vault/Sec/_trash/x.md")], [null, null], "not in a trash folder");

  const setup = async (failOn: string | null = null) => {
    const t = fakeDeps();
    const moves: string[] = [];
    let moveGate: Promise<void> | null = null;
    t.deps.trashPath = (folder, id) => `${folder}/_trash/${id}.stashsec`;
    t.deps.move = async (from, to) => {
      if (moveGate) await moveGate;
      if (failOn && from.endsWith(`/${failOn}.stashsec`)) throw new Error("disk full");
      if (t.files.has(to)) throw Object.assign(new Error("already there"), { code: "exists" });
      const f = t.files.get(from);
      if (!f) throw new Error("not there");
      t.files.delete(from); t.files.set(to, f);
      moves.push(`${from} -> ${to}`);
    };
    // a1 ── b2        c3
    t.files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: hdr("a1", "Alpha"), body: "alpha" });
    t.files.set(`${F}/b2.stashsec`, { saveId: "x2", keyId: K, header: hdr("b2", "Beta", "a1"), body: "beta" });
    t.files.set(`${F}/c3.stashsec`, { saveId: "x3", keyId: K, header: hdr("c3", "Gamma"), body: "gamma" });
    const s = new SecureSession(F, key(), t.deps, 10_000);
    await s.open();
    return { ...t, s, moves, gateMoves: (p: Promise<void> | null) => { moveGate = p; } };
  };
  const ids = (s: SecureSession) => s.headerList().map((h) => h.id).sort();

  {
    const { s, files, moves } = await setup();
    let handed: unknown = null;
    const moved = await s.trashNotes(["a1"], (e) => { handed = e; });
    __assert(handed !== null && handed === s.history.top, "0.623.1: the delete hands back its own undo entry");
    __eq(moved.map((m) => m.id), ["b2", "a1"], "the note and everything under it, deepest first");
    __eq(moves, [`${F}/b2.stashsec -> ${F}/_trash/b2.stashsec`, `${F}/a1.stashsec -> ${F}/_trash/a1.stashsec`], "moved, not rewritten");
    __eq(ids(s), ["c3"], "gone from the list");
    __assert(files.has(`${F}/_trash/a1.stashsec`) && files.has(`${F}/_trash/b2.stashsec`), "both in the trash, still sealed");
    __eq(s.history.size, 1, "one undo entry");
    __eq(await s.undo(), "Delete 2 notes", "undo (no titles in the label)");
    __eq(ids(s), ["a1", "b2", "c3"], "both back");
    __eq(s.header("b2")?.parent, "a1", "the child still under its parent");
    __eq(await s.redo(), "Delete 2 notes", "redo");
    __eq(ids(s), ["c3"], "deleted again");
  }
  // all or nothing
  {
    const { s, files } = await setup("a1");
    let threw = false;
    try { await s.trashNotes(["a1"]); } catch { threw = true; }
    __assert(threw, "a failing move fails the delete");
    __assert(files.has(`${F}/b2.stashsec`) && files.has(`${F}/a1.stashsec`) && !files.has(`${F}/_trash/b2.stashsec`), "the one already moved is put back");
    __eq([ids(s), s.history.size], [["a1", "b2", "c3"], 0], "nothing changed, no undo entry");
  }
  // 0.623.2: a move that fails AND a put-back that fails: the stranded note
  // leaves the list and still gets an undo entry
  {
    const { s, files, deps } = await setup();
    const real = deps.move!;
    deps.move = async (from, to) => {
      if (from.endsWith("/a1.stashsec")) throw new Error("disk full");
      if (from.includes("/_trash/b2")) throw new Error("trash is read-only");
      return real(from, to);
    };
    let msg = "";
    let handed: unknown = null;
    try { await s.trashNotes(["a1"], (e) => { handed = e; }); } catch (e) { msg = (e as Error).message; }
    __assert(/left in the trash; Undo brings it back/.test(msg), "the error says one note was left in the trash");
    __eq([ids(s), s.history.size, handed !== null], [["a1", "c3"], 1, true], "the stranded note left the list; one undo entry, handed back");
    deps.move = real;
    __eq(await s.undo(), "Delete note", "undo");
    __assert(files.has(`${F}/b2.stashsec`) && ids(s).includes("b2"), "the stranded note is back");
  }
  // 0.623.3: the same failure during REDO keeps an undo entry for the
  // stranded note; a restore (undo) that fails halfway keeps one for the rest
  {
    const { s, files, deps } = await setup();
    const real = deps.move!;
    let failing = false;
    deps.move = async (from, to) => {
      if (failing && from.endsWith(`${F}/a1.stashsec`)) throw new Error("disk full");
      if (failing && from.includes("/_trash/b2")) throw new Error("trash is read-only");
      return real(from, to);
    };
    await s.trashNotes(["a1"]);                         // b2, a1 -> trash
    await s.undo();                                      // both back
    failing = true;
    let msg = "";
    let r: unknown = "unset";
    try { r = await s.redo(); } catch (e) { msg = (e as Error).message; }
    __assert(/left in the trash/.test(msg), `redo's partial failure says a note was left in the trash (got ${JSON.stringify(r)} / ${msg})`);
    __eq([ids(s), s.history.canUndo], [["a1", "c3"], true], "b2 left the list; an undo entry exists for it");
    failing = false;
    await s.undo();
    __assert(files.has(`${F}/b2.stashsec`) && ids(s).includes("b2"), "and undo brings b2 back");
  }
  {
    const { s, files, deps } = await setup();
    const real = deps.move!;
    let failing = false;
    deps.move = async (from, to) => {
      if (failing && from.includes("/_trash/b2")) throw new Error("disk full");          // second restore fails
      if (failing && from.endsWith(`${F}/a1.stashsec`)) throw new Error("locked file");   // rolling a1 back fails too
      return real(from, to);
    };
    await s.trashNotes(["a1"]);                         // b2, a1 -> trash; restore order: a1, b2
    failing = true;
    let threw = false;
    try { await s.undo(); } catch { threw = true; }
    __assert(threw, "the restore fails");
    __assert(files.has(`${F}/a1.stashsec`) && ids(s).includes("a1"), "a1 stayed back in the folder and is read in");
    __eq(s.history.canUndo, true, "the rest (b2) still has an undo entry");
    failing = false;
    await s.undo();
    __assert(files.has(`${F}/b2.stashsec`) && ids(s).includes("b2"), "which brings b2 back");
  }
  // 0.623.4: a restore that fails CLEANLY (first move, nothing to roll back)
  // keeps the delete's undo entry, so a retry is possible; redo of another
  // undone change survives that recovery
  {
    const { s, files, deps } = await setup();
    const real = deps.move!;
    let failing = false;
    deps.move = async (from, to) => {
      if (failing && from.includes("/_trash/")) throw new Error("device busy");
      return real(from, to);
    };
    await s.trashNotes(["c3"]);                         // entry 1: delete c3
    await s.undo();                                      // c3 back; redo list: [delete c3]
    await s.trashNotes(["a1"]);                         // a new change clears redo; entry: delete a1 (b2, a1)
    failing = true;
    let threw = false;
    try { await s.undo(); } catch { threw = true; }
    __assert(threw && files.has(`${F}/_trash/a1.stashsec`) && files.has(`${F}/_trash/b2.stashsec`), "the restore failed; both still in the trash");
    __eq(s.history.canUndo, true, "the delete can still be undone");
    failing = false;
    __eq(await s.undo(), "Delete 2 notes", "retry works");
    __eq(ids(s), ["a1", "b2", "c3"], "all back");
  }
  // 0.623.5: a trashed file that vanished is skipped by undo (no endless
  // retry entry); the others come back
  {
    const { s, files, deps } = await setup();
    const real = deps.move!;
    deps.move = async (from, to) => {
      if (!files.has(from)) throw Object.assign(new Error("gone"), { code: "missing" });
      return real(from, to);
    };
    await s.trashNotes(["a1"]);                         // b2, a1 -> trash
    files.delete(`${F}/_trash/b2.stashsec`);            // removed elsewhere
    // 0.623.7: the label counts the notes that came back, not the first count
    __eq(await s.undo(), "Delete note", "undo goes through (1 note came back)");
    __assert(files.has(`${F}/a1.stashsec`) && ids(s).includes("a1"), "a1 is back");
    __eq(s.history.canUndo, false, "no retry entry left behind");
    // 0.623.6: redo moves only what came back (b2 is gone for good)
    __eq(await s.redo(), "Delete note", "redo works after the skip (and says 1)");
    __assert(files.has(`${F}/_trash/a1.stashsec`) && !ids(s).includes("a1"), "a1 deleted again");
    __eq(s.history.top?.label, "Delete note", "the entry's label stays at what it acts on");
  }
  // 0.623.5: notes all moved back but reading them in failed: no retry entry
  // for notes that aren't in the trash any more
  {
    const { s, files, deps } = await setup();
    await s.trashNotes(["c3"]);
    const realInspect = deps.inspect;
    deps.inspect = async (p) => { if (p.endsWith("/c3.stashsec") && !p.includes("_trash")) throw new Error("adapter hiccup"); return realInspect(p); };
    let threw = false;
    try { await s.undo(); } catch { threw = true; }
    deps.inspect = realInspect;
    __assert(files.has(`${F}/c3.stashsec`), "the file did come back");
    __eq([threw, s.history.canUndo], [true, false], "the error is reported, but no retry entry points at the trash");
  }
  {
    // keepRedo: a recovery entry doesn't wipe the redo list
    const { SecureHistory } = await import("../../src/secure-history");
    const h = new SecureHistory();
    const mk = (label: string) => ({ label, bytes: 1, undo: async () => { /* */ }, redo: async () => { /* */ } });
    h.push(mk("x"));
    await h.undo();
    h.push(mk("recovery"), { keepRedo: true });
    __eq([h.canRedo, h.top?.label], [true, "recovery"], "redo of x kept; the recovery entry on top");
  }
  // 0.623.3: a delete waits for a new note still being written under it, so
  // the new note goes with its parent
  {
    const { s, files, deps } = await setup();
    const realWrite = deps.write;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    deps.write = async (folder, k, note) => { if (note.header.id === "d4") await gate; return realWrite(folder, k, note); };
    const saving = s.saveNote({ header: hdr("d4", "Delta", "a1"), body: "d" });
    const deleting = s.trashNotes(["a1"]);
    release();
    await saving;
    const moved = await deleting;
    __assert(moved.some((m) => m.id === "d4") && files.has(`${F}/_trash/d4.stashsec`), "the new child moved with its parent");
  }
  // 0.623.2: a new note under a parent that was just deleted is refused
  {
    const { s } = await setup();
    await s.trashNotes(["a1"]);
    let msg = "";
    try { await s.saveNote({ header: hdr("d4", "Delta", "a1"), body: "d" }); } catch (e) { msg = (e as Error).message; }
    __eq(msg, "The note it goes under was deleted.", "refused");
    __assert(!s.header("d4"), "nothing indexed");
  }
  // undo skips a note whose place was taken (sync brought it back), keeps the rest
  {
    const { s, files } = await setup();
    await s.trashNotes(["a1"]);
    files.set(`${F}/a1.stashsec`, { saveId: "synced", keyId: K, header: hdr("a1", "Alpha again"), body: "back by sync" });
    await s.fileEvent("create", `${F}/a1.stashsec`);
    await s.undo();
    __eq(files.get(`${F}/a1.stashsec`) && !("fail" in files.get(`${F}/a1.stashsec`)!) ? (files.get(`${F}/a1.stashsec`) as { body: string }).body : null, "back by sync", "the synced copy isn't overwritten");
    __assert(files.has(`${F}/b2.stashsec`), "the other note came back");
    __assert(files.has(`${F}/_trash/a1.stashsec`), "the deleted copy stays in the trash");
  }
  // a save in flight finishes before the move; an edit after the delete is refused
  {
    const { s, files, gate } = await setup();
    const g = opened();
    gate(g.p);
    const save = s.updateNote("c3", "gamma 2");
    const del = s.trashNotes(["c3"]);
    await new Promise((r) => setTimeout(r, 0));
    g.release(); gate(null);
    await save; await del;
    __assert(!files.has(`${F}/c3.stashsec`), "not written back at its old place");
    __eq((files.get(`${F}/_trash/c3.stashsec`) as { body: string } | undefined)?.body, "gamma 2", "the saved text went into the trash with it");
    let kind = "";
    try { await s.updateNote("c3", "too late"); } catch (e) { kind = e instanceof SecureEditError ? e.kind : "other"; }
    __eq(kind, "gone", "editing a deleted note is refused");
    __assert(!files.has(`${F}/c3.stashsec`), "and doesn't bring it back");
  }
  // the lock waits for a delete in progress
  {
    const { s, files, gateMoves } = await setup();
    const g = opened();
    gateMoves(g.p);
    const del = s.trashNotes(["c3"]);
    await new Promise((r) => setTimeout(r, 0));
    const l = s.lock();
    let lockedEarly = false;
    void l.then(() => { lockedEarly = true; });
    await new Promise((r) => setTimeout(r, 5));
    __assert(!lockedEarly, "the lock waits for the move");
    g.release();
    await del; await l;
    __assert(files.has(`${F}/_trash/c3.stashsec`) && s.isLocked && s.history.size === 0, "moved, then locked; no undo kept");
  }
  // deleting the note being edited saves the edit first
  {
    const { s, files } = await setup();
    await s.beginEdit("c3", "spare9");
    s.stageEdit("gamma edited");
    await s.trashNotes(["c3"]);
    __eq([s.editing, (files.get(`${F}/_trash/c3.stashsec`) as { body: string }).body], [null, "gamma edited"], "edit saved, then deleted");
    __eq(s.history.size, 2, "the edit and the delete are each one undo entry");
  }
};
await runTrash();

// ---- 0.625.0: the Deleted notes screen (the trash index, restore, delete forever) ----
const runTrashScreen = async () => {
  const T = `${F}/_trash`;
  const setup = async () => {
    const t = fakeDeps();
    const purged: string[] = [];
    t.deps.trashPath = (folder, id) => `${folder}/_trash/${id}.stashsec`;
    t.deps.move = async (from, to) => {
      if (t.files.has(to)) throw Object.assign(new Error("already there"), { code: "exists" });
      const f = t.files.get(from);
      if (!f) throw Object.assign(new Error("not there"), { code: "missing" });
      t.files.delete(from); t.files.set(to, f);
    };
    t.deps.purge = async (path) => {
      // like the plugin's: a file already gone is "missing"
      if (!t.files.has(path)) throw Object.assign(new Error("not there"), { code: "missing" });
      t.files.delete(path); purged.push(path);
    };
    // a1 ── b2 ── d4, and c3 alone
    t.files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: { ...hdr("a1", "Alpha"), modified: "2026-11-29T09:00:00.000Z" }, body: "alpha" });
    t.files.set(`${F}/b2.stashsec`, { saveId: "x2", keyId: K, header: hdr("b2", "Beta", "a1"), body: "beta" });
    t.files.set(`${F}/d4.stashsec`, { saveId: "x4", keyId: K, header: hdr("d4", "Delta", "b2"), body: "delta" });
    t.files.set(`${F}/c3.stashsec`, { saveId: "x3", keyId: K, header: hdr("c3", "Gamma"), body: "gamma" });
    const s = new SecureSession(F, key(), t.deps, 10_000);
    await s.open();
    return { ...t, s, purged };
  };
  const live = (s: SecureSession) => s.headerList().map((h) => h.id).sort();
  const trash = (s: SecureSession) => s.trashList().map((x) => x.id).sort();

  // listing: headers only, the trash's own tree, nothing read before asked
  {
    const { s, calls } = await setup();
    __eq([s.trashHasFiles(), s.trashFileCount()], [false, 0], "an empty trash: no button");
    await s.trashNotes(["a1"]);
    __eq([s.trashHasFiles(), s.trashFileCount()], [true, 3], "after a delete: the button shows (files counted, nothing read)");
    __eq([s.trashReady, trash(s)], [false, []], "nothing read until the screen asks");
    const readsBefore = calls.read;
    await s.loadTrash();
    __eq([s.trashReady, trash(s)], [true, ["a1", "b2", "d4"]], "the deleted notes, read");
    __eq(calls.read, readsBefore, "headers only: no body decrypted");
    __eq(s.trashTree().get("__root__")!.children, ["a1"], "a1 is the group; b2 and d4 inside it");
    __eq(s.trashList().find((x) => x.id === "a1")!.header.title, "Alpha", "titles from the sealed headers");
  }
  // the trash index follows this session's own moves (no re-read)
  {
    const { s, calls } = await setup();
    await s.loadTrash();
    __eq(trash(s), [], "empty at first");
    const before = calls.readHeader;
    await s.trashNotes(["c3"]);
    __eq(trash(s), ["c3"], "a delete adds to the open trash index");
    __eq(calls.readHeader, before, "from the header it had, not read again");
    // its vault event (the rename into the trash) changes nothing
    await s.fileEvent("rename", `${T}/c3.stashsec`, `${F}/c3.stashsec`);
    __eq([trash(s), calls.readHeader], [["c3"], before], "the event finds the same save id: nothing read");
  }
  // restore a top note: with everything inside it; undo / redo
  {
    const { s, files } = await setup();
    await s.trashNotes(["a1"]);
    await s.loadTrash();
    let handed: unknown = null;
    const r = await s.restoreFromTrash(["a1"], (e) => { handed = e; });
    __eq(r.restored.map((m) => m.id), ["d4", "b2", "a1"], "the note and what was inside it (recorded deepest first)");
    __eq([r.taken, r.gone, r.toTop], [0, 0, 0], "nothing skipped");
    __eq([live(s), trash(s)], [["a1", "b2", "c3", "d4"], []], "back in the folder, out of the trash");
    __eq([s.header("b2")?.parent, s.header("d4")?.parent], ["a1", "b2"], "still nested as they were");
    __assert(handed !== null && handed === s.history.top, "hands back its own undo entry");
    __assert(files.has(`${F}/a1.stashsec`) && !files.has(`${T}/a1.stashsec`), "moved, byte for byte");
    __eq(await s.undo(), "Restore 3 notes", "undo: a count, no title");
    __eq([live(s), trash(s)], [["c3"], ["a1", "b2", "d4"]], "back in the trash, and listed there");
    __eq(await s.redo(), "Restore 3 notes", "redo");
    __eq([live(s), trash(s)], [["a1", "b2", "c3", "d4"], []], "restored again");
  }
  // restore a nested note: the notes it was in come too (not their other notes)
  {
    const { s, files } = await setup();
    files.set(`${F}/e5.stashsec`, { saveId: "x5", keyId: K, header: hdr("e5", "Epsilon", "a1"), body: "eps" });
    await s.fileEvent("create", `${F}/e5.stashsec`);
    await s.trashNotes(["a1"]);
    await s.loadTrash();
    __eq(s.planTrashRestore(["d4"]), { ids: ["d4", "b2", "a1"], ancestors: 2 }, "the plan counts the notes above");
    const r = await s.restoreFromTrash(["d4"]);
    __eq(r.restored.map((m) => m.id).sort(), ["a1", "b2", "d4"], "d4 with b2 and a1");
    __eq([live(s), trash(s)], [["a1", "b2", "c3", "d4"], ["e5"]], "a1's other deleted note stays deleted");
    __eq(s.trashTree().get("__root__")!.children, ["e5"], "e5 is now a group of its own (its parent is live)");
    await s.restoreFromTrash(["e5"]);
    __eq(s.header("e5")?.parent, "a1", "and comes back under a1");
  }
  // a note whose parent is gone for good: back at the top level, file unchanged
  {
    const { s, files } = await setup();
    files.set(`${T}/g7.stashsec`, { saveId: "x7", keyId: K, header: hdr("g7", "Orphan", "zz9"), body: "o" });
    await s.loadTrash();
    __eq(trash(s), ["g7"], "found by the load");
    const r = await s.restoreFromTrash(["g7"]);
    __eq([r.restored.length, r.toTop], [1, 1], "restored, at the top level");
    __eq(s.header("g7")?.parent, "zz9", "its sealed parent is kept (not rewritten)");
    __eq((files.get(`${F}/g7.stashsec`) as { saveId: string }).saveId, "x7", "the same file, same save id");
  }
  // place taken: stays in the trash; all taken: an error, no undo entry
  {
    const { s, files } = await setup();
    await s.trashNotes(["a1"]);
    await s.loadTrash();
    // sync brought b2 back meanwhile
    files.set(`${F}/b2.stashsec`, { saveId: "y2", keyId: K, header: hdr("b2", "Beta again", "a1"), body: "b" });
    await s.fileEvent("create", `${F}/b2.stashsec`);
    const r = await s.restoreFromTrash(["a1"]);
    __eq([r.restored.map((m) => m.id).sort(), r.taken], [["a1", "d4"], 1], "b2 skipped (taken), the rest back");
    __eq(trash(s), ["b2"], "b2's deleted copy stays in the trash");
    const hist = s.history.size;
    let msg = "";
    try { await s.restoreFromTrash(["b2"]); } catch (e) { msg = (e as Error).message; }
    __eq(msg, "Those notes are back already, or their place is taken.", "nothing could come back: says so");
    __eq(s.history.size, hist, "no undo entry for it");
  }
  // delete forever: the note and what's inside it; undo of the delete then says so
  {
    const { s, files, purged } = await setup();
    await s.trashNotes(["a1"]);
    await s.loadTrash();
    __eq(s.trashPurgePaths(["b2"]).sort(), [`${T}/b2.stashsec`, `${T}/d4.stashsec`], "what Delete forever on b2 would take, worked out when asked");
    __eq(await s.purgeTrash(s.trashPurgePaths(["b2"])), { purged: 2, failed: 0, gone: 0 }, "b2 with d4 inside it, not a1");
    __eq(purged.sort(), [`${T}/b2.stashsec`, `${T}/d4.stashsec`], "through purge, by path");
    __eq(trash(s), ["a1"], "left in the list");
    __eq(await s.purgeTrash(s.trashAllPaths()), { purged: 1, failed: 0, gone: 0 }, "Empty: the rest");
    __eq([trash(s), s.trashHasFiles(), files.size], [[], false, 1], "the trash is empty; c3 untouched");
    let msg = "";
    try { await s.undo(); } catch (e) { msg = (e as Error).message; }
    __eq(msg, "Those notes were deleted for good.", "the delete's undo can't bring them back, and says why");
    __eq(s.history.size, 0, "and that entry is dropped");
  }
  // Empty takes the files that couldn't be opened too; a failing purge is counted
  {
    const { s, files, deps } = await setup();
    files.set(`${T}/h8 (1).stashsec`, { saveId: "c", keyId: K, header: hdr("h8", "copy"), body: "" });
    files.set(`${T}/i9.stashsec`, { saveId: "o", keyId: "otherkey", header: hdr("i9", "other"), body: "" });
    files.set(`${T}/j1.stashsec`, { saveId: "j", keyId: K, header: hdr("j1", "J"), body: "" });
    await s.loadTrash();
    __eq(trash(s), ["j1"], "one readable");
    __eq(s.trashProblems().map((p) => p.reason), ["conflict-copy", "other-key"], "two that couldn't be opened, with why");
    const real = deps.purge!;
    deps.purge = async (p) => { if (p.endsWith("/j1.stashsec")) throw new Error("locked by the OS"); await real(p); };
    __eq(await s.purgeTrash(s.trashAllPaths()), { purged: 2, failed: 1, gone: 0 }, "two went, one couldn't");
    __eq([trash(s), s.trashProblems().length], [["j1"], 0], "the one that failed is still listed");
  }
  // events: another device deletes, restores, adds while the list is open
  {
    const { s, files } = await setup();
    await s.trashNotes(["c3"]);
    await s.loadTrash();
    let ticks = 0;
    s.onChange(() => { ticks++; });
    files.set(`${T}/k2.stashsec`, { saveId: "k", keyId: K, header: hdr("k2", "Synced in"), body: "" });
    await s.fileEvent("create", `${T}/k2.stashsec`);
    __eq(trash(s), ["c3", "k2"], "a deleted note synced in appears");
    files.delete(`${T}/k2.stashsec`);
    await s.fileEvent("delete", `${T}/k2.stashsec`);
    __eq(trash(s), ["c3"], "deleted for good elsewhere: gone");
    // restored on another device: a rename out of the trash
    files.set(`${F}/c3.stashsec`, files.get(`${T}/c3.stashsec`)!); files.delete(`${T}/c3.stashsec`);
    await s.fileEvent("rename", `${F}/c3.stashsec`, `${T}/c3.stashsec`);
    __eq([trash(s), live(s)], [[], ["a1", "b2", "c3", "d4"]], "restored elsewhere: out of the trash, into the list");
    __assert(ticks >= 3, "each one redrew");
  }
  // before the screen asked: trash events redraw only when the button flips
  {
    const { s, files } = await setup();
    __eq(s.trashHasFiles(), false, "empty");
    let ticks = 0;
    s.onChange(() => { ticks++; });
    files.set(`${T}/m1.stashsec`, { saveId: "m", keyId: K, header: hdr("m1", "M"), body: "" });
    await s.fileEvent("create", `${T}/m1.stashsec`);
    __eq(ticks, 1, "the first file: the button appears");
    files.set(`${T}/m2.stashsec`, { saveId: "m2", keyId: K, header: hdr("m2", "M2"), body: "" });
    await s.fileEvent("create", `${T}/m2.stashsec`);
    __eq([ticks, trash(s)], [1, []], "the next: no redraw, nothing read");
  }
  // lock: the trash index (titles) goes with everything else
  {
    const { s } = await setup();
    await s.trashNotes(["a1"]);
    await s.loadTrash();
    await s.lock();
    __eq([trash(s), s.trashProblems(), s.trashReady, s.trashFileCount()], [[], [], false, 0], "nothing kept after the lock");
    let threw = false;
    try { await s.restoreFromTrash(["a1"]); } catch { threw = true; }
    __assert(threw, "no restore after the lock");
    threw = false;
    try { await s.purgeTrash([`${T}/a1.stashsec`]); } catch { threw = true; }
    __assert(threw, "no delete forever after the lock");
  }
  // a lock waits for a delete forever in progress
  {
    const { s, deps } = await setup();
    await s.trashNotes(["c3"]);
    await s.loadTrash();
    const g = opened();
    const real = deps.purge!;
    deps.purge = async (p) => { await g.p; await real(p); };
    const pr = s.purgeTrash(s.trashAllPaths());
    await new Promise((r) => setTimeout(r, 0));
    const l = s.lock();
    let lockedEarly = false;
    void l.then(() => { lockedEarly = true; });
    await new Promise((r) => setTimeout(r, 5));
    __assert(!lockedEarly, "the lock waits for it");
    g.release();
    __eq(await pr, { purged: 1, failed: 0, gone: 0 }, "it finished");
    await l;
    __assert(s.isLocked, "then locked");
  }
  // blind review A1: a note added under a restored one goes with it when the
  // restore is undone (never left in the folder pointing into the trash)
  {
    const { s, files } = await setup();
    await s.trashNotes(["c3"]);
    await s.loadTrash();
    await s.restoreFromTrash(["c3"]);
    await s.saveNote({ header: hdr("n9", "New under c3", "c3"), body: "new" });
    __eq(await s.undo(), "Restore 2 notes", "the undo takes the new note along (the label says so)");
    __eq([live(s).includes("n9"), live(s).includes("c3"), trash(s)], [false, false, ["c3", "n9"]], "both in the trash; nothing left pointing at it");
    __assert(files.has(`${T}/n9.stashsec`), "the new note's file moved too");
    __eq(await s.redo(), "Restore 2 notes", "redo brings both back");
    __eq(s.header("n9")?.parent, "c3", "still under c3");
  }
  // the same for a delete's redo (a 4c gap): add under a note whose delete was undone
  {
    const { s } = await setup();
    await s.trashNotes(["c3"]);
    await s.undo();
    await s.saveNote({ header: hdr("n8", "New under c3", "c3"), body: "new" });
    __eq(await s.redo(), "Delete 2 notes", "the redo takes the new note along");
    __eq([live(s).includes("n8"), live(s).includes("c3")], [false, false], "neither left in the folder");
  }
  // blind review A2: a restore waits for a delete still moving the note's
  // parent; the plan then includes that parent and a confirmed count is kept
  {
    const { s, deps } = await setup();
    await s.trashNotes(["d4"]);                         // d4 alone, its parent b2 still in the folder
    await s.loadTrash();
    const g = opened();
    const real = deps.move!;
    deps.move = async (from, to) => { if (from.endsWith("/b2.stashsec")) await g.p; await real(from, to); };
    const del = s.trashNotes(["b2"]);                  // slow: b2 is moving
    await new Promise((r) => setTimeout(r, 0));
    let msg = "";
    const rest = s.restoreFromTrash(["d4"], undefined, { maxAncestors: 0 }).catch((e) => { msg = (e as Error).message; });
    await new Promise((r) => setTimeout(r, 5));
    __assert(!live(s).includes("d4"), "the restore waits for the move in flight");
    g.release();
    await del; await rest;
    deps.move = real;
    __eq(msg, "The deleted notes changed meanwhile. Look again, then restore.", "the plan grew (b2 is deleted now): refused, not done unasked");
    __eq([live(s).includes("d4"), trash(s)], [false, ["b2", "d4"]], "nothing moved");
    const r = await s.restoreFromTrash(["d4"], undefined, { maxAncestors: 1 });
    __eq(r.restored.map((m) => m.id).sort(), ["b2", "d4"], "asked again: d4 with b2");
    __eq(s.header("d4")?.parent, "b2", "under its parent, which is back");
  }
  // blind review B + C: only the files counted when asked are purged; a file
  // gone meanwhile is "gone", not "deleted"
  {
    const { s, files } = await setup();
    await s.trashNotes(["c3"]);
    await s.loadTrash();
    const asked = s.trashAllPaths();                   // the dialog counts 1
    await s.trashNotes(["a1"]);                         // 3 more arrive while it is open
    __eq(await s.purgeTrash(asked), { purged: 1, failed: 0, gone: 0 }, "only the one that was counted");
    __eq(trash(s), ["a1", "b2", "d4"], "the ones that arrived meanwhile stay");
    const asked2 = s.trashPurgePaths(["a1"]);
    await s.restoreFromTrash(["a1"]);                   // restored (another tab) before the confirm
    __eq(await s.purgeTrash(asked2), { purged: 0, failed: 0, gone: 3 }, "restored meanwhile: counted as gone, not deleted");
    __assert(files.has(`${F}/a1.stashsec`) && files.has(`${F}/d4.stashsec`), "and left where they are");
    __eq(await s.purgeTrash([`${F}/c3x.stashsec`, "Elsewhere/_trash/zz.stashsec"]), { purged: 0, failed: 0, gone: 0 }, "a path outside this folder's trash is never touched");
  }
};
await runTrashScreen();

// ---- 0.626.0: header changes (move, reorder, colour, task, pin) ----
const runHeaders = async () => {
  const setup = async () => {
    const t = fakeDeps();
    // a1 ── b2, and c3
    t.files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: hdr("a1", "Alpha"), body: "alpha" });
    t.files.set(`${F}/b2.stashsec`, { saveId: "x2", keyId: K, header: hdr("b2", "Beta", "a1"), body: "beta" });
    t.files.set(`${F}/c3.stashsec`, { saveId: "x3", keyId: K, header: hdr("c3", "Gamma"), body: "gamma" });
    const s = new SecureSession(F, key(), t.deps, 10_000);
    await s.open();
    return { ...t, s };
  };
  const file = (files: Map<string, unknown>, id: string) => files.get(`${F}/${id}.stashsec`) as { saveId: string; header: SecureNoteHeader; body: string };

  // a move, its undo and redo; the body is never touched
  {
    const { s, files } = await setup();
    __eq(await s.changeHeaders([{ id: "c3", patch: { parent: "a1", position: 2048 } }], "Move note"), 1, "one note changed");
    __eq([s.header("c3")?.parent, s.header("c3")?.position], ["a1", 2048], "indexed at once");
    __eq([file(files, "c3").header.parent, file(files, "c3").body], ["a1", "gamma"], "sealed again with the same body");
    __assert(s.saveIdOf("c3") === file(files, "c3").saveId, "its own save is recognised (save id kept)");
    __eq(await s.undo(), "Move note", "undo (a kind, no title)");
    __eq([file(files, "c3").header.parent, "position" in file(files, "c3").header], ["__root__", false], "back at the top, position removed again");
    __eq(await s.redo(), "Move note", "redo");
    __eq(file(files, "c3").header.parent, "a1", "moved again");
  }
  // field by field: undoing a colour keeps a body change made elsewhere since
  {
    const { s, files } = await setup();
    await s.changeHeaders([{ id: "c3", patch: { fm: { color: "#00ff00" } } }], "Colour");
    const f = file(files, "c3");
    files.set(`${F}/c3.stashsec`, { ...f, saveId: "other", header: { ...f.header, title: "Gamma 2" }, body: "gamma edited elsewhere" });
    await s.fileEvent("modify", `${F}/c3.stashsec`);
    __eq(await s.undo(), "Colour", "undo the colour");
    __eq([file(files, "c3").header.fm, file(files, "c3").body, file(files, "c3").header.title], [{}, "gamma edited elsewhere", "Gamma 2"], "only the colour went; the other device's text and title stay");
  }
  // refusals, checked before anything is written
  {
    const { s, calls } = await setup();
    const w0 = calls.write;
    const msg = async (p: Promise<unknown>) => { try { await p; return "ok"; } catch (e) { return (e as Error).message; } };
    __eq(await msg(s.changeHeaders([{ id: "a1", patch: { parent: "a1" } }], "Move note")), "A note can't go inside itself.", "into itself");
    __eq(await msg(s.changeHeaders([{ id: "a1", patch: { parent: "b2" } }], "Move note")), "A note can't go inside a note that's inside it.", "into its own child");
    __eq(await msg(s.changeHeaders([{ id: "c3", patch: { parent: "zz9" } }], "Move note")), "The note it would go under isn't in the folder any more.", "under a note that isn't here");
    __eq(await msg(s.changeHeaders([{ id: "zz9", patch: { position: 1 } }], "Move note")), "That note isn't in the folder any more.", "a note that isn't here");
    __eq(await msg(s.changeHeaders([{ id: "c3", patch: { fm: { parent: "a1" } } }], "Colour")), "A secure note's “parent” can't be changed this way.", "fm can't carry a header key");
    __eq([calls.write, s.history.size], [w0, 0], "nothing written, no undo entry");
    __eq(await s.changeHeaders([{ id: "c3", patch: { position: undefined } }], "Move note"), 0, "an empty change: nothing");
  }
  // all or nothing: a failing write puts back the one already changed
  {
    const { s, files, deps } = await setup();
    const real = deps.write;
    deps.write = async (folder, k, note) => { if (note.header.id === "c3") throw new Error("disk full"); return real(folder, k, note); };
    let msg = "";
    try { await s.changeHeaders([{ id: "a1", patch: { position: 1 } }, { id: "c3", patch: { position: 2 } }], "Move 2 notes"); } catch (e) { msg = (e as Error).message; }
    deps.write = real;
    __eq(msg, "disk full", "the error");
    __eq(["position" in file(files, "a1").header, s.header("a1")?.position, s.history.size], [false, undefined, 0], "a1 put back, nothing to undo");
  }
  // an edit of the note is saved and ended first
  {
    const { s, files } = await setup();
    await s.beginEdit("c3", "spare1");
    s.stageEdit("gamma typed");
    await s.changeHeaders([{ id: "c3", patch: { fm: { color: "#123456" } } }], "Colour");
    __eq([s.editing, file(files, "c3").body, file(files, "c3").header.fm.color], [null, "gamma typed", "#123456"], "typed text saved, then the colour on top");
    __eq(s.history.size, 2, "the edit and the colour, each one undo entry");
  }
  // tags (a task) and an undo across a lock: nothing after the lock
  {
    const { s, files } = await setup();
    await s.changeHeaders([{ id: "a1", patch: { tagsAdd: ["task"], fm: { completed: false } } }], "Make a task");
    __eq([file(files, "a1").header.tags, file(files, "a1").header.fm], [["task"], { completed: false }], "a task");
    await s.lock();
    let threw = false;
    try { await s.changeHeaders([{ id: "a1", patch: { tagsRemove: ["task"] } }], "x"); } catch { threw = true; }
    __assert(threw && s.history.size === 0, "refused after the lock; the history went with it");
  }
  // review A: Mod+Z while a change is still writing waits for it, and undoes IT
  {
    const { s, gate } = await setup();
    await s.changeHeaders([{ id: "a1", patch: { fm: { color: "#111111" } } }], "Colour");
    const g = opened();
    gate(g.p);
    const ch = s.changeHeaders([{ id: "c3", patch: { position: 5 } }], "Reorder note");
    await new Promise((r) => setTimeout(r, 0));
    const u = s.undo();
    await new Promise((r) => setTimeout(r, 5));
    g.release(); gate(null);
    await ch;
    __eq(await u, "Reorder note", "the undo waited, then undid the reorder (not the colour before it)");
    __eq(s.history.canRedo, true, "and the reorder can be redone");
    __eq(await s.undo(), "Colour", "the colour is still next");
  }
  // review C: undoing a move of a note whose parent is gone for good works;
  // one whose old parent is in the trash is refused (never point into it)
  {
    const { s, files } = await setup();
    files.set(`${F}/g7.stashsec`, { saveId: "x7", keyId: K, header: hdr("g7", "Orphan", "zz9"), body: "o" });
    await s.fileEvent("create", `${F}/g7.stashsec`);
    await s.changeHeaders([{ id: "g7", patch: { parent: "a1" } }], "Move note");
    __eq(await s.undo(), "Move note", "the undo runs");
    __eq(file(files, "g7").header.parent, "zz9", "its old (missing) parent is back: shown at the top level as before");
    files.set(`${F}/_trash/zz8.stashsec`, { saveId: "t8", keyId: K, header: hdr("zz8", "In the trash"), body: "t" });
    files.set(`${F}/h8.stashsec`, { saveId: "x8", keyId: K, header: hdr("h8", "Orphan 2", "zz8"), body: "o" });
    await s.fileEvent("create", `${F}/h8.stashsec`);
    await s.changeHeaders([{ id: "h8", patch: { parent: "a1" } }], "Move note");
    let msg = "";
    try { await s.undo(); } catch (e) { msg = (e as Error).message; }
    __eq([msg, file(files, "h8").header.parent], ["The note it would go under isn't in the folder any more.", "a1"], "old parent in the trash: refused, left where it is");
  }
  // review D: a failed change whose put-back also fails still tells listeners
  {
    const { s, deps } = await setup();
    const real = deps.write;
    let n = 0;
    deps.write = async (folder, k, note) => {
      n++;
      if (n >= 2) throw new Error("disk full");          // c3's write, then a1's put-back
      return real(folder, k, note);
    };
    let ticks = 0;
    s.onChange(() => { ticks++; });
    let msg = "";
    try { await s.changeHeaders([{ id: "a1", patch: { position: 1 } }, { id: "c3", patch: { position: 2 } }], "Move 2 notes"); } catch (e) { msg = (e as Error).message; }
    deps.write = real;
    __eq(msg, "disk full 1 note kept the change.", "says one kept the change");
    __eq([s.header("a1")?.position, ticks > 0], [1, true], "indexed where it is, and the list told");
  }
  // review F: an edit begun while a change of the same note runs isn't stuck by it
  {
    const { s } = await setup();
    await s.readBody("c3");                              // cached: beginEdit doesn't wait on the disk
    const b = s.beginEdit("c3", "spare2");
    const ch = s.changeHeaders([{ id: "c3", patch: { fm: { color: "#222222" } } }], "Colour");
    await b; await ch;
    s.stageEdit("gamma after the colour");
    await s.flushEdit();
    __eq([s.editing?.stuck ?? null, s.header("c3")?.fm.color], [null, "#222222"], "saved, not stuck; the colour kept");
    await s.endEdit();
  }
};
await runHeaders();

// ---- 0.631.0: attached files (step 6) ----
const runFiles = async () => {
  const T = `${F}/_trash`;
  const A = `${F}/_attachments`;
  const setup = async () => {
    const t = fakeDeps();
    const blobs = new Map<string, { info: SecureFileInfo; data: Uint8Array }>();
    const purgedFiles: string[] = [];
    let fileGate: Promise<void> | null = null;
    t.deps.trashPath = (folder, id) => `${folder}/_trash/${id}.stashsec`;
    t.deps.move = async (from, to) => {
      if (t.files.has(to)) throw Object.assign(new Error("already there"), { code: "exists" });
      const f = t.files.get(from);
      if (!f) throw Object.assign(new Error("not there"), { code: "missing" });
      t.files.delete(from); t.files.set(to, f);
    };
    t.deps.purge = async (path) => {
      if (!t.files.has(path)) throw Object.assign(new Error("not there"), { code: "missing" });
      t.files.delete(path);
    };
    t.deps.writeFile = async (folder, _k, info, data) => {
      if (fileGate) await fileGate;
      const p = `${folder}/_attachments/${info.id}.stashatt`;
      if (blobs.has(p)) throw new Error("taken");
      blobs.set(p, { info, data: data.slice() });
      return { path: p };
    };
    t.deps.readFile = async (path) => {
      const b = blobs.get(path);
      return b ? { ok: true, value: { info: b.info, data: b.data } } : { ok: false, reason: "missing", detail: "no file" };
    };
    t.deps.moveFile = async (from, to) => {
      if (blobs.has(to)) throw Object.assign(new Error("taken"), { code: "exists" });
      const b = blobs.get(from);
      if (!b) throw Object.assign(new Error("gone"), { code: "missing" });
      blobs.delete(from); blobs.set(to, b);
    };
    t.deps.fileExists = async (p) => blobs.has(p);
    t.deps.listFiles = (dir) => [...blobs.keys()].filter((p) => p.slice(0, p.lastIndexOf("/")) === dir);
    t.deps.purgeFile = async (p) => {
      if (!blobs.has(p)) throw Object.assign(new Error("gone"), { code: "missing" });
      blobs.delete(p); purgedFiles.push(p);
    };
    // a1 ── b2, and c3 alone
    t.files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: hdr("a1", "Alpha"), body: "alpha" });
    t.files.set(`${F}/b2.stashsec`, { saveId: "x2", keyId: K, header: hdr("b2", "Beta", "a1"), body: "beta" });
    t.files.set(`${F}/c3.stashsec`, { saveId: "x3", keyId: K, header: hdr("c3", "Gamma"), body: "gamma" });
    const s = new SecureSession(F, key(), t.deps, 10_000);
    await s.open();
    return { ...t, s, blobs, purgedFiles, gateFiles: (p: Promise<void> | null) => { fileGate = p; } };
  };
  const bytes = (s: string) => new TextEncoder().encode(s);
  const where = (blobs: Map<string, unknown>, id: string) =>
    blobs.has(`${A}/${id}.stashatt`) ? "live" : blobs.has(`${T}/${id}.stashatt`) ? "trash" : "none";

  // addFile: sealed into _attachments under a random id; name and type cleaned
  {
    const { s, blobs } = await setup();
    const ref = await s.addFile({ name: "../../x/photo‮.png", type: "Image/PNG", data: bytes("pic") });
    __assert(/^[0-9a-f]{32}$/.test(ref.id), "a random file id");
    __eq([ref.name, ref.type, ref.size], ["photo.png", "image/png", 3], "name and type cleaned, size taken");
    __eq(where(blobs, ref.id), "live", "written into _attachments");
    __eq(s.headerList().some((h) => (h.files ?? []).length), false, "on no note yet");
    let msg = "";
    try { await s.addFile({ name: "big", type: "", data: { length: 100 * 1024 * 1024 + 1 } as unknown as Uint8Array }); } catch (e) { msg = (e as Error).message; }
    __assert(msg.includes("too big"), "a file over 100 MB is refused");
    const r = await s.readFile(ref.id);
    __assert(r.ok && new TextDecoder().decode(r.value.data) === "pic", "it opens into memory");
  }
  // attach, undo, redo: the header changes and the file moves with it
  {
    const { s, blobs } = await setup();
    const ref = await s.addFile({ name: "a.png", type: "image/png", data: bytes("A") });
    __eq(await s.attachFiles("a1", [ref]), 1, "attached");
    __eq([s.header("a1")?.files?.map((f) => f.id), s.header("a1")?.attachments], [[ref.id], [ref.id]], "the note lists it (files and attachments)");
    __eq(s.history.top?.label, "Add file", "one undo entry, a kind not a name");
    await s.undo();
    __eq([s.header("a1")?.files, where(blobs, ref.id)], [undefined, "trash"], "undo takes it off, into the trash");
    __assert(s.trashHasFiles(), "the trash has something now (the bar's button)");
    const r = await s.readFile(ref.id);
    __assert(r.ok, "a file in the trash still opens");
    await s.redo();
    __eq([s.header("a1")?.files?.length, where(blobs, ref.id)], [1, "live"], "redo puts it back on, out of the trash");
    // removeFile
    __eq(await s.removeFile("a1", ref.id), 1, "removed");
    __eq([s.header("a1")?.files, where(blobs, ref.id), s.history.top?.label], [undefined, "trash", "Remove file"], "taken off, into the trash");
    await s.undo();
    __eq([s.header("a1")?.files?.length, where(blobs, ref.id)], [1, "live"], "undo puts it back");
  }
  // a note's files go to the trash with it and come back with it
  {
    const { s, blobs } = await setup();
    const f1 = await s.addFile({ name: "one.pdf", type: "application/pdf", data: bytes("1") });
    const f2 = await s.addFile({ name: "two.txt", type: "text/plain", data: bytes("2") });
    await s.attachFiles("a1", [f1]);
    await s.attachFiles("b2", [f2]);
    await s.trashNotes(["a1"]);
    __eq([where(blobs, f1.id), where(blobs, f2.id)], ["trash", "trash"], "a deleted note's files (and its children's) go to the trash");
    await s.undo();
    __eq([where(blobs, f1.id), where(blobs, f2.id)], ["live", "live"], "undo brings them back with the notes");
    // Delete forever: the note's files go for good.
    await s.trashNotes(["b2"]);
    await s.loadTrash();
    const r = await s.purgeTrash(s.trashPurgePaths(["b2"]));
    __eq(r.purged, 1, "the note went");
    __eq([where(blobs, f2.id), where(blobs, f1.id)], ["none", "live"], "its file went with it; another note's file stayed");
  }
  // restore from the Deleted notes screen brings files back
  {
    const { s, blobs } = await setup();
    const f = await s.addFile({ name: "x.png", type: "image/png", data: bytes("x") });
    await s.attachFiles("c3", [f]);
    await s.trashNotes(["c3"]);
    __eq(where(blobs, f.id), "trash", "with its note in the trash");
    await s.loadTrash();
    await s.restoreFromTrash(["c3"]);
    __eq([s.header("c3")?.files?.length, where(blobs, f.id)], [1, "live"], "restored with its note");
  }
  // a file left behind by a failed move is still found, and still purged with its note
  {
    const { s, blobs, deps } = await setup();
    const f = await s.addFile({ name: "y.png", type: "image/png", data: bytes("y") });
    await s.attachFiles("c3", [f]);
    const realMove = deps.moveFile!;
    deps.moveFile = async () => { throw new Error("disk busy"); };
    await s.trashNotes(["c3"]);
    deps.moveFile = realMove;
    __eq(where(blobs, f.id), "live", "the note moved, the file couldn't (best effort)");
    await s.loadTrash();
    await s.purgeTrash(s.trashPurgePaths(["c3"]));
    __eq(where(blobs, f.id), "none", "purging the note still takes its file");
  }
  // Empty: removed files go; a file on a live note never does
  {
    const { s, blobs } = await setup();
    const keep = await s.addFile({ name: "keep.png", type: "image/png", data: bytes("k") });
    const off = await s.addFile({ name: "off.png", type: "image/png", data: bytes("o") });
    await s.attachFiles("a1", [keep, off]);
    await s.removeFile("a1", off.id);
    await s.loadTrash();
    __eq(s.trashRemovedFiles().length, 1, "one file taken off a note waits in the trash");
    __eq(s.trashFileCount(), 1, "counted for the bar's button");
    // A misplaced live note's file in the trash is never purged.
    const realMove = blobs.get(`${A}/${keep.id}.stashatt`)!;
    blobs.delete(`${A}/${keep.id}.stashatt`); blobs.set(`${T}/${keep.id}.stashatt`, realMove);
    __eq(s.trashRemovedFiles().length, 1, "a live note's misplaced file isn't counted as removed");
    let gone = -1;
    await s.purgeTrash(s.trashAllPaths(), { looseFiles: s.trashRemovedFiles(), onFiles: (n) => { gone = n; } });
    __eq([where(blobs, off.id), where(blobs, keep.id), gone], ["none", "trash", 1], "Empty took the removed file, never a live note's");
    const r = await s.readFile(keep.id);
    __assert(r.ok, "the live note's file still opens from the trash");
  }
  // blind review 1: Empty with only removed files in the trash, while a note
  // with a file is deleted (another tab) between the question and the purge:
  // that note's file stays.
  {
    const { s, blobs } = await setup();
    const off = await s.addFile({ name: "off.png", type: "image/png", data: bytes("o") });
    const f = await s.addFile({ name: "f.png", type: "image/png", data: bytes("f") });
    await s.attachFiles("a1", [off]);
    await s.attachFiles("c3", [f]);
    await s.removeFile("a1", off.id);
    await s.loadTrash();
    const asked = s.trashRemovedFiles();               // what the dialog counted
    const notesAsked = s.trashAllPaths();              // no notes then
    __eq([asked.length, notesAsked.length], [1, 0], "the dialog counts 1 file, no notes");
    await s.trashNotes(["c3"]);                        // meanwhile, another tab
    __eq(where(blobs, f.id), "trash", "c3's file went to the trash with it");
    await s.purgeTrash(notesAsked, { looseFiles: asked });
    __eq([where(blobs, off.id), where(blobs, f.id)], ["none", "trash"], "only the counted file went; the deleted note's file stays");
    __assert(s.trashList().some((t) => t.id === "c3" && t.header.files?.[0]?.id === f.id), "and c3 still lists it");
    // A file in the trash that a deleted note lists is never counted as removed.
    __eq(s.trashRemovedFiles().length, 0, "nothing loose left");
  }
  // blind review 5: a sync conflict copy of a file in the trash is counted
  // and Empty does delete it (it has no id).
  {
    const { s, blobs } = await setup();
    const conflict = `${T}/0123456789abcdef0123456789abcdef (1).stashatt`;
    blobs.set(conflict, { info: { v: 1, id: "0123456789abcdef0123456789abcdef", name: "n", type: "", size: 0, created: "c" }, data: new Uint8Array(0) });
    await s.loadTrash();
    const asked = s.trashRemovedFiles();
    __eq(asked, [conflict], "the conflict copy is counted");
    let gone = -1;
    await s.purgeTrash(s.trashAllPaths(), { looseFiles: asked, onFiles: (n) => { gone = n; } });
    __eq([blobs.has(conflict), gone, s.trashHasFiles()], [false, 1, false], "Empty deleted it; the trash is empty");
  }
  // blind review round 2, A: Empty while an Undo of "Remove file" is writing:
  // the file coming back stays
  {
    const { s, blobs, gate } = await setup();
    const f = await s.addFile({ name: "f.png", type: "image/png", data: bytes("f") });
    await s.attachFiles("a1", [f]);
    await s.removeFile("a1", f.id);
    await s.loadTrash();
    const asked = s.trashRemovedFiles();
    __eq(asked.length, 1, "the removed file is counted");
    const g = opened();
    gate(g.p);                                           // hold the undo's note write
    const und = s.undo();
    await new Promise((r) => setTimeout(r, 5));
    let gone = -1;
    const emp = s.purgeTrash([], { looseFiles: asked, onFiles: (n) => { gone = n; } });
    await new Promise((r) => setTimeout(r, 5));
    gate(null);
    g.release();
    await und; await emp;
    __eq([s.header("a1")?.files?.[0]?.id, where(blobs, f.id), gone], [f.id, "live", 0], "the undo put it back on a1; Empty left it");
  }
  // blind review round 2, B: Empty while a restore is reading the note back:
  // the restored note's file stays
  {
    const { s, blobs, gates } = await setup();
    const f = await s.addFile({ name: "g.png", type: "image/png", data: bytes("g") });
    await s.attachFiles("c3", [f]);
    await s.trashNotes(["c3"]);
    await s.loadTrash();
    const notesAsked = s.trashAllPaths();
    const g = opened();
    gates.readHeader = g.p;                              // hold the restore's read-back
    const rest = s.restoreFromTrash(["c3"]);
    await new Promise((r) => setTimeout(r, 5));
    const emp = s.purgeTrash(notesAsked, { looseFiles: s.trashRemovedFiles() });
    await new Promise((r) => setTimeout(r, 5));
    gates.readHeader = null;
    g.release();
    await rest; const r = await emp;
    __eq([r.purged, r.gone, s.header("c3")?.files?.[0]?.id, where(blobs, f.id)], [0, 1, f.id, "live"], "c3 came back with its file; Empty took nothing");
  }
  // blind review round 3: Remove file → Empty → Undo: the undo is refused
  // ("deleted for good"), never a note listing a file that's gone
  {
    const { s, blobs } = await setup();
    const f = await s.addFile({ name: "u.png", type: "image/png", data: bytes("u") });
    await s.attachFiles("a1", [f]);
    await s.removeFile("a1", f.id);
    await s.loadTrash();
    await s.purgeTrash([], { looseFiles: s.trashRemovedFiles() });
    __eq(where(blobs, f.id), "none", "Empty deleted the removed file");
    let msg = "";
    try { await s.undo(); } catch (e) { msg = (e as Error).message; }
    __eq([msg, s.header("a1")?.files], ["That file was deleted for good.", undefined], "the undo is refused; a1 lists nothing");
  }
  // ... and with Undo pressed while Empty is deleting the file: the undo
  // waits for the delete, then is refused the same way
  {
    const { s, blobs, deps } = await setup();
    const f = await s.addFile({ name: "w.png", type: "image/png", data: bytes("w") });
    await s.attachFiles("a1", [f]);
    await s.removeFile("a1", f.id);
    await s.loadTrash();
    const g = opened();
    const realPurge = deps.purgeFile!;
    deps.purgeFile = async (p) => { await g.p; await realPurge(p); };
    const emp = s.purgeTrash([], { looseFiles: s.trashRemovedFiles() });
    await new Promise((r) => setTimeout(r, 5));
    let msg = "";
    const und = s.undo().catch((e) => { msg = (e as Error).message; });
    await new Promise((r) => setTimeout(r, 5));
    g.release();
    await emp; await und;
    deps.purgeFile = realPurge;
    __eq([where(blobs, f.id), msg, s.header("a1")?.files], ["none", "That file was deleted for good.", undefined], "the undo waited, then was refused");
  }
  // blind review round 4: a look that FAILS isn't "gone": the undo still puts
  // the file back, and a new attach keeps its file
  {
    const { s, blobs, deps } = await setup();
    const f = await s.addFile({ name: "h.png", type: "image/png", data: bytes("h") });
    await s.attachFiles("a1", [f]);
    await s.removeFile("a1", f.id);
    const realExists = deps.fileExists!;
    let failing = true;
    deps.fileExists = async (p) => { if (failing) throw new Error("EIO (network share)"); return realExists(p); };
    await s.undo();
    __eq(s.header("a1")?.files?.[0]?.id, f.id, "the undo put the file back despite the failed look");
    const g = await s.addFile({ name: "k.png", type: "image/png", data: bytes("k") });
    __eq(await s.attachFiles("c3", [g]), 1, "a new attach with a failing look still attaches");
    failing = false;
    deps.fileExists = realExists;
    __eq([where(blobs, g.id), s.header("c3")?.files?.[0]?.id], ["live", g.id], "and its file is kept");
  }
  // a change putting back two files, one of them gone: the other comes back
  {
    const { s, blobs } = await setup();
    const a = await s.addFile({ name: "a.png", type: "image/png", data: bytes("a") });
    const b = await s.addFile({ name: "b.png", type: "image/png", data: bytes("b") });
    await s.attachFiles("a1", [a, b]);
    await s.undo();                                      // takes both off (into the trash)
    blobs.delete(`${T}/${a.id}.stashatt`);               // a deleted for good meanwhile
    await s.redo();
    __eq([s.header("a1")?.files?.map((x) => x.id), where(blobs, b.id)], [[b.id], "live"], "only the file still there comes back");
  }
  // before the trash is read, nothing counts as removed (a deleted note's
  // files can't be told apart yet)
  {
    const { s } = await setup();
    const off = await s.addFile({ name: "off.png", type: "image/png", data: bytes("o") });
    await s.attachFiles("a1", [off]);
    await s.removeFile("a1", off.id);
    __eq(s.trashRemovedFiles().length, 0, "trash not read: none counted");
  }
  // blind review 2: a file on a note being saved is never discarded (× in a
  // second tab while the first one sends)
  {
    const { s, blobs, gate } = await setup();
    const f = await s.addFile({ name: "p.png", type: "image/png", data: bytes("p") });
    const g = opened();
    gate(g.p);
    const header = { ...hdr("n9", "With file"), files: [f], attachments: [f.id] };
    const save = s.saveNote({ header, body: "With file" });
    await new Promise((r) => setTimeout(r, 5));
    __eq(await s.discardFiles([f.id]), 0, "a file on a note being saved isn't discarded");
    gate(null);
    g.release();
    await save;
    __eq([where(blobs, f.id), s.header("n9")?.files?.length], ["live", 1], "the note was saved with its file there");
  }
  // attach to a note that's gone: refused, and the sealed file is deleted
  {
    const { s, blobs } = await setup();
    const f = await s.addFile({ name: "z.png", type: "image/png", data: bytes("z") });
    let threw = false;
    try { await s.attachFiles("nope", [f]); } catch { threw = true; }
    __eq([threw, where(blobs, f.id)], [true, "none"], "refused; the file on no note is deleted");
  }
  // discardFiles never deletes a file a note lists
  {
    const { s, blobs } = await setup();
    const f = await s.addFile({ name: "w.png", type: "image/png", data: bytes("w") });
    await s.attachFiles("a1", [f]);
    __eq(await s.discardFiles([f.id]), 0, "a listed file isn't discarded");
    __eq(where(blobs, f.id), "live", "and is still there");
  }
  // lock drops the new-note box's files (deleted: on no note)
  {
    const { s, blobs } = await setup();
    const f = await s.addFile({ name: "p.png", type: "image/png", data: bytes("p") });
    const g = await s.addFile({ name: "q.png", type: "image/png", data: bytes("q") });
    await s.attachFiles("a1", [g]);
    s.pendingFiles = [f];
    await s.lock();
    __eq([s.pendingFiles.length, where(blobs, f.id), where(blobs, g.id)], [0, "none", "live"], "pending file deleted, the note's file kept");
  }
  // a lock that begins while a file is being written takes it away again
  {
    const { s, blobs, gateFiles } = await setup();
    const g = opened();
    gateFiles(g.p);
    const add = s.addFile({ name: "late.png", type: "image/png", data: bytes("l") });
    const lk = s.lock();
    g.release();
    let threw = "";
    try { await add; } catch (e) { threw = (e as SecureEditError).kind; }
    await lk;
    __eq([threw, [...blobs.keys()].length], ["locked", 0], "refused as locked, nothing left");
  }
  // keepEdit: a file attached in the edit box keeps the edit going
  {
    const { s } = await setup();
    await s.readBody("c3");
    await s.beginEdit("c3", "spare1");
    s.stageEdit("gamma, edited");
    const f = await s.addFile({ name: "e.png", type: "image/png", data: bytes("e") });
    await s.attachFiles("c3", [f], { keepEdit: true });
    __eq([s.editing?.id, s.editing?.stuck ?? null], ["c3", null], "still editing, not stuck");
    await s.flushEdit();
    __eq([s.editing?.stuck ?? null, s.header("c3")?.files?.length, s.header("c3")?.title], [null, 1, "gamma, edited"], "the text saved over the new header, files kept");
    await s.endEdit();
    __eq(s.history.top?.label, "Edit note", "the edit's own undo entry comes after the file's");
  }
  // the autosave race: an edit save asked for while the attach's write runs
  {
    const { s, gate } = await setup();
    await s.readBody("a1");
    await s.beginEdit("a1", "spare2");
    s.stageEdit("alpha, typed");
    const f = await s.addFile({ name: "r.png", type: "image/png", data: bytes("r") });
    const g = opened();
    gate(g.p);                                           // hold the note write of the attach
    const at = s.attachFiles("a1", [f], { keepEdit: true });
    await new Promise((r) => setTimeout(r, 5));
    const fl = s.flushEdit();                            // the autosave fires meanwhile
    gate(null);
    g.release();
    await at; await fl;
    __eq([s.editing?.stuck ?? null, s.header("a1")?.files?.length, s.header("a1")?.title], [null, 1, "alpha, typed"],
      "the autosave waits and saves, not stuck as changed elsewhere");
    await s.endEdit();
  }
  // a .stashatt arriving in the trash is noticed (the bar's button)
  {
    const { s, blobs } = await setup();
    __eq(s.trashHasFiles(), false, "nothing in the trash");
    let ticks = 0;
    s.onChange(() => { ticks++; });
    blobs.set(`${T}/0123456789abcdef0123456789abcdef.stashatt`, { info: { v: 1, id: "0123456789abcdef0123456789abcdef", name: "n", type: "", size: 0, created: "c" }, data: new Uint8Array(0) });
    await s.fileEvent("create", `${T}/0123456789abcdef0123456789abcdef.stashatt`);
    __assert(ticks > 0 && s.trashHasFiles(), "a synced-in trashed file shows the button");
  }
};
await runFiles();

// ---- 0.648.0: continuous-review fixes (G1 conflict on disk, G3 typing during
// a lock, V3 the lock is told at once, G4 prefix extensions kept) ----
const runReview = async () => {
  const kindOf = async (p: Promise<unknown>): Promise<string> => {
    try { await p; return "ok"; } catch (e) { return e instanceof SecureEditError ? e.kind : `other: ${(e as Error).message}`; }
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const setup = async (exts?: { type: number; data: Uint8Array }[]) => {
    const t = fakeDeps();
    t.files.set(`${F}/a1.stashsec`, { saveId: "x1", keyId: K, header: { ...hdr("a1", "Alpha"), position: 1024 }, body: "alpha", ...(exts ? { exts } : {}) });
    const s = new SecureSession(F, key(), t.deps, 10_000);
    await s.open();
    /** Another device's save lands on disk; its vault event hasn't been handled. */
    const silentOther = (body: string) => {
      t.files.set(`${F}/a1.stashsec`, { saveId: "other", keyId: K, header: { ...hdr("a1", "Theirs"), position: 1024 }, body });
    };
    const bodyOf = (id: string): string | undefined => {
      const f = t.files.get(`${F}/${id}.stashsec`);
      return f && !("fail" in f) ? f.body : undefined;
    };
    return { ...t, s, silentOther, bodyOf };
  };

  // G1: an update finds another device's save on disk (its event not handled yet)
  {
    const { s, silentOther, bodyOf, expects } = await setup();
    silentOther("theirs");
    __eq(await kindOf(s.updateNote("a1", "mine")), "conflict", "G1: refused as a conflict, not written over");
    __eq(bodyOf("a1"), "theirs", "G1: their version kept");
    __eq(expects[expects.length - 1], "x1", "G1: the save expected the version indexed");
    for (let i = 0; i < 5 && s.saveIdOf("a1") !== "other"; i++) await tick();
    __eq(s.saveIdOf("a1"), "other", "G1: the refusal reads the file again (the index catches up)");
    __eq(await s.updateNote("a1", "mine", { force: true }), true, "G1: force still overwrites");
    __eq([bodyOf("a1"), expects[expects.length - 1]], ["mine", undefined], "G1: a forced save names no version");
  }
  // G1: an edit's autosave goes stuck on it; Keep mine / Save as new still work
  {
    const { s, silentOther, bodyOf } = await setup();
    await s.beginEdit("a1", "spare1");
    silentOther("theirs");
    s.stageEdit("mine");
    await s.flushEdit();
    __eq([s.editing?.stuck, bodyOf("a1")], ["conflict", "theirs"], "G1: the autosave is stuck, their text kept");
    await s.resolveEdit("overwrite");
    __eq([s.editing, bodyOf("a1")], [null, "mine"], "G1: Keep mine writes over theirs");
  }
  {
    const { s, silentOther, bodyOf, expects } = await setup();
    await s.beginEdit("a1", "spare1");
    silentOther("theirs");
    s.stageEdit("mine");
    await s.flushEdit();
    await s.resolveEdit("copy");
    __eq([s.editing, bodyOf("a1"), bodyOf("spare1")], [null, "theirs", "mine"], "G1: Save as new keeps both");
    __eq(expects[expects.length - 1], null, "G1: the copy is a new note (expects none)");
  }
  // G1: deleted on disk (no event yet): refused as gone, never written back
  {
    const { s, files, bodyOf } = await setup();
    files.delete(`${F}/a1.stashsec`);
    __eq(await kindOf(s.updateNote("a1", "back?")), "gone", "G1: a vanished file is gone");
    __eq(bodyOf("a1"), undefined, "G1: and not brought back");
  }
  // G1: a new note never goes over a file that arrived with the same id
  {
    const { s, files } = await setup();
    files.set(`${F}/n9.stashsec`, { saveId: "far", keyId: K, header: hdr("n9", "From elsewhere"), body: "far" });
    __eq(await kindOf(s.saveNote({ header: hdr("n9", "Mine"), body: "mine" })), "conflict", "G1: a new note expecting none refuses the file there");
    __eq((files.get(`${F}/n9.stashsec`) as { body: string }).body, "far", "G1: which is untouched");
  }
  // G1: a header change whose note changes on disk between its read and its write
  {
    const { s, silentOther, bodyOf, gate } = await setup();
    const g = opened();
    gate(g.p);
    const ch = kindOf(s.changeHeaders([{ id: "a1", patch: { tagsAdd: ["task"] } }], "Mark as task"));
    await tick(); await tick();
    silentOther("theirs");
    gate(null);
    g.release();
    __eq(await ch, "conflict", "G1: the header change is refused");
    __eq(bodyOf("a1"), "theirs", "G1: their save isn't lost");
    __eq(s.history.size, 0, "G1: and no undo entry for a change that didn't happen");
  }
  // G3: text typed while the lock's save of the edit runs is saved too
  {
    const { s, bodyOf, gate } = await setup();
    await s.beginEdit("a1", "spare1");
    s.stageEdit("one");
    const g = opened();
    gate(g.p);                                           // hold the lock's save
    const l = s.lock();
    await tick(); await tick();
    s.stageEdit("one two");                              // typed while it is saving
    gate(null);
    g.release();
    await l;
    __eq([bodyOf("a1"), s.rescuedEdit], ["one two", null], "G3: the lock saved the latest text, not the text it started with");
  }
  // Fix review (G3): typing that keeps up with every save the lock makes:
  // whatever the edit box last ACCEPTED is what ends up saved (the box stops
  // taking text after the lock's re-saves, then one last save).
  {
    const { s, bodyOf, gate } = await setup();
    await s.beginEdit("a1", "spare1");
    let accepted = "";
    s.onEditText((src) => { accepted = String(src); });
    s.stageEdit("t0", "t0");
    let g = opened();
    gate(g.p);
    const l = s.lock();
    for (let i = 1; i <= 9; i++) {
      await tick(); await tick(); await tick();
      s.stageEdit(`t${i}`, `t${i}`);                    // typed while a save runs
      const prev = g; g = opened(); gate(g.p); prev.release();
    }
    gate(null); g.release();
    await l;
    __eq(bodyOf("a1"), accepted, "fix review G3: the last text the box accepted is the text saved");
    __assert(accepted !== "t9", "fix review G3: the box stopped taking text before the lock ended");
  }
  // G3: Done pressed while the lock saves (endEdit) leaves the edit to the
  // lock, which saves the latest text, instead of dropping it unsaved
  {
    const { s, bodyOf, gate } = await setup();
    await s.beginEdit("a1", "spare1");
    s.stageEdit("one");
    const g = opened();
    gate(g.p);
    const l = s.lock();
    await tick(); await tick();
    s.stageEdit("one two three");
    await s.endEdit();                                   // Done, during the lock's save
    gate(null);
    g.release();
    await l;
    __eq(bodyOf("a1"), "one two three", "G3: the text from before Done is saved by the lock");
  }
  // V3: isLocking and listeners hear of the lock before the edit's save ends
  {
    const { s, gate } = await setup();
    await s.beginEdit("a1", "spare1");
    s.stageEdit("typed");
    const heard: boolean[] = [];
    s.onChange(() => { heard.push(s.isLocking); });
    const g = opened();
    gate(g.p);
    const l = s.lock();
    __eq([s.isLocking, s.isLocked], [true, false], "V3: locking from the moment lock() is called");
    __assert(heard.includes(true), "V3: listeners told before the save finished");
    gate(null);
    g.release();
    await l;
    __eq(s.isLocked, true, "V3: and locked afterwards");
  }
  // G4: unknown non-critical prefix extensions survive a re-seal
  {
    const ext = [{ type: 5, data: new Uint8Array([1, 2, 3]) }];
    const { s, files } = await setup(ext);
    await s.readBody("a1");
    __eq(await s.updateNote("a1", "alpha 2"), true, "G4: written");
    __eq((files.get(`${F}/a1.stashsec`) as { exts?: unknown }).exts, ext, "G4: a text save keeps the extension");
    await s.changeHeaders([{ id: "a1", patch: { tagsAdd: ["task"] } }], "Mark as task");
    __eq((files.get(`${F}/a1.stashsec`) as { exts?: unknown }).exts, ext, "G4: so does a header change");
  }
};
await runReview();
