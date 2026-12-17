import { type App, MarkdownView, TFile, TFolder } from "obsidian";
import { NoteHistoryStore, sameText, type NoteHistoryEntry } from "./note-history";

/** 0.690.0 (RL-11): earlier versions of ordinary notes, the ones outside any
 *  Stashpad. They're kept in one hidden folder for the whole vault, laid out like
 *  the vault itself (`.stashpad/history/Projects/Plan.md.jsonl`), because such a
 *  note has no id and nothing is written into it. So this module's work is to keep
 *  the two in step: a note that's renamed, moved (also into or out of a Stashpad),
 *  deleted, put back, or encrypted. How a file of versions looks is
 *  note-history.ts's business; where a Stashpad's notes keep theirs, and what a
 *  secure folder is, the host's. */

const { VAULT, GONE } = NoteHistoryStore;
const dirOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf("/")));
const nameOf = (p: string): string => p.slice(p.lastIndexOf("/") + 1);
const inside = (p: string, folder: string): boolean => !folder || p.startsWith(`${folder}/`);

export const FIRST_PLACE = ".stashpad/history", SECOND_PLACE = ".stashpad-versions";
const MARK = ".stashpad-versions";
/** Where a bundle of an encrypted folder carries its notes' versions. */
export const PACKED = ".stashpad/vault-versions";

export interface VersionPlace { folder: string; id: string }
export interface VaultVersionsHost {
  app: App;
  store: () => NoteHistoryStore;
  /** Where a Stashpad's note keeps its versions; null for an ordinary note. */
  stashpadPlace: (file: TFile) => VersionPlace | null;
  /** Nothing readable may be written for this path (a secure folder). */
  noPlain: (path: string) => boolean;
  /** Are versions on for a Stashpad's notes? */
  stashpadOn: () => boolean;
  /** The folder a locked file's contents came from, and whether it's `whole`. */
  lockedFolder: (metaPath: string) => Promise<{ folder: string; whole: boolean } | null>;
  /** The folders whose files are all in one encrypted file now. */
  lockedWhole: () => Promise<string[]>;
  on: () => boolean;
  leftOut: () => readonly string[];
  author: () => { id: string; name: string } | null;
}

/** A note's text without its properties, and blank lines before it. 0.699.1: the
 *  first line keeps its indent. */
export const versionBody = (md: string): string => md.replace(/^﻿?---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/, "").replace(/^\uFEFF?(?:[ \t]*\r?\n)*/, "");
/** The note with another body, its properties as they are. */
export function withBody(md: string, body: string): string {
  const now = versionBody(md);
  const top = md.slice(0, md.length - now.length), gap = top.length > 1 && !top.endsWith("\n") ? "\n" : "";   // properties that end the file
  return top + gap + body.replace(/^(?:[ \t]*\r?\n)+/, "");   // the note has its own blank lines there
}
/** Is this the note these versions are of? One rule for every place that asks.
 *  Its text is the newest version, or it has most of that one's lines AND at least
 *  half of what was written since the oldest version. The second part is there for
 *  templates: notes made from one share its lines, and the oldest version is often
 *  just the template. With another path it's stricter; with the same one an
 *  earlier version will do (a note put back from a backup), but not the oldest.
 *  Without the first line's indent: versions from before 0.699.1 don't have it. */
export function isTheNote(body: string, versions: readonly NoteHistoryEntry[], samePath = true): boolean {
  if (!versions.length || !body.trim()) return false;
  if (versions.some((v, i) => (i === versions.length - 1 || (samePath && i > 0)) && v.b.trim() === body.trim() && (i === versions.length - 1 || v.b.trim() !== versions[0].b.trim()))) return true;
  return isLikely(textLines(body), textLines(versions[versions.length - 1].b), textLines(versions[0].b), samePath);
}
const textLines = (t: string): Set<string> => new Set(t.split("\n").map((l) => l.trim()).filter((l) => l.length > 3));
function shared(a: ReadonlySet<string>, b: ReadonlySet<string>): number { let n = 0; for (const l of a) if (b.has(l)) n++; return n; }
function isLikely(a: ReadonlySet<string>, newest: ReadonlySet<string>, oldest: ReadonlySet<string>, samePath: boolean): boolean {
  const written = new Set([...newest].filter((l) => !oldest.has(l))), n = shared(a, newest), most = Math.max(a.size, newest.size);
  return written.size > 0 && shared(a, written) * 2 >= written.size && (samePath ? n * 2 >= most : n >= 3 && n * 3 >= most * 2);
}
/** Is the path in one of these folders? */
export const inFolders = (path: string, folders: readonly string[]): boolean =>
  folders.some((f) => { const c = f.trim().replace(/^\/+|\/+$/g, ""); return !!c && path.toLowerCase().startsWith(`${c.toLowerCase()}/`); });

