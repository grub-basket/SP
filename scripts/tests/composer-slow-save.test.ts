/* 0.656.4 (review lows L124, L201, L286): the composer keeps text typed while
 * it was saving an edit, or saving its text before it took another draft. */
(globalThis as any).window ??= globalThis;
import { StashpadView } from "../../src/view";
import { normalizeComposerDrafts } from "../../src/main";
import { matchText } from "../../src/draft-match";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

function view(extra: Record<string, unknown> = {}): any {
  const v: any = Object.create(StashpadView.prototype);
  Object.defineProperty(v, "noteFolder", { value: "S", writable: true });
  Object.assign(v, {
    composerInputEl: { value: "", focus() { /* none */ } }, composerDraft: "", activeDraftId: null, viewClosed: false,
    debouncedSaveDraft: { cancel() { /* none */ } }, debouncedDupSearch: null, replyTarget: null, folderLoadToken: 0, folderLoadingFrom: null, savingEdits: new Set(), leftDestinations: new Map(), destinationOf: null, leftDrafts: new Set(), leftTexts: new Map(), leftTextShown: null,
    focusId: "__root__", tree: { get: () => null },
    setDraftPointer() { /* none */ }, resolveDraftReply: () => null, refreshReplyChip() { /* none */ },
    refreshDraftsChip() { /* none */ }, refreshDupPanel() { /* none */ }, navigateTo() { /* none */ },
  }, extra);
  return v;
}

