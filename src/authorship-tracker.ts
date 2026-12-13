import { putKey, undoListEdit, undoValueEdit } from "./edit-undo";
import { onlyLinksDiffer } from "./edit-origin";
import { App, TFile } from "obsidian";
import { notify } from "./notify";
import { ConfirmModal } from "./modals";
import { STASHPAD_VIEW_TYPE, type TreeNode } from "./types";
import type { TreeIndex } from "./tree-index";
import type StashpadPlugin from "./main";
import { inSecureFolder } from "./secure-write-guard";
import { arrivedFromElsewhere } from "./arrived-elsewhere";

/** The view members the tracker calls back into. The live `StashpadView`
 *  satisfies this (it's passed as `this`), so `noteFolder` is always read
 *  fresh when the user switches folders. */
export interface AuthorshipHost {
  app: App;
  plugin: StashpadPlugin;
  tree: TreeIndex;
  noteFolder: string;
  getActionTargets(): TreeNode[];
  ensureFolder(path: string): Promise<void>;
  stripFrontmatter(md: string): string;
  debouncedRender: () => void;
  /** Mark a frontmatter-only write as the view's own, so its modify event
   *  re-renders the row instead of being logged as an external edit. */
  markFmSelfWrite(path: string, repainted?: boolean): void;
  /** Drop that marker again when the write failed. */
  clearFmSelfWrite(path: string): void;
}

/** 0.597.2: the last body each note was stamped for, shared by every tracker
 *  (one per Stashpad tab) so one edit gets one stamp. Entries age out in
 *  pruneContribMaps. */
const stampedBodies = new Map<string, { body: string; at: number }>();
/** 0.653.40 (phase 2 review (p) r2 M1/M2): the `modified` value this device last
 *  WROTE per note, shared by every tracker: a tab that didn't see the stamp
 *  itself must not take it for another computer's. What each tab last SAW is
 *  kept next to the body it belongs to (`knownMods`). It was one shared map that
 *  also aged out after an hour, so a teammate's edit arriving later, or after
 *  another tab had looked at it first, was credited to this user. Short strings,
 *  one per note edited this session, so never pruned. */
const ourModified = new Map<string, string>();

/**
 * 0.624.0: the body this computer last actually STAMPED as its own edit, per
 * path. Separate from stampedBodies, which is set before the "already stamped
 * on another device" check and so also holds bodies made elsewhere.
 */
const stampedHere = new Map<string, { body: string; at: number }>();

/** 0.624.0: true when `body` is the text this computer last stamped as its own edit of `path`. */
export function bodyStampedHere(path: string, body: string): boolean {
  return stampedHere.get(path)?.body === body;
}

/** Owns the authorship / multiplayer-contribution subsystem extracted from
 *  StashpadView: retroactive claim stamping, lazy author-stub creation,
 *  body-diff-gated contributor stamping, and the per-file multiplayer
 *  self/external write classification maps. Behavior is identical to when
 *  this lived inline in the view — see CLAUDE.md "Authorship / multiplayer"
 *  and docs/security-findings.md for the invariants. */
export class AuthorshipTracker {
  /** Body strings keyed by path. Populated on first sighting of a file
   *  and on every modify; used to distinguish body-edits (a real user
   *  change) from frontmatter-only writes (Stashpad's own
   *  processFrontMatter calls for color, attachments, contributor
   *  bumps, etc.). Only body-edits trigger contributor stamping, so
   *  Stashpad's internal writes don't add the local user as a
   *  contributor on every color change. */
  private knownBodies = new Map<string, string>();
  /** 0.653.40: the note's `modified` when `knownBodies` was last set. Always set
   *  and dropped together with it. undefined = not known. */
  private knownMods = new Map<string, string | undefined>();
  /** Per-path debouncers for the contributor-stamping pass. We batch
   *  modify events so a continuous edit session ("user types for 30
   *  seconds") produces ONE contribution write at the end, instead of
   *  hammering processFrontMatter on every keystroke. The flush also
   *  no-ops if the body matches what we already saw, so the
   *  contribution write itself doesn't recurse. */
  private contribTimers = new Map<string, number>();
  /** 0.72.4: timestamps of writes we INITIATED (processFrontMatter
   *  calls inside maybeRecordContribution). A vault.modify event that
   *  fires within EXTERNAL_WRITE_GRACE_MS of one of these is "ours" —
   *  the rest are external (another client on the network share). */
  private recentSelfWrites = new Map<string, number>();
  /** 0.72.4: most recent external modify per path. Drives the "park
   *  the stamp until external activity quiets down" logic — if
   *  another client just touched the file, we don't write back over
   *  them; we keep the contribution parked and retry. */
  private lastExternalModify = new Map<string, number>();

  /** 0.653.42 (review (p) r3 M3): notes with an edit made in this app that isn't
   *  stamped yet. An edit that only arrived (Obsidian Sync, another program) is
   *  never put under this user's name. */
  private madeHere = new Set<string>();
  /** 0.653.44 (review (p) r4 M2): the body at the last modify event, until the
   *  stamp runs (`knownBodies` takes over then). A write in this app that only
   *  changed properties is no edit of the text: an edit that had just arrived
   *  was credited to this user when Stashpad then updated the note's
   *  attachments, pin or due date. */
  private seenBodies = new Map<string, string>();
  private seeing = new Map<string, Promise<void>>();

