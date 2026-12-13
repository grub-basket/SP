/* moved-links.ts (0.653.37, phase 2 review (n) round 10 M3): a dropped folder's
 * notes follow its attachments into the destination. */
import { movedPathOf, remapMovedLinks } from "../../src/moved-links";
import { withLinks } from "../../src/drafts";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const moved = new Map([["_attachments/x.png", "S/_attachments/x.png"], ["_attachments/sub/a b.pdf", "S/_attachments/sub/a b-1.pdf"]]);
const none = (): boolean => false;
const map = (t: string, exists: (p: string) => boolean = none): string => remapMovedLinks(t, moved, exists);

__eq(map("![[B/_attachments/x.png]]"), "![[S/_attachments/x.png]]", "the folder's own path");
__eq(map("![[S/archive/_imported/Dec 11/B/_attachments/x.png|300]] and [[_attachments/x.png#p|see]]"),
  "![[S/_attachments/x.png|300]] and [[S/_attachments/x.png#p|see]]", "archived path, size, heading and label kept");
__eq(map("[f](B/_attachments/sub/a%20b.pdf#page=2) ![i](<B/_attachments/sub/a b.pdf>)"),
  "[f](S/_attachments/sub/a%20b-1.pdf#page=2) ![i](<S/_attachments/sub/a b-1.pdf>)", "markdown links, encoded and angled; renamed on a clash");
__eq(map("![[x.png]] [[Note]] [w](https://e.com/_attachments/x.png) ![[B/_attachments/y.png]]"),
  "![[x.png]] [[Note]] [w](https://e.com/_attachments/x.png) ![[B/_attachments/y.png]]", "bare names, notes, web addresses and files that didn't move stay");
__eq(map("![[Other/_attachments/x.png]]", (p) => p === "Other/_attachments/x.png"), "![[Other/_attachments/x.png]]", "a file that's still there stays");
__eq(movedPathOf("B/_attachments/x.png", moved, none), "S/_attachments/x.png", "a plain path (attachments property)");
__eq(remapMovedLinks("[[a/b]]", new Map(), none), "[[a/b]]", "nothing moved");

__eq(withLinks("", ["![[a]]"]), "![[a]]\n", "links into an empty draft");
__eq(withLinks("text", ["![[a]]", "![[b]]"]), "text\n![[a]]\n![[b]]\n", "each on its own line");
