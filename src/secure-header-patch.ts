/** 0.626.0 — changing a secure note's sealed header (secure folders step 4d).
 *
 *  Moving, reordering, colouring, ticking or pinning a note in a plain folder
 *  writes its frontmatter (or the order sidecar). A secure note keeps all of
 *  that in its sealed header, so each of those actions is a PATCH of a few
 *  header fields, applied to the note as it is on disk when the change runs
 *  (SecureSession.changeHeaders), never to a copy read earlier. A patch also
 *  gives back its INVERSE (the values it replaced), which is what an undo
 *  writes back: field by field, so an undo of a colour doesn't undo a move
 *  made since.
 *
 *  The title, created time, id and links are never patched here.
 *  0.630.0: attached files are, by id (filesAdd / filesRemove); `attachments`
 *  follows `files` (the same ids, in the same order).
 *
 *  Pure (no `obsidian` import): scripts/tests/secure-header-patch.test.ts. */
import type { SecureNoteHeader } from "./secure-note-format";
import { SECURE_HEADER_OWNED_KEYS } from "./secure-note-format";
import { validateSecureFileRef, type SecureFileRef } from "./secure-file-format";
import { SECURE_POSITION_STEP, compareSecureSiblings, type SecureTreeEntry } from "./secure-tree";

/** What a patch may change. `position: null` removes the position (the note
 *  then sorts after positioned siblings, by created time). `fm` values: `null`
 *  removes the key. Tags are added / removed by name (case kept as given,
 *  matched without case). Files (0.630.0) are added at the end (one already
 *  on the note is left where it is) and removed by id. */
export interface SecureHeaderPatch {
  parent?: string;
  position?: number | null;
  tagsAdd?: string[];
  tagsRemove?: string[];
  fm?: Record<string, unknown>;
  filesAdd?: SecureFileRef[];
  filesRemove?: string[];
}

const sameTag = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** `fm` keys a patch may never set: the header holds them itself (or they
 *  would name other notes in the clear in an export), plus prototype keys. */
const FORBIDDEN_FM = new Set([...SECURE_HEADER_OWNED_KEYS, "title", "tags", "constructor", "prototype"]);

/** Whether `p` changes nothing. */
export function isEmptyPatch(p: SecureHeaderPatch): boolean {
  return p.parent === undefined && p.position === undefined
    && !(p.tagsAdd?.length) && !(p.tagsRemove?.length)
    && !(p.fm && Object.keys(p.fm).length)
    && !(p.filesAdd?.length) && !(p.filesRemove?.length);
}

/** Apply `p` to `h`. Returns the new header, the patch that puts back what it
 *  replaced (only for what actually changed), and whether anything changed.
 *  Throws on an `fm` key the header owns. `h` is not modified. */
export function applyHeaderPatch(h: SecureNoteHeader, p: SecureHeaderPatch): { next: SecureNoteHeader; inverse: SecureHeaderPatch; changed: boolean } {
  const next: SecureNoteHeader = { ...h, tags: [...(h.tags ?? [])], fm: { ...(h.fm ?? {}) } };
  const inverse: SecureHeaderPatch = {};
  if (p.parent !== undefined && p.parent !== h.parent) {
    inverse.parent = h.parent;
    next.parent = p.parent;
  }
  if (p.position !== undefined) {
    const was = typeof h.position === "number" && Number.isFinite(h.position) ? h.position : null;
    const want = typeof p.position === "number" && Number.isFinite(p.position) ? p.position : null;
    if (was !== want) {
      inverse.position = was;
      if (want === null) delete next.position; else next.position = want;
    }
  }
  const added: string[] = [];
  const removed: string[] = [];
  for (const t of p.tagsRemove ?? []) {
    const i = next.tags.findIndex((x) => sameTag(x, t));
    if (i < 0) continue;
    removed.push(next.tags[i]);
    next.tags.splice(i, 1);
  }
  for (const t of p.tagsAdd ?? []) {
    if (!t || next.tags.some((x) => sameTag(x, t))) continue;
    next.tags.push(t);
    added.push(t);
  }
  if (added.length) inverse.tagsRemove = added;
  if (removed.length) inverse.tagsAdd = removed;
  for (const [k, v] of Object.entries(p.fm ?? {})) {
    if (FORBIDDEN_FM.has(k)) throw new Error(`A secure note's “${k}” can't be changed this way.`);
    const had = Object.prototype.hasOwnProperty.call(h.fm ?? {}, k);
    const was = had ? (h.fm as Record<string, unknown>)[k] : null;
    const want = v === undefined ? null : v;
    if (JSON.stringify(was) === JSON.stringify(want)) continue;
    (inverse.fm ??= {})[k] = was;
    if (want === null) delete next.fm[k]; else next.fm[k] = want;
  }
  // 0.630.0: files. Removed first (by id), then added at the end; the inverse
  // puts back exactly what changed (a removed file comes back at the end).
  if (p.filesAdd?.length || p.filesRemove?.length) {
    const files = [...(h.files ?? [])];
    const gone: SecureFileRef[] = [];
    const came: string[] = [];
    for (const id of p.filesRemove ?? []) {
      const i = files.findIndex((f) => f.id === id);
      if (i < 0) continue;
      gone.push(files[i]);
      files.splice(i, 1);
    }
    for (const f of p.filesAdd ?? []) {
      const bad = validateSecureFileRef(f);
      if (bad) throw new Error(`Can't add that file: ${bad}.`);
      if (files.some((x) => x.id === f.id)) continue;
      files.push({ id: f.id, name: f.name, type: f.type, size: f.size, ...(f.web ? { web: f.web } : {}) });
      came.push(f.id);
    }
    if (gone.length || came.length) {
      if (files.length) next.files = files; else delete next.files;
      next.attachments = files.map((f) => f.id);
      if (came.length) inverse.filesRemove = came;
      if (gone.length) inverse.filesAdd = gone;
    }
  }
  const changed = !isEmptyPatch(inverse);
  return { next, inverse, changed };
}

