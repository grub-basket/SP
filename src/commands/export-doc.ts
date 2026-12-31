import { bundleNamer, isAttachedFile } from "../stash-package";
import { exportTarget } from "../export-folder";
import { notify } from "../notify";
import { lockedLeftOutWords } from "./io-cmds";
import { Component, MarkdownRenderer, Notice, Platform, TFile, moment, parseLinktext } from "obsidian";
import type { StashpadId, TreeNode } from "../types";
import type { StashpadView } from "../view";
import { htmlToPdf, htmlToPng } from "./pdf-generate";
import { obsidianPdfExportAvailable, openAndExportPdf } from "./pdf-handoff";
import { ExportDocModal, type DocExportChoice } from "../export-doc-modal";
import { DEFAULT_EXPORT_THEME } from "../export-theme";
import { stripInlineMarkdown } from "../slug-service";

/** Export to HTML / PDF. Design + decisions: docs/export-pdf-html-plan.md.
 *
 *  Pipeline: resolve targets (per scope) → render each note through a throwaway
 *  MarkdownRenderer pass → assemble one HTML document → emit (HTML file, or PDF
 *  via pdf-generate). Attachments are copied to a sibling `<name>_assets/` folder
 *  (HTML) and/or embedded as data URIs (PDF images). Rendering never touches the
 *  live view's row render cache. */

export type ExportFormat = "html" | "pdf" | "png";
/** selection = the selected notes only (flat); subtree = selected roots + all
 *  descendants (depth-nested); thread = the reply conversation for the anchor. */
export type ExportScope = "selection" | "subtree" | "thread";

/** How referenced attachments are handled in the assembled HTML. */
type AssetMode = "folder" | "datauri";

interface ExportItem { node: TreeNode; depth: number; }

/** Mirrors io-cmds.safeBaseName so exports name consistently. */
function safeBaseName(name: string): string {
  return name.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(0, 60) || "stash-export";
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

const IMG_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"]);
const MIME: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif",
  webp: "image/webp", svg: "image/svg+xml", bmp: "image/bmp", avif: "image/avif",
};

function base64(bytes: ArrayBuffer): string {
  let bin = "";
  const arr = new Uint8Array(bytes);
  const chunk = 0x8000;
  for (let i = 0; i < arr.length; i += chunk) {
    bin += String.fromCharCode.apply(null, Array.from(arr.subarray(i, i + chunk)));
  }
  return btoa(bin);
}

/** Resolve what to export for the chosen scope. `targets`: the notes the dialog
 *  was opened for. */
export function resolveItems(view: StashpadView, scope: ExportScope, targets: TreeNode[]): ExportItem[] {
  if (scope === "thread") {
    const anchor = targets[0];
    if (!anchor) return [];
    const t = view.contextThread(anchor.id);
    const ordered = [...t.upstream, ...(t.self ? [t.self] : []), ...t.downstream];
    const seen = new Set<StashpadId>();
    const out: ExportItem[] = [];
    for (const n of ordered) {
      if (!n.file || seen.has(n.id)) continue;
      seen.add(n.id);
      out.push({ node: n, depth: 0 }); // a conversation is flat
    }
    return out;
  }
  const roots = view.collapseNestedTargets(targets);
  if (scope === "selection") {
    return roots.filter((n) => !!n.file).map((n) => ({ node: n, depth: 0 }));
  }
  // subtree
  const seen = new Set<StashpadId>();
  const out: ExportItem[] = [];
  const walk = (n: TreeNode, depth: number): void => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    if (n.file) out.push({ node: n, depth });
    for (const c of view.tree.getChildren(n.id)) walk(c, depth + 1);
  };
  for (const r of roots) walk(r, 0);
  return out;
}

/** One export's attached files: their names in its `_assets` folder, the ones
 *  written there, and the paths that couldn't be. */
interface AssetRun { nameFor: (f: TFile) => string; copied: Set<string>; failed: Set<string>; }

/** Copy/embed referenced attachments and rewrite the rendered body. Mutates
 *  `bodyEl`. Returns the set of source paths handled (for the count). In
 *  "folder" mode images/files become relative links into `<assetsRelDir>` and
 *  the bytes are copied there; in "datauri" mode images embed as base64 (for a
 *  self-contained PDF input) while non-image files still copy to the folder. */
