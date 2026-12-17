/* Files an import was told to leave alone (src/left-alone.ts) and prepending to a
 * note (src/note-prepend.ts), 0.653.43. */
import { LeftAlone } from "../../src/left-alone";
import { prependToBody } from "../../src/note-prepend";

declare const __assert: (c: boolean, m: string) => void;
declare const __eq: (a: unknown, b: unknown, m: string) => void;

const mem = new Map<string, unknown>();
const store = { loadLocalStorage: (k: string) => mem.get(k) ?? null, saveLocalStorage: (k: string, v: unknown) => { if (v === null) mem.delete(k); else mem.set(k, v); } };
const a = new LeftAlone(store);
a.add(["X/a.md", "X/b.txt", "X/sub/c.md", "Y/d.md"]);
__assert(a.has("X/a.md") && !a.has("X/z.md"), "remembers by path");
__assert(new LeftAlone(store).has("X/b.txt"), "survives a restart");
a.forget("X/a.md");
__assert(!new LeftAlone(store).has("X/a.md"), "forgotten when the file is gone");
a.prune("X", (p) => p !== "X/b.txt");
__eq([a.has("X/b.txt"), a.has("X/sub/c.md"), a.has("Y/d.md")], [false, true, true], "prune: only missing files directly in the folder");
a.forgetFolder("X");
__eq([a.has("X/sub/c.md"), a.has("Y/d.md")], [false, true], "forgetFolder takes everything under it");
a.forget("Y/d.md");
__assert(!mem.has(LeftAlone.KEY), "nothing stored when empty");
// 0.695.0 (T3131): a new name is followed
a.add(["X/a.md", "X/dir", "X/sub/c.md"]);
__eq([a.moved("X/a.md", "X/b.md", false), a.has("X/a.md"), a.has("X/b.md")], [true, false, true], "renamed in its folder: still left alone");
__eq([a.moved("X/b.md", "Y/b.md", false), a.has("Y/b.md")], [false, false], "moved to another folder: a new arrival");
__eq([a.moved("X/q.md", "X/r.md", false), a.has("X/r.md")], [false, false], "one it wasn't told about");
a.add(["X/b.md", "X/c.md"]);
__eq([a.moved("X/c.md", "N/c.md", true), a.moved("X", "N", false), a.moved("X/b.md", "N/b.md", true)], [true, false, true], "its folder was renamed: whichever comes first");
__eq([a.has("N/b.md"), a.has("N/c.md"), a.has("N/dir"), a.has("N/sub/c.md"), a.has("X/b.md")], [true, true, true, true, false], "all of it goes along");
a.forgetFolder("N");
__assert(!mem.has(LeftAlone.KEY), "and nothing of the old names stays");
const many = new LeftAlone(store);
many.add(Array.from({ length: LeftAlone.MAX + 5 }, (_, i) => `M/${i}`));
__eq([many.has("M/4"), many.has("M/5")], [false, true], "bounded, newest kept");
const broken = new LeftAlone({ loadLocalStorage: () => { throw new Error("x"); }, saveLocalStorage: () => { throw new Error("x"); } });
broken.add(["a/b"]);
__assert(broken.has("a/b"), "works without storage for this session");

// prependToBody
__eq(prependToBody("---\nid: a\n---\nold\n", "new"), "---\nid: a\n---\nnew\n\nold\n", "LF");
__eq(prependToBody("---\r\nid: a\r\n---\r\nold\r\n", "one\ntwo"), "---\r\nid: a\r\n---\r\none\r\ntwo\r\n\r\nold\r\n", "CRLF: the block stays closed");
__eq(prependToBody("---\nid: a\n---", "new"), "---\nid: a\n---\nnew\n\n", "closing fence is the last line");
__eq(prependToBody("---\nid: a\n---\n\n\nold", "new"), "---\nid: a\n---\nnew\n\nold", "blank lines after the block");
__eq(prependToBody("---\nt: a---b\nx: |\n  --- z\n---\nold", "new"), "---\nt: a---b\nx: |\n  --- z\n---\nnew\n\nold", "dashes inside a value don't close it");
__eq(prependToBody("plain", "new"), "new\n\nplain", "no frontmatter");
__eq(prependToBody("---\nid: a\nold text", "new"), null, "unclosed block: refuse");
__eq(prependToBody("---\n---\nold", "new"), "---\n---\nnew\n\nold", "empty block");
