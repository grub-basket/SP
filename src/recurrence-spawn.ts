import { writeOwnProps } from "./own-props-write";
import { App, TFile, TFolder, parseYaml, stringifyYaml } from "obsidian";
import { newId, readId } from "./id-service";
import { markMadeHere } from "./local-arrivals";
import { frontmatterParts } from "./frontmatter-patch";
import { readNote } from "./note-read";
import { isInReservedSubfolder, ROOT_ID } from "./types";
import { trashVaultFile } from "./trash";
import { FOCUS_KEYS } from "./focus-time";
import { redateStem, createdMsOf } from "./slug-service";
import { inSecureFolder } from "./secure-write-guard";
import { parseRepeatMode, recurrenceFor, stampRepeatDay, REOPENED_KEY, AUTO_DONE_KEY } from "./recurrence";
import { parseDueString } from "./due-warmth";
import { carryChildren, uncarryChildren } from "./repeat-children";
import { carriedBy, REPEAT_CHILDREN_KEY } from "./repeat-children-rules";

/** Both pins (list and sidebar). They're on one note of a series: the open one. */
const PIN_KEYS = ["listPinned", "listPinnedAt", "pinned", "pinnedAt", "pinAlias"];
/** What belongs to the note it was set on, never to a copy of it: other people's
 *  reactions, and which app note it was imported from. */
const OWN_KEYS = ["reactions", "attachmentReactions", "stashpadAppId"];
/** Move the pins between two notes of a series; `to` keeps any of its own. */
async function movePins(app: App, pins: Record<string, unknown>, from: TFile | null, to: TFile | null): Promise<void> {
  const keys = PIN_KEYS.filter((k) => pins[k] !== undefined);
  if (keys.length === 0) return;
  try {
    if (to) await writeOwnProps(app, to, (fm: Record<string, unknown>) => {
      for (const k of keys) if (fm[k] === undefined) fm[k] = pins[k];
    });
    if (from) await writeOwnProps(app, from, (fm: Record<string, unknown>) => { for (const k of keys) delete fm[k]; });
  } catch (e) { console.warn("[Stashpad] couldn't move a repeating task's pin", e); }
}

/** 0.197.0 — clone a repeating task into its NEXT occurrence.
 *
 *  Lives apart from the view on purpose: occurrences are spawned both from
 *  cmdToggleComplete (a view) and from the interval sweep in main.ts (no view).
 *
 *  The YAML goes through Obsidian's parseYaml / stringifyYaml (the round trip
 *  processFrontMatter does), so nested values (assignees, arrays) survive.
 *  0.653.10: written in one create (createCopyWithFm), no longer vault.copy +
 *  processFrontMatter — the copy briefly carried the source's id.
 *
 *  0.210.3: ids come from an injected `mintId`, which callers pass as
 *  `plugin.mintNoteId`. Raw `newId()` (the old behaviour, still the default so this
 *  module stays view-free and testable) checks NOTHING: it neither avoids ids already
 *  in the vault nor records the one it hands out, so a later mint in the same session
 *  could reissue it. Duplicate ids are silently destructive — TreeIndex.rebuild keys
 *  nodes by id, so the second file wins and the FIRST note disappears from the list
 *  while still existing on disk. */
