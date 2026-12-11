// 0.636.0: secure folders step 8, "Split into separate files" (design §10a)
// for a LOCKABLE folder. Settings only (Encryption → the folder), a read-only
// look first, then the folder's name typed to confirm. Each one-file locked
// bundle becomes a split one (src/locked-group.ts: one sealed file per note,
// same `.stashenc` path, same key), one bundle at a time; the old bundle is
// parked in `_old-bundles/` until "Remove the old copies". New locks in the
// folder are written split from then on (FolderEncPrefs.splitLocked).
// Same security level as before: nothing about lock and unlock changes for
// the person, and notices carry counts only.
import { Modal, Platform, type App } from "obsidian";
import type StashpadPlugin from "./main";
import { ConfirmModal, TypeToConfirmModal } from "./modals";
import { notify } from "./notify";
import {
  splitOneBundle, isGroupIndex, isParkedOneFileBundle, removeGroupDir, lockedSubtreeOpensFully,
  openGroupIndex, groupSignature, findStoredTwice, groupIdOf,
  OLD_BUNDLES_DIR, SPLIT_TMP_EXT, STASHOLD_EXT, type SplitOutcome, type SplitDeviceCtx,
} from "./locked-group";
import { isEncryptedStash } from "./stash-crypto";
import { parkedGroupsIn, restoreParkedGroup } from "./encryption-ops";
import { isConverting } from "./convert-busy";
import { readOtherClaims, writeClaim, removeClaim, claimVerdict, claimWhen, CLAIM_WAIT_MS, type SplitClaim } from "./split-claim";
import { openCleanUpLeftovers } from "./locked-leftovers";

const clean = (p: string): string => (p ?? "").replace(/^\/+|\/+$/g, "");
const baseName = (p: string): string => clean(p).split("/").pop() || clean(p);
const mb = (n: number): string => n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;

/** Folders with a split window open or running. */
const busyFor = new Set<string>();
/** 0.637.0: is `folder` being split right now (Convert to secure folder waits). */
export function isSplitting(folder: string): boolean { return busyFor.has(clean(folder)); }

/** Does a locked file in `dir` belong to `folder`'s split? Its own locked notes
 *  (directly in it) and its archive (`<folder>/archive/…`), never trash, never
 *  a nested Stashpad folder's, never the parked copies. */
export function splitScopeHas(folder: string, path: string): boolean {
  const f = clean(folder);
  const i = path.lastIndexOf("/");
  const dir = i < 0 ? "" : path.slice(0, i);
  if (dir === f) return true;
  if (!dir.startsWith(`${f}/archive`)) return false;
  const rest = dir.slice(f.length + 1);
  return (rest === "archive" || rest.startsWith("archive/")) && !/(^|\/)(_old-bundles|_locked)(\/|$)/.test(rest);
}

function liveBlobsIn(plugin: StashpadPlugin, folder: string): string[] {
  return plugin.app.vault.getFiles()
    .filter((f) => f.extension === "stashenc" && splitScopeHas(folder, f.path) && !plugin.isTrashBlobPath(f.path))
    .map((f) => f.path).sort();
}
/** Temporary indexes from a split cut short whose `.stashenc` is gone: the
 *  run finishes them. */
function unfinishedIn(plugin: StashpadPlugin, folder: string): string[] {
  return plugin.app.vault.getFiles()
    .filter((f) => f.extension === SPLIT_TMP_EXT && splitScopeHas(folder, f.path))
    .map((f) => f.path.replace(new RegExp(`\\.${SPLIT_TMP_EXT}$`), ".stashenc"))
    .filter((blob) => !plugin.app.vault.getAbstractFileByPath(blob));
}

export interface SplitAnalysis {
  oneFile: number; split: number; other: number; unfinished: number;
  totalBytes: number; largestBytes: number;
  /** Desktop only: free memory now (os.freemem); null on mobile. */
  freeBytes: number | null;
  plainNotes: number;
}

/** The read-only look (§10's analysis, the parts that apply to a split): no
 *  key needed, nothing written. */
