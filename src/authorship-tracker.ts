import { readId } from "./id-service";
import { type Fm } from "./obsidian-internals";
import { putKey, undoListEdit, undoValueEdit } from "./edit-undo";
import { onlyLinksDiffer } from "./edit-origin";
import { App, TFile, TFolder } from "obsidian";
import { notify } from "./notify";
import { ConfirmModal } from "./modals";
import { writeOwnProps } from "./own-props-write";
import { parseAuthorRef, type TreeNode } from "./types";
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
const stampedBodies = new Map<string, { body: string; at: number; mine: boolean }>();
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

/** The `modified` in a note's text, or null without one. From the text, not the
 *  metadata cache: that is behind when the change is looked at. */
export function modifiedIn(raw: string): string | null {
  const block = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(raw)?.[1];
  const v = block && /^modified:[ \t]*(.+?)[ \t]*$/m.exec(block)?.[1];
  return v ? v.replace(/^(["'])(.*)\1$/, "$2") : null;
}

/** The plugin is being turned off: no stamp waiting in a closed tab runs after it. */
let stampsStopped = false;
export function stopStamps(): void { stampsStopped = true; }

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
  /** 0.667.0: for an edit made here that isn't stamped yet, the `modified` that
   *  was in the file then. Still the same at stamp time = the edit was made on top
   *  of whoever wrote that, so it's this user's. */
  private editedOn = new Map<string, string | null>();
  /** 0.707.3: notes whose waiting text was only found while this app wrote their
   *  properties (sawPropsWrite): nobody's edit here, also with no name set. */
  private foundThere = new Set<string>();
  private seeing = new Map<string, Promise<void>>();

  /** Look at the body after a modify event; a change made in this app marks the
   *  note `madeHere`. */
  private seeBody(file: TFile, local: boolean): void {
    this.inLine(file.path, async () => {
      let raw: string;
      try { raw = await this.host.app.vault.cachedRead(file); }
      catch { if (local) this.madeHere.add(file.path); return; }
      const body = this.host.stripFrontmatter(raw);
      if (this.lastSeen(file.path) !== body) this.tookEdit(file.path, raw, body, local);
      // 0.707.0: a plugin that keeps the edit time itself writes it after the edit,
      // in a save of its own: still this app's, so the edit is still this user's.
      else if (local && this.editedOn.has(file.path)) this.editedOn.set(file.path, modifiedIn(raw));
      else this.seenBodies.set(file.path, body);
    });
  }
  private lastSeen(path: string): string | undefined { return this.seenBodies.get(path) ?? this.knownBodies.get(path); }
  /** The text changed: whose edit it is, for the stamp to come. */
  private tookEdit(path: string, raw: string, body: string, local: boolean): void {
    this.seenBodies.set(path, body);
    this.foundThere.delete(path);
    if (local) { this.madeHere.add(path); this.editedOn.set(path, modifiedIn(raw)); }
    else this.editedOn.delete(path);
  }

  /** 0.653.46 (review (p) r5 M1): this app wrote only the note's properties. The
   *  text that went back with them is whatever was on disk, which can be a
   *  teammate's edit this computer hadn't noticed: known from now on, and not
   *  this user's. 0.707.0: that text gets its version too (nothing else may ever
   *  look at it again), and a note whose text wasn't known yet is known now, so
   *  its next edit isn't taken for the first sight of it. */
  sawPropsWrite(file: TFile): void {
    this.inLine(file.path, async () => {
      const raw = await this.host.app.vault.cachedRead(file), body = this.host.stripFrontmatter(raw), path = file.path;
      const prev = this.lastSeen(path);
      if (prev === body) return;
      if (prev === undefined) { this.seedKnownBody(path, body, modifiedIn(raw) ?? ""); return; }
      this.tookEdit(path, raw, body, false);
      this.foundThere.add(path);
      this.lastExternalModify.set(path, Date.now());
      this.scheduleContribution(file);
    });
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
    for (const set of [this.madeHere, this.foundThere]) if (set.delete(oldPath)) set.add(newPath);
    // 0.597.2: the two shared maps too (the first tracker to see the rename moves
    // them; the rest find nothing to move). A save re-slugs the file right after
    // writing it, so without this the stamp would look the note up by its new
    // name and find no history.
    for (const map of [this.knownBodies, this.knownMods, this.seenBodies, this.editedOn, this.recentSelfWrites, this.lastExternalModify, stampedBodies, stampedHere, ourModified] as Map<string, unknown>[]) {
      if (map.has(oldPath)) { map.set(newPath, map.get(oldPath)); map.delete(oldPath); }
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

  private disposed = false;
  private stamping = 0;
  /** Tear-down: release the per-file tracking maps so they don't outlive the
   *  view (knownBodies in particular holds full body strings). Stamps still
   *  waiting run first (0.667.0): closing the only tab within seconds of an edit
   *  lost its edit time, contributor and version. */
  dispose(): void {
    this.disposed = true;
    this.releaseWhenDone();
  }
  private releaseWhenDone(): void {
    if (!this.disposed || this.contribTimers.size || this.stamping) return;
    this.editedOn.clear();
    this.knownBodies.clear();
    this.knownMods.clear();
    this.seenBodies.clear();
    this.recentSelfWrites.clear();
    this.lastExternalModify.clear();
    this.madeHere.clear();
    this.foundThere.clear();
  }

  /** The local user's author wikilink + resolved stub path for THIS view's
   *  folder, shaped as
   *  "[[<noteFolder>/_authors/<safe-name>-<id>|<displayName>]]".
   *  Falls back to null when the user hasn't set an author name (i.e.
   *  they've opted out of stamping). The display alias means readers
   *  see "Jane Doe", not the safe-slug-with-id. */
  currentAuthorLink(folder = this.host.noteFolder): { link: string; path: string; name: string; id: string } | null {
    const name = (this.host.plugin.settings.authorName ?? "").trim();
    const id = (this.host.plugin.settings.authorId ?? "").trim();
    if (!name || !id) return null;
    const safe = name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "author";
    // 0.667.0: a page for this id under another name (renamed on another device)
    // is the page: a second one was made beside it.
    const dir = `${folder}/_authors`, own = `${dir}/${safe}-${id}.md`;
    const at = this.host.app.vault.getAbstractFileByPath(own) ? null : this.host.app.vault.getAbstractFileByPath(dir);
    const path = (at instanceof TFolder ? at.children.find((c) => c instanceof TFile && c.name.endsWith(`-${id}.md`))?.path : null) ?? own;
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
    const credit = (m: Fm): Credit => ({ author: m.author, contributors: Array.isArray(m.contributors) ? [...m.contributors as unknown[]] : m.contributors });
    const done = new Map<TFile, { before: Credit; after: Credit }>();
    const here = (f: TFile): boolean => this.host.app.vault.getAbstractFileByPath(f.path) === f;
    let changed = 0;
    const apply = async () => {
      changed = 0;
      done.clear();
      for (const f of files) {
        if (!here(f)) continue;
        await writeOwnProps(this.host.app, f, (m) => {
          const before = credit(m);
          const contribs: string[] = Array.isArray(m.contributors)
            ? m.contributors.filter((c: unknown): c is string => typeof c === "string") : [];
          if (opts.asAuthor) {
            const cur = typeof m.author === "string" ? m.author : "";
            if (cur.includes(idTag)) return;                 // already this bot
            if (cur.trim()) { if (!contribs.some((c) => c === cur)) contribs.push(cur); } // demote prior author
            m.author = link.link;
            m.contributors = contribs.filter((c) => !c.includes(idTag));
            if (!(m.contributors as string[]).length) delete m.contributors;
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
    const folder = this.host.noteFolder;   // 0.663.2: before any await; the tab may move on
    await apply();
    if (!changed) { notify(`Already attributed to ${link.name}.`); return; }

    this.host.plugin.getUndoStack(folder).push({
      label: `Attribute to ${link.name} (${changed} note${changed === 1 ? "" : "s"})`,
      undo: async () => {
        for (const [f, d] of done) {
          if (!here(f)) continue;
          try {
            await writeOwnProps(this.host.app, f, (m) => {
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
      const fm = this.host.app.metadataCache.getFileCache(f)?.frontmatter;
      return !!readId(fm?.id);
    });
  }

  /** Apply a frontmatter mutation across many files, paced in batches so
   *  a bulk claim/unclaim doesn't choke the filesystem. Marks each as a
   *  self-write so the multiplayer external-modify detector doesn't park
   *  the change. */
  private async pacedFrontmatter(files: readonly TFile[], mutate: (m: Fm, file: TFile) => void): Promise<void> {
    const BATCH = 25, DELAY = 30;
    for (let i = 0; i < files.length; i++) {
      const f = files[i]; // the file object follows a rename
      if (this.host.app.vault.getAbstractFileByPath(f.path) === f) {
        this.recentSelfWrites.set(f.path, Date.now());
        try { await writeOwnProps(this.host.app, f, (m) => mutate(m, f)); }
        catch (e) { console.warn("[Stashpad] claim: frontmatter write failed", f.path, e); }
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
   *    - Undo stores ONLY the two properties (not content snapshots), so
   *      undoing a big claim is cheap; it takes back only what the claim did,
   *      and you stay a contributor of a note you edited since. */
  private async claimAuthorship(opts: { scope: "selection" | "folder"; contributorMode: boolean }): Promise<void> {
    const author = this.currentAuthorLink();
    if (!author) { notify("Set your author name in Stashpad settings first."); return; }
    const idTag = `-${author.id}`;

    const files = opts.scope === "selection"
      ? this.host.getActionTargets().map((n) => n.file).filter((f): f is TFile => !!f)
      : this.fileBackedNotesInFolder();
    if (files.length === 0) { notify(opts.scope === "selection" ? "No notes selected." : "No notes in this folder."); return; }

    const toAuthor: TFile[] = [];
    const toContributor: TFile[] = [];
    for (const f of files) {
      const fm = this.host.app.metadataCache.getFileCache(f)?.frontmatter;
      const a = typeof fm?.author === "string" ? fm.author : "";
      if (!a.trim()) { toAuthor.push(f); continue; }
      if (a.includes(idTag)) continue;                       // already ours
      if (!opts.contributorMode) continue;                   // skip authored
      const contributors: string[] = Array.isArray(fm?.contributors)
        ? fm.contributors.filter((c: unknown): c is string => typeof c === "string") : [];
      if (!contributors.some((c) => c.includes(idTag))) toContributor.push(f);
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
    type Credit = { author: unknown; contributors: unknown };
    const credit = (m: Fm): Credit => ({ author: m.author, contributors: Array.isArray(m.contributors) ? [...m.contributors as unknown[]] : m.contributors });
    const isMe = (c: unknown): boolean => parseAuthorRef(c)?.id === author.id;
    const namesOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]);
    const done = new Map<TFile, { before: Credit; after: Credit; modified: unknown }>();

    // Forward apply, reused by redo.
    const applyClaim = async () => {
      done.clear();
      const claim = (as: "author" | "contributor") => (m: Fm, f: TFile): void => {
        const before = credit(m);
        if (as === "author") {
          if (!(typeof m.author === "string" && m.author.trim())) m.author = authorLink;
          // 0.77.9: author supersedes our (now redundant) contributor entry.
          if (isMe(m.author) && namesOf(m.contributors).some(isMe)) m.contributors = namesOf(m.contributors).filter((c) => !isMe(c));
        } else if (!isMe(m.author) && !namesOf(m.contributors).some(isMe)) {
          m.contributors = [...namesOf(m.contributors), authorLink];
        }
        done.set(f, { before, after: credit(m), modified: m.modified });
      };
      await this.pacedFrontmatter(toAuthor, claim("author"));
      await this.pacedFrontmatter(toContributor, claim("contributor"));
    };

    void this.ensureAuthorFile(author);
    await applyClaim();

    this.host.plugin.getUndoStack(folder).push({
      label: `Claim authorship (${total} note${total === 1 ? "" : "s"})`,
      undo: async () => {
        // Only what the claim did. A note this user edited since (its edit time is
        // this computer's own, later stamp) keeps them as a contributor.
        await this.pacedFrontmatter([...done.keys()], (m, f) => {
          const d = done.get(f)!;
          putKey(m, "author", undoValueEdit(m.author, d.before.author, d.after.author));
          putKey(m, "contributors", undoListEdit(m.contributors, d.before.contributors, d.after.contributors));
          const editedSince = m.modified !== d.modified && ourModified.get(f.path) === m.modified;
          if (editedSince && !isMe(m.author) && !namesOf(m.contributors).some(isMe)) m.contributors = [...namesOf(m.contributors), authorLink];
        });
        this.host.debouncedRender();
      },
      redo: async () => { await applyClaim(); this.host.debouncedRender(); },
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
      const folder = info.path.slice(0, info.path.lastIndexOf("/"));
      if (inSecureFolder(info.path) || inSecureFolder(folder.slice(0, folder.lastIndexOf("/")))) return;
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
   *  waiting for a real edit stays. Anything but links changed = a real edit, with
   *  a stamp waiting too (0.707.0: the waiting one could be a teammate's). */
  private async absorbLinkRewrite(file: TFile, local: boolean): Promise<void> {
    let raw = "";
    try { raw = await this.host.app.vault.cachedRead(file); } catch { return; }
    const body = this.host.stripFrontmatter(raw), prev = this.lastSeen(file.path);
    if (prev !== undefined && !onlyLinksDiffer(prev, body)) {
      this.tookEdit(file.path, raw, body, local);
      this.scheduleContribution(file);
      return;
    }
    if (this.contribTimers.has(file.path)) { this.seenBodies.set(file.path, body); return; }
    // An edit whose stamp and version are being made right now: known only once they are.
    const known = this.knownBodies.get(file.path);
    if (known !== undefined && !onlyLinksDiffer(known, body)) { this.seenBodies.set(file.path, body); this.scheduleContribution(file); return; }
    this.seenBodies.delete(file.path);
    this.knownBodies.set(file.path, body);
    const mod = this.host.app.metadataCache.getFileCache(file)?.frontmatter?.modified as unknown;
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
  private scheduleContribution(file: TFile, folder = this.host.noteFolder): void {
    const existing = this.contribTimers.get(file.path);
    if (existing) window.clearTimeout(existing);
    const isActivelyEdited = this.isFileActivelyEdited(file);
    const delay = AuthorshipTracker.CONTRIB_DEBOUNCE_MS
      + (isActivelyEdited ? AuthorshipTracker.CONTRIB_ACTIVE_EDITOR_BONUS_MS : 0);
    // `folder`: the tab can show another one by the time this runs (0.667.0), and
    // it can be renamed meanwhile: the author page made the old one again (0.677.3).
    const home = this.host.plugin.followingFolder(folder);
    const t = window.setTimeout(() => {
      this.contribTimers.delete(file.path);
      if (stampsStopped) return;
      // Double-check at flush time: if the file is STILL being edited
      // (cursor in the editor, last keystroke very recent), defer
      // again. Prevents the worst-case "user paused 4s mid-paragraph,
      // we wrote, they resumed and lost their last typed run".
      if (this.isFileActivelyEdited(file)) {
        this.scheduleContribution(file, home());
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
        this.scheduleContribution(file, home());
        return;
      }
      this.stamping++;
      void this.maybeRecordContribution(file, home()).finally(() => { this.stamping--; this.releaseWhenDone(); });
    }, delay);
    this.contribTimers.set(file.path, t);
  }

  /** True when the given file is open in the active Markdown leaf and
   *  the editor (or its container) currently holds focus. Used to
   *  guard the contribution stamp against racing in-flight typing. */
  private isFileActivelyEdited(file: TFile): boolean {
    try {
      const active = this.host.app.workspace.activeLeaf as { view?: { getViewType?: () => string; file?: { path?: string }; containerEl?: HTMLElement } } | null;
      if (!active) return false;
      const view = active.view;
      if (!view || view.getViewType?.() !== "markdown") return false;
      if (view.file?.path !== file.path) return false;
      // Editor focus check — if Obsidian's editor element contains the
      // focused element, the user is actively typing.
      const root = view.containerEl ?? null;
      return !!root && root.contains(root.ownerDocument.activeElement); // a pop-out has its own document (0.671.0)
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
  private async maybeRecordContribution(file: TFile, folder: string): Promise<void> {
    await this.seeing.get(file.path);
    let raw = "";
    try { raw = await this.host.app.vault.cachedRead(file); } catch { return; }
    // 0.677.2: gone since the edit (its folder was merged or deleted); the read
    // came from memory. The author page below would make the old folder again,
    // which then blocked the merge's Undo.
    if (!this.host.app.vault.getAbstractFileByPath(file.path)) return;
    const here = this.madeHere.delete(file.path);
    const found = this.foundThere.delete(file.path);
    const on = this.editedOn.get(file.path);
    this.editedOn.delete(file.path);
    const body = this.host.stripFrontmatter(raw);
    this.seenBodies.delete(file.path);
    const prev = this.knownBodies.get(file.path);
    this.knownBodies.set(file.path, body);
    // 0.597.2: the `modified` this device last saw on the note (see below).
    const fmMod = this.host.app.metadataCache.getFileCache(file)?.frontmatter?.modified as unknown;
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
    // 0.707.0: claimed as someone else's, it's still open to the tab that saw it
    // being made here.
    const claim = stampedBodies.get(file.path);
    if (claim?.body === body && (claim.mine || !here)) return;
    const author = this.currentAuthorLink(folder);
    // 0.337.0: capture a history version on a genuine body change. Done here (not
    // gated on `author`) so history works even when the user hasn't set a name —
    // the entry just records an empty author then. Best-effort inside.
    // 0.653.38 (review (p) r1 M5): an edit stamped where it was made (below) isn't
    // this user's: the version is kept, but not under their name.
    const stampedElsewhere = prevMod !== undefined && curMod !== prevMod && curMod !== ourModified.get(file.path)
      && !(here && typeof on === "string" && on === modifiedIn(raw)); // 0.667.0: typed on top of theirs
    // 0.653.42 (review (p) r3 M3): nor one that only arrived, before its own stamp
    // did. With no name set there is nobody to credit, so the edit time still moves,
    // 0.707.3: but not for text found under this app's own property write: that
    // was a second write to a note someone else may be typing in.
    const notMine = stampedElsewhere || (!here && (!!author || found));
    stampedBodies.set(file.path, { body, at: Date.now(), mine: !notMine });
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
    // 0.597.2: and every other Stashpad tab (writeOwnProps).
    const path = file.path;
    try {
      await writeOwnProps(this.host.app, file, (m) => {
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
      }, { view: this.host });
      ourModified.set(path, now); // ours, so the next local edit still stamps
      if (this.knownBodies.has(path)) this.knownMods.set(path, now);
      stampedHere.set(path, { body, at: Date.now() }); // 0.624.0: see bodyStampedHere
    } catch (e) {
      console.warn("[Stashpad] maybeRecordContribution failed", e);
    }
  }
}
