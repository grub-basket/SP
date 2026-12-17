/* 0.712.0: after a lock no other note still has the title in the links Stashpad keeps
 * (children, parentLink and the OKF ones), on every route, and they come back with it.
 * 0.712.2: nor any recovery file, also after a restart. */
(globalThis as any).window ??= globalThis;
if (!(globalThis as any).window.localStorage) Object.defineProperty((globalThis as any).window, "localStorage", { value: { getItem: () => null, setItem: () => undefined }, configurable: true });
import { fakeApp } from "./fake-app";
import StashpadPlugin from "../../src/main";
import { inLockBatch } from "../../src/lock-batch";
import { dropLinks, LockedLinks, linkTarget, namedBy, stillNamedMessage } from "../../src/locked-links";
import { LockedRecoveryNames, stillInRecoveryMessage } from "../../src/locked-recovery-names";
import { setNotifySink } from "../../src/notify";
import { deletePlaintextSubtree } from "../../src/encryption-ops";
import { FrontmatterSyncQueue } from "../../src/frontmatter-sync";
import { forgetRecentFiles } from "../../src/recent-files";
import { scrubRecentFiles } from "../../src/secure-convert-run";
import { pathInCopy, StructureSnapshotStore } from "../../src/structure-snapshot";
import { TreeIndex } from "../../src/tree-index";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

// What a link names.
for (const [link, want] of [["[[S/a-1|x]]", "S/a-1"], ["[[a-1.md#h]]", "a-1"], ["[My (a)](../S/my%20%28a%29.md)", "S/my (a)"], ["[x](<S/b c.md>)", "S/b c"], ["[x](a%.md)", "a%"], ["text", null], [4, null], [null, null]] as const) __eq(linkTarget(link), want, `the link ${link}`);
const named = namedBy(["S/a-1.md", "T/a-1.md", "S/zz.md"]);
__eq([named("S/a-1"), named("a-1"), named("T/a-1"), named("U/a-1"), named("z"), named("xa-1")], ["S/a-1.md", "S/a-1.md", "T/a-1.md", null, null, null], "the whole path or its end, never a part of a name");
{
  const fm: any = { children: ["[[S/a]]", "[[S/b]]"], okfChildren: ["[a](a.md)"], parentLink: "[[S/a]]", okfParent: "[b](b.md)", related: "[[S/a]]", title: "a" };
  __eq([dropLinks(fm, (t) => /(^|\/)a$/.test(t)), fm, dropLinks(fm, (t) => t === "q")], [true, { children: ["[[S/b]]"], okfParent: "[b](b.md)", related: "[[S/a]]", title: "a" }, false], "only Stashpad's own link properties");
}

const K = crypto.getRandomValues(new Uint8Array(32)), T = "zebra-plan";
const note = (id: string, parent: string | null, more = ""): string => `---\nid: "${id}"\nparent: ${parent}\n${more}---\n${id}\n`;
const real = { set: globalThis.setTimeout, clear: globalThis.clearTimeout };
let clock = 0; const now = Date.now; Date.now = () => now() + clock; // `tick` lets the time pass
let timers: { n: number; ms: number; fn: () => void }[] = [], n = 0;
const said: string[] = [];
setNotifySink({ show: (m: any) => { if (m.message.includes("name of a note")) said.push(m.message); return null; } } as any);

