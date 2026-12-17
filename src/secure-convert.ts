// 0.637.0: secure folders step 9, "Convert to secure folder" (design §10).
// The pure half: what a converted note's sealed header holds, how note ids
// and sibling order carry over, how a `.stash` entry map (a plain subtree
// bundled the way Lock bundles it, a locked group, a deleted group) splits
// into notes and their files, and the words of the windows. No `obsidian`
// import: scripts/tests/secure-convert.test.ts runs it.
//
// The reading and writing is src/secure-convert-run.ts.
import { SECURE_HEADER_OWNED_KEYS, isSecureNoteId, type SecureNoteHeader } from "./secure-note-format";
import type { SecureFileRef } from "./secure-file-format";
import { secureTitleFromBody, SECURE_POSITION_STEP } from "./secure-tree";
import { withBodyTags, SECURE_MAX_TAG_LENGTH } from "./secure-tags";
import { ROOT_ID } from "./types";
import { readId } from "./id-service";
import { stripInlineMarkdown } from "./slug-service";

/** Where a converted folder keeps what it was before (still sealed with the
 *  same key): inside Replace key's `_old-key/` folder, so the secure folder's
 *  existing "Remove the old copy" removes it, and every secure-folder scan
 *  already leaves it alone. */
export const CONVERT_OLD_DIR = "converted";
/** Round 10: a locked file that changed after it was converted keeps its
 *  bytes but not its name (a title): `_changed-<random>.stashenc`, where it was. */
export const CONVERT_CHANGED_PREFIX = "_changed-";
/** Is `path` such a file in `folder` (its top, or its `trash/`)? */
export function isConvertedChangedCopy(folder: string, path: string): boolean {
  const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
  const p = (path ?? "").replace(/^\/+|\/+$/g, "");
  const rest = f ? (p.toLowerCase().startsWith(`${f.toLowerCase()}/`) ? p.slice(f.length + 1) : null) : p;
  // Blind review round 28: a folded folder's merged trash too (`trash/from-<name>/`).
  return rest !== null && /^(trash\/(from-[^/]+\/)*)?_changed-[a-z0-9]+\.stashenc$/i.test(rest);
}
/** The run's sealed journal at the folder's top (see secure-convert-run.ts). */
export const CONVERT_JOURNAL = ".stashconvert";

/** Is `path` one of the sealed old locked files a conversion parked in
 *  `<folder>/_old-key/converted/` (a `.stashenc` index or bundle, or a split
 *  group's `.stashpart`)? Not a plain file dropped into a secure folder. */
export function isConvertedOldCopy(folder: string, path: string): boolean {
  const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
  const p = (path ?? "").replace(/^\/+|\/+$/g, "");
  const base = `${f ? `${f}/` : ""}_old-key/${CONVERT_OLD_DIR}/`;
  if (!p.toLowerCase().startsWith(base.toLowerCase())) return false;
  const rest = p.slice(base.length);
  if (rest.split("/").some((s) => s === "" || s === "." || s === "..")) return false;
  return /\.(stashenc|stashpart|stashold)$/i.test(rest);
}

// ------------------------------------------- Stashpad's own records (round 10) ----

/** Does `v` (JSON values, searched four levels deep) name `folder` itself or
 *  a path in it? A note's path carries its title, so such a record is about
 *  the folder's notes. */
export function namesFolder(v: unknown, folder: string, depth = 0): boolean {
  const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
  if (!f) return false;
  // Round 15: a bare string equal to the folder's path may be anything (a
  // note titled like a top-level folder): only a path IN it counts, or a
  // `folder` field naming it.
  if (typeof v === "string") return v.startsWith(`${f}/`);
  if (depth >= 4 || !v || typeof v !== "object") return false;
  if (!Array.isArray(v)) {
    const fd = (v as Record<string, unknown>).folder;
    if (typeof fd === "string" && fd.replace(/^\/+|\/+$/g, "") === f) return true;
  }
  const vals = Array.isArray(v) ? v : Object.values(v as Record<string, unknown>);
  return vals.some((x) => namesFolder(x, f, depth + 1));
}

/** A JSON-lines text without the lines that name `folder` (a line that isn't
 *  JSON is kept as it is). Null when no line goes. */
export function jsonlWithoutFolder(text: string, folder: string): string | null {
  const lines = (text ?? "").split("\n");
  let gone = 0;
  const keep = lines.filter((l) => {
    if (!l.trim()) return true;
    let v: unknown;
    try { v = JSON.parse(l); } catch { return true; }
    if (namesFolder(v, folder)) { gone++; return false; }
    return true;
  });
  return gone ? keep.join("\n") : null;
}

/** Blind review round 55: does a line (or an entry) of a plain-text log
 *  (errors.log, the debug trace) name a path in `folder`? As in namesFolder,
 *  the folder's own bare path doesn't count (a title may equal it); a path in
 *  it does, anywhere in the text (a system error quotes the whole path on
 *  disk, with backslashes on Windows; a trace line quotes it in JSON, so the
 *  JSON-escaped forms too). A path in another folder of the same name
 *  (`Other/<name>/…`) counts as well: dropping a log line too many is
 *  harmless. */
export function textNamesFolder(text: string, folder: string): boolean {
  const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
  if (!f || !text) return false;
  const json = (s: string): string => JSON.stringify(s).slice(1, -1);
  const win = `${f.replace(/\//g, "\\")}\\`;
  return [`${f}/`, `${json(f)}/`, win, json(win)].some((needle) => text.includes(needle));
}

/** A plain-text log without what names a path in `folder`: whole lines
 *  (`"lines"`: the debug trace) or whole entries (`"entries"`: errors.log,
 *  whose entries start with a `<ISO time> · ` header, normally a blank line
 *  apart; two errors logged at once into a new file can be glued together
 *  with no separator, so each header starts an entry wherever it is). Kept
 *  entries keep their text as it was. Null when nothing goes. */
export function textLogWithoutFolder(text: string, folder: string, unit: "lines" | "entries"): string | null {
  const t = text ?? "";
  if (unit === "lines") {
    const parts = t.split("\n");
    const keep = parts.filter((p) => !textNamesFolder(p, folder));
    return keep.length === parts.length ? null : keep.join("\n");
  }
  const starts = [0];
  const re = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z · /g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t)) !== null) if (m.index > 0) starts.push(m.index);
  const parts = starts.map((s, i) => t.slice(s, starts[i + 1] ?? t.length));
  const keep = parts.filter((p) => !textNamesFolder(p, folder));
  return keep.length === parts.length ? null : keep.join("").replace(/\s+$/, "");
}

/** Settings (or a saved backup of them) without the entries about `folder`
 *  that the switch to a secure folder drops: locked notes and their titles,
 *  pins, the re-lock watch, sent text, append targets, drafts, a pending
 *  "Encrypt again", and a focus timer on one of its notes. Null when nothing
 *  in them is about it. Everything else is kept as it is. */
