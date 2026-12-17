/* 0.674.0: the Undo of an import keeps what was changed since, finds a renamed
 * note, and says what couldn't be put back; a bundle that can't be read says where
 * it's kept; undoing a fork; a Redo stopped by another note; a merge's Undo. */
(globalThis as any).window ??= globalThis;
import { fakeApp } from "./fake-app";
import { ImportService } from "../../src/import-service";
import { followFolders, linksFollowed } from "../../src/import-undo";
import { StashpadView } from "../../src/view";
import StashpadPlugin from "../../src/main";
import { noteEditedSince } from "../../src/stash-package";
import { UndoRefused } from "../../src/undo-stack";
import { TFile } from "obsidian";
import { setNotifySink } from "../../src/notify";

const said: string[] = [];
setNotifySink({ show: (m: { message: string }) => { said.push(m.message); return null; } } as any);

declare const __eq: (a: unknown, b: unknown, m: string) => void;

{ // 0.695.3: links that only followed a renamed folder aren't an edit
  const files = ["Z z/_attachments/p.png", "Z z/q.png", "Z z/r.png", "Z z/n.md", "Other/o.png"];
  const fileOf = (l: string): string | null => files.find((f) => f === l || f === `${l}.md` || f.endsWith(`/${l}`) || f.endsWith(`/${l}.md`)) ?? null;
  const went = [{ from: "My S", to: "Z z" }], was = "a [[My S/_attachments/p.png|P]] b ![x](My%20S/q.png) c ![y](<My S/r.png>) My S/ d [[My S/n#H]] [w](http://x.y/a%20b)";
  const now = "a [[Z z/_attachments/p.png|P]] b ![x](Z%20z/q.png) c ![y](Z%20z/r.png) My S/ d [[n#H]] [w](http://x.y/a%20b)";
  const ok = (n: string, w = was, g = went): boolean => linksFollowed(n, w, g, fileOf) === w;
  __eq([ok(now), ok(was), ok(now.replace("Z%20z/q", "My%20S/q")), ok(now.replace("[[Z z/_attachments/p.png", "[[p.png"))], [true, true, true, true], "all, none or some of the links followed, or got shorter");
  __eq([ok(now + "!"), ok(now.replace(" b ", " B ")), ok(now.replace("p.png", "other.png")), ok(now.replace("[[Z z/_attachments/p.png", "[[o.png")), ok(now.replace("My S/ d", "Z z/ d")), ok(now.replace("|P", "|Q")), ok(now.replace("#H", "#I")), ok("x" + now), ok(now + " [[n]]"), ok("")], Array(10).fill(false), "any other difference counts");
  __eq([ok("[[n]] [[q.png]]", "[[My S/q.png]] [[My S/n]]"), ok("[[q.png]]", "[[Other/q.png]]"), ok("[[q.png]]", "[[My S/q.png]]", [])], [false, false, false], "swapped links, a link into another folder, nothing renamed");
  const n = (d: string, x = ""): string => `---\nid: x\ncover: "[[${d}q.png]]"\nrefs:\n  - "[[${d}n]]"\n${x}---\n![[${d}r.png]]\n`;
  const settle = (a: string, b: string): string => linksFollowed(a, b, went, fileOf);
  __eq([noteEditedSince(n(""), n("My S/")), noteEditedSince(n(""), n("My S/"), settle), noteEditedSince(n("", "due: 1\n"), n("My S/"), settle), noteEditedSince(n("").replace("  - ", "  - new\n  - "), n("My S/"), settle)], [true, false, true, true], "properties too");
}

const note = (id: string, body: string, extra = ""): string => `---\nid: ${id}\nparent: __root__\n${extra}---\n${body}\n`;

function setup() {
  const f = fakeApp();
  const a = f.app as any;
  a.metadataCache.getFileCache = (x: TFile) => { try { return { frontmatter: f.fm(x.path) }; } catch { return null; } };
  a.fileManager.renameFile = (x: TFile, to: string) => a.vault.adapter.rename(x.path, to);
  f.mkdirs("S/_archive"); f.mkdirs("S/_attachments");
  const s: any = Object.create(ImportService.prototype);
  Object.assign(s, {
    plugin: { app: a, settings: { lockedSubtrees: [] }, secureFolderOf: () => null, secureOrConvertingFolderOf: () => null },
    suppress: () => undefined, leftAlone: { add: () => undefined },
    uniquePath: async (dir: string, name: string) => `${dir}/${name}`,
    move: async (x: TFile, to: string) => { await a.vault.adapter.rename(x.path, to); x.path = to; },
  });
  return { f, a, s };
}
const md = (n: string) => ({ kind: "md", folder: "S", archivePath: `S/_archive/${n}.md`, notePath: `S/${n}-id${n}.md`, originalName: `${n}.md` });

