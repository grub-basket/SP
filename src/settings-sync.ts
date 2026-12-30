/** Lists and maps in a settings file, merged item by item between devices.
 *
 *  0.653.56 (review (q) round 1, M5). A settings file is synced whole: the newest
 *  copy replaces the other. Once a device had SAVED a snippet, a copy from a
 *  device that hadn't seen it looked like "they deleted it", and it was gone.
 *
 *  So each file says which saves it has in it: `settingsSeen`, a save counter per
 *  device. This device keeps a small record (in Obsidian's local storage, never
 *  synced) of what it knows and what its lists were. A file that lacks a save we
 *  know of was written without seeing it, and its lists are merged with ours
 *  instead of taken. A file that has them all is taken as it is, deletions too.
 *
 *  The counter also says where the file began: "0" for one from before this,
 *  "0", the time and a random part for one started without a file. Two files
 *  that share no beginning were started without knowing each other (Stashpad
 *  turned on before the vault had synced). Then the OLDER one counts, on both
 *  devices, for every setting; the newer one fills in what the older has at its
 *  default (0.653.59, review (q) round 2: its defaults used to win). */

type Bag = Record<string, unknown>;
export type Seen = Record<string, number>;
export const SEEN_KEY = "settingsSeen";

/** The settings merged per item. Not here: single values (the newest file wins),
 *  and what has a merge of its own (drafts, folder icons, secure markers) or
 *  shouldn't come back by itself (archive folders, encryption settings, trusted
 *  sources). */
export const LIST_KEYS: ReadonlySet<string> = new Set([
  "snippets", "noteTemplates", "colorAliases", "customPalette", "savedViews", "savedSearches", "bindings", "commandIcons", "customCommandIds",
  "folderPanelPinned", "folderPanelPinnedAt", "folderPanelDownranked", "folderPanelHidden", "pinnedNotes", "lockedSubtrees",
  "viewModes", "hideCompletedNotes", "hideChildlessNotes", "attachmentsOnlyNotes", "includeAttachmentsInEverything", "encryptionFilter",
  "obscureFolders", "searchIncludedFolders", "searchExcludedFolders", "watchedFolders", "mutedFolders", "mutedAuthors",
  "contextSubmenus", "contextMenuOrder", "contextMenuHidden", "itemButtons", "itemButtonsMobile", "toolbarButtons", "phoneBarButtons", "phoneBars",
  "quickMenuActions", "quickMenuCustom", "zapMenuOrder", "zapSubmenus", "favoriteReactions", "taskTagChips", "slugStopWords", "attachmentAlwaysShared",
  // 0.653.60 (review (q) r3 M1): where merged folders went, which notes and folders wait to be encrypted again, and smaller lists.
  "foldedFolders", "encryptionPendingFolders", "reEncryptWatch", "keptFolderSettings",
  "zapMenuPlatforms", "quickMenuPlatforms", "forceDeviceActions", "dueTimePresets", "dueQuickAdjusts", "taskTagSuggestions",
  "mutedNotificationCategories", "draftAppendTargets", "folderPanelGroupItemOrder",
]);

const isBag = (v: unknown): v is Bag => !!v && typeof v === "object" && !Array.isArray(v);
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
/** JSON with sorted keys: the same content in another order is the same. */
const canon = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (isBag(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x)) ?? "undefined";
const same = (a: unknown, b: unknown): boolean => a === b || canon(a) === canon(b);

/** When both sides changed one item: `ours`, or the same pick on every device
 *  (so two devices merging each other's file at once end up alike). */
type Tie = "ours" | "fixed";
const pick = (ours: unknown, theirs: unknown, tie: Tie): unknown => (tie === "ours" || canon(ours) > canon(theirs) ? ours : theirs);

/** A phone bar (0.726.0): a list of its own, so its fields and buttons are merged
 *  rather than one device's bar taken whole. */
const isBar = (v: unknown): v is Bag => isBag(v) && Array.isArray(v.buttons);
function mergeBars(base: unknown, ours: Bag, theirs: Bag, tie: Tie): Bag {
  const was = isBar(base) ? base : {};
  return Object.fromEntries([...new Set([...Object.keys(theirs), ...Object.keys(ours)])].map((k) => [k, mergeSetting(was[k], ours[k], theirs[k], tie)]));
}

