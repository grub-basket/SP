import { TFile, type App } from "obsidian";
import { ROOT_ID, type StashpadId, type TreeNode } from "./types";
import { isDirectlyInFolder, type TreeIndex } from "./tree-index";
import { perf } from "./perf";
import { getSettings } from "./settings";
import { deriveCleanTitle } from "./alias-service";
import { readId } from "./id-service";
import { quoteNumericIdsInFile } from "./numeric-id-quote";
import { inSecureFolder } from "./secure-write-guard";

const PARENT_LINK_FIELD = "parentLink";
const CHILDREN_FIELD = "children";

/** Frontmatter fields the sync queue owns. Listed in types.ts as
 *  reserved so templates / clones / settings UI don't try to manage
 *  them. Exported for the guards that filter user-supplied frontmatter
 *  to drop reserved keys. */
export const SYNC_OWNED_FIELDS = [PARENT_LINK_FIELD, CHILDREN_FIELD] as const;

/** Background queue that writes the redundant `parentLink` + `children`
 *  fields onto note frontmatter. These fields duplicate information
 *  already encoded by the canonical `id` + `parent` (machine-readable
 *  IDs), so writes here are NOT correctness-critical and can be
 *  deferred. Their purpose is recovery: if Stashpad's UI or index ever
 *  goes wrong, you can open any note in Obsidian and click your way
 *  up via parentLink or down via children — pure markdown, no plugin
 *  state required.
 *
 *  The queue drains one note per pacing tick (default 100ms) so a
 *  burst of moves doesn't hammer the file system. Idempotent: enqueing
 *  the same id twice collapses to one write.
 *
 *  Scheduling is fire-and-forget — callers don't await the sync. The
 *  tree mutation must complete (parent field written, tree.applyChange
 *  fired) BEFORE scheduling, so the queue sees the post-mutation
 *  state when it drains.
 */
export class FrontmatterSyncQueue {
  private pending = new Set<StashpadId>();
  private timer: number | null = null;
  /** Listeners notified whenever the pending set changes size — used
   *  by the view to surface a "frontmatter updating..." notice while
   *  there's pending work, and hide it on drain. */
  private activityListeners = new Set<(pending: number) => void>();

  onActivity(cb: (pending: number) => void): () => void {
    this.activityListeners.add(cb);
    return () => this.activityListeners.delete(cb);
  }

  private emitActivity(): void {
    const n = this.pending.size;
    for (const cb of this.activityListeners) {
      try { cb(n); } catch (e) { console.warn("[Stashpad] fmSync activity listener failed", e); }
    }
  }
  /** Milliseconds between writes when the queue is draining. Tuned to
   *  feel "slowly catching up in the background" — fast enough that
   *  the redundant fields are usually up to date within a few seconds
   *  of a multi-move, slow enough not to compete with the user's
   *  active work. */
  private static readonly PACING_MS = 100;

  /** 0.160.0: paths we just wrote frontmatter to (parentLink/children), with the
   *  timestamp of the write. The `vault.modify` event our write triggers arrives
   *  shortly after; the view consults `wasRecentSelfWrite` in its modify handler
   *  so it can skip the render-cache evict + re-read (the body is provably
   *  unchanged — we only touched frontmatter). One-shot per write. */
  private recentSelfWrites = new Map<string, number>();
  /** How long after our frontmatter write the resulting `modify` event may take
   *  to arrive. Generous for a slow network share (the write itself can be ~600ms
   *  and the echo can lag). Kept tight enough that an unrelated later edit isn't
   *  swept up (and it's one-shot besides). */
  private static readonly SELF_WRITE_GRACE_MS = 2500;

  /** True (once) if `path` had a frontmatter-only self-write within the grace
   *  window. Consumes the flag so only the FIRST modify after our write is
   *  treated as ours — a later genuine body edit is handled normally. */
  wasRecentSelfWrite(path: string): boolean {
    const t = this.recentSelfWrites.get(path);
    if (t == null) return false;
    this.recentSelfWrites.delete(path); // one-shot
    return Date.now() - t < FrontmatterSyncQueue.SELF_WRITE_GRACE_MS;
  }

