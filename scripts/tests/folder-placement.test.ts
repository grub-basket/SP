/* A deleted folder's place in the folder switcher comes back with the Undo
 * (0.693.0, T3229). */
import { putPlacementBack, takePlacement, type PlacementLists } from "../../src/folder-placement";

declare const __eq: (a: unknown, b: unknown, m: string) => void;
const start = (): PlacementLists => ({
  folderPanelPinned: ["A", "B", "B/Sub", "C"], folderPanelDownranked: ["D", "B/Low"], folderPanelHidden: ["Bee"],
  folderPanelPinnedAt: { A: 1, B: 5, "B/Sub": 3, C: 9 },
});
{
  const s = start(), taken = takePlacement(s, "B");
  __eq(s, { folderPanelPinned: ["A", "C"], folderPanelDownranked: ["D"], folderPanelHidden: ["Bee"], folderPanelPinnedAt: { A: 1, C: 9 } }, "the folder and those in it leave; one with a similar name stays");
  __eq(putPlacementBack(s, taken), true, "put back");
  const { folderPanelPinnedAt: at, ...lists } = s, { folderPanelPinnedAt: at0, ...lists0 } = start();
  __eq(lists, lists0, "the same places as before");
  __eq(Object.entries(at ?? {}).sort(), Object.entries(at0 ?? {}).sort(), "and the same pin order");
  __eq(putPlacementBack(s, taken), false, "a second Undo adds nothing");
}
{
  // Changes made between the delete and the Undo stay.
  const s = start(), taken = takePlacement(s, "B");
  s.folderPanelPinned = ["New"]; s.folderPanelHidden = [...(s.folderPanelHidden ?? []), "B"]; s.folderPanelPinnedAt = { New: 20 };
  putPlacementBack(s, taken);
  __eq([s.folderPanelPinned, s.folderPanelHidden, s.folderPanelPinnedAt], [["New", "B/Sub"], ["Bee", "B"], { New: 20, "B/Sub": 3 }], "a folder placed again keeps its new place, other pins stay");
}
__eq(takePlacement({}, "B"), [], "nothing to take from empty settings");