async function handleAttachments(
  view: StashpadView,
  bodyEl: HTMLElement,
  sourcePath: string,
  mode: AssetMode,
  assetsAbsFolder: string,
  assetsRelDir: string,
  assets: AssetRun,
): Promise<void> {
  const ensureFolder = async (): Promise<void> => {
    if (!(await view.app.vault.adapter.exists(assetsAbsFolder))) await view.app.vault.adapter.mkdir(assetsAbsFolder);
  };
  const copyToFolder = async (dest: TFile): Promise<string> => {
    const name = assets.nameFor(dest);
    if (assets.copied.has(name)) return name;
    const bytes = await view.app.vault.readBinary(dest);
    await ensureFolder();
    await view.app.vault.adapter.writeBinary(`${assetsAbsFolder}/${name}`, bytes);
    assets.copied.add(name);
    return name;
  };
  // 0.666.0 (TODO L312): one file that can't be read is named in its place, and
  // counted. It stopped the rest of the note's pictures, and nothing said so.
  const swap = async (el: HTMLElement, dest: TFile, make: () => Promise<HTMLElement>): Promise<void> => {
    try { el.replaceWith(await make()); }
    catch (e) {
      console.warn("[Stashpad] export: couldn't include", dest.path, e);
      assets.failed.add(dest.path);
      const gone = el.ownerDocument.createElement("em");
      gone.textContent = `[${dest.name}: couldn't be included]`;
      el.replaceWith(gone);
    }
  };
  const dataUri = async (dest: TFile, ext: string): Promise<string> => {
    const bytes = await view.app.vault.readBinary(dest);
    return `data:${MIME[ext] || "application/octet-stream"};base64,${base64(bytes)}`;
  };

  const doc = bodyEl.ownerDocument;
  // Build a <figure>-like wrapper: the image (embedded data URI for PDF, or a
  // relative ref for HTML) PLUS a link to the copied file — so every image is
  // BOTH shown inline AND available as a separate downloadable item. The source
  // file is always copied to the helper folder regardless of embed mode.
  const figureFor = async (dest: TFile, ext: string, alt: string): Promise<HTMLElement> => {
    const relName = await copyToFolder(dest); // always copy to the helper folder
    const rel = `${assetsRelDir}/${encodeURIComponent(relName)}`;
    const fig = doc.createElement("span");
    fig.className = "sp-export-figure";
    const img = doc.createElement("img");
    img.className = "sp-export-img";
    img.setAttribute("alt", alt);
    img.setAttribute("src", mode === "datauri" ? await dataUri(dest, ext) : rel);
    fig.appendChild(img);
    const a = doc.createElement("a");
    a.className = "sp-export-asset-link";
    a.setAttribute("href", rel);
    a.textContent = relName;
    fig.appendChild(a);
    return fig;
  };

  const linkFor = async (dest: TFile, text: string): Promise<HTMLElement> => {
    const a = doc.createElement("a");
    a.className = "sp-export-asset-link";
    a.setAttribute("href", `${assetsRelDir}/${encodeURIComponent(await copyToFolder(dest))}`);
    a.textContent = text;
    return a;
  };

  const embeds = Array.from(bodyEl.querySelectorAll<HTMLElement>(".internal-embed[src]"));
  for (const span of embeds) {
    const linkpath = span.getAttribute("src") || "";
    if (!linkpath) continue;
    // 0.653.39 (review (n) r11 M1): `doc.pdf#page=2` names doc.pdf; a part of a note stays as rendered.
    const hash = linkpath.indexOf("#");
    const dest = view.app.metadataCache.getFirstLinkpathDest(hash > 0 ? linkpath.slice(0, hash) : linkpath, sourcePath);
    if (!dest || (hash > 0 && dest.extension === "md")) continue; // note transclusion / unresolved — leave as-is
    const ext = (dest.extension || "").toLowerCase();
    if (IMG_EXTS.has(ext)) {
      await swap(span, dest, () => figureFor(dest, ext, linkpath));
    } else {
      // Non-image file: copy to the helper folder + link (can't render in-doc).
      await swap(span, dest, () => linkFor(dest, linkpath));
    }
  }
  // 0.653.49 (review (n) r16 M1): files attached as plain links.
  for (const a of Array.from(bodyEl.querySelectorAll<HTMLAnchorElement>("a.internal-link[data-href]"))) {
    const linkpath = (a.getAttribute("data-href") || "").split("#")[0];
    const dest = linkpath ? view.app.metadataCache.getFirstLinkpathDest(linkpath, sourcePath) : null;
    if (!dest || dest.extension === "md" || !isAttachedFile(dest)) continue;
    await swap(a, dest, () => linkFor(dest, a.textContent ?? dest.name));
  }
  // Bare markdown images (`![](path)` → app:// URL): resolve via alt/filename.
  for (const img of Array.from(bodyEl.querySelectorAll<HTMLImageElement>("img"))) {
    if (img.classList.contains("sp-export-img")) continue;
    const src = img.getAttribute("src") || "";
    if (!src || /^(https?:|data:)/.test(src)) continue;
    const guess = img.getAttribute("alt") || decodeURIComponent(src.split("/").pop() || "");
    if (!guess) continue;
    const dest = view.app.metadataCache.getFirstLinkpathDest(guess, sourcePath);
    if (!dest) continue;
    const ext = (dest.extension || "").toLowerCase();
    await swap(img, dest, () => figureFor(dest, ext, guess));
  }
}

