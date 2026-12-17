// 0.653.58 (review (r) r1 H1, M1, M3): a render holds the text of the notes it
// embeds, so it goes when one of them changes, is deleted or locked, and it's
// never written to disk. A note edited while it's drawn isn't kept with old text.
import { MarkdownRenderer, TFile } from "obsidian";
import { NoteBodyRenderer } from "../../src/note-body-renderer";
import { RenderCacheStore } from "../../src/render-cache-store";

const g = globalThis as any;
const saved = { window: g.window, document: g.document, createDiv: g.createDiv, NodeFilter: g.NodeFilter, render: (MarkdownRenderer as any).render };
g.window = g; g.NodeFilter = { SHOW_TEXT: 4 };
g.document = { createTreeWalker: () => ({ nextNode: () => null }) };
const files = new Map<string, TFile>(), text = new Map<string, string>();
interface Embed { src: string; outer: Embed | null }
g.createDiv = () => {
  const el: any = { innerHTML: "", embeds: [] as Embed[], ownerDocument: g.document };
  const nodes = new Map<Embed, any>();
  const node = (e: Embed): any => {
    if (!nodes.has(e)) nodes.set(e, { children: [], setAttribute: () => undefined, getAttribute: () => e.src, parentElement: { closest: () => (e.outer ? node(e.outer) : null) } });
    return nodes.get(e);
  };
  el.querySelectorAll = (sel: string) => (sel.startsWith(".internal-embed") ? el.embeds.map(node) : []);
  return el;
};
const find = (link: string): TFile | null => files.get(`${link}.md`) ?? null;
let delay = 0, renders = 0;
// Like Obsidian 1.15.1: waits for every embed to be loaded, nested ones too.
(MarkdownRenderer as any).render = async (_app: unknown, md: string, el: any) => {
  renders++;
  if (delay) await new Promise((r) => setTimeout(r, delay));
  const draw = (t: string, outer: Embed | null): string => t.replace(/!\[\[([^\]]+)\]\]/g, (_m, link: string) => {
    const e = { src: link, outer };
    el.embeds.push(e);
    const f = find(link);
    return `<span class="internal-embed" src="${link}">${f ? draw(text.get(f.path) ?? "", e) : ""}</span>`;
  });
  el.innerHTML = draw(md, null);
};
let disk: any;
const app: any = {
  vault: { adapter: { exists: async () => false }, getName: () => "t", getAbstractFileByPath: (p: string) => files.get(p) ?? null, cachedRead: async (f: TFile) => text.get(f.path) ?? "" },
  metadataCache: { getFirstLinkpathDest: (l: string) => find(l) },
};
const put = (path: string, t: string, mtime: number): TFile => {
  const f = files.get(path) ?? Object.assign(new TFile(), { path, basename: path.replace(/\.md$/, ""), extension: "md" });
  files.set(path, f); f.stat = { ...f.stat, mtime }; text.set(path, t);
  return f;
};
const open = async (): Promise<{ s: RenderCacheStore; r: NoteBodyRenderer }> => {
  const s = new RenderCacheStore(app, "x") as any;
  s.idbGet = async () => structuredClone(disk); s.idbSet = async (v: unknown) => { disk = structuredClone(v); };
  await s.load();
  return { s, r: new NoteBodyRenderer({ app, stripFrontmatter: (x: string) => x, contentEl: null as any }, {} as any, s) };
};
const onDisk = (t: string): boolean => JSON.stringify(disk ?? null).includes(t);

