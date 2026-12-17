/** Replies to notes that get encrypted (0.709.1, RL-15). A reply keeps the title and
 *  first line of the note it answers, so encrypting that note left them readable.
 *  They're replaced when the note goes and put back from the note when it's readable
 *  again. Then one question for all the replies of a lock.
 *
 *  When they're put back (0.709.2). With sync, the reply, the note and the locked file
 *  come in any order, and a quote written back while the note is about to go stays for
 *  good. So never because a reply came in, or at startup, and never while a locked file
 *  holds the note: only because the note or the reply was unlocked here, or because the
 *  note's file appeared after this device saw that it was gone. The device that unlocks
 *  puts them back, and the others get that with the reply. */
import { TFile } from "obsidian";
import type StashpadPlugin from "./main";
import { bodyOf } from "./arrived-elsewhere";
import { readId } from "./id-service";
import type { LockedAway } from "./lock-records";
import { writeOwnProps } from "./own-props-write";
import { lockNotes, type Locked, type NoteRef } from "./readable/lock-notes";
import { lookOf } from "./readable/rules";
import type { Look } from "./readable/types";
import { draftsWithout, insideOf, readableTargets, replaceQuote, replacedFor, replyBlurb, replyPayload, replyState, secureReplyLine, type ReplyState } from "./reply-quotes";
import { STASHPAD_VIEW_TYPE } from "./types";
import { titleFromBasename } from "./slug-service";

/** What the reply said when it was matched. */
export interface Said { to: string | null; blurb: unknown }
export interface Reply { file: TFile; ref: NoteRef; state: ReplyState; was: Said }
export interface Quote { link: string | null; blurb: string | null }
/** Is it in a trash folder? Its quote goes too, but nobody is asked about it. */
const inTrash = (path: string): boolean => /(^|\/)trash\//.test(path);
const keyOf = (reply: string, note: string): string => `${reply} ${note}`;
const forget = (of: Map<string, unknown>, note: string): void => { for (const k of of.keys()) if (k.endsWith(` ${note}`)) of.delete(k); };
const dirOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf("/")));

/** The readable replies whose note isn't readable, from Obsidian's index: no note is read. */
export function repliesOf(plugin: StashpadPlugin, look: Look, gone?: ReadonlyMap<string, string>): Reply[] {
  const { app } = plugin, out: Reply[] = [];
  for (const file of app.vault.getMarkdownFiles()) {
    const fm = app.metadataCache.getFileCache(file)?.frontmatter;
    if (!fm?.replyTo) continue;
    const id = readId(fm.id), state = replyState(file.path, fm, look, resolves(plugin, file.path), gone);
    if (id && state && !plugin.secureFolderOf(file.path)) out.push({ file, ref: { path: file.path, id }, state, was: { to: readId(fm.replyTo), blurb: fm.replyToBlurb } });
  }
  return out;
}
const resolves = (plugin: StashpadPlugin, from: string) => (link: string): boolean => !!plugin.app.metadataCache.getFirstLinkpathDest(link, from);

/** `kept`: how many still have the quote, because the file couldn't be written. */
export function asksAbout(n: number, kept = 0): string {
  const one = n === 1, them = one ? "it" : "them";
  const quote = !kept ? `What ${one ? "it" : "they"} quoted was taken out.`
    : kept === n ? `What ${one ? "it" : "they"} quoted is still in ${them}, because ${one ? "the file" : "the files"} couldn't be written. Stashpad tries again.`
    : `What they quoted was taken out, except in ${kept}: ${kept === 1 ? "that file" : "those files"} couldn't be written. Stashpad tries again.`;
  return `${one ? "1 reply to a note" : `${n} replies to notes`} you just encrypted can still be read. ${quote} Encrypt ${them} too? If not now, you'll find ${them} in the list in Encryption settings.`;
}
/** What the question's answer did. */
export function encryptedWords({ locked, left, lost }: Pick<Locked, "locked" | "left" | "lost">): string {
  const n = (x: number): string => (x === 1 ? "1 reply" : `${x} replies`), bad = left + lost;
  return [
    locked && (locked === 1 && !bad ? "Encrypted the reply." : `Encrypted ${n(locked)}.`),
    left && `${n(left)} ${left === 1 ? "is" : "are"} still readable. You'll find ${left === 1 ? "it" : "them"} in the list in Encryption settings.`,
    lost && `${n(lost)} couldn't be found, so ${lost === 1 ? "it wasn't" : "they weren't"} encrypted.`,
  ].filter(Boolean).join(" ");
}