  /** 0.523.9: same test as `wasRecentSelfWrite` but does NOT consume the flag.
   *  The view's processOwnFrontMatter uses it to skip its own log-only marker
   *  when this one will take the next modify event (see that helper). */
  hasRecentSelfWrite(path: string): boolean {
    const t = this.recentSelfWrites.get(path);
    return t != null && Date.now() - t < FrontmatterSyncQueue.SELF_WRITE_GRACE_MS;
  }

  constructor(
    private app: App,
    private getTree: () => TreeIndex,
  ) {}

  /** Enqueue a single note id for sync. ROOT is allowed — the home
   *  note's children list (= all top-level notes) is worth keeping
   *  in sync so recovery from the home note works too. The queue's
   *  computeParentLink will simply emit null for ROOT. */
  schedule(id: StashpadId): void {
    if (!id) return;
    // 0.83.1: the recovery-link sync is pure overhead on slow/network
    // drives (each parentLink/children write is a full round-trip, and a
    // move enqueues several). When the user turns it off, skip entirely —
    // the canonical id/parent is unaffected, and Rebootstrap backfills the
    // recovery fields on demand.
    if (!getSettings().writeRecoveryLinks) return;
    const before = this.pending.size;
    this.pending.add(id);
    if (this.pending.size !== before) this.emitActivity();
    this.kick();
  }

  /** Convenience: a parent change affects three notes — the moved
   *  node (parentLink), the old parent (loses a child), and the new
   *  parent (gains a child). Forwards ROOT through so the home note's
   *  children list also gets refreshed. */
  scheduleParentChange(
    movedId: StashpadId,
    oldParent: StashpadId | null,
    newParent: StashpadId,
  ): void {
    this.schedule(movedId);
    if (oldParent) this.schedule(oldParent);
    this.schedule(newParent);
  }

  /** Walk a subtree and enqueue every node in it. Used after clone /
   *  bulk-import operations where every new node needs its links
   *  freshly wired. */
  scheduleSubtree(rootId: StashpadId): void {
    const tree = this.getTree();
    const walk = (id: StashpadId): void => {
      this.schedule(id);
      for (const child of tree.getChildren(id)) walk(child.id);
    };
    walk(rootId);
  }

  /** Called when a note is deleted — enqueues its parent so the
   *  parent's children list is rewritten without the deleted entry.
   *  ROOT is allowed through (home note's children list). */
  scheduleParentOfDeleted(parentId: StashpadId | null): void {
    if (parentId) this.schedule(parentId);
  }