/** Round 16: a JSON record file (Stashpad's rename logs and migration
 *  journals: `{ …, renames|moves: [{ from, to, … }] }`, or an id → record
 *  map like the integrity state) without the records that name `folder`: in
 *  a top-level array, in each array-valued key, or as entries of a map whose
 *  values are all records. Null when nothing goes. */
export function jsonWithoutFolderRecords(v: unknown, folder: string): unknown {
  const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
  if (!f || !v || typeof v !== "object") return null;
  const filterArr = (arr: unknown[]): unknown[] | null => { const keep = arr.filter((x) => !namesFolder(x, f)); return keep.length === arr.length ? null : keep; };
  if (Array.isArray(v)) return filterArr(v);
  const obj = v as Record<string, unknown>;
  const vals = Object.values(obj);
  if (vals.length && vals.every((x) => !!x && typeof x === "object" && !Array.isArray(x))) {
    const out: Record<string, unknown> = {};
    let gone = false;
    for (const [k, x] of Object.entries(obj)) { if (namesFolder(x, f)) gone = true; else out[k] = x; }
    return gone ? out : null;
  }
  const out: Record<string, unknown> = { ...obj };
  let changed = false;
  for (const [k, x] of Object.entries(obj)) {
    if (!Array.isArray(x)) continue;
    const n = filterArr(x);
    if (n) { out[k] = n; changed = true; }
  }
  return changed ? out : null;
}

/** The settings keys settingsWithoutFolder may change. */
export const SETTINGS_KEYS_ABOUT_FOLDER: readonly string[] = [
  "lockedSubtrees", "pinnedNotes", "reEncryptWatch", "lastSubmitted", "draftAppendTargets",
  "encryptionPendingFolders", "composerDrafts", "focusTimer", "noteTemplates",
];
export function settingsWithoutFolder(core: Record<string, unknown>, folder: string, opts: {
  /** Blind review round 59: for a saved COPY of settings (backups, the
   *  data.json.* copies): its drafts for the folder go even with text, since
   *  the live draft (kept) is the person's copy and an old backup's one
   *  would only keep a note's text and title in plain. */
  copy?: boolean;
} = {}): Record<string, unknown> | null {
  const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
  if (!f || !core || typeof core !== "object") return null;
  const inside = (p: unknown): boolean => typeof p === "string" && (p.replace(/^\/+|\/+$/g, "") === f || p.replace(/^\/+/, "").startsWith(`${f}/`));
  const out: Record<string, unknown> = { ...core };
  let changed = false;
  const listBy = (key: string, about: (e: Record<string, unknown>) => boolean): void => {
    const v = out[key];
    if (!Array.isArray(v)) return;
    const keep = v.filter((e) => !(e && typeof e === "object" && about(e as Record<string, unknown>)));
    if (keep.length !== v.length) { out[key] = keep; changed = true; }
  };
  const mapBy = (key: string, about: (k: string, e: unknown) => boolean): void => {
    const v = out[key];
    if (!v || typeof v !== "object" || Array.isArray(v)) return;
    const keep: Record<string, unknown> = {};
    let gone = false;
    for (const [k, e] of Object.entries(v as Record<string, unknown>)) { if (about(k, e)) gone = true; else keep[k] = e; }
    if (gone) { out[key] = keep; changed = true; }
  };
  listBy("lockedSubtrees", (e) => inside(e.folder) || inside(e.blob));
  listBy("pinnedNotes", (e) => inside(e.folder));
  listBy("reEncryptWatch", (e) => inside(e.folder));
  for (const k of ["lastSubmitted", "encryptionPendingFolders"]) mapBy(k, (key) => inside(key));
  // Round 24: another folder's composer may append to a note in this one: the
  // target's path (a title) and label are about this folder too.
  mapBy("draftAppendTargets", (key, e) => inside(key) || (!!e && typeof e === "object" && (inside((e as Record<string, unknown>).folder) || inside((e as Record<string, unknown>).path))));
  // Round 19: a folder's note template (a path, often a note in it: a title).
  mapBy("noteTemplates", (key, e) => inside(key) || inside(e));
  // Round 17: a draft with text of the person's own is never dropped (it may
  // have arrived from another device after the look, or been typed during
  // the run): it stays, listed under Drafts, until they send or discard it.
  // An empty one (an edit draft still carries the note's markdown and title)
  // goes.
  mapBy("composerDrafts", (_k, e) => {
    if (!e || typeof e !== "object") return false;
    const d = e as Record<string, unknown>;
    return inside(d.folder) && (!!opts.copy || !(d.sealed || (typeof d.text === "string" && d.text.trim())));
  });
  const ft = out.focusTimer as Record<string, unknown> | null | undefined;
  if (ft && typeof ft === "object" && (inside(ft.folder) || inside(ft.path))) { out.focusTimer = null; changed = true; }
  return changed ? out : null;
}

/** Frontmatter keys a converted note's `fm` never carries: the header holds
 *  them (or they would name other notes in the clear), and `task` becomes the
 *  "task" tag, as a secure note marks a task. */
const DROP_FM = new Set<string>([...SECURE_HEADER_OWNED_KEYS, "tags", "task", "constructor", "prototype"]);
// (Blind review round 7: a note's own `title:` property is the person's data
// and stays in `fm`; the sealed header's title is worked out from the text.)

/** `v` as plain JSON values only (a YAML date becomes its ISO text; functions
 *  and undefined go), or undefined when nothing is left. */
function jsonOnly(v: unknown): unknown {
  if (v === undefined || typeof v === "function" || typeof v === "symbol") return undefined;
  try {
    const s = JSON.stringify(v);
    return s === undefined ? undefined : JSON.parse(s) as unknown;
  } catch { return undefined; }
}

/** Keys Stashpad itself writes on a plain note that the sealed header
 *  re-expresses (or that only name other notes): dropped. */
const STASHPAD_OWNED_FM = new Set<string>(["id", "parent", "position", "created", "modified", "attachments", "parentLink", "children", "okfParent", "okfChildren"]);

/** A free "<key> (kept)" name for a value of the person's own that can't
 *  stay under its own name (blind review round 8). */
function keptName(k: string, taken: (n: string) => boolean): string {
  let n = `${k} (kept)`;
  for (let i = 2; taken(n); i++) n = `${k} (kept ${i})`;
  return n;
}

/** Round 45: the plain list's task test for one tag (types.ts fmHasTag: a
 *  string, one leading "#" dropped, compared exactly). */
