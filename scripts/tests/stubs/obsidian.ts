// 0.648.0: a minimal stand-in for the `obsidian` package (which ships types
// only), for unit tests of vault-bound modules run against fake-app.ts. Only
// what those modules use at run time: the file classes (for instanceof) and
// the YAML helpers.
import { parse, stringify } from "yaml";

export class TAbstractFile {
  path = "";
  name = "";
  parent: TFolder | null = null;
}

export class TFolder extends TAbstractFile {
  children: TAbstractFile[] = [];
  isRoot(): boolean { return this.path === "" || this.path === "/"; }
}

export class TFile extends TAbstractFile {
  basename = "";
  extension = "";
  stat = { ctime: 0, mtime: 0, size: 0 };
}

export function parseYaml(text: string): unknown { return parse(text); }
export function stringifyYaml(obj: unknown): string { return stringify(obj); }
/** A notice that shows nothing (src/trash.ts imports it). */
export class Notice {
  constructor(..._args: unknown[]) { /* nothing to show in tests */ }
  setMessage(): this { return this; }
  hide(): void { /* nothing shown */ }
}
export function normalizePath(p: string): string { return p.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/|\/$/g, ""); }
