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

const dirOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf("/")));

export class HistorySweep {
  /** After a note's file went. Longer than NoteHistoryStore.TRASH_DELAY_MS, and
   *  long enough for a rename that arrives as delete + create. */
  static WAIT_MS = 8000;
  private gone = new Map<string, { folder: string; id: string; at: number }>();
  private seen = new Map<string, { mtime: number; ids: string[] }>();
  private timer = 0;
  constructor(private app: App, private store: () => NoteHistoryStore, private folders: () => string[]) {}

  /** A note's file went. Remembered for the session: its locked file may arrive later. */
  noteGone(path: string): void {
    const folder = dirOf(path), id = parseIdFromFilename(path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/, ""));
    if (!folder || !id) return;
    this.gone.set(`${folder}\0${id}`, { folder, id, at: Date.now() });
    this.store().noteLeft(folder, id);
    this.soon();
  }
  /** Its versions were just put back: an unlock or a restore is under way. */
  cameBack(folder: string, id: string): void { this.gone.delete(`${folder}\0${id}`); }
  soon(): void {
    if (!this.timer && this.gone.size) this.timer = window.setTimeout(() => { this.timer = 0; void this.run(); }, HistorySweep.WAIT_MS);
  }
  stop(): void { window.clearTimeout(this.timer); }

  async run(now = Date.now()): Promise<void> {
    if (!this.gone.size) return;
    const locked = await this.lockedIds();
    let young = false;
    for (const [key, g] of [...this.gone]) {
      if (now - g.at < HistorySweep.WAIT_MS - 500) { young = true; continue; }
      if (this.idsIn(g.folder, g.id)) { this.gone.delete(key); continue; }
      if (!await this.stillLocked(locked, g.id) || !this.gone.has(key)) continue;
      this.gone.delete(key);
      await this.store().purge(g.folder, g.id);
    }
    if (young) this.soon();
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
    for (const folder of (await this.behind).get(id) ?? []) if (!this.idsIn(folder, id)) this.store().noteLeft(folder, id);
  }

  /** Once after start: what happened while Obsidian was closed, or before 0.653.48. */
  async atStart(): Promise<void> {
    const store = this.store();
    let locked: Map<string, string[]> | null = null, live: Map<string, Set<string>> | null = null;
    for (const folder of this.folders()) {
      const { live: here, parked } = await store.stored(folder);
      for (const id of new Set([...here, ...parked])) {
        live ??= this.liveNotes();
        const at = [...live.get(id) ?? []];
        if (at.includes(folder) || (at.length !== 1 && this.idsIn(folder, id))) continue;
        // One note has this id: it moved there. Two or more are copies: leave it.
        if (at.length === 1) await store.moveTo(folder, at[0], id);
        else if (!at.length && await this.stillLocked(locked ??= await this.lockedIds(), id)) await store.purge(folder, id);
      }
    }
    this.started = true; this.behind = null;
  }
  /** 0.653.50: one of the locked files holding the note is on the disk now. An
   *  unlock on another device can have put everything back by this time. */
  private async stillLocked(locked: ReadonlyMap<string, string[]>, id: string): Promise<boolean> {
    for (const p of locked.get(id) ?? []) { try { if (await this.app.vault.adapter.exists(p)) return true; } catch { /* the next one */ } }
    return false;
  }

  /** Is the note still in this folder, by file name or by its id property? */
  private idsIn(folder: string, id: string): boolean {
    const dir = this.app.vault.getAbstractFileByPath(folder);
    return dir instanceof TFolder && dir.children.some((c) => c instanceof TFile && c.extension === "md"
      && (c.name.endsWith(`-${id}.md`) || this.app.metadataCache.getFileCache(c)?.frontmatter?.id === id));
  }
  private liveNotes(): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const own: unknown = this.app.metadataCache.getFileCache(f)?.frontmatter?.id, id = typeof own === "string" && own ? own : parseIdFromFilename(f.basename);
      if (!id) continue;
      const at = out.get(id);
      if (at) at.add(dirOf(f.path)); else out.set(id, new Set([dirOf(f.path)]));
    }
    return out;
  }
  /** Every note id the vault's locked files and encrypted trash say they hold. Not
   *  by `rootId`: a file from before 0.653.46 has no versions in it, so the ones
   *  on disk are the only ones, and an unlock finds them again. */
  private async lockedIds(): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>(); // id → the locked files
    for (const f of this.app.vault.getFiles()) {
      if (f.extension !== "stashmeta") continue;
      // The locked file itself must be here: a left-over sidecar holds nothing.
      const blob = f.path.replace(/stashmeta$/, "stashenc");
      if (!this.app.vault.getAbstractFileByPath(blob)) continue;
      let s = this.seen.get(f.path);
      if (!s || s.mtime !== f.stat.mtime) {
        let ids: string[] = [];
        try {
          const m = JSON.parse(await this.app.vault.adapter.read(f.path)) as { ids?: unknown; encrypted?: unknown } | null;
          if (m && m.encrypted !== false && Array.isArray(m.ids)) ids = (m.ids as unknown[]).filter((x): x is string => typeof x === "string" && !!x);
        } catch { continue; }
        this.seen.set(f.path, s = { mtime: f.stat.mtime, ids });
      }
      for (const id of s.ids) { const at = out.get(id); if (at) at.push(blob); else out.set(id, [blob]); }
    }
    return out;
  }
}
