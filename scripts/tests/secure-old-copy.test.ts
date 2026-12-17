// Run via `node scripts/tests/run.mjs`.
// 0.708.0 (RL-17): "Open the old copy as a new folder…" (src/secure-old-copy.ts).
// REAL note and file crypto, an in-memory vault: which version of a file is
// taken, that the copy opens with the new key id only, what a damaged or
// missing file does, a failed write, Stop, an unfinished Replace key, the key
// file, names, and the words.
import {
  absentFromCopy, copiedKeyFile, copyOldFiles, countTargets, isOldCopyStaging, leftOnOldKey, oldCopyConfirmWords, oldCopyCountWords, oldCopyFolderName,
  elsewhereWords, isPart, oldCopyMissingLines, oldCopyStagingName, oldCopyTargets, onOlderKeys, replacedOn, uncheckedWords, whyUnchecked,
} from "../../src/secure-old-copy";
import type { StashKey } from "../../src/folder-keystore";
import { runRekey, type RekeyDeps, type RekeyItem } from "../../src/secure-rekey";
import { RekeyWaits } from "../../src/secure-rekey-waits";
import { decodeSecureNote, encodeSecureNote, type SecureKey, type SecureNoteHeader } from "../../src/secure-note-format";
import { decodeSecureFile, encodeSecureFile } from "../../src/secure-file-format";
import { ROOT_ID } from "../../src/types";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const D = "Sec/_old-key/k1";
const dek = crypto.getRandomValues(new Uint8Array(32));
const OLD: SecureKey = { keyId: "k1", dek };
const NEXT: SecureKey = { keyId: "kn", dek, previous: [OLD] };
const ONLY_NEW: SecureKey = { keyId: "kn", dek };
const CURRENT: SecureKey = { keyId: "k2", dek: crypto.getRandomValues(new Uint8Array(32)) };
const NONE = { damaged: [], unreadable: [] };
const fid = (c: string): string => c.repeat(32);
const note = (id: string, body: string, key = OLD, more: Partial<SecureNoteHeader> = {}): Promise<Uint8Array> =>
  encodeSecureNote({ header: { v: 1, id, parent: ROOT_ID, created: "2026-12-02T00:00:00Z", title: `T ${id}`, tags: [], links: [], attachments: [], fm: {}, ...more }, body }, key);
const file = (id: string, data: Uint8Array, key = OLD): Promise<Uint8Array> =>
  encodeSecureFile({ v: 1, id, name: "photo.png", type: "image/png", size: data.length, created: "2026-12-02T00:00:00Z" }, data, key);
const ref = (id: string, name: string) => ({ id, name, type: "image/png", size: 3 });
const itemsOf = (files: Map<string, Uint8Array>, dir: string): RekeyItem[] => [...files.keys()].filter((p) => p.startsWith(`${dir}/`) && !p.includes("/_old-key/", dir.length))
  .map((path) => ({ path, rel: path.slice(dir.length + 1), kind: path.endsWith(".stashatt") ? "file" as const : "note" as const }));
const run = async (files: Map<string, Uint8Array>, opts: { failAt?: number; stopAt?: number } = {}) => {
  const out = new Map<string, Uint8Array>();
  const r = await copyOldFiles(oldCopyTargets(itemsOf(files, D)), NEXT, {
    read: async (p) => files.get(p) ?? null,
    write: async (rel, bytes) => { if (opts.failAt === out.size) throw new Error("ENOSPC: no space left on device"); assert(!out.has(rel), `${rel} written once`); out.set(rel, bytes); },
  }, { shouldStop: () => opts.stopAt === out.size });
  return { r, out };
};

