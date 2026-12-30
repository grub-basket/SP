// 0.725.0 / 0.726.0: the phone bars: what fits, the saved bars and the ids.
import { PHONE_BAR_DEFAULT, PHONE_BARS_DEFAULT } from "../../src/note-actions";
import { cleanPhoneBars, fitPhoneBar, phoneBarBlocked, phoneBarIcon, phoneBarItem, phoneBarItems, type PhoneBarStep } from "../../src/phone-bar";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

/** The text box's fixed items: folder button, arrow, Send. */
const where = (s: PhoneBarStep): number => (s.name ? 84 : 32);
const FIXED: Record<string, (s: PhoneBarStep) => number[]> = {
  all: (s) => [where(s), s.btn, s.btn],
  none: () => [],
  send: (s) => [s.btn],
};
/** What a fit really takes, gaps and ⋯ included. */
const used = (count: number, f: ReturnType<typeof fitPhoneBar>, fixed: (s: PhoneBarStep) => number[], menu: boolean): number => {
  const w = [...fixed(f), ...Array<number>(f.shown + (menu || f.shown < count ? 1 : 0)).fill(f.btn)];
  return w.reduce((a, b) => a + b, 0) + f.gap * Math.max(0, w.length - 1);
};
__eq(fitPhoneBar(290, 2, FIXED.all), { btn: 32, gap: 10, name: true, shown: 2 }, "the default five sit at full size on the narrowest phone");
for (const [name, fixed] of Object.entries(FIXED)) for (const menu of [false, true]) for (const w of [180, 244, 290, 363, 440, 800]) {
  let was = fitPhoneBar(w, 0, fixed, menu);
  for (let n = 0; n <= 30; n++) {
    const f = fitPhoneBar(w, n, fixed, menu);
    __eq([used(n, f, fixed, menu) <= w, f.shown <= n], [true, true], `${name}/${menu}: ${n} buttons stay inside ${w}px`);
    __eq([f.btn <= was.btn, f.gap <= was.gap, was.name || !f.name], [true, true, true], `${name}/${menu}, ${w}px: one more button never loosens the bar`);
    was = f;
  }
}
__eq(fitPhoneBar(290, 2, FIXED.all, false, 6), { btn: 32, gap: 6, name: true, shown: 2 }, "a bar with a tighter limit starts there");
__eq(fitPhoneBar(60, 5, FIXED.all).shown, 0, "no room at all: everything in the menu");

__eq(new Set(phoneBarItems().map((d) => d.id)).size, phoneBarItems().length, "ids are unique");
__eq(PHONE_BAR_DEFAULT.every((id) => !!phoneBarItem(id)), true, "the defaults exist");
const on = { showComposerToolbar: true, spoilerMarkup: true, duplicateHints: true, composerActionCommand: "x" };
const blocked = (id: string, s: Partial<Parameters<typeof phoneBarBlocked>[1]> = {}): boolean => !!phoneBarBlocked(id, { ...on, ...s });
__eq(phoneBarItems().filter((d) => blocked(d.id)).length, 0, "nothing is kept off with everything on");
__eq([blocked("format:bold", { showComposerToolbar: false }), blocked("format:drafts", { showComposerToolbar: false }), blocked("format:drafts", { toolbarButtons: [{ id: "drafts", hidden: true }] })],
  [false, true, true], "switches need the formatting toolbar, Bold doesn't");
__eq([blocked("format:spoiler", { spoilerMarkup: false }), blocked("phone:similar", { duplicateHints: false }), blocked("cmd:x")], [true, true, false], "spoilers and hints follow their settings");
__eq([phoneBarIcon("format:bold", { ...on, toolbarButtons: [{ id: "bold", icon: "star" }] }), phoneBarIcon("format:bold", on), phoneBarIcon("phone:attach", on)],
  ["star", "bold", "paperclip"], "a custom toolbar icon is used on the bar too");
__eq(blocked("format:keyboardLock", { showComposerToolbar: false, toolbarButtons: [{ id: "keyboardLock", hidden: true }] }), false, "the keyboard lock doesn't need the formatting toolbar");
__eq(PHONE_BARS_DEFAULT.some((b) => b.buttons.includes("format:keyboardLock")), false, "it starts in the bars menu, on no bar");
__eq(blocked("phone:command", { composerActionCommand: "" }), true, "the command button needs a command");

__eq(PHONE_BARS_DEFAULT.every((b) => b.buttons.every((id) => phoneBarItems("row").some((d) => d.id === id)) && new Set(b.buttons).size === b.buttons.length), true, "the bars it comes with hold only things that can go there, once");
__eq(PHONE_BAR_DEFAULT.every((id) => phoneBarItems("text").some((d) => d.id === id)), true, "and so does the text box");
__eq([phoneBarItems("row").some((d) => d.id === "phone:send"), phoneBarItems("text").some((d) => d.id === "phone:path")], [false, false], "Send stays in the text box, the breadcrumb above it");
const first = cleanPhoneBars(undefined);
first[0].buttons.push("x"); first[0].name = "changed";
for (const bad of [undefined, null, {}, [], "x", [null, 3, { name: "no id" }]]) __eq(cleanPhoneBars(bad), PHONE_BARS_DEFAULT, "nothing usable saved: the defaults, untouched by edits to an earlier copy");
__eq(cleanPhoneBars([{ id: "a", name: " ", buttons: ["phone:back", 4] }, { id: "a", name: "twin" }, { id: "b", name: "B", icon: "x", buttons: [] }]),
  [{ id: "a", name: "Bar", icon: "panel-bottom", buttons: ["phone:back"] }, { id: "b", name: "B", icon: "x", buttons: [] }], "a damaged bar is mended, a repeated id dropped, an empty bar kept");
