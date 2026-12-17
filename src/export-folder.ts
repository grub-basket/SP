import type { App } from "obsidian";

/** Where exports land: the "Stash export subfolder" setting, inside a Stashpad
 *  folder. Every export asks here, so they agree on the folder, and none of them
 *  can leave the Stashpad folder or write over another export. */

/** 0.666.0 (TODO L107, L171): the setting as a path below a Stashpad folder. `.`,
 *  `..` and segments with a `\` or `:` are dropped, so `../x` stays inside.
 *  "_exports" when nothing is left. */
export function exportSubpath(setting: string | undefined): string {
  return (setting ?? "").split("/").map((s) => s.trim()).filter((s) => s && s !== "." && s !== ".." && !/[\\:]/.test(s)).join("/") || "_exports";
}

/** 0.584.1: the export folder is a setting ("_exports" by default), and a renamed
 *  one must stay reserved too — otherwise a loose-folder sweep imports export
 *  files (HTML exports, OKF, the mobile PDF hand-off note) as notes. Returns the
 *  configured subfolder's FIRST segment. */
export function exportSubfolderName(setting: string | undefined): string {
  return exportSubpath(setting).split("/")[0];
}

/** 0.660.1: is this file one Stashpad exported? Those are the user's backups.
 *  `_exports` counts anywhere; the folder from the settings only directly inside
 *  a Stashpad folder, since a Stashpad can itself be called "Backups" (0.660.3).
 *  Ignores case: the disk may, and an existing folder keeps its own spelling. */
export function isInExportFolder(path: string, setting: string | undefined, stashpads: readonly string[]): boolean {
  const p = path.toLowerCase();
  if (p.split("/").slice(0, -1).includes("_exports")) return true;
  const name = exportSubfolderName(setting).toLowerCase();
  return stashpads.some((f) => p.startsWith(`${f.replace(/\/+$/, "").toLowerCase()}/${name}/`));
}

/** Names given out this session: two exports started in one second both find the
 *  name free, since neither has written yet. */
const given = new Set<string>();

/** 0.666.0 (TODO L107, L189): make the export folder and pick a name in it that
 *  nothing has yet: `stem`, else `stem-2`, … `endings` are what will be added to
 *  it (".html", "_assets"). Two exports in one second failed, or shared one
 *  `_assets` folder, the second's pictures over the first's. */
export async function exportTarget(app: App, stashpadFolder: string, setting: string | undefined, stem: string, endings: readonly string[]): Promise<{ folder: string; base: string }> {
  const a = app.vault.adapter;
  let folder = stashpadFolder.replace(/\/+$/, "");
  for (const seg of exportSubpath(setting).split("/")) {
    folder += `/${seg}`;
    if (!(await a.exists(folder))) await a.mkdir(folder);
  }
  for (let n = 1; ; n++) {
    const base = n === 1 ? stem : `${stem}-${n}`;
    const key = `${folder}/${base}`.toLowerCase();
    if (given.has(key)) continue;
    given.add(key); // before the checks: they wait
    if (!(await Promise.all(endings.map((e) => a.exists(`${folder}/${base}${e}`)))).includes(true)) return { folder, base };
  }
}
