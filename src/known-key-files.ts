/** 0.683.0: what THIS device remembers about each folder's key file, kept in its
 *  local storage (never synced): the last file it confirmed with the folder's own
 *  key, and the changes it made that no other device has built on yet. Nothing in
 *  it is secret: it's the same text as the key file next to the notes.
 *
 *  Used to notice a key file that was put back or altered (key-file-seal.ts), and
 *  a change here that another device's later one replaced. Pure: storage comes in. */
import { laterFile, type StashKey } from "./folder-keystore";
import { lineOf, type OwnKeyChange, type OwnKeyChangeKind } from "./key-file-seal";

export interface KnownKeyStorage { load(name: string): unknown; save(name: string, value: unknown): void }

const FILES = "stashpad-known-key-files";
const CHANGES = "stashpad-own-key-changes";
/** Before the path of a folder that was deleted (no path has a line break). */
const GONE = "gone\n";
const MAX_FOLDERS = 300;
const MAX_CHANGES = 12;

/** What to do with a key file that opened (pure, for tests). `known`: the latest
 *  file of this key whose signature checks (or, when there's none, the last
 *  unsigned one confirmed here).
 *  - "take": believe it;
 *  - "warn": its signature is wrong, and no signed file is known to hold it to:
 *    it's used, but never remembered or passed on (0.683.1);
 *  - "forged": not made with the folder's key, while a file that was is known;
 *  - "old": an earlier file than the known one. */
export function judgeKeyFile(file: StashKey, verdict: "ok" | "bad" | "none", known: StashKey | null): "take" | "warn" | "forged" | "old" {
  if (known && JSON.stringify(known) === JSON.stringify(file)) return "take";
  if (known?.sig !== undefined) return verdict !== "ok" ? "forged" : laterFile(known, file) ? "old" : "take";
  if (verdict === "bad") return "warn";
  // A signed file is always later than an unsigned one, whatever the numbers say.
  return known && verdict === "none" && laterFile(known, file) ? "old" : "take";
}

export class KnownKeyFiles {
  private files: Map<string, StashKey>;
  private changes: Map<string, OwnKeyChange[]>;
  constructor(private io: KnownKeyStorage) {
    this.files = this.read(FILES, (v): v is StashKey => {
      const k = v as StashKey | null;
      return !!k && k.v === 1 && typeof k.keyId === "string" && Array.isArray(k.slots) && k.slots.every((s) => !!s && typeof s.wrapped === "string" && typeof s.id === "string");
    });
    this.changes = this.read(CHANGES, (v): v is OwnKeyChange[] => Array.isArray(v)
      && v.every((c: OwnKeyChange | null) => !!c && typeof c.keyId === "string" && typeof c.rev === "number" && typeof c.what === "string"));
  }
  private read<T>(name: string, ok: (v: unknown) => v is T): Map<string, T> {
    const m = new Map<string, T>();
    try {
      const raw = this.io.load(name);
      if (raw && typeof raw === "object" && !Array.isArray(raw)) for (const [f, v] of Object.entries(raw)) if (ok(v)) m.set(f, v);
    } catch { /* none remembered */ }
    return m;
  }
  /** Storage that won't take it (full): still remembered until a restart. */
  private store(name: string, m: Map<string, unknown>): void {
    while (m.size > MAX_FOLDERS) m.delete(m.keys().next().value as string);
    try { this.io.save(name, Object.fromEntries(m)); } catch (e) { console.warn("[Stashpad] couldn't remember a folder's key file on this device", e); }
  }

  /** The last confirmed file of key `keyId` in `folder`. */
  get(folder: string, keyId: string): StashKey | null {
    const k = this.files.get(folder);
    return k && k.keyId === keyId ? k : null;
  }

  /** The last confirmed file in `folder`, whatever its key id: that field can be
   *  altered without the key, so a file on disk naming another id may still be
   *  an old file of this same key (the caller checks it with the key). */
  any(folder: string): StashKey | null { return this.files.get(folder) ?? null; }

  /** The last confirmed files of key `keyId` in other folders; no folder for one
   *  that was deleted (it may have been `folder` itself). */
  sameKeyElsewhere(folder: string, keyId: string): [string | null, StashKey][] {
    return [...this.files].filter(([f, k]) => f !== folder && k.keyId === keyId).map(([f, k]) => [f.startsWith(GONE) ? null : f, k]);
  }

  /** 0.683.6: Obsidian reported `folder` deleted. What comes under that name next
   *  may be another folder (a duplicate renamed on another device), so what's
   *  remembered for it, and for the folders in it, no longer judges that name. */
  deleted(folder: string): void {
    const gone = [...this.files].filter(([f]) => f === folder || f.startsWith(`${folder}/`));
    for (const [f, k] of gone) { this.files.delete(f); this.files.delete(GONE + f); this.files.set(GONE + f, k); }
    if (gone.length) this.store(FILES, this.files);
    const mine = [...this.changes.keys()].filter((f) => f === folder || f.startsWith(`${folder}/`));
    for (const f of mine) this.changes.delete(f);
    if (mine.length) this.store(CHANGES, this.changes);
  }

  /** `sk` is confirmed. Returns what this device had changed and `sk` undoes. */
  confirm(folder: string, sk: StashKey, rev: number): OwnKeyChangeKind[] {
    if (JSON.stringify(this.files.get(folder)) !== JSON.stringify(sk)) {
      this.files.delete(folder);                        // newest last, for the cap
      this.files.set(folder, sk);
      this.store(FILES, this.files);
    }
    const mine = this.changes.get(folder);
    if (!mine) return [];
    const same = mine.filter((c) => c.keyId === sk.keyId);
    if (same.length && rev <= Math.max(...same.map((c) => c.rev))) return [];   // still the newest one
    this.changes.delete(folder);
    this.store(CHANGES, this.changes);
    const line = lineOf(sk);
    return [...new Set(same.filter((c) => !line.includes(c.rev)).map((c) => c.what))];
  }

  /** This device wrote `sk`; `what` it changed, or null for a new key. */
  wrote(folder: string, sk: StashKey, rev: number, what: OwnKeyChangeKind | null): void {
    this.confirm(folder, sk, rev);
    if (!what) return;
    const mine = (this.changes.get(folder) ?? []).filter((c) => c.keyId === sk.keyId);
    this.changes.delete(folder);
    this.changes.set(folder, [...mine, { keyId: sk.keyId, rev, what }].slice(-MAX_CHANGES));
    this.store(CHANGES, this.changes);
  }

  /** A folder was renamed or moved here; everything inside it goes along. What was
   *  remembered under the new name was about a folder that's gone (0.683.5). */
  move(from: string, to: string): void {
    for (const [name, m] of [[FILES, this.files], [CHANGES, this.changes]] as [string, Map<string, unknown>][]) {
      const moved = [...m].filter(([f]) => f === from || f.startsWith(`${from}/`));
      const stale = [...m.keys()].filter((f) => f === to || f.startsWith(`${to}/`));
      if (!moved.length && !stale.length) continue;
      for (const f of stale) m.delete(f);
      for (const [f] of moved) m.delete(f);
      for (const [f, v] of moved) m.set(to + f.slice(from.length), v);
      this.store(name, m);
    }
  }

  /** The folder's key is gone (its encryption was removed). */
  forget(folder: string): void {
    const had = this.files.delete(folder), gone = this.files.delete(GONE + folder);
    if (had || gone) this.store(FILES, this.files);
    if (this.changes.delete(folder)) this.store(CHANGES, this.changes);
  }
}
