/** The bars of buttons on phones, all of them the user's to change:
 *   - the one inside the text box (0.725.0, `settings.phoneBarButtons`), and
 *   - the one above it (0.726.0): one of `settings.phoneBars`, swapped from the
 *     bars menu.
 *
 *  A button here owns no behaviour. `phone:` ids and the stateful `format:` ones
 *  tap the matching folded button (src/phone-fold.ts), the simple `format:` ones
 *  run the formatting toolbar's own action (so they work with that toolbar off),
 *  the keyboard lock is the view's, and `cmd:` ids run an Obsidian command. A few items are more than a button
 *  (the folder / destination button, the breadcrumb, Send): the view hands those
 *  in as widgets.
 *
 *  With more buttons, a bar tightens step by step (fitPhoneBar); what still
 *  doesn't fit goes in its ⋯ menu. */
import { Menu } from "obsidian";
import { TOOLBAR_BUILTINS, resolveToolbarButtons, type ToolbarButtonConfig } from "./formatting-toolbar";
import { PHONE_BARS_DEFAULT, type NoteActionDef, type PhoneBarDef } from "./note-actions";
import { addFoldedItem, addFoldedItems, foldedState, tapContext, tapFolded, type TapContext } from "./phone-fold";
import { setIconSafe } from "./view-helpers";

const GROUP = "Text box (phones)" as const;
const def = (id: string, label: string, icon: string): NoteActionDef => ({ id, label, icon, group: GROUP });

/** Everything that can be put on a bar, besides `cmd:<obsidian id>`. The ids are
 *  saved in the settings, so never rename one. (Defaults: note-actions.ts.) */
const OWN_ITEMS: readonly NoteActionDef[] = [
  def("phone:where", "Folder / destination", "folder"),
  def("phone:path", "Breadcrumbs", "chevrons-right"),
  def("phone:bars", "Bars menu", "arrow-left-right"),
  def("phone:send", "Send", "arrow-up"),
  def("phone:newLine", "New line", "wrap-text"),
  def("phone:attach", "Attach files", "paperclip"),
  def("phone:fullEditor", "Open in the full editor", "maximize"),
  def("phone:destination", "Set destination", "map-pin"),
  def("phone:split", "Split into notes", "list-end"),
  def("phone:enterSends", "Enter sends the note", "corner-down-left"),
  def("phone:similar", "Similar-note hints", "radar"),
  def("phone:back", "Back", "arrow-left"),
  def("phone:forward", "Forward", "arrow-right"),
  def("phone:select", "Select notes", "square"),
  def("phone:actions", "Actions (⚡)", "zap"),
  def("phone:levels", "Jump to a level", "route"),
  def("phone:command", "Command button", "terminal"),
  def("phone:folder", "Switch folder", "folder"),
  def("phone:search", "Search", "search"),
  def("phone:searchScope", "Search scope", "globe"),
  def("phone:launchView", "Launch view", "layout-grid"),
  def("phone:openLink", "Open a Stashpad link", "link"),
  def("phone:filters", "Filters & view options", "sliders-horizontal"),
  def("phone:compact", "Compact mode", "rows-2"),
];
/** Where a bar is: in the text box, or above it. */
export type PhoneBarPlace = "text" | "row";
const ONLY_IN: Record<string, PhoneBarPlace> = { "phone:where": "text", "phone:send": "text", "phone:path": "row" };
/** Stands for every snippet that has a toolbar button. */
const SNIPPETS = "format:snippets";
/** Its own switch on phones (0.732.0), whatever the formatting toolbar has. */
const KEYBOARD_LOCK = "format:keyboardLock";

let byId: Map<string, NoteActionDef> | null = null;
/** Made on first use: the formatting toolbar and the settings import each other's
 *  modules, so its list may not exist yet while this file loads. */
const items = (): Map<string, NoteActionDef> => byId ??= new Map([
  ...OWN_ITEMS,
  ...TOOLBAR_BUILTINS.map((d) => def(`format:${d.id}`, d.title, d.icon)),
  def(SNIPPETS, "Snippet buttons", "notebook-text"),
].map((d) => [d.id, d]));
export const phoneBarItems = (place?: PhoneBarPlace): NoteActionDef[] =>
  [...items().values()].filter((d) => !place || (ONLY_IN[d.id] ?? place) === place);
