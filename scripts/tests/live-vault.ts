// 0.659.0: a small in-memory vault for tests that run methods of main.ts /
// tree-index.ts against real file OBJECTS. fake-app.ts makes a new TFile on
// every lookup, has no folder children and an empty metadata cache; the code
// under test here compares files by identity, walks folders (collectMarkdown)
// and reads ids from the cache. The cache follows the text unless a test pins
// a stale one with `staleCache`.
import { TFile, TFolder } from "obsidian";
import { parse, stringify } from "yaml";

export interface LiveVault {
  app: any;
  put(path: string, text: string, ctime?: number): TFile;
  text(path: string): string | null;
  fm(path: string): Record<string, unknown>;
  file(path: string): TFile;
  move(from: string, to: string): TFile;
  remove(path: string): void;
  /** What the metadata cache says for a path until cleared (undefined = not parsed yet). */
  staleCache: Map<string, Record<string, unknown> | undefined>;
  /** Runs before each processFrontMatter callback (a write landing in between). */
  beforeFm: ((f: TFile) => void) | null;
}

const split = (t: string): { fm: Record<string, unknown>; body: string; has: boolean } => {
  const m = /^---\n([\s\S]*?)\n?---[ \t]*(?:\n|$)/.exec(t);
  if (!m) return { fm: {}, body: t, has: false };
  return { fm: (parse(m[1]) as Record<string, unknown>) ?? {}, body: t.slice(m[0].length), has: true };
};

export function liveVault(): LiveVault {
  const texts = new Map<TFile, string>();
  const byPath = new Map<string, TFile | TFolder>();
  const root = new TFolder(); root.path = "/"; root.name = "";
  const folder = (p: string): TFolder => {
    if (!p) return root;
    const hit = byPath.get(p);
    if (hit) return hit as TFolder;
    const d = new TFolder(); d.path = p; d.name = p.split("/").pop()!;
    const up = folder(p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
    d.parent = up; up.children.push(d); byPath.set(p, d);
    return d;
  };
  const name = (f: TFile, p: string): void => {
    f.path = p; f.name = p.split("/").pop()!;
    const dot = f.name.lastIndexOf(".");
    f.basename = dot > 0 ? f.name.slice(0, dot) : f.name; f.extension = dot > 0 ? f.name.slice(dot + 1) : "";
  };
  const attach = (f: TFile): void => { const d = folder(f.path.includes("/") ? f.path.slice(0, f.path.lastIndexOf("/")) : ""); f.parent = d; d.children.push(f); byPath.set(f.path, f); };
  const detach = (f: TFile): void => { const c = f.parent!.children; c.splice(c.indexOf(f), 1); byPath.delete(f.path); };
  const get = (p: string): TFile => { const f = byPath.get(p); if (!(f instanceof TFile)) throw new Error(`ENOENT ${p}`); return f; };

  const v: LiveVault = {
    app: null, staleCache: new Map(), beforeFm: null,
    put(path, text, ctime = 1000) {
      const had = byPath.get(path);
      if (had instanceof TFile) { texts.set(had, text); return had; }
      const f = new TFile(); name(f, path); f.stat = { ctime, mtime: ctime, size: text.length };
      attach(f); texts.set(f, text); return f;
    },
    text: (p) => { const f = byPath.get(p); return f instanceof TFile ? texts.get(f)! : null; },
    fm: (p) => split(texts.get(get(p))!).fm,
    file: get,
    move(from, to) { const f = get(from); if (byPath.has(to)) throw new Error(`EEXIST ${to}`); detach(f); name(f, to); attach(f); return f; },
    remove(p) { const f = get(p); detach(f); texts.delete(f); },
  };
  const files = (): TFile[] => [...byPath.values()].filter((x): x is TFile => x instanceof TFile);
  v.app = {
    vault: {
      getAbstractFileByPath: (p: string) => byPath.get(p) ?? null,
      getMarkdownFiles: () => files().filter((f) => f.extension === "md"),
      getFiles: files,
      read: async (f: TFile) => { const t = texts.get(f); if (t === undefined) throw new Error(`ENOENT ${f.path}`); return t; },
      modify: async (f: TFile, t: string) => { get(f.path); texts.set(f, t); },
      process: async (f: TFile, fn: (t: string) => string) => { get(f.path); const t = fn(texts.get(f)!); texts.set(f, t); return t; },
      create: async (p: string, t: string) => { if (byPath.has(p)) throw new Error("File already exists."); return v.put(p, t); },
      createFolder: async (p: string) => folder(p),
      adapter: {
        exists: async (p: string) => byPath.has(p),
        read: async (p: string) => texts.get(get(p))!,
        write: async (p: string, t: string) => { v.put(p, t); },
        rename: async (a: string, b: string) => { v.move(a, b); },
        remove: async (p: string) => { v.remove(p); },
      },
    },
    metadataCache: {
      getFileCache: (f: TFile) => {
        if (v.staleCache.has(f.path)) { const c = v.staleCache.get(f.path); return c ? { frontmatter: c } : null; }
        const t = texts.get(f); if (t === undefined) return null;
        const s = split(t); return s.has ? { frontmatter: s.fm } : {};
      },
    },
    workspace: { getLeavesOfType: (): unknown[] => [] }, // no open tabs
    fileManager: {
      processFrontMatter: async (f: TFile, fn: (fm: Record<string, unknown>) => void) => {
        get(f.path); v.beforeFm?.(f);
        const s = split(texts.get(f)!); fn(s.fm);
        texts.set(f, `---\n${stringify(s.fm)}---\n${s.body}`);
      },
      renameFile: async (f: TFile, p: string) => { v.move(f.path, p); },
    },
  };
  return v;
}

/** A note's text. */
export const note = (fm: Record<string, unknown>, body = "text\n"): string => `---\n${stringify(fm)}---\n${body}`;
