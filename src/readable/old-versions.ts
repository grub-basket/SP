import type { ReadableKind } from "./types";
import { storedVersions } from "./stored-versions";
import { notes } from "./version-files";

/** Saved versions of notes locked before 0.653.46, which left them readable (T3139). */
export const oldVersions: ReadableKind = {
  id: "old-versions",
  heading: "Earlier versions of notes locked by an older Stashpad",
  why: "Until version 0.653.46, locking a note left its earlier versions readable. Encrypt puts them into the locked note.",
  count: (n) => `earlier versions of ${notes(n)} locked by an older Stashpad`,
  find: (plugin, look) => storedVersions(plugin, look, "old"),
};
