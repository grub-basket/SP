/* 0.666.0 (review lows n): where exports land, OKF bundles, one name per file. */
import { fakeApp } from "./fake-app";
import { exportSubpath, exportTarget, isInExportFolder } from "../../src/export-folder";
import { buildOkfBundleFiles, buildTar, toConceptMarkdown } from "../../src/okf-export";
import { bundleNamer, splitFrontmatter } from "../../src/stash-package";
import { lockedLeftOutWords } from "../../src/commands/io-cmds";
import { parseYaml } from "obsidian";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

async function run(): Promise<void> {
  // L107 / L171
  __eq(["", undefined, "_exports", "../../x", "/a//./b/", "..", "C:\\x", " Back ups "].map(exportSubpath),
    ["_exports", "_exports", "_exports", "x", "a/b", "_exports", "_exports", "Back ups"], "the export folder stays inside the Stashpad folder");
  __eq(isInExportFolder("D/x/a.stash", "../x", ["D"]), true, "and is recognised there");
  { // two exports in one second; one already on disk
    const w = fakeApp(), app = w.app as any; w.mkdirs("D");
    const t = () => exportTarget(app, "D", "out/html", "note-1", [".html", "_assets"]);
    const [a, b] = await Promise.all([t(), t()]);
    await app.vault.adapter.mkdir("D/out/html/note-1-3_assets");
    __eq([a, b, await t()].map((x) => `${x.folder}/${x.base}`), ["D/out/html/note-1", "D/out/html/note-1-2", "D/out/html/note-1-4"], "each export gets a name of its own");
  }
  { // L313
    const n = bundleNamer(), f = (path: string) => ({ path, name: path.split("/").pop()! }) as any;
    __eq([n(f("a/Cat.png")), n(f("b/cat.PNG")), n(f("a/Cat.png")), n(f("c/cat.png"))], ["Cat.png", "cat-2.PNG", "Cat.png", "cat-3.png"], "names that differ only in case");
  }
  { // L106 / L149 / L215 / L334
    const one = (md: string) => { const out = toConceptMarkdown(md, { basename: "n" } as any); const m = /^---\n([\s\S]*?)\n---/.exec(out); const fm = m ? parseYaml(m[1]) as any : {}; return [fm.id, fm.title, splitFrontmatter(out).fm.id]; };
    __eq(one("\uFEFF---\nid: a1\ntitle: T\n---\nx"), ["a1", "T", "a1"], "a byte-order mark");
    __eq(one("---\nid: a1\n\"title\": \"My: T\"\n---\nx"), ["a1", "My: T", "a1"], "a quoted key isn't added again");
    __eq((toConceptMarkdown("--- \nid: a1\ntitle: T\n---\nx", { basename: "n" } as any).match(/^id:/gm) ?? []).length, 1, "a fence with a space after it");
    __eq(toConceptMarkdown("--- \nid: a1\ntitle: T\n---\nx", { basename: "n" } as any).split("\n---").length, 2, "one block");
    __eq(/^---\ntype: concept\n[\s\S]*\n---\n---\nno end/.test(toConceptMarkdown("---\nno end", { basename: "n" } as any)), true, "a rule that opens no block stays text");
  }
  { // L150 / L255
    const w = fakeApp(), app = w.app as any; w.mkdirs("D/_attachments");
    const att = await app.vault.createBinary("D/_attachments/a #1?.png", new Uint8Array([1]).buffer);
    const x = await app.vault.create("D/index.md", "---\nid: i1\nparent: 123\n---\nMine");
    const y = await app.vault.create("D/C# (x).md", "---\nid: 123\nparent: __root__\n---\n![[a #1?.png]]");
    app.metadataCache.getFirstLinkpathDest = (p: string) => p.startsWith("a ") ? att : null;
    app.vault.getMarkdownFiles ??= () => [x, y];
    const files = await buildOkfBundleFiles(app, [x, y], "D", new Set(["i1", "123"]));
    const text = (n: string) => new TextDecoder().decode(files.find((f) => f.name === n)!.data);
    __eq(files.map((f) => f.name).filter((n) => n.endsWith(".md")).sort(), ["C# (x).md", "_okf.md", "index-2.md", "index.md"], "a note named index.md keeps its text");
    __eq(text("index-2.md").endsWith("Mine"), true, "under its own name");
    __eq((text("index.md").match(/^ *- .*$/gm) ?? []).map((l) => l.replace(/\[.*\]/, "[]")), ["- [](C%23%20%28x%29.md) — concept", "  - [](index-2.md) — concept"], "all-digit ids are listed, links are whole");
  }
  { // L122 / L182
    const long = `${"é".repeat(60)}-abc123.md`, tar = buildTar([{ name: long, data: new Uint8Array([65]) }, { name: "b.md", data: new Uint8Array([66]) }]);
    const str = (o: number, n: number) => new TextDecoder().decode(tar.subarray(o, o + n)).replace(/\0.*$/s, "");
    const size = parseInt(str(124, 11), 8), rec = str(512, size);
    __eq([str(156, 1), rec === `${size} path=${long}\n`, str(1024 + 156, 1), str(1536, 1), str(2048, 100)], ["x", true, "0", "A", "b.md"], "a long name is written whole");
  }
  { // L254
    const plugin: any = { lockedSubtreesIndex: () => new Map([["a", [{ count: 3 }, { count: 0 }]], ["z", [{ count: 5 }]]]) };
    __eq([/^\n4 locked notes aren't/.test(lockedLeftOutWords(plugin, "D", [{ id: "a" as any }, { id: "a" as any }])), lockedLeftOutWords(plugin, "D", [{ id: "b" as any }])], [true, ""], "locked notes left out are mentioned");
  }
}
await run();
export {};
