/* Whose edit it is, and a note's history when its file is renamed elsewhere
 * (0.653.42, phase 2 review (p) round 3). */
import { beingSynced, onlyLinksDiffer, RecentRenames, savedByThisApp } from "../../src/edit-origin";
import { AuthorshipTracker } from "../../src/authorship-tracker";
import { mergeHistory, NoteHistoryStore } from "../../src/note-history";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
(globalThis as any).window ??= globalThis;
(globalThis as any).document ??= {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

__eq([{}, { saving: 0 }, { saving: 1 }, { saving: false }, { saving: true }].map(savedByThisApp), [true, false, true, false, true], "Obsidian's save marker, a flag or a count; none = ours");
{
  const app = (syncStatus?: unknown, syncingPath: unknown = "a.md") => ({ internalPlugins: { plugins: { sync: { instance: { syncStatus, syncingPath } } } } });
  __eq([beingSynced(app("Downloading a.md"), "a.md"), beingSynced(app("Merging a.md"), "a.md"), beingSynced(app("Uploading a.md"), "a.md"), beingSynced(app("Downloading b.md", "b.md"), "a.md"), beingSynced(app(), "a.md"), beingSynced({}, "a.md"), beingSynced({ internalPlugins: { plugins: { sync: { instance: null } } } }, "a.md")],
    [true, true, false, false, false, false, false], "Obsidian Sync writing this note, not another or an upload");
}
__eq(onlyLinksDiffer("see [[old-a|A]] and [x](old.md)", "see [[new-a|A]] and [x](new.md)\n"), true, "only the links moved");
__eq(onlyLinksDiffer("see [[old-a]]", "see [[new-a]] now"), false, "a real edit too");
{
  const r = new RecentRenames(); r.add("Old/a.md", "New/a.md"); r.add("Old/b.md", "New/b.md");
  __eq([r.linkedFrom("x.md", { "x.md": { "Old/a.md": 1 } }, {}), r.linkedFrom("x.md", {}, { "x.md": { "Old/a": 1 } }), r.linkedFrom("x.md", {}, { "x.md": { A: 1 } }), r.linkedFrom("x.md", {}, { "x.md": { ab: 1 } }), r.linkedFrom("New/b.md", { "Old/b.md": { "New/a.md": 1 } }, {}), r.linkedFrom("x.md", { "x.md": { "c.md": 1 } }, {})],
    [true, true, true, false, true, false], "links to something just renamed, resolved or not, from a note renamed itself");
}

// ---------- credit
const ANN = "[[Team/_authors/Ann-annann.md|Ann]]";
function world() {
  const files = new Map<string, { f: any; fm: any; body: string }>(), hist: (string | null)[] = [];
  const host: any = {
    noteFolder: "Team", getActionTargets: () => [], ensureFolder: async () => {}, debouncedRender() {}, markFmSelfWrite() {}, clearFmSelfWrite() {},
    stripFrontmatter: (s: string) => s, tree: { idForPath: () => "x" },
    plugin: { settings: { authorName: "Me", authorId: "meme12" }, followingFolder: (f: string) => () => f, linkRewriteQuiet: new WeakMap(), captureNoteHistory: (_f: any, _b: string, a: any) => hist.push(a?.name ?? null), authorRegistry: { record() {} }, buildAuthorStub: () => "" },
    app: {
      workspace: { activeLeaf: null, getLeavesOfType: () => [] },
      vault: { adapter: { exists: async () => true }, create: async () => {}, getAbstractFileByPath: (p: string) => files.get(p)?.f ?? null, cachedRead: async (f: any) => files.get(f.path)!.body },
      metadataCache: { getFileCache: (f: any) => ({ frontmatter: files.get(f.path)?.fm }) },
      fileManager: { processFrontMatter: async (f: any, fn: any) => { fn(files.get(f.path)!.fm); } },
    },
  };
  const t = new AuthorshipTracker(host);
  const add = (p: string, body: string, fm: object = {}) => { const f = { path: p }; files.set(p, { f, body, fm: { author: ANN, modified: "2026-01-01T00:00:00Z", ...fm } }); t.seedKnownBody(p, body, "2026-01-01T00:00:00Z"); return files.get(p)!; };
  return { t, add, hist, host };
}
const T = AuthorshipTracker as any; T.CONTRIB_DEBOUNCE_MS = 40; T.EXTERNAL_QUIESCENCE_MS = 30;
const credited = (n: any) => [!!n.fm.contributors?.length, n.fm.modified !== "2026-01-01T00:00:00Z"];

// ---------- history
function disk(delay = 0) {
  const m = new Map<string, string>(), d = () => sleep(delay);
  const has = (p: string) => m.has(p) || !p.endsWith(".jsonl");
  const adapter = { exists: async (p: string) => { await d(); return has(p); }, read: async (p: string) => { await d(); if (!m.has(p)) throw new Error("gone"); return m.get(p)!; }, write: async (p: string, s: string) => { await d(); m.set(p, s); }, remove: async (p: string) => { await d(); m.delete(p); }, mkdir: async () => {} };
  const s = new NoteHistoryStore({ vault: { adapter } } as any, () => 40);
  const bodies = (p: string) => (m.get(p) ?? "").split("\n").filter(Boolean).map((l) => JSON.parse(l).b);
  return { s, at: (f: string) => bodies(`${f}/.stashpad/history/aaaaaa.jsonl`), live: () => bodies("F/.stashpad/history/aaaaaa.jsonl"), parked: () => bodies("F/.stashpad/history/_trashed/aaaaaa.jsonl") };
}

const run = async () => {
  { // 0.677.3: the folder was renamed between the edit and the late stamp
    const w = world(), b = w.add("Team/b.md", "one"), made: string[] = []; let now = "Team";
    w.host.ensureFolder = async (p: string) => { made.push(p); }; w.host.plugin.followingFolder = () => () => now;
    b.body = "two"; w.t.noteModify(b.f, true, false); now = "Club";
    await sleep(120);
    __eq([made, credited(b)], [["Club/_authors"], [true, true]], "a renamed folder: the author page goes in it, not in the old one");
  }
  { // 0.677.2: the note's folder was merged away between the edit and the late stamp
    const w = world(), b = w.add("Team/b.md", "one"), made: string[] = [];
    w.host.ensureFolder = async (p: string) => { made.push(p); };
    b.body = "two"; w.t.noteModify(b.f, true, false);
    w.host.app.vault.getAbstractFileByPath = () => null;
    await sleep(120);
    __eq([made, w.hist, credited(b)], [[], [], [false, false]], "a note that's gone: no stamp, and its old folder isn't made again");
  }
  {
    const w = world(), b = w.add("Team/b.md", "see [[old]]");
    b.body = "see [[new]]"; w.t.noteModify(b.f, true, true); await sleep(120);
    __eq([credited(b), w.hist], [[false, false], []], "a rewritten link credits nobody");
    b.body = "see [[new]] and more"; w.t.noteModify(b.f, true, false); await sleep(120);
    __eq([credited(b), w.hist], [[true, true], ["Me"]], "the next real edit here does");
  }
  {
    const w = world(), b = w.add("Team/b.md", "see [[old]]");
    b.body = "mine, see [[old]]"; w.t.noteModify(b.f, true, false);
    w.host.plugin.linkRewriteQuiet.set(b.f, Date.now() + 5000);
    b.body = "mine, see [[new]]"; w.t.noteModify(b.f, true, true); await sleep(120);
    __eq(credited(b), [true, true], "an edit waiting for its stamp keeps it through a link rewrite");
    const c = w.add("Team/c.md", "see [[old]]");
    c.body = "typed, see [[new]]"; w.t.noteModify(c.f, true, true); await sleep(160);
    __eq(credited(c), [true, true], "text changed as well as the link: an edit");
    // 0.707.0: and with a teammate's edit waiting for its version
    const d = w.add("Team/d.md", "see [[old]]"); w.hist.length = 0;
    d.body = "Bob's, see [[old]]"; w.t.noteModify(d.f, false, false); await sleep(5);
    d.body = "Bob's, see [[new]]"; w.t.noteModify(d.f, true, true); await sleep(160);
    __eq([credited(d), w.hist], [[false, false], [null]], "only the link was mine: still his");
    d.body = "Bob's 2, see [[new]]"; w.t.noteModify(d.f, false, false); await sleep(5);
    d.body = "Bob's 2 and mine, see [[newer]]"; w.t.noteModify(d.f, true, true); await sleep(160);
    __eq(credited(d), [true, true], "text typed on top, saved together with the link: mine");
    const e = w.add("Team/e.md", "see [[old]]"); w.hist.length = 0; // its stamp is being made when the links change
    e.body = "mine, see [[old]]"; w.t.noteModify(e.f, true, false); await sleep(5);
    clearTimeout((w.t as any).contribTimers.get("Team/e.md")); (w.t as any).contribTimers.delete("Team/e.md");
    e.body = "mine, see [[new]]"; w.t.noteModify(e.f, true, true); await sleep(160);
    __eq([credited(e), w.hist], [[true, true], ["Me"]], "the edit still gets its version");
  }
  {
    const w = world(), c = w.add("Team/c.md", "one");
    c.body = "one two"; w.t.noteModify(c.f, false, false); await sleep(120);
    __eq([credited(c), w.hist], [[false, false], [null]], "an edit that only arrived: version kept, nobody credited, nothing written");
    c.body = "one two three"; w.t.noteModify(c.f, true, false); await sleep(120);
    __eq([credited(c), w.hist], [[true, true], [null, "Me"]], "mine on top of it is mine");
    const d = w.add("Team/d.md", "one", { contributors: "[[Team/_authors/Bob-bobbob.md|Bob]]" });
    d.body = "two"; w.t.noteModify(d.f, true, false); await sleep(120);
    __eq(d.fm.contributors?.length, 2, "a contributor written as plain text stays");
    w.host.plugin.settings.authorName = ""; w.host.plugin.settings.authorId = "";
    const e = w.add("Team/e.md", "one"); e.body = "two"; w.t.noteModify(e.f, false, false); await sleep(120);
    __eq(credited(e)[1], true, "no name set: the edit time still moves");
  }
  {
    const w = world(), c = w.add("Team/c.md", "one");
    c.body = "one two"; w.t.noteModify(c.f, false, false); await sleep(10);
    w.t.noteModify(c.f, true, false); await sleep(120);
    __eq([credited(c), w.hist], [[false, false], [null]], "properties written here after someone else's edit arrived: not my edit");
    w.t.noteModify(c.f, true, false); await sleep(10);
    c.body = "one two three"; w.t.noteModify(c.f, false, false); await sleep(120);
    __eq([credited(c), w.hist], [[false, false], [null, null]], "nor when the properties came first");
    c.body = "theirs"; w.t.noteModify(c.f, false, false); await sleep(10);
    c.body = "theirs and mine"; w.t.noteModify(c.f, true, false); await sleep(10);
    w.t.noteModify(c.f, true, false); await sleep(120);
    __eq(credited(c), [true, true], "text typed here on top of it is mine");
  }
  { // 0.653.46: text on disk nobody here had noticed, written back with a property
    const w = world(), a = w.add("Team/pa.md", "one"), b = w.add("Team/pb.md", "one");
    a.body = "one, and Bob's"; w.t.noteModify(a.f, true, false, true); await sleep(120);
    b.body = "one, and Bob's"; w.t.sawPropsWrite(b.f); await sleep(10); w.t.noteModify(b.f, true, false); await sleep(120);
    __eq([credited(a), credited(b), w.hist], [[false, false], [false, false], [null, null]], "a pin, or a colour and then a pin: not my edit");
    a.body += " and mine"; w.t.noteModify(a.f, true, false); await sleep(10); w.t.noteModify(a.f, true, false, true); await sleep(120);
    __eq(credited(a), [true, true], "typed here, then pinned: mine");
  }
  { // 0.707.0: a colour, a due date, a tick… only say "that was us": nothing may be lost by it
    const w = world(), a = w.add("Team/qa.md", "one");
    a.body = "one, and Bob's"; w.t.sawPropsWrite(a.f); await sleep(160);
    __eq([credited(a), w.hist], [[false, false], [null]], "someone's text that went back with a property: kept as a version, not mine");
  }
  { // 0.707.3: the same with no name set: no edit time either
    const w = world(), a = w.add("Team/nn.md", "one"); w.host.plugin.settings.authorName = "";
    a.body = "one, and Bob's"; w.t.sawPropsWrite(a.f); await sleep(10); w.t.handleRename("Team/nn.md", "Team/nn.md"); await sleep(150);
    __eq([credited(a), w.hist], [[false, false], [null]], "no name: the version is kept, the note isn't written to");
    a.body = "one, and Bob's, and mine"; w.t.noteModify(a.f, true, false); await sleep(160);
    __eq([credited(a), w.hist], [[false, true], [null, null]], "no name: an edit made here still moves the edit time");
    const b = w.add("Team/no.md", "one");
    b.body = "Bob's"; w.t.sawPropsWrite(b.f); await sleep(5); b.body = "Bob's and mine"; w.t.noteModify(b.f, true, false); await sleep(160);
    __eq(credited(b), [false, true], "no name: typed on top before the version was kept, too");
  }
  { // 0.707.0: two tabs on one folder, and only one of them saw the edit being made
    const w = world(), a = w.add("Team/two.md", "one"), other = new AuthorshipTracker(w.host);
    other.seedKnownBody("Team/two.md", "one", "2026-01-01T00:00:00Z");
    a.body = "two"; other.sawPropsWrite(a.f); await sleep(30); w.t.noteModify(a.f, true, false); await sleep(160);
    __eq([credited(a), w.hist], [[true, true], [null, "Me"]], "the tab that did still credits it");
  }
  { // 0.707.1: that version had nobody's name: it gets one
    const files = new Map<string, string>(), adapter = { exists: async (p: string) => files.has(p), read: async (p: string) => files.get(p)!, write: async (p: string, t: string) => { files.set(p, t); }, mkdir: async () => { /* */ } };
    const fresh = () => new NoteHistoryStore({ vault: { adapter } } as any, () => 40), me = { id: "me", name: "Me" }, names = async () => (await h.read("T", "n")).map((e) => [e.b, e.n]);
    files.set("T", ""); let h = fresh();
    await h.capture("T", "n", "one", null); await h.capture("T", "n", "two", null); const t = (await h.read("T", "n"))[1].t;
    await h.sign("T", "n", "other", me); __eq(await names(), [["one", ""], ["two", ""]], "not this text: left alone");
    h = fresh(); await h.read("T", "n"); await h.sign("T", "n", "two\n", me); __eq([await names(), (await h.read("T", "n"))[1].t], [[["one", ""], ["two", "Me"]], t], "signed, with its time");
    await h.sign("T", "n", "two", { id: "bob", name: "Bob" }); __eq((await names())[1], ["two", "Me"], "never over another name");
    const was = files.get("T/.stashpad/history/n.jsonl"); await h.capture("T", "n", "two", null); __eq(files.get("T/.stashpad/history/n.jsonl"), was, "seen again: nothing written");
  }
  { // 0.707.0: "Update links?" can wait for an answer longer than the marks last
    const keep = RecentRenames.KEEP_MS; RecentRenames.KEEP_MS = 20;
    const r = new RecentRenames(), hit = () => r.linkedFrom("x.md", { "x.md": { "b.md": 1 } }, {}); let answer = (): void => { /* */ };
    r.add("a.md", "b.md", new Promise<void>((ok) => { answer = ok; })); await sleep(50); __eq(hit(), true, "still asked: kept");
    answer(); await sleep(5); __eq(hit(), true, "answered: the links are being written"); await sleep(40); __eq(hit(), false, "then it runs out");
    r.add("a.md", "b.md", Promise.reject(new Error("x"))); await sleep(5); __eq(hit(), true, "a failed update counts as the end"); await sleep(40); __eq(hit(), false, "too");
    r.add("a.md", "b.md"); await sleep(40); __eq(hit(), false, "nothing to wait for: as before"); RecentRenames.KEEP_MS = keep;
  }
  {
    const h = disk(), G = () => h.at("G");
    await h.s.capture("F", "aaaaaa", "v1", null); await h.s.moveTo("F", "G", "aaaaaa");
    await sleep(2); await h.s.capture("F", "aaaaaa", "v2", null); await h.s.moveTo("F", "G", "aaaaaa");
    __eq([h.live(), G()], [[], ["v1", "v2"]], "moved onto versions already there: both kept");
    await h.s.moveTo("G", "F", "aaaaaa"); await sleep(2); await h.s.capture("F", "aaaaaa", "v2", null);
    __eq([h.live(), G()], [["v1", "v2"], []], "and back again, nothing doubled");
  }
  __eq(mergeHistory([{ t: 1, a: "", n: "", b: "a" }, { t: 3, a: "", n: "", b: "c" }], [{ t: 3, a: "", n: "", b: "c" }, { t: 2, a: "", n: "", b: "b" }], 2).map((e) => e.b), ["b", "c"], "two histories as one, newest kept");
  for (const delay of [0, 5]) {
    const h = disk(delay);
    for (const b of ["v1", "v2", "v3"]) { await h.s.capture("F", "aaaaaa", b, null); await sleep(2); }
    void h.s.trashHistory("F", "aaaaaa"); await h.s.restoreHistory("F", "aaaaaa");
    __eq([h.live(), h.parked()], [["v1", "v2", "v3"], []], `deleted and back at once (${delay} ms disk): history stays`);
    await h.s.trashHistory("F", "aaaaaa"); await h.s.capture("F", "aaaaaa", "v4", null);
    await h.s.trashHistory("F", "aaaaaa");
    __eq(h.parked(), ["v1", "v2", "v3", "v4"], "parked twice: merged");
    await h.s.capture("F", "aaaaaa", "v5", null); await h.s.restoreHistory("F", "aaaaaa");
    __eq([h.live(), h.parked()], [["v1", "v2", "v3", "v4", "v5"], []], "put back beside newer versions: merged");
  }
  {
    (NoteHistoryStore as any).TRASH_DELAY_MS = 20;
    const h = disk(); await h.s.capture("F", "aaaaaa", "v1", null); let back = true;
    h.s.trashSoon("F", "aaaaaa", () => back); h.s.trashSoon("F", "aaaaaa", () => back); await sleep(60);
    __eq([h.live(), h.parked()], [["v1"], []], "the note came back: not parked");
    back = false; h.s.trashSoon("F", "aaaaaa", () => back); await sleep(60);
    __eq([h.live(), h.parked()], [[], ["v1"]], "really deleted: parked");
  }
};
await run();
