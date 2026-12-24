/** Default stop-words trimmed out of slugs. Editable in settings. */
import { charBefore, replaceUnless } from "./regex-guard";
export const DEFAULT_STOPWORDS = [
  "a","an","the","and","or","but","if","then","else","of","in","on","at","to",
  "for","with","by","from","as","is","are","was","were","be","been","being",
  "i","you","he","she","it","we","they","this","that","these","those","my",
  "your","our","their","do","does","did","so","just","very","really","im",
];

/** Strip inline Markdown syntax, leaving the visible text.
 *
 *  Titles in Stashpad come from a note's first body line, which is raw Markdown —
 *  so a breadcrumb read `📕 **Atomic Habits** — James Clear` complete with
 *  asterisks. Every consumer of a title is a PLAIN-TEXT context (the breadcrumb,
 *  the focused header, `title=` tooltips, the Obsidian tab title), and several of
 *  them cannot render HTML at all, so stripping is the fix that works everywhere
 *  — rendering Markdown would only have been possible in some of them.
 *
 *  Conservative on purpose: emphasis is only unwrapped when the delimiters look
 *  like real emphasis, so `snake_case_name` and `2 * 3` survive intact. Anything
 *  it doesn't recognise is left alone rather than mangled.
 */
export function stripInlineMarkdown(input: string): string {
  // Escapes are PROTECTED first, not stripped last. `\*not bold\*` otherwise
  // reaches the emphasis rules looking exactly like emphasis, and comes out as
  // `\not bold\` — asterisks eaten, backslashes kept, precisely backwards.
  // Placeholders use NUL, which can't occur in a note title.
  const escaped: string[] = [];
  let out = input.replace(/\\([\\`*_{}[\]()#+\-.!~=>])/g, (_m, ch: string) => {
    escaped.push(ch);
    return `\u0000${escaped.length - 1}\u0000`;
  });
  // Images before links, so alt text survives rather than the whole tag going.
  out = out.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  out = out.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // Wikilinks: [[Target|Alias]] shows the alias; [[Target]] shows the target.
  // The lookaheads require at least one character that is neither whitespace
  // NOR a delimiter in
  // part being kept. Without them `[^\]]+` happily matches pure whitespace, so
  // `[[   ]]` stripped to `   ` — the brackets silently vanished from the title
  // and the user saw an empty gap where they had typed something. An empty or
  // whitespace-only target is not a link to Obsidian either; it renders as
  // literal text, so leaving it alone is also the truthful thing to show.
  // The no-alias fallback excludes `|` as well, so a blank ALIAS (`[[Target| ]]`)
  // stays literal rather than falling through and rendering as `Target| `.
  // NB: `\S` alone is NOT enough — it matches `]`, so the closing bracket itself
  // satisfied the lookahead and `[[   ]]` still stripped. Caught by a unit pass.
  out = out.replace(/\[\[(?=[^\]|]*[^\s\]|])([^\]|]+)\|(?=[^\]]*[^\s\]])([^\]]+)\]\]/g, "$2");
  out = out.replace(/\[\[(?=[^\]|]*[^\s\]|])([^\]|]+)\]\]/g, "$1");
  // Leading block markers (heading hashes, quote, bullet, ordered marker).
  out = out.replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/, "");
  // Inline code — keep the code text, drop the backticks.
  out = out.replace(/`{1,3}([^`]+)`{1,3}/g, "$1");
  // Emphasis, longest delimiter first so *** isn't half-eaten by **.
  out = out.replace(/(\*\*\*|___)(\S(?:[\s\S]*?\S)?)\1/g, "$2");
  out = out.replace(/(\*\*|__)(\S(?:[\s\S]*?\S)?)\1/g, "$2");
  // Single-delimiter emphasis: require a non-word char outside and no space
  // just inside, which is what keeps `snake_case` and `a * b` untouched.
  out = replaceUnless(out, /\*(?!\s)([^*\n]*?[^*\s])\*(?![\w*])/g, (m) => /[\w*]/.test(charBefore(m)), (m) => m[1]);
  out = replaceUnless(out, /_(?!\s)([^_\n]*?[^_\s])_(?![\w_])/g, (m) => /\w/.test(charBefore(m)), (m) => m[1]);
  out = out.replace(/~~([^~]+)~~/g, "$1");
  out = out.replace(/==([^=]+)==/g, "$1");
  // Restore what the author escaped, as the bare character.
  out = out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => escaped[Number(i)] ?? "");
  return out.replace(/\s+/g, " ").trim();
}

const MAX_LEN = 50;

/** 0.230.0: URLs and file paths, removed from a title line BEFORE it is
 *  tokenised.
 *
 *  Without this, the tokeniser's "collapse every non-alphanumeric run to a
 *  space" rule shreds them into their own words: a note starting
 *  `Check https://example.com/q3/report?x=1` was named
 *  `Check-Https-Example-Com-Q3-Report-X-1`. The scheme and the domain are pure
 *  noise in a filename, and they crowd out the real words because the 50-char
 *  budget is spent left to right.
 *
 *  Deliberately keyed on a SLASH or a SCHEME, never on a bare dotted token:
 *  `import-service` calls bodyToSlug with a plain basename (`photo.png`), and
 *  treating that as a path would erase the only text it has.
 *
 *  Link text is KEPT, not dropped — `[the Q3 report](https://…)` should be
 *  titled "The Q3 Report". Only the target is noise. */
type SlugReplacer = string | ((...args: string[]) => string);
const URL_OR_PATH_RULES: Array<[RegExp, SlugReplacer]> = [
  // Obsidian embeds — an image/file transclusion contributes no title text.
  [/!\[\[[^\]]*\]\]/g, " "],
  // Markdown image — same reasoning; alt text is usually a filename.
  [/!\[[^\]]*\]\([^)]*\)/g, " "],
  // Markdown link: keep the LABEL, drop the target.
  [/\[([^\]]+)\]\([^)]*\)/g, "$1"],
  // Wikilink: keep the alias if there is one, else the last path segment.
  [/\[\[([^\]|]*)\|([^\]]+)\]\]/g, "$2"],
  [/\[\[([^\]]+)\]\]/g, (_m: string, target: string) => target.split("/").pop() ?? target],
  // Scheme-bearing URLs (http, https, ftp, obsidian, file, …) and mailto.
  [/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, " "],
  [/\bmailto:\S+/gi, " "],
  // Bare www. hosts, which carry no scheme but are still URLs.
  [/\bwww\.\S+/gi, " "],
  // Bare email addresses.
  [/\b[^\s@]+@[^\s@]+\.[a-z]{2,}\b/gi, " "],
  // Windows absolute paths: C:\Users\... — before the POSIX rule, since the
  // drive letter would otherwise look like a scheme.
  [/\b[a-z]:\\[^\s]*/gi, " "],
  // POSIX-ish paths: anything containing a slash that is not lone punctuation.
  // Covers /a/b, ./a, ../a, a/b/c.md, ~/notes.
  [/(?:^|\s)[~.]{0,2}\/[^\s]*/g, " "],
  // Bare relative paths, but ONLY when they are unmistakably paths: either a
  // file extension at the end, or two-plus slashes. A single slash between two
  // plain words is far more often prose — "3/4", "and/or", "km/h", "24/7" —
  // and eating those turned "Ratio was 3/4 of target" into "Ratio-Target".
  // Missing `docs/guide` (one slash, no extension) is the deliberate trade:
  // a false negative leaves a slightly noisy title, a false positive deletes
  // real words.
  [/(?:^|\s)[^\s/]+\/[^\s]*\/[^\s]*/g, " "],
  [/(?:^|\s)[^\s/]+\/[^\s]*\.[a-z0-9]{1,8}\b/gi, " "],
];

