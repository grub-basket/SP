// 0.637.0: which folders are being converted to a secure folder on this
// device right now (src/secure-convert-run.ts). Its own tiny module so the
// lock and split paths can ask without importing the conversion (no cycle).

const busy = new Set<string>();
const clean = (p: string): string => (p ?? "").replace(/^\/+|\/+$/g, "");

/** Is `folder` being converted right now (on this device)? */
export function isConverting(folder: string): boolean { return busy.has(clean(folder)); }
/** Mark `folder` busy; false when it already was. */
export function startConverting(folder: string): boolean {
  const f = clean(folder);
  if (busy.has(f)) return false;
  busy.add(f);
  return true;
}
export function stopConverting(folder: string): void { busy.delete(clean(folder)); }
