/* Earlier versions of ordinary notes (src/vault-versions.ts, 0.690.0, RL-11). */
import { fakeApp } from "./fake-app";
import { TFile } from "obsidian";
import { lockRawFolder, unlockRawFolder, readDeletedMeta } from "../../src/encryption-ops";
import { HistorySweep } from "../../src/history-sweep";
import { diffToShow, keepNewest, lineDiff, NoteHistoryStore } from "../../src/note-history";
import { goneId, inFolders, isTheNote, readGoneId, VaultVersions, versionBody, withBody } from "../../src/vault-versions";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
(globalThis as any).window ??= globalThis;
VaultVersions.QUIET_MS = 20;
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const K = crypto.getRandomValues(new Uint8Array(32)), AT = ".stashpad/history", GONE = `${AT}-deleted`;

async function world(before?: (w: ReturnType<typeof fakeApp>) => void) {
  const w = fakeApp(), app = w.app as any;
  before?.(w);
  app.metadataCache.getFileCache = (f: any) => w.files.has(f.path) ? { frontmatter: f.path.endsWith(".md") ? w.fm(f.path) : undefined } : null;
  app.vault.getAllLoadedFiles = () => [...w.files.keys(), ...w.dirs].map((p) => app.vault.getAbstractFileByPath(p));
  app.vault.process = async (f: any, fn: (t: string) => string) => { const t = fn(w.text(f.path)!); w.putText(f.path, t); return t; };
  const s = { on: true, out: [] as string[], own: true, secure: new Set<string>(), stashpads: new Set(["Team"]) };
  const h = new NoteHistoryStore(app, () => 5);
  const make = (): VaultVersions => new VaultVersions({
    app, store: () => h, on: () => s.on, leftOut: () => s.out, author: () => ({ id: "me", name: "Me" }),
    noPlain: (p) => [...s.secure].some((x) => p.startsWith(`${x}/`)),
    stashpadOn: () => s.own,
    stashpadPlace: (f) => { const id = w.fm(f.path).id as string, d = f.path.slice(0, f.path.lastIndexOf("/")); return id && s.stashpads.has(d) ? { folder: d, id } : null; },
    lockedFolder: async (m) => { const x = await readDeletedMeta(app, m.replace("stashmeta", "stashenc")); return x?.kind === "rawfolder" ? { folder: x.originalFolder!, whole: true } : { folder: m.slice(0, m.lastIndexOf("/")), whole: false }; },
    lockedWhole: async () => { const out: string[] = []; for (const p of w.files.keys()) if (p.endsWith(".stashmeta")) { const m = JSON.parse(w.text(p)!); if (m.kind === "rawfolder") out.push(m.originalFolder); } return out; },
  });
  const V = make(); await V.choosePlace(); await V.lookRound();
  const f = (p: string): TFile => app.vault.getAbstractFileByPath(p);
  /** Typed, then saved by Obsidian. */
  const type = async (p: string, text: string): Promise<void> => { const e = V.edited(f(p), () => text); await e; w.putText(p, text); await wait(45); };
  const kept = (): string[] => [...w.files.keys()].filter((p) => p.endsWith(".jsonl")).sort();
  const texts = async (p: string): Promise<string[]> => (await V.read(f(p))).map((e) => e.b);
  const move = async (a: string, b: string): Promise<void> => { w.mkdirs(b.includes("/") ? b.slice(0, b.lastIndexOf("/")) : ""); void app.vault.adapter.rename(a, b); await V.renamed(f(b), a); };
  const del = async (p: string, lock = false): Promise<void> => { w.files.delete(p); await V.deleted(p, lock); };
  const back = async (...p: string[]): Promise<void> => { for (const x of p) V.came(x); await V.match(); };
  return { back, w, app, h, V, s, f, type, kept, texts, move, del, make };
}

