/* 0.664.5 (review lows, composer group 5): reply targets, the AI tag, and what an
 * undone append or a split keeps. (L130 is in draft-match.test.ts.) */
(globalThis as any).window ??= globalThis;
import { TFile } from "obsidian";
import { StashpadView } from "../../src/view";
import { NoteWorkbench } from "../../src/modals";
import { STASHPAD_VIEW_TYPE } from "../../src/types";

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const file = (path: string): any => Object.assign(Object.create(TFile.prototype), { path, name: path.split("/").pop() });

async function run(): Promise<void> {
  // L200: a reply picked in one tab, with the same draft open in another.
  {
    const settings: any = { composerDrafts: { d: { id: "d", folder: "S", text: "x", replyTo: null }, e: { id: "e", folder: "S", text: "y" } } };
    const leaves: any[] = []; const app = { workspace: { getLeavesOfType: (t: string) => (t === STASHPAD_VIEW_TYPE ? leaves : []) } };
    const tab = (draft: string): any => {
      const v: any = Object.create(StashpadView.prototype);
      Object.assign(v, { app, plugin: { settings, persistSettingsQuiet: async () => { /* none */ } }, activeDraftId: draft, replyTarget: null, chips: 0, draftsRefusedHere: () => false, activeDraft: () => settings.composerDrafts[draft], refreshReplyChip() { v.chips++; } });
      leaves.push({ view: v }); return v;
    };
    const a = tab("d"), b = tab("d"), c = tab("e");
    a.replyTarget = { id: "n", title: "N", path: "S/n.md" };
    await a.persistDraftMeta();
    __eq([b.replyTarget?.id, b.chips, c.replyTarget], ["n", 1, null], "the other tab on that draft has it too");
    b.replyTarget = null; await b.persistDraftMeta();
    __eq([a.replyTarget, settings.composerDrafts.d.replyTo], [null, null], "and loses it when it's cleared there");
  }

  // L204: the AI tag, in the folder the notes went to.
  {
    const tagged: unknown[] = []; let indexed = false;
    const v: any = Object.create(StashpadView.prototype);
    Object.defineProperty(v, "noteFolder", { value: "Here" });
    Object.assign(v, {
      pendingComposerBot: null, // turned off again right after the send
      plugin: { fileByFrontmatterId: (f: string, id: string) => (f === "There" && (indexed || id === "a") ? file(`${f}/${id}.md`) : null) },
      authorship: { attributeToBot: async (fs: any[], bot: any) => { tagged.push([fs.map((f) => f.path), bot.id]); } },
    });
    v.tagSentWithBot?.(["a", null, "b"], "There", { id: "bot", name: "Bot" });
    indexed = true; await new Promise((r) => setTimeout(r, 350));
    __eq(tagged, [[["There/a.md", "There/b.md"], "bot"]], "every note that was made, in one go");
  }

  // L229: an undone append gives the text back; its redo takes it again.
  {
    const f = file("T/t.md"); let content = "---\nid: t\n---\nOld\n", entry: any = null; const log: unknown[] = [];
    const v: any = Object.create(StashpadView.prototype);
    Object.defineProperty(v, "noteFolder", { value: "S" });
    Object.assign(v, {
      app: { vault: { getAbstractFileByPath: () => f, process: async (_f: any, fn: any) => { content = fn(content); }, read: async () => content, modify: async (_f: any, t: string) => { content = t; } } },
      plugin: { followingFolder: (x: string) => () => x }, reslugFile: async () => { /* none */ },
      pushUndo: (at: string, e: any) => { log.push(at); entry = e; },
      giveBackUndoneText: async (at: string, t: string) => { log.push(["back", at, t]); return { id: "k", quiet: true }; },
      takeBackRedoneText: (at: string, t: string, b: any) => { log.push(["taken", at, t, b?.id]); },
    });
    Object.defineProperty(v.plugin, "notifications", { value: { show() { /* none */ } } });
    await v.appendToTarget({ id: "t", label: "T", path: "T/t.md", folder: "T", mode: "append", file: f }, "my text", "S");
    await entry.undo(); const undone = content; await entry.redo();
    __eq([undone, content], ["---\nid: t\n---\nOld\n", "---\nid: t\n---\nOld\n\nmy text\n"], "undo and redo the append");
    __eq(log, ["S", ["back", "S", "my text"], ["taken", "S", "my text", "k"]], "with the text given back, then taken");
  }

  // L241: a reply change made in the window reaches a split.
  {
    const got: unknown[] = []; const reply = { id: "r", title: "R", path: "S/r.md" };
    const w: any = Object.create(NoteWorkbench.prototype);
    Object.assign(w, {
      kept: { hold: () => () => { /* none */ } }, closedText: null, nest: false, presetMode: "lines", pendingReply: reply, keepTypedDuring: async () => { /* none */ }, splitText: () => "a\nb", customDelimiter: "\n", customRemove: true,
      cursorTextarea: { value: "a\nb", selectionStart: 1 },
      cb: { onDone() { /* none */ }, onSplitMany: async (_p: any, _n: any, r: any) => { got.push(r?.id); }, onSplitAtChar: async (_t: any, _c: any, _n: any, r: any) => { got.push(r?.id); } },
    });
    await w.commitPreset(); await w.commitCustom(); await w.commitCursor();
    __eq(got, ["r", "r", "r"], "passed to every kind of split");
  }
}
await run();
export {};