export async function spawnNextOccurrence(
  app: App,
  src: TFile,
  nextDueIso: string,
  /** 0.210.3: MUST be plugin.mintNoteId. See the note in this file's mintId use. */
  mintId: () => string = newId,
  /** 0.653.12 (review (o) r3 M4): a fixed creation time, so the same spawn
   *  on two devices writes the same file (with a fixed id from occurrenceId). */
  opts?: { createdMs?: number },
): Promise<TFile | null> {
  // 0.637.1 (Convert to secure folder, blind review round 58): a plain task
  // left in a secure folder (a cut-short tidy-up, or from a device that
  // hadn't caught up) never gets a plain, title-named copy written beside it.
  if (inSecureFolder(src.path)) return null;
  const srcId = await ownId(app, src);
  // 0.653.10 (review (o) H1 / L9): already an open occurrence spawned from this
  // one (completed twice, ticked again after an undo or untick that kept the
  // copy, a redo)? Hand that back rather than making a twin. 0.653.12 (review
  // (o) r2 M2/M3): any OPEN copy, whatever its due — a kept copy whose due the
  // user moved is still this occurrence's next one.
  // 0.653.19 (review (o) r5 H1): a FINISHED or missed copy counts too — it
  // means this occurrence's successor already happened, so re-ticking an old
  // occurrence (after an untick, or the sweep closing a reopened one) never
  // makes a second copy of a day that's already been done or closed.
  if (srcId) {
    let copies = await occurrencesFrom(app, src, srcId, SPAWNED_FROM_KEY);
    // 0.691.3 (review lows): or it was moved to another Stashpad since. A second
    // one here would have the same id.
    if (copies.length === 0 && unticked.has(homeKey(src, srcId))) copies = await occurrencesMovedAway(app, src, srcId);
    const twin = copies.find((o) => o.fm.completed !== true) ?? copies[0];
    if (twin) {
      // 0.665.3: the source was pinned again since.
      if (twin.fm.completed !== true) await movePins(app, (await readNote(app, src))?.fm ?? {}, src, twin.file);
      return twin.file;
    }
  }
  try {
    let id = mintId();
    // 0.665.1: a fixed id is 32 bits, so another note here can have it already
    // (the list shows one note per id).
    const taken = (src.parent?.children ?? []).some((f) => f instanceof TFile && f.path !== src.path && readId(app.metadataCache.getFileCache(f)?.frontmatter?.id) === id
      && readId(app.metadataCache.getFileCache(f)?.frontmatter?.[SPAWNED_FROM_KEY]) !== srcId);
    if (taken) id = newId();
    // Keep the human part of the filename, swap the trailing -<id>.
    // 0.580.0: the copy is a new note made now, so a date prefix on the source is
    // re-dated to now (same separator) rather than copied stale. The archive
    // snapshot below keeps its prefix: it IS the old occurrence.
    const srcCreated = createdMsOf(app.metadataCache.getFileCache(src)?.frontmatter?.created);
    const madeAt = opts?.createdMs ?? Date.now();
    const stem = redateStem(src.basename.replace(/-[a-z0-9]{4,12}$/, "") || "task", madeAt, srcCreated);
    const dir = src.parent?.path ? `${src.parent.path}/` : "";
    let path = `${dir}${stem}-${id}.md`;
    // A fixed-id spawn whose file is already there (synced in from the other
    // device) IS this occurrence: never a second file carrying the same id.
    if (opts?.createdMs != null && await app.vault.adapter.exists(path)) {
      const there = app.vault.getAbstractFileByPath(path);
      return there instanceof TFile ? there : null;
    }
    for (let i = 2; await app.vault.adapter.exists(path); i++) path = `${dir}${stem}-${id}-${i}.md`;

    let pins: Record<string, unknown> = {};
    const copy = await createCopyWithFm(app, src, path, (fm: Record<string, unknown>) => {
      pins = { ...fm };
      for (const k of OWN_KEYS) delete fm[k];
      fm.id = id;
      fm.created = new Date(madeAt).toISOString();
      // 0.653.36 (review (o) r11 M1): the copy's month-end day (a "31st" task
      // clamped by a short month), from the source's due and day.
      const was = fm.due != null ? parseDueString(String((fm as { due?: string }).due)) : NaN;
      const { anchorDay } = recurrenceFor(fm.repeat as string | undefined, fm, Number.isFinite(was) ? was : null);
      stampRepeatDay(fm, anchorDay, parseDueString(nextDueIso));
      fm.due = nextDueIso;
      // 0.653.10 (review (o) H1): which occurrence this one came from, so an
      // untick / undo of that completion can take it back (retractOccurrences)
      // and a second completion doesn't spawn a twin.
      if (srcId) fm[SPAWNED_FROM_KEY] = srcId; else delete fm[SPAWNED_FROM_KEY];
      delete fm[ARCHIVED_FROM_KEY];
      // A fresh occurrence starts clean: not done, not missed, and without the
      // previous instance's edit/authorship trail.
      // 0.665.1: `completed: false`, not gone: the copy of a board To do is one too.
      fm.completed = false;
      delete fm[REOPENED_KEY];
      delete fm[AUTO_DONE_KEY];
      // 0.653.24 (review (o) r7 M3): the source's completion time isn't the new
      // occurrence's (and it made a tick's copy differ from the sweep's copy
      // of the same occurrence, at the same path: a sync conflict).
      delete fm.completedAt;
      delete fm.missed;
      delete fm.missedAt;
      delete fm.modified;
      delete fm.contributors;
      // 0.578.0: the next occurrence isn't on today's Focus list and hasn't been
      // worked on yet — don't copy the original's focusDate / time log.
      for (const k of FOCUS_KEYS) delete fm[k];
    });
    await movePins(app, pins, src, null); // 0.665.2: the copy has them
    try { if (copy && pins[REPEAT_CHILDREN_KEY]) await carryToNew(app, src, copy); }
    catch (e) { console.error("[Stashpad] couldn't move the notes under the task", e); } // the copy is there all the same
    return copy;
  } catch (e) {
    console.error("[Stashpad] failed to spawn the next occurrence", e);
    return null;
  }
}

