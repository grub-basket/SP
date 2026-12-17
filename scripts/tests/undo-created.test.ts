/* 0.657.0 (review lows A2): an Undo that trashes notes it created stops if
 * one was edited since, or a note was put under one since. */
(globalThis as any).window ??= globalThis;
import { StashpadView } from "../../src/view";
import { UndoRefused } from "../../src/undo-stack";
import { TFile } from "obsidian";
import { noteEditedSince } from "../../src/stash-package";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const note = (id: string, body: string): string => `---\nid: ${id}\nparent: p\n---\n${body}\n`;

function view(files: Record<string, string>, children: Record<string, string[]>): any {
  const v: any = Object.create(StashpadView.prototype);
  const notices: string[] = [];
  Object.assign(v, {
    notices,
    fileForNote: (_id: string, path: string) => (path in files ? Object.assign(Object.create(TFile.prototype), { path }) : null),
    app: { vault: { read: async (f: { path: string }) => files[f.path] } },
    tree: { getChildren: (id: string) => (children[id] ?? []).map((c) => ({ id: c })) },
  });
  return v;
}

async function outcome(p: Promise<void>): Promise<string> {
  try { await p; return "allowed"; } catch (e) { return e instanceof UndoRefused ? "refused" : `threw ${(e as Error).message}`; }
}

async function run(): Promise<void> {
  const a = note("a", "hello");
  // Unchanged, no new children: the Undo goes ahead.
  {
    const v = view({ "S/a.md": a }, {});
    __eq(await outcome(v.refuseUndoIfCreatedChanged([{ id: "a", path: "S/a.md", content: a }], "the new note", "new notes")), "allowed", "created note unchanged: Undo goes ahead");
  }
  // Only background properties moved (modified, parentLink): still unchanged.
  {
    const v = view({ "S/a.md": `---\nid: a\nparent: p\nmodified: 2026-12-14\nparentLink: "[[P]]"\n---\nhello\n` }, {});
    __eq(await outcome(v.refuseUndoIfCreatedChanged([{ id: "a", path: "S/a.md", content: a }], "the new note", "new notes")), "allowed", "only background properties changed: Undo goes ahead");
  }
  // Body edited since: refused.
  {
    const v = view({ "S/a.md": note("a", "hello, edited") }, {});
    __eq(await outcome(v.refuseUndoIfCreatedChanged([{ id: "a", path: "S/a.md", content: a }], "the new note", "new notes")), "refused", "created note edited since: Undo refused");
  }
  // A note put under it since: refused.
  {
    const v = view({ "S/a.md": a }, { a: ["c"] });
    __eq(await outcome(v.refuseUndoIfCreatedChanged([{ id: "a", path: "S/a.md", content: a }], "the new note", "new notes")), "refused", "a note put under the created note since: Undo refused");
  }
  // Children that are themselves among the created notes don't count.
  {
    const b = note("b", "child");
    const v = view({ "S/a.md": a, "S/b.md": b }, { a: ["b"] });
    __eq(await outcome(v.refuseUndoIfCreatedChanged([{ path: "S/a.md", content: a }, { path: "S/b.md", content: b }], "the new note", "new notes")), "allowed", "children created by the same action don't block it (ids read from the text)");
  }
  // No tree (a send to another folder): the children check is skipped.
  {
    const v = view({ "S/a.md": a }, { a: ["c"] });
    __eq(await outcome(v.refuseUndoIfCreatedChanged([{ id: "a", path: "S/a.md", content: a }], "the new note", "new notes", null)), "allowed", "no tree given: children aren't checked");
  }
}

