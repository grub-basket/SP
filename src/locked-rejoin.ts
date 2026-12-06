import { ROOT_ID } from "./types";
import { readId } from "./id-service";

/** 0.642.0 (D, group 2a): notes that "Unlock what's here" restored WITHOUT
 *  their parent (the parent's file didn't open, or it was held back with a
 *  file that didn't). The importer can't nest them under a note it isn't
 *  writing, so they land at the top level. Each such note is recorded as a
 *  pair in the sealed remainder index (`GroupIndex.rejoin`, inside the
 *  encryption: ids and a timestamp, never shown in plain bytes); when the
 *  parent comes back (put back, unlocked), the child is moved under it again,
 *  but only if it's still exactly where the first unlock left it.
 *
 *  Everything here is pure (no disk); encryption-ops applies it. */

export interface RejoinPair {
  /** The child's id as it was inside the locked group (the importer may have
   *  renamed it `<id>-xxxx-Imported` on a clash; see isRejoinId). */
  child: string;
  /** The parent's id inside the locked group. */
  parent: string;
  /** The `import_date` the first unlock stamped on the child (ISO string). */
  at: string;
}

export interface NoteLink { id: string; parent: string | null; }

/** The notes being restored whose parent is held back. In a locked subtree
 *  every note except its root has its parent inside the same group, so a
 *  non-root note whose parent isn't among the notes restored has its parent
 *  held back. Without the root ids (a package that doesn't name its root) the
 *  root can't be told apart from such a child: nothing is paired. Ids are
 *  compared as strings (callers pass readId values).
 *
 *  `restoredEarlier` (blind review, 0.642.0): for a put-back REMAINDER, the
 *  ids already in the destination. An earlier partial unlock restored those
 *  notes, so a child whose parent is among them isn't waiting for anything:
 *  it nests under the parent as before. (For a group as locked, its notes
 *  left the vault when it was locked, so a note there with a held parent's
 *  id is a different note: callers pass nothing.) */
export function heldBackParents(restored: readonly NoteLink[], rootIds: readonly unknown[], restoredEarlier?: ReadonlySet<string>): { child: string; parent: string }[] {
  const roots = new Set(rootIds.map(readId).filter((x): x is string => !!x));
  if (!roots.size) return [];
  const here = new Set(restored.map((n) => n.id));
  if (restoredEarlier) for (const id of restoredEarlier) here.add(id);
  const out: { child: string; parent: string }[] = [];
  const seen = new Set<string>();
  for (const n of restored) {
    if (!n.id || roots.has(n.id) || !n.parent || n.parent === ROOT_ID || here.has(n.parent) || seen.has(n.id)) continue;
    seen.add(n.id);
    out.push({ child: n.id, parent: n.parent });
  }
  return out;
}

/** Split the pairs an index carries into the ones this import resolves (their
 *  parent is among the notes restored now) and the ones that wait for a later
 *  unlock (their parent is still held back). */
export function splitRejoin(pairs: readonly RejoinPair[], restoredIds: ReadonlySet<string>): { now: RejoinPair[]; later: RejoinPair[] } {
  const now: RejoinPair[] = [], later: RejoinPair[] = [];
  for (const p of pairs) (restoredIds.has(p.parent) ? now : later).push(p);
  return { now, later };
}

/** The id the child may carry now: its own, or the importer's clash rename
 *  `<id>-xxxx-Imported` (stash-package's claim()). */
export function isRejoinId(id: string, child: string): boolean {
  if (id === child) return true;
  if (!id.startsWith(`${child}-`)) return false;
  return /^-[a-z0-9]{4}-Imported$/.test(id.slice(child.length));
}

/** Two `import_date` values naming the same instant (YAML may hand back a
 *  Date or a string). */
export function sameInstant(a: unknown, b: unknown): boolean {
  const ms = (v: unknown): number => v instanceof Date ? v.getTime() : typeof v === "string" ? Date.parse(v) : NaN;
  const x = ms(a), y = ms(b);
  return Number.isFinite(x) && x === y;
}

export interface RejoinCandidate { path: string; id: string; parent: string | null; importDate: unknown; }

/** The note to move back under its parent: exactly one note in the folder
 *  with the child's id (or its clash rename) AND the import date the first
 *  unlock gave it, still at the top level. Anything else (none, two, or one
 *  the person has moved since) → null: nothing is guessed. */
export function pickRejoinTarget(cands: readonly RejoinCandidate[], pair: RejoinPair): RejoinCandidate | null {
  const hits = cands.filter((c) => isRejoinId(c.id, pair.child) && sameInstant(c.importDate, pair.at));
  if (hits.length !== 1) return null;
  const h = hits[0];
  return !h.parent || h.parent === ROOT_ID ? h : null;
}

/** Would making `newParent` the parent of `childId` close a loop? Walks up
 *  from `newParent`; reaching `childId`, or a loop already there, or an
 *  absurdly deep chain, all count as yes (nothing is moved). */
export function rejoinWouldCycle(parentOf: (id: string) => string | null | undefined, childId: string, newParent: string): boolean {
  const seen = new Set<string>();
  let cur: string | null | undefined = newParent;
  for (let steps = 0; cur && cur !== ROOT_ID; steps++) {
    if (cur === childId || seen.has(cur) || steps > 100000) return true;
    seen.add(cur);
    cur = parentOf(cur);
  }
  return false;
}

/** The pairs an index may carry: well-formed ones only (a damaged or
 *  hand-made entry is dropped, never trusted). */
export function cleanRejoin(v: unknown): RejoinPair[] {
  if (!Array.isArray(v)) return [];
  const out: RejoinPair[] = [];
  for (const p of v) {
    if (!p || typeof p !== "object") continue;
    const { child, parent, at } = p as Record<string, unknown>;
    const ok = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 200;
    if (!ok(child) || !ok(parent) || !ok(at) || !Number.isFinite(Date.parse(at)) || parent === ROOT_ID) continue;
    out.push({ child, parent, at });
  }
  return out;
}