/** Close out an occurrence that ran past its interval without being done: keep it in
 *  place but mark it complete AND flagged, so it leaves the active list while staying
 *  visible as a miss. Frontmatter rather than a body prefix — it survives the user
 *  editing the text, and it can be filtered on.
 *
 *  0.211.6 (L10) — this is a CLAIM: it returns false when the occurrence was already
 *  closed by the time the write ran, so the caller knows not to spawn a successor. The
 *  previous `markOccurrenceMissed` returned void and was deliberately REPLACED rather
 *  than kept alongside this — leaving the unconditional version exported invites a
 *  future caller to reintroduce the duplicate-spawn race below.
 *
 *  The interval sweep decides whether to roll an occurrence from the metadataCache,
 *  which lags the vault. Two sweeps in the lag window — or this device and another
 *  one syncing — could each see the same un-completed occurrence and each spawn a
 *  next one, leaving the user with duplicate tasks that no longer share an id.
 *  `processFrontMatter` reads the file itself rather than the cache, so the first
 *  writer wins and any later one observes `completed === true` and backs off. This is
 *  the same reason `autoResolveDueTask` re-reads `due` inside its callback; the
 *  interval branch simply never got the equivalent. */
async function claimOccurrenceMissed(app: App, file: TFile, whenMs: number, due: unknown): Promise<boolean> {
  let claimed = false;
  await writeOwnProps(app, file, (fm: Record<string, unknown>) => {
    if (fm.completed === true) return; // already closed out — don't spawn again
    if (String((fm as { due?: string }).due ?? "") !== String(due ?? "")) return; // 0.665.1: snoozed a moment ago
    if (!fm.repeat || parseRepeatMode(fm.repeatMode) !== "interval" || fm[REOPENED_KEY] != null) return; // 0.665.4: or its repeat changed
    claimed = true;
    fm.completed = true;
    fm.missed = true;
    fm.missedAt = new Date(whenMs).toISOString();
  });
  return claimed;
}

/** Close `file` as missed and make its next occurrence. False = nothing to do
 *  (done or rescheduled meanwhile). 0.665.1: when the next one can't be written,
 *  this one is opened again, so the next sweep retries; it ended the series. */
export async function missOccurrence(app: App, file: TFile, whenMs: number, due: unknown, next: { iso: string; id: string; createdMs: number }): Promise<boolean> {
  if (inSecureFolder(file.path)) return false; // no plain copy is ever made there
  if (!(await claimOccurrenceMissed(app, file, whenMs, due))) return false;
  const made = await spawnNextOccurrence(app, file, next.iso, () => next.id, { createdMs: next.createdMs });
  if (made) return true;
  await writeOwnProps(app, file, (fm: Record<string, unknown>) => { fm.completed = false; delete fm.missed; delete fm.missedAt; });
  throw new Error("couldn't create the next occurrence");
}

