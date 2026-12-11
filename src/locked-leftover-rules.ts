/** 0.644.0 (D, group 1): what "Clean up leftovers…" may move to the trash in
 *  a lockable folder, and what it must keep. Pure (no disk, no Obsidian): the
 *  scan (src/locked-leftovers.ts) gathers the facts, this decides, so every
 *  rule is unit-tested.
 *
 *  The leftovers are sealed files only (nothing readable), but some of them
 *  can be the ONLY copy of a note, so the rules are one-sided: anything not
 *  proven spare is kept, with a pointer to what to do instead.
 *
 *  Removable:
 *  - an old one-file copy a split parked (`_old-bundles/<id>.stashold`) whose
 *    group is still locked and opens completely with the key, or whose group
 *    id is used nowhere any more (the notes were unlocked, deleted or purged);
 *  - a parts folder `_locked/<id>/` no locked file names, whose newest part is
 *    over 7 days old (a lock or split that stopped before its index);
 *  - a split's temporary index the next split would drop anyway (its locked
 *    file is still there and nothing was parked for it, or neither is), with
 *    its parts when nothing else names them;
 *  - the second copy of locked notes stored twice (two devices split the same
 *    group): the copy with the sidecar / registry entry stays;
 *  - a split claim (`.stashclaim`) that's stale, or this device's own.
 *  Kept, and said why:
 *  - an "Unlock what's here" remainder (a parked group index): Put back;
 *  - a split cut short that can be finished (its parked copy exists), or that
 *    another device is still doing;
 *  - an old copy whose group has a remainder, doesn't open completely, couldn't
 *    be checked (no key), is a temporary index's, or whose name has no id;
 *  - a parts folder nothing names but newer than 7 days (may still be syncing);
 *  - a split's temporary index whenever a parked copy exists for it;
 *  - while any locked file can't be read: everything whose only claim to be
 *    spare is that nothing names its group. */

export const ORPHAN_PARTS_MIN_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export type RemovableKind = "old-copy" | "orphan-parts" | "dropped-split" | "stored-twice" | "stale-claim";
export type KeptKind = "remainder" | "unfinished-split" | "old-copy-kept" | "old-copy-unchecked" | "recent-parts" | "blocked-unreadable" | "split-name-taken";

/** Where a file naming a group id sits. */
export type RefKind = "live" | "trash" | "tmp" | "remainder";
export interface GroupRef { path: string; kind: RefKind; }

export interface LeftoverFacts {
  /** Group id → every file naming it, vault-wide (any folder): live and
   *  trash locked notes, split temporary indexes, parked remainders. */
  refs: Record<string, GroupRef[]>;
  /** `.stashold` files in the folder's scope. `isIndex` null: unreadable. */
  oldCopies: { path: string; id: string | null; isIndex: boolean | null }[];
  /** Live / trash split indexes in scope that were opened: does the whole
   *  group open with the key (null: not checked, no key). Filled for the
   *  groups old copies belong to and for every copy of notes stored twice. */
  opens: Record<string, boolean | null>;
  /** `_locked/<id>/` folders in scope; `newest` = newest part's mtime. */
  partDirs: { path: string; id: string; newest: number | null }[];
  /** `.stashsplit` files in scope. */
  tmps: { path: string; id: string | null; blobThere: boolean; parkedThere: boolean; foreignFresh: boolean;
    /** 0.647.0: the locked file at the temp's name is a split index of the
     *  SAME group (the temp's own finished split; its removal didn't sync). */
    blobSameGroup?: boolean;
    /** 0.648.0 (fix review): its bytes were read and are no index at all,
     *  and this device has seen it for over a day: garbage (the file goes,
     *  never any parts). */
    garbageOld?: boolean }[];
  /** Sets of split indexes in scope holding the same notes (both open), each
   *  with whether it's the "real" one (has a sidecar or registry entry). */
  twice: { path: string; id: string; primary: boolean }[][];
  /** Claim files in scope: `inForce` = another device's, still fresh. */
  claims: { path: string; inForce: boolean }[];
  /** Blind review (0.644.0): some locked file, temp index or parked copy
   *  (vault-wide) couldn't be read or isn't a kind this build knows (damaged,
   *  empty, still syncing). It may name a group, so "nothing names this
   *  group" can't be trusted: those old copies and parts folders stay. */
  unreadable?: boolean;
}

export interface LeftoverItem { kind: RemovableKind; paths: string[]; }
export interface LeftoverPlan {
  remove: LeftoverItem[];
  keep: { kind: KeptKind; path: string }[];
  /** Another device is splitting the folder right now: do nothing. */
  busy: boolean;
}

