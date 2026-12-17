import type { App, TFile } from "obsidian";
import type { StashpadId } from "./types";

const ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";
/** The same alphabet minus the digits. The FIRST character is drawn from this.
 *
 *  Why: frontmatter is YAML, and an id of all digits round-trips as a NUMBER.
 *  `489944` came back as 489944, every `typeof fm.id === "string"` guard in the
 *  plugin read it as "no id", the note was adopted, a fresh id was minted, and
 *  its 49 children were left pointing at an id that no longer existed. The same
 *  applies to shapes like `93e638` (scientific notation) and `22e527` (which
 *  overflows to Infinity, so an isFinite check calls it safe).
 *
 *  Measured against the full alphabet, 0.0345% of six-character ids are
 *  hazardous - about 4 or 5 notes in an archive of 13,000, each taking its
 *  whole subtree. Forcing a leading LETTER makes the entire class impossible:
 *  no YAML scalar beginning with a letter parses as a number, and the alphabet
 *  already excludes the words YAML reads as booleans or null.
 *
 *  Costs 1/8 of the keyspace (1.07e9 -> 1.34e8 at length 6). freshId already
 *  checks candidates against the folder, so collisions stay handled. */
const FIRST_ALPHABET = "abcdefghijkmnpqrstuvwxyz";

export function newId(len = 6): string {
  let out = "";
  const buf = new Uint8Array(len);
  crypto.getRandomValues(buf);
  for (let i = 0; i < len; i++) {
    const alpha = i === 0 ? FIRST_ALPHABET : ALPHABET;
    out += alpha[buf[i] % alpha.length];
  }
  return out;
}

/** Read an id that YAML may have already turned into a number.
 *
 *  Existing notes minted before the rule above can carry a numeric id, and the
 *  guards throughout the plugin test `typeof === "string"` - which is precisely
 *  how a note becomes "unidentified" and gets adopted. Coercing here means an
 *  already-damaged note is recognised rather than re-minted. */
export function readId(value: unknown): string | null {
  if (typeof value === "string") return value;
  // A number here is the YAML round-trip bug, not a legitimate value.
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return null;
}

/** 0.527.1: true when a frontmatter date field (`created` / `modified`) holds
 *  ANY value. YAML reads `created: 20261003` as a number (and a hand-written
 *  date can come through as a non-string too); the old `typeof === "string"`
 *  checks read that as missing and overwrote it with "now". A value that is
 *  present is never ours to replace, whatever its type. */
export function hasFmValue(v: unknown): boolean {
  if (v === null || v === undefined) return false;
  if (typeof v === "string") return v.trim() !== "";
  return true;
}

/** 0.527.0: true when two id values name the same note, whether either side
 *  came through as a YAML number (`id: 42`) or as text (`id: "42"`). Both sides
 *  go through readId, so a number and its digit string match and a missing or
 *  non-id value never matches anything (including another missing value).
 *  Use this for every comparison against a RAW frontmatter `id`/`parent`. */
export function sameId(a: unknown, b: unknown): boolean {
  const x = readId(a);
  return x !== null && x === readId(b);
}

/** Generate an id that `isUsed` rejects — dedup-at-creation. 6 chars over a
 *  32-char alphabet is ~1.07e9 ids, so the birthday bound gives a ~4% collision
 *  chance at 10k notes and near-certainty in the hundreds of thousands; checking
 *  the candidate makes minting correct at ANY scale (you never write a dup).
 *  Retries at length 6, then widens to 8..16 as a last resort, then throws
 *  rather than return a known-colliding id. */
export function freshId(isUsed: (id: string) => boolean, len = 6): string {
  for (let i = 0; i < 100; i++) {
    const c = newId(len);
    if (!isUsed(c)) return c;
  }
  for (let wider = Math.max(len + 2, 8); wider <= 16; wider += 2) {
    for (let i = 0; i < 20; i++) {
      const c = newId(wider);
      if (!isUsed(c)) return c;
    }
  }
  throw new Error("Could not generate a unique note id");
}

/** The id a note comes in under when the folder has another note with its own. */
export function importedCopyId(id: string): string { return `${id}-${newId(4)}-Imported`; }

/** 0.695.1 (T3133): the id a note had before it came in as such a copy, or null
 *  when `id` isn't one's. */
export function importedCopyOf(id: string): string | null {
  return /^(.+)-[a-z2-9]{4}-Imported$/s.exec(id)?.[1] ?? null;
}

/** Phase 2 review (n) round 1. */
/** True when `text` opens with a frontmatter block holding a non-empty
 *  top-level `id:` line, whether or not the YAML as a whole parses. */
export function frontmatterHasIdLine(text: string): boolean {
  const m = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) return false;
  return /^id:[ \t]*(?!['"]?['"]?[ \t]*(?:#.*)?$)\S/m.test(m[1]);
}

/** A note's id, for the `affectedIds` of a notice that names it: a lock clears
 *  the name from the history by that id (noticeWithout in lock-records.ts). */
export function idsOfNote(app: App, file: TFile | null | undefined): StashpadId[] {
  const id = file ? readId(app.metadataCache.getFileCache(file)?.frontmatter?.id) : null;
  return id ? [id] : [];
}
