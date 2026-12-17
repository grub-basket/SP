// 0.708.0 (RL-17): "Open the old copy as a new folder…", the windows and the
// vault side (what is copied and said: secure-old-copy.ts). Order: the old
// password or recovery key → what will be made, and the question → every file
// sealed again into a hidden folder → its Home note and, last, its key file →
// the folder's secure mark in the settings → the hidden folder gets its real
// name, in one step → it opens.
//
// Until that rename there is no new folder at all: an error, Stop, or the app
// closing leaves a hidden folder that's removed (at once, or at the next
// start: clearHalfMadeCopies). After it, the folder is whole.
//
// What's typed is kept in memory only while this runs; it's never logged,
// saved, or put in the keychain. Titles and file names only ever show in a
// window, never in a notice (notices are kept in the notification log).
import { Modal, Setting, type App } from "obsidian";
import type StashpadPlugin from "./main";
import { KEY_CHECK_FAILED, replacedIds } from "./folder-keystore";
import { fsCodeWords, fsErrorCode, stripFsDetail } from "./fs-error-words";
import { newId } from "./id-service";
import { ConfirmModal, EncryptionPasswordModal } from "./modals";
import { nestBlockMessage } from "./nest-guard";
import { notify } from "./notify";
import { isConverting } from "./convert-busy";
import { ownPasswordBusy, replaceKeyBusy } from "./secure-busy";
import { secureHomeText } from "./secure-home-mark";
import { CONVERT_OLD_DIR } from "./secure-convert";
import { isParkedKeyFileName, oldKeyDirName, SECURE_OLD_KEY_DIR, type RekeyItem } from "./secure-rekey";
import { unwrapPreviousKeys } from "./secure-key-replace";
import { RekeyProgressModal } from "./secure-replace-key";
import {
  absentFromCopy, copyOldFiles, countTargets, elsewhereWords, isOldCopyStaging, isPart, leftOnOldKey, NO_KEY_WORDS, oldCopyConfirmWords, oldCopyCountWords,
  oldCopyFolderName, oldCopyMissingLines, oldCopyStagingName, oldCopyTargets, onOlderKeys, partWords, uncheckedWords, whyUnchecked,
  type Elsewhere, type LeftInFolder, type OldCopyReport, type OldCopyTarget,
} from "./secure-old-copy";
import { buildHomeFilename } from "./view-helpers";

const clean = (p: string): string => (p ?? "").replace(/^\/+|\/+$/g, "");
const baseName = (p: string): string => clean(p).split("/").pop() || clean(p);
const parentOf = (p: string): string => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
const inside = (dir: string, name: string): string => (dir ? `${dir}/${name}` : name);
/** An error's words in brackets: a file error's code and what it means. */
const why = (e: unknown): string => fsCodeWords(e) || ` (${stripFsDetail((e as Error)?.message || "error").replace(/\.$/, "")})`;

// ---- a copy that was never finished --------------------------------------------

/** This device's copies being built: where, and the key id and folder their
 *  secure mark names (the folder once it's known). */
interface Building { staging: string; keyId: string; folder: string }
const BUILDING_KEY = "stashpad-old-copy-building";
const running = new Set<string>();                       // key ids of this run's own

function buildingList(app: App): Building[] {
  const v: unknown = app.loadLocalStorage(BUILDING_KEY);
  return Array.isArray(v) ? v.filter((b): b is Building => !!b && typeof b.staging === "string" && typeof b.keyId === "string" && typeof b.folder === "string") : [];
}
function setBuilding(app: App, keyId: string, b: Building | null): void {
  const rest = buildingList(app).filter((x) => x.keyId !== keyId);
  app.saveLocalStorage(BUILDING_KEY, b ? [...rest, b] : rest.length ? rest : null);
}

/** Remove what a copy that didn't finish left: its hidden folder (sealed files,
 *  but they open with the old password) and a secure mark without a folder. */
export async function clearHalfMadeCopies(plugin: StashpadPlugin): Promise<void> {
  const a = plugin.app.vault.adapter;
  for (const b of buildingList(plugin.app)) {
    if (running.has(b.keyId)) continue;
    try {
      if (isOldCopyStaging(b.staging) && await a.exists(b.staging)) await a.rmdir(b.staging, true);
      if (b.folder && plugin.settings.folderEncPrefs?.[b.folder]?.secure?.keyId === b.keyId && !(await a.exists(b.folder))) {
        const prefs = { ...plugin.settings.folderEncPrefs }, own = { ...prefs[b.folder] };
        delete own.secure;
        if (Object.keys(own).length) prefs[b.folder] = own; else delete prefs[b.folder];
        plugin.settings.folderEncPrefs = prefs;
        await plugin.saveSettings();
      }
      setBuilding(plugin.app, b.keyId, null);
    } catch { console.warn("[Stashpad] couldn't remove an unfinished copy of an old secure folder; trying again at the next start."); }
  }
}

