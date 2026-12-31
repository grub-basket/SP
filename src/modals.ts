import { formatTimeChip, humanizeMs, parseAdjustMinutes, parseTimeOfDay } from "./time-words";
import type StashpadPlugin from "./main";
import { KeptText, leftAfterSend, watchText, type KeepTarget, type KeptCopy } from "./kept-text";
import { changedRecur, type RecurFields } from "./bulk-due";
import { parseDueString, isBareDateDue } from "./due-warmth";
import { App, Modal, ItemView, WorkspaceLeaf, Platform, TFile, Menu, moment, setIcon, Setting, type SecretStorage } from "obsidian";
import { notify } from "./notify";
import { stripFsDetail } from "./fs-error-words";
import { normalisePastedPath } from "./paste-path";
import { collectDropEntries, readDroppedTree, type DroppedTree } from "./dropped-folders";
import { trimBlock } from "./md-text";
import { editText } from "./edit-text";
import { splitIntoChunks, splitByDelimiter, SPLIT_MODE_LABELS, setIconSafe, type SplitMode } from "./view-helpers";
import { parseFormatSpans, FORMAT_KINDS, type FormatSpan } from "./formatting-toolbar";
import { buildTimePickerInto } from "./time-picker";
import { samePerson, sameTag } from "./bulk-due";
import { siftMatch, ROOT_ID, type ComposerDraft } from "./types";
import { generatePassphrase, estimatePasswordStrength } from "./passphrase";
import { pasteBackVerdict } from "./secure-folder-rules";
import { newId, readId } from "./id-service";
import { collectMarkdown } from "./tree-index";
import { REPEAT_MODES, parseRepeatMode, parseWeekdayList, withWeekdays, parseMonthDayList, withMonthDays, monthDayLabel, WEEKDAY_SHORT, WEEKDAY_INITIAL, parseRecurrence, parseDuration, parseFailAfter, failGraceMs } from "./recurrence";
import { describeChildRule, formatChildRule, parseChildRule, type ChildRule } from "./repeat-children-rules";
import { ComposerAutocomplete } from "./composer-autocomplete";
import { parseNaturalDate, naturalDatePhrases, type NaturalDate } from "./natural-date";
import { TOOLBAR_PLATFORM_LABELS, readToolbarPlatform, renderFormattingToolbar, wrapSelection } from "./formatting-toolbar";
import { visibleDrafts } from "./drafts";
import { lockedDrafts } from "./sealed-drafts";
import {
  normalizeForMatch, prepareDraft, prepareNote, compareDraftToNote, compareMatches, wordDiff,
  STRONG_MATCH_KINDS, VERIFIED_MATCH_KINDS, MATCH_KIND_LABEL, type PreparedNote, type DraftMatch,
} from "./draft-match";
import { IconSuggest } from "./icon-suggest";
import { vaultTagEntries } from "./input-suggest";
import { siftRank } from "./suggest-match";
import { diffToShow, lineDiff } from "./note-history";
import { versionBody } from "./vault-versions";
import { parseDelimited, snippetsFromRows, mergeSnippets, findTriggerCollision } from "./snippets";
import { isImageExt, fileKindFor } from "./file-kinds";
import { readClipboardText } from "./cross-vault-clipboard";
import { getSettings } from "./settings";
import type { ExportContent } from "./stash-package";
import { splitFrontmatter } from "./stash-package";
import { frontmatterParts } from "./frontmatter-patch";
import type { ImportLogEntry } from "./import-log";
import { LINK_KIND_LABELS, LINK_OUTCOME_LABELS, type LinkLog, type LinkLogEntry } from "./link-log";

export interface AssigneeRef { id: string; name: string }
export interface DuePickResult {
  iso: string | null;
  /** 0.653.40: the user set, nudged or cleared the date here, even to the same
   *  value. False = `iso` is only the date the picker opened with. */
  dueTouched?: boolean;
  assignees: AssigneeRef[];
  /** 0.696.0: people and tags only some of the notes had, to take off all of them. */
  assigneesOff?: AssigneeRef[];
  tagsOff?: string[];
  /** 0.276.0: tags to write to the note (`tags:` frontmatter). undefined =
   *  the picker didn't show the tags section, so the caller must not touch tags. */
  tags?: string[];
  /** 0.140.0: recurrence + reminder rules (empty string = clear the field).
   *  0.665.2: only those changed here; absent = leave the note's own. */
  repeat?: string;
  repeatMode?: string;
  autoDoneAfter?: string;
  remindEvery?: string;
  /** 0.305.0: auto-fail — mark the task complete AND tag it "failed" if it's
   *  still open past the due date. Present only when changed here. */
  failIfOverdue?: boolean;
  /** 0.687.0: see parseFailAfter. */
  failAfter?: string;
  /** 0.687.1: see parseChildRule. */
  repeatChildren?: string;
  /** 0.327.0: note color (hex) to apply, or null to clear. undefined = the
   *  picker didn't show the color section, so the caller must not touch color. */
  color?: string | null;
}
export interface DuePickerOptions {
  /** 0.653.40: how many notes this is for. Over one, the picker says that each
   *  keeps its own date until one is set here. */
  noteCount?: number;
  /** 0.140.0: show the "Repeat & reminders" section, pre-filled from these. */
  showRecurrence?: boolean;
  currentRepeat?: string;
  currentRepeatMode?: string;
  currentAutoDoneAfter?: string;
  currentRemindEvery?: string;
  /** 0.305.0: pre-fill the auto-fail toggle. */
  currentFailIfOverdue?: boolean;
  /** 0.687.0: how long after the deadline it fails ("6h", "25%"). */
  currentFailAfter?: string;
  /** 0.687.1: what the notes under it do when it repeats (repeat-children-rules). */
  currentRepeatChildren?: string;
  /** Known authors to offer in the assignee picker (from the registry). */
  knownAuthors?: AssigneeRef[];
  /** Assignees already on the note, to pre-fill the chips. */
  currentAssignees?: AssigneeRef[];
  /** 0.696.0: several notes: the people and tags only some of them have. */
  someAssignees?: AssigneeRef[];
  someTags?: string[];
  /** 0.276.0: show a Tags section. `currentTags` pre-fills the note's tags;
   *  `tagChips` are quick one-tap chips (from settings); `tagSuggestions` feed
   *  the type-to-add autocomplete. Section shown when any of these is provided. */
  showTags?: boolean;
  currentTags?: string[];
  tagChips?: string[];
  tagSuggestions?: string[];
  /** 0.327.0: show a color-swatch section (No color + palette). `currentColor`
   *  pre-selects the active swatch; `customPalette` appends the user's saved
   *  custom colors after the defaults. Section shown only when showColor is on. */
  showColor?: boolean;
  /** undefined = the notes have different colors, so none is marked and each keeps its own. */
  currentColor?: string | null;
  customPalette?: string[];
  /** Modal title. Defaults to "Set due date". The "Assign to" command
   *  opens this same modal with a different title. */
  title?: string;
  /** 0.125.0: hide the "Assign to" section — used by Snooze, which only
   *  reschedules the due date and must not touch assignees. */
  hideAssignees?: boolean;
  /** 0.125.1: quick relative time-adjust presets (e.g. ["5m","1h","1d"]). When
   *  non-empty, a row of +/- buttons nudges the entered date/time by each
   *  amount. 0.547.0: each chip has its own − and + half (the flip is gone). */
  quickAdjusts?: string[];
  /** 0.547.0: time-of-day chips ("HH:mm", 24h) that set the time in one click.
   *  Undefined → DEFAULT_TIME_PRESETS; [] hides the row. */
  timePresets?: string[];
}

/** 0.547.0: fallback time-of-day chips. Mirrors DEFAULT_SETTINGS.dueTimePresets. */
export const DEFAULT_TIME_PRESETS = ["09:00", "12:00", "15:00", "17:00"];

/** 0.155.0: fallback quick-adjust presets. Mirrors DEFAULT_SETTINGS.dueQuickAdjusts.
 *  Used when a caller passes no `quickAdjusts` so the +/- row shows from EVERY
 *  entry point (the row used to silently vanish when a call site — e.g. Assign —
 *  forgot to pass the option). A caller can still explicitly pass `[]` to hide it. */
export const DEFAULT_QUICK_ADJUSTS = ["5m", "15m", "30m", "1h", "1d", "1w"];

import { NotificationFullModal, renderInlineMarkup, toastLimits } from "./notifications";
import { shortenForToast } from "./notification-text";
import type { NotificationCategory, NotificationRecord, NotificationService } from "./notifications";
import { pastedFiles } from "./clipboard-kind";
import { pasteTextInto } from "./rich-paste";
import { titleFromBasename } from "./slug-service";
import { isConflictCopy } from "./conflict-copy";
// Obsidian types `moment` as the namespace (not callable); a callable view.
const momentFn = moment as unknown as (...args: unknown[]) => moment.Moment;

/** The keys each log event's payload is read for. */
type LogPayload = {
  path?: string; parent?: string; attachmentsRemoved?: unknown; mergedInto?: string; to?: string; lastPath?: string;
  reason?: string; from?: string; count?: number; dir?: string; undo?: boolean; redo?: boolean; noteCount?: number;
  attachmentsWritten?: number; collisionsRenamed?: number; into?: string; color?: string; encrypted?: boolean; replyTo?: string;
};
interface LogEv { ts: string; type: string; id: string; payload?: LogPayload; author?: string; }

/** 0.315.0: the Stashpad-log UI, host-agnostic. Extracted from LogModal so it
 *  renders identically into a Modal's contentEl (LogModal, below) or a dedicated
 *  ItemView's contentEl (StashpadLogView in log-view.ts) — the tab and the modal
 *  share one implementation. */
export class LogPanel {
  private events: LogEv[] = [];
  /** Currently-displayed slice of events (events filtered by typeFilter,
   *  if set). Pagination + render counts always go through this. */
  private visible: LogEv[] = [];
  private shownCount = 0;
  private typeFilter: string | null = null;
  private listEl: HTMLDivElement | null = null;
  private footerEl: HTMLDivElement | null = null;
  private countEl: HTMLSpanElement | null = null;
  private filterSelEl: HTMLSelectElement | null = null;
  private static PAGE = 100;

  constructor(private app: App, private host: HTMLElement, private text: string, private jsonlPath: string) {}

  mount(): void {
    this.host.empty();

    this.events = [];
    for (const line of this.text.trim().split(/\r?\n/)) {
      if (!line) continue;
      try { this.events.push(JSON.parse(line) as LogEv); } catch { /* ignore */ }
    }
    this.events.reverse();

    const toolbar = this.host.createDiv({ cls: "stashpad-log-toolbar" });
    this.countEl = toolbar.createSpan({ cls: "stashpad-log-count" });
    this.updateCount();

    // Type filter dropdown. Built lazily here, repopulated by
    // refreshTypeFilter whenever events change (e.g. after Clear log).
    this.filterSelEl = toolbar.createEl("select", { cls: "stashpad-log-type-filter" });
    this.filterSelEl.onchange = () => this.setTypeFilter(this.filterSelEl!.value || null);
    this.refreshTypeFilter();

    // Reveal/Open shell out via electron, which doesn't exist on mobile — only
    // offer them on desktop (the Copy button below covers mobile). 0.140.17
    if (!Platform.isMobile) {
      const revealBtn = toolbar.createEl("button", { text: "Reveal JSONL" });
      revealBtn.onclick = () => this.shellAct("reveal");
      const openBtn = toolbar.createEl("button", { text: "Open in default app" });
      openBtn.onclick = () => this.shellAct("open");
    }

    const copyBtn = toolbar.createEl("button", { text: "Copy raw JSONL" });
    let copyResetTimer: number | null = null;
    copyBtn.onclick = async () => {
      await navigator.clipboard.writeText(this.text);
      copyBtn.setText("Copied");
      if (copyResetTimer != null) window.clearTimeout(copyResetTimer);
      copyResetTimer = window.setTimeout(() => { copyBtn.setText("Copy raw JSONL"); copyResetTimer = null; }, 1500);
    };

    const exportBtn = toolbar.createEl("button", { text: "Export copy" });
    exportBtn.onclick = () => this.exportCopy();

    const clearBtn = toolbar.createEl("button", { cls: "mod-warning", text: "Clear log" });
    clearBtn.onclick = () => this.clearLog();

    this.listEl = this.host.createDiv({ cls: "stashpad-log-list" });
    this.refreshList();

    this.footerEl = this.host.createDiv({ cls: "stashpad-log-footer" });
    this.renderFooter();
  }

  /** Recompute `visible` from `events` + `typeFilter`, then re-render
   *  the list from scratch (resetting pagination). */
  private refreshList(): void {
    if (!this.listEl) return;
    this.visible = this.typeFilter
      ? this.events.filter((ev) => ev.type === this.typeFilter)
      : this.events.slice();
    this.shownCount = 0;
    this.listEl.empty();
    if (!this.visible.length) {
      this.listEl.createDiv({
        cls: "stashpad-log-empty",
        text: this.typeFilter ? `No "${this.typeFilter}" events.` : "No events yet.",
      });
      this.updateCount();
      return;
    }
    this.appendMore(LogPanel.PAGE);
  }

  private setTypeFilter(type: string | null): void {
    if ((this.typeFilter ?? null) === (type ?? null)) return;
    this.typeFilter = type;
    this.refreshList();
    this.renderFooter();
  }

  /** Rebuild the type-filter dropdown options from the current events.
   *  Called on first render and after Clear log. */
  private refreshTypeFilter(): void {
    if (!this.filterSelEl) return;
    const sel = this.filterSelEl;
    sel.empty();
    const counts = new Map<string, number>();
    for (const ev of this.events) counts.set(ev.type, (counts.get(ev.type) ?? 0) + 1);
    const entries = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const all = sel.createEl("option", { text: `All types (${this.events.length})` });
    all.value = "";
    for (const [type, n] of entries) {
      const opt = sel.createEl("option", { text: `${type} (${n})` });
      opt.value = type;
    }
    // If the previously-selected filter no longer applies (e.g. its
    // type was cleared away), drop it.
    if (this.typeFilter && !counts.has(this.typeFilter)) {
      this.typeFilter = null;
    }
    sel.value = this.typeFilter ?? "";
  }

  private updateCount(): void {
    if (!this.countEl) return;
    const total = this.visible.length;
    const labelTotal = this.typeFilter
      ? `${total} ${this.typeFilter} event${total === 1 ? "" : "s"}`
      : `${total} event${total === 1 ? "" : "s"}`;
    if (this.shownCount === 0 || this.shownCount >= total) {
      this.countEl.setText(labelTotal);
    } else {
      this.countEl.setText(`Showing ${this.shownCount} of ${labelTotal}`);
    }
  }

  private appendMore(n: number): void {
    if (!this.listEl) return;
    const stop = Math.min(this.visible.length, this.shownCount + n);
    for (let i = this.shownCount; i < stop; i++) {
      this.listEl.appendChild(this.renderEvent(this.visible[i]));
    }
    this.shownCount = stop;
    this.updateCount();
  }

  private renderFooter(): void {
    if (!this.footerEl) return;
    this.footerEl.empty();
    // Pagination math now runs against the FILTERED set (visible).
    const remaining = this.visible.length - this.shownCount;
    if (remaining <= 0) return;
    const moreBtn = this.footerEl.createEl("button", {
      text: `Load ${Math.min(LogPanel.PAGE, remaining)} more`,
    });
    moreBtn.onclick = () => { this.appendMore(LogPanel.PAGE); this.renderFooter(); };
    if (remaining > LogPanel.PAGE) {
      const allBtn = this.footerEl.createEl("button", { text: `Load all (${remaining})` });
      allBtn.onclick = () => { this.appendMore(remaining); this.renderFooter(); };
    }
  }

  private shellAct(kind: "reveal" | "open"): void {
    try {
      const full = (this.app.vault.adapter as { getFullPath?: (p: string) => string }).getFullPath?.(this.jsonlPath);
      if (!full) throw new Error("no full path");
       
      const { shell } = (window as Window & typeof globalThis & { require: (m: string) => { shell: { showItemInFolder: (p: string | undefined) => void; openPath: (p: string | undefined) => unknown } } }).require("electron");
      if (kind === "reveal") shell.showItemInFolder(full);
      else shell.openPath(full);
    } catch (e) {
      notify(`Couldn't ${kind}: ${(e as Error).message}`);
    }
  }

  /** Write the current log content to <log-dir>/<timestamp>-log.jsonl —
   *  same directory as the active log so the copy lives next to its
   *  source. Derived from this.jsonlPath rather than hardcoded. */
  private async exportCopy(): Promise<string | null> {
    try {
      const stamp = momentFn().format("YYYY-MM-DD_HHmmss");
      const dir = this.jsonlPath.replace(/\/[^/]+$/, "") || "";
      const exportPath = dir ? `${dir}/${stamp}-log.jsonl` : `${stamp}-log.jsonl`;
      await this.app.vault.adapter.write(exportPath, this.text);
      notify(`Exported log → ${exportPath}`);
      return exportPath;
    } catch (e) {
      notify(`Export failed: ${(e as Error).message}`);
      return null;
    }
  }

  private clearLog(): void {
    new ConfirmModal(
      this.app,
      "Clear log?",
      "A timestamped copy will be saved alongside the active log before it's truncated.",
      "Export & clear",
      async (ok) => {
        if (!ok) return;
        const exported = await this.exportCopy();
        if (!exported) return; // bail if export failed; don't risk data loss
        try {
          await this.app.vault.adapter.write(this.jsonlPath, "");
        } catch (e) {
          notify(`Clear failed: ${(e as Error).message}`);
          return;
        }
        this.text = "";
        this.events = [];
        this.typeFilter = null;
        this.shownCount = 0;
        // Rebuild the dropdown so it shows just "All types (0)" again
        // and resets to that option.
        this.refreshTypeFilter();
        // refreshList renders the empty state and resets counts.
        this.refreshList();
        if (this.footerEl) this.footerEl.empty();
        notify("Log cleared.");
      },
      "Cancel",
      /*dangerous*/ true,
    ).open();
  }

  private renderEvent(ev: LogEv): HTMLElement {
    const row = activeDocument.createElement("div");
    row.className = `stashpad-log-row stashpad-log-${ev.type}`;

    const when = momentFn(ev.ts).isValid()
      ? momentFn(ev.ts).format("YYYY-MM-DD HH:mm:ss")
      : ev.ts;

    const ts = activeDocument.createElement("span");
    ts.className = "stashpad-log-ts";
    ts.textContent = when;
    row.appendChild(ts);

    const type = activeDocument.createElement("span");
    type.className = "stashpad-log-type";
    type.textContent = ev.type;
    row.appendChild(type);

    // Author column — author of THIS log entry (not the note's author).
    // For "create" actions this is the same as the note's author; for
    // "parent_change", "rename", "delete", etc., it tells you who
    // performed the action regardless of who originally created the
    // note. Older log lines without this field render as "—" so the
    // column stays aligned.
    const author = activeDocument.createElement("span");
    author.className = "stashpad-log-author";
    author.textContent = ev.author ? ev.author : "—";
    if (!ev.author) author.classList.add("is-empty");
    row.appendChild(author);

    const msg = activeDocument.createElement("span");
    msg.className = "stashpad-log-msg";
    msg.textContent = this.describe(ev);
    row.appendChild(msg);

    return row;
  }

  private describe(ev: LogEv): string {
    const p: LogPayload = ev.payload ?? {};
    switch (ev.type) {
      case "create": return `Created "${p.path ?? ev.id}" under ${p.parent ?? "?"}`;
      case "delete": {
        const atts = Array.isArray(p.attachmentsRemoved) ? p.attachmentsRemoved.length : 0;
        const merged = p.mergedInto ? ` (merged into ${p.mergedInto})` : "";
        const toTrash = p.to === "trash" ? " → Trash" : "";
        return `Deleted ${ev.id}${toTrash}${merged}${atts ? ` — also removed ${atts} attachment${atts === 1 ? "" : "s"}` : ""}`;
      }
      case "missing": return `Missing: ${p.lastPath ?? ev.id}`;
      case "parent_change": {
        const reason = p.reason ? ` (${p.reason})` : "";
        return `Moved ${ev.id} from ${p.from ?? "null"} → ${p.to ?? "null"}${reason}`;
      }
      case "rename": return `Renamed ${p.from ?? "?"} → ${p.to ?? "?"}`;
      case "reorder": {
        const n = p.count ?? 1;
        const dir = p.dir ?? "?";
        const parent = p.parent ?? ev.id ?? "?";
        return `Reordered ${n} note${n === 1 ? "" : "s"} (${dir}) under ${parent}`;
      }
      case "complete": {
        const n = p.count ?? 1;
        const tag = p.undo ? " (undo)" : p.redo ? " (redo)" : "";
        return `Marked ${n} note${n === 1 ? "" : "s"} complete${tag}`;
      }
      case "uncomplete": {
        const n = p.count ?? 1;
        const tag = p.undo ? " (undo)" : p.redo ? " (redo)" : "";
        return `Unmarked ${n} note${n === 1 ? "" : "s"}${tag}`;
      }
      case "stash_export": {
        const n = p.noteCount ?? "?";
        return `Exported ${n} note${n === 1 ? "" : "s"} → ${p.path ?? "?"}`;
      }
      case "stash_import": {
        const n = p.noteCount ?? "?";
        const extras: string[] = [];
        if (p.attachmentsWritten) extras.push(`${p.attachmentsWritten} attachment${p.attachmentsWritten === 1 ? "" : "s"}`);
        if (p.collisionsRenamed) extras.push(`${p.collisionsRenamed} renamed`);
        const tail = extras.length ? ` (${extras.join(", ")})` : "";
        return `Imported ${n} note${n === 1 ? "" : "s"} from ${p.from ?? "?"} → ${p.into ?? "?"}${tail}`;
      }
      case "attachment_add": return `Added attachment ${p.path ?? ev.id}`;
      case "attachment_remove": return `Removed attachment ${p.path ?? ev.id}`;
      case "palette_color_add": return `Added palette color ${p.color ?? ev.id}`;
      case "palette_color_remove": return `Removed palette color ${p.color ?? ev.id}`;
      case "lock": return `Locked (encrypted) ${ev.id}`;
      case "unlock": return `Unlocked ${ev.id}`;
      case "archive": return `Archived ${ev.id}${p.to ? ` → ${p.to}` : ""}${p.encrypted === false ? " (plaintext)" : ""}`;
      case "restore": return `Restored ${ev.id}${p.to ? ` → ${p.to}` : ""} from trash`;
      case "external_edit": return `Edited outside Stashpad — ${p.path ?? ev.id}`;
      case "edit": return `Edited ${p.path ?? ev.id}`;
      case "reply_link": return p.replyTo ? `Made ${p.path ?? ev.id} a reply to ${p.replyTo}` : `Removed the reply link from ${p.path ?? ev.id}`;
      case "open": return `Viewed ${p.path ?? ev.id}`;
      default: return JSON.stringify(p);
    }
  }
}

/** Thin Modal wrapper around LogPanel — kept so any caller that still wants the
 *  log in a popup gets it, while the dedicated tab (StashpadLogView) mounts the
 *  same LogPanel into an ItemView. */
export class LogModal extends Modal {
  constructor(app: App, private text: string, private jsonlPath: string) { super(app); }
  onOpen(): void {
    this.titleEl.setText("Stashpad log");
    this.modalEl.addClass("stashpad-log-modal"); // modal sizing lives on modalEl
    new LogPanel(this.app, this.contentEl, this.text, this.jsonlPath).mount();
  }
  onClose(): void { this.contentEl.empty(); }
}

export class ConfirmDeleteModal extends Modal {
  constructor(
    app: App,
    private noteTitle: string,
    private descendantCount: number,
    private attachmentCount: number,
    /** When false, the "Also delete attachments" checkbox is suppressed
     *  and onChoose is invoked with deleteAttachments=false. Lets the
     *  caller open the modal purely for descendant/multi-select
     *  confirmation while honoring the "Offer to delete attachments"
     *  setting being OFF. */
    private offerAttachmentDelete: boolean,
    private onChoose: (deleteAttachments: boolean) => void | Promise<void>,
  ) { super(app); }

  onOpen(): void {
    // 0.76.18: size the modal to its content instead of Obsidian's
    // default tall box — the delete confirm is just a sentence + two
    // buttons, and the empty space read as oversized on mobile.
    this.modalEl?.addClass("stashpad-compact-modal");
    this.contentEl.empty();
    this.titleEl.setText(`Delete "${this.noteTitle}"?`);
    const parts: string[] = [];
    if (this.descendantCount > 0) parts.push(`${this.descendantCount} descendant note${this.descendantCount === 1 ? "" : "s"} will also be deleted.`);
    if (this.attachmentCount > 0) parts.push(`${this.attachmentCount} attachment${this.attachmentCount === 1 ? "" : "s"} found across these notes.`);
    this.contentEl.createEl("p", { text: parts.join(" ") });

    let deleteAtts = this.offerAttachmentDelete && this.attachmentCount > 0;
    if (this.offerAttachmentDelete && this.attachmentCount > 0) {
      const label = this.contentEl.createEl("label", { cls: "stashpad-modal-check" });
      const cb = label.createEl("input", { type: "checkbox" });
      cb.checked = deleteAtts;
      cb.onchange = () => { deleteAtts = cb.checked; };
      label.createSpan({ text: " Also delete attachments" });
    }

    const row = this.contentEl.createDiv({ cls: "stashpad-modal-btns" });
    const cancel = row.createEl("button", { text: "Cancel" });
    cancel.onclick = () => this.close();
    const del = row.createEl("button", { cls: "mod-warning", text: "Delete" });
    del.onclick = () => { this.close(); void this.onChoose(deleteAtts); };
  }
  onClose(): void { this.contentEl.empty(); }
}

/** 0.168.1: word-level diff (LCS over whitespace-delimited tokens) for the split
 *  modal's read-only "Changes" panel. Returns runs of equal / inserted / deleted
 *  text; whitespace is kept as its own tokens so the reconstruction reads naturally
 *  (newlines included, rendered with `white-space: pre-wrap`). */
type SplitDiffPart = { t: "eq" | "ins" | "del"; s: string };
function splitWordDiff(a: string, b: string): SplitDiffPart[] {
  // 0.517.1: skip the shared leading tokens before building the O(n×m) table.
  // The Edit window calls this on every keystroke and the caret opens at the
  // end of the note, so the whole note was being re-tabled per key (~45 ms at
  // 8k chars, ~290 ms at 20k). Output is identical: the walk below always takes
  // "eq" when tokens match, so the shared start already came out as one merged
  // "eq" run, and the table past it depends only on the remaining tokens, so
  // every later tie-break is unchanged. Do NOT also trim the shared suffix — the
  // walk prefers "del" on ties, so suffix trimming changes the output. n/m must
  // come from the sliced arrays or the walk reads past the table.
  const ax0 = a.split(/(\s+)/), bx0 = b.split(/(\s+)/);
  let p = 0;
  while (p < ax0.length && p < bx0.length && ax0[p] === bx0[p]) p++;
  const ax = ax0.slice(p), bx = bx0.slice(p);
  const n = ax.length, m = bx.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = ax[i] === bx[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: SplitDiffPart[] = [];
  const push = (t: SplitDiffPart["t"], s: string): void => {
    const last = out[out.length - 1];
    if (last && last.t === t) last.s += s; else out.push({ t, s });
  };
  // 0.517.1: the skipped shared start, as the single "eq" run the walk used to
  // build token by token. Guarded so a pair that differs from the very first
  // token (p = 0) doesn't gain a leading empty "eq" part.
  if (p) push("eq", ax0.slice(0, p).join(""));
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (ax[i] === bx[j]) { push("eq", ax[i]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { push("del", ax[i]); i++; }
    else { push("ins", bx[j]); j++; }
  }
  while (i < n) { push("del", ax[i]); i++; }
  while (j < m) { push("ins", bx[j]); j++; }
  return out;
}

/** 0.169.0: the split UI's live state — carried to the popped-out tab so it
 *  continues where the modal left off. */
export interface WorkbenchState {
  /** 0.170.0: top-level surface — plain Edit, or the Split methods. Shares text. */
  surface: "edit" | "split";
  mode: "line" | "cursor" | "preset" | "custom";
  presetMode: SplitMode;
  nest: boolean;
  cursorText: string;
  lineCursorIdx: number;
  /** 0.509.0: multi-marker line split — every split point (each = "split BEFORE
   *  this line index", 1..lines-1). The line surface draws a divider at each and
   *  carves the note into N segments. `lineCursorIdx` stays the "active" marker
   *  that ↑/↓ nudges. Round-tripped through pop-out so markers survive the hop. */
  splitLines?: number[];
  /** 0.317.1: an UNSAVED reply-link change on the edit surface (null = remove
   *  the link; absent = untouched). Carried across pop-out; written on Save. */
  pendingReply?: WorkbenchReplyTarget | null;
}

/** 0.317.0: a reply-link target as the edit surface handles it. */
export interface WorkbenchReplyTarget { id: string; title: string; path: string }

export interface WorkbenchCallbacks {
  /** Phase 2 (l) round 3, 0.653.2: resolving to `false` = the split was
   *  refused (the note changed since the window opened), so the window stays
   *  open and keeps what was typed in it. Anything else closes it.
   *  `reply`: as for onSave (0.664.5). */
  onSplitAtLine: (firstLineOfSecondPart: number, nest: boolean, reply?: WorkbenchReplyTarget | null) => void | boolean | Promise<void | boolean>;
  onSplitAtChar: (text: string, charIndex: number, nest: boolean, reply?: WorkbenchReplyTarget | null) => void | boolean | Promise<void | boolean>;
  onSplitMany: (parts: string[], nest: boolean, reply?: WorkbenchReplyTarget | null) => void | boolean | Promise<void | boolean>;
  /** 0.170.0: Edit surface — write the edited body back to the note.
   *  0.317.1: `reply` is the surface's pending reply-link change (see
   *  WorkbenchState.pendingReply); the host writes it AFTER a successful body
   *  save. `undefined` = untouched.
   *  Phase 2 (m) round 1, 0.653.8: resolving to `false` = the save was refused
   *  (the divergence prompt was cancelled, the note's frontmatter was cut
   *  short, an empty body, the note is gone): the window stays open with what
   *  was typed in it. Anything else closes it. */
  onSave: (text: string, reply?: WorkbenchReplyTarget | null) => void | boolean | Promise<void | boolean>;
  /** 0.656.6 (review lows L240): text typed while a save or split was running
   *  (only what was typed then): kept as a plain draft of the note's folder. */
  keepTypedDuring?: (text: string) => void | Promise<void>;
  /** 0.170.1: open the note in a full Obsidian markdown tab (leaves the modal). */
  onOpenExternal?: () => void;
  /** Dismiss the host WITHOUT committing (Cancel / Esc). */
  close: () => void;
  /** Called AFTER a successful commit/save — the host decides what happens (the
   *  modal closes; the popped-out tab runs a countdown then closes + refocuses). */
  onDone: () => void;
  /** Host hook to reflect the current surface in its title. */
  onTitle?: (title: string) => void;
  /** When present, an "Open in a tab" button appears; called with the live state. */
  popOut?: (state: WorkbenchState) => void;
  /** 0.653.23 (review (m) r5 M5): the popped-out tab closed natively (Cmd+W,
   *  the tab ×, quitting) with unsaved text — keep it (as a draft) instead of
   *  dropping it. Absent: the old after-the-fact warning. 0.653.57: also while
   *  it's open (`copy.quiet`), into the same draft each time (`copy.id`). */
  keepOnClose?: (text: string, copy?: KeptCopy, reply?: WorkbenchReplyTarget | null) => void | Promise<void>;
  /** 0.653.57: the text was saved or discarded: that draft goes. */
  dropKept?: (id: string, text: string) => void;
  /** 0.185.0: import a pasted/dropped file as an attachment and return its
   *  `![[wikilink]]` (or null). Wired to the view's `importAttachment` so the
   *  edit/split textarea gets the composer's paste-a-file-as-a-link behaviour. */
  onImportFile?: (file: File) => Promise<string | null>;
  /** 0.317.0: edit surface only — the note's reply link ("Reply to …" chip above
   *  the editor). `current()` = the SAVED target's display title (null = not a
   *  reply). `pick` opens the note picker and hands back the chosen target
   *  WITHOUT writing — the surface keeps it pending (dirty → discard guard) and
   *  passes it to `onSave`. 0.317.1: was write-immediately; the user wants it
   *  gated on Save like the body. */
  reply?: { current: () => string | null; pick: (onPicked: (t: WorkbenchReplyTarget) => void) => void };
  /** 0.355.0: edit surface only — the note's color ("Color" chip below the reply
   *  chip). `current()` = the note's current color hex (null = none). `pick`
   *  opens the shared color picker and APPLIES the choice immediately through the
   *  same code path as the "Set color…" action (undo/palette/aliases included),
   *  then calls back with the applied color so the chip repaints its swatch.
   *  Omitted when the note has no file yet (a brand-new note from the composer). */
  color?: { current: () => string | null; pick: (onApplied: () => void) => void };
  /** 0.357.0: edit surface only — a "History" button that opens this note's edit
   *  history viewer. Omitted when history is off or the note has no file. */
  history?: () => void;
}

/** 0.169.0: the split UI extracted from the modal so it can render into EITHER a
 *  modal or a full leaf ("pop out"). Owns all state + rendering; the host wires
 *  keys to `commit()` / `moveDivider()`. */
/** 0.170.3: case transforms for the edit surface's cycle button. */
function applyCase(s: string, form: "lower" | "upper" | "title" | "sentence"): string {
  switch (form) {
    case "lower": return s.toLowerCase();
    case "upper": return s.toUpperCase();
    case "title": return s.toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    case "sentence": return s.toLowerCase().replace(/(^\s*\w|[.!?]\s+\w)/g, (c) => c.toUpperCase());
  }
}

export class NoteWorkbench {
  private kept = new KeptText();
  private unwatch: () => void = () => { /* set in the constructor */ };
  /** Keep the unsaved text as a draft (kept-text.ts). */
  async keepText(quiet: boolean): Promise<void> {
    const text = this.currentText();
    if (!this.isDirty() || !text.trim()) { this.dropKept(); return; }
    // 0.673.2: closed while it's being written: `write` decides when that's over.
    if (!quiet && this.writing) this.closedText = text;
    await this.kept.save(text, quiet || this.writing, this.keepTo());
  }
  /** 0.677.0 (review lows): with the reply picked here and not saved yet. */
  private keepTo(): KeepTarget {
    const keep = this.cb.keepOnClose, reply = this.pendingReply;
    return { keepOnClose: keep && ((text, copy) => keep(text, copy, reply)), dropKept: this.cb.dropKept, along: reply };
  }
  /** 0.673.2 (review lows): a save or split is running; the window's text when
   *  its tab was closed meanwhile; and what has been written already. */
  private writing = false;
  private closedText: string | null = null;
  private saved: string | null = null;
  /** Run the save or split of `before`. True: done, the window can close. False:
   *  refused, or the window closed meanwhile: then a save that worked keeps only
   *  what was typed since (the tab's close kept all of it, as a second draft),
   *  and one that failed keeps all of it. */
  private async write(before: string, go: () => void | boolean | Promise<void | boolean>): Promise<boolean> {
    const settled = this.kept.hold();
    this.writing = true;
    let ok = false, closed: string | null = null;
    try { ok = (await go()) !== false; }
    finally {
      this.writing = false;
      closed = this.closedText;
      this.closedText = null;
      settled();
      if (closed !== null && !ok) await this.kept.save(closed, false, this.keepTo());
      else if (closed !== null) { this.dropKept(); await this.keepTyped(before, closed); }
    }
    if (!ok || closed !== null || this.destroyed) return false; // closing: `destroy` may come later than this
    await this.keepTypedDuring(before);
    return !this.destroyed;
  }
  keeps(id: string): boolean { return this.kept.has(id); }
  letGo(): void { this.kept.letGo(); }
  private dropKept(): void { this.kept.drop(this.cb); }
  /** 0.656.6 (review lows L240): a save or split took `before`; text typed
   *  while it ran would go when the window then closes. Keep it as a draft
   *  (loudly, so it's said), and let that copy go so closing doesn't drop it. */
  private async keepTypedDuring(before: string): Promise<void> {
    // Again for what's typed while that is being kept. A discard meant it.
    for (let was = before; !this.destroyed; ) {
      const now = this.saved = this.currentText();
      if (now === was) return;
      await this.keepTyped(was, now);
      was = now;
    }
  }
  private async keepTyped(before: string, now: string): Promise<void> {
    if (now === before || !now.trim() || !this.cb.keepTypedDuring) return;
    // Only what was typed then: the rest was just saved or split. (An edit of
    // the saved text itself is kept whole: what changed can't be told apart.)
    const typed = now.startsWith(before) ? leftAfterSend(before, now) : now;
    if (!typed.trim()) return;
    // The write already succeeded, so the window closes either way; say so.
    try { await this.cb.keepTypedDuring(typed); } catch (e) { console.error("Stashpad: couldn't keep text typed during a save", e); notify("Stashpad couldn't keep what you typed while the note was saving. Copy it before closing next time."); }
  }
  private lines: string[];
  private lineCursorIdx: number;
  /** 0.509.0: the full set of line-split markers (see WorkbenchState.splitLines).
   *  `lineCursorIdx` is always a member and marks the active (arrow-nudged) one. */
  private splitLines = new Set<number>();
  private surface: "edit" | "split" = "split";
  private mode: "line" | "cursor" | "preset" | "custom" = "line";
  private presetMode: SplitMode = "paragraphs";
  // 0.275.3: custom-delimiter split. `customRemove` off = nondestructive (the
  // delimiter stays at the end of each piece, e.g. split on "." keeps periods).
  private customDelimiter = "";
  private customRemove = false;
  private nest = false;
  private cursorTextarea: HTMLTextAreaElement | null = null;
  /** 0.317.1: unsaved reply-link change (see WorkbenchState.pendingReply). */
  private pendingReply: WorkbenchReplyTarget | null | undefined = undefined;
  /** 0.185.0: composer-parity autocomplete bound to the live editor textarea.
   *  Recreated on each render (surface/mode switch rebuilds the textarea); the
   *  old instance is detached first so listeners don't leak. */
  private autocomplete: ComposerAutocomplete | null = null;
  private cursorText: string;
  private collapsed: { orig: boolean; changes: boolean; edit: boolean };
  /** 0.302.0: per-render "re-measure a clamped pane" callbacks — run when a
   *  pane becomes visible or its content (the diff) is re-rendered, so the
   *  Show more/less toggle appears only when the content actually overflows. */
  private clampSyncs: Array<() => void> = [];

  constructor(
    private app: App,
    private host: HTMLElement,
    private body: string,
    init: Partial<WorkbenchState>,
    private cb: WorkbenchCallbacks,
  ) {
    // A text box has only plain line breaks: a note saved on Windows counted as
    // edited the moment it was opened (0.671.0, review lows L233).
    this.body = body = body.replace(/\r\n?/g, "\n");
    this.cursorText = init.cursorText ?? body;
    this.collapsed = { orig: Platform.isMobile, changes: Platform.isMobile, edit: false };
    this.lines = body.split("\n");
    this.lineCursorIdx = init.lineCursorIdx ?? Math.max(1, Math.min(this.lines.length - 1, Math.floor(this.lines.length / 2)));
    // 0.509.0: seed the multi-marker set from a popped-out state if present, else
    // the single default divider. Only meaningful when there are ≥2 lines (the
    // line surface is hidden otherwise).
    if (this.lines.length >= 2) {
      const seed = init.splitLines?.length ? init.splitLines : [this.lineCursorIdx];
      for (const n of seed) {
        const c = Math.max(1, Math.min(this.lines.length - 1, Math.round(n)));
        if (Number.isFinite(c)) this.splitLines.add(c);
      }
      if (this.splitLines.size === 0) this.splitLines.add(this.lineCursorIdx);
      if (!this.splitLines.has(this.lineCursorIdx)) this.lineCursorIdx = Math.min(...this.splitLines);
    }
    if (init.mode) this.mode = init.mode;
    else if (this.lines.length < 2) this.mode = "cursor"; // single-line → cursor only
    if (init.presetMode) this.presetMode = init.presetMode;
    if (init.nest != null) this.nest = init.nest;
    if ("pendingReply" in init) this.pendingReply = init.pendingReply;
    if (init.surface) this.surface = init.surface;
    // 0.169.4: wrap Tab focus within the split content — Shift+Tab on the first
    // control jumps to the last, Tab on the last wraps to the first (rather than
    // escaping to the modal × or getting stuck).
    this.host.addEventListener("keydown", (e) => this.onTabKey(e));
    this.render();
    this.unwatch = watchText(this, this.host);
    // 0.691.2 (review lows): opened with unsaved text (popped out of the composer
    // or of the window): its copy went with those, and nothing held it until the
    // next keystroke.
    if (this.isDirty()) void this.keepText(true);
  }

  private visibleFocusables(): HTMLElement[] {
    const sel = 'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
    return Array.from(this.host.querySelectorAll<HTMLElement>(sel)).filter((el) => el.offsetParent !== null);
  }

  private onTabKey(e: KeyboardEvent): void {
    if (e.key !== "Tab") return;
    const items = this.visibleFocusables();
    if (items.length === 0) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (e.shiftKey && active === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && active === last) { e.preventDefault(); first.focus(); }
  }

  /** Snapshot for handoff to the popped-out tab. */
  getState(): WorkbenchState {
    return {
      surface: this.surface,
      mode: this.mode, presetMode: this.presetMode, nest: this.nest,
      cursorText: this.cursorTextarea?.value ?? this.cursorText,
      lineCursorIdx: this.lineCursorIdx,
      splitLines: [...this.splitLines].sort((a, b) => a - b),
      ...(this.pendingReply !== undefined ? { pendingReply: this.pendingReply } : {}),
    };
  }

  /** 0.185.0: give the live editor textarea composer parity — `[[` / `#` / `@`
   *  autocomplete plus paste/drop of files as `![[wikilink]]` attachments. Called
   *  from each textarea-creation site; re-entrant (detaches any prior autocomplete
   *  first, since render() rebuilds the textarea on surface/mode switches). */
  /** 0.336.0: open the formatting inspector for the current editor textarea —
   *  a list of the formatted spans in the note that you can change, remove, or
   *  layer, without hunting for and selecting the text (the mobile pain point). */
  private openFormatInspector(): void {
    const ta = this.cursorTextarea;
    if (!ta) return;
    new FormatInspectorModal(this.app, ta).open();
  }

  /** 0.574.0: does this keydown SAVE the note (vs add a new line)? Only on the
   *  Edit surface: plain Enter saves unless the `editEnterNewline` setting is on.
   *  Shift+Enter is always a new line; ⌘/Ctrl+Enter is the host's commit chord
   *  (handled by the modal scope / tab keydown, not here). Split mode never
   *  saves on Enter — its textarea is for picking a split point. */
  private enterSaves(e: KeyboardEvent): boolean {
    if (this.surface !== "edit" || e.key !== "Enter" || e.isComposing || e.keyCode === 229) return false;
    if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
    return !this.enterNewline();
  }

  /** 0.574.0: this window's Enter mode — the setting, unless the mobile Enter
   *  button flipped it for this window (a phone keyboard has no Shift+Enter, so
   *  without the button a new line would be impossible in the default mode). */
  private enterNewlineOverride: boolean | null = null;
  private enterNewline(): boolean {
    return this.enterNewlineOverride ?? getSettings().editEnterNewline;
  }

  private enhanceTextarea(ta: HTMLTextAreaElement): void {
    this.autocomplete?.detach();
    // 0.202.0: Mod+Enter commits. 0.574.0: on the Edit surface plain Enter saves
    // too (unless editEnterNewline), so list continuation must skip THAT Enter.
    this.autocomplete = new ComposerAutocomplete(this.app, ta, { insertsNewline: (e) => !this.enterSaves(e) });
    this.autocomplete.attach();
    // 0.574.0: Enter-to-save. Bubble phase, so anything that already claimed this
    // Enter (autocomplete pick, list/table continuation, IME) preventDefault'd
    // first and wins.
    ta.addEventListener("keydown", (e) => {
      if (e.defaultPrevented || !this.enterSaves(e)) return;
      e.preventDefault();
      e.stopPropagation();
      // A held-down Enter must not carry into the NEXT queued note's window
      // (the multi-note edit queue opens it ~80ms after this one closes).
      if (e.repeat) return;
      void this.commit();
    });

    // 0.336.0: formatting toolbar above the editor textarea — edit-modal parity
    // with the composer (0.332.0). Inserted before the textarea so it never
    // shrinks it. The "Modify formatting" button opens the inspector, which lets
    // you change/remove/layer formatting WITHOUT fighting text selection.
    if (getSettings().showComposerToolbar && ta.parentElement) {
      // 0.345.2: on the desktop split, the textarea lives inside a flex ROW
      // (.stashpad-edit-wrap = line-number gutter + textarea), so a toolbar
      // inserted as its sibling lands BESIDE the textarea. Render it into the
      // section body ABOVE that wrap instead (still under the "Your edit" header),
      // spanning full width. The mobile tab panel / composer parent is a column,
      // so there the toolbar sits directly above the textarea as before.
      const wrap = ta.parentElement;
      const isEditRow = wrap.classList.contains("stashpad-edit-wrap");
      const host = isEditRow ? (wrap.parentElement ?? wrap) : wrap;
      const anchor: HTMLElement = isEditRow ? wrap : ta;
      Array.from(host.children).forEach((c) => { if (c !== anchor && c.classList.contains("stashpad-composer-toolbar")) c.remove(); });
      const bar = renderFormattingToolbar(host, () => this.cursorTextarea, {
        spoilers: getSettings().spoilerMarkup,
        onInspect: () => this.openFormatInspector(),
        app: this.app,
        snippets: getSettings().snippets,
        toolbarButtons: getSettings().toolbarButtons,
        multiInsert: true, // 0.510.0: insert text at multiple points
        titleFor: () => (this.cursorTextarea?.value ?? this.body).split(/\r?\n/).find((l) => l.trim())?.trim(),
      });
      host.insertBefore(bar, anchor);
    }

    if (!this.cb.onImportFile) return; // no import hook (e.g. new-note composer path) → autocomplete only
    ta.addEventListener("paste", (e) => {
      const data = e.clipboardData;
      if (!data) return;
      // Copied cells go in as a table and formatted text as Markdown, before the
      // files: both can carry a picture of themselves. Same as the composer (view.ts).
      if (pasteTextInto(ta, data, this.app)) {
        e.preventDefault();
        e.stopPropagation();
        this.cursorText = ta.value;
        ta.focus();
        return;
      }
      const out = pastedFiles(data);
      if (out.length === 0) return; // let plain text through natively
      e.preventDefault();
      e.stopPropagation();
      void this.importFilesInto(ta, out);
    });
    ta.addEventListener("dragover", (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes("Files")) return;
      e.preventDefault();
      e.stopPropagation();
      try { e.dataTransfer.dropEffect = "copy"; } catch { /* ignore */ }
    });
    ta.addEventListener("drop", (e) => {
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (files.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      void this.importFilesInto(ta, files);
    });
  }

  /** Detach the autocomplete + its document/vault listeners. Hosts call this on
   *  close so the popup listeners don't outlive the modal/tab. */
  /** 0.207.0: line-number gutter for the editor.
   *
   *  A `<textarea>` has no gutter and no way to ask where a line was drawn, so
   *  the numbers are positioned by MEASUREMENT: a hidden mirror with the
   *  textarea's exact width, font and padding renders each logical line, and
   *  each number is given that line's real height. That's what makes the
   *  numbers stay aligned when a long line SOFT-WRAPS across several rows —
   *  the naive one-row-per-line gutter drifts out of alignment the moment any
   *  line wraps, which in a note editor is immediately.
   *
   *  Desktop only: on a phone the gutter costs width the editor needs more. */
  private attachLineNumbers(wrap: HTMLElement, ta: HTMLTextAreaElement): void {
    if (Platform.isMobile) return;
    if (!getSettings().showEditorLineNumbers) return;
    const doc = wrap.ownerDocument ?? document;
    const gutter = doc.createElement("div");
    gutter.className = "stashpad-edit-gutter";
    gutter.setAttribute("aria-hidden", "true"); // decorative; the text is the content
    wrap.insertBefore(gutter, ta);

    const mirror = doc.createElement("div");
    mirror.className = "stashpad-edit-mirror";
    doc.body.appendChild(mirror);

    const paint = (): void => {
      const cs = getComputedStyle(ta);
      // Match every property that affects where a line breaks.
      mirror.style.font = cs.font;
      mirror.style.letterSpacing = cs.letterSpacing;
      mirror.style.lineHeight = cs.lineHeight;
      mirror.style.paddingLeft = cs.paddingLeft;
      mirror.style.paddingRight = cs.paddingRight;
      mirror.style.width = `${ta.clientWidth}px`;
      mirror.style.tabSize = cs.tabSize;
      gutter.style.paddingTop = cs.paddingTop;
      gutter.style.lineHeight = cs.lineHeight;
      gutter.style.fontSize = cs.fontSize;
      // A DEFINITE height is what makes the gutter scrollable in lockstep: left
      // to stretch, it grows to fit all its numbers, so it never overflows
      // (scrollTop pins at 0 and the numbers desync from a scrolling textarea)
      // AND it drags the whole modal taller on a long note.
      gutter.style.height = `${ta.clientHeight}px`;

      const lines = ta.value.split("\n");
      mirror.empty();
      const rows: HTMLElement[] = [];
      for (const line of lines) {
        const row = mirror.createDiv();
        // A zero-width space keeps an empty line one row tall instead of zero.
        row.textContent = line.length ? line : "\u200b";
        rows.push(row);
      }
      // 0.519.0: measure every row BEFORE touching the gutter. Reading
      // offsetHeight inside the loop below forced a fresh layout per line,
      // because each createDiv + style.height write had just dirtied it. One
      // batched read is a single layout. The heights are the same either way:
      // the mirror is absolutely positioned with a fixed px width, so nothing
      // the gutter does can change where its rows wrap.
      const heights = rows.map((r) => r.offsetHeight);
      gutter.empty();
      for (let i = 0; i < lines.length; i++) {
        const n = gutter.createDiv({ cls: "stashpad-edit-lineno", text: String(i + 1) });
        n.style.height = `${heights[i]}px`;
      }
    };

    const syncScroll = (): void => { gutter.scrollTop = ta.scrollTop; };
    const onInput = (): void => { paint(); syncScroll(); };
    ta.addEventListener("input", onInput);
    ta.addEventListener("scroll", syncScroll);
    // Width changes rewrap every line, so the heights must be remeasured.
    const ro = new ResizeObserver(() => { paint(); syncScroll(); });
    ro.observe(ta);
    window.requestAnimationFrame(paint);

    this.lineNumberCleanups.push(() => {
      ta.removeEventListener("input", onInput);
      ta.removeEventListener("scroll", syncScroll);
      ro.disconnect();
      mirror.remove();
    });
  }

  private lineNumberCleanups: Array<() => void> = [];

  /** The window closed (also a discard): nothing more is kept or inserted. */
  private destroyed = false;
  destroy(): void {
    this.destroyed = true;
    this.unwatch();
    if (this.closedText === null) this.dropKept(); // else `write` settles it
    this.autocomplete?.detach();
    this.autocomplete = null;
    for (const off of this.lineNumberCleanups) { try { off(); } catch { /* ignore */ } }
    this.lineNumberCleanups = [];
  }

  /** 0.168.3: single dispatch for the Split button + Mod+Enter. 0.169.3: awaits the
   *  split, then calls onDone so the host can act once the job is complete.
   *  0.437.0: re-entry guard — on a slow device a second tap before the first
   *  split resolves would run the whole split again and DUPLICATE the output.
   *  Ignore any commit while one is in flight. */
  private committing = false;
  async commit(): Promise<void> {
    if (this.committing) return;
    this.committing = true;
    try {
      if (this.importing.size && !(await this.importsIn())) return;
      if (this.surface === "edit") { await this.saveEdit(); return; }
      if (this.mode === "line") await this.commitLine();
      else if (this.mode === "cursor") await this.commitCursor();
      else if (this.mode === "custom") await this.commitCustom();
      else await this.commitPreset();
    } finally {
      this.committing = false;
    }
  }

  private async commitCustom(): Promise<void> {
    const before = this.splitText();
    const chunks = splitByDelimiter(before, this.customDelimiter, this.customRemove);
    if (chunks.length < 2) { notify("That delimiter wouldn't split this note into more than one part."); return; }
    if (await this.write(before, () => this.cb.onSplitMany(chunks, this.nest, this.pendingReply))) this.cb.onDone();
  }

  /** Phase 2 (m) round 1, 0.653.8: the text the split modes split: the text
   *  as edited in this window. Line, preset and custom splits used to split
   *  `body` (the note as it was when the window opened), so text typed in the
   *  window was thrown away and the window closed with it (only the cursor
   *  split used the edited text). */
  private splitText(): string { return this.cursorTextarea?.value ?? this.cursorText; }

  /** Keep `lines` (what line mode shows and splits) on the edited text: when
   *  it changed, re-cut the lines and keep each marker inside them. */
  private syncLinesToText(): void {
    const next = this.splitText().replace(/\r\n/g, "\n").split("\n");
    if (next.length === this.lines.length && next.every((l, i) => l === this.lines[i])) return;
    this.lines = next;
    const max = this.lines.length - 1;
    const kept = [...this.splitLines].filter((n) => n >= 1 && n <= max);
    this.splitLines.clear();
    for (const n of kept) this.splitLines.add(n);
    if (this.lines.length >= 2) {
      if (this.splitLines.size === 0) this.splitLines.add(Math.max(1, Math.min(max, Math.floor(this.lines.length / 2))));
      if (!this.splitLines.has(this.lineCursorIdx)) this.lineCursorIdx = Math.min(...this.splitLines);
    } else if (this.mode === "line") this.mode = "cursor";
  }

  private async saveEdit(): Promise<void> {
    const ta = this.cursorTextarea;
    if (!ta) return;
    // 0.653.8: a refused save used to close the window anyway (without the
    // unsaved-changes prompt), so the typed text was gone.
    const before = ta.value;
    if (await this.write(before, () => this.cb.onSave(before, this.pendingReply))) this.cb.onDone();
  }

  /** 0.170.5: the current text differs from the note's original body → unsaved.
   *  0.317.1: a pending reply-link change counts too. */
  isDirty(): boolean {
    if (this.saved !== null) return this.currentText() !== this.saved; // 0.673.2: written already, its reply too
    return this.currentText() !== this.body || this.pendingReply !== undefined;
  }
  /** 0.653.23: the text as typed (for keep-on-close). */
  currentText(): string { return this.cursorTextarea?.value ?? this.cursorText; }

  /** 0.170.3: switch surface (Mod+E / Mod+S host shortcuts). No-op if already there. */
  setSurface(s: "edit" | "split"): void {
    if (this.surface === s) return;
    this.surface = s;
    this.render();
  }

  /** Move the line-mode divider by ±1. Returns true if it applied (split
   *  surface, line mode). Returning false lets the key through untouched.
   *
   *  0.202.1: the SURFACE guard is the important one. `mode` defaults to
   *  "line" and is independent of `surface`, so on the EDIT surface ArrowUp/
   *  ArrowDown still reached here, moved an invisible divider, and called
   *  render() — which rebuilds the editor and re-seeds the caret to the END of
   *  the text (edit-surface default). Net effect: pressing ↑ while editing
   *  teleported the cursor to the end instead of moving up a line. The divider
   *  only exists on the split surface; never touch arrows anywhere else. */
  moveDivider(delta: number): boolean {
    if (this.surface !== "split") return false;
    if (this.mode !== "line") return false;
    // 0.509.0: ↑/↓ nudge the ACTIVE marker; the other markers stay put. Refuse to
    // step onto a line that already holds a marker (it would silently merge two).
    const next = Math.max(1, Math.min(this.lines.length - 1, this.lineCursorIdx + delta));
    if (next === this.lineCursorIdx) return true;
    if (this.splitLines.has(next)) return true;
    this.splitLines.delete(this.lineCursorIdx);
    this.splitLines.add(next);
    this.lineCursorIdx = next;
    this.render();
    return true;
  }

  /** 0.509.0: the body carved into segments by the current markers. Each segment
   *  is the run of lines between two adjacent markers (0 and lines.length cap the
   *  ends); blank lines around it and empties dropped. */
  private lineSegments(): string[] {
    const cuts = [...this.splitLines]
      .filter((n) => n >= 1 && n <= this.lines.length - 1)
      .sort((a, b) => a - b);
    const bounds = [0, ...cuts, this.lines.length];
    const segs: string[] = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      segs.push(trimBlock(this.lines.slice(bounds[i], bounds[i + 1]).join("\n")));
    }
    return segs.filter((s) => s.trim().length > 0);
  }

  private async commitLine(): Promise<void> {
    // 0.509.0: every marker is honored at once — the segments route through the
    // one onSplitMany path, so nest applies per-segment exactly like preset/custom.
    this.syncLinesToText();
    const segs = this.lineSegments();
    if (segs.length < 2) { notify("Mark at least one split line to divide the note."); return; }
    const before = this.currentText();
    if (await this.write(before, () => this.cb.onSplitMany(segs, this.nest, this.pendingReply))) this.cb.onDone();
  }

  private async commitCursor(): Promise<void> {
    const ta = this.cursorTextarea;
    if (!ta) return;
    const ch = ta.selectionStart;
    if (ch <= 0 || ch >= ta.value.length) {
      notify("Move the cursor inside the text — neither end can be empty.");
      return;
    }
    // 0.168.0: split the CURRENT (possibly edited) textarea content at the cursor.
    const before = ta.value;
    if (await this.write(before, () => this.cb.onSplitAtChar(before, ch, this.nest, this.pendingReply))) this.cb.onDone();
  }

  private async commitPreset(): Promise<void> {
    const before = this.splitText();
    const chunks = splitIntoChunks(before, this.presetMode);
    if (chunks.length < 2) { notify("That delimiter wouldn't split this note."); return; }
    if (await this.write(before, () => this.cb.onSplitMany(chunks, this.nest, this.pendingReply))) this.cb.onDone();
  }

  private render(): void {
    // The textarea (and its bound autocomplete) is discarded on every rebuild;
    // detach first so listeners don't accumulate. enhanceTextarea re-attaches
    // when the new render creates a cursor textarea.
    this.autocomplete?.detach();
    this.autocomplete = null;
    this.syncLinesToText();
    this.host.empty();
    this.host.toggleClass("stashpad-edit-surface", this.surface === "edit");
    this.cb.onTitle?.(this.surface === "edit" ? "Edit note" : "Split note");
    this.renderSurfaceToggle();
    if (this.surface === "edit") { this.renderEditSurface(); return; }
    this.renderSplitSurface();
  }

  /** 0.170.0: top-level Edit ⇄ Split toggle. Both surfaces share the text buffer,
   *  so edits carry over when you switch and the split acts on what you edited. */
  private renderSurfaceToggle(): void {
    const row = this.host.createDiv({ cls: "stashpad-split-surface" });
    const modKey = Platform.isMacOS ? "⌘" : "Ctrl+";
    const mk = (label: string, s: "edit" | "split", icon: string, key: string): void => {
      const b = row.createEl("button", { cls: "stashpad-split-surface-btn" });
      setIcon(b.createSpan({ cls: "stashpad-split-btn-icon" }), icon);
      b.createSpan({ text: label });
      b.createSpan({ cls: "stashpad-split-kbd-hint", text: `${modKey}${key}` });
      b.toggleClass("is-active", this.surface === s);
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => this.setSurface(s);
    };
    mk("Edit", "edit", "pencil-line", "E");
    mk("Split", "split", "split", "S");
  }

  /** 0.170.0: "Open in a tab" — hand the live state to a full leaf. Only the modal
   *  provides popOut (the tab omits it). */
  /** 0.575.0: action-bar button label. Desktop shows the word; mobile shows the
   *  icon only, so Cancel · Attach · Pop-out · Advanced · Save fit on one row of
   *  a phone. The name stays as the aria-label (screen readers; Obsidian's own
   *  desktop tooltip). Save keeps its word on purpose.
   *  0.575.3: `title` only on the icon-only (mobile) buttons — on desktop it
   *  doubled Obsidian's aria-label tooltip. */
  private actionLabel(b: HTMLElement, text: string, aria: string): void {
    if (Platform.isMobile) { b.setAttr("aria-label", aria); b.title = aria; b.addClass("is-icon-only"); return; }
    // Desktop: exactly as before — the word, plus an aria-label only where it
    // says more than the word (Cancel never had one, so it gets no tooltip).
    if (aria !== text) b.setAttr("aria-label", aria);
    b.createSpan({ text });
  }

  private renderPopOut(actions: HTMLElement): void {
    if (!this.cb.popOut) return;
    const pop = actions.createEl("button", { cls: "stashpad-split-popout-btn" });
    setIcon(pop.createSpan({ cls: "stashpad-split-popout-icon" }), "maximize-2");
    this.actionLabel(pop, "Open in a tab", "Open in a full tab");
    pop.onmousedown = (e) => e.preventDefault();
    pop.onclick = () => { void this.popOutNow(); };
  }
  private async popOutNow(): Promise<void> {
    if (this.committing) return;
    this.committing = true;
    try { if (!this.importing.size || await this.importsIn()) this.cb.popOut!(this.getState()); }
    finally { this.committing = false; }
  }

  /** 0.201.2: leave for Obsidian's editor, SAVING first. The old flow opened
   *  the tab immediately and only then hit the dirty guard — so the discard
   *  prompt appeared over an already-opened (stale) tab. Now: unsaved edits
   *  are written silently, then the up-to-date note opens; no prompt. */
  async openExternalSaving(): Promise<void> {
    if (!this.cb.onOpenExternal || this.committing) return; // 0.673.2: not while a save runs, nor the other way round
    this.committing = true;
    try {
      if (this.importing.size && !(await this.importsIn())) return;
      if (this.isDirty()) {
        const before = this.currentText();
        // 0.653.8: refused: stay, with the typed text. 0.656.6: typed while it saved: kept.
        if (!(await this.write(before, () => this.cb.onSave(before, this.pendingReply)))) return;
      }
    } catch (e) { console.warn("[Stashpad] save-before-open failed", e); notify("Couldn't save the edits — not opening. See console."); return; }
    finally { this.committing = false; }
    this.cb.onOpenExternal();
    this.cb.onDone(); // committing close — the dirty guard must not fire
  }

  /** 0.170.1: leave for a full Obsidian markdown editor tab. */
  private renderOpenExternal(actions: HTMLElement): void {
    if (!this.cb.onOpenExternal) return;
    const b = actions.createEl("button", { cls: "stashpad-split-popout-btn" });
    setIcon(b.createSpan({ cls: "stashpad-split-popout-icon" }), "pencil");
    this.actionLabel(b, "Obsidian editor", "Open in a full Obsidian editor tab (saves your edits first)");
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => { void this.openExternalSaving(); };
  }

  /** Files being imported for this window, whose links aren't in the text yet. */
  private importing = new Set<Promise<void>>();
  /** Import files as attachments and insert their ![[links]] at the caret (this
   *  is an editor: the caret is meaningful): paste, drag and drop, and the Attach
   *  button. 0.691.2 (review lows): one way for all three, and a save, split, pop
   *  out or "Obsidian editor" waits for it (importsIn). */
  private async importFilesInto(ta: HTMLTextAreaElement | null, files: File[]): Promise<void> {
    const imp = this.cb.onImportFile;
    if (!imp || !ta || files.length === 0) return;
    const run = (async (): Promise<void> => {
      let chunk = "";
      for (const f of files) {
        let link: string | null = null;
        try { link = await imp(f); } catch (e) { console.error("[Stashpad] attaching a file failed", e); notify(`Couldn't attach “${f.name}”.`); }
        if (link) chunk += (chunk ? "\n" : "") + link;
      }
      if (chunk) this.insertImported(ta, chunk);
    })();
    this.importing.add(run);
    try { await run; } finally { this.importing.delete(run); }
  }
  /** Wait for the files still being attached. False: the window closed meanwhile.
   *  A save that didn't wait left the link out of the note, and the file unlinked. */
  private async importsIn(): Promise<boolean> {
    notify("This goes on as soon as the attached file is in.");
    while (this.importing.size) await Promise.allSettled([...this.importing]);
    return !this.destroyed;
  }

  /** Insert imported attachment links once the import finished. 0.656.6
   *  (review lows L212): an Edit/Split switch during the import rebuilt the
   *  editor; writing into the old one (then cursorText from it) replaced what
   *  was typed in the new one. So: the editor on screen now, at its caret, or
   *  at the end when it was rebuilt (its caret isn't where the files went). */
  private insertImported(startedIn: HTMLTextAreaElement, chunk: string): void {
    if (this.destroyed) {
      notify("The window closed before the attached file was in. The file was saved, but no note links to it.", 8000);
      return;
    }
    const into = this.cursorTextarea;
    if (!into) { this.cursorText = this.cursorText + (this.cursorText && !this.cursorText.endsWith("\n") ? "\n" : "") + chunk + "\n"; return; }
    const rebuilt = into !== startedIn;
    const start = rebuilt ? into.value.length : into.selectionStart, end = rebuilt ? into.value.length : into.selectionEnd;
    const sep = start > 0 && into.value[start - 1] !== "\n" ? "\n" : "";
    const inserted = sep + chunk + "\n";
    editText(into, start, end, inserted, start + inserted.length);
    this.cursorText = into.value;
    into.focus();
  }

  /** 0.450.0: the Attach (paperclip) button on the edit surface — opens a native
   *  file picker and inserts the chosen files as attachments at the caret. Only
   *  shown when the import hook exists (the edit surface always passes one). */
  private renderAttach(actions: HTMLElement): void {
    if (!this.cb.onImportFile) return;
    const b = actions.createEl("button", { cls: "stashpad-split-popout-btn" });
    setIcon(b.createSpan({ cls: "stashpad-split-popout-icon" }), "paperclip");
    this.actionLabel(b, "Attach", "Attach files (also works via drag-and-drop or paste)");
    b.onmousedown = (e) => e.preventDefault();
    b.onclick = () => {
      const doc = this.host.ownerDocument ?? document;
      const input = doc.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.hide();
      input.onchange = () => {
        const picked = Array.from(input.files ?? []);
        input.remove();
        if (picked.length) void this.importFilesInto(this.cursorTextarea, picked);
      };
      doc.body.appendChild(input);
      input.click();
    };
  }

  /** 0.357.0: a "History" row/button that opens this note's edit history viewer.
   *  Rendered under the color row; omitted when no history callback was passed. */
  private renderHistoryButton(parent: HTMLElement = this.host): void {
    const h = this.cb.history;
    if (!h) return;
    const host = parent.createDiv({ cls: "stashpad-split-history is-rowclickable" });
    host.onmousedown = (e) => e.preventDefault();
    host.onclick = () => h();
    setIcon(host.createSpan({ cls: "stashpad-split-history-icon" }), "history");
    host.createSpan({ cls: "stashpad-split-history-label", text: "History" });
    const btn = host.createEl("button", { cls: "stashpad-split-history-btn", text: "View edits…" });
    btn.setAttr("aria-label", "Open this note's edit history");
    btn.onmousedown = (e) => e.preventDefault();
    btn.onclick = (e) => { e.stopPropagation(); h(); };
  }

  /** 0.170.0: plain editing — the shared Original/Changes/editor sections + a Save. */
  private renderEditSurface(): void {
    // 0.359.0: the three assignment rows share a wrapper. History first (a quick
    // jump), then reply + color. On mobile the wrapper collapses to one row of
    // three buttons (like the edit/split tabs above).
    const assign = this.host.createDiv({ cls: "stashpad-split-assign" });
    this.renderHistoryButton(assign);
    this.renderReplyChip(assign);
    this.renderColorChip(assign);
    this.renderEditorSections();

    // 0.170.3: edit tools — live word/char count + a case-cycle button.
    const tools = this.host.createDiv({ cls: "stashpad-split-edit-tools" });
    const count = tools.createSpan({ cls: "stashpad-split-count" });
    const updateCount = (): void => {
      const t = this.cursorTextarea?.value ?? "";
      const words = (t.trim().match(/\S+/g) || []).length;
      // 0.207.0: lines alongside words/chars. Counted as LOGICAL lines (what
      // you typed), not wrapped rows — matching the gutter beside the editor.
      const lines = t === "" ? 0 : t.split("\n").length;
      count.setText(`${lines} line${lines === 1 ? "" : "s"} · ${words} word${words === 1 ? "" : "s"} · ${t.length} char${t.length === 1 ? "" : "s"}`);
    };
    const caseBtn = tools.createEl("button", { cls: "stashpad-split-case-btn" });
    setIcon(caseBtn.createSpan({ cls: "stashpad-split-btn-icon" }), "case-sensitive");
    caseBtn.createSpan({ text: "Case" });
    caseBtn.setAttr("aria-label", "Cycle case of the selection (or all text): lower → UPPER → Title → Sentence");
    caseBtn.onmousedown = (e) => e.preventDefault();
    caseBtn.onclick = () => this.cycleCase(updateCount);
    this.cursorTextarea?.addEventListener("input", updateCount);
    updateCount();

    const help = this.host.createDiv({ cls: "stashpad-split-help" });
    // Help line + Save hint follow this window's Enter mode; paintEnterMode()
    // repaints them in place when the mobile button flips it.
    const paintHelp = (): void => {
      if (Platform.isPhone) return;
      help.setText(!this.enterNewline()
        ? "Edit the note, then Save.  ·  Enter or Save to write, Shift+Enter for a new line  ·  ⌘/Ctrl+S → Split  ·  Esc discards."
        : "Edit the note, then Save.  ·  ⌘/Ctrl+Enter or Save to write  ·  ⌘/Ctrl+S → Split  ·  Esc discards.");
    };
    paintHelp();
    const actions = this.host.createDiv({ cls: "stashpad-split-actions" });
    const cancel = actions.createEl("button", { cls: "stashpad-split-cancel-btn" });
    setIcon(cancel.createSpan({ cls: "stashpad-split-btn-icon" }), "x");
    this.actionLabel(cancel, "Cancel", "Cancel");
    cancel.createSpan({ cls: "stashpad-split-esc-hint", text: " (Esc)" });
    cancel.onmousedown = (e) => e.preventDefault();
    cancel.onclick = () => this.cb.close();
    this.renderAttach(actions); // 0.450.0
    this.renderPopOut(actions);
    this.renderOpenExternal(actions);
    const right = actions.createDiv({ cls: "stashpad-split-actions-right" });
    // 0.574.0: mobile Enter-mode button (same icons as the composer's). A phone
    // keyboard can't send Shift+Enter, so this is how you get a new line there
    // while Enter saves. Applies to this window only; the setting is untouched.
    // Updated IN PLACE (no re-render), so the caret, selection, scroll and the
    // textarea's undo history all survive the tap.
    const enterBtn = Platform.isMobile ? right.createEl("button", { cls: "stashpad-split-enter-mode-btn" }) : null;
    if (enterBtn) {
      enterBtn.onmousedown = (e) => e.preventDefault();
      enterBtn.onclick = () => {
        this.enterNewlineOverride = !this.enterNewline();
        paintEnterMode();
        this.cursorTextarea?.focus({ preventScroll: true });
      };
    }
    const saveBtn = right.createEl("button", { cls: "stashpad-split-confirm-btn mod-cta" });
    setIcon(saveBtn.createSpan({ cls: "stashpad-split-btn-icon" }), "save");
    saveBtn.createSpan({ text: "Save" });
    const saveHint = saveBtn.createSpan({ cls: "stashpad-split-esc-hint" });
    saveBtn.onmousedown = (e) => e.preventDefault();
    saveBtn.onclick = () => void this.commit();
    const paintEnterMode = (): void => {
      const enterSaves = !this.enterNewline();
      paintHelp();
      saveHint.setText(enterSaves ? " (↵)" : Platform.isMacOS ? " (⌘↵)" : " (Ctrl+↵)");
      if (!enterBtn) return;
      enterBtn.empty();
      setIcon(enterBtn, enterSaves ? "corner-down-left" : "arrow-big-down-dash");
      const label = enterSaves ? "Return saves (tap so Return adds a new line)" : "Return adds a new line (tap so Return saves)";
      enterBtn.setAttr("aria-label", label);
      enterBtn.title = label;
    };
    paintEnterMode();
  }

  /** 0.317.0: "Reply to …" chip on the edit surface (see WorkbenchCallbacks.reply).
   *  0.317.1: changes are PENDING until Save (and make the surface dirty). */
  private renderReplyChip(parent: HTMLElement = this.host): void {
    const r = this.cb.reply;
    if (!r) return;
    const host = parent.createDiv({ cls: "stashpad-split-reply is-rowclickable" });
    // 0.357.0: the WHOLE row picks the reply target (no aiming for the button);
    // the secondary buttons stopPropagation so they don't also fire the pick.
    const doPick = (): void => r.pick((t) => { this.pendingReply = t; paint(); });
    host.onmousedown = (e) => e.preventDefault();
    host.onclick = doPick;
    const paint = (): void => {
      host.empty();
      const saved = r.current();
      const pending = this.pendingReply;
      const cur = pending === undefined ? saved : (pending ? pending.title : null);
      host.toggleClass("is-reply", !!cur);
      host.toggleClass("is-pending", pending !== undefined);
      setIcon(host.createSpan({ cls: "stashpad-split-reply-icon" }), "reply");
      host.createSpan({ cls: "stashpad-split-reply-label", text: cur ? "Reply to" : "Not a reply" });
      if (cur) host.createSpan({ cls: "stashpad-split-reply-title", text: cur });
      if (pending !== undefined) host.createSpan({ cls: "stashpad-split-reply-pending", text: "unsaved" });
      const change = host.createEl("button", { cls: "stashpad-split-reply-btn", text: cur ? "Change\u2026" : "Make a reply\u2026" });
      change.setAttr("aria-label", "Pick the note this one replies to (applied on Save)");
      change.onmousedown = (e) => e.preventDefault();
      change.onclick = (e) => { e.stopPropagation(); doPick(); };
      if (cur) {
        const x = host.createEl("button", { cls: "stashpad-split-reply-btn", text: "Remove" });
        x.setAttr("aria-label", "Remove the reply link (applied on Save)");
        x.onmousedown = (e) => e.preventDefault();
        x.onclick = (e) => { e.stopPropagation(); this.pendingReply = null; paint(); };
      }
      if (pending !== undefined) {
        const rv = host.createEl("button", { cls: "stashpad-split-reply-btn", text: "Revert" });
        rv.setAttr("aria-label", "Drop the unsaved reply-link change");
        rv.onmousedown = (e) => e.preventDefault();
        rv.onclick = (e) => { e.stopPropagation(); this.pendingReply = undefined; paint(); };
      }
    };
    paint();
  }

  /** 0.355.0: "Color" chip on the edit surface, directly under the reply chip.
   *  Shows the note's current color swatch and opens the shared color picker
   *  (see WorkbenchCallbacks.color). Unlike the reply chip, a color pick APPLIES
   *  immediately (through the same undo-backed set-color path), so there is no
   *  pending/unsaved state — the chip just repaints its swatch on apply. */
  private renderColorChip(parent: HTMLElement = this.host): void {
    const c = this.cb.color;
    if (!c) return;
    const host = parent.createDiv({ cls: "stashpad-split-color is-rowclickable" });
    // 0.357.0: the whole row opens the color picker (no aiming for the button).
    const doPick = (): void => c.pick(() => paint());
    host.onmousedown = (e) => e.preventDefault();
    host.onclick = doPick;
    const paint = (): void => {
      host.empty();
      const cur = c.current();
      host.toggleClass("is-color", !!cur);
      const icon = host.createSpan({ cls: "stashpad-split-color-icon" });
      setIcon(icon, "palette");
      const swatch = host.createSpan({ cls: "stashpad-split-color-swatch" });
      if (cur) swatch.style.setProperty("background-color", cur);
      else swatch.addClass("is-empty");
      host.createSpan({ cls: "stashpad-split-color-label", text: cur ? "Color" : "No color" });
      const change = host.createEl("button", { cls: "stashpad-split-color-btn", text: cur ? "Change…" : "Set color…" });
      change.setAttr("aria-label", "Pick a color for this note");
      change.onmousedown = (e) => e.preventDefault();
      change.onclick = (e) => { e.stopPropagation(); doPick(); };
    };
    paint();
  }

  private caseCycleIndex = 0;
  private cycleCase(after: () => void): void {
    const ta = this.cursorTextarea;
    if (!ta) return;
    const hasSel = ta.selectionStart !== ta.selectionEnd;
    const start = hasSel ? ta.selectionStart : 0;
    const end = hasSel ? ta.selectionEnd : ta.value.length;
    const seg = ta.value.slice(start, end);
    const forms = ["lower", "upper", "title", "sentence"] as const;
    const form = forms[this.caseCycleIndex % forms.length];
    this.caseCycleIndex += 1;
    const out = applyCase(seg, form);
    ta.focus();
    editText(ta, start, end, out, start, start + out.length); // its input event refreshes diff + count
    this.cursorText = ta.value;
    after();
    ta.focus();
  }

  private renderSplitSurface(): void {
    // 0.168.3: mode selection — one segmented row across ALL split methods. Line /
    // Cursor place a single divider you position; the preset methods (Each line /
    // Paragraphs / Headings) auto-split into many. Every method now SELECTS a mode
    // and PREVIEWS below; the one bottom Split button commits — no more instant,
    // inconsistent quick-splits. A greyed preset shows no count (a count of 1 means
    // "can't split", which read as noise).
    const modeRow = this.host.createDiv({ cls: "stashpad-split-modes" });
    const modeBtn = (label: string, active: boolean, onPick: () => void, icon: string, disabled = false): void => {
      const b = modeRow.createEl("button", { cls: "stashpad-split-mode-btn" });
      setIcon(b.createSpan({ cls: "stashpad-split-btn-icon" }), icon);
      b.createSpan({ text: label });
      b.toggleClass("is-active", active);
      b.disabled = disabled;
      b.onmousedown = (e) => e.preventDefault();
      if (!disabled) b.onclick = onPick;
    };
    if (this.lines.length >= 2) {
      modeBtn("Line", this.mode === "line", () => { this.mode = "line"; this.render(); }, "separator-horizontal");
    }
    modeBtn("Cursor", this.mode === "cursor", () => { this.mode = "cursor"; this.render(); }, "text-cursor-input");
    const presetIcon: Record<SplitMode, string> = { lines: "list", paragraphs: "pilcrow", headings: "heading" };
    (["lines", "paragraphs", "headings"] as SplitMode[]).forEach((m) => {
      const n = splitIntoChunks(this.splitText(), m).length;
      const disabled = n < 2;
      // 0.168.4: shorter label for the paragraph split in this modal only (the
      // shared SPLIT_MODE_LABELS is still used by menus/settings).
      const base = m === "paragraphs" ? "Blank line(s)" : SPLIT_MODE_LABELS[m];
      const label = disabled ? base : `${base} (${n})`;
      modeBtn(label, this.mode === "preset" && this.presetMode === m,
        () => { this.mode = "preset"; this.presetMode = m; this.render(); }, presetIcon[m], disabled);
    });
    // 0.275.3: split on a custom symbol/string you type.
    modeBtn("Custom", this.mode === "custom", () => { this.mode = "custom"; this.render(); }, "scissors");

    // Preview for the active mode.
    if (this.mode === "line") this.renderLineMode();
    else if (this.mode === "cursor") this.renderEditorSections();
    else if (this.mode === "custom") this.renderCustomMode();
    else this.renderPresetMode();

    const help = this.host.createDiv({ cls: "stashpad-split-help" });
    const setHelp = (): void => {
      // 0.168.4: hidden on PHONE (cramped, no keyboard); shown on tablet/iPad +
      // desktop (someone may pair a keyboard). Esc + Tab hints dropped (Esc has the
      // false-button by the ×; Tab now just cycles focus). Nest phrased by result.
      if (Platform.isPhone) { help.hide(); return; }
      help.show();
      // 0.509.0: nest now DECOMPOSES each part — its first line becomes the note,
      // its other lines become that note's children (never pulling in the next
      // part). Same phrasing for a single cut or many.
      const nest = this.nest
        ? "Each part's first line becomes a note; its other lines nest beneath it."
        : "Each part becomes one note.";
      const confirm = "⌘/Ctrl+Enter or Split to confirm";
      help.setText(
        this.mode === "line" ? `Click lines to add/remove split points (${this.splitLines.size})  ·  ↑/↓ nudge the last  ·  ${confirm}  ·  ${nest}`
        : this.mode === "cursor" ? `Click or arrow to position the cursor  ·  ${confirm}  ·  ${nest}`
        : `Preview of the resulting parts  ·  ${confirm}  ·  ${nest}`);
    };
    setHelp();

    // 0.168.3: bottom action bar — Cancel on the left; Nest checkbox + primary
    // Split on the right. One confirm for every mode.
    const actions = this.host.createDiv({ cls: "stashpad-split-actions" });
    // 0.168.5: Cancel IS the escape action, so it carries the Esc hint (the separate
    // corner chip was redundant with both Cancel and the ×).
    const cancel = actions.createEl("button", { cls: "stashpad-split-cancel-btn" });
    setIcon(cancel.createSpan({ cls: "stashpad-split-btn-icon" }), "x");
    this.actionLabel(cancel, "Cancel", "Cancel");
    cancel.createSpan({ cls: "stashpad-split-esc-hint", text: " (Esc)" });
    cancel.onmousedown = (e) => e.preventDefault();
    cancel.onclick = () => this.cb.close();
    this.renderPopOut(actions);
    this.renderOpenExternal(actions);

    const right = actions.createDiv({ cls: "stashpad-split-actions-right" });
    const nestWrap = right.createEl("label", { cls: "stashpad-split-nest" });
    const nestCb = nestWrap.createEl("input", { type: "checkbox" });
    nestCb.checked = this.nest;
    // 0.576.0: on mobile the short label "Nest" keeps the Split row on one line
    // of a phone (the full label wrapped it); the full meaning stays in the
    // aria-label and, on mobile, the title (long-press).
    nestWrap.createSpan({ text: Platform.isMobile ? "Nest" : "Nest lines under each part" });
    nestWrap.setAttr("aria-label", "Nest lines under each part: each part's first line becomes a note and its remaining lines become that note's children");
    if (Platform.isMobile) nestWrap.title = "Nest lines under each part";
    // Update just the help line — a full re-render would drop the cursor caret.
    nestCb.onchange = () => { this.nest = nestCb.checked; setHelp(); };

    const splitCount = this.mode === "preset" ? splitIntoChunks(this.splitText(), this.presetMode).length
      : this.mode === "custom" ? splitByDelimiter(this.splitText(), this.customDelimiter, this.customRemove).length
      : this.mode === "line" ? this.lineSegments().length : 0;
    const splitBtn = right.createEl("button", { cls: "stashpad-split-confirm-btn mod-cta" });
    setIcon(splitBtn.createSpan({ cls: "stashpad-split-btn-icon" }), "split");
    splitBtn.createSpan({ text: (this.mode === "preset" || this.mode === "custom" || this.mode === "line") && splitCount >= 2 ? `Split into ${splitCount}` : "Split" });
    splitBtn.onmousedown = (e) => e.preventDefault(); // don't blur the textarea
    splitBtn.onclick = () => this.commit();
  }

  private renderPresetMode(): void {
    const chunks = splitIntoChunks(this.splitText(), this.presetMode);
    const list = this.host.createDiv({ cls: "stashpad-split-preset-list" });
    if (chunks.length < 2) {
      list.createDiv({ cls: "stashpad-split-empty", text: "This delimiter wouldn't split the note into more than one part." });
      return;
    }
    chunks.forEach((c, i) => {
      const card = list.createDiv({ cls: "stashpad-split-part-card" });
      const head = card.createDiv({ cls: "stashpad-split-part-num" });
      head.createSpan({ cls: "stashpad-split-part-title", text: `Part ${i + 1}` });
      head.appendChild(this.makeCopyButton(() => c, `Copy part ${i + 1}`));
      card.createDiv({ cls: "stashpad-split-part-body", text: c });
    });
  }

  /** 0.275.3: custom-delimiter split UI — a text box for the symbol/string, a
   *  "remove it on split" toggle (off = keep the delimiter in each note), and a
   *  live preview. Repaints in place on input so the field keeps focus. */
  private renderCustomMode(): void {
    const wrap = this.host.createDiv({ cls: "stashpad-split-custom" });
    const row = wrap.createDiv({ cls: "stashpad-split-custom-row" });
    const input = row.createEl("input", { type: "text", cls: "stashpad-split-custom-input", attr: { placeholder: "Split on…  (e.g. .  or  —  or any text)" } });
    input.value = this.customDelimiter;
    const rmWrap = row.createEl("label", { cls: "stashpad-split-custom-rm" });
    const rmCb = rmWrap.createEl("input", { type: "checkbox" });
    rmCb.checked = this.customRemove;
    rmWrap.createSpan({ text: "Remove it on split" });
    const list = wrap.createDiv({ cls: "stashpad-split-preset-list" });
    const paint = (): void => {
      this.customDelimiter = input.value;
      this.customRemove = rmCb.checked;
      const chunks = splitByDelimiter(this.splitText(), this.customDelimiter, this.customRemove);
      list.empty();
      if (!this.customDelimiter) {
        list.createDiv({ cls: "stashpad-split-empty", text: "Type a symbol or text to split on. It stays in each note unless you tick “Remove it on split”." });
      } else if (chunks.length < 2) {
        list.createDiv({ cls: "stashpad-split-empty", text: "That delimiter wouldn't split the note into more than one part." });
      } else {
        chunks.forEach((c, i) => {
          const card = list.createDiv({ cls: "stashpad-split-part-card" });
          const head = card.createDiv({ cls: "stashpad-split-part-num" });
          head.createSpan({ cls: "stashpad-split-part-title", text: `Part ${i + 1}` });
          head.appendChild(this.makeCopyButton(() => c, `Copy part ${i + 1}`));
          card.createDiv({ cls: "stashpad-split-part-body", text: c });
        });
      }
      const btn = this.host.querySelector(".stashpad-split-confirm-btn span:last-child");
      if (btn) btn.setText(chunks.length >= 2 ? `Split into ${chunks.length}` : "Split");
    };
    input.oninput = paint;
    rmCb.onchange = paint;
    paint();
    window.setTimeout(() => input.focus(), 0);
  }

  private renderLineMode(): void {
    const list = this.host.createDiv({ cls: "stashpad-split-list" });
    let activeDivider: HTMLElement | null = null;
    for (let i = 0; i < this.lines.length; i++) {
      // 0.509.0: a divider is drawn BEFORE every line that holds a marker (a
      // marker "splits before line i"). Any number of markers can be set at once.
      if (this.splitLines.has(i)) {
        const d = list.createDiv({ cls: "stashpad-split-divider", text: "── split here ──" });
        const isActive = i === this.lineCursorIdx;
        d.toggleClass("is-active", isActive);
        if (isActive) activeDivider = d;
        d.setAttr("aria-label", "Remove this split point");
        // Click a divider to clear just that split point.
        d.onclick = (e) => {
          e.stopPropagation();
          this.splitLines.delete(i);
          if (this.lineCursorIdx === i && this.splitLines.size) this.lineCursorIdx = Math.min(...this.splitLines);
          this.render();
        };
      }
      const ln = list.createDiv({ cls: "stashpad-split-line" });
      ln.createSpan({ cls: "stashpad-split-lineno", text: String(i + 1) });
      ln.createSpan({ cls: "stashpad-split-text", text: this.lines[i] || " " });
      // Tap-to-toggle: clicking a line toggles a marker BELOW it — the clicked
      // line ends a segment, so the next one starts at the following line (i + 1).
      // Clicking again removes it. Natural reading: "split after this line".
      ln.onclick = () => {
        const target = i + 1;
        if (target < 1 || target > this.lines.length - 1) return; // can't split after the last line
        if (this.splitLines.has(target)) {
          this.splitLines.delete(target);
          if (this.lineCursorIdx === target && this.splitLines.size) this.lineCursorIdx = Math.min(...this.splitLines);
        } else {
          this.splitLines.add(target);
          this.lineCursorIdx = target; // the just-added marker becomes the active one
        }
        this.render();
      };
    }
    // Center the active divider after a (re)render so you keep context both above
    // AND below it — and so nudging it with ↑/↓ doesn't snap it off-screen.
    if (activeDivider) window.requestAnimationFrame(() => activeDivider.scrollIntoView({ block: "center" }));
  }

  /** 0.168.2: a framed section with a tucked header that is itself the
   *  expand/collapse button (whole header tappable). Returns the section + its
   *  body host. Collapsed state is read/written on `this.collapsed[key]` so it
   *  persists across re-renders. */
  private buildSplitSection(host: HTMLElement, key: "orig" | "changes" | "edit", label: string): { section: HTMLElement; body: HTMLElement } {
    const section = host.createDiv({ cls: `stashpad-split-section stashpad-split-${key}` });
    const header = section.createEl("button", { cls: "stashpad-split-section-header" });
    header.setAttr("type", "button");
    const chev = header.createSpan({ cls: "stashpad-split-chevron" });
    setIcon(chev, "chevron-down");
    header.createSpan({ cls: "stashpad-split-section-title", text: label });
    const body = section.createDiv({ cls: "stashpad-split-section-body" });
    const apply = (): void => {
      section.toggleClass("is-collapsed", this.collapsed[key]);
      header.setAttr("aria-expanded", String(!this.collapsed[key]));
    };
    header.onmousedown = (e) => e.preventDefault(); // don't blur the textarea
    header.onclick = (e) => { e.preventDefault(); this.collapsed[key] = !this.collapsed[key]; apply(); };
    apply();
    return { section, body };
  }

  /** 0.302.0: cap a read-only pane (Original / Changes) to ~2 lines by default,
   *  with a "Show more / Show less" toggle that expands it to full height. Long
   *  notes made these panes wall-of-text; this keeps them glanceable. The toggle
   *  hides itself when the content already fits in 2 lines (so a short note gets
   *  no pointless control). `sync()` is pushed onto this.clampSyncs so callers
   *  can re-measure after the pane becomes visible or its content re-renders. */
  private addPaneClamp(section: HTMLElement, paneBody: HTMLElement): void {
    let expanded = false;
    paneBody.addClass("stashpad-pane-clampable", "is-clamped");
    const toggle = section.createEl("button", { cls: "stashpad-pane-clamp-toggle", attr: { type: "button" } });
    const applyState = (): void => {
      paneBody.toggleClass("is-clamped", !expanded);
      toggle.setText(expanded ? "Show less" : "Show more");
      toggle.setAttr("aria-expanded", String(expanded));
    };
    const sync = (): void => {
      // Overflow can only be measured while clamped; when expanded we keep the
      // toggle so the user can collapse again.
      const overflows = expanded || (paneBody.scrollHeight - paneBody.clientHeight > 2);
      toggle.toggleClass("is-hidden", !overflows);
    };
    toggle.onmousedown = (e) => e.preventDefault(); // don't blur the textarea
    toggle.onclick = (e) => { e.preventDefault(); e.stopPropagation(); expanded = !expanded; applyState(); sync(); };
    applyState();
    this.clampSyncs.push(sync);
    window.requestAnimationFrame(sync);
  }

  /** 0.169.1: a copy-to-clipboard icon button. `onmousedown`/`stopPropagation` keep
   *  it from toggling a collapse header or blurring the textarea. */
  private makeCopyButton(getText: () => string, label: string, cls = "stashpad-split-copy-btn"): HTMLButtonElement {
    const btn = createEl("button", { cls });
    setIcon(btn, "copy");
    btn.setAttr("aria-label", label);
    btn.onmousedown = (e) => e.preventDefault();
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const text = getText();
      void navigator.clipboard?.writeText(text).then(
        () => notify("Copied to clipboard."),
        () => notify("Couldn't access the clipboard."),
      );
    };
    return btn;
  }

  private renderEditorSections(): void {
    // 0.177.0: mobile gets a compact TABBED layout — the Original / Changes / edit
    // panels share one space (one visible at a time) so they don't stack and blow
    // the modal past the keyboard. Desktop keeps the stacked collapsible sections.
    if (Platform.isMobile) { this.renderEditorTabbed(); return; }
    this.clampSyncs = []; // fresh set per render (this method re-runs on mode toggles)
    // 0.168.1/0.168.2: when the text has been edited, a read-only ORIGINAL section
    // and a read-only word-level DIFF section appear above the editor. All three are
    // consistent collapsible framed sections (whole header = the toggle button).
    const orig = this.buildSplitSection(this.host, "orig", "Original — will be replaced");
    const origPane = orig.body.createDiv({ cls: "stashpad-split-panel-body", text: this.body });
    // 0.302.0: cap Original to ~2 lines by default with a Show more/less toggle.
    this.addPaneClamp(orig.section, origPane);
    // 0.169.1: copy the original text (the header is a full-width collapse button,
    // so the copy button overlays its right edge as a section sibling).
    orig.section.appendChild(this.makeCopyButton(() => this.body, "Copy the original text", "stashpad-split-copy-btn stashpad-split-section-copy"));

    const changes = this.buildSplitSection(this.host, "changes", "Changes");
    const diffBody = changes.body.createDiv({ cls: "stashpad-split-panel-body stashpad-split-diff-body" });
    // 0.302.0: same 2-line clamp on the diff pane.
    this.addPaneClamp(changes.section, diffBody);

    const edit = this.buildSplitSection(this.host, "edit", this.surface === "edit" ? "Your edit" : "Your edit — the split uses this");
    const editWrap = edit.body.createDiv({ cls: "stashpad-edit-wrap" });
    const ta = editWrap.createEl("textarea", { cls: "stashpad-split-cursor-ta", attr: { spellcheck: "true" } });
    // Seed from the persisted (possibly edited) text so toggling modes doesn't
    // discard edits; the split acts on exactly what's shown here.
    ta.value = this.cursorText;
    ta.readOnly = false;
    this.cursorTextarea = ta;
    this.enhanceTextarea(ta);
    this.attachLineNumbers(editWrap, ta);

    const renderDiff = (): void => {
      diffBody.empty();
      for (const part of splitWordDiff(this.body, ta.value)) {
        const cls = part.t === "ins" ? "stashpad-diff-ins" : part.t === "del" ? "stashpad-diff-del" : "stashpad-diff-eq";
        diffBody.createSpan({ cls, text: part.s });
      }
    };
    const syncEdited = (): void => {
      const edited = ta.value !== this.body;
      orig.section.toggle(edited);
      changes.section.toggle(edited);
      if (edited) {
        renderDiff();
        // 0.302.0: panes just became visible / the diff changed — re-measure so the
        // clamp toggles reflect the real overflow (a hidden pane measures as 0).
        window.requestAnimationFrame(() => this.clampSyncs.forEach((s) => s()));
      }
    };

    // Auto-size the textarea to fit content. Cap at 3 lines on mobile,
    // 12 lines on desktop. Recomputed on input in case the user edits.
    const lineHeight = parseFloat(getComputedStyle(ta).lineHeight) || 22;
    // 0.170.3: the Edit surface is a real writing space — let the editor grow much
    // taller than in Split mode (where it stays compact next to the split controls).
    const maxLines = this.surface === "edit" ? (Platform.isMobile ? 10 : 40) : (Platform.isMobile ? 3 : 12);
    const minLines = 2;
    const fit = (): void => {
      ta.setCssStyles({ height: "" }); // back to its content height, to measure
      // 0.184.0: also cap at ~half the window height so hitting Enter can't grow
      // the editor until it pushes the action bar off-screen; it scrolls past that.
      const cap = Math.min(lineHeight * maxLines + 16, Math.round(window.innerHeight * 0.5));
      const needed = Math.min(ta.scrollHeight, cap);
      ta.setCssStyles({ height: `${Math.max(needed, lineHeight * minLines + 16)}px` });
    };
    // Set the initial edited-state synchronously (doesn't need layout) so the
    // panels are correctly hidden on a fresh/unedited cursor render — the rAF-only
    // path didn't reliably stick. fit() still runs in the rAF (needs layout).
    syncEdited();
    window.requestAnimationFrame(() => {
      fit();
      ta.focus();
      // Edit surface: cursor at END (you're continuing the note). Split cursor
      // mode: middle (you're picking a split point).
      const pos = this.surface === "edit" ? ta.value.length : Math.floor(ta.value.length / 2);
      ta.setSelectionRange(pos, pos);
    });
    ta.addEventListener("input", () => { this.cursorText = ta.value; fit(); syncEdited(); });
  }

  /** 0.177.0: mobile tabbed editor. One panel visible at a time — "Your edit"
   *  (the textarea), plus "Original" and "Changes" tabs that appear once the text
   *  differs. Keeps the modal short so it never grows past the on-screen keyboard;
   *  the textarea is hard-capped and scrolls. */
  private renderEditorTabbed(): void {
    const wrap = this.host.createDiv({ cls: "stashpad-split-tabs" });
    const tabBar = wrap.createDiv({ cls: "stashpad-split-tabbar" });
    const bodyHost = wrap.createDiv({ cls: "stashpad-split-tabbody" });

    // Edit panel (the live textarea).
    const editPanel = bodyHost.createDiv({ cls: "stashpad-split-tabpanel stashpad-split-tabpanel-edit" });
    const ta = editPanel.createEl("textarea", { cls: "stashpad-split-cursor-ta", attr: { spellcheck: "true" } });
    ta.value = this.cursorText;
    ta.readOnly = false;
    this.cursorTextarea = ta;
    this.enhanceTextarea(ta);

    // Original (read-only). 0.183.3: copy button in a right-aligned bar ABOVE the
    // text (it used to overlay the text's right edge as a full-height strip).
    const origPanel = bodyHost.createDiv({ cls: "stashpad-split-tabpanel" });
    const origCopyBar = origPanel.createDiv({ cls: "stashpad-split-tab-copybar" });
    origCopyBar.appendChild(this.makeCopyButton(() => this.body, "Copy the original text", "stashpad-split-copy-btn stashpad-split-tab-copy"));
    origPanel.createDiv({ cls: "stashpad-split-panel-body", text: this.body });

    // Changes (word diff).
    const changesPanel = bodyHost.createDiv({ cls: "stashpad-split-tabpanel" });
    const diffBody = changesPanel.createDiv({ cls: "stashpad-split-panel-body stashpad-split-diff-body" });

    const tabs = [
      { key: "edit", label: this.surface === "edit" ? "Your edit" : "Edit", panel: editPanel },
      { key: "orig", label: "Original", panel: origPanel },
      { key: "changes", label: "Changes", panel: changesPanel },
    ];
    const btns: Record<string, HTMLElement> = {};
    let active = "edit";
    const showTab = (key: string): void => {
      active = key;
      for (const t of tabs) {
        t.panel.toggleClass("is-active", t.key === key);
        btns[t.key]?.toggleClass("is-active", t.key === key);
      }
      if (key === "edit") ta.focus();
    };
    for (const t of tabs) {
      const b = tabBar.createEl("button", { cls: "stashpad-split-tab", text: t.label });
      b.onmousedown = (e) => e.preventDefault();
      b.onclick = () => showTab(t.key);
      btns[t.key] = b;
    }

    const renderDiff = (): void => {
      diffBody.empty();
      for (const part of splitWordDiff(this.body, ta.value)) {
        const cls = part.t === "ins" ? "stashpad-diff-ins" : part.t === "del" ? "stashpad-diff-del" : "stashpad-diff-eq";
        diffBody.createSpan({ cls, text: part.s });
      }
    };
    const syncEdited = (): void => {
      const edited = ta.value !== this.body;
      btns.orig.toggleClass("is-hidden", !edited);
      btns.changes.toggleClass("is-hidden", !edited);
      if (edited) renderDiff();
      // If the visible tab just got hidden (text reverted to original), fall back.
      if (!edited && (active === "orig" || active === "changes")) showTab("edit");
    };

    // 0.183.0: the editor FILLS the fixed-height modal (flex, via CSS) and scrolls
    // internally — no explicit line cap. With the modal at a fixed height it can't
    // grow past the keyboard anyway, so filling looks better than a hard cap that
    // leaves an empty gap under a short note.
    syncEdited();
    showTab("edit");
    window.requestAnimationFrame(() => {
      ta.focus();
      const pos = this.surface === "edit" ? ta.value.length : Math.floor(ta.value.length / 2);
      ta.setSelectionRange(pos, pos);
    });
    ta.addEventListener("input", () => { this.cursorText = ta.value; syncEdited(); });
  }
}

/** Callbacks a split host is handed (the host fills in `close`/`onDone`/`onTitle`). */
export type WorkbenchCommandCallbacks = Omit<WorkbenchCallbacks, "close" | "onDone" | "onTitle">;

export const WORKBENCH_VIEW_TYPE = "stashpad-split-view";

/** 0.169.0: thin modal host around NoteWorkbench. */
export class NoteWorkbenchModal extends Modal {
  private ui: NoteWorkbench | null = null;
  /** 0.170.5: set when the close is intentional (Save/Split done, or pop-out) so the
   *  unsaved-edits guard is skipped. */
  private committing = false;
  /** 0.276.8: fired once when the modal actually closes (Save, Split, or a
   *  confirmed discard) — the multi-note edit queue uses it to advance to the
   *  next note whether this one was saved or dismissed. */
  private onClosed?: () => void;
  constructor(app: App, private body: string, private cbs: WorkbenchCommandCallbacks, private init: Partial<WorkbenchState> = {}, onClosed?: () => void) {
    super(app);
    this.onClosed = onClosed;
  }
  onOpen(): void {
    this.modalEl.addClass("stashpad-split-modal");
    this.ui = new NoteWorkbench(this.app, this.contentEl, this.body, this.init, {
      onSplitAtLine: this.cbs.onSplitAtLine,
      onSplitAtChar: this.cbs.onSplitAtChar,
      onSplitMany: this.cbs.onSplitMany,
      onSave: this.cbs.onSave,
      onOpenExternal: this.cbs.onOpenExternal,
      onImportFile: this.cbs.onImportFile,
      keepOnClose: this.cbs.keepOnClose,
      keepTypedDuring: this.cbs.keepTypedDuring,
      dropKept: this.cbs.dropKept,
      reply: this.cbs.reply,
      color: this.cbs.color,
      history: this.cbs.history,
      close: () => this.close(),
      onDone: () => { this.committing = true; this.close(); }, // split/save ran → dismiss
      onTitle: (t) => this.titleEl.setText(t),
      // Popping out closes the modal first, then opens the tab with the live state
      // (the edits go with it, so no discard guard).
      popOut: this.cbs.popOut ? (state) => { this.committing = true; this.close(); this.cbs.popOut!(state); } : undefined,
    });
    // Mod+Enter commits in every mode (see 0.168.5). Arrows move the line divider.
    this.scope.register(["Mod"], "Enter", (e) => { e.preventDefault(); void this.ui?.commit(); });
    this.scope.register([], "ArrowUp", (e) => { if (this.ui?.moveDivider(-1)) e.preventDefault(); });
    this.scope.register([], "ArrowDown", (e) => { if (this.ui?.moveDivider(1)) e.preventDefault(); });
    // 0.170.3: Mod+E / Mod+S toggle the Edit / Split surface while open.
    this.scope.register(["Mod"], "e", (e) => { e.preventDefault(); this.ui?.setSurface("edit"); });
    this.scope.register(["Mod"], "s", (e) => { e.preventDefault(); this.ui?.setSurface("split"); });
    // 0.373.0: Mod+B / Mod+I wrap the selection in the editor textarea, matching
    // the composer's inline-format shortcuts. Only when a markdown field is
    // focused (`.stashpad-md-input`) — otherwise fall through (return true) so
    // the title input etc. behave normally. Mod+E stays the surface toggle above,
    // so there's no code shortcut here (deliberate — the surface toggle predates it).
    const wrapField = (wrap: string) => (e: KeyboardEvent): boolean => {
      const el = (document.activeElement ?? null) as HTMLElement | null;
      if (!el || !el.classList.contains("stashpad-md-input")) return true;
      e.preventDefault();
      wrapSelection(el as HTMLTextAreaElement, wrap);
      return false;
    };
    this.scope.register(["Mod"], "b", wrapField("**"));
    this.scope.register(["Mod"], "i", wrapField("*"));
    // 0.184.0: Mod+Shift+E → open the note in Obsidian's editor (no-op for a new
    // note from the composer, which has no onOpenExternal).
    this.scope.register(["Mod", "Shift"], "e", (e) => { e.preventDefault(); void this.ui?.openExternalSaving(); }); // 0.201.2: saves first, no discard prompt
  }
  // 0.170.5: dirty guard — Esc / click-outside / × / Cancel all route through close();
  // if there are unsaved edits (and this isn't a deliberate Save/Split/pop-out), confirm.
  close(): void {
    if (this.committing || !this.ui?.isDirty()) { super.close(); return; }
    new ConfirmModal(
      this.app,
      "Discard unsaved edits?",
      "You've edited this note but haven't saved. Close and discard your changes?",
      "Discard",
      (ok) => { if (ok) { this.committing = true; this.close(); } },
      "Keep editing",
      true,
    ).open();
  }
  onClose(): void { this.ui?.destroy(); this.ui = null; this.contentEl.empty(); const cb = this.onClosed; this.onClosed = undefined; cb?.(); }
}

/** Context injected into a popped-out NoteWorkbenchView. `prevLeaf` is the tab to
 *  refocus once the split's done. */
export interface WorkbenchViewContext {
  body: string;
  cbs: WorkbenchCommandCallbacks;
  init: Partial<WorkbenchState>;
  prevLeaf?: WorkspaceLeaf | null;
}

/** 0.169.0: full-leaf host around NoteWorkbench ("pop out"). Ephemeral — needs its
 *  context injected via setContext right after creation; a restored-but-context-less
 *  view shows a "session ended" placeholder. 0.169.3: once the split commits, it
 *  runs a live countdown and then closes + refocuses the previous tab. */
export class NoteWorkbenchView extends ItemView {
  private ui: NoteWorkbench | null = null;
  private ctx: WorkbenchViewContext | null = null;
  private prevLeaf: WorkspaceLeaf | null = null;
  private autoCloseTimer: number | null = null;
  private expiredGrace: number | null = null;
  private title = "Note";
  private viewIcon = "pencil-line";
  constructor(leaf: WorkspaceLeaf, private drafts: { count: () => number; open: () => void }) { super(leaf); }
  getViewType(): string { return WORKBENCH_VIEW_TYPE; }
  getDisplayText(): string { return this.title; }
  getIcon(): string { return this.viewIcon; }

  private setHeader(title: string, icon: string): void {
    this.title = title;
    this.viewIcon = icon;
    // Undocumented but real: refresh the tab header so the title/icon update live.
    (this.leaf as unknown as { updateHeader?: () => void }).updateHeader?.();
  }

  setContext(ctx: WorkbenchViewContext): void {
    if (this.expiredGrace != null) { window.clearTimeout(this.expiredGrace); this.expiredGrace = null; }
    this.ctx = ctx;
    this.prevLeaf = ctx.prevLeaf ?? null;
    const isEdit = ctx.init.surface === "edit";
    this.setHeader(isEdit ? "Edit note" : "Split note", isEdit ? "pencil-line" : "split");
    this.renderUI();
  }

  async onOpen(): Promise<void> {
    // Fresh pop-outs get their context via setContext within a tick. A RESTORED tab
    // (workspace reload) never will — so if no context arrives shortly, it's an
    // orphan: show the expired panel and auto-close it. The grace period avoids
    // flashing/auto-closing the transient no-context state during a fresh open.
    this.contentEl.addClass("stashpad-split-modal", "stashpad-split-view");
    if (!this.ctx) {
      this.expiredGrace = window.setTimeout(() => { this.expiredGrace = null; if (!this.ctx) this.renderExpired(); }, 800);
    }
  }

  private renderUI(): void {
    const c = this.contentEl;
    c.empty();
    c.addClass("stashpad-split-modal", "stashpad-split-view");
    if (!this.ctx) return;
    this.ui = new NoteWorkbench(this.app, c, this.ctx.body, this.ctx.init, {
      onSplitAtLine: this.ctx.cbs.onSplitAtLine,
      onSplitAtChar: this.ctx.cbs.onSplitAtChar,
      onSplitMany: this.ctx.cbs.onSplitMany,
      onSave: this.ctx.cbs.onSave,
      onOpenExternal: this.ctx.cbs.onOpenExternal,
      onImportFile: this.ctx.cbs.onImportFile,
      keepOnClose: this.ctx.cbs.keepOnClose,
      keepTypedDuring: this.ctx.cbs.keepTypedDuring,
      dropKept: this.ctx.cbs.dropKept,
      reply: this.ctx.cbs.reply,
      color: this.ctx.cbs.color,
      history: this.ctx.cbs.history,
      close: () => this.guardedDetach(),
      onDone: () => this.startClosePanel("✓ Done.", null, true),
      onTitle: (t) => this.setHeader(t, t.startsWith("Edit") ? "pencil-line" : "split"),
    });
    // Mod+Enter commits; arrows move the line divider (only acts in line mode, so
    // arrows in the cursor textarea fall through to the textarea).
    this.registerDomEvent(c, "keydown", (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      // Mod+Shift+E → open the note in Obsidian's editor. Checked BEFORE Mod+E
      // (a plain-letter check also fires on its shifted form — the shifted-key trap).
      if (mod && e.shiftKey && (e.key === "e" || e.key === "E")) { e.preventDefault(); void this.ui?.openExternalSaving(); } // 0.664.5 (review lows L163): saves first, like the window
      else if (mod && e.key === "Enter") { e.preventDefault(); void this.ui?.commit(); }
      else if (mod && !e.shiftKey && (e.key === "e" || e.key === "E")) { e.preventDefault(); this.ui?.setSurface("edit"); }
      else if (mod && (e.key === "s" || e.key === "S")) { e.preventDefault(); this.ui?.setSurface("split"); }
      else if (e.key === "ArrowUp") { if (this.ui?.moveDivider(-1)) e.preventDefault(); }
      else if (e.key === "ArrowDown") { if (this.ui?.moveDivider(1)) e.preventDefault(); }
    });
  }

  /** Orphaned restored tab — can't be revived; auto-close it. */
  private renderExpired(): void {
    this.setHeader("Closed editor", "clock");
    // 0.697.0 (review lows): what was typed here and not saved went to Drafts on
    // quit (kept-text.ts), and nothing said so. Which draft was this tab's isn't
    // known any more, nor whether there is one (a secure folder keeps none).
    const drafts = this.drafts.count() > 0;
    this.startClosePanel("This editor can't come back after a restart.",
      drafts ? "If you had typed something and not saved it, look for it in Drafts." : "Open the note again to edit it.",
      false, drafts ? { label: "Open Drafts", run: this.drafts.open } : undefined);
  }

  /** Shared close panel: a title + a live countdown that auto-closes, plus Close
   *  now / Keep tab open. `refocus` returns to the previous tab (done) vs just
   *  closing (expired orphan). `also`: a button for something to do first; there's
   *  more time to read then. */
  private startClosePanel(titleText: string, subText: string | null, refocus: boolean, also?: { label: string; run: () => void }): void {
    const c = this.contentEl;
    c.empty();
    this.ui?.destroy();
    this.ui = null;
    const box = c.createDiv({ cls: "stashpad-split-done" });
    box.createDiv({ cls: "stashpad-split-done-title", text: titleText });
    if (subText) box.createDiv({ cls: "stashpad-split-countdown", text: subText });
    const count = box.createDiv({ cls: "stashpad-split-countdown" });
    const btns = box.createDiv({ cls: "stashpad-split-done-btns" });
    const alsoBtn = also && btns.createEl("button", { cls: "mod-cta", text: also.label });
    const closeNow = btns.createEl("button", { cls: also ? "" : "mod-cta", text: "Close now" });
    const keep = btns.createEl("button", { text: "Keep tab open" });

    let n = also ? 20 : 4;
    const paint = (): void => count.setText(`Closing this tab in ${n}…`);
    const stop = (): void => {
      if (this.autoCloseTimer != null) { window.clearInterval(this.autoCloseTimer); this.autoCloseTimer = null; }
    };
    const close = (): void => { stop(); if (refocus) this.closeAndRefocus(); else this.leaf.detach(); };
    paint();
    this.autoCloseTimer = window.setInterval(() => { n -= 1; if (n <= 0) close(); else paint(); }, 1000);
    closeNow.onclick = close;
    if (alsoBtn) alsoBtn.onclick = () => { close(); also.run(); };
    keep.onclick = () => { stop(); count.setText("Close this tab whenever you're ready."); keep.remove(); closeNow.setText("Close tab"); };
  }

  /** 0.170.5: Cancel in the tab confirms if there are unsaved edits before detaching.
   *  (A native tab close / Cmd+W can't be intercepted — that path isn't guarded.) */
  /** Set before any deliberate detach so onClose's best-effort unsaved-warning
   *  (which fires on a NATIVE tab close — Cmd+W / the tab × — that we can't
   *  intercept) doesn't double up on a close the user already confirmed. */
  private closingIntentionally = false;

  private guardedDetach(): void {
    if (!this.ui?.isDirty()) { this.closingIntentionally = true; this.leaf.detach(); return; }
    new ConfirmModal(
      this.app,
      "Discard unsaved edits?",
      "You've edited this note but haven't saved. Close this tab and discard your changes?",
      "Discard",
      (ok) => { if (ok) { this.closingIntentionally = true; this.leaf.detach(); } },
      "Keep editing",
      true,
    ).open();
  }

  private leafStillOpen(leaf: WorkspaceLeaf): boolean {
    let ok = false;
    this.app.workspace.iterateAllLeaves((l) => { if (l === leaf) ok = true; });
    return ok;
  }

  /** 0.270.1: focus the origin BEFORE detaching, not after. Detaching the
   *  ACTIVE tab makes Obsidian focus the tab to its right — which, after
   *  "Obsidian editor", is the editor tab this pop-out just spawned. Setting
   *  focus first turns this into a BACKGROUND close, and Obsidian does not move
   *  focus when a background tab closes, so the origin keeps it. The post-detach
   *  re-assert stays as a belt-and-braces for the case where the origin could
   *  not take focus first (it is a no-op when focus is already correct). */
  private closeAndRefocus(): void {
    const prev = this.prevLeaf;
    this.closingIntentionally = true;
    const canReturn = !!prev && this.leafStillOpen(prev);
    if (canReturn) this.app.workspace.setActiveLeaf(prev, { focus: true });
    this.leaf.detach();
    if (canReturn && this.leafStillOpen(prev)) this.app.workspace.setActiveLeaf(prev, { focus: true });
  }

  async onClose(): Promise<void> {
    // 0.184.0 (experimental): Obsidian gives ItemViews no blocking pre-close hook,
    // so a NATIVE tab close (Cmd+W / the tab ×) with unsaved edits can't be
    // confirmed — warn AFTER the fact instead. Guarded closes set the flag so this
    // doesn't fire when the user already chose to discard / saved.
    if (!this.closingIntentionally && this.ui?.isDirty()) {
      if (this.ctx?.cbs.keepOnClose && this.ui.currentText().trim()) {
        try { await this.ui.keepText(false); }
        catch (e) { console.error("[Stashpad] keeping the closed editor's text failed", e); notify("Stashpad: the closed editor's text couldn't be kept as a draft — see console.", 7000); }
      } else {
        notify("Closed the Stashpad editor with unsaved changes — they were discarded. Use Save (⌘/Ctrl+Enter) next time.", 7000);
      }
    }
    if (this.autoCloseTimer != null) { window.clearInterval(this.autoCloseTimer); this.autoCloseTimer = null; }
    if (this.expiredGrace != null) { window.clearTimeout(this.expiredGrace); this.expiredGrace = null; }
    this.ui?.destroy();
    this.ui = null;
    this.contentEl.empty();
  }
}

/** Submenu opened from the "+" tile in ColorPickerModal. Lets the user pick
 *  any hex color, then either save (apply once) or add (apply + persist to
 *  the palette). Closing without a button applies as "save" (consistent
 *  with the user's hasty-apply expectation). */
/** 0.84.2: shown before a .stash export runs. Lets the user rename the export
 *  (the field is prefilled with the auto-generated base name and selected on
 *  open, so typing overwrites it; native Cmd/Ctrl+Z undo works because we
 *  don't intercept it). The final on-disk name is `<base>-<timestamp>.stash`
 *  — the timestamp is appended automatically so reusing a name never clobbers
 *  a prior export. Returns the chosen base name (sanitized by the caller), or
 *  nothing if cancelled. */
/** 0.166.0: shared "Content" segmented control (Full note / Frontmatter only /
 *  Body only) for both export modals. Fires onChange with the picked mode on
 *  every click (and once with the initial "full"). */
function buildExportContentPicker(
  host: HTMLElement,
  onChange: (mode: ExportContent) => void,
): void {
  const wrap = host.createDiv({ cls: "stashpad-export-content" });
  wrap.createEl("label", { cls: "stashpad-export-label", text: "Content" });
  const seg = wrap.createDiv({ cls: "stashpad-export-content-seg" });
  const opts: Array<{ id: ExportContent; label: string }> = [
    { id: "full", label: "Full note" },
    { id: "frontmatter", label: "Frontmatter only" },
    { id: "body", label: "Body only" },
  ];
  const btns = new Map<ExportContent, HTMLButtonElement>();
  const select = (m: ExportContent) => {
    btns.forEach((b, k) => b.toggleClass("is-active", k === m));
    onChange(m);
  };
  for (const o of opts) {
    const b = seg.createEl("button", { cls: "stashpad-export-content-opt", text: o.label });
    b.onclick = (e) => { e.preventDefault(); select(o.id); };
    btns.set(o.id, b);
  }
  select("full");
}

/** 0.167.0: the unified export modal's result. `format` is the chosen output;
 *  `content` filters the note markdown (only "full" can re-import). `okf` carries
 *  the OKF sub-formats when `format === "okf"`. */
export interface ExportChoice {
  baseName: string;
  content: ExportContent;
  format: "stash" | "okf" | "zip";
  okf: { zip: boolean; targz: boolean };
  password: string | null;
  remember: boolean;
}

export interface ExportModalOpts {
  /** Probe (cached) for whether Argon2id can run here, so the modal can state up
   *  front whether this export will use the strong suite or the fallback. */
  kdfProbe?: () => Promise<boolean>;
  /** Offer the OKF format option (gated by the okfEnabled setting). */
  okfEnabled?: boolean;
  /** Locked-bundle re-export: the payload is an opaque encrypted blob, so Content
   *  + Format are hidden — only filename + the password UI apply. */
  locked?: boolean;
}

export class ExportStashModal extends Modal {
  private delivered = false;
  constructor(
    app: App,
    private defaultBaseName: string,
    private noteCount: number,
    private onConfirm: (choice: ExportChoice) => void,
    private opts: ExportModalOpts = {},
  ) {
    super(app);
  }
  onOpen(): void {
    this.contentEl.empty();
    const locked = !!this.opts.locked;
    this.titleEl.setText(locked ? "Export encrypted bundle" : "Export");
    this.modalEl.addClass("stashpad-export-modal");

    this.contentEl.createEl("p", {
      cls: "stashpad-export-desc",
      text: locked
        ? `Re-export this locked bundle (${this.noteCount} note${this.noteCount === 1 ? "" : "s"}) as a shareable .stash.`
        : `Export ${this.noteCount} note${this.noteCount === 1 ? "" : "s"}.`,
    });

    const field = this.contentEl.createDiv({ cls: "stashpad-export-field" });
    field.createEl("label", { cls: "stashpad-export-label", text: "File name" });
    const input = field.createEl("input", { type: "text" });
    input.addClass("stashpad-export-name");
    input.value = this.defaultBaseName;

    // Live preview of the final on-disk filename (timestamp appended at
    // export; "-encrypted" tag added when encryption is on — see below).
    const preview = this.contentEl.createDiv({ cls: "stashpad-export-preview" });

    // 0.166.0 / 0.167.0: what to export — the whole note, only its frontmatter, or
    // only its body. Non-"full" drops the structure Stashpad needs to re-import, so
    // it forces a plain .zip. Hidden entirely for locked (opaque) bundles.
    let content: ExportContent = "full";
    let rerender: () => void = () => {}; // set to refresh() once it exists (avoids TDZ)
    const contentHost = this.contentEl.createDiv();
    buildExportContentPicker(contentHost, (m) => { content = m; rerender(); });
    if (locked) contentHost.hide();

    // 0.167.0: format — the output kind. Only meaningful for full-content,
    // non-locked exports (filtered exports force "zip"; locked forces "stash").
    let format: "stash" | "okf" | "zip" = "stash";
    const fmtWrap = this.contentEl.createDiv({ cls: "stashpad-export-format" });
    fmtWrap.createEl("label", { cls: "stashpad-export-label", text: "Format" });
    const fmtSeg = fmtWrap.createDiv({ cls: "stashpad-export-content-seg" });
    const fmtOpts: Array<{ id: "stash" | "okf" | "zip"; label: string }> = [
      { id: "stash", label: "Stashpad .stash" },
      ...(this.opts.okfEnabled ? [{ id: "okf" as const, label: "OKF bundle" }] : []),
      { id: "zip", label: "Plain .zip" },
    ];
    const fmtBtns = new Map<string, HTMLButtonElement>();
    for (const o of fmtOpts) {
      const b = fmtSeg.createEl("button", { cls: "stashpad-export-content-opt", text: o.label });
      b.toggleClass("is-active", o.id === format);
      b.onclick = (e) => {
        e.preventDefault();
        format = o.id;
        fmtBtns.forEach((bb, k) => bb.toggleClass("is-active", k === format));
        rerender();
      };
      fmtBtns.set(o.id, b);
    }
    // OKF sub-formats (only when format === "okf").
    const okfSub = this.contentEl.createDiv({ cls: "stashpad-okf-formats" });
    const mkOkf = (label: string, checked: boolean): HTMLInputElement => {
      const row = okfSub.createDiv({ cls: "stashpad-okf-fmt" });
      const c = row.createEl("input", { type: "checkbox" }); c.checked = checked;
      row.createEl("label", { text: label });
      c.onchange = () => rerender();
      return c;
    };
    const okfZip = mkOkf(".zip — OKF bundle (portable)", true);
    const okfTar = mkOkf(".tar.gz — OKF bundle (tarball)", false);
    const okfHint = okfSub.createDiv({ cls: "stashpad-export-pw-hint is-error" });
    okfHint.setText("Pick at least one OKF format.");
    okfHint.hide();
    if (locked) fmtWrap.hide();

    const zipWarn = this.contentEl.createDiv({ cls: "stashpad-export-zipwarn" });
    zipWarn.setText("Frontmatter-only / body-only exports save as a plain .zip of the selected markdown (with referenced attachments) — not a re-importable .stash.");
    zipWarn.hide();

    // --- 0.84.3: optional password encryption (opt-in, default off) ---
    const encWrap = this.contentEl.createDiv({ cls: "stashpad-export-encrypt" });
    const toggleRow = encWrap.createDiv({ cls: "stashpad-export-toggle" });
    const cb = toggleRow.createEl("input", { type: "checkbox" });
    cb.id = "stashpad-export-encrypt-cb";
    const cbLabel = toggleRow.createEl("label", { text: "Encrypt with a password" });
    cbLabel.htmlFor = cb.id;

    const pwArea = encWrap.createDiv({ cls: "stashpad-export-pw-area" });
    pwArea.hide();
    // 0.85.7: each field gets an inline button on its right; the passphrase
    // stays hidden by default (Show reveals it). 0.85.8: the button is
    // **Paste** while the field is empty (one-click drop-in from a password
    // manager) and flips to **Copy** once it has a value — clearing the field
    // flips it back. Copy works while masked.
    const pwSyncers: Array<() => void> = [];
    const makePwRow = (placeholder: string): HTMLInputElement => {
      const row = pwArea.createDiv({ cls: "stashpad-export-pw-row" });
      const inp = row.createEl("input", { type: "password" });
      inp.addClass("stashpad-export-name"); inp.placeholder = placeholder;
      const btn = row.createEl("button", { cls: "stashpad-export-copy" });
      const syncBtn = () => {
        const empty = inp.value.length === 0;
        btn.setText(empty ? "Paste" : "Copy");
        btn.toggleClass("is-paste", empty);
        btn.setAttr("aria-label", `${empty ? "Paste into" : "Copy"} ${placeholder.toLowerCase()}`);
      };
      btn.onclick = async (e) => {
        e.preventDefault();
        if (inp.value.length === 0) {
          try {
            const txt = (await navigator.clipboard?.readText())?.trim();
            if (!txt) { notify("Clipboard is empty."); return; }
            inp.value = txt;
            inp.dispatchEvent(new Event("input")); // → refresh (validation, meter, button sync)
            notify("Pasted from clipboard.");
          } catch { notify("Couldn't read the clipboard."); }
        } else {
          void navigator.clipboard?.writeText(inp.value).then(
            () => notify("Passphrase copied to clipboard."),
            () => notify("Couldn't access the clipboard."),
          );
        }
      };
      syncBtn();
      pwSyncers.push(syncBtn);
      return inp;
    };
    const pw1 = makePwRow("Password");
    const pw2 = makePwRow("Confirm password");

    // 0.85.4: live strength meter (a nudge, never a gate) + a generate button.
    const meter = pwArea.createDiv({ cls: "stashpad-export-strength" });
    const meterBar = meter.createDiv({ cls: "stashpad-strength-bar" });
    const meterSegs = [0, 1, 2, 3].map(() => meterBar.createDiv({ cls: "stashpad-strength-seg" }));
    const meterLabel = meter.createSpan({ cls: "stashpad-strength-label" });

    const genRow = pwArea.createDiv({ cls: "stashpad-export-genrow" });
    const genBtn = genRow.createEl("button", { cls: "stashpad-export-gen", text: "Generate strong passphrase" });
    const showBtn = genRow.createEl("button", { cls: "stashpad-export-show", text: "Show" });

    const hint = pwArea.createDiv({ cls: "stashpad-export-pw-hint" });
    // 0.84.15: name the scheme so it's clear up front. 0.85.3: probe this device
    // and state explicitly which suite WILL be used — the strong default or the
    // fallback — rather than describing both abstractly.
    const suite = pwArea.createDiv({ cls: "stashpad-export-pw-suite" });
    suite.setText("Encryption: AES-256-GCM. Checking key-derivation suite for this device…");
    if (this.opts.kdfProbe) {
      void this.opts.kdfProbe().then((argonOk) => {
        suite.toggleClass("is-weak", !argonOk);
        suite.setText(
          argonOk
            ? "Encryption: Argon2id + AES-256-GCM — the strongest suite (used on this device)."
            : "⚠️ Argon2id can't run on this device, so this export will use the weaker PBKDF2 (600k) + AES-256-GCM fallback.",
        );
      }).catch(() => {
        // Probe failed unexpectedly — keep the neutral text, don't over-claim.
        suite.setText("Encryption: AES-256-GCM with a password-derived key.");
      });
    } else {
      suite.setText("Encryption: Argon2id + AES-256-GCM (falls back to PBKDF2 if Argon2 can't run here).");
    }

    // 0.85.4: optional "remember in this vault" — saves the passphrase to
    // Obsidian's secret storage (OS keychain) keyed by the export filename, so
    // re-importing on THIS device skips the prompt. Only offered when the API
    // exists (≥1.11.4); secrets are device-local, so recipients still need the
    // passphrase typed/copied.
    const secretStorage = (this.app as App & { secretStorage?: SecretStorage }).secretStorage;
    const rememberRow = pwArea.createDiv({ cls: "stashpad-export-remember" });
    const rememberCb = rememberRow.createEl("input", { type: "checkbox" });
    // 0.167.1: ticked by default — most people export to re-import on the same
    // device, so pre-saving the passphrase to this device's keychain is the common
    // case. Untick to keep it out of the keychain (e.g. exports only for others).
    rememberCb.checked = true;
    rememberCb.id = "stashpad-export-remember-cb";
    const rememberLabel = rememberRow.createEl("label", {
      text: "Remember in this vault (this device) — skips the prompt when you re-import here.",
    });
    rememberLabel.htmlFor = rememberCb.id;
    // Shown only while "remember" is ticked: make the device-local scope explicit
    // so nobody assumes the saved passphrase travels with the file or syncs.
    const rememberNote = pwArea.createDiv({ cls: "stashpad-export-remember-note" });
    rememberNote.setText(
      "Saved only in this device's keychain — it doesn't sync to your other devices and isn't shared with anyone you send this file to. Keep the passphrase somewhere safe if you'll open this export elsewhere.",
    );
    rememberNote.toggle(rememberCb.checked);
    rememberCb.onchange = () => {
      rememberNote.toggle(rememberCb.checked);
    };
    if (!secretStorage) rememberRow.hide();

    // 0.84.13: encrypted exports get an "-encrypted" tag in the filename so
    // secure bundles are identifiable at a glance. The preview reflects it live
    // as the checkbox toggles.
    // Effective format after the content/locked constraints: filtered → plain zip;
    // locked → stash; otherwise the picked format.
    const effFormat = (): "stash" | "okf" | "zip" =>
      locked ? "stash" : (content !== "full" ? "zip" : format);
    const effectiveBase = (): string => {
      const b = input.value.trim() || this.defaultBaseName;
      if (!locked && content !== "full") return `${b}-${content}`;
      return (effFormat() === "stash" && cb.checked) ? `${b}-encrypted` : b;
    };
    const renderPreview = () => {
      const f = effFormat();
      if (f === "stash") { preview.setText(`Saves as:  ${effectiveBase()}-<timestamp>.stash`); return; }
      if (f === "okf") { preview.setText(`Saves as:  ${effectiveBase()}-<timestamp>.zip / .tar.gz  (OKF bundle)`); return; }
      preview.setText(`Saves as:  ${effectiveBase()}-<timestamp>.zip  (plain archive — not re-importable)`);
    };
    input.oninput = renderPreview;

    const footer = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    const cancel = footer.createEl("button", { text: "Cancel" });
    cancel.onclick = () => this.close();
    const go = footer.createEl("button", { cls: "mod-cta", text: "Export" });

    // Gate the Export button on a valid (matching, non-empty) password when
    // encryption is enabled. People are warned that a lost password = lost
    // export, but the button itself only blocks the typo/empty cases.
    const renderStrength = () => {
      const s = estimatePasswordStrength(pw1.value);
      meter.style.visibility = pw1.value ? "visible" : "hidden";
      meterSegs.forEach((seg, i) => seg.toggleClass("is-on", pw1.value !== "" && i <= s.level));
      meterBar.dataset.level = String(s.level);
      meterLabel.setText(s.label);
    };

    const refresh = () => {
      // 0.167.0: Content ≠ full (and non-locked) forces a plain .zip; Format picks
      // the output otherwise. Encryption applies only to .stash. Show/hide each
      // block to match, and gate Export on the active sub-choices.
      const filtered = !locked && content !== "full";
      const f = effFormat();
      fmtWrap.toggle(!locked && !filtered);
      okfSub.toggle(!locked && !filtered && format === "okf");
      zipWarn.toggle(filtered);

      const encAllowed = f === "stash"; // covers locked (effFormat → stash) too
      encWrap.toggle(encAllowed);
      const enc = encAllowed && cb.checked;
      pwArea.toggle(enc);

      let ok = true;
      if (enc) {
        if (!pw1.value) { hint.setText("Enter a password to encrypt this export."); hint.removeClass("is-error"); ok = false; }
        else if (pw1.value !== pw2.value) { hint.setText("Passwords don't match."); hint.addClass("is-error"); ok = false; }
        else { hint.setText("⚠️ If you lose this password, the export can't be recovered."); hint.removeClass("is-error"); }
      }
      // OKF needs at least one sub-format.
      const okfEmpty = !locked && !filtered && format === "okf" && !okfZip.checked && !okfTar.checked;
      okfHint.toggle(okfEmpty);
      if (okfEmpty) ok = false;

      renderStrength();
      pwSyncers.forEach((fn) => fn()); // Paste↔Copy per field as values change
      go.disabled = !ok;
      go.toggleClass("is-disabled", !ok);
      renderPreview(); // keep the filename preview in sync with the toggle
    };

    // Reveal/mask both fields together (so a generated passphrase is readable).
    let shown = false;
    const setShown = (v: boolean) => {
      shown = v;
      pw1.type = pw2.type = v ? "text" : "password";
      showBtn.setText(v ? "Hide" : "Show");
    };
    showBtn.onclick = (e) => { e.preventDefault(); setShown(!shown); };

    // Generate fills both fields but keeps them HIDDEN (0.85.7): the user
    // reveals with Show or grabs it with a Copy button. Save it somewhere — you
    // need it to open this export and it can't be recovered if lost.
    genBtn.onclick = (e) => {
      e.preventDefault();
      pw1.value = pw2.value = generatePassphrase();
      setShown(false);
      notify("Passphrase generated (hidden) — Show to view, or Copy to save it.");
      refresh();
    };

    cb.onchange = refresh;
    pw1.oninput = refresh;
    pw2.oninput = refresh;
    rerender = refresh; // content/format-picker clicks now re-render the modal
    refresh();

    const deliver = () => {
      const f = effFormat();
      const pw = (f === "stash" && cb.checked) ? pw1.value : null;
      this.commit({
        baseName: effectiveBase(),
        content,
        format: f,
        okf: { zip: okfZip.checked, targz: okfTar.checked },
        password: pw,
        remember: !!pw && rememberCb.checked,
      });
    };
    go.onclick = deliver;

    // Enter confirms (when not blocked); Esc / click-out cancels (modal
    // default). No Mod+Z registration → native input undo handles clears.
    this.scope.register([], "Enter", (e) => {
      e.preventDefault();
      if (!go.disabled) deliver();
    });

    // Focus + select-all so the prefilled name is ready to type over.
    window.requestAnimationFrame(() => { input.focus(); input.select(); });
  }
  private commit(choice: ExportChoice): void {
    const base = choice.baseName.trim() || this.defaultBaseName;
    const pw = choice.password && choice.password.length ? choice.password : null;
    this.delivered = true;
    this.close();
    this.onConfirm({ ...choice, baseName: base, password: pw, remember: !!pw && choice.remember });
  }
  onClose(): void {
    // No delivery on cancel/Esc/click-out — the export simply doesn't run.
    this.contentEl.empty();
  }
}

/** Outcome of the encrypted-.stash password prompt. */
export type StashPasswordResult =
  | { kind: "password"; value: string }
  | { kind: "later" }   // reschedule — snooze the auto-import notification
  | { kind: "cancel" }; // back out for now (Esc / click-out / Cancel)

/** 0.84.3: prompt for the password of an encrypted .stash on import. `errorMsg`
 *  shows a retry hint after a wrong password. 0.84.16: when `allowLater` is set
 *  (the auto-import "Import now" flow), a "Remind me later" button is offered so
 *  Cancel can mean just "not right now" while "Remind me later" reschedules. */
export class StashPasswordModal extends Modal {
  private delivered = false;
  constructor(
    app: App,
    private errorMsg: string | undefined,
    private allowLater: boolean,
    private onResult: (result: StashPasswordResult) => void,
  ) {
    super(app);
  }
  onOpen(): void {
    this.contentEl.empty();
    this.titleEl.setText("Encrypted .stash");
    this.modalEl.addClass("stashpad-export-modal");
    this.contentEl.createEl("p", {
      cls: "stashpad-export-desc",
      text: "This export is password-protected. Enter its password to import it.",
    });
    if (this.errorMsg) {
      this.contentEl.createDiv({ cls: "stashpad-export-error", text: this.errorMsg });
    }
    const input = this.contentEl.createEl("input", { type: "password" });
    input.addClass("stashpad-export-name");
    input.placeholder = "Password";

    const footer = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    footer.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    if (this.allowLater) {
      const later = footer.createEl("button", { text: "Remind me later" });
      later.title = "Don't import now — surface the reminder again later.";
      later.onclick = () => this.finish({ kind: "later" });
    }
    const go = footer.createEl("button", { cls: "mod-cta", text: "Decrypt & import" });
    go.onclick = () => this.submit(input.value);

    this.scope.register([], "Enter", (e) => { e.preventDefault(); this.submit(input.value); });
    window.requestAnimationFrame(() => input.focus());
  }
  private submit(pw: string): void {
    if (!pw) return; // empty password can't be right; keep the modal open
    this.finish({ kind: "password", value: pw });
  }
  private finish(result: StashPasswordResult): void {
    this.delivered = true;
    this.close();
    this.onResult(result);
  }
  onClose(): void {
    // Esc / click-out / Cancel button → "cancel" (back out for now, no snooze).
    if (!this.delivered) { this.delivered = true; this.onResult({ kind: "cancel" }); }
    this.contentEl.empty();
  }
}

/** 0.97.0 / 0.97.2: set / unlock / change the vault encryption password. One
 *  modal, three modes. The caller passes an async `onSubmit` that does the actual
 *  crypto and returns an error string to show IN the modal (keeping it open for a
 *  retry) or null on success (closes). setup/change also get a generate button,
 *  a live strength meter + length counter, and an optional "remember in this
 *  device's keychain" checkbox. */
export type EncryptionPromptMode = "setup" | "unlock" | "change";
export interface EncryptionPromptOpts {
  mode: EncryptionPromptMode;
  /** Show the "remember in this device's keychain" checkbox (setup/change). */
  offerKeychain?: boolean;
  /** Probe whether Argon2id runs here, to name the suite. */
  kdfProbe?: () => Promise<boolean>;
  /** Do the crypto. Return an error string → show in modal + keep open for retry;
   *  return null → success, close the modal. 0.708.2: `say` shows how far it is
   *  on the button, instead of "Working…". */
  onSubmit: (vals: { current?: string; next?: string; remember: boolean; alt?: boolean; saved?: "replace" | "keep" | "forget" }, say: (progress: string) => void) => Promise<string | null>;
  /** Called if the modal closes without a successful submit (Cancel/Esc). */
  onCancel?: () => void;
  /** Override the modal title (e.g. "Set shared password"). */
  title?: string;
  /** Override / add an intro paragraph (replaces the default setup blurb). */
  intro?: string;
  /** 0.617.0: placeholder for the unlock/change "current password" field
   *  (secure folders: "Password or recovery key"). */
  currentPlaceholder?: string;
  /** 0.634.0: the main button's text (default "Set up" / "Change" / "Unlock"). */
  submitText?: string;
  /** 0.634.0: the shortest new password accepted (default 6). The counter
   *  under the field says the same number. */
  minLength?: number;
  /** 0.634.0: the notice after "Generate strong passphrase" (default: there's
   *  no recovery, which isn't true for a secure folder). */
  generatedNotice?: string;
  /** 0.634.0: replaces the encryption-suite line (and its probe) under the
   *  new password (secure folders never fall back to PBKDF2). */
  suiteText?: string;
  /** 0.634.0: copy a generated passphrase to the clipboard by itself
   *  (default true). Secure folders: false, the Copy button does it. */
  copyGenerated?: boolean;
  /** 0.634.0: unlock mode only. A link under the field that switches the
   *  window to another way in (secure folders: "Forgot your password? Use the
   *  recovery key"): the intro and placeholder change, the field empties, and
   *  onSubmit gets `alt: true`. A second link switches back. */
  altLink?: { text: string; intro: string; placeholder: string; backText: string };
  /** 0.634.1: unlock mode, with the keychain on offer. This device already
   *  has something saved for the folder, so instead of the Remember box the
   *  window asks what to do with it: "replace" (default: save what's typed,
   *  as before), "keep" or "forget". onSubmit gets `saved`, and `remember`
   *  is true only for "replace". `forgetNote` is shown while Forget is
   *  picked; `forgetBlocked` (a reason) disables Forget and is shown instead. */
  savedChoice?: { heading: string; forgetNote: string; forgetBlocked?: string | null };
  /** 0.639.0 (review round 33): set/change modes. A generated passphrase
   *  that was neither shown (Show) nor copied (a field's Copy button) isn't
   *  submitted; this message is shown instead. For a folder whose new
   *  password will be the only way in (no recovery key): with nothing copied
   *  by itself (copyGenerated false) and a device that may not keep it, the
   *  password would otherwise exist nowhere once the folder locks. */
  requireGeneratedSeen?: string;
}

/** 0.194.0 / 0.634.1: the warning shown wherever a password is about to be
 *  kept in this device's keychain (the Remember box, or "Replace it"). */
/** 0.634.1: numbers each window's saved-password radio group. */
let savedChoiceSeq = 0;

const KEYCHAIN_NOTE = "Stored only in this device's keychain — it doesn't sync, and anyone with access to this unlocked device could decrypt. This is a convenience, NOT a backup: an OS/keychain reset, a restored profile, a reinstall or a new machine can erase it without warning. Keep the password in a password manager too, or you will lose access to everything encrypted under it.";

export class EncryptionPasswordModal extends Modal {
  private succeeded = false;
  constructor(app: App, private opts: EncryptionPromptOpts) { super(app); }

  onOpen(): void {
    const { mode } = this.opts;
    this.contentEl.empty();
    this.modalEl.addClass("stashpad-export-modal", "stashpad-encryption-modal");
    this.titleEl.setText(
      this.opts.title ?? (mode === "setup" ? "Set up encryption password"
        : mode === "change" ? "Change encryption password"
          : "Unlock encryption"),
    );
    // 0.195.0: the badge alone said nothing. Beta encryption can lose data even when
    // the key is safe, so the risk + liability travel with every password dialog.
    const betaRow = this.contentEl.createDiv({ cls: "stashpad-beta-row" });
    betaRow.createSpan({ cls: "stashpad-beta-badge", text: "BETA" });
    betaRow.createSpan({ cls: "stashpad-beta-note", text: "Beta, unaudited encryption — not proven to protect anything, and data can be lost with or without your key. Keep unencrypted backups. Stashpad isn't liable for data loss or for a failure to keep your data private." });

    let introEl: HTMLElement | null = null;
    if (this.opts.intro) {
      introEl = this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: this.opts.intro });
    } else if (mode === "setup") {
      this.contentEl.createEl("p", {
        cls: "stashpad-export-desc",
        text: "This single password protects everything you encrypt in this vault. It is stored only on this device. There is NO recovery — if you lose it, anything you've encrypted is gone for good.",
      });
    }

    // Each field gets an inline Copy/Paste button (Paste while empty, Copy once
    // it has a value), matching the .stash export modal.
    const pwSyncers: Array<() => void> = [];
    // 0.639.0 (review round 33): the last generated passphrase and whether it
    // has been shown (Show, or generated while the field was showing).
    // Round 35: an edit doesn't clear it: typing a character and deleting it
    // would bring the unseen value back with the rule off.
    // Round 37: nor does an edit that keeps any of its words (a "!" added to
    // both fields left a password whose words nobody saw); `lastCopied` is
    // the exact value a field's Copy put on the clipboard (captured at the
    // click, so a Generate before the copy lands can't count as copied).
    let lastGenerated: string | null = null, generatedSeen = false, lastCopied: string | null = null;
    // Round 51 (replacing round 50's "started again" reset, which undo
    // (Cmd+Z) got round: it brought the passphrase back with the rule off):
    // judged on the value submitted alone, with nothing an edit can switch
    // off. Refused while the passphrase wasn't shown or copied when the value
    // IS the passphrase, or carries two or more of its words as whole words
    // (split on anything but letters), e.g. it with a "!" added. A password
    // the person typed that shares one word with it ("blue") goes through;
    // one generated word inside a longer word doesn't count as that word.
    const usesUnseenGenerated = (v: string): boolean => {
      if (lastGenerated === null || generatedSeen || v === lastCopied) return false;
      if (v === lastGenerated) return true;
      // Round 55: each word once (a passphrase can repeat one).
      const words = [...new Set(lastGenerated.toLowerCase().split("-").filter((w) => /^[a-z]{3,}$/.test(w)))];
      const tokens = new Set(v.toLowerCase().split(/[^a-z]+/).filter(Boolean));
      return words.filter((w) => tokens.has(w)).length >= 2;
    };
    const field = (placeholder: string): HTMLInputElement => {
      const row = this.contentEl.createDiv({ cls: "stashpad-export-pw-row stashpad-encryption-row" });
      const i = row.createEl("input", { type: "password" });
      i.addClass("stashpad-export-name", "stashpad-encryption-field");
      i.placeholder = placeholder;
      const btn = row.createEl("button", { cls: "stashpad-export-copy" });
      const sync = () => {
        const empty = i.value.length === 0;
        btn.setText(empty ? "Paste" : "Copy");
        btn.toggleClass("is-paste", empty);
        // 0.634.0: from the field's placeholder NOW (the alt link changes it).
        btn.setAttr("aria-label", `${empty ? "Paste into" : "Copy"} ${(i.placeholder || placeholder).toLowerCase()}`);
      };
      btn.onclick = async (e) => {
        e.preventDefault();
        if (i.value.length === 0) {
          try {
            const txt = (await navigator.clipboard?.readText())?.trim();
            if (!txt) { notify("Clipboard is empty."); return; }
            i.value = txt; i.dispatchEvent(new Event("input")); notify("Pasted from clipboard.");
          } catch { notify("Couldn't read the clipboard."); }
        } else {
          const v = i.value;
          void navigator.clipboard?.writeText(v).then(
            () => { lastCopied = v; notify("Copied to clipboard."); },
            () => notify("Couldn't access the clipboard."),
          );
        }
      };
      i.addEventListener("input", sync);
      sync();
      pwSyncers.push(sync);
      return i;
    };
    let currentEl: HTMLInputElement | null = null;
    let nextEl: HTMLInputElement | null = null;
    let confirmEl: HTMLInputElement | null = null;
    if (mode === "unlock" || mode === "change") currentEl = field(this.opts.currentPlaceholder ?? "Current password");

    // 0.634.0: the "other way in" link (secure folders: use the recovery key).
    // A button styled as a link: it's an action, not a page. Switching empties
    // the field so a half-typed password never goes in as a recovery key (or
    // the other way round).
    let alt = false;
    const errRef: { el: HTMLElement | null } = { el: null };   // set below, once the error line exists
    let isBusy = (): boolean => false;             // set below: no switching mid-unlock
    const altSpec = mode === "unlock" ? this.opts.altLink : undefined;
    if (altSpec && currentEl) {
      const input = currentEl;
      const mainIntro = this.opts.intro ?? "";
      const mainPlaceholder = input.placeholder;
      if (!introEl) {
        introEl = this.contentEl.createEl("p", { cls: "stashpad-export-desc" });
        input.parentElement?.before(introEl);
      }
      const intro = introEl;
      const altBtn = this.contentEl.createEl("button", { cls: "stashpad-encryption-altlink", text: altSpec.text });
      altBtn.type = "button";
      altBtn.onclick = (e) => {
        e.preventDefault();
        if (isBusy()) return;
        alt = !alt;
        intro.setText(alt ? altSpec.intro : mainIntro);
        input.placeholder = alt ? altSpec.placeholder : mainPlaceholder;
        input.value = "";
        input.dispatchEvent(new Event("input"));
        altBtn.setText(alt ? altSpec.backText : altSpec.text);
        errRef.el?.hide();
        input.focus();
      };
    }
    if (mode === "setup" || mode === "change") {
      nextEl = field(mode === "change" ? "New password" : "Password");
      confirmEl = field("Confirm password");
    }

    // setup/change extras: strength meter + length counter, generate + show, suite.
    const minLen = Math.max(1, Math.floor(this.opts.minLength ?? 6));   // 0.634.0: secure folders ask for 20
    if (nextEl) {
      const meter = this.contentEl.createDiv({ cls: "stashpad-export-strength" });
      const bar = meter.createDiv({ cls: "stashpad-strength-bar" });
      const segs = [0, 1, 2, 3].map(() => bar.createDiv({ cls: "stashpad-strength-seg" }));
      const label = meter.createSpan({ cls: "stashpad-strength-label" });
      const counter = this.contentEl.createDiv({ cls: "stashpad-encryption-counter" });

      const refresh = () => {
        const v = nextEl.value;
        const s = estimatePasswordStrength(v);
        segs.forEach((seg, i) => seg.toggleClass("is-on", i < s.level));
        label.setText(v ? s.label : "");
        counter.setText(`${v.length} character${v.length === 1 ? "" : "s"}${v.length > 0 && v.length < minLen ? ` — use at least ${minLen}` : ""}`);
        counter.toggleClass("is-weak", v.length > 0 && v.length < minLen);
      };
      nextEl.addEventListener("input", refresh);
      refresh();

      const genRow = this.contentEl.createDiv({ cls: "stashpad-export-genrow" });
      genRow.createEl("button", { cls: "stashpad-export-gen", text: "Generate strong passphrase" }).onclick = (e) => {
        e.preventDefault();
        const pw = generatePassphrase(5);
        // Round 34: already on screen when the field is showing its text.
        lastGenerated = pw;
        generatedSeen = nextEl.type !== "password";
        nextEl.value = pw;
        if (confirmEl) confirmEl.value = pw;
        // Keep it masked — the user reveals with Show if they want; it's already
        // copied to the clipboard below, and Copy works while masked.
        refresh();
        pwSyncers.forEach((s) => s()); // flip Copy/Paste buttons
        notify(this.opts.generatedNotice ?? "Generated — copy it somewhere safe; there's no recovery.");
        if (this.opts.copyGenerated !== false) void navigator.clipboard?.writeText(pw).catch(() => {});
      };
      const showBtn = genRow.createEl("button", { cls: "stashpad-export-show", text: "Show" });
      showBtn.onclick = (e) => {
        e.preventDefault();
        const show = nextEl.type === "password";
        if (show) generatedSeen = true;
        nextEl.type = show ? "text" : "password";
        if (confirmEl) confirmEl.type = show ? "text" : "password";
        showBtn.setText(show ? "Hide" : "Show");
      };

      const suite = this.contentEl.createDiv({ cls: "stashpad-export-pw-suite" });
      suite.setText("Encryption: AES-256-GCM. Checking key-derivation suite…");
      if (this.opts.suiteText) {
        suite.setText(this.opts.suiteText);
      } else if (this.opts.kdfProbe) {
        void this.opts.kdfProbe().then((ok) => {
          suite.toggleClass("is-weak", !ok);
          suite.setText(ok
            ? "Encryption: Argon2id + AES-256-GCM — the strongest suite (used on this device)."
            : "⚠️ Argon2id can't run here, so this will use the weaker PBKDF2 (600k) + AES-256-GCM fallback.");
        }).catch(() => suite.setText("Encryption: AES-256-GCM with a password-derived key."));
      } else {
        suite.setText("Encryption: Argon2id + AES-256-GCM (PBKDF2 fallback if Argon2 can't run here).");
      }
    }

    // Optional: remember in this device's keychain.
    let rememberCb: HTMLInputElement | null = null;
    let savedPick: (() => "replace" | "keep" | "forget") | null = null;
    const secretStorage = (this.app as App & { secretStorage?: SecretStorage }).secretStorage;
    const choice = mode === "unlock" ? this.opts.savedChoice : undefined;
    if (this.opts.offerKeychain && secretStorage && choice) {
      // 0.634.1: something is already saved here for this folder. Before, an
      // unticked Remember box was overruled by it (the typed password replaced
      // it anyway); now the person says what happens to it.
      const set = this.contentEl.createEl("fieldset", { cls: "stashpad-enc-saved" });
      set.createEl("legend", { text: choice.heading });
      const radios: HTMLInputElement[] = [];
      const options: Array<["replace" | "keep" | "forget", string]> = [
        ["replace", "Replace it with this one"],
        ["keep", "Keep the saved one as it is"],
        ["forget", "Forget it on this device"],
      ];
      // Blind review: a group name and ids of this window's own. Two unlock
      // windows open at once share a document; one shared name made their
      // radios one group (opening the second unticked the first's choice).
      const group = `stashpad-enc-saved-${++savedChoiceSeq}`;
      for (const [value, label] of options) {
        const row = set.createDiv({ cls: "stashpad-enc-saved-row" });
        const r = row.createEl("input", { type: "radio" });
        r.name = group;
        r.value = value;
        r.dataset.choice = value;
        r.id = `${group}-${value}`;
        r.checked = value === "replace";
        if (value === "forget" && choice.forgetBlocked) r.disabled = true;
        const l = row.createEl("label", { text: label });
        l.htmlFor = r.id;
        radios.push(r);
      }
      const keychainNote = this.contentEl.createDiv({ cls: "stashpad-export-remember-note stashpad-keychain-note", text: KEYCHAIN_NOTE });
      const forgetNote = this.contentEl.createDiv({ cls: "stashpad-export-remember-note stashpad-keychain-note stashpad-enc-forget-note", text: choice.forgetBlocked ?? choice.forgetNote });
      const pick = (): "replace" | "keep" | "forget" => (radios.find((r) => r.checked)?.value ?? "replace") as "replace" | "keep" | "forget";
      const sync = (): void => {
        const p = pick();
        keychainNote.toggle(p === "replace");
        forgetNote.toggle(p === "forget" || !!choice.forgetBlocked);
      };
      for (const r of radios) r.onchange = sync;
      sync();
      savedPick = pick;
    } else if (this.opts.offerKeychain && secretStorage) {
      const row = this.contentEl.createDiv({ cls: "stashpad-export-remember" });
      rememberCb = row.createEl("input", { type: "checkbox" });
      rememberCb.id = "stashpad-enc-remember";
      rememberCb.checked = true; // 0.143.0: default ON for seamless auto-unlock; untick to require re-typing.
      const lbl = row.createEl("label", { text: "Remember on this device (keychain) — auto-unlock here without re-typing." });
      lbl.htmlFor = rememberCb.id;
      const note = this.contentEl.createDiv({ cls: "stashpad-export-remember-note" });
      // 0.194.0: this checkbox is where people accidentally make the keychain the
      // ONLY copy of their password. Say so here, at the moment of the decision.
      note.setText(KEYCHAIN_NOTE);
      note.addClass("stashpad-keychain-note");
      note.toggle(rememberCb.checked);
      rememberCb.onchange = () => { note.toggle(rememberCb!.checked); };
    }

    const errEl = this.contentEl.createDiv({ cls: "stashpad-export-error" });
    errEl.hide();
    errRef.el = errEl;
    // Confirming review 8: a key write's raw system error ("…: EACCES: …,
    // open '/Users/…/F/.stashkey.tmp'") showed its path here; cut to its code.
    const showErr = (m: string) => { errEl.setText(stripFsDetail(m)); errEl.show(); };

    const footer = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    footer.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    const go = footer.createEl("button", {
      cls: "mod-cta",
      text: this.opts.submitText ?? (mode === "setup" ? "Set up" : mode === "change" ? "Change" : "Unlock"),
    });

    let busy = false;
    isBusy = () => busy;
    const submit = async () => {
      if (busy) return;
      const current = currentEl?.value ?? undefined;
      const next = nextEl?.value ?? undefined;
      if ((mode === "unlock" || mode === "change") && !current) { showErr(alt ? "Enter the recovery key." : "Enter your current password."); return; }
      if (mode === "setup" || mode === "change") {
        if (!next) { showErr("Enter a password."); return; }
        if (next.length < minLen) { showErr(`Use at least ${minLen} characters.`); return; }
        if (next !== confirmEl?.value) { showErr("Passwords don't match."); return; }
        if (this.opts.requireGeneratedSeen && usesUnseenGenerated(next)) { showErr(this.opts.requireGeneratedSeen); return; }
      }
      busy = true; go.disabled = true; errEl.hide();
      const prevLabel = go.textContent;
      go.setText("Working…");
      try {
        const saved = savedPick?.();
        const err = await this.opts.onSubmit({ current, next, remember: saved ? saved === "replace" : !!rememberCb?.checked, alt, saved }, (p) => go.setText(p));
        if (err) { showErr(err); busy = false; go.disabled = false; go.setText(prevLabel ?? "OK"); return; }
        this.succeeded = true;
        this.close(); // success
      } catch (e) {
        showErr(`Failed: ${(e as Error).message}`);
        busy = false; go.disabled = false; go.setText(prevLabel ?? "OK");
      }
    };
    go.onclick = () => void submit();
    this.scope.register([], "Enter", (e) => {
      e.preventDefault();
      // 0.634.0: Enter on the focused "use the recovery key" link follows the
      // link (as it would anywhere else) instead of submitting the window.
      const link = (e.target as HTMLElement | null)?.closest?.(".stashpad-encryption-altlink");
      if (link) { (link as HTMLElement).click(); return; }
      void submit();
    });
    window.requestAnimationFrame(() => (currentEl ?? nextEl)?.focus());
  }
  onClose(): void {
    this.contentEl.empty();
    if (!this.succeeded) this.opts.onCancel?.();
  }
}

/** 0.97.2: a destructive-action confirm that requires typing an exact phrase
 *  (game/GitHub-style) before the action button enables. */
export class TypeToConfirmModal extends Modal {
  constructor(
    app: App,
    private opts: {
      title: string; body: string; phrase: string; confirmText: string;
      /** 0.618.0: a list under `body` (the warnings for skipping a recovery key). */
      bullets?: string[];
      /** When set, the user must ALSO enter a password that this verifies before
       *  the action runs (proves they know it, not just that the session's open). */
      requirePassword?: (pw: string) => Promise<boolean>;
      onConfirm: () => void | Promise<void>;
    },
  ) { super(app); }
  onOpen(): void {
    this.contentEl.empty();
    this.modalEl.addClass("stashpad-export-modal", "stashpad-encryption-modal");
    this.titleEl.setText(this.opts.title);
    this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: this.opts.body });
    if (this.opts.bullets?.length) {
      const ul = this.contentEl.createEl("ul", { cls: "stashpad-export-desc stashpad-confirm-bullets" });
      for (const b of this.opts.bullets) ul.createEl("li", { text: b });
    }

    let pwInput: HTMLInputElement | null = null;
    if (this.opts.requirePassword) {
      this.contentEl.createEl("p", { cls: "stashpad-export-desc" }).setText("Enter your encryption password:");
      pwInput = this.contentEl.createEl("input", { type: "password" });
      pwInput.addClass("stashpad-export-name", "stashpad-encryption-field");
      pwInput.placeholder = "Password";
    }

    this.contentEl.createEl("p", { cls: "stashpad-export-desc" }).setText(`Type "${this.opts.phrase}" to confirm.`);
    const input = this.contentEl.createEl("input", { type: "text" });
    input.addClass("stashpad-export-name", "stashpad-encryption-field");
    input.placeholder = this.opts.phrase;

    const errEl = this.contentEl.createDiv({ cls: "stashpad-export-error" });
    errEl.hide();

    const footer = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    footer.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    const go = footer.createEl("button", { cls: "mod-cta mod-warning", text: this.opts.confirmText });
    // Phrase match is case-INSENSITIVE (typing "remove encryption" is as good as
    // "REMOVE ENCRYPTION") — the phrase is a speed-bump, not a secret. The
    // password (when required) is still matched exactly by requirePassword().
    const phraseOk = () => input.value.trim().toLowerCase() === this.opts.phrase.trim().toLowerCase();
    const sync = () => { go.disabled = !phraseOk() || (!!this.opts.requirePassword && !pwInput?.value); };
    input.addEventListener("input", sync);
    pwInput?.addEventListener("input", sync);
    sync();

    let busy = false;
    const run = async () => {
      if (busy || !phraseOk()) return;
      if (this.opts.requirePassword) {
        busy = true; go.disabled = true; errEl.hide();
        const ok = await this.opts.requirePassword(pwInput!.value);
        if (!ok) { errEl.setText("Wrong password."); errEl.show(); busy = false; sync(); return; }
      }
      this.close();
      await this.opts.onConfirm();
    };
    go.onclick = () => void run();
    this.scope.register([], "Enter", (e) => { e.preventDefault(); void run(); });
    window.requestAnimationFrame(() => (pwInput ?? input).focus());
  }
  onClose(): void { this.contentEl.empty(); }
}

/** Paste an `obsidian://stashpad?…` link and open it — the manual counterpart to
 *  clicking a hyperlinked deep link, for apps that won't render `obsidian://`
 *  URLs as clickable links. Prefills from the clipboard when it holds a Stashpad
 *  link so the common case is just Enter. */
export class OpenDeepLinkModal extends Modal {
  constructor(
    app: App,
    private onSubmit: (raw: string) => void,
    /** 0.483.0: where the user currently IS, when a Stashpad view is open —
     *  so the modal answers both halves of the question it raises. Null when
     *  no view is open, in which case the copy row simply isn't rendered. */
    private currentTarget?: { url: string; label: string; copy: () => Promise<boolean>; noCrumbHint?: boolean } | null,
  ) { super(app); }
  onOpen(): void {
    this.contentEl.empty();
    this.modalEl.addClass("stashpad-export-modal");
    this.titleEl.setText("Open Stashpad link");
    this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: "Paste one or more obsidian://stashpad links (one per line) to jump to the notes they point to. Multiple links each open in their own tab." });

    // Input + an explicit Paste button on one row. The button matters on mobile
    // (and anywhere clipboard auto-read is blocked) where the auto-prefill below
    // can't run — one tap fills the field. 0.155.3: a textarea (not a single-line
    // input) so a multi-link paste keeps its newlines.
    const row = this.contentEl.createDiv({ cls: "stashpad-open-link-row" });
    // Paste on the LEFT, input fills the rest of the row.
    const pasteBtn = row.createEl("button", { cls: "stashpad-open-link-paste" });
    setIcon(pasteBtn.createSpan({ cls: "stashpad-open-link-paste-icon" }), "clipboard-paste");
    pasteBtn.createSpan({ text: "Paste" });
    pasteBtn.title = "Paste from clipboard";
    const input = row.createEl("textarea", { attr: { rows: "3" } });
    input.addClass("stashpad-export-name");
    input.placeholder = "obsidian://stashpad?folder=…&note=…";
    // 0.208.5: read through readClipboardText(), which prefers ELECTRON's
    // clipboard. 0.199.3 switched this to the modal's own window's navigator,
    // which only helps when that window happens to be the OS-focused one —
    // `navigator.clipboard.readText()` rejects with "document is not focused"
    // otherwise. That is why auto-paste worked in some vaults' secondary windows
    // and never in another: it depended on which window had focus at that
    // instant, not on the vault. Electron's clipboard has no focus dependency.
    // The window is still passed for the navigator fallback (mobile).
    const modalWin = this.contentEl.ownerDocument?.defaultView ?? null;
    pasteBtn.onclick = async () => {
      const t = (await readClipboardText(modalWin)).trim();
      if (t) { input.value = t; autoHint.hide(); }
      else notify("Couldn't read the clipboard — paste manually.");
      input.focus();
    };
    // A manual paste or edit means the field is no longer the auto-pasted link —
    // drop the green confirmation so it isn't misleading.
    input.addEventListener("input", () => autoHint.hide());

    // 0.172.x: green confirmation shown ONLY when the link was auto-pasted from
    // the clipboard (the auto-prefill below), so it's clear the field wasn't
    // pre-populated by magic — Stashpad read a link off your clipboard.
    const autoHint = this.contentEl.createDiv({ cls: "stashpad-open-link-autohint" });
    setIcon(autoHint.createSpan({ cls: "stashpad-open-link-autohint-icon" }), "clipboard-check");
    autoHint.createSpan({ text: "Link automatically pasted from your clipboard." });
    autoHint.hide();

    // 0.483.0: the other half of the same question. A modal about Stashpad
    // links is exactly where someone thinks "…and how do I GET one?", and the
    // answer used to live somewhere else entirely (a note's context menu). The
    // row is omitted rather than disabled when no view is open — a dead button
    // explaining itself is worse than no button.
    if (this.currentTarget) {
      const target = this.currentTarget;
      const copyRow = this.contentEl.createDiv({ cls: "stashpad-open-link-copyrow" });
      const label = copyRow.createDiv({ cls: "stashpad-open-link-copylabel" });
      label.createSpan({ cls: "stashpad-open-link-copylead", text: "Link to where you are:" });
      label.createSpan({ cls: "stashpad-open-link-copytarget", text: target.label });
      const copyBtn = copyRow.createEl("button", { cls: "stashpad-open-link-copybtn" });
      setIcon(copyBtn.createSpan({ cls: "stashpad-open-link-paste-icon" }), "link");
      copyBtn.createSpan({ text: "Copy" });
      copyBtn.title = target.url;
      copyBtn.onclick = () => {
        // Delegates rather than writing the clipboard itself, so this copy goes
        // through the SAME path as every other "Copy Stashpad link" — including
        // being recorded as `shared` in the link log. Copying here and logging
        // nowhere left one of three copy routes invisible in Recent links.
        void target.copy().then((ok) => {
          if (!ok) return;
          // Confirm IN PLACE as well as by toast: the toast can be muted, and
          // the button is where the user is looking.
          copyBtn.addClass("is-copied");
          const done = copyBtn.querySelector("span:last-child");
          if (done) done.textContent = "Copied";
          window.setTimeout(() => {
            copyBtn.removeClass("is-copied");
            if (done) done.textContent = "Copy";
          }, 2000);
        });
      };
      // 0.533.0: only the note list has breadcrumbs — a Showcase / board /
      // tasks tab link gets no pointer to something that isn't on screen.
      if (!target.noCrumbHint) copyRow.createDiv({
        cls: "stashpad-open-link-copyhint",
        text: "Right-click any breadcrumb for a link to that level of the path instead.",
      });
    }

    const footer = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    footer.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    const go = footer.createEl("button", { cls: "mod-cta", text: "Open" });

    const run = () => {
      const v = input.value.trim();
      if (!v) return;
      this.close();
      this.onSubmit(v);
    };
    go.onclick = () => run();
    this.scope.register([], "Enter", (e) => { e.preventDefault(); run(); });

    window.requestAnimationFrame(() => {
      input.focus();
      // Prefill from the clipboard when it already holds a Stashpad link — the
      // whole point is pasting, so save the paste. Selected so the user can
      // overwrite with a real paste if it's the wrong link. Best-effort.
      void readClipboardText(modalWin).then((t) => {
        if (!input.value && t && /obsidian:\/\/stashpad\?/i.test(t.trim())) {
          input.value = t.trim();
          input.select();
          autoHint.show(); // green "auto-pasted" confirmation
        }
      });
    });
  }
  onClose(): void { this.contentEl.empty(); }
}

export class CustomColorModal extends Modal {
  private value: string;
  private delivered = false;
  /** Whether the user actually changed the color. A dismiss (Esc/click-out)
   *  without touching anything must NOT apply the seeded default. (0.140.6) */
  private touched = false;
  constructor(
    app: App,
    seed: string | null,
    private onResult: (color: string | null, opts: { addToPalette: boolean }) => void,
  ) {
    super(app);
    this.value = seed && /^#[0-9a-f]{6}$/i.test(seed) ? seed : "#888888";
  }
  onOpen(): void {
    this.contentEl.empty();
    this.titleEl.setText("Custom color");
    this.modalEl.addClass("stashpad-custom-color-modal");

    const row = this.contentEl.createDiv({ cls: "stashpad-custom-color-row" });
    const preview = row.createDiv({ cls: "stashpad-custom-color-preview" });
    preview.style.background = this.value;

    // Native wheel — clicking the preview pops the OS color picker.
    const wheel = row.createEl("input", { type: "color" });
    wheel.value = this.value;
    wheel.addClass("stashpad-custom-color-wheel");
    preview.onclick = () => wheel.click();

    // Hex text input for direct entry. Synced both ways with the wheel.
    const hex = row.createEl("input", { type: "text" });
    hex.addClass("stashpad-custom-color-hex");
    hex.placeholder = "#RRGGBB";
    hex.value = this.value;
    hex.maxLength = 7;

    const sync = (next: string) => {
      const v = next.startsWith("#") ? next : "#" + next;
      if (!/^#[0-9a-f]{6}$/i.test(v)) return;
      this.touched = true;
      this.value = v;
      preview.style.background = v;
      wheel.value = v;
      if (hex.value !== v) hex.value = v;
    };
    wheel.oninput = () => sync(wheel.value);
    hex.oninput = () => sync(hex.value);

    const footer = this.contentEl.createDiv({ cls: "stashpad-color-footer" });
    const cancel = footer.createEl("button", { text: "Cancel" });
    cancel.onclick = () => { this.delivered = true; this.close(); };
    const save = footer.createEl("button", { cls: "mod-cta", text: "Save" });
    save.title = "Apply this color to the selection (without adding to your palette).";
    save.onclick = () => this.commit({ addToPalette: false });
    const add = footer.createEl("button", { cls: "mod-cta", text: "Add to palette" });
    add.title = "Apply and save this color so it appears as a tile next time.";
    add.onclick = () => this.commit({ addToPalette: true });

    this.scope.register([], "Enter", (e) => { e.preventDefault(); this.commit({ addToPalette: false }); });
    this.scope.register(["Mod"], "Enter", (e) => { e.preventDefault(); this.commit({ addToPalette: true }); });

    window.requestAnimationFrame(() => hex.focus());
  }
  private commit(opts: { addToPalette: boolean }): void {
    this.delivered = true;
    this.close();
    this.onResult(this.value, opts);
  }
  onClose(): void {
    if (!this.delivered && this.touched) {
      // Click-out / Esc AFTER changing the color → apply hastily (no palette
      // persistence), matching the user's "skip adding" intent. An UNtouched
      // dismiss is a cancel — don't paint the seeded default over the note.
      this.delivered = true;
      this.onResult(this.value, { addToPalette: false });
    }
    this.contentEl.empty();
  }
}

/** Compact color picker. Presents a grid of preset swatches and the user's
 *  saved custom palette, plus a "+" tile that opens CustomColorModal for
 *  arbitrary hex picking. The "no color" tile (slash) clears the assignment.
 *
 *  Behavior:
 *  - Arrow keys navigate the grid; Enter activates the highlighted tile.
 *    For preset/saved tiles that means apply-and-close. For the "+" tile
 *    it opens the custom-color submenu (this modal stays open behind it).
 *  - There is no Save button on this modal — clicking a preset is the
 *    explicit "apply" action.
 */
export class ColorPickerModal extends Modal {
  static DEFAULT_PALETTE: string[] = [
    "#E07A78", "#E08A47", "#E0A744", "#B0CC6E", "#6BC07A",
    "#5BA9CE", "#9B82C9", "#C57AB5", "#D75AA8",
  ];

  /** Active grid index for keyboard nav. -1 = no focus yet. */
  private focusIdx = -1;
  /** Guard so re-rendering the grid (handleDelete → onOpen) doesn't stack a
   *  second copy of the keyboard handlers on the persistent scope. (0.140.6) */
  private scopeBound = false;
  /** 0.199.4: DOM-level key handler used only when the modal lives in a
   *  secondary window (the keymap scope doesn't receive keys there). */
  private popoutKeyHandler: ((e: KeyboardEvent) => void) | null = null;
  /** Snapshot of selectable tiles in render order. The "+" tile is `kind:
   *  "add"` and opens CustomColorModal rather than committing directly. */
  private items: { kind: "none" | "preset" | "custom" | "add"; color: string | null; el: HTMLElement }[] = [];

  constructor(
    app: App,
    private currentColor: string | null,
    private customPalette: string[],
    private onPick: (color: string | null, opts: { addToPalette?: boolean }) => void | Promise<void>,
    /** Optional: invoked when the user clicks the ✕ on a saved tile.
     *  The host should remove the color from settings.customPalette and log
     *  the deletion. Returning a fresh palette array updates this modal in
     *  place so the user can keep deleting. */
    private onDeleteCustom?: (color: string) => Promise<string[]> | string[],
  ) { super(app); }

  onOpen(): void {
    this.contentEl.empty();
    this.titleEl.setText("Pick a color");
    this.modalEl.addClass("stashpad-color-modal");

    const grid = this.contentEl.createDiv({ cls: "stashpad-color-grid" });
    this.items = [];

    // "No color" tile (slash).
    const noTile = grid.createDiv({ cls: "stashpad-color-tile stashpad-color-none" });
    noTile.title = "No color";
    noTile.onclick = () => this.activate(0);
    this.items.push({ kind: "none", color: null, el: noTile });

    const allPresets = [...ColorPickerModal.DEFAULT_PALETTE, ...this.customPalette];
    for (const c of allPresets) {
      const tile = grid.createDiv({ cls: "stashpad-color-tile" });
      tile.style.background = c;
      tile.title = c;
      const isCustom = !ColorPickerModal.DEFAULT_PALETTE.some((d) => d.toLowerCase() === c.toLowerCase());
      const idx = this.items.length;
      tile.onclick = () => this.activate(idx);
      // Saved-custom tiles get a ✕ that deletes them from the persisted
      // palette. Defaults aren't deletable.
      if (isCustom && this.onDeleteCustom) {
        const del = tile.createSpan({ cls: "stashpad-color-tile-del", text: "×" });
        del.title = "Remove from palette";
        del.onclick = (e) => {
          e.stopPropagation();
          void this.handleDelete(c);
        };
      }
      this.items.push({ kind: isCustom ? "custom" : "preset", color: c, el: tile });
    }

    // "+" tile that opens the custom-color submenu.
    const addTile = grid.createDiv({ cls: "stashpad-color-tile stashpad-color-add" });
    addTile.title = "Custom color…";
    const addIdx = this.items.length;
    addTile.onclick = () => this.activate(addIdx);
    this.items.push({ kind: "add", color: null, el: addTile });

    // Initial focus: the tile matching currentColor, else the first preset.
    const seedIdx = this.items.findIndex((it) => {
      if (this.currentColor === null) return it.kind === "none";
      if (!this.currentColor) return false;
      return it.color !== null && it.color.toLowerCase() === this.currentColor.toLowerCase();
    });
    this.focusIdx = seedIdx >= 0 ? seedIdx : 0;
    this.refreshActive();

    // Keyboard nav: arrows move focus; Enter activates. Registered once — the
    // handlers read live this.focusIdx/this.items, so they survive a grid
    // rebuild; re-registering (handleDelete → onOpen) would stack duplicates.
    if (!this.scopeBound) {
      this.scope.register([], "ArrowRight", (e) => { e.preventDefault(); this.moveFocus(1); });
      this.scope.register([], "ArrowLeft",  (e) => { e.preventDefault(); this.moveFocus(-1); });
      this.scope.register([], "ArrowDown",  (e) => { e.preventDefault(); this.moveFocus(this.columns()); });
      this.scope.register([], "ArrowUp",    (e) => { e.preventDefault(); this.moveFocus(-this.columns()); });
      this.scope.register([], "Enter",      (e) => { e.preventDefault(); this.activate(this.focusIdx); });
      this.scopeBound = true;
    }

    // 0.199.4: in a SECONDARY window the keymap scope above never receives
    // keys (verified with trusted CDP key events: arrows were completely dead
    // in a pop-out — grid focus frozen, list guarded by isAnyModalOpen). Bind
    // plain DOM handlers on the modal's own document as the pop-out path.
    // Main-window modals keep the scope path only, so keys are never handled
    // twice.
    const doc = this.modalEl.ownerDocument;
    if (doc !== document && !this.popoutKeyHandler) {
      this.popoutKeyHandler = (e: KeyboardEvent): void => {
        const step: Record<string, number> = {
          ArrowRight: 1, ArrowLeft: -1, ArrowDown: this.columns(), ArrowUp: -this.columns(),
        };
        if (e.key in step) {
          e.preventDefault(); e.stopPropagation();
          this.moveFocus(step[e.key]);
        } else if (e.key === "Enter") {
          e.preventDefault(); e.stopPropagation();
          this.activate(this.focusIdx);
        } else if (e.key === "Escape") {
          e.preventDefault(); e.stopPropagation();
          this.close();
        }
      };
      doc.addEventListener("keydown", this.popoutKeyHandler, true);
    }

    // After paint, focus the modal so arrow keys land here, not in the
    // background view.
    window.requestAnimationFrame(() => (this.modalEl).focus());
  }

  /** Click or Enter on a tile. Preset/saved/none → apply immediately + close.
   *  Add → open the custom-color submenu (this modal hands off and closes). */
  private activate(i: number): void {
    if (i < 0 || i >= this.items.length) return;
    this.focusIdx = i;
    this.refreshActive();
    const it = this.items[i];
    if (it.kind === "add") {
      // Hand off to the custom submenu. We close this modal first so we
      // don't stack two on top of each other; the submenu fires onPick.
      this.close();
      new CustomColorModal(this.app, this.currentColor, (color, opts) => {
        void this.onPick(color, opts);
      }).open();
      return;
    }
    this.close();
    void this.onPick(it.color, { addToPalette: false });
  }

  /** Approximate column count from the rendered grid (for vertical arrows). */
  private columns(): number {
    if (!this.items.length) return 1;
    const grid = this.items[0].el.parentElement;
    if (!grid) return 1;
    const gridRect = grid.getBoundingClientRect();
    const tileRect = this.items[0].el.getBoundingClientRect();
    if (tileRect.width <= 0) return 1;
    // Rough: total width / (tile + gap). We use the displayed positions to
    // count tiles in the first row instead — more robust to gap rounding.
    const firstTop = tileRect.top;
    let cols = 0;
    for (const it of this.items) {
      const r = it.el.getBoundingClientRect();
      if (Math.abs(r.top - firstTop) < 1) cols++;
      else break;
    }
    void gridRect;
    return Math.max(1, cols);
  }

  private async handleDelete(color: string): Promise<void> {
    if (!this.onDeleteCustom) return;
    try {
      const next = await this.onDeleteCustom(color);
      // Re-render the grid in place with the updated palette so the user
      // can keep tidying.
      this.customPalette = Array.isArray(next) ? next : this.customPalette.filter((c) => c.toLowerCase() !== color.toLowerCase());
      this.onOpen();
    } catch (e) {
      // Swallow: host can show its own notice.
      console.warn("Stashpad: palette delete failed", e);
    }
  }

  private moveFocus(delta: number): void {
    if (!this.items.length) return;
    const next = Math.max(0, Math.min(this.items.length - 1, this.focusIdx + delta));
    this.focusIdx = next;
    this.refreshActive();
  }

  private refreshActive(): void {
    for (let i = 0; i < this.items.length; i++) {
      this.items[i].el.toggleClass("is-active", i === this.focusIdx);
    }
  }

  onClose(): void {
    if (this.popoutKeyHandler) {
      this.modalEl.ownerDocument.removeEventListener("keydown", this.popoutKeyHandler, true);
      this.popoutKeyHandler = null;
    }
    this.contentEl.empty();
  }
}

/** 0.319.0: review every composer draft (or one folder's) — load into the
 *  composer or delete. Drafts from other devices arrive via settings sync and
 *  show their device label; an edit-in-progress shows the note it edits. */
/** 0.413.0: the Nest Replies chooser — a few one-click options for tidying a
 *  thread of replies into a nested structure. */
export interface NestRepliesCallbacks {
  onNestRepliesToSelection: () => void;
  onNestSelectionIntoTargets: () => void;
  onNestAllInSubtree: () => void;
  subtreeLabel: string;
}
export class NestRepliesModal extends Modal {
  constructor(app: App, private cbs: NestRepliesCallbacks) { super(app); }
  onOpen(): void {
    this.titleEl.setText("Nest replies");
    const c = this.contentEl;
    c.empty();
    c.createDiv({ cls: "stashpad-drafts-help", text: "Reorganize replies into a nested thread. Nesting moves notes (changes their parent); it's undoable." });
    const opt = (title: string, desc: string, icon: string, fn: () => void): void => {
      const row = new Setting(c).setName(title).setDesc(desc);
      row.addButton((b) => b.setIcon(icon).setCta().setTooltip(title).onClick(() => { this.close(); fn(); }));
    };
    opt(
      "Nest replies under the selected note(s)",
      "Move every note replying to the cursored/selected note(s) so they become children of it.",
      "corner-down-right",
      this.cbs.onNestRepliesToSelection,
    );
    opt(
      "Nest the selected note(s) into what they reply to",
      "Move each selected reply under the note it replies to.",
      "corner-left-up",
      this.cbs.onNestSelectionIntoTargets,
    );
    opt(
      `Nest all replies in “${this.cbs.subtreeLabel}”`,
      "Move every reply in the current list under the note it replies to.",
      "list-tree",
      this.cbs.onNestAllInSubtree,
    );
  }
  onClose(): void { this.contentEl.empty(); }
}

/** 0.414.0: quick-capture a note from the file-preview modal (or a command). A
 *  toggle (default on) nests the new note under the current note; off lets you
 *  pick a destination via the composer's note picker on save. */
export interface QuickCaptureNestOpts {
  defaultLabel: string;
  onSave: (text: string, nestHere: boolean) => void;
  /** 0.656.1: closed without saving (Esc, Cancel, X, a tap outside) with text
   *  in the box; the caller keeps it (as a draft). */
  onUnsaved?: (text: string) => void;
}
export class QuickCaptureNestModal extends Modal {
  private ta: HTMLTextAreaElement | null = null;
  private saved = false;
  constructor(app: App, private opts: QuickCaptureNestOpts) { super(app); }
  onOpen(): void {
    this.titleEl.setText("Quick capture");
    const c = this.contentEl;
    c.empty();
    const ta = c.createEl("textarea", { cls: "stashpad-qc-input", attr: { placeholder: "Write a note…  (Ctrl/Cmd+Enter to save)", rows: "4", spellcheck: "true" } });
    this.ta = ta;
    let nestHere = true;
    new Setting(c)
      .setName(`Nest under “${this.opts.defaultLabel}”`)
      .setDesc("On: the note becomes a child of this note. Off: pick where it goes when you save.")
      .addToggle((t) => t.setValue(true).onChange((v) => { nestHere = v; }));
    const save = (): void => {
      const text = ta.value;
      if (!text.trim()) { notify("Nothing to capture."); return; }
      this.saved = true;
      this.close();
      this.opts.onSave(text, nestHere);
    };
    const actions = c.createDiv({ cls: "stashpad-split-actions" });
    actions.createEl("button", { text: "Cancel" }).onclick = () => this.close();
    actions.createEl("button", { text: "Save", cls: "mod-cta" }).onclick = save;
    ta.addEventListener("keydown", (e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); save(); } });
    window.setTimeout(() => ta.focus(), 30);
  }
  onClose(): void {
    const text = this.ta?.value.trim() ?? "";
    this.ta = null;
    this.contentEl.empty();
    if (!this.saved && text) this.opts.onUnsaved?.(text);
  }
}

/** 0.418.0: browse + restore the per-device settings backups (SettingsBackupStore
 *  writes them to a sync-excluded vault folder). Restoring snapshots the current
 *  settings first, so it's reversible. */
export class SettingsBackupModal extends Modal {
  constructor(app: App, private plugin: StashpadPlugin) { super(app); }
  onOpen(): void {
    this.titleEl.setText("Restore settings from a backup");
    void this.render();
  }
  onClose(): void { this.contentEl.empty(); }
  private async render(): Promise<void> {
    const c = this.contentEl;
    c.empty();
    c.createDiv({ cls: "stashpad-drafts-help", text: "Per-device snapshots of your settings (data.json), kept in a sync-excluded vault folder so another device overwriting your settings can't erase them. Restoring first snapshots your CURRENT settings (as “<device>-before-restore”), writes the chosen one, then asks you to reload." });
    const groups = await this.plugin.settingsBackup.list();
    if (!groups.length) { c.createDiv({ cls: "stashpad-drafts-empty", text: "No settings backups yet — they're written automatically (~every 90s while settings change)." }); return; }
    const me = this.plugin.deviceId();
    const mo = moment as unknown as (ms: number) => { format: (f: string) => string; fromNow: () => string };
    for (const g of groups) {
      c.createDiv({ cls: "stashpad-drafts-folder", text: g.device === me ? `${g.device} — this device` : g.device });
      for (const b of g.backups) {
        const row = c.createDiv({ cls: "stashpad-drafts-row" });
        const meta = row.createDiv({ cls: "stashpad-drafts-meta" });
        meta.createSpan({ text: `${mo(b.ts).format("MMM D, YYYY · h:mm A")}  ·  ${mo(b.ts).fromNow()}` });
        const actions = row.createDiv({ cls: "stashpad-drafts-actions" });
        const restore = actions.createEl("button", { cls: "mod-cta", text: "Restore" });
        restore.onclick = () => {
          new ConfirmModal(
            this.app,
            "Restore this settings backup?",
            `This replaces your current settings with the ${g.device === me ? "this-device" : g.device} snapshot from ${mo(b.ts).format("MMM D, h:mm A")}. Your current settings are saved as a “before-restore” backup first, so you can undo it. You'll need to reload Obsidian to apply everywhere.`,
            "Restore",
            (ok) => { if (ok) { void this.plugin.restoreSettingsBackup(b.path).then(() => this.close()); } },
          ).open();
        };
      }
    }
  }
}

/** 0.507.0: normalize a line to a comparable "title" for duplicate matching —
 *  strip a leading markdown marker (`#`, `>`, `-`/`*`/`+`) and a task checkbox so
 *  a draft "- [ ] Buy milk" matches a saved note titled "Buy milk". Applied to
 *  BOTH the draft's first line and each note's first line so they compare alike. */
function draftDupTitle(line: string): string {
  return line.replace(/^[#>\-*+\s]+/, "").replace(/^\[[ xX]?\]\s*/, "").trim();
}

/** 0.567.0: one folder's scanned notes. `complete` is false when some notes
 *  couldn't be checked, so "no matches" can't be trusted. 0.573.2: each note
 *  carries its body (for the comparison view) and a prepared form for the
 *  normalized + fuzzy match (draft-match.ts), not just its title. */
interface ScannedNote {
  id: string;
  title: string;
  /** `title` normalized, for the first-line (Sift) fallback. */
  titleNorm: string;
  /** Body without frontmatter, capped at NOTE_BODY_CAP, for the review. */
  body: string;
  prepared: PreparedNote;
}
interface FolderTitles { titles: ScannedNote[]; complete: boolean }
/** One draft's matches, strongest first. */
interface DraftMatchHit { note: ScannedNote; m: DraftMatch }

/** Longest body kept per scanned note. A leftover draft matches near the start
 *  of its note, so the tail of a very long note adds cost and nothing else. */
const NOTE_BODY_CAP = 20_000;
/** Longest body kept per note for the comparison view (it shows the opening
 *  stretch only). */
const NOTE_DISPLAY_CAP = 3_000;

/** Frontmatter `created` → epoch ms (ISO string or number), null if unusable. */
function parseCreatedMs(v: unknown): number | null {
  const ms = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

export class ComposerDraftsModal extends Modal {
  /** `folder`: the composer it was opened from. Its drafts come first; every
   *  other folder's follow (0.716.0). */
  constructor(app: App, private plugin: StashpadPlugin, private folder?: string) { super(app); }

  /** 0.507.0: per-folder note-title index, built lazily + cached for the modal's
   *  lifetime so several drafts in the same folder share one scan. Reads files
   *  (titles are the first body line, not in the metadata cache).
   *
   *  0.567.0: the scan used to report "no duplicates" for drafts that DID have
   *  matches. Three holes, all closed here:
   *  - it ran before Obsidian finished indexing, and skipped any note whose
   *    frontmatter wasn't parsed yet (no `id` in the cache = "not a Stashpad
   *    note"). Now it waits for the index (`whenVaultIndexed`), and a note the
   *    cache still hasn't parsed has its `id` read from the file itself.
   *  - it stopped at the first 400 files, in no particular order. Now it reads
   *    every note in the folder.
   *  - it only looked at files sitting directly in the folder. Now it walks the
   *    same subtree the list does (`collectMarkdown`).
   *  If any note still couldn't be read, `complete` is false and the badge says
   *  so instead of claiming "no duplicates". */
  private titleCache = new Map<string, Promise<FolderTitles>>();
  /** Files read at once — enough to hide per-read latency on a network share
   *  without flooding it. */
  private static readonly TITLE_SCAN_BATCH = 16;
  private indexReady: Promise<void> | null = null;
  private closed = false;

  /** Resolves once Obsidian's initial index is done (or its 60 s cap passes). */
  private waitForIndex(): Promise<void> {
    if (!this.indexReady) this.indexReady = new Promise((resolve) => this.plugin.whenVaultIndexed(resolve));
    return this.indexReady;
  }

  private folderTitles(folder: string): Promise<FolderTitles> {
    const cached = this.titleCache.get(folder);
    if (cached) return cached;
    const p = (async (): Promise<FolderTitles> => {
      await this.waitForIndex();
      // Same enumeration as TreeIndex.rebuild (vault-wide when there's no folder).
      const files = folder ? collectMarkdown(this.app, folder) : this.app.vault.getMarkdownFiles();
      const titles: ScannedNote[] = [];
      let complete = true;
      const scan = async (f: TFile): Promise<void> => {
        const cachedFm = this.app.metadataCache.getFileCache(f)?.frontmatter;
        let content: string;
        try { content = await this.app.vault.cachedRead(f); } catch { complete = false; return; }
        const { fm, body } = splitFrontmatter(content);
        // The cache can lag the file (cold index, a note just synced in) —
        // fall back to the frontmatter in the file itself.
        const id = readId(cachedFm?.id) ?? readId(fm.id);
        if (!id) return; // not a Stashpad note
        const line = body.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0);
        const title = (line ? draftDupTitle(line) : "") || titleFromBasename(f.basename);
        const kept = body.trim().slice(0, NOTE_BODY_CAP);
        const created = parseCreatedMs(cachedFm?.created ?? fm.created);
        // 0.573.3: only the opening stretch is ever displayed, so keep a short
        // copy for the review rather than the 20k used for matching.
        titles.push({ id, title, titleNorm: normalizeForMatch(title), body: kept.slice(0, NOTE_DISPLAY_CAP), prepared: prepareNote(kept, created) });
      };
      for (let i = 0; i < files.length; i += ComposerDraftsModal.TITLE_SCAN_BATCH) {
        if (this.closed) return { titles, complete: false };
        await Promise.all(files.slice(i, i + ComposerDraftsModal.TITLE_SCAN_BATCH).map(scan));
      }
      // The 60 s cap fired before Obsidian's initial load finished, so the
      // folder's file list itself may not be final yet. (Only `initialized`, not
      // vaultIndexing(): that is also true while any one note re-parses, e.g.
      // right after an edit, which doesn't make this scan incomplete.)
      if ((this.app.metadataCache as unknown as { initialized?: boolean }).initialized === false) complete = false;
      return { titles, complete };
    })();
    this.titleCache.set(folder, p);
    return p;
  }

  /** 0.573.2: per-draft match lists, shared by the badge and the "discard
   *  already-sent" bulk action so each draft is compared once per modal. */
  private matchCache = new Map<string, Promise<{ hits: DraftMatchHit[]; complete: boolean }>>();

  /** Every note in the draft's folder that matches it, strongest first:
   *  normalized exact / prefix / contained / timing / extends / fuzzy-similar
   *  (draft-match.ts), plus the pre-0.573 first-line Sift match as a fallback so
   *  nothing that used to match stops matching. */
  private draftMatches(d: ComposerDraft): Promise<{ hits: DraftMatchHit[]; complete: boolean }> {
    // 0.573.3: keyed by text too, so a draft edited (or synced in) while the
    // modal is open is compared afresh, not judged by its old text.
    const cacheKey = `${d.id}\u0000${d.modified}\u0000${d.text}`;
    const cached = this.matchCache.get(cacheKey);
    if (cached) return cached;
    const p = this.folderTitles(d.folder).then(async ({ titles, complete }) => {
      // One draft per task, so a big folder with many drafts doesn't hold the
      // main thread for the whole comparison (the modal stays responsive).
      await new Promise<void>((r) => window.setTimeout(r, 0));
      const pd = prepareDraft(d.text || "", d.modified);
      const firstLine = (d.text || "").split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? "";
      const query = normalizeForMatch(draftDupTitle(firstLine));
      const hits: DraftMatchHit[] = [];
      for (const note of titles) {
        let m = compareDraftToNote(pd, note.prepared);
        if (!m && query.length >= 3 && note.titleNorm && siftMatch(query, note.titleNorm)) m = { kind: "title", score: 0 };
        if (m) hits.push({ note, m });
      }
      hits.sort((a, b) => compareMatches(a.m, b.m));
      return { hits, complete };
    });
    this.matchCache.set(cacheKey, p);
    return p;
  }

  /** 0.573.3: discard only if the draft still holds the text that was
   *  compared. The modal can sit open while another device extends a draft;
   *  deleting it then would throw away text nobody reviewed. Returns the ids
   *  actually discarded. */
  private async discardIfUnchanged(checked: ComposerDraft[]): Promise<{ done: number; changed: number }> {
    const live = this.plugin.settings.composerDrafts ?? {};
    const ok = checked.filter((d) => {
      const cur = live[d.id];
      return !!cur && cur.text === d.text && cur.modified === d.modified;
    });
    if (ok.length) await this.plugin.deleteComposerDrafts(ok.map((d) => d.id));
    return { done: ok.length, changed: checked.length - ok.length };
  }

  /** Discard result → one message, then re-render the list. */
  private reportDiscard(r: { done: number; changed: number }): void {
    const parts: string[] = [];
    if (r.done) parts.push(r.done === 1 ? "Draft discarded." : `${r.done} drafts discarded.`);
    if (r.changed) parts.push(`${r.changed === 1 ? "A draft" : `${r.changed} drafts`} changed since this list was checked and ${r.changed === 1 ? "was" : "were"} kept. Check again.`);
    if (parts.length) notify(parts.join(" "));
    this.render();
  }

  /** Render the duplicate-match badge for one draft. Strong matches ("Already
   *  sent") and weaker ones ("N similar") look different; click (or Enter)
   *  opens the comparison review in `review`, the row's panel below the text. */
  private renderMatchBadge(host: HTMLElement, review: HTMLElement, d: ComposerDraft): void {
    const firstLine = (d.text || "").split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? "";
    const query = draftDupTitle(firstLine);
    // Too short to be a meaningful match (same bar as before; also covers a
    // draft that normalizes to nothing, e.g. only a tag).
    if (query.length < 3 && normalizeForMatch(d.text).length < 3) return;
    const indexing = this.plugin.vaultIndexing();
    const badge = host.createSpan({
      cls: "stashpad-drafts-dup-badge is-checking",
      text: indexing ? "Waiting for index…" : "Checking…",
    });
    if (indexing) {
      badge.setAttr("aria-label", "Obsidian is still indexing the vault. The duplicate check runs once it finishes.");
      void this.waitForIndex().then(() => {
        if (!badge.hasClass("is-checking")) return;
        badge.setText("Checking…");
        badge.removeAttribute("aria-label");
      });
    }
    void this.draftMatches(d).then(({ hits, complete }) => {
      badge.removeClass("is-checking");
      badge.removeAttribute("aria-label");
      badge.empty();
      if (!hits.length) {
        badge.addClass("is-none");
        if (complete) { badge.setText("No duplicates"); return; }
        badge.setText("Not fully checked");
        badge.setAttr("aria-label", "Some notes in this folder couldn't be checked (Obsidian was still indexing, or a file couldn't be read), so there may be matches this check missed.");
        return;
      }
      const strong = STRONG_MATCH_KINDS.has(hits[0].m.kind);
      const n = hits.length;
      badge.addClass(strong ? "is-hit" : "is-similar");
      setIcon(badge.createSpan({ cls: "stashpad-drafts-dup-icon" }), strong ? "copy-check" : "copy");
      const label = strong
        ? `${MATCH_KIND_LABEL[hits[0].m.kind]}${n > 1 ? ` · ${n} matches` : ""}`
        : `${n} similar`;
      badge.createSpan({ text: ` ${label}` });
      badge.setAttr("role", "button");
      badge.tabIndex = 0;
      badge.setAttr("aria-expanded", "false");
      badge.setAttr("aria-label", `${label}. Compare this draft with ${n === 1 ? "the matching note" : `the ${n} matching notes`}.`);
      const toggle = (): void => {
        const open = review.hasClass("is-open");
        if (open) { review.removeClass("is-open"); review.empty(); }
        else { review.addClass("is-open"); this.renderReview(review, d, hits); }
        badge.setAttr("aria-expanded", open ? "false" : "true");
      };
      badge.onclick = (e): void => { e.preventDefault(); e.stopPropagation(); toggle(); };
      badge.onkeydown = (e): void => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); toggle(); }
      };
    });
  }

  /** Most matches shown in one review; the rest are counted. */
  private static readonly REVIEW_CAP = 10;

  /** 0.573.2: the comparison review — for each matching note, what kind of
   *  match it is, a word-by-word comparison with the draft, and actions. */
  private renderReview(host: HTMLElement, d: ComposerDraft, hits: DraftMatchHit[]): void {
    host.empty();
    host.createDiv({
      cls: "stashpad-drafts-review-legend",
      text: "Compared with this draft: underlined words are only in the note, struck-out words are only in the draft.",
    });
    for (const { note, m } of hits.slice(0, ComposerDraftsModal.REVIEW_CAP)) {
      const card = host.createDiv({ cls: `stashpad-drafts-match is-${m.kind}` });
      const head = card.createDiv({ cls: "stashpad-drafts-match-head" });
      const pct = m.kind === "similar" || m.kind === "timing" ? ` ${Math.round(m.score * 100)}%` : "";
      head.createSpan({ cls: "stashpad-drafts-match-kind", text: MATCH_KIND_LABEL[m.kind] + pct });
      const shortTitle = note.title.length > 70 ? note.title.slice(0, 70).replace(/\s+\S*$/, "") + "…" : note.title;
      head.createSpan({ cls: "stashpad-drafts-match-title", text: shortTitle || "(untitled)" });
      const created = note.prepared.created;
      if (created !== null) {
        const gap = Math.round((created - d.modified) / 1000);
        const when = Math.abs(gap) <= 120
          ? (gap >= 0 ? `created ${gap}s after this draft's last edit` : `created ${-gap}s before this draft's last edit`)
          : `created ${(moment as unknown as (ms: number) => { fromNow: () => string })(created).fromNow()}`;
        card.createDiv({ cls: "stashpad-drafts-match-when", text: when });
      }
      const cmp = card.createDiv({ cls: "stashpad-drafts-diff" });
      // Compare against the note's opening stretch: a leftover matches near the
      // start, and a whole long note would bury the comparison.
      const noteHead = note.body.split(/\s+/).slice(0, Math.max(60, (d.text || "").split(/\s+/).length * 2 + 20)).join(" ");
      const diff = wordDiff(d.text || "", noteHead);
      if (diff) {
        // 0.573.3: <ins>/<del> carry the meaning semantically, and a hidden
        // prefix says it out loud: screen readers ignore aria-label on a
        // plain span, so underline/strike alone told them nothing.
        for (const part of diff) {
          if (part.type === "same") cmp.createSpan({ cls: "is-same", text: part.text });
          else {
            const el = cmp.createEl(part.type === "add" ? "ins" : "del", { cls: `is-${part.type}` });
            el.createSpan({ cls: "stashpad-sr-only", text: part.type === "add" ? "only in the note: " : "only in the draft: " });
            el.appendText(part.text);
          }
          cmp.appendText(" ");
        }
        if (noteHead.length < note.body.length) cmp.createSpan({ cls: "is-more", text: "…" });
      } else {
        cmp.createDiv({ text: `Draft: ${(d.text || "").slice(0, 400)}` });
        cmp.createDiv({ text: `Note: ${note.body.slice(0, 400)}` });
      }
      const actions = card.createDiv({ cls: "stashpad-drafts-match-actions" });
      const open = actions.createEl("button", { text: "Open note" });
      open.setAttr("aria-label", `Open the note "${note.title.slice(0, 60)}" in a new tab`);
      open.onclick = () => { void this.plugin.openDeepLinkTarget(d.folder, note.id, { forceNewTab: true }); };
      const del = actions.createEl("button", { cls: "mod-warning", text: "Discard draft" });
      del.setAttr("aria-label", "Discard this draft (the note is kept)");
      del.onclick = () => { void this.discardIfUnchanged([d]).then((r) => this.reportDiscard(r)); };
    }
    if (hits.length > ComposerDraftsModal.REVIEW_CAP) {
      host.createDiv({ cls: "stashpad-drafts-review-more", text: `${hits.length - ComposerDraftsModal.REVIEW_CAP} more matching notes not shown.` });
    }
  }

  /** 0.573.2: once every draft is checked, offer to discard the ones whose
   *  whole text is verifiably in a note (exact / prefix / contained — not the
   *  "likely" or "similar" kinds), after a confirmation that lists them. */
  private renderBulkDiscard(host: HTMLElement, drafts: ComposerDraft[]): void {
    const candidates = drafts.filter((d) => d.kind !== "edit");
    if (!candidates.length) return;
    void Promise.all(candidates.map((d) => this.draftMatches(d).then((r) => ({ d, r })))).then((rows) => {
      if (this.closed || !host.isConnected) return;
      const sent = rows.filter(({ r }) => r.hits.length && VERIFIED_MATCH_KINDS.has(r.hits[0].m.kind)).map(({ d }) => d);
      host.empty();
      if (!sent.length) return;
      const btn = host.createEl("button", { text: `Discard ${sent.length} already-sent draft${sent.length === 1 ? "" : "s"}…` });
      btn.onclick = () => {
        const list = sent.map((d) => `• ${(d.text || "").trim().split(/\r?\n/)[0].slice(0, 80)}`).join("\n");
        new ConfirmModal(
          this.app,
          `Discard ${sent.length} draft${sent.length === 1 ? "" : "s"}?`,
          `The whole text of each of these drafts is already in a note, so the notes keep it:\n\n${list}`,
          "Discard",
          (ok) => { if (ok) void this.discardIfUnchanged(sent).then((r) => this.reportDiscard(r)); },
        ).open();
      };
    });
  }
  onOpen(): void {
    this.titleEl.setText("Composer drafts");
    this.modalEl.addClass("stashpad-drafts-modal");
    this.render();
  }
  onClose(): void { this.closed = true; this.contentEl.empty(); }
  /** 0.685.1: a row per password-protected folder whose drafts are locked. */
  private renderLocked(c: HTMLElement, locked: Map<string, ComposerDraft[]>): void {
    for (const [folder, list] of locked) {
      const name = folder.split("/").pop() || folder, n = `${list.length} draft${list.length === 1 ? "" : "s"}`;
      // 0.685.4: the folder may have moved out of the one whose password it is.
      const owners = [...new Set(list.map((d) => this.plugin.draftKeyFolder(d)))];
      const whose = owners.every((f) => f === folder || folder.startsWith(`${f}/`)) ? "the folder's password" : `the password of ${owners.map((f) => `\u201c${f.split("/").pop() || f}\u201d`).join(" and ")}`;
      const row = c.createDiv({ cls: "stashpad-drafts-row" });
      row.createDiv({ cls: "stashpad-drafts-preview", text: `${n} in \u201c${name}\u201d ${list.length === 1 ? "is" : "are"} locked. Enter ${whose} to read ${list.length === 1 ? "it" : "them"}.` });
      const actions = row.createDiv({ cls: "stashpad-drafts-actions" });
      const unlock = actions.createEl("button", { cls: "mod-cta", text: "Unlock" });
      unlock.onclick = () => {
        void (async () => {
          for (const f of owners) {
            const dek = await this.plugin.ensureFolderUnlocked(f);
            if (!dek) return;
            dek.fill(0);
          }
          await this.plugin.openLockedDrafts();
          if (lockedDrafts(this.plugin.settings.composerDrafts, folder).size) notify(`Some drafts in \u201c${name}\u201d can't be opened with the folder's current key.`);
          if (!this.closed) this.render();
        })();
      };
      const del = actions.createEl("button", { cls: "mod-warning", text: "Discard" });
      del.onclick = () => {
        new ConfirmModal(this.app, `Discard ${n}?`, `You can't see what's in ${list.length === 1 ? "it" : "them"} without ${whose}. Discarded drafts can't be brought back.`, "Discard",
          (ok) => { if (ok) void this.plugin.deleteComposerDrafts(list.map((d) => d.id)).then(() => { if (!this.closed) this.render(); }); }).open();
      };
    }
  }
  private render(): void {
    const c = this.contentEl;
    c.empty();
    // 0.345.4: dedupe with the SAME helper the chip uses (drop effectively-empty
    // drafts + collapse whitespace/content duplicates), so the modal list and the
    // chip count can't diverge (was: chip "2", modal ~10 empty `[[]]` entries).
    const all = visibleDrafts(this.plugin.settings.composerDrafts, this.folder);
    // 0.716.0: opened from a composer, its folder's locked drafts lead and the
    // other folders' come last; opened for all folders, every one leads.
    const locked = lockedDrafts(this.plugin.settings.composerDrafts);
    const lockedFirst = this.folder ? lockedDrafts(this.plugin.settings.composerDrafts, this.folder) : locked;
    const lockedLast = new Map([...locked].filter(([f]) => !lockedFirst.has(f)));
    const history = (): void => {
      const b = c.createDiv({ cls: "stashpad-drafts-actions" }).createEl("button", { text: "Draft history…" });
      b.onclick = () => { this.close(); this.plugin.openDraftHistory(); };
    };
    if (!all.length && !locked.size) { c.createDiv({ cls: "stashpad-drafts-empty", text: "No drafts." }); history(); return; }
    this.renderLocked(c, lockedFirst);
    // Two folders can share a name: those show their whole path.
    const folders = new Set([...all.map((d) => d.folder), ...(this.folder ? [this.folder] : [])]);
    const nameOf = (f: string): string => f.split("/").pop() || f;
    const heading = (f: string): void => {
      const shared = [...folders].some((o) => o !== f && nameOf(o) === nameOf(f));
      c.createDiv({ cls: "stashpad-drafts-folder", text: shared ? f : nameOf(f) });
    };
    // Its folder has none: say so, so the others' aren't taken for its own.
    if (this.folder && !lockedFirst.size && all[0]?.folder !== this.folder) {
      heading(this.folder);
      c.createDiv({ cls: "stashpad-drafts-help", text: "No drafts in this folder. Drafts in other folders are below." });
    }
    if (all.length) this.renderReadable(c, all, heading);
    this.renderLocked(c, lockedLast);
    history();
  }
  private renderReadable(c: HTMLElement, all: ComposerDraft[], heading: (folder: string) => void): void {
    c.createDiv({ cls: "stashpad-drafts-help", text: "Load puts a draft in that folder's composer (whatever is there now is kept as its own draft). Discard is immediate. Click a match badge to compare a draft with the notes it matches." });
    // 0.573.2: filled in once every draft's matches are known.
    this.renderBulkDiscard(c.createDiv({ cls: "stashpad-drafts-bulk" }), this.folder ? all.filter((d) => d.folder === this.folder) : all); // from a composer: only its own folder's
    const me = this.plugin.deviceId();
    let lastFolder: string | null = null;
    for (const d of all) {
      if (d.folder !== lastFolder) {
        heading(d.folder);
        lastFolder = d.folder;
      }
      const row = c.createDiv({ cls: "stashpad-drafts-row" + (d.kind === "edit" ? " is-edit" : "") });
      const meta = row.createDiv({ cls: "stashpad-drafts-meta" });
      if (d.kind === "edit") meta.createSpan({ cls: "stashpad-drafts-badge", text: `Editing: ${d.edit?.title || "note"}` });
      const ago = (ms: number): string => (moment as unknown as (ms: number) => { fromNow: () => string })(ms).fromNow();
      const parts = [d.device === me ? "This device" : d.device, `edited ${ago(d.modified)}`];
      if (Math.abs(d.created - d.modified) > 60_000) parts.push(`started ${ago(d.created)}`);
      if (d.replyTo?.title) parts.push(`reply to \u201c${d.replyTo.title}\u201d`);
      // 0.484.2: where it was composed, so two same-folder drafts are tellable
      // apart and you know where loading it will put you.
      if (d.origin?.title) parts.push(`under \u201c${d.origin.title}\u201d`);
      meta.createSpan({ text: parts.join("  \u00b7  ") });
      // 0.507.0: per-draft duplicate badge — how many saved notes in this draft's
      // folder already match it (by title). Only for real drafts (an edit draft
      // trivially matches the note it's editing). Click to open the matches.
      const preview = (d.text.trim() || "(empty)").split(/\r?\n/).slice(0, 3).join(" ⏎ ");
      row.createDiv({ cls: "stashpad-drafts-preview", text: preview.length > 220 ? preview.slice(0, 220) + "…" : preview });
      // 0.573.2: the comparison review opens here, between the text and the buttons.
      const review = row.createDiv({ cls: "stashpad-drafts-review" });
      if (d.kind !== "edit") this.renderMatchBadge(meta, review, d);
      const actions = row.createDiv({ cls: "stashpad-drafts-actions" });
      const load = actions.createEl("button", { cls: "mod-cta", text: d.kind === "edit" ? "Resume editing" : "Load into composer" });
      load.onclick = () => { void this.plugin.loadComposerDraft(d.id).then(() => this.close()); };
      const copy = actions.createEl("button", { text: "Copy" });
      copy.onclick = () => { void navigator.clipboard?.writeText(d.text).then(() => notify("Draft copied.")); };
      const del = actions.createEl("button", { cls: "mod-warning", text: "Discard" });
      del.onclick = () => { void this.plugin.deleteComposerDraft(d.id).then(() => { notify("Draft discarded."); this.render(); }); };
    }
  }
}

/** 0.338.0: editor for a single text snippet — name, trigger, value (with
 *  template variables), icon, and whether it shows as a toolbar button. Calls
 *  `onSave` with the edited snippet; the caller appends or replaces by id. */
export class SnippetEditModal extends Modal {
  private draft: import("./snippets").Snippet;
  /** 0.346.0: the full current snippet list (incl. this one), for the
   *  duplicate-trigger check on save. */
  constructor(app: App, initial: import("./snippets").Snippet, private onSave: (s: import("./snippets").Snippet) => void | Promise<void>, private all: import("./snippets").Snippet[] = []) {
    super(app);
    this.draft = { ...initial };
  }
  onOpen(): void {
    const { contentEl } = this;
    this.titleEl.setText(this.draft.name ? "Edit snippet" : "New snippet");
    contentEl.empty();

    new Setting(contentEl).setName("Name").setDesc("Shown in the tooltip and the snippets menu.")
      .addText((t) => { t.setValue(this.draft.name).onChange((v) => { this.draft.name = v; }); });

    new Setting(contentEl).setName("Value").setDesc("The text to insert. Template variables: {{date}}, {{time}}, {{date:FORMAT}}, {{title}}.")
      .addTextArea((t) => { t.setValue(this.draft.value).onChange((v) => { this.draft.value = v; }); t.inputEl.rows = 4; t.inputEl.addClass("stashpad-snippet-value"); });

    new Setting(contentEl).setName("Trigger (optional)").setDesc("Type this then a space to auto-expand it, e.g. “:sig”. Leave blank for no auto-expand.")
      .addText((t) => t.setValue(this.draft.trigger).onChange((v) => { this.draft.trigger = v.trim(); }));

    // 0.346.0: match the trigger case-sensitively (default off = case-insensitive).
    new Setting(contentEl).setName("Case-sensitive trigger")
      .setDesc("On: the trigger must be typed with matching case. Off (default): matches any case.")
      .addToggle((t) => t.setValue(this.draft.caseSensitive === true).onChange((v) => { this.draft.caseSensitive = v; }));

    // 0.346.0: activate / deactivate without deleting. Off: no auto-expand, no
    // toolbar button, hidden from the Snippets menu.
    new Setting(contentEl).setName("Active")
      .setDesc("Off: keep the snippet but stop it auto-expanding and showing on the toolbar.")
      .addToggle((t) => t.setValue(this.draft.enabled !== false).onChange((v) => { this.draft.enabled = v; }));

    new Setting(contentEl).setName("Show as toolbar button")
      .setDesc("On: a button on the formatting toolbar. Off: reachable from the toolbar's Snippets menu.")
      .addToggle((t) => t.setValue(this.draft.button).onChange((v) => { this.draft.button = v; }));

    new Setting(contentEl).setName("Icon (optional)").setDesc("A Lucide icon name for the button (e.g. “calendar”, “signature”).")
      .addText((t) => { t.setValue(this.draft.icon).onChange((v) => { this.draft.icon = v.trim(); }); new IconSuggest(this.app, t.inputEl); });

    // 0.351.0: place the snippet's toolbar button at the START (before the
    // built-in buttons) or the END of the formatting toolbar. Default: end.
    new Setting(contentEl).setName("Button placement")
      .setDesc("Where the toolbar button sits: at the start (before the built-in buttons) or the end.")
      .addDropdown((d) => d
        .addOption("end", "End (default)")
        .addOption("start", "Start")
        .setValue(this.draft.buttonPlacement === "start" ? "start" : "end")
        .onChange((v) => { this.draft.buttonPlacement = v === "start" ? "start" : "end"; }));

    // 0.602.0: which devices show the button. On the other kind of device the
    // snippet is in the Snippets menu instead.
    new Setting(contentEl).setName("Show button on")
      .setDesc("Which devices get the toolbar button. On other devices, pick it from the toolbar's snippet menu.")
      .addDropdown((d) => {
        for (const p of ["both", "desktop", "mobile"] as const) d.addOption(p, TOOLBAR_PLATFORM_LABELS[p]);
        d.setValue(readToolbarPlatform(this.draft.buttonPlatform))
          .onChange((v) => { const p = readToolbarPlatform(v); this.draft.buttonPlatform = p === "both" ? undefined : p; });
      });

    const actions = new Setting(contentEl);
    actions.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
    actions.addButton((b) => b.setButtonText("Save").setCta().onClick(() => {
      if (!this.draft.name.trim() && !this.draft.value.trim()) { notify("Give the snippet a name or a value."); return; }
      if (!this.draft.name.trim()) this.draft.name = this.draft.value.slice(0, 24);
      // 0.346.0: block a save whose trigger collides with another snippet's
      // (respecting case-sensitivity) — a shadowed trigger would never expand.
      const clash = findTriggerCollision(this.draft, this.all);
      if (clash) { notify(`Trigger “${this.draft.trigger}” already used by “${clash.name || "another snippet"}”. Change it or clear one.`); return; }
      void this.onSave(this.draft);
      this.close();
    }));
  }
  onClose(): void { this.contentEl.empty(); }
}

/** 0.340.0: import snippets from CSV/TSV (paste or file). Dedupes exact matches,
 *  and for a same-trigger-different-value clash offers Replace or Keep both. */
export class SnippetImportModal extends Modal {
  private text = "";
  private mode: "replace" | "keep-both" = "keep-both";
  private summaryEl: HTMLElement | null = null;
  private importBtn: HTMLButtonElement | null = null;
  constructor(app: App, private existing: import("./snippets").Snippet[], private onImport: (merged: import("./snippets").Snippet[], stats: { added: number; skipped: number; conflicts: number }) => void | Promise<void>) { super(app); }

  onOpen(): void {
    const { contentEl } = this;
    this.titleEl.setText("Import snippets");
    contentEl.empty();
    contentEl.createEl("p", { cls: "setting-item-description", text: "Paste CSV or TSV (e.g. from a spreadsheet). Columns: “trigger, value” or “name, trigger, value”. A header row is skipped. Exact duplicates are ignored." });

    const ta = contentEl.createEl("textarea", { cls: "stashpad-snippet-import", attr: { placeholder: ":sig\\tBest,\\n{{date}}\\n:addr\\t123 Main St", rows: "6" } });
    ta.addEventListener("input", () => { this.text = ta.value; this.updateSummary(); });

    const row = contentEl.createDiv({ cls: "stashpad-import-actions" });
    const fileBtn = row.createEl("button", { text: "Load file…" });
    const fileInput = row.createEl("input", { cls: "stashpad-qc-fileinput", attr: { type: "file", accept: ".csv,.tsv,.txt" } });
    fileBtn.onclick = () => fileInput.click();
    fileInput.onchange = async () => {
      const f = fileInput.files?.[0];
      if (!f) return;
      try { const t = await f.text(); ta.value = t; this.text = t; this.updateSummary(); }
      catch { notify("Couldn't read that file."); }
    };

    // Conflict handling.
    new Setting(contentEl).setName("When a trigger already exists with a different value")
      .setDesc("Replace overwrites the existing value; Keep both adds the imported one as a variation.")
      .addDropdown((d) => { d.addOption("keep-both", "Keep both (merge variations)"); d.addOption("replace", "Replace existing"); d.setValue(this.mode).onChange((v) => { this.mode = v as "replace" | "keep-both"; this.updateSummary(); }); });

    this.summaryEl = contentEl.createDiv({ cls: "stashpad-import-summary setting-item-description" });

    const actions = new Setting(contentEl);
    actions.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
    actions.addButton((b) => { this.importBtn = b.buttonEl; b.setButtonText("Import").setCta().onClick(() => this.doImport()); });
    this.updateSummary();
  }

  private candidates(): import("./snippets").Snippet[] {
    return this.text.trim() ? snippetsFromRows(parseDelimited(this.text)) : [];
  }

  private updateSummary(): void {
    if (!this.summaryEl) return;
    const cands = this.candidates();
    const stats = mergeSnippets(this.existing, cands, this.mode);
    this.summaryEl.setText(cands.length === 0 ? "Nothing to import yet." :
      `${cands.length} parsed · ${stats.added} new · ${stats.skipped} exact duplicate(s) skipped · ${stats.conflicts} conflict(s) (${this.mode === "replace" ? "replaced" : "kept both"}).`);
    if (this.importBtn) this.importBtn.disabled = cands.length === 0;
  }

  private doImport(): void {
    const cands = this.candidates();
    if (!cands.length) { notify("Nothing to import."); return; }
    const { result, added, skipped, conflicts } = mergeSnippets(this.existing, cands, this.mode);
    void this.onImport(result, { added, skipped, conflicts });
    this.close();
  }
  onClose(): void { this.contentEl.empty(); }
}

/** 0.337.0: per-note version history viewer. Shows the captured past bodies of a
 *  note (newest first) plus the current version; selecting one shows its content,
 *  and a past version can be restored. Points to the Edit History plugin for
 *  keystroke-level history, and notes which file types are / aren't captured. */
export class HistoryModal extends Modal {
  private entries: { t: number; a: string; n: string; b: string }[] = [];
  private currentBody = "";
  private selected = -1; // -1 = current
  private byAuthor: string | null = null; // collab filter: only this author's versions
  private showDiff = true; // 0.339.0: show a version as a diff vs current (toggle to full text)
  private mode: "timeline" | "byperson" = "timeline"; // 0.355.0: view toggle
  private selectedGroup = -1; // 0.355.0: by-person view — index into the grouped list

  constructor(
    app: App,
    private plugin: StashpadPlugin,
    private file: TFile,
    private opts: { onRestore: (body: string) => Promise<void> },
  ) { super(app); }

  async onOpen(): Promise<void> {
    this.modalEl.addClass("stashpad-history-modal");
    this.titleEl.setText("Note history");
    this.contentEl.setText("Loading…");
    try {
      this.entries = await this.plugin.versions.read(this.file);
      this.currentBody = versionBody(await this.app.vault.cachedRead(this.file));
    } catch { /* render whatever we have */ }
    this.render();
  }

  private authors(): string[] {
    const set = new Set<string>();
    for (const e of this.entries) if (e.n) set.add(e.n);
    return [...set];
  }

  /** 0.355.0: display name for a revision — author NAME, then author id,
   *  then "Unknown" (an entry recorded before the user set a name). */
  private authorLabel(e: { n?: string; a?: string }): string {
    return (e.n && e.n.trim()) || (e.a && e.a.trim()) || "Unknown";
  }

  /** 0.355.0: collapse CONSECUTIVE revisions by the same author into one group.
   *  Works in chronological (ascending) order so "consecutive" and "the body
   *  BEFORE the stretch" are well-defined; the caller displays newest-first.
   *  `beforeBody` is the body of the revision immediately preceding the stretch
   *  ("" when the stretch opens the history); `endBody`/`endIndex` are the LAST
   *  revision in the stretch (what a restore from this group restores). */
  private buildPersonGroups(): {
    key: string; label: string; count: number; firstT: number; lastT: number;
    endIndex: number; beforeBody: string; endBody: string;
  }[] {
    const chron = this.entries.map((e, i) => ({ e, i })).sort((a, b) => a.e.t - b.e.t);
    const groups: {
      key: string; label: string; count: number; firstT: number; lastT: number;
      endIndex: number; beforeBody: string; endBody: string;
    }[] = [];
    for (let k = 0; k < chron.length; k++) {
      const { e, i } = chron[k];
      const key = (e.a && e.a.trim()) || (e.n && e.n.trim()) || "unknown";
      const last = groups[groups.length - 1];
      if (last && last.key === key) {
        last.count++; last.lastT = e.t; last.endIndex = i; last.endBody = e.b;
      } else {
        groups.push({
          key, label: this.authorLabel(e), count: 1, firstT: e.t, lastT: e.t,
          endIndex: i, beforeBody: k > 0 ? chron[k - 1].e.b : "", endBody: e.b,
        });
      }
    }
    return groups;
  }

  /** 0.355.0: shared line-diff renderer (fromBody → toBody). */
  private renderDiffInto(pane: HTMLElement, fromBody: string, toBody: string, sameMsg: string): void {
    const diff = lineDiff(fromBody, toBody);
    const pre = pane.createEl("pre", { cls: "stashpad-hist-body stashpad-hist-diff" });
    if (diff.every((d) => d.type === "same")) {
      pre.createDiv({ cls: "stashpad-hist-diff-same-all", text: sameMsg });
      return;
    }
    for (const d of diffToShow(diff)) {
      if (d.type === "skip") { pre.createDiv({ cls: "stashpad-hist-diff-same-all", text: d.text }); continue; }
      const line = pre.createDiv({ cls: `stashpad-hist-diff-line is-${d.type}` });
      line.createSpan({ cls: "stashpad-hist-diff-gutter", text: d.type === "add" ? "+" : d.type === "del" ? "−" : " " });
      line.createSpan({ cls: "stashpad-hist-diff-text", text: d.text || " " });
    }
  }

  /** 0.355.0: "By person" view — consecutive revisions by one author collapse
   *  into a single row; selecting one shows the CUMULATIVE diff across that
   *  whole stretch (body before the stretch → body at its end), and restoring
   *  restores the END-of-stretch body (the latest in the group). Read-only
   *  apart from that restore. */
  private renderByPerson(contentEl: HTMLElement): void {
    const groups = this.buildPersonGroups();
    // Newest stretch first, to match the Timeline's newest-first ordering.
    const display = groups.map((g, gi) => ({ g, gi })).sort((a, b) => b.g.lastT - a.g.lastT);

    const wrap = contentEl.createDiv({ cls: "stashpad-hist-wrap" });
    const list = wrap.createDiv({ cls: "stashpad-hist-list" });

    for (const { g, gi } of display) {
      const row = list.createDiv({ cls: "stashpad-hist-item" + (this.selectedGroup === gi ? " is-active" : "") });
      const editWord = g.count === 1 ? "edit" : "edits";
      row.createDiv({ cls: "stashpad-hist-when", text: `${g.label} · ${g.count} ${editWord}` });
      const span = g.firstT === g.lastT
        ? momentFn(g.lastT).format("MMM D, HH:mm")
        : `${momentFn(g.firstT).format("MMM D, HH:mm")} – ${momentFn(g.lastT).format("MMM D, HH:mm")}`;
      row.createDiv({ cls: "stashpad-hist-who", text: span });
      row.onclick = () => { this.selectedGroup = gi; this.render(); };
    }

    const pane = wrap.createDiv({ cls: "stashpad-hist-pane" });
    const sel = this.selectedGroup >= 0 ? groups[this.selectedGroup] : null;
    if (!sel) {
      pane.createEl("pre", { cls: "stashpad-hist-body" }).setText("Select a person's edits to see what changed during that stretch.");
      return;
    }
    // Cumulative diff: body BEFORE the stretch → body at the END of the stretch.
    this.renderDiffInto(pane, sel.beforeBody, sel.endBody, "No net change across this stretch.");

    const actions = pane.createDiv({ cls: "stashpad-hist-actions" });
    const restore = actions.createEl("button", { cls: "mod-cta", text: "Restore end of this stretch" });
    restore.onclick = async () => {
      restore.disabled = true;
      try { await this.opts.onRestore(sel.endBody); notify("Restored this version."); this.close(); }
      catch (e) { notify(`Restore failed: ${(e as Error).message}`); restore.disabled = false; }
    };
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();

    if (this.entries.length === 0) {
      contentEl.createEl("p", { text: "No earlier versions recorded yet — edits from now on are tracked here." });
      this.renderFooter(contentEl);
      return;
    }

    // 0.355.0: Timeline / By person view toggle (a simple segmented control).
    const modeRow = contentEl.createDiv({ cls: "stashpad-hist-modeswitch" });
    const mkTab = (label: string, m: "timeline" | "byperson") => {
      const b = modeRow.createEl("button", { text: label, cls: "stashpad-hist-modetab" + (this.mode === m ? " is-active" : "") });
      b.onclick = () => { if (this.mode === m) return; this.mode = m; this.selected = -1; this.selectedGroup = -1; this.render(); };
    };
    mkTab("Timeline", "timeline");
    mkTab("By person", "byperson");

    if (this.mode === "byperson") { this.renderByPerson(contentEl); this.renderFooter(contentEl); return; }

    // Collab filter: "last saved version by <person>".
    const auths = this.authors();
    if (auths.length > 1) {
      const filterRow = contentEl.createDiv({ cls: "stashpad-hist-filter" });
      filterRow.createSpan({ text: "By " });
      const sel = filterRow.createEl("select", { cls: "dropdown" });
      sel.createEl("option", { text: "Everyone", value: "" });
      for (const a of auths) { const o = sel.createEl("option", { text: a, value: a }); if (a === this.byAuthor) o.selected = true; }
      sel.onchange = () => { this.byAuthor = sel.value || null; this.selected = -1; this.render(); };
    }

    const wrap = contentEl.createDiv({ cls: "stashpad-hist-wrap" });
    const list = wrap.createDiv({ cls: "stashpad-hist-list" });

    // "Current" pseudo-version at the top.
    const curRow = list.createDiv({ cls: "stashpad-hist-item" + (this.selected === -1 ? " is-active" : "") });
    curRow.createDiv({ cls: "stashpad-hist-when", text: "Current" });
    curRow.onclick = () => { this.selected = -1; this.render(); };

    const visible = this.entries
      .map((e, i) => ({ e, i }))
      .filter(({ e }) => !this.byAuthor || e.n === this.byAuthor)
      // 0.351.0: newest-first by timestamp (robust to any out-of-order line),
      // not merely a reverse of the on-disk append order. `i` stays the index
      // into `this.entries`, so diff/restore below still reference the right
      // entry after reordering (they use `this.entries[this.selected]`).
      .sort((a, b) => b.e.t - a.e.t);
    for (const { e, i } of visible) {
      const row = list.createDiv({ cls: "stashpad-hist-item" + (this.selected === i ? " is-active" : "") });
      row.createDiv({ cls: "stashpad-hist-when", text: momentFn(e.t).fromNow() });
      // 0.355.0: show the AUTHOR NAME on each row next to its timestamp.
      row.createDiv({ cls: "stashpad-hist-who", text: `${this.authorLabel(e)} · ${momentFn(e.t).format("MMM D, HH:mm")}` });
      row.onclick = () => { this.selected = i; this.render(); };
    }

    const pane = wrap.createDiv({ cls: "stashpad-hist-pane" });
    const body = this.selected === -1 ? this.currentBody : (this.entries[this.selected]?.b ?? "");

    if (this.selected !== -1 && this.showDiff) {
      // Diff this version → current.
      this.renderDiffInto(pane, body, this.currentBody, "No changes between this version and the current note.");
    } else {
      const pre = pane.createEl("pre", { cls: "stashpad-hist-body" });
      pre.setText(body || "(empty)");
    }

    if (this.selected !== -1) {
      const actions = pane.createDiv({ cls: "stashpad-hist-actions" });
      const restore = actions.createEl("button", { cls: "mod-cta", text: "Restore this version" });
      restore.onclick = async () => {
        restore.disabled = true;
        try { await this.opts.onRestore(this.entries[this.selected].b); notify("Restored this version."); this.close(); }
        catch (e) { notify(`Restore failed: ${(e as Error).message}`); restore.disabled = false; }
      };
      const toggle = actions.createEl("button", { text: this.showDiff ? "Show full text" : "Show changes" });
      toggle.onclick = () => { this.showDiff = !this.showDiff; this.render(); };
    }

    this.renderFooter(contentEl);
  }

  private renderFooter(host: HTMLElement): void {
    const foot = host.createDiv({ cls: "stashpad-hist-foot" });
    foot.createSpan({ text: "Stashpad keeps a note's text, not its properties. For keystroke-level history try the " });
    // 0.363.0: the show-plugin URL, when the id doesn't resolve, seeds the
    // community-plugins SEARCH with the id (dashes → spaces). So this id makes the
    // search "edit history antonio tejada" — the plugin's name + author — which
    // finds it, instead of the stray "obsidian edit history".
    const href = "obsidian://show-plugin?id=edit-history-antonio-tejada";
    const link = foot.createEl("a", { text: "Edit History by Antonio Tejada", href });
    link.onclick = (e) => { e.preventDefault(); window.open(href); };
    foot.createSpan({ text: " community plugin. Canvases and bases aren't captured here." });
  }

  onClose(): void { this.contentEl.empty(); }
}

/** 0.351.0: one row of the folder "who last saved each note" overview. */
export interface FolderSavedRow {
  id: string;
  file: TFile;
  title: string;
  /** Display name of whoever last saved the note ("Unknown" when neither the
   *  history nor the frontmatter names anyone). */
  authorName: string;
  authorId: string;
  /** Last-saved time in ms. */
  t: number;
  /** Where the last-saved info came from: a recorded history entry, or the
   *  note's `author`/`modified` frontmatter fallback when it has no history. */
  source: "history" | "frontmatter";
}

/** 0.351.0: folder-level "last saved by person" overview. Lists the current
 *  Stashpad folder's notes grouped by WHO last saved each one (newest activity
 *  first, and newest note first within a person), so you can see everything a
 *  given teammate last touched. Read-only: each row opens that note's full
 *  history (HistoryModal) or focuses the note. The rows are prepared by the view
 *  (which owns titles + the history store); this modal only renders them. */
export class FolderSavedByPersonModal extends Modal {
  constructor(
    app: App,
    private folderLabel: string,
    private rows: FolderSavedRow[],
    private truncatedAt: number | null,
    private cbs: { onHistory: (row: FolderSavedRow) => void; onFocus: (row: FolderSavedRow) => void },
  ) { super(app); }

  onOpen(): void {
    this.modalEl.addClass("stashpad-saved-by-modal");
    this.titleEl.setText(`Last saved by — ${this.folderLabel}`);
    this.render();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();

    if (this.rows.length === 0) {
      contentEl.createEl("p", { text: "No notes in this folder yet." });
      return;
    }

    // Group by person. Each group carries its most-recent activity so we can
    // order people by "who touched something last".
    const groups = new Map<string, { name: string; rows: FolderSavedRow[]; latest: number }>();
    for (const row of this.rows) {
      const key = row.authorId || row.authorName || "unknown";
      let g = groups.get(key);
      if (!g) { g = { name: row.authorName || "Unknown", rows: [], latest: 0 }; groups.set(key, g); }
      g.rows.push(row);
      if (row.t > g.latest) g.latest = row.t;
    }
    const ordered = [...groups.values()].sort((a, b) => b.latest - a.latest);

    for (const g of ordered) {
      const section = contentEl.createDiv({ cls: "stashpad-saved-group" });
      const head = section.createDiv({ cls: "stashpad-saved-group-head" });
      head.createSpan({ cls: "stashpad-saved-group-name", text: g.name });
      head.createSpan({ cls: "stashpad-saved-group-count", text: `${g.rows.length} note${g.rows.length === 1 ? "" : "s"}` });
      const list = section.createDiv({ cls: "stashpad-saved-list" });
      for (const row of g.rows.sort((a, b) => b.t - a.t)) {
        const el = list.createDiv({ cls: "stashpad-saved-row" });
        const main = el.createDiv({ cls: "stashpad-saved-main" });
        main.createDiv({ cls: "stashpad-saved-title", text: row.title || "(untitled)" });
        const when = `${momentFn(row.t).fromNow()} · ${momentFn(row.t).format("MMM D, HH:mm")}`;
        const meta = main.createDiv({ cls: "stashpad-saved-when", text: when });
        if (row.source === "frontmatter") meta.createSpan({ cls: "stashpad-saved-src", text: " · no recorded history" });
        const actions = el.createDiv({ cls: "stashpad-saved-actions" });
        const hist = actions.createEl("button", { text: "History" });
        hist.onclick = () => this.cbs.onHistory(row);
        const open = actions.createEl("button", { cls: "mod-cta", text: "Open" });
        open.onclick = () => { this.cbs.onFocus(row); this.close(); };
      }
    }

    if (this.truncatedAt !== null) {
      contentEl.createEl("p", {
        cls: "stashpad-saved-truncated",
        text: `Showing the first ${this.truncatedAt} notes. This folder has more — narrow the folder to see the rest.`,
      });
    }
  }

  onClose(): void { this.contentEl.empty(); }
}

/** 0.336.0: the formatting inspector. Lists the formatted spans in a note's text
 *  (bold, italic, highlight, spoiler, strikethrough, code, links) so you can
 *  change, remove, or layer their formatting from a menu — no text-selection
 *  fight, which is the friction on mobile especially. Acts directly on the edit
 *  modal's textarea and re-parses after each change. */
export class FormatInspectorModal extends Modal {
  constructor(app: App, private ta: HTMLTextAreaElement) { super(app); }

  onOpen(): void {
    this.modalEl.addClass("stashpad-format-inspector");
    this.titleEl.setText("Formatting in this note");
    this.render();
  }

  private render(): void {
    const { contentEl } = this;
    contentEl.empty();
    const spans = parseFormatSpans(this.ta.value);
    if (spans.length === 0) {
      contentEl.createEl("p", { cls: "stashpad-fi-empty", text: "No formatted text found. Add some with the toolbar, then come back to tweak it here." });
      return;
    }
    contentEl.createEl("p", { cls: "stashpad-fi-hint", text: "Change, remove, or layer formatting — no need to select the text." });
    for (const span of spans) {
      const row = contentEl.createDiv({ cls: "stashpad-fi-row" });
      const icon = row.createSpan({ cls: "stashpad-fi-icon" });
      setIconSafe(icon, span.icon, "•");
      row.createSpan({ cls: "stashpad-fi-type", text: span.label });
      const preview = span.inner.length > 44 ? span.inner.slice(0, 44) + "…" : span.inner;
      row.createSpan({ cls: "stashpad-fi-preview", text: preview });
      const menuBtn = row.createEl("button", { cls: "stashpad-fi-menu", attr: { "aria-label": "Formatting actions" } });
      setIcon(menuBtn, "more-horizontal");
      menuBtn.onclick = (e) => this.openSpanMenu(e, span);
    }
  }

  private openSpanMenu(e: MouseEvent, span: FormatSpan): void {
    e.preventDefault();
    const menu = new Menu();
    menu.addItem((it) => it.setTitle("Remove formatting").setIcon("eraser").onClick(() => this.apply(span, { remove: true })));
    // Replace with a different emphasis (not links — that would drop the target).
    const emphasis = FORMAT_KINDS.filter((k) => k.type !== "link");
    menu.addItem((it) => {
      it.setTitle("Replace with").setIcon("replace");
      const sub = typeof it.setSubmenu === "function" ? it.setSubmenu() : null;
      if (sub) {
        for (const k of emphasis) {
          if (k.type === span.type) continue;
          sub.addItem((si) => si.setTitle(k.label).setIcon(k.icon).onClick(() => this.apply(span, { replaceWith: k.type })));
        }
      } else {
        // No submenu on this Obsidian: fall back to flat "Replace: X" items.
        it.onClick(() => {});
      }
    });
    menu.addItem((it) => {
      it.setTitle("Add a layer").setIcon("layers");
      const sub = typeof it.setSubmenu === "function" ? it.setSubmenu() : null;
      if (sub) {
        for (const k of emphasis) {
          sub.addItem((si) => si.setTitle(k.label).setIcon(k.icon).onClick(() => this.apply(span, { layer: k.type })));
        }
      }
    });
    menu.showAtMouseEvent(e);
  }

  private apply(span: FormatSpan, action: { remove?: boolean; replaceWith?: string; layer?: string }): void {
    const val = this.ta.value;
    const outer = val.slice(span.outerStart, span.outerEnd);
    let replacement: string;
    if (action.remove) {
      replacement = span.inner;
    } else if (action.replaceWith) {
      const k = FORMAT_KINDS.find((x) => x.type === action.replaceWith);
      replacement = k ? `${k.open}${span.inner}${k.close}` : outer;
    } else if (action.layer) {
      const k = FORMAT_KINDS.find((x) => x.type === action.layer);
      replacement = k ? `${k.open}${outer}${k.close}` : outer;
    } else {
      return;
    }
    // 0.673.2 (review lows): through editText, so Mod+Z still undoes it and what
    // was typed before. That needs the box focused (not on a phone: its keyboard).
    const back = this.ta.ownerDocument.activeElement as HTMLElement | null;
    if (!Platform.isMobile) this.ta.focus();
    editText(this.ta, span.outerStart, span.outerEnd, replacement, span.outerStart, span.outerStart + replacement.length);
    if (!Platform.isMobile) back?.focus?.();
    this.render(); // re-parse from the updated text
  }

  onClose(): void { this.contentEl.empty(); }
}

/** 0.715.0: a ConfirmModal line that is one file name, coloured by what happens
 *  to that file. The name is set as text, never parsed for markup, so a name
 *  with backticks or asterisks in it shows as it is. */
export interface ConfirmFileLine { file: string; fate: "keep" | "discard" }

export class ConfirmModal extends Modal {
  /** Tracks whether the user made an explicit choice via the button
   *  row. If the modal closes any other way (Escape, click on the
   *  background overlay), onClose treats it as Cancel so callers
   *  don't hang waiting for a choice. */
  private didChoose = false;
  constructor(
    app: App,
    private titleText: string,
    /** Text with one line per "\n", or the lines themselves when some of them are
     *  file names to colour (ConfirmFileLine). */
    private message: string | (string | ConfirmFileLine)[],
    private confirmText: string,
    private onChoose: (confirmed: boolean) => void | Promise<void>,
    private cancelText: string = "Cancel",
    /** When true (destructive confirms like "Clear log"), focus Cancel instead
     *  of Confirm so a stray Enter doesn't fire the irreversible action. */
    private dangerous: boolean = false,
    /** 0.201.3: when true, ONLY the two buttons close the modal — Escape and
     *  clicking outside are ignored. For prompts that must not be lost to a
     *  stray click (the cross-vault "delete the cut originals?" offer arrives
     *  exactly as the user clicks the window to focus it). */
    private persistent: boolean = false,
  ) { super(app); }

  /** 0.214.2: optional list of vault files rendered BELOW the message as
   *  clickable rows, in their own scroll region.
   *
   *  Two reasons this isn't just more message lines. (1) A confirm that names
   *  files is asking the user to make a decision ABOUT those files, and they
   *  can't do that without looking at them — so each row opens the file.
   *  (2) The count is unbounded (a folder can hold hundreds of shared
   *  attachments), and an unbounded list grows the modal past the screen and
   *  pushes the buttons out of reach. The region caps and scrolls instead. */
  private fileList: string[] = [];
  setFileList(paths: string[]): this { this.fileList = paths; return this; }

  close(): void {
    if (this.persistent && !this.didChoose) return; // buttons only
    super.close();
  }
  onOpen(): void {
    this.modalEl?.addClass("stashpad-compact-modal"); // 0.76.18
    this.contentEl.empty();
    this.titleEl.setText(this.titleText);
    // 0.63.2: render each newline-separated sentence on its own line.
    // Earlier the entire message was crammed into one <p> which
    // collapsed newlines into single spaces — callers passing
    // multi-sentence prose lost the formatting.
    const block = this.contentEl.createDiv({ cls: "stashpad-confirm-body" });
    // 0.212.0: render **bold** / `code` per line, via the same safe tokenizer the
    // toasts use (textContent only, never innerHTML). The cross-vault confirms
    // bold the note and vault NAMES rather than quoting them.
    const lines = typeof this.message === "string" ? this.message.split("\n") : this.message;
    for (const line of lines) {
      const row = block.createDiv({ cls: "stashpad-confirm-line" });
      if (typeof line === "string") renderInlineMarkup(row, line);
      else row.createEl("code", { cls: line.fate === "keep" ? "is-keep" : "is-discard", text: line.file });
    }
    if (this.fileList.length) {
      const list = this.contentEl.createDiv({ cls: "stashpad-confirm-files" });
      for (const path of this.fileList) {
        const row = list.createEl("button", { cls: "stashpad-confirm-file" });
        row.createSpan({ cls: "stashpad-confirm-file-name", text: path.split("/").pop() || path });
        row.createSpan({ cls: "stashpad-confirm-file-path", text: path });
        row.title = `Open ${path}`;
        row.onclick = (e) => {
          e.preventDefault();
          // Open in a new tab and leave the confirm up — the user is inspecting
          // in order to answer it, so dismissing here would lose their place.
          void this.app.workspace.openLinkText(path, "", true);
        };
      }
    }
    const row = this.contentEl.createDiv({ cls: "stashpad-modal-btns" });
    const cancel = row.createEl("button", { text: this.cancelText });
    cancel.onclick = () => { this.didChoose = true; this.close(); void this.onChoose(false); };
    const ok = row.createEl("button", { cls: "mod-cta", text: this.confirmText });
    ok.onclick = () => { this.didChoose = true; this.close(); void this.onChoose(true); };
    // Focus the confirm button so Enter accepts — but for destructive confirms
    // focus Cancel instead, so a stray Enter cancels rather than fires. (0.140.6)
    window.requestAnimationFrame(() => (this.dangerous ? cancel : ok).focus());
  }
  onClose(): void {
    this.contentEl.empty();
    // If the modal closed without an explicit Cancel/Confirm (e.g.
    // user clicked the background overlay or pressed Escape), treat
    // as Cancel so callers don't hang.
    if (!this.didChoose) {
      this.didChoose = true;
      void this.onChoose(false);
    }
  }
}

/** 0.117.0: breadcrumb "all levels" picker. The breadcrumb row squishes
 *  (and clips its rightmost crumbs) when the pane is narrow or the path is
 *  deep, so this modal lists EVERY level top-to-bottom — full titles, no
 *  truncation — and lets the user jump to any one. Mobile-responsive: rows
 *  are full-width tap targets; indentation conveys depth. The current level
 *  is marked and non-navigating. */
export interface BreadcrumbLevel {
  id: string;
  /** Full, untruncated title for this level. */
  label: string;
  /** 0 = Home; 1..n = depth down the path. Drives the indent. */
  level: number;
  isCurrent: boolean;
  isHome?: boolean;
}
export interface BreadcrumbLevelsModalOpts {
  /** Open the same context menu the inline crumbs use, for a given level.
   *  `evt` is the MouseEvent for right-click, or null for long-press;
   *  `anchorEl` is the row (long-press anchor); `close` dismisses the modal. */
  onContext?: (id: string, evt: MouseEvent | null, anchorEl: HTMLElement, close: () => void) => void;
  /** Mobile long-press wiring (the view's attachLongPress). */
  attachLongPress?: (el: HTMLElement, cb: () => void) => void;
}
export class BreadcrumbLevelsModal extends Modal {
  constructor(
    app: App,
    private levels: BreadcrumbLevel[],
    private onPick: (id: string) => void,
    private opts: BreadcrumbLevelsModalOpts = {},
  ) { super(app); }
  onOpen(): void {
    this.modalEl?.addClass("stashpad-compact-modal");
    this.modalEl?.addClass("stashpad-breadcrumb-modal");
    this.contentEl.empty();
    this.titleEl.setText("Jump to level");
    const list = this.contentEl.createDiv({ cls: "stashpad-bc-levels" });
    for (const lvl of this.levels) {
      const row = list.createDiv({ cls: "stashpad-bc-level-row" });
      if (lvl.isCurrent) row.addClass("is-current");
      // Flat, left-aligned rows (no indentation) so deep levels stay
      // full-width on a narrow phone. Depth is conveyed by a leading level
      // number — Home is 0, then 1..n down the path.
      row.createSpan({ cls: "stashpad-bc-level-num", text: String(lvl.level) });
      row.createSpan({ cls: "stashpad-bc-level-label", text: lvl.label });
      // The current level is shown by its accent number chip + highlighted
      // row (no "current" text label — it just padded the width).
      if (!lvl.isCurrent) {
        row.setAttribute("role", "button");
        row.setAttribute("tabindex", "0");
        const go = (): void => { this.close(); this.onPick(lvl.id); };
        row.onclick = go;
        row.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } };
      }
      // Context-menu parity with the inline crumbs — every row (incl. the
      // current one) gets right-click + long-press → the same crumb menu.
      if (this.opts.onContext) {
        row.oncontextmenu = (evt) => {
          evt.preventDefault();
          this.opts.onContext!(lvl.id, evt, row, () => this.close());
        };
        this.opts.attachLongPress?.(row, () => this.opts.onContext!(lvl.id, null, row, () => this.close()));
      }
    }
  }
  onClose(): void { this.contentEl.empty(); }
}

/** 0.76.1: pick a due date + time for a task. Uses native
 *  <input type="date"> + <input type="time"> so mobile gets the OS
 *  date/time pickers for free. Quick-preset buttons (Today, Tomorrow,
 *  Next week) fill the inputs without typing. Returns an ISO string
 *  (date + time, local) or null to clear the due date. The callback
 *  receives `undefined` if the modal was dismissed without choosing. */
/** 0.78.3: shared assignee-picker widget — removable chips + an
 *  autocomplete that Sift-matches known authors and accepts free entry
 *  ("Create 'Name'" → mints a fresh author id). Maintains its own working
 *  list and calls onChange(list) on every mutation. Used by both the due
 *  picker's "Assign to" section and the standalone AssignModal. */
export function buildAssigneePicker(
  wrap: HTMLElement,
  opts: {
    knownAuthors: AssigneeRef[]; initial: AssigneeRef[];
    /** 0.696.0: several notes: the people only some of them have. */
    some?: AssigneeRef[];
    onChange: (list: AssigneeRef[], some: AssigneeRef[]) => void;
  },
): void {
  let assignees: AssigneeRef[] = [...opts.initial];
  let some: AssigneeRef[] = [...(opts.some ?? [])];
  const known = opts.knownAuthors;
  const sec = wrap.createDiv({ cls: "stashpad-assign" });
  sec.createDiv({ cls: "stashpad-assign-label", text: "Assign to" });
  const chips = sec.createDiv({ cls: "stashpad-assign-chips" });
  const inputWrap = sec.createDiv({ cls: "stashpad-assign-input-wrap" });
  const input = inputWrap.createEl("input", {
    type: "text", cls: "stashpad-assign-input",
    attr: { placeholder: "Add a person — type a name…" },
  });
  const sugg = inputWrap.createDiv({ cls: "stashpad-assign-suggest" });
  sugg.hide();

  const commit = () => opts.onChange([...assignees], [...some]);
  const renderChips = (): void => {
    chips.empty();
    if (assignees.length + some.length === 0) chips.createSpan({ cls: "stashpad-assign-empty", text: "No one yet" });
    for (const a of assignees) {
      const chip = chips.createSpan({ cls: "stashpad-assign-chip" });
      chip.createSpan({ cls: "stashpad-assign-chip-name", text: a.name });
      const x = chip.createSpan({ cls: "stashpad-assign-chip-x", text: "×" });
      x.title = `Remove ${a.name}`;
      x.onclick = () => { assignees = assignees.filter((p) => p.id !== a.id); commit(); renderChips(); };
    }
    for (const a of some) partialChip(chips, "stashpad-assign-chip", a.name, () => addAssignee(a), () => { some = some.filter((p) => !samePerson(p, a)); commit(); renderChips(); });
  };
  const addAssignee = (a: AssigneeRef): void => {
    if (!a.name.trim()) return;
    if (!assignees.some((p) => p.id === a.id)) assignees.push(a);
    some = some.filter((p) => !samePerson(p, a));
    input.value = ""; sugg.hide(); commit(); renderChips(); input.focus();
  };
  const refresh = (): void => {
    const q = input.value.trim();
    sugg.empty();
    const taken = new Set(assignees.map((p) => p.id));
    const matches = known.filter((a) => !taken.has(a.id) && siftMatch(q, a.name)).slice(0, 6);
    const rows: Array<{ label: string; onPick: () => void }> = matches.map((a) => ({
      label: a.name, onPick: () => addAssignee(a),
    }));
    if (q && !known.some((a) => a.name.toLowerCase() === q.toLowerCase())) {
      rows.push({ label: `Create “${q}”`, onPick: () => addAssignee({ id: newId(6), name: q }) });
    }
    if (rows.length === 0) { sugg.hide(); return; }
    sugg.show();
    for (const r of rows) {
      const item = sugg.createDiv({ cls: "stashpad-assign-suggest-item", text: r.label });
      item.onmousedown = (e) => { e.preventDefault(); r.onPick(); };
    }
  };
  input.addEventListener("input", refresh);
  input.addEventListener("focus", refresh);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      const first = sugg.querySelector(".stashpad-assign-suggest-item");
      if (first) first.dispatchEvent(new MouseEvent("mousedown"));
    } else if (e.key === "Escape" && sugg.style.display !== "none") {
      e.stopPropagation(); sugg.hide();
    }
  });
  input.addEventListener("blur", () => { window.setTimeout(() => { sugg.hide(); }, 120); });
  renderChips();
}

/** 0.696.0: a chip for a tag or person only some of the selected notes have.
 *  Click puts it on all of them, × takes it off all of them. */
function partialChip(row: HTMLElement, cls: string, label: string, onAll: () => void, onOff: () => void): void {
  const chip = row.createSpan({ cls: `${cls} is-partial` });
  const name = chip.createSpan({ cls: "stashpad-partial-name", text: label, attr: { role: "button", tabindex: "0" } });
  name.title = "On some of these notes. Click to put it on all of them.";
  name.onclick = onAll;
  name.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onAll(); } };
  const x = chip.createSpan({ cls: `${cls}-x`, text: "×" });
  x.title = `Take ${label} off all of these notes`;
  x.onclick = onOff;
}

/** "6 hours", "1.75 days". */

/** 0.78.3: standalone "Assign to" modal — assignment without touching the
 *  due date. onPick gets the chosen assignee set; not called on dismiss. */
export class DueDatePickerModal extends Modal {
  private didChoose = false;
  /** Working set of assignees, mutated by the chips UI. */
  private assignees: AssigneeRef[] = [];
  /** 0.276.0: working set of tags (without leading #), mutated by the tags UI. */
  private tags: string[] = [];
  /** 0.696.0: of the ones only some of the notes have, those left as they are. */
  private someAssignees: AssigneeRef[] = [];
  private someTags: string[] = [];
  /** 0.327.0: working color selection (hex or null), mutated by the swatch UI.
   *  seeded from opts.currentColor; undefined = different ones, none picked. */
  private color: string | null | undefined = null;
  constructor(
    app: App,
    /** Existing due value (ISO) to pre-fill, or null/undefined. */
    private current: string | null | undefined,
    /** Called with the chosen due ISO (or null to clear) AND the chosen
     *  assignee set. Not called on dismiss-without-choice. Back-compat:
     *  a caller may still pass a `(iso) => void` — we detect arity and
     *  adapt — but new callers should take the DuePickResult. */
    private onPick: (result: DuePickResult) => void,
    private opts: DuePickerOptions = {},
  ) {
    super(app);
    this.assignees = [...(opts.currentAssignees ?? [])];
    this.tags = [...(opts.currentTags ?? [])].map((t) => t.replace(/^#/, "")).filter(Boolean);
    this.someAssignees = [...(opts.someAssignees ?? [])];
    this.someTags = [...(opts.someTags ?? [])];
    this.color = opts.currentColor;
  }

  /** Whether the tags section is active for this open. */
  private get showTags(): boolean {
    return !!(this.opts.showTags || this.opts.currentTags?.length || this.opts.tagChips?.length || this.opts.tagSuggestions?.length);
  }
  /** tags result, or undefined when the section wasn't shown (don't touch tags). */
  private tagsResult(): string[] | undefined { return this.showTags ? [...this.tags] : undefined; }
  /** The ones only some of the notes had that were taken off here. */
  private offResult(): Pick<DuePickResult, "assigneesOff" | "tagsOff"> {
    return {
      assigneesOff: (this.opts.someAssignees ?? []).filter((a) => ![...this.someAssignees, ...this.assignees].some((b) => samePerson(a, b))),
      tagsOff: (this.opts.someTags ?? []).filter((t) => ![...this.someTags, ...this.tags].some((b) => sameTag(t, b))),
    };
  }
  /** color result, or undefined when the section wasn't shown (don't touch color). */
  private colorResult(): string | null | undefined { return this.opts.showColor ? this.color : undefined; }

  onOpen(): void {
    this.modalEl?.addClass("stashpad-compact-modal"); // 0.76.18
    this.contentEl.empty();
    this.titleEl.setText(this.opts.title ?? "Set due date");

    // Pre-fill from the current value when parseable.
    let initial: Date | null = null;
    if (this.current) {
      const t = parseDueString(this.current);
      if (!Number.isNaN(t)) initial = new Date(t);
    }

    const wrap = this.contentEl.createDiv({ cls: "stashpad-due-picker" });
    if ((this.opts.noteCount ?? 1) > 1) wrap.createDiv({ cls: "setting-item-description", text: `${this.opts.noteCount} notes selected. Each keeps its own date unless you set or clear one here, and its own tags and people apart from the ones you add or remove.${this.someAssignees.length + this.someTags.length ? " A faded one is on only some of the notes: click it to put it on all of them." : ""}` });
    // 0.544.0: type the date in words ("next fri 3pm", "in 2 weeks") — the same
    // parser as the composer's `@` trigger (natural-date.ts, future-leaning). Each
    // keystroke fills the date/time fields below, so they always show what will be
    // saved; Enter saves like Set. A partial word ("next fr") offers the composer's
    // phrase list as a Tab completion. Clearing the box puts the fields back.
    const nlRow = wrap.createDiv({ cls: "stashpad-due-nl" });
    const nlField = nlRow.createDiv({ cls: "stashpad-due-field stashpad-due-nl-field" });
    setIcon(nlField.createSpan({ cls: "stashpad-due-field-icon" }), "wand-sparkles");
    const nlInput = nlField.createEl("input", {
      type: "text",
      cls: "stashpad-due-nl-input",
      attr: { placeholder: "Type a date: next fri 3pm, in 2 weeks…", "aria-label": "Type a due date in words", spellcheck: "false", autocomplete: "off" },
    });
    const nlPreview = nlRow.createDiv({ cls: "stashpad-due-nl-preview" });
    // Field values from before the box was used — restored when it's emptied, and
    // the time a date-only phrase falls back to (so "tomorrow" keeps the time).
    let nlBase: { date: string; time: string } | null = null;
    let nlParsed: NaturalDate | null = null;
    let nlCompletion: string | null = null;
    // What the box last wrote into the fields. Emptying the box restores nlBase
    // only while the fields still hold that — a preset, ± nudge or hand edit made
    // after typing wins and is left alone.
    let nlApplied: { date: string; time: string } | null = null;
    const nlRun = (): void => {
      const raw = nlInput.value.trim();
      if (!nlBase) nlBase = { date: dateInput.value, time: timeInput.value };
      // A time set by hand (or by a nudge) after typing becomes the new
      // fallback, so a later date-only phrase doesn't put the old time back.
      else if (nlApplied && timeInput.value !== nlApplied.time) nlBase.time = timeInput.value;
      nlCompletion = null;
      nlPreview.removeClass("is-error");
      if (!raw) {
        nlParsed = null;
        if (!nlApplied || (dateInput.value === nlApplied.date && timeInput.value === nlApplied.time)) {
          dateInput.value = nlBase.date;
          timeInput.value = nlBase.time;
        }
        nlBase = null;
        nlApplied = null;
        nlPreview.setText("");
        return;
      }
      nlParsed = parseNaturalDate(raw, { prefer: "future" });
      if (!nlParsed) {
        const low = raw.toLowerCase();
        nlCompletion = naturalDatePhrases().find((p) => p.startsWith(low) && p !== low) ?? null;
        const hint = nlCompletion ? parseNaturalDate(nlCompletion, { prefer: "future" }) : null;
        if (nlCompletion && hint) {
          nlPreview.setText(`Tab → ${nlCompletion} · ${this.describeNatural(hint)}`);
        } else {
          nlPreview.setText("Didn't catch that. Try “friday 3pm” or “in 3 days”.");
          nlPreview.addClass("is-error");
        }
        return;
      }
      const d = new Date(nlParsed.ms);
      dateInput.value = this.toDateValue(d);
      timeInput.value = nlParsed.hasTime ? this.toTimeValue(d) : nlBase.time;
      nlApplied = { date: dateInput.value, time: timeInput.value };
      nlPreview.setText(`→ ${this.describeNatural(nlParsed)}`);
    };
    nlInput.addEventListener("input", nlRun);
    nlInput.addEventListener("keydown", (e) => {
      if (e.key === "Tab" && !e.shiftKey && nlCompletion) {
        e.preventDefault();
        nlInput.value = nlCompletion;
        nlRun();
      } else if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        if (!nlParsed && nlCompletion) { nlInput.value = nlCompletion; nlRun(); }
        // Only save on a phrase that was understood. An EMPTY box does nothing —
        // the box has focus on open, and a reflexive Enter would otherwise commit
        // the pre-filled values (for a multi-select: target #1's due/tags onto
        // every selected note).
        if (nlParsed) ok.click();
      }
    });

    // 0.76.5: each field is [leading icon] + input, constrained width
    // (the native inputs default to absurdly wide). Date row gets a
    // calendar icon; time row gets a clock icon at its START.
    const fields = wrap.createDiv({ cls: "stashpad-due-fields" });
    const dateField = fields.createDiv({ cls: "stashpad-due-field" });
    const dateIcon = dateField.createSpan({ cls: "stashpad-due-field-icon" });
    setIcon(dateIcon, "calendar");
    const dateInput = dateField.createEl("input", { type: "date", cls: "stashpad-due-date" });
    // 0.104.x: dedicated × to clear this field independently.
    const dateClear = dateField.createSpan({ cls: "stashpad-due-clear", attr: { "aria-label": "Clear date" } });
    setIcon(dateClear, "x");
    // 0.653.40 (review (o) r13 M1): see DuePickResult.dueTouched.
    let dueTouched = false;
    dateClear.onclick = () => { dueTouched = true; dateInput.value = ""; dateInput.focus(); };
    const timeField = fields.createDiv({ cls: "stashpad-due-field" });
    const timeIcon = timeField.createSpan({ cls: "stashpad-due-field-icon" });
    setIcon(timeIcon, "clock");
    const timeInput = timeField.createEl("input", { type: "time", cls: "stashpad-due-time" });
    const timeClear = timeField.createSpan({ cls: "stashpad-due-clear", attr: { "aria-label": "Clear time" } });
    setIcon(timeClear, "x");
    for (const el of [dateInput, timeInput]) el.addEventListener("input", () => { dueTouched = true; });
    timeClear.onclick = () => { dueTouched = true; timeInput.value = ""; timeInput.focus(); };
    // 0.76.8: the leading icon IS the picker button. The native
    // ::-webkit-calendar-picker-indicator (on the input's right) is
    // hidden via CSS; clicking our left icon opens the OS picker via
    // showPicker(). Wrapped in try — showPicker throws outside a user
    // gesture or on platforms that lack it (the input is still
    // directly editable / clickable as a fallback).
    dateIcon.onclick = () => { try { (dateInput as HTMLInputElement & { showPicker?: () => void }).showPicker?.(); } catch { /* noop */ } };
    // 0.76.23: the clock opens Stashpad's numpad time picker (the same
    // control as the search When-builder) instead of the OS time
    // picker — consistent UX + works the same everywhere. The time
    // input stays directly editable too.
    timeIcon.onclick = () => this.openTimeNumpad(timeIcon, timeInput);
    if (initial) {
      dateInput.value = this.toDateValue(initial);
      // 0.546.0: a date-only due (bare YYYY-MM-DD) has no time — leave the box
      // empty rather than showing 00:00 (Set then applies the usual default).
      if (!isBareDateDue(this.current)) timeInput.value = this.toTimeValue(initial);
    }

    // 0.547.0: one nudge engine for the chips, the scroll wheel and the arrow
    // keys. Base = the entered date+time, with today / now filled in for a
    // missing part. Minute and hour steps SNAP: from 9:03, +15m lands on 9:15
    // and −15m on 9:00; once on the grid each step moves a full amount. Hour
    // steps snap to the whole hour (9:03 +1h → 10:00). Day/week steps move the
    // date and keep the time as is — an empty time stays empty (a date-only due
    // stays date-only) unless the date was empty too, where "+1d" from nothing
    // still means "this time tomorrow".
    const shownDue = `${dateInput.value} ${timeInput.value}`;
    const touched = (): boolean => dueTouched || !!nlParsed || `${dateInput.value} ${timeInput.value}` !== shownDue;
    const nudge = (stepMin: number, dir: 1 | -1, dayUnit: boolean): void => {
      dueTouched = true;
      const now = new Date();
      const hadDate = !!dateInput.value;
      const hadTime = !!timeInput.value;
      let y: number, mo: number, d: number;
      if (hadDate) { const [yy, mm, dd] = dateInput.value.split("-").map((n) => parseInt(n, 10)); y = yy; mo = mm - 1; d = dd; }
      else { y = now.getFullYear(); mo = now.getMonth(); d = now.getDate(); }
      let hh: number, mi: number;
      if (hadTime) { const [h, m] = timeInput.value.split(":").map((n) => parseInt(n, 10)); hh = h; mi = m; }
      else { hh = now.getHours(); mi = now.getMinutes(); }
      const base = new Date(y, mo, d, hh, mi, 0, 0);
      if (dayUnit) {
        base.setDate(base.getDate() + dir * Math.round(stepMin / 1440));
      } else {
        const grid = stepMin <= 60 ? stepMin : 60;
        const t = hh * 60 + mi;
        const snapped = dir > 0 ? Math.floor(t / grid) * grid + grid : Math.ceil(t / grid) * grid - grid;
        base.setHours(0, snapped + dir * (stepMin - grid), 0, 0);
      }
      dateInput.value = this.toDateValue(base);
      if (hadTime || !dayUnit || !hadDate) timeInput.value = this.toTimeValue(base);
    };
    // Scroll wheel over a field: up = later, down = earlier. Shift = the big
    // step (macOS turns Shift+wheel into a horizontal scroll, so read deltaX
    // too). Trackpads send many tiny deltas — accumulate to ~one notch per step.
    // The leftover resets on a direction change or a pause, so the tail of one
    // gesture can't swallow (or pre-fire) the first step of the next.
    // The modal itself scrolls (it's tall once Assign/Tags/Repeat are shown), so
    // a scroll that STARTED elsewhere must glide over the fields instead of
    // being captured mid-gesture and changing the date. Any wheel on the modal
    // outside the fields marks "modal is scrolling"; while that's fresh, a wheel
    // over a field scrolls the modal too (and keeps the mark fresh).
    let modalScrollAt = -Infinity;
    const isFieldWheel = (t: EventTarget | null): boolean => t instanceof Node && (dateField.contains(t) || timeField.contains(t));
    this.modalEl.addEventListener("wheel", (e: WheelEvent) => {
      if (!isFieldWheel(e.target)) modalScrollAt = e.timeStamp;
    }, { capture: true, passive: true });
    const wheelNudge = (el: HTMLElement, small: number, big: number, dayUnit: boolean): void => {
      let acc = 0;
      let lastAt = 0;
      el.addEventListener("wheel", (e: WheelEvent) => {
        const delta = e.deltaY || e.deltaX;
        if (!delta) return;
        if (e.timeStamp - modalScrollAt < 400) { modalScrollAt = e.timeStamp; return; }
        e.preventDefault();
        const px = e.deltaMode === 1 ? delta * 40 : e.deltaMode === 2 ? delta * 400 : delta;
        if (e.timeStamp - lastAt > 250 || Math.sign(px) !== Math.sign(acc)) acc = 0;
        lastAt = e.timeStamp;
        acc += px;
        while (Math.abs(acc) >= 40) {
          const dir: 1 | -1 = acc < 0 ? 1 : -1;
          acc += dir * 40;
          nudge(e.shiftKey ? big : small, dir, dayUnit);
        }
      }, { passive: false });
    };
    // ↑/↓ in a focused field: same steps as the wheel, carrying across the
    // hour / midnight / month (the native segment arrows wrap 59 → 00 without
    // touching the hour). ←/→ and typing stay native.
    const arrowNudge = (el: HTMLElement, small: number, big: number, dayUnit: boolean): void => {
      el.addEventListener("keydown", (e: KeyboardEvent) => {
        if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.altKey || e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        nudge(e.shiftKey ? big : small, e.key === "ArrowUp" ? 1 : -1, dayUnit);
      });
    };
    wheelNudge(timeField, 5, 60, false);
    arrowNudge(timeInput, 5, 60, false);
    wheelNudge(dateField, 1440, 10080, true);
    arrowNudge(dateInput, 1440, 10080, true);
    timeField.title = "Scroll or ↑/↓: ±5 min · Shift: ±1 hour";
    dateField.title = "Scroll or ↑/↓: ±1 day · Shift: ±1 week";

    // 0.547.0: time-of-day chips — one click sets the time. With no date yet it
    // picks today, or tomorrow when that time has already passed today.
    const timePresets = (this.opts.timePresets ?? DEFAULT_TIME_PRESETS)
      .map((s) => parseTimeOfDay(s))
      .filter((s): s is string => !!s);
    if (timePresets.length > 0) {
      const row = wrap.createDiv({ cls: "stashpad-due-timechips" });
      for (const hhmm of timePresets) {
        const b = row.createEl("button", { cls: "stashpad-due-adjust-btn stashpad-due-timechip", text: formatTimeChip(hhmm), attr: { type: "button" } });
        b.onclick = () => {
          dueTouched = true;
          if (!dateInput.value) {
            const [h, m] = hhmm.split(":").map((n) => parseInt(n, 10));
            const d = this.startOfTodayLocal();
            d.setHours(h, m, 0, 0);
            if (d.getTime() <= Date.now()) d.setDate(d.getDate() + 1);
            dateInput.value = this.toDateValue(d);
          }
          timeInput.value = hhmm;
        };
      }
    }

    // 0.125.1: quick relative adjust row — one button per configured preset.
    // Clicking nudges the entered date+time by ±amount; if no date/time is
    // entered yet, it bases off "now" so a single tap schedules e.g. "+1h from
    // now". Reschedule-friendly for Snooze. 0.547.0: the +/- flip toggle is
    // gone — each chip is split into its own − and + half, so going back is one
    // click instead of two, and the add/subtract state can't be missed.
    const parsedAdjusts = (this.opts.quickAdjusts ?? DEFAULT_QUICK_ADJUSTS)
      .map((s) => ({ raw: s, min: parseAdjustMinutes(s) }))
      .filter((a): a is { raw: string; min: number } => a.min != null);
    // 0.300.0: render the DAY/WEEK increment buttons (d/w) immediately AFTER the
    // TIME increment buttons (m/h), so the day nudges always sit right next to
    // the time nudges instead of drifting to the end of the row when the
    // settings string happens to list them out of order. Stable-partition by
    // unit — this only reorders the rendered buttons; the settings string and
    // every button's ±amount wiring are untouched. (Empty setting → empty array
    // → row still hidden; time-only or day-only → a single group, unchanged.)
    const isDayUnit = (raw: string): boolean => /[dw]\s*$/i.test(raw);
    const adjusts = [
      ...parsedAdjusts.filter((a) => !isDayUnit(a.raw)),
      ...parsedAdjusts.filter((a) => isDayUnit(a.raw)),
    ];
    if (adjusts.length > 0) {
      const row = wrap.createDiv({ cls: "stashpad-due-quickadjust" });
      for (const a of adjusts) {
        const day = isDayUnit(a.raw);
        const chip = row.createDiv({ cls: "stashpad-due-adjust-chip" });
        const minus = chip.createEl("button", { cls: "stashpad-due-adjust-half is-minus", text: "−", attr: { type: "button", "aria-label": `Subtract ${a.raw}` } });
        const label = chip.createSpan({ cls: "stashpad-due-adjust-label", text: a.raw });
        const plus = chip.createEl("button", { cls: "stashpad-due-adjust-half is-plus", text: "+", attr: { type: "button", "aria-label": `Add ${a.raw}` } });
        minus.onclick = () => nudge(a.min, -1, day);
        plus.onclick = () => nudge(a.min, 1, day);
        // The label is part of the + half for clicking (the common direction).
        label.onclick = () => nudge(a.min, 1, day);
      }
    }

    // 0.76.5: presets (top row) + actions (bottom row) share ONE
    // 3-column grid.
    // 0.304.0 / 0.305.0: the DATE PRESETS (Today/Tomorrow/Next week) sit directly
    // under the quick-adjust row (the primary date controls, grouped at top). The
    // ACTION row (Clear/Cancel/Set) is split off and rendered at the very BOTTOM,
    // beneath the Assign/Tags/Repeat sections — so the terminal actions are the
    // last thing in the modal, not stranded in the middle.
    const presetGrid = wrap.createDiv({ cls: "stashpad-due-grid stashpad-due-presets" });
    const addPreset = (label: string, build: () => Date) => {
      const b = presetGrid.createEl("button", { cls: "stashpad-due-btn stashpad-due-preset", text: label });
      b.onclick = () => {
        const d = build();
        dueTouched = true;
        dateInput.value = this.toDateValue(d);
        if (!timeInput.value) timeInput.value = this.toTimeValue(d);
      };
    };
    const atNine = (d: Date): Date => { d.setHours(9, 0, 0, 0); return d; };
    addPreset("Today", () => atNine(this.startOfTodayLocal()));
    addPreset("Tomorrow", () => { const d = this.startOfTodayLocal(); d.setDate(d.getDate() + 1); return atNine(d); });
    addPreset("Next week", () => { const d = this.startOfTodayLocal(); d.setDate(d.getDate() + 7); return atNine(d); });

    // 0.78.1: "Assign to" section — chips for current assignees + an
    // autocomplete input to add known authors (Sift) or a free-entry name
    // (mints a new author id). Multiple assignees supported.
    // 0.125.0: Snooze passes hideAssignees — it only reschedules, so omit it.
    // 0.304.0: rendered AFTER the button grid so the primary date controls stay
    // grouped at the top; assign/tags/repeat are the optional extras below.
    if (!this.opts.hideAssignees) this.renderAssignSection(wrap);
    if (this.showTags) this.renderTagsSection(wrap);
    if (this.opts.showColor) this.renderColorSection(wrap);

    // 0.140.0: optional "Repeat & reminders" section (collapsible). Three
    // free-text fields; recurrence uses natural language ("every weekday",
    // "every 30 days when done"). Only shown/returned when opts.showRecurrence.
    let repeatIn: HTMLInputElement | null = null;
    let autoIn: HTMLInputElement | null = null;
    let remindIn: HTMLInputElement | null = null;
    let modeSel: HTMLSelectElement | null = null;
    let failChk: HTMLInputElement | null = null;
    let failIn: HTMLInputElement | null = null;
    let childRule = (): string => "";
    if (this.opts.showRecurrence) {
      const det = wrap.createEl("details", { cls: "stashpad-due-recur" });
      if (this.opts.currentRepeat || this.opts.currentAutoDoneAfter || this.opts.currentRemindEvery) det.open = true;
      // 0.547.1: a real section header instead of the bare browser disclosure —
      // rotating chevron + icon + label + an "Experimental" badge (the warning
      // inside still spells it out).
      const sum = det.createEl("summary", { cls: "stashpad-due-recur-summary" });
      setIcon(sum.createSpan({ cls: "stashpad-due-recur-chevron" }), "chevron-right");
      setIcon(sum.createSpan({ cls: "stashpad-due-recur-icon" }), "repeat");
      sum.createSpan({ cls: "stashpad-due-recur-title", text: "Repeat & reminders" });
      sum.createSpan({ cls: "stashpad-due-recur-badge", text: "Experimental" });
      // 0.210.4: label recurrence EXPERIMENTAL in the place someone is actually
      // about to depend on it. Repeat rules work, but they are not thoroughly
      // tested across time zones, missed occurrences and multi-device sync, and a
      // missed reminder for something that mattered is exactly the failure a user
      // would (reasonably) blame the plugin for. Say so before they rely on it.
      det.createDiv({ cls: "stashpad-due-recur-warning" }).setText(
        "Recurring tasks are experimental — not thoroughly tested across time zones, "
        + "missed occurrences, or syncing between devices. Please don't rely on a "
        + "repeat for anything with real consequences; keep a reminder you trust for "
        + "deadlines that matter. A one-off due date and reminder is the well-tested path.",
      );
      // 0.302.0: live syntax/validity feedback as you type. Each field runs the
      // EXACT parser the feature uses at save time (parseRecurrence for Repeat,
      // parseDuration for the two durations) — so "valid" here means "valid when
      // saved", not a second grammar. Empty = neutral (no error). Debounced 200ms.
      type ValidState = { state: "neutral" | "valid" | "invalid"; msg: string };
      const validateRecurrence = (v: string): ValidState => {
        const t = v.trim();
        if (!t) return { state: "neutral", msg: "" };
        const rec = parseRecurrence(t);
        return rec
          ? { state: "valid", msg: `→ repeats ${rec.label}` }
          : { state: "invalid", msg: "Couldn't parse — try “every weekday”, “every 30 days”, “mon, wed, fri”." };
      };
      const validateDuration = (v: string): ValidState => {
        const t = v.trim();
        if (!t) return { state: "neutral", msg: "" };
        const ms = parseDuration(t);
        return ms ? { state: "valid", msg: `→ ${humanizeMs(ms)}` } : { state: "invalid", msg: "Use a duration like 2h, 1d, 30m." };
      };
      const mkRow = (label: string, ph: string, val?: string, validate?: (v: string) => ValidState): HTMLInputElement => {
        const r = det.createDiv({ cls: "stashpad-due-recur-row" });
        r.createEl("label", { text: label });
        const inp = r.createEl("input", { type: "text", attr: { placeholder: ph } });
        if (val) inp.value = val;
        if (validate) {
          const hint = det.createDiv({ cls: "stashpad-due-recur-help stashpad-recur-validity" });
          const run = (): void => {
            const res = validate(inp.value);
            inp.toggleClass("is-invalid", res.state === "invalid");
            inp.toggleClass("is-valid", res.state === "valid");
            hint.toggleClass("is-invalid", res.state === "invalid");
            hint.toggleClass("is-valid", res.state === "valid");
            hint.setText(res.msg);
            hint.toggleClass("is-hidden", !res.msg);
          };
          let timer = 0;
          inp.addEventListener("input", () => { window.clearTimeout(timer); timer = window.setTimeout(run, 200); });
          (inp as unknown as { _runValidity?: () => void })._runValidity = run;
          run(); // initial state for the pre-filled value (synchronous, neutral when empty)
        }
        return inp;
      };
      repeatIn = mkRow("Repeat", 'e.g. "every weekday", "every 30 days when done"', this.opts.currentRepeat, validateRecurrence);
      autoIn = mkRow("Auto-complete after", 'e.g. "1d" — mark done once this overdue', this.opts.currentAutoDoneAfter, validateDuration);
      remindIn = mkRow("Remind every", 'e.g. "2h" — re-notify until done', this.opts.currentRemindEvery, validateDuration);
      // The chips/anchor toggles rewrite repeatIn.value directly, so re-run its
      // validity from repaint() (below) too, not just on keystrokes.
      const runRepeatValidity = (repeatIn as unknown as { _runValidity?: () => void })._runValidity;

      // 0.203.0: pick the DAYS a weekly repeat lands on. Created here so it sits
      // directly under the Repeat field; wired further down (needs paintAnchor).
      const wrow = det.createDiv({ cls: "stashpad-due-recur-row" });
      wrow.createEl("label", { text: "On these days" });
      const chipWrap = wrow.createDiv({ cls: "stashpad-weekday-chips" });
      const daysHelp = det.createDiv({ cls: "stashpad-due-recur-help" });

      // 0.204.0: days of the MONTH — the "verify my hours on the 1st and the
      // 15th" case, one task instead of two.
      const mdrow = det.createDiv({ cls: "stashpad-due-recur-row" });
      mdrow.createEl("label", { text: "Days of the month" });
      const mdWrap = mdrow.createDiv({ cls: "stashpad-monthday-chips" });
      const mdHelp = det.createDiv({ cls: "stashpad-due-recur-help" });

      // 0.198.0: the anchor was only reachable by typing "when done" on the end of
      // the rule. Same setting, now a visible toggle — it's the difference between
      // "every Monday" and "30 days after I actually did it", and it's the control
      // you want when rescheduling something you've let slip.
      const ANCHOR_RE = /\s*(when done|after completion)\s*$/i;
      const arow = det.createDiv({ cls: "stashpad-due-recur-row" });
      arow.createEl("label", { text: "Count next from" });
      const seg = arow.createDiv({ cls: "stashpad-anchor-seg" });
      const bDue = seg.createEl("button", { text: "Due date", attr: { type: "button" } });
      const bDone = seg.createEl("button", { text: "Completion", attr: { type: "button" } });
      const anchorHelp = det.createDiv({ cls: "stashpad-due-recur-help" });
      const isDone = (): boolean => ANCHOR_RE.test(repeatIn!.value);
      const paintAnchor = (): void => {
        const done = isDone();
        bDue.toggleClass("is-active", !done);
        bDone.toggleClass("is-active", done);
        anchorHelp.setText(done
          ? "Next occurrence counts from when you COMPLETE it — miss a few and the schedule shifts with you."
          : "Next occurrence counts from the DUE date — the task keeps its original cadence no matter when you finish.");
      };
      bDue.onclick = () => { repeatIn!.value = repeatIn!.value.replace(ANCHOR_RE, "").trimEnd(); paintAnchor(); };
      bDone.onclick = () => { if (!isDone()) repeatIn!.value = `${repeatIn!.value.trim()} when done`.trim(); paintAnchor(); };
      // Day chips. Same contract as the anchor toggle: the rule STRING is the
      // source of truth, so typing "every mon, fri" lights the chips and the
      // chips rewrite the rule. Clicking a day on a non-weekday rule (e.g.
      // "every 3 days") converts it to a weekly one, which is what picking
      // days means; clearing every chip clears the rule.
      const chipEls: HTMLElement[] = [];
      const paintDays = (): void => {
        const on = new Set(parseWeekdayList(repeatIn!.value.replace(/\s*(when done|after completion)\s*$/i, "")) ?? []);
        chipEls.forEach((el, i) => el.toggleClass("is-active", on.has(i)));
        daysHelp.setText(on.size
          ? `Repeats on ${[...on].sort((a, b) => a - b).map((d) => WEEKDAY_SHORT[d]).join(", ")} — whichever comes next.`
          : "Optional. Pick the days a weekly task lands on (e.g. Mon/Wed/Fri); leave blank to use the rule above.");
      };
      for (let i = 0; i < 7; i++) {
        const b = chipWrap.createEl("button", {
          text: WEEKDAY_INITIAL[i],
          attr: { type: "button", "aria-label": WEEKDAY_SHORT[i], title: WEEKDAY_SHORT[i] },
        });
        b.onclick = () => {
          const cur = new Set(parseWeekdayList(repeatIn!.value.replace(/\s*(when done|after completion)\s*$/i, "")) ?? []);
          if (cur.has(i)) cur.delete(i); else cur.add(i);
          repeatIn!.value = withWeekdays(repeatIn!.value, [...cur]);
          repaint();
        };
        chipEls.push(b);
      }

      // Month-day chips: 1–31 plus "Last". Same rule-string-is-truth contract.
      // Because withMonthDays/withWeekdays each rewrite the whole rule body,
      // picking month days clears any weekday selection and vice versa — the
      // two are different kinds of schedule, not combinable.
      const mdEls: HTMLElement[] = [];
      const mdValues = [...Array.from({ length: 31 }, (_, i) => i + 1), -1];
      const strip = (v: string): string => v.replace(/\s*(when done|after completion)\s*$/i, "");
      const paintMonthDays = (): void => {
        const on = new Set(parseMonthDayList(strip(repeatIn!.value)) ?? []);
        mdEls.forEach((el, i) => el.toggleClass("is-active", on.has(mdValues[i])));
        mdHelp.setText(on.size
          ? `Repeats on the ${[...on].sort((a, b) => (a === -1 ? 99 : a) - (b === -1 ? 99 : b)).map(monthDayLabel).join(", ")} of each month.`
          : "Optional. Pick dates in the month (e.g. 1st + 15th for a twice-monthly task). A date a month doesn't have is skipped that month.");
      };
      for (const val of mdValues) {
        const b = mdWrap.createEl("button", {
          text: val === -1 ? "Last" : String(val),
          attr: { type: "button", "aria-label": val === -1 ? "Last day of the month" : monthDayLabel(val), title: val === -1 ? "Last day of the month" : monthDayLabel(val) },
        });
        if (val === -1) b.addClass("is-last");
        b.onclick = () => {
          const cur = new Set(parseMonthDayList(strip(repeatIn!.value)) ?? []);
          if (cur.has(val)) cur.delete(val); else cur.add(val);
          repeatIn!.value = withMonthDays(repeatIn!.value, [...cur]);
          repaint();
        };
        mdEls.push(b);
      }

      const repaint = (): void => { paintAnchor(); paintDays(); paintMonthDays(); runRepeatValidity?.(); };
      repeatIn.addEventListener("input", repaint);
      repaint();

      // 0.197.0: what "repeat" actually DOES. Roll-forward (the historic behaviour)
      // repeats but keeps no record; the other modes leave per-occurrence history.
      const mrow = det.createDiv({ cls: "stashpad-due-recur-row" });
      mrow.createEl("label", { text: "When repeating" });
      modeSel = mrow.createEl("select");
      for (const m of REPEAT_MODES) modeSel.createEl("option", { value: m.id, text: m.label });
      modeSel.value = parseRepeatMode(this.opts.currentRepeatMode);
      const modeHelp = det.createDiv({ cls: "stashpad-due-recur-help" });
      const paintHelp = () => {
        modeHelp.setText(REPEAT_MODES.find((m) => m.id === modeSel!.value)?.desc ?? "");
        for (const c of chks) c.label.toggleClass("is-hidden", c.key !== "reopen" && !keepsEach());
        childHelp.setText(describeChildRule(ruleNow(), keepsEach()));
      };
      // 0.687.1 (RL-2): the notes under it. One that rolls forward keeps them by
      // itself, so there only reopening the finished ones is a choice.
      const keepsEach = (): boolean => ["complete", "interval"].includes(modeSel!.value);
      const crow = det.createDiv({ cls: "stashpad-due-recur-row stashpad-due-children" });
      const cid = `stashpad-repeat-children-${Math.random().toString(36).slice(2, 8)}`;
      crow.createDiv({ cls: "stashpad-due-children-title", text: "Notes under it", attr: { id: cid } });
      const cbox = crow.createDiv({ cls: "stashpad-due-children-opts", attr: { role: "group", "aria-labelledby": cid } });
      const was = parseChildRule(this.opts.currentRepeatChildren);
      const chks = ([["open", "Move unfinished tasks to the next one"], ["done", "Move finished tasks too"], ["notes", "Move other notes"], ["reopen", "Open finished tasks again"]] as const)
        .map(([key, text]) => {
          const label = cbox.createEl("label"), chk = label.createEl("input", { type: "checkbox" });
          label.createSpan({ text });
          chk.checked = was[key];
          chk.addEventListener("change", () => paintHelp());
          return { key, label, chk };
        });
      const ruleNow = (): ChildRule => {
        const on = (k: keyof ChildRule): boolean => (k === "reopen" || keepsEach()) && chks.find((c) => c.key === k)!.chk.checked;
        return { open: on("open"), done: on("done"), notes: on("notes"), reopen: on("reopen") };
      };
      childRule = () => formatChildRule(ruleNow());
      const childHelp = det.createDiv({ cls: "stashpad-due-recur-help", attr: { "aria-live": "polite" } });
      modeSel.onchange = paintHelp;
      paintHelp();
    }
    // 0.305.2: auto-fail is a STANDALONE top-level option — NOT tucked inside the
    // collapsible "Repeat & reminders" section (it applies to plain one-off
    // deadlines, which is the common case). Single-target only, same gate as
    // recurrence. Rendered above the actions so it reads as a primary toggle.
    if (this.opts.showRecurrence) {
      const frow = wrap.createDiv({ cls: "stashpad-due-failrow" });
      const flabel = frow.createEl("label", { cls: "stashpad-due-failrow-label" });
      failChk = flabel.createEl("input", { type: "checkbox" });
      flabel.createSpan({ text: "Mark as failed if overdue" });
      failChk.checked = !!this.opts.currentFailIfOverdue;
      const fhelp = frow.createDiv({ cls: "stashpad-due-failrow-help" });
      // 0.687.0 (RL-1): for a repeating task too, with some time to spare.
      const arow = frow.createDiv({ cls: "stashpad-due-recur-row" });
      const aid = `stashpad-fail-after-${Math.random().toString(36).slice(2, 8)}`;
      arow.createEl("label", { text: "Fail after", attr: { for: aid } });
      failIn = arow.createEl("input", { type: "text", attr: { id: aid } });
      failIn.value = this.opts.currentFailAfter ?? "";
      const aread = frow.createDiv({ cls: "stashpad-due-recur-help stashpad-recur-validity", attr: { "aria-live": "polite" } });
      const paintFail = (): void => {
        const on = !!failChk!.checked, rec = parseRecurrence(repeatIn!.value), raw = failIn!.value.trim();
        const keeps = ["complete", "interval"].includes(modeSel?.value ?? "");
        fhelp.setText(!rec ? "If the task is still open past its due date, mark it done and tag it “failed”. For deadlines that shouldn't sit open indefinitely."
          : `If it's still open past its due date, count this time as missed and go on to the next one. ${keeps ? "The missed one stays in the list, marked as missed." : "A copy marked as missed goes to the archive."}`);
        failIn!.placeholder = rec ? "Blank = a quarter of the time between repeats" : "Blank = right at the deadline";
        arow.toggleClass("is-hidden", !on);
        const set = parseFailAfter(raw), bad = !!raw && (!set || (!rec && "share" in set));
        const due = dateInput.value ? new Date(`${dateInput.value}T${timeInput.value || "00:00"}`).getTime() : Date.now();
        const ms = failGraceMs(raw, rec, Number.isFinite(due) ? due : Date.now());
        const from = timeInput.value ? "it's due" : "the end of the day it's due";
        aread.setText(!on ? "" : bad ? (rec ? "Use a duration like 6h or 2d, a share like 25%, or 0." : "Use a duration like 6h or 2d, or 0.")
          : `→ ${rec ? "missed" : "failed"} ${ms ? `${humanizeMs(ms)} after ${from}` : timeInput.value ? "as soon as it's overdue" : `at ${from}`}`);
        aread.toggleClass("is-hidden", !on);
        aread.toggleClass("is-invalid", bad);
        failIn!.toggleClass("is-invalid", on && bad);
      };
      // It depends on the date, the rule and the mode, and buttons set those too.
      for (const ev of ["input", "change", "click"]) wrap.addEventListener(ev, paintFail);
      paintFail();
    }
    const recurNow = (): RecurFields =>
      this.opts.showRecurrence
        ? { repeat: repeatIn!.value.trim(), autoDoneAfter: autoIn!.value.trim(), remindEvery: remindIn!.value.trim(), repeatMode: modeSel?.value ?? "", failIfOverdue: !!failChk?.checked, failAfter: failIn!.value.trim(), repeatChildren: childRule() }
        : {};
    const recurShown = recurNow();
    const recur = (): RecurFields => changedRecur(recurShown, recurNow());

    // 0.305.0: the action row lives at the very bottom, beneath every input
    // section (presets, assign, tags, repeat). Clear/Cancel/Set on one row.
    const actionGrid = wrap.createDiv({ cls: "stashpad-due-grid stashpad-due-actions" });
    // 0.76.22: "Clear" only empties the fields and stays open — so you can clear
    // a misapplied date and pick a new one without re-opening. To actually REMOVE
    // the due, clear then Set (empty Set commits null). To keep it, Cancel.
    const clear = actionGrid.createEl("button", { cls: "stashpad-due-btn", text: "Clear" });
    clear.onclick = () => {
      dueTouched = true;
      dateInput.value = "";
      timeInput.value = "";
      nlInput.value = ""; nlPreview.setText(""); nlParsed = null; nlBase = null; nlApplied = null;
      dateInput.focus();
    };
    const cancel = actionGrid.createEl("button", { cls: "stashpad-due-btn", text: "Cancel" });
    cancel.onclick = () => { this.didChoose = true; this.close(); };
    const ok = actionGrid.createEl("button", { cls: "stashpad-due-btn mod-cta", text: "Set" });
    ok.onclick = () => {
      // 0.665.2: a time with no date (and none there to take off) isn't "no due
      // date": on several notes it cleared every one's.
      if (!dateInput.value && timeInput.value && !initial) { notify("Pick a date for that time."); dateInput.focus(); return; }
      // Empty Set = remove the due date (assignees still committed, so you
      // can assign someone without a due date).
      if (!dateInput.value) {
        this.didChoose = true;
        this.close();
        this.onPick({ iso: null, dueTouched: touched(), assignees: this.assignees, ...this.offResult(), tags: this.tagsResult(), color: this.colorResult(), ...recur() });
        return;
      }
      // 0.546.2: a date-only due opened in the picker and saved with the time box
      // still empty stays DATE-ONLY (bare YYYY-MM-DD). Opening it just to change
      // assignees / tags / repeat used to rewrite "2026-10-10" as 09:00 local,
      // moving its reminder, deadline and label without the user touching it.
      if (!timeInput.value && isBareDateDue(this.current)) {
        this.didChoose = true;
        this.close();
        this.onPick({ iso: dateInput.value, dueTouched: touched(), assignees: this.assignees, ...this.offResult(), tags: this.tagsResult(), color: this.colorResult(), ...recur() });
        return;
      }
      // Default time to 09:00 when only a date was chosen.
      const [y, m, d] = dateInput.value.split("-").map((n) => parseInt(n, 10));
      let hh = 9, mm = 0;
      if (timeInput.value) { const [h, mi] = timeInput.value.split(":").map((n) => parseInt(n, 10)); hh = h; mm = mi; }
      const due = new Date(y, m - 1, d, hh, mm, 0, 0);
      this.didChoose = true;
      this.close();
      this.onPick({ iso: due.toISOString(), dueTouched: touched(), assignees: this.assignees, ...this.offResult(), tags: this.tagsResult(), color: this.colorResult(), ...recur() });
    };
    // 0.544.0: desktop starts in the typed-date box (type + Enter is the fastest
    // path). Mobile keeps the date field, so the keyboard doesn't cover the modal.
    window.requestAnimationFrame(() => (Platform.isMobile ? dateInput : nlInput).focus());
  }

  /** 0.544.0: "Fri, Oct 9, 2026 · 3:00 PM" for the typed-date preview. */
  private describeNatural(r: NaturalDate): string {
    return momentFn(r.ms).format(r.hasTime ? "ddd, MMM D, YYYY · h:mm A" : "ddd, MMM D, YYYY");
  }

  onClose(): void {
    this.tinyClosePopover?.();
    this.contentEl.empty();
    void this.didChoose;
  }

  /** 0.78.1: the "Assign to" block. Delegates to the shared
   *  buildAssigneePicker so the standalone AssignModal reuses it. */
  private renderAssignSection(wrap: HTMLElement): void {
    buildAssigneePicker(wrap, {
      knownAuthors: this.opts.knownAuthors ?? [],
      initial: this.assignees,
      some: this.someAssignees,
      onChange: (list, some) => { this.assignees = list; this.someAssignees = some; },
    });
  }

  /** 0.327.0: Color block — a compact swatch row (No color + the default palette
   *  + the user's saved custom colors) that sets the note color alongside the due
   *  date. Reuses ColorPickerModal's tile classes so it matches the standalone
   *  color picker. This is the first "bulk attribute in the due modal" (item 6):
   *  scheduling several notes can color them in the same pass. */
  private renderColorSection(wrap: HTMLElement): void {
    const sec = wrap.createDiv({ cls: "stashpad-tagsec stashpad-duecolor-sec" });
    sec.createDiv({ cls: "stashpad-tagsec-label", text: "Color" });
    if (this.color === undefined) sec.createDiv({ cls: "setting-item-description", text: "These notes have different colors. Each keeps its own unless you pick one here." });
    const grid = sec.createDiv({ cls: "stashpad-color-grid stashpad-duecolor-grid" });
    const tiles: { color: string | null; el: HTMLElement }[] = [];
    const paint = (): void => {
      for (const t of tiles) t.el.toggleClass("is-active", t.color === this.color);
    };
    const addTile = (color: string | null, el: HTMLElement): void => {
      tiles.push({ color, el });
      el.onclick = () => { this.color = color; paint(); };
    };
    const noTile = grid.createDiv({ cls: "stashpad-color-tile stashpad-color-none" });
    noTile.title = "No color";
    addTile(null, noTile);
    const presets = [...ColorPickerModal.DEFAULT_PALETTE, ...(this.opts.customPalette ?? [])];
    const seen = new Set<string>();
    for (const c of presets) {
      const key = c.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const tile = grid.createDiv({ cls: "stashpad-color-tile" });
      tile.style.background = c;
      tile.title = c;
      addTile(c, tile);
    }
    paint();
  }

  /** 0.276.0: Tags block — selected tags as removable chips, quick one-tap chips
   *  from settings, and a type-to-add input (Sift over the configured
   *  suggestions + chips). Free entry is allowed (any typed tag is accepted). */
  private renderTagsSection(wrap: HTMLElement): void {
    const norm = (t: string): string => t.trim().replace(/^#+/, "").replace(/\s+/g, "-");
    const sec = wrap.createDiv({ cls: "stashpad-tagsec" });
    sec.createDiv({ cls: "stashpad-tagsec-label", text: "Tags" });
    const chipsRow = sec.createDiv({ cls: "stashpad-tagsec-chips" });
    const quick = (this.opts.tagChips ?? []).map(norm).filter(Boolean);
    const configured = [...new Set([...quick, ...(this.opts.tagSuggestions ?? []).map(norm)])].filter(Boolean);
    // 0.494.0: the type-to-add list also offers every tag already used in the
    // vault (after the configured chips/suggestions, most-used first). Built
    // LAZILY on the first keystroke — never at modal open — and cached for the
    // modal's life.
    let pool: string[] | null = null;
    const suggestPool = (): string[] => {
      if (!pool) {
        const have = new Set(configured.map((t) => t.toLowerCase()));
        const vault = vaultTagEntries(this.app).map((e) => norm(e.value)).filter((t) => t && !have.has(t.toLowerCase()));
        pool = [...configured, ...vault];
      }
      return pool;
    };

    const add = (t: string): void => { const v = norm(t); if (v && !this.tags.includes(v)) { this.tags.push(v); this.someTags = this.someTags.filter((x) => !sameTag(x, v)); repaint(); } };
    const remove = (t: string): void => { this.tags = this.tags.filter((x) => x !== t); repaint(); };

    const quickRow = sec.createDiv({ cls: "stashpad-tagsec-quick" });
    const inputWrap = sec.createDiv({ cls: "stashpad-tagsec-input-wrap" });
    const input = inputWrap.createEl("input", { type: "text", cls: "stashpad-tagsec-input", attr: { placeholder: "Add a tag…" } });
    const sugg = inputWrap.createDiv({ cls: "stashpad-tagsec-suggest" });

    const repaintChips = (): void => {
      chipsRow.empty();
      if (this.tags.length + this.someTags.length === 0) chipsRow.createSpan({ cls: "stashpad-tagsec-empty", text: "No tags yet" });
      for (const t of this.tags) {
        const chip = chipsRow.createSpan({ cls: "stashpad-tagsec-chip" });
        chip.createSpan({ text: `#${t}` });
        const x = chip.createSpan({ cls: "stashpad-tagsec-chip-x", text: "×" });
        x.onclick = () => remove(t);
      }
      for (const t of this.someTags) partialChip(chipsRow, "stashpad-tagsec-chip", `#${t}`, () => add(t), () => { this.someTags = this.someTags.filter((x) => x !== t); repaint(); });
    };
    const repaintQuick = (): void => {
      quickRow.empty();
      for (const t of quick) {
        if (this.tags.includes(t)) continue;
        const b = quickRow.createEl("button", { cls: "stashpad-tagsec-quickchip", text: `#${t}`, attr: { type: "button" } });
        b.onmousedown = (e) => e.preventDefault();
        b.onclick = () => add(t);
      }
    };
    const repaintSuggest = (): void => {
      const q = input.value.trim();
      sugg.empty();
      if (!q) { sugg.toggleClass("is-open", false); return; }
      const matches = siftRank(q, suggestPool().filter((t) => !this.tags.includes(t)), (t) => t).slice(0, 8);
      const rows: Array<{ label: string; pick: () => void }> = matches.map((t) => ({ label: `#${t}`, pick: () => { add(t); input.value = ""; repaintSuggest(); input.focus(); } }));
      const exact = norm(q);
      if (exact && !suggestPool().includes(exact) && !this.tags.includes(exact)) rows.push({ label: `Add “#${exact}”`, pick: () => { add(exact); input.value = ""; repaintSuggest(); input.focus(); } });
      if (rows.length === 0) { sugg.toggleClass("is-open", false); return; }
      sugg.toggleClass("is-open", true);
      for (const r of rows) {
        const item = sugg.createDiv({ cls: "stashpad-tagsec-suggest-item", text: r.label });
        item.onmousedown = (e) => { e.preventDefault(); r.pick(); };
      }
    };
    const repaint = (): void => { repaintChips(); repaintQuick(); };

    input.oninput = repaintSuggest;
    input.onkeydown = (e) => {
      if (e.key === "Enter") { e.preventDefault(); if (input.value.trim()) { add(input.value); input.value = ""; repaintSuggest(); } }
      else if (e.key === "Escape" && sugg.hasClass("is-open")) { e.stopPropagation(); input.value = ""; repaintSuggest(); }
    };
    input.onblur = () => window.setTimeout(() => sugg.toggleClass("is-open", false), 120);
    repaint();
  }

  /** 0.76.23: open the shared numpad time picker anchored under the
   *  clock icon, writing the result back to the native time input as
   *  24-hour HH:MM. Plain-DOM popover host (the modal isn't a
   *  SuggestModal, so no Obsidian Scope) with click-outside + Escape +
   *  Enter handling. */
  private tinyClosePopover: (() => void) | null = null;
  private openTimeNumpad(anchor: HTMLElement, timeInput: HTMLInputElement): void {
    this.tinyClosePopover?.();
    // 0.122.3 (#4): build the popover + bind its listeners in the ANCHOR's
    // document so it lands in the same (possibly popout) window as the modal —
    // not always the main window.
    const doc = anchor.ownerDocument ?? document;
    const win = doc.defaultView ?? window;
    // Seed from the current time value, else the current clock time.
    let h24 = 9, mm = 0;
    if (timeInput.value) {
      const [h, mi] = timeInput.value.split(":").map((n) => parseInt(n, 10));
      if (Number.isFinite(h)) h24 = h;
      if (Number.isFinite(mi)) mm = mi;
    } else {
      const now = new Date();
      h24 = now.getHours();
      mm = now.getMinutes();
    }
    const period: "am" | "pm" = h24 >= 12 ? "pm" : "am";
    const seedH = h24 === 0 ? 12 : (h24 > 12 ? h24 - 12 : h24);

    // 0.122.10: host the popover INSIDE the modal element, not doc.body. When
    // it lived in body (outside the modal's focusable subtree) the modal's
    // focus management pulled focus back to the first field (the date input)
    // the instant the time picker focused its hour field — so clicking the
    // clock landed you in the date box. Keeping it inside modalEl mirrors the
    // search When-builder (whose picker is hosted in its own focusable region)
    // and lets the hour field keep focus. position:fixed still anchors to the
    // viewport. Falls back to doc.body if modalEl is somehow unavailable.
    const host = (this.modalEl as HTMLElement | undefined) ?? doc.body;
    const pop = host.createDiv({ cls: "stashpad-when-popover stashpad-due-time-pop" });

    let onEnter: (() => void) | null = null;
    const close = (): void => {
      pop.remove();
      doc.removeEventListener("mousedown", outside, true);
      doc.removeEventListener("keydown", onKey, true);
      if (this.tinyClosePopover === close) this.tinyClosePopover = null;
    };
    const outside = (e: MouseEvent): void => {
      if (!pop.contains(e.target as Node) && e.target !== anchor && !anchor.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === "Enter" && onEnter) { e.preventDefault(); e.stopPropagation(); onEnter(); }
    };
    this.tinyClosePopover = close;

    buildTimePickerInto(pop, {
      seedH, seedM: mm, seedPeriod: period,
      close,
      setOnEnter: (cb) => { onEnter = cb; },
      onFinalize: (r) => {
        timeInput.value = `${String(r.hours24).padStart(2, "0")}:${String(r.minutes).padStart(2, "0")}`;
      },
    });

    const rect = anchor.getBoundingClientRect();
    pop.setCssStyles({
      left: `${Math.max(8, Math.min(rect.left, win.innerWidth - 220))}px`,
      top: `${rect.bottom + 4}px`,
    });
    window.setTimeout(() => {
      doc.addEventListener("mousedown", outside, true);
      doc.addEventListener("keydown", onKey, true);
      // 0.122.10: re-assert focus on the hour field after the modal's own
      // focus handling has settled, so the picker opens ready for numeric entry.
      pop.querySelector<HTMLInputElement>(".stashpad-when-time-field")?.focus();
    }, 0);
  }

  private startOfTodayLocal(): Date {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }
  private toDateValue(d: Date): string {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  private toTimeValue(d: Date): string {
    const h = String(d.getHours()).padStart(2, "0");
    const mi = String(d.getMinutes()).padStart(2, "0");
    return `${h}:${mi}`;
  }
}

/** Browses the in-memory ring of NotificationRecords held by the
 *  plugin's NotificationService. Live-updates via service.onChange so
 *  new notifications appear without re-opening the modal. Mirrors
 *  LogModal's toolbar + filter + paginated list shape so the two
 *  feel cohesive. */
/** 0.315.0: the notification-history UI, host-agnostic. Extracted from
 *  NotificationHistoryModal so it renders identically into a Modal or the
 *  dedicated StashpadNotificationsView tab. Owns the service subscription;
 *  callers MUST call destroy() to unsubscribe. */
export class NotificationHistoryPanel {
  private records: NotificationRecord[] = [];
  private visible: NotificationRecord[] = [];
  private shownCount = 0;
  private categoryFilter: NotificationCategory | null = null;
  private listEl: HTMLDivElement | null = null;
  private footerEl: HTMLDivElement | null = null;
  private countEl: HTMLSpanElement | null = null;
  private filterSelEl: HTMLSelectElement | null = null;
  private unsubscribe: (() => void) | null = null;
  private static PAGE = 100;

  /** Author filter dimension orthogonal to the category filter:
   *    - "all": no filter on author.
   *    - "me": records whose authorId === currentAuthorId.
   *    - "cross": records where the actor's authorId differs from at
   *      least one affected note's author (covers "someone else
   *      touched my notes" AND "I touched someone else's notes").
   *    - "<id>": records authored by the given authorId. */
  private authorFilter: "all" | "me" | "cross" | (string & {}) = "all";
  private authorSelEl: HTMLSelectElement | null = null;

  constructor(
    private app: App,
    private host: HTMLElement,
    private service: NotificationService,
    private openLog?: (folder: string | undefined) => void | Promise<void>,
    /** Local user's authorId. Used by the "Me" filter; if null, the
     *  "Me" option is hidden. */
    private currentAuthorId: string | null = null,
    /** Resolver: given a Stashpad id, returns all author + contributor
     *  ids for that note (read from frontmatter.author +
     *  frontmatter.contributors by the caller). Used by the
     *  "Cross-author" filter. Note that for DESTROYED notes the
     *  resolver can't help (the note's gone from the metadata cache)
     *  — those records pre-stamp `affectedAuthorIds` at the time of
     *  the action instead. */
    private getNoteAuthorIds?: (id: string) => string[],
  ) {}

  mount(): void {
    this.host.empty();

    this.records = this.service.recent();

    const toolbar = this.host.createDiv({ cls: "stashpad-log-toolbar" });
    this.countEl = toolbar.createSpan({ cls: "stashpad-log-count" });
    this.updateCount();

    this.filterSelEl = toolbar.createEl("select", { cls: "stashpad-log-type-filter" });
    this.filterSelEl.onchange = () => this.setCategoryFilter((this.filterSelEl!.value || null) as NotificationCategory | null);
    this.refreshCategoryFilter();

    // Author filter dropdown — only renders when there's at least one
    // authored record. Multiplayer filter: All / Me / Cross-author /
    // per-author entries.
    this.authorSelEl = toolbar.createEl("select", { cls: "stashpad-log-type-filter stashpad-notif-author-filter" });
    this.authorSelEl.onchange = () => this.setAuthorFilter(this.authorSelEl!.value || "all");
    this.refreshAuthorFilter();

    if (this.openLog) {
      const logBtn = toolbar.createEl("button", { text: "Open log" });
      logBtn.title = "Open the per-folder Stashpad log for the most recent notification's folder.";
      logBtn.onclick = () => {
        const mostRecentWithFolder = this.records.find((r) => !!r.folder);
        void this.openLog?.(mostRecentWithFolder?.folder);
      };
    }

    const clearBtn = toolbar.createEl("button", { cls: "mod-warning", text: "Clear history" });
    clearBtn.onclick = () => {
      // Confirm before wiping — same pattern as LogModal's "Clear log"
      // button. ConfirmModal treats click-off-the-overlay as Cancel.
      new ConfirmModal(
        this.app,
        "Clear notification history?",
        `This will permanently remove all ${this.records.length} stored notifications from the history. The current toasts on screen are unaffected. This can't be undone.`,
        "Clear history",
        (ok) => {
          if (!ok) return;
          this.service.clearHistory();
          // service.clearHistory emits — our subscriber refreshes.
        },
        "Cancel",
        /*dangerous*/ true,
      ).open();
    };

    this.listEl = this.host.createDiv({ cls: "stashpad-log-list" });
    this.refreshList();
    this.footerEl = this.host.createDiv({ cls: "stashpad-log-footer" });
    this.renderFooter();

    // Live-update: re-pull records on every service change.
    this.unsubscribe = this.service.onChange(() => {
      this.records = this.service.recent();
      this.refreshCategoryFilter();
      this.refreshAuthorFilter();
      this.refreshList();
      this.renderFooter();
    });
  }

  private setAuthorFilter(value: string): void {
    if (this.authorFilter === value) return;
    this.authorFilter = value;
    this.refreshList();
    this.renderFooter();
  }

  /** Build the author <select> options from distinct authorIds in the
   *  history, plus the synthetic "All / Me / Cross-author" entries. */
  private refreshAuthorFilter(): void {
    if (!this.authorSelEl) return;
    const sel = this.authorSelEl;
    sel.empty();
    sel.createEl("option", { text: "All authors" }).value = "all";
    if (this.currentAuthorId) {
      sel.createEl("option", { text: "Me" }).value = "me";
    }
    // "Cross-author" is always available — even without the resolver,
    // pre-stamped affectedAuthorIds may suffice for destructive ops.
    sel.createEl("option", { text: "Cross-author" }).value = "cross";
    // Distinct authors present in the recorded set, excluding the
    // local user (already covered by "Me"). Limited to authors who
    // actually appear in history so the list stays meaningful.
    const distinct = new Set<string>();
    for (const r of this.records) {
      if (r.authorId && r.authorId !== this.currentAuthorId) distinct.add(r.authorId);
    }
    if (distinct.size > 0) {
      const sep = sel.createEl("option", { text: "──────────" });
      sep.disabled = true;
      for (const id of [...distinct].sort()) {
        sel.createEl("option", { text: id }).value = id;
      }
    }
    // If the active filter is no longer applicable, drop it.
    const valid = new Set(["all", "cross", ...(this.currentAuthorId ? ["me"] : []), ...distinct]);
    if (!valid.has(this.authorFilter)) this.authorFilter = "all";
    sel.value = this.authorFilter;
  }

  /** Returns true when `record` is involved in cross-author activity:
   *  any author / contributor of an affected note differs from the
   *  actor (record.authorId). Either direction qualifies — "someone
   *  else touched my notes" OR "I touched someone else's notes" or
   *  "I touched a note that has other contributors".
   *
   *  Two sources are consulted, in priority order:
   *    1. Pre-stamped `affectedAuthorIds` on the record — the only
   *       way to detect cross-author DELETES (the deleted note is no
   *       longer in the metadata cache).
   *    2. The `getNoteAuthorIds` resolver — queries live frontmatter
   *       at filter time. Covers all non-destructive actions.
   */
  private isCrossAuthor(record: NotificationRecord): boolean {
    const actor = record.authorId ?? null;
    if (!actor) return false;
    for (const id of record.affectedAuthorIds ?? []) {
      if (id && id !== actor) return true;
    }
    if (!this.getNoteAuthorIds) return false;
    for (const noteId of record.affectedIds) {
      const ids = this.getNoteAuthorIds(noteId);
      for (const id of ids) {
        if (id && id !== actor) return true;
      }
    }
    return false;
  }

  /** Unsubscribe from the service and clear the host. Both the modal wrapper
   *  (onClose) and the ItemView (onClose) call this. */
  destroy(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.host.empty();
  }

  private setCategoryFilter(cat: NotificationCategory | null): void {
    if ((this.categoryFilter ?? null) === (cat ?? null)) return;
    this.categoryFilter = cat;
    this.refreshList();
    this.renderFooter();
  }

  private refreshCategoryFilter(): void {
    if (!this.filterSelEl) return;
    const sel = this.filterSelEl;
    sel.empty();
    const counts = new Map<NotificationCategory, number>();
    for (const r of this.records) counts.set(r.category, (counts.get(r.category) ?? 0) + 1);
    const entries = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const all = sel.createEl("option", { text: `All categories (${this.records.length})` });
    all.value = "";
    for (const [cat, n] of entries) {
      const opt = sel.createEl("option", { text: `${cat} (${n})` });
      opt.value = cat;
    }
    if (this.categoryFilter && !counts.has(this.categoryFilter)) this.categoryFilter = null;
    sel.value = this.categoryFilter ?? "";
  }

  private refreshList(): void {
    if (!this.listEl) return;
    this.visible = this.records.filter((r) => {
      if (this.categoryFilter && r.category !== this.categoryFilter) return false;
      switch (this.authorFilter) {
        case "all": return true;
        case "me": return !!this.currentAuthorId && r.authorId === this.currentAuthorId;
        case "cross": return this.isCrossAuthor(r);
        default: return r.authorId === this.authorFilter;
      }
    });
    this.shownCount = 0;
    this.listEl.empty();
    if (!this.visible.length) {
      this.listEl.createDiv({
        cls: "stashpad-log-empty",
        text: this.categoryFilter ? `No "${this.categoryFilter}" notifications.` : "No notifications yet.",
      });
      this.updateCount();
      return;
    }
    this.appendMore(NotificationHistoryPanel.PAGE);
  }

  private appendMore(n: number): void {
    if (!this.listEl) return;
    const stop = Math.min(this.visible.length, this.shownCount + n);
    for (let i = this.shownCount; i < stop; i++) this.renderRow(this.listEl, this.visible[i]);
    this.shownCount = stop;
    this.updateCount();
  }

  private renderRow(parent: HTMLElement, r: NotificationRecord): void {
    const row = parent.createDiv({ cls: `stashpad-notif-row stashpad-notif-row-${r.kind}` });
    const meta = row.createDiv({ cls: "stashpad-notif-meta" });
    const time = meta.createSpan({ cls: "stashpad-notif-time" });
    const m = momentFn(r.ts);
    time.setText(m.fromNow());
    time.title = m.format("YYYY-MM-DD HH:mm:ss");
    const cat = meta.createSpan({ cls: `stashpad-notif-cat stashpad-notif-cat-${r.category}` });
    cat.setText(r.category);
    const msg = row.createDiv({ cls: "stashpad-notif-msg" });
    // 0.603.0: same limits and same "View full" as the toast, so a long entry
    // doesn't take over the list.
    const short = shortenForToast(r.message, toastLimits());
    renderInlineMarkup(msg, short.text);
    const target = r.open;
    if (r.actionLabels.length > 0 || target || short.shortened) {
      const acts = row.createDiv({ cls: "stashpad-notif-actions-snapshot" });
      if (short.shortened) {
        const full = acts.createEl("button", { cls: "stashpad-notif-open", text: "View full" });
        full.addEventListener("click", () => { new NotificationFullModal(this.service.app, r.message).open(); });
      }
      // 0.569.0: a notification that opened something keeps its target as
      // data, so the log can reopen it — through the same router as the toast
      // (a fresh tab, never an existing one).
      if (target) {
        const btn = acts.createEl("button", { cls: "stashpad-notif-open", text: target.id ? "Open note" : "Open folder" });
        btn.addEventListener("click", () => { void this.service.openTarget(target); });
      }
      for (const label of r.actionLabels) {
        const chip = acts.createSpan({ cls: "stashpad-notif-action-chip" });
        chip.setText(label);
        chip.title = "Action button was shown on the original toast (handler not retained).";
      }
    }
  }

  private updateCount(): void {
    if (!this.countEl) return;
    const total = this.visible.length;
    const label = this.categoryFilter
      ? `${total} ${this.categoryFilter} notification${total === 1 ? "" : "s"}`
      : `${total} notification${total === 1 ? "" : "s"}`;
    if (this.shownCount === 0 || this.shownCount >= total) {
      this.countEl.setText(label);
    } else {
      this.countEl.setText(`Showing ${this.shownCount} of ${label}`);
    }
  }

  private renderFooter(): void {
    if (!this.footerEl) return;
    this.footerEl.empty();
    const remaining = this.visible.length - this.shownCount;
    if (remaining <= 0) return;
    const moreBtn = this.footerEl.createEl("button", { text: `Load ${Math.min(NotificationHistoryPanel.PAGE, remaining)} more` });
    moreBtn.onclick = () => { this.appendMore(NotificationHistoryPanel.PAGE); this.renderFooter(); };
    if (remaining > NotificationHistoryPanel.PAGE) {
      const allBtn = this.footerEl.createEl("button", { text: `Load all (${remaining})` });
      allBtn.onclick = () => { this.appendMore(remaining); this.renderFooter(); };
    }
  }
}

/** Thin Modal wrapper around NotificationHistoryPanel — kept for any caller
 *  that still wants the popup; the dedicated tab (StashpadNotificationsView)
 *  mounts the same panel into an ItemView. */
export class NotificationHistoryModal extends Modal {
  private panel: NotificationHistoryPanel | null = null;
  constructor(
    app: App,
    private service: NotificationService,
    private openLog?: (folder: string | undefined) => void | Promise<void>,
    private currentAuthorId: string | null = null,
    private getNoteAuthorIds?: (id: string) => string[],
  ) { super(app); }
  onOpen(): void {
    this.titleEl.setText("Stashpad notification history");
    this.modalEl.addClass("stashpad-log-modal"); // reuse log-modal sizing
    this.modalEl.addClass("stashpad-notif-history-modal");
    this.panel = new NotificationHistoryPanel(this.app, this.contentEl, this.service, this.openLog, this.currentAuthorId, this.getNoteAuthorIds);
    this.panel.mount();
  }
  onClose(): void { this.panel?.destroy(); this.panel = null; }
}

/** 0.79.3: read-only viewer for the import log. Lists imports newest-first
 *  so the user can see / reference what they've imported. */
export class ImportLogModal extends Modal {
  constructor(app: App, private entries: ImportLogEntry[]) { super(app); }
  onOpen(): void {
    this.contentEl.empty();
    this.titleEl.setText("Stashpad import log");
    if (this.entries.length === 0) {
      this.contentEl.createDiv({ cls: "stashpad-log-empty", text: "Nothing imported yet." });
      return;
    }
    const list = this.contentEl.createDiv({ cls: "stashpad-import-log-list" });
    for (const e of this.entries) {
      const row = list.createDiv({ cls: "stashpad-import-log-row" });
      const when = momentFn(e.ts).format("YYYY-MM-DD HH:mm");
      row.createSpan({ cls: "stashpad-import-log-when", text: when });
      const kindLabel = e.kind === "folder" ? "folder" : e.kind === "md" ? "note" : "file";
      row.createSpan({ cls: `stashpad-import-log-kind is-${e.kind}`, text: kindLabel });
      row.createSpan({ cls: "stashpad-import-log-name", text: e.originalName });
      const meta: string[] = [e.folder.split("/").pop() || e.folder];
      if (e.notePaths.length > 1) meta.push(`${e.notePaths.length} notes`);
      row.createSpan({ cls: "stashpad-import-log-meta", text: meta.join(" · ") });
    }
  }
  onClose(): void { this.contentEl.empty(); }
}

/** 0.481.0: every Stashpad link this vault has copied, received or found on
 *  the clipboard — newest first.
 *
 *  The point is the question a deep link can't otherwise answer: *did that
 *  link do anything?* A receipt answers it while the toast is up; this answers
 *  it a day later, and — because a dropped link leaves no entry at all —
 *  distinguishes "it opened and I missed it" from "it never arrived".
 *
 *  Retention lives here as well as in Settings (same stored value, edited from
 *  wherever you happen to be looking at the consequences of it). */
export class RecentLinksModal extends Modal {
  private query = "";
  private kindFilter: "all" | LinkLogEntry["kind"] = "all";
  private listEl: HTMLElement | null = null;
  private countEl: HTMLElement | null = null;

  constructor(
    app: App,
    private log: LinkLog,
    private isCovered: (entry: LinkLogEntry) => boolean,
    private onOpenLink: (entry: LinkLogEntry) => void | Promise<void>,
    private onLimitChange: (limit: number) => void | Promise<void>,
  ) { super(app); }

  onOpen(): void {
    this.contentEl.empty();
    this.modalEl.addClass("stashpad-export-modal");
    this.modalEl.addClass("stashpad-link-log-modal");
    this.titleEl.setText("Recent links");

    const controls = this.contentEl.createDiv({ cls: "stashpad-link-log-controls" });
    const search = controls.createEl("input", { cls: "stashpad-export-name", attr: { type: "text", placeholder: "Filter by note, folder or link…" } });
    search.addEventListener("input", () => { this.query = search.value; this.renderList(); });
    const kind = controls.createEl("select", { cls: "dropdown" });
    for (const [value, label] of [["all", "All"], ["received", LINK_KIND_LABELS.received], ["shared", LINK_KIND_LABELS.shared], ["clipboard", LINK_KIND_LABELS.clipboard]] as const) {
      kind.createEl("option", { value, text: label });
    }
    kind.addEventListener("change", () => { this.kindFilter = kind.value as typeof this.kindFilter; this.renderList(); });

    this.listEl = this.contentEl.createDiv({ cls: "stashpad-link-log-list" });

    const footer = this.contentEl.createDiv({ cls: "stashpad-link-log-footer" });
    this.countEl = footer.createSpan({ cls: "stashpad-link-log-count" });
    const retention = footer.createDiv({ cls: "stashpad-link-log-retention" });
    retention.createSpan({ text: "Keep last" });
    const limitInput = retention.createEl("input", { cls: "stashpad-link-log-limit", attr: { type: "number", min: "0", step: "100" } });
    limitInput.value = String(this.log.getLimit());
    retention.createSpan({ cls: "stashpad-link-log-hint", text: "0 = keep everything" });
    // Commit on blur/Enter rather than per keystroke: typing "500" passes
    // through 5, and setLimit TRIMS — a per-keystroke commit would throw away
    // everything but the last five entries on the way to the number you meant.
    const commit = (): void => {
      const n = parseInt(limitInput.value, 10);
      if (!Number.isFinite(n) || n < 0) { limitInput.value = String(this.log.getLimit()); return; }
      void this.onLimitChange(n);
      this.renderList();
    };
    limitInput.addEventListener("blur", commit);
    limitInput.addEventListener("keydown", (e) => { if ((e).key === "Enter") commit(); });

    const clear = footer.createEl("button", { cls: "mod-warning", text: "Clear log" });
    clear.onclick = () => {
      // Two-step rather than a confirm modal: the log is a record, and losing
      // it to a stray click is exactly the kind of small irreversible thing
      // worth one extra beat.
      if (clear.hasClass("is-armed")) {
        void this.log.clear().then(
          (had) => notify(had ? `Link log cleared. The old entries were kept as \`${this.log.archiveHint()}\`.` : "The link log is already empty."),
          () => notify("Couldn’t clear the link log: its file couldn’t be read or moved aside. Nothing was cleared. Try again in a moment.", { kind: "error" }),
        ).then(() => this.renderList());
        clear.removeClass("is-armed");
        clear.setText("Clear log");
        return;
      }
      clear.addClass("is-armed");
      clear.setText("Clear log — click again");
      window.setTimeout(() => { clear.removeClass("is-armed"); clear.setText("Clear log"); }, 4000);
    };

    // LAST, not beside the list it fills: renderList writes the entry count into
    // the footer, so painting before the footer exists left the count blank
    // until the first filter keystroke (it did).
    this.renderList();
  }

  private renderList(): void {
    const list = this.listEl;
    if (!list) return;
    list.empty();
    const all = this.log.recent();
    const rows = all.filter((e) => {
      if (this.kindFilter !== "all" && e.kind !== this.kindFilter) return false;
      if (!this.query.trim()) return true;
      return siftMatch(this.query, [(!this.isCovered(e) && e.title) || "", e.folder, e.view ?? "", e.url].join(" "));
    });
    if (this.countEl) {
      const total = all.length;
      const cap = this.log.getLimit();
      this.countEl.setText(
        `${rows.length === total ? total : `${rows.length} of ${total}`} link${total === 1 ? "" : "s"}`
        + (cap > 0 ? ` · capped at ${cap}` : total > 10000 ? " · consider a cap" : ""),
      );
    }
    if (rows.length === 0) {
      list.createDiv({ cls: "stashpad-log-empty", text: all.length === 0 ? "No links yet. Copy a Stashpad link, or click one." : "No links match that filter." });
      return;
    }
    for (const e of rows) {
      const row = list.createDiv({ cls: "stashpad-link-log-row" });
      row.createSpan({ cls: "stashpad-link-log-when", text: (moment as unknown as (v: string) => { format: (f: string) => string })(e.ts).format("YYYY-MM-DD HH:mm") });
      row.createSpan({ cls: `stashpad-link-log-kind is-${e.kind}`, text: LINK_KIND_LABELS[e.kind] });
      const name = e.view ? `View: ${e.view}` : this.isCovered(e) ? "Hidden note" : (e.title || e.folder.split("/").pop() || e.folder);
      row.createSpan({ cls: "stashpad-link-log-name", text: name });
      const meta: string[] = [];
      if (!e.view && e.folder) meta.push(e.folder.split("/").pop() || e.folder);
      meta.push(LINK_OUTCOME_LABELS[e.outcome]);
      if (e.detail) meta.push(e.detail);
      row.createSpan({ cls: `stashpad-link-log-outcome is-${e.outcome}`, text: meta.join(" · ") });
      const open = row.createEl("button", { cls: "stashpad-link-log-btn", text: "Open" });
      open.onclick = () => void this.onOpenLink(e);
      const copy = row.createEl("button", { cls: "stashpad-link-log-btn", text: "Copy" });
      copy.onclick = () => {
        void navigator.clipboard.writeText(e.url).then(
          () => notify("Stashpad link copied."),
          () => notify("Couldn't copy the link."),
        );
      };
    }
  }

  onClose(): void { this.contentEl.empty(); }
}

/** 0.79.7: three-way choice for a likely-duplicate import. Escape / close
 *  resolves to "skip" (the safe default for an accidental re-drop). */
export class ImportDupChoiceModal extends Modal {
  private chose = false;
  constructor(app: App, private message: string, private onChoose: (c: "anyway" | "replace" | "skip") => void) { super(app); }
  onOpen(): void {
    this.modalEl?.addClass("stashpad-compact-modal");
    this.contentEl.empty();
    this.titleEl.setText("Possible duplicate import");
    const block = this.contentEl.createDiv({ cls: "stashpad-confirm-body" });
    for (const line of this.message.split("\n")) block.createDiv({ cls: "stashpad-confirm-line", text: line });
    const row = this.contentEl.createDiv({ cls: "stashpad-modal-btns" });
    const skip = row.createEl("button", { text: "Skip duplicates" });
    skip.onclick = () => { this.chose = true; this.close(); this.onChoose("skip"); };
    const replace = row.createEl("button", { text: "Replace existing" });
    replace.onclick = () => { this.chose = true; this.close(); this.onChoose("replace"); };
    const anyway = row.createEl("button", { cls: "mod-cta", text: "Import anyway" });
    anyway.onclick = () => { this.chose = true; this.close(); this.onChoose("anyway"); };
  }
  onClose(): void { if (!this.chose) this.onChoose("skip"); this.contentEl.empty(); }
}

/** 0.138.0 (re-encrypt sweep): ONE review modal listing everything that should
 *  be encrypted but is plaintext — per-subtree rows, checkboxes pre-ticked.
 *  Confirm passes the CHECKED indices; nothing encrypts without it. */
export class ReEncryptReviewModal extends Modal {
  constructor(
    app: App,
    private items: Array<{ label: string; detail: string }>,
    private onConfirm: (chosenIndices: number[]) => void | Promise<void>,
  ) { super(app); }

  onOpen(): void {
    this.titleEl.setText("Re-encrypt everything applicable?");
    const { contentEl } = this;
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: "These notes should be encrypted (they were unlocked/restored, or their folder is set to encrypt) but are currently plaintext. Untick anything you want to leave readable.",
    });
    const list = contentEl.createDiv({ cls: "stashpad-reenc-list" });
    const boxes: HTMLInputElement[] = [];
    this.items.forEach((it) => {
      const row = list.createEl("label", { cls: "stashpad-reenc-row" });
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = true;
      boxes.push(cb);
      const body = row.createDiv({ cls: "stashpad-reenc-body" });
      body.createDiv({ cls: "stashpad-reenc-label", text: it.label });
      body.createDiv({ cls: "stashpad-reenc-detail", text: it.detail });
    });
    const btns = contentEl.createDiv({ cls: "modal-button-container" });
    const go = btns.createEl("button", { cls: "mod-cta", text: `Re-encrypt checked` });
    go.onclick = () => {
      const chosen = boxes.map((b, i) => (b.checked ? i : -1)).filter((i) => i >= 0);
      this.close();
      if (chosen.length) void this.onConfirm(chosen);
    };
    btns.createEl("button", { text: "Cancel" }).onclick = () => this.close();
  }
  onClose(): void { this.contentEl.empty(); }
}

/** 0.277.0: the one-click Encrypt-all flow as ONE continuous overlay: confirm
 *  (naming everything it will sweep + the sync-pause suggestion) → a BLOCKING
 *  running phase (the modal can't be dismissed, so the Stashpad UI stays frozen
 *  behind it) → an acknowledge phase. Runs the caller's `runner`, which locks the
 *  full candidate set; progress is reported back via the `onProgress` callback. */
export class EncryptAllModal extends Modal {
  private phase: "confirm" | "running" | "done" = "confirm";
  constructor(
    app: App,
    private items: Array<{ label: string; detail: string }>,
    private companionExts: string[],
    private runner: (onProgress: (index: number, label: string) => void) => Promise<{ ok: number; failed: number }>,
  ) { super(app); }

  /** Block dismissal (Escape / background click / the ✕) while the sweep runs —
   *  this is what "freezes the Stashpad UI" during the operation. */
  close(): void {
    if (this.phase === "running") return;
    super.close();
  }

  onOpen(): void {
    this.modalEl?.addClass("stashpad-compact-modal");
    this.renderConfirm();
  }
  onClose(): void { this.contentEl.empty(); }

  private renderConfirm(): void {
    const { contentEl } = this;
    contentEl.empty();
    this.titleEl.setText("Encrypt everything now?");
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: `This locks ${this.items.length} item${this.items.length === 1 ? "" : "s"} that should be encrypted but ${this.items.length === 1 ? "is" : "are"} currently plaintext — the watchlist (unlocked/restored notes) and any folder set to encrypt its notes or archive. Stashpad's UI is frozen while it runs.`,
    });
    const list = contentEl.createDiv({ cls: "stashpad-reenc-list" });
    this.items.forEach((it) => {
      const row = list.createDiv({ cls: "stashpad-reenc-row" });
      const body = row.createDiv({ cls: "stashpad-reenc-body" });
      body.createDiv({ cls: "stashpad-reenc-label", text: it.label });
      body.createDiv({ cls: "stashpad-reenc-detail", text: it.detail });
    });
    if (this.companionExts.length) {
      contentEl.createEl("p", {
        cls: "setting-item-description",
        text: `Companion sidecars (${this.companionExts.join(", ")}) next to each note or its attachments — e.g. Edit History's version files — are encrypted inside the same bundle and removed from plaintext, then restored when you unlock.`,
      });
    }
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: "Tip: if a sync/cloud service (Obsidian Sync, iCloud, Dropbox…) is running, pause it manually until this finishes — a sync writing mid-operation can create conflict copies. Your data is written safely (each note's encrypted copy is verified before the plaintext is removed).",
    });
    const btns = contentEl.createDiv({ cls: "modal-button-container" });
    const go = btns.createEl("button", { cls: "mod-cta", text: "Encrypt now" });
    go.onclick = () => void this.renderRunning();
    btns.createEl("button", { text: "Cancel" }).onclick = () => this.close();
  }

  private async renderRunning(): Promise<void> {
    this.phase = "running";
    const { contentEl } = this;
    contentEl.empty();
    this.titleEl.setText("Encrypting…");
    contentEl.createEl("p", { cls: "setting-item-description", text: "Please don't close Obsidian or edit notes until this finishes." });
    const status = contentEl.createEl("p", { cls: "stashpad-reenc-label" });
    const current = contentEl.createEl("p", { cls: "stashpad-reenc-detail" });
    const total = this.items.length;
    const onProgress = (index: number, label: string): void => {
      status.setText(`🔒 Encrypting ${index + 1}/${total}…`);
      current.setText(label);
    };
    onProgress(0, this.items[0]?.label ?? "");
    let result: { ok: number; failed: number };
    try { result = await this.runner(onProgress); }
    catch (e) { console.warn("[Stashpad] encrypt-all runner threw", e); result = { ok: 0, failed: total }; }
    this.phase = "done";
    this.renderDone(result);
  }

  private renderDone(result: { ok: number; failed: number }): void {
    const { contentEl } = this;
    contentEl.empty();
    this.titleEl.setText("Encryption complete");
    contentEl.createEl("p", {
      cls: "setting-item-description",
      text: result.failed
        ? `Locked ${result.ok} item${result.ok === 1 ? "" : "s"}. ${result.failed} FAILED — check the console (some notes are still plaintext).`
        : `Locked ${result.ok} item${result.ok === 1 ? "" : "s"}. Everything applicable is now encrypted.`,
    });
    const btns = contentEl.createDiv({ cls: "modal-button-container" });
    btns.createEl("button", { cls: "mod-cta", text: "Done" }).onclick = () => this.close();
  }
}

/** 0.199.3: a big, explicit dropzone. Opened from the composer's dropzone
 *  button: drag files onto the large dashed area (imports them like a drop on
 *  the composer), or click the area to open the OS file picker. The zone is
 *  deliberately huge — the whole point is not having to aim. */
export class DropzoneModal extends Modal {
  constructor(
    app: App,
    private onFiles: (files: File[]) => void,
    /** 0.370.0: called when the drop contains at least one FOLDER, with the
     *  already-read tree (dirs + any loose files dropped alongside). */
    private onFolders?: (tree: DroppedTree) => void,
  ) { super(app); }

  onOpen(): void {
    this.contentEl.empty();
    this.titleEl.setText("Add files");
    this.modalEl.addClass("stashpad-dropzone-modal");

    const zone = this.contentEl.createDiv({ cls: "stashpad-dropzone" });
    setIcon(zone.createDiv({ cls: "stashpad-dropzone-icon" }), "file-input");
    zone.createDiv({ cls: "stashpad-dropzone-title", text: "Drop files here" });
    zone.createDiv({ cls: "stashpad-dropzone-sub", text: "…or click to browse. Files import as attachments and their links land in the composer. Drop a folder to turn it into a note with its files nested inside." });

    const take = (files: File[]): void => {
      if (files.length === 0) return;
      this.close();
      this.onFiles(files);
    };

    zone.addEventListener("dragover", (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types).includes("Files")) return;
      e.preventDefault(); e.stopPropagation();
      try { e.dataTransfer.dropEffect = "copy"; } catch { /* ignore */ }
      zone.addClass("is-dropover");
    });
    zone.addEventListener("dragleave", () => zone.removeClass("is-dropover"));
    zone.addEventListener("drop", (e) => {
      zone.removeClass("is-dropover");
      // 0.370.0: collect folder entries SYNCHRONOUSLY (webkitGetAsEntry handles
      // go stale after the event) before falling back to the plain-files path.
      const { entries, hasDirectory } = collectDropEntries(e.dataTransfer);
      const files = Array.from(e.dataTransfer?.files ?? []);
      if (hasDirectory && this.onFolders) {
        e.preventDefault(); e.stopPropagation();
        this.close();
        void (async () => { this.onFolders?.(await readDroppedTree(entries)); })();
        return;
      }
      if (files.length === 0) return;
      e.preventDefault(); e.stopPropagation();
      take(files);
    });
    zone.onclick = () => {
      // The modal's own document, so the picker works in pop-out windows too.
      const doc = this.contentEl.ownerDocument ?? document;
      const input = doc.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.hide();
      input.onchange = () => {
        const picked = Array.from(input.files ?? []);
        input.remove();
        take(picked);
      };
      doc.body.appendChild(input);
      input.click();
    };

    // 0.266.0: paste a path instead of navigating the OS picker.
    //
    // The request was "open the picker AT this path". That turns out not to be
    // available: this dropzone uses a web `<input type="file">`, which cannot
    // be pre-navigated, and the Electron dialog option that could
    // (`defaultPath`) lives on the main process — `@electron/remote` is gone in
    // current Electron and Obsidian exposes no dialog API.
    //
    // So it does the better thing instead: it reads the file and imports it
    // DIRECTLY. That serves the actual goal — not touching the picker at all —
    // rather than making the picker slightly less annoying.
    //
    // Desktop only. Reading an arbitrary absolute path needs Node's fs, which
    // does not exist on mobile; the field simply isn't rendered there.
    if (Platform.isDesktopApp) this.renderPathField(take);
  }

  /** Text field that turns a pasted path into an imported file. */
  private renderPathField(take: (files: File[]) => void): void {
    const wrap = this.contentEl.createDiv({ cls: "stashpad-dropzone-path" });
    wrap.createDiv({
      cls: "stashpad-dropzone-path-label",
      text: "…or paste a path",
    });
    const row = wrap.createDiv({ cls: "stashpad-dropzone-path-row" });
    const input = row.createEl("input", {
      type: "text",
      cls: "stashpad-dropzone-path-input",
      attr: { placeholder: "/Users/you/Downloads/report.pdf", spellcheck: "false" },
    });
    const status = wrap.createDiv({ cls: "stashpad-dropzone-path-status" });
    const btn = row.createEl("button", { cls: "mod-cta", text: "Add" });

    const submit = async (): Promise<void> => {
      const raw = input.value.trim();
      if (!raw) return;
      status.setText("");
      const path = normalisePastedPath(raw);
      try {
        const fs = (window as unknown as { require: (m: string) => {
          statSync: (p: string) => { isDirectory: () => boolean; isFile: () => boolean; size: number };
          readFileSync: (p: string) => Uint8Array;
        } }).require("fs");
        const st = fs.statSync(path);
        if (st.isDirectory()) {
          // A folder can't be imported and can't seed the picker either, so
          // say what it can do rather than failing silently.
          try {
            const { shell } = (window as unknown as { require: (m: string) => { shell: { openPath: (p: string) => void } } }).require("electron");
            shell.openPath(path);
            // Opening it is the useful half; saying what to do next is the
            // other half. The window behind this message IS a dropzone, so
            // dragging from the window that just opened is the shortest route
            // for several files at once — and it beats pasting each path.
            status.setText("That's a folder — opened it in your file manager. Drag files from there onto this window, or paste a single file's path.");
          } catch {
            status.setText("That's a folder, not a file. Paste the path of a file to import it.");
          }
          return;
        }
        if (!st.isFile()) { status.setText("That path isn't a file."); return; }
        const bytes = fs.readFileSync(path);
        const name = path.split(/[\\/]/).pop() || "file";
        // A real File, so it flows through the SAME import path as a drop or a
        // picker selection — no second code path to keep in step.
        const file = new File([new Uint8Array(bytes)], name);
        take([file]);
      } catch (e) {
        const msg = (e as { code?: string; message?: string });
        status.setText(
          msg.code === "ENOENT" ? "No file at that path."
            : msg.code === "EACCES" ? "No permission to read that file."
            : `Couldn't read it: ${msg.message ?? "unknown error"}`,
        );
      }
    };

    btn.onclick = () => { void submit(); };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); void submit(); }
    });
    // Pasting is the whole point, so select-all on focus makes replacing a
    // previous attempt one action rather than three.
    input.addEventListener("focus", () => input.select());
  }

  onClose(): void { this.contentEl.empty(); }
}



/** 0.219.6: a real view of duplicate note ids, replacing the wall-of-text
 *  notice that listed them inline.
 *
 *  Read-only on purpose (see docs/duplicate-ids-plan.md): it makes the
 *  INVISIBLE notes visible and lets the user open any of them, but changes
 *  nothing. Repair — re-minting the copies — comes next, once the report shows
 *  what the real cases look like.
 *
 *  Why this matters: TreeIndex keys notes by frontmatter `id`, so files sharing
 *  an id collapse into ONE row. Every file listed here that isn't the "shown"
 *  one is currently invisible in Stashpad while still existing on disk. */
export interface DuplicateIdGroup {
  id: string;
  files: { path: string; isShown: boolean }[];
}

/** 0.220.2: frontmatter fields that are Stashpad's own bookkeeping. They very
 *  often differ between a note and its copy — a conflict copy can sit under a
 *  different parent, and parentLink/children are DERIVED from parent, so they
 *  differ as a consequence rather than on their own merit. None of them is a
 *  reason to prefer one copy over the other, so they are shown separately and
 *  muted rather than mixed in with real content differences.
 *
 *  Deliberately NOT driven by RESERVED_FRONTMATTER: that list is "fields
 *  Stashpad manages", which mixes bookkeeping (parent, position) with genuine
 *  user state (attachments, due, pinned). The axis that matters here is "would
 *  this change which copy I keep", which is a different question. */
const DUPE_STRUCTURAL_FM = new Set([
  "id", "parent", "parentLink", "children", "position", "author", "contributors",
]);
/** Shown as CONTEXT (which copy is newer) rather than as a difference to weigh. */
const DUPE_TIMESTAMP_FM = new Set(["created", "modified"]);

/** Stable, readable rendering of a frontmatter value for comparison. */
function fmValueText(v: unknown): string {
  if (v === undefined) return "—";
  if (v === null) return "null";
  if (Array.isArray(v)) return v.length ? v.map((x) => String(x)).join(", ") : "(empty)";
  if (typeof v === "object") { try { return JSON.stringify(v); } catch { return String(v); } }
  return String(v);
}

export interface DuplicateIdsFolder { folder: string; groups: DuplicateIdGroup[] }

export interface DuplicateIdsModalOpts {
  /** Give every hidden copy across ALL listed folders a fresh id. */
  onRepair?: () => void | Promise<void>;
  /** 0.261.0: discard ONE copy — trash it, with undo on the folder's stack.
   *  Resolves true when the file is gone. */
  onDelete?: (path: string, folder: string) => Promise<boolean>;
  /** Re-scan the vault so the list reflects a deletion instead of listing a
   *  file that no longer exists. */
  rescan?: () => DuplicateIdsFolder[];
  /** 0.262.0: fold one copy into another, then discard the source. */
  onMerge?: (sourcePath: string, targetPath: string, folder: string) => Promise<boolean>;
}

/** How one copy compares to the note being shown. Computed for every row up
 *  front so the list answers "is this worth looking at" without a click. */
interface DupeVerdict {
  bodySame: boolean;
  /** Count of non-structural, non-timestamp frontmatter fields that differ. */
  fieldDiffs: number;
  hiddenNewer: boolean;
}

/** Turn a verdict into a short badge. Says what DIFFERS rather than
 *  "equal/different", because the actionable question is never "are these the
 *  same" but "is there anything in this copy I would lose". "Same content" is
 *  the safe-to-discard signal; anything else means read it first. */
function describeVerdict(v: DupeVerdict): { label: string; cls: string; title: string } {
  const newer = v.hiddenNewer ? " · newer" : "";
  if (v.bodySame && v.fieldDiffs === 0) {
    return {
      label: `same content${newer}`,
      cls: "is-same",
      title: "Body and meaningful frontmatter both match the shown note. Only Stashpad's own bookkeeping differs, so nothing is lost by discarding this copy.",
    };
  }
  if (!v.bodySame && v.fieldDiffs === 0) {
    return { label: `text differs${newer}`, cls: "is-diff", title: "The body text is not the same. Compare before discarding — this copy may hold an edit the shown note doesn't." };
  }
  if (v.bodySame) {
    return {
      label: `${v.fieldDiffs} field${v.fieldDiffs === 1 ? " differs" : "s differ"}${newer}`,
      cls: "is-fields",
      title: "Same body, but real note state differs (attachments, due date, colour, tags and the like). Compare before discarding.",
    };
  }
  return { label: `text + ${v.fieldDiffs} field${v.fieldDiffs === 1 ? "" : "s"}${newer}`, cls: "is-diff", title: "Both the body and real note state differ. Compare before discarding." };
}

/** 0.220.1: ONE modal for the whole vault, sectioned by folder.
 *
 *  Previously this opened per folder and chained with a "Skip (N more)" button,
 *  plus a separate notice naming the other folders — so a vault with duplicates
 *  in three places meant three dialogs and two places to read. Duplicates are a
 *  vault-level problem, so this is a vault-level view: one notification, one
 *  button, every folder in one list under its own heading. */
export class DuplicateIdsModal extends Modal {
  constructor(
    app: App,
    private folders: DuplicateIdsFolder[],
    private opts: DuplicateIdsModalOpts = {},
  ) { super(app); }

  private totals(): { ids: number; hidden: number } {
    let ids = 0, hidden = 0;
    for (const f of this.folders) {
      ids += f.groups.length;
      for (const g of f.groups) hidden += g.files.filter((x) => !x.isShown).length;
    }
    return { ids, hidden };
  }

  /** Scroll offset of the list, remembered across a trip into Compare. Without
   *  it, Back re-rendered from scratch and dumped you at the top — on a vault
   *  with a dozen groups that means finding your place again after every
   *  single comparison. */
  private listScrollTop = 0;

  /** The element that actually scrolls is `.stashpad-dupes-list` (it carries
   *  `max-height` + `overflow-y`), NOT contentEl — reading contentEl.scrollTop
   *  returns 0 forever and "restoring" it does nothing. */
  private rememberScroll(): void {
    const l = this.contentEl.querySelector<HTMLElement>(".stashpad-dupes-list");
    if (l) this.listScrollTop = l.scrollTop;
  }

  onOpen(): void {
    this.modalEl.addClass("stashpad-dupes-modal");
    this.titleEl.setText("Duplicate note ids");
    this.render();
  }

  /** Re-read the vault and repaint. Used after a deletion so the list can't
   *  offer actions on a file that is already in the trash. */
  private refresh(): void {
    if (this.opts.rescan) this.folders = this.opts.rescan();
    if (!this.folders.length) {
      const c = this.contentEl;
      c.empty();
      c.createEl("p", { text: "No duplicate ids left — every note in these folders now has an id of its own." });
      const row = c.createDiv({ cls: "stashpad-modal-btns" });
      row.createEl("button", { cls: "mod-cta", text: "Close" }).onclick = () => this.close();
      return;
    }
    this.render();
  }

  private render(): void {
    const c = this.contentEl;
    c.empty();
    const { ids, hidden } = this.totals();
    const where = this.folders.length === 1
      ? `“${this.folders[0].folder}”`
      : `${this.folders.length} folders`;

    // 0.365.0: a compact summary instead of three paragraphs before any content.
    // Stat chips answer "how bad is it" at a glance; the explanation that used
    // to sit above the list is still here, but folded into a details block so it
    // never blocks the actual work.
    const summary = c.createDiv({ cls: "stashpad-dupes-summary" });
    const stat = (n: number, one: string, many: string): void => {
      const s = summary.createDiv({ cls: "stashpad-dupes-stat" });
      s.createSpan({ cls: "stashpad-dupes-stat-n", text: String(n) });
      s.createSpan({ cls: "stashpad-dupes-stat-l", text: n === 1 ? one : many });
    };
    stat(ids, "duplicate id", "duplicate ids");
    stat(hidden, "hidden copy", "hidden copies");
    if (this.folders.length > 1) stat(this.folders.length, "folder", "folders");
    c.createEl("p", {
      cls: "stashpad-dupes-lead",
      text: `Each id below is shared by more than one note in ${where}. Only one copy per id can appear in the list; the rest exist on disk but stay hidden.`,
    });
    const help = c.createEl("details", { cls: "stashpad-dupes-help" });
    help.createEl("summary", { text: "How to decide what to keep" });
    help.createEl("p", { text: "Most duplicates are copies that kept their frontmatter — a sync conflict copy, a re-import, or a restored backup. Compare a hidden copy against the shown one before deciding: a conflict copy can hold edits the shown note doesn't." });
    help.createEl("p", { text: "“Shown in list” only means the copy the app happens to display — whichever loaded first — not the better or original one. A conflict copy can be the shown one, so trust the recommendation and the verdict on each row rather than which copy is shown." });

    const list = c.createDiv({ cls: "stashpad-dupes-list" });
    for (const { folder, groups } of this.folders) {
      const fHidden = groups.reduce((n, g) => n + g.files.filter((x) => !x.isShown).length, 0);
      const head = list.createDiv({ cls: "stashpad-dupes-folder" });
      head.createSpan({ cls: "stashpad-dupes-folder-name", text: folder });
      head.createSpan({
        cls: "stashpad-dupes-folder-meta",
        text: `${groups.length} id${groups.length === 1 ? "" : "s"} · ${fHidden} hidden`,
      });
      for (const g of groups) this.renderGroup(list, g, folder);
    }

    const row = c.createDiv({ cls: "stashpad-modal-btns" });
    row.createEl("button", { text: "Close" }).onclick = () => this.close();
    const repairable = this.folders.some((f) => f.groups.some((g) => g.id !== ROOT_ID));
    if (this.opts.onRepair && repairable) {
      const fix = row.createEl("button", { cls: "mod-cta", text: "Give hidden copies new ids" });
      fix.title = "Across every folder listed. Nothing is deleted — each hidden copy becomes its own visible note, and Undo reverses it.";
      fix.onclick = () => { const f = this.opts.onRepair!; this.close(); void f(); };
    }
    // Put the user back where they were (see rememberScroll). After the frame,
    // because the rows have to exist before there is anything to scroll.
    if (this.listScrollTop) {
      const target = this.listScrollTop;
      window.requestAnimationFrame(() => { list.scrollTop = target; });
    }
  }

  private renderGroup(list: HTMLElement, g: DuplicateIdGroup, folder: string): void {
    const box = list.createDiv({ cls: "stashpad-dupes-group" });
    const head = box.createDiv({ cls: "stashpad-dupes-group-head" });
    head.createEl("code", { text: g.id });
    head.createSpan({ cls: "stashpad-dupes-count", text: `${g.files.length} files` });
    const shown = g.files.find((f) => f.isShown);

    // 0.261.0: shown note first, then ordinary copies, then CONFLICT copies
    // last. A conflict copy is the most likely thing to discard, so it belongs
    // at the bottom of the group where the eye finishes rather than mixed in.
    // Stable within each band, so the underlying order still shows through.
    const ordered = [...g.files].sort((a, b) => {
      const rank = (f: { path: string; isShown: boolean }): number =>
        f.isShown ? 0 : isConflictCopy(f.path) ? 2 : 1;
      return rank(a) - rank(b);
    });

    // 0.272.4: which copy to KEEP is independent of which the app happens to
    // show. When exactly one side is a sync-conflict copy and the other isn't,
    // recommend by NAME — the clean copy is almost always the keeper, even when
    // the tree is displaying the conflict copy (as it can, and did in the report
    // that prompted this). Names on their own line so a long filename is legible.
    const conflicts = g.files.filter((f) => isConflictCopy(f.path));
    const cleans = g.files.filter((f) => !isConflictCopy(f.path));
    if (conflicts.length >= 1 && cleans.length >= 1) {
      const nameOf = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
      const keep = (cleans.find((f) => f.isShown) ?? cleans[0]);
      const rec = box.createDiv({ cls: "stashpad-dupes-rec" });
      rec.createDiv({ cls: "stashpad-dupes-rec-head", text: "Recommendation" });
      const keepLine = rec.createDiv({ cls: "stashpad-dupes-rec-line is-keep" });
      keepLine.createSpan({ cls: "stashpad-dupes-rec-verb", text: "Keep" });
      keepLine.createSpan({ cls: "stashpad-dupes-rec-file", text: nameOf(keep.path) });
      for (const cf of conflicts) {
        const dl = rec.createDiv({ cls: "stashpad-dupes-rec-line is-discard" });
        dl.createSpan({ cls: "stashpad-dupes-rec-verb", text: "Discard / merge" });
        dl.createSpan({ cls: "stashpad-dupes-rec-file", text: nameOf(cf.path) });
      }
      if (conflicts.some((f) => f.isShown)) {
        rec.createDiv({ cls: "stashpad-dupes-rec-note",
          text: "Heads up: the app is currently showing the CONFLICT copy — “visible” just means the one it displays, not the one to keep." });
      }
    }

    // 0.365.0: row layout rebuilt for scanning. The ONE fact that frames a row
    // (shown / hidden / conflict) is a status chip up front; the filename — the
    // only thing that tells the copies apart — is the prominent line, with the
    // folder demoted beneath it; the verdict sits with the name; and the actions
    // are a consistent icon+label cluster on the right (stacked below on
    // mobile). Same accessibility rules as before: emphasis by weight, semantic
    // text colour on a neutral surface, never a red fill with a red label.
    for (const f of ordered) {
      const conflict = isConflictCopy(f.path);
      const row = box.createDiv({ cls: "stashpad-dupes-row" + (f.isShown ? " is-shown" : "") });
      const main = row.createDiv({ cls: "stashpad-dupes-row-main" });

      // Two INDEPENDENT facts, two chips: shown/hidden is the row's place in the
      // list; conflict is a property of the FILE — a shown copy can itself be the
      // conflict copy (it happens), and collapsing the two into one chip hid it.
      const chips = main.createDiv({ cls: "stashpad-dupes-chips" });
      const chip = chips.createSpan({
        cls: "stashpad-dupes-status" + (f.isShown ? " is-shown" : " is-hidden"),
        text: f.isShown ? "Shown in list" : "Hidden copy",
      });
      chip.title = f.isShown
        ? "This is the copy Stashpad shows for this id — the one you see and edit in the list."
        : "This file is in your vault but never appears in the Stashpad list: another note claimed the same id, and only one can be displayed.";
      if (conflict) {
        const cc = chips.createSpan({ cls: "stashpad-dupes-status is-conflict", text: "Conflict copy" });
        cc.title = "The filename marks this as a sync conflict copy. Usually the one to discard — but read it first: it can hold the newer edit.";
      }

      const slash = f.path.lastIndexOf("/");
      const name = main.createDiv({ cls: "stashpad-dupes-name", text: f.path.slice(slash + 1) });
      name.title = f.path;
      if (slash > 0) main.createDiv({ cls: "stashpad-dupes-dir", text: f.path.slice(0, slash) });

      // Verdict per row, so the list answers "is this worth opening" without a
      // click. Async (it reads both files), filled in when it resolves.
      if (!f.isShown && shown) {
        const v = main.createSpan({ cls: "stashpad-dupes-verdict", text: "comparing…" });
        void this.verdictFor(shown.path, f.path).then((res) => {
          if (!res) { v.setText("compare failed"); return; }
          const { label, cls, title } = describeVerdict(res);
          v.setText(label);
          v.addClass(cls);
          v.title = title;
        });
      }

      const acts = row.createDiv({ cls: "stashpad-dupes-actions" });
      const act = (label: string, icon: string, glyph: string, extra = ""): HTMLButtonElement => {
        const b = acts.createEl("button", { cls: "stashpad-dupes-act" + (extra ? " " + extra : "") });
        setIconSafe(b.createSpan({ cls: "stashpad-dupes-act-icon" }), icon, glyph);
        b.createSpan({ text: label });
        return b;
      };
      act("Open", "file-text", "↗").onclick = () => { void this.app.workspace.openLinkText(f.path, "", true); };
      if (!f.isShown && shown) {
        const cmp = act("Compare", "git-compare", "⇄");
        cmp.title = `Diff this copy against ${shown.path}`;
        cmp.onclick = () => { this.rememberScroll(); void this.showDiff(shown.path, f.path); };
      }
      if (this.opts.onMerge && g.files.length > 1) {
        const mrg = act("Merge into…", "git-merge", "⤵");
        mrg.title = "Fold this copy's text and any fields the other copy is missing into that copy, then discard this one.";
        mrg.onclick = (e) => { this.pickMergeTarget(e, f.path, ordered, folder); };
      }
      if (this.opts.onDelete && g.files.length > 1) {
        // Destructive = red LABEL on the neutral surface (never a red fill with
        // a red label — that red-on-red block is the mistake this modal has
        // already fixed twice). Hover swaps fill and label together in CSS.
        const del = act("Discard", "trash", "✕", "is-danger");
        del.title = f.isShown
          ? "Move THIS note to trash. It is the copy currently shown in the list — check the others first. Undo reverses it."
          : "Move this hidden copy to trash. Undo reverses it.";
        del.onclick = () => { void this.confirmDelete(f.path, folder); };
      }
    }
  }

  /** Compare a copy against the shown note the same way the Compare view does,
   *  so the row badge and the detail view can never disagree. */
  private async verdictFor(shownPath: string, hiddenPath: string): Promise<DupeVerdict | null> {
    const fileOf = (p: string): TFile | null => {
      const f = this.app.vault.getAbstractFileByPath(p);
      return f instanceof TFile ? f : null;
    };
    const fa = fileOf(shownPath), fb = fileOf(hiddenPath);
    if (!fa || !fb) return null;
    try {
      // 0.640.0: the shared split (CRLF too), as mergeDuplicateCopy reads bodies.
      // Round 3: line endings normalised, as mergeDuplicateCopy compares.
      const strip = (raw: string): string => (frontmatterParts(raw)?.body ?? raw).replace(/\r\n/g, "\n").trim();
      const [a, b] = [strip(await this.app.vault.cachedRead(fa)), strip(await this.app.vault.cachedRead(fb))];
      const A = (this.app.metadataCache.getFileCache(fa)?.frontmatter ?? {}) as Record<string, unknown>;
      const B = (this.app.metadataCache.getFileCache(fb)?.frontmatter ?? {}) as Record<string, unknown>;
      let fieldDiffs = 0;
      for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) {
        if (DUPE_STRUCTURAL_FM.has(k) || DUPE_TIMESTAMP_FM.has(k)) continue;
        if (fmValueText(A[k]) !== fmValueText(B[k])) fieldDiffs++;
      }
      const t = (v: unknown): number => { const n = Date.parse(String(v ?? "")); return Number.isFinite(n) ? n : 0; };
      const ta = t(A.modified ?? A.created), tb = t(B.modified ?? B.created);
      return { bodySame: a === b, fieldDiffs, hiddenNewer: !!(ta && tb && tb > ta) };
    } catch { return null; }
  }

  /** Choose what to merge INTO.
   *
   *  Deliberately names the target rather than using "the note above / below".
   *  Rows are re-ordered (conflict copies sort last), so a positional rule
   *  would quietly mean something different depending on the sort — and with
   *  three copies "above" is genuinely ambiguous. With exactly one other copy
   *  there is no choice to make and it goes straight to the confirm; with more,
   *  you pick the target by name. */
  private pickMergeTarget(evt: MouseEvent, sourcePath: string, ordered: { path: string; isShown: boolean }[], folder: string): void {
    const others = ordered.filter((o) => o.path !== sourcePath);
    if (others.length === 0) return;
    if (others.length === 1) { void this.confirmMerge(sourcePath, others[0].path, folder); return; }
    const menu = new Menu();
    for (const o of others) {
      const name = o.path.slice(o.path.lastIndexOf("/") + 1).replace(/\.md$/, "");
      menu.addItem((it) => it
        .setTitle(o.isShown ? `${name}  (the one in the list)` : name)
        .setIcon(o.isShown ? "eye" : "file")
        .onClick(() => { void this.confirmMerge(sourcePath, o.path, folder); }));
    }
    menu.showAtMouseEvent(evt);
  }

  /** Confirm a merge, spelling out exactly what will move. The point of the
   *  modal is that these copies are hard to tell apart, so "merge" must not be
   *  a verb the user has to guess the meaning of. */
  private async confirmMerge(sourcePath: string, targetPath: string, folder: string): Promise<void> {
    const v = await this.verdictFor(targetPath, sourcePath);
    const srcName = sourcePath.slice(sourcePath.lastIndexOf("/") + 1).replace(/\.md$/, "");
    const tgtName = targetPath.slice(targetPath.lastIndexOf("/") + 1).replace(/\.md$/, "");

    // 0.272.4: the "nothing missing" line used to look only at the body and the
    // NON-structural field diff, so a copy that differed only in Stashpad's
    // structural frontmatter (parent / children / …) or timestamps read as
    // "nothing missing" — untrue. Detect the full frontmatter delta, and say
    // plainly that those fields differ and are NOT merged (the kept copy's win).
    const fmOf = (p: string): Record<string, unknown> => {
      const f = this.app.vault.getAbstractFileByPath(p);
      return f instanceof TFile ? ((this.app.metadataCache.getFileCache(f)?.frontmatter ?? {})) : {};
    };
    const A = fmOf(targetPath), B = fmOf(sourcePath);
    let structuralDelta = 0;
    for (const k of new Set([...Object.keys(A), ...Object.keys(B)])) {
      if (!DUPE_STRUCTURAL_FM.has(k) && !DUPE_TIMESTAMP_FM.has(k)) continue;
      if (fmValueText(A[k]) !== fmValueText(B[k])) structuralDelta++;
    }

    // 0.369.0: filenames are monospace and get their OWN lines under bold action
    // labels, so a long name wraps in its own row instead of shoving the prose
    // around. 0.715.0: the kept name is green, the discarded one red; the labels
    // above them still say which is which without the colour.
    // What the merge actually MOVES from the discarded copy into the kept one.
    // The names are shown in full up top, so the explanation below refers to them
    // as "the kept copy" / "the discarded copy" rather than repeating the names.
    const moves: string[] = [];
    if (v && !v.bodySame) moves.push("its body text, appended under a labelled separator");
    if (v && v.fieldDiffs > 0) moves.push("values for any fields the kept copy left blank (nothing already set is overwritten)");

    const lines: (string | ConfirmFileLine)[] = [];
    lines.push("**Keep** this copy:", { file: tgtName, fate: "keep" }, "");
    lines.push("**Discard** this copy — it moves to the trash:", { file: srcName, fate: "discard" }, "");
    if (moves.length) {
      lines.push(`First, the discarded copy folds into the kept copy: ${moves.join("; and ")}.`);
    } else if (structuralDelta > 0) {
      lines.push("The discarded copy matches the kept copy in body and content fields. Only Stashpad's own structural / timestamp fields differ, and those are NOT merged — the kept copy keeps its own — so the discarded copy is dropped as it is.");
    } else {
      lines.push("The discarded copy has nothing the kept copy is missing, so merging just discards it.");
    }
    lines.push("", "Undo restores both.");

    const ok = await new Promise<boolean>((resolve) => {
      new ConfirmModal(this.app, "Merge this copy?", lines,
        "Merge", (c) => resolve(c), "Cancel", true).open();
    });
    if (!ok) return;
    const done = await this.opts.onMerge!(sourcePath, targetPath, folder);
    if (done) { this.rememberScroll(); this.refresh(); }
  }

  /** Confirm, then discard. Deliberately a second step: the modal exists
   *  because these files are hard to tell apart, which is exactly when a
   *  one-click delete is the wrong shape. */
  private async confirmDelete(path: string, folder: string): Promise<void> {
    const name = path.slice(path.lastIndexOf("/") + 1);
    const ok = await new Promise<boolean>((resolve) => {
      new ConfirmModal(
        this.app,
        "Discard this copy?",
        `Discarding:  ${name}\n\nIt goes to the trash. The other copies of this id are untouched, and Undo in the list reverses it.`,
        "Discard",
        (confirmed) => resolve(confirmed),
        "Keep it",
        true,   // focus Cancel — this one deletes a file
      ).open();
    });
    if (!ok) return;
    const done = await this.opts.onDelete!(path, folder);
    if (done) {
      this.rememberScroll();
      this.refresh();
    }
  }

  /** 0.220.2: compare FRONTMATTER too, not just the body.
   *
   *  The body diff alone can say "identical" while the two copies differ in
   *  ways that decide which one you keep — most importantly `attachments`,
   *  where one copy references a file the other doesn't. Also due dates,
   *  completion, colour, tags and assignees: all real user state.
   *
   *  Split three ways rather than dumped as one list, because they answer
   *  different questions: what CONTENT differs, what is merely Stashpad's
   *  bookkeeping (parent / parentLink / children — often different and rarely
   *  a reason to prefer a copy), and which copy is NEWER. */
  private renderFrontmatterDiff(c: HTMLElement, shownPath: string, hiddenPath: string): void {
    const fmOf = (p: string): Record<string, unknown> => {
      const f = this.app.vault.getAbstractFileByPath(p);
      if (!(f instanceof TFile)) return {};
      return (this.app.metadataCache.getFileCache(f)?.frontmatter ?? {});
    };
    const A = fmOf(shownPath), B = fmOf(hiddenPath);
    const keys = [...new Set([...Object.keys(A), ...Object.keys(B)])].sort();
    const content: string[][] = [];
    const structural: string[][] = [];
    for (const k of keys) {
      const va = fmValueText(A[k]), vb = fmValueText(B[k]);
      if (va === vb) continue;
      if (DUPE_TIMESTAMP_FM.has(k)) continue;             // reported as context below
      (DUPE_STRUCTURAL_FM.has(k) ? structural : content).push([k, va, vb]);
    }

    const wrap = c.createDiv({ cls: "stashpad-dupes-fm" });
    // 0.272.4: render the ACTUAL diff inside each value, not just the two values
    // side by side — the shown cell keeps what is unique to it (red) and the
    // hidden cell keeps what is unique to it (green), with the common parts
    // plain. On a home note whose `children` list holds hundreds of entries the
    // one differing item is otherwise impossible to spot. Each cell wraps and
    // scrolls within its own height cap (see CSS) so one giant field does not
    // dominate the table.
    const fillDiff = (cell: HTMLElement, va: string, vb: string, side: "a" | "b"): void => {
      for (const part of splitWordDiff(va, vb)) {
        if (part.t === "eq") { cell.createSpan({ text: part.s }); continue; }
        if (side === "a" && part.t === "del") cell.createSpan({ cls: "stashpad-diff-del", text: part.s });
        if (side === "b" && part.t === "ins") cell.createSpan({ cls: "stashpad-diff-ins", text: part.s });
      }
    };
    const table = (host: HTMLElement, rows: string[][]): void => {
      for (const [k, va, vb] of rows) {
        const row = host.createDiv({ cls: "stashpad-dupes-fm-row" });
        row.createSpan({ cls: "stashpad-dupes-fm-key", text: k });
        fillDiff(row.createSpan({ cls: "stashpad-dupes-fm-a" }), va, vb, "a");
        fillDiff(row.createSpan({ cls: "stashpad-dupes-fm-b" }), va, vb, "b");
      }
    };
    if (content.length) {
      wrap.createDiv({ cls: "stashpad-dupes-fm-head", text: "Frontmatter differences worth checking" });
      const head = wrap.createDiv({ cls: "stashpad-dupes-fm-row is-head" });
      head.createSpan({ cls: "stashpad-dupes-fm-key", text: "field" });
      head.createSpan({ cls: "stashpad-dupes-fm-a", text: "shown" });
      head.createSpan({ cls: "stashpad-dupes-fm-b", text: "hidden" });
      table(wrap, content);
      if (content.some(([k]) => k === "attachments")) {
        wrap.createDiv({ cls: "stashpad-dupes-fm-note",
          text: "These notes reference different attachments — check the files before discarding either copy." });
      }
    } else {
      wrap.createDiv({ cls: "stashpad-dupes-fm-note", text: "No meaningful frontmatter differences (attachments, due, colour, tags and the like all match)." });
    }

    // Timestamps as context: which copy is newer, phrased plainly.
    const t = (v: unknown): number => { const n = Date.parse(String(v ?? "")); return Number.isFinite(n) ? n : 0; };
    const ma = t(A.modified ?? A.created), mb = t(B.modified ?? B.created);
    if (ma && mb && ma !== mb) {
      wrap.createDiv({ cls: "stashpad-dupes-fm-note",
        text: mb > ma ? "The HIDDEN copy was modified more recently." : "The SHOWN note was modified more recently." });
    }

    if (structural.length) {
      // 0.272.4: expanded by default — the user is here to compare, so the
      // frontmatter should be open, not one more click away. Still a <details>
      // so a home note's enormous children list can be folded away once seen.
      const det = wrap.createEl("details", { cls: "stashpad-dupes-fm-structural" });
      det.setAttr("open", "");
      det.createEl("summary", { text: `${structural.length} structural field${structural.length === 1 ? " differs" : "s differ"} (Stashpad bookkeeping — usually not a reason to prefer a copy)` });
      table(det, structural);
    }
  }

  /** Word diff of a hidden copy against the shown note, reusing the split
   *  modal's differ. Read-only — this is for DECIDING, not merging: a sync
   *  conflict copy often differs by a sentence, and that is the thing you need
   *  to see before choosing what to keep. */
  private async showDiff(shownPath: string, hiddenPath: string): Promise<void> {
    const read = async (p: string): Promise<string> => {
      const f = this.app.vault.getAbstractFileByPath(p);
      if (!(f instanceof TFile)) return "";
      const raw = await this.app.vault.cachedRead(f);
      return (frontmatterParts(raw)?.body ?? raw).replace(/\r\n/g, "\n").trim();   // body only; frontmatter differs by design (0.640.0: CRLF too)
    };
    const [a, b] = [await read(shownPath), await read(hiddenPath)];
    const c = this.contentEl;
    c.empty();
    // 0.365.0: a real compare header — the two copies as labelled cards (which
    // is which is the whole question) plus the colour legend up front, and a
    // footer that stays reachable on mobile.
    const nameOf = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
    const dirOf = (p: string): string => { const i = p.lastIndexOf("/"); return i > 0 ? p.slice(0, i) : ""; };
    const head = c.createDiv({ cls: "stashpad-dupes-cmp-head" });
    const card = (cls: string, label: string, p: string): void => {
      const k = head.createDiv({ cls: "stashpad-dupes-cmp-card " + cls });
      // Same two-chip rule as the list rows: place-in-list + (independently) conflict.
      const chips = k.createDiv({ cls: "stashpad-dupes-chips" });
      chips.createSpan({ cls: "stashpad-dupes-status " + cls, text: label });
      if (isConflictCopy(p)) chips.createSpan({ cls: "stashpad-dupes-status is-conflict", text: "Conflict copy" });
      const n = k.createDiv({ cls: "stashpad-dupes-name", text: nameOf(p) });
      n.title = p;
      const d = dirOf(p);
      if (d) k.createDiv({ cls: "stashpad-dupes-dir", text: d });
    };
    card("is-shown", "Shown in list", shownPath);
    card("is-hidden", "Hidden copy", hiddenPath);
    const legend = c.createDiv({ cls: "stashpad-dupes-legend" });
    legend.createSpan({ cls: "stashpad-diff-del", text: "only in the shown copy" });
    legend.createSpan({ cls: "stashpad-diff-ins", text: "only in the hidden copy" });
    this.renderFrontmatterDiff(c, shownPath, hiddenPath);
    c.createDiv({ cls: "stashpad-dupes-fm-head", text: "Body" });
    if (a === b) {
      c.createEl("p", { cls: "stashpad-dupes-identical", text: "The bodies are identical — any difference between these two is in the frontmatter above." });
    } else {
      const pane = c.createDiv({ cls: "stashpad-dupes-diff" });
      for (const part of splitWordDiff(a, b)) {
        pane.createSpan({ cls: part.t === "eq" ? "stashpad-diff-eq" : part.t === "ins" ? "stashpad-diff-ins" : "stashpad-diff-del", text: part.s });
      }
    }
    const row = c.createDiv({ cls: "stashpad-modal-btns stashpad-dupes-footer" });
    row.createEl("button", { text: "← Back to list" }).onclick = () => this.render();
    row.createEl("button", { text: "Open hidden copy" }).onclick = () => { void this.app.workspace.openLinkText(hiddenPath, "", true); };
  }

  onClose(): void { this.contentEl.empty(); }
}

/** 0.272.0: "Reveal in large text" — show a note's text big enough to hand your
 *  screen to someone across a table. Plain, high-contrast, scrollable, with
 *  +/- to scale (remembered in localStorage). Tap anywhere, Esc, or the close
 *  button dismisses. Deliberately NOT a markdown render: the point is legibility
 *  at a distance, so it shows the note's text large and unstyled. */
export class LargeTextModal extends Modal {
  private static readonly SIZE_KEY = "stashpad:large-text-size";
  private size: number;
  constructor(app: App, private noteTitle: string, private bodyText: string) {
    super(app);
    let s = 48;
    try { const v = Number(localStorage.getItem(LargeTextModal.SIZE_KEY)); if (Number.isFinite(v) && v >= 20 && v <= 160) s = v; } catch { /* default */ }
    this.size = s;
  }

  onOpen(): void {
    this.modalEl?.addClass("stashpad-largetext-modal");
    this.contentEl.empty();
    this.titleEl?.setText("");

    // 0.272.4: reading area first, controls at the BOTTOM-MIDDLE — reachable by
    // thumb on a phone and out of the way of the text on desktop.
    const scroll = this.contentEl.createDiv({ cls: "stashpad-largetext-scroll" });
    // Tapping the reading area (not the buttons) dismisses — the common "I'm
    // done showing it" gesture.
    scroll.onclick = () => this.close();
    if (this.noteTitle.trim()) {
      scroll.createDiv({ cls: "stashpad-largetext-title", text: this.noteTitle.trim() });
    }
    const body = this.bodyText.trim();
    this.textEl = scroll.createDiv({ cls: "stashpad-largetext-body", text: body || "(empty note)" });
    this.applySize();

    const bar = this.contentEl.createDiv({ cls: "stashpad-largetext-bar" });
    const mk = (icon: string, label: string, fn: () => void): void => {
      const b = bar.createEl("button", { cls: "stashpad-largetext-btn" });
      setIcon(b, icon); b.setAttr("aria-label", label); b.title = label;
      b.onclick = (e) => { e.stopPropagation(); fn(); };
    };
    mk("minus", "Smaller", () => this.bump(-6));
    mk("plus", "Larger", () => this.bump(6));
    mk("x", "Close", () => this.close());
  }

  private textEl: HTMLElement | null = null;
  private bump(delta: number): void {
    this.size = Math.max(20, Math.min(160, this.size + delta));
    try { localStorage.setItem(LargeTextModal.SIZE_KEY, String(this.size)); } catch { /* non-fatal */ }
    this.applySize();
  }
  private applySize(): void {
    if (this.textEl) this.textEl.style.fontSize = `${this.size}px`;
  }

  onClose(): void { this.contentEl.empty(); }
}

/** 0.438.0 (/dump): a folder-wide grid of every attachment across a Stashpad
 *  folder's notes — a Basecamp "all docs & files" view. Generic over the item so
 *  the caller can carry its own source node; the modal only needs path/file/title
 *  and hands the picked item back. */
export interface AttachmentGridItem { path: string; file: TFile | null; title: string; hidden?: boolean } // hidden: a covered note's, not shown or named
export class AttachmentsGridModal<T extends AttachmentGridItem> extends Modal {
  constructor(app: App, private items: T[], private onPick: (item: T) => void) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("stashpad-attgrid-modal");
    this.titleEl.setText(`Attachments · ${this.items.length}`);
    const grid = this.contentEl.createDiv({ cls: "stashpad-attgrid" });
    for (const it of this.items) {
      const card = grid.createDiv({ cls: "stashpad-attgrid-card" });
      if (!it.file && !it.hidden) card.addClass("is-missing");
      const ext = (it.path.split(".").pop() ?? "").toLowerCase();
      const thumb = card.createDiv({ cls: "stashpad-attgrid-thumb" });
      if (it.hidden) setIcon(thumb.createDiv({ cls: "stashpad-attgrid-badge" }), "eye-off");
      else if (it.file && isImageExt(ext)) {
        const img = thumb.createEl("img", { cls: "stashpad-attgrid-img" });
        img.src = this.app.vault.getResourcePath(it.file);
        img.alt = it.path;
      } else {
        const kind = fileKindFor(ext);
        const badge = thumb.createDiv({ cls: "stashpad-attgrid-badge" });
        badge.style.setProperty("--stashpad-file-color", kind.color);
        setIcon(badge, kind.icon);
        badge.createSpan({ cls: "stashpad-attgrid-ext", text: (ext || "?").toUpperCase() });
      }
      const name = it.hidden ? "Hidden file" : it.path.split("/").pop() ?? it.path;
      card.createDiv({ cls: "stashpad-attgrid-name", text: name, attr: { title: name } });
      card.createDiv({ cls: "stashpad-attgrid-src", text: it.title, attr: { title: `In: ${it.title}` } });
      card.onclick = (): void => { this.close(); this.onPick(it); };
    }
  }
  onClose(): void { this.contentEl.empty(); }
}

/** 0.461.0: a tiny single-field prompt for a pin's nickname (pinAlias). Enter or
 *  Save commits, Escape/Cancel dismisses, an empty commit clears the nickname.
 *  Lives here (not in a view) so both pinned surfaces — the folder panel and the
 *  Pinned panel — can share it without a circular import. */
export class PinAliasModal extends Modal {
  constructor(app: App, private noteTitle: string, private initial: string, private onSave: (value: string) => void) {
    super(app);
  }
  onOpen(): void {
    const { contentEl, titleEl } = this;
    titleEl.setText("Pin nickname");
    contentEl.createEl("p", {
      cls: "stashpad-pinalias-note",
      text: `Shown in the sidebar instead of “${this.noteTitle}”. Leave blank to clear.`,
    });
    const input = contentEl.createEl("input", { cls: "stashpad-pinalias-input", type: "text" });
    input.value = this.initial;
    input.placeholder = this.noteTitle;
    const commit = (): void => { this.onSave(input.value); this.close(); };
    input.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); commit(); }
      else if (e.key === "Escape") { e.preventDefault(); this.close(); }
    });
    const row = contentEl.createDiv({ cls: "stashpad-pinalias-actions" });
    const cancel = row.createEl("button", { text: "Cancel" });
    cancel.onclick = () => this.close();
    const save = row.createEl("button", { cls: "mod-cta", text: "Save" });
    save.onclick = () => commit();
    window.setTimeout(() => { input.focus(); input.select(); }, 0);
  }
  onClose(): void { this.contentEl.empty(); }
}

/** 0.474.0 (branch): preview one "slice" of a note body — a code block, table or
 *  callout — surfaced from the body-slice rail as though it were its own object.
 *  Renders a CLONE of the already-rendered block (so tables/callouts look exactly
 *  as they do in the note) and offers a one-click copy of its text. */
export class BodySliceModal extends Modal {
  constructor(
    app: App,
    private plugin: StashpadPlugin,
    private sliceTitle: string,
    private buildInto: (host: HTMLElement) => void,
    private copyText: string | null,
  ) { super(app); }

  onOpen(): void {
    this.modalEl.addClass("stashpad-slice-modal");
    this.titleEl.setText(this.sliceTitle);
    const host = this.contentEl.createDiv({ cls: "stashpad-slice-body markdown-rendered" });
    // 0.503.0: line wrapping, default on (setting-backed). `is-wrapped` switches
    // the preview's <pre> from horizontal scroll to wrapping (see styles.css).
    const applyWrap = (on: boolean): void => host.toggleClass("is-wrapped", on);
    applyWrap(getSettings().bodySlicePreviewWrap);
    this.buildInto(host);

    // 0.503.0: one action bar, left-aligned (styles.css). Copy on the left; the
    // Wrap toggle next to it. The bar is shown even without copyText so the wrap
    // control is always available for code previews.
    const bar = this.contentEl.createDiv({ cls: "stashpad-slice-actions" });
    if (this.copyText != null && this.copyText.trim().length > 0) {
      const btn = bar.createEl("button", { cls: "mod-cta", text: "Copy" });
      btn.onclick = async (): Promise<void> => {
        try {
          await navigator.clipboard.writeText(this.copyText!);
          btn.setText("Copied ✓");
          window.setTimeout(() => btn.setText("Copy"), 1200);
        } catch { notify("Couldn't copy."); }
      };
    }
    const wrapBtn = bar.createEl("button", { cls: "stashpad-slice-wrap-toggle", text: "Wrap" });
    const syncWrapBtn = (on: boolean): void => {
      wrapBtn.toggleClass("is-active", on);
      wrapBtn.setAttr("aria-pressed", on ? "true" : "false");
      wrapBtn.setAttr("aria-label", on ? "Line wrapping on — click to turn off" : "Line wrapping off — click to turn on");
    };
    syncWrapBtn(getSettings().bodySlicePreviewWrap);
    wrapBtn.onclick = async (): Promise<void> => {
      const on = !getSettings().bodySlicePreviewWrap;
      this.plugin.settings.bodySlicePreviewWrap = on;
      applyWrap(on);
      syncWrapBtn(on);
      await this.plugin.saveSettings();
    };
  }

  onClose(): void { this.contentEl.empty(); }
}

/** 0.617.0: secure folders, "Show recovery key" (Settings → the folder). Step 3
 *  grows this into the full recovery-key screen (design §5).
 *
 *  `load` finds the key in this device's keychain and checks it still opens the
 *  folder (slow: one Argon2id run), so the modal opens at once and fills in.
 *  The key starts hidden (user decision Q2-A, 2026-11-22: it can be on a shared
 *  or recorded screen); Copy works without revealing it. The key is never put
 *  in a notice, the log or settings: only the user's own Copy puts it anywhere. */
/** 0.618.0: how the §5 screen ended.
 *  - "saved": pasted back and matched;
 *  - "later": Remind me later, or closed (Esc, ✕) while Skip was allowed;
 *  - "skipped": typed the skip phrase;
 *  - "closed-unsaved": closed while the key is NOT in this device's keychain
 *    (no Skip and no Remind me later then, step-3 Q3-A): the caller asks
 *    whether to remove the folder or go back to the key. */
export type RecoveryKeyChoice = "saved" | "later" | "skipped" | "closed-unsaved";

/** 0.618.0: turns the Show window into the §5 "save your recovery key" screen. */
export interface RecoveryKeyAsk {
  /** False when the key couldn't be saved in this device's keychain: the key
   *  then exists only on this screen, so Skip and Remind me later are hidden. */
  canSkip: boolean;
  /** Called once, after the window has closed. */
  onChoice: (choice: RecoveryKeyChoice) => void;
  /** 0.635.0: the key was just made by Replace key: the window says it's the
   *  folder's NEW recovery key and that the old one doesn't open it. */
  newKey?: boolean;
  /** 0.639.0: the folder had no recovery key before this one (a converted
   *  folder: "Make a recovery key…", or Replace key on one): no "old one" to
   *  replace, and its password opens it too. */
  firstKey?: boolean;
}

/** The type-to-confirm window behind Skip (design §5). Shared by the §5 screen
 *  and Encryption settings' "Stop reminding…", so neither can skip the warnings.
 *  The phrase was decided with the user (step-3 Q2-A). */
export function openSkipRecoveryKeyConfirm(app: App, folderName: string, onConfirm: () => void | Promise<void>, opts: { withPassword?: boolean } = {}): void {
  new TypeToConfirmModal(app, {
    title: `Skip saving the recovery key for “${folderName}”?`,
    body: "Only skip if you accept that this folder could become impossible to open:",
    bullets: [
      "This device's keychain can be erased without warning: an operating system reset, a reinstall, a new device, an IT change, or a bug in an update (Stashpad's or Obsidian's).",
      // 0.639.0 (blind review round 3): a folder that also has a password.
      opts.withPassword
        ? "Without the recovery key, only your password opens this folder: if you forget it, nobody can open the folder, not even Stashpad's developer."
        : "Without the recovery key, nobody can open this folder, not even Stashpad's developer.",
      "A saved key doesn't protect against damaged files. Encrypted files are less forgiving than plain text: one damaged byte makes that whole note unreadable. Only backups protect against that.",
      "After you skip, Stashpad stops reminding you. On a device that still has the key, the folder's encryption settings can show it again.",
    ],
    phrase: "no recovery key",
    confirmText: "Skip",
    onConfirm,
  }).open();
}

export class RecoveryKeyModal extends Modal {
  /** 0.618.0: set once the §5 screen has an answer, so onClose reports it once. */
  private choice: RecoveryKeyChoice | null = null;
  /** `show.withPassword` (0.639.0): the folder also opens with a password of
   *  the person's own, so the key isn't "the only way" in (the generic text
   *  below said so for every folder). */
  constructor(app: App, private folderName: string, private load: () => Promise<string | null>, private ask?: RecoveryKeyAsk, private show: { withPassword?: boolean } = {}) { super(app); }

  onOpen(): void {
    this.modalEl.addClass("stashpad-recovery-key-modal");
    this.titleEl.setText(this.ask?.newKey ? `Save the new recovery key for “${this.folderName}”`
      : this.ask ? `Save the recovery key for “${this.folderName}”` : `Recovery key for “${this.folderName}”`);
    const status = this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: "Looking for the recovery key on this device…" });
    void this.load().then(
      (key) => { if (this.contentEl.isConnected) this.render(status, key); },
      () => { status.setText("Couldn't read this device's keychain."); this.closeRow(); },
    );
  }

  /** 0.639.0: "Show recovery key" (no §5 choices) gets a Close button: in
   *  the separate settings window only Escape or a click outside closed it.
   *  `row`: the footer to add it to (else a new one). */
  private closeRow(row?: HTMLElement): void {
    if (this.ask) return;
    const r = row ?? this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    r.createEl("button", { text: "Close" }).onclick = () => this.close();
  }

  private render(status: HTMLElement, key: string | null): void {
    if (!key) {
      // 0.639.0 (review round 14): "where it was made": a converted folder's
      // key comes from "Make a recovery key…", a replaced one from Replace key.
      status.setText("This device doesn't have the recovery key saved. It's on the device where it was made, or in your password manager.");
      this.closeRow();
      return;
    }
    const first = !!this.ask?.firstKey;
    status.setText(first && this.ask?.newKey
      ? "This is the folder's first recovery key: it opens the folder's new key if you forget your new password. Save it in your password manager, apart from your password."
      : first
      ? "This is the folder's recovery key: it opens the folder if you forget your password, which keeps working too. Save it in your password manager, apart from your password."
      : this.ask?.newKey && this.show.withPassword
      ? "This is the folder's new recovery key: the old one doesn't open its new key. Save it in your password manager in place of the old one, apart from your password. It opens the folder if you forget your password."
      : this.ask?.newKey
      ? "This is the folder's new recovery key: the old one doesn't open its new key. Save it in your password manager in place of the old one. It's the only way to open this folder on another device or after a reset."
      : this.show.withPassword
      ? "Save this in your password manager, apart from your password. It opens this folder if you forget your password, on any device."
      : "Save this in your password manager. It's the only way to open this folder on another device or after a reset.");
    const masked = key.replace(/[^-]/g, "•");
    // 0.617.1: no aria-label on the key. On a plain div it's either ignored or,
    // where honoured, read INSTEAD of the text, so a screen reader would say
    // "Recovery key" rather than the characters once revealed. While hidden the
    // dots are hidden from screen readers (they'd be read as "bullet" 32
    // times). The button's visible text ("Reveal key" / "Hide key") is its
    // label and says the state; no aria-pressed on top, because a toggle whose
    // label also changes reads as a contradiction ("Hide key, pressed").
    const keyEl = this.contentEl.createDiv({ cls: "stashpad-recovery-key", text: masked });
    keyEl.setAttr("aria-hidden", "true");
    const row = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    let shown = false;
    const reveal = row.createEl("button", { text: "Reveal key" });
    reveal.onclick = () => {
      shown = !shown;
      keyEl.setText(shown ? key : masked);
      if (shown) keyEl.removeAttribute("aria-hidden"); else keyEl.setAttr("aria-hidden", "true");
      reveal.setText(shown ? "Hide key" : "Reveal key");
    };
    row.createEl("button", { cls: "mod-cta", text: "Copy" }).onclick = () => {
      if (!navigator.clipboard) { notify("Couldn't access the clipboard."); return; }
      void navigator.clipboard.writeText(key).then(
        () => notify("Recovery key copied."),
        () => notify("Couldn't access the clipboard."),
      );
    };
    this.closeRow(row);
    if (this.ask) this.renderAsk(key);
  }

  /** 0.618.0: the §5 choices under the key. "I saved it" opens a paste-back
   *  field: a match proves the saved copy has no typo. The field is a password
   *  input with autocomplete off, its value never logged, traced or stored;
   *  the clipboard is never read (pasting from the copy just made proves
   *  little, which the wording owns: "from where you saved it"). */
  private renderAsk(key: string): void {
    const ask = this.ask!;
    if (!ask.canSkip) {
      this.contentEl.createEl("p", { cls: "stashpad-export-desc stashpad-recovery-warn",
        text: "Stashpad couldn't save this key in this device's keychain, so this screen is the only place it exists. Save it now: you'll need it to open the folder." });
    }
    const choices = this.contentEl.createDiv({ cls: "stashpad-export-footer stashpad-recovery-choices" });
    const check = this.contentEl.createDiv({ cls: "stashpad-recovery-check" });
    check.hide();
    const saved = choices.createEl("button", { text: "I saved it" });
    if (ask.canSkip) {
      choices.createEl("button", { text: "Remind me later" }).onclick = () => { this.choice = "later"; this.close(); };
      const skip = choices.createEl("button", { cls: "mod-warning", text: "Skip" });
      skip.onclick = () => openSkipRecoveryKeyConfirm(this.app, this.folderName, () => { this.choice = "skipped"; this.close(); }, { withPassword: !!ask.firstKey || !!this.show.withPassword });
    }

    check.createEl("label", { cls: "stashpad-export-desc", text: "Paste the key from where you saved it:", attr: { for: "stashpad-recovery-paste" } });
    const input = check.createEl("input", { type: "password", cls: "stashpad-export-name stashpad-encryption-field" });
    input.id = "stashpad-recovery-paste";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.setAttr("autocapitalize", "off");
    input.placeholder = "Recovery key";
    const msg = check.createEl("p", { cls: "stashpad-export-desc", attr: { role: "status", "aria-live": "polite" } });
    const go = check.createEl("button", { cls: "mod-cta", text: "Check" });
    const run = (): void => {
      const v = pasteBackVerdict(input.value, key);
      if (v === "match") { input.value = ""; this.choice = "saved"; this.close(); return; }
      msg.setText(v === "empty" ? "Paste the key first."
        : v === "other" ? "That's a recovery key, but not this folder's. Check that you saved the right one."
        : "That isn't this key: a character is wrong or missing. Copy it again and replace the saved copy.");
    };
    go.onclick = run;
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); run(); } });
    saved.onclick = () => { check.show(); input.focus(); };
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.ask) return;
    const choice = this.choice ?? (this.ask.canSkip ? "later" : "closed-unsaved");
    this.choice = choice;
    const ask = this.ask;
    this.ask = undefined;       // report once, even if close runs twice
    ask.onChoice(choice);
  }
}
