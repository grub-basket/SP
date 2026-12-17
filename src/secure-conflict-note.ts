// 0.682.0 (RL-6): Replace key waited for a note that was still arriving and it
// did arrive: the version this device had meanwhile is kept as a note of its
// own next to it, so both can be read and compared. Pure.
import { decodeSecureNote, encodeSecureNote, type SecureKey, type SecureNoteHeader } from "./secure-note-format";
import { withBodyTags } from "./secure-tags";
import { secureTitleFromBody } from "./secure-tree";

/** `body` with its first line marked, e.g. "Shopping (conflicted copy
 *  2026-12-16)". A first line that would break (a code fence, a table, a
 *  divider, HTML, maths) gets the mark on a line of its own above it. */
export function conflictCopyBody(body: string, day: string): string {
  const mark = `(conflicted copy ${day})`;
  const lines = body.split("\n");
  const i = lines.findIndex((l) => l.trim() !== "");
  if (i < 0) return mark;
  if (/^\s*(```|~~~|\||\$\$|<|%%|!?\[\[|(?:[-*_]\s*){3,}$)/.test(lines[i])) return `${mark}\n\n${body}`;
  const cr = lines[i].endsWith("\r") ? "\r" : "";
  lines[i] = `${lines[i].replace(/\s+$/, "")} ${mark}${cr}`;
  return lines.join("\n");
}

/** The copy's note id, worked out from the version it holds: a run cut short
 *  and run again (or another device) makes the same note, not a second one. */
export async function conflictCopyId(saveId: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`stashpad-conflict-copy:${saveId}`)));
  const abc = "abcdefghijkmnpqrstuvwxyz";
  return Array.from(d.subarray(0, 12), (b) => abc[b % abc.length]).join("");
}

/** `older` as a note of its own, sealed with the current key, or null when it
 *  says the same as `arrived` (the same version, or only its dates differ).
 *  "unopened": one of the two doesn't open, so they can't be compared. */
export async function sealConflictCopy(
  older: Uint8Array, arrived: Uint8Array, noteId: string, key: SecureKey, day: string,
): Promise<{ id: string; bytes: Uint8Array } | "unopened" | null> {
  const now = await decodeSecureNote(arrived, key, { expectedNoteId: noteId });
  if (!now.ok) return "unopened";
  const was = await decodeSecureNote(older, key, { expectedNoteId: noteId });
  if (!was.ok) return "unopened";
  if (was.value.prefix.saveId === now.value.prefix.saveId) return null;
  const plain = (h: SecureNoteHeader): string => JSON.stringify({ ...h, modified: undefined });
  if (was.value.body === now.value.body && plain(was.value.header) === plain(now.value.header)) return null;
  const id = await conflictCopyId(was.value.prefix.saveId);
  const body = conflictCopyBody(was.value.body, day);
  const header = withBodyTags({ ...was.value.header, id, title: secureTitleFromBody(body) }, body);
  const current: SecureKey = { keyId: key.keyId, dek: key.dek };
  const bytes = await encodeSecureNote({ header, body, extensions: was.value.prefix.extensions }, current);
  const check = await decodeSecureNote(bytes, current, { expectedNoteId: id });
  if (!check.ok || check.value.body !== body) throw new Error("the copy didn't open back to the same note");
  return { id, bytes };
}