/** 0.197.0 — `repeatMode: "archive"`: the live note rolls forward as before, but a
 *  COMPLETED snapshot of the occurrence just finished is filed into the folder's
 *  `archive/` subfolder. History without cluttering the active list. */
/** 0.653.25: created time of each occurrence copy taken back, by `<src id>|<due>`
 *  (this session only — what an undo of the un-complete re-makes). */
export const retractedCreated = new Map<string, number>();

/** The archive copies of `src` for one due, each with which tick it is (see
 *  snapshotId): 0 = the one that moved the due on. By due and not by id alone:
 *  older copies have an id of their own. */
async function snapshotsOf(app: App, src: TFile, srcId: string, due: string): Promise<Array<{ o: Occ; tick: number }>> {
  const all = (await occurrencesFrom(app, src, srcId, ARCHIVED_FROM_KEY)).filter((o) => String((o.fm.due ?? "") as string) === due);
  const again = all.length ? againIds(srcId, due) : null;
  return all.map((o) => ({ o, tick: again?.get(readId(o.fm.id) ?? "") ?? 0 }));
}

/** A tick that left the due where it was. `n`: which one, once it's filed (kept
 *  for its Redo and Undo). `last`: it isn't known which, so the last one there is
 *  (an untick in Focus); `n` is filled in when its copy is taken back. */
export interface AgainTick { n?: number; last?: boolean }

export async function archiveOccurrenceSnapshot(
  app: App,
  src: TFile,
  dueIso: string | null,
  mintId: () => string = newId,
  /** 0.687.0: this time was missed, not done; when that was decided. */
  missedMs?: number,
  /** The task kept its due. Its `n` is filled in here. */
  again?: AgainTick,
): Promise<TFile | null> {
  if (inSecureFolder(src.path)) return null;   // round 58, as spawnNextOccurrence
  // 0.653.12 (review (o) r2 M2): one snapshot per completed due. A redo (or a
  // completion from another surface after an undo that kept the snapshot) filed
  // a second one.
  const sid = await ownId(app, src);
  if (sid) {
    const filed = await snapshotsOf(app, src, sid, dueIso ?? "");
    // 0.696.4: each such tick is one of its own, after the ones already there.
    if (again && again.n === undefined) again.n = Math.max(0, ...filed.map((s) => s.tick)) + 1;
    const have = filed.find((s) => s.tick === (again?.n ?? 0));
    if (have) return have.o.file;
  }
  try {
    const dir = `${homeDir(src)}archive`;
    if (!(await app.vault.adapter.exists(dir))) await app.vault.createFolder(dir);
    // 0.653.25 (review (o) r8 M2): fixed by (source, due), like the spawned
    // copy — the same completion on two devices files ONE snapshot.
    const id = sid && dueIso ? snapshotId(sid, dueIso, again?.n) : mintId();
    const stem = src.basename.replace(/-[a-z0-9]{4,12}$/, "") || "task";
    let path = `${dir}/${stem}-${id}.md`;
    if (sid && dueIso) { // 0.665.1: a fixed id, so a file there IS this snapshot (not indexed yet)
      const there = app.vault.getAbstractFileByPath(path);
      if (there instanceof TFile) return there;
    }
    for (let i = 2; await app.vault.adapter.exists(path); i++) path = `${dir}/${stem}-${id}-${i}.md`;

    const srcId = await ownId(app, src);
    const copy = await createCopyWithFm(app, src, path, (fm: Record<string, unknown>) => {
      fm.id = id;
      fm.completed = true;
      // 0.653.10 (review (o) H1): which live note this snapshot was filed for,
      // so undoing that completion can take the snapshot back.
      if (srcId) fm[ARCHIVED_FROM_KEY] = srcId; else delete fm[ARCHIVED_FROM_KEY];
      delete fm[SPAWNED_FROM_KEY];
      // The snapshot records the occurrence that was just finished, so it keeps the
      // due date it was completed AGAINST — not the rolled-forward one.
      // 0.653.12 (review (o) r3 M3): an occurrence with no due files a
      // snapshot with no due (it carried the rolled-forward one, so neither
      // the duplicate check nor undo could find it).
      if (dueIso) fm.due = /^\d{12,14}$/.test(dueIso) ? Number(dueIso) : dueIso; else delete fm.due;
      if (missedMs == null) { fm.completedAt = new Date().toISOString(); delete fm.missed; delete fm.missedAt; }
      else { delete fm.completedAt; fm.missed = true; fm.missedAt = new Date(missedMs).toISOString(); }
      // A snapshot must never repeat again, or the archive would breed.
      delete fm.repeat;
      delete fm.repeatMode;
      delete fm.remindEvery;
      delete fm.autoDoneAfter;
      delete fm.failIfOverdue;
      delete fm.failAfter;
      // 0.578.0: the snapshot is history, not a Focus item (the live note keeps
      // its own focusLog — copying it here would only duplicate it).
      for (const k of [...FOCUS_KEYS, ...PIN_KEYS, ...OWN_KEYS, REOPENED_KEY, AUTO_DONE_KEY]) delete fm[k];
    });
    return copy;
  } catch (e) {
    console.error("[Stashpad] failed to archive the completed occurrence", e);
    return null;
  }
}

