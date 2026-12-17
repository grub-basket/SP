/** 0.712.2: what is still to be done for the names of encrypted notes, kept per device,
 *  so that closing Obsidian doesn't lose it. A path has the title in it, so only folders
 *  and ids are kept. */
import type { App } from "obsidian";

export interface OwedName { folder: string; id: string; hidden: boolean }

export function readOwed(app: App, key: string): OwedName[] {
  const out: OwedName[] = [];
  try {
    const raw = JSON.parse(String(app.loadLocalStorage(key) ?? "[]")) as unknown;
    for (const row of Array.isArray(raw) ? raw as unknown[] : []) {
      const [folder, hidden, ids] = Array.isArray(row) ? row as unknown[] : [];
      if (typeof folder === "string" && Array.isArray(ids)) for (const id of ids) if (typeof id === "string" && id) out.push({ folder, id, hidden: hidden === true });
    }
  } catch { /* none */ }
  return out;
}

export function saveOwed(app: App, key: string, names: Iterable<OwedName>): void {
  const rows = new Map<string, [string, boolean, string[]]>();
  for (const { folder, id, hidden } of names) {
    const at = `${hidden}|${folder}`, row = rows.get(at);
    if (row) row[2].push(id); else rows.set(at, [folder, hidden, [id]]);
  }
  try { app.saveLocalStorage(key, rows.size ? JSON.stringify([...rows.values()]) : null); } catch { /* this run still knows */ }
}
