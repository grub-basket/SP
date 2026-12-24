/** 0.721.0: Draft history. A second, quieter store of what's typed in the
 *  composer. Nothing in it comes back by itself: it's read only when the person
 *  opens the Draft history window (draft-history-modal.ts).
 *
 *  One small file per entry, in a folder per device (a dot folder, which
 *  Obsidian Sync doesn't carry). So a write is only ever one entry long, and a
 *  removed entry's text is really gone from the file system's view. An entry is
 *  written when about WRITE_AFTER characters changed, or when the box is left.
 *
 *  Text that grows or gets small edits stays ONE entry; a big deletion followed
 *  by other text starts a new one, so the earlier version survives. A sent
 *  text's entries go once its note is saved.
 *
 *  Folders with a key (password-protected and secure): each entry is encrypted
 *  with that key; the folder's name is inside too. With the key closed, or not
 *  known yet, nothing is written. INVARIANT: text of such a folder is never
 *  written readable; `keyFor` decides, and says "closed" when in doubt.
 *  Pure: files, keys and the clock come in. */
import { openJson, sealJson } from "./stash-crypto";
import { draftHasContent } from "./drafts";
import { isLeftoverOf, matchText } from "./draft-match";

export const WRITE_AFTER = 20, MAX_ENTRIES = 200, DAY_MS = 86_400_000;

export interface HistoryFiles {
  exists(p: string): Promise<boolean>;
  mkdir(p: string): Promise<void>;
  list(p: string): Promise<{ files: string[]; folders: string[] }>;
  read(p: string): Promise<string>;
  write(p: string, d: string): Promise<void>;
  remove(p: string): Promise<void>;
}
/** A folder's key now. `owner`: the folder the key belongs to (itself or a
 *  parent). "closed": it has one that can't be used now, or (`unknown`) that isn't
 *  known yet. */
export type HistoryKey = { state: "none" } | { state: "closed"; unknown?: boolean } | { state: "open"; keyId: string; dek: Uint8Array; owner: string };
export interface OpenKey { keyId: string; dek: Uint8Array }
export interface HistoryDeps {
  files: HistoryFiles;
  root: string;
  device(): string;
  now(): number;
  newId(): string;
  on(): boolean;
  days(): number;
  keyFor(folder: string): HistoryKey;
  /** The key with this id (a copy), when a folder that has it is open. `current`:
   *  the key its folder uses now, when that's another one (Replace key). */
  keyById(keyId: string): { dek: Uint8Array; current?: OpenKey } | null;
  /** The folder this key belongs to, or null. */
  folderOfKey(keyId: string): string | null;
}

interface PlainRec { id: string; started: number; saved: number; folder: string; text: string }
interface SealedRec { id: string; started: number; saved: number; keyId: string; data: string }
type Rec = PlainRec | SealedRec;
const isSealed = (r: Rec): r is SealedRec => "keyId" in r;

export interface HistoryItem { ids: string[]; folder: string; text: string; started: number; saved: number; locked: boolean }
export interface HistoryLocked { keyId: string; folder: string | null; ids: string[] }

