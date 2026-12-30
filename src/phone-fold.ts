/** 0.724.0: on phones Stashpad has ONE row of buttons, above the text box. The
 *  breadcrumb, the formatting toolbar and the composer's own button row fold
 *  into the "⋯" menu at the end of that row.
 *
 *  Every row still builds ALL its buttons, everywhere. `foldOnPhone` tags the
 *  ones that fold and says how they read in the menu; `addPhoneMoreButton` adds
 *  the ⋯ button, whose menu is made from the tagged buttons found in the view at
 *  the moment it opens. So a button's behaviour lives in one place, and a row
 *  that redraws part of itself needs no bookkeeping here.
 *
 *  WHAT is hidden is CSS alone (styles.css, "Phone: one row of buttons"), keyed
 *  on Obsidian's own `body.is-phone`. Tablets keep their full rows, and a
 *  foldable that flips between the phone and tablet layouts switches with no
 *  redraw. */
import { Menu } from "obsidian";
import { setIconSafe } from "./view-helpers";

const FOLDED_CLS = "stashpad-phone-folded";
const KEEP_CLS = "stashpad-phone-keep";

/** Where an item sits in the menu, top to bottom: adding to the note, its
 *  formatting (a submenu), how it is sent, finding, and the list. */
export type FoldGroup = "add" | "format" | "send" | "find" | "list";
const GROUPS: readonly FoldGroup[] = ["add", "format", "send", "find", "list"];

export interface FoldChoice {
  label: string;
  icon: string;
  checked: boolean;
  run: () => void;
}

export interface FoldSpec {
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

/** Add the ⋯ button to `parent`. Its menu lists every folded button inside
 *  `root`. `input`: the text box, which gets focus back after a simple switch
 *  if it had it, so the keyboard returns. */
export function addPhoneMoreButton(
  parent: HTMLElement,
  root: HTMLElement,
  opts: { cls: string; label: string; input: () => HTMLTextAreaElement | null },
): HTMLButtonElement {
  const more = parent.createEl("button", { cls: `${opts.cls} stashpad-phone-more`, attr: { "aria-label": opts.label } });
  setIconSafe(more, "ellipsis", "⋯");
  more.title = opts.label;
  more.onmousedown = (e) => e.preventDefault(); // keep the text box focused
  more.onclick = (e) => {
    e.preventDefault();
    const input = opts.input();
    const typing = !!input && input.ownerDocument.activeElement === input;
    const refocus = (): void => { if (typing) opts.input()?.focus(); };

    const byGroup = new Map<FoldGroup, HTMLElement[]>();
    for (const btn of Array.from(root.querySelectorAll<HTMLElement>(`.${FOLDED_CLS}`))) {
      const group = specs.get(btn)?.group;
      if (group) byGroup.set(group, [...(byGroup.get(group) ?? []), btn]);
    }

    const addTo = (menu: Menu, btn: HTMLElement): void => {
      const spec = specs.get(btn);
      if (!spec) return;
      menu.addItem((it) => {
        it.setTitle(spec.label()).setIcon(spec.icon()).setDisabled(btn.hasClass("is-disabled"));
        if (spec.checked?.()) it.setChecked(true);
        if (spec.choices) {
          const sub = submenuOf(it);
          for (const c of spec.choices()) {
            sub.addItem((s) => s.setTitle(c.label).setIcon(c.icon).setChecked(c.checked).onClick(() => { c.run(); refocus(); }));
          }
          return;
        }
        it.onClick(() => {
          if (spec.run) { spec.run({ more, e, typing }); return; }
          btn.click();
          refocus();
        });
      });
    };

    const menu = new Menu();
    for (const group of GROUPS) {
      const btns = byGroup.get(group);
      if (!btns) continue;
      if (group === "format") {
        menu.addItem((it) => {
          it.setTitle("Formatting").setIcon("type");
          const sub = submenuOf(it);
          for (const btn of btns) addTo(sub, btn);
        });
        continue;
      }
      if (group !== "add") menu.addSeparator();
      for (const btn of btns) addTo(menu, btn);
    }
    menu.showAtMouseEvent(e);
  };
  return more;
}

function submenuOf(item: unknown): Menu {
  return (item as { setSubmenu: () => Menu }).setSubmenu();
}
