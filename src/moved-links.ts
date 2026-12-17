/** 0.653.37 (phase 2 review (n) round 10 M3): re-point a dropped folder's links
 *  at its own files after those files were merged into the destination.
 *
 *  A dropped Stashpad folder's `_attachments/` (and archive, trash, …) is merged
 *  into the destination's. Its notes still name the old place
 *  (`![[Old/_attachments/x.png]]`, or the archived copy of it), where nothing is
 *  any more. Obsidian's own link update can't be relied on: it can be off, needs
 *  the notes indexed, and only touches the archived originals, not the notes
 *  written from them.
 *
 *  `moved`: "<reserved folder>/<path inside it>" → the file's new vault path.
 *  Pure: no vault access (unit-tested). */
export type MovedFiles = ReadonlyMap<string, string>;

/** The new path of `path`, or null when it needn't change: the file is still
 *  there (`exists`), or it isn't one that moved. */
export function movedPathOf(path: string, moved: MovedFiles, exists: (p: string) => boolean): string | null {
  const clean = path.trim().replace(/^\.?\//, "");
  if (!clean.includes("/") || exists(clean)) return null;
  const segs = clean.split("/");
  for (let i = 0; i < segs.length - 1; i++) {
    const to = moved.get(segs.slice(i).join("/"));
    if (to) return to === clean ? null : to;
  }
  return null;
}

/** A path as the target of a `[text](path)` link. encodeURI alone leaves `#` and
 *  `?`, which cut the name short, and brackets, which can end the link. */
export function mdLinkPath(path: string): string {
  return encodeURI(path).replace(/[()#?]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/** Every `[[link]]`, `![[embed]]` and `[text](path)` in `text`, re-pointed. */
export function remapMovedLinks(text: string, moved: MovedFiles, exists: (p: string) => boolean): string {
  if (!moved.size) return text;
  return text
    .replace(/\[\[([^[\]|#\n]+)/g, (m, p: string) => {
      const bar = p.endsWith("\\") ? "\\" : ""; // `[[a/x.png\|100]]` in a table
      const to = movedPathOf(bar ? p.slice(0, -1) : p, moved, exists);
      return to ? `[[${to}${bar}` : m;
    })
    .replace(/\]\((<[^<>\n]+>|[^()\s<>]+)(?=[)\s])/g, (m, raw: string) => {
      const angled = raw.startsWith("<");
      const inner = angled ? raw.slice(1, -1) : raw;
      if (/^[a-z][a-z0-9+.-]*:/i.test(inner)) return m; // a web or app address
      const hash = inner.indexOf("#");
      const p = hash >= 0 ? inner.slice(0, hash) : inner, sub = hash >= 0 ? inner.slice(hash) : "";
      let plain = p;
      if (!angled) { try { plain = decodeURIComponent(p); } catch { /* as written */ } }
      const to = movedPathOf(plain, moved, exists);
      if (!to) return m;
      return angled ? `](<${to}${sub}>` : `](${mdLinkPath(to)}${sub}`;
    });
}
