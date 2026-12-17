/** What the vault's locked files say they hold, from their sidecars (0.709.0; it
 *  was inside history-sweep.ts). A sidecar is read again only when it changed. */
import { TFile, type App } from "obsidian";
import { readId } from "./id-service";
import { inNoteTree } from "./types";

export interface LockedFile {
  /** The `.stashenc`. */
  blob: string;
  /** The folder it's in. */
  dir: string;
  rootId: string | null;
  /** The note it was under. */
  parentId: string | null;
  /** The notes it says it holds. */
  ids: string[];
  /** False: made before 0.653.48, which didn't write down `ids`. */
  listed: boolean;
  /** How many notes it holds. */
  count: number;
  /** A whole ordinary folder, or one file of another kind: no notes by id. */
  raw: boolean;
  /** The folder it holds all of, when it's a whole ordinary folder. */
  whole: string | null;
  /** A deleted note, in the encrypted trash. */
  deleted: boolean;
}

type Said = Omit<LockedFile, "blob" | "dir"> | null; // null: not encrypted

function said(text: string, dir: string): Said {
  const m = JSON.parse(text) as Record<string, unknown> | null;
  if (!m || typeof m !== "object" || m.encrypted === false) return null;
  const listed = Array.isArray(m.ids);
  const of = m.kind === "rawfolder" ? (typeof m.originalFolder === "string" ? m.originalFolder : dir).replace(/^\/+|\/+$/g, "") : "";
  return {
    rootId: readId(m.rootId) || null, parentId: readId(m.parentId) || null, listed,
    ids: listed ? (m.ids as unknown[]).filter((x): x is string => typeof x === "string" && !!x) : [],
    count: typeof m.count === "number" ? m.count : 1,
    // A single file of one has the same kind, with the file's name as its title.
    whole: of && m.title === of.split("/").pop() ? of : null,
    raw: m.kind === "rawfolder" || m.kind === "rawtrash", deleted: m.kind === "deleted",
  };
}

/** Can a note be in there that it doesn't name? */
export const leavesOut = (l: LockedFile): boolean => !l.raw && l.count > (l.listed ? l.ids.length : 1);

export class LockedFiles {
  private seen = new Map<string, { mtime: number; said: Said }>();
  /** The last time round: how many couldn't be read, so aren't in what it gave. */
  unread = 0;
  constructor(private app: App) {}

  async all(): Promise<LockedFile[]> {
    const out: LockedFile[] = [], here = new Set<string>();
    let unread = 0;
    for (const f of this.app.vault.getFiles()) {
      if (f.extension !== "stashmeta") continue;
      // The locked file itself must be here: a left-over sidecar holds nothing.
      const blob = f.path.replace(/stashmeta$/, "stashenc");
      if (!this.app.vault.getAbstractFileByPath(blob)) continue;
      here.add(f.path);
      const dir = blob.slice(0, Math.max(0, blob.lastIndexOf("/")));
      let s = this.seen.get(f.path);
      if (!s || s.mtime !== f.stat.mtime) {
        try { s = { mtime: f.stat.mtime, said: said(await this.app.vault.adapter.read(f.path), dir) }; } catch { unread++; continue; }
        this.seen.set(f.path, s);
      }
      if (s.said) out.push({ blob, dir, ...s.said });
    }
    for (const p of [...this.seen.keys()]) if (!here.has(p)) this.seen.delete(p);
    this.unread = unread;
    return out;
  }

  /** 0.711.1: can the note `id` be in a locked file of the Stashpad folder `folder`
   *  (or of a plain subfolder; not its archive or trash)? Asked before a note that
   *  names it as its parent loses it for good, so a file that can't be read, or
   *  doesn't say all it holds, counts. `known`: locked files this device has on its
   *  list (the vault's can be a moment behind). `except`: the one being opened. */
  async mayHold(id: string, folder: string, known: readonly string[] = [], except?: string): Promise<boolean> {
    const told = new Map((await this.all()).map((l) => [l.blob, l]));
    const blobs = new Set([...this.app.vault.getFiles().filter((f) => f.extension === "stashenc").map((f) => f.path), ...known]);
    for (const blob of blobs) {
      if (blob === except || !inNoteTree(folder, blob)) continue;
      const l = told.get(blob);
      if (l ? l.ids.includes(id) || l.rootId === id || leavesOut(l) || (!l.raw && !l.listed && !l.rootId)
        : await this.app.vault.adapter.exists(blob).catch(() => true)) return true;
    }
    return false;
  }
}