async function run(): Promise<void> {
  // 0.656.9 (review lows L73, L160): Pop out opens the window before the edit draft goes.
  for (const mode of ["opens", "fails", "typed"] as const) {
    const settings: any = { composerDrafts: { e1: { id: "e1", kind: "edit", folder: "S", text: "body edited", edit: { id: "n1", openMd: "body" } } } };
    const order: string[] = [];
    const v = view({
      plugin: { settings, saveSettings: async () => { order.push(`save:${Object.keys(settings.composerDrafts).join(",")}`); } },
      tree: { get: () => ({ id: "n1", file: {} }) },
      rebindToNextDraft: async () => { v.activeDraftId = null; order.push("rebind"); },
      cmdSplit: async () => {
        order.push(`open:${Object.keys(settings.composerDrafts).join(",")}`);
        if (mode === "fails") throw new Error("no");
        if (mode === "typed") v.composerInputEl.value = "body edited, more";
      },
    });
    v.activeDraftId = "e1"; v.composerInputEl.value = "body edited";
    await v.popOutComposerEditToModal();
    const want = mode === "opens" ? ["open:e1", "rebind", "save:"] : ["open:e1"];
    __eq([order, Object.keys(settings.composerDrafts)], [want, mode === "opens" ? [] : ["e1"]],
      `pop out (${mode}): the window opens while the edit draft still exists; it goes only after a clean open`);
  }
  // 0.656.8 (review lows L326): text kept on purpose isn't a leftover.
  {
    const settings: any = { composerDrafts: {}, lastSubmitted: {} };
    const mk = () => view({
      plugin: { settings, saveSettings: async () => { /* none */ }, persistSettingsQuiet: async () => { /* none */ }, deviceId: () => "dev" },
      draftsRefusedHere: () => false, draftMatchesRecent: () => true, newDraftId: () => "k1", captureDraftOrigin: () => null,
      app: { workspace: { getLeavesOfType: () => [] } },
    });
    const v = mk();
    await v.saveDraft("same start as a recent note");
    __eq(Object.keys(settings.composerDrafts), [], "an ordinary leftover of a recent send is still refused");
    await v.saveDraft("same start as a recent note", { keep: true });
    __eq([Object.keys(settings.composerDrafts), settings.composerDrafts.k1?.kept], [["k1"], true], "put back on purpose: saved, marked kept");
    await v.saveDraft("same start as a recent");
    __eq(settings.composerDrafts.k1?.text, "same start as a recent", "typing on in a kept draft isn't taken for a leftover");
    v.activeDraftId = null;
    __eq(v.pruneDuplicateDrafts("S"), false, "and the prune leaves a kept draft alone");
    __eq(normalizeComposerDrafts(settings.composerDrafts, {}, 0).k1?.kept, true, "kept survives a reload / re-read of settings");
  }
  // 0.656.8 (review lows L231): an unbound box with a saved draft's text.
  {
    const settings: any = { composerDrafts: { s1: { id: "s1", folder: "S", text: "Buy milk", kind: "new", created: 1, modified: 1, device: "dev" } }, lastSubmitted: {} };
    let n = 0;
    const v = view({
      plugin: { settings, saveSettings: async () => { /* none */ }, persistSettingsQuiet: async () => { /* none */ }, deviceId: () => "dev" },
      draftsRefusedHere: () => false, draftMatchesRecent: () => false, newDraftId: () => `n${++n}`, captureDraftOrigin: () => null,
      app: { workspace: { getLeavesOfType: () => [] } },
    });
    await v.saveDraft("Buy milk");
    __eq([v.activeDraftId, Object.keys(settings.composerDrafts)], [null, ["s1"]], "same text as a saved draft: nothing written, the draft isn't taken over");
    await v.saveDraft("Buy milk and eggs");
    __eq([settings.composerDrafts.s1.text, v.activeDraftId, settings.composerDrafts.n1?.text], ["Buy milk", "n1", "Buy milk and eggs"], "typing on makes its own draft; the saved one is unchanged");
    v.activeDraftId = null;
    await v.saveDraft("Buy milk", { keep: true });
    __eq([settings.composerDrafts.s1.kept, v.activeDraftId, settings.composerDrafts.s1.created], [true, "s1", 1], "put back with the same text as a saved draft: the box takes that draft over, kept on purpose");
    __eq(settings.composerDrafts.s1.modified > 1, true, "and its modified moves, so the flag syncs");
    v.draftMatchesRecent = () => true; // "Buy mil" begins a recent note
    await v.saveDraft("Buy mil");
    __eq(settings.composerDrafts.s1?.text, "Buy mil", "edits after the put-back stay kept (not refused as a leftover)");
    // A kept copy and a newer plain copy of the same text: the survivor is kept.
    settings.composerDrafts = {
      k: { id: "k", folder: "S", text: "abc", kind: "new", created: 1, modified: 1, device: "dev", kept: true },
      p: { id: "p", folder: "S", text: "abc", kind: "new", created: 2, modified: 2, device: "dev" },
    };
    v.activeDraftId = null; v.draftMatchesRecent = () => false;
    v.pruneDuplicateDrafts("S");
    __eq([Object.keys(settings.composerDrafts), settings.composerDrafts.p?.kept], [["p"], true], "merging a kept copy keeps the survivor kept");
  }
  // 0.679.0 (RL-3): only a draft started after the send or note is a leftover.
  {
    const d = (id: string, text: string, created: number, more = {}) => ({ id, folder: "S", text, kind: "new", created, modified: created, device: "dev", ...more });
    const settings: any = { composerDrafts: {}, lastSubmitted: { S: [{ text: "Pay the rent", at: 100 }] } };
    const v = view({
      plugin: { settings, saveSettings: async () => { /* none */ }, persistSettingsQuiet: async () => { /* none */ }, deviceId: () => "dev" },
      draftsRefusedHere: () => false, newDraftId: () => "m1", captureDraftOrigin: () => null,
      folderNoteBlurbs: { folder: "S", blurbs: [{ ...matchText("Call mom #urgent"), since: 200 }] },
      app: { workspace: { getLeavesOfType: () => [] } },
    });
    const left = (...l: any[]): string[] => { settings.composerDrafts = Object.fromEntries(l.map((x) => [x.id, x])); v.activeDraftId = null; v.pruneDuplicateDrafts("S"); return Object.keys(settings.composerDrafts).sort(); };
    __eq(left(d("a", "Call mom", 199), d("b", "Call", 200), d("c", "Pay the rent", 99), d("e", "Pay the", 100)), ["a", "c"], "drafts that were there first stay, later ones are leftovers");
    v.activeDraftId = "a";
    await v.saveDraft("Call mom #urgent");
    __eq(settings.composerDrafts.a?.text, "Call mom #urgent", "typing on in one that was there first saves, whatever it matches");
    v.activeDraftId = null;
    await v.saveDraft("Call mom");
    __eq(Object.keys(settings.composerDrafts).sort(), ["a", "c"], "text typed from scratch now is still taken for a leftover");
    // Merging two copies keeps the older one's start, place and reply.
    const origin = { id: "n1", title: "N" }, replyTo = { id: "n2", title: "R", path: "S/r.md" };
    __eq(left(d("o", "unique words", 10, { origin, replyTo }), d("n", "unique words", 50)), ["n"], "the newer copy stays");
    const n = settings.composerDrafts.n;
    __eq([n.created, n.origin, n.replyTo, n.kept ?? null], [10, origin, replyTo, null], "with when, where and to what the older was started");
    // Kept on purpose while the same text is already saved.
    v.activeDraftId = "n";
    await v.saveDraft("unique words", { keep: true });
    __eq(settings.composerDrafts.n.kept, true, "putting back the bound draft's own text marks it kept");
  }
  // 0.656.7 (review lows L284): a folder rename keeps the box's text.
  {
    const drafts: Record<string, any> = {};
    const v = view({
      plugin: { settings: { composerDrafts: drafts, draftAppendTargets: {} } },
      secureHoldHere: () => false, getDraftPointer: () => null, folderDrafts: () => [],
      pruneDuplicateDrafts: () => false, refreshAppendButton() { /* none */ }, buildFolderNoteBlurbs: async () => { /* none */ },
      draftsLoadedFor: "S",
    });
    v.composerInputEl.value = "same as a recent note";
    v.replyTarget = { id: "n9", title: "Parent", path: "S/n9.md" };
    v.flushDrafts = async () => { /* matches a recent note: no draft made */ };
    v.beforeFolderRename("T");
    v.composerInputEl.value = "same as a recent note, more"; // typed before the tab reloads
    v.noteFolder = "T";
    await v.loadDraftsForFolder();
    __eq(v.composerDraft, "same as a recent note, more", "rename: the box keeps its text, even text taken as already sent");
    __eq(v.renameFollow, null, "the rename is followed once");
    __eq(v.replyTarget?.id, "n9", "and keeps its reply target");
  }
  // switchToDraft: text typed while its flush was writing goes into the old draft.
  {
    const flushed: string[] = [];
    const v = view({ plugin: { settings: { composerDrafts: { d2: { id: "d2", folder: "S", text: "another draft" } } } } });
    v.activeDraftId = "d1";
    v.composerInputEl.value = "first";
    v.flushDrafts = async () => {
      flushed.push(`${v.activeDraftId}:${v.composerInputEl.value}`);
      if (flushed.length === 1) { await Promise.resolve(); v.composerInputEl.value = "first and more"; }
    };
    await v.switchToDraft("d2");
    __eq(flushed, ["d1:first", "d1:first and more"], "typed during the flush: saved into the old draft before the box changes");
    __eq(v.composerInputEl.value, "another draft", "then the box shows the draft switched to");
  }
  {
    const drafts: Record<string, any> = { d1: { id: "d1", folder: "S", text: "saved earlier" } };
    const v = view({ plugin: { settings: { composerDrafts: drafts } } });
    v.activeDraftId = "d1";
    v.composerInputEl.value = "saved earlier and typed since";
    v.flushDrafts = async () => { drafts.d1 = { ...drafts.d1, text: v.composerInputEl.value }; };
    await v.switchToDraft("d1");
    __eq(v.composerInputEl.value, "saved earlier and typed since", "picking the draft already in the box doesn't put older text back");
  }

  // submitComposerEdit: text typed while the note was being written.
  const make = (next: { id: string | null; text: string }, opts: { typed?: string; folderAfter?: string; renamedTo?: string } = {}) => {
    const draft = { id: "e1", kind: "edit", folder: "S", text: "body", edit: { id: "n1", openMd: "body" } };
    const saved: string[] = [], kept: string[] = [], rebinds: string[] = [];
    const drafts: Record<string, any> = { e1: draft };
    const v = view({
      tree: { get: () => ({ id: "n1", file: {} }) },
      plugin: {
        settings: { composerDrafts: drafts }, saveSettings: async () => { /* saved */ },
        followingFolder: (f: string) => () => opts.renamedTo ?? f,
      },
    });
    v.composerInputEl.value = "body edited";
    v.activeDraftId = "e1";
    v.writeEditedBody = async () => {
      const typed = opts.typed ?? "body edited\nand typed meanwhile";
      if (opts.folderAfter) {
        drafts.e1 = { ...draft, text: typed }; // the old box's blur saved it into the edit draft
        v.noteFolder = opts.folderAfter; v.activeDraftId = null; // the new folder loads its own drafts
        v.composerInputEl.value = "the new folder's own text";
      } else {
        v.composerInputEl.value = typed;
        if (opts.renamedTo) v.noteFolder = opts.renamedTo;
      }
      return true;
    };
    v.rebindToNextDraft = async () => { rebinds.push("rebind"); v.activeDraftId = next.id; v.composerInputEl.value = next.text; };
    v.saveDraftReal = (t: string) => StashpadView.prototype["saveDraft" as keyof StashpadView].call(v, t);
    v.saveDraft = async (t: string) => { saved.push(t); };
    v.keepAsDraft = async (f: string, t: string) => { kept.push(`${f}|${t}`); };
    return { v, draft, saved, kept, rebinds };
  };
  {
    const { v, draft, saved, kept } = make({ id: null, text: "" });
    await v.submitComposerEdit(draft, "body edited");
    __eq([v.composerInputEl.value, saved, kept], ["and typed meanwhile", ["and typed meanwhile"], []], "no other draft came back: what was typed stays in the box");
  }
  {
    const { v, draft, kept } = make({ id: "d2", text: "an older draft" });
    await v.submitComposerEdit(draft, "body edited");
    __eq([v.composerInputEl.value, kept], ["an older draft", ["S|and typed meanwhile"]], "another draft came back: what was typed is kept as a draft");
  }
  {
    const { v, draft, kept, rebinds } = make({ id: null, text: "" }, { folderAfter: "T" });
    await v.submitComposerEdit(draft, "body edited");
    __eq([v.composerInputEl.value, kept, rebinds], ["the new folder's own text", ["S|and typed meanwhile"], []],
      "the tab moved to another folder: its box is left alone; what was typed here is kept as a draft of this folder");
  }
  {
    const { v, draft, saved, kept } = make({ id: null, text: "" }, { renamedTo: "S2" });
    await v.submitComposerEdit(draft, "body edited");
    __eq([v.composerInputEl.value, saved, kept], ["and typed meanwhile", ["and typed meanwhile"], []], "the folder was renamed: still the same folder, the text stays in the box");
  }
  {
    const { v, draft, kept } = make({ id: null, text: "" }, { typed: "BODY edited" });
    await v.submitComposerEdit(draft, "body edited");
    __eq([v.composerInputEl.value, kept], ["", ["S|BODY edited"]], "the body was edited mid-save: kept as a draft, not put back in the box as a new note");
  }
  {
    const { v, draft, kept } = make({ id: null, text: "" });
    v.writeEditedBody = async () => {
      (v.plugin.settings.composerDrafts as any).e1 = { ...draft, text: "body edited, typed before leaving" }; // left: blur saved it
      v.composerInputEl.value = ""; v.activeDraftId = null; // came back: nothing bound, empty box
      return true;
    };
    await v.submitComposerEdit(draft, "body edited");
    __eq(kept, ["S|, typed before leaving"], "left the folder and came back mid-save: what was typed before leaving is kept");
  }
  {
    const { v, draft, saved } = make({ id: null, text: "" });
    v.saveSettings = undefined;
    v.plugin.saveSettings = async () => { v.composerInputEl.value = "body edited more"; }; // typed during the settings write
    v.writeEditedBody = async () => true;
    await v.submitComposerEdit(draft, "body edited");
    __eq([v.composerInputEl.value, saved], ["more", ["more"]], "typed during the last write before the switch: still kept");
  }
  {
    const { v, draft } = make({ id: null, text: "" });
    let held: boolean | null = null;
    v.plugin.saveSettings = async () => { held = !!v.holdDraftSaves; };
    v.writeEditedBody = async () => true;
    await v.submitComposerEdit(draft, "body edited");
    __eq([held, v.holdDraftSaves], [true, null], "draft saves are held while the edit draft is retired, then released");
  }
  {
    const { v, draft, saved, kept } = make({ id: null, text: "" });
    v.writeEditedBody = async () => {
      (v.plugin.settings.composerDrafts as any).e1 = { ...draft, text: "body editeddef" }; // the delayed save caught "def"
      v.composerInputEl.value = "body editedde"; // then a backspace
      return true;
    };
    await v.submitComposerEdit(draft, "body edited");
    __eq([saved, kept], [["de"], []], "typed, saved by the delayed save, then backspaced: kept once, from the box");
  }
  {
    const { v, draft, kept } = make({ id: null, text: "" });
    v.writeEditedBody = async () => true;
    v.plugin.saveSettings = async () => {
      v.saveDraftReal("body edited extra"); // typed, then the flush as the tab left (held)
      v.noteFolder = "T"; v.activeDraftId = null; v.composerInputEl.value = "";
    };
    await v.submitComposerEdit(draft, "body edited");
    __eq(kept, ["S|extra"], "left the folder during the last write: the held flush's text is kept");
  }
  {
    const { v, draft, kept } = make({ id: null, text: "" });
    v.writeEditedBody = async () => true;
    v.plugin.saveSettings = async () => {
      v.saveDraftReal("body edited extra"); // the flush as another draft is picked (held)
      v.activeDraftId = "d9"; v.composerInputEl.value = "picked draft";
      v.saveDraftReal("picked draft"); // a save of the other draft is not held
    };
    v.draftsRefusedHere = () => true; // a save that isn't held stops here, harmlessly
    let otherSaved = false;
    const real = v.saveDraftReal;
    v.saveDraftReal = (t: string) => { const r = real(t); if (t === "picked draft") otherSaved = v.heldDraftText !== "picked draft"; return r; };
    await v.submitComposerEdit(draft, "body edited");
    __eq([kept, v.composerInputEl.value], [["S|extra"], "picked draft"], "another draft picked during the last write: the held text is kept, the picked draft stays");
    __eq(otherSaved, true, "only this edit's own box is held");
  }
  {
    const { v, draft, kept, rebinds } = make({ id: null, text: "" });
    v.writeEditedBody = async () => { v.activeDraftId = "y1"; v.composerInputEl.value = "y"; return true; }; // came back, typed, own draft
    await v.submitComposerEdit(draft, "body edited");
    __eq([v.composerInputEl.value, kept, rebinds], ["y", [], []], "the box was rebound to a draft of its own: left alone");
  }
  {
    const { v, draft, saved, kept } = make({ id: null, text: "" });
    v.writeEditedBody = async () => true;
    await v.submitComposerEdit(draft, "body edited");
    __eq([saved, kept], [[], []], "nothing typed meanwhile: nothing extra");
  }
}
await run();
export {};

