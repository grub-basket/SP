import type { TFile } from "obsidian";

export const STASHPAD_VIEW_TYPE = "stashpad-view";
/** 0.466.0: id for the 'hover-link' source registered with the Page Preview core
 *  plugin, so a Stashpad row emits a note preview on Mod+hover. */
export const STASHPAD_HOVER_SOURCE = "stashpad-note";
/** 0.68.0: sidebar panels view (Pinned Notes + future panels). */
export const STASHPAD_PANELS_VIEW_TYPE = "stashpad-panels";
/** 0.86.0: left-sidebar folder picker (pinned notes + folders, split). */
export const STASHPAD_FOLDER_PANEL_VIEW_TYPE = "stashpad-folder-panel";
/** 0.74.1: right-sidebar detail panel. Shows the currently-cursored
 *  note's body + metadata + children. Lives separately from the
 *  left-sidebar panels view (Pinned/Shared/Tasks). */
export const STASHPAD_DETAIL_VIEW_TYPE = "stashpad-detail";
/** 0.98.35: dedicated encrypted-trash tab (recoverable deleted notes, grouped by
 *  the folder they came from). */
export const STASHPAD_TRASH_VIEW_TYPE = "stashpad-trash";
/** Per-folder overhaul (Phase A): on-the-fly "database" tab that lists notes by
 *  state across the whole vault. One view type, two modes via view state:
 *  "encrypted" (all locked subtrees) and "archived" (all archive folders). The
 *  "deleted" aggregate is the existing trash view. Read-only: list + navigate. */
export const STASHPAD_AGGREGATE_VIEW_TYPE = "stashpad-aggregate";
/** 0.364.0: kanban board — property-pivot by color. Each color (+ "No color")
 *  becomes a column, notes are cards, dragging a card sets its color. */
export const STASHPAD_KANBAN_VIEW_TYPE = "stashpad-kanban";
/** 0.577.0: Focus view — today's tasks + pomodoro / stopwatch (focus-view.ts). */
export const STASHPAD_FOCUS_VIEW_TYPE = "stashpad-focus";
/** 0.530.0: showcase — one level as a flat review page (big images/PDFs + a
 *  feedback column made of the sections' child notes). */
export const STASHPAD_SHOWCASE_VIEW_TYPE = "stashpad-showcase";
/** 0.315.0: the per-folder action log and the notification history, promoted
 *  from modals to dedicated tabs so they're reachable from the launcher and can
 *  sit alongside the other views. */
export const STASHPAD_LOG_VIEW_TYPE = "stashpad-log";
export const STASHPAD_NOTIFICATIONS_VIEW_TYPE = "stashpad-notifications";
export const ROOT_ID = "__root__";

/** 0.561.0: where a folder sits in the folder switcher. */
export type FolderPlacement = "pinned" | "downranked" | "hidden" | "normal";

/** A user's pinned-note record. Cross-folder by design — the panel
 *  shows pins from every Stashpad folder in one flat list with a
 *  folder badge for context. 0.68.0. */
export interface PinnedNoteRef {
  folder: string;
  id: StashpadId;
}

export type StashpadId = string;

/** 0.76.3: frontmatter `tags` helpers. Obsidian allows `tags` as
 *  either a YAML list or a space/comma-separated string; these
 *  normalize to an array, mutate, and write back as an array (or
 *  delete the key when empty). `fm` is a live processFrontMatter
 *  object or a cached frontmatter snapshot. Tags are compared
 *  without a leading '#'. */
