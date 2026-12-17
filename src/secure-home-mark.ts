/** 0.620.0 — the secure mark on a secure folder's Home note (secure folders
 *  step 4b, decision Q10-A; design docs/secure-folders-design.md §9).
 *
 *  THE GAP. The secure marker lives in Stashpad's synced settings
 *  (`folderEncPrefs[f].secure`). A device whose plugin settings don't sync
 *  never learns it, and with Obsidian Sync's "other file types" off it sees
 *  only the folder's Home note. It then takes the folder for a normal Stashpad
 *  and would write plain notes into it. The Home note is a `.md` file, so every
 *  sync copies it.
 *
 *  THE PROVISION. The Home note's frontmatter also carries the mark:
 *  `stashpadSecure: <key id>`. The key id only: it is random and says nothing
 *  about the notes. Its body becomes a fixed explainer line (Q5-B), unless the
 *  person put their own text there (Q11-A: kept, with a one-time warning that
 *  the Home note isn't encrypted).
 *
 *  Either source holds the folder, and neither removes the other:
 *  - a device that has SEEN a Home mark remembers it in its own local storage
 *    (never synced), so deleting the line from the Home note in Obsidian doesn't
 *    take the folder off the hold there (Q14-A). The remembered copy is kept
 *    apart from the synced marker on purpose: written into `folderEncPrefs` it
 *    would be stamped as a new marker without `keySaved` and win the step-4a
 *    merge over the original, so the "save your recovery key" reminder would
 *    come back on every device;
 *  - where both name a key, the synced marker's key id wins;
 *  - a synced REMOVAL of the same key id (someone pressed "Not a secure
 *    folder?" on a device whose settings reach this one, or the folder was
 *    renamed away) removes the remembered copy too. A removal only removes the
 *    key it saw (the step-4a rule), so a Home mark with another key id holds.
 *  Stashpad puts the mark back into the Home note when it is missing, but only
 *  on a device that has the folder's own secure key file, so a stale remembered
 *  mark can't put a normal folder on the hold everywhere.
 *
 *  Pure / DOM-free so it is unit-tested (scripts/tests/secure-home-mark.test.ts). */
import { movedMarkerPath } from "./folder-remap";
import { ROOT_ID } from "./types";
import { MARKER_REMOVAL_TTL_MS } from "./secure-marker-merge";

/** Frontmatter key on a secure folder's Home note. In RESERVED_FRONTMATTER. */
export const HOME_SECURE_KEY = "stashpadSecure";

/** The Home note's body in a secure folder (Q5-B). */
export const SECURE_HOME_EXPLAINER = "This is a secure folder. Its notes are encrypted, and only Stashpad can open them.";

/** Key ids are newId(8) (letters and digits); this accepts a little more, but
 *  never anything that would need quoting in YAML or carry a newline. */
const KEY_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** A well-formed key id, or null. */
export function cleanKeyId(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim();
  return KEY_ID_RE.test(s) ? s : null;
}

/** The key id a Home note's parsed frontmatter marks it with, or null. Only a
 *  real Home note (`id: __root__`) counts. */
export function homeMarkOf(fm: unknown): string | null {
  if (!fm || typeof fm !== "object" || Array.isArray(fm)) return null;
  const r = fm as Record<string, unknown>;
  if (r.id !== ROOT_ID) return null;
  return cleanKeyId(r[HOME_SECURE_KEY]);
}

/** The file split at its frontmatter, or null when it has none. `head` is
 *  everything up to and including the closing `---` line (and its newline),
 *  kept byte for byte; `body` is the rest. A leading BOM and CRLF are fine. */
export function splitFrontmatter(text: string): { head: string; fmLines: string[]; body: string } | null {
  const t = text.startsWith("﻿") ? text.slice(1) : text;
  const bom = t === text ? "" : "﻿";
  const m = /^---[ \t]*\r?\n/.exec(t);
  if (!m) return null;
  let pos = m[0].length;
  const fmLines: string[] = [];
  while (pos <= t.length) {
    const nl = t.indexOf("\n", pos);
    const end = nl === -1 ? t.length : nl + 1;
    const line = t.slice(pos, nl === -1 ? t.length : nl).replace(/\r$/, "");
    // Only `---` closes it, as in Obsidian (YAML's `...` doesn't there).
    if (/^---[ \t]*$/.test(line)) {
      return { head: bom + t.slice(0, end), fmLines, body: t.slice(end) };
    }
    fmLines.push(line);
    if (nl === -1) break;
    pos = end;
  }
  return null;
}

