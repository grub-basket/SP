/* Re-importing a bundle whose notes embed files (0.653.37, phase 2 review (n)
 * round 10 M1): unchanged notes are skipped, changed ones aren't. */
import { fakeApp } from "./fake-app";
import { importFromFileMap, splitFrontmatter } from "../../src/stash-package";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const te = new TextEncoder();
type Files = Record<string, Uint8Array>;
const bundle = (img = "IMAGE", body = "Root\n\n![[x.png|300]] and ![[Some note]]\n\nend", extra: Files = {}): Files => ({
  "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: ["r1"] })),
  "notes/root-r1.md": te.encode(`---\nid: r1\nparent: __root__\nattachments:\n  - "[[x.png]]"\n---\n${body}\n`),
  "attachments/x.png": te.encode(img),
  ...extra,
});
const NEW: Files = { "notes/new-n1.md": te.encode("---\nid: n1\nparent: r1\n---\nNew under root, ![[x.png]]\n") };
const run = (f: ReturnType<typeof fakeApp>, b: Files) => importFromFileMap(f.app as any, b, "D", new Set(), { stripReserved: true, skipUnchanged: true, claimInto: new Set() });
const pics = (f: ReturnType<typeof fakeApp>): string[] => [...f.files.keys()].filter((p) => p.startsWith("D/_attachments/")).sort();

for (const clash of [false, true]) {
  const f = fakeApp(); f.mkdirs("D");
  if (clash) f.putBytes("D/_attachments/x.png", te.encode("someone else's picture"));
  const what = clash ? "renamed beside another x.png" : "plain";
  await run(f, bundle());
  const had = pics(f);
  const s2 = await run(f, bundle(undefined, undefined, NEW));
  __eq([s2.notesWritten, s2.alreadyPresent, s2.collisionsRenamed], [1, 1, 0], `${what}: only the new note is written`);
  const n = splitFrontmatter(f.text(s2.notePaths[0])!);
  __eq(n.fm.parent, "r1", `${what}: it goes under the live note`);
  __eq(pics(f), had, `${what}: no second copy of the picture`);
  __eq(n.body.includes(clash ? "x-1.png" : "/x.png"), true, `${what}: the new note shows the right picture`);
}
for (const [why, b] of [
  ["another picture", bundle("OTHER")],
  ["another size", bundle(undefined, "Root\n\n![[x.png|500]] and ![[Some note]]\n\nend")],
  ["another end", bundle(undefined, "Root\n\n![[x.png|300]] and ![[Some note]]\n\nend!")],
  ["another embed", bundle(undefined, "Root\n\n![[x.png|300]] and ![[Any note]]\n\nend")],
  ["one embed fewer", bundle(undefined, "Root\n\n![[x.png|300]] and \n\nend")],
] as const) {
  const f = fakeApp(); f.mkdirs("D");
  await run(f, bundle());
  const s = await run(f, b);
  __eq([s.notesWritten, s.alreadyPresent], [1, 0], `${why}: a changed note is kept as a copy`);
}
