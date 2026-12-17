// 0.692.1 (T3223, T3207): a covered note's text stays hidden where it's embedded,
// and a link written in an embedded note is looked up from that note.
import { hideCoveredEmbeds, linkSource, markEmbeds } from "../../src/embed-sources";

/** Just enough of an element for these three. */
class El {
  parent: El | null = null; children: El[] = []; className = ""; textContent = ""; attrs: Record<string, string> = {};
  ownerDocument = { createElement: () => new El() };
  constructor(cls = "", attrs: Record<string, string> = {}, kids: El[] = []) {
    this.className = cls; this.attrs = { ...attrs };
    for (const k of kids) { k.parent = this; this.children.push(k); }
  }
  get parentElement(): El | null { return this.parent; }
  get classList() { return { contains: (c: string) => this.className.split(" ").includes(c) }; }
  getAttribute(k: string): string | null { return this.attrs[k] ?? null; }
  setAttribute(k: string, v: string): void { this.attrs[k] = v; }
  matches(sel: string): boolean {
    const cls = /^\.([\w-]+)/.exec(sel)?.[1], attr = /\[([\w-]+)\]/.exec(sel)?.[1];
    return (!cls || this.classList.contains(cls)) && (!attr || attr in this.attrs);
  }
  closest(sel: string): El | null { return this.matches(sel) ? this : this.parent?.closest(sel) ?? null; }
  all(): El[] { return this.children.flatMap((c) => [c, ...c.all()]); }
  querySelectorAll(sel: string): El[] { return this.all().filter((e) => e.matches(sel)); }
  contains(e: El): boolean { return e === this || this.all().includes(e); }
  remove(): void { this.parent!.children.splice(this.parent!.children.indexOf(this), 1); this.parent = null; }
  replaceWith(e: El): void { this.parent!.children[this.parent!.children.indexOf(this)] = e; e.parent = this.parent; this.parent = null; }
  words(): string { return [this.textContent, ...this.children.map((c) => c.words())].filter(Boolean).join(" "); }
}
const text = (t: string): El => { const e = new El(); e.textContent = t; return e; };
const link = (href: string): El => new El("internal-link", { "data-href": href });
// "Inner" means a different note in each folder.
const resolve = (l: string, from: string): string | null =>
  l === "gone" ? null : l.includes(".png") ? `pics/${l}` : l === "Mid" ? "b/Mid.md" : `${from.split("/")[0]}/${l}.md`;

const draw = () => {
  const inMid = link("Other"), inInner = link("Other"), own = link("Other");
  const inner = new El("internal-embed", { src: "Inner#Part" }, [new El("markdown-embed-content", {}, [text("INNER"), inInner])]);
  const mid = new El("internal-embed", { src: "Mid" }, [new El("markdown-embed-content", {}, [text("MID"), inMid, inner])]);
  const root = new El("", {}, [text("OWN"), own, mid, new El("internal-embed", { src: "x.png" }), new El("internal-embed", { src: "gone" }), new El("internal-embed", { src: "#Head" }, [text("SELF")])]);
  const found = markEmbeds(root as any, "a/Host.md", resolve);
  return { root, own, inMid, inInner, mid, found };
};
const hide = (root: El, covered: string[]): number => hideCoveredEmbeds(root as any, "a/Host.md", (p) => covered.includes(p));

{
  const d = draw();
  __eq(d.found, ["b/Mid.md", "b/Inner.md", "pics/x.png", "?gone", "a/Host.md"], "every embed, the nested one looked up from its own note");
  __eq([d.own, d.inMid, d.inInner].map((l) => linkSource(l as any, "a/Host.md")), ["a/Host.md", "b/Mid.md", "b/Inner.md"], "a link belongs to the note it was written in");
  __eq(hide(d.root, []), 0, "nothing covered, nothing hidden");
  __eq(d.root.words(), "OWN MID INNER SELF", "and all of it shows");
}
{
  const d = draw();
  __eq(hide(d.root, ["b/Mid.md"]), 1, "one embed swapped");
  __eq(d.root.words(), "OWN Hidden note SELF", "a covered note's text is gone, with what it embeds");
  __eq(d.root.querySelectorAll(".stashpad-covered-embed").map((e) => e.attrs["data-href"]), ["b/Mid.md"], "a click still opens it");
  __eq(hide(d.root, ["b/Mid.md"]), 0, "a second pass finds nothing");
}
{ const d = draw(); hide(d.root, ["b/Inner.md", "a/Host.md"]); __eq(d.root.words(), "OWN MID Hidden note SELF", "covered one level down; the note itself isn't an embed of itself"); }
{
  // Drawn again from kept html: the content sits next to its embed, not in it.
  const d = draw(), content = d.mid.children[0];
  d.mid.children = []; content.parent = d.root; d.root.children.splice(3, 0, content);
  __eq(linkSource(d.inMid as any, "a/Host.md"), "b/Mid.md", "redrawn: the link still knows its note");
  hide(d.root, ["b/Mid.md"]);
  __eq(d.root.words(), "OWN Hidden note SELF", "redrawn: the text next to the embed goes too");
}
