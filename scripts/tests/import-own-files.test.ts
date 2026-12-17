/* 0.695.2: attachments written as plain text come along, and the files Stashpad
 * adds to an OKF export aren't imported as notes. */
(globalThis as any).window ??= globalThis;
import { fakeApp } from "./fake-app";
import { attachmentList } from "../../src/attachment-refs";
import { ImportService } from "../../src/import-service";
import { buildOkfBundleFiles } from "../../src/okf-export";
import { isOkfOwnFile } from "../../src/secure-leftovers";
import { importFromFileMap } from "../../src/stash-package";
import { TFile } from "obsidian";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const te = new TextEncoder(), td = new TextDecoder();

async function run(): Promise<void> {
  __eq([attachmentList(["a", 1]), attachmentList(" a.png "), attachmentList(""), attachmentList(null), attachmentList(3)], [["a", 1], ["a.png"], [], [], []], "attachments as a list");

  const f = fakeApp(); const a = f.app as any;
  f.mkdirs("S"); f.putText("S/n-n1.md", "---\nid: n1\nparent: __root__\ncreated: 2026-01-01T00:00:00Z\n---\nHello\n");
  const own = Object.fromEntries((await buildOkfBundleFiles(a, [a.vault.getAbstractFileByPath("S/n-n1.md") as TFile], "S", new Set(["n1"]))).filter((e) => /^(index|_okf)\.md$/.test(e.name)).map((e) => [e.name, td.decode(e.data)]));
  __eq(Object.keys(own).sort(), ["_okf.md", "index.md"], "an OKF export has both");
  __eq([isOkfOwnFile("index.md", own["index.md"]), isOkfOwnFile("_okf.md", own["_okf.md"]), isOkfOwnFile("_okf.md", own["_okf.md"].replace(/\n/g, "\r\n"))], [true, true, true], "recognised as Stashpad's");
  __eq([isOkfOwnFile("other.md", own["_okf.md"]), isOkfOwnFile("_okf.md", `${own["_okf.md"]}\nmine`), isOkfOwnFile("_okf.md", "# About this bundle\n"), isOkfOwnFile("_okf.md", "")], [false, false, false, false], "one with the user's own text isn't");

  { // a dropped folder: the unpacked export, plus a note with plain-text attachments
    const s: any = Object.create(ImportService.prototype);
    let n = 0;
    Object.assign(s, { plugin: { app: a, settings: {}, mintNoteId: () => `new${++n}` }, claimedIds: new Map(), suppress: () => undefined, uniquePath: async (d: string, x: string) => `${d}/${x}`, datePrefix: () => "" });
    f.mkdirs("D/Old/Drop");
    for (const [name, text] of Object.entries(own)) f.putText(`D/Old/Drop/${name}`, text);
    f.putText("D/Old/Drop/pic.md", "---\nid: p9\nattachments: photo.png\n---\nPic\n");
    const made: string[] = [];
    const dropped = a.vault.getAbstractFileByPath("D/Old/Drop");
    dropped.children = [...dropped.children]; // the same objects each time, as in Obsidian
    await s.buildNotesFromArchive(dropped, "D", "top", made, new Set(), [], []);
    __eq([made.length, f.fm(made[0]).attachments], [1, ["photo.png"]], "only the note comes in, with its attachment");
  }
  { // the import folder
    const s: any = Object.create(ImportService.prototype); const moved: string[] = [];
    Object.assign(s, { plugin: { app: a }, suppressed: new Map(), suppress: (x: string) => s.suppressed.set(x, 1), isDropInboxLooseFile: (x: TFile) => !s.suppressed.has(x.path), fromInbox: new Map(), pending: new Map(), arm: () => undefined, move: async (x: TFile, to: string) => { moved.push(x.path); await a.vault.adapter.rename(x.path, to); } });
    f.mkdirs("D/_imports");
    for (const [name, text] of [["_okf.md", own["_okf.md"]], ["index.md", own["index.md"]], ["mine.md", "Mine"]]) {
      f.putText(`D/_imports/${name}`, text);
      const at = a.vault.getAbstractFileByPath(`D/_imports/${name}`); at.parent.parent = a.vault.getAbstractFileByPath("D");
      await Promise.all([s.importDropInboxFile(at), s.importDropInboxFile(at)]); // two events for one file
    }
    __eq(moved, ["D/_imports/mine.md"], "Stashpad's own files stay in the import folder; another is taken once");
  }
  { // a bundle
    const note = (id: string, att: string) => te.encode(`---\nid: ${id}\nparent: __root__\nattachments: ${att}\n---\n${id}\n`);
    const g = fakeApp(); g.mkdirs("D");
    const r = await importFromFileMap(g.app as any, {
      "manifest.json": te.encode(JSON.stringify({ stashSchema: 1, rootIds: [] })), "attachments/in.png": te.encode("IN"),
      "notes/a.md": note("a", "in.png"), "notes/b.md": note("b", '"[[S/_attachments/gone.png]]"'), "notes/c.md": note("c", "[]"),
    }, "D", new Set(), { stripReserved: true });
    __eq(r.notePaths.map((p) => g.fm(p).attachments), [["[[D/_attachments/in.png]]"], ["[[S/_attachments/gone.png]]"], []], "plain text in a bundle: follows its file, else stays as written");
  }
}
await run();
