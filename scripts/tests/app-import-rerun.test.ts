/* Pure tests for buildAppImport's re-run guard (src/stashpad-app-importer.ts),
 * Phase 2 review (n) round 1 (0.653.9): H1 misparenting after an unused
 * grouping parent was dropped; M2 section roots dropped on a delta import. */
import { buildAppImport, DEFAULT_APP_IMPORT_OPTIONS } from "../../src/stashpad-app-importer";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const parentOf = (r: ReturnType<typeof buildAppImport>, sid: string): string => {
  const n = r.notes.find((x) => x.sourceId === sid);
  if (!n) return "MISSING";
  if (n.parentIndex === null) return "ROOT";
  const p = r.notes[n.parentIndex];
  return p.sourceId || `syn:${p.sectionRoot}`;
};

// H1: an orphan section (synthetic parent) whose only note is already here.
{
  const raw = [
    { id: "O1", text: "orphan one", children: [], root: "ORPHAN", specialType: null },
    { id: "HOME", text: "", children: ["A", "B"], root: "HOME", specialType: "HOME" },
    { id: "A", text: "Alpha", children: ["A1"] },
    { id: "B", text: "Bravo", children: [] },
    { id: "A1", text: "Alpha child", children: [] },
  ];
  const opts = { ...DEFAULT_APP_IMPORT_OPTIONS, roots: ["HOME", "ORPHAN"] as any, groupOrphans: true, sectionParents: true };
  const second = buildAppImport(raw, opts, new Set(["O1"]));
  __eq(parentOf(second, "A1"), "A", "H1: A1 stays under A");
  __eq(parentOf(second, "A"), "HOME", "H1: A stays under the HOME section");
  __eq(parentOf(second, "B"), "HOME", "H1: B stays under the HOME section");
  __eq(second.notes.some((n) => n.synthetic), false, "H1: the empty orphan group is dropped");
  __eq(second.notes.every((n, i) => n.parentIndex === null || n.parentIndex < i), true, "H1: every parent precedes its child");
  __eq(second.stats.alreadyImported, 1, "H1: one note counted as already imported");
}

// M2: delta import where the section roots are already here.
{
  const raw = [
    { id: "HOME", text: "", children: ["A"], root: "HOME", specialType: "HOME" },
    { id: "A", text: "Alpha", children: [] },
    { id: "TRASH", text: "", children: ["T1", "T2"], root: "TRASH", specialType: "TRASH" },
    { id: "T1", text: "deleted one", children: [] },
    { id: "T2", text: "deleted two", children: [] },
  ];
  const opts = { ...DEFAULT_APP_IMPORT_OPTIONS, roots: ["HOME", "TRASH"] as any, sectionParents: true };
  const second = buildAppImport(raw, opts, new Set(["HOME", "A", "TRASH", "T1"]));
  __eq(parentOf(second, "T2"), "TRASH", "M2: a new Trash note stays under the Trash section");
  __eq(second.notes.find((n) => n.sourceId === "TRASH")?.sectionRoot, "TRASH", "M2: Trash section root kept for reuse");
  __eq(second.notes.some((n) => n.sourceId === "HOME"), false, "M2: an already-imported section with nothing new is dropped");
  __eq(second.notes.some((n) => n.sourceId === "A" || n.sourceId === "T1"), false, "M2: already-imported notes skipped");
  __eq(second.stats.alreadyImported, 2, "M2: section roots are not counted as skipped notes");
}

// ---- Phase 2 review (n) round 2 (0.653.16) H2: a new child of an existing note goes under it ----
{
  const raw = [
    { id: "HOME", text: "", children: ["A"], root: "HOME", specialType: "HOME" },
    { id: "A", text: "Alpha", children: ["A1", "A2"] },
    { id: "A1", text: "old child", children: [] },
    { id: "A2", text: "NEW child", children: ["A2a"] },
    { id: "A2a", text: "grandchild", children: [] },
  ];
  for (const sp of [true, false]) {
    const r = buildAppImport(raw, { ...DEFAULT_APP_IMPORT_OPTIONS, roots: ["HOME"] as any, sectionParents: sp }, new Set(["HOME", "A", "A1"]));
    const a2 = r.notes.find((n) => n.sourceId === "A2")!;
    __eq([a2.parentIndex, a2.existingParentSourceId], [null, "A"], `sectionParents ${sp}: A2 under the existing A`);
    __eq(parentOf(r, "A2a"), "A2", `sectionParents ${sp}: grandchild under the new A2`);
    __eq(r.notes.some((n) => n.sourceId === "A" || n.sourceId === "A1"), false, `sectionParents ${sp}: existing notes skipped`);
  }
}
