import { inNoteTree } from "./types";

export interface UndoAction {
  label: string;
  undo: () => Promise<void>;
  /** Optional: some actions are undo-only (no forward re-apply). redo() no-ops
   *  for those instead of crashing on a missing handler (was a latent bug — a few
   *  push sites omit redo, so redoing them called `undefined()`). */
  redo?: () => Promise<void>;
  /** 0.713.0, for `cameBackAs`. `ids`: every note id it goes by (left out: it
   *  can't tell, so any new id stops it). `away`: the ids of the notes it has put
   *  away right now (locked, deleted). `follow`: go by the new
   *  ids from now on; only asked of one that has notes put away. */
  ids?: () => Iterable<string>;
  away?: () => Iterable<string> | Promise<Iterable<string>>;
  follow?: (renames: ReadonlyMap<string, string>) => void | Promise<void>;
  /** 0.713.4: the other folders its notes can be in: they were moved there, or come
   *  from there. Left out: only the folder whose list it's on. */
  folders?: readonly string[];
}

/** 0.648.1 (fix review of round 2): thrown by an action's undo that REFUSED
 *  and has already told the person why (a note it would put back was edited
 *  since). The action stays on top of the undo list (pressing Undo again
 *  says the same thing instead of undoing an older, unrelated action), and
 *  cmdUndo adds no second message ("Undid: …" / "Undo failed: …"). */
export class UndoRefused extends Error {
  /** Set by UndoStack.undo when the same action was refused twice in a row
   *  for the same reason (live test of 0.648.3: a person who cleared the
   *  first reason and met a different one is still working on it, so that
   *  doesn't count): it was taken off the undo list, so it no longer hides every older undo
   *  in the folder (a refusal that can't clear, such as a moved locked note
   *  unlocked since, would otherwise block them for good). */
  setAside = false;
  /** The same Undo is already running (its notification's button and Mod+Z),
   *  or this list is still running one: not a refusal of the action, so it
   *  never counts toward setting it aside. */
  readonly busy: boolean;
  /** Nobody has told the person yet: the caller shows `message`. (A refusal
   *  from an action has always said why itself.) */
  readonly unsaid: boolean;
  constructor(message = "Undo refused", busy = false, unsaid = false) { super(message); this.name = "UndoRefused"; this.busy = busy; this.unsaid = unsaid; }
}

/** 0.713.0: what an entry that can't follow a note's new id says. */
/** 0.713.5: do the notes of the Stashpad folder `list` take in those right in `folder`:
 *  the same one, or a plain subfolder of it? */
export function takesIn(list: string, folder: string): boolean {
  const bare = (f: string): string => f.replace(/^\/+|\/+$/g, "");
  return bare(list) === bare(folder) || inNoteTree(bare(list), `${bare(folder)}/x.md`);
}
const OLD_ID_MESSAGE = "Nothing was changed: a note this step may be about came back under a new id, because another note has its old one by now. Going on could change that other note.";

/** What a press of Undo or Redo says while the list is still running one. */
export const UNDO_BUSY_MESSAGE = "Still working on the last Undo or Redo. Try again in a moment.";

/** What a merge / unmerge / split Undo returns: nothing when it ran (or had
 *  nothing to do), `{ refused }` with the words it already showed when it
 *  refused, `false` for a refusal without words, "busy" when already running. */
export type OperationUndoResult = void | false | "busy" | { refused: string };

/** The undo-list entry of a merge / unmerge / split (see OperationUndoResult).
 *  The refusal keeps its words, so the list can tell a second refusal for the
 *  same reason (set aside) from one for a new reason. */
export function undoListEntry(run: () => Promise<OperationUndoResult>): () => Promise<void> {
  return async () => {
    const r = await run();
    if (r === false) throw new UndoRefused();
    if (r === "busy") throw new UndoRefused("Undo already running", true);
    if (r && typeof r === "object") throw new UndoRefused(r.refused);
  };
}

/** The message of a merge / unmerge / split Undo refused before any step:
 *  `changed` notes or files it moved or made were edited since, and
 *  `lockedChanged` locked notes it moved were unlocked or replaced since. */
