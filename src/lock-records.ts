import type { DataAdapter } from "obsidian";
import { readId } from "./id-service";
import type { ImportLog, ImportLogEntry } from "./import-log";
import type { LinkLog, LinkLogEntry } from "./link-log";
import type { NotificationRecord, NotificationService } from "./notifications";

/** 0.692.3 (T3203): what a lock took out of the vault. Stashpad's own record
 *  files (link-log.jsonl, notifications.json, log.jsonl, state.json) are plain
 *  text, and kept naming it. Entries stay (when, what kind, which id); the
 *  words that name the note go. */
export interface LockedAway {
  folder: string;
  ids: string[];
  /** Notes and attachments whose plain file is gone. */
  paths: string[];
  titles: string[];
}

export const LOCKED_WORDS = "a locked note";

const bare = (p: string): string => p.replace(/^\/+|\/+$/g, "");
const isFilePath = (s: string): boolean => /\.[^./\s]{1,12}$/.test(s);

/** Where each note id is in the vault now: the paths of the notes that have it. */
export type NotesNow = ReadonlyMap<string, readonly string[]>;

export interface Away { folders: Set<string>; ids: Map<string, Set<string>>; names: Set<string>; links: Set<string>; words: Words; now: NotesNow }

/** Titles and file names, to look up at a place in a message: a whole-folder
 *  lock has thousands, and trying each on every notice took seconds. */
interface Words { all: Set<string>; lengths: Map<string, number[]>; sorted: string[] }
const KEY = 4;

function wordsOf(names: Iterable<string>): Words {
  const all = new Set([...names].filter(Boolean)), lengths = new Map<string, number[]>();
  for (const t of all) {
    const key = t.slice(0, KEY), of = lengths.get(key);
    if (!of) lengths.set(key, [t.length]);
    else if (!of.includes(t.length)) of.push(t.length);
  }
  for (const of of lengths.values()) of.sort((x, y) => y - x);
  return { all, lengths, sorted: [...all].sort() };
}

/** The whole names that start at `at`, longest first. */
function wordsAt(message: string, at: number, w: Words): string[] {
  const out: string[] = [];
  for (let k = Math.min(KEY, message.length - at); k > 0; k--) {
    for (const length of w.lengths.get(message.slice(at, at + k)) ?? []) {
      const t = message.slice(at, at + length);
      if (w.all.has(t)) out.push(t);
    }
  }
  return out;
}

export function indexAway(all: readonly LockedAway[], now: NotesNow = new Map()): Away {
  const a: Away = { folders: new Set(), ids: new Map(), names: new Set(), links: new Set(), words: wordsOf([]), now };
  const titles = new Set<string>();
  for (const l of all) {
    a.folders.add(bare(l.folder));
    for (const id of l.ids) a.ids.set(String(id), (a.ids.get(String(id)) ?? new Set()).add(bare(l.folder)));
    for (const t of l.titles) if (t.trim()) titles.add(t.trim());
    for (const p of l.paths) {
      const path = bare(p), base = path.slice(path.lastIndexOf("/") + 1);
      a.folders.add(path.slice(0, Math.max(0, path.lastIndexOf("/"))));
      a.names.add(path); a.names.add(base);
      a.links.add(path.replace(/\.md$/i, "")); a.links.add(base.replace(/\.md$/i, ""));
    }
  }
  a.words = wordsOf([...titles, ...a.links]);
  return a;
}

const inside = (path: string, folder: string): boolean => !folder || path === folder || path.startsWith(`${folder}/`);

/** Is a record about note `id`, made in `folder`, about what was locked? Not when
 *  it is about the same note in a copy of the folder: the ids are the same there.
 *  A folder the note has only left still counts, and so does a record without one. */
function lockedIn(id: unknown, folder: string | null | undefined, a: Away): boolean {
  const from = a.ids.get(readId(id) ?? "");
  if (!from) return false;
  const f = bare(folder ?? "");
  return [...from].some((d) => inside(d, f)) || !(a.now.get(readId(id) ?? "") ?? []).some((p) => inside(bare(p), f));
}
const folderOf = (path: string): string => bare(path).split("/").slice(0, -1).join("/");

