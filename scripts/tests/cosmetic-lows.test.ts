/* 0.671.0 (review lows C): the last, mostly cosmetic, batch. */
(globalThis as any).window ??= globalThis;
import { fakeApp } from "./fake-app";
import { liveVault, note } from "./live-vault";
import { tableForCaret } from "../../src/excel-paste";
import { buildOkfBundleFiles } from "../../src/okf-export";
import { writeOwnProps } from "../../src/own-props-write";
import { convertOutcomeWords } from "../../src/secure-convert";
import { insertCodeBlock } from "../../src/formatting-toolbar";
import { NotificationService } from "../../src/notifications";
import { StashpadView } from "../../src/view";

(globalThis as any).Event ??= class { constructor(public type: string) {} };
declare const __eq: (a: unknown, b: unknown, m: string) => void;

// L232: a pasted table stands on its own.
{
  const T = "| a |\n| - |";
  const put = (v: string, at = v.length, to = at) => v.slice(0, at) + tableForCaret(v, at, to, T) + v.slice(to);
  __eq(put(""), `${T}\n`, "an empty box");
  __eq(put("text"), `text\n\n${T}\n`, "after text on the same line");
  __eq(put("text\n"), `text\n\n${T}\n`, "on the line below text");
  __eq(put("text\n\n"), `text\n\n${T}\n`, "with an empty line already there");
  __eq(put("\n"), `\n${T}\n`, "after one empty first line");
  __eq(put("ab", 1), `a\n\n${T}\n\nb`, "text right after it isn't a row of it");
  __eq(put("a\n\nb", 2, 3), `a\n\n${T}\n\nb`, "a selection is replaced");
  __eq(tableForCaret("x", 1, 1, "plain"), "plain\n", "plain lines go in as they are");
}

// L268: every open tab is told of our own write, only when there is one.
{
  const v = liveVault();
  const f = v.put("A/n.md", note({ id: "nnnnnn", parent: "__root__" }));
  const log: string[] = [];
  const tab = (n: string) => ({ view: { markFmSelfWrite: (p: string) => log.push(`${n}+${p}`), clearFmSelfWrite: (p: string) => log.push(`${n}-${p}`) } });
  v.app.workspace = { ...v.app.workspace, getLeavesOfType: () => [tab("1"), { view: {} }, tab("2")] };
  await writeOwnProps(v.app, f, (m) => { m.author = "X"; });
  __eq([log.splice(0), v.fm("A/n.md").author], [["1+A/n.md", "2+A/n.md"], "X"], "both tabs told, and written");
  await writeOwnProps(v.app, f, (m) => { m.author = "X"; });
  __eq(log.splice(0), [], "nothing changed: no marker left to hide an outside edit");
  { // 0.707.0: who still has to redraw
    const said: string[] = [], at = (n: string) => ({ markFmSelfWrite: (_: string, painted?: boolean) => said.push(`${n} ${painted}`) }), a = at("a"), b = at("b");
    v.app.workspace.getLeavesOfType = () => [{ view: a }, { view: b }];
    for (const by of [undefined, { view: a, painted: "view" as const }, { painted: "all" as const }, { view: at("closed") }]) { await writeOwnProps(v.app, f, (m) => { m.n = Number(m.n ?? 0) + 1; }, by); said.push("|"); }
    __eq(said.join(","), "a false,b false,|,a true,b false,|,a true,b true,|,closed false,a false,b false,|", "the tab that drew it itself doesn't again, the others do");
    v.app.workspace.getLeavesOfType = () => [tab("1"), { view: {} }, tab("2")];
  }
  const real = v.app.fileManager.processFrontMatter;
  v.app.fileManager.processFrontMatter = async (file: any, fn: any) => { fn({}); throw new Error("disk full"); };
  let threw = false;
  try { await writeOwnProps(v.app, f, (m) => { m.author = "Y"; }); } catch { threw = true; }
  v.app.fileManager.processFrontMatter = real;
  __eq([threw, log.splice(0)], [true, ["1+A/n.md", "2+A/n.md", "1-A/n.md", "2-A/n.md"]], "a failed write takes the marker back");
}

