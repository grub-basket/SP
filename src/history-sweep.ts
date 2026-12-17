/* Version histories whose note isn't beside them any more (0.653.48, phase 2
 * review (p) round 6). A version is a plain copy of a note's text, and a lock
 * only takes the versions next to the note, on the device that locks:
 *  - M1: a note that had changed folder by an archive, or a drag in the file
 *    explorer, left its versions in the old folder. They follow the note now
 *    (main.ts), and the ones left earlier are brought over at start.
 *  - M2: another device sees only the note's file go, and kept its own versions
 *    readable. They're removed once a locked file says it holds that note. They
 *    can't be put into it without the key, so versions only that device had go. */
import { TFile, TFolder, type App } from "obsidian";
import { parseIdFromFilename } from "./slug-service";
import type { NoteHistoryStore } from "./note-history";
import { readId } from "./id-service";
import { LockedFiles } from "./locked-files";
import { inSecureFolder } from "./secure-write-guard";

const dirOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf("/")));
const idInName = (p: string): string | null => parseIdFromFilename(p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/, ""));

export class HistorySweep {
  /** After a note's file went. Longer than NoteHistoryStore.TRASH_DELAY_MS, and
   *  long enough for a rename that arrives as delete + create. */
  static WAIT_MS = 8000;
  private gone = new Map<string, { folder: string; id: string; at: number; twin: boolean }>();
  /** Files that came in this session, with when. */
  private arrived = new Map<string, { at: number; named: string | null; id?: string }>();
  /** Two files with one id that were both there this long are two copies; less,
   *  and it can be one note moving (the new file first, then the old one gone). */
  static TWIN_MS = 10 * 60_000;
  readonly lockedFiles: LockedFiles;
  private timer = 0;
  constructor(private app: App, private store: () => NoteHistoryStore, private folders: () => string[],
    /** 0.690.0: the one note with this id is an ordinary one now (vault-versions.ts
     *  takes its versions from `folder`). False: it's a Stashpad's. */
    private toOrdinary: (path: string, folder: string, id: string) => Promise<boolean> = async () => false) { this.lockedFiles = new LockedFiles(app); }

  /** A file came in, or changed folder. */
  noteArrived(path: string): void {
    const id = idInName(path);
    this.arrived.set(path, { at: Date.now(), named: id });
    if (id) this.isAt(path, id);
  }
  /** Its properties were read. Returns an id not seen on it before, when it isn't
   *  the one its name had when it came in (a note named by hand). A synced file can come in
   *  empty, be given an id here, and then be filled with its own. */
  idRead(path: string, prop: unknown): string | null {
    const a = this.arrived.get(path), id = readId(prop)?.trim();
    if (!a || !id || a.id === id) return null;
    a.id = id;
    if (id === a.named) return null;
    this.isAt(path, id);
    return id;
  }
  private isAt(path: string, id: string): void {
    this.store().noteBack(dirOf(path), id);
    // 0.707.1: it left another folder before: its versions come after it.
    if ([...this.gone.values()].some((g) => g.id === id)) this.soon();
  }
  noteRenamed(from: string, to: string): void {
    const a = this.arrived.get(from);
    this.arrived.delete(from);
    if (dirOf(from) !== dirOf(to)) { this.noteArrived(to); if (a?.at === 0) this.arrived.get(to)!.at = 0; } else if (a) this.arrived.set(to, a);
  }

