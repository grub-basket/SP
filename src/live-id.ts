import { parseYaml, stringifyYaml, type App, type TFile } from "obsidian";
import { collectMarkdown, isDirectlyInFolder } from "./tree-index";
import { readId, sameId } from "./id-service";
import { splitFrontmatter } from "./stash-package";
import { patchFrontmatter } from "./frontmatter-patch";
import { ROOT_ID } from "./types";

/** 0.659.2: the live note in `dir` that already has `id`, other than `except`,
 *  or null. Anything that puts an OLD id back on a note (a repair, a restore)
 *  asks this first: two live notes with one id means one of them is hidden and
 *  edits can land on the wrong file. Ids are per folder, so it looks where the
 *  folder's tree looks (plain subfolders yes, archive/ and trash/ no). A note
 *  the metadata cache hasn't parsed yet is read from disk. */
export async function liveIdHolder(app: App, dir: string, id: string, except?: TFile): Promise<TFile | null> {
  const unparsed: TFile[] = [];
  for (const f of collectMarkdown(app, dir)) {
    if (f === except) continue;
    // A Home is per folder: a nested Stashpad's isn't this one's.
    if (id === ROOT_ID && !isDirectlyInFolder(f.path, dir)) continue;
    const cache = app.metadataCache.getFileCache(f);
    if (!cache) { unparsed.push(f); continue; }
    if (sameId(readId(cache.frontmatter?.id)?.trim(), id)) return f;
  }
  for (const f of unparsed) {
    try { if (sameId(readId(splitFrontmatter(await app.vault.read(f)).fm.id)?.trim(), id)) return f; }
    catch { /* gone or unreadable: not a live holder */ }
  }
  return null;
}

/** 0.659.4: what a note coming back into `dir` (from the trash or the archive)
 *  has to become so it doesn't share an id with a live note there: its text and
 *  file name with `freshId` in place of the taken one. Null when its id is free
 *  (or it has none): it comes back as it was. Throws when the id is taken but
 *  can't be changed safely. The live note keeps the id, and with it the replies. */
export async function asNewNoteIfTaken(
  app: App, dir: string, text: string, basename: string, freshId: () => string,
): Promise<{ text: string; basename: string } | null> {
  const { fm } = splitFrontmatter(text);
  const id = readId(fm.id)?.trim();
  if (!id || !(await liveIdHolder(app, dir, id))) return null;
  const fresh = freshId();
  const set: Record<string, unknown> = { id: fresh };
  if (id === ROOT_ID) set.parent = ROOT_ID;   // an old Home comes back as an ordinary note
  const next = patchFrontmatter(text, set, { parse: parseYaml, stringify: stringifyYaml });
  if (next === null) throw new Error("another note here already has its id, and its properties couldn't be read to give it a new one");
  return { text: next, basename: basename.endsWith(`-${id}`) ? `${basename.slice(0, -id.length)}${fresh}` : basename };
}