// L220: an OKF bundle says which files it couldn't take.
{
  const w = fakeApp(), app = w.app as any; w.mkdirs("D/_attachments");
  const other = await app.vault.createBinary("doc.pdf", new Uint8Array([1]).buffer);
  const n = await app.vault.create("D/n.md", "---\nid: n1\nparent: __root__\n---\n![[gone.png]] [[doc.pdf]]");
  app.metadataCache.getFirstLinkpathDest = (p: string) => (p === "doc.pdf" ? other : null);
  app.vault.getMarkdownFiles ??= () => [n];
  const leftOut: string[] = [];
  const files = await buildOkfBundleFiles(app, [n], "D", new Set(["n1"]), leftOut);
  __eq(leftOut.map((l) => /gone\.png|doc\.pdf/.exec(l)?.[0]).sort(), ["doc.pdf", "gone.png"], "both are named");
  __eq(files.some((f) => f.name === "warnings.txt"), true, "and listed in the bundle");
}

// L385: outside files kept because they changed are said.
{
  const r = { notes: 1, trashed: 0, files: 0, unpurged: 0, parked: 0, unparked: 0 };
  __eq(/1 plain file outside the folder .* kept, in plain text/.test(convertOutcomeWords("F", { ...r, changedOutside: 1 })), true, "one kept");
  __eq(/outside the folder/.test(convertOutcomeWords("F", { ...r, changedOutside: 0 })), false, "none: not mentioned");
}

// L55: undoing a reorder puts the sort back, unless another was picked since.
{
  const modes = new Map<string, string>();
  const view: any = Object.create(StashpadView.prototype);
  Object.defineProperty(view, "sortStore", { value: { getMode: (_: string, p: string) => modes.get(p) ?? "manual", setMode: (_: string, p: string, m: string) => modes.set(p, m), save: async () => {} } });
  modes.set("p", "manual"); await view.restoreSort("A", "p", "title-asc");
  __eq(modes.get("p"), "title-asc", "back to the sort it had");
  modes.set("p", "created-desc"); await view.restoreSort("A", "p", "title-asc");
  __eq(modes.get("p"), "created-desc", "a sort picked since stays");
  // The tab that made the reorder was closed; another picked a sort, only on disk yet.
  modes.set("p", "manual"); view.viewClosed = true;
  Object.assign(view.sortStore, { invalidate: () => modes.clear(), load: async () => { modes.set("p", "created-desc"); } });
  await view.restoreSort("A", "p", "title-asc");
  __eq(modes.get("p"), "created-desc", "also one picked after this tab was closed");
}

// L56: recovery links after an Undo go through a tab that shows that folder.
{
  const view: any = Object.create(StashpadView.prototype), shown: any = Object.create(StashpadView.prototype);
  const set = (o: any, k: string, value: unknown) => Object.defineProperty(o, k, { value, configurable: true });
  set(view, "noteFolder", "B"); set(view, "viewClosed", false); set(shown, "noteFolder", "A");
  const leaves = (l: unknown[]) => set(view, "app", { workspace: { getLeavesOfType: () => l.map((v) => ({ view: v })) } });
  leaves([view]);
  __eq([view.linkSyncTab("B") === view, view.linkSyncTab("A")], [true, null], "its own folder; none shows the other");
  leaves([view, shown]);
  __eq(view.linkSyncTab("A") === shown, true, "the tab that shows it");
}

// L320: text after the selection doesn't end up on the closing fence's line.
{
  const block = (value: string, s: number, e: number) => {
    const ta: any = { value, selectionStart: s, selectionEnd: e, setSelectionRange() {}, dispatchEvent() {}, focus() {} };
    insertCodeBlock(ta); return ta.value;
  };
  __eq([block("ab cd", 0, 2), block("ab\ncd", 0, 2), block("", 0, 0)], ["```\nab\n```\n cd", "```\nab\n```\ncd", "```\n\n```"], "the closing fence stands alone");
}

// L304: a notice is put under the identity in use when it's shown.
{
  let me = "old";
  const s: any = new NotificationService({} as any);
  s.setDefaultAuthorId(() => me); s.setMuted("system", true);
  s.show({ message: "1" }); me = "new"; s.show({ message: "2" });
  __eq(s.recent().map((r: any) => r.authorId), ["new", "old"], "after switching identity too");
}
export {};