// ---- a whole copy: every place, the same ids and text, the new key only ----
{
  const data = crypto.getRandomValues(new Uint8Array(4000));
  const files = new Map<string, Uint8Array>([
    [`${D}/123.stashsec`, await note("123", "digits only", OLD, { files: [ref(fid("a"), "photo.png")], attachments: [fid("a")] })],
    [`${D}/child.stashsec`, await note("child", "under it", OLD, { parent: "123" })],
    [`${D}/_trash/gone.stashsec`, await note("gone", "deleted before")],
    [`${D}/_attachments/${fid("a")}.stashatt`, await file(fid("a"), data)],
    [`${D}/_trash/${fid("b")}.stashatt`, await file(fid("b"), data)],
  ]);
  const before = new Map([...files].map(([p, b]) => [p, b.slice()]));
  const { r, out } = await run(files);
  eq([r.notes, r.files, r.trashed, r.unreadable.length, r.missingFiles, r.looseNotes, r.otherVersions], [2, 1, 2, 0, [], 0, 0], "everything copied, nothing missing");
  eq([...out.keys()].sort(), [...files.keys()].map((p) => p.slice(D.length + 1)).sort(), "the same files at the same places");
  const n = await decodeSecureNote(out.get("123.stashsec")!, ONLY_NEW, { expectedNoteId: "123" });
  assert(n.ok && n.value.body === "digits only" && n.value.header.title === "T 123" && n.value.prefix.keyId === "kn", "a note opens with the new key id alone, the same id and text");
  const a = await decodeSecureFile(out.get(`_attachments/${fid("a")}.stashatt`)!, ONLY_NEW, { expectedFileId: fid("a") });
  assert(a.ok && a.value.data.every((x, i) => x === data[i]), "an attached file gives back the same bytes");
  assert([...files].every(([p, b]) => b.every((x, i) => x === before.get(p)![i])), "the old copy wasn't changed");
  eq(oldCopyMissingLines(r, NONE, [], new Set(), () => null), [], "nothing to report");
}

// ---- more than one kept version ----
{
  const files = new Map<string, Uint8Array>([
    [`${D}/a~2.stashsec`, await note("a", "written later by another device")],
    [`${D}/a (conflicted copy).stashsec`, await note("a", "a version that was replaced")],
    [`${D}/a.stashsec`, await note("a", "as it was")],
    [`${D}/b.stashsec`, (await note("b", "cut")).slice(0, 60)],
    [`${D}/b (conflicted copy).stashsec`, await note("b", "the older one kept")],
    [`${D}/c.stashsec`, await note("c", "live")],
    [`${D}/_trash/c.stashsec`, await note("c", "deleted later")],
    [`${D}/d.stashsec`, new Uint8Array(0)],
    [`${D}/_trash/d.stashsec`, await note("d", "only the deleted one opens")],
  ]);
  const { r, out } = await run(files);
  const body = async (rel: string): Promise<string | null> => { const n = out.has(rel) && await decodeSecureNote(out.get(rel)!, ONLY_NEW); return n && n.ok ? n.value.body : null; };
  eq(await body("a.stashsec"), "as it was", "the plain name wins: the note as it was when the key was replaced");
  eq(await body("b.stashsec"), "the older one kept", "a damaged one is answered by the version kept beside it");
  eq([await body("c.stashsec"), out.has("_trash/c.stashsec")], ["live", false], "a note kept in both places is one note, not deleted");
  eq([out.has("d.stashsec"), await body("_trash/d.stashsec"), r.unreadable.length], [false, "only the deleted one opens", 0], "when only its deleted copy opens, that one is used");
  eq(r.otherVersions, 4, "the versions left behind are counted");
  assert(![...out.keys()].some((p) => /~|conflicted/.test(p)), "no odd names in the new folder");
}

