// sp — a CLI for browsing and driving Stashpad the way a user does.
//
// Two backends:
//   READS  — pure filesystem. Stashpad notes are plain markdown + YAML
//            frontmatter; this walks the folder, rebuilds the parent/child
//            tree exactly like src/tree-index.ts (created-asc order with an id
//            tie-break and the .stashpad-order.json override, self-parent +
//            cycle guards, nested Homes and reserved subfolders skipped), and
//            prints it. No Obsidian needed.
//   WRITES — via the LIVE plugin over CDP (shells out to scripts/obs-dev
//            eval), calling the same bottlenecks the UI uses (createNoteUnder,
//            toggleCompletedForNode, deep-link open) so undo, synthetic
//            inserts, ordering, authorship and the action log all behave as
//            if the user did it. The CLI never writes frontmatter itself.
//
// Usage (via the scripts/sp wrapper):
//   sp ls [target]              children of a note (default: folder root)
//   sp tree [target] [-d N]     subtree outline (default depth 3)
//   sp cat <target>             full body + key frontmatter
//   sp find <query...>          Sift-style search (all tokens, any order)
//   sp path <target>            breadcrumb from root
//   sp info [--live]            folder stats (--live: a secure folder's state
//                               from the obs-dev instance, no secrets)   [CDP]
//   sp open <target>            open the note in the obs-dev instance   [CDP]
//   sp add <parent|/> <text>    create a note under parent (undoable)   [CDP]
//   sp done <target>            toggle task completion (undoable-ish)   [CDP]
//
// Target = full id | unique id prefix | "/"-separated title path where each
// segment is a Sift match (all tokens, any order, case-insensitive) against
// the children of the previous level. "/" alone = the folder root; an empty
// target is an error. The verbs that change notes are stricter (0.670.0): see
// resolveTarget and resolveParent.
//
// Flags: --vault <path> (default: the SP_SLOT's Claude Dev Vault, found beside
// the shared _obs-dev driver the way obs-dev finds it — the ONLY vault writes
// may ever drive), --folder <name> (default Alpha, the test folder; a path INSIDE the vault).
// `--flag=value` works too; an unknown flag or a flag without its value is an
// error, and `--` ends the flags (for text that starts with a dash). Reads may
// point at any vault path; the CDP verbs (open, add, done, move, info --live)
// check, in the same eval as the action, that the window is the slot's own
// vault (name, sentinel token, folder on disk) and that no other chat's
// testing banner is up there; before connecting, they refuse a slot another
// chat has claimed (obs-dev's claims). Each verb takes a fixed number of
// arguments: quote a title with spaces.
//
// SECURE FOLDERS (secure folders step 9+, 2026-12-05): their notes are
// encrypted files (`.stashsec`), so the reads would look empty. Instead every
// read says "secure folder: N encrypted notes (+M deleted)" and stops; `info`
// adds what the disk shows (attachments, an old copy left by Replace key).
// This CLI never decrypts anything and never takes a password or recovery key
// on its command line (shell history). `add`, `done` and `move` refuse up
// front (the plugin refuses plain-note writes there anyway). `open` still
// works: the app asks for the password itself.
//
// SP_SLOT=<x> picks the obs-dev slot the CDP verbs drive (else OBS_DEV_SLOT,
// else a; any slot a–z, aa–zz, same ports and sentinels as obs-dev). SP_PORT
// is gone. Full docs: docs/cli.md.

import { readFileSync, readdirSync, statSync, lstatSync, existsSync, realpathSync, openSync, readSync, closeSync, fstatSync, constants as FS } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join, basename } from "node:path";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const ROOT_ID = "__root__";
// Mirror of RESERVED_SUBFOLDER_NAMES / SUBFOLDER_ONLY_RESERVED_NAMES in src/types.ts.
// 0.647.0 (review low): no longer "_trash" / "_old-key" too: in a plain folder
// the plugin shows a subfolder of that name, and a secure folder (where they
// are its own) is refused before any listing.
const RESERVED = new Set([
  "_attachments", "_authors", "_exports", "_imports", "_processed", "_failed-imports",
  "_archive", ".archive", "_locked", "_old-bundles", "archive", "trash",
]);
const SECURE_NOTE_EXT = ".stashsec";   // src/secure-note-format.ts
const SECURE_FILE_EXT = ".stashatt";   // src/secure-file-format.ts

// ---- output ---------------------------------------------------------------
// 2026-12-06 (review L7): note text, titles, ids and file names come from files
// anyone with sync access can write, so an escape sequence in a note could
// rewrite the terminal. Every line goes through clean(): control characters
// (C0, DEL, C1) are dropped, except newline and tab. Function declarations,
// so die() works even while the arguments are still being parsed.
function clean(s) {
  return String(s).replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F]/g, "");
}
function say(s) { console.log(clean(s)); }
function die(msg) { console.error(clean(msg)); process.exit(1); }

// ---- obs-dev slots --------------------------------------------------------
// SP_SLOT=<x> targets that obs-dev slot (else OBS_DEV_SLOT, else a). 2026-12-05: any slot, not
// just a and b. Same table as obs-dev (_obs-dev/scripts/obs-dev.mjs): a/b/c
// are hand-set; d..z, aa..zz derive port 9222+index, vault "Claude Dev Vault
// <X>", sentinel file CLAUDE-DEV-VAULT-<X>-SENTINEL.md holding
// claude-dev-vault-<x>-do-not-delete.
const FIXED_SLOTS = {
  a: { port: 9222, vault: "Claude Dev Vault", sentinelFile: "CLAUDE-DEV-VAULT-SENTINEL.md", sentinel: "claude-dev-vault-7f3a9c2e-do-not-delete" },
  b: { port: 9223, vault: "Claude Dev Vault B", sentinelFile: "CLAUDE-DEV-VAULT-B-SENTINEL.md", sentinel: "claude-dev-vault-b-4e8d1f6a-do-not-delete" },
  c: { port: 9224, vault: "Claude Dev Vault C", sentinelFile: "CLAUDE-DEV-VAULT-C-SENTINEL.md", sentinel: "claude-dev-vault-c-9b2e5d31-do-not-delete" },
};
function slotCfg(s) {
  if (Object.prototype.hasOwnProperty.call(FIXED_SLOTS, s)) return FIXED_SLOTS[s];
  const idx = /^[a-z]$/.test(s) ? s.charCodeAt(0) - 97 : /^[a-z]{2}$/.test(s) ? (s.charCodeAt(0) - 96) * 26 + (s.charCodeAt(1) - 97) : -1;
  if (idx < 3) return null;
  const U = s.toUpperCase();
  return { port: 9222 + idx, vault: `Claude Dev Vault ${U}`, sentinelFile: `CLAUDE-DEV-VAULT-${U}-SENTINEL.md`, sentinel: `claude-dev-vault-${s}-do-not-delete` };
}
// 2026-12-06 (fix review): SP_SLOT, else the chat's own OBS_DEV_SLOT (a chat
// working in its slot no longer drives shared slot a by default), else a.
// Trimmed ("AE " is ae); one that still isn't a slot refuses below.
const SLOT = (process.env.SP_SLOT || process.env.OBS_DEV_SLOT || "a").trim().toLowerCase();
// Fix review 3: name the variable the slot came from in errors (a bad
// OBS_DEV_SLOT was reported as SP_SLOT, which wasn't even set).
const SLOT_VAR = !process.env.SP_SLOT && process.env.OBS_DEV_SLOT ? "OBS_DEV_SLOT" : "SP_SLOT";
const SLOT_CFG = slotCfg(SLOT);
const PORT = SLOT_CFG?.port ?? 0;

