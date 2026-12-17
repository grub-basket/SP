// 0.656.0 (review lows L72, L139, L283, L211): the real quick capture window,
// without its DOM (onOpen isn't run; the text box is a stand-in). Closing it
// keeps the text as a draft, and a save keeps text typed while it was writing.
import { QuickCaptureModal } from "../../src/quick-capture";
import { leftAfterSend, ownText } from "../../src/kept-text";
import { setNotifySink } from "../../src/notify";

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const __eq: (a: unknown, b: unknown, m: string) => void;

async function run(): Promise<void> {
  __eq([leftAfterSend("a", "a"), leftAfterSend("a", "a\n b"), leftAfterSend("a", "xa")], ["", "b", "xa"], "leftAfterSend");
  __eq([ownText(null, " a "), ownText("a", "a b"), ownText("a", "b")], ["a", "b", "b"], "ownText");

  const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
  const make = (run?: (folder: string, text: string, files: File[]) => Promise<boolean>, persist?: () => Promise<void>) => {
    // `drafts` mirrors a draft store: a copy (KeptCopy) rewrites its own draft,
    // a drop removes it (0.656.3), so the tests see what's stored at the end.
    const drafts: string[] = [], runs: string[] = [];
    const store = new Map<string, string>();
    let n = 0;
    const sync = (): void => { drafts.length = 0; drafts.push(...store.values()); };
    const plugin: any = {
      discoverStashpadFolders: () => ["F", "G"],
      settings: { lastCaptureFolder: "F" },
      persistSettingsQuiet: persist ?? (async () => { /* saved */ }),
      keepAsDraft: async (folder: string, text: string, _lead: string, copy?: { id?: string; wrote?: string }) => {
        const own = copy?.id && store.get(copy.id)?.endsWith(`|${copy.wrote}`) ? copy.id : null;
        const id = own ?? `d${++n}`;
        if (copy) { copy.id = id; copy.wrote = text; }
        store.set(id, `${folder}|${text}`); sync();
      },
      dropKeptCopy: (id: string, text: string) => { if (!store.get(id)?.endsWith(`|${text}`)) return false; store.delete(id); sync(); return true; },
      runQuickCapture: async (folder: string, text: string, files: File[]) => { runs.push(`${folder}|${text}|${files.length}`); return run ? run(folder, text, files) : true; },
    };
    const m: any = new QuickCaptureModal({} as any, plugin);
    m.contentEl = { empty() { /* nothing */ } };
    m.textEl = { value: "", focus() { /* nothing */ } };
    m.chipsEl = null;
    let closes = 0;
    m.close = () => { closes++; m.onClose(); };
    return { m, drafts, runs, closes: () => closes, store, sync };
  };

  {
    const { m, drafts } = make();
    m.textEl.value = "an idea";
    m.close(); await settle();
    __eq(drafts, ["F|an idea"], "Esc / Cancel / a tap outside keeps the text as a draft");
  }
  {
    const { m, drafts } = make();
    m.textEl.value = "   ";
    m.close(); await settle();
    __eq(drafts, [], "nothing typed: no draft");
  }
  {
    const { m, drafts, runs, closes } = make();
    m.textEl.value = "saved";
    await m.submit(); await settle();
    __eq([runs, drafts, closes()], [["F|saved|0"], [], 1], "a save closes it and keeps no draft");
  }
  {
    let release: (v: boolean) => void = () => { /* set below */ };
    const { m, drafts, closes } = make(() => new Promise<boolean>((r) => { release = r; }));
    m.textEl.value = "first";
    const p = m.submit(); await settle();
    m.textEl.value = "first\nsecond";
    release(true); await p; await settle();
    __eq([m.textEl.value, drafts, closes()], ["second", ["F|second"], 0], "text typed during a slow save stays in the box, which stays open (with its quit-safe copy, 0.656.3)");
    m.close(); await settle();
    __eq(drafts, ["F|second"], "closing then keeps it, in the same draft");
  }
  {
    let release: (v: boolean) => void = () => { /* set below */ };
    const { m, drafts } = make(() => new Promise<boolean>((r) => { release = r; }));
    m.textEl.value = "first";
    const p = m.submit(); await settle();
    m.textEl.value = "first more";
    m.close(); await settle();
    __eq(drafts, ["F|more"], "closed during a save: only what was typed since is kept");
    release(true); await p; await settle();
    __eq(drafts, ["F|more"], "the save succeeded: no second draft");
  }
  {
    let release: (v: boolean) => void = () => { /* set below */ };
    const { m, drafts } = make(() => new Promise<boolean>((r) => { release = r; }));
    m.textEl.value = "lost?";
    const p = m.submit(); await settle();
    m.close(); await settle();
    release(false); await p; await settle();
    __eq(drafts, ["F|lost?"], "closed during a save that then fails: its text is kept");
  }
  {
    let release: (v: boolean) => void = () => { /* set below */ };
    const { m, runs } = make((_f, _t, files) => new Promise<boolean>((r) => { release = r; void files; }));
    const a = {} as File, b = {} as File;
    m.staged = [a];
    m.textEl.value = "with a file";
    const p = m.submit(); await settle();
    m.staged.push(b);
    release(true); await p; await settle();
    __eq([runs, m.staged.length], [["F|with a file|1"], 1], "a file dropped during the save isn't sent with it, and stays");
  }
  // Review of 0.656.0: the settings save after the note is written is slow.
  {
    const waiting: Array<() => void> = [];
    const release = (): void => { waiting.splice(0).forEach((r) => r()); };
    const { m, runs, drafts } = make(undefined, () => new Promise<void>((r) => { waiting.push(r); }));
    m.textEl.value = "idea";
    const p = m.submit(); await settle();
    const p2 = m.submit(); await settle();
    __eq(runs, ["F|idea|0"], "a second Save while the settings save runs doesn't send it again");
    m.close(); await settle();
    __eq(drafts, [], "nor does an Esc then keep the saved text as a draft");
    release(); await p; await settle(); release(); await p2;
  }
  {
    let release: (v: boolean) => void = () => { /* set below */ };
    const { m, drafts } = make(() => new Promise<boolean>((r) => { release = r; }));
    m.textEl.value = "draft one";
    const p = m.submit(); await settle();
    m.textEl.value = "Note: draft one";
    m.close(); await settle();
    release(false); await p; await settle();
    __eq(drafts, ["F|Note: draft one"], "text added before the saved part, closed, then the save fails: one draft, not two");
  }
  {
    let release: (v: boolean) => void = () => { /* set below */ };
    const { m, drafts } = make(() => new Promise<boolean>((r) => { release = r; }));
    m.textEl.value = "abc";
    const p = m.submit(); await settle();
    m.textEl.value = "xyz";
    m.close(); await settle();
    release(false); await p; await settle();
    __eq(drafts, ["F|xyz", "F|abc"], "the saved text replaced, closed, then the save fails: both are kept");
  }
  for (const changed of [false, true]) { // 0.673.1 (review lows)
    let release: (v: boolean) => void = () => { /* set below */ };
    const { m, drafts, store, sync } = make(() => new Promise<boolean>((r) => { release = r; }));
    m.textEl.value = "first";
    const p = m.submit(); await settle();
    m.textEl.value = "first and more";
    m.close(); await settle();
    __eq(drafts, ["F|and more"], "closed with more typed: only that is kept while the save runs");
    if (changed) { store.set([...store.keys()][0], "F|and more, edited"); sync(); }
    release(false); await p; await settle();
    __eq(drafts, changed ? ["F|and more, edited", "F|first"] : ["F|first and more"], changed ? "the save fails, that draft was edited: it stays, the rest beside it" : "the save fails: one draft of all of it");
  }
  {
    let release: (v: boolean) => void = () => { /* set below */ };
    const { m } = make(() => new Promise<boolean>((r) => { release = r; }));
    m.folder = "G";
    m.textEl.value = "to G";
    const p = m.submit(); await settle();
    m.close(); await settle();
    release(true); await p; await settle();
    __eq(m.plugin.settings.lastCaptureFolder, "G", "closed during a save that worked: the folder is still remembered");
  }
  // 0.656.3: the copy kept while it's open (what a quit or reload leaves).
  {
    const { m, drafts } = make();
    m.textEl.value = "while open";
    await m.keepText(true);
    __eq(drafts, ["F|while open"], "a pause in typing / a quit keeps a copy as a draft");
    m.textEl.value = "while open, more";
    await m.keepText(true);
    m.folder = "G"; await m.keepText(true);
    __eq(drafts, ["G|while open, more"], "later copies rewrite the same draft, in the folder picked now");
    m.close(); await settle();
    __eq(drafts, ["G|while open, more"], "closing keeps it in that same draft: one, not two");
  }
  {
    const { m, drafts } = make();
    m.textEl.value = "saved";
    await m.keepText(true);
    await m.submit(); await settle();
    __eq(drafts, [], "a copy, then a save that works: the copy goes");
  }
  {
    let release: (v: boolean) => void = () => { /* set below */ };
    const { m, drafts } = make(() => new Promise<boolean>((r) => { release = r; }));
    m.textEl.value = "x";
    await m.keepText(true);
    const p = m.submit(); await settle();
    m.close(); await settle();
    release(true); await p; await settle();
    __eq(drafts, [], "a copy, closed during a save that works: the copy goes");
  }
  {
    let release: (v: boolean) => void = () => { /* set below */ };
    const { m, drafts } = make(() => new Promise<boolean>((r) => { release = r; }));
    m.textEl.value = "x";
    await m.keepText(true);
    const p = m.submit(); await settle();
    m.close(); await settle();
    release(false); await p; await settle();
    __eq(drafts, ["F|x"], "a copy, closed during a save that fails: one draft of it");
  }
  {
    const said: string[] = [];
    setNotifySink({ show: (o: { message: string }) => { said.push(o.message); return null; } } as any);
    let release: (v: boolean) => void = () => { /* set below */ };
    const { m } = make(() => new Promise<boolean>((r) => { release = r; }));
    m.staged = [{} as File];
    const p = m.submit(); await settle();
    m.close(); await settle();
    release(false); await p; await settle();
    setNotifySink(null);
    __eq(said.some((s) => s.startsWith("The attached file wasn't saved")), true, "closed during a save of a file that then fails: it says the file wasn't saved");
  }
}
await run();
export {};