  /** Look at the body after a modify event; a change made in this app marks the
   *  note `madeHere`. */
  private seeBody(file: TFile, local: boolean): void {
    this.inLine(file.path, async () => {
      let body: string;
      try { body = this.host.stripFrontmatter(await this.host.app.vault.cachedRead(file)); }
      catch { if (local) this.madeHere.add(file.path); return; }
      const prev = this.seenBodies.get(file.path) ?? this.knownBodies.get(file.path);
      this.seenBodies.set(file.path, body);
      if (local && prev !== body) this.madeHere.add(file.path);
    });
  }

  /** 0.653.46 (review (p) r5 M1): this app wrote only the note's properties. The
   *  text that went back with them is whatever was on disk, which can be a
   *  teammate's edit this computer hadn't noticed: known from now on, and not
   *  this user's. Nothing to do for a note whose text isn't known yet. */
  sawPropsWrite(file: TFile): void {
    if (this.knownBodies.has(file.path)) this.seeBody(file, false);
  }

  /** One look at a note at a time, so each event is judged against the one before it. */
  private inLine(path: string, look: () => Promise<void>): void {
    const p = (this.seeing.get(path) ?? Promise.resolve()).then(look).catch(() => { /* the next one looks again */ });
    this.seeing.set(path, p);
    void p.then(() => { if (this.seeing.get(path) === p) this.seeing.delete(path); });
  }

  /** 0.211.6 (L9): re-key every path-keyed map when a note's file is renamed.
   *
   *  All four maps below are keyed by vault path, and Stashpad renames a note itself
   *  whenever its first line changes (the auto-reslug). Without this, the rename left
   *  the entries stranded under the OLD path: the next body edit found
   *  `knownBodies.get(newPath) === undefined`, took the "first sighting" early return,
   *  and silently skipped the contribution stamp — so an edit made right after a
   *  retitle never recorded its author. The stale entries were then quietly dropped by
   *  pruneContribMaps, which is why it never surfaced as an error.
   *
   *  Wired from the view's existing vault "rename" listener, alongside the same
   *  re-keying it already does for completedState/taskTaggedState. */
  /** 0.337.0: seed the known body for a note we just CREATED, so its FIRST edit
   *  registers as a real change (prev !== body) instead of a "first sighting"
   *  that would be skipped. Without this the first edit after creation recorded
   *  neither a contribution stamp reliably nor a history version. */
  seedKnownBody(path: string, body: string, modified?: string): void {
    if (this.knownBodies.has(path)) return;
    this.knownBodies.set(path, body);
    // 0.599.3 (review): the `modified` that goes with it too. Without it the
    // "already stamped on another device" check has nothing to compare against
    // for a note seeded on file-open, so a synced edit arriving while the note
    // sat open in the editor got stamped a second time here. 0.653.40: a note
    // just created passes its own (the cache hasn't parsed it yet).
    let mod = modified;
    if (mod === undefined) {
      const f = this.host.app.vault.getAbstractFileByPath(path);
      const fm = f instanceof TFile ? this.host.app.metadataCache.getFileCache(f)?.frontmatter : undefined;
      if (fm) mod = typeof fm.modified === "string" ? fm.modified : "";
    }
    this.knownMods.set(path, mod);
  }

  handleRename(oldPath: string, newPath: string): void {
    if (oldPath === newPath) return;
    const t = this.contribTimers.get(oldPath);
    if (t !== undefined) { this.contribTimers.set(newPath, t); this.contribTimers.delete(oldPath); }
    if (this.madeHere.delete(oldPath)) this.madeHere.add(newPath);
    // 0.597.2: the two shared maps too (the first tracker to see the rename moves
    // them; the rest find nothing to move). A save re-slugs the file right after
    // writing it, so without this the stamp would look the note up by its new
    // name and find no history.
    for (const map of [this.knownBodies, this.knownMods, this.seenBodies, this.recentSelfWrites, this.lastExternalModify, stampedBodies, stampedHere, ourModified] as Map<string, unknown>[]) {
      if (map.has(oldPath)) { map.set(newPath, map.get(oldPath)!); map.delete(oldPath); }
    }
  }

  private static CONTRIB_DEBOUNCE_MS = 4000;
  private static CONTRIB_ACTIVE_EDITOR_BONUS_MS = 2000;
  /** 0.72.4: how long after a self-initiated processFrontMatter we
   *  expect the resulting vault.modify event. Anything that arrives
   *  inside this window is classified as our own write. */
  private static EXTERNAL_WRITE_GRACE_MS = 1500;
  /** 0.72.4: cooldown after an external (multiplayer) modify before
   *  we'll fire our own contribution stamp on the same file. Picks
   *  a value comfortably larger than typical network-share modify
   *  echo time so two clients don't volley last-write-wins. */
  private static EXTERNAL_QUIESCENCE_MS = 5000;

  constructor(private host: AuthorshipHost) {}

