/* 0.689.0 (RL-12): plain files in a secure folder, turned into encrypted notes, and
 * one of those turned back into the file it was. Pure: what becomes what, and the
 * words. The reading, writing and removing is secure-import-run.ts. */
import { ROOT_ID } from "./types";
import { readId } from "./id-service";
import { secureFmFrom, secureTagsFrom } from "./secure-convert";
import type { SecureNoteHeader } from "./secure-note-format";

/** Kept in the note's encrypted header: where the file was, and what's needed to
 *  write it out again as it was. A path ending in "/" is a folder's note. */
export interface ImportedFile { path: string; /** its frontmatter block, as written */ frontmatter?: string; /** its name was put on top as a heading */ titled?: true;
  /** where its links to attached files went, when they say more than the file's name */ shown?: Record<string, string> }
export const IMPORTED_KEY = "importedFile";
export function importedFileOf(h: Pick<SecureNoteHeader, "fm">): ImportedFile | null {
  const v = (h.fm as Record<string, unknown> | undefined)?.[IMPORTED_KEY] as ImportedFile | undefined;
  return v && typeof v === "object" && typeof v.path === "string" ? v : null;
}

export interface PlainIn {
  /** path inside the secure folder */
  rel: string;
  /** a Markdown file's id and parent as written; absent for any other file */
  note?: { id: string | null; parent: string | null };
  /** files of this batch that go with it: what it links to as attachments, and history files (rel paths) */
  attached?: readonly string[];
}
/** One note to make. `key`: the file's path, or a folder's with "/" at the end. */
export interface PlannedNote { key: string; kind: "note" | "file" | "folder"; parent: string | null; files: string[] }

const dirOf = (p: string): string => { const i = p.replace(/\/$/, "").lastIndexOf("/"); return i < 0 ? "" : `${p.slice(0, i)}/`; };
export const nameOf = (p: string): string => p.replace(/\/$/, "").split("/").pop() ?? p;
export const stemOf = (p: string): string => nameOf(p).replace(/\.[^.]+$/, "") || nameOf(p);

/** Parents come before what's under them. A file attached to a note of the batch
 *  goes with that note; a folder gets a note only when something goes under it. */
export function planImport(files: readonly PlainIn[]): PlannedNote[] {
  const here = new Map(files.map((f) => [f.rel, f]));
  const attached = new Set<string>();
  for (const f of files) for (const a of f.attached ?? []) if (here.has(a) && !here.get(a)?.note) attached.add(a);
  const own = files.filter((f) => !attached.has(f.rel));
  const byId = new Map<string, string>();
  for (const f of own) if (f.note?.id && f.note.id !== ROOT_ID && !byId.has(f.note.id)) byId.set(f.note.id, f.rel);
  const noteParent = (f: PlainIn): string | null => {
    const up = f.note?.parent ? byId.get(f.note.parent) : undefined;
    return up && up !== f.rel ? up : null;
  };
  // A loop of parents (a damaged folder): the one it's found from goes by its folder.
  const loops = (f: PlainIn): boolean => {
    const seen = new Set<string>();
    for (let at: string | null = f.rel; at; at = noteParent(here.get(at)!)) { if (seen.has(at)) return at === f.rel; seen.add(at); }
    return false;
  };
  const cut = new Set<string>();
  for (const f of own) if (noteParent(f) && loops(f)) cut.add(f.rel);
  const out: PlannedNote[] = [], done = new Set<string>();
  const folder = (dir: string): string | null => {
    if (!dir) return null;
    if (nameOf(dir) === "_attachments") return folder(dirOf(dir));
    if (!done.has(dir)) { const parent = folder(dirOf(dir)); done.add(dir); out.push({ key: dir, kind: "folder", parent, files: [] }); }
    return dir;
  };
  const add = (f: PlainIn): void => {
    // (a chain of parents can be long: no recursion)
    const chain: PlainIn[] = [];
    for (let at: PlainIn | undefined = f; at && !done.has(at.rel); ) { chain.push(at); const up: string | null = cut.has(at.rel) ? null : noteParent(at); at = up ? here.get(up) : undefined; }
    for (const x of chain.reverse()) {
      done.add(x.rel);
      const up = cut.has(x.rel) ? null : noteParent(x);
      const files = [...new Set([...(x.note ? [] : [x.rel]), ...(x.attached ?? []).filter((a) => attached.has(a))])];
      out.push({ key: x.rel, kind: x.note ? "note" : "file", parent: up ?? folder(dirOf(x.rel)), files });
    }
  };
  for (const f of [...own].sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0))) add(f);
  return out;
}

