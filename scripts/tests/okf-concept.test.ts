/* toConceptMarkdown (src/okf-export.ts), Phase 2 review (n) round 1
 * (0.653.9): a note with its own title/type/tags must not get a second copy
 * of the key (which made the exported frontmatter unreadable, id included). */
import { toConceptMarkdown } from "../../src/okf-export";
import { splitFrontmatter } from "../../src/stash-package";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const own = "---\nid: abc123\nparent: __root__\ntitle: My own title\ntags: [work]\nattachments: []\n---\nBody\n";
const out = toConceptMarkdown(own, { basename: "my-note-abc123" });
const fm = splitFrontmatter(out).fm;
__eq(fm.id, "abc123", "id still readable");
__eq(fm.title, "My own title", "the note's own title stands");
__eq(fm.tags, ["work"], "the note's own tags stand");
__eq(fm.type, "concept", "type added");
__eq((out.match(/^title:/gm) ?? []).length, 1, "one title line");

const plain = "---\nid: x1\nparent: __root__\nokfTitle: OKF name\nokfTags: [a, b]\n---\nBody\n";
const fm2 = splitFrontmatter(toConceptMarkdown(plain, { basename: "x" })).fm;
__eq([fm2.title, fm2.tags, fm2.type, fm2.id], ["OKF name", ["a", "b"], "concept", "x1"], "okf keys injected when absent");

const none = toConceptMarkdown("Just text\n", { basename: "hello" });
__eq(splitFrontmatter(none).fm.type, "concept", "no frontmatter: block added");

// ---- Phase 2 review (n) round 2 (0.653.16): values YAML reads specially are quoted ----
{
  const { parseYaml } = await import("obsidian");
  for (const title of ["'Quoted' idea", "- draft", "? maybe", "true", "1.5", "null"]) {
    const md = toConceptMarkdown(`---\nid: q1\nokfTitle: ${JSON.stringify(title)}\nokfTags: [${JSON.stringify(title)}]\n---\nbody\n`, { basename: "q1" } as any);
    const fmText = /^---\n([\s\S]*?)\n---/.exec(md)![1];
    const fm = parseYaml(fmText) as Record<string, unknown>;
    __eq([fm.title, fm.id, (fm.tags as unknown[])?.[0]], [title, "q1", title], `title ${title} round-trips`);
  }
}

// 0.653.20 (review (n) r4 M3): the OKF index title is valid YAML for any folder name,
// and is still recognised as Stashpad's own index.
{
  const { fakeApp } = await import("./fake-app");
  const { buildOkfIndex } = await import("../../src/okf");
  const { isOkfIndexText } = await import("../../src/secure-leftovers");
  const { splitFrontmatter } = await import("../../src/stash-package");
  for (const name of ["[Work]", "#ideas", "Notes", "&Co", "{x}", "Q&A"]) {
    const f = fakeApp(); f.mkdirs(name);
    const txt = await buildOkfIndex(f.app as any, name);
    __eq(splitFrontmatter(txt).fm.title, `${name} (OKF index)`, `index title for ${name}`);
    __eq(isOkfIndexText(txt), true, `still Stashpad's index: ${name}`);
  }
}

// 0.653.21 (review (n) r5 M3): the OKF rebuild never overwrites an index.md
// Stashpad didn't write; its own is regenerated.
{
  const { fakeApp } = await import("./fake-app");
  const { rebuildOkfForFolder } = await import("../../src/okf");
  const f = fakeApp(); f.mkdirs("X");
  await f.app.vault.adapter.write("X/index.md", "# My own index\n\nHand-written.\n");
  await rebuildOkfForFolder(f.app as any, "X");
  __eq(await f.app.vault.adapter.read("X/index.md"), "# My own index\n\nHand-written.\n", "user's index.md kept");
  const g = fakeApp(); g.mkdirs("Y");
  await rebuildOkfForFolder(g.app as any, "Y");
  const first = await g.app.vault.adapter.read("Y/index.md");
  await rebuildOkfForFolder(g.app as any, "Y");
  __eq((await g.app.vault.adapter.read("Y/index.md")).includes("(OKF index)"), true, "own index regenerated");
  __eq(first.includes("(OKF index)"), true, "own index written");
}

// 0.653.29 (review (n) r7 M3): a multi-line value keeps the block valid YAML.
{
  const src = "---\nid: abc123\nparent: __root__\nokfDescription: |-\n  line one\n  line two\n---\nBody\n";
  const fm = splitFrontmatter(toConceptMarkdown(src, { basename: "n-abc123" })).fm;
  __eq(fm.id, "abc123", "multi-line description: id survives");
  __eq(fm.description, "line one\nline two", "multi-line description round-trips");
}