  /** Tear-down: cancel pending stamps and release the per-file tracking
   *  maps so they don't outlive the view (knownBodies in particular holds
   *  full body strings). They rebuild lazily on the next modify event. */
  dispose(): void {
    for (const t of this.contribTimers.values()) window.clearTimeout(t);
    this.contribTimers.clear();
    this.knownBodies.clear();
    this.knownMods.clear();
    this.seenBodies.clear();
    this.recentSelfWrites.clear();
    this.lastExternalModify.clear();
    this.madeHere.clear();
  }

  /** The local user's author wikilink + resolved stub path for THIS view's
   *  folder, shaped as
   *  "[[<noteFolder>/_authors/<safe-name>-<id>|<displayName>]]".
   *  Falls back to null when the user hasn't set an author name (i.e.
   *  they've opted out of stamping). The display alias means readers
   *  see "Jane Doe", not the safe-slug-with-id. */
  currentAuthorLink(): { link: string; path: string; name: string; id: string } | null {
    const name = (this.host.plugin.settings.authorName ?? "").trim();
    const id = (this.host.plugin.settings.authorId ?? "").trim();
    if (!name || !id) return null;
    const safe = name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "author";
    const path = `${this.host.noteFolder}/_authors/${safe}-${id}.md`;
    // 0.77.11: strip characters that would break out of the wikilink alias
    // (`|` starts a new alias segment, `[`/`]` close/extend the link). A
    // name like `a|b]]x` would otherwise corrupt the author frontmatter.
    const aliasSafe = name.replace(/[[\]|]/g, "").trim() || safe;
    const link = `[[${path}|${aliasSafe}]]`;
    return { link, path, name, id };
  }

  // --- 0.501.0: attribute a note to an AI bot author ---

  /** The wikilink + stub path for a bot author in THIS view's folder,
   *  shaped like currentAuthorLink but for an arbitrary {id,name}. */
  private botAuthorLink(bot: { id: string; name: string }): { link: string; path: string; name: string; id: string } {
    const name = bot.name.trim() || bot.id;
    const safe = name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "bot";
    const path = `${this.host.noteFolder}/_authors/${safe}-${bot.id}.md`;
    const aliasSafe = name.replace(/[[\]|]/g, "").trim() || safe;   // 0.77.11 escaping
    return { link: `[[${path}|${aliasSafe}]]`, path, name, id: bot.id };
  }

  /** Ensure a bot's stub exists in this folder's _authors (with bot: true). */
  private async ensureBotStub(link: { path: string; name: string; id: string }): Promise<void> {
    try {
      this.host.plugin.authorRegistry.record({ id: link.id, name: link.name, bot: true });
      // 0.620.1: a bot's page is a plain note too (second blind review).
      if (inSecureFolder(link.path) || inSecureFolder(this.host.noteFolder)) return;
      await this.host.ensureFolder(`${this.host.noteFolder}/_authors`);
      if (await this.host.app.vault.adapter.exists(link.path)) return;
      const content = this.host.plugin.buildAuthorStub(
        { id: link.id, name: link.name, role: "AI", bot: true },
        new Date().toISOString(),
      );
      await this.host.app.vault.create(link.path, content);
    } catch (e) { console.warn("[Stashpad] ensureBotStub failed", link.path, e); }
  }

  /** Stamp `bot` onto `files` as a contributor (default) or the author.
   *  Additive + Undo-backed. As author: an existing DIFFERENT author is moved
   *  to contributors rather than lost. */
  async attributeToBot(files: TFile[], bot: { id: string; name: string }, opts: { asAuthor: boolean }): Promise<void> {
    if (!files.length) { notify("No notes selected."); return; }
    // 0.620.1: it writes plain frontmatter and a plain bot page.
    if (inSecureFolder(this.host.noteFolder)) { notify("Not available in secure folders yet."); return; }
    const link = this.botAuthorLink(bot);
    const idTag = `-${bot.id}`;
    await this.ensureBotStub(link);

    // 0.653.38 (review (p) r1 M6): what each write changed, read inside it, so
    // the undo takes back only that: it put both whole lists back, on notes it
    // never changed too, and people credited since were dropped. Keyed by the
    // file object, which follows a rename.
    type Credit = { author: unknown; contributors: unknown };
    const credit = (m: any): Credit => ({ author: m.author, contributors: Array.isArray(m.contributors) ? [...m.contributors] : m.contributors });
    const done = new Map<TFile, { before: Credit; after: Credit }>();
    const here = (f: TFile): boolean => this.host.app.vault.getAbstractFileByPath(f.path) === f;
    let changed = 0;
    const apply = async () => {
      changed = 0;
      done.clear();
      for (const f of files) {
        if (!here(f)) continue;
        await this.host.app.fileManager.processFrontMatter(f, (m: any) => {
          const before = credit(m);
          const contribs: string[] = Array.isArray(m.contributors)
            ? m.contributors.filter((c: any) => typeof c === "string") : [];
          if (opts.asAuthor) {
            const cur = typeof m.author === "string" ? m.author : "";
            if (cur.includes(idTag)) return;                 // already this bot
            if (cur.trim()) { if (!contribs.some((c) => c === cur)) contribs.push(cur); } // demote prior author
            m.author = link.link;
            m.contributors = contribs.filter((c) => !c.includes(idTag));
            if (!m.contributors.length) delete m.contributors;
          } else {
            if (typeof m.author === "string" && m.author.includes(idTag)) return; // already author
            if (contribs.some((c) => c.includes(idTag))) return;                  // already contributor
            contribs.push(link.link);
            m.contributors = contribs;
          }
          done.set(f, { before, after: credit(m) });
          changed++;
        });
      }
    };
    await apply();
    if (!changed) { notify(`Already attributed to ${link.name}.`); return; }

    this.host.plugin.getUndoStack(this.host.noteFolder).push({
      label: `Attribute to ${link.name} (${changed} note${changed === 1 ? "" : "s"})`,
      undo: async () => {
        for (const [f, d] of done) {
          if (!here(f)) continue;
          try {
            await this.host.app.fileManager.processFrontMatter(f, (m: any) => {
              putKey(m, "author", undoValueEdit(m.author, d.before.author, d.after.author));
              putKey(m, "contributors", undoListEdit(m.contributors, d.before.contributors, d.after.contributors));
            });
          } catch (e) { console.warn("[Stashpad] attributeToBot undo failed", f.path, e); }
        }
        this.host.debouncedRender();
      },
      redo: async () => { await apply(); this.host.debouncedRender(); },
    });
    notify(`Attributed ${changed} note${changed === 1 ? "" : "s"} to ${link.name} (${opts.asAuthor ? "author" : "contributor"}). Undo available.`);
    this.host.debouncedRender();
  }