export const phoneBarItem = (id: string): NoteActionDef | undefined => items().get(id);

/** The saved bars, made safe to use. Nothing usable = the defaults. */
export function cleanPhoneBars(v: unknown): PhoneBarDef[] {
  const out: PhoneBarDef[] = [];
  for (const b of Array.isArray(v) ? v as unknown[] : []) {
    if (!b || typeof b !== "object") continue;
    const { id, name, icon, buttons } = b as Record<string, unknown>;
    if (typeof id !== "string" || !id || out.some((o) => o.id === id)) continue;
    out.push({
      id,
      name: typeof name === "string" && name.trim() ? name : "Bar",
      icon: typeof icon === "string" && icon ? icon : "panel-bottom",
      buttons: Array.isArray(buttons) ? (buttons as unknown[]).filter((x): x is string => typeof x === "string") : [],
    });
  }
  return out.length ? out : defaultPhoneBars();
}
export const defaultPhoneBars = (): PhoneBarDef[] => PHONE_BARS_DEFAULT.map((b) => ({ ...b, buttons: [...b.buttons] }));

/** A `format:` button with an action of its own; the others are switches that
 *  live on the formatting toolbar and need it. */
const simpleFormat = (id: string): (typeof TOOLBAR_BUILTINS)[number] | undefined =>
  TOOLBAR_BUILTINS.find((d) => `format:${d.id}` === id && (!!d.run || !!d.menu));

/** The settings a chosen button depends on. */
export interface PhoneBarSettings {
  toolbarButtons?: ToolbarButtonConfig[];
  showComposerToolbar: boolean;
  spoilerMarkup: boolean;
  duplicateHints: boolean;
  composerActionCommand: string;
}
const onToolbar = (id: string, s: PhoneBarSettings) => resolveToolbarButtons(s.toolbarButtons).find((r) => `format:${r.def.id}` === id);
/** Its icon, with the one picked for it on the formatting toolbar. */
export const phoneBarIcon = (id: string, s: PhoneBarSettings): string => onToolbar(id, s)?.icon ?? phoneBarItem(id)?.icon ?? "terminal";
/** Which setting keeps a chosen button off its bar, or null. */
export function phoneBarBlocked(id: string, s: PhoneBarSettings): string | null {
  if (id === "phone:similar" && !s.duplicateHints) return "only shows while similar-note hints are on";
  if (id === "phone:command" && !s.composerActionCommand) return "only shows while the command button has a command";
  if (id === "format:spoiler" && !s.spoilerMarkup) return "only shows while spoilers are on";
  if (id === SNIPPETS) return s.showComposerToolbar ? null : "only shows while the formatting toolbar is on";
  if (!id.startsWith("format:") || id === KEYBOARD_LOCK || !phoneBarItem(id) || simpleFormat(id)) return null;
  const r = onToolbar(id, s);
  return !s.showComposerToolbar || !r || r.hidden || r.platform === "desktop" ? "only shows while it's on the formatting toolbar" : null;
}

/** How a bar is drawn: px per button, px between them, whether the folder button
 *  still shows its name. */
export interface PhoneBarStep { btn: number; gap: number; name: boolean }
export interface PhoneBarFit extends PhoneBarStep {
  /** How many of the buttons that may move to the ⋯ menu are on the bar. */
  shown: number;
}
const STEPS: readonly PhoneBarStep[] = [
  { btn: 32, gap: 10, name: true },
  { btn: 32, gap: 6, name: true },
  { btn: 28, gap: 6, name: true },
  { btn: 28, gap: 6, name: false },
];
/** The loosest step at which `count` buttons fit in `width` beside the `fixed`
 *  items (their widths at a step). If none does: the tightest, with a ⋯ button in
 *  place of what doesn't fit. `menu`: the ⋯ button is there anyway. `maxGap`:
 *  the most px between buttons. */
export function fitPhoneBar(width: number, count: number, fixed: (s: PhoneBarStep) => number[], menu = false, maxGap = Infinity): PhoneBarFit {
  const need = (s: PhoneBarStep, n: number, more: boolean): number => {
    const all = [...fixed(s), ...Array<number>(n + (more ? 1 : 0)).fill(s.btn)];
    return all.reduce((a, b) => a + b, 0) + s.gap * Math.max(0, all.length - 1);
  };
  for (const s of STEPS) if (s.gap <= maxGap && need(s, count, menu) <= width) return { ...s, shown: count };
  const last = STEPS[STEPS.length - 1];
  let shown = Math.max(0, count - 1);
  while (shown > 0 && need(last, shown, true) > width) shown--;
  return { ...last, shown };
}

