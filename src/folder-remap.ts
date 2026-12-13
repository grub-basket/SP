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
