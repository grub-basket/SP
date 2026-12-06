/** 0.627.0 — a secure note's colour, task state and list pin (secure folders
 *  step 4d).
 *
 *  A plain note keeps these in its frontmatter (`color`, the `task` tag with
 *  `completed` / `completedAt`, `listPinned` / `listPinnedAt`). A secure note
 *  keeps the same keys in its sealed header (`tags` and `fm`), so the list
 *  reads them from the session's header index (memory only) and changes them
 *  with a header patch (SecureSession.changeHeaders). Same rules as the plain
 *  list (view.ts colorForNode / isTask / cmdToggleTask / cmdToggleComplete /
 *  cmdToggleListPin / hoistListPinned), with these differences:
 *  - completing never rolls a repeating task forward: secure notes have no
 *    due-date UI, so a `repeat` carried in from elsewhere is left alone and
 *    the note is simply marked complete;
 *  - unmarking a task drops `completedAt` too (the plain toggle leaves it);
 *  - a colour is accepted only as `#rgb` / `#rrggbb` / `#rrggbbaa`, on the way
 *    in AND on the way out (a header can come from another device or an old
 *    build: anything else is drawn as no colour).
 *
 *  Pure (no `obsidian` import): scripts/tests/secure-note-state.test.ts. */
import type { SecureNoteHeader } from "./secure-note-format";
import type { SecureHeaderPatch } from "./secure-header-patch";
import { secureNoteTags } from "./secure-tags";

export type SecurePinEdge = "top" | "bottom";

/** 0.632.0: what "Recolor across all Stashpads" did in secure folders.
 *  Counts only (the notice must never name a note). */
export interface SecureRecolorTally {
  /** Notes recoloured, in `folders` open secure folders. */
  notes: number;
  folders: number;
  /** Secure folders that were locked, so left as they were (unlocking them
   *  here would work). */
  locked: number;
  /** Secure folders that can't be opened here right now (their key isn't on
   *  this device, or secure folders are blocked until Obsidian restarts). */
  unavailable: number;
  /** Open secure folders where the change failed (each left as it was). */
  failed: number;
}

/** 0.632.0: the settings notice's words for a recolour's secure-folder part,
 *  or "" when there's nothing to say. Counts only. */
