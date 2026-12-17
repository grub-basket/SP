/* Merging two authors, reactions without a name, and stamps from a closed or
 * switched tab (0.667.0, review lows). */
import { creditOf, mergeAuthorIn, namesAuthor, undoCredit } from "../../src/author-merge";
import { AuthorRegistry, nameFromPages } from "../../src/author-registry";
import { AuthorshipTracker, modifiedIn } from "../../src/authorship-tracker";
import { isMyReaction, myReactionIds, toggleReaction } from "../../src/reactions";
import { TFile, TFolder } from "obsidian";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
(globalThis as any).window ??= globalThis;
(globalThis as any).document ??= {};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const A = "[[T/_authors/Ann-annann.md|Ann]]", B = "[[T/_authors/Bob-bobbob.md|Bob]]", C = "[[T/_authors/Cy-cycycy.md|Cy]]";

const run = async () => {
  { // ---------- merge (L260)
    const fm: any = { author: A, contributors: [B, A, "plain"], assignedTo: [A, B], assignedBy: A, reactions: ["👍:annann", "👍:bobbob", "❌:annann", "❌:cycycy"], attachmentReactions: ["✅:annann:T/a: b.png", "✅:bobbob:T/a: b.png", "👀:annann:x.png"], due: 1 };
    const was = JSON.stringify(fm), before = creditOf(fm);
    mergeAuthorIn(fm, "annann", "bobbob", () => B);
    __eq(fm, { author: B, contributors: ["plain"], assignedTo: [B], assignedBy: B, reactions: ["👍:bobbob", "❌:bobbob", "❌:cycycy"], attachmentReactions: ["✅:bobbob:T/a: b.png", "👀:bobbob:x.png"], due: 1 }, "merged everywhere, each person once");
    __eq(namesAuthor(fm, "annann"), false, "nothing names the old one");
    const after = creditOf(fm);
    fm.reactions = [...fm.reactions, "🎉:cycycy"]; fm.contributors = ["plain", C];
    undoCredit(fm, before, after);
    __eq([fm.author, fm.assignedBy, fm.reactions.includes("👍:annann"), fm.reactions.includes("🎉:cycycy"), fm.contributors.includes(A), fm.contributors.includes(C)], [A, A, true, true, true, true], "undo: back, with what came since kept");
    const same: any = JSON.parse(was); const b2 = creditOf(same); mergeAuthorIn(same, "annann", "bobbob", () => B); undoCredit(same, b2, creditOf(same));
    __eq(same, JSON.parse(was), "undo with nothing since: exactly as it was");
    const old: any = { reactions: { "👍": ["annann", "cycycy"] } }, b3 = creditOf(old); mergeAuthorIn(old, "annann", "bobbob", () => B); const a3 = creditOf(old);
    old.reactions = [...old.reactions, "🎉:cycycy"]; undoCredit(old, b3, a3);
    __eq([...old.reactions].sort(), ["🎉:cycycy", "👍:annann", "👍:cycycy"].sort(), "reactions in the old form survive the undo");
    __eq([{ reactions: ["👍:annann"] }, { assignedBy: A }, { attachmentReactions: ["👍:annann:x"] }, { author: B }, {}].map((m) => namesAuthor(m, "annann")), [true, true, true, false, false], "found by a reaction or an assignment alone");
    const plain: any = { author: B }; mergeAuthorIn(plain, "annann", "bobbob", () => B);
    __eq(plain, { author: B }, "a note without the old author keeps its properties");
  }
  { // ---------- registry (L257, L258)
    const disk = JSON.stringify({ version: 1, authors: { bob1: { id: "bob1", name: "Bob", firstSeen: "a", lastSeen: "a", renames: [] } } });
    const reg = new AuthorRegistry({ vault: { adapter: { read: async () => disk, exists: async () => true, mkdir: async () => {}, write: async () => {} } } } as any, "P");
    await reg.load();
    __eq(reg.get("constructor"), null, "Object's own names aren't authors");
    reg.record({ id: "constructor", name: "Con" }); reg.record({ id: "constructor", name: "Conny" });
    __eq([reg.get("constructor")?.name, reg.all().length], ["Conny", 2], "and can be one");
    const pages = [{ name: "Robert", mtime: 2 }, { name: "Bob", mtime: 1 }];
    __eq([nameFromPages(pages), nameFromPages([...pages].reverse()), nameFromPages([])], ["Robert", "Robert", ""], "two pages, one name, in any order");
  }
  { // ---------- reactions (L226, L261, L299)
    const note = Object.assign(new TFile(), { path: "T/n.md" }) as TFile, stack: any[] = [];
    const fm: any = {}; let painted: any = null, saved = 0;
    const mk = (settings: any): any => ({
      noteFolder: "T", markFmSelfWrite() {}, repaintReactions: (_: string, m: any) => { painted = { ...m }; },
      plugin: { settings, persistSettingsQuiet: async () => { saved++; }, getUndoStack: () => ({ push: (e: any) => stack.push(e) }) },
      app: { vault: { getAbstractFileByPath: (p: string) => (p === note.path ? note : null) }, workspace: { getLeavesOfType: () => [] }, metadataCache: { getFileCache: () => null }, fileManager: { processFrontMatter: async (_: any, fn: any) => { await sleep(1); fn(fm); } } },
    });
    const ann = mk({ authorName: "", authorId: "" }), bob = mk({ authorName: "", authorId: "" }), node: any = { id: "n", file: note };
    await toggleReaction(ann, node, "👍"); await toggleReaction(bob, node, "👍");
    __eq([fm.reactions?.length, saved], [2, 2], "two people without a name: two reactions");
    await toggleReaction(ann, node, "👍");
    __eq([fm.reactions?.length, painted["👍"]?.[0] === bob.plugin.settings.authorId], [1, true], "taking one back leaves the other");
    await Promise.all([toggleReaction(ann, node, "🎉"), toggleReaction(ann, node, "🎉")]);
    __eq(fm.reactions.filter((x: string) => x.startsWith("🎉")), [], "two quick clicks: on and off, with the cache behind");
    const n = stack.length; await toggleReaction(bob, node, "👀"); note.path = "T/renamed.md";
    await stack[n].undo(); __eq(fm.reactions.some((x: string) => x.startsWith("👀")), false, "undo after a rename");
    await stack[n].redo(); __eq(fm.reactions.some((x: string) => x.startsWith("👀")), true, "redo after a rename");
    fm.reactions = ["👍:local"];
    await toggleReaction(ann, node, "👍"); __eq(fm.reactions, undefined, "an old one without an id can be taken back");
    __eq([isMyReaction(["local"], myReactionIds(mk({ authorName: "Ann", authorId: "annann" }))), myReactionIds(mk({ authorName: "Ann", authorId: "annann" }))], [false, ["annann"]], "with a name it isn't taken for one's own");
  }
  // ---------- stamps
  const T = AuthorshipTracker as any; T.CONTRIB_DEBOUNCE_MS = 40; T.EXTERNAL_QUIESCENCE_MS = 30;
  const strip = (s: string) => s.replace(/^---\n[\s\S]*?\n---\n/, "");
  const M1 = "2026-01-01T00:00:00Z", M2 = "2026-01-02T00:00:00Z", raw = (mod: string, body: string) => `---\nid: x\nmodified: "${mod}"\n---\n${body}`;
  const world = (pages: string[] = []) => {
    const files = new Map<string, any>(), hist: any[] = [], made: string[] = [], stack: any[] = [];
    const dir = Object.assign(new TFolder(), { path: "Team/_authors", children: pages.map((name) => Object.assign(new TFile(), { name, path: `Team/_authors/${name}` })) });
    const host: any = {
      noteFolder: "Team", ensureFolder: async () => {}, debouncedRender() {}, markFmSelfWrite() {}, clearFmSelfWrite() {}, stripFrontmatter: strip, tree: { idForPath: () => "x" },
      getActionTargets: () => [...files.values()].map((n) => ({ file: n.f })),
      plugin: { settings: { authorName: "Me", authorId: "meme12" }, followingFolder: (f: string) => () => f, linkRewriteQuiet: new WeakMap(), captureNoteHistory: (_f: any, _b: string, a: any) => hist.push(a?.name ?? null), authorRegistry: { record() {} }, buildAuthorStub: () => "", getUndoStack: () => ({ push: (e: any) => stack.push(e) }) },
      app: {
        workspace: { activeLeaf: null, getLeavesOfType: () => [] },
        vault: { adapter: { exists: async (p: string) => dir.children.some((c: any) => c.path === p) }, create: async (p: string) => { made.push(p); }, getAbstractFileByPath: (p: string) => (p === dir.path ? dir : dir.children.find((c: any) => c.path === p) ?? files.get(p)?.f ?? null), cachedRead: async (f: any) => files.get(f.path).raw },
        metadataCache: { getFileCache: (f: any) => ({ frontmatter: files.get(f.path)?.fm }) },
        fileManager: { processFrontMatter: async (f: any, fn: any) => { fn(files.get(f.path).fm); } },
      },
    };
    const t = new AuthorshipTracker(host);
    const add = (p: string, fm: any = {}) => { const f = Object.assign(new TFile(), { path: p }); files.set(p, { f, raw: raw(M1, "one"), fm: { author: A, modified: M1, ...fm } }); t.seedKnownBody(p, "one", M1); return files.get(p); };
    const move = (n: any, to: string) => { const from = n.f.path; files.delete(from); n.f.path = to; files.set(to, n); t.handleRename(from, to); };
    return { t, add, move, hist, host, made, stack };
  };
  const mine = (n: any) => (n.fm.contributors ?? []).some((c: string) => c.includes("meme12"));
  __eq([modifiedIn(raw(M1, "x")), modifiedIn("---\r\nmodified: 2026\r\n---\r\nx"), modifiedIn("no properties\nmodified: x"), modifiedIn("---\nid: a\n---\nmodified: x")], [M1, "2026", null, null], "the edit time in the text");
  { // L296
    const w = world(), n = w.add("Team/close.md"); n.raw = raw(M1, "one two"); w.t.noteModify(n.f, true, false);
    await sleep(5); w.t.dispose(); await sleep(150);
    __eq([mine(n), w.hist, (w.t as any).knownBodies.size], [true, ["Me"], 0], "tab closed right after an edit: stamped, then let go");
    const x = world(), a = x.add("Team/a.md"), b = x.add("Team/b.md"), read = x.host.app.vault.cachedRead; let first = true;
    x.host.app.vault.cachedRead = async (f: any) => { if (f === b.f && !first) await sleep(60); if (f === b.f) first = false; return read(f); };
    a.raw = raw(M1, "a two"); b.raw = raw(M1, "b two"); x.t.noteModify(b.f, true, false); x.t.noteModify(a.f, true, false);
    await sleep(5); x.t.dispose(); await sleep(300);
    __eq([mine(a), mine(b), (x.t as any).knownBodies.size], [true, true, 0], "two edited notes, one read slowly: both stamped");
  }
  { // L297
    const w = world(), n = w.add("Team/top.md"), o = w.add("Team/over.md");
    n.raw = raw(M2, "one, Ann"); n.fm.modified = M2; w.t.noteModify(n.f, false, false); await sleep(5);
    n.raw = raw(M2, "one, Ann, me"); w.t.noteModify(n.f, true, false); await sleep(150);
    __eq([mine(n), w.hist], [true, ["Me"]], "typed on top of a teammate's stamped edit: mine");
    o.raw = raw(M1, "one, me"); w.t.noteModify(o.f, true, false); await sleep(5);
    o.raw = raw(M2, "one, Ann"); o.fm.modified = M2; w.t.noteModify(o.f, false, false); await sleep(150);
    __eq(mine(o), false, "theirs over mine: not mine");
    // 0.707.0: a plugin that keeps `modified` itself, in a second save after the edit
    const l = w.add("Team/linted.md");
    l.raw = raw(M1, "one, me"); w.t.noteModify(l.f, true, false); await sleep(5);
    l.raw = raw(M2, "one, me"); l.fm.modified = M2; w.t.noteModify(l.f, true, false); await sleep(150);
    __eq(mine(l), true, "a plugin moved the edit time after my edit: mine");
    const q = w.add("Team/theirs.md");
    q.raw = raw(M1, "one, me"); w.t.noteModify(q.f, true, false); await sleep(5);
    q.raw = raw(M2, "one, me"); q.fm.modified = M2; w.t.noteModify(q.f, false, false); await sleep(150);
    __eq(mine(q), false, "stamped on another computer: not stamped again");
    // 0.707.0: a note first looked at because of a property write
    const z = w.add("Team/first.md"); w.hist.length = 0;
    for (const m of ["knownBodies", "knownMods"]) (w.t as any)[m].delete("Team/first.md");
    w.t.sawPropsWrite(z.f); await sleep(5); z.raw = raw(M1, "one, me"); w.t.noteModify(z.f, true, false); await sleep(150);
    __eq([mine(z), w.hist], [true, ["Me"]], "its next edit has a version and is mine");
  }
  { // L298, L301
    const w = world(["Old-Me-meme12.md"]), n = w.add("Team/away.md"); n.raw = raw(M1, "two"); w.t.noteModify(n.f, true, false);
    await sleep(5); w.host.noteFolder = "Other"; await sleep(150);
    __eq([n.fm.contributors, w.made], [["[[Team/_authors/Old-Me-meme12.md|Me]]"], []], "folder switched meanwhile: the note's own folder, and the page that's there");
    __eq(w.t.currentAuthorLink()?.path, "Other/_authors/Me-meme12.md", "no page yet: the name's own");
  }
  { // L275
    const w = world(), a = w.add("Team/c1.md", { author: "" }), b = w.add("Team/c2.md"), c = w.add("Team/c3.md"), d = w.add("Team/c4.md", { contributors: "[[T/_authors/Cy-cycycy.md|Cy]]" });
    await (w.t as any).claimAuthorship({ scope: "selection", contributorMode: true });
    __eq([a.fm.author.includes("meme12"), mine(b), mine(c), d.fm.contributors.length], [true, true, true, 2], "claimed");
    c.raw = raw(M1, "edited"); w.t.noteModify(c.f, true, false); a.raw = raw(M1, "edited"); w.t.noteModify(a.f, true, false); await sleep(150);
    w.move(b, "Team/c2-renamed.md");
    await w.stack[0].undo();
    __eq([a.fm.author, mine(a), mine(b), mine(c), d.fm.contributors], ["", true, false, true, "[[T/_authors/Cy-cycycy.md|Cy]]"], "undone, also after a rename; what was edited since still names me");
  }
};
await run();
export {};
