/* RL-8: how the settings fields that take typed text read it. Each field saves with
 * the parser here and shows the reading next to it, so the two can't differ. Pure. */
import { formatTimeChip, humanizeMs, parseAdjustMinutes, parseTimeOfDay } from "./time-words";
import { isReservedSubfolderName } from "./types";
import { inWords, readList, type Reading } from "./typed-reading";

const items = (raw: string): string[] => raw.split(",").map((s) => s.trim()).filter(Boolean);
const unique = (list: (string | null)[]): string[] => [...new Set(list.filter((x): x is string => !!x))];

// ---- quick due-date adjustments: "5m, 1h" ----
const adjust = (s: string): string | null => (parseAdjustMinutes(s) == null ? null : s.replace(/\s+/g, "").toLowerCase());
/** Each length of time once, as first written ("60m, 1h" is one button). */
export const parseAdjusts = (raw: string): string[] => {
  const seen = new Set<number>();
  return unique(items(raw).map(adjust)).filter((s) => { const m = parseAdjustMinutes(s) ?? 0; return !seen.has(m) && !!seen.add(m); });
};
export const readAdjusts = (raw: string): Reading =>
  readList(raw, (s) => { const m = parseAdjustMinutes(s); return m == null ? null : humanizeMs(m * 60_000); }, { empty: "no buttons" });

// ---- time presets: "9am, 17:00" ----
export const parseTimes = (raw: string): string[] => unique(items(raw).map(parseTimeOfDay));
export const readTimes = (raw: string): Reading =>
  readList(raw, (s) => { const t = parseTimeOfDay(s); return t && formatTimeChip(t); }, { empty: "no buttons" });

