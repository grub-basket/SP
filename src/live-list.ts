/* 0.693.3 (T3195): a list on a settings page may have changed on another device
 * since it was drawn, so a click is applied to the list as it is NOW, and the old
 * one isn't written back. `shown` is the list as drawn, `i` a row in it. Ids may
 * repeat (dividers): a row is its id and which one of those it is. Pure. */

/** Where the row is now, or -1 when it's gone. */
export function placeOf(now: readonly string[], shown: readonly string[], i: number): number {
  let nth = shown.slice(0, i).filter((x) => x === shown[i]).length;
  return now.findIndex((x) => x === shown[i] && nth-- === 0);
}
/** Row `from` moved to where row `to` is. */
export function movedRow(now: readonly string[], shown: readonly string[], from: number, to: number): string[] {
  const out = [...now], a = placeOf(now, shown, from), b = placeOf(now, shown, to);
  if (a >= 0 && b >= 0) out.splice(b, 0, ...out.splice(a, 1));
  return out;
}
export function withoutRow(now: readonly string[], shown: readonly string[], i: number): string[] {
  const a = placeOf(now, shown, i);
  return now.filter((_, j) => j !== a);
}
/** Added at the end, once. */
export const withRow = (now: readonly string[], id: string): string[] => (now.includes(id) ? [...now] : [...now, id]);

export const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** A list typed as text: it showed `was`, the person made it `typed`, and the
 *  setting is `now`. What they added and removed, applied to `now`. Their order,
 *  when they changed it. */
export function editedList(now: readonly string[], was: readonly string[], typed: readonly string[]): string[] {
  if (sameList(now, was)) return [...typed];
  const kept = now.filter((x) => typed.includes(x) || !was.includes(x));
  const added = typed.filter((x) => !was.includes(x) && !now.includes(x));
  const moved = !sameList(was.filter((x) => typed.includes(x)), typed.filter((x) => was.includes(x)));
  if (!moved) return [...kept, ...added];
  const first = typed.filter((x) => kept.includes(x) || added.includes(x));
  return [...first, ...kept.filter((x) => !first.includes(x))];
}
