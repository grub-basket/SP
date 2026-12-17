/* Unsent drafts follow a renamed folder (0.653.39, phase 2 review (m) round 12 M1). */
import { remapDrafts } from "../../src/draft-remap";
import { mergeDraftsNewest } from "../../src/draft-tombstones";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const remap = (p: string | null | undefined): string | null => (p === "A/Old" ? "A/New" : p?.startsWith("A/Old/") ? "A/New" + p.slice(5) : null);
const d = (id: string, folder: string, extra = {}) => ({ id, folder, text: id, created: 1, modified: 10, device: "x", kind: "new" as const, ...extra });
const drafts = {
  a: d("a", "A/Old", { replyTo: { id: "r", title: "R", path: "A/Old/r.md" } }),
  b: d("b", "A/Old/Sub", { kind: "edit", edit: { id: "e", path: "A/Old/Sub/e.md", title: "E", openMd: "" } }),
  c: d("c", "A/Older"),
};
const r = remapDrafts({ drafts, append: { "A/Old": { path: "A/Old/t.md", folder: "A/Old", mode: "append" }, B: { path: "A/Old/t.md", folder: "A/Old" } }, sent: { "A/Old": ["old"], "A/New": ["new"], B: ["b"] } }, remap)!;
__eq([r.drafts.a.folder, r.drafts.a.replyTo?.path, r.drafts.b.folder, r.drafts.b.edit?.path], ["A/New", "A/New/r.md", "A/New/Sub", "A/New/Sub/e.md"], "folder, reply and edited note follow");
__eq([r.drafts.c === drafts.c, r.drafts.a.modified, r.drafts.a.text], [true, 11, "a"], "another folder's draft is untouched; a moved one is 1 ms newer");
__eq(r.append, { B: { path: "A/New/t.md", folder: "A/New" }, "A/New": { path: "A/New/t.md", folder: "A/New", mode: "append" } }, "append targets: key and target");
__eq(r.sent, { "A/New": ["new"], B: ["b"] }, "the new path's own entry stays");
__eq(remapDrafts(r, remap), null, "a second pass changes nothing");
__eq(remapDrafts({}, remap), null, "no drafts at all");
// 0.664.6: the target note alone moved, or was only renamed.
const note = (to: string) => remapDrafts({ append: { A: { path: "A/x.md", folder: "A" } } }, (p) => (p === "A/x.md" ? to : null))?.append.A;
__eq([note("B/x.md"), note("A/y.md")], [{ path: "B/x.md", folder: "B" }, { path: "A/y.md", folder: "A" }], "the target's folder is where its note is");
const typedThere = { a: { ...drafts.a, text: "typed on the phone", modified: 500 } };
__eq(mergeDraftsNewest(r.drafts, typedThere).a.text, "typed on the phone", "text typed elsewhere since still wins");
__eq(mergeDraftsNewest(drafts, r.drafts).a.folder, "A/New", "another device takes the new folder");

// 0.653.41 (phase 2 review (m) round 13 M4): a window that writes later follows the folder.
{
  const { followMoves } = await import("../../src/draft-remap");
  __eq(followMoves("A/Old", [["A/Old", "A/New"], ["A", "B"]]), "B/New", "renamed, then its parent");
  __eq(followMoves("A/Old/Sub", [["A/Old", "A/New"], ["A/Old/Sub", "A/New/Sub"]]), "A/New/Sub", "Obsidian's own event per inner folder changes nothing");
  __eq(followMoves("A/Older", [["A/Old", "A/New"]]), "A/Older", "a name that only starts the same");
  __eq(followMoves("X", [["X", "Y"], ["Y", "X"]]), "X", "there and back");
}
