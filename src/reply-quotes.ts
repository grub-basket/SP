/** What a reply stores of the note it answers: a link with its title (`replyTo`) and
 *  its first line (`replyToBlurb`). Pure. 0.709.1 (RL-15): while that note is
 *  encrypted, both are replaced by a line with its id. */
import { readId } from "./id-service";
import { homeOf } from "./readable/rules";
import type { Look } from "./readable/types";
import { parseIdFromFilename } from "./slug-service";
import type { ComposerDraft } from "./types";

const MAX = 120;

/** The first line with anything in it, without its markdown. */
export function replyBlurb(body: string): string {
  const line = body.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] ?? "";
  const clean = line.replace(/^#+\s*/, "").replace(/[*_`>~]/g, "").trim();
  return clean.length > MAX ? clean.slice(0, MAX) + "…" : clean;
}

/** `[[<path>|<Title>]]` resolves by path (Obsidian keeps it valid on rename) and shows the title. */
export function replyPayload(path: string, title: string, blurb: string): { link: string; blurb: string } {
  const safe = (title || "(untitled)").replace(/[[\]|]/g, " ").replace(/\s+/g, " ").trim() || "(untitled)";
  return { link: `[[${path.replace(/\.md$/i, "")}|${safe}]]`, blurb: blurb || safe };
}

export const secureReplyLine = (id: string): string => `Response to secure note ${id}`;

type Props = { replyTo?: unknown; replyToBlurb?: unknown } | null | undefined;
const pathIn = (raw: string): string | null => /^\s*\[\[\s*([^\]|]+?)\s*(?:\||\]\])/.exec(raw)?.[1].trim() ?? null;
const dirOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf("/")));

/** The encrypted note this reply is to, when its quote was replaced. */
export function replacedFor(fm: Props): string | null {
  const id = readId(fm?.replyTo)?.trim();
  return id && fm?.replyToBlurb === secureReplyLine(id) ? id : null;
}
export function replaceQuote(fm: Record<string, unknown>, id: string): void {
  fm.replyTo = id;
  fm.replyToBlurb = secureReplyLine(id);
}

/** The readable notes with this id that can be the one a reply near `near` is to.
 *  While a locked file holds the id, a copy in another Stashpad isn't it. */
export function readableTargets(id: string, near: string, look: Look): readonly string[] {
  const at = look.notes.get(id) ?? [], held = look.holds.get(id);
  const ok = held ? at.filter((p) => held.some((l) => homeOf(l.dir, look.folders) === homeOf(p, look.folders))) : at;
  const beside = ok.filter((p) => dirOf(p) === near);
  return beside.length ? beside : ok;
}

export interface ReplyState {
  /** The note it's to. */
  id: string;
  /** The folder that note is looked for in first. */
  near: string;
  /** Its quote is replaced. False: it still has the title and first line. */
  replaced: boolean;
  /** A note that can be the one it's to is readable. */
  here: boolean;
  /** It isn't, and something encrypted holds it. */
  locked: boolean;
  /** Nothing else can be the note it's to. False: there are copies of that note, and
   *  the reply doesn't say which one (0.709.2). */
  certain: boolean;
  /** Which of the notes a lock took it's to: their paths. */
  gone: readonly string[];
}
/** `gone`: path → id of the notes a lock just took. `resolves`: does a link from this
 *  reply lead to a note? Null: not a reply, its note is there, or nothing tells which
 *  note it was. */
export function replyState(path: string, fm: Props, look: Look, resolves: (link: string) => boolean, gone: ReadonlyMap<string, string> = new Map()): ReplyState | null {
  const raw = readId(fm?.replyTo)?.trim();
  if (!raw) return null;
  const replaced = !!replacedFor(fm), link = pathIn(raw)?.replace(/\.md$/i, "");
  if (link && resolves(link)) return null;
  const exact = link && gone.has(`${link}.md`) ? `${link}.md` : null;
  const id = exact ? gone.get(exact)! : link ? parseIdFromFilename(link.slice(link.lastIndexOf("/") + 1)) : raw;
  if (!id) return null;
  const near = link ? dirOf(link) : dirOf(path), home = homeOf(near, look.folders), copies = look.notes.get(id) ?? [];
  const inHome = (p: string): boolean => homeOf(p, look.folders) === home;
  const took = exact ? [exact] : [...gone].filter(([, of]) => of === id).map(([p]) => p), mine = took.filter(inHome);
  // One in its own Stashpad is the note. Else the one a lock took from there (the new
  // locked file may not be in the index yet).
  const here = copies.some(inHome) || (!mine.length && readableTargets(id, near, look).length > 0);
  if (here && !replaced) return null;
  const certain = !here && (!copies.length || mine.length > 0 || !!look.holds.get(id)?.some((l) => inHome(l.dir)));
  return { id, near, replaced, here, certain, gone: certain ? took : [], locked: !here && (look.holds.has(id) || (!!link && insideOf(look.whole, link))) };
}
/** Is it in a folder that's encrypted as a whole? */
export const insideOf = (whole: readonly string[], path: string): boolean => whole.some((f) => path.toLowerCase().startsWith(`${f.toLowerCase()}/`));

/** The drafts without the titles of notes that got encrypted (`gone`: path → id), or
 *  null when none names one. What was typed isn't touched. */
export function draftsWithout(drafts: Readonly<Record<string, ComposerDraft>>, gone: ReadonlyMap<string, string>): Record<string, ComposerDraft> | null {
  const out = { ...drafts }, ids = new Set(gone.values());
  let any = false;
  for (const [key, d] of Object.entries(drafts)) {
    if (d.sealed) continue;
    const replyTo = d.replyTo ? secureTarget(d.replyTo, gone) : null, origin = d.origin?.title && ids.has(d.origin.id) ? { id: d.origin.id, title: "" } : null;
    if (!replyTo && !origin) continue;
    // Newer than the same draft on another device, or that one's title comes back.
    out[key] = { ...d, ...(replyTo ? { replyTo } : {}), ...(origin ? { origin } : {}), modified: d.modified + 1 };
    any = true;
  }
  return any ? out : null;
}
/** What a reply being written keeps of a note that got encrypted: its id. Null: not one of them. */
export const secureTarget = <T extends { id: string; title: string; path: string }>(t: T, gone: ReadonlyMap<string, string>): T | null =>
  gone.get(t.path) === t.id ? { ...t, title: secureReplyLine(t.id), path: "" } : null;
