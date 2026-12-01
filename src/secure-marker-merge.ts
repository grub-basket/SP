/** 0.619.0 — the secure-folder marker survives a sync between two devices
 *  (secure folders step 4a; design docs/secure-folders-design.md §12).
 *
 *  THE BUG (0.617.1 review). The marker lives at `folderEncPrefs[f].secure`,
 *  and `folderEncPrefs` is merged across devices as ONE value: "we didn't touch
 *  it, the file did, take the file's". If device A marks folder X secure and
 *  device B saves an unrelated folder pref before A's file reached it, B's
 *  copy of the whole map (without X's marker) can win. X keeps its key but
 *  loses its marker, so it acts as a lockable folder, and the hold that stops
 *  plain notes being written into it is gone on every device.
 *
 *  THE PROVISION. Modelled on folder icons (0.607.0, folder-icon-merge.ts):
 *  every marker change is recorded as a STAMP in `secureMarkerStamps`:
 *  folder → { t: when, marker: the marker it was set to, or null for
 *  "removed", plus `was`: the key id a removal removed }. Two copies merge
 *  folder by folder and the later stamp wins; a marker merely missing from a
 *  copy, with no newer stamp, is NOT a removal. `folderEncPrefs[f].secure`
 *  stays the one place every reader looks: after each merge the result is
 *  written back into it. That also keeps 0.617/0.618 builds reading the right
 *  thing. The per-key settings rules compare `folderEncPrefs` WITHOUT its
 *  markers (`prefsKeySansMarkers`), so the markers are decided here only.
 *
 *  Where markers differ from icons, always toward the HELD direction (an icon
 *  can safely go either way; a marker that vanishes lets plain notes in):
 *  - A REMOVAL ONLY REMOVES THE KEY IT SAW (`was`). A newer marker with another
 *    key id is never removed by it, whatever the clocks say (second blind
 *    review, 2026-11-25: a device whose clock ran an hour fast removed a
 *    leftover marker, and its removal beat a NEW secure folder made with that
 *    name on another device a minute later).
 *  - INSIDE ONE COPY, a map and stamps that disagree resolve to the held
 *    direction (`cleanMarkerState`, first blind review): an older build that
 *    doesn't stamp changes the map and carries the stamps through.
 *  The stamping, the 180-day life of a removal record and the merge's tie
 *  rules are the icon merge's, rewritten here because the stamps carry `was`.
 *
 *  Removals: forgetting a leftover marker, the rollback of a failed create and
 *  the old path of a renamed folder all become removal stamps, so they reach
 *  the other devices, and a stale copy (or a stale map beside the removal)
 *  can't bring back the marker they removed. A device offline past the
 *  record's 180 days can; that's the safe direction: a marker holds, it never
 *  lets plain notes in.
 *
 *  Pure / DOM-free so it is unit-tested (scripts/tests/secure-marker-merge.test.ts). */
import { ICON_CLEAR_TTL_MS } from "./folder-icon-merge";
import type { SecureKeySaved, SecureMarker } from "./secure-folder-rules";

/** A removal record is kept this long (the same as folder icons' clears). */
export const MARKER_REMOVAL_TTL_MS = ICON_CLEAR_TTL_MS;

/** One recorded marker change, as stored in `settings.secureMarkerStamps`.
 *  `was` (removals only): the key id of the marker that was removed. */
export interface SecureMarkerStamp { t: number; marker: SecureMarker | null; was?: string }
export type SecureMarkerStamps = Record<string, SecureMarkerStamp>;

/** folder → canonical marker string (see `canonicalMarker`). */
export type MarkerMap = Record<string, string>;
/** A stamp in merge form: `icon` = the canonical marker, or null (removed). */
export interface MarkerStampM { t: number; icon: string | null; was?: string }
export type MarkerStampsM = Record<string, MarkerStampM>;
/** One copy's markers and stamps, cleaned. */
export interface MarkerState { icons: MarkerMap; stamps: MarkerStampsM }

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** The canonical string for a marker, or null when it isn't one (no key id).
 *  Fixed field order, unknown fields dropped, so the same marker gives the
 *  same string on every device. A `keySaved` that isn't well formed is left
 *  out (the reminder then runs again: the harmless direction). */
