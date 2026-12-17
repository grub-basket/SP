/* 0.656.6 (review lows L240, L212): the note workbench keeps text typed while
 * a save or split runs. (L212, the import after an Edit/Split switch, is
 * checked live.) */
(globalThis as any).window ??= globalThis;
import { NoteWorkbench } from "../../src/modals";
import { KeptText } from "../../src/kept-text";

import { watchText } from "../../src/kept-text";
import { setNotifySink } from "../../src/notify";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

function bench(typedDuring: string | null): { w: any; kept: string[]; done: string[] } {
  const kept: string[] = [], done: string[] = [];
  const w: any = Object.create(NoteWorkbench.prototype);
  const ta: any = { value: "body edited", selectionStart: 5, selectionEnd: 5 };
  const slow = async (): Promise<boolean> => { if (typedDuring !== null) ta.value = typedDuring; return true; };
  Object.assign(w, {
    kept: new KeptText(), body: "body", cursorText: "body", cursorTextarea: ta, pendingReply: undefined, nest: false,
    customDelimiter: ",", customRemove: false, writing: false, closedText: null, saved: null, committing: false, importing: new Set(), destroyed: false,
    cb: {
      onSave: slow, onSplitAtChar: slow, onSplitMany: slow,
      onDone: () => { done.push("done"); },
      onOpenExternal: () => { done.push("open"); },
      keepOnClose: () => { /* the quit-safe copy: not this path */ },
      keepTypedDuring: (t: string) => { kept.push(t); },
      dropKept: () => { /* none */ },
    },
    unwatch: () => { /* none */ }, lineNumberCleanups: [], autocomplete: null,
  });
  return { w, kept, done };
}

