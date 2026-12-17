import { Notice, TFile, type App, type TAbstractFile } from "obsidian";

/** 0.610.0 — the ONE way Stashpad deletes a vault file. Use this instead of
 *  calling `app.fileManager.trashFile` directly; `scripts/check-trash-file.mjs`
 *  (part of `pnpm run build`) fails the build on a direct call.
 *
 *  Why: up to Obsidian 1.15.0, when the user's "Deleted files" setting was the
 *  system trash and the OS refused the file (some network shares, external or
 *  unusual volumes), Obsidian quietly moved it into the vault's `.trash` folder
 *  instead. From 1.15.1 it does not: `trashFile` resolves to `false` and the
 *  file STAYS where it is. Every Stashpad caller was written assuming the file
 *  is gone afterwards — a delete would leave the note on disk (so it comes back
 *  on the next index), and a cross-folder move would leave a second copy with
 *  the same id behind.
 *
 *  So on `false` this does what Obsidian did before 1.15.1: move the file into
 *  the vault's `.trash`. Nothing is destroyed — the file stays recoverable from
 *  there — and the user is told once per session that it happened.
 *
 *  The installed typings (1.14.4) still declare `Promise<void>`, so the result
 *  is read as `unknown`; on older Obsidian it is `undefined` and nothing
 *  changes. Errors from `trashFile` itself still propagate to the caller, as
 *  before. */
export async function trashVaultFile(app: App, file: TAbstractFile): Promise<void> {
  // trash-file: ok — the sanctioned call.
  const result: unknown = await app.fileManager.trashFile(file);
  if (result !== false) return;
  // Gone anyway (another delete raced us, or Obsidian removed it after all).
  if (app.vault.getAbstractFileByPath(file.path) !== file) return;
  // Deliberately Vault.trash (the store lint's prefer-file-manager-trash-file
  // warns here): FileManager.trashFile is the call that just refused.
  await app.vault.trash(file, false);
  if (!toldFallback) {
    toldFallback = true;
    new Notice(
      "Couldn't move a file to the system trash, so it went to this vault's .trash folder instead. You can restore it from there.",
      10000,
    );
  }
}

let toldFallback = false;

/** 0.625.0: where Obsidian sends a deleted file, from its "Deleted files"
 *  setting: the system trash, the vault's `.trash` folder, or nowhere (deleted
 *  for good). Obsidian's own config, which has no public getter: read
 *  defensively, and "system" (Obsidian's default) when it can't be read. */
export function deletedFilesGoTo(app: App): "system" | "local" | "none" {
  try {
    const v = (app.vault as unknown as { getConfig?: (k: string) => unknown }).getConfig?.("trashOption");
    return v === "local" || v === "none" ? v : "system";
  } catch {
    return "system";
  }
}

/** 0.625.0: delete a file Obsidian doesn't index (a hidden `.bak` next to a
 *  secure note, or a file not in its index yet) the way trashVaultFile does
 *  for an indexed one: wherever the "Deleted files" setting says, the system
 *  trash falling back to the vault's `.trash`. There is no TFile to hand to
 *  `fileManager.trashFile`, so this goes through the adapter. A file that
 *  isn't there is fine. */
export async function trashHiddenFile(app: App, path: string): Promise<void> {
  const a = app.vault.adapter;
  if (!(await a.exists(path))) return;
  const where = deletedFilesGoTo(app);
  if (where === "none") { await a.remove(path); return; }
  if (where === "system" && await a.trashSystem(path)) return;
  await a.trashLocal(path);
}

/** 0.644.0 (moved here from secure-convert-run's `trashOwn`, unchanged for
 *  files): take a file or folder away into the trash, as Obsidian's "Deleted
 *  files" setting says (the system trash, the vault's `.trash`, or for good
 *  when that's what the person chose), never deleted outright otherwise. An
 *  indexed file goes through trashVaultFile; anything else (a folder, a file
 *  Obsidian doesn't index) through the adapter. A folder goes WHOLE. Returns
 *  whether it's gone (nothing there counts as gone); never throws. */
export async function trashPath(app: App, p: string): Promise<boolean> {
  const a = app.vault.adapter;
  try {
    if (!(await a.exists(p))) return true;
    const tf = app.vault.getAbstractFileByPath(p);
    if (tf instanceof TFile) await trashVaultFile(app, tf);
    else {
      const where = deletedFilesGoTo(app);
      if (where === "none") {
        const st = await a.stat(p);
        if (st?.type === "folder") await a.rmdir(p, true); else await a.remove(p);
      }
      else if (!(where === "system" && await a.trashSystem(p))) await a.trashLocal(p);
    }
    return !(await a.exists(p));
  } catch { return false; }
}

/** Phase 2 (l) round 2, 0.653.1: the paths in `targets` that a note outside
 *  `excludingNotes` still links to (`resolvedLinks`: source note → target file
 *  → count). An attachment one of them uses must not go to the trash with the
 *  notes being removed. */
export function linkedFromOutside(
  resolved: Record<string, Record<string, number> | undefined>,
  targets: Iterable<string>,
  excludingNotes: Pick<ReadonlySet<string>, "has">,
): Set<string> {
  const want = new Set(targets);
  const out = new Set<string>();
  if (!want.size) return out;
  for (const [src, links] of Object.entries(resolved)) {
    if (excludingNotes.has(src) || !links) continue;
    for (const t of Object.keys(links)) if (want.has(t)) out.add(t);
  }
  return out;
}
