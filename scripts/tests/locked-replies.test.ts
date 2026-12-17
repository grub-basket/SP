/* 0.709.1 (RL-15): replies to a note that gets encrypted lose its title and first
 * line, get them back when it's readable again, and are asked about once. */
import { TFile } from "obsidian";
import { fakeApp } from "./fake-app";
import { lockRawFolder, lockSubtree, unlockBundle } from "../../src/encryption-ops";
import { FolderKeystore } from "../../src/folder-keystore";
import { HistorySweep } from "../../src/history-sweep";
import { asksAbout, encryptedWords, LockedReplies } from "../../src/locked-replies";
import { lockNotes } from "../../src/readable/lock-notes";
import { NoteHistoryStore } from "../../src/note-history";
import { ReadableList } from "../../src/readable/list";
import { replies } from "../../src/readable/replies";
import { draftsWithout, replacedFor, replyBlurb, replyPayload, secureReplyLine } from "../../src/reply-quotes";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
(globalThis as any).window ??= globalThis;
const K = crypto.getRandomValues(new Uint8Array(32));
const N = (id: string, body = "now", parent = "__root__", more = "") => `---\nid: ${id}\nparent: ${parent}\n${more}---\n${body}`;
const R = (id: string, to: string, quote: string | null = "zebra plan", body = "my answer", parent = "__root__") => N(id, body, parent, `replyTo: "${to}"\n${quote === null ? "" : `replyToBlurb: "${quote}"\n`}`);
const LINK = "[[Team/zebra-plan-aaaaaa|zebra plan]]";

function world(folders = ["Team", "Else"]) {
  const w = fakeApp(), app = w.app as any;
  const md = (): TFile[] => [...w.files.keys()].filter((p) => p.endsWith(".md")).map((p) => app.vault.getAbstractFileByPath(p));
  app.metadataCache.getFileCache = (f: any) => w.files.has(f.path) && f.path.endsWith(".md") ? { frontmatter: w.fm(f.path) } : null;
  app.metadataCache.getFirstLinkpathDest = (l: string) => md().find((f) => f.path === `${l}.md`) ?? null;
  app.workspace ??= {}; app.workspace.getLeavesOfType = () => [];
  let bodies: string[] = [], writes: string[] = [];
  app.vault.cachedRead = (f: TFile) => { bodies.push(f.path); return app.vault.adapter.read(f.path); };
  const pf = app.fileManager.processFrontMatter; let refuse = "";
  app.fileManager.processFrontMatter = (f: TFile, fn: any) => { if (f.path === refuse) throw new Error("EBUSY"); writes.push(f.path); return pf.call(app.fileManager, f, fn); };
  const history = new NoteHistoryStore(app, () => 40), historySweep = new HistorySweep(app, () => history, () => folders);
  const shown: any[] = [], secure: string[] = [];
  const plugin: any = {
    app, links: { clear: async () => undefined }, history, historySweep, everyStashpad: () => folders, secureFolderOf: (p: string) => secure.find((f) => p.startsWith(`${f}/`)) ?? null, secureMarkerFolders: () => secure, settings: {} as any, saveSettings: async () => {}, isFileObscured: (f: any) => f.path.includes("covered"),
    notifications: { show: (o: any) => shown.push(o) }, openReadableList: () => {}, key: K as Uint8Array | null,
    ensureFolderUnlocked: async () => plugin.key, refreshOpenViewsForFolder: () => {}, getUndoStack: () => ({ push: () => {} }),
    lockNoteSubtree: async (f: string, id: any) => { const r = await lockSubtree(app, f, id, K, null, false, undefined, [], {}); plugin.replies.wentAway(r.away); return r; },
  };
  plugin.replies = new LockedReplies(plugin); plugin.readable = new ReadableList(plugin, [replies]);
  (plugin.replies as any).soon = () => {};
  const fm = (p: string): unknown[] => { const x = w.fm(p) as any; return [x.replyTo, x.replyToBlurb]; };
  const unlock = async (blob: string, taken: string[] = []): Promise<string[]> => { const r = await unlockBundle(app, blob, K, new Set(taken) as any, undefined, undefined, {}); for (const p of r.createdPaths) if (p.endsWith(".md")) plugin.replies.noteRead(p, w.fm(p)); plugin.replies.unlocked(r.createdPaths, r.idRemap); return r.createdPaths; };
  /** Obsidian reads the file: typed here, or brought in by a sync. */
  const arrives = (p: string, text: string): void => { w.putText(p, text); plugin.replies.noteRead(p, w.fm(p)); };
  return { w, app, plugin, shown, secure, arrives, fm, unlock, lock: async (id: string, f = "Team"): Promise<string> => (await plugin.lockNoteSubtree(f, id)).blobPath, look: () => plugin.replies.look() as Promise<void>,
    items: async () => (await plugin.readable.look())[0].items as any[], bodies: () => bodies, writes: () => writes, forget: () => { bodies = []; writes = []; }, refuse: (p: string) => { refuse = p; } };
}
const gone = (id: string): unknown[] => [id, secureReplyLine(id)];