const world = async (o: { hide?: boolean; off?: boolean } = {}) => {
  timers = []; const f = fakeApp(), app = f.app as any; f.mkdirs("S/Sub"); f.mkdirs("S/archive");
  f.putText("S/Home.md", note("__root__", null, `children:\n  - "[[S/${T}-aaaa]]"\n  - "[[S/other-zzzz]]"\n`));
  f.putText(`S/${T}-aaaa.md`, note("aaaa", "__root__", `parentLink: "[[S/Home]]"\nchildren:\n  - "[[S/kid-bbbb]]"\n  - "[[S/Sub/far-cccc]]"\n`));
  f.putText("S/kid-bbbb.md", note("bbbb", "aaaa", `parentLink: "[[S/${T}-aaaa]]"\n`));
  f.putText("S/Sub/far-cccc.md", note("cccc", "aaaa", `parentLink: "[[S/${T}-aaaa]]"\nokfParent: "[Zebra plan](../${T}-aaaa.md)"\n`));
  f.putText("S/other-zzzz.md", note("zzzz", "__root__", `children: []\n`));
  f.putText("S/mine.md", `---\nchildren:\n  - "[[S/${T}-aaaa]]"\n---\nmy own note`);
  app.metadataCache.getFileCache = (q: any) => (f.files.has(q.path) && q.path.endsWith(".md") ? { frontmatter: f.fm(q.path) } : null);
  app.metadataCache.getFirstLinkpathDest = (l: string) => [...f.files.keys()].filter((p) => p === `${l}.md` || p.endsWith(`/${l}.md`)).map((p) => app.vault.getAbstractFileByPath(p))[0] ?? null;
  app.metadataCache.on = app.vault.on = () => ({}); app.workspace.iterateAllLeaves = () => undefined;
  const local = new Map<string, unknown>(); app.loadLocalStorage = (k: string) => local.get(k) ?? null; app.saveLocalStorage = (k: string, v: unknown) => { if (v == null) local.delete(k); else local.set(k, v); };
  const ad = app.vault.adapter, put = ad.write; let refuseSnaps = false;
  ad.write = async (p: string, t: string) => { if (refuseSnaps && p.includes("stashpad-structure")) throw new Error("EBUSY"); return put.call(ad, p, t); };
  const wrote: string[] = [], pf = app.fileManager.processFrontMatter; let refuse = "";
  app.fileManager.processFrontMatter = async (q: any, fn: any) => { if (q.path === refuse) throw new Error("EBUSY"); const was = f.text(q.path); await pf(q, fn); if (f.text(q.path) !== was) wrote.push(q.path); };
  const x: any = Object.create(StashpadPlugin.prototype), none = (): undefined => undefined;
  const own = {
    undoStacks: new Map(), app, settings: { lockedSubtrees: [], folderEncPrefs: { S: { encryptFilenames: !!o.hide, archiveEncryptFilenames: !!o.hide, trashEncryptFilenames: !!o.hide } }, writeRecoveryLinks: !o.off, reEncryptWatch: [] },
    notifications: { show: (m: any) => { said.push(m.message); return null; } }, secureFolderOf: () => null, secureOrConvertingFolderOf: () => null, isArchiveFolder: () => false, refreshOpenViewsForFolder: none, newLog: () => ({ append: async () => undefined }),
    ensureFolderUnlocked: async () => new Uint8Array(K), pendingEncBlobs: new Set(), goneEncBlobs: new Set(), stillReadable: { add: none }, lockRecords: { add: none }, replies: { wentAway: none, unlocked: none }, saveSettings: async () => undefined,
    encryption: { isConfigured: () => true, hasFolderKey: () => true, isFolderUnlocked: () => true, recheckFolderKeyOnDisk: async () => true, whenKeysReady: async () => undefined, folderKeyEntry: () => ({ keyId: "k" }), folderPathByKeyId: () => "S" },
    findOrphanedCompanions: () => [], isFileObscured: () => false, noteTitleIn: () => "a", reEncryptDisplayTitle: () => "a", restoringTrash: new Set(), parentHereIn: () => async () => true, stashpadFolderTest: () => (d: string) => d === "S", splitCopyHasTwin: async () => false,
    versions: { packing: () => false }, vaultIndexing: () => false, discoverStashpadFolders: () => ["S"],
    structureStore: new StructureSnapshotStore(app), history: undefined, putHistory: undefined, watchReEncrypt: none, unwatchReEncrypt: none, foldContainerForTrashBlob: () => null,
  };
  for (const [k, value] of Object.entries(own)) Object.defineProperty(x, k, { value, writable: true, configurable: true });
  Object.defineProperty(x, "links", { value: new LockedLinks(x), configurable: true });
  // The recovery file beside them, both copies, and one more write that waits.
  const shape = () => ({ aaaa: { parent: null, path: `S/${T}-aaaa.md`, title: "Zebra plan" }, zzzz: { parent: null, path: "S/other-zzzz.md" } });
  const snaps = (): string[] => [...f.files.keys()].filter((p) => p.includes("stashpad-structure") && f.text(p)!.toLowerCase().includes("zebra"));
  for (const b of [1, 2]) { x.structureStore.schedule("S", shape); if (b) await x.structureStore.flush("S"); }
  const has = (): string[] => [...f.files.keys()].filter((p) => p.endsWith(".md") && p !== "S/mine.md" && f.text(p)!.toLowerCase().includes("zebra")).sort();
  const lock = async (id = "aaaa", opts: any = {}): Promise<string> => { x.history = undefined; const r = await x.lockNoteSubtree("S", id, null, { silent: true, leaveElsewhere: true, ...opts }); return r.blobPath; };
  const tick = async (): Promise<number[]> => { x.history ??= { lockRunning: () => false }; const due = timers.splice(0); clock += Math.max(0, ...due.map((t) => t.ms)); for (const t of due) t.fn(); for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); return due.map((t) => t.ms); };
  /** The plugin is loaded again, with what this device kept. */
  const restart = (): void => { x.links.stop(); timers = []; Object.defineProperty(x, "links", { value: new LockedLinks(x), configurable: true }); };
  return { f, x, app, has, snaps, lock, tick, wrote, local, restart, refuseSnaps: (on: boolean) => { refuseSnaps = on; }, refuse: (p: string) => { refuse = p; }, kids: (p = "S/Home.md") => f.fm(p).children, up: (p: string) => f.fm(p).parentLink };
};