// ---- args -----------------------------------------------------------------
// 2026-12-06 (review M2): `--flag=value` is understood, and an unknown
// dash-argument or a flag missing its value is an error. Before, `--folder=X`
// and typos became positional text (`sp add / "try it" --folder=Alpha` made a
// note "try it --folder=Alpha" in the DEFAULT folder, which holds real notes),
// and a trailing `--vault` silently fell back to the default vault. `--` ends
// the flags. A word that starts with a dash but not a letter ("- [ ] task",
// "-5") is text, so a list-item note still needs no `--`.
const VALUE_FLAGS = { "--vault": "vault", "--folder": "folder", "-d": "depth", "--depth": "depth" };
const BOOL_FLAGS = { "--live": "live", "--help": "help", "-h": "help" };
const looksLikeFlag = (a) => /^--?[A-Za-z]/.test(a);
function parseArgs(argv) {
  const flags = {};
  const pos = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { pos.push(...argv.slice(i + 1)); break; }
    if (!looksLikeFlag(a)) { pos.push(a); continue; }
    const eqAt = a.indexOf("=");
    const name = eqAt < 0 ? a : a.slice(0, eqAt);
    // 2026-12-06 (review R2 M1): a flag given twice (`--folder G --folder F`,
    // or -d and --depth) is an error; the last one used to win silently.
    if (Object.hasOwn(BOOL_FLAGS, name)) {
      if (eqAt >= 0) die(`${name} takes no value`);
      if (flags[BOOL_FLAGS[name]] !== undefined) die(`${name} is given twice`);
      flags[BOOL_FLAGS[name]] = true;
      continue;
    }
    if (!Object.hasOwn(VALUE_FLAGS, name)) die(`unknown flag “${a}” (put -- before text that starts with a dash)`);
    if (flags[VALUE_FLAGS[name]] !== undefined) die(`${name === "-d" || name === "--depth" ? "-d / --depth" : name} is given twice`);
    let v;
    if (eqAt >= 0) v = a.slice(eqAt + 1);
    else {
      v = argv[i + 1];
      // Fix review (R2, very low): `--folder --` is a missing value, not a
      // folder called "--".
      if (v === undefined || v === "--" || looksLikeFlag(v)) die(`${name} needs a value`);
      i++;
    }
    if (v.trim() === "") die(`${name} needs a value`);
    flags[VALUE_FLAGS[name]] = v;
  }
  if (flags.depth !== undefined) {
    if (!/^\d+$/.test(flags.depth.trim())) die(`-d needs a whole number, not “${flags.depth}”`);
    flags.depth = parseInt(flags.depth, 10);
  }
  return { flags, pos };
}

// 2026-12-06 (review L6): the vaults live beside the shared `_obs-dev` driver.
// The old default (`<repo>/../Claude Dev Vault`) pointed INSIDE
// `.claude/worktrees/` when sp ran from a worktree. Walk up to the folder that
// holds `_obs-dev` (as scripts/obs-dev.mjs's shim does) and take the driver's
// own rule: vault root = realpath(driver)/../.. .
function driverPath() {
  let d = REPO;
  for (;;) {
    const cand = join(d, "_obs-dev", "scripts", "obs-dev.mjs");
    if (existsSync(cand)) {
      try { return realpathSync(cand); } catch { return cand; }
    }
    const up = dirname(d);
    if (up === d) return null;
    d = up;
  }
}
function vaultRoot() {
  const p = driverPath();
  return p ? resolve(dirname(p), "..", "..") : resolve(REPO, "..");
}

// 2026-12-06 (review R2 M2): obs-dev's slot claims (_obs-dev/claims/<slot>.json)
// and its testing banner (window.__claudeVaultLock) belong to a chat, named by
// OBS_DEV_OWNER, else CLAUDE_CODE_SESSION_ID, else human-<user>, exactly as
// obs-dev names it. sp drives a slot only when no OTHER owner holds a live
// claim on it (held for good, held until a time still ahead, or used within
// its idle window) and no other owner's banner is up in the window. sp never
// claims a slot itself.
const OWNER = process.env.OBS_DEV_OWNER || process.env.CLAUDE_CODE_SESSION_ID || `human-${process.env.USER || "me"}`;
function claimHeldElsewhere(slot) {
  const p = driverPath();
  if (!p) return null;
  let c;
  try { c = JSON.parse(readFileSync(resolve(dirname(p), "..", "claims", `${slot}.json`), "utf8")); } catch { return null; }
  if (!c || typeof c !== "object" || !c.owner || c.owner === OWNER) return null;
  const now = Date.now();
  const idle = Number.isFinite(c.idleMs) && c.idleMs > 0 ? c.idleMs : (Number(process.env.OBS_DEV_CLAIM_IDLE_H) || 2) * 3600_000;
  const live = c.holdForever === true || (Number.isFinite(c.holdUntil) && now < c.holdUntil) || now - (Number(c.lastUsed) || 0) < idle;
  return live ? c : null;
}

// 2026-12-06 (review M1): the folder is a path INSIDE the vault. Lexically
// first (no absolute path, no `.`/`..` segment, no `file:`, no backslash or
// control character), then on disk (realpath under the vault's realpath, so a
// symlink can't lead out either), and the CDP guard checks the app has it as a
// folder too. Before, `--folder "../Plugin Test/Daily"` passed every check —
// the vault really was the dev vault — and was handed raw to the plugin.
function normFolder(raw) {
  const f = String(raw).trim().normalize("NFC");
  const bad = (why) => die(`--folder “${f}” ${why}. Give a folder path inside the vault, like Stashpad or Projects/Work.`);
  if (/^file:/i.test(f)) bad("is a URL");
  if (f.startsWith("/")) bad("is an absolute path");
  if (f.includes("\\")) bad("has a backslash");
  if (/[\u0000-\u001F\u007F-\u009F]/.test(f)) bad("has a control character");
  const segs = f.split("/").filter(Boolean);
  if (!segs.length) bad("is empty");
  if (segs.some((s) => s === "." || s === "..")) bad("has a . or .. segment");
  return segs.join("/");
}
function checkFolderInVault() {
  if (!existsSync(FOLDER_ABS)) die(`folder not found: ${FOLDER_ABS}${flags.folder === undefined ? ` (${DEFAULT_FOLDER} is the default; name another with --folder)` : ""}`);
  let v, f;
  try { v = realpathSync.native(VAULT); f = realpathSync.native(FOLDER_ABS); }
  catch (e) { die(`can't resolve ${FOLDER_ABS}: ${e?.message ?? e}`); }
  const vRoot = v.endsWith("/") ? v : v + "/";
  if (!f.startsWith(vRoot)) die(`--folder “${FOLDER}” leads to ${f}, outside the vault ${v}. Refusing.`);
  // Fix review (R2 low): a case-insensitive disk (APFS) finds `stashpad` for a
  // folder named `Stashpad`, so the reads worked, but the app tells the two
  // apart and the live verbs then refused as if it were still indexing. Name
  // the spelling on disk instead. Fix review 3: segment by segment, against
  // the names each folder actually lists (comparing the resolved path missed
  // a wrong-case parent whenever a symlink was further along the path).
  {
    let cur = VAULT;
    const onDisk = [];
    let differs = false;
    for (const seg of FOLDER.split("/")) {
      let names = null;
      try { names = readdirSync(cur); } catch { /* unlistable: keep as typed */ }
      let real = seg;
      if (names && !names.some((n) => n.normalize("NFC") === seg)) {
        const alt = names.find((n) => n.normalize("NFC").toLowerCase() === seg.toLowerCase());
        if (alt) { real = alt.normalize("NFC"); differs = true; }
      }
      onDisk.push(real);
      cur = join(cur, real);
    }
    if (differs) {
      const right = onDisk.join("/");
      die(`--folder “${FOLDER}” is spelled “${right}” on disk (letter case). Use --folder "${right}": the app tells the two apart.`);
    }
  }
  let isDir = false;
  try { isDir = statSync(f).isDirectory(); } catch { /* reported below */ }
  if (!isDir) die(`--folder “${FOLDER}” isn't a folder: ${FOLDER_ABS}`);
}

