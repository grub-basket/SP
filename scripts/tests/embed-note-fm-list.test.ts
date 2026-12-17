// Run via `node scripts/tests/run.mjs`.
// 0.658.7 (review of 0.658.5): an embedded NOTE isn't bundled as an attachment,
// so the bundled frontmatter `attachments:` list must not name it either. It
// used to, and the import re-rooted it to `<dest>/_attachments/Other.md`, a
// file that doesn't exist.
import { fakeApp } from "./fake-app";
import { TFile } from "obsidian";
import { buildStashEntries, importFromFileMap } from "../../src/stash-package";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const te = new TextEncoder();

async function trip(list: string[], body: string, extra: Record<string, string> = {}) {
  const f = fakeApp();
  (f.app as any).metadataCache.getFirstLinkpathDest = (p: string) => {
    const all = f.app.vault.getFiles(), low = p.toLowerCase();
    const hit = (n: string) => all.find((x) => x.path.toLowerCase() === n) ?? all.find((x) => x.name.toLowerCase() === n || x.path.toLowerCase().endsWith(`/${n}`));
    return hit(low) ?? hit(`${low}.md`) ?? null;
  };
  f.putBytes("S/Other.md", te.encode("---\nid: o1\nparent: __root__\n---\nother\n"));
  for (const [p, t] of Object.entries(extra)) f.putBytes(p, te.encode(t));
  const fmList = list.length ? `attachments:\n${list.map((a) => `  - "${a}"`).join("\n")}` : "attachments: []";
  f.putBytes("S/n-n1.md", te.encode(`---\nid: n1\nparent: __root__\n${fmList}\n---\n${body}\n`)); f.mkdirs("D");
  const file = f.app.vault.getAbstractFileByPath("S/n-n1.md") as TFile;
  const entries = await buildStashEntries(f.app, { rootNotes: [{ id: "n1", file }], allDescendants: [], sourceFolder: "S", leftOut: [] } as any);
  const map = Object.fromEntries(entries.map((e) => [e.name, typeof e.data === "string" ? te.encode(e.data) : new Uint8Array(e.data as ArrayBuffer)]));
  const s = await importFromFileMap(f.app, map, "D", new Set(), { dedupeExisting: false } as any);
  return { names: entries.map((e) => e.name).sort(), out: f.text(s.notePaths[0])!, f };
}

{
  const { names, out } = await trip(["[[Other]]"], "![[Other]]");
  __eq(names.some((n) => n.startsWith("attachments/")), false, "the embedded note isn't bundled");
  __eq(out.includes("_attachments/Other.md"), false, "the imported list doesn't point at a copy that doesn't exist");
  __eq(out.includes("![[Other]]"), true, "the body's embed is kept as a link to the note");
}
{
  const { names, out, f } = await trip(["[[Other]]", "[[S/_attachments/pic.png]]"], "![[Other]] ![[S/_attachments/pic.png]]", { "S/_attachments/pic.png": "PNG" });
  __eq(names.includes("attachments/pic.png"), true, "a real attachment is still bundled");
  __eq(out.includes("D/_attachments/pic.png"), true, "and still listed, re-rooted to the destination");
  __eq(f.files.has("D/_attachments/pic.png"), true, "and written there");
  __eq(out.includes("Other.md"), false, "only the note entry was left out");
}
{
  const { names, out } = await trip(["[[S/_attachments/dropped.md]]"], "![[S/_attachments/dropped.md]]", { "S/_attachments/dropped.md": "dropped" });
  __eq(names.includes("attachments/dropped.md"), true, "a .md kept in _attachments is still an attachment");
  __eq(out.includes("D/_attachments/dropped.md"), true, "and stays listed");
}
{ // 0.678.1: a canvas of its own, like a note
  const { names, out } = await trip(["[[Board.canvas]]"], "![[Board.canvas]]", { "S/Board.canvas": "{}" });
  __eq([names.some((n) => n.startsWith("attachments/")), out.includes("_attachments/Board.canvas"), out.includes("![[Board.canvas]]")], [false, false, true], "a canvas isn't bundled or listed, and stays linked");
}