function assembleDocument(title: string, sections: string[], depths: number[], splitPerItem: boolean): string {
  const body = sections.map((html, i) => {
    const depth = depths[i];
    const topLevelPage = splitPerItem && depth === 0 && i > 0;
    return `<section class="sp-note${topLevelPage ? " sp-page-break" : ""}" data-depth="${depth}">\n${html}\n</section>`;
  }).join("\n");
  const stamp = (moment as unknown as () => { format(f: string): string })().format("YYYY-MM-DD HH:mm");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>${DEFAULT_EXPORT_THEME.css}</style>
</head>
<body>
<h1 class="sp-doc-title">${esc(title)}</h1>
<p class="sp-doc-meta">Exported from Stashpad · ${esc(stamp)} · ${sections.length} note${sections.length === 1 ? "" : "s"}</p>
${body}
</body>
</html>`;
}

/** 0.585.0: a Stashpad note's title IS its first line, so exports used to show
 *  it twice — once as the section heading, again as the body's first line.
 *  This turns that first line into the section heading (`level`), keeping its
 *  inline formatting and links. Returns null — the caller then adds a separate
 *  heading as before — unless ALL of these hold, so no other content changes:
 *  - the first non-empty line is not indented (an indented line is code);
 *  - it is an ATX heading, or a ONE-LINE paragraph (blank line or end after it:
 *    rules out multi-line paragraphs, setext headings and pipe-less tables);
 *  - it isn't a fence, table, quote, list item, math/comment fence, raw HTML,
 *    rule, link/footnote definition, or anything holding an embed;
 *  - it is the text Stashpad uses as the title (`firstHeading` — the note's
 *    first heading anywhere — when there is one; titleForNode prefers that),
 *    so a note titled by a later "## Section" keeps its opening paragraph. */
function promoteTitleLine(bodyMd: string, level: number, firstHeading: string | undefined): string | null {
  const lines = bodyMd.split("\n");
  const i = lines.findIndex((l) => l.trim() !== "");
  if (i < 0) return null;
  const raw = lines[i].replace(/\r$/, "");
  if (/^\s/.test(raw)) return null;
  const line = raw.trimEnd();
  const atx = /^#{1,6}\s+(.*?)(\s+#+)?\s*$/.exec(line);
  if (!atx) {
    if ((lines[i + 1] ?? "").trim() !== "") return null;
    if (/^(`{3,}|~{3,}|\||>|[-*+]\s|\d+[.)]\s|\$\$|%%|<|\[[^\]]*\]:)/.test(line)) return null;
    if (/^([-*_])(\s*\1){2,}\s*$/.test(line)) return null; // thematic break
    if (line.includes("![")) return null;
  }
  const text = atx ? atx[1] : line;
  if (!text.trim()) return null;
  if (firstHeading !== undefined && stripInlineMarkdown(text).trim() !== stripInlineMarkdown(firstHeading).trim()) return null;
  lines.splice(0, i + 1, `${"#".repeat(level)} ${text}`);
  return lines.join("\n");
}

