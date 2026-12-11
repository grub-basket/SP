// Run via `node scripts/tests/run.mjs`.
// 0.618.0: secure folders step 3 — the pure rules in src/secure-folder-rules.ts:
// which folder a path's secure marker belongs to (the pre-step-4 hold), whether
// the recovery key still needs saving, the "I saved it" paste-back check, and
// the Move / Merge refusals. Each rule has a negative control next to it.
import {
  secureFolderOf, keySavePending, keySavedIdFor, pendingKeyFolders, pasteBackVerdict,
  secureMoveRefusal, secureFoldRefusal, secureTrashNameRefusal, settleRenamedEncPrefs,
} from "../../src/secure-folder-rules";
import { generateRecoveryKey } from "../../src/recovery-key";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const prefs = {
  "Vault/Secure": { secure: { keyId: "k1" } },
  "Vault/Secure/Inner": { secure: { keyId: "k9" } },
  "Plain": { encryptContent: true } as any,
  "": { secure: { keyId: "root" } },
};

// --- secureFolderOf ------------------------------------------------------------
eq(secureFolderOf("Vault/Secure", prefs), "Vault/Secure", "the folder itself");
eq(secureFolderOf("Vault/Secure/a/b.md", prefs), "Vault/Secure", "a path inside it");
eq(secureFolderOf("/Vault/Secure/", prefs), "Vault/Secure", "slashes trimmed");
eq(secureFolderOf("vault/SECURE/x", prefs), "Vault/Secure", "case-insensitive");
eq(secureFolderOf("Vault/Secure/Inner/n.md", prefs), "Vault/Secure/Inner", "innermost marker wins");
eq(secureFolderOf("Vault/Secure2", prefs), null, "a sibling that shares the prefix is NOT inside");
eq(secureFolderOf("Vault/Secure2/x.md", prefs), null, "nor a file inside that sibling");
eq(secureFolderOf("Vault", prefs), null, "the parent is not inside");
eq(secureFolderOf("Plain/x", prefs), null, "a folder without a marker (other prefs only)");
eq(secureFolderOf("", prefs), null, "a vault-root marker is ignored");
eq(secureFolderOf("Elsewhere", prefs), null, "a vault-root marker doesn't hold every folder");
eq(secureFolderOf("Vault/Secure", undefined), null, "no prefs at all");

// --- keySavePending / pendingKeyFolders ------------------------------------------
eq(keySavePending(undefined), false, "no marker → nothing pending");
eq(keySavePending({ keyId: "k1" }), true, "a fresh marker is pending");
eq(keySavePending({ keyId: "k1", keySaved: { keyId: "k1", how: "checked", at: "t" } }), false, "checked → done");
eq(keySavePending({ keyId: "k1", keySaved: { keyId: "k1", how: "skipped", at: "t" } }), false, "skipped → done");
eq(keySavePending({ keyId: "k2", keySaved: { keyId: "k1", how: "checked", at: "t" } }), true, "saved for an OLD key → pending again");
eq(pendingKeyFolders({
  "B": { secure: { keyId: "x" } },
  "A": { secure: { keyId: "y" } },
  "C": { secure: { keyId: "z", keySaved: { keyId: "z", how: "skipped", at: "t" } } },
  "D": {},
  "": { secure: { keyId: "r" } },
}), ["A", "B"], "pending folders: sorted, saved/skipped/unmarked/root left out");

// 0.635.0: after Replace key the marker still names the FIRST key (k1); the
// folder's line on this device decides.
{
  const saved = (keyId: string) => ({ keyId: "k1", keySaved: { keyId, how: "checked" as const, at: "t" } });
  const line = ["k2", "k1"];                           // k2 replaced k1
  eq(keySavePending(saved("k1"), line), true, "saved for the replaced key → the new recovery key is pending");
  eq(keySavePending(saved("k2"), line), false, "saved for the current key → done");
  eq(keySavePending({ keyId: "k1" }, line), true, "nothing saved → pending");
  eq(keySavePending(saved("k3"), line), false, "saved for a key this device doesn't know (newer, elsewhere) → no reminder here");
  eq(keySavePending(saved("k1"), ["k1"]), false, "a key never replaced: as before (done)");
  eq(keySavePending(saved("k0"), ["k1"]), false, "a one-key line and keySaved naming a key this device doesn't know (the new key, not arrived here yet) → no reminder for the OLD key (review round 1)");
  eq(keySavePending({ keyId: "k1" }, ["k1"]), true, "a one-key line with nothing saved → pending");
  eq(keySavePending(saved("k2"), null), true, "no line (no key file here): the marker's rule, as before");
  eq(keySavedIdFor({ keyId: "k1" }, line), "k2", "a save records the current key");
  eq(keySavedIdFor({ keyId: "k1" }, null), "k1", "without a line, the marker's key");
  eq(pendingKeyFolders({ "S": { secure: saved("k1") }, "T": { secure: saved("k1") } }, (f) => (f === "S" ? line : ["k1"])), ["S"], "pending folders use each folder's line");
}

