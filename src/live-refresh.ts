import { App, Notice, Platform } from "obsidian";
import { CheckResult, EngineState, WorkItem, runCheck } from "./live-refresh-engine";
import { obsidianSides } from "./live-refresh-io";
import { isArchiveSubfolderPath, isArchivedPath } from "./types";

/**
 * 0.624.0: Live refresh for a vault on a network drive.
 *
 * Obsidian hears about changed files from the operating system's file
 * watcher, and on a network drive changes made from other computers often
 * never reach it: a teammate's new note doesn't show in Stashpad (or fire a
 * team notification) until Obsidian restarts. This checks the Stashpad
 * folders on a timer and asks Obsidian to re-read whatever differs; the usual
 * vault events then update open Stashpad views and the team notifier. Every
 * re-read also fires REREAD_EVENT, so the authorship tracker never takes the
 * teammate's edit for this user's (arrived-elsewhere.ts).
 *
 * The engine is shared with the Shared Drive Refresh plugin, which does the
 * same for a whole vault. With that plugin on, this setting should stay off
 * so the drive isn't read twice.
 *
 * Desktop only. It never writes to disk.
 */

export interface LiveRefreshHost {
  app: App;
  settings: { liveRefresh: boolean; liveRefreshSeconds: number };
  discoverStashpadFolders(): string[];
}

/** Folders looked at per check; Stashpad folders are small, so one check usually covers them all. */
const FOLDER_BUDGET = 500;
const STAT_BUDGET = 20000;
/** A second look at possible removals comes this long after the first. */
const CONFIRM_DELAY_MS = 6000;
export const LIVE_REFRESH_MIN_SECONDS = 5;
/**
 * The timer ticks this often and reads the settings each time, so a change
 * made here, or synced in from another computer, takes effect within seconds.
 */
const HEARTBEAT_MS = 5000;
/** Coming back to Obsidian checks at most this often. */
const FOCUS_GAP_MS = 5000;

export interface LiveRefreshSummary {
  ran: boolean;
  unreachable: boolean;
  folders: number;
  files: number;
  added: number;
  changed: number;
  removed: number;
  /** Folders whose missing notes wait for a second look. */
  pending: number;
}