/* 0.656.5 (review lows L243): back/forward (setState) changes the folder;
 * the composer's text is saved into its own folder's draft first. */
async function runSetState(): Promise<void> {
  const flushed: string[] = [];
  const v = view({ viewRoot: {}, folderOverride: "S", plugin: { settings: { folder: "Stashpad" } } });
  v.composerInputEl.value = "typed in S";
  v.focusId = "X";
  v.flushDrafts = async () => { flushed.push(`${v.noteFolder}|${v.focusId}|${v.composerInputEl.value}`); };
  v.refreshHeaderTitle = () => { throw new Error("stop"); }; // the rest of setState is not under test
  try { await v.setState({ folderOverride: "T", focusId: "Y" }, {}); } catch { /* stopped */ }
  __eq(v.folderLoadingFrom, null, "the load threw: saves are not left held");
  __eq(flushed, ["S|X|typed in S"], "moving the tab to another folder saves the box into the old folder's draft first");
  flushed.length = 0;
  const w = view({ viewRoot: {}, folderOverride: "S", plugin: { settings: { folder: "Stashpad" } } });
  w.flushDrafts = async () => { flushed.push("flush"); };
  w.refreshHeaderTitle = () => { throw new Error("stop"); };
  try { await w.setState({ folderOverride: "S" }, {}); } catch { /* stopped */ }
  __eq(flushed, [], "same folder: nothing extra");
}
await runSetState();

