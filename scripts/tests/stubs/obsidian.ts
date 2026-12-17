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

export const Platform = { isMacOS: true, isMobile: false, isDesktop: true };

// 0.653.57: base classes and helpers that modules importing settings.ts name at
// load time. They do nothing.
class Empty { constructor(..._args: unknown[]) { /* nothing */ } }
export class Scope extends Empty { register(): void { /* nothing */ } }
export class AbstractInputSuggest extends Empty {}
export class FuzzySuggestModal extends Empty {}
export class SuggestModal extends Empty {}
export class Modal extends Empty {}
export class PluginSettingTab extends Empty {}
export class Setting extends Empty {}
export class Component extends Empty {
  _loaded = false;
  _children: Component[] = [];
  load(): void { this._loaded = true; for (const c of this._children) c.load(); }
  unload(): void { for (const c of this._children) c.unload(); this._children = []; this._loaded = false; }
  addChild<T extends Component>(c: T): T { this._children.push(c); if (this._loaded) c.load(); return c; }
  register(): void { /* nothing */ }
  registerEvent(): void { /* nothing */ }
  registerDomEvent(): void { /* nothing */ }
  registerInterval(): number { return 0; }
}
export class ItemView extends Empty {}
export class Menu extends Empty {}
export class TextFileView extends Empty {}
export class MarkdownView extends Empty {}
export class Plugin extends Empty {}
export class WorkspaceLeaf extends Empty {}
export class App extends Empty {}
export class SettingPage extends Empty {}
export const htmlToMarkdown = (html: string | { innerHTML: string }): string => (typeof html === "string" ? html : html.innerHTML);
export const MarkdownRenderer = { render: async (): Promise<void> => { /* nothing */ } };
export const getIconIds = (): string[] => [];
export const getAllTags = (): string[] => [];
export const setIcon = (): void => { /* nothing */ };
// A test of what waits gives its own (0.712.0).
export const debounce = (fn: unknown, ms: number): unknown => (globalThis as { __debounce?: (fn: unknown, ms: number) => unknown }).__debounce?.(fn, ms) ?? fn;
export const moment = (): { format(): string } => ({ format: () => "" });
// 0.653.60: for tests that load view.ts and main.ts.
export class FileSystemAdapter extends Empty {}
export const getFrontMatterInfo = (): { exists: boolean; frontmatter: string; contentStart: number } => ({ exists: false, frontmatter: "", contentStart: 0 });
export const getLinkpath = (link: string): string => link.split(/[#^]/)[0];
export const parseLinktext = (link: string): { path: string; subpath: string } => { const i = link.indexOf("#"); return i < 0 ? { path: link, subpath: "" } : { path: link.slice(0, i), subpath: link.slice(i) }; };
export const requestUrl = async (): Promise<never> => { throw new Error("no network in tests"); };
export const Keymap = { isModEvent: (): boolean => false };
export const apiVersion = "1.15.1";
export const arrayBufferToBase64 = (b: ArrayBuffer): string => Buffer.from(b).toString("base64");
export const loadPdfJs = async (): Promise<never> => { throw new Error("no pdf.js in tests"); };
export const resolveSubpath = (): null => null;
export const sanitizeHTMLToDom = (): null => null;
export const loadMathJax = async (): Promise<void> => {};
export const finishRenderMath = async (): Promise<void> => {};
export const renderMath = (): null => null;