/** One rendered note: its title, tree depth, the rendered body DOM, and — when
 *  the note's first line was promoted to its heading — that heading's rendered
 *  inner HTML (lifted out of the body so it isn't shown twice). */
export interface RenderedPiece { title: string; depth: number; bodyEl: HTMLElement; titleHtml?: string; }

/** Render every item's body to a detached DOM (through a throwaway component),
 *  handling attachments per `assetMode`. The caller consumes `bodyEl` (serialize
 *  to HTML) then discards. */
async function renderPieces(
  view: StashpadView,
  items: ExportItem[],
  assetMode: AssetMode,
  assetsAbsFolder: string,
  assetsRelDir: string,
): Promise<{ pieces: RenderedPiece[]; assets: AssetRun; problems: string }> {
  const assets: AssetRun = { nameFor: bundleNamer(), copied: new Set(), failed: new Set() };
  let unrendered = 0;
  const comp = new Component();
  comp.load();
  const pieces: RenderedPiece[] = [];
  try {
    for (const { node, depth } of items) {
      const file = node.file;
      if (!file) continue;
      const rawMd = view.stripFrontmatter(await view.app.vault.cachedRead(file));
      const level = Math.min(depth + 2, 6);
      const promoted = promoteTitleLine(rawMd, level, view.app.metadataCache.getFileCache(file)?.headings?.[0]?.heading);
      const bodyEl = createDiv();
      let titleHtml: string | undefined;
      try {
        await MarkdownRenderer.render(view.app, promoted ?? rawMd, bodyEl, file.path, comp);
        await handleAttachments(view, bodyEl, file.path, assetMode, assetsAbsFolder, assetsRelDir, assets);
        // The promoted line is the first block, so the first heading is it.
        const h = promoted ? bodyEl.querySelector<HTMLElement>(`h${level}`) : null;
        if (h) {
          h.querySelectorAll(".collapse-indicator, .heading-collapse-indicator").forEach((x) => x.remove());
          titleHtml = h.innerHTML.trim() || undefined;
          // Drop a wrapper the renderer may put around a block, if it held only this heading.
          const wrap = h.parentElement;
          h.remove();
          if (wrap && wrap !== bodyEl && !wrap.textContent?.trim() && !wrap.querySelector("img")) wrap.remove();
        }
      } catch (e) {
        unrendered++;
        console.warn("[Stashpad] export: render failed for", file.path, e);
      }
      pieces.push({ title: view.titleForNode(node).trim() || file.basename, depth, bodyEl, titleHtml });
    }
  } finally {
    comp.unload();
  }
  const files = assets.failed.size;
  const problems = (files ? `\n${files} attached file${files === 1 ? "" : "s"} couldn't be included.` : "")
    + (unrendered ? `\n${unrendered} note${unrendered === 1 ? "" : "s"} may be incomplete: drawing ${unrendered === 1 ? "it" : "them"} failed.` : "");
  return { pieces, assets, problems };
}

/** Serialize rendered pieces into one HTML document string. */
function piecesToHtml(title: string, pieces: RenderedPiece[], splitPerItem: boolean): string {
  const sections = pieces.map((p) => {
    const hLevel = Math.min(p.depth + 2, 6);
    // titleHtml is the note's own first line, rendered by MarkdownRenderer like the body.
    return `<h${hLevel} class="sp-note-title">${p.titleHtml ?? esc(p.title)}</h${hLevel}>\n<div class="sp-body">${p.bodyEl.innerHTML}</div>`;
  });
  return assembleDocument(title, sections, pieces.map((p) => p.depth), splitPerItem);
}

/** Page break that Obsidian's PDF export honours (inline style survives its
 *  HTML sanitizer). Used for "split each top-level item onto its own page". */
const MD_PAGE_BREAK = '<div style="page-break-after: always;"></div>';

/** The alias the user actually WROTE in a link, read from its source text:
 *  `[[a|b]]` → "b", `[text](a.md)` / `![alt|300](a.png)` → the bracket text.
 *  Deliberately not the cache's `displayText`, which Obsidian fills in even
 *  without an alias (`Note > Heading` for `[[Note#Heading]]`). */