export function canonicalMarker(raw: unknown): string | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const m = raw as { keyId?: unknown; keySaved?: unknown };
  const keyId = str(m.keyId);
  if (!keyId) return null;
  const out: { keyId: string; keySaved?: SecureKeySaved } = { keyId };
  const ks = m.keySaved as { keyId?: unknown; how?: unknown; at?: unknown } | undefined;
  if (ks && typeof ks === "object") {
    const kId = str(ks.keyId);
    const at = typeof ks.at === "string" ? ks.at : null;
    if (kId && at !== null && (ks.how === "checked" || ks.how === "skipped")) out.keySaved = { keyId: kId, how: ks.how, at };
  }
  return JSON.stringify(out);
}

/** The marker a canonical string stands for, or null if it isn't one. */
export function parseMarker(s: string): SecureMarker | null {
  try {
    const v = JSON.parse(s) as unknown;
    const c = canonicalMarker(v);
    return c === null ? null : (JSON.parse(c) as SecureMarker);
  } catch { return null; }
}

/** The key id inside a canonical marker string. */
function keyIdOf(canon: string): string | null {
  return parseMarker(canon)?.keyId ?? null;
}

/** The markers in a `folderEncPrefs` map. A marker that isn't well formed is
 *  left out, and `applyMarkerState` never touches such a folder, so it keeps
 *  holding (secureFolderOf treats any truthy `secure` as a hold). */
export function markerMapOf(prefs: unknown): MarkerMap {
  const out: MarkerMap = {};
  if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) return out;
  for (const [f, p] of Object.entries(prefs as Record<string, unknown>)) {
    if (!p || typeof p !== "object") continue;
    const c = canonicalMarker((p as { secure?: unknown }).secure);
    if (c !== null) out[f] = c;
  }
  return out;
}

/** Stored stamps → well-formed merge stamps. A stamp whose marker is malformed
 *  is DROPPED (never read as a removal), so are bad times, and a removal record
 *  older than `MARKER_REMOVAL_TTL_MS`. Set stamps never expire. */
export function cleanMarkerStamps(raw: unknown, now: number): MarkerStampsM {
  const out: MarkerStampsM = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [f, s] of Object.entries(raw as Record<string, unknown>)) {
    if (!s || typeof s !== "object") continue;
    const t = (s as { t?: unknown }).t;
    if (typeof t !== "number" || !Number.isFinite(t) || t <= 0) continue;
    const m = (s as { marker?: unknown }).marker;
    if (m === null) {
      if (now - t >= MARKER_REMOVAL_TTL_MS) continue;
      const was = str((s as { was?: unknown }).was);
      out[f] = was ? { t, icon: null, was } : { t, icon: null };
      continue;
    }
    const c = canonicalMarker(m);
    if (c !== null) out[f] = { t, icon: c };
  }
  return out;
}

/** One copy (a `folderEncPrefs` map + its stamps), made consistent.
 *
 *  A 0.619+ build writes a marker and its stamp together, so in one copy they
 *  agree. They disagree only when the copy was written by a build that doesn't
 *  stamp (0.617/0.618: it changes `folderEncPrefs` and carries the stamps
 *  through untouched) or when a sync put one device's `folderEncPrefs` next to
 *  another device's stamps. The rules (blind review, 2026-11-25):
 *  - the map lacks a marker its stamp has: the stamp's marker stands (a stale
 *    map, or a 0.618 removal, which then doesn't stick);
 *  - the map has any other marker than its stamp says (a removal, a different
 *    key id, a different keySaved): the map's marker stands, stamped as changed
 *    now. This is a 0.618 device making a folder secure again, giving it a new
 *    key, or renaming it back to a path whose removal record names the SAME
 *    key (so "same key as the removal = a stale map" would be wrong too);
 *    going by the stamp would take the folder off the hold on every device.
 *    The cost: in a mixed copy, a stale map can undo a removal, a newer key id
 *    or a keySaved made elsewhere (see docs/security-findings.md 0.619.0). */
export function cleanMarkerState(rawPrefs: unknown, rawStamps: unknown, now: number): MarkerState {
  return cleanFrom(markerMapOf(rawPrefs), cleanMarkerStamps(rawStamps, now), now);
}
function cleanFrom(mirror: MarkerMap, stamps: MarkerStampsM, now: number): MarkerState {
  const icons: MarkerMap = {};
  const out: MarkerStampsM = {};
  for (const f of [...new Set([...Object.keys(mirror), ...Object.keys(stamps)])].sort()) {
    const m = mirror[f];
    const s = stamps[f];
    if (!s) { if (m !== undefined) icons[f] = m; continue; }          // untimed
    if (m === undefined || m === s.icon) {                              // agree, or the map lacks it
      out[f] = s;
      if (s.icon !== null) icons[f] = s.icon;
      continue;
    }
    icons[f] = m;
    out[f] = { t: Math.max(now, s.t + 1), icon: m };
  }
  return { icons, stamps: out };
}