export async function analyzeSplit(plugin: StashpadPlugin, folder: string): Promise<SplitAnalysis> {
  const a = plugin.app.vault.adapter;
  const out: SplitAnalysis = { oneFile: 0, split: 0, other: 0, unfinished: unfinishedIn(plugin, folder).length, totalBytes: 0, largestBytes: 0, freeBytes: null, plainNotes: 0 };
  for (const p of liveBlobsIn(plugin, folder)) {
    let bytes: Uint8Array | null = null;
    try { bytes = new Uint8Array(await a.readBinary(p)); } catch { out.other++; continue; }
    if (isGroupIndex(bytes)) out.split++;
    else if (isEncryptedStash(bytes)) {
      out.oneFile++;
      out.totalBytes += bytes.length;
      out.largestBytes = Math.max(out.largestBytes, bytes.length);
    } else out.other++;
  }
  if (Platform.isDesktopApp) {
    try {
      const os = (window as unknown as { require?: (m: string) => { freemem?: () => number } }).require?.("os");
      out.freeBytes = typeof os?.freemem === "function" ? os.freemem() : null;
    } catch { out.freeBytes = null; }
  }
  out.plainNotes = plugin.app.vault.getMarkdownFiles().filter((f) => (f.parent?.path ?? "") === clean(folder)).length;
  return out;
}

/** The look, in words. Pure, for the unit test. Memory: a one-file bundle has
 *  to be opened whole once more, about 3× its size. */
export function splitAnalysisWords(name: string, r: SplitAnalysis): { lines: string[]; warn: string | null; nothingToDo: boolean } {
  const lines: string[] = [];
  const need = r.largestBytes * 3;
  lines.push(r.oneFile
    ? `${r.oneFile} locked ${r.oneFile === 1 ? "note group is" : "note groups are"} stored as one file each (${mb(r.totalBytes)} in all; the biggest is ${mb(r.largestBytes)}).`
    : "No locked notes here are stored as one file.");
  if (r.split) lines.push(`${r.split} ${r.split === 1 ? "is" : "are"} already split.`);
  if (r.unfinished) lines.push(`${r.unfinished} split${r.unfinished === 1 ? " was" : "s were"} cut short last time and will be finished.`);
  if (r.other) lines.push(`${r.other} locked ${r.other === 1 ? "file isn't a note group" : "files aren't note groups"} (or couldn't be read) and will stay as ${r.other === 1 ? "it is" : "they are"}.`);
  lines.push("Deleted notes in the folder's trash, and single locked files, stay as they are.");
  if (r.oneFile) lines.push(`Memory: the biggest needs about ${mb(need)} free while it's split.${r.freeBytes == null ? " This device can't tell how much is free; if the folder is big, split it on a computer." : ` About ${mb(r.freeBytes)} is free now.`}`);
  const warn = r.oneFile && r.freeBytes != null && r.freeBytes < need
    ? `There may not be enough free memory for the biggest one. Close other apps first, or split “${name}” on another computer.`
    : null;
  return { lines, warn, nothingToDo: r.oneFile === 0 && r.unfinished === 0 };
}

export function splitIntroWords(name: string): string[] {
  return [
    `Stashpad stores each group of locked notes in “${name}” as one encrypted file. Splitting stores each note (and each attached file) as its own encrypted file instead, with the same key and password. Locking and unlocking work as before.`,
    "Why: a damaged file then loses one note, not the whole group; a sync conflict touches one note; and turning the folder into a secure folder later doesn't have to open everything at once.",
    `It goes one group at a time. Each new file is read back and checked before anything else happens, and the old file is kept in the folder's “${OLD_BUNDLES_DIR}” folder until you remove it. New notes you lock here are stored split from now on.`,
    "Update Stashpad on all your devices first: an older version can't open a split group. Do this on one device only.",
  ];
}

