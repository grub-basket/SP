// 0.653.64 (review (r) r6 M2): a deep link to a note in a plain subfolder of a
// Stashpad resolves; reserved subfolders and a nested Home don't. 0.653.65: only
// with { subfolders } (links, pins); folder-split and merges stay direct-only.
(globalThis as any).window ??= globalThis;
import { TFile, TFolder } from "obsidian";
import { collectMarkdown } from "../../src/tree-index";
import StashpadPlugin from "../../src/main";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const folder = (path: string, children: any[]): any => { const d: any = new TFolder(); d.path = path; d.name = path.split("/").pop(); d.children = children; for (const c of children) c.parent = d; return d; };
const file = (path: string): any => { const f: any = new TFile(); f.path = path; f.name = path.split("/").pop(); f.basename = f.name.replace(/\.md$/, ""); f.extension = "md"; return f; };
const a = file("S/a-1.md"), b = file("S/Projects/b-2.md"), arch = file("S/archive/c-3.md"), inner = file("S/Inner/d-4.md"), innerHome = file("S/Inner/Home.md"), dup = file("S/Projects/a-dup.md");
const root = folder("S", [a, folder("S/Projects", [b, dup]), folder("S/archive", [arch]), folder("S/Inner", [inner, innerHome])]);
const ids: Record<string, string> = { [a.path]: "1", [b.path]: "2", [arch.path]: "3", [inner.path]: "4", [innerHome.path]: "__root__", [dup.path]: "1" };
const app: any = {
  vault: { getAbstractFileByPath: (p: string) => (p === "S" ? root : null), getMarkdownFiles: () => [dup, b, arch, inner, innerHome, a] },
  metadataCache: { getFileCache: (f: any) => ({ frontmatter: { id: ids[f.path] } }) },
};
__eq(collectMarkdown(app, "S").map((f) => f.path).includes("S/Projects/b-2.md"), true, "the tree lists the subfolder note");
const pl: any = Object.create(StashpadPlugin.prototype); pl.app = app; 
const r = (id: string): string | null => pl.resolveNoteFileInFolder("S", id, { subfolders: true })?.path ?? null;
__eq(r("1"), "S/a-1.md", "a note directly in the folder resolves, and wins over a subfolder copy");
__eq(r("2"), "S/Projects/b-2.md", "a note in a plain subfolder resolves");
__eq(r("3"), null, "not one in a reserved subfolder (archive/)");
__eq(r("4"), "S/Inner/d-4.md", "one in a subfolder holding notes of its own (the tab lists it too)");
__eq(r("__root__"), null, "a Home is only ever the one directly in the folder");
__eq(pl.resolveNoteFileInFolder("S", "2")?.path ?? null, null, "without subfolders only a note directly in the folder (merges, splits)");
__eq(pl.resolveNoteFileInFolder("S", "1")?.path ?? null, "S/a-1.md", "and that one still resolves");
// 0.653.65 (review (r) r7 M1): a note in a subfolder can be pinned.
pl.sidebarPinnedFm = (f: any) => f.path === "S/Projects/b-2.md" || f.path === "S/Projects/a-dup.md";
__eq(pl.fileForPin("S", "2")?.path ?? null, "S/Projects/b-2.md", "fileForPin finds a note in a subfolder");
const set = pl.sidebarPinnedIdSet("S");
__eq([set.has("2"), set.has("1")], [true, false], "sidebarPinnedIdSet sees it, and the direct note (unpinned) masks its pinned subfolder copy");
