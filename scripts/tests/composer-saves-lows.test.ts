/* 0.664.2 (review lows, composer group 2): saves that ran twice, quick capture
 * retries, targets and notes that moved or went, and the Nest box full screen. */
(globalThis as any).window ??= globalThis;
import { TFile } from "obsidian";
import { StashpadView } from "../../src/view";
import StashpadPlugin from "../../src/main";
import * as H from "../../src/view-helpers";
import { setNotifySink } from "../../src/notify";

/* eslint-disable @typescript-eslint/no-explicit-any */
declare const __eq: (a: unknown, b: unknown, m: string) => void;
const planSplit = H.planSplit;
const file = (path: string): any => Object.assign(Object.create(TFile.prototype), { path, name: path.split("/").pop(), basename: path.split("/").pop()!.replace(/\.md$/, "") });

async function run(): Promise<void> {
  // L143: the rule the split window has, now shared.
  const flat = (parts: string[], nest: boolean): string[] => planSplit(parts, nest).map((p) => `${p.under ?? "-"}:${p.text}`);
  __eq(flat(["a\nb", "c"], false), ["-:a\nb", "-:c"], "split, not nested: one note per part");
  __eq(flat(["a\nb", "c\nd"], true), ["-:a\nb", "0:c\nd"], "nested, 2 parts: the second whole, under the first");
  __eq(flat(["a\nb\nc", "d", "e\n\nf"], true), ["-:a", "0:b", "0:c", "-:d", "-:e", "4:f"], "nested, 3 parts: first lines, each with its other lines under it");
  __eq([flat(["a", " ", "b"], false), flat(["", "b"], true)], [["-:a", "-:b"], ["-:b"]], "an empty part makes nothing");

  // The full-screen composer's batch: each piece under its own parent's new note.
  {
    const v: any = Object.create(StashpadView.prototype); let n = 0; const made: string[] = [];
    Object.defineProperty(v, "noteFolder", { value: "S" });
    Object.assign(v, {
      plugin: { followingFolder: (f: string) => () => f }, beginBulkRender() { /* none */ }, endBulkRender() { /* none */ }, fmSync: { flush: async () => { /* none */ } },
      createNoteUnder: async (body: string, parent: string) => { made.push(`${parent}>${body}`); return body === "bad" ? null : `n${++n}`; },
    });
    const pieces = planSplit(["a\nb", "bad\nc", "d\ne"], true);
    const { failed } = await v.createNotesBatch(pieces.map((p) => p.text), "top", {}, "", "S", pieces.map((p) => p.under));
    __eq([made, failed], [["top>a", "n1>b", "top>bad", "top>d", "n3>e"], ["bad", "c"]], "children go under their own note; those of one that failed come back with it");
  }

  // L86, L140, L242: quick capture.
  {
    const p: any = Object.create(StashpadPlugin.prototype); const imports: string[] = [], notes: string[] = []; let ok = false;
    Object.defineProperty(p, "notifications", { value: { show() { /* none */ } } });
    const view = { captureImport: async (f: any, folder: string) => { imports.push(`${folder}/${f.name}`); return `![[${f.name}]]`; }, captureNote: async (t: string, folder: string) => { notes.push(`${folder}|${t}`); return ok ? "n" : null; } };
    Object.assign(p, { settings: { splitMode: "lines" }, captureViewFor: async () => view, followingFolder: (f: string) => () => f });
    const f: any = { name: "x.png" }, g: any = { name: "y.png" }, imported = new Map();
    __eq(await p.runQuickCapture("F", "idea", [f], false, imported), false, "the note wasn't saved");
    ok = true;
    __eq(await p.runQuickCapture("F", "idea", [f, g], false, imported), true, "saved on the second try");
    __eq([imports, notes[1]], [["F/x.png", "F/y.png"], "F|idea\n![[x.png]]\n![[y.png]]"], "a file imported by the first try isn't imported again");
    imports.length = 0;
    await p.runQuickCapture("G", "idea", [f], false, imported);
    __eq([imports, notes[2]], [["G/x.png"], "G|idea\n![[x.png]]"], "another folder picked: imported there, and the note goes there");
  }

  // L199: a note deleted while its edit window was open.
  {
    const said: string[] = []; setNotifySink({ show: (m: any) => { said.push(m.message); } } as any);
    const f = file("S/gone.md"); let there = false;
    const v: any = Object.create(StashpadView.prototype);
    Object.assign(v, { titleForNode: () => "Gone", isObscured: () => false, coveredWhenRead: new WeakSet(), app: { vault: { read: async () => { throw new Error("ENOENT"); }, getAbstractFileByPath: () => (there ? f : null) } } });
    let out: unknown; try { out = await v.writeEditedBody({ id: "g", file: f }, "x", "new text"); } catch { out = "threw"; }
    there = true; try { await v.writeEditedBody({ id: "g", file: f }, "x", "new text"); } catch { /* old code */ }
    setNotifySink(null);
    __eq([out, said.length, /was deleted/.test(said[0] ?? ""), /couldn't be read/.test(said[1] ?? "")], [false, 2, true, true], "saving a deleted note says so and keeps the window's text");
  }

  // L230: "add to note" finds its note after a rename or a move.
  {
    const v: any = Object.create(StashpadView.prototype); const f = file("S/new name.md"); let at: any = f;
    v.app = { vault: { getAbstractFileByPath: (p: string) => (p === f.path ? at : null) } };
    const t = { id: "t", label: "T", path: "S/old name.md", folder: "S", mode: "append", file: f };
    const now = (): unknown[] => { const r = v.appendTargetNow?.(t) ?? t; return [r.path, r.folder]; };
    __eq(now(), ["S/new name.md", "S"], "renamed: its path now");
    f.path = "R/new name.md";
    __eq(now(), ["R/new name.md", "R"], "moved: its folder too (attached files go there)");
    at = null;
    __eq(now(), ["S/old name.md", "S"], "deleted: as it was bound, so the send says it's gone");
  }
}
await run();
export {};