  /** Drain everything pending NOW. Used on view teardown so unflushed
   *  syncs don't get lost when the queue's timer is cleared. */
  async flush(): Promise<void> {
    if (this.timer != null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    while (this.pending.size > 0) {
      // 0.294.0 (perf): same leaves-before-parents order as the paced drain, so
      // a teardown flush writes each parent once with its final state too.
      const next = this.pickNext();
      if (next === undefined) break;
      this.pending.delete(next);
      this.emitActivity();
      await this.syncOne(next);
    }
  }

  /** Number of ids currently waiting to be synced. Cheap; callers
   *  use it for whatever observability they want. The view used to
   *  drive a "backfilling…" notice off this; per user feedback that
   *  was too chatty and now lives only as a failure-mode toast (see
   *  `onError`). */
  pendingCount(): number {
    return this.pending.size;
  }

  /** Listeners notified when a sync write actually fails (path is
   *  the affected file, error is the thrown error). Successful writes
   *  stay silent — the user shouldn't see a toast for routine work,
   *  only when something demands their attention. */
  private errorListeners = new Set<(path: string, error: Error) => void>();

  onError(cb: (path: string, error: Error) => void): () => void {
    this.errorListeners.add(cb);
    return () => this.errorListeners.delete(cb);
  }

  private emitError(path: string, error: Error): void {
    for (const cb of this.errorListeners) {
      try { cb(path, error); } catch (e) { console.warn("[Stashpad] fmSync error listener failed", e); }
    }
  }

  /** Discard everything pending. Used when switching folders — the new
   *  folder has its own tree and stale ids would write garbage. */
  reset(): void {
    if (this.timer != null) {
      window.clearTimeout(this.timer);
      this.timer = null;
    }
    this.pending.clear();
  }

  /** 0.294.0 (perf): choose which pending id to drain next, preferring one
   *  that is NOT the parent of another still-pending id.
   *
   *  The pending SET already collapses N creates under the same parent into a
   *  single entry for that parent — but insertion order drained it FIRST (the
   *  parent is enqueued alongside the very first child), so a burst that keeps
   *  arriving after the 100ms tick re-enqueued and rewrote the parent again and
   *  again. In a flat folder the parent is ROOT and its `children` array is one
   *  entry per note, so each of those rewrites is an O(N) YAML write that fires
   *  `modify` + metadataCache events on the home note.
   *
   *  Draining leaves first lets the parent settle to the END of the burst, so
   *  it is written once, with the final state. Correctness is unaffected:
   *  `syncOne` re-derives everything from the TREE at drain time, never from
   *  the arguments captured when the id was scheduled — so a note created and
   *  then deleted inside the window is simply absent from the parent's list.
   *
   *  Deliberate trade-off: under a NEVER-ending stream of creates the parent's
   *  write is deferred until the stream pauses. That is acceptable here — these
   *  fields are the recovery sidecar, explicitly non-correctness-critical and
   *  deferrable (see the class doc) — and `flush()` drains everything on
   *  teardown regardless. */
  private pickNext(): StashpadId | undefined {
    const first = this.pending.values().next().value as StashpadId | undefined;
    if (first === undefined || this.pending.size === 1) return first;
    const tree = this.getTree();
    const deferred = new Set<StashpadId>();
    for (const id of this.pending) {
      const parent = tree.get(id)?.parent ?? ROOT_ID;
      // The home note is its own parent by id — it must not defer itself, or a
      // pending set of {ROOT} alone would fall through to the `first` fallback
      // on every tick (harmless, but the intent is clearer stated).
      if (parent === id) continue;
      if (this.pending.has(parent)) deferred.add(parent);
    }
    for (const id of this.pending) if (!deferred.has(id)) return id;
    // Everything is somebody's parent (a pending chain covering the whole
    // path to ROOT). Fall back to insertion order so the queue always makes
    // progress rather than spinning.
    return first;
  }

  private kick(): void {
    if (this.timer != null || this.pending.size === 0) return;
    this.timer = window.setTimeout(() => this.tick(), FrontmatterSyncQueue.PACING_MS);
  }

  private async tick(): Promise<void> {
    this.timer = null;
    const next = this.pickNext();
    if (next === undefined) return;
    this.pending.delete(next);
    this.emitActivity();
    try { await this.syncOne(next); } catch (e) {
      console.warn("[Stashpad] frontmatter sync tick failed", e);
    }
    // Schedule the next drain only if there's more to do. Pacing-by-
    // setTimeout naturally spreads the work across the event loop.
    if (this.pending.size > 0) this.kick();
  }

  /** Cheap predicate: does this id's frontmatter currently differ from
   *  the computed parentLink + children? Reads cached metadata only —
   *  no file IO. Used both as the skip-if-equal guard inside syncOne
   *  AND by backfill to pre-filter the schedule batch so the notice
   *  count reflects real work, not false positives. */
  wouldWrite(id: StashpadId): boolean {
    const tree = this.getTree();
    const node = tree.get(id);
    if (!node || !node.file) return false;
    return this.differsFromDisk(
      node,
      this.computeParentLink(node),
      this.computeChildrenLinks(node),
    );
  }

  /** 0.523.2: open-time heal check for a TOP-LEVEL note. True only when the
   *  note sits directly in `folder` and HAS a `parentLink` that resolves to
   *  something other than this folder's Home. Narrower than `wouldWrite` on
   *  purpose, so a healthy folder sees zero writes on open:
   *  - a missing `parentLink` is left to Rebootstrap (a folder used with
   *    recovery links off, or imported, would otherwise be rewritten in full);
   *  - `children` order drift is ignored;
   *  - a link spelled differently that still resolves to the Home (Obsidian
   *    rewrites it to the shortest form when the Home is renamed) is not wrong;
   *  - an orphan (parent id missing) keeps its link, its only breadcrumb;
   *    `computeParentLink` would return null and delete it;
   *  - the note must be top-level ON DISK too (`parent` empty, `__root__` or
   *    itself). TreeIndex.rebuild pins one member of a multi-note parent cycle
   *    to the top, and which member depends on file order, so two devices
   *    would each rewrite their own pick on every open;
   *  - a note in a subfolder is skipped: a nested Stashpad links its own
   *    top-level notes to ITS Home, so both views would flip it on every open;
   *  - a link to a second `__root__` note directly in this folder (a sync
   *    conflict copy, or the duplicate Home described for 0.521.0) counts as
   *    this folder's Home. Devices can disagree on which of the two the tree
   *    picks, and calling that wrong would rewrite every top-level note on
   *    each open.
   *  Parses the link the way the pinned-note "Go to parent" reader does
   *  (`resolvePinnedParent` in folder-panel-view.ts), so "wrong" here means
   *  that action opens the wrong note. Reads cached metadata only — no IO. */
  staleTopLevelParentLink(id: StashpadId, folder: string): boolean {
    const tree = this.getTree();
    const node = tree.get(id);
    const home = tree.getRoot().file;
    if (!node?.file || !home || node.id === ROOT_ID) return false;
    if (node.parent && node.parent !== ROOT_ID) return false;
    if (!isDirectlyInFolder(node.file.path, folder)) return false;
    const fm = this.app.metadataCache.getFileCache(node.file)?.frontmatter;
    const diskParent: unknown = fm?.parent;
    const topOnDisk = diskParent == null || diskParent === "" || diskParent === ROOT_ID || diskParent === node.id;
    if (!topOnDisk) return false;
    const raw: unknown = fm?.[PARENT_LINK_FIELD];
    if (typeof raw !== "string" || !raw) return false;
    if (raw === wikilinkFor(home.path)) return false;
    const target = raw.replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0].split("#")[0].trim();
    const dest = this.app.metadataCache.getFirstLinkpathDest(target, node.file.path);
    if (dest === home) return false;
    if (dest && isDirectlyInFolder(dest.path, folder)
      && this.app.metadataCache.getFileCache(dest)?.frontmatter?.id === ROOT_ID) return false;
    return true;
  }

