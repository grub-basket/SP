(globalThis as any).window ??= globalThis;
import { TFile } from "obsidian";
import * as picker from "../../src/note-picker";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
declare const __assert: (c: unknown, m: string) => void;
const mk = (path: string): any => { const f: any = new TFile(); f.path = path; f.name = path.split("/").pop(); f.basename = f.name.replace(/\.[^.]+$/, ""); return f; };
const nodes: Record<string, any> = {};
const add = (id: string, parent: string | null) => { nodes[id] = { id, parent, file: mk(`S/${id}.md`) }; };
add("__root__", null); add("P", "__root__"); add("Q", "__root__"); add("Pc", "P"); add("Qc", "Q");
const tree: any = { get: (i: string) => nodes[i], getRoot: () => nodes.__root__, getChildren: (i: string) => Object.values(nodes).filter((n: any) => n.parent === i) };
// the same Proxy openSearchInParentModal builds, focused on P
const focusId = "P";
const sub = new Proxy(tree, { get: (t, p) => p === "getRoot" ? () => t.get(focusId) : p === "getChildren" ? (id: string) => t.getChildren(id) : t[p] });
const s: any = Object.create(picker.StashpadSuggest.prototype);
Object.assign(s, { notes: [], tree: sub, titleFn: (n: any) => n.id, opts: { mode: "search" }, app: { vault: { cachedRead: async () => "" } }, closed: true });
s.loadAll();
const ids = s.notes.map((n: any) => `${n.node?.id}:${n.title.trim()}`);
__assert(!ids.some((x: string) => x.startsWith("Q")), "search in parent P lists only P's subtree");
__eq(ids, ["P:P", "Pc:Pc"], "the scoped root is named by its title, then its children (0.653.62)");
// The unscoped picker still lists the whole folder, home first.
const all: any = Object.create(picker.StashpadSuggest.prototype);
Object.assign(all, { notes: [], tree, titleFn: (n: any) => n.id, opts: { mode: "search" }, app: { vault: { cachedRead: async () => "" } }, closed: true });
all.loadAll();
__eq(all.notes.map((n: any) => n.node?.id), ["__root__", "P", "Pc", "Q", "Qc"], "the whole-folder search is unchanged");
