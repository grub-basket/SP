/* A locked note's version history goes into the locked file and leaves the disk
 * (0.653.46, phase 2 review (p) round 5 H1). Real lock / unlock / encrypted trash
 * and the real history store, on the in-memory vault. */
import { fakeApp } from "./fake-app";
import { deleteEncryptSubtree, lockSubtree, restoreDeleted, unlockBundle } from "../../src/encryption-ops";
import { NoteHistoryStore } from "../../src/note-history";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
(globalThis as any).window ??= globalThis;
const K = crypto.getRandomValues(new Uint8Array(32));

function world() {
  const w = fakeApp(), app = w.app as any;
  w.putText("Team/top-aaaaaa.md", "---\nid: aaaaaa\nparent: __root__\n---\ncode 4417 now");
  w.putText("Team/sub-bbbbbb.md", "---\nid: bbbbbb\nparent: aaaaaa\n---\nchild");
  const get = app.vault.getAbstractFileByPath;
  app.vault.getAbstractFileByPath = (p: string) => { const f = get(p); if (p === "Team" && f) f.children = [...w.files.keys()].filter((x) => /^Team\/[^/]+$/.test(x)).map((x) => get(x)); return f; };
  app.metadataCache.getFileCache = (f: any) => w.files.has(f.path) ? { frontmatter: f.path.endsWith(".md") ? w.fm(f.path) : undefined } : null;
  const h = new NoteHistoryStore(app, () => 40);
  const leak = () => [...w.files.keys()].filter((p) => /code 4417|child was/.test(w.text(p) ?? ""));
  const put = (f: string, i: string, r: string) => h.putBack(f, i, r);
  return { w, app, h, leak, put };
}
const L = "Team/.stashpad/history/aaaaaa.jsonl", P = "Team/.stashpad/history/_trashed/aaaaaa.jsonl";

const run = async (): Promise<void> => {
  for (const split of [false, true]) {
    const { w, app, h, leak, put } = world(), tag = split ? "split" : "one file";
    await h.capture("Team", "aaaaaa", "code 4417 old", null);
    await h.trashHistory("Team", "aaaaaa");                      // an older, parked copy
    await h.capture("Team", "aaaaaa", "code 4417 now", null);
    await h.capture("Team", "bbbbbb", "child was here", null);
    const r = await lockSubtree(app, "Team", "aaaaaa" as any, K, null, false, undefined, [], { split, history: h });
    __eq([r.unpurged, leak()], [[], []], `${tag}: nothing readable is left`);
    await h.trashHistory("Team", "aaaaaa");
    __eq(leak(), [], `${tag}: nor after the delete handler`);
    const u = await unlockBundle(app, r.blobPath, K, new Set(), undefined, undefined, { putHistory: put });
    __eq([u.notesWritten, (await h.read("Team", "aaaaaa")).map((e) => e.b), (await h.read("Team", "bbbbbb")).map((e) => e.b)], [2, ["code 4417 old", "code 4417 now"], ["child was here"]], `${tag}: unlocking brings every version back`);
    __eq(w.files.has(L) && !w.files.has(P), true, `${tag}: in its usual place`);
  }
  { // the encrypted trash
    const { app, h, leak, put } = world();
    await h.capture("Team", "aaaaaa", "code 4417 old", null);
    const r = await deleteEncryptSubtree(app, "Team", "aaaaaa" as any, K, "2026-12-12T00:00:00Z", false, undefined, "Team/trash", [], h);
    __eq([r.unpurged, leak()], [[], []], "encrypted trash: nothing readable is left");
    __eq([r.away.folder, r.away.ids, r.away.paths, r.away.titles.includes("sub")], ["Team", ["aaaaaa", "bbbbbb"], ["Team/top-aaaaaa.md", "Team/sub-bbbbbb.md"], true], "encrypted trash: what went is handed to the records (0.692.5)");
    await restoreDeleted(app, r.blobPath, K, new Set(), undefined, undefined, put);
    __eq((await h.read("Team", "aaaaaa")).map((e) => e.b), ["code 4417 old"], "restoring brings it back");
  }
  { // another device writes a version while it locks; a late save here
    const { w, app, h } = world();
    await h.capture("Team", "aaaaaa", "code 4417 old", null);
    const take = h.takeForLock.bind(h);
    h.takeForLock = async (f, i) => { const x = await take(f, i); if (i === "aaaaaa") { w.putText(L, w.text(L) + "more\n"); await h.capture(f, i, "late", null); } return x; };
    const r = await lockSubtree(app, "Team", "aaaaaa" as any, K, null, false, undefined, [], { history: h });
    __eq([r.unpurged, w.text(L)!.endsWith("more\n")], [[L], true], "changed meanwhile: kept and reported, not lost");
    __eq(w.text(L)!.includes("late"), false, "no version is written while it locks");
    await h.capture("Team", "aaaaaa", "after", null);
    __eq(w.text(L)!.includes("after"), true, "and the store works again afterwards");
  }
  { // 0.660.2: the note list is corrected even if the file is busy for a moment
    const { w, app, h } = world();
    await h.capture("Team", "aaaaaa", "code 4417 old", null);
    h.removeLocked = async (_f, i) => (i === "aaaaaa" ? [L] : []);
    const write = app.vault.adapter.write; let busy = 2, tries = 0;
    app.vault.adapter.write = async (p: string, t: string) => {
      if (p.endsWith(".stashmeta") && !JSON.parse(t).ids.includes("aaaaaa")) { tries++; if (busy-- > 0) throw new Error("EBUSY"); }
      return write.call(app.vault.adapter, p, t);
    };
    const r = await lockSubtree(app, "Team", "aaaaaa" as any, K, null, false, undefined, [], { history: h });
    const meta = [...w.files.keys()].find((p) => p.endsWith(".stashmeta"))!;
    __eq([r.unpurged, tries, JSON.parse(w.text(meta)!).ids], [[L], 3, ["bbbbbb"]], "a kept note's versions aren't left for the next start to remove");
  }
  { // an unlock that fails leaves no plain history behind, and loses nothing
    const { app, h, leak, put } = world();
    await h.capture("Team", "aaaaaa", "code 4417 old", null);
    const r = await lockSubtree(app, "Team", "aaaaaa" as any, K, null, false, undefined, [], { history: h });
    let threw = 0;
    try { await unlockBundle(app, r.blobPath, K, new Set(), undefined, undefined, { putHistory: async (f, i, t) => { await put(f, i, t); throw new Error("full"); } }); } catch { threw++; }
    try { await unlockBundle(app, r.blobPath, K, new Set()); } catch { threw++; }
    __eq([threw, leak().filter((p) => p.endsWith(".md"))], [2, []], "refused, the notes are still locked");
    await unlockBundle(app, r.blobPath, K, new Set(), undefined, undefined, { putHistory: put });
    __eq((await h.read("Team", "aaaaaa")).map((e) => e.b), ["code 4417 old"], "a second try has it all");
  }
};
await run();
