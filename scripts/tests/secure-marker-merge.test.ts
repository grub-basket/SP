/* Pure tests for src/secure-marker-merge.ts (0.619.0: the secure-folder marker
 * across synced devices). The merge itself is folder-icon-merge.ts's, which has
 * its own tests; these cover the marker conversion, the write-back and the
 * device scenarios the 0.617.1 review described. */
import {
  applyMarkerState, canonicalMarker, cleanMarkerStamps, cleanMarkerState, markerMapOf, markerStateKey,
  mergeMarkerStates, ourMarkerState, parseMarker, prefsKeySansMarkers, resultCopyKey, storedCopyKey,
  storedStamps, storedStampsKey,
} from "../../src/secure-marker-merge";
import { ICON_CLEAR_TTL_MS } from "../../src/folder-icon-merge";
import { secureFolderOf } from "../../src/secure-folder-rules";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const NOW = 1_800_000_000_000;
const K1 = "k1aaaaaaaaaaaaaa", K2 = "k2bbbbbbbbbbbbbb";
const mk = (keyId: string, saved?: "checked" | "skipped") =>
  saved ? { keyId, keySaved: { keyId, how: saved, at: "2026-11-25T10:00:00.000Z" } } : { keyId };
const set = (t: number, marker: unknown) => ({ t, marker });
const gone = (t: number) => ({ t, marker: null });
const st = (prefs: unknown, stamps: unknown, now = NOW) => cleanMarkerState(prefs, stamps, now);
/** The whole flow a save runs: our copy (stamped since `base`) merged with the
 *  file's copy, then written back into whatever folderEncPrefs ended up as. */
function save(base: Record<string, string>, oursPrefs: Record<string, any>, oursStamps: unknown,
  diskPrefs: Record<string, any>, diskStamps: unknown, adoptedPrefs: Record<string, any>, now = NOW) {
  const ours = ourMarkerState(base, oursPrefs, oursStamps, now);
  const result = mergeMarkerStates(ours, st(diskPrefs, diskStamps, now));
  return { result, ...applyMarkerState(adoptedPrefs, result), stamps: storedStamps(result.stamps) };
}

// Canonical form: same marker, same string, whatever the field order or extras.
{
  const a = canonicalMarker({ keyId: K1, keySaved: { at: "x", how: "checked", keyId: K1 } });
  const b = canonicalMarker({ keySaved: { keyId: K1, how: "checked", at: "x" }, keyId: K1, extra: 1 });
  __eq(a, b, "field order and unknown fields don't change the canonical string");
  __eq(canonicalMarker({ keyId: "" }), null, "no key id = not a marker");
  __eq(canonicalMarker(true), null, "a bare true is not a marker");
  __eq(canonicalMarker({ keyId: K1, keySaved: { keyId: K1, how: "maybe", at: "x" } }), JSON.stringify({ keyId: K1 }),
    "a malformed keySaved is left out (the reminder runs again)");
  __eq(parseMarker(canonicalMarker(mk(K1, "skipped"))!), mk(K1, "skipped"), "parse(canonical(m)) = m");
  __eq(parseMarker("not json"), null, "junk doesn't parse");
}

// THE BUG (0.617.1): device A marks X secure; device B, which hasn't seen that,
// saves an unrelated folder pref. B's whole folderEncPrefs map lands in the file
// (or A adopts it, as "we didn't touch it, the file did"). X must keep its marker.
{
  const aPrefs = { X: { secure: mk(K1) }, Y: { encryptContent: false } };
  const aStamps = { X: set(NOW - 5000, mk(K1)) };
  const bPrefs = { Y: { encryptContent: true } };                 // B's stale map, no X marker, no stamps
  // On A: A's map is clean, so the loop adopts B's map wholesale; the write-back restores X.
  const onA = save(markerMapOf(aPrefs), aPrefs, aStamps, bPrefs, {}, bPrefs);
  __eq(onA.prefs, { Y: { encryptContent: true }, X: { secure: mk(K1) } }, "A: X's marker comes back on top of B's adopted map, B's Y pref kept");
  __assert(secureFolderOf("X/note.md", onA.prefs) === "X", "A: the hold applies to X again");
  // On B: B's own map is dirty (its Y edit), so B keeps its map; A's file brings the stamp.
  const onB = save(markerMapOf({ Y: { encryptContent: false } }), bPrefs, {}, aPrefs, aStamps, bPrefs);
  __eq(onB.prefs, { Y: { encryptContent: true }, X: { secure: mk(K1) } }, "B: X's marker arrives from A's stamp");
  __eq(onB.stamps, { X: { t: NOW - 5000, marker: mk(K1) } }, "B: and B now carries the stamp too");
  // The same with an untimed marker (made by 0.617/0.618, before stamps existed).
  const untimed = save(markerMapOf(aPrefs), aPrefs, {}, bPrefs, {}, bPrefs);
  __eq(untimed.prefs.X, { secure: mk(K1) }, "an untimed marker missing from the other copy is kept, not removed");
}