async function run(): Promise<void> {
  {
    const { w, kept, done } = bench("body edited and typed meanwhile");
    await w.saveEdit();
    __eq([kept, done], [["and typed meanwhile"], ["done"]], "save: only what was typed while it saved is kept, as a plain draft, before the window closes");
  }
  {
    const { w, kept, done } = bench(null);
    await w.saveEdit();
    __eq([kept, done], [[], ["done"]], "save, nothing typed meanwhile: nothing kept");
  }
  {
    const { w, kept } = bench("body edited, more");
    await w.commitCursor();
    __eq(kept, [", more"], "split at the cursor: what was typed meanwhile is kept");
  }
  {
    const { w, kept } = bench("a, b and more");
    w.cursorTextarea.value = "a, b";
    await w.commitCustom();
    __eq(kept, ["and more"], "custom split: what was typed meanwhile is kept");
  }
  {
    const { w, kept, done } = bench("BODY edited");
    await w.saveEdit();
    __eq([kept, done], [["BODY edited"], ["done"]], "the saved text itself edited meanwhile: kept whole");
  }
  {
    const { w, done } = bench("body edited and more");
    w.cb.keepTypedDuring = async () => { throw new Error("no"); };
    await w.saveEdit();
    __eq(done, ["done"], "keeping it failed: the window still closes (the save succeeded)");
  }
  {
    const { w, kept } = bench("body edited and more");
    const slow = w.cb.onSave;
    w.cb.onSave = async (...a: unknown[]) => { const r = await slow(...a); w.destroy(); return r; };
    await w.saveEdit();
    __eq(kept, [], "the window closed (or was discarded) during the save: nothing more kept");
  }
  {
    const { w, kept, done } = bench("body edited, then more");
    await w.openExternalSaving();
    __eq([kept, done], [[", then more"], ["open", "done"]], "save before opening in the editor: what was typed meanwhile is kept");
  }
  // 0.673.2 (review lows): the tab is closed (Cmd+W) while the save runs.
  for (const [how, works, typed, want] of [
    ["works", true, "body edited", []],
    ["works, more typed", true, "body edited and more", ["typed:and more"]],
    ["is refused", false, "body edited and more", ["kept:body edited and more"]],
    ["throws", null, "body edited", ["kept:body edited"]],
  ] as const) {
    const { w, done } = bench(null);
    const drafts = new Map<string, string>(); let n = 0, during: string[] = [];
    w.cb.keepOnClose = async (t: string, c: any) => { c.id ??= `d${++n}`; c.wrote = t; drafts.set(c.id, `kept:${t}`); };
    w.cb.dropKept = (id: string) => { drafts.delete(id); };
    w.cb.keepTypedDuring = async (t: string) => { drafts.set(`t${++n}`, `typed:${t}`); };
    w.cb.onSave = async () => {
      w.cursorTextarea.value = typed;
      if (w.isDirty()) await w.keepText(false); // what the tab's onClose does
      w.destroy(); during = [...drafts.values()];
      if (works === null) throw new Error("disk");
      return works;
    };
    await w.saveEdit().catch(() => { /* said by the caller */ });
    __eq([during, [...drafts.values()], done], [[`kept:${typed}`], want, []], `closed during a save that ${how}: a copy meanwhile, then the right draft, and no close panel`);
  }
  { // the tab's close is still waiting for its draft when the save ends: `destroy` comes after
    const { w, kept, done } = bench("body edited and more");
    const save = w.cb.onSave;
    w.cb.onSave = async () => { const r = await save(); void w.keepText(false); return r; };
    await w.saveEdit();
    __eq([kept, done], [["and more"], []], "closed, not yet destroyed: kept once, and no close panel");
  }
  {
    const { w } = bench("body edited and more");
    const dirty: boolean[] = [];
    w.pendingReply = null;
    w.cb.keepTypedDuring = async () => { dirty.push(w.isDirty()); };
    await w.saveEdit();
    __eq([dirty, w.isDirty()], [[false], false], "saved: closing while what was typed is being kept has nothing unsaved");
    w.cursorTextarea.value = "body edited and more, again";
    __eq(w.isDirty(), true, "text typed after that is unsaved");
  }
  {
    const { w, kept } = bench("body edited one");
    const keep = w.cb.keepTypedDuring;
    w.cb.keepTypedDuring = async (t: string) => { keep(t); if (kept.length === 1) w.cursorTextarea.value = "body edited one two"; };
    await w.saveEdit();
    __eq(kept, ["one", "two"], "typed while that is being kept: kept too");
  }
  {
    const { w } = bench(null);
    let saves = 0, go: () => void = () => { /* set below */ };
    w.surface = "edit";
    w.cb.onSave = () => { saves++; return new Promise<boolean>((r) => { go = () => r(true); }); };
    const a = w.openExternalSaving(), b = w.commit(); go(); await a; await b;
    __eq(saves, 1, "Mod+Enter while the save before opening in the editor runs: one save");
    w.saved = null; w.cursorTextarea.value = "x";
    const c = w.commit(), d = w.openExternalSaving(); go(); await c; await d;
    __eq(saves, 2, "and the other way round");
  }
  // 0.691.2 (T3221): a save, split, pop out or "Obsidian editor" pressed while a file is still being attached.
  const said: string[] = [];
  setNotifySink({ show: (o: { message: string }) => { said.push(o.message); return null; } } as any);
  const attaching = (): { w: any; done: string[]; wrote: unknown[]; land: (link: string | null) => void } => {
    const { w, done } = bench(null), wrote: unknown[] = [], lands: ((l: string | null) => void)[] = [];
    w.surface = "edit"; w.mode = "cursor";
    const write = async (...a: unknown[]): Promise<boolean> => { wrote.push(...a.slice(0, 1)); return true; };
    w.cb.onSave = write; w.cb.onSplitMany = write; w.cb.popOut = (s: any) => { wrote.push(s.cursorText); };
    w.cb.onImportFile = () => new Promise((r) => { lands.push(r); });
    w.getState = () => ({ cursorText: w.currentText() });
    w.insertImported = function (this: any, _ta: unknown, chunk: string) { if (w.destroyed) return NoteWorkbench.prototype["insertImported" as never].call(w, _ta as never, chunk as never); w.cursorTextarea.value += `\n${chunk}`; };
    return { w, done, wrote, land: (l) => lands.shift()!(l) };
  };
  for (const how of ["commit", "openExternalSaving", "popOutNow"]) {
    const { w, wrote, land } = attaching(); said.length = 0;
    void w.importFilesInto(w.cursorTextarea, [{ name: "a.png" }]);
    const p = w[how](), again = w.commit();
    await new Promise((r) => setTimeout(r));
    __eq([wrote, said.length], [[], 1], `${how}: waits for the file, and says so`);
    land("![[a.png]]"); await p; await again;
    __eq(wrote, ["body edited\n![[a.png]]"], `${how}: once, with the file's link in the text`);
  }
  {
    const { w, wrote, land } = attaching(); said.length = 0;
    void w.importFilesInto(w.cursorTextarea, [{ name: "a.png" }, { name: "b.png" }]);
    const p = w.commit();
    land("![[a.png]]"); await new Promise((r) => setTimeout(r));
    __eq(wrote, [], "two files: still waits for the second");
    land(null); await p;
    __eq(wrote, ["body edited\n![[a.png]]"], "which gave no link: saved without it");
  }
  {
    const { w, wrote } = attaching(); said.length = 0;
    const err = console.error; console.error = () => { /* expected */ };
    w.cb.onImportFile = async (f: any) => { if (f.name === "a.png") throw new Error("disk"); return `![[${f.name}]]`; };
    void w.importFilesInto(w.cursorTextarea, [{ name: "a.png" }, { name: "b.png" }]);
    await w.commit(); console.error = err;
    __eq([wrote, said.some((s) => s.includes("a.png")), w.importing.size, w.committing], [["body edited\n![[b.png]]"], true, 0, false], "one that fails is named, and the others still land");
  }
  {
    const { w, wrote, done, land } = attaching(); said.length = 0;
    void w.importFilesInto(w.cursorTextarea, [{ name: "a.png" }]);
    const p = w.commit(); w.destroy(); land("![[a.png]]"); await p;
    __eq([wrote, done, said.some((s) => /no note links to it/.test(s))], [[], [], true], "the window closed meanwhile: nothing saved, and it's said that no note has the file");
  }
  setNotifySink(null as any);

  // 0.691.2 (T3200): a window opened with unsaved text has its copy at once; moved to another window, that one is watched.
  {
    const render = (NoteWorkbench.prototype as any).render; (NoteWorkbench.prototype as any).render = () => { /* none */ };
    const on = (): any => { const l = new Map<string, Set<any>>(); return { l, addEventListener: (n: string, f: any) => { l.set(n, (l.get(n) ?? new Set()).add(f)); }, removeEventListener: (n: string, f: any) => { l.get(n)?.delete(f); }, fire: (n: string) => { for (const f of l.get(n) ?? []) f(); }, count: () => [...l.values()].reduce((a, s) => a + s.size, 0), setTimeout: () => 1, clearTimeout: () => { /* none */ } }; };
    const doc = (): any => { const d = on(); d.defaultView = on(); d.visibilityState = "visible"; return d; };
    const A = doc(), B = doc(), host = on(); host.ownerDocument = A;
    let moved: (() => void) | null = null; host.onWindowMigrated = (f: () => void) => { moved = f; return () => { moved = null; }; };
    const kept: string[] = [], cb = { keepOnClose: (t: string, c: any) => { c.id ??= "d"; kept.push(t); }, dropKept: () => { kept.push("dropped"); } };
    new NoteWorkbench({} as any, host, "body", {}, cb as any).destroy();
    __eq(kept, [], "opened with the note's own text: nothing kept");
    const w = new NoteWorkbench({} as any, host, "body", { cursorText: "body typed" }, cb as any);
    __eq(kept, ["body typed"], "popped out with unsaved text: kept before a key is pressed");
    w.destroy(); (NoteWorkbench.prototype as any).render = render;
    let n = 0; const off = watchText({ keepText: async () => { n++; }, keeps: () => false, letGo() { /* none */ } }, host);
    A.defaultView.fire("blur"); __eq(n, 1, "its window loses focus: kept");
    host.ownerDocument = B; moved!();
    __eq(n, 2, "moved to another window: kept");
    A.defaultView.fire("blur"); __eq(n, 2, "the old window says nothing any more");
    B.defaultView.fire("blur"); B.defaultView.fire("beforeunload"); __eq(n, 4, "the new one does");
    off(); __eq([moved, A.count() + A.defaultView.count() + B.count() + B.defaultView.count()], [null, 0], "and nothing is left listening");
  }
}
await run();
export {};
