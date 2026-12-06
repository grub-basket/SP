/** 0.620.3 — a secure folder's note tree, built from its sealed headers
 *  (secure folders step 4b, commit 4).
 *
 *  A normal Stashpad builds its tree from note files' frontmatter, with
 *  sibling order from the plain `.stashpad-order.json` sidecar. A secure
 *  folder has neither: each note's parent, position and created time are in
 *  its sealed header (SecureNoteHeader), so the tree is built from the open
 *  session's header index. Same rules as TreeIndex.rebuild otherwise:
 *  a note that names itself as parent, or a parent that isn't there, hangs off
 *  ROOT; a parent cycle is broken by moving the revisited note to ROOT, so no
 *  subtree vanishes and no walk loops.
 *
 *  Sibling order: `position` (ascending) first, notes without one after the
 *  positioned ones, then `created`, then id (ids are unique and identical on
 *  every device, so the order is the same everywhere).
 *
 *  Pure (no `obsidian` import): scripts/tests/secure-tree.test.ts. */
import { ROOT_ID } from "./types";

/** What the tree needs from one header. */
export interface SecureTreeEntry { id: string; parent: string; position?: number; created: string }

/** One built node: its effective parent and its sorted children. */
export interface SecureTreeNode { id: string; parent: string | null; created: string; children: string[] }

const posOf = (e: SecureTreeEntry): number =>
  typeof e.position === "number" && Number.isFinite(e.position) ? e.position : Infinity;

/** Compare two siblings: position, then created, then id. */
export function compareSecureSiblings(a: SecureTreeEntry, b: SecureTreeEntry): number {
  const pa = posOf(a), pb = posOf(b);
  if (pa !== pb) return pa < pb ? -1 : 1;
  return String(a.created || "").localeCompare(String(b.created || "")) || a.id.localeCompare(b.id);
}

/** Build the tree. Returns every node, ROOT first; ROOT's `children` are the
 *  top-level notes. An entry with the ROOT id (never written by Stashpad) is
 *  ignored: the root is the folder's plain Home note. */
export function buildSecureTree(entries: readonly SecureTreeEntry[]): Map<string, SecureTreeNode> {
  const byId = new Map<string, SecureTreeEntry>();
  for (const e of entries) if (e.id && e.id !== ROOT_ID) byId.set(e.id, e);
  const nodes = new Map<string, SecureTreeNode>();
  nodes.set(ROOT_ID, { id: ROOT_ID, parent: null, created: "", children: [] });
  for (const e of byId.values()) {
    let parent = e.parent || ROOT_ID;
    if (parent === e.id || (parent !== ROOT_ID && !byId.has(parent))) parent = ROOT_ID;
    nodes.set(e.id, { id: e.id, parent, created: e.created ?? "", children: [] });
  }
  // Break parent cycles (A → B → A): a note whose parent chain comes back to
  // ITSELF is in a cycle, and goes to ROOT. A note that only leads INTO a
  // cycle (T → A → B → A) keeps its parent: the cycle is broken when one of
  // its own members is walked. Walked in id order, so the same member goes to
  // ROOT on every device, whatever order the headers came in (blind review).
  for (const id of [...nodes.keys()].sort()) {
    if (id === ROOT_ID) continue;
    const n = nodes.get(id)!;
    const seen = new Set<string>([id]);
    let p = n.parent ?? ROOT_ID;
    while (p !== ROOT_ID && nodes.has(p)) {
      if (p === id) { n.parent = ROOT_ID; break; }
      if (seen.has(p)) break;                          // a cycle further up, not through this note
      seen.add(p);
      p = nodes.get(p)!.parent ?? ROOT_ID;
    }
  }
  for (const n of nodes.values()) {
    if (n.id === ROOT_ID) continue;
    nodes.get(n.parent ?? ROOT_ID)!.children.push(n.id);
  }
  for (const n of nodes.values()) {
    n.children.sort((a, b) => compareSecureSiblings(byId.get(a)!, byId.get(b)!));
  }
  return nodes;
}

/** 0.620.5: a new note's sealed title, from its text: the first line with
 *  words in it, without Markdown heading / list / task / quote markers,
 *  trimmed to 200 characters. "Untitled" when there is none. */