/** Versions of a deleted note: its path and when it went, as a file name. */
export function goneId(path: string, at: number): string {
  // 0.699.0: a disk takes 255 bytes for one name; for a long one the time is a folder.
  return new TextEncoder().encode(`${nameOf(path)}~${at}.jsonl`).length > 255 ? `~${at}/${path}` : `${path}~${at}`;
}
export function readGoneId(id: string): { path: string; at: number } | null {
  const m = /^([\s\S]+)~(\d{10,16})$/.exec(id), f = m ? null : /^~(\d{10,16})\/([\s\S]+)$/.exec(id);
  return m ? { path: m[1], at: Number(m[2]) } : f ? { path: f[2], at: Number(f[1]) } : null;
}

export class VaultVersions {
  /** Shortly after the last change typed. Obsidian itself saves after two seconds. */
  static QUIET_MS = 10_000;
  static KEEP_DAYS = 30;
  /** How far apart a note going and a locked file coming can be. */
  static LOCK_MS = 10 * 60_000;
  /** A rename on another device can arrive as a new file and a deleted one. */
  static TWIN_MS = 60_000;
  /** Longer texts aren't kept: every version is a whole copy. */
  static MAX_CHARS = 1_000_000;

  private ready: Promise<void>;
  private begin: () => void = () => {};
  /** Notes with versions, and deleted ones (by goneId). Until the folder was
   *  listed (`atStart`) only those seen this session. */
  private known = new Set<string>();   // lower case: see `real`
  private listed = false;
  private knows(path: string): boolean { return this.known.has(path.toLowerCase()); }
  private note(path: string, has: boolean): void { if (has) this.known.add(path.toLowerCase()); else this.known.delete(path.toLowerCase()); }
  private gone = new Set<string>();
  /** `text`: what the editor says now; null once it shows another note. */
  private typing = new Map<string, { timer: number; text: () => string | null }>();
  /** Being renamed, and not known yet whether they have versions. */
  private maybe = new Set<string>();
  private arrived = new Map<string, number>();
  private lockedAt: { folder: string; whole: boolean; at: number }[] = [];
  /** Folders being encrypted right now: nothing is saved for what's in them. */
  private held = new Set<string>();
  private timers = new Set<number>();
  private stopped = false;

  constructor(private host: VaultVersionsHost) { this.ready = new Promise((r) => { this.begin = r; }); }

  private get store(): NoteHistoryStore { return this.host.store(); }
  private file(path: string): TFile | null { const f = this.host.app.vault.getAbstractFileByPath(path); return f instanceof TFile ? f : null; }
  /** Is a whole folder being encrypted now? */
  packing(): boolean { return this.held.size > 0; }
  private isHeld(path: string): boolean { return this.host.noPlain(path) || [...this.held].some((f) => inside(path, f)); }
  private later(ms: number, job: () => void): number {
    const t = window.setTimeout(() => { this.timers.delete(t); if (!this.stopped) job(); }, ms);
    this.timers.add(t);
    return t;
  }
  stop(): void { this.stopped = true; for (const t of this.timers) window.clearTimeout(t); this.timers.clear(); this.typing.clear(); }

  /** Choose the folder: the first name, unless something else has it. A mark in it
   *  says it's ours, so a stray file there or a failed look never moves us: what's
   *  in the other one would no longer be found, nor removed by an encryption. */
  async choosePlace(): Promise<void> {
    const a = this.host.app.vault.adapter;
    const isFolder = async (p: string): Promise<boolean> => !(await a.exists(p)) || (await a.stat(p))?.type === "folder";
    const marked = async (dir: string): Promise<boolean> => { try { return await a.exists(`${dir}/${MARK}`); } catch { return false; } };
    const taken = async (): Promise<boolean> => {
      try {
        if (!(await isFolder(dirOf(FIRST_PLACE))) || !(await isFolder(FIRST_PLACE))) return true;
        if (!(await a.exists(FIRST_PLACE))) return false;
        return (await a.list(FIRST_PLACE)).files.map(nameOf).some((n) => !n.startsWith(".") && !/\.jsonl$|^(desktop\.ini|thumbs\.db)$/i.test(n));
      } catch { return false; }
    };
    try {
      if (!(await marked(FIRST_PLACE)) && (await marked(SECOND_PLACE) || await taken())) this.store.vaultDir = SECOND_PLACE;
    } finally { this.begin(); }
  }
  private isMarked = false;
  private async mark(): Promise<void> {
    if (this.isMarked) return;
    const a = this.host.app.vault.adapter, at = `${this.store.vaultDir}/${MARK}`;
    try { if (!(await a.exists(at))) { await this.mkdirs(this.store.vaultDir); await a.write(at, "Earlier versions of this vault's notes, kept by Stashpad.\n"); } this.isMarked = true; } catch { /* the next save */ }
  }

  // ---- saving