// ---- the old copies ---------------------------------------------------------------

/** One old copy in `_old-key/` that the typed secret opens. */
interface OldCopy {
  oldKeyId: string;
  parked: { file: import("./folder-keystore").StashKey; dek: Uint8Array; slot: string };
  targets: OldCopyTarget[];
  when: string | null;
  /** What's in the folder itself and not in this copy. */
  left: LeftInFolder;
  /** 0.708.1: what never got here, because the key was replaced again first. */
  elsewhere: Elsewhere;
  elsewhereWords: string[];
}

/** An `_old-key/<id>/` folder: its readable key files, and its notes and files. */
interface OldDir { dir: string; files: string[]; items: RekeyItem[] }
async function parkedKeys(plugin: StashpadPlugin, f: string): Promise<OldDir[]> {
  const a = plugin.app.vault.adapter, root = inside(f, SECURE_OLD_KEY_DIR);
  if (!(await a.exists(root))) return [];
  const out: OldDir[] = [];
  for (const dir of (await a.list(root)).folders) {
    if (baseName(dir) === CONVERT_OLD_DIR) continue;
    const files: string[] = [];
    for (const p of (await a.list(dir)).files.sort()) if (isParkedKeyFileName(baseName(p)) && await plugin.encryption.hasParkedKey(p)) files.push(p);
    out.push({ dir, files, items: await plugin.secureRekeyIO.items(dir) });
  }
  return out;
}

const UNFINISHED = (name: string): string =>
  `Replacing the key of “${name}” isn't finished, so its old copy isn't complete yet. Use “Continue…” in Encryption settings first, then open the old copy.`;

/** The old copies `secret` opens, newest first. Throws what to tell the person
 *  when one isn't complete; none = it opens none of them. Stopped: the caller
 *  drops what it gets. */
async function openCopies(plugin: StashpadPlugin, f: string, dirs: readonly OldDir[], secret: string,
  opts: { shouldStop: () => boolean; onProgress: (seen: number, total: number) => void }): Promise<OldCopy[]> {
  const io = plugin.secureRekeyIO, all = dirs.flatMap((d) => d.files), out: OldCopy[] = [];
  try {
    const now = await io.items(f);
    for (const { dir, files, items } of dirs) {
      for (const path of files) {
        if (opts.shouldStop()) return out;
        const parked = await plugin.encryption.openParkedKey(path, secret);
        if (!parked) continue;
        const id = parked.file.keyId, olderIds = replacedIds(parked.file);
        const copy: OldCopy = {
          oldKeyId: id, parked, targets: oldCopyTargets(items), when: null,
          left: { pending: false, damaged: [], unreadable: [], onOlder: [] }, elsewhere: onOlderKeys([], [], [], []), elsewhereWords: [],
        };
        out.push(copy);                                   // first, so its key is wiped if a step below throws
        if (oldKeyDirName(id) !== baseName(dir)) throw new Error("The old copy's key file belongs to another folder, so it can't be used.");
        const { keys: ring } = await unwrapPreviousKeys(parked.file, parked.dek);
        try {
          copy.left = await leftOnOldKey(now, new Set(items.map((i) => i.rel)), { keyId: id, dek: parked.dek, previous: ring }, (p) => io.read(p), { ...opts, olderKeyIds: olderIds });
        } finally { for (const k of ring) k.dek.fill(0); }
        if (opts.shouldStop()) return out;
        if (copy.left.pending) throw new Error(UNFINISHED(baseName(f)));
        copy.when = await plugin.encryption.parkedKeyReplacedOn(f, id, all);
        const older = olderIds.flatMap((keyId) => dirs.filter((d) => baseName(d.dir) === oldKeyDirName(keyId)).map((d) => ({ keyId, ...d })));
        copy.elsewhere = onOlderKeys(copy.targets, older, now, copy.left.onOlder);
        copy.elsewhereWords = elsewhereWords(copy.elsewhere, await Promise.all(copy.elsewhere.in.map(async ({ keyId: k }) => ({
          when: dayOf(await plugin.encryption.parkedKeyReplacedOn(f, k, all)), hasKey: older.some((d) => d.keyId === k && d.files.length > 0),
        }))));
        break;                                            // the other key files there hold the same key
      }
    }
  } catch (e) { forget(out); throw e; }
  return out.sort((x, y) => (y.when ?? "").localeCompare(x.when ?? ""));
}
const forget = (copies: readonly OldCopy[]): void => { for (const c of copies) c.parked.dek.fill(0); };

