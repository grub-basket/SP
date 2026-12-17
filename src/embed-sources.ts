import { MarkdownRenderer, TFile, type App, type Component } from "obsidian";
import { COVERED_TITLE, isCoveredFile } from "./cover";

/** 0.692.1 (T3223, T3207): which note the text of an embed (`![[Note]]`) comes
 *  from. Written on the embed and on what's inside it: a body drawn again from
 *  its kept html has an embed's content NEXT TO the embed (a block can't sit in
 *  a paragraph), so looking for the embed around a link finds nothing. */
const SOURCE = "data-sp-embed";
export const EMBED_OR_COVERED = `[${SOURCE}], .stashpad-covered-embed`;

export type ResolveLink = (link: string, from: string) => string | null;
export const linkResolver = (app: App): ResolveLink => (link, from) => app.metadataCache.getFirstLinkpathDest(link, from)?.path ?? null;

/** The notes embedded in a freshly drawn body (see RenderEntry.embeds), nested
 *  ones too. One that isn't found is "?" and its link. Marks each with its source. */
export function markEmbeds(el: HTMLElement, sourcePath: string, resolve: ResolveLink): string[] {
  const at = new Map<Element, string>(), out = new Set<string>();
  el.querySelectorAll(".internal-embed[src]").forEach((e) => { // outer ones come first
    const src = e.getAttribute("src") ?? "", outer = e.parentElement?.closest(".internal-embed[src]");
    const link = src.split("#")[0], from = (outer && at.get(outer)) || sourcePath;
    const path = link ? resolve(link, from) : from;
    if (path) {
      at.set(e, path);
      if (/\.md$/i.test(path)) for (const x of [e, ...Array.from(e.children)]) x.setAttribute(SOURCE, path);
    }
    out.add(path ?? `?${link}`);
  });
  return [...out];
}

/** The note a link in a drawn body was written in: its embed's, else the body's own. */
export const linkSource = (link: Element, hostPath: string): string =>
  link.closest(`[${SOURCE}]`)?.getAttribute(SOURCE) || hostPath;

/** Swap the text of covered notes embedded in `root` (marked by markEmbeds) for a
 *  link that says "Hidden note". The note shown itself is its own cover's business.
 *  Returns how many were swapped. */
export function hideCoveredEmbeds(root: HTMLElement, hostPath: string, covered: (path: string) => boolean): number {
  let hidden = 0;
  for (const el of Array.from(root.querySelectorAll(`[${SOURCE}]`))) {
    const path = el.getAttribute(SOURCE);
    if (!path || path === hostPath || !root.contains(el) || !covered(path)) continue;
    if (!el.classList.contains("internal-embed")) { el.remove(); continue; }
    const a = el.ownerDocument.createElement("a");
    a.className = "internal-link stashpad-covered-embed";
    a.setAttribute("data-href", path);
    a.textContent = COVERED_TITLE;
    el.replaceWith(a);
    hidden++;
  }
  return hidden;
}

/** Is the note at `path` covered? */
export const coveredPath = (app: App) => (path: string): boolean => {
  const f = app.vault.getAbstractFileByPath(path);
  return f instanceof TFile && isCoveredFile(f);
};

/** MarkdownRenderer for a body that stays live (its embeds load bit by bit, and
 *  draw themselves again when their note changes): covered ones are hidden each
 *  time, before anything is painted. Until `comp` unloads. `also` is done each time too. */
export async function renderWithCovers(app: App, md: string, el: HTMLElement, sourcePath: string, comp: Component, also?: () => void): Promise<void> {
  const resolve = linkResolver(app), covered = coveredPath(app);
  const pass = (): void => { markEmbeds(el, sourcePath, resolve); hideCoveredEmbeds(el, sourcePath, covered); also?.(); };
  const watch = new MutationObserver(pass);
  watch.observe(el, { childList: true, subtree: true });
  comp.register(() => watch.disconnect());
  await MarkdownRenderer.render(app, md, el, sourcePath, comp);
  pass();
}