function plainListTask(x: unknown): boolean {
  return typeof x === "string" && x.replace(/^#/, "") === "task";
}

/** Does `tags` hold something secureTagsFrom can't keep (a value that isn't
 *  text or a number, or a tag too long for a secure note)? */
function tagsLossy(t: unknown): boolean {
  if (t == null) return false;
  // secureTagsFrom reads only a list or a string: anything else is lost there.
  if (!Array.isArray(t) && typeof t !== "string") return true;
  const raw: unknown[] = Array.isArray(t) ? t : t.split(/[,\s]+/);
  // Blind review round 31: two tags differing only in case become one secure
  // tag (as first seen): the other spelling would be lost.
  const spelled = new Map<string, string>();
  return raw.some((x) => {
    if (x == null || x === "") return false;
    if (typeof x !== "string" && typeof x !== "number") return true;
    const tag = String(x).trim().replace(/^#+/, "").normalize("NFC");
    if ([...tag].length > SECURE_MAX_TAG_LENGTH) return true;
    if (!tag) return false;
    // Round 44: "Task" in another case isn't a task in the plain list (its
    // test is exact): left out of the secure tags (which read any case as
    // one), so kept here. Round 45: the plain list's own test (one leading
    // "#" dropped, nothing trimmed) decides.
    if (tag.toLowerCase() === "task" && !plainListTask(x)) return true;
    const k = tag.toLowerCase();
    const was = spelled.get(k);
    if (was !== undefined && was !== tag) return true;
    spelled.set(k, tag);
    return false;
  });
}

/** Blind review round 31: does a note's frontmatter block hold a YAML comment
 *  (`# …` at a line's start, or after a space)? Parsing drops them, so the
 *  block is kept as written. Round 38: quotes aren't taken into account (an
 *  apostrophe in a value, `it's done # Bob's call`, hid a real comment): a
 *  `#` after a space inside a quoted value only keeps an extra copy. */
export function yamlHasComment(raw: string): boolean {
  for (const line of (raw ?? "").split(/\r?\n/)) if (/(^|\s)#/.test(line)) return true;
  return false;
}
/** The raw frontmatter block of a note's text (between its `---` lines), or null. */
export function rawFrontmatterOf(text: string): string | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text ?? "");
  return m ? m[1] : null;
}

/** The note's frontmatter minus what the header holds itself. Round 8: a
 *  value of the person's own is never dropped. One under a name the sealed
 *  header uses (`files`, `bodyTags`), or that an object can't safely hold
 *  (`__proto__`, `constructor`, `prototype`), is kept as "<name> (kept)";
 *  tags that can't become secure tags, and a `task:` that isn't true or
 *  false, are kept the same way, as they were. */
export function secureFmFrom(fm: Record<string, unknown>, rawWithComments?: string): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
  const src = fm ?? {};
  const has = (n: string): boolean => Object.prototype.hasOwnProperty.call(src, n) || Object.prototype.hasOwnProperty.call(out, n);
  for (const [k, v] of Object.entries(src)) {
    if (STASHPAD_OWNED_FM.has(k)) continue;
    const j = jsonOnly(v);
    if (j === undefined) continue;
    if (k === "tags") { if (tagsLossy(v)) out[keptName(k, has)] = j; continue; }
    if (k === "task") { if (v !== true && v !== false && v != null) out[keptName(k, has)] = j; continue; }
    // Blind review round 48: the plain list counts any non-empty `completed`
    // as done (a date, "yes"); the secure list only `true`: done stays done,
    // and the value as written is kept.
    if (k === "completed" && v && v !== true) { out.completed = true; out[keptName(k, has)] = j; continue; }
    out[DROP_FM.has(k) ? keptName(k, has) : k] = j;
  }
  // Round 31: comments in the block (parsing drops them), kept as written.
  if (rawWithComments) out[keptName("frontmatter", has)] = rawWithComments;
  // A plain object again (the header is compared as JSON; no prototype keys).
  return { ...out };
}

/** The note's own tags: its frontmatter `tags` (a list, or one string of
 *  comma- or space-separated tags; a leading `#` dropped), plus "task" when
 *  the note is a task (`task: true`). Each once, case kept as first seen. */
export function secureTagsFrom(fm: Record<string, unknown>): string[] {
  const raw: unknown[] = [];
  const t = fm?.tags;
  if (Array.isArray(t)) raw.push(...t);
  else if (typeof t === "string") raw.push(...t.split(/[,\s]+/));
  if (fm?.task === true) raw.push("task");
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of raw) {
    if (typeof x !== "string" && typeof x !== "number") continue;
    const tag = String(x).trim().replace(/^#+/, "").normalize("NFC");
    if (!tag || [...tag].length > SECURE_MAX_TAG_LENGTH) continue;
    // Round 44: see tagsLossy: only what the plain list calls a task is one.
    if (tag.toLowerCase() === "task" && !plainListTask(x)) continue;
    const k = tag.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(tag);
  }
  return out;
}

/** A created / modified value as text: ISO text kept, a number (epoch ms)
 *  turned into ISO, anything else null. */
