/* 0.653.60 (review (r) round 2): the cursor stays on its note when rows change,
 * a hidden note leaves the selection, pickers don't show covered notes' words,
 * a text file's preview loads, a link doesn't convert a folder unasked. */
(globalThis as any).window ??= globalThis;
import { TFile } from "obsidian";
import { StashpadView } from "../../src/view";
import { ListPick } from "../../src/list-pick";
import { MediaViewerModal } from "../../src/media-viewer";
import * as picker from "../../src/note-picker";
import { setCoverCheck } from "../../src/cover";
import StashpadPlugin from "../../src/main";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
declare const __assert: (c: unknown, m: string) => void;

const mk = (path: string): any => { const f: any = new TFile(); f.path = path; f.name = path.split("/").pop(); f.basename = f.name.replace(/\.[^.]+$/, ""); f.extension = f.name.split(".").pop(); return f; };
const node = (id: string, parent: string | null = "__root__"): any => ({ id, parent, file: mk(`S/${id}.md`), children: [] });

// --- rows, cursor, selection: refreshList with the real methods
const nodes: Record<string, any> = { __root__: node("__root__", null) };
for (const id of ["A", "B", "C", "N", "Z"]) nodes[id] = node(id);
nodes.K = node("K", "A");
function view(rows: string[]): { v: any; show: (ids: string[]) => void } {
  let raw = rows.map((id) => nodes[id]);
  const v: any = Object.create(StashpadView.prototype);
  Object.defineProperty(v, "noteFolder", { value: "S" });
  const list: any = { scrollTop: 0, clientHeight: 0, scrollHeight: 100, empty() { /* none */ } };
  Object.assign(v, {
    pick: new ListPick(), currentChildren: [],
    focusId: "__root__", contextView: null, inListPicker: null, listEl: list, viewRoot: {},
    tree: { get: (i: string) => nodes[i], getRoot: () => nodes.__root__, getChildren: () => [] },
    said: 0, plugin: { notifyStashpadSelectionChanged() { v.said++; } },
    syncLevelScopedState() { /* none */ }, populateListBody() { /* none */ }, populateContextBody() { /* none */ },
    collectViewItems: () => raw, filterChildren: (x: any[]) => x, contextViewItems: () => raw,
  });
  v.refreshList();
  return { v, show: (ids) => { raw = ids.map((id) => nodes[id]); v.refreshList(); } };
}
const acts = (v: any): string[] => v.getActionTargets().map((n: any) => n.id);
// (Every way a pick ends, against what Delete then takes: list-pick.test.ts.)
{
  const { v, show } = view(["A", "B", "C"]);
  v.pick.only(["B"]); v.pick.unselect(); // only the ring, nothing selected
  show(["N", "A", "B", "C"]);
  __eq(acts(v), ["B"], "a row added above: the cursor stays on its note");
  show(["C", "B", "A"]);
  __eq(acts(v), ["B"], "sorted another way: still on it");
  show(["C", "A"]);
  __eq(acts(v), ["A"], "its note is gone: the place in the list stays");
  show(["C"]);
  __eq(v.cursorIdx, 0, "and never points past the end");
  v.pick.none(); show(["A", "C"]);
  __eq(v.cursorIdx, -1, "no cursor stays no cursor");
}
{
  const { v, show } = view(["A", "B", "C"]);
  v.inListPicker = { activeIdx: 2, mode: "nest", sourceIds: ["A"] };
  show(["N", "A", "B", "C"]);
  __eq(v.currentChildren[v.inListPicker.activeIdx].id, "C", "the target of an open nest step stays on its note");
}
{
  const { v, show } = view(["A", "B", "C"]);
  v.pick.only(["K"]); v.focusId = "A"; // opened another level, which put the cursor on its 2nd row
  show(["N", "K", "B"]);
  __eq(v.cursorIdx, 1, "another level's list: the cursor set for it stands");
}
{
  const { v, show } = view(["A", "B", "C"]);
  v.pick.only(["B", "C"]);
  show(["A", "C"]);
  __eq([acts(v), v.cursorIdx, v.lastSelected, v.firstSelectedId], [["C"], 1, null, null], "a selected note a filter hides is no longer acted on");
  show(["A"]);
  __eq([v.selection.size, acts(v)], [0, []], "all of them hidden: the note that took the place isn't acted on");
  __eq(v.said, 2, "the side panel hears of it each time");
}

{
  // r3 M1: a covered note is "Hidden note" in the breadcrumb.
  const b: any = Object.create(StashpadView.prototype); b.coveredWhenRead = new WeakSet();
  b.isObscured = (n: any) => n.id === "A"; b.titleForNode = (n: any) => `title-${n.id}`;
  __eq([b.shownTitle(nodes.A), b.shownTitle(nodes.B)], ["Hidden note", "title-B"], "a covered crumb hides its title");
  // 0.667.1: deleted since, its own setting can't be read any more.
  let live: any = nodes.B.file; b.app = { vault: { getAbstractFileByPath: () => live } }; b.coveredWhenRead.add(nodes.B.file);
  const there = b.shownTitle(nodes.B); live = null;
  __eq([there, b.shownTitle(nodes.B)], ["title-B", "Hidden note"], "a note covered when it was deleted stays unnamed in the message");
}