  /** 0.294.0 (perf): the comparison half of `wouldWrite`, taking the
   *  already-computed links. `syncOne` used to call `wouldWrite` (which
   *  computed parentLink + children) and then compute BOTH again for the
   *  write itself — so `computeChildrenLinks` ran twice per sync, and in a
   *  flat folder that is an O(children) walk + wikilink build over every
   *  sibling. Now the links are computed once and threaded through here.
   *  Reads cached metadata only — no file IO. */
  private differsFromDisk(
    node: TreeNode,
    parentLink: string | null,
    childrenLinks: string[],
  ): boolean {
    if (!node.file) return false;
    const currentFm = this.app.metadataCache.getFileCache(node.file)?.frontmatter;
    const currentParent = (currentFm && typeof currentFm[PARENT_LINK_FIELD] === "string")
      ? currentFm[PARENT_LINK_FIELD] : null;
    const currentChildrenRaw = currentFm?.[CHILDREN_FIELD];
    const currentChildren = Array.isArray(currentChildrenRaw)
      ? currentChildrenRaw.filter((x: unknown): x is string => typeof x === "string")
      : [];
    if ((currentParent ?? null) !== (parentLink ?? null)) return true;
    if (currentChildren.length !== childrenLinks.length) return true;
    for (let i = 0; i < currentChildren.length; i++) {
      if (currentChildren[i] !== childrenLinks[i]) return true;
    }
    return false;
  }