function timeText(v: unknown): string | null {
  if (typeof v === "string" && v.trim()) return v.trim();
  if (typeof v === "number" && Number.isFinite(v)) {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  if (v instanceof Date && !Number.isNaN(v.getTime())) return v.toISOString();
  return null;
}

/** The sealed header for one converted note. `fm`, `body`: the note as it
 *  was. `id`, `parent`: already mapped (secureIdFor / parentFor). */
export function secureHeaderFor(n: {
  fm: Record<string, unknown>; body: string; id: string; parent: string;
  /** Round 31: the frontmatter block as written, when it has comments. */
  rawFm?: string;
  position?: number; files: readonly SecureFileRef[]; now: string;
}): SecureNoteHeader {
  const created = timeText(n.fm?.created) ?? n.now;
  const modified = timeText(n.fm?.modified);
  const h: SecureNoteHeader = {
    v: 1, id: n.id, parent: n.parent, created,
    title: secureTitleFromBody(n.body),
    tags: secureTagsFrom(n.fm ?? {}),
    links: [],
    attachments: n.files.map((f) => f.id),
    fm: secureFmFrom(n.fm ?? {}, n.rawFm),
  };
  if (modified) h.modified = modified;
  if (n.position !== undefined && Number.isFinite(n.position)) h.position = n.position;
  if (n.files.length) h.files = [...n.files];
  return withBodyTags(h, n.body);
}

/** One place's note ids (the folder's notes, or its trash): ids handed out so
 *  far, and what each old id became (the first note with that id wins, as the
 *  importer does). */
export interface IdSpace { taken: Set<string>; remap: Map<string, string>; }
export function newIdSpace(): IdSpace { return { taken: new Set(), remap: new Map() }; }

/** The id a converted note gets: its own when a secure note can use it and
 *  nothing has it yet, else a fresh one. `mint` makes candidates. `avoid`:
 *  ids of another place it mustn't share either (a deleted note never takes a
 *  live note's id, or its restore would be skipped as "taken"). */
export function secureIdFor(oldId: string | null, space: IdSpace, mint: () => string, avoid?: ReadonlySet<string>): string {
  const free = (c: string): boolean => isSecureNoteId(c) && !space.taken.has(c) && !avoid?.has(c);
  if (oldId && free(oldId)) {
    space.taken.add(oldId);
    return oldId;
  }
  for (let i = 0; i < 50; i++) {
    const c = mint();
    if (free(c)) { space.taken.add(c); return c; }
  }
  throw new Error("Couldn't make a new note id.");
}

/** The parent a converted note points at: the note it was under, as mapped
 *  (`lookups`, nearest first: the same bundle, then the place, then the
 *  folder's notes for a deleted note), ROOT for a top-level note. A parent
 *  that was never seen keeps its id when a secure note could have it (the
 *  secure tree hangs a note whose parent isn't there off ROOT anyway). */
export function parentFor(fmParent: unknown, lookups: readonly ReadonlyMap<string, string>[]): string {
  const p = readId(fmParent);
  if (!p || p === ROOT_ID || p === "null") return ROOT_ID;
  for (const m of lookups) { const hit = m.get(p); if (hit) return hit; }
  return isSecureNoteId(p) ? p : ROOT_ID;
}

/** A note's position from the plain order sidecar: its place in its parent's
 *  list, one step apart, so later moves can go between two notes. Undefined
 *  for a note not in the list (it sorts after the listed ones, by created
 *  time, as it did before). */
export function positionFrom(order: readonly string[] | null | undefined, oldId: string | null): number | undefined {
  if (!order || !oldId) return undefined;
  const i = order.indexOf(oldId);
  return i < 0 ? undefined : (i + 1) * SECURE_POSITION_STEP;
}

/** Round 19: a note's title as the plain list sorts it (view.ts titleForNode):
 *  its first heading, wherever it is, else its first non-empty line (within
 *  the first 200 characters), inline Markdown stripped. "" when neither. */
export function plainListTitle(body: string): string {
  const text = body ?? "";
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const h = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line);
    if (h && h[1].trim()) return stripInlineMarkdown(h[1].trim());
  }
  const first = text.slice(0, 200).split(/\r?\n/).map((x) => x.trim()).find(Boolean);
  return first ? stripInlineMarkdown(first) : "";
}

/** Round 19: an attachment-split log (`<folder>/archive/_originals/<date>/
 *  split-*.json`: `{ entries: [{ copies: [{ folder, path, notes }] }] }`)
 *  without the copies made for `folder` (their note paths are titles). The
 *  rest of each entry stays: it's another folder's recovery record. Null
 *  when nothing changes. */
export function splitLogWithoutFolder(v: unknown, folder: string): unknown {
  const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
  if (!f || !v || typeof v !== "object" || Array.isArray(v)) return null;
  const log = v as { entries?: unknown };
  if (!Array.isArray(log.entries)) return null;
  let changed = false;
  const entries = log.entries.map((e) => {
    if (!e || typeof e !== "object" || !Array.isArray((e as { copies?: unknown }).copies)) return e;
    const copies = (e as { copies: unknown[] }).copies;
    const keep = copies.filter((c) => !namesFolder(c, f));
    if (keep.length === copies.length) return e;
    changed = true;
    return { ...(e as Record<string, unknown>), copies: keep };
  });
  return changed ? { ...(v as Record<string, unknown>), entries } : null;
}

/** What orders a note among its siblings in the plain list. */
export interface SiblingKeys { id: string; created: string; modified: string; title: string }
/** A locked note's place in the plain list: after `prevSibling` (null: first),
 *  as the list draws its placeholder. `lockedAt` (ms) orders two locked notes
 *  anchored to the same sibling. */
export interface LockedRootPlace { rootId: string; parent: string; prevSibling: string | null; lockedAt: number }
export interface SiblingPlannerInput {
  /** The saved manual order of `parent`'s children (old ids). */
  order: (parent: string) => readonly string[];
  /** `parent`'s sort mode in the plain list ("manual" when none). */
  mode: (parent: string) => string;
  /** The folder's plain notes directly under `parent`, known before the run. */
  plainKids: (parent: string) => readonly SiblingKeys[];
  lockedRoots: readonly LockedRootPlace[];
}

const SORT_MODES = new Set(["created-asc", "created-desc", "modified-asc", "modified-desc", "title-az", "title-za"]);
let siblingCollator: Intl.Collator | null = null;
/** Created time, then id: the plain tree's order before a mode or a saved order applies. */
function baseSiblingCmp(a: SiblingKeys, b: SiblingKeys): number {
  return String(a.created || "").localeCompare(String(b.created || "")) || String(a.id).localeCompare(String(b.id));
}
/** The plain list's sort modes (view-sort.ts compareForSort), on SiblingKeys. */
function modeSiblingCmp(mode: string, a: SiblingKeys, b: SiblingKeys): number {
  switch (mode) {
    case "created-asc": return String(a.created || "").localeCompare(String(b.created || ""));
    case "created-desc": return String(b.created || "").localeCompare(String(a.created || ""));
    case "modified-asc": case "modified-desc": {
      const ma = String(a.modified || a.created || ""), mb = String(b.modified || b.created || "");
      return mode === "modified-asc" ? ma.localeCompare(mb) : mb.localeCompare(ma);
    }
    case "title-az": case "title-za": {
      siblingCollator ??= new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
      return mode === "title-az" ? siblingCollator.compare(a.title, b.title) : siblingCollator.compare(b.title, a.title);
    }
    default: return 0;
  }
}

/** Blind review round 9: each converted note's position among its siblings,
 *  so the secure list (positions only, no sort modes) shows them in the order
 *  the plain list did. Manual parents: the saved order, unlisted notes after
 *  it by created time, and each locked note after its `prevSibling` (as the
 *  plain list draws it: the saved order leaves locked notes out once anything
 *  there is reordered). Parents with a sort mode: that sort, with a locked
 *  note (its keys known only once its group is read) slotted between the
 *  neighbours it sorts between. Round 10: a locked note the plain list
 *  places (its place recorded) goes where that list draws it: before the
 *  first note created after it. Positions are fixed once given, so a note
 *  written later never moves one written earlier. */
export class SiblingPlanner {
  private manualAt = new Map<string, Map<string, number>>();
  private sortedAt = new Map<string, { k: SiblingKeys; pos: number }[]>();
  /** Round 13: id → position for each sorted parent (a list scan per note was
   *  the square of a big flat folder). */
  private sortedPos = new Map<string, Map<string, number>>();
  constructor(private inp: SiblingPlannerInput) {}