export function undoRefusedWords(what: string, changed: number, lockedChanged = 0, added = 0): string {
  const parts: string[] = [];
  if (changed) parts.push(`${changed === 1 ? "a note" : `${changed} notes or files`} the ${what} moved or made changed since, and undoing would put the older copies back over ${changed === 1 ? "it" : "them"} (or trash ${changed === 1 ? "it" : "them"})`);
  if (lockedChanged) parts.push(`${lockedChanged === 1 ? "a locked note" : `${lockedChanged} locked notes`} the ${what} moved ${lockedChanged === 1 ? "was" : "were"} unlocked or replaced since, so ${lockedChanged === 1 ? "it" : "they"} can't go back as ${lockedChanged === 1 ? "it was" : "they were"}`);
  // Third fix review of round 2: `added` notes put under the moved notes since.
  if (added) parts.push(`${added === 1 ? "a note was" : `${added} notes were`} put under the notes the ${what} moved since, and undoing would leave ${added === 1 ? "it" : "them"} without ${added === 1 ? "its" : "their"} parent`);
  return `Nothing was undone: ${parts.join("; and ")}.`;
}

export class UndoStack {
  private undoStack: UndoAction[] = [];
  private redoStack: UndoAction[] = [];
  private cap = 30;
  /** The action on top whose undo refused last time, and why (see
   *  UndoRefused.setAside). */
  private lastRefused: UndoAction | null = null;
  private lastRefusedWhy = "";
  /** Fix review of round 2: one Undo or Redo at a time. The action leaves the
   *  list while it runs, so a second press during a slow one (a merge's
   *  check on a network drive) undid the next-older action at the same time,
   *  and a refused one then went back on top of it. */
  private running = false;
  /** Third fix review of round 2: actions pushed while an Undo or Redo was
   *  running. They came AFTER the running one, so it goes back BELOW them,
   *  and a new action clears what could be redone (as any push does). */
  private pushedDuringRun = 0;
  /** 0.713.0: what runs is a Redo. */
  private redoing = false;
  /** 0.713.0: entries that still go by an id a note no longer has. */
  private oldId = new WeakSet<UndoAction>();

  /** 0.713.0: the step that is running brought notes back under new ids, because other
   *  notes have theirs by now (old id → new id). Whether another entry means the notes
   *  that came back or the ones that have those ids now can't be told for sure: either
   *  can have gone and come back in ways this list knows nothing of. So an entry that
   *  goes by such an id is stopped (0.713.6). Only one that has notes put away goes by
   *  the new ids: all its Undo does is put those back, at worst under the other note.
   *  Not past an entry that has a note with that id put away itself: the ones before
   *  that mean its note. What is left to redo after an Undo was made after the notes
   *  went away, so there it's stopped too. */
  async cameBackAs(renames: ReadonlyMap<string, string>): Promise<void> {
    if (!this.running) return;
    if (!this.redoing) this.stopAbout(renames, this.redoStack);
    for (const list of this.redoing ? [this.undoStack, this.redoStack] : [this.undoStack]) {
      const left = new Map(renames);
      for (const a of [...list].reverse()) {
        // Never throws: the notes are back, and that isn't undone by this.
        try {
          const away = [...(await a.away?.()) ?? []];
          for (const id of away) left.delete(id);
          if (!away.length || !a.follow) this.stopAbout(renames, [a]);
          else if (left.size) await a.follow(left);
        } catch (e) { console.warn("Stashpad: an undo entry couldn't go by a new id", e); this.oldId.add(a); }
      }
    }
  }
  /** 0.713.3: notes came back under new ids (as in cameBackAs) without a step of this list
   *  doing it. Which of its entries mean them and which the notes that have those ids now
   *  can't be told: each that goes by one is stopped. `elsewhere` (0.713.4): they came
   *  back in that folder, which isn't this list's: an entry that can't tell its ids is
   *  stopped only when it reaches there. */
  stopAbout(ids: ReadonlyMap<string, string>, entries: readonly UndoAction[] = [...this.undoStack, ...this.redoStack], elsewhere?: string): void {
    for (const a of entries) {
      if (a.ids ? [...a.ids()].some((id) => ids.has(id)) : elsewhere === undefined || a.folders?.some((f) => takesIn(f, elsewhere))) this.oldId.add(a);
    }
  }
  /** 0.713.4: for a button that does what entry `a` does without this list: why `a` is
   *  stopped, or null. */
  stoppedWhy(a: UndoAction): string | null { return this.oldId.has(a) ? OLD_ID_MESSAGE : null; }
  private refuseOldId(a: UndoAction): void { if (this.oldId.has(a)) throw new UndoRefused(OLD_ID_MESSAGE, false, true); }