// A marker missing from a stale copy is never a removal; a stamped removal is.
{
  const ours = st({ X: { secure: mk(K1) } }, { X: set(NOW - 10, mk(K1)) });
  __eq(mergeMarkerStates(ours, st({}, {})).icons, markerMapOf({ X: { secure: mk(K1) } }), "an empty copy removes nothing");
  __eq(mergeMarkerStates(ours, st(undefined, undefined)).icons, markerMapOf({ X: { secure: mk(K1) } }), "a copy with no keys at all removes nothing");
  const forgotten = st({ X: {} }, { X: gone(NOW) });
  const m = mergeMarkerStates(ours, forgotten);
  __eq(m.icons, {}, "a newer removal record removes the marker");
  __eq(mergeMarkerStates(forgotten, ours), m, "symmetric");
  __eq(mergeMarkerStates(m, ours), m, "merging again changes nothing");
  // ...and a stale copy can't bring it back afterwards.
  __eq(mergeMarkerStates(m, st({ X: { secure: mk(K1) } }, {})).icons, {}, "an untimed stale marker can't undo a removal");
  __eq(mergeMarkerStates(m, st({ X: { secure: mk(K1) } }, { X: set(NOW - 10, mk(K1)) })).icons, {}, "nor an older stamped one");
}

// Write-back: removal deletes only `secure`; other prefs stay; an empty entry goes.
{
  const result = st({}, { X: gone(NOW), Z: gone(NOW) });
  const r = applyMarkerState({ X: { secure: mk(K1), encryptContent: true }, Z: { secure: mk(K2) } } as Record<string, any>, result);
  __eq(r.prefs, { X: { encryptContent: true } }, "removal keeps X's other prefs, drops Z's now-empty entry");
  __assert(r.changed, "reported as a change");
  const same = { X: { secure: { ...mk(K1), future: 1 }, archive: true } } as Record<string, any>;
  const r2 = applyMarkerState(same, st({ X: { secure: mk(K1) } }, { X: set(NOW, mk(K1)) }));
  __assert(r2.prefs === same && !r2.changed, "same marker already there: the very same object back, extras kept");
  const r3 = applyMarkerState(undefined, st({}, {}));
  __eq(r3.prefs, {}, "no prefs + nothing to apply = empty map");
  __assert(!r3.changed, "and no change");
}

// Malformed markers and stamps: left alone, never read as a removal.
{
  const prefs = { X: { secure: { nope: 1 } }, Y: { secure: true } } as Record<string, any>;
  __eq(markerMapOf(prefs), {}, "malformed markers aren't in the map");
  __assert(secureFolderOf("X/a.md", prefs) === "X", "…but they still hold (any truthy secure holds)");
  const r = applyMarkerState(prefs, st({}, { X: gone(NOW) }));
  __assert(r.prefs === prefs, "a removal record doesn't touch a malformed marker");
  __eq(cleanMarkerStamps({ X: { t: NOW, marker: { nope: 1 } }, Y: { t: NOW, marker: null } }, NOW), { Y: { t: NOW, icon: null } },
    "a stamp with a malformed marker is DROPPED, not turned into a removal");
  __eq(cleanMarkerStamps({ X: { t: "soon", marker: mk(K1) }, Y: { t: -1, marker: null }, Z: null }, NOW), {}, "bad times and junk dropped");
}