/* 0.656.5 (review lows L285): text typed while the tab loads another folder. */
async function runFolderLoad(): Promise<void> {
  const mk = () => {
    const saved: string[] = [], kept: string[] = [];
    const v = view({ draftsLoadedFor: "S", boundDraftText: "old", plugin: { settings: { composerDrafts: {} } } });
    v.activeDraftId = "d1";
    v.composerInputEl.value = "old";
    v.flushDrafts = async () => { saved.push(`flush:${v.noteFolder}|${v.composerInputEl.value}`); };
    v.saveDraft = async (t: string) => { saved.push(`${v.noteFolder}|${t}`); };
    v.keepAsDraft = async (f: string, t: string) => { kept.push(`${f}|${t}`); };
    return { v, saved, kept };
  };
  {
    const { v, saved } = mk();
    const at = v.beginFolderLoad();
    __eq([saved, v.activeDraftId, v.draftsLoadedFor], [["flush:S|old"], null, null], "leaving: the box is saved into its own draft, which is let go; saves wait for the new folder");
    v.noteFolder = "T"; v.composerInputEl.value = "old and more"; // typed while T loads
    v.draftsLoadedFor = "T";
    v.endFolderLoad(at);
    __eq([v.composerInputEl.value, saved.slice(1)], ["and more", ["T|and more"]], "typed while loading: the new folder's box keeps it");
  }
  {
    const { v, kept } = mk();
    const at = v.beginFolderLoad();
    v.noteFolder = "T"; v.composerInputEl.value = "ol";
    v.draftsLoadedFor = "T";
    v.endFolderLoad(at);
    __eq(kept, ["S|ol"], "the old text was edited while loading: kept as a draft of the old folder");
  }
  {
    const { v, saved } = mk();
    const at = v.beginFolderLoad();
    v.noteFolder = "T"; v.composerInputEl = { value: "fresh", focus() { /* none */ } }; // box rebuilt for T, typed in
    v.draftsLoadedFor = "T";
    v.endFolderLoad(at);
    __eq(saved.slice(1), ["T|fresh"], "typed into the rebuilt box: it stays there");
  }
  {
    const { v, saved, kept } = mk();
    const at = v.beginFolderLoad();
    v.noteFolder = "T"; v.draftsLoadedFor = "T";
    v.endFolderLoad(at);
    __eq([saved.slice(1), kept], [[], []], "nothing typed: nothing extra");
  }
  {
    const { v, saved } = mk();
    const at = v.beginFolderLoad();
    v.noteFolder = "T"; v.composerInputEl = { value: "old and more", focus() { /* none */ } }; // rebuilt from the old text + typing
    v.endFolderLoad(at);
    __eq(saved.slice(1), ["T|and more"], "a box rebuilt from the old text: only what was added goes to the new folder");
  }
  {
    const { v, saved, kept } = mk();
    let cancelled = 0;
    v.debouncedSaveDraft = { cancel() { cancelled++; } };
    const at = v.beginFolderLoad();
    cancelled = 0;
    v.noteFolder = "T"; v.draftsLoadedFor = "T";
    v.endFolderLoad(at);
    __eq([v.composerInputEl.value, cancelled > 0, saved.slice(1), kept], ["", true, [], []], "nothing typed: the old text leaves the box (a blur can't save it here), the delayed save is dropped");
  }
  {
    const { v, kept } = mk();
    const at = v.beginFolderLoad();
    v.composerInputEl.value = "ol"; // edited in the old box...
    v.noteFolder = "T"; v.composerInputEl = { value: "ol", focus() { /* none */ } }; // ...which a rebuilt box copied
    v.endFolderLoad(at);
    __eq([kept, v.composerInputEl.value], [["S|ol"], ""], "the old text was edited, then the box rebuilt: still a draft of the old folder");
  }
  {
    const { v, saved } = mk();
    v.composerInputEl.value = ""; v.activeDraftId = null;
    const at1 = v.beginFolderLoad(); // S → T, slow
    v.noteFolder = "T"; v.composerInputEl.value = "hello"; // typed; saves held
    const at2 = v.beginFolderLoad(); // back to S before T finished
    v.noteFolder = "S";
    v.endFolderLoad(at1); // the earlier load ends: a later one took over
    __eq(v.folderLoadingFrom !== null, true, "an earlier load ending doesn't release a later one");
    v.endFolderLoad(at2);
    __eq([v.composerInputEl.value, saved.filter((x: string) => !x.startsWith("flush"))], ["hello", ["S|hello"]], "overlapping loads: what was typed is kept, in the folder the tab ends on");
  }
  {
    const v = view({ folderLoadingFrom: "S" });
    v.draftsRefusedHere = () => false;
    v.plugin = { settings: { composerDrafts: {} } };
    let touched = false;
    Object.defineProperty(v.plugin.settings, "composerDrafts", { get() { touched = true; return {}; } });
    await StashpadView.prototype["saveDraft" as keyof StashpadView].call(v, "x");
    __eq(touched, false, "a save while the folder loads writes nothing");
    const w = view({ draftsLoadedFor: "S" });
    w.noteFolder = "T"; // the default folder changed in settings: no load, saves still land
    __eq(w.folderLoadingFrom ?? null, null, "outside a folder load saves aren't held");
  }
}
await runFolderLoad();

