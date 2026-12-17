/** 0.685.0 (L249): the unsent text of a secure folder's new-note box, kept on
 *  this device, encrypted with the folder's own key (it replaces Q7-A, "never
 *  on disk": the person asked for it, so a rename, a lock or a crash doesn't
 *  lose it).
 *
 *  One `.stashsec` file per folder in the plugin's folder, not in the secure
 *  folder: nothing extra shows up or syncs there, and Replace key has nothing to
 *  encrypt again (an older key still opens it, and it's written with the new one
 *  as soon as the folder opens). Its name holds the key id, this device and a
 *  number made from the folder's path, never the path itself; the path is inside,
 *  encrypted. Pure: the adapter comes in. */
import { decodeSecureNote, encodeSecureNote, type SecureKey, type SecureNoteHeader } from "./secure-note-format";

export interface SecureDraftFiles {
  exists(p: string): Promise<boolean>;
  mkdir(p: string): Promise<void>;
  list(p: string): Promise<{ files: string[] }>;
  readBinary(p: string): Promise<ArrayBuffer>;
  writeBinary(p: string, d: ArrayBuffer): Promise<void>;
  remove(p: string): Promise<void>;
}

/** `current`: it's this folder's own file, written with the key it has now. */
export interface SecureDraftRead { text: string; current: boolean }

const ID = "unsent-text", MARK = "stashpadUnsentFrom";
const safe = (s: string): string => s.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
/** FNV-1a: tells two folders with one key (a duplicate) apart. */
const hash = (s: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h.toString(36);
};

export class SecureDrafts {
  /** One write at a time per file. */
  private chains = new Map<string, Promise<unknown>>();
  /** folder → the files its text was last loaded from, when not its own. */
  private cameFrom = new Map<string, string>();
  /** `folderThere`: is there still a secure folder at this path? */
  constructor(private a: SecureDraftFiles, private dir: () => string, private device: () => string, private folderThere: (folder: string) => Promise<boolean>) {}

  private path(folder: string, keyId: string): string { return `${this.dir()}/${safe(keyId)}-${safe(this.device())}-${hash(folder)}.stashsec`; }

  /** Keep `text` for `folder`; none (or only spaces) removes the file. Throws
   *  when it isn't there afterwards as written. Then the files it replaces go,
   *  or their older text would come back later: an older key's, the one it was
   *  loaded from, and the one under `was`, the folder's name before a rename. */
  save(folder: string, key: SecureKey, text: string, was = folder): Promise<void> {
    const old = [...(key.previous ?? []).map((k) => this.path(folder, k.keyId)), ...(was !== folder ? [this.path(was, key.keyId)] : [])];
    const path = this.path(folder, key.keyId);
    const prev = this.chains.get(path) ?? Promise.resolve();
    // Sealed now: the caller may zero its key once it has waited for this.
    const k: SecureKey = { keyId: key.keyId, dek: key.dek.slice() };
    const run = prev.catch(() => { /* its own caller's */ }).then(async () => {
      try {
        if (!this.dir()) throw new Error("there's no folder for it");
        const drop = async (): Promise<void> => {
          const from = this.cameFrom.get(folder);
          for (const p of from ? [...old, from] : old) if (p !== path && await this.a.exists(p)) await this.a.remove(p);
          this.cameFrom.delete(folder);
        };
        if (!text.trim()) { if (await this.a.exists(path)) await this.a.remove(path); await drop(); return; }
        const now = new Date().toISOString();
        const header: SecureNoteHeader = { v: 1, id: ID, parent: "__root__", created: now, title: "", tags: [], links: [], attachments: [], fm: { [MARK]: folder } };
        const bytes = await encodeSecureNote({ header, body: text }, k);
        if (!(await this.a.exists(this.dir()))) await this.a.mkdir(this.dir());
        await this.a.writeBinary(path, bytes.slice().buffer);
        const back = new Uint8Array(await this.a.readBinary(path));
        if (back.length !== bytes.length || !back.every((b, i) => b === bytes[i])) throw new Error("it didn't read back as written");
        await drop();
      } finally { k.dek.fill(0); }
    });
    this.chains.set(path, run);
    void run.catch(() => { /* the caller's */ }).finally(() => { if (this.chains.get(path) === run) this.chains.delete(path); });
    return run;
  }

  /** What was kept for `folder`: its own file, or one from a folder with the same
   *  key that isn't there any more (it was renamed or moved while Obsidian was
   *  closed). A folder that's still there keeps its own: this one is a duplicate. */
  async load(folder: string, key: SecureKey): Promise<SecureDraftRead | null> {
    const dir = this.dir();
    if (!dir || !(await this.a.exists(dir))) return null;
    const names = (await this.a.list(dir)).files;
    let moved: { text: string; p: string } | null = null;
    this.cameFrom.delete(folder);
    for (const keyId of [key.keyId, ...(key.previous ?? []).map((k) => k.keyId)]) {
      const own = this.path(folder, keyId), start = `${safe(keyId)}-${safe(this.device())}-`;
      const mine = names.filter((p) => (p.split("/").pop() ?? "").startsWith(start));
      mine.sort((x, y) => Number(y === own) - Number(x === own));
      for (const p of mine) {
        // 0.685.3: a file that can't be READ now throws: it isn't "nothing kept".
        const r = await decodeSecureNote(new Uint8Array(await this.a.readBinary(p)), key, { expectedNoteId: ID });
        if (!r.ok) continue;
        const from = r.value.header.fm[MARK];
        if (from === folder) return { text: r.value.body, current: p === own && keyId === key.keyId };
        if (moved === null && typeof from === "string" && !(await this.folderThere(from))) moved = { text: r.value.body, p };
      }
    }
    if (moved === null) return null;
    this.cameFrom.set(folder, moved.p);
    return { text: moved.text, current: false };
  }
}