// ---- damaged, missing, under another name, another key ----
{
  const files = new Map<string, Uint8Array>([
    [`${D}/a.stashsec`, await note("a", "x", OLD, { files: [ref(fid("a"), "lost.png"), ref(fid("b"), "broken.png")], attachments: [fid("a"), fid("b")] })],
    [`${D}/kid.stashsec`, await note("kid", "y", OLD, { parent: "bad" })],
    [`${D}/bad.stashsec`, new Uint8Array([1, 2, 3])],
    [`${D}/swapped.stashsec`, await note("other", "a note under another's name")],
    [`${D}/alien.stashsec`, await note("alien", "z", CURRENT)],
    [`${D}/_attachments/${fid("b")}.stashatt`, (await file(fid("b"), new Uint8Array(900))).slice(0, 300)],
  ]);
  const { r, out } = await run(files);
  eq([...out.keys()].sort(), ["a.stashsec", "kid.stashsec"], "what opens is copied, the rest isn't");
  eq([r.unreadable.map((t) => t.rel).sort(), r.looseNotes], [[`_attachments/${fid("b")}.stashatt`, "alien.stashsec", "bad.stashsec", "swapped.stashsec"], 1], "every file that couldn't be is named");
  const was = (id: string, created: string) => ({ id, title: `N ${id}`, created });
  const absent = absentFromCopy([was("a", "2026-01-01"), was("lost", "2026-01-02"), was("new", "2026-12-12")], oldCopyTargets(itemsOf(files, D)), "2026-12-10T00:00:00Z", new Set());
  eq(absent, ["N lost"], "a note older than the key change whose old file is gone; not one written since");
  eq(absentFromCopy([was("lost", "2026-01-02")], [], null, new Set()), [], "without a date, nothing is guessed");
  const lines = oldCopyMissingLines(r, {
    damaged: [{ path: "Sec/hurt.stashsec", rel: "hurt.stashsec", kind: "note" }], unreadable: [{ path: "Sec/empty.stashsec", rel: "empty.stashsec", kind: "note" }],
  }, absent, new Set([`${fid("a")}.stashatt`]), (id) => (id === "bad" ? "Shopping" : null));
  assert(lines.some((l) => l.includes("“Shopping”")), "by the title the open folder knows");
  assert(lines.some((l) => l.includes("“lost.png” in “T a”")) && lines.filter((l) => l.includes("broken.png")).length === 1, "attached files by their name and note, once");
  assert(!lines.some((l) => l.includes(fid("b"))), "not again by its id");
  assert(lines.some((l) => l.startsWith("Damaged in the folder") && l.includes("hurt.stashsec")), "one Replace key found damaged too");
  assert(lines.some((l) => l.startsWith("Can't be read") && l.includes("empty.stashsec") && !/key was/.test(l)), "0.708.1: one too damaged to name its key, with no claim about it");
  assert(lines.some((l) => l.includes("lost.png") && l.includes("only under an older key")), "0.708.1: an attached file that's in an older copy isn't called missing");
  assert(lines.some((l) => l.startsWith("Not in the old copy: “N lost”")), "a missing one by its title");
  assert(lines.some((l) => l.startsWith("1 note is at the top")), "a note whose note above is missing");
}

// ---- a full disk, and Stop ----
{
  const files = new Map<string, Uint8Array>();
  for (const id of ["a", "b", "c"]) files.set(`${D}/${id}.stashsec`, await note(id, id));
  let err = "";
  try { await run(files, { failAt: 1 }); } catch (e) { err = (e as Error).message; }
  assert(err.startsWith("ENOSPC"), "a failed write ends the copy with its reason; it isn't taken for a damaged file");
  const { r, out } = await run(files, { stopAt: 2 });
  eq([r.stopped, out.size], [true, 2], "Stop ends it after the file in hand, and says so");
}