export interface SplitReport {
  total: number; seen: number; counts: Record<SplitOutcome, number>; stopped: boolean;
  /** 0.643.0: another device is splitting this folder (its claim); nothing ran. */
  refusedBy?: { name: string; startedAt: number | null };
  /** 0.643.0: sets of locked notes stored twice after the run (another
   *  device split the same group too); both copies open. */
  twice?: number;
}

const OWN_SPLITS_KEY = "stashpad-split-own-groups";
const OWN_SPLITS_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** 0.643.0 (D, group 3): this device's side of a split (src/locked-group.ts
 *  SplitDeviceCtx). The group ids it started are kept in Obsidian's local
 *  storage, which is never synced, so a temporary index arriving from another
 *  device is never mistaken for this one's. */
export function splitDeviceCtx(plugin: StashpadPlugin): SplitDeviceCtx {
  const load = (): Record<string, number> => {
    try {
      const v: unknown = plugin.app.loadLocalStorage(OWN_SPLITS_KEY);
      const o: unknown = typeof v === "string" ? JSON.parse(v) : v;
      return o && typeof o === "object" ? o as Record<string, number> : {};
    } catch { return {}; }
  };
  return {
    ours: (g) => Object.prototype.hasOwnProperty.call(load(), g),
    markOurs: (g) => {
      const o = load();
      const now = Date.now();
      for (const [k, t] of Object.entries(o)) if (typeof t !== "number" || now - t > OWN_SPLITS_KEEP_MS) delete o[k];
      o[g] = now;
      plugin.app.saveLocalStorage(OWN_SPLITS_KEY, JSON.stringify(o));
    },
    now: () => Date.now(),
    mtime: (p) => fileMtime(plugin, p),
    groupInUse: (g, except) => groupNamedElsewhere(plugin, g, except),
  };
}

/** 0.648.0 (review round 1): does any locked file, unfinished split or parked
 *  index other than `except` name group `g` (by its plain header)? A file that
 *  can't be read, or (no partial reads, on mobile) is too big to read whole
 *  just for this, counts as "yes": its parts then stay (Clean up's rules
 *  decide about them later), never removed on a guess. */
async function groupNamedElsewhere(plugin: StashpadPlugin, g: string, except: string): Promise<boolean> {
  const a = plugin.app.vault.adapter;
  for (const f of plugin.app.vault.getFiles()) {
    if (f.path === except || (f.extension !== "stashenc" && f.extension !== SPLIT_TMP_EXT && f.extension !== STASHOLD_EXT)) continue;
    try {
      let head = await plugin.readFirstBytes(f.path, 64);
      if (!head) {
        if ((f.stat?.size ?? 0) > 16 * 1024 * 1024) return true;
        head = new Uint8Array(await a.readBinary(f.path));
      }
      if (isGroupIndex(head) && groupIdOf(head) === g) return true;
    } catch { return true; }
  }
  return false;
}
async function fileMtime(plugin: StashpadPlugin, p: string): Promise<number | null> {
  try { const s = await plugin.app.vault.adapter.stat(p); return typeof s?.mtime === "number" ? s.mtime : null; } catch { return null; }
}

/** The name this device's claim shows the other device: its Obsidian Sync
 *  name when there is one (the person's own label), else Stashpad's random
 *  device id. */
function deviceLabel(plugin: StashpadPlugin): string {
  const sync = (plugin.app as unknown as {
    internalPlugins?: { plugins?: Record<string, { instance?: { deviceName?: unknown } }> };
  }).internalPlugins?.plugins?.sync?.instance;
  const n = typeof sync?.deviceName === "string" ? sync.deviceName.trim() : "";
  return n || plugin.deviceId();
}

/** 0.643.0: is another device splitting `folder` right now (its claim)? */
export async function otherDeviceSplitting(plugin: StashpadPlugin, folder: string): Promise<{ name: string; startedAt: number | null } | null> {
  const v = claimVerdict(null, await readOtherClaims(plugin.app.vault.adapter, clean(folder), plugin.deviceId(), (p) => fileMtime(plugin, p)), Date.now());
  return v.go ? null : v.by;
}