/** Stamp every folder whose marker differs between `base` (as of our last
 *  merge) and `live` (the settings now) as changed `now`, always later than
 *  its previous stamp (this device's clock may be behind). A removal records
 *  the key id it removed. Returns `stamps` itself when nothing changed. */
export function stampMarkerEdits(base: MarkerMap, live: MarkerMap, stamps: MarkerStampsM, now: number): MarkerStampsM {
  let out = stamps;
  for (const f of new Set([...Object.keys(base), ...Object.keys(live)])) {
    if (base[f] === live[f]) continue;
    if (out === stamps) out = { ...stamps };
    const prev = stamps[f]?.t;
    const t = Math.max(now, (typeof prev === "number" && Number.isFinite(prev) ? prev : 0) + 1);
    const v = live[f];
    if (v !== undefined) { out[f] = { t, icon: v }; continue; }
    const was = keyIdOf(base[f]);
    out[f] = was ? { t, icon: null, was } : { t, icon: null };
  }
  return out;
}

/** Merge two CLEANED copies folder by folder. The later stamp wins; a folder
 *  merely missing from one side (no newer stamp) is never removed; two
 *  different markers at the same moment pick the same one everywhere. And a
 *  removal never removes a marker with ANOTHER key id than the one it removed
 *  (`was`): that marker wins, at the later of the two times. Symmetric
 *  (merge(a, b) = merge(b, a)) and idempotent. Keys come out sorted. */
export function mergeMarkerStates(a: MarkerState, b: MarkerState): MarkerState {
  const keys = new Set([
    ...Object.keys(a.icons), ...Object.keys(a.stamps),
    ...Object.keys(b.icons), ...Object.keys(b.stamps),
  ]);
  const icons: MarkerMap = {};
  const stamps: MarkerStampsM = {};
  for (const f of [...keys].sort()) {
    const sa = a.stamps[f], sb = b.stamps[f];
    const ta = sa?.t ?? 0, tb = sb?.t ?? 0;
    const va = a.icons[f], vb = b.icons[f];
    let v: string | undefined;
    let was: string | undefined;
    let loser: string | undefined;                     // the other side's marker, when one side won on time
    if (ta > tb) { v = va; loser = vb; if (va === undefined) was = sa?.was; }
    else if (tb > ta) { v = vb; loser = va; if (vb === undefined) was = sb?.was; }
    else if (va === undefined && vb === undefined) was = pickWas(sa?.was, sb?.was);
    else if (va === undefined) v = vb;                  // absence without a newer stamp never removes
    else if (vb === undefined) v = va;
    else v = va >= vb ? va : vb;                        // same moment, two markers: the same pick everywhere
    if (v === undefined && was !== undefined && loser !== undefined && keyIdOf(loser) !== was) {
      v = loser;                                        // the removal was of another key
      was = undefined;
    }
    const t = Math.max(ta, tb);
    if (t > 0) stamps[f] = v !== undefined ? { t, icon: v } : was !== undefined ? { t, icon: null, was } : { t, icon: null };
    if (v !== undefined) icons[f] = v;
  }
  return { icons, stamps };
}

/** Two removals at the same moment: keep the narrower record (one that names
 *  a key over one that doesn't), the same pick on every device. */
function pickWas(a: string | undefined, b: string | undefined): string | undefined {
  if (a === undefined) return b;
  if (b === undefined) return a;
  return a >= b ? a : b;
}

/** Order-insensitive identity of a state. */
export function markerStateKey(s: MarkerState): string {
  const keys = (r: Record<string, unknown>): string[] => Object.keys(r).sort();
  return JSON.stringify([
    keys(s.icons).map((f) => [f, s.icons[f]]),
    keys(s.stamps).map((f) => [f, s.stamps[f].t, s.stamps[f].icon, s.stamps[f].was ?? null]),
  ]);
}

/** Merge stamps → what `settings.secureMarkerStamps` stores. */
export function storedStamps(st: MarkerStampsM): SecureMarkerStamps {
  const out: SecureMarkerStamps = {};
  for (const f of Object.keys(st).sort()) {
    const s = st[f];
    if (s.icon === null) { out[f] = s.was !== undefined ? { t: s.t, marker: null, was: s.was } : { t: s.t, marker: null }; continue; }
    const m = parseMarker(s.icon);
    if (m) out[f] = { t: s.t, marker: m };
  }
  return out;
}