  positionFor(parent: string, k: SiblingKeys): number | undefined {
    const mode = this.inp.mode(parent);
    if (!SORT_MODES.has(mode)) return k.id ? this.manual(parent).get(k.id) : undefined;
    return this.sorted(parent, mode, k);
  }

  private manual(parent: string): Map<string, number> {
    const hit = this.manualAt.get(parent);
    if (hit) return hit;
    const roots = this.inp.lockedRoots.filter((r) => r.parent === parent);
    const rootIds = new Set(roots.map((r) => r.rootId));
    const kids = this.inp.plainKids(parent);
    const kidIds = new Set(kids.map((k) => k.id));
    const order = this.inp.order(parent);
    const at = new Map<string, number>();
    order.forEach((id, i) => { if (!at.has(id)) at.set(id, i); });
    // The saved order's ids first, in its order; the rest by created time.
    // An id in the saved order that's no plain note here and no locked note
    // with a known place is a note inside a locked group (its parent locked
    // with it), or a locked note whose place wasn't recorded: kept at its slot.
    const extra = order.filter((id) => !kidIds.has(id) && !rootIds.has(id));
    const extraSet = new Set(extra);
    const items: SiblingKeys[] = [...kids, ...extra.map((id) => ({ id, created: "", modified: "", title: "" }))]
      .sort(baseSiblingCmp);
    const seen = new Set<string>();
    const seq: string[] = items
      .map((k, i) => ({ k, i }))
      .sort((x, y) => {
        const px = at.get(x.k.id) ?? Infinity, py = at.get(y.k.id) ?? Infinity;
        return px === py ? x.i - y.i : (px < py ? -1 : 1);
      })
      .map((x) => x.k.id)
      .filter((id) => (seen.has(id) ? false : (seen.add(id), true)));
    // Locked notes after their left neighbour, chain-resolving (one may be
    // anchored to another locked note), newest first so two sharing an
    // anchor end oldest-nearest; an anchor that's gone puts it last.
    const pending = roots.filter((r) => !seen.has(r.rootId))
      .map((r, i) => ({ r, i }))
      .sort((x, y) => (x.r.lockedAt === y.r.lockedAt ? x.i - y.i : (y.r.lockedAt > x.r.lockedAt ? 1 : -1)))
      .map((x) => x.r);
    // Round 15: the same passes as the plain list, on a linked list (an
    // indexOf and a splice per insert made a long chain of locked notes, each
    // after the one before, worse than the square of their number).
    const HEAD = "\u0000head";
    const next = new Map<string, string | null>();
    next.set(HEAD, seq[0] ?? null);
    seq.forEach((id, i) => next.set(id, seq[i + 1] ?? null));
    const insertAfter = (at: string, id: string): void => { next.set(id, next.get(at) ?? null); next.set(at, id); };
    let progress = true;
    let left = pending;
    while (left.length && progress) {
      progress = false;
      const keep: LockedRootPlace[] = [];
      for (const r of left) {
        // Round 37: a left neighbour that isn't on the plain list (an id the
        // saved order still holds for a note deleted or moved since) is
        // gone there: the locked note goes last, as the plain list puts it.
        const at = r.prevSibling == null ? HEAD : (next.has(r.prevSibling) && r.prevSibling !== HEAD && !extraSet.has(r.prevSibling) ? r.prevSibling : null);
        if (at === null || next.has(r.rootId)) { if (at === null) keep.push(r); continue; }
        insertAfter(at, r.rootId);
        progress = true;
      }
      left = keep;
    }
    const ordered: string[] = [];
    for (let cur = next.get(HEAD) ?? null; cur !== null; cur = next.get(cur) ?? null) ordered.push(cur);
    for (const r of left) if (!next.has(r.rootId)) ordered.push(r.rootId);
    const m = new Map<string, number>();
    ordered.forEach((id, i) => { if (!m.has(id)) m.set(id, (i + 1) * SECURE_POSITION_STEP); });
    this.manualAt.set(parent, m);
    return m;
  }

  private sorted(parent: string, mode: string, k: SiblingKeys): number {
    const cmp = (a: SiblingKeys, b: SiblingKeys): number => modeSiblingCmp(mode, a, b) || baseSiblingCmp(a, b);
    let list = this.sortedAt.get(parent);
    if (!list) {
      // Round 10: as the plain list draws a sorted parent (view.ts): its notes
      // in the mode's order, each locked note (oldest first) put before the
      // first note created after it, the rest at the end.
      const roots = this.inp.lockedRoots.filter((r) => r.parent === parent)
        .map((r, i) => ({ r, i }))
        .sort((x, y) => (x.r.lockedAt === y.r.lockedAt ? x.i - y.i : (x.r.lockedAt < y.r.lockedAt ? -1 : 1)))
        .map((x) => x.r);
      const rootKeys = (r: LockedRootPlace): SiblingKeys => ({
        id: r.rootId, created: Number.isFinite(r.lockedAt) ? new Date(r.lockedAt).toISOString() : "", modified: "", title: "",
      });
      const seq: SiblingKeys[] = [];
      let pi = 0;
      for (const x of [...this.inp.plainKids(parent)].sort(cmp)) {
        const t = Date.parse(x.created);
        const at = Number.isFinite(t) ? t : 0;
        while (pi < roots.length && roots[pi].lockedAt <= at) seq.push(rootKeys(roots[pi++]));
        seq.push(x);
      }
      while (pi < roots.length) seq.push(rootKeys(roots[pi++]));
      list = seq.map((x, i) => ({ k: x, pos: (i + 1) * SECURE_POSITION_STEP }));
      this.sortedAt.set(parent, list);
      const m = new Map<string, number>();
      for (const e of list) if (e.k.id && !m.has(e.k.id)) m.set(e.k.id, e.pos);
      this.sortedPos.set(parent, m);
    }
    const byId = this.sortedPos.get(parent)!;
    if (k.id) { const hit = byId.get(k.id); if (hit !== undefined) return hit; }
    // Round 19: where it goes by binary search (the list is kept in order).
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cmp(list[mid].k, k) <= 0) lo = mid + 1; else hi = mid; }
    const i = lo;
    const pos = !list.length ? SECURE_POSITION_STEP
      : i === 0 ? list[0].pos - SECURE_POSITION_STEP
        : i === list.length ? list[i - 1].pos + SECURE_POSITION_STEP
          : (list[i - 1].pos + list[i].pos) / 2;
    list.splice(i, 0, { k, pos });
    if (k.id && !byId.has(k.id)) byId.set(k.id, pos);
    return pos;
  }
}