/** 0.643.0: locked notes in `folder` (and its archive) stored twice: split
 *  indexes whose entries are identical (both open). Returns each set of
 *  paths. Needs the key; a group that won't open is skipped. */
export async function storedTwiceIn(plugin: StashpadPlugin, folder: string): Promise<string[][]> {
  const a = plugin.app.vault.adapter;
  const items: { path: string; signature: string }[] = [];
  for (const p of liveBlobsIn(plugin, folder)) {
    let bytes: Uint8Array;
    try { bytes = new Uint8Array(await a.readBinary(p)); } catch { continue; }
    if (!isGroupIndex(bytes)) continue;
    const key = await plugin.ensureFolderUnlocked(p.slice(0, p.lastIndexOf("/")));
    if (!key) continue;
    try { items.push({ path: p, signature: groupSignature(await openGroupIndex(bytes, key)) }); } catch { /* won't open: not counted */ }
    finally { key.fill(0); }
  }
  return findStoredTwice(items);
}

/** Run the split over the folder. Sets `splitLocked` first, so new locks are
 *  written split even if this stops part-way. One bundle at a time; each uses
 *  the key of the folder it sits in (the archive shares the folder's key).
 *  0.643.0: only one device at a time (src/split-claim.ts), and each group's
 *  split touches only this device's own files. */
export async function runSplit(
  plugin: StashpadPlugin, folder: string,
  opts: { onProgress?: (r: SplitReport) => void; shouldStop?: () => boolean; onWaiting?: () => void; claimWaitMs?: number } = {},
): Promise<SplitReport | null> {
  const f = clean(folder);
  const dek = await plugin.ensureFolderUnlocked(f);
  if (!dek) return null;
  dek.fill(0);
  const a = plugin.app.vault.adapter;
  const ctx = splitDeviceCtx(plugin);
  const device = plugin.deviceId();
  const report: SplitReport = { total: 0, seen: 0, counts: { done: 0, resumed: 0, already: 0, "not-notes": 0, "wont-open": 0, missing: 0, elsewhere: 0, failed: 0 }, stopped: false };
  // Another device's claim: refuse before anything changes.
  let v = claimVerdict(null, await readOtherClaims(a, f, device, ctx.mtime), Date.now());
  if (!v.go) { report.refusedBy = v.by; report.stopped = true; return report; }
  const mine: SplitClaim = { v: 1, device, name: deviceLabel(plugin), startedAt: Date.now(), refreshedAt: Date.now() };
  await writeClaim(a, f, mine);
  try {
    // Give a claim written at the same moment elsewhere time to arrive.
    opts.onWaiting?.();
    const until = Date.now() + (opts.claimWaitMs ?? CLAIM_WAIT_MS);
    while (Date.now() < until) {
      if (opts.shouldStop?.()) { report.stopped = true; return report; }
      await new Promise((r) => window.setTimeout(r, Math.min(250, Math.max(0, until - Date.now()))));
    }
    v = claimVerdict(mine, await readOtherClaims(a, f, device, ctx.mtime), Date.now());
    if (!v.go) { report.refusedBy = v.by; report.stopped = true; return report; }
    const prefs = plugin.settings.folderEncPrefs ?? {};
    if (prefs[f]?.splitLocked !== true) {
      plugin.settings.folderEncPrefs = { ...prefs, [f]: { ...(prefs[f] ?? {}), splitLocked: true } };
      await plugin.saveSettings();
    }
    const blobs = [...new Set([...unfinishedIn(plugin, f), ...liveBlobsIn(plugin, f)])];
    report.total = blobs.length;
    opts.onProgress?.(report);
    for (const blob of blobs) {
      if (opts.shouldStop?.()) { report.stopped = true; break; }
      // Refreshed before each group, so a long run never looks stale.
      mine.refreshedAt = Date.now();
      try { await writeClaim(a, f, mine); } catch { /* the earlier write still holds for 2 hours */ }
      const dir = blob.slice(0, blob.lastIndexOf("/"));
      const key = await plugin.ensureFolderUnlocked(dir);
      if (!key) { report.stopped = true; break; }
      try {
        const r = await splitOneBundle(a, blob, key, ctx);
        report.counts[r.outcome]++;
        if (r.outcome === "failed") console.warn("[Stashpad] split: one locked group couldn't be split", r.detail);
      } catch (e) {
        report.counts.failed++;
        console.warn("[Stashpad] split: one locked group couldn't be split", (e as Error).message);
      } finally { key.fill(0); }
      report.seen++;
      opts.onProgress?.(report);
    }
    // Another device's split of the same group may have arrived too.
    try { report.twice = (await storedTwiceIn(plugin, f)).length; } catch { /* not counted */ }
    return report;
  } finally {
    await removeClaim(a, f, device);
  }
}