  private async syncOne(id: StashpadId): Promise<void> {
    const tree = this.getTree();
    const node = tree.get(id);
    if (!node || !node.file) return;
    // 0.620.1: the recovery links are plain wikilinks to note titles.
    if (inSecureFolder(node.file.path)) return;
    // 0.294.0 (perf): compute the links ONCE and reuse them for both the
    // skip-if-equal check and the write (was: wouldWrite computed them, then
    // syncOne computed them again).
    const parentLink = this.computeParentLink(node);
    const childrenLinks = this.computeChildrenLinks(node);
    // Skip-if-equal: a write that wouldn't change anything would still
    // cascade through metadata events + view rerenders ("composer
    // flashing"). Reads cached frontmatter, no disk IO.
    if (!this.differsFromDisk(node, parentLink, childrenLinks)) return;
    try {
      // 0.160.0: mark this as our own frontmatter-only write so the view's modify
      // handler can skip the render-cache evict/re-read it would otherwise trigger
      // (the body is unchanged). Marked right before the write so the timestamp is
      // as close as possible to the resulting modify event.
      this.recentSelfWrites.set(node.file.path, Date.now());
      await perf.timeAsync("write.fmSync", () => this.app.fileManager.processFrontMatter(node.file!, (fm) => {
        if (parentLink) fm[PARENT_LINK_FIELD] = parentLink;
        else delete fm[PARENT_LINK_FIELD];
        if (childrenLinks.length > 0) fm[CHILDREN_FIELD] = childrenLinks;
        else delete fm[CHILDREN_FIELD];
      }));
    } catch (e) {
      console.warn("[Stashpad] frontmatter sync failed", node.file?.path, e);
      // Surface to subscribers (the view turns this into a persistent
      // error toast — see installFmSyncActivityNotice).
      this.emitError(node.file.path, e as Error);
    }
  }

  private computeParentLink(node: TreeNode): string | null {
    // The home note has no parent — leave the field absent so it
    // doesn't render a stale link to itself or a deleted ancestor.
    if (node.id === ROOT_ID) return null;
    const tree = this.getTree();
    // Top-level notes (parent === ROOT_ID) get a link to the home note
    // so even the top tier points somewhere clickable for recovery.
    if (!node.parent || node.parent === ROOT_ID) {
      const root = tree.getRoot();
      if (root && root.id !== node.id && root.file) return wikilinkFor(root.file.path);
      return null;
    }
    const parent = tree.get(node.parent);
    if (!parent?.file) return null;
    return wikilinkFor(parent.file.path);
  }

  private computeChildrenLinks(node: TreeNode): string[] {
    const tree = this.getTree();
    return tree.getChildren(node.id)
      // Must match rebootstrapFolderFrontmatter's exclusion exactly: the home
      // note is its own parent by id, and if one writer emits the self-link
      // while the other strips it, every move rewrites the home note forever.
      .filter((c) => !!c.file && c.id !== node.id)
      .map((c) => wikilinkFor(c.file!.path));
  }
}

/** Standalone (no TreeIndex required) backfill of the redundant
 *  parentLink + children fields for every Stashpad note in a folder.
 *  Used by the "Rebootstrap" button in settings, which runs at the
 *  plugin level — no guarantee any Stashpad view is open for the
 *  folder we're touching.
 *
 *  Builds an in-memory id→file map from the metadata cache once,
 *  then iterates: compute desired fields, compare against current
 *  via skip-if-equal, write only when different. 50ms pacing between
 *  writes mirrors the queue's per-tick cost so a large vault doesn't
 *  hammer the FS in a single burst.
 *
 *  Returns `{ checked, written }` so the caller can surface a
 *  meaningful "N notes updated" message to the user. */
