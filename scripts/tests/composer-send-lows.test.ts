/* 0.664.0 (review lows, composer group 1): text and links kept through a slow
 * or failed send, its Undo and Redo, and a cut that couldn't be read. */
(globalThis as any).window ??= globalThis;
import { ListPick } from "../../src/list-pick";
import { TFile } from "obsidian";
import { StashpadView } from "../../src/view";
import { leftAfterSend, relinkMoved } from "../../src/kept-text";

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const file = (path: string): any => Object.assign(Object.create(TFile.prototype), { path, name: path.split("/").pop(), basename: path.split("/").pop()!.replace(/\.md$/, ""), extension: path.split(".").pop() });

function view(extra: Record<string, unknown> = {}): any {
  const v: any = Object.create(StashpadView.prototype);
  Object.defineProperty(v, "noteFolder", { value: "S", writable: true });
  const renames: Record<string, string> = {};
  const drafts: Record<string, { folder: string; text: string }> = {};
  const recent: string[] = [];
  const undos: any[] = [];
  let n = 0;
  Object.assign(v, {
    renames, drafts, recent, undos, viewClosed: false, composerDraft: "", activeDraftId: null,
    composerInputEl: { value: "", setSelectionRange() { /* none */ }, focus() { /* none */ } },
    composerCreatedAttachments: new Set<string>(),
    plugin: {
      settings: {}, noteClipboard: null,
      clearNoteClipboard() { this.noteClipboard = null; },
      followingFolder: (f: string) => () => renames[f] ?? f,
      keepAsDraft: async (folder: string, text: string, _lead: string, copy?: any) => { const id = `d${++n}`; drafts[id] = { folder, text }; if (copy) { copy.id = id; copy.wrote = text; } },
      dropKeptCopy: (id: string, text: string) => { if (drafts[id]?.text === text) delete drafts[id]; },
      notifications: { show: (o: any) => { v.said = o.message; } },
    },
    forgetSend() { /* none */ }, saveDraft: async () => { /* none */ },
    recordLastSubmitted: async (t: string, f?: string) => { recent.push(`${f ?? v.noteFolder}|${t}`); },
    beginBulkRender() { /* none */ }, endBulkRender() { /* none */ }, render() { /* none */ }, fmSync: { flush: async () => { /* none */ } },
    pushUndo: (folder: string, e: any) => { undos.push({ folder, ...e }); },
    refreshCreatedBaselines: async () => { /* none */ }, refuseUndoIfCreatedChanged: async () => { /* none */ },
    fileForNote: () => null, tree: { rebuild() { /* none */ }, get: () => null, getChildren: () => [] },
    app: { vault: { getAbstractFileByPath: () => null, adapter: { exists: async () => true } }, metadataCache: { getFileCache: () => null } }, log: { append: async () => { /* none */ } },
  }, extra);
  return v;
}
const texts = (v: any): string[] => Object.values(v.drafts as Record<string, { folder: string; text: string }>).map((d) => `${d.folder}|${d.text}`);

