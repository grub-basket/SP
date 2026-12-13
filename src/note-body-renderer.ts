import { App, Component, MarkdownRenderer, TFile } from "obsidian";
import { perf } from "./perf";
import { takeLeadingColor } from "./highlight-colors";
import { protectDeepLinks, restoreDeepLinks } from "./deep-link-markdown";
import type { RenderCacheLike } from "./render-cache-store";

/** A cached per-file body render. `html` is the rendered MarkdownRenderer
 *  output; `ovW`/`ovV` memoize the overflow (clamp) decision keyed by the
 *  list width it was measured at. The view mutates `ovW`/`ovV` on the
 *  returned object — since it's the same reference held in the cache, that
 *  updates the cache in place. */
export interface RenderEntry {
  mtime: number;
  text: string;
  attachments: string[];
  html: string;
  ovW?: number;
  ovV?: boolean;
  /** 0.512.0: which version of the clamp rules produced `ovV`. The memo is
   *  persisted with the render, so a verdict measured under old clamp CSS
   *  (pre-0.473.2 code blocks collapsed to ~0 height and read as "fits")
   *  outlived the fix. A memo whose `ovX` isn't OV_MEMO_VERSION is re-measured. */
  ovX?: number;
  /** 0.545.0: collapsed-preview cut height in px (bottom of the Nth whole line,
   *  measured at `ovW`); undefined when the note isn't cut. */
  ovH?: number;
  /** 0.545.0: height of that last visible line, for the end-of-preview fade. */
  ovL?: number;
  /** 0.545.0: the preview settings the verdict was made under (mode + lines +
   *  counts) — a settings change re-measures instead of trusting the memo. */
  ovS?: string;
  /** 0.542.0: DEEP_LINK_RENDER_VERSION this was rendered under. A cached body
   *  that contains `obsidian://` without it predates the deep-link fix (links cut
   *  at `_`/`*`, `&note` shown as `¬e`) and is re-rendered on next view. */
  dlX?: number;
  /** 0.653.58: the notes whose text is in `html` (`![[Note]]`, nested ones too).
   *  One that wasn't found is "?" and its link. */
  embeds?: string[];
}

/** `html` holds other notes' text. Such a render is never written to disk. */
export const holdsEmbeds = (e: RenderEntry): boolean => !!e.html?.includes("internal-embed");
/** The entry without its render: the note's own text stays (titles use it), and
 *  it's drawn anew when it's next shown. */
export const withoutRender = (e: RenderEntry): RenderEntry => ({ mtime: -1, text: e.text, attachments: e.attachments, html: "", dlX: e.dlX });

/** The notes embedded in a rendered body (see RenderEntry.embeds). */
export function embeddedPaths(el: HTMLElement, sourcePath: string, resolve: (link: string, from: string) => string | null): string[] {
  const at = new Map<Element, string>(), out = new Set<string>();
  el.querySelectorAll(".internal-embed[src]").forEach((e) => { // outer ones come first
    const src = e.getAttribute("src") ?? "", outer = e.parentElement?.closest(".internal-embed[src]");
    const link = src.split("#")[0], from = (outer && at.get(outer)) || sourcePath;
    const path = link ? resolve(link, from) : from;
    if (path) at.set(e, path);
    out.add(path ?? `?${link}`);
  });
  return [...out];
}

/** Bump when the deep-link render rules change (see `dlX`). Only renders whose
 *  text contains `obsidian://` are invalidated, not the whole cache. */
export const DEEP_LINK_RENDER_VERSION = 1;

function isFreshEntry(e: RenderEntry | undefined, mtime: number): e is RenderEntry {
  if (!e || e.mtime !== mtime) return false;
  return e.dlX === DEEP_LINK_RENDER_VERSION || !e.text?.includes("obsidian://");
}

/** Bump when the clamp CSS / overflow rules change, to re-measure every
 *  persisted overflow verdict without discarding the cached renders. */
/** 2 (0.544.0): 0.540.0 let row text flow under the floated row buttons, so
 *  the same list width now gives the text more room — verdicts measured before
 *  it said "overflows" for notes that now fit (Show more on short notes).
 *  3 (0.544.4): the 0.544.1 measure of EXPANDED rows read block-content bodies
 *  (code / table / callout) as "fits" on desktop; drop those verdicts.
 *  4 (0.545.0): collapse is decided by whole LINES (N from settings) and the
 *  cut height is memoized alongside (ovH/ovL/ovS). */
