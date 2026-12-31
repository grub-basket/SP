import { Modal, Notice, Platform, TFile, setIcon, type App } from "obsidian";
import { DESKTOP_TOAST_LIMITS, MOBILE_TOAST_LIMITS, shortenForToast, type ToastLimits } from "./notification-text";
import { ROOT_ID, type StashpadId } from "./types";
import { stripFsDetail } from "./fs-error-words";

/** Visual severity. Drives the toast's color + the history panel's
 *  icon. "success" reads green, "warning" reads orange, "error" reads
 *  red; "info" is the neutral default. */
export type NotificationKind = "info" | "success" | "warning" | "error";

/** Render a message's inline markup into `host`: inline-code via backticks and
 *  **bold** via double asterisks. `path/to/file.md` renders monospace + tinted;
 *  **name** renders bold. 0.210.5 added bold so note and vault NAMES can stand
 *  out instead of being wrapped in quotes, which is hard to scan when a message
 *  names several of them. 0.212.0 lifted it out of the toast builder so modals
 *  (the cross-vault confirms) can use the same renderer — the wording sweep
 *  needs bold in both surfaces, and two tokenizers would drift.
 *
 *  Everything goes through textContent / createTextNode — the message is never
 *  assigned to innerHTML, so a note title containing markup is inert. An
 *  unmatched marker just renders literally, which is the right failure.
 *
 *  Elements are created in the HOST's ownerDocument, so this is safe in a
 *  popout window (the documented cross-document trap). */
export function renderInlineMarkup(host: HTMLElement, message: string): void {
  const doc = host.ownerDocument;
  const parts = message.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/);
  for (const part of parts) {
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
      const code = doc.createElement("code");
      code.textContent = part.slice(1, -1);
      host.appendChild(code);
    } else if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
      const strong = doc.createElement("strong");
      strong.textContent = part.slice(2, -2);
      host.appendChild(strong);
    } else if (part.length > 0) {
      host.appendChild(doc.createTextNode(part));
    }
  }
}

/** 0.212.0: wrap `renderInlineMarkup` output in a DocumentFragment, for the
 *  places that use Obsidian's plain `Notice` rather than the notification
 *  service. `new Notice(string)` renders verbatim, so a message carrying the
 *  **bold** markers used everywhere else would show literal asterisks. */
export function boldFragment(message: string): DocumentFragment {
  // 0.575.1: createFragment(), NOT activeDocument — Notice/setDesc check
  // `instanceof DocumentFragment` against the MAIN window's constructor, so a
  // fragment made in a focused pop-out's document showed "[object DocumentFragment]".
  const frag = createFragment();
  const span = activeDocument.createElement("span");
  renderInlineMarkup(span, message);
  frag.appendChild(span);
  return frag;
}

/** What kind of operation produced this notification. Used by:
 *  - The history panel for filtering.
 *  - The per-category mute settings (e.g. "stop telling me when I delete").
 *  - Multiplayer activity filters (delete/move on someone else's note
 *    surfaces in the cross-author filter).
 *
 *  Add categories as new notification sites come online. The "system"
 *  category is the catch-all for plumbing notifications (backfill,
 *  integrity sweep, error messages) that don't map to user-action
 *  verbs. */
export type NotificationCategory =
  | "create" | "edit" | "delete" | "move"
  | "merge" | "split" | "clone"
  | "complete" | "uncomplete"
  | "export" | "import"
  | "attachment"
  | "color" | "reorder"
  | "multiplayer"
  | "reminder"
  | "team"
  | "link"
  | "system";

/** Human-readable labels for each category, used by the settings UI
 *  + the history modal's filter dropdown. Keep terse — there are a
 *  lot of categories. */