export class LockedReplies {
  /** Longer than one note takes to lock, or a run asks twice. */
  static readonly WAIT_MS = 4000;
  /** Then again: for a file that couldn't be written, or a locked file that a sync
   *  service hasn't taken away yet. */
  static readonly AGAIN_MS: readonly number[] = [10_000, 30_000, 60_000, 300_000, 900_000];
  private again = 0;
  /** Path → id of what locks took, until the replies to it are done. */
  private gone = new Map<string, string>();
  /** The ones being dealt with now. */
  private doing: ReadonlyMap<string, string> = new Map();
  /** Files an unlock here just brought back. */
  private back = new Set<string>();
  /** Notes with a reply that has the line, and the copies there were when this device
   *  saw that the note itself was gone. */
  private absent = new Map<string, ReadonlySet<string>>();
  /** Those that came back since. */
  private came = new Set<string>();
  /** Asked about this session: notes lock again on a timer. */
  private asked = new Set<string>();
  /** Encrypted because of the question: their own replies go to the list, or a long
   *  thread would ask once per reply. */
  private quiet = new Set<string>();
  private encrypting = false;
  /** What a reply said when a lock was matched to it, and where its note was, by
   *  `keyOf`. The first is kept while that lock is tried again: words typed since are
   *  the person's. The second says which encrypted folder has the note, as a folder
   *  encrypted as a whole doesn't (0.709.3). */
  private first = new Map<string, Said>();
  private pointed = new Map<string, readonly string[]>();
  /** Old → new id of notes that an unlock here had to give a new one. */
  private renamed = new Map<string, string>();
  /** Files moved out of a secure folder here. */
  private out = new Set<string>();
  private stopped = false;
  private timer: number | null = null;
  /** Obsidian's index is complete: before that, one copy of a note can look like the only one. */
  private started = false;
  private busy: Promise<void> = Promise.resolve();

  constructor(private plugin: StashpadPlugin) {}

  /** A lock took these. `paths` starts with the notes, in the order of `ids`. */
  wentAway(a: Pick<LockedAway, "ids" | "paths">): void {
    a.ids.forEach((id, i) => { if (a.paths[i]) this.gone.set(a.paths[i], id); this.came.delete(id); this.renamed.delete(id); forget(this.first, id); if (this.encrypting) this.quiet.add(id); });
    if (a.ids.length) this.soon();
  }
  /** The ids and paths `wentAway` takes: asked before the files go. */
  namesOf(files: readonly TFile[]): Pick<LockedAway, "ids" | "paths"> {
    const of = files.flatMap((f) => { const id = this.idOf(f.path); return id ? [{ id, path: f.path }] : []; });
    return { ids: of.map((x) => x.id), paths: of.map((x) => x.path) };
  }
  private idOf(path: string): string | null {
    const { app } = this.plugin, f = app.vault.getAbstractFileByPath(path);
    return f instanceof TFile ? readId(app.metadataCache.getFileCache(f)?.frontmatter?.id) : null;
  }
  /** `idRemap`: the id each note had → the one it has now. */
  unlocked(paths: readonly string[], idRemap: Readonly<Record<string, string>> = {}): void {
    for (const p of paths) this.back.add(p);
    for (const [was, id] of Object.entries(idRemap)) if (was !== id) this.renamed.set(was, id);
    this.soon();
  }
  /** Out of a secure folder, so readable again. */
  movedOut(paths: readonly string[]): void { for (const p of paths) this.out.add(p); if (paths.length) this.unlocked(paths); }
  /** Obsidian read a note's properties: here, or after a sync. */
  noteRead(path: string, fm: Record<string, unknown> | undefined): void {
    const id = readId(fm?.id)?.trim(), was = id ? this.absent.get(id) : undefined;
    if (id && was && !was.has(path)) { this.absent.delete(id); this.came.add(id); if (this.started) this.soon(); }
    // Looked at to see whether its note is gone.
    else if (this.started && replacedFor(fm)) this.soon();
  }
  atStart(): Promise<void> { this.started = true; return this.look(); }
  /** For good: Stashpad is being turned off. */
  stop(): void { this.stopped = true; this.clearTimer(); }
  private clearTimer(): void { if (this.timer !== null) window.clearTimeout(this.timer); this.timer = null; }