const run = async (): Promise<void> => {
  { // the text itself
    __eq(versionBody("---\na: 1\n---\n\nHi\n"), "Hi\n", "without properties");
    __eq(versionBody("---\n---\nHi"), "Hi", "empty properties");
    __eq(versionBody("--- x ---\nHi"), "--- x ---\nHi", "not properties");
    __eq(withBody("---\na: 1\n---\n\nHi\n", "Old"), "---\na: 1\n---\n\nOld", "another body, same properties");
    __eq([versionBody("---\na: 1\n---\n\n \n\t- one\n"), versionBody("\uFEFF\tx")], ["\t- one\n", "\tx"], "the first line keeps its indent");
    __eq([withBody("---\na: 1\n---", "Old"), withBody("\uFEFFHi", "Old")], ["---\na: 1\n---\nOld", "\uFEFFOld"], "properties that end the file stay properties");
    __eq(withBody("Hi", "Old"), "Old", "no properties");
    __eq(inFolders("Private/x/a.md", ["private"]), true, "in a left-out folder, capitals aside");
    __eq(inFolders("Private2/a.md", ["Private", ""]), false, "not a name that starts the same");
    __eq(readGoneId("a~b.md~1734300000000"), { path: "a~b.md", at: 1734300000000 }, "a deleted note's path and time");
    const e = (b: string) => ({ t: 1, a: "", n: "", b }), v = [e("one line"), e("one line\nsecond line\nthird line")];
    __eq(isTheNote("one line\nsecond line\nnew line", v), true, "mostly the same lines");
    __eq([isTheNote("one line", v), isTheNote("one line\nanother line", v)], [false, false], "the template alone, or with something else in it");
    const w3 = [e("a tmpl"), e("the middle"), e("the newest")];
    __eq([isTheNote("the middle", w3), isTheNote("the middle", w3, false), isTheNote("the newest", w3, false)], [true, false, true], "an earlier version: only with the same path");
    __eq(isTheNote("something else entirely", v), false, "another note");
    __eq(isTheNote("", v), false, "an empty note is nobody's");
  }
  { // saving
    const z = await world((w) => { w.putText("Plan.md", "---\na: 1\n---\nfirst"); w.putText("Deep/er/Note.md", "x"); w.putText("Team/n-aaaaaa.md", "---\nid: aaaaaa\n---\nt"); });
    await z.V.edited(z.f("Plan.md"), () => z.w.text("Plan.md")!); await wait(40);
    __eq(z.kept(), [], "a change from outside: on disk already, nothing saved");
    await z.type("Plan.md", "---\na: 1\n---\nsecond");
    __eq(await z.texts("Plan.md"), ["first", "second"], "before the first edit, and after");
    __eq((await z.V.read(z.f("Plan.md"))).map((e) => e.n), ["", "Me"], "the text before isn't put to this person's name");
    await z.type("Plan.md", "---\na: 1\n---\nthird");
    __eq(await z.texts("Plan.md"), ["first", "second", "third"], "once each");
    z.w.putText("Plan.md", "synced"); await z.type("Plan.md", "synced, typed");
    __eq(await z.texts("Plan.md"), ["first", "second", "third", "synced", "synced, typed"], "what sync brought is saved when it's typed over");
    await z.type("Plan.md", "six");
    __eq((await z.texts("Plan.md")).length, 5, "the limit counts");
    await z.type("Deep/er/Note.md", "y");
    __eq(z.kept(), [`${AT}/Deep/er/Note.md.jsonl`, `${AT}/Plan.md.jsonl`], "laid out like the vault");
    z.s.own = false; await z.type("Team/n-aaaaaa.md", "---\nid: aaaaaa\n---\nu");
    z.s.out = ["Deep"]; await z.type("Deep/er/Note.md", "z");
    z.s.out = []; z.s.on = false; await z.type("Deep/er/Note.md", "zz"); z.s.on = true;
    z.s.secure.add("Deep"); await z.type("Deep/er/Note.md", "zzz");
    __eq(z.kept().length, 2, "not for a Stashpad's note when those are off, a left-out folder, switched off, or a secure folder");
    __eq((await z.h.read("/", "Deep/er/Note.md")).map((e) => e.b), ["x", "y"], "nothing was added there");
  }
  { // putting one back
    const z = await world((w) => w.putText("Plan.md", "---\na: 1\n---\none"));
    await z.type("Plan.md", "---\na: 1\n---\ntwo");
    z.w.putText("Plan.md", "---\na: 2\n---\nthree");
    await z.V.restore(z.f("Plan.md"), "one");
    __eq(z.w.text("Plan.md"), "---\na: 2\n---\none", "the body only");
    __eq(await z.texts("Plan.md"), ["one", "two", "three", "one"], "and what it said is a version");
    z.w.hooks.failWrite = (p) => p.endsWith(".jsonl"); z.w.putText("Plan.md", "four");
    let said = ""; try { await z.V.restore(z.f("Plan.md"), "one"); } catch (e) { said = (e as Error).message; }
    __eq([z.w.text("Plan.md"), /couldn't be saved/.test(said)], ["four", true], "which comes first: without it nothing changes");
  }
  { // following
    const z = await world((w) => { w.putText("A/Plan.md", "one"); w.putText("B/Other.md", "b1"); });
    await z.type("A/Plan.md", "two"); await z.type("B/Other.md", "b2");
    await z.move("A/Plan.md", "C/Plan 2.md");
    __eq([await z.texts("C/Plan 2.md"), z.kept()], [["one", "two"], [`${AT}/B/Other.md.jsonl`, `${AT}/C/Plan 2.md.jsonl`]], "a rename and a move");
    // two notes swap names
    await Promise.all([z.move("C/Plan 2.md", "tmp.md"), z.move("B/Other.md", "C/Plan 2.md"), z.move("tmp.md", "B/Other.md")]);
    __eq([await z.texts("C/Plan 2.md"), await z.texts("B/Other.md")], [["b1", "b2"], ["one", "two"]], "two notes that swap names keep their own");
    // into a Stashpad, and out again
    z.w.putText("B/Other.md", "---\nid: bbbbbb\n---\ntwo"); await z.move("B/Other.md", "Team/o-bbbbbb.md");
    __eq([(await z.h.read("Team", "bbbbbb")).map((e) => e.b), await z.texts("Team/o-bbbbbb.md")], [["one", "two"], ["one", "two"]], "into a Stashpad: to its folder, by its id");
    z.w.files.delete("Team/o-bbbbbb.md"); z.w.putText("Out.md", "---\nid: bbbbbb\n---\ntwo"); await z.V.leftStashpad(z.f("Out.md"), "Team", "bbbbbb", false);
    __eq([await z.texts("Out.md"), z.kept()], [["one", "two"], [`${AT}/C/Plan 2.md.jsonl`, `${AT}/Out.md.jsonl`]], "and out of it");
    z.s.secure.add("Safe"); await z.move("Out.md", "Safe/Out.md");
    __eq(z.kept(), [`${AT}/C/Plan 2.md.jsonl`], "into a secure folder: gone");
  }
  { // only capitals differ, on a disk where that's one file
    const z = await world((w) => w.putText("plan.md", "one")); await z.type("plan.md", "two");
    const a = z.app.vault.adapter, real = (p: string): string => [...z.w.files.keys()].find((x) => x.toLowerCase() === p.toLowerCase()) ?? p;
    const ex = a.exists, rd = a.read, rm = a.remove; a.exists = (p: string) => ex(real(p)); a.read = (p: string) => rd(real(p)); a.remove = (p: string) => rm(real(p));
    z.w.files.delete("plan.md"); z.w.putText("Plan.md", "two"); await z.V.renamed(z.f("Plan.md"), "plan.md");
    __eq([await z.texts("Plan.md"), z.kept()], [["one", "two"], [`${AT}/Plan.md.jsonl`]], "a change of capitals keeps the versions");
  }
  { // deleting
    const z = await world((w) => { w.putText("Plan.md", "one"); w.putText("Untitled.md", "my first idea"); });
    await z.type("Plan.md", "two"); await z.type("Untitled.md", "my first idea, more");
    await z.del("Plan.md"); await z.del("Untitled.md");
    __eq(z.kept().every((p) => p.startsWith(`${GONE}/`)) && z.kept().length === 2, true, "kept apart");
    z.w.putText("Plan.md", "two"); z.w.putText("Untitled.md", "shopping: milk");
    await z.back("Plan.md", "Untitled.md");
    __eq([await z.texts("Plan.md"), await z.texts("Untitled.md")], [["one", "two"], []], "back with its note; not with a new note of the same name");
    // a rename on another device: deleted here, and there under another name
    z.w.putText("New name.md", "two"); z.V.came("New name.md"); await z.del("Plan.md"); await z.V.match();
    __eq(await z.texts("New name.md"), ["one", "two"], "found by its text (the new one first)");
    await z.del("New name.md"); z.w.putText("X/Again.md", "two"); await z.back("X/Again.md");
    __eq(await z.texts("X/Again.md"), ["one", "two"], "or after");
    await z.del("X/Again.md", true); __eq(z.kept().length, 1, "taken by a lock: gone at once");
    // a locked file from another device
    z.w.putText("D/a.md", "one"); await z.type("D/a.md", "two"); z.w.putText("E/b.md", "one"); await z.type("E/b.md", "two");
    await z.del("D/a.md"); await z.del("E/b.md");
    z.w.putText("D/x.stashenc", "x"); z.w.putText("D/x.stashmeta", "{}"); await z.V.lockedCame("D/x.stashmeta");
    __eq(z.kept().map((p) => p.split("~")[0]), [`${GONE}/E/b.md`, `${GONE}/Untitled.md`], "a locked file came beside it: gone; another folder's stays");
    z.V.stop();
  }
  { // encrypting an ordinary folder
    const z = await world((w) => { w.putText("Priv/a.md", "one"); w.putText("Priv/sub/b.md", "one"); w.putText("Other.md", "one"); w.putText("Priv/.stashkey", "{}"); });
    for (const p of ["Priv/a.md", "Priv/sub/b.md", "Other.md"]) await z.type(p, "two");
    z.w.putText("Priv/c.md", "one"); await z.type("Priv/c.md", "two"); await z.del("Priv/c.md");
    const was = z.kept();
    let failed = false; try { await z.V.packInto("Priv", async () => { throw new Error("no"); }); } catch { failed = true; }
    __eq([failed, z.kept()], [true, was], "when it fails nothing has changed");
    const r = await z.V.packInto("Priv", () => lockRawFolder(z.app, "Priv", K, undefined, "s"));
    __eq([r.packed, r.left, r.result.fileCount, r.result.unpurged, z.kept()], [2, 0, 4, [], [`${AT}/Other.md.jsonl`]], "no readable version is left, of a deleted note either");
    const u = await unlockRawFolder(z.app, r.result.blobPath, K), n = await z.V.unpackFrom(u.folder);
    __eq([n, await z.texts("Priv/a.md"), await z.texts("Priv/sub/b.md"), z.kept().length], [2, ["one", "two"], ["one", "two"], 3], "decrypted: they're back");
  }
  { // at start
    const z = await world((w) => { for (const n of ["kept", "moved", "lost", "safe"]) w.putText(`A/${n}.md`, `${n}: a line of text`); });
    for (const n of ["kept", "moved", "lost", "safe"]) await z.type(`A/${n}.md`, `${n}: a line of text\nmore of ${n}`);
    z.V.stop();
    for (const n of ["moved", "lost", "safe"]) z.w.files.delete(`A/${n}.md`);
    z.w.putText("B/moved.md", "moved: a line of text\nmore of moved"); z.w.putText("B/lost.md", "a new note that has this name");
    const old = Date.now() - 31 * 86_400_000;
    z.w.putText(`${GONE}/Old.md~${old}.jsonl`, '{"t":1,"a":"","n":"","b":"x"}\n'); z.w.putText(`${GONE}/New.md~${old + 2 * 86_400_000}.jsonl`, '{"t":1,"a":"","n":"","b":"x"}\n');
    // left in an ordinary folder by a note that was in a Stashpad
    z.w.putText("C/n-cccccc.md", "---\nid: cccccc\n---\nnow"); await z.h.capture("C", "cccccc", "then", null); await z.h.capture("C", "dddddd", "of no note", null);
    const V2 = z.make(); await V2.choosePlace();
    await V2.lookRound(); for (const d of ["A", "B", "C"]) await V2.bringIn(d, new Map([["cccccc", ["C/n-cccccc.md"]]])); V2.stop();
    const now = z.kept().map((p) => p.replace(/~\d+/, "~"));
    __eq(now, [`${GONE}/A/lost.md~.jsonl`, `${GONE}/A/safe.md~.jsonl`, `${GONE}/New.md~.jsonl`, `${AT}/A/kept.md.jsonl`, `${AT}/B/moved.md.jsonl`, `${AT}/C/n-cccccc.md.jsonl`, "C/.stashpad/history/dddddd.jsonl"].sort(), "moved while closed: found; deleted: kept apart; after 30 days: gone; left behind: brought in");
  }
  { // the clean-up of Stashpads hands a note that's an ordinary one now over
    const z = await world((w) => w.putText("C/n-cccccc.md", "---\nid: cccccc\n---\nnow"));
    await z.h.capture("Team", "cccccc", "then", null); z.w.mkdirs("Team"); z.w.putText("Team/.stashpad/history/cccccc.jsonl", '{"t":1,"a":"","n":"","b":"then"}\n');
    const s = new HistorySweep(z.app, () => z.h, () => ["Team"], async (p, folder, id) => { await z.V.leftStashpad(z.f(p), folder, id, false); return true; });
    await s.atStart(); s.stop();
    __eq(z.kept(), [`${AT}/C/n-cccccc.md.jsonl`], "moved out while Obsidian was closed");
  }
  { // moved into a secure folder on another device: a new file and a deleted one here
    const z = await world((w) => { for (const n of ["a", "b", "c", "d"]) w.putText(`A/${n}.md`, `${n} one`); });
    for (const n of ["a", "b", "c", "d"]) await z.type(`A/${n}.md`, `${n} two`);
    z.s.secure.add("Safe");
    z.w.putText("Safe/a.md", "a two"); z.V.came("Safe/a.md"); await z.del("A/a.md"); await z.V.match();
    await z.del("A/b.md"); z.w.putText("Safe/b.md", "b two"); await z.back("Safe/b.md");
    await z.del("A/c.md"); VaultVersions.SEAL_WAIT_MS = 0; z.V.sealedCame(); await z.V.match(); VaultVersions.SEAL_WAIT_MS = 20_000;
    __eq(z.kept(), [`${AT}/A/d.md.jsonl`], "the readable versions go, whichever came first, or when it's encrypted already");
    z.V.stop(); z.w.files.delete("A/d.md"); z.w.putText("Safe/d.md", "d two");
    const V2 = z.make(); await V2.choosePlace(); await V2.lookRound(); V2.stop();
    __eq(z.kept(), [], "and when that happened while Obsidian was closed");
  }
  { // an encrypted note comes in the same minute as a note renamed elsewhere, in any order
    for (const order of ["sdc", "dsc", "dcs", "csd"]) {
      const z = await world((w) => { w.putText("A/p.md", "one"); w.putText("A/q.md", "other"); });
      await z.type("A/p.md", "two"); await z.type("A/q.md", "other two"); VaultVersions.SEAL_WAIT_MS = 40;
      for (const c of order) {
        if (c === "s") z.V.sealedCame(); else if (c === "d") { await z.del("A/p.md"); await z.del("A/q.md"); } else { z.w.putText("B/p.md", "two"); z.V.came("B/p.md"); }
        await z.V.match();
      }
      await wait(60); await z.V.match(); z.V.stop(); VaultVersions.SEAL_WAIT_MS = 20_000;
      __eq([await z.texts("B/p.md"), z.kept()], [["one", "two"], [`${AT}/B/p.md.jsonl`]], `the renamed one keeps its versions, the one that isn't back loses them (${order})`);
    }
  }
  { // a whole folder renamed elsewhere: the work grows with the notes, not with their square
    const ops = async (n: number): Promise<number> => {
      const z = await world((w) => { for (let i = 0; i < n; i++) w.putText(`A/${i}.md`, `note ${i}`); });
      for (let i = 0; i < n; i++) await z.h.capture("/", `A/${i}.md`, `note ${i}`, null);
      await z.V.lookRound();
      let c = 0; const a = z.app.vault.adapter;
      for (const k of ["read", "exists", "list", "write", "rename", "remove", "stat", "mkdir"]) { const was = a[k]; a[k] = (...x: unknown[]) => { c++; return was.apply(a, x); }; }
      for (let i = 0; i < n; i++) { z.w.putText(`B/${i}.md`, `note ${i}`); z.V.came(`B/${i}.md`); }
      await Promise.all([...Array(n).keys()].map((i) => z.del(`A/${i}.md`))); await z.V.match(); z.V.stop();
      __eq([z.kept().filter((p) => p.startsWith(`${AT}/B/`)).length, await z.texts("B/7.md")], [n, ["note 7"]], "each its own");
      return c;
    };
    const a = await ops(20), b = await ops(80);
    __eq(b < a * 5, true, `four times the notes, about four times the work (${a}, ${b})`); console.log(`  disk operations: 20 notes ${a}, 80 notes ${b}`);
  }
  { // moved into a secure folder while the first save of the session waits for a slow drive
    const z = await world((w) => { w.mkdirs("Safe"); w.putText("m.md", "one"); }); z.s.secure.add("Safe");
    const a = z.app.vault.adapter, ex = a.exists; a.exists = async (p: string) => { await wait(15); return ex(p); };
    const e = z.V.edited(z.f("m.md"), () => "two", "one"); await wait(5); await z.move("m.md", "Safe/m.md"); await e; await wait(80); z.V.stop();
    __eq(z.kept(), [], "nothing readable is written after that");
  }
  { // versions a decryption couldn't bring back are the only copy
    const z = await world((w) => { w.putText("P/a.md", "now"); w.putText("P/.stashpad/vault-versions/a.md.jsonl", '{"t":1,"a":"","n":"","b":"then"}\n'); });
    const r = await z.V.packInto("P", async () => z.w.text("P/.stashpad/vault-versions/a.md.jsonl"));
    __eq([r.packed, /then/.test(String(r.result))], [1, true], "they go into the next encrypted file too");
  }
  { // the wait after an encrypted note came, when the drive is slow or fails
    const start = async () => { const z = await world((w) => { w.putText("A/p.md", "one"); w.putText("C/z.md", "zz"); }); await z.type("A/p.md", "two"); VaultVersions.SEAL_WAIT_MS = 60; VaultVersions.MATCH_MS = 20; return z; };
    const settle = async (z: Awaited<ReturnType<typeof start>>): Promise<string[]> => { await wait(250); z.V.stop(); return z.kept(); };
    let z = await start();   // it comes while a round that takes longer than the wait is reading
    const cr = z.app.vault.cachedRead; z.app.vault.cachedRead = async (f: any) => { if (f.path === "C/z.md") await wait(90); return cr(f); };
    z.V.sealedCame(); await z.del("A/p.md"); z.V.came("C/z.md"); await wait(40); z.w.putText("B/p.md", "two"); z.V.came("B/p.md");
    __eq(await settle(z), [`${AT}/B/p.md.jsonl`], "a note that comes during a long round is still found");
    z = await start();   // moving its versions fails once
    const mv = z.h.moveTo.bind(z.h); let fails = 1; z.h.moveTo = async (a: string, ...x: any[]) => a === NoteHistoryStore.GONE && fails-- > 0 ? false : (mv as any)(a, ...x);
    z.V.sealedCame(); await z.del("A/p.md"); z.w.putText("B/p.md", "two"); z.V.came("B/p.md");
    __eq(await settle(z), [`${AT}/B/p.md.jsonl`], "a move that failed is tried again, not given up");
    z = await start();   // still empty when the wait is over
    z.V.sealedCame(); await z.del("A/p.md"); z.w.putText("B/p.md", ""); z.V.came("B/p.md"); await wait(120); z.w.putText("B/p.md", "two");
    __eq(await settle(z), [`${AT}/B/p.md.jsonl`], "nor one that sync hasn't filled yet");
    z = await start();   // the minute ends before the wait does
    VaultVersions.TWIN_MS = 50; VaultVersions.SEAL_WAIT_MS = 120; z.V.sealedCame(); await wait(30); await z.del("A/p.md");
    __eq(await settle(z), [], "an encrypted note's coming counts until the wait it began is over");
    VaultVersions.TWIN_MS = 60_000; VaultVersions.SEAL_WAIT_MS = 20_000; VaultVersions.MATCH_MS = 3000;
  }
  { // leftovers that can't be brought back, and of a note renamed since
    const z = await world((w) => { for (const n of ["a", "b"]) w.putText(`P/${n}.md`, "one"); for (const n of ["a", "old"]) w.putText(`P/.stashpad/vault-versions/${n}.md.jsonl`, '{"t":1,"a":"","n":"","b":"then"}\n'); });
    await z.type("P/a.md", "two");
    const pb = z.h.putBack.bind(z.h); z.h.putBack = async (f: string, id: string, raw: string) => { if (id === "P/a.md") throw new Error("drive"); return pb(f, id, raw); };
    try { await z.V.packInto("P", async () => { throw new Error("no"); }); } catch { /* meant to */ }
    __eq([z.w.text("P/.stashpad/vault-versions/a.md.jsonl")?.includes("then"), await z.texts("P/a.md")], [true, ["one", "two"]], "a failed encryption leaves both as they were");
    const r = await z.V.packInto("P", async () => [...z.w.files.keys()].filter((p) => p.includes("vault-versions")).map((p) => [p, z.w.text(p)!] as const));
    z.h.putBack = pb;
    __eq([r.result.map(([p]) => p.split("/").pop()).sort(), z.kept()], [["a.md 2.jsonl", "a.md.jsonl", "old.md.jsonl"], []], "all of them go along");
    for (const [p, t] of r.result) z.w.putText(p, t);
    await z.V.unpackFrom("P"); __eq(await z.texts("P/a.md"), ["then", "one", "two"], "and come back as one");
  }
  { // renamed while Obsidian was closed: found by its text
    const z = await world((w) => { w.putText("A/Plan.md", "---\na: 1\n---\none"); w.putText("A/Twin.md", "one"); w.putText("A/Much.md", "m"); });
    const long = `${"line of text\n".repeat(30)}é end`;
    await z.type("A/Plan.md", `---\na: 1\n---\n${long}`); await z.type("A/Twin.md", "same"); z.V.stop();
    for (const n of ["Plan", "Twin"]) z.w.files.delete(`A/${n}.md`);
    z.w.putText("B/Plan 2027.md", `---\na: 1\n---\n\n${long}\n`); z.w.putText("B/t1.md", "same"); z.w.putText("B/t2.md", "same"); z.w.putText("B/other.md", long.replace("é", "e"));
    const V2 = z.make(); await V2.choosePlace(); await V2.lookRound(); V2.stop();
    __eq([await z.texts("B/Plan 2027.md"), z.kept().map((p) => p.replace(/~\d+/, ""))], [["one", long], [`${GONE}/A/Twin.md.jsonl`, `${AT}/B/Plan 2027.md.jsonl`]], "the one note with that text; when two have it, neither");
  }
  { // edited and then renamed on another device
    const l = (n: string): string => [1, 2, 3, 4, 5].map((i) => `${n} line ${i}`).join("\n"), T = "## Template\n## Tasks\n## Notes";
    const z = await world((w) => { w.putText("a.md", "x"); w.putText("b.md", "x"); w.putText("Daily 1.md", "x"); });
    await z.type("a.md", l("apple")); await z.type("b.md", l("pear")); await z.type("Daily 1.md", `${T}\nwent swimming\nsaw a seal\nslept well`);
    for (const n of ["a", "b", "Daily 1"]) await z.del(`${n}.md`);
    z.w.putText("pears.md", `${l("pear")}\nfrom the phone`); z.w.putText("apples.md", `${l("apple")}\nfrom the phone`); z.w.putText("Daily 2.md", T);
    z.V.sealedCame(); await z.back("pears.md", "apples.md", "Daily 2.md"); z.V.stop();
    __eq([(await z.texts("apples.md"))[1], (await z.texts("pears.md"))[1], await z.texts("Daily 2.md")], [l("apple"), l("pear"), []], "each is found by its lines; another note from the same template isn't it");
  }
  { // the same file name in another folder, from the same template
    const T = "## Goals\n## People\n## Dates", z = await world((w) => { for (const n of ["Alpha", "Beta", "Gamma"]) w.putText(`${n}/Overview.md`, T); w.putText("Untitled.md", T); });
    await z.type("Alpha/Overview.md", `${T}\nprivate alpha`); await z.type("Untitled.md", `${T}\nprivate`); z.V.stop();
    z.w.files.delete("Alpha/Overview.md"); z.w.files.delete("Gamma/Overview.md");
    const V2 = z.make(); await V2.choosePlace(); await V2.lookRound();
    __eq(await z.texts("Beta/Overview.md"), [], "it isn't the one that was deleted");
    z.w.files.delete("Untitled.md"); await V2.deleted("Untitled.md", false); z.w.putText("Untitled.md", T); V2.came("Untitled.md"); await V2.match(); V2.stop();
    __eq(await z.texts("Untitled.md"), [], "nor is a new one with the same name");
  }
  { // renames of notes without versions aren't a drive that's away
    const z = await world((w) => w.putText("n0.md", "never edited")); await z.V.lookRound(); VaultVersions.RETRY_MS = 20; let rounds = 0;
    const lr = z.V.lookRound.bind(z.V); z.V.lookRound = async () => { rounds++; return lr(); };
    for (let i = 0; i < 6; i++) await z.move(`n${i}.md`, `n${i + 1}.md`);
    await wait(80); z.V.stop(); VaultVersions.RETRY_MS = 30_000; __eq(rounds, 0, "no look round for them");
  }
  { // a read that fails for a moment
    const z = await world((w) => w.putText("r.md", "one")); await z.type("r.md", "two");
    const a = z.app.vault.adapter, rd = a.read; a.read = async (p: string) => { if (p.endsWith(".jsonl")) throw new Error("EIO"); return rd(p); };
    await z.type("r.md", "three"); a.read = rd; await z.type("r.md", "four"); z.V.stop();
    __eq((await z.texts("r.md")).slice(0, 2), ["one", "two"], "doesn't replace the versions there are");
  }
  { // many notes of about one size, with properties, and one renamed while closed
    const fm = `---\nabout: ${"x".repeat(320)}\n---\n`, z = await world((w) => w.putText("A/me.md", "one")); await z.type("A/me.md", `${fm}${"m".repeat(3000)}`); z.V.stop();
    z.w.files.delete("A/me.md"); z.w.putText("A/me2.md", `${fm}${"m".repeat(3000)}`); for (let i = 0; i < 1500; i++) z.w.putText(`N/${i}.md`, `${fm}${"n".repeat(2400 + i)}`);
    const gfc = z.app.metadataCache.getFileCache; z.app.metadataCache.getFileCache = (f: any) => ({ ...gfc(f), frontmatterPosition: { end: { offset: fm.length } } });
    const V2 = z.make(); await V2.choosePlace(); await V2.lookRound(); V2.stop();
    __eq((await z.texts("A/me2.md")).length, 2, "found without reading them all");
  }
  { // a week from a template with little else in it
    const T = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => `## Heading ${i}`).join("\n");
    const z = await world((w) => w.putText("Week 1.md", T)); await z.type("Week 1.md", `${T}\nprivate one\nprivate two`); await z.del("Week 1.md");
    z.w.putText("Week 2.md", T); await z.back("Week 2.md"); __eq(await z.texts("Week 2.md"), [], "the next one doesn't get its versions");
    z.w.putText("Week 1.md", `${T}\nprivate one\nprivate two`); await z.back("Week 1.md"); z.V.stop();
    __eq((await z.texts("Week 1.md")).length, 2, "they're there when it's put back");
  }
  { // renamed twice while the drive is away: Obsidian says nothing exists then
    const z = await world((w) => w.putText("a.md", "one")); await z.type("a.md", "two"); await z.V.lookRound(); VaultVersions.RETRY_MS = 30;
    const a = z.app.vault.adapter, ex = a.exists, rd = a.read; let away = true;
    a.exists = async (p: string) => !(away && p.startsWith(".stashpad")) && ex(p); a.read = async (p: string) => { if (away && p.startsWith(".stashpad")) throw new Error("ENOENT"); return rd(p); };
    await z.move("a.md", "b.md"); await z.move("b.md", "c.md"); await wait(100); away = false; await wait(150); z.V.stop(); VaultVersions.RETRY_MS = 30_000;
    __eq([await z.texts("c.md"), z.kept()], [["one", "two"], [`${AT}/c.md.jsonl`]], "they follow when it's back");
  }
  { // renamed while closed: long properties in Chinese; two that said the same; more than may be read
    const long = "line of text\n".repeat(9) + "end", zh = `---\ntitle: ${"\u4e2d".repeat(90)}\n---\n`;
    const z = await world((w) => { for (const n of ["zh", "t1", "t2", "cap"]) w.putText(`A/${n}.md`, "one"); });
    await z.type("A/zh.md", zh + long); for (const n of ["t1", "t2"]) await z.type(`A/${n}.md`, "the same"); z.V.stop();
    for (const n of ["zh", "t1", "t2"]) z.w.files.delete(`A/${n}.md`);
    z.w.putText("B/zh2.md", zh + long); z.w.putText("B/t.md", "the same");
    const gfc = z.app.metadataCache.getFileCache; z.app.metadataCache.getFileCache = (f: any) => ({ ...gfc(f), frontmatterPosition: f.path === "B/zh2.md" ? { end: { offset: zh.length } } : undefined });
    const V2 = z.make(); await V2.choosePlace(); await V2.lookRound(); V2.stop();
    __eq([await z.texts("B/zh2.md"), await z.texts("B/t.md"), z.kept().filter((p) => p.startsWith(GONE)).length], [["one", long], [], 2], "found; neither of two; both kept apart");
    await z.type("A/cap.md", "my text"); z.w.files.delete("A/cap.md"); z.w.putText("C/cap2.md", "my text"); z.w.putText("C/cap3.md", "my texu"); VaultVersions.MAX_READS = 1;
    const V3 = z.make(); await V3.choosePlace(); await V3.lookRound(); V3.stop(); VaultVersions.MAX_READS = 500;
    __eq(await z.texts("C/cap2.md"), [], "not all were read: not sure, so not given");
  }
  { // a rename here whose versions couldn't be moved
    const z = await world((w) => w.putText("a.md", "one")); await z.type("a.md", "two"); VaultVersions.RETRY_MS = 30;
    const mv = z.h.moveTo.bind(z.h); let fails = 2; z.h.moveTo = async (...x: any[]) => fails-- > 0 ? false : (mv as any)(...x);
    await z.move("a.md", "b.md"); await wait(200); z.V.stop(); VaultVersions.RETRY_MS = 30_000;
    __eq([await z.texts("b.md"), z.kept()], [["one", "two"], [`${AT}/b.md.jsonl`]], "tried again until it works");
  }
  { // a folder renamed in its capitals only: its old name stays among the versions
    const z = await world((w) => w.putText("proj/Plan.md", "one")); await z.type("proj/Plan.md", "two"); z.V.stop();
    z.w.files.delete("proj/Plan.md"); z.w.putText("Proj/Plan.md", "two");
    const V2 = z.make(); await V2.choosePlace();
    const r = await V2.packInto("Proj", async () => [...z.w.files.keys()].filter((p) => p.startsWith("Proj/.stashpad/")));
    __eq([r.packed, r.left, r.result, z.kept()], [1, 0, ["Proj/.stashpad/vault-versions/Plan.md.jsonl"], []], "encrypting finds them all the same");
  }
  { // saved by another device after this one listed them
    const z = await world((w) => { w.putText("A/x.md", "x"); w.putText("A/y.md", "y"); });
    for (const n of ["x", "y"]) await z.h.capture("/", `A/${n}.md`, n, null);
    z.s.secure.add("Safe"); await z.move("A/x.md", "Safe/x.md"); await z.move("A/y.md", "B/y2.md");
    __eq([z.kept(), await z.texts("B/y2.md")], [[`${AT}/B/y2.md.jsonl`], ["y"]], "they follow, or go, too");
    VaultVersions.LOOKS = 0; await z.h.capture("/", "B/q.md", "q", null); z.w.putText("B/q.md", "q");
    await z.move("B/q.md", "C/q3.md"); await z.move("C/q3.md", "D/q4.md"); await z.V.lookRound(); VaultVersions.LOOKS = 40; z.V.stop();
    __eq(await z.texts("D/q4.md"), ["q"], "a lot at once: followed after the next listing, through every step");
  }
  { // a slow drive: the editor knows what was there before
    const z = await world((w) => w.putText("s.md", "saved already"));
    await z.V.edited(z.f("s.md"), () => "typed", "the original"); z.V.stop();
    __eq(await z.texts("s.md"), ["the original"], "not what's on disk by now");
  }
  { // 0.699.0: comparing two versions
    const same = (a: string, b: string): void => {   // each side can be read back from it
      const d = lineDiff(a, b), side = (x: string): string => d.filter((r) => r.type !== x).map((r) => r.text).join("\n");
      if (side("add") !== a || side("del") !== b) throw new Error(`the rows aren't the two texts: ${JSON.stringify([a, b]).slice(0, 200)}`);
    };
    __eq(lineDiff("a\nb\nc", "a\nx\nc").map((d) => d.type[0] + d.text), ["sa", "db", "ax", "sc"], "one line changed");
    __eq(lineDiff("a", "a"), [{ type: "same", text: "a" }], "the same");
    let seed = 7; const rnd = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const text = (n: number, k: number): string => Array.from({ length: n }, () => `w${rnd(k)}`).join("\n");
    for (let i = 0; i < 400; i++) same(text(rnd(12), 5), text(rnd(12), 5));
    __eq(true, true, "any two short texts");
    const L = Array.from({ length: 20_000 }, (_, i) => i % 3 ? `line ${i}` : ""), M = [...L];
    M[0] = "new top"; M[9000] = "new middle"; M.splice(15_000, 2); M.push("new end");
    const at = Date.now(), d = lineDiff(L.join("\n"), M.join("\n")); same(L.join("\n"), M.join("\n"));
    __eq([d.filter((r) => r.type !== "same").length < 12, Date.now() - at < 3000], [true, true], "20,000 lines, changed all over: only the changes, and soon");
    same(text(5000, 50), text(5000, 50)); same("x\n".repeat(9000) + "a", "y\n".repeat(9000) + "a");
    const shown = diffToShow(d); __eq([shown.length < 200, shown.filter((r) => r.type === "skip").length >= 3, shown.filter((r) => r.type === "add").length], [true, true, d.filter((r) => r.type === "add").length], "what's drawn: the changes and what's around them");
    const all = diffToShow(lineDiff("a\n".repeat(9000), "b\n".repeat(9000))); __eq([all.length, /not shown$/.test(all[3000].text)], [3001, true], "never more than that");
    const total = (rows: { type: string; text: string }[]): number => rows.reduce((n, r) => n + (r.type === "skip" ? Number(r.text.replace(/\D/g, "")) : 1), 0);
    __eq([total(shown), total(all)], [d.length, 18_001], "every line is drawn or counted");
    __eq(diffToShow(lineDiff("a\nb", "a\nc")).length, 3, "a short one is drawn whole");
  }
  { // 0.699.0: how much is kept
    const e = (n: number) => ({ t: n, a: "", n: "", b: "x".repeat(n) });
    __eq(keepNewest([e(1), e(2), e(3)], 2).map((x) => x.t), [2, 3], "by number");
    __eq([keepNewest([e(40), e(40), e(50), e(30)], 9, 100).map((x) => x.t), keepNewest([e(1), e(200), e(300)], 9, 100).map((x) => x.t)], [[50, 30], [200, 300]], "by size, but always two");
  }
  { // 0.699.0: deleted before the first save of what was typed
    const z = await world((w) => { w.putText("q.md", "one line"); w.putText("r.md", "one line, r"); }); VaultVersions.QUIET_MS = 10_000;
    await z.V.edited(z.f("q.md"), () => "another text", "one line"); await z.del("q.md"); z.w.putText("q.md", "another text"); await z.back("q.md");
    __eq(await z.texts("q.md"), ["one line"], "put back with what was typed: its versions are back");
    let other = false; await z.V.edited(z.f("r.md"), () => other ? null : "typed", "one line, r"); other = true; await z.del("r.md");
    __eq(z.kept().filter((p) => p.includes("/r.md~")).map((p) => z.w.text(p)!.trim().split("\n").length), [1], "the editor shows another note by then: nothing of that one");
    await z.V.edited(z.f("q.md"), () => "to be encrypted", "another text"); await z.del("q.md", true); z.V.stop(); VaultVersions.QUIET_MS = 20;
    __eq(z.kept().some((p) => p.includes("q.md")), false, "taken by an encryption: no copy of it");
  }
  { // 0.699.1: typed in here while another device encrypted its folder
    for (const fails of [false, true]) {
      const z = await world((w) => w.putText("D/a.md", "one")); await z.type("D/a.md", "two"); VaultVersions.QUIET_MS = 10_000;
      const a = z.app.vault.adapter, wr = a.write; let wrote = ""; a.write = async (p: string, t: string) => { wrote += t; return wr(p, t); };
      if (fails) z.h.moveTo = async () => false;
      await z.V.edited(z.f("D/a.md"), () => "private", "two"); z.w.putText("D/x.stashenc", "x"); z.w.putText("D/x.stashmeta", "{}"); await z.V.lockedCame("D/x.stashmeta");
      await z.del("D/a.md"); z.V.stop(); VaultVersions.QUIET_MS = 20;
      __eq([wrote.includes("private"), z.kept()], [false, []], `its file came first: nothing is written, nothing stays (${fails})`);
    }
  }
  { // 0.699.5: what was typed before a delete is remembered, not written
    const s1 = async (versions: string[], back: string, as: string): Promise<string[]> => {
      const z = await world((w) => w.putText("D/a.md", versions[0])); if (versions[1]) await z.type("D/a.md", versions[1]); else await z.h.capture("/", "D/a.md", versions[0], null); await z.V.lookRound(); VaultVersions.QUIET_MS = 10_000;
      const a = z.app.vault.adapter, wr = a.write; let wrote = ""; a.write = async (p: string, t: string) => { wrote += t; return wr(p, t); };
      const last = versions[versions.length - 1];
      await z.V.edited(z.f("D/a.md"), () => "typed just now", last); await z.del("D/a.md"); z.w.putText(as, back); await z.back(as);
      const r = await z.texts(as); z.V.stop(); VaultVersions.QUIET_MS = 20; __eq(wrote.includes("typed just now"), false, `never written (${as}, ${back})`); return r;
    };
    __eq(await s1(["one", "two"], "two", "D/B.md"), ["one", "two"], "renamed elsewhere, without the typing");
    __eq(await s1(["one", "two"], "typed just now", "D/B.md"), ["one", "two"], "and with it");
    __eq(await s1(["one"], "one", "D/B.md"), ["one"], "with one version only");
    __eq(await s1(["one"], "one", "D/a.md"), ["one"], "put back as it was");
    __eq(await s1(["one"], "typed just now", "D/a.md"), ["one"], "put back with the typing");
    __eq(await s1(["one"], "something else", "D/a.md"), [], "another note doesn't get them");
  }
  { // 0.699.4: a drive that refuses the move: they stay where they are, once, and nothing goes on trying
    const z = await world((w) => w.putText("D/a.md", "one")); await z.type("D/a.md", "two"); VaultVersions.RETRY_MS = 15;
    let n = 0; const mv = z.h.moveTo.bind(z.h); z.h.moveTo = async () => { n++; return false; };
    await z.del("D/a.md"); await wait(100); __eq([n, z.kept()], [1, [`${AT}/D/a.md.jsonl`]], "tried once, nothing lost");
    z.h.moveTo = mv; z.w.putText("D/a.md", "two"); z.w.putText("D/x.stashenc", "x"); z.w.putText("D/x.stashmeta", "{}"); await z.V.lockedCame("D/x.stashmeta"); await wait(60);
    __eq((await z.texts("D/a.md")).length, 2, "put back: another note's encryption in its folder leaves its versions"); z.V.stop(); VaultVersions.RETRY_MS = 30_000;
  }
  __eq([isTheNote("\t- one\n- x", [{ t: 1, a: "", n: "", b: "- one\n- x" }]), isTheNote("other", [{ t: 1, a: "", n: "", b: "- one" }])], [true, false], "versions from before 0.699.1, without the first indent, are recognised");
  { // 0.699.0: two renames at once of a note without versions
    const z = await world((w) => w.putText("n.md", "never edited")); await z.V.lookRound(); VaultVersions.RETRY_MS = 20; let rounds = 0;
    const lr = z.V.lookRound.bind(z.V); z.V.lookRound = async () => { rounds++; return lr(); };
    const raw = z.h.raw.bind(z.h); z.h.raw = async (...x) => { await wait(15); return raw(...x); };
    await Promise.all([z.move("n.md", "m.md"), z.move("m.md", "l.md"), z.move("l.md", "k.md")]); await wait(80); z.V.stop(); VaultVersions.RETRY_MS = 30_000;
    __eq(rounds, 0, "no look round for it");
  }
  { // 0.699.0: a name near the 255 bytes a disk takes
    const long = `P/${"n".repeat(240)}.md`, z = await world((w) => { w.putText(long, "one"); w.putText("P/s.md", "one"); });
    __eq([readGoneId(goneId(long, 1734300000000)), goneId("a.md", 1734300000000)], [{ path: long, at: 1734300000000 }, "a.md~1734300000000"], "the time is a folder then");
    await z.type(long, "two"); await z.del(long);
    __eq(z.kept().every((p) => p.split("/").every((x) => x.length <= 255)), true, "every name fits");
    z.w.putText(long, "two"); await z.back(long); __eq(await z.texts(long), ["one", "two"], "and it's found again");
    await z.del(long); const r = await z.V.packInto("P", async () => 1); z.V.stop(); __eq([r.left, z.kept()], [0, []], "an encryption of its folder takes it along");
  }
  { // 0.699.0: a Stashpad's note in Obsidian's own editor
    const md = (t: string): string => `---\nid: aaaaaa\n---\n${t}`, z = await world((w) => w.putText("Team/n-aaaaaa.md", md("one")));
    await z.type("Team/n-aaaaaa.md", md("two"));
    __eq([await z.texts("Team/n-aaaaaa.md"), z.kept()], [["one", "two"], ["Team/.stashpad/history/aaaaaa.jsonl"]], "saved, with its Stashpad's");
    await z.h.capture("Team", "aaaaaa", "\ntwo\n", null); const e = z.V.edited(z.f("Team/n-aaaaaa.md"), () => md("\nthree\n"), md("\ntwo\n")); z.w.putText("Team/n-aaaaaa.md", md("\nthree\n"));
    await e; await z.h.capture("Team", "aaaaaa", "\nthree\n", null); await wait(45);
    __eq(await z.texts("Team/n-aaaaaa.md"), ["one", "two", "\nthree\n"], "its tab saves the same text: kept once");
    await z.V.restore(z.f("Team/n-aaaaaa.md"), "one");
    __eq([z.w.text("Team/n-aaaaaa.md"), (await z.texts("Team/n-aaaaaa.md")).length], ["---\nid: aaaaaa\n---\n\none", 4], "with a blank line after the properties an earlier one can be put back");
    await z.V.restore(z.f("Team/n-aaaaaa.md"), "\nthree\n"); z.V.stop();
    __eq(z.w.text("Team/n-aaaaaa.md"), "---\nid: aaaaaa\n---\n\nthree\n", "without one more blank line each time");
  }
  { // a stray file, or a look that fails, doesn't move us
    const z = await world((w) => w.putText("a.md", "one")); await z.type("a.md", "two"); z.w.putText(`${AT}/desktop.ini`, "x"); z.w.putText(`${AT}/readme.txt`, "x");
    await z.make().choosePlace(); __eq(z.h.vaultDir, AT, "marked as ours");
    const a = z.app.vault.adapter, ls = a.list; a.list = async () => { throw new Error("drive away"); };
    await z.make().choosePlace(); a.list = ls; __eq(z.h.vaultDir, AT, "drive away");
  }
  { // the folder's name
    const z = await world((w) => w.putText(".stashpad/history/notes.txt", "another app's"));
    __eq(z.h.vaultDir, ".stashpad-versions", "taken: the second name");
    z.w.putText("a.md", "one"); await z.type("a.md", "two"); z.w.files.delete(".stashpad/history/notes.txt");
    const V2 = z.make(); z.h.vaultDir = AT; await V2.choosePlace();
    __eq([z.h.vaultDir, z.kept()], [".stashpad-versions", [".stashpad-versions/a.md.jsonl"]], "and stays it");
    const y = await world((w) => w.putText(".stashpad", "a file"));
    __eq(y.h.vaultDir, ".stashpad-versions", "a file with the name");
  }
};
await run();