/* 0.719.0: a tab that comes back to a folder shows the text it left there. */
async function runComeBack(): Promise<void> {
  let n = 0;
  const mk = (drafts: Record<string, any> = {}) => {
    const settings: any = { composerDrafts: drafts, draftAppendTargets: {}, lastSubmitted: {} };
    const v = view({
      plugin: { settings, saveSettings: async () => { /* none */ }, persistSettingsQuiet: async () => { /* none */ }, deviceId: () => "dev" },
      app: { workspace: { getLeavesOfType: () => [] }, vault: { getAbstractFileByPath: () => null }, loadLocalStorage: () => null },
      draftsRefusedHere: () => false, secureHoldHere: () => false, newDraftId: () => `c${++n}`, captureDraftOrigin: () => null,
      refreshAppendButton() { /* none */ }, buildFolderNoteBlurbs: async () => { /* none */ }, draftsLoadedFor: "S",
    });
    const type = async (t: string): Promise<void> => { v.composerInputEl.value = t; v.composerDraft = t; await v.saveDraft(t); };
    const go = async (f: string): Promise<void> => { const at = v.beginFolderLoad(); v.noteFolder = f; await v.loadDraftsForFolder(); v.endFolderLoad(at); };
    const texts = (): string[] => Object.values(settings.composerDrafts).map((d: any) => `${d.folder}|${d.text}`).sort();
    return { v, settings, type, go, texts, box: () => v.composerInputEl.value };
  };
  {
    const { v, type, go, texts, box } = mk();
    await type("in S"); await go("T");
    __eq(box(), "", "a folder with nothing left in it starts empty");
    await type("in T"); await go("S");
    __eq([box(), v.composerDraft], ["in S", "in S"], "back: the text left there is in the box");
    await type("in S, more"); await go("T");
    __eq([box(), texts()], ["in T", ["S|in S, more", "T|in T"]], "each folder keeps its own, and typing on changes that draft, not a copy");
    await type(""); await go("S"); await go("T");
    __eq([box(), texts()], ["", ["S|in S, more"]], "left empty: empty on coming back");
  }
  {
    const { v, settings, type, go, box } = mk({ o: { id: "o", folder: "S", text: "older draft", kind: "new", created: 1, modified: 1 } });
    await go("T"); await go("S");
    __eq(box(), "", "a saved draft this tab didn't leave stays in the list");
    await type("mine"); const id = v.activeDraftId; await go("T");
    delete settings.composerDrafts[id]; await go("S");
    __eq(box(), "", "sent or discarded meanwhile: not put back");
    await type("again"); await go("T");
    settings.lastSubmitted = { S: [{ text: "again", at: Date.now() + 5 }] };
    await go("S");
    __eq(box(), "", "text sent since some other way: not put back");
    await type("call mom #home"); await go("T");
    settings.lastSubmitted = { S: [{ text: "call mom #work", at: Date.now() + 5 }, { text: "call mom #home and dad", at: Date.now() + 5 }] };
    await go("S");
    __eq(box(), "call mom #home", "a send that differs in a tag, or says more, isn't this text: put back");
  }
  {
    const { v, settings, type, go, box } = mk();
    await type("mine"); await go("T");
    v.draftsLoadedFor = null; v.noteFolder = "S"; await v.loadDraftsForFolder();
    __eq(v.activeDraftId, null, "outside a folder change (after a send) nothing is put back");
    v.noteFolder = "T"; v.draftsLoadedFor = "T";
    const id = Object.keys(settings.composerDrafts)[0];
    settings.composerDrafts = { [id]: { ...settings.composerDrafts[id], folder: "S2" } }; // renamed meanwhile
    await go("S2");
    __eq(box(), "mine", "the folder was renamed meanwhile: still put back");
  }
  {
    const { v, type, box, texts } = mk();
    await type("old");
    const at1 = v.beginFolderLoad(); v.noteFolder = "T"; v.composerInputEl.value = "old and more";
    const at2 = v.beginFolderLoad(); v.noteFolder = "S"; await v.loadDraftsForFolder();
    v.endFolderLoad(at1); v.endFolderLoad(at2);
    __eq([box(), texts()], ["old and more", ["S|old and more"]], "away and back before the other folder loaded: the box is as it was, one draft");
  }
  for (const [now, kept] of [["", []], ["changed", ["S|changed"]]] as const) {
    const { v, type, go, box } = mk();
    const extra: string[] = [];
    v.keepAsDraft = async (f: string, t: string) => { if (t.trim()) extra.push(`${f}|${t}`); };
    await type("mine");
    const at = v.beginFolderLoad(); v.noteFolder = "T"; v.composerInputEl.value = now; // sent, emptied or edited while T loads
    await v.loadDraftsForFolder(); v.endFolderLoad(at); await go("S");
    __eq([box(), extra], ["", kept], `the box then held “${now}” while the next folder loaded: the older text doesn't come back`);
  }
  {
    const { v, type, box, texts } = mk();
    await type("mine");
    const at1 = v.beginFolderLoad(); v.noteFolder = "T"; v.composerInputEl.value = ""; await v.saveDraft(""); // sent while T loads
    const at2 = v.beginFolderLoad(); v.noteFolder = "S"; await v.loadDraftsForFolder();
    v.endFolderLoad(at1); v.endFolderLoad(at2);
    __eq([box(), texts()], ["", []], "sent, and back before the other folder loaded: empty, and no draft of it left");
  }
  for (const [old, more, kept] of [["mine", "", []], ["mine", " more", []], ["mine changed", "", ["S|mine changed"]], ["", "", []]] as const) {
    const { v, type, go, box, texts } = mk();
    const extra: string[] = [];
    v.keepAsDraft = async (f: string, t: string) => { if (t.trim()) extra.push(`${f}|${t}`); };
    await type("in T"); v.noteFolder = "S"; v.draftsLoadedFor = null; // (typed below belongs to S)
    v.plugin.settings.composerDrafts[v.activeDraftId].folder = "T"; v.leftDrafts.add(v.activeDraftId); v.activeDraftId = null;
    await type("mine");
    const at1 = v.beginFolderLoad(); v.noteFolder = "U"; // U is slow...
    v.composerInputEl.value = old;
    const at2 = v.beginFolderLoad(); v.noteFolder = "T"; // ...then T, slower
    await v.loadDraftsForFolder(); v.endFolderLoad(at1); // U's change ends first, and renders
    v.composerInputEl = { value: v.composerDraft + more, focus() { /* none */ } };
    await v.loadDraftsForFolder(); v.endFolderLoad(at2);
    __eq([box(), extra, texts()], [`in T${more}`, kept, ["S|mine", `T|in T${more}`]], `an overtaken change finishing first (old box “${old}”, typed “${more}”): the box's own draft isn't kept twice`);
    await go("S");
    __eq(box(), old === "mine" ? "mine" : "", "and S shows what was left there only if it still stood");
  }
  {
    const { v, type, texts } = mk();
    await type("mine"); v.composerInputEl = null; // a page with no composer box
    v.keepAsDraft = async (_f: string, t: string) => { if (t.trim()) throw new Error("nothing was typed"); };
    const at1 = v.beginFolderLoad(); v.noteFolder = "T";
    const at2 = v.beginFolderLoad(); v.noteFolder = "S"; await v.loadDraftsForFolder();
    v.endFolderLoad(at1); v.endFolderLoad(at2);
    __eq(texts(), ["S|mine"], "no composer box on the page: the draft isn't taken for emptied");
  }
}
await runComeBack();

