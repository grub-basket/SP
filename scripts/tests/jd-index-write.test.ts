// 0.659.1 (review lows L13, L27): building the JD index replaces a note's body
// without ever losing its frontmatter, and writes ids YAML reads back as text.
(globalThis as any).window ??= globalThis;
import { buildJdIndexNotes, buildJdIndexPreview } from "../../src/index-builder";
import { liveVault } from "./live-vault";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const setup = () => {
  const v = liveVault();
  let n = 0;
  const pl: any = { app: v.app, plainStashpadFolders: () => ["Idx"], discoverStashpadFolders: () => ["Idx"], mintNoteId: () => `new${++n}x` };
  const settings: any = { jdIndexStashpadFolder: "Idx", slugStopWords: [] };
  v.app.vault.getRoot = () => v.file("11 Family.md").parent;
  v.put("11 Family.md", "x\n");
  v.put("11.01 Licence.md", "y\n");
  return { v, pl, settings };
};
const silent = async <T>(fn: () => Promise<T>): Promise<T> => { const e = console.error; console.error = () => { /* expected */ }; try { return await fn(); } finally { console.error = e; } };

// The closing fence ends the file (no newline after it), or has spaces after it.
for (const [what, tail] of [["at end of file", "---"], ["with trailing spaces", "---  \nPREVIOUS\n"]] as const) {
  const { v, pl, settings } = setup();
  v.put("Idx/home.md", `---\nid: __root__\nkeep: me\n${tail}`);
  await buildJdIndexPreview(v.app, pl, settings);
  __eq([v.fm("Idx/home.md").id, v.fm("Idx/home.md").keep], ["__root__", "me"], `home note, closing --- ${what}: properties kept`);
  __eq(v.text("Idx/home.md")!.includes("Family"), true, `home note, closing --- ${what}: index written`);
  __eq(v.text("Idx/home.md")!.includes("PREVIOUS"), false, `home note, closing --- ${what}: old body replaced`);
}
// A property added between our read and our write survives.
{
  const { v, pl, settings } = setup();
  v.put("Idx/home.md", "---\nid: __root__\n---\nold\n");
  const read = v.app.vault.read;
  v.app.vault.read = async (f: any) => { const t = await read(f); v.put("Idx/home.md", "---\nid: __root__\nlate: yes\n---\nold\n"); return t; };
  const proc = v.app.vault.process;
  v.app.vault.process = async (f: any, fn: any) => { v.put("Idx/home.md", "---\nid: __root__\nlate: yes\n---\nold\n"); return proc(f, fn); };
  await buildJdIndexPreview(v.app, pl, settings);
  __eq(v.fm("Idx/home.md").late, "yes", "a property written meanwhile is kept");
}
// No properties on disk (the cache is behind): nothing is written.
{
  const { v, pl, settings } = setup();
  v.put("Idx/home.md", "my own text\n");
  v.staleCache.set("Idx/home.md", { id: "__root__" });
  let threw = false;
  try { await buildJdIndexPreview(v.app, pl, settings); } catch { threw = true; }
  __eq([threw, v.text("Idx/home.md")], [true, "my own text\n"], "no properties found: left alone, and said");
}
// Number-shaped ids: the child's parent must read back as the same text.
{
  const { v, pl, settings } = setup();
  v.put("Idx/home.md", "---\nid: __root__\n---\n");
  v.put("Idx/a.md", '---\nid: "0042"\nparent: __root__\njdPrefix: "11"\n---\nold\n');
  settings.jdIndexStashpadFolder = "Idx";
  v.put("11.01.02 Card.md", "z\n");
  await buildJdIndexNotes(v.app, pl, settings);
  const notes = v.app.vault.getMarkdownFiles().filter((f: any) => f.path.startsWith("Idx/")).map((f: any) => v.fm(f.path));
  const by = (p: string) => notes.find((x: any) => x.jdPrefix === p);
  __eq(by("11")?.id, "0042", "the existing note keeps its id");
  __eq(by("11.01")?.parent, "0042", "a new child's parent is the text 0042, not 42");
  __eq(by("11.01.02")?.parent, by("11.01")?.id, "grandchild under its parent");
}
// A note that couldn't be created is nobody's parent.
{
  const { v, pl, settings } = setup();
  v.put("Idx/home.md", "---\nid: __root__\n---\n");
  const create = v.app.vault.create; let first = true;
  v.app.vault.create = async (p: string, t: string) => { if (first) { first = false; throw new Error("EIO"); } return create(p, t); };
  const res = await silent(() => buildJdIndexNotes(v.app, pl, settings));
  const child = v.app.vault.getMarkdownFiles().map((f: any) => v.fm(f.path)).find((x: any) => x.jdPrefix === "11.01");
  __eq([res.skipped, child?.parent], [1, "__root__"], "its child goes to Home instead of under a missing note");
}
// 0.659.2: an existing parent whose update failed keeps its children.
{
  const { v, pl, settings } = setup();
  v.put("Idx/home.md", "---\nid: __root__\n---\n");
  v.put("Idx/a.md", '---\nid: aaa\nparent: __root__\njdPrefix: "11"\n---\nold\n');
  v.put("Idx/b.md", '---\nid: bbb\nparent: aaa\njdPrefix: "11.01"\n---\nold\n');
  v.beforeFm = (f) => { if (f.path === "Idx/a.md") throw new Error("EBUSY"); };
  const res = await silent(() => buildJdIndexNotes(v.app, pl, settings));
  __eq([res.skipped, v.fm("Idx/b.md").parent], [1, "aaa"], "parent note busy: its child stays under it");
}
