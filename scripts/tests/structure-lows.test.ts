// 0.663.1 (review lows L14, L15, L20, L35): notes arriving before their parent,
// and the background writers of the recovery links and the snapshot.
(globalThis as any).window ??= globalThis;
import { TreeIndex } from "../../src/tree-index";
import { FrontmatterSyncQueue } from "../../src/frontmatter-sync";
import { StructureSnapshotStore } from "../../src/structure-snapshot";
import { liveVault, note } from "./live-vault";
import { fakeApp } from "./fake-app";
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// L20: a synced folder, every child before its parent.
{
  const v = liveVault();
  const on = new Map<string, (f: any) => void>();
  v.app.metadataCache.on = (n: string, f: any) => { on.set(n, f); }; v.app.metadataCache.off = () => {};
  v.app.vault.on = () => {}; v.app.vault.off = () => {};
  const t: any = new TreeIndex(v.app);
  v.put("A/Home.md", note({ id: "__root__", parent: null }));
  t.rebuild("A");
  let rebuilds = 0, updates = 0;
  const orig = t.rebuild.bind(t);
  t.rebuild = (f?: string) => { rebuilds++; orig(f); };
  const off = t.hookMetadataCache(() => { updates++; });
  const changed = on.get("changed")!;
  for (let i = 0; i < 50; i++) changed(v.put(`A/c${i}.md`, note({ id: `c${i}`, parent: `p${i}`, created: "2" })));
  __eq([rebuilds, t.get("c7").parent, t.getChildren("__root__").length], [0, "p7", 50], "they wait under the Home, no rebuild each");
  for (let i = 0; i < 50; i++) changed(v.put(`A/p${i}.md`, note({ id: `p${i}`, parent: "__root__", created: "1" })));
  await wait(40);
  __eq([rebuilds, updates], [1, 1], "one rebuild and one update for the burst");
  __eq([t.getChildren("p7").map((n: any) => n.id), t.getChildren("__root__").length], [["c7"], 50], "each is under its own parent");

  // The parent comes in a later burst.
  changed(v.put("A/late-c.md", note({ id: "lc", parent: "lp", created: "3" })));
  await wait(40);
  changed(v.put("A/late-p.md", note({ id: "lp", parent: "__root__", created: "3" })));
  t.settle();
  __eq(t.getChildren("lp").map((n: any) => n.id), ["lc"], "settle(): a parent that arrives later takes its note at once");
  const n = rebuilds; t.settle(); __eq(rebuilds, n, "nothing owed: no rebuild");
  off();
}

// L14 and L35: the recovery links.
{
  const v = liveVault();
  const t: any = new TreeIndex(v.app);
  v.put("A/Home.md", note({ id: "__root__", parent: null }));
  const p = v.put("A/p.md", note({ id: "ppp", parent: "__root__", created: "1" }));
  v.put("A/c.md", note({ id: "ccc", parent: "ppp", created: "2" }));
  t.rebuild("A");
  const q: any = new FrontmatterSyncQueue(v.app, () => t);
  const marks: string[] = [], tab = { markFmSelfWrite: (p: string, painted?: boolean) => marks.push(`${p} ${painted}`), clearFmSelfWrite: (p: string) => marks.push(`-${p}`) };
  v.app.workspace = { getLeavesOfType: () => [{ view: tab }] };
  const fm = v.app.fileManager, real = fm.processFrontMatter, warn = console.warn;
  fm.processFrontMatter = async (_f: any, fn: any) => { fn({}); throw new Error("EIO"); };
  console.warn = () => {};
  await q.syncOne("ppp");
  console.warn = warn; fm.processFrontMatter = real;
  __eq(marks.splice(0), [`${p.path} true`, `-${p.path}`], "a failed write leaves no mark behind");
  await q.syncOne("ppp");
  __eq([marks.splice(0), (v.fm("A/p.md").children as string[]).length], [[`${p.path} true`], 1], "one that works does, and no tab redraws for it");

  v.put("A/c.md", "just text\n");                       // its frontmatter was wiped
  t.rebuild();
  __eq(t.get("ccc")?.file?.path, "A/c.md", "its row stays");
  await q.syncOne("ccc");
  __eq(v.text("A/c.md"), "just text\n", "no links are written into it");
}

// L15: a title purge while the snapshot is being written.
{
  const fa = fakeApp();
  const S = "F/.stashpad-structure.json";
  fa.mkdirs("F"); fa.putText("F/b.md", "b");
  const entry = (path: string, title?: string) => ({ parent: "__root__", path, title });
  const st = new StructureSnapshotStore(fa.app);
  const write = async (notes: any): Promise<void> => { st.schedule("F", () => notes); await st.flush("F"); };
  fa.putText("F/Secret-plan-aaaa.md", "a");
  await write({ a: entry("F/Secret-plan-aaaa.md", "Secret"), b: entry("F/b.md", "B") });
  fa.files.delete("F/Secret-plan-aaaa.md");                             // locked: the plain file is gone
  const ad = fa.app.vault.adapter as any, read = ad.read;
  ad.read = async (p: string) => { const s = await read(p); if (p === S) await wait(5); return s; };
  st.schedule("F", () => ({ b: entry("F/b.md", "B2") }) as any);
  await Promise.all([st.flush("F"), st.forgetNotes("F", new Set(["a"]), new Set())]);
  const all = [...fa.files.keys()].filter((p) => p.startsWith("F/.stashpad")).map((p) => fa.text(p)).join("\n");
  __eq([all.includes("Secret"), all.includes("B2")], [false, true], "the title is in neither copy, nor in a path (0.712.0); the new shape is saved");
}