/** 0.232.0: which kinds of noise a title line contained. Drives the trailing
 *  marker — see MARKER_URL / MARKER_PATH. */
export function detectUrlsAndPaths(line: string): { url: boolean; path: boolean } {
  // Links and embeds contribute their LABEL, not their target, so resolve them
  // first — otherwise `[report](https://x)` and `[[A/B]]` would report a path
  // that the title never contained.
  const delinked = line
    .replace(/!\[\[[^\]]*\]\]/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\(([^)]*)\)/g, "$1 $2")
    .replace(/\[\[[^\]]*\]\]/g, " ");
  const URL_RES = [
    /\b[a-z][a-z0-9+.-]*:\/\/\S+/gi,
    /\bmailto:\S+/gi,
    /\bwww\.\S+/gi,
    /\b[^\s@]+@[^\s@]+\.[a-z]{2,}\b/gi,
  ];
  let rest = delinked;
  let url = false;
  for (const re of URL_RES) {
    if (re.test(rest)) url = true;
    re.lastIndex = 0;
    rest = rest.replace(re, " ");
  }
  // Path detection runs on what REMAINS after URLs are gone, mirroring the
  // order in URL_OR_PATH_RULES. Without this a plain https:// URL matched the
  // multi-slash path rule and every link got BOTH markers.
  const path = /\b[a-z]:\\[^\s]*/i.test(rest)
    || /(?:^|\s)[~.]{0,2}\/[^\s]*/.test(rest)
    || /(?:^|\s)[^\s/]+\/[^\s]*\/[^\s]*/.test(rest)
    || /(?:^|\s)[^\s/]+\/[^\s]*\.[a-z0-9]{1,8}\b/i.test(rest);
  return { url, path };
}