  /** A note's file went. Remembered for the session: its locked file may arrive
   *  later. `prop` is its `id` property; the file name is only asked without one
   *  ("project-budget" reads as an id too). Returns the id. */
  noteGone(path: string, prop?: unknown): string | null {
    const folder = dirOf(path), id = readId(prop)?.trim() || idInName(path);
    this.arrived.delete(path);
    if (!folder || !id) return null;
    const twin = this.copyElsewhere(path, id);
    this.gone.set(`${folder}\0${id}`, { folder, id, at: Date.now(), twin });
    // A copy's versions aren't the other copy's: they don't go into its locked file.
    // 0.675.0: nor when another note with this id stays in this very folder: they're its.
    if (!twin && !this.has(folder, id)) this.store().noteLeft(folder, id);
    this.soon();
    return id;
  }
  /** A note came to `to` from folder `from`. True when another note with its id
   *  stayed there: then each has its own versions from here on, and both are known
   *  to be copies, however short a time ago that was. */
  leftACopy(from: string, to: string, id: string): boolean {
    if (!this.has(from, id)) return false;
    const a = this.arrived.get(to);
    if (a) a.at = 0;
    return true;
  }
  /** Every note's path by id, at most a second old (one look for a burst). */
  private notes(): Map<string, string[]> {
    const now = Date.now();
    if (!this.index || now - this.index.at > 1000) this.index = { at: now, notes: this.liveNotes() };
    return this.index.notes;
  }
  /** Was another note with this id there all along? */
  private copyElsewhere(path: string, id: string): boolean {
    const now = Date.now();
    return (this.notes().get(id) ?? []).some((p) => p !== path && dirOf(p) !== dirOf(path)
      && this.app.vault.getAbstractFileByPath(p) instanceof TFile && now - (this.arrived.get(p)?.at ?? 0) > HistorySweep.TWIN_MS);
  }
  private index: { at: number; notes: Map<string, string[]> } | null = null;
  /** Its versions were just put back: an unlock or a restore is under way. */
  private began = Date.now();
  private blobs = new Map<string, number>();
  /** A locked file's note list came in. */
  lockedCame(metaPath: string): void { this.blobs.set(metaPath.replace(/stashmeta$/, "stashenc"), Date.now()); this.soon(); }
  /** When a locked file came here. 0.675.0: one already there at start, by its
   *  file's own date: "at start" made a lock from long ago look like a new one. */
  private cameAt(blob: string): number {
    const f = this.app.vault.getAbstractFileByPath(blob);
    return this.blobs.get(blob) ?? Math.min(this.began, f instanceof TFile && f.stat.ctime > 0 ? f.stat.ctime : this.began);
  }
  cameBack(folder: string, id: string): void { this.gone.delete(`${folder}\0${id}`); }
  soon(): void {
    if (!this.timer && this.gone.size) this.timer = window.setTimeout(() => { this.timer = 0; void this.run(); }, HistorySweep.WAIT_MS);
  }
  stop(): void { window.clearTimeout(this.timer); }

  async run(now = Date.now()): Promise<void> {
    if (!this.gone.size) return;
    const locked = await this.lockedIds();
    let young = false, live: Map<string, string[]> | null = null;
    for (const [key, g] of [...this.gone]) {
      if (now - g.at < HistorySweep.WAIT_MS - 500) { young = true; continue; }
      if (this.has(g.folder, g.id)) { this.gone.delete(key); continue; }
      // Another Stashpad's locked file says nothing about these versions when it
      // was made here (the lock took what belonged to it), or when it was there
      // beside this note for a while: that was a copy.
      const others = !g.twin && !this.store().lockedElsewhere(g.folder, g.id);
      const files = (locked.get(g.id) ?? []).filter((p) => this.ownerOf(p) === g.folder || (others && g.at - this.cameAt(p) < HistorySweep.TWIN_MS));
      const sealed = await this.anyHere(files);
      if (!this.gone.has(key)) continue;
      if (sealed) {
        this.gone.delete(key);
        await this.store().purge(g.folder, g.id);
      // 0.707.1: moved on another device, which is a delete and a create here. Not a
      // copy's: the other copy has its own.
      } else if (!g.twin && await this.follow(g.folder, g.id, (live ??= this.liveNotes()).get(g.id) ?? [])) this.gone.delete(key);
    }
    if (young) this.soon();
  }

  /** One note, elsewhere, has this id: its versions in `folder` go to it. Two or
   *  more are copies: left alone. False when nothing went, or not all of it. */
  private async follow(folder: string, id: string, notes: readonly string[]): Promise<boolean> {
    const at = [...new Set(notes.map(dirOf))];
    if (at.length !== 1 || at[0] === folder || inSecureFolder(at[0])) return false;
    return (notes.length === 1 && await this.toOrdinary(notes[0], folder, id)) || this.store().moveTo(folder, at[0], id);
  }

