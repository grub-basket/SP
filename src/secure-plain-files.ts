/** 0.672.2: what is said about plain, unencrypted files found in a secure folder.
 *  Pure, no `obsidian` import; the plugin decides which files count (main.ts). */

/** One plain file there. `name` is null when it mustn't be shown (a covered note,
 *  or anything in a converted folder, where a file's name can be a note's title). */
export interface PlainItem { path: string; name: string | null }

/** Without the ones inside another item of the list (a dropped folder's files). */
export function topMost<T extends { path: string }>(items: readonly T[]): T[] {
  const all = new Set(items.map((i) => i.path));
  return items.filter((i) => {
    for (let at = i.path.lastIndexOf("/"); at > 0; at = i.path.lastIndexOf("/", at - 1)) if (all.has(i.path.slice(0, at))) return false;
    return true;
  });
}

/** A mark of which files were told about, kept on this device: no names in it. */
export function plainMark(items: readonly { path: string }[]): string {
  let h = 0xcbf29ce484222325n;
  for (const ch of items.map((i) => i.path).sort().join("\n")) h = ((h ^ BigInt(ch.codePointAt(0) ?? 0)) * 0x100000001b3n) & 0xffffffffffffffffn;
  return `${items.length}-${h.toString(36)}`;
}

const NAMED = 3;
function listOf(items: readonly PlainItem[]): string {
  const named = items.filter((i) => i.name !== null).slice(0, NAMED).map((i) => `“${i.name}”`);
  const rest = items.length - named.length;
  if (!named.length) return items.length === 1 ? "A file" : `${items.length} files`;
  if (rest) named.push(rest === 1 ? "1 more" : `${rest} more`);
  return named.length === 1 ? named[0] : `${named.slice(0, -1).join(", ")} and ${named[named.length - 1]}`;
}

/** The message. `added`: they just arrived; else they were found at startup. */
export function plainFilesMessage(folder: string, items: readonly PlainItem[], how: { added: boolean; converted: boolean; /** "unlock": encrypted by itself once the folder is unlocked */ next: "unlock" | "ask" }): string {
  const one = items.length === 1;
  const from = how.added && how.converted ? " (from a device that hadn't caught up with its conversion?)" : "";
  const what = how.added
    ? `${listOf(items)} ${one ? "was" : "were"} added to the secure folder **${folder}**${from} as ${one ? "a plain, unencrypted file" : "plain, unencrypted files"}.`
    : `${listOf(items)} in the secure folder **${folder}** ${one ? "isn't" : "aren't"} encrypted.`;
  const it = one ? "it" : "them";
  return how.next === "unlock"
    ? `${what} Stashpad encrypts ${it} once the folder is unlocked.`
    : `${what} Encrypt ${it}, or move ${it} to another folder.`;
}