  /** Text in an editor changed. By the person when it isn't what the editor's
   *  `saved` text is: a change from outside (sync, another app or plugin) is
   *  there first. Asked at once: after a slow read the disk can have the new text. */
  async edited(file: TFile, text: () => string | null, saved?: string): Promise<void> {
    if (this.typing.has(file.path)) { this.stopTyping(file.path); this.typed(file.path, saved === undefined ? () => null : text); return; }
    if (!this.placeOf(file)) return;
    const now = text();   // only here: this runs on every key
    if (now === null) return;
    let before = saved;
    if (before === undefined) { try { before = await this.host.app.vault.cachedRead(file); } catch { return; } }
    if (sameText(before, now) || this.typing.has(file.path)) return;
    this.typed(file.path, saved === undefined ? () => null : text);   // not a file's own tab: maybe only a section of it
    // Not under this person's name: it can be anyone's.
    await this.save(file, before, null);   // at once: what it said before isn't anywhere else
  }
  private typed(path: string, text: () => string | null): void {
    this.typing.set(path, { text, timer: this.later(VaultVersions.QUIET_MS, () => void this.quiet(path)) });
  }
  /** Returns how to get what was typed there and not saved as a version yet. */
  private stopTyping(path: string): (() => string | null) | null {
    const t = this.typing.get(path);
    if (!t) return null;
    window.clearTimeout(t.timer); this.timers.delete(t.timer); this.typing.delete(path);
    return t.text;
  }
  private async quiet(path: string): Promise<void> {
    this.typing.delete(path);
    const file = this.file(path);
    if (!file) return;
    try { await this.save(file, await this.host.app.vault.read(file)); } catch { /* unreadable: the next edit saves it */ }
  }
  /** Where this note's versions are saved; null for nowhere. 0.699.0: a Stashpad's
   *  note too, which its tab saves as well (the same text is kept once): without a
   *  tab, or with one opened after the note, an edit in Obsidian's editor wasn't. */
  private placeOf(file: TFile): VersionPlace | null {
    if (file.extension !== "md" || this.isHeld(file.path)) return null;
    const at = this.host.stashpadPlace(file);
    if (at) return this.host.stashpadOn() ? at : null;
    return this.host.on() && !inFolders(file.path, this.host.leftOut()) ? { folder: VAULT, id: file.path } : null;
  }
  private async save(file: TFile, md: string, by = this.host.author()): Promise<void> {
    const body = versionBody(md);
    if (!body.trim() || body.length > VaultVersions.MAX_CHARS) return;
    await this.ready;
    if (!this.file(file.path)) return;
    if (this.placeOf(file)?.folder === VAULT) await this.mark();
    const at = this.file(file.path) && this.placeOf(file);   // asked again, with nothing to wait for before the write: it can have moved
    if (!at) return;
    if (at.folder === VAULT) this.note(at.id, true);
    await this.store.capture(at.folder, at.id, body, by);
  }

  // ---- reading

  /** A note's versions, an ordinary one's or a Stashpad's. */
  async read(file: TFile): Promise<NoteHistoryEntry[]> {
    if (this.host.noPlain(file.path)) return [];
    await this.settle(file);
    const at = this.host.stashpadPlace(file);
    return at ? this.store.read(at.folder, at.id) : (await this.ready, this.store.read(VAULT, file.path));
  }
  /** Put an earlier text back. What the note says now is saved as a version
   *  first, whatever the settings say; nothing changes when that fails. */
  async restore(file: TFile, body: string): Promise<void> {
    if (this.isHeld(file.path)) throw new Error("the note is in an encrypted folder now");
    // What's typed in an open editor and not saved yet is the note's text too.
    for (const l of this.host.app.workspace?.getLeavesOfType("markdown") ?? []) if (l.view instanceof MarkdownView && l.view.file === file) await l.view.save();
    const vault = this.host.app.vault, now = versionBody(await vault.read(file));
    if (now.trim()) {
      const at = this.host.stashpadPlace(file) ?? { folder: VAULT, id: file.path };
      await this.ready;
      if (at.folder === VAULT) this.note(at.id, true);
      await this.store.capture(at.folder, at.id, now, null);
      const kept = await this.store.read(at.folder, at.id);
      if (!kept.some((e) => sameText(e.b, now))) throw new Error("what the note says now couldn't be saved as a version first");
    }
    await vault.process(file, (md) => {
      if (!sameText(versionBody(md), now)) throw new Error("the note changed just now. Open its history again");
      return withBody(md, body);
    });
    const at = this.host.stashpadPlace(file);
    if (at) await this.store.capture(at.folder, at.id, body, this.host.author());
    else await this.save(file, await vault.read(file));
  }

  // ---- following the note