function writtenAlias(original: string): string | undefined {
  const wiki = /^!?\[\[([^\]]*)\]\]$/.exec(original);
  if (wiki) {
    const bar = wiki[1].indexOf("|");
    return bar >= 0 ? wiki[1].slice(bar + 1) : undefined;
  }
  const md = /^!?\[([^\]]*)\]\(/.exec(original);
  return md?.[1] || undefined;
}

/** One note's body as markdown for the mobile PDF hand-off note at `targetPath`.
 *  Internal links and embeds (`![[img.png]]`, `![](sub/img.png)`,
 *  `[spec](sub/spec.pdf)`, note transclusions) are re-linked so they resolve
 *  from the export folder, not the source note's folder. Works on the raw file
 *  (the metadata cache's offsets are for the whole file) and skips any link
 *  whose cached text no longer matches, so a stale cache leaves that link as
 *  written instead of corrupting the note. */
async function noteMarkdownFor(view: StashpadView, file: TFile, targetPath: string): Promise<string> {
  const raw = await view.app.vault.cachedRead(file);
  const cache = view.app.metadataCache.getFileCache(file);
  const refs = [
    ...(cache?.embeds ?? []).map((r) => ({ r, embed: true })),
    ...(cache?.links ?? []).map((r) => ({ r, embed: false })),
  ].sort((a, b) => b.r.position.start.offset - a.r.position.start.offset); // back to front
  let out = raw;
  for (const { r, embed } of refs) {
    const from = r.position.start.offset;
    const to = r.position.end.offset;
    if (raw.slice(from, to) !== r.original) continue;
    const { path, subpath } = parseLinktext(r.link);
    const dest = view.app.metadataCache.getFirstLinkpathDest(path, file.path);
    if (!dest) continue; // unresolved — leave as written
    const link = view.app.fileManager.generateMarkdownLink(dest, targetPath, subpath || undefined, writtenAlias(r.original));
    const bare = link.startsWith("!") ? link.slice(1) : link;
    out = out.slice(0, from) + (embed ? `!${bare}` : bare) + out.slice(to);
  }
  return view.stripFrontmatter(out).trim();
}

/** Keep one note's markup from spilling into the next once they share a single
 *  markdown source (the HTML/desktop path renders each note separately, so it
 *  never needed this): close an unclosed code fence, `$$` math block or `%%`
 *  comment, and prefix footnote labels per note so `[^1]` in two notes stays
 *  two footnotes. Fenced code is left untouched. */
