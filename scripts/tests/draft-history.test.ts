/** 0.721.0: Draft history: what's typed and not sent, kept quietly per device. */
import { DAY_MS, DraftHistory, MAX_ENTRIES, changed, coveredBy, sameWriting, type HistoryKey } from "../../src/draft-history";
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

/** A vault: `keys` folder → [key id, byte, older keys]; `open`: unlocked. */
function vault() {
  const files = new Map<string, string>();
  const st = { now: 1_000_000_000_000, n: 0, on: true, days: 30, ready: true, full: false, writes: 0, bytes: 0, device: "desk",
    keys: {} as Record<string, [string, number, [string, number][]?]>, open: new Set<string>() };
  const dek = (b: number) => new Uint8Array(32).fill(b);
  const ownerOf = (f: string) => Object.keys(st.keys).filter((k) => f === k || f.startsWith(k + "/")).sort((a, b) => b.length - a.length)[0];
  const a = {
    exists: async (p: string) => [...files.keys()].some((k) => k === p || k.startsWith(p + "/")),
    mkdir: async () => {},
    list: async (p: string) => {
      const under = [...files.keys()].filter((k) => k.startsWith(p + "/"));
      return { files: under.filter((k) => !k.slice(p.length + 1).includes("/")), folders: [...new Set(under.filter((k) => k.slice(p.length + 1).includes("/")).map((k) => `${p}/${k.slice(p.length + 1).split("/")[0]}`))] };
    },
    read: async (p: string) => { const t = files.get(p); if (t === undefined) throw new Error("ENOENT"); return t; },
    write: async (p: string, d: string) => { if (st.full) throw new Error("ENOSPC"); st.writes++; st.bytes += d.length; files.set(p, d); },
    remove: async (p: string) => { files.delete(p); },
  };
  const make = () => new DraftHistory({
    files: a, root: ".h", device: () => st.device, now: () => st.now, newId: () => `e${++st.n}`, on: () => st.on, days: () => st.days,
    keyFor: (f): HistoryKey => {
      if (!st.ready) return { state: "closed", unknown: true };
      const o = ownerOf(f); if (!o) return { state: "none" };
      return st.open.has(o) ? { state: "open", keyId: st.keys[o][0], dek: dek(st.keys[o][1]), owner: o } : { state: "closed" };
    },
    keyById: (id) => {
      for (const o of st.open) {
        const k = st.keys[o]; if (!k) continue;
        if (k[0] === id) return { dek: dek(k[1]) };
        const old = k[2]?.find((x) => x[0] === id);
        if (old) return { dek: dek(old[1]), current: { keyId: k[0], dek: dek(k[1]) } };
      }
      return null;
    },
    folderOfKey: (id) => Object.keys(st.keys).find((f) => st.keys[f][0] === id) ?? null,
  });
  const raw = () => [...files.values()].join("\n");
  return { files, st, make, raw, h: make() };
}
type V = ReturnType<typeof vault>;
/** Type `text` onto what's there, a character at a time. */
async function type(v: V, slot: object, folder: string, text: string, from = "") {
  for (let i = from.length + 1; i <= text.length; i++) v.h.typed(slot, folder, text.slice(0, i));
  await v.h.settled();
}
const texts = async (h: DraftHistory) => (await h.list()).items.map((i) => i.text);

// ---- the rules on text
eq(changed("abcd", "abXd"), { removed: 1, added: 1, kept: 3 }, "one letter changed");
eq(changed("aa", "aaa"), { removed: 0, added: 1, kept: 2 }, "a repeated letter added");
assert(sameWriting("Call mom", "Call mom about Friday"), "written on: the same");
assert(!sameWriting("Call mom", "Buy milk"), "short and different: not the same");
assert(!sameWriting("x".repeat(100), "x".repeat(60) + "y"), "a big cut: not the same");
assert(coveredBy("Call", "Call mom"), "the start of it is covered");
assert(!coveredBy("Email Sam about the contract and pricing now", "Email Sam about the contract and pricing not"), "short look-alikes are both kept");
assert(!coveredBy("Call mom about Friday", "Call mom"), "the longer one is never covered by the shorter");