/** Order-insensitive identity of stored stamps (raw settings allowed; nothing
 *  is expired here, so a junk or expired entry still reads as a difference
 *  and gets replaced by the clean result). */
export function storedStampsKey(raw: unknown): string {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return "[]";
  return JSON.stringify(Object.keys(raw as Record<string, unknown>).sort().map((f) => {
    const s = (raw as Record<string, { t?: unknown; marker?: unknown; was?: unknown } | null>)[f];
    return [f, s?.t ?? null, s?.marker === null ? null : canonicalMarker(s?.marker) ?? "?", s?.was ?? null];
  }));
}

/** Identity of a copy AS STORED: its markers (from `folderEncPrefs`) and its
 *  stamps, uncleaned. Tells whether a file already carries a merge result
 *  exactly; comparing CLEANED copies misses a file whose map lost a marker its
 *  stamps still hold, and 0.618 builds read only the map. */
export function storedCopyKey(rawPrefs: unknown, rawStamps: unknown): string {
  return copyKey(markerMapOf(rawPrefs), rawStamps);
}
/** The same identity for a merge result, as it will be written. */
export function resultCopyKey(st: MarkerState): string {
  return copyKey(st.icons, storedStamps(st.stamps));
}
function copyKey(markers: MarkerMap, rawStamps: unknown): string {
  return JSON.stringify([Object.keys(markers).sort().map((f) => [f, markers[f]]), storedStampsKey(rawStamps)]);
}

/** `folderEncPrefs` with the well-formed markers left out, keys sorted: what
 *  the per-key settings rules compare to decide which device changed it. The
 *  markers are merged by their stamps instead, so a marker-only difference must
 *  never make a copy look edited (which would keep our whole map over another
 *  device's unrelated changes) or adopted. An entry left empty is dropped, so a
 *  marker-only entry and a missing one compare equal. */
export function prefsKeySansMarkers(v: unknown): string {
  if (!v || typeof v !== "object" || Array.isArray(v)) return JSON.stringify(v ?? null);
  const rec = v as Record<string, unknown>;
  const out: unknown[] = [];
  for (const f of Object.keys(rec).sort()) {
    const p = rec[f];
    if (!p || typeof p !== "object" || Array.isArray(p)) { out.push([f, p ?? null]); continue; }
    const pr = p as Record<string, unknown>;
    const keys = Object.keys(pr).filter((k) => !(k === "secure" && canonicalMarker(pr.secure) !== null)).sort();
    if (keys.length) out.push([f, keys.map((k) => [k, pr[k]])]);
  }
  return JSON.stringify(out);
}

/** Our copy: stamp what changed HERE since `base` (local edits: create,
 *  forget, rollback, rename, keySaved), THEN clean, so an edit made here gets
 *  its new stamp before the old stamp could override it (same order as
 *  reconcileFolderIcons). */
export function ourMarkerState(base: MarkerMap, livePrefs: unknown, rawStamps: unknown, now: number): MarkerState {
  const live = markerMapOf(livePrefs);
  return cleanFrom(live, stampMarkerEdits(base, live, cleanMarkerStamps(rawStamps, now), now), now);
}

/** Write a merge result into a `folderEncPrefs` map. Copy on write: returns
 *  the same object when nothing changes. Only folders the result names (a
 *  marker or a stamp) are touched: a stamped removal deletes `secure` (and the
 *  entry, if nothing else is left in it); a marker sets it unless the folder
 *  already holds the same marker (extra fields kept). */
export function applyMarkerState<P extends { secure?: SecureMarker }>(
  prefs: Record<string, P> | undefined, st: MarkerState,
): { prefs: Record<string, P>; changed: boolean } {
  const base: Record<string, P> = prefs ?? {};
  let out = base;
  const write = (f: string, v: P | undefined): void => {
    if (out === base) out = { ...base };
    if (v === undefined) delete out[f]; else out[f] = v;
  };
  for (const f of new Set([...Object.keys(st.icons), ...Object.keys(st.stamps)])) {
    const want = st.icons[f];
    const cur = base[f];
    const have = canonicalMarker(cur?.secure);
    if (want === undefined) {
      if (st.stamps[f]?.icon !== null) continue;            // no marker and no removal record: leave it alone
      if (have === null) continue;                          // already has none (a malformed one is left alone)
      const next = { ...cur } as P;
      delete next.secure;
      write(f, Object.keys(next).length ? next : undefined);
      continue;
    }
    if (have === want) continue;
    const m = parseMarker(want);
    if (!m) continue;
    write(f, { ...(cur ?? {}), secure: m } as P);
  }
  return { prefs: out, changed: out !== base };
}
