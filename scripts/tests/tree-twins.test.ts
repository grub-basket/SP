// 0.659.6 (review lows L43, L16): two files with one id. The note's row keeps
// its file while that file has the id; events from the other one don't move it.
(globalThis as any).window ??= globalThis;
import { TreeIndex } from "../../src/tree-index";
import { liveVault, note } from "./live-vault";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const C = "A/n (conflicted copy 2026-12-14).md";
const setup = () => {
  const v = liveVault();
  const t: any = new TreeIndex(v.app);
  v.put("A/Home.md", note({ id: "__root__", parent: null }));
  v.put("A/p.md", note({ id: "ppp", parent: "__root__", created: "1" }));
  v.put("A/n.md", note({ id: "nnn", parent: "ppp", created: "2" }));
  v.put("A/k.md", note({ id: "kkk", parent: "nnn", created: "3" }));
  t.rebuild("A");
  const at = (id = "nnn"): unknown[] => { const n = t.get(id); return [n?.file?.path, n?.parent, n?.children.join()]; };
  return { v, t, at };
};
const SHOWN = ["A/n.md", "ppp", "kkk"];
{
  const { v, t, at } = setup();
  const dup = v.put("A/a dup.md", note({ id: "nnn", parent: "__root__", created: "9" }));
  __eq(t.applyChange(dup), true, "a second file arrives: known");
  __eq(at(), SHOWN, "the row keeps its file, parent and replies");
  __eq([t.applyChange(dup), t.idForPath("A/a dup.md")], [false, "nnn"], "its later events change nothing");
  t.rebuild(); __eq(at(), SHOWN, "nor does a rebuild");
  v.move("A/a dup.md", "A/b dup.md"); t.applyRename(dup, "A/a dup.md");
  __eq([...at(), t.idForPath("A/b dup.md")], [...SHOWN, "nnn"], "renaming the second file: the same");
  v.remove("A/b dup.md"); t.applyDelete("A/b dup.md");
  __eq([...at(), t.idForPath("A/b dup.md") ?? null], [...SHOWN, null], "deleting it: the note stays");
}
{
  const { v, t, at } = setup();
  const dup = v.put("A/z dup.md", note({ id: "nnn", parent: "ppp", created: "2" })); t.applyChange(dup);
  v.remove("A/n.md"); t.applyDelete("A/n.md");
  __eq(at(), ["A/z dup.md", "ppp", "kkk"], "the shown file is deleted: the other takes its place, replies and all");
}
{
  const { v, t, at } = setup();
  const dup = v.put("A/z dup.md", note({ id: "nnn", parent: "ppp", created: "2" })); t.applyChange(dup);
  const n = v.move("A/n.md", "B/n.md"); t.applyRename(n, "A/n.md");
  __eq(at(), ["A/z dup.md", "ppp", "kkk"], "the shown file moves to another folder: the same");
}
{
  const { v, t, at } = setup();
  v.remove("A/n.md"); t.applyDelete("A/n.md");
  __eq([at(), t.get("kkk").parent], [[undefined, undefined, undefined], "__root__"], "a plain delete is as before");
}
{
  const { v, t, at } = setup();
  v.put(C, note({ id: "nnn", parent: "__root__", created: "9" }));
  const u: any = new TreeIndex(v.app); u.rebuild("A");
  __eq(u.get("nnn").file.path, "A/n.md", "opening the folder: the original, not the conflict copy");
  const v2 = liveVault(); const t2: any = new TreeIndex(v2.app);
  v2.put(C, note({ id: "nnn", parent: "__root__" })); t2.rebuild("A");
  const n = v2.put("A/n.md", note({ id: "nnn", parent: "__root__" })); t2.applyChange(n);
  __eq([t2.get("nnn").file.path, t2.idForPath("A/n.md")], ["A/n.md", "nnn"], "the original arrives after its conflict copy: it takes over");
  void t; void at;
}
{
  const { v, t, at } = setup();
  const dup = v.put("A/z dup.md", note({ id: "nnn", parent: "ppp", created: "2" })); t.applyChange(dup);
  v.put("A/n.md", note({ id: "other", parent: "ppp", created: "2" })); t.applyChange(v.file("A/n.md"));
  __eq([at()[0], t.get("other").file.path], ["A/z dup.md", "A/n.md"], "the shown file gets another id: two rows");
}
{
  const { v, t, at } = setup();
  const dup = v.put("A/a dup.md", note({ id: "nnn", parent: "ppp", created: "2" })); t.applyChange(dup);
  v.staleCache.set("A/n.md", undefined); t.rebuild();
  __eq(at()[0], "A/n.md", "the shown file isn't parsed yet: it stays");
  v.staleCache.set("A/n.md", {}); t.rebuild();
  __eq(at()[0], "A/a dup.md", "the shown file has lost its id: the one that has it");
}
{
  const { v, t } = setup();
  const h = v.put("A/Home (conflicted copy 2026-12-14).md", note({ id: "__root__", parent: null })); t.applyChange(h);
  __eq(t.getRoot().file.path, "A/Home.md", "a conflict copy of the Home doesn't take over");
  t.rebuild(); __eq(t.getRoot().file.path, "A/Home.md", "nor after a rebuild");
  v.remove(h.path); t.applyDelete(h.path);
  __eq(t.getRoot()?.file?.path, "A/Home.md", "deleting the copy leaves the Home");
}
// 0.659.8 (review of 0.659.6)
{
  const { v, t, at } = setup();
  const dup = v.put("A/a dup.md", note({ id: "nnn", parent: "ppp", created: "2" })); t.applyChange(dup);
  const wiped = v.put("A/a dup.md", "wiped\n"); t.applyChange(wiped);
  __eq(at(), SHOWN, "the second file loses its id: the row doesn't go to it");
  t.applyChange(v.put("A/a dup.md", note({ id: "nnn", parent: "ppp", created: "2" }))); t.rebuild();
  __eq(at(), SHOWN, "nor when the id is back");
}
{
  const v = liveVault(); const t: any = new TreeIndex(v.app);
  v.put(C, note({ id: "nnn", parent: "__root__" }));
  const c2 = v.put("A/n (conflicted copy 2026-12-15).md", note({ id: "nnn", parent: "__root__" })); t.rebuild("A");
  const old = c2.path; v.move(old, "A/n.md"); t.applyRename(c2, old);
  __eq(t.get("nnn").file.path, "A/n.md", "the second conflict copy renamed to a normal name: shown");
}
{
  const { v, t } = setup();
  const dup = v.put("A/z dup.md", note({ id: "nnn", parent: "__root__", created: "2" })); t.applyChange(dup);
  let rebuilds = 0; const rb = t.rebuild.bind(t); t.rebuild = (...a: any[]) => { rebuilds++; return rb(...a); };
  v.remove("A/n.md"); t.applyDelete("A/n.md");
  const n = t.get("nnn");
  __eq([n.file.path, n.parent, n.children.join(), t.get("ppp").children.length, t.getRoot().children.includes("nnn"), rebuilds],
    ["A/z dup.md", "__root__", "kkk", 0, true, 0], "the shown file goes: the other one's place and parent, without a rebuild");
}
