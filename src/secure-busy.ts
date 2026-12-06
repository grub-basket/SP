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

export const ownPasswordBusy = new Set<string>();
export const replaceKeyBusy = new Set<string>();
