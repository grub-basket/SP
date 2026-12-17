/* 0.680.0 (RL-13): the `#` popup's "Add as new tag" row. */
(globalThis as any).window ??= globalThis;
import { ComposerAutocomplete } from "../../src/composer-autocomplete";
import { newTagFor } from "../../src/suggest-match";

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const tags = ["#homework", "#Work", "#a/b"];
__eq(["home", "a", "a/c", "2024x"].map((q) => newTagFor(q, tags)), ["#home", "#a", "#a/c", "#2024x"], "offered");
__eq(["", "work", "HOMEWORK", "1", "a/", "/a", "a//b"].map((q) => newTagFor(q, tags)), Array(7).fill(null), "exists, a number, or unfinished: not offered");

let known: Record<string, number> = { "#homework": 5, "#work": 3 };
const popup = (): any => {
  const app: any = { metadataCache: { getTags: () => known }, vault: { getFiles: () => [], getConfig: () => undefined } };
  const ta: any = { value: "", selectionStart: 0, selectionEnd: 0, ownerDocument: null, focus() { /* none */ }, dispatchEvent: () => true,
    setSelectionRange(a: number, b: number) { this.selectionStart = a; this.selectionEnd = b; } };
  const p: any = new ComposerAutocomplete(app, ta);
  for (const m of ["renderPopup", "pushScope", "popScope", "position", "refreshActive"]) p[m] = () => undefined;
  p.type = (text: string): void => { ta.value = text; ta.setSelectionRange(text.length, text.length); const st = p.detectTrigger(); if (st) p.openFor(st); else p.close(); };
  p.press = (key: string): string => {
    let handled = false;
    p.onKeyDown({ key, isComposing: false, keyCode: 0, preventDefault: () => { handled = true; }, stopPropagation() { /* none */ }, stopImmediatePropagation() { /* none */ } });
    return `${ta.value}${handled ? "" : "<typed>"}`;
  };
  p.rows = (): string[] => p.items.map((i: any, n: number) => `${n === p.activeIdx ? ">" : ""}${i.label}${i.subtitle ? "+" : ""}`);
  return p;
};
const after = (text: string, ...keys: string[]): string => { const p = popup(); p.type(text); let out = ""; for (const k of keys) out = p.press(k); return out; };
{
  const p = popup(); p.type("#home");
  __eq(p.rows(), ["#home+", ">#homework"], "the typed tag on top, the match still highlighted");
  p.type("#homework"); __eq(p.rows(), [">#homework"], "no row for a tag that exists");
  p.type("#zzz"); __eq(p.rows(), [">#zzz+", "#homework", "#work"], "nothing matches: the new tag is highlighted");
  p.type("#12"); __eq(p.rows(), [">#homework", "#work"], "a number");
  p.type("#"); __eq(p.rows(), [">#homework", "#work"], "nothing typed yet");
}
__eq([after("#home", " "), after("#home", "Enter"), after("#home", "Tab")], ["#homework ", "#homework ", "#homework "], "the keys do what they did");
__eq([after("#home", "ArrowUp", "Enter"), after("#home", "ArrowUp", " "), after("x #home", "ArrowUp", "Tab")], ["#home ", "#home ", "x #home "], "one arrow up keeps the typed tag");
__eq([after("#zzz", "Enter"), after("#zzz", "Tab"), after("#zzz", " "), after("#12", "Enter")], ["#zzz ", "#zzz ", "#zzz<typed>", "#12"], "a tag nothing matches");
// 0.680.1: the caret inside a tag ("|" marks it).
const inside = (text: string, key: string): [string[], string] => {
  const p = popup(), at = text.indexOf("|"); p.ta.value = text.replace("|", ""); p.ta.setSelectionRange(at, at);
  p.openFor(p.detectTrigger()); const rows = p.rows(); return [rows.slice(0, 1), p.press(key)];
};
__eq([inside("#zza|p more", "Enter"), inside("#zza|p more", "Tab"), inside("#caf|é x", "Enter")],
  [[[">#homework"], "#zzap more"], [[">#homework"], "#zzap more"], [[">#homework"], "#café x"]], "a tag edited in the middle stays whole");
__eq([inside("#zza| more", "Enter"), inside("#zza|, more", "Enter")], [[[">#zza+"], "#zza more"], [[">#zza+"], "#zza , more"]], "at its end the row is there");
{
  const p = popup(); p.type("#hom"); p.close(); known = { ...known, "#home": 1 }; p.type("#home");
  __eq(p.rows(), [">#home", "#homework"], "a tag an existing note got meanwhile isn't new");
}
