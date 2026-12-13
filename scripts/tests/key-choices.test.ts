/* 0.653.55, phase 2 review (q) round 1 M3, M4, M6: shortcuts while typing, key
 * choices across a restart, and per-folder settings after a folder rename. */
import { isTypingKey, matchBinding, setBindingsSource } from "../../src/view-keys";
import { mergeBindings, moveStaleOpenEditor } from "../../src/bindings-merge";
import { remapKeys } from "../../src/folder-remap";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

// --- M3
const key = (k: string, target: unknown, mods: object = {}): KeyboardEvent => ({ key: k, code: /^[a-z]$/i.test(k) ? `Key${k.toUpperCase()}` : k, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, target, ...mods }) as unknown as KeyboardEvent;
const box = { tagName: "TEXTAREA" }, row = { tagName: "DIV" };
__eq([key("x", box), key("A", box, { shiftKey: true }), key("Enter", box), key("x", { tagName: "INPUT" }), key("x", { tagName: "DIV", isContentEditable: true })].map(isTypingKey), [true, true, true, true, true], "letters, Shift+letter and Enter belong to the text field");
__eq([key("x", row), key("f", box, { metaKey: true }), key("f", box, { ctrlKey: true }), key("e", box, { altKey: true }), key("F5", box), key("x", null)].map(isTypingKey), [false, false, false, false, false, false], "the list, chords and F-keys don't");
__eq(matchBinding(key("x", box), { primary: "X", secondary: "", preferRight: false }), true, "(the key itself still matches: the caller has to ask)");

// --- 0.653.59 (review (q) r2 M2): Shift+G is Shift+G when a command has it
{
  const b = (primary: string, secondary = "", more: object = {}) => ({ primary, secondary, preferRight: false, ...more }), shiftG = (): KeyboardEvent => key("G", row, { shiftKey: true });
  __eq(matchBinding(shiftG(), b("G")), true, "nothing on Shift+G: G ignores Shift, as before");
  setBindingsSource(() => [b("G"), undefined, b("Shift+G"), b("&")]);
  __eq([matchBinding(shiftG(), b("G")), matchBinding(shiftG(), b("Shift+G")), matchBinding(key("g", row), b("G")), matchBinding(key("H", row, { shiftKey: true }), b("H")), matchBinding(key("&", row, { shiftKey: true }), b("&"))], [false, true, true, true, true], "only that key, only with Shift");
  setBindingsSource(() => [b("G"), b("Mod+K", "Shift+G")]);
  __eq(matchBinding(shiftG(), b("G")), true, "a second key that isn't in use takes nothing");
  setBindingsSource(() => [b("G"), b("Mod+K", "Shift+G", { useBoth: true })]);
  __eq(matchBinding(shiftG(), b("G")), false, "one that is in use does");
  setBindingsSource(() => []);
}

// --- M4
type B = { primary: string; secondary: string; preferRight: boolean; useBoth: boolean };
const meta = [
  { id: "toggleComplete", defaultPrimary: "Mod+Enter", defaultSecondary: "X", defaultUseBoth: true },
  { id: "openEditor", defaultPrimary: "Mod+Shift+E" }, { id: "edit", defaultPrimary: "E" }, { id: "previewHome", defaultPrimary: "Alt+Shift+Space" },
] as unknown as Parameters<typeof mergeBindings>[0];
const one = (primary: string, secondary = "", useBoth = false): B => ({ primary, secondary, preferRight: false, useBoth });
const defs = (): Parameters<typeof mergeBindings>[1] => ({ toggleComplete: one("Mod+Enter", "X", true), openEditor: one("Mod+Shift+E"), edit: one("E"), previewHome: one("Alt+Shift+Space") }) as unknown as Parameters<typeof mergeBindings>[1];
const load = (data: Record<string, unknown>): Record<string, B> => { moveStaleOpenEditor(data); return mergeBindings(meta, defs(), data.bindings, data.shortcuts) as unknown as Record<string, B>; };
{
  const saved = { ...defs(), toggleComplete: one("Mod+Enter"), openEditor: one("E"), edit: one("J") };
  const got = load({ bindings: saved });
  __eq(got, saved, "keys chosen here are the same after a restart");
  __eq(load({ bindings: JSON.parse(JSON.stringify(got)), shortcuts: { openEditor: "E" } }), saved, "and after another one");
}
{
  const got = load({ bindings: { toggleComplete: one("Mod+Enter"), openEditor: one("E") } });
  __eq([got.toggleComplete, got.openEditor.primary, got.edit.primary], [one("Mod+Enter", "X", true), "Mod+Shift+E", "E"], "keys saved by an old build are still upgraded");
}
__eq(load({ bindings: { edit: "Q" } }).edit, one("Q"), "a bare string still counts");

// --- M6
const remap = (p: string): string => (p === "A" ? "B" : p.startsWith("A/") ? `B${p.slice(1)}` : p);
__eq([remapKeys({ A: 1, B: 2, C: 3 }, remap), remapKeys({ B: 2, A: 1 }, remap)], [{ B: 1, C: 3 }, { B: 1 }], "the renamed folder's entry beats a leftover, in either order");
__eq([remapKeys({ "A/x": 1, AB: 2 }, remap), remapKeys({ B: 1 }, remap)], [{ "B/x": 1, AB: 2 }, { B: 1 }], "subfolders follow, look-alikes don't, twice is harmless");
// --- 0.653.59 (review (q) r2 M4): keys of a command only a newer version knows
__eq(load({ bindings: { ...defs(), newerThing: one("Mod+J"), junk: 5 } as unknown as Record<string, unknown> }).newerThing, one("Mod+J"), "stay");
__eq("junk" in load({ bindings: { ...defs(), junk: 5 } as unknown as Record<string, unknown> }), false, "what isn't a key doesn't");
