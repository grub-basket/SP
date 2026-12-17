/* 0.691.8: a command only ever works on what the list shows as picked. The
 * table: every way a pick can end, followed by Delete, Down + Delete and
 * Up + Delete, with the real view methods and the classes they paint. */
(globalThis as any).window ??= globalThis;
import { TFile } from "obsidian";
import { StashpadView } from "../../src/view";
import { resolveItems } from "../../src/commands/export-doc";
import { StashpadCommandPalette } from "../../src/command-palette";
import { ListPick } from "../../src/list-pick";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
declare const __assert: (c: unknown, m: string) => void;

const mk = (path: string): any => { const f: any = new TFile(); f.path = path; f.name = path.split("/").pop(); f.basename = f.name.replace(/\.[^.]+$/, ""); f.extension = "md"; return f; };

/** An element with just enough for the list's own painting. */
class El {
  set = new Set<string>(); dataset: Record<string, string> = {};
  classList = { contains: (c: string) => this.set.has(c), toggle: (c: string, on: boolean) => { if (on) this.set.add(c); else this.set.delete(c); } };
  constructor(cls: string) { this.set.add(cls); }
}

/** Inside note P (parent Q), with these rows. */
function inside(rows: string[]): any {
  const nodes: Record<string, any> = {};
  const add = (id: string, parent: string | null, folder = "S"): void => { nodes[id] = { id, parent, file: mk(`${folder}/${id}.md`), children: [] }; };
  add("__root__", null); add("Q", "__root__"); add("P", "Q");
  for (const id of ["1", "2", "3", "4", "new"]) add(id, "P");
  let shown = rows;
  const v: any = Object.create(StashpadView.prototype);
  let folder = "S";
  Object.defineProperty(v, "noteFolder", { get: () => folder });
  Object.defineProperty(v, "compactMode", { writable: true, value: false });
  const list: any = {
    scrollTop: 0, clientHeight: 0, scrollHeight: 100, children: [] as El[], empty() { this.children = []; },
    querySelector: (q: string) => q.includes("is-heading-row") ? list.children.find((e: El) => e.set.has("stashpad-focused")) ?? null : null,
    querySelectorAll: () => list.children.filter((e: El) => e.set.has("stashpad-note")),
  };
  const row = (n: any, i: number): void => { const e = new El("stashpad-note"); e.dataset = { id: n.id, idx: String(i) }; list.children.push(e); v.repaintSelectionClasses(); };
  const deleted: string[][] = [];
  Object.assign(v, {
    pick: new ListPick(), currentChildren: [], focusId: "P", contextView: null, inListPicker: null, pendingFocusIds: null, listEl: list, viewRoot: { isConnected: true },
    tree: { get: (i: string) => nodes[i], getRoot: () => nodes.__root__, getChildren: () => [] }, lastCursorByFocus: new Map(),
    plugin: {
      notifyStashpadSelectionChanged() { /* none */ }, notifyStashpadContentChanged() { /* none */ }, trace() { /* none */ }, notifications: { show() { /* none */ } },
      settings: { folderEncPrefs: { S: { trashEncryptContent: true }, R: { trashEncryptContent: true } } }, encryption: { isConfigured: () => true },
    },
    cursorExpandOverride: new Set(), selectionGuardKey: 0,
    syncLevelScopedState() { /* none */ }, stampSelectedCursor() { /* none */ }, revealCursorRow() { /* none */ }, isHiddenLeaf: () => false, scheduleSideReplyLinks() { /* none */ },
    collectViewItems: () => shown.map((id) => nodes[id]).filter(Boolean), filterChildren: (x: any[]) => x,
    populateListBody() {
      const h = v.headingNode();
      if (h) { const e = new El("stashpad-focused"); e.dataset.headingId = h.id; list.children.push(e); }
      v.currentChildren.forEach(row); v.repaintSelectionClasses();
    },
    renderNote: (_: unknown, n: any, i: number) => row(n, i),
    secureDeleteSources: async (t: any[]) => { deleted.push(t.map((n) => n.id)); },
  });
  v.refreshList();
  return {
    v, nodes, deleted,
    show(ids: string[]) { shown = ids; v.refreshList(); },
    rows(ids: string[]) { shown = ids; },
    folder(f: string) { folder = f; for (const id of ["7", "8"]) add(id, "__root__", f); },
    /** What the list shows as picked, read from the classes it painted. */
    lit(): string[] { return list.children.filter((e: El) => e.set.has("is-cursor") || (e.set.has("is-selected"))).map((e: El) => e.dataset.id ?? e.dataset.headingId); },
    heading(): boolean { return list.children.some((e: El) => e.set.has("stashpad-focused") && e.set.has("is-cursor")); },
  };
}
type T = ReturnType<typeof inside>;