// Inside ONE copy, a map and stamps that disagree (written by a 0.617/0.618
// build that carries the stamps through, or mixed from two devices by a sync)
// resolve to the HELD direction.
{
  __eq(st({}, { X: set(NOW, mk(K1)) }).icons, markerMapOf({ X: { secure: mk(K1) } }), "a stamp brings back a marker its copy's map dropped");
  const changed = st({ X: { secure: mk(K2) } }, { X: set(NOW - 9, mk(K1)) }, NOW);
  __eq(changed.icons.X, canonicalMarker(mk(K2)), "the map's marker stands over a stamp naming another one");
  __eq(changed.stamps.X, { t: NOW, icon: canonicalMarker(mk(K2)) }, "…stamped as changed now");
  const reAdded = st({ X: { secure: mk(K2) } }, { X: gone(NOW - 9) }, NOW);
  __eq(reAdded.icons.X, canonicalMarker(mk(K2)), "a marker beside a removal stamp stands (held direction)");
  __eq(st({ X: { secure: mk(K2) } }, { X: gone(NOW + 50) }, NOW).stamps.X.t, NOW + 51, "…and its time is after the removal's, even with this clock behind");
}

// Blind review 2026-11-25, finding 1: a 0.618 device makes a folder secure again
// after a 0.619 device removed its marker (or gives it a new key). 0.618 carries
// the old stamps through. The new marker must win, not the old stamp.
{
  const macBase = markerMapOf({});
  const macStamps = { X: gone(NOW - 1000) };                                    // the Mac forgot X
  const phoneFile = { prefs: { X: { secure: mk(K2) } }, stamps: { X: gone(NOW - 1000) } }; // 0.618 re-made X, stamps untouched
  const onMac = save(macBase, {}, macStamps, phoneFile.prefs, phoneFile.stamps, phoneFile.prefs);
  __eq(onMac.prefs.X?.secure, mk(K2), "finding 1: the re-made marker survives on the Mac");
  __assert(secureFolderOf("X/n.md", onMac.prefs) === "X", "finding 1: X stays on hold");
  // Variant: the Mac had an older set stamp for K1; the phone replaced it with K2.
  const onMac2 = save(markerMapOf({ X: { secure: mk(K1) } }), { X: { secure: mk(K1) } }, { X: set(NOW - 1000, mk(K1)) },
    { X: { secure: mk(K2) } }, { X: set(NOW - 1000, mk(K1)) }, { X: { secure: mk(K2) } });
  __eq(onMac2.prefs.X?.secure, mk(K2), "finding 1 variant: the phone's new key id wins over the carried stamp");
  // An old build's REMOVAL (its map lacks X, the stamp still says set) doesn't stick: held direction.
  const onMac3 = save(markerMapOf({ X: { secure: mk(K1) } }), { X: { secure: mk(K1) } }, { X: set(NOW - 1000, mk(K1)) },
    {}, { X: set(NOW - 1000, mk(K1)) }, {});
  __eq(onMac3.prefs.X?.secure, mk(K1), "a 0.618 removal doesn't stick (the folder stays held)");
}

