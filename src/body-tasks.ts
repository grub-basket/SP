// 0.653.58 (review (r) round 1, M4): which line of a note a ticked checkbox is.
//
// The click only says "the Nth checkbox drawn". Counting lines that merely look
// like `- [ ]` missed tasks in callouts and ones with a custom mark (`[/]`), so a
// tick landed on another task's line.

const TASK = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)(.)(\](?=\s|$).*)$/u;
const FENCE = /^\s*(?:>\s*)*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})(.*)$/;

/** Line numbers of the tasks in `body`, top to bottom. */
function taskLines(lines: readonly string[]): number[] {
  const out: number[] = [];
  let fence = "";
  for (let i = 0; i < lines.length; i++) {
    const f = FENCE.exec(lines[i]);
    if (f) {
      if (!fence) { if (f[1][0] === "~" || !f[2].includes("`")) { fence = f[1]; continue; } }
      else if (f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim()) { fence = ""; continue; }
    }
    if (!fence && TASK.test(lines[i])) out.push(i);
  }
  return out;
}

/** Tick or untick the `ordinal`th of the `drawn` checkboxes the note shows.
 *  Null when the text and what's drawn don't agree on how many there are: then
 *  it isn't known which line was meant, and nothing may be written. */
export function toggleTask(lines: readonly string[], ordinal: number, drawn: number): { index: number; line: string; checked: boolean } | null {
  let at = taskLines(lines);
  // A task without any text isn't always drawn as one.
  if (at.length !== drawn) at = at.filter((i) => TASK.exec(lines[i])?.[3].slice(1).trim());
  if (at.length !== drawn || !(ordinal in at)) return null;
  const index = at[ordinal], m = TASK.exec(lines[index]);
  if (!m) return null;
  const checked = m[2] === " ";
  return { index, line: `${m[1]}${checked ? "x" : " "}${m[3]}`, checked };
}

/** The same in a whole note body: only that one line changes, so line endings
 *  (Windows ones too) and everything else stay as they are. `was` and `now` are
 *  the line without its line ending. */
export function toggleTaskInBody(body: string, ordinal: number, drawn: number): { body: string; index: number; was: string; now: string; checked: boolean } | null {
  const raw = body.split("\n"), lines = raw.map((l) => l.replace(/\r$/, ""));
  const hit = toggleTask(lines, ordinal, drawn);
  if (!hit) return null;
  const was = lines[hit.index];
  raw[hit.index] = hit.line + raw[hit.index].slice(was.length);
  return { body: raw.join("\n"), index: hit.index, was, now: hit.line, checked: hit.checked };
}