const START: Record<string, { rows: string[]; picked: string[]; pick: (t: T) => void }> = {
  "the first row": { rows: ["1", "2", "3"], picked: ["1"], pick: (t) => t.v.selectCursor(0) },
  "the middle row": { rows: ["1", "2", "3"], picked: ["2"], pick: (t) => t.v.selectCursor(1) },
  "the last row": { rows: ["1", "2", "3"], picked: ["3"], pick: (t) => t.v.selectCursor(2) },
  "the only row": { rows: ["1"], picked: ["1"], pick: (t) => t.v.selectCursor(0) },
  "two rows": { rows: ["1", "2", "3"], picked: ["1", "2"], pick: (t) => { t.v.selectCursor(0); t.v.selectCursor(1, true); } },
  "every row": { rows: ["1", "2", "3"], picked: ["1", "2", "3"], pick: (t) => { t.v.render = () => t.v.refreshList(); t.v.cmdSelectAll(); } },
  "a row from a menu": { rows: ["1", "2", "3"], picked: ["2"], pick: (t) => t.v.pickForMenu("2") },
  "a row, after the heading": { rows: ["1", "2", "3"], picked: ["1"], pick: (t) => { t.v.selectHeadingCursor(); t.v.moveCursor(1, false); } },
  "a row, shift after the heading": { rows: ["1", "2", "3"], picked: ["1"], pick: (t) => { t.v.selectHeadingCursor(); t.v.moveCursor(1, true); } },
  "a note just sent, after the heading": { rows: ["1", "2", "new"], picked: ["new"], pick: (t) => {
    t.show(["1", "2"]); t.v.selectHeadingCursor(); t.rows(["1", "2", "new"]); t.v.autoSelectNewest = true;
    __assert(t.v.tryIncrementalAppend(), "the sent note is added at the end");
  } },
};
const left = (t: T, ids: string[]): string[] => t.v.currentChildren.map((n: any) => n.id).filter((id: string) => !ids.includes(id));
/** The ways a pick of `ids` ends. `none`: nothing may be picked afterwards. */
const END: Record<string, { none: boolean; run: (t: T, ids: string[]) => void }> = {
  "filtered out": { none: true, run: (t, ids) => t.show(left(t, ids)) },
  "completed, with completed hidden": { none: true, run: (t, ids) => { t.v.render = () => t.v.refreshList(); t.show(left(t, ids)); t.show(left(t, ids)); } },
  "every note filtered out": { none: true, run: (t) => t.show([]) },
  "deleted here": { none: false, run: (t, ids) => { const l = left(t, ids); for (const id of ids) delete t.nodes[id]; t.v.pick.moveOn(ids.map((id) => ({ id }))); t.show(l); } },
  "deleted here, the list first": { none: false, run: (t, ids) => { const l = left(t, ids); for (const id of ids) delete t.nodes[id]; t.show(l); t.v.pick.moveOn(ids.map((id) => ({ id }))); t.show(l); } },
  "deleted to Obsidian's trash": { none: true, run: (t, ids) => { const l = left(t, ids); for (const id of ids) delete t.nodes[id]; t.v.pick.none(); t.show(l); } },
  "deleted elsewhere": { none: true, run: (t, ids) => { const l = left(t, ids); for (const id of ids) delete t.nodes[id]; t.show(l); } },
  "deleted elsewhere, not redrawn yet": { none: true, run: (t, ids) => { for (const id of ids) delete t.nodes[id]; for (const id of ids) t.v.pick.toggle(id); t.v.repaintSelectionClasses(); } },
  "moved away": { none: true, run: (t, ids) => { const l = left(t, ids); for (const id of ids) t.nodes[id].parent = "Q"; t.show(l); } },
  "another level opened by code": { none: true, run: (t) => { t.v.focusId = "Q"; t.show(["P"]); } },
  "another folder": { none: true, run: (t) => { t.v.pick.reset(); t.folder("R"); t.v.focusId = "__root__"; t.show(["7", "8"]); } },
  "undo of a note not shown here": { none: true, run: (t, ids) => { t.show(left(t, ids)); t.v.pick.whenShown(["Q"]); t.v.repaintSelectionClasses(); } },
  "undo that brings it back": { none: false, run: (t, ids) => { const all = t.v.currentChildren.map((n: any) => n.id); t.show(left(t, ids)); t.v.pick.none(); t.show(all); t.v.pick.whenShown(ids); t.v.repaintSelectionClasses(); } },
  "search cleared": { none: false, run: (t, ids) => { const all = t.v.currentChildren.map((n: any) => n.id); t.show(left(t, ids)); t.show(all); } },
  "no heading drawn any more": { none: true, run: (t, ids) => { t.v.compactMode = true; t.show(left(t, ids)); } },
};
const KEYS: Record<string, (t: T) => void> = {
  "Delete": () => { /* straight away */ },
  "Down, Delete": (t) => t.v.moveCursor(1, false),
  "Up, Delete": (t) => t.v.moveCursor(-1, false),
  "Shift+Down, Delete": (t) => t.v.moveCursor(1, true),
  "Up, Up, Delete": (t) => { t.v.moveCursor(-1, false); t.v.moveCursor(-1, false); },
  "Down, hidden again, Delete": (t) => { t.v.moveCursor(1, false); t.show(left(t, t.lit())); },
};
let checked = 0, headings = 0;
for (const [s, start] of Object.entries(START)) for (const [e, end] of Object.entries(END)) for (const [k, keys] of Object.entries(KEYS)) {
  const name = `${s}, ${e}, ${k}`, t = inside(start.rows);
  start.pick(t);
  __eq(t.lit(), start.picked, `${name}: the pick shows`);
  end.run(t, start.picked);
  if (end.none) __eq(t.lit(), [], `${name}: nothing is picked after it`);
  __assert(!t.heading(), `${name}: the heading isn't picked by itself`);
  keys(t);
  const lit = t.lit();
  await t.v.cmdDelete();
  const there = lit.filter((id) => t.nodes[id] && id !== "__root__"); // a row not redrawn yet, its note already gone: nothing is deleted
  __eq(t.deleted, there.length ? [there] : [], `${name}: Delete takes exactly what is highlighted`);
  __assert(t.heading() === (lit[0] === t.v.focusId), `${name}: the note above only with its heading highlighted`);
  if (t.heading()) headings++;
  if (k.includes("Down, Delete") || k === "Up, Delete") __assert(lit.length > 0 || t.v.compactMode, `${name}: an arrow key always lands somewhere`);
  checked++;
}
__assert(checked === Object.keys(START).length * Object.keys(END).length * Object.keys(KEYS).length && headings > 20, "the whole table ran, the heading among it");

