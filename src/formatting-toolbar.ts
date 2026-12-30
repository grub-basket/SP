import { App, Menu, Platform } from "obsidian";
import { setIconSafe } from "./view-helpers";
import { foldOnPhone } from "./phone-fold";
import { editText } from "./edit-text";
import { blankCode, lineStart } from "./md-text";
import { type Snippet, expandSnippet } from "./snippets";
import { MultiInsert } from "./multi-insert";
import { charBefore, matchesUnless } from "./regex-guard";

/** 0.336.0: the composer/edit-modal formatting toolbar, shared so every textarea
 *  surface gets the same buttons. Buttons wrap the selection (or insert at the
 *  caret) in the same Markdown markers MarkdownInput's autopair produces.
 *
 *  The textarea is resolved LAZILY via `getTa` — a host may render the bar before
 *  it creates its textarea (the composer does), and a click always acts on the
 *  live one. */

/** Wrap the textarea selection in `before`/`after` (symmetric by default). No
 *  selection → insert the pair and drop the caret between them (so `[[`/`#`
 *  autocomplete or plain typing continues inside). Fires `input`. */
export function wrapSelection(ta: HTMLTextAreaElement, before: string, after: string = before): void {
  const s = ta.selectionStart ?? ta.value.length;
  const e = ta.selectionEnd ?? s;
  const val = ta.value;
  const sel = val.slice(s, e);
  editText(ta, s, e, before + sel + after, s + before.length, e + before.length);
  ta.focus();
}

/** 0.338.0: insert a Markdown web hyperlink `[text](url)`. With a selection, that
 *  becomes the link TEXT and the caret lands in the `url`; with none, a `[](url)`
 *  is inserted with the caret in the text slot. */
export function insertWebLink(ta: HTMLTextAreaElement): void {
  const s = ta.selectionStart ?? ta.value.length;
  const e = ta.selectionEnd ?? s;
  const val = ta.value;
  const sel = val.slice(s, e);
  if (sel) {
    const urlStart = s + sel.length + 3; // after "[sel]("
    editText(ta, s, e, `[${sel}](url)`, urlStart, urlStart + 3); // select "url"
  } else editText(ta, s, e, `[](url)`, s + 1); // caret between the []
  ta.focus();
}

/** 0.345.0: set the current line's Markdown heading level (1–6), or 0 to clear
 *  back to normal text. Idempotent-toggle: applying the level the line already
 *  has clears it. Strips any existing `#…` prefix first so switching levels
 *  replaces rather than stacks. Fires `input`. */
