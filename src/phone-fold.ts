/** 0.724.0: on phones Stashpad has ONE bar of buttons above the text box
 *  (src/phone-bar.ts). The breadcrumb, the list toolbar, the formatting toolbar
 *  and the composer's own button row fold away behind it.
 *
 *  Every row still builds ALL its buttons, everywhere. `foldOnPhone` tags them
 *  and says how they read; a bar taps the ones chosen for it, and its ⋯ menu is
 *  made from the tagged buttons found in the view at the moment it opens. So a button's behaviour lives in one place, and a row
 *  that redraws part of itself needs no bookkeeping here.
 *
 *  WHAT is hidden is CSS alone (styles.css, "Phone: one row of buttons"), keyed
 *  on Obsidian's own `body.is-phone`. Tablets keep their full rows, and a
 *  foldable that flips between the phone and tablet layouts switches with no
 *  redraw. */
import { Menu } from "obsidian";

const FOLDED_CLS = "stashpad-phone-folded";
const KEEP_CLS = "stashpad-phone-keep";

/** Where an item sits in the menu, top to bottom: getting around, adding to the
 *  note, its formatting (a submenu), how it is sent, finding, and the list. */
export type FoldGroup = "nav" | "add" | "format" | "send" | "find" | "list";
const GROUPS: readonly FoldGroup[] = ["nav", "add", "format", "send", "find", "list"];

export interface FoldChoice {
  label: string;
  icon: string;
  checked: boolean;
  run: () => void;
}

export interface FoldSpec {
  /** Set when the button can be put on a bar (src/phone-bar.ts). */
  id?: string;
  group: FoldGroup;
  /** Menu text + icon, read each time the menu opens. */
  label: () => string;
  icon: () => string;
  /** Ticked in the menu when it returns true. */
  checked?: () => boolean;
  /** Stay on screen while the button is `.is-active`. For things that change
   *  what you see or where the next note goes, so they are never on unnoticed. */
  keepWhenOn?: boolean;
  /** Listed as a submenu of choices instead of a single action. */
  choices?: () => FoldChoice[];
  /** Default: click the folded button, then give the text box its focus back.
   *  Needed when the action opens something of its own: use the ⋯ button
   *  (`more`) or the tap on it (`e`) to place it, as the folded button has no
   *  position. `typing` = the text box had focus. */
  run?: (ctx: { more: HTMLElement; e: MouseEvent; typing: boolean }) => void;
}

const specs = new WeakMap<HTMLElement, FoldSpec>();

/** Tag `btn` as one that folds into the ⋯ menu on phones. */
export function foldOnPhone(btn: HTMLElement, spec: FoldSpec): void {
  btn.addClass(FOLDED_CLS);
  if (spec.keepWhenOn) btn.addClass(KEEP_CLS);
  specs.set(btn, spec);
}

/** One tap on something that stands in for folded buttons. */
export interface TapContext {
  more: HTMLElement;
  e: MouseEvent;
  typing: boolean;
  /** Give the text box its focus back if it had it, so the keyboard returns. */
  refocus: () => void;
}
export function tapContext(more: HTMLElement, e: MouseEvent, getInput: () => HTMLTextAreaElement | null): TapContext {
  const input = getInput();
  const typing = !!input && input.ownerDocument.activeElement === input;
  return { more, e, typing, refocus: () => { if (typing) getInput()?.focus(); } };
}

function runSpec(btn: HTMLElement, spec: FoldSpec, ctx: TapContext): void {
  if (spec.run) { spec.run(ctx); return; }
  btn.click();
  ctx.refocus();
}
function addChoices(menu: Menu, spec: FoldSpec, ctx: TapContext): void {
  for (const c of spec.choices?.() ?? []) {
    menu.addItem((s) => s.setTitle(c.label).setIcon(c.icon).setChecked(c.checked).onClick(() => { c.run(); ctx.refocus(); }));
  }
}
function addButton(menu: Menu, btn: HTMLElement, spec: FoldSpec, ctx: TapContext): void {
  menu.addItem((it) => {
    it.setTitle(spec.label()).setIcon(spec.icon()).setDisabled(btn.hasClass("is-disabled"));
    if (spec.checked?.()) it.setChecked(true);
    if (spec.choices) addChoices(submenuOf(it), spec, ctx);
    else it.onClick(() => runSpec(btn, spec, ctx));
  });
}

function findFolded(root: HTMLElement, id: string): { btn: HTMLElement; spec: FoldSpec } | null {
  for (const btn of Array.from(root.querySelectorAll<HTMLElement>(`.${FOLDED_CLS}`))) {
    const spec = specs.get(btn);
    if (spec?.id === id) return { btn, spec };
  }
  return null;
}
/** How the folded button `id` reads now; null when the view has none. `pressed` is
 *  for on/off switches only; `active` = lit, as the button itself would be. */
export function foldedState(root: HTMLElement, id: string): { label: string; icon: string; pressed?: boolean; active: boolean; disabled: boolean } | null {
  const f = findFolded(root, id);
  if (!f) return null;
  const pressed = f.spec.checked?.();
  return { label: f.spec.label(), icon: f.spec.icon(), pressed, active: pressed ?? f.btn.hasClass("is-active"), disabled: f.btn.hasClass("is-disabled") };
}
/** Do what tapping the folded button `id` does (its choices open as a menu). */
export function tapFolded(root: HTMLElement, id: string, ctx: TapContext): void {
  const f = findFolded(root, id);
  if (!f || f.btn.hasClass("is-disabled")) return;
  if (!f.spec.choices) { runSpec(f.btn, f.spec, ctx); return; }
  const menu = new Menu();
  addChoices(menu, f.spec, ctx);
  menu.showAtMouseEvent(ctx.e);
}
/** Add the folded button `id` to `menu`. False when the view has none. */
export function addFoldedItem(menu: Menu, root: HTMLElement, id: string, ctx: TapContext): boolean {
  const f = findFolded(root, id);
  if (f) addButton(menu, f.btn, f.spec, ctx);
  return !!f;
}

/** Add every folded button in `root` to `menu`, grouped. Not the ones `listed`
 *  already, nor the "nav" ones that are `onBar`: those are what a bar is for, and
 *  are here only so that taking one off its bar doesn't lose it. */
export function addFoldedItems(menu: Menu, root: HTMLElement, ctx: TapContext, not: { listed: readonly string[]; onBar: readonly string[] }): void {
  const byGroup = new Map<FoldGroup, [HTMLElement, FoldSpec][]>();
  for (const btn of Array.from(root.querySelectorAll<HTMLElement>(`.${FOLDED_CLS}`))) {
    const spec = specs.get(btn);
    if (!spec) continue;
    const { id, group } = spec;
    if (id && (not.listed.includes(id) || (group === "nav" && not.onBar.includes(id)))) continue;
    byGroup.set(spec.group, [...(byGroup.get(spec.group) ?? []), [btn, spec]]);
  }
  let first = true;
  for (const group of GROUPS) {
    const btns = byGroup.get(group);
    if (!btns) continue;
    if (group === "format") {
      menu.addItem((it) => {
        it.setTitle("Formatting").setIcon("type");
        const sub = submenuOf(it);
        for (const [btn, spec] of btns) addButton(sub, btn, spec, ctx);
      });
    } else {
      if (!first && group !== "add") menu.addSeparator();
      for (const [btn, spec] of btns) addButton(menu, btn, spec, ctx);
    }
    first = false;
  }
}

function submenuOf(item: unknown): Menu {
  return (item as { setSubmenu: () => Menu }).setSubmenu();
}