function mergeMaps(base: Bag, ours: Bag, theirs: Bag, tie: Tie, deep: boolean): Bag {
  const out: Bag = {};
  for (const k of new Set([...Object.keys(theirs), ...Object.keys(ours)])) {
    const inB = own(base, k), o = ours[k], t = theirs[k], b = base[k];
    if (own(ours, k) && own(theirs, k)) {
      if (same(o, t)) out[k] = t;
      else if (deep && isBag(o) && isBag(t)) out[k] = mergeMaps(isBag(b) ? b : {}, o, t, tie, false);
      else if (inB && same(o, b)) out[k] = t;
      else if (inB && same(t, b)) out[k] = o;
      else out[k] = isBar(o) && isBar(t) ? mergeBars(b, o, t, tie) : pick(o, t, tie);
    } else if (own(ours, k)) {
      if (!inB || !same(o, b)) out[k] = o; // else they deleted it
    } else if (!inB || !same(t, b)) out[k] = t; // else we did
  }
  return out;
}

/** What makes an item in a list the same item. Repeats get a number. */
function keyed(list: readonly unknown[]): Bag {
  const out: Bag = {}, n = new Map<string, number>();
  for (const v of list) {
    const id = isBag(v) ? (v.blob ?? (v.id !== undefined ? [v.folder, v.id] : v.rootId !== undefined ? [v.folder, v.rootId] : v.commandId ?? v.name ?? v)) : v;
    const k = JSON.stringify(id) ?? "", i = n.get(k) ?? 0;
    n.set(k, i + 1);
    out[`${k}#${i}`] = v;
  }
  return out;
}

function mergeLists(base: readonly unknown[], ours: readonly unknown[], theirs: readonly unknown[], tie: Tie): unknown[] {
  const b = keyed(base), o = keyed(ours), t = keyed(theirs), items = mergeMaps(b, o, t, tie, false);
  const kO = Object.keys(o), kT = Object.keys(t), order = (ks: string[], x: Bag): string => ks.filter((k) => own(x, k)).join("\n");
  // Whoever re-ordered the list decides the order; both or neither: a fixed pick.
  const movedO = order(kO, b) !== order(Object.keys(b), o), movedT = order(kT, b) !== order(Object.keys(b), t);
  const oursFirst = movedO !== movedT ? movedO : kO.join("\n") > kT.join("\n");
  const keys = oursFirst ? [...kO, ...kT] : [...kT, ...kO];
  return [...new Set(keys)].filter((k) => own(items, k)).map((k) => items[k]);
}

/** One setting: `base` is what both started from (undefined: not known, so
 *  nothing counts as deleted). Returns `theirs` itself when that's the result. */
export function mergeSetting(base: unknown, ours: unknown, theirs: unknown, tie: Tie = "fixed"): unknown {
  let out: unknown;
  if (same(ours, theirs)) return theirs;
  if (isBag(ours) && isBag(theirs)) out = mergeMaps(isBag(base) ? base : {}, ours, theirs, tie, true);
  else if (Array.isArray(ours) && Array.isArray(theirs)) out = mergeLists(Array.isArray(base) ? base : [], ours, theirs, tie);
  else if (base !== undefined && same(ours, base)) return theirs;
  else out = base !== undefined && same(theirs, base) ? ours : pick(ours, theirs, tie);
  return same(out, theirs) ? theirs : out;
}

