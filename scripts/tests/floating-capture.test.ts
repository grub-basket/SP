// 0.653.60 (review (m) round 22 M1): the real capture window on a stand-in DOM.
// Its text is kept as a draft while it's open, since quitting and reloading
// don't close it.
import { FloatingCaptureWindow, type FloatingCaptureHost } from "../../src/floating-capture";
import { isOpenWindowsDraft, keepOpenTexts, letGoOfDraft, type KeptCopy } from "../../src/kept-text";

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const g = globalThis as any;
const on: Record<string, Set<() => void>> = {};
const target = (p: string): any => ({
  addEventListener: (t: string, f: () => void) => { (on[p + t] ??= new Set()).add(f); },
  removeEventListener: (t: string, f: () => void) => { on[p + t]?.delete(f); },
});
const fire = (k: string): void => { for (const f of [...(on[k] ?? [])]) f(); };
const timers: Array<() => void> = [];
const win = { ...target("win:"), setTimeout: (f: () => void) => timers.push(f), clearTimeout: (i: number) => { if (i) timers[i - 1] = () => { /* cleared */ }; }, localStorage: { getItem: () => null, setItem() { /* nothing */ } }, innerWidth: 800, innerHeight: 600 };
const doc: any = { ...target("doc:"), visibilityState: "visible", defaultView: win };
const el = (): any => ({ ...target("el:"), value: "", dataset: {}, style: {}, ownerDocument: doc, createDiv: el, createSpan: el, createEl: el, setText() { /* nothing */ }, addClass() { /* nothing */ }, removeClass() { /* nothing */ }, remove() { /* nothing */ }, focus() { /* nothing */ }, querySelector: () => el() });
doc.body = el();