export function setHeadingLevel(ta: HTMLTextAreaElement, level: number): void {
  const val = ta.value;
  const s = ta.selectionStart ?? val.length;
  const from = lineStart(val, s);
  let lineEnd = val.indexOf("\n", from);
  if (lineEnd === -1) lineEnd = val.length;
  const line = val.slice(from, lineEnd);
  const m = line.match(/^(#{1,6})\s+/);
  const current = m ? m[1].length : 0;
  const bare = m ? line.slice(m[0].length) : line;
  const target = level === current ? 0 : level; // toggle off if unchanged
  const next = target > 0 ? "#".repeat(target) + " " + bare : bare;
  editText(ta, from, lineEnd, next, Math.max(from, s + next.length - line.length));
  ta.focus();
}

/** 0.351.0: insert a fenced ```code block``` around the selection (or drop an
 *  empty fence with the caret on the inner line). Ensures the opening fence
 *  starts on its own line. Fires `input`. */
export function insertCodeBlock(ta: HTMLTextAreaElement): void {
  const s = ta.selectionStart ?? ta.value.length;
  const e = ta.selectionEnd ?? s;
  const val = ta.value;
  const sel = val.slice(s, e);
  const atLineStart = s === 0 || val[s - 1] === "\n";
  const before = (atLineStart ? "" : "\n") + "```\n";
  // Text left on the closing fence's line would keep the block open (0.671.0).
  const after = "\n```" + (e < val.length && val[e] !== "\n" ? "\n" : "");
  editText(ta, s, e, before + sel + after, s + before.length, s + before.length + sel.length);
  ta.focus();
}

/** Toggle a line prefix (e.g. `- [ ] `) on the textarea's current line. */
export function prefixLine(ta: HTMLTextAreaElement, prefix: string): void {
  const val = ta.value;
  const s = ta.selectionStart ?? val.length;
  const from = lineStart(val, s);
  if (val.startsWith(prefix, from)) {
    editText(ta, from, from + prefix.length, "", Math.max(from, s - prefix.length));
  } else editText(ta, from, from, prefix, s + prefix.length);
  ta.focus();
}

/** A detected formatted span in a note's text — the unit the inspector acts on. */
export interface FormatSpan {
  type: string;
  label: string;
  icon: string;
  open: string;
  close: string;
  outerStart: number;
  outerEnd: number;
  inner: string;
}

/** The format vocabulary the inspector understands. `re` matches one, marks
 *  included (null: inline code has its own rule, codeSpans), unless it comes right
 *  after a `notAfter`. Order matters: bold
 *  before italic so `**x**` reads as bold. */
export const FORMAT_KINDS: { type: string; label: string; icon: string; open: string; close: string; re: RegExp | null; notAfter?: string }[] = [
  { type: "bold", label: "Bold", icon: "bold", open: "**", close: "**", re: /\*\*([^*\n]+?)\*\*/g },
  { type: "italic", label: "Italic", icon: "italic", open: "*", close: "*", re: /\*([^*\n]+?)\*(?!\*)/g, notAfter: "*" },
  { type: "highlight", label: "Highlight", icon: "highlighter", open: "==", close: "==", re: /==([^=\n]+?)==/g },
  { type: "spoiler", label: "Spoiler", icon: "eye-off", open: "||", close: "||", re: /\|\|([^|\n]+?)\|\|/g },
  { type: "strikethrough", label: "Strikethrough", icon: "strikethrough", open: "~~", close: "~~", re: /~~([^~\n]+?)~~/g },
  { type: "code", label: "Code", icon: "code", open: "`", close: "`", re: null }, // codeSpans
  { type: "link", label: "Link", icon: "link", open: "[[", close: "]]", re: /\[\[([^\]\n]+?)\]\]/g },
];

/** Find the top-level formatted spans in `text` (non-overlapping, earliest wins;
 *  nested formatting is reported as its outer span). Lets the inspector list
 *  "formatting content you can modify" without the user hunting/selecting it. */
export function parseFormatSpans(text: string): FormatSpan[] {
  const found: FormatSpan[] = [];
  const add = (k: (typeof FORMAT_KINDS)[number], start: number, end: number, open = k.open, close = k.close): void => {
    found.push({ type: k.type, label: k.label, icon: k.icon, open, close, outerStart: start, outerEnd: end, inner: text.slice(start + open.length, end - close.length) });
  };
  // 0.697.0 (review lows): `a * b * c` in code is not formatting, and "Remove
  // formatting" rewrote the code. So the marks are looked for in a copy with the
  // code blanked out, as long as the text, and the code in a line is found first.
  const codeKind = FORMAT_KINDS.find((k) => k.type === "code")!;
  const marks = blankCode(text, (start, end, n) => { const ticks = "`".repeat(n); add(codeKind, start, end, ticks, ticks); });
  for (const k of FORMAT_KINDS) if (k.re) for (const m of matchesUnless(marks, k.re, (f) => !!k.notAfter && charBefore(f) === k.notAfter)) add(k, m.index, m.index + m[0].length);
  found.sort((a, b) => a.outerStart - b.outerStart || (b.outerEnd - b.outerStart) - (a.outerEnd - a.outerStart));
  const out: FormatSpan[] = [];
  let lastEnd = -1;
  for (const s of found) {
    if (s.outerStart >= lastEnd) { out.push(s); lastEnd = s.outerEnd; }
  }
  return out;
}

/** 0.351.0: per-button toolbar customization. `order` is implicit in the array
 *  order; `hidden` opts a built-in out; `icon` overrides its Lucide icon. Any
 *  built-in id NOT present here keeps its default slot (appended in default
 *  order after the configured ones), so a future new button still appears for a
 *  user who customized the bar earlier. Empty array = full default toolbar. */
export interface ToolbarButtonConfig {
  id: string;
  hidden?: boolean;
  icon?: string;
  /** 0.602.0: which devices show it. Missing = "both" (no migration needed). */
  platform?: ToolbarPlatform;
}

/** 0.602.0: where a toolbar button shows — every device, desktop only, or
 *  mobile (phone/tablet) only. Used by built-ins and snippet buttons. */
export type ToolbarPlatform = "both" | "desktop" | "mobile";

export const TOOLBAR_PLATFORM_LABELS: Record<ToolbarPlatform, string> = {
  both: "Desktop and mobile",
  desktop: "Desktop only",
  mobile: "Mobile only",
};

/** Short forms for the crowded Toolbar buttons rows (a phone-width row also
 *  holds arrows, a toggle and an icon field). */
export const TOOLBAR_PLATFORM_SHORT: Record<ToolbarPlatform, string> = {
  both: "Both",
  desktop: "Desktop",
  mobile: "Mobile",
};

/** Coerce a stored value; anything unrecognized means "both". */
export function readToolbarPlatform(v: unknown): ToolbarPlatform {
  return v === "desktop" || v === "mobile" ? v : "both";
}

/** Does a button set to `p` show on this device? */
export function showsOnThisDevice(p: ToolbarPlatform | undefined): boolean {
  if (p === "desktop") return !Platform.isMobile;
  if (p === "mobile") return Platform.isMobile;
  return true;
}

/** 0.351.0: a built-in formatting-toolbar button. `id` is the stable, persisted
 *  key referenced by ToolbarButtonConfig. `gate` marks a button that only shows
 *  when the matching opts flag is set (spoiler ← opts.spoilers). Ordinary
 *  buttons carry a `run`; the heading button carries a `menu` builder. */
export interface ToolbarBuiltin {
  id: string;
  icon: string;
  glyph: string;
  title: string;
  cls?: string;
  gate?: "spoilers" | "drafts" | "checkDup" | "multiInsert" | "aiContributor" | "keyboardLock";
  /** 0.602.0: a button that only works on one kind of device. Its platform is
   *  fixed (the settings show it instead of offering a choice). */
  onlyOn?: "desktop" | "mobile";
  run?: (ta: HTMLTextAreaElement) => void;
  menu?: (e: MouseEvent, getTa: () => HTMLTextAreaElement | null) => void;
}

function openHeadingMenu(e: MouseEvent, getTa: () => HTMLTextAreaElement | null): void {
  const menu = new Menu();
  // Reverse order (H6 → H1): the smaller, more-used levels sit nearest the
  // button, so H1/H2 are the shortest reach from where the menu opens.
  for (let lvl = 6; lvl >= 1; lvl--) {
    menu.addItem((it) => it.setTitle(`Heading ${lvl}`).setIcon(`heading-${lvl}`).onClick(() => { const ta = getTa(); if (ta) setHeadingLevel(ta, lvl); }));
  }
  menu.addSeparator();
  menu.addItem((it) => it.setTitle("Normal text").setIcon("pilcrow").onClick(() => { const ta = getTa(); if (ta) setHeadingLevel(ta, 0); }));
  menu.showAtMouseEvent(e);
}

/** 0.351.0: the built-in toolbar buttons in their DEFAULT order. This array is
 *  the single source of truth for both the renderer and the settings UI:
 *  tag → internal link → web link → heading → bold → italic → highlight →
 *  code block → inline code → checkbox → spoiler. */
export const TOOLBAR_BUILTINS: ToolbarBuiltin[] = [
  { id: "tag", icon: "hash", glyph: "#", title: "Tag", run: (ta) => wrapSelection(ta, "#", "") },
  { id: "internalLink", icon: "at-sign", glyph: "@", title: "Internal link", run: (ta) => wrapSelection(ta, "[[", "]]") },
  { id: "webLink", icon: "link", glyph: "\u{1F517}", title: "Web link", run: (ta) => insertWebLink(ta) },
  { id: "heading", icon: "heading", glyph: "H", title: "Heading (H1–H6)", cls: "stashpad-toolbar-heading", menu: openHeadingMenu },
  { id: "bold", icon: "bold", glyph: "B", title: "Bold", run: (ta) => wrapSelection(ta, "**") },
  { id: "italic", icon: "italic", glyph: "I", title: "Italic", run: (ta) => wrapSelection(ta, "*") },
  { id: "highlight", icon: "highlighter", glyph: "H", title: "Highlight", run: (ta) => wrapSelection(ta, "==") },
  { id: "codeBlock", icon: "square-code", glyph: "{}", title: "Code block", run: (ta) => insertCodeBlock(ta) },
  { id: "code", icon: "code", glyph: "</>", title: "Code", run: (ta) => wrapSelection(ta, "`") },
  { id: "checkbox", icon: "square-check-big", glyph: "☑", title: "Checkbox", run: (ta) => prefixLine(ta, "- [ ] ") },
  { id: "quote", icon: "quote", glyph: "”", title: "Quote (blockquote)", run: (ta) => prefixLine(ta, "> ") },
  { id: "spoiler", icon: "eye-off", glyph: "\u{1F648}", title: "Spoiler (tap to reveal)", gate: "spoilers", run: (ta) => wrapSelection(ta, "||") },
  // 0.397.0: Drafts — composer only (gated on opts.drafts). Toggles the per-folder
  // drafts reminder chip; right-click opens the Drafts manager. Hideable/orderable
  // like any other toolbar button. No `run` — it's wired specially in the renderer.
  { id: "drafts", icon: "notebook-pen", glyph: "✎", title: "Drafts", cls: "stashpad-toolbar-drafts", gate: "drafts" },
  // 0.506.0: composer-only manual duplicate check (gated on opts.checkDup). Loads
  // the current draft into search so you can eyeball whether the note already exists.
  { id: "checkDup", icon: "search-check", glyph: "🔍", title: "Check for duplicate notes (search with this draft)", cls: "stashpad-toolbar-checkdup", gate: "checkDup" },
  // 0.510.0: insert the same text at several points at once. Gated on
  // opts.multiInsert (composer + edit modal). No `run` — wired specially in the
  // renderer, since it drives a stateful MultiInsert session on the textarea.
  { id: "multiInsert", icon: "text-cursor-input", glyph: "⌖", title: "Insert text at multiple points", cls: "stashpad-toolbar-multiinsert", gate: "multiInsert" },
  // 0.581.0 (user): the composer's "tag notes you write as AI-assisted" (🤖)
  // button. It used to be appended to the bar by view.ts outside this list, so
  // the Toolbar buttons settings couldn't hide or move it. Composer only (gated
  // on opts.aiContributor); no `run` — the view wires its stateful click.
  { id: "aiContributor", icon: "bot", glyph: "🤖", title: "Tag notes you write as AI-assisted", cls: "stashpad-composer-bot-btn", gate: "aiContributor" },
  // 0.601.0 (user): mobile composer only (gated on opts.keyboardLock). Keeps the
  // keyboard up while you scroll/tap the list and across sends. No `run` — the
  // renderer wires it like Drafts (sticky on/off highlight).
  { id: "keyboardLock", icon: "lock", glyph: "🔒", title: "Keep the keyboard open", cls: "stashpad-toolbar-kblock", gate: "keyboardLock", onlyOn: "mobile" },
];

/** 0.351.0: resolve the effective built-in button list from a saved config —
 *  every built-in, in effective order, with its hidden flag and resolved icon.
 *  Configured ids come first in their saved order; any built-in the config
 *  doesn't mention is appended in default order. Unknown/stale config ids are
 *  ignored. Used by both the renderer and the settings UI.
 *  0.602.0: also the button's platform — a fixed `onlyOn` wins over the saved
 *  choice. */
export function resolveToolbarButtons(config?: ToolbarButtonConfig[]): ResolvedToolbarButton[] {
  const byId = new Map(TOOLBAR_BUILTINS.map((d) => [d.id, d]));
  const cfg = config ?? [];
  const seen = new Set<string>();
  const out: ResolvedToolbarButton[] = [];
  for (const c of cfg) {
    const def = byId.get(c.id);
    if (!def || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push({ def, hidden: c.hidden === true, icon: c.icon || def.icon, platform: def.onlyOn ?? readToolbarPlatform(c.platform) });
  }
  for (const def of TOOLBAR_BUILTINS) {
    if (seen.has(def.id)) continue;
    out.push({ def, hidden: false, icon: def.icon, platform: def.onlyOn ?? "both" });
  }
  return out;
}

export interface ResolvedToolbarButton {
  def: ToolbarBuiltin;
  hidden: boolean;
  icon: string;
  platform: ToolbarPlatform;
}

export interface FormattingToolbarOpts {
  /** Show the spoiler (`||……||`) button — gate on the spoilerMarkup setting. */
  spoilers?: boolean;
  /** When set, adds a "Modify formatting" button that calls this (the edit-modal
   *  formatting inspector — modify/remove/layer without fighting text selection). */
  onInspect?: () => void;
  /** 0.338.0: user snippets — those with `button` get a toolbar button; the rest
   *  live in a "Snippets" menu button. Needs `app` for template-variable expansion. */
  app?: App;
  snippets?: Snippet[];
  /** Current note title, for the `{{title}}` template variable. */
  titleFor?: () => string | undefined;
  /** 0.351.0: user customization of the built-in buttons (order / hidden / icon).
   *  Undefined or empty = the default order from TOOLBAR_BUILTINS. */
  toolbarButtons?: ToolbarButtonConfig[];
  /** 0.397.0: enables the composer-only "Drafts" button (gated builtin). Absent
   *  in the edit modal, so the button never shows there. `active` drives its
   *  highlight; left-click `toggle`s the per-folder chip; right-click `open`s the
   *  Drafts manager. */
  drafts?: { active: () => boolean; toggle: () => void; open: () => void };
  /** 0.506.0: enables the composer-only "Check for duplicates" button (gated
   *  builtin). Absent in the edit modal, so the button never shows there. Clicking
   *  it loads the current draft into search. */
  checkDup?: () => void;
  /** 0.510.0: enables the "Insert at multiple points" button (gated builtin).
   *  Set on the composer + edit-modal toolbars. The button drives a MultiInsert
   *  session on the current textarea. */
  multiInsert?: boolean;
  /** 0.724.0: on phones, list these buttons in the view's ⋯ menu instead of
   *  showing the bar. Only the Stashpad list's composer has that menu. */
  foldOnPhone?: boolean;
  /** 0.581.0: enables the composer-only "tag as AI-assisted" (🤖) button (gated
   *  builtin). Called with the created button so the view can wire its sticky
   *  on/off state. Absent in the edit modal and quick capture. */
  aiContributor?: (btn: HTMLElement) => void;
  /** 0.601.0: enables the "Keep the keyboard open" lock button (gated builtin).
   *  Only the mobile composer passes it. `active` drives the highlight; a click
   *  `toggle`s it. */
  keyboardLock?: { active: () => boolean; toggle: () => void };
}

/** 0.601.0: draw the keyboard-lock button's on/off state. Shared so the view can
 *  repaint the button in every open Stashpad tab when the lock flips. */
export function paintKeyboardLockButton(b: HTMLElement, on: boolean): void {
  b.toggleClass("is-active", on);
  b.title = on ? "Keyboard stays open · tap to let it close again" : "Keep the keyboard open while you scroll and send";
  b.setAttr("aria-label", b.title);
  b.setAttr("aria-pressed", on ? "true" : "false");
}

/** Render the toolbar into `host`, acting on the textarea returned by `getTa`.
 *  Returns the bar element. Order: any "start"-placed snippet buttons, then the
 *  built-in buttons (honoring the user's order/hidden/icon config), then the
 *  "end"-placed snippet buttons + Snippets menu, then the inspect button. */
export function renderFormattingToolbar(
  host: HTMLElement,
  getTa: () => HTMLTextAreaElement | null,
  opts: FormattingToolbarOpts = {},
): HTMLElement {
  const bar = host.createDiv({ cls: "stashpad-composer-toolbar" });
  // 0.572.1: on mobile, swiping along this horizontally scrolling rail opened
  // a sidebar. Obsidian's drawer-swipe handler only yields to a scroller that
  // can still move in the swipe direction, so once the rail hit an end (or the
  // first move didn't scroll it), the swipe went to the drawer. Obsidian's own
  // opt-out is `data-ignore-swipe` on an ancestor of the touch target (it sets
  // it on canvas, graph controls and leaf resize handles); the handler returns
  // before tracking the touch at all. Applies to every toolbar this builds
  // (composer, edit modal, quick capture).
  bar.setAttr("data-ignore-swipe", "true");
  const app = opts.app;
  // 0.346.0: deactivated snippets (enabled === false) render no button and are
  // absent from the Snippets menu.
  const snippets = (opts.snippets ?? []).filter((s) => s.enabled !== false);
  // 0.602.0: a snippet whose button is set to the other kind of device has no
  // button here; it falls back to the Snippets menu so it's still reachable.
  const hasButton = (s: Snippet): boolean => s.button && showsOnThisDevice(s.buttonPlatform);
  const insertSnippet = (ta: HTMLTextAreaElement, sn: Snippet): void => {
    if (!app) return;
    const text = expandSnippet(app, sn.value, { title: opts.titleFor?.() });
    const s = ta.selectionStart ?? ta.value.length;
    const e = ta.selectionEnd ?? s;
    editText(ta, s, e, text, s + text.length);
    ta.focus();
  };
  /** Default: click the button. Its own action gives the text box focus back
   *  when it should, and a picker or panel it opens must keep the focus. */
  const fold = (b: HTMLElement, icon: string, extra: { onTap?: (e: MouseEvent) => void; label?: () => string; checked?: () => boolean; keepWhenOn?: boolean; id?: string } = {}): void => {
    if (!opts.foldOnPhone) return;
    const { onTap, label, ...rest } = extra;
    foldOnPhone(b, { group: "format", label: label ?? (() => b.title), icon: () => icon, run: ({ e }) => { if (onTap) onTap(e); else b.click(); }, ...rest });
  };
  const snippetBtn = (sn: Snippet): void => {
    const b = bar.createEl("button", { cls: "stashpad-composer-toolbar-btn", attr: { "aria-label": sn.name, tabindex: "-1" } });
    setIconSafe(b, sn.icon || "type", (sn.name[0] || "S").toUpperCase());
    b.title = sn.name;
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.onclick = (e) => { e.preventDefault(); const ta = getTa(); if (ta) insertSnippet(ta, sn); };
    fold(b, sn.icon || "type", { id: `snippet:${sn.id}` });
  };

  // 0.351.0: "start"-placed snippet buttons render before the built-ins.
  if (app) for (const sn of snippets.filter((s) => hasButton(s) && s.buttonPlacement === "start")) snippetBtn(sn);

  // Built-in buttons in the user's effective order, skipping hidden + gated-off.
  for (const { def, hidden, icon, platform } of resolveToolbarButtons(opts.toolbarButtons)) {
    if (hidden || !showsOnThisDevice(platform)) continue;
    if (def.gate === "spoilers" && !opts.spoilers) continue;
    if (def.gate === "drafts" && !opts.drafts) continue;
    if (def.gate === "checkDup" && !opts.checkDup) continue;
    if (def.gate === "multiInsert" && !opts.multiInsert) continue;
    if (def.gate === "aiContributor" && !opts.aiContributor) continue;
    if (def.gate === "keyboardLock" && !opts.keyboardLock) continue;
    const cls = "stashpad-composer-toolbar-btn" + (def.cls ? " " + def.cls : "");
    const b = bar.createEl("button", { cls, attr: { "aria-label": def.title, tabindex: "-1" } });
    setIconSafe(b, icon, def.glyph);
    b.title = def.title;
    b.addEventListener("mousedown", (e) => e.preventDefault()); // keep the textarea's focus + selection
    if (def.gate === "drafts" && opts.drafts) {
      const d = opts.drafts;
      const paint = (): void => {
        const on = d.active();
        b.toggleClass("is-active", on);
        b.title = `${on ? "Hide" : "Show"} the drafts chip for this folder · right-click to open the Drafts manager`;
        b.setAttr("aria-label", b.title);
      };
      paint();
      b.onclick = (e) => { e.preventDefault(); d.toggle(); paint(); };
      b.oncontextmenu = (e) => { e.preventDefault(); e.stopPropagation(); d.open(); };
      fold(b, icon, {
        id: `format:${def.id}`,
        label: () => "Drafts…",
        checked: d.active,
        // The long-press (Drafts manager) can't be reached while folded.
        onTap: (e) => {
          const menu = new Menu();
          menu.addItem((it) => it.setTitle("Show the drafts chip in this folder").setIcon(icon).setChecked(d.active()).onClick(() => { d.toggle(); paint(); }));
          menu.addItem((it) => it.setTitle("Open the drafts manager…").setIcon("list").onClick(() => d.open()));
          menu.showAtMouseEvent(e);
        },
      });
      continue;
    }
    if (def.gate === "keyboardLock" && opts.keyboardLock) {
      const k = opts.keyboardLock;
      paintKeyboardLockButton(b, k.active());
      b.onclick = (e) => { e.preventDefault(); k.toggle(); paintKeyboardLockButton(b, k.active()); };
      fold(b, icon, { id: `format:${def.id}`, label: () => def.title, checked: k.active });
      continue;
    }
    if (def.gate === "aiContributor" && opts.aiContributor) {
      opts.aiContributor(b); // the view sets the click handler + active state
      fold(b, icon, { id: `format:${def.id}`, checked: () => b.hasClass("is-active"), keepWhenOn: true });
      continue;
    }
    if (def.gate === "checkDup" && opts.checkDup) {
      const run = opts.checkDup;
      b.onclick = (e) => { e.preventDefault(); run(); };
      fold(b, icon, { id: `format:${def.id}` });
      continue;
    }
    if (def.gate === "multiInsert" && opts.multiInsert) {
      b.onclick = (e) => {
        e.preventDefault();
        const ta = getTa();
        if (!ta) return;
        ta.focus();
        // 0.544.0: dock the mark panel on top of THIS bar (not floating).
        MultiInsert.toggle(ta, (active) => b.toggleClass("is-active", active), bar);
      };
      fold(b, icon, { id: `format:${def.id}` });
      continue;
    }
    b.onclick = (e) => {
      e.preventDefault();
      if (def.menu) { def.menu(e as MouseEvent, getTa); return; }
      const ta = getTa();
      if (ta && def.run) def.run(ta);
    };
    const { menu } = def;
    fold(b, icon, menu ? { onTap: (e) => menu(e, getTa) } : {});
  }

  // 0.338.0: "end"-placed snippet buttons (the default) render after the
  // built-ins; snippets without a button live in a "Snippets" menu button.
  if (app && snippets.length) {
    for (const sn of snippets.filter((s) => hasButton(s) && s.buttonPlacement !== "start")) snippetBtn(sn);
    const menuless = snippets.filter((s) => !hasButton(s));
    if (menuless.length) {
      const b = bar.createEl("button", { cls: "stashpad-composer-toolbar-btn stashpad-toolbar-snippets", attr: { "aria-label": "Snippets", tabindex: "-1" } });
      setIconSafe(b, "notebook-text", "⌘");
      b.title = "Snippets";
      b.addEventListener("mousedown", (e) => e.preventDefault());
      const openMenu = (e: MouseEvent): void => {
        e.preventDefault();
        const menu = new Menu();
        for (const sn of menuless) {
          menu.addItem((it) => it.setTitle(sn.name).setIcon(sn.icon || "type").onClick(() => { const ta = getTa(); if (ta) insertSnippet(ta, sn); }));
        }
        menu.showAtMouseEvent(e);
      };
      b.onclick = openMenu;
      fold(b, "notebook-text", { onTap: openMenu });
    }
  }

  if (opts.onInspect) {
    const b = bar.createEl("button", { cls: "stashpad-composer-toolbar-btn stashpad-toolbar-inspect", attr: { "aria-label": "Modify formatting", tabindex: "-1" } });
    setIconSafe(b, "wand-sparkles", "✧");
    b.title = "Modify / remove formatting in this note";
    b.addEventListener("mousedown", (e) => e.preventDefault());
    b.onclick = (e) => { e.preventDefault(); opts.onInspect!(); };
  }
  return bar;
}
