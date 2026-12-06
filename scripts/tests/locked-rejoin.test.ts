// Run via `node scripts/tests/run.mjs`.
// 0.642.0 (D, group 2): notes "Unlock what's here" restored without their
// parent, recorded in the sealed remainder and moved back under the parent
// when it's unlocked (src/locked-rejoin.ts), plus the remainder index fields
// (src/locked-group.ts) and the attachments an unread note may own
// (holdBackSet's holdUnclaimed).
import {
  heldBackParents, splitRejoin, isRejoinId, sameInstant, pickRejoinTarget, rejoinWouldCycle, cleanRejoin,
  type RejoinCandidate,
} from "../../src/locked-rejoin";
import { sealGroup, openGroupIndex, sealRemainderIndex, holdBackSet, groupIdOf } from "../../src/locked-group";
import { encryptWithKey } from "../../src/stash-crypto";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;
const enc = new TextEncoder();
const K = crypto.getRandomValues(new Uint8Array(32));

// ---- heldBackParents ----
{
  // R (root, unread) → C (read) → D (read); E (read) under R too.
  const restored = [{ id: "c", parent: "r" }, { id: "d", parent: "c" }, { id: "e", parent: "r" }];
  eq(heldBackParents(restored, ["r"]), [{ child: "c", parent: "r" }, { child: "e", parent: "r" }], "the root's read children wait for it; a grandchild under a restored note doesn't");
  eq(heldBackParents(restored, []), [], "no root ids: nothing is paired (the root can't be told apart)");
  eq(heldBackParents(restored, ["not-here"]), [{ child: "c", parent: "r" }, { child: "e", parent: "r" }], "root ids that aren't restored still mark the package as naming its root");
  // The root itself restored: its parent is outside the group, never paired.
  eq(heldBackParents([{ id: "r", parent: "outside" }, { id: "c", parent: "r" }], ["r"]), [], "a restored root and its children: nothing waits");
  // A middle note held back: its read child waits for it, the root doesn't.
  eq(heldBackParents([{ id: "r", parent: "x" }, { id: "d", parent: "m" }], ["r"]), [{ child: "d", parent: "m" }], "a held-back middle note's child waits");
  eq(heldBackParents([{ id: "c", parent: "__root__" }, { id: "d", parent: null }], ["r"]), [], "top-level notes don't wait");
  eq(heldBackParents([{ id: "c", parent: "r" }, { id: "c", parent: "r" }], ["r"]), [{ child: "c", parent: "r" }], "a duplicated id is paired once");
  eq(heldBackParents([{ id: "c", parent: "r" }], [123, "r"]), [{ child: "c", parent: "r" }], "numeric root ids are read as strings");
  // Blind review: a put-back remainder. A (root) came back on the first
  // unlock; D (its child) reads now, B (another child) still doesn't. D isn't
  // waiting: A is already in the folder.
  eq(heldBackParents([{ id: "d", parent: "a" }], ["a"], new Set(["a", "x"])), [], "remainder: a child of a note an earlier unlock restored doesn't wait");
  eq(heldBackParents([{ id: "d", parent: "a" }, { id: "f", parent: "b" }], ["a"], new Set(["a"])), [{ child: "f", parent: "b" }], "remainder: a child of a still-unread note still waits");
}

// ---- splitRejoin ----
{
  const pairs = [{ child: "c", parent: "r", at: "2026-12-05T10:00:00.000Z" }, { child: "d", parent: "m", at: "2026-12-05T10:00:00.000Z" }];
  const s = splitRejoin(pairs, new Set(["r"]));
  eq(s.now.map((p) => p.child), ["c"], "the parent restored now: resolved now");
  eq(s.later.map((p) => p.child), ["d"], "the parent still held back: carried");
}

// ---- isRejoinId / sameInstant ----
{
  assert(isRejoinId("k7m3pq", "k7m3pq"), "its own id");
  assert(isRejoinId("k7m3pq-x7k2-Imported", "k7m3pq"), "the clash rename");
  assert(!isRejoinId("k7m3pqz-x7k2-Imported", "k7m3pq"), "a longer id that starts the same is another note");
  assert(!isRejoinId("k7m3pq-x7k-Imported", "k7m3pq") && !isRejoinId("k7m3pq-x7k2-imported", "k7m3pq") && !isRejoinId("k7m3pq-x7k2", "k7m3pq"), "only the exact rename shape");
  assert(sameInstant("2026-12-05T10:00:00.000Z", new Date("2026-12-05T10:00:00.000Z")), "a Date and its ISO string");
  assert(sameInstant("2026-12-05T10:00:00.000Z", "2026-12-05T10:00:00Z"), "two spellings of one instant");
  assert(!sameInstant("2026-12-05T10:00:00.000Z", "2026-12-05T10:00:00.001Z"), "a millisecond apart");
  assert(!sameInstant("garbage", "garbage") && !sameInstant(undefined, undefined), "nothing parseable is never the same");
}

// ---- pickRejoinTarget ----
{
  const at = "2026-12-05T10:00:00.000Z";
  const pair = { child: "c", parent: "r", at };
  const cand = (o: Partial<RejoinCandidate>): RejoinCandidate => ({ path: "F/c.md", id: "c", parent: "__root__", importDate: at, ...o });
  eq(pickRejoinTarget([cand({})], pair)?.path, "F/c.md", "the one note, at the top, with that date");
  eq(pickRejoinTarget([cand({ parent: null })], pair)?.path, "F/c.md", "no parent counts as the top");
  eq(pickRejoinTarget([cand({ id: "c-ab12-Imported", path: "F/c2.md" })], pair)?.path, "F/c2.md", "renamed on a clash: still found");
  eq(pickRejoinTarget([cand({ importDate: "2026-12-06T10:00:00.000Z" })], pair), null, "another import's note with that id: left alone");
  eq(pickRejoinTarget([cand({ parent: "elsewhere" })], pair), null, "moved since: left where the person put it");
  eq(pickRejoinTarget([cand({}), cand({ id: "c-zz99-Imported", path: "F/c3.md" })], pair), null, "two candidates: nothing is guessed");
  eq(pickRejoinTarget([cand({ id: "other" })], pair), null, "no candidate");
  eq(pickRejoinTarget([cand({ importDate: new Date(at) })], pair)?.path, "F/c.md", "a date the YAML parser turned into a Date");
}