await (async () => {
  let { s, r } = await open();
  const host = put("Host.md", "see ![[Mid]]", 1), plain = put("Plain.md", "just text", 1);
  put("Mid.md", "mid ![[Secret]]", 1); put("Secret.md", "SECRET-1", 1);
  __assert((await r.getOrComputeRender(host)).html.includes("SECRET-1"), "an embed inside an embed is drawn");
  await r.getOrComputeRender(plain);
  const n = renders;
  await r.getOrComputeRender(host); await r.getOrComputeRender(plain);
  __eq(renders, n, "unchanged notes come from the cache, with embeds too");
  (s as any).dirty = true; await s.save();
  __assert(!onDisk("SECRET-1") && onDisk("just text") && onDisk("see ![[Mid]]"), "on disk: the note's own text, not the embedded note's");

  put("Secret.md", "SECRET-2", 2);
  __eq(s.dropHosts("Secret.md", "Secret"), ["Host.md"], "the notes to draw again");
  __assert(!r.hasFreshRenderCache(host) && r.peekCache(host)?.text === "see ![[Mid]]", "the render is gone, the note's text stays");
  r.retagMtime("Host.md", host.stat.mtime);
  __assert(!r.hasFreshRenderCache(host), "a property written meanwhile doesn't make the empty render count");
  __assert((await r.getOrComputeRender(host)).html.includes("SECRET-2"), "an edited embed shows its new text");
  __eq(s.dropHosts("Plain.md", "Plain"), [], "a note nobody embeds");

  files.delete("Secret.md"); s.evict("Secret.md", { flush: true });
  __eq(s.dropHosts("Secret.md"), ["Host.md"], "deleted or locked: the same");
  __assert(!(await r.getOrComputeRender(host)).html.includes("SECRET"), "its text isn't shown any more");
  await s.save();
  ({ s, r } = await open());
  __assert(!onDisk("SECRET") && !(await r.getOrComputeRender(host)).html.includes("SECRET"), "nor after a restart");

  put("Secret.md", "BACK", 5);
  __eq(s.dropHosts("Secret.md", "secret"), ["Host.md"], "a note that appears: those with a link that wasn't found");
  __assert((await r.getOrComputeRender(host)).html.includes("BACK"), "and it's drawn");

  // A cache written by an older version: cleaned at load, and on disk soon after.
  disk = { schema: 3, entries: { "Host.md": { mtime: 1, text: "see ![[Mid]]", attachments: [], html: '<span class="internal-embed">OLD-SECRET</span>' }, "Plain.md": { mtime: 1, text: "just text", attachments: [], html: "just text" } }, used: {} };
  ({ s, r } = await open());
  __assert(!r.peekCache(host)?.html && r.hasFreshRenderCache(plain), "an old stored render with an embed isn't used");
  __assert((s as any).saveTimer != null, "and a save is due");
  await s.save();
  __assert(!onDisk("OLD-SECRET"), "which takes it off the disk");

  // Edited while it's being drawn.
  delay = 30;
  const busy = put("Busy.md", "OLD", 10), p = r.getOrComputeRender(busy);
  await new Promise((x) => setTimeout(x, 10)); put("Busy.md", "NEW", 11); r.evict(busy);
  __eq((await p).text, "NEW", "the newer text is what's shown");
  __eq(r.peekCache(busy)?.text, "NEW", "and kept");
  const q = r.getOrComputeRender(put("Busy.md", "NEW", 12)), before = renders;
  await new Promise((x) => setTimeout(x, 10)); put("Busy.md", "NEW", 13);
  __eq([(await q).mtime, renders - before], [13, 1], "only its properties changed meanwhile: drawn once, not twice");
  // The embedded note is locked while the host is being drawn.
  s.dropHosts("Secret.md", "Secret");
  const h = r.getOrComputeRender(host);
  await new Promise((x) => setTimeout(x, 10)); files.delete("Secret.md"); s.dropHosts("Secret.md");
  __assert(!(await h).html.includes("BACK") && !r.peekCache(host)?.html.includes("BACK"), "a render that was under way doesn't keep it");
  if ((s as any).saveTimer != null) clearTimeout((s as any).saveTimer);
})();
(MarkdownRenderer as any).render = saved.render;
Object.assign(g, { window: saved.window, document: saved.document, createDiv: saved.createDiv, NodeFilter: saved.NodeFilter });