export const CATEGORY_LABELS: Record<NotificationCategory, { label: string; desc: string }> = {
  create:      { label: "Create",        desc: "Confirmations after a new note is created." },
  edit:        { label: "Edit",          desc: "Edit-related toasts (currently rare)." },
  delete:      { label: "Delete",        desc: "Confirmations after deleting one or more notes." },
  move:        { label: "Move",          desc: "After reparenting or moving notes between folders." },
  merge:       { label: "Merge",         desc: "After combining multiple notes into one." },
  split:       { label: "Split",         desc: "After splitting a note in two." },
  clone:       { label: "Clone",         desc: "After duplicating notes or subtrees." },
  complete:    { label: "Complete",      desc: "When a note is marked complete." },
  uncomplete:  { label: "Uncomplete",    desc: "When a note's complete mark is removed." },
  export:      { label: "Export",        desc: ".stash exports — success + the action buttons." },
  import:      { label: "Import",        desc: ".stash imports (both manual and the drop-folder auto-import)." },
  attachment:  { label: "Attachment",    desc: "Attachment add / remove notifications." },
  color:       { label: "Color",         desc: "Per-note color changes." },
  reorder:     { label: "Reorder",       desc: "Drag-reorder and keyboard moveUp/Down/Top/Bottom." },
  multiplayer: { label: "Multiplayer",   desc: "Cross-author activity (someone else touched your notes or vice versa)." },
  reminder:    { label: "Reminder",      desc: "Task due-date reminders — surfaced when a task comes due (fired at launch / periodically)." },
  team:        { label: "Team activity",  desc: "When a teammate creates a note in a Stashpad folder you follow." },
  link:        { label: "Links",         desc: "Receipts for `obsidian://stashpad` deep links — which note a clicked link opened, and where. Mute this if you'd rather links open quietly." },
  system:      { label: "System",        desc: "Plumbing toasts: backfill progress, integrity warnings, errors not tied to a verb." },
};

/** Button rendered inside the toast. The toast auto-dismisses on click
 *  unless the action sets `keepOpen: true` — useful for actions that
 *  open another tab/window and want the toast around as a back-link. */
export interface NotificationAction {
  label: string;
  /** Invoked on click. May be async; the toast doesn't wait on it. */
  onClick: () => void | Promise<void>;
  /** When true, clicking the action button doesn't dismiss the toast.
   *  Default false (most actions navigate away, dismissing is fine). */
  keepOpen?: boolean;
}

/** 0.569.0: where a notification takes the user — a Stashpad folder, and
 *  optionally a note in it. Plain data (no closure), so it survives into the
 *  persisted history and the history panel can offer the same jump later. */
export interface NotificationTarget {
  folder: string;
  /** Omit (or ROOT_ID) to open the folder at its home note. */
  id?: StashpadId;
}

/** 0.569.0: `NotifyOptions.open` — the ONE way a notification opens a note or
 *  folder. The service wires the click itself and sends it through the
 *  plugin's notification router (`setOpenRouter`), which never changes what an
 *  existing tab shows: a fresh tab each time, unless a tab already shows
 *  exactly that note (then it's just brought forward). Never hand-roll an `onClick` / `onBodyClick` that calls
 *  revealNoteByRef / openFolderInStashpad / activateViewForFolder / … — those
 *  reuse or navigate tabs the user already has, which reads as "the toast
 *  overwrote my tab". `scripts/check-notification-open.mjs` fails the build
 *  on that. */
export interface NotificationOpen extends NotificationTarget {
  /** Label of the open button. Default "Open note" (with an id) or "Open
   *  folder". `false` = no button (whole-card click only). */
  button?: string | false;
  /** Also make the whole card clickable. Off by default: a plain success toast
   *  people click just to dismiss shouldn't spawn a tab. Turn it on for toasts
   *  that exist to be opened (teammate activity, due reminders). */
  body?: boolean;
}

