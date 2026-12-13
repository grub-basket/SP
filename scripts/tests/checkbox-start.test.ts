/* A link titled "X" isn't a ticked checkbox (0.653.37, phase 2 review (m) round 11 M1). */
import { CHECKBOX_START, isCheckboxLine, hasMixedCheckboxLines, isAllCheckboxLines } from "../../src/text-importer";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

for (const t of ["[X](https://x.com/me)", "- [X](https://x.com/me)", "[x][ref]", "[x]: https://e.com", "[](u)", "[ ](u)"]) __eq(isCheckboxLine(t), false, `a link, not a task: ${t}`);
for (const [t, rest] of [["[x] done", "done"], ["- [ ] buy milk", "buy milk"], ["[]milk", "milk"], ["* [X] (urgent) call", "(urgent) call"], ["[ ] [site](u)", "[site](u)"]] as const) {
  __eq(isCheckboxLine(t), true, `a task: ${t}`);
  __eq(t.replace(CHECKBOX_START, ""), rest, `its text: ${t}`);
}
const links = "My links\n- [Instagram](https://i.com)\n- [X](https://x.com/me)\n- [Blog](https://b.com)";
__eq(hasMixedCheckboxLines(links), false, "a links list isn't split");
__eq(isAllCheckboxLines("- [X](a)\n- [x](b)"), false, "nor one of only X links");
