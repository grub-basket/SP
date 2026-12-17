/* 0.673.2 (review lows): the full-screen composer after a send that failed, and
 * a reply target going along when an edit is popped out. */
(globalThis as any).window ??= globalThis;
import { StashpadView } from "../../src/view";
import { NoteWorkbenchModal } from "../../src/modals";
import { setNotifySink } from "../../src/notify";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

async function run(): Promise<void> {
  const said: string[] = [];
  setNotifySink({ show: (o: { message: string }) => { said.push(o.message); return null; } } as any);
  const open = NoteWorkbenchModal.prototype.open;
  let win: any = null;
  NoteWorkbenchModal.prototype.open = function (): void { win = this; };
  try {
    // What the composer's send leaves in the box: the text (failed), the text
    // with new links (failed, attachments moved), or nothing (sent).
    const v: any = Object.create(StashpadView.prototype);
    let left: (t: string) => string = (t) => t;
    const sent: string[] = [], under: string[] = [];
    Object.defineProperty(v, "noteFolder", { value: "S", writable: true });
    Object.assign(v, {
      plugin: { settings: { composerDrafts: {} }, followingFolder: (f: string) => () => f }, app: {}, composerDraft: "", composerInputEl: { value: "start" },
      focusId: "__root__", activeDraft: () => null, replyTarget: { id: "r" },
      composerSubmitFn: async (level: string) => { under.push(level); const t = v.composerInputEl.value; sent.push(t); v.composerInputEl.value = left(t); },
    });
    v.cmdComposerFullscreen();
    __eq(await win.cbs.onSave("start, edited"), false, "a send that failed: the window stays open");
    __eq(await win.cbs.onSave("start, edited again"), false, "saving again is tried, not refused");
    __eq([sent, said], [["start, edited", "start, edited again"], []], "with the window's text, and nothing to complain about");
    v.composerInputEl.value = "typed in the composer";
    __eq([await win.cbs.onSave("start, edited"), sent.length, said.length], [false, 2, 1], "other text in the composer since: refused, and said");
    v.composerInputEl.value = "start, edited again";
    left = (t) => `${t} [[moved]]`;
    __eq(await win.cbs.onSave("x"), true, "put back with new links: the composer has it, so the window closes");
    v.cmdComposerFullscreen(); left = () => "";
    v.composerInputEl.value = "";
    __eq(await win.cbs.onSave("y"), true, "sent: the window closes");
    // 0.691.0 (T3128): opened as a tab, and the list went to another level since.
    v.tree = { get: (i: string) => (i === "gone" ? undefined : { id: i }) };
    for (const [at, now, want] of [["n1", "n2", "n1"], ["__root__", "n2", "__root__"], ["gone", "n2", "n2"]]) {
      v.focusId = at; v.composerInputEl.value = ""; v.cmdComposerFullscreen();
      v.focusId = now; await win.cbs.onSave("z");
      __eq(under.pop(), want, `opened at ${at}, saved at ${now}`);
    }
  } finally { NoteWorkbenchModal.prototype.open = open; }

  for (const reply of [{ id: "r", title: "R", path: "S/r.md" }, null]) {
    const v: any = Object.create(StashpadView.prototype);
    let args: unknown[] = [];
    Object.assign(v, {
      activeDraft: () => ({ id: "e1", kind: "edit", text: "body", edit: { id: "n1", openMd: "body" } }), savingEdits: new Set(), replyTarget: reply,
      composerInputEl: { value: "body edited" }, tree: { get: () => ({ id: "n1", file: {} }) },
      cmdSplit: async (...a: unknown[]) => { args = a; throw new Error("enough"); },
    });
    await v.popOutComposerEditToModal();
    __eq(args[6], reply, `pop out hands over the reply (${reply ? "set" : "none"})`);
  }
  setNotifySink(null);
}
await run();
export {};