/** An item that is more than a button. */
export interface PhoneBarWidget {
  el: HTMLElement;
  /** The least it takes at a step. */
  width: (s: PhoneBarStep) => number;
  /** For one that also shows at times when it isn't on the bar. */
  shown?: () => boolean;
}
export interface PhoneBarOpts {
  ids: readonly string[];
  widgets?: Record<string, PhoneBarWidget>;
  /** Where the folded buttons are. */
  root: HTMLElement;
  /** Holds the switches whose on/off state the bar shows. */
  watch: readonly (HTMLElement | null | undefined)[];
  input: () => HTMLTextAreaElement | null;
  settings: () => PhoneBarSettings;
  /** Null: no such command (its plugin is off, or hasn't loaded yet). */
  command: (commandId: string) => { name: string; icon: string } | null;
  runCommand: (commandId: string) => void;
  snippetIds: () => string[];
  newLine: () => void;
  keyboardLock: { active: () => boolean; toggle: () => void };
  /** Fills the bars menu. */
  bars: { fill: (menu: Menu) => void };
  /** Always have the ⋯ button, with every folded button in its menu.
   *  `barsToo`: the bars menu is in there, as no button opens it. */
  everything?: { barsToo: () => boolean };
  onFit?: (fit: PhoneBarFit) => void;
  /** The most px between buttons. */
  maxGap?: number;
}
export interface PhoneBar {
  /** Repaint before the next frame. */
  refresh: () => void;
  stop: () => void;
}

interface Look { label: string; icon: string; pressed?: boolean; active?: boolean; disabled?: boolean }

