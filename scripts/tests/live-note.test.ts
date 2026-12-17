/* Undo on the board and in Focus after a rename that came by sync (0.696.1, T3122). */
import { goneNotes, liveNote, type NoteFinder } from "../../src/live-note";
import { invalidateIndexRows, defaultIndexState } from "../../src/aggregate-index";

declare const __eq: (a: unknown, b: unknown, m: string) => void;

const file = (path: string) => ({ path }) as never as import("obsidian").TFile;
const old = file("F/one-abc123.md"), now = file("F/uno-abc123.md");
const finder = (there: object[], cached: object | null, onDisk: object | null = null): NoteFinder & { read: number } => {
  const me = {
    read: 0,
    app: { vault: { getAbstractFileByPath: (p: string) => there.find((f) => (f as { path: string }).path === p) ?? null } } as never,
    resolveNoteFileInFolder: (folder: string, id: string) => folder === "F" && id === "abc123" ? cached as never : null,
    findNoteFileOnDisk: async (folder: string, id: string) => { me.read++; return folder === "F" && id === "abc123" ? onDisk as never : null; },
  };
  return me;
};
const path = async (f: NoteFinder, id: string | null = "abc123"): Promise<string | null> => (await liveNote(f, old, "F", id))?.path ?? null;

__eq(await path(finder([old], now)), old.path, "still there: the same file, whatever has the id");
__eq(await path(finder([now], now)), now.path, "replaced by a synced rename: found by id");
const slow = finder([now], null, now);
__eq([await path(slow), slow.read], [now.path, 1], "not parsed yet: found on disk");
__eq(await path(finder([file(old.path)], null, null)), null, "another file at the old path isn't taken for it");
__eq([await path(finder([], null)), await path(finder([now], now), null)], [null, null], "gone, or no id to look for");
__eq([goneNotes(1, 1), goneNotes(1, 3), goneNotes(2, 3)], [
  "The note this changed isn't there anymore, so nothing was done.",
  "1 of the 3 notes this changed isn't there anymore and was skipped.",
  "2 of the 3 notes this changed aren't there anymore and were skipped.",
], "what it says");

const st = defaultIndexState();
const rev = st.rowsRev;
st.rowsCache = [];
invalidateIndexRows(st);
__eq([st.rowsCache, st.rowsRev === rev], [null, false], "a read in flight can tell that its rows went stale");