// 0.644.0 (D, group 1): "Remove the old copies" (removableOldCopies /
// removeOldCopies, a hard delete of the parked one-file copies only) is
// replaced by "Clean up leftovers…" (src/locked-leftovers.ts): every kind of
// sealed leftover, judged group by group, moved to the trash with Undo.

// ------------------------------------------------------------------ windows ----

class SplitLookModal extends Modal {
  private go = false;
  constructor(app: App, private name: string, private r: SplitAnalysis, private onDone: (go: boolean) => void) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("stashpad-export-modal", "stashpad-split-modal");
    this.titleEl.setText(`Split “${this.name}” into separate files`);
    for (const p of splitIntroWords(this.name)) this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: p });
    const w = splitAnalysisWords(this.name, this.r);
    const ul = this.contentEl.createEl("ul", { cls: "stashpad-export-desc stashpad-confirm-bullets" });
    for (const l of w.lines) ul.createEl("li", { text: l });
    if (w.warn) this.contentEl.createEl("p", { cls: "stashpad-export-desc stashpad-split-warn", text: w.warn });
    const row = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    if (!w.nothingToDo) row.createEl("button", { cls: w.warn ? "" : "mod-cta", text: "Continue…" }).onclick = () => { this.go = true; this.close(); };
    row.createEl("button", { text: w.nothingToDo ? "Close" : "Cancel" }).onclick = () => this.close();
  }
  onClose(): void { this.contentEl.empty(); const g = this.go; this.go = false; this.onDone(g); }
}

class SplitProgressModal extends Modal {
  stop = false;
  private line!: HTMLElement;
  private running = true;
  constructor(app: App, private name: string) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("stashpad-export-modal", "stashpad-split-modal");
    this.titleEl.setText(`Splitting “${this.name}”`);
    this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: "One group at a time. Stopping is always safe: what isn't done yet stays as one file, and you can continue later." });
    this.line = this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: "Looking at the folder's locked notes…", attr: { role: "status", "aria-live": "polite" } });
    const row = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    const stopBtn = row.createEl("button", { text: "Stop" });
    stopBtn.onclick = () => { this.stop = true; stopBtn.disabled = true; this.line.setText("Stopping after this group…"); };
  }
  show(r: SplitReport): void {
    if (!this.line?.isConnected || this.stop) return;
    this.line.setText(`${r.seen} of ${r.total} looked at · ${r.counts.done + r.counts.resumed} split`);
  }
  /** 0.643.0: the ~15 s wait for another device's claim to arrive. */
  waiting(): void {
    if (!this.line?.isConnected || this.stop) return;
    this.line.setText("Making sure no other device is splitting this folder (about 15 seconds)…");
  }
  finish(): void { this.running = false; this.close(); }
  onClose(): void { if (this.running) this.stop = true; this.contentEl.empty(); }
}

