// 0.663.2 (review lows L16, L19, L25, L36, L48): cross-vault copies, dropped
// folders, attachment lists after a date rename, and the shared state file.
(globalThis as any).window ??= globalThis;
import StashpadPlugin from "../../src/main";
import { isStagedPath } from "../../src/cross-vault-folder";
import { readDroppedTree } from "../../src/dropped-folders";
import { renamedEntry } from "../../src/date-prefix-rename";
import { liveVault, note } from "./live-vault";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

// L48: only a folder Stashpad staged is ever read from the clipboard's path.
__eq(["/v/A/_exports/xv-20261214120000-ab12", "C:\\v\\A\\_exports\\xv-20261214120000-ab12\\"].map(isStagedPath), [true, true], "staged folders");
__eq(["/Users/you/Documents", "/v/_exports/xv-1/../../../Documents", "/v/A/_exports", "/v/A/_exports/other", "//host/share/x", ""].map(isStagedPath),
  [false, false, false, false, false, false], "anything else");

// L25: a note selected with its own reply is carried once.
{
  const v = liveVault();
  v.put("A/p.md", note({ id: "pppppp", parent: "__root__" }));
  v.put("A/c.md", note({ id: "cccccc", parent: "pppppp" }));
  v.put("A/g.md", note({ id: "gggggg", parent: "cccccc" }));
  v.put("A/o.md", note({ id: "oooooo", parent: "__root__" }));
  const pl: any = Object.create(StashpadPlugin.prototype);
  Object.defineProperty(pl, "app", { value: v.app });
  for (const order of [["cccccc", "pppppp", "oooooo"], ["pppppp", "cccccc", "oooooo", "pppppp"]]) {
    const s = await pl.crossVaultSet("A", order);
    __eq([s.rootNotes.map((n: any) => n.id), s.allDescendants.map((n: any) => n.id).sort()], [["pppppp", "oooooo"], ["cccccc", "gggggg"]], "each note once, under its topmost selected note");
  }
  const s = await pl.crossVaultSet("A", []);
  __eq([s.rootNotes.length, s.allDescendants.length], [0, 0], "nothing selected");
}

// L19: what couldn't be read is named, the rest comes through.
{
  const file = (name: string, ok = true): any => ({ name, isFile: true, isDirectory: false, file: (yes: any, no: any) => (ok ? yes({ name }) : no(new Error("EIO"))) });
  const dir = (name: string, batches: any[][], breaks = false): any => ({ name, isFile: false, isDirectory: true, createReader: () => { let i = 0; return { readEntries: (yes: any, no: any) => (i < batches.length ? yes(batches[i++]) : breaks ? no(new Error("EIO")) : yes([])) }; } });
  const t = await readDroppedTree([dir("top", [[file("a"), file("bad", false)], [dir("sub", [[file("b")]], true)]]), file("loose"), file("lost", false)]);
  __eq(t.unread.sort(), ["lost", "top/bad", "top/sub"], "the unreadable ones by path");
  __eq([t.dirs[0].files.map((f) => f.name), t.dirs[0].dirs[0].files.map((f) => f.name), t.looseFiles.map((f) => f.name)], [["a"], ["b"], ["loose"]], "the rest is there");
  __eq((await readDroppedTree([dir("ok", [[file("a")]])])).unread, [], "all read: nothing to say");
}

// L36: an entry follows the file it means.
{
  const r = [{ from: "A/_attachments/2026 pic.png", to: "A/_attachments/pic.png" }];
  const no = () => false;
  __eq(renamedEntry("2026 pic.png", r, "A", no), "pic.png", "a bare name, the note's own folder");
  __eq(renamedEntry("_attachments/2026 pic.png", r, "A", no), "_attachments/pic.png", "with its folder");
  __eq(renamedEntry("A/_attachments/2026 pic.png", r, "A", no), "A/_attachments/pic.png", "a full path");
  __eq(renamedEntry("2026 pic.png", r, "B", () => true), "2026 pic.png", "a same-named file elsewhere still has its name");
  __eq(renamedEntry("other/2026 pic.png", r, "B", no), "other/2026 pic.png", "another folder's path isn't touched");
  __eq(renamedEntry("2026 pic.png", r, "A", () => true), "pic.png", "the note's own file, though another folder has one too");
  const two = [{ from: "A/_attachments/x.png", to: "A/_attachments/1-x.png" }, { from: "B/_attachments/x.png", to: "B/_attachments/2-x.png" }];
  __eq([renamedEntry("x.png", two, "A", no), renamedEntry("x.png", two, "B", no), renamedEntry("x.png", two, "C", no)], ["1-x.png", "2-x.png", "x.png"], "two renamed alike: each note its own, a third is left alone");
}

