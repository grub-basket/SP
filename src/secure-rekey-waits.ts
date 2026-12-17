// 0.682.0 (RL-6): Replace key waits one round before it repairs a damaged file
// from this device's older copy. An empty or half-written file can be a crash
// here or another device's newer version still syncing in, and the bytes can't
// say which: only a file that is still exactly the same at a later "Continue"
// has stopped arriving. Pure: the record is the caller's to save (main.ts, in
// this device's local storage). Files are known by a hash of their path inside
// the folder, so the record names nothing.

/** `print`: hash of the bytes first found. `at`: when. `older`: where the older
 *  copy was kept, inside the folder (an `_old-key/` path). */
export interface RekeyWait { print: string; at: number; older: string }

/** Two presses in a row aren't a round: a slow download looks unchanged for a
 *  few seconds. */
export const REKEY_WAIT_MS = 60_000;
const MAX_WAITS = 500;
const NOT_THERE = "not there";

async function hash(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as unknown as BufferSource));
  return Array.from(d.subarray(0, 16), (b) => b.toString(16).padStart(2, "0")).join("");
}
const idOf = (rel: string): Promise<string> => hash(new TextEncoder().encode(rel));

export class RekeyWaits {
  private m = new Map<string, RekeyWait>();
  /** Called whenever a wait was recorded, so it can be saved at once. */
  onWait: (() => void) | null = null;
  constructor(saved?: unknown, private now: () => number = () => Date.now()) {
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return;
    for (const [k, v] of Object.entries(saved as Record<string, Partial<RekeyWait> | null>)) {
      if (this.m.size >= MAX_WAITS) break;
      if (v && typeof v.print === "string" && typeof v.at === "number" && typeof v.older === "string") this.m.set(k, { print: v.print, at: v.at, older: v.older });
    }
  }
  /** Has `rel` held exactly `bytes` since an earlier round? */
  async unchanged(rel: string, bytes: Uint8Array): Promise<boolean> {
    const w = this.m.get(await idOf(rel));
    // A clock set back since counts as "just now": it waits again.
    return !!w && w.print === await hash(bytes) && this.now() - w.at >= REKEY_WAIT_MS;
  }
  /** Start waiting for `rel` (or go on, when its bytes are still the same). */
  async wait(rel: string, bytes: Uint8Array, older: string): Promise<void> {
    const id = await idOf(rel), print = await hash(bytes), w = this.m.get(id);
    const at = w && w.print === print && w.at <= this.now() ? w.at : this.now();
    if (!w && this.m.size >= MAX_WAITS) return;
    this.m.set(id, { print, at, older });
    this.onWait?.();
  }
  /** Where the older copy of a file that was waited for is, or null. */
  async olderOf(rel: string): Promise<string | null> { return this.m.get(await idOf(rel))?.older ?? null; }
  /** A whole run went by and only the files `there` exist (inside the folder):
   *  how many files waited for aren't there, and are kept for another round.
   *  Those missing for a round already are dropped from the record. */
  async absent(there: readonly string[]): Promise<number> {
    const ids = new Set(await Promise.all(there.filter(Boolean).map(idOf)));
    let waiting = 0;
    for (const [id, w] of this.m) {
      if (ids.has(id)) continue;
      if (w.print === NOT_THERE && this.now() - w.at >= REKEY_WAIT_MS) { this.m.delete(id); continue; }
      if (w.print !== NOT_THERE || w.at > this.now()) this.m.set(id, { ...w, print: NOT_THERE, at: this.now() });
      waiting++;
    }
    return waiting;
  }
  async done(rel: string): Promise<void> { this.m.delete(await idOf(rel)); }
  /** What to save; null when nothing is waiting. */
  record(): Record<string, RekeyWait> | null { return this.m.size ? Object.fromEntries(this.m) : null; }
}