const run = async (): Promise<void> => {
  __eq([replyBlurb("\n## **Zebra** `plan`\nmore"), replyPayload("a/b.md", "x [y] | z", ""), replyPayload("a/b.md", "", "q")],
    ["Zebra plan", { link: "[[a/b|x y z]]", blurb: "x y z" }, { link: "[[a/b|(untitled)]]", blurb: "q" }], "what a reply stores");
  __eq([replacedFor({ replyTo: 777111, replyToBlurb: secureReplyLine("777111") }), replacedFor({ replyTo: "a", replyToBlurb: "mine" })], ["777111", null], "an id of digits; a quote of one's own isn't the line");

  { // lock, question, Not now, unlock
    const x = world();
    x.w.putText("Team/zebra-plan-aaaaaa.md", N("aaaaaa", "# zebra plan\nsecret")); x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", LINK)); x.w.putText("Else/r-cccccc.md", R("cccccc", LINK, null));
    x.w.putText("Team/under-dddddd.md", R("dddddd", LINK, "zebra plan", "under", "aaaaaa")); x.w.putText("Else/other-eeeeee.md", R("eeeeee", "[[Team/r-bbbbbb|my answer]]", "my answer"));
    const blob = await x.lock("aaaaaa"); x.forget(); await x.look();
    __eq([x.fm("Team/r-bbbbbb.md"), x.fm("Else/r-cccccc.md"), x.fm("Else/other-eeeeee.md")[1]], [gone("aaaaaa"), gone("aaaaaa"), "my answer"], "quote and title are gone from both replies, in either folder; a reply to another note keeps its own");
    __eq([x.w.text("Team/r-bbbbbb.md")!.endsWith("my answer"), JSON.stringify([...x.w.files.keys()].filter((p) => p.endsWith(".md")).map((p) => x.w.text(p))).includes("zebra")], [true, false], "the reply's own text stays, nothing names the note");
    __eq([x.shown.length, x.shown[0].message, /zebra/.test(JSON.stringify(x.shown))], [1, asksAbout(2), false], "one question for both, with no name in it");
    __eq([(await x.items()).length, (await x.items()).some((i) => i.remove), x.bodies()], [2, false, []], "both on the list, no quote left to remove, no note read");
    await x.unlock(blob); await x.look();
    const back = [LINK, "zebra plan"];
    __eq([x.fm("Team/r-bbbbbb.md"), x.fm("Else/r-cccccc.md"), x.fm("Team/under-dddddd.md"), await x.items()], [back, back, back, []], "unlocked: the quotes are back");
    await x.lock("aaaaaa"); await x.look();
    __eq([x.fm("Team/r-bbbbbb.md"), x.shown.length], [gone("aaaaaa"), 1], "locked again: taken out again, not asked again");
    x.forget(); await x.look(); __eq(x.writes(), [], "another look writes nothing");
  }
  { // the question's answer; a thread
    const x = world();
    x.w.putText("Team/zebra-plan-aaaaaa.md", N("aaaaaa", "zebra plan")); x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", LINK)); x.w.putText("Else/s-cccccc.md", R("cccccc", "[[Team/r-bbbbbb|my answer]]", "my answer"));
    await x.lock("aaaaaa"); await x.look(); await x.shown[0].actions[0].onClick(); await x.look();
    __eq([x.w.files.has("Team/r-bbbbbb.md"), x.fm("Else/s-cccccc.md"), x.shown.length, x.shown[1].message], [false, gone("bbbbbb"), 2, "Encrypted the reply."], "encrypted too; the reply to that reply isn't a second question");
    __eq((await x.items()).map((i) => i.key), ["reply:Else/s-cccccc.md"], "it's on the list");
  }
  { // not unlocked
    const x = world(); x.w.putText("Team/zebra-plan-aaaaaa.md", N("aaaaaa", "zebra plan")); x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", LINK));
    await x.lock("aaaaaa"); await x.look(); x.plugin.key = null; await x.shown[0].actions[0].onClick();
    __eq([x.w.files.has("Team/r-bbbbbb.md"), /still readable/.test(x.shown[1].message)], [true, true], "a folder that isn't unlocked: said, still there");
  }
  { // undone before the look; a lock that failed
    const x = world(); x.w.putText("Team/zebra-plan-aaaaaa.md", N("aaaaaa", "zebra plan")); x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", LINK));
    const blob = await x.lock("aaaaaa"); await x.unlock(blob); await x.look();
    __eq([x.fm("Team/r-bbbbbb.md"), x.shown, x.writes()], [[LINK, "zebra plan"], [], []], "undone at once: nothing happened to the reply");
    x.w.hooks.failWrite = () => true; await x.lock("aaaaaa").catch(() => null); x.w.hooks.failWrite = () => false; await x.look();
    __eq([x.w.files.has("Team/zebra-plan-aaaaaa.md"), x.fm("Team/r-bbbbbb.md")[1], x.shown], [true, "zebra plan", []], "a lock that failed: the quote stays");
  }
  { // a whole tree
    const x = world(); x.w.putText("Team/zebra-plan-aaaaaa.md", N("aaaaaa", "zebra plan")); x.w.putText("Team/kid-bbbbbb.md", N("bbbbbb", "kid", "aaaaaa"));
    x.w.putText("Else/r-cccccc.md", R("cccccc", LINK)); x.w.putText("Else/s-dddddd.md", R("dddddd", "[[Team/kid-bbbbbb|kid]]", "kid")); x.w.putText("Team/trash/t-eeeeee.md", R("eeeeee", LINK));
    await x.lock("aaaaaa"); await x.look();
    __eq([x.fm("Else/r-cccccc.md"), x.fm("Else/s-dddddd.md"), x.fm("Team/trash/t-eeeeee.md"), x.shown.map((s) => s.message)], [gone("aaaaaa"), gone("bbbbbb"), gone("aaaaaa"), [asksAbout(2)]], "replies to any note in it; one in the trash isn't asked about");
  }
  { // ids: digits, an old reply with a bare id, a copy in another folder
    const x = world(); x.w.putText("Team/nine.md", N("777111", "nine")); x.w.putText("Else/nine.md", N("777111", "copy")); x.w.putText("Team/r-bbbbbb.md", N("bbbbbb", "a", "__root__", "replyTo: 777111\nreplyToBlurb: nine\n"));
    x.w.putText("Else/s-cccccc.md", R("cccccc", "[[Team/nine|nine]]", "nine")); x.w.putText("Else/t-dddddd.md", R("dddddd", "[[Else/nine|copy]]", "copy"));
    const blob = await x.lock("777111" as any); await x.look(); await x.look();
    __eq([x.fm("Team/r-bbbbbb.md"), x.fm("Else/s-cccccc.md"), x.fm("Else/t-dddddd.md")[1]], [gone("777111"), gone("777111"), "copy"], "by path, also without an id in the name; a reply to the copy is left alone, and the copy isn't taken for the note");
    await x.unlock(blob); await x.look();
    __eq([x.fm("Team/r-bbbbbb.md"), x.fm("Else/s-cccccc.md")[1]], [["[[Team/nine|nine]]", "nine"], "copy"], "back, from the one beside the reply");
  }
  { // a reply that comes back while its note is still locked
    const x = world(); x.w.putText("Team/zebra-plan-aaaaaa.md", N("aaaaaa", "zebra plan")); x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", LINK));
    const reply = await x.lock("bbbbbb"); await x.look(); await x.lock("aaaaaa"); await x.look(); __eq(x.shown, [], "its reply is locked: nothing to ask");
    await x.unlock(reply); await x.look(); __eq(x.fm("Team/r-bbbbbb.md"), gone("aaaaaa"), "unlocked alone: the quote inside goes too");
  }
  { // locked before 0.709.1, or elsewhere: only listed
    const x = world(); x.w.putText("Team/zebra-plan-aaaaaa.md", N("aaaaaa", "zebra plan")); x.w.putText("Team/r-covered-bbbbbb.md", R("bbbbbb", LINK));
    await lockSubtree(x.app, "Team", "aaaaaa" as any, K, null, false, undefined, [], {}); await x.plugin.replies.atStart();
    __eq([x.fm("Team/r-covered-bbbbbb.md")[1], x.shown], ["zebra plan", []], "nothing is changed at startup");
    const [i] = await x.items(); __eq([i.what, i.remove?.label, /zebra/.test(JSON.stringify([i.what, i.note, i.remove?.warn]))], ["Hidden note", "Remove the quote", false], "on the list, without the note's name");
    x.refuse("Team/r-covered-bbbbbb.md"); __eq([await x.plugin.readable.act(replies, i, "remove"), x.fm("Team/r-covered-bbbbbb.md")[1]], ["The quote couldn't be removed.", "zebra plan"], "a write that fails is said"); x.refuse("");
    __eq([await x.plugin.readable.act(replies, i, "remove"), x.fm("Team/r-covered-bbbbbb.md")], [null, gone("aaaaaa")], "removed when asked");
  }
  { // what the person wrote over the line is theirs; another device's unlock is seen at startup
    const x = world(); x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", "aaaaaa", secureReplyLine("aaaaaa"))); x.w.putText("Team/s-cccccc.md", R("cccccc", "aaaaaa", "my own words"));
    await x.plugin.replies.atStart(); __eq(x.fm("Team/r-bbbbbb.md"), gone("aaaaaa"), "the note isn't here yet: it waits");
    x.w.putText("Team/zebra-plan-aaaaaa.md", N("aaaaaa", "zebra plan")); let soon = 0; x.plugin.replies.soon = () => { soon++; };
    x.plugin.replies.noteRead("Team/d-dddddd.md", { id: "dddddd" }); x.plugin.replies.noteRead("Team/zebra-plan-aaaaaa.md", { id: "aaaaaa" }); __eq(soon, 1, "only the note it waits for makes it look");
    await x.look(); __eq([x.fm("Team/r-bbbbbb.md"), x.fm("Team/s-cccccc.md")], [[LINK, "zebra plan"], ["aaaaaa", "my own words"]], "put back; own words stay");
  }
  const ZEBRA = "Team/zebra-plan-aaaaaa.md", Z = N("aaaaaa", "zebra plan"), BACK = [LINK, "zebra plan"], LINE = R("bbbbbb", "aaaaaa", secureReplyLine("aaaaaa"));
  { // H1: renamed, moved, gone or locked while the question is up
    const x = world(); x.w.putText(ZEBRA, Z); for (const [p, id] of [["Team/r", "bbbbbb"], ["Team/s", "cccccc"], ["Team/t", "dddddd"], ["Team/u", "eeeeee"]]) x.w.putText(`${p}-${id}.md`, R(id, LINK));
    await x.lock("aaaaaa"); await x.look(); const to = (a: string, b: string): void => { x.w.putText(b, x.w.text(a)!); x.w.files.delete(a); };
    to("Team/r-bbbbbb.md", "Team/new name-bbbbbb.md"); to("Team/s-cccccc.md", "Else/s-cccccc.md"); x.w.files.delete("Team/t-dddddd.md"); await x.lock("eeeeee");
    await x.shown[0].actions[0].onClick();
    __eq([[...x.w.files.keys()].filter((p) => /(bbbbbb|cccccc)\.md$/.test(p)), x.shown[1].message, x.shown[1].kind], [[], encryptedWords({ locked: 3, left: 0, lost: 1 }), "warning"], "found by id and encrypted; the deleted one isn't said to be");
    __eq([encryptedWords({ locked: 0, left: 1, lost: 0 }).includes("ncrypted the"), encryptedWords({ locked: 2, left: 0, lost: 0 })], [false, "Encrypted 2 replies."], "only what was encrypted is said to be");
  }
  { // H1: a copy in another Stashpad isn't the reply that was locked; one that stays on the disk is left
    const x = world(); x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", LINK)); const ref = { path: "Team/r-bbbbbb.md", id: "bbbbbb" };
    await x.lock("bbbbbb"); x.w.putText("Else/r-bbbbbb.md", R("bbbbbb", LINK));
    __eq([await lockNotes(x.plugin, [ref]), x.w.files.has("Else/r-bbbbbb.md")], [{ locked: 0, left: 1, lost: 0, refused: false }, true], "the copy isn't encrypted instead");
    x.w.putText("Team/k-cccccc.md", N("cccccc")); const real = x.plugin.lockNoteSubtree; x.plugin.lockNoteSubtree = async (f: string, id: string) => { const r = await real(f, id); x.w.putText("Team/k-cccccc.md", N("cccccc")); return r; };
    __eq((await lockNotes(x.plugin, [{ path: "Team/k-cccccc.md", id: "cccccc" }])).left, 1, "back on the disk: still readable");
  }
  { // M1: the disk refuses
    const x = world(); x.w.putText(ZEBRA, Z); x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", LINK)); x.w.putText("Team/s-cccccc.md", R("cccccc", LINK));
    const waits: unknown[] = []; x.plugin.replies.soon = (ms: unknown) => { waits.push(ms); };
    await x.lock("aaaaaa"); x.refuse("Team/r-bbbbbb.md"); waits.length = 0; await x.look();
    __eq([x.shown[0].message, /except in 1/.test(x.shown[0].message), x.fm("Team/r-bbbbbb.md"), waits], [asksAbout(2, 1), true, BACK, [LockedReplies.AGAIN_MS[0]]], "said that one still has it, and it's tried again");
    x.refuse(""); await x.look(); __eq([x.fm("Team/r-bbbbbb.md"), x.shown.length], [gone("aaaaaa"), 1], "taken out once the file is free, without another question");
    x.refuse("Team/r-bbbbbb.md"); x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", LINK)); x.plugin.replies.wentAway({ ids: ["aaaaaa"], paths: [ZEBRA] }); for (let i = 0; i < 9; i++) await x.look();
    __eq([x.plugin.replies.gone.size, (await x.items()).length], [0, 2], "not for ever: it stays on the list");
  }
  { // M2: what another device did comes in any order
    for (const order of ["reply note blob", "reply blob note", "note reply blob", "note blob reply", "blob reply note", "blob note reply"]) for (const restart of [false, true]) {
      const x = world(), from = world(); from.w.putText(ZEBRA, Z); const blob = await from.lock("aaaaaa");
      x.w.putText(ZEBRA, Z); x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", LINK)); await x.plugin.replies.atStart();
      for (const what of order.split(" ")) {
        if (what === "reply") x.arrives("Team/r-bbbbbb.md", LINE);
        if (what === "note") x.w.files.delete(ZEBRA);
        if (what === "blob") for (const p of [blob, blob.replace("stashenc", "stashmeta")]) x.w.files.set(p, from.w.files.get(p)!);
        if (restart) { x.plugin.replies = new LockedReplies(x.plugin); x.plugin.replies.soon = () => {}; await x.plugin.replies.atStart(); }
        await x.look(); await x.look();
      }
      __eq([x.fm("Team/r-bbbbbb.md"), x.shown], [gone("aaaaaa"), []], `${order}${restart ? ", a restart after each" : ""}: the quote doesn't come back`);
      // And unlocked over there, by a Stashpad that leaves the reply to us.
      if (restart) continue;
      x.arrives(ZEBRA, Z); await x.look(); __eq(x.fm("Team/r-bbbbbb.md"), gone("aaaaaa"), "the note is back, its locked file still here: it waits");
      for (const p of [blob, blob.replace("stashenc", "stashmeta")]) x.w.files.delete(p);
      await x.look(); __eq(x.fm("Team/r-bbbbbb.md"), BACK, "then the quote is back");
      x.arrives("Team/r-bbbbbb.md", LINE); await x.look(); __eq(x.fm("Team/r-bbbbbb.md"), gone("aaaaaa"), "locked over there once more: the reply comes first, and stays as it is");
    }
    const x = world(); x.w.putText(ZEBRA, Z); x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", LINK)); const note = await x.lock("aaaaaa"); await x.look(); const reply = await x.lock("bbbbbb");
    await x.unlock(note); await x.look(); await x.unlock(reply); await x.look(); __eq(x.fm("Team/r-bbbbbb.md"), BACK, "both locked, the reply unlocked last: its quote is back");
  }
  { // M3: an ordinary folder, encrypted as a whole; converting a folder
    const x = world(), was = FolderKeystore.prototype.hasFile; FolderKeystore.prototype.hasFile = async () => true;
    x.w.putText("Plain/zebra-plan-aaaaaa.md", Z); const L = "[[Plain/zebra-plan-aaaaaa|zebra plan]]"; x.w.putText("Team/r-bbbbbb.md", R("bbbbbb", L)); x.w.putText("Team/s-cccccc.md", R("cccccc", L));
    try { const r = await lockRawFolder(x.app, "Plain", K, undefined, new Date().toISOString()); x.plugin.replies.wentAway(r.away); } finally { FolderKeystore.prototype.hasFile = was; }
    x.refuse("Team/s-cccccc.md"); await x.look();
    __eq([x.fm("Team/r-bbbbbb.md"), (await x.items()).map((i) => [i.key, !!i.remove])], [gone("aaaaaa"), [["reply:Team/r-bbbbbb.md", false], ["reply:Team/s-cccccc.md", true]]], "both on the list, as the question says");
    const y = world(); y.w.putText("Team/r-bbbbbb.md", LINE); __eq(await y.items(), [], "nothing encrypted anywhere: not a reply to something encrypted");
    y.secure.push("Safe"); y.w.putText("Team/s-cccccc.md", R("cccccc", "[[Safe/zebra-plan-aaaaaa|zebra plan]]")); y.plugin.replies.wentAway({ ids: ["aaaaaa"], paths: ["Safe/zebra-plan-aaaaaa.md"] }); await y.look();
    __eq([y.fm("Team/s-cccccc.md"), (await y.items()).length], [gone("aaaaaa"), 2], "a converted folder: the quote goes, and it's listed");
  }
  { // M4: copies
    const x = world(["Team", "Else", "Third"]); x.w.putText(ZEBRA, Z); x.w.putText("Else/zebra-plan-aaaaaa.md", N("aaaaaa", "copy"));
    x.w.putText("Else/r-cccccc.md", R("cccccc", "aaaaaa", "my own quote")); x.w.putText("Third/s-dddddd.md", R("dddddd", "aaaaaa", "whose?")); x.w.putText("Team/t-eeeeee.md", R("eeeeee", "aaaaaa"));
    await x.lock("aaaaaa"); await x.look();
    __eq([x.fm("Else/r-cccccc.md")[1], x.fm("Third/s-dddddd.md")[1], x.fm("Team/t-eeeeee.md"), x.shown[0].message], ["my own quote", "whose?", gone("aaaaaa"), asksAbout(1)], "a copy beside the reply is its note; where that isn't known it's left alone");
    __eq((await x.items()).map((i) => i.key), ["reply:Third/s-dddddd.md", "reply:Team/t-eeeeee.md"], "that one is only listed");
  }
  { // L1: changed while the look was writing
    const x = world(); x.w.putText(ZEBRA, Z); x.w.putText("Else/new-dddddd.md", N("dddddd", "new")); const other = "[[Else/new-dddddd|new]]", files = ["Team/r-bbbbbb.md", "Team/s-cccccc.md"];
    x.w.putText(files[0], R("bbbbbb", LINK)); x.w.putText(files[1], R("cccccc", LINK)); await x.lock("aaaaaa");
    const pf = x.app.fileManager.processFrontMatter; let second = ""; x.app.fileManager.processFrontMatter = async (f: any, fn: any) => { const r = await pf(f, fn); if (!second) { second = files.find((p) => p !== f.path)!; x.w.putText(second, R("cccccc", other, "new")); } return r; };
    await x.look(); __eq([x.fm(second), x.shown[0].message], [[other, "new"], asksAbout(1)], "a reply to another note by now keeps that one");
    const r = files.find((p) => p !== second)!, f = x.app.vault.getAbstractFileByPath(r); x.w.putText(r, R("bbbbbb", LINK, "my words"));
    __eq([await x.plugin.replies.takeOut(f, "aaaaaa", { to: LINK, blurb: "zebra plan" }), await x.plugin.replies.takeOut(f, "aaaaaa", { to: other, blurb: "my words" }), x.fm(r)], ["changed", "changed", [LINK, "my words"]], "a changed quote, or a changed target, is left");
  }
  { // L2: what Undo may write
    const x = world(); x.w.putText(ZEBRA, Z); const at = "Team/r-bbbbbb.md", was = { link: LINK, blurb: "zebra plan" }, line = { link: "aaaaaa", blurb: secureReplyLine("aaaaaa") }; x.w.putText(at, N("bbbbbb"));
    __eq([await x.plugin.replies.quoteNow(at, was), await x.plugin.replies.quoteNow(at, line), await x.plugin.replies.quoteNow(at, { link: null, blurb: null })], [was, was, { link: null, blurb: null }], "readable: as it was, also where the line was then");
    const blob = await x.lock("aaaaaa"); __eq(await x.plugin.replies.quoteNow(at, was), line, "encrypted since: the line"); x.w.putText(at, LINE);
    await x.unlock(blob); await x.look(); __eq(x.fm(at), BACK, "and it comes back");
  }
  const RB = "Team/r-bbbbbb.md";
  { // 0.709.3, N1: words typed between the retries
    const x = world(); x.w.putText(ZEBRA, Z); x.w.putText(RB, R("bbbbbb", LINK)); x.w.putText("Team/s-cccccc.md", R("cccccc", LINK)); await x.lock("aaaaaa");
    const pf = x.app.fileManager.processFrontMatter; x.app.fileManager.processFrontMatter = () => { throw new Error("EBUSY"); }; await x.look();
    x.w.putText(RB, R("bbbbbb", LINK, "my words")); await x.look(); await x.look(); x.app.fileManager.processFrontMatter = pf; await x.look(); await x.look();
    __eq([x.fm(RB), x.fm("Team/s-cccccc.md"), (await x.items()).map((i) => [i.key, !!i.remove])], [[LINK, "my words"], gone("aaaaaa"), [["reply:Team/r-bbbbbb.md", true], ["reply:Team/s-cccccc.md", false]]], "left as typed, and on the list; the other one is done");
    x.plugin.replies.wentAway({ ids: ["aaaaaa"], paths: [ZEBRA] }); await x.look(); __eq(x.fm(RB), gone("aaaaaa"), "a new lock starts from what it says then");
  }
  { // N2: its folder is still encrypted, and a copy turns up
    for (const how of ["secure", "whole"]) {
      const x = world(), at = "Safe/zebra-plan-aaaaaa.md", L = "[[Safe/zebra-plan-aaaaaa|zebra plan]]", was = FolderKeystore.prototype.hasFile; x.w.putText(RB, R("bbbbbb", L));
      if (how === "secure") { x.secure.push("Safe"); x.plugin.replies.wentAway({ ids: ["aaaaaa"], paths: [at] }); }
      else { x.w.putText(at, Z); FolderKeystore.prototype.hasFile = async () => true; try { x.plugin.replies.wentAway((await lockRawFolder(x.app, "Safe", K, undefined, new Date().toISOString())).away); } finally { FolderKeystore.prototype.hasFile = was; } }
      await x.look(); x.arrives("Else/copy-aaaaaa.md", N("aaaaaa", "older copy")); await x.look(); await x.look();
      __eq([x.fm(RB), (await x.plugin.replies.quoteNow(RB, { link: "aaaaaa", blurb: secureReplyLine("aaaaaa") })).link], [gone("aaaaaa"), "aaaaaa"], `${how}: the copy isn't taken for it`);
      x.w.files.delete("Else/copy-aaaaaa.md");
      if (how === "secure") { x.w.putText("Else/zebra-plan-aaaaaa.md", Z); x.plugin.replies.movedOut(["Else/zebra-plan-aaaaaa.md"]); }
      else { for (const p of [...x.w.files.keys()]) if (/\.stash(enc|meta)$/.test(p)) x.w.files.delete(p); x.arrives(at, Z); }
      await x.look(); __eq(x.fm(RB), [how === "secure" ? "[[Else/zebra-plan-aaaaaa|zebra plan]]" : L, "zebra plan"], `${how}: readable again, the quote is back`);
    }
    const x = world(); x.secure.push("Safe"); x.w.putText(RB, R("bbbbbb", "[[Safe/zebra-plan-aaaaaa|zebra plan]]")); const [i] = await x.items();
    await x.plugin.readable.act(replies, i, "remove"); x.arrives("Else/copy-aaaaaa.md", N("aaaaaa", "older copy")); await x.look(); __eq(x.fm(RB), gone("aaaaaa"), "the same after \u201cRemove the quote\u201d");
  }
  { // N3: the unlock gives the note a new id
    const x = world(); x.w.putText(ZEBRA, Z); x.w.putText(RB, R("bbbbbb", LINK)); const blob = await x.lock("aaaaaa"); await x.look();
    x.arrives("Team/other-aaaaaa.md", N("aaaaaa", "other text")); await x.look(); const made = (await x.unlock(blob, ["aaaaaa"]))[0]; await x.look(); await x.look();
    __eq([made !== ZEBRA, x.fm(RB)], [true, [`[[${made.slice(0, -3)}|zebra plan]]`, "zebra plan"]], "linked to the note itself, not to the one that has its old id");
    const y = world(); y.w.putText(ZEBRA, Z); y.w.putText(RB, R("bbbbbb", LINK)); const b = await y.lock("aaaaaa"); await y.look(); y.w.putText("Team/other-aaaaaa.md", N("aaaaaa", "other text")); await y.unlock(b, ["aaaaaa"]);
    const live = y.plugin.historySweep.liveNotes; y.plugin.historySweep.liveNotes = () => new Map([["aaaaaa", ["Team/other-aaaaaa.md"]]]); await y.look(); y.plugin.historySweep.liveNotes = live; __eq(y.fm(RB), gone("aaaaaa"), "not read with its new id yet: it waits"); await y.look();
    await y.lock("aaaaaa"); await y.look(); __eq([y.fm(RB)[1], y.plugin.replies.renamed.size], ["zebra plan", 0], "the other one locked later is another note");
  }
  { // N4: a reply from a trash is the same as one a sync brought: it's left as it is (a known limit)
    const x = world(); x.w.putText(ZEBRA, Z); x.w.putText(RB, R("bbbbbb", LINK)); const quoted = x.w.text(RB)!, b = await x.lock("aaaaaa"); await x.look(); const line = x.w.text(RB)!;
    x.w.files.delete(RB); await x.look(); x.arrives(RB, quoted); await x.look(); __eq([x.fm(RB), (await x.items()).map((i) => !!i.remove)], [BACK, [true]], "with the quote: on the list, with the button");
    x.w.files.delete(RB); await x.unlock(b); await x.look(); x.arrives(RB, line); await x.look(); __eq(x.fm(RB), gone("aaaaaa"), "with the line: it keeps it");
  }
  { // N5, N6: settings that can't be saved; turned off half-way
    const draft = { a: { id: "a", folder: "Else", text: "t", modified: 1, kind: "new", replyTo: { id: "aaaaaa", title: "zebra plan", path: ZEBRA } } };
    const x = world(); x.w.putText(ZEBRA, Z); x.w.putText(RB, R("bbbbbb", LINK)); x.w.putText("Team/s-cccccc.md", R("cccccc", LINK)); x.plugin.settings.composerDrafts = draft; x.plugin.saveSettings = async () => { throw new Error("EBUSY"); };
    const waits: unknown[] = []; await x.lock("aaaaaa"); x.plugin.replies.soon = (ms: unknown) => { waits.push(ms); }; x.refuse(RB); await x.look(); __eq([x.shown.length, waits], [1, [LockedReplies.AGAIN_MS[0]]], "still asked, still tried again");
    const y = world(); y.w.putText(ZEBRA, Z); y.w.putText(RB, R("bbbbbb", LINK)); await y.lock("aaaaaa"); delete y.plugin.replies.soon;
    const pf = y.app.fileManager.processFrontMatter; y.app.fileManager.processFrontMatter = () => { y.plugin.replies.stop(); throw new Error("EBUSY"); }; await y.look(); y.app.fileManager.processFrontMatter = pf; y.plugin.replies.unlocked([RB]); __eq([y.plugin.replies.timer, y.shown], [null, []], "turned off: no retry, no question");
    await y.look(); __eq(y.fm(RB), BACK, "and no new run");
  }
  { // moved into a secure folder and encrypted there
    const x = world(); x.secure.push("Safe"); const at = "Safe/zebra-plan-aaaaaa.md"; x.w.putText(at, Z); x.w.putText("Safe/stays-dddddd.md", N("dddddd", "stays")); x.w.putText(RB, R("bbbbbb", "[[Safe/zebra-plan-aaaaaa|zebra plan]]")); x.w.putText("Else/s-cccccc.md", R("cccccc", LINK)); x.w.putText("Else/t-eeeeee.md", R("eeeeee", "[[Safe/stays-dddddd|stays]]", "stays"));
    const went = x.plugin.replies.namesOf([at, "Safe/stays-dddddd.md"].map((p) => x.app.vault.getAbstractFileByPath(p))); x.w.files.delete(at); x.plugin.replies.wentAway(went); await x.look();
    __eq([x.fm(RB), x.fm("Else/s-cccccc.md"), x.fm("Else/t-eeeeee.md")[1], x.shown[0].message], [gone("aaaaaa"), gone("aaaaaa"), "stays", asksAbout(2)], "the quotes go, also where the link has the old folder; a note that stayed keeps its replies");
  }
  { // a reply that wasn't sent
    const d = (more: object): any => ({ id: "d", folder: "Else", text: "typed", modified: 5, kind: "new", ...more }), went = new Map([[ZEBRA, "aaaaaa"]]), to = { id: "aaaaaa", title: "zebra plan", path: ZEBRA };
    __eq(draftsWithout({ a: d({ replyTo: to, origin: { id: "aaaaaa", title: "zebra plan" } }), b: d({ replyTo: { ...to, path: "Else/x.md" } }), c: d({ replyTo: to, sealed: { keyId: "k", data: "" } }) }, went)?.a,
      d({ replyTo: { id: "aaaaaa", title: secureReplyLine("aaaaaa"), path: "" }, origin: { id: "aaaaaa", title: "" }, modified: 6 }), "the titles go, the text stays");
    __eq(draftsWithout({ b: d({ replyTo: { ...to, path: "Else/x.md" } }) }, went), null, "a draft to a copy is left alone");
    const x = world(); x.w.putText(ZEBRA, Z); x.plugin.settings.composerDrafts = { a: d({ replyTo: to }) }; const open: string[] = []; x.app.workspace.getLeavesOfType = () => [{ view: { replyTargetGone: (g: Map<string, string>) => open.push(...g.keys()) } }];
    await x.lock("aaaaaa"); await x.look(); __eq([/zebra/.test(JSON.stringify(x.plugin.settings)), open], [false, [ZEBRA]], "in the settings file, and in the open box");
  }
};
await run();
