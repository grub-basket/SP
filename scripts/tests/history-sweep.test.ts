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
  { // 0.707.1: moved on another device while Obsidian is open here: not only at the next start
    const p = "Team/.stashpad/history/aaaaaa.jsonl", dest = "Team/archive/.stashpad/history/aaaaaa.jsonl";
    const gone = async () => { const x = world(); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); await x.h.capture("Team", "aaaaaa", "old", null); x.w.files.delete("Team/a-aaaaaa.md"); return x; };
    for (const parked of [false, true]) {
      const x = await gone(); x.s.noteGone("Team/a-aaaaaa.md"); if (parked) await x.h.trashHistory("Team", "aaaaaa");
      await x.s.run(later()); __eq(x.old().length, 1, "only deleted so far: kept where it is");
      x.w.putText("Team/archive/a-aaaaaa.md", N("aaaaaa")); await new Promise((ok) => setTimeout(ok, 3)); await x.h.capture("Team/archive", "aaaaaa", "newer", null);
      x.s.stop(); (x.s as any).timer = 0; x.s.noteArrived("Team/archive/a-aaaaaa.md"); __eq(!!(x.s as any).timer, true, "its arrival asks for a look");
      await x.s.run(later()); x.s.stop();
      __eq([x.old(), (await x.h.read("Team/archive", "aaaaaa")).map((e) => e.b)], [[dest], ["old", "newer"]], `followed the note${parked ? ", from the parked ones" : ""}, with what it had there`);
    }
    const two = await gone(); two.w.putText("Team/archive/a-aaaaaa.md", N("aaaaaa")); two.w.putText("Else/a-aaaaaa.md", N("aaaaaa"));
    two.s.noteGone("Team/a-aaaaaa.md"); await two.s.run(later()); two.s.stop(); __eq(two.old(), [p], "two copies elsewhere: left alone");
    const twin = await gone(); twin.w.putText("Team/archive/a-aaaaaa.md", N("aaaaaa"));
    (twin.s as any).copyElsewhere = () => true; twin.s.noteGone("Team/a-aaaaaa.md"); await twin.s.run(later()); twin.s.stop(); __eq(twin.old(), [p], "a copy that was there all along keeps to its own");
    const sealed = world(); sealed.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); await sealed.h.capture("Team", "aaaaaa", "secret", null);
    await lockSubtree(sealed.app, "Team", "aaaaaa" as any, K, null, false, undefined, [], {}); sealed.w.putText("Team/archive/a-aaaaaa.md", N("aaaaaa"));
    sealed.s.noteGone("Team/a-aaaaaa.md"); await sealed.s.run(later()); sealed.s.stop(); __eq(sealed.old(), [], "locked: its text isn't carried out in plain");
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
  { // 0.667.2 (review lows)
    const p = "Team/.stashpad/history/aaaaaa.jsonl", dest = "Team/archive/.stashpad/history/aaaaaa.jsonl";
    const lock = (x: ReturnType<typeof world>, dir: string, history = true) => lockSubtree(x.app, dir, "aaaaaa" as any, K, null, false, undefined, [], history ? { history: x.h } : {});
    for (const how of ["unlocked here", "unlocked elsewhere", "named by hand"]) { // versions a lock couldn't take, then a lock that did
      const x = world(), ad = x.app.vault.adapter, rd = ad.read, name = how === "named by hand" ? "Team/plan.md" : "Team/a-aaaaaa.md"; let n = 0;
      x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); await x.h.capture("Team", "aaaaaa", "old", null);
      ad.read = async (q: string) => { if (q === p && !n++) throw new Error("EBUSY"); return rd.call(ad, q); };
      const r = await lock(x, "Team"); ad.read = rd; x.s.noteGone("Team/a-aaaaaa.md"); await x.s.run(later());
      __eq(x.old(), [p], `${how}: not in the locked file, so kept`);
      for (const f of [r.blobPath, r.blobPath.replace("stashenc", "stashmeta")]) x.w.files.delete(f);
      x.w.putText(name, N("aaaaaa"));
      if (how === "unlocked here") await x.h.putBack("Team", "aaaaaa", x.w.text(p)!); else { x.s.noteArrived(name); __eq([x.s.idRead(name, "aaaaaa"), x.s.idRead(name, "aaaaaa")], [how === "named by hand" ? "aaaaaa" : null, null], "the property names it, once"); }
      if (name.endsWith("plan.md")) { x.w.files.delete(name); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); }
      await lock(x, "Team", false); x.s.noteGone(name, "aaaaaa"); await x.s.run(later()); x.s.stop();
      __eq(x.old(), [], `${how}: locked again on another device, so gone here`);
    }
    for (const how of ["copies", "a move"]) { // one id in two folders, the first file goes, the other is locked
      const x = world(); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); x.w.putText("Team/archive/a-aaaaaa.md", N("aaaaaa"));
      await x.h.capture("Team", "aaaaaa", "first", null); await x.h.capture("Team/archive", "aaaaaa", "second", null);
      if (how === "a move") x.s.noteArrived("Team/archive/a-aaaaaa.md");
      x.w.files.delete("Team/a-aaaaaa.md"); x.s.noteGone("Team/a-aaaaaa.md", "aaaaaa");
      const r = await lock(x, "Team/archive"), back: string[] = []; await x.s.run(later()); x.s.stop();
      __eq(x.old(), how === "copies" ? [p] : [], `${how}: ${how === "copies" ? "the deleted copy's versions stay its own" : "its versions are taken along"}`);
      await unlockBundle(x.app, r.blobPath, K, new Set(), "Team/archive", undefined as any, { putHistory: async (_f: string, _i: string, raw: string) => { back.push(raw); return null; } } as any);
      __eq([back[0].includes('"first"'), back[0].includes('"second"')], [how === "a move", true], `${how}: what the locked file holds`);

    }
    const c = world(); c.w.putText("Team/plan.md", N("aaaaaa")); await c.h.capture("Team", "aaaaaa", "old", null); await c.h.trashHistory("Team", "aaaaaa");
    await c.s.atStart(); __eq(c.old(), [p], "put back while Obsidian was closed: its versions come back too");
    c.s.noteArrived("Team/plan.md"); __eq([c.s.idRead("Team/plan.md", undefined), c.s.idRead("Team/plan.md", "zzzzzz"), c.s.idRead("Team/plan.md", "aaaaaa")], [null, "zzzzzz", "aaaaaa"], "a file that came in empty is known once it's filled");
    c.w.files.delete("Team/plan.md"); await c.h.trashHistory("Team", "aaaaaa"); await c.h.capture("Team", "bbbbbb", "gone", null); await c.h.trashHistory("Team", "bbbbbb");
    const stat = c.app.vault.adapter.stat; c.app.vault.adapter.stat = async (q: string) => ({ ...await stat.call(c.app.vault.adapter, q), mtime: Date.now() - 40 * 86_400_000 });
    c.w.putText("Team/plan.md", N("aaaaaa")); const gfc = c.app.metadataCache.getFileCache; c.app.metadataCache.getFileCache = () => null; await c.s.prune();
    __eq(c.old().length, 2, "parked 40 days ago, notes not read yet: nothing goes"); c.app.metadataCache.getFileCache = gfc; await c.s.prune();
    __eq(c.old(), ["Team/.stashpad/history/_trashed/aaaaaa.jsonl"], "then only a missing note's versions go");
    { const d = world(), st = d.app.vault.adapter.stat; d.app.vault.adapter.stat = async (q: string) => ({ ...await st.call(d.app.vault.adapter, q), mtime: 1 });
      d.w.putText("Team/other-cccccc.md", N("cccccc"));
      for (const i of ["aaaaaa", "bbbbbb"]) { await d.h.capture("Team", i, "old", null); await d.h.trashHistory("Team", i); }
      d.w.putText("Team/archive/plan.md", N("aaaaaa")); const g = d.app.metadataCache.getFileCache; d.app.metadataCache.getFileCache = (f: any) => f.path.startsWith("Team/archive") ? null : g(f);
      await d.s.prune(); __eq(d.old().length, 2, "a note in another folder isn't read yet: nothing goes");
      d.app.metadataCache.getFileCache = g; await d.s.prune(); __eq(d.old(), ["Team/.stashpad/history/_trashed/aaaaaa.jsonl"], "the note is in another folder: its versions stay"); }
    await c.h.takeForLock("Team", "aaaaaa"); __eq([await c.h.restoreHistory("Team", "aaaaaa"), await c.h.removeLocked("Team", "aaaaaa"), c.old()], [false, [], []], "nothing is brought back in the middle of a lock"); c.h.endLock("Team", "aaaaaa");
    c.s.noteArrived("Team/idea.md"); c.s.noteRenamed("Team/idea.md", "Team/idea-cccccc.md"); __eq(c.s.idRead("Team/idea-cccccc.md", "cccccc"), "cccccc", "given an id and the name for it at once: still told");
    { // two notes with one id in a folder, and one moves away: each has its own versions from then on
      const bodies = (d: ReturnType<typeof world>, q: string) => (d.w.text(q) ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l).b).join();
      const pair = async (left: string, stays: string) => {
        const d = world(); d.w.putText(`Team/${stays}`, N("aaaaaa")); d.w.putText(`Team/${left}`, N("aaaaaa")); await d.h.capture("Team", "aaaaaa", "old", null);
        d.w.files.delete(`Team/${left}`); d.w.putText(`Team/archive/${left}`, N("aaaaaa")); d.s.noteRenamed(`Team/${left}`, `Team/archive/${left}`);
        await d.h.moveTo("Team", "Team/archive", "aaaaaa", d.s.leftACopy("Team", `Team/archive/${left}`, "aaaaaa"));
        const drop = async (): Promise<void> => { d.w.files.delete(`Team/${stays}`); d.s.noteGone(`Team/${stays}`, "aaaaaa"); await d.h.trashHistory("Team", "aaaaaa"); };
        return { ...d, drop };
      };
      for (const [left, stays] of [["a-aaaaaa.md", "a-aaaaaa 1.md"], ["a-aaaaaa 1.md", "a-aaaaaa.md"], ["one.md", "two.md"], ["b-aaaaaa.md", "a-aaaaaa.md"]]) {
        const d = await pair(left, stays); __eq([bodies(d, p), bodies(d, dest)], ["old", "old"], `${left} leaves, ${stays} stays: both have them`);
        await d.h.capture("Team", "aaaaaa", "later", null);
        const r = await lock(d, "Team/archive"); __eq([r.unpurged, d.old()], [[], [p]], "locking the one that left: its own go, the other's stay");
        await d.drop(); await d.s.run(later()); d.s.stop();
        const parked = p.replace("history/", "history/_trashed/"); __eq(bodies(d, parked), "old,later", "deleting the other one after that: its versions can still come back");
        const e = await pair(left, stays); await e.h.capture("Team", "aaaaaa", "later", null);
        for (let n = 0; n < 2; n++) { await e.drop(); if (!n) { e.w.putText(`Team/${stays}`, N("aaaaaa")); e.s.noteArrived(`Team/${stays}`); await e.h.restoreHistory("Team", "aaaaaa"); } }
        const r2 = await lock(e, "Team/archive"); await e.s.run(later()); e.s.stop();
        __eq([r2.unpurged, bodies(e, parked), e.w.files.has(dest)], [[], "old,later", false], "deleted, put back and deleted first: the same");
      }
      for (const [minutes, kept] of [[20, true], [1, false]] as const) { // the other one was locked on another device
        const d = await pair("a-aaaaaa 1.md", "a-aaaaaa.md"), r = await lock(d, "Team/archive", false); d.w.files.delete(dest);
        d.s.lockedCame(r.blobPath.replace("stashenc", "stashmeta")); (d.s as any).blobs.set(r.blobPath, Date.now() - minutes * 60_000);
        await d.drop(); await d.s.run(later()); d.s.stop(); __eq(d.old().length, kept ? 1 : 0, `locked elsewhere ${minutes} min before this one went: ${kept ? "a copy, kept" : "one note that moved, removed"}`);
      }
    }
    const z = world(); z.w.putText("Team/project-budget.md", N("aaaaaa")); await z.h.capture("Team", "aaaaaa", "old", null); await lock(z, "Team", false);
    z.s.noteGone("Team/project-budget.md", "aaaaaa"); await z.s.run(later()); z.s.stop();
    __eq(z.old(), [], "a file name that only looks like it has an id: the property counts");
  }
};
await run();