/** Stashpad's own files (`.stashsec` secure notes, the folder key copy, `.stashmeta`, …) count as notes. */
function checksEditsOf(path: string): boolean {
  if (isArchiveSubfolderPath(path) || isArchivedPath(path) || /(^|\/)_?trash\//.test(path)) return false;
  const name = path.slice(path.lastIndexOf("/") + 1);
  const ext = name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "";
  return ext === "md" || ext.startsWith("stash");
}

export class LiveRefresh {
  private readonly state = new EngineState();
  private pass: WorkItem[] = [];
  private pendingRemoval = new Set<string>();
  private heartbeat: number | null = null;
  private confirmTimer: number | null = null;
  /** The second look was asked for by a check made by hand (runs even with the setting off). */
  private confirmManual = false;
  private running: Promise<LiveRefreshSummary> | null = null;
  private stopped = false;
  /** Set once startup is done; checks before that would beat the team notifier's arming. */
  private armed = false;
  private lastTimedCheck = 0;
  private lastFocusCheck = 0;

  constructor(private readonly host: LiveRefreshHost) {}

  /** Start the heartbeat (after layout-ready, once the team notifier is armed). Safe to call again. */
  restart(): void {
    if (this.stopped || !Platform.isDesktopApp) return;
    this.armed = true;
    if (this.heartbeat !== null) return;
    this.heartbeat = window.setInterval(() => this.tick(), HEARTBEAT_MS);
  }

  stop(): void {
    this.stopped = true;
    if (this.heartbeat !== null) window.clearInterval(this.heartbeat);
    if (this.confirmTimer !== null) window.clearTimeout(this.confirmTimer);
    this.heartbeat = null;
    this.confirmTimer = null;
  }

  private tick(): void {
    if (!this.host.settings.liveRefresh) return;
    const seconds = Math.max(LIVE_REFRESH_MIN_SECONDS, Number(this.host.settings.liveRefreshSeconds) || 15);
    const now = Date.now();
    if (now - this.lastTimedCheck < seconds * 1000 - HEARTBEAT_MS / 2) return;
    this.lastTimedCheck = now;
    void this.check(false);
  }

  /** Coming back to Obsidian: check soon rather than at the next tick. */
  onFocus(): void {
    if (!this.armed || !this.host.settings.liveRefresh) return;
    const now = Date.now();
    if (now - this.lastFocusCheck < FOCUS_GAP_MS) return;
    this.lastFocusCheck = now;
    void this.check(false);
  }

  /**
   * One check. A timed check reuses one already running; a check made by hand
   * waits for it and then runs its own, and runs even with the setting off.
   */
  async check(manual: boolean, onlyFolders?: string[]): Promise<LiveRefreshSummary> {
    if (this.running) {
      if (!manual) return this.running;
      await this.running.catch(() => undefined);
      if (this.running !== null) return this.running;
    }
    this.running = this.run(manual, onlyFolders).finally(() => {
      this.running = null;
    });
    return this.running;
  }

  /** The command: check now and say what happened. */
  async checkWithNotice(): Promise<void> {
    if (!Platform.isDesktopApp) {
      new Notice("Checking for changes on disk works on desktop only.");
      return;
    }
    const r = await this.check(true);
    if (!r.ran) {
      new Notice("Couldn't check: this works in the desktop app, in a vault stored in a folder.");
      return;
    }
    if (r.unreachable) {
      new Notice("Couldn't read the vault folder, so nothing was changed. Is the drive connected?");
      return;
    }
    const notes = (n: number, what: string) => `${n} ${what} note${n === 1 ? "" : "s"}`;
    const parts: string[] = [];
    if (r.added) parts.push(notes(r.added, "new"));
    if (r.changed) parts.push(notes(r.changed, "edited"));
    if (r.removed) parts.push(notes(r.removed, "removed"));
    let text = parts.length
      ? `Picked up ${parts.join(", ")} from other computers.`
      : `No changes on disk (checked ${r.folders} folder${r.folders === 1 ? "" : "s"}, ${r.files} note${r.files === 1 ? "" : "s"}).`;
    if (r.pending) text += " Some notes look deleted; they're checked again in a few seconds before they're removed.";
    new Notice(text);
  }

  private async run(manual: boolean, onlyFolders?: string[]): Promise<LiveRefreshSummary> {
    const summary: LiveRefreshSummary = { ran: false, unreachable: false, folders: 0, files: 0, added: 0, changed: 0, removed: 0, pending: 0 };
    if (this.stopped || (!manual && (!this.armed || !this.host.settings.liveRefresh))) return summary;
    const sides = obsidianSides(this.host.app);
    if (!sides) return summary;
    summary.ran = true;

    const realOf = (folder: string) => sides.vault.realPathOf(folder);
    const add = (r: CheckResult): void => {
      summary.folders += r.foldersListed + r.foldersUnchanged;
      summary.files += r.filesChecked;
      summary.added += r.added;
      summary.changed += r.changed;
      summary.removed += r.removed;
      summary.unreachable ||= r.unreachable || r.aborted;
      for (const f of r.pendingRemovalFolders) this.pendingRemoval.add(f);
    };
    const opts = (folderBudget: number) => ({
      checkEdits: checksEditsOf,
      folderBudget,
      statBudget: STAT_BUDGET,
      shouldStop: () => this.stopped || (!manual && !this.host.settings.liveRefresh),
    });

    const stashpadFolders = onlyFolders ? [] : this.host.discoverStashpadFolders();
    // Without subfolders: removals waiting for their second look, and the
    // folders that hold Stashpad folders, where one made on another computer
    // would appear.
    const quick = new Set<string>(onlyFolders ?? this.pendingRemoval);
    for (const f of stashpadFolders) quick.add(f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "");
    this.pendingRemoval.clear();
    if (quick.size) {
      add(
        await runCheck(
          sides.io,
          sides.vault,
          this.state,
          [...quick].map((folder) => ({ folder, real: realOf(folder), deep: false })),
          opts(quick.size)
        )
      );
    }

    // The Stashpad folders, with their subfolders, continuing across checks if there are many.
    if (!onlyFolders && !summary.unreachable) {
      if (!this.pass.length) {
        this.pass = stashpadFolders.map((folder) => ({ folder, real: realOf(folder), deep: true }));
      }
      if (this.pass.length) {
        const r = await runCheck(sides.io, sides.vault, this.state, this.pass, opts(manual ? FOLDER_BUDGET * 4 : FOLDER_BUDGET));
        add(r);
        this.pass = r.remaining;
      }
    }

    summary.pending = this.pendingRemoval.size;
    if (this.pendingRemoval.size) this.scheduleConfirm(manual);
    return summary;
  }

  private scheduleConfirm(manual: boolean): void {
    if (manual) this.confirmManual = true;
    if (this.confirmTimer !== null || this.stopped) return;
    this.confirmTimer = window.setTimeout(() => {
      this.confirmTimer = null;
      const byHand = this.confirmManual;
      this.confirmManual = false;
      const folders = [...this.pendingRemoval];
      if (folders.length) void this.check(byHand, folders);
    }, CONFIRM_DELAY_MS);
  }
}
