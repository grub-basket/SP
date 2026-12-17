import { isConflictCopy } from "./conflict-copy";
import { TFile, TFolder, normalizePath, type App } from "obsidian";
import { readId } from "./id-service";
import { ROOT_ID, isReservedSubfolderName, isInReservedSubfolder, type StashpadId, type TreeNode } from "./types";
import { buildSecureTree, type SecureTreeEntry } from "./secure-tree";

/** Walk a Stashpad folder's TFolder subtree and return every .md file under
 *  it. Iterative DFS rather than recursive to avoid a deep-recursion blow-up
 *  if someone makes a pathological folder structure. Returns [] when the
 *  folder doesn't exist yet (first run, or the user just renamed the
 *  folder root). */
// 0.291.0 (perf): exported so the view's tree reconcile can count on-disk notes
// with EXACTLY the enumeration the tree itself uses (same folder scope, same
// reserved-subfolder exclusion) instead of walking the whole vault.
export function collectMarkdown(app: App, folderPath: string): TFile[] {
  const root = app.vault.getAbstractFileByPath(folderPath);
  if (!(root instanceof TFolder)) return [];
  const out: TFile[] = [];
  const stack: TFolder[] = [root];
  while (stack.length) {
    const f = stack.pop()!;
    for (const child of f.children) {
      if (child instanceof TFile) {
        if (child.extension === "md") out.push(child);
      } else if (child instanceof TFolder) {
        // 0.79.12: never descend into reserved Stashpad subfolders
        // (_archive / _attachments / _authors / … and, 0.136.0, the per-folder
        // archive/ + trash/) — their files aren't the folder's live notes, and
        // an archived note carrying a Stashpad id would otherwise surface as a
        // phantom duplicate. (`child` is always in subfolder position here.)
        if (!isReservedSubfolderName(child.name)) stack.push(child);
      }
    }
  }
  return out;
}

/** 0.521.0: true when `path` sits DIRECTLY in `folder`, not in a subfolder.
 *  A folder's Home is the `id: __root__` note at exactly this depth. A
 *  subfolder can be a Stashpad of its own with its own `__root__` Home
 *  (Sub/Home-Sub.md), and the old prefix matches let that nested Home stand in
 *  for the outer folder's: collectMarkdown lists a folder's own files before
 *  its subfolders', and the last `__root__` seen won. The recovery-link queue
 *  then wrote the outer folder's children list into the nested Home. The
 *  folder pickers and rebootstrap-all already find a Home this way
 *  (`f.parent.path === folder`). `folder` goes through normalizePath so a
 *  trailing slash or doubled separator in a folder setting still matches the
 *  note's real parent path (getAbstractFileByPath itself is a raw file-map
 *  lookup and does not normalise). Callers run
 *  this once per `__root__` note, not once per file. */
export function isDirectlyInFolder(path: string, folder: string): boolean {
  let dir = normalizePath(folder);
  if (dir === "/") dir = "";   // vault root: its files have no "/" in their path
  const slash = path.lastIndexOf("/");
  return (slash < 0 ? "" : path.slice(0, slash)) === dir;
}

export class TreeIndex {
  private nodes = new Map<StashpadId, TreeNode>();
  private byPath = new Map<string, StashpadId>();
  private listeners = new Set<() => void>();
  private currentFolder: string | undefined;
  /** Optional override for sibling order. Returns the explicit order array
   *  for a parent (empty if none); ids not in the array sort by created time. */
  private orderProvider: ((parentId: StashpadId) => string[]) | null = null;
  /** Synthetic-node carry-forward: nodes inserted via insertSynthetic() that haven't
   *  yet been claimed by metadataCache. Persisted across rebuilds until cache catches up. */
  private synthetic = new Map<string /* path */, TreeNode>();
  /** Coalesce timer for the metadata-cache hook so a burst of events triggers one rebuild. */
  private coalesceTimer: number | null = null;

  /** 0.663.1 (L20): notes can arrive before their parent (a folder syncing in).
   *  They wait under the Home, and one rebuild() per burst puts them in place;
   *  it used to be one per note. `missingParents`: ids notes are waiting for
   *  (one too many only costs a rebuild). */
  private rebuildOwed = false;
  private missingParents = new Set<StashpadId>();
  /** Do the rebuild now if one is owed: for a reader that can't wait for the
   *  coalesced update. */
  settle(): void { if (this.rebuildOwed) this.rebuild(); }

  setOrderProvider(fn: ((parentId: StashpadId) => string[]) | null): void {
    this.orderProvider = fn;
  }