function isolateNoteMarkdown(md: string, noteIdx: number): string {
  const lines = md.split("\n");
  let fence: string | null = null;
  let math = 0;
  let comments = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*(`{3,}|~{3,})/.exec(lines[i]);
    if (fence) {
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(lines[i]);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      continue;
    }
    if (m) { fence = m[1]; continue; }
    math += (lines[i].match(/\$\$/g) ?? []).length;
    comments += (lines[i].match(/%%/g) ?? []).length;
    lines[i] = lines[i].replace(/\[\^([^\]\s]+)\]/g, `[^n${noteIdx}-$1]`);
  }
  if (fence) lines.push(fence);
  if (math % 2) lines.push("$$");
  if (comments % 2) lines.push("%%");
  return lines.join("\n");
}

/** The whole export as one markdown note: title, meta line, then each note under
 *  a heading one level per tree depth — the same shape as the HTML export. */
async function buildHandoffMarkdown(view: StashpadView, items: ExportItem[], title: string, splitPerItem: boolean, targetPath: string): Promise<string> {
  const oneLine = (s: string): string => s.replace(/\s+/g, " ").trim();
  const stamp = (moment as unknown as () => { format(f: string): string })().format("YYYY-MM-DD HH:mm");
  const n = items.length;
  const parts: string[] = [`# ${oneLine(title)}`, "", `*Exported from Stashpad · ${stamp} · ${n} note${n === 1 ? "" : "s"}*`, ""];
  let sawTopLevel = false;
  for (const [idx, { node, depth }] of items.entries()) {
    const file = node.file;
    if (!file) continue;
    if (depth === 0) {
      if (splitPerItem && sawTopLevel) parts.push(MD_PAGE_BREAK, "");
      sawTopLevel = true;
    }
    let body = "";
    try { body = isolateNoteMarkdown(await noteMarkdownFor(view, file, targetPath), idx + 1); }
    catch (e) { console.warn("[Stashpad] export: read failed for", file.path, e); }
    const level = Math.min(depth + 2, 6);
    const promoted = body ? promoteTitleLine(body, level, view.app.metadataCache.getFileCache(file)?.headings?.[0]?.heading) : null;
    if (promoted) {
      parts.push(promoted, "");
    } else {
      parts.push(`${"#".repeat(level)} ${oneLine(view.titleForNode(node)) || file.basename}`, "");
      if (body) parts.push(body, "");
    }
  }
  return parts.join("\n");
}

/** Mobile PDF: write the export as a plain note in the export folder, open it,
 *  and start Obsidian's own Export to PDF (share sheet). The note has no
 *  frontmatter, so Stashpad never treats it as one of its notes. */
async function exportPdfViaObsidian(view: StashpadView, items: ExportItem[], c: DocExportChoice, exportFolder: string, outBase: string, locked: string): Promise<void> {
  const mdPath = `${exportFolder}/${outBase}.md`;
  const md = await buildHandoffMarkdown(view, items, c.baseName, c.splitPerItem, mdPath);
  const file = await view.app.vault.create(mdPath, md);
  await view.log.append({ type: "stash_export", id: items[0].node.id, payload: { path: mdPath, format: "pdf", via: "obsidian", noteCount: items.length } });
  const started = await openAndExportPdf(view, file);
  view.plugin.notifications.show({
    message: started
      ? `Opened ${items.length} note${items.length === 1 ? "" : "s"} as one note and started Obsidian's Export to PDF. The note is kept at \`${mdPath}\`.${locked}`
      : `Opened ${items.length} note${items.length === 1 ? "" : "s"} as one note at \`${mdPath}\`. To make the PDF, use the ⋯ menu → Export to PDF.${locked}`,
    kind: started ? "success" : "info", category: "export",
    affectedPaths: [mdPath], folder: view.noteFolder,
  });
}

/** Open the export dialog, then run the chosen export. Entry point for the menu
 *  / command. */
export function cmdExportDoc(view: StashpadView): void {
  const targets = view.getActionTargets();
  if (targets.length === 0) { new Notice("Nothing to export."); return; }
  const anchor = targets[0];
  const folderTag = (view.noteFolder.split("/").pop() || view.noteFolder).trim() || "stashpad";
  // Name from the COLLAPSED roots (what actually exports under the default subtree
  // scope) — a parent+descendant selection is one root, siblings are many — so the
  // default filename matches the output instead of the raw click count.
  const roots = view.collapseNestedTargets(targets);
  const defaultBase = roots.length === 1
    ? (view.titleForNode(roots[0]).trim() || folderTag)
    : `${folderTag}-${roots.length}notes`;
  const thread = view.contextThread(anchor.id);
  const hasThread = thread.upstream.length > 0 || thread.downstream.length > 0;
  new ExportDocModal(view.app, {
    defaultBaseName: defaultBase,
    noteCount: targets.length,
    hasThread,
    onConfirm: (c) => void runExport(view, c, targets),
  }).open();
}

/** Back-compat: the P1 direct "Export to HTML…" menu item. Opens the dialog
 *  pre-set to HTML for a one-tap flow is overkill — just open the dialog. */
export function cmdExportHtml(view: StashpadView): void {
  cmdExportDoc(view);
}

/** Group rendered pieces into top-level chunks — each chunk starts at a depth-0
 *  item and includes its nested descendants. Used for "split per item" PNG export
 *  (one image per top-level note + its subtree). */
function groupTopLevel(pieces: RenderedPiece[]): { title: string; pieces: RenderedPiece[] }[] {
  const groups: { title: string; pieces: RenderedPiece[] }[] = [];
  for (const p of pieces) {
    if (p.depth === 0 || groups.length === 0) groups.push({ title: p.title, pieces: [p] });
    else groups[groups.length - 1].pieces.push(p);
  }
  return groups;
}

/** Copy a Uint8Array's bytes into a standalone ArrayBuffer for vault.createBinary
 *  (avoids passing a view over a larger/pooled buffer). */
function toArrayBuffer(u: Uint8Array): ArrayBuffer {
  return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
}

async function runExport(view: StashpadView, c: DocExportChoice, targets: TreeNode[]): Promise<void> {
  const items = resolveItems(view, c.scope, targets);
  if (items.length === 0) { new Notice("Nothing to export for that scope."); return; }

  const stamp = (moment as unknown as () => { format(f: string): string })().format("YYYYMMDD-HHmmss");
  const locked = c.scope === "subtree" ? lockedLeftOutWords(view.plugin, view.noteFolder, items.map((i) => i.node)) : "";

  try {
    const { folder: exportFolder, base: outBase } = await exportTarget(view.app, view.noteFolder, view.plugin.settings.exportFolder,
      `${safeBaseName(c.baseName)}-${stamp}`, [".html", ".pdf", ".png", "-1.png", ".md", "_assets"]);
    const assetsRelDir = `${outBase}_assets`;
    const assetsAbsFolder = `${exportFolder}/${assetsRelDir}`;
    if (c.format === "html") {
      const { pieces, assets, problems } = await renderPieces(view, items, "folder", assetsAbsFolder, assetsRelDir);
      const html = piecesToHtml(c.baseName, pieces, c.splitPerItem);
      const htmlPath = `${exportFolder}/${outBase}.html`;
      await view.app.vault.create(htmlPath, html);
      await maybeSaveDialog(view, htmlPath, html, "html", c.saveDialog, { dir: assetsAbsFolder, names: [...assets.copied] });
      await finishNotice(view, items[0].node.id, htmlPath, "html", items.length, assets.copied.size, problems + locked);
      return;
    }
    // Desktop PDF and PNG render via a hidden Electron window. Images embed as
    // data URIs (self-contained render); non-image attachments still copy to the
    // helper folder + link. Mobile PDF hands a note to Obsidian's own Export to
    // PDF (1.15+); PNG stays desktop-only. The modal only offers what works —
    // guard anyway.
    if (Platform.isMobile) {
      if (c.format === "pdf" && obsidianPdfExportAvailable(view.app)) {
        await exportPdfViaObsidian(view, items, c, exportFolder, outBase, locked);
        return;
      }
      view.plugin.notifications.show({
        message: c.format === "pdf"
          ? "PDF export on mobile needs Obsidian 1.15 or later — update Obsidian, or export to HTML (it opens/prints anywhere)."
          : "Image export is desktop-only — export to HTML on mobile (it opens/prints anywhere).",
        kind: "warning", category: "export",
      });
      return;
    }
    const { pieces, assets, problems } = await renderPieces(view, items, "datauri", assetsAbsFolder, assetsRelDir);
    const assetCount = assets.copied.size;

    if (c.format === "pdf") {
      const pdf = await htmlToPdf(view, piecesToHtml(c.baseName, pieces, c.splitPerItem));
      if (!pdf) {
        view.plugin.notifications.show({
          message: "Couldn't generate the PDF on this device. Export to HTML instead, or open it and print to PDF.",
          kind: "warning", category: "export",
        });
        return;
      }
      const pdfPath = `${exportFolder}/${outBase}.pdf`;
      await view.app.vault.createBinary(pdfPath, toArrayBuffer(pdf));
      await maybeSaveDialog(view, pdfPath, pdf, "pdf", c.saveDialog);
      await finishNotice(view, items[0].node.id, pdfPath, "pdf", items.length, assetCount, problems + locked);
      return;
    }

    // PNG. Combined = one tall image; split = one image per top-level item.
    const groups = c.splitPerItem ? groupTopLevel(pieces) : [{ title: c.baseName, pieces }];
    const written: string[] = [];
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i];
      const png = await htmlToPng(view, piecesToHtml(g.title, g.pieces, false));
      if (!png) {
        view.plugin.notifications.show({
          message: "Couldn't generate the image on this device. Export to HTML or PDF instead.",
          kind: "warning", category: "export",
        });
        return;
      }
      const pngPath = groups.length === 1 ? `${exportFolder}/${outBase}.png` : `${exportFolder}/${outBase}-${i + 1}.png`;
      await view.app.vault.createBinary(pngPath, toArrayBuffer(png));
      written.push(pngPath);
      if (groups.length === 1) await maybeSaveDialog(view, pngPath, png, "png", c.saveDialog);
    }
    if (written.length === 1) {
      await finishNotice(view, items[0].node.id, written[0], "png", items.length, assetCount, problems + locked);
    } else {
      await view.log.append({ type: "stash_export", id: items[0].node.id, payload: { paths: written, format: "png", noteCount: items.length, attachments: assetCount } });
      view.plugin.notifications.show({
        message: `Exported ${written.length} images (one per item) → \`${exportFolder}\`${problems}${locked}`,
        kind: problems || locked ? "warning" : "success", category: "export",
        affectedPaths: written, folder: view.noteFolder,
        actions: view.actionsForFile(written[0]), duration: 0,
      });
    }
  } catch (e) {
    view.plugin.notifications.show({
      message: `Stashpad: export failed\nError: ${(e as Error).message}\nCheck disk space + write permissions on the export folder.`,
      kind: "error", category: "export",
    });
    console.error(e);
  }
}