export interface NotifyOptions {
  /** The headline string shown on the toast. Multi-line OK; the first
   *  line carries the bulk of the visual weight. */
  message: string;
  /** 0.569.0: where clicking this notification goes — see NotificationOpen.
   *  Use this instead of a hand-written open handler. */
  open?: NotificationOpen;
  kind?: NotificationKind;
  category?: NotificationCategory;
  /** 0 = persistent (user has to dismiss). Otherwise, ms. Defaults
   *  scale with kind: info/success 4s, warning 6s, error 10s. */
  duration?: number;
  actions?: NotificationAction[];
  /** 0.171.0: makes the WHOLE toast body clickable (e.g. a due reminder →
   *  open the task). Fires on a click anywhere on the card except on an
   *  action button or the overlay control (those `stopPropagation`). The
   *  toast dismisses after firing. */
  onBodyClick?: () => void | Promise<void>;
  /** 0.171.0: a small control layered ABOVE the card (top-right corner)
   *  whose click does NOT trigger `onBodyClick`. Used for the reminder
   *  "snooze" affordance that opens the scheduler instead of the task. */
  overlayAction?: {
    label: string;
    /** Tooltip; defaults to `label`. */
    title?: string;
    /** Optional lucide icon id (via setIcon), shown before the label. */
    icon?: string;
    onClick: () => void | Promise<void>;
    /** When true, clicking doesn't dismiss the toast. Default false. */
    keepOpen?: boolean;
  };
  /** Whichever author identity produced this notification — usually
   *  the local user, but cross-user collaboration may stamp another
   *  authorId so multiplayer filters can pivot on "who did this". */
  authorId?: string;
  /** Stashpad ids touched by this action — feeds the history panel's
   *  per-note drill-down and lets the multiplayer filter match
   *  cross-author activity by file. */
  affectedIds?: StashpadId[];
  /** Vault-relative paths touched — for non-Stashpad files (attachments,
   *  exports, imports). */
  affectedPaths?: string[];
  /** Distinct author / contributor ids associated with the affected
   *  notes, captured at the moment the action happened. Used by the
   *  history modal's "Cross-author" filter, which compares these
   *  against the actor's authorId. Pre-stamping (vs. looking up the
   *  authors at filter time) is the only way to track cross-author
   *  activity for DESTROYED notes — once a note is deleted, the
   *  metadata cache won't return its frontmatter, so a resolver-only
   *  approach would miss "I deleted a note by someone else." */
  affectedAuthorIds?: string[];
  /** Folder this notification belongs to (for filtering history by
   *  Stashpad folder later on). Optional. */
  folder?: string;
  /** 0.283.0 (teams): ALSO raise an OS-level desktop notification (the
   *  Notification API), so activity reaches the user when Obsidian is in the
   *  background. Falls back silently to the in-app toast when permission is
   *  denied or the API is unavailable. Its click focuses the window and runs
   *  `onBodyClick` (or the first action). */
  desktop?: boolean;
}

export interface NotificationRecord extends Required<Pick<NotifyOptions, "message">> {
  id: number;
  ts: number;
  kind: NotificationKind;
  category: NotificationCategory;
  authorId?: string;
  affectedIds: StashpadId[];
  affectedPaths: string[];
  affectedAuthorIds: string[];
  folder?: string;
  /** Snapshot of action labels for the history panel (we don't keep
   *  the click handlers — they'd close over view state that may be
   *  stale by the time the user opens history). */
  actionLabels: string[];
  /** 0.569.0: the toast's open target, kept as data so the history row can
   *  reopen it (through the same router). Absent on older records. */
  open?: NotificationTarget;
}

const DEFAULT_DURATION: Record<NotificationKind, number> = {
  info: 4000,
  success: 4000,
  warning: 6000,
  error: 10000,
};

/** Default history cap. Was 200 in 0.55.0 — bumped to 5000 after
 *  user feedback that 200 lost relevant entries within a normal
 *  session. The settings UI lets users override (0 or negative =
 *  unlimited; the service treats any non-positive value as
 *  "no cap"). */
const DEFAULT_HISTORY_LIMIT = 5000;

/** Plugin-level notification service. One instance lives on the plugin
 *  (`plugin.notifications`). Views and commands route their toasts
 *  through it instead of `new Notice()` directly so:
 *    - History accumulates centrally.
 *    - Per-category muting works uniformly.
 *    - Multiplayer/category filters in the history panel have
 *      everything to filter against. */
export class NotificationService {
  private history: NotificationRecord[] = [];
  /** The saved history is in (0.667.1). Until then, what was cleared or forgotten
   *  is kept here and done to it as it comes in. */
  historyLoaded = false;
  private beforeLoad: Array<(records: NotificationRecord[]) => NotificationRecord[]> = [];
  get changedBeforeLoad(): boolean { return this.history.length > 0 || this.beforeLoad.length > 0; }
  private nextId = 1;
  private historyLimit = DEFAULT_HISTORY_LIMIT;
  private changeListeners = new Set<() => void>();
  /** Categories the user has silenced. Reads from settings on
   *  construction; updated via setMuted / wiring from the settings UI.
   *  Default empty (nothing muted). */
  private muted = new Set<NotificationCategory>();
  /** Default authorId stamped onto records when the caller didn't
   *  provide one. Asked each time (0.671.0): it changes when the user takes
   *  another identity. Lets the multiplayer history filter answer "who acted
   *  here" without every call site having to remember to pass it. */
  private defaultAuthorId: () => string | null | undefined = () => null;