export const OV_MEMO_VERSION = 4;

/** The view members the body renderer calls back into. */
export interface NoteBodyHost {
  app: App;
  contentEl: HTMLElement;
  stripFrontmatter(md: string): string;
}

/** Owns the lazy-body render cache + IntersectionObserver machinery extracted
 *  from StashpadView (0.82.1, the perf win). `bodyObserver` watches cold rows;
 *  when one nears the viewport its deferred render closure runs once. The
 *  per-file `renderCache` memoizes the expensive cachedRead + MarkdownRenderer
 *  pass (and the per-row overflow decision). The view keeps the actual
 *  body-painting (renderNoteBody/renderNoteBodyNow) — render core — and
 *  delegates cache lookups + observer registration here. */
export class NoteBodyRenderer {
  /** Per-file rendered-body cache. Also memoizes the overflow decision
   *  (does it exceed the 2-line clamp?) keyed by the list width it was
   *  measured at — so re-rendering an unchanged list (e.g. after adding
   *  ONE note to a 200-child Home) doesn't force a scrollHeight read (=
   *  layout reflow) on all 200 rows. That per-row reflow thrash was the
   *  dominant cost of the "couple seconds to render" lag. */
  /** 0.83.2: the cache is injectable. Defaults to a plain in-memory Map;
   *  the view passes a persisted `RenderCacheStore` so rendered bodies
   *  survive reloads (and a cold open reads one cache file instead of N
   *  note bodies over a slow drive). */
  private renderCache: RenderCacheLike;
  /** 0.82.1: lazy-body machinery. `bodyObserver` watches cold rows; when
   *  one nears the viewport its deferred render closure (stored in
   *  `lazyBodies`, keyed by the body container) runs once. */
  private bodyObserver: IntersectionObserver | null = null;
  private lazyBodies = new WeakMap<HTMLElement, () => void>();
  // 0.295.2 (perf): body renders are drained a few per frame instead of all in
  // the observer callback's own task. `renderQueue` holds the rows whose bodies
  // are due (nearest-to-viewport-centre first); `queued` dedupes re-entries
  // (a row stays observed until its fn actually runs, so it can be reported
  // intersecting more than once). `drainHandle` is the in-flight rAF/timeout.
  private renderQueue: HTMLElement[] = [];
  private queued = new Set<HTMLElement>();
  private drainHandle: number | null = null;
  private drainViaTimeout = false;
  /** How many deferred bodies to render per frame. */
  private static readonly DRAIN_PER_FRAME = 6;

  constructor(private host: NoteBodyHost, private component: Component, cache?: RenderCacheLike) {
    this.renderCache = cache ?? new Map<string, RenderEntry>();
  }

  async getOrComputeRender(file: TFile): Promise<RenderEntry> {
    // 0.294.0 (perf): the persisted store now loads OFF the onload critical path,
    // so it may still be materializing when the first lazy body render fires.
    // This path is already async (it's about to `cachedRead`), so waiting for the
    // store costs nothing it wasn't going to spend — and it keeps the cold-open
    // cache HIT that the whole persisted cache exists for. Synchronous consumers
    // (peekCache, the view's pre-paint peeks) just see a miss until then.
    if (this.renderCache.ready) await this.renderCache.ready;
    const cached = this.renderCache.get(file.path);
    if (isFreshEntry(cached, file.stat.mtime)) { perf.record("render.row.cacheHit", 0); return cached; }
    // 0.653.58 (review (r) r1 M3): the file's time is taken BEFORE the read, and
    // it's done again when the note, or one embedded in it, changed meanwhile.
    // Old text used to be stored under the new time, and stayed.
    let last: RenderEntry | null = null;
    for (let tries = 0; ; tries++) {
      const mtime = file.stat.mtime, began = this.renderCache.changeMark?.() ?? 0;
      const entry = await this.renderFile(file, mtime, last);
      const steady = file.stat.mtime === mtime && !this.renderCache.changedSince?.(entry.embeds ?? [], began);
      if (steady) this.renderCache.set(file.path, entry);
      if (steady || tries >= 3) return entry;
      last = file.stat.mtime !== mtime && !entry.embeds?.length ? entry : null;
    }
  }