/** Does `s` (a path, a file name or a wikilink) name something that was locked? */
function namesAway(s: string, a: Away): boolean {
  if (a.names.has(bare(s))) return true;
  const link = /^!?\[\[([^\]|#]+)/.exec(s);
  return !!link && (a.links.has(bare(link[1])) || a.names.has(bare(link[1])));
}

/** `v` with every string `hit` picks replaced; the same object when none is. */
function replaceStrings(v: unknown, hit: (s: string, key: string) => boolean, key = "", depth = 0): unknown {
  if (typeof v === "string") return v !== LOCKED_WORDS && hit(v, key) ? LOCKED_WORDS : v;
  if (depth >= 4 || !v || typeof v !== "object") return v;
  if (Array.isArray(v)) {
    const next = v.map((x) => replaceStrings(x, hit, key, depth + 1));
    return next.some((x, i) => x !== v[i]) ? next : v;
  }
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    out[k] = replaceStrings(x, hit, k, depth + 1);
    if (out[k] !== x) changed = true;
  }
  return changed ? out : v;
}

const parse = (line: string): Record<string, unknown> | null => {
  try { const v: unknown = JSON.parse(line); return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null; }
  catch { return null; }
};

/** Every line of a JSON-lines text through `fn` (a line that isn't JSON is
 *  kept as it is). Null when nothing changes. */
function mapLines(text: string, fn: (v: Record<string, unknown>) => Record<string, unknown>): string | null {
  let changed = false;
  const out = text.split("\n").map((line) => {
    const v = line.trim() ? parse(line) : null;
    const next = v ? fn(v) : v;
    if (!v || next === v) return line;
    changed = true;
    return JSON.stringify(next);
  });
  return changed ? out.join("\n") : null;
}

/** The note paths the action log has for the locked notes: their earlier names too. */
export function loggedPathsOf(text: string, a: Away): string[] {
  const out = new Set<string>();
  for (const line of text.split("\n")) {
    const v = line.trim() ? parse(line) : null;
    if (v && a.ids.has(readId(v.id) ?? "")) replaceStrings(v.payload, (s) => { if (/\.md$/i.test(s) && lockedIn(v.id, folderOf(s), a)) out.add(s); return false; });
  }
  return [...out];
}

/** The action log without the words that name what was locked. */
export function actionLogWithout(text: string, a: Away): string | null {
  return mapLines(text, (v) => {
    const own = a.ids.has(readId(v.id) ?? "");
    const elsewhere = (s: string): boolean => s.includes("/") && !lockedIn(v.id, folderOf(s), a);
    let copy = false; // the entry is about the note in a copy of the folder
    if (own) replaceStrings(v.payload, (s) => { copy ||= isFilePath(s) && elsewhere(s); return false; });
    // A bare file name next to a path is that path's: "notes.txt" of another folder stays.
    const path = (v.payload as { path?: unknown } | null | undefined)?.path;
    const other = !own && typeof path === "string" && path.includes("/") && !namesAway(path, a);
    const payload = replaceStrings(v.payload, (s, key) => (namesAway(s, a) && !(other && key === "name")) || (own && (key === "name" ? !copy : isFilePath(s) && !elsewhere(s))));
    return payload === v.payload ? v : { ...v, payload };
  });
}

/** The integrity check's snapshot without the locked notes: it would log the
 *  path of each as "missing". */
export function stateWithout(text: string, a: Away): string | null {
  const v = parse(text);
  if (!v) return null;
  const keep = Object.entries(v).filter(([id, row]) => {
    const path = (row as { path?: unknown } | null)?.path;
    return !lockedIn(id, typeof path === "string" ? folderOf(path) : null, a);
  });
  return keep.length === Object.keys(v).length ? null : JSON.stringify(Object.fromEntries(keep), null, 2);
}

/** A link's record without the name of a locked note. */
export function linkEntryWithout(e: LinkLogEntry, a: Away): LinkLogEntry {
  return e.title && lockedIn(e.noteId, e.folder, a) ? { ...e, title: null } : e;
}

/** 0.712.2: an import's record without the names of locked notes: the file it came from
 *  has the title as well, unless it was a whole folder. Found by the note's path. */
export function importEntryWithout(e: ImportLogEntry, a: Away): ImportLogEntry {
  const was = Array.isArray(e.notePaths) ? e.notePaths : [], left = was.filter((p) => !a.names.has(bare(String(p))));
  if (left.length === was.length) return e;
  return { ...e, notePaths: left, ...(e.kind === "folder" ? {} : { originalName: LOCKED_WORDS, sourcePath: null }) };
}

/** The old link logs "Clear" put aside. */
export function linkLogWithout(text: string, a: Away): string | null {
  return mapLines(text, (v) => linkEntryWithout(v as unknown as LinkLogEntry, a) as unknown as Record<string, unknown>);
}

/** Everything a message has in quotes or bold. Each kind from its first mark to
 *  its last: a title can hold the mark itself, and taking too much is safe. */
function withoutQuoted(message: string): string {
  return message
    .replace(/“[\s\S]*”/, LOCKED_WORDS)
    .replace(/"[\s\S]*"/, LOCKED_WORDS)
    .replace(/\*\*[\s\S]*\*\*/, LOCKED_WORDS);
}

/** Does the message have one of these names in quotes, bold or code, or after
 *  the name of a tab ("Showcase — Plan")? The whole name: many notes start the
 *  same ("…, week 12", "…, week 13"). Only one the notice itself cut short with
 *  "…" is compared by its start. */
function quotes(message: string, w: Words): boolean {
  for (const mark of message.matchAll(/["“*`]|\w — /g)) {
    const at = mark.index + mark[0].length;
    const ends = mark[0].length > 1 ? /^(\.md)?(["”*`]|\.?$|\.\s)/ : /^(\.md)?["”*`]/;
    if (wordsAt(message, at, w).some((t) => ends.test(message.slice(at + t.length)))) return true;
    const cut = message.indexOf("…", at);
    if (cut - at >= 12 && /["”*`]/.test(message[cut + 1] ?? "") && startsOne(message.slice(at, cut), w.sorted)) return true;
  }
  return false;
}

/** Does one of the sorted names start with `s`? */
function startsOne(s: string, sorted: readonly string[]): boolean {
  let lo = 0, hi = sorted.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (sorted[mid] < s) lo = mid + 1; else hi = mid; }
  return !!sorted[lo]?.startsWith(s);
}

/** Every name of 4 characters or more taken out, quoted or not. */
function withoutWords(message: string, w: Words): string {
  let out = "", from = 0;
  for (let at = 0; at < message.length;) {
    if (message.startsWith(LOCKED_WORDS, at)) { at += LOCKED_WORDS.length; continue; } // a note called "locked"
    const t = wordsAt(message, at, w)[0] ?? "";
    if (t.length < 4) { at++; continue; }
    out += message.slice(from, at) + LOCKED_WORDS;
    from = at += t.length;
  }
  return out + message.slice(from);
}

/** A notice without the words that name what was locked. One about a locked
 *  note (by id or path) loses all it quotes. One with ids, none of them locked,
 *  is about other notes and stays, even if a title is the same: so a notice
 *  passes the id of EVERY note it names (`open.id` counts). One without any id,
 *  from that folder or with no folder, goes by a locked note's title or file name. */
export function noticeWithout(r: NotificationRecord, a: Away): NotificationRecord {
  const ids = r.affectedIds ?? [], paths = r.affectedPaths ?? [];
  const left = paths.filter((p) => !namesAway(p, a));
  const about = left.length < paths.length || ids.some((id) => lockedIn(id, r.folder, a)) || lockedIn(r.open?.id, r.open?.folder ?? r.folder, a);
  if (!about) {
    const near = !r.folder || a.folders.has(bare(r.folder));
    if (ids.length || r.open?.id || !near || !quotes(r.message, a.words)) return r;
  }
  const message = withoutWords(withoutQuoted(r.message), a.words);
  return message === r.message && left.length === paths.length ? r : { ...r, message, affectedPaths: left };
}

/** Clears the record files after a lock. It waits a moment, so a run of locks
 *  is one pass and the lock's own notice and log line are in it too. Best
 *  effort: the lock is done, whatever happens here. */
export class LockRecords {
  private waiting: LockedAway[] = [];
  private running = 0;
  /** Records still to clear, or being cleared. */
  get unsaved(): boolean { return this.waiting.length > 0 || this.running > 0; }
  private timer = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(private deps: { adapter: DataAdapter; dir: () => string; notesNow: (ids: ReadonlySet<string>) => Map<string, string[]>; linkLog: () => LinkLog; importLog: () => ImportLog; notifications: NotificationService }) {}

  add(away: LockedAway): void {
    if (!away.ids.length && !away.paths.length) return;
    this.waiting.push(away);
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), 1500);
  }

  /** Do what waits, now. Resolves when it (and any pass before it) is done. */
  flush(): Promise<void> {
    window.clearTimeout(this.timer);
    this.running++;
    this.chain = this.chain.then(async () => {
      const away = this.waiting;
      this.waiting = [];
      if (away.length) await this.clear(away);
    }).catch((e) => { console.warn("[Stashpad] clearing the records of a locked note failed", e); }).then(() => { this.running--; });
    return this.chain;
  }

  private async clear(away: LockedAway[]): Promise<void> {
    const a = this.deps.adapter, dir = this.deps.dir().replace(/\/+$/, "");
    const gone = new Set(away.flatMap((l) => l.paths).map(bare)); // the cache may still list one
    const now = this.deps.notesNow(new Set(away.flatMap((l) => l.ids.map(String))));
    for (const [id, paths] of now) now.set(id, paths.filter((p) => !gone.has(bare(p))));
    // The notes' earlier names, unless another file has that name now.
    const log = `${dir}/log.jsonl`;
    const earlier: string[] = [];
    try { for (const p of loggedPathsOf(await a.read(log), indexAway(away, now))) if (!(await a.exists(p))) earlier.push(p); } catch { /* no log yet */ }
    const index = indexAway([...away, { folder: away[0].folder, ids: [], paths: earlier, titles: [] }], now);
    await this.rewrite(log, (t) => actionLogWithout(t, index));
    await this.rewrite(`${dir}/state.json`, (t) => stateWithout(t, index));
    try { await this.deps.linkLog().forgetTitles(index); } catch (e) {
      console.warn("[Stashpad] link log not cleared", e);
      // 0.696.4: only this session knows what is still to go.
      this.deps.notifications.show({ message: "What you locked may still be named in your link history: its file couldn't be read or saved. Open **Recent links** before you close Obsidian to try again.", kind: "warning", category: "system", duration: 0 });
    }
    try { await this.deps.importLog().forgetNames((e) => importEntryWithout(e, index)); } catch (e) {
      console.warn("[Stashpad] import log not cleared", (e as Error)?.name);
      this.deps.notifications.show({ message: "What you locked may still be named in your import history: its file couldn't be read or saved. Use the command **Open import log** before you close Obsidian to try again.", kind: "warning", category: "system", duration: 0 });
    }
    try {
      for (const p of (await a.list(dir)).files) if (/\/link-log-cleared-[^/]*\.jsonl$/.test(p)) await this.rewrite(p, (t) => linkLogWithout(t, index));
    } catch { /* no folder yet */ }
    this.deps.notifications.rewriteHistory((r) => noticeWithout(r, index));
  }

  /** Only a file that changes is written, in one step (a line added meanwhile stays). */
  private async rewrite(path: string, fn: (text: string) => string | null): Promise<void> {
    try {
      if (!(await this.deps.adapter.exists(path)) || fn(await this.deps.adapter.read(path)) === null) return;
      await this.deps.adapter.process(path, (t) => fn(t) ?? t);
    } catch (e) { console.warn("[Stashpad] couldn't clear a locked note's name from", path, e); }
  }
}