{ // Writes are few, and one entry grows.
  const v = vault(), s = {}, line = "Call mom about Friday and ask whether she still has the blue suitcase";
  await type(v, s, "F", line.slice(0, 19));
  eq(v.st.writes, 0, "19 characters: nothing written yet");
  await type(v, s, "F", line, line.slice(0, 19));
  eq(v.st.writes, 3, `${line.length} characters: a write per 20`);
  v.h.flush(s); await v.h.settled();
  eq(v.st.writes, 4, "leaving the box writes the rest");
  v.h.flush(s); await v.h.settled();
  eq(v.st.writes, 4, "leaving it again writes nothing");
  eq(await texts(v.h), [line], "one entry, the whole text");
  eq(v.files.size, 1, "one file");
}
{ // Deleting never shrinks the entry; other text after a big cut is a new one.
  const v = vault(), s = {}, one = "The first idea, which is long enough to be worth keeping", two = "Something else entirely, written after";
  await type(v, s, "F", one); v.h.flush(s);
  for (let i = one.length - 1; i >= 0; i--) v.h.typed(s, "F", one.slice(0, i));
  v.h.flush(s); await v.h.settled();
  eq(await texts(v.h), [one], "backspacing it all away leaves the entry whole");
  v.st.now += 1000;
  await type(v, s, "F", two); v.h.flush(s);
  eq(await texts(v.h), [two, one], "both versions are there, newest first");
}
{ // Short texts typed one after another in the same box.
  const v = vault(), s = {};
  await type(v, s, "F", "Call mom"); v.h.flush(s); v.h.typed(s, "F", ""); v.st.now++;
  await type(v, s, "F", "Buy milk"); v.h.flush(s);
  eq((await texts(v.h)).sort(), ["Buy milk", "Call mom"], "neither replaces the other");
}
{ // The three from the plan, over restarts.
  const v = vault();
  for (const t of ["Call", "Call mom", "Call mom about Friday"]) { const s = {}; await type(v, s, "F", t); v.h.flush(s); await v.h.settled(); v.h = v.make(); }
  eq(await texts(v.h), ["Call mom about Friday"], "stacked into the longest");
  const s = {}; await type(v, s, "F", "Call mom"); v.h.flush(s);
  eq(await texts(v.h), ["Call mom about Friday"], "its beginning typed again adds nothing");
  const o = {}; await type(v, o, "G", "Call mom"); v.h.flush(o);
  eq((await texts(v.h)).length, 2, "another folder's text is its own");
}
{ // Two tabs with the same text, which then go apart: neither loses its own.
  const v = vault(), a = {}, b = {}, base = "A shared beginning of some length here";
  await type(v, a, "F", base); await type(v, b, "F", base);
  await type(v, a, "F", base + " and tab A went on with this", base); await type(v, b, "F", base + " while tab B said that", base);
  v.h.flushAll();
  const t = await texts(v.h);
  assert(t.includes(base + " and tab A went on with this") && t.includes(base + " while tab B said that"), "both are kept");
}
{ // Sent.
  const v = vault(), s = {}, line = "Ask about the invoice before Thursday noon";
  const old = {}; await type(v, old, "F", "Ask about the invoice"); v.h.release(old); await v.h.settled(); v.h = v.make();
  const other = {}; await type(v, other, "F", "Unrelated words that stay here"); v.h.release(other);
  await type(v, s, "F", line);
  await v.h.sent("F", line);
  eq(await texts(v.h), ["Unrelated words that stay here"], "a sent text's entry goes, and the earlier start of it");
  assert(!v.raw().includes("invoice"), "nothing of it is left in the files");
  v.h.flush(s); await v.h.settled();
  eq(v.files.size, 1, "leaving the box afterwards doesn't bring it back");
}
{ // Typing the next note while the send runs.
  const v = vault(), s = {}, sentText = "The first note, on its way to the disk", next = "And the next one is already being typed";
  await type(v, s, "F", sentText); await type(v, s, "F", next);
  await v.h.sent("F", sentText); v.h.flush(s);
  eq(await texts(v.h), [next], "only the sent one goes");
}
{ // Sent before anything was written.
  const v = vault(), s = {};
  await type(v, s, "F", "Short one"); await v.h.sent("F", "Short one"); v.h.flush(s); await v.h.settled();
  eq(v.files.size, 0, "never written");
}
{ // The tab changes folder: what was typed belongs to the first.
  const v = vault(), s = {};
  await type(v, s, "F", "In folder F"); v.h.typed(s, "G", "g");
  eq((await v.h.list()).items.map((i) => [i.folder, i.text]).sort(), [["F", "In folder F"], ["G", "g"]], "each under its own folder");
}
{ // Limits.
  const v = vault();
  for (let i = 0; i < MAX_ENTRIES + 5; i++) { const s = {}; v.st.now += 1000; v.h.typed(s, "F", `Entry number ${String(i).padStart(3, "0")} with its own words`); }
  await v.h.settled();
  eq(v.files.size, MAX_ENTRIES, "at most 200");
  assert(!v.raw().includes("number 004") && v.raw().includes("number 005"), "the oldest went");
  v.st.now += 31 * DAY_MS;
  v.files.set(".h/phone/x1.json", JSON.stringify({ id: "x1", started: 1, saved: 1, folder: "F", text: "another device's" }));
  v.files.set(".h/desk/cut.json", "{\"id\":\"cut\",\"sta");
  v.h = v.make(); await v.h.tidy();
  eq(v.files.size, 0, "after 30 days all of it, another device's and a damaged one too");
}
{ // Another device's entries aren't shown, and are left alone within their days.
  const v = vault();
  v.files.set(".h/phone/x1.json", JSON.stringify({ id: "x1", started: v.st.now, saved: v.st.now, folder: "F", text: "from the phone" }));
  eq(await texts(v.h), [], "not listed"); await v.h.clear();
  eq(v.files.size, 1, "Clear is this device's");
}
{ // Off, clear, remove, a full disk.
  const v = vault(), s = {};
  v.st.on = false; await type(v, s, "F", "Not to be recorded at all, ever"); v.h.flush(s); await v.h.settled();
  eq(v.files.size, 0, "off: nothing written");
  v.st.on = true; v.st.full = true; await type(v, s, "F", "Written once there is room again"); v.st.full = false; v.h.flush(s);
  eq(await texts(v.h), ["Written once there is room again"], "a failed write is tried again");
  const [i] = (await v.h.list()).items; await v.h.remove(i.ids); v.h.flush(s); await v.h.settled();
  eq(v.files.size, 0, "a deleted entry doesn't come back when the box is left");
  await type(v, {}, "F", "Something more to clear away"); await v.h.clear(); v.h.flushAll(); await v.h.settled();
  eq(v.files.size, 0, "cleared");
}
{ // Rename.
  const v = vault(), s = {};
  await type(v, s, "A/B", "Under a folder that moves"); v.h.remap((f) => f === "A/B" ? "A/C" : null);
  await type(v, s, "A/C", "Under a folder that moves, and goes on", "Under a folder that moves"); v.h.flush(s);
  eq((await v.h.list()).items.map((i) => [i.folder, i.text]), [["A/C", "Under a folder that moves, and goes on"]], "one entry, in the new place");
}