/** A top-level `key: value` from frontmatter lines, quotes stripped. Only for
 *  the two plain scalars this module reads (id, the mark). */
function scalar(lines: string[], key: string): string | null {
  for (const line of lines) {
    const m = /^([A-Za-z0-9_]+):[ \t]*(.*?)[ \t]*$/.exec(line);
    if (!m || m[1] !== key) continue;
    let v = m[2];
    const hash = v.indexOf(" #");
    if (hash !== -1 && !/^["']/.test(v)) v = v.slice(0, hash).trimEnd();
    if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) v = v.slice(1, -1);
    return v;
  }
  return null;
}

/** The key id a Home note's TEXT (read from disk, before Obsidian has parsed
 *  it) marks it with, or null. Same rule as homeMarkOf. */
export function homeMarkFromText(text: string): string | null {
  const sp = splitFrontmatter(text);
  if (!sp) return null;
  if (scalar(sp.fmLines, "id") !== ROOT_ID) return null;
  return cleanKeyId(scalar(sp.fmLines, HOME_SECURE_KEY));
}

/** Whether a file's TEXT is a Home note's (frontmatter `id: __root__`), with
 *  or without the mark. */
export function isHomeText(text: string): boolean {
  const sp = splitFrontmatter(text);
  return !!sp && scalar(sp.fmLines, "id") === ROOT_ID;
}

/** Whether a Home body is one Stashpad wrote (empty, the old default word
 *  "Home", or the explainer), so it may be replaced by the explainer (Q11-A).
 *  Anything else is the person's own text and is kept. */
export function homeBodyIsDefault(body: string): boolean {
  const b = body.trim();
  return b === "" || b === "Home" || b === SECURE_HOME_EXPLAINER;
}

/** `text` with its body replaced by `body` (frontmatter kept exactly), or null
 *  when it has no frontmatter. */
export function replaceHomeBody(text: string, body: string): string | null {
  const sp = splitFrontmatter(text);
  if (!sp) return null;
  return sp.head + body;
}

/** A new secure folder's Home note. */
export function secureHomeText(keyId: string, created: string): string {
  return [
    "---",
    `id: ${ROOT_ID}`,
    "parent: null",
    `created: ${created}`,
    `${HOME_SECURE_KEY}: ${keyId}`,
    "---",
    SECURE_HOME_EXPLAINER,
  ].join("\n");
}

/** This device's remembered Home marks: folder (as seen) → key id. */
export type RememberedMarks = Record<string, string>;

const cleanPath = (p: string): string => (p ?? "").trim().replace(/^\/+|\/+$/g, "");

/** Stored value → well-formed marks (junk dropped, vault root dropped). */
export function cleanRemembered(raw: unknown): RememberedMarks {
  const out: RememberedMarks = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [f, k] of Object.entries(raw as Record<string, unknown>)) {
    const folder = cleanPath(f);
    const key = cleanKeyId(k);
    if (folder && key) out[folder] = key;
  }
  return out;
}

/** The value stored under `folder` in a path-keyed map: exact first, then
 *  case-insensitively (macOS and Windows treat "Secure" and "secure" as one). */
function lookup<T>(map: Record<string, T> | undefined, folder: string): T | undefined {
  if (!map) return undefined;
  const f = cleanPath(folder);
  if (Object.prototype.hasOwnProperty.call(map, f)) return map[f];
  const fl = f.toLowerCase();
  for (const [k, v] of Object.entries(map)) if (cleanPath(k).toLowerCase() === fl) return v;
  return undefined;
}

/** True when the synced stamps hold a live removal of `keyId` on `folder`. */
export function markRemoved(folder: string, keyId: string, rawStamps: unknown, now: number): boolean {
  if (!rawStamps || typeof rawStamps !== "object" || Array.isArray(rawStamps)) return false;
  const s = lookup(rawStamps as Record<string, unknown>, folder) as { t?: unknown; marker?: unknown; was?: unknown } | undefined;
  if (!s || typeof s !== "object" || s.marker !== null || s.was !== keyId) return false;
  const t = s.t;
  return typeof t === "number" && Number.isFinite(t) && t > 0 && now - t < MARKER_REMOVAL_TTL_MS;
}

