// 0.692.1 (T3234): ||hidden text|| in the rows that show a note's own text.
import { rawSpoilerParts, spoilerParts } from "../../src/spoilers";

const show = (t: string): string => rawSpoilerParts(t).map((p) => (p.hidden ? `[${p.text}]` : p.text)).join("");
__eq(show("the code is ||1234|| ok"), "the code is [1234] ok", "hidden");
__eq(show("||a|| and ||b||\n||c||"), "[a] and [b]\n[c]", "several, on several lines");
__eq(show("run `a || b || c` now ||x||"), "run `a || b || c` now [x]", "inline code stays");
__eq(show("``a ` || b || ``"), "``a ` || b || ``", "also in double backticks");
__eq(show("```\nif (a || b || c)\n```\n||x||"), "```\nif (a || b || c)\n```\n[x]", "a code block stays");
__eq(show("a ||open\nstill|| b"), "a ||open\nstill|| b", "not across lines, as when it's drawn");
__eq(show("| a || b |\n\nend"), "| a || b |\n\nend", "one pair of bars is no spoiler");
__eq(rawSpoilerParts("a\n\nb"), [{ text: "a\n\nb", hidden: false }], "plain text in one piece, blank lines kept");
__eq(spoilerParts("a ||b|| c").map((p) => p.hidden), [false, true, false], "the drawn kind");