  /** Another device can have saved versions since the folder was listed, so a note
   *  none are known of is looked up on disk. Not for a whole folder of them, one by
   *  one on a slow drive: then the folder is listed again, once, a little later. */
  private mayLook(): boolean {
    if (!this.listed) return true;
    const now = Date.now();
    this.looks = [...this.looks.filter((t) => now - t < 5000), now];
    if (this.looks.length <= VaultVersions.LOOKS) return true;
    this.lookAgain(6000);
    return false;
  }
  static RETRY_MS = 30_000;
  private retries = 0;
  private lookAgain(ms: number): void {
    if (this.again || (ms === VaultVersions.RETRY_MS && this.retries++ >= 20)) return;   // then: the next start
    this.again = this.later(ms, () => { this.again = 0; this.looks = []; void this.lookRound(); });
  }
  /** Notes read at most to find the ones renamed while Obsidian was closed. */
  static MAX_READS = 500;
  static LOOKS = 40;
  private looks: number[] = [];
  private again = 0;
  /** Renames not followed at once, old path (lower case) to new. */
  private skipped = new Map<string, string>();

  async renamed(file: TFile, from: string): Promise<void> {
    const text = this.stopTyping(from);
    if (text) this.typed(file.path, text);
    this.arrived.delete(from);
    if (!this.knows(from) && !this.mayLook()) { this.skipped.set(from.toLowerCase(), file.path); return; }
    if (this.isHeld(file.path)) { await this.forget(from); return; }
    const to = file.path, low = to.toLowerCase(), had = this.knows(from) && !this.maybe.has(from.toLowerCase());
    if (this.skipped.size) this.skipped.set(from.toLowerCase(), to);   // the next step of one that still waits
    this.note(from, false); this.note(to, true); this.maybe.delete(from.toLowerCase());
    if (had) this.maybe.delete(low); else this.maybe.add(low);
    await this.ready;
    const moved = await this.store.moveTo(VAULT, VAULT, from, false, to);
    // A drive that's away: again later. Obsidian says of every file there that it doesn't exist.
    let there = false;
    if (moved) { try { there = (await this.store.raw(VAULT, to)) !== null; } catch { /* away */ } }
    this.maybe.delete(low);
    if (moved && !there && !had) this.note(to, false);   // it has none
    if (!moved || (had && !there)) {
      this.note(from, true); this.skipped.set(from.toLowerCase(), file.path);   // renamed again meanwhile, maybe
      this.lookAgain(VaultVersions.RETRY_MS);
    }
    await this.settle(file);
    this.later(2000, () => void this.settle(file));   // its properties can still be unread now
  }
  /** A Stashpad's note was moved to an ordinary folder. */
  async leftStashpad(file: TFile, folder: string, id: string, copy: boolean): Promise<void> {
    const path = file.path;
    await this.ready;
    this.note(path, true);
    await this.store.moveTo(folder, VAULT, id, copy, path);
  }
  /** Versions kept here of a note that's a Stashpad's now go to its folder, and
   *  of one in a secure folder go altogether. Cheap when there are none. */
  async settle(file: TFile): Promise<void> {
    const path = file.path;
    if (!this.knows(path)) return;
    if (this.host.noPlain(path)) { await this.forget(path); return; }
    const at = this.host.stashpadPlace(file);
    if (!at) return;
    await this.ready;
    if (await this.store.moveTo(VAULT, at.folder, path, false, at.id)) this.note(path, false);
  }

  /** A note's file went. `byLock`: an encryption on this device took it. */
  async deleted(path: string, byLock: boolean): Promise<void> {
    const text = this.stopTyping(path);
    this.arrived.delete(path);
    if (!this.knows(path) && !this.mayLook()) return;
    const at = Date.now(), id = goneId(path, at);
    // 0.699.1: an encryption on another device too, when its file came first.
    if (byLock || this.isHeld(path) || this.lockedBy(path, at)) { await this.forget(path); return; }
    // What was typed just before, while the editor still has it: the note put back
    // with that text is recognised by it. 0.699.5: remembered, never written (it can
    // be encrypted elsewhere already), and the versions still say what they said.
    const typed = versionBody(text?.() ?? "").trim();
    if (typed) this.typedLast.set(id, typed);
    this.note(path, false); this.moving++;
    try {
      await this.ready;
      // Refused: they stay where they are, for the look through all of them at the next start.
      if (!(await this.store.moveTo(VAULT, GONE, path, false, id))) { this.note(path, true); this.typedLast.delete(id); return; }
      this.gone.add(id);
    } finally { this.moving--; }
    if (this.lockedBy(path, at)) { await this.forgetGone(id); return; }
    this.matchSoon();
  }
  /** A note's file came. It can be one that was deleted: put back, or renamed on
   *  another device. Sync can write it empty first. */
  came(path: string): void { this.arrived.set(path, Date.now()); this.matchSoon(); }
  /** An encrypted note came into a secure folder: it can be a note that was moved
   *  there and encrypted on another device, around the time it went here. One made
   *  on this device looks the same, so what was deleted that minute and isn't back
   *  a little later goes too. */
  sealedCame(): void { this.seals.push(Date.now()); this.matchSoon(); }