const cleanSeen = (v: unknown): Seen | null => {
  if (!isBag(v)) return null;
  const out: Seen = {};
  for (const [k, n] of Object.entries(v)) if (typeof n === "number" && Number.isFinite(n) && n > 0) out[k] = n;
  return out;
};
/** `a` has every save that `b` has. */
const covers = (a: Seen, b: Seen): boolean => Object.entries(b).every(([k, n]) => (a[k] ?? 0) >= n);
const joined = (a: Seen, b: Seen): Seen => { const out = { ...a }; for (const [k, n] of Object.entries(b)) out[k] = Math.max(out[k] ?? 0, n); return out; };
const OLD_START = "0";
const starts = (s: Seen): string[] => Object.keys(s).filter((k) => k.startsWith("0"));
/** The oldest of them (they sort by age). None: an empty file, younger than any. */
const oldest = (s: Seen): string => starts(s).sort()[0] ?? "~";
const blank = (v: unknown): boolean => v === undefined || v === null || v === "" || (Array.isArray(v) ? !v.length : isBag(v) && !Object.keys(v).length);
/** Not settled between two unrelated files here: merged by the plugin, or bookkeeping. */
const NOT_PLAIN: ReadonlySet<string> = new Set(["composerDrafts", "deletedDrafts", "folderIcons", "folderIconStamps", "secureMarkerStamps", "settingsRev", "rev", SEEN_KEY, "drafts", "lastSubmitted"]); // the last two: note text, not kept in local storage
const plainOf = (bag: Bag): Bag => { const out: Bag = {}; for (const [k, v] of Object.entries(bag)) if (v !== undefined && !LIST_KEYS.has(k) && !NOT_PLAIN.has(k)) out[k] = v; return out; };
const listsOf = (bag: Bag): Bag => { const out: Bag = {}; for (const k of LIST_KEYS) if (bag[k] !== undefined) out[k] = bag[k]; return out; };
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

interface FileRecord {
  /** Every save we know of. */
  known: Seen;
  /** Our lists in this file, as last saved or taken. */
  mine: Bag;
  /** Its other settings, the same way. */
  plain?: Bag;
  /** The lists in the last file that came from elsewhere, and what it had seen. */
  base: Bag;
  baseSeen: Seen;
}
const isRecord = (v: unknown): v is FileRecord => isBag(v) && !!cleanSeen(v.known) && !!cleanSeen(v.baseSeen) && isBag(v.mine) && isBag(v.base);

/** Where the record is kept between runs, and which device this is. */
export interface SyncHost { device(): string; load(): unknown; save(v: unknown): void; defaults?(): Bag }

export class SettingsSync {
  private files: Record<string, FileRecord> | null = null;
  private lastSaved = "";
  /** Files on disk that lack something of ours: the next save must write them. */
  private behind = new Set<string>();

  constructor(private host: SyncHost) {}

  private rec(file: string): FileRecord {
    if (!this.files) {
      this.files = {};
      let raw: unknown = null;
      try { raw = this.host.load(); } catch { /* none */ }
      if (isBag(raw)) for (const [k, v] of Object.entries(raw)) if (isRecord(v)) this.files[k] = copy(v);
    }
    return (this.files[file] ??= { known: {}, mine: {}, base: {}, baseSeen: {} });
  }
  private store(): void {
    const s = JSON.stringify(this.files ?? {});
    if (s === this.lastSaved) return;
    try { this.host.save(copy(this.files ?? {})); this.lastSaved = s; } catch { /* it holds for this run */ }
  }

  isBehind(file: string): boolean { return this.behind.has(file); }
  anyBehind(): boolean { return this.behind.size > 0; }

  /** Every save in `bag` is one we know of already. */
  isOld(file: string, bag: Bag): boolean { const s = cleanSeen(bag[SEEN_KEY]); return !!s && covers(this.rec(file).known, s); }