// Second blind review: a removal only removes the key it saw. Device D (clock an
// hour fast) forgets X's leftover marker k1; a minute later device A, which
// hasn't seen that, makes X secure again with a new key k2. D's removal is
// "later" by the clocks, but it must not remove k2.
{
  const HOUR = 3_600_000;
  const gWas = (t: number, was: string) => ({ t, marker: null, was });
  const d = st({}, { X: gWas(NOW + HOUR, K1) });
  const a = st({ X: { secure: mk(K2) } }, { X: set(NOW + 60_000, mk(K2)) });
  const m = mergeMarkerStates(d, a);
  __eq(m.icons.X, canonicalMarker(mk(K2)), "clock skew: the removal of k1 doesn't remove the new k2");
  __eq(m.stamps.X, { t: NOW + HOUR, icon: canonicalMarker(mk(K2)) }, "…and k2 carries the later time, so it wins everywhere after");
  __eq(mergeMarkerStates(a, d), m, "symmetric");
  __eq(mergeMarkerStates(m, d), m, "idempotent against the removal");
  __eq(mergeMarkerStates(m, a), m, "idempotent against the marker");
  // The same key: the removal wins as before.
  const staleK1 = st({ X: { secure: mk(K1) } }, { X: set(NOW, mk(K1)) });
  __eq(mergeMarkerStates(d, staleK1).icons, {}, "a removal of k1 removes a stale k1 marker");
  // A local forget records the key, and the whole flow keeps a new key made elsewhere.
  const forgot = ourMarkerState(markerMapOf({ X: { secure: mk(K1) } }), {}, { X: set(NOW - 10, mk(K1)) }, NOW + HOUR);
  __eq(forgot.stamps.X, { t: NOW + HOUR, icon: null, was: K1 }, "a local forget records the key id it removed");
  __eq(storedStamps(forgot.stamps).X, { t: NOW + HOUR, marker: null, was: K1 }, "…and stores it");
  __eq(cleanMarkerStamps(storedStamps(forgot.stamps), NOW).X, forgot.stamps.X, "…and reads it back");
  // Inside one copy, a map marker beside a removal stands EVEN WITH THE SAME KEY:
  // a 0.619 device renames X away (removal of k1 at X), a 0.618 device renames it
  // back (its map has X:k1 again, stamps carried through). X must stay held.
  __eq(st({ X: { secure: mk(K1) } }, { X: gWas(NOW, K1) }, NOW).icons.X, canonicalMarker(mk(K1)), "renamed back on 0.618: the same-key marker stands");
  __eq(st({ X: { secure: mk(K2) } }, { X: gWas(NOW, K1) }).icons.X, canonicalMarker(mk(K2)), "a map marker with another key: it stands");
  // Two removals at the same moment: the same pick from either side.
  const r1 = st({}, { X: gWas(NOW, K1) }), r2 = st({}, { X: gWas(NOW, K2) });
  __eq(mergeMarkerStates(r1, r2), mergeMarkerStates(r2, r1), "tied removals: same pick from either side");
}

// Finding 2: "is the file behind?" is judged on the copy AS STORED, so a file
// whose map lost a marker its stamps still hold gets written back (0.618
// readers look only at the map).
{
  const result = st({ X: { secure: mk(K1) } }, { X: set(NOW, mk(K1)) });
  __assert(storedCopyKey({}, { X: set(NOW, mk(K1)) }) !== resultCopyKey(result), "map lacks X, stamps have it: behind");
  __assert(markerStateKey(st({}, { X: set(NOW, mk(K1)) })) === markerStateKey(result), "(the cleaned copies alone can't tell)");
  __assert(storedCopyKey({ X: { secure: mk(K1), archive: true } }, { X: set(NOW, mk(K1)) }) === resultCopyKey(result), "same markers and stamps: not behind (other prefs ignored)");
  __assert(storedCopyKey({ X: { secure: mk(K1) } }, {}) !== resultCopyKey(result), "no stamps yet: behind");
}

// The per-key settings rules compare folderEncPrefs WITHOUT its markers.
{
  const a = prefsKeySansMarkers({ X: { secure: mk(K1), archive: true }, Y: { secure: mk(K2) } });
  __eq(a, prefsKeySansMarkers({ X: { archive: true } }), "markers and marker-only entries are ignored");
  __eq(prefsKeySansMarkers({ B: { encryptContent: true, archive: false }, A: {} }), prefsKeySansMarkers({ B: { archive: false, encryptContent: true } }),
    "key order and empty entries don't matter");
  __assert(prefsKeySansMarkers({ X: { archive: true } }) !== prefsKeySansMarkers({ X: { archive: false } }), "a real pref change still shows");
  __assert(prefsKeySansMarkers({ X: { secure: { nope: 1 } } }) !== prefsKeySansMarkers({}), "a malformed marker isn't stripped (it travels as an ordinary pref)");
  __eq(prefsKeySansMarkers(undefined), prefsKeySansMarkers(null), "missing = null");
}