const { flags, pos } = parseArgs(process.argv.slice(2));
const CMD = pos.shift();
const VERBS = ["ls", "tree", "cat", "find", "path", "info", "open", "add", "done", "move"];
// 0.670.0 (review lows L393): the default is the test folder (the one
// scripts/reset-test-folder resets), not slot a's `Stashpad`, which holds real notes.
const DEFAULT_FOLDER = "Alpha";
const DEFAULT_VAULT = join(vaultRoot(), SLOT_CFG?.vault ?? "Claude Dev Vault");
const helpText = () => `sp — Stashpad CLI. Commands: ls tree cat find path info open add done move
Flags: --vault <path> --folder <path in the vault> -d <depth> (tree) --live (info); --flag=value works; -- ends the flags
Default vault: ${DEFAULT_VAULT}
Default folder: ${DEFAULT_FOLDER}
Env: SP_SLOT=<obs-dev slot> (else OBS_DEV_SLOT, else a; also picks the default vault)
Targets: id | id-prefix | Title/Path/Segments (Sift match) | "/" for root. Quote a title with spaces.`;
// 2026-12-06 (review R2 low): an unknown command is an error (exit 2, help on
// stderr); it printed the help and exited 0, so `sp ad / x` read as success.
// 0.670.0 (review lows L391): -h / --help is a request for help only with no
// other words: `sp add / "$T"` with T="-h" printed the help and exited 0, so it
// read as done.
if (flags.help && CMD !== "help" && pos.length) die("-h / --help goes with no other words. If it's text, put -- before it.");
if (flags.help || CMD === undefined || CMD === "help") { say(helpText()); process.exit(0); }
if (!VERBS.includes(CMD)) { console.error(clean(`unknown command “${CMD}”.\n${helpText()}`)); process.exit(2); }
// 2026-12-06 (review R2 M1): each verb takes a fixed number of arguments, and
// only its own flags. Extra words were dropped: `sp done buy milk` matched
// "buy" alone, toggled "Buy eggs" and said so; `done k1 k2` toggled k1 only.
const ARITY = { ls: 1, tree: 1, cat: 1, path: 1, open: 1, done: 1, move: 2, info: 0, add: Infinity, find: Infinity };
const VERB_FLAGS = { tree: ["depth"], info: ["live"] };
if (pos.length > ARITY[CMD]) {
  const what = ARITY[CMD] === 0 ? "no arguments" : ARITY[CMD] === 1 ? "one target" : "a note and a destination";
  die(`${CMD} takes ${what}, but got ${pos.length} words. Quote a title with spaces: sp ${CMD} "buy milk"${CMD === "move" ? " \"Projects/Q4\"" : ""}`);
}
for (const [k, shown] of [["depth", "-d"], ["live", "--live"]]) {
  if (flags[k] !== undefined && !(VERB_FLAGS[CMD] ?? []).includes(k)) die(`${shown} doesn't apply to ${CMD}`);
}
const VAULT = resolve(flags.vault ?? DEFAULT_VAULT);
const FOLDER = normFolder(flags.folder ?? DEFAULT_FOLDER);
const FOLDER_ABS = join(VAULT, FOLDER);
// 2026-12-06 (fix review): a slot that isn't one would quietly read slot a's
// vault (the default); with no --vault given, refuse instead.
if (!SLOT_CFG && flags.vault === undefined) die(`${SLOT_VAR}="${SLOT}" isn't an obs-dev slot (a–z, aa–zz). Fix it, or pass --vault.`);
checkFolderInVault();

// ---- bounded, non-following reads ----------------------------------------
// 2026-12-06 (review L3): the secure check used to readFileSync every
// top-level `*.md` by NAME, following symlinks: a FIFO, or a symlink to
// /dev/zero, hung every read verb, and a symlink to a file outside the vault
// got read. Now only real files (Dirent.isFile(), which doesn't follow links)
// are opened, with O_NOFOLLOW | O_NONBLOCK as a second fence, and only their
// head is read (the frontmatter is at the top).
const HEAD_BYTES = 16 * 1024;
/** Fix review: a Home note's frontmatter can run long (its `children:` list
 *  names every top-level note), and the secure mark may come after it: read
 *  on, a chunk at a time, until the frontmatter closes, up to this much. */