  /** A file as read from disk → what to take from it: our lists merged in when
   *  its writer hadn't seen them. `strict`: a file without a counter hasn't seen
   *  any of our saves (older builds keep keys they don't know in data.json; in
   *  the config files they don't, so there it says nothing). */
  settle(file: string, bag: Bag, strict: boolean): Bag {
    const rec = this.rec(file), out: Bag = { ...bag };
    delete out[SEEN_KEY];
    const ourKeys = rec.mine.bindings;
    const seen = cleanSeen(bag[SEEN_KEY])
      ?? (!Object.keys(out).length ? {} : strict || !Object.keys(rec.known).length ? { [OLD_START]: 1 } : rec.known);
    if (covers(seen, rec.known)) {
      if (!covers(rec.known, seen)) { rec.base = copy(listsOf(out)); rec.baseSeen = seen; rec.known = joined(rec.known, seen); }
      this.behind.delete(file);
      this.keepKeys(file, ourKeys, out);
      rec.mine = copy(listsOf(out)); rec.plain = copy(plainOf(out));
      this.store();
      return out;
    }
    const hasBase = covers(seen, rec.baseSeen);
    // Ours may hold both beginnings by now; a file written before that still
    // lacks the older one, each time it's read.
    const first = oldest(rec.known), unrelated = seen[first] === undefined;
    const theirs = copy(listsOf(out));
    for (const [k, ours] of Object.entries(unrelated ? { ...rec.plain, ...rec.mine } : rec.mine)) {
      if (out[k] === undefined) { if (!unrelated) continue; out[k] = copy(ours); this.behind.add(file); continue; }
      const merged = unrelated ? this.older(k, hasBase ? rec.base[k] : undefined, ours, out[k], first <= oldest(seen)) : mergeSetting(hasBase ? rec.base[k] : undefined, ours, out[k], "fixed");
      if (same(merged, out[k])) continue;
      out[k] = copy(merged);
      this.behind.add(file);
    }
    this.keepKeys(file, ourKeys, out);
    rec.base = theirs; rec.baseSeen = seen;
    rec.known = joined(rec.known, seen);
    rec.mine = copy(listsOf(out)); rec.plain = copy(plainOf(out));
    this.store();
    return out;
  }

  /** One setting of two files that share no beginning. Worked out from the same
   *  two values on both devices, so they end up alike. */
  private older(k: string, base: unknown, ours: unknown, theirs: unknown, oursIsOlder: boolean): unknown {
    const [first, second] = oursIsOlder ? [ours, theirs] : [theirs, ours];
    const items = (v: unknown): boolean => isBag(v) || (Array.isArray(v) && v.some(isBag));
    if (LIST_KEYS.has(k) && (items(first) || items(second))) return mergeSetting(base, first, second, "ours");
    const def = this.host.defaults?.()[k];
    return (def === undefined ? blank(first) : same(first, def)) ? second : first;
  }

  /** A command missing from a file's shortcuts was never deleted there: an older
   *  version doesn't know the command and left its key out (review (q) r2 M4). */
  private keepKeys(file: string, ours: unknown, out: Bag): void {
    if (!isBag(ours) || !isBag(out.bindings)) return;
    const lost = Object.keys(ours).filter((id) => !own(out.bindings as Bag, id));
    if (!lost.length) return;
    out.bindings = { ...out.bindings, ...Object.fromEntries(lost.map((id) => [id, copy(ours[id])])) };
    this.behind.add(file);
  }

  /** The counter to write with our next save of `file`. */
  stamp(file: string): Seen {
    const { known } = this.rec(file), me = this.host.device(), out: Seen = { ...known, [me]: (known[me] ?? 0) + 1 };
    if (!starts(out).length) out[`${OLD_START}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`] = 1;
    return out;
  }

  /** That save landed. */
  saved(file: string, seen: Seen, payload: Bag): void {
    const rec = this.rec(file);
    rec.known = joined(rec.known, seen);
    rec.mine = copy(listsOf(payload)); rec.plain = copy(plainOf(payload));
    this.behind.delete(file);
    this.store();
  }

  /** Go on from this file as it is, whatever we had (its settings were chosen). */
  adopt(file: string, bag: Bag): void {
    const { known } = this.rec(file);
    this.forget([file]);
    this.settle(file, bag, false);
    const rec = this.rec(file);
    rec.known = joined(rec.known, known);
    this.store();
  }

  /** Its contents no longer have anything to do with what we know. */
  forget(files: readonly string[]): void {
    for (const f of files) { this.rec(f); delete this.files?.[f]; this.behind.delete(f); }
    this.store();
  }

  /** Drop the copies of other devices' lists (a folder became secure: nothing
   *  about it may be kept). Ours follow with the save that comes with it. */
  dropOthers(): void {
    this.rec("data.json");
    for (const r of Object.values(this.files ?? {})) r.base = {}, r.baseSeen = { ...r.known };
    this.store();
  }
}