  push(action: UndoAction): void {
    if (this.running) this.pushedDuringRun++;
    this.undoStack.push(action);
    this.redoStack.length = 0;
    this.lastRefused = null;
    while (this.undoStack.length > this.cap) this.undoStack.shift();
  }

  /** Put `a` on the undo list under anything pushed while it ran. */
  private putUnder(a: UndoAction): void {
    const at = Math.max(0, this.undoStack.length - this.pushedDuringRun);
    this.undoStack.splice(at, 0, a);
    while (this.undoStack.length > this.cap) this.undoStack.shift();
  }

  /** An Undo or Redo is running (a press now gets UNDO_BUSY_MESSAGE). */
  isBusy(): boolean { return this.running; }

  /** A notification's Undo button for entry `a`: undone only while it is the
   *  newest entry (third fix review of round 2: the merge / unmerge / split
   *  buttons ran the operation's own undo directly, past newer actions in the
   *  folder, and left the entry on the list). Otherwise an `unsaid` refusal
   *  that never touches the list. */
  async undoIfNewest(a: UndoAction): Promise<UndoAction | null> {
    if (this.running) throw new UndoRefused(UNDO_BUSY_MESSAGE, true, true);
    if (this.undoStack[this.undoStack.length - 1] !== a) {
      throw new UndoRefused(this.undoStack.includes(a)
        ? "Newer changes in this folder came after this one: undo those first (Undo in this folder), then this."
        : "That has already been undone, or was taken off the undo list.", true, true);
    }
    return this.undo();
  }

  async undo(): Promise<UndoAction | null> {
    if (this.running) throw new UndoRefused(UNDO_BUSY_MESSAGE, true, true);
    const a = this.undoStack.pop();
    if (!a) return null;
    this.running = true;
    this.redoing = false;
    this.pushedDuringRun = 0;
    // On failure (e.g. a file transiently locked on a network vault) push the
    // action BACK onto the undo stack so it stays retryable — otherwise it's
    // lost from both stacks, possibly after a partial mutation. (0.140.5)
    try { this.refuseOldId(a); await a.undo(); }
    catch (e) {
      const pushed = this.pushedDuringRun > 0;
      if (e instanceof UndoRefused && e.busy) { this.putUnder(a); throw e; }
      if (e instanceof UndoRefused && this.lastRefused === a && this.lastRefusedWhy === e.message && !pushed) {
        // Refused again: set aside (neither undone nor redoable).
        this.lastRefused = null;
        e.setAside = true;
        throw e;
      }
      this.putUnder(a);
      // Only refusals IN A ROW count: an ordinary failure in between resets
      // it, and so does a newer action (a's no longer on top).
      if (e instanceof UndoRefused && !pushed) { this.lastRefused = a; this.lastRefusedWhy = e.message; }
      else { this.lastRefused = null; if (!(e instanceof UndoRefused)) console.error("Stashpad: undo failed", e); }
      throw e;
    }
    finally { this.running = false; }
    this.lastRefused = null;
    // Undone, then a newer action came: nothing to redo (a push clears it).
    if (this.pushedDuringRun === 0) this.redoStack.push(a);
    return a;
  }

