// 0.653.57 (review (m) r20 M1): the suggestion popup closes once the caret has
// left what it was opened for, so Enter never rewrites finished text.
import { ComposerAutocomplete } from "../../src/composer-autocomplete";

const g = globalThis as any;
const saved = { window: g.window, document: g.document };
const el = (): any => {
  const e: any = new EventTarget();
  return Object.assign(e, {
    children: [], style: {}, offsetHeight: 10, classList: { add() {}, remove() {} },
    createDiv() { const c = el(); e.children.push(c); return c; }, createSpan: () => el(), createEl: () => el(),
    empty() { e.children.length = 0; }, remove() {}, addClass() {}, removeClass() {}, toggleClass() {}, setText() {}, scrollIntoView() {},
    getBoundingClientRect: () => ({ top: 0, left: 0, width: 10 }),
  });
};
const win: any = new EventTarget(); win.setTimeout = () => 0; win.clearTimeout = () => {};
const doc: any = new EventTarget(); doc.defaultView = win; doc.body = el();
g.window = win; g.document = doc;
class Key extends Event { constructor(public key: string, type = "keydown") { super(type, { cancelable: true, bubbles: true }); } }

const app: any = {
  vault: { on() {}, off() {}, getConfig: () => undefined, getFiles: () => ["Planning 2024", "Budget", "Old Plan"].map((n) => ({ path: `${n}.md`, name: `${n}.md`, basename: n, extension: "md" })) },
  metadataCache: { getTags: () => ({}), getFileCache: () => null }, keymap: { pushScope() {}, popScope() {} },
};
/** Type `text`, then Enter. `taken` = the popup took the Enter. */
function run(text: string): { typed: string; after: string; taken: boolean } {
  const ta: any = el();
  Object.assign(ta, { ownerDocument: doc, value: "", selectionStart: 0, selectionEnd: 0, focus() {}, setSelectionRange(a: number, b: number) { ta.selectionStart = a; ta.selectionEnd = b; } });
  const ac = new ComposerAutocomplete(app, ta, { insertsNewline: () => false });
  ac.attach();
  const key = (k: string): boolean => {
    const e = new Key(k);
    ta.dispatchEvent(e);
    if (!e.defaultPrevented && k.length === 1) {
      const s = ta.selectionStart;
      ta.value = ta.value.slice(0, s) + k + ta.value.slice(ta.selectionEnd);
      ta.setSelectionRange(s + 1, s + 1);
      ta.dispatchEvent(new Event("input"));
    }
    ta.dispatchEvent(new Key(k, "keyup"));
    return e.defaultPrevented;
  };
  for (const c of text) key(c);
  const typed = ta.value;
  const taken = key("Enter");
  ac.detach();
  return { typed, after: ta.value, taken };
}
for (const t of ["see [[Plan]]", "see [[Budget]]", "mark ==red==", "a ==or=="]) {
  __eq(run(t), { typed: t, after: t, taken: false }, `finished text stays as typed: ${t}`);
}
const pick = run("see [[Plan");
__assert(pick.taken && pick.after !== pick.typed && pick.after.startsWith("see [[") && pick.after.endsWith("]]"), `an unfinished link still takes the suggestion: ${JSON.stringify(pick)}`);
const colour = run("mark ==red");
__assert(colour.taken && colour.after !== colour.typed, `an unfinished highlight still takes the colour: ${JSON.stringify(colour)}`);
// 0.653.61 (review (m) r23): a link the caret is clicked into.
function clicked(text: string, caret: number, keys: string[]): { after: string; taken: boolean[] } {
  const ta: any = el();
  Object.assign(ta, { ownerDocument: doc, value: text, selectionStart: caret, selectionEnd: caret, focus() {}, setSelectionRange(a: number, b: number) { ta.selectionStart = a; ta.selectionEnd = b; } });
  const ac = new ComposerAutocomplete(app, ta, { insertsNewline: () => false });
  ac.attach();
  ta.dispatchEvent(new Event("click"));
  const taken = keys.map((k) => { const e = new Key(k); ta.dispatchEvent(e); return e.defaultPrevented; });
  ac.detach();
  return { after: ta.value, taken };
}
{
  const t = "see [[Plan B]] today";
  __eq(clicked(t, "see [[Plan".length, ["Enter"]).after, t, "Enter in a link clicked into doesn't change it (M1)");
  __assert(clicked(t, "see [[Plan".length, ["ArrowDown", "Enter"]).after !== t, "after the arrows Enter still picks");
  const a = "see [[Budget|the whole budget]] ok";
  __eq(clicked(a, a.indexOf("whole") + 2, ["Tab"]).after, a, "a pick with the caret in the alias keeps all of it (M2)");
  const b = "see [[Bud|my words]] ok";
  __eq(clicked(b, "see [[Bud".length, ["Tab"]).after, "see [[Budget|my words]] ok", "the alias after the caret stays too");
}
g.window = saved.window; g.document = saved.document;
