/** 0.632.0 — plain files older versions of Stashpad left inside secure folders.
 *
 *  Before 0.629.0 some whole-vault passes treated a secure folder like any
 *  other Stashpad folder (its Home is a plain note) and wrote their own plain
 *  files into it: empty import / export folders (Rebootstrap), an OKF
 *  `index.md` (with no notes listed: secure notes aren't Markdown) and author
 *  pages under `_authors/` (the user's name, role and department). 0.629.0
 *  stopped every one of those writers; what they wrote stayed. None of it
 *  holds a secure note's text, but it is clutter, and while it's there a new
 *  secure folder can't be removed from the recovery-key screen.
 *
 *  Only files of exactly those shapes are offered for clean-up, and only
 *  after the person says yes (the command "Clean up leftover files in secure
 *  folders", or the offer shown when such a folder opens). They go to the
 *  trash, never deleted outright by Stashpad. A folder that has any file in
 *  it is left alone; an `_authors` folder goes whole only when it holds
 *  nothing but author pages; an `index.md` only when it is the OKF index.
 *
 *  Pure (no `obsidian` import): scripts/tests/secure-leftovers.test.ts. */

/** What was found in one secure folder. Paths are vault paths. */
export interface SecureLeftovers {
  folder: string;
  /** Import / export folders (and an empty `_authors`) with no file anywhere in them. */
  emptyFolders: string[];
  /** The OKF index note at the folder's top, or null. */
  okfIndex: string | null;
  /** Author pages (when `authorsDir` is set, they go with that folder). */
  authorPages: string[];
  /** The `_authors` folder, when it holds nothing but author pages: it goes whole. */
  authorsDir: string | null;
}

/** The folder names import and export used: the defaults, plus the ones set
 *  in settings (each a path inside the folder). A name that could reach
 *  outside the folder, or one of the secure folder's own subfolders, is left
 *  out. */
export function leftoverFolderNames(settingNames: readonly unknown[], own: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of ["_imports", "_exports", ...settingNames]) {
    if (typeof raw !== "string") continue;
    const n = raw.trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
    if (!n || n.split("/").some((s) => s === "" || s === "." || s === "..")) continue;
    const top = n.split("/")[0].toLowerCase();
    if (own.some((o) => o.toLowerCase() === top)) continue;
    const k = n.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(n);
  }
  return out;
}

/** Frontmatter keys and values of `text` (top-level `key: value` lines only),
 *  or null when it has no frontmatter block. */
function frontmatterLines(text: string): Map<string, string> | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) return null;
  const out = new Map<string, string>();
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (kv) out.set(kv[1], kv[2].trim());
  }
  return out;
}

/** The OKF index Stashpad writes (okf.ts buildOkfIndex): `type: index`, a
 *  title ending "(OKF index)", and its field legend line. */
export function isOkfIndexText(text: string): boolean {
  if (typeof text !== "string") return false;
  const fm = frontmatterLines(text);
  if (!fm || fm.get("type") !== "index") return false;
  if (!/\(OKF index\)$/.test(fm.get("title") ?? "")) return false;
  return text.includes("> Field legend: `okfType`");
}

/** One YAML value as buildAuthorStub (double-quoted) or Obsidian's own
 *  frontmatter writer (plain, or single-quoted) writes it, or null for
 *  anything else. */
