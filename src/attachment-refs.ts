/** How a note's text names its files: the one list the row's rail and the
 *  preview both use (0.678.0; each had its own, so a file shown under the note
 *  could be missing from its preview). Pure: no Obsidian, no vault. */

import { charBefore, matchesUnless } from "./regex-guard";
/** 0.653.39 (review (n) r11 M1): the file part of an embed's target, and what
 *  follows it. `![[doc.pdf#page=2]]` names doc.pdf, and `![[x.png\|100]]` (how a
 *  table writes a size) names x.png; looked up whole, neither resolved, so the
 *  file was left out of the bundle. `path` is always a prefix of `ref`. */
export function attachmentRefParts(ref: string): { path: string; rest: string } {
  const hash = ref.indexOf("#");
  let end = hash < 0 ? ref.length : hash;
  if (hash < 0 && ref.endsWith("\\")) end--;
  return { path: ref.slice(0, end), rest: ref.slice(end) };
}

/** 0.695.2 (T3171): a note's `attachments` property as a list. One written as
 *  plain text (`attachments: photo.png`) is a list of one; importing such a note
 *  dropped it. Anything that isn't text or a list is none. */
export function attachmentList(v: unknown): unknown[] {
  if (Array.isArray(v)) return v;
  return typeof v === "string" && v.trim() ? [v.trim()] : [];
}

/** A note's text as its row shows it, and the files it names. */
export function splitAttachments(body: string): { text: string; attachments: string[] } {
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
  // Plain file links → rail (text already visible). The check before skips the `[[`
  // inside any remaining `![[…]]` (there are none after the replace, but a
  // note embed's inner brackets must not be miscounted).
  for (const m of matchesUnless(text, /\[\[(?=[^\]|]*[^\s\]|])([^\]|]+)(?:\|[^\]]+)?\]\]/g, (l) => charBefore(l) === "!")) {
    const f = isFile(m[1]); if (f) attachments.push(f);
  }
  // De-dupe: the same file embedded and linked is one rail chip.
  return { text, attachments: [...new Set(attachments)] };
}

/** The page a PDF link names (`doc.pdf#page=2`), or null. */
export function pageOfRef(rest: string): number | null {
  const n = Number(/^#(?:.*&)?page=(\d{1,6})(?:&|$)/.exec(rest)?.[1] ?? 0);
  return n > 0 ? n : null;
}

/** Which of `items` a click on `ref` means: the one written the same way, else
 *  the first one showing the same file (the attachments grid names a file by its
 *  path, the note's text may say `doc.pdf#page=2`). -1 when none does. */
export function indexOfRef(items: readonly { link: string; file: { path: string } | null }[], ref: string, filePath: string | null): number {
  const same = items.findIndex((it) => it.link === ref);
  return same >= 0 || !filePath ? same : items.findIndex((it) => it.file?.path === filePath);
}
