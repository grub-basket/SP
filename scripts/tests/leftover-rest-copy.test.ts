// Run via `node scripts/tests/run.mjs`.
// 0.677.1 (leftover review lows, batch B): a copy the clipboard refused isn't
// reported as done, and a property block ends at a line of its own.
import { cmdCopy, cmdCopyOutline, cmdCopyTree } from "../../src/commands/clipboard-cmds";
import { frontmatterParts, frontmatterSplitForWrite } from "../../src/frontmatter-patch";
import { splitFrontmatter } from "../../src/stash-package";

const G = globalThis as any;
const eq = G.__eq as (a: unknown, b: unknown, m: string) => void;

const run = async (): Promise<void> => {
  let refuse = false; const wrote: string[] = [];
  G.window ??= { setTimeout, clearTimeout };
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { clipboard: { writeText: async (t: string) => { if (refuse) throw new Error("not focused"); wrote.push(t); } } } });
  const node = { id: "a", created: 0, file: { path: "F/a.md", basename: "a" } };
  for (const no of [false, true]) {
    refuse = no; wrote.length = 0;
    const said: string[] = [];
    const view: any = {
      noteFolder: "F", focusId: "a", render: () => undefined,
      app: { vault: { cachedRead: async () => "Text" } },
      tree: { get: () => node, getChildren: () => [] },
      getActionTargets: () => [node], collapseNestedTargets: (x: unknown) => x, stripFrontmatter: (s: string) => s,
      copyMetaPrefix: () => ({ needsDash: false, checkbox: "", meta: "" }),
      titleForNode: () => "a", shownTitle: () => "a", titleList: () => "a", titleListForCopy: () => "a", formatTimeInline: () => "",
      plugin: { noteClipboard: null, clearNoteClipboard() { this.noteClipboard = null; }, notifications: { show: (o: any) => { said.push(o.message); } } },
    };
    eq(await cmdCopy(view), !no, `Copy says whether it happened (refused: ${no})`);
    await cmdCopyOutline(view); await cmdCopyTree(view);
    eq([said.length, wrote.length, !!view.plugin.noteClipboard], no ? [0, 0, false] : [3, 3, true], `"Copied" only when it was, and held for a paste only then (refused: ${no})`);
  }

  for (const nl of ["\n", "\r\n"]) {
    const md = ["---", "id: a", "note: |", "  x", "---- old ----", "parent: b", "---", "Body"].join(nl);
    eq(frontmatterSplitForWrite(md)?.body, `${nl}Body`, "a property line starting with dashes doesn't end the block (writers)");
    eq(frontmatterParts(md)?.body, "Body", "nor for the readers");
  }
  eq(splitFrontmatter("---\nid: a\n---  \nBody\n---\nmore").body, "  \nBody\n---\nmore", "spaces after the closing dashes: still the end");
  eq(frontmatterSplitForWrite("---\nid: a\n---")?.fm, "---\nid: a\n---", "a block at the end of the file");
  eq(frontmatterSplitForWrite("---\nid: a\n----\nBody"), null, "never closed: nothing is written");
};
await run();
export {};