  /** 0.569.0: the plugin's notification click router (set on load). Every
   *  `open` target — toast button, card click, OS notification, history row —
   *  goes through it, so the "never overwrite a tab" rule lives in one place. */
  private openRouter: ((target: NotificationTarget) => Promise<void>) | null = null;

  constructor(readonly app: App) {}

  setOpenRouter(router: ((target: NotificationTarget) => Promise<void>) | null): void {
    this.openRouter = router;
  }

  /** Open a notification target through the router. Public so the history
   *  panel can reopen a past notification the same way the toast did. */
  async openTarget(target: NotificationTarget): Promise<void> {
    if (!this.openRouter || !target.folder) return;
    await this.openRouter({ folder: target.folder, id: target.id });
  }

  setDefaultAuthorId(current: () => string | null | undefined): void {
    this.defaultAuthorId = current;
  }

  /** Show a toast. Returns the Notice in case the caller wants to keep
   *  a handle (e.g. to hide it programmatically). When the category is
   *  muted, the history is still recorded but no toast renders — so
   *  the user can review what would've shown in the history panel. */
  show(rawOpts: NotifyOptions): Notice | null {
    // Fifth fix review of round 2: a raw file-system error in the message is
    // cut down to its code (the toast and the log never show a full path).
    const opts = this.applyOpen(typeof rawOpts.message === "string" ? { ...rawOpts, message: stripFsDetail(rawOpts.message) } : rawOpts);
    const kind = opts.kind ?? "info";
    const category = opts.category ?? "system";
    const record: NotificationRecord = {
      id: this.nextId++,
      ts: Date.now(),
      message: opts.message,
      kind,
      category,
      // Auto-stamp the local user's authorId when the caller didn't
      // override it — feeds the "Me" / "Cross-author" multiplayer
      // filters in the history modal.
      authorId: opts.authorId ?? (this.defaultAuthorId() || undefined),
      affectedIds: opts.affectedIds ? opts.affectedIds.slice() : [],
      affectedPaths: opts.affectedPaths ? opts.affectedPaths.slice() : [],
      affectedAuthorIds: opts.affectedAuthorIds ? opts.affectedAuthorIds.slice() : [],
      folder: opts.folder,
      // The open button is left out: the history row gets its own live Open
      // button from `open`, so listing it as a dead chip too would be noise.
      actionLabels: (rawOpts.actions ?? []).map((a) => a.label),
      open: rawOpts.open?.folder
        ? { folder: rawOpts.open.folder, id: rawOpts.open.id && rawOpts.open.id !== ROOT_ID ? rawOpts.open.id : undefined }
        : undefined,
    };
    this.pushHistory(record);

    if (this.muted.has(category)) return null;

    const frag = this.buildContent(opts, kind);
    const duration = opts.duration ?? DEFAULT_DURATION[kind];
    const notice = new Notice(frag, duration);

    // 0.171.1: whole-card click (open the task for a due reminder). Wired onto
    // the ACTUAL `.notice` element — not the inner content wrap — so the entire
    // toast surface (including Obsidian's padding) is the target. A click on the
    // overlay/action buttons is ignored here (they stopPropagation, and we also
    // guard on the event target). Fires the handler, then dismisses.
    if (opts.onBodyClick) {
      const onBodyClick = opts.onBodyClick;
      // The `.notice` element is exposed as `containerEl` (Obsidian's
      // `noticeEl` is the inner `.notice-message`). Guard both for version drift.
      const noticeEl = (notice as unknown as { containerEl?: HTMLElement; noticeEl?: HTMLElement }).containerEl
        ?? (notice as unknown as { noticeEl?: HTMLElement }).noticeEl;
      if (noticeEl) {
        // a11y: the whole card is an activatable control — make it keyboard
        // focusable (Tab), labelled, and Enter/Space-activatable. The overlay
        // (Snooze) is a real <button>, so it's already in the tab order after it.
        noticeEl.classList.add("stashpad-notice-clickable");
        noticeEl.setAttribute("tabindex", "0");
        noticeEl.setAttribute("role", "button");
        noticeEl.setAttribute("aria-label", `${opts.message} — activate to open${opts.overlayAction ? `; use the button to ${opts.overlayAction.label.toLowerCase()}` : ""}`);
        const activate = (): void => {
          void Promise.resolve().then(() => onBodyClick())
            .catch((err) => console.warn("[Stashpad] notification body click failed", err));
          notice.hide();
        };
        noticeEl.addEventListener("click", (e) => {
          const t = e.target as HTMLElement;
          if (t.closest(".stashpad-notice-action, .stashpad-notice-overlay")) return;
          activate();
        });
        noticeEl.addEventListener("keydown", (e) => {
          // Only when the card itself is focused — not a child button (its own
          // Enter/Space handling wins).
          if (e.target !== noticeEl) return;
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); activate(); }
        });
      }
    }

    // 0.283.0 (teams): mirror to an OS desktop notification when asked. The
    // in-app toast still shows (it drives history + the click affordances); the
    // desktop one is the background-reach copy. Best-effort — any failure (no
    // API, permission denied) leaves the toast as the sole surface.
    if (opts.desktop) this.maybeDesktop(opts);

    return notice;
  }

  /** 0.569.0: expand `open` into the click wiring it stands for. The open
   *  button goes FIRST among the actions (it's the toast's main verb), which
   *  also makes it what a desktop OS notification runs when there's no card
   *  click. A caller's own onBodyClick wins over `open.body`. */
  private applyOpen(opts: NotifyOptions): NotifyOptions {
    const open = opts.open;
    if (!open?.folder) return opts;
    const target: NotificationTarget = { folder: open.folder, id: open.id };
    const go = (): Promise<void> => this.openTarget(target);
    const out: NotifyOptions = { ...opts };
    if (open.button !== false) {
      const label = open.button ?? (open.id && open.id !== ROOT_ID ? "Open note" : "Open folder");
      out.actions = [{ label, onClick: go }, ...(opts.actions ?? [])];
    }
    if (open.body && !opts.onBodyClick) out.onBodyClick = go;
    return out;
  }

  /** OS-level notification (background reach). Fires only with granted
   *  permission; requests it once on the first eligible call. Clicking it
   *  focuses the Obsidian window and runs the toast's body click (or its first
   *  action) so the desktop copy jumps to the same place the toast would. */
  private desktopPermissionAsked = false;
  private maybeDesktop(opts: NotifyOptions): void {
    try {
      const N = (window as unknown as { Notification?: typeof Notification }).Notification;
      if (!N) return;
      const fire = (): void => {
        if (N.permission !== "granted") return;
        // First line only — OS toasts are single-line-ish; the body carries detail.
        const [title, ...rest] = opts.message.split("\n");
        const n = new N("Stashpad — " + title.trim(), {
          body: rest.join(" ").trim() || undefined,
          silent: false,
        });
        const run = opts.onBodyClick ?? opts.actions?.[0]?.onClick;
        n.onclick = () => {
          try { (window as unknown as { focus?: () => void }).focus?.(); } catch { /* noop */ }
          if (run) void Promise.resolve().then(run).catch(() => { /* noop */ });
          n.close();
        };
      };
      if (N.permission === "granted") { fire(); return; }
      if (N.permission === "denied") return;
      if (this.desktopPermissionAsked) return;
      this.desktopPermissionAsked = true;
      void N.requestPermission().then((p) => { if (p === "granted") fire(); }).catch(() => { /* noop */ });
    } catch { /* desktop notifications are best-effort */ }
  }

  /** Subscribe to history changes. The history panel uses this to
   *  re-render when new toasts land. */
  onChange(cb: () => void): () => void {
    this.changeListeners.add(cb);
    return () => this.changeListeners.delete(cb);
  }

  /** Returns history sorted newest-first. Cheap; just a slice of the
   *  in-memory array. */
  recent(): NotificationRecord[] {
    return this.history.slice().reverse();
  }

  clearHistory(): void {
    if (!this.historyLoaded) this.beforeLoad.push(() => []);
    this.history = [];
    this.emit();
  }

  /** 0.637.0 (Convert to secure folder): drop every record about `folder`
   *  (its own, or naming a path in it): a lockable folder's notices name
   *  notes by title ("Locked “…”"), and the history is persisted. */
  forgetFolder(folder: string, titles: readonly string[] = [], before?: number): number {
    const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
    if (!f) return 0;
    // Blind review round 28: "Finish converting" days later drops only what
    // was recorded before the folder became secure (later notices are the
    // secure folder's own).
    const old = (r: NotificationRecord): boolean => before === undefined || !(r.ts >= before);
    const inside = (p: string | undefined): boolean => {
      const c = (p ?? "").replace(/^\/+|\/+$/g, "");
      return c === f || c.startsWith(`${f}/`);
    };
    // Round 8: some notices name a note but carry no folder ("Can't insert
    // “…”"): those naming one of the folder's note titles go too. Round 9:
    // only records that carry no folder at all (one about another folder is
    // about that folder), and only a title in quotes (4 characters or more;
    // its first 24, as a notice may shorten it), so a common word like
    // "Notes" doesn't sweep unrelated history.
    // Round 15: looked up, not scanned: each quote in a message is followed by
    // at most 24 characters to try against the set (a scan of every title
    // per record was the history's size times the folder's).
    const named = new Set(titles.map((t) => (t ?? "").trim()).filter((t) => t.length >= 4).map((t) => t.slice(0, 24)));
    const lengths = [...new Set([...named].map((t) => t.length))];
    const QUOTES = new Set(["“", "\"", "‘", "'", "«"]);
    const folderless = (r: NotificationRecord): boolean => !r.folder && !r.affectedPaths.length
      && !(r.open && (r.open as { folder?: string }).folder);
    const namesOne = (m: string): boolean => {
      if (!named.size) return false;
      for (let i = 0; i < m.length; i++) {
        if (!QUOTES.has(m[i])) continue;
        for (const L of lengths) if (named.has(m.slice(i + 1, i + 1 + L))) return true;
      }
      return false;
    };
    // Round 11: a path in the folder written in the message counts only where
    // the path starts (the message's start, a quote or a bracket), so
    // "Notes/…" doesn't match "Project Notes/…" or "Work/Notes/…".
    const esc = f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pathIn = new RegExp(`(?:^|[“"‘'«(\\[<])${esc}/`);
    const keeps = (r: NotificationRecord): boolean => !old(r) || (!inside(r.folder) && !r.affectedPaths.some(inside)
      && !(r.open && inside((r.open as { folder?: string }).folder)) && !pathIn.test(r.message)
      && !(folderless(r) && namesOne(r.message)));
    if (!this.historyLoaded) this.beforeLoad.push((rs) => rs.filter(keeps));
    const keep = this.history.filter(keeps);
    const gone = this.history.length - keep.length;
    if (gone) { this.history = keep; this.emit(); }
    return gone;
  }

  /** 0.692.3 (T3203): every record through `fn` (a lock takes the names out of
   *  them), also the saved ones when they aren't in yet. */
  rewriteHistory(fn: (r: NotificationRecord) => NotificationRecord): void {
    if (!this.historyLoaded) this.beforeLoad.push((rs) => rs.map(fn));
    const next = this.history.map(fn);
    if (next.some((r, i) => r !== this.history[i])) { this.history = next; this.emit(); }
  }

  setMuted(category: NotificationCategory, muted: boolean): void {
    if (muted) this.muted.add(category);
    else this.muted.delete(category);
  }

  isMuted(category: NotificationCategory): boolean {
    return this.muted.has(category);
  }

  /** Bulk-set the muted categories. Used when settings load. */
  loadMutedFromList(list: NotificationCategory[]): void {
    this.muted = new Set(list);
  }

  /** Snapshot the muted set for settings persistence. */
  mutedList(): NotificationCategory[] {
    return Array.from(this.muted);
  }

  /** Replace the in-memory history wholesale. Used by the plugin on
   *  load to restore the persisted history. Trims to the active limit
   *  on the way in. nextId is bumped past the max persisted id so
   *  new records don't collide with restored ones. */
  loadHistory(records: NotificationRecord[]): void {
    const saved = this.beforeLoad.reduce((rs, f) => f(rs), records.slice());
    this.historyLoaded = true;
    // What was shown while it was being read goes on top, numbered after it.
    let id = saved.reduce((n, r) => Math.max(n, r.id || 0), 0);
    const early = this.history.map((r) => ({ ...r, id: ++id }));
    this.history = this.applyLimit([...saved, ...early]);
    this.nextId = Math.max(this.nextId, id + 1);
    this.emit();
  }

  /** Set the on-disk cap. Non-positive values mean "no cap" (history
   *  grows forever; the plugin still has to fit data.json so plan
   *  accordingly). Trims the in-memory buffer to the new cap. */
  setHistoryLimit(limit: number): void {
    const next = Number.isFinite(limit) ? limit : DEFAULT_HISTORY_LIMIT;
    if (next === this.historyLimit) return;
    this.historyLimit = next;
    this.history = this.applyLimit(this.history);
    this.emit();
  }

  private applyLimit(arr: NotificationRecord[]): NotificationRecord[] {
    if (this.historyLimit <= 0) return arr;
    if (arr.length <= this.historyLimit) return arr;
    return arr.slice(arr.length - this.historyLimit);
  }

  private pushHistory(record: NotificationRecord): void {
    this.history.push(record);
    this.history = this.applyLimit(this.history);
    this.emit();
  }

  private emit(): void {
    for (const cb of this.changeListeners) {
      try { cb(); } catch (e) { console.warn("[Stashpad] notification listener failed", e); }
    }
  }

  private buildContent(opts: NotifyOptions, kind: NotificationKind): DocumentFragment {
    const frag = createFragment(); // 0.575.1: main-window fragment for Notice (see boldFragment)
    const wrap = activeDocument.createElement("div");
    wrap.className = `stashpad-notice stashpad-notice-${kind}`;
    const msg = activeDocument.createElement("div");
    msg.className = "stashpad-notice-message";
    // 0.603.0: a long message is cut short here (a phone has little room) and
    // the full text is one tap away. History always keeps the full message.
    const short = shortenForToast(opts.message, toastLimits());
    renderInlineMarkup(msg, short.text);
    wrap.appendChild(msg);
    // The toast closes when the modal opens (toasts draw above modals and would
    // cover it), so the modal carries the toast's own buttons along.
    const actions: NotificationAction[] = short.shortened
      ? [...(opts.actions ?? []), { label: "View full", onClick: () => { new NotificationFullModal(this.app, opts.message, opts.actions ?? []).open(); } }]
      : (opts.actions ?? []);
    if (actions.length > 0) {
      const row = activeDocument.createElement("div");
      row.className = "stashpad-notice-actions";
      for (const action of actions) {
        const btn = activeDocument.createElement("button");
        btn.className = "stashpad-notice-action";
        btn.textContent = action.label;
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          // Call the action handler — fire-and-forget.
          void Promise.resolve()
            .then(() => action.onClick())
            .catch((err) => console.warn("[Stashpad] notification action failed", err));
          // Dismiss the toast by removing it from the DOM unless the
          // action explicitly wants to stay open.
          if (!action.keepOpen) {
            const noticeEl = btn.closest(".notice");
            if (noticeEl && noticeEl.parentElement) noticeEl.parentElement.removeChild(noticeEl);
          }
        });
        row.appendChild(btn);
      }
      wrap.appendChild(row);
    }
    // 0.171.1: the whole-card open-task click is wired in show() onto the
    // actual `.notice` element (not this inner wrap), because Obsidian's
    // `.notice` has padding the wrap doesn't fill — taps in that band missed
    // the old wrap listener entirely. See show().
    // 0.171.0: overlay control (e.g. Snooze) — sits above the card, its click
    // never reaches the whole-card open handler (stopPropagation).
    if (opts.overlayAction) {
      const ov = opts.overlayAction;
      wrap.classList.add("has-overlay");
      const btn = activeDocument.createElement("button");
      btn.className = "stashpad-notice-overlay";
      if (ov.icon) setIcon(btn, ov.icon);
      const lbl = activeDocument.createElement("span");
      lbl.textContent = ov.label;
      btn.appendChild(lbl);
      btn.title = ov.title ?? ov.label;
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        void Promise.resolve().then(() => ov.onClick())
          .catch((err) => console.warn("[Stashpad] notification overlay action failed", err));
        if (!ov.keepOpen) {
          const noticeEl = btn.closest(".notice");
          if (noticeEl && noticeEl.parentElement) noticeEl.parentElement.removeChild(noticeEl);
        }
      });
      wrap.appendChild(btn);
    }
    frag.appendChild(wrap);
    return frag;
  }
}

