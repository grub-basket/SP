// 0.697.2: Node has no DOMParser. This stand-in reads simple, well-formed HTML, for
// the modules that ask about a clipboard's HTML. Broken HTML (stray quotes, a raw
// "<") is what the real one is for: clipboard-kind.test.ts also runs inside Obsidian.
const VOID = new Set(["img", "br", "hr", "meta", "link", "input"]);
class El {
  kids: (El | string)[] = [];
  up: El | null = null;
  constructor(public tag: string, public raw = "") { /* fields only */ }
  add(k: El | string): void { this.kids.push(k); if (typeof k !== "string") k.up = this; }
  getAttribute(name: string): string | null {
    const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(this.raw);
    return m ? (m[1] ?? m[2] ?? m[3]).replace(/&lt;/g, "<").replace(/&gt;/g, ">") : null;
  }
  querySelectorAll(sel: string): El[] {
    const tags = sel.split(",").map((t) => t.trim()), out: El[] = [];
    for (const k of this.kids) if (typeof k !== "string") { if (tags.includes(k.tag)) out.push(k); out.push(...k.querySelectorAll(sel)); }
    return out;
  }
  querySelector(sel: string): El | null { return this.querySelectorAll(sel)[0] ?? null; }
  replaceWith(text: string): void { const at = this.up!.kids.indexOf(this); this.up!.kids.splice(at, 1, text); }
  after(text: string): void { this.up!.kids.splice(this.up!.kids.indexOf(this) + 1, 0, text); }
  remove(): void { this.replaceWith(""); }
  get textContent(): string { return this.kids.map((k) => (typeof k === "string" ? k.replace(/&nbsp;/g, "\u00a0") : k.textContent)).join(""); }
  get innerHTML(): string { return this.kids.map((k) => (typeof k === "string" ? k : k.raw + (VOID.has(k.tag) ? "" : `${k.innerHTML}</${k.tag}>`))).join(""); }
}
if (typeof DOMParser === "undefined") {
  (globalThis as { DOMParser?: unknown }).DOMParser = class {
    parseFromString(html: string): { body: El } {
      const body = new El("body");
      let at = body;
      const text = html.replace(/<!--[\s\S]*?-->|<!\[[^>]*>/g, "");
      for (const m of text.matchAll(/<(\/?)([a-z][\w:]*)((?:"[^"]*"|'[^']*'|[^"'>])*)>|[^<]+/gi)) {
        const tag = m[2]?.toLowerCase();
        if (!tag) at.add(m[0]);
        else if (/^(html|head|body)$/.test(tag)) continue;
        else if (m[1]) { for (let e: El | null = at; e; e = e.up) if (e.tag === tag) { at = e.up!; break; } }
        else { const e = new El(tag, m[0]); at.add(e); if (!VOID.has(tag)) at = e; }
      }
      return { body };
    }
  };
}
