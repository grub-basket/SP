import { FenceTracker } from "./md-text";

/** `||text||`: hidden until tapped. On screen only. */
export interface SpoilerPart { text: string; hidden: boolean }

/** A drawn piece of text (its code is in elements of its own). */
export const spoilerParts = (text: string): SpoilerPart[] =>
  text.split(/\|\|([^|]+)\|\|/g).map((t, i) => ({ text: t, hidden: i % 2 === 1 })).filter((p) => p.text);

/** A note's own text, as compact rows show it: line by line, as when it's drawn,
 *  and what's in code stays as it is. */
export function rawSpoilerParts(text: string): SpoilerPart[] {
  const out: SpoilerPart[] = [], fences = new FenceTracker();
  const add = (p: SpoilerPart): void => {
    const last = out[out.length - 1];
    if (last && !last.hidden && !p.hidden) last.text += p.text; else out.push(p);
  };
  text.split("\n").forEach((line, i) => {
    if (i) add({ text: "\n", hidden: false });
    if (fences.next(line)) { if (line) add({ text: line, hidden: false }); return; }
    let at = 0;
    for (const m of line.matchAll(/(`+)(?!`).*?[^`]\1(?!`)/g)) {
      spoilerParts(line.slice(at, m.index)).forEach(add);
      add({ text: m[0], hidden: false });
      at = m.index + m[0].length;
    }
    spoilerParts(line.slice(at)).forEach(add);
  });
  return out;
}

function partsEl(doc: Document, parts: SpoilerPart[]): DocumentFragment {
  const frag = doc.createDocumentFragment();
  for (const p of parts) {
    if (!p.hidden) { frag.appendChild(doc.createTextNode(p.text)); continue; }
    const span = frag.createSpan({ cls: "stashpad-spoiler", text: p.text });
    span.setAttr("role", "button");
    span.setAttr("tabindex", "0");
    span.setAttr("aria-label", "Hidden text. Activate to show it.");
    span.title = "Tap to reveal (visual only)";
  }
  return frag;
}

/** 0.237.0: turn `||text||` in a drawn body into a blurred span you tap to reveal.
 *
 *  Applied to the RENDERED DOM rather than the markdown source, walking text
 *  nodes only. That is deliberate: rewriting the source string before
 *  Markdown rendering would let the delimiters land inside a code fence or a
 *  link target, and building the span from an HTML string would trip the
 *  no-raw-HTML security invariant. Walking text nodes cannot touch code, and
 *  creates real elements.
 *
 *  Skips code/pre, so `||` inside a code block stays literal. */
export function applySpoilers(root: HTMLElement): void {
  const doc = root.ownerDocument, walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT), targets: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = n as Text;
    if (!t.nodeValue || !/\|\|[^|]/.test(t.nodeValue) || t.parentElement?.closest("code, pre, .stashpad-spoiler")) continue;
    targets.push(t);
  }
  for (const t of targets) {
    const parts = spoilerParts(t.nodeValue ?? "");
    if (parts.some((p) => p.hidden)) t.replaceWith(partsEl(doc, parts));
  }
}

/** Show a note's own text, not drawn as Markdown, with its spoilers hidden. */
export function setRawText(el: HTMLElement, text: string, spoilers: boolean): void {
  if (spoilers && text.includes("||")) { el.empty(); el.appendChild(partsEl(el.ownerDocument, rawSpoilerParts(text))); }
  else el.textContent = text;
}