// 0.719.1: text with no draft, because it matches a recent note or send.
async function runLeftText(): Promise<void> {
  let n = 0;
  const mk = () => {
    const settings: any = { composerDrafts: {}, draftAppendTargets: {}, lastSubmitted: { S: [{ text: "Call mom about Friday", at: 5 }] } };
    const extra: string[] = [], locked = new Set<string>(), secure = new Set<string>();
    const v = view({
      plugin: { settings, saveSettings: async () => { /* none */ }, persistSettingsQuiet: async () => { /* none */ }, deviceId: () => "dev", draftsLockedIn: (f: string) => locked.has(f) },
      app: { workspace: { getLeavesOfType: () => [] }, vault: { getAbstractFileByPath: () => null }, loadLocalStorage: () => null },
      draftsRefusedHere: () => secure.has(v.noteFolder), secureHoldHere: () => false, newDraftId: () => `t${++n}`, captureDraftOrigin: () => null,
      refreshAppendButton() { /* none */ }, buildFolderNoteBlurbs: async () => { /* none */ }, draftsLoadedFor: "S",
      keepAsDraft: async (f: string, t: string) => { if (t.trim()) extra.push(`${f}|${t}`); }, resolveDraftReply: (d: any) => d?.replyTo ?? null,
    });
    const type = async (t: string): Promise<void> => { v.composerInputEl.value = t; v.composerDraft = t; await v.saveDraft(t); };
    const go = async (f: string): Promise<void> => { const at = v.beginFolderLoad(); v.noteFolder = f; await v.loadDraftsForFolder(); v.endFolderLoad(at); };
    const texts = (): string[] => Object.values(settings.composerDrafts).map((d: any) => `${d.folder}|${d.text}`).sort();
    return { v, settings, extra, locked, secure, type, go, texts, box: () => v.composerInputEl.value };
  };
  {
    const { v, type, go, box, texts, extra } = mk();
    v.replyTarget = { id: "r", title: "R", path: "S/r.md" };
    await type("Call mom"); await go("T");
    __eq([box(), v.replyTarget, texts()], ["", null, []], "the next folder starts empty, and nothing is in Drafts");
    await type("in T"); await go("S");
    __eq([box(), v.composerDraft, v.replyTarget?.id, texts()], ["Call mom", "Call mom", "r", ["T|in T"]], "back: the text and its reply target are in the box, and not in Drafts");
    await go("T"); await go("S");
    __eq([box(), texts(), extra], ["Call mom", ["T|in T"], []], "and again, untouched");
    await type("Call mom today"); await go("T"); await go("S");
    __eq([box(), texts()], ["Call mom today", ["S|Call mom today", "T|in T"]], "typed on: a draft like any other");
    await type(""); await go("T"); await go("S");
    __eq(box(), "", "emptied: stays empty");
  }
  {
    // The box losing focus before the folder's notes were read.
    const { v, settings, type, go, texts } = mk();
    settings.lastSubmitted = {}; v.folderNoteBlurbs = { folder: "S", blurbs: [{ ...matchText("Call mom about Friday"), since: 5 }] };
    await type("Call mom"); await go("T"); v.folderNoteBlurbs = { folder: "T", blurbs: [] }; await go("S");
    await v.saveDraft("Call mom");
    __eq(texts(), [], "shown again, it isn't saved as a draft while the notes load");
    v.folderNoteBlurbs = { folder: "S", blurbs: [] }; await v.saveDraft("Call mom");
    __eq(texts(), ["S|Call mom"], "once they're read and none matches, it's a draft");
  }
  for (const why of ["sent", "locked", "secure", "after a send", "blank"] as const) {
    const { v, settings, locked, secure, type, go, box } = mk();
    if (why === "secure") secure.add("S");
    await type(why === "blank" ? "[[]]" : "Call mom"); await go("T");
    if (why === "sent") settings.lastSubmitted.S.unshift({ text: "Call mom", at: Date.now() + 5 });
    if (why === "locked") locked.add("S");
    if (why === "after a send") { v.draftsLoadedFor = null; v.noteFolder = "S"; await v.loadDraftsForFolder(); __eq([v.composerDraft, v.leftTextShown], ["", null], "outside a folder change: not put back"); continue; }
    await go("S");
    __eq(box(), "", `not put back: ${why}`);
  }
  {
    const { v, type, go, box } = mk();
    v.replyTarget = { id: "r", title: "R", path: "S/r.md" };
    await type("Call mom"); await go("T");
    v.remapLeftTexts((f: string) => f === "S/r.md" ? "S/r2.md" : null); // the note it replies to
    v.remapLeftTexts((f: string) => f === "S" || f.startsWith("S/") ? `S2${f.slice(1)}` : null); await go("S2");
    __eq([box(), v.replyTarget?.path], ["Call mom", "S2/r2.md"], "note and folder renamed meanwhile: put back there, still a reply to that note");
  }
  for (const more of ["", "Call"]) {
    const { v, locked, type, go, box } = mk();
    v.replyTarget = { id: "r", title: "R", path: "S/r.md" };
    await type("Call mom"); await go("T"); locked.add("S"); await go("S");
    __eq(box(), "", "drafts locked: held back");
    if (more) await type(more);
    await go("T"); locked.delete("S"); await go("S");
    __eq([box(), v.replyTarget?.id], [more ? "Call mom\n\nCall" : "Call mom", "r"], `left again with “${more}”: still there once unlocked`);
    await type(""); await go("T"); await go("S");
    __eq(box(), "", "emptied after it was shown: gone");
  }
  // Held back in S (locked), then another visit there while it's still locked.
  const hold = async () => {
    const m = mk();
    await m.type("Call mom"); await m.go("T"); m.locked.add("S"); await m.go("S");
    return { ...m, unlock: async () => { await m.go("T"); m.locked.delete("S"); await m.go("S"); }, sent: (t: string) => { m.settings.lastSubmitted.S.unshift({ text: t, at: Date.now() + 5 }); } };
  };
  for (const [typed, now] of [["Buy milk", "Ring"], ["Call", ""]] as const) {
    const { v, type, unlock, box } = await hold();
    await type(typed);
    const at = v.beginFolderLoad(); v.noteFolder = "T"; v.composerInputEl.value = now;
    await v.loadDraftsForFolder(); v.endFolderLoad(at); await unlock();
    __eq(box(), "Call mom", `“${typed}” changed to “${now}” while T loaded: what was held stays`);
  }
  {
    const { v, type, unlock, box, extra, go } = await hold();
    await go("T"); await type("in T"); await go("S"); await type("Call");
    const at1 = v.beginFolderLoad(); v.noteFolder = "U"; v.composerInputEl.value = "Ring";
    const at2 = v.beginFolderLoad(); v.noteFolder = "T"; await v.loadDraftsForFolder(); v.endFolderLoad(at1);
    v.composerInputEl = { value: v.composerDraft, focus() { /* none */ } };
    await v.loadDraftsForFolder(); v.endFolderLoad(at2); await unlock();
    __eq([box(), extra], ["Call mom", ["S|Ring"]], "the same with the box rebuilt meanwhile");
  }
  {
    const { type, unlock, box, sent } = await hold();
    await type("Call mom"); sent("Call mom"); await type("Call"); await unlock();
    __eq(box(), "Call", "the held text typed again and sent: only the rest comes back");
  }
  {
    const { type, unlock, box } = await hold();
    await type("Call mom"); await unlock();
    __eq(box(), "Call mom", "typed again, not sent: once");
  }
  {
    const { type, go, unlock, box, sent } = await hold();
    await type("Call"); await go("T"); await go("S"); sent("Call"); await unlock();
    __eq(box(), "Call mom", "the later one sent on a later visit: only the first comes back");
  }
  {
    const { v, type, go, box } = mk();
    await type("Call mom"); await go("T");
    const at = v.beginFolderLoad(); v.noteFolder = "S"; v.abandonFolderLoad(at); // failed before the drafts loaded
    await go("T"); await go("S");
    __eq(box(), "Call mom", "a load that failed: still there on the next visit");
  }
  {
    const { v, settings, type, go, box } = mk();
    await type("Call mom"); await go("T");
    settings.lastSubmitted.S.unshift({ text: "Call mom", at: Date.now() + 5 }); await go("S"); await go("T");
    settings.lastSubmitted.S = []; await go("S");
    __eq(box(), "", "sent: gone for good, also once that send is no longer listed");
  }
  for (const [now, inT, kept, back] of [["", "", [], ""], ["Ring mom", "", ["S|Ring mom"], ""], ["Call mom", "", [], "Call mom"], ["Call mom and T", "and T", [], "Call mom"]] as const) {
    const { v, type, go, box, extra } = mk();
    await type("Call mom");
    const at = v.beginFolderLoad(); v.noteFolder = "T"; v.composerInputEl.value = now;
    await v.loadDraftsForFolder(); v.endFolderLoad(at);
    const t = box(); await go("S");
    __eq([t.trim(), extra, box()], [inT, kept, back], `the box then held “${now}” while the next folder loaded`);
  }
  for (const more of ["", " now"]) {
    const { v, type, box, texts, extra } = mk();
    await type("Call mom");
    const at1 = v.beginFolderLoad(); v.noteFolder = "T"; v.composerInputEl.value += more;
    const at2 = v.beginFolderLoad(); v.noteFolder = "S"; await v.loadDraftsForFolder();
    v.endFolderLoad(at1); v.endFolderLoad(at2);
    __eq([box(), texts(), extra], [`Call mom${more}`, more ? ["S|Call mom now"] : [], []], `away and back before the other folder loaded, typing “${more}”`);
  }
  {
    // Back in S by a slow change, typing into the old folder's box meanwhile.
    const { v, type, go, box, extra } = mk();
    await type("Call mom"); await go("T"); await type("in T");
    const at = v.beginFolderLoad(); v.noteFolder = "S"; v.composerInputEl.value = "in T plus";
    await v.loadDraftsForFolder(); v.endFolderLoad(at);
    __eq([box(), extra], ["Call mom", ["S|plus"]], "what's typed while it comes back is kept beside it");
  }
  {
    // An overtaken change finishing first rebuilt the box with that text.
    const { v, type, go, box, extra } = mk();
    await type("Call mom"); await go("T"); await type("in T");
    const at1 = v.beginFolderLoad(); v.noteFolder = "U";
    const at2 = v.beginFolderLoad(); v.noteFolder = "S";
    await v.loadDraftsForFolder(); v.endFolderLoad(at1);
    v.composerInputEl = { value: v.composerDraft, focus() { /* none */ } };
    await v.loadDraftsForFolder(); v.endFolderLoad(at2);
    __eq([box(), extra], ["Call mom", []], "the rebuilt box keeps it, with no copy in Drafts");
  }
}
await runLeftText();
