// 0.659.3 (review lows L28, L16, L61): "Adopt note" keeps the note's own id
// unless another note of the same folder has it, and names the file after the
// id it really wrote.
(globalThis as any).window ??= globalThis;
import StashpadPlugin from "../../src/main";
import { liveVault, note } from "./live-vault";
import { StructureSnapshotStore } from "../../src/structure-snapshot";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const setup = () => {
  const v = liveVault();
  const log: any[] = [];
  const pl: any = Object.create(StashpadPlugin.prototype); pl.isFileObscured = () => false;
  const set = (o: Record<string, unknown>): void => { for (const [k, value] of Object.entries(o)) Object.defineProperty(pl, k, { value, writable: true }); };
  set({ app: v.app, _structureStore: new StructureSnapshotStore(v.app), recoveredIds: new Map(), recoverySnaps: new Map(), plainStashpadFolders: () => ["A", "Backup"], usedNoteIds: null,
    adoptionOpenTarget: () => undefined, newLog: () => ({ append: async (e: any) => { log.push(e); } }), notifications: { show: () => { /* quiet */ } } });
  return { v, pl, log };
};
const paths = (v: any): string[] => v.app.vault.getMarkdownFiles().map((f: any) => f.path).sort();

{
  const { v, pl, log } = setup();
  v.put("Backup/x.md", note({ id: "abcdef", parent: "__root__" }));
  const f = v.put("A/mine.md", note({ id: "abcdef" }));
  await pl.adoptNote(f);
  __eq([v.fm(f.path).id, f.path], ["abcdef", "A/mine-abcdef.md"], "the id is only used in another folder: kept");
  __eq([log[0].id, log[0].payload.parent], ["abcdef", "__root__"], "logged under its id");
}
{
  const { v, pl } = setup();
  v.put("A/sub/x.md", note({ id: "abcdef", parent: "__root__" }));
  const f = v.put("A/mine.md", note({ id: "abcdef" }));
  v.staleCache.set("A/mine.md", { id: "abcdef" });   // the cache stays at the old id
  await pl.adoptNote(f);
  const id = v.fm(f.path).id as string;
  __eq(id !== "abcdef" && id.length === 6, true, "used in the same folder: a new id");
  __eq(f.path, `A/mine-${id}.md`, "the file is named after the new id, not the cached old one");
}
{
  const { v, pl } = setup();
  const f = v.put("A/mine.md", "---\nid: 489944\n---\nx\n");
  await pl.adoptNote(f);
  __eq([String(v.fm(f.path).id), f.path], ["489944", "A/mine-489944.md"], "an id stored as a number is kept, and named");
}
{
  const { v, pl } = setup();
  const f = v.put("A/mine.md", note({ id: "jobs/42" }));
  await pl.adoptNote(f);
  __eq([v.fm(f.path).id, f.path], ["jobs/42", "A/mine.md"], "an id with a slash: kept, and the file isn't renamed into a folder");
}
{
  const { v, pl } = setup();
  const f = v.put("A/Home.md", note({ id: "__root__" }));
  await pl.adoptNote(f);
  __eq([v.fm(f.path).parent ?? null, f.path], [null, "A/Home.md"], "a Home gets no parent and keeps its name");
}
{
  const { v, pl } = setup();
  v.put("A/.stashpad-structure.json", JSON.stringify({ schema: 1, folder: "A", updated: new Date(5000).toISOString(), notes: { ghijkm: { parent: "abcdef", path: "A/kid.md" } } }));
  const f = v.put("A/kid.md", "wiped\n");
  await pl.adoptNote(f);
  __eq([v.fm(f.path).id, v.fm(f.path).parent], ["ghijkm", "abcdef"], "a note that lost its properties: its own id and place");
  __eq(paths(v), ["A/kid-ghijkm.md"], "named after it");
}
// 0.659.5 (review of 0.659.3)
{
  const { v, pl } = setup();
  v.put("A/x.md", note({ id: "abcdef", parent: "__root__" }));
  const f = v.put("A/sub/y.md", note({ id: "abcdef" }));
  await pl.adoptNote(f);
  __eq(v.fm(f.path).id !== "abcdef", true, "in a plain subfolder, the id taken in the Stashpad around it: a new one");
}
{
  const { v, pl } = setup();
  v.put("Backup/x.md", note({ id: "abcdef", parent: "__root__" }));
  const f = v.put("A/mine.md", note({ id: "abcdef" })); v.staleCache.set("A/mine.md", undefined);
  await pl.adoptNote(f);
  __eq(v.fm(f.path).id, "abcdef", "the cache hasn't read the note yet: its id on disk is still kept");
}