// ---- encrypted folders
const SECRET = "The secret plan for the northern bridge";
{
  const v = vault(), s = {}; v.st.keys = { "Top/P": ["k1", 7] }; v.st.open.add("Top/P");
  await type(v, s, "Top/P/Sub", SECRET); v.h.flush(s); await v.h.settled();
  eq(v.files.size, 1, "written");
  assert(!/secret|bridge|Top\/P/.test(v.raw()), "neither the text nor the folder's name can be read");
  let l = await v.h.list();
  eq([l.items[0].folder, l.items[0].text, l.items[0].locked], ["Top/P/Sub", SECRET, true], "readable while it's unlocked");
  v.st.open.clear(); l = await v.h.list();
  eq([l.items.length, l.locked], [0, [{ keyId: "k1", folder: "Top/P", ids: ["e1"] }]], "locked: only that it's there");
  v.st.keys = { "Moved": ["k1", 7] }; v.st.open.add("Moved"); v.h = v.make(); l = await v.h.list();
  eq(l.items[0].folder, "Moved/Sub", "after a rename it's in the folder with its key");
  const other = vault(); other.st.keys = { "Top/P": ["k1", 9] }; other.st.open.add("Top/P");
  for (const [p, t] of v.files) other.files.set(p, t);
  l = await other.h.list(); eq([l.items.length, l.locked.length], [0, 1], "a wrong key opens nothing");
}
{ // Never readable: locked, keys not known yet, and the switch to encrypted.
  const v = vault(), s = {}; v.st.keys = { P: ["k1", 7] };
  await type(v, s, "P", SECRET); v.h.flush(s); await v.h.settled();
  eq(v.files.size, 0, "locked: nothing is written");
  v.st.open.add("P"); v.h.flush(s); await v.h.settled();
  assert(v.files.size === 1 && !v.raw().includes("secret"), "once unlocked it's written, encrypted");
  const w = vault(), t = {}; w.st.keys = { P: ["k1", 7] }; w.st.ready = false;
  await type(w, t, "P", SECRET); w.h.flush(t); await w.h.settled();
  eq(w.files.size, 0, "keys not known yet: nothing is written");
  const x = vault(), u = {}; await type(x, u, "P", SECRET);
  assert(x.raw().includes("secret"), "an ordinary folder's is readable");
  x.st.keys = { P: ["k1", 7] }; x.st.open.add("P"); await x.h.protect();
  assert(!x.raw().includes("secret"), "given a password: encrypted");
  eq(await texts(x.h), [SECRET], "and still there");
}
{ // Locking: the last characters are encrypted first, and the text leaves memory.
  const v = vault(), s = {}, q = {}; v.st.keys = { P: ["k1", 7], Q: ["k2", 8] }; v.st.open = new Set(["P", "Q"]);
  await type(v, s, "P", SECRET); await type(v, q, "Q", "Other text");
  v.h.beforeLock("P"); v.st.open.delete("P"); await v.h.settled();
  eq(v.files.size, 1, "only the folder being locked");
  assert(!v.raw().includes("secret"), "encrypted");
  const mem = [...(v.h as unknown as { slots: Map<object, { text: string }> }).slots.values()].map((x) => x.text);
  eq(mem, ["Other text"], "its text isn't in memory any more");
  v.st.open.add("P"); eq((await v.h.list()).items.map((i) => i.text).sort(), ["Other text", SECRET].sort(), "all of it was kept");
}
{ // Stacking and sending, encrypted.
  const v = vault(); v.st.keys = { P: ["k1", 7] }; v.st.open.add("P");
  for (const t of ["The secret", SECRET]) { const s = {}; await type(v, s, "P", t); v.h.release(s); await v.h.settled(); v.h = v.make(); }
  eq(v.files.size, 1, "stacked");
  await v.h.sent("P", SECRET); eq(v.files.size, 0, "sent: gone");
}
{ // Replace key.
  const v = vault(), s = {}; v.st.keys = { P: ["k1", 7] }; v.st.open.add("P");
  await type(v, s, "P", SECRET); v.h.release(s); await v.h.settled();
  v.st.keys = { P: ["k2", 8, [["k1", 7]]] }; await v.h.protect();
  v.st.keys = { P: ["k2", 8] };
  eq(await texts(v.h), [SECRET], "readable with the new key alone");
  assert(v.raw().includes('"keyId":"k2"') && !v.raw().includes('"keyId":"k1"'), "nothing is left under the old one");
}
{ // Encryption removed.
  const v = vault(), s = {}; v.st.keys = { P: ["k1", 7], Q: ["k2", 8] }; v.st.open = new Set(["P", "Q"]);
  await type(v, s, "P/Sub", SECRET); await type(v, {}, "Q", "Text of a key that stays here");
  const taken = await v.h.takeOut(); delete v.st.keys.P; v.st.open.delete("P"); await v.h.putBack(taken);
  assert(v.raw().includes("secret") && !v.raw().includes("a key that stays"), "readable again, only the one whose key is gone");
  eq((await v.h.list()).items.map((i) => i.folder).sort(), ["P/Sub", "Q"], "in their folders");
  v.st.open.clear(); eq(await v.h.lockedCount(), 1, "what's still locked is counted");
}
{ // Made a secure folder, with the key closed here.
  const v = vault(), s = {}; await type(v, s, "P/Sub", SECRET); await type(v, {}, "Px", "A neighbour with a like name");
  v.st.keys = { P: ["k1", 7] }; await v.h.forgetReadable("P");
  assert(!v.raw().includes("secret") && v.raw().includes("neighbour"), "nothing readable of it stays; others do");
}

