/* RL-8: an input that interprets what's typed says how it reads it. */
import { inWords, readList, readSearch } from "../../src/typed-reading";
import { parseSearchQuery } from "../../src/note-picker";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

__eq([inWords([]), inWords(["a"]), inWords(["a", "b", "c"])], ["", "a", "a, b and c"], "joined");
const num = (s: string) => (/^\d+$/.test(s) ? `${s} minutes` : null);
__eq(readList("5, 10", num), { text: "→ 5 minutes and 10 minutes" }, "all understood");
__eq(readList("5, x, 5, x", num), { text: "→ 5 minutes. Left out: “x”", bad: true }, "one left out, once");
__eq(readList("x", num), { text: "Not understood: “x”", bad: true }, "none understood");
__eq([readList(" , ", num), readList("", num, { empty: "the row is hidden" })], [{ text: "" }, { text: "→ the row is hidden" }], "empty");
__eq(readList("5 6", num, { split: /[\s,]+/, lead: "every " }), { text: "→ every 5 minutes and 6 minutes" }, "own separator and lead");

const day = (ms: number) => { const d = new Date(ms); return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}${d.getHours() ? ` ${d.getHours()}h` : ""}`; };
const r = (q: string) => { const p = parseSearchQuery(q); return readSearch(p.filters, p.unread, day); };
__eq(r("plain words"), { text: "" }, "no filter, nothing said");
__eq(r("milk after: 2026-01-05 before: 2026-02-01"), { text: "→ from 2026-1-5, before 2026-2-1" }, "a range");
__eq(r("after: 2026-01-05 before: 2026-02-01 milk"), { text: "→ from 2026-1-5, no date understood after “before:”", bad: true }, "words after a date make it no date: said, not silent");
// (the test moment has no startOf, so `on:` gets its filters by hand)
const jan5 = new Date(2026, 0, 5).getTime(), at3 = new Date(2026, 0, 5, 15).getTime();
__eq(readSearch({ in: "shop list", on: { start: jan5, end: jan5 + 86_400_000 } }, [], day), { text: "→ under “shop list”, on 2026-1-5" }, "a day, under a note");
__eq(readSearch({ on: { start: at3 - 60_000, end: at3 + 60_000 } }, [], day), { text: "→ at 2026-1-5 15h" }, "a moment");
__eq(r("before: [nonsense]"), { text: "→ no date understood after “before:”", bad: true }, "a date that isn't one");
__eq([r("before: "), r("before: []")], [{ text: "" }, { text: "" }], "still typing");
__eq(r("before: 2026-01-05 before: junk"), { text: "→ before 2026-1-5, no date understood after “before:”", bad: true }, "a second one that isn't a date");
__eq(r("in: [notes before: monday]"), { text: "→ under “notes before: monday”" }, "a filter's name inside a note's name");
