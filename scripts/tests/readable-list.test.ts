/* 0.709.0 (RL-14): the list of readable content that belongs to something
 * encrypted (src/readable/). */
import { TFile } from "obsidian";
import { fakeApp } from "./fake-app";
import { lockSubtree, unlockBundle } from "../../src/encryption-ops";
import { HistorySweep } from "../../src/history-sweep";
import { readId } from "../../src/id-service";
import { NoteHistoryStore, strayHistoryPath as strayPath } from "../../src/note-history";
import { ReadableList } from "../../src/readable/list";
import { homeOf, parentLockedIn, startMessage } from "../../src/readable/rules";
import type { ReadableItem } from "../../src/readable/types";
import { goneId } from "../../src/vault-versions";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
(globalThis as any).window ??= globalThis;
const K = crypto.getRandomValues(new Uint8Array(32));
const N = (id: string, parent = "__root__") => `---\nid: ${id}\nparent: ${parent}\n---\nnow`;

function world(folders = ["Team", "Team/archive"]) {
  const w = fakeApp(), app = w.app as any, get = app.vault.getAbstractFileByPath;
  app.vault.getAbstractFileByPath = (p: string) => { const f = get(p); if (f && !(f instanceof TFile)) f.children = [...w.files.keys()].filter((x) => x.startsWith(`${p}/`) && !x.slice(p.length + 1).includes("/")).map((x) => get(x)); return f; };
  app.metadataCache.getFileCache = (f: any) => w.files.has(f.path) ? { frontmatter: f.path.endsWith(".md") ? w.fm(f.path) : undefined } : null;
  let reads: string[] = [];
  const read = app.vault.adapter.read;
  app.vault.adapter.read = (p: string) => { reads.push(p); return read(p); };
  const history = new NoteHistoryStore(app, () => 40), historySweep = new HistorySweep(app, () => history, () => folders);
  const shown: any[] = [], drafts: any[] = [];
  const plain: Record<string, any[]> = {};
  const plugin: any = {
    app, history, historySweep, settings: {}, drafts, key: K as Uint8Array | null,
    everyStashpad: () => folders, stashpadFolderOfDir: () => (d: string) => folders.filter((f) => d === f || d.startsWith(`${f}/`)).sort((a, b) => b.length - a.length)[0] ?? null, secureFolderOf: (p: string) => /^Safe(\/|$)/.test(p) ? "Safe" : null,
    secureMarkerFolders: () => Object.keys(plain), plainFilesInSecure: async (at: string) => plain[at], secureSessionFor: () => null,
    securePlain: { takes: () => false, encryptNow: async (at: string) => { plain[at] = []; } },
    isFileObscured: (f: any) => f.path.includes("covered"), draftsLeftReadable: () => drafts,
    notifications: { show: (o: any) => shown.push(o) }, openReadableList: () => {},
    ensureFolderUnlocked: async () => plugin.key && new Uint8Array(plugin.key),
    refreshOpenViewsForFolder: () => {}, getUndoStack: () => ({ push: () => {} }),
    links: { clear: async () => undefined },
    lockNoteSubtree: (f: string, id: any, prev: any, o: any) => lockSubtree(app, f, id, K, prev, !!o.hideTitle, undefined, [], { history, leaveElsewhere: o.leaveElsewhere }),
    unlockBundleAtResult: async (b: string) => { const m = JSON.parse(w.text(b.replace("stashenc", "stashmeta"))!), r = await unlockBundle(app, b, K, new Set(), undefined, undefined, { putHistory: (f, id, raw) => history.putBack(f, id, raw) }); return { ok: true, rootId: r.idRemap[m.rootId] ?? m.rootId, idRemap: r.idRemap }; },
  };
  const list = new ReadableList(plugin);
  const items = async (): Promise<Record<string, ReadableItem[]>> => Object.fromEntries((await list.look()).flatMap((f) => f.items === null ? [[f.kind.id, [{ what: "FAILED" } as any]]] : f.items.length ? [[f.kind.id, f.items]] : []));
  const act = async (id: string, what: "encrypt" | "remove", n = 0) => { const f = (await list.look()).find((x) => x.kind.id === id)!; return list.act(f.kind, f.items![n], what); };
  const old = (): string[] => [...w.files.keys()].filter((p) => p.endsWith(".jsonl")).sort();
  return { w, app, history, plugin, list, items, act, old, shown, plain, drafts, reads: () => reads, forgetReads: () => { reads = []; } };
}
type World = ReturnType<typeof world>;
// leaveElsewhere: as a Stashpad before 0.710.0, which left a note in a subfolder behind.
const lock = async (x: World, id: string, folder = "Team"): Promise<string> => (await lockSubtree(x.app, folder, id as any, K, null, false, undefined, [], { history: x.history, leaveElsewhere: true })).blobPath;
/** As a Stashpad before 0.653.46 left it. */
async function lockOld(x: World, id: string, folder = "Team"): Promise<string> {
  const blob = (await lockSubtree(x.app, folder, id as any, K, null, false, undefined, [], {})).blobPath, meta = blob.replace("stashenc", "stashmeta");
  const m = JSON.parse(x.w.text(meta)!); delete m.ids; x.w.putText(meta, JSON.stringify(m));
  return blob;
}