/** The remembered marks minus those a synced removal of the same key covers.
 *  `changed` when any was dropped (the caller saves the smaller map, so the
 *  mark doesn't come back when the removal record expires). `keep(f, k)`:
 *  never drop this one (the device holds that very key for that folder: a
 *  removal made on a device without it can't release the device that can
 *  open the folder). */
export function pruneRemembered(
  marks: RememberedMarks, rawStamps: unknown, now: number, keep?: (folder: string, keyId: string) => boolean,
): { marks: RememberedMarks; changed: boolean } {
  let out = marks;
  for (const [f, k] of Object.entries(marks)) {
    if (!markRemoved(f, k, rawStamps, now)) continue;
    if (keep?.(f, k)) continue;
    if (out === marks) out = { ...marks };
    delete out[f];
  }
  return { marks: out, changed: out !== marks };
}

type Prefs = Record<string, { secure?: { keyId: string } } | undefined>;

/** The per-folder prefs with every remembered mark that the synced prefs don't
 *  already hold added as `{ secure: { keyId } }`: what the hold reads
 *  (secureFolderOf, the marker list). Expects pruned marks. Returns `prefs`
 *  itself when nothing is added. */
export function heldPrefs<P extends { secure?: { keyId: string } }>(
  prefs: Record<string, P | undefined> | undefined, marks: RememberedMarks,
): Record<string, P | undefined> {
  const base = prefs ?? {};
  let out = base;
  for (const [f, k] of Object.entries(marks)) {
    if (lookup(base as Prefs, f)?.secure) continue;           // the synced marker holds it (and its key id wins)
    if (out === base) out = { ...base };
    const cur = out[f];
    out[f] = { ...(cur ?? {}), secure: { keyId: k } } as P;
  }
  return out;
}

/** 0.620.1 (Q15-A): `prefs` with every folder in `folders` (folders that hold
 *  encrypted `.stashsec` notes) added as held, `{ secure: { keyId: "" } }`,
 *  unless already held. A folder with encrypted notes in it is a secure folder
 *  whatever happened to its marks. The empty key id names no key: it holds,
 *  and never makes a key count as this folder's secure key. Vault root
 *  skipped. Returns `prefs` itself when nothing is added. */
export function addHeldFolders<P extends { secure?: { keyId: string } }>(
  prefs: Record<string, P | undefined> | undefined, folders: Iterable<string>,
): Record<string, P | undefined> {
  const base = prefs ?? {};
  let out = base;
  for (const raw of folders) {
    const f = cleanPath(raw);
    if (!f || lookup(out as Prefs, f)?.secure) continue;
    if (out === base) out = { ...base };
    out[f] = { ...(out[f] ?? {}), secure: { keyId: "" } } as P;
  }
  return out;
}

/** The key id the folder is marked secure with: the synced marker's, else the
 *  remembered Home mark's (expects pruned marks). Null when neither. */
export function markerKeyIdOf(
  folder: string, prefs: Record<string, { secure?: { keyId?: unknown } } | undefined> | undefined, marks: RememberedMarks,
): string | null {
  const s = lookup(prefs, folder)?.secure;
  if (s) return cleanKeyId(s.keyId);
  return lookup(marks, folder) ?? null;
}

/** `marks` with every entry at `from`, or under it, moved to `to` (as
 *  movedMarkerPath: in any case, unless a folder spelled like it `exists`). */
export function remapRemembered(marks: RememberedMarks, from: string, to: string, exists: (path: string) => boolean = () => false): { marks: RememberedMarks; changed: boolean } {
  const a = cleanPath(from), b = cleanPath(to);
  if (!a || !b || a === b) return { marks, changed: false };
  let out = marks;
  for (const [f, k] of Object.entries(marks)) {
    const n = movedMarkerPath(f, a, b, exists);
    if (n === null || n === f) continue;
    if (out === marks) out = { ...marks };
    delete out[f];
    out[n] = k;
  }
  return { marks: out, changed: out !== marks };
}

/** `marks` without `folder` (any case). */
export function dropRemembered(marks: RememberedMarks, folder: string): { marks: RememberedMarks; changed: boolean } {
  const fl = cleanPath(folder).toLowerCase();
  let out = marks;
  for (const f of Object.keys(marks)) {
    if (f.toLowerCase() !== fl) continue;
    if (out === marks) out = { ...marks };
    delete out[f];
  }
  return { marks: out, changed: out !== marks };
}