  /** 0.620.3: set while the view shows an open secure folder. The notes then
   *  come from the session's sealed headers (src/secure-tree.ts), not from
   *  files: only ROOT (the folder's plain Home note) is a file, nothing is in
   *  `byPath` but the Home, the order sidecar is never asked, and the
   *  metadata-cache hook ignores every other file (a plain note dropped into
   *  the folder never becomes a row). Null switches back; call rebuild()
   *  after either. */
  private secureSource: (() => SecureTreeEntry[]) | null = null;
  /** 0.620.4: the folder the secure source belongs to. A rebuild for any
   *  other folder drops the source first, so a tab that moves on can never
   *  show the secure folder's notes under another folder. */
  private secureFolder: string | null = null;
  setSecureSource(fn: (() => SecureTreeEntry[]) | null, folder: string | null = null): void {
    this.secureSource = fn;
    this.secureFolder = fn ? folder : null;
  }
  get isSecure(): boolean { return this.secureSource !== null; }

  private rebuildSecure(folder: string | undefined, source: () => SecureTreeEntry[]): void {
    this.nodes = new Map();
    this.byPath = new Map();
    this.synthetic.clear();
    const root: TreeNode = { id: ROOT_ID, parent: null, children: [], file: null, created: "" };
    this.nodes.set(ROOT_ID, root);
    if (folder) {
      const tf = this.app.vault.getAbstractFileByPath(folder);
      if (tf instanceof TFolder) {
        // One Home: the first `__root__` note by path, so a sync conflict copy
        // of it can't take over (and the pick is the same on every device).
        const homes = tf.children
          .filter((c): c is TFile => c instanceof TFile && c.extension === "md"
            && readId(this.app.metadataCache.getFileCache(c)?.frontmatter?.id) === ROOT_ID)
          .sort((a, b) => a.path.localeCompare(b.path));
        const c = homes[0];
        if (c) {
          root.file = c;
          root.created = (this.app.metadataCache.getFileCache(c)?.frontmatter?.created as string) ?? "";
          this.byPath.set(c.path, ROOT_ID);
        }
      }
    }
    for (const n of buildSecureTree(source()).values()) {
      if (n.id === ROOT_ID) { root.children = [...n.children]; continue; }
      this.nodes.set(n.id, { id: n.id, parent: n.parent, children: [...n.children], file: null, created: n.created, secure: true });
    }
    this.emit();
  }

