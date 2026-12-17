/* The settings files on disk (0.653.54, phase 2 review (q) round 1): an
 * interrupted save, a damaged / locked / late file, and the config folder going
 * on, off and elsewhere must never replace settings with defaults. */
import { SettingsStore, keepAdditions, pointerOf } from "../../src/settings-store";
import { CONFIG_SENTINEL } from "../../src/config-layout";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
type Bag = Record<string, unknown>;
const g = globalThis as unknown as { window?: unknown };
g.window ??= globalThis;

const DIR = ".obsidian/plugins/stashpad", D = `${DIR}/data.json`, CF = "Cfg", SN = `${CF}/snippets/snippets.json`, H = `${DIR}/history.json`;
/** Obsidian's rules (1.15.1): rename refuses an existing target, write truncates first. */
class Disk {
  f = new Map<string, string>();
  onRead: ((p: string) => void) | null = null;
  onWrite: ((p: string, s: string) => Promise<void> | void) | null = null;
  constructor(from?: Disk) { if (from) this.f = new Map(from.f); }
  async exists(p: string): Promise<boolean> { return this.f.has(p) || [...this.f.keys()].some((k) => k.startsWith(`${p}/`)); }
  async read(p: string): Promise<string> { this.onRead?.(p); const v = this.f.get(p); if (v === undefined) throw new Error("ENOENT"); return v; }
  async write(p: string, s: string): Promise<void> { await this.onWrite?.(p, s); this.f.set(p, s); }
  async remove(p: string): Promise<void> { this.f.delete(p); }
  async mkdir(): Promise<void> { /* folders are implied */ }
  async rename(a: string, b: string): Promise<void> { if (this.f.has(b)) throw new Error("Destination file already exists!"); this.f.set(b, this.f.get(a)!); this.f.delete(a); }
  json(p: string): Bag { return JSON.parse(this.f.get(p) ?? "null") as Bag; }
}
const open = async (disk: Disk): Promise<{ st: SettingsStore; s: Bag }> => {
  const st = new SettingsStore({ app: { vault: { adapter: disk } }, manifest: { dir: DIR } } as unknown as ConstructorParameters<typeof SettingsStore>[0]);
  const s: Bag = { snippets: [], noteTemplates: {}, configFolder: "", configMirrors: [], ...((await st.loadAll()) as Bag) };
  st.baselineUnseen(s);
  return { st, s };
};
const a = { id: "a", value: "A" }, b = { id: "b", value: "B" }, c = { id: "c", value: "C" };
const snips = (d: Disk): unknown => d.json(SN).snippets;

