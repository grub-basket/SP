// Run via `node scripts/tests/run.mjs`.
// 0.678.0: the preview lists the same files as the note's row, and a link to a
// page of a PDF (`doc.pdf#page=2`) is that PDF.
import { indexOfRef, pageOfRef, splitAttachments } from "../../src/attachment-refs";
import { mediaItemName, mediaItemsFor } from "../../src/media-viewer";
declare const __eq: (a: unknown, b: unknown, m: string) => void;

__eq(splitAttachments("a ![[p.png]] b [[d.pdf]] [[Note]] ![[Other]] ![[p.png|200]] [[x.canvas|board]]"),
  { text: "a [[p.png]] b [[d.pdf]] [[Note]] ![[Other]] [[p.png|200]] [[x.canvas|board]]", attachments: ["p.png", "d.pdf", "x.canvas"] },
  "embeds and plain file links are listed once each; notes aren't");
__eq(splitAttachments("[[d.pdf#page=2]] [[n.md]] [[ ]]").attachments, ["d.pdf#page=2"], "a part of a file keeps its page; .md and blank links aren't files");

__eq(["#page=2", "#page=12&x=1", "#x=1&page=3", "#page=0", "#Heading", "", "#page=2x"].map(pageOfRef), [2, 12, 3, null, null, null, null], "pages");

// Like Obsidian's: nothing is found with the `#page=2` on.
const files: Record<string, { path: string }> = { "d.pdf": { path: "A/d.pdf" }, "A/d.pdf": { path: "A/d.pdf" }, "odd#1.png": { path: "odd#1.png" } };
const app = { metadataCache: { getFirstLinkpathDest: (p: string) => files[p] ?? null } } as any;
const items = mediaItemsFor(app, ["gone.zip#x", "d.pdf#page=2", "d.pdf", "odd#1.png"], "n.md");
__eq(items.map((i) => [i.link, i.path, i.file?.path ?? null, i.page ?? null]), [
  ["gone.zip#x", "gone.zip", null, null],
  ["d.pdf#page=2", "d.pdf", "A/d.pdf", 2],
  ["d.pdf", "d.pdf", "A/d.pdf", null],
  ["odd#1.png", "odd#1.png", "odd#1.png", null],
], "one item per link, in order, each found without its page");
__eq(items.map(mediaItemName), ["gone.zip", "d.pdf (page 2)", "d.pdf", "odd#1.png"], "names");

__eq(indexOfRef(items, "d.pdf", "A/d.pdf"), 2, "the one written the same way wins");
__eq(indexOfRef(items, "A/d.pdf", "A/d.pdf"), 1, "else the first showing that file");
__eq(indexOfRef(items, "gone.zip", null), -1, "a missing file isn't matched to another missing one");
