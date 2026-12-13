/** Unsent drafts follow a renamed or moved folder (0.653.39, phase 2 review (m)
 *  round 12 M1). Pure: no vault, no settings object. */
import type { ComposerDraft } from "./types";

type Remap = (p: string | null | undefined) => string | null;
type AppendTargetRecord = { path?: string; folder?: string };

/** The three path-keyed records after `remap` (old path → new path, or null when
 *  it isn't in the moved folder), or null when nothing in them moved. When both
 *  the old and the new path have an entry, the new path's own one stays. */
export function remapDrafts<A extends AppendTargetRecord, S>(
  cur: { drafts?: Record<string, ComposerDraft>; append?: Record<string, A>; sent?: Record<string, S> },
  remap: Remap,
): { drafts: Record<string, ComposerDraft>; append: Record<string, A>; sent: Record<string, S> } | null {
  let moved = false;
  const at = (p: string | undefined): string | undefined => {
    const n = p ? remap(p) : null;
    if (n === null) return p;
    moved = true;
    return n;
  };
  const drafts: Record<string, ComposerDraft> = {};
  for (const [id, d] of Object.entries(cur.drafts ?? {})) {
    const was: boolean = moved;
    moved = false;
    if (!d || typeof d !== "object") { drafts[id] = d; moved = was; continue; }
    const next: ComposerDraft = { ...d, folder: at(d.folder) ?? d.folder };
    if (d.edit) next.edit = { ...d.edit, path: at(d.edit.path) ?? d.edit.path };
    if (d.replyTo) next.replyTo = { ...d.replyTo, path: at(d.replyTo.path) ?? d.replyTo.path };
    drafts[id] = moved ? { ...next, modified: (d.modified ?? 0) + 1 } : d;
    moved = moved || was;
  }
  const keys = <V>(rec: Record<string, V> | undefined, value: (v: V) => V): Record<string, V> => {
    const out: Record<string, V> = {};
    const fromOld: Array<[string, V]> = [];
    for (const [k, v] of Object.entries(rec ?? {})) {
      const n = at(k) ?? k;
      if (n === k) out[k] = value(v); else fromOld.push([n, value(v)]);
    }
    for (const [k, v] of fromOld) if (!Object.prototype.hasOwnProperty.call(out, k)) out[k] = v;
    return out;
  };
  const append = keys(cur.append, (t) => (t && typeof t === "object" ? { ...t, ...(t.path ? { path: at(t.path) } : {}), ...(t.folder ? { folder: at(t.folder) } : {}) } : t));
  const sent = keys(cur.sent, (v) => v);
  return moved ? { drafts, append, sent } : null;
}

/** 0.653.41 (review (m) r13 M4): where `folder` is now, after the folder moves
 *  made since, oldest first. */
export function followMoves(folder: string, moves: ReadonlyArray<readonly [from: string, to: string]>): string {
  let at = folder.replace(/\/+$/, "");
  let moved = false;
  for (const [from, to] of moves) {
    if (at === from) { at = to; moved = true; }
    else if (at.startsWith(from + "/")) { at = to + at.slice(from.length); moved = true; }
  }
  return moved ? at : folder;
}
