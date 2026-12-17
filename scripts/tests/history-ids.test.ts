/* 0.691.1 (review lows, T3161): a note's id, which can come from anywhere, never
 * leads outside the history folder. */
(globalThis as any).window ??= globalThis;
import { fakeApp } from "./fake-app";
import { isHistoryId, NoteHistoryStore } from "../../src/note-history";
import { lockSubtree } from "../../src/encryption-ops";
import { VaultVersions, PACKED } from "../../src/vault-versions";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const BAD = ["", ".", "..", "../x", "../../x", "a/../../b", "a/./b", "/abs", "a//b", "a/", "..\\x", "a\\..\\b", ".. /x", "a/.. ./b", " ", "a\nb", "a\u0000b"];
for (const id of BAD) __eq([isHistoryId(id, true), isHistoryId(id, false)], [false, false], `refused: ${JSON.stringify(id)}`);
for (const id of ["abc123", "0123", "kz-note-Imported", "a.b", "..a", "a/b", "mein tag"]) __eq(isHistoryId(id, true), true, `fine: ${id}`);
__eq([isHistoryId("Projects/Plan.md", false), isHistoryId("_trashed/a.md", false), isHistoryId("_trashed/a", true), isHistoryId("_TRASHED./a", true)], [true, true, false, false], "paths of ordinary notes; the parked versions of another note");

const run = async (): Promise<void> => {
  const { VAULT, GONE } = NoteHistoryStore;
  for (const id of ["../../../x", "..", "_trashed/aaaaaa"]) {
    const w = fakeApp(), h = new NoteHistoryStore(w.app as any, () => 40);
    w.putText("Team/top-aaaaaa.md", "x");
    for (const p of ["x.jsonl", "Team/x.jsonl", "Team/.stashpad/history/x.jsonl", "Team/.stashpad/x.jsonl", "Team/.stashpad/history/_trashed/aaaaaa.jsonl"]) w.putText(p, "{\"t\":1,\"b\":\"other\"}\n");
    const before = JSON.stringify([...w.files.keys()].sort().map((p) => [p, w.text(p)]));
    await h.capture("Team", id, "secret", null);
    await h.trashHistory("Team", id); await h.restoreHistory("Team", id); await h.clear("Team", id); await h.purge("Team", id);
    __eq([await h.read("Team", id), await h.raw("Team", id), await h.forget("Team", id), await h.lastSaved("Team", id)], [[], null, true, null], `${id}: has no versions`);
    __eq([await h.takeForLock("Team", id), await h.removeLocked("Team", id)], [null, []], `${id}: a lock goes on without`); h.endLock("Team", id);
    await h.moveTo("Team", "Team/sub", id); await h.moveTo("Team", VAULT, id, false, "P/a.md");
    const threw = await h.putBack("Team", id, "{\"t\":2,\"b\":\"evil\"}\n").then(() => false, () => true);
    __eq(threw, true, `${id}: putting back says no`);
    __eq(JSON.stringify([...w.files.keys()].sort().map((p) => [p, w.text(p)])), before, `${id}: nothing written, changed or removed anywhere`);
  }
  { // an ordinary note going to a Stashpad, where its id can't be used: its versions stay
    const w = fakeApp(), h = new NoteHistoryStore(w.app as any, () => 40);
    w.putText("P/a.md", "x"); await h.capture(VAULT, "P/a.md", "one", null);
    __eq([await h.moveTo(VAULT, "Team", "P/a.md", false, "../../x"), (await h.read(VAULT, "P/a.md")).length], [false, 1], "said, and still there");
    await h.putBack(GONE, "../x", "{}").catch(() => { /* refused */ });
    __eq([...w.files.keys()].some((p) => p.endsWith("/x.jsonl")), false, "nor among the deleted ones");
  }
  { // Lock still works for a note with such an id
    const w = fakeApp(), app = w.app as any;
    w.putText("Team/top-aaaaaa.md", "---\nid: aaaaaa\nparent: __root__\n---\ntop");
    w.putText("Team/odd.md", "---\nid: ../../x\nparent: aaaaaa\n---\nodd");
    app.metadataCache.getFileCache = (f: any) => w.files.has(f.path) ? { frontmatter: w.fm(f.path) } : null;
    const get = app.vault.getAbstractFileByPath;
    app.vault.getAbstractFileByPath = (p: string) => { const f = get(p); if (p === "Team" && f) f.children = [...w.files.keys()].filter((x) => /^Team\/[^/]+$/.test(x)).map((x) => get(x)); return f; };
    const r = await lockSubtree(app, "Team", "aaaaaa" as any, crypto.getRandomValues(new Uint8Array(32)), null, false, undefined, [], { history: new NoteHistoryStore(app, () => 40) });
    __eq([r.noteCount, r.unpurged], [2, []], "locked, with the note under it");
  }
  { // what an encrypted folder brought along (vault-versions.ts) lands by its path only
    const w = fakeApp(), h = new NoteHistoryStore(w.app as any, () => 40);
    h.vaultDir = ".stashpad/history";
    const v: any = Object.create(VaultVersions.prototype);
    Object.assign(v, { host: { app: w.app, store: () => h }, ready: Promise.resolve(), isHeld: () => false, note() { /* none */ } });
    Object.defineProperty(v, "store", { value: h });
    w.putText(`Box/${PACKED}/a.md.jsonl`, "{\"t\":1,\"b\":\"a\"}\n");
    const list = (w.app as any).vault.adapter.list.bind((w.app as any).vault.adapter);
    (w.app as any).vault.adapter.list = async (d: string) => { const l = await list(d); if (d === `Box/${PACKED}`) l.files.push(`Box/${PACKED}/../../../up.md.jsonl`); return l; };
    (w.app as any).vault.adapter.rmdir = async () => { throw new Error("must stay: one couldn't be brought back"); };
    __eq([await v.unpackFrom("Box"), [...w.files.keys()].filter((p) => /history/.test(p))], [1, [".stashpad/history/Box/a.md.jsonl"]], "the note's versions, and nothing above them");
  }
};
await run();
export {};