async function run(): Promise<void> {
  const old = g.window; g.window = win;
  try {
    // The drafts, as keepAsDraft / dropKeptCopy in view.ts keep them.
    const drafts: Record<string, string> = {}; let n = 0, said = 0;
    const host = (create: (t: string) => Promise<boolean>, folder = "F"): FloatingCaptureHost => ({
      createNote: create, onAfter() { /* nothing */ },
      keepOnClose: (t: string, c?: KeptCopy) => {
        const own = c?.id && drafts[c.id]?.split("|")[1] === c.wrote ? c.id : `d${++n}`;
        if (c) { c.id = own; c.wrote = t; }
        if (!c?.quiet) said++;
        drafts[own] = `${folder}|${t}`;
      },
      dropKept: (id: string, t: string) => { if (drafts[id]?.split("|")[1] === t) delete drafts[id]; },
    });
    const all = (): string[] => Object.values(drafts).sort();
    const reset = (): void => { for (const k of Object.keys(drafts)) delete drafts[k]; said = 0; };
    const app = { workspace: { containerEl: { ownerDocument: doc } } } as any;
    const open = (h: FloatingCaptureHost): any => { const w = new FloatingCaptureWindow(app) as any; w.openFor("A", h); return w; };
    const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
    const yes = async (): Promise<boolean> => true;

    for (const [k, how] of [["win:blur", "Obsidian loses focus"], ["win:beforeunload", "a reload"]] as const) {
      const w = open(host(yes)); w.ta.value = "reading notes"; fire(k); await settle();
      __eq([all(), said], [["F|reading notes"], 0], `${how}: the text is kept, quietly`);
      w.ta.value = "reading notes, more"; fire(k); await settle();
      __eq(all(), ["F|reading notes, more"], `${how}: again: the same draft`);
      w.ta.value = ""; w.close(); await settle();
      __eq([all(), said], [[], 0], `${how}: emptied and closed: no draft left`);
      reset();
    }
    {
      const w = open(host(yes)); w.ta.value = "typed"; fire("el:input"); timers.splice(0).forEach((f) => f()); await settle();
      __eq(all(), ["F|typed"], "a pause in typing keeps it");
      w.ta.value = "typed on"; await keepOpenTexts();
      __eq(all(), ["F|typed on"], "so does quitting");
      __eq(isOpenWindowsDraft(Object.keys(drafts)[0]), true, "the draft is the window's, not a composer's");
      w.close(); await settle();
      __eq([all(), said, isOpenWindowsDraft(Object.keys(drafts)[0])], [["F|typed on"], 1, false], "closing says so, in the same draft, which is free now");
      fire("win:blur"); await settle();
      __eq(all(), ["F|typed on"], "a closed window keeps nothing more");
      reset();
    }
    {
      let done!: (ok: boolean) => void;
      const slow = (): Promise<boolean> => new Promise((r) => { done = r; });
      let w = open(host(slow)); w.ta.value = "one"; fire("win:blur"); await settle();
      let p = w.send(); fire("win:blur"); await settle(); done(true); await p; await settle();
      __eq([all(), w.ta.value], [[], ""], "sent: its copy goes");
      w.ta.value = "two"; fire("win:blur"); p = w.send(); w.ta.value = "two and three"; fire("win:blur"); await settle();
      __eq(all(), ["F|and three"], "typed while it's being added: only that is kept");
      done(true); await p; await settle();
      __eq([all(), w.ta.value], [["F|and three"], "and three"], "added: the rest stays in the window and its draft");
      w.ta.value = "four"; fire("win:blur"); p = w.send(); done(false); await p; await settle();
      __eq([all(), w.ta.value], [["F|four"], "four"], "not added: still in both");
      p = w.send(); w.close(); await settle(); done(true); await p; await settle();
      __eq([all(), said], [[], 0], "closed while it's being added: its copy goes with the note");
      w = open(host(slow)); w.ta.value = "five"; fire("win:blur"); p = w.send(); w.close(); await settle(); done(false); await p; await settle();
      __eq([all(), said], [["F|five"], 1], "closed, and it wasn't added: kept, once, and said");
      reset();
      w = open(host(slow)); w.ta.value = "six"; fire("win:blur"); p = w.send(); w.ta.value = "six seven"; w.close(); await settle(); done(false); await p; await settle();
      __eq(all(), ["F|seven", "F|six"], "closed with more typed, and it wasn't added: both kept");
      reset();
      // 0.673.1 (review lows): closed while it's added: not a composer's draft until that's over.
      w = open(host(slow)); w.ta.value = "held"; fire("win:blur"); await settle(); p = w.send(); w.close(); await settle();
      const heldId = Object.keys(drafts)[0];
      __eq(isOpenWindowsDraft(heldId), true, "closed, still being added: the draft is still the window's");
      done(false); await p; await settle();
      __eq([isOpenWindowsDraft(heldId), all()], [false, ["F|held"]], "it wasn't added: the draft is free");
      reset();
      w = open(host(slow)); w.ta.value = "taken"; fire("win:blur"); await settle(); p = w.send(); w.close(); await settle();
      letGoOfDraft(Object.keys(drafts)[0]); done(true); await p; await settle();
      __eq(all(), ["F|taken"], "a composer that took it over anyway keeps it");
      reset();
      // 0.664.0 (review lows L74, L325): typed in front, or changed, while it's added.
      for (const [now, left, flash] of [["first eight", "first", "Added ✓"], ["eighth", "h", "Added ✓"], ["ei-ght", "ei-ght", "Added as it was. Your changed text is still here"]] as const) {
        w = open(host(slow)); const said: string[] = []; w.flash = (m: string) => { said.push(m); };
        w.ta.value = "eight"; p = w.send(); w.ta.value = now; done(true); await p; await settle();
        __eq([w.ta.value, said], [left, [flash]], `"${now}" in the window while "eight" is added`);
        w.ta.value = ""; w.close(); await settle(); reset();
      }
    }
    {
      const w = open(host(yes)); w.ta.value = "moves"; fire("win:blur"); await settle();
      w.openFor("B", host(yes, "G")); await settle();
      __eq(all(), ["G|moves"], "opened on a note in another folder: its draft moves there");
      letGoOfDraft(Object.keys(drafts)[0]); w.ta.value = "moves on"; fire("win:blur"); await settle();
      __eq(all(), ["G|moves", "G|moves on"], "a composer took the draft over: the window starts another");
      w.ta.value = ""; w.close(); await settle();
    }
  } finally { g.window = old; }
}
await run();
export {};
