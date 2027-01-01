/** 0.711.0: several locks in one action. They share what was read of each folder,
 *  and what stays readable after them is said once, at the end. */
import type StashpadPlugin from "./main";
import { FolderReader } from "./encryption-ops";
import { notify } from "./notify";
import { staysReadableMessage, stillReadableMessage, type NoteElsewhere } from "./stashpad-notes";

/** What one lock left: see staysReadableMessage. `folder` as a whole: the notes
 *  there that a lock of the folder can't take, under a locked note or not. */
interface Left { folder: string; under: readonly NoteElsewhere[]; copies: readonly NoteElsewhere[]; whole: boolean }

export class LockBatch {
  private readers = new Map<string, FolderReader>();
  private left: Left[] = [];
  private said = new Set<string>();
  constructor(private plugin: StashpadPlugin) {}

  reader(folder: string): FolderReader {
    const at = folder.replace(/\/+$/, "");
    let r = this.readers.get(at);
    if (!r) this.readers.set(at, r = new FolderReader(this.plugin.app, at));
    return r;
  }

  /** False when `message` was said for an earlier one of them. */
  first(message: string): boolean {
    const isFirst = !this.said.has(message);
    this.said.add(message);
    return isFirst;
  }

  leaves(folder: string, under: readonly NoteElsewhere[], copies: readonly NoteElsewhere[], whole = false): void {
    this.left.push({ folder: folder.replace(/\/+$/, ""), under, copies, whole });
  }

  /** Until it's dismissed. Without the files a later lock did take. */
  async say(): Promise<void> {
    const there = new Set<string>(), a = this.plugin.app.vault.adapter;
    for (const n of this.left.flatMap((l) => [...l.under, ...l.copies])) if (await a.exists(n.path).catch(() => true)) there.add(n.path);
    const still = (l: readonly NoteElsewhere[]): NoteElsewhere[] => l.filter((n) => there.has(n.path));
    const left = this.left.map((l) => ({ ...l, under: still(l.under), copies: still(l.copies) })).filter((l) => l.under.length + l.copies.length);
    this.left = [];
    if (!left.length) return;
    if (left.length === 1 && !left[0].whole) { notify(staysReadableMessage(left[0].folder, left[0].under, left[0].copies), 0); return; }
    const once = (l: readonly NoteElsewhere[]): NoteElsewhere[] => [...new Map(l.map((n) => [n.path, n])).values()];
    const copies = once(left.flatMap((l) => l.copies)), second = new Set(copies.map((n) => n.path));
    const under = once(left.flatMap((l) => l.under)).filter((n) => !second.has(n.path));
    notify(stillReadableMessage(new Set(left.map((l) => l.folder)).size === 1 ? left[0].folder : null, under, copies), 0);
  }
}

/** Does `work`, then says what its locks left, also when it stopped with an error. */
export async function inLockBatch<T>(plugin: StashpadPlugin, work: (batch: LockBatch) => Promise<T>): Promise<T> {
  const batch = new LockBatch(plugin);
  try { return await work(batch); } finally { await plugin.links.clear(); await batch.say(); }
}
