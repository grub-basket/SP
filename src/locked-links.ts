/** The links Stashpad keeps to notes that get encrypted (0.712.0). `children`,
 *  `parentLink` and the OKF ones name a note by its file, so its title stayed readable
 *  in the note above it and in those under it. Every lock and encrypted delete says
 *  here what it took, and they're taken out. When notes come back, the links are
 *  written again. Links in a note's own text are the person's and stay.
 *  0.712.2: what couldn't be done is tried again, after a restart too. A hidden name also
 *  leaves the recovery files: locked-recovery-names.ts. */
import { TFile } from "obsidian";
import { FrontmatterSyncQueue } from "./frontmatter-sync";
import { readId, sameId } from "./id-service";
import { anyStashpadLeafOnFolder } from "./leaf-lookup";
import { LockedRecoveryNames } from "./locked-recovery-names";
import type { LockedAway } from "./lock-records";
import type StashpadPlugin from "./main";
import { notify } from "./notify";
import { type OwedName, readOwed, saveOwed } from "./owed-names";
import { writeOwnProps } from "./own-props-write";
import { QuietTimers } from "./quiet-timers";
import { isDirectlyInFolder, TreeIndex } from "./tree-index";
import { ROOT_ID } from "./types";

const FIELDS = ["children", "parentLink", "okfChildren", "okfParent"] as const;
const clean = (folder: string): string => folder.replace(/\/+$/, "");