/** What changed from `a` to `b`: characters taken out, and put in. */
export function changed(a: string, b: string): { removed: number; added: number; kept: number } {
  const max = Math.min(a.length, b.length);
  let p = 0; while (p < max && a[p] === b[p]) p++;
  let s = 0; while (s < max - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  return { removed: a.length - p - s, added: b.length - p - s, kept: p + s };
}
/** `b` is `a` written on (or lightly edited): the same entry. */
export function sameWriting(a: string, b: string): boolean {
  const c = changed(a, b);
  return c.removed <= WRITE_AFTER && c.kept * 2 >= a.length;
}
/** `older` needn't be kept next to `newer`: all of it is the beginning of that.
 *  Never by likeness: two notes that look alike are two notes. */
export function coveredBy(older: string, newer: string): boolean { return newer.trim().startsWith(older.trim()); }

/** One composer's writing. `saved`: what its entry holds (null: none yet).
 *  `broke`: a big part of that was taken out since, so what's typed next is
 *  something else, however much it looks like it. `keyed`: its folder had a key
 *  while this was typed, so it's never written readable, also not once the folder
 *  (and with it the key) is deleted. */
interface Slot { folder: string; text: string; id: string | null; saved: string | null; started: number; broke: boolean; keyed: boolean }

const what = (id: string, keyId: string): string => `stashpad-draft-history\0${id}\0${keyId}`;
const safe = (s: string): string => s.replace(/[^\w.-]+/g, "_") || "unknown";
const clean = (s: string): string => s.replace(/^\/+|\/+$/g, "");
const inside = (f: string, top: string): boolean => f === top || f.startsWith(`${top}/`);

export class DraftHistory {
  private recs = new Map<string, Rec>();
  private loaded: Promise<void> | null = null;
  private slots = new Map<object, Slot>();
  /** Every file change runs one after another. */
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private d: HistoryDeps) {}

  private dir(): string { return `${this.d.root}/${safe(this.d.device())}`; }
  private path(id: string): string { return `${this.dir()}/${id}.json`; }
  private queue<T>(job: () => Promise<T>): Promise<T> {
    const run = this.chain.then(async () => { await this.load(); return await job(); });
    this.jobs++;
    this.chain = run.catch((e: unknown) => { console.warn("[Stashpad] draft history", (e as Error)?.name ?? "error"); }).then(() => { this.jobs--; });
    return run;
  }
  private jobs = 0;
  /** A file change is under way or waits its turn; counts from the moment it's asked. */
  get unsaved(): boolean { return this.jobs > 0; }
  /** Resolves once what was asked so far is on disk. */
  settled(): Promise<void> { return this.chain.then(() => undefined); }

  private load(): Promise<void> {
    return this.loaded ??= this.readAll().catch((e: unknown) => { this.loaded = null; throw e; });
  }
  private async readAll(): Promise<void> {
    const f = this.d.files, mine = this.dir();
    if (!(await f.exists(this.d.root))) return;
    const oldest = this.d.now() - this.d.days() * DAY_MS;
    for (const dir of (await f.list(this.d.root)).folders) {
      const own = dir === mine || dir.split("/").pop() === mine.split("/").pop();
      for (const p of (await f.list(dir)).files) {
        if (!p.endsWith(".json")) continue;
        let raw: string;
        try { raw = await f.read(p); } catch { continue; }
        const r = parse(raw, (p.split("/").pop() ?? "").slice(0, -5));
        // Damaged (a write cut short), or past its days: also another device's,
        // brought here by some other sync.
        if (r ? r.saved < oldest : own) { try { await f.remove(p); } catch { /* the next start */ } continue; }
        if (own && r) this.recs.set(r.id, r);
      }
    }
  }

  /** Entries past their days go, even when nothing is typed or opened. */
  tidy(): Promise<void> { return this.queue(() => this.prune()).catch(() => { /* logged */ }); }

  // ---- typing ----
  /** `text` is in `slot`'s box, for `folder`. Called on every keystroke. */
  typed(slot: object, folder: string, text: string): void {
    if (!this.d.on()) { this.slots.delete(slot); return; }
    let s = this.slots.get(slot);
    if (s && s.folder !== folder) { this.write(s, 1); s = undefined; }
    const fresh = !s;
    if (!s) this.slots.set(slot, s = { folder, text, id: null, saved: null, started: this.d.now(), broke: false, keyed: false });
    if (fresh) this.keyOf(s, true);
    s.text = text;
    if (s.saved !== null && !sameWriting(s.saved, text)) s.broke = true;
    this.write(s, WRITE_AFTER);
  }
  /** The box is being left (or the app is): what it holds is written now. */
  flush(slot: object): void { const s = this.slots.get(slot); if (s) this.write(s, 1); }
  flushAll(): void { for (const s of this.slots.values()) this.write(s, 1); }
  release(slot: object): void { this.flush(slot); this.slots.delete(slot); }

  /** The key for what's in `s`; notes when its folder has one. */
  private keyOf(s: Slot, onlyLook = false): HistoryKey {
    const key = this.d.keyFor(s.folder);
    if (key.state === "open" || (key.state === "closed" && !key.unknown)) s.keyed = true;
    if (onlyLook && key.state === "open") key.dek.fill(0);
    return key.state === "none" && s.keyed ? { state: "closed" } : key;
  }
  private write(s: Slot, min: number): void {
    const { text, folder } = s;
    if (!this.d.on() || !draftHasContent(text)) return;
    if (s.saved === null) { if (text.length < min) return; }
    else {
      // Only taken out: the entry has all of it and more.
      const c = changed(s.saved, text);
      if (!c.added || c.removed + c.added < min) return;
    }
    const key = this.keyOf(s);
    if (key.state === "closed") return;
    if (s.id === null || s.saved === null || s.broke || !sameWriting(s.saved, text)) { s.id = this.d.newId(); s.started = this.d.now(); }
    const id = s.id, started = s.started, saved = this.d.now();
    s.saved = text; s.broke = false;
    void this.queue(async () => {
      let from = started;
      const older: string[] = [];
      if (!this.recs.has(id)) {
        // A new entry: does an earlier one hold it, or is it that one grown?
        const mine = new Set([...this.slots.values()].map((o) => o.id));
        for (const [r, t] of await this.readable(folder, key)) {
          if (mine.has(r.id)) continue;
          if (t !== text && coveredBy(text, t)) return;
          if (coveredBy(t, text)) { from = Math.min(from, r.started); older.push(r.id); }
        }
      }
      await this.put({ id, started: from, saved, folder, text }, key);
      for (const o of older) await this.drop(o);   // only once this one is there
      await this.prune();
    }).catch(() => { if (s.id === id) { s.id = null; s.saved = null; } }).finally(() => { if (key.state === "open") key.dek.fill(0); });
  }

  /** `text` of `folder` is in a note now: what led up to it isn't needed. */
  sent(folder: string, text: string): Promise<void> {
    const now = matchText(text), ids = new Set<string>();
    for (const s of this.slots.values()) {
      if (s.folder !== folder) continue;
      const led = (t: string | null): boolean => t !== null && draftHasContent(t) && (t === text || isLeftoverOf(matchText(t), now, false));
      // The box may hold the next note's first letters already: only its entry goes.
      const box = led(s.text);
      if (!box && !led(s.saved)) continue;
      if (s.id) ids.add(s.id);
      s.id = null; s.saved = null; s.broke = false;
      if (box) s.text = "";
    }
    const key = this.d.keyFor(folder);
    return this.queue(async () => {
      for (const id of ids) await this.drop(id);
      const open = new Set([...this.slots.values()].map((s) => s.id));
      for (const [r, t] of await this.readable(folder, key)) if (!open.has(r.id) && (coveredBy(t, text) || isLeftoverOf(matchText(t), now))) await this.drop(r.id);
    }).catch(() => { /* logged; it stays in the history */ }).finally(() => { if (key.state === "open") key.dek.fill(0); });
  }

  // ---- entries ----
  private async put(r: PlainRec, key: HistoryKey): Promise<void> {
    if (key.state === "closed") return;
    const rec: Rec = key.state === "none" ? r : { id: r.id, started: r.started, saved: r.saved, keyId: key.keyId,
      data: await sealJson({ folder: r.folder, under: under(r.folder, key.owner), text: r.text }, key.dek, what(r.id, key.keyId)) };
    await this.save(rec);
  }
  private async save(rec: Rec): Promise<void> {
    const f = this.d.files;
    for (const p of [this.d.root, this.dir()]) if (!(await f.exists(p))) await f.mkdir(p);
    await f.write(this.path(rec.id), JSON.stringify(rec));
    this.recs.set(rec.id, rec);
  }
  private async drop(id: string): Promise<void> {
    const p = this.path(id);
    if (await this.d.files.exists(p)) await this.d.files.remove(p);
    this.recs.delete(id);
  }
  private async prune(): Promise<void> {
    const oldest = this.d.now() - this.d.days() * DAY_MS;
    const all = [...this.recs.values()].sort((a, b) => b.saved - a.saved);
    for (const [i, r] of all.entries()) if (i >= MAX_ENTRIES || r.saved < oldest) await this.drop(r.id);
  }
  /** Null: it won't open with this key. The folder it's in now: where it was, if
   *  that still has this key, else the same place under the key's folder. */
  private async unseal(r: SealedRec, dek: Uint8Array): Promise<PlainRec | null> {
    const v = await openJson(r.data, dek, what(r.id, r.keyId)) as { folder?: unknown; under?: unknown; text?: unknown } | null;
    if (typeof v?.text !== "string" || typeof v.folder !== "string") return null;
    const key = this.d.keyFor(v.folder), there = key.state === "open" && key.keyId === r.keyId;
    if (key.state === "open") key.dek.fill(0);
    const top = there ? null : this.d.folderOfKey(r.keyId);
    const folder = top === null ? v.folder : typeof v.under === "string" && v.under ? `${top}/${v.under}` : top;
    return { id: r.id, started: r.started, saved: r.saved, folder, text: v.text };
  }
  /** `folder`'s entries that `key` can read, with their text. */
  private async readable(folder: string, key: HistoryKey): Promise<[Rec, string][]> {
    const out: [Rec, string][] = [];
    for (const r of [...this.recs.values()]) {
      if (!isSealed(r)) { if (r.folder === folder) out.push([r, r.text]); continue; }
      if (key.state !== "open" || r.keyId !== key.keyId) continue;
      const p = await this.unseal(r, key.dek);
      if (p && p.folder === folder) out.push([r, p.text]);
    }
    return out;
  }

  /** Everything, newest first: what can be read now, and per key what can't. */
  async list(): Promise<{ items: HistoryItem[]; locked: HistoryLocked[] }> {
    this.flushAll();
    await this.protect();
    return await this.queue(async () => {
      await this.prune();
      const items: HistoryItem[] = [], locked = new Map<string, HistoryLocked>();
      for (const r of [...this.recs.values()].sort((a, b) => b.saved - a.saved)) {
        let p: PlainRec | null = null;
        if (!isSealed(r)) {
          // Written before its folder had a password (it came by sync): encrypted at
          // the next unlock, and not shown while the folder is locked.
          const key = this.d.keyFor(r.folder);
          if (key.state === "open") key.dek.fill(0);
          if (key.state === "closed") {
            const l = locked.get(`\0${r.folder}`) ?? { keyId: "", folder: r.folder, ids: [] };
            l.ids.push(r.id); locked.set(`\0${r.folder}`, l);
            continue;
          }
          p = r;
        } else {
          const k = this.d.keyById(r.keyId);
          if (k) { p = await this.unseal(r, k.dek); wipe(k); }
          if (!p) {
            const l = locked.get(r.keyId) ?? { keyId: r.keyId, folder: this.d.folderOfKey(r.keyId), ids: [] };
            l.ids.push(r.id); locked.set(r.keyId, l);
            continue;
          }
        }
        const text = p.text, folder = p.folder;
        const twin = items.find((i) => i.folder === folder && (i.text.trim() === text.trim()));
        if (twin) twin.ids.push(p.id);
        else items.push({ ids: [p.id], folder, text, started: p.started, saved: p.saved, locked: isSealed(r) });
      }
      return { items, locked: [...locked.values()] };
    });
  }
  remove(ids: readonly string[]): Promise<void> {
    for (const s of this.slots.values()) if (s.id && ids.includes(s.id)) { s.id = null; s.saved = null; s.text = ""; }
    return this.queue(async () => { for (const id of ids) await this.drop(id); });
  }
  /** Every entry of this device, locked and damaged ones too. */
  clear(): Promise<void> {
    for (const s of this.slots.values()) { s.id = null; s.saved = null; s.text = ""; }
    return this.queue(async () => {
      if (await this.d.files.exists(this.dir())) for (const p of (await this.d.files.list(this.dir())).files) await this.d.files.remove(p);
      this.recs.clear();
    });
  }

  // ---- keys and folders ----
  /** A key was opened, made or replaced: readable entries of folders that have
   *  one are encrypted, and those under a replaced key move to the new one. */
  protect(): Promise<void> {
    return this.queue(async () => {
      for (const r of [...this.recs.values()]) {
        try {
          if (!isSealed(r)) {
            const key = this.d.keyFor(r.folder);
            if (key.state === "open") { await this.put(r, key); key.dek.fill(0); }
            continue;
          }
          const k = this.d.keyById(r.keyId);
          if (!k) continue;
          if (k.current) {
            const p = await this.unseal(r, k.dek);
            const owner = this.d.folderOfKey(k.current.keyId);
            if (p && owner !== null) await this.put({ ...p, folder: inside(p.folder, owner) ? p.folder : owner }, { state: "open", ...k.current, owner });
          }
          wipe(k);
        } catch { /* this one the next time */ }
      }
    });
  }
  /** Called with the key still there, right before it's closed: the last of what
   *  was typed is encrypted, and the text leaves memory. `owner` null: every key. */
  beforeLock(owner: string | null): void {
    for (const [slot, s] of [...this.slots]) {
      const key = this.d.keyFor(s.folder);
      if (key.state === "none") continue;
      if (key.state === "open") { key.dek.fill(0); if (owner !== null && key.owner !== owner) continue; }
      else if (owner !== null && !inside(s.folder, owner)) continue;
      this.write(s, 1);
      this.slots.delete(slot);
    }
  }
  /** Entries whose folder is here and locked: only its key can read them. */
  async lockedCount(): Promise<number> {
    return await this.queue(async () => this.lockedNow());
  }
  /** The same without waiting (after `lockedCount` or `takeOut`). */
  lockedNow(): number {
    return [...this.recs.values()].filter((r) => {
      if (!isSealed(r) || this.d.folderOfKey(r.keyId) === null) return false;
      const k = this.d.keyById(r.keyId);
      if (k) wipe(k);
      return !k;
    }).length;
  }
  /** Encryption is about to be removed: the encrypted entries as text (memory
   *  only). Give them to `putBack` once the keys are gone. */
  async takeOut(): Promise<{ rec: PlainRec; keyId: string }[]> {
    this.flushAll();
    return await this.queue(async () => {
      const out: { rec: PlainRec; keyId: string }[] = [];
      for (const r of this.recs.values()) {
        const k = isSealed(r) ? this.d.keyById(r.keyId) : null;
        if (!k || !isSealed(r)) continue;
        const rec = await this.unseal(r, k.dek);
        wipe(k);
        if (rec) out.push({ rec, keyId: r.keyId });
      }
      return out;
    });
  }
  /** Readable again, those whose key no folder has any more. */
  putBack(taken: readonly { rec: PlainRec; keyId: string }[]): Promise<void> {
    return this.queue(async () => {
      for (const { rec, keyId } of taken) {
        if (!this.recs.has(rec.id) || this.d.folderOfKey(keyId) !== null) continue;
        const key = this.d.keyFor(rec.folder);
        if (key.state !== "closed") await this.put(rec, key);
        if (key.state === "open") key.dek.fill(0);
      }
      for (const s of this.slots.values()) s.keyed = false;   // the folders that still have a key say so again
    });
  }
  /** Folders were renamed. An encrypted entry finds the folder with its key by
   *  itself; a folder under that one is written into it again. */
  remap(to: (folder: string) => string | null | undefined): void {
    for (const s of this.slots.values()) s.folder = to(s.folder) ?? s.folder;
    void this.queue(async () => {
      for (const r of [...this.recs.values()]) {
        if (isSealed(r)) {
          const k = this.d.keyById(r.keyId), owner = this.d.folderOfKey(r.keyId);
          const p = k && owner !== null ? await this.unseal(r, k.dek) : null, folder = p ? to(p.folder) : null;
          if (k && p && owner !== null && folder && folder !== p.folder && inside(folder, owner)) await this.put({ ...p, folder }, { state: "open", keyId: r.keyId, dek: k.dek, owner });
          if (k) wipe(k);
          continue;
        }
        const folder = to(r.folder);
        if (!folder || folder === r.folder) continue;
        const key = this.d.keyFor(folder);   // moved into a folder with a key: encrypted now
        if (key.state === "open") { await this.put({ ...r, folder }, key); key.dek.fill(0); }
        else await this.save({ ...r, folder });
      }
    }).catch(() => { /* logged; they keep the old name */ });
  }
  /** `folder` became a secure folder: nothing readable of it may stay. What can't
   *  be encrypted now goes. */
  async forgetReadable(folder: string): Promise<void> {
    const f = clean(folder);
    await this.protect();
    await this.queue(async () => { for (const r of [...this.recs.values()]) if (!isSealed(r) && inside(r.folder, f)) await this.drop(r.id); });
  }
}

const under = (folder: string, owner: string): string => folder.startsWith(`${owner}/`) ? folder.slice(owner.length + 1) : "";
function wipe(k: { dek: Uint8Array; current?: OpenKey }): void { k.dek.fill(0); k.current?.dek.fill(0); }

function parse(raw: string, id: string): Rec | null {
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    if (v.id !== id || typeof v.started !== "number" || typeof v.saved !== "number") return null;
    const at = { id, started: v.started, saved: v.saved };
    if (typeof v.keyId === "string" && typeof v.data === "string") return { ...at, keyId: v.keyId, data: v.data };
    if (typeof v.folder === "string" && typeof v.text === "string") return { ...at, folder: v.folder, text: v.text };
  } catch { /* not one of ours */ }
  return null;
}
