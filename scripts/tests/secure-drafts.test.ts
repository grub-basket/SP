/** 0.685.0 (L249): a secure folder's unsent text, kept encrypted on this device. */
import { SecureDrafts } from "../../src/secure-drafts";
import { SecureSession, type SecureSessionDeps } from "../../src/secure-session";
import type { SecureKey } from "../../src/secure-note-format";
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const K1: SecureKey = { keyId: "key-one", dek: new Uint8Array(32).fill(7) };
const K2: SecureKey = { keyId: "key-two", dek: new Uint8Array(32).fill(9), previous: [K1] };
function disk() {
  const files = new Map<string, Uint8Array>(); let full = false;
  const a = {
    exists: async (p: string) => files.has(p) || p === "D", mkdir: async () => {},
    list: async () => ({ files: [...files.keys()] }),
    readBinary: async (p: string) => { const b = files.get(p); if (!b) throw new Error("ENOENT"); return b.slice().buffer as ArrayBuffer; },
    writeBinary: async (p: string, d: ArrayBuffer) => { if (full) throw new Error("ENOSPC"); files.set(p, new Uint8Array(d.slice(0))); },
    remove: async (p: string) => { files.delete(p); },
  };
  const there = new Set(["F"]);
  const store = new SecureDrafts(a, () => "D", () => "desk", async (f) => there.has(f));
  return { files, store, there, fill: (v: boolean) => { full = v; } };
}
const kept = (r: { text: string } | null): string | null => r?.text ?? null;

{
  const d = disk();
  eq(await d.store.load("F", K1), null, "nothing kept yet");
  await d.store.save("F", K1, "a secret plan");
  eq(await d.store.load("F", K1), { text: "a secret plan", current: true }, "it comes back");
  const [name, bytes] = [...d.files][0], raw = new TextDecoder("latin1").decode(bytes);
  assert(!raw.includes("secret") && !raw.includes("stashpadUnsentFrom") && !/F\./.test(name), "neither the text nor the folder's name is readable");
  eq(await d.store.load("F", { keyId: "key-one", dek: new Uint8Array(32).fill(1) }), null, "not with another key");
  await d.store.save("F", K1, "  \n"); eq(d.files.size, 0, "an empty box leaves no file");
  d.fill(true); let said = ""; await d.store.save("F", K1, "x").catch((e) => { said = e.message; }); eq(said, "ENOSPC", "a failed write is said"); d.fill(false);
}
{
  // A duplicate has the same key; each keeps its own.
  const d = disk(); d.there.add("F copy");
  await d.store.save("F", K1, "mine");
  eq(await d.store.load("F copy", K1), null, "a duplicate doesn't get the original's");
  await d.store.save("F copy", K1, "the copy's"); await d.store.save("F copy", K1, "");
  eq(kept(await d.store.load("F", K1)), "mine", "nor takes it away");
  // Renamed while closed or locked.
  d.there.delete("F"); d.there.add("G");
  eq(await d.store.load("G", K1), { text: "mine", current: false }, "a renamed folder gets its own back");
  await d.store.save("G", K1, "mine, more"); eq(d.files.size, 1, "and the old name's file goes");
  // Renamed while open: the session still has the old name.
  d.there.delete("G"); d.there.add("H");
  await d.store.save("H", K1, "latest", "G"); await d.store.save("H", K1, "", "G");
  eq([d.files.size, await d.store.load("H", K1)], [0, null], "older text doesn't come back once it's sent");
}
{
  const d = disk();
  await d.store.save("F", K1, "before Replace key");
  eq(await d.store.load("F", K2), { text: "before Replace key", current: false }, "an older key still opens it");
  await d.store.save("F", K2, "before Replace key");
  eq([d.files.size, await d.store.load("F", { ...K2, previous: [] })], [1, { text: "before Replace key", current: true }], "then it's only under the new one");
}