// The heading: picked by the user, it stays picked through redraws and ends with its level.
{
  const t = inside(["1", "2"]);
  t.v.selectHeadingCursor(); t.show(["1"]); t.show([]);
  __eq([t.lit(), t.v.getActionTargets().map((n: any) => n.id)], [["P"], ["P"]], "the picked heading stays picked when rows go");
  t.v.focusId = "Q"; t.show(["P"]);
  __eq([t.lit(), t.v.getActionTargets()], [[], []], "another level: it isn't that one's heading");
  t.v.focusId = "P"; t.show(["1"]); t.v.selectHeadingCursor(); t.v.contextView = { id: "1", mode: "flat" };
  __eq(t.v.getActionTargets(), [], "'view in context' draws no heading, so there is none to act on");
}
// Opening a level: its last row, or the note itself when the list is empty, and it shows.
{
  const t = inside(["1", "2"]);
  t.v.defaultCursorToLast(); t.show(["1", "2"]); __eq(t.lit(), ["2"], "opened: the last row");
  t.rows([]); t.v.defaultCursorToLast(); t.show([]); __eq([t.lit(), t.v.getActionTargets()], [[], []], "opened empty: nothing");
  // A reload that paints before the notes in it are indexed.
  t.v.lastSelectionByFocus = new Map([["P", ["1"]]]); t.v.scheduleSelectionRestore(); t.show(["1", "2"]);
  await new Promise((r) => setTimeout(r, 200)); __eq(t.lit(), ["1"], "its rows arrive: the saved selection is back");
}
// What harmless commands may use and changing ones may not.
{
  const t = inside(["1", "2"]), ran: string[] = [];
  __eq([t.v.enclosingNote().id, t.v.getActionTargets(), t.v.actionTarget()], ["P", [], undefined], "nothing picked: the open note is there for previews, nothing else has a target");
  t.v.openNotePreview = async (n: any) => { ran.push("preview " + n.id); }; t.v.openInNewStashpadTab = async (id: string) => { ran.push("tab " + id); };
  await t.v.cmdPreviewSelected(); t.v.cmdOpenInNewStashpadTab();
  for (const c of ["cmdToggleComplete", "cmdTogglePin", "cmdToggleListPin", "cmdToggleTask", "cmdToggleObscured", "cmdAddToFocus", "cmdMoveToArchive", "cmdLockSelection", "cmdMovePicker", "cmdOutdent", "cmdSetColor", "cmdSetDue", "cmdAssign", "cmdMerge", "cmdMergeWith", "cmdMergeWithParent", "cmdCutNotes", "cmdEdit", "cmdEditQueue", "cmdSplit", "cmdReply", "cmdReact", "cmdReplyLinkPicker", "cmdClone", "cmdForkNote", "cmdDelete"]) await t.v[c]();
  __eq([ran, t.deleted], [["preview P", "tab P"], []], "nothing picked: preview and open in a tab take the open note, everything that changes a note stops");
}
// A menu on a note the list doesn't show: its command gets that note, the next one doesn't.
{
  const t = inside(["1", "2"]);
  t.v.selectCursor(0); t.v.pickForMenu("Q"); void t.v.cmdDelete();
  __eq([t.deleted, t.lit()], [[["Q"]], ["1"]], "the preview window's menu deletes its own note; the pick stays");
  await Promise.resolve();
  await t.v.cmdDelete();
  __eq(t.deleted[1], ["1"], "the next Delete takes what is highlighted again");
  t.v.pickForMenu("P"); __eq(t.lit(), ["P"], "the heading's menu picks the heading");
  t.v.selectCursor(0); t.v.selectCursor(1, true); t.v.pickForMenu("1"); __eq(t.lit(), ["1", "2"], "a menu on one of several keeps them all");
}
// Where the arrows go on from once the picked row has left the list.
for (const [was, dir, to] of [["1", 1, "2"], ["1", -1, "P"], ["2", 1, "3"], ["2", -1, "1"], ["3", 1, "2"], ["3", -1, "2"]] as const) {
  const t = inside(["1", "2", "3"]), rows = ["1", "2", "3"];
  t.v.selectCursor(rows.indexOf(was)); t.show(rows.filter((id) => id !== was)); t.v.moveCursor(dir, false);
  __eq(t.lit(), [to], `${was} hidden, ${dir > 0 ? "Down" : "Up"}: its neighbour`);
}
// What outlives the menu's click: the command palette and the export dialog.
{
  const t = inside(["1", "2"]); let palette: any = null;
  t.v.selectCursor(0); t.v.app = { commands: { commands: {}, executeCommandById: () => void t.v.cmdDelete() } };
  (StashpadCommandPalette.prototype as any).app = t.v.app;
  (StashpadCommandPalette.prototype as any).setPlaceholder = () => { /* none */ };
  (StashpadCommandPalette.prototype as any).open = function () { palette = this; };
  t.v.runQuickAction("more", t.nodes.Q); await new Promise((r) => setTimeout(r, 5)); palette.onChooseSuggestion({ id: "x", name: "x" });
  __eq(t.deleted, [["Q"]], "More commands on a note that isn't in the list: the command gets that note");
  __eq(resolveItems(t.v, "selection", [t.nodes.Q]).map((i) => i.node.id), ["Q"], "the export takes the notes its dialog was opened for");
  t.v.pick.moveOn([{ id: "Q" }]); __eq(t.lit(), ["1"], "a note deleted from its own menu: the pick stays");
  t.show(["2"]); t.v.pick.moveOn([{ id: "Q" }]); t.v.repaintSelectionClasses(); __eq(t.lit(), [], "nothing picked: deleting another note picks nothing");
}
// The heading through things that happen to other notes, and through a redraw without it.
{
  const t = inside(["1", "2"]);
  t.v.selectHeadingCursor(); t.v.pick.whenShown(["Q"]); t.show(["1", "2"]); __eq(t.lit(), ["P"], "the open note duplicated next to itself: its heading stays picked");
  t.v.pick.whenShown(["new"]); t.show(["1", "2"]); __eq(t.lit(), ["P"], "a note on its way into the list: the heading until it's there");
  t.show(["1", "2", "new"]); __eq(t.lit(), ["new"], "there: that note, and not the heading");
  t.v.selectHeadingCursor(); t.v.pick.release("1"); __eq(t.v.pick.headingId, "P", "a row that wasn't picked moved away: the pick stays");
  t.v.compactMode = true; t.show(["1"]); __eq([t.lit(), t.v.getActionTargets()], [[], []], "the heading isn't drawn: nothing is picked");
  t.v.compactMode = false; t.show(["1"]); __eq(t.lit(), ["P"], "drawn again: picked again");
  t.v.selectCursor(0); t.v.pick.release("1"); t.v.repaintSelectionClasses(); __eq(t.lit(), [], "the picked row moved away: let go");
  t.v.selectCursor(0); t.v.pickForMenu("Q"); await t.v.nestIntoNeighbor("down"); __eq(t.lit(), ["1"], "a note that isn't in the list has no neighbour");
}
// One note's command from a menu on a row that is picked with others.
{
  const t = inside(["1", "2", "3"]);
  t.v.selectCursor(0); t.v.selectCursor(1, true); t.v.selectCursor(2, true); t.v.pickForMenu("2");
  __eq([t.lit(), t.v.actionTarget().id], [["1", "2", "3"], "2"], "all stay picked, the menu's row is the one");
  t.v.selectCursor(0); t.v.pick.unselect(); t.v.moveCursor(1, true);
  __eq(t.v.pick.rowIds, ["1", "2"], "only the ring, Shift+Down: both rows");
}
// Clicks.
{
  const p = new ListPick(); p.setRows(["a", "b", "c", "d"], "L", "h");
  p.onHeading("h"); __assert(!p.rangeTo(1), "Shift+click after the heading has no row to start from");
  p.toggle("b"); __eq([[...p.ids], p.headingId], [["b"], null], "Mod+click after the heading: the row, without the heading");
  p.toggle("d"); __eq([p.rowIds, p.cursorIdx], [["b", "d"], 3], "added");
  p.toggle("d"); __eq([p.rowIds, p.cursorIdx], [["b"], 1], "taken out: the ring goes back to the other");
  p.toggle("b"); __assert(p.nothing, "the last one taken out: nothing is picked");
  p.only(["a"]); p.rangeTo(2); __eq([p.rowIds, p.first, p.last], [["a", "b", "c"], "a", "c"], "Shift+click: the range");
  p.extendTo(1); __eq(p.rowIds, ["a", "b"], "Shift+arrow back: smaller"); p.collapse(); __eq([p.rowIds, p.cursorIdx], [["a"], 0], "Escape: the first one");
  p.only(["new"]); p.setRows(["a", "b"], "L", "h"); __assert(p.nothing, "not in the list yet: nothing is picked");
  p.setRows(["a", "b", "new"], "L", "h"); __eq(p.rowIds, ["new"], "picked when it arrives");
  p.setRows(["a", "b"], "L", "h"); p.only(["b"]); p.setRows(["a", "b", "new"], "L", "h"); __eq(p.rowIds, ["b"], "not when something else was picked meanwhile");
  const back = p.keep(); p.reset(); back(); __eq([p.rowIds, p.cursorIdx], [["b"], 1], "put back after an undo in another folder");
}