export function buildPhoneBar(bar: HTMLElement, opts: PhoneBarOpts): PhoneBar {
  /** How a button looks now; null when it has nothing to do here. */
  const look = (id: string): Look | null => {
    if (id.startsWith("cmd:")) {
      const c = opts.command(id.slice(4));
      return c && { label: c.name, icon: c.icon };
    }
    const d = phoneBarItem(id);
    if (d && phoneBarBlocked(id, opts.settings())) return null;
    if (d && (id === "phone:newLine" || id === "phone:bars" || simpleFormat(id))) return { label: d.label, icon: phoneBarIcon(id, opts.settings()) };
    if (d && id === KEYBOARD_LOCK) {
      const on = opts.keyboardLock.active();
      return { label: d.label, icon: phoneBarIcon(id, opts.settings()), pressed: on, active: on };
    }
    return foldedState(opts.root, id);
  };
  const tap = (id: string, ctx: TapContext): void => {
    if (id.startsWith("cmd:")) { opts.runCommand(id.slice(4)); return; }
    if (id === "phone:newLine") { opts.newLine(); return; }
    if (id === KEYBOARD_LOCK) { opts.keyboardLock.toggle(); return; }
    if (id === "phone:bars") {
      const menu = new Menu();
      opts.bars.fill(menu);
      menu.showAtMouseEvent(ctx.e);
      return;
    }
    const fmt = simpleFormat(id);
    if (!fmt) { tapFolded(opts.root, id, ctx); return; }
    if (fmt.menu) { fmt.menu(ctx.e, opts.input); return; }
    const ta = opts.input();
    if (ta) fmt.run?.(ta);
  };
  const make = (cls: string, onTap: (ctx: TapContext) => void): HTMLElement => {
    const btn = bar.createEl("button", { cls: `stashpad-phone-bar-btn ${cls}` });
    btn.setAttr("data-ignore-swipe", "true");
    btn.onmousedown = (e) => e.preventDefault(); // keep the text box focused
    btn.onclick = (e) => { e.preventDefault(); onTap(tapContext(btn, e, opts.input)); };
    return btn;
  };

  const widgets = opts.widgets ?? {};
  const chosen = [...new Set(opts.ids.flatMap((id) => id === SNIPPETS ? opts.snippetIds() : [id]))];
  const btns: { id: string; el: HTMLElement; drawn: string }[] = [];
  for (const [id, w] of Object.entries(widgets)) if (!chosen.includes(id)) bar.appendChild(w.el);
  for (const id of chosen) {
    if (Object.prototype.hasOwnProperty.call(widgets, id)) bar.appendChild(widgets[id].el);
    else if (!ONLY_IN[id]) btns.push({ id, el: make("", (ctx) => tap(id, ctx)), drawn: "" });
  }
  let onBar: string[] = [], overflow: string[] = [];
  const more = make("is-more", (ctx) => {
    const menu = new Menu();
    for (const id of overflow) {
      const l = look(id);
      if (!l || addFoldedItem(menu, opts.root, id, ctx)) continue;
      menu.addItem((it) => {
        it.setTitle(l.label).setIcon(l.icon).onClick(() => tap(id, ctx));
        if (l.active) it.setChecked(true);
      });
    }
    if (opts.everything) {
      if (overflow.length) menu.addSeparator();
      addFoldedItems(menu, opts.root, ctx, { listed: overflow, onBar });
      if (opts.everything.barsToo()) {
        menu.addSeparator();
        opts.bars.fill(menu);
      }
    }
    menu.showAtMouseEvent(ctx.e);
  });
  setIconSafe(more, "ellipsis", "⋯");
  more.title = opts.everything ? "More" : "More buttons";
  more.setAttr("aria-label", more.title);

  // Everything below writes only what changed: the observers see these writes.
  const paint = (): void => {
    const cs = getComputedStyle(bar);
    const width = bar.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    if (!(width > 0)) return; // not on screen (tablet layout, tiny mode)
    const fixed: ((s: PhoneBarStep) => number)[] = [];
    for (const [id, w] of Object.entries(widgets)) {
      const on = chosen.includes(id) || !!w.shown?.();
      w.el.toggleClass("is-out", !on);
      if (on) fixed.push(w.width);
    }
    const usable: string[] = [], on = new Set<string>();
    for (const b of btns) {
      const l = look(b.id);
      b.el.toggleClass("is-out", !l);
      if (!l) continue;
      if (b.id === "phone:bars") fixed.push((s) => s.btn); else usable.push(b.id);
      if (l.active) on.add(b.id);
      const drawn = JSON.stringify(l);
      if (drawn === b.drawn) continue;
      b.drawn = drawn;
      setIconSafe(b.el, l.icon, "•");
      b.el.title = l.label;
      b.el.setAttr("aria-label", l.label);
      if (l.pressed !== undefined) b.el.setAttr("aria-pressed", String(l.pressed));
      b.el.toggleClass("is-active", !!l.active);
      b.el.toggleClass("is-disabled", !!l.disabled);
    }
    const fit = fitPhoneBar(width, usable.length, (s) => fixed.map((w) => w(s)), !!opts.everything, opts.maxGap);
    onBar = usable.slice(0, fit.shown);
    overflow = usable.slice(fit.shown);
    for (const b of btns) if (overflow.includes(b.id)) b.el.addClass("is-out");
    more.toggleClass("is-out", !overflow.length && !opts.everything);
    // Something in there is on, like a filter.
    more.toggleClass("is-active", overflow.some((id) => on.has(id)));
    bar.toggleClass("is-empty", !fixed.length && !usable.length && !opts.everything);
    bar.toggleClass("is-icon-only", !fit.name);
    bar.setCssProps({ "--sp-bar-btn": `${fit.btn}px`, "--sp-bar-gap": `${fit.gap}px` });
    opts.onFit?.(fit);
  };

  const win = bar.ownerDocument.defaultView ?? window;
  let frame = 0;
  const refresh = (): void => {
    if (!frame) frame = win.requestAnimationFrame(() => { frame = 0; if (bar.isConnected) paint(); });
  };
  const size = new ResizeObserver(refresh);
  size.observe(bar);
  for (const w of Object.values(widgets)) size.observe(w.el);
  // Every switch repaints its own button's class or title, or is built anew.
  const state = new MutationObserver((seen) => {
    if (seen.some((m) => !(m.target.instanceOf(Element) && m.target.closest(".stashpad-phone-bar")))) refresh();
  });
  for (const el of opts.watch) if (el) state.observe(el, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "title"] });
  refresh();
  return {
    refresh,
    stop: () => { size.disconnect(); state.disconnect(); if (frame) win.cancelAnimationFrame(frame); frame = 0; },
  };
}