  constructor(private app: App) {
    this.nodes.set(ROOT_ID, {
      id: ROOT_ID, parent: null, children: [], file: null, created: "",
    });
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  rebuild(folderPath?: string): void {
    if (folderPath !== undefined) this.currentFolder = folderPath;
    const folder = this.currentFolder;
    this.rebuildOwed = false;
    this.missingParents.clear();
    if (this.secureSource && this.secureFolder !== null && folder !== this.secureFolder) {
      this.secureSource = null;                         // 0.620.4: the tab moved to another folder
      this.secureFolder = null;
    }
    if (this.secureSource) { this.rebuildSecure(folder, this.secureSource); return; }   // 0.620.3

    // Snapshot the previous byPath/nodes so we can carry forward nodes whose
    // frontmatter hasn't been parsed yet (synthetic insertions, slow network drives).
    const prevByPath = this.byPath;
    const prevNodes = this.nodes;

    this.nodes = new Map();
    this.byPath = new Map();
    this.nodes.set(ROOT_ID, { id: ROOT_ID, parent: null, children: [], file: null, created: "" });

    // Folder-scoped enumeration: walk only the Stashpad folder's TFolder
    // subtree instead of `vault.getMarkdownFiles()` (which returns every
    // markdown file in the vault and then string-prefix-filters). In a
    // large vault with a small Stashpad this is a dramatic O(n_vault) →
    // O(n_folder) reduction.
    //
    // We still allow a `!folder` mode (currentFolder never set) for safety;
    // it falls back to the original vault-wide enumeration so the index
    // works during the brief window before the view's bootstrap finishes.
    const files: TFile[] = folder ? collectMarkdown(this.app, folder) : this.app.vault.getMarkdownFiles();

    for (const f of files) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      // 0.527.0: ids and parents are TEXT in the index. An unquoted all-digit
      // `id: 42` arrives from YAML as the number 42; readId turns it into "42",
      // so it matches the quoted form, row.dataset.id and the order sidecar.
      const id = readId(fm?.id) ?? undefined;

      // Carry-forward path: the file exists in the vault, but metadataCache hasn't
      // parsed it yet (no id). If we previously had a node for this path (synthetic
      // insert from createNoteUnder, or the previous rebuild), keep using it.
      if (!id) {
        const carriedId = prevByPath.get(f.path);
        const carried = carriedId ? prevNodes.get(carriedId) : undefined;
        const synthetic = this.synthetic.get(f.path);
        const node = carried ?? synthetic;
        if (node) {
          this.byPath.set(f.path, node.id);
          if (this.keepsShown(node.id, f, prevNodes)) continue;
          this.nodes.set(node.id, { ...node, children: [], file: f });
        }
        continue;
      }
      // Once the cache has the id, the synthetic mapping is no longer needed.
      this.synthetic.delete(f.path);

      if (id === ROOT_ID) {
        // 0.521.0: only the folder's OWN Home can be the root. A `__root__`
        // note deeper down is a nested Stashpad's Home; it always came after
        // ours in `files`, so it replaced this root. It is not an ordinary
        // note here either, so leave it out of the index.
        if (folder && !isDirectlyInFolder(f.path, folder)) continue;
        this.byPath.set(f.path, ROOT_ID);
        if (this.keepsShown(ROOT_ID, f, prevNodes)) continue;
        const root = this.nodes.get(ROOT_ID)!;
        root.file = f;
        root.created = (fm?.created as string) ?? "";
        continue;
      }
      this.byPath.set(f.path, id);
      if (this.keepsShown(id, f, prevNodes)) continue;
      let parent = readId(fm?.parent);
      // 0.77.11 (robustness): a note declaring itself as its own parent
      // (a 1-node cycle, e.g. from a hand-edited/synced frontmatter on a
      // shared drive) would hang every parent-chain walk. Pin it to ROOT.
      if (parent === id) parent = null;
      this.nodes.set(id, {
        id,
        parent: parent ?? ROOT_ID,
        children: [],
        file: f,
        created: (fm?.created as string) ?? "",
      });
    }

    // 0.140.3 (review): break MULTI-node parent cycles (A.parent=B, B.parent=A —
    // e.g. two devices moving notes in opposite directions before sync merges).
    // A cycle member reaches neither ROOT nor a live ancestor, so its whole
    // subtree would silently vanish from the UI and any recursive child-walk
    // would loop forever. Walk each node's parent chain; on a revisit, reparent
    // that node to ROOT so the tree stays acyclic + visible.
    // 0.620.3: only a node whose chain comes back to ITSELF is reparented; a
    // node that merely leads into a cycle (T → A → B → A) keeps its parent
    // (the cycle is broken when one of its members is walked). Before, the
    // walker that first revisited ANY node was moved, so a note under a cycle
    // lost its real parent depending on file order (blind review, 0.620.3).
    for (const node of this.nodes.values()) {
      if (node.id === ROOT_ID) continue;
      const seen = new Set<string>([node.id]);
      let p = node.parent ?? ROOT_ID;
      while (p !== ROOT_ID && this.nodes.has(p)) {
        if (p === node.id) { node.parent = ROOT_ID; break; }
        if (seen.has(p)) break;
        seen.add(p);
        p = this.nodes.get(p)!.parent ?? ROOT_ID;
      }
    }

    for (const node of this.nodes.values()) {
      if (node.id === ROOT_ID) continue;
      const parentId = node.parent ?? ROOT_ID;
      const parent = this.nodes.get(parentId) ?? this.nodes.get(ROOT_ID)!;
      if (!this.nodes.has(parentId)) this.missingParents.add(parentId);
      parent.children.push(node.id);
    }

    for (const node of this.nodes.values()) {
      // Default: sort by created (ascending — oldest first).
      node.children.sort((a, b) => {
        const na = this.nodes.get(a)!;
        const nb = this.nodes.get(b)!;
        // 0.209.6: tie-break on id. `created` is millisecond-resolution, so any
        // BULK creation path — import, a multi-note paste, the demo seeder — stamps
        // a whole batch identically and every one of those notes ties. Returning 0
        // is not a crash (Array.sort is stable, so ties keep their input order and
        // the list does not thrash), but that input order comes from the vault's
        // file iteration, which is not content-determined: the same folder can
        // order tied notes differently on another device or after a re-index, and
        // manual reordering then starts from a different baseline. Ids are unique
        // and identical everywhere, so this makes sibling order deterministic.
        // 0.526.5: String() both sides. YAML parses an unquoted all-digit id
        // (`id: 1234567`) or `created` as a NUMBER; `a.localeCompare` then threw
        // on a tie, rebuild() aborted and the whole folder rendered blank. For
        // string values String() is a no-op, so existing order is unchanged.
        return String(na.created || "").localeCompare(String(nb.created || "")) || String(a).localeCompare(String(b));
      });
      // If an explicit order is provided for this parent, apply it: ids in the
      // order array come first (in the array's order); ids not in it stay where
      // they were (which is created-asc from the sort above).
      if (this.orderProvider) {
        const explicit = this.orderProvider(node.id);
        if (explicit.length > 0) {
          const positions = new Map<string, number>();
          explicit.forEach((id, i) => positions.set(id, i));
          node.children.sort((a, b) => {
            const pa = positions.has(a) ? positions.get(a)! : Infinity;
            const pb = positions.has(b) ? positions.get(b)! : Infinity;
            if (pa === pb) return 0;
            return pa - pb;
          });
        }
      }
    }

    this.emit();
  }

  // --- two files, one id (0.659.6, review lows L43 + L16) ---
  //
  // A sync conflict copy or a duplicated file carries the id of the note it was
  // copied from. The index has one node per id, so only one of them can be
  // shown; edits, moves and link updates all go to that node's file. Which one
  // used to be decided by the last event: typing in one copy and then a sync
  // touching the other sent the next change to the wrong file. Now the file
  // shown stays shown while it has the id, and the others are only known by
  // path. A conflict copy never stands in for a file that isn't one.

