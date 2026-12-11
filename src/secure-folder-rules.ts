// 0.618.0: secure folders step 3 (creation). The pure rules behind the create
// flow, the "save your recovery key" reminder and the pre-step-4 hold. No
// `obsidian` import, so scripts/tests/secure-folder-rules.test.ts can run them.
// Design: docs/secure-folders-design.md §3, §5, §10b (feat/secure-folders).
import { normalizeRecoveryKey } from "./recovery-key";

/** How the recovery key for the CURRENT key was dealt with on the §5 screen:
 *  "checked" = pasted back and matched (or typed to unlock on another device),
 *  "skipped" = the person typed the skip phrase. Holds the key id it applies
 *  to, so a new key (step 7's Replace key) asks again on its own. */
export interface SecureKeySaved { keyId: string; how: "checked" | "skipped"; at: string }

/** The synced marker on `FolderEncPrefs.secure` (0.617.0 + 0.618.0 keySaved). */
export interface SecureMarker { keyId: string; keySaved?: SecureKeySaved }

type PrefsMap = Record<string, { secure?: SecureMarker } | undefined> | undefined;

const clean = (p: string): string => (p ?? "").trim().replace(/^\/+|\/+$/g, "");

/** The secure folder that `path` is, or sits inside, going by the synced
 *  markers in `prefs` (`settings.folderEncPrefs`). Returns the marker's folder
 *  as stored, or null. Case-insensitive: macOS and Windows treat "Secure" and
 *  "secure" as the same folder, and a false match only blocks more (the safe
 *  direction for a hold). The innermost match wins. A marker on the vault root
 *  ("") is ignored: the create flow never makes one, and honouring it would
 *  hold every folder in the vault. Markers are trusted even when the folder
 *  has no key file on this device yet: that is exactly the device whose key
 *  hasn't synced, and it must not write plain notes there either. */
export function secureFolderOf(path: string, prefs: PrefsMap): string | null {
  const p = clean(path).toLowerCase();
  let best: string | null = null;
  for (const [folder, v] of Object.entries(prefs ?? {})) {
    if (!v?.secure) continue;
    const f = clean(folder);
    if (!f) continue;
    const fl = f.toLowerCase();
    if (p === fl || p.startsWith(`${fl}/`)) {
      if (best === null || f.length > best.length) best = folder;
    }
  }
  return best;
}

/** True while the recovery key for the folder's CURRENT key hasn't been saved
 *  or skipped.
 *
 *  0.635.0 (Replace key): the marker keeps naming the folder's FIRST key
 *  (0.633.0), so a new key can't be told from the marker alone. `line` is the
 *  folder's key line on this device (EncryptionService.secureKeyLine: the
 *  current key, then every key it replaced). With a replaced key, the
 *  reminder is pending when `keySaved` names one of the OLDER keys (or
 *  nothing), and not when it names the current key, or a key this device
 *  doesn't know yet (a newer key whose file hasn't arrived here: reminding
 *  here would show the OLD recovery key as the one to save). Without a line,
 *  or for a key never replaced, the rule is as before. */
export function keySavePending(m: SecureMarker | undefined, line?: readonly string[] | null): boolean {
  if (!m) return false;
  const saved = m.keySaved?.keyId;
  if (!line || !line.length) return saved !== m.keyId;
  if (saved === line[0]) return false;
  // Blind review round 1: also with a one-key line (a device whose copy of a
  // NEW key hasn't arrived yet sees `keySaved` naming that key): a key this
  // device doesn't know is never "pending" here, or its reminder would show
  // the OLD recovery key to save.
  return saved === undefined || line.includes(saved);
}

/** 0.635.0: the key id a "saved" / "skipped" record names: the folder's
 *  current key when this device knows its line, else the marker's. */
export function keySavedIdFor(m: SecureMarker, line?: readonly string[] | null): string {
  return line && line.length ? line[0] : m.keyId;
}

/** Folders whose markers still wait for the key to be saved, sorted.
 *  `lineOf` (0.635.0): each folder's key line on this device (see
 *  keySavePending). */