const dayOf = (at: string | null): string | null => {
  const t = at ? Date.parse(at) : NaN;
  return Number.isNaN(t) ? null : new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
};

class PickCopyModal extends Modal {
  private picked: OldCopy | null = null;
  constructor(app: App, private copies: readonly OldCopy[], private done: (c: OldCopy | null) => void) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("stashpad-export-modal");
    this.titleEl.setText("Which old copy?");
    this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: "That opens more than one old copy of this folder. Each is as it was when its key was replaced:" });
    for (const c of this.copies) {
      new Setting(this.contentEl).setName(dayOf(c.when) ?? "Date unknown").setDesc(oldCopyCountWords(countTargets(c.targets)) + (isPart(c.elsewhere) ? ` (${partWords(c.elsewhere.part)} in the folder now ${c.elsewhere.part.notes + c.elsewhere.part.files === 1 ? "isn't" : "aren't"} in it)` : ""))
        .addButton((b) => b.setButtonText("Use this one").onClick(() => { this.picked = c; this.close(); }));
    }
    this.contentEl.createDiv({ cls: "stashpad-export-footer" }).createEl("button", { text: "Cancel" }).addEventListener("click", () => this.close());
  }
  onClose(): void { this.contentEl.empty(); this.done(this.picked); }
}

/** What couldn't be brought over, by name. In a window, not a notice: notices
 *  are kept, and these are titles from a secure folder. */
class MissingModal extends Modal {
  constructor(app: App, private name: string, private lines: readonly string[]) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("stashpad-export-modal");
    this.titleEl.setText("Not everything is in it");
    this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: `“${this.name}” is made, with everything else. The old copy wasn't changed.` });
    const list = this.contentEl.createEl("ul", { cls: "stashpad-export-desc stashpad-old-copy-missing" });
    for (const l of this.lines) list.createEl("li", { text: l });
    const ok = this.contentEl.createDiv({ cls: "stashpad-export-footer" }).createEl("button", { cls: "mod-cta", text: "OK" });
    ok.addEventListener("click", () => this.close());
    ok.focus();
  }
  onClose(): void { this.contentEl.empty(); }
}

// ---- making the folder --------------------------------------------------------------

/** The new folder's path: "<name> (old copy)" next to `f`, or the next free
 *  number. Taken: anything there in any letter case, a secure folder another
 *  device made that hasn't synced here, a folder whose key file went missing. */
async function freeTarget(plugin: StashpadPlugin, f: string): Promise<string> {
  const parent = parentOf(f);
  const l = await plugin.app.vault.adapter.list(parent || "/");
  const taken = new Set([...l.files, ...l.folders].map((p) => baseName(p).toLowerCase()));
  for (const [k, v] of Object.entries(plugin.settings.folderEncPrefs ?? {})) {
    if (v?.secure && parentOf(clean(k)).toLowerCase() === parent.toLowerCase()) taken.add(baseName(k).toLowerCase());
  }
  for (;;) {
    const name = oldCopyFolderName(baseName(f), taken), path = inside(parent, name);
    if (plugin.encryption.missingKeyId(path) === null) {
      const t = await plugin.resolveNewStashpadTarget(path);
      const no = t.ok ? t.redirect?.from : t.verdict;
      if (no) throw new Error(nestBlockMessage(no));
      return path;
    }
    taken.add(name.toLowerCase());
  }
}

const pause = (ms: number): Promise<void> => new Promise((r) => { window.setTimeout(r, ms); });

/** Make the folder from `copy`. Null when the person stopped it. Throws with
 *  nothing made. */
