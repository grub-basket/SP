/* Lists in the settings merged per item between devices (0.653.56, review (q) r1 M5). */
import { SettingsSync, mergeSetting, SEEN_KEY } from "../../src/settings-sync";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
declare const __assert: (c: unknown, m: string) => void;
type Bag = Record<string, unknown>;
const sn = (id: string, v = id): Bag => ({ id, value: v });
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

// --- one setting
__eq(mergeSetting([sn("a")], [sn("a"), sn("b")], [sn("a"), sn("c")]), mergeSetting([sn("a")], [sn("a"), sn("c")], [sn("a"), sn("b")]), "both sides get the same list, in the same order");
__eq((mergeSetting([sn("a"), sn("x"), sn("y")], [sn("a"), sn("y"), sn("b")], [sn("a"), sn("x")]) as Bag[]).map((s) => s.id), ["a", "b"], "deletions on either side count, additions stay");
__eq(mergeSetting([sn("a")], [sn("a", "new")], []), [sn("a", "new")], "edited here, deleted there: kept");
{
  // 0.726.0: a phone bar edited on two devices.
  const bar = (name: string, ...buttons: string[]) => ({ id: "main", name, icon: "star", buttons });
  __eq(mergeSetting([bar("Main", "a", "b")], [bar("Main", "a", "b", "search")], [bar("Work", "a", "attach")]), [bar("Work", "a", "search", "attach")].map((b) => ({ ...b, buttons: (mergeSetting(["a", "b"], ["a", "b", "search"], ["a", "attach"]) as string[]) })), "its name and its buttons are merged on their own");
  const m = (mergeSetting([bar("Main", "a", "b")], [bar("Main", "a", "b", "search")], [bar("Main", "a", "attach")]) as { buttons: string[] }[])[0].buttons;
  __eq([...m].sort(), ["a", "attach", "search"], "both additions stay, the removal counts");
}
__eq(mergeSetting(["a", "b", "c"], ["c", "a", "b"], ["a", "b", "c", "d"]), ["c", "a", "b", "d"], "the side that re-ordered decides the order");
__eq(mergeSetting(["a"], ["a", "---", "---"], ["a"]), ["a", "---", "---"], "repeats aren't lost");
__eq(mergeSetting({ W: { "#f": "red" } }, { W: { "#f": "red", "#0": "ink" } }, { W: { "#f": "rose" } }), { W: { "#f": "rose", "#0": "ink" } }, "color names merge per color");
{
  const k = (p: string, s = ""): Bag => ({ primary: p, secondary: s });
  __eq(mergeSetting({ move: k("M"), split: k("") }, { move: k("Q"), split: k("") }, { move: k("M"), split: k("9") }), { move: k("Q"), split: k("9") }, "keys merge per command, a command's keys as one");
}