async function run(): Promise<void> {
  // L325: typed in front of the sent text while it was being written.
  __eq([leftAfterSend("idea", "more\nidea"), leftAfterSend("idea", "more idea"), leftAfterSend("happy", "unhappy"), leftAfterSend("idea", "new"), leftAfterSend("", "x")],
    ["more", "more", "unhappy", "new", "x"], "leftAfterSend: text set apart in front stays alone; a changed word stays whole");

  // L76, L92, L323: links to moved files.
  __eq(relinkMoved("![[S/_attachments/a.png]] ![[S/_attachments/a.png|300]] ![[S/_attachments/a.png.bak]]", new Map([["S/_attachments/a.png", "R/_attachments/a 1.png"]])),
    "![[R/_attachments/a 1.png]] ![[R/_attachments/a 1.png|300]] ![[S/_attachments/a.png.bak]]", "relinkMoved: whole paths only");

  // The moves are reported, and the notice names the folder the text came from (L87).
  {
    const files: Record<string, any> = { "S/_attachments/a.png": file("S/_attachments/a.png"), "S/_attachments/b.png": file("S/_attachments/b.png") };
    const v = view({ ensureFolder: async () => { /* none */ }, attachmentReferencedElsewhere: () => false });
    v.app = { vault: { getAbstractFileByPath: (p: string) => files[p] ?? null }, fileManager: { renameFile: async () => { /* none */ } } };
    v.composerCreatedAttachments.add("S/_attachments/a.png");
    v.noteFolder = "T"; // the tab moved on while the send ran
    const moves = new Map<string, string>();
    const out = await v.rehomeComposerAttachments("![[S/_attachments/a.png]] ![[S/_attachments/b.png]]", "R", "S", moves);
    __eq([out, moves.get("S/_attachments/a.png")], ["![[R/_attachments/a.png]] ![[S/_attachments/b.png]]", "R/_attachments/a.png"], "a cross-folder send reports what it moved");
    __eq([v.said.includes("stayed in **S**"), v.said.includes("**T**")], [true, false], "its notice names the folder the text was typed in");
  }

  // 0.664.1 (L208): the composer links what it attached by file name.
  {
    const files: Record<string, any> = {};
    for (const p of ["S/_attachments/a-1.png", "S/_attachments/b-1.pdf", "S/_attachments/old.png", "R/_attachments/a-1.png"]) files[p] = file(p);
    const renamed: string[] = [];
    const v = view({ ensureFolder: async () => { /* none */ }, attachmentReferencedElsewhere: () => false });
    v.app = { vault: { getAbstractFileByPath: (p: string) => files[p] ?? null }, fileManager: { renameFile: async (f: any, to: string) => { renamed.push(`${f.path} > ${to}`); } } };
    for (const p of ["S/_attachments/a-1.png", "S/_attachments/b-1.pdf"]) v.composerCreatedAttachments.add(p);
    const moves = new Map<string, string>();
    const out = await v.rehomeComposerAttachments("a.png ![[a-1.png|300]] [[b-1.pdf]] ![[old.png]] [[some note]]", "R", "S", moves);
    const taken = renamed[0].split("/").pop()!; // R already has an a-1.png: the moved one gets another name
    __eq([renamed.length, taken !== "a-1.png", renamed[1], out], [2, true, "S/_attachments/b-1.pdf > R/_attachments/b-1.pdf", `a.png ![[${taken}|300]] [[b-1.pdf]] ![[old.png]] [[some note]]`], "attached files linked by name go along, embedded or not; other links stay");
    __eq([relinkMoved("raw ![[a-1.png]]", moves), v.said.includes("stayed")], [`raw ![[${taken}]]`, false], "text put back links the new name, and nothing is said about other files");
    v.composerCreatedAttachments = new Set(["S/_attachments/c-1.png"]);
    v.forgetStaged(["S/_attachments/c-1.png"], "failed ![[c-1.png]]");
    __eq([...v.composerCreatedAttachments], ["S/_attachments/c-1.png"], "a failed part's file linked by name stays staged");
  }

  // L205, L323: only what this send staged, less what its unsent part links to.
  {
    const v = view();
    for (const p of ["S/_attachments/a.png", "S/_attachments/b.png", "S/_attachments/next.png"]) v.composerCreatedAttachments.add(p);
    v.forgetStaged(["S/_attachments/a.png", "S/_attachments/b.png"], "failed line ![[S/_attachments/b.png]]");
    __eq([...v.composerCreatedAttachments], ["S/_attachments/b.png", "S/_attachments/next.png"], "the failed part's file and one attached since stay staged");
  }

  // L84, L324: an identical line that failed doesn't take the saved one with it.
  // L75, L161: the text goes back to the folder it was typed in, through a rename.
  // L83: Redo records the send there, and takes back the draft the Undo made.
  {
    let calls = 0;
    const v = view({ createNoteUnder: async (body: string, _p: unknown, o: any) => {
      calls++;
      if (calls === 2) return null;
      o.collectInto.push({ path: `S/${calls}.md`, content: `---\nid: n${calls}\n---\n${body}\n` });
      v.noteFolder = "T"; // the tab moved on during the split
      return `n${calls}`;
    } });
    const { failed } = await v.createNotesBatch(["same", "same", "other"], null, { targetFolder: "S", sentFrom: "S" }, "same\nsame\nother", "S");
    __eq(failed, ["same"], "split: the failed line is returned");
    v.renames.S = "S2";
    await v.undos[0].undo();
    __eq(texts(v), ["S2|same\n\nother"], "split Undo: each saved line once, as a draft of the folder it was typed in");
    v.recent.length = 0;
    await v.undos[0].redo();
    __eq([texts(v), v.recent], [[], ["S2|same\n\nother"]], "split Redo: that draft goes, and the send is recorded for its own folder");
    await v.undos[0].undo();
    Object.values(v.drafts as Record<string, any>)[0].text = "changed since";
    await v.undos[0].redo();
    __eq(texts(v), ["S2|changed since"], "split Redo: a draft changed since the Undo stays");
  }

  // L202, L327: a cut note that can't be read: nothing pasted, nothing deleted, still cut.
  {
    const trashed: string[] = []; const pasted: string[] = [];
    const nodes: Record<string, any> = { a: { id: "a", created: "", file: file("S/a.md") }, b: { id: "b", created: "", file: file("S/b.md") } };
    const clip = { mode: "cut", folder: "S", ids: ["a", "b"], text: "a b" };
    const make = (from: string): any => {
      const v = view({ insertIntoComposer: (t: string) => { pasted.push(t); }, formatTimeInline: () => "t" });
      v.tree.get = (id: string) => nodes[id];
      v.app.vault.cachedRead = async (f: any) => { if (f.path.endsWith("b.md")) throw new Error("offline"); return "text"; };
      v.app.fileManager = { trashFile: async (f: any) => { trashed.push(f.path); return true; } };
      v.snapshotNotes = async () => []; v.restoreSnapshots = async () => { /* none */ }; v.pick = new ListPick();
      v.app.vault.getFiles = () => []; v.plugin.settings = {}; // 0.686.0: nothing is locked under them
      Object.assign(v.plugin, {
        stopForSubfolders: async () => false,
        app: v.app, noteClipboard: { ...clip, folder: from }, readNoteTexts: async () => [], orderedSubtreeNodes: async () => Object.values(nodes).map((x: any) => ({ ...x, depth: 0 })),
        subtreeFilePaths: async () => [], snapshotPaths: async () => [], subtreeNoteTexts: async () => [], refreshOpenViewsForFolder() { /* none */ },
        trashSubtrees: async () => { trashed.push("subtree"); return []; },
      });
      return v;
    };
    for (const from of ["S", "R"]) {
      const v = make(from);
      await v.completeCutIntoComposer();
      __eq([pasted, trashed, v.plugin.noteClipboard?.folder], [[], [], from], `cut from ${from === "S" ? "this" : "another"} folder, one note unreadable: nothing pasted or deleted, still cut`);
      pasted.length = trashed.length = 0;
    }
  }
}
await run();
export {};