  /** Does `file` still have `id`, as far as can be told? One the metadata cache
   *  hasn't parsed yet does, if the index says so. */
  private stillHas(file: TFile, id: StashpadId): boolean {
    if (this.byPath.get(file.path) !== id || this.app.vault.getAbstractFileByPath(file.path) !== file) return false;
    const cache = this.app.metadataCache.getFileCache(file);
    return !cache || readId(cache.frontmatter?.id) === id;
  }

  /** For rebuild(): the node already built for `id` keeps its file, and `f` is
   *  only another file with that id. */
  private keepsShown(id: StashpadId, f: TFile, prevNodes: Map<StashpadId, TreeNode>): boolean {
    const shown = this.nodes.get(id)?.file;
    if (!shown || shown === f) return false;
    const has = this.stillHas(shown, id);
    if (has !== this.stillHas(f, id)) return has;   // a note that lost its id is only carried along
    const copy = isConflictCopy(shown.path);
    if (copy !== isConflictCopy(f.path)) return !copy;
    const before = prevNodes.get(id)?.file;
    if (before === shown || before === f) return before === shown;
    return shown.path.localeCompare(f.path) <= 0;   // the same pick on every device
  }

  /** For a single event: `file` has the id of `node`, whose own file still has
   *  it too, so the node isn't `file`'s to change. */
  private isTwin(node: TreeNode | undefined, file: TFile): boolean {
    if (!node?.file || node.file === file || !this.stillHas(node.file, node.id)) return false;
    return !isConflictCopy(node.file.path) || isConflictCopy(file.path);
  }

  /** Insert a node into the tree without waiting for metadataCache to parse the file.
   *  Used by createNoteUnder so a freshly-written note appears in the list immediately
   *  on slow drives where the metadata cache parse is the bottleneck. */
  insertSynthetic(node: TreeNode): void {
    if (!node.file) return;
    if (this.secureSource) return;   // 0.620.3: no file-backed node in a secure folder's tree
    const path = node.file.path;
    this.synthetic.set(path, node);
    this.nodes.set(node.id, node);
    this.byPath.set(path, node.id);
    const parentId = node.parent ?? ROOT_ID;
    const parent = this.nodes.get(parentId);
    if (parent && !parent.children.includes(node.id)) {
      parent.children.push(node.id);
    }
    this.emit();
  }

  /** 0.282.0: all nodes (incl. ROOT). Cheap in-memory snapshot for e.g. the
   *  composer's duplicate-note search. */
  all(): TreeNode[] {
    return [...this.nodes.values()];
  }

  /** 0.527.0: keys are text, but a caller holding a raw frontmatter value may
   *  pass the number form (`42`). keyOf maps it to "42" so the lookup still hits. */
  private keyOf(id: unknown): StashpadId {
    return (readId(id) ?? id) as StashpadId;
  }

  get(id: StashpadId): TreeNode | undefined {
    return this.nodes.get(this.keyOf(id));
  }

  getRoot(): TreeNode {
    return this.nodes.get(ROOT_ID)!;
  }

  /** 0.206.0: every node in the index (ROOT included). Used by the structure
   *  snapshot, which needs `created` + the file — more than `snapshot()` gives. */
  allNodes(): TreeNode[] {
    return [...this.nodes.values()];
  }

  getChildren(id: StashpadId): TreeNode[] {
    const node = this.nodes.get(this.keyOf(id));
    if (!node) return [];
    return node.children
      .map((cid) => this.nodes.get(cid))
      .filter((n): n is TreeNode => !!n);
  }

  /** 0.76.30: number of nodes backed by an actual file. Compared
   *  against the on-disk Stashpad-note count to detect a tree that
   *  drifted out of sync (mobile cold start / post-sync burst). */
  fileBackedCount(): number {
    let n = 0;
    for (const node of this.nodes.values()) if (node.file) n++;
    return n;
  }

  pathTo(id: StashpadId): TreeNode[] {
    const out: TreeNode[] = [];
    const seen = new Set<StashpadId>();   // cycle guard (see rebuild note)
    let cur = this.nodes.get(this.keyOf(id));
    while (cur && cur.id !== ROOT_ID && !seen.has(cur.id)) {
      seen.add(cur.id);
      out.unshift(cur);
      cur = cur.parent ? this.nodes.get(cur.parent) : undefined;
    }
    return out;
  }

  idForPath(path: string): StashpadId | undefined {
    return this.byPath.get(path);
  }

  snapshot(): Record<string, { parent: string | null; path: string }> {
    const out: Record<string, { parent: string | null; path: string }> = {};
    for (const n of this.nodes.values()) {
      if (n.id === ROOT_ID || !n.file) continue;
      out[n.id] = { parent: n.parent === ROOT_ID ? null : n.parent, path: n.file.path };
    }
    return out;
  }