  /** `last`: what was just rendered; its html is kept when the text is the same
   *  (only a property changed). */
  private async renderFile(file: TFile, mtime: number, last: RenderEntry | null): Promise<RenderEntry> {
    // Cache miss / stale entry. Read + parse + render into a detached div
    // and stash the result before returning. 0.81.1: split the body READ
    // (network I/O on a share) from the markdown RENDER (CPU) so the
    // profile shows which dominates.
    const md = await perf.timeAsync("render.row.read", () => this.host.app.vault.cachedRead(file));
    const raw = this.host.stripFrontmatter(md);
    const { text, attachments } = this.splitAttachments(raw);
    if (last && last.text === text) return { ...last, mtime, attachments };
    const detached = createDiv({ cls: "stashpad-note-text" });
    const comp = this.renderScope();
    try {
      await perf.timeAsync("render.row.markdown", () => this.renderMarkdown(text, detached, file.path, comp));
      return { mtime, text, attachments, html: detached.innerHTML, dlX: DEEP_LINK_RENDER_VERSION, embeds: this.embedsIn(detached, file.path) };
    } finally { comp.unload(); }
  }

  private embedsIn(el: HTMLElement, path: string): string[] | undefined {
    const found = embeddedPaths(el, path, (link, from) => this.host.app.metadataCache.getFirstLinkpathDest(link, from)?.path ?? null);
    return found.length ? found : undefined;
  }

  /** 0.159.0: seed the render cache for a JUST-created note from the body we
   *  already hold in RAM — no `cachedRead` (the slow network round-trip) and no
   *  filename-title placeholder. Called by `createNoteUnder` right after the
   *  file is written, before `render()`, so the new row paints its real body
   *  immediately and stays stable. `rawBody` is the note's body text WITHOUT
   *  frontmatter (what the composer produced); it's run through the same
   *  attachment-split + MarkdownRenderer path as a normal read so the primed
   *  entry is byte-identical to what a later read would compute. Best-effort:
   *  a failure just leaves the row to render the normal (slower) way. */
  async primeRender(file: TFile, rawBody: string): Promise<void> {
    try {
      const { text, attachments } = this.splitAttachments(this.host.stripFrontmatter(rawBody));
      const detached = createDiv({ cls: "stashpad-note-text" }), began = this.renderCache.changeMark?.() ?? 0;
      const comp = this.renderScope();
      try { await this.renderMarkdown(text, detached, file.path, comp); } finally { comp.unload(); }
      const entry: RenderEntry = { mtime: file.stat.mtime, text, attachments, html: detached.innerHTML, dlX: DEEP_LINK_RENDER_VERSION, embeds: this.embedsIn(detached, file.path) };
      if (!this.renderCache.changedSince?.(entry.embeds ?? [], began)) this.renderCache.set(file.path, entry);
    } catch (e) {
      console.warn("[Stashpad] primeRender failed", e);
    }
  }

  /** MarkdownRenderer + the body post-passes, shared by the read and prime
   *  paths so both produce the same html. 0.542.0: bare deep links are swapped
   *  for inert tokens around the markdown pass so emphasis and `&not` can't
   *  split or mangle them (see deep-link-markdown.ts). */
  /** 0.653.63 (review (r) r5 M1): a row is drawn into a detached div and only
   *  its html is kept, so whatever Obsidian or a plugin's code block attaches
   *  while drawing it (embed watchers, live query renderers) belongs to a
   *  component of its own, unloaded once the html is taken. Attached to the
   *  view's component they stayed loaded, one more per redraw, until the tab
   *  closed (detail-view.ts has done this since 0.140.12). */
  private renderScope(): Component {
    const comp = new Component();
    comp.load();
    return comp;
  }

  private async renderMarkdown(text: string, el: HTMLElement, sourcePath: string, comp: Component): Promise<void> {
    const { md, links } = protectDeepLinks(text);
    await MarkdownRenderer.render(this.host.app, md, el, sourcePath, comp);
    restoreDeepLinks(el, links);
    this.colorizeHighlights(el);
    this.autolinkDeepLinks(el);
  }

