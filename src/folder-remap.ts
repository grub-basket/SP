/** A per-folder map after a folder was renamed. 0.653.55: when the new path
 *  already has an entry (left by a folder deleted earlier), the renamed folder's
 *  own one wins, whichever comes first; the leftover used to replace it. */
export function remapKeys<T>(rec: Record<string, T>, remap: (path: string) => string): Record<string, T> {
  const out: Record<string, T> = {}, moved = new Set<string>();
  for (const [k, v] of Object.entries(rec)) {
    const n = remap(k);
    if (n === k && moved.has(n)) continue;
    if (n !== k) moved.add(n);
    out[n] = v;
  }
  return out;
}

/** 0.669.1: where a secure marker at `path` goes when the folder `from` becomes
 *  `to`, or null. A marker can be spelled in another case than the folder (made
 *  on another device), and holds it all the same (secureFolderOf ignores case),
 *  so it moves too, unless a folder spelled like the marker exists (`exists`:
 *  a disk that tells case apart has both). */
export function movedMarkerPath(path: string, from: string, to: string, exists: (path: string) => boolean): string | null {
  const head = path.slice(0, from.length), rest = path.slice(from.length);
  if (rest && !rest.startsWith("/")) return null;
  if (head !== from && (head.toLowerCase() !== from.toLowerCase() || exists(path))) return null;
  return to + rest;
}