  async redo(): Promise<UndoAction | null> {
    if (this.running) throw new UndoRefused(UNDO_BUSY_MESSAGE, true, true);
    const a = this.redoStack.pop();
    if (!a) return null;
    this.pushedDuringRun = 0;
    // Undo-only actions have no redo handler — moving them back to the undo
    // stack without re-applying is correct (and was previously a crash).
    // A refused redo (it already said why) stays on top of the redo list,
    // unless a newer action came meanwhile (that clears the redo list).
    if (a.redo) {
      this.running = this.redoing = true;
      try { this.refuseOldId(a); await a.redo(); }
      catch (e) { if (this.pushedDuringRun === 0) this.redoStack.push(a); if (!(e instanceof UndoRefused)) console.error("Stashpad: redo failed", e); throw e; }
      finally { this.running = false; }
    }
    this.lastRefused = null;
    this.putUnder(a);
    return a;
  }

  peekUndoLabel(): string | null { return this.undoStack[this.undoStack.length - 1]?.label ?? null; }
  peekRedoLabel(): string | null { return this.redoStack[this.redoStack.length - 1]?.label ?? null; }
  canUndo(): boolean { return this.undoStack.length > 0; }
  canRedo(): boolean { return this.redoStack.length > 0; }
  clear(): void { this.undoStack = []; this.redoStack = []; this.lastRefused = null; }
}

/** Fifth fix review of round 2: how many of the notes found under the moved
 *  notes now (`found`: id to path) were put there since the operation. A note
 *  in `own` is left out only at the path it has there (null: anywhere, for
 *  the moved notes themselves and roots the Undo leaves behind and says so):
 *  let off by id alone, an archived child restored into the live list since
 *  stayed let off, and the Undo left it without a parent. */
export function countPutUnder(found: ReadonlyMap<string, string>, own: ReadonlyMap<string, string | null>): number {
  let n = 0;
  for (const [id, path] of found) {
    if (!own.has(id)) { n++; continue; }
    const at = own.get(id);
    if (at !== null && at !== path) n++;
  }
  return n;
}

/** A locked-registry entry, as the "put under since" count reads it. */
export interface LockedEntryLite { blob: string; parentId?: string | null; rootId?: string | null }

/** The key a locked note is followed by: its root id (its file for an old
 *  entry with none), so a folder renamed since doesn't change it. */
export function lockedKey(e: LockedEntryLite): string {
  return e.rootId ? String(e.rootId) : `blob:${e.blob}`;
}

/** Sixth fix review of round 2: every locked note and the parent it is
 *  locked under, taken when an operation ends (countLockedPutUnder compares
 *  with it). Seventh: with the parent, not just "locked somewhere": a note
 *  locked elsewhere then, unlocked, put under a moved note and locked again
 *  keeps its root id, and was let off. */
export function lockedBaseline(entries: readonly LockedEntryLite[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of entries) out.set(lockedKey(e), String(e.parentId ?? ""));
  return out;
}

/** Locked notes in `folder` (any depth) under one of `parents` that weren't
 *  locked under that same parent in `base`: put under since (idsPutUnder
 *  reads only markdown, so these were missed and the Undo left them without
 *  their parent). A root in `letOff` isn't counted: the notes a failed
 *  re-lock left unlocked, which the Undo leaves behind and says so, and the
 *  person is told to lock by hand. Ninth fix review: only those, not every
 *  note the operation let off anywhere (a pasted COPY locked since was let
 *  off, and a copy's Undo never counts a copy that's gone). */
export function countLockedPutUnder(
  entries: readonly LockedEntryLite[], folder: string, parents: ReadonlySet<string>,
  base: ReadonlyMap<string, string>, letOff?: ReadonlySet<string>,
): number {
  const pre = `${folder.replace(/^\/+|\/+$/g, "")}/`;
  let n = 0;
  for (const e of entries) {
    if (pre !== "/" && !e.blob.startsWith(pre)) continue;
    const parent = e.parentId ? String(e.parentId) : "";
    if (!parent || !parents.has(parent)) continue;
    const key = lockedKey(e);
    if (letOff?.has(key)) continue;
    if (base.get(key) !== parent) n++;
  }
  return n;
}
