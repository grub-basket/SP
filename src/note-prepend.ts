/** Put `text` at the top of a note's body, right after its frontmatter
 *  (0.653.43, phase 2 review (m) round 14 M2). Works from the text itself, never
 *  a cached position, and keeps the file's line endings: cutting a Windows file
 *  (\r\n) one character short left `---\r` run into the new text, so the block
 *  never closed and the note lost its id, parent and every other property.
 *  Null = the frontmatter block isn't closed: don't write. */
export function prependToBody(raw: string, text: string): string | null {
  const bom = raw.startsWith("﻿") ? 1 : 0;
  let cut = 0;
  if (/^---[ \t]*\r?\n/.test(raw.slice(bom))) {
    const m = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/.exec(raw.slice(bom));
    if (!m) return null;
    cut = bom + m[0].length;
  }
  const eol = /\r\n/.test(raw) ? "\r\n" : "\n";
  let head = raw.slice(0, cut);
  if (cut && !head.endsWith("\n")) head += eol; // the closing --- was the last line
  const body = raw.slice(cut).replace(/^(?:\r?\n)+/, "");
  return `${head}${text.replace(/\r?\n/g, eol)}${eol}${eol}${body}`;
}
