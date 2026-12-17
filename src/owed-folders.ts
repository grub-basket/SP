import type { App } from "obsidian";

/** The folders a log was told to forget while its file may still name them (it
 *  couldn't be read or saved), each with when that was asked: what is logged later
 *  stays. Kept per device, so a restart doesn't lose them. Out of the link log
 *  (0.696.5), for the import log too. */
export class OwedFolders {
  private readonly at: Map<string, string>;

  constructor(private app: App, private key: string) { this.at = this.read(); }

  any(): boolean { return this.at.size > 0; }
  now(): Map<string, string> { return new Map(this.at); }

  /** Returns what to pass to `paid` once it's done. */
  add(folder: string): ReadonlyMap<string, string> {
    const when = new Date().toISOString();
    this.at.set(folder, when);
    this.save();
    return new Map([[folder, when]]);
  }

  /** The file doesn't name these any more. One asked for again since stays. */
  paid(done: ReadonlyMap<string, string>): void {
    let changed = false;
    for (const [f, when] of done) if (this.at.get(f) === when) changed = this.at.delete(f) || changed;
    if (changed) this.save();
  }

  private read(): Map<string, string> {
    try {
      const raw = JSON.parse(String(this.app.loadLocalStorage(this.key) ?? "[]")) as unknown;
      return new Map((Array.isArray(raw) ? raw : []).filter((x): x is [string, string] => Array.isArray(x) && !!x[0] && typeof x[0] === "string" && typeof x[1] === "string"));
    } catch { return new Map(); }
  }
  private save(): void {
    try { this.app.saveLocalStorage(this.key, this.at.size ? JSON.stringify([...this.at]) : null); } catch { /* best effort */ }
  }
}
