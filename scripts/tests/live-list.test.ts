/* 0.693.3 (T3195): a click in a settings list that changed elsewhere since it was drawn. */
import { editedList, movedRow, placeOf, withoutRow, withRow } from "../../src/live-list";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const shown = ["a", "sep", "b", "sep", "c"];

__eq(movedRow(shown, shown, 2, 1), ["a", "b", "sep", "sep", "c"], "one up");
__eq(movedRow(shown, shown, 0, 4), ["sep", "b", "sep", "c", "a"], "dragged to the end");
__eq(withoutRow(shown, shown, 3), ["a", "sep", "b", "c"], "the second divider, not the first");
const now = ["new", "a", "b", "sep", "sep", "c"];
__eq([placeOf(now, shown, 1), placeOf(now, shown, 3)], [3, 4], "dividers keep their number");
__eq(movedRow(now, shown, 4, 0), ["new", "c", "a", "b", "sep", "sep"], "what the other device added stays");
__eq(withoutRow(now, shown, 0), ["new", "b", "sep", "sep", "c"], "also when one is removed");
const less = ["a", "c"];
__eq([withoutRow(less, shown, 2), movedRow(less, shown, 2, 0), movedRow(less, shown, 0, 2)], [less, less, less], "a row that's gone: nothing happens");
__eq([withRow(less, "b"), withRow(less, "c")], [["a", "c", "b"], less], "added once");

// ---- 0.693.4: a field saved when it's left (src/save-on-leave.ts)
import { editedText, isTyping, saveListOnLeave, saveOnLeave, saveTyped, saveUsable } from "../../src/save-on-leave";
{
  const field = (value: string, tagName = "INPUT") => {
    const on = new Map<string, ((e: unknown) => void)[]>(), doc: { activeElement: unknown; defaultView: null } = { activeElement: null, defaultView: null };
    const el = { value, tagName, isConnected: true, ownerDocument: doc, addEventListener: (n: string, f: (e: unknown) => void) => { on.set(n, [...(on.get(n) ?? []), f]); } };
    const fire = (n: string, e: unknown = {}) => { for (const f of on.get(n) ?? []) f(e); };
    return { el: el as unknown as HTMLInputElement, focus: () => { doc.activeElement = el; fire("focus"); }, leave: () => { doc.activeElement = null; fire("blur"); },
      type: (v: string) => { el.value = v; fire("input"); }, enter: () => fire("keydown", { key: "Enter", preventDefault: () => undefined }) };
  };
  const saved: string[] = [], a = field("old"), b = field("b");
  saveOnLeave(a.el, () => saved.push(a.el.value)); saveOnLeave(b.el, () => saved.push(b.el.value));
  a.focus(); a.leave();
  __eq(saved, [], "only looked at: nothing saved");
  a.focus(); a.type("n"); a.type("new");
  __eq(saved, [], "not while typing");
  a.enter(); a.leave(); saveTyped();
  __eq(saved, ["new"], "Enter, then leaving, then closing: once");
  a.focus(); a.type("closed"); saveTyped(); saveTyped();
  __eq(saved, ["new", "closed"], "the settings closed with the cursor in it");
  a.type("picked");   // still focused
  a.leave(); a.type("tapped");
  __eq(saved, ["new", "closed", "picked", "tapped"], "a suggestion picked after the focus left");
  b.focus(); b.type("b2"); a.focus(); a.type("a3");
  __eq(saved.slice(4), ["b2"], "another field: the one before is saved");
  saveTyped();

  // ---- 0.693.6: a list typed as text, changed elsewhere while its field was open
  let list = ["A"];
  const c = field("A"), withCommas = (l: readonly string[]): string => l.join(", "), parse = (t: string): string[] => t.split(",").map((x) => x.trim()).filter(Boolean);
  saveListOnLeave(c.el, { parse, show: withCommas, now: () => list, save: (v) => { list = v; } });
  list = ["A", "B"];
  c.focus(); c.type("A, C"); c.leave();
  __eq(list, ["A", "B", "C"], "what the other device added stays");
  c.focus(); c.type("C"); c.leave();
  __eq(list, ["B", "C"], "and again: compared with what the field showed, not with what was saved");
  list = ["B"];
  c.focus(); c.type("C, D"); c.leave();
  __eq(list, ["B", "D"], "removed elsewhere: not put back");
  list = ["Big"];
  const d = field("Big"); saveListOnLeave(d.el, { parse, show: withCommas, now: () => list, save: (v) => { list = v; } });
  d.focus(); d.type("Big, b"); list = ["Big", "b"]; d.type("Big, bo"); d.type("Big, box"); d.leave();
  __eq(list, ["Big", "b", "box"], "what's typed on the way to a word changes nothing");
  const times = field("9:00"); let stored = ["09:00"];
  saveListOnLeave(times.el, { parse: (t) => parse(t).map((x) => x.padStart(5, "0")), show: (l) => l.map((x) => x.replace(/^0/, "")).join(", "), now: () => stored, save: (v) => { stored = v; } });
  times.focus(); times.type(""); times.leave();
  __eq(stored, [], "shown in another form: emptied all the same");
  let words = 0; const box = field("a", "TEXTAREA");
  saveOnLeave(box.el, () => { words++; }); box.focus(); box.type("a\n"); box.enter();
  __eq([words, isTyping()], [0, true], "Enter in a text box is a new line");
  box.leave();
  __eq([words, isTyping()], [1, false], "saved when left");

  // ---- 0.693.6: two fields that can't hold the same name
  const set = { one: "in", two: "out" }, one = field("in"), two = field("out"), look: { one?: () => void; two?: () => void } = {};
  let painted = 0;
  const not = (other: () => string) => (v: string): { path: string; problem?: string } => (v === other() ? { path: v, problem: "taken" } : { path: v });
  look.one = saveUsable(one.el, not(() => set.two), () => { painted++; }, (v) => { set.one = v.path; }, () => look.two?.());
  look.two = saveUsable(two.el, not(() => set.one), () => { painted++; }, (v) => { set.two = v.path; }, () => look.one?.());
  one.focus(); one.type("out"); one.leave();
  __eq([set, painted], [{ one: "in", two: "out" }, 0], "the other one's name: not saved");
  two.focus(); two.type("x"); two.leave();
  __eq([set, painted], [{ one: "out", two: "x" }, 2], "free now: the refused name is saved, and both lines are up to date");
  (one.el as unknown as { isConnected: boolean }).isConnected = false;
  one.type("x"); two.focus(); two.type("y"); two.leave();
  __eq(set, { one: "out", two: "y" }, "a field that's no longer there saves nothing");
}

__eq(editedList(["A", "B"], ["A", "B"], ["B", "X", "A"]), ["B", "X", "A"], "changed only here: as typed");
__eq(editedList(["a", "new", "b", "c"], ["a", "b", "c"], ["c", "a", "b"]), ["c", "a", "b", "new"], "put in another order here: that order");
__eq(editedList(["b", "new", "a"], ["a", "b"], ["a", "b", "x"]), ["b", "new", "a", "x"], "in another order elsewhere: theirs");
{
  const parse = (t: string): string[] => t.split(",").map((x) => x.trim()).filter(Boolean);
  __eq([editedText("_", "_", "_,tmp ", parse), editedText("_, old", "_", "_, tmp", parse), editedText("_", "_", "", parse)], ["_,tmp ", "_, old, tmp", ""], "a setting kept as text");
}
