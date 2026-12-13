/* edit-undo.ts (0.653.38): an undo takes back one edit, not what came after. */
import { undoListEdit, undoValueEdit, putKey, swapLine } from "../../src/edit-undo";
import { markMadeHere, madeHere, madeHereRenamed } from "../../src/local-arrivals";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

__eq(undoListEdit(["A", "bot"], ["A"], ["A", "bot"]), ["A"], "untouched since: back to before");
__eq(undoListEdit(["bot"], undefined, ["bot"]), undefined, "no list before");
__eq(undoListEdit(["A", "bot", "Bob"], ["A"], ["A", "bot"]), ["A", "Bob"], "Bob, added since, stays");
__eq(undoListEdit(["bot", "Bob"], undefined, ["bot"]), ["Bob"], "with no list before either");
__eq(undoListEdit(["B", "C", "D"], ["A", "C"], ["B", "C"]), ["A", "C", "D"], "merge A into B: A back in its place, D stays");
__eq(undoListEdit(["B", "D"], ["A", "B"], ["B"]), ["A", "B", "D"], "a merge that dropped a duplicate");
__eq(undoListEdit(["A", "C"], ["A", "C"], ["B", "C"]), ["A", "C"], "already undone: no second A");
__eq(undoListEdit(["B", "D"], "A", "B"), ["A", "D"], "a single assignee that became a list");
__eq(undoListEdit("B", "A", "B"), "A", "a single assignee");
__eq(undoListEdit([], ["A"], ["A", "bot"]), [], "emptied since: A isn't brought back");
__eq(undoValueEdit("bot", undefined, "bot"), undefined, "author back to none");
__eq(undoValueEdit("Cat", "Ann", "bot"), "Cat", "an author set since stays");
const fm: Record<string, unknown> = { a: 1 }; putKey(fm, "a", undefined); putKey(fm, "b", 2); __eq(fm, { b: 2 }, "putKey");

const T = "- [x] milk", U = "- [ ] milk";
__eq(swapLine(`one\n${T}\ntwo`, 1, T, U), `one\n${U}\ntwo`, "the line where it was");
__eq(swapLine(`new\npara\none\n${T}\ntwo\nBob's`, 1, T, U), `new\npara\none\n${U}\ntwo\nBob's`, "moved by text above; the rest stays");
__eq(swapLine(`${T}\n${T}`, 1, T, U), `${T}\n${U}`, "two the same: the one in place");
__eq(swapLine(`x\n${T}\n${T}`, 0, T, U), null, "two the same, neither in place");
__eq(swapLine(`- [x] oat milk`, 0, T, U), null, "edited since");
__eq(swapLine(`a\r\n${T}\r\nb`, 1, T, U), `a\r\n${U}\r\nb`, "Windows line endings kept");

markMadeHere("F/a.md", 1000);
__eq([madeHere("F/a.md", 2000), madeHere("F/b.md", 2000), madeHere("F/a.md", 1000 + 2 * 3600_000)], [true, false, false], "made here, for an hour");
madeHereRenamed("F/a.md", "F/b.md");
__eq([madeHere("F/a.md", 2000), madeHere("F/b.md", 2000)], [false, true], "follows a rename");
