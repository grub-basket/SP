// 0.656.1 (TODO L283): the "nest under this note" quick capture keeps its text when closed unsaved.
import { QuickCaptureNestModal } from "../../src/modals";

function make() {
  const kept: string[] = [];
  const saved: string[] = [];
  const m = new QuickCaptureNestModal({} as any, {
    defaultLabel: "N",
    onSave: (t) => { saved.push(t); },
    onUnsaved: (t) => { kept.push(t); },
  }) as any;
  m.contentEl = { empty: () => { /* stub */ } };
  return { m, kept, saved };
}

async function run(): Promise<void> {
  { const { m, kept } = make(); m.ta = { value: "  idea  " }; m.onClose();
    __eq(kept, ["idea"], "closed unsaved with text: it is handed back to be kept"); }
  { const { m, kept } = make(); m.ta = { value: "   " }; m.onClose();
    __eq(kept, [], "closed with a blank box: nothing kept"); }
  { const { m, kept } = make(); m.ta = { value: "idea" }; m.saved = true; m.onClose();
    __eq(kept, [], "closed by Save: not kept again"); }
  { const { m, kept } = make(); m.ta = { value: "idea" }; m.onClose(); m.onClose();
    __eq(kept, ["idea"], "a second close keeps nothing more"); }
}
await run();
export {};