async function finishNotice(view: StashpadView, anchorId: StashpadId, path: string, fmt: ExportFormat, count: number, assets: number, problems: string): Promise<void> {
  await view.log.append({ type: "stash_export", id: anchorId, payload: { path, format: fmt, noteCount: count, attachments: assets } });
  const assetNote = assets ? ` (+ ${assets} attachment${assets === 1 ? "" : "s"})` : "";
  view.plugin.notifications.show({
    message: `Exported ${count} note${count === 1 ? "" : "s"} to ${fmt.toUpperCase()}${assetNote} → \`${path}\`${problems}`,
    kind: problems ? "warning" : "success", category: "export",
    affectedPaths: [path], folder: view.noteFolder,
    actions: view.actionsForFile(path), duration: 0,
  });
}

/** Desktop: after writing to the vault, offer a system Save dialog to copy the
 *  file out to anywhere. 0.666.0 (TODO L217): a web page's `_assets` folder goes
 *  beside the copy, which had no pictures without it. No-op / silent on mobile (share sheet is a later add). */
async function maybeSaveDialog(view: StashpadView, vaultPath: string, data: string | Uint8Array, fmt: ExportFormat, want: boolean, assets?: { dir: string; names: string[] }): Promise<void> {
  if (!want || Platform.isMobile) return;
  try {
    const req = (window as unknown as { require?: (m: string) => unknown }).require;
    if (!req) return;
    type Remote = {
      dialog?: { showSaveDialog?: (win: unknown, opts: object) => Promise<{ canceled?: boolean; filePath?: string } | undefined> };
      getCurrentWindow?: () => unknown;
    };
    const electron = req("electron") as { remote?: Remote } | undefined;
    const remote = electron?.remote ?? (tryRequire(req, "@electron/remote") as Remote | null);
    const dialog = remote?.dialog;
    if (!dialog?.showSaveDialog) return;
    const fs = req("fs") as { promises: { writeFile(p: string, d: Uint8Array | string): Promise<void>; mkdir(p: string, o: { recursive: boolean }): Promise<unknown> } };
    const res = await dialog.showSaveDialog(remote!.getCurrentWindow?.() ?? undefined, {
      defaultPath: vaultPath.split("/").pop(),
      filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }],
    });
    if (res?.canceled || !res?.filePath) return;
    await fs.promises.writeFile(res.filePath, typeof data === "string" ? data : Buffer.from(data));
    if (assets?.names.length) {
      const cut = Math.max(res.filePath.lastIndexOf("/"), res.filePath.lastIndexOf("\\"));
      const to = `${res.filePath.slice(0, cut + 1)}${assets.dir.split("/").pop()}`;
      await fs.promises.mkdir(to, { recursive: true });
      for (const n of assets.names) await fs.promises.writeFile(`${to}/${n}`, new Uint8Array(await view.app.vault.adapter.readBinary(`${assets.dir}/${n}`)));
    }
    new Notice(`Saved a copy → ${res.filePath}`);
  } catch (e) {
    notify(`Couldn't save the copy: ${(e as Error).message}. The export itself is in \`${vaultPath}\`.`, { kind: "error" });
    console.warn("[Stashpad] save dialog failed", e);
  }
}

function tryRequire(req: (m: string) => unknown, mod: string): unknown {
  try { return req(mod); } catch { return null; }
}