async function run(): Promise<void> {
  { // edited: kept; renamed: found; untouched: trashed
    const { f, s } = setup();
    for (const n of ["a", "b", "c"]) { f.putText(`S/${n}-id${n}.md`, note(`id${n}`, n)); f.putText(`S/_archive/${n}.md`, n); }
    const recs = ["a", "b", "c"].map(md), was = await s.readImported(recs);
    f.putText("S/a-ida.md", note("ida", "a, edited"));
    await (f.app.vault.adapter as any).rename("S/b-idb.md", "S/renamed-idb.md");
    await s.undo(recs, [], was);
    __eq([...f.files.keys()].sort(), ["S/_archive/a.md", "S/a-ida.md", "S/b.md", "S/c.md"], "drop Undo: an edited note stays (its original stays archived), a renamed one goes");
  }
  { // another note at an imported note's old path isn't taken for it
    const { f, s } = setup();
    f.putText("S/a-ida.md", note("ida", "a")); f.putText("S/_archive/a.md", "a");
    const was = await s.readImported([md("a")]);
    f.putText("S/a-ida.md", note("other", "mine"));
    await s.undo([md("a")], [], was);
    __eq(f.text("S/a-ida.md"), note("other", "mine"), "drop Undo: another note at its old path stays");
  }
  { // T3349
    const { f, s } = setup();
    f.hooks.failCreate = (p: string) => p === "S/old.md";
    said.length = 0; const w0 = console.warn; console.warn = () => undefined;
    await s.undo([], [{ path: "S/old.md", content: "x" }], []);
    console.warn = w0;
    __eq([said.some((m) => m.includes("couldn't be put back: S/old.md")), said.some((m) => m.startsWith("Undid"))], [true, false], "a replaced note that can't be made again is said");
  }
  { // T3358
    const { f, s } = setup();
    Object.assign(s, { pendingEncryptedStashes: new Map(), stuckTold: new Set(), liveRootIds: () => new Set(), claimStash: () => true, releaseStash: () => undefined, claimRegistry: () => new Set() });
    f.putBytes("S/bad.stash", new TextEncoder().encode("not a zip"));
    said.length = 0;
    const warn = console.warn; console.warn = () => undefined;
    await s.importLooseStashesIn("S", { auto: true });
    console.warn = warn;
    __eq(said.filter((m) => m.includes("S/_failed-imports/")).length, 1, "a bundle the sweep couldn't read: one message with its place");
    { // 0.676.0: it can't be moved aside either
      f.putBytes("S/stuck.stash", new TextEncoder().encode("not a zip"));
      const mv = s.move; s.move = async () => { throw new Error("EROFS"); }; console.warn = () => undefined;
      const told = async (auto: boolean): Promise<string[]> => { said.length = 0; await s.importLooseStashesIn("S", { auto }); return [...said]; };
      const first = await told(true), second = await told(true), asked = await told(false);
      f.putBytes("S/stuck.stash", new TextEncoder().encode("another one")); const changed = await told(true);
      __eq([first.length, second.length, asked.length, changed.length], [1, 0, 1, 1], "a bundle that can't be read or moved: said once, again when asked for or changed");
      __eq([first[0].includes("S/stuck.stash"), first[0].includes("with the reason")], [true, false], "and not as if a reason had been kept");
      s.move = mv;
      s.pendingEncryptedStashes.set("S/stuck.stash", "S"); said.length = 0; await s.importPendingEncrypted();
      __eq(said.filter((m) => m.includes("S/_failed-imports/stuck.stash")).length, 1, "Import now on a broken bundle says where it went");
      f.putBytes("S/b3.stash", new TextEncoder().encode("not a zip"));
      const r = await s.importLooseStashesIn("S", {}); console.warn = warn;
      __eq([r.stashes, r.stashesLeft], [0, 1], "the caller hears a bundle was left");
      const p: any = Object.create(StashpadPlugin.prototype), shown: string[] = [];
      const own = (k: string, value: unknown) => Object.defineProperty(p, k, { value });
      own("importService", { importLooseInto: async () => ({ files: 0, folders: 0, stashes: 0, stashesLeft: left }) }); own("notifications", { show: (o: any) => shown.push(o.message) });
      let left = 1; await p.runImportLooseFiles("S"); left = 0; await p.runImportLooseFiles("S");
      __eq([shown.length, shown[0]?.startsWith("Nothing to import")], [1, true], "no Nothing to import after that");
    }
    said.length = 0;
    s.announceRouted({ imported: 0, parked: 0, attached: 0, failed: 1, refused: 0, links: [], root: "S", keptAt: ["S/_failed-imports/x.stash"] });
    __eq(said.length === 1 && said[0].includes("S/_failed-imports/x.stash"), true, "a dropped one: the place is in the message");
  }
  { // T3283
    const { f, a } = setup();
    const v: any = Object.create(StashpadView.prototype);
    v.app = a; v.tree = { get: () => undefined };
    const asks = (id: string): string => { try { v.refuseIfNameTaken([{ id, path: "S/x.md" }]); return "ok"; } catch (e) { return e instanceof UndoRefused ? "refused" : String(e); } };
    const free = asks("x");
    f.putText("S/x.md", note("y", "someone else's"));
    __eq([free, asks("x"), asks("y")], ["ok", "refused", "ok"], "Redo stops only when another note has the place");
  }
  { // T3290
    const { f, a } = setup();
    const v: any = Object.create(StashpadView.prototype);
    v.app = a;
    const file = { path: "S/n.md" };
    a.vault.getAbstractFileByPath = (p: string) => p === file.path ? file : null;
    f.putText("S/n.md", note("n", "text", "color: red\n"));
    const gid = await v.ensureSheetGroup(file);
    a.vault.getMarkdownFiles = () => [file];
    await v.dropSheetGroup(file, gid, { id: "n", color: "red" });
    __eq(f.fm("S/n.md"), { id: "n", parent: "__root__", color: "red" }, `fork Undo: the note has no version keys again`);
  }
}
{ // 0.695.0 (T3169): a locked note counts as a child
  const { f, s } = setup();
  for (const n of ["a", "b", "c"]) { f.putText(`S/${n}-id${n}.md`, note(`id${n}`, n)); f.putText(`S/_archive/${n}.md`, n); }
  for (const n of ["a", "c"]) f.putText(`S/${n}.stashenc`, "sealed");
  s.plugin.settings.lockedSubtrees = ["a", "c"].map((n) => ({ folder: "S", blob: `S/${n}.stashenc`, parentId: `id${n}`, title: n, rootId: `l${n}` }));
  f.files.delete("S/c.stashenc"); // unlocked elsewhere: holds nothing back
  const at = (n: string) => f.app.vault.getAbstractFileByPath(`S/${n}-id${n}.md`) as TFile;
  const has: boolean[] = [];
  for (const n of ["a", "b", "c"]) has.push(await s.hasChildrenIn("S", at(n), f.text(`S/${n}-id${n}.md`)));
  __eq(has, [true, false, false], "Replace existing: a note with only a locked note under it is kept");
  const recs = ["a", "b", "c"].map(md);
  await s.undo(recs, [], await s.readImported(recs));
  __eq([...f.files.keys()].sort(), ["S/_archive/a.md", "S/a-ida.md", "S/a.stashenc", "S/b.md", "S/c.md"], "import Undo: so is an imported one");
}
{ // 0.695.0 (T3136): the folder was renamed since
  const { f, s } = setup();
  f.putText("S/a-ida.md", note("ida", "a")); f.putText("S/_archive/a.md", "a");
  const was = await s.readImported([md("a")]), gone = [{ path: "S/old.md", content: "S/x stays text" }];
  for (const p of [...f.files.keys()]) { f.files.set(`Z/${p}`, f.files.get(p)!); f.files.delete(p); }
  f.mkdirs("Z/S/_archive");
  said.length = 0;
  await s.undo([md("a")], [], was);
  __eq([said.length, said[0]?.startsWith("Nothing was undone")], [1, true], "an Undo that found nothing says so");
  const went = [{ from: "S", to: "Z/S" }];
  await s.undo(followFolders([md("a")], went), followFolders(gone, went), followFolders(was, went));
  __eq([[...f.files.keys()].sort(), f.text("Z/S/old.md")], [["Z/S/a.md", "Z/S/old.md"], "S/x stays text"], "Undo follows a renamed folder, and puts the replaced note back there");
  __eq(followFolders([{ a: "S/T/x", b: "S/y", c: "ST/z", n: 1 }], [{ from: "S", to: "R" }, { from: "S/T", to: "Q" }]), [{ a: "Q/x", b: "R/y", c: "ST/z", n: 1 }], "the innermost renamed folder decides; a like-named one isn't touched");
}
await run();
setNotifySink(null);