export function pendingKeyFolders(prefs: PrefsMap, lineOf?: (folder: string) => readonly string[] | null): string[] {
  return Object.entries(prefs ?? {})
    .filter(([f, v]) => !!clean(f) && keySavePending(v?.secure, lineOf?.(f)))
    .map(([f]) => f)
    .sort((a, b) => a.localeCompare(b));
}

/** The "I saved it" paste-back check:
 *  - "empty": nothing typed;
 *  - "invalid": not a recovery key at all, or its check characters fail. The
 *    saved copy has a typo or is cut short, which is what this check is for;
 *  - "other": a valid recovery key, but not this folder's;
 *  - "match": the same key, ignoring case, spaces and dashes, and O/0, I/L/1. */
export type PasteBack = "empty" | "invalid" | "other" | "match";
export function pasteBackVerdict(input: string, key: string): PasteBack {
  if (!input || !input.trim()) return "empty";
  const typed = normalizeRecoveryKey(input);
  if (!typed) return "invalid";
  const want = normalizeRecoveryKey(key);
  return typed === want ? "match" : "other";
}

/** 0.623.7: the name every secure folder keeps its deleted notes under
 *  (`SECURE_TRASH_DIR` in secure-note-format.ts; repeated here to keep this
 *  module free of the crypto imports, and checked equal by the tests). */
const SECURE_TRASH_NAME = "_trash";
/** 0.635.0: `SECURE_OLD_KEY_DIR` in secure-rekey.ts (repeated for the same
 *  reason; checked equal by the tests). */
export const SECURE_OLD_KEY_NAME = "_old-key";

/** 0.623.7: why a secure folder can't be at `path`, going by its name, or
 *  null. A secure folder named `_trash` would be read as its parent folder's
 *  trash (its notes counted for the parent: `secureTrashOwner` goes by the
 *  name). Case-insensitive, like the file systems that matter here. */
export function secureTrashNameRefusal(path: string): string | null {
  const parts = clean(path).split("/");
  const name = parts[parts.length - 1] ?? "";
  // Round 2 (h): nor anywhere inside an `_old-key` folder: its notes would be
  // counted as old copies for the folder above it (secureOldKeyOwner goes by
  // the shape), so the "something secure left" checks wouldn't see them.
  const inside = parts.slice(0, -1).find((p) => p.toLowerCase() === SECURE_OLD_KEY_NAME);
  if (inside) return `A secure folder can't be inside a folder called “${inside}”: secure folders keep the copy made when their key is replaced in a folder with that name.`;
  // 0.635.0: nor `_old-key`, where Replace key keeps the old copies (its
  // files count for the folder above it: secureOldKeyOwner goes by the name).
  if (name.toLowerCase() === SECURE_OLD_KEY_NAME) {
    return `A secure folder can't be called “${name}”: secure folders keep the copy made when their key is replaced in a folder with that name.`;
  }
  if (name.toLowerCase() !== SECURE_TRASH_NAME) return null;
  return `A secure folder can't be called “${name}”: secure folders keep their deleted notes in a folder with that name.`;
}

/** Confirming round 2 (h), 0.648.17: a folder rename (main.ts
 *  remapFolderPathInSettings) that lands two `folderEncPrefs` entries on one
 *  path: the renamed folder's own and one already there (a folder deleted
 *  earlier keeps its entry; or another device's settings, already moved).
 *  `earlier` / `later` are in the record's order (`later` used to win
 *  always, so an old entry made after the renamed folder replaced its secure
 *  marker and its notes no longer opened anywhere). `line`: the key file in
 *  the folder on disk here (its key id, then the ids it replaced; read from
 *  the disk, 0.648.18), or null when none reads. The entry whose secure marker names that key wins.
 *  With a key on disk, an entry without a marker beats one whose marker names
 *  another key (that marker is wrong for this folder). With none, an entry
 *  with a marker beats one without (a mark too many only holds the folder; a
 *  mark dropped lets plain notes be written into a secure folder). Otherwise
 *  `later`, as before. */