// ---- tags, without # ----
const tag = (s: string): string | null => s.replace(/^#+/, "").trim().replace(/\s+/g, "-") || null;
export const parseTagList = (raw: string): string[] => unique(items(raw).map(tag));
export const readTagList = (raw: string): Reading => readList(raw, (s) => { const t = tag(s); return t && `#${t}`; });

/** One word per line. */
export const parseWordLines = (raw: string): string[] => raw.split(/\r?\n/).map((x) => x.trim().toLowerCase()).filter(Boolean);

// ---- file types ----
/** The viewer's list: dots and capitals don't matter. */
export const parseExtList = (raw: string): Set<string> => new Set((raw || "").split(EXT_SPLIT).map(bareExt).filter(Boolean));
const EXT_SPLIT = /[,;\s]+/;
const bareExt = (s: string): string => s.trim().toLowerCase().replace(/^\.+/, "");
export const readExtList = (raw: string): Reading => readList(raw, (s) => { const e = bareExt(s); return e ? `.${e}` : null; }, { split: EXT_SPLIT, lead: "kept out: ", empty: "nothing is kept out" });

/** A companion file's ending, or null. `.md` would be the note itself. */
export function companionExt(s: string): string | null {
  const ext = (s.startsWith(".") ? s : `.${s}`).toLowerCase();
  return ext !== ".md" && /^\.[a-z0-9][a-z0-9._-]*$/.test(ext) ? ext : null;
}
export function parseCompanions(raw: string): { exts: string[]; rejected: string[] } {
  const all = raw.split(/[\s,]+/).filter(Boolean);
  return { exts: unique(all.map(companionExt)), rejected: unique(all.map((s) => (companionExt(s) ? null : s))) };
}
export const readCompanions = (raw: string): Reading =>
  readList(raw, (s) => { const e = companionExt(s); return e; }, { split: /[\s,]+/, lead: "encrypted with a note: files with its name plus ", empty: "only the note itself" });

// ---- folders ----
export const parsePrefixes = (raw: string): string[] => items(raw);
export function readPrefixes(raw: string): Reading {
  const all = parsePrefixes(raw);
  return { text: all.length ? `→ leaves out folders whose name starts with ${inWords(all.map((p) => `“${p}”`), "or")}` : "→ no folder is left out" };
}
export const parseFolders = (raw: string): string[] => raw.split(",").map((x) => x.trim().replace(/\/+$/, "")).filter(Boolean);
/** `known`: the Stashpad folders. A path that isn't one matches nothing. */
export const readFolders = (raw: string, known: readonly string[], empty: string, bad = "Not a Stashpad folder"): Reading =>
  readList(parseFolders(raw).join(","), (f) => (known.includes(f) ? f : null), { empty, bad });

// ---- the import and export subfolder, inside each Stashpad folder (0.693.4) ----
/** `problem`: why it can't be used (then nothing is saved). */
export interface SubfolderTyped { path: string; problem?: string }
const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
const segments = (raw: string): string[] => raw.split("/").map((s) => s.trim()).filter(Boolean);
function badSegment(segs: string[], own: string): string | undefined {
  const dots = segs.find((s) => s === "." || s === "..");
  if (dots) return `a folder can't be called “${dots}”.`;
  if (segs.some((s) => /[\\:]/.test(s))) return "a folder name can't have “\\” or “:”.";
  const taken = segs.find((s) => !same(s, own) && isReservedSubfolderName(s.toLowerCase()));
  return taken && `Stashpad keeps its own files in “${taken}”.`;
}
/** One name: files are taken from a folder of that name right below a Stashpad
 *  folder. Obsidian doesn't see one that starts with a dot. */
export function parseImportSubfolder(raw: string, exportFolder: string): SubfolderTyped {
  const segs = segments(raw), path = segs.join("/");
  const problem = badSegment(segs, "_imports")
    ?? (segs.length > 1 ? "type one folder name, without “/”."
      : path.startsWith(".") ? "Obsidian can't see a folder whose name starts with a dot."
        : path && segments(exportFolder).some((s) => same(s, path)) ? "that's the export folder." : undefined);
  return problem ? { path, problem } : { path };
}
export function parseExportSubfolder(raw: string, importFolder: string): SubfolderTyped {
  const segs = segments(raw), path = segs.join("/");
  const problem = badSegment(segs, "_exports") ?? (segs.some((s) => same(s, importFolder.trim())) ? "that's the import folder." : undefined);
  return problem ? { path, problem } : { path };
}
export const readSubfolder = (t: SubfolderTyped, empty: string): Reading =>
  t.problem ? { text: `Not used: ${t.problem}`, bad: true } : { text: `→ ${t.path ? `“${t.path}” in each Stashpad folder` : empty}` };

// ---- time zone, callout style, pause ----
export function readTimezone(raw: string, now: (zone: string) => string): Reading {
  const z = raw.trim();
  if (!z) return { text: "→ your system's time zone" };
  try { new Intl.DateTimeFormat(undefined, { timeZone: z }); }
  catch { return { text: `Not a time zone: “${z}”. Your system's is used instead.`, bad: true }; }
  return { text: `→ now ${now(z)}` };
}
export const parseCallout = (raw: string): string => (raw || "info").trim().replace(/[^a-z0-9-]/gi, "") || "info";
export function readCallout(raw: string, known: readonly string[]): Reading {
  const c = parseCallout(raw);
  return known.includes(c.toLowerCase()) ? { text: `→ ${c}` } : { text: `→ ${c}. Not one of Obsidian's own styles, so it looks like a plain note unless a theme or snippet adds it.`, bad: true };
}
const PAUSE = 300, PAUSE_MAX = 10_000;
export function parsePause(raw: string): number {
  const n = raw.trim() === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.min(PAUSE_MAX, n) : PAUSE;
}
export function readPause(raw: string): Reading {
  const n = Number(raw), ms = parsePause(raw), words = ms === 0 ? "no pause" : `${ms / 1000} second${ms === 1000 ? "" : "s"}`;
  if (raw.trim() !== "" && !(n >= 0)) return { text: `Not a number: “${raw.trim()}”. ${words} is used instead.`, bad: true };
  return { text: `→ ${words}${n > PAUSE_MAX ? ", the longest there is" : ""}` };
}
