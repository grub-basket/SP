/** 0.620.7 — when a secure folder locks by itself (secure folders step 4b,
 *  commit 8). Pure: no Obsidian, no clock of its own (the caller passes `now`).
 *
 *  Each device remembers, per secure folder and only in its own local storage
 *  (never synced):
 *  - lastUsedAt: the last time that folder's tab was used (a key, a click, a
 *    scroll, typing), or the folder was opened;
 *  - lockedAt: the last time it was LOCKED on purpose (the Lock button or
 *    command, the idle lock, the lock on going to the background). Quitting
 *    Obsidian is not a lock.
 *  So the idle limit counts real time, across restarts: the first quiet open
 *  after a start checks startVerdict, and a running folder is checked every
 *  30 s with idleVerdict (which also catches a computer waking from sleep).
 *
 *  What this guards against: someone picking up an unattended, unlocked
 *  device. Not someone with the device's files: they can edit local storage,
 *  and this device's keychain opens the folder anyway. */

export interface IdleRecord { lastUsedAt?: number; lockedAt?: number }
export type IdleRecords = Record<string, IdleRecord>;

/** A clock that moved back by more than this locks (it can't be trusted to
 *  say how long the folder sat unused). */
export const CLOCK_BACK_MS = 60_000;

/** Choices offered for the idle limit, in minutes (0 = never). */
export const IDLE_LOCK_CHOICES = [0, 1, 5, 15, 30, 60, 240] as const;
export const DEFAULT_IDLE_LOCK_MIN = 15;

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : undefined);

/** Whatever local storage held, as records (anything malformed dropped). */
export function cleanIdleRecords(raw: unknown): IdleRecords {
  const out: IdleRecords = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const r = v as Record<string, unknown>;
    const rec: IdleRecord = {};
    const u = num(r.lastUsedAt); if (u !== undefined) rec.lastUsedAt = u;
    const l = num(r.lockedAt); if (l !== undefined) rec.lockedAt = l;
    if (rec.lastUsedAt !== undefined || rec.lockedAt !== undefined) out[k] = rec;
  }
  return out;
}

/** A limit setting as whole minutes ≥ 0 (anything odd → the default). */
export function idleLimitMin(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : DEFAULT_IDLE_LOCK_MIN;
}

export type IdleVerdict = "keep" | "idle" | "clock-back";

/** A running folder: lock it now? */
export function idleVerdict(lastUsedAt: number | undefined, now: number, limitMin: number): IdleVerdict {
  if (lastUsedAt === undefined) return "keep";
  if (now < lastUsedAt - CLOCK_BACK_MS) return "clock-back";
  if (limitMin > 0 && now - lastUsedAt >= limitMin * 60_000) return "idle";
  return "keep";
}

export type StartVerdict = "open" | "locked" | "idle" | "clock-back";

/** The first quiet open after a start (or any quiet open): open it, or show
 *  Locked? "locked" = it was locked on purpose after it was last used. */
export function startVerdict(rec: IdleRecord | undefined, now: number, limitMin: number): StartVerdict {
  if (!rec) return "open";
  if (rec.lockedAt !== undefined && (rec.lastUsedAt === undefined || rec.lockedAt >= rec.lastUsedAt)) {
    // A lock in the future means the clock moved back: still locked.
    return "locked";
  }
  const v = idleVerdict(rec.lastUsedAt, now, limitMin);
  return v === "keep" ? "open" : v;
}