  // --- 0.77.8: Claim authorship (retroactive stamping) ---

  /** Public entry points (called from main.ts command palette via the
   *  view's thin delegators). */
  claimSelectedAsAuthor(): void { void this.claimAuthorship({ scope: "selection", contributorMode: false }); }
  claimFolderAsAuthor(): void { void this.claimAuthorship({ scope: "folder", contributorMode: false }); }
  claimSelectedWithContributor(): void { void this.claimAuthorship({ scope: "selection", contributorMode: true }); }
  claimFolderWithContributor(): void { void this.claimAuthorship({ scope: "folder", contributorMode: true }); }

  /** All file-backed Stashpad notes (frontmatter `id`) under this view's
   *  folder, excluding the _authors stubs. */
  private fileBackedNotesInFolder(): TFile[] {
    const folder = this.host.noteFolder.replace(/\/+$/, "");
    return this.host.app.vault.getMarkdownFiles().filter((f) => {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (dir !== folder && !dir.startsWith(folder + "/")) return false;
      if (f.path.includes("/_authors/")) return false;
      const fm = this.host.app.metadataCache.getFileCache(f)?.frontmatter as any;
      return typeof fm?.id === "string" && !!fm.id;
    });
  }

  /** Apply a frontmatter mutation across many files, paced in batches so
   *  a bulk claim/unclaim doesn't choke the filesystem. Marks each as a
   *  self-write so the multiplayer external-modify detector doesn't park
   *  the change. */
  private async pacedFrontmatter(paths: string[], mutate: (m: any, path: string) => void): Promise<void> {
    const BATCH = 25, DELAY = 30;
    for (let i = 0; i < paths.length; i++) {
      const f = this.host.app.vault.getAbstractFileByPath(paths[i]);
      if (f instanceof TFile) {
        this.recentSelfWrites.set(f.path, Date.now());
        try { await this.host.app.fileManager.processFrontMatter(f, (m) => mutate(m, paths[i])); }
        catch (e) { console.warn("[Stashpad] claim: frontmatter write failed", paths[i], e); }
      }
      if ((i + 1) % BATCH === 0) await new Promise((r) => window.setTimeout(r, DELAY));
    }
  }