/** What a `[[link]]` or `[title](link.md)` names, without its folder dots and `.md`. */
export function linkTarget(link: unknown): string | null {
  if (typeof link !== "string") return null;
  const wiki = /^\s*\[\[([^\]|#]+)/.exec(link)?.[1], md = wiki === undefined ? /\]\(\s*<?(.+?)>?\s*\)\s*$/.exec(link)?.[1] : undefined;
  let to = wiki ?? md;
  if (!to) return null;
  if (md) try { to = decodeURIComponent(md); } catch { /* as it's written */ }
  return to.trim().replace(/^(?:\.{0,2}\/)+/, "").replace(/\.md$/i, "") || null;
}

/** Take the links for which `dead` is true out of `fm`. Were there any? */
export function dropLinks(fm: Record<string, unknown>, dead: (target: string) => boolean): boolean {
  const isDead = (l: unknown): boolean => { const t = linkTarget(l); return t !== null && dead(t); };
  let some = false;
  for (const k of FIELDS) {
    const v = fm[k];
    if (Array.isArray(v)) {
      const left = v.filter((l) => !isDead(l));
      if (left.length === v.length) continue;
      if (left.length) fm[k] = left; else delete fm[k];
    } else if (isDead(v)) delete fm[k];
    else continue;
    some = true;
  }
  return some;
}

/** Which of `paths` a target names: the whole path, or only its end. */
export function namedBy(paths: Iterable<string>): (target: string) => string | null {
  const byName = new Map<string, string[]>();
  for (const p of paths) {
    const name = p.slice(p.lastIndexOf("/") + 1).replace(/\.md$/i, "");
    byName.set(name, [...(byName.get(name) ?? []), p]);
  }
  return (t) => byName.get(t.slice(t.lastIndexOf("/") + 1))?.find((p) => `/${p.replace(/\.md$/i, "")}`.endsWith(`/${t}`)) ?? null;
}

/** Said once when the name of a note that was to be hidden can still be read in the
 *  properties of `notes` notes. */
export function stillNamedMessage(notes: number): string {
  return `⚠️ The name of a note you encrypted can still be read in the properties of ${notes === 1 ? "1 other note" : `${notes} other notes`}, because ${
    notes === 1 ? "that file" : "those files"} couldn't be changed. Stashpad will try again, at the latest the next time you open Obsidian.`;
}

const OWED_KEY = "stashpad-locked-names-owed";
type Owed = ReadonlyMap<string, OwedName>; // by note id

/** Notes that came back, in one folder: the ones not written yet, how often they were
 *  looked for, and how often writing failed. */
interface Back { ids: Set<string>; looks: number; fails: number }

export class LockedLinks {
  static readonly AGAIN_MS: readonly number[] = [5_000, 15_000, 60_000, 300_000];
  /** Until Obsidian has read the notes that came back: looked for this often, at most. */
  static readonly BACK_MS = 1000;
  static readonly BACK_LOOKS = 60;
  /** What locks took, by path, until no link to it is left: is its name meant to be hidden? */
  private gone = new Map<string, OwedName>();
  /** The same from before this start, by id. */
  private late: Map<string, OwedName>;
  /** The notes above those, by folder: Obsidian may not have read their links yet. */
  private above: { folder: string; id: string }[] = [];
  private back = new Map<string, Back>();
  private again = 0;
  private told = false;
  private savedAt = 0;
  private timers: QuietTimers;
  private files: LockedRecoveryNames;
  private busy: Promise<void> = Promise.resolve();

  constructor(private plugin: StashpadPlugin) {
    this.timers = new QuietTimers(plugin);
    this.files = new LockedRecoveryNames(plugin);
    this.late = new Map(readOwed(plugin.app, OWED_KEY).map((o) => [o.id, o]));
  }

  /** Once Obsidian has read the vault: what the last run didn't get done. */
  atStart(): void { this.files.atStart(); if (this.late.size) this.tryAgain(0); }

  /** `parent`: the note above the one that was taken. */
  wentAway(a: Pick<LockedAway, "folder" | "ids" | "paths">, hidden: boolean, parent: string | null): void {
    if (!a.ids.length) return;
    const folder = clean(a.folder);
    a.ids.forEach((id, i) => { const p = a.paths[i]; this.gone.set(p, { folder, id, hidden: hidden || !!this.gone.get(p)?.hidden }); });
    if (hidden) this.files.wentAway(a.ids, a.paths);
    for (const id of a.ids) this.back.get(folder)?.ids.delete(id);
    this.above.push({ folder, id: parent ?? ROOT_ID });
    this.again = 0; this.told = false;
    if (Date.now() - this.savedAt > 1000) this.save(); // else `clear` does: a folder can lock thousands
  }
  /** Notes with these ids are readable in `folder` again. */
  cameBack(folder: string, ids: Iterable<string>): void {
    const at = clean(folder), all = this.back.get(at)?.ids ?? new Set<string>();
    for (const id of ids) all.add(id);
    if (!all.size) return;
    this.back.set(at, { ids: all, looks: 0, fails: 0 });
    this.lookAt(at, LockedLinks.BACK_MS);
  }
  /** Take out the links to what went, and its entries in the recovery files. Awaited by
   *  the lock: the next one may take the note written here, and leaves one that changes
   *  meanwhile. */
  clear(): Promise<void> { return this.turn(async () => { await this.files.clear(); await this.takeOut(); }); }
  /** Nothing is being written any more. */
  settled(): Promise<void> { return this.busy; }
  stop(): void { this.timers.stop(); this.files.stop(); }

  private turn(job: () => Promise<void>): Promise<void> {
    return this.busy = this.busy.then(job).catch((e) => console.warn("[Stashpad] links to encrypted notes", (e as Error)?.name));
  }
  private tryAgain(ms: number): void { this.timers.later("again", ms, () => void this.turn(() => this.takeOut())); }
  /** Each folder on its own: a slow one mustn't use up the tries of another. */
  private lookAt(folder: string, ms: number): void { this.timers.later(`back ${folder}`, ms, () => void this.turn(() => this.putBack(folder))); }

  private save(): void {
    if (this.timers.stopped) return; // a new one has read it by now
    this.savedAt = Date.now();
    saveOwed(this.plugin.app, OWED_KEY, [...this.late.values(), ...this.gone.values()]);
  }

  private async takeOut(): Promise<void> {
    if (this.timers.stopped || !(this.gone.size || this.late.size)) return;
    const { plugin } = this, { app } = plugin, above = [...this.above];
    const there = (p: string): boolean => app.vault.getAbstractFileByPath(p) instanceof TFile;
    for (const p of [...this.gone.keys()]) if (there(p)) this.gone.delete(p); // undone already
    this.save();
    // Another lock can add to these while this writes. What is left from before the start
    // waits until Obsidian has read the vault: links can't be told dead before.
    const names = [...this.gone.keys()], named = namedBy(names), early = this.late.size > 0 && plugin.vaultIndexing(), late: Owed = early ? new Map() : new Map(this.late);
    const kept = new Set<string>();
    let failed = 0, shown = 0, lateKept = false;
    for (const file of app.vault.getMarkdownFiles()) {
      const fm = app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined, id = readId(fm?.id);
      if (!fm || id === null || plugin.secureFolderOf(file.path)) continue;
      const found = new Set<string>();
      let foundLate = false;
      const look = (t: string): boolean => {
        const p = named(t), old = !p && late.size > 0 && namesLate(t, late);
        if (!p && !old) return false;
        const to = app.metadataCache.getFirstLinkpathDest(t, file.path);
        if (to && there(to.path)) return false;
        if (p) found.add(p); else foundLate = true;
        return true;
      };
      const isAbove = above.some((a) => sameId(a.id, id) && (id === ROOT_ID ? isDirectlyInFolder(file.path, a.folder) : file.path.startsWith(`${a.folder}/`)));
      if (!dropLinks({ ...fm }, look) && !isAbove) continue;
      try { await writeOwnProps(app, file, (now) => { dropLinks(now, look); }, { painted: "all" }); }
      catch (e) {
        console.warn("[Stashpad] couldn't take the link to an encrypted note out of", file.path, (e as Error)?.name);
        if (!there(file.path)) continue;
        failed++;
        if (!found.size && !foundLate) for (const p of names) found.add(p);
        if ([...found].some((p) => this.gone.get(p)?.hidden) || (foundLate && [...late.values()].some((o) => o.hidden))) shown++;
        for (const p of found) kept.add(p);
        lateKept ||= foundLate;
      }
    }
    for (const p of names) if (!kept.has(p)) this.gone.delete(p);
    if (!lateKept) for (const id of late.keys()) this.late.delete(id);
    this.save();
    if (!failed) { this.above = this.above.filter((a) => !above.includes(a)); if (early) this.tryAgain(LockedLinks.BACK_MS); return; }
    // After the last one it stays owed, for the next lock or the next start.
    const ms = LockedLinks.AGAIN_MS[this.again++];
    if (shown && !this.told) { this.told = true; notify(stillNamedMessage(shown), 0); }
    if (ms !== undefined) this.tryAgain(ms);
  }

  /** The notes that came back, those above them and those under them. A link that
   *  came back with a note can name one that is encrypted by now: it goes. */
  private async putBack(folder: string): Promise<void> {
    const { plugin } = this, { app } = plugin, was = this.back.get(folder);
    if (!was) return;
    const { ids } = was;
    const only = new Set<string>(), came = new Map<string, TFile>();
    for (const file of app.vault.getMarkdownFiles()) {
      if (!file.path.startsWith(`${folder}/`)) continue;
      const fm = app.metadataCache.getFileCache(file)?.frontmatter, id = readId(fm?.id), up = readId(fm?.parent) ?? ROOT_ID;
      if (id === null || id === ROOT_ID) continue;
      if (ids.has(id)) { only.add(up); came.set(id, file); } else if (ids.has(up)) only.add(id);
    }
    const tree = this.treeOf(folder), seen = (id: string): boolean => came.has(id) && (!tree || !!tree.get(id)?.file);
    if (![...ids].every(seen) && ++was.looks < LockedLinks.BACK_LOOKS) { if (!this.timers.has(`back ${folder}`)) this.lookAt(folder, LockedLinks.BACK_MS); return; }
    this.back.delete(folder); // more can come back while this writes
    const failed = new Set<string>();
    for (const [id, file] of came) {
      const dead = (t: string): boolean => !app.metadataCache.getFirstLinkpathDest(t, file.path);
      const fm = app.metadataCache.getFileCache(file)?.frontmatter;
      if (!fm || plugin.secureFolderOf(file.path) || !dropLinks({ ...fm }, dead)) continue;
      await writeOwnProps(app, file, (now) => { dropLinks(now, dead); }, { painted: "all" })
        .catch((e) => { console.warn("[Stashpad] couldn't update the links of a note that came back", (e as Error)?.name); failed.add(id); });
    }
    if (plugin.settings.writeRecoveryLinks && tree !== null) for (const id of await this.write(folder, only, tree)) failed.add(id);
    const ms = failed.size ? LockedLinks.AGAIN_MS[was.fails] : undefined;
    if (ms === undefined) return;
    // All of them again: what is right by now isn't written twice.
    const more = this.back.get(folder); // it has its own timer
    if (more) for (const id of came.keys()) more.ids.add(id);
    else { this.back.set(folder, { ids: new Set(came.keys()), looks: 0, fails: was.fails + 1 }); this.lookAt(folder, ms); }
  }

  /** The order its children are in is known to a tab on the folder. Null: nothing is
   *  written in that folder; undefined: there is no such tab. */
  private treeOf(folder: string): TreeIndex | null | undefined {
    const tab = anyStashpadLeafOnFolder(this.plugin.app, folder, { normalize: true })?.view as { treeForLinks?(): TreeIndex | null } | undefined;
    return typeof tab?.treeForLinks === "function" ? tab.treeForLinks() : undefined;
  }
  /** Returns the ids of the notes that couldn't be written. */
  private async write(folder: string, ids: Iterable<string>, has: TreeIndex | undefined): Promise<string[]> {
    const { app } = this.plugin, tree = has ?? new TreeIndex(app), queue = new FrontmatterSyncQueue(app, () => tree);
    if (!has) tree.rebuild(folder);
    const byPath = new Map<string, string>(), failed: string[] = [];
    for (const id of ids) { const p = tree.get(id)?.file?.path; if (p) byPath.set(p, id); queue.schedule(id); }
    queue.onError((path) => failed.push(byPath.get(path) ?? path));
    await queue.flush();
    return failed;
  }
}

/** Does a link name one of the notes in `late`, by the id its file name ends with? One
 *  without an id can't be told from a note sync hasn't brought yet, so it's left alone. */
function namesLate(target: string, late: Owed): boolean {
  const name = target.slice(target.lastIndexOf("/") + 1);
  for (let i = name.indexOf("-"); i >= 0; i = name.indexOf("-", i + 1)) if (late.has(name.slice(i + 1))) return true;
  return late.has(name);
}
