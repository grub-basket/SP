/** 0.620.1 — one question every plain-file writer asks first: "is this path
 *  inside a secure folder?" (secure folders step 4b, commit 2).
 *
 *  Until step 4b, a secure folder's tab showed only the hold panel, so the
 *  plain-file writers below never ran for it. 4b opens the folder (its list,
 *  its composer), and every one of them would then write note text, titles or
 *  ids into plain files or synced settings: the order and sort sidecars, the
 *  recovery snapshot, note history, the render cache, the recovery links in
 *  the Home note, author pages, composer drafts and the last-sent text. Each
 *  of those calls `inSecureFolder(path)` and writes nothing when it says yes.
 *
 *  The predicate is the plugin's hold (`secureFolderOf`: the synced marker,
 *  the Home note's mark, or encrypted notes present). It is installed at load
 *  and removed at unload. Without one installed, nothing is refused (unit
 *  tests and the first moments of load); a predicate that throws refuses, the
 *  held direction. Pure, no `obsidian` import. */
let guard: ((path: string) => boolean) | null = null;

/** Install (or remove, with null) the hold predicate. */
export function setSecureWriteGuard(fn: ((path: string) => boolean) | null): void {
  guard = fn;
}

/** True when `path` (a folder, or a file in one) is in a secure folder, so
 *  nothing plain may be written for it. */
export function inSecureFolder(path: string | null | undefined): boolean {
  if (!path || !guard) return false;
  try { return guard(path); } catch { return true; }
}