// --- pasteBackVerdict -----------------------------------------------------------
const key = generateRecoveryKey();
const other = generateRecoveryKey();
eq(pasteBackVerdict(key, key), "match", "the same key");
eq(pasteBackVerdict(key.toLowerCase(), key), "match", "lower case");
eq(pasteBackVerdict(key.replace(/-/g, ""), key), "match", "no dashes");
eq(pasteBackVerdict(`  ${key.replace(/-/g, " ")}\n`, key), "match", "spaces and a trailing newline");
const zeroed = key.replace(/0/g, "O");
eq(pasteBackVerdict(zeroed, key), "match", "O typed for 0");
eq(pasteBackVerdict(other, key), "other", "another valid key");
eq(pasteBackVerdict("", key), "empty", "empty");
eq(pasteBackVerdict("   ", key), "empty", "only spaces");
eq(pasteBackVerdict(key.slice(0, -1), key), "invalid", "one character short");
eq(pasteBackVerdict("hunter2", key), "invalid", "not a key at all");
// Change one data character to a different symbol: the check characters catch it.
const chars = key.split("");
const i = chars.findIndex((c) => c !== "-");
chars[i] = chars[i] === "A" ? "B" : "A";
eq(pasteBackVerdict(chars.join(""), key), "invalid", "a one-character typo fails the check characters");

// --- secureMoveRefusal ------------------------------------------------------------
const mprefs = { "S": { secure: { keyId: "k" } }, "Work/S2": { secure: { keyId: "k2" } } };
const keyed = new Set(["Locked", "Locked/Deep"]);
const keyedAt = (p: string): boolean => keyed.has(p);
assert(secureMoveRefusal("Notes", "S/Notes", mprefs, keyedAt) !== null, "nothing moves into a secure folder");
assert(secureMoveRefusal("Notes", "S/sub/Notes", mprefs, keyedAt) !== null, "nor into a subfolder of one");
eq(secureMoveRefusal("Notes", "Other/Notes", mprefs, keyedAt), null, "control: a normal move is fine");
eq(secureMoveRefusal("Notes", "S2x/Notes", mprefs, keyedAt), null, "control: a prefix sibling isn't secure");
assert(secureMoveRefusal("S", "Locked/S", mprefs, keyedAt) !== null, "a secure folder can't go under a keyed folder");
// Fix review 5: nor under an `_old-key` folder (its notes would count for P).
assert(secureMoveRefusal("S", "P/_old-key/S", mprefs, keyedAt) !== null, "a secure folder can't move inside an _old-key folder");
eq(secureMoveRefusal("Notes", "P/_old-key/Notes", mprefs, keyedAt), null, "control: a normal folder may (only secure folders count old copies)");
assert(secureMoveRefusal("S", "Locked/Deep/x/S", mprefs, keyedAt) !== null, "nor anywhere below one");
eq(secureMoveRefusal("S", "Archive/S", mprefs, keyedAt), null, "control: a secure folder can move under a plain folder");
eq(secureMoveRefusal("S", "S", mprefs, keyedAt), null, "control: to the vault root");
eq(secureMoveRefusal("Lockable", "Locked/Lockable", mprefs, keyedAt), null, "control: the key rule is for secure folders only");
assert(secureMoveRefusal("S", "Work/S2/S", mprefs, keyedAt) !== null, "secure into secure is refused");

// --- secureTrashNameRefusal (0.623.7) ---------------------------------------------
{
  const { SECURE_TRASH_DIR } = await import("../../src/secure-note-format");
  assert(secureTrashNameRefusal(`Work/${SECURE_TRASH_DIR}`) !== null, "the trash subfolder's own name is refused (same string as SECURE_TRASH_DIR)");
  assert(secureTrashNameRefusal("_trash") !== null, "at the vault root too");
  assert(secureTrashNameRefusal("Work/_Trash/") !== null, "any case, trailing slash");
  eq(secureTrashNameRefusal("Work/trash"), null, "control: plain 'trash' is a normal folder's name, not this one");
  eq(secureTrashNameRefusal("_trash/Work"), null, "control: only the folder's own name counts");
  eq(secureTrashNameRefusal("Work/_trashcan"), null, "control: a longer name");
  // 0.635.0: nor `_old-key` (Replace key's old copies).
  const { SECURE_OLD_KEY_DIR } = await import("../../src/secure-rekey");
  const { SECURE_OLD_KEY_NAME } = await import("../../src/secure-folder-rules");
  eq(SECURE_OLD_KEY_NAME, SECURE_OLD_KEY_DIR, "the rules' copy of the name equals secure-rekey's");
  assert(secureTrashNameRefusal(`Work/${SECURE_OLD_KEY_DIR}`) !== null, "a secure folder can't be called _old-key");
  assert(secureTrashNameRefusal("Work/_Old-Key/") !== null, "any case");
  eq(secureTrashNameRefusal("Work/old-key"), null, "control: without the underscore it's an ordinary name");
  // Round 2 (h): nor anywhere inside an _old-key folder (its notes would count
  // as old copies for the folder above).
  assert(secureTrashNameRefusal(`P/${SECURE_OLD_KEY_DIR}/S`) !== null, "a secure folder inside _old-key is refused");
  assert(secureTrashNameRefusal("P/_OLD-KEY/x/S") !== null, "any depth, any case");
  eq(secureTrashNameRefusal("P/old-key/S"), null, "control: an ordinary parent name");
}