export function secureRecolorSummary(t: SecureRecolorTally): string {
  const n = (k: number, one: string, many: string): string => `${k} ${k === 1 ? one : many}`;
  const parts: string[] = [];
  if (t.notes) parts.push(`${n(t.notes, "note", "notes")} in ${n(t.folders, "open secure folder", "open secure folders")}`);
  if (t.locked) parts.push(`${n(t.locked, "locked secure folder was", "locked secure folders were")} left as ${t.locked === 1 ? "it was" : "they were"} (unlock and recolor again to change ${t.locked === 1 ? "it" : "them"})`);
  if (t.unavailable) parts.push(`${n(t.unavailable, "secure folder", "secure folders")} that can't be opened on this device right now kept ${t.unavailable === 1 ? "its" : "their"} colors`);
  if (t.failed) parts.push(`${n(t.failed, "secure folder", "secure folders")} couldn't be changed`);
  return parts.join("; ");
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const fmOf = (h: SecureNoteHeader | undefined | null): Record<string, unknown> =>
  (h && h.fm && typeof h.fm === "object" ? h.fm : {});

/** A colour this list draws and stores: `#rgb`, `#rrggbb` or `#rrggbbaa`. */
export function isSecureColor(c: unknown): c is string {
  return typeof c === "string" && HEX.test(c.trim());
}

/** The note's colour, or null (none, or not a colour this list draws). */
export function secureNoteColor(h: SecureNoteHeader | undefined | null): string | null {
  const raw = fmOf(h).color;
  return isSecureColor(raw) ? raw.trim() : null;
}

/** Tagged as a task: the `task` tag (any case) or the old `task: true`. */
export function secureIsTaskTagged(h: SecureNoteHeader | undefined | null): boolean {
  if (!h) return false;
  if ((h.tags ?? []).some((t) => typeof t === "string" && t.toLowerCase() === "task")) return true;
  return fmOf(h).task === true;
}

/** Drawn with a tick box: tagged as a task, or carrying a `completed` field
 *  (as the plain list does: ticking a plain note makes it one). */
export function secureShowsTick(h: SecureNoteHeader | undefined | null): boolean {
  if (!h) return false;
  return secureIsTaskTagged(h) || Object.prototype.hasOwnProperty.call(fmOf(h), "completed");
}

/** Marked complete. */
export function secureIsCompleted(h: SecureNoteHeader | undefined | null): boolean {
  return fmOf(h).completed === true;
}

/** Which end of its list the note is pinned to, or null. */
export function securePinEdge(h: SecureNoteHeader | undefined | null): SecurePinEdge | null {
  const v = fmOf(h).listPinned;
  if (v === true || v === "top") return "top";
  if (v === "bottom") return "bottom";
  return null;
}

/** When it was pinned (ms), 0 when not known. Orders pinned notes. */
export function securePinAt(h: SecureNoteHeader | undefined | null): number {
  const v = fmOf(h).listPinnedAt;
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : 0;
}

/** Set (a colour) or clear (null) the note's colour. Throws on anything that
 *  isn't a colour this list draws. */
export function secureColorPatch(color: string | null): SecureHeaderPatch {
  if (color === null) return { fm: { color: null } };
  if (!isSecureColor(color)) throw new Error("That isn't a color Stashpad can use.");
  return { fm: { color: color.trim() } };
}

/** Make the note a task (the `task` tag, an empty tick box unless it already
 *  has a `completed` value) or stop it being one (tag, `completed`,
 *  `completedAt` and the old `task: true` all go). */
export function secureTaskPatch(h: SecureNoteHeader | undefined | null, make: boolean): SecureHeaderPatch {
  if (make) {
    const has = Object.prototype.hasOwnProperty.call(fmOf(h), "completed");
    return { tagsAdd: ["task"], fm: { ...(has ? {} : { completed: false }), task: null } };
  }
  return { tagsRemove: ["task"], fm: { completed: null, completedAt: null, task: null } };
}

/** Tick (`on`) or untick. Ticking stamps `completedAt` with `nowIso`. */
export function secureCompletePatch(on: boolean, nowIso: string): SecureHeaderPatch {
  return on
    ? { fm: { completed: true, completedAt: nowIso } }
    : { fm: { completed: null, completedAt: null } };
}

/** Pin to `edge`, or unpin when it is already pinned there (pinning to the
 *  other end moves the pin, keeping when it was first pinned). */
export function secureListPinPatch(h: SecureNoteHeader | undefined | null, edge: SecurePinEdge, nowIso: string): { patch: SecureHeaderPatch; pinned: boolean } {
  if (securePinEdge(h) === edge) return { patch: { fm: { listPinned: null, listPinnedAt: null } }, pinned: false };
  const at = fmOf(h).listPinnedAt;
  const keep = typeof at === "string" && at !== "";
  return { patch: { fm: { listPinned: edge, ...(keep ? {} : { listPinnedAt: nowIso }) } }, pinned: true };
}

/** 0.628.0: what Find matches a note against (Sift: every word, any order):
 *  its title, its tags (as `#tag`, so "idea" and "#idea" both match) and,
 *  when given, its text. Memory only: built for one match, never kept. */
export function secureFindHaystack(h: SecureNoteHeader | undefined | null, body?: string): string {
  if (!h) return body ?? "";
  // 0.632.0: the #tags in the text count too (secureNoteTags).
  const tags = secureNoteTags(h).map((t) => `#${t}`);
  return [h.title ?? "", ...tags, body ?? ""].join(" ");
}

/** The rows of one list as shown: notes pinned to the top first, then the
 *  rest in their own order, then notes pinned to the bottom. Pinned notes
 *  are in the order they were pinned (ties keep their order in `ids`).
 *  `ids` unchanged (a copy) when nothing is pinned. */
export function hoistSecurePinned(ids: readonly string[], edgeOf: (id: string) => SecurePinEdge | null, atOf: (id: string) => number): string[] {
  const edges = new Map(ids.map((id) => [id, edgeOf(id)]));
  if (![...edges.values()].some((e) => e !== null)) return [...ids];
  const byAt = (list: string[]): string[] => list
    .map((id, i) => ({ id, i, at: atOf(id) }))
    .sort((a, b) => (a.at - b.at) || (a.i - b.i))
    .map((x) => x.id);
  const top = byAt(ids.filter((id) => edges.get(id) === "top"));
  const bottom = byAt(ids.filter((id) => edges.get(id) === "bottom"));
  const rest = ids.filter((id) => edges.get(id) === null);
  return [...top, ...rest, ...bottom];
}
