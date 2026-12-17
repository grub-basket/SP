// 0.653.58 (review (r) r1 M4): a ticked checkbox maps to its own line, or to none.
import { toggleTask, toggleTaskInBody } from "../../src/body-tasks";

const at = (text: string, ordinal: number, drawn: number): string | null => toggleTask(text.split("\n"), ordinal, drawn)?.line ?? null;

const callout = "> [!todo] Plan\n> - [ ] inside callout\n\n- [ ] pay rent";
__eq(at(callout, 0, 2), "> - [x] inside callout", "a task in a callout is its own line");
__eq(at(callout, 1, 2), "- [x] pay rent", "and the one after it too");
const marks = "- [/] started\n- [ ] pay rent\n- [x] done";
__eq([0, 1, 2].map((i) => at(marks, i, 3)), ["- [ ] started", "- [x] pay rent", "- [ ] done"], "a custom mark counts, and unticks");
const fenced = "- [ ] a\n```\n- [ ] not a task\n~~~\n```\n> ```\n> - [ ] nor this\n> ```\n1. [ ] b\n* [x] c";
__eq([0, 1, 2].map((i) => at(fenced, i, 3)), ["- [x] a", "1. [x] b", "* [ ] c"], "code blocks don't count");
__eq(at("- [x](https://example.com)\n- [ ] b", 0, 1), "- [x] b", "a link isn't a task");
__eq(at("- [ ]\n- [ ] b", 0, 1), "- [x] b", "an empty task that isn't drawn is skipped");
__eq(at("- [ ]\n- [ ] b", 1, 2), "- [x] b", "and counted when it is");
__eq(at("- [ ] a\n- [ ] b", 0, 3), null, "more boxes than lines: nothing is written");
__eq(at("- [ ] a\n- [ ] b", 0, 1), null, "fewer boxes than lines: nothing is written");
__eq(at("- [ ] a", 4, 1), null, "no such box");
__eq(toggleTask(["x", "  - [ ] a"], 0, 1), { index: 1, line: "  - [x] a", checked: true }, "index and new state");

// 0.691.3 (T3208): in a whole body, nothing but that line changes.
__eq(toggleTaskInBody("a\r\n- [ ] b\r\nlast\n- [x] c", 0, 2), { body: "a\r\n- [x] b\r\nlast\n- [x] c", index: 1, was: "- [ ] b", now: "- [x] b", checked: true }, "Windows line endings stay");
__eq(toggleTaskInBody("a\r\n- [ ] b\r\nlast\n- [x] c", 1, 2)?.body, "a\r\n- [ ] b\r\nlast\n- [ ] c", "and a last line without one");
__eq(toggleTaskInBody("- [ ] b", 0, 2), null, "no match: nothing to write");
