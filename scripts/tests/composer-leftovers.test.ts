/* 0.673.0 (review lows, typed text): the composer around a folder load that
 * fails, a state applied to the folder it shows, Cancel during a save, text
 * given back while its drafts can't save, and quitting during a save. */
(globalThis as any).window ??= globalThis;
import { StashpadView } from "../../src/view";
import { setNotifySink } from "../../src/notify";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

function view(extra: Record<string, unknown> = {}, drafts: Record<string, any> = {}): any {
  const v: any = Object.create(StashpadView.prototype);
  Object.defineProperty(v, "noteFolder", { value: "S", writable: true });
  let n = 0;
  const settings: any = { folder: "S", composerDrafts: drafts, lastSubmitted: {}, draftAppendTargets: {} };
  const plugin: any = {
    settings, saveSettings: async () => { /* saved */ }, persistSettingsQuiet: async () => { /* saved */ }, deviceId: () => "dev", newDraftId: () => `n${++n}`,
    followingFolder: (f: string) => () => f, secureFolderOf: () => null,
    keepAsDraft: async (folder: string, text: string, _l: string, copy?: any) => {
      const id = copy?.id ?? `k${++n}`; if (copy) { copy.id = id; copy.wrote = text; }
      settings.composerDrafts = { ...settings.composerDrafts, [id]: { id, folder, text, kind: "new" } };
    },
    dropKeptCopy: (id: string, text: string) => { if (settings.composerDrafts[id]?.text === text) { const { [id]: _, ...r } = settings.composerDrafts; settings.composerDrafts = r; } },
  };
  Object.assign(v, {
    plugin, composerInputEl: { value: "", focus() { /* none */ }, setSelectionRange() { /* none */ } }, composerDraft: "", boundDraftId: null, boundDraftText: null, viewClosed: false,
    debouncedSaveDraft: { cancel() { /* none */ } }, debouncedDupSearch: null, replyTarget: null, appendTarget: null, folderLoadToken: 0, leftTexts: new Map(), leftDestinations: new Map(), destinationOf: "S", nextDestination: null, nextDestinationFolder: null, nextDestinationLabel: null, leftTextShown: null, leftDrafts: new Set(), folderLoadingFrom: null, folderLoad: null,
    holdDraftSaves: null, heldDraftText: null, quitCopy: null, renameFollow: null, draftKeptThroughRename: null, savingEdits: new Set(), draftsLoadedFor: "S",
    focusId: "__root__", tree: { get: () => null, rebuild() { /* none */ } }, viewRoot: {}, folderOverride: null,
    app: { workspace: { getLeavesOfType: () => [], requestSaveLayout() { v.saves = (v.saves ?? 0) + 1; } }, vault: { getAbstractFileByPath: () => null } },
    draftsRefusedHere: () => false, secureHoldHere: () => false, draftMatchesRecent: () => false, captureDraftOrigin: () => null, pruneDuplicateDrafts: () => false,
    setDraftPointer() { /* none */ }, getDraftPointer: () => null, folderDrafts: () => [], resolveDraftReply: () => null, refreshReplyChip() { /* none */ },
    refreshDraftsChip() { /* none */ }, refreshDupPanel() { /* none */ }, refreshAppendButton() { /* none */ }, buildFolderNoteBlurbs: async () => { /* none */ },
    isReservedFolder: () => false,
  }, extra);
  return v;
}
const texts = (v: any): string[] => Object.values(v.plugin.settings.composerDrafts).map((d: any) => `${d.folder}|${d.text}`).sort();