// ---- blind review 1
{ // Text that only looks alike is never replaced, nor removed by a send.
  const v = vault(), a = {}, b = {}, one = "Email Sam about the contract and pricing", two = "Email Sam about the birthday lunch at noon on Friday";
  await type(v, a, "F", one); v.h.release(a); await type(v, b, "F", two); v.h.flush(b);
  eq((await texts(v.h)).sort(), [two, one].sort(), "both kept");
  await v.h.sent("F", two); eq(await texts(v.h), [one], "sending one leaves the other");
}
{ // An entry put back and changed: the changed one is recorded too.
  const v = vault(), a = {}, t = "Meeting moved to Thursday at 3pm in the big room";
  await type(v, a, "F", t); v.h.release(a);
  const b = {}; v.h.typed(b, "F", t.replace("Thursday", "Friday")); v.h.flush(b);
  eq((await texts(v.h)).length, 2, "the old and the new version");
}
{ // Emptied, then something alike.
  const v = vault(), s = {}; await type(v, s, "F", "Buy milk"); v.h.flush(s); v.h.typed(s, "F", "");
  await type(v, s, "F", "Buy eggs"); v.h.flush(s);
  eq((await texts(v.h)).sort(), ["Buy eggs", "Buy milk"], "both kept");
  const w = vault(), t = {}; await type(w, t, "F", "Buy milk and bread"); w.h.flush(t); w.h.typed(t, "F", ""); w.h.typed(t, "F", "Buy milk and bread"); await type(w, t, "F", "Buy milk and bread today", "Buy milk and bread"); w.h.flush(t);
  eq(await texts(w.h), ["Buy milk and bread today"], "emptied and undone: still one entry");
}
{ // The next note's first letters are in the box when the send is done.
  const v = vault(), s = {}; await type(v, s, "F", "Call mom"); v.h.flush(s); v.h.typed(s, "F", ""); v.h.typed(s, "F", "Bu");
  await v.h.sent("F", "Call mom"); assert(!v.raw().includes("Call mom"), "the sent one is gone");
  v.h.flush(s); eq(await texts(v.h), ["Bu"], "and the next one is recorded");
}
{ // A password that came by sync: older readable entries aren't shown while locked.
  const v = vault(), s = {}; await type(v, s, "P/Sub", SECRET); v.h.release(s); v.st.keys = { P: ["k1", 7] };
  let l = await v.h.list(); eq([l.items.length, l.locked.map((x) => [x.folder, x.ids.length])], [0, [["P/Sub", 1]]], "counted as locked");
  v.st.open.add("P"); l = await v.h.list();
  eq(l.items.map((i) => i.text), [SECRET], "shown once unlocked"); assert(!v.raw().includes("secret"), "and encrypted then");
}