// ---- Replace key not finished ----
{
  const files = new Map<string, Uint8Array>([
    ["Sec/done.stashsec", await note("done", "x", CURRENT)],
    ["Sec/new.stashsec", await note("new", "written since", CURRENT)],
    ["Sec/hurt.stashsec", (await note("hurt", "a longer text than most")).slice(0, 120)],
    ["Sec/junk.stashsec", new Uint8Array([9, 9])],
  ]);
  const read = async (p: string): Promise<Uint8Array | null> => files.get(p) ?? null;
  const at = (): RekeyItem[] => itemsOf(files, "Sec");
  const l = await leftOnOldKey(at(), new Set(["done.stashsec"]), OLD, read);
  eq([l.pending, l.damaged.map((i) => i.rel)], [false, ["hurt.stashsec"]], "finished: only a file on the old key that was damaged then is named");
  files.set("Sec/empty.stashsec", new Uint8Array(0));
  files.set("Sec/cut.stashsec", (await note("cut", "x")).slice(0, 12));
  files.set("Sec/_trash/moved.stashsec", new Uint8Array(0));
  const gone: RekeyItem = { path: "Sec/vanished.stashsec", rel: "vanished.stashsec", kind: "note" };
  const all = new Set(["done.stashsec", "moved.stashsec"]);
  eq((await leftOnOldKey([...at(), gone], all, OLD, read)).unreadable.map((i) => i.rel).sort(), ["cut.stashsec", "empty.stashsec", "junk.stashsec", "vanished.stashsec"],
    "0.708.1: files too damaged to name a key are listed apart, not one the copy has in another place");
  files.set("Sec/a0.stashsec", await note("a0", "x", { keyId: "k0", dek: CURRENT.dek }));
  eq((await leftOnOldKey(at(), all, OLD, read, { olderKeyIds: ["k0"] })).onOlder.map((i) => i.rel), ["a0.stashsec"], "0.708.1: one still on a key from before the old one");
  // 0.708.2: with the key before the old one, a damaged one is told from a whole one.
  const K0: SecureKey = { keyId: "k0", dek: CURRENT.dek }, broken = await note("b0", "x", K0);
  broken[broken.length - 1] ^= 1;
  files.set("Sec/b0.stashsec", broken);
  const r0 = await leftOnOldKey(at(), all, { ...OLD, previous: [K0] }, read, { olderKeyIds: ["k0"] });
  eq([r0.pending, r0.onOlder.map((i) => i.rel), r0.damaged.map((i) => i.rel).sort()], [false, ["a0.stashsec"], ["b0.stashsec", "hurt.stashsec"]], "0.708.2: damaged under an older key: listed as damaged");
  const seen: number[] = [];
  const eio = await leftOnOldKey(at(), all, OLD, async (p) => { if (p === "Sec/new.stashsec") throw new Error("EIO: i/o error, read"); return read(p); }, { onProgress: (n) => seen.push(n) });
  assert(eio.unreadable.some((i) => i.rel === "new.stashsec") && eio.damaged.length === 1, "0.708.2: one file that can't be read is listed and the rest is still looked at");
  let reads = 0;
  await leftOnOldKey(at(), all, OLD, (p) => { reads++; return read(p); }, { shouldStop: () => reads === 2 });
  eq([reads, seen.length], [2, at().length - 1], "0.708.2: Cancel ends it after the file in hand; each file counts as progress");
  files.set("Sec/todo.stashsec", await note("todo", "still on the old key"));
  eq((await leftOnOldKey(at(), new Set(["done.stashsec"]), OLD, read)).pending, true, "a file still on the old key without a copy: not finished");
  eq((await leftOnOldKey(at(), new Set(["todo.stashsec"]), OLD, read)).pending, false, "with a copy, it's in the old copy");
}

