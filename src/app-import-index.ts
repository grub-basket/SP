/** What earlier imports from the Stashpad desktop app left in a folder.
 *
 *  Imported notes carry the app's own id (`stashpadAppId`), section notes their
 *  section (`stashpadAppSectionRoot`) and the reference note a marker. A later
 *  import reads them back, to skip what is already here and to put new notes
 *  under the right ones. */
import type { App } from "obsidian";
import { readId } from "./id-service";
import { splitFrontmatter } from "./stash-package";
import { isReservedSubfolderName, type StashpadId } from "./types";
import { titleFromBasename } from "./slug-service";

export const APP_REFERENCE_TITLE = "Stashpad app settings & reference";

export interface AppImports {
  /** App id → the note in the list. */
  here: Map<string, StashpadId>;
  /** App ids of imported notes that are archived or in the trash only. They
   *  still count as imported, but nothing can go under them. */
  away: Set<string>;
  /** Section ("TRASH", "ORPHAN", …) → its note in the list. */
  sections: Map<string, StashpadId>;
  /** The importer's reference note is here. */
  reference: boolean;
}

type Fm = Record<string, unknown>;

const under = (folder: string): string => `${folder.replace(/\/+$/, "")}/`;

/** Properties of the notes in `folder` Obsidian hasn't indexed yet, by path: a
 *  note made a moment ago isn't in the cache. */
export async function unindexedProperties(app: App, folder: string): Promise<Map<string, Fm>> {
  const out = new Map<string, Fm>();
  for (const f of app.vault.getMarkdownFiles()) {
    if (!f.path.startsWith(under(folder)) || app.metadataCache.getFileCache(f)) continue;
    try { out.set(f.path, splitFrontmatter(await app.vault.read(f)).fm); } catch { /* unreadable: as if it weren't imported */ }
  }
  return out;
}

export function readAppImports(app: App, folder: string, unindexed: ReadonlyMap<string, Fm> = new Map()): AppImports {
  const out: AppImports = { here: new Map(), away: new Set(), sections: new Map(), reference: false };
  const prefix = under(folder);
  // Letters and digits only: a file name drops the capitals, "&" and spaces.
  const norm = (x: string): string => x.toLowerCase().replace(/[^a-z0-9]+/g, "");
  for (const f of app.vault.getMarkdownFiles()) {
    if (!f.path.startsWith(prefix)) continue;
    const fm: Fm | undefined = app.metadataCache.getFileCache(f)?.frontmatter ?? unindexed.get(f.path);
    // The title covers notes imported before the marker existed (0.226.1).
    if (fm?.stashpadAppReference === true || norm(titleFromBasename(f.basename)).startsWith(norm(APP_REFERENCE_TITLE))) out.reference = true;
    if (!fm) continue;
    const appId = readId(fm.stashpadAppId), id = readId(fm.id);
    const live = !!id && !f.path.slice(prefix.length).split("/").slice(0, -1).some(isReservedSubfolderName);
    if (appId && live && !out.here.has(appId)) out.here.set(appId, id as StashpadId);
    else if (appId && !live) out.away.add(appId);
    const section = readId(fm.stashpadAppSectionRoot);
    if (section && live && !out.sections.has(section)) out.sections.set(section, id as StashpadId);
  }
  for (const id of out.here.keys()) out.away.delete(id);
  return out;
}