/** 0.653.10 (found live-testing review (o) H1): write a copy of `src` with
 *  its frontmatter already changed, in ONE create. This used vault.copy and
 *  then processFrontMatter, so for a moment the copy carried the source's id:
 *  the list's index (last file wins) pointed the TASK's row at the copy, and a
 *  quick second tick toggled the copy instead. Same YAML round trip that
 *  processFrontMatter does (parseYaml / stringifyYaml). */
async function createCopyWithFm(app: App, src: TFile, path: string, mutate: (fm: Record<string, unknown>) => void): Promise<TFile> {
  const text = await app.vault.read(src);
  const parts = frontmatterParts(text);
  let fm: Record<string, unknown> = {};
  // Unparseable YAML throws (the caller logs and spawns nothing), as
  // processFrontMatter did: a copy with its frontmatter dropped would be worse.
  if (parts) fm = (parseYaml(parts.yamlText) as Record<string, unknown>) ?? {};
  mutate(fm);
  const body = parts ? parts.body : text;
  // 0.653.12 (review (o) r2 M1/M3): fingerprint the copy as written (after the
  // same YAML round trip a later read does), so "untouched" means untouched —
  // its text AND its frontmatter (a moved due, a Focus day, an assignee) —
  // and doesn't depend on the source note, which the user may edit after.
  delete fm[OCCURRENCE_SIG_KEY];
  fm[OCCURRENCE_SIG_KEY] = occurrenceSig((parseYaml(stringifyYaml(fm)) as Record<string, unknown>) ?? {}, body);
  markMadeHere(path); // 0.653.40 (review (p) r2 M3): not a teammate's new note
  return app.vault.create(path, `---\n${stringifyYaml(fm)}---\n${body}`);
}

/** Keys left out of the fingerprint: the ones Stashpad itself writes after a
 *  note is made without the user doing anything (recovery links, authorship
 *  stamps, the id trail). Everything else — due, Focus day, assignees,
 *  reactions, a move (`parent`) — counts as use. */
const SIG_SKIP = new Set(["id", "created", "modified", "author", "contributors", "position", "parentLink", "children", "spawnedFrom", "archivedFrom", "occurrenceSig", "okfParent", "okfChildren", REOPENED_KEY]);
export const OCCURRENCE_SIG_KEY = "occurrenceSig";
/** 0.653.12 (review (o) r3 M4): the id an interval-sweep spawn gets — the same
 *  on every device for the same source and due. */