// --- secureFoldRefusal --------------------------------------------------------------
assert(secureFoldRefusal("S", "Other", mprefs) !== null, "a secure folder can't be merged away");
assert(secureFoldRefusal("Other", "Work/S2", mprefs) !== null, "nothing merges into a secure folder");
eq(secureFoldRefusal("A", "B", mprefs), null, "control: two normal folders");

// --- settleRenamedEncPrefs (confirming round 2 (h), 0.648.17) ----------------------
// A folder rename that lands two folderEncPrefs entries on one path. The
// remap loop main.ts runs (remapFolderPathInSettings), with the key line the
// encryption index has for the new path.
{
  type E = { secure?: { keyId?: unknown }; encryptContent?: boolean } | undefined;
  const remap = (prefs: Record<string, E>, from: string, to: string, lineAt: (p: string) => string[] | null): Record<string, E> => {
    const one = (p: string): string => p === from ? to : (p.startsWith(from + "/") ? to + p.slice(from.length) : p);
    const out: Record<string, E> = {};
    for (const [k, v] of Object.entries(prefs)) {
      const n = one(k);
      out[n] = Object.prototype.hasOwnProperty.call(out, n) ? settleRenamedEncPrefs(out[n], v, lineAt(n)) : v;
    }
    return out;
  };
  const NEW = { secure: { keyId: "knew0000" } }, OLD = { secure: { keyId: "kold0000" } };
  // The reviewer's case: "Journal" (key K_NEW on disk) renamed onto "Journal
  // 2026", whose entry (K_OLD) a folder deleted later left behind.
  const a = remap({ "Journal": NEW, "Journal 2026": OLD }, "Journal", "Journal 2026", (p) => p === "Journal 2026" ? ["knew0000"] : null);
  eq(a, { "Journal 2026": NEW }, "the renamed folder keeps its own marker over an old entry made after it");
  const a2 = remap({ "Journal 2026": OLD, "Journal": NEW }, "Journal", "Journal 2026", (p) => p === "Journal 2026" ? ["knew0000"] : null);
  eq(a2, { "Journal 2026": NEW }, "and over one made before it (order no longer decides)");
  // Replace key leaves the marker naming the folder's first key: the line covers it.
  eq(settleRenamedEncPrefs(OLD, NEW, ["k3", "knew0000"]), NEW, "a marker naming a key the folder's key replaced still names it");
  // An old entry with no marker (only lockable switches) never drops the marker.
  const b = remap({ "Journal": NEW, "Notes": { encryptContent: true } }, "Journal", "Notes", () => ["knew0000"]);
  eq(b, { "Notes": NEW }, "the marker isn't dropped for an old entry without one");
  const b2 = remap({ "Journal": NEW, "Notes": { encryptContent: true } }, "Journal", "Notes", () => null);
  eq(b2, { "Notes": NEW }, "nor with no key loaded here (a mark too many only holds)");
  // A lockable folder (its own key on disk) renamed onto an old secure marker: the marker is wrong for it.
  const c = remap({ "Locked": { encryptContent: true }, "Gone": OLD }, "Locked", "Gone", () => ["klock000"]);
  eq(c, { "Gone": { encryptContent: true } }, "a lockable folder keeps its own entry over a marker naming another key");
  // Another device moved it first: both entries name the same key: as before (the later one).
  const d1 = { secure: { keyId: "knew0000" }, encryptContent: false }, d2 = { secure: { keyId: "knew0000" }, encryptContent: true };
  eq(settleRenamedEncPrefs(d1, d2, ["knew0000"]), d2, "control: both name the key on disk: the later one, as before");
  eq(settleRenamedEncPrefs(OLD, { secure: { keyId: "kxyz0000" } }, null), { secure: { keyId: "kxyz0000" } }, "control: both marked, no key here: the later one, as before");
  eq(settleRenamedEncPrefs({ encryptContent: true }, { encryptContent: false }, null), { encryptContent: false }, "control: no markers: the later one");
  eq(settleRenamedEncPrefs(NEW, { secure: { keyId: 42 } }, ["knew0000"]), NEW, "a marker with a garbled key id doesn't name the key");
  // Nothing collides: unchanged.
  eq(remap({ "A": NEW, "B": OLD }, "A", "C", () => null), { "C": NEW, "B": OLD }, "control: no collision, the entry just moves");
}