  private soon(ms?: number): void {
    this.clearTimer();
    if (this.stopped) return;
    if (ms === undefined) this.again = 0;
    this.timer = window.setTimeout(() => { this.timer = null; void this.look().catch((e) => console.warn("[Stashpad] couldn't look at the replies to encrypted notes", (e as Error)?.name)); }, ms ?? LockedReplies.WAIT_MS);
  }
  /** One at a time. */
  look(): Promise<void> { return this.busy = this.busy.catch(() => {}).then(() => this.run()); }
  private async now(): Promise<{ look: Look; sure: boolean }> {
    const { plugin } = this, sweep = plugin.historySweep, locked = await sweep.lockedFiles.all();
    return { look: lookOf(locked, sweep.liveNotes(), plugin.everyStashpad(), plugin.secureMarkerFolders()), sure: !sweep.lockedFiles.unread };
  }
  private nowGone(id: string, look: Look): void {
    this.came.delete(id);
    this.absent.set(id, new Set((look.notes.get(id) ?? []).filter((p) => this.plugin.app.vault.getAbstractFileByPath(p))));
  }

  /** The encrypted folder its note went into still has it: a readable note with that id is a copy. */
  private hidden(reply: string | null, id: string, look: Look): boolean {
    return !!reply && !!this.pointed.get(keyOf(reply, id))?.some((p) => insideOf(look.whole, p));
  }

  private async run(): Promise<void> {
    if (this.stopped) return;
    const { plugin } = this, { app } = plugin, gone = this.doing = this.gone, back = this.back, came = new Set(this.came);
    this.gone = new Map(); this.back = new Set();
    const { look, sure } = await this.now();
    for (const p of back) { const id = this.idOf(p); if (!id) continue; came.add(id); if (this.out.delete(p)) forget(this.pointed, id); }
    for (const id of this.renamed.keys()) came.add(id);
    const there = (p: string): Promise<boolean> => app.vault.adapter.exists(p).catch(() => true);
    const ask: NoteRef[] = [], waits = new Set<string>(), waitsBack = new Set<string>(), keep = new Set<string>();
    let kept = 0;
    for (const { file, ref, state, was } of repliesOf(plugin, look, gone)) {
      if (state.replaced) {
        if (!(state.here || this.renamed.has(state.id)) || this.hidden(ref.id, state.id, look)) { if (!this.absent.has(state.id) && (came.has(state.id) || !this.came.has(state.id))) this.nowGone(state.id, look); continue; }
        if (!came.has(state.id) && !back.has(file.path)) continue;
        if (await this.putBack(file, state, look, sure) !== "wait") continue;
        if (came.has(state.id)) waits.add(state.id); else waitsBack.add(file.path);
        continue;
      }
      const taken = state.gone;
      if (!taken.length && !(back.has(file.path) && state.locked && state.certain)) continue;
      // The note is back (undone): the quote stays. Or the reply went as well.
      if ((await Promise.all(taken.map(there))).some(Boolean) || !(await app.vault.adapter.exists(file.path).catch(() => false))) continue;
      const key = keyOf(ref.id, state.id), said = this.first.get(key) ?? was;
      this.first.set(key, said);
      const did = await this.takeOut(file, state.id, said, taken);
      // Changed since: it's left as it is, and on the list.
      if (did === "failed") { if (taken.length) for (const p of taken) keep.add(p); else waitsBack.add(file.path); }
      if (did === "changed") continue;
      if (!taken.length || inTrash(file.path) || this.asked.has(key)) continue;
      this.asked.add(key);
      if (this.quiet.has(state.id)) continue;
      ask.push(ref); if (did === "failed") kept++;
    }
    await this.drafts(gone, there).catch((e) => console.warn("[Stashpad] couldn't save the drafts without an encrypted note's title", (e as Error)?.name));
    for (const [p, id] of gone) if (keep.has(p) && !this.gone.has(p)) this.gone.set(p, id);
    this.doing = new Map();
    for (const id of came) if (!waits.has(id)) { this.came.delete(id); this.renamed.delete(id); } else if (!this.absent.has(id)) this.came.add(id);
    for (const p of waitsBack) this.back.add(p);
    if (ask.length && !this.stopped) this.ask(ask, kept);
    if (!keep.size && !waitsBack.size) this.first.clear();
    if (!keep.size && !waits.size && !waitsBack.size) return;
    const ms = LockedReplies.AGAIN_MS[this.again++];
    if (ms !== undefined) { if (this.timer === null) this.soon(ms); return; }
    // Given up: it's on the list.
    for (const p of keep) this.gone.delete(p);
    this.came.clear(); this.back.clear(); this.renamed.clear(); this.first.clear();
  }

