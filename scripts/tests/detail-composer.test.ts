// 0.656.2 (TODO L282): the side panel's "Add child note" box keeps its text
// as a draft when the panel shows another note or closes, and a send that
// fails after the panel moved on keeps its text exactly once.
import { DetailPanel } from "../../src/detail-view";

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 0));
(globalThis as any).window ??= globalThis; // submitComposer refocuses with window.setTimeout

function make(create: (text: string) => Promise<string | null> = async () => "n1") {
  // `drafts` mirrors a draft store: a copy (KeptCopy) rewrites its own draft,
  // a drop removes it (0.656.3), so the tests see what's stored at the end.
  const drafts: string[] = [];
  const store = new Map<string, string>();
  let n = 0;
  const sync = (): void => { drafts.length = 0; drafts.push(...store.values()); };
  const moved: Record<string, string> = {}; // renames so far
  const plugin = {
    followingFolder: (f: string) => () => moved[f] ?? f,
    settings: {},
    keepAsDraft: async (folder: string, text: string, _lead: string, copy?: { id?: string; wrote?: string }) => {
      const own = copy?.id && store.get(copy.id)?.endsWith(`|${copy.wrote}`) ? copy.id : null;
      const id = own ?? `d${++n}`;
      if (copy) { copy.id = id; copy.wrote = text; }
      store.set(id, `${folder}|${text}`); sync();
    },
    dropKeptCopy: (id: string, text: string) => { if (store.get(id)?.endsWith(`|${text}`)) { store.delete(id); sync(); } },
  };
  const view = { getViewType: () => "stashpad-view", createNoteUnder: (t: string) => create(t) };
  const source = { view: () => view, liveView: () => view, selection: () => null, embedded: false, ownLeaf: null };
  const p = new DetailPanel(plugin as any, {} as any, source as any) as any;
  p.render = async () => { /* no DOM here */ };
  return { p, drafts, moved };
}
const selA = { folder: "F", id: "a", file: {} };

/** What renderComposer does when it builds the box for `sel`. */
function show(p: any, sel: { folder: string; id: string }): void {
  if (p.composerDraftForId !== sel.id || p.composerDraftFolder !== sel.folder) {
    if (p.keepLeftover) p.keepLeftover(); else p.composerDraft = ""; // (old code: dropped)
    p.composerDraftForId = sel.id;
  }
  p.composerDraftFolder = sel.folder;
}
function type(p: any, sel: { folder: string; id: string }, text: string): void {
  p.composerInputEl = { value: text, focus: () => { /* stub */ } };
  p.composerDraft = text; p.composerDraftForId = sel.id; p.composerDraftFolder = sel.folder;
}

