// 0.659.4 (review lows L18, L42, L16): an old id is never put back beside a
// live note that has it: not by a restore from the trash or the archive, not by
// the snapshot repair. And ids stored as numbers are seen by the duplicate scan.
(globalThis as any).window ??= globalThis;
import StashpadPlugin from "../../src/main";
import { liveVault, note } from "./live-vault";
import { StructureSnapshotStore } from "../../src/structure-snapshot";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const setup = () => {
  const v = liveVault();
  const said: string[] = [];
  const pl: any = Object.create(StashpadPlugin.prototype); pl.isFileObscured = () => false;
  const set = (o: Record<string, unknown>): void => { for (const [k, value] of Object.entries(o)) Object.defineProperty(pl, k, { value, writable: true }); };
  set({ app: v.app, settings: { folder: "A" }, _structureStore: new StructureSnapshotStore(v.app), mintNoteId: () => "fresh2",
    secureOrConvertingFolderOf: () => null, notifications: { show: (x: any) => { said.push(x.message); } } });
  v.app.workspace = { getLeavesOfType: () => [], iterateAllLeaves: () => { /* none */ } };
  v.put("A/live-abcdef.md", note({ id: "abcdef", parent: "__root__", attachments: [] }, "live\n"));
  return { v, pl, said };
};
const silent = async <T>(fn: () => Promise<T>): Promise<T> => { const w = console.warn; console.warn = () => { /* expected */ }; try { return await fn(); } finally { console.warn = w; } };

{
  const { v, pl, said } = setup();
  v.put(".trash/old-abcdef.md", note({ id: "abcdef", parent: "ppp", color: "red" }, "old\n"));
  __eq(await pl.restoreRawTrashNote(".trash/old-abcdef.md"), true, "trash: restored");
  const f = v.fm("A/old-fresh2.md");
  __eq([f.id, f.parent, f.color], ["fresh2", "ppp", "red"], "trash: a new id, the rest as it was, named after it");
  __eq([v.fm("A/live-abcdef.md").id, v.text(".trash/old-abcdef.md")], ["abcdef", null], "the live note keeps its id, nothing is left in the trash");
  __eq(/separate note/.test(said[0]), true, "and it says so");
}
{
  const { v, pl, said } = setup();
  const text = note({ id: "ghijkm", parent: "abcdef" }, "old\n");
  v.put(".trash/old-ghijkm.md", text);
  await pl.restoreRawTrashNote(".trash/old-ghijkm.md");
  __eq([v.text("A/old-ghijkm.md"), /separate/.test(said[0])], [text, false], "a free id: comes back exactly as it was");
}
{
  const { v, pl } = setup();
  const text = note({ id: "abcdef" }, "old\n");
  v.put(".trash/old-abcdef.md", text);
  v.app.vault.adapter.rename = async () => { throw new Error("EACCES"); };
  __eq(await pl.restoreRawTrashNote(".trash/old-abcdef.md"), false, "a move that fails: not restored");
  __eq(v.text(".trash/old-abcdef.md"), text, "and the note in the trash is as it was");
}
{
  const { v, pl } = setup();
  v.put("A/home.md", note({ id: "__root__", parent: null }));
  v.put(".trash/Home 1.md", note({ id: "__root__", parent: null }));
  await pl.restoreRawTrashNote(".trash/Home 1.md");
  __eq([v.fm("A/Home 1.md").id, v.fm("A/Home 1.md").parent], ["fresh2", "__root__"], "an old Home: an ordinary note under the live one");
}
{
  const { v, pl, said } = setup();
  const f = v.put("A/archive/old-abcdef.md", note({ id: "abcdef" }, "old\n"));
  __eq(await pl.unarchiveNote(f), true, "archive: un-archived");
  __eq([f.path, v.fm(f.path).id, /separate note/.test(said[0])], ["A/old-fresh2.md", "fresh2", true], "archive: the same");
}
{
  const { v, pl } = setup();
  v.put("A/wiped.md", "x\n"); v.put("A/ok.md", "y\n");
  v.put("A/.stashpad-structure.json", JSON.stringify({ schema: 1, folder: "A", updated: new Date(5000).toISOString(), notes: {
    abcdef: { parent: null, path: "A/wiped.md" }, ghijkm: { parent: "abcdef", path: "A/ok.md" } } }));
  const res = await silent(() => pl.repairFolderFromSnapshot("A")) as any;
  __eq([res.repaired, res.skipped, v.text("A/wiped.md"), v.fm("A/ok.md").id], [1, 1, "x\n", "ghijkm"], "repair: the note whose id is live elsewhere is left alone, the other is repaired");
}
{
  const { v, pl } = setup();
  v.put("A/n1.md", "---\nid: 489944\nparent: __root__\n---\n"); v.put("A/n2.md", '---\nid: "489944"\nparent: __root__\n---\n');
  v.put("A/archive/n3.md", "---\nid: 12345678\n---\n");
  __eq(pl.duplicateGroupsForFolder("A").map((g: any) => [g.id, g.files.length]), [["489944", 2]], "number ids count as duplicates");
  __eq(pl.archivedPlainNotesIn("A/archive").length, 1, "and as archived notes");
}
// 0.659.6 (review of 0.659.4): a nested Stashpad's Home is not this folder's.
{
  const { v, pl } = setup();
  v.put("A/Work/Home.md", note({ id: "__root__", parent: null }));
  const text = note({ id: "__root__", parent: null });
  v.put(".trash/Home.md", text);
  await pl.restoreRawTrashNote(".trash/Home.md");
  __eq(v.text("A/Home.md"), text, "the folder's own Home comes back as its Home");
}
{
  const { v, pl } = setup();
  const f = v.put("A/archive/old-abcdef.md", note({ id: "abcdef" }, "old\n"));
  v.app.fileManager.renameFile = async (x: any, p: string) => { v.move(x.path, p); throw new Error("links"); };
  await pl.unarchiveNote(f);
  __eq([f.path, v.fm(f.path).id], ["A/old-fresh2.md", "fresh2"], "moved, then an error: the taken id isn't written back");
}