// 0.657.2 (review lows L111): an import's Undo keeps edited notes (and the
// imported notes above them), finds renamed ones by id, and trashes the rest.
async function runImport(): Promise<void> {
  const imp = (id: string, parent: string, body: string): string => `---\nid: ${id}\nparent: ${parent}\n---\n${body}\n`;
  const A = imp("a", "root", "top"), B = imp("b", "a", "middle"), C = imp("c", "b", "leaf"), D = imp("d", "root", "other");
  const files: Record<string, string> = { "S/a.md": A, "S/b.md": B, "S/c-renamed.md": C, "S/d.md": imp("d", "root", "other, edited") };
  const byId: Record<string, string> = { a: "S/a.md", b: "S/b.md", c: "S/c-renamed.md", d: "S/d.md" };
  const trashed: string[] = [];
  const v: any = Object.create(StashpadView.prototype);
  Object.assign(v, {
    fileForNote: (id: string | null, path: string) => {
      const p = (id && byId[id]) ?? (path in files ? path : null);
      return p ? Object.assign(Object.create(TFile.prototype), { path: p }) : null;
    },
    app: {
      vault: { read: async (f: { path: string }) => files[f.path], getAbstractFileByPath: () => null },
      metadataCache: { getFileCache: (f: { path: string }) => ({ frontmatter: { parent: /\nparent: (\S+)/.exec(files[f.path] ?? "")?.[1] } }) },
      fileManager: { trashFile: async (f: { path: string }) => { trashed.push(f.path); return true; } },
    },
    plugin: { importService: { importedNotesToKeep: () => new Set<string>() } },
  });
  await v.undoImportedNotes([{ path: "S/a.md", content: A }, { path: "S/b.md", content: B }, { path: "S/c.md", content: C }, { path: "S/d.md", content: D }]);
  __eq(trashed.sort(), ["S/a.md", "S/b.md", "S/c-renamed.md"], "import Undo: a renamed note is found by id and trashed; an edited one is kept");
  // An edited leaf keeps its imported ancestors.
  trashed.length = 0;
  files["S/c-renamed.md"] = imp("c", "b", "leaf, edited"); files["S/d.md"] = D;
  await v.undoImportedNotes([{ path: "S/a.md", content: A }, { path: "S/b.md", content: B }, { path: "S/c.md", content: C }, { path: "S/d.md", content: D }]);
  __eq(trashed.sort(), ["S/d.md"], "import Undo: an edited note keeps the imported notes above it");
  // Moved since: the walk follows its parent NOW (B moved under D and edited:
  // D stays, A goes; C, unedited under B, goes too).
  trashed.length = 0;
  files["S/c-renamed.md"] = C; files["S/b.md"] = imp("b", "d", "middle, edited");
  await v.undoImportedNotes([{ path: "S/a.md", content: A }, { path: "S/b.md", content: B }, { path: "S/c.md", content: C }, { path: "S/d.md", content: D }]);
  __eq(trashed.sort(), ["S/a.md", "S/c-renamed.md"], "import Undo: an edited note moved since keeps its parent now, not the one it was imported under");
}

// 0.657.4 (review lows L7): a copy's Undo (clone, paste, fork, template)
// refuses on an edit, finds a renamed copy by id, trashes children first.
async function runCopies(): Promise<void> {
  const note = (id: string, parent: string, body: string): string => `---\nid: ${id}\nparent: ${parent}\n---\n${body}\n`;
  const P = note("p", "root", "copy"), K = note("k", "p", "copy child");
  const files: Record<string, string> = { "S/p.md": P, "S/k-renamed.md": K };
  const byId: Record<string, string> = { p: "S/p.md", k: "S/k-renamed.md" };
  const trashed: string[] = [];
  const v: any = Object.create(StashpadView.prototype);
  Object.assign(v, {
    tree: { getChildren: (id: string) => (id === "p" ? [{ id: "k" }] : []) },
    fileForNote: (id: string | null) => (id && byId[id] ? Object.assign(Object.create(TFile.prototype), { path: byId[id] }) : null),
    app: {
      vault: { read: async (f: { path: string }) => files[f.path], getAbstractFileByPath: () => null },
      fileManager: { trashFile: async (f: { path: string }) => { trashed.push(f.path); return true; } },
    },
  });
  const created = [{ path: "S/p.md", content: P }, { path: "S/k.md", content: K }];
  await v.undoCreatedCopies(created, "the clone", "clones");
  __eq(trashed, ["S/k-renamed.md", "S/p.md"], "copy Undo: children first, a renamed copy found by id");
  trashed.length = 0;
  files["S/k-renamed.md"] = note("k", "p", "copy child, edited");
  let refused = false;
  try { await v.undoCreatedCopies(created, "the clone", "clones"); } catch (e) { refused = e instanceof UndoRefused; }
  __assert(refused && trashed.length === 0, "copy Undo: an edited copy refuses and trashes nothing");
  __assert(!noteEditedSince("---\nid: p\nfork-siblings:\n  - \"[[x]]\"\n---\ncopy\n", "---\nid: p\n---\ncopy\n"), "fork-siblings written by Stashpad is not an edit");
  __assert(!noteEditedSince("---\nid: p\nimport_date: 2026-12-14T09:46:40.895Z\n---\ncopy\n", "---\nid: p\n---\ncopy\n"), "import_date stamped by a restore is not an edit");
}

// 0.657.8 (review lows L17): writing parents back must not make a loop.
function runLoops(): void {
  const parents: Record<string, string> = { a: "b", b: "__root__", c: "a" }; // a was moved under its old child b
  const v: any = Object.create(StashpadView.prototype);
  v.tree = { get: (id: string) => (id in parents ? { id, parent: parents[id] } : undefined) };
  const refuses = (moves: { id: string; to: string }[]): boolean => {
    try { v.refuseIfParentLoop(moves); return false; } catch (e) { return e instanceof UndoRefused; }
  };
  __assert(refuses([{ id: "b", to: "a" }]), "loop: b back under a, which now sits under b, refuses");
  __assert(refuses([{ id: "b", to: "c" }]), "loop: under a grandchild refuses");
  __assert(!refuses([{ id: "b", to: "__root__" }]), "no loop: to the top level passes");
  __assert(!refuses([{ id: "a", to: "__root__" }, { id: "b", to: "a" }]), "moves applied together: a out first, then b under a passes");
  __assert(refuses([{ id: "a", to: "b" }, { id: "b", to: "a" }]), "moves applied together: a and b under each other refuses");
}

await run();
await runImport();
await runCopies();
runLoops();
