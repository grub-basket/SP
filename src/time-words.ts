/* Times and durations as typed, and in words. Pure. (0.688.0: moved out of modals.ts.) */

/** 0.547.0: parse a time of day typed in settings ("9am", "3:30 pm", "17:00",
 *  "9") into "HH:mm" (24h). Null when it isn't a real time. */
export function parseTimeOfDay(raw: string): string | null {
  const m = /^\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm|a|p)?\s*$/i.exec(raw);
  if (!m) return null;
  let h = parseInt(m[1], 10);
  const mi = m[2] ? parseInt(m[2], 10) : 0;
  const ap = m[3]?.toLowerCase()[0];
  if (mi > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap === "a" && h === 12) h = 0;
    else if (ap === "p" && h !== 12) h += 12;
  } else if (h > 23) return null;
  return `${String(h).padStart(2, "0")}:${String(mi).padStart(2, "0")}`;
}

/** 0.547.0: "15:30" → "3:30pm", "09:00" → "9am" — the compact chip label. */
export function formatTimeChip(hhmm: string): string {
  const [h, mi] = hhmm.split(":").map((n) => parseInt(n, 10));
  const ap = h >= 12 ? "pm" : "am";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return mi ? `${h12}:${String(mi).padStart(2, "0")}${ap}` : `${h12}${ap}`;
}

/** 0.125.1: parse a compact duration token ("5m", "15m", "1h", "2d", "1w") into
 *  minutes. Returns null when unparseable so callers can skip bad presets. */
export function parseAdjustMinutes(raw: string): number | null {
  const m = /^\s*(\d+)\s*(m|h|d|w)\s*$/i.exec(raw);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  const unit = { m: 1, h: 60, d: 1440, w: 10080 }[m[2].toLowerCase()] ?? 1;
  return n * unit;
}

/** "2 days", "90 minutes" → "1.5 hours". */
export function humanizeMs(ms: number): string {
  const units: Array<[number, string]> = [[604800000, "week"], [86400000, "day"], [3600000, "hour"], [60000, "minute"]];
  for (const [u, name] of units) {
    if (ms < u || (name === "week" && ms % u)) continue; // 10 days, not 1.43 weeks
    const n = Math.round((ms / u) * 100) / 100;
    return `${n} ${name}${n === 1 ? "" : "s"}`;
  }
  const s = Math.round(ms / 1000); return `${s} second${s === 1 ? "" : "s"}`;
}