  /** Retroactively stamp the local user onto notes that predate authorship
   *  setup. SAFETY MODEL:
   *    - Never overwrites an existing `author` (only fills blank ones).
   *    - contributorMode=false: only blank-author notes are claimed.
   *    - contributorMode=true: blank → authored; already-authored-by-
   *      someone-else → we're added to `contributors` (original author
   *      untouched). Notes already authored/contributed by us are skipped.
   *    - Folder scope shows a counted confirmation first.
   *    - Undo stores ONLY the changed paths (not content snapshots), so
   *      undoing a big claim is cheap; undo guards against clobbering a
   *      real author that landed after the claim. */
  private async claimAuthorship(opts: { scope: "selection" | "folder"; contributorMode: boolean }): Promise<void> {
    const author = this.currentAuthorLink();
    if (!author) { notify("Set your author name in Stashpad settings first."); return; }
    const idTag = `-${author.id}`;

    const files = opts.scope === "selection"
      ? this.host.getActionTargets().map((n) => n.file).filter((f): f is TFile => !!f)
      : this.fileBackedNotesInFolder();
    if (files.length === 0) { notify(opts.scope === "selection" ? "No notes selected." : "No notes in this folder."); return; }

    const toAuthor: string[] = [];
    const toContributor: string[] = [];
    for (const f of files) {
      const fm = this.host.app.metadataCache.getFileCache(f)?.frontmatter as any;
      const a = typeof fm?.author === "string" ? fm.author : "";
      if (!a.trim()) { toAuthor.push(f.path); continue; }
      if (a.includes(idTag)) continue;                       // already ours
      if (!opts.contributorMode) continue;                   // skip authored
      const contributors: string[] = Array.isArray(fm?.contributors)
        ? fm.contributors.filter((c: any) => typeof c === "string") : [];
      if (!contributors.some((c) => c.includes(idTag))) toContributor.push(f.path);
    }

    const total = toAuthor.length + toContributor.length;
    if (total === 0) { notify("Nothing to claim — those notes are already authored by you."); return; }

    if (opts.scope === "folder") {
      const parts = [`Stamp yourself as author on ${toAuthor.length} unauthored note(s)`];
      if (toContributor.length) parts.push(`and as a contributor on ${toContributor.length} already-authored note(s)`);
      const ok = await new Promise<boolean>((resolve) => {
        new ConfirmModal(this.host.app, "Claim authorship",
          `${parts.join(" ")}?\nExisting authors are never overwritten. This can be undone.`,
          "Claim", resolve).open();
      });
      if (!ok) return;
    }

    const folder = this.host.noteFolder;
    const authorLink = author.link;
    // 0.77.9: when we author-claim a note where we were ALSO a contributor,
    // drop the (now-redundant) contributor entry — author supersedes. Track
    // those paths so undo can faithfully restore the contributor entry.
    const demotedFromContributor = new Set<string>();

    // Forward apply, reused by redo.
    const applyClaim = async () => {
      await this.pacedFrontmatter(toAuthor, (m, path) => {
        if (!(typeof m.author === "string" && m.author.trim())) m.author = authorLink;
        if (Array.isArray(m.contributors) && m.contributors.some((c: any) => typeof c === "string" && c.includes(idTag))) {
          m.contributors = m.contributors.filter((c: any) => !(typeof c === "string" && c.includes(idTag)));
          demotedFromContributor.add(path);
        }
      });
      await this.pacedFrontmatter(toContributor, (m) => {
        const contributors: string[] = Array.isArray(m.contributors)
          ? m.contributors.filter((c: any) => typeof c === "string") : [];
        if (!contributors.some((c) => c.includes(idTag))) contributors.push(authorLink);
        m.contributors = contributors;
      });
    };

    void this.ensureAuthorFile(author);
    await applyClaim();

    this.host.plugin.getUndoStack(folder).push({
      label: `Claim authorship (${total} note${total === 1 ? "" : "s"})`,
      undo: async () => {
        // Only strip what we added, and only if it's still ours (a real
        // author/contributor that landed afterwards is left intact).
        await this.pacedFrontmatter(toAuthor, (m, path) => {
          if (typeof m.author === "string" && m.author.includes(idTag)) delete m.author;
          // Restore a contributor entry we demoted during the claim.
          if (demotedFromContributor.has(path)) {
            const contributors: string[] = Array.isArray(m.contributors)
              ? m.contributors.filter((c: any) => typeof c === "string") : [];
            if (!contributors.some((c) => c.includes(idTag))) contributors.push(authorLink);
            m.contributors = contributors;
          }
        });
        await this.pacedFrontmatter(toContributor, (m) => {
          if (Array.isArray(m.contributors)) {
            m.contributors = m.contributors.filter((c: any) => !(typeof c === "string" && c.includes(idTag)));
          }
        });
        this.host.debouncedRender();
      },
      redo: async () => { demotedFromContributor.clear(); await applyClaim(); this.host.debouncedRender(); },
    });

    const bits: string[] = [];
    if (toAuthor.length) bits.push(`authored ${toAuthor.length}`);
    if (toContributor.length) bits.push(`contributing to ${toContributor.length}`);
    notify(`Claimed authorship: ${bits.join(", ")}. Undo available.`);
    this.host.debouncedRender();
  }

  /** Lazily create the author stub file under <stashpad>/_authors/.
   *  Idempotent: skips if the file already exists. The stub carries a
   *  small frontmatter with id + display name + created stamp, plus a
   *  level-1 heading so it reads cleanly when opened directly.
   *  Failures are swallowed (we don't want author-stub creation to
   *  block note creation) but logged for diagnosis. */
  async ensureAuthorFile(info: { path: string; name: string; id: string }): Promise<void> {
    try {
      // 0.77.1: register the author in the rebuildable registry (recovery
      // cache + rename history). Cheap upsert; no-op if unchanged.
      if (info.id) this.host.plugin.authorRegistry.record({ id: info.id, name: info.name });
      // 0.620.1: an author page is a plain note; none goes into a secure folder.
      if (inSecureFolder(info.path) || inSecureFolder(this.host.noteFolder)) return;
      const folder = `${this.host.noteFolder}/_authors`;
      await this.host.ensureFolder(folder);
      if (await this.host.app.vault.adapter.exists(info.path)) return;
      // 0.77.4: stub uses the Obsidian-native `aliases` for the display
      // name (so [[Name]] resolves + quick-switcher finds it). Role/dept
      // come from the local user's settings when this stub is theirs.
      const isSelf = info.id === (this.host.plugin.settings.authorId ?? "").trim();
      const content = this.host.plugin.buildAuthorStub({
        id: info.id,
        name: info.name,
        role: isSelf ? this.host.plugin.settings.authorRole : undefined,
        department: isSelf ? this.host.plugin.settings.authorDepartment : undefined,
      }, new Date().toISOString());
      await this.host.app.vault.create(info.path, content);
    } catch (e) {
      console.warn("[Stashpad] ensureAuthorFile failed", e);
    }
  }