export function settleRenamedEncPrefs<T extends { secure?: { keyId?: unknown } } | undefined>(earlier: T, later: T, line: readonly string[] | null): T {
  const score = (e: T): number => {
    const id = e?.secure ? e.secure.keyId : undefined;
    if (line) return e?.secure ? (typeof id === "string" && line.includes(id) ? 2 : 0) : 1;
    return e?.secure ? 1 : 0;
  };
  return score(earlier) > score(later) ? earlier : later;
}

/** §10b for Move folder…: why `from` can't move to `target` (its new path),
 *  or null. Stashpad folders never nest at all (nest-guard), so what's left
 *  for secure folders is the key: a secure folder can't move under a folder
 *  that has a key (it would inherit it), and nothing moves into a secure
 *  folder. `keyedAt(p)` says whether folder `p` has a key of its own. */
export function secureMoveRefusal(from: string, target: string, prefs: PrefsMap, keyedAt: (p: string) => boolean): string | null {
  const src = clean(from);
  const dst = clean(target);
  const intoSecure = secureFolderOf(parentOf(dst), prefs);
  if (intoSecure) return `Nothing can be moved into the secure folder “${baseName(intoSecure)}”.`;
  const moving = secureFolderOf(src, prefs);
  if (moving && clean(moving).toLowerCase() === src.toLowerCase()) {
    // Fix review 5: nor into a place a secure folder can't be made (inside
    // an `_old-key` folder: its notes would count for the folder above).
    const placeRefusal = secureTrashNameRefusal(dst);
    if (placeRefusal) return placeRefusal;
    for (let p = parentOf(dst); p !== ""; p = parentOf(p)) {
      if (keyedAt(p)) return `A secure folder can't go inside “${baseName(p)}”, which has its own password.`;
    }
  }
  return null;
}

/** §10b for Merge (fold): secure folders can't be merged either way until a
 *  merge can re-encrypt notes (it would copy plain notes in or out). */
export function secureFoldRefusal(from: string, into: string, prefs: PrefsMap): string | null {
  if (secureFolderOf(from, prefs)) return "A secure folder can't be merged into another folder.";
  if (secureFolderOf(into, prefs)) return "Folders can't be merged into a secure folder.";
  return null;
}

function parentOf(p: string): string {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}

function baseName(p: string): string {
  const c = clean(p);
  return c.split("/").pop() || c;
}

/** Review round 2 (pair d): every folder whose key "Remove all encryption"
 *  would erase while that key still opens secure notes. Asked of the keys
 *  themselves, never the synced settings: `isSecureFolderKey` also reads this
 *  device's remembered Home marks and matches the key's own folder (settings
 *  that don't sync, or a marker spelled differently, let the removal erase a
 *  secure folder's key). And, mark or not, every secure note or secure
 *  attachment on disk (`.stashsec` / `.stashatt`, by path) whose folder has a
 *  key here: one in the key index, or (fix review of round 2) a key copy on
 *  disk (`_stashpad-key.stashkey`, the copy Obsidian lists) that the index
 *  hasn't loaded yet. Sorted. */
export function secureKeyFoldersForRemoval(
  enc: { ownKeyFolders(): string[]; isSecureFolderKey(f: string): boolean; hasOwnFolderKey(f: string): boolean },
  filePaths: Iterable<string>,
): string[] {
  const out = new Set<string>();
  for (const f of enc.ownKeyFolders()) if (clean(f) && enc.isSecureFolderKey(f)) out.add(clean(f));
  const paths = [...filePaths].map(clean);
  const keyCopyIn = new Set(paths.filter((p) => p.endsWith(`/${KEY_COPY}`)).map(parentOf));
  for (const p of paths) {
    if (!p.endsWith(".stashsec") && !p.endsWith(".stashatt")) continue;
    for (let cur = parentOf(p); cur; cur = parentOf(cur)) {
      if (enc.hasOwnFolderKey(cur) || keyCopyIn.has(cur)) { out.add(cur); break; }
    }
  }
  return [...out].sort();
}
/** FolderKeystore's KEY_COPY_NAME (not imported: this module stays pure). */
const KEY_COPY = "_stashpad-key.stashkey";