  /** 0.331.0: autolink BARE `obsidian://…` URLs in the rendered body. Obsidian's
   *  MarkdownRenderer doesn't autolink them, but a Stashpad deep link ("Copy
   *  Stashpad link" yields a bare URL) should be clickable when pasted into a
   *  note. Each match becomes an `a.external-link`, which the view's click
   *  delegation opens (routing obsidian:// to the protocol handler). Text inside
   *  existing links / inline code / code blocks is left untouched. */
  private autolinkDeepLinks(root: HTMLElement): void {
    const doc = root.ownerDocument ?? document;
    const rx = /obsidian:\/\/[^\s<>"']+/g;
    const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node: Node): number => {
        if (!node.textContent || !node.textContent.includes("obsidian://")) return NodeFilter.FILTER_REJECT;
        let p = (node as Text).parentElement;
        while (p && p !== root) {
          const tag = p.tagName;
          if (tag === "A" || tag === "CODE" || tag === "PRE") return NodeFilter.FILTER_REJECT;
          p = p.parentElement;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    const targets: Text[] = [];
    let cur: Node | null;
    while ((cur = walker.nextNode())) targets.push(cur as Text);
    for (const textNode of targets) {
      const text = textNode.textContent ?? "";
      rx.lastIndex = 0;
      if (!rx.test(text)) continue;
      rx.lastIndex = 0;
      const frag = doc.createDocumentFragment();
      let last = 0;
      let m: RegExpExecArray | null;
      while ((m = rx.exec(text))) {
        if (m.index > last) frag.appendChild(doc.createTextNode(text.slice(last, m.index)));
        const a = doc.createElement("a");
        a.className = "external-link";
        a.setAttribute("href", m[0]);
        a.setAttribute("rel", "noopener");
        a.textContent = m[0];
        frag.appendChild(a);
        last = m.index + m[0].length;
      }
      if (last < text.length) frag.appendChild(doc.createTextNode(text.slice(last)));
      textNode.parentNode?.replaceChild(frag, textNode);
    }
  }

  /** 0.284.0: multi-color highlights. Obsidian renders `==🔴text==` as
   *  `<mark>🔴text</mark>` — the color emoji is just literal text inside the
   *  mark. Here we lift it out: for each `<mark>` whose leading text is a
   *  highlight-color emoji, strip that emoji (+ one padding space) and tag the
   *  mark with `stashpad-hl-<key>` so CSS tints it. Marks without a leading
   *  color emoji are left as the plain (default) highlight. */
  private colorizeHighlights(root: HTMLElement): void {
    root.querySelectorAll("mark").forEach((mark) => {
      const first = mark.firstChild;
      if (!first || first.nodeType !== 3 /* TEXT_NODE */) return;
      const taken = takeLeadingColor(first.textContent ?? "");
      if (!taken) return;
      first.textContent = taken.rest;
      mark.classList.add(`stashpad-hl-${taken.key}`);
      mark.setAttribute("data-hl", taken.key);
    });
  }

  /** (Re)create the lazy-body IntersectionObserver for the current paint.
   *  Root is the view's scroll host; rootMargin pre-renders a screenful
   *  above/below so scrolling rarely catches a placeholder. */
  arm(): void {
    this.bodyObserver?.disconnect();
    this.lazyBodies = new WeakMap();
    // 0.295.2 (perf): a fresh paint forgets every row queued for the old one.
    this.clearQueue();
    this.bodyObserver = new IntersectionObserver((entries) => {
      // 0.295.2 (perf): the callback no longer RENDERS — it only queues. With
      // row virtualization a window update builds ~25-40 rows at once and, since
      // rootMargin (1400px) is wider than the overscan (700px), essentially all
      // of them report intersecting in ONE callback. Running each fn() there
      // kicked off dozens of MarkdownRenderer passes in a single task (the
      // scroll-stutter). Instead: collect, order by distance from the viewport
      // centre (what the user is actually looking at renders first), drain a few
      // per frame.
      const rootRect = this.host.contentEl.getBoundingClientRect();
      const centre = rootRect.top + rootRect.height / 2;
      const due: { el: HTMLElement; dist: number }[] = [];
      for (const e of entries) {
        const el = e.target as HTMLElement;
        if (!e.isIntersecting) {
          // Scrolled back out before its turn — drop it. It stays observed, so
          // it re-queues if it comes back.
          this.dequeue(el);
          continue;
        }
        if (this.queued.has(el) || !this.lazyBodies.has(el)) continue;
        const r = e.boundingClientRect;
        due.push({ el, dist: Math.abs(r.top + r.height / 2 - centre) });
      }
      if (due.length === 0) return;
      due.sort((a, b) => a.dist - b.dist);
      for (const d of due) { this.queued.add(d.el); this.renderQueue.push(d.el); }
      this.scheduleDrain();
    }, { root: this.host.contentEl, rootMargin: "1400px 0px" });
  }

  /** 0.295.2 (perf): render the next slice of queued bodies, then reschedule if
   *  any remain. rAF is throttled/paused in a hidden window, so fall back to a
   *  timeout there (an Obsidian window can be backgrounded mid-scroll and we
   *  don't want the queue to stall until it's looked at again). */
  private scheduleDrain(): void {
    if (this.drainHandle !== null || this.renderQueue.length === 0) return;
    const run = () => {
      this.drainHandle = null;
      let budget = NoteBodyRenderer.DRAIN_PER_FRAME;
      while (budget > 0 && this.renderQueue.length > 0) {
        const el = this.renderQueue.shift() as HTMLElement;
        this.queued.delete(el);
        // The row may have been removed from the DOM by virtualization while it
        // waited. Never render into a detached node — and leave its bookkeeping
        // (WeakMap entry + observation) INTACT: if the row is re-attached the
        // observer fires again and it re-queues. A detached node gets no
        // intersection callbacks, so this can't loop; if it's never re-attached
        // the whole subtree (and its WeakMap entry) is collected.
        if (!el.isConnected) continue;
        const fn = this.lazyBodies.get(el);
        if (!fn) continue;
        this.bodyObserver?.unobserve(el);
        this.lazyBodies.delete(el);
        budget--;
        fn();
      }
      this.scheduleDrain();
    };
    if (document.visibilityState === "hidden") {
      this.drainViaTimeout = true;
      this.drainHandle = window.setTimeout(run, 16);
    } else {
      this.drainViaTimeout = false;
      this.drainHandle = window.requestAnimationFrame(run);
    }
  }

  /** Remove a row from the pending render queue (it scrolled out / was dropped). */
  private dequeue(el: HTMLElement): void {
    if (!this.queued.delete(el)) return;
    const i = this.renderQueue.indexOf(el);
    if (i >= 0) this.renderQueue.splice(i, 1);
  }

  private clearQueue(): void {
    this.renderQueue = [];
    this.queued.clear();
    if (this.drainHandle !== null) {
      if (this.drainViaTimeout) window.clearTimeout(this.drainHandle);
      else cancelAnimationFrame(this.drainHandle);
      this.drainHandle = null;
    }
  }

  /** Disconnect the observer (onClose). A missed disconnect leaks observers. */
  dispose(): void {
    this.bodyObserver?.disconnect();
    this.bodyObserver = null;
    this.clearQueue();
  }

  /** True when the observer is live (armed for the current paint). */
  isArmed(): boolean {
    return !!this.bodyObserver;
  }

  hasFreshRenderCache(file: TFile): boolean {
    return isFreshEntry(this.renderCache.get(file.path), file.stat.mtime);
  }

  /** 0.180.0: the cached render entry REGARDLESS of mtime (may be stale). Used to
   *  pre-paint a row's last-known body instantly on a re-render, so a
   *  frontmatter-only write (color / task / due) doesn't flash the filename
   *  placeholder while the (usually identical) body recomputes in the background. */
  peekCache(file: TFile): RenderEntry | undefined {
    return this.renderCache.get(file.path);
  }

  /** 0.122.6 (#13): drop a file's cached render so the next render recomputes
   *  from fresh content. Wired to the modify event. The mtime-keyed cache can be
   *  poisoned: a render that runs while `cachedRead` is momentarily stale — seen
   *  on a network drive or after an external/coworker edit — stamps the NEW
   *  mtime onto OLD content, so it then serves a truncated / attachment-less body
   *  until reload. Evicting on modify forces a recompute after the render
   *  debounce (by when cachedRead is fresh), breaking that sticky-stale state. */
  evict(file: TFile): void {
    const c = this.renderCache as { evict?: (p: string) => void; delete?: (p: string) => void };
    if (c.evict) c.evict(file.path);
    else if (c.delete) c.delete(file.path);
  }

  /** 0.160.0: move a cached render entry to a NEW mtime without recomputing —
   *  used when a frontmatter-only self-write (fmSync recovery links) bumps the
   *  file's mtime but leaves the body unchanged. Without this, the mtime-keyed
   *  cache would look stale and force a re-read on a slow drive (the second
   *  create flash). No-ops if there's no entry (nothing rendered yet). */
  retagMtime(path: string, mtime: number): void {
    const c = this.renderCache.get(path);
    // 0.653.58: one without its render (withoutRender) stays due.
    if (c && c.mtime !== mtime && c.mtime !== -1) this.renderCache.set(path, { ...c, mtime });
  }

  /** 0.653.40: after `retagMtime`: drop the entry when the file's text isn't
   *  what it was made from. True when it was dropped. The read is the one
   *  Obsidian's own index makes for the same change (cachedRead). */
  async dropIfOutdated(file: TFile): Promise<boolean> {
    const c = this.renderCache.get(file.path);
    if (!c) return false;
    const mtime = file.stat.mtime;
    let now: { text: string; attachments: string[] };
    try { now = this.splitAttachments(this.host.stripFrontmatter(await this.host.app.vault.cachedRead(file))); }
    catch { return false; }
    const have = this.renderCache.get(file.path);
    if (!have || file.stat.mtime !== mtime || have.mtime !== mtime) return false; // a later write handles itself
    if (have.text.trim() === now.text.trim()) return false;
    this.evict(file);
    return true;
  }

  /** Register a deferred render for a cold row: run `fn` once the container
   *  nears the viewport. */
  defer(container: HTMLElement, fn: () => void): void {
    this.lazyBodies.set(container, fn);
    this.bodyObserver?.observe(container);
  }

  private splitAttachments(body: string): { text: string; attachments: string[] } {
    // 0.272.2: a FILE embed shows in the rail, NOT inline. `![[photo.png]]` used
    // to render its image preview in the note body (0.271.6, #3). The user found
    // that too heavy: a file embed now loses its inline preview but KEEPS its
    // text as a plain link (`[[photo.png]]`, visible), and the file goes to the
    // rail — "as though they weren't embedded." Only the leading `!` is removed.
    //
    // A NOTE embed (`![[Note]]`, `![[2026-08-18]]`, `.md`) is a transclusion, not
    // an attachment: left exactly as-is so it still renders inline. Plain file
    // links (`[[photo.png]]`) already show as text; they just also index in the
    // rail. Note LINKS stay body-only and show in the backlinks / outgoing rails.
    const attachments: string[] = [];
    const isFile = (raw: string): string | null => {
      const target = raw.trim();
      const ext = /\.([A-Za-z0-9]{1,8})$/.exec(target.split(/[?#]/)[0])?.[1]?.toLowerCase();
      return ext && ext !== "md" ? target : null;
    };
    // File embeds → de-embed to a visible link (drop the `!`) + rail. Note
    // embeds are returned untouched so they still transclude.
    const text = body.replace(/!\[\[(?=[^\]|]*[^\s\]|])([^\]|]+)(?:\|[^\]]+)?\]\]/g, (m, p1: string) => {
      const f = isFile(p1);
      if (!f) return m;               // note transclusion — keep the embed
      attachments.push(f);
      return m.slice(1);              // `![[file]]` -> `[[file]]` (link, no preview)
    });
    // Plain file links → rail (text already visible). Lookbehind skips the `[[`
    // inside any remaining `![[…]]` (there are none after the replace, but a
    // note embed's inner brackets must not be miscounted).
    for (const m of text.matchAll(/(?<!!)\[\[(?=[^\]|]*[^\s\]|])([^\]|]+)(?:\|[^\]]+)?\]\]/g)) {
      const f = isFile(m[1]); if (f) attachments.push(f);
    }
    // De-dupe: the same file embedded and linked is one rail chip.
    return { text, attachments: [...new Set(attachments)] };
  }
}