/** 0.603.0: how much of a message fits on a toast or a history row here. */
export function toastLimits(): ToastLimits {
  return Platform.isMobile ? MOBILE_TOAST_LIMITS : DESKTOP_TOAST_LIMITS;
}

/** 0.603.0: the whole text of a long notification, for reading or copying. */
export class NotificationFullModal extends Modal {
  constructor(app: App, private message: string, private actions: NotificationAction[] = []) { super(app); }

  onOpen(): void {
    this.setTitle("Notification");
    const body = this.contentEl.createDiv({ cls: "stashpad-notif-full" });
    renderInlineMarkup(body, this.message);
    const row = this.contentEl.createDiv({ cls: "modal-button-container" });
    for (const action of this.actions) {
      row.createEl("button", { text: action.label }).addEventListener("click", () => {
        void Promise.resolve().then(() => action.onClick())
          .catch((err) => console.warn("[Stashpad] notification action failed", err));
        if (!action.keepOpen) this.close();
      });
    }
    row.createEl("button", { text: "Copy text" }).addEventListener("click", () => {
      void navigator.clipboard?.writeText(this.message).then(() => new Notice("Copied."), () => new Notice("Couldn't copy."));
    });
    row.createEl("button", { cls: "mod-cta", text: "Close" }).addEventListener("click", () => this.close());
  }

