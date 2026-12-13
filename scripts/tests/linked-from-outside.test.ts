// Run via `node scripts/tests/run.mjs`.
// Phase 2 (l) round 2, 0.653.1: linkedFromOutside, asked by
// trashNotesAndAttachments (every delete's Redo, a merge's Redo) before it
// trashes an attachment. A delete kept an attachment another note shared, but
// its Redo trashed every attachment the deleted notes embedded, shared or not.
import { linkedFromOutside } from "../../src/trash";

const assert = (globalThis as any).__assert as (c: boolean, m: string) => void;
const eq = (globalThis as any).__eq as (a: unknown, b: unknown, m: string) => void;

const resolved: Record<string, Record<string, number> | undefined> = {
  "F/a.md": { "F/_attachments/shared.png": 1, "F/_attachments/only-a.png": 1 },
  "F/b.md": { "F/_attachments/shared.png": 2, "F/c.md": 1 },
  "F/c.md": undefined,
  "G/elsewhere.md": { "F/_attachments/also-elsewhere.png": 1 },
  "F/d.md": { "F/_attachments/also-elsewhere.png": 1 },
};
const out = linkedFromOutside(resolved, ["F/_attachments/shared.png", "F/_attachments/only-a.png", "F/_attachments/also-elsewhere.png"], new Set(["F/a.md", "F/d.md"]));
assert(out.has("F/_attachments/shared.png"), "an attachment a surviving note (b) embeds is linked from outside");
assert(!out.has("F/_attachments/only-a.png"), "one only a deleted note embeds is not");
assert(out.has("F/_attachments/also-elsewhere.png"), "a note in another folder counts too");
eq(linkedFromOutside(resolved, [], new Set()).size, 0, "no targets, nothing linked");
// Every linker deleted: free to trash.
eq([...linkedFromOutside(resolved, ["F/_attachments/shared.png"], new Set(["F/a.md", "F/b.md"]))], [], "shared only among deleted notes");