/** 0.648.0 (blind review C2-2): the plain list's saved sibling order
 *  (`.stashpad-order.json`: parent id → child ids), read STRICTLY: null when
 *  the text isn't a JSON object, so the run refuses instead of quietly
 *  converting in created-time order (OrderStore.load falls back silently, and
 *  the file is removed after the switch: the order would be lost). Inside it,
 *  the same rules as OrderStore.load: a parent whose value isn't a list is
 *  skipped, ids are read as text (a number as its digits, readId), empty ones
 *  dropped. */
export function parseOrderSidecar(text: string): Record<string, string[]> | null {
  // An empty file holds no order (nothing to lose), as no file doesn't.
  if (!text.trim()) return Object.create(null) as Record<string, string[]>;
  let v: unknown;
  try { v = JSON.parse(text); } catch { return null; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  // No prototype: a key like "__proto__" or "constructor" is just a key.
  const out = Object.create(null) as Record<string, string[]>;
  for (const [k, list] of Object.entries(v as Record<string, unknown>)) {
    if (!Array.isArray(list)) continue;
    const ids: string[] = [];
    for (const x of list) { const id = readId(x); if (id !== null && id !== "") ids.push(id); }
    out[k] = ids;
  }
  return out;
}

/** 0.648.0 (C2-2): the plain list's per-parent sort modes
 *  (`.stashpad-sort.json`), read strictly like parseOrderSidecar (null when
 *  the text isn't a JSON object). Only the modes in `valid` are kept, as
 *  SortStore.load does. */
export function parseSortSidecar(text: string, valid: readonly string[]): Record<string, string> | null {
  if (!text.trim()) return Object.create(null) as Record<string, string>;
  let v: unknown;
  try { v = JSON.parse(text); } catch { return null; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const out = Object.create(null) as Record<string, string>;
  for (const [k, m] of Object.entries(v as Record<string, unknown>)) if (typeof m === "string" && valid.includes(m)) out[k] = m;
  return out;
}

// ------------------------------------------------------------ bundles ----

/** Same pattern the bundle builder rewrites (stash-package.ts), linear. */
const EMBED_RE = /!\[\[(?=[^[\]|]*[^\s[\]|])([^[\]|]+)(?:\|[^[\]]+)?\]\]/g;

export interface BundleNote {
  /** The `notes/<name>` entry. */
  entry: string;
  fm: Record<string, unknown>;
  body: string;
  /** Bundle names (`attachments/<name>`) this note uses, in order of use. */
  attachments: string[];
  /** Indexes of `companions/<i>` that belong to this note (Edit History etc.). */
  companions: number[];
  /** Round 31: its frontmatter block as written, when it holds comments. */
  rawFm?: string;
}

export interface ParsedBundle {
  notes: BundleNote[];
  /** Ids the manifest names as the bundle's top notes. */
  rootIds: string[];
  /** `companions/<i>` → its original file name. */
  companionNames: Map<number, string>;
  /** Companions of an ATTACHMENT, by the attachment's bundle name. */
  attachmentCompanions: Map<string, number[]>;
  /** Attachments no note uses (they go on the bundle's first top note). */
  unused: string[];
  /** Where each attachment was read from (lock and trash bundles record it),
   *  and the folder the bundle's notes came from. */
  origins: Map<string, string>;
  sourceFolder: string;
  /** 0.707.3: it holds earlier versions of its notes (left out of `companions`). */
  history: boolean;
}

/** Is `name` (an `attachments/<name>` entry that is a NOTE, embedded with
 *  `![[…]]`) one of this bundle's own notes? Only when a note of that name is
 *  in the bundle AND, where the bundle recorded it, the attachment was read
 *  from that very note's place. A same-named note from elsewhere (Lock may
 *  have removed it, so this is its only copy) is not (blind review round 7). */
export function embedIsOwnNote(b: Pick<ParsedBundle, "origins" | "sourceFolder">, entries: Readonly<Record<string, Uint8Array>>, name: string): boolean {
  if (!entries[`notes/${name}`]) return false;
  const origin = b.origins.get(name);
  if (!origin) return true;
  const src = (b.sourceFolder ?? "").replace(/^\/+|\/+$/g, "");
  return origin === (src ? `${src}/${name}` : name);
}

const dec = new TextDecoder();

/** The bundle name a link or frontmatter entry points at, when it's one of
 *  the bundle's attachments. */
function attachmentNameIn(ref: string, have: ReadonlySet<string>): string | null {
  let r = ref.trim().replace(/^!?\[\[/, "").replace(/\]\]$/, "").split("|")[0].split("#")[0].trim();
  if (have.has(r)) return r;
  r = r.slice(r.lastIndexOf("/") + 1);
  return have.has(r) ? r : null;
}

/** Split a `.stash` entry map into notes. `split(text)` parses a note's
 *  frontmatter (stash-package's splitFrontmatter: Obsidian's YAML). Throws
 *  when it isn't a note package (no `manifest.json`). */
export function parseBundle(entries: Readonly<Record<string, Uint8Array>>, split: (text: string) => { fm: Record<string, unknown>; body: string }): ParsedBundle {
  const mBytes = entries["manifest.json"];
  if (!mBytes) throw new Error("It isn't a group of notes.");
  let manifest: { rootIds?: unknown; companions?: unknown; attachmentCompanions?: unknown; attachmentOrigins?: unknown; sourceFolder?: unknown };
  try { manifest = JSON.parse(dec.decode(mBytes)) as typeof manifest; }
  catch { throw new Error("Its list of contents couldn't be read."); }
  const have = new Set<string>();
  for (const name of Object.keys(entries)) if (name.startsWith("attachments/")) have.add(name.slice("attachments/".length));
  const companionNames = new Map<number, string>();
  let history = false;
  const byStem = new Map<string, number[]>();
  const attachmentCompanions = new Map<string, number[]>();
  const rec = (x: unknown): Record<string, unknown> | null => (x && typeof x === "object" && !Array.isArray(x) ? x as Record<string, unknown> : null);
  for (const c of Array.isArray(manifest.companions) ? manifest.companions : []) {
    const r = rec(c);
    if (!r || typeof r.i !== "number" || typeof r.noteStem !== "string") continue;
    // 0.707.2: a note's versions aren't a file beside it; they stay in the old locked file.
    if (r.history === true) { history = true; continue; }
    if (!entries[`companions/${r.i}`]) continue;
    companionNames.set(r.i, typeof r.name === "string" ? r.name : `history-${r.i}`);
    byStem.set(r.noteStem, [...(byStem.get(r.noteStem) ?? []), r.i]);
  }
  for (const c of Array.isArray(manifest.attachmentCompanions) ? manifest.attachmentCompanions : []) {
    const r = rec(c);
    if (!r || typeof r.i !== "number" || typeof r.attName !== "string") continue;
    if (!entries[`companions/${r.i}`]) continue;
    companionNames.set(r.i, typeof r.name === "string" ? r.name : `history-${r.i}`);
    attachmentCompanions.set(r.attName, [...(attachmentCompanions.get(r.attName) ?? []), r.i]);
  }
  const notes: BundleNote[] = [];
  const used = new Set<string>();
  for (const name of Object.keys(entries).sort()) {
    if (!name.startsWith("notes/") || !name.endsWith(".md")) continue;
    const text = dec.decode(entries[name]);
    const { fm, body } = split(text);
    const rawFm = rawFrontmatterOf(text);
    const atts: string[] = [];
    const add = (ref: string): void => {
      const a = attachmentNameIn(ref, have);
      if (a && !atts.includes(a)) atts.push(a);
    };
    EMBED_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = EMBED_RE.exec(body)) !== null) add(m[1]);
    const listed = fm?.attachments;
    for (const x of Array.isArray(listed) ? listed : typeof listed === "string" ? [listed] : []) if (typeof x === "string") add(x);
    for (const a of atts) used.add(a);
    const stem = name.slice("notes/".length).replace(/\.md$/, "");
    notes.push({ entry: name, fm: fm ?? {}, body, attachments: atts, companions: byStem.get(stem) ?? [], ...(rawFm && yamlHasComment(rawFm) ? { rawFm } : {}) });
  }
  const rootIds = Array.isArray(manifest.rootIds) ? manifest.rootIds.map((x) => readId(x)).filter((x): x is string => !!x) : [];
  const unused = [...have].filter((a) => !used.has(a)).sort();
  const origins = new Map<string, string>();
  const ro = rec(manifest.attachmentOrigins);
  if (ro) for (const [k, v] of Object.entries(ro)) if (typeof v === "string") origins.set(k, v);
  const sourceFolder = typeof manifest.sourceFolder === "string" ? manifest.sourceFolder : "";
  return { notes, rootIds, companionNames, attachmentCompanions, unused, origins, sourceFolder, history };
}

