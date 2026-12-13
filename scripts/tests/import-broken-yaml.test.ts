/* frontmatterHasIdLine (src/import-service.ts), Phase 2 review (n) round 1
 * (0.653.9): an existing note whose YAML doesn't parse is still a note, so the
 * importer must not archive it and re-create it under a fresh id. */
import { frontmatterHasIdLine } from "../../src/id-service";
import { splitForImport, splitFrontmatter } from "../../src/stash-package";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const broken = "---\nid: abc123\nparent: __root__\ntitle: Meeting: notes\n---\nBody\n";
__eq(Object.keys(splitFrontmatter(broken).fm).length, 0, "the YAML really doesn't parse (precondition)");
__eq(frontmatterHasIdLine(broken), true, "broken YAML with an id line");
__eq(frontmatterHasIdLine("---\r\nid: 42\r\n---\r\nx"), true, "CRLF, numeric id");
__eq(frontmatterHasIdLine("---\nid: \"x\"\n---\n"), true, "quoted id");
__eq(frontmatterHasIdLine("---\nid:\n---\nx"), false, "empty id");
__eq(frontmatterHasIdLine("---\nid: \"\"\n---\nx"), false, "empty quoted id");
__eq(frontmatterHasIdLine("---\ntitle: x\n---\nid: 5\n"), false, "id only in the body");
__eq(frontmatterHasIdLine("no frontmatter\nid: 5"), false, "no frontmatter");
__eq(frontmatterHasIdLine("---\n  id: 5\n---\n"), false, "nested id is not top level");

// 0.653.45 (review (n) round 14): an imported file loses nothing between its `---` lines.
for (const [text, why] of [["---\nMeeting notes\n---\nrest\n", "text between rules"], ["---\n- milk\n- eggs\n---\nrest\n", "a list between rules"], ["---\ntitle: Trip: plan\ntags: [work]\n---\nbody\n", "properties that don't parse"], ["---\n# Meeting notes\n---\nrest\n", "a heading between rules"], ["no block\n", "no block"]] as const)
  __eq(splitForImport(text), { fm: {}, body: text }, why + ": all kept as text");
__eq(splitForImport("---\ntitle: Trip\n---\nbody\n"), { fm: { title: "Trip" }, body: "body\n" }, "ordinary properties");
__eq(splitForImport("---\n---\nbody\n").fm, {}, "an empty block");
