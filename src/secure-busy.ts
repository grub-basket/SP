// 0.639.0 (blind review round 62): which secure folders have a window or a
// key change in progress, shared by the two modules that run them, so each
// can refuse while the other is busy on the same folder. Kept in a module of
// its own so neither has to import the other.
//
// - ownPasswordBusy: a set-password window open (or about to be), or "Make a
//   recovery key…" running (secure-own-password.ts).
// - replaceKeyBusy: a Replace key (or Continue, or Remove the old copy)
//   window open or running (secure-replace-key.ts).
//
// Why both ways: Make rolls a failed write back by putting the folder's old
// `-rk` keychain entry back; a Replace key landing in between retires that
// old key's entries on purpose (auto-unlock's sweep tries every saved value),
// and the rollback would bring the replaced key's secret back.

/** Folder paths held by a window or an operation. 0.669.1: a hold follows its
 *  folder through a rename, so it's released by what `hold` returned (any
 *  number of times), never by path. */
export class FolderHolds {
  private held = new Set<{ path: string }>();
  has(path: string): boolean { return [...this.held].some((h) => h.path === path); }
  hold(path: string): () => void {
    const h = { path };
    this.held.add(h);
    return () => { this.held.delete(h); };
  }
  renamed(from: string, to: string): void {
    for (const h of this.held) if (h.path === from || h.path.startsWith(`${from}/`)) h.path = to + h.path.slice(from.length);
  }
}

export const ownPasswordBusy = new FolderHolds();
export const replaceKeyBusy = new FolderHolds();
