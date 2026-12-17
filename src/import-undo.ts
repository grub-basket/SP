import type { App, TFile } from "obsidian";
import { readId } from "./id-service";
import { noteEditedSince, splitFrontmatter } from "./stash-package";

/** One imported note: `was`, its path when imported; `file`, where it is now. */
export interface ImportedNote { id: string | null; parent: string | null; was: string; file: TFile; content: string }

/** Text in those records that is never a path. */
const NOT_PATHS: ReadonlySet<string> = new Set(["content", "originalName", "kind"]);

/** 0.695.0 (T3136): an import's records with every path in them that lies in a
 *  renamed folder (`went`) as it is now. The innermost folder decides. Pure. */
export function followFolders<T extends object>(items: readonly T[], went: readonly { from: string; to: string }[]): T[] {
  if (!went.length) return [...items];
  const inner = [...went].sort((a, b) => b.from.length - a.from.length);
  const at = (p: string): string => {
    const m = inner.find(({ from }) => p === from || p.startsWith(`${from}/`));
    return m ? m.to + p.slice(m.from.length) : p;
  };
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === "string") return NOT_PATHS.has(key) ? v : at(v);
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return items.map((x) => walk(x, "") as T);
}

/** A link's target: `[[target` or `](target)`, up to its heading or label. */
const LINK = /(\[\[)([^\]|#\n]+)|(\]\()(<[^>\n]*>|(?:[^()\s]|\([^()\s]*\))+)/g;

/** 0.695.3: `now`, or `was` when all that differs is links into a renamed folder
 *  (`went`) that still show the same file. Obsidian rewrites them on the rename,
 *  which isn't an edit: `[[S/photo.png]]` to `[[Z/photo.png]]`, or by its link
 *  settings to `[[photo.png]]` or a relative one, so the file they lead to
 *  decides (`fileOf`: the path a link leads to now). With any other difference
 *  the text is returned as it is. */
export function linksFollowed(now: string, was: string, went: readonly { from: string; to: string }[], fileOf: (link: string) => string | null): string {
  if (now === was || !went.length) return now;
  const split = (s: string): { link: string; before: string; md: boolean }[] & { rest?: string } => {
    const out: { link: string; before: string; md: boolean }[] & { rest?: string } = [];
    let at = 0;
    for (const m of s.matchAll(LINK)) {
      const open = m[1] ?? m[3], link = m[2] ?? m[4];
      out.push({ link, before: s.slice(at, m.index + open.length), md: !m[1] });
      at = m.index + open.length + link.length;
    }
    out.rest = s.slice(at);
    return out;
  };
  const read = (l: { link: string; md: boolean }): { path: string; sub: string } => {
    let t = l.link;
    if (l.md) { t = t.replace(/^<|>$/g, ""); try { t = decodeURI(t); } catch { /* as written */ } }
    const hash = t.indexOf("#");
    return hash < 0 ? { path: t, sub: "" } : { path: t.slice(0, hash), sub: t.slice(hash) };
  };
  const a = split(now), b = split(was);
  if (a.length !== b.length || a.rest !== b.rest) return now;
  const same = a.every((n, i) => {
    const w = b[i];
    if (n.before !== w.before) return false;
    if (n.link === w.link) return true;
    const from = read(w), to = read(n);
    const [{ path }] = followFolders([{ path: from.path }], went);
    if (path === from.path || from.sub !== to.sub) return false; // not a link into a renamed folder
    const file = fileOf(to.path);
    return file !== null && (file === path || file === `${path}.md`);
  });
  return same ? was : now;
}

/** 0.674.0: what the Undo of an import takes away, for every kind of import
 *  (text and app imports, dropped folders, dropped and picked files; 0.657.2
 *  had it for the first two only). `created`: each note as imported. `keep`
 *  (paths now) stays: one with notes put under it since (`withChildren` gives
 *  those, with the imported notes above them), one edited since, and every
 *  imported note above either, which would leave the kept one without a parent.
 *  `why` says it in words. `went`: folders renamed since, which changed the
 *  notes' links (0.695.3). */
export async function importUndoPlan(
  app: App, created: ReadonlyArray<{ path: string; content: string }>,
  find: (id: string | null, path: string) => TFile | null,
  withChildren: (paths: string[]) => Promise<Set<string>>,
  went: readonly { from: string; to: string }[] = [],
): Promise<{ live: ImportedNote[]; keep: Set<string>; why: string }> {
  const live: ImportedNote[] = [];
  for (const c of created) {
    const fm = splitFrontmatter(c.content).fm;
    const id = readId(fm.id);
    const file = find(id, c.path);
    if (!file) continue;
    // Its parent NOW (it may have been moved since), else as imported.
    const parent = readId(app.metadataCache.getFileCache(file)?.frontmatter?.parent) ?? readId(fm.parent);
    live.push({ id, parent, was: c.path, file, content: c.content });
  }
  const keep = await withChildren(live.map((n) => n.file.path));
  const parents = keep.size;
  const byId = new Map(live.filter((n) => n.id).map((n) => [n.id!, n]));
  // Which were edited, all asked before any walk (so the count is right
  // whatever order they come in).
  const editedNotes: ImportedNote[] = [];
  for (const n of live) {
    let changed: boolean;
    try { changed = noteEditedSince(await app.vault.read(n.file), n.content, (now, was) => linksFollowed(now, was, went, (link) => app.metadataCache.getFirstLinkpathDest(link, n.file.path)?.path ?? null)); } catch { changed = true; }
    if (changed) editedNotes.push(n);
  }
  const edited = editedNotes.filter((n) => !keep.has(n.file.path)).length;
  for (const n of editedNotes) {
    // It and the imported notes above it stay.
    for (let at: ImportedNote | undefined = n; at && !keep.has(at.file.path); at = at.parent ? byId.get(at.parent) : undefined) keep.add(at.file.path);
  }
  const why = [
    parents ? "notes you added under some since" : "",
    edited ? `${edited === 1 ? "one was" : `${edited} were`} edited since` : "",
  ].filter(Boolean).join(", and ") + (keep.size > parents + edited ? " (with the imported notes above them)" : "");
  return { live, keep, why };
}