// 0.653.20: moved to ./recurrence (pure) so task-complete-fm can use it.
import { againIds, occurrenceId, snapshotId } from "./recurrence";
export { occurrenceId };
export function occurrenceSig(fm: Record<string, unknown>, body: string): string {
  const keys = Object.keys(fm).filter((k) => !SIG_SKIP.has(k)).sort();
  const canon = JSON.stringify([keys.map((k) => [k, fm[k]]), body.replace(/\s+$/, "")]);
  let h = 0x811c9dc5;
  for (let i = 0; i < canon.length; i++) { h ^= canon.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(36);
}

/** 0.653.10 (review (o) H1): frontmatter keys tying a spawned occurrence /
 *  archive snapshot to the note it was made from. Reserved (types.ts), so a
 *  clone or template never carries them. */
export const SPAWNED_FROM_KEY = "spawnedFrom";
export const ARCHIVED_FROM_KEY = "archivedFrom";

interface Occ { file: TFile; fm: Record<string, unknown>; body: string }

/** 0.687.1 (RL-2): the next occurrence was just made; what the task's rule says
 *  happens to the notes under the finished one. Only then: one that was there
 *  already got its share when it was made, and an untick or Undo that leaves it
 *  couldn't tell this tick's notes from those. A reopened task's next one is left
 *  too (retractOccurrences), so nothing goes there either. */
async function carryToNew(app: App, src: TFile, next: TFile): Promise<void> {
  const from = await readNote(app, src), to = await readNote(app, next);
  const srcId = readId(from?.fm.id), toId = readId(to?.fm.id), rule = from?.fm[REPEAT_CHILDREN_KEY];
  if (!rule || !srcId || !toId || from?.fm[REOPENED_KEY] === true) return;
  const due = (v: unknown): string | null => (v != null ? String(v) : null);
  await carryChildren(app, src, srcId, { rule: String(rule), dueBefore: due(from.fm.due), dueNext: due(to!.fm.due), to: toId });
}

export async function ownId(app: App, f: TFile): Promise<string | null> {
  const cached = readId(app.metadataCache.getFileCache(f)?.frontmatter?.id);
  if (cached) return cached;
  return readId((await readNote(app, f))?.fm.id);
}

/** The Stashpad folder a task's copies live in, with a trailing slash ("" at the
 *  vault root): its own, or the one around it for a task that was archived. */
function homeDir(src: TFile): string {
  const dir = src.parent?.path && src.parent.path !== "/" ? `${src.parent.path}/` : "";
  return dir.replace(/\/archive\/$/, "/"); // a top-level "archive" is a folder like any other (types.ts)
}

/** Notes in `src`'s folder (or its archive/ subfolder) whose `key` names
 *  `srcId`. The cache narrows the search; a note the cache hasn't parsed yet
 *  (just copied) is read from disk. */
async function occurrencesFrom(app: App, src: TFile, srcId: string, key: string): Promise<Occ[]> {
  // 0.665.1: the folder's own list, not the whole vault's.
  const home = homeDir(src);
  // 0.665.3: and the task's own folder, where the copy of one ticked in the archive is.
  const own = src.parent?.path && src.parent.path !== "/" ? `${src.parent.path}/` : "";
  const dirs = [...new Set([home, own, ...(key === ARCHIVED_FROM_KEY ? [`${home}archive/`] : [])])]
    .map((d) => (d ? app.vault.getAbstractFileByPath(d.slice(0, -1)) : app.vault.getRoot()));
  const out: Occ[] = [];
  for (const f of dirs.flatMap((d) => (d instanceof TFolder ? d.children : []))) {
    if (!(f instanceof TFile) || f.extension !== "md" || f.path === src.path) continue;
    const cached = app.metadataCache.getFileCache(f)?.frontmatter;
    if (cached && readId(cached[key]) !== srcId) continue;
    const n = await readNote(app, f);
    if (n && readId(n.fm[key]) === srcId) out.push({ file: f, ...n });
  }
  return out;
}

/** 0.691.3: tasks unticked this session. Ticked again, a next one that isn't in
 *  their folder is looked for in the whole vault: only then, as a first tick has
 *  none yet. */
const unticked = new Set<string>();
const homeKey = (src: TFile, srcId: string): string => `${homeDir(src)}\0${srcId}`;

/** Next occurrences of `src` that are in another folder now. A duplicated Stashpad
 *  has the same ids, so a folder that shares other notes' ids with this one has
 *  its own series. Trashed and archived ones don't count, as at home. */
async function occurrencesMovedAway(app: App, src: TFile, srcId: string): Promise<Occ[]> {
  const home = homeDir(src), out: Occ[] = [];
  const idsIn = (dir: string): string[] => [dir, `${dir}archive/`].flatMap((d) => {
    const folder = d ? app.vault.getAbstractFileByPath(d.slice(0, -1)) : app.vault.getRoot();
    const fms = folder instanceof TFolder ? folder.children.map((c) => (c instanceof TFile ? app.metadataCache.getFileCache(c)?.frontmatter : undefined)) : [];
    return fms.map((fm) => readId(fm?.id)).filter((id): id is string => id !== null && id !== ROOT_ID);
  });
  const here = new Set([srcId, ...idsIn(home)]);
  for (const f of app.vault.getMarkdownFiles()) {
    if (readId(app.metadataCache.getFileCache(f)?.frontmatter?.[SPAWNED_FROM_KEY]) !== srcId) continue;
    const dir = homeDir(f);
    if (dir === home || isInReservedSubfolder(f.parent?.path ?? "") || idsIn(dir).some((id) => here.has(id))) continue;
    const n = await readNote(app, f);
    if (n && readId(n.fm[SPAWNED_FROM_KEY]) === srcId) out.push({ file: f, ...n });
  }
  return out;
}

/** Does any note in the folder name `id` as its parent? A spawned occurrence
 *  the user has hung notes under is theirs now. Not the ones Stashpad moved there
 *  from `srcId` (0.687.1): those go back. */
function hasChildren(app: App, folder: TFolder | null, id: string, srcId: string): boolean {
  return (folder?.children ?? []).some((f) => {
    const fm = f instanceof TFile ? app.metadataCache.getFileCache(f)?.frontmatter : undefined;
    return readId(fm?.parent) === id && !carriedBy(fm, srcId, id);
  });
}

/** 0.653.34 (review (o) r10 M2): the same occurrence ticked on two devices
 *  before they synced makes two copies of its ONE successor: same id and
 *  source, but another creation day (so another date-prefixed name) or, for a
 *  "when done" rule, another due. No fixed name avoids that without dating the
 *  copy to a day it wasn't made. The list shows one note per id, so the other
 *  copy was hidden yet still reminded. Here one copy stays.
 *
 *  `files`: notes the cache says share an id and a source. Read again from
 *  disk; only an UNTOUCHED copy goes (to the trash, recoverable), and a copy
 *  someone worked in always stays. Between untouched ones every device keeps
 *  the same one: properly named first, then the lowest path. Two touched
 *  copies both stay, for the Duplicates window. Notes filed under the id need
 *  no check: they belong to whichever copy stays. Returns how many went. */
export async function settleTwinOccurrences(app: App, files: TFile[]): Promise<number> {
  const twins: { file: TFile; touched: boolean }[] = [];
  let key: string | null = null, id = "";
  for (const file of files) {
    const n = await readNote(app, file);
    const nid = readId(n?.fm.id), from = readId(n?.fm[SPAWNED_FROM_KEY]);
    if (!n || !nid || !from) continue;
    const k = `${file.parent?.path ?? ""}|${nid}|${from}`;
    if (key == null) { key = k; id = nid; }
    if (k !== key) continue; // changed since the cache was read
    const sig = n.fm[OCCURRENCE_SIG_KEY];
    twins.push({ file, touched: !(typeof sig === "string" && sig === occurrenceSig(n.fm, n.body)) });
  }
  if (twins.length < 2) return 0;
  const rank = (t: { file: TFile }): string => `${t.file.path.endsWith(`-${id}.md`) ? 0 : 1}${t.file.path}`;
  const untouched = twins.filter((t) => !t.touched).sort((a, b) => (rank(a) < rank(b) ? -1 : 1));
  const going = untouched.length === twins.length ? untouched.slice(1) : untouched;
  let gone = 0;
  for (const t of going) {
    try { await trashVaultFile(app, t.file); gone++; }
    catch (e) { console.error("[Stashpad] couldn't remove a twin occurrence", e); }
  }
  return gone;
}

export interface RetractResult {
  /** `due` of each spawned occurrence taken back (so a redo can re-spawn it). */
  removedDues: string[];
  /** archive snapshots taken back. */
  removedSnapshots: number;
  /** occurrences / snapshots left alone because they'd been used. */
  kept: number;
}

/** 0.653.10 (review (o) H1) — take back what completing `src` created: the
 *  next occurrence it spawned and/or the archive snapshot it filed. Called on
 *  every un-complete and every undo of a completion, so tick → untick → tick
 *  leaves ONE open copy, not two.
 *
 *  Only an UNTOUCHED copy is removed (to the trash, recoverable): still open
 *  (the spawn) / still the snapshot of this due (the archive), body identical
 *  to the source's, nothing filed under it. Anything else is counted as `kept`
 *  so the caller can say so — a copy the user already worked in is theirs. */
export async function retractOccurrences(
  app: App, src: TFile, what: {
    spawn?: boolean; archiveDue?: string | null | false;
    /** The completion kept the task's due: take back that tick's copy. */
    again?: AgainTick;
    /** 0.653.36 (review (o) r11 L1): notes reopened in the same step. Reopening
     *  a finished task and its finished next one trashed the second, which by
     *  then was open and untouched. */
    spare?: ReadonlySet<string>;
  },
): Promise<RetractResult> {
  const res: RetractResult = { removedDues: [], removedSnapshots: 0, kept: 0 };
  const srcId = await ownId(app, src);
  if (!srcId) return res;
  if (what.spawn) unticked.add(homeKey(src, srcId));
  // 0.665.1: a reopened missed occurrence and the one after it are both open.
  if (what.spawn && (await readNote(app, src))?.fm[REOPENED_KEY] === true) return res;
  // 0.653.12 (review (o) r2 M1/M3): untouched = still matches the fingerprint
  // it was written with (text and frontmatter); a copy without one is kept.
  const untouched = (o: Occ): boolean => {
    const sig = o.fm[OCCURRENCE_SIG_KEY];
    return typeof sig === "string" && sig === occurrenceSig(o.fm, o.body)
      && !hasChildren(app, o.file.parent, readId(o.fm.id) ?? "\u0000", srcId);
  };
  if (what.spawn) {
    for (const o of await occurrencesFrom(app, src, srcId, SPAWNED_FROM_KEY)) {
      if (what.spare?.has(o.file.path)) continue;
      if (o.fm.completed === true) continue; // a finished later occurrence is history
      if (!untouched(o)) { res.kept++; continue; }
      try {
        // First: a note whose parent is gone for a moment is put at Home.
        if (await uncarryChildren(app, src, srcId, readId(o.fm.id) ?? "") > 0) { res.kept++; continue; } // one is still under it
        await trashVaultFile(app, o.file);
        await movePins(app, o.fm, null, src);
        res.removedDues.push(String((o.fm as { due?: string }).due ?? ""));
        // 0.653.25 (review (o) r8 M4): a re-spawn (undo of this un-complete)
        // re-makes the copy with its own created time, not a guessed one.
        const c = Date.parse(String((o.fm as { created?: string }).created ?? ""));
        if (Number.isFinite(c)) retractedCreated.set(`${srcId}|${String((o.fm as { due?: string }).due ?? "")}`, c);
      }
      catch (e) { console.error("[Stashpad] couldn't remove the spawned occurrence", e); res.kept++; }
    }
    if (res.removedDues.length && !res.kept) unticked.delete(homeKey(src, srcId)); // taken back: there's none to look for
  }
  if (what.archiveDue !== undefined && what.archiveDue !== false) {
    const due = what.archiveDue == null ? "" : String(what.archiveDue);
    const filed = await snapshotsOf(app, src, srcId, due);
    const again = what.again;
    if (again?.last && again.n === undefined) again.n = Math.max(0, ...filed.map((s) => s.tick)) || undefined;
    // A tick whose copy was never filed has none to take back.
    const tick = again ? again.n ?? -1 : 0;
    for (const { o, tick: its } of filed) {
      if (its !== tick) continue; // another occurrence's snapshot
      if (!untouched(o)) { res.kept++; continue; }
      try { await trashVaultFile(app, o.file); res.removedSnapshots++; }
      catch (e) { console.error("[Stashpad] couldn't remove the archive snapshot", e); res.kept++; }
    }
  }
  return res;
}
