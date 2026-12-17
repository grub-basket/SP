// 0.648.0: an in-memory vault for unit tests of vault-bound modules
// (stash-package's importer, encryption-ops' unlock / restore). Mirrors the
// parts of Obsidian's App those modules call, with the desktop adapter's
// behaviour where it matters: writes need their folder to exist, mkdir makes
// parents, create refuses an existing file. `fail` hooks inject write errors.
import { TFile, TFolder } from "obsidian";
import { splitFrontmatter } from "../../src/stash-package";
import { parse, stringify } from "yaml";

export interface FakeHooks {
  /** A path here makes vault.create / createBinary throw (like a full disk). */
  failCreate: (path: string) => boolean;
  /** A path here makes adapter.writeBinary / write throw. */
  failWrite: (path: string) => boolean;
}

export function fakeApp() {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>([""]);
  const times = new Map<string, { ctime: number; mtime: number }>();
  let clock = 1_000_000;
  const hooks: FakeHooks = { failCreate: () => false, failWrite: () => false };
  const parentOf = (p: string): string => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  const needParent = (p: string): void => { if (!dirs.has(parentOf(p))) throw new Error(`ENOENT: no such folder for ${p}`); };
  const touch = (p: string, created = false): void => {
    clock += 1000;
    const t = times.get(p);
    times.set(p, { ctime: created || !t ? clock : t.ctime, mtime: clock });
  };
  const put = (p: string, b: Uint8Array): void => { const isNew = !files.has(p); files.set(p, b.slice()); touch(p, isNew); };
  const te = new TextEncoder(), td = new TextDecoder();
  const mkdirs = (p: string): void => { const s = p.split("/").filter(Boolean); for (let i = 1; i <= s.length; i++) dirs.add(s.slice(0, i).join("/")); };

  const fileObj = (p: string): TFile => {
    const f = new TFile();
    f.path = p;
    f.name = p.slice(p.lastIndexOf("/") + 1);
    const dot = f.name.lastIndexOf(".");
    f.basename = dot > 0 ? f.name.slice(0, dot) : f.name;
    f.extension = dot > 0 ? f.name.slice(dot + 1) : "";
    f.parent = folderObj(parentOf(p));
    const t = times.get(p) ?? { ctime: 0, mtime: 0 };
    f.stat = { ...t, size: files.get(p)?.length ?? 0 };
    return f;
  };
  const folderObj = (p: string): TFolder => { const d = new TFolder(); d.path = p === "" ? "/" : p; d.name = p.slice(p.lastIndexOf("/") + 1);
    const here = (x: string): boolean => x !== "" && parentOf(x) === p;
    Object.defineProperty(d, "children", { configurable: true, set: (v) => Object.defineProperty(d, "children", { value: v, writable: true }), get: () => [...[...files.keys()].filter(here).map(fileObj), ...[...dirs].filter(here).map(folderObj)] });
    return d; };

  const adapter = {
    async exists(p: string): Promise<boolean> { return files.has(p) || dirs.has(p); },
    async read(p: string): Promise<string> { const b = files.get(p); if (!b) throw new Error(`ENOENT ${p}`); return td.decode(b); },
    async write(p: string, s: string): Promise<void> { if (hooks.failWrite(p)) throw new Error(`EIO ${p}`); needParent(p); put(p, te.encode(s)); },
    async readBinary(p: string): Promise<ArrayBuffer> { const b = files.get(p); if (!b) throw new Error(`ENOENT ${p}`); return b.slice().buffer; },
    async writeBinary(p: string, d: ArrayBuffer): Promise<void> { if (hooks.failWrite(p)) throw new Error(`EIO ${p}`); needParent(p); put(p, new Uint8Array(d)); },
    async remove(p: string): Promise<void> { if (!files.delete(p)) throw new Error(`ENOENT ${p}`); times.delete(p); },
    async mkdir(p: string): Promise<void> { mkdirs(p); },
    async rmdir(p: string, recursive: boolean): Promise<void> {
      const inside = [...files.keys()].filter((f) => f.startsWith(`${p}/`));
      const subs = [...dirs].filter((d) => d.startsWith(`${p}/`));
      if (!recursive && (inside.length || subs.length)) throw new Error(`ENOTEMPTY ${p}`);
      for (const f of inside) files.delete(f);
      for (const d of subs) dirs.delete(d);
      dirs.delete(p);
    },
    async list(p: string): Promise<{ files: string[]; folders: string[] }> {
      const pre = p ? `${p}/` : "";
      return {
        files: [...files.keys()].filter((f) => f.startsWith(pre) && !f.slice(pre.length).includes("/")),
        folders: [...dirs].filter((d) => d !== p && d.startsWith(pre) && !d.slice(pre.length).includes("/")),
      };
    },
    async rename(a: string, b: string): Promise<void> {
      if (files.has(b) || dirs.has(b)) throw new Error(`EEXIST ${b}`);
      if (files.has(a)) { needParent(b); files.set(b, files.get(a)!); files.delete(a); times.set(b, times.get(a) ?? { ctime: 0, mtime: 0 }); times.delete(a); return; }
      if (!dirs.has(a)) throw new Error(`ENOENT ${a}`);
      for (const f of [...files.keys()].filter((x) => x.startsWith(`${a}/`))) { files.set(b + f.slice(a.length), files.get(f)!); files.delete(f); }
      for (const d of [...dirs].filter((x) => x === a || x.startsWith(`${a}/`))) { dirs.delete(d); dirs.add(b + d.slice(a.length)); }
    },
    async stat(p: string): Promise<{ type: "file" | "folder"; ctime: number; mtime: number; size: number } | null> {
      if (files.has(p)) { const t = times.get(p)!; return { type: "file", ...t, size: files.get(p)!.length }; }
      if (dirs.has(p)) return { type: "folder", ctime: 0, mtime: 0, size: 0 };
      return null;
    },
  };

  const vault = {
    adapter,
    configDir: ".obsidian",
    getFiles: (): TFile[] => [...files.keys()].map(fileObj),
    getMarkdownFiles: (): TFile[] => [...files.keys()].filter((p) => p.endsWith(".md")).map(fileObj),
    getAllFolders: (): TFolder[] => [...dirs].filter((d) => d !== "").map(folderObj),
    getAbstractFileByPath: (p: string): TFile | TFolder | null => (files.has(p) ? fileObj(p) : dirs.has(p) ? folderObj(p) : null),
    async read(f: TFile): Promise<string> { return adapter.read(f.path); },
    async cachedRead(f: TFile): Promise<string> { return adapter.read(f.path); },
    async readBinary(f: TFile): Promise<ArrayBuffer> { return adapter.readBinary(f.path); },
    async create(p: string, text: string): Promise<TFile> {
      if (files.has(p)) throw new Error("File already exists.");
      if (hooks.failCreate(p)) throw new Error(`ENOSPC ${p}`);
      needParent(p); put(p, te.encode(text)); return fileObj(p);
    },
    async createBinary(p: string, d: ArrayBuffer): Promise<TFile> {
      if (files.has(p)) throw new Error("File already exists.");
      if (hooks.failCreate(p)) throw new Error(`ENOSPC ${p}`);
      needParent(p); put(p, new Uint8Array(d)); return fileObj(p);
    },
    async createFolder(p: string): Promise<void> { if (dirs.has(p)) throw new Error("Folder already exists."); mkdirs(p); },
    async delete(f: TFile): Promise<void> { await adapter.remove(f.path); },
    async copy(f: TFile, p: string): Promise<TFile> { return vault.create(p, await adapter.read(f.path)); },
  };

  const metadataCache = {
    resolvedLinks: {} as Record<string, Record<string, number>>,
    getFileCache: (): null => null,
    getFirstLinkpathDest: (): null => null,
  };

  const trashed: string[] = [];
  const fileManager = {
    async trashFile(f: TFile): Promise<void> { await adapter.remove(f.path); trashed.push(f.path); },
    async processFrontMatter(f: TFile, fn: (fm: Record<string, unknown>) => void): Promise<void> {
      const text = await adapter.read(f.path);
      const { fm, body } = splitFrontmatter(text);
      const next = { ...fm };
      fn(next);
      await adapter.write(f.path, `---\n${stringify(next)}---\n${body}`);
    },
  };

  const workspace = { getLeavesOfType: (): unknown[] => [] }; // no open tabs
  const app = { vault, metadataCache, fileManager, workspace };
  return {
    app: app as unknown as import("obsidian").App,
    files, dirs, hooks, trashed,
    text: (p: string): string | null => (files.has(p) ? td.decode(files.get(p)!) : null),
    fm: (p: string): Record<string, unknown> => splitFrontmatter(td.decode(files.get(p)!)).fm,
    mkdirs,
    putText: (p: string, s: string): void => { mkdirs(parentOf(p)); put(p, te.encode(s)); },
    putBytes: (p: string, b: Uint8Array): void => { mkdirs(parentOf(p)); put(p, b); },
    parse,
  };
}