  /** The quote and title go; what the reply says itself isn't touched. `from`: where its note was. */
  async takeOut(file: TFile, id: string, was: Said, from: readonly string[] = []): Promise<"done" | "changed" | "failed"> {
    try {
      let done = false;
      await writeOwnProps(this.plugin.app, file, (fm) => {
        // Made a reply to another note meanwhile, or the quote was edited.
        if (readId(fm.replyTo) !== was.to || fm.replyToBlurb !== was.blurb) return;
        const self = readId(fm.id);
        replaceQuote(fm, id); done = true;
        if (self) this.pointed.set(keyOf(self, id), from);
      });
      if (done && !this.absent.has(id)) this.absent.set(id, new Set((this.plugin.historySweep.liveNotes().get(id) ?? []).filter((p) => this.plugin.app.vault.getAbstractFileByPath(p))));
      return done ? "done" : "changed";
    } catch (e) { console.warn("[Stashpad] couldn't take the quote out of a reply to an encrypted note", (e as Error)?.name); return "failed"; }
  }

  /** The quote of a replaced reply, from its note. Null: which of several copies it was
   *  to isn't known. "wait": a locked file holds the note, or one that can't be read may. */
  private async quoteOf(state: ReplyState, look: Look, sure: boolean, self: string): Promise<{ link: string; blurb: string } | null | "wait"> {
    const { vault } = this.plugin.app, now = this.renamed.get(state.id), at = readableTargets(now ?? state.id, state.near, look).filter((p) => p !== self);
    if (this.hidden(this.idOf(self), state.id, look)) return null;
    // Or Obsidian hasn't read the note with its new id yet.
    if (look.holds.has(state.id) || (now && !at.length)) return "wait";
    if (at.length !== 1) return null;
    if (!sure && dirOf(at[0]) !== state.near) return "wait";
    const note = vault.getAbstractFileByPath(at[0]);
    if (!(note instanceof TFile)) return null;
    const blurb = replyBlurb(bodyOf(await vault.cachedRead(note)));
    return replyPayload(note.path, blurb || titleFromBasename(note.basename), blurb);
  }
  private async putBack(file: TFile, state: ReplyState, look: Look, sure: boolean): Promise<"done" | "no" | "wait"> {
    try {
      const q = await this.quoteOf(state, look, sure, file.path);
      if (!q || q === "wait") return q ?? "no";
      await writeOwnProps(this.plugin.app, file, (fm) => { if (replacedFor(fm) === state.id) { fm.replyTo = q.link; fm.replyToBlurb = q.blurb; } });
      return "done";
    } catch (e) { console.warn("[Stashpad] couldn't put the quote back into a reply", (e as Error)?.name); return "wait"; }
  }

  /** What an Undo or Redo may write into the reply at `path` (0.709.2): the line while
   *  its note is encrypted, and the quote again when it isn't any more. */
  async quoteNow(path: string, v: Quote): Promise<Quote> {
    if (!v.link) return v;
    const { look, sure } = await this.now();
    const s = replyState(path, { replyTo: v.link, replyToBlurb: v.blurb }, look, resolves(this.plugin, path), new Map([...this.doing, ...this.gone]));
    if (!s) return v;
    if (s.replaced) { const q = s.here ? await this.quoteOf(s, look, sure, path) : null; return q && q !== "wait" ? q : v; }
    if (s.here || !(s.locked || s.gone.length || this.absent.has(s.id))) return v;
    this.nowGone(s.id, look);
    return { link: s.id, blurb: secureReplyLine(s.id) };
  }

  /** Unsent replies to them keep their title too, in the settings file and in the box. */
  private async drafts(gone: ReadonlyMap<string, string>, there: (p: string) => Promise<boolean>): Promise<void> {
    const { plugin } = this, really = new Map<string, string>();
    if (!gone.size) return;
    for (const [p, id] of gone) if (!(await there(p))) really.set(p, id);
    // The open box first: it writes what it has into its draft.
    for (const leaf of plugin.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) (leaf.view as unknown as { replyTargetGone?(gone: ReadonlyMap<string, string>): void }).replyTargetGone?.(really);
    const all = draftsWithout(plugin.settings.composerDrafts ?? {}, really);
    if (!all) return;
    plugin.settings.composerDrafts = all;
    await plugin.saveSettings();
  }

  private ask(refs: readonly NoteRef[], kept: number): void {
    const { notifications } = this.plugin;
    notifications.show({
      message: asksAbout(refs.length, kept), kind: "warning", category: "system", duration: 0,
      actions: [
        { label: refs.length === 1 ? "Encrypt it too" : "Encrypt them too", onClick: async () => {
          this.encrypting = true;
          try {
            const did = await lockNotes(this.plugin, refs);
            notifications.show({ message: encryptedWords(did), kind: did.left || did.lost ? "warning" : "success", category: "system" });
          } finally { this.encrypting = false; }
        } },
        { label: "Not now", onClick: () => {} },
      ],
    });
  }
}