  /** 0.218.0: `onUpdate` now receives whether anything STRUCTURAL changed —
   *  a note added, removed, reparented or reordered. A frontmatter-only edit
   *  (color, due date, assignees, task state) reports false, which lets the
   *  view repaint those attributes on the existing rows instead of rebuilding
   *  the list. Rebuilding was the historical answer (see the note in onChanged)
   *  and it is what makes the list jump on a color change. */
  hookMetadataCache(onUpdate: (structural: boolean) => void): () => void {
    const pathInFolder = (p: string | null | undefined): boolean => {
      const f = this.currentFolder;
      if (!f) return true; // early startup — accept everything
      if (typeof p !== "string") return false;
      return p === f || p.startsWith(f + "/");
    };

    // Coalesce bursts: a single create can fire create + metadataCache.changed
    // back-to-back, plus multiple processFrontMatter calls during a batch op.
    // 16ms window collapses them into one onUpdate (render) call. Note the
    // tree state itself is mutated synchronously by the apply* methods —
    // only the visual update is debounced.
    let dirty = false;
    // Sticky within one coalesce window: if ANY event in the burst was
    // structural, the whole burst is treated as structural.
    let structural = false;
    const scheduleUpdate = (wasStructural = true): void => {
      dirty = true;
      structural = structural || wasStructural;
      if (this.coalesceTimer != null) return;
      this.coalesceTimer = window.setTimeout(() => {
        this.coalesceTimer = null;
        if (!dirty) return;
        dirty = false;
        const s = structural;
        structural = false;
        if (this.rebuildOwed) this.rebuild();   // emits
        else this.emit();
        onUpdate(s);
      }, 16);
    };

    const onChanged = (file: any): void => {
      if (!(file instanceof TFile)) return;
      if (!pathInFolder(file.path)) return;
      if (file.extension !== "md") return;
      // Patch the tree structure first (parent/created/etc.), then ALWAYS
      // repaint. applyChange returns false for a frontmatter-only edit
      // (color, due date, assignees, task state) because nothing structural
      // moved — but the view reads those live (colorForNode etc.), so it
      // still needs to re-render once the cache reflects the new value.
      // 0.82.12: previously a non-structural change relied on the vault
      // "modify" debounce landing AFTER the metadata reparse — a race that
      // left a just-set color one change behind (and undo unable to clear
      // it). Repainting on the cache event removes the race: render runs
      // exactly when the fresh frontmatter is available. Coalesced (16ms)
      // so bursts collapse to one paint; render writes nothing, so no loop.
      // applyChange returns false for a frontmatter-only edit — nothing moved
      // in the tree. Historically we repainted anyway because the view reads
      // color/task live; the view now repaints those in place instead, so pass
      // the distinction through rather than forcing a rebuild.
      const moved = this.applyChange(file);
      scheduleUpdate(moved);
    };
    const onCreate = (file: any): void => {
      if (!(file instanceof TFile)) return;
      if (!pathInFolder(file.path)) return;
      if (file.extension !== "md") return;
      if (this.applyChange(file)) scheduleUpdate();
    };
    const onDelete = (file: any): void => {
      const path = file?.path;
      if (typeof path !== "string") return;
      if (!pathInFolder(path)) return;
      if (this.applyDelete(path)) scheduleUpdate();
    };
    const onRename = (file: any, oldPath: any): void => {
      if (!(file instanceof TFile)) return;
      const oldP = typeof oldPath === "string" ? oldPath : null;
      if (!pathInFolder(file.path) && !pathInFolder(oldP)) return;
      if (this.applyRename(file, oldP ?? "")) scheduleUpdate();
    };

    (this.app.metadataCache as any).on("changed", onChanged);
    (this.app.vault as any).on("create", onCreate);
    (this.app.vault as any).on("delete", onDelete);
    (this.app.vault as any).on("rename", onRename);
    return () => {
      (this.app.metadataCache as any).off("changed", onChanged);
      (this.app.vault as any).off("create", onCreate);
      (this.app.vault as any).off("delete", onDelete);
      (this.app.vault as any).off("rename", onRename);
      if (this.coalesceTimer != null) { window.clearTimeout(this.coalesceTimer); this.coalesceTimer = null; }
    };
  }

  // ---------------------------------------------------------------------
  // Incremental update path
  //
  // Before these existed, every vault event triggered a full rebuild —
  // scanning the whole folder, allocating a fresh nodes/byPath Map, and
  // re-sorting every parent's children. For a single-file change in a
  // 500-note Stashpad that was O(500) work for an O(1) event.
  //
  // applyChange/applyDelete/applyRename instead patch the affected nodes
  // and re-sort only the parents that actually moved. Safety net: if any
  // case looks even slightly weird (unknown parent, id collision across
  // paths, missing entries), we fall back to a full rebuild() — which is
  // now folder-scoped and cheap. So the incremental path is always a
  // pure optimization; bugs degrade to "full rebuild" rather than
  // "stale tree."
  //
  // All three methods return `true` when the tree changed and an emit
  // is warranted.
  // ---------------------------------------------------------------------