export function fmTagList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((t): t is string => typeof t === "string");
  if (typeof raw === "string") return raw.split(/[,\s]+/).filter(Boolean);
  return [];
}
export function fmHasTag(fm: Record<string, unknown> | null | undefined, tag: string): boolean {
  const want = tag.replace(/^#/, "");
  return fmTagList(fm?.tags).some((t) => t.replace(/^#/, "") === want);
}
export function fmAddTag(fm: Record<string, unknown>, tag: string): void {
  const want = tag.replace(/^#/, "");
  const list = fmTagList(fm.tags);
  if (!list.some((t) => t.replace(/^#/, "") === want)) list.push(want);
  fm.tags = list;
}
export function fmRemoveTag(fm: Record<string, unknown>, tag: string): void {
  const want = tag.replace(/^#/, "");
  const list = fmTagList(fm.tags).filter((t) => t.replace(/^#/, "") !== want);
  if (list.length) fm.tags = list;
  else delete fm.tags;
}

export interface NoteFrontmatter {
  id: StashpadId;
  parent: StashpadId | null;
  created: string;
  attachments?: string[];
  tags?: string[];
  /** Optional hex color (e.g. "#E07A78") that tints the row's swatch, border,
   *  and child-count arrow. Stored verbatim in frontmatter. */
  color?: string | null;
}

export interface TreeNode {
  id: StashpadId;
  parent: StashpadId | null;
  children: StashpadId[];
  file: TFile | null;
  created: string;
  /** 0.620.3: a note in a secure folder, built from its sealed header (no
   *  file: every path that needs one refuses or does nothing). */
  secure?: boolean;
}

/** LEGACY time-filter keys. Superseded by the count+unit model
 *  (`TimeUnit` + `ViewConfigState.timeFilterCount`), but still written and
 *  read in view state so older saved layouts migrate. See
 *  `docs/time-filter-numeric.md`. */
export type TimeFilter = "all" | "year" | "month" | "week" | "day";

/** Unit for the numeric time filter ("last N <unit>"). */
export type TimeUnit = "hour" | "day" | "week" | "month" | "year";

/** 0.270.0: which end of its sibling list a note is pinned to. Frontmatter
 *  `listPinned` stores this; legacy `true` reads as "top". */
export type ListPinEdge = "top" | "bottom";

/** Per-folder view mode (settings.viewModes keyed by folder path).
 *  - "nested" (default): tree, immediate children of focus.
 *  - "flat": all descendants of focus, flat, sorted by the current sort mode.
 *  - "everything": all descendants of focus PLUS every non-Stashpad file in
 *    the Stashpad folder, interleaved by created/ctime. Non-Stashpad files
 *    are always folder-wide (they don't belong to any note).
 *
 *  Drag-reorder and tree-mutation commands only operate in "nested" mode;
 *  in flat/everything the list is a synthesized view and direct
 *  position/parent changes would have no meaningful target. */
export type ViewMode = "nested" | "flat" | "everything";

/** Frontmatter keys Stashpad auto-manages. Templates / clones / settings
 *  UI must filter these out of any user-supplied frontmatter so the
 *  plugin always wins on these. Centralised here so every guard reads
 *  from the same list.
 *
 *  - `id`, `parent`, `created`, `attachments`, `position` — canonical
 *    machine-readable structure (mutating these here would corrupt the
 *    tree).
 *  - `modified`, `author`, `contributors` — auto-stamped on edit.
 *  - `parentLink`, `children` — redundant recovery fields written by
 *    FrontmatterSyncQueue; human-clickable navigation back-up.
 */
export const RESERVED_FRONTMATTER: readonly string[] = [
  "id", "parent", "created", "modified", "attachments", "position",
  "author", "contributors",
  "parentLink", "children",
  // 0.541.0: the folder's identity, on its Home note (folder-identity.ts). A
  // template or clone copying it would make two folders claim one identity.
  "stashpadFolderId",
  // 0.620.0: a secure folder's mark on its Home note (secure-home-mark.ts). A
  // template or clone carrying it would put another folder on the secure hold.
  "stashpadSecure",
  // 0.280.0 (teams): emoji reactions — `{ "👍": ["<authorId>", ...] }`.
  // Stashpad-managed multiplayer state; a clone/template must not carry someone
  // else's reactions.
  "reactions",
  // 0.281.0 (teams): quoted replies. `replyTo` is a [[wikilink]] to the note this
  // one replies to (legacy notes carry a bare id); `replyToBlurb` caches the
  // target's text preview so the quote renders across the whole vault without
  // loading the source. Stashpad-managed; a clone/template must not inherit them.
  "replyTo", "replyToBlurb",
  // 0.78.1: task scheduling/assignment — Stashpad-managed, so clones /
  // templates must not carry someone else's due date or assignees.
  "due", "assignedTo", "assignedBy",
  // 0.653.10 (review (o) H1): a repeating task's spawned occurrence / archive
  // snapshot names the note it came from, so un-completing that note can take
  // the copy back. A clone carrying it would be taken back in its place.
  "spawnedFrom", "archivedFrom", "occurrenceSig", "reopened", "autoDone", "repeatCarried",
  // 0.237.0: visual obscuring ("blurred until tapped"). Stashpad-managed, so a
  // clone or template must not silently inherit someone else's hidden state —
  // inheriting it the WRONG way (a note that should be blurred arriving
  // un-blurred) is the failure that matters.
  "obscured",
  // 0.86.3: sidebar pin state lives on the note (so it SYNCS with the note
  // across devices). Stashpad-managed; clones/templates must not inherit it.
  // 0.461.0: `pinAlias` is an optional user nickname for the pin (shown in the
  // sidebar instead of the note title, so a vague pin reads clearly). Reserved
  // for the same reason — a clone shouldn't carry another note's pin nickname.
  "pinned", "pinnedAt", "pinAlias",
  // 0.105.0: list pin — floats a note to the TOP of its sibling list (distinct
  // from the sidebar pin above). Stashpad-managed; not inherited by clones.
  "listPinned", "listPinnedAt",
  // 0.530.0: Showcase review state. `attachmentReactions` = per-attachment
  // reactions on a section note (flat list, "👍:<authorId>:<vault path>");
  // `feedbackOn` / `feedbackPin` point a comment at one of the section's files
  // and at a spot on that image; `feedbackShape` (0.556.0) marks an area or
  // an arrow there instead of one spot. Multiplayer state like `reactions`/`replyTo`:
  // a clone or template must not carry it. (The plain `feedback: true` marker
  // is deliberately NOT reserved: nothing reads it, and reserving a word that
  // generic would strip users' own `feedback` property on import/merge.)
  "attachmentReactions", "feedbackOn", "feedbackPin", "feedbackShape",
  // 0.88.0: marks a note that came in via import (used by the "imported only"
  // view filter). Stashpad-managed; a clone of an imported note isn't imported.
  "imported",
  // 0.101.x: OKF relative-markdown cross-links, derived from the tree and
  // Stashpad-managed (rebuilt by the OKF pass). The user-editable OKF fields
  // (okfType/okfTitle/okfTimestamp) are intentionally NOT reserved.
  "okfParent", "okfChildren",
  // 0.577.0: Focus view (focus-time.ts) — a clone must not land on today's list.
  // `focusLog` / `focusMinutes` are deliberately NOT reserved: "Merge copies"
  // and import drop reserved keys, which would throw away time logged on
  // another device. A clone carrying the log is the lesser problem.
  "focusDate",
  // 0.578.0: the "done today" stamp on a rolled repeating task — also per-note
  // Focus state a clone must not inherit.
  "focusDone",
] as const;

/** Reserved Stashpad subfolder names (machine-managed; not user notes).
 *  Centralised so search/link/folder surfaces filter them consistently. */
/** 0.207.1: every PER-FOLDER sidecar file Stashpad writes beside a folder's
 *  notes. All are dotfiles, which means Obsidian's vault index cannot see them
 *  (`getAbstractFileByPath` returns null, and they never appear in
 *  `folder.children`) — they're read and written through `vault.adapter`.
 *
 *  This list is the CANONICAL one, and it exists because that invisibility has
 *  already cost a sibling plugin three separate investigations: its folder
 *  converter couldn't see the order file, then couldn't see the structure file.
 *  Anything that walks, copies, backs up or converts a Stashpad folder needs
 *  this set, and reverse-engineering it from scattered string literals is how
 *  you miss one. (`.stashpad-sort.json` is exactly the one you'd miss.)
 *
 *  ADDING A NEW SIDECAR? Add it here, and say so in
 *  `docs/interop-trynalist.md` — a sibling plugin mirrors this list, and a
 *  missed entry surfaces as silent data weirdness, not an error. */
export const STASHPAD_SIDECAR_FILES: readonly string[] = [
  ".stashpad-order.json",        // manual sibling order        (order-store.ts)
  ".stashpad-sort.json",         // per-parent sort mode        (sort-store.ts)
  ".stashpad-structure.json",    // recovery snapshot           (structure-snapshot.ts)
  ".stashpad-structure.prev.json", // rotated previous generation
] as const;

/** True when `path` names one of Stashpad's per-folder sidecars. */
export function isStashpadSidecar(path: string): boolean {
  const name = path.split("/").pop() ?? path;
  return STASHPAD_SIDECAR_FILES.includes(name);
}

/** 0.319.0: one composer draft. Keyed by `id` in settings.composerDrafts so two
 *  devices each writing their OWN drafts merge by key (union) instead of one
 *  folder-level string clobbering the other. `kind: "edit"` is the
 *  edit-in-composer provision: the note being edited + the markdown snapshot
 *  taken when editing began (for the divergence check on save). */
export interface ComposerDraft {
  id: string;
  folder: string;
  text: string;
  created: number;
  modified: number;
  /** Per-device label ("phone-ab12", "desktop-9f3e", "legacy"). */
  device: string;
  kind: "new" | "edit";
  edit?: { id: string; path: string; title: string; openMd: string };
  replyTo?: { id: string; title: string; path: string } | null;
  /** 0.484.2: the note the composer was focused on when this draft was started,
   *  so loading it later can put you back where it was meant to go. Null when it
   *  was composed at the folder root (nothing to return to). Absent on drafts
   *  written before 0.484.2 — treated the same as null. */
  origin?: { id: string; title: string } | null;
  /** 0.656.8 (review lows L326): text the app kept on purpose (put back after
   *  a send failed, kept from a closed window). Never taken for a leftover of
   *  a recent send, so it's neither refused nor pruned for matching one. */
  kept?: true;
  /** 0.685.1 (L249): encrypted with the key of its folder; `text` is "" and the
   *  titles are left out until it's opened (sealed-drafts.ts). */
  sealed?: { keyId: string; data: string };
  /** 0.685.3: the key it was encrypted with, when that key was removed on purpose
   *  ("Remove encryption"): a device that still has the key leaves it readable. */
  readable?: string;
}

export const RESERVED_SUBFOLDER_NAMES: ReadonlySet<string> = new Set([
  "_attachments", "_authors", "_exports", "_imports", "_processed", "_failed-imports",
  "_archive", ".archive", // .archive is legacy (pre-0.79.10)
  "_locked", "_old-bundles", // 0.636.0: split locked notes' sealed parts; parked old bundles
]);

/** 0.136.0 (per-folder archive/trash overhaul): every Stashpad folder owns an
 *  `archive/` (and, Phase 2, a `trash/`) subfolder. These names are reserved
 *  ONLY as subfolders — a TOP-LEVEL folder literally named "archive"/"trash"
 *  stays a normal folder. NOTE: a pre-existing user SUBfolder named
 *  `archive`/`trash` becomes that folder's archive/trash — its notes stay
 *  reachable via the aggregated views. */
export const SUBFOLDER_ONLY_RESERVED_NAMES: ReadonlySet<string> = new Set(["archive", "trash"]);

/** A reserved name in SUBFOLDER position (never applies to a path's first
 *  segment for archive/trash; always applies for the underscore names). */
export function isReservedSubfolderName(name: string): boolean {
  return RESERVED_SUBFOLDER_NAMES.has(name) || SUBFOLDER_ONLY_RESERVED_NAMES.has(name);
}

/** 0.604.0: the Stashpad folder a directory belongs to: the nearest of `folders`
 *  at or above `dir`, or null when it isn't inside any of them. A subfolder
 *  (`archive/`, `trash/`, a plain subfolder) belongs to the Stashpad holding it,
 *  and a nested Stashpad owns its own contents. */
export function owningFolder(dir: string, folders: ReadonlySet<string>): string | null {
  let d = (dir || "").replace(/\/+$/, "");
  while (d) {
    if (folders.has(d)) return d;
    const i = d.lastIndexOf("/");
    if (i < 0) return null;
    d = d.slice(0, i);
  }
  return null;
}

/** 0.136.0: the archive subfolder for a Stashpad folder. */
export function archiveSubfolderOf(folder: string): string {
  return `${(folder || "").replace(/\/+$/, "")}/archive`;
}
/** 0.136.0: is `path` (a folder or file path) inside some folder's `archive/`
 *  subfolder? Matches any `archive` segment except a leading one (a top-level
 *  folder literally named "archive" is a normal folder, not a subfolder). */
export function isArchiveSubfolderPath(path: string): boolean {
  return (path || "").replace(/\/+$/, "").split("/").slice(1).includes("archive");
}
/** True if any path segment is a reserved Stashpad subfolder. archive/trash
 *  count only in SUBfolder position (see SUBFOLDER_ONLY_RESERVED_NAMES). */
export function isInReservedSubfolder(path: string): boolean {
  return path.split("/").some((seg, i) =>
    RESERVED_SUBFOLDER_NAMES.has(seg) || (i > 0 && SUBFOLDER_ONLY_RESERVED_NAMES.has(seg)));
}
/** 0.695.1: does the tree of the Stashpad folder `folder` take in a file at
 *  `path`? Directly in it or in a plain subfolder, not in a reserved one (the
 *  same files collectMarkdown walks). */
export function inNoteTree(folder: string, path: string): boolean {
  const pre = `${folder.replace(/\/+$/, "")}/`;
  return path.startsWith(pre) && !path.slice(pre.length).split("/").slice(0, -1).some(isReservedSubfolderName);
}
/** True if the path lives under an archive subfolder (`_archive`/`.archive`)
 *  — the import-originals graveyard, excluded from search + link surfaces. */
export function isArchivedPath(path: string): boolean {
  return path.split("/").some((seg) => seg === "_archive" || seg === ".archive");
}

/** 0.79.18: an `attachments` frontmatter entry as a wikilink. Idempotent —
 *  returns an existing `[[...]]` unchanged (never double-brackets), so it's
 *  safe to run repeatedly (e.g. in rebootstrap) without looping. */
export function toAttachmentLink(entry: string): string {
  const s = (entry ?? "").trim();
  if (!s) return s;
  if (/^\[\[.*\]\]$/.test(s)) return s;
  return `[[${s}]]`;
}
/** The resolvable vault path/linktext inside an attachment entry — strips
 *  `[[ ]]`, a trailing `|alias`, and `#heading`/`^block` refs. Accepts both
 *  the new wikilink form and the legacy plain-path form. */
export function attachmentLinkPath(entry: string): string {
  let s = (entry ?? "").trim();
  const m = s.match(/^\[\[(.*)\]\]$/);
  if (m) s = m[1];
  return s.split("|")[0].split("#")[0].split("^")[0].trim();
}

/** File extensions Stashpad never surfaces in link/search (plugin-internal
 *  formats users don't link to). `.edtz` = Encrypted Templater; `.stashsec`
 *  (0.620.1) = a secure folder's encrypted note, named by its id only;
 *  `.stashatt` (0.630.0) = a secure folder's encrypted attached file. */
export const IGNORED_FILE_EXTENSIONS: ReadonlySet<string> = new Set(["edtz", "stashsec", "stashatt"]);
export function isIgnoredFileExtension(path: string): boolean {
  const m = path.match(/\.([^./]+)$/);
  return !!m && IGNORED_FILE_EXTENSIONS.has(m[1].toLowerCase());
}

/** Test a path against Obsidian's "Excluded files" entries
 *  (`userIgnoreFilters`): an entry wrapped in `/.../` is a regex; otherwise
 *  it's a path prefix. Lets our surfaces inherit the user's exclusion list
 *  so they manage it in one place. */
export function matchesObsidianIgnore(path: string, filters: string[] | undefined): boolean {
  if (!Array.isArray(filters)) return false;
  for (const raw of filters) {
    const f = (raw ?? "").trim();
    if (!f) continue;
    if (f.length > 2 && f.startsWith("/") && f.endsWith("/")) {
      try { if (new RegExp(f.slice(1, -1)).test(path)) return true; } catch { /* bad regex */ }
    } else if (path === f || path.startsWith(f.endsWith("/") ? f : f + "/")) {
      return true;
    }
  }
  return false;
}

/** 0.532.0: ONE double-quoted YAML scalar for hand-built frontmatter —
 *  newlines collapsed, then backslashes, then quotes (docs/security-findings.md:
 *  text-built YAML must escape backslashes too; a value ending in "\" otherwise
 *  turns the closing quote into \" and breaks the whole block). */
export function yamlQuote(v: string): string {
  return `"${v.replace(/[\r\n]+/g, " ").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Phase 2 (k), 0.653.0: a value for a text-built `key: value` line, left bare
 *  when YAML reads it back as the same text (a minted id, an ISO date) and
 *  double-quoted otherwise. `parent:` and `created:` were written bare, so a
 *  note id like `@smith2020` broke the new note's whole frontmatter, `#a`
 *  read back as null (the note was moved to Home), and a hand-edited
 *  `created` such as `a: b` or `x # y` broke or cut it. */
export function yamlScalar(v: string): string {
  return /^[A-Za-z0-9_][A-Za-z0-9_.:+-]*$/.test(v) && !/:$/.test(v) && !/^(null|true|false|yes|no|on|off|y|n)$/i.test(v)
    // 0.653.1 (phase 2 (k) round 2): and not number-shaped. Obsidian reads
    // frontmatter with YAML's core schema, so a bare `234e5` came back as
    // 23400000, `22e527` as Infinity (readId: null) and `0123` as 123: an older
    // id like that gave a reply or clone a parent no note has. All-digit ids
    // are quoted too, as numeric-id-quote.ts already does for existing notes.
    && !/^(?:[-+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][-+]?[0-9]+)?|0x[0-9a-fA-F]+|0o[0-7]+)$/.test(v)
    ? v
    : yamlQuote(v);
}

/** 0.273.1: the ONE way to flip a task's completion in frontmatter. Also
 *  stamps/clears `completedAt`, which the task timeline needs — before this,
 *  only the recurrence spawner recorded WHEN something was completed, so a
 *  timeline had a start for every bar and an end for almost none. Deliberately
 *  not in RESERVED_FRONTMATTER: `completed` itself isn't, and a stamp that
 *  outlives its flag (or vice versa) would be worse than both cloning together. */
export function writeCompletedFm(fm: Record<string, unknown>, on: boolean): void {
  if (on) { fm.completed = true; fm.completedAt = new Date().toISOString(); }
  else { delete fm.completed; delete fm.completedAt; }
}

/** Sift: the canonical Stashpad search match — all whitespace-split tokens
 *  must each appear (case-insensitive substring) somewhere in the haystack,
 *  in any order. Empty query matches everything. See docs/sift.md. Exported
 *  so simple inputs (e.g. the assignee picker) reuse it instead of
 *  re-implementing `includes`. */
export function siftMatch(query: string, haystack: string): boolean {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const hay = haystack.toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

/** 0.78.1: parse an author wikilink as Stashpad writes it into
 *  author / contributors / assignedTo / assignedBy frontmatter —
 *  `[[demo/_authors/Jane-743jcy.md|Jane Doe]]` → { id: "743jcy",
 *  name: "Jane Doe" }. The alias (after `|`) is the display name; if
 *  absent we de-slug the filename stem. Returns null when no id segment
 *  is present. Shared so main/view/panels parse identically. */
export function parseAuthorRef(raw: unknown): { id: string; name: string } | null {
  if (typeof raw !== "string") return null;
  const inner = raw.replace(/^\[\[/, "").replace(/\]\]$/, "");
  const [target, alias] = inner.split("|");
  const m = target.match(/_authors\/(.+?)-([a-z0-9]{4,12})(?:\.md)?$/i);
  if (!m) return null;
  const id = m[2];
  const name = (alias ?? "").trim() || m[1].replace(/-/g, " ").trim();
  return { id, name };
}

/** Read an assignee list (`assignedTo`) from frontmatter into
 *  {id,name}[]. Accepts an array of wikilinks or a single wikilink. */
export function parseAssignees(fm: Record<string, unknown> | null | undefined): Array<{ id: string; name: string }> {
  const raw = fm?.assignedTo;
  const arr = Array.isArray(raw) ? raw : (raw != null ? [raw] : []);
  const out: Array<{ id: string; name: string }> = [];
  for (const r of arr) { const p = parseAuthorRef(r); if (p) out.push(p); }
  return out;
}

/** Explicit instruction for what the post-`render()` block should do with
 *  the list scrollTop. Replaces the legacy quorum of flags
 *  (scrollToBottomOnNextRender, stickToListBottom, pendingScrollRestore,
 *  prevAtBottom/prevScroll inference). Every render() caller picks one;
 *  `preserve` is the default and the safe choice for any "data changed,
 *  user wasn't intending a viewport move" mutation.
 *
 *  See `docs/branches/scroll-rewrite-2.md` for the full rationale + the
 *  per-call-site assignment table.
 *
 *  Wired in incrementally:
 *  - 0.56.0: type introduced; render() accepts but ignores it.
 *  - 0.56.1: every caller passes an explicit policy.
 *  - 0.56.2: render() honours the policy alongside legacy flags.
 *  - 0.56.4+: legacy flags retired. */
export type ScrollPolicy =
  | { kind: "preserve" }
  | { kind: "pin-bottom"; until: "settle" | "next-user-input" }
  | { kind: "restore"; scrollTop: number }
  | { kind: "follow-cursor" }
  // `align` is passed straight to scrollIntoView({ block }), so it must be
  // one of its valid values — "start" means top. ("top" was a long-standing
  // typo that silently no-op'd; esbuild doesn't typecheck so it slipped by.)
  | { kind: "scroll-to-id"; id: StashpadId; align: "start" | "center" | "end" | "nearest" };

export interface ViewConfigState {
  focusId: StashpadId;
  /** Legacy; still written (derived) + read as the migration source. */
  timeFilter: TimeFilter;
  /** 0 = All time. Absent in pre-numeric state → migrate from `timeFilter`. */
  timeFilterCount?: number;
  timeFilterUnit?: TimeUnit;
  /** Frozen epoch-ms cutoff when the filter is ABSOLUTE; null/absent = relative. */
  timeFilterAnchor?: number | null;
}

export type LogEventType =
  | "create" | "delete" | "missing" | "parent_change" | "rename" | "reorder"
  | "complete" | "uncomplete"
  | "stash_export" | "stash_import"
  | "attachment_add" | "attachment_remove"
  | "palette_color_add" | "palette_color_remove"
  // 0.136.0: one-time move of legacy dedicated-archive contents into the
  // folder's own archive/ subfolder (per-folder archive overhaul).
  | "archive_migration"
  // 0.146.0: encryption / archive / trash lifecycle — previously surfaced only
  // as notifications; now also recorded in the per-folder action log.
  | "lock" | "unlock" | "archive" | "restore"
  // 0.227.0: a body edit that did NOT come from Stashpad — an external editor,
  // Obsidian's own editor, or sync. Recorded because these are exactly the
  // writes with no other trace: no command ran, so nothing else logs them, and
  // they are the ones you want to see when frontmatter drifts.
  | "external_edit"
  // 0.274.0: a body edit made THROUGH Stashpad's own editor (the edit modal /
  // split-save chokepoint). Distinct from `external_edit` (edited elsewhere) so
  // the activity heatmap can count "edited in Stashpad" as first-class work —
  // without it, in-app edits left no trace in the log at all.
  | "edit"
  // 0.317.0: an EXISTING note's reply link (`replyTo`) was set, changed or
  // removed after the fact (context menu / edit-surface chip) — distinct from
  // a reply created through the composer, which is a plain `create`.
  | "reply_link"
  // 0.276.0: a Stashpad note was OPENED/viewed. OPT-IN (settings.logNoteOpens,
  // default off) because opens are frequent and would bloat the log for users
  // who don't want view tracking. Feeds the activity heatmap's "Viewed" bucket.
  | "open"
  // 0.527.0: id housekeeping that rewrites no value — currently the quoting of
  // bare all-digit `id:` / `parent:` frontmatter (one-time sweep + Rebootstrap).
  // payload: { what, trigger, quoted, unsafe, failed?, scanned? }.
  | "id_maintenance";

export interface LogEvent {
  ts: string;
  type: LogEventType;
  id: StashpadId;
  payload?: Record<string, unknown>;
  /** Display name of whoever performed the action. Stamped automatically
   *  by StashpadLog.append() from the plugin's authorName setting; older
   *  log lines may lack this field, in which case readers should treat
   *  it as unknown. */
  author?: string;
}