// ---- 0.708.1: replaced again before the first Replace key was finished ----
// The real runRekey: A to B stops partway, then B to C finishes.
{
  const key = (keyId: string): SecureKey => ({ keyId, dek: crypto.getRandomValues(new Uint8Array(32)) });
  const A = key("kA"), B = key("kB"), C = key("kC"), m = new Map<string, Uint8Array>();
  const deps = {
    read: async (p: string) => m.get(p) ?? null, exists: async (p: string) => m.has(p), keep: async (p: string, b: Uint8Array) => { m.set(p, b); },
    replace: async (p: string, b: Uint8Array) => { m.set(p, b); }, place: async () => "failed" as const,
  } satisfies RekeyDeps;
  for (const i of ["n1", "n2", "n3", "n4", "n5", "purged"]) m.set(`S/${i}.stashsec`, await note(i, i, A));
  const at = (d: string): RekeyItem[] => itemsOf(m, d);
  let n = 0;
  await runRekey("S", at("S"), { ...B, previous: [A] }, deps, new RekeyWaits(), { shouldStop: () => n++ >= 2 });
  await runRekey("S", at("S"), { ...C, previous: [B, A] }, deps, new RekeyWaits());
  m.delete("S/purged.stashsec");
  const b = oldCopyTargets(at("S/_old-key/kB")), older = [{ keyId: "kA", items: at("S/_old-key/kA") }];
  eq([b.length, older[0].items.length], [2, 6], "the copy in between got 2, the older one has them all");
  const e = onOlderKeys(b, older, at("S"), []);
  eq([e.part, e.gone, e.in, isPart(e)], [{ notes: 3, files: 0 }, { notes: 1, files: 0 }, [{ keyId: "kA", count: 3 }], true], "3 are in the folder and only in the older copy; one isn't in the folder now");
  const words = elsewhereWords(e, [{ when: "Dec 1", hasKey: true }]).join(" ");
  assert(/^3 notes that are in the folder now aren't in this copy\. An older copy \(Dec 1\) has them, and opens with the password or recovery key from before/.test(words), "says so, and what opens the rest");
  assert(/1 note is only in an older copy/.test(words) && !/—/.test(words), "and the one that's gone apart");
  eq(absentFromCopy([{ id: "n5", title: "N5", created: "2026-01-01" }], b, "2026-12-10", e.names), [], "those aren't called missing as well");
  const shut = elsewhereWords(e, [{ when: null, hasKey: false }])[0];
  assert(/no password opens it/.test(shut) && !/opens with/.test(shut), "an older copy without a key file: not said to open with a password");
  // 0.708.2: a complete copy, and a note an offline device brought in after it.
  m.set("S/late.stashsec", await note("late", "late", A));
  await runRekey("S", at("S"), { ...C, previous: [B, A] }, deps, new RekeyWaits());
  const late = elsewhereWords(onOlderKeys([...b, ...oldCopyTargets(older[0].items)], [{ keyId: "kA", items: at("S/_old-key/kA") }], at("S"), []), [{ when: "Dec 1", hasKey: true }]);
  assert(late.length === 1 && late[0].startsWith("1 note that is in the folder now isn't in this copy. An older copy (Dec 1) has it") && !/because|only part/.test(late[0]), "0.708.2: where it is, with no reason that could be untrue");
  // 0.708.2: Z to A finished, A to B stopped: both copies have n3, the newest is named.
  const z = [{ keyId: "kZ", items: at("S/_old-key/kA").filter((i) => i.rel !== "n4.stashsec" && i.rel !== "late.stashsec") }];
  eq(onOlderKeys(b, [...z, ...older], at("S"), []).in, [{ keyId: "kA", count: 3 }], "0.708.2: each file counts for the newest older copy that has it");
  const split = onOlderKeys(b, [{ keyId: "kZ", items: older[0].items }, { keyId: "kA", items: older[0].items.filter((i) => i.rel === "n4.stashsec") }], at("S"), []);
  eq(split.in, [{ keyId: "kA", count: 1 }, { keyId: "kZ", count: 2 }], "newest first, the rest for the one before");
  assert(/An older copy \(Dec 1\) has 1 of them.*An older copy \(Jan 1\) has 2 of them, but it has no key file/.test(elsewhereWords(split, [{ when: "Dec 1", hasKey: true }, { when: "Jan 1", hasKey: false }])[0]), "each copy with how many it has");
  const whole = onOlderKeys(oldCopyTargets(older[0].items), [], at("S"), []);
  eq([isPart(whole), elsewhereWords(whole, [])], [false, []], "a copy that holds everything says nothing");
  const inside = onOlderKeys(b, [], at("S"), at("S").filter((i) => i.rel === "n5.stashsec"));
  assert(inside.inFolder === 1 && /It's still encrypted with an older key in the folder itself/.test(elsewhereWords(inside, [])[0]), "one still on the older key in the folder itself");
}

// ---- the key file ----
{
  const slot = (id: string, more: object = {}) => ({ id, label: id, wrapped: `w-${id}`, createdAt: "x", ...more });
  const old = {
    v: 1, keyId: "k1", folderPath: "Sec", createdAt: "then", rev: 9, line: [1, 9], sig: "s", proof: "p", replaces: ["k0"], previousKeys: [{ keyId: "k0", wrapped: "z" }],
    slots: [slot("pw"), slot("rk", { recovery: true, recoveryKey: true }), slot("gone", { label: "[deprecated] x" })],
  } as unknown as StashKey;
  const k = copiedKeyFile(old, { keyId: "kn", folder: "Sec (old copy)", now: "now", only: null });
  eq(k, { v: 1, keyId: "kn", folderPath: "Sec (old copy)", slots: [old.slots[0], old.slots[1]], createdAt: "now" }, "a new id, the live locks, and nothing about the keys before or after it");
  const one = copiedKeyFile(old, { keyId: "kn", folder: "x", now: "now", only: "rk" });
  eq([one.slots.length, one.slots[0].wrapped, one.slots[0].recovery], [1, "w-rk", undefined], "a key file that doesn't match its signature: only the lock that was opened");
  eq((old.slots[1] as { recovery?: boolean }).recovery, true, "the old key file's own lock isn't changed");
  let threw = false;
  try { copiedKeyFile(old, { keyId: "kn", folder: "x", now: "now", only: "nope" }); } catch { threw = true; }
  assert(threw, "never a key file without a lock");
  const after = { ...old, keyId: "k2", createdAt: "2026-12-10", replaces: ["k0", "k1"] } as StashKey;
  eq([replacedOn("k1", [old, after]), replacedOn("k0", [old, after]), replacedOn("k2", [old, after])], ["2026-12-10", "then", null], "when a key was replaced: the key right after it says");
}

// ---- names and words ----
{
  eq(oldCopyFolderName("Sec", new Set()), "Sec (old copy)", "the first name");
  eq(oldCopyFolderName("Sec", new Set(["sec (old copy)", "sec (old copy 2)"])), "Sec (old copy 3)", "taken in any letter case: the next number");
  assert(isOldCopyStaging(`A/${oldCopyStagingName("abc")}`) && oldCopyStagingName("abc").startsWith("."), "built in a hidden folder that's known by its name");
  assert(!isOldCopyStaging("A/Sec (old copy)") && !isOldCopyStaging(`A/${oldCopyStagingName("abc")}/x`), "and nothing else is");
  const c = countTargets(oldCopyTargets(["a.stashsec", "a~2.stashsec", "_trash/b.stashsec", "_attachments/x.stashatt"].map((rel) => ({ path: rel, rel, kind: rel.endsWith("att") ? "file" as const : "note" as const }))));
  eq(c, { notes: 1, files: 1, trashed: 1 }, "two versions of a note are one note");
  eq(oldCopyCountWords(c), "1 note, 1 attached file and 1 in Deleted notes", "counts in words");
  eq(oldCopyCountWords({ notes: 3, files: 0, trashed: 0 }), "3 notes", "only what there is");
  const w = oldCopyConfirmWords("Sec", "Sec (old copy)", c, "Dec 10", { elsewhere: [], unchecked: null });
  assert(!/can't check/.test(w), "nothing in doubt, nothing said");
  const doubt = (u: "locked" | "opening" | "no date"): string => oldCopyConfirmWords("Sec", "T", c, null, { elsewhere: ["PART"], unchecked: u });
  assert(/can't check.*“Sec” is locked.*unlock the folder/.test(doubt("locked")) && /PART/.test(doubt("locked")), "0.708.1: locked: says it can't check, and how to");
  assert(/can't check.*no key file says when/.test(doubt("no date")) && !/unlock/.test(doubt("no date")), "0.708.1: no date: says that");
  assert(/can't check.*still opening.*wait until the folder is open/.test(doubt("opening")), "0.708.2: still opening: says that");
  eq([whyUnchecked("d", { isOpen: true }), whyUnchecked("d", { isOpen: false }), whyUnchecked("d", null), whyUnchecked(null, { isOpen: true })], [null, "opening", "locked", "no date"], "0.708.2: only an open folder counts as checked");
  assert(uncheckedWords(null, "Sec") === "" && /couldn't check.*locked/.test(uncheckedWords("locked", "Sec")), "0.708.1: and in the result");
  assert(/as they were when the key was replaced \(Dec 10\)/.test(w) && /after that isn't in it/.test(w) && /stay as they are/.test(w), "says what it is before it runs");
  assert(!/—/.test(w), "no em dashes");
}