/** The outcome, in words. Pure, for the unit test. */
export function splitOutcomeWords(name: string, r: SplitReport, now = Date.now()): { text: string; offerRemove: boolean } {
  // 0.643.0: refused before anything changed (another device's claim).
  if (r.refusedBy) {
    const when = claimWhen(r.refusedBy.startedAt, now);
    return {
      text: `Another device (“${r.refusedBy.name}”) is splitting “${name}”${when ? `; it started ${when}` : ""}. Nothing was changed here. Let it finish there. If it stopped part-way (closed before it was done), you can split here 2 hours after it was last active.`,
      offerRemove: false,
    };
  }
  const split = r.counts.done + r.counts.resumed;
  const kept = r.counts["not-notes"] + r.counts["wont-open"];
  const parts = [`${split === 1 ? "1 group" : `${split} groups`} of locked notes in “${name}” ${split === 1 ? "is" : "are"} split now.`];
  if (r.counts.already) parts.push(`${r.counts.already} ${r.counts.already === 1 ? "was" : "were"} already split.`);
  if (kept) parts.push(`${kept} locked ${kept === 1 ? "file was" : "files were"} left as one file (not a note group, or this key doesn't open ${kept === 1 ? "it" : "them"}).`);
  if (r.counts.elsewhere) parts.push(`${r.counts.elsewhere} ${r.counts.elsewhere === 1 ? "wasn't" : "weren't"} touched: another device is splitting ${r.counts.elsewhere === 1 ? "it" : "them"} right now.`);
  if (r.counts.failed) parts.push(`${r.counts.failed} couldn't be split this time and ${r.counts.failed === 1 ? "was" : "were"} left exactly as before. Try again from Encryption settings.`);
  if (r.twice) parts.push(`${r.twice === 1 ? "1 group of locked notes is" : `${r.twice} groups of locked notes are`} now stored twice (another device split ${r.twice === 1 ? "it" : "them"} too). Both copies open; unlock only one of each, or the notes come back twice.`);
  if (r.stopped) parts.push("Stopped: the rest stay as one file each; continue from Encryption settings.");
  return { text: parts.join(" "), offerRemove: r.counts.done > 0 && !r.stopped && r.counts.failed === 0 && !r.counts.elsewhere && !r.twice };
}

/** Settings → Encryption → the folder → "Split into separate files…". */
export async function openSplitFolder(plugin: StashpadPlugin, folder: string, redraw: () => void): Promise<void> {
  const f = clean(folder);
  const name = baseName(f);
  if (busyFor.has(f)) { notify(`“${name}” is already being split.`); return; }
  if (plugin.settings.folderEncPrefs?.[f]?.secure) { notify("Secure folders already keep one file per note."); return; }
  if (isConverting(f)) { notify(`“${name}” is being converted to a secure folder.`); return; }
  // 0.643.0: said up front too (the run checks again before changing anything).
  const other = await otherDeviceSplitting(plugin, f);
  if (other) { notify(splitOutcomeWords(name, { total: 0, seen: 0, counts: { done: 0, resumed: 0, already: 0, "not-notes": 0, "wont-open": 0, missing: 0, elsewhere: 0, failed: 0 }, stopped: true, refusedBy: other }).text, 15000); return; }
  // Only the run marks the folder busy (runWithProgress); the look and the
  // type-the-name window change nothing, so two of them open at once is harmless.
  const look = await analyzeSplit(plugin, f);
  new SplitLookModal(plugin.app, name, look, (go) => {
    if (!go) return;
    new TypeToConfirmModal(plugin.app, {
      title: `Split “${name}”?`,
      body: `Type the folder's name to split its locked notes into separate files. The old files are kept in “${OLD_BUNDLES_DIR}” until you remove them.`,
      phrase: name,
      confirmText: "Split",
      onConfirm: async () => { await runWithProgress(plugin, f, redraw); },
    }).open();
  }).open();
}

