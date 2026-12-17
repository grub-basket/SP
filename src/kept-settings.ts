/** 0.685.2 (RL-9): what the settings say in words about a folder with a key
 *  (colour names, its note template, saved views, "add to note" targets, notes
 *  waiting to be locked again) is kept encrypted once the folder is deleted, in
 *  the settings themselves (so it syncs and is backed up as they are), under the
 *  folder's key id. The folder's path is inside, encrypted too. It's put back when
 *  a folder with that key is there and open. Pure. */
import { openJson, sealJson } from "./stash-crypto";

export interface WordySettings {
  colorAliases: Record<string, Record<string, string>>;
  noteTemplates: Record<string, string>;
  draftAppendTargets: Record<string, { id: string; label?: string; path: string; folder: string; mode: "append" | "prepend" }>;
  savedViews: { name: string; state: Record<string, unknown> }[];
  reEncryptWatch: { folder: string; rootId: string }[];
}
export type WordyKey = keyof WordySettings;
/** `folder`: where it was. `copies` (0.685.3): folders with the same key that were
 *  there when it was deleted, so they aren't it, back under another name. */
export type Kept = { folder: string; copies?: string[] } & Partial<WordySettings>;
/** Key id → sealed Kept. */
export type KeptMap = Record<string, string>;

const KEYS: readonly WordyKey[] = ["colorAliases", "noteTemplates", "draftAppendTargets", "savedViews", "reEncryptWatch"];
/** Of a secure folder that's still there: its view doesn't use colour names, so
 *  any left from before it was converted needn't be readable. */
export const UNUSED_BY_SECURE: readonly WordyKey[] = ["colorAliases"];

const within = (p: unknown, f: string): p is string => typeof p === "string" && (p === f || p.startsWith(`${f}/`));
const about = (key: WordyKey, k: string, v: unknown, f: string): boolean => {
  const o = (v ?? {}) as Record<string, unknown>;
  if (key === "savedViews") return within((o.state as Record<string, unknown> | undefined)?.folderOverride, f);
  if (key === "reEncryptWatch") return within(o.folder, f);
  return within(k, f) || (key === "draftAppendTargets" && (within(o.folder, f) || within(o.path, f)));
};

/** The entries about `folder`, and the settings without them. Null: none. */
export function takeWords(s: Partial<WordySettings>, folder: string, keys: readonly WordyKey[] = KEYS): { kept: Kept; rest: Partial<WordySettings> } | null {
  const kept: Record<string, unknown> = { folder }, rest: Record<string, unknown> = {};
  for (const key of keys) {
    const v = s[key];
    if (Array.isArray(v)) {
      const mine = v.filter((e) => about(key, "", e, folder));
      if (mine.length) { kept[key] = mine; rest[key] = v.filter((e) => !about(key, "", e, folder)); }
    } else if (v && typeof v === "object") {
      const all = Object.entries(v), mine = all.filter(([k, e]) => about(key, k, e, folder));
      if (mine.length) { kept[key] = Object.fromEntries(mine); rest[key] = Object.fromEntries(all.filter(([k, e]) => !about(key, k, e, folder))); }
    }
  }
  return Object.keys(rest).length ? { kept: kept as Kept, rest: rest as Partial<WordySettings> } : null;
}

const idOf = (key: WordyKey, e: unknown): string => {
  const o = e as Record<string, unknown>;
  return key === "savedViews" ? String(o.name) : JSON.stringify([o.folder, o.rootId]);
};
/** `first` and `second` together; `first` wins where both have an entry. */
function join(key: WordyKey, first: unknown, second: unknown): unknown {
  if (!Array.isArray(first) && !Array.isArray(second)) return { ...((second ?? {}) as object), ...((first ?? {}) as object) };
  const a = (first ?? []) as unknown[], have = new Set(a.map((e) => idOf(key, e)));
  return [...a, ...((second ?? []) as unknown[]).filter((e) => !have.has(idOf(key, e)))];
}

/** Kept twice (deleted, put back by hand, deleted again): the newer wins. */
export function joinKept(newer: Kept, older: Kept): Kept {
  const was = moveTo(older, newer.folder), out: Record<string, unknown> = { folder: newer.folder };
  for (const key of KEYS) if (newer[key] || was[key]) out[key] = join(key, newer[key], was[key]);
  const copies = [...new Set([...(newer.copies ?? []), ...(older.copies ?? [])])].filter((f) => f !== newer.folder);
  if (copies.length) out.copies = copies;
  return out as Kept;
}