  onClose(): void {
    this.contentEl.empty();
  }
}

/** Build a pair of notification actions targeting a vault file:
 *  "Reveal in file explorer" (Obsidian's File Explorer view scrolls
 *  to the file) and "Show in OS File System" (Finder / Windows
 *  Explorer via Electron's shell). The second is desktop-only —
 *  pass isMobile=true to omit it.
 *
 *  Free function (not on NotificationService) so both plugin-level
 *  callers in main.ts and view-level callers in view.ts can use it
 *  without dragging a view instance around. Returns [] when the path
 *  doesn't resolve to a file — caller can spread the result into a
 *  notification's actions array without a guard. */
export function buildFileActions(
  app: App,
  path: string,
  isMobile: boolean,
): NotificationAction[] {
  const file = app.vault.getAbstractFileByPath(path);
  if (!(file instanceof TFile)) return [];
  // keepOpen=true on both — these are "go inspect the file" actions
  // that open another window/pane. The user often wants to click one,
  // glance at the file, then come back to use the OTHER action. The
  // toast staying open lets them do that without re-triggering.
  // 0.72.1: short verb labels — the file path is already in the
  // message body, so the buttons just need to name the action.
  const actions: NotificationAction[] = [{
    label: "Reveal",
    keepOpen: true,
    onClick: () => { void revealInFileExplorer(app, file); },
  }];
  if (!isMobile) {
    // Platform-correct OS file-manager name (Windows: "File Explorer",
    // capitalised; macOS: "Finder"; otherwise generic).
    const osManager = Platform.isMacOS ? "Finder"
      : Platform.isWin ? "File Explorer"
      : "file manager";
    actions.push({
      label: `Show in ${osManager}`,
      keepOpen: true,
      onClick: () => {
        try {
          const shell = (window as Window & typeof globalThis & { require?: (m: string) => { shell?: { showItemInFolder?: (p: string) => void } } | undefined }).require?.("electron")?.shell;
          const adapter = app.vault.adapter as { getFullPath?: (p: string) => string } | undefined;
          const fullPath = adapter?.getFullPath?.(path);
          if (fullPath && shell?.showItemInFolder) shell.showItemInFolder(fullPath);
        } catch (e) {
          console.warn("[Stashpad] showItemInFolder failed", e);
        }
      },
    });
  }
  return actions;
}

/** Show `file` in Obsidian's own file list. The list's tab is brought up first
 *  (0.72.2): in a collapsed sidebar tab the scroll and highlight ran unseen.
 *  False when there is no file list (its core plugin is off). */
export async function revealInFileExplorer(app: App, file: TFile): Promise<boolean> {
  const leaf = app.workspace.getLeavesOfType("file-explorer")[0];
  if (!leaf) return false;
  // 0.681.1: awaited: a list not opened since Obsidian started has no
  // `revealInFolder` until it is.
  await app.workspace.revealLeaf(leaf);
  (leaf.view as { revealInFolder?: (f: TFile) => void }).revealInFolder?.(file);
  return true;
}
