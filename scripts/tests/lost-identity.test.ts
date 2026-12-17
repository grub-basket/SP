// 0.659.2 (review lows L21): a note that lost its frontmatter gets its own id
// and place back from the folder's structure snapshot, not a new id that
// leaves its replies pointing at nobody.
(globalThis as any).window ??= globalThis;
import StashpadPlugin from "../../src/main";
import { liveVault, note } from "./live-vault";
import { StructureSnapshotStore } from "../../src/structure-snapshot";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const setup = () => {
  const v = liveVault();
  const log: any[] = [], notes: any[] = [];
  let n = 0;
  const pl: any = Object.create(StashpadPlugin.prototype); pl.isFileObscured = () => false;
  const set = (o: Record<string, unknown>): void => { for (const [k, value] of Object.entries(o)) Object.defineProperty(pl, k, { value, writable: true }); };   // some are getters
  set({
    app: v.app, _structureStore: new StructureSnapshotStore(v.app), recoveredIds: new Map(), recoverySnaps: new Map(), usedNoteIds: new Set(),
    importService: { owns: () => false }, plainStashpadFolders: () => ["A"], adoptionOpenTarget: () => undefined,
    mintNoteId: () => `minted${++n}`, newLog: () => ({ append: async (e: any) => { log.push(e); } }),
    notifications: { show: (x: any) => { notes.push(x.message); } },
  });
  v.put("A/top-abcdef.md", note({ id: "abcdef", parent: "__root__", attachments: [] }));
  v.put("A/.stashpad-structure.json", JSON.stringify({ schema: 1, folder: "A", updated: new Date(5000).toISOString(), notes: {
    abcdef: { parent: null, path: "A/top-abcdef.md" },
    ghijkm: { parent: "abcdef", path: "A/kid-ghijkm.md", created: "2026-01-02T00:00:00.000Z" },
    hand22: { parent: "abcdef", path: "A/By hand.md" },
  } }));
  return { v, pl, log, notes };
};
const id3 = (v: any, p: string): unknown[] => { const f = v.fm(p); return [f.id, f.parent, f.created ?? null]; };