async function run(): Promise<void> {
  {
    const { p, drafts } = make();
    show(p, selA); type(p, selA, "half a thought");
    show(p, { folder: "G", id: "b" }); await settle();
    __eq(drafts, ["F|half a thought"], "the panel shows another note: the box's text is kept as a draft of its folder");
  }
  {
    const { p, drafts } = make();
    show(p, selA); show(p, { folder: "G", id: "b" }); await settle();
    __eq(drafts, [], "an empty box keeps nothing");
  }
  {
    const { p, drafts } = make();
    show(p, selA); type(p, selA, "kept on close");
    p.onunload(); await settle();
    __eq(drafts, ["F|kept on close"], "closing the panel keeps the box's text");
  }
  {
    let fail: (v: string | null) => void = () => { /* set below */ };
    const { p, drafts } = make(() => new Promise((r) => { fail = r; }));
    show(p, selA); type(p, selA, "sent");
    const s = p.submitComposer(selA); await settle();
    p.composerDraft = "sent and more";
    show(p, { folder: "G", id: "b" }); await settle();
    fail(null); await s; await settle();
    __eq(drafts, ["F|and more", "F|sent"], "the panel moved on during a send that fails: each part kept once");
  }
  {
    let ok: (v: string | null) => void = () => { /* set below */ };
    const { p, drafts } = make(() => new Promise((r) => { ok = r; }));
    show(p, selA); type(p, selA, "sent");
    const s = p.submitComposer(selA); await settle();
    show(p, { folder: "G", id: "b" }); await settle();
    ok("n1"); await s; await settle();
    __eq(drafts, [], "the panel moved on during a send that works: nothing kept");
  }
  {
    let fail: (v: string | null) => void = () => { /* set below */ };
    const { p, drafts } = make(() => new Promise((r) => { fail = r; }));
    show(p, selA); type(p, selA, "sent");
    const s = p.submitComposer(selA); await settle();
    fail(null); await s; await settle();
    __eq(drafts, ["F|sent"], "a send that fails with the box still showing its text: it stays in the box (with its quit-safe copy, 0.656.3)");
  }
  {
    // Review r1 M1: the send fails while a re-render of the same note has the box torn down.
    let fail: (v: string | null) => void = () => { /* set below */ };
    const { p, drafts } = make(() => new Promise((r) => { fail = r; }));
    show(p, selA); type(p, selA, "sent");
    const s = p.submitComposer(selA); await settle();
    p.composerInputEl = null;
    fail(null); await s; await settle();
    show(p, selA);
    __eq(drafts, ["F|sent"], "a send that fails mid-render of the same note: the text stays for the box, with only its copy");
  }
  // 0.656.3: the copy kept while text is in the box (what a quit or reload leaves).
  {
    const { p, drafts } = make();
    show(p, selA); type(p, selA, "draft for A");
    await p.keepText(true);
    __eq(drafts, ["F|draft for A"], "a pause in typing / a quit keeps a copy");
    show(p, { folder: "G", id: "b" }); await settle();
    __eq(drafts, ["F|draft for A"], "leaving the note keeps it in that same draft: one, not two");
  }
  {
    const { p, drafts } = make();
    show(p, selA); type(p, selA, "sent");
    await p.keepText(true);
    await p.submitComposer(selA); await settle();
    __eq(drafts, [], "a copy, then a send that works: the copy goes");
  }
  for (const works of [true, false]) {
    let done: (v: string | null) => void = () => { /* set below */ };
    const { p, drafts } = make(() => new Promise((r) => { done = r; }));
    show(p, selA); type(p, selA, "sent");
    await p.keepText(true);
    const s = p.submitComposer(selA); await settle();
    show(p, { folder: "G", id: "b" }); await settle();
    show(p, selA); await settle(); // and back again
    done(works ? "n1" : null); await s; await settle();
    __eq(drafts, works ? [] : ["F|sent"], works
      ? "a copy, the panel away and back during a send that works: the copy goes"
      : "a copy, the panel away and back during a send that fails: one draft of it");
  }
  {
    // Review r2 low: the box now holds other text that merely contains the sent text.
    let fail: (v: string | null) => void = () => { /* set below */ };
    const { p, drafts } = make(() => new Promise((r) => { fail = r; }));
    show(p, selA); type(p, selA, "hi");
    const s = p.submitComposer(selA); await settle();
    type(p, selA, "this is it");
    fail(null); await s; await settle();
    __eq(drafts, ["F|hi", "F|this is it"], "a send that fails after the box was retyped: its text is kept as a draft (and the box has its copy)");
  }
  {
    // Review r1 low: legacy number ids repeat across folders.
    const { p, drafts } = make();
    show(p, { folder: "X", id: "5" }); type(p, { folder: "X", id: "5" }, "for X's note 5");
    show(p, { folder: "Y", id: "5" }); await settle();
    __eq(drafts, ["X|for X's note 5"], "same id in another folder: the text is kept for its own folder");
  }
  // 0.673.1 (review lows)
  for (const works of [true, false]) {
    let done: (v: string | null) => void = () => { /* set below */ };
    const { p, drafts } = make(() => new Promise((r) => { done = r; }));
    show(p, selA); type(p, selA, "ok");
    const s = p.submitComposer(selA); await settle();
    const b = { folder: "F", id: "b" };
    show(p, b); type(p, b, "ok, and for B");
    show(p, { folder: "F", id: "c" }); await settle();
    __eq(drafts, ["F|ok, and for B"], "another note's box that starts with the text being sent is kept whole");
    done(works ? "n1" : null); await s; await settle();
    __eq(drafts, works ? ["F|ok, and for B"] : ["F|ok, and for B", "F|ok"], `and the send then ${works ? "works" : "fails"}`);
  }
  {
    const { p, drafts, moved } = make();
    show(p, selA); type(p, selA, "typed");
    moved.F = "F2";
    await p.submitComposer(selA); await settle(); // the panel hasn't redrawn: the old name
    __eq([p.composerDraft, drafts], ["", []], "sent right after a rename: the box is cleared");
  }
  {
    const { p, drafts, moved } = make();
    show(p, selA); type(p, selA, "typed");
    moved.F = "F2";
    show(p, { folder: "F2", id: "a" }); await settle();
    __eq([p.composerDraft, drafts], ["typed", []], "its folder was renamed: the box keeps its text, no draft under the old name");
  }
  for (const works of [true, false]) {
    let done: (v: string | null) => void = () => { /* set below */ };
    const { p, drafts, moved } = make(() => new Promise((r) => { done = r; }));
    show(p, selA); type(p, selA, "sent");
    const s = p.submitComposer(selA); await settle();
    moved.F = "F2";
    done(works ? "n1" : null); await s; await settle();
    __eq([p.composerDraft.trim(), drafts], works ? ["", []] : ["sent", ["F2|sent"]], `renamed during a send that ${works ? "works: the box is cleared" : "fails: the text stays, its copy under the new name"}`);
  }
}
await run();
export {};