/** Parents before their children (within the bundle), so the list a person
 *  sees while it runs grows top-down. Notes in a parent cycle keep their
 *  order at the end. */
export function parentsFirst<T extends { fm: Record<string, unknown> }>(notes: readonly T[]): T[] {
  const byId = new Map<string, T>();
  for (const n of notes) { const id = readId(n.fm?.id); if (id && !byId.has(id)) byId.set(id, n); }
  const out: T[] = [];
  const done = new Set<T>();
  const visiting = new Set<T>();
  const visit = (n: T): void => {
    if (done.has(n) || visiting.has(n)) return;
    visiting.add(n);
    const p = readId(n.fm?.parent);
    const parent = p ? byId.get(p) : undefined;
    if (parent && parent !== n) visit(parent);
    visiting.delete(n);
    if (!done.has(n)) { done.add(n); out.push(n); }
  };
  for (const n of notes) visit(n);
  return out;
}

const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp",
  svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif", ico: "image/x-icon", heic: "image/heic",
  mp4: "video/mp4", webm: "video/webm", mov: "video/quicktime", m4v: "video/mp4",
  mp3: "audio/mpeg", wav: "audio/wav", m4a: "audio/mp4", ogg: "audio/ogg", flac: "audio/flac", aac: "audio/aac",
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json",
  zip: "application/zip",
};
/** A media type for a file name (by its extension), or "". */
export function secureTypeForName(name: string): string {
  const i = name.lastIndexOf(".");
  return i < 0 ? "" : MIME[name.slice(i + 1).toLowerCase()] ?? "";
}

// -------------------------------------------------------------- words ----

const mb = (n: number): string => n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** What the read-only look found. Counts and sizes only, plus the names of
 *  things the person has to move first (shown on screen, never in a notice). */
export interface ConvertAnalysis {
  /** Plain notes (the Home note not counted). */
  notes: number;
  /** Locked groups of notes, and how many are split. */
  locked: number; lockedSplit: number;
  /** Groups in the folder's trash: sealed, and plain. */
  trashSealed: number; trashPlain: number;
  /** Attached files (and their sizes) the plain notes use. */
  files: number; totalBytes: number;
  /** The biggest locked or deleted file, opened whole. */
  largestBytes: number;
  freeBytes: number | null;
  /** The Home note has text of its own (it becomes a note). */
  homeText: boolean;
  /** Notes outside the folder that link to its notes (those links stop working). */
  linksIn: number;
  /** Blind review round 61: other folders whose new-note template is a note
   *  in it (they stop using it). */
  templatesIn?: number;
  /** 0.678.2: canvases and bases outside the folder that its notes show: files of
   *  their own, so they stay as they are. (One inside the folder is a blocker.) */
  documentsOutside?: number;
  /** Files from a conversion that didn't finish (they're replaced). */
  leftovers: number;
  /** Stashpad's note history files (past versions of the notes). */
  history?: number;
  /** Reasons it can't go ahead yet, each with what to do. */
  blockers: string[];
  /** Names to show under the blockers (on screen only). */
  blockerNames: string[];
}

export function convertIntroWords(name: string): string[] {
  return [
    `A secure folder keeps every note in “${name}” encrypted on disk all the time, not only while it's locked: each note is its own encrypted file, opened in memory while the folder is open. Stashpad is built to keep titles and text out of files on disk from then on; that's a design goal, not a guarantee (Help has the details).`,
    "The folder keeps its key and password: nothing new to remember. It has no recovery key afterwards; you can make one in Encryption settings once it's converted. Each note, locked group and deleted note is encrypted again as a secure note and read back before anything else changes. Then the folder becomes secure, the old locked files are kept (encrypted) until you remove them, and the plain notes are removed the way locking removes them.",
    "Plain copies made before today can't be reached from here: Obsidian's File recovery, your sync service's version history, the Obsidian trash and backups may still hold this folder's notes in plain text. Only a folder created secure never had them.",
    "Do this on one device only, with Stashpad updated on all your devices first: an older version can't open a secure folder.",
  ];
}