async function runWithProgress(plugin: StashpadPlugin, f: string, redraw: () => void): Promise<void> {
  const name = baseName(f);
  if (busyFor.has(f)) { notify(`“${name}” is already being split.`); return; }
  if (isConverting(f)) { notify(`“${name}” is being converted to a secure folder.`); return; }
  busyFor.add(f);
  const win = new SplitProgressModal(plugin.app, name);
  win.open();
  let report: SplitReport | null = null;
  try {
    report = await runSplit(plugin, f, { onProgress: (r) => win.show(r), shouldStop: () => win.stop, onWaiting: () => win.waiting() });
  } catch (e) {
    notify(`Couldn't split “${name}”: ${(e as Error).message} Nothing that wasn't finished was changed.`, 15000);
  } finally {
    win.finish();
    busyFor.delete(f);
  }
  redraw();
  if (!report) return;
  const w = splitOutcomeWords(name, report);
  if (!w.offerRemove) { notify(w.text, 15000); return; }
  // 0.644.0: the offer opens Clean up leftovers (it shows what it would move
  // to the trash, and keeps anything not proven spare).
  new ConfirmModal(plugin.app, `“${name}” is split`,
    `${w.text} The old one-file copies are still in “${OLD_BUNDLES_DIR}”. Clean them up now, or keep them until you've checked your notes unlock on all your devices (“Clean up leftovers…” in Encryption settings, any time).`,
    "Clean up now…", (ok) => {
      if (ok) void openCleanUpLeftovers(plugin, f, redraw);
    }, "Later").open();
}


/** For the Settings row: does the folder still hold one-file locked notes, or
 *  a split cut short? Cheap guess from the file list (sizes aren't read);
 *  the look reads them. */
export function splitWorthOffering(plugin: StashpadPlugin, folder: string): boolean {
  return liveBlobsIn(plugin, folder).length > 0 || unfinishedIn(plugin, folder).length > 0;
}

/** Is `path` a parked file belonging to `folder` (in its `_old-bundles/`, or
 *  parked in place next to its locked notes)? */
function parkedInScope(folder: string, path: string): boolean {
  const dir = path.slice(0, path.lastIndexOf("/"));
  const base = dir.endsWith(`/${OLD_BUNDLES_DIR}`) ? dir.slice(0, -OLD_BUNDLES_DIR.length - 1) : dir;
  return splitScopeHas(folder, `${base}/x`);
}

/** For the Settings row (cheap: file list only). */
export function hasParkedFiles(plugin: StashpadPlugin, folder: string): boolean {
  return plugin.app.vault.getFiles().some((x) => x.extension === STASHOLD_EXT && parkedInScope(folder, x.path));
}

/** 0.636.0 (blind review round 3): Settings → "Put back" the locked notes an
 *  "Unlock what's here" couldn't read, so they can be unlocked once their
 *  files have arrived. They show as locked notes again (named by a random id;
 *  their sidecar went with the unlock). */
export async function openPutBackParked(plugin: StashpadPlugin, folder: string, redraw: () => void): Promise<void> {
  const f = clean(folder);
  const name = baseName(f);
  const list = await parkedGroupsIn(plugin.app, (p) => parkedInScope(f, p));
  if (!list.length) { notify(`“${name}” has no locked notes waiting to be put back.`); redraw(); return; }
  new ConfirmModal(plugin.app, "Put the unread locked notes back?",
    `${list.length === 1 ? "1 group" : `${list.length} groups`} of locked notes in “${name}” couldn't be read when ${list.length === 1 ? "it was" : "they were"} unlocked. Put back, ${list.length === 1 ? "it shows" : "they show"} as locked notes again; unlock ${list.length === 1 ? "it" : "them"} once the missing files have synced. Notes that came back before aren't brought back twice.`,
    "Put back", (ok) => {
      if (!ok) return;
      void (async () => {
        let n = 0, failed = 0, why = "";
        for (const p of list) {
          try { await restoreParkedGroup(plugin.app, p); n++; }
          catch (e) { failed++; why ||= (e as Error).message; console.warn("[Stashpad] couldn't put a parked group back", (e as Error).message); }
        }
        notify(`Put back ${n} locked note group${n === 1 ? "" : "s"} in “${name}”.${failed ? ` ${failed} couldn't be put back: ${why}` : ""}`, failed ? 15000 : undefined);
        redraw();
      })();
    }).open();
}
