import { OLD_BUNDLES_DIR, type GroupAdapter } from "./locked-group";

/** 0.643.0 (D, group 3): "this device is splitting this folder". Two devices
 *  running "Split into separate files" on the same folder at once each park
 *  old copies and write new indexes that reach the other by sync; the split
 *  itself now never touches the other device's files, and this claim stops
 *  the second run from starting at all:
 *
 *    <folder>/_old-bundles/split-<device>.stashclaim   (plain JSON, below)
 *
 *  A run reads the claims there. Another device's claim refreshed within the
 *  last 2 hours refuses the run (it names that device). Otherwise it writes
 *  its own, waits ~15 s for sync to bring a claim written at the same moment,
 *  reads again, and the earliest start (then the lowest device id) goes ahead;
 *  the other stops before changing anything. It refreshes its claim before
 *  each group and removes it at the end. A device that stopped mid-way (closed,
 *  crashed) leaves a claim that goes stale after 2 hours.
 *
 *  Plain bytes: a device label (this device's random Stashpad id, or its
 *  Obsidian Sync name), two times. No note, title or path. */
export const CLAIM_EXT = "stashclaim";
export const CLAIM_STALE_MS = 2 * 60 * 60 * 1000;
/** How long a run waits after writing its claim before looking again. */
export const CLAIM_WAIT_MS = 15 * 1000;

export interface SplitClaim { v: 1; device: string; name: string; startedAt: number; refreshedAt: number; }

const clean = (p: string): string => (p ?? "").replace(/^\/+|\/+$/g, "");
/** The device part of a claim file name: letters, digits, `-` and `_`. */
const safeDevice = (d: string): string => d.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64) || "device";

export function claimDir(folder: string): string { const f = clean(folder); return `${f ? `${f}/` : ""}${OLD_BUNDLES_DIR}`; }
export function claimPath(folder: string, device: string): string { return `${claimDir(folder)}/split-${safeDevice(device)}.${CLAIM_EXT}`; }

/** A claim file's text, or null when it isn't one (damaged, hand-made). */
export function parseClaim(text: string): SplitClaim | null {
  try {
    const c = JSON.parse(text) as Partial<SplitClaim>;
    if (!c || c.v !== 1 || typeof c.device !== "string" || !c.device) return null;
    if (typeof c.startedAt !== "number" || !Number.isFinite(c.startedAt)) return null;
    const refreshedAt = typeof c.refreshedAt === "number" && Number.isFinite(c.refreshedAt) ? c.refreshedAt : c.startedAt;
    return { v: 1, device: c.device, name: typeof c.name === "string" && c.name ? c.name.slice(0, 80) : c.device, startedAt: c.startedAt, refreshedAt };
  } catch { return null; }
}

export interface ClaimSeen {
  path: string;
  /** null: the file isn't a readable claim. */
  claim: SplitClaim | null;
  /** The file's last-modified time, for an unreadable claim. */
  mtime: number | null;
}

/** Is this claim (another device's) still in force? An unreadable one counts
 *  while its file is recent or its age can't be told (never guessed away). */
export function claimFresh(c: ClaimSeen, now: number): boolean {
  const t = c.claim ? Math.max(c.claim.refreshedAt, c.claim.startedAt) : c.mtime;
  return t === null || now - t < CLAIM_STALE_MS;
}

export type ClaimVerdict = { go: true } | { go: false; by: { name: string; startedAt: number | null } };

/** Who may split, from the claims of OTHER devices (`others`) and this
 *  device's own (`mine`, null before it's written). Pure.
 *  - Before writing: any fresh claim of another device refuses.
 *  - After writing and waiting: the earliest start among this device and the
 *    other devices' fresh claims goes ahead (ties: the lower device id); an
 *    unreadable fresh claim always wins (its start can't be told). */
export function claimVerdict(mine: SplitClaim | null, others: readonly ClaimSeen[], now: number): ClaimVerdict {
  const fresh = others.filter((c) => claimFresh(c, now));
  if (!fresh.length) return { go: true };
  const unreadable = fresh.find((c) => !c.claim);
  if (unreadable) return { go: false, by: { name: "another device", startedAt: null } };
  const rivals = fresh.map((c) => c.claim as SplitClaim);
  if (!mine) {
    const first = [...rivals].sort(order)[0];
    return { go: false, by: { name: first.name, startedAt: first.startedAt } };
  }
  const first = [...rivals, mine].sort(order)[0];
  return first === mine ? { go: true } : { go: false, by: { name: first.name, startedAt: first.startedAt } };
}
function order(x: SplitClaim, y: SplitClaim): number {
  return x.startedAt - y.startedAt || (x.device < y.device ? -1 : x.device > y.device ? 1 : 0);
}

/** The claims in `folder`'s `_old-bundles/`, except `device`'s own file. */
export async function readOtherClaims(a: GroupAdapter, folder: string, device: string, mtime: (path: string) => Promise<number | null>): Promise<ClaimSeen[]> {
  const dir = claimDir(folder);
  if (!(await a.exists(dir))) return [];
  let files: string[] = [];
  try { files = (await a.list(dir)).files; } catch { return []; }
  const mine = claimPath(folder, device);
  const out: ClaimSeen[] = [];
  for (const p of files) {
    if (!p.endsWith(`.${CLAIM_EXT}`) || p === mine) continue;
    let claim: SplitClaim | null = null;
    try { claim = parseClaim(new TextDecoder().decode(await a.readBinary(p))); } catch { claim = null; }
    if (claim && claim.device === device) continue; // this device's, under a renamed file
    out.push({ path: p, claim, mtime: await mtime(p) });
  }
  return out;
}

/** Write (or refresh) this device's claim. */
export async function writeClaim(a: GroupAdapter, folder: string, claim: SplitClaim): Promise<void> {
  const dir = claimDir(folder);
  if (!(await a.exists(dir))) await a.mkdir(dir);
  await a.writeBinary(claimPath(folder, claim.device), new TextEncoder().encode(JSON.stringify(claim)).buffer as ArrayBuffer);
}

/** Remove this device's claim (and `_old-bundles` if that leaves it empty). */
export async function removeClaim(a: GroupAdapter, folder: string, device: string): Promise<void> {
  const p = claimPath(folder, device);
  try { if (await a.exists(p)) await a.remove(p); } catch { /* it goes stale on its own */ }
  try {
    const l = await a.list(claimDir(folder));
    if (!l.files.length && !l.folders.length) await a.rmdir(claimDir(folder), false);
  } catch { /* not there, or not empty */ }
}

/** "started at 14:05" / "started Dec 4, 14:05" (older than today). */
export function claimWhen(startedAt: number | null, now: number): string {
  if (startedAt === null) return "";
  const d = new Date(startedAt);
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  const sameDay = new Date(now).toDateString() === d.toDateString();
  return sameDay ? `at ${hm}` : `on ${d.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${hm}`;
}