/** The look, in words. Pure, for the unit test. */
export function convertAnalysisWords(name: string, r: ConvertAnalysis): { lines: string[]; warn: string | null; blocked: boolean } {
  const lines: string[] = [];
  lines.push(r.notes ? `${plural(r.notes, "note", "notes")}, with ${plural(r.files, "attached file", "attached files")} (${mb(r.totalBytes)}).` : "No plain notes.");
  if (r.locked) lines.push(`${plural(r.locked, "locked group of notes", "locked groups of notes")}${r.lockedSplit ? ` (${r.lockedSplit} split)` : ""}.`);
  if (r.trashSealed || r.trashPlain) lines.push(`${plural(r.trashSealed + r.trashPlain, "group", "groups")} of deleted notes in the folder's trash (they stay deleted, in the secure folder's Deleted notes).`);
  if (r.homeText) lines.push("The Home note has text of its own: it becomes an encrypted note at the top, and the Home note keeps only a short explanation.");
  if (r.linksIn) lines.push(`${plural(r.linksIn, "note outside the folder links", "notes outside the folder link")} to notes in it. Those links stop working.`);
  if (r.templatesIn) lines.push(`${plural(r.templatesIn, "other folder uses", "other folders use")} a note in it as ${r.templatesIn === 1 ? "its" : "their"} new-note template. ${r.templatesIn === 1 ? "That folder stops" : "Those folders stop"} using it: pick another template for ${r.templatesIn === 1 ? "it" : "them"} in its settings.`);
  if (r.documentsOutside) lines.push(`${plural(r.documentsOutside, "canvas or base", "canvases or bases")} outside the folder that its notes show ${r.documentsOutside === 1 ? "isn't" : "aren't"} encrypted: ${r.documentsOutside === 1 ? "it's a file of its own and stays" : "they're files of their own and stay"} readable. Put ${r.documentsOutside === 1 ? "it" : "them"} in an _attachments folder first to encrypt ${r.documentsOutside === 1 ? "it" : "them"} too.`);
  if (r.leftovers) lines.push(`${plural(r.leftovers, "encrypted file", "encrypted files")} from a conversion that didn't finish will be replaced.`);
  if (r.history) lines.push("Stashpad's history of earlier versions of these notes can't be used in a secure folder: it's kept, encrypted, with the old locked files until you remove them.");
  // 0.707.3: the look needs no key, so it can't tell whether a locked group holds any.
  else if (r.locked || r.trashSealed) lines.push("If the locked or deleted notes have earlier versions, those can't be used in a secure folder: they're kept, encrypted, with the old locked files until you remove them.");
  const need = r.largestBytes * 3;
  if (r.largestBytes) lines.push(`Memory: the biggest group of notes (a top-level note with everything under it, or a locked file) needs about ${mb(need)} free while it's converted.${r.freeBytes == null ? " This device can't tell how much is free; if the folder is big, convert it on a computer." : ` About ${mb(r.freeBytes)} is free now.`}`);
  const warn = r.largestBytes && r.freeBytes != null && r.freeBytes < need
    ? `There may not be enough free memory for the biggest one. Close other apps first, or convert “${name}” on another computer.`
    : null;
  return { lines, warn, blocked: r.blockers.length > 0 };
}

export interface ConvertReport {
  notes: number; trashed: number; files: number;
  /** 0.707.3: there were earlier versions of its notes (kept with the old locked files). */
  history?: boolean;
  /** Plain files that couldn't be removed (still plain on disk). */
  unpurged: number;
  /** Old locked files kept in `_old-key/converted/`. */
  parked: number;
  /** Old locked files that couldn't be moved there (left in place, sealed). */
  unparked: number;
  /** The tidy-up after the switch stopped part-way ("Finish converting"). */
  unfinished?: boolean;
  /** Round 10: plain files OUTSIDE the folder (attached files only its notes
   *  used) that couldn't be removed. Said, but they don't keep the journal. */
  unpurgedOutside?: number;
  /** 0.671.0: plain files OUTSIDE the folder that only its notes used, kept
   *  because they changed after they were encrypted. A count only. */
  changedOutside?: number;
  /** Round 10: locked files changed after they were converted (on another
   *  device?): left where they are, not moved aside with the old copy. */
  changedAfter?: number;
  /** 0.648.0 (blind review C2-1): the tidy-up stopped because Obsidian was
   *  still indexing the vault (nothing removed yet). */
  indexBusy?: boolean;
  /** 0.648.0 (blind review C2-4): plain files OUTSIDE the folder (attached
   *  files only its notes used) moved to the trash, where they stay readable
   *  until it's emptied. A count only, never names. */
  trashedOutside?: number;
}

/** The outcome, in words. Pure, for the unit test. */
export function convertOutcomeWords(name: string, r: ConvertReport): string {
  const parts = [`“${name}” is a secure folder now: ${plural(r.notes, "note", "notes")} and ${plural(r.files, "file", "files")} encrypted${r.trashed ? `, and ${plural(r.trashed, "deleted note", "deleted notes")} in its Deleted notes` : ""}.`];
  if (r.history) parts.push("Earlier versions of its notes aren't in it: they're kept, encrypted, with the old locked files until you remove them.");
  if (r.unpurged) parts.push(`${plural(r.unpurged, "plain file", "plain files")} couldn't be removed (changed meanwhile, or in use) and ${r.unpurged === 1 ? "is" : "are"} still there in plain text. Check the folder.`);
  if (r.unparked) parts.push(`${plural(r.unparked, "old locked file", "old locked files")} couldn't be moved aside and ${r.unparked === 1 ? "stays" : "stay"} where ${r.unparked === 1 ? "it was" : "they were"} (still encrypted).`);
  if (r.unpurgedOutside) parts.push(`${plural(r.unpurgedOutside, "plain file", "plain files")} outside the folder that only its notes used couldn't be removed and ${r.unpurgedOutside === 1 ? "is" : "are"} still there in plain text.`);
  if (r.changedOutside) parts.push(`${plural(r.changedOutside, "plain file", "plain files")} outside the folder that only its notes used changed after ${r.changedOutside === 1 ? "it was" : "they were"} encrypted, so ${r.changedOutside === 1 ? "it's" : "they're"} kept, in plain text: the secure folder has ${r.changedOutside === 1 ? "its" : "their"} earlier version.`);
  if (r.trashedOutside) parts.push(`${plural(r.trashedOutside, "plain file", "plain files")} outside the folder that only its notes used ${r.trashedOutside === 1 ? "was" : "were"} moved to the trash, where ${r.trashedOutside === 1 ? "it stays" : "they stay"} readable until the trash is emptied.`);
  if (r.changedAfter) parts.push(`${plural(r.changedAfter, "locked file", "locked files")} changed after ${r.changedAfter === 1 ? "it was" : "they were"} converted (on another device?), so ${r.changedAfter === 1 ? "it's" : "they're"} left where ${r.changedAfter === 1 ? "it was" : "they were"}, still encrypted, and not put with the old copy: ${r.changedAfter === 1 ? "it holds" : "they hold"} changes the secure folder doesn't have (named “_changed-…”). Don't delete ${r.changedAfter === 1 ? "it" : "them"}: Encryption settings → the folder → “Locked files from another device” unlocks ${r.changedAfter === 1 ? "it" : "them"} into another folder.`);
  if (r.unfinished) {
    parts.push(r.indexBusy
      ? "Obsidian was still indexing the vault, so the old plain notes haven't been removed yet: in a minute, finish it in Encryption settings → the folder → Finish converting."
      : "Tidying up stopped part-way, so the old plain notes may still be there: finish it in Encryption settings → the folder → Finish converting.");
  }
  return parts.join(" ");
}
