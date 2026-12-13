// 0.653.63 (review (r) r5 M1): what a row's render attaches (Obsidian adds one
// child per embed; plugin code blocks add live renderers) is unloaded once the
// row's html is taken, and never parented to the view.
import { Component, MarkdownRenderer, TFile } from "obsidian";
import { NoteBodyRenderer } from "../../src/note-body-renderer";
import { RenderCacheStore } from "../../src/render-cache-store";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const g = globalThis as any;
const saved = { window: g.window, NodeFilter: g.NodeFilter, document: g.document, createDiv: g.createDiv };
g.window = g; g.NodeFilter = { SHOW_TEXT: 4 };
g.document = { createTreeWalker: () => ({ nextNode: () => null }) };
g.createDiv = () => ({ innerHTML: "", querySelectorAll: () => [], ownerDocument: g.document });
const files = new Map<string, TFile>(), text = new Map<string, string>();
const kids: Component[] = [];
const savedRender = (MarkdownRenderer as any).render;
(MarkdownRenderer as any).render = async (_a: unknown, md: string, el: any, _p: string, comp: Component) => {
  for (const _m of md.matchAll(/!\[\[([^\]]+)\]\]/g)) kids.push(comp.addChild(new Component()));
  el.innerHTML = md;
};
const view = new Component(); view.load();
const app: any = {
  vault: { adapter: { exists: async () => false }, getName: () => "t", getAbstractFileByPath: (p: string) => files.get(p) ?? null, cachedRead: async (f: TFile) => text.get(f.path) ?? "" },
  metadataCache: { getFirstLinkpathDest: (l: string) => files.get(`${l}.md`) ?? null },
};
const put = (path: string, t: string, mtime: number): TFile => {
  const f: any = files.get(path) ?? Object.assign(new TFile(), { path, basename: path.replace(/\.md$/, ""), extension: "md" });
  files.set(path, f); f.stat = { ...(f.stat ?? {}), mtime }; text.set(path, t); return f;
};
const s = new RenderCacheStore(app, "x") as any;
s.idbGet = async () => undefined; s.idbSet = async () => {};
await s.load();
const r = new NoteBodyRenderer({ app, stripFrontmatter: (x: string) => x, contentEl: null as any } as any, view, s);
const host = put("Host.md", "see ![[Board.base]] and ![[Secret]]", 1); put("Secret.md", "v0", 1);
await r.getOrComputeRender(host);
for (let i = 1; i <= 10; i++) { put("Host.md", `see ![[Board.base]] and ![[Secret]] edit ${i}`, 1 + i); r.evict(host); await r.getOrComputeRender(host); }
await r.primeRender(put("New.md", "![[Secret]]", 1), "![[Secret]]");
__eq((view as any)._children.length, 0, "nothing a row's render attaches is kept by the view");
__eq(kids.length >= 11, true, "the renders attached their embeds");
__eq(kids.filter((k: any) => k._loaded).length, 0, "and all of them were unloaded");
(MarkdownRenderer as any).render = savedRender;
Object.assign(g, saved);
