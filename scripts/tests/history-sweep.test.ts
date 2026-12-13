/* Versions left behind by a move, or by a lock on another device
 * (src/history-sweep.ts, 0.653.48, phase 2 review (p) round 6 M1 and M2). */
import { fakeApp } from "./fake-app";
import { TFile } from "obsidian";
import { deleteEncryptSubtree, lockSubtree, unlockBundle } from "../../src/encryption-ops";
import { HistorySweep } from "../../src/history-sweep";
import { NoteHistoryStore } from "../../src/note-history";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
(globalThis as any).window ??= globalThis;
const K = crypto.getRandomValues(new Uint8Array(32)), later = (): number => Date.now() + 60_000;
const N = (id: string, parent = "__root__") => `---\nid: ${id}\nparent: ${parent}\n---\nnow`;

function world() {
  const w = fakeApp(), app = w.app as any, get = app.vault.getAbstractFileByPath;
  app.vault.getAbstractFileByPath = (p: string) => { const f = get(p); if (f && !(f instanceof TFile)) f.children = [...w.files.keys()].filter((x) => x.startsWith(`${p}/`) && !x.slice(p.length + 1).includes("/")).map((x) => get(x)); return f; };
  app.metadataCache.getFileCache = (f: any) => w.files.has(f.path) ? { frontmatter: f.path.endsWith(".md") ? w.fm(f.path) : undefined } : null;
  const h = new NoteHistoryStore(app, () => 40), s = new HistorySweep(app, () => h, () => ["Team", "Team/archive"]);
  const old = (): string[] => [...w.files.keys()].filter((p) => p.endsWith(".jsonl"));
  return { w, app, h, s, old };
}
const run = async (): Promise<void> => {
  for (const trash of [false, true]) for (const hide of [false, true]) { // M2: this device is B, the lock was made on A
    const { w, app, h, s, old } = world(), tag = `${trash ? "encrypted trash" : "lock"}${hide ? ", titles hidden" : ""}`;
    w.putText("Team/top-aaaaaa.md", N("aaaaaa")); w.putText("Team/sub-bbbbbb.md", N("bbbbbb", "aaaaaa")); w.putText("Team/other-cccccc.md", N("cccccc"));
    for (const id of ["aaaaaa", "bbbbbb", "cccccc"]) await h.capture("Team", id, `${id} old`, null);
    await h.trashHistory("Team", "bbbbbb");
    if (trash) await deleteEncryptSubtree(app, "Team", "aaaaaa" as any, K, "2026-12-12T00:00:00Z", hide, undefined, "Team/trash", []);
    else await lockSubtree(app, "Team", "aaaaaa" as any, K, null, hide, undefined, [], {});
    w.files.delete("Team/other-cccccc.md"); // an ordinary delete beside it
    for (const n of ["top-aaaaaa", "sub-bbbbbb", "other-cccccc"]) s.noteGone(`Team/${n}.md`);
    await s.run(); __eq(old().length, 3, `${tag}: not at once`);
    await s.run(later()); s.stop();
    __eq(old(), ["Team/.stashpad/history/cccccc.jsonl"], `${tag}: the locked notes' versions go, a deleted note's stay`);
  }
  { // the locked file arrives after the note went; or never
    const { w, app, h, s, old } = world();
    w.putText("Team/top-aaaaaa.md", N("aaaaaa")); await h.capture("Team", "aaaaaa", "old", null);
    const r = await lockSubtree(app, "Team", "aaaaaa" as any, K, null, false, undefined, [], {}), meta = r.blobPath.replace("stashenc", "stashmeta");
    const blob = w.files.get(r.blobPath)!, m = w.files.get(meta)!; w.files.delete(r.blobPath); w.files.delete(meta);
    s.noteGone("Team/top-aaaaaa.md"); await s.run(later()); __eq(old().length, 1, "no locked file: kept");
    w.files.set(meta, m); await s.run(later()); __eq(old().length, 1, "a sidecar alone proves nothing");
    w.files.set(r.blobPath, blob);
    s.cameBack("Team", "aaaaaa"); await s.run(later()); __eq(old().length, 1, "being unlocked here: kept");
    s.noteGone("Team/top-aaaaaa.md"); w.putText("Team/renamed.md", N("aaaaaa")); await s.run(later()); __eq(old().length, 1, "the note is there under another name: kept");
    w.files.delete("Team/renamed.md"); s.noteGone("Team/top-aaaaaa.md"); await s.run(later()); s.stop(); __eq(old(), [], "then removed");
  }
  { // at start
    const { w, app, h, s, old } = world();
    w.putText("Team/a-aaaaaa.md", N("aaaaaa")); w.putText("Team/b-bbbbbb.md", N("bbbbbb")); w.putText("Team/c-cccccc.md", N("cccccc"));
    for (const id of ["aaaaaa", "bbbbbb", "cccccc"]) await h.capture("Team", id, `${id} old`, null);
    await lockSubtree(app, "Team", "bbbbbb" as any, K, null, false, undefined, [], {});
    w.files.delete("Team/a-aaaaaa.md"); w.files.delete("Team/c-cccccc.md");
    w.putText("Team/archive/a-aaaaaa.md", N("aaaaaa"));
    await s.atStart();
    __eq(old().sort(), ["Team/.stashpad/history/cccccc.jsonl", "Team/archive/.stashpad/history/aaaaaa.jsonl"], "at start: a moved note's versions follow it, a locked one's go, a missing one's stay");
    const r = await lockSubtree(app, "Team/archive", "aaaaaa" as any, K, null, false, undefined, [], { history: h });
    __eq([r.unpurged, old()], [[], ["Team/.stashpad/history/cccccc.jsonl"]], "and locking it there takes them along");
  }
  { // locked by an older version: its versions exist nowhere else
    const { w, app, h, s, old } = world();
    w.putText("Team/a-aaaaaa.md", N("aaaaaa")); await h.capture("Team", "aaaaaa", "old", null);
    const r = await lockSubtree(app, "Team", "aaaaaa" as any, K, null, false, undefined, [], {}), meta = r.blobPath.replace("stashenc", "stashmeta");
    const m = JSON.parse(w.text(meta)!); __eq([m.ids, m.rootId], [["aaaaaa"], "aaaaaa"], "the sidecar names its notes"); delete m.ids; w.putText(meta, JSON.stringify(m));
    await s.atStart(); __eq(old().length, 1, "an older locked file: kept");
  }
  { // two copies of one note: whose versions are they?
    const { w, h, s, old } = world();
    w.putText("Team/x-dddddd.md", N("dddddd")); await h.capture("Team", "dddddd", "old", null); w.files.delete("Team/x-dddddd.md");
    w.putText("Team/archive/x-dddddd.md", N("dddddd")); w.putText("Else/x-dddddd.md", N("dddddd"));
    await s.atStart(); __eq(old(), ["Team/.stashpad/history/dddddd.jsonl"], "copies in two folders: left alone");
  }
  { // 0.653.50 (round 7 M1): only what is in the locked file may go
    const lockIt = (x: ReturnType<typeof world>, dir = "Team") => lockSubtree(x.app, dir, "aaaaaa" as any, K, null, false, undefined, [], { history: x.h });
    for (const restart of [false, true]) {
      const x = world(), p = "Team/.stashpad/history/aaaaaa.jsonl", read = x.app.vault.adapter.read;
      x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); await x.h.capture("Team", "aaaaaa", "old", null);
      let failed = false; x.app.vault.adapter.read = async (q: string) => { if (q === p && !failed) { failed = true; throw new Error("EBUSY"); } return read.call(x.app.vault.adapter, q); };
      const r = await lockIt(x); x.app.vault.adapter.read = read;
      __eq([r.unpurged, JSON.parse(x.w.text(r.blobPath.replace("stashenc", "stashmeta"))!).ids], [[p], []], "a history that couldn't be read is reported, and not listed as locked");
      const s = restart ? new HistorySweep(x.app, () => new NoteHistoryStore(x.app, () => 40), () => ["Team"]) : x.s;
      if (restart) await s.atStart(); else { s.noteGone("Team/a-aaaaaa.md"); await s.run(later()); s.stop(); }
      __eq(x.old(), [p], `and not swept here${restart ? " after a restart" : ""}`);
    }
    for (const parked of [false, true]) { // moved on another device: a delete and a create here, then locked here
      const x = world(); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); await x.h.capture("Team", "aaaaaa", "old", null);
      x.w.files.delete("Team/a-aaaaaa.md"); x.s.noteGone("Team/a-aaaaaa.md"); x.w.putText("Team/archive/a-aaaaaa.md", N("aaaaaa"));
      if (parked) await x.h.trashHistory("Team", "aaaaaa");
      const r = await lockIt(x, "Team/archive"); await x.s.run(later()); x.s.stop();
      __eq([r.unpurged, x.old()], [[], []], "no versions left");
      const back: string[] = []; await unlockBundle(x.app, r.blobPath, K, new Set(), "Team/archive", undefined as any, { putHistory: async (_f: string, _i: string, raw: string) => { back.push(raw); return null; } } as any);
      __eq(back.length === 1 && back[0].includes('"old"'), true, `versions left in the first folder${parked ? ", parked," : ""} are in the locked file`);
    }
    for (const how of ["the locked file is gone", "the note is back"]) { // another device unlocked; this one's list is behind
      const x = world(); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); await x.h.capture("Team", "aaaaaa", "old", null);
      const keep = x.w.files.get("Team/.stashpad/history/aaaaaa.jsonl")!, r = await lockIt(x); x.w.files.set("Team/.stashpad/history/aaaaaa.jsonl", keep); x.s.noteGone("Team/a-aaaaaa.md");
      const ad = x.app.vault.adapter, ex = ad.exists, li = ad.list;
      if (how.startsWith("the locked")) ad.exists = async (q: string) => q === r.blobPath ? false : ex.call(ad, q);
      else ad.list = async (q: string) => { const l = await li.call(ad, q); return q === "Team" ? { ...l, files: [...l.files, "Team/a-aaaaaa.md"] } : l; };
      const s2 = new HistorySweep(x.app, () => new NoteHistoryStore(x.app, () => 40), () => ["Team"]); await s2.atStart(); await x.s.run(later()); x.s.stop();
      __eq(x.old().length, 1, `by the disk, ${how}: kept`);
      ad.exists = ex; ad.list = li; await s2.atStart(); __eq(x.old().length, 0, "really locked: removed");
    }
  }
  { // 0.653.52 (round 8 L1, L2): a move made elsewhere, and bringing its versions over fails, or nobody saw the move
    const p = "Team/.stashpad/history/aaaaaa.jsonl", dest = "Team/archive/.stashpad/history/aaaaaa.jsonl";
    const moved = async (seen: boolean) => {
      const x = world(); x.h.beforeLock = (id: string) => x.s.beforeLock(id);
      x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); await x.h.capture("Team", "aaaaaa", "old", null);
      x.w.files.delete("Team/a-aaaaaa.md"); x.w.putText("Team/archive/a-aaaaaa.md", N("aaaaaa")); if (seen) x.s.noteGone("Team/a-aaaaaa.md");
      return { ...x, lock: () => lockSubtree(x.app, "Team/archive", "aaaaaa" as any, K, null, false, undefined, [], { history: x.h }), ids: (r: any) => JSON.parse(x.w.text(r.blobPath.replace("stashenc", "stashmeta"))!).ids, sweeps: async () => { await x.s.run(later()); x.s.stop(); await x.s.atStart(); await new HistorySweep(x.app, () => new NoteHistoryStore(x.app, () => 40), () => ["Team", "Team/archive"]).atStart(); } };
    };
    for (const how of ["read", "write", "list"] as const) {
      const x = await moved(true), ad = x.app.vault.adapter, was = ad[how]; let n = 0;
      ad[how] = async (q: string, ...r: any[]) => { if (q === { read: p, write: dest, list: "Team" }[how] && n < 2) { n++; throw new Error("EBUSY"); } return was.call(ad, q, ...r); };
      const r = await x.lock(); ad[how] = was;
      __eq([n > 0, r.unpurged, x.ids(r)], [true, [p], []], `a failed ${how} while bringing versions over: reported, not listed as locked`);
      await x.sweeps(); __eq(x.old(), [p], `and never swept (${how})`);
    }
    const y = await moved(false), r = await y.lock(); __eq([r.unpurged, y.old(), y.ids(r)], [[], [], ["aaaaaa"]], "moved while Obsidian was closed, locked before the start check: no versions left");
    const back: string[] = []; await unlockBundle(y.app, r.blobPath, K, new Set(), "Team/archive", undefined as any, { putHistory: async (_f: string, _i: string, raw: string) => { back.push(raw); return null; } } as any);
    __eq(back.length === 1 && back[0].includes('"old"'), true, "they're in the locked file");
    const z = await moved(false); z.w.putText("Team/other name.md", N("aaaaaa")); const rz = await z.lock(); __eq([rz.unpurged, z.old()], [[], [p]], "a copy of the note under another name keeps its own versions");
    const q = await moved(true), rd = q.app.vault.adapter.read; q.app.vault.adapter.read = async (k: string) => { if (k === p) throw new Error("EBUSY"); return rd.call(q.app.vault.adapter, k); }; await q.s.atStart(); q.app.vault.adapter.read = rd;
    __eq(q.old(), [p], "the start check couldn't bring them over"); const rq = await q.lock(); __eq([rq.unpurged, q.old(), q.ids(rq)], [[], [], ["aaaaaa"]], "the lock tries again");
  }
};
await run();