// (In a table the | after a target is written \|; a Markdown target can have (1) in it,
// and a picture written into the text itself is one of megabytes: not a link.)
const WIKI = /(!?)\[\[([^[\]|#\n\\]+)/g, INLINE = /(!?)\[[^[\]\n]*\]\((<[^<>\n]{1,2000}>|(?:[^()\s<>]|\([^()\s<>]{0,2000}\)){1,2000})(?=[\s)])/g;
const decoded = (t: string): string => { try { return decodeURIComponent(t); } catch { return t; } };
/** 0.689.3: every link in a note's text, however it's written ([[x]], ![[x]], [](x),
 *  ![](x)): its target without what follows a "#", and whether it shows the file. */
export function linkTargets(text: string): { target: string; embed: boolean }[] {
  const out: { target: string; embed: boolean }[] = [];
  for (const m of text.matchAll(WIKI)) out.push({ target: m[2].trim(), embed: !!m[1] });
  for (const m of text.matchAll(INLINE)) {
    const t = decoded(m[2].replace(/^<|>$/g, "").split("#")[0]);
    if (t && !/^[a-z][a-z0-9+.-]+:/i.test(t)) out.push({ target: t, embed: !!m[1] });
  }
  return out;
}
/** The same links pointed elsewhere; null leaves one as it is. */
export function pointLinks(text: string, to: (target: string) => string | null): string {
  return text.replace(WIKI, (all: string, bang: string, t: string) => { const n = to(t.trim()); return n === null ? all : `${bang}[[${n}`; })
    .replace(INLINE, (all: string, _bang: string, t: string) => {
      const [path, ...rest] = t.replace(/^<|>$/g, "").split("#"), n = to(decoded(path));
      if (n === null) return all;
      const hash = rest.length ? `#${rest.join("#")}` : "";
      return all.slice(0, all.length - t.length) + (t.startsWith("<") ? `<${n}${hash}>` : encodeURI(n).replace(/[()#?]/g, (c) => `%${c.charCodeAt(0).toString(16)}`) + hash);
    });
}

/** 0.689.2: what must stay or go as one: a note with its attached files, and other
 *  notes that have one of those too. Any path in a group → the group's name. */
export function groupsOf(plan: readonly PlannedNote[]): Map<string, string> {
  const up = new Map<string, string>();
  const top = (k: string): string => { let at = k; while (up.get(at) !== at) at = up.get(at)!; for (let x = k; x !== at; ) { const n = up.get(x)!; up.set(x, at); x = n; } return at; };
  for (const p of plan) if (p.kind !== "folder") for (const k of [p.key, ...p.files]) {
    if (!up.has(k)) up.set(k, k);
    up.set(top(k), top(p.key));
  }
  return new Map([...up.keys()].map((k) => [k, top(k)]));
}
/** Every path that has to wait because `busy` ones do: their groups, and the notes
 *  under those, which would lose their place. */
export function heldBack(plan: readonly PlannedNote[], busy: (rel: string) => boolean): Set<string> {
  const group = groupsOf(plan), held = new Set<string>();
  for (const [k, g] of group) if (busy(k)) held.add(g);
  for (let more = held.size > 0; more; ) {
    more = false;
    for (const p of plan) {
      const g = group.get(p.key), above = p.parent ? group.get(p.parent) : undefined; // (none for a folder)
      if (g && above && held.has(above) && !held.has(g)) { held.add(g); more = true; }
    }
  }
  return new Set([...group].filter(([, g]) => held.has(g)).map(([k]) => k));
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();
/** A Markdown file's body as a note, and what's kept to write it out again. */
export function noteFromText(rel: string, text: string, fm: Record<string, unknown>, body: string): { body: string; kept: ImportedFile } {
  const kept: ImportedFile = { path: rel };
  if (text.endsWith(body) && text.length > body.length) kept.frontmatter = text.slice(0, text.length - body.length);
  const name = stemOf(rel);
  const first = (body.split(/\r?\n/).find((l) => l.trim()) ?? "").replace(/^\s*#+\s*/, "");
  // One of Stashpad's own notes has its title in its text; its file name is made from it.
  if (readId(fm.id) || same(first, name)) return { body, kept };
  kept.titled = true;
  return { body: `# ${name}\n\n${body}`, kept };
}

/** The Markdown file an encrypted note is written out as: the one it was made from
 *  when nothing but its text changed. `write`: frontmatter and body as one text;
 *  `read`: a frontmatter block's values. */
export function textFromNote(h: SecureNoteHeader, body: string, o: { write(fm: Record<string, unknown>, body: string): string; read(block: string): Record<string, unknown> }): string {
  const from = importedFileOf(h);
  const heading = from?.titled ? `# ${stemOf(from.path)}\n\n` : "";
  const text = heading && body.startsWith(heading) ? body.slice(heading.length) : body;
  const fm: Record<string, unknown> = { ...(h.fm ?? {}) };
  delete fm[IMPORTED_KEY]; delete fm.imported;
  if (from) {
    const was: Record<string, unknown> = from.frontmatter ? { ...o.read(from.frontmatter) } : {};
    delete was.imported;
    const sorted = (v: Record<string, unknown>): string => JSON.stringify(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)));
    if (sorted(secureFmFrom(was)) === sorted(fm) && JSON.stringify(secureTagsFrom(was)) === JSON.stringify(h.tags ?? [])) return (from.frontmatter ?? "") + text;
  }
  const tags = (h.tags ?? []).filter((t) => t.toLowerCase() !== "task");
  return o.write({
    created: h.created, ...(h.modified ? { modified: h.modified } : {}),
    ...(tags.length ? { tags } : {}), ...(tags.length < (h.tags ?? []).length ? { task: true } : {}), ...fm,
  }, text);
}

export interface ImportOutcome {
  /** the notes whose readable copies are gone, not the folders' (ids only: names stay behind the lock) */
  made: string[];
  /** plain files gone, their contents in those notes */
  encrypted: number;
  /** plain files that are still there, by reason */
  tooBig: number; changed: number; failed: number;
  /** attached files that are in another folder, so still readable there */
  outside: number;
  /** files that notes in other folders show, left for them */
  used: number;
  /** Stashpad's own files, never encrypted: a key, the Home note */
  own: number;
  /** the folder was locked before the end */
  stopped: boolean;
}
const files = (n: number): string => `${n} file${n === 1 ? "" : "s"}`;
/** Counts only: a message stays in the notification history. */
export function importedWords(folder: string, r: ImportOutcome): { text: string; warn: boolean } {
  const n = r.encrypted, parts: string[] = [];
  parts.push(n ? `${files(n)} in **${folder}** ${n === 1 ? "was" : "were"} encrypted. The readable ${n === 1 ? "copy is" : "copies are"} gone.` : `Nothing in **${folder}** was encrypted.`);
  if (r.tooBig) parts.push(`${files(r.tooBig)} ${r.tooBig === 1 ? "is" : "are"} too big for a secure folder and ${r.tooBig === 1 ? "stays" : "stay"} readable.`);
  if (r.changed) parts.push(`${files(r.changed)} changed, moved or ${r.changed === 1 ? "was" : "were"} opened meanwhile and ${r.changed === 1 ? "stays" : "stay"} readable for now.`);
  if (r.failed) parts.push(`${files(r.failed)} couldn't be encrypted and ${r.failed === 1 ? "stays" : "stay"} readable.`);
  if (r.outside) parts.push(`${r.outside === 1 ? "An attached file is" : `${r.outside} attached files are`} in another folder and ${r.outside === 1 ? "stays" : "stay"} readable there.`);
  if (r.used) parts.push(`${files(r.used)} ${r.used === 1 ? "is" : "are"} also used by notes in other folders, so ${r.used === 1 ? "it stays" : "they stay"} readable.`);
  if (r.own) parts.push(`${r.own === 1 ? "1 is a file" : `${r.own} are files`} Stashpad needs as ${r.own === 1 ? "it is" : "they are"} (a key or a Home note) and ${r.own === 1 ? "stays" : "stay"}.`);
  if (r.stopped) parts.push("The folder was locked before the rest were done.");
  return { text: parts.join(" "), warn: !n || !!(r.tooBig || r.changed || r.failed || r.outside || r.used || r.own || r.stopped) };
}