function stubScalar(raw: string): string | null {
  // buildAuthorStub escapes only `\` and `"` (blind review round 3: any other
  // escape, e.g. \n, is a value it never wrote).
  if (/^"(?:[^"\\]|\\[\\"])*"$/.test(raw)) return raw.slice(1, -1).replace(/\\([\\"])/g, "$1");
  if (/^'(?:[^']|'')*'$/.test(raw)) return raw.slice(1, -1).replace(/''/g, "'");
  if (raw !== "" && raw === raw.trim() && !/^[-?:,[\]{}#&*!|>'"%@`]/.test(raw) && !/: |\s#/.test(raw)) return raw;
  return null;
}

/** An author page Stashpad writes (main.ts buildAuthorStub, or the same page
 *  after refreshAuthorStub rewrote it), untouched. Matched EXACTLY, line by
 *  line (blind review, twice: a page with any line of the person's own is
 *  theirs, not a leftover): `authorId:` first; then only `aliases:` with
 *  exactly one item, `role:`, `department:`, `bot: true` and `created:`,
 *  each at most once and each a single plain value; below the frontmatter,
 *  nothing but a `# Name` heading equal to that one alias. Any other key, a
 *  comment, a second alias, a multi-line value, other text: not a stub.
 *  Blind review round 3: the VALUES are checked too. `created` must be the
 *  timestamp Stashpad writes; `role` / `department` only ever come from the
 *  person's own settings, so they count only on their own page (`self.id`)
 *  and only when exactly equal to those settings. Anything else typed into
 *  them makes the page theirs. */
export function isAuthorStubText(
  text: string,
  self?: { id: string; role?: string; department?: string },
  /** Blind review round 4: when given, the alias must be one of the names
   *  known for that author id (their name now, or one they had); none
   *  known: not a stub. So an alias and heading both edited to the same
   *  text of the person's own don't pass. */
  names?: (authorId: string) => readonly string[],
  /** 0.637.0 (Convert to secure folder, blind review round 10): the role and
   *  department this device knows for an author id (the author registry).
   *  Someone else's page counts as untouched when its role / department are
   *  exactly those; without it, only this person's own page may carry them. */
  known?: (authorId: string) => { role?: string; department?: string } | null | undefined,
): boolean {
  if (typeof text !== "string") return false;
  const m = /^---\n([\s\S]*?)\n---(?:\n([\s\S]*))?$/.exec(text.replace(/\r\n/g, "\n"));
  if (!m) return false;
  const lines = m[1].split("\n");
  const idLine = /^authorId: ([A-Za-z0-9_-]+)$/.exec(lines[0] ?? "");
  if (!idLine) return false;
  const mine = !!self && self.id.trim() !== "" && idLine[1] === self.id.trim();
  const seen = new Set<string>(["authorId"]);
  let alias: string | null = null;
  for (let i = 1; i < lines.length; i++) {
    const kv = /^(aliases|role|department|bot|created):(?: (.*))?$/.exec(lines[i]);
    if (!kv || seen.has(kv[1])) return false;
    seen.add(kv[1]);
    if (kv[1] === "aliases") {
      if (kv[2] !== undefined) return false;
      const item = /^ {2}- (.+)$/.exec(lines[++i] ?? "");
      alias = item ? stubScalar(item[1]) : null;
      if (alias === null) return false;
      continue;
    }
    if (kv[2] === undefined) return false;
    if (kv[1] === "bot") { if (kv[2] !== "true") return false; continue; }
    const v = stubScalar(kv[2]);
    if (v === null) return false;
    if (kv[1] === "created") { if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/.test(v)) return false; continue; }
    const field = kv[1] === "role" ? "role" : "department";
    const want = mine ? self?.[field] : known?.(idLine[1])?.[field];
    if (typeof want !== "string" || want.trim() === "" || v !== want.trim()) return false;
  }
  if (alias === null || !seen.has("created")) return false;
  if (names && !names(idLine[1]).some((n) => typeof n === "string" && n.trim() !== "" && n.trim() === alias?.trim())) return false;
  const h = /^\s*# ([^\n]*?)\s*$/.exec(m[2] ?? "");
  return !!h && h[1] === alias.trim();
}

/** `paths` without any that sit inside another one in the list (a nested
 *  import / export setting would otherwise count, and try to move, a folder
 *  that goes with its parent: blind review). Order kept. */
export function dropNestedPaths(paths: readonly string[]): string[] {
  const low = paths.map((p) => p.toLowerCase());
  return paths.filter((_, i) => !low.some((o, j) => j !== i && low[i].startsWith(`${o}/`)));
}

/** How many items `l` would move to the trash (a whole `_authors` is one). */
export function leftoverItemCount(l: SecureLeftovers): number {
  return l.emptyFolders.length + (l.okfIndex ? 1 : 0) + (l.authorsDir ? 1 : l.authorPages.length);
}

/** Every path to move to the trash, folders before the files in them (a file
 *  inside a folder that goes whole isn't listed). */
export function leftoverPaths(l: SecureLeftovers): string[] {
  return [...l.emptyFolders, ...(l.okfIndex ? [l.okfIndex] : []), ...(l.authorsDir ? [l.authorsDir] : l.authorPages)];
}

/** Words for what was found, counts only (never a name): "2 empty folders,
 *  an OKF index note and 3 author pages". "" when nothing. */
export function secureLeftoverSummary(list: readonly SecureLeftovers[]): string {
  let folders = 0, index = 0, pages = 0;
  for (const l of list) {
    folders += l.emptyFolders.length;
    index += l.okfIndex ? 1 : 0;
    pages += l.authorPages.length;
  }
  const parts: string[] = [];
  if (folders) parts.push(folders === 1 ? "an empty folder" : `${folders} empty folders`);
  if (index) parts.push(index === 1 ? "an OKF index note" : `${index} OKF index notes`);
  if (pages) parts.push(pages === 1 ? "an author page" : `${pages} author pages`);
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}