const HEAD_MAX_BYTES = 1024 * 1024;
const OPEN_FLAGS = FS.O_RDONLY | (FS.O_NOFOLLOW ?? 0) | (FS.O_NONBLOCK ?? 0);
function readHead(p, max = HEAD_MAX_BYTES) {
  const fd = openSync(p, OPEN_FLAGS);
  try {
    if (!fstatSync(fd).isFile()) return "";
    const chunks = [];
    let total = 0;
    for (;;) {
      const want = Math.min(HEAD_BYTES, max - total);
      if (want <= 0) break;
      const buf = Buffer.alloc(want);
      const n = readSync(fd, buf, 0, want, total);
      if (n <= 0) break;
      chunks.push(buf.subarray(0, n));
      total += n;
      const text = Buffer.concat(chunks).toString("utf8");
      // Not frontmatter at all, or it has closed: the head is enough.
      const t0 = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;   // a byte-order mark
      if (!/^---\r?\n/.test(t0) || /\r?\n---[ \t]*(\r?\n|$)/.test(t0.slice(3))) return text;
      if (n < want) break;   // end of file
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally { closeSync(fd); }
}

// ---- secure folders: detected from the disk, never opened -----------------
// A folder is secure when its Home note carries the secure mark
// (`stashpadSecure: <key id>`, src/secure-home-mark.ts) or when encrypted
// notes are in it. Counts only: nothing here reads past a file's name.
function countExt(dir, ext, recurse) {
  let n = 0;
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    if (e.isFile() && e.name.endsWith(ext)) n++;
    else if (recurse && e.isDirectory() && !e.name.startsWith(".")) n += countExt(join(dir, e.name), ext, true);
  }
  return n;
}
/** Fix review (R2 low): readdirSync follows a symlinked folder, so a `_trash`
 *  or `_attachments` linked outside the vault was counted (and a link to `/`
 *  walked the whole disk). Such a subfolder counts as empty; folders below
 *  it are Dirents, which countExt never follows. (Not applied to the folder
 *  itself: --folder may be a symlink to another folder inside the vault,
 *  which checkFolderInVault allows.) */
function countSubfolder(name, ext) {
  const dir = join(FOLDER_ABS, name);
  try { if (lstatSync(dir).isSymbolicLink()) return 0; } catch { return 0; }
  return countExt(dir, ext, true);
}
function secureFacts() {
  if (!existsSync(FOLDER_ABS)) return null;
  let marked = false;
  let entries = [];
  try { entries = readdirSync(FOLDER_ABS, { withFileTypes: true }); } catch { /* unreadable: decided by the files below */ }
  for (const e of entries) {
    if (!e.isFile() || !e.name.endsWith(".md")) continue;
    // 0.647.0 (review low): one unreadable .md no longer ends the look.
    try {
      const [fm] = parseFrontmatter(readHead(join(FOLDER_ABS, e.name)));
      if (readId(fm.id) === ROOT_ID && fm.stashpadSecure) { marked = true; break; }
    } catch { /* skip it */ }
  }
  const notes = countExt(FOLDER_ABS, SECURE_NOTE_EXT, false);
  if (!marked && !notes) return null;
  return {
    notes,
    deleted: countSubfolder("_trash", SECURE_NOTE_EXT),
    files: countSubfolder("_attachments", SECURE_FILE_EXT),
    oldKey: existsSync(join(FOLDER_ABS, "_old-key")),
  };
}
function secureLine(s) {
  return `“${FOLDER}” is a secure folder: ${s.notes} encrypted note${s.notes === 1 ? "" : "s"}${s.deleted ? ` (+${s.deleted} deleted)` : ""}. They can't be read from the terminal (this CLI never decrypts or takes a password); open the folder in Stashpad.`;
}

// ---- tiny YAML frontmatter parser (Stashpad's schema is simple) -----------
// 2026-12-06 (review L2): an empty value (`created:` with nothing after it) is
// null, as YAML reads it, not an empty list. An empty list made every verb
// crash: the sort called [].localeCompare, a blank `id:` reached padEnd. It
// becomes a list only when `- item` lines follow. The object has no prototype,
// so a `__proto__:` key is just a key.
function parseFrontmatter(text) {
  // 0.647.0 (review low): a byte-order mark or Windows line endings (CRLF)
  // hid the frontmatter, so a secure Home note's mark was missed.
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  text = text.replace(/\r\n?/g, "\n");
  const fm = Object.create(null);
  // 2026-12-06 (review R2 low): the opening and closing lines are `---` alone
  // (trailing spaces allowed), and a file that ends right at the closing line
  // has an empty body. It used to match any line STARTING with `---`, and the
  // body of `---\nid: x\n---` (no final newline) was the whole file, so the
  // frontmatter showed as the title and was searched as text.
  if (!/^---[ \t]*\n/.test(text)) return [fm, text];
  const open = text.indexOf("\n") + 1;
  const closeRe = /^---[ \t]*$/gm;
  closeRe.lastIndex = open;
  const close = closeRe.exec(text);
  if (!close) return [fm, text];
  const raw = text.slice(open, close.index);
  const after = close.index + close[0].length;
  const body = after < text.length ? text.slice(after + 1) : "";
  let listKey = null;
  for (const line of raw.split("\n")) {
    const li = line.match(/^\s+-\s+(.*)$/);
    if (li && listKey) {
      if (!Array.isArray(fm[listKey])) fm[listKey] = [];
      fm[listKey].push(scalar(li[1]));
      continue;
    }
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) { listKey = null; continue; }
    const [, k, vRaw] = kv;
    const v = stripComment(vRaw.trim());
    if (v === "") { fm[k] = null; listKey = k; continue; }
    listKey = null;
    if (v.startsWith("[") && v.endsWith("]")) {
      const inner = v.slice(1, -1).trim();
      fm[k] = inner ? inner.split(",").map((s) => scalar(s.trim())) : [];
    } else fm[k] = scalar(v);
  }
  return [fm, body];
}
// 2026-12-06 (review R2 low): YAML comments. ` #` starts a comment after a
// plain value (`parent: eee111 # moved` is eee111; it was read as the whole
// text, an unknown parent, so the note showed at the root while the app kept
// it under eee111), and after a quoted value's closing quote. A value that is
// only a comment is empty. As src/secure-home-mark.ts's scalar() reads it.
function stripComment(v) {
  if (v.startsWith("#")) return "";
  if (v[0] === "[") { const m = /^(\[.*\])[ \t]+#.*$/.exec(v); return m ? m[1] : v; }
  if (v[0] === '"' || v[0] === "'") {
    const m = /^(["'])(.*)\1[ \t]+#.*$/.exec(v);
    return m ? `${m[1]}${m[2]}${m[1]}` : v;
  }
  return v.replace(/[ \t]+#.*$/, "");
}
// One scalar as YAML 1.2 (core schema) reads it: quoted text is text; unquoted
// true/false, null/~, and numbers are those, so an id the parser reads as a
// number (`93e6`) is keyed as the plugin keys it (readId: "93000000").
function scalar(raw) {
  const v = stripComment(raw.trim());
  if (v.length >= 2 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'")))) return v.slice(1, -1);
  if (/^(?:true|True|TRUE)$/.test(v)) return true;
  if (/^(?:false|False|FALSE)$/.test(v)) return false;
  if (v === "" || /^(?:null|Null|NULL|~)$/.test(v)) return null;
  if (/^0o[0-7]+$/.test(v)) return parseInt(v.slice(2), 8);
  if (/^0x[0-9a-fA-F]+$/.test(v)) return parseInt(v.slice(2), 16);
  if (/^[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?$/.test(v)) return Number(v);
  if (/^[-+]?\.(?:inf|Inf|INF)$/.test(v)) return v.startsWith("-") ? -Infinity : Infinity;
  if (/^\.(?:nan|NaN|NAN)$/.test(v)) return NaN;
  return v;
}
/** src/id-service.ts readId: a string as is, a finite number as its digits,
 *  anything else (null, a list, true) is no id. */
function readId(v) {
  if (typeof v === "string") return v;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

// ---- load the folder into a tree ------------------------------------------
function walkMarkdown(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (!RESERVED.has(e.name) && !e.name.startsWith(".")) walkMarkdown(p, out);
    } else if (e.isFile() && e.name.endsWith(".md")) out.push(p);
  }
  return out;
}

/** The `.stashpad-order.json` map, read like src/order-store.ts: only a JSON
 *  object counts (2026-12-06, review L2: a file holding `null` threw on every
 *  read verb), and each entry is read with readId, skipping what isn't an id.
 *  Opened without following links or blocking, and only if it is a real file
 *  of a sane size (review L3's FIFO, applied here too). */
function readSidecarObject(name) {
  let text;
  try {
    const fd = openSync(join(FOLDER_ABS, name), OPEN_FLAGS);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.size > 8 * 1024 * 1024) return null;
      text = readFileSync(fd, "utf8");
    } finally { closeSync(fd); }
  } catch { return null; }
  let parsed;
  try { parsed = JSON.parse(text); } catch { return null; }
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
}
function readOrderMap() {
  const map = new Map();
  const parsed = readSidecarObject(".stashpad-order.json");
  if (!parsed) return map;
  for (const [k, v] of Object.entries(parsed)) {
    if (!Array.isArray(v)) continue;
    const ids = [];
    for (const x of v) { const id = readId(x); if (id !== null && id !== "") ids.push(id); }
    map.set(k, ids);
  }
  return map;
}
/** 2026-12-06 (review R2 low): `.stashpad-sort.json`, read like
 *  src/sort-store.ts: each parent's saved sort mode; anything else is manual. */
const SORT_MODES = new Set(["manual", "created-asc", "created-desc", "modified-asc", "modified-desc", "title-az", "title-za"]);
function readSortModes() {
  const map = new Map();
  const parsed = readSidecarObject(".stashpad-sort.json");
  if (parsed) for (const [k, v] of Object.entries(parsed)) if (typeof v === "string" && SORT_MODES.has(v)) map.set(k, v);
  return map;
}
const titleCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
/** src/view-sort.ts compareForSort, on what sp has: `modified` (a string,
 *  else created), and the title as sp shows it. */
function compareForMode(a, b, mode) {
  const created = (n) => String(n.created || "");
  const modified = (n) => String((typeof n.fm.modified === "string" ? n.fm.modified : "") || n.created || "");
  switch (mode) {
    case "created-asc": return created(a).localeCompare(created(b));
    case "created-desc": return created(b).localeCompare(created(a));
    case "modified-asc": return modified(a).localeCompare(modified(b));
    case "modified-desc": return modified(b).localeCompare(modified(a));
    case "title-az": return titleCollator.compare(a.title, b.title);
    case "title-za": return titleCollator.compare(b.title, a.title);
    default: return 0;
  }
}
/** src/view.ts hoistListPinned: notes pinned "top" (or `true`) lead, "bottom"
 *  trail, each by when they were pinned; nothing pinned, nothing changes. */
function pinEdge(n) {
  const v = n.fm.listPinned;
  return v === true || v === "top" ? "top" : v === "bottom" ? "bottom" : null;
}
function hoistListPinned(ids, nodes) {
  if (!ids.some((id) => pinEdge(nodes.get(id)))) return ids;
  const at = (id) => { const v = nodes.get(id).fm.listPinnedAt; const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isNaN(t) ? 0 : t; };
  const byAt = (a, b) => at(a) - at(b);
  const top = ids.filter((id) => pinEdge(nodes.get(id)) === "top").sort(byAt);
  const bottom = ids.filter((id) => pinEdge(nodes.get(id)) === "bottom").sort(byAt);
  return [...top, ...ids.filter((id) => pinEdge(nodes.get(id)) === null), ...bottom];
}

function loadTree() {
  if (!existsSync(FOLDER_ABS)) die(`folder not found: ${FOLDER_ABS}`);
  const nodes = new Map();
  nodes.set(ROOT_ID, { id: ROOT_ID, parent: null, children: [], title: "(root)", fm: Object.create(null), body: "", path: null });
  for (const p of walkMarkdown(FOLDER_ABS)) {
    let text;
    try { text = readFileSync(p, "utf8"); } catch { continue; }
    const [fm, body] = parseFrontmatter(text);
    const id = readId(fm.id);
    if (!id) continue;
    if (id === ROOT_ID) {
      // 2026-12-06 (review L5): only the folder's OWN Home is the root. A
      // `__root__` note deeper down is a nested Stashpad's Home and is left
      // out (src/tree-index.ts 0.521.0); it used to overwrite the root's path.
      if (dirname(p) === FOLDER_ABS) nodes.get(ROOT_ID).path = p;
      continue;
    }
    let parent = readId(fm.parent);
    if (!parent || parent === id) parent = ROOT_ID; // self-parent guard (tree-index parity)
    const firstLine = (body.split("\n").find((l) => l.trim()) ?? "").trim();
    nodes.set(id, {
      id, parent, children: [],
      title: firstLine.replace(/^(?:[-*+]\s+)?\[[ xX]?\]\s*/, "").slice(0, 200) || "(empty)",
      fm, body, path: p,
      created: fm.created == null ? "" : fm.created,
    });
  }
  // Multi-node cycle guard, as src/tree-index.ts 0.620.3 does it (review L5):
  // only a node whose parent chain comes back to ITSELF goes to the root. A
  // node that merely leads into a cycle (C → A → B → A) keeps its parent; the
  // cycle is broken when one of its members is walked.
  for (const n of nodes.values()) {
    if (n.id === ROOT_ID) continue;
    const seen = new Set([n.id]);
    let p = n.parent ?? ROOT_ID;
    while (p !== ROOT_ID && nodes.has(p)) {
      if (p === n.id) { n.parent = ROOT_ID; break; }
      if (seen.has(p)) break;
      seen.add(p);
      p = nodes.get(p).parent ?? ROOT_ID;
    }
  }
  for (const n of nodes.values()) {
    if (n.id === ROOT_ID) continue;
    const parent = nodes.get(n.parent) ?? nodes.get(ROOT_ID);
    parent.children.push(n.id);
  }
  // created-asc with an id tie-break (String() both sides: a `created` can be
  // true or a list), then the explicit order override — tree-index.ts rules.
  // 2026-12-06 (review R2 low): then the parent's saved sort mode (a mode
  // other than manual ignores the manual order, as the app does), then
  // list-pinned notes to their ends.
  const order = readOrderMap();
  const modes = readSortModes();
  for (const n of nodes.values()) {
    n.children.sort((a, b) => String(nodes.get(a).created || "").localeCompare(String(nodes.get(b).created || "")) || String(a).localeCompare(String(b)));
    const mode = modes.get(n.id) ?? "manual";
    const explicit = mode === "manual" ? order.get(n.id) : null;
    if (mode !== "manual") n.children.sort((a, b) => compareForMode(nodes.get(a), nodes.get(b), mode));
    else if (explicit && explicit.length) {
      const posOf = new Map(explicit.map((id, i) => [id, i]));
      n.children.sort((a, b) => {
        const pa = posOf.has(a) ? posOf.get(a) : Infinity;
        const pb = posOf.has(b) ? posOf.get(b) : Infinity;
        return pa === pb ? 0 : pa - pb;
      });
    }
    n.children = hoistListPinned(n.children, nodes);
  }
  return nodes;
}

// ---- target resolution ----------------------------------------------------
function sift(hay, query) {
  const h = hay.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((t) => h.includes(t));
}

const listNotes = (ns) => ns.slice(0, 10).map((k) => `  ${k.id}  ${k.title.slice(0, 70)}`).join("\n");

/** The root, or a full id; null for anything else. 0.670.0 (review lows L388):
 *  an empty target (an unset shell variable) is an error, not the root. */
function rootOrId(nodes, target) {
  const t = target.trim();
  if (t === "/") return nodes.get(ROOT_ID);
  if (!t.replace(/\//g, "").trim() || t === ".") die("the target is empty. Use / for the top of the folder.");
  return nodes.get(target) ?? null;
}

/** `changes`: for a verb that changes the note it finds. 0.670.0 (review lows
 *  L389): there, a word that starts one note's id and is in another's title is
 *  ambiguous (`sp done a` toggled whichever note's id began with "a"). */
function resolveTarget(nodes, target, { changes = false } = {}) {
  const exact = rootOrId(nodes, target);
  if (exact) return exact;
  // unique id prefix
  const idHits = [...nodes.keys()].filter((id) => id !== ROOT_ID && id.startsWith(target));
  if (idHits.length === 1) {
    const hit = nodes.get(idHits[0]);
    const titled = changes ? nodes.get(ROOT_ID).children.map((id) => nodes.get(id)).filter((k) => k !== hit && sift(k.title, target)) : [];
    if (titled.length) die(`"${target}" starts one note's id and is in another's title. Give the whole id:\n${listNotes([hit, ...titled])}`);
    return hit;
  }
  if (idHits.length > 1) die(`ambiguous id prefix "${target}": ${idHits.slice(0, 8).join(", ")}`);
  // 0.670.1: `sp move <id> "Projects/$SUB"` with SUB unset is the same slip
  // as an empty target: it filed the note under Projects.
  if (changes && target.trim().replace(/^\//, "").split("/").some((s) => !s.trim())) die(`"${target}" has an empty part. Write the path without it.`);
  // 0.677.2: a full stop matched any title with one in it.
  if (changes && target.split("/").some((s) => /^\.{1,2}$/.test(s.trim()))) die(`"${target}" has a . or .. part, which Stashpad paths don't have. Write the note's name there.`);
  // title path
  let cur = nodes.get(ROOT_ID);
  for (const seg of target.split("/").map((s) => s.trim()).filter(Boolean)) {
    const kids = cur.children.map((id) => nodes.get(id));
    const hits = kids.filter((k) => sift(k.title, seg));
    if (hits.length === 0) die(`no child of "${cur.title}" matches "${seg}"`);
    if (hits.length > 1) {
      // prefer an exact-ish (startsWith) match before giving up
      const tight = hits.filter((k) => k.title.toLowerCase().startsWith(seg.toLowerCase()));
      if (tight.length === 1) { cur = tight[0]; continue; }
      die(`"${seg}" is ambiguous under "${cur.title}":\n${listNotes(hits)}`);
    }
    cur = hits[0];
  }
  return cur;
}

/** The parent for `add`. 0.670.0 (review lows L389): `sp add buy milk` (the `/`
 *  forgotten) put "milk" under whatever "buy" matched. So the parent is / , a
 *  full id, a path that starts with / (matched like any target), or the whole
 *  title of a top-level note. */
function resolveParent(nodes, target) {
  const exact = rootOrId(nodes, target);
  if (exact) return exact;
  if (target.trim().startsWith("/")) return resolveTarget(nodes, target.trim(), { changes: true });
  const plain = (s) => s.replace(/^#+\s+/, "").trim().toLowerCase();
  const hits = nodes.get(ROOT_ID).children.map((id) => nodes.get(id)).filter((k) => plain(k.title) === plain(target));
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) die(`more than one note is titled "${target}". Give the whole id:\n${listNotes(hits)}`);
  die(`"${target}" isn't a note's whole id or title, so nothing was added. To add at the top: sp add / "your text". To find the parent by some of its words: sp add "/${target}" "your text".`);
}

// ---- rendering ------------------------------------------------------------
function marker(n) {
  const fm = n.fm ?? {};
  if (fm.missed) return "✗";
  if (fm.task || fm.completed !== undefined || fm.due) return fm.completed ? "[x]" : "[ ]";
  return "   ";
}
function annot(n) {
  const bits = [];
  const fm = n.fm ?? {};
  if (fm.colorAlias) bits.push(`●${fm.colorAlias}`);
  else if (fm.color) bits.push(`●${fm.color}`);
  if (fm.due) bits.push(`due ${String(fm.due).slice(0, 16)}`);
  if (fm.repeat) bits.push(`↻ ${fm.repeat}`);
  if (n.children.length) bits.push(`+${n.children.length}`);
  return bits.length ? `  (${bits.join(", ")})` : "";
}
function line(n) {
  return `${n.id.padEnd(10)} ${marker(n)} ${n.title.slice(0, 80)}${annot(n)}`;
}
function breadcrumb(nodes, n) {
  const parts = [];
  const seen = new Set();
  let cur = n;
  while (cur && cur.id !== ROOT_ID && !seen.has(cur.id)) {
    seen.add(cur.id);
    parts.unshift(cur.title.slice(0, 40));
    cur = nodes.get(cur.parent);
  }
  return "/" + parts.join(" / ");
}

// ---- CDP bridge (writes + navigation) -------------------------------------
// Self-contained client for the obs-dev instance on :9222 (same protocol as
// scripts/obs-dev.mjs, including the SAME safety interlock: refuse to drive
// unless the target is the Claude Dev Vault, verified by name + sentinel).
//
// 2026-12-06 (review L4): the reply is waited for with a timeout and a close
// handler, and a CDP `error` reply is reported, not crashed on. When the
// answer is lost AFTER the command was sent, sp says the command may or may
// not have run (before, a closed socket exited 13 with no word at all).
const CDP_TIMEOUT_MS = 30000;
let cdpOpened = false;
async function cdpEvalRaw(body) {
  if (!SLOT_CFG) die(`${SLOT_VAR}="${SLOT}" isn't an obs-dev slot (a–z, aa–zz).`);
  const held = claimHeldElsewhere(SLOT);
  const purpose = typeof held?.purpose === "string" ? held.purpose.trim() : "";
  if (held) die(`slot ${SLOT} is claimed by another chat${purpose ? ` (${purpose.length > 80 ? purpose.slice(0, 79) + "…" : purpose})` : ""}, so sp won't drive it. Use your own slot: SP_SLOT=<x> (obs-dev slots lists them).`);
  cdpOpened = true;
  let targets;
  try { targets = await (await fetch(`http://localhost:${PORT}/json`, { signal: AbortSignal.timeout(1500) })).json(); }
  catch { die(`obs-dev slot ${SLOT} isn't reachable on :${PORT} — run: OBS_DEV_SLOT=${SLOT} scripts/obs-dev start`); }
  if (!Array.isArray(targets)) die(`:${PORT} isn't an Obsidian debug port (slot ${SLOT}).`);
  const page = targets.find((t) => t.type === "page" && /obsidian\.md|app:\/\/obsidian/.test(t.url)) || targets[0];
  if (!page) die("no CDP page target");
  const expr = `(async () => { try { const __r = await (async () => { ${body} })(); return JSON.stringify(__r) ?? "undefined"; } catch (e) { return JSON.stringify({ __error: String(e && e.stack || e) }); } })()`;
  const reply = await new Promise((res) => {
    let sent = false, done = false, ws = null;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { ws?.close(); } catch { /* already closed */ }
      res(v);
    };
    const lost = (why) => finish({ fail: sent
      ? `${why} after the command was sent, so it may or may not have run. Check with “sp ls” or in the app.`
      : `${why} before anything was sent; nothing ran.` });
    const timer = setTimeout(() => lost(`no answer from the app within ${CDP_TIMEOUT_MS / 1000}s`), CDP_TIMEOUT_MS);
    try { ws = new WebSocket(page.webSocketDebuggerUrl); }
    catch (e) { lost(`couldn't open the CDP connection (${e?.message ?? e})`); return; }
    ws.onopen = () => {
      sent = true;   // conservative: from here on, the command may have run
      ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: expr, awaitPromise: true, returnByValue: true } }));
    };
    ws.onmessage = (m) => {
      let msg;
      try { msg = JSON.parse(typeof m.data === "string" ? m.data : String(m.data)); } catch { return; }
      if (msg && msg.id === 1) finish({ msg });
    };
    ws.onerror = () => lost("the CDP connection failed");
    ws.onclose = () => lost("the CDP connection closed");
  });
  if (reply.fail) die(`CDP: ${reply.fail}`);
  const msg = reply.msg;
  if (msg.error) die(`CDP error: ${String(msg.error.message ?? JSON.stringify(msg.error)).replace(/\.+$/, "")}. The command may or may not have run; check with “sp ls” or in the app.`);
  const out = msg.result;
  if (!out) die("CDP: an empty reply. The command may or may not have run; check with “sp ls” or in the app.");
  if (out.exceptionDetails) die(`CDP eval exception: ${out.exceptionDetails.exception?.description ?? out.exceptionDetails.text}`);
  return out.result?.value;
}

// Blind review (2026-12-05): the safety check runs INSIDE every eval, in the
// same page as the action. Each eval re-picks a CDP page, so a check done once
// in one window could otherwise vouch for an action run in another vault's
// window. It also checks the instance's vault folder on disk against --vault,
// not just the name (a stale copy named "Claude Dev Vault" elsewhere passed).
// realpathSync.native: the on-disk letter case (plain realpathSync keeps a
// typed lowercase path, which would never match the app's basePath).
// 2026-12-06 (review M1): and that --folder is a folder of THIS vault in the
// app (a TFolder), on top of the disk checks in checkFolderInVault().
function vaultReal() { try { return realpathSync.native(VAULT); } catch { return VAULT; } }
function guardJs() {
  return `
    if (app.vault.getName() !== ${JSON.stringify(SLOT_CFG.vault)}) return { __safety: "the window is " + JSON.stringify(app.vault.getName()) };
    { const __f = app.vault.getAbstractFileByPath(${JSON.stringify(SLOT_CFG.sentinelFile)}); let __b = "";
      if (__f) { try { __b = await app.vault.cachedRead(__f); } catch {} }
      if (!__b.includes(${JSON.stringify(SLOT_CFG.sentinel)})) return { __safety: "no sentinel token" }; }
    { let __bp = (app.vault.adapter && app.vault.adapter.basePath) || "";
      try { __bp = require("fs").realpathSync.native(__bp); } catch {}
      if (__bp !== ${JSON.stringify(vaultReal())}) return { __safety: "its vault folder is " + JSON.stringify(__bp) }; }
    { const __L = window.__claudeVaultLock;
      if (__L && __L.owner && __L.owner !== ${JSON.stringify(OWNER)} && __L.expiresAt > Date.now()) return { __refused: "another chat is testing in this window (its “don't touch” banner is up), so sp won't drive it. Try again when it's done, or use your own slot (SP_SLOT)." }; }
    { const __fo = app.vault.getAbstractFileByPath(${JSON.stringify(FOLDER)});
      let __TF = null; try { __TF = require("obsidian").TFolder; } catch {}
      const __isF = !!__fo && (__TF ? __fo instanceof __TF : Array.isArray(__fo.children));
      if (!__isF) return { __refused: ${JSON.stringify(`“${FOLDER}” isn't a folder in the app yet (it may still be indexing): try again in a moment, or check --folder.`)} }; }
  `;
}
async function obsDevEval(js) {
  if (!SLOT_CFG) die(`${SLOT_VAR}="${SLOT}" isn't an obs-dev slot (a–z, aa–zz).`);
  // 2026-12-05: the targets were resolved in --vault; the app verbs act in the
  // slot's vault. They must be the same vault, or an id read in one is acted
  // on in the other.
  if (basename(VAULT) !== SLOT_CFG.vault) die(`--vault is “${basename(VAULT)}” but SP_SLOT=${SLOT} drives “${SLOT_CFG.vault}”. Point both at the same vault.`);
  // The slot's own vault, by name AND sentinel token (obs-dev's interlock)
  // AND folder on disk, checked in the same eval as the action.
  const raw = await cdpEvalRaw(guardJs() + js);
  let v;
  try { v = JSON.parse(raw); } catch { v = undefined; }
  if (!v || typeof v !== "object") die(`unexpected reply from the app: ${String(raw).slice(0, 200)}. The command may or may not have run; check with “sp ls” or in the app.`);
  if (v.__safety) die(`SAFETY ABORT — the instance on :${PORT} is not ${SLOT_CFG.vault} at ${vaultReal()} (slot ${SLOT}): ${v.__safety}. Refusing to drive.`);
  if (v.__refused) die(v.__refused);
  if (v.__error) die(`in-app error: ${v.__error}`);
  return v;
}
// Find the Stashpad view for FOLDER by duck-typing (no view-type constant needed).
const NO_VIEW = (folder) => `if (!view) return { __refused: ${JSON.stringify(`no open Stashpad view on folder ${folder} — run: sp open / --folder "${folder}" first`)} };`;
const FIND_VIEW = (folder) => `
  let view = null;
  app.workspace.iterateAllLeaves((l) => {
    const v = l.view;
    if (!view && v && typeof v.createNoteUnder === "function" && v.noteFolder === ${JSON.stringify(folder)}) view = v;
  });
  ${NO_VIEW(folder)}
`;

// ---- commands -------------------------------------------------------------

// 2026-12-05: a secure folder. Reads say what it is and stop (an empty list
// would look like data loss); add/done/move refuse before touching the app;
// info adds what the disk shows and, with --live, the app's state (no
// secrets: open or locked, which keys it has, a Replace key unfinished).
const SECURE = ["ls", "tree", "cat", "find", "path", "info", "add", "done", "move"].includes(CMD) ? secureFacts() : null;
if (SECURE) {
  if (["add", "done", "move"].includes(CMD)) {
    die(`“${FOLDER}” is a secure folder: notes can't be added, completed or moved from the terminal (the CLI never decrypts or takes a password). Do it in Stashpad.`);
  }
  if (CMD !== "info") { say(secureLine(SECURE)); process.exit(0); }
  say(`${FOLDER} @ ${VAULT}`);
  say(secureLine(SECURE));
  if (SECURE.files) say(`${SECURE.files} encrypted attached file${SECURE.files === 1 ? "" : "s"}.`);
  if (SECURE.oldKey) say("An old copy from “Replace key” is in “_old-key” (encrypted with the old key). Remove it in Stashpad once every device has the new key.");
  if (flags.live) {
    const r = await obsDevEval(`
      const p = app.plugins.plugins.stashpad;
      const enc = p.encryption;
      const f = ${JSON.stringify(FOLDER)};
      const s = p.secureSessionFor?.(f) ?? null;
      return {
        secure: !!enc.isSecureFolderKey?.(f),
        open: !!s,
        ownPassword: !!enc.secureHasOwnPassword?.(f),
        noRecoveryKey: !!enc.secureNoRecoveryKey?.(f),
        rekeyUnfinished: !!p.secureRekeyUnfinished?.(f),
        olderKeyNotes: s && typeof s.oldKeyNoteCount === "function" ? s.oldKeyNoteCount() : null,
      };`);
    if (!r.secure) say(`In the app (slot ${SLOT}): this device doesn't have the folder's secure key.`);
    else {
      const keys = r.noRecoveryKey ? "opens with your own password; no recovery key yet"
        : r.ownPassword ? "opens with your own password or the recovery key" : "opens with the recovery key only";
      say(`In the app (slot ${SLOT}): ${r.open ? "open" : "locked"}; ${keys}.`);
      if (r.rekeyUnfinished) say("A “Replace key” isn't finished: continue it in Stashpad.");
      if (r.olderKeyNotes) say(`${r.olderKeyNotes} note${r.olderKeyNotes === 1 ? " is" : "s are"} still on the older key.`);
    }
  }
  process.exit(0);
}

const nodes = VERBS.includes(CMD) ? loadTree() : null;

switch (CMD) {
  case "ls": {
    const t = resolveTarget(nodes, pos[0] ?? "/");
    say(`${breadcrumb(nodes, t)}  [${t.id}]`);
    for (const cid of t.children) say("  " + line(nodes.get(cid)));
    if (!t.children.length) say("  (no children)");
    break;
  }
  case "tree": {
    const t = resolveTarget(nodes, pos[0] ?? "/");
    const depth = flags.depth ?? 3;
    say(`${breadcrumb(nodes, t)}  [${t.id}]`);
    // 2026-12-06 (review R2 low): a stack, not recursion (a chain thousands
    // deep overflowed the call stack with a raw RangeError).
    const stack = depth >= 1 ? t.children.slice().reverse().map((cid) => [cid, 1]) : [];
    while (stack.length) {
      const [cid, d] = stack.pop();
      const n = nodes.get(cid);
      say("  ".repeat(d) + line(n));
      if (d + 1 <= depth) for (const k of n.children.slice().reverse()) stack.push([k, d + 1]);
    }
    break;
  }
  case "cat": {
    const t = resolveTarget(nodes, pos[0] ?? die("cat needs a target"));
    const fm = t.fm ?? {};
    say(`# ${breadcrumb(nodes, t)}`);
    say(`id: ${t.id}  parent: ${t.parent}  created: ${t.created ?? ""}`);
    const extras = Object.entries(fm).filter(([k]) => !["id", "parent", "created", "attachments", "modified", "author", "contributors", "parentLink", "children"].includes(k));
    if (extras.length) say(extras.map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("  "));
    if (Array.isArray(fm.attachments) && fm.attachments.length) say(`attachments: ${fm.attachments.join(", ")}`);
    say(`file: ${t.path}`);
    say("---");
    say(t.body.trimEnd());
    break;
  }
  case "find": {
    const q = pos.join(" ");
    if (!q.trim()) die("find needs a query");
    const hits = [...nodes.values()].filter((n) => n.id !== ROOT_ID && sift(n.body, q));
    for (const n of hits.slice(0, 50)) say(`${line(n)}\n    ${breadcrumb(nodes, n)}`);
    say(`${hits.length} match(es)${hits.length > 50 ? " (showing 50)" : ""}`);
    break;
  }
  case "path": {
    const t = resolveTarget(nodes, pos[0] ?? die("path needs a target"));
    say(breadcrumb(nodes, t) + `  [${t.id}]`);
    say(t.path ?? "(no file)");
    break;
  }
  case "info": {
    // Fix review (R2 low): --live was silently ignored on a plain folder
    // (it asks the app for a SECURE folder's state); a flag that does nothing
    // is refused like any other.
    if (flags.live) die(`--live applies to a secure folder only (it asks the app whether it's open or locked); “${FOLDER}” is a plain folder. Run sp info without it.`);
    const all = [...nodes.values()].filter((n) => n.id !== ROOT_ID);
    const tasks = all.filter((n) => n.fm.completed !== undefined || n.fm.task || n.fm.due);
    const open = tasks.filter((n) => !n.fm.completed);
    say(`${FOLDER} @ ${VAULT}`);
    say(`${all.length} notes, ${nodes.get(ROOT_ID).children.length} top-level, ${tasks.length} tasks (${open.length} open)`);
    break;
  }
  case "open": {
    const t = resolveTarget(nodes, pos[0] ?? die("open needs a target"));
    // 2026-12-06 (review L4): report what the app did, not what was asked.
    // 0.670.0 (review lows L392): opening a Stashpad tab on any other folder
    // makes it one (Home, subfolders, ids in its notes). The app decides, by the
    // check its own "open" uses: not discoverStashpadFolders(), which leaves out
    // folders hidden from the pickers (by default every name starting with "_").
    const r = await obsDevEval(`
      const __p = app.plugins.plugins.stashpad;
      if (__p.checkNewStashpadFolder(${JSON.stringify(FOLDER)}).why !== "already" && !__p.encryption.isSecureFolderKey(${JSON.stringify(FOLDER)})) return { __refused: ${JSON.stringify(`“${FOLDER}” isn't a Stashpad folder, and opening it here would turn it into one. Nothing was opened. (If it's brand new, try again in a moment; to make one, use Stashpad itself.)`)} };
      const __l = await __p.openDeepLinkTarget(${JSON.stringify(FOLDER)}, ${JSON.stringify(t.id)});
      return { opened: !!(__l && __l.leaf), how: (__l && __l.how) || null };`);
    if (!r.opened) die(`the app didn't open a tab for ${t.id}.`);
    say(`opened ${t.id} — ${t.title.slice(0, 60)}${r.how === "already-showing" ? " (a tab was already showing it)" : ""}`);
    break;
  }
  case "add": {
    const t = resolveParent(nodes, pos[0] ?? die("add needs a parent target (or /)"));
    const text = pos.slice(1).join(" ");
    if (!text.trim()) die("add needs note text");
    // Always pass the explicit id (ROOT_ID included): createNoteUnder treats
    // null as "the view's current drill-in focus", which is NOT necessarily root.
    // 2026-12-06 (review L1): the parent must be in the app's tree, or the new
    // note would hang from an id the plugin can't see (an orphan). And
    // createNoteUnder's null (it refused: a notice in the app says why) is
    // reported, not printed as "created null" (review L4). keepComposer
    // (0.670.0, review lows L390): undo / redo of this note leaves the text in
    // the tab's composer alone.
    const r = await obsDevEval(`${FIND_VIEW(FOLDER)}
      const pid = ${JSON.stringify(t.id)};
      if (pid !== "__root__" && !view.tree.get(pid)) return { __refused: ${JSON.stringify(`${t.id} isn't in the app's tree of ${FOLDER} (the disk and the app disagree; try again once the app has caught up). Nothing was created.`)} };
      const id = await view.createNoteUnder(${JSON.stringify(text)}, pid, { record: true, keepComposer: true });
      return { id: id == null ? null : String(id) };`);
    if (!r.id) die(`the app didn't create the note (it shows why in a notice).`);
    say(`created ${r.id} under ${t.id}`);
    break;
  }
  case "done": {
    const t = resolveTarget(nodes, pos[0] ?? die("done needs a target"), { changes: true });
    if (t.id === ROOT_ID) die("can't toggle the root");
    // 2026-12-06 (review L4): the new state is read back from the app after
    // the toggle (its completedState override, set before any cache event),
    // not guessed from the disk: a repeating task rolls to its next date and
    // stays open instead of completing.
    const r = await obsDevEval(`${FIND_VIEW(FOLDER)}
      const tid = ${JSON.stringify(t.id)};
      const node = view.tree.get(tid);
      if (!node) return { __refused: "id not in live tree (view on a different folder?)" };
      if (!node.file) return { __refused: "that note has no file in the app yet; try again in a moment. Nothing was changed." };
      const path = node.file.path;
      const was = typeof view.isCompleted === "function" ? !!view.isCompleted(node) : null;
      await view.toggleCompletedForNode(node);
      const st = view.completedState instanceof Map ? view.completedState.get(path) : undefined;
      const now = typeof st === "boolean" ? st
        : typeof view.isCompleted === "function" ? !!view.isCompleted(view.tree.get(tid) ?? node) : null;
      return { was, now };`);
    if (typeof r.now !== "boolean") say(`${t.id}: toggled (the app didn't say the new state; check with: sp cat ${t.id})`);
    else if (r.was === false && r.now === false) say(`${t.id} → done for now: it repeats, so it moved to its next date and stays open`);
    else say(`${t.id} → ${r.now ? "completed" : "reopened"}`);
    break;
  }
  case "move": {
    // 0.268.4: the first verb that replaces a MODAL rather than adding a new
    // capability. "Move to…" is a picker, and a picker is a dead end from a
    // terminal — the CLI could create and complete notes but never reorganise
    // them, so any task that needed reparenting stopped here.
    //
    // Drives `changeParent`, the method the picker calls once you have chosen,
    // rather than the picker's own UI. That is the durable seam: the modal's
    // markup changes often and this method does not, and it already handles
    // the tree update, the frontmatter write and the undo entry.
    const t = resolveTarget(nodes, pos[0] ?? die("move needs a target"), { changes: true });
    const destArg = pos[1] ?? die('move needs a destination (an id, a title, or "/" for root)');
    const dest = resolveTarget(nodes, destArg, { changes: true });
    if (t.id === ROOT_ID) die("can't move the root");
    if (t.id === dest.id) die("a note cannot be its own parent");
    const r = await obsDevEval(`${FIND_VIEW(FOLDER)}
      const node = view.tree.get(${JSON.stringify(t.id)});
      if (!node) return { __refused: "id not in live tree (view on a different folder?)" };
      // 2026-12-06 (review L1): the destination must be in the app's tree too,
      // or changeParent writes a parent the plugin can't see (an orphan) and
      // still returns true.
      const destId = ${JSON.stringify(dest.id)};
      if (destId !== "__root__" && !view.tree.get(destId)) return { __refused: ${JSON.stringify(`the destination ${dest.id} isn't in the app's tree of ${FOLDER} (the disk and the app disagree). Nothing was moved.`)} };
      // Guard the cycle here as well as in the plugin: a CLI is exactly where
      // someone types a descendant's id by mistake, and the failure mode is a
      // tree that cannot be rendered.
      let walk = view.tree.get(destId);
      const seenWalk = new Set();
      while (walk && walk.id !== "__root__" && !seenWalk.has(walk.id)) {
        if (walk.id === node.id) return { __refused: "that destination is inside the note you are moving" };
        seenWalk.add(walk.id);
        walk = walk.parent ? view.tree.get(walk.parent) : null;
      }
      const ok = await view.changeParent(node, destId, { silentSuccess: true });
      view.render();
      return { ok: ok === true };`);
    if (!r.ok) die("move refused by the plugin (a notice in the app says why)");
    say(`moved ${t.id} → ${dest.id === ROOT_ID ? "/" : dest.id}`);
    break;
  }
  default:
    say(helpText());
}

// The answer is printed. A WebSocket whose close handshake the far end never
// completes would otherwise hold the process open; this timer doesn't keep
// Node alive by itself (unref), so it only fires in that case.
// Fix review: only when a CDP connection was opened, and only once stdout has
// drained (the write callback runs after everything queued before it): a slow
// reader of piped output (`sp tree / | less`) was cut off at ~64 KB.
if (cdpOpened) process.stdout.write("", () => { setTimeout(() => process.exit(process.exitCode ?? 0), 2000).unref(); });