// ---- rejoinWouldCycle ----
{
  const up = (m: Record<string, string | null>) => (id: string) => m[id];
  assert(!rejoinWouldCycle(up({ r: "x", x: "__root__" }), "c", "r"), "a parent under the top: fine");
  assert(rejoinWouldCycle(up({ r: "x", x: "c", c: "__root__" }), "c", "r"), "the parent sits under the child: refused");
  assert(rejoinWouldCycle(up({ r: "x", x: "y", y: "x" }), "c", "r"), "a loop already there: refused");
  assert(rejoinWouldCycle(up({}), "c", "c"), "a note under itself: refused");
  assert(!rejoinWouldCycle(up({}), "c", "r"), "a parent not found further up: fine");
}

// ---- cleanRejoin ----
{
  const at = "2026-12-05T10:00:00.000Z";
  eq(cleanRejoin("nope"), [], "not a list");
  eq(cleanRejoin([{ child: "c", parent: "r", at }, { child: "", parent: "r", at }, { child: "c", parent: "__root__", at }, { child: "c", parent: "r", at: "never" }, null, 5, { child: "c", parent: 7, at }]),
    [{ child: "c", parent: "r", at }], "only well-formed pairs are kept");
  eq(cleanRejoin([{ child: "c", parent: "r", at, extra: "x" }]), [{ child: "c", parent: "r", at }], "extra fields are dropped");
}

// ---- the remainder index carries the flag and the pairs; a bad field is dropped ----
{
  const entries = {
    "manifest.json": enc.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r"] })),
    "notes/r.md": enc.encode("---\nid: r\nparent: __root__\n---\nRoot"),
    "notes/c.md": enc.encode("---\nid: c\nparent: r\n---\nChild"),
  };
  const g = await sealGroup(entries, K);
  const full = await openGroupIndex(g.index, K);
  assert(full.remainder === undefined && full.rejoin === undefined, "a group as locked has neither field");
  const at = "2026-12-05T10:00:00.000Z";
  const rem = await openGroupIndex(await sealRemainderIndex(full, ["notes/r.md"], K, [{ child: "c", parent: "r", at }]), K);
  eq(rem.remainder, true, "the remainder is marked");
  eq(rem.rejoin, [{ child: "c", parent: "r", at }], "and carries the pair");
  const none = await openGroupIndex(await sealRemainderIndex(full, ["notes/r.md"], K), K);
  assert(none.remainder === true && none.rejoin === undefined, "no pairs: no field");
  // Hand-sealed with junk in the new fields: the group still opens; junk dropped.
  const id = groupIdOf(g.index)!;
  const prefix = g.index.slice(0, 8 + 2 + id.length);
  const junk = { v: 1, groupId: id, entries: full.entries, remainder: "yes", rejoin: [{ child: "c", parent: "r", at }, { child: 1 }] };
  const sealed = new Uint8Array([...prefix, ...(await encryptWithKey(enc.encode(JSON.stringify(junk)), K, prefix))]);
  const opened = await openGroupIndex(sealed, K);
  assert(opened.remainder === undefined, "a remainder flag that isn't `true` is dropped");
  eq(opened.rejoin, [{ child: "c", parent: "r", at }], "a malformed pair is dropped, the good one kept");
  eq(opened.entries.length, full.entries.length, "the entries are untouched");
}

// ---- holdBackSet's holdUnclaimed: an unread note's attachments ----
{
  const man = enc.encode(JSON.stringify({ stashSchema: 1, attachmentCompanions: [{ i: 0, attName: "own.png", name: "own.png.edtz" }] }));
  const read = { "manifest.json": man, "notes/a.md": enc.encode("see ![[shared.png]]"), "notes/c.md": enc.encode("plain") };
  const names = [...Object.keys(read), "notes/u.md", "attachments/shared.png", "attachments/own.png", "companions/0"];
  eq([...holdBackSet(names, man, ["notes/u.md"], read, true)].sort(), ["attachments/own.png", "companions/0", "notes/u.md"],
    "an unread note: the attachment no restored note names (and its companion) stays with it; one a restored note names comes back");
  eq([...holdBackSet(names, man, ["notes/u.md"], read, false)], ["notes/u.md"], "off (a remainder): released");
  eq([...holdBackSet(names, man, ["attachments/shared.png"], read, true)].sort(), ["attachments/shared.png", "notes/a.md"],
    "no unread note: the rule doesn't apply (only the old pairing)");
  // A read note held back (it names an unread attachment) no longer claims
  // the other attachment it names: with a note unread, that one stays too.
  const read2 = { "manifest.json": man, "notes/a.md": enc.encode("![[gone.png]] and ![[mine.png]]") };
  const names2 = [...Object.keys(read2), "notes/u.md", "attachments/gone.png", "attachments/mine.png"];
  eq([...holdBackSet(names2, man, ["notes/u.md", "attachments/gone.png"], read2, true)].sort(),
    ["attachments/gone.png", "attachments/mine.png", "notes/a.md", "notes/u.md"], "a held note's other attachment isn't claimed by it");
}