// ---- blind review 2
{ // Typed while locked, then the folder and its key are deleted.
  const v = vault(), s = {}; v.st.keys = { P: ["k1", 7] }; await type(v, s, "P", "Short, " + SECRET); v.st.keys = {};
  v.h.flush(s); v.h.release(s); await v.h.settled(); eq(v.files.size, 0, "never written readable");
  const t = {}; v.st.keys = { P: ["k1", 7] }; v.h.typed(t, "P", "few"); v.st.keys = {}; v.h.flush(t); await v.h.settled();
  eq(v.files.size, 0, "a few characters neither");
  const u = {}; v.st.ready = false; v.h.typed(u, "F", "An ordinary folder, typed at startup"); v.st.ready = true; v.h.flush(u); await v.h.settled();
  eq(v.files.size, 1, "an ordinary folder's text from before the keys were known is recorded");
}
{ // A folder under the one with the key is renamed.
  const v = vault(), s = {}; v.st.keys = { P: ["k1", 7] }; v.st.open.add("P"); await type(v, s, "P/Sub", SECRET); v.h.release(s);
  v.h.remap((f) => f === "P/Sub" ? "P/Sub2" : null);
  eq((await v.h.list()).items.map((i) => i.folder), ["P/Sub2"], "listed under the new name");
  await v.h.sent("P/Sub2", SECRET); eq(v.files.size, 0, "and removed when it's sent there");
  // The one with the key is renamed, its new place known only afterwards.
  await type(v, {}, "P/Sub", SECRET); v.h.remap((f) => f.replace(/^P/, "Q")); await v.h.settled(); v.st.keys = { Q: ["k1", 7] }; v.st.open = new Set(["Q"]);
  eq((await v.h.list()).items.map((i) => i.folder), ["Q/Sub"], "its folders keep their place under it");
}
{ // An ordinary folder is moved into one with a key.
  const v = vault(), s = {}; v.st.keys = { K: ["k1", 7] }; v.st.open.add("K"); await type(v, s, "R", SECRET); v.h.release(s);
  v.h.remap((f) => f === "R" ? "K/R" : null); await v.h.settled(); assert(!v.raw().includes("secret"), "encrypted right away");
  eq((await v.h.list()).items.map((i) => i.folder), ["K/R"], "in its new place");
}
{ // A longer text that can't be written doesn't cost the earlier one.
  const v = vault(), a = {}, b = {}; await type(v, a, "F", "The first part of the note"); v.h.release(a); await v.h.settled();
  v.st.full = true; await type(v, b, "F", "The first part of the note and the second"); v.h.release(b); await v.h.settled();
  assert(v.raw().includes("The first part"), "still there");
}

// ---- quitting: "Saving..." only when an entry isn't on disk yet (0.723.0)
{
  const v = vault(), slot = {}, seen: boolean[] = [v.h.unsaved];
  v.h.typed(slot, "A", "Call mom"); seen.push(v.h.unsaved);
  v.h.flushAll(); seen.push(v.h.unsaved);
  await v.h.settled(); seen.push(v.h.unsaved);
  v.h.flushAll(); seen.push(v.h.unsaved);
  eq(seen, [false, false, true, false, false], "unsaved from the moment it's asked until it's there; nothing new: not");
  assert(v.raw().includes("Call mom"), "and it is there");
  v.h.typed(slot, "A", "Call mom today"); v.st.full = true; v.h.flushAll(); await v.h.settled();
  eq(v.h.unsaved, false, "a failed write is over");
  v.st.full = false; v.h.flushAll();
  eq(v.h.unsaved, true, "and is asked again"); await v.h.settled();
  assert(v.raw().includes("Call mom today"), "the second try is there");
}
