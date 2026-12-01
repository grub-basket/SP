/* Pure tests for src/secure-session.ts (0.620.2: an open secure folder). The
 * note store is faked: each file is { saveId, keyId, header, body } or a
 * failure, so the session's index / problems / events / lock logic is tested
 * without crypto (the store itself is covered by secure-note.test.ts). */
import { BodyCache, SecureEditError, SecureSession, bodyCacheCap, type SecureSessionDeps } from "../../src/secure-session";
import type { SecureFailure, SecureKey, SecureNoteHeader, SecureNoteInput } from "../../src/secure-note-format";
import { secureTrashOwner, secureTrashPath } from "../../src/secure-note-format";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const F = "Vault/Sec";
const K = "key11111";
const hdr = (id: string, title: string, parent = "__root__"): SecureNoteHeader =>
  ({ v: 1, id, parent, created: "2026-11-28T10:00:00.000Z", title, tags: [], links: [], attachments: [], fm: {} });

type FakeFile = { saveId: string; keyId: string; header: SecureNoteHeader; body: string } | { fail: SecureFailure };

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
      return { ok: true, value: { version: 1, noteId: f.header.id, keyId: f.keyId, saveId: f.saveId, extensions: [] } };
    },
    async readHeader(path, key) {
      calls.readHeader++;
      if (gates.readHeader) await gates.readHeader;
      const f = files.get(path);
      if (!f) return { ok: false, reason: "missing", detail: "no file" };
      if ("fail" in f) return { ok: false, reason: f.fail, detail: f.fail };
      if (f.keyId !== key.keyId) return { ok: false, reason: "other-key", detail: "k" };
      return { ok: true, value: { prefix: { version: 1, noteId: f.header.id, keyId: f.keyId, saveId: f.saveId, extensions: [] }, header: f.header, fromBackup: false } };
    },
    async read(path, key) {
      calls.read++;
      const snapshot = files.get(path);                 // the bytes as they were when the read began
      if (gates.read) await gates.read;
      const f = snapshot;
      if (!f) return { ok: false, reason: "missing", detail: "no file" };
      if ("fail" in f) return { ok: false, reason: f.fail, detail: f.fail };
      if (f.keyId !== key.keyId) return { ok: false, reason: "other-key", detail: "k" };
      return { ok: true, value: { prefix: { version: 1, noteId: f.header.id, keyId: f.keyId, saveId: f.saveId, extensions: [] }, header: f.header, body: f.body, fromBackup: false } };
    },
    async write(folder, key, note: SecureNoteInput) {
      calls.write++;
      if (writeGate) await writeGate;
      writeKeys.push(key.dek.slice());
      const saveId = `s${++saveSeq}`;
      const path = `${folder}/${note.header.id}.stashsec`;
      files.set(path, { saveId, keyId: key.keyId, header: note.header, body: note.body });
      return { path, prefix: { version: 1, noteId: note.header.id, keyId: key.keyId, saveId, extensions: [] } };
    },
  };
  return { deps, files, calls, gates, inspectFail, writeKeys, gate: (p: Promise<void> | null) => { writeGate = p; } };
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
    await s.saveNote({ header: hdr("a1", "Ours"), body: "ours" });
    g.release();
    await ev;
    __eq(s.header("a1")?.title, "Ours", "our later save wins over the older outside read");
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