/** Decide. Pure. `now` in ms. */
export function classifyLeftovers(f: LeftoverFacts, now: number): LeftoverPlan {
  const plan: LeftoverPlan = { remove: [], keep: [], busy: f.claims.some((c) => c.inForce) };
  const refsOf = (id: string): GroupRef[] => f.refs[id] ?? [];
  const removedPaths = new Set<string>();
  const blind = f.unreadable === true;

  // Old copies and remainders.
  for (const o of f.oldCopies) {
    if (o.isIndex === true) { plan.keep.push({ kind: "remainder", path: o.path }); continue; }
    if (o.isIndex === null || !o.id) { plan.keep.push({ kind: "old-copy-kept", path: o.path }); continue; }
    const refs = refsOf(o.id);
    if (!refs.length) {
      if (blind) { plan.keep.push({ kind: "blocked-unreadable", path: o.path }); continue; }
      // 0.648.0 (review round 1): a parts folder of this group that may still
      // be arriving (newer than a week, or of unknown age) means its index may
      // be too: another device's "Unlock what's here" remainder or a Put back
      // whose index hasn't synced yet. This old copy may then be the only
      // readable copy of the notes that couldn't be read: keep it as long as
      // those parts are kept.
      if (f.partDirs.some((d) => d.id === o.id && (d.newest === null || now - d.newest < ORPHAN_PARTS_MIN_AGE_MS))) {
        plan.keep.push({ kind: "recent-parts", path: o.path });
        continue;
      }
      plan.remove.push({ kind: "old-copy", paths: [o.path] });
      continue;
    }
    if (refs.some((r) => r.kind === "remainder" || r.kind === "tmp")) { plan.keep.push({ kind: "old-copy-kept", path: o.path }); continue; }
    // Live or trash locked notes name it: spare only if every one opens fully.
    const answers = refs.map((r) => f.opens[r.path]);
    if (answers.some((x) => x === false)) { plan.keep.push({ kind: "old-copy-kept", path: o.path }); continue; }
    if (answers.some((x) => x !== true)) { plan.keep.push({ kind: "old-copy-unchecked", path: o.path }); continue; }
    plan.remove.push({ kind: "old-copy", paths: [o.path] });
  }

  // Split temporary indexes.
  for (const t of f.tmps) {
    // 0.648.0 (fix review): known garbage (see LeftoverFacts.tmps.garbageOld):
    // the file alone goes.
    if (t.garbageOld) { plan.remove.push({ kind: "dropped-split", paths: [t.path] }); continue; }
    // Blind review (0.644.0): ANY parked copy for it means the split got as
    // far as parking, so the temp may hold the only readable copy of some
    // notes (the parked one-file copy can't be put back by any restore flow),
    // even if a locked file has the old name again: keep it.
    // Re-review: with the locked file back under the name too, Split can't
    // finish it (it reports "an unfinished split of other notes uses this
    // name"), so don't send the person there.
    // 0.647.0 (review low): unless the locked file there is this temp's own
    // finished split (same group): then the temp is a spare copy of that
    // index (its parts are the index's, so they stay), handled below.
    if (t.parkedThere && t.blobThere && !t.foreignFresh && !t.blobSameGroup) { plan.keep.push({ kind: "split-name-taken", path: t.path }); continue; }
    if (t.parkedThere && t.blobThere && !t.foreignFresh && t.blobSameGroup) { plan.remove.push({ kind: "dropped-split", paths: [t.path] }); continue; }
    if (t.foreignFresh || t.parkedThere) { plan.keep.push({ kind: "unfinished-split", path: t.path }); continue; }
    if (!t.id && blind) { plan.keep.push({ kind: "blocked-unreadable", path: t.path }); continue; }
    const paths = [t.path];
    if (t.id) {
      const others = refsOf(t.id).filter((r) => r.path !== t.path);
      const dir = f.partDirs.find((d) => d.id === t.id && sameDir(d.path, t.path));
      // Re-review: "nothing else names them" can't be trusted while a
      // locked file can't be read (it may be the group's live index).
      if (!others.length && dir && !blind) { paths.push(dir.path); removedPaths.add(dir.path); }
    }
    plan.remove.push({ kind: "dropped-split", paths });
  }

  // Stored twice: keep one of each set (the primary, else the name without a
  // conflict suffix, else the first by path); its parts are never removed.
  // The one kept must open COMPLETELY (opens === true), or nothing in the set
  // goes: the other copy may be the intact one.
  // 0.648.0 (review round 1): the keeper is chosen from ALL copies, the same
  // way on every device, never from the ones that happen to open completely
  // HERE. Each device usually opens its own split before the other device's
  // parts arrive, so two devices each kept their own copy and trashed the
  // other's, and once that synced no copy was left in the vault.
  for (const set of f.twice) {
    if (set.length < 2) continue;
    const keeper = storedTwiceKeeper(set)!;
    if (f.opens[keeper.path] !== true) continue;
    for (const d of set) {
      if (d === keeper) continue;
      const paths = [d.path];
      // Its parts only if no other file names its group (a conflict copy of
      // the SAME index shares the keeper's parts).
      if (!blind && refsOf(d.id).every((r) => r.path === d.path)) {
        const dir = f.partDirs.find((x) => x.id === d.id && sameDir(x.path, d.path));
        if (dir) { paths.push(dir.path); removedPaths.add(dir.path); }
      }
      plan.remove.push({ kind: "stored-twice", paths });
    }
  }

  // Parts nothing names.
  for (const d of f.partDirs) {
    if (removedPaths.has(d.path) || refsOf(d.id).length) continue;
    if (blind) plan.keep.push({ kind: "blocked-unreadable", path: d.path });
    else if (d.newest !== null && now - d.newest >= ORPHAN_PARTS_MIN_AGE_MS) plan.remove.push({ kind: "orphan-parts", paths: [d.path] });
    else plan.keep.push({ kind: "recent-parts", path: d.path });
  }

  // Claims: stale or own ones go (a claim in force makes the plan busy).
  for (const c of f.claims) if (!c.inForce) plan.remove.push({ kind: "stale-claim", paths: [c.path] });
  return plan;
}