/** `kept` as if the folder had been at `to`: keys, and every path in it. */
export function moveTo(kept: Kept, to: string): Kept {
  if (kept.folder === to) return kept;
  const at = (p: unknown): unknown => within(p, kept.folder) ? to + p.slice(kept.folder.length) : p;
  const map = <T extends Record<string, unknown>>(m: T, v: (e: unknown) => unknown): T => Object.fromEntries(Object.entries(m).map(([k, e]) => [at(k), v(e)])) as T;
  return {
    folder: to,
    ...(kept.copies ? { copies: kept.copies } : {}),
    ...(kept.colorAliases ? { colorAliases: map(kept.colorAliases, (e) => e) } : {}),
    ...(kept.noteTemplates ? { noteTemplates: map(kept.noteTemplates, at) } : {}),
    ...(kept.draftAppendTargets ? { draftAppendTargets: map(kept.draftAppendTargets, (e) => ({ ...(e as object), path: at((e as { path: string }).path), folder: at((e as { folder: string }).folder) })) } : {}),
    ...(kept.savedViews ? { savedViews: kept.savedViews.map((v) => ({ ...v, state: { ...v.state, folderOverride: at(v.state.folderOverride) } })) } : {}),
    ...(kept.reEncryptWatch ? { reEncryptWatch: kept.reEncryptWatch.map((e) => ({ ...e, folder: at(e.folder) as string })) } : {}),
  };
}

/** What to set to put `kept` back for the folder at `to` (what's there now wins),
 *  and what stays kept (`except`), if any. */
export function putBack(s: Partial<WordySettings>, kept: Kept, to: string, except: readonly WordyKey[] = []): { set: Partial<WordySettings>; left: Kept | null } {
  const k = moveTo(kept, to), set: Record<string, unknown> = {}, left: Record<string, unknown> = { folder: to };
  for (const key of KEYS) {
    if (!k[key]) continue;
    if (except.includes(key)) left[key] = k[key]; else set[key] = join(key, s[key], k[key]);
  }
  return { set: set as Partial<WordySettings>, left: Object.keys(left).length > 1 ? left as Kept : null };
}

/** Whether `folder`, which has the key, can be the one `kept` is about. `there`:
 *  the folder it's about is still there with that key. */
export const isAbout = (kept: Kept, folder: string, there: boolean): boolean =>
  kept.folder === folder || (!there && !kept.copies?.includes(folder));

export type KeptWaiting = { folder: string; gone: boolean; copy?: boolean };
/** Which of several folders with one key to name, lowest first: the one that's
 *  here and locked, the deleted one, an open duplicate. */
export const keptRank = (w: KeptWaiting): number => (w.copy ? 2 : w.gone ? 1 : 0);
/** What "Remove encryption" says about `folders` whose kept settings go with the
 *  key. Empty: none. */
export function keptWaitingWords(folders: readonly KeptWaiting[]): string {
  if (!folders.length) return "";
  const names = folders.map((f) => `${f.copy ? "a deleted folder that had the same key as " : ""}“${f.folder.split("/").pop() || f.folder}”${f.gone ? " (deleted)" : ""}`).join(", ");
  return ` ⚠️ Saved settings of ${names} (colour names, templates, saved views) are still encrypted and will be lost with the key. To keep them, cancel, ${folders.some((f) => f.gone || f.copy) ? "restore and " : ""}unlock ${folders.length === 1 ? "that folder" : "those folders"} first, then start again.`;
}

const WHAT = "stashpad-kept-settings";
export const sealKept = (kept: Kept, keyId: string, dek: Uint8Array): Promise<string> => sealJson(kept, dek, `${WHAT}\0${keyId}`);
/** Null when it won't open (another key, or damaged). */
export async function openKept(data: string, keyId: string, dek: Uint8Array): Promise<Kept | null> {
  const k = await openJson(data, dek, `${WHAT}\0${keyId}`) as Kept | null;
  return k && typeof k.folder === "string" ? k : null;
}