// Local edits get stamped (create, forget, rollback, keySaved, rename), always
// later than the previous stamp even when this device's clock is behind.
{
  const base = markerMapOf({ X: { secure: mk(K1) }, Old: { secure: mk(K2) } });
  const prev = { X: set(NOW + 60_000, mk(K1)), Old: set(NOW + 60_000, mk(K2)) };   // the other device's clock is ahead
  // keySaved recorded on X, Old renamed to New (the rename remap moves the entry).
  const live = { X: { secure: mk(K1, "checked") }, New: { secure: mk(K2) } };
  const ours = ourMarkerState(base, live, prev, NOW);
  __eq(ours.stamps.X, { t: NOW + 60_001, icon: canonicalMarker(mk(K1, "checked")) }, "keySaved edit stamped after the previous stamp");
  __eq(ours.stamps.Old, { t: NOW + 60_001, icon: null, was: K2 }, "the old path of a rename gets a removal record naming the key it removed");
  __eq(ours.stamps.New, { t: NOW, icon: canonicalMarker(mk(K2)) }, "the new path gets a set stamp");
  // A device that hasn't seen the rename (old path marked, its old stamp) merges in.
  const stale = st({ Old: { secure: mk(K2) }, X: { secure: mk(K1) } }, prev);
  const m = mergeMarkerStates(ours, stale);
  __eq(Object.keys(m.icons), ["New", "X"], "a stale copy doesn't resurrect the old path");
  __eq(parseMarker(m.icons.X), mk(K1, "checked"), "the later keySaved wins");
  // Nothing changed here: nothing stamped.
  const quiet = ourMarkerState(base, { X: { secure: mk(K1) }, Old: { secure: mk(K2) } }, prev, NOW);
  __eq(quiet.stamps, { Old: { t: NOW + 60_000, icon: canonicalMarker(mk(K2)) }, X: { t: NOW + 60_000, icon: canonicalMarker(mk(K1)) } },
    "no local edit, no new stamp");
  // Unrelated pref edits (encryptContent, archive…) are not marker edits.
  const unrelated = ourMarkerState(base, { X: { secure: mk(K1), encryptContent: true }, Old: { secure: mk(K2), archive: true } }, {}, NOW);
  __eq(unrelated.stamps, {}, "an unrelated pref edit stamps nothing");
}

// Two untimed markers for one folder (two devices made it secure before sync
// connected them): every device picks the same one, so they stop rewriting.
{
  const a = st({ X: { secure: mk(K1) } }, {});
  const b = st({ X: { secure: mk(K2) } }, {});
  __eq(mergeMarkerStates(a, b), mergeMarkerStates(b, a), "same pick from either side");
}

// Removal records expire after 180 days; set stamps never do.
{
  const old = NOW - ICON_CLEAR_TTL_MS - 1;
  __eq(cleanMarkerStamps({ X: gone(old), Y: set(old, mk(K1)) }, NOW), { Y: { t: old, icon: canonicalMarker(mk(K1)) } },
    "an expired removal record is dropped, an old set stamp is kept");
}

// Stored form round trip, and the order-insensitive identity used for "changed?".
{
  const s = st({ B: { secure: mk(K2) } }, { A: gone(NOW), B: set(NOW, mk(K2)) });
  const stored = storedStamps(s.stamps);
  __eq(stored, { A: { t: NOW, marker: null }, B: { t: NOW, marker: mk(K2) } }, "stored stamps hold markers, not strings");
  __eq(st({ B: { secure: mk(K2) } }, stored), s, "and read back to the same state");
  __eq(storedStampsKey({ B: stored.B, A: stored.A }), storedStampsKey(stored), "key ignores folder order");
  __assert(storedStampsKey({ ...stored, C: { t: 1, marker: { bad: 1 } } }) !== storedStampsKey(stored), "junk counts as a difference (so it gets cleaned)");
  __assert(storedStampsKey(undefined) === storedStampsKey({}), "missing = empty");
  __eq(markerStateKey(mergeMarkerStates(s, st({}, {}))), markerStateKey(s), "merging an empty copy is a no-op");
}