  /** Apply a single file create/modify event. Returns true if the tree
   *  changed (caller should schedule onUpdate). */
  private applyChange(file: TFile): boolean {
    // 0.80.5: never index files in reserved subfolders (_archive,
    // _attachments, …). The full rebuild already skips them, but this
    // incremental hook didn't — so an archived note (which keeps its
    // Stashpad id) got re-inserted when its metadata cache fired, and then
    // showed up in every tree-backed picker (find / move / destination).
    // Clean up any node that slipped in before this guard existed.
    if (isInReservedSubfolder(file.path)) {
      return this.byPath.has(file.path) ? this.applyDelete(file.path) : false;
    }
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    const id = readId(fm?.id) ?? undefined;   // 0.527.0: text key, see rebuild()
    // 0.620.3: in a secure folder only the Home note is a file in the index,
    // and only the one rebuildSecure picked (a second `__root__` file, such
    // as a sync conflict copy of the Home, never takes over the root).
    if (this.secureSource) {
      const home = this.getRoot().file?.path;
      if (id !== ROOT_ID && !this.byPath.has(file.path)) return false;
      if (id === ROOT_ID && home && home !== file.path) return false;
      if (id === ROOT_ID && !home) { this.rebuild(); return true; }   // the Home arrived: pick it the usual way
    }
    const oldId = this.byPath.get(file.path);

    // Metadata cache hasn't parsed this file yet (no id in frontmatter).
    // If we already have a synthetic / previous node for the path, just
    // refresh its file reference; the metadata-cache "changed" event will
    // fire again once the cache catches up.
    if (!id) {
      if (oldId) {
        const node = this.nodes.get(oldId);
        // 0.659.8: unless this is the other of two files with that id. It
        // losing its id (a wipe, YAML broken mid-edit) doesn't win it the row.
        if (node && node.file !== file && !(node.file && this.stillHas(node.file, oldId))) {
          node.file = file;
          return true;
        }
      }
      return false;
    }

    // Synthetic mapping no longer needed once the cache has the real id.
    this.synthetic.delete(file.path);

    // Self-declared root note. Update root metadata in place; root never
    // has siblings to re-sort.
    if (id === ROOT_ID) {
      // 0.521.0: same rule as rebuild(). A nested Stashpad's Home is not this
      // root. If this path was indexed as an ordinary note (its id has just
      // become __root__), rebuild so the stale node goes too.
      if (this.currentFolder && !isDirectlyInFolder(file.path, this.currentFolder)) {
        if (oldId) { this.rebuild(); return true; }
        return false;
      }
      const root = this.nodes.get(ROOT_ID)!;
      if (this.isTwin(root, file)) return this.registerTwin(file, ROOT_ID);
      const created = (fm?.created as string) ?? "";
      let changed = false;
      if (root.file !== file) { root.file = file; changed = true; }
      if (root.created !== created) { root.created = created; changed = true; }
      if (this.byPath.get(file.path) !== ROOT_ID) {
        this.byPath.set(file.path, ROOT_ID);
        changed = true;
      }
      return changed;
    }

    if ((!oldId || oldId === id) && this.isTwin(this.nodes.get(id), file)) return this.registerTwin(file, id);

    let parentId = readId(fm?.parent) ?? ROOT_ID;
    // 0.140.3 (review): the self-parent guard existed only in rebuild() — a note
    // declaring itself its own parent (hand-edited / synced) arriving via the
    // incremental `changed` event would attach as its OWN child, hanging every
    // recursive child-walk. Pin it to ROOT here too.
    if (parentId === id) parentId = ROOT_ID;
    // 0.210.1: the self-parent pin above only catches a 1-node cycle. A MULTI-node
    // one (A.parent=B while B.parent=A — two devices moving notes in opposite
    // directions, or a hand-edited/synced frontmatter write) still installed
    // cleanly here, because the escapes below don't fire when the new parent is a
    // known node and the path<->id map is consistent. rebuild() sweeps these
    // (see the loop above); the incremental path did not, so a cycle could live
    // in the index until the next full rebuild.
    //
    // That is not cosmetic: seven parent-chain walks in view.ts (the "which of
    // these are roots" filter used by delete / lock / copy / clone, plus the
    // cut-paste cycle guard) have no visited-set and would spin forever, hanging
    // Obsidian on the next delete or paste. Refuse the cycle at the source: if the
    // proposed parent is a DESCENDANT of this node, pin to ROOT rather than
    // linking it, matching what rebuild() would do anyway.
    if (parentId !== ROOT_ID && this.wouldCycle(id, parentId)) parentId = ROOT_ID;
    const created = (fm?.created as string) ?? "";

    // Detect path/id desync (e.g. someone rewrote the frontmatter id by
    // hand): the path used to map to a different id. Cleanest recovery
    // is a full rebuild.
    if (oldId && oldId !== id) {
      this.rebuild();
      return true;
    }

    // 0.663.1: the declared parent isn't here yet: attachToParent puts the note
    // under the Home until the owed rebuild.
    if (parentId !== ROOT_ID && !this.nodes.has(parentId)) {
      this.missingParents.add(parentId);
      this.rebuildOwed = true;
    }

    const existing = this.nodes.get(id);
    if (!existing) {
      if (this.missingParents.has(id)) this.rebuildOwed = true;   // the parent others waited for
      // Brand-new node.
      const node: TreeNode = { id, parent: parentId, children: [], file, created };
      this.nodes.set(id, node);
      this.byPath.set(file.path, id);
      this.attachToParent(node);
      this.resortChildrenOf(parentId);
      return true;
    }

    // Existing node — diff fields and re-attach/re-sort only as needed.
    let changed = false;
    if (existing.file !== file) { existing.file = file; changed = true; }
    if (!oldId) this.byPath.set(file.path, id);   // it took over from a conflict copy or a file that's gone
    if (existing.created !== created) {
      existing.created = created;
      this.resortChildrenOf(existing.parent ?? ROOT_ID);
      changed = true;
    }
    if (existing.parent !== parentId) {
      const oldParentId = existing.parent ?? ROOT_ID;
      this.detachFromParent(existing);
      existing.parent = parentId;
      this.attachToParent(existing);
      this.resortChildrenOf(oldParentId);
      this.resortChildrenOf(parentId);
      changed = true;
    }
    return changed;
  }