/** Positions that put `movingId` at index `to` among `siblings` (as SHOWN,
 *  `movingId` included or not; it is taken out first, then inserted at `to`,
 *  clamped). Returns only the notes whose position changes: usually just the
 *  moving one (halfway between its new neighbours), or every sibling when one
 *  of them has no position or there is no room between two positions
 *  (renumbered SECURE_POSITION_STEP apart, keeping the shown order). */
export function secureReorderPositions(siblings: readonly SecureTreeEntry[], movingId: string, to: number,
  moving?: SecureTreeEntry): { id: string; position: number }[] {
  const me = moving ?? siblings.find((s) => s.id === movingId);
  if (!me) return [];
  const rest = siblings.filter((s) => s.id !== movingId);
  const at = Math.max(0, Math.min(rest.length, Math.floor(to)));
  const order = [...rest.slice(0, at), me, ...rest.slice(at)];
  const pos = (e: SecureTreeEntry | undefined): number | null =>
    e && typeof e.position === "number" && Number.isFinite(e.position) ? e.position : null;
  const allPositioned = rest.every((s) => pos(s) !== null);
  if (allPositioned) {
    const before = at > 0 ? pos(rest[at - 1])! : null;
    const after = at < rest.length ? pos(rest[at])! : null;
    let p: number | null = null;
    if (before === null && after === null) p = SECURE_POSITION_STEP;
    else if (before === null) p = after! - SECURE_POSITION_STEP;
    else if (after === null) p = before + SECURE_POSITION_STEP;
    else if (after - before > 1e-6) p = (before + after) / 2;
    if (p !== null) return pos(me) === p ? [] : [{ id: movingId, position: p }];
  }
  // Renumber in the new order. Only the ones whose number changes.
  const out: { id: string; position: number }[] = [];
  order.forEach((s, i) => {
    const p = (i + 1) * SECURE_POSITION_STEP;
    if (pos(s) !== p) out.push({ id: s.id, position: p });
  });
  return out;
}

/** 0.627.0: positions that put `movingId` at index `to` among `visible` (a
 *  subset of `base` in `base`'s order, such as the rows that aren't pinned),
 *  worked out over ALL of `base`: the note goes just before the visible note
 *  it lands in front of (or just after the last one), and when siblings have
 *  to be renumbered, every one is, hidden ones included. (Working over
 *  `visible` alone left a hidden sibling without a position, or gave the
 *  moved note the same position as a hidden one: blind review.) */
export function secureReorderAmong(base: readonly SecureTreeEntry[], visible: readonly string[], movingId: string, to: number): { id: string; position: number }[] {
  const others = visible.filter((v) => v !== movingId);
  if (!others.length || !base.some((b) => b.id === movingId)) return [];
  const without = base.filter((b) => b.id !== movingId);
  const at = Math.max(0, Math.min(others.length, Math.floor(to)));
  const baseAt = at < others.length
    ? without.findIndex((b) => b.id === others[at])
    : without.findIndex((b) => b.id === others[others.length - 1]) + 1;
  if (baseAt < 0 || (at === others.length && baseAt === 0)) return [];
  return secureReorderPositions(base, movingId, baseAt);
}

/** Siblings sorted as the tree shows them (position, created, id). */
export function sortedSiblings<T extends SecureTreeEntry>(list: readonly T[]): T[] {
  return [...list].sort(compareSecureSiblings);
}