  private started = false;
  private behind: Promise<Map<string, string[]>> | null = null;
  /** 0.653.52 (review (p) r8 L2): a lock before `atStart` has been round. Versions
   *  the note left in another folder while Obsidian was closed go along too. */
  async beforeLock(id: string): Promise<void> {
    if (this.started) return;
    this.behind ??= (async () => {
      const out = new Map<string, string[]>();
      for (const folder of this.folders()) {
        const { live, parked } = await this.store().stored(folder);
        for (const x of new Set([...live, ...parked])) { const at = out.get(x); if (at) at.push(folder); else out.set(x, [folder]); }
      }
      return out;
    })();
    for (const folder of (await this.behind).get(id) ?? []) if (!this.has(folder, id)) this.store().noteLeft(folder, id);
  }

  /** Once after start: what happened while Obsidian was closed, or before 0.653.48. */
  async atStart(): Promise<void> {
    const store = this.store();
    let locked: Map<string, string[]> | null = null, live: Map<string, string[]> | null = null;
    for (const folder of this.folders()) {
      const { live: here, parked } = await store.stored(folder);
      for (const id of new Set([...here, ...parked])) {
        live ??= this.liveNotes();
        const at = [...new Set((live.get(id) ?? []).map(dirOf))];
        // Parked, and the note came back while Obsidian was closed.
        if (at.includes(folder) && parked.includes(id)) await store.restoreHistory(folder, id);
        if (at.includes(folder) || (at.length !== 1 && this.has(folder, id))) continue;
        if (at.length) await this.follow(folder, id, live.get(id)!);
        else if (await this.anyHere((locked ??= await this.lockedIds()).get(id) ?? [])) await store.purge(folder, id);
      }
    }
    this.started = true; this.behind = null;
  }
  /** Remove versions parked long ago, of notes that are nowhere in the vault.
   *  After `atStart`, which brings back the ones whose note returned; where that
   *  failed, or two copies of the note are about, they stay. Not while a note
   *  isn't read yet: it can be one of them. The next start tries again. */
  async prune(): Promise<void> {
    const unread = (): boolean => this.app.vault.getMarkdownFiles().some((f) => f.stat.size !== 0 && !this.app.metadataCache.getFileCache(f));
    // Asked again for each one: the disk work can take minutes on a shared drive.
    for (const folder of this.folders()) await this.store().pruneTrashedHistory(folder, (id) => unread() || this.liveNotes().has(id) || this.has(folder, id));
  }
  /** 0.653.50: one of the locked files holding the note is on the disk now. An
   *  unlock on another device can have put everything back by this time. */
  private async anyHere(files: readonly string[]): Promise<boolean> {
    for (const p of files) {
      try { if (await this.app.vault.adapter.exists(p)) return true; } catch { /* the next one */ }
    }
    return false;
  }

  /** The Stashpad a file belongs to: the nearest one above it. */
  private ownerOf(p: string): string {
    return this.folders().filter((f) => p.startsWith(`${f}/`)).reduce((a, b) => b.length > a.length ? b : a, "");
  }

  /** Is the note still in this folder, by file name or by its id property? */
  has(folder: string, id: string): boolean {
    const dir = this.app.vault.getAbstractFileByPath(folder);
    return dir instanceof TFolder && dir.children.some((c) => c instanceof TFile && c.extension === "md"
      && (c.name.endsWith(`-${id}.md`) || readId(this.app.metadataCache.getFileCache(c)?.frontmatter?.id) === id));
  }
  /** Every note's path by id. */
  liveNotes(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const id = readId(this.app.metadataCache.getFileCache(f)?.frontmatter?.id)?.trim() || parseIdFromFilename(f.basename);
      if (!id) continue;
      const at = out.get(id);
      if (at) at.push(f.path); else out.set(id, [f.path]);
    }
    return out;
  }
  /** Every note id the vault's locked files and encrypted trash say they hold. Not
   *  by `rootId`: a file from before 0.653.46 has no versions in it, so the ones
   *  on disk are the only ones, and an unlock finds them again. */
  async lockedIds(): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>(); // id → the locked files
    for (const l of await this.lockedFiles.all()) for (const id of l.ids) { const at = out.get(id); if (at) at.push(l.blob); else out.set(id, [l.blob]); }
    return out;
  }
}