  static MATCH_MS = 3000;
  /** How long a note that went around an encrypted one's coming has to come back. */
  static SEAL_WAIT_MS = 20_000;
  private seals: number[] = [];
  /** Deletes whose versions are still being moved (slow on a network drive). */
  private moving = 0;
  private matchTimer = 0;
  private matching = false;
  /** What a note that went said last, and at first, for those that went lately. */
  /** Deleted note's id -> what its editor said then, when that wasn't saved yet. */
  private typedLast = new Map<string, string>();
  private lastText = new Map<string, { last: string; oldest: string }>();
  private matchSoon(ms = VaultVersions.MATCH_MS): void {
    if (this.matchTimer || this.matching || this.stopped) { this.matchAgain = true; return; }
    this.matchTimer = this.later(ms, () => { this.matchTimer = 0; void this.match(); });
  }
  private matchAgain = false;
  /** Find the notes that went among the ones that came, all at once: a folder
   *  renamed on another device is as many of each as it has notes. Every file is
   *  read once, not once for each pair. */
  async match(): Promise<void> {
    if (this.matching) return;
    this.matching = true; this.matchAgain = false;
    let next = 0;
    try { next = await this.matchOnce(); } finally {
      this.matching = false;
      if (this.matchAgain || next) this.matchSoon(this.matchAgain ? VaultVersions.MATCH_MS : next);
    }
  }
  /** Returns in how many ms to look again, 0 for not. */
  private async matchOnce(): Promise<number> {
    const now = Date.now(), near = (a: number, b: number): boolean => Math.abs(a - b) < VaultVersions.TWIN_MS;
    const came = [...this.arrived], seals = [...this.seals], went = [...this.gone].map((id) => ({ id, ...readGoneId(id)! })).sort((a, b) => b.at - a.at);
    let next = 0;
    const again = (ms: number): void => { const t = Math.max(ms, VaultVersions.MATCH_MS); next = next ? Math.min(next, t) : t; };
    /** When notes came that this round can't tell about: empty or unreadable yet, or a move that failed. */
    const unsure: number[] = [];
    let from = Infinity, to = -Infinity;
    for (const [, at] of came) { from = Math.min(from, at); to = Math.max(to, at); }
    const lately = went.filter((g) => g.at > from - VaultVersions.TWIN_MS && g.at < to + VaultVersions.TWIN_MS);
    const before = new Map<string, string[]>();
    for (const g of went) { const l = before.get(g.path); if (l) l.push(g.id); else before.set(g.path, [g.id]); }
    const byText = new Map<string, { path: string; at: number }[]>(), left: { id: string; path: string; at: number; last: string; oldest: string }[] = [];
    for (const [path, at] of came) {
      const same = before.get(path), file = this.file(path);
      if (!file || (!same && !lately.length)) continue;
      let body: string;
      try { body = versionBody(await this.host.app.vault.cachedRead(file)); } catch { unsure.push(at); again(0); continue; }
      if (!body.trim()) { unsure.push(at); again(0); continue; }
      let found = false;
      // The newest first: a note deleted twice is the later one.
      for (const id of same ?? []) if (this.typedLast.get(id) === body.trim() || isTheNote(body, await this.store.read(GONE, id))) { found = true; if (!(await this.take(id, file))) { unsure.push(at); again(0); } break; }
      if (found) continue;
      const key = body.trim(), l = byText.get(key);
      if (l) l.push({ path, at }); else byText.set(key, [{ path, at }]);
    }
    if (byText.size) for (const g of lately) {
      if (!this.gone.has(g.id)) continue;
      let said = this.lastText.get(g.id);
      if (!said) { const v = await this.store.read(GONE, g.id); if (!v.length) continue; said = { last: v[v.length - 1].b.trim(), oldest: v[0].b }; this.lastText.set(g.id, said); }
      const last = said.last;
      const l = (last.trim() && byText.get(last)) || byText.get(this.typedLast.get(g.id) ?? "") || [], fits = l.filter((c) => near(c.at, g.at));
      const c = fits.find((x) => nameOf(x.path) === nameOf(g.path)) ?? fits[0], file = c && this.file(c.path);
      if (!file) { if (last.trim()) left.push({ ...g, ...said }); continue; }
      if (await this.take(g.id, file)) l.splice(l.indexOf(c), 1); else { unsure.push(c.at); again(0); }
    }
    // Edited there before it was renamed: the one that has most of its lines. Found
    // by line, not pair by pair; lines that many have (a template's) don't help.
    if (left.length) {
      const at = new Map<string, number[]>(), rest = [...byText].flatMap(([text, l]) => l.map((c) => ({ ...c, lines: textLines(text) })));
      rest.forEach((c, i) => { for (const line of c.lines) { const l = at.get(line); if (l) l.push(i); else at.set(line, [i]); } });
      const used = new Set<number>();
      for (const g of left) {
        const lines = textLines(g.last), hits = new Map<number, number>();
        for (const line of lines) { const l = at.get(line); if (l && l.length <= 20) for (const i of l) hits.set(i, (hits.get(i) ?? 0) + 1); }
        const best = [...hits].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([i]) => i).find((i) => !used.has(i) && near(rest[i].at, g.at) && isLikely(rest[i].lines, lines, textLines(g.oldest), false));
        const file = best === undefined ? null : this.file(rest[best].path);
        if (!file) continue;
        used.add(best!);
        if (!(await this.take(g.id, file))) { unsure.push(rest[best!].at); again(0); }
      }
    }
    // Measured from when this round began, and not while a note that came is still to be looked at.
    if (seals.length) { const seen = new Map(came); for (const [p, at] of this.arrived) if (seen.get(p) !== at) { unsure.push(at); again(0); } }
    for (const g of went) {
      if (!this.gone.has(g.id) || !seals.some((s) => near(s, g.at))) continue;
      const wait = g.at + VaultVersions.SEAL_WAIT_MS - now;
      if (wait > 0 || this.moving || unsure.some((t) => near(t, g.at))) again(wait); else { await this.forgetGone(g.id); if (this.gone.has(g.id)) again(0); }
    }
    // Not while deletes are still being worked off: what they match is in here.
    if (!this.moving) {
      const old = now - VaultVersions.TWIN_MS;
      for (const [p, at] of came) if (at < old && this.arrived.get(p) === at) this.arrived.delete(p);
      // An encrypted note's coming stays until what went around it is dealt with (a drive that's away: ten minutes).
      const waiting = [...this.gone].map((id) => readGoneId(id)!.at);
      this.seals = this.seals.filter((s) => s >= old || (now - s < VaultVersions.LOCK_MS && waiting.some((at) => near(s, at))));
      for (const id of [...this.lastText.keys()]) if (!this.gone.has(id) || readGoneId(id)!.at < old) this.lastText.delete(id);
    }
    for (const id of [...this.typedLast.keys()]) if (!this.moving && !this.gone.has(id)) this.typedLast.delete(id);
    return next;
  }
  /** The versions of a note that went are this one's. */
  private async take(id: string, file: TFile): Promise<boolean> {
    const path = file.path;
    if (!this.file(path) || !this.gone.has(id)) return false;
    if (this.isHeld(path)) { await this.forgetGone(id); return !this.gone.has(id); }   // moved into a secure folder elsewhere
    if (!(await this.store.moveTo(GONE, VAULT, id, false, path))) return false;
    this.gone.delete(id); this.note(path, true); this.arrived.delete(path);
    await this.settle(file);
    return true;
  }

  // ---- encryption: versions are readable copies of the note's text

  async forget(path: string): Promise<void> {
    await this.ready;
    if (await this.store.forget(VAULT, path)) this.note(path, false);
  }
  private async forgetGone(id: string): Promise<void> { if (await this.store.forget(GONE, id)) this.gone.delete(id); }
  private lockedBy(path: string, at: number): boolean {
    return this.lockedAt.some((l) => inside(path, l.folder) && Math.abs(at - l.at) < VaultVersions.LOCK_MS);
  }
  /** A locked file came, from here or another device: the notes it took can have
   *  been deleted just before. */
  async lockedCame(metaPath: string): Promise<void> {
    const l = await this.host.lockedFolder(metaPath), now = Date.now();
    if (!l) return;
    this.lockedAt = [...this.lockedAt.filter((x) => now - x.at < VaultVersions.LOCK_MS), { ...l, at: now }];
    await this.ready;
    for (const id of [...this.gone]) { const g = readGoneId(id); if (g && this.lockedBy(g.path, g.at)) await this.forgetGone(id); }
  }

  /** The note a stored id is of. On most disks a folder renamed only in its capitals
   *  keeps its old name among the versions, as it's one and the same there. A note
   *  that's gone: the folder it was in, as that's written now. */
  private real(id: string): string {
    if (this.file(id)) return id;
    const v = this.host.app.vault as unknown as { getAbstractFileByPathInsensitive?: (p: string) => { path: string } | null };
    const find = (p: string): string | null => v.getAbstractFileByPathInsensitive?.(p)?.path
      ?? this.host.app.vault.getAllLoadedFiles?.().find((f) => f.path.toLowerCase() === p.toLowerCase())?.path ?? null;
    const at = find(id);
    if (at) return at;
    const dir = dirOf(id), there = dir && find(dir);
    return there ? `${there}/${nameOf(id)}` : id;
  }

  /** A folder's files go into one encrypted file (`work`): its notes' versions go
   *  in with them. They're copied in, and removed here only once that worked.
   *  Returns the work's result and how many files this added. */
  async packInto<R>(folder: string, work: () => Promise<R>): Promise<{ result: R; packed: number; left: number }> {
    await this.ready;
    const a = this.host.app.vault.adapter, at = `${folder}/${PACKED}`;
    await this.unpackFrom(folder);   // left there by a decryption that couldn't bring them back, or an older release
    this.held.add(folder);
    const wrote: string[] = [];
    let before = false, done = false;
    const mine = (id: string): boolean => inside(id.toLowerCase(), folder.toLowerCase());
    let packed = 0;
    try {
      before = await a.exists(at);   // still: those go along
      const live: string[] = [];
      for (const id of (await this.store.storedInVault(VAULT)).filter(mine)) {
        const path = this.real(id);
        if (!inside(path, folder)) continue;   // another folder, on a disk where capitals count
        live.push(id);
        const raw = await this.store.raw(VAULT, id), name = `${at}/${path.slice(folder.length + 1)}`;
        if (raw === null) continue;
        let to = `${name}.jsonl`;
        // One that couldn't be brought back is there: beside it. `unpackFrom` puts the two together.
        for (let n = 2; before && await a.exists(to); n++) to = `${name} ${n}.jsonl`;
        await this.mkdirs(dirOf(to)); await a.write(to, raw); wrote.push(to); packed++;
      }
      const result = await work();
      done = true;
      let left = 0;
      for (const id of live) if (!(await this.store.forget(VAULT, id))) left++; else this.note(id, false);
      for (const id of await this.store.storedInVault(GONE)) if (mine(readGoneId(id)?.path ?? id)) { if (await this.store.forget(GONE, id)) this.gone.delete(id); else left++; }
      return { result, packed, left };
    } finally {
      this.held.delete(folder);
      try {
        if (before && !done) { for (const p of wrote) await a.remove(p); }
        else if (await a.exists(at)) await a.rmdir(at, true);
      } catch (e) { console.warn("[Stashpad] couldn't remove the copies made for an encrypted folder", e); }
    }
  }
  /** The folder was decrypted: its notes' versions come back. Returns how many. */
  async unpackFrom(folder: string): Promise<number> {
    await this.ready;
    const a = this.host.app.vault.adapter, at = `${folder}/${PACKED}`;
    let n = 0, left = 0;
    const walk = async (dir: string): Promise<void> => {
      const l = await a.list(dir);
      for (const p of l.files) {
        const id = `${folder}/${p.slice(at.length + 1).replace(/\.jsonl$/, "").replace(/(\.md) \d+$/, "$1")}`;   // " 2": see `packInto`
        if (!p.endsWith(".jsonl") || this.isHeld(id)) { left++; continue; }
        try { await this.store.putBack(VAULT, id, await a.read(p)); this.note(id, true); await a.remove(p); n++; } catch { left++; }
      }
      for (const d of l.folders) await walk(d);
    };
    try {
      if (!(await a.exists(at))) return 0;
      await walk(at);
      if (!left) await a.rmdir(at, true);
    } catch (e) { console.warn("[Stashpad] couldn't bring back the versions of a decrypted folder", e); }
    return n;
  }
  private async mkdirs(dir: string): Promise<void> {
    const a = this.host.app.vault.adapter;
    let cur = "";
    for (const part of dir.split("/")) { cur = cur ? `${cur}/${part}` : part; if (!(await a.exists(cur))) await a.mkdir(cur); }
  }

  // ---- once after start

  /** What happened while Obsidian was closed (or too fast to follow: `mayLook`),
   *  and the 30 days. */
  async lookRound(): Promise<void> {
    await this.ready;
    const store = this.store, vault = this.host.app.vault, stored: string[] = [];
    try {
      for (const id of await store.storedInVault(VAULT)) stored.push(id);
      for (const id of await store.storedInVault(GONE)) if (readGoneId(id)) this.gone.add(id);
    } catch { if (this.skipped.size) this.lookAgain(VaultVersions.RETRY_MS); return; /* not readable now: the next start */ }
    // Nothing at all, though there were some: the drive is away.
    if (!stored.length && this.known.size) {
      let there = false;
      try { there = await vault.adapter.exists(`${store.vaultDir}/${MARK}`); } catch { /* away */ }
      if (!there) { this.lookAgain(VaultVersions.RETRY_MS); return; }
    }
    const skipped = this.skipped;
    this.skipped = new Map();
    for (const id of stored) this.note(id, true);
    this.listed = true;
    const whole = await this.host.lockedWhole(), covered = (p: string): boolean => this.isHeld(p) || whole.some((f) => inside(p.toLowerCase(), f.toLowerCase()));
    const orphans: string[] = [];
    for (const id of stored) {
      let path = this.real(id);
      // A sync service's second copy of a file ("Plan.md 2.jsonl").
      const twin = this.file(path) ? null : /^([\s\S]+?\.md)[ .(_-][\s\S]*$/.exec(id)?.[1];
      if (twin && this.file(this.real(twin))) path = this.real(twin);
      if (path !== id && this.file(path)) { if (!(await store.moveTo(VAULT, VAULT, id, false, path))) continue; this.note(id, false); this.note(path, true); }
      const file = this.file(path);
      if (file) { await this.settle(file); continue; }
      let to: string | undefined = path, hops = 0;
      while (to && !this.file(to) && hops++ < 50) to = skipped.get(to.toLowerCase());
      const now = to ? this.file(to) : null;
      if (now) { await this.renamed(now, path); continue; }
      let there = true;
      try { there = await vault.adapter.exists(path); } catch { /* not sure: leave it */ }
      if (there) continue;
      if (covered(path)) await this.forget(path); else orphans.push(path);
    }
    // Renamed or moved meanwhile: the one note with that name, if it has that text.
    if (orphans.length) {
      const named = new Map<string, TFile[]>(), renamed: { path: string; last: string }[] = [];
      for (const f of vault.getMarkdownFiles()) { const at = named.get(f.name); if (at) at.push(f); else named.set(f.name, [f]); }
      for (const path of orphans) {
        const at = (named.get(nameOf(path)) ?? []).filter((f) => !this.knows(f.path));
        const versions = await store.read(VAULT, path), file = at.length === 1 ? at[0] : null;
        let same = false;
        try { same = !!file && isTheNote(versionBody(await vault.cachedRead(file)), versions, false); } catch { /* no */ }
        if (file && same) await this.renamed(file, path); else if (versions.length) renamed.push({ path, last: versions[versions.length - 1].b.trim() }); else await this.deleted(path, false);
      }
      // With another name: the one that has exactly its text. Sizes say which to
      // read: less the properties, whose length is known in characters; what those
      // take more in bytes is worked out from their values. For a note Obsidian
      // hasn't indexed yet there's only the upper limit.
      const bytes = (t: string): number => new TextEncoder().encode(t).length;
      const free = (renamed.length ? vault.getMarkdownFiles() : []).filter((f) => !this.knows(f.path)).map((f) => {
        const c = this.host.app.metadataCache.getFileCache(f), props = c?.frontmatterPosition?.end.offset ?? 0;
        const said = props ? JSON.stringify(c?.frontmatter ?? {}) : "", most = f.stat.size - props;
        return { f, least: c ? most - (bytes(said) - said.length) - 128 : 0, most };
      });
      const texts = new Map<string, string | null>(), times = new Map<string, number>();
      for (const { last } of renamed) times.set(last, (times.get(last) ?? 0) + 1);
      for (const { path, last } of renamed) {
        const size = bytes(last), fits: TFile[] = [];
        let sure = !!last.trim() && times.get(last) === 1;   // two that said the same: which is it?
        if (sure) for (const { f, least, most } of free) {
          if (size < least || size > most) continue;
          let text = texts.get(f.path);
          if (text === undefined) {
            if (texts.size >= VaultVersions.MAX_READS) { sure = false; break; }
            try { text = versionBody(await vault.cachedRead(f)).trim(); } catch { text = null; }
            texts.set(f.path, text);
          }
          if (text === null) sure = false; else if (text === last) fits.push(f);
        }
        if (sure && fits.length === 1) await this.renamed(fits[0], path); else await this.deleted(path, false);
      }
    }
    if (!this.skipped.size) this.retries = 0;   // the drive works
    for (const id of [...this.gone]) {
      const g = readGoneId(id)!;
      const file = this.file(g.path);
      if (file) {
        let same = false;
        try { same = isTheNote(versionBody(await vault.cachedRead(file)), await store.read(GONE, id)); } catch { /* no */ }
        if (same && await this.take(id, file)) continue;
      }
      if (covered(g.path) || this.lockedBy(g.path, g.at) || Date.now() - g.at > VaultVersions.KEEP_DAYS * 86_400_000) await this.forgetGone(id);
    }
  }
  /** Versions an older release left in an ordinary folder the way a Stashpad keeps
   *  them, when a note moved there. `byId`: where each id's notes are. */
  async bringIn(folder: string, byId: ReadonlyMap<string, string[]>): Promise<void> {
    await this.ready;
    try { if (!(await this.host.app.vault.adapter.exists(`${folder}/.stashpad/history`))) return; } catch { return; }
    const { live, parked } = await this.store.stored(folder);
    for (const id of new Set([...live, ...parked])) {
      const at = byId.get(id) ?? [], file = at.length === 1 ? this.file(at[0]) : null;
      if (!file || this.isHeld(file.path)) continue;   // gone, or copies: they stay
      const to = this.host.stashpadPlace(file);
      if (to) await this.store.moveTo(folder, to.folder, id, false, to.id); else await this.leftStashpad(file, folder, id, false);
    }
  }
  /** Every folder of the vault, for the first look for strays. */
  static allFolders(app: App): string[] {
    const out: string[] = [], walk = (d: TFolder): void => { for (const c of d.children) if (c instanceof TFolder) { out.push(c.path); walk(c); } };
    walk(app.vault.getRoot());
    return out.sort();
  }
}