export async function rebootstrapFolderFrontmatter(
  app: App,
  folder: string,
  opts?: { onlyIds?: ReadonlySet<string>; writeAliases?: boolean; skip?: (f: TFile) => boolean },
): Promise<{ checked: number; written: number; quoted: number; unsafeIds: number }> {
  type Entry = { file: TFile; id: string; parent: string; created: string };

  // 1. Index every Stashpad note in the folder by id, and build a
  //    parent→[children ids] adjacency list.
  const folderPrefix = folder.endsWith("/") ? folder : folder + "/";
  const byId = new Map<string, Entry>();
  const childrenByParent = new Map<string, string[]>();
  for (const f of app.vault.getMarkdownFiles()) {
    if (f.path !== folder && !f.path.startsWith(folderPrefix)) continue;
    const fm = app.metadataCache.getFileCache(f)?.frontmatter;
    // 0.527.0: readId. A bare all-digit id (YAML number) used to be skipped
    // here entirely, so its parentLink/children were never backfilled.
    const id = readId(fm?.id);
    if (!id) continue;
    // 0.521.0: only the folder's own Home is ROOT here. A `__root__` note in a
    // subfolder is a nested Stashpad's Home. byId kept whichever `__root__`
    // came last in getMarkdownFiles order, so the answer depended on file
    // order and could disagree with the open view. That folder's own backfill
    // looks after it.
    if (id === ROOT_ID && !isDirectlyInFolder(f.path, folder)) continue;
    const parent = readId(fm?.parent) ?? ROOT_ID;
    const created = typeof fm?.created === "string" ? fm.created : "";
    byId.set(id, { file: f, id, parent, created });
    const arr = childrenByParent.get(parent) ?? [];
    arr.push(id);
    childrenByParent.set(parent, arr);
  }

  const linkForEntry = (entry: Entry): string => wikilinkFor(entry.file.path);
  const computeParent = (entry: Entry): string | null => {
    if (entry.id === ROOT_ID) return null;
    // Top-level notes point at the home note.
    if (entry.parent === ROOT_ID || !entry.parent) {
      const home = byId.get(ROOT_ID);
      return home ? linkForEntry(home) : null;
    }
    const p = byId.get(entry.parent);
    return p ? linkForEntry(p) : null;
  };
  const computeChildren = (entry: Entry): string[] => {
    const childIds = childrenByParent.get(entry.id) ?? [];
    const kids: Entry[] = [];
    for (const cid of childIds) {
      // The home note's own `parent` is ROOT_ID, which is also its id — so a
      // naive adjacency lookup makes it its own child and writes a recovery
      // link pointing back at the note you're already reading.
      if (cid === entry.id) continue;
      const e = byId.get(cid);
      if (e) kids.push(e);
    }
    // 0.272.5: sort deterministically. The order came from getMarkdownFiles(),
    // which is filesystem order and DIFFERS BETWEEN DEVICES — so each device
    // wrote the same children list in a different order, skip-if-equal failed,
    // and the two re-wrote each other's copies forever. That is the "keeps
    // doing a large sync even though it says fully synced" churn: not new notes,
    // just this field flip-flopping. A stable sort makes every device produce
    // byte-identical output, so the write happens once and then stops.
    // 0.523.4: sort by created, then id, NOT alphabetically. The open view's
    // FrontmatterSyncQueue writes TreeIndex order, and alphabetical made the
    // two writers rewrite each other's lists on every Rebootstrap → open.
    // Keep in step with TreeIndex.rebuild's default comparator (tree-index.ts).
    kids.sort((a, b) => a.created.localeCompare(b.created) || a.id.localeCompare(b.id));
    return kids.map(linkForEntry);
  };
  // 0.523.4: compare children as a set of members, not a sequence. The view
  // owns the order (manual drag order, sort modes, list pins), which this
  // standalone pass cannot see. Rewriting a list whose members were already
  // right only changed its order, and the view's next open changed it back.
  const sameMembers = (a: string[], b: string[]): boolean => {
    if (a.length !== b.length) return false;
    const sa = [...a].sort();
    const sb = [...b].sort();
    return sa.every((v, i) => v === sb[i]);
  };

  // 2. Iterate, skip-if-equal, write with 50ms pacing on actual writes.
  let checked = 0;
  let written = 0;
  let quoted = 0;
  let unsafeIds = 0;
  for (const entry of byId.values()) {
    // 0.620.1: nothing plain is written in a secure folder (its Home note
    // would get recovery links naming its notes).
    if (inSecureFolder(entry.file.path)) continue;
    // Targeted mode: the whole folder is still INDEXED (children lists
    // and parent links can only be computed from the complete adjacency
    // map, and that's metadata-cache only — no file IO), but only the
    // ids the caller named are candidates for a write. A cross-folder
    // move dirties a handful of notes; rewriting the folder is what made
    // one move look like a whole-folder re-upload to Obsidian Sync.
    if (opts?.onlyIds && !opts.onlyIds.has(entry.id)) continue;
    // 0.604.0: a note Rebootstrap must leave alone is still indexed above, so
    // its parent's children list stays complete. It just isn't written to.
    if (opts?.skip?.(entry.file)) continue;
    checked += 1;
    // 0.527.0: quote a bare all-digit `id:` / `parent:` (value unchanged; see
    // numeric-id-quote.ts). A cache-only check, so ordinary notes cost no IO.
    const q = await quoteNumericIdsInFile(app, entry.file);
    if (q === "quoted") quoted += 1;
    else if (q === "unsafe") unsafeIds += 1;
    const desiredParent = computeParent(entry);
    const desiredChildren = computeChildren(entry);
    const fm = app.metadataCache.getFileCache(entry.file)?.frontmatter;
    const currentParent = (fm && typeof fm[PARENT_LINK_FIELD] === "string")
      ? fm[PARENT_LINK_FIELD] : null;
    const currentChildrenRaw = fm?.[CHILDREN_FIELD];
    const currentChildren = Array.isArray(currentChildrenRaw)
      ? currentChildrenRaw.filter((x: unknown): x is string => typeof x === "string")
      : [];
    const parentEqual = (currentParent ?? null) === (desiredParent ?? null);
    const childrenEqual = sameMembers(currentChildren, desiredChildren);
    // Same members: keep the order already on disk, even when this note is
    // written for its parentLink or alias.
    const childrenOut = childrenEqual ? currentChildren : desiredChildren;
    // 0.271.7: rebootstrap also backfills the readable alias when asked. Compute
    // the title (async file read) BEFORE the sync processFrontMatter callback,
    // and decide whether it is missing so a note that only needs an alias is not
    // skipped by the parent/children equality check. Append-only.
    let aliasToAdd: string | null = null;
    if (opts?.writeAliases) {
      const title = await deriveCleanTitle(app, entry.file);
      if (title) {
        const cur = fm?.aliases;
        const list: string[] = Array.isArray(cur)
          ? cur.filter((x: unknown): x is string => typeof x === "string")
          : (typeof cur === "string" && (cur as string).trim() ? [cur as string] : []);
        const listable = cur === undefined || Array.isArray(cur) || typeof cur === "string";
        if (listable && !list.some((a) => a === title)) aliasToAdd = title;
      }
    }
    if (parentEqual && childrenEqual && aliasToAdd === null) continue;
    try {
      await app.fileManager.processFrontMatter(entry.file, (m) => {
        if (desiredParent) m[PARENT_LINK_FIELD] = desiredParent;
        else delete m[PARENT_LINK_FIELD];
        if (childrenOut.length > 0) m[CHILDREN_FIELD] = childrenOut;
        else delete m[CHILDREN_FIELD];
        if (aliasToAdd !== null) {
          const cur = m.aliases;
          const list: string[] = Array.isArray(cur)
            ? cur.filter((x: unknown): x is string => typeof x === "string")
            : (typeof cur === "string" && cur.trim() ? [cur] : []);
          if (!list.some((a) => a === aliasToAdd)) { list.push(aliasToAdd); m.aliases = list; }
        }
      });
      written += 1;
      // Spread writes so a 1000-note vault doesn't stall the FS in
      // one burst. 50ms is half the in-view queue's pacing — the
      // rebootstrap button is an explicit action, slightly more
      // urgent than the background queue.
      await new Promise((resolve) => window.setTimeout(resolve, 50));
    } catch (e) {
      console.warn("[Stashpad] rebootstrap fm sync failed", entry.file.path, e);
    }
  }
  return { checked, written, quoted, unsafeIds };
}

function wikilinkFor(path: string): string {
  // Strip .md so the link target matches Obsidian's resolver expectations
  // (it handles both "Folder/Note" and "Folder/Note.md", but the
  // extension-less form is the idiomatic wikilink shape and matches
  // how Stashpad already writes author links).
  const noExt = path.replace(/\.md$/i, "");
  return `[[${noExt}]]`;
}
