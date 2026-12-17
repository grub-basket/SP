/** 0.685.1 (L249): drafts of password-protected folders, encrypted in the settings file. */
import { DraftSealer, lockedDrafts, type DraftKey, type DraftMap } from "../../src/sealed-drafts";
import { mergeDraftsNewest } from "../../src/draft-tombstones";
import { remapDrafts } from "../../src/draft-remap";
import { dedupeDrafts, visibleDrafts } from "../../src/drafts";
import { settingsWithoutFolder } from "../../src/secure-convert";
import type { ComposerDraft } from "../../src/types";
const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const draft = (id: string, folder: string, text: string, more: Partial<ComposerDraft> = {}): ComposerDraft =>
  ({ id, folder, text, created: 1, modified: 5, device: "desk", kind: "new", replyTo: null, origin: null, ...more });
const disk = (m: unknown): DraftMap => JSON.parse(JSON.stringify(m));
/** One device: which folders have a key, and which are open. */
function device(keys: Record<string, [string, number]>, open: string[]) {
  const st = { keys, open: new Set(open), there: new Set(Object.keys(keys)), n: 0 };
  const keyFor = (f: string): DraftKey => {
    const k = st.keys[f]; if (!k) return { state: "none" };
    return st.open.has(f) ? { state: "open", keyId: k[0], dek: new Uint8Array(32).fill(k[1]) } : { state: "closed", keyId: k[0] };
  };
  return { st, s: new DraftSealer(keyFor, (id) => { const f = [...st.open].find((x) => st.keys[x]?.[0] === id); return f ? new Uint8Array(32).fill(st.keys[f][1]) : null; }) };
}
const edit = draft("e", "P", "new words", { kind: "edit", edit: { id: "n1", path: "P/Secret title.md", title: "Secret title", openMd: "old words" }, replyTo: { id: "n2", title: "Reply title", path: "P/Reply title.md" }, origin: { id: "n3", title: "Origin title" } });
const all: DraftMap = { a: draft("a", "P", "private words"), b: draft("b", "Open", "public words"), e: edit };