  /** Apply a file delete. Reassigns the deleted node's children to ROOT
   *  (mirroring the full-rebuild behavior when a parent file is missing). */
  private applyDelete(path: string): boolean {
    const id = this.byPath.get(path);
    if (!id) return false;
    const node = this.nodes.get(id);
    if (!node) {
      this.byPath.delete(path);
      this.synthetic.delete(path);
      return true;
    }
    // 0.659.6: one of two files with this id. (A shown file that moved away is
    // no longer at `path`, but its new path isn't indexed either.)
    const shown = node.file;
    if (shown && shown.path !== path && this.byPath.get(shown.path) === id) {
      this.byPath.delete(path);
      this.synthetic.delete(path);
      return true;
    }
    // The shown one went: the other takes its place, children and all. In
    // place, not by a rebuild: deleting a duplicated subfolder fires one event
    // per note (0.659.8).
    const heir = this.heirOf(id, path);
    if (heir) {
      this.byPath.delete(path);
      this.synthetic.delete(path);
      node.file = heir;
      this.applyChange(heir);
      return true;
    }
    this.detachFromParent(node);
    // Re-parent any descendants to ROOT so they don't dangle. We don't
    // touch their frontmatter — Stashpad's adoptNote / integrity-check
    // command handles that side. This just keeps the in-memory tree
    // consistent until the user runs a fixup.
    const root = this.nodes.get(ROOT_ID)!;
    for (const cid of node.children) {
      const child = this.nodes.get(cid);
      if (child) {
        child.parent = ROOT_ID;
        if (!root.children.includes(cid)) root.children.push(cid);
      }
    }
    if (node.children.length > 0) this.resortChildrenOf(ROOT_ID);
    this.nodes.delete(id);
    this.byPath.delete(path);
    this.synthetic.delete(path);
    return true;
  }

  /** Apply a vault rename. Three cases:
   *  - moved out of folder → treat as delete
   *  - moved into folder   → treat as create (delegated to applyChange)
   *  - renamed within folder → just remap byPath; frontmatter unaffected */
  private applyRename(file: TFile, oldPath: string): boolean {
    const folder = this.currentFolder;
    const wasIn = !folder || oldPath === folder || oldPath.startsWith(folder + "/");
    const isIn = !folder || file.path === folder || file.path.startsWith(folder + "/");
    if (!wasIn && !isIn) return false;
    if (wasIn && !isIn) return this.applyDelete(oldPath);
    if (!wasIn && isIn) return this.applyChange(file);
    // 0.80.5: a within-folder move INTO a reserved subfolder (e.g. import
    // archiving root/Note.md → _archive/Note.md) must drop the node, not
    // just remap its path — otherwise the archived note lingers in the
    // tree. (Moving back OUT falls through to applyChange below, since the
    // archived path was never indexed, and re-adds it.)
    if (isInReservedSubfolder(file.path)) {
      return this.byPath.has(oldPath) ? this.applyDelete(oldPath) : false;
    }
    // Rename within folder.
    const id = this.byPath.get(oldPath);
    if (!id) {
      // We never had this path indexed — fall through to a normal apply.
      return this.applyChange(file);
    }
    // 0.521.0: the Home moved down into a subfolder is no longer this
    // folder's Home (rebuild() skips it there). Rebuild instead of remapping,
    // so the incremental path agrees with a full rebuild.
    if (id === ROOT_ID && folder && !isDirectlyInFolder(file.path, folder)) {
      this.rebuild();
      return true;
    }
    this.byPath.delete(oldPath);
    this.byPath.set(file.path, id);
    const node = this.nodes.get(id);
    // 0.659.6: renaming the other file with this id doesn't make it the shown one.
    if (node && !(node.file && node.file !== file && this.byPath.get(node.file.path) === id)) node.file = file;
    // ...except a conflict copy renamed to a normal name, next to one that isn't.
    else this.applyChange(file);
    return true;
  }