// --- a text file's preview
async function preview(linkText: string, now?: any): Promise<string> {
  const f = mk("S/_attachments/log-1.csv"); let shown = "";
  const el: any = () => ({ createDiv: () => el(), createEl: () => el(), createSpan: () => el(), toggleClass() { /* */ }, addClass() { /* */ }, setText: (t: string) => { shown = t; }, style: { setProperty() { /* */ } } });
  const m: any = Object.create(MediaViewerModal.prototype);
  Object.assign(m, { app: { vault: { cachedRead: async () => { if (now) { m.items = [{ path: linkText, file: now }]; m.slideNo = 1; } return "a,b"; } } }, items: [{ path: linkText, file: f }], idx: 0, panEl: el(), applyTransform() { /* */ }, renderFileFacts() { /* */ } });
  await m.showTextPreview(f, "csv");
  return shown;
}

// --- pickers
function drawn(item: any, notes: any[], covered: string[], q: string): string {
  setCoverCheck((f) => covered.includes(f.path));
  const out: string[] = [];
  const el = (): any => ({ addClass() { /* */ }, appendText: (t: string) => { out.push(t); }, setText: (t: string) => { out.push(t); }, createDiv: (o: any) => { if (o?.text) out.push(o.text); return el(); }, createSpan: (o: any) => { if (o?.text) out.push(o.text); return el(); }, createEl: (_t: string, o: any) => { if (o?.text) out.push(o.text); return el(); } });
  const s: any = Object.create(picker.StashpadSuggest.prototype);
  Object.assign(s, { opts: { mode: "search", localFolder: "S" }, notes, noteIndex: null, highlightMemo: null, crossFolderIndex: null, inputEl: { value: q }, tree: { get: (i: string) => nodes[i] }, titleFn: (n: any) => `title-${n.id}`, createdMsFor: () => null });
  s.renderSuggestion(item, el());
  return out.join("|");
}

const done = (async () => {
  __eq(await preview("log-1.csv"), "a,b", "a text file linked by its name alone shows its text");
  __eq(await preview("log-1.csv", mk("S/other.csv")), "Loading…", "moved on to another file: the old text isn't drawn");

  const notes = [{ node: nodes.A, title: "title-A", body: "parent words" }, { node: nodes.K, title: "title-K", body: "secret plan\nmore secret" }];
  const item = { id: "K", label: "title-K", node: nodes.K, kind: "note", matchLine: 0, bodyPreview: "secret plan" };
  __assert(/secret/.test(drawn(item, notes, [], "secret")), "an uncovered note shows its words");
  const hid = drawn(item, notes, ["S/K.md"], "secret");
  __assert(hid.startsWith("Hidden note") && !/secret|title-K/.test(hid), "a covered note's result shows none of them");
  const under = drawn(item, notes, ["S/A.md"], "secret");
  __assert(/secret/.test(under) && !/parent words|title-A/.test(under), "nor does its child's result show the covered parent");
  const cf = (id: string, parentId: string | null): any => ({ file: mk(`T/${id}.md`), folder: "T", id, title: `t-${id}`, body: "", parentId, parentBlurb: parentId ? `t-${parentId}` : undefined });
  const p = cf("p", null), c = cf("c", "p"), cross = [p, c].map((x) => ({ node: null, title: x.title, body: `${x.id}-body`, cross: x }));
  const far = { id: "cross:T:c", label: "t-c", node: null, kind: "note", matchLine: -1, crossFolder: "T", crossId: "c", crossFile: c.file };
  __assert(/c-body.*t-p/.test(drawn(far, cross, [], "zz")), "another folder's result shows its parent");
  const farHid = drawn(far, cross, ["T/p.md", "T/c.md"], "zz");
  __assert(!/c-body|t-p|t-c/.test(farHid) && /Hidden note/.test(farHid), "covered there: neither its words nor its parent's");

  // --- a link to an ordinary folder
  const link = async (why: string, ok = true, disk = false): Promise<string | null> => {
    const pl: any = Object.create(StashpadPlugin.prototype);
    Object.assign(pl, { app: {}, checkNewStashpadFolderOnDisk: async () => (ok ? { ok, why } : { ok, why: "inside", path: "Journal/x", stashpad: "Journal" }), unparsedNoteClaims: async () => disk });
    return await pl.linkFolderRefusal("Journal", true);
  };
  __assert((await link("free"))?.includes("ordinary folder"), "a link nobody clicked doesn't turn a folder into a Stashpad");
  __eq([await link("already"), await link("internal"), await link("free", true, true)], [null, null, null], "a Stashpad (also one not read yet) just opens");
  __assert(await link("", false), "a folder that can't be one is refused as before");
})();
await done;
export {};