// --- H1: killed right after the target was truncated
{
  const d = new Disk();
  const one = await open(d);
  await one.st.saveCore({ authorName: "Ann", settingsRev: 1 });
  d.onWrite = (p) => { if (p === D) { d.f.set(D, ""); return new Promise<void>(() => { /* killed */ }); } };
  void one.st.saveCore({ authorName: "Ann", authorRole: "dev", settingsRev: 2 });
  await new Promise((r) => setTimeout(r, 20));
  d.onWrite = null;
  const two = await open(d);
  __eq([two.s.authorName, two.s.authorRole, two.st.loadFailed()], ["Ann", "dev", false], "an interrupted save is finished from its temp file");
  __eq([d.json(D).authorRole, d.f.has(`${D}.tmp`)], ["dev", false], "data.json is whole again, the temp file gone");
}
// The temp file stays when the target couldn't be written.
{
  const d = new Disk();
  const { st } = await open(d);
  await st.saveCore({ x: 1 });
  d.onWrite = (p) => { if (p === D) { d.f.set(D, ""); throw new Error("disk full"); } };
  let failed = false;
  try { await st.saveCore({ x: 2 }); } catch { failed = true; }
  __eq([failed, (JSON.parse(d.f.get(`${D}.tmp`) ?? "{}") as { x?: number }).x], [true, 2], "a failed save keeps the only complete copy");
}
// --- M1: unreadable for good, and only for a moment
{
  const d = new Disk();
  d.f.set(D, '{"authorName":"Ann"}');
  let n = 0;
  d.onRead = (p) => { if (p === D && n++ < 2) throw new Error("EBUSY"); };
  __eq((await open(d)).s.authorName, "Ann", "a short lock is waited out");
  d.onRead = (p) => { if (p === D) throw new Error("EBUSY"); };
  const { st, s } = await open(d);
  __eq([st.loadFailed(), s.authorName], [true, undefined], "a file that can't be read isn't 'no settings'");
  __eq((await st.enableConfigFolder(CF, s)).ok, false, "and the config folder can't be switched then");
  let threw = false;
  try { await st.readCoreForSave(); } catch { threw = true; }
  __eq(threw, true, "a save doesn't go over a file it can't read");
}
// --- M2: a change made while the file is being written stays a change
{
  const d = new Disk();
  const { st, s } = await open(d);
  s.focusTimer = { run: 1 };
  await st.saveSplit(s);
  d.onWrite = (p) => { if (p === H) { d.onWrite = null; s.focusTimer = { run: 3 }; } };
  s.focusTimer = { run: 2 };
  await st.saveSplit(s);
  await st.saveSplit(s);
  __eq([s.focusTimer, d.json(H).focusTimer], [{ run: 3 }, { run: 3 }], "the newer value is kept and saved");
}
// --- a config folder with two snippets
const base = new Disk();
{
  const { st, s } = await open(base);
  s.snippets = [a, b]; s.noteTemplates = { Work: "T" };
  __eq(await st.enableConfigFolder(CF, s), { ok: true }, "turned on");
  __eq([snips(base), base.json(D).snippets, base.json(D).configFolder], [[a, b], undefined, CF], "the lists moved to the folder");
}
// --- H2: damaged, locked once, late
{
  const d = new Disk(base);
  const damaged = `<<<<<<< HEAD\n${d.f.get(SN)}`;
  d.f.set(SN, damaged);
  const { st, s } = await open(d);
  s.snippets = [c];
  await st.saveSplit(s);
  __eq(d.f.get(SN), damaged, "a damaged list is never written over with what we have instead");
  __eq([...d.f.keys()].some((k) => k.startsWith(`${DIR}/snippets.json.corrupt-`)), true, "and a copy of it is kept");
  d.f.set(SN, base.f.get(SN)!);
  await st.saveSplit(s);
  __eq([s.snippets, snips(d)], [[a, b, c], [a, b, c]], "repaired: its snippets are back, with the one added meanwhile");
}
{
  const d = new Disk(base);
  d.onRead = (p) => { if (p === SN) throw new Error("EBUSY"); };
  const { st, s } = await open(d);
  d.onRead = null;
  s.recentSearches = ["x"];
  await st.saveSplit(s);
  __eq([s.snippets, snips(d)], [[a, b], [a, b]], "unreadable at the start: taken once it can be read");
}
{
  const d = new Disk(base);
  for (const k of [...d.f.keys()]) if (k.startsWith(`${CF}/`) && k.endsWith(".json")) d.f.delete(k);
  const { st, s } = await open(d);
  await st.saveSplit(s);
  __eq([...d.f.keys()].filter((k) => k.startsWith(CF)), [`${CF}/${CONFIG_SENTINEL}`], "nothing is written into a folder whose files are late");
  d.f.set(SN, base.f.get(SN)!);
  __eq([(await st.adoptExternal(s)).any, s.snippets], [true, [a, b]], "and they're taken when they arrive");
}
// --- H3: turning it on where another device's settings already are
{
  const d = new Disk();
  for (const [k, v] of base.f) if (k.startsWith(CF)) d.f.set(k, v);
  const { st, s } = await open(d);
  const r = await st.enableConfigFolder(CF, s);
  __eq([r.ok, r.found, st.getConfigFolder(), snips(d)], [false, true, null, [a, b]], "asks first; nothing is touched");
  s.snippets = [c];
  __eq([(await st.enableConfigFolder(CF, s, true)).ok, s.snippets, snips(d)], [true, [a, b], [a, b]], "using them replaces ours");
  __eq((d.json(SN).rev as number) > (base.json(SN).rev as number), true, "and our write counts as newer");
  const kept = [...d.f.keys()].find((k) => k.includes("pre-configfolder.bak-"));
  __eq(kept ? d.json(kept).snippets : null, [c], "ours are in a backup");
}
{
  const d = new Disk(base);
  d.f.set("Other/snippets/snippets.json", JSON.stringify({ snippets: [c], rev: 1 }));
  const { st, s } = await open(d);
  __eq([(await st.addConfigMirror("Other", s)).ok, (await st.relocateConfigFolder("Other", s)).found, d.json("Other/snippets/snippets.json").snippets], [false, true, [c]], "a mirror or a move doesn't write over other settings either");
  __eq([(await st.relocateConfigFolder("New", s)).oldFolder, st.getConfigMirrors(), d.json("New/snippets/snippets.json").snippets], [CF, [CF], [a, b]], "a move to an empty folder still works");
}
// --- H4: turned off elsewhere, or here before the folder arrived
{
  const there = new Disk(base), here = new Disk(base);
  const A = await open(there), B = await open(here);
  await A.st.disableConfigFolder(A.s);
  B.st.followPointer(there.json(D));
  __eq([B.st.getConfigFolder(), B.st.movedKeys().has("snippets"), B.st.coreDirty(B.s)], [null, false, false], "the other device stops leaving the lists out of data.json");
  const old = there.json(D); delete old.snippets;
  B.st.followPointer(old);
  __eq(B.st.coreDirty(B.s), true, "a list missing from that file is written with the next save");
}
{
  const d = new Disk(base);
  for (const k of [...d.f.keys()]) if (k.startsWith(CF)) d.f.delete(k);
  const { st, s } = await open(d);
  const r = await st.disableConfigFolder(s);
  __eq([r.ok, r.unread?.includes("snippets.json"), d.json(D).configFolder], [false, true, CF], "turning it off doesn't make defaults of lists never read");
  __eq([(await st.disableConfigFolder(s, true)).ok, d.json(D).configFolder], [true, ""], "unless asked to");
}
// --- followed to a folder
{
  const d = new Disk(base);
  d.f.set(D, '{"configFolder":""}');
  const { st, s } = await open(d);
  s.snippets = [c];
  st.followPointer({ configFolder: CF });
  await st.saveSplit(s);
  __eq([s.snippets, snips(d)], [[a, b, c], [a, b, c]], "turned on elsewhere: the folder's lists, with ours not saved yet");
  st.setConfigPaths("Moved", []);
  __eq(st.getConfigFolder(), "Moved", "renamed along");
}
// --- helpers
__eq(keepAdditions({ x: 1 }, { x: 2, d: 0, y: 3 }, { x: 1, d: 0 }), { x: 1, y: 3 }, "maps: theirs, plus what was added here");
__eq(keepAdditions(["p"], ["q"], []), ["p"], "plain lists: theirs");
__eq([pointerOf({ configFolder: " A ", configMirrors: ["A", "B", 3] }), pointerOf({ configMirrors: ["B"] })], [{ folder: "A", mirrors: ["B"] }, { folder: null, mirrors: [] }], "the pointer");
// --- 0.693.1 (T3216): after a save, "what the other device may have changed" is judged against what was WRITTEN
{
  const d = new Disk();
  const { st, s } = await open(d);
  s.authorRole = "one"; s.noteTemplates = { A: "x" };
  // The save begins with "one"; "two" is typed while history.json is being written, and goes into data.json.
  const atStart = JSON.stringify(s.authorRole);
  s.authorRole = "two";
  await st.saveCore({ ...s });
  __eq([st.savedAll(s).authorRole, atStart], [JSON.stringify("two"), JSON.stringify("one")], "the baseline is what went into the file");
  // Typed while data.json itself is being written: not in the file, so not saved.
  d.onWrite = (p) => { if (p === D) { d.onWrite = null; s.authorRole = "four"; } };
  s.authorRole = "three";
  await st.saveCore({ ...s });
  __eq([st.savedAll(s).authorRole, st.coreDirty(s)], [JSON.stringify("three"), true], "and a change made during the write still counts as unsaved");
}
// --- 0.693.1 (T3192): a setting that's gone isn't "changed" for ever
{
  const d = new Disk();
  d.f.set(D, JSON.stringify({ authorName: "Ann", defaultArchiveFolder: "Old" }));
  const { st, s } = await open(d);
  s.defaultArchiveFolder = undefined;
  __eq(st.coreDirty(s), true, "taking it out is a change");
  await st.saveCore({ ...s });
  __eq([st.coreDirty(s), "defaultArchiveFolder" in d.json(D)], [false, false], "saved once, then nothing more to save");
}
// --- 0.693.1 (T3217): a file that can't be saved is reported, and the others are
{
  const d = new Disk(base);
  const { st, s } = await open(d);
  s.focusTimer = { run: 1 }; s.snippets = [a];
  d.onWrite = (p) => { if (p.startsWith(H)) throw new Error("EBUSY"); };
  __eq([(await st.saveSplit(s)).unsaved, snips(d)], [["history.json"], [a]], "history.json is held: the snippets are saved all the same");
  d.onWrite = null;
  d.onRead = (p) => { if (p === SN) throw new Error("EBUSY"); };
  s.snippets = [a, c];
  __eq((await st.saveSplit(s)).unsaved, ["snippets/snippets.json"], "one that can't be read either");
  __eq((await st.saveSplit(s)).unsaved, ["snippets/snippets.json"], "still, while it lasts");
  d.onRead = null;
  __eq([(await st.saveSplit(s)).unsaved, snips(d), d.json(H).focusTimer], [[], [a, c], { run: 1 }], "then everything is there");
  d.onRead = (p) => { if (p === SN) throw new Error("EBUSY"); };
  __eq((await st.saveSplit(s)).unsaved, [], "a file with nothing to save isn't missed");
}
// --- 0.693.8 (M3): another device's change taken over, then undone here
{
  const d = new Disk();
  const { st, s } = await open(d);
  s.enableNoteHistory = false;
  await st.saveCore({ ...s });
  d.f.set(D, JSON.stringify({ ...d.json(D), enableNoteHistory: true, settingsSeen: { ...(d.json(D).settingsSeen as Bag), other: 1 } }));
  const disk = (await st.readCoreIfForeign())!;
  s.enableNoteHistory = disk.enableNoteHistory;
  st.fileHolds("enableNoteHistory", JSON.stringify(disk.enableNoteHistory));
  __eq(st.coreDirty(s), false, "taken over: nothing to write");
  s.enableNoteHistory = false;
  __eq([st.coreDirty(s), st.savedAll(s).enableNoteHistory], [true, "true"], "set back to what it was before: a change, to be written");
  await st.saveCore({ ...s });
  __eq([d.json(D).enableNoteHistory, st.coreDirty(s)], [false, false], "written");
}
// --- 0.693.8: the same for a split file merged by a save that then fails
{
  const d = new Disk(base);
  const { st, s } = await open(d), was = s.snippets as Bag[];
  const other = await open(d);
  other.s.snippets = [...was, { id: "z", value: "Z" }]; await other.st.saveSplit(other.s);
  s.snippets = [...was, c];
  d.onWrite = (p) => { if (p.startsWith(SN)) throw new Error("EBUSY"); };
  await st.saveSplit(s);
  d.onWrite = null;
  other.s.snippets = was; await other.st.saveSplit(other.s);
  await st.saveSplit(s);
  __eq([s.snippets, snips(d)], [[...was, c], [...was, c]], "what the other device added and removed again isn't kept as ours");
}