  /** Collect distinct author + contributor ids touching the given
   *  nodes — read from each node's current frontmatter (author +
   *  contributors). Used to pre-stamp `affectedAuthorIds` on
   *  destructive notifications so the history modal's Cross-author
   *  filter still works AFTER the notes are gone from the metadata
   *  cache (a post-delete resolver lookup would return nothing). */
  collectAuthorIds(nodes: TreeNode[]): string[] {
    const out = new Set<string>();
    const extract = (raw: unknown): string | null => {
      if (typeof raw !== "string") return null;
      const m = raw.match(/-([a-z0-9]{4,12})(?:\.md)?(?:\||\]\])/i);
      return m ? m[1] : null;
    };
    for (const n of nodes) {
      if (!n.file) continue;
      const fm = this.host.app.metadataCache.getFileCache(n.file)?.frontmatter;
      if (!fm) continue;
      const a = extract(fm.author);
      if (a) out.add(a);
      if (Array.isArray(fm.contributors)) {
        for (const c of fm.contributors) {
          const cid = extract(c);
          if (cid) out.add(cid);
        }
      }
    }
    return Array.from(out);
  }

  // --- File events ---

  /** 0.77.12: bound the per-file multiplayer-tracking maps during a long
   *  session. recentSelfWrites / lastExternalModify entries are only
   *  meaningful for a few seconds (the grace / quiescence windows), so
   *  anything far older is dead weight — drop it. knownBodies holds full
   *  body strings, so drop entries for paths no longer in this view's tree
   *  (deleted / moved-away notes); live files stay (idForPath finds them),
   *  so an in-progress edit's baseline is never lost. Fully cleared in
   *  onClose; this just trims mid-session. Idempotent + cheap. */
  pruneContribMaps(): void {
    const now = Date.now();
    const SELF_TTL = AuthorshipTracker.EXTERNAL_WRITE_GRACE_MS * 20;  // ~30s
    const EXT_TTL = AuthorshipTracker.EXTERNAL_QUIESCENCE_MS * 12;    // ~60s
    for (const [path, ts] of this.recentSelfWrites) {
      if (now - ts > SELF_TTL) this.recentSelfWrites.delete(path);
    }
    for (const [path, ts] of this.lastExternalModify) {
      if (now - ts > EXT_TTL) this.lastExternalModify.delete(path);
    }
    // Long enough for every tab's tracker to have seen the edit (they park at
    // most a few quiescence windows); holds whole bodies, so don't keep forever.
    for (const [path, e] of stampedHere) {
      if (now - e.at > 5 * 60_000) stampedHere.delete(path);
    }
    for (const [path, e] of stampedBodies) {
      if (now - e.at > 5 * 60_000) stampedBodies.delete(path);
    }
    if (this.knownBodies.size > 64) {
      for (const path of this.knownBodies.keys()) {
        if (!this.host.tree.idForPath(path)) { this.knownBodies.delete(path); this.knownMods.delete(path); this.seenBodies.delete(path); }
      }
    }
  }

  /** Classify a vault modify as self vs external (multiplayer) and queue a
   *  contribution stamp. Called from the view's onFileModify after it has
   *  filtered to in-folder .md files. Returns nothing — the non-authorship
   *  side effects (slug rename, attachment sync, re-render) stay in the
   *  view. */
  noteModify(file: TFile, local: boolean, linkRewrite: boolean, propsOnly = false): void {
    // 0.653.42 (review (p) r3 M2): Obsidian rewriting a link to a note that was
    // renamed. Decided now, not at flush time: the stamp could run after the
    // quiet window and credit this user with a teammate's note.
    if (linkRewrite) { this.inLine(file.path, () => this.absorbLinkRewrite(file, local)); return; }
    this.seeBody(file, local && !propsOnly);
    // 0.72.4: classify the modify before any downstream handler reads
    // it. If the modify arrived within the grace window after our own
    // processFrontMatter, treat it as self; otherwise stamp it as
    // external so the contribution scheduler can park its work.
    const now = Date.now();
    const self = this.recentSelfWrites.get(file.path);
    const isSelf = self !== undefined && (now - self) < AuthorshipTracker.EXTERNAL_WRITE_GRACE_MS;
    if (!isSelf) this.lastExternalModify.set(file.path, now);
    this.scheduleContribution(file);
  }

  /** Take a link rewrite as the note's known text, with no stamp. A stamp already
   *  waiting for a real edit stays. Anything but links changed = a real edit. */
  private async absorbLinkRewrite(file: TFile, local: boolean): Promise<void> {
    let raw = "";
    try { raw = await this.host.app.vault.cachedRead(file); } catch { return; }
    const body = this.host.stripFrontmatter(raw), prev = this.knownBodies.get(file.path);
    if (this.contribTimers.has(file.path)) { this.seenBodies.set(file.path, body); return; }
    if (prev !== undefined && !onlyLinksDiffer(prev, body)) {
      if (local) this.madeHere.add(file.path);
      this.scheduleContribution(file);
      return;
    }
    this.knownBodies.set(file.path, body);
    const mod = this.host.app.metadataCache.getFileCache(file)?.frontmatter?.modified;
    this.knownMods.set(file.path, typeof mod === "string" ? mod : "");
  }

  /** Queue (or re-queue) a contributor stamp for `file`, flushing
   *  CONTRIB_DEBOUNCE_MS after the most recent modify. Continuous
   *  typing keeps pushing the flush out, so a long edit session writes
   *  one contribution at the end.
   *
   *  Quiescence threshold tuned to "slightly longer than the natural
   *  pause between sentences" while also outliving Obsidian's editor
   *  save debounce — short enough to feel timely, long enough that
   *  the editor has fsync'd its in-flight content before our
   *  processFrontMatter call reads + rewrites the file. The old 1.5s
   *  threshold was tight enough on network drives (especially with
   *  multiplayer racing two clients' writes) that we'd occasionally
   *  read pre-save body content + clobber a few typed characters.
   *  See 0.72.3.
   *
   *  Also: if a Markdown editor leaf for this file is currently the
   *  active leaf, the user is probably still mid-thought even if they
   *  paused; defer the stamp by an additional bump so we don't fire
   *  while their cursor is in the doc. */
  private scheduleContribution(file: TFile): void {
    const existing = this.contribTimers.get(file.path);
    if (existing) window.clearTimeout(existing);
    const isActivelyEdited = this.isFileActivelyEdited(file);
    const delay = AuthorshipTracker.CONTRIB_DEBOUNCE_MS
      + (isActivelyEdited ? AuthorshipTracker.CONTRIB_ACTIVE_EDITOR_BONUS_MS : 0);
    const t = window.setTimeout(() => {
      this.contribTimers.delete(file.path);
      // Double-check at flush time: if the file is STILL being edited
      // (cursor in the editor, last keystroke very recent), defer
      // again. Prevents the worst-case "user paused 4s mid-paragraph,
      // we wrote, they resumed and lost their last typed run".
      if (this.isFileActivelyEdited(file)) {
        this.scheduleContribution(file);
        return;
      }
      // 0.72.4: if another client wrote to this file recently, park
      // the contribution stamp until external activity quiets down.
      // The stamp stays scheduled — every onFileModify call reschedules
      // — so once the cross-client volley dies down we eventually
      // flush a single combined stamp. Prevents stomping over a
      // teammate's in-flight save on a slow network share.
      const lastExt = this.lastExternalModify.get(file.path);
      if (lastExt !== undefined && (Date.now() - lastExt) < AuthorshipTracker.EXTERNAL_QUIESCENCE_MS) {
        this.scheduleContribution(file);
        return;
      }
      void this.maybeRecordContribution(file);
    }, delay);
    this.contribTimers.set(file.path, t);
  }

  /** True when the given file is open in the active Markdown leaf and
   *  the editor (or its container) currently holds focus. Used to
   *  guard the contribution stamp against racing in-flight typing. */
  private isFileActivelyEdited(file: TFile): boolean {
    try {
      const active: any = this.host.app.workspace.activeLeaf;
      if (!active) return false;
      const view = active.view;
      if (!view || view.getViewType?.() !== "markdown") return false;
      if (view.file?.path !== file.path) return false;
      // Editor focus check — if Obsidian's editor element contains the
      // focused element, the user is actively typing.
      const root = (view.containerEl ?? null) as HTMLElement | null;
      return !!root && root.contains(document.activeElement);
    } catch {
      return false;
    }
  }

  /** Compare the current file body against the last seen body for this
   *  path. If it changed, treat it as a user edit: bump `modified` and
   *  add the local user to `contributors` (unless they're the author
   *  or already in the list). Frontmatter-only writes don't move the
   *  body string, so they're skipped — keeping Stashpad's own
   *  processFrontMatter calls (color tweaks, attachment sync, even
   *  this very contribution write) from spuriously self-stamping. */
  private async maybeRecordContribution(file: TFile): Promise<void> {
    await this.seeing.get(file.path);
    let raw = "";
    try { raw = await this.host.app.vault.cachedRead(file); } catch { return; }
    const here = this.madeHere.delete(file.path);
    const body = this.host.stripFrontmatter(raw);
    this.seenBodies.delete(file.path);
    const prev = this.knownBodies.get(file.path);
    this.knownBodies.set(file.path, body);
    // 0.597.2: the `modified` this device last saw on the note (see below).
    const fmMod = this.host.app.metadataCache.getFileCache(file)?.frontmatter?.modified;
    const curMod = typeof fmMod === "string" ? fmMod : "";
    const prevMod = this.knownMods.get(file.path);
    this.knownMods.set(file.path, curMod);
    if (prev === undefined) return;       // first sighting — no contribution
    if (prev === body) return;            // frontmatter-only write — skip
    // 0.624.0: made on another computer and picked up by live refresh before
    // that computer's own stamp arrived. It isn't this user's edit: no stamp,
    // no history version (see arrived-elsewhere.ts).
    if (arrivedFromElsewhere(file.path, raw)) return;
    // 0.79.19: never stamp during rebootstrap — its frontmatter writes and
    // the wikilink rewrites from slug-renames must not bump `modified` or
    // add contributors. knownBodies is already updated above, so the next
    // genuine edit is still detected correctly.
    if (this.host.plugin.rebootstrapInProgress) return;
    // 0.580.0: same for the link rewrites of the add/remove-dates sweep — only
    // on the notes it is rewriting, so real edits elsewhere still count.
    if (!here && (this.host.plugin.linkRewriteQuiet.get(file) ?? 0) > Date.now()) return;
    // 0.597.2: every Stashpad tab has its own tracker, and each one sees the
    // same edit, so two tabs on a folder stamped the note twice (and each saw
    // the other's stamp as a fresh edit). The first tracker to act on a given
    // body claims it; the rest skip. Keyed on the body, not a time window,
    // because the other tracker can fire several seconds later (it parks while
    // it thinks someone else is writing).
    if (stampedBodies.get(file.path)?.body === body) return;
    stampedBodies.set(file.path, { body, at: Date.now() });
    const author = this.currentAuthorLink();
    // 0.337.0: capture a history version on a genuine body change. Done here (not
    // gated on `author`) so history works even when the user hasn't set a name —
    // the entry just records an empty author then. Best-effort inside.
    // 0.653.38 (review (p) r1 M5): an edit stamped where it was made (below) isn't
    // this user's: the version is kept, but not under their name.
    const stampedElsewhere = prevMod !== undefined && curMod !== prevMod && curMod !== ourModified.get(file.path);
    // 0.653.42 (review (p) r3 M3): nor one that only arrived, before its own stamp
    // did. With no name set there is nobody to credit, so the edit time still moves.
    const notMine = stampedElsewhere || (!here && !!author);
    try { this.host.plugin.captureNoteHistory(file, body, author && !notMine ? { id: author.id, name: author.name } : null); } catch { /* never block */ }
    // 0.597.2: an edit that arrives with its `modified` ALREADY moved was stamped
    // where it was made — another synced device, or Stashpad elsewhere on a
    // shared drive. Stamping it again here would add a second frontmatter write
    // from a second device for the same edit (a sync-conflict risk, and the time
    // would be when it ARRIVED, not when it was made). Edits made on this device
    // (Stashpad's own saves, Obsidian's editor) leave `modified` alone, so they
    // still get stamped. Unknown previous value → stamp, as before.
    if (notMine) return;
    // 0.591.0: `modified` is stamped on every real body edit, name or not. It
    // used to sit behind the author check, so anyone who never set a name (most
    // solo users) got an edit time that never moved: the row's "edited" label
    // and the details panel's edit date stayed at the creation time. Only the
    // contributor list needs a name.
    if (author) void this.ensureAuthorFile(author);
    const now = new Date().toISOString();
    // 0.72.4: stamp BEFORE the write so the resulting vault.modify
    // event (which fires asynchronously) can be classified as ours
    // instead of external. Without this, our own stamp would get
    // logged as an external modify, parking the next stamp
    // unnecessarily.
    this.recentSelfWrites.set(file.path, Date.now());
    // 0.591.0: tell the VIEW too. Without this its modify handler took the
    // stamp for someone else's edit: it logged an `external_edit` for every
    // stamp (seen live: one ~5s after each in-app save) and re-rendered before
    // the new `modified` was parsed, so the row's "edited" label stayed stale
    // until the next full render. As an own frontmatter write it skips the log
    // and re-renders once the change lands, like a colour change.
    // 0.597.2: and every OTHER Stashpad tab, since each one runs its own modify
    // handler and would log this stamp as an external edit. Deferred tabs have
    // no view yet (no handler either), hence the method check. Marked inside
    // the callback, i.e. only once the frontmatter parsed and the write is
    // about to happen, and cleared again if it throws: a marker for a write
    // that never landed would swallow a real outside edit for 2.5s.
    const views = (): Partial<AuthorshipHost>[] => {
      const out: Partial<AuthorshipHost>[] = [this.host];
      for (const leaf of this.host.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
        const v = leaf.view as unknown as Partial<AuthorshipHost> | undefined;
        if (v && v !== this.host && typeof v.markFmSelfWrite === "function") out.push(v);
      }
      return out;
    };
    const path = file.path;
    try {
      await this.host.app.fileManager.processFrontMatter(file, (m: any) => {
        for (const v of views()) v.markFmSelfWrite?.(path);
        m.modified = now;
        const who = author;
        if (!who) return;
        const a = typeof m.author === "string" ? m.author : "";
        const contributors: string[] = Array.isArray(m.contributors)
          ? m.contributors.filter((c: unknown): c is string => typeof c === "string")
          : typeof m.contributors === "string" && m.contributors.trim() ? [m.contributors] : []; // 0.653.42: one name as plain text stays
        const idTag = `-${who.id}`;
        const isAuthor = a.includes(idTag);
        const already = contributors.some((c) => c.includes(idTag));
        if (!isAuthor && !already) contributors.push(who.link);
        m.contributors = contributors;
      });
      ourModified.set(path, now); // ours, so the next local edit still stamps
      if (this.knownBodies.has(path)) this.knownMods.set(path, now);
      stampedHere.set(path, { body, at: Date.now() }); // 0.624.0: see bodyStampedHere
    } catch (e) {
      for (const v of views()) v.clearFmSelfWrite?.(path);
      console.warn("[Stashpad] maybeRecordContribution failed", e);
    }
  }
}