/** 0.648.0 (review round 1): of copies of notes stored twice, the one that
 *  stays: the primary (it has the sidecar or the registry entry), else the
 *  name without a sync-conflict suffix, else the first by path. The same on
 *  every device (nothing about what opens HERE), and shared by Clean up and
 *  the unlock's stored-twice refusal (main.ts splitCopyHasTwin), so the two
 *  never disagree about which copy is the real one. Pure. */
export function storedTwiceKeeper<T extends { path: string; primary: boolean }>(set: readonly T[]): T | null {
  if (!set.length) return null;
  return [...set].sort((x, y) => Number(y.primary) - Number(x.primary) || Number(hasCopySuffix(x.path)) - Number(hasCopySuffix(y.path)) || x.path.localeCompare(y.path))[0];
}

/** A sync app's conflict copy: "name (1).ext", "name (conflicted copy …).ext". */
function hasCopySuffix(path: string): boolean {
  const base = path.slice(path.lastIndexOf("/") + 1).replace(/\.[^.]*$/, "");
  return /\([^)]*\)\s*$/.test(base);
}
/** Is the parts folder `dir` the one next to `file` (`<file's folder>/_locked/<id>`)? */
function sameDir(dir: string, file: string): boolean {
  const i = file.lastIndexOf("/");
  const parent = i < 0 ? "" : file.slice(0, i);
  return dir.startsWith(`${parent ? `${parent}/` : ""}_locked/`);
}

/** The window's words: kinds and counts only, never names. Pure. */
export function leftoverWords(name: string, plan: LeftoverPlan): { remove: string[]; keep: string[]; count: number } {
  const n = (k: RemovableKind): number => plan.remove.filter((i) => i.kind === k).length;
  const m = (k: KeptKind): number => plan.keep.filter((i) => i.kind === k).length;
  const s = (x: number, one: string, many: string): string => (x === 1 ? one : many.replace("#", String(x)));
  const remove: string[] = [];
  if (n("old-copy")) remove.push(s(n("old-copy"), "1 old one-file copy a split left (its notes are split and open completely, or are no longer locked).", "# old one-file copies a split left (their notes are split and open completely, or are no longer locked)."));
  if (n("stored-twice")) remove.push(s(n("stored-twice"), "1 extra copy of locked notes stored twice (the other copy stays).", "# extra copies of locked notes stored twice (the other copy of each stays)."));
  if (n("dropped-split")) remove.push(s(n("dropped-split"), "1 unfinished split copy the next split would drop anyway.", "# unfinished split copies the next split would drop anyway."));
  if (n("orphan-parts")) remove.push(s(n("orphan-parts"), "1 set of encrypted pieces no locked note uses (from a lock or split that stopped part-way over a week ago).", "# sets of encrypted pieces no locked note uses (from locks or splits that stopped part-way over a week ago)."));
  if (n("stale-claim")) remove.push(s(n("stale-claim"), "1 old “splitting” note from a device that stopped.", "# old “splitting” notes from devices that stopped."));
  const keep: string[] = [];
  if (m("remainder")) keep.push(s(m("remainder"), `1 group of locked notes waiting to be put back stays (it exists nowhere else): use “Put back unread notes…”.`, `# groups of locked notes waiting to be put back stay (they exist nowhere else): use “Put back unread notes…”.`));
  if (m("unfinished-split")) keep.push(s(m("unfinished-split"), `1 split cut short stays: run “Split into separate files…” again to finish it (or let the device doing it finish).`, `# splits cut short stay: run “Split into separate files…” again to finish them (or let the device doing them finish).`));
  if (m("split-name-taken")) keep.push(s(m("split-name-taken"), "1 split cut short stays (its notes are safe): another locked note now has its name, so it can't be finished from here.", "# splits cut short stay (their notes are safe): other locked notes now have their names, so they can't be finished from here."));
  if (m("old-copy-kept")) keep.push(s(m("old-copy-kept"), "1 old copy stays: its split copy doesn't open completely here, or notes from it are waiting to be put back or to finish splitting.", "# old copies stay: their split copies don't open completely here, or notes from them are waiting to be put back or to finish splitting."));
  if (m("old-copy-unchecked")) keep.push(s(m("old-copy-unchecked"), `1 old copy stays: it can't be checked without “${name}”'s password.`, `# old copies stay: they can't be checked without “${name}”'s password.`));
  if (m("recent-parts")) keep.push(s(m("recent-parts"), "1 set of encrypted pieces no locked note uses yet stays: it's less than a week old and may still be syncing.", "# sets of encrypted pieces no locked note uses yet stay: they're less than a week old and may still be syncing."));
  if (m("blocked-unreadable")) keep.push(s(m("blocked-unreadable"), "1 more item stays because a locked file somewhere in the vault couldn't be read: try again once sync has finished. If this keeps happening, a locked file may be damaged.", "# more items stay because a locked file somewhere in the vault couldn't be read: try again once sync has finished. If this keeps happening, a locked file may be damaged."));
  return { remove, keep, count: plan.remove.length };
}