async function build(plugin: StashpadPlugin, f: string, copy: OldCopy, win: RekeyProgressModal): Promise<{ folder: string; report: OldCopyReport } | null> {
  const io = plugin.secureRekeyIO, a = plugin.app.vault.adapter, enc = plugin.encryption;
  const keyId = newId(8), staging = inside(parentOf(f), oldCopyStagingName(keyId));
  const ring = { keyId, dek: copy.parked.dek, previous: [{ keyId: copy.oldKeyId, dek: copy.parked.dek }] };
  running.add(keyId);
  let placed = false;
  try {
    // First, so an app that closes at any point from here finds it again.
    setBuilding(plugin.app, keyId, { staging, keyId, folder: "" });
    const report = await copyOldFiles(copy.targets, ring, { read: (p) => io.read(p), write: (rel, bytes) => io.keep(`${staging}/${rel}`, bytes) },
      { shouldStop: () => win.stop, onProgress: (r) => win.say(`${r.seen} of ${r.total} files copied`) });
    if (report.stopped || win.stop) return null;
    if (!report.written.length) throw new Error("none of the old copy's files could be opened");
    // Looked at again: the folder was renamed or removed meanwhile, or something
    // else (a sync app) took files out of the hidden one.
    if (!(await a.exists(f))) throw new Error("the folder was moved or removed meanwhile");
    if ((await io.items(staging)).length !== report.written.length) throw new Error("some of the copied files aren't there any more");
    const folder = await freeTarget(plugin, f);
    await io.keep(`${staging}/${buildHomeFilename(folder)}`, new TextEncoder().encode(secureHomeText(keyId, new Date().toISOString())));
    const written = await enc.writeCopiedKey(staging, folder, copy.parked, keyId);
    if (win.stop) return null;
    setBuilding(plugin.app, keyId, { staging, keyId, folder });
    plugin.allowRecreate(folder);
    await plugin.createSecureFolder(folder, { built: { keyId, place: async () => {
      // Windows can hold a file open for a moment (a virus scanner).
      for (let n = 1; ; n++) {
        try { await a.rename(staging, folder); break; }
        catch (e) {
          if (!(await a.exists(staging)) && await a.exists(folder)) break;   // it did move
          if (n === 4) throw e;
          await pause(250 * n);
        }
      }
      placed = true;
      enc.copiedKeyPlaced(folder, written);
    } } });
    // The folder came from a hidden name, so Obsidian hasn't seen its files yet:
    // asking for a folder that's there makes it look.
    await a.mkdir(folder).catch(() => { /* it looks by itself later */ });
    plugin.rememberSecureHomeMark(folder, keyId);
    return { folder, report };
  } finally {
    running.delete(keyId);
    if (placed) setBuilding(plugin.app, keyId, null);
    else await clearHalfMadeCopies(plugin);
  }
}

// ---- the button ----------------------------------------------------------------------

/** Settings' "Open the old copy as a new folder…". */
export async function openOldCopyAsFolder(plugin: StashpadPlugin, folder: string, onDone?: () => void): Promise<void> {
  const f = clean(folder), name = baseName(f);
  const busy = (): string | null =>
    replaceKeyBusy.has(f) || ownPasswordBusy.has(f) || plugin.isSecureReplacing(f) || plugin.isSecureRekeyRunning(f) || isConverting(f)
      ? `“${name}” is still being worked on (a password or key change, or its old copy). Try again once that's done.`
      : plugin.secureRekeyUnfinished(f) ? UNFINISHED(name) : plugin.secureOpenBlockedReason();
  const no = busy();
  if (no) { notify(no, 10000); return; }
  const release = replaceKeyBusy.hold(f);                // nothing replaces the key or removes the copy meanwhile
  const finish = (): void => { release(); onDone?.(); };
  let dirs: OldDir[];
  try {
    await clearHalfMadeCopies(plugin);
    dirs = await parkedKeys(plugin, f);
  } catch (e) { finish(); notify(`Couldn't look at the old copy of “${name}”${why(e)}.`, 12000); return; }
  if (!dirs.some((d) => d.files.length)) {
    finish();
    notify(`The old copy of “${name}” has no key file that can be read, so it can't be opened. If this folder is still syncing, let that finish and try again. Otherwise look for “${SECURE_OLD_KEY_DIR}” in a backup.`, 15000);
    return;
  }
  let checking = false, closed = false;
  new EncryptionPasswordModal(plugin.app, {
    mode: "unlock", offerKeychain: false,
    title: `Open the old copy of “${name}”`,
    intro: `Enter the password or recovery key “${name}” had before its key was replaced. Stashpad makes a separate secure folder next to it that opens with it. The notes in it are as they were when the key was replaced, so later changes aren't there. “${name}” and its old copy aren't changed.`,
    currentPlaceholder: "Old password or recovery key",
    submitText: "Check",
    onCancel: () => { closed = true; if (!checking) finish(); },
    onSubmit: async ({ current }, say) => {
      if (!current) return "Enter the old password or recovery key.";
      checking = true;
      let copies: OldCopy[];
      try {
        dirs = await parkedKeys(plugin, f);               // again: sync may have brought more since the window opened
        copies = await openCopies(plugin, f, dirs, current, { shouldStop: () => closed, onProgress: (n, total) => say(`Checking ${n} of ${total}…`) });
      }
      catch (e) {
        if (closed) finish();
        const m = (e as Error)?.message ?? "";
        return m === KEY_CHECK_FAILED ? "Stashpad couldn't check that just now (this device may be short of memory). Nothing was changed. Try again."
          : fsErrorCode(e) ? `The old copy couldn't be read${fsCodeWords(e)}. Nothing was changed.` : stripFsDetail(m) || "That couldn't be checked. Nothing was changed.";
      } finally { checking = false; }
      if (closed) { forget(copies); finish(); return null; }
      if (!copies.length) return "That doesn't open the old copy. Use the password or recovery key from before the key was replaced, not the folder's new one."
        + (dirs.some((d) => d.items.length && !d.files.length) ? ` ${NO_KEY_WORDS}` : "");
      void askAndBuild(plugin, f, copies, current).catch((e: unknown) => notify(`Couldn't open the old copy of “${name}”${why(e)}. Nothing was made.`, 0))
        .finally(() => { forget(copies); finish(); });
      return null;
    },
  }).open();
}