/** Trailing markers. All-caps "URL" survives the proper-caser untouched;
 *  "File-Path" is written pre-cased for the same reason. */
const MARKER_URL = "URL";
const MARKER_PATH = "File-Path";

/** Strip URLs/paths from a title line. Exported for testing and so callers can
 *  reason about what the title will contain. */
export function stripUrlsAndPaths(line: string): string {
  let out = line;
  for (const [re, rep] of URL_OR_PATH_RULES) {
    out = typeof rep === "string" ? out.replace(re, rep) : out.replace(re, rep);
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Last readable segment of the first URL/path in a line — the fallback when
 *  stripping removes EVERYTHING, so a note whose entire first line is a link
 *  gets a useful name instead of "Untitled".
 *  `https://example.com/q3/quarterly-report?x=1` → `quarterly report`. */
function salvageFromUrl(line: string): string {
  const m = line.match(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+|[~.]{0,2}\/[^\s]+|\b[^\s/]+\/[^\s]+/i);
  if (!m) return "";
  // Drop query + hash, then take the last non-empty path segment.
  const bare = m[0].replace(/[?#].*$/, "").replace(/\/+$/, "");
  const segs = bare.split("/").filter(Boolean);
  let last = segs.pop() ?? "";
  // A bare host (no path) — use its main label: example.com -> example.
  if (segs.length === 0 || /^[a-z][a-z0-9+.-]*:$/i.test(segs[0] ?? "")) {
    last = last.replace(/^www\./i, "");
    const labels = last.split(".").filter(Boolean);
    if (labels.length > 1) last = labels[labels.length - 2];
  }
  // Strip a file extension, then let the normal tokeniser handle the rest.
  return last.replace(/\.[a-z0-9]{1,8}$/i, "").replace(/[-_+]+/g, " ").trim();
}

/** What a line that is NOTHING BUT a reference actually points at.
 *
 *  0.268.0: stripping links and embeds leaves an empty string for a line that
 *  was only a reference, and `salvageFromUrl` only rescues things containing a
 *  slash. An attachment note therefore fell through to "Untitled" — and those
 *  are the notes that most need a name, since they are usually created BY
 *  attaching a file and have no prose to borrow from.
 *
 *  Returns the kind (so the title can say what it is holding), a label to name
 *  it with, and the file extension where there is one.
 *
 *  Order matters: an embed is checked before a plain wikilink because `![[x]]`
 *  also matches `[[x]]`, and a deep link before a generic URL because
 *  `obsidian://` is a URL too. */
export function classifyReferenceOnly(line: string): { kind: "Attachment" | "Deeplink" | "Link"; label: string; ext: string } | null {
  const trimmed = line.trim();
  const base = (target: string): { label: string; ext: string } => {
    const clean = target.split(/[?#]/)[0].replace(/\/+$/, "");
    const leaf = clean.split("/").pop() ?? clean;
    const m = /^(.*?)\.([A-Za-z0-9]{1,8})$/.exec(leaf);
    return m
      ? { label: m[1].replace(/[-_+]+/g, " ").trim(), ext: m[2].toUpperCase() }
      : { label: leaf.replace(/[-_+]+/g, " ").trim(), ext: "" };
  };

  // Obsidian embed: ![[file.png]] or ![[file.png|300]]
  let m = /^!\[\[([^\]|]+)(?:\|[^\]]*)?\]\]$/.exec(trimmed);
  if (m) { const b = base(m[1]); return { kind: "Attachment", label: b.label, ext: b.ext }; }
  // Markdown image: ![alt](path). The alt text is usually the filename again,
  // so the target is the more reliable name.
  m = /^!\[[^\]]*\]\(([^)]+)\)$/.exec(trimmed);
  if (m) { const b = base(m[1]); return { kind: "Attachment", label: b.label, ext: b.ext }; }
  // Deep link, ours or another app's.
  m = /^<?((?:obsidian|stashpad):\/\/\S+?)>?$/i.exec(trimmed);
  if (m) {
    const b = base(m[1].replace(/^[a-z]+:\/\//i, ""));
    return { kind: "Deeplink", label: b.label || "link", ext: "" };
  }
  // Wikilink, alias first when there is one.
  m = /^\[\[([^\]|]+)(?:\|([^\]]+))?\]\]$/.exec(trimmed);
  if (m) {
    const b = base(m[2] ? m[2] : m[1]);
    return { kind: "Link", label: b.label, ext: b.ext };
  }
  // Markdown link with a label worth using.
  m = /^\[([^\]]+)\]\([^)]*\)$/.exec(trimmed);
  if (m) return { kind: "Link", label: m[1].trim(), ext: "" };
  // Bare URL.
  m = /^<?((?:[a-z][a-z0-9+.-]*:\/\/|www\.)\S+?)>?$/i.exec(trimmed);
  if (m) {
    const b = base(m[1].replace(/^[a-z][a-z0-9+.-]*:\/\//i, "").replace(/^www\./i, ""));
    return { kind: "Link", label: b.label || "link", ext: b.ext };
  }
  return null;
}

export function bodyToSlug(body: string, stopwords: string[] = DEFAULT_STOPWORDS): string {
  const stopSet = stopwords instanceof Set ? stopwords : new Set(stopwords.map((s) => s.toLowerCase()));
  const rawFirstLine = (body.split(/\r?\n/).find((l) => l.trim().length > 0) ?? "").trim();
  if (!rawFirstLine) return "Untitled";
  // 0.230.0: drop URLs and file paths before tokenising. If that empties the
  // line, the line WAS a link — salvage its last path segment rather than
  // falling through to "Untitled", which would name every link-only note the
  // same thing and collide their filenames.
  // 0.232.0: note WHAT was stripped, so the title can carry a trailing marker.
  // The words themselves are still dropped (a domain in a filename is noise) —
  // the marker exists purely so "URL" / "File Path" are searchable when you know
  // a note contains a link but not what it said.
  const found = detectUrlsAndPaths(rawFirstLine);
  const markers: string[] = [];
  if (found.url) markers.push(MARKER_URL);
  if (found.path) markers.push(MARKER_PATH);
  const markerSuffix = markers.length ? `-${markers.join("-")}` : "";

  // 0.268.0: a line that is NOTHING BUT a reference is named after what it
  // points at, prefixed with the kind of thing it is.
  //
  // Checked BEFORE stripping, not after. Stripping keeps a wikilink's alias, so
  // `[[Q3|Quarterly numbers]]` never reached the empty-string branch and came
  // out as bare prose, indistinguishable from a note that actually said
  // "Quarterly numbers". An attachment fared worse: embeds strip to nothing and
  // the URL salvage only rescues things containing a slash, so those notes
  // landed on "Untitled" — useless, and colliding with every other one, on
  // exactly the notes that have no prose to fall back on.
  //
  // TEXT STILL WINS. The classifier is anchored to the whole line, so anything
  // with prose beside the link takes the ordinary path below.
  const ref = classifyReferenceOnly(rawFirstLine);
  if (ref) {
    const head = ref.ext ? `${ref.kind} ${ref.ext}` : ref.kind;
    // Back through the tokeniser so length, casing and stopwords stay in one
    // place. The prefix is passed as a word and survives because it is not a
    // stopword.
    const slugged = bodyToSlug(`${head} ${ref.label}`.trim(), stopwords);
    if (slugged && slugged !== "Untitled") return slugged;
  }

  let firstLine = stripUrlsAndPaths(rawFirstLine);
  if (!firstLine) firstLine = salvageFromUrl(rawFirstLine);
  // A line that was ONLY a link still gets marked, so it is findable.
  if (!firstLine) return markerSuffix ? `Untitled${markerSuffix}` : "Untitled";
  // Simplified slug rule (0.59.0): strip apostrophe-likes WITHOUT
  // splitting the word ("don't" → "dont", not "don t" or "Don"), then
  // collapse every other non-alphanumeric run to a space, tokenise,
  // drop stopwords, proper-case, join with hyphens. Earlier rule
  // specially handled English contraction tails and over-aggressively
  // dropped the second half — losing "t" off "don't" to leave "Don".
  // Apostrophe class covers ASCII ', U+2019, U+02BC, U+2018, U+201A, U+201B.
  const noQuotes = firstLine.replace(/['‘-‛ʼ]/g, "");
  const words = noQuotes
    .replace(/[^A-Za-z0-9\s]+/g, " ")
    .split(/\s+/)
    .filter((w) => w && !stopSet.has(w.toLowerCase()))
    .map((w) => {
      // Smart proper-case: preserve all-caps tokens (HCC, NASA, US, etc.)
      // so acronyms don't read as "Hcc". A token counts as all-caps if
      // every alphabetic char is uppercase AND it has at least 2 chars
      // (single letters like "A" stay first-cap-only). Mixed-case tokens
      // get the standard "first up, rest down" treatment.
      if (w.length >= 2 && /^[A-Z0-9]+$/.test(w)) return w;
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    });
  // Reserve the marker's width up front. The word loop spends the 50-char
  // budget left to right and STOPS at the limit, so appending afterwards would
  // let a long title push the marker past MAX_LEN — or drop it entirely, which
  // is precisely the case (a long line containing a link) the marker is for.
  const budget = MAX_LEN - markerSuffix.length;
  let slug = "";
  for (const w of words) {
    const next = slug ? `${slug}-${w}` : w;
    if (next.length > budget) break;
    slug = next;
  }
  if (!slug) return markerSuffix ? `Untitled${markerSuffix}` : "Untitled";
  return `${slug}${markerSuffix}`;
}

/** `prefix` is the optional date-time prefix (see formatDatePrefix); "" = none. */
export function buildFilename(slug: string, id: string, prefix = ""): string {
  return prefix ? `${prefix}-${slug}-${id}.md` : `${slug}-${id}.md`;
}

// ── Date-time file-name prefix (0.580.0) ─────────────────────────────────────
// `2026-10-22-1430-Grocery-List-k7m3pq.md`: the creation time in front so a
// plain file explorer sorts notes and attachments by when they were made.
// Year-month-day order is fixed (it is the only order that sorts correctly by
// name); the user picks the separator between the date parts, or none.
//
// THE NO-FIGHT RULE. Title-change renames (reslug, Rebootstrap's slug pass)
// decide "is this name up to date?" with noteNameMatches, which accepts the
// `<slug>-<id>.md` tail with OR without the note's own date prefix in front. So
// the prefix is never the reason for a title rename, a title rename never adds
// or strips one (it carries the existing prefix over verbatim), and only the
// explicit add/remove-dates command changes the prefix on an existing file.
//
// "The note's own date prefix" = a leading date-time whose minute is the note's
// `created` time (allowing whole-hour time-zone shifts), so a TITLE that starts
// with some other date-time ("2026-10-22 1500 standup", made at 14:30) is never
// mistaken for one. The bulk sweep goes further and reads each note's title.

export type DatePrefixSep = "-" | "." | "_" | "";
export const DATE_PREFIX_SEPS: readonly DatePrefixSep[] = ["-", ".", "_", ""];

const pad2 = (n: number): string => String(n).padStart(2, "0");

/** Local-time `YYYY<sep>MM<sep>DD-HHmm` for `ms`. */
export function formatDatePrefix(ms: number, sep: DatePrefixSep): string {
  const d = new Date(ms);
  return `${d.getFullYear()}${sep}${pad2(d.getMonth() + 1)}${sep}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}`;
}

/** The prefix for a NEW file made at `ms`, or "" when the setting is off. */
export function datePrefixFor(
  s: { fileDatePrefix?: boolean; fileDatePrefixSep?: DatePrefixSep },
  ms: number,
): string {
  if (!s.fileDatePrefix || !Number.isFinite(ms)) return "";
  const sep = DATE_PREFIX_SEPS.includes(s.fileDatePrefixSep as DatePrefixSep) ? s.fileDatePrefixSep! : "-";
  return formatDatePrefix(ms, sep);
}

// Any separator variant, followed by the joining dash. The date separator must
// repeat (`\2`) so `2026-10.22` is not a prefix.
const DATE_PREFIX_RE = /^(\d{4})([-._]?)(\d{2})\2(\d{2})-(\d{2})(\d{2})-/;

/** Split a leading date-time prefix off `name` by SHAPE alone. `prefix` excludes
 *  the joining dash; `ms` is its local time. Null when there is none or the
 *  numbers are not a real date. Shape alone cannot tell a prefix from a title
 *  that starts with a date — callers that care check `ms` against the note's
 *  created time (prefixFitsCreated). */
export function splitDatePrefix(name: string): { prefix: string; rest: string; ms: number } | null {
  const m = name.match(DATE_PREFIX_RE);
  if (!m) return null;
  const y = +m[1], mo = +m[3], d = +m[4], h = +m[5], mi = +m[6];
  if (y < 1970 || mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const date = new Date(y, mo - 1, d, h, mi);
  if (date.getMonth() !== mo - 1) return null; // 2026-02-31
  return { prefix: m[0].slice(0, -1), rest: name.slice(m[0].length), ms: date.getTime() };
}

/** `stem` (a basename without its `-<id>`) with its date prefix re-dated to
 *  `ms`, keeping the separator it was written with. Unchanged when it has no
 *  prefix that fits `createdMs` (e.g. a title that merely starts with a date). */
export function redateStem(stem: string, ms: number, createdMs: number | null): string {
  const sp = splitDatePrefix(stem);
  if (!sp || !sp.rest || !prefixFitsCreated(sp.ms, createdMs)) return stem;
  const sep = (/^\d{4}([-._])/.exec(sp.prefix)?.[1] ?? "") as DatePrefixSep;
  return `${formatDatePrefix(ms, sep)}-${sp.rest}`;
}

/** Could `prefixMs` be this file's own creation stamp? The prefix is `created`
 *  cut to the minute in SOME time zone, so the gap must be a whole number of
 *  quarter hours (every real UTC offset is one: +5:30, +5:45, …) up to 14h,
 *  give or take that minute. A title time that is merely close (14:20 vs 14:30)
 *  does not fit. With no created time to check against, the shape is trusted.
 *  (The bulk sweep does not rely on this for notes: it reads the title.) */
export function prefixFitsCreated(prefixMs: number, createdMs: number | null): boolean {
  if (createdMs == null) return true;
  const diff = Math.abs(prefixMs - createdMs);
  for (let q = 0; q <= 56; q++) if (Math.abs(diff - q * 900_000) < 60_000) return true;
  return false;
}

/** Is `name` already the right file name for this slug + id? True for
 *  `<slug>-<id>.md` and for `<any date prefix>-<slug>-<id>.md`. This is the
 *  check every title-change rename must use (see THE NO-FIGHT RULE above). */
export function noteNameMatches(name: string, slug: string, id: string, createdMs: number | null = null): boolean {
  const tail = `${slug}-${id}.md`;
  if (name === tail) return true;
  if (!name.endsWith(`-${tail}`)) return false;
  const sp = splitDatePrefix(name.slice(0, name.length - tail.length));
  return !!sp && sp.rest === "" && prefixFitsCreated(sp.ms, createdMs);
}

/** The new name for a title-change rename, or null when `current` is already
 *  right. The file's own date prefix (if any) is carried over verbatim: a title
 *  edit never adds, strips or reformats it — that is the bulk command's job. */
export function reslugName(current: string, slug: string, id: string, createdMs: number | null): string | null {
  if (noteNameMatches(current, slug, id, createdMs)) return null;
  const sp = splitDatePrefix(current);
  // Only keep it when it is this note's own stamp, not a title that starts with
  // a date (e.g. "2026-03-01 1200 standup" → slug starts with digits).
  const prefix = sp && sp.rest && prefixFitsCreated(sp.ms, createdMs) ? sp.prefix : "";
  const next = buildFilename(slug, id, prefix);
  return next === current ? null : next;
}

/** A display title from a note's basename (fallback when the body is not
 *  available): drops the date prefix and the `-<id>` tail, dashes → spaces.
 *  Callers trim. */
export function titleFromBasename(basename: string): string {
  const sp = splitDatePrefix(basename);
  // Keep the "prefix" when nothing but the id follows it: then it IS the title.
  const base = sp && sp.rest && !/^[a-z0-9]{4,12}$/.test(sp.rest) ? sp.rest : basename;
  return base.replace(/-[a-z0-9]{4,12}$/, "").replace(/-/g, " ");
}

/** Frontmatter `created` → epoch ms (ISO string or number), null if unusable.
 *  A date-only value ("2026-03-05", common in imported notes) is LOCAL midnight:
 *  Date.parse reads it as UTC midnight, which is the previous day west of UTC. */
export function createdMsOf(v: unknown): number | null {
  if (v instanceof Date) v = v.getTime();
  if (typeof v === "string") {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim());
    if (d) return new Date(+d[1], +d[2] - 1, +d[3]).getTime();
  }
  const ms = typeof v === "number" ? v : typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** An attachment's upload time from its `-<stamp>` suffix (base36 ms, see
 *  buildAttachmentName), or null. `stem` is the name without its extension. */
export function attachmentStampMs(stem: string): number | null {
  const m = stem.match(/-([0-9a-z]{7,9})$/);
  if (!m) return null;
  const ts = parseInt(m[1], 36);
  if (!Number.isFinite(ts) || ts < 1.42e12 || ts > Date.now() + 86_400_000) return null;
  return ts;
}

export function parseIdFromFilename(basename: string): string | null {
  // Match EXACTLY what buildFilename emits: a trailing `-<id>` where <id> is
  // 6 chars from id-service's alphabet (no l/o/0/1). The old {4,12} + full
  // a-z0-9 class matched ordinary trailing words — `meeting-notes` and
  // `quick-notes` both parsed to the same "notes", colliding the synthetic
  // node ids minted for non-Stashpad files. (0.140.5 review.) The `-N`
  // rename uniquifier keeps `-<id>` last, so this still recovers the id.
  const m = basename.match(/-([abcdefghijkmnpqrstuvwxyz23456789]{6})$/);
  return m ? m[1] : null;
}

/** True for a real generated Stashpad note id: exactly 6 chars from id-service's
 *  alphabet — the same shape `parseIdFromFilename` recovers, so a filename built
 *  with it round-trips. Used to safely fall back to the FRONTMATTER id when a
 *  file's name lacks the `-<id>` suffix (repairing hand-renamed notes) without
 *  ever renaming a foreign file that merely carries some other `id:` value. */
export function isNoteId(id: unknown): id is string {
  return typeof id === "string" && /^[abcdefghijkmnpqrstuvwxyz23456789]{6}$/.test(id);
}

/** Place an attachment's uniquifier stamp at the END of the filename (just
 *  before the extension) rather than the start:
 *  `buildAttachmentName("photo.png", "lqf3k2a9") === "photo-lqf3k2a9.png"`.
 *  Files with no extension just get `-<stamp>` appended. 0.109.0 — the stamp
 *  used to be a prefix (`lqf3k2a9-photo.png`); suffixing keeps the readable
 *  name first and the original extension last. */
export function buildAttachmentName(originalName: string, stamp: string, prefix = ""): string {
  const dot = originalName.lastIndexOf(".");
  const name = dot > 0
    ? `${originalName.slice(0, dot)}-${stamp}${originalName.slice(dot)}`
    : `${originalName}-${stamp}`;
  return prefix ? `${prefix}-${name}` : name;
}

/** Detect a legacy *prefix*-stamped attachment name (`<stamp>-<rest>`) so
 *  rebootstrap can migrate it to the suffix form. The stamp was
 *  `Date.now().toString(36)` (8 base36 chars). To avoid renaming user files
 *  that merely start with a short token, only match when the prefix decodes to
 *  a plausible recent millisecond timestamp. Returns `{ stamp, rest }` or null.
 *  After migration the name is `<rest-base>-<stamp>.<ext>`, whose leading token
 *  is the human name — so this won't re-match and the migration is idempotent.
 */
export function parseLegacyAttachmentPrefix(basename: string): { stamp: string; rest: string } | null {
  const m = basename.match(/^([0-9a-z]{7,9})-(.+)$/);
  if (!m) return null;
  const ts = parseInt(m[1], 36);
  // base36 ms timestamps land ~2015-01-01 (1.42e12) onward; cap a day past now.
  if (!Number.isFinite(ts) || ts < 1.42e12 || ts > Date.now() + 86_400_000) return null;
  return { stamp: m[1], rest: m[2] };
}
