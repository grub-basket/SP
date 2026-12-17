/** 0.709.0 (RL-14): readable content that belongs to something encrypted. Each
 *  kind of it is one file in this folder: a `ReadableKind` that finds its items and
 *  says what can be done with them. list.ts asks them all; section.ts draws them. */
import type StashpadPlugin from "../main";
import type { LockedFile } from "../locked-files";

/** Done (null), or a line saying what wasn't and why. "": the folder wasn't
 *  unlocked (cancelled, or it has no password, which was said then). */
export type Outcome = string | null;

export interface ReadableItem {
  /** Stays the same from one look to the next. */
  key: string;
  /** What to call it. Never the name of a note that's locked or covered. */
  what: string;
  /** The folder it belongs to. */
  where: string;
  /** More about this one, after what the kind says. */
  note?: string;
  /** How many notes, files or drafts it stands for. */
  size: number;
  /** What exactly it stands for. Changed since it was shown: nothing is removed.
   *  Kept in memory only. */
  mark?: string;
  /** Being dealt with without asking: in the list, not in the message at startup. */
  quiet?: boolean;
  open?: { label: string; run(): void | Promise<void> };
  encrypt?: { label?: string; run(): Promise<Outcome> };
  /** `warn`: what is lost, said before anything goes. */
  remove?: { label: string; warn: string; run(): Promise<Outcome> };
}

export interface ReadableKind {
  id: string;
  /** Over its items in the list, and why they're there. */
  heading: string;
  why: string;
  /** For the message at startup: "2 replies to locked notes". */
  count(n: number): string;
  find(plugin: StashpadPlugin, look: Look): Promise<ReadableItem[]>;
}

/** What every kind asks about, worked out once per look. No note is read for it. */
export interface Look {
  locked: readonly LockedFile[];
  /** Note id → the locked files that say they hold it. */
  holds: ReadonlyMap<string, readonly LockedFile[]>;
  /** Readable notes: id → paths. */
  notes: ReadonlyMap<string, readonly string[]>;
  /** The Stashpad folders. */
  folders: readonly string[];
  /** Folders encrypted as a whole: their names are known, not what's in them. */
  whole: readonly string[];
}