const run = async (): Promise<void> => {
  __eq([homeOf("Team/archive", ["Team", "Team/archive"]), homeOf("Team/sub/x.md", ["Team"]), homeOf("Else/archive", [])], ["Team", "Team", "Else"], "an archive belongs to its Stashpad");
  __eq([strayPath("Team", "../x"), strayPath("Team", "../../x"), strayPath("Team", "../../../x"), strayPath("Team", "../../../../x"), strayPath("Team", "../history/aaaaaa")],
    ["Team/.stashpad/x.jsonl", "Team/x.jsonl", null, null, null], "an id that leads out of the Stashpad, or to another note's versions, is left alone");
  __eq(startMessage(["1 a", "2 b", "3 c"]).includes("1 a, 2 b and 3 c"), true, "one message for all kinds");

  { // nothing
    const x = world(); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); await x.history.capture("Team", "aaaaaa", "old", null); await x.history.capture("Team", "gone11", "old", null);
    await x.list.atStart(); __eq([await x.items(), x.shown], [{}, []], "nothing encrypted: no list, no message");
    await lock(x, "aaaaaa"); await x.list.atStart(); __eq([await x.items(), x.shown], [{}, []], "a lock that took everything: the same");
  }
  { // old versions: encrypt
    const x = world(); x.w.putText("Team/secretname-aaaaaa.md", N("aaaaaa")); x.w.putText("Team/b-bbbbbb.md", N("bbbbbb", "aaaaaa"));
    for (const id of ["aaaaaa", "bbbbbb", "gone11"]) await x.history.capture("Team", id, `${id} old`, null);
    const blob = await lockOld(x, "aaaaaa"); x.w.putText("Team/live-cccccc.md", N("cccccc")); await x.history.capture("Team", "cccccc", "x", null);
    const i = (await x.items())["old-versions"];
    __eq([i.length, i[0].size, !!i[0].encrypt, i[0].note], [1, 3, true, "2 of them may also belong to notes that were deleted."], "the locked note's, and maybe the ones under it; never a readable note's");
    await x.list.atStart();
    __eq([x.shown.length, JSON.stringify(x.shown).includes("secretname"), JSON.stringify(x.shown).includes("Team")], [1, false, false], "one message, no names");
    x.forgetReads(); await x.items(); __eq(x.reads(), [], "a second look reads no file");
    const said = await x.act("old-versions", "encrypt");
    __eq([x.old(), /versions of 1 note are still readable/.test(said ?? "")], [["Team/.stashpad/history/cccccc.jsonl", "Team/.stashpad/history/gone11.jsonl"], true], "both went into the locked file; the deleted note's stays and that's said");
    __eq([x.w.text("Team/secretname-aaaaaa.md"), [...x.w.files.keys()].some((p) => p.endsWith(".stashenc"))], [null, true], "locked again");
    const now = [...x.w.files.keys()].find((p) => p.endsWith(".stashenc"))!; await x.plugin.unlockBundleAtResult(now);
    __eq((await x.history.read("Team", "bbbbbb")).map((e) => e.b), ["bbbbbb old"], "and unlocking brings them back"); void blob;
  }
  { // 0.710.3: old versions of a note with one in a subfolder, left out by an older lock
    const x = world(); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); x.w.putText("Team/b-bbbbbb.md", N("bbbbbb", "aaaaaa")); x.w.putText("Team/Ideas/c-cccccc.md", N("cccccc", "aaaaaa"));
    await lock(x, "aaaaaa"); await x.history.putBack("Team", "aaaaaa", `${JSON.stringify({ t: 1, b: "old" })}\n`);
    const kind = Object.keys(await x.items()).find((k) => k.includes("versions"))!;
    __eq([await x.act(kind, "encrypt"), x.old(), [...x.w.files.keys()].filter((p) => p.endsWith(".md"))], [null, [], ["Team/Ideas/c-cccccc.md"]], "the versions are in the locked file, and the notes that were locked are again");
  }
  { // no key: nothing changes. Remove.
    const x = world(); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); await x.history.capture("Team", "aaaaaa", "old", null); await x.history.trashHistory("Team", "aaaaaa");
    await lockOld(x, "aaaaaa"); x.plugin.key = null;
    const read = x.app.vault.adapter.read; x.app.vault.adapter.read = async () => { throw new Error("EBUSY"); };
    const fresh = new ReadableList({ ...x.plugin, historySweep: new HistorySweep(x.app, () => x.history, () => []) });
    __eq((await fresh.look()).every((f) => f.partial), true, "a locked file's sidecar can't be read: never a plain 'nothing found'"); x.app.vault.adapter.read = read;
    const before = [...x.w.files.keys()].sort(); __eq([await x.act("old-versions", "encrypt"), [...x.w.files.keys()].sort()], ["", before], "not unlocked: nothing touched");
    const f = (await x.list.look()).find((k) => k.kind.id === "old-versions")!;
    const remove = x.app.vault.adapter.remove; x.app.vault.adapter.remove = async () => { throw new Error("EBUSY"); };
    __eq([/refused/.test((await x.list.act(f.kind, f.items![0], "remove")) ?? ""), x.old().length], [true, 1], "the disk refuses: said");
    x.app.vault.adapter.remove = remove;
    __eq([await x.list.act(f.kind, f.items![0], "remove"), x.old(), x.w.trashed], [null, [], []], "removed for good, not into a trash");
    __eq(await x.list.act(f.kind, f.items![0], "remove"), "That's already been taken care of.", "another device was first");
  }
  { // more than was shown: nothing goes
    const x = world(); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); x.w.putText("Team/b-bbbbbb.md", N("bbbbbb", "aaaaaa")); await x.history.capture("Team", "aaaaaa", "old", null); await lockOld(x, "aaaaaa");
    const f = (await x.list.look()).find((k) => k.kind.id === "old-versions")!; await x.history.capture("Team", "bbbbbb", "old", null);
    __eq([/changed/.test((await x.list.act(f.kind, f.items![0], "remove")) ?? ""), x.old().length], [true, 2], "not what was confirmed: nothing removed");
  }
  { // a refused removal, in a lock of today
    const x = world(); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); await x.history.capture("Team", "aaaaaa", "old", null);
    const remove = x.app.vault.adapter.remove; x.app.vault.adapter.remove = async (p: string) => { if (p.endsWith(".jsonl")) throw new Error("EBUSY"); return remove(p); };
    await lock(x, "aaaaaa"); x.app.vault.adapter.remove = remove;
    __eq([Object.keys(await x.items()), x.old().length], [["stuck-versions"], 1], "listed"); await x.act("stuck-versions", "encrypt"); __eq([x.old(), await x.items()], [[], {}], "encrypted after all");
  }
  { // a note left behind, also one whose parent is in the locked file
    const x = world(["Team", "Team/sub"]); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); x.w.putText("Team/sub/covered-bbbbbb.md", N("bbbbbb", "aaaaaa")); x.w.putText("Team/c-cccccc.md", N("cccccc")); x.w.putText("Else/d-dddddd.md", N("dddddd", "aaaaaa"));
    __eq(await x.items(), {}, "nothing is locked yet");
    await lock(x, "aaaaaa"); const i = (await x.items())["left-notes"];
    __eq(i?.map((y) => [y.what, y.where, !!y.remove]), [["Hidden note", "Team/sub", false]], "only the one in that Stashpad, its name covered, never offered for removal");
    __eq([await x.act("left-notes", "encrypt"), x.w.text("Team/sub/covered-bbbbbb.md"), await x.items()], [null, null, {}], "encrypted");
  }
  { // 0.710.2: where a note left in a subfolder goes when it's encrypted there; and one that can't be yet
    const x = world(["Team", "Team/Own"]); x.w.putText("Team/a-aaaaaa.md", N("aaaaaa")); x.w.putText("Team/b-bbbbbb.md", N("bbbbbb", "aaaaaa"));
    x.w.putText("Team/Plain/c-cccccc.md", N("cccccc", "bbbbbb")); x.w.putText("Team/Own/Home.md", N("__root__")); x.w.putText("Team/Own/d-dddddd.md", N("dddddd", "aaaaaa"));
    x.w.putText("Team/Plain/e-eeeeee.md", N("eeeeee", "aaaaaa")); x.w.putText("Team/Plain/Deep/f-ffffff.md", N("ffffff", "eeeeee"));
    await lock(x, "aaaaaa");
    const left = async (): Promise<unknown> => (await x.items())["left-notes"]?.map((y) => [y.what, y.where, !!y.encrypt, y.note?.split(". ")[0]]).sort();
    const above = "The note it's under is locked in “Team”, which is another Stashpad";
    __eq(await left(), [["c", "Team/Plain", true, undefined], ["d", "Team/Own", true, above], ["e", "Team/Plain", false, "It can't be encrypted yet: a note under this one is in a subfolder: “f” in “Deep”"]], "in a plain subfolder it comes back under that note, so nothing is said (0.711.2); a nested Stashpad, saying what encrypting does");
    const asked = x.app.vault.read, all = x.app.metadataCache, read: string[] = [];
    x.app.vault.read = (f: any) => { read.push(f.path); return asked(f); };
    all.getFileInfo = (p: string) => x.app.vault.getAbstractFileByPath(p)?.stat;
    await x.items(); __eq(read, [], "and no note Obsidian knows is read for it");
    x.w.putText("Team/Plain/f-ffffff.md", x.w.text("Team/Plain/Deep/f-ffffff.md")!); x.w.files.delete("Team/Plain/Deep/f-ffffff.md");
    __eq((await left() as unknown[][]).map((l) => l[2]), [true, true, true], "moved next to it: it can be encrypted");
    const shown = (await x.list.look()).find((f) => f.kind.id === "left-notes")!, e = shown.items!.find((i) => i.what === "e")!, was = x.w.text("Team/Plain/f-ffffff.md")!;
    x.w.files.delete("Team/Plain/f-ffffff.md"); x.w.putText("Team/Plain/Deep/f-ffffff.md", was);
    __eq((await x.list.act(shown.kind, e, "encrypt"))?.split(":")[0], "It can't be encrypted yet", "moved away again since the list was drawn: it says why nothing happened");
    x.w.files.delete("Team/Plain/Deep/f-ffffff.md"); x.w.putText("Team/Plain/f-ffffff.md", was);
    for (let n = 0; n < 3; n++) __eq(await x.act("left-notes", "encrypt"), null, "encrypted");
    __eq([await x.items(), [...x.w.files.keys()].filter((p) => p.endsWith(".md"))], [{}, ["Team/Own/Home.md"]], "nothing readable is left");
  }
  { // 0.711.3: the parent is in the archive, which isn't another Stashpad
    const x = world(["Team"]); x.w.putText("Team/archive/a-aaaaaa.md", N("aaaaaa")); x.w.putText("Team/b-bbbbbb.md", N("bbbbbb", "aaaaaa"));
    await lock(x, "aaaaaa", "Team/archive");
    __eq((await x.items())["left-notes"]?.map((y) => y.note?.split(". ")[0]), ["The note it's under is locked in the archive of “Team”"], "named as the archive");
  }
  { // the parent is locked in a plain subfolder, or deleted: the note finds it again
    const x = world(["Team"]); x.w.putText("Team/Plain/a-aaaaaa.md", N("aaaaaa")); x.w.putText("Team/b-bbbbbb.md", N("bbbbbb", "aaaaaa"));
    await lock(x, "aaaaaa", "Team/Plain");
    __eq((await x.items())["left-notes"]?.map((y) => [y.what, !!y.encrypt, y.note]), [["b", true, undefined]], "nothing to say about its place");
    const f = { holds: new Map([["p", [{ dir: "Team/trash", deleted: true }]]]), notes: new Map() } as any;
    __eq(parentLockedIn({ path: "Team/b.md", parent: "p" }, f, () => null), null, "nor when the note above it is in the trash");
  }
  { // secure folder's versions, an ordinary note's, files, drafts; a kind that fails doesn't stop the rest
    const x = world(); x.w.putText("Safe/.stashpad/history/aaaaaa.jsonl", '{"t":1,"b":"x"}\n'); x.plain.Safe = [{ path: "Safe/my secret.md", name: "my secret.md" }];
    x.w.putText("Team/a-aaaaaa.md", N("aaaaaa"));
    x.w.putText("Whole/Whole.stashenc", "sealed"); x.w.putText("Whole/Whole.stashmeta", JSON.stringify({ kind: "rawfolder", originalFolder: "Whole", title: "Whole", rootId: "", count: 1 })); x.w.putText("Other/one.stashenc", "sealed"); x.w.putText("Other/one.stashmeta", JSON.stringify({ kind: "rawfolder", originalFolder: "Other", title: "one.md", rootId: "", count: 1 }));
    await x.history.capture(NoteHistoryStore.VAULT, "Other/two.md", "x", null);
    await x.history.capture(NoteHistoryStore.VAULT, "Whole/my secret.md", "x", null); await x.history.capture(NoteHistoryStore.GONE, goneId("Safe/my secret.md", 1765000000000), "x", null); await x.history.capture(NoteHistoryStore.VAULT, "Else/fine.md", "x", null);
    x.drafts.push({ id: "d1", folder: "Team", text: "my secret", modified: 1 }, { id: "d2", folder: "Team", text: "y", modified: 1 });
    const i = await x.items();
    __eq([i["stuck-versions"].map((y) => [y.where, y.size]), i["secure-files"].length, i.drafts.map((y) => y.size)], [[["Safe", 1], ["Whole", 1], ["Safe", 1]], 1, [2]], "each where it belongs");
    __eq(JSON.stringify(Object.values(i).flat().map((y) => [y.what, y.where, y.note, y.remove?.warn])).includes("my secret"), false, "and no names");
    await x.list.atStart(); __eq([x.shown.length, x.shown[0].message.includes("my secret")], [1, false], "one message");
    x.plugin.plainFilesInSecure = async () => { throw new Error("no"); };
    const j = await x.items(); __eq([j["secure-files"][0].what, j.drafts.length], ["FAILED", 1], "one kind that fails leaves the others");
  }
  { // an id with a way out in it
    const x = world(); x.w.putText("Team/a.md", N("../x")); x.w.putText("Team/.stashpad/x.jsonl", '{"t":1,"b":"old"}\n'); x.w.putText("Team/.stashpad/history/x.jsonl", '{"t":1,"b":"another note"}\n');
    const blob = await lockOld(x, "../x"); __eq([readId(JSON.parse(x.w.text(blob.replace("stashenc", "stashmeta"))!).rootId), Object.keys(await x.items())], ["../x", ["stray-versions"]], "found");
    __eq([await x.act("stray-versions", "remove"), x.old()], [null, ["Team/.stashpad/history/x.jsonl"]], "removed, and not the versions of the note called x");
  }
};
await run();
