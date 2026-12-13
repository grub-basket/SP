// Run via `node scripts/tests/run.mjs`.
// Phase 2 (k), 0.653.0: yamlScalar, the value written on a text-built
// `parent:` / `created:` / `id:` line of a new note (createNoteUnder, Clone /
// Fork). They were written bare: `@smith2020` broke the whole frontmatter,
// `#a` read back as null, a hand-edited `a: b` broke it and `x # y` was cut.
import { parseYaml } from "obsidian";
import { yamlScalar } from "../../src/types";
import { readId } from "../../src/id-service";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const back = (v: string): unknown => {
  try { return (parseYaml(`k: ${yamlScalar(v)}\nnext: 1\n`) as Record<string, unknown>).k; }
  catch (e) { return `PARSE ERROR: ${(e as Error).message.split("\n")[0]}`; }
};

// Every value reads back as the same text.
for (const v of ["@smith2020", "#a", "a: b", "x # y", "null", "True", "yes", "~", "a:", "quo\"te", "back\\slash", "[list]", "{map}", "*alias", "&anchor", "!tag", "%dir", "- dash", "? q", "|", ">", "'single'", " lead", "trail ", "", "tab\there"]) {
  eq(back(v), v, `round-trips ${JSON.stringify(v)}`);
}
// Ordinary values stay bare, exactly as before (no churn in new notes).
for (const v of ["abc123", "__root__", "2026-01-01T00:00:00.000Z", "x7k2qa", "a-b_c.d"]) {
  eq(yamlScalar(v), v, `bare ${v}`);
  eq(String(back(v)), v, `and reads back ${v}`);
}
// 0.653.1: number-shaped values are quoted, so they read back as the same
// text: e-notation ids came back as other numbers (or Infinity), a leading
// zero was dropped. All-digit ids too (numeric-id-quote.ts's convention).
for (const v of ["123456", "234e5", "22e527", "2E3", "0123", "1.50", "0x1f", "0o17", "93e638"]) {
  eq(back(v), v, `number-shaped ${v} round-trips as text`);
  eq(readId(back(v)), v, `and readId gives ${v}`);
}
// Not number-shaped: still bare.
for (const v of ["2e3a", "e5", "1-2", "12ab34"]) eq(yamlScalar(v), v, `bare ${v}`);
// The next key survives: the old bare write of `x # y` cut the value, and `a: b` broke the block.
eq((parseYaml(`created: ${yamlScalar("x # y")}\nid: n1\n`) as Record<string, unknown>).id, "n1", "the key after it is still read");
assert(yamlScalar("@smith2020").startsWith("\""), "a reserved first character is quoted");
