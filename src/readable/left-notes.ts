import type StashpadPlugin from "../main";
import { readId } from "../id-service";
import { titleFromBasename } from "../slug-service";
import { encryptable } from "./encryptable";
import { isInReservedSubfolder } from "../types";
import { homeOf, leftByLock, parentLockedIn } from "./rules";
import { lockNotes, type NoteRef } from "./lock-notes";
import type { Outcome, ReadableItem, ReadableKind } from "./types";

export const openNote = (plugin: StashpadPlugin, r: NoteRef): Promise<void> => {
  (plugin.app as unknown as { setting?: { close?(): void } }).setting?.close?.();
  return plugin.openNotificationTarget({ folder: r.path.slice(0, Math.max(0, r.path.lastIndexOf("/"))), id: r.id as never });
};
/** A readable note's own name, unless it's covered. */
export const nameFor = (plugin: StashpadPlugin, f: { basename: string }, covered: boolean): string => covered ? "Hidden note" : titleFromBasename(f.basename) || "Untitled";
export async function encryptNote(plugin: StashpadPlugin, r: NoteRef): Promise<Outcome> {
  const { locked, refused, lost } = await lockNotes(plugin, [r]);
  return refused ? "" : locked ? null : lost ? "That note couldn't be found, so it wasn't encrypted." : "That note is still readable.";
}

const last = (p = ""): string => p.split("/").pop() || "the vault";

/** Notes a lock couldn't take along: kept because they changed while it ran, or in
 *  a place it doesn't look (a plain folder inside the Stashpad). */
export const leftNotes: ReadableKind = {
  id: "left-notes",
  heading: "Notes a lock left readable",
  why: "The note or the one it's under was locked, but this file stayed: it changed meanwhile, couldn't be removed, or was in another folder.",
  count: (n) => (n === 1 ? "1 note a lock left readable" : `${n} notes a lock left readable`),
  find: async (plugin, look) => {
    const out: ReadableItem[] = [];
    if (!look.holds.size) return out;
    const can = encryptable(plugin), stashpadOf = plugin.stashpadFolderOfDir();
    for (const f of plugin.app.vault.getMarkdownFiles()) {
      const fm = plugin.app.metadataCache.getFileCache(f)?.frontmatter, id = readId(fm?.id);
      const at = { path: f.path, id: id ?? "", parent: readId(fm?.parent) };
      if (!id || !leftByLock(at, look)) continue;
      const ref = { path: f.path, id }, { encrypt, note } = await can(ref), above = parentLockedIn(at, look, stashpadOf), own = f.parent?.path ?? "", here = last(stashpadOf(own) ?? own);
      const notes = !encrypt ? [note ?? ""] : [
        look.holds.has(id) ? "There's a locked copy of it as well. Encrypting it makes a second one." : "",
        above === null ? "" : `The note it's under is locked in ${isInReservedSubfolder(above) ? `the archive of “${last(homeOf(above, look.folders))}”` : `“${last(above)}”, which is another Stashpad`}. Encrypted here, this one won't be under it when it's unlocked: it comes back at the top of “${here}”. To keep it under that note, unlock that note, move this one next to it, then lock that note again.`,
      ].filter(Boolean);
      out.push({
        key: `left:${f.path}`, size: 1, where: f.parent?.path ?? "",
        ...(notes.length ? { note: notes.join(" ") } : {}),
        what: nameFor(plugin, f, plugin.isFileObscured(f)),
        open: { label: "Open", run: () => openNote(plugin, ref) },
        ...(encrypt ? { encrypt } : {}),
      });
    }
    return out;
  },
};