// --- devices
class Dev {
  disk: Bag; live: Bag = {}; local: unknown = null; sync!: SettingsSync; dirty = false; writes = 0;
  constructor(public id: string, disk: Bag) { this.disk = copy(disk); this.open(); }
  open(): void { this.sync = new SettingsSync({ device: () => this.id, load: () => copy(this.local), save: (v) => { this.local = copy(v); } }); this.land(this.disk); }
  land(file: Bag): void { this.disk = copy(file); this.live = this.sync.settle("data.json", copy(file), true); if (this.sync.isBehind("data.json")) this.save(); }
  save(): void { const seen = this.sync.stamp("data.json"); this.disk = copy({ ...this.live, [SEEN_KEY]: seen }); this.sync.saved("data.json", seen, this.live); this.writes++; }
  edit(f: (l: Bag) => void): void { f(this.live); this.save(); }
  ids(): string[] { return (this.live.snippets as Bag[]).map((s) => String(s.id)).sort(); }
}
const start = { snippets: [sn("a")], noteTemplates: {}, bindings: { move: "M" }, folderPanelPinned: ["P"] };
const add = (id: string) => (l: Bag): void => { l.snippets = [...(l.snippets as Bag[]), sn(id)]; };
const del = (id: string) => (l: Bag): void => { l.snippets = (l.snippets as Bag[]).filter((s) => s.id !== id); };
const pair = (): [Dev, Dev] => { const A = new Dev("A", start); A.save(); return [A, new Dev("B", A.disk)]; };
{
  const [A, B] = pair();
  A.edit(add("1")); B.edit(add("2")); B.edit((l) => { l.bindings = { move: "9" }; });
  B.land(A.disk);
  __eq([B.ids(), B.live.bindings], [["1", "2", "a"], { move: "9" }], "a file that hadn't seen our saves: both kept");
  A.land(B.disk);
  __eq([A.ids(), A.live.bindings, A.disk[SEEN_KEY]], [["1", "2", "a"], { move: "9" }, B.disk[SEEN_KEY]], "and the other one takes the result, without writing again");
  A.edit(del("2")); B.land(A.disk);
  __eq(B.ids(), ["1", "a"], "a deletion made knowing about it is a deletion");
}
{
  const [A, B] = pair();
  A.edit(add("1")); B.edit(add("2")); B.edit(del("a"));
  B.open(); // restarted on its own file
  B.disk = copy(A.disk); B.open(); // and the file was replaced while it was closed
  __eq(B.ids().filter((x) => x !== "a"), ["1", "2"], "also when the other file came while this device was closed");
}
{
  // Both upgraded from a file without a counter; neither has seen the other.
  const A = new Dev("A", start), B = new Dev("B", start), pin = (x: string) => (l: Bag): void => { l.folderPanelPinned = [...(l.folderPanelPinned as string[]), x]; };
  A.edit(pin("a")); B.edit(pin("b")); B.land(A.disk); A.land(B.disk);
  __eq([[...(A.live.folderPanelPinned as string[])].sort(), A.live.folderPanelPinned], [["P", "a", "b"], B.live.folderPanelPinned], "the first saves after an upgrade merge too");
}
{
  const [A, B] = pair();
  A.edit(add("1")); B.land(A.disk);
  B.edit((l) => { l.snippets = []; l.bindings = { move: "M" }; l.folderPanelPinned = []; }); // chosen
  A.land(B.disk);
  __eq([A.ids(), A.live.folderPanelPinned], [[], []], "emptied on purpose there: emptied here");
}
{
  const [A] = pair();
  A.edit(add("1")); A.edit((l) => { l.bindings = { move: "Q" }; });
  const fresh = new Dev("C", {}); fresh.edit((l) => { Object.assign(l, { snippets: [], noteTemplates: { W: "new" }, bindings: { move: "M" }, folderPanelPinned: ["Z"] }); });
  A.land(fresh.disk);
  __eq([A.ids(), A.live.bindings, A.live.folderPanelPinned, A.live.noteTemplates], [["1", "a"], { move: "Q" }, ["P"], { W: "new" }], "a device that started over doesn't reset the others");
  A.land({});
  __eq([A.ids(), A.live.bindings], [["1", "a"], { move: "Q" }], "nor does an emptied file");
}
{
  const s = new SettingsSync({ device: () => "A", load: () => null, save: () => { /* none */ } });
  s.saved("menus.json", s.stamp("menus.json"), { contextMenuHidden: ["x"] });
  __eq(s.settle("menus.json", { contextMenuHidden: [] }, false), { contextMenuHidden: [] }, "a config file from an older build (no counter) is taken as it is");
  s.saved("data.json", s.stamp("data.json"), { pinnedNotes: [sn("p")] }); s.forget(["data.json"]);
  __eq(s.settle("data.json", { pinnedNotes: [] }, true), { pinnedNotes: [] }, "forgotten: nothing comes back");
}
{
  // 0.653.59 (review (q) r2 H1): Stashpad turned on before the vault had synced.
  // The older file counts, on both devices, for single values too; the newer one
  // fills in what is at its default there.
  const defaults = (): Bag => ({ authorName: "", slash: true, tools: [], words: ["a", "b"], configFolder: "" });
  const dev = (id: string): { sync: SettingsSync; local: unknown } => { const d = { local: null as unknown, sync: null as unknown as SettingsSync }; d.sync = new SettingsSync({ device: () => id, load: () => null, save: (v) => { d.local = v; }, defaults }); return d; };
  const write = (s: SettingsSync, live: Bag): Bag => { const seen = s.stamp("data.json"); s.saved("data.json", seen, live); return copy({ ...live, [SEEN_KEY]: seen }); };
  const now = Date.now; let clock = now(); Date.now = () => (clock += 1000);
  const A = dev("A").sync, N = dev("N").sync;
  const a = write(A, { ...defaults(), snippets: [sn("1")], authorName: "Ann", slash: false, words: ["only"], configFolder: "C", drafts: { F: "secret text" } });
  const n = write(N, { ...defaults(), snippets: [], authorName: "New", tools: ["x"] });
  Date.now = now;
  const want = { authorName: "Ann", slash: false, tools: ["x"], words: ["only"], configFolder: "C", snippets: [sn("1")] };
  const pickW = (b: Bag): Bag => Object.fromEntries(Object.keys(want).map((k) => [k, b[k]]));
  const onA = A.settle("data.json", n, true), onN = N.settle("data.json", a, true);
  __eq(pickW(onA), want, "the new device's defaults don't reset the old one");
  __eq(pickW(onN), want, "nor do they win on the new device");
  __eq(A.isBehind("data.json"), true, "and the file is put right");
  __eq(pickW(A.settle("data.json", n, true)), want, "the same file landing once more changes nothing");
  const fixed = write(A, onA);
  __eq(pickW(N.settle("data.json", fixed, true)), want, "the other device takes it");
  const later = write(N, { ...onN, authorName: "Bo", slash: true });
  __eq([A.settle("data.json", later, true).authorName, A.settle("data.json", later, true).slash], ["Bo", true], "from then on the newest choice counts, also back to a default");
  const d = dev("D"); write(d.sync, { ...defaults(), drafts: { F: "secret text" }, lastSubmitted: { F: ["secret text"] } });
  __assert(!JSON.stringify(d.local).includes("secret text"), "no note text in local storage");
}
{
  // 0.653.59 (review (q) r2 M4): an older version leaves out keys it doesn't know.
  const [A, B] = pair(), k = (p: string): Bag => ({ primary: p, secondary: "" });
  A.edit((l) => { l.bindings = { move: k("M"), newer: k("Mod+J") }; });
  B.land(A.disk); B.edit((l) => { l.bindings = { move: k("Q") }; });
  A.land(B.disk);
  __eq(A.live.bindings, { move: k("Q"), newer: k("Mod+J") }, "its key stays, the change comes in");
  __eq((A.disk.bindings as Bag).newer, k("Mod+J"), "and is written back");
}
{
  // 0.653.60 (review (q) r3 M1): where a merged folder went, and what waits to be encrypted again.
  const none = { ...start, foldedFolders: {}, encryptionPendingFolders: {}, reEncryptWatch: [] }, A = new Dev("A", none); A.save();
  const B = new Dev("B", A.disk), w = (folder: string, rootId: string, t = "x"): Bag => ({ folder, rootId, title: t, count: 1 });
  A.edit((l) => { l.foldedFolders = { Old: { into: "New", at: 1 } }; l.encryptionPendingFolders = { Vault: { at: 5 } }; l.reEncryptWatch = [w("F", "r1"), w("G", "r1")]; });
  B.edit((l) => { l.foldedFolders = { Two: { into: "New", at: 2 } }; l.bindings = { move: "Q" }; l.reEncryptWatch = [w("F", "r2")]; });
  A.land(B.disk);
  __eq([Object.keys(A.live.foldedFolders as Bag).sort(), A.live.encryptionPendingFolders, (A.live.reEncryptWatch as Bag[]).map((x) => `${x.folder}/${x.rootId}`).sort()], [["Old", "Two"], { Vault: { at: 5 } }, ["F/r1", "F/r2", "G/r1"]], "another device's save doesn't drop them");
  B.land(A.disk);
  B.edit((l) => { l.foldedFolders = {}; l.reEncryptWatch = (l.reEncryptWatch as Bag[]).map((x) => ({ ...x, title: "y" })).filter((x) => x.rootId !== "r2"); });
  A.land(B.disk);
  __eq([A.live.foldedFolders, (A.live.reEncryptWatch as Bag[]).map((x) => `${x.folder}/${x.rootId}/${x.title}`).sort()], [{}, ["F/r1/y", "G/r1/y"]], "unmerged or locked again there: gone here, one entry per note");
}
// Random edits on three devices, files delivered in any order, restarts between:
// nothing added is ever lost, and all end up the same without writing forever.
{
  let seed = 7; const rnd = (n: number): number => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let run = 0; run < 400; run++) {
    const A = new Dev("A", start); A.save(); const devs = [A, new Dev("B", A.disk), new Dev("C", A.disk)]; const added: string[] = [];
    for (let i = 0; i < 12; i++) {
      const d = devs[rnd(3)], what = rnd(6);
      if (what < 3) { const id = `${run}-${i}`; added.push(id); d.edit(add(id)); }
      else if (what === 3) d.edit((l) => { l.bindings = { move: String(i) }; l.folderPanelPinned = [...(l.folderPanelPinned as string[]), `f${i}`].reverse(); });
      else if (what === 4) d.open();
      else d.land(devs[rnd(3)].disk);
    }
    const before = devs.map((d) => d.writes); let round = 0;
    const key = (d: Dev): string => JSON.stringify([d.ids(), d.live.bindings, d.live.folderPanelPinned]);
    for (; round < 30; round++) {
      const files = devs.map((d) => copy(d.disk)), w = devs.map((d) => d.writes);
      for (const d of devs) for (let j = 0; j < 3; j++) if (files[j] !== files[devs.indexOf(d)]) d.land(files[j]);
      if (devs.every((d, j) => d.writes === w[j]) && new Set(devs.map(key)).size === 1) break;
    }
    __assert(round < 30, `run ${run}: settles (writes ${devs.map((d, j) => d.writes - before[j])}; ${devs.map(key).join(" | ")})`);
    for (const id of added) __assert(devs[0].ids().includes(id), `run ${run}: ${id} kept`);
  }
}