async function askAndBuild(plugin: StashpadPlugin, f: string, copies: OldCopy[], secret: string): Promise<void> {
  const app = plugin.app, name = baseName(f);
  const copy = copies.length === 1 ? copies[0] : await new Promise<OldCopy | null>((r) => new PickCopyModal(app, copies, r).open());
  if (!copy) return;
  if (!copy.targets.length) { notify(`The old copy of “${name}” has no notes or files in it, so there's nothing to open.${copy.elsewhereWords.length ? ` ${copy.elsewhereWords.join(" ")}` : ""}`, copy.elsewhereWords.length ? 0 : 8000); return; }
  const target = await freeTarget(plugin, f);
  // Looked at once, so the question and the result say the same.
  const session = plugin.secureSessionFor(f);
  const unchecked = whyUnchecked(copy.when, session);
  const absent = absentFromCopy(unchecked ? [] : session?.headerList() ?? [], copy.targets, copy.when, copy.elsewhere.names);
  const yes = await new Promise<boolean>((r) => new ConfirmModal(app, "Open the old copy as a new folder?",
    oldCopyConfirmWords(name, baseName(target), countTargets(copy.targets), dayOf(copy.when), { elsewhere: copy.elsewhereWords, unchecked }), "Make the folder", r).open());
  if (!yes) return;
  const win = new RekeyProgressModal(app, `Opening the old copy of “${name}”`, "One file at a time, encrypted all the way. The new folder only appears once it's complete: if you stop, nothing is kept.");
  win.open();
  let made: { folder: string; report: OldCopyReport } | null;
  try { made = await build(plugin, f, copy, win); } finally { win.finish(); }
  if (!made) { notify(`Stopped. No folder was made from the old copy of “${name}”.`, 8000); return; }
  const newName = baseName(made.folder);
  const lines = [
    ...(isPart(copy.elsewhere) ? copy.elsewhereWords : []),
    ...oldCopyMissingLines(made.report, copy.left, absent, copy.elsewhere.names, (id) => plugin.secureSessionFor(f)?.header(id)?.title ?? null),
  ];
  const doubt = unchecked ? ` ${uncheckedWords(unchecked, name)}` : "";
  const more = made.report.otherVersions ? ` The old copy also has ${made.report.otherVersions === 1 ? "another version of 1 file" : `${made.report.otherVersions} other versions of files`} that weren't needed here.` : "";
  notify(`Made the secure folder “${newName}” from the old copy of “${name}”: ${oldCopyCountWords(made.report)}. It opens with the password or recovery key you typed.${lines.length ? " Not everything is in it." : ""}${doubt}${more}`, lines.length || more || doubt ? 0 : 12000);
  // The folder is whole from here on: a problem opening it loses nothing.
  try {
    if (await plugin.encryption.unlockFolder(made.folder, secret)) await plugin.activateViewForFolder(made.folder, { folderSwitch: true });
    else notify(`“${newName}” is there, but it couldn't be opened just now. Open it from the folder list.`, 12000);
  } catch { notify(`“${newName}” is there, but it couldn't be opened just now. Open it from the folder list.`, 12000); }
  if (lines.length) new MissingModal(app, newName, lines).open();
}