const run = async (): Promise<void> => {
  (globalThis as any).window.setTimeout = (fn: () => void, ms: number) => { timers.push({ n: ++n, ms, fn }); return n; };
  (globalThis as any).window.clearTimeout = (id: number) => { timers = timers.filter((t) => t.n !== id); };
  const OLD = ["S/Home.md", "S/Sub/far-cccc.md"];
  // Every route: no file still has it, and nothing else changed.
  for (const hide of [true, false]) for (const off of [false, true]) for (const [route, go] of [
    ["a lock", (w: any) => w.lock()],
    ["a batch", (w: any) => inLockBatch(w.x, async (batch) => { await w.lock("aaaa", { batch }); __eq(w.kids().length, 2, "the note above is written once, at the end"); await w.lock("zzzz", { batch }); })],
    ["Encrypt all and the idle timer", (w: any) => { w.x.reEncryptWatching = () => [{ folder: "S", rootId: "aaaa", title: hide ? "" : "a", count: 2, via: "unlock" }]; w.x.archivedPlainNotesIn = () => []; w.x.lockedRootsOnDisk = () => () => new Set(); w.x.foldersToEncrypt = () => []; return inLockBatch(w.x, (b) => w.x.collectEncryptAllCandidates()[0].run(b)); }],
    ["an encrypted archive", (w: any) => w.lock("aaaa", { blobFolder: "S/archive" })],
    ["an encrypted delete", async (w: any) => { w.f.files.delete("S/Sub/far-cccc.md"); __eq(!!(await w.x.encryptDeleteSubtree("S", "aaaa")), true, "deleted"); }],
  ] as const) {
    const w = await world({ hide, off }), name = `${route}${hide ? ", name hidden" : ""}${off ? ", links off" : ""}`;
    __eq(w.has().filter((p: string) => OLD.includes(p)), OLD, "it starts with the title in them");
    await go(w);
    __eq(hide ? w.snaps() : [], [], `${name}: nor in the recovery file`);
    __eq([w.has(), w.kids()], [[], route === "a batch" ? undefined : ["[[S/other-zzzz]]"]], name);
    __eq([w.wrote.filter((p: string) => p === "S/Home.md").length, w.f.text("S/mine.md")!.includes(T)], [1, true], `${name}: written once; a note that isn't Stashpad's stays as it is`);
  }
  // Home is written even when Obsidian hasn't read its links yet.
  {
    const w = await world(), was = w.app.metadataCache.getFileCache;
    w.app.metadataCache.getFileCache = (q: any) => { const c = was(q); if (q.path === "S/Home.md") delete c.frontmatter.children; return c; };
    await w.lock(); __eq(w.kids(), ["[[S/other-zzzz]]"], "a list Obsidian hasn't read yet");
  }
  // A name another note has too: that link works, so it stays.
  {
    const w = await world(); w.f.putText(`S/Sub/${T}-aaaa.md`, "x"); w.f.putText("S/other-zzzz.md", note("zzzz", "__root__", `parentLink: "[[${T}-aaaa]]"\n`));
    await w.lock(); __eq(w.up("S/other-zzzz.md"), `[[${T}-aaaa]]`, "a link to a file that is there stays");
  }
  // A write that fails: tried again, and said when the name is hidden.
  for (const hide of [true, false]) {
    const w = await world({ hide }); said.length = 0; timers = []; const warn = console.warn; console.warn = () => undefined;
    w.refuse("S/Home.md"); await w.lock();
    __eq([w.has(), said.splice(0), w.f.files.has(`S/${T}-aaaa.md`)], [["S/Home.md"], hide ? [stillNamedMessage(1)] : [], false], "the note is locked, and it's said without the title");
    __eq([(await w.tick()).filter((m) => m), said.splice(0)], [[LockedLinks.AGAIN_MS[0]], []], "tried again, said once");
    w.refuse(""); __eq([await w.tick(), w.has(), timers.length], [[LockedLinks.AGAIN_MS[1]], [], 0], "then it works, and that's the end of it");
    const v = await world({ hide }); v.refuse("S/Home.md"); await v.lock(); said.length = 0;
    const waits: number[] = []; for (let i = 0; i < 9 && timers.length; i++) waits.push(...(await v.tick()).filter((m) => m));
    __eq([waits, said.splice(0)], [[...LockedLinks.AGAIN_MS], []], "it stops in the end");
    await inLockBatch(v.x, async () => undefined); __eq([said.splice(0), v.local.size > 0], [[], true], "a batch that takes nothing says nothing; it stays owed");
    console.warn = warn;
  }
  // Never while a note is being locked; nothing after the plugin is off.
  {
    const w = await world(), warn = console.warn; console.warn = () => undefined; timers = [];
    w.refuse("S/Home.md"); await w.lock(); w.refuse(""); console.warn = warn;
    w.x.history = { lockRunning: () => true };
    __eq([await w.tick(), w.has(), timers.length], [[LockedLinks.AGAIN_MS[0]], ["S/Home.md"], 1], "it waits for the lock");
    w.x.history = { lockRunning: () => false }; w.x.links.stop(); __eq([timers.length, (w.x.links.cameBack("S", ["x"]), timers.length)], [0, 0], "stopped");
  }
  // Back: unlock, and the trash, plain and encrypted.
  for (const off of [false, true]) for (const route of ["unlock", "trash", "plain trash"]) {
    const w = await world({ off }); timers = [];
    if (route !== "unlock") w.f.files.delete("S/Sub/far-cccc.md");
    const blob = route === "unlock" ? await w.lock() : route === "plain trash" ? (await deletePlaintextSubtree(w.app, "S", "aaaa" as any, "2026-12-16T00:00:00Z", "S/trash")).blobPath : await w.x.encryptDeleteSubtree("S", "aaaa");
    w.f.putText("S/Home.md", note("__root__", null, `children:\n  - "[[S/other-zzzz]]"\n`)); // as an ordinary delete leaves it
    if (route === "unlock") await w.x.unlockBundleCore(blob, new Uint8Array(K)); else __eq((await w.x.restoreDeletedAtOnce(blob, { silent: true })).ok, true, "restored");
    __eq(await w.tick(), [LockedLinks.BACK_MS], "a moment later");
    const back = [...w.f.files.keys()].find((p) => p.includes("aaaa"))!;
    __eq([back, (w.kids() as string[]).length, w.f.fm(back).id], [`S/${T}-aaaa.md`, off ? 1 : 2, "aaaa"], `${route}: in the list above it again${off ? ", unless the links are off" : ""}`);
    if (route === "unlock" && !off) __eq(w.up("S/Sub/far-cccc.md"), `[[S/${T}-aaaa]]`, "and those under it point at it");
  }
  // What came back names one that is locked by now.
  {
    const w = await world(), parent = await w.lock("aaaa"); w.f.putText("S/kid-bbbb.md", note("bbbb", "aaaa", `parentLink: "[[S/${T}-aaaa]]"\n`));
    __eq(!!parent, true, "locked"); timers = [];
    w.x.links.cameBack("S", ["bbbb"]); await w.tick(); __eq(w.up("S/kid-bbbb.md"), undefined, "its link goes");
  }
  // A tab whose tree is behind doesn't write the link back.
  {
    const w = await world(), tree: any = new TreeIndex(w.app); tree.rebuild("S");
    const q = new FrontmatterSyncQueue(w.app, () => tree); await w.lock();
    q.schedule("__root__" as any); q.schedule("cccc" as any); await q.flush();
    __eq(w.has(), [], "nor does a tab that hasn't seen it go");
  }
  await later();
};
/** 0.712.2. */
const later = async (): Promise<void> => {
  const warn = console.warn; console.warn = () => undefined;
  const entry = (p: string) => ({ parent: null, path: p, title: "Zebra plan" });
  const flush = async (w: any, d: string, shape: object): Promise<void> => { w.x.structureStore.schedule(d, () => shape); await w.x.structureStore.flush(d); };
  // Every recovery file that can name it: above its folder, and another Stashpad it was in.
  for (const [what, at] of [["dragged into the archive, then locked there", "S/archive"], ["hidden from a tab on the Stashpad inside", "S/Sub"]] as const) {
    const w = await world({ hide: true }), path = `${at}/${T}-aaaa.md`; w.f.mkdirs("T"); w.f.mkdirs("U");
    w.x.discoverStashpadFolders = () => ["S", "S/Sub", "S/archive", "T", "U"];
    const old = w.f.text(`S/${T}-aaaa.md`)!; for (const p of [`S/${T}-aaaa.md`, "S/kid-bbbb.md", "S/Sub/far-cccc.md"]) w.f.files.delete(p); w.f.putText(path, old);
    for (const d of [at, at, "T", "T"]) await flush(w, d, { aaaa: entry(d === "T" ? `T/${T}-aaaa.md` : path), zzzz: { parent: null, path: "S/other-zzzz.md" } });
    await flush(w, "S", { aaaa: entry(path) }); w.x.structureStore.schedule("S", () => ({ aaaa: entry(path) })); // one more waits
    w.f.putText("U/.stashpad-structure.json", JSON.stringify({ version: 1, notes: { other: { parent: null, path: "U/lost.md", title: "Zebra of mine" } } }));
    const mine = w.f.text("U/.stashpad-structure.json");
    __eq(w.snaps().length, 7, "they all have it");
    await w.x.lockNoteSubtree(at, "aaaa", null, { silent: true, leaveElsewhere: true, hideTitle: true });
    __eq(w.snaps().filter((p) => p.startsWith("S/")), [], `${what}: when the lock is done, its own folder and those above it are clean`);
    await w.tick(); __eq([w.snaps(), w.f.text("U/.stashpad-structure.json"), w.local.size, timers.length], [["U/.stashpad-structure.json"], mine, 0, 0], `${what}: then none of them has it, and another note's entry stays`);
    await w.x.structureStore.flush("S"); __eq(w.snaps(), ["U/.stashpad-structure.json"], `${what}: nor by the one that waited`);
    for (let i = 0; i < 2; i++) { await flush(w, "S", { zzzz: { parent: null, path: "S/other-zzzz.md" } }); __eq(w.snaps(), ["U/.stashpad-structure.json"], `${what}: nor after the next write`); }
  }
  { // The Stashpad above is found by the path too: the list of them can be behind.
    const w = await world({ hide: true }), path = `S/Sub/${T}-aaaa.md`; w.x.discoverStashpadFolders = () => [];
    w.f.putText(path, w.f.text(`S/${T}-aaaa.md`)!); w.f.files.delete(`S/${T}-aaaa.md`); w.f.files.delete("S/kid-bbbb.md"); w.f.files.delete("S/Sub/far-cccc.md"); await flush(w, "S", { aaaa: entry(path) });
    await w.x.lockNoteSubtree("S/Sub", "aaaa", null, { silent: true, leaveElsewhere: true, hideTitle: true }); __eq(w.snaps(), [], "above it");
  }
  // A recovery file that can't be written: tried again, and said.
  {
    const w = await world({ hide: true }); said.length = 0; timers = []; w.refuseSnaps(true); await w.lock();
    __eq([w.snaps().length > 0, w.has(), said.splice(0)], [true, [], [stillInRecoveryMessage(w.snaps().length)]], "the recovery file: said");
    await w.tick(); __eq([said, timers.map((t) => t.ms)], [[], [LockedRecoveryNames.AGAIN_MS[0]]], "said once");
    w.refuseSnaps(false); await w.tick(); __eq([w.snaps(), timers.length, said, w.local.size], [[], 0, [], 0], "and done the next time");
    const z = await world({ hide: true }); z.refuseSnaps(true); await z.lock();
    for (let start = 0; start < 3; start++) { said.length = 0; z.restart(); z.x.links.atStart(); let n = 0; while (timers.length && n < 30) { await z.tick(); n++; } await inLockBatch(z.x, async () => undefined); await z.lock("zzzz").catch(() => ""); while (timers.length && n < 60) { await z.tick(); n++; } __eq([said.length, z.local.size], [1, 1], "one that can never be written: one notice per start, and it stays owed"); }
    const v = await world(); v.refuseSnaps(true); said.length = 0; timers = []; await v.lock(); __eq([said, timers.length], [[], 0], "a name that isn't hidden may stay there");
  }
  // Obsidian is closed while something is left.
  for (const what of ["a link", "a recovery file", "both"]) {
    const w = await world({ hide: true }); timers = []; if (what !== "a recovery file") w.refuse("S/Home.md"); if (what !== "a link") w.refuseSnaps(true); await w.lock();
    const kept = JSON.stringify([...w.local.values()]); __eq([w.local.size > 0, /zebra|\.md|kid-|far-/i.test(kept), kept.includes("aaaa")], [true, false, true], `${what}: kept without a title or a file name`);
    w.restart(); w.refuse(""); w.refuseSnaps(false); w.x.links.atStart();
    let busy = true; w.x.vaultIndexing = () => busy; await w.tick(); if (what !== "a recovery file") __eq([w.has().length > 0, w.local.size > 0, timers.length], [true, true, 1], `${what}: links not before Obsidian has read the vault`);
    busy = false; await w.tick(); __eq([w.has(), w.snaps(), w.kids(), w.local.size, timers.length], [[], [], ["[[S/other-zzzz]]"], 0, 0], `${what}: done at the next start`);
    w.restart(); w.x.links.atStart(); __eq(timers.length, 0, "and then nothing is left");
  }
  { // It was unlocked before that: its links work, so they stay.
    const w = await world({ hide: true }); timers = []; w.refuse("S/Home.md"); const blob = await w.lock(); await w.x.unlockBundleCore(blob, new Uint8Array(K)); await flush(w, "S", { aaaa: entry(`S/${T}-aaaa.md`) });
    w.restart(); w.refuse(""); w.x.links.atStart(); await w.tick(); __eq([w.kids(), w.local.size], [[`[[S/${T}-aaaa]]`, "[[S/other-zzzz]]"], 0], "unlocked since: left alone"); __eq(w.snaps().length > 0, true, "and so does its place in the recovery file");
  }
  // Notes that came back and that Obsidian reads slowly, or that can't be written yet.
  const back = async (): Promise<Awaited<ReturnType<typeof world>>> => { const w = await world(), blob = await w.lock(); timers = []; await w.x.unlockBundleCore(blob, new Uint8Array(K)); return w; };
  {
    const w = await back(), read = w.app.metadataCache.getFileCache; w.app.metadataCache.getFileCache = (q: any) => (q.path.includes("aaaa") ? null : read(q));
    for (let i = 0; i < 5; i++) __eq([await w.tick(), timers.length], [[LockedLinks.BACK_MS], 1], "looked for again");
    w.app.metadataCache.getFileCache = read; await w.tick(); __eq([w.kids().length, w.up("S/Sub/far-cccc.md"), timers.length], [2, `[[S/${T}-aaaa]]`, 0], "written once Obsidian has read them");
    const v = await back(), r = v.app.metadataCache.getFileCache; v.app.metadataCache.getFileCache = (q: any) => (q.path.includes("kid-") ? null : r(q));
    let n = 0; while (timers.length && n < 99) { await v.tick(); n++; } __eq([n, v.kids().length], [LockedLinks.BACK_LOOKS, 2], "one that never shows up doesn't hold up the others");
  }
  {
    const w = await back(); w.refuse("S/Home.md"); await w.tick(); __eq([w.kids().length, timers.map((t) => t.ms)], [1, [LockedLinks.AGAIN_MS[0]]], "a write that fails");
    w.refuse(""); await w.tick(); __eq([w.kids().length, timers.length], [2, 0], "is done the next time");
    const v = await back(); v.refuse("S/Home.md"); let n = 0; while (timers.length && n < 99) { await v.tick(); n++; } __eq(n, 1 + LockedLinks.AGAIN_MS.length, "and not for ever");
  }
  { // Locked again before its links were back.
    const w = await back(); await w.lock(); await w.tick(); __eq([w.has(), timers.length], [[], 0], "locked again: not waited for");
  }
  { // A whole folder being packed holds the timers, like a lock.
    const w = await back(); let busy = true; w.x.versions = { packing: () => busy }; await w.tick(); __eq([w.kids().length, timers.length], [1, 1], "packing: it waits"); busy = false; await w.tick(); __eq(w.kids().length, 2, "then it goes on");
  }
  { // An encrypted delete waits for what is being written, so it doesn't leave a note that changes.
    const w = await world(); w.f.files.delete("S/Sub/far-cccc.md"); let free = (): void => undefined, done = false; w.x.links.busy = new Promise<void>((r) => { free = r; });
    const p = w.x.encryptDeleteSubtree("S", "aaaa").then(() => { done = true; }); for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    __eq([done, w.f.files.has(`S/${T}-aaaa.md`)], [false, true], "it waits"); free(); await p; __eq([done, w.has()], [true, []], "and goes on");
    const v = await world(); v.f.files.delete("S/Sub/far-cccc.md");
    await inLockBatch(v.x, async (batch) => { for (const id of ["aaaa", "zzzz"]) await v.x.encryptDeleteSubtree("S", id, undefined, batch); __eq(v.kids().length, 2, "not one by one"); });
    __eq([v.kids(), v.wrote.filter((p: string) => p === "S/Home.md").length], [undefined, 1], "several at once write the note above them once");
  }
  __eq([stillNamedMessage(2).includes("of 2 other notes, because those files"), stillInRecoveryMessage(1).includes("in 1 recovery file of Stashpad's, because that file")], [true, true], "what is said");
  await third();
  console.warn = warn;
};
/** 0.712.3. */
const third = async (): Promise<void> => {
  const LIVE = ".stashpad-structure.json", PREV = ".stashpad-structure.prev.json", other = { zzzz: { parent: null, path: "S/other-zzzz.md" } };
  const snap = (folder: string, notes: object): string => JSON.stringify({ schema: 1, folder, updated: "2026-12-16", notes });
  const aaaa = (p: string) => ({ aaaa: { parent: null, path: p, title: "Zebra plan" } });
  // A lock reads the recovery files of its own folder and above it, however many Stashpads there are.
  for (const many of [1, 40]) {
    const w = await world({ hide: true }), all = Array.from({ length: many }, (_, i) => (i ? `F${i}` : "S")), ad = w.app.vault.adapter; w.x.discoverStashpadFolders = () => all;
    for (const d of all.slice(1)) { w.f.mkdirs(d); for (const b of [LIVE, PREV]) w.f.putText(`${d}/${b}`, snap(d, aaaa(`S/${T}-aaaa.md`))); }
    const ops: string[] = []; for (const k of ["read", "exists", "write"]) { const was = ad[k].bind(ad); ad[k] = (p: string, ...a: any[]) => { if (p.includes("stashpad-structure")) ops.push(p); return was(p, ...a); }; }
    await w.lock(); __eq([ops.filter((p) => !p.startsWith("S/")), w.snaps().filter((p) => p.startsWith("S/")), w.snaps().length], [[], [], 2 * (many - 1)], `${many}: the lock waits for its own only`);
    // Closed before the others are done: the next start does them.
    if (many > 1) { w.restart(); w.x.links.atStart(); }
    // The next lock doesn't wait while they're being done.
    let free = (): void => undefined; const gate = new Promise<void>((r) => { free = r; }), read = ad.read; if (many > 1) ad.read = async (p: string) => { if (p.startsWith("F7/")) await gate; return read(p); };
    await w.tick(); let settled = false; void w.x.links.settled().then(() => { settled = true; }); await new Promise((r) => setImmediate(r)); __eq([settled, w.local.size], [true, many > 1 ? 1 : 0], "nothing waits for it, and it's still owed");
    free(); while (timers.length || w.local.size) { await w.tick(); } __eq([w.snaps(), w.local.size], [[], 0], "all of them in the end");
  }
  { // Another lock while the others are being done: its name goes from all of them too.
    const w = await world({ hide: true }), ad = w.app.vault.adapter, all = ["S", "F1", "F2"]; w.x.discoverStashpadFolders = () => all;
    for (const d of ["F1", "F2"]) { w.f.mkdirs(d); w.f.putText(`${d}/${LIVE}`, snap(d, { ...aaaa(`S/${T}-aaaa.md`), zzzz: { parent: null, path: "S/other-zzzz.md" } })); }
    let free = (): void => undefined; const gate = new Promise<void>((r) => { free = r; }), read = ad.read; ad.read = async (p: string) => { if (p.startsWith("F2/")) await gate; return read(p); };
    await w.lock(); await w.tick(); const next = w.lock("zzzz"); for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); free(); await next;
    for (let i = 0; i < 9 && (timers.length || w.local.size); i++) await w.tick();
    __eq([["F1", "F2"].map((d) => /zzzz|aaaa/.test(w.f.text(`${d}/${LIVE}`)!)), w.local.size], [[false, false], 0], "both names");
  }
  { // One that can't be written: only that one is tried again.
    const w = await world({ hide: true }), ad = w.app.vault.adapter, read = ad.read, put = ad.write, seen: string[] = []; w.x.discoverStashpadFolders = () => ["S", "F1"]; w.f.mkdirs("F1"); w.f.putText(`F1/${LIVE}`, snap("F1", aaaa(`S/${T}-aaaa.md`)));
    let refuse = true; ad.write = async (p: string, t: string) => { if (refuse && p.startsWith("F1/")) throw new Error("EBUSY"); return put(p, t); };
    const warn = console.warn; console.warn = () => undefined; await w.lock(); ad.read = async (p: string) => { seen.push(p); return read(p); }; await w.tick(); await w.tick(); console.warn = warn;
    __eq([seen, timers.length], [[`F1/${LIVE}`, `F1/${LIVE}`], 1], "the clean ones aren't read again"); refuse = false; await w.tick(); __eq([w.snaps(), w.local.size], [[], 0], "then it's done");
  }
  // One that isn't whole JSON.
  const cut = `{"schema":1,"folder":"S","notes":{"aaaa":{"parent":null,"path":"S/${T}-aa`;
  for (const [what, live, prev, left] of [
    ["a cut-off earlier copy goes", snap("S", other), cut, [true, false]], ["a cut-off one goes, and the earlier copy stays", cut, snap("S", { ...other, ...aaaa(`S/${T}-aaaa.md`) }), [false, true]],
    ["both", cut, cut, [false, false]], ["one without the note stays", '{"schema":1,"notes":{"q', '{"x', [true, true]],
  ] as const) {
    const w = await world({ hide: true }); said.length = 0; w.f.putText(`S/${LIVE}`, live); w.f.putText(`S/${PREV}`, prev);
    const there = (): boolean[] => [LIVE, PREV].map((b) => w.f.files.has(`S/${b}`));
    await w.lock(); await w.tick(); __eq([there(), said.length, w.local.size], [[true, true], 0, 1], `${what}: not at the first look, nor a moment later, and nothing is said`);
    // Closed in between: it takes two looks again.
    if (prev === cut) { w.x.structureStore = new StructureSnapshotStore(w.app); w.restart(); w.x.links.atStart(); await w.tick(); __eq([there(), /zebra|S\//i.test(JSON.stringify([...w.local]))], [[true, true], false], `${what}: a new start looks twice too`); }
    let n = 0; while (timers.length && n < 30) { await w.tick(); n++; } __eq([there(), w.snaps(), said.length, w.local.size, w.x.structureStore.unreadable.size], [[...left], [], 0, 0, 0], `${what}: and that's the end of it`);
    if (live !== cut || prev === cut) continue;
    w.f.putText("S/lost.md", "no properties"); w.f.putText(`S/${PREV}`, snap("S", { lost: { parent: null, path: "S/lost.md" } }));
    w.x.structureStore.schedule("S", () => other); await w.x.structureStore.flush("S");
    __eq([Object.keys(JSON.parse(w.f.text(`S/${LIVE}`)!).notes).sort(), w.f.text(`S/${PREV}`)!.includes("lost")], [["lost", "zzzz"], true], "the next one is built on the earlier copy");
  }
  // Read while a sync service is still writing it: before the id, or after it.
  for (const end of [20, -5]) {
    const w = await world({ hide: true }), full = snap("S", { ...other, ...aaaa(`S/${T}-aaaa.md`) }); said.length = 0;
    w.f.putText(`S/${LIVE}`, full.slice(0, end)); await w.lock(); w.f.putText(`S/${LIVE}`, full.slice(0, end - 1)); clock += 5000; await w.tick(); __eq(w.f.files.has(`S/${LIVE}`), true, "other content starts over");
    w.f.putText(`S/${LIVE}`, full); let n = 0; while (timers.length && n < 30) { await w.tick(); n++; }
    __eq([JSON.parse(w.f.text(`S/${LIVE}`)!).notes, w.snaps(), said.length, w.local.size, w.x.structureStore.unreadable.size], [other, [], 0, 0, 0], "whole by then: kept, without the name");
  }
  { // Closed partway through a batch.
    const w = await world({ hide: true }), was = w.x.links; clock += 5000;
    await inLockBatch(w.x, async (batch) => { await w.lock("aaaa", { batch }); __eq([w.snaps().length > 0, was === w.x.links, [...w.local.keys()].length], [true, true, 2], "owed from the first note on"); w.restart(); w.x.links.atStart(); await w.tick(); });
    while (timers.length) await w.tick(); __eq([w.snaps(), w.local.size], [[], 0], "done at the next start");
  }
  // Put back in two folders: the slow one doesn't use up the tries of the other.
  {
    const w = await world(), blob = await w.lock(); timers = []; await w.x.unlockBundleCore(blob, new Uint8Array(K)); const warn = console.warn; console.warn = () => undefined;
    w.refuse("S/Home.md"); w.x.links.cameBack("T", ["slow"]); let i = 0; for (; i < 20; i++) { const due = timers.filter((t) => t.ms === LockedLinks.BACK_MS); timers = timers.filter((t) => t.ms !== LockedLinks.BACK_MS); const rest = timers; timers = due; await w.tick(); timers.push(...rest); }
    __eq(timers.map((t) => t.ms).sort(), [LockedLinks.BACK_MS, LockedLinks.AGAIN_MS[0]].sort(), "each has its own wait"); w.refuse(""); await w.tick(); __eq(w.kids().length, 2, "and the other is written"); console.warn = warn;
  }
  { // At a start: a link to a note sync hasn't brought yet.
    const w = await world({ hide: true }); w.refuse("S/Home.md"); await w.lock(); w.refuse(""); w.restart();
    w.f.putText("S/Home.md", note("__root__", null, `children:\n  - "[[S/${T}-aaaa]]"\n  - "[[S/Meeting notes]]"\n  - "[[S/other-zzzz]]"\n`)); w.x.links.atStart(); await w.tick();
    __eq(w.kids(), ["[[S/Meeting notes]]", "[[S/other-zzzz]]"], "only the one that was locked goes");
  }
  { // A folder copied outside Stashpad, with its recovery file.
    const w = await world({ hide: true }); w.f.mkdirs("T/Sub"); w.x.discoverStashpadFolders = () => ["S", "T"];
    w.f.putText(`T/Sub/${T}-aaaa.md`, "lost its properties"); const notes = { ...aaaa(`S/Sub/${T}-aaaa.md`), gone: { parent: null, path: "S/x.md" } };
    w.f.putText(`T/${LIVE}`, snap("S", notes)); w.f.putText(`T/${PREV}`, snap("S", aaaa(`S/${T}-aaaa.md`)));
    await w.lock(); await w.tick(); __eq([JSON.parse(w.f.text(`T/${LIVE}`)!).notes, JSON.parse(w.f.text(`T/${PREV}`)!).notes], [notes, {}], "the entry of a file that is there stays, one without a file goes");
    __eq([pathInCopy("S/Sub/a.md", "S", "T"), pathInCopy("S2/a.md", "S", "T"), pathInCopy("a.md", undefined, "T")], ["T/Sub/a.md", "T/a.md", "T/a.md"], "where it is in the copy");
  }
  // Obsidian's list of recent files.
  for (const hide of [true, false]) for (const del of [false, true]) {
    const w = await world({ hide }); if (del) w.f.files.delete("S/Sub/far-cccc.md"); let saves = 0;
    const list = ["S/other-zzzz.md", `S/${T}-aaaa.md`, "S/gone-before.md", "S/kid-bbbb.md"], mark = { items: [{ type: "file", path: `S/${T}-aaaa.md` }] };
    w.app.workspace.recentFileTracker = { lastOpenFiles: list }; w.app.workspace.requestSaveLayout = () => { saves++; }; w.app.internalPlugins = { plugins: { bookmarks: { instance: { ...mark, removeItem: () => { mark.items.length = 0; } } } } };
    if (del) await w.x.encryptDeleteSubtree("S", "aaaa"); else await w.lock(); for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
    __eq([list, saves, mark.items.length], [hide ? ["S/other-zzzz.md", "S/gone-before.md"] : ["S/other-zzzz.md", `S/${T}-aaaa.md`, "S/gone-before.md", "S/kid-bbbb.md"], hide ? 1 : 0, 1], `recent files${del ? ", an encrypted delete" : ""}${hide ? ", name hidden" : ""}: only what was taken; bookmarks stay`);
  }
  {
    const w = await world(), list: unknown[] = ["S/Home.md", "S/nope.md", "X/nope.md", 4]; w.app.workspace.requestSaveLayout = () => undefined; w.app.workspace.recentFileTracker = { lastOpenFiles: list };
    const p = forgetRecentFiles(w.app, (x) => x.startsWith("S/")); list.unshift("new.md"); await p; __eq(list, ["new.md", "S/Home.md", "X/nope.md", 4], "one that is there stays, and one added meanwhile");
    await scrubRecentFiles(w.app, "S", true); __eq(list, ["new.md", "X/nope.md", 4], "a folder that became secure: there or not");
    w.app.workspace.recentFileTracker = undefined; await forgetRecentFiles(w.app, () => true); w.app.workspace.recentFileTracker = { lastOpenFiles: ["S/nope.md"] }; w.app.workspace.requestSaveLayout = undefined; await forgetRecentFiles(w.app, () => true);
  }
};
await run().finally(() => { (globalThis as any).window.setTimeout = real.set; (globalThis as any).window.clearTimeout = real.clear; });