const A = device({ P: ["k1", 7] }, ["P"]);
const file = disk(await A.s.seal(all));
{
  const raw = JSON.stringify(file);
  assert(!/private words|new words|old words|Secret title|Reply title|Origin title/.test(raw), "nothing readable of the protected folder's drafts is written");
  assert(raw.includes("public words"), "other folders' drafts stay as they are");
  eq(all.a.text, "private words", "what's in memory stays readable");
  eq(JSON.stringify(await A.s.seal(all)), JSON.stringify(file), "an unchanged draft is written the same way again");
  const B = device({ P: ["k1", 7] }, ["P"]), back = await B.s.open(file);
  const flat = (d: ComposerDraft): unknown => Object.entries(d).sort(([x], [y]) => x < y ? -1 : 1);
  eq([back.a, back.b, back.e].map(flat), [all.a, all.b, edit].map(flat), "they come back whole");
  eq(JSON.stringify(await B.s.seal(back)), JSON.stringify(file), "and opening changes nothing in the file");
  back.a = { ...back.a, text: "more", modified: 6 };
  assert(JSON.stringify(await B.s.seal(back)) !== JSON.stringify(file), "a change does");
}
{
  const C = device({ P: ["k1", 7] }, []), held = await C.s.open(file);
  eq([held === file, held.a.text], [true, ""], "without the password they stay locked");
  eq([visibleDrafts(held).map((d) => d.id), lockedDrafts(held).get("P")?.length], [["b"], 2], "they're counted apart from the readable ones");
  eq(dedupeDrafts([held.a, { ...held.a, id: "z" }]).length, 0, "and never taken for copies of each other");
  eq((settingsWithoutFolder({ composerDrafts: held }, "P")?.composerDrafts as DraftMap | undefined)?.a ?? held.a, held.a, "a folder turning secure doesn't drop them");
  // Renamed while locked.
  const moved = remapDrafts({ drafts: held }, (p) => p === "P" ? "Q" : null)!.drafts;
  C.st.keys.Q = ["k1", 7]; C.st.open.add("Q");
  const o = await C.s.open(moved);
  eq([o.a.text, o.e.folder, o.e.edit?.path, o.e.replyTo?.path], ["private words", "Q", "Q/Secret title.md", "Q/Reply title.md"], "a rename while locked is followed inside");
  const W = device({ P: ["k1", 8] }, ["P"]); eq((await W.s.open(file)).a.text, "", "a wrong key opens nothing");
  const swapped = { b2: { ...file.a, id: "b2" } }; eq((await A.s.open(swapped)).b2.text, "", "nor does text put under another draft");
}
{
  // A phone without the password has the same draft in readable form.
  const P = device({ P: ["k1", 7] }, []), mine: DraftMap = { a: draft("a", "P", "private words") };
  eq(await P.s.seal(mine), mine, "nothing to encrypt with: kept readable, not lost");
  const merged = mergeDraftsNewest(P.s.settle(mine, file), file);
  eq(merged.a.text, "private words", "it stays readable here");
  assert(!!P.s.formOf(merged)!.a.sealed, "and the file keeps the encrypted one");
  // The other way round.
  const L = device({ P: ["k1", 7] }, []), theirs = disk(mine), m2 = mergeDraftsNewest(L.s.settle({ a: file.a }, theirs), theirs);
  eq([m2.a.text, !!L.s.formOf(m2)!.a.sealed], ["private words", true], "a readable copy from another device is used, and not written back readable");
}
{
  // Encryption removed, or the folder deleted.
  const D = device({ P: ["k1", 7] }, ["P"]), m = await D.s.open(file);
  delete D.st.keys.P;
  assert(!!D.s.formOf(m)!.a.sealed, "the folder deleted, or a new one with its name: still encrypted");
  eq(D.s.formOf(D.s.release(m, new Set(["k1"]), new Map()))!.a.text, "private words", "encryption removed: readable again in the file");
  // A new key for the folder.
  D.st.there.add("P"); D.st.keys.P = ["k2", 9];
  eq((await D.s.seal(m))!.a.sealed?.keyId, "k2", "a new key: encrypted with that one");
}
{
  // 0.685.3: encrypted, then the folder locked, then renamed (the draft becomes a new object).
  const R = device({ P: ["k1", 7] }, ["P"]), live: DraftMap = { a: draft("a", "P", "private words"), e: edit };
  await R.s.seal(live); R.st.open.delete("P"); R.st.keys.Q = ["k1", 7]; R.st.there.add("Q");
  const moved = remapDrafts({ drafts: live }, (p) => p === "P" ? "Q" : p.startsWith("P/") ? `Q${p.slice(1)}` : null)!.drafts;
  const out = await R.s.seal(moved), raw = JSON.stringify(out);
  assert(!/private words|new words|Secret title/.test(raw), "renamed while locked: still encrypted in the file");
  eq([out!.a.folder, out!.a.modified], ["Q", 6], "under the new folder, as the newer version");
  eq(JSON.stringify(await R.s.seal(moved)), raw, "and the same the next time");
  R.st.open.add("Q");
  const N = device({ Q: ["k1", 7] }, ["Q"]), o = await N.s.open(disk(out));
  eq([o.a.text, o.e.edit?.path], ["private words", "Q/Secret title.md"], "it opens again");
  R.st.open.delete("Q");
  eq((await R.s.seal({ a: { ...moved.a, text: "typed while locked" } }))!.a.text, "typed while locked", "other words never go out as the old ones");
}
{
  // 0.685.3: an older copy (a backup) doesn't change what's known of the live drafts.
  const R = device({ P: ["k1", 7] }, ["P"]), live = { a: draft("a", "P", "now", { modified: 9 }) };
  await R.s.seal(live);
  assert(!!(await R.s.seal({ a: draft("a", "P", "before") }, { copy: true }))!.a.sealed, "a backup's older version is encrypted too");
  R.st.open.delete("P");
  assert(!!R.s.formOf({ a: { ...live.a, modified: 10 } })!.a.sealed, "the live one still has its form");
}
{
  // 0.685.3: encryption removed on A while B still has the key.
  for (const b of ["open", "locked"]) {
    const A2 = device({ P: ["k1", 7] }, ["P"]), B2 = device({ P: ["k1", 7] }, ["P"]);
    let a = await A2.s.open(file); const bMap = await B2.s.open(file);
    if (b === "locked") B2.st.open.delete("P");
    delete A2.st.keys.P; a = A2.s.release(a, new Set(["k1"]), new Map([["P", "k1"]]));
    const fromA = disk(await A2.s.seal(a));
    eq([fromA.a.text, fromA.b.modified], ["private words", 5], `${b}: A writes it readable, others untouched`);
    const merged = mergeDraftsNewest(B2.s.settle(bMap, fromA), await B2.s.open(fromA)), fromB = disk(await B2.s.seal(merged));
    eq([fromB.a.text, fromB.a.sealed], ["private words", undefined], `${b}: B doesn't encrypt it with the erased key again`);
  }
  const K = device({ P: ["k2", 9] }, ["P"]);
  eq((await K.s.seal({ a: { ...draft("a", "P", "x"), readable: "k1" } }))!.a.sealed?.keyId, "k2", "a new key encrypts it again");
  const F = device({ P: ["k1", 7] }, ["P"]), forged = await F.s.open({ a: { ...file.a, readable: "k1" } });
  assert(!!(await F.s.seal(forged))!.a.sealed, "the mark put on an encrypted draft is ignored");
}
{
  // 0.685.4: locked drafts of a subfolder that used its parent's key, after it moved.
  const M = device({ P: ["k1", 7], Q: ["k2", 9] }, ["Q"]);
  const atRoot = { a: { ...file.a, folder: "sub" } }, inQ = { a: { ...file.a, folder: "Q" } };
  eq([(await M.s.open(atRoot)).a.text, (await M.s.open(inQ)).a.text], ["", ""], "the old parent locked: still locked");
  M.st.open.add("P");
  const r1 = await M.s.open(atRoot), r2 = await M.s.open(inQ);
  eq([r1.a.text, r2.a.text], ["private words", "private words"], "the old parent open: they open, wherever the folder is now");
  eq([M.s.formOf(r1)!.a.sealed?.keyId, (await M.s.seal(r2))!.a.sealed?.keyId], ["k1", "k2"], "and stay encrypted, with the new folder's key if it has one");
}