async function run(): Promise<void> {
  const said: string[] = [];
  setNotifySink({ show: (o: { message: string }) => { said.push(o.message); return null; } } as any);
  // A load that throws.
  for (const typed of ["old", "old and new", "changed"]) {
    const v = view();
    v.composerInputEl.value = "old";
    const at = v.beginFolderLoad();
    v.noteFolder = "T";
    v.composerInputEl.value = typed;
    v.abandonFolderLoad(at);
    await Promise.resolve();
    __eq([v.composerInputEl.value, v.folderLoadingFrom, texts(v)],
      typed === "old" ? ["", null, ["S|old"]] : typed === "changed" ? ["", null, ["S|changed", "S|old"]] : ["and new", null, ["S|old", "T|and new"]],
      `a load that failed, the box then holding “${typed}”: what was typed meanwhile isn't lost`);
    v.abandonFolderLoad(at);
    __eq(v.composerInputEl.value, typed === "old and new" ? "and new" : "", "a second clean-up does nothing");
  }
  // 0.719.0: a slow load overtaken by a later one leaves that one's box alone.
  for (const rename of [false, true]) {
    const home = rename ? "B" : "S"; // renaming S, the tab moves to B, where it left the draft
    const v = view({}, { d1: { id: "d1", folder: home, text: "mine", modified: 1 } });
    const p = Object.getPrototypeOf(StashpadView.prototype), was = p.setState;
    p.setState = async () => { /* base class */ };
    let go = (): void => { /* set below */ };
    const slow = new Promise<void>((res) => { go = res; });
    Object.assign(v, {
      refreshHeaderTitle() { /* none */ }, loadConfig() { /* none */ }, bootstrapFolder: () => slow, healTreeAfterIndex() { /* none */ }, backfillFrontmatterSync() { /* none */ }, defaultCursorToLast() { /* none */ },
      lastCursorByFocus: { clear() { throw new Error("stop"); } }, applyTimeFilterState() { /* none */ }, restoreFolderChips() { /* none */ },
    });
    if (rename) { v.leftDrafts.add("d1"); v.beforeFolderRename("T"); }
    else { v.boundDraftId = "d1"; v.boundDraftText = v.composerInputEl.value = v.composerDraft = "mine"; }
    const first = v.setState({ folderOverride: "T", tagFilter: null }, {}).catch((e: Error) => { if (e.message !== "stop") throw e; });
    const at = v.beginFolderLoad(); v.noteFolder = home; await v.loadDraftsForFolder(); v.endFolderLoad(at); // back there first
    __eq([v.boundDraftId, v.composerInputEl.value], ["d1", "mine"], `back before the slow folder loaded (rename: ${rename})`);
    go(); await first;
    p.setState = was;
    __eq([v.boundDraftId, v.composerInputEl.value], ["d1", "mine"], `the slow load finishing late: the box keeps its draft (rename: ${rename})`);
  }
  // 0.724.1: a picked destination stays with the folder it was picked in.
  {
    const v = view({ composerDestBtn: null, phoneBarEl: null, syncComposerModeUI() { /* none */ } });
    const go = async (to: string): Promise<void> => { const at = v.beginFolderLoad(); v.noteFolder = to; await v.loadDraftsForFolder(); v.endFolderLoad(at); };
    const dest = (): unknown[] => [v.nextDestination, v.nextDestinationFolder, v.nextDestinationLabel];
    const pick = (f: string): void => { v.nextDestination = "__root__"; v.nextDestinationFolder = f; v.nextDestinationLabel = f; };
    pick("X");
    await go("T"); __eq(dest(), [null, null, null], "another folder: no destination there");
    await go("S"); __eq(dest(), ["__root__", "X", "X"], "back: the destination is too");
    v.nextDestination = v.nextDestinationFolder = v.nextDestinationLabel = null; // sent
    await go("T"); await go("S"); __eq(dest(), [null, null, null], "used up by a send: it doesn't come back");
    pick("X/sub"); await go("T");
    v.remapLeftTexts((f: string) => f === "S" ? "S2" : f.startsWith("X/") ? `Y${f.slice(1)}` : null);
    await go("S2"); __eq(dest().slice(0, 2), ["__root__", "Y/sub"], "both folders renamed meanwhile: it follows");
    // While the next folder opens, the box still shows this one's text.
    pick("X"); const at = v.beginFolderLoad(); v.noteFolder = "T";
    __eq(dest().slice(0, 2), ["__root__", "X"], "a send while the next folder opens still goes where the box says");
    await v.loadDraftsForFolder(); await v.loadDraftsForFolder(); v.endFolderLoad(at);
    __eq(v.nextDestination, null, "then it's set aside");
    v.beginFolderLoad(); v.noteFolder = "U"; await go("S2");
    __eq(dest().slice(0, 2), ["__root__", "X"], "and back, through a folder that never finished opening");
    v.remapLeftTexts((f: string) => f === "X" ? "W" : null);
    __eq(dest(), ["__root__", "W", "W"], "its folder renamed while it's on the box");
  }
  // Picked for a text that is gone when the tab is back: not for the next note.
  for (const sent of [false, true]) {
    const v = view({ composerDestBtn: null, phoneBarEl: null, syncComposerModeUI() { /* none */ }, leftDraftWasSent: () => sent }, { d1: { id: "d1", folder: "S", text: "mine", modified: 1 } });
    v.boundDraftId = v.activeDraftId = "d1"; v.boundDraftText = v.composerInputEl.value = v.composerDraft = "mine";
    v.nextDestination = "__root__"; v.nextDestinationFolder = v.nextDestinationLabel = "X";
    for (const to of ["T", "S"]) { const at = v.beginFolderLoad(); v.noteFolder = to; await v.loadDraftsForFolder(); v.endFolderLoad(at); }
    __eq([v.composerDraft, v.nextDestinationFolder], sent ? ["", null] : ["mine", "X"], `its text ${sent ? "sent meanwhile" : "still there"}`);
  }
  // setState on the folder the tab shows.
  for (const folderOverride of [null, "S", "T"]) {
    const v = view({}, { d1: { id: "d1", folder: "S", text: "half" } });
    const p = Object.getPrototypeOf(StashpadView.prototype), was = p.setState;
    p.setState = async () => { /* base class */ };
    Object.assign(v, {
      refreshHeaderTitle() { /* none */ }, bootstrapFolder: async () => { /* none */ }, healTreeAfterIndex() { /* none */ }, backfillFrontmatterSync() { /* none */ }, defaultCursorToLast() { /* none */ },
      lastCursorByFocus: { clear() { throw new Error("stop"); } }, applyTimeFilterState() { /* none */ }, restoreFolderChips() { /* none */ },
    });
    v.boundDraftId = "d1"; v.boundDraftText = "half"; v.composerInputEl.value = v.composerDraft = "half a thought"; v.replyTarget = { id: "r" };
    try { await v.setState({ folderOverride, tagFilter: null }, {}); } catch (e) { if ((e as Error).message !== "stop") throw e; }
    p.setState = was;
    __eq([v.boundDraftId, v.composerDraft, v.replyTarget?.id ?? null, texts(v)],
      folderOverride === "T" ? [null, "", null, ["S|half a thought"]] : ["d1", "half a thought", "r", ["S|half"]],
      `state with folder ${folderOverride}: ${folderOverride === "T" ? "another folder: its own box" : "the same folder: box, draft and reply stay"}`);
  }
  // Picking the folder the tab shows already as the default.
  {
    const v = view({ plugin: undefined });
    v.plugin = view().plugin;
    v.beginFolderLoad = () => { throw new Error("a full load"); };
    v.composerInputEl.value = "typed";
    await v.setFolderOverride("S");
    __eq([v.folderOverride, v.composerInputEl.value, v.saves], ["S", "typed", 1], "the same folder picked: only remembered, no load");
    await v.setFolderOverride(null);
    __eq([v.folderOverride, v.saves], [null, 2], "and back to the default");
  }
  // Cancel and Pop out during the edit's save.
  for (const what of ["cancelComposerEdit", "popOutComposerEditToModal"]) {
    const v = view({}, { e1: { id: "e1", kind: "edit", folder: "S", text: "body", edit: { id: "n1", openMd: "body" } } });
    v.boundDraftId = "e1"; v.composerInputEl.value = "body edited"; v.savingEdits.add("e1");
    v.rebindToNextDraft = async () => { throw new Error("rebound"); };
    said.length = 0;
    await v[what]();
    __eq([v.boundDraftId, said], ["e1", ["This edit is being saved already."]], `${what} during the edit's save: says so, changes nothing`);
  }
  // A send's text given back while the box can't save it.
  for (const busy of ["load", "edit", "no"]) {
    const v = view();
    v.composerInputEl.value = "box";
    if (busy === "load") v.folderLoadingFrom = "R";
    if (busy === "edit") { v.boundDraftId = "gone"; v.holdDraftSaves = { id: "gone", before: "box", folder: () => "S" }; }
    await v.putBackUnsent("S", "sent", "sent", "It wasn't saved, so your text is back in the composer.");
    __eq([v.composerInputEl.value, texts(v)], busy === "no" ? ["sent\n\nbox", ["S|sent\n\nbox"]] : ["box", ["S|sent"]], `put back (${busy}): saved either way`);
  }
  // Quitting while an edit's save is finishing.
  {
    const v = view({}, { e1: { id: "e1", kind: "edit", folder: "S", text: "body", edit: { id: "n1", openMd: "body" } } });
    v.tree.get = () => ({ id: "n1", file: {} });
    v.boundDraftId = "e1"; v.composerInputEl.value = "body edited";
    v.writeEditedBody = async () => { v.composerInputEl.value = "body edited\nmore"; return true; };
    let atQuit: string[] = [];
    v.plugin.saveSettings = async () => { await v.keepForQuit(); await v.keepForQuit(); atQuit = texts(v); v.plugin.saveSettings = async () => { /* saved */ }; };
    await v.submitComposerEdit(v.plugin.settings.composerDrafts.e1, "body edited");
    __eq(atQuit, ["S|more"], "quitting then: what was typed since has a draft (one)");
    __eq([v.composerInputEl.value, texts(v)], ["more", ["S|more"]], "Obsidian stayed open: one draft, in the box");
    v.composerInputEl.value = "more text"; await v.keepForQuit();
    __eq(texts(v), ["S|more text"], "no save running: the box is saved as usual");
  }
  // 0.691.2 (T3126, T3127): leaving an edit with nothing changed, while the settings save is slow.
  for (const [what, text, want] of [["untouched", "body", []], ["changed", "body edited", ["S|body edited"]]] as const) {
    const v = view({}, { e1: { id: "e1", kind: "edit", folder: "S", text: "body", edit: { id: "n1", openMd: "body" } } });
    let cancelled = 0, saved!: () => void;
    v.debouncedSaveDraft = { cancel() { cancelled++; } };
    v.boundDraftId = "e1"; v.boundDraftText = "body"; v.composerInputEl.value = text;
    v.plugin.saveSettings = () => new Promise<void>((r) => { saved = r; });
    const done = v.cancelComposerEdit();
    __eq([v.composerInputEl.value, cancelled > 0], ["", true], `${what}: the box is empty at once, and the delayed save is off`);
    await v.saveDraft(v.composerInputEl.value); // the second Escape: the box loses focus
    await new Promise((r) => setTimeout(r)); saved(); await done;
    __eq(texts(v), want, `${what}: ${want.length ? "the edit stays a draft, once" : "no draft of the note's own text"}`);
  }
  {
    const v = view({}, { e1: { id: "e1", kind: "edit", folder: "S", text: "body", edit: { id: "n1", openMd: "body" } }, d2: { id: "d2", folder: "S", text: "older", kind: "new", modified: 1 } });
    v.folderDrafts = () => Object.values(v.plugin.settings.composerDrafts);
    v.boundDraftId = "e1"; v.boundDraftText = "body"; v.composerInputEl.value = "body";
    let saved!: () => void; v.plugin.saveSettings = () => new Promise<void>((r) => { saved = r; });
    const done = v.cancelComposerEdit();
    await v.saveDraft(v.composerInputEl.value);
    await new Promise((r) => setTimeout(r)); saved(); await done;
    __eq([v.composerInputEl.value, texts(v)], ["", ["S|older"]], "another draft of the folder isn't touched");
  }
  setNotifySink(null as any);
}
await run();