// ---- in a session
function session(d: ReturnType<typeof disk>, over: Partial<SecureSessionDeps> = {}) {
  const timers: (() => void)[] = [];
  const s = new SecureSession("F", K1, {
    listNotes: () => [], notePath: (f: string, id: string) => `${f}/${id}.stashsec`,
    setTimer: (fn: () => void) => timers.push(fn), clearTimer: (h: number) => { timers[h - 1] = () => {}; },
    saveDraft: (f: string, k: SecureKey, t: string) => d.store.save(f, k, t), loadDraft: (f: string, k: SecureKey) => d.store.load(f, k),
    ...over,
  } as unknown as SecureSessionDeps, 1 << 20);
  return { s, fire: async () => { for (const t of timers.splice(0)) t(); await new Promise((r) => setTimeout(r, 20)); } };
}
const note = { header: { v: 1, id: "n1", parent: "__root__", created: "x", title: "t", tags: [], links: [], attachments: [], fm: {} }, body: "t" } as any;
{
  const d = disk(); let { s, fire } = session(d); await s.open();
  s.draft = "typed"; await fire(); eq(kept(await d.store.load("F", K1)), "typed", "kept a moment after typing");
  s.draft = "typed more"; await s.lock();
  eq([s.draft, s.clearedDraft, kept(await d.store.load("F", K1))], ["", false, "typed more"], "a lock keeps the latest, and has nothing to say");
  ({ s, fire } = session(d)); await s.open(); eq(s.draft, "typed more", "back in the box after unlocking");
  s.draft = ""; await fire(); eq(d.files.size, 0, "cleared by hand: gone");
  s.draft = "again"; d.fill(true); await s.lock(); eq(s.clearedDraft, "text", "couldn't be kept: the lock says so"); d.fill(false);
}
{
  const d = disk(); await d.store.save("F", K1, "kept");
  const { s } = session(d, { loadDraft: () => new Promise((r) => setTimeout(() => r({ text: "kept", current: true }), 30)) });
  const opening = s.open(); await s.lock(); await opening;
  eq(kept(await d.store.load("F", K1)), "kept", "locked while still opening: what was kept stays");
}
{
  // Sending: in the box no more, not in a note yet.
  const d = disk(); let go: () => void = () => {}, fail = false;
  const { s, fire } = session(d, { write: async () => { await new Promise<void>((r) => { go = r; }); if (fail) throw new Error("no"); return { path: "F/n1.stashsec", prefix: { version: 1, noteId: "n1", keyId: "key-one", saveId: "s1", extensions: [] } } as any; } });
  await s.open(); s.draft = "a note"; await fire();
  s.draft = ""; const sent = s.sendNote(note, "a note").catch((e) => e.message); await fire();
  eq(kept(await d.store.load("F", K1)), "a note", "while it's being saved it's still kept");
  go(); await sent; await fire(); eq(d.files.size, 0, "saved: not any more");
  fail = true; const bad = s.sendNote({ ...note, header: { ...note.header, id: "n2" } }, "second").catch((e) => e.message); await fire();
  const locking = s.lock(); go(); await bad; await locking;
  eq([s.clearedDraft, kept(await d.store.load("F", K1))], [false, "second"], "a save that fails under a lock keeps the text");
}
{
  // 0.685.3: what's kept couldn't be read when the folder opened.
  const d = disk(); await d.store.save("F", K1, "kept earlier"); let down = true;
  const { s, fire } = session(d, { loadDraft: async (f, k) => { if (down) throw new Error("EIO"); return await d.store.load(f, k); } });
  await s.open(); eq(s.draft, "", "nothing in the box");
  s.draft = "typed since"; await fire();
  eq(kept(await d.store.load("F", K1)), "kept earlier", "still unreadable: not written over");
  down = false; s.draft = "typed since."; await fire();
  eq(kept(await d.store.load("F", K1)), "kept earlier\ntyped since.", "readable again: both are kept");
  s.draft = ""; await fire();
  eq(kept(await d.store.load("F", K1)), "kept earlier", "and sending the new text leaves the earlier one");
}
{
  // Typed before the kept text was read.
  const d = disk(); await d.store.save("F", K1, "kept earlier");
  const { s } = session(d, { loadDraft: async (f, k) => { await new Promise((r) => setTimeout(r, 20)); return await d.store.load(f, k); } });
  const opening = s.open(); s.draft = "quick"; await opening; await s.lock();
  eq(kept(await d.store.load("F", K1)), "kept earlier\nquick", "typed while opening: the kept text isn't lost");
}
