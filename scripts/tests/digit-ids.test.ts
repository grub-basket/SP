/* Notes whose id is only digits: YAML reads `id: 489944` as a number (0.668.0, review lows). */
(globalThis as any).window ??= globalThis;
import { readFileSync, readdirSync } from "node:fs";
import StashpadPlugin from "../../src/main";
import { StashpadView } from "../../src/view";
import { StashpadFolderPanelView } from "../../src/folder-panel-view";
import { collectTasks } from "../../src/task-collect";
import { rebuildOkfForFolder } from "../../src/okf";
import { findMovedFolder } from "../../src/folder-identity";
import { TeamSeen } from "../../src/team-seen";
import { liveVault } from "./live-vault";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const bare = (cls: any, o: Record<string, unknown>): any => { const x = Object.create(cls.prototype); for (const [k, value] of Object.entries(o)) Object.defineProperty(x, k, { value, writable: true }); return x; };

const run = async () => {
  const w = liveVault(), app: any = w.app;
  app.loadLocalStorage ??= () => null; app.saveLocalStorage ??= () => {};
  w.put("T/Home.md", "---\nid: __root__\nparent: null\n---\n");
  w.put("T/plan-489944.md", "---\nid: 489944\nparent: __root__\ncreated: 2026-01-01\ntask: true\ndue: 2026-12-01\n---\nplan");
  w.put("T/step-222333.md", "---\nid: 222333\nparent: 489944\ncreated: 2026-01-02\nreplyTo: 489944\n---\nstep");
  const file = (p: string): any => app.vault.getAbstractFileByPath(p), fm = (p: string): any => app.metadataCache.getFileCache(file(p)).frontmatter;
  __eq(typeof fm("T/plan-489944.md").id, "number", "the id really comes in as a number");

  const pl = bare(StashpadPlugin, { app, settings: {}, discoverStashpadFolders: () => ["T"] });
  const tasks = collectTasks(app, pl);
  __eq(tasks.map((t) => [t.id, t.title]), [["489944", "plan"]], "the Tasks panel has it, with the id off its title");
  __eq(typeof pl.dueMsForCandidate("T/plan-489944.md", fm("T/plan-489944.md")), "number", "reminders look at it");
  __eq(pl.isStashpadNoteFile(file("T/plan-489944.md")), true, "and it's a Stashpad note");

  const panel = bare(StashpadFolderPanelView, { app, plugin: pl, filesByDir: null });
  __eq(panel.childrenOf("T", "489944").map((f: any) => f.path), ["T/step-222333.md"], "its children show under a pinned note");
  __eq(panel.childrenOf("T", "__root__").map((f: any) => f.path), ["T/plan-489944.md"], "and so does the note itself");

  await rebuildOkfForFolder(app, "T");
  __eq([fm("T/step-222333.md").okfParent, fm("T/plan-489944.md").okfChildren?.length].map(Boolean), [true, true], "the OKF links go both ways");
  __eq(findMovedFolder(app, "Old", new Set(["489944"])).options.map((o) => o.path), ["T"], "a moved folder is found by it");

  const seen = new TeamSeen<object>(); seen.baseline({}, 489944);
  __eq(seen.knows({}, "489944"), true, "a teammate's note with one counts as seen");

  const view = bare(StashpadView, { app, tree: { get: () => undefined } });
  const step = { file: file("T/step-222333.md") };
  __eq([view.hasReplyLink(step), view.resolveReplySourceFile(step)?.file.path], [true, "T/plan-489944.md"], "a reply to one finds it");

  const src = readFileSync("src/view.ts", "utf8"), at = src.indexOf("private renderReplyQuote(");
  __eq(src.slice(at, at + 1000).includes("const raw = readId(fm?.replyTo)"), true, "the quote is drawn for it too (without, its row was never redrawn in place)");

  // Any new check must go through readId / sameId: this is how they were missed.
  const left: string[] = [];
  for (const f of readdirSync("src").filter((n) => n.endsWith(".ts"))) readFileSync(`src/${f}`, "utf8").split("\n").forEach((l, i) => {
    if (/typeof \(?(fm|front|frontmatter|fmNow|pre)\??\.(id|parent|stashpadAppId|replyTo)\b[^=!]*[=!]== "string"/.test(l) && !/^\s*(\*|\/\/)/.test(l) && !/typeof fm\.id === "number"/.test(l)) left.push(`${f}:${i + 1}`);
  });
  __eq(left, [], "no id in src is read as text only");
};
await run();
export {};