/** 0.645.0 (D, group 1, step 6): the sealed leftovers "Remove all
 *  encryption" moves to the trash before the key goes (src/locked-leftovers.ts
 *  leftoversForRemoval). */
export interface RemovalLeftovers {
  oldCopies: string[]; sidecars: string[]; claims: string[]; partDirs: string[];
  /** 0.648.0 (review round 1): another device's split claim is in force
   *  somewhere in the vault: the removal must wait (it would erase the key
   *  that device's split is writing with). */
  busy?: boolean;
  /** Review round 2 (pair d): folders of locked pieces no locked file names
   *  that are younger than ORPHAN_PARTS_MIN_AGE_MS: most likely another
   *  device's lock or split whose locked file hasn't arrived yet. The removal
   *  must wait (once the key is gone, that file could never be opened). */
  fresh?: number;
}

/** Review round 2 (pair d): the removal's refusal while `fresh` pieces wait
 *  for their locked file. Pure. */
export function freshPartsWords(n: number): string {
  return `${n === 1 ? "A folder" : `${n} folders`} of locked pieces changed in the last week and ${n === 1 ? "has" : "have"} no locked file that opens ${n === 1 ? "it" : "them"} yet (another device may still be sending it, or a lock here didn't finish), and erasing the key now would make ${n === 1 ? "it" : "them"} impossible to open. Removal cancelled: try again once that file has arrived, or a week after the pieces last changed (they're then treated as leftovers that Clean up can remove).`;
}

/** The words for the removal's confirm: kinds and counts, or "". Pure. */
export function removalLeftoverWords(r: RemovalLeftovers): string {
  const bits: string[] = [];
  if (r.oldCopies.length) bits.push(r.oldCopies.length === 1 ? "1 old encrypted copy a split left" : `${r.oldCopies.length} old encrypted copies left by splits`);
  if (r.partDirs.length) bits.push(r.partDirs.length === 1 ? "1 set of encrypted pieces no locked note uses" : `${r.partDirs.length} sets of encrypted pieces no locked note uses`);
  const small = r.sidecars.length + r.claims.length;
  if (small) bits.push(small === 1 ? "1 small bookkeeping file" : `${small} small bookkeeping files`);
  if (!bits.length) return "";
  return ` Also moved to the trash first: ${bits.join(", ")}. Nothing can open them once the key is gone.`;
}

/** Fifth fix review of round 2: what a locked file at a trash path is, from
 *  its sidecar (`meta`: the parsed JSON, or null when it's missing or can't
 *  be read). Trash only when the sidecar says it's a deleted bundle (`kind`
 *  "deleted" / "rawtrash", written since the encrypted trash began). A
 *  locked note's sidecar has no kind and a locked folder's says "rawfolder":
 *  both are still locked. No sidecar: trash in a discovered folder's own
 *  trash (`unclaimed` false; the sidecar may be late), "unsure" elsewhere. */
export function trashKindFromSidecar(meta: unknown, unclaimed: boolean): "trash" | "live" | "unsure" {
  if (!meta || typeof meta !== "object") return unclaimed ? "unsure" : "trash";
  const kind = (meta as { kind?: unknown }).kind;
  return kind === "deleted" || kind === "rawtrash" ? "trash" : "live";
}