  /** The file to show for `id` once the one at `path` is gone: one that still
   *  has the id, a normal file before a conflict copy, then by path. */
  private heirOf(id: StashpadId, path: string): TFile | null {
    let best: TFile | null = null;
    for (const [other, otherId] of this.byPath) {
      if (otherId !== id || other === path) continue;
      const f = this.app.vault.getAbstractFileByPath(other);
      if (!(f instanceof TFile) || !this.stillHas(f, id)) continue;
      const a = isConflictCopy(f.path), b = !!best && isConflictCopy(best.path);
      if (!best || (a !== b ? b : f.path.localeCompare(best.path) < 0)) best = f;
    }
    return best;
  }

  private registerTwin(file: TFile, id: StashpadId): boolean {
    if (this.byPath.get(file.path) === id) return false;
    this.byPath.set(file.path, id);
    return true;
  }

  // --- attach / detach / sort helpers ---

  private detachFromParent(node: TreeNode): void {
    // 0.519.3: an orphan sits in ROOT's children while its recorded parent says
    // otherwise — rebuild()'s second pass and attachToParent park it there.
    // Two shapes: the recorded parent is missing, or it has come back since
    // (parsed after the child in a sync, or restored from the trash) and was
    // added incrementally without re-adopting the child. In both, look in ROOT
    // too. Returning early left the id in ROOT.children after applyDelete
    // dropped the node, and the next resortChildrenOf(ROOT) threw on the
    // missing node. Only harmless while every delete was followed by a
    // same-event rebuild; the view now defers that rebuild to its render.
    const root = this.nodes.get(ROOT_ID);
    const parent = this.nodes.get(node.parent ?? ROOT_ID) ?? root;
    if (!parent) return;
    const i = parent.children.indexOf(node.id);
    if (i >= 0) { parent.children.splice(i, 1); return; }
    if (root && parent !== root) {
      const j = root.children.indexOf(node.id);
      if (j >= 0) root.children.splice(j, 1);
    }
  }

  private attachToParent(node: TreeNode): void {
    // If the declared parent doesn't exist in the tree, fall back to ROOT
    // (same orphan-handling as rebuild()'s second pass).
    let parent = this.nodes.get(node.parent ?? ROOT_ID);
    if (!parent) parent = this.nodes.get(ROOT_ID)!;
    if (!parent.children.includes(node.id)) parent.children.push(node.id);
  }

  /** Re-sort a single parent's children using the same default + orderProvider
   *  pipeline as rebuild(). Pulled out so incremental updates can re-sort
   *  exactly one parent instead of every parent in the tree. */
  /** Would making `parentId` the parent of `id` create a cycle? True when
   *  `parentId` is `id` itself or sits inside `id`'s subtree. Visited-set guarded so
   *  it terminates even if the index ALREADY contains a cycle (which is exactly when
   *  it gets called). */
  private wouldCycle(id: StashpadId, parentId: StashpadId): boolean {
    if (parentId === id) return true;
    const seen = new Set<StashpadId>([parentId]);
    let p: StashpadId | null = this.nodes.get(parentId)?.parent ?? null;
    while (p && p !== ROOT_ID) {
      if (p === id) return true;      // walking up from the proposed parent reaches us
      if (seen.has(p)) return true;   // pre-existing cycle — treat as unsafe
      seen.add(p);
      p = this.nodes.get(p)?.parent ?? null;
    }
    return false;
  }

  private resortChildrenOf(parentId: StashpadId): void {
    // 0.620.3: a secure folder's order comes from rebuildSecure only (sealed
    // positions), never from created time plus the order sidecar.
    if (this.secureSource) return;
    const p = this.nodes.get(parentId);
    if (!p) return;
    p.children.sort((a, b) => {
      const na = this.nodes.get(a)!;
      const nb = this.nodes.get(b)!;
      // Same id tie-break as rebuild() — see the note there. Both comparators must
      // agree or the incremental path would order a tie group differently from a
      // full rebuild, and rows would jump on the next metadata-cache event.
      return String(na.created || "").localeCompare(String(nb.created || "")) || String(a).localeCompare(String(b));
    });
    if (this.orderProvider) {
      const explicit = this.orderProvider(parentId);
      if (explicit.length > 0) {
        const positions = new Map<string, number>();
        explicit.forEach((id, i) => positions.set(id, i));
        p.children.sort((a, b) => {
          const pa = positions.has(a) ? positions.get(a)! : Infinity;
          const pb = positions.has(b) ? positions.get(b)! : Infinity;
          if (pa === pb) return 0;
          return pa - pb;
        });
      }
    }
  }
}