export function secureTitleFromBody(body: string): string {
  for (const raw of body.split(/\r?\n/)) {
    const line = raw
      .replace(/^\s*(?:>\s*)*/, "")
      .replace(/^#{1,6}\s+/, "")
      .replace(/^(?:[-*+]|\d+[.)])\s+/, "")
      .replace(/^\[[ xX]\]\s+/, "")
      .trim();
    if (line) return line.length > 200 ? `${line.slice(0, 199)}…` : line;
  }
  return "Untitled";
}

/** 0.623.0: the notes a delete of `roots` takes, as the tree shows them: each
 *  root and everything under it, deepest first (so a move that stops halfway
 *  never leaves a child whose parent is already gone), each note once even
 *  when roots overlap. ROOT itself and ids not in the tree are skipped. */
export function secureSubtreeIds(nodes: ReadonlyMap<string, SecureTreeNode>, roots: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const visit = (id: string): void => {
    if (id === ROOT_ID || seen.has(id) || !nodes.has(id)) return;
    seen.add(id);
    for (const c of nodes.get(id)!.children) visit(c);
    out.push(id);
  };
  for (const r of roots) visit(r);
  return out;
}

/** 0.625.0: what restoring `picked` from a secure folder's trash brings back.
 *  `nodes` is the trash's own tree (buildSecureTree over the deleted notes'
 *  headers, so a deleted note whose parent isn't in the trash is a top-level
 *  group there). Each picked note comes back with every deleted note under it
 *  and, when it was inside deleted notes, those notes too, up to the first one
 *  whose parent isn't in the trash: a note can't come back without the note it
 *  was in, and putting it somewhere else would mean re-sealing it (a restore
 *  is a byte-for-byte move, like the delete). The ancestors come back without
 *  their other deleted notes.
 *  `ids` is deepest first (the order trashNotes records; restoreNotes reverses
 *  it, so parents land before their children), each once. `ancestors` counts
 *  the notes that come back only as the chain above a picked note. Ids not in
 *  the trash tree are skipped. */
export function secureTrashRestorePlan(nodes: ReadonlyMap<string, SecureTreeNode>, picked: readonly string[]): { ids: string[]; ancestors: number } {
  const inside = new Set(secureSubtreeIds(nodes, picked));
  const anc = new Set<string>();
  for (const id of picked) {
    if (id === ROOT_ID || !nodes.has(id)) continue;
    // The tree has no cycles left (buildSecureTree broke them), and a chain
    // can't be longer than the tree; bounded anyway.
    let p = nodes.get(id)!.parent;
    for (let i = 0; p && p !== ROOT_ID && nodes.has(p) && i < nodes.size; i++) {
      if (!inside.has(p)) anc.add(p);
      p = nodes.get(p)!.parent;
    }
  }
  const depth = (id: string): number => {
    let d = 0;
    let p = nodes.get(id)?.parent;
    for (; p && p !== ROOT_ID && nodes.has(p) && d < nodes.size; d++) p = nodes.get(p)!.parent;
    return d;
  };
  const ids = [...inside, ...anc];
  const depths = new Map(ids.map((id) => [id, depth(id)]));
  ids.sort((a, b) => (depths.get(b)! - depths.get(a)!) || a.localeCompare(b));
  return { ids, ancestors: anc.size };
}

/** Gap between consecutive positions, so a note can later be put between two
 *  others without renumbering its siblings. */
export const SECURE_POSITION_STEP = 1024;

/** The position for a new note added at the END of `siblings` (pass the
 *  siblings as SHOWN, i.e. the tree's children, so notes moved to ROOT by the
 *  rules above count too). Undefined when any sibling has no position: those
 *  sort after every positioned note, by created time, so a new note with no
 *  position (and a created time of now) is the one that lands last. */
export function nextSecurePosition(siblings: readonly SecureTreeEntry[]): number | undefined {
  let max = 0;
  for (const s of siblings) {
    const p = posOf(s);
    if (p === Infinity) return undefined;
    if (p > max) max = p;
  }
  return max + SECURE_POSITION_STEP;
}