{
  const { v, pl, log, notes } = setup();
  await pl.fixOrphanParentForFile(v.put("A/kid-ghijkm.md", "just the text\n"));
  __eq(id3(v, "A/kid-ghijkm.md"), ["ghijkm", "abcdef", "2026-01-02T00:00:00.000Z"], "wiped note: id, parent and created are back");
  __eq(v.text("A/kid-ghijkm.md")!.endsWith("just the text\n"), true, "its text is untouched");
  __eq([log.length, log[0].id, log[0].payload.to, log[0].payload.reason], [1, "ghijkm", "abcdef", "lost_identity_restored"], "logged as a restore");
  __eq(notes.length === 1 && /put back/.test(notes[0]), true, "and says so");
}
{
  const { v, pl } = setup();
  await pl.fixOrphanParentForFile(v.put("A/renamed-ghijkm.md", "x\n", 9000));
  __eq(id3(v, "A/renamed-ghijkm.md").slice(0, 2), ["ghijkm", "abcdef"], "renamed or re-synced: found by the id in its name");
}
{
  const { v, pl } = setup();
  await pl.fixOrphanParentForFile(v.put("A/By hand.md", "x\n", 1000));
  __eq(id3(v, "A/By hand.md").slice(0, 2), ["hand22", "abcdef"], "no id in the name: found by its path");
}
{
  const { v, pl } = setup();
  await pl.fixOrphanParentForFile(v.put("A/By hand.md", "x\n", 9000));
  __eq(id3(v, "A/By hand.md").slice(0, 2), ["minted1", "__root__"], "a new file at a deleted note's path is a new note");
}
{
  const { v, pl } = setup();
  v.put("A/sub/other.md", note({ id: "ghijkm", parent: "abcdef", attachments: [] }));
  await pl.fixOrphanParentForFile(v.put("A/kid-ghijkm.md", "x\n"));
  __eq(v.fm("A/kid-ghijkm.md").id, "minted1", "another live note has the id: a new one");
}
{
  const { v, pl } = setup();
  v.put("A/other.md", note({ id: "ghijkm", parent: "abcdef", attachments: [] }));
  const get = v.app.metadataCache.getFileCache;
  v.app.metadataCache.getFileCache = (f: any) => (f.path === "A/other.md" ? null : get(f));
  await pl.fixOrphanParentForFile(v.put("A/kid-ghijkm.md", "x\n"));
  __eq(v.fm("A/kid-ghijkm.md").id, "minted1", "the holder isn't parsed yet: read from disk");
}
{
  const { v, pl } = setup();
  const f = v.put("A/kid-ghijkm.md", note({ parent: "moved2" }));
  await pl.fixOrphanParentForFile(f);
  __eq(id3(v, "A/kid-ghijkm.md").slice(0, 2), ["ghijkm", "moved2"], "a parent the note still has is kept");
}
{
  const { v, pl } = setup();
  const f = v.put("A/kid-ghijkm.md", note({ id: "back11", parent: "abcdef", created: "2026-01-01" }));
  v.staleCache.set("A/kid-ghijkm.md", {});
  await pl.fixOrphanParentForFile(f);
  __eq(v.fm("A/kid-ghijkm.md").id, "back11", "an id on disk that the cache missed is kept");
}
{
  // Two files that could both be ghijkm (one by path, one by name), cache behind.
  const { v, pl } = setup();
  const a = v.put("A/kid-ghijkm.md", "x\n"), b = v.put("A/copy-ghijkm.md", "y\n");
  v.staleCache.set(a.path, {}); v.staleCache.set(b.path, {});
  await pl.fixOrphanParentForFile(a); await pl.fixOrphanParentForFile(b);
  __eq([v.fm(a.path).id, v.fm(b.path).id], ["ghijkm", "minted1"], "one id is never put back twice");
}
{
  const { v, pl, log } = setup();
  v.put("A/kid-ghijkm.md", "x\n"); v.put("A/plain.md", "y\n", 9000);
  await pl.fixOrphanParents();
  __eq(id3(v, "A/kid-ghijkm.md").slice(0, 2), ["ghijkm", "abcdef"], "Fix orphan parents: the lost note is put back");
  __eq(v.fm("A/plain.md").parent, "__root__", "Fix orphan parents: a plain file goes to Home");
  __eq(log.find((l: any) => l.id === "ghijkm")?.payload.to, "abcdef", "Fix orphan parents: logged with its real parent");
}
// 0.659.5 (review of 0.659.2)
{
  // Healthy notes just pulled in, none parsed yet: each reads only itself.
  const { v, pl } = setup();
  const N = 40, notes: Record<string, unknown> = {}, files: any[] = [];
  const idOf = (i: number): string => `aaaa${"abcdefgh"[i >> 3]}${"abcdefgh"[i & 7]}`;
  for (let i = 0; i < N; i++) { const id = idOf(i); notes[id] = { parent: null, path: `A/n-${id}.md` }; files.push(v.put(`A/n-${id}.md`, note({ id, parent: "__root__", created: "2026-01-01" }))); }
  v.put("A/.stashpad-structure.json", JSON.stringify({ schema: 1, folder: "A", updated: new Date(5000).toISOString(), notes }));
  v.app.metadataCache.getFileCache = () => null;
  let reads = 0; const read = v.app.vault.read; v.app.vault.read = async (f: any) => { reads++; return read(f); };
  for (const f of files) await pl.fixOrphanParentForFile(f);
  __eq([reads <= N, files.every((f, i) => v.fm(f.path).id === idOf(i))], [true, true], `unparsed healthy notes: one read each (${reads})`);
}
{
  const { v, pl, log } = setup();
  const f = v.put("A/kid-ghijkm.md", note({ parent: "moved2", attachments: "[[pic.png]]" }));
  await pl.fixOrphanParentForFile(f);
  __eq([v.fm(f.path).attachments, log[0].payload.to], ["[[pic.png]]", "moved2"], "a single attachment value is kept, and the log names the real parent");
}
{
  const { v, pl } = setup();
  v.put("A/.stashpad-structure.json", JSON.stringify({ schema: 1, folder: "A", updated: new Date(5000).toISOString(), notes: { subab2: { parent: "abcdef", path: "A/sub/s-subab2.md" } } }));
  const f = v.put("A/sub/s-subab2.md", "x\n");
  __eq((await pl.lostIdentityOf(f))?.id, "subab2", "a note in a plain subfolder is found in the outer folder's snapshot");
}
