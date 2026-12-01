import { trashVaultFile } from "./trash";
import { Notice, Platform, Plugin, SuggestModal, FuzzySuggestModal, Modal, Setting, TFile, TFolder, WorkspaceLeaf, apiVersion, setIcon, debounce, type App, type CachedMetadata, type Events, type TAbstractFile } from "obsidian";
import { SIBLINGS_KEY, wikilinkName } from "./sheets-versions";
import { freshId, hasFmValue, newId, readId, sameId } from "./id-service";
import { type ComposerDraft, STASHPAD_DETAIL_VIEW_TYPE, STASHPAD_FOLDER_PANEL_VIEW_TYPE, STASHPAD_PANELS_VIEW_TYPE, STASHPAD_VIEW_TYPE, STASHPAD_HOVER_SOURCE, parseAuthorRef, toAttachmentLink, owningFolder, isInReservedSubfolder, isArchiveSubfolderPath, archiveSubfolderOf, type PinnedNoteRef, type StashpadId , isReservedSubfolderName} from "./types";
import { StashpadDetailView, openStashpadDetailView } from "./detail-view";
import { StashpadView, properCaseFolderPath, DeletedTrashSuggestModal } from "./view";
import { QuickCaptureModal } from "./quick-capture";
import { NoteHistoryStore } from "./note-history";
import { SettingsBackupStore } from "./settings-backup";
import { stageEntriesToFolder, importStagedFolder, writeXvFolderPointer, readXvFolderPointer, folderTransferAvailable } from "./cross-vault-folder";
import { normalizeSnippet } from "./snippets";
import { StashpadTrashView, openTrashView } from "./trash-view";
import { ReEncryptScheduler } from "./reencrypt-scheduler";
import { LiveRefresh } from "./live-refresh";
import { REREAD_EVENT, arrivedFromElsewhere, noteArrivalFailed, noteArrivalPending, noteArrived, renameArrived } from "./arrived-elsewhere";
import { StashpadAggregateView, openAggregateView } from "./aggregate-view";
import { cmdExportLockedBlob } from "./commands/io-cmds";
import { STASHPAD_TRASH_VIEW_TYPE, STASHPAD_AGGREGATE_VIEW_TYPE, STASHPAD_KANBAN_VIEW_TYPE, STASHPAD_FOCUS_VIEW_TYPE, STASHPAD_SHOWCASE_VIEW_TYPE, STASHPAD_LOG_VIEW_TYPE, STASHPAD_NOTIFICATIONS_VIEW_TYPE, RESERVED_FRONTMATTER } from "./types";
import { StashpadKanbanView, openKanbanView } from "./kanban-view";
import { StashpadFocusView, openFocusView } from "./focus-view";
import { FocusService } from "./focus-service";
import { installLayoutProbe, type LayoutProbe } from "./layout-probe";
import { StashpadShowcaseView, installAttachmentRenameSync, openShowcaseView } from "./showcase-view";
import { StashpadLogView, StashpadNotificationsView, openStashpadLogView, openStashpadNotificationsView } from "./activity-views";
import { StashpadPanelsView, openStashpadPanelsView, openStashpadSinglePanel, PANEL_REGISTRY, type PanelId } from "./panels-view";
import { TaskReviewModal } from "./task-review-modal";
import { StashpadFolderPanelView, openFolderPanelView } from "./folder-panel-view";
// 0.301.0: searchable modal to jump to any Stashpad view.
import { ViewLauncherModal } from "./view-launcher";
import { EncryptionService, defaultEncryptionConfig, StaleSecureMarkerError } from "./encryption-service";
import { lockSubtree, unlockBundle, readLockedMeta, STASHENC_EXT, type LockResult, deleteEncryptSubtree, restoreDeleted, listDeletedBlobs, readDeletedMeta, deletedRestoreDest, restoreRawTrash, purgeDeletedBlob, OBSIDIAN_TRASH_DIR, type DeletedMeta, collectSubtree, readFolderSubtreeNodes, type SubtreeNode, trashSubfolderOf, perFolderTrashDirOf, lockRawFolder, unlockRawFolder, rawFolderBlobIn, listRawFolderBlobs, deletePlaintextSubtree, restorePlaintextDeleted, listPlaintextTrashBundles, STASHPACK_EXT, lockLooseFile } from "./encryption-ops";
import { DEFAULT_TIME_PRESETS, RecentLinksModal, ComposerDraftsModal, EncryptionPasswordModal, RecoveryKeyModal, ConfirmModal, ReEncryptReviewModal, EncryptAllModal, OpenDeepLinkModal, NoteWorkbenchView, WORKBENCH_VIEW_TYPE, type WorkbenchCommandCallbacks, type WorkbenchState , DuplicateIdsModal, type DuplicateIdGroup, DueDatePickerModal, type DuePickResult, SettingsBackupModal} from "./modals";
import { WelcomeModal, shouldShowWelcome, DEFAULT_STASHPAD_FOLDER, type OnboardingChoice } from "./onboarding";
import { seedDemoContent } from "./demo-content";
import { preferredStashpadLeaf, preferredStashpadLeafOnFolder, anyStashpadLeafOnFolder } from "./leaf-lookup";
import { readClipboardText, writeClipboardText } from "./cross-vault-clipboard";
import { FOLDER_ID_KEY, findMovedFolder, forgetFolderMove, mintFolderId, readFolderIdMap, readFolderMoves, recordFolderMove, scanHomes, writeFolderIdMap, type MovedFolderGuess } from "./folder-identity";
import {
  DEFAULT_SETTINGS, StashpadSettings, StashpadSettingTab, setSettings, SETTINGS_TABS,
  buildDefaultBindings, COMMAND_META, type CommandBindingMap, isWithinObscureSchedule,
  isWithinMaintenanceWindow, maintenanceSweepObeysWindow, MAINTENANCE_SWEEPS, type MaintenanceSweepId,
} from "./settings";
import { DEFAULT_STOPWORDS, bodyToSlug, buildAttachmentName, parseLegacyAttachmentPrefix, parseIdFromFilename, isNoteId, stripInlineMarkdown, createdMsOf, reslugName, titleFromBasename, splitDatePrefix } from "./slug-service";
import { safeFileName } from "./safe-filename";
import { siftRank } from "./suggest-match";
import { runFoldFlow, retargetMergesIntoMovedFolder } from "./folder-fold";
import { moveFolderFlow } from "./folder-menu";
import { remindPendingEncryption } from "./folder-encryption-move";
import { secureFolderOf, secureTrashNameRefusal } from "./secure-folder-rules";
import {
  HOME_SECURE_KEY, SECURE_HOME_EXPLAINER, addHeldFolders, cleanKeyId, cleanRemembered, dropRemembered, heldPrefs, homeBodyIsDefault,
  homeMarkFromText, homeMarkOf, isHomeText, markerKeyIdOf, pruneRemembered, remapRemembered, replaceHomeBody,
  secureHomeText, splitFrontmatter as splitHomeFrontmatter, type RememberedMarks,
} from "./secure-home-mark";
import { SECURE_NOTE_EXT, SECURE_TRASH_DIR, isSecureNotePath, secureTrashOwner, secureTrashPath } from "./secure-note-format";
import { SecureNoteStore, isSecureNoteStagingFile } from "./secure-note-store";
import { SecureSession, bodyCacheCap, type SecureSessionDeps } from "./secure-session";
import { setSecureWriteGuard } from "./secure-write-guard";
import { cleanIdleRecords, idleLimitMin, idleVerdict, startVerdict, type IdleRecords } from "./secure-idle";
import { markRecoveryKeySaved, remindUnsavedRecoveryKeys } from "./secure-key-reminder";
import type { FolderPlacement } from "./types";
import { openFolderSetup } from "./folder-setup-modal";
import { runUnfoldFlow } from "./folder-split";
import { DEFAULT_CONTEXT_SUBMENUS, CONTEXT_DEFAULT_ORDER, LEGACY_ROW_BUTTONS, DEFAULT_ROW_BUTTONS, defaultContextOrder, insertMissingDefaults, missingContextBuiltins, reconcileZapDefaults, seedRowOnlyButtons, cleanMenuPlatforms } from "./note-actions";
import { getActiveView, onActiveViewChange } from "./active-view";
import { importStashZip, buildStashZip, resolveNoteAttachmentFiles, STASH_EXT, splitFrontmatter } from "./stash-package";
import { writeXvClipboard, readXvAck, writeXvAck, XV_MAX_BYTES } from "./cross-vault-clipboard";
import { ensureOkfTemplate, okfFolders, rebuildOkfForFolder, OKF_DEFAULT_TEMPLATE_PATH } from "./okf";
import { buildOkfBundleFiles, zipBundle, tarGzBundle } from "./okf-export";
import { formatDateTime, formatDateOnly } from "./format";
import { parseDueString, isBareDateDue, dueDeadlineMs, reminderAtMs, nextDueValue } from "./due-warmth";
import { resolveStashBytes, isEncryptedStash } from "./stash-crypto";
import { StashpadLog } from "./log";
import { buildStashpadLink, parseRunActions, parseStashpadLink, STASHPAD_PROTOCOL_ACTION, DEEP_LINK_TAB_LABELS, isDeepLinkTab, type DeepLinkTab } from "./deep-link";
import { LinkLog, type LinkLogEntry, type LinkLogOutcome } from "./link-log";
import { ROOT_ID, parseAssignees, writeCompletedFm, siftMatch } from "./types";
import { removeIconSprites } from "./icon-sprite";
import { parseRecurrence, nextDueOnComplete, parseDuration, parseRepeatMode } from "./recurrence";
import { spawnNextOccurrence, claimOccurrenceMissed } from "./recurrence-spawn";
import { OrderStore } from "./order-store";
import { StructureSnapshotStore, indexByPath, parentForFrontmatter } from "./structure-snapshot";
import { UndoStack } from "./undo-stack";
import { rebootstrapFolderFrontmatter } from "./frontmatter-sync";
import { planDatePrefixRenames, executeDatePrefixRenames, DatePrefixConfirmModal, datePrefixProgressNotice, describeRun, type DatePrefixMode } from "./date-prefix-rename";
import { createAliasesForFolder, deriveCleanTitle } from "./alias-service";
import { NotificationService, buildFileActions, boldFragment, type NotificationAction, type NotificationOpen } from "./notifications";
import { notify, setNotifySink } from "./notify";
import { AttachmentPickerModal, SplitPreviewModal, executeAttachmentSplit, findSplitRuns, notifySplitResult, otherCopiesOf, planAttachmentSplit, repointRestoredNotes, showOtherCopiesWarning, undoSplitRun } from "./attachment-split";
import { renamedPathList } from "./attachment-split-core";
import { formatGroupedPaths } from "./notification-text";
import { visibleDrafts } from "./drafts";
import { applyTombstones, diskNeedsDraftRewrite, draftTimes, mergeDraftsNewest, mergeTombstones, normalizeTombstones, recordDraftDeletions, type DraftTombstones } from "./draft-tombstones";
import { changedIconFolders, cleanIconState, cleanIcons, cleanStamps, iconStateKey, mergeFolderIcons, stampIconEdits, type FolderIconState, type FolderIcons } from "./folder-icon-merge";
import { applyMarkerState, cleanMarkerState, markerMapOf, mergeMarkerStates, ourMarkerState, prefsKeySansMarkers, resultCopyKey, storedCopyKey, storedStamps, storedStampsKey, type MarkerMap, type MarkerState } from "./secure-marker-merge";
/** Where quick-switcher shortcut stubs live. One folder so they never mix
 *  with real notes and are trivial to delete en masse. */
const SHORTCUT_DIR = "Stashpad Shortcuts";

/** 0.620.6: the only view commands the dispatcher runs on a secure folder's
 *  tab (open, locked or on the hold). Each touches no plain note or file:
 *  Lock, the folder picker, a second tab on the same folder. */
const SECURE_ALLOWED_METHODS = new Set(["cmdLockSecureFolder", "cmdOpenFolderPicker", "cmdCloneStashpadTab", "secureListCommand"]);
/** 0.623.0 (step 4c): view commands that a secure folder's tab runs its own
 *  way (sealed, memory-only undo) instead of refusing: the normal ones write
 *  plain text. Value: the secure list's own command (view.secureListCommand). */
const SECURE_METHOD_ROUTES = new Map<string, "edit" | "editZoomed" | "delete" | "undo" | "redo">([
  ["cmdEditQueue", "edit"],
  ["beginComposerEdit", "edit"],
  ["cmdEditParent", "editZoomed"],
  ["cmdDelete", "delete"],
  ["cmdUndo", "undo"],
  ["cmdRedo", "redo"],
]);

import { PreviewCache } from "./link-preview/store";
import { enrichFile, scanBackfill, estimateSeconds, humanDuration } from "./link-preview/service";
import { AuthorRegistry, type AuthorRecord } from "./author-registry";
import { DEFAULT_BOTS, type BotDef } from "./bots";
import { ImportService } from "./import-service";
import { ImportLog } from "./import-log";
import { perf } from "./perf";
import { RenderCacheStore } from "./render-cache-store";
import { SettingsStore } from "./settings-store";
import { TEXT_IMPORT_VIEW_TYPE, TextImportView, type ImporterViewContext } from "./text-import-modal";
import { APP_IMPORT_VIEW_TYPE, AppImportView, type AppImporterViewContext } from "./stashpad-app-import-modal";
import { settleNewTab, buildHomeFilename, splitIntoChunks } from "./view-helpers";
import { makeNestChecker, nestBlockMessage, nestBlockReason, normalizeNestPath, headClaimsFolder, trivialNestVerdict, withReservedRule, rootRedirectName, redirectMessage, redirectWhy, type NestVerdict, type NewStashpadVerdict, type NewStashpadTarget, type NewStashpadResult } from "./nest-guard";
import { returnToOriginOnClose } from "./leaf-return";
import { resolveObscureAll } from "./obscure-scope";
import { KEY_COPY_NAME, KEYSTORE_FILE_NAMES } from "./folder-keystore";

/** 0.89.1: localStorage key — set right before an update-triggered app reload so
 *  the next load knows to un-ghost the deferred Stashpad tabs. */
const UNGHOST_FLAG = "stashpad:unghost-after-reload";

/** A captured file's content, for snapshot-backed undo/redo of file operations. */
interface FileSnapshot { path: string; binary: boolean; text?: string; data?: ArrayBuffer; }

/** 0.174.0: picker shown when several Stashpad notes embed the same attachment —
 *  choose which parent note to open. Label = the note's first heading (or a
 *  de-slugged basename) + its folder. */
class AttachmentParentPicker extends FuzzySuggestModal<TFile> {
  constructor(app: App, private notes: TFile[], private onChoose: (f: TFile) => void) {
    super(app);
    this.setPlaceholder("Multiple notes attach this file — pick one to open");
  }
  getItems(): TFile[] { return this.notes; }
  getItemText(f: TFile): string {
    const heading = this.app.metadataCache.getFileCache(f)?.headings?.[0]?.heading;
    const title = (heading || titleFromBasename(f.basename)).trim();
    const folder = f.parent?.path ?? "";
    return folder ? `${title} — ${folder}` : title;
  }
  onChooseItem(f: TFile): void { this.onChoose(f); }
}

/** 0.292.0 (perf): per-folder keys excluded from the render signature (their
 *  local setters repaint + `refreshFolderPeers`). When one is ADOPTED from
 *  another device no setter runs, so `onExternalDataJsonChange` forces a repaint
 *  — but only for these. Keep in sync with peerFilterSig() in view.ts, which
 *  hand-copies this key set. */
const PEER_RENDER_KEYS = new Set([
  "viewModes", "includeAttachmentsInEverything", "encryptionFilter",
  "hideChildlessNotes", "hideCompletedNotes", "attachmentsOnlyNotes",
]);

/** A settings baseline string back to its value (undefined if it isn't JSON). */
function parseJsonOr(s: string | undefined): unknown {
  if (s === undefined) return undefined;
  try { return JSON.parse(s) as unknown; } catch { return undefined; }
}

/** Where a deep link ended up, and by which of `openDeepLinkTarget`'s three
 *  routes. The route is the difference between "a tab opened" and "a tab was
 *  already showing this and nothing moved" — the same distinction the link log
 *  records, so it can't be re-derived after the fact. */
interface DeepLinkLanding {
  leaf: WorkspaceLeaf | null;
  how: "own-tab" | "already-showing" | "fresh-tab";
}

export default class StashpadPlugin extends Plugin {
  settings: StashpadSettings = { ...DEFAULT_SETTINGS };
  /** 0.577.0: Focus view timer + Today-list writes (focus-service.ts). */
  focus: FocusService = new FocusService(this);
  /** 0.488.0 (perf): Stashpad folders whose on-disk infrastructure (the folder, its
   *  Home note, the import/export subfolders, the null-parent migration) has been
   *  ensured in THIS session. The work is idempotent and folder-scoped, but the
   *  view's own `bootstrappedFolders` is per-view, so a second tab on the same
   *  folder used to repeat every disk op — free on an SSD, seconds on a network
   *  share. Invalidated when the folder is deleted or renamed (see onload), so a
   *  folder that goes away is genuinely re-created on the next open. */
  folderInfraReady = new Set<string>();
  /** 0.276.0: per-file timestamp of the last logged "open", for 60s dedupe. */
  private lastOpenLogged = new Map<string, number>();
  private reEncryptScheduler: ReEncryptScheduler | null = null;
  /** 0.624.0: re-reads notes other computers changed on a network drive (setting `liveRefresh`). */
  private liveRefresher: LiveRefresh | null = null;
  /** Public: re-apply the live refresh settings (called by the settings tab). */
  restartLiveRefresh(): void { this.liveRefresher?.restart(); }
  /** Dedup-at-creation index: every note id currently in the vault. Built lazily
   *  on the first mintNoteId(), then kept current by the metadataCache `changed`
   *  handler in onload — so minting never scans the vault per call, and stays
   *  correct as notes sync in from other devices. */
  private usedNoteIds: Set<string> | null = null;
  /** 0.539.0: the empty tab whose "Open Stashpad" button was clicked, so the
   *  view opens IN that tab (as "Create new note" does) instead of beside it.
   *  Read once via claimEmptyTabTarget(). */
  private emptyTabTarget: WorkspaceLeaf | null = null;
  /** 0.108.2: in-memory debug trace ring buffer. Populated by trace() only
   *  when settings.debugTrace is on; copied out from the Diagnostics tab.
   *  Purely local — no network, no file writes. Capped so a long session
   *  can't grow it unbounded. */
  private debugBuffer: string[] = [];
  /** 0.268.14: raised with the wider instrumentation. More lines per second
   *  means a 300-line window covered less wall-clock time, and the interesting
   *  moment is always the one that just scrolled out. */
  private static readonly DEBUG_BUFFER_MAX = 900;
  /** Record a structured diagnostic line. No-op (and zero cost beyond the
   *  flag check) unless debug tracing is enabled. Hard to misuse: data is
   *  JSON-stringified defensively so a circular/huge value can't throw out
   *  of a hot path. */
  trace(category: string, data?: Record<string, unknown>): void {
    if (!this.settings.debugTrace) return;
    let payload = "";
    if (data) { try { payload = " " + JSON.stringify(data); } catch { payload = " [unserializable]"; } }
    // performance.now() is monotonic and devtools-free — fine on mobile.
    const t = Math.round(performance.now());
    // 0.267.10: collapse an identical repeat into a count.
    //
    // With three Stashpad tabs open, one change event produced three IDENTICAL
    // render:sched lines at the same millisecond — one per view — and they
    // crowded the 300-line buffer with no information in them. Collapsing keeps
    // the same history in fewer lines, which means more of the useful past
    // survives AND less text to hand to the clipboard, which on iOS is a slow
    // bridge call that scales with payload.
    //
    // Compared on category + payload only, deliberately: the timestamps differ
    // by a millisecond or two and that is exactly the difference worth losing.
    const line = `${category}${payload}`;
    const prev = this.debugBuffer[this.debugBuffer.length - 1];
    if (prev !== undefined) {
      const bare = prev.replace(/^\+\d+ms /, "").replace(/ \(x\d+\)$/, "");
      if (bare === line) {
        const seen = /\(x(\d+)\)$/.exec(prev);
        const n = seen ? Number(seen[1]) + 1 : 2;
        this.debugBuffer[this.debugBuffer.length - 1] =
          prev.replace(/ \(x\d+\)$/, "") + ` (x${n})`;
        return;
      }
    }
    // Remember what ran last, for the stall watchdog's `after`. A stall line
    // must not become its own antecedent, or a run of them reports "after
    // stall" and loses the thing that actually preceded the freeze.
    if (category !== "stall") this.lastTraceCategory = category;
    this.debugBuffer.push(`+${t}ms ${line}`);
    if (this.debugBuffer.length > StashpadPlugin.DEBUG_BUFFER_MAX) {
      this.debugBuffer.splice(0, this.debugBuffer.length - StashpadPlugin.DEBUG_BUFFER_MAX);
    }
    // 0.268.12: a "…-begin" marker says a risky operation is STARTING, and if
    // that operation is what hangs, every ASYNC route to disk is already lost —
    // the vault adapter's write returns a promise, and a synchronous freeze
    // never yields to run it. Measured: calling the flush here and then blocking
    // for nine seconds left the marker absent from the file the whole time.
    //
    // localStorage.setItem is the one store that is synchronous, so it has
    // finished before the freezing code gets its next statement. That is the
    // only evidence a terminal freeze can leave, and it is what makes "began X,
    // never finished" readable after a force-quit. Folded into the previous
    // session's trace on the next load.
    // 0.268.14: mirror synchronously on a THROTTLE, not only on "-begin".
    //
    // Every async route to disk is lost to a synchronous freeze, so whatever the
    // sync mirror last held is the entire record of a terminal hang. Firing it
    // only on "-begin" meant the blind spot was "everything since the last risky
    // operation started", which in practice was the whole interesting stretch.
    // Now the blind spot is bounded by the throttle instead: at most ~250ms of
    // lines can be lost, whatever was happening.
    //
    // Throttled rather than per-line because setItem is synchronous: doing it on
    // every line during a render storm would add its cost to the very thing
    // being measured, which is how a diagnostic starts lying.
    // 0.268.18: with persistence off, tracing touches NOTHING on disk — no
    // timer is even scheduled. The buffer is still fully populated and both
    // copy commands still work; only surviving a crash is given up.
    if (this.settings.debugTracePersist) {
      const now = performance.now();
      if (category.endsWith("-begin") || now - this.lastSyncMirrorAt >= StashpadPlugin.TRACE_SYNC_MIRROR_MS) {
        this.lastSyncMirrorAt = now;
        this.mirrorTraceSync();
      }
      this.scheduleTraceFlush();
    }
  }

  /** 0.268.8: mirror the ring buffer to disk so a trace survives a force-quit.
   *
   *  The buffer is memory-only, which is fine for a bug you can click away from
   *  and lose for one that HANGS the window — the case this was added for. If
   *  the app has to be killed, the only copy goes with it.
   *
   *  Two properties matter, and they pull against each other:
   *
   *   - The write must not land in the hot path. Tracing happens inside the very
   *     renders under investigation, so a write per line would change what we
   *     are trying to measure. Hence a debounced flush, fire-and-forget.
   *   - The flush must run BEFORE the freeze, not after. A hang blocks the main
   *     thread, so nothing scheduled during it will run. A short debounce is
   *     what makes the lines leading UP TO the hang land — which is exactly the
   *     part worth keeping. The last second or so before a hang may be lost;
   *     everything before it is not.
   *
   *  Kept out of the vault proper (it lives beside data.json in the plugin dir)
   *  so it never shows up as a note, and deliberately NOT one of the store's
   *  watched paths, so writing it cannot trigger the external-settings reload. */
  private static readonly TRACE_FILE = "debug-trace.log";
  private static readonly TRACE_PREV_FILE = "debug-trace.prev.log";

  // ---- Error capture (0.297.0) --------------------------------------------
  //
  // Always-on (unlike the debug trace, which you must switch on BEFORE the
  // bug): catch an uncaught exception or unhandled rejection the moment it
  // happens, so a crash you didn't notice leaves a record instead of nothing.
  // Purely local — appended to a file in the plugin's own folder, never sent
  // anywhere. Zero cost until something actually throws. Scoped to errors
  // whose stack points at THIS plugin (other plugins' throws aren't ours to
  // log); a stack-less error is kept, tagged, because we can't rule it out.
  private static readonly ERROR_FILE = "errors.log";
  private static readonly ERROR_BUFFER_MAX = 50;
  private errorBuffer: string[] = [];
  private detachErrorCapture: (() => void) | null = null;
  private recordedWriteErrors = new WeakSet<object>();

  private errorLogPath(): string | null {
    const dir = this.manifest?.dir;
    return dir ? `${dir}/${StashpadPlugin.ERROR_FILE}` : null;
  }

  /** True when a stack string references this plugin's own bundle. The plugin
   *  folder is `<configDir>/plugins/<id>/main.js`, so the id path is the
   *  reliable needle across desktop and mobile. */
  private stackIsOurs(stack: string): boolean {
    const id = this.manifest?.id;
    return !!id && (stack.includes(`/plugins/${id}/`) || stack.includes(`plugin:${id}`));
  }

  private installErrorCapture(): void {
    if (this.settings && this.settings.captureErrors === false) return;
    const onError = (e: ErrorEvent) => {
      try {
        const stack = e.error?.stack ? String(e.error.stack) : "";
        // Only ours, or an error with no stack to attribute (kept, tagged).
        if (stack && !this.stackIsOurs(stack)) return;
        this.recordError(stack ? "error" : "error?", e.message || String(e.error ?? "?"), stack);
      } catch { /* a logger must never throw */ }
    };
    const onRejection = (e: PromiseRejectionEvent) => {
      try {
        const reason = e.reason as { stack?: unknown; message?: unknown } | undefined;
        const stack = typeof reason?.stack === "string" ? reason.stack : "";
        // 0.568.0: a filesystem error (Node errno code: EIO, ENOENT, EACCES,
        // ETIMEDOUT…) is thrown from Obsidian's adapter, so its stack never
        // names this plugin, and the filter below dropped every un-caught
        // write failure (complete, due date, task toggles…) on a network
        // share. Keep those, tagged "?" because they could be another plugin's.
        if (e.reason && typeof e.reason === "object" && this.recordedWriteErrors.has(e.reason)) return;
        const code = (e.reason as { code?: unknown } | undefined)?.code;
        if (stack && !this.stackIsOurs(stack) && typeof code === "string" && /^E[A-Z]+$/.test(code)) {
          const msg = typeof reason?.message === "string" ? reason.message : "";
          this.recordError("fs-rejection?", msg.startsWith(code) ? msg : `${code} ${msg}`, stack);
          return;
        }
        if (stack && !this.stackIsOurs(stack)) return;
        if (!stack) return; // an unattributable rejection is almost always another plugin's
        this.recordError("rejection", typeof reason?.message === "string" ? reason.message : String(e.reason), stack);
      } catch { /* never throw */ }
    };
    // registerDomEvent auto-detaches on unload; keep an explicit handle too so
    // the Diagnostics toggle can turn capture off without a reload.
    this.registerDomEvent(window, "error", onError);
    this.registerDomEvent(window, "unhandledrejection", onRejection);
    this.detachErrorCapture = () => {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      this.detachErrorCapture = null;
    };
  }

  /** Record one captured error into the ring buffer, collapse an identical
   *  consecutive repeat into a count (a throwing render loop fires every
   *  frame), and append it to the on-disk log. */
  /** 0.568.0: a CAUGHT write failure (create, body save, frontmatter). These
   *  never reached the trace or errors.log: the catch turned them into a
   *  notice, and an uncaught one from Obsidian's own fs code has no plugin
   *  frame, so the rejection filter drops it. On a network share that left a
   *  "couldn't save" report with nothing to read. Records to both; never throws. */
  noteWriteFailure(op: string, path: string, err: unknown): void {
    try {
      // A caller that rethrows (writeEditedBody) can leave this same error
      // unhandled; onRejection skips anything already recorded here.
      if (err && typeof err === "object") this.recordedWriteErrors.add(err);
      const e = err as { message?: unknown; code?: unknown; stack?: unknown } | null;
      const message = typeof e?.message === "string" ? e.message : String(err);
      const code = typeof e?.code === "string" ? e.code : undefined;
      this.trace("write:fail", { op, path, code, message: message.slice(0, 200) });
      if (this.settings && this.settings.captureErrors === false) return;
      const codePrefix = code && !message.startsWith(code) ? `${code} ` : "";
      this.recordError("write", `${op} ${path}: ${codePrefix}${message}`,
        `${typeof e?.stack === "string" ? e.stack : ""}\n${new Error("caught at").stack ?? ""}`);
    } catch { /* a logger must never throw */ }
  }

  private recordError(kind: string, message: string, stack: string): void {
    const when = new Date().toISOString();
    const os = Platform.isMobileApp ? (Platform.isIosApp ? "iOS" : "Android") : "desktop";
    // First plugin frame from the stack, so the buffer summary points at code
    // without unfolding the whole trace.
    const id = this.manifest?.id;
    // First real stack FRAME in our bundle — match the path, not the id
    // substring (the message itself may contain the word "stashpad").
    const frame = !id ? "" : (stack.split("\n").map((l) => l.trim())
      .find((l) => l.startsWith("at ") && (l.includes(`/plugins/${id}/`) || l.includes(`plugin:${id}`))) ?? "");
    const head = `[${kind}] ${message}`.slice(0, 300);
    const prev = this.errorBuffer[this.errorBuffer.length - 1];
    if (prev && prev.includes(head)) {
      const seen = /\(x(\d+)\)$/.exec(prev);
      const n = seen ? Number(seen[1]) + 1 : 2;
      this.errorBuffer[this.errorBuffer.length - 1] = prev.replace(/ \(x\d+\)$/, "") + ` (x${n})`;
      return; // don't re-append a repeat to disk; the count in memory is enough
    }
    const entry = `${when} · ${os} · Stashpad ${this.manifest?.version ?? "?"}\n${head}${frame ? `\n  ${frame}` : ""}${stack ? `\n${stack}` : ""}`;
    this.errorBuffer.push(`${when} ${head}${frame ? ` — ${frame}` : ""}`);
    if (this.errorBuffer.length > StashpadPlugin.ERROR_BUFFER_MAX) {
      this.errorBuffer.splice(0, this.errorBuffer.length - StashpadPlugin.ERROR_BUFFER_MAX);
    }
    // Surface it inline in the perf trace too, when that happens to be on.
    if (this.settings.debugTrace) this.trace("error", { kind, message: head });
    const path = this.errorLogPath();
    if (path) {
      void (async () => {
        try {
          const adapter = this.app.vault.adapter;
          const sep = (await adapter.exists(path)) ? "\n\n" : "";
          await adapter.append(path, `${sep}${entry}`);
        } catch { /* best effort */ }
      })();
    }
  }

  /** The captured-error log (memory buffer summary + the on-disk detail), for
   *  the Diagnostics copy command. */
  async getCapturedErrors(): Promise<string> {
    const path = this.errorLogPath();
    let disk = "";
    if (path) { try { const a = this.app.vault.adapter; if (await a.exists(path)) disk = await a.read(path); } catch { /* ignore */ } }
    if (!disk && !this.errorBuffer.length) return "";
    const head = `# Stashpad captured errors — ${this.errorBuffer.length} this session`;
    return disk ? `${head}\n\n${disk}` : `${head}\n\n${this.errorBuffer.join("\n")}`;
  }

  async clearCapturedErrors(): Promise<void> {
    this.errorBuffer = [];
    const path = this.errorLogPath();
    if (path) { try { const a = this.app.vault.adapter; if (await a.exists(path)) await a.remove(path); } catch { /* ignore */ } }
  }
  private static readonly TRACE_FLUSH_MS = 1000;
  private traceFlushTimer: number | null = null;
  /** False until this session has moved the previous session's file aside.
   *  Gates every write — see flushTraceToDisk. */
  private traceRotateDone = false;

  /** Null when the plugin directory is unknown. Falling back to "" would resolve
   *  to the VAULT ROOT and drop a stray log file among the user's notes — a
   *  diagnostic must never litter the vault it is diagnosing. Every caller
   *  treats null as "skip", so the feature simply does nothing in that case. */
  private tracePath(prev = false): string | null {
    const dir = this.manifest?.dir;
    if (!dir) return null;
    return `${dir}/${prev ? StashpadPlugin.TRACE_PREV_FILE : StashpadPlugin.TRACE_FILE}`;
  }

  /** Synchronous mirror, for the one case an async write cannot cover. Capped
   *  because localStorage is a shared, quota-limited store and a diagnostic has
   *  no business filling it; the tail is the part that matters anyway. */
  private static readonly TRACE_LS_KEY = "stashpad:debug-trace-sync";
  private static readonly TRACE_LS_MAX_LINES = 250;
  private static readonly TRACE_SYNC_MIRROR_MS = 250;
  private lastSyncMirrorAt = -1e9;

  /** 0.268.14: a synchronous "still running" stamp, separate from the buffer
   *  mirror and deliberately tiny so it can be written on every watchdog tick.
   *
   *  It answers the one question a terminal freeze otherwise destroys: WHEN did
   *  the main thread stop. The trace's last line only says when something last
   *  happened to be traced, which can be long before the hang; the gap between
   *  the final heartbeat and that line is the difference between "it hung doing
   *  X" and "it hung a while after X, doing something we never instrumented".
   *  Resolution is the watchdog tick, 250ms. */
  private static readonly TRACE_LS_HEARTBEAT_KEY = "stashpad:debug-trace-heartbeat";
  private beatSync(): void {
    if (!this.settings.debugTrace || !this.settings.debugTracePersist) return;
    try {
      localStorage.setItem(StashpadPlugin.TRACE_LS_HEARTBEAT_KEY, JSON.stringify({
        at: Math.round(performance.now()),
        after: this.lastTraceCategory || "?",
        focused: !document.hidden && document.hasFocus(),
      }));
    } catch { /* quota or unavailable */ }
  }

  private takeHeartbeat(): string {
    try {
      const v = localStorage.getItem(StashpadPlugin.TRACE_LS_HEARTBEAT_KEY) ?? "";
      if (v) localStorage.removeItem(StashpadPlugin.TRACE_LS_HEARTBEAT_KEY);
      return v;
    } catch { return ""; }
  }
  private mirrorTraceSync(): void {
    if (!this.settings.debugTracePersist) return;
    try {
      const tail = this.debugBuffer.slice(-StashpadPlugin.TRACE_LS_MAX_LINES).join("\n");
      localStorage.setItem(StashpadPlugin.TRACE_LS_KEY, tail);
    } catch { /* quota or unavailable — the debounced file copy still runs */ }
  }

  /** Take and clear the synchronous mirror. Cleared on read so a snapshot is
   *  reported once, against the session it belongs to, rather than resurfacing
   *  under later ones. */
  private takeSyncMirror(): string {
    try {
      const v = localStorage.getItem(StashpadPlugin.TRACE_LS_KEY) ?? "";
      if (v) localStorage.removeItem(StashpadPlugin.TRACE_LS_KEY);
      return v;
    } catch { return ""; }
  }

  private scheduleTraceFlush(): void {
    if (this.traceFlushTimer !== null) return;
    this.traceFlushTimer = window.setTimeout(() => {
      this.traceFlushTimer = null;
      void this.flushTraceToDisk();
    }, StashpadPlugin.TRACE_FLUSH_MS);
  }

  /** Write the current buffer out. Best-effort by design: a diagnostic that
   *  throws into whatever called trace() would be worse than a missing file. */
  private async flushTraceToDisk(): Promise<void> {
    if (!this.settings.debugTrace || !this.settings.debugTracePersist) return;
    // 0.268.9: never write before the previous session's file has been rotated
    // aside. Measured, not theorised: without this the new session's own first
    // flush landed in debug-trace.log while onload was still awaiting earlier
    // steps, and the rotate then preserved THAT — so restarting to recover a
    // crash trace was what destroyed it. Skipping a flush costs nothing, since
    // the buffer is in memory and the next flush writes it all.
    if (!this.traceRotateDone) return;
    const path = this.tracePath();
    if (!path) return;
    const text = this.getDebugTrace();
    if (!text) return;
    try { await this.app.vault.adapter.write(path, text); } catch { /* best effort */ }
  }

  /** On load, move any file left by the previous session aside before the new
   *  one starts overwriting it. That file is the whole point of this feature:
   *  after a force-quit it holds the trace from the run that froze. */
  private async rotateTraceFile(): Promise<void> {
    const adapter = this.app.vault.adapter;
    const cur = this.tracePath();
    const prev = this.tracePath(true);
    if (!cur || !prev) return;
    // The synchronous mirror may hold lines the debounced file copy never got —
    // by definition, since it exists for the freeze that stopped the file copy
    // running. Keep BOTH rather than choosing: they cover different moments, and
    // picking the "newer" one by length or timestamp would be a guess that
    // silently discards the evidence this feature exists to preserve.
    const sync = this.takeSyncMirror();
    const beat = this.takeHeartbeat();
    try {
      let body = "";
      // 0.517.2 (perf): check for the file once and reuse the answer for the
      // remove below — each check is a full round trip on a network-drive
      // vault, and this runs on the awaited startup path. Nothing can create
      // the file in between: flushTraceToDisk waits for traceRotateDone.
      const had = await adapter.exists(cur);
      if (had) body = await adapter.read(cur);
      if (sync.trim()) {
        body += `${body ? "\n" : ""}--- last synchronous snapshot (survives a force-quit; may overlap the lines above) ---\n${sync}`;
      }
      if (beat.trim()) {
        // Last for a reason: it is the first thing worth reading. Compare `at`
        // against the final line's timestamp — a large gap means the thread died
        // somewhere no trace point covers, and the instrumentation, not the
        // theory, is what needs widening next.
        body += `${body ? "\n" : ""}--- last heartbeat before this session ended (250ms resolution) ---\n${beat}`;
      }
      if (body.trim()) await adapter.write(prev, body);
      if (had) await adapter.remove(cur);
    } catch { /* best effort */ }
  }

  /** The previous session's trace, for the copy command. Empty when there
   *  isn't one — a fresh install, or a clean shutdown after a clear. */
  async getPreviousTrace(): Promise<string> {
    const p = this.tracePath(true);
    if (!p) return "";
    try {
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(p))) return "";
      return await adapter.read(p);
    } catch { return ""; }
  }

  /** Remove both files. Called when the trace is cleared or switched off, so
   *  turning the diagnostic off leaves nothing of it behind. */
  async removeTraceFiles(): Promise<void> {
    // The synchronous mirror is part of the trace, so "delete it all" has to
    // include it — otherwise switching the diagnostic off leaves a copy behind
    // in localStorage and the next load resurrects it into a fresh prev file.
    this.takeSyncMirror();
    this.takeHeartbeat();
    const adapter = this.app.vault.adapter;
    for (const p of [this.tracePath(), this.tracePath(true)]) {
      if (!p) continue;
      try { if (await adapter.exists(p)) await adapter.remove(p); } catch { /* best effort */ }
    }
  }
  /** 0.268.10: main-thread stall watchdog.
   *
   *  The first freeze trace ruled out both suspects rather than finding one: the
   *  Hotkeys rows render in 2-3ms and the page re-renders only a handful of
   *  times, so neither "slow page" nor "render loop" survives. The trace simply
   *  STOPS, because a blocked main thread cannot record anything — the absence
   *  of lines is the one thing every hang looks like, whatever caused it.
   *
   *  A timer cannot fire during a stall either, but it fires immediately AFTER
   *  one, late by however long the thread was blocked. That lateness is the
   *  measurement: it gives the freeze a duration and a position in the trace,
   *  which is what turns "it stopped here" into "it was blocked for N ms right
   *  after X". `after` names the last thing traced, since a stall can begin long
   *  after the previous line and adjacency alone would mislead. */
  private static readonly STALL_TICK_MS = 250;
  /** Report threshold. Well above ordinary scheduling jitter and GC pauses, so
   *  a line here means a stall a person would actually notice. */
  private static readonly STALL_REPORT_MS = 400;
  /** Threshold while the window is unfocused. Comfortably above the ~1s ceiling
   *  of background timer throttling, so noise stays out and a genuine
   *  multi-second freeze still lands. */
  private static readonly STALL_UNFOCUSED_REPORT_MS = 2500;
  private stallLastTick = 0;
  private lastTraceCategory = "";
  /** 0.609.0 (mobile): phone/tablet layout + viewport trace lines
   *  (src/layout-probe.ts). Null on desktop or before layout-ready. */
  private layoutProbe: LayoutProbe | null = null;
  /** Record a `layout:snapshot` line (mobile, trace on). Called when the
   *  debug trace is switched on so every trace starts with the current layout. */
  traceLayoutSnapshot(reason: string): void { this.layoutProbe?.snapshot(reason); }

  /** Runs for the whole session: `trace()` no-ops when the debug trace is off,
   *  so the standing cost is one 250ms timer doing a subtraction. Starting it
   *  unconditionally means a stall that happens BEFORE the user thinks to turn
   *  tracing on still leaves the timer in place to catch the next one. */
  private startStallWatchdog(): void {
    this.stallLastTick = performance.now();
    let wasUnfocused = false;
    this.registerInterval(window.setInterval(() => {
      const now = performance.now();
      const late = now - this.stallLastTick - StashpadPlugin.STALL_TICK_MS;
      this.stallLastTick = now;
      // Stamp BEFORE any early return below: a heartbeat that only lands on
      // "interesting" ticks would go quiet for ordinary reasons and be
      // indistinguishable from the thread dying, which is the one thing it is
      // here to tell apart.
      this.beatSync();
      // 0.268.12: RAISE the bar when unfocused rather than going silent.
      //
      // A background window is throttled to roughly one timer a second, which
      // this arithmetic cannot tell from a 750ms freeze, so 0.268.10 simply
      // refused to judge an unfocused window. That was too blunt: a real freeze
      // produced NO line at all, and a missing line is indistinguishable from
      // "nothing happened" — the diagnostic failed exactly when it mattered.
      //
      // Throttling has a ceiling of about a second, so a threshold well above it
      // separates the two without discarding anything: ordinary throttle noise
      // stays out, a multi-second freeze still gets recorded whatever the window
      // was doing. `focused` is on every line so a suspicious one can be judged
      // rather than guessed at.
      const doc = document;
      const focused = !doc.hidden && doc.hasFocus();
      // One tick of grace on the way back to focus: that interval straddles the
      // change and its lateness belongs to the throttled side of it.
      const justRefocused = focused && wasUnfocused;
      wasUnfocused = !focused;
      if (justRefocused) return;
      const threshold = focused
        ? StashpadPlugin.STALL_REPORT_MS
        : StashpadPlugin.STALL_UNFOCUSED_REPORT_MS;
      if (late >= threshold) {
        this.trace("stall", { ms: Math.round(late), focused, after: this.lastTraceCategory || "?" });
      }
    }, StashpadPlugin.STALL_TICK_MS));
  }

  /** 0.268.11: find out who eats Mod+A.
   *
   *  Select-all works in the composer on a 15-plugin dev vault, so the fault is
   *  environmental and no amount of reading this repo will settle it. What can
   *  settle it is watching the key travel.
   *
   *  Two probes bracket every other listener. The capture one is the EARLIEST
   *  point Stashpad can observe a keypress; the bubble one is the LAST. Reading
   *  the pair:
   *
   *    both lines            nobody consumed it — Stashpad's own handling is
   *                          the thing at fault, not a rival listener
   *    capture only          something between the two consumed it; if
   *                          `handled` is absent it was not us
   *    neither line          a listener registered BEFORE Stashpad (Obsidian
   *                          itself, or a plugin loaded earlier) took it, and
   *                          no amount of work inside this plugin can win
   *
   *  Deliberately not limited to the composer: "it did not fire" and "it fired
   *  somewhere unexpected" look identical if the probe only reports one place. */
  private installSelectAllProbe(): void {
    const isSelectAll = (e: KeyboardEvent): boolean =>
      e.key?.toLowerCase() === "a" && (e.metaKey || e.ctrlKey) && !e.altKey;
    const describe = (e: KeyboardEvent): Record<string, unknown> => {
      const t = e.target as HTMLElement | null;
      return {
        target: t?.tagName ?? "?",
        cls: (t && typeof t.className === "string" && t.className.split(" ")[0]) || "",
        prevented: e.defaultPrevented,
      };
    };
    this.registerDomEvent(window, "keydown", (e: KeyboardEvent) => {
      if (isSelectAll(e)) this.trace("key:mod-a-seen", describe(e));
    }, { capture: true });
    this.registerDomEvent(window, "keydown", (e: KeyboardEvent) => {
      if (isSelectAll(e)) this.trace("key:mod-a-survived", describe(e));
    });
  }

  /** 0.268.15: photograph the settings window while it is unresponsive.
   *
   *  The freeze is NOT a main-thread hang — the rest of the app keeps working
   *  and commands still run, which is why the stall watchdog correctly reported
   *  nothing. A dead UI on a live thread is a different fault: the clicks are
   *  landing somewhere other than the row, or the modal is no longer where it
   *  appears to be.
   *
   *  So the decisive measurement is elementFromPoint. If a click on a settings
   *  row resolves to something that is not that row — a stale overlay, a modal
   *  background left behind, a zero-size container — that IS the bug, named
   *  outright rather than inferred. Sampled at several points because a partial
   *  cover looks identical to a whole one at a single coordinate. */
  private snapshotSettingsWindow(): Record<string, unknown> {
    const describe = (el: Element | null): string => {
      if (!el) return "none";
      const cls = typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).join(".")}` : "";
      return `${el.tagName.toLowerCase()}${cls}`.slice(0, 120);
    };
    const out: Record<string, unknown> = {};
    try {
      const setting = (this.app as unknown as { setting?: { activeTab?: { id?: string } | null } }).setting;
      out.activeTab = setting?.activeTab?.id ?? null;
      out.modals = document.querySelectorAll(".modal").length;
      out.modalBgs = document.querySelectorAll(".modal-bg").length;
      out.menus = document.querySelectorAll(".menu").length;
      out.suggestions = document.querySelectorAll(".suggestion-container").length;
      out.settingItems = document.querySelectorAll(".setting-item").length;
      out.bindingRows = document.querySelectorAll(".stashpad-binding-row").length;
      out.activeEl = describe(document.activeElement);

      const modal = document.querySelector(".modal.mod-settings") ?? document.querySelector(".modal");
      if (!modal) { out.modalFound = false; return out; }
      out.modalFound = true;
      const r = modal.getBoundingClientRect();
      out.modalRect = { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
      const cs = getComputedStyle(modal);
      out.modalStyle = {
        pointerEvents: cs.pointerEvents, opacity: cs.opacity, display: cs.display,
        visibility: cs.visibility, zIndex: cs.zIndex, transform: cs.transform,
      };

      // The heart of it: at each sample point, is the topmost element inside the
      // modal, or has something else taken the hit?
      const pts: Array<Record<string, unknown>> = [];
      for (const [fx, fy] of [[0.5, 0.25], [0.5, 0.5], [0.5, 0.75], [0.25, 0.5], [0.75, 0.5]]) {
        const x = Math.round(r.x + r.width * fx);
        const y = Math.round(r.y + r.height * fy);
        const hit = document.elementFromPoint(x, y);
        pts.push({
          at: `${Math.round(fx * 100)}%,${Math.round(fy * 100)}%`,
          hit: describe(hit),
          insideModal: !!hit && modal.contains(hit),
          blockedBy: !!hit && !modal.contains(hit) ? describe(hit) : null,
        });
      }
      out.hitTest = pts;
      out.allInsideModal = pts.every((p) => p.insideModal === true);

      // A container with no height still "renders" rows that can never be hit.
      const content = modal.querySelector(".vertical-tab-content, .modal-content");
      if (content) {
        const cr = content.getBoundingClientRect();
        out.contentRect = { w: Math.round(cr.width), h: Math.round(cr.height) };
        out.contentScroll = {
          scrollH: (content as HTMLElement).scrollHeight,
          clientH: (content as HTMLElement).clientHeight,
          scrollTop: (content as HTMLElement).scrollTop,
        };
      }
    } catch (e) {
      out.error = (e as Error)?.message ?? "unknown";
    }
    return out;
  }

  /** Current trace lines joined for copy/clear from the Diagnostics tab. */
  /** 0.219.3: stamp the plugin version + platform at the top. A trace pasted
   *  back without it is ambiguous about which build produced it — which cost a
   *  round trip when the user wasn't sure whether they were on .1 or .2. */
  getDebugTrace(): string {
    if (!this.debugBuffer.length) return "";
    const os = Platform.isMobileApp ? (Platform.isIosApp ? "iOS" : "Android") : "desktop";
    // Obsidian's version is NOT on the app object — `app.version` is undefined,
    // which is why every trace collected before 0.266.9 said "Obsidian ?".
    //
    // 0.267.8: `apiVersion`, the API's own export. 0.266.9 read it out of the
    // user agent instead, which FAILED COMMUNITY-STORE REVIEW under
    // obsidianmd/platform ("avoid using the navigator API to detect the
    // operating system"). The rule is right beyond the review: a UA string is
    // a parse of something not promised to hold that shape, while apiVersion
    // is the documented answer and cannot drift.
    const obsidian = apiVersion || "?";
    // Device name, when there is a real one to give. Obsidian Sync's device
    // name is the user's OWN label ("Work laptop", "iPhone"), which is the only
    // string here that distinguishes two devices of the same kind — a user
    // agent cannot, since every iPhone reports "iPhone". Absent Sync there is
    // no device name to be had, so the field is simply omitted rather than
    // padded with something that looks like an answer.
    const sync = (this.app as unknown as {
      internalPlugins?: { plugins?: Record<string, { instance?: { deviceName?: unknown } }> };
    }).internalPlugins?.plugins?.sync?.instance;
    const device = typeof sync?.deviceName === "string" ? sync.deviceName.trim() : "";
    const bits = [
      `# Stashpad ${this.manifest?.version ?? "?"}`,
      device || os,
      device ? `${os}${Platform.isPhone ? " phone" : ""}` : (Platform.isPhone ? "phone" : ""),
      `Obsidian ${obsidian}`,
    ].filter(Boolean);
    const head = bits.join(" · ");
    return [head, ...this.debugBuffer].join("\n");
  }
  clearDebugTrace(): void {
    this.debugBuffer = [];
    // Clearing must clear the DISK copy too. Leaving it behind would mean the
    // next copy command hands back lines the user just asked to be rid of.
    if (this.traceFlushTimer !== null) { window.clearTimeout(this.traceFlushTimer); this.traceFlushTimer = null; }
    void this.removeTraceFiles();
  }

  /** Toggle error capture from settings without a reload. */
  setErrorCapture(on: boolean): void {
    if (on) { if (!this.detachErrorCapture) this.installErrorCapture(); }
    else { this.detachErrorCapture?.(); }
  }

  /** How long a diagnostic mode may stay on before it switches itself off.
   *  Long enough to span a slow back-and-forth about a bug (report, build,
   *  reproduce, report again) — short enough that a mode forgotten after that
   *  exchange isn't still costing something months later. */
  private static readonly DIAGNOSTIC_TTL_MS = 7 * 24 * 60 * 60 * 1000;

  /** Record when a diagnostic mode was switched on (or clear the stamp when
   *  it's switched off). Caller saves settings. */
  stampDiagnostic(which: "perf" | "trace", enabled: boolean): void {
    const stamps = { ...(this.settings.diagnosticsEnabledAt ?? { perf: 0, trace: 0 }) };
    stamps[which] = enabled ? Date.now() : 0;
    this.settings.diagnosticsEnabledAt = stamps;
  }

  /** Switch off any diagnostic mode that's been on longer than the TTL.
   *
   *  Deliberately time-based rather than session-based: the bugs these modes
   *  exist for are often cold-start ones that need a restart to reproduce, so
   *  clearing on load would break the main use case. The in-memory trace
   *  BUFFER is never auto-cleared either — it's already a bounded ring, and
   *  wiping it on a timer could destroy a capture in the window between
   *  reproducing a bug and copying it out.
   *
   *  A mode that's on with no stamp was enabled before this existed (or by
   *  hand in data.json): stamp it now and start its clock, rather than
   *  switching it off under someone who may be mid-capture. */
  private async expireStaleDiagnostics(): Promise<void> {
    const stamps = { ...(this.settings.diagnosticsEnabledAt ?? { perf: 0, trace: 0 }) };
    const modes: Array<{ key: "perf" | "trace"; on: boolean; label: string; off: () => void }> = [
      { key: "perf", on: this.settings.enablePerfProfiling, label: "Performance profiling", off: () => { this.settings.enablePerfProfiling = false; } },
      { key: "trace", on: this.settings.debugTrace, label: "Debug trace", off: () => { this.settings.debugTrace = false; } },
    ];
    let changed = false;
    const turnedOff: string[] = [];
    for (const m of modes) {
      if (!m.on) {
        if (stamps[m.key]) { stamps[m.key] = 0; changed = true; }
        continue;
      }
      if (!stamps[m.key]) { stamps[m.key] = Date.now(); changed = true; continue; }
      if (Date.now() - stamps[m.key] > StashpadPlugin.DIAGNOSTIC_TTL_MS) {
        m.off();
        stamps[m.key] = 0;
        turnedOff.push(m.label);
        changed = true;
      }
    }
    if (!changed) return;
    this.settings.diagnosticsEnabledAt = stamps;
    await this.saveSettings();
    if (turnedOff.length) {
      // Never silent: a setting that changes itself without saying so is worse
      // than one left on, because the next capture would come back empty and
      // the reason would be invisible.
      notify(
        `Stashpad turned ${turnedOff.join(" and ")} back off — ${turnedOff.length === 1 ? "it had" : "they had"} been on for over a week. Turn ${turnedOff.length === 1 ? "it" : "them"} on again in Settings → Diagnostics if you still need ${turnedOff.length === 1 ? "it" : "them"}.`,
        0,
      );
    }
  }
  private undoStacks = new Map<string, UndoStack>();
  /** Most-recently-active Stashpad leaf — set on active-leaf-change.
   *  Used by sidebar panel actions (Search, Home) so they target the
   *  user's actual current tab rather than getLeavesOfType()[0]. */
  lastActiveStashpadLeaf: WorkspaceLeaf | null = null;
  /** Deep links that arrived before the plugin could act on them. The protocol
   *  handler is registered as the FIRST statement of `onload` (see there for
   *  why), which is long before settings, views and the workspace are ready —
   *  so early arrivals queue here and `drainDeepLinks` replays them in order
   *  once they can actually be served. */
  private pendingDeepLinks: Array<Record<string, string>> = [];
  /** Flips once the plugin can serve a link; from then on the handler runs
   *  straight through instead of queueing. */
  private deepLinksReady = false;
  /** The tab a given deep link opened, keyed `folder::noteId`. A repeat click
   *  of the SAME link reuses the tab that link created rather than stacking
   *  another one — while no tab the user opened themselves is ever navigated.
   *  Entries are validated against the live leaf list before reuse, so a closed
   *  tab just means "open a fresh one". */
  private deepLinkTabs = new Map<string, WorkspaceLeaf>();
  /** Timer id for the "queued link never got served" watchdog. */
  private deepLinkWatchdog = 0;
  /** How many links this session actually served. The clipboard probe stands
   *  down when this is non-zero: the real path worked, so there is nothing to
   *  recover and opening the clipboard's link too would be a second tab nobody
   *  asked for. */
  private deepLinksServed = 0;
  /** The startup clipboard probe runs at most once per session. */
  private clipboardLinkChecked = false;
  /** 0.97.0: vault encryption key-management service (Phase 1). Holds the
   *  wrapped master key + session key; no file ops yet. */
  encryption!: EncryptionService;
  /** 0.79.19: true while rebootstrap is running. Suppresses the
   *  contribution stamp so rebootstrap's own frontmatter writes — and the
   *  wikilink rewrites Obsidian does when slug-renames move files — never
   *  bump `modified` (or add the local user as a contributor). */
  rebootstrapInProgress = false;
  /** 0.580.0: true while the add/remove-dates sweep runs. The sweep and
   *  Rebootstrap never run at the same time (each refuses while the other
   *  holds its flag), and only one sweep runs at once. */
  datePrefixRenameRunning = false;
  /** 0.605.0: true while a shared-attachment split or its undo runs. Like the
   *  date sweep, it never overlaps Rebootstrap. */
  attachmentSplitRunning = false;
  /** 0.580.0: notes whose links the add/remove-dates sweep is rewriting, with
   *  the time (ms) until which their body changes are not the user's edits.
   *  Per note, so the user's real edits elsewhere still count during a sweep. */
  linkRewriteQuiet = new WeakMap<TFile, number>();
  /** 0.604.0: every file and folder that existed when the current Rebootstrap
   *  started; null when none is running. Anything else appeared mid-run (a drop,
   *  a sync download, a note the user just wrote), may still be half written,
   *  and is left for the next run. Compares TFile objects, not timestamps: a
   *  sync resets creation times, and an object keeps its identity when a later
   *  step renames it. */
  private rebootstrapKnownFiles: Set<TAbstractFile> | null = null;
  /** 0.604.0: what this run left alone, for the summary. */
  private rebootstrapLeftAlone = new Set<TAbstractFile>();
  private readonly rebootstrapIgnores = (f: TAbstractFile): boolean => {
    if (!this.rebootstrapKnownFiles || this.rebootstrapKnownFiles.has(f)) return false;
    this.rebootstrapLeftAlone.add(f);
    return true;
  };
  /** 0.600.0: Stashpad is about to rename `file` (the re-slug after an edit), so
   *  Obsidian will rewrite the links to it in other notes: the parent's
   *  `children` list, each child's `parentLink`, and any `[[link]]` in a body.
   *  Mark those notes quiet for a few seconds, so the rewrite isn't recorded as
   *  "edited outside Stashpad" (onFileModify) or stamped as an edit
   *  (AuthorshipTracker). `extra` adds notes known to link even if the metadata
   *  cache hasn't resolved them yet (the view passes the parent and children). */
  markLinkersQuiet(file: TFile, extra: readonly TFile[] = [], ms = 5000): void {
    const until = Date.now() + ms;
    for (const f of extra) this.linkRewriteQuiet.set(f, until);
    const resolved = this.app.metadataCache.resolvedLinks as Record<string, Record<string, number>>;
    for (const [src, targets] of Object.entries(resolved)) {
      if (!targets || !(file.path in targets)) continue;
      const sf = this.app.vault.getAbstractFileByPath(src);
      if (sf instanceof TFile) this.linkRewriteQuiet.set(sf, until);
    }
  }
  /** 0.537.1: ONE "lots of files are changing" notice for every Stashpad tab.
   *  Each view detects its own file-event burst, so with several tabs open
   *  (background tabs and pop-outs included) a single sync burst used to
   *  stack one identical notice per tab. Views now hold/release this shared
   *  notice; it stays up while any view is paused and lingers briefly after
   *  the last release so back-to-back bursts don't flicker it off and on. */
  private syncBurstHolders = new Set<object>();
  private syncBurstNotice: Notice | null = null;
  private syncBurstHideTimer: number | null = null;
  holdSyncBurstNotice(holder: object): void {
    this.syncBurstHolders.add(holder);
    if (this.syncBurstHideTimer !== null) { window.clearTimeout(this.syncBurstHideTimer); this.syncBurstHideTimer = null; }
    if (!this.syncBurstNotice) this.syncBurstNotice = new Notice("Stashpad: lots of files are changing — list updates paused until it settles…", 0);
  }
  releaseSyncBurstNotice(holder: object): void {
    if (!this.syncBurstHolders.delete(holder) || this.syncBurstHolders.size > 0) return;
    if (this.syncBurstHideTimer !== null) window.clearTimeout(this.syncBurstHideTimer);
    this.syncBurstHideTimer = window.setTimeout(() => {
      this.syncBurstHideTimer = null;
      if (this.syncBurstHolders.size > 0) return;
      this.syncBurstNotice?.hide();
      this.syncBurstNotice = null;
    }, 1500);
  }
  /** 0.112.0: paths of `.stashenc` blobs written via the adapter THIS session
   *  that the vault's in-memory index may not have picked up yet. Backs the fast
   *  encryption-state check so the removal guard never has to do a full recursive
   *  adapter walk. Pruned by the create watcher (once indexed) and delete watcher. */
  private pendingEncBlobs = new Set<string>();
  /** 0.86.6: while `Date.now() < this`, a Stashpad view's activation
   *  auto-focus skips grabbing the composer. Set by the folder panel before it
   *  reveals/opens a leaf so tapping a pinned note on mobile doesn't pop the
   *  keyboard. */
  suppressComposerAutofocusUntil = 0;
  /** 0.73.10: keep a handle on the settings tab so command-palette
   *  entries can pre-select a specific tab when opening Settings. */
  settingTab: StashpadSettingTab | null = null;
  /** 0.74.1: selection-change listeners. Stashpad views fire this on
   *  every cursor/selection mutation; the right-side detail panel
   *  subscribes so it re-renders to match. Generic registry so future
   *  surfaces (other detail views, status bar) can also subscribe. */
  private stashpadSelectionListeners = new Set<(source?: unknown) => void>();
  /** 0.74.6: content-change listeners. Distinct from selection
   *  listeners — these fire on every Stashpad render() (reorder,
   *  edit, child added, color change) WITHOUT implying the user
   *  picked a different note. The detail panel re-renders on these
   *  but keeps showing the same locked note, so a background reorder
   *  doesn't yank the panel to whatever the live cursor became. */
  private stashpadContentListeners = new Set<(source?: unknown) => void>();
  /** Plugin-level notification service. Routes all toasts through one
   *  pipe so history + per-category mute + multiplayer filters work
   *  uniformly across views. Instantiated lazily on first access in
   *  case `this.app` isn't ready at field-initialiser time. */
  private _notifications: NotificationService | null = null;
  get notifications(): NotificationService {
    if (!this._notifications) {
      this._notifications = new NotificationService(this.app);
      this._notifications.setOpenRouter((t) => this.openNotificationTarget(t));
    }
    return this._notifications;
  }
  /** 0.337.0: per-note version-history store (see note-history.ts). Lazy so
   *  `this.app` / settings are ready. */
  private _history: NoteHistoryStore | null = null;
  get history(): NoteHistoryStore {
    if (!this._history) this._history = new NoteHistoryStore(this.app, () => this.settings.noteHistoryCap ?? 40);
    return this._history;
  }
  /** 0.341.0: device-local settings-backup store (see settings-backup.ts). */
  private _settingsBackup: SettingsBackupStore | null = null;
  get settingsBackup(): SettingsBackupStore {
    if (!this._settingsBackup) this._settingsBackup = new SettingsBackupStore(this.app);
    return this._settingsBackup;
  }
  private _backupTimer: number | null = null;
  private _lastBackupCore = "";
  /** Debounced device-local backup of the core settings — one snapshot per ~90s
   *  of change activity, only when the content actually differs from the last. */
  private scheduleSettingsBackup(core: Record<string, unknown>): void {
    if (this.settings.settingsBackups === false) return;
    const str = (() => { try { return JSON.stringify(core); } catch { return ""; } })();
    if (!str || str === this._lastBackupCore) return;
    if (this._backupTimer != null) window.clearTimeout(this._backupTimer);
    this._backupTimer = window.setTimeout(() => {
      this._backupTimer = null;
      this._lastBackupCore = str;
      void this.settingsBackup.save(this.deviceId(), core);
    }, 90000);
  }
  /** 0.341.0: restore a settings-backup snapshot — backs up the CURRENT settings
   *  first (so the restore is itself reversible), writes the snapshot to
   *  data.json, and reloads settings. */
  async restoreSettingsBackup(path: string): Promise<boolean> {
    const snap = await this.settingsBackup.read(path);
    if (!snap) { notify("Couldn't read that backup."); return false; }
    try {
      // Snapshot the live settings before overwriting them.
      const cur: Record<string, unknown> = {};
      const moved = this.store.movedKeys(); // 0.378.0: dynamic (history + config)
      for (const [k, v] of Object.entries(this.settings as unknown as Record<string, unknown>)) if (!moved.has(k)) cur[k] = v;
      await this.settingsBackup.save(`${this.deviceId()}-before-restore`, cur);
      // 0.586.0: restoring a backup brings its drafts back on purpose, so mark
      // every restored draft as edited now. Otherwise a deletion record (ours,
      // the backup's, or one still on its way from another device) would delete
      // it again. Drafts are merged draft by draft now, so drafts made since the
      // backup are kept alongside the restored ones.
      const bag = snap as Record<string, unknown>;
      const restored = bag.composerDrafts as Record<string, ComposerDraft> | undefined;
      if (restored && typeof restored === "object" && !Array.isArray(restored)) {
        // Record deletions made here but not saved yet FIRST, so the re-read
        // that our own saveData() below triggers finds them already covered
        // instead of stamping them "now", after the restored edit time.
        this.settings.deletedDrafts = this.collectDraftTombstones(undefined);
        const tombs = mergeTombstones(this.settings.deletedDrafts, bag.deletedDrafts, Date.now());
        const now = Date.now();
        const next: Record<string, ComposerDraft> = {};
        for (const [id, d] of Object.entries(restored)) {
          if (d && typeof d === "object") next[id] = { ...d, modified: Math.max(now, (tombs[id] ?? 0) + 1) };
        }
        bag.composerDrafts = next;
        // Write the merged records, not the backup's older set, so a reload
        // before the next save can't lose this device's records.
        bag.deletedDrafts = tombs;
      }
      // 0.607.0: a restore is a deliberate edit of the icons: stamp every folder
      // whose icon the restore changes (or clears) as edited now, so the restored
      // icons win the merge here and on the other devices instead of losing to
      // their newer times. (Config-folder mode keeps icons out of data.json, so
      // a snapshot without them leaves them alone.)
      if (bag.folderIcons !== undefined && !this.store.movedKeys().has("folderIcons")) {
        const now = Date.now();
        const cur = cleanIcons(this.settings.folderIcons);
        const next = cleanIcons(bag.folderIcons);
        bag.folderIcons = next;
        bag.folderIconStamps = stampIconEdits(cur, next, cleanStamps(this.settings.folderIconStamps, now), now);
      }
      // 0.586.0: in the settings write queue, so a save already in flight
      // (which read the disk before this) can't land after us and write the
      // pre-restore state over the restored file.
      const write = this.writeChain.then(() => this.saveData(snap));
      this.writeChain = write.catch(() => {});
      await write;
      notify("Settings restored. Reload Obsidian (Cmd/Ctrl+R) to apply everywhere.");
      return true;
    } catch (e) { notify(`Restore failed: ${(e as Error).message}`); return false; }
  }

  /** 0.337.0: capture a version when a genuine body edit is recorded (called
   *  from the authorship tracker, which already debounces + skips self / fm-only
   *  writes). Best-effort and setting-gated. */
  captureNoteHistory(file: TFile, body: string, author: { id: string; name: string } | null): void {
    if (!this.settings.enableNoteHistory) return;
    const id = (this.app.metadataCache.getFileCache(file)?.frontmatter as { id?: unknown } | undefined)?.id;
    const folder = file.parent?.path ?? "";
    if (typeof id !== "string" || !id || !folder) return;
    void this.history.capture(folder, id, body, author);
  }
  /** 0.77.1: rebuildable author registry (authors.json in the plugin
   *  private dir). NOT a source of truth — a recovery cache + rename
   *  history. See author-registry.ts. Lazily constructed; load() is
   *  awaited once during onload. */
  private _authorRegistry: AuthorRegistry | null = null;
  get authorRegistry(): AuthorRegistry {
    if (!this._authorRegistry) {
      this._authorRegistry = new AuthorRegistry(this.app, this.pluginPrivatePath());
    }
    return this._authorRegistry;
  }
  /** 0.79.1: auto-import engine for files dropped into a Stashpad folder. */
  private _importService: ImportService | null = null;
  get importService(): ImportService {
    if (!this._importService) this._importService = new ImportService(this);
    return this._importService;
  }
  /** 0.79.3: append-only import history (de-dupe + viewer). */
  private _importLog: ImportLog | null = null;
  get importLog(): ImportLog {
    if (!this._importLog) this._importLog = new ImportLog(this.app, this.pluginPrivatePath());
    return this._importLog;
  }
  /** 0.481.0: the link history behind "Recent links". Lazy like the import
   *  log — a vault that never touches a deep link never reads the file. */
  private _linkLog: LinkLog | null = null;
  get linkLog(): LinkLog {
    if (!this._linkLog) {
      this._linkLog = new LinkLog(this.app, this.pluginPrivatePath());
      this._linkLog.setLimit(this.settings.linkLogLimit ?? 0);
    }
    return this._linkLog;
  }
  /** 0.83.2: persisted render cache (rendered note bodies survive reload —
   *  a cold open reads one cache file instead of N bodies over a slow
   *  drive). Shared across views. */
  /** 0.99.0: the note clipboard (copy/cut/paste of note BLOCKS — runs in
   *  parallel with the system text clipboard, which gets the bodies as text).
   *  Plugin-level so it survives view re-renders; ids resolve against the
   *  source folder's tree at paste time (stale ids just shrink the paste). */
  noteClipboard: { mode: "copy" | "cut"; folder: string; ids: StashpadId[]; text?: string } | null = null;
  /** The persistent "cut pending" notice, kept so it can be dismissed when the
   *  cut resolves (paste) or is cancelled (Escape / replaced by a new copy). */
  noteClipboardNotice: Notice | null = null;
  /** 0.201.1: a cross-vault CUT waiting for its destination ACK. Set when a
   *  cut payload is stamped; resolved by checkXvCutAck() on window focus. */
  pendingXvCut: { token: string; folder: string; ids: StashpadId[] } | null = null;
  /** 0.345.0: token of the pending cut we've already reminded the user about, so
   *  the "still pending" nudge on window focus fires once per cut, not every focus. */
  private _xvCutRemindedToken: string | null = null;

  /** Clear the note clipboard + dismiss its notice. Callers re-render to drop
   *  the .is-cut-pending / .is-copy-pending row styling. */
  clearNoteClipboard(): void {
    try { this.noteClipboardNotice?.hide(); } catch { /* already gone */ }
    this.noteClipboardNotice = null;
    this.noteClipboard = null;
    this.pendingXvCut = null;
  }

  private _renderCacheStore: RenderCacheStore | null = null;
  get renderCacheStore(): RenderCacheStore {
    if (!this._renderCacheStore) this._renderCacheStore = new RenderCacheStore(this.app, this.pluginPrivatePath());
    return this._renderCacheStore;
  }

  async onunload(): Promise<void> {
    // 0.620.2: every open secure folder locks (saves in flight finish first,
    // then each session zeroes its key copy and drops what it held). Quitting
    // is not a lock (0.620.7): only when each was last used is recorded.
    this.persistSecureIdle();
    void this.lockAllSecureFolders();
    // 0.537.1: the shared sync-burst notice is persistent (duration 0).
    if (this.syncBurstHideTimer !== null) { window.clearTimeout(this.syncBurstHideTimer); this.syncBurstHideTimer = null; }
    this.syncBurstNotice?.hide();
    this.syncBurstNotice = null;
    // 0.528.2: cancel a pending (or stop a running) numeric-id quoting sweep.
    this.numericIdSweepCancelled = true;
    if (this.numericIdSweepTimer !== null) { window.clearTimeout(this.numericIdSweepTimer); this.numericIdSweepTimer = null; }
    // 0.536.0: drop a pending update-notice recheck (held while Sync was busy).
    if (this.buildRecheckTimer !== null) { window.clearTimeout(this.buildRecheckTimer); this.buildRecheckTimer = null; }
    // 0.536.1: stop waiting to reload (the Reload click that was waiting on Sync).
    this.syncReloadWait?.cancel();
    // 0.296.0: row-icon sprites live on each window's <body>; sweep them.
    try {
      const docs = new Set<Document>([document]);
      this.app.workspace.iterateAllLeaves((l) => { docs.add(l.view.containerEl.ownerDocument); });
      removeIconSprites(docs);
    } catch { /* best-effort */ }
    // 0.97.0: wipe the in-memory encryption key on unload.
    try { this.encryption?.dispose(); } catch { /* best-effort */ }
    // Cancel pending archive-sweep timers — firing after unload would run
    // lockNoteSubtree against disposed services (key just wiped).
    try { for (const p of this.archivePending.values()) window.clearTimeout(p.timer); this.archivePending.clear(); } catch { /* best-effort */ }
    // 0.140.1: stop any in-flight peek countdown — a raw setInterval firing
    // post-unload would write stale settings over the reloaded instance.
    try { this.reEncryptScheduler?.dispose(); } catch { /* best-effort */ }
    // 0.83.2: flush any pending render-cache writes (the store's save is
    // debounced, so a recent change could still be in the buffer).
    try { await this._renderCacheStore?.save(); } catch { /* best-effort */ }
    // 0.268.8: land the last trace lines. A clean unload is the one shutdown
    // where nothing is lost, so take it — the debounced flush may still be
    // pending, and its timer will not survive us.
    try {
      if (this.traceFlushTimer !== null) { window.clearTimeout(this.traceFlushTimer); this.traceFlushTimer = null; }
      await this.flushTraceToDisk();
    } catch { /* best-effort */ }
    // 0.292.0 (perf): land a pending folder-MRU write. The write is debounced
    // 1.5s, so quitting right after switching folders would otherwise drop
    // `lastUsedFolder` — the key that decides which folder we open into next
    // launch. `run()` is a no-op when nothing is pending.
    try { await this.mruPersistDebounced.run(); } catch { /* best-effort */ }
  }

  /** Vault-relative path to a file/dir inside the plugin's private
   *  folder (`.obsidian/plugins/<id>/.stashpad/...`). Used for the log,
   *  integrity state, and the relocated data.json. */
  pluginPrivatePath(rel = ""): string {
    const dir = (this.manifest as any).dir as string;
    const base = `${dir.replace(/\/+$/, "")}/.stashpad`;
    if (!rel) return base;
    return `${base}/${rel.replace(/^\/+/, "")}`;
  }

  /** Construct a StashpadLog pointed at the plugin's private dir. */
  newLog(): StashpadLog {
    return new StashpadLog(
      this.app,
      this.pluginPrivatePath(),
      // Lazy author lookup so a name change in settings is reflected
      // on the next log entry without re-creating the StashpadLog.
      () => (this.settings?.authorName ?? "").trim(),
    );
  }

  /** One-shot migration from the old paths to the new private folder.
   *  Idempotent: re-running has no effect once the new files exist.
   *  Old paths are LEFT in place for safety — the user can delete them
   *  manually after confirming the new location works. */
  private async migrateLegacyPaths(): Promise<void> {
    // 0.349.0 (startup): on an already-migrated install this method still did two
    // serial adapter.exists() probes every launch (on the pre-view critical path,
    // and not free on a network/synced vault). Short-circuit with a synchronous,
    // per-vault localStorage flag set after the first clean pass. If localStorage
    // is cleared the probes simply run again and find nothing — the flag is an
    // optimization, never correctness.
    const flagKey = `stashpad-legacy-paths-migrated:${this.app.vault.getName()}`;
    try { if (localStorage.getItem(flagKey) === "1") return; } catch { /* fall through */ }
    const adapter = this.app.vault.adapter;
    const newDir = this.pluginPrivatePath();
    const ensureDir = async (): Promise<void> => {
      const parts = newDir.split("/").filter(Boolean);
      let cur = "";
      for (const p of parts) {
        cur = cur ? `${cur}/${p}` : p;
        if (!(await adapter.exists(cur))) await adapter.mkdir(cur);
      }
    };

    // 1) data.json: relocate from the legacy `.stashpad/` private folder BACK to
    //    the STANDARD <pluginDir>/data.json. Obsidian Sync's "community plugin
    //    settings" only syncs the standard path — the relocated copy never synced,
    //    so pinned/hidden folders, toggles, and keybindings didn't propagate
    //    across devices (0.113.0). `.stashpad/data.json` is this device's ACTIVE
    //    store (saveData has written there since the relocation shipped), so it's
    //    the source of truth and OVERWRITES whatever standard data.json exists —
    //    critically, the ORIGINAL relocation left a stale pre-relocation standard
    //    data.json behind, and that stale copy must not win. Then retire the
    //    legacy copy (kept as `.bak`) so we never re-migrate. After every device
    //    migrates, the standard data.json syncs normally; a one-time
    //    last-writer-wins on the first cross-device launch is acceptable.
    const stdData = `${(this.manifest as any).dir.replace(/\/+$/, "")}/data.json`;
    const legacyData = this.pluginPrivatePath("data.json");
    if (await adapter.exists(legacyData)) {
      try {
        const txt = await adapter.read(legacyData);
        await adapter.write(stdData, txt);
        await adapter.write(`${legacyData}.bak`, txt); // safety backup
        await adapter.remove(legacyData);
        console.debug("[Stashpad] relocated data.json → standard path (for Obsidian Sync)");
      } catch (e) {
        console.warn("Stashpad: data.json relocation failed", e);
      }
    }

    // 2) .stashpad/ at the vault root (log.jsonl + state.json + any
    //    timestamped log exports the user has accumulated).
    const oldRoot = ".stashpad";
    if (await adapter.exists(oldRoot)) {
      try {
        await ensureDir();
        const list = await adapter.list(oldRoot);
        for (const file of list.files) {
          const name = file.replace(/^.*\//, "");
          const target = this.pluginPrivatePath(name);
          if (await adapter.exists(target)) continue; // don't clobber
          try {
            const data = await adapter.read(file);
            await adapter.write(target, data);
            console.debug("[Stashpad] migrated", file, "→", target);
          } catch (e) {
            console.warn(`Stashpad: failed to migrate ${file}`, e);
          }
        }
      } catch (e) {
        console.warn("Stashpad: .stashpad migration scan failed", e);
      }
    }
    // Clean pass complete — skip the probes next launch on this device.
    try { localStorage.setItem(flagKey, "1"); } catch { /* fall through */ }
  }

  // 0.113.0: loadData/saveData are NO LONGER overridden. They previously
  // relocated data.json into `.stashpad/`, which Obsidian Sync never syncs
  // (it only syncs the standard <pluginDir>/data.json). Using Obsidian's
  // inherited Plugin.loadData/saveData (standard path) makes settings —
  // pinned/hidden folders, toggles, keybindings — sync across devices. The
  // one-time relocation of an existing `.stashpad/data.json` happens in
  // migrateLegacyPaths(). Other private files (log, render cache, authors,
  // keys) stay in `.stashpad/` via pluginPrivatePath().
  /** Create a brand-new Stashpad: ensures the folder exists (with any
   *  needed intermediates) and seeds it with a Home note that has the
   *  ROOT_ID frontmatter. Throws on collision so the caller can surface
   *  a clear error. After this resolves, discoverStashpadFolders will
   *  include the new folder. */
  async createNewStashpad(folder: string): Promise<NewStashpadResult> {
    const typed = folder.trim().replace(/^\/+|\/+$/g, "");
    if (!typed) throw new Error("Folder name is empty");
    // Reject "." / ".." before anything reads the disk (see below).
    if (typed.split("/").some((p) => p === "." || p === "..")) {
      throw new Error(`Folder name can't contain "." or ".." path segments`);
    }
    // 0.528.0: a name refused for being INSIDE a Stashpad (or inside one of
    // Stashpad's own folders) goes to the vault root under its last segment.
    // If the root already has that name, nothing is created: an existing
    // Stashpad is returned as-is, a plain folder becomes the Stashpad (Home
    // seeded below, nothing overwritten). Everything else still throws.
    const target = await this.resolveNewStashpadTarget(typed);
    if (!target.ok) throw new Error(nestBlockMessage(target.verdict));
    const result: NewStashpadResult = { folder: target.folder, message: target.redirect?.message ?? null };
    if (target.redirect?.existing === "stashpad") return result;
    await this.createStashpadAt(target.folder);
    return result;
  }

  /** The create half of createNewStashpad, for a path already judged. */
  private async createStashpadAt(folder: string, opts: { secure?: { keyId: string } } = {}): Promise<void> {
    const cleaned = folder;
    // Reject "." / ".." segments before any mkdir. Paths here are joined against
    // the vault root, and 0.208.0 wired this to a free-text field in the
    // first-run welcome, so the traversal invariant now has a user-facing entry
    // point. Fail loud instead of sanitizing (same rule as the .stash importer).
    if (cleaned.split("/").some((p) => p === "." || p === "..")) {
      throw new Error(`Folder name can't contain "." or ".." path segments`);
    }
    // 0.522.0: no Stashpad inside (or around) another one. Checked before the
    // mkdir so a refused name leaves no empty folder behind. Backs the settings
    // "Create" button and the welcome modal, which show this message.
    // 0.525.0: also refuses a folder inside one Stashpad keeps for itself.
    const nest = this.checkCreateStashpadFolder(cleaned);
    if (!nest.ok) throw new Error(nestBlockMessage(nest));
    // 0.618.0: a leftover secure marker on this name (or a folder above it)
    // whose folder isn't here would put the new, normal folder on the secure
    // hold. Only the folder picker asks what to do about it
    // (confirmForgetStaleSecureMarker); every other way in (Settings → Create,
    // the welcome window, split-out) stops here and says where to go.
    if (!opts.secure) {
      const at = this.secureFolderOf(cleaned);
      if (at && !this.app.vault.getAbstractFileByPath(at)) {
        const n = at.split("/").pop() || at;
        throw new Error(`“${n}” was a secure folder before (it may still be syncing from another device). To use that name for a normal folder, create it from the folder picker, which asks what to do.`);
      }
    }
    const adapter = this.app.vault.adapter;
    // mkdir intermediates.
    const parts = cleaned.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!(await adapter.exists(cur))) await adapter.mkdir(cur);
    }
    // Seed Home note. Use the same shape createNoteUnder/the home note
    // bootstrap uses so the rest of the plugin recognizes it.
    // 0.266.9: the CANONICAL home filename, the same one the view's
    // ensureHomeNote looks for. This used to write a bare `Home.md`, which the
    // view then failed to recognise as the home note it wanted — the metadata
    // cache has not parsed a just-written file, so its id lookup found nothing
    // and it created a SECOND note with id __root__. Writing the right name is
    // what stops the duplicate at its source.
    const homePath = `${cleaned}/${buildHomeFilename(cleaned)}`;
    if (await adapter.exists(homePath)) {
      // A Home already exists — make sure its frontmatter is shaped right
      // so the discovery passes. We don't overwrite an existing body.
      const homeFile = this.app.vault.getAbstractFileByPath(homePath) as TFile | null;
      if (homeFile) {
        await this.app.fileManager.processFrontMatter(homeFile, (fm) => {
          if (typeof fm.id !== "string" || !fm.id) fm.id = ROOT_ID;
          if (!("parent" in fm)) fm.parent = null;
          if (!hasFmValue(fm.created)) {   // 0.527.1: never overwrite a present created
            fm.created = new Date().toISOString();
          }
        });
      }
      return;
    }
    const created = new Date().toISOString();
    // 0.620.0: a secure folder's Home carries the secure mark (its key id) and
    // the fixed explainer line (Q10-A, Q5-B): src/secure-home-mark.ts.
    const body = opts.secure ? secureHomeText(opts.secure.keyId, created) : [
      "---",
      `id: ${ROOT_ID}`,
      "parent: null",
      `created: ${created}`,
      "---",
      "Home",
    ].join("\n");
    await this.app.vault.create(homePath, body);
    // 0.618.0: a secure folder gets no author stubs: they'd be plain notes in
    // it (names, roles). Its Home body is the fixed line above, nothing more.
    if (opts.secure) return;
    // 0.77.7: seed the local user's author page into the new folder so
    // their links resolve everywhere from the start.
    try { await this.seedLocalAuthorStub(cleaned); } catch { /* ignore */ }
    // 0.99.17 (#2): also seed every KNOWN author (coworkers from other folders)
    // so a new folder auto-populates and you can assign anyone immediately.
    try { await this.seedKnownAuthorsInFolder(cleaned); } catch { /* ignore */ }
  }

  /** 0.528.0: where a NEW Stashpad typed as `path` should go. As typed when it
   *  passes the nest + reserved rules. When it's refused for being INSIDE a
   *  Stashpad or inside a reserved folder, the vault root under its last path
   *  segment, matched against the root's existing folders case-insensitively
   *  on a case-insensitive disk:
   *   - nothing there → create it (`existing: "none"`);
   *   - a Stashpad there → open it, create nothing (`"stashpad"`);
   *   - a plain folder that may become a Stashpad → open it as one (`"folder"`);
   *   - anything else (a file, an unindexed entry, a folder that itself holds
   *     a Stashpad) → refused with the ORIGINAL verdict.
   *  The redirect target is a root folder, so it can never be inside another
   *  Stashpad; it is still run through the full check (contains / reserved).
   *  Read-only: writes nothing. */
  async resolveNewStashpadTarget(path: string): Promise<NewStashpadTarget> {
    const p = normalizeNestPath(path);
    // Same refusals as createNewStashpad. Before any disk read: the adapter
    // joins against the vault root, so a ".." could look outside the vault.
    if (!p) throw new Error("Folder name is empty");
    if (p.split("/").some((s) => s === "." || s === "..")) {
      throw new Error(`Folder name can't contain "." or ".." path segments`);
    }
    const v = withReservedRule(await this.checkNewStashpadFolderOnDisk(p), p);
    if (v.ok) return { ok: true, folder: p, redirect: null };
    const name = rootRedirectName(v);
    if (!name) return { ok: false, verdict: v };
    const adapter = this.app.vault.adapter as typeof this.app.vault.adapter & { insensitive?: boolean };
    // Unknown → assume case-insensitive: matching more names means switching
    // to an existing folder rather than making a near-duplicate, the safe way.
    const insensitive = adapter.insensitive !== false;
    const lower = name.toLowerCase();
    const hit = this.app.vault.getRoot().children.find((c) => (insensitive ? c.name.toLowerCase() === lower : c.name === name));
    if (hit && !(hit instanceof TFolder)) return { ok: false, verdict: v };
    // Not in the index but on disk (a dot-name, a file the index skips): never
    // write over or into something we can't see.
    if (!hit && (await adapter.exists(name))) return { ok: false, verdict: v };
    const folder = hit?.path ?? name;
    const rv = withReservedRule(await this.checkNewStashpadFolderOnDisk(folder), folder);
    if (!rv.ok) return { ok: false, verdict: v };
    const existing = !hit ? "none" : rv.why === "already" ? "stashpad" : "folder";
    return { ok: true, folder, redirect: { from: v, existing, message: redirectMessage(v, folder, existing) } };
  }

  /** 0.528.0: the folder switcher's "create" action. Resolves the target
   *  (see resolveNewStashpadTarget), makes the folder if it's new, opens it,
   *  and says where it went when that isn't where it was typed. Returns the
   *  folder opened, or null when refused / not opened. */
  async createOrRedirectAndOpen(path: string, opts: { folderSwitch?: boolean } = {}): Promise<string | null> {
    const t = await this.resolveNewStashpadTarget(path);
    if (!t.ok) { this.explainNestBlock(t.verdict, { modal: true }); return null; }
    if (t.redirect?.existing === "stashpad") {
      await this.openFolderInStashpad(t.folder, opts);
    } else {
      // 0.618.0: an old secure marker on the folder this will make (after any
      // vault-root redirect) would put the new, normal folder on the secure
      // hold; ask before forgetting it.
      if (!(await this.confirmForgetStaleSecureMarker(t.folder))) return null;
      if (!(await this.app.vault.adapter.exists(t.folder))) await this.app.vault.createFolder(t.folder);
      // 0.541.1: an explicit "create" — never treat it as a moved folder's shell.
      this.allowRecreate(t.folder);
      if (!(await this.activateViewForFolder(t.folder, opts))) return null;
      // 0.561.0: offer icon / placement / blur for the brand-new folder
      // (Settings → Folders & storage → "Set up new folders" turns it off).
      if (this.settings.folderSetupOnCreate !== false) openFolderSetup(this, t.folder, { mode: "new" });
    }
    if (t.redirect) this.notifications.show({ message: t.redirect.message, kind: "info", category: "system", folder: t.folder });
    return t.folder;
  }

  /** Tally per-note colors found in EVERY markdown file under `folder`.
   *  Used by the settings UI's color-alias section. Returns hex strings
   *  (lowercased) + count, sorted by frequency desc, ties by hex. */
  collectColorsInFolder(folder: string): Array<{ hex: string; count: number }> {
    const counts = new Map<string, number>();
    const f = folder.replace(/\/+$/, "");
    for (const file of this.app.vault.getMarkdownFiles()) {
      const dir = file.parent?.path?.replace(/\/+$/, "") ?? "";
      if (dir !== f && !dir.startsWith(f + "/")) continue;
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
        | { color?: unknown } | undefined;
      const raw = typeof fm?.color === "string" ? fm.color.trim() : "";
      if (!raw) continue;
      if (!/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(raw)) continue;
      const k = raw.toLowerCase();
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const out = [...counts.entries()].map(([hex, count]) => ({ hex, count }));
    out.sort((a, b) => b.count - a.count || a.hex.localeCompare(b.hex));
    return out;
  }

  /** Bulk-recolor every note in `folder` whose frontmatter color
   *  matches `oldHex` (case-insensitive). When `newHex` is null, the
   *  color frontmatter is REMOVED entirely (note becomes uncolored).
   *  Returns the number of files updated. */
  /** 0.238.0: the same recolour across EVERY Stashpad, not just one.
   *
   *  Colours mean the same thing vault-wide (red = urgent), so "change every
   *  red note to orange" is a vault-level intent that previously had to be
   *  repeated folder by folder. Returns the per-folder tally so the caller can
   *  report WHERE things changed — a single total would hide the case where one
   *  folder accounts for all of it. */
  async recolorEverywhere(oldHex: string, newHex: string | null): Promise<{ total: number; byFolder: Record<string, number> }> {
    const byFolder: Record<string, number> = {};
    let total = 0;
    for (const folder of this.discoverStashpadFolders()) {
      const n = await this.recolorAllInFolder(folder, oldHex, newHex);
      if (n > 0) { byFolder[folder] = n; total += n; }
    }
    return { total, byFolder };
  }

  async recolorAllInFolder(folder: string, oldHex: string, newHex: string | null): Promise<number> {
    const f = folder.replace(/\/+$/, "");
    const wantOld = oldHex.toLowerCase();
    let touched = 0;
    for (const file of this.app.vault.getMarkdownFiles()) {
      const dir = file.parent?.path?.replace(/\/+$/, "") ?? "";
      if (dir !== f && !dir.startsWith(f + "/")) continue;
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
        | { color?: unknown } | undefined;
      const cur = typeof fm?.color === "string" ? fm.color.trim().toLowerCase() : "";
      if (cur !== wantOld) continue;
      try {
        await this.app.fileManager.processFrontMatter(file, (m) => {
          if (newHex) m.color = newHex;
          else delete m.color;
        });
        touched++;
      } catch (e) {
        console.warn(`Stashpad: recolor failed for ${file.path}`, e);
      }
    }
    // Migrate alias bookkeeping. The old hex's alias (if any) follows
    // the color when newHex is set; vanishes when newHex is null.
    const map = this.settings.colorAliases?.[f];
    if (map) {
      const oldAlias = map[wantOld];
      if (oldAlias) {
        delete map[wantOld];
        if (newHex) map[newHex.toLowerCase()] = oldAlias;
        if (Object.keys(map).length === 0) delete this.settings.colorAliases[f];
        await this.saveSettings();
      }
    }
    return touched;
  }

  /** Look up a user-defined alias for a color in a given Stashpad.
   *  Returns undefined when no alias is set; callers fall back to
   *  the hex string itself. */
  getColorAlias(folder: string, hex: string): string | undefined {
    const f = folder.replace(/\/+$/, "");
    const map = this.settings.colorAliases?.[f];
    if (!map) return undefined;
    const v = map[hex.toLowerCase()];
    return v && v.trim() ? v : undefined;
  }

  /** Set or clear an alias. Empty string removes it. */
  async setColorAlias(folder: string, hex: string, alias: string): Promise<void> {
    const f = folder.replace(/\/+$/, "");
    const lower = hex.toLowerCase();
    if (!this.settings.colorAliases) this.settings.colorAliases = {};
    if (!this.settings.colorAliases[f]) this.settings.colorAliases[f] = {};
    const map = this.settings.colorAliases[f];
    const trimmed = alias.trim();
    if (trimmed) map[lower] = trimmed;
    else delete map[lower];
    if (Object.keys(map).length === 0) delete this.settings.colorAliases[f];
    await this.saveSettings();
  }

  /** Resolve once `folder` shows up in discoverStashpadFolders, or after
   *  `timeoutMs` regardless. Lets the settings UI re-render immediately
   *  after createNewStashpad without racing the metadataCache parse. */
  async waitForStashpadFolder(folder: string, timeoutMs = 2000): Promise<void> {
    const cleaned = folder.trim().replace(/^\/+|\/+$/g, "");
    if (!cleaned) return;
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (this.discoverStashpadFolders().includes(cleaned)) return;
      await new Promise((r) => window.setTimeout(r, 80));
    }
  }

  /** Discover every folder in the vault that holds at least one
   *  *Stashpad-shaped* note. Stashpad-shaped means the frontmatter has
   *  BOTH a string `id` AND a `parent` field (even if `parent` is null
   *  or ROOT_ID). This avoids false-positives from other plugins or
   *  templates that happen to write a generic `id:` field. */
  /** 0.95.1: snapshot of the most recent discoverStashpadFolders() result, so a
   *  vault "delete" event (which fires AFTER the folder's notes are gone) can
   *  still tell whether the deleted folder was a Stashpad. */
  knownStashpadFolders = new Set<string>();

  /** Subfolder name prefixes (user-configurable, comma-separated; default "_") that
   *  EXCLUDE a folder from Stashpad discovery + import — it stays local, not pulled
   *  in. A path is excluded if ANY of its segments starts with a listed prefix. */
  importExcludePrefixList(): string[] {
    return (this.settings.importExcludePrefixes ?? "_").split(",").map((s) => s.trim()).filter(Boolean);
  }
  pathHasExcludedSegment(path: string): boolean {
    const prefixes = this.importExcludePrefixList();
    if (!prefixes.length) return false;
    return path.replace(/\/+$/, "").split("/").some((seg) => prefixes.some((p) => seg.startsWith(p)));
  }

  /** 0.205.1: file extensions that mark a folder as ANOTHER outliner plugin's.
   *  Part of the cross-plugin agreement with Trynalist (its
   *  `dev-docs/interop.md`): each plugin's discovery must key off an artifact
   *  it OWNS, never generic frontmatter. Trynalist claims a folder only via its
   *  `<doc>.trynalist` manifest — so it can never claim ours — and we skip any
   *  folder holding one. Unlike the `attachments` check below, this stays
   *  correct no matter which frontmatter fields either plugin adds later. */
  private static FOREIGN_MANIFEST_EXTS: ReadonlySet<string> = new Set(["trynalist"]);

  /** Folders another outliner plugin has claimed with its own manifest file. */
  private foreignClaimedFolders(): Set<string> {
    const out = new Set<string>();
    for (const f of this.app.vault.getFiles()) {
      if (!StashpadPlugin.FOREIGN_MANIFEST_EXTS.has(f.extension)) continue;
      out.add(f.parent?.path?.replace(/\/+$/, "") ?? "");
    }
    return out;
  }

  /** 0.206.0: per-folder structure snapshot store (recovery sidecar). */
  private _structureStore: StructureSnapshotStore | null = null;
  get structureStore(): StructureSnapshotStore {
    if (!this._structureStore) this._structureStore = new StructureSnapshotStore(this.app);
    return this._structureStore;
  }

  /** 0.206.0: rebuild lost frontmatter from the folder's structure snapshot.
   *
   *  The case this exists for: a note's frontmatter gets wiped (bad merge, an
   *  overzealous find-and-replace, a sync conflict) and it drops out of the
   *  tree — anonymous, unparented, invisible. Its own recovery fields went with
   *  it, so the only thing left to identify it by is its PATH, which is exactly
   *  what the snapshot is keyed on.
   *
   *  Only ever ADDS what's missing: a note that still has an `id` is left
   *  completely alone, so running this on a healthy folder is a no-op. Bodies
   *  are never touched. Snapshot-backed and undoable. */
  async repairFolderFromSnapshot(folder: string): Promise<{ repaired: number; scanned: number; skipped: number; undo: () => Promise<void> } | null> {
    const cleaned = folder.replace(/\/+$/, "");
    const snap = await this.structureStore.load(cleaned);
    if (!snap) { notify(`No structure snapshot for "${cleaned}" yet — nothing to repair from.`); return null; }
    const byPath = indexByPath(snap);

    const candidates: TFile[] = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (dir !== cleaned) continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      // Healthy note → leave it entirely alone.
      // 0.527.0: readId — a bare all-digit id is present, not missing.
      if (readId(fm?.id)?.trim()) continue;
      if (byPath.has(f.path)) candidates.push(f);
    }
    const scanned = byPath.size;
    if (!candidates.length) {
      notify(`"${cleaned}": nothing to repair — every note still has its Stashpad frontmatter.`);
      return { repaired: 0, scanned, skipped: 0, undo: async () => { /* nothing changed */ } };
    }

    const paths = candidates.map((f) => f.path);
    const before = await this.snapshotPaths(paths);
    let repaired = 0, skipped = 0;
    for (const file of candidates) {
      const hit = byPath.get(file.path);
      if (!hit) { skipped++; continue; }
      try {
        await this.app.fileManager.processFrontMatter(file, (fm) => {
          fm.id = hit.id;
          fm.parent = parentForFrontmatter(hit.entry.parent);
          if (hit.entry.created && !hasFmValue(fm.created)) fm.created = hit.entry.created;
          if (!Array.isArray(fm.attachments)) fm.attachments = [];
        });
        repaired++;
      } catch (e) {
        console.warn("[Stashpad] snapshot repair failed for", file.path, e);
        skipped++;
      }
    }
    return {
      repaired, scanned, skipped,
      undo: async () => { await this.restoreSnapshot(before); },
    };
  }

  /** 0.231.0: last folder set the settings definitions were built against.
   *  `null` = never checked. */
  private settingsFolderSignature: string | null = null;

  /** Rebuild the cached setting definitions when the set of discovered
   *  Stashpads has changed since they were last built. Cheap no-op otherwise. */
  refreshSettingsIfStashpadsChanged(): void {
    // 0.291.0 (perf): the hot case is "resolved" fired but nothing that could
    // change the folder set happened. If the discovery memo is still warm AND
    // we have already built a signature against it, the answer is provably
    // unchanged — return without touching the vault at all. Any event that
    // could alter the result invalidates the memo first (see
    // invalidateStashpadFoldersMemo wiring in onload).
    if (this.stashpadFoldersMemoWarm && this.settingsFolderSignature !== null) return;
    const scanT0 = performance.now();
    const sig = this.discoverStashpadFolders().join("\u0000");
    const scanMs = performance.now() - scanT0;
    if (sig === this.settingsFolderSignature) {
      // 0.268.7 diagnostic: the no-op path still SCANS the vault, and it runs on
      // every metadataCache "resolved" — which fires continuously while Sync is
      // landing files. A cheap no-op is fine; an expensive one repeated is not,
      // so record the scan cost only when it is slow enough to matter.
      if (scanMs >= 5) this.trace("settings:folder-scan", { ms: Math.round(scanMs), noop: true });
      return;
    }
    // 0.268.7 diagnostic: the signature genuinely changed, so the whole settings
    // tab is rebuilt. If these lines repeat, the folder set is FLAPPING rather
    // than settling, and each flap forces a full declarative re-render of every
    // settings page — which is the shape a frozen settings window would have.
    this.trace("settings:update", {
      ms: Math.round(scanMs),
      folders: this.knownStashpadFolders?.size ?? 0,
      first: this.settingsFolderSignature === null,
    });
    this.settingsFolderSignature = sig;
    this.settingTab?.update?.();
  }

  // 0.291.0 (perf): memo for discoverStashpadFolders(). The walk is O(all
  // markdown files) with a metadataCache lookup each, and it ran on EVERY
  // metadataCache "resolved" (continuously while Sync lands files) and nine
  // times per settings render. `null` = dirty / never computed. Only ever
  // populated once `workspace.layoutReady` is true, so a cold-cache partial
  // result can't be frozen in permanently.
  private stashpadFoldersMemo: string[] | null = null;
  /** 0.291.0 (perf): last-seen `importExcludePrefixes`, so saveSettings only
   *  drops the memo when the one setting discovery reads actually changed. */
  private memoPrefixSig = "";
  /** 0.291.0 (perf): true when `dir` is already a discovered folder — used by
   *  the invalidation listeners to keep the memo warm across events that
   *  cannot change the set. False while the memo is cold (forces recompute). */
  private memoListsDir(dir: string | undefined): boolean {
    if (!this.stashpadFoldersMemo || !dir) return false;
    return this.stashpadFoldersMemo.includes(dir.replace(/\/+$/, ""));
  }
  /** 0.291.0 (perf): a reserved subfolder (_authors / _attachments / archive /
   *  …) can never be a discovered folder, so a file event inside one cannot
   *  change the set — author stubs are written on an author's first note. */
  private memoIgnoresDir(dir: string | undefined): boolean {
    return !!this.stashpadFoldersMemo && !!dir && isInReservedSubfolder(dir.replace(/\/+$/, ""));
  }
  /** 0.518.8 (perf): side-effect-free "is `dir` a discovered folder?" for hot
   *  event handlers elsewhere (the aggregate tabs' modify gate). Returns `null`
   *  while the memo is cold, so the caller falls back to its old behaviour
   *  instead of forcing a vault walk — and never re-warms the memo itself,
   *  which would let refreshSettingsIfStashpadsChanged's fast path skip a real
   *  folder-set change. Exact match after stripping trailing slashes, the same
   *  normalisation the collectors use: a nested folder is listed on its own,
   *  and the vault root ("/" → "") never is. */
  stashpadFolderMemoHas(dir: string): boolean | null {
    if (!this.stashpadFoldersMemo) return null;
    return this.stashpadFoldersMemo.includes(dir.replace(/\/+$/, ""));
  }

  /** 0.291.0 (perf): drop the discovery memo; the next call recomputes. */
  invalidateStashpadFoldersMemo(): void {
    this.stashpadFoldersMemo = null;
  }

  /** 0.291.0 (perf): drop the memo only when `importExcludePrefixes` — the one
   *  setting discovery reads — changed since we last looked. 0.519.5: shared by
   *  saveSettings and onExternalDataJsonChange (a synced change). */
  private dropFolderMemoIfPrefixesChanged(): void {
    const prefixSig = JSON.stringify(this.settings.importExcludePrefixes ?? null);
    if (prefixSig === this.memoPrefixSig) return;
    this.memoPrefixSig = prefixSig;
    this.invalidateStashpadFoldersMemo();
  }

  /** 0.291.0 (perf): true when the memo is warm — lets the "resolved" handler
   *  take an O(1) no-op path instead of re-walking the vault. */
  private get stashpadFoldersMemoWarm(): boolean {
    return this.stashpadFoldersMemo !== null;
  }

  discoverStashpadFolders(): string[] {
    // 0.291.0 (perf): callers treat the result as their own (`.sort()`,
    // `.filter()` chains, `folders[0]` reassignment), so hand out a copy —
    // it's a handful of strings, and it keeps the memo immutable.
    if (this.stashpadFoldersMemo) return this.stashpadFoldersMemo.slice();
    const sorted = this.computeStashpadFolders();
    // Don't memoize before layout-ready: the metadata cache is still filling,
    // so the result would be partial and there is no guarantee an invalidating
    // event follows for files that were already indexed.
    if (this.app.workspace.layoutReady) this.stashpadFoldersMemo = sorted;
    return sorted.slice();
  }

  /** 0.523.8: a "is this folder a Stashpad?" test for importStashZip's
   *  `isStashpadFolder` (restore/unlock/cross-vault paste attachment dedupe).
   *  The folder set is read lazily, once, since only bundles without recorded
   *  attachment origins ever ask. */
  stashpadFolderTest(): (folder: string) => boolean {
    let set: Set<string> | null = null;
    return (folder) => {
      if (!set) set = new Set(this.discoverStashpadFolders());
      return set.has(folder);
    };
  }

  /** 0.519.5 (perf): THE claim test — does this note's frontmatter claim its
   *  folder as a Stashpad? Shared by computeStashpadFolders and the
   *  metadataCache "changed" memo guard in onload, so the two can't drift.
   *  0.517.4: onMaybeOrphan's pre-layout guard (in onload) keeps a LOOSER
   *  inline copy of this test; loosen that one too if you loosen this one. */
  private static isStashpadClaimant(
    fm: { id?: unknown; parent?: unknown; attachments?: unknown } | undefined,
  ): boolean {
    if (!readId(fm?.id)?.trim()) return false;   // 0.527.0: number ids count
    // Require parent to be present in the frontmatter (any value —
    // including null and ROOT_ID — counts). A note without a parent
    // field isn't a Stashpad note.
    if (!fm || !("parent" in fm)) return false;
    // 0.205.0: `id` + `parent` alone is NOT a Stashpad signature — it's a
    // generic outliner one. Another plugin in the same vault (an outliner
    // writing id/parent/created/due per note) had every one of its folders
    // claimed here, which put them in every folder picker AND exposed their
    // notes to Stashpad's task/reminder/integrity machinery — including
    // writers like the recovery-link sync. Qualify a folder only on a
    // signature Stashpad actually owns:
    //   - the home note (`id: __root__`), written for every folder we create; or
    //   - `attachments`, which createNoteUnder writes on EVERY note.
    // Verified against the dev vault: keeps all 12 real Stashpad folders,
    // drops the foreign plugin's entirely.
    return fm.id === ROOT_ID || "attachments" in fm;
  }

  private computeStashpadFolders(): string[] {
    const sorted = this.scanClaimFolders(true);
    this.knownStashpadFolders = new Set(sorted);
    return sorted;
  }

  /** The claim scan behind discovery. 0.522.0: split out so the nesting guard
   *  can run it WITHOUT the `importExcludePrefixes` filter: that setting only
   *  hides folders from the pickers (their notes are still walked), so a hidden
   *  `_Private` Stashpad still nests. Side-effect free — it does not touch
   *  `knownStashpadFolders` or the memo. */
  private scanClaimFolders(honourExcludes: boolean): string[] {
    const folders = new Set<string>();
    const foreign = this.foreignClaimedFolders();
    // 0.206.1: the claim covers the folder AND everything under it. Trynalist's
    // conversion BACKUPS carry a `backup.trynalist` marker at
    // `_conversion-backups/<folder>-<stamp>/` precisely so a backup of a
    // Stashpad folder is never adopted as live data — but a backed-up folder
    // can contain note-bearing subfolders of its own, and a folder-only test
    // left those claimable. (They're also covered by the `_` prefix rule, but
    // that's a user setting — the marker is the unconditional guard, so it has
    // to protect the whole subtree to mean anything.)
    const isForeign = (dir: string): boolean => {
      let cur = dir;
      for (;;) {
        if (foreign.has(cur)) return true;
        const cut = cur.lastIndexOf("/");
        if (cut < 0) return false;
        cur = cur.slice(0, cut);
      }
    };
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (!StashpadPlugin.isStashpadClaimant(this.app.metadataCache.getFileCache(f)?.frontmatter)) continue;
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      // 0.136.0: reserved subfolders (archive/, trash/, _archive/, …) are never
      // Stashpad folders of their own — their notes surface via the aggregated
      // views instead of the folder pickers.
      if (isForeign(dir)) continue; // another plugin's document folder (0.205.1)
      if (dir && !(honourExcludes && this.pathHasExcludedSegment(dir)) && !isInReservedSubfolder(dir)) folders.add(dir);
    }
    // 0.165.0: sort alphabetically, case-INSENSITIVELY, so the Folders lists in
    // settings (and every other folder picker) read A→Z regardless of casing
    // instead of clustering all-uppercase names ahead of lowercase ones (the
    // default `.sort()` is ASCII-ordered). Deterministic case-sensitive tiebreak
    // for names that differ only by case.
    const sorted = [...folders].sort(
      (a, b) => a.localeCompare(b, undefined, { sensitivity: "base" })
        || (a < b ? -1 : a > b ? 1 : 0),
    );
    return sorted;
  }

  /** 0.522.0: a checker for "may this folder become a Stashpad?" over ONE scan
   *  of the vault, for pickers that test many rows. Only notes on disk count as
   *  a claim; a folder named in settings (default folder, pins, recents) does
   *  not, so a stale setting can never block anything. See nest-guard.ts. */
  nestGuard(): (path: string) => NestVerdict {
    // With no exclude prefixes the discovery memo IS the unfiltered scan.
    const found = this.importExcludePrefixList().length ? this.scanClaimFolders(false) : this.discoverStashpadFolders();
    // 0.618.0: a secure folder counts as a Stashpad from the moment its marker
    // is saved, before its Home is written or parsed (and on a device whose
    // files haven't synced yet, the marker is all there is). Only folders that
    // exist: a leftover marker on a deleted folder must not block its parent
    // or neighbours for good.
    const markers = this.secureMarkerFolders().filter((f) => this.app.vault.getAbstractFileByPath(f) instanceof TFolder);
    const claims = markers.length ? [...new Set([...found, ...markers])] : found;
    const check = makeNestChecker(claims);
    return (path: string): NestVerdict => {
      const v = check(path);
      const p = normalizeNestPath(path);
      // The metadata cache may not have parsed a folder's Home yet (just
      // written, just restored, or startup). Its canonical file name is known
      // without the cache, so an unparsed Home counts as a Stashpad: its own
      // means "already" (a pass), an ancestor's means "inside". Without the
      // second half a tab left on a refused folder, restored at startup before
      // the outer Stashpad was parsed, would pass and write a Home (a new pair).
      if (v.ok) {
        if (v.why !== "free") return v;
        for (let cut = p.lastIndexOf("/"); cut > 0; cut = p.lastIndexOf("/", cut - 1)) {
          const anc = p.slice(0, cut);
          if (!this.hasUnparsedHome(anc)) continue;
          return this.hasUnparsedHome(p) ? { ok: true, why: "already" } : { ok: false, why: "inside", path: p, stashpad: anc };
        }
        return v;
      }
      return this.hasUnparsedHome(p) ? { ok: true, why: "already" } : v;
    };
  }

  /** 0.522.0: `dir`'s canonical Home exists but the metadata cache hasn't
   *  parsed it yet. Index lookups only, no disk read. */
  private hasUnparsedHome(dir: string): boolean {
    const home = this.app.vault.getAbstractFileByPath(`${dir}/${buildHomeFilename(dir)}`);
    return home instanceof TFile && !this.app.metadataCache.getFileCache(home);
  }

  /** 0.522.0: the first folder under `dir` whose Home the cache hasn't parsed.
   *  Walks the vault's folder index (folders, not files; no disk read) and skips
   *  Stashpad's own subfolders. Bounded so a huge tree can't stall an open. */
  private unparsedHomeBelow(dir: string): string | null {
    const root = dir ? this.app.vault.getAbstractFileByPath(dir) : null;
    if (!(root instanceof TFolder)) return null;
    const stack = root.children.filter((c): c is TFolder => c instanceof TFolder);
    for (let seen = 0; seen < 2000; seen++) {
      const f = stack.pop();
      if (!f) break;
      if (isInReservedSubfolder(f.path)) continue;
      if (this.hasUnparsedHome(f.path)) return f.path;
      for (const c of f.children) if (c instanceof TFolder) stack.push(c);
    }
    return null;
  }

  /** 0.522.0: one-off check. Use `nestGuard()` when checking many paths. */
  checkNewStashpadFolder(path: string): NestVerdict {
    // Fast paths, no unfiltered scan: the root and Stashpad's own subfolders,
    // then the common call (opening a folder that's already a Stashpad), which
    // the discovery memo answers. A cold memo is warmed here (the same scan
    // every picker runs), so the next call is a lookup.
    const trivial = trivialNestVerdict(path);
    if (trivial) return trivial;
    const p = normalizeNestPath(path);
    // 0.525.0 (perf): before layout-ready the memo is never kept, so each
    // restored tab cost a discovery scan plus an unfiltered one (18 claim scans
    // for 3 tabs, measured). The folder's own parsed Home answers it first.
    if (this.ownHomeClaimsFolder(p)) return { ok: true, why: "already" };
    if (this.stashpadFolderMemoHas(p) ?? this.discoverStashpadFolders().includes(p)) return { ok: true, why: "already" };
    return this.nestGuard()(path);
  }

  /** 0.525.0 (perf): would the claim scan list `dir` because of its own Home?
   *  Exactly the scan's conditions, from index lookups only: the canonical Home
   *  is parsed and passes isStashpadClaimant, and no folder from `dir` up (vault
   *  root excluded, as in scanClaimFolders' isForeign) holds another plugin's
   *  manifest. When true, both the memo and the unfiltered scan answer
   *  "already", so skipping them changes no verdict. An unparsed Home returns
   *  false and takes the full check, which can answer "free" for it. */
  private ownHomeClaimsFolder(dir: string): boolean {
    const home = this.app.vault.getAbstractFileByPath(`${dir}/${buildHomeFilename(dir)}`);
    if (!(home instanceof TFile)) return false;
    if (!StashpadPlugin.isStashpadClaimant(this.app.metadataCache.getFileCache(home)?.frontmatter)) return false;
    for (let cur = dir; cur; ) {
      const f = this.app.vault.getAbstractFileByPath(cur);
      if (f instanceof TFolder && f.children.some((c) => c instanceof TFile && StashpadPlugin.FOREIGN_MANIFEST_EXTS.has(c.extension))) return false;
      const cut = cur.lastIndexOf("/");
      cur = cut < 0 ? "" : cur.slice(0, cut);
    }
    return true;
  }

  /** 0.525.0: the check for every path that makes a NEW Stashpad from a name
   *  (createNewStashpad, seedDemoContent, settings "Create a new Stashpad" and
   *  "Stashpad notes folder"): the nest rule plus the reserved-folder rule.
   *  Paths that only OPEN a view keep using checkNewStashpadFolder, which lets
   *  reserved folders through so the Archived view's "Open" still works. */
  checkCreateStashpadFolder(path: string): NewStashpadVerdict {
    return withReservedRule(this.checkNewStashpadFolder(path), path);
  }

  /** 0.618.0: the secure folder `path` is, or sits inside, by the synced
   *  markers (src/secure-folder-rules.ts), or null. What the pre-step-4 hold
   *  keys off: the marker, not the key file, because a device whose key file
   *  hasn't synced must not write plain notes there either. */
  secureFolderOf(path: string): string | null {
    return secureFolderOf(path, this.heldMarkerPrefs());
  }

  /** 0.618.0: every folder with a secure marker (vault root excluded).
   *  0.620.0: including the ones known only from their Home note. */
  secureMarkerFolders(): string[] {
    return Object.entries(this.heldMarkerPrefs() ?? {})
      .filter(([f, v]) => !!v?.secure && !!f.replace(/^\/+|\/+$/g, ""))
      .map(([f]) => f.replace(/^\/+|\/+$/g, ""));
  }

  // ── 0.620.0: the secure mark on the Home note (src/secure-home-mark.ts) ──
  // Every reader of the hold goes through heldMarkerPrefs: the synced markers
  // plus this device's remembered Home marks (Q10-A / Q14-A).

  private static readonly HOME_MARKS_KEY = "stashpad-secure-home-marks";
  /** This device's remembered Home marks (folder → key id). Local storage only. */
  private homeMarks: RememberedMarks = {};
  private heldPrefsMemo: { prefs: unknown; stamps: unknown; marks: RememberedMarks; sealed: number; live: RememberedMarks; value: StashpadSettings["folderEncPrefs"] } | null = null;
  private homeMarksPruneTimer: number | null = null;
  /** Folders whose Home this run already checked and repaired (or warned about). */
  private homeRepairDone = new Set<string>();
  private homeRepairInFlight = new Set<string>();
  /** Folders whose Home was looked for on disk this run (learnHomeMarkFromDisk). */
  private homeDiskChecked = new Set<string>();

  private loadHomeMarks(): void {
    try { this.homeMarks = cleanRemembered(this.app.loadLocalStorage(StashpadPlugin.HOME_MARKS_KEY)); }
    catch { this.homeMarks = {}; }
  }
  private setHomeMarks(next: RememberedMarks): void {
    const before = this.secureMarkerFolders().sort().join("\n");
    this.homeMarks = next;
    this.heldPrefsMemo = null;
    try { this.app.saveLocalStorage(StashpadPlugin.HOME_MARKS_KEY, next); } catch { /* best-effort; it holds for this run */ }
    // A folder went on (or off) the hold: open tabs repaint.
    if (before !== this.secureMarkerFolders().sort().join("\n")) setSettings(this.settings, true);
  }

  /** The per-folder prefs the hold reads: the synced markers, plus every
   *  remembered Home mark they don't already hold, minus the remembered marks
   *  a synced removal of the same key covers. */
  heldMarkerPrefs(): StashpadSettings["folderEncPrefs"] {
    return this.heldMarkerState().value;
  }
  private heldMarkerState(): { live: RememberedMarks; value: StashpadSettings["folderEncPrefs"] } {
    const prefs = this.settings.folderEncPrefs;
    const stamps = this.settings.secureMarkerStamps;
    const memo = this.heldPrefsMemo;
    if (memo && memo.prefs === prefs && memo.stamps === stamps && memo.marks === this.homeMarks && memo.sealed === this.sealedVersion) return memo;
    const pruned = pruneRemembered(this.homeMarks, stamps, Date.now(), this.keepHomeMark);
    // A removed mark stops holding at once, but the stored copy is deleted
    // only if the removal still stands a few seconds later: renaming a folder
    // back to its old name briefly shows the old name's removal record (the
    // synced settings are remapped after this device's local state).
    if (pruned.changed) this.scheduleHomeMarksPrune();
    const live = pruned.marks;
    let value = Object.keys(live).length ? (heldPrefs(prefs, live) as StashpadSettings["folderEncPrefs"]) : prefs;
    // 0.620.1 (Q15-A): a folder with encrypted notes in it holds by itself.
    if (this.sealedFolders.size) value = addHeldFolders(value, this.sealedFolders.keys()) as StashpadSettings["folderEncPrefs"];
    this.heldPrefsMemo = { prefs, stamps, marks: this.homeMarks, sealed: this.sealedVersion, live, value };
    return this.heldPrefsMemo;
  }

  // ── 0.620.1 (Q15-A): folders that hold encrypted notes ──
  // Every `.stashsec` file the vault knows, and per folder how many sit
  // directly in it. Kept from the vault's own events (create / delete /
  // rename) plus a full recount at load and at layout-ready; a set of paths,
  // so a create event for a file the recount already saw counts once.

  private sealedPaths = new Set<string>();
  /** folder → number of `.stashsec` files directly in it (only folders with some). */
  private sealedFolders = new Map<string, number>();
  private sealedVersion = 0;

  private sealedParent(path: string): string {
    const i = path.lastIndexOf("/");
    return i < 0 ? "" : path.slice(0, i);
  }
  /** Add or remove one `.stashsec` path. Returns whether a folder started or
   *  stopped holding encrypted notes. */
  private noteSealedPath(path: string, present: boolean): boolean {
    if (!isSecureNotePath(path)) return false;
    if (present === this.sealedPaths.has(path)) return false;
    // 0.623.0: a deleted note in `<folder>/_trash/` counts for its secure
    // folder, not for `_trash` (which would otherwise become a secure folder
    // of its own, with no key). A folder whose only encrypted notes are in
    // its trash still holds.
    const folder = secureTrashOwner(path) ?? this.sealedParent(path);
    const n = this.sealedFolders.get(folder) ?? 0;
    if (present) { this.sealedPaths.add(path); this.sealedFolders.set(folder, n + 1); }
    else {
      this.sealedPaths.delete(path);
      if (n <= 1) this.sealedFolders.delete(folder); else this.sealedFolders.set(folder, n - 1);
    }
    const flipped = present ? n === 0 : n <= 1;
    if (flipped && folder) { this.sealedVersion++; this.heldPrefsMemo = null; }
    return flipped && !!folder;
  }
  private recountSealed(): void {
    const paths = new Set(this.app.vault.getFiles().filter((f) => f.extension === SECURE_NOTE_EXT).map((f) => f.path));
    const before = [...this.sealedFolders.keys()].sort().join("\n");
    this.sealedPaths = new Set();
    this.sealedFolders = new Map();
    for (const p of paths) this.noteSealedPath(p, true);
    this.sealedVersion++;
    this.heldPrefsMemo = null;
    if (before !== [...this.sealedFolders.keys()].sort().join("\n")) setSettings(this.settings, true);
  }
  /** Whether `folder`, or a folder inside it, holds encrypted notes. */
  hasSealedNotes(folder: string): boolean {
    const f = (folder ?? "").replace(/^\/+|\/+$/g, "").toLowerCase();
    if (!f) return false;
    for (const k of this.sealedFolders.keys()) {
      const kl = k.toLowerCase();
      if (kl === f || kl.startsWith(`${f}/`)) return true;
    }
    return false;
  }
  private registerSealedNoteTracking(): void {
    const changed = (): void => { setSettings(this.settings, true); };
    this.registerEvent(this.app.vault.on("create", (f) => {
      if (f instanceof TFile && this.noteSealedPath(f.path, true)) changed();
    }));
    this.registerEvent(this.app.vault.on("delete", (f) => {
      if (f instanceof TFile && this.noteSealedPath(f.path, false)) changed();
    }));
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => {
      if (!(f instanceof TFile)) return;
      const a = this.noteSealedPath(oldPath, false);
      const b = this.noteSealedPath(f.path, true);
      if (a || b) changed();
    }));
    this.recountSealed();
    this.app.workspace.onLayoutReady(() => this.recountSealed());
  }

  // ── 0.620.2: open secure folders (src/secure-session.ts) ──
  // One session per unlocked secure folder: its key copy, header index,
  // problems list and capped body cache. Views read from it (later 4b
  // commits); nothing here writes plain files.

  private secureSessions = new Map<string, SecureSession>();
  private secureNoteStoreInst: SecureNoteStore | null = null;
  private get secureNoteStore(): SecureNoteStore {
    return this.secureNoteStoreInst ??= new SecureNoteStore(this.app);
  }
  private secureSessionDeps(): SecureSessionDeps {
    const store = this.secureNoteStore;
    return {
      listNotes: (folder) => {
        const tf = this.app.vault.getAbstractFileByPath(folder);
        if (!(tf instanceof TFolder)) return [];
        return tf.children.filter((c): c is TFile => c instanceof TFile && c.extension === SECURE_NOTE_EXT).map((c) => c.path);
      },
      notePath: (folder, id) => store.notePath(folder, id),
      inspect: (p) => store.inspect(p),
      readHeader: (p, k) => store.readHeader(p, k),
      read: (p, k) => store.read(p, k),
      write: (folder, k, note) => store.write(folder, k, note),
      // 0.623.0: the edit autosave's timer (window's, not a pop-out's: a
      // pop-out's timers stop when it closes, and the save must still run).
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (h) => window.clearTimeout(h),
      // 0.623.0: deleted notes move, still sealed, into <folder>/_trash/.
      trashPath: (folder, id) => secureTrashPath(folder, id),
      move: (from, to) => store.move(from, to),
    };
  }

  /** The session for exactly this secure folder (opening or open), or null. */
  secureSessionFor(folder: string): SecureSession | null {
    const s = this.secureSessions.get((folder ?? "").replace(/^\/+|\/+$/g, ""));
    return s && !s.isLocked ? s : null;
  }

  /** Open `folder` (a secure folder whose own key file is the secure key on
   *  this device): unlock its key (from the keychain; with `prompt`, the
   *  password / recovery-key window if the keychain can't), then read every
   *  note's header. Resolves with the session, or null when it can't be
   *  opened (not secure here, no key, prompt cancelled). An open session is
   *  returned as is. */
  private secureOpening = new Map<string, Promise<SecureSession | null>>();
  async openSecureSession(folder: string, opts: { prompt: boolean; onProgress?: () => void }): Promise<SecureSession | null> {
    const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
    if (!f) return null;
    const existing = this.secureSessionFor(f);
    if (existing?.isOpen) return existing;
    // One open at a time per folder: a second caller waits for the first
    // instead of getting a half-read index (blind review). A quiet open that
    // failed may be retried with a prompt.
    const running = this.secureOpening.get(f);
    if (running) {
      const s = await running;
      if (s || !opts.prompt) return s;
    }
    const p = this.openSecureSessionNow(f, opts);
    this.secureOpening.set(f, p);
    try { return await p; } finally {
      if (this.secureOpening.get(f) === p) this.secureOpening.delete(f);
      this.refreshSecureTabs(f);                       // tabs waiting on "Opening…" move on
    }
  }
  private async openSecureSessionNow(f: string, opts: { prompt: boolean; onProgress?: () => void }): Promise<SecureSession | null> {
    const existing = this.secureSessionFor(f);
    if (existing?.isOpen) return existing;
    const at = this.secureFolderOf(f);
    if (!at || at.replace(/^\/+|\/+$/g, "").toLowerCase() !== f.toLowerCase()) return null;   // the marker's own folder only
    const enc = this.encryption;
    await enc.whenKeysReady();
    if (!enc.hasOwnFolderKey(f) || !enc.isSecureFolderKey(f)) return null;
    // 0.620.7: a quiet open (no prompt) checks this device's record first:
    // locked on purpose since last use, idle past the limit (time counted
    // across restarts), or a clock that moved back → the Locked screen.
    if (!opts.prompt) {
      const v = startVerdict(this.secureIdle[f], Date.now(), idleLimitMin(this.settings.secureIdleLockMin));
      if (v !== "open") {
        // Any key the encryption service already holds for it goes too.
        this.lockOwnFolderKey(f);
        this.setSecureLockedHere(f, true);
        return null;
      }
    }
    if (!enc.isFolderUnlocked(f)) {
      if (opts.prompt) {
        const dek = await this.ensureFolderUnlocked(f);
        if (dek) dek.fill(0);                          // a copy; the session takes its own below
        else return null;
      } else if (!(await enc.tryAutoUnlockFolder(f))) {
        return null;
      }
    }
    // Opened meanwhile (another path): use it. A leftover unfinished one is
    // locked (its key copy zeroed) before it's replaced.
    const raced = this.secureSessionFor(f);
    if (raced?.isOpen) return raced;
    if (raced) await raced.lock();
    const key = enc.getSecureKey(f);
    if (!key) return null;
    const session = new SecureSession(f, key, this.secureSessionDeps(), bodyCacheCap(Platform.isMobile));
    key.dek.fill(0);                                   // the session copied it
    this.secureSessions.set(f, session);
    await session.open(opts.onProgress);
    if (session.isLocked) return null;
    this.markSecureUsed(f, { opened: true });         // opening counts as use
    // 0.622.1: every window went to the background while it was opening (a
    // phone switched apps during "Unlocking"): the background lock skipped it
    // then, so it locks now (blind review).
    if (this.settings.secureLockOnBackground && this.secureAllWindowsHidden()) {
      this.lockSecureByPolicy(f, "background");
      return null;
    }
    return session;
  }

  /** Lock one secure folder: its session (waits for saves in flight, zeroes
   *  its key copy, drops everything in memory) and the encryption service's
   *  key for it. NOT plugin.lockFolder, which encrypts a lockable folder. */
  async lockSecureFolder(folder: string): Promise<void> {
    const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
    const s = this.secureSessions.get(f);
    this.secureSessions.delete(f);
    // The service's key first, synchronously (the session keeps its own copy
    // for saves in flight): a rename handler that runs after this one moves
    // the key to the new path (blind review). Only the folder's OWN key: on a
    // folder without one, lockFolder would lock a keyed parent's.
    this.lockOwnFolderKey(f);
    if (s) {
      await s.lock();
      // 0.623.0: the lock saved an edit in progress as a new note (its note had
      // changed elsewhere, or was deleted). Folder name only: notices are kept.
      if (s.rescuedEdit) {
        const name = f.split("/").pop() || f;
        notify(`“${name}” locked. Your edit was saved as a new note, because the note had been ${s.rescuedEdit === "gone" ? "deleted" : "changed somewhere else"}.`);
      }
    }
    this.refreshSecureTabs(f);
  }
  private lockOwnFolderKey(f: string): void {
    const enc = this.encryption;
    if (f && enc?.hasOwnFolderKey?.(f)) enc.lockFolder(f);
  }

  /** Lock every open secure folder. */
  async lockAllSecureFolders(): Promise<void> {
    for (const f of [...this.secureSessions.keys()]) await this.lockSecureFolder(f);
  }

  // ── 0.620.7: the idle lock and the background lock (src/secure-idle.ts) ──
  // Per secure folder, in THIS device's local storage only (never synced):
  // when its tab was last used and when it was last locked on purpose.

  private static readonly SECURE_IDLE_KEY = "stashpad-secure-idle";
  /** Written at most this often while a folder is in use. */
  private static readonly SECURE_IDLE_PERSIST_MS = 30_000;
  private secureIdle: IdleRecords = {};
  private secureIdleDirty = false;
  private secureIdlePersistedAt = 0;

  private persistSecureIdle(): void {
    this.secureIdleDirty = false;
    this.secureIdlePersistedAt = Date.now();
    try { this.app.saveLocalStorage(StashpadPlugin.SECURE_IDLE_KEY, this.secureIdle); } catch { /* best-effort: it holds for this run */ }
  }

  /** The folder's tab was used (a key, click, scroll, typing) or it opened.
   *  0.622.1: a use first checks the time since the LAST use: past the idle
   *  limit, or with the clock moved back, the folder locks instead and this
   *  returns false (blind review: a Mac waking from sleep with the window
   *  still showing fires no visibility event, so the first click before the
   *  30 s check reset the clock and the folder stayed open). */
  markSecureUsed(folder: string, opts: { opened?: boolean } = {}): boolean {
    const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
    if (!f) return true;
    const now = Date.now();
    if (!opts.opened && this.secureSessions.get(f)?.isOpen) {
      const v = idleVerdict(this.secureIdle[f]?.lastUsedAt, now, idleLimitMin(this.settings.secureIdleLockMin));
      if (v !== "keep") { this.lockSecureByPolicy(f, v); return false; }
    }
    this.secureIdle[f] = { ...this.secureIdle[f], lastUsedAt: now };
    this.secureIdleDirty = true;
    if (opts.opened || now - this.secureIdlePersistedAt >= StashpadPlugin.SECURE_IDLE_PERSIST_MS) this.persistSecureIdle();
    return true;
  }

  private recordSecureLocked(f: string): void {
    if (!f) return;
    this.secureIdle[f] = { ...this.secureIdle[f], lockedAt: Date.now() };
    this.persistSecureIdle();
  }

  /** Lock by policy (idle, clock, background): as if the person pressed Lock. */
  private lockSecureByPolicy(f: string, why: "idle" | "clock-back" | "background"): void {
    this.setSecureLockedHere(f, true);
    void this.lockSecureFolder(f);
    const name = f.split("/").pop() || f;
    if (why === "idle") notify(`“${name}” locked after ${idleLimitMin(this.settings.secureIdleLockMin)} min without use.`);
    else if (why === "clock-back") notify(`“${name}” locked because this device's clock moved back.`);
  }

  /** Every 30 s, and on coming back from the background: lock each open
   *  secure folder that has been idle past the limit (this also catches a
   *  computer waking from sleep), or whose clock moved back. */
  checkSecureIdle(): void {
    this.lockIdleSecureNow();
    if (this.secureIdleDirty) this.persistSecureIdle();
  }

  /** Lock each open secure folder idle past the limit (or whose clock moved
   *  back). Returns the folders it locked. Writes nothing itself. */
  private lockIdleSecureNow(): Set<string> {
    const locked = new Set<string>();
    if (!this.secureSessions.size) return locked;
    const now = Date.now();
    const limit = idleLimitMin(this.settings.secureIdleLockMin);
    for (const [f, s] of [...this.secureSessions]) {
      if (!s.isOpen) continue;
      const v = idleVerdict(this.secureIdle[f]?.lastUsedAt, now, limit);
      if (v !== "keep") { this.lockSecureByPolicy(f, v); locked.add(f); }
    }
    return locked;
  }

  private registerSecureIdleLock(): void {
    try { this.secureIdle = cleanIdleRecords(this.app.loadLocalStorage(StashpadPlugin.SECURE_IDLE_KEY)); }
    catch { this.secureIdle = {}; }
    this.registerInterval(window.setInterval(() => this.checkSecureIdle(), 30_000));
    // "Background" = EVERY Obsidian window hidden: the main one and each
    // pop-out (blind review: watching the main window alone locked a folder
    // in use in a pop-out when the main window was minimized).
    const onVisibility = (): void => {
      if (this.secureAllWindowsHidden()) {
        if (this.secureIdleDirty) this.persistSecureIdle();
        if (this.settings.secureLockOnBackground) {
          for (const [f, s] of [...this.secureSessions]) if (s.isOpen) this.lockSecureByPolicy(f, "background");
        }
      } else {
        this.checkSecureIdle();
      }
    };
    // 0.622.1 (third blind review): ANY key or press, anywhere in Obsidian,
    // checks the idle time first. Obsidian's own hotkeys run before any
    // Stashpad key handler, so after a sleep Cmd+P could open the palette and
    // split or clone the open folder's tab before the next 30 s check. This
    // locks idle folders at the first input instead; an input aimed at a
    // secure screen is then dropped (it was meant for what just locked).
    const early = (e: Event): void => {
      if (!this.secureSessions.size) return;
      // The secure folder the input is aimed at (its tab's open list carries
      // it), found BEFORE locking: the lock redraws that tab at once,
      // detaching the element (a focused link) from it.
      const t = e.target as HTMLElement | null;
      const aimed = t?.closest?.(".stashpad-view")?.querySelector<HTMLElement>(".stashpad-secure-view")?.dataset.secureFolder ?? null;
      const locked = this.lockIdleSecureNow();
      // Dropped only when it was meant for a folder THIS input just locked
      // (fourth review: a key typed into folder A was lost because idle
      // folder B locked). stopImmediatePropagation: Stashpad's own window key
      // handler (registered later on the same window) mustn't act on it.
      if (aimed !== null && locked.has(aimed)) { e.preventDefault(); e.stopImmediatePropagation(); }
    };
    // Listeners per window, removed when the window closes (a closed pop-out
    // must not be kept in memory until the plugin unloads).
    const unwatch = new Map<Document, () => void>();
    const watch = (d: Document): void => {
      if (this.secureWatchedDocs.has(d)) return;
      this.secureWatchedDocs.add(d);
      const w = d.defaultView;
      d.addEventListener("visibilitychange", onVisibility);
      w?.addEventListener("keydown", early, { capture: true });
      w?.addEventListener("pointerdown", early, { capture: true });
      unwatch.set(d, () => {
        d.removeEventListener("visibilitychange", onVisibility);
        w?.removeEventListener("keydown", early, { capture: true });
        w?.removeEventListener("pointerdown", early, { capture: true });
      });
    };
    const forget = (d: Document): void => {
      unwatch.get(d)?.();
      unwatch.delete(d);
      this.secureWatchedDocs.delete(d);
    };
    this.register(() => { for (const d of [...unwatch.keys()]) forget(d); });
    watch(window.document);
    // 0.622.1: pop-outs already open when this runs (a plugin reload after a
    // deploy; possibly at start) never fire window-open, so they're picked up
    // from the leaves they hold, now and once the layout is ready (blind
    // review: the main window alone looked "every window" and locked a folder
    // in use in a pop-out).
    const sweep = (): void => {
      this.app.workspace.iterateAllLeaves((l) => { const d = l.view?.containerEl?.ownerDocument; if (d) watch(d); });
    };
    sweep();
    this.app.workspace.onLayoutReady(sweep);
    this.registerEvent(this.app.workspace.on("window-open", (_w, win) => watch(win.document)));
    // Closing the last visible window (a pop-out, with the main one
    // minimized) fires no visibility change: check here too.
    this.registerEvent(this.app.workspace.on("window-close", (_w, win) => { forget(win.document); onVisibility(); }));
  }
  /** The documents of every open Obsidian window (main + pop-outs). */
  private readonly secureWatchedDocs = new Set<Document>();
  /** Every Obsidian window is hidden (minimized, behind, or the app is in
   *  the background on a phone). */
  private secureAllWindowsHidden(): boolean {
    for (const d of this.secureWatchedDocs) {
      // A closed pop-out's document no longer has a window: not counted.
      if (!d.defaultView || d.defaultView.closed) { this.secureWatchedDocs.delete(d); continue; }
      if (d.visibilityState !== "hidden") return false;
    }
    return true;
  }

  /** Vault changes to `.stashsec` files reach the session of their folder; a
   *  renamed or deleted folder with a session is locked (its paths moved). */
  private registerSecureSessionEvents(): void {
    const route = (kind: "create" | "modify" | "delete" | "rename", path: string, oldPath?: string): void => {
      // Each session the event touches, once (a note moved between two open
      // secure folders leaves one and arrives in the other).
      const seen = new Set<SecureSession>();
      for (const p of [path, oldPath]) {
        if (!p || !isSecureNotePath(p)) continue;
        const s = this.secureSessions.get(this.sealedParent(p));
        if (!s || s.isLocked || seen.has(s)) continue;
        seen.add(s);
        void s.fileEvent(kind, path, oldPath);
      }
    };
    const lockUnder = (old: string, to?: string): void => {
      const o = old.replace(/^\/+|\/+$/g, "");
      const n = (to ?? "").replace(/^\/+|\/+$/g, "");
      // 0.620.4: a lock the person set follows the folder to its new name
      // (blind review: the tab followed the rename and opened it quietly).
      if (n) {
        for (const f of [...this.secureLockedHere]) {
          if (f !== o && !f.startsWith(`${o}/`)) continue;
          this.secureLockedHere.delete(f);
          this.secureLockedHere.add(n + f.slice(o.length));
        }
        // 0.620.7: and so does this device's idle record, so a restart after
        // the rename still sees the lock / the time since last use (blind review).
        let movedRec = false;
        for (const f of Object.keys(this.secureIdle)) {
          if (f !== o && !f.startsWith(`${o}/`)) continue;
          this.secureIdle[n + f.slice(o.length)] = this.secureIdle[f];
          delete this.secureIdle[f];
          movedRec = true;
        }
        if (movedRec) this.persistSecureIdle();
      } else {
        // Deleted: its record goes too. The lock set here stays for this run
        // (0.622.1, second blind review): a deleted folder that comes BACK
        // (put back from the system trash, a sync restore) must not open
        // quietly; a new folder with the same name starting out Locked is the
        // safe side of that trade.
        let gone = false;
        for (const f of Object.keys(this.secureIdle)) {
          if (f === o || f.startsWith(`${o}/`)) { delete this.secureIdle[f]; gone = true; }
        }
        if (gone) this.persistSecureIdle();
      }
      for (const f of [...this.secureSessions.keys()]) {
        if (f !== o && !f.startsWith(`${o}/`)) continue;
        void this.lockSecureFolder(f);
        if (!n) continue;
        // The key may already have moved to the new name (renameFolderPath ran
        // first), or move there after this handler: lock it there now and
        // once more after the other handlers.
        const moved = n + f.slice(o.length);
        this.lockOwnFolderKey(moved);
        window.setTimeout(() => this.lockOwnFolderKey(moved), 0);
      }
    };
    this.registerEvent(this.app.vault.on("create", (file) => { if (file instanceof TFile) route("create", file.path); }));
    this.registerEvent(this.app.vault.on("modify", (file) => { if (file instanceof TFile) route("modify", file.path); }));
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (file instanceof TFile) route("delete", file.path);
      else if (file instanceof TFolder) lockUnder(file.path);
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (file instanceof TFile) route("rename", file.path, oldPath);
      else if (file instanceof TFolder) lockUnder(oldPath, file.path);
    }));
  }

  /** A remembered mark is never released by a removal while THIS device has
   *  that very key file in the folder (a removal pressed on a device without
   *  the key must not release the device that can open the folder), nor
   *  before the key-file index is complete (it can't tell yet). */
  private keepHomeMark = (folder: string, keyId: string): boolean => {
    const enc = this.encryption;
    if (!enc) return true;
    if (!enc.keysIndexed?.()) return true;
    return enc.ownKeyFileId?.(folder) === keyId;
  };
  /** The key-file index finished. Every synced marker whose key file this
   *  device holds is remembered too, so a removal pressed on a device without
   *  the key can't release this one even before its Home note carries the mark
   *  (a folder made before 0.620 that hasn't been opened since). Then marks
   *  kept only because the index wasn't complete are judged again. */
  private onKeysIndexedForHold(): void {
    let next = this.homeMarks;
    for (const [folder, p] of Object.entries(this.settings.folderEncPrefs ?? {})) {
      const f = folder.replace(/^\/+|\/+$/g, "");
      const k = cleanKeyId(p?.secure?.keyId);
      if (!f || !k || next[f] === k || this.encryption?.ownKeyFileId?.(f) !== k) continue;
      if (next === this.homeMarks) next = { ...this.homeMarks };
      next[f] = k;
    }
    if (next !== this.homeMarks) this.setHomeMarks(next);
    // 0.620.4: also whenever any secure folder exists: a tab on one showed the
    // hold panel while it couldn't yet tell the key file was here, and now
    // opens the folder instead.
    if (!Object.keys(this.homeMarks).length && !this.secureMarkerFolders().length) return;
    this.heldPrefsMemo = null;
    this.heldMarkerPrefs();
    setSettings(this.settings, true);
  }

  /** 0.620.4: secure folders the person locked this run (Lock button,
   *  command, idle). Their tabs show the Locked screen until Unlock, instead
   *  of the quiet keychain open (Q3-B: quiet only on the first open after
   *  start). Commit 8 keeps this across restarts. Change it through
   *  setSecureLockedHere so every tab on the folder redraws. */
  readonly secureLockedHere = new Set<string>();
  setSecureLockedHere(folder: string, locked: boolean): void {
    const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
    // 0.620.7: a lock on purpose (button, command, idle, background) is
    // remembered on this device, so the next start shows Locked too.
    if (locked) this.recordSecureLocked(f);
    const had = this.secureLockedHere.has(f);
    if (locked) this.secureLockedHere.add(f); else this.secureLockedHere.delete(f);
    if (had !== locked) this.refreshSecureTabs(f);
  }

  /** Redraw every loaded Stashpad tab showing `folder` (a secure folder opened,
   *  locked or unlocked in one tab: the others follow; blind review). */
  refreshSecureTabs(folder: string): void {
    const fl = (folder ?? "").replace(/^\/+|\/+$/g, "").toLowerCase();
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      const v = leaf.view as unknown as { noteFolder?: string; render?: () => void };
      if (typeof v?.render !== "function") continue;      // a deferred tab draws when shown
      if ((v.noteFolder ?? "").replace(/^\/+|\/+$/g, "").toLowerCase() !== fl) continue;
      try { v.render(); } catch (e) { console.warn("[Stashpad] secure tab redraw failed", e); }
    }
  }
  private scheduleHomeMarksPrune(): void {
    if (this.homeMarksPruneTimer !== null) return;
    this.homeMarksPruneTimer = window.setTimeout(() => {
      this.homeMarksPruneTimer = null;
      const p = pruneRemembered(this.homeMarks, this.settings.secureMarkerStamps, Date.now(), this.keepHomeMark);
      if (p.changed) this.setHomeMarks(p.marks);
      // A folder may have come off the hold without a repaint.
      setSettings(this.settings, true);
    }, 5000);
  }

  /** The key id `folder` is marked secure with (synced marker first, else its
   *  remembered Home mark), or null. */
  secureMarkerKeyId(folder: string): string | null {
    return markerKeyIdOf(folder, this.settings.folderEncPrefs, this.heldMarkerState().live);
  }

  /** A Home note marked `keyId` was seen in `folder`: remember it here. */
  private rememberHomeMark(folder: string, keyId: string): void {
    const f = folder.replace(/^\/+|\/+$/g, "");
    const cur = this.homeMarks[f];
    if (!f || cur === keyId) return;
    // The Home now names another key, but this device holds the folder's key
    // file for the remembered one: the key file is the proof, so keep it. The
    // Home is NOT rewritten: another device may hold that other key (a folder
    // re-made there), and two devices rewriting it would never stop.
    if (cur && this.encryption?.ownKeyFileId?.(f) === cur) return;
    const next = { ...this.homeMarks, [f]: keyId };
    // A removal of this key already synced here: nothing to remember.
    if (pruneRemembered(next, this.settings.secureMarkerStamps, Date.now(), this.keepHomeMark).marks[f] !== keyId) return;
    this.setHomeMarks(next);
  }

  /** "Not a secure folder?" removed a Home mark here: folder (lower case) →
   *  the key id removed. Until the metadata cache shows that Home without the
   *  mark, a cached copy that still has it is stale and must not bring the
   *  hold straight back. */
  private homeMarkForgotten = new Map<string, string>();

  /** A Home note's frontmatter, parsed (metadata cache) or read from disk. */
  private noteHomeFrontmatter(file: TFile, fm: unknown): void {
    const folder = file.parent?.path ?? "";
    if (!folder || folder === "/") return;
    const k = homeMarkOf(fm);
    const fl = folder.toLowerCase();
    if (k && this.homeMarkForgotten.get(fl) === k) return;   // stale cache after a forget
    if (!k && (fm as { id?: unknown } | null)?.id === ROOT_ID) this.homeMarkForgotten.delete(fl);
    if (k) { this.rememberHomeMark(folder, k); return; }
    // A Home in a held folder that lost its mark (edited in Obsidian, or a
    // sync from a device that doesn't write it): put it back, where allowed.
    if ((fm as { id?: unknown } | null)?.id === ROOT_ID && this.secureFolderOf(folder)) {
      this.homeRepairDone.delete(folder);
      if (this.app.workspace.layoutReady) void this.repairSecureHome(folder);
    }
  }

  /** Every Home note the metadata cache has parsed: remember their marks. */
  private learnHomeMarksFromCache(): void {
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      if (fm && fm.id === ROOT_ID && fm[HOME_SECURE_KEY] !== undefined) this.noteHomeFrontmatter(f, fm);
    }
  }

  /** The Home notes directly in `folder` (by the metadata cache), plus files
   *  that may be one but aren't parsed yet. */
  private homeCandidates(folder: string): { parsed: TFile[]; unparsed: TFile[] } {
    const parsed: TFile[] = [], unparsed: TFile[] = [];
    const tf = this.app.vault.getAbstractFileByPath(folder);
    if (!(tf instanceof TFolder)) return { parsed, unparsed };
    for (const c of tf.children) {
      if (!(c instanceof TFile) || c.extension !== "md") continue;
      const cache = this.app.metadataCache.getFileCache(c);
      if (cache) { if (cache.frontmatter?.id === ROOT_ID) parsed.push(c); }
      else if (/^home\b.*\.md$/i.test(c.name) && c.stat.size <= 64 * 1024) unparsed.push(c);
    }
    return { parsed, unparsed };
  }

  /** Before a tab opens `folder`, when nothing marks it secure yet: a Home
   *  note that synced in but isn't parsed yet may carry the mark, and the tab
   *  would otherwise treat the folder as a normal Stashpad. Reads only such
   *  unparsed Home files (small), once per folder per run. */
  async learnHomeMarkFromDisk(folder: string): Promise<void> {
    const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
    if (!f || this.secureFolderOf(f) || this.homeDiskChecked.has(f)) return;
    this.homeDiskChecked.add(f);
    const { parsed, unparsed } = this.homeCandidates(f);
    for (const file of parsed) this.noteHomeFrontmatter(file, this.app.metadataCache.getFileCache(file)?.frontmatter);
    let paths = unparsed.map((p) => p.path);
    // Not in the vault index at all yet (the folder itself just synced in):
    // its Home-named Markdown files on disk (a renamed folder's Home keeps its
    // old name, so not only the canonical one).
    if (!parsed.length && !paths.length && !(this.app.vault.getAbstractFileByPath(f) instanceof TFolder)) {
      try {
        if (await this.app.vault.adapter.exists(f)) {
          const listing = await this.app.vault.adapter.list(f);
          paths = listing.files.filter((p) => /^home\b.*\.md$/i.test(p.split("/").pop() ?? ""));
        }
      } catch { /* not there */ }
    }
    for (const p of paths) {
      let text: string;
      try { text = await this.app.vault.adapter.read(p); } catch { continue; }
      const k = homeMarkFromText(text.slice(0, 64 * 1024));
      if (k) this.rememberHomeMark(f, k);
    }
  }

  /** 0.620.0 (Q14-A): put the secure mark back into a secure folder's Home
   *  note when it's missing or names another key, and the explainer line in
   *  when the body is Stashpad's own (Q11-A: the person's own text is kept,
   *  with a one-time warning that the Home note isn't encrypted). A missing
   *  Home note is written again. Only on a device whose own key file in the
   *  folder IS the secure key, so a stale remembered mark can't spread to a
   *  normal folder. Once per folder per run, unless the Home changes. */
  async repairSecureHome(folder: string): Promise<void> {
    const f = (folder ?? "").replace(/^\/+|\/+$/g, "");
    if (!f || this.homeRepairDone.has(f) || this.homeRepairInFlight.has(f)) return;
    const at = this.secureFolderOf(f);
    if (!at || at.replace(/^\/+|\/+$/g, "").toLowerCase() !== f.toLowerCase()) return;   // the marker's own folder only
    const enc = this.encryption;
    if (!enc?.hasOwnFolderKey?.(f) || !enc?.isSecureFolderKey?.(f)) return;
    const keyId = this.secureMarkerKeyId(f);
    if (!keyId) return;
    this.homeRepairInFlight.add(f);
    try {
      const { parsed, unparsed } = this.homeCandidates(f);
      if (unparsed.length) return;                      // can't tell yet; the next open or "changed" retries
      if (parsed.length > 1) { this.homeRepairDone.add(f); return; }   // two Homes: not ours to pick
      let home: TFile | null = parsed[0] ?? null;
      if (!home) {
        // No Home note at all. Write one only when nothing is at its name on
        // disk either (an unindexed file there would become a duplicate).
        if (!(this.app.metadataCache as unknown as { initialized?: boolean }).initialized) return;
        const p = `${f}/${buildHomeFilename(f)}`;
        if (await this.app.vault.adapter.exists(p)) return;
        await this.app.vault.create(p, secureHomeText(keyId, new Date().toISOString()));
        this.homeRepairDone.add(f);
        return;
      }
      // Only a MISSING (or malformed) mark is filled in. One naming another key
      // is left: another device may hold that key, and rewriting it would make
      // two devices overwrite each other for ever (second blind review).
      if (homeMarkOf(this.app.metadataCache.getFileCache(home)?.frontmatter) === null) {
        await this.app.fileManager.processFrontMatter(home, (fm: Record<string, unknown>) => {
          if (cleanKeyId(fm[HOME_SECURE_KEY]) === null) fm[HOME_SECURE_KEY] = keyId;
        });
      }
      home = this.app.vault.getAbstractFileByPath(home.path) as TFile | null;
      if (home) {
        const text = await this.app.vault.read(home);
        const body = splitHomeFrontmatter(text)?.body ?? null;
        if (body !== null && homeBodyIsDefault(body)) {
          if (body.trim() !== SECURE_HOME_EXPLAINER) {
            await this.app.vault.process(home, (t) => {
              const b = splitHomeFrontmatter(t)?.body;
              return b !== undefined && homeBodyIsDefault(b) ? (replaceHomeBody(t, SECURE_HOME_EXPLAINER) ?? t) : t;
            });
          }
        } else if (body !== null) {
          this.warnHomeTextNotEncrypted(f);
        }
      }
      this.homeRepairDone.add(f);
    } catch (e) {
      console.warn("[Stashpad] couldn't repair a secure folder's Home note", e);
    } finally {
      this.homeRepairInFlight.delete(f);
    }
  }

  /** Q11-A: once per folder per device. */
  private warnHomeTextNotEncrypted(folder: string): void {
    const key = "stashpad-secure-home-text-warned";
    let warned: string[] = [];
    try { const raw = this.app.loadLocalStorage(key) as unknown; if (Array.isArray(raw)) warned = raw.filter((x): x is string => typeof x === "string"); } catch { /* none */ }
    if (warned.includes(folder)) return;
    try { this.app.saveLocalStorage(key, [...warned, folder]); } catch { /* best-effort */ }
    const name = folder.split("/").pop() || folder;
    this.notifications.show({
      message: `The Home note of the secure folder **${name}** has text of its own. Only the notes in a secure folder are encrypted: anyone who can open the vault can read its Home note.`,
      kind: "warning", category: "system", folder, duration: 0,
    });
  }

  /** "Not a secure folder?" and the other ways a marker is dropped: the
   *  remembered Home mark goes too, and with `editHome` any mark in the Home
   *  note itself (whatever key it names), so the next look at the Home doesn't
   *  bring the hold straight back. Resolves once the metadata cache shows the
   *  Home without it (or after 3 s), so a caller that bootstraps the folder
   *  next doesn't read the stale cached mark. (A device that HAS the folder's
   *  key never gets here: forgetSecureMarker refuses there, and it keeps its
   *  remembered mark through a removal made elsewhere: keepHomeMark.) */
  private async dropHomeMark(folder: string, editHome: boolean): Promise<void> {
    const f = folder.replace(/^\/+|\/+$/g, "");
    const d = dropRemembered(this.homeMarks, f);
    if (d.changed) this.setHomeMarks(d.marks);
    this.homeRepairDone.delete(f);
    if (!editHome) return;
    for (const home of this.homeCandidates(f).parsed) {
      const k = this.app.metadataCache.getFileCache(home)?.frontmatter?.[HOME_SECURE_KEY] as unknown;
      if (k === undefined) continue;
      if (typeof k === "string") this.homeMarkForgotten.set(f.toLowerCase(), k.trim());
      const parsed = new Promise<void>((resolve) => {
        const ref = this.app.metadataCache.on("changed", (file) => {
          if (file.path !== home.path) return;
          this.app.metadataCache.offref(ref);
          window.clearTimeout(timer);
          resolve();
        });
        const timer = window.setTimeout(() => { this.app.metadataCache.offref(ref); resolve(); }, 3000);
      });
      try {
        await this.app.fileManager.processFrontMatter(home, (fm: Record<string, unknown>) => { delete fm[HOME_SECURE_KEY]; });
        await parsed;
      } catch (e) {
        // The mark is still in the Home: don't keep ignoring it.
        this.homeMarkForgotten.delete(f.toLowerCase());
        console.warn("[Stashpad] couldn't remove the secure mark from a Home note", e);
      }
    }
  }

  /** 0.522.0: the same check, plus a look at the disk before saying no. Used
   *  where a view is about to open (and would write a Home): a tab restored at
   *  startup can reach here before the cache has parsed its folder's notes, and
   *  a Stashpad that already exists must never be shown as blocked. The disk
   *  read only runs on a would-be block, so the normal path costs nothing. */
  async checkNewStashpadFolderOnDisk(path: string): Promise<NestVerdict> {
    let v = this.checkNewStashpadFolder(path);
    const p = normalizeNestPath(path);
    if (v.ok && v.why === "free") {
      // The "contains" half of nestGuard's unparsed-Home check. Only here (one
      // path per view open), not per picker row, because it walks subfolders.
      const inner = this.unparsedHomeBelow(p);
      if (inner) v = { ok: false, why: "contains", path: p, stashpad: inner, count: 1 };
    }
    if (v.ok) return v;
    // Typed paths reach here (the switcher's create row) and the adapter joins
    // against the vault root, so never list or read a "."/".." path: it could
    // look outside the vault. Keep the refusal instead.
    if (p.split("/").some((s) => s === "." || s === "..")) return v;
    const adapter = this.app.vault.adapter;
    let files: string[] = [];
    try { files = (await adapter.list(p)).files; } catch { return v; }
    let reads = 0;
    for (const fp of files) {
      if (!fp.toLowerCase().endsWith(".md")) continue;
      // A parsed file was already judged by the scan; only read unparsed ones.
      const f = this.app.vault.getAbstractFileByPath(fp);
      if (f instanceof TFile && this.app.metadataCache.getFileCache(f)) continue;
      if (++reads > 200) break; // bounded: a cold folder, not a vault scan
      try {
        if (headClaimsFolder((await adapter.read(fp)).slice(0, 1024))) return { ok: true, why: "already" };
      } catch { /* unreadable: keep the cache's answer */ }
    }
    return v;
  }

  /** 0.522.0: tell the user why a folder can't be a Stashpad, with a way to the
   *  Stashpad that's in the way. `modal` for flows the user is actively driving
   *  (switcher, settings), a notification everywhere else. */
  explainNestBlock(v: NewStashpadVerdict, opts: { modal?: boolean } = {}): void {
    if (v.ok) return;
    const msg = nestBlockMessage(v);
    // 0.525.0: a reserved-folder refusal has no Stashpad to offer instead.
    if (v.why === "reserved") {
      this.notifications.show({ message: `${msg} Pick another folder.`, kind: "warning", category: "system" });
      return;
    }
    const name = v.stashpad.split("/").pop() || v.stashpad;
    const open = (): void => { void this.openFolderInStashpad(v.stashpad); };
    if (opts.modal) {
      new ConfirmModal(this.app, "Can't make this a Stashpad", `${msg}\nOpen the existing Stashpad instead?`, `Open "${name}"`,
        (ok: boolean) => { if (ok) open(); }).open();
      return;
    }
    this.notifications.show({ message: msg, kind: "warning", category: "system", folder: v.stashpad, open: { folder: v.stashpad, button: `Open "${name}"` } });
  }

  /** Folder paths whose delete WE initiated (panel delete with undo). The vault
   *  "delete" listener skips these so it doesn't double-notify. Cleared after a
   *  short window. */
  private suppressedFolderDeletes = new Set<string>();

  /** Detach any open Stashpad tab on `cleaned` (or nested under it). Returns the
   *  count closed. Reads deferred leaves' persisted folder too. */
  closeStashpadTabsFor(cleaned: string): number {
    let closed = 0;
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      let f = ((leaf.view as any)?.noteFolder ?? "") as string;
      if (!f) {
        const st = ((leaf.getViewState?.() as any)?.state ?? {}) as { folderOverride?: string | null };
        f = (st.folderOverride ?? "") || this.settings.folder || "Stashpad";
      }
      f = (f || "").replace(/\/+$/, "");
      if (f === cleaned || f.startsWith(cleaned + "/")) { leaf.detach(); closed++; }
    }
    return closed;
  }

  /** 0.149.2: re-point every open Stashpad tab (live AND deferred) off a folder
   *  that was just renamed `oldPath` → `newPath` (or nested under it), by updating
   *  its persisted `folderOverride`. Without this the view keeps the stale
   *  `noteFolder`, and its next write recreates the old-named folder (see the
   *  rename listener that calls this). `setViewState` re-hydrates a live view onto
   *  the new folder and rewrites a deferred leaf's persisted state so it loads
   *  correctly next session. */
  private retargetStashpadViewsForFolderRename(oldPath: string, newPath: string): void {
    const from = (oldPath || "").replace(/\/+$/, "");
    const to = (newPath || "").replace(/\/+$/, "");
    if (!from || from === to) return;
    const remap = (p: string | null | undefined): string | null => {
      const c = (p ?? "").replace(/\/+$/, "");
      if (c === from) return to;
      if (c.startsWith(from + "/")) return to + c.slice(from.length);
      return null;
    };
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      const vs = leaf.getViewState();
      const st = (vs.state ?? {}) as { folderOverride?: string | null };
      // Live views carry the resolved folder on `noteFolder` (may be the default,
      // with folderOverride null); deferred leaves only have the persisted override.
      const liveFolder = !(leaf as any).isDeferred ? ((leaf.view as any)?.noteFolder as string | undefined) : undefined;
      const target = remap(liveFolder ?? st.folderOverride);
      if (!target) continue;
      void leaf.setViewState({ ...vs, state: { ...(vs.state ?? {}), folderOverride: target } });
    }
  }

  /** Drop a folder (and anything nested under it) from the folder-panel
   *  placement lists. Persists only if something changed. */
  /** 0.140.3 (review): when a folder is RENAMED, carry every path-keyed setting
   *  (placement, archive, per-folder encryption/view prefs) from the old path to
   *  the new — for the folder AND its descendants — else pins/hides/archive
   *  semantics silently orphan. Mirrors prunePlacementFor but rewrites. */
  async remapFolderPathInSettings(oldPath: string, newPath: string): Promise<void> {
    const from = oldPath.replace(/\/+$/, ""), to = newPath.replace(/\/+$/, "");
    if (!from || !to || from === to) return;
    const s = this.settings;
    const remapOne = (p: string): string =>
      p === from ? to : (p.startsWith(from + "/") ? to + p.slice(from.length) : p);
    const remapArr = (arr: string[] | undefined): string[] | undefined =>
      arr ? arr.map(remapOne) : arr;
    const remapRec = <T,>(rec: Record<string, T> | undefined): Record<string, T> | undefined => {
      if (!rec) return rec;
      const out: Record<string, T> = {};
      for (const [k, v] of Object.entries(rec)) out[remapOne(k)] = v;
      return out;
    };
    // Snapshot the path-keyed fields so we only persist when something actually
    // moved — this method now runs twice per rename (folder-panel call + the vault
    // rename listener), and an idempotent second pass must not spawn a redundant
    // saveData (which bumps settingsRev + can fire a spurious collision notice).
    const fields = (): string => JSON.stringify([s.folderPanelPinned, s.folderPanelDownranked, s.folderPanelHidden, s.archiveFolders, s.searchIncludedFolders, s.searchExcludedFolders, s.defaultArchiveFolder, s.folder, s.folderEncPrefs, s.viewModes, s.encryptionFilter, s.hideCompletedNotes, s.hideChildlessNotes, s.attachmentsOnlyNotes, s.includeAttachmentsInEverything, s.folderIcons, s.noteTemplates, s.colorAliases, s.obscureFolders,
      s.lastUsedFolder, s.recentFolders, s.pinnedNotes, s.lockedSubtrees, s.reEncryptWatch,
      s.watchedFolders, s.mutedFolders, s.draftsSurfacedFolders, s.folderPanelPinnedAt, s.folderPanelGroupItemOrder]);
    const snap = fields();
    s.folderPanelPinned = remapArr(s.folderPanelPinned) ?? s.folderPanelPinned;
    s.folderPanelDownranked = remapArr(s.folderPanelDownranked) ?? s.folderPanelDownranked;
    s.folderPanelHidden = remapArr(s.folderPanelHidden) ?? s.folderPanelHidden;
    s.archiveFolders = remapArr(s.archiveFolders) ?? s.archiveFolders;
    s.searchIncludedFolders = remapArr(s.searchIncludedFolders) ?? s.searchIncludedFolders;
    s.searchExcludedFolders = remapArr(s.searchExcludedFolders) ?? s.searchExcludedFolders;
    if (s.defaultArchiveFolder) s.defaultArchiveFolder = remapOne(s.defaultArchiveFolder);
    if ((s.folder || "").replace(/\/+$/, "") === from || (s.folder || "").startsWith(from + "/")) s.folder = remapOne((s.folder || "").replace(/\/+$/, ""));
    s.folderEncPrefs = remapRec(s.folderEncPrefs) ?? s.folderEncPrefs;
    s.viewModes = remapRec(s.viewModes) ?? s.viewModes;
    if (s.encryptionFilter) s.encryptionFilter = remapRec(s.encryptionFilter);
    // 0.541.0: the per-folder view toggles, icons, templates, colour names and
    // obscure flags are keyed by folder path too — a renamed folder lost them.
    s.hideCompletedNotes = remapRec(s.hideCompletedNotes) ?? s.hideCompletedNotes;
    s.hideChildlessNotes = remapRec(s.hideChildlessNotes) ?? s.hideChildlessNotes;
    s.attachmentsOnlyNotes = remapRec(s.attachmentsOnlyNotes) ?? s.attachmentsOnlyNotes;
    s.includeAttachmentsInEverything = remapRec(s.includeAttachmentsInEverything) ?? s.includeAttachmentsInEverything;
    s.folderIcons = remapRec(s.folderIcons) ?? s.folderIcons;
    s.noteTemplates = remapRec(s.noteTemplates) ?? s.noteTemplates;
    s.colorAliases = remapRec(s.colorAliases) ?? s.colorAliases;
    s.obscureFolders = remapRec(s.obscureFolders) ?? s.obscureFolders;
    // 0.599.0: the remaining folder-keyed records, found while adding Move
    // folder. Locked (encrypted) notes and the re-encrypt reminders lost track
    // of their folder after a rename or move, so a locked note could no longer
    // be found to unlock; pinned notes and the recent / last-used folder lists
    // pointed at the old path. 0.599.3 (review): also the watched / muted
    // folders (teammate notifications started again for a moved muted folder),
    // the drafts reminder list, and the Folders panel's pin times and group
    // order (whose item keys embed the path as "f:<folder>" / "n:<folder>:<id>").
    // NOT foldedFolders: a merge redirect is keyed by the merged folder's OLD
    // path on purpose (old links must keep resolving), and Unmerge checks the
    // record against the merge's manifest, which keeps the original paths, so
    // rewriting it broke both. Entries missing a field are passed through.
    const str = (v: unknown): string => (typeof v === "string" ? v : "");
    if (s.lastUsedFolder) s.lastUsedFolder = remapOne(s.lastUsedFolder.replace(/\/+$/, ""));
    // Deduped (first occurrence wins): the open tab records the NEW path as used
    // the moment it follows the move, so the remapped old entry would repeat it.
    if (Array.isArray(s.recentFolders)) s.recentFolders = [...new Set(s.recentFolders.map(remapOne))];
    s.watchedFolders = remapArr(s.watchedFolders) ?? s.watchedFolders;
    s.mutedFolders = remapArr(s.mutedFolders) ?? s.mutedFolders;
    s.draftsSurfacedFolders = remapArr(s.draftsSurfacedFolders) ?? s.draftsSurfacedFolders;
    s.folderPanelPinnedAt = remapRec(s.folderPanelPinnedAt) ?? s.folderPanelPinnedAt;
    if (s.folderPanelGroupItemOrder) {
      const item = (k: string): string => {
        if (k.startsWith("f:")) return `f:${remapOne(k.slice(2))}`;
        const m = /^n:(.*):([^:]+)$/.exec(k);
        return m ? `n:${remapOne(m[1])}:${m[2]}` : k;
      };
      const out: Record<string, string[]> = {};
      for (const [k, arr] of Object.entries(s.folderPanelGroupItemOrder)) out[remapOne(k)] = Array.isArray(arr) ? arr.map((x) => (typeof x === "string" ? item(x) : x)) : arr;
      s.folderPanelGroupItemOrder = out;
    }
    s.pinnedNotes = (s.pinnedNotes ?? []).map((p) => (typeof p?.folder === "string" ? { ...p, folder: remapOne(p.folder) } : p));
    s.lockedSubtrees = (s.lockedSubtrees ?? []).map((l) => {
      if (!l || typeof l.folder !== "string") return l;
      const blob = str(l.blob);
      return { ...l, folder: remapOne(l.folder.replace(/\/+$/, "")), blob: blob.startsWith(from + "/") ? to + blob.slice(from.length) : l.blob };
    });
    s.reEncryptWatch = (s.reEncryptWatch ?? []).map((w) => (w && typeof w.folder === "string" ? { ...w, folder: remapOne(w.folder.replace(/\/+$/, "")) } : w));
    // 0.600.0: merges INTO the moved folder: manifest first, then `into`
    // (retargetMergesIntoMovedFolder keeps the two in step; the record key, the
    // merged folder's original path, stays). Idempotent: the second pass of a
    // rename finds `into` already moved and does nothing.
    const mergesMoved = await retargetMergesIntoMovedFolder(this, from, to);
    // 0.600.2: folders waiting to be encrypted again follow a later move too.
    if (s.encryptionPendingFolders) s.encryptionPendingFolders = remapRec(s.encryptionPendingFolders) ?? s.encryptionPendingFolders;
    if (mergesMoved || fields() !== snap) await this.saveSettings();
  }

  // --- 0.541.0: rename-proof folders (see folder-identity.ts) -----------------

  /** Folders the user chose "Create it here again" for this session — the
   *  missing-folder guard in bootstrapFolder lets these through. */
  recreateAllowed = new Set<string>();
  /** 0.543.0: how long a tab whose folder vanished waits for it to reappear
   *  under a new name before it is treated as deleted and closed. */
  static readonly VANISHED_FOLDER_GRACE_MS = 10_000;
  /** The user chose to (re)create a Stashpad at `folder`: stop treating it as a
   *  moved folder's old path, now and after a restart. */
  allowRecreate(folder: string): void {
    const f = folder.replace(/^\/+|\/+$/g, "");
    this.recreateAllowed.add(f);
    this.movedAway.delete(f);
    forgetFolderMove(this.app, f);
  }
  /** Paths this session followed away from (old → new). Following re-keys the
   *  per-device memory, so the old path stops looking "known"; this keeps a
   *  late bootstrap for the old path from recreating it anyway. */
  movedAway = new Map<string, string>();

  /** Re-key this device's per-folder LOCAL state (folder-id memory, filter
   *  chips, last cursor, last selection) from `oldPath` to `newPath`, for the
   *  folder and everything under it. Settings-file state is
   *  remapFolderPathInSettings's job. */
  remapLocalFolderState(oldPath: string, newPath: string): void {
    const from = oldPath.replace(/\/+$/, ""), to = newPath.replace(/\/+$/, "");
    if (!from || !to || from === to) return;
    const remapOne = (p: string): string | null =>
      p === from ? to : (p.startsWith(from + "/") ? to + p.slice(from.length) : null);
    const ids = readFolderIdMap(this.app);
    let idsChanged = false;
    for (const k of Object.keys(ids)) {
      const n = remapOne(k);
      if (n) { ids[n] = ids[k]; delete ids[k]; idsChanged = true; }
    }
    if (idsChanged) writeFolderIdMap(this.app, ids);
    // 0.620.0: the remembered Home marks follow the folder.
    { const r = remapRemembered(this.homeMarks, from, to); if (r.changed) this.setHomeMarks(r.marks); }
    for (const key of [this.LAST_CURSOR_LS_KEY, this.LAST_SELECTION_LS_KEY]) {
      try {
        const raw = window.localStorage.getItem(key);
        if (!raw) continue;
        const all = JSON.parse(raw) as Record<string, unknown>;
        let changed = false;
        for (const k of Object.keys(all)) {
          const n = remapOne(k);
          if (n) { all[n] = all[k]; delete all[k]; changed = true; }
        }
        if (changed) window.localStorage.setItem(key, JSON.stringify(all));
      } catch { /* per-device convenience only */ }
    }
    // Filter chips: one key per folder; only the folder itself is knowable here.
    try {
      const chips = this.app.loadLocalStorage(`stashpad-chips:${from}`) as unknown;
      if (chips) {
        this.app.saveLocalStorage(`stashpad-chips:${to}`, chips);
        this.app.saveLocalStorage(`stashpad-chips:${from}`, null);
      }
    } catch { /* ignore */ }
    for (const f of [...this.folderInfraReady]) {
      if (f === from || f.startsWith(from + "/")) this.folderInfraReady.delete(f);
    }
  }

  /** True when this device has opened `folder` as a Stashpad before — so a
   *  missing folder at that path means it MOVED, not "set me up". */
  isKnownStashpadFolder(folder: string): boolean {
    const f = folder.replace(/^\/+|\/+$/g, "");
    if (readFolderIdMap(this.app)[f]) return true; // vault-scoped
    if (readFolderMoves(this.app)[f]) return true; // 0.541.1: a move this device saw
    // Last cursor / selection live in window.localStorage, which every vault on
    // this device SHARES — a "Stashpad" folder used in another vault would make
    // a brand-new one here look moved. So they count only if those notes exist
    // in THIS vault under some other Stashpad (folders opened before folder ids).
    const ids = this.rememberedNoteIds(f);
    return ids.size > 0 && findMovedFolder(this.app, f, ids).options.length > 0;
  }

  /** Note ids this device remembers from `folder` (cursor + selection, every
   *  focus) — the fallback fingerprint for findMovedFolder. */
  rememberedNoteIds(folder: string): Set<string> {
    const out = new Set<string>();
    for (const [focus, id] of this.loadLastCursor(folder)) { out.add(id); if (focus !== ROOT_ID) out.add(focus); }
    for (const [focus, ids] of this.loadLastSelection(folder)) { for (const id of ids) out.add(id); if (focus !== ROOT_ID) out.add(focus); }
    out.delete(ROOT_ID);
    return out;
  }

  guessMovedFolder(folder: string): MovedFolderGuess {
    return findMovedFolder(this.app, folder, this.rememberedNoteIds(folder));
  }

  /** Point every tab (and the path-keyed settings + local state) at the folder's
   *  new location — the same moves an in-app rename makes. */
  async followMovedFolder(oldPath: string, newPath: string, opts: { notice?: boolean } = {}): Promise<void> {
    this.trace("folder:follow", { from: oldPath, to: newPath });
    this.movedAway.set(oldPath.replace(/^\/+|\/+$/g, ""), newPath.replace(/^\/+|\/+$/g, ""));
    recordFolderMove(this.app, oldPath, newPath); // 0.541.1: survives restarts
    this.remapLocalFolderState(oldPath, newPath);
    this.retargetStashpadViewsForFolderRename(oldPath, newPath);
    await this.remapFolderPathInSettings(oldPath, newPath);
    if (opts.notice) {
      const name = (p: string): string => p.split("/").pop() || p;
      notify(`Stashpad: “${name(oldPath)}” was moved or renamed to “${newPath}”. This tab followed it.`, 8000);
    }
  }

  /** Give the Stashpad at `folder` an identity on its Home note if it has none,
   *  and remember it on this device. A COPIED folder carries a copy of the id:
   *  if another Stashpad already has this id and this device doesn't know
   *  `folder` as its owner, this one is treated as the copy and re-minted.
   *  Writes — so callers run it only on a fully built index. */
  async ensureFolderId(folder: string, attempt = 0): Promise<void> {
    const f = folder.replace(/^\/+|\/+$/g, "");
    if (!f) return;
    const homes = scanHomes(this.app);
    const home = homes.find((h) => h.folder === f);
    if (!home) {
      // A Home note written moments ago (a brand-new Stashpad) isn't in the
      // metadata cache yet. Retry briefly; a folder with no Home gets nothing.
      if (attempt < 10 && this.app.vault.getAbstractFileByPath(f) instanceof TFolder) {
        const t = window.setTimeout(() => { void this.ensureFolderId(f, attempt + 1); }, 1000);
        this.register(() => window.clearTimeout(t));
      }
      return;
    }
    const map = readFolderIdMap(this.app);
    let id = home.id;
    const sharedWith = id ? homes.filter((h) => h.folder !== f && h.id === id) : [];
    if (!id || (sharedWith.length && map[f] !== id)) {
      const fresh = mintFolderId();
      try {
        await this.app.fileManager.processFrontMatter(home.file, (fm: Record<string, unknown>) => { fm[FOLDER_ID_KEY] = fresh; });
      } catch (e) { console.warn("[Stashpad] couldn't write folder id", e); return; }
      this.trace("folder:id", { folder: f, id: fresh, reason: id ? "copy" : "new" });
      id = fresh;
    }
    if (map[f] !== id) { map[f] = id; writeFolderIdMap(this.app, map); }
  }

  /** 0.558.0 (fold): the folder-switcher placement lists, for a later restore. */
  snapshotPlacement(): { pinned: string[]; downranked: string[]; hidden: string[] } {
    const s = this.settings;
    return { pinned: [...(s.folderPanelPinned ?? [])], downranked: [...(s.folderPanelDownranked ?? [])], hidden: [...(s.folderPanelHidden ?? [])] };
  }
  async restorePlacement(snap: { pinned: string[]; downranked: string[]; hidden: string[] }): Promise<void> {
    this.settings.folderPanelPinned = [...snap.pinned];
    this.settings.folderPanelDownranked = [...snap.downranked];
    this.settings.folderPanelHidden = [...snap.hidden];
    await this.saveSettings();
  }
  /** 0.558.0 (fold): mark a folder move as ours so the vault delete listener
   *  doesn't announce it as a deletion. Clears itself after 5s. */
  suppressFolderDelete(cleaned: string): void {
    this.suppressedFolderDeletes.add(cleaned);
    window.setTimeout(() => this.suppressedFolderDeletes.delete(cleaned), 5000);
  }

  async prunePlacementFor(cleaned: string): Promise<void> {
    const s = this.settings;
    const prune = (arr: string[] | undefined): string[] =>
      (arr ?? []).filter((p) => p !== cleaned && !p.startsWith(cleaned + "/"));
    const before = (s.folderPanelPinned?.length ?? 0) + (s.folderPanelDownranked?.length ?? 0) + (s.folderPanelHidden?.length ?? 0);
    s.folderPanelPinned = prune(s.folderPanelPinned);
    s.folderPanelDownranked = prune(s.folderPanelDownranked);
    s.folderPanelHidden = prune(s.folderPanelHidden);
    const after = s.folderPanelPinned.length + s.folderPanelDownranked.length + s.folderPanelHidden.length;
    if (after !== before) await this.saveSettings();
  }

  /** 0.95.2: delete a Stashpad folder from the panel WITH undo. We move it into
   *  the vault's `.trash` ourselves (rather than fileManager.trashFile, whose
   *  destination depends on the user's trash setting and may be unrecoverable)
   *  so Undo is always a simple move-back. Closes open tabs + posts a PERSISTENT
   *  notification carrying the Undo action. */
  async deleteStashpadFolderWithUndo(tf: TFolder): Promise<void> {
    const cleaned = tf.path.replace(/\/+$/, "");
    const name = tf.name;
    const adapter = this.app.vault.adapter;
    const trashDir = ".trash";
    try { if (!(await adapter.exists(trashDir))) await adapter.mkdir(trashDir); }
    catch (e) { console.warn("[Stashpad] couldn't ensure .trash", e); }
    let dest = `${trashDir}/${name}`;
    for (let n = 1; await adapter.exists(dest); n++) dest = `${trashDir}/${name} (${n})`;

    // 0.605.5: found now, while the files can still be read; said once the delete
    // has worked. Copies inside this folder are going too, so they don't count.
    const inFolder = `${cleaned}/`;
    const survivors = await otherCopiesOf(
      this,
      this.app.vault.getFiles().filter((f) => f.path.startsWith(inFolder) && f.extension !== "md" && f.extension !== "json"
        && (f.path.includes("/_attachments/") || f.path.includes("/_attachment-originals/"))),
      (f) => f.path.startsWith(inFolder),
    );

    this.suppressedFolderDeletes.add(cleaned);
    window.setTimeout(() => this.suppressedFolderDeletes.delete(cleaned), 5000);
    const closed = this.closeStashpadTabsFor(cleaned);
    await this.prunePlacementFor(cleaned);
    this.knownStashpadFolders.delete(cleaned);
    try {
      await adapter.rename(cleaned, dest);
    } catch (e) {
      console.warn("[Stashpad] folder delete failed", e);
      this.suppressedFolderDeletes.delete(cleaned);
      notify("Delete failed (see console).");
      return;
    }

    const msg = closed > 0
      ? `Deleted “${name}” — closed ${closed} open tab${closed === 1 ? "" : "s"}.`
      : `Deleted “${name}”.`;
    showOtherCopiesWarning(this, survivors);
    this.notifications.show({
      message: msg,
      kind: "warning",
      category: "delete",
      duration: 0,
      folder: cleaned,
      actions: [{
        label: "Undo",
        onClick: async () => {
          try {
            if (await adapter.exists(cleaned)) { notify(`Can't undo — “${name}” already exists.`); return; }
            this.suppressedFolderDeletes.add(cleaned);
            window.setTimeout(() => this.suppressedFolderDeletes.delete(cleaned), 5000);
            await adapter.rename(dest, cleaned);
            notify(`Restored “${name}”.`);
            // 0.605.4: an attachment may have been split while this was in the
            // trash. The vault picks up an adapter-level move gradually, so wait
            // until the folder's note count has held for a few checks, then go
            // again shortly after in case indexing had only paused. A repeat only
            // touches links that still need it.
            void (async () => {
              const prefix = `${cleaned}/`;
              const sleep = (ms: number): Promise<void> => new Promise((r) => window.setTimeout(r, ms));
              const notes = (): TFile[] => this.app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(prefix));
              let last = -1;
              let steady = 0;
              for (let i = 0; i < 60 && steady < 3; i++) {
                await sleep(500);
                const n = notes().length;
                steady = n > 0 && n === last ? steady + 1 : 0;
                last = n;
              }
              await repointRestoredNotes(this, notes(), [cleaned]);
              await sleep(5000);
              await repointRestoredNotes(this, notes(), [cleaned]);
            })();
            // notif-open: ok — undo reopens the restored folder in a NEW tab
            // (activateViewForFolder never reuses or navigates an existing one).
            void this.activateViewForFolder(cleaned);
          } catch (e) {
            console.warn("[Stashpad] folder undo failed", e);
            notify("Undo failed (see console).");
          }
        },
      }],
    });
  }

  /** 0.95.1: a Stashpad folder was deleted from OUTSIDE the panel (file
   *  explorer, sync, …) — we didn't trash it, so no undo, but still close any
   *  open tabs on it, drop it from placement lists, and notify so a vanished tab
   *  isn't a surprise. Skips folders we just deleted ourselves (those already
   *  notified with Undo). */
  async handleStashpadFolderDeleted(path: string): Promise<void> {
    const cleaned = path.replace(/\/+$/, "");
    if (!cleaned || this.suppressedFolderDeletes.has(cleaned)) return;
    // A folder that vanishes outside Stashpad may have been RENAMED — a rename
    // on another machine arrives as delete + create — so its tabs are not closed
    // straight away. They show "moved, renamed or deleted" and look for it
    // (view.onFolderVanished, via the delete listener registered later); a
    // rename is followed and the tab stays open on the new name.
    // 0.543.0 (user call): a real DELETE closes the tabs, as before 0.541.1 —
    // just after a grace period long enough for the rename's "create" half to
    // land on a slow network drive. Tabs that followed a rename are on another
    // folder by then, so closeStashpadTabsFor leaves them alone.
    const name = cleaned.split("/").pop() || cleaned;
    await new Promise((r) => window.setTimeout(r, StashpadPlugin.VANISHED_FOLDER_GRACE_MS));
    if (this.movedAway.has(cleaned) || this.app.vault.getAbstractFileByPath(cleaned) instanceof TFolder) return;
    const closed = this.closeStashpadTabsFor(cleaned);
    await this.prunePlacementFor(cleaned);
    this.knownStashpadFolders.delete(cleaned);
    this.notifications.show({
      message: closed > 0
        ? `Stashpad “${name}” was deleted — closed ${closed} open tab${closed === 1 ? "" : "s"}.`
        : `Stashpad “${name}” was deleted.`,
      kind: "warning",
      category: "delete",
      folder: cleaned,
    });
    // 0.213.2 (part 3, post-hoc half): this path is a delete through Obsidian's
    // OWN UI — the file explorer, or a sync from another device. There is no
    // prompt to hook (Stashpad's own delete gets the pre-flight warning in the
    // folder panel), so the best available answer is to name the damage right
    // after it happens instead of leaving the user to find broken images later.
    //
    // The folder is already gone, so its attachments have dropped out of
    // resolvedLinks; the notes that embedded them now carry UNRESOLVED links.
    // Waits for the metadata cache to catch up before looking.
    window.setTimeout(() => {
      try {
        const prefix = `${cleaned}/_attachments/`;
        const broken = new Set<string>();
        const unresolved = this.app.metadataCache.unresolvedLinks ?? {};
        for (const [src, targets] of Object.entries(unresolved)) {
          for (const target of Object.keys(targets ?? {})) {
            if (target.startsWith(prefix)) { broken.add(src); break; }
          }
        }
        if (!broken.size) return;
        this.notifications.show({
          message: `${broken.size} note${broken.size === 1 ? "" : "s"} outside “${name}” embedded ${broken.size === 1 ? "an attachment" : "attachments"} that lived in it, so ${broken.size === 1 ? "that image" : "those images"} no longer resolve${broken.size === 1 ? "s" : ""}. Restoring the folder from the trash fixes ${broken.size === 1 ? "it" : "them"}.\n`
            + [...broken].slice(0, 8).map((p) => `• \`${p}\``).join("\n"),
          kind: "warning",
          category: "delete",
          duration: 0,
        });
        if (broken.size > 8) console.warn("[Stashpad] notes with broken attachment embeds:", [...broken]);
      } catch (e) { console.warn("[Stashpad] broken-embed check failed", e); }
    }, 2000);
  }

  /** The folders eligible for cross-Stashpad search results, derived from
   *  discoverStashpadFolders + the included/excluded settings:
   *  - When `searchIncludedFolders` is non-empty, only those folders are
   *    eligible (allowlist mode).
   *  - When empty, every discovered folder is eligible MINUS those in
   *    `searchExcludedFolders`.
   *  The currently-active folder is always returned first so callers can
   *  show its results before the rest. */
  searchableFolders(activeFolder: string): string[] {
    const allowed = new Set(this.settings.searchIncludedFolders);
    const excluded = new Set(this.settings.searchExcludedFolders);
    // 0.98.32: archive folders are auto-excluded from CROSS-folder search — their
    // contents are private-at-rest, so they shouldn't surface as search hits or
    // move targets elsewhere. (The active folder is still searched within itself —
    // it's unshifted back below.)
    const autoExcluded = new Set(
      (this.settings.archiveFolders ?? []).map((s) => (s ?? "").replace(/\/+$/, "")),
    );
    const all = this.discoverStashpadFolders();
    const filtered = all.filter((f) => {
      if (autoExcluded.has(f)) return false;
      // 0.618.0: a secure folder is never a search source or a move/send
      // target from elsewhere (its notes aren't readable as plain files, and
      // a plain note sent there would stay plain).
      if (this.secureFolderOf(f)) return false;
      if (allowed.size > 0) return allowed.has(f);
      return !excluded.has(f);
    });
    // Move the active folder to the front (or insert if it was excluded —
    // callers always want their own folder first).
    const a = (activeFolder || "").trim().replace(/\/+$/, "");
    const out = filtered.filter((f) => f !== a);
    if (a) out.unshift(a);
    return out;
  }

  /** Folders we've already run the integrity sweep on this session.
   *  Subsequent requests for the same folder are no-ops — the sweep is
   *  expensive and re-running it just repeats the noise. */
  private sweptFolders = new Set<string>();

  /** Once-per-session SILENT refresh: brings .stashpad/state.json into
   *  sync with the current vault snapshot WITHOUT writing log entries.
   *  This is what runs when a Stashpad view mounts. Every actual user
   *  action (create / parent-change / rename / delete) is already logged
   *  inline by view.ts, so a noisy diff here is redundant — and worse,
   *  it'd re-log every note created in the previous session every time
   *  the plugin reloads.
   *
   *  Use cmdRunIntegrityCheck() (command palette) for the loud version
   *  that surfaces external/out-of-band changes. */
  async maybeSweepFolder(folder: string): Promise<void> {
    const f = (folder || "").trim().replace(/\/+$/, "");
    if (!f || this.sweptFolders.has(f)) return;
    if (this.secureFolderOf(f)) return;   // 0.618.0: the secure hold (not memoised)
    this.sweptFolders.add(f);
    window.setTimeout(() => { void this.runSweep(f, { silent: true }); }, 3000);
  }

  /** Manual integrity check — writes log entries for every delta between
   *  state.json and the current vault snapshot. Triggered from the
   *  command palette, not on view mount. */
  /** 0.219.7: scan EVERY Stashpad folder for duplicate note ids.
   *
   *  The automatic warning only fires from a view's tree reconcile, so it can
   *  only ever notice the folder you happen to have open — which is why a vault
   *  with duplicates in three folders reported one. This command checks them
   *  all, so the answer doesn't depend on which tab is in front.
   *
   *  Read-only. Groups by id the way TreeIndex does NOT (it keys by id, so
   *  duplicates collapse and become invisible), scoped per folder and skipping
   *  reserved subfolders so archived copies aren't false positives. */
  /** 0.219.8: duplicate-id groups for ONE folder. Scoped exactly the way
   *  TreeIndex enumerates (reserved subfolders skipped), so archived copies are
   *  not false positives. `isShown` marks the file the tree currently resolves
   *  the id to — every other file in the group is invisible in the list. */
  duplicateGroupsForFolder(folder: string): DuplicateIdGroup[] {
    const prefix = folder + "/";
    const byId = new Map<string, string[]>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (!(dir === folder || (folder !== "" && dir.startsWith(prefix)))) continue;
      const relDirs = dir === folder ? [] : dir.slice(prefix.length).split("/");
      if (relDirs.some((seg) => isReservedSubfolderName(seg))) continue;
      const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
      if (typeof id !== "string" || !id) continue;
      const arr = byId.get(id);
      if (arr) arr.push(f.path); else byId.set(id, [f.path]);
    }
    // Order-insensitive on purpose: this only asks a TreeIndex which FILE an id
    // resolves to, and TreeIndex keys by id, so every tab on the folder answers
    // identically. `anyStashpadLeafOnFolder` says that out loud.
    const view = anyStashpadLeafOnFolder(this.app, folder)?.view as unknown as
      { noteFolder?: string; tree?: { get(i: string): { file?: { path: string } | null } | undefined } } | undefined;
    const groups: DuplicateIdGroup[] = [];
    for (const [id, paths] of byId) {
      if (paths.length < 2) continue;
      const shown = view?.tree?.get(id)?.file?.path ?? paths[0];
      groups.push({ id, files: paths.map((p) => ({ path: p, isShown: p === shown })) });
    }
    return groups;
  }

  /** Every folder with duplicates. The automatic warning used to see only the
   *  folder that happened to have an open view, which under-reported. */
  duplicateGroupsEverywhere(): { folder: string; groups: DuplicateIdGroup[] }[] {
    const out: { folder: string; groups: DuplicateIdGroup[] }[] = [];
    for (const folder of this.discoverStashpadFolders()) {
      const groups = this.duplicateGroupsForFolder(folder);
      if (groups.length) out.push({ folder, groups });
    }
    return out;
  }

  /** 0.219.8: REPAIR — give every hidden copy a fresh id so it becomes its own
   *  visible note. Nothing is deleted and no body is touched; only the `id`
   *  frontmatter of the copies changes.
   *
   *  Why re-mint rather than delete: the copies are usually real content (a sync
   *  conflict copy can hold edits the winner does not), and deleting is the one
   *  choice the user cannot undo by hand. Re-minting is reversible — the undo
   *  entry restores the original ids — and it makes the hidden notes reachable
   *  so the user can compare them and decide.
   *
   *  The note the tree currently SHOWS keeps its id, so existing deep links,
   *  `parent` references and children continue to resolve to the same note. */
  /** Find a file in `folder` whose frontmatter id is `id`. Used by the
   *  duplicate-repair undo, because changing an id re-slugs the filename and
   *  makes any captured path stale. */
  fileByFrontmatterId(folder: string, id: string): TFile | null {
    const prefix = folder + "/";
    for (const f of this.app.vault.getMarkdownFiles()) {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (!(dir === folder || (folder !== "" && dir.startsWith(prefix)))) continue;
      if (sameId(this.app.metadataCache.getFileCache(f)?.frontmatter?.id, id)) return f;
    }
    return null;
  }

  async repairDuplicateIds(folder: string, groups: DuplicateIdGroup[]): Promise<number> {
    const used = new Set<string>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
      if (typeof id === "string" && id) used.add(id);
    }
    // Record the NEW id too, not just the path. Changing a note's id makes
    // Stashpad re-slug its FILENAME, so the captured path goes stale within
    // seconds — resolving undo by path alone silently no-ops, which is the
    // stale-path bug class this repo has hit repeatedly (0.140.10, H6,
    // 0.211.4). Verified here: the first version of this undo did nothing.
    const changed: { path: string; from: string; to: string }[] = [];
    for (const g of groups) {
      for (const file of g.files) {
        if (file.isShown) continue;                  // the winner keeps its id
        const af = this.app.vault.getAbstractFileByPath(file.path);
        if (!(af instanceof TFile)) continue;
        // ROOT_ID is structural (a folder's home note), not a normal note id —
        // re-minting it would orphan the folder. Those need a different remedy,
        // so leave them and report them as skipped.
        if (g.id === ROOT_ID) continue;
        const fresh = freshId((c) => used.has(c));
        used.add(fresh);
        try {
          await this.app.fileManager.processFrontMatter(af, (fm) => { fm.id = fresh; });
          changed.push({ path: file.path, from: g.id, to: fresh });
        } catch (e) {
          console.warn("[Stashpad] couldn't re-mint id for", file.path, e);
        }
      }
    }
    if (changed.length) {
      this.getUndoStack(folder).push({
        label: `Repair ${changed.length} duplicate id${changed.length === 1 ? "" : "s"}`,
        undo: async () => {
          for (const c of changed) {
            // id-FIRST: the file has almost certainly been renamed by the
            // re-slug that our own id change triggered, so the captured path is
            // stale. Find it by the id we just wrote; fall back to the path.
            const af = this.fileByFrontmatterId(folder, c.to)
              ?? (this.app.vault.getAbstractFileByPath(c.path) as TFile | null);
            if (af instanceof TFile) {
              try { await this.app.fileManager.processFrontMatter(af, (fm) => { fm.id = c.from; }); }
              catch (e) { console.warn("[Stashpad] couldn't restore id for", c.to, e); }
            }
          }
          this.refreshOpenViewsForFolder(folder);
        },
        redo: async () => { await this.repairDuplicateIds(folder, this.duplicateGroupsForFolder(folder)); },
      });
      this.refreshOpenViewsForFolder(folder);
    }
    return changed.length;
  }

  async findDuplicateNoteIds(): Promise<void> {
    const perFolder = this.duplicateGroupsEverywhere();
    if (!perFolder.length) {
      notify("No duplicate note ids found in any Stashpad folder.");
      return;
    }
    this.openDuplicatesModal(perFolder);
  }

  /** 0.220.1: one modal for the whole vault. Repair spans every folder listed,
   *  so the single button matches the single view. */
  /** 0.261.0: session flag so the vault-wide duplicate-id warning is shown
   *  ONCE, not once per open Stashpad view. Public because the views set it. */
  reportedDuplicateIds = false;

  /** 0.261.0: discard one copy of a duplicated id — trash the file and put an
   *  undo on that folder's stack.
   *
   *  Notes only, deliberately: a duplicate is a COPY, and its attachments are
   *  usually the very same files the copy it duplicates points at. Trashing
   *  those would break the note being kept. */
  async discardDuplicateCopy(path: string, folder: string): Promise<boolean> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) { notify("That file is already gone."); return false; }
    let content = "";
    try { content = await this.app.vault.read(file); }
    catch (e) {
      notify(`Couldn't read ${path} — not discarding it: ${(e as Error).message}`);
      return false;
    }
    try {
      // fileManager.trashFile honours the user's own "deleted files" setting
      // (system trash / vault .trash / permanent) rather than overriding it.
      await trashVaultFile(this.app, file);
    } catch (e) {
      notify(`Couldn't discard ${path}: ${(e as Error).message}`);
      return false;
    }
    const name = path.slice(path.lastIndexOf("/") + 1);
    this.getUndoStack(folder).push({
      label: `Discard duplicate copy (${name})`,
      undo: async () => {
        if (this.app.vault.getAbstractFileByPath(path)) return; // already back
        await this.app.vault.create(path, content);
      },
      redo: async () => {
        const f = this.app.vault.getAbstractFileByPath(path);
        if (f instanceof TFile) await trashVaultFile(this.app, f);
      },
    });
    this.notifications.show({
      message: `Discarded \`${name}\` — Undo in the list restores it.`,
      kind: "success",
      category: "delete",
      folder,
      affectedPaths: [path],
    });
    return true;
  }

  /** 0.262.0: fold one copy of a duplicated id INTO another, then discard it.
   *
   *  Conservative by construction, because this runs on notes the user has
   *  already told us are hard to tell apart:
   *   - the target's body is APPENDED to, never replaced;
   *   - frontmatter is only filled in where the target has NO value — the
   *     target always wins a conflict, so merging can't overwrite something
   *     you meant to keep;
   *   - the body is only appended when it actually differs, so merging two
   *     identical copies doesn't duplicate the text.
   *
   *  One undo entry restores BOTH sides: the target's original bytes and the
   *  discarded file. Half-undoing a merge would be worse than not offering it.
   */
  async mergeDuplicateCopy(sourcePath: string, targetPath: string, folder: string): Promise<boolean> {
    const src = this.app.vault.getAbstractFileByPath(sourcePath);
    const tgt = this.app.vault.getAbstractFileByPath(targetPath);
    if (!(src instanceof TFile) || !(tgt instanceof TFile)) { notify("One of those files is already gone."); return false; }
    let srcRaw = "", tgtRaw = "";
    try { srcRaw = await this.app.vault.read(src); tgtRaw = await this.app.vault.read(tgt); }
    catch (e) { notify(`Couldn't read the notes: ${(e as Error).message}`); return false; }

    const bodyOf = (raw: string): string => raw.replace(/^---\n[\s\S]*?\n---\n?/, "").trim();
    const srcBody = bodyOf(srcRaw), tgtBody = bodyOf(tgtRaw);
    const srcFm = (this.app.metadataCache.getFileCache(src)?.frontmatter ?? {}) as Record<string, unknown>;
    const srcName = sourcePath.slice(sourcePath.lastIndexOf("/") + 1).replace(/\.md$/, "");

    try {
      if (srcBody && srcBody !== tgtBody) {
        // Attributed separator: after a merge you need to be able to see which
        // half came from where, and undo is not a substitute for that.
        await this.app.vault.append(tgt, `\n\n---\n\n_Merged from ${srcName}:_\n\n${srcBody}\n`);
      }
      await this.app.fileManager.processFrontMatter(tgt, (m) => {
        for (const [k, v] of Object.entries(srcFm)) {
          if (RESERVED_FRONTMATTER.includes(k as never)) continue;   // Stashpad owns these
          const cur = m[k];
          const empty = cur === undefined || cur === null || cur === ""
            || (Array.isArray(cur) && cur.length === 0);
          if (empty) m[k] = v;
        }
      });
      await trashVaultFile(this.app, src);
    } catch (e) {
      notify(`Merge failed: ${(e as Error).message}`);
      return false;
    }

    this.getUndoStack(folder).push({
      label: `Merge duplicate (${srcName})`,
      undo: async () => {
        const t = this.app.vault.getAbstractFileByPath(targetPath);
        if (t instanceof TFile) await this.app.vault.modify(t, tgtRaw);
        if (!this.app.vault.getAbstractFileByPath(sourcePath)) await this.app.vault.create(sourcePath, srcRaw);
      },
      redo: async () => { await this.mergeDuplicateCopy(sourcePath, targetPath, folder); },
    });
    this.notifications.show({
      message: `Merged \`${srcName}\` into \`${targetPath.slice(targetPath.lastIndexOf("/") + 1)}\` — Undo restores both.`,
      kind: "success",
      category: "system",
      folder,
      affectedPaths: [sourcePath, targetPath],
    });
    return true;
  }

  /** 0.264.0: per-URL link-preview cache (plugin private folder). */
  private _previewCache: PreviewCache | null = null;
  get previewCache(): PreviewCache {
    if (!this._previewCache) this._previewCache = new PreviewCache(this.app, this.pluginPrivatePath());
    return this._previewCache;
  }

  /** Add link previews to specific notes. Reports what it did per note rather
   *  than a bare total, because "0 added" has three different meanings —
   *  nothing to do, everything already previewed, or everything failed. */
  async addLinkPreviews(files: TFile[], opts: { force?: boolean } = {}): Promise<void> {
    if (!files.length) { notify("No notes selected."); return; }
    const totals = { added: 0, skipped: 0, failed: 0, cached: 0 };
    for (const f of files) {
      try {
        const r = await enrichFile(this.app, this.previewCache, f, {
          calloutType: this.settings.linkPreviewCallout,
          collapsed: this.settings.linkPreviewCollapsed,
          delayMs: this.settings.linkPreviewDelayMs,
          force: opts.force,
        });
        totals.added += r.added; totals.skipped += r.skipped;
        totals.failed += r.failed; totals.cached += r.cached;
      } catch (e) {
        console.warn("[Stashpad] link preview failed for", f.path, e);
        totals.failed++;
      }
    }
    if (!totals.added && !totals.skipped && !totals.failed) {
      notify("No links found in " + (files.length === 1 ? "that note." : "those notes."));
      return;
    }
    const bits = [`Added ${totals.added} preview${totals.added === 1 ? "" : "s"}`];
    if (totals.cached) bits.push(`${totals.cached} from cache`);
    if (totals.skipped) bits.push(`${totals.skipped} already had one`);
    if (totals.failed) bits.push(`${totals.failed} couldn't be fetched`);
    this.notifications.show({
      message: bits.join(" · ") + ".",
      kind: totals.failed && !totals.added ? "warning" : "success",
      category: "system",
      affectedPaths: files.map((f) => f.path),
    });
  }

  /** Paths waiting on a debounced auto-enrich, and the timer draining them. */
  private autoPreviewQueue = new Set<string>();
  private autoPreviewTimer: number | null = null;
  /** Paths WE just wrote. Our own write fires another `modify`, and without
   *  this the watcher would answer its own event forever. */
  private autoPreviewSelfWrites = new Map<string, number>();

  /** 0.265.0: queue a note for automatic preview fetching.
   *
   *  Heavily deferred on purpose. This fires on `modify`, which means it fires
   *  while the user is typing — enriching mid-keystroke would fetch a
   *  half-typed URL and write to the note under the cursor. The debounce is
   *  long enough that it only lands once you have stopped. */
  private queueAutoPreview(file: TFile): void {
    if (!this.settings.linkPreviewAuto) return;
    if (this.secureFolderOf(file.path)) return;   // 0.618.0: the secure hold (it rewrites the note)
    const recent = this.autoPreviewSelfWrites.get(file.path);
    if (recent && Date.now() - recent < 10_000) return;   // our own write, echoing back
    const dir = file.parent?.path?.replace(/\/+$/, "") ?? "";
    const folders = this.discoverStashpadFolders().map((f) => f.replace(/\/+$/, ""));
    if (!folders.some((f) => dir === f || dir.startsWith(f + "/"))) return;
    // 0.584.0: never enrich an export (the mobile PDF hand-off writes a plain .md
    // there) — the kept note must stay what was exported.
    const exportSub = (this.settings.exportFolder || "_exports").trim().replace(/^\/+|\/+$/g, "");
    if (exportSub && folders.some((f) => dir === `${f}/${exportSub}` || dir.startsWith(`${f}/${exportSub}/`))) return;
    this.autoPreviewQueue.add(file.path);
    if (this.autoPreviewTimer != null) window.clearTimeout(this.autoPreviewTimer);
    this.autoPreviewTimer = window.setTimeout(() => { void this.drainAutoPreviews(); }, 8000);
  }

  private async drainAutoPreviews(): Promise<void> {
    this.autoPreviewTimer = null;
    const paths = [...this.autoPreviewQueue];
    this.autoPreviewQueue.clear();
    for (const p of paths) {
      if (!this.settings.linkPreviewAuto) return;   // turned off while we waited
      const f = this.app.vault.getAbstractFileByPath(p);
      if (!(f instanceof TFile)) continue;
      try {
        // 0.624.0: a note that arrived from another computer is enriched there,
        // by the Stashpad that made the edit; rewriting it here would race it.
        if (arrivedFromElsewhere(p, await this.app.vault.cachedRead(f))) continue;
        const r = await enrichFile(this.app, this.previewCache, f, {
          calloutType: this.settings.linkPreviewCallout,
          collapsed: this.settings.linkPreviewCollapsed,
          delayMs: this.settings.linkPreviewDelayMs,
        });
        // Only mark a self-write when we ACTUALLY wrote. Marking
        // unconditionally would suppress a genuine later edit for 10s.
        if (r.added > 0) {
          this.autoPreviewSelfWrites.set(p, Date.now());
          // Quiet by design: an automatic feature announcing itself on every
          // note you save is noise. Failures stay silent too — they are
          // recorded in the note as a stub and in the cache.
        }
      } catch (e) {
        console.warn("[Stashpad] auto link preview failed", p, e);
      }
    }
  }

  /** 0.266.1: one markdown file per Stashpad folder, so the QUICK SWITCHER can
   *  launch a Stashpad tab.
   *
   *  Obsidian's switcher only knows about files, so a Stashpad folder is
   *  invisible to it. These stubs give it something to find. The stub is not a
   *  document you read — opening it REPLACES itself with the Stashpad view for
   *  its folder (see the file-open handler), so switcher → type → Enter lands
   *  you in Stashpad in one step rather than opening a note that merely
   *  contains a link you then have to click.
   *
   *  Kept in one folder rather than one stub per Stashpad folder root, so they
   *  never mix with real notes and are trivial to delete en masse. */
  async createFolderShortcuts(): Promise<void> {
    const dir = SHORTCUT_DIR;
    const folders = this.discoverStashpadFolders().map((f) => f.replace(/\/+$/, "")).filter(Boolean);
    // Folders are discovered from the notes on disk, not from a setting, so
    // there is deliberately no fallback to a configured default: a shortcut to
    // a folder that holds no Stashpad notes would open an empty view and look
    // broken. Say what to do instead of just reporting the absence.
    if (!folders.length) {
      notify("No Stashpad folders found yet — create one first, then run this again.");
      return;
    }
    try {
      if (!(await this.app.vault.adapter.exists(dir))) await this.app.vault.createFolder(dir);
    } catch (e) {
      notify(`Couldn't create the shortcuts folder: ${(e as Error).message}`);
      return;
    }
    let made = 0, existing = 0;
    for (const folder of folders) {
      const leaf = folder.split("/").pop() || folder;
      // Prefixed so typing "sp" in the switcher surfaces every one of them
      // together, instead of them scattering through unrelated results.
      const path = `${dir}/Stashpad — ${leaf}.md`;
      if (this.app.vault.getAbstractFileByPath(path)) { existing++; continue; }
      const body = [
        "---",
        `stashpadShortcut: "${folder}"`,
        "---",
        "",
        `Opening this file opens the **${leaf}** Stashpad.`,
        "",
        "It exists so Obsidian's quick switcher can reach a Stashpad folder —",
        "the switcher only finds files, and a Stashpad is a folder. Deleting it",
        "removes the shortcut and nothing else; your notes are untouched.",
        "",
      ].join("\n");
      try { await this.app.vault.create(path, body); made++; }
      catch (e) { console.warn("[Stashpad] shortcut create failed", path, e); }
    }
    this.notifications.show({
      message: made
        ? `Created ${made} switcher shortcut${made === 1 ? "" : "s"} in **${dir}**`
          + (existing ? ` (${existing} already existed).` : ". Open the quick switcher and type a folder name.")
        : `Every Stashpad folder already has a shortcut in **${dir}**.`,
      kind: "success",
      category: "system",
    });
  }

  /** Turn a shortcut stub into the Stashpad view it stands for.
   *
   *  Replaces the leaf rather than opening a second tab: the stub is a
   *  launcher, and leaving it behind would mean the switcher's result stays
   *  open as a stray markdown tab every time it is used. */
  private async openShortcutTarget(target: WorkspaceLeaf, file: TFile): Promise<boolean> {
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
      | { stashpadShortcut?: unknown } | undefined;
    const folder = typeof fm?.stashpadShortcut === "string" ? fm.stashpadShortcut.trim() : "";
    if (!folder) return false;
    await target.setViewState({ type: STASHPAD_VIEW_TYPE, state: { folderOverride: folder }, active: true });
    this.app.workspace.setActiveLeaf(target, { focus: true });
    return true;
  }

  /** Sweep every Stashpad note for un-previewed links.
   *
   *  Explicit only, and it ESTIMATES FIRST: an archive is thousands of
   *  requests, and starting that without saying how long it will take is
   *  indistinguishable from a hang. */
  async backfillLinkPreviews(): Promise<void> {
    const folders = new Set(this.discoverStashpadFolders().map((f) => f.replace(/\/+$/, "")));
    const files = this.app.vault.getMarkdownFiles().filter((f) => {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      return folders.has(dir) || [...folders].some((x) => dir.startsWith(x + "/"));
    });
    if (!files.length) { notify("No Stashpad notes found."); return; }

    const scanning = new Notice(`Scanning ${files.length} notes for links…`, 0);
    const signal = { cancelled: false };
    let scan;
    try { scan = await scanBackfill(this.app, this.previewCache, files, signal); }
    finally { scanning.hide(); }

    if (!scan.linkCount) { notify("Every link already has a preview — nothing to backfill."); return; }
    const secs = estimateSeconds(scan, this.settings.linkPreviewDelayMs);
    const toFetch = scan.linkCount - scan.cachedCount;
    const ok = await new Promise<boolean>((resolve) => {
      new ConfirmModal(
        this.app,
        "Backfill link previews?",
        `${scan.linkCount} link${scan.linkCount === 1 ? "" : "s"} across ${scan.files.length} note${scan.files.length === 1 ? "" : "s"} have no preview yet`
          + (scan.cachedCount ? `, and ${scan.cachedCount} of those are already cached` : "")
          + `. That means about ${toFetch} network request${toFetch === 1 ? "" : "s"}, so roughly `
          + `${humanDuration(secs)}. It runs in the background and you can keep working; notes are only ever appended to.`,
        "Start backfill",
        (c) => resolve(c),
        "Not now",
        true,
      ).open();
    });
    if (!ok) return;

    let done = 0, added = 0, failed = 0;
    const progress = new Notice("Backfilling link previews…", 0);
    for (const f of scan.files) {
      if (signal.cancelled) break;
      try {
        const r = await enrichFile(this.app, this.previewCache, f, {
          calloutType: this.settings.linkPreviewCallout,
          collapsed: this.settings.linkPreviewCollapsed,
          delayMs: this.settings.linkPreviewDelayMs,
        });
        added += r.added; failed += r.failed;
      } catch (e) { console.warn("[Stashpad] backfill failed for", f.path, e); failed++; }
      done++;
      progress.setMessage(`Backfilling link previews — ${done}/${scan.files.length} notes, ${added} added`);
    }
    progress.hide();
    this.notifications.show({
      message: `Backfill finished: ${added} preview${added === 1 ? "" : "s"} added across ${done} note${done === 1 ? "" : "s"}`
        + (failed ? `, ${failed} link${failed === 1 ? "" : "s"} couldn't be fetched.` : "."),
      kind: failed && !added ? "warning" : "success",
      category: "system",
      duration: 0,
    });
  }

  openDuplicatesModal(perFolder: { folder: string; groups: DuplicateIdGroup[] }[]): void {
    new DuplicateIdsModal(this.app, perFolder, {
      onDelete: (path, folder) => this.discardDuplicateCopy(path, folder),
      onMerge: (src, tgt, folder) => this.mergeDuplicateCopy(src, tgt, folder),
      rescan: () => this.duplicateGroupsEverywhere(),
      onRepair: async () => {
        let total = 0;
        for (const { folder, groups } of perFolder) {
          total += await this.repairDuplicateIds(folder, groups);
        }
        notify(total
          ? `Gave ${total} hidden note${total === 1 ? "" : "s"} a fresh id — they're visible now. Undo (in the list) reverses it per folder.`
          : "Nothing to repair — the remaining duplicates are home-note ids, which need a different fix.");
      },
    }).open();
  }

  async runIntegrityCheckOnFolder(folder: string): Promise<void> {
    const f = (folder || "").trim().replace(/\/+$/, "");
    if (!f) return;
    await this.runSweep(f, { silent: false });
  }

  private async runSweep(folder: string, opts: { silent: boolean }): Promise<void> {
    // 0.620.1: the action log is plain JSON (paths, parents). The integrity
    // check command reached here without the hold check maybeSweepFolder has.
    if (this.secureFolderOf(folder)) {
      if (!opts.silent) notify("Not available in secure folders yet.");
      return;
    }
    try {
      const log = this.newLog();
      // Build the current snapshot directly from the vault + metadataCache.
      const cur: Record<string, { parent: string | null; path: string }> = {};
      const files = this.app.vault.getMarkdownFiles().filter((f) =>
        f.path === folder || f.path.startsWith(folder + "/"),
      );
      for (const f of files) {
        const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as
          | { id?: string; parent?: string | null } | undefined;
        // 0.527.1: readId on both. The quoting sweep turns `parent: 42` into
        // "42"; comparing raw values against the stored snapshot logged a
        // spurious parent_change for every quoted note.
        const id = readId(fm?.id)?.trim() ?? "";
        if (!id) continue;
        const parent = (fm && "parent" in fm ? readId(fm.parent) : null);
        cur[id] = { parent, path: f.path };
      }

      const prev = await log.readState();
      const inFolder = (path: string): boolean =>
        path === folder || path.startsWith(folder + "/");

      if (!opts.silent) {
        for (const [id, info] of Object.entries(cur)) {
          const before = prev[id];
          if (!before) {
            await log.append({ type: "create", id, payload: { path: info.path, parent: info.parent } });
          } else if ((readId(before.parent) ?? null) !== info.parent) {
            await log.append({ type: "parent_change", id, payload: { from: before.parent, to: info.parent } });
          } else if (before.path !== info.path) {
            await log.append({ type: "rename", id, payload: { from: before.path, to: info.path } });
          }
        }
        for (const [id, info] of Object.entries(prev)) {
          if (!cur[id] && inFolder(info.path)) {
            await log.append({ type: "missing", id, payload: { lastPath: info.path } });
          }
        }
      }
      // State refresh always happens — that's the whole point of the silent
      // pass. Without this, future sweeps would re-discover every change
      // made during this session as a fresh delta.

      const merged: Record<string, { parent: string | null; path: string }> = {};
      for (const [id, info] of Object.entries(prev)) if (!inFolder(info.path)) merged[id] = info;
      for (const [id, info] of Object.entries(cur)) merged[id] = info;
      await log.writeState(merged);
    } catch (e) {
      console.warn("Stashpad: integrity sweep failed", e);
    }
  }

  getUndoStack(folder: string): UndoStack {
    let s = this.undoStacks.get(folder);
    if (!s) { s = new UndoStack(); this.undoStacks.set(folder, s); }
    return s;
  }

  /** 0.364.0: the folder of the most-recent Stashpad list view, for commands that
   *  want to act on "the folder I'm looking at" (e.g. open the kanban board).
   *  Reads the live `noteFolder`, falling back to a deferred leaf's persisted
   *  folderOverride, then the default folder. Null only if no Stashpad tab exists. */
  activeStashpadFolder(): string | null {
    const leaves = this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE);
    if (!leaves.length) return null;
    const active = this.app.workspace.getMostRecentLeaf();
    const ordered = active && leaves.includes(active) ? [active, ...leaves] : leaves;
    for (const leaf of ordered) {
      const live = ((leaf.view as unknown as { noteFolder?: string })?.noteFolder ?? "").trim();
      if (live) return live.replace(/\/+$/, "");
      const st = ((leaf.getViewState?.() as { state?: { folderOverride?: string | null } } | undefined)?.state) ?? {};
      const f = (st.folderOverride ?? "").trim();
      if (f) return f.replace(/\/+$/, "");
    }
    return (this.settings.folder || "Stashpad").replace(/\/+$/, "");
  }

  /** 0.530.0: open the Showcase for the level the user is looking at — the most
   *  recent live Stashpad view's folder + current focus (its zoomed-in level). */
  async openShowcaseForActiveLevel(): Promise<void> {
    const leaf = this.activeStashpadLeafIfOpen();
    const v = leaf?.view as unknown as { getViewType?: () => string; noteFolder?: string; focusId?: StashpadId; showcaseLanding?: () => { focusId: StashpadId; scrollTo: StashpadId | null } } | undefined;
    if (v && v.getViewType?.() === STASHPAD_VIEW_TYPE && v.noteFolder) {
      // 0.549.0: land on the note the list is on (see showcaseLanding).
      const to = v.showcaseLanding?.() ?? { focusId: v.focusId ?? ROOT_ID, scrollTo: null };
      await openShowcaseView(this, v.noteFolder, to.focusId, to.scrollTo);
      return;
    }
    await openShowcaseView(this, this.activeStashpadFolder(), ROOT_ID);
  }

  /** Mint a note id that doesn't collide with any id currently in the vault.
   *  Use this for EVERY note-creation site instead of bare newId(). Amortized
   *  O(1) — the used-id set is built once (lazily) and maintained by the
   *  metadataCache handler in onload. */
  /** Record that the user has seen (and answered) the first-run welcome, so it
   *  never asks twice. "later" counts as an answer — see WelcomeModal.onClose.
   *  Reopenable any time from Settings → Help & Getting started. */
  async markOnboardingAnswered(choice: OnboardingChoice): Promise<void> {
    this.settings.onboardingAnswered = true;
    this.settings.onboardingChoice = choice;
    await this.saveSettings();
  }

  /** Remember the folder the user is currently working in. Cheap and idempotent:
   *  returns immediately when nothing changed, so the active-leaf-change firehose
   *  doesn't write settings on every tab switch.
   *
   *  0.223.0: `lastUsedFolder` and `recentFolders` were being written together,
   *  which conflated two different questions:
   *    - lastUsedFolder = "which folder do I OPEN INTO on launch?"
   *    - recentFolders  = "which folders are worth offering as destinations?"
   *  A quick-send to another folder should feed the second and NOT the first —
   *  otherwise firing a note at some folder silently relocates where the plugin
   *  opens next time. Pass `{ opened: false }` for a send. */
  recordFolderUsed(folder: string, opts: { opened?: boolean } = {}): void {
    const cleaned = (folder || "").trim().replace(/^\/+|\/+$/g, "");
    if (!cleaned) return;
    const opened = opts.opened !== false;
    const prev = this.settings.recentFolders ?? [];
    const next = [cleaned, ...prev.filter((f) => f !== cleaned)].slice(0, 8);
    const mruChanged = next.length !== prev.length || next.some((f, i) => f !== prev[i]);
    const lastChanged = opened && this.settings.lastUsedFolder !== cleaned;
    if (!mruChanged && !lastChanged) return;
    if (opened) this.settings.lastUsedFolder = cleaned;
    this.settings.recentFolders = next;
    // 0.292.0 (perf): QUIET + DEBOUNCED. This is hooked on the
    // `active-leaf-change` firehose, and the MRU-diff guard above doesn't help
    // when you alternate between two Stashpad tabs — both keys change on EVERY
    // switch, so every switch used to pay a LOUD saveSettings (full data.json
    // re-read + ~94-key baseline stringify + an onSettingsChange broadcast that
    // re-renders every open leaf). Nothing needs the broadcast: the only readers
    // of these two keys (`quickDestinationFolders`, the folder switcher's
    // lastUsed ranking) read `this.settings` at call time, and the in-memory
    // update above is already synchronous. So persist quietly, and coalesce a
    // burst of tab flips into one write.
    this.mruPersistDebounced();
  }

  /** 0.292.0 (perf): trailing, resetting 1.5s debounce for the folder-MRU
   *  write. `run()` on unload lands a pending write so quitting inside the
   *  window can't lose `lastUsedFolder` (which decides where we open next
   *  launch) — same shape as the render-cache/trace flushes in onunload. */
  private mruPersistDebounced = debounce(() => this.persistSettingsQuiet("mru"), 1500, true);

  /** 0.224.0: re-rank a folder list so pinned folders lead, in the SAME order
   *  the folders panel shows them (`folderPanelPinnedAt`, ascending), and
   *  downranked folders trail. Everything else keeps the order it came in with,
   *  so each caller's own sort (alphabetical, last-used-first) still decides
   *  the middle.
   *
   *  Pins are a statement about which Stashpads matter, so they should mean the
   *  same thing everywhere a folder list appears — not only in the panel where
   *  you set them. */
  rankFoldersByPin(folders: string[]): string[] {
    const clean = (f: string): string => (f || "").trim().replace(/^\/+|\/+$/g, "");
    const pinned = (this.settings.folderPanelPinned ?? []).map(clean);
    const at = this.settings.folderPanelPinnedAt ?? {};
    const down = new Set((this.settings.folderPanelDownranked ?? []).map(clean));
    const pinKey = (f: string): number => {
      const c = clean(f);
      const k = at[c];
      if (typeof k === "number") return k;
      const i = pinned.indexOf(c);
      return i >= 0 ? i : 0;
    };
    const lead: string[] = [], mid: string[] = [], tail: string[] = [];
    for (const f of folders) {
      if (pinned.includes(clean(f))) lead.push(f);
      else if (down.has(clean(f))) tail.push(f);
      else mid.push(f);
    }
    lead.sort((a, b) => pinKey(a) - pinKey(b));
    return [...lead, ...mid, ...tail];
  }

  /** Pin order key for one folder, or null when it isn't pinned. */
  folderPinRank(folder: string): number | null {
    const c = (folder || "").trim().replace(/^\/+|\/+$/g, "");
    const pinned = (this.settings.folderPanelPinned ?? []).map((f) => (f || "").trim().replace(/^\/+|\/+$/g, ""));
    const i = pinned.indexOf(c);
    if (i < 0) return null;
    const at = (this.settings.folderPanelPinnedAt ?? {})[c];
    return typeof at === "number" ? at : i;
  }

  /** 0.221.0: folders for the quick-destination menu — recently used first,
   *  topped up with the rest so a fresh install isn't empty. Excludes the
   *  folder you're composing in, since "send to where I already am" is what the
   *  plain send already does. */
  quickDestinationFolders(exclude: string, limit = 5): string[] {
    const all = this.discoverStashpadFolders();
    const recent = (this.settings.recentFolders ?? []).filter((f) => all.includes(f));
    const rest = all.filter((f) => !recent.includes(f));
    // 0.224.0: pinned folders lead, then most-recent, then the rest. The cap is
    // applied AFTER ranking, so a pin can push a stale recent off the short
    // list — which is the point of pinning.
    //
    // 0.270.3: EVERY pinned folder is offered, however many there are. The cap
    // limits only how many UNPINNED folders top the list up. Pinning is the
    // user saying "I want this one within reach", and a fixed cap of five was
    // silently dropping the sixth pin — the exact folder they had asked for.
    // Pins that overflow a menu are still one scroll away; a pin that is
    // absent is a broken promise.
    const ranked = this.rankFoldersByPin([...recent, ...rest]).filter((f) => f !== exclude);
    const pinnedSet = new Set(
      (this.settings.folderPanelPinned ?? []).map((f) => (f || "").trim().replace(/^\/+|\/+$/g, "")),
    );
    const pinned = ranked.filter((f) => pinnedSet.has(f));
    const unpinned = ranked.filter((f) => !pinnedSet.has(f));
    // All pins, then unpinned folders only up to the cap. With five or more
    // pins the menu is pins alone; with fewer, recents fill the remaining slots.
    const topUp = Math.max(0, limit - pinned.length);
    return [...pinned, ...unpinned.slice(0, topUp)];
  }

  /** 0.266.7: bring up both sidebars as part of setup.
   *
   *  Each has had its own command for a long time, which is no help to someone
   *  who doesn't yet know the panels exist. Sequential rather than parallel:
   *  both attach to the workspace, and racing two setViewState calls into the
   *  same sidebar is how you get one of them silently dropped. */
  async openSetupPanels(): Promise<void> {
    await openFolderPanelView(this.app);
    await openStashpadPanelsView(this.app);
  }

  /** 0.484.1: the one open WelcomeModal, so a second one cannot stack on top.
   *  Cleared by the modal's own `onClose`. */
  welcomeModal: WelcomeModal | null = null;

  /** Open the first-run welcome on demand (command palette / settings button),
   *  regardless of whether it has already been answered.
   *
   *  0.484.1: SINGLE INSTANCE. This is now the only place a WelcomeModal is
   *  constructed — the first-run `onLayoutReady` timer calls through here too.
   *  Before, that timer and this method each did `new WelcomeModal(...).open()`
   *  with no guard, so opening Stashpad within ~2.5s of launch on a fresh vault
   *  put TWO stacked copies of the setup dialog on screen (confirmed live: two
   *  full sets of "Set up later / Set up fresh / Set up with demo content"). */
  showWelcome(opts: { auto?: boolean } = {}): void {
    if (this.welcomeModal) return; // already on screen — don't stack a second
    const modal = new WelcomeModal(this.app, this, { auto: opts.auto === true });
    this.welcomeModal = modal;
    modal.open();
  }

  /** 0.531.0: run `fn` once Obsidian's metadata cache has finished its initial
   *  index — immediately if it already has. Anything that decides "this vault
   *  has no Stashpads" must wait for this, because folder discovery reads note
   *  frontmatter from that cache.
   *
   *  Obsidian exposes no public "indexed" flag. The internals used here exist
   *  in 1.13/1.14 and are feature-detected: `initialized` (initial load + parse
   *  queued; `finished` fires when it flips) and `onCleanCache(cb)` (runs cb once
   *  no parse task is in flight and the link resolver is idle — it can fire
   *  before `initialized`, so it's only asked AFTER). There is NO
   *  `metadataCache.resolved` field — an earlier draft keyed on it and never
   *  waited. If the internals are missing, `fn` runs now (old behaviour), and
   *  a cap means a stuck index can't defer `fn` forever — pass `null` for
   *  work that must NEVER run on a partial index (anything that writes). */
  whenVaultIndexed(fn: () => void, capMs: number | null = 60_000): void {
    const mc = this.app.metadataCache as unknown as Events & {
      initialized?: boolean; onCleanCache?: (cb: () => void) => void;
    };
    let done = false;
    // onCleanCache keeps its callback in Obsidian's own list, which unload
    // can't reach — so a plugin disabled/reloaded mid-index (BRAT update, dev
    // reload) must neuter its callback itself, or the dead instance would still
    // run fn (e.g. open a second Welcome next to the new instance's).
    let dead = false;
    let cap: number | null = null;
    const run = (): void => {
      if (done || dead) return;
      done = true;
      if (cap !== null) { window.clearTimeout(cap); cap = null; }
      fn();
    };
    // Need the functions AND a real boolean `initialized`; otherwise the old
    // behaviour (run now) rather than mis-detecting "indexing forever".
    if (typeof mc.onCleanCache !== "function" || typeof mc.initialized !== "boolean") { run(); return; }
    this.register(() => { dead = true; if (cap !== null) window.clearTimeout(cap); });
    if (capMs !== null) cap = window.setTimeout(run, capMs);
    const afterInit = (): void => mc.onCleanCache!(run);
    if (mc.initialized) { afterInit(); return; }
    // 0.567.0: 'finished' is NOT only the end of the initial index — Obsidian
    // also fires it (debounced `didFinish`) every time the parse queue drains,
    // e.g. after any edit or synced file. Only the one fired by initialize(),
    // right after it sets `initialized = true`, means the index is in.
    const ref = mc.on("finished", () => {
      if (!mc.initialized) return;
      mc.offref(ref);
      afterInit();
    });
    this.registerEvent(ref);
  }

  /** True while Obsidian is still building its initial index of the vault
   *  (false if that can't be determined — see whenVaultIndexed). */
  vaultIndexing(): boolean {
    const mc = this.app.metadataCache as unknown as { initialized?: boolean; isCacheClean?: () => boolean };
    if (typeof mc.isCacheClean !== "function" || typeof mc.initialized !== "boolean") return false;
    return !mc.initialized || !mc.isCacheClean();
  }

  /** Seed the example content into a fresh folder and open it. Used by the
   *  command palette and the empty-state button. Picks a free folder name
   *  rather than merging into an existing Stashpad — the demo is meant to be
   *  explored and thrown away, not mixed into someone's real notes. */
  async createDemoStashpad(): Promise<void> {
    const base = `${DEFAULT_STASHPAD_FOLDER} demo`;
    let folder = base;
    for (let i = 2; await this.app.vault.adapter.exists(folder); i++) folder = `${base} ${i}`;
    try {
      // `made` is always `folder` here (a free top-level name never redirects).
      const { created, folder: made } = await seedDemoContent(this.app, this, folder);
      notify(`Stashpad: created "${made}" with ${created} example notes.`, 8000);
      await this.openFolderInStashpad(made);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      notify(`Stashpad: couldn't create the demo — ${msg}`, 0);
    }
  }

  mintNoteId(): string {
    if (this.usedNoteIds === null) this.rebuildUsedNoteIds();
    const set = this.usedNoteIds!;
    const id = freshId((c) => set.has(c));
    set.add(id); // reserve immediately so a batch of creates can't collide
    return id;
  }

  private rebuildUsedNoteIds(): void {
    const set = new Set<string>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const id = (this.app.metadataCache.getFileCache(f)?.frontmatter as { id?: unknown } | undefined)?.id;
      if (typeof id === "string" && id.trim()) set.add(id.trim());
    }
    this.usedNoteIds = set;
  }

  async onload(): Promise<void> {
    // Deep links, FIRST — before any `await` in this method.
    //
    // A link that cold-starts Obsidian is dispatched as soon as the app has a
    // handler for it, and the app does not wait for plugins. Registering this
    // further down (it used to sit beside the view registrations, ~500 lines and
    // half a dozen awaits later) meant every one of those awaits was a window in
    // which the dispatch found no handler and the link was dropped with no error
    // anywhere — the "sometimes it just doesn't open when Obsidian was closed"
    // report. Nothing here can be made fast enough to win that race reliably, so
    // the fix is to stop racing: claim the action synchronously, and let the
    // handler itself wait for the plugin to be ready (`drainDeepLinks`).
    this.registerObsidianProtocolHandler(STASHPAD_PROTOCOL_ACTION, (params) => {
      this.trace("link:recv", { ready: this.deepLinksReady, folder: params.folder, note: params.note, view: (params as { view?: string }).view, tab: (params as { tab?: string }).tab });
      if (!this.deepLinksReady) { this.pendingDeepLinks.push({ ...params }); this.armDeepLinkWatchdog(); return; }
      void this.handleDeepLink(params);
    });
    // 0.268.9: rotate the previous session's trace FIRST — before settings load,
    // before migrations, before anything can emit a line. This used to sit after
    // several awaits, and the new session's own first flush beat it to the file.
    //
    // Unconditional, because settings aren't loaded yet and the file's existence
    // is the only question that matters: if one is there, it belongs to the run
    // that just ended, and after a force-quit it is the only copy. Whether the
    // user still wants tracing at all is settled below, once settings are read.
    try { await this.rotateTraceFile(); } catch { /* best-effort */ }
    this.traceRotateDone = true;
    this.installErrorCapture();
    this.startStallWatchdog();
    this.installSelectAllProbe();
    this.installStashpadNoteRouter();
    // Keep the dedup-at-creation id index current as files are parsed (our own
    // creates AND notes synced in from other devices). Never removes on delete —
    // a stale id only forces a re-roll, which is safe.
    this.registerEvent(this.app.metadataCache.on("changed", (_file, _data, cache) => {
      const id = (cache?.frontmatter as { id?: unknown } | undefined)?.id;
      if (this.usedNoteIds && typeof id === "string" && id.trim()) this.usedNoteIds.add(id.trim());
    }));
    // Migrate any legacy state from the OLD locations (vault root
    // .stashpad/ and the default plugin-folder data.json) into the
    // NEW private folder under <pluginDir>/.stashpad/. Runs before
    // loadSettings so the data.json move is in place when we read.
    await this.migrateLegacyPaths();
    await this.loadSettings();
    // 0.620.0: the Home marks this device has seen, before any view or
    // background pass asks whether a folder is on the secure hold.
    this.loadHomeMarks();
    // 0.620.1 (Q15-A): folders holding encrypted notes hold by themselves.
    this.registerSealedNoteTracking();
    // 0.620.2: vault changes reach the open secure folders' sessions.
    this.registerSecureSessionEvents();
    this.registerSecureIdleLock();
    // 0.620.1: every plain-file writer (order, sort, snapshot, history, render
    // cache, recovery links, author pages) asks the hold first
    // (src/secure-write-guard.ts). Not removed at unload: a flush during
    // unload must still be refused, and a reload re-evaluates the module.
    setSecureWriteGuard((p) => !!this.secureFolderOf(p));
    // 0.416.0: point the notify() shorthand at the notification log, so every
    // toast routed through it is recorded + persisted (see src/notify.ts).
    setNotifySink(this.notifications);
    // Before perf.enabled is read from it: a diagnostic left on for over a
    // week switches itself back off here.
    await this.expireStaleDiagnostics();
    // 0.609.0 (mobile): layout trace lines (src/layout-probe.ts). Here, after
    // settings are read and stale diagnostics expired, so the probe's "load"
    // snapshot sees the real debugTrace value (before loadSettings it's the
    // defaults, always off). Deferred to layout-ready because it observes the
    // workspace's split containers. If the plugin unloads before that fires,
    // skip it: registering on an unloaded component would leak everything.
    let unloadedBeforeLayout = false;
    this.register(() => { unloadedBeforeLayout = true; });
    this.app.workspace.onLayoutReady(() => {
      if (unloadedBeforeLayout) return;
      this.layoutProbe = installLayoutProbe({
        app: this.app,
        trace: (c, d) => this.trace(c, d),
        isTracing: () => this.settings.debugTrace,
        register: (cb) => this.register(cb),
        registerDomEvent: this.registerDomEvent.bind(this) as never,
      });
    });
    // 0.268.8: move the previous session's trace file aside BEFORE anything
    // starts writing the new one. If that session was force-quit, this is the
    // only surviving copy — rotating rather than overwriting is the whole
    // reason the file is useful. Runs after expireStaleDiagnostics so a trace
    // that just aged out doesn't leave a rotated file nobody asked for.
    // Rotation already happened at the top of onload. All that's left is to
    // clean up when tracing is off, so an install that never uses it (or one
    // whose diagnostic just aged out above) keeps no files around.
    // Clean up when either switch is off, so turning persistence off leaves no
    // file behind for a later session to rotate and hand back.
    // 0.517.2 (perf): in the background rather than awaited — up to four disk
    // round trips that nothing later in onload depends on (same pattern as
    // clearDebugTrace and the trace toggle). Its localStorage clears still run
    // synchronously here, and every await inside it is caught.
    if (!this.settings.debugTrace || !this.settings.debugTracePersist) void this.removeTraceFiles();
    perf.enabled = !!this.settings.enablePerfProfiling;
    this.encryption = new EncryptionService(
      this.app,
      // Merge defaults so a settings blob written by an older (v1) version still
      // satisfies the v2 identity fields (they read as null until set up).
      () => ({ ...defaultEncryptionConfig(), ...(this.settings.encryption ?? {}) }),
      async (cfg) => { this.settings.encryption = cfg; await this.saveSettings(); },
      // 0.617.0: secure folders. The marker lives in the synced per-folder prefs
      // and names the key it belongs to, so a folder whose key was replaced (or a
      // stale marker after a folder was re-created) isn't treated as secure.
      // 0.620.0: or, without a synced marker, the folder's Home mark.
      (folder, keyId) => this.secureMarkerKeyId(folder) === keyId,
    );
    // 0.618.0: typing a secure folder's recovery key to unlock it (a second
    // device, a reinstall) proves the key was saved, so its reminder stops
    // (step-3 Q4-A). Only the password prompts reach this.
    this.encryption.onRecoveryKeyTyped = (folder) => { void markRecoveryKeySaved(this, folder, "checked"); };
    // Load the `.stashkey` index (+ any legacy keyfile folderKeys) into the
    // service's cache. (0.143.0: no vault auto-unlock on load — each folder key
    // auto-unlocks lazily from the keychain the first time its content is accessed,
    // so nothing prompts at startup and it stays seamless.)
    // 0.294.0 (perf): `init()` is now just the (single-file) keyfile load + the
    // parked-material probe. The `.stashkey` walk — an `adapter.list` per vault
    // directory, the priciest startup item on a network share or mobile — is
    // started separately: EARLY (here) when a locked subtree is already
    // registered, because a placeholder is about to want its key; otherwise at
    // layout-ready, off the critical path. Either way it walks every directory,
    // so a `.stashkey` dropped in by sync is still discovered.
    void this.encryption.init().then(() => {
      if ((this.settings.lockedSubtrees ?? []).length) void this.encryption.startStashKeyIndex();
    });
    // 0.139.0: peek auto-re-encrypt scheduler (opt-in; no-ops until a delay is set).
    this.reEncryptScheduler = new ReEncryptScheduler(this);
    this.reEncryptScheduler.start();
    // 0.624.0: live refresh for network drives. The timer starts after layout-ready (below).
    const liveRefresher = new LiveRefresh(this);
    this.liveRefresher = liveRefresher;
    this.register(() => liveRefresher.stop());
    // 0.624.0: a note re-read because it changed on another computer (by live
    // refresh here, or by the Shared Drive Refresh plugin, which fires the same
    // event) is remembered with its text, so this computer never stamps,
    // versions or renames that edit as its own (arrived-elsewhere.ts). Listens
    // whether or not this device's live refresh setting is on.
    const recordArrival = (f: TFile): void => {
      const token = noteArrivalPending(f.path);
      void this.app.vault.cachedRead(f).then((raw) => noteArrived(f.path, raw, token), () => noteArrivalFailed(f.path, token));
    };
    this.registerEvent((this.app.workspace as unknown as Events).on(REREAD_EVENT, (path: unknown, text: unknown) => {
      if (typeof path !== "string") return;
      // Only notes in Stashpad folders: nothing else here stamps or rewrites
      // them, and with Shared Drive Refresh on a whole vault this saves a read
      // of every other changed note.
      const folders = this.discoverStashpadFolders().map((d) => d.replace(/\/+$/, ""));
      const inStashpad = (p: string) => folders.some((d) => d === "" || p.startsWith(d + "/"));
      const target = this.app.vault.getAbstractFileByPath(path);
      if (target instanceof TFile) {
        if (target.extension !== "md" || !inStashpad(target.path)) return;
        // The live refresh sends the text it read from disk in the same step as
        // the re-read: exact, unlike a later read, which could return older
        // text a local save left in Obsidian's cache.
        if (typeof text === "string") noteArrived(target.path, text, noteArrivalPending(target.path));
        else recordArrival(target);
        return;
      }
      // A whole folder arrived (created, moved or renamed on another computer):
      // the event names only the folder, so record every note inside it.
      if (target instanceof TFolder) {
        let n = 0;
        const walk = (folder: TFolder): void => {
          for (const c of folder.children) {
            if (n >= 1000) return;
            if (c instanceof TFolder) walk(c);
            else if (c instanceof TFile && c.extension === "md" && inStashpad(c.path)) {
              n++;
              recordArrival(c);
            }
          }
        };
        walk(target);
      }
    }));
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => renameArrived(oldPath, file.path)));
    // Reconcile the locked-subtree registry from on-disk `.stashmeta` sidecars
    // (recovers placeholder placement after a settings desync or cross-device
    // sync). Deferred to onLayoutReady (below) so it runs AFTER the vault has
    // finished indexing the `.stashenc` blobs — running it during onload once
    // wiped the registry against an empty file index.
    const settingTab = new StashpadSettingTab(this.app, this);
    this.settingTab = settingTab;
    // 0.351.0 (startup): defer REGISTERING the settings tab to onLayoutReady. The
    // declarative base calls getSettingDefinitions() once at registration, which
    // scans the metadata cache (discoverStashpadFolders) to build the search-scope
    // group — pure work the launch critical path doesn't need, and the cache is
    // better-populated a tick later. The tab is still CONSTRUCTED here so
    // this.settingTab is defined for update()/openSettingsPage; only registration
    // (and its definition build) moves off onload.
    this.app.workspace.onLayoutReady(() => this.addSettingTab(settingTab));
    // 0.231.0: getSettingDefinitions() is called ONCE, here at registration,
    // and the result is cached in the tab's `settingItems`. Any definition
    // derived from the VAULT rather than from settings is therefore computed
    // against a metadata cache that has not finished indexing yet — which is
    // how the cross-Stashpad search-scope group baked in "No Stashpads found"
    // permanently (0.229.0 regression: the pre-port code discovered folders
    // inside a lazy render callback, so it never saw the cold cache).
    //
    // update() re-runs getSettingDefinitions() and replaces the cache, so one
    // refresh once the cache is warm is all this needs. Signature-gated so a
    // chatty "resolved" event doesn't rebuild the whole settings tree on every
    // fire, and so a Stashpad created or deleted later is also picked up.
    // 0.291.0 (perf): invalidation for the discoverStashpadFolders() memo.
    // The result is a pure function of (a) the set of vault files — markdown
    // files supply the id/parent/attachments signature, any `.trynalist` file
    // supplies a foreign claim — (b) each markdown file's frontmatter, and
    // (c) `settings.importExcludePrefixes` (handled in saveSettings, and since
    // 0.519.5 in onExternalDataJsonChange for a synced change).
    // Files can only appear/disappear/move via create/delete/rename (a folder
    // rename fires for the folder itself, so a subtree move is covered), and
    // frontmatter can only change via metadataCache "changed". Registered with
    // registerEvent so unload detaches them.
    const dropFolderMemo = () => this.invalidateStashpadFoldersMemo();
    // 0.291.0 (perf): a NEW note in an already-listed folder cannot change the
    // set (the folder is claimed regardless of how many claimants it has), so
    // the hottest event of all — Stashpad creating its own note — keeps the memo
    // warm. Anything else (unknown parent, non-md, .trynalist) drops it.
    this.registerEvent(this.app.vault.on("create", (f) => {
      if (f instanceof TFile && f.extension === "md"
          && (this.memoListsDir(f.parent?.path) || this.memoIgnoresDir(f.parent?.path))) return;
      if (irrelevantFile(f)) return;
      dropFolderMemo();
    }));
    // Only markdown files and `.trynalist` markers feed discovery; sidecars,
    // logs and attachments cannot change it. Folders always invalidate.
    const irrelevantFile = (f: TAbstractFile): boolean =>
      f instanceof TFile && f.extension !== "md" && f.extension !== "trynalist";
    this.registerEvent(this.app.vault.on("delete", (f) => { if (!irrelevantFile(f)) dropFolderMemo(); }));
    // 0.488.0: a deleted folder must un-memoise its bootstrap, or a Stashpad tab
    // opened afterwards would trust `folderInfraReady` and skip re-creating the
    // folder + Home note it needs. Matches on the path itself and on any ancestor,
    // since deleting a parent takes the Stashpad folder with it.
    this.registerEvent(this.app.vault.on("delete", (f) => {
      const p = f.path.replace(/\/+$/, "");
      for (const folder of [...this.folderInfraReady]) {
        if (folder === p || folder.startsWith(`${p}/`)) this.folderInfraReady.delete(folder);
      }
    }));
    // Same for a rename/move: the folder is no longer where the memo says it is.
    this.registerEvent(this.app.vault.on("rename", (_f, oldPath) => {
      const p = String(oldPath).replace(/\/+$/, "");
      for (const folder of [...this.folderInfraReady]) {
        if (folder === p || folder.startsWith(`${p}/`)) this.folderInfraReady.delete(folder);
      }
    }));
    // A rename that keeps the file in the same already-listed folder (the slug
    // rename after every create/edit) cannot change the set either.
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => {
      if (irrelevantFile(f)) return;
      if (f instanceof TFile && f.extension === "md") {
        const oldDir = oldPath.slice(0, Math.max(0, oldPath.lastIndexOf("/")));
        const newDir = f.parent?.path ?? "";
        if (oldDir === newDir && this.memoListsDir(newDir)) return;
      }
      dropFolderMemo();
    }));
    // A frontmatter change in a listed folder is a no-op ONLY while the file
    // still carries a claiming signature (it might otherwise have been the last
    // claimant, so losing the signature must recompute).
    // 0.620.0: a Home note's secure mark (src/secure-home-mark.ts). Its own
    // listener, ahead of the memo's early returns below.
    this.registerEvent(this.app.metadataCache.on("changed", (f, _data, cache) => {
      const fm = cache?.frontmatter;
      if (f.extension === "md" && fm && fm.id === ROOT_ID) this.noteHomeFrontmatter(f, fm);
    }));
    this.registerEvent(this.app.metadataCache.on("changed", (f, _data, cache) => {
      if (f.extension === "md" && this.memoIgnoresDir(f.parent?.path)) return;
      if (f.extension === "md") {
        const claims = StashpadPlugin.isStashpadClaimant(cache?.frontmatter);
        const listed = this.memoListsDir(f.parent?.path);
        if (claims && listed) return;
        // 0.519.5 (perf): the mirror case — a NON-claiming file in an UNLISTED
        // folder can't add that folder, and can't remove it either (it isn't
        // there). This is every save of an ordinary note, which used to cool
        // the memo and hand the next "resolved" a full vault walk. While the
        // memo is cold `listed` is false, but dropping a cold memo is a no-op.
        if (!claims && !listed) return;
      }
      dropFolderMemo();
    }));
    this.app.workspace.onLayoutReady(() => {
      // Anything discovered while the cache was cold was deliberately not
      // memoized; this is the first call that is allowed to memoize.
      this.invalidateStashpadFoldersMemo();
      this.refreshSettingsIfStashpadsChanged();
      this.learnHomeMarksFromCache();   // 0.620.0
      // 0.291.0 (perf): layoutReady does NOT mean the metadata cache has
      // finished indexing, so the FIRST "resolved" after it drops the memo once
      // — that guarantees at least one recompute against a fully-resolved
      // cache, even for files indexed without a "changed" event. Every later
      // "resolved" takes the O(1) no-op path.
      let firstResolved = true;
      this.registerEvent(
        this.app.metadataCache.on("resolved", () => {
          if (firstResolved) { firstResolved = false; this.invalidateStashpadFoldersMemo(); this.learnHomeMarksFromCache(); }
          this.refreshSettingsIfStashpadsChanged();
        }),
      );
    });

    // 0.83.2: load the persisted render cache before views open, so the
    // first cold paint can hit it instead of reading every body over the
    // (possibly slow) drive.
    // 0.294.0 (perf): NOT awaited any more. `load()` deserializes one IndexedDB
    // value holding up to MAX_ENTRIES full note bodies + rendered HTML — tens of
    // MB on a big vault — and blocking onload on it delayed registerView and the
    // first paint by exactly that much. It now runs concurrently; the only
    // consumer that actually needs it (the lazy body render in
    // NoteBodyRenderer.getOrComputeRender) awaits `renderCacheStore.ready`, and
    // every synchronous peek treats "not loaded yet" as a plain miss. `load()`
    // MERGES rather than overwrites, so an entry written while it was in flight
    // (and a tombstone raised while it was in flight) survives it.
    void this.renderCacheStore.load();
    // Evict cache rows when their file goes away — an entry holds the full
    // body + HTML, and after an encryption lock/secure-delete it would be the
    // last readable plaintext copy, sitting in render-cache.json.
    // 0.292.0 (perf): evict() is debounced now, but THIS caller keeps the eager
    // flush — a lock / secure-delete removes the readable file, so the persisted
    // cache row must not survive it even for the debounce window (or a crash /
    // force-quit inside that window). The rename caller below is ordinary
    // invalidation (the file still exists, readable, at its new path), so it
    // rides the debounce. It MOVES the entry rather than dropping it (see
    // RenderCacheStore.rename): the file's content is unchanged by a rename.
    this.registerEvent(this.app.vault.on("delete", (f) => this.renderCacheStore.evict(f.path, { flush: true })));
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => this.renderCacheStore.rename(oldPath, f.path)));
    // 0.605.0: "always keep shared" follows a renamed file or folder.
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => {
      const next = renamedPathList(this.settings.attachmentAlwaysShared ?? [], oldPath, f.path);
      if (next) { this.settings.attachmentAlwaysShared = next; void this.saveSettings(); }
    }));
    // Fork siblings: when a family member is deleted (single / subtree / multi /
    // fork-undo), drop it from every other member's `fork-siblings`. Debounced
    // so a burst of deletes triggers one vault scan. (Renames are handled by
    // Obsidian's own wikilink updater.)
    const pruneForkSiblings = debounce(() => void this.flushForkSiblingPrune(), 250, true);
    this.registerEvent(this.app.vault.on("delete", (f) => {
      if (f instanceof TFile && f.extension === "md") { this.pendingForkDeletes.add(f.basename); pruneForkSiblings(); }
    }));
    // 0.102.x: OKF auto-rebuild — when a note is added/deleted/moved in an OKF
    // folder, refresh that folder's OKF frontmatter + index.md (debounced). Gated
    // through okfActiveFolders so it never runs when OKF is off / for non-OKF /
    // archive folders. Frontmatter writes are "modify" events (not listened here),
    // so this can't loop on its own work; index.md is ignored explicitly.
    // 0.265.0: automatic link previews, when enabled. Both events matter — a
    // note arriving from the share sheet or a sync fires `create`, not
    // `modify`, and that inbound case is the main reason to want this on.
    this.registerEvent(this.app.vault.on("modify", (f) => {
      if (f instanceof TFile && f.extension === "md") this.queueAutoPreview(f);
    }));
    this.registerEvent(this.app.vault.on("create", (f) => {
      if (f instanceof TFile && f.extension === "md") this.queueAutoPreview(f);
    }));
    // 0.283.0 (teams): a note arriving from another teammate (via sync) fires
    // `create`. Notify — desktop + in-app — when it's someone ELSE's note and
    // the folder is one the user follows. Frontmatter isn't parsed synchronously
    // on `create`, so the handler defers + reads the metadata cache.
    this.registerEvent(this.app.vault.on("create", (f) => {
      if (f instanceof TFile && f.extension === "md") this.queueTeamNotify(f);
    }));
    // 0.355.0: re-attach a note's version history when it reappears (restored
    // from the OS trash, or re-synced). trashHistory (on delete) parks the
    // timeline under `<folder>/.stashpad/history/_trashed/`; restoreHistory
    // moves it back — but only if a trashed copy exists AND no active history
    // does, so it's a cheap existence check + no-op in the common case.
    //
    // Startup-storm guard: Obsidian fires `create` for EVERY existing file
    // during initial load. We skip until layoutReady (real user creates fire
    // after), require the note-history feature on, and only touch files that
    // land directly in a discovered Stashpad folder — so a normal create only
    // does one adapter.exists() on `_trashed/<id>.jsonl`. The id comes from the
    // filename (frontmatter isn't parsed synchronously on `create`).
    this.registerEvent(this.app.vault.on("create", (f) => {
      if (!this.app.workspace.layoutReady) return;            // skip the startup flood
      if (!this.settings.enableNoteHistory) return;
      if (!(f instanceof TFile) || f.extension !== "md") return;
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (!dir || !this.discoverStashpadFolders().includes(dir)) return;
      if (this.secureFolderOf(dir)) return;   // 0.618.0: the secure hold
      const id = parseIdFromFilename(f.basename);
      if (id) void this.history.restoreHistory(dir, id);
    }));
    // 0.355.0: opportunistically prune each folder's `_trashed` history holding
    // area once on layout-ready, so it can't grow forever. Best-effort + fully
    // async; gated on the feature being on.
    this.app.workspace.onLayoutReady(() => {
      if (!this.settings.enableNoteHistory) return;
      for (const folder of this.discoverStashpadFolders()) void this.history.pruneTrashedHistory(folder);
    });
    // 0.266.1: a shortcut stub swaps itself for the Stashpad it names.
    // 0.266.1: `active-leaf-change`, NOT `file-open`. Measured with listeners
    // on all three: opening a file raises active-leaf-change and layout-change
    // but never file-open, so a file-open hook did nothing at all. This also
    // hands us the leaf directly, so there is no lookup to get wrong.
    //
    // Terminates on its own: the swapped leaf is a Stashpad view, which fails
    // the markdown test on the re-entrant event.
    // 0.276.0: opt-in "note opened" logging for the activity heatmap's Viewed
    // bucket. Per-file 60s dedupe so re-focusing a tab doesn't spam the log.
    this.registerEvent(this.app.workspace.on("file-open", (file) => {
      if (!this.settings.logNoteOpens) return;
      if (!(file instanceof TFile) || file.extension !== "md" || !this.isStashpadNoteFile(file)) return;
      const now = Date.now();
      if (now - (this.lastOpenLogged.get(file.path) ?? 0) < 60000) return;
      this.lastOpenLogged.set(file.path, now);
      const fmId = this.app.metadataCache.getFileCache(file)?.frontmatter?.id;
      void this.newLog().append({ type: "open", id: typeof fmId === "string" ? fmId : ROOT_ID, payload: { path: file.path } });
    }));
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (!leaf) return;
      const file = (leaf.view as unknown as { file?: TFile }).file;
      if (leaf.view?.getViewType?.() !== "markdown" || !file || file.extension !== "md") return;
      if (!file.path.startsWith(SHORTCUT_DIR + "/")) return;   // cheap reject before reading metadata
      window.setTimeout(() => { void this.openShortcutTarget(leaf, file); }, 0);
    }));
    this.registerEvent(this.app.vault.on("create", (f) => this.onOkfFileEvent(f.path)));
    this.registerEvent(this.app.vault.on("delete", (f) => this.onOkfFileEvent(f.path)));
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => { this.onOkfFileEvent(f.path); this.onOkfFileEvent(oldPath); }));
    // 0.77.1: load the author registry and seed it with the local user.
    await this.authorRegistry.load();
    {
      const id = (this.settings.authorId ?? "").trim();
      if (id) {
        this.authorRegistry.record({
          id,
          name: this.settings.authorName,
          role: this.settings.authorRole,
          department: this.settings.authorDepartment,
        });
      }
    }
    // 0.77.7: backfill the local user's author page into any existing
    // Stashpad folder that lacks it. Deferred + after the metadata cache
    // has settled so folder discovery + the "already has my stub" check
    // are accurate (avoids creating a duplicate before the cache lists
    // the existing one). New folders are seeded at creation time instead.
    // 0.112.0: keep the fast encryption-state index honest — drop a pending blob
    // once the vault indexes it (then getFiles() covers it), and reflect external
    // or synced deletes so a stale pending entry can't falsely report "locked".
    this.registerEvent(this.app.vault.on("create", (f) => { if (f.path.endsWith(".stashenc")) this.pendingEncBlobs.delete(f.path); }));
    this.registerEvent(this.app.vault.on("delete", (f) => { if (f.path.endsWith(".stashenc")) this.pendingEncBlobs.delete(f.path); }));
    this.app.workspace.onLayoutReady(() => {
      // First-run welcome. MUST wait for layout-ready + a settle delay: the
      // gate counts existing Stashpad folders, and discoverStashpadFolders()
      // reads frontmatter from the metadata cache, which isn't populated yet
      // during onload. Asking too early would report zero folders for an
      // existing user and greet them as if they were new.
      // 0.531.0: and wait for the cache's INITIAL INDEX ('resolved'), not just a
      // fixed delay. On a large vault on a network drive — or a coworker's
      // first open of a shared vault, where their own config folder means a
      // cold cache — 2.5 s is nowhere near enough, the existing Stashpads
      // aren't parsed yet, and they were greeted as a new user (with "Set up
      // fresh" a click away from writing into the shared vault).
      this.whenVaultIndexed(() => {
        window.setTimeout(() => {
          if (!shouldShowWelcome(this)) return;
          // 0.484.1: via showWelcome() so the single-instance guard applies — this
          // timer racing a user-initiated open is exactly how two stacked.
          this.showWelcome({ auto: true });
        }, 2500);
        // 0.395.0: a short launch reminder that unsent composer drafts exist (drafts
        // are no longer surfaced in the composer text). Setting-gated; skipped when
        // the welcome modal is showing so a first-run user isn't double-notified.
        // 0.531.0: deferred with the welcome check, which it mirrors — mid-index
        // shouldShowWelcome() can read "no Stashpads" and silently skip it.
        window.setTimeout(() => { if (!shouldShowWelcome(this)) this.maybeShowDraftsReminder(); }, 3200);
      });
      // Vault is fully indexed now — safe to reconcile locked placeholders
      // (drop entries whose blob is truly gone, add cross-device blobs).
      void this.reconcileLockedRegistry();
      // 0.294.0 (perf): the render cache's existence prune, moved off the load
      // path. Deferred well past first paint — it's pure housekeeping (bounding
      // growth), nothing reads its result. It also switches on the lazy
      // per-`get()` prune, which is why it must not run before the vault index
      // is populated: a null lookup then would mean "not indexed yet", and the
      // prune would eat live entries.
      window.setTimeout(() => this.renderCacheStore.pruneMissing(), 5000);
      // 0.294.0 (perf): the `.stashkey` walk (an adapter.list per directory) is
      // deferred to here unless a locked subtree is registered — in which case
      // keys are needed as soon as a placeholder is touched, so it started
      // during onload. Starting twice is a no-op (the second call joins the
      // first). Discovery itself is unchanged: EVERY directory is still walked,
      // so a key dropped in by sync is still found.
      // 0.620.0: remembered Home marks kept only because the key-file index
      // wasn't complete yet are re-judged now (keepHomeMark).
      void this.encryption.whenKeysReady().then(() => this.onKeysIndexedForHold(), () => { /* stays held */ });
      void this.encryption.whenKeysReady().then(async () => {
        // keyfile-removal Phase 3: transparently relocate any legacy keyfile folder
        // keys into per-folder `.stashkey` files (additive; keyfile kept as backup).
        // Chained to the index (it needs a complete one to know what's already
        // migrated); moved here from onload with the walk it depends on.
        try {
          const n = await this.encryption.migrateKeyfileToStashKeys();
          if (n > 0) notify(`Stashpad: moved ${n} folder key${n === 1 ? "" : "s"} to the new per-folder format.`);
        } catch (e) { console.warn("[Stashpad] folder-key migration failed (keyfile still works)", e); }
        // 0.615.0: give every folder key a VISIBLE copy (`_stashpad-key.stashkey`)
        // that Obsidian Sync can carry; it never syncs the hidden `.stashkey`.
        // Copies only: `.stashkey` is read, never changed or removed. After the
        // migration above so legacy keys get their copy in the same start.
        try {
          const r = await this.encryption.backfillKeyCopies();
          if (r.created || r.repaired) this.trace("keys:copies", { created: r.created, repaired: r.repaired });
        } catch (e) { console.warn("[Stashpad] folder key sync copies failed (the .stashkey files are untouched)", e); }
      });
      // 0.136.0/0.137.0: one-time migrations to per-folder archive + trash
      // subfolders, then (B5) prune any zombie legacy entries.
      window.setTimeout(async () => {
        try { await this.migrateArchiveFoldersToSubfolders(); } catch (e) { console.error("[Stashpad] archive migration failed", e); }
        try { await this.migrateDeletedToTrashSubfolders(); } catch (e) { console.error("[Stashpad] trash migration failed", e); }
        void this.pruneZombieArchiveEntries();
        // 0.527.0: one-time quoting of bare all-digit id/parent values.
        // 0.528.2: deferred until the cache has resolved + 2 min (+ foreground on mobile).
        this.scheduleNumericIdQuoteSweep();
      }, 5000);
      // 0.138.0: opt-in nudge — previously-encrypted notes still plaintext.
      window.setTimeout(() => {
        if (!this.settings.reEncryptNudge) return;
        const k = this.reEncryptWatching().length;
        if (k === 0) return;
        const n = new Notice("", 0);
        n.noticeEl.createSpan({ text: `\u{1F513} ${k} previously-encrypted note${k === 1 ? " is" : "s are"} still plaintext. ` });
        const b = n.noticeEl.createEl("button", { text: "Review" });
        b.onclick = () => { n.hide(); void openAggregateView(this, "watch"); };
      }, 8000);
      // 0.600.2: NOT opt-in — a folder that was unlocked to be moved or renamed
      // is reminded about on every start until it is encrypted again or the user
      // says stop (folder gear menu / Encryption settings).
      window.setTimeout(() => remindPendingEncryption(this), 9000);
      // 0.618.0: secure folders whose recovery key wasn't saved yet (§5
      // "Remind me later"). Waits for the key index itself.
      window.setTimeout(() => void remindUnsavedRecoveryKeys(this), 9000);
      // 0.99.19: fire reminders for tasks that came due while Obsidian was
      // closed (delay so the metadata cache is populated), then re-check on an
      // interval so tasks coming due while it's open also surface.
      // 0.295.2 (perf): checkDueReminders used to walk EVERY markdown file and
      // pull its metadata cache on every 5-minute tick. It now scans a
      // maintained `path → dueMs` index instead; the events are attached here
      // (before the first check) and the index is built once, right before that
      // first check, so tasks that came due while Obsidian was closed still fire.
      this.registerDueIndexEvents();
      window.setTimeout(() => { this.rebuildDueIndex(); void this.checkDueReminders(); }, 6000);
      this.registerInterval(window.setInterval(() => void this.checkDueReminders(), 5 * 60 * 1000));
      // 0.295.2: hourly full rebuild as a safety net — it catches anything the
      // incremental events can't see (files indexed before the listener
      // attached, a FOLDER rename that fires one event for the folder rather
      // than one per child, any cache event we don't observe). One walk an hour
      // is a rounding error next to one every five minutes.
      this.registerInterval(window.setInterval(() => this.rebuildDueIndex(), 60 * 60 * 1000));
      // 0.279.17: scheduled obscuring — refresh views when the daily blur window
      // opens/closes or the timezone changes (travel), so a folder set to obscure
      // during set hours actually clears/covers as the hour passes without needing
      // a manual reload. isObscured() reads the schedule live, so this only needs
      // to TRIGGER a re-render at the boundary. Cheap: no work unless it flips.
      this.applyNoteFontScale(); // 0.476.2: seed the note font-scale var on <body> so detail/preview inherit it
      this.checkObscureSchedule(); // seed baseline
      this.registerInterval(window.setInterval(() => this.checkObscureSchedule(), 60 * 1000));
      // 0.469.0: scheduled "tidy tabs" — catch up shortly after launch (fires a
      // run that came due while Obsidian was closed), then poll every 5 min.
      // Both no-op unless a schedule is set; registerInterval auto-clears on
      // unload. The startup delay lets the tab set settle first.
      // 0.485.0: every sweep below is wrapped in `maintenanceAllowed(<id>)`. That
      // returns true unless the user has explicitly opted THAT sweep into the
      // maintenance window, so the default cadences here are unchanged.
      this.setupMaintenanceWindow();
      window.setTimeout(() => { if (this.maintenanceAllowed("scheduledTidy")) void this.maybeRunScheduledTidy(); }, 8000);
      this.registerInterval(window.setInterval(() => { if (this.maintenanceAllowed("scheduledTidy")) void this.maybeRunScheduledTidy(); }, 5 * 60 * 1000));
      // 0.295.2: rediscover `.stashkey` files that arrive AFTER the startup walk.
      // They're dotfiles, so Obsidian's vault fires no create/delete event for
      // them — a folder password set on device A was invisible on device B until
      // a plugin reload. Two triggers, both off the critical path:
      //   • a 10-minute interval (registerInterval → cleaned up on unload);
      //   • the END of a sync burst — metadataCache "resolved" fires continuously
      //     while Sync lands files, so debounce it by 60s and re-walk once after
      //     it settles, which is exactly when a batch of synced keys has landed.
      // The walk is the parallel one from 0.294.0 and publishes on completion
      // (epoch-guarded), so the index is never blanked mid-walk. It also drops a
      // `.stashkey` DELETED on another device, since the new set REPLACES the old.
      // 0.485.0: BOTH stashkey re-walk triggers consult the window. This is the
      // expensive one — one adapter.list per vault DIRECTORY — so it's the whole
      // reason the gate exists. The startup walk in EncryptionService is NOT gated:
      // key discovery must be complete before anything can read an encrypted note.
      this.registerInterval(window.setInterval(() => { if (this.maintenanceAllowed("stashKeyIndex")) void this.encryption.refreshStashKeyIndex(); }, 10 * 60 * 1000));
      let stashKeyRewalkTimer = 0;
      this.register(() => window.clearTimeout(stashKeyRewalkTimer));
      this.registerEvent(
        this.app.metadataCache.on("resolved", () => {
          window.clearTimeout(stashKeyRewalkTimer);
          stashKeyRewalkTimer = window.setTimeout(() => { if (this.maintenanceAllowed("stashKeyIndex")) void this.encryption.refreshStashKeyIndex(); }, 60 * 1000);
        }),
      );
      // 0.615.1: the visible key copy is an ordinary vault file, so Obsidian DOES
      // fire create/modify for it (unlike `.stashkey`). Re-read that folder's key
      // at once, so a password changed on another device takes effect here as soon
      // as its copy lands, not at the next re-walk. One known folder, two small
      // reads; not gated by the maintenance window, since unlock depends on it.
      const onKeyCopy = (file: TAbstractFile): void => {
        if (file instanceof TFile && file.name === KEY_COPY_NAME) void this.encryption.reloadFolderKey(file.parent?.path ?? "");
      };
      this.registerEvent(this.app.vault.on("create", onKeyCopy));
      this.registerEvent(this.app.vault.on("modify", onKeyCopy));
      window.setTimeout(() => { if (this.maintenanceAllowed("authorStubs")) void this.seedLocalAuthorStubsEverywhere(); }, 4000);
      // 0.79.12: register each Stashpad folder's _archive in Obsidian's
      // "Excluded files" so native search / quick switcher / graph / link
      // suggestions de-prioritise the import-originals graveyard.
      window.setTimeout(() => { if (this.maintenanceAllowed("excludedArchives")) this.syncObsidianExcludedArchives(); }, 4500);
      // 0.79.15: arm auto-import only AFTER the startup create-storm has
      // passed (Obsidian replays a create event for every existing file on
      // load). Until armed, enqueue() ignores events — so opening the vault
      // never looks like a mass "drop".
      window.setTimeout(() => this.importService.setArmed(true), 2500);
      window.setTimeout(() => { this.teamNotifyArmed = true; this.startTeamNotifyPoll(); }, 3000);
      // 0.624.0: after the team notifier is armed, so a teammate's note picked
      // up by the first check notifies like any live one.
      window.setTimeout(() => this.liveRefresher?.restart(), 3500);
      // 0.84.11: retroactive auto-import — a startup sweep (after arming) so
      // items added while Obsidian was closed get imported, plus a 5-min
      // interval so external Finder copies that never fired a vault event are
      // eventually caught. Both no-op unless autoImport is on. registerInterval
      // is auto-cleared on unload.
      window.setTimeout(() => { if (this.maintenanceAllowed("autoImport")) void this.runAutoImportSweep(); }, 5000);
      this.registerInterval(window.setInterval(() => { if (this.maintenanceAllowed("autoImport")) void this.runAutoImportSweep(); }, 5 * 60 * 1000));
      // 0.86.3: migrate legacy per-device pinned list → note frontmatter (so
      // pins sync). After the metadata cache has settled so fileForPin resolves.
      window.setTimeout(() => void this.migratePinnedNotesToFrontmatter(), 3000);
      // 0.89.1: if this load follows our update-reload, un-ghost the deferred
      // Stashpad tabs so they render with the fresh code (no blank tabs/buttons).
      window.setTimeout(() => void this.unghostStashpadTabsIfFlagged(), 1200);
    });

    this.registerView(
      STASHPAD_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new StashpadView(leaf, this),
    );
    // 0.74.1: right-sidebar detail panel.
    this.registerView(
      STASHPAD_DETAIL_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new StashpadDetailView(leaf, this),
    );
    // 0.68.0: sidebar panels view (Pinned Notes + future panels).
    this.registerView(
      STASHPAD_PANELS_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new StashpadPanelsView(leaf, this),
    );
    // 0.98.35: encrypted-trash tab (recoverable deleted notes, grouped by origin).
    this.registerView(
      STASHPAD_TRASH_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new StashpadTrashView(leaf, this),
    );
    // Per-folder overhaul (Phase A): on-the-fly "All encrypted" / "All archived"
    // aggregate tabs (read-only list + navigate). The "deleted" aggregate is the
    // trash view above.
    this.registerView(
      STASHPAD_AGGREGATE_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new StashpadAggregateView(leaf, this),
    );
    this.registerView(
      STASHPAD_FOLDER_PANEL_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new StashpadFolderPanelView(leaf, this),
    );
    // 0.364.0: kanban board (property-pivot by color).
    this.registerView(
      STASHPAD_KANBAN_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new StashpadKanbanView(leaf, this),
    );
    // 0.577.0: Focus — today's tasks + pomodoro/stopwatch. The timer lives in
    // the service (status-bar ticker), so it runs with the tab closed.
    this.registerView(
      STASHPAD_FOCUS_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new StashpadFocusView(leaf, this),
    );
    this.focus.init(() => void openFocusView(this));
    // 0.530.0: showcase — a level as one flat review page.
    this.registerView(
      STASHPAD_SHOWCASE_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new StashpadShowcaseView(leaf, this),
    );
    // 0.532.1: per-option reactions / feedback targets follow file renames.
    // After layout-ready: renames fired while the vault is still loading have
    // no cached frontmatter to rewrite against.
    this.app.workspace.onLayoutReady(() => installAttachmentRenameSync(this));
    // 0.315.0: action log + notification history, promoted from modals to tabs.
    this.registerView(
      STASHPAD_LOG_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new StashpadLogView(leaf, this),
    );
    this.registerView(
      STASHPAD_NOTIFICATIONS_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new StashpadNotificationsView(leaf, this),
    );
    // 0.169.0: the "pop out" full-tab host for the Split-note UI (long text / mobile).
    this.registerView(
      WORKBENCH_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new NoteWorkbenchView(leaf),
    );
    // 0.193.0: same idea for the paste-text importer — a long outline is cramped in
    // a modal, so it can pop out into a full tab.
    this.registerView(
      TEXT_IMPORT_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new TextImportView(leaf),
    );
    // 0.216.0: the desktop-app importer gets the same treatment — it takes files
    // and shows a per-file receipt, which needs more room than a modal gives.
    this.registerView(
      APP_IMPORT_VIEW_TYPE,
      (leaf: WorkspaceLeaf) => new AppImportView(leaf),
    );
    // 0.466.0 (/dump): register Stashpad rows as a 'hover-link' source so the
    // core Page Preview plugin shows a note preview on Mod+hover over a row.
    // `defaultMod: true` matches the user's "mod+hover" ask — the preview is
    // gated on the Mod key (and by their Page Preview settings).
    this.registerHoverLinkSource(STASHPAD_HOVER_SOURCE, {
      display: "Stashpad note preview",
      defaultMod: true,
    });
    // Deep links: `obsidian://stashpad?folder=…&note=<id>&run=reveal[,open]`.
    // Routes into the Stashpad view, reveals a note, runs a small macro. See
    // `docs/deep-links-plan.md`. (Obsidian only allows an action under its own
    // scheme, not a custom `stashpad://`.)
    //
    // The HANDLER is registered at the very top of onload — a link can arrive
    // before any of this exists. This is the point where serving one becomes
    // possible: settings are loaded and the Stashpad view type is registered,
    // so `setViewState` has something to mount. Anything that queued in the
    // meantime is replayed here, in arrival order.
    this.drainDeepLinks();
    // …and only then, once a real link has had its chance, the clipboard
    // fallback. The delay is deliberate: a cold-start link is drained above and
    // resolves asynchronously, and probing before it lands would open the
    // clipboard's link alongside it.
    this.app.workspace.onLayoutReady(() => {
      const t = window.setTimeout(() => {
        this.maybeOpenClipboardLink().catch((e) => console.warn("[Stashpad] clipboard link probe failed", e));
      }, 2500);
      this.register(() => window.clearTimeout(t));
    });
    // Deep-link tabs are remembered by reference, so a closed one would keep a
    // detached view (and its render cache) alive. Layout-change is exactly when
    // that becomes true.
    this.registerEvent(this.app.workspace.on("layout-change", () => {
      if (this.deepLinkTabs.size === 0) return;
      const live = new Set(this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE));
      for (const [key, leaf] of this.deepLinkTabs) if (!live.has(leaf)) this.deepLinkTabs.delete(key);
    }));
    // 0.68.1: track the most-recently-active Stashpad leaf so the
    // sidebar panel's Search / Home buttons target the leaf the user
    // last worked in — not "leaves[0]" (= leftmost tab) which has
    // nothing to do with recency.
    this.registerEvent(this.app.workspace.on("active-leaf-change", (leaf) => {
      if (leaf && leaf.view.getViewType() === STASHPAD_VIEW_TYPE) {
        this.lastActiveStashpadLeaf = leaf;
        // 0.208.2: remember the folder you were last actually looking at, so the
        // folder switcher can rank it first. Hooked here rather than at the
        // open() call sites because this fires for EVERY way a folder becomes
        // current — picker, ribbon, deep link, or a tab restored at startup.
        //
        // Deferred a tick on purpose: for a NEWLY opened view this event fires
        // before the view's own onOpen/loadConfig has established noteFolder, so
        // reading it synchronously yields "" and the folder is never recorded.
        // (Caught in testing — lastUsedFolder stayed empty with a view open.)
        window.setTimeout(() => this.recordFolderUsed(((leaf.view as any)?.noteFolder ?? "").trim()), 0);
        // 0.74.1: auto-open the right-sidebar detail panel when the
        // user enters a Stashpad view, if the setting is on AND the
        // panel isn't already open. Defer one tick so the leaf is
        // fully settled before we touch workspace state.
        if (this.settings.autoOpenDetailPanel) {
          const existing = this.app.workspace.getLeavesOfType(STASHPAD_DETAIL_VIEW_TYPE);
          if (existing.length === 0) {
            window.setTimeout(() => { void openStashpadDetailView(this.app); }, 0);
          }
        }
        // Always notify selection listeners when the active leaf
        // becomes a Stashpad — the detail panel needs to refresh to
        // match the new leaf's cursor row even if the leaf was open
        // all along.
        this.notifyStashpadSelectionChanged();
      }
    }));

    // Toggle a body class while a Stashpad view is the active leaf, so
    // CSS can hide Obsidian's mobile toolbar (or other chrome we don't
    // want) only when the user is in a Stashpad. Listens to BOTH the
    // workspace's active-leaf-change (catches tab switching) and our own
    // active-view notifications (catches focus shifts within the view).
    //
    // NOTE (0.51.13): the .stashpad-hide-mobile-toolbar class doesn't
    // appear to actually hide the toolbar on current Obsidian mobile
    // builds — the user-facing setting was removed because flipping it
    // had no observable effect. The body-class toggling is kept so a
    // future fix (CSS targeting the right element, or a different DOM
    // hook entirely) just needs to update styles.css. `.stashpad-active`
    // is still useful on its own as a generic "Stashpad view is focused"
    // marker for other CSS rules.
    const refreshActiveClass = (): void => {
      const v = getActiveView();
      const stashpadActive = !!v
        && this.app.workspace.activeLeaf
        && this.app.workspace.activeLeaf.view === v;
      const wantHide = !!stashpadActive && this.settings.hideMobileToolbarInStashpad;
      document.body.classList.toggle("stashpad-hide-mobile-toolbar", wantHide);
      document.body.classList.toggle("stashpad-active", !!stashpadActive);
    };
    this.register(onActiveViewChange(refreshActiveClass));
    this.registerEvent(this.app.workspace.on("active-leaf-change", refreshActiveClass));

    // 0.61.9: Obsidian popout windows don't automatically inherit
    // plugin stylesheets — opening a Stashpad view in a popout (tiny
    // mode, "open in new window" button, native Obsidian popout) means
    // our CSS rules silently no-op. Clone every <style> tag from the
    // main document into each popout window on open. Also do an
    // immediate pass for popouts that already exist.
    const injectStashpadStyles = (popoutDoc: Document): void => {
      try {
        // Only clone OUR stylesheets — they have hashes Obsidian adds.
        // The cheapest reliable filter: any <style> whose text mentions
        // `.stashpad-` (we use that prefix everywhere).
        const own = Array.from(document.querySelectorAll("style"))
          .filter((s) => (s.textContent ?? "").includes(".stashpad-"));
        for (const s of own) {
          // Skip if already cloned (by data-stashpad attr).
          const id = s.id || "";
          const sel = id ? `style[data-stashpad-source="${id}"]` : null;
          if (sel && popoutDoc.head.querySelector(sel)) continue;
          const clone = popoutDoc.createElement("style");
          if (id) clone.setAttribute("data-stashpad-source", id);
          else clone.setAttribute("data-stashpad-source", "anon");
          clone.textContent = s.textContent ?? "";
          popoutDoc.head.appendChild(clone);
        }
      } catch (e) {
        console.warn("[Stashpad] inject popout styles failed", e);
      }
    };
    this.registerEvent((this.app.workspace as any).on("window-open", (win: any) => {
      const doc = win?.doc ?? win?.win?.document ?? null;
      if (doc) injectStashpadStyles(doc);
    }));

    // 0.93.0: file-explorer context menu → "Open folder in Stashpad", but ONLY
    // for folders that are ALREADY Stashpad folders (have at least one Stashpad
    // note). Lets you jump into an existing Stashpad from the file nav without
    // turning every folder's menu into a Stashpad entry-point.
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof TFolder)) return;
      const path = file.path.replace(/\/+$/, "");
      // "Encrypt with Stashpad" on ANY folder (incl. import-excluded subfolders that
      // aren't surfaced as Stashpad folders) — the entry point for encrypting a
      // folder straight from Obsidian's file explorer.
      menu.addItem((item) => item.setTitle("🔒 Encrypt with Stashpad").setIcon("lock").onClick(() => void this.encryptFolderFromExplorer(path)));
      // Offer "Decrypt with Stashpad" only when this looks like a raw-folder bundle: a
      // `.stashenc` child in a folder that is NOT a Stashpad-notes folder. (A Stashpad
      // folder's `.stashenc` children are locked NOTES, not a bundle — showing Decrypt
      // there would be a confusing no-op.) The menu builder is sync, so we can't read the
      // sidecar kind here; the click handler validates via rawFolderBlobIn. This keeps the
      // 90% case clean — only a fully-locked Stashpad folder (no discoverable notes) could
      // still mis-show it, and the handler no-ops gracefully there.
      const hasBlob = file.children?.some((c) => c instanceof TFile && c.extension === "stashenc");
      if (hasBlob && !this.folderHasStashpadNotes(path)) {
        menu.addItem((item) => item.setTitle("🔓 Decrypt with Stashpad").setIcon("unlock").onClick(() => void this.decryptFolderFromExplorer(path)));
      }
      if (!this.discoverStashpadFolders().includes(path)) return;
      menu.addItem((item) => {
        item
          .setTitle("Open folder in Stashpad")
          .setIcon("layout-list")
          .onClick(() => void this.openFolderInStashpad(path, { folderSwitch: true }));
      });
    }));
    // 0.174.0: "Open in Stashpad" on a non-md ATTACHMENT file — jumps to the
    // Stashpad note that embeds it (picker when several do). Only shows when at
    // least one Stashpad note actually references the file.
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof TFile) || file.extension === "md") return;
      const notes = this.findStashpadNotesEmbedding(file);
      if (notes.length === 0) return;
      menu.addItem((item) => item
        .setTitle(notes.length > 1 ? "Open in Stashpad…" : "Open in Stashpad")
        .setIcon("layout-list")
        .onClick(() => void this.revealAttachmentInStashpad(file, notes)));
    }));
    // Existing popouts at plugin-load time (e.g. after a reload while
    // a tiny window was open) — walk all known windows and inject.
    window.setTimeout(() => {
      try {
        const ws = this.app.workspace as any;
        if (typeof ws.iterateAllLeaves === "function") {
          ws.iterateAllLeaves((leaf: any) => {
            const d = leaf?.view?.containerEl?.ownerDocument;
            if (d && d !== document) injectStashpadStyles(d);
          });
        }
      } catch { /* ignore */ }
    }, 200);
    refreshActiveClass();
    // Re-evaluate when settings change (the toggle could have flipped).
    this.register(() => document.body.classList.remove("stashpad-hide-mobile-toolbar", "stashpad-active"));

    // Mobile: keep two CSS variables on body up to date so the view
    // can reserve the right amount of bottom space:
    //   --stashpad-toolbar-h : measured height of Obsidian's docked
    //                          mobile toolbar (0 when not present).
    //   --stashpad-vv-bottom-gap : difference between window.innerHeight
    //                              and visualViewport.height (the
    //                              keyboard's height when open, 0 when
    //                              closed).
    const vv: VisualViewport | undefined = (window as any).visualViewport;
    const refreshGeometry = (): void => {
      // Toolbar measurement: try a few selectors Obsidian has used.
      const toolbar = document.querySelector(
        ".mobile-toolbar, .mobile-toolbar-container",
      ) as HTMLElement | null;
      const tbH = toolbar && toolbar.isConnected ? toolbar.offsetHeight : 0;
      document.body.style.setProperty("--stashpad-toolbar-h", `${tbH}px`);
      // Keyboard height via visualViewport.
      let kbH = 0;
      if (vv) kbH = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
      document.body.style.setProperty("--stashpad-vv-bottom-gap", `${kbH}px`);
      document.body.classList.toggle("stashpad-keyboard-open", kbH > 100);
      refreshNavbarOverlap(kbH > 100);
    };
    // 0.606.0: how far Obsidian's phone bottom bar (.mobile-navbar) reaches up
    // over the bottom of the workspace. styles.css lifts the composer by this
    // much (+ a small gap) instead of the old hand-tuned 110px, which was
    // ~64px too much under Obsidian 1.15's overlay bar and 144px too much
    // where the bar sits in normal flow (the view already ends above it).
    //   --stashpad-navbar-overlap : px of the workspace the bar covers (0 when
    //                               the bar is in flow; fixed bars overlay).
    //   body.stashpad-has-navbar  : a bar is displayed at all (tablets hide
    //                               it), so CSS knows whether to fall back to
    //                               the bare home-indicator inset.
    // Measured from the bar's RESTING box: the translateY Obsidian applies when
    // it auto-hides the bar on scroll (.is-hidden-nav) is subtracted, so the
    // composer does not jump while the bar slides away and back. Not
    // re-measured while the keyboard is up: the floating bar rides the
    // keyboard then, and the composer drops its lift while focused anyway.
    let lastOverlap = -1;
    let lastHasBar: boolean | null = null;
    let navDisposed = false;
    const refreshNavbarOverlap = (keyboardOpen: boolean): void => {
      // A late timeout (the 250/1000ms passes below, the mode-change re-check)
      // can land after unload; don't re-publish what the cleanup removed.
      if (navDisposed || keyboardOpen) return;
      // visualViewport doesn't always report the keyboard (a webview that
      // resizes itself leaves kbH ~0), so also honour Obsidian's own
      // --keyboard-height, which is what moves the floating bar.
      const obsKb = parseFloat(getComputedStyle(document.body).getPropertyValue("--keyboard-height"));
      if (obsKb > 0) return;
      const bar = document.querySelector(".mobile-navbar") as HTMLElement | null;
      let hasBar = false;
      let overlap = 0;
      if (bar && bar.isConnected) {
        const cs = getComputedStyle(bar);
        if (cs.display !== "none" && bar.offsetHeight > 0) {
          hasBar = true;
          const r = bar.getBoundingClientRect();
          let ty = 0;
          if (cs.transform && cs.transform !== "none") {
            try { ty = new DOMMatrixReadOnly(cs.transform).m42; } catch { ty = 0; }
          }
          const restingTop = r.top - ty;
          // Two lookups, not one selector list: a list returns the first match
          // in DOCUMENT order, which would be the outer .workspace.
          const ws = (document.querySelector(".workspace-split.mod-root")
            ?? document.querySelector(".workspace")) as HTMLElement | null;
          const wsBottom = ws ? ws.getBoundingClientRect().bottom : window.innerHeight;
          overlap = Math.max(0, Math.round(wsBottom - restingTop));
        }
      }
      if (overlap !== lastOverlap) {
        lastOverlap = overlap;
        document.body.style.setProperty("--stashpad-navbar-overlap", `${overlap}px`);
      }
      if (hasBar !== lastHasBar) {
        lastHasBar = hasBar;
        document.body.classList.toggle("stashpad-has-navbar", hasBar);
      }
    };
    this.register(() => {
      navDisposed = true;
      document.body.style.removeProperty("--stashpad-navbar-overlap");
      document.body.classList.remove("stashpad-has-navbar");
    });
    refreshGeometry();
    if (Platform.isMobile) {
      // The bar's mode is a body class Obsidian flips from Settings → Appearance
      // (is-floating-nav / auto-full-screen) or on scroll (is-hidden-nav), with
      // no event. Watch only those classes so our own body-class writes above
      // can't feed back into the observer.
      const NAV_CLASSES = ["is-floating-nav", "auto-full-screen", "is-hidden-nav", "is-phone", "is-tablet"];
      const navSig = (): string => NAV_CLASSES.filter((c) => document.body.classList.contains(c)).join(" ");
      let lastNavSig = navSig();
      const navObserver = new MutationObserver(() => {
        const sig = navSig();
        if (sig === lastNavSig) return;
        lastNavSig = sig;
        refreshGeometry();
        // The bar animates margin/transform for ~0.3s after a mode change.
        window.setTimeout(refreshGeometry, 350);
      });
      navObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
      this.register(() => navObserver.disconnect());
      // The floating bar slides back down when the keyboard closes (a
      // margin-bottom transition); settle on its final position.
      this.registerDomEvent(document, "transitionend", (e: TransitionEvent) => {
        const t = e.target as HTMLElement | null;
        if (t && t.classList && t.classList.contains("mobile-navbar")) refreshGeometry();
      });
    }
    if (vv) {
      vv.addEventListener("resize", refreshGeometry);
      vv.addEventListener("scroll", refreshGeometry);
      this.register(() => {
        vv.removeEventListener("resize", refreshGeometry);
        vv.removeEventListener("scroll", refreshGeometry);
      });
    }
    window.addEventListener("resize", refreshGeometry);
    this.register(() => window.removeEventListener("resize", refreshGeometry));
    // Re-measure on a short interval too — the toolbar may mount AFTER
    // initial onload, and there's no clean event for "Obsidian finished
    // attaching the mobile toolbar." A few RAF/timeout passes catch it.
    window.requestAnimationFrame(refreshGeometry);
    window.setTimeout(refreshGeometry, 250);
    window.setTimeout(refreshGeometry, 1000);

    // 0.208.2: ONE folder-count rule, shared by the ribbon and the open command.
    // They used to disagree — the ribbon showed the picker at >=1 folder while
    // the command only showed it at >=2 — so at exactly one folder the ribbon
    // popped a picker containing a single entry (a modal to choose between one
    // option) while the command just opened it. The fresh-install click was also
    // the only ribbon click that behaved differently from every later one.
    //
    // The rule now, everywhere: 0 → welcome (never silently create), 1 → open it,
    // 2+ → picker. The picker is deliberately kept for 2+ rather than auto-opening
    // the last-used folder, so nothing is opened or converted without being asked;
    // last-used is merely ranked first inside it.
    let entryWaiting = false;
    const openStashpadEntryPoint = (retry = false): void => {
      const folders = this.discoverStashpadFolders();
      // 0.531.0: "no Stashpads yet" is only true once the vault is indexed —
      // mid-index, wait (once) and retry instead of offering to set one up.
      // The retry never waits again: if the 60 s cap fired on a very slow
      // index, it falls through to the auto Welcome (which still steps aside
      // when the Stashpad's notes arrive) instead of re-notifying every minute.
      if (folders.length === 0 && !retry && this.vaultIndexing()) {
        if (entryWaiting) return;
        entryWaiting = true;
        notify("Stashpad: Obsidian is still indexing this vault — opening as soon as it's done.");
        this.whenVaultIndexed(() => { entryWaiting = false; openStashpadEntryPoint(true); });
        return;
      }
      // First contact, not a deliberate "open Help": auto, so the dialog still
      // steps aside if a Stashpad turns up after the index wait / cap.
      if (folders.length === 0) { this.showWelcome({ auto: true }); return; }
      if (folders.length === 1) { void this.openFolderInStashpad(folders[0]); return; }
      this.openFolderPicker();
    };
    // Icon: stacked rectangles, reading as a pile of notes. "list-tree" implied a
    // file-tree, which is the one thing Stashpad's view is not.
    const ribbon = this.addRibbonIcon("square-stack", "Open Stashpad", () => {
      openStashpadEntryPoint();
    });
    ribbon.addEventListener("contextmenu", (evt) => {
      evt.preventDefault();
      this.openFolderPicker();
    });

    // 0.539.0: Obsidian's New tab screen lists "Create new note", "Go to
    // file", … and nothing for Stashpad. Add an "Open Stashpad" row there,
    // running the same entry point as the ribbon. Obsidian has no API for
    // this list and rebuilds it whenever an empty tab opens, so re-check on
    // layout / active-leaf changes and add the row only where it's missing.
    const addEmptyTabAction = (): void => {
      for (const leaf of this.app.workspace.getLeavesOfType("empty")) {
        const list = leaf.view.containerEl.querySelector(".empty-state-action-list");
        if (!list || list.querySelector(".stashpad-empty-tab-action")) continue;
        // Created through the list so it belongs to that window's document
        // (an empty tab can live in a pop-out window).
        // 0.597.0: Obsidian 1.14 rebuilt these rows as icon + label pills
        // (`text-icon-button mod-pill`, an icon span and a label span), and a
        // plain text row stood out as the one without an icon. Copy whichever
        // shape the neighbouring rows use, so older versions keep the old look.
        const modern = !!list.querySelector(".text-icon-button.empty-state-action");
        let row: HTMLElement;
        if (modern) {
          row = list.createDiv({
            cls: "text-icon-button tappable mod-pill empty-state-action stashpad-empty-tab-action",
            attr: { tabindex: "0", role: "button", "aria-label": "Open Stashpad" },
          });
          setIcon(row.createSpan({ cls: "text-button-icon" }), "square-stack"); // the ribbon's icon
          row.createSpan({ cls: "text-button-label", text: "Open Stashpad" });
        } else {
          row = list.createDiv({ cls: "empty-state-action tappable stashpad-empty-tab-action", text: "Open Stashpad" });
        }
        const open = (): void => {
          this.emptyTabTarget = leaf;
          openStashpadEntryPoint();
        };
        row.addEventListener("click", open);
        // The built-in rows are focusable buttons; make Enter / Space work here too.
        row.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(); }
        });
        // Above "Close", like the other open/create actions. (1.14 has no Close
        // row: querySelector returns null and insertBefore appends at the end.)
        list.insertBefore(row, list.querySelector(".mod-close"));
      }
    };
    this.app.workspace.onLayoutReady(addEmptyTabAction);
    this.registerEvent(this.app.workspace.on("layout-change", addEmptyTabAction));
    this.registerEvent(this.app.workspace.on("active-leaf-change", addEmptyTabAction));
    this.register(() => {
      for (const leaf of this.app.workspace.getLeavesOfType("empty")) {
        leaf.view.containerEl.querySelector(".stashpad-empty-tab-action")?.remove();
      }
    });

    // 0.68.1: ribbon icon for the sidebar panels view — installed by
    // default so users discover it without running a command first.
    // The matching command-palette entry still works as a restore
    // path if the user removes the ribbon icon.
    this.addRibbonIcon("panel-left", "Open Stashpad panels (sidebar)", () => {
      void openStashpadPanelsView(this.app);
    });
    // 0.86.1: folder panel ribbon entry — the main way to open it on mobile
    // (commands are buried; the other sidebar panels are reached via ribbon).
    this.addRibbonIcon("folders", "Open Stashpad folder panel (sidebar)", () => {
      void openFolderPanelView(this.app);
    });
    // 0.74.1: right-sidebar detail panel ribbon entry.
    this.addRibbonIcon("panel-right", "Open Stashpad detail panel (right sidebar)", () => {
      void openStashpadDetailView(this.app);
    });
    // 0.329.0: find-in-list ribbon entry. Distinct "list-filter" icon (vs the
    // Search modal's magnifier) — this narrows the CURRENT list in place. Routes
    // through the command so it acts on the active Stashpad view.
    this.addRibbonIcon("list-filter", "Find in Stashpad list (filter current list)", () => {
      (this.app as unknown as { commands?: { executeCommandById?: (id: string) => void } })
        .commands?.executeCommandById?.("stashpad:stashpad-find-in-list");
    });
    // 0.408.0: search ribbon entry — runs the CURRENT search scope (all /
    // in-list / in-parent) on click; right-click cycles the scope. Mirrors the
    // mobile composer search + scope buttons for desktop, where the composer's
    // folder/search nav isn't shown.
    const searchRibbon = this.addRibbonIcon("search", "Stashpad search — click to search (current scope), right-click to change scope", () => {
      (this.app as unknown as { commands?: { executeCommandById?: (id: string) => void } })
        .commands?.executeCommandById?.("stashpad:stashpad-search-scoped");
    });
    searchRibbon.addEventListener("contextmenu", (evt) => {
      evt.preventDefault();
      (this.app as unknown as { commands?: { executeCommandById?: (id: string) => void } })
        .commands?.executeCommandById?.("stashpad:stashpad-cycle-search-scope");
    });
    // 0.330.0: global quick-capture ribbon entry ("zap" — a quick, from-anywhere
    // note into a chosen Stashpad, with drag-drop + attach).
    this.addRibbonIcon("zap", "Stashpad quick capture", () => {
      new QuickCaptureModal(this.app, this).open();
    });
    // 0.274.0: calendar ribbon entry — opens the Due calendar (month grid of
    // notes created / due / linking to each day). Right-click opens the
    // activity heatmap, the log-driven companion.
    const cal = this.addRibbonIcon("calendar", "Open Stashpad due calendar", () => {
      void openAggregateView(this, "calendar");
    });
    cal.addEventListener("contextmenu", (evt) => {
      evt.preventDefault();
      void openAggregateView(this, "heatmap");
    });

    // Shares openStashpadEntryPoint with the ribbon (0.208.2) so the two can't
    // drift apart again.
    this.addCommand({
      id: "stashpad-open",
      name: "Open Stashpad in new tab",
      callback: () => { openStashpadEntryPoint(); },
    });
    // Onboarding, reachable forever — not just on first run. Named with the
    // words someone actually types when they're lost ("getting started",
    // "welcome", "setup") so fuzzy search finds it.
    // 0.209.2: capture the selection pipeline right after a bad Mod+A. Reports
    // through THREE channels on purpose: a Notice (readable immediately, no
    // setup), the clipboard (pasteable into a bug report), and the debug trace
    // (so it lands in the existing Diagnostics copy-out when tracing is on).
    // It mutates nothing, so running it does not disturb the state being
    // diagnosed.
    // Desktop only — checkCallback so it does not appear in the palette on mobile,
    // where showItemInFolder does not exist.
    this.addCommand({
      id: "stashpad-reveal-in-file-manager",
      name: "Reveal selected notes in Finder / file manager",
      checkCallback: (checking: boolean) => {
        if (Platform.isMobile) return false;
        const view = getActiveView();
        if (!view) return false;
        if (!checking) void view.cmdRevealInFileManager();
        return true;
      },
    });
    this.addCommand({
      id: "stashpad-selection-diagnostics",
      name: "Diagnose selection (select-all mismatch)",
      callback: () => {
        const view = getActiveView();
        if (!view) { notify("Open a Stashpad view first, then run this right after the bad selection."); return; }
        const snap = view.selectionDiagnostics();
        const report = JSON.stringify(snap, null, 2);
        this.trace("selection-diagnostics", snap);
        const shortfall = (snap.currentChildren as number) - (snap.actionTargets as number);
        const headline = shortfall > 0
          ? `⚠️ ${snap.actionTargets} of ${snap.currentChildren} listed notes would be acted on (${shortfall} short).`
          : `✅ All ${snap.currentChildren} listed notes are selected and actionable.`;
        const n = new Notice("", 0);
        n.noticeEl.createDiv({ text: headline });
        n.noticeEl.createDiv({ text: `tree ${snap.treeChildrenOfFocus} · list ${snap.currentChildren} · selected ${snap.selectionSize} · targets ${snap.actionTargets}` });
        if ((snap.selectedWithoutFile as number) > 0) {
          n.noticeEl.createDiv({ text: `${snap.selectedWithoutFile} selected note(s) have no file yet — those are dropped by actions.` });
        }
        if ((snap.selectedNotInTree as number) > 0) {
          n.noticeEl.createDiv({ text: `${snap.selectedNotInTree} selected id(s) are no longer in the tree.` });
        }
        // Class, not an inline style: the community-store lint
        // (obsidianmd/no-static-styles-assignment) rejects assigning a literal to
        // element.style, and it is the only such assignment in the codebase — the
        // rest compute their values, which the rule allows.
        const copy = n.noticeEl.createEl("button", { text: "Copy full report", cls: "mod-cta stashpad-diag-copy-btn" });
        copy.addEventListener("click", () => {
          void writeClipboardText(report).then(() => new Notice("Selection report copied.", 3000));
        });
      },
    });
    // 0.538.0: same report as the empty page's "Copy diagnostic report" button,
    // for when the list is wrong but not completely empty.
    this.addCommand({
      id: "stashpad-copy-empty-folder-report",
      name: "Diagnostics: copy missing / empty folder report",
      callback: () => {
        const view = getActiveView();
        if (!view) { notify("Open the Stashpad folder that looks wrong first, then run this."); return; }
        void view.copyEmptyFolderReport();
      },
    });
    this.addCommand({
      id: "stashpad-welcome",
      name: "Getting started (welcome / setup)",
      callback: () => this.showWelcome(),
    });
    this.addCommand({
      id: "stashpad-create-demo",
      name: "Create example (demo) content in a new Stashpad",
      callback: () => { void this.createDemoStashpad(); },
    });
    this.addCommand({
      id: "stashpad-reveal",
      name: "Reveal or open Stashpad",
      callback: () => void this.activateView({ reveal: true }),
    });
    // 0.95.3: bounce focus between the Stashpad side panels and your work.
    // Layout-independent (no left/right/up/down geometry): "focus tab" snaps to
    // the Stashpad tab you were last in; "focus panel" reveals the folder panel.
    this.addCommand({
      id: "stashpad-focus-last-tab",
      name: "Focus last Stashpad tab",
      callback: () => void this.focusLastStashpadTab(),
    });
    this.addCommand({
      id: "stashpad-focus-folder-panel",
      name: "Focus folder panel",
      callback: () => void this.focusFolderPanel(),
    });
    // (0.135.0: the "Lock encryption (forget password)" command is removed along
    // with the settings "Lock now" buttons and the idle auto-lock — the session
    // key now simply lives until Obsidian closes.)

    const call = (method: string, ...args: unknown[]) => {
      const v = getActiveView();
      // 0.522.0: a tab on a folder that can't be a Stashpad runs no view
      // commands (paste, import, …) — they would write notes into it.
      const blocked = v?.nestBlockHere?.() as NestVerdict | null | undefined;
      if (blocked) { this.explainNestBlock(blocked); return; }
      // 0.618.0: nor on a secure folder (open, locked or on the hold), apart
      // from the few commands that touch no plain note or file (0.620.6).
      const hold = v?.secureHoldHere?.() as string | null | undefined;
      const route = hold ? SECURE_METHOD_ROUTES.get(method) : undefined;
      if (hold && route && v && typeof v.secureListCommand === "function") { v.secureListCommand(route); return; }
      if (hold && !SECURE_ALLOWED_METHODS.has(method)) {
        notify(`“${hold.split("/").pop() || hold}” is a secure folder. That command isn't available in it yet.`);
        return;
      }
      if (v && typeof v[method] === "function") v[method](...args);
    };

    this.addCommand({
      id: "stashpad-toggle-split",
      name: "Toggle split-on-newlines",
      callback: () => call("toggleSplit"),
    });
    // 0.620.6: secure folders step 4b, commit 7.
    this.addCommand({
      id: "stashpad-lock-secure-folder",
      name: "Lock this secure folder",
      callback: () => call("cmdLockSecureFolder"),
    });
    this.addCommand({
      id: "stashpad-lock-all-secure-folders",
      name: "Lock all secure folders",
      callback: async () => {
        const open = [...this.secureSessions.keys()];
        if (!open.length) { notify("No secure folder is open."); return; }
        // Locked by the person: each folder's tabs show Locked, not a quiet reopen.
        for (const f of open) this.setSecureLockedHere(f, true);
        await this.lockAllSecureFolders();
        notify(open.length === 1 ? "Locked 1 secure folder." : `Locked ${open.length} secure folders.`);
      },
    });
    this.addCommand({
      id: "stashpad-fork-version",
      name: "Fork as a version (alternate draft in this sheet)",
      callback: () => call("cmdForkVersion"),
    });
    this.addCommand({
      id: "stashpad-mark-version-final",
      name: "Mark version as final (sheet)",
      callback: () => call("cmdMarkVersionFinal"),
    });
    // 0.214.0: the deliberate cross-vault copy/cut. Plain copy/cut no longer
    // builds the payload, so these are how notes travel between vaults. Paste
    // deliberately has NO counterpart command — cmdPasteNotes already detects a
    // cross-vault payload on the clipboard and routes to it, so Mod+V covers
    // both cases and a second command would just be a redundant door.
    this.addCommand({
      id: "stashpad-copy-for-other-vault",
      name: "Copy for another vault (cross-vault copy)",
      callback: () => call("cmdCopyForOtherVault"),
    });
    this.addCommand({
      id: "stashpad-cut-for-other-vault",
      name: "Cut for another vault (cross-vault move)",
      callback: () => call("cmdCutForOtherVault"),
    });
    this.addCommand({
      id: "stashpad-command-palette",
      name: "Command palette (Stashpad only)",
      callback: () => call("openStashpadCommandPalette"),
    });
    this.addCommand({
      id: "stashpad-lock-selection",
      name: "Encrypt (lock) selection (notes + children)",
      callback: () => call("cmdLockSelection"),
    });
    this.addCommand({
      id: "stashpad-lock-selection-hide-name",
      name: "Encrypt (lock) selection + hide filename (override folder setting)",
      callback: () => call("cmdLockSelectionHideName"),
    });
    this.addCommand({
      id: "stashpad-unlock-all",
      name: "Decrypt (unlock) locked notes in view",
      callback: () => call("cmdUnlockAll"),
    });
    this.addCommand({
      id: "stashpad-unlock-all-vault",
      name: "Decrypt (unlock) ALL locked notes in the vault",
      callback: () => void this.unlockAllInVault(),
    });
    // 0.99.0: note clipboard — copy/cut/paste of note blocks.
    this.addCommand({
      id: "stashpad-copy-notes",
      name: "Copy notes (note clipboard — paste to duplicate)",
      callback: () => call("cmdCopyNotes"),
    });
    this.addCommand({
      id: "stashpad-cut-notes",
      name: "Cut notes (paste in list to move, in composer to extract text)",
      callback: () => call("cmdCutNotes"),
    });
    this.addCommand({
      id: "stashpad-paste-notes",
      name: "Paste notes (from the note clipboard)",
      callback: () => call("cmdPasteNotes"),
    });
    this.addCommand({
      id: "stashpad-move-to-archive",
      name: "Move selection to archive",
      callback: () => call("cmdMoveToArchive"),
    });
    this.addCommand({
      id: "stashpad-encrypt-delete",
      name: "Encrypt (lock) & delete selection (to encrypted trash)",
      callback: () => call("cmdEncryptDelete"),
    });
    this.addCommand({
      id: "stashpad-delete-unencrypted",
      name: "Delete selection to Obsidian's trash (unencrypted)",
      callback: () => call("cmdDeleteUnencrypted"),
    });
    this.addCommand({
      id: "stashpad-restore-trash",
      name: "Open aggregated Trash view",
      callback: () => this.openEncryptedTrash(),
    });
    // (0.618.0: the 0.617.0 developer command "create a test secure folder" is
    // gone: the folder picker's "Create “X” as a secure folder" replaces it.)
    // Per-folder overhaul (Phase A): the on-the-fly aggregate tabs.
    this.addCommand({
      id: "stashpad-open-all-encrypted",
      name: "Open aggregated Encrypted notes view",
      callback: () => void openAggregateView(this, "encrypted"),
    });
    this.addCommand({
      id: "stashpad-open-all-archived",
      name: "Open aggregated Archived view",
      callback: () => void openAggregateView(this, "archived"),
    });
    // 0.126.1: tasks as a full tab too (alongside the sidebar panel + review modal).
    this.addCommand({
      id: "stashpad-open-all-tasks",
      name: "Open aggregated Tasks view",
      callback: () => void openAggregateView(this, "tasks"),
    });
    // 0.273.0: the master index — every note across every folder, with facet
    // filters (author / tag / color / attachments / imported / links / search).
    this.addCommand({
      id: "stashpad-open-all-notes",
      name: "Open aggregated All notes view (master index / database)",
      callback: () => void openAggregateView(this, "index"),
    });
    // 0.364.0: kanban board — pivot the ACTIVE folder's notes into columns by
    // color (drag a card to recolor). Falls back to the whole vault if no
    // Stashpad folder is active.
    this.addCommand({
      id: "stashpad-open-kanban",
      name: "Open kanban board (columns by color)",
      callback: () => void openKanbanView(this, this.activeStashpadFolder()),
    });
    // 0.530.0: showcase — the active Stashpad view's CURRENT LEVEL as one flat
    // page (big images/PDFs, per-option reactions, a feedback column).
    this.addCommand({
      id: "stashpad-open-showcase",
      name: "Open showcase (page view with feedback) for this level",
      callback: () => void this.openShowcaseForActiveLevel(),
    });
    // 0.577.0: Focus view + timer controls (plugin-level: no Stashpad tab needed).
    this.addCommand({
      id: "stashpad-open-focus",
      name: "Open Focus view (today's tasks, pomodoro / time tracking)",
      callback: () => void openFocusView(this),
    });
    this.addCommand({
      id: "stashpad-focus-toggle-timer",
      name: "Focus: start / pause the timer",
      checkCallback: (checking) => {
        if (!this.focus.state) return false;
        if (!checking) void this.focus.toggle();
        return true;
      },
    });
    this.addCommand({
      id: "stashpad-focus-stop-timer",
      name: "Focus: stop the timer (logs the time so far)",
      checkCallback: (checking) => {
        if (!this.focus.state) return false;
        if (!checking) void this.focus.stop();
        return true;
      },
    });
    // 0.273.1: each task as a created→completed span on a time axis.
    this.addCommand({
      id: "stashpad-open-task-timeline",
      name: "Open aggregated Task timeline view (created → completed spans)",
      callback: () => void openAggregateView(this, "timeline"),
    });
    // 0.274.0: due calendar — a month grid of notes by created/due/linked day
    // (same membership rule as the main view's day filter).
    this.addCommand({
      id: "stashpad-open-due-calendar",
      name: "Open aggregated Due calendar view (month grid by day)",
      callback: () => void openAggregateView(this, "calendar"),
    });
    // 0.274.0: activity heatmap — GitHub-style per-day action counts from the log.
    this.addCommand({
      id: "stashpad-open-activity-heatmap",
      name: "Open aggregated Activity heatmap view (per-day action counts)",
      callback: () => void openAggregateView(this, "heatmap"),
    });
    // 0.138.0: re-encrypt sweep — the review view + the one-modal batch command.
    this.addCommand({
      id: "stashpad-open-watchlist",
      name: "Open aggregated Previously encrypted view",
      callback: () => void openAggregateView(this, "watch"),
    });
    // 0.301.0: one searchable modal listing every Stashpad view / launcher —
    // fuzzy-jump to any of them without hunting the ribbon or sidebar. Each row
    // delegates to that view's existing opener command, so nothing here
    // reimplements view creation. Plugin-level (no active view required), so a
    // plain addCommand — the user assigns a hotkey on Obsidian's Hotkeys page.
    this.addCommand({
      id: "stashpad-save-view",
      name: "Save current view (folder + filters)…",
      callback: () => this.saveCurrentView(),
    });
    this.addCommand({
      id: "stashpad-open-view-launcher",
      name: "Launch view (jump to a Stashpad view)",
      callback: () => new ViewLauncherModal(this.app, this).open(),
    });
    this.addCommand({
      id: "stashpad-encrypt-applicable",
      name: "Encrypt (lock) everything applicable (re-encrypt sweep)",
      callback: () => void this.encryptEverythingApplicable(),
    });
    this.addCommand({
      id: "stashpad-encrypt-all-now",
      name: "Encrypt everything now (one-click, blocking)",
      callback: () => void this.encryptAllNow(),
    });
    // (0.143.0: the "Encrypt existing Obsidian trash" command is gone with the
    // vault-DEK trash sweep — encryption is per-folder now.)
    this.addCommand({
      id: "stashpad-close-duplicate-tabs",
      name: "Close duplicate & orphaned Stashpad tabs (tidy up)",
      callback: () => void this.closeDuplicateStashpadTabs(),
    });
    // 0.77.8: claim authorship retroactively (for notes created before the
    // user set their author name). Author-only variants only fill blank
    // author fields; the "+ contributor" variants also add the user as a
    // contributor to notes someone else already authored. All undoable.
    this.addCommand({
      id: "stashpad-claim-selected-author",
      name: "Claim authorship of selected notes",
      callback: () => call("claimSelectedAsAuthor"),
    });
    this.addCommand({
      id: "stashpad-claim-folder-author",
      name: "Claim authorship of all unauthored notes in this folder",
      callback: () => call("claimFolderAsAuthor"),
    });
    this.addCommand({
      id: "stashpad-claim-selected-contributor",
      name: "Claim selected notes (author if unowned, else add me as contributor)",
      callback: () => call("claimSelectedWithContributor"),
    });
    this.addCommand({
      id: "stashpad-claim-folder-contributor",
      name: "Claim all notes in this folder (author if unowned, else add me as contributor)",
      callback: () => call("claimFolderWithContributor"),
    });
    this.addCommand({
      id: "stashpad-pick-destination",
      name: "Pick destination for next note",
      callback: () => call("openDestinationPicker"),
    });
    this.addCommand({
      id: "stashpad-search",
      name: "Search Stashpad notes",
      callback: () => call("openSearchModal"),
    });
    // 0.506.0: manual duplicate check — search with the current composer draft.
    this.addCommand({
      id: "stashpad-check-duplicates",
      name: "Check for duplicate notes (search with current draft)",
      callback: () => call("cmdCheckDuplicates"),
    });
    // 0.329.0: find-in-list — incremental type-to-filter of the current list,
    // distinct from the global Search modal above.
    this.addCommand({
      id: "stashpad-find-in-list",
      name: "Find in list (filter the current list)",
      callback: () => call("toggleFindInList"),
    });
    // 0.330.0: global quick-capture — plugin-level, works from ANYWHERE in
    // Obsidian (no Stashpad view required), which is the whole point.
    this.addCommand({
      id: "stashpad-quick-capture",
      name: "Quick capture (new note into a Stashpad)",
      callback: () => { new QuickCaptureModal(this.app, this).open(); },
    });
    // 0.335.0: clear every filter chip (tag / color / time / date / author /
    // imported) for the current folder.
    this.addCommand({
      id: "stashpad-reset-filters",
      name: "Reset filters (clear all chips)",
      callback: () => call("resetFilters"),
    });
    // 0.337.0: per-note version history (timeline / diff / restore).
    this.addCommand({
      id: "stashpad-view-history",
      name: "View note edit history (past versions)",
      callback: () => call("cmdViewHistory"),
    });
    // 0.351.0: folder-level "who last saved each note" overview, grouped by person.
    this.addCommand({
      id: "stashpad-folder-saved-by-person",
      name: "Folder: who last saved each note (by person)",
      callback: () => call("cmdFolderSavedByPerson"),
    });
    // 0.342.0: folder-based cross-vault transfer is folder-FIRST inside the
    // existing "Copy for another vault" / paste doors (with zip fallback) — no
    // separate command needed.
    this.addCommand({
      id: "stashpad-search-in-parent",
      name: "Search in current parent",
      callback: () => call("openSearchInParentModal"),
    });
    this.addCommand({
      id: "stashpad-move-picker",
      name: "Move selection (picker)",
      callback: () => call("cmdMovePicker"),
    });
    this.addCommand({
      id: "stashpad-merge",
      name: "Merge selection",
      callback: () => call("cmdMerge"),
    });
    this.addCommand({
      id: "stashpad-merge-with",
      name: "Merge with… (search for a note to merge the selection into)",
      callback: () => call("cmdMergeWith"),
    });
    this.addCommand({
      id: "stashpad-merge-into-parent",
      name: "Merge into parent (fold this note into its parent note)",
      callback: () => call("cmdMergeWithParent"),
    });
    this.addCommand({
      id: "stashpad-copy",
      name: "Copy selection",
      callback: () => call("cmdCopy"),
    });
    this.addCommand({
      id: "stashpad-link-previews-selection",
      name: "Add link previews to the selected note(s)",
      callback: () => {
        const v = getActiveView();
        const targets: TFile[] = (v?.getActionTargets?.() ?? [])
          .map((n: { file?: TFile | null }) => n.file)
          .filter((f: TFile | null | undefined): f is TFile => !!f);
        void this.addLinkPreviews(targets);
      },
    });
    this.addCommand({
      id: "stashpad-link-previews-refresh",
      name: "Refresh link previews on the selected note(s) (overwrites)",
      callback: () => {
        const v = getActiveView();
        const targets: TFile[] = (v?.getActionTargets?.() ?? [])
          .map((n: { file?: TFile | null }) => n.file)
          .filter((f: TFile | null | undefined): f is TFile => !!f);
        void this.addLinkPreviews(targets, { force: true });
      },
    });
    // 0.267.6: a panic switch needs to be reachable in one action, not four
    // taps into settings — that is the whole point of it.
    //
    // TWO commands rather than one toggle, deliberately. Under the
    // circumstances this exists for (someone walked up, you handed your phone
    // over) a toggle bound to a hotkey can UNCOVER everything on a second
    // press, which is the one outcome that must not be one keystroke away.
    // "Cover" is therefore idempotent: pressing it again does nothing.
    // 0.267.11: the diagnostics you actually reach for mid-repro, as commands.
    //
    // Copy and Clear existed only as buttons in Settings, four taps away — and
    // the moment you want them is the moment you have just reproduced
    // something, when leaving the view to go find them is when the state you
    // captured gets buried under the renders that opening settings causes.
    this.addCommand({
      id: "stashpad-snapshot-settings-window",
      name: "Diagnostics: snapshot the settings window (run it WHILE settings is unresponsive)",
      callback: () => {
        const snap = this.snapshotSettingsWindow();
        this.trace("settings:snapshot", snap);
        const text = JSON.stringify(snap, null, 1);
        navigator.clipboard.writeText(text).then(
          () => new Notice("Settings snapshot copied — paste it into the bug report."),
          () => new Notice("Snapshot recorded to the debug trace (clipboard unavailable)."),
        );
      },
    });
    this.addCommand({
      id: "stashpad-copy-debug-trace",
      name: "Diagnostics: copy debug trace to clipboard",
      callback: () => {
        const text = this.getDebugTrace();
        if (!text) { notify("Debug trace is empty — turn it on and reproduce the issue first."); return; }
        navigator.clipboard.writeText(text).then(
          () => new Notice(`Debug trace copied (${text.split("\n").length} lines).`),
          () => new Notice("Couldn't access the clipboard."),
        );
      },
    });
    // 0.268.8: the buffer is memory-only, so a bug that HANGS the window and
    // forces a kill takes the trace with it. The flush-to-disk copy survives
    // that; this is how you get it back after restarting.
    this.addCommand({
      id: "stashpad-copy-previous-debug-trace",
      name: "Diagnostics: copy debug trace from the PREVIOUS session (after a crash or force-quit)",
      callback: () => {
        void this.getPreviousTrace().then((text) => {
          if (!text) {
            notify("No trace from a previous session. One is kept only while BOTH the debug trace and \"Save the debug trace to disk\" are switched on.");
            return;
          }
          navigator.clipboard.writeText(text).then(
            () => new Notice(`Previous session's trace copied (${text.split("\n").length} lines).`),
            () => new Notice("Couldn't access the clipboard."),
          );
        });
      },
    });
    this.addCommand({
      id: "stashpad-copy-captured-errors",
      name: "Diagnostics: copy captured errors to clipboard",
      callback: () => {
        void this.getCapturedErrors().then((text) => {
          if (!text) { notify("No captured errors — nothing has thrown. 🎉"); return; }
          navigator.clipboard.writeText(text).then(
            () => new Notice(`Captured errors copied (${text.split("\n").length} lines).`),
            () => new Notice("Couldn't access the clipboard."),
          );
        });
      },
    });
    this.addCommand({
      id: "stashpad-clear-captured-errors",
      name: "Diagnostics: clear captured errors",
      callback: () => { void this.clearCapturedErrors().then(() => new Notice("Captured errors cleared.")); },
    });
    this.addCommand({
      id: "stashpad-clear-debug-trace",
      // 0.288.0: this clears BOTH diagnostics collections — the debug trace and
      // the performance profile — so a fresh reproduction starts from a clean
      // slate in one command. Name reflects that both are cleared.
      name: "Diagnostics: clear debug trace + performance profile",
      callback: () => {
        this.clearDebugTrace();
        perf.reset();
        notify("Debug trace and performance profile cleared.");
      },
    });
    this.addCommand({
      id: "stashpad-toggle-debug-trace",
      name: "Diagnostics: turn the debug trace on / off",
      callback: () => {
        this.settings.debugTrace = !this.settings.debugTrace;
        this.stampDiagnostic("trace", this.settings.debugTrace);
        void this.saveSettings();
        // Switching it off removes the on-disk copies as well, so turning the
        // diagnostic off actually turns it off rather than leaving a file behind.
        if (!this.settings.debugTrace) void this.removeTraceFiles();
        // 0.546.3: only claim "saved to disk" when it is. Disk copies need the
        // separate debugTracePersist setting (default OFF — it writes about once
        // a second); the notice used to promise survival of a force-quit either
        // way, so a trace was lost exactly when it mattered.
        notify(!this.settings.debugTrace
          ? "Debug trace OFF."
          : this.settings.debugTracePersist
            ? "Debug trace ON — reproduce the issue, then copy the trace. It's also saved to disk, so it survives a force-quit."
            : "Debug trace ON — reproduce the issue, then copy the trace. Kept in memory only: a force-quit loses it. To keep it through a crash or force-quit, also turn on Settings → Stashpad → Diagnostics → \"Save the debug trace to disk\".",
          // The memory-only notice carries an instruction — give it time to read.
          this.settings.debugTrace && !this.settings.debugTracePersist ? 10_000 : {});
      },
    });
    this.addCommand({
      id: "stashpad-measure-scroll",
      name: "Diagnostics: measure scroll performance (writes to the debug trace)",
      callback: () => call("cmdMeasureScrollPerf"),
    });
    this.addCommand({
      id: "stashpad-obscure-everything",
      name: "Cover every note everywhere (global \u2014 visual only)",
      callback: () => {
        void this.setObscureAll(true);
        notify("Stashpad: global cover ON \u2014 every note is covered. Tap one to peek at it.", 5000);
      },
    });
    this.addCommand({
      id: "stashpad-unobscure-everything",
      name: "Uncover every note everywhere (global \u2014 visual only)",
      callback: () => {
        void this.setObscureAll(false);
        notify("Stashpad: global cover OFF \u2014 notes covered individually stay covered.", 5000);
      },
    });
    this.addCommand({
      id: "stashpad-create-folder-shortcuts",
      name: "Create quick-switcher shortcuts for every Stashpad folder",
      callback: () => { void this.createFolderShortcuts(); },
    });
    this.addCommand({
      id: "stashpad-link-previews-backfill",
      name: "Backfill link previews across every Stashpad folder",
      callback: () => { void this.backfillLinkPreviews(); },
    });
    this.addCommand({
      id: "stashpad-copy-tree",
      name: "Copy focused subtree",
      // 0.259.0: was wired to cmdCopyTree, which copies the SELECTION — so this
      // command never did what its name said.
      callback: () => call("cmdCopyFocusedSubtree"),
    });
    // 0.366.0: the ACTUAL "Copy tree" (selection + everything nested under it) —
    // the thing bound to Y — had NO palette command since 0.259.0 renamed the id
    // above to "Copy focused subtree". So "Copy tree" was unsearchable in the
    // command list / Hotkeys even though its binding worked. Register it under a
    // fresh id (the old one is taken by focused-subtree).
    this.addCommand({
      id: "stashpad-copy-tree-selection",
      name: "Copy tree (selection + everything nested)",
      callback: () => call("cmdCopyTree"),
    });
    // 0.279.9: on-demand indent-safe copy — always uses the [L1]/[L2] level-marker
    // format regardless of the "Indent-safe copy" setting. Bindable via Obsidian's
    // Hotkeys page. Copies the SELECTION's subtree(s), like Copy tree.
    this.addCommand({
      id: "stashpad-copy-tree-level-markers",
      name: "Copy tree with level markers (indent-safe)",
      callback: () => call("cmdCopyTreeLevelMarkers"),
    });
    // 0.280.0 (teams): emoji reactions
    this.addCommand({
      id: "stashpad-react",
      name: "React to note (emoji)",
      callback: () => call("cmdReact"),
    });
    // 0.281.0 (teams): reply to a note
    this.addCommand({
      id: "stashpad-reply",
      name: "Reply to note",
      callback: () => call("cmdReply"),
    });
    // 0.184.0: dismiss every visible notification toast at once (handy when a batch
    // of due reminders / messages stacks up).
    this.addCommand({
      id: "stashpad-dismiss-notifications",
      name: "Dismiss all notifications",
      callback: () => {
        const notices = Array.from(document.querySelectorAll(".notice"));
        for (const n of notices) n.parentElement?.removeChild(n);
        notify(notices.length ? `Dismissed ${notices.length} notification${notices.length === 1 ? "" : "s"}.` : "No notifications to dismiss.");
      },
    });
    // 0.185.0: re-fire reminders for every incomplete, past-due task assigned to
    // you — pops your task backlog up again on demand (ignores the once-only dedup).
    this.addCommand({
      id: "stashpad-resend-reminders",
      name: "Re-show pending notifications (resend / redisplay reminders for incomplete due tasks)",
      callback: () => void this.resendDueReminders(),
    });
    // 0.305.0: run the full due-task sweep on demand — fires reminders AND the
    // auto-complete / auto-fail resolutions immediately, instead of waiting for
    // the 5-minute interval. Handy for verifying an "Auto-fail if overdue" task.
    this.addCommand({
      id: "stashpad-run-due-checks",
      name: "Run due-task checks now (reminders + auto-complete + auto-fail)",
      callback: () => { this.rebuildDueIndex(); void this.checkDueReminders(); },
    });
    // 0.192.0: paste-text importer (replaces the standalone Stashpad Importer web app).
    this.addCommand({
      id: "stashpad-import-text",
      name: "Import pasted text into Stashpad (paste → nested notes)…",
      callback: () => call("cmdImportText"),
    });
    // 0.216.0: importer for data extracted from the dead Stashpad desktop app.
    this.addCommand({
      id: "stashpad-import-app",
      name: "Import from the Stashpad app (migrate notes.json export)…",
      callback: () => call("cmdImportStashpadApp"),
    });
    this.addCommand({
      id: "stashpad-skip-occurrence",
      name: "Skip repeating task to its next occurrence",
      callback: () => call("cmdSkipOccurrence"),
    });
    this.addCommand({
      id: "stashpad-copy-link",
      name: "Copy Stashpad link (deep link / URL) to note",
      callback: () => call("cmdCopyStashpadLink"),
    });
    // 0.533.0: the link for the TAB in front — a Showcase level, a board, the
    // tasks/calendar/… aggregates, trash, log, notifications, or the note list.
    this.addCommand({
      id: "stashpad-copy-tab-link",
      name: "Copy Stashpad link to this tab (Showcase, board, tasks, …)",
      checkCallback: (checking) => {
        const leaf = this.app.workspace.getMostRecentLeaf();
        if (!this.linkForLeaf(leaf)) return false;
        if (!checking) void this.copyLinkForLeaf(leaf);
        return true;
      },
    });
    this.addCommand({
      id: "stashpad-open-link",
      name: "Open Stashpad link (paste a deep link / URL)",
      callback: () => this.openDeepLinkModal(),
    });
    this.addCommand({
      id: "stashpad-copy-outline",
      name: "Copy as outline (nested embeds)",
      callback: () => call("cmdCopyOutline"),
    });
    this.addCommand({
      id: "stashpad-split",
      name: "Split note…",
      callback: () => call("cmdSplit"),
    });
    this.addCommand({
      id: "stashpad-edit-note",
      name: "Open note in Obsidian editor (new tab)",
      callback: () => call("cmdOpenInEditor"),
    });
    this.addCommand({
      // 0.170.0: Stashpad's own editor (Edit ⇄ Split surface), not a full Obsidian tab.
      id: "stashpad-edit-inapp",
      name: "Edit note in Stashpad… (multi-select edits one at a time)",
      callback: () => call("cmdEditQueue"),
    });
    this.addCommand({
      id: "stashpad-edit-parent-inapp",
      name: "Edit parent note in Stashpad…",
      callback: () => call("cmdEditParent"),
    });
    this.addCommand({
      id: "stashpad-edit-parent",
      name: "Edit parent note in new tab",
      callback: () => call("cmdOpenParentInEditor"),
    });
    this.addCommand({
      id: "stashpad-delete",
      name: "Delete selection",
      callback: () => call("cmdDelete"),
    });
    this.addCommand({ id: "stashpad-move-up", name: "Move note up", callback: () => call("cmdMoveUp") });
    this.addCommand({ id: "stashpad-move-down", name: "Move note down", callback: () => call("cmdMoveDown") });
    this.addCommand({ id: "stashpad-move-to-top", name: "Move note to top", callback: () => call("cmdMoveToTop") });
    this.addCommand({ id: "stashpad-move-to-bottom", name: "Move note to bottom", callback: () => call("cmdMoveToBottom") });
    // 0.321.2 (user): one-action "nest this note INTO the note above/below it"
    // (the note becomes a CHILD of its visible neighbour) — like Nest under…
    // (in-list) + arrow + Enter, in a single command.
    this.addCommand({ id: "stashpad-nest-into-above", name: "Move note into the note above", callback: () => call("cmdNestIntoNeighbor", "up") });
    this.addCommand({ id: "stashpad-nest-into-below", name: "Move note into the note below", callback: () => call("cmdNestIntoNeighbor", "down") });
    this.addCommand({ id: "stashpad-outdent", name: "Outdent (move to grandparent)", callback: () => call("cmdOutdent") });
    this.addCommand({ id: "stashpad-set-color", name: "Set note color…", callback: () => call("cmdSetColor") });
    this.addCommand({ id: "stashpad-reply-link", name: "Make note a reply to…", callback: () => call("cmdReplyLinkPicker") });
    this.addCommand({ id: "stashpad-reply-in-list", name: "Reply to… (pick in the list)", callback: () => call("cmdReplyInListPicker") });
    this.addCommand({ id: "stashpad-copy-links", name: "Copy link(s) from note (first / pick / all)", callback: () => call("cmdCopyLinks") });
    this.addCommand({ id: "stashpad-cycle-search-scope", name: "Cycle search scope (all / in-list / in-parent)", callback: () => call("cmdCycleSearchScope") });
    this.addCommand({ id: "stashpad-search-scoped", name: "Search (current scope: all / in-list / in-parent)", callback: () => call("cmdSearchScoped") });
    this.addCommand({ id: "stashpad-view-in-context", name: "View in context (flat — parents, siblings, children)", callback: () => call("cmdViewInContext", undefined, "flat") });
    this.addCommand({ id: "stashpad-view-in-context-thread", name: "View in context (thread — the reply conversation)", callback: () => call("cmdViewInContext", undefined, "thread") });
    this.addCommand({ id: "stashpad-attachments-grid", name: "Attachments grid (all files in this folder)", callback: () => call("cmdAttachmentsGrid") });
    this.addCommand({ id: "stashpad-nest-replies", name: "Nest replies…", callback: () => call("cmdNestReplies") });
    this.addCommand({ id: "stashpad-quick-capture-under", name: "Quick capture a nested note under the cursored note", callback: () => call("cmdQuickCaptureUnder") });
    this.addCommand({ id: "stashpad-floating-capture", name: "Floating quick capture (write while reading)", callback: () => call("openFloatingCapture") });
    this.addCommand({ id: "stashpad-preview-note", name: "Preview selected note", callback: () => call("cmdPreviewSelected") });
    this.addCommand({ id: "stashpad-preview-home", name: "Preview home (focused) note", callback: () => call("cmdPreviewHome") });
    this.addCommand({ id: "stashpad-composer-debug", name: "Debug: composer placeholder + autocomplete state", callback: () => call("cmdComposerDebug") });
    // 0.319.0: drafts machinery (+ the edit-in-composer provision, deliberately
    // command-only until the UX is decided — see .claude/TODO.md "editing model").
    this.addCommand({ id: "stashpad-composer-drafts", name: "Show composer drafts", callback: () => this.openComposerDrafts() });
    this.addCommand({ id: "stashpad-restore-settings-backup", name: "Restore settings from a backup…", callback: () => new SettingsBackupModal(this.app, this).open() });
    this.addCommand({ id: "stashpad-edit-in-composer", name: "Edit note in the composer", callback: () => call("beginComposerEdit") });
    this.addCommand({ id: "stashpad-focus-list", name: "Focus the list (leave the composer)", callback: () => call("cmdFocusList") });
    this.addCommand({ id: "stashpad-toggle-obscured", name: "Obscure / reveal note (blur \u2014 visual only, not encryption)", callback: () => call("cmdToggleObscured") });
    // "Clone / duplicate / copy" — three synonyms in the name so command-palette
    // fuzzy search hits regardless of which word the user reaches for.
    this.addCommand({ id: "stashpad-clone", name: "Clone selection (duplicate / copy notes)", callback: () => call("cmdClone") });
    this.addCommand({ id: "stashpad-fork-note", name: "Fork into a separate note (copy under a chosen parent)", callback: () => call("cmdForkNote") });
    this.addCommand({ id: "stashpad-insert-template", name: "Insert template (clone an existing note)", callback: () => call("cmdInsertTemplate") });
    this.addCommand({ id: "stashpad-toggle-expand", name: "Expand / collapse note body (show more / show less)", callback: () => call("cmdToggleExpand") });
    this.addCommand({ id: "stashpad-expand-all", name: "Expand all (show every note's full body)", callback: () => call("cmdExpandAll") });
    this.addCommand({ id: "stashpad-collapse-all", name: "Collapse all (clamp every note's body)", callback: () => call("cmdCollapseAll") });
    // Three view-level keybinds that previously had no command-palette
    // entry. Names mirror their COMMAND_META labels for fuzzy lookup.
    this.addCommand({ id: "stashpad-pick-move", name: "Move (in-list, arrow + Enter)", callback: () => call("cmdInListPicker") });
    this.addCommand({ id: "stashpad-open-in-new-tab", name: "Open in new Stashpad tab", callback: () => call("cmdOpenInNewStashpadTab") });
    this.addCommand({ id: "stashpad-toggle-complete", name: "Toggle complete (strikethrough)", callback: () => call("cmdToggleComplete") });
    this.addCommand({ id: "stashpad-toggle-task", name: "Toggle task (todo)", callback: () => call("cmdToggleTask") });
    this.addCommand({ id: "stashpad-add-to-focus", name: "Add selection to / remove from Today (Focus list)", callback: () => call("cmdAddToFocus") });
    this.addCommand({ id: "stashpad-set-due", name: "Set due date…", callback: () => call("cmdSetDue") });
    this.addCommand({ id: "stashpad-reply", name: "Reply to selection", callback: () => call("cmdReply") });
    this.addCommand({ id: "stashpad-attribute-bot", name: "Attribute to AI author / bot (Claude, ChatGPT…) as contributor", callback: () => call("cmdAttributeBot") });
    // 0.81.1: performance profiling — dump / reset the timing report.
    this.addCommand({
      id: "stashpad-dump-perf",
      name: "Dump performance profile (copy to clipboard)",
      callback: async () => {
        if (!this.settings.enablePerfProfiling) {
          notify("Enable “Performance profiling” in Stashpad settings first, then use the app and run this again.");
          return;
        }
        const report = perf.report();
        console.debug(report); // debug, not log (store lint); the report is also copied to the clipboard
        try { await navigator.clipboard.writeText(report); } catch { /* ignore */ }
        notify("Performance profile copied to clipboard (also in the console).");
      },
    });
    this.addCommand({
      id: "stashpad-reset-perf",
      name: "Reset performance profile",
      callback: () => { perf.reset(); notify("Performance profile reset."); },
    });
    this.addCommand({ id: "stashpad-jump-to-top", name: "Jump to top of list", callback: () => call("jumpToTop") });
    this.addCommand({ id: "stashpad-jump-to-bottom", name: "Jump to bottom of list", callback: () => call("jumpToBottom") });
    this.addCommand({ id: "stashpad-assign", name: "Assign task to…", callback: () => call("cmdAssign") });
    // 0.79.3: view what's been auto-imported.
    this.addCommand({
      id: "stashpad-open-import-log",
      name: "Open import log",
      callback: async () => {
        await this.importLog.load();
        const { ImportLogModal } = await import("./modals");
        new ImportLogModal(this.app, this.importLog.recent()).open();
      },
    });
    // 0.79.4: import via the OS file picker. Opens a chooser whose pinned
    // top result is "open the file picker" (targeting the active folder);
    // the remaining results let you pick a different destination folder.
    this.addCommand({
      id: "stashpad-import-files",
      name: "Import file(s) into Stashpad…",
      callback: () => this.openImportPicker(),
    });
    // 0.481.0: the link history — every Stashpad link copied, received, or
    // found on the clipboard, with what became of it.
    this.addCommand({
      id: "stashpad-recent-links",
      name: "Recent links (deep-link history)",
      callback: () => void this.openRecentLinks(),
    });
    // 0.84.1: manual sweep of the current folder for loose files moved in
    // from outside (the counterpart to auto-import, for when it's off or the
    // live watcher didn't catch an external Finder/Explorer copy).
    this.addCommand({
      id: "stashpad-import-loose-files",
      name: "Import loose files & folders in this folder (scan for moved-in / unprocessed items)",
      checkCallback: (checking: boolean) => {
        const folder = this.importService.defaultDestination();
        if (checking) return !!folder;
        if (folder) void this.runImportLooseFiles(folder);
        return true;
      },
    });
    // 0.85.2: per-step counterparts to rebootstrap, scoped to the current
    // folder — so you can re-run just one repair pass without the heavy
    // full-vault sweep. They call the SAME functions rebootstrap uses, so a
    // fix in one place applies to both.
    this.addCommand({
      id: "stashpad-rerun-slug-pass",
      name: "Re-run filename (slug) pass on this folder",
      checkCallback: (checking: boolean) => {
        const folder = this.importService.defaultDestination();
        if (checking) return !!folder;
        if (folder) void this.runFolderSlugPass(folder);
        return true;
      },
    });
    this.addCommand({
      id: "stashpad-rerun-frontmatter-backfill",
      name: "Re-run frontmatter backfill (recovery links) on this folder",
      checkCallback: (checking: boolean) => {
        const folder = this.importService.defaultDestination();
        if (checking) return !!folder;
        if (folder) void this.runFolderFrontmatterBackfill(folder);
        return true;
      },
    });
    this.addCommand({ id: "stashpad-select-all", name: "Select all visible notes", callback: () => call("cmdSelectAll") });
    this.addCommand({ id: "stashpad-copy-codeblock", name: "Copy code from codeblock", callback: () => call("cmdCopyCodeBlock") });
    // 0.68.0: open the sidebar panels view (Pinned Notes + future panels).
    this.addCommand({
      id: "stashpad-open-panels",
      name: "Open Stashpad panels (sidebar)",
      callback: () => void openStashpadPanelsView(this.app),
    });
    // 0.310.0: standalone single-panel views (main area) — the panels, each as
    // its own view, so the combined sidebar panel can eventually be retired.
    this.addCommand({
      id: "stashpad-open-pinned-view",
      name: "Open Pinned notes (view)",
      callback: () => void openStashpadSinglePanel(this.app, "pinned", (ref) => this.registerEvent(ref)),
    });
    this.addCommand({
      id: "stashpad-open-shared-view",
      name: "Open Shared notes (view)",
      callback: () => void openStashpadSinglePanel(this.app, "shared", (ref) => this.registerEvent(ref)),
    });
    // 0.310.0: open the action log from a command (was panel-button only), so it
    // can live in the launcher too.
    this.addCommand({
      id: "stashpad-open-log",
      name: "Open Stashpad log",
      callback: () => void this.openActionLog(),
    });
    // 0.86.0: open the left-sidebar folder picker (pinned notes + folders).
    this.addCommand({
      id: "stashpad-open-folder-panel",
      name: "Open folder panel (sidebar)",
      callback: () => void openFolderPanelView(this.app),
    });
    // 0.74.1: open the right-sidebar detail panel.
    this.addCommand({
      id: "stashpad-open-detail",
      name: "Open Stashpad detail panel (right sidebar)",
      callback: () => void openStashpadDetailView(this.app),
    });
    // 0.76.19: jump from a plain Obsidian markdown tab to the same
    // note inside Stashpad — for when you open a Stashpad note in the
    // normal editor by accident. Reuses an existing Stashpad tab on
    // that folder if one's open, else opens a fresh one, then focuses
    // the note.
    this.addCommand({
      id: "stashpad-reveal-active-note",
      name: "Open this note in Stashpad",
      checkCallback: (checking: boolean) => {
        const file = this.app.workspace.getActiveFile();
        if (!file) return false;
        // A Stashpad note → jump to it. A non-md attachment → jump to the note(s)
        // that embed it (0.174.0). Anything else → command hidden.
        if (file.extension === "md" && this.isStashpadNoteFile(file)) {
          if (!checking) void this.revealNoteInStashpad(file);
          return true;
        }
        if (file.extension !== "md") {
          // 0.176.x PERF: never scan the vault in checkCallback — it runs for
          // EVERY command each time the palette rebuilds (per keystroke), and the
          // old findStashpadNotesEmbedding() full-vault scan here hung Mod+P for
          // seconds when an attachment tab was active. Show the command cheaply
          // for any attachment; the scan happens on execution (and Notices if
          // nothing references the file).
          if (!checking) void this.revealAttachmentInStashpad(file);
          return true;
        }
        return false;
      },
    });
    // 0.73.11: per-panel shortcuts — open the sidebar panels view AND
    // select the matching tab (Pinned / Shared / Tasks).
    const panelIds = Object.keys(PANEL_REGISTRY) as PanelId[];
    for (const id of panelIds) {
      const meta = PANEL_REGISTRY[id];
      this.addCommand({
        id: `stashpad-open-panels-${id}`,
        name: `Open Stashpad panel: ${meta.label}`,
        callback: async () => {
          await openStashpadPanelsView(this.app);
          // Find the now-active panels view and flip it to the picked
          // panel. There's at most one panels view per workspace.
          const leaves = this.app.workspace.getLeavesOfType(STASHPAD_PANELS_VIEW_TYPE);
          const view = leaves[0]?.view as StashpadPanelsView | undefined;
          view?.setActivePanel?.(id);
        },
      });
    }
    // 0.126.0: roomier full-modal task triage (the panel is cramped).
    this.addCommand({ id: "stashpad-task-review", name: "Open daily task review", callback: () => new TaskReviewModal(this.app, this).open() });
    this.addCommand({ id: "stashpad-swap-with-parent", name: "Swap with parent (ouroboros)", callback: () => call("cmdSwapWithParent") });
    this.addCommand({ id: "stashpad-toggle-pin", name: "Pin / unpin selected note (sidebar)", callback: () => call("cmdTogglePin") });
    this.addCommand({ id: "stashpad-list-pin", name: "Pin / unpin to top of list", callback: () => call("cmdToggleListPin", "top") });
    this.addCommand({ id: "stashpad-list-pin-bottom", name: "Pin / unpin to bottom of list", callback: () => call("cmdToggleListPin", "bottom") });
    // 0.61.1: tiny mode — opens a popout window with the minimal shell
    // (folder/focus title + list + composer + sticky/expand controls).
    this.addCommand({
      id: "stashpad-open-tiny",
      name: "Open Stashpad in tiny window",
      callback: () => void this.openTinyWindow(),
    });
    // Mirror of the "copy" / duplicate button in the focused-header
    // actions cluster. Three synonyms in the name for fuzzy lookup.
    this.addCommand({ id: "stashpad-clone-tab", name: "Clone (duplicate / copy) this Stashpad tab", callback: () => call("cmdCloneStashpadTab") });
    this.addCommand({
      id: "stashpad-undo",
      name: "Undo last Stashpad action",
      callback: () => call("cmdUndo"),
    });
    this.addCommand({
      id: "stashpad-redo",
      name: "Redo last undone Stashpad action",
      callback: () => call("cmdRedo"),
    });
    this.addCommand({
      // 0.558.0: merge the open Stashpad into another one (src/folder-fold.ts).
      id: "fold-folder",
      name: "Merge (fold) this folder into another folder…",
      callback: () => void runFoldFlow(this, this.activeStashpadFolder()),
    });
    this.addCommand({
      // 0.599.1: put the open Stashpad folder inside another folder (src/folder-menu.ts).
      id: "move-folder",
      name: "Move this folder into another folder…",
      callback: () => {
        const f = this.activeStashpadFolder();
        if (!f) { notify("Open the Stashpad folder you want to move first."); return; }
        moveFolderFlow(this, f);
      },
    });
    this.addCommand({
      // 0.560.0: the durable reverse of a fold (src/folder-split.ts).
      id: "unfold-folder",
      name: "Unmerge (unfold) a merged folder: split it back out…",
      callback: () => void runUnfoldFlow(this),
    });
    this.addCommand({
      // 0.167.0: one unified export command (the modal picks .stash / OKF / plain
      // .zip + content). Keeps the id so existing keybinds survive; OKF's separate
      // command was retired.
      id: "stashpad-export-stash",
      name: "Export selection (.stash / OKF / plain .zip)…",
      callback: () => call("cmdExportStash"),
    });
    this.addCommand({
      id: "stashpad-import-stash",
      name: "Import .stash file…",
      callback: () => call("cmdImportStash"),
    });
    // 0.65.0: command-palette entry calls the plugin's unified picker
    // directly so it works even when no Stashpad tab is active. (The
    // view-local `call("cmdOpenFolderPicker")` only fires when an
    // active Stashpad view is present.) Renamed for the broader scope.
    this.addCommand({
      id: "stashpad-pick-folder",
      name: "Stashpad: open / switch / create folder…",
      callback: () => this.openFolderPicker(),
    });
    // 0.624.0: one live refresh check now, with the setting on or off.
    this.addCommand({
      id: "check-folders-on-disk",
      name: "Check for notes changed on other computers",
      callback: () => void this.liveRefresher?.checkWithNotice(),
    });
    this.addCommand({
      id: "stashpad-run-integrity-check",
      name: "Run integrity check on active Stashpad folder",
      checkCallback: (checking) => {
        const v = getActiveView();
        const folder = (v && (v).noteFolder) as string | undefined;
        if (!folder) return false;
        if (checking) return true;
        notify(`Running integrity check on "${folder}"…`);
        void this.runIntegrityCheckOnFolder(folder).then(() => {
          notify(`Integrity check complete — see Stashpad log.`);
        });
        return true;
      },
    });
    this.addCommand({
      id: "stashpad-find-duplicate-ids",
      name: "Find duplicate note ids (hidden / colliding notes)",
      callback: () => void this.findDuplicateNoteIds(),
    });
    this.addCommand({
      id: "stashpad-fix-orphans",
      name: "Set missing parents to Home (orphan fix)",
      callback: () => void this.fixOrphanParents(),
    });
    // 0.485.0: the escape hatch for the maintenance window — and the ONLY way
    // opted-in sweeps run in `manual` mode. Forces every sweep regardless of the
    // window, because the user explicitly asked for it right now.
    this.addCommand({
      id: "stashpad-run-deferred-maintenance",
      name: "Run deferred background maintenance now (folder passwords, tidy, auto-import, author files)",
      callback: () => void (async () => {
        notify("Running background maintenance…");
        const ran = await this.drainDeferredMaintenance(true);
        const names = ran
          .map((id) => MAINTENANCE_SWEEPS.find((m) => m.id === id)?.name ?? id)
          .join(", ");
        notify(ran.length ? `Background maintenance complete: ${names}.` : "Background maintenance complete.");
      })(),
    });
    // 0.487.0: the "search the whole vault" escape hatch for the key-folder
    // registry. Normal startup verifies the remembered key folders instead of
    // listing every directory, so this is the answer to "Stashpad can't find the
    // key for this folder" — e.g. a `.stashkey` restored from a backup or arriving
    // by `git pull`, which no vault event announces. Expensive by design: on a
    // network share it lists every directory, which is the cost the registry exists
    // to avoid, so it is user-initiated and never automatic.
    this.addCommand({
      id: "stashpad-scan-vault-for-folder-keys",
      name: "Search the whole vault for folder passwords (slow — use if a folder key can't be found)",
      callback: () => void (async () => {
        notify("Searching every folder for encryption keys… this can take a while on a network drive.");
        const n = await this.encryption.forceFullKeyScan();
        notify(n === 0
          ? "Full scan complete — no folder encryption keys found in this vault."
          : `Full scan complete — found ${n} folder encryption key${n === 1 ? "" : "s"}.`);
      })(),
    });
    // 0.206.0: rebuild wiped frontmatter from the folder's structure snapshot.
    this.addCommand({
      id: "stashpad-repair-from-snapshot",
      name: "Repair lost note frontmatter from the folder's structure snapshot (recover id / parent)",
      callback: () => void (async () => {
        // The folder of the Stashpad tab you were last in; otherwise the
        // configured default. Repair is per-folder because the snapshot is.
        const active = (this.lastActiveStashpadLeaf?.view as { noteFolder?: string } | undefined)?.noteFolder;
        const folder = (active || this.settings.folder || "Stashpad").replace(/\/+$/, "");
        const res = await this.repairFolderFromSnapshot(folder);
        if (!res || res.repaired === 0) return;
        this.refreshOpenViewsForFolder(folder);
        this.getUndoStack(folder).push({
          label: `Repair ${res.repaired} note${res.repaired === 1 ? "" : "s"} from snapshot`,
          undo: async () => { await res.undo(); this.refreshOpenViewsForFolder(folder); },
          redo: async () => { await this.repairFolderFromSnapshot(folder); this.refreshOpenViewsForFolder(folder); },
        });
        const lines = [
          `🩹 Repaired ${res.repaired} note${res.repaired === 1 ? "" : "s"} in "${folder.split("/").pop()}" from the structure snapshot.`,
          "Their id, parent and created date were restored from the folder's recovery sidecar; bodies were untouched.",
        ];
        if (res.skipped) lines.push(`${res.skipped} could not be matched and were left alone.`);
        lines.push("Undo (in the list) reverses it.");
        this.notifications.show({
          message: lines.join("\n"),
          kind: "success", category: "system", folder, duration: 0,
        });
      })(),
    });
    // 0.77.2: rebuild the author registry from a full vault scan.
    this.addCommand({
      id: "stashpad-rebuild-author-registry",
      name: "Rebuild author registry (scan authors + note frontmatter)",
      callback: async () => {
        notify("Stashpad: rebuilding author registry…");
        try {
          const r = await this.rebuildAuthorRegistry();
          this.notifications.show({
            message: `Author registry rebuilt: ${r.total} author(s) — ${r.fromStubs} from stubs, ${r.fromNotes} from note links.`,
            kind: "success",
            category: "system",
          });
        } catch (e) {
          notify(`Author registry rebuild failed: ${(e as Error).message}`);
        }
      },
    });
    // 0.77.3: regenerate any author stub files that were deleted, from
    // the registry's remembered name/role/department.
    this.addCommand({
      id: "stashpad-restore-author-stubs",
      name: "Restore missing author stubs (from registry)",
      callback: async () => {
        notify("Stashpad: restoring author stubs…");
        try {
          const r = await this.restoreMissingAuthorStubs();
          this.notifications.show({
            message: r.created > 0
              ? `Restored ${r.created} author stub(s) across ${r.folders} folder(s).`
              : `No missing author stubs — all present across ${r.folders} folder(s).`,
            kind: "success",
            category: "system",
          });
        } catch (e) {
          notify(`Restore author stubs failed: ${(e as Error).message}`);
        }
      },
    });
    // 0.58.0: rebootstrap as a command palette entry — mirrors the
    // "Rebootstrap now" button in settings. Useful when troubleshooting
    // / migrating without opening Settings.
    this.addCommand({
      id: "stashpad-sync-authors",
      name: "Sync authors across all folders (multiplayer)",
      callback: () => void this.syncAuthorsAcrossFolders(),
    });
    // 0.580.0: add / remove the date-time prefix on existing file names.
    this.addCommand({
      id: "add-dates-to-file-names",
      name: "Add dates to existing file names (so a file manager sorts them by date)",
      callback: () => { void this.runDatePrefixRename("add"); },
    });
    this.addCommand({
      id: "remove-dates-from-file-names",
      name: "Remove dates from file names (undoes adding dates)",
      callback: () => { void this.runDatePrefixRename("remove"); },
    });
    this.addCommand({
      id: "split-shared-attachments",
      name: "Give each folder its own copy of shared attachments (split, duplicate)",
      callback: () => { void this.runAttachmentSplit(); },
    });
    this.addCommand({
      id: "undo-attachment-split",
      name: "Undo the last shared attachment split",
      callback: () => { void this.undoAttachmentSplit(); },
    });
    this.addCommand({
      id: "delete-all-attachment-copies",
      name: "Find and delete all copies of an attachment",
      callback: () => { new AttachmentPickerModal(this.app, this).open(); },
    });
    this.addCommand({
      id: "stashpad-rebootstrap-all",
      name: "Rebootstrap all Stashpad folders (backfill metadata + rename stale titles)",
      // 0.118.4: progress + success feedback lives in runRebootstrapWithUI
      // (persistent notice + bar), shared with the settings button.
      callback: () => { void this.runRebootstrapWithUI().catch(() => { /* error notice already shown */ }); },
    });
    // 0.271.7: create readable aliases for the CURRENT folder's notes, so
    // Obsidian's quick switcher / links show the title instead of the
    // slug-and-id filename. Scope is the current folder only (said so in the
    // name), append-only, and never automatic — this command or a rebootstrap.
    this.addCommand({
      id: "stashpad-create-aliases-folder",
      name: "Create aliases from titles for THIS folder's notes (append-only)",
      checkCallback: (checking) => {
        // Was a hand-rolled "the active leaf's view, else leaves[0]". Same
        // intent as preferredStashpadLeaf, minus the bug where a closed-but-
        // remembered tab still won.
        const view = preferredStashpadLeaf(this.app, this)?.view as unknown as
          { noteFolder?: string } | undefined;
        const folder = view?.noteFolder;
        if (!folder) return false;
        if (checking) return true;
        void createAliasesForFolder(this.app, folder, (f) => this.isStashpadNoteFile(f))
          .then(({ scanned, written }) => {
            notify(written > 0
              ? `Stashpad: added aliases to ${written} note${written === 1 ? "" : "s"} in "${folder}" (${scanned} checked).`
              : `Stashpad: every note in "${folder}" already had its alias (${scanned} checked).`);
          })
          .catch((e) => { console.warn("[Stashpad] create aliases failed", e); notify("Stashpad: couldn't create aliases — see console."); });
        return true;
      },
    });
    this.addCommand({
      id: "stashpad-adopt-note",
      name: "Adopt active note into Stashpad (fill missing frontmatter)",
      checkCallback: (checking) => {
        const f = this.app.workspace.getActiveFile();
        if (!f || f.extension !== "md") return false;
        if (checking) return true;
        void this.adoptNote(f);
        return true;
      },
    });
    this.addCommand({
      id: "stashpad-open-notification-history",
      name: "Open notification history",
      // 0.315.0: opens the dedicated notifications tab (StashpadNotificationsView)
      // instead of the modal. The tab's "Open log" button jumps to the log tab.
      callback: () => void openStashpadNotificationsView(this),
    });
    // 0.73.12: every General-tab settings toggle now mirrors into the
    // command palette as "Toggle: <name>". Lets power users flip
    // behavior without opening Settings. Fires a Notice confirming
    // the new state. Booleans only — text/textarea/dropdown settings
    // stay in the Settings UI where they belong.
    const TOGGLES: Array<{ key: keyof StashpadSettings; label: string }> = [
      // 0.278.0: "Prefix timestamps when copying" was a boolean; it's now the
      // string-valued `copyTimestampModifiers` gesture, so it no longer mirrors
      // as a palette toggle (booleans only).
      { key: "useTemplatesFormat",        label: "Use Templates plugin date/time formats" },
      { key: "splitCheckboxLines",        label: "Split a pasted checklist into tasks" },
      { key: "autoNavOnMoveIn",           label: "Auto-navigate into parent on move IN" },
      { key: "openParentTabOnMoveIn",     label: "Open new parent in a background tab on move IN" },
      { key: "autoNavOnMoveOut",          label: "Auto-navigate to destination on move OUT" },
      { key: "confirmCrossParentDrag",    label: "Confirm cross-parent drag-and-drop" },
      { key: "confirmBulkDelete",         label: "Confirm bulk deletes" },
      { key: "confirmAttachmentDelete",   label: "Offer to delete attachments with note" },
      { key: "autofocusComposerAfterSend", label: "Autofocus composer after sending" },
      { key: "popoutDuplicates",          label: "Open in new window — duplicate tab" },
      { key: "autoExpandCursorRow",       label: "Expand the cursor row's body automatically" },
      { key: "autoOpenDetailPanel",       label: "Auto-open the detail panel" },
      { key: "doubleClickToFocus",        label: "Double-click a note to open it" },
    ];
    for (const t of TOGGLES) {
      const cmdId = `stashpad-toggle-${String(t.key).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
      this.addCommand({
        id: cmdId,
        name: `Toggle: ${t.label}`,
        callback: async () => {
          const next = !(this.settings as any)[t.key];
          (this.settings as any)[t.key] = next;
          await this.saveSettings();
          notify(`${t.label}: ${next ? "ON" : "OFF"}`);
        },
      });
    }
    this.addCommand({
      id: "stashpad-open-settings",
      name: "Open Stashpad settings",
      callback: () => {
        const setting = (this.app as any).setting;
        if (!setting?.open || !setting?.openTabById) return;
        setting.open();
        setting.openTabById(this.manifest.id);
      },
    });
    // 0.73.13: search-focused shortcut — opens Settings and lands the
    // cursor in the search box so the user types straight into it.
    this.addCommand({
      id: "stashpad-search-settings",
      name: "Search Stashpad settings…",
      callback: () => {
        const setting = (this.app as any).setting;
        if (!setting?.open || !setting?.openTabById) return;
        setting.open();
        setting.openTabById(this.manifest.id);
        // 0.94.4: focus Obsidian's NATIVE settings search input (the old
        // in-plugin search box is gone — settings are indexed via
        // getSettingDefinitions now).
        window.setTimeout(() => {
          const inp = setting?.modalEl?.querySelector?.("input[type='search']") as HTMLInputElement | undefined;
          inp?.focus();
        }, 0);
      },
    });
    // 0.73.10: per-tab settings shortcuts. Each opens the Settings
    // modal scrolled to the matching tab of the redesigned tabbed UI.
    for (const t of SETTINGS_TABS) {
      this.addCommand({
        id: `stashpad-open-settings-${t.id}`,
        name: `Open Stashpad settings: ${t.label}`,
        callback: () => {
          // 0.283.1: actually deep-link to the requested sub-page. The settings
          // tab's openSettingsPage opens the modal, lands on the Stashpad page
          // list, then polls for and clicks the matching page row (the old code
          // here only opened the page list, so the section never opened).
          if (this.settingTab) { this.settingTab.openSettingsPage(t.label); return; }
          const setting = (this.app as any).setting;
          if (!setting?.open || !setting?.openTabById) return;
          setting.open();
          setting.openTabById(this.manifest.id);
        },
      });
    }
    // 0.71.0 / 0.71.2: JD-style index builder.
    // Two commands so the heavyweight "create Stashpad notes" is
    // separable from the cheap single-file Preview that the user can
    // inspect before committing.
    const openSettingsToJd = (): void => {
      const setting = (this.app as any).setting;
      if (!setting?.open || !setting?.openTabById) return;
      setting.open();
      setting.openTabById(this.manifest.id);
      // Scroll to the JD section if the heading is present.
      window.setTimeout(() => {
        const header = document.getElementById("stashpad-jd-index-section");
        header?.scrollIntoView({ behavior: "smooth", block: "start" });
      }, 100);
    };
    this.addCommand({
      id: "stashpad-preview-jd-index",
      name: "Preview JD index (overwrites home note body)",
      callback: async () => {
        try {
          const { buildJdIndexPreview } = await import("./index-builder");
          const result = await buildJdIndexPreview(this.app, this, this.settings);
          if (result.error === "no-dest") {
            notify("Set a Designated Stashpad folder for Index in settings first.", 6000);
            openSettingsToJd();
            return;
          }
          if (result.error === "no-home") {
            notify(
              `"${this.settings.jdIndexStashpadFolder}" has no Stashpad home note. Open the folder in Stashpad first to create one.`,
              7000,
            );
            return;
          }
          const { buildJdPreviewNotice } = await import("./index-builder");
          buildJdPreviewNotice(this.app, result);
        } catch (err) {
          console.error("[stashpad] preview failed", err);
          notify(`Preview failed: ${(err as Error)?.message ?? err}`, 8000);
        }
      },
    });
    // Gap 4: raw-folder bundles only surfaced via the file-explorer right-click. Add a
    // command-palette path so you can find & decrypt a bundle without hunting for it.
    this.addCommand({
      id: "stashpad-decrypt-folder-bundle",
      name: "Decrypt a folder bundle (encrypted non-Stashpad folder)…",
      callback: async () => {
        await this.encryption.whenKeysReady();  // 0.294.0 (perf): index is deferred; don't read it half-built
        // 0.295.2: one re-walk before believing "no keys at all" (see isConfiguredRechecked).
        if (!(await this.encryption.isConfiguredRechecked())) { notify("Stashpad encryption isn't set up."); return; }
        const bundles = await listRawFolderBlobs(this.app);
        if (!bundles.length) { notify("No encrypted folder bundles found in this vault."); return; }
        new FolderBundleSuggest(this.app, bundles, (b) => void this.decryptFolderFromExplorer(b.folder)).open();
      },
    });

    this.addCommand({
      id: "stashpad-build-jd-index",
      name: "Build JD index notes (creates Stashpad-note hierarchy)",
      callback: async () => {
        try {
          const { buildJdIndexNotes, scanForJdNotes, JdBuildConfirmModal } = await import("./index-builder");
          const dest = (this.settings.jdIndexStashpadFolder ?? "").trim().replace(/^\/+|\/+$/g, "");
          if (!dest) {
            notify("Set a Designated Stashpad folder for Index in settings first.", 6000);
            openSettingsToJd();
            return;
          }
          const scan = scanForJdNotes(this.app, this, this.settings);
          // 0.71.3: route through the confirm modal so first-time users
          // see the "Preview first?" affordance + large-build warning.
          const modal = new JdBuildConfirmModal(
            this.app,
            this,
            this.settings,
            scan.indexed.length,
            async () => {
              try {
                const result = await buildJdIndexNotes(this.app, this, this.settings);
                if (result.error === "no-dest") {
                  notify("Set a Designated Stashpad folder for Index in settings first.", 6000);
                  openSettingsToJd();
                  return;
                }
                if (result.error === "dest-not-stashpad") {
                  notify(
                    `"${result.destFolder}" isn't a known Stashpad folder. Pick a real Stashpad folder in settings.`,
                    7000,
                  );
                  openSettingsToJd();
                  return;
                }
                this.settings.jdIndexHasBuilt = true;
                await this.saveSettings();
                notify(
                  `Index built: ${result.created} created, ${result.updated} updated, ${result.skipped} skipped → ${result.destFolder}`,
                  6000,
                );
              } catch (err) {
                console.error("[stashpad] build failed", err);
                notify(`Build failed: ${(err as Error)?.message ?? err}`, 8000);
              }
            },
          );
          modal.open();
        } catch (err) {
          console.error("[stashpad] build failed", err);
          notify(`Build failed: ${(err as Error)?.message ?? err}`, 8000);
        }
      },
    });

    // Drop-folder watcher: a .stash file appearing (created OR moved) inside any
    // "<stashpadFolder>/<dropSub>/" path gets auto-imported into that <stashpadFolder>.
    const onMaybeDrop = (file: TFile) => {
      if (file.extension !== STASH_EXT) return;
      // 0.618.0: a .stash import writes plain notes; never into a secure folder.
      if (this.secureFolderOf(file.path)) return;
      const dropSub = (this.settings.importDropFolder || "").trim().replace(/^\/+|\/+$/g, "");
      const exportSub = (this.settings.exportFolder || "").trim().replace(/^\/+|\/+$/g, "");
      const parent = file.parent?.path || "";
      const parentBase = parent.split("/").pop() ?? "";
      // Case 1: dropped into the configured `_imports` drop subfolder.
      if (dropSub && parentBase === dropSub) {
        // Guard: ignore files that came from an export folder of the same Stashpad folder.
        if (exportSub && parent.endsWith(`/${exportSub}`)) return;
        // Destination = the parent of the dropSub (i.e. the actual Stashpad folder).
        const destFolder = parent.slice(0, parent.length - dropSub.length).replace(/\/+$/, "") || this.settings.folder;
        // 0.618.0: the DESTINATION too: a root-level drop folder imports into
        // the default folder, which may be a secure one.
        if (this.secureFolderOf(destFolder)) return;
        void this.autoImportStash(file, destFolder);
        return;
      }
      // Case 2 (0.84.10): with auto-import ON, a .stash dropped directly in a
      // Stashpad folder ROOT auto-imports too — matching the manual loose-import
      // command, so a blank importDropFolder no longer silently disables it.
      // Reserved subfolders (incl. _exports, where our own exports land) are
      // excluded so an export never gets re-imported.
      if (!this.settings.autoImport) return;
      // Skip Obsidian's startup `create` replay — otherwise every pre-existing
      // root-level .stash would auto-import on each launch. Armed ~2.5s after
      // layout-ready (shared with the loose-file watcher).
      if (!this.importService.isArmed()) return;
      if (isInReservedSubfolder(file.path)) return;
      if (this.discoverStashpadFolders().includes(parent)) {
        void this.autoImportStash(file, parent);
      }
    };
    this.registerEvent(this.app.vault.on("create", (file) => {
      if (file instanceof TFile) onMaybeDrop(file);
    }));
    this.registerEvent(this.app.vault.on("rename", (file) => {
      if (file instanceof TFile) onMaybeDrop(file);
    }));

    // Auto-fix orphan parent frontmatter on .md files that arrive in a
    // Stashpad folder (via create or rename). Waits briefly for the
    // metadataCache to parse, then runs the same guarded check as the
    // manual fixOrphanParents command — but for one file. Existing
    // notes whose parent is already set are never touched.
    const onMaybeOrphan = (file: TFile): void => {
      if (file.extension !== "md") return;
      const dir = file.parent?.path?.replace(/\/+$/, "") ?? "";
      // 0.517.4 (perf): discovery never lists the vault root, so this is exact.
      if (!dir) return;
      // 0.517.4 (perf): Obsidian fires "create" for EVERY existing file while
      // the vault loads, before layout-ready, and discovery isn't memoised
      // until then — so each event walked every file loaded so far (~N²/2 on
      // a cold start). A folder can only be discovered when a claiming md file
      // sits directly in it, and `parent.children` is exactly what's loaded
      // so far, so "no claimant sibling" here always means "not discovered".
      // This claim test MUST stay a superset (looser or equal) of
      // isStashpadClaimant (0.519.5) — it deliberately drops the ROOT_ID/attachments
      // clause so a drift there can't make this stricter and skip an orphan.
      // After layout-ready the path below is unchanged; the skipped
      // knownStashpadFolders refresh is redone by the layout-ready handler.
      if (!this.app.workspace.layoutReady && !file.parent?.children.some((c) => {
        if (!(c instanceof TFile) || c.extension !== "md") return false;
        const fm = this.app.metadataCache.getFileCache(c)?.frontmatter as { id?: unknown; parent?: unknown } | undefined;
        return !!readId(fm?.id)?.trim() && !!fm && "parent" in fm;
      })) return;
      if (!this.discoverStashpadFolders().includes(dir)) return;
      if (this.secureFolderOf(dir)) return;   // 0.618.0: the secure hold
      // Defer to give metadataCache time to parse the frontmatter.
      window.setTimeout(() => { void this.fixOrphanParentForFile(file); }, 800);
    };
    // 0.72.5: bare .md files dropped into <stashpad>/<importSub>/ get
    // adopted into the parent Stashpad — move them up to the folder
    // root + stamp orphan frontmatter so they appear as Home-rooted
    // notes. Mirrors what .stash drops already do, but for raw
    // markdown the user shares without packaging.
    const onMaybeMarkdownImport = (file: TFile): void => {
      if (file.extension !== "md") return;
      const dropSub = (this.settings.importDropFolder || "").trim().replace(/^\/+|\/+$/g, "");
      if (!dropSub) return;
      const parent = file.parent?.path?.replace(/\/+$/, "") ?? "";
      const parentBase = parent.split("/").pop() ?? "";
      if (parentBase !== dropSub) return;
      // Stashpad folder is the parent of the dropSub.
      const stashFolder = parent.slice(0, parent.length - dropSub.length).replace(/\/+$/, "");
      if (!stashFolder || !this.discoverStashpadFolders().includes(stashFolder)) return;
      if (this.secureFolderOf(stashFolder)) return;   // 0.618.0: the secure hold
      // Defer to let the metadataCache parse the file, then move it
      // up + run the orphan-fix path. Picks a unique filename if a
      // name collision exists at the destination.
      window.setTimeout(() => { void this.adoptMarkdownDrop(file, stashFolder); }, 200);
    };
    this.registerEvent(this.app.vault.on("create", (file) => {
      if (file instanceof TFile) { onMaybeOrphan(file); onMaybeMarkdownImport(file); }
    }));
    this.registerEvent(this.app.vault.on("rename", (file) => {
      if (file instanceof TFile) { onMaybeOrphan(file); onMaybeMarkdownImport(file); }
    }));
    // 0.95.1: a Stashpad folder was deleted (panel button OR file explorer OR
    // anywhere) — close its open tabs + notify. The "delete" event fires after
    // the folder's notes are gone, so we rely on the knownStashpadFolders
    // snapshot (refreshed on every discoverStashpadFolders) to recognize it.
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (!(file instanceof TFolder)) return;
      const cleaned = file.path.replace(/\/+$/, "");
      if (this.knownStashpadFolders.has(cleaned)) void this.handleStashpadFolderDeleted(cleaned);
    }));
    // 0.86.5: when a note's FILE moves to a DIFFERENT folder (e.g. dragged in
    // Obsidian's file explorer), its `parent` still points at a note in the OLD
    // folder — a dangling parent that orphans it in the new one. The
    // missing-parent orphan-fix above doesn't catch this (the parent value is
    // present, just invalid here), so re-home such notes to Home. Gated on a
    // real cross-folder move, so in-folder reparents/renames are untouched.
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      // 0.618.0: never rewrite a plain file that landed in a secure folder.
      if (file instanceof TFile && !this.secureFolderOf(file.path)) this.maybeReHomeOnCrossFolderMove(file, oldPath);
    }));

    // 0.98.25 (Phase 4): archive folders — a note MOVED into a marked folder is
    // auto-encrypted after a settle window. Move-in only (rename event), never
    // create/edit, so a note being written can't be locked out from under you.
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (file instanceof TFile) this.maybeArchiveOnMoveIn(file, oldPath);
    }));

    // 0.149.2: a FOLDER was renamed (panel, file explorer, or a synced device).
    // Re-point every open Stashpad tab off the old path AND remap the path-keyed
    // settings — otherwise a tab left on the old name keeps writing there
    // (createNoteUnder / ensureAuthorFile / bootstrapFolder's ensureFolder+
    // ensureHomeNote on reload) and RESURRECTS the old folder. Fires for every
    // rename source, so it also covers file-explorer renames the panel path missed.
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (file instanceof TFolder) {
        this.remapLocalFolderState(oldPath, file.path); // 0.541.0
        // 0.541.1: only for Stashpads — a plain folder rename isn't a move to follow.
        if (this.knownStashpadFolders.has(oldPath.replace(/\/+$/, "")) || readFolderIdMap(this.app)[file.path]) recordFolderMove(this.app, oldPath, file.path);
        this.retargetStashpadViewsForFolderRename(oldPath, file.path);
        // 0.600.2: the encryption key caches follow too, so a locked folder moved
        // OUTSIDE Stashpad's unlock-first workflow (file explorer, sync) keeps its
        // unlocked session and its key instead of stranding its locked notes.
        try { this.encryption?.renameFolderPath(oldPath, file.path); } catch (e) { console.warn("[Stashpad] encryption key re-key on folder rename failed", e); }
        void this.remapFolderPathInSettings(oldPath, file.path);
      }
    }));
    // 0.541.0: a folder DELETED under an open tab. A rename made on another
    // machine (shared network drive, sync) arrives as delete + create, so this
    // is often a move in disguise: the tab shows "moved, renamed or deleted"
    // and looks for the folder instead of recreating an empty one.
    this.registerEvent(this.app.vault.on("delete", (file) => {
      if (!(file instanceof TFolder)) return;
      const p = file.path.replace(/\/+$/, "");
      for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
        const v = leaf.view as unknown as { noteFolder?: string; onFolderVanished?: () => void };
        if (typeof v?.onFolderVanished !== "function" || !v.noteFolder) continue;
        if (v.noteFolder === p || v.noteFolder.startsWith(p + "/")) v.onFolderVanished();
      }
    }));

    // 0.149.3: live-adopt settings that arrive from ANOTHER device (Obsidian Sync
    // rewriting our data.json) — so folder-panel pins/hides sync in WITHOUT a
    // reload. The "raw" vault event fires for files under `.obsidian/`. We filter
    // to our own data.json, then re-read + adopt the collision-protected keys and
    // refresh the folder panel. Our own writes are skipped via the settingsRev
    // guard in onExternalDataJsonChange.
    // 0.189.0: watch every file the settings store owns, not just data.json — the
    // split files need the same "another window wrote this" adoption path.
    // 0.608.0: the set is rebuilt whenever the config folder changes. It used to be
    // computed once here, at startup, so turning the config folder on (or moving
    // it) mid-session left its files unwatched until the plugin reloaded — other
    // devices' changes to snippets, views, menus, templates and folder appearance
    // weren't picked up live. Checking the folder per event is one string compare.
    let watchedFor: string | null | undefined;
    let ownedPaths = new Set<string>();
    this.registerEvent((this.app.vault as any).on("raw", (changedPath: string) => {
      const cf = this.store.getConfigFolder();
      if (cf !== watchedFor) { ownedPaths = new Set(this.store.watchPaths()); watchedFor = cf; }
      if (ownedPaths.has(changedPath)) this.scheduleExternalDataJsonReload();
    }));

    // 0.79.1: auto-import — any file appearing directly in a Stashpad
    // folder root (not a reserved subfolder, not an existing note) gets
    // turned into a note. The service guards + debounces internally.
    // 0.465.0: a loose file dropped into the designated import DROP subfolder is
    // an always-on inbox — import it into the parent folder regardless of the
    // autoImport toggle (the deliberate exception the user asked for). Otherwise
    // fall through to the normal root auto-import (gated on autoImport).
    const onLooseFileEvent = (file: TAbstractFile): void => {
      // 0.618.0: nothing is imported into a secure folder before step 4 (the
      // import would write plain notes there). Leave the file, say so (Q5-A).
      if (this.secureFolderOf(file.path)) { this.warnPlainFileInSecureFolder(file); return; }
      if (file instanceof TFile) {
        if (this.importService.isDropInboxLooseFile(file)) { void this.importService.importDropInboxFile(file); return; }
        this.importService.enqueue(file);
      } else if (file instanceof TFolder) {
        this.importService.enqueueFolder(file);
      }
    };
    this.registerEvent(this.app.vault.on("create", onLooseFileEvent));
    this.registerEvent(this.app.vault.on("rename", onLooseFileEvent));

    // Multiplayer: keep settings.authorName in sync with the on-disk
    // _authors stub file basenames. If the user renames their author
    // file in Obsidian (file explorer), we update the setting and
    // propagate the new name back across every Stashpad's _authors
    // folder so all stubs stay aligned. Reverse direction (settings →
    // files) lives in syncAuthorFilesToName, called from the settings
    // tab's onChange.
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (!(file instanceof TFile)) return;
      void this.maybeAdoptAuthorRename(file, oldPath);
    }));

    // 0.76.31: detect when a newer plugin build has synced in but
    // Obsidian is still running the old code (no hot-reload). Check
    // shortly after load (let Sync settle) and whenever the app
    // foregrounds. Nudges the user to reload so they're not stuck on
    // stale code (the "old UI after opening the app" report).
    this.registerDomEvent(window, "focus", () => void this.checkForSyncedBuild());
    // 0.201.1: cross-vault cut handshake — returning to this vault after
    // pasting the cut elsewhere surfaces the "delete the originals?" modal.
    this.registerDomEvent(window, "focus", () => void this.checkXvCutAck());
    // 0.624.0: live refresh checks at once when you come back to Obsidian.
    this.registerDomEvent(window, "focus", () => this.liveRefresher?.onFocus());
    // 0.209.3: ALSO poll for the ack while a cut is pending. Focus-only meant the
    // "delete the originals?" modal never appeared until the user clicked back
    // into the source window — with two vaults side by side, the natural flow is
    // to paste in vault B and watch vault A ask, without a click. readXvAck is a
    // cheap synchronous electron read, and the poll body is a no-op unless a cut
    // is actually pending. Caveat: Chromium throttles timers in OCCLUDED
    // windows, so a fully covered source vault may still wait for focus — but
    // side-by-side (the workflow this exists for) is not occluded.
    this.registerInterval(window.setInterval(() => {
      if (this.pendingXvCut) void this.checkXvCutAck();
    }, 3000));
    window.setTimeout(() => void this.checkForSyncedBuild(), 5000);
    // 0.215.0: one-shot nudge if Obsidian's automatic link updating is off.
    // Late enough not to compete with startup, and it self-suppresses after the
    // user has seen it once (see maybeWarnLinkUpdatesOff).
    window.setTimeout(() => this.maybeWarnLinkUpdatesOff(), 9000);
    // 0.92.2: also poll periodically. Focus + one-shot-at-5s missed the case
    // where a newer build lands WHILE the window stays focused (a fresh deploy,
    // or Sync pushing a build mid-session) — without a refocus nothing
    // re-checked, so the reload nudge never appeared. A 45s poll catches it.
    // (checkForSyncedBuild dedupes on version, so a quiet vault costs one cheap
    // manifest read per tick and shows the toast at most once per new version.)
    this.registerInterval(window.setInterval(() => void this.checkForSyncedBuild(), 45_000));
  }


  /** 0.215.0: Obsidian's "Automatically update internal links" is a global
   *  preference Stashpad quietly DEPENDS on, and it is off for a fair number of
   *  people who have never had a reason to think about it.
   *
   *  Why it matters here more than for most plugins: Stashpad re-slugs a note's
   *  FILENAME roughly 30 seconds after its first line changes, via
   *  fileManager.renameFile. With that setting on, Obsidian repoints every
   *  `[[wikilink]]` to the renamed note. With it OFF, each of those renames
   *  silently breaks every link pointing at that note — and re-slugging is
   *  routine, not an edge case, so the damage accumulates quietly.
   *
   *  Deliberately NOT auto-enabled. It is a vault-wide Obsidian preference and
   *  flipping someone's global config from a plugin is not ours to do; the user
   *  may have turned it off on purpose. Explain the consequence, point at the
   *  setting, and let them decide.
   *
   *  Shown at most once per install. The Settings tab keeps a permanent warning
   *  (see the Maintenance section) so the information stays findable after this
   *  toast is dismissed. */
  maybeWarnLinkUpdatesOff(): void {
    try {
      if (!this.linkUpdatesDisabled()) return;
      // 0.246.0: this used to fire ONCE EVER (gated on linkUpdateWarningShown)
      // and then stay quiet while links kept breaking. The condition it warns
      // about is ongoing and silently destructive — a renamed note leaves dead
      // `[[links]]` behind with no error — so the reminder now recurs each
      // launch for as long as the setting is off, and stops by itself the
      // moment it is turned on. A notice you can dismiss but that comes back
      // while the problem persists is the point.
      this.notifications.show({
        message:
          "Obsidian's **Automatically update internal links** is OFF.\n"
          + "Stashpad renames a note's file when its first line changes, and with that setting off "
          + "Obsidian won't repoint `[[links]]` to the renamed note — so those links break silently.\n"
          + "Turn it on in Obsidian's **Settings → Files and links**. This reminder will keep appearing "
          + "while the setting is off.",
        kind: "warning",
        category: "system",
        duration: 0,
      });
    } catch (e) {
      console.warn("[Stashpad] link-update check failed", e);
    }
  }

  /** True when Obsidian's automatic internal-link updating is definitively OFF.
   *  `alwaysUpdateLinks` is undefined on a vault that has never touched the
   *  setting, and Obsidian's own default is ON — so treat only an explicit
   *  false as disabled, and never warn on "unknown". */
  linkUpdatesDisabled(): boolean {
    const cfg = (this.app.vault as { getConfig?: (k: string) => unknown }).getConfig?.("alwaysUpdateLinks");
    return cfg === false;
  }

  /** 0.76.31: compare the version Obsidian LOADED (this.manifest, read
   *  from manifest.json at launch) against the manifest.json currently
   *  on disk. If they differ, a different build has synced in since
   *  launch and the user is running stale code — surface a persistent
   *  notice with a Reload action. 0.89.1: the action now runs the FULL app
   *  reload ("Reload app without saving") — plugin disable/enable often left
   *  the renderer on the cached old main.js, so the update "didn't take".
   *  Notifies once per detected on-disk version. */
  private notifiedBuildVersion: string | null = null;
  /** On-disk version seen on the PREVIOUS check — must match the current one before
   *  we announce it, so a mid-sync manifest churn doesn't spam the notice. */
  private pendingBuildVersion: string | null = null;
  private async checkForSyncedBuild(): Promise<void> {
    try {
      const dir = (this.manifest as any).dir as string | undefined;
      if (!dir) return;
      const path = `${dir.replace(/\/+$/, "")}/manifest.json`;
      const adapter = this.app.vault.adapter;
      if (!(await adapter.exists(path))) return;
      const onDisk = JSON.parse(await adapter.read(path))?.version as string | undefined;
      const loaded = this.manifest.version;
      if (typeof onDisk !== "string" || !onDisk || onDisk === loaded) return;
      // 0.76.35: ONLY nudge when the on-disk build is strictly newer than
      // what's running. If on-disk is OLDER (e.g. Obsidian Sync pushed a
      // stale manifest.json back onto disk — a known Sync regression),
      // reloading wouldn't help and the nudge would recur on every window
      // focus forever. Silently ignore older/equal on-disk versions.
      if (!this.isSemverGreater(onDisk, loaded)) return;
      if (this.notifiedBuildVersion === onDisk) return;
      // 0.190.0: require the on-disk version to hold STILL across two consecutive
      // checks before nudging. Mid-sync, manifest.json can land, get rewritten, or
      // flip versions repeatedly — announcing each transient state is what spammed
      // the notice during a big sync. Waiting one interval means we only ever
      // announce a build that actually settled.
      if (this.pendingBuildVersion !== onDisk) {
        this.pendingBuildVersion = onDisk;
        this.resetBuildNoticeDefer();
        return;
      }
      // 0.536.0: hold the notice while Obsidian Sync is still mid-sync. A build
      // usually arrives as three files (main.js, manifest.json, styles.css) and
      // Sync can land the manifest before the others, so "Reload app" offered
      // mid-sync could load a half-arrived build. Wait until Sync has been idle
      // for two consecutive checks, but never longer than BUILD_NOTICE_MAX_DEFER_MS,
      // so a stuck or endlessly busy Sync can't swallow the notice for good.
      if (this.shouldDeferBuildNoticeForSync()) {
        this.scheduleBuildRecheck();
        return;
      }
      this.resetBuildNoticeDefer();
      this.notifiedBuildVersion = onDisk;
      this.notifications.show({
        // 0.214.1: say what is actually known. checkForSyncedBuild only compares
        // the version loaded at launch against the one now on disk — it never
        // checks whether Obsidian Sync is even enabled, and a newer build lands
        // on disk from BRAT, a manual install, the community-store updater, or a
        // local `pnpm run deploy` with Obsidian open. "Synced in" was wrong for
        // every one of those.
        message: `A newer Stashpad build is installed (\`${loaded}\` → \`${onDisk}\`). Reload the app to apply it.`,
        kind: "info",
        category: "system",
        duration: 0,
        actions: [{
          label: "Reload app",
          onClick: () => this.reloadAppForUpdateWhenSynced(),
        }],
      });
    } catch (e) {
      console.debug("[Stashpad] synced-build check failed", e);
    }
  }

  /** 0.536.0: state for holding the update notice while Obsidian Sync works. */
  private buildNoticeDeferredSince: number | null = null;
  private buildRecheckTimer: number | null = null;
  /** When Sync was first seen idle in the current run of idle checks. Sync goes
   *  briefly idle between batches, so idle must hold for BUILD_RECHECK_MS. */
  private syncIdleSince: number | null = null;
  private static readonly BUILD_RECHECK_MS = 5_000;
  private static readonly BUILD_NOTICE_MAX_DEFER_MS = 10 * 60_000;

  /** Obsidian Sync's status, or null when the core plugin is off or absent.
   *  getStatus() is internal API: "uninitialized" | "disconnected" | "error" |
   *  "paused" | "syncing" | "synced". Anything unexpected reads as null so a
   *  future Obsidian change can only make the notice show sooner, never hide it. */
  private obsidianSyncStatus(): string | null {
    try {
      const sync = (this.app as unknown as {
        internalPlugins?: { plugins?: Record<string, { enabled?: boolean; instance?: { getStatus?: () => unknown } }> };
      }).internalPlugins?.plugins?.sync;
      if (!sync?.enabled) return null;
      const status = sync.instance?.getStatus?.();
      return typeof status === "string" ? status : null;
    } catch {
      return null;
    }
  }

  /** Should the update notice wait for Sync? Only "syncing" (actively moving
   *  files) and "uninitialized" (enabled but not started yet, e.g. right after
   *  launch) hold it. Paused, errored, or disconnected Sync isn't going to finish
   *  on its own, so waiting would just hide the notice. */
  private shouldDeferBuildNoticeForSync(): boolean {
    const status = this.obsidianSyncStatus();
    // Sync off entirely: nothing to wait for, show right away.
    if (status === null) return false;
    const now = Date.now();
    const busy = this.isSyncBusyStatus(status);
    if (busy) this.syncIdleSince = null;
    else if (this.syncIdleSince === null) this.syncIdleSince = now;
    if (this.syncIdleSince !== null && now - this.syncIdleSince >= StashpadPlugin.BUILD_RECHECK_MS) return false;
    if (this.buildNoticeDeferredSince === null) this.buildNoticeDeferredSince = now;
    if (now - this.buildNoticeDeferredSince >= StashpadPlugin.BUILD_NOTICE_MAX_DEFER_MS) {
      this.trace("update:sync-defer-timeout", { status });
      return false;
    }
    this.trace("update:sync-defer", { status });
    return true;
  }

  /** Re-check sooner than the 45s poll while the notice is being held. */
  private scheduleBuildRecheck(): void {
    if (this.buildRecheckTimer !== null) return;
    this.buildRecheckTimer = window.setTimeout(() => {
      this.buildRecheckTimer = null;
      void this.checkForSyncedBuild();
    }, StashpadPlugin.BUILD_RECHECK_MS);
  }

  /** "syncing" = moving files; "uninitialized" = enabled but not started yet. */
  private isSyncBusyStatus(status: string | null): boolean {
    return status === "syncing" || status === "uninitialized";
  }

  /** 0.536.1: the update notice's "Reload app" button. The notice itself waits
   *  for Sync (see shouldDeferBuildNoticeForSync), but it stays on screen, and
   *  Sync can start again before the user clicks. So the click checks too: if
   *  Sync is busy, show a "waiting" notice and reload once Sync has been idle
   *  for BUILD_RECHECK_MS. "Reload now" skips the wait; "Cancel" or dismissing
   *  the waiting notice abandons the reload. After BUILD_NOTICE_MAX_DEFER_MS it
   *  stops waiting and asks again rather than reloading out of the blue.
   *  The general "Reload without saving" menu item (view.ts) still reloads
   *  immediately — that one is a plain reload, not an update. */
  private syncReloadWait: { cancel: () => void } | null = null;
  reloadAppForUpdateWhenSynced(): void {
    if (!this.isSyncBusyStatus(this.obsidianSyncStatus())) { this.reloadAppForUpdate(); return; }
    if (this.syncReloadWait) return; // already waiting from an earlier click
    let timer: number | null = null;
    const stop = (): void => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
      this.syncReloadWait = null;
    };
    this.syncReloadWait = { cancel: stop };
    const notice = this.notifications.show({
      message: "Obsidian Sync is still syncing. Stashpad will reload as soon as it finishes.",
      kind: "info",
      category: "system",
      duration: 0,
      actions: [
        { label: "Reload now", onClick: () => { stop(); this.reloadAppForUpdate(); } },
        { label: "Cancel", onClick: () => stop() },
      ],
    });
    this.trace("update:reload-wait", { status: this.obsidianSyncStatus() });
    const started = Date.now();
    let idleSince: number | null = null;
    timer = window.setInterval(() => {
      // Dismissed (closed or clicked away) = the user changed their mind.
      if (notice && !notice.containerEl?.isConnected) { stop(); return; }
      const now = Date.now();
      if (this.isSyncBusyStatus(this.obsidianSyncStatus())) idleSince = null;
      else if (idleSince === null) idleSince = now;
      if (idleSince !== null && now - idleSince >= StashpadPlugin.BUILD_RECHECK_MS) {
        stop();
        notice?.hide();
        this.reloadAppForUpdate();
        return;
      }
      if (now - started >= StashpadPlugin.BUILD_NOTICE_MAX_DEFER_MS) {
        stop();
        notice?.hide();
        this.notifications.show({
          message: "Obsidian Sync still hadn't finished after 10 minutes, so Stashpad didn't reload.",
          kind: "warning",
          category: "system",
          duration: 0,
          actions: [{ label: "Reload anyway", onClick: () => this.reloadAppForUpdate() }],
        });
      }
    }, 1000);
  }

  /** Reset the Sync hold so the next new build starts its wait from scratch. */
  private resetBuildNoticeDefer(): void {
    this.buildNoticeDeferredSince = null;
    this.syncIdleSince = null;
  }

  /** 0.89.1: full app reload ("Reload app without saving") — the reliable way to
   *  pick up a freshly-synced build. Plugin disable/enable often left the
   *  renderer on the cached old main.js, so the update wouldn't take. Falls back
   *  to a raw window reload if the command isn't available. */
  reloadAppForUpdate(): void {
    // 0.89.1: leave a one-shot flag so the NEXT load un-ghosts deferred Stashpad
    // tabs. Obsidian defers inactive leaves on launch; after an update reload
    // they'd otherwise sit as blank "ghost" tabs (and dead buttons) until tapped.
    // (We can't activate them here — app:reload tears down this JS context.)
    try { window.localStorage?.setItem(UNGHOST_FLAG, "1"); } catch { /* private mode */ }
    try {
      if ((this.app as any).commands?.executeCommandById?.("app:reload")) return;
    } catch (e) {
      console.warn("[Stashpad] app:reload command failed", e);
    }
    try {
      window.location.reload();
    } catch {
      notify("Reload Obsidian (close + reopen) to apply the Stashpad update.");
    }
  }

  /** 0.89.1: if the last reload was our update-reload, load every deferred
   *  Stashpad leaf so the tabs render with the fresh code instead of showing as
   *  blank ghosts. One-shot (clears the flag); only un-ghosts OUR view type. */
  private async unghostStashpadTabsIfFlagged(): Promise<void> {
    let flagged = false;
    try { flagged = window.localStorage?.getItem(UNGHOST_FLAG) === "1"; } catch { /* ignore */ }
    if (!flagged) return;
    try { window.localStorage?.removeItem(UNGHOST_FLAG); } catch { /* ignore */ }
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      try {
        const l = leaf as any;
        if (l.isDeferred && typeof l.loadIfDeferred === "function") await l.loadIfDeferred();
      } catch (e) {
        console.warn("[Stashpad] un-ghost leaf failed", e);
      }
    }
  }

  /** Tiny semver-ish compare: is `a` greater than `b`? Pads to equal
   *  length, numeric per segment. Non-numeric segments compare as 0. */
  private isSemverGreater(a: string, b: string): boolean {
    const pa = a.split(".").map((n) => parseInt(n, 10) || 0);
    const pb = b.split(".").map((n) => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
      const x = pa[i] ?? 0, y = pb[i] ?? 0;
      if (x !== y) return x > y;
    }
    return false;
  }

  /** Author files live at "<stashpadFolder>/_authors/<safe-name>-<id>.md".
   *  Returns the {name, id} parsed from a path matching that pattern, or
   *  null if it doesn't fit. */
  private parseAuthorFilePath(path: string): { name: string; id: string } | null {
    const m = path.match(/\/_authors\/([^/]+?)-([a-z0-9]{4,12})\.md$/i);
    if (!m) return null;
    const name = m[1].replace(/-/g, " ");
    return { name, id: m[2] };
  }

  /** Convert an author display name to the safe filename component used
   *  in author file paths. Mirror of currentAuthorLink in view.ts. */
  private authorNameToSafe(name: string): string {
    return name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "author";
  }

  /** Forward sync: rename every existing author stub whose id matches
   *  this.settings.authorId so its filename reflects the new name.
   *  Idempotent (skips files already named correctly), so it's safe to
   *  call after every settings save. Walks all discovered Stashpads
   *  because each has its own _authors folder. */
  async syncAuthorFilesToName(): Promise<void> {
    const id = (this.settings.authorId ?? "").trim();
    const name = (this.settings.authorName ?? "").trim();
    if (!id || !name) return;
    const safe = this.authorNameToSafe(name);
    for (const folder of this.discoverStashpadFolders()) {
      const dir = `${folder}/_authors`;
      if (!(await this.app.vault.adapter.exists(dir))) continue;
      for (const file of this.app.vault.getMarkdownFiles()) {
        if (!file.path.startsWith(dir + "/")) continue;
        const parsed = this.parseAuthorFilePath(file.path);
        if (!parsed || parsed.id !== id) continue;
        const targetPath = `${dir}/${safe}-${id}.md`;
        let target = file;
        if (file.path !== targetPath) {
          try {
            this.authorRenameInFlight.add(file.path);
            this.authorRenameInFlight.add(targetPath);
            await this.app.fileManager.renameFile(file, targetPath);
            const f2 = this.app.vault.getAbstractFileByPath(targetPath) as TFile | null;
            if (f2) target = f2;
          } catch (e) {
            // The rename never fired, so the reverse listener won't consume
            // these guard entries — drop them here or they leak forever and
            // later swallow a genuine user rename to/from one of these paths.
            this.authorRenameInFlight.delete(file.path);
            this.authorRenameInFlight.delete(targetPath);
            console.warn("[Stashpad] author file rename failed", e);
            continue;
          }
        }
        // Always refresh the stub's H1 + name/role/department frontmatter
        // even when no rename was needed (e.g. user only changed role).
        try { await this.refreshAuthorStub(target); } catch { /* ignore */ }
      }
    }
  }

  /** Rewrite an author stub file's H1 heading + aliases/role/department
   *  frontmatter to match the current settings. Idempotent. 0.77.4: the
   *  display name now lives in the Obsidian-native `aliases` array; the
   *  legacy custom `name` key is migrated away (deleted) here. */
  private async refreshAuthorStub(file: TFile): Promise<void> {
    const name = (this.settings.authorName ?? "").trim();
    const role = (this.settings.authorRole ?? "").trim();
    const dept = (this.settings.authorDepartment ?? "").trim();
    if (!name) return;
    try {
      const raw = await this.app.vault.read(file);
      const replaced = raw.replace(/^# .*$/m, `# ${name}`);
      if (replaced !== raw) await this.app.vault.modify(file, replaced);
      await this.app.fileManager.processFrontMatter(file, (m: any) => {
        // Stashpad owns these stubs, so the alias list is authoritative:
        // set it to exactly the current display name. This avoids
        // accumulating stale names across renames (an old name would
        // otherwise linger as an "extra" alias). Migrate off the legacy
        // custom `name` key.
        m.aliases = [name];
        delete m.name;
        if (role) m.role = role; else delete m.role;
        if (dept) m.department = dept; else delete m.department;
      });
    } catch (e) {
      console.warn("[Stashpad] refreshAuthorStub failed", e);
    }
  }

  /** Track in-flight renames we initiated so the reverse listener
   *  (maybeAdoptAuthorRename) can ignore them and avoid feedback loops. */
  private authorRenameInFlight = new Set<string>();

  /** Reverse sync: when an author stub is renamed in the vault by the
   *  user (or any external process), pick up the new display name and
   *  update settings.authorName. The forward sync runs after to
   *  propagate the change to author stubs in other Stashpad folders. */
  private async maybeAdoptAuthorRename(file: TFile, oldPath: string): Promise<void> {
    // Delete BOTH guard entries (syncAuthorFilesToName adds the old AND the
    // target path) — a short-circuiting `||` would consume only one and leak
    // the other permanently. Non-short-circuiting so both always run.
    const wasSelf = this.authorRenameInFlight.delete(file.path);
    const wasOld = this.authorRenameInFlight.delete(oldPath);
    if (wasSelf || wasOld) return;
    const parsed = this.parseAuthorFilePath(file.path);
    if (!parsed) return;
    const id = (this.settings.authorId ?? "").trim();
    if (!id || parsed.id !== id) return;
    const newName = parsed.name.trim();
    const oldName = (this.settings.authorName ?? "").trim();
    if (!newName || newName === oldName) return;
    this.settings.authorName = newName;
    await this.saveSettings();
    // saveSettings records the registry name silently (0.497.0); a vault
    // rename of the stub is a deliberate rename, so log the single event.
    this.authorRegistry.noteRename(id, oldName, newName);
    await this.syncAuthorFilesToName();
  }

  /** 0.72.5: move a markdown file that landed in <stashpad>/<importSub>
   *  up into the Stashpad root, then stamp Home-rooted frontmatter.
   *  Adopts files a user dropped without packaging into a .stash —
   *  they show up as fresh top-level notes ready to be reparented. */
  private async adoptMarkdownDrop(file: TFile, stashFolder: string): Promise<void> {
    try {
      // Pick a non-colliding destination filename. If <basename>.md
      // already exists in the Stashpad root, append "-1", "-2", … until
      // we find a free slot.
      const adapter = this.app.vault.adapter;
      let destName = file.name;
      const dot = destName.lastIndexOf(".");
      const stem = dot > 0 ? destName.slice(0, dot) : destName;
      const ext = dot > 0 ? destName.slice(dot) : "";
      let suffix = 0;
      while (await adapter.exists(`${stashFolder}/${destName}`)) {
        suffix += 1;
        destName = `${stem}-${suffix}${ext}`;
      }
      const destPath = `${stashFolder}/${destName}`;
      await this.app.fileManager.renameFile(file, destPath);
      // The rename event re-fires onMaybeOrphan via the registered
      // listener, which runs the standard frontmatter backfill. We
      // also call it directly here so the timing is deterministic
      // (no race against the metadataCache reparse) and the user sees
      // the adoption notice promptly.
      const moved = this.app.vault.getAbstractFileByPath(destPath);
      if (moved instanceof TFile) {
        // Small delay so metadataCache catches up to the new path.
        window.setTimeout(() => { void this.fixOrphanParentForFile(moved); }, 500);
      }
      this.notifications.show({
        message: `Imported \`${file.name}\` → \`${stashFolder}\``,
        kind: "success",
        category: "import",
        folder: stashFolder,
        affectedPaths: [destPath],
      });
    } catch (e) {
      console.warn("Stashpad: markdown drop adoption failed", e);
      this.notifications.show({
        message: `Couldn't import \`${file.name}\`: ${(e as Error).message}`,
        kind: "error",
        category: "import",
      });
    }
  }

  /** Single-file version of fixOrphanParents. Stamps id/parent/created
   *  iff each is missing. Never overwrites an existing value. Never stamps
   *  `parent` on a Home (id __root__): its `parent: null` is canonical. */
  private async fixOrphanParentForFile(file: TFile): Promise<void> {
    try {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
        | { id?: unknown; parent?: unknown; created?: unknown } | undefined;
      // 0.527.0: readId — a bare all-digit id (YAML number) IS an id. With
      // typeof it read as missing and a fresh id was minted over it, orphaning
      // every child whose `parent` still named the old one.
      const idStr = readId(fm?.id)?.trim() ?? "";
      const p = fm?.parent;
      const hasParent = typeof p === "string" ? p.trim() !== "" : (p !== undefined && p !== null);
      const hasCreated = hasFmValue(fm?.created);   // 0.527.1: a number counts
      const addId = !idStr;
      // 0.523.3: a Home (id __root__) has `parent: null` by design, so it is
      // never an orphan. Without this, every post-layout create/rename event
      // on a Home (a Home synced or copied into an already-discovered folder,
      // a legacy-Home rename, a folder rename, a manual move) wrote
      // `parent: __root__` into it — sync churn plus a false
      // "Adopted … → Home" notice and parent_change log entry.
      const addParent = !hasParent && idStr !== ROOT_ID;
      const addCreated = !hasCreated;
      if (!addId && !addParent && !addCreated) return;

      let stampedId: string | undefined;
      let stampedParent = false;
      let stampedCreated = false;
      await this.app.fileManager.processFrontMatter(file, (m) => {
        // Re-check inside the write against the file's TRUE frontmatter
        // (the metadataCache may have been stale when we built this
        // task — common on mobile right after a sync brings the file
        // in). Only modify slots that are actually empty on disk.
        if (addId) {
          const cur = readId(m.id)?.trim() ?? "";   // 0.527.0: number ids count
          if (!cur) { stampedId = this.mintNoteId(); m.id = stampedId; }
        }
        if (addParent) {
          const cur = m.parent;
          const set = typeof cur === "string" ? cur.trim() !== "" : (cur !== undefined && cur !== null);
          // 0.523.3: same Home exemption, checked against the true frontmatter
          // in case the cache was stale when addParent was decided.
          const isHome = typeof m.id === "string" && m.id.trim() === ROOT_ID;
          if (!set && !isHome) { m.parent = ROOT_ID; stampedParent = true; }
        }
        if (addCreated) {
          if (!hasFmValue(m.created)) { m.created = new Date(file.stat.ctime).toISOString(); stampedCreated = true; }
        }
      });
      // No-op if the file was already valid (the cache was stale but the
      // disk content was fine). Don't log, don't notify.
      if (!stampedId && !stampedParent && !stampedCreated) return;
      const log = this.newLog();
      const id = stampedId || idStr;
      if (id) {
        await log.append({
          type: "parent_change", id,
          payload: { from: null, to: ROOT_ID, reason: "orphan_auto_fix", path: file.path,
            addedId: !!stampedId, addedParent: stampedParent, addedCreated: stampedCreated },
        });
      }
      this.notifications.show({
        message: `Adopted \`${file.basename}\` → Home`,
        kind: "success",
        category: "import",
        folder: file.parent?.path?.replace(/\/+$/, "") ?? undefined,
        affectedIds: id ? [id as StashpadId] : undefined,
        affectedPaths: [file.path],
        open: this.adoptionOpenTarget([file]),
      });
    } catch (e) {
      console.warn("Stashpad: orphan auto-fix failed", e);
    }
  }

  /** 0.86.5: paths with a pending re-home check (de-dupes burst rename events). */
  private reHomePending = new Set<string>();

  /** A markdown note's file just moved. If it landed in a DIFFERENT Stashpad
   *  folder and its `parent` points at a note that isn't in the new folder,
   *  re-home it to ROOT after a debounce (lets the metadata cache settle and
   *  lets a Stashpad-initiated move stamp the correct parent first). */
  private maybeReHomeOnCrossFolderMove(file: TFile, oldPath: string): void {
    if (file.extension !== "md") return;
    const newDir = file.parent?.path?.replace(/\/+$/, "") ?? "";
    const slash = oldPath.lastIndexOf("/");
    const oldDir = (slash >= 0 ? oldPath.slice(0, slash) : "").replace(/\/+$/, "");
    if (newDir === oldDir) return;                                  // not a cross-folder move
    if (!this.discoverStashpadFolders().includes(newDir)) return;   // not moved into a Stashpad
    if (this.reHomePending.has(file.path)) return;
    this.reHomePending.add(file.path);
    window.setTimeout(() => {
      this.reHomePending.delete(file.path);
      void this.reHomeDanglingParent(file, newDir);
    }, 900);
  }

  /** Set `parent` to ROOT iff the note's current parent is a non-ROOT id with
   *  no matching note in `dir`. Conservative: a present, resolvable parent (and
   *  one Stashpad's own move already fixed) is left alone. */
  private async reHomeDanglingParent(file: TFile, dir: string): Promise<void> {
    try {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
        | { id?: unknown; parent?: unknown } | undefined;
      // 0.527.0: readId/sameId. A quoted `parent: "42"` must resolve to a note
      // whose id is still the bare number 42 (and vice versa); with `===` that
      // parent looked absent and the note was re-homed to Home.
      const id = readId(fm?.id)?.trim() ?? "";
      const parent = readId(fm?.parent)?.trim() ?? "";
      if (!id || !parent || parent === ROOT_ID) return;            // no id / no or home parent
      const parentInFolder = this.app.vault.getMarkdownFiles().some((f) =>
        (f.parent?.path?.replace(/\/+$/, "") ?? "") === dir
        && sameId(this.app.metadataCache.getFileCache(f)?.frontmatter?.id, parent));
      if (parentInFolder) return;                                  // parent resolves here — fine
      await this.app.fileManager.processFrontMatter(file, (m: any) => {
        // re-check against disk truth (cache may have lagged)
        const cur = readId(m.parent)?.trim() ?? "";
        if (cur && cur !== ROOT_ID) m.parent = ROOT_ID;
      });
      await this.newLog().append({
        type: "parent_change", id,
        payload: { from: parent, to: ROOT_ID, reason: "rehome_cross_folder_move", path: file.path },
      });
      notify(`Re-homed ${file.basename} → Home (its parent isn't in this folder)`);
    } catch (e) {
      console.warn("[Stashpad] re-home on cross-folder move failed", e);
    }
  }

  private async autoImportStash(file: TFile, destFolder: string): Promise<void> {
    if (this.secureFolderOf(destFolder)) return;   // 0.618.0: the secure hold (writes plain notes)
    try {
      const raw = new Uint8Array(await this.app.vault.readBinary(file));
      // 0.84.16: an encrypted .stash arriving via the live drop-watcher is NOT
      // prompted inline anymore — park it and surface the same non-blocking
      // "import?" notification as the sweep (notification-first; the password
      // modal opens only when you click "Import now"). Don't trash the source.
      if (isEncryptedStash(raw)) {
        this.importService.parkEncrypted(file.path);
        this.notifyPendingEncrypted();
        return;
      }
      // Plain .stash imports straight away.
      const buf = await resolveStashBytes(this.app, raw);
      if (!buf) return;
      const view = getActiveView();
      const existingIds = new Set<string>();
      if (view && typeof (view).collectExistingIds === "function" && (view).noteFolder === destFolder) {
        // Reuse the active view's tree if it already points at the destination folder.
        for (const id of (view).collectExistingIds() as Set<string>) existingIds.add(id);
      } else {
        // Otherwise scan the destination folder ourselves.
        for (const f of this.app.vault.getMarkdownFiles()) {
          if (!f.path.startsWith(destFolder + "/")) continue;
          const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
          if (typeof id === "string") existingIds.add(id);
        }
      }
      const summary = await importStashZip(this.app, buf, destFolder, existingIds, { stripReserved: true });
      try {
        await this.newLog().append({
          type: "stash_import",
          id: ROOT_ID,
          payload: {
            from: file.path, into: destFolder,
            noteCount: summary.notesWritten,
            attachmentsWritten: summary.attachmentsWritten,
            collisionsRenamed: summary.collisionsRenamed,
            auto: true,
          },
        });
      } catch { /* ignore */ }
      // Send the processed file to trash (respects the user's "Deleted files" setting in Obsidian).
      try { await trashVaultFile(this.app, file); } catch { /* ignore */ }
      const parts = [`Auto-imported ${summary.notesWritten} note${summary.notesWritten === 1 ? "" : "s"} from ${file.name}`];
      if (summary.attachmentsWritten) parts.push(`+ ${summary.attachmentsWritten} attachment${summary.attachmentsWritten === 1 ? "" : "s"}`);
      if (summary.collisionsRenamed) parts.push(`(${summary.collisionsRenamed} renamed)`);
      this.notifications.show({
        message: parts.join(" "),
        kind: "success",
        category: "import",
        folder: destFolder,
      });
      if (view && typeof (view).debouncedRender === "function") (view).debouncedRender();
    } catch (e) {
      this.notifications.show({
        message: `Stashpad: auto-import failed\nFile: \`${file.name}\`\nError: ${(e as Error).message}\nInspect with the buttons below — rename to .zip to crack it open in an archive tool.`,
        kind: "error",
        category: "import",
        affectedPaths: [file.path],
        // On failure, the source .stash is NOT trashed (only success
        // trashes), so the file is still at its drop path. Reveal /
        // Show actions point at it for inspection.
        actions: buildFileActions(this.app, file.path, Platform.isMobile),
      });
      console.error(e);
    }
  }

  /** Resolve a Stashpad id → all author + contributor ids for that
   *  note. Author lives in frontmatter as a wikilink (e.g.
   *  `[[demo/_authors/Jane-743jcy.md|Jane]]`); contributors is an
   *  array of the same shape. Each wikilink has the authorId as the
   *  `-<id>` suffix of the target's basename.
   *
   *  Returns the distinct list — for the history modal's
   *  Cross-author filter, "any party of an affected note differs
   *  from the actor" is enough to qualify.
   *
   *  O(n) per call (full vault scan). Acceptable since this fires
   *  only inside the history filter, not in any hot path. Returns
   *  [] when the id isn't found or all fields are absent / malformed. */
  lookupNoteAuthorIds(id: string): string[] {
    const out = new Set<string>();
    const extract = (raw: unknown): string | null => {
      if (typeof raw !== "string") return null;
      const m = raw.match(/-([a-z0-9]{4,12})(?:\.md)?(?:\||\]\])/i);
      return m ? m[1] : null;
    };
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      if (!sameId(fm?.id, id)) continue;
      const author = extract(fm?.author);
      if (author) out.add(author);
      const contribs = fm?.contributors;
      if (Array.isArray(contribs)) {
        for (const c of contribs) {
          const cid = extract(c);
          if (cid) out.add(cid);
        }
      }
      break;
    }
    return Array.from(out);
  }

  /** Back-compat wrapper for callers that just want the primary
   *  author. Unused since 0.55.15 — the history modal now consumes
   *  lookupNoteAuthorIds directly — but kept for downstream / future
   *  callers that need the simpler shape. */
  lookupNoteAuthorId(id: string): string | null {
    return this.lookupNoteAuthorIds(id)[0] ?? null;
  }

  /** Walk every folder in the vault that contains a Stashpad home note (id=__root__),
   *  ensure it has the import/export subfolders, and run the redundant-frontmatter
   *  backfill (parentLink + children) so older notes pick up the recovery fields.
   *  Used by the "Rebootstrap" button in settings to retrofit older folders. */
  /** 0.118.4: run rebootstrap with a persistent progress Notice (bar advances
   *  per folder, weighted by note count) that's replaced in place by a
   *  persistent success (or error) Notice. Shared by the settings button + the
   *  command so both get the same feedback. */
  /** 0.605.0: is another bulk file job in the way? Says so if it is. */
  private attachmentSplitBlocked(): boolean {
    if (this.attachmentSplitRunning) { notify("Stashpad: shared attachments are already being updated. Wait for that to finish first.", 6000); return true; }
    if (this.rebootstrapInProgress) { notify("Stashpad: Rebootstrap is running. Wait for it to finish, then try again.", 6000); return true; }
    if (this.datePrefixRenameRunning) { notify("Stashpad: file names are being updated. Wait for that to finish, then try again.", 6000); return true; }
    return false;
  }

  private repaintStashpadViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      (leaf.view as { forceReconcileRender?: () => void })?.forceReconcileRender?.();
    }
  }

  /** 0.605.0: check everything (read-only), show the preview, and only on
   *  confirm copy the chosen files, one at a time, behind a Stop button.
   *  `quiet` is for the end of Rebootstrap: no message when there's nothing to do. */
  async runAttachmentSplit(opts: { quiet?: boolean } = {}): Promise<void> {
    // Rebootstrap holds its flag for a short tail after it finishes.
    for (let i = 0; i < 40 && this.rebootstrapInProgress; i++) await new Promise((r) => window.setTimeout(r, 100));
    if (this.attachmentSplitBlocked()) return;
    let plan;
    try { plan = await planAttachmentSplit(this); }
    catch (e) { notify(`Stashpad: couldn't check shared attachments: ${(e as Error).message}`, 8000); return; }
    if (!plan.supported) {
      if (!opts.quiet) notify("Stashpad: attachments are stored in one shared place, so there is nothing to split. This only applies to the “Per-Stashpad” storage setting.", 8000);
      return;
    }
    if (!plan.items.length && (opts.quiet || !plan.keptShared.length)) {
      if (!opts.quiet) notify("Stashpad: no attachments are shared between folders.", 6000);
      return;
    }
    const modal = new SplitPreviewModal(this.app, this, plan);
    modal.open();
    const items = await modal.result;
    if (!items?.length || this.attachmentSplitBlocked()) return;
    this.attachmentSplitRunning = true;
    const ui = datePrefixProgressNotice("Copying shared attachments…");
    try {
      const r = await executeAttachmentSplit(this, items, { onProgress: ui.update, shouldStop: ui.stopRequested });
      ui.hide();
      this.repaintStashpadViews();
      notifySplitResult(this, r, () => { void this.undoAttachmentSplit(r.runId); });
    } catch (e) {
      ui.finish(false, "Could not finish copying", (e as Error).message);
    } finally {
      this.attachmentSplitRunning = false;
    }
  }

  /** 0.605.0: put a split back. No id means the most recent one not yet undone. */
  async undoAttachmentSplit(runId?: string): Promise<void> {
    if (this.attachmentSplitBlocked()) return;
    const runs = await findSplitRuns(this);
    const run = runId ? runs.find((r) => r.runId === runId) : runs.find((r) => !r.undone);
    if (!run || run.undone) { notify("Stashpad: there is no attachment split to undo.", 6000); return; }
    const count = run.logs.reduce((n, l) => n + l.log.entries.filter((e) => e.status === "done" || e.status === "partial").length, 0);
    const ok = await new Promise<boolean>((resolve) => {
      new ConfirmModal(this.app, "Undo attachment split", `Put ${count} attachment${count === 1 ? "" : "s"} back as shared files? Originals return from the archive, links point at them again, and the copies move to the trash. A copy that was edited since is kept.`, "Undo split", resolve).open();
    });
    if (!ok || this.attachmentSplitBlocked()) return;
    this.attachmentSplitRunning = true;
    try {
      const r = await undoSplitRun(this, run);
      this.repaintStashpadViews();
      const lines = [`Put ${r.restored} attachment${r.restored === 1 ? "" : "s"} back as shared.`];
      if (r.keptCopies.length) {
        lines.push(`Kept ${r.keptCopies.length} cop${r.keptCopies.length === 1 ? "y" : "ies"}:`);
        for (const k of r.keptCopies) lines.push(`• ${k.path}: ${k.reason}`);
      }
      for (const p of r.problems) lines.push(`• ${p.path.split("/").pop()}: ${p.reason}`);
      this.notifications.show({ message: lines.join("\n"), kind: r.keptCopies.length || r.problems.length ? "warning" : "success", category: "attachment", duration: r.problems.length ? 0 : 8000 });
    } catch (e) {
      this.notifications.show({ message: `Could not finish undoing the split: ${(e as Error).message}`, kind: "error", category: "attachment", duration: 0 });
    } finally {
      this.attachmentSplitRunning = false;
    }
  }

  /** 0.580.0: the "Add / Remove dates on file names" command: check
   *  everything (read-only), show what would change, and only on confirm rename
   *  the files one at a time behind a progress notice with a Stop button. */
  async runDatePrefixRename(mode: DatePrefixMode): Promise<void> {
    if (this.attachmentSplitRunning) { notify("Stashpad: shared attachments are still being copied. Wait for that to finish first.", 6000); return; }
    if (this.datePrefixRenameRunning) { notify("Stashpad: file names are already being updated. Wait for that to finish first.", 6000); return; }
    if (this.rebootstrapInProgress) { notify("Stashpad: Rebootstrap is running. Wait for it to finish, then try again.", 6000); return; }
    this.datePrefixRenameRunning = true;
    try {
      const checking = new Notice("Checking file names…", 0);
      let plan;
      try { plan = await planDatePrefixRenames(this, mode); } finally { checking.hide(); }
      const modal = new DatePrefixConfirmModal(this.app, plan);
      modal.open();
      if (!(await modal.result)) return;
      const ui = datePrefixProgressNotice(mode === "add" ? "Adding dates to file names…" : "Removing dates from file names…");
      try {
        const r = await executeDatePrefixRenames(this, plan, { onProgress: ui.update, shouldStop: ui.stopRequested });
        if (r.failed.length) console.warn("[Stashpad] date prefix: files skipped during the run", r.failed);
        ui.finish(true, r.stopped ? "Stopped" : "✓ Done", describeRun(mode, r));
      } catch (e) {
        ui.finish(false, "Could not update file names", (e as Error).message);
      }
    } finally {
      this.datePrefixRenameRunning = false;
    }
  }

  async runRebootstrapWithUI(): Promise<{ touched: string[]; fmChecked: number; fmWritten: number; slugsRenamed: number; authors: number; imported: number; attachmentsLinked: number; attachmentsRenamed: number; attachmentsSkipped: number; datesAdded: number }> {
    const notice = new Notice("", 0); // persistent until we replace/dismiss it
    const el = notice.noticeEl;
    el.empty();
    el.addClass("stashpad-progress-notice");
    el.createDiv({ cls: "stashpad-progress-title", text: "Rebootstrapping Stashpad folders…" });
    const bar = el.createDiv({ cls: "stashpad-progress-bar" });
    const fill = bar.createDiv({ cls: "stashpad-progress-fill" });
    const sub = el.createDiv({ cls: "stashpad-progress-sub", text: "Counting notes…" });
    const onProgress = (done: number, total: number, label: string): void => {
      const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
      fill.style.width = `${pct}%`;
      sub.setText(label ? `${label} · ${pct}%` : `${pct}%`);
    };
    try {
      const r = await this.rebootstrapAllFolders(onProgress);
      // 0.118.9: lead with the outcome, and say so explicitly when nothing
      // needed changing (so an empty-looking summary isn't ambiguous).
      const changes = r.imported + r.attachmentsLinked + r.attachmentsRenamed + r.fmWritten + r.slugsRenamed + r.datesAdded;
      const parts: string[] = [];
      parts.push(`Checked ${r.touched.length} folder${r.touched.length === 1 ? "" : "s"} (${r.fmChecked} note${r.fmChecked === 1 ? "" : "s"})`);
      if (changes === 0) {
        parts.push("everything already in sync — no changes needed");
      } else {
        if (r.fmWritten > 0) parts.push(`updated frontmatter on ${r.fmWritten} note${r.fmWritten === 1 ? "" : "s"}`);
        if (r.slugsRenamed > 0) parts.push(`renamed ${r.slugsRenamed} note${r.slugsRenamed === 1 ? "" : "s"} to match body`);
        if (r.imported > 0) parts.push(`imported ${r.imported} loose file${r.imported === 1 ? "" : "s"}`);
        if (r.attachmentsLinked > 0) parts.push(`linked attachments on ${r.attachmentsLinked} note${r.attachmentsLinked === 1 ? "" : "s"}`);
        if (r.attachmentsRenamed > 0) parts.push(`renamed ${r.attachmentsRenamed} attachment${r.attachmentsRenamed === 1 ? "" : "s"}`);
        if (r.datesAdded > 0) parts.push(`added dates to ${r.datesAdded} file name${r.datesAdded === 1 ? "" : "s"}`);
      }
      if (r.authors > 0) parts.push(`${r.authors} author${r.authors === 1 ? "" : "s"} in registry`);
      const leftAlone = this.rebootstrapLeftAlone.size;
      if (leftAlone > 0) parts.push(`left ${leftAlone} file${leftAlone === 1 ? "" : "s"} that appeared during the run for next time`);
      // Replace the progress notice in place with a persistent success notice.
      // (No need to animate the bar to 100% — el.empty() below removes it
      // synchronously before the browser can paint, so it would never show.)
      el.empty();
      el.removeClass("stashpad-progress-notice");
      el.addClass("stashpad-progress-done");
      el.createDiv({ cls: "stashpad-progress-title", text: "✓ Rebootstrap complete" });
      el.createDiv({ cls: "stashpad-progress-sub", text: `${parts.join("; ")}.` });
      if (r.attachmentsSkipped > 0) {
        notify(`Stashpad: ${r.attachmentsSkipped} attachment${r.attachmentsSkipped === 1 ? "" : "s"} need renaming, but skipped to protect links. Enable Settings → Files & Links → “Automatically update internal links”, then rebootstrap again.`, 12000);
      }
      // 0.605.0: not awaited, so Rebootstrap's own callers don't sit waiting on
      // a preview the user may leave open.
      if (this.settings.attachmentSplitInRebootstrap) void this.runAttachmentSplit({ quiet: true });
      return r;
    } catch (e) {
      el.empty();
      el.removeClass("stashpad-progress-notice");
      el.addClass("stashpad-progress-error");
      el.createDiv({ cls: "stashpad-progress-title", text: "Rebootstrap failed" });
      el.createDiv({ cls: "stashpad-progress-sub", text: (e as Error).message });
      throw e;
    }
  }

  async rebootstrapAllFolders(onProgress?: (done: number, total: number, label: string) => void): Promise<{ touched: string[]; fmChecked: number; fmWritten: number; slugsRenamed: number; authors: number; imported: number; attachmentsLinked: number; attachmentsRenamed: number; attachmentsSkipped: number; datesAdded: number }> {
    // 0.580.0: never alongside the add/remove-dates sweep (both rename files).
    if (this.datePrefixRenameRunning) {
      throw new Error("Adding or removing dates on file names is still running. Wait for it to finish (or stop it), then run Rebootstrap again.");
    }
    if (this.attachmentSplitRunning) {
      throw new Error("Shared attachments are still being copied. Wait for that to finish (or stop it), then run Rebootstrap again.");
    }
    // 0.604.0: one at a time. Two overlapping runs would act on each other's
    // half-finished renames, and the first run's tail timer below would lift
    // the second run's suppression early.
    if (this.rebootstrapInProgress) {
      throw new Error("Rebootstrap is still running or has only just finished. Try again in a moment.");
    }
    // 0.79.19: suppress contribution stamping for the duration (+ a short
    // tail to catch async link-rewrite modify events) so rebootstrap never
    // bumps `modified`/`created` or adds contributors.
    this.rebootstrapInProgress = true;
    this.rebootstrapLeftAlone.clear();
    this.rebootstrapKnownFiles = new Set(this.app.vault.getAllLoadedFiles());
    try {
      return await this.rebootstrapAllFoldersInner(onProgress);
    } finally {
      this.rebootstrapKnownFiles = null;
      window.setTimeout(() => {
        this.rebootstrapInProgress = false;
        // Suppression is lifted — repaint open Stashpad views ONCE so they
        // reflect the rebootstrapped tree (the per-note metadata renders were
        // dropped while rebootstrapInProgress was true).
        for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
          const v = leaf.view as { forceReconcileRender?: () => void };
          v?.forceReconcileRender?.();
        }
      }, 2500);
    }
  }

  private async rebootstrapAllFoldersInner(onProgress?: (done: number, total: number, label: string) => void): Promise<{ touched: string[]; fmChecked: number; fmWritten: number; slugsRenamed: number; authors: number; imported: number; attachmentsLinked: number; attachmentsRenamed: number; attachmentsSkipped: number; datesAdded: number }> {
    const ROOT_ID = "__root__";
    const seen = new Set<string>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
      if (id !== ROOT_ID) continue;
      const folder = f.parent?.path;
      if (folder) seen.add(folder);
    }
    // 0.118.4: progress weighting. Count each folder's notes ONCE here (no
    // persistent cache needed — we're about to walk everything anyway) so the
    // bar advances in proportion to folder size. `total` is the note count
    // across all home-note folders; a folder advances the bar by its own count.
    const fileCount = new Map<string, number>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const p = f.parent?.path;
      if (p && seen.has(p)) fileCount.set(p, (fileCount.get(p) ?? 0) + 1);
    }
    const progressTotal = Math.max(1, [...fileCount.values()].reduce((a, b) => a + b, 0));
    let progressDone = 0;
    onProgress?.(0, progressTotal, "Starting…");
    const importSub = (this.settings.importDropFolder || "").trim().replace(/^\/+|\/+$/g, "");
    const exportSub = (this.settings.exportFolder || "").trim().replace(/^\/+|\/+$/g, "");
    const touched: string[] = [];
    const ensureFolder = async (path: string) => {
      if (!path) return;
      if (await this.app.vault.adapter.exists(path)) return;
      try {
        await this.app.vault.createFolder(path);
      } catch (e) {
        const msg = (e as Error)?.message ?? "";
        if (!/already exists/i.test(msg)) throw e;
      }
    };
    let fmChecked = 0;
    let fmWritten = 0;
    let idsQuoted = 0;
    let idsUnsafe = 0;
    let slugsRenamed = 0;
    let imported = 0;
    let attachmentsRenamed = 0;
    let attachmentsSkipped = 0;
    // Renaming attachments only updates their links if Obsidian is configured
    // to do so; otherwise we detect-but-skip and warn (see rebootstrapFolderAttachments).
    const linkUpdatesOn = !!(this.app.vault as { getConfig?: (k: string) => unknown }).getConfig?.("alwaysUpdateLinks");
    const okfSet = new Set(this.okfActiveFolders());
    for (const folder of seen) {
      const fcount = fileCount.get(folder) ?? 1;
      onProgress?.(progressDone, progressTotal, `Processing “${folder.split("/").pop() || folder}” (${fcount} note${fcount === 1 ? "" : "s"})`);
      try {
        if (importSub) await ensureFolder(`${folder}/${importSub}`);
        if (exportSub) await ensureFolder(`${folder}/${exportSub}`);
        // 0.79.5: sweep any pre-existing loose files in the folder root
        // into notes (the rebootstrap "provision" for auto-import). Gated
        // on the autoImport setting so a user who turned it off isn't
        // surprised. Runs before the frontmatter backfill so the new notes
        // get stamped in the same pass.
        // 0.84.7: now goes through the shared importLooseInto (files +
        // folders), so rebootstrap also sweeps loose SUBFOLDERS into nested
        // note trees and inherits the reserved-merge / identity-preserving
        // adoption fixes — same code path as the standalone command.
        if (this.settings.autoImport) {
          try {
            const made = new Set<string>();
            const swept = await this.importService.importLooseInto(folder, { skip: this.rebootstrapIgnores, made });
            imported += swept.files + swept.folders + swept.stashes;
            // 0.604.1: the notes the sweep reports creating are this run's own
            // work, and the backfill below is meant to stamp them. Only those:
            // anything else that turned up meanwhile stays left alone.
            for (const p of made) {
              const f = this.app.vault.getAbstractFileByPath(p);
              if (f) this.rebootstrapKnownFiles?.add(f);
            }
          } catch (e) { console.warn("Stashpad: loose sweep failed", folder, e); }
        }
        // Standalone (no-view-required) frontmatter backfill: reads
        // metadata cache, skip-if-equal, writes only what's actually
        // different. Paced internally so multi-folder rebootstrap
        // doesn't stall the FS.
        // 0.271.7: a full rebootstrap also backfills readable aliases
        // (append-only). This is the "run rebootstrap again" path the user
        // means; the narrower recovery-link backfill stays alias-free.
        const stats = await rebootstrapFolderFrontmatter(this.app, folder, { writeAliases: true, skip: this.rebootstrapIgnores });
        fmChecked += stats.checked;
        fmWritten += stats.written;
        idsQuoted += stats.quoted;
        idsUnsafe += stats.unsafeIds;
        // 0.58.1: rename files whose slug no longer matches their body's
        // first line — catches notes from before the auto-retitle logic
        // landed (and any whose body was edited without the per-view
        // scheduleSlugRename firing).
        slugsRenamed += await this.rebootstrapFolderSlugs(folder);
        // 0.109.0: migrate legacy prefix-stamped attachments to suffix form.
        const att = await this.rebootstrapFolderAttachments(folder, linkUpdatesOn);
        attachmentsRenamed += att.renamed;
        attachmentsSkipped += att.skipped;
        // 0.102.x: rebootstrap also fixes OKF frontmatter + regenerates index.md
        // for OKF-enabled folders (those using the OKF template). The OKF-section
        // "Rebuild" button is just a scoped shortcut to this same pass — not an
        // alias for the whole rebootstrap.
        if (okfSet.has(folder.replace(/\/+$/, ""))) {
          try { await rebuildOkfForFolder(this.app, folder, { skip: this.rebootstrapIgnores }); } catch (e) { console.warn("Stashpad: OKF rebuild during rebootstrap failed", folder, e); }
        }
        touched.push(folder);
      } catch (e) {
        console.warn(`Stashpad: rebootstrap skipped ${folder}`, e);
      } finally {
        progressDone += fcount;
        onProgress?.(progressDone, progressTotal, `Processing “${folder.split("/").pop() || folder}”`);
      }
    }
    onProgress?.(progressTotal, progressTotal, "Finalizing…");
    // 0.77.6: rebootstrap is the catch-all full-vault repair, so refresh
    // the author registry cache from the same scan. This is read-only
    // w.r.t. the user's notes (it only rewrites the plugin-private
    // authors.json). NOTE: we deliberately do NOT restore deleted author
    // STUB files here — that creates files and a user may have deleted a
    // page on purpose; stub restoration stays an explicit action.
    let authors = 0;
    try { authors = (await this.rebuildAuthorRegistry()).total; }
    catch (e) { console.warn("Stashpad: rebootstrap author-registry rebuild failed", e); }
    // 0.79.18: convert any plain-text attachment frontmatter to links.
    let attachmentsLinked = 0;
    try { attachmentsLinked = await this.convertAttachmentsToLinks(); }
    catch (e) { console.warn("Stashpad: attachment-link conversion failed", e); }
    // 0.213.1: re-home attachments stranded in the wrong folder, and report the
    // shared ones. Runs AFTER convertAttachmentsToLinks so plain-text
    // attachment frontmatter has already become real links — otherwise those
    // references wouldn't be in resolvedLinks and their files would look
    // unreferenced.
    let strays = { moved: 0, shared: 0, unreferenced: 0, sharedPaths: [] as string[] };
    try { strays = await this.rehomeStrayAttachments(touched); }
    catch (e) { console.warn("Stashpad: stray-attachment re-home failed", e); }
    // 0.580.0: opt-in (fileDatePrefixInRebootstrap) — date the existing file
    // names too. Same plan-then-paced-rename sweep as the command, minus the
    // confirm step (turning the setting on is the consent). Skipped, with a
    // warning, when Obsidian would not update links. Runs AFTER the attachment
    // passes above, so attachment lists are already links and moved strays are
    // already in their final folder.
    let datesAdded = 0;
    if (this.settings.fileDatePrefixInRebootstrap) {
      try {
        const plan = await planDatePrefixRenames(this, "add", this.rebootstrapIgnores);
        if (plan.items.length && !plan.linkUpdatesOn) {
          notify(`Stashpad: ${plan.items.length} file name${plan.items.length === 1 ? "" : "s"} could get a date, but were skipped to protect links. Enable Settings → Files & Links → “Automatically update internal links”, then rebootstrap again.`, 12000);
        } else if (plan.items.length) {
          this.datePrefixRenameRunning = true;
          try {
            const r = await executeDatePrefixRenames(this, plan, {
              onProgress: (d, t) => onProgress?.(progressTotal, progressTotal, `Adding dates to file names (${d} of ${t})`),
            });
            datesAdded = r.renamed;
            if (r.failed.length) console.warn("[Stashpad] date prefix: skipped during rebootstrap", r.failed);
          } finally { this.datePrefixRenameRunning = false; }
        }
      } catch (e) { console.warn("Stashpad: adding dates to file names during rebootstrap failed", e); }
    }
    // 0.219.8: duplicate ids are exactly the kind of thing a maintenance sweep
    // should surface — but NOT silently repair. Re-minting changes note
    // identity, and a sync conflict copy may hold edits worth reading first, so
    // rebootstrap reports and offers; it never rewrites ids on its own.
    try {
      const dupes = this.duplicateGroupsEverywhere();
      if (dupes.length) {
        const hidden = dupes.reduce((n, f) =>
          n + f.groups.reduce((m, g) => m + g.files.filter((x) => !x.isShown).length, 0), 0);
        this.notifications.show({
          message: `Rebootstrap also found duplicate note ids: ${hidden} note${hidden === 1 ? " is" : "s are"} hidden `
            + `in ${dupes.length === 1 ? `**${dupes[0].folder}**` : `${dupes.length} folders`}. Nothing was changed.`,
          kind: "warning", category: "system", duration: 0,
          actions: [{ label: "Review duplicates", onClick: () => { this.openDuplicatesModal(dupes); } }],
        });
      }
    } catch (e) { console.warn("Stashpad: duplicate-id scan during rebootstrap failed", e); }
    // 0.605.0: files the user chose to keep shared aren't news. With the
    // Rebootstrap offer turned on, the preview is about to list them anyway.
    const keptShared = new Set(this.settings.attachmentAlwaysShared ?? []);
    const sharedPaths = this.settings.attachmentSplitInRebootstrap ? [] : strays.sharedPaths.filter((p) => !keptShared.has(p));
    if (strays.moved || sharedPaths.length) {
      const lines: string[] = [];
      if (strays.moved) lines.push(`Moved ${strays.moved} attachment${strays.moved === 1 ? "" : "s"} into the folder whose notes actually use ${strays.moved === 1 ? "it" : "them"}.`);
      if (sharedPaths.length) {
        const one = sharedPaths.length === 1;
        lines.push(
          `${sharedPaths.length} attachment${one ? " is" : "s are"} shared across several folders and ${one ? "was" : "were"} left in place. Deleting ${one ? "it" : "one"}, or the folder holding ${one ? "it" : "one"}, breaks the notes elsewhere that link to ${one ? "it" : "them"}.`,
          formatGroupedPaths(sharedPaths),
        );
      }
      this.notifications.show({
        message: lines.join("\n"),
        kind: sharedPaths.length ? "warning" : "success",
        category: "attachment",
        duration: sharedPaths.length ? 0 : 6000,
        actions: sharedPaths.length ? [{ label: "Give each folder a copy…", onClick: () => { void this.runAttachmentSplit(); } }] : [],
      });
    }
    // 0.527.0: record any bare all-digit ids Rebootstrap quoted (or had to skip).
    if (idsQuoted > 0 || idsUnsafe > 0) {
      void this.newLog().append({ type: "id_maintenance", id: "", payload: { what: "quote-numeric-ids", trigger: "rebootstrap", quoted: idsQuoted, unsafe: idsUnsafe, folders: touched.length } });
    }
    return { touched, fmChecked, fmWritten, slugsRenamed, authors, imported, attachmentsLinked, attachmentsRenamed, attachmentsSkipped, datesAdded };
  }

  /** Walk every Stashpad note in `folder`. For each one whose filename
   *  slug no longer matches its current body's first line, rename via
   *  fileManager.renameFile. Returns the number of files renamed.
   *  Standalone — no view dependency. 0.58.1. */
  private async rebootstrapFolderSlugs(folder: string): Promise<number> {
    const ROOT_ID = "__root__";
    const dir = folder.replace(/\/+$/, "");
    const stopwords = this.settings.slugStopWords ?? DEFAULT_STOPWORDS;
    let renamed = 0;
    const files = this.app.vault.getMarkdownFiles().filter((f) => {
      const p = f.parent?.path?.replace(/\/+$/, "") ?? "";
      return p === dir;
    });
    for (const file of files) {
      if (this.rebootstrapIgnores(file)) continue; // 0.604.0
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter;
      const fmIdRaw = fm?.id;
      const fmId = typeof fmIdRaw === "string" ? fmIdRaw : null;
      // Prefer the filename's `-<id>` suffix; fall back to the FRONTMATTER id
      // when the filename lacks one — but ONLY if it's a real 6-char note id, so
      // a hand-renamed Stashpad note (name stripped of its id) gets repaired
      // without ever renaming a foreign file that merely carries an `id:` field.
      const fnId = parseIdFromFilename(file.basename);
      const id = fnId ?? (isNoteId(fmId) ? fmId : null);
      if (!id || id === ROOT_ID) continue;
      // Confirm it's actually a Stashpad note (id matches frontmatter).
      if (fmId !== id) continue;
      try {
        const raw = await this.app.vault.cachedRead(file);
        const body = raw.startsWith("---")
          ? raw.slice(raw.indexOf("\n---", 3) + 4).replace(/^\r?\n/, "")
          : raw;
        const newSlug = bodyToSlug(body, stopwords);
        // 0.580.0: a date prefix is never added or stripped here; a title
        // rename carries it over (THE NO-FIGHT RULE in slug-service.ts).
        const desired = reslugName(file.name, newSlug, id, createdMsOf(fm?.created));
        if (!desired) continue;
        const newPath = file.parent ? `${file.parent.path}/${desired}` : desired;
        if (this.app.vault.getAbstractFileByPath(newPath)) continue;
        await this.app.fileManager.renameFile(file, newPath);
        renamed += 1;
      } catch (e) {
        console.warn(`Stashpad: slug rebootstrap skipped ${file.path}`, e);
      }
    }
    return renamed;
  }

  /** Migrate legacy prefix-stamped attachments (`<stamp>-name.ext`) in
   *  `<folder>/_attachments` to the suffix form (`name-<stamp>.ext`). Uses
   *  fileManager.renameFile so Obsidian rewrites the `![[links]]` in note bodies
   *  AND the `attachments` frontmatter — but ONLY when "Automatically update
   *  internal links" is on. When it's off, renaming would orphan every link, so
   *  we don't touch anything and report a `skipped` count instead; the caller
   *  warns the user to enable the setting and run again. 0.109.0. */
  private async rebootstrapFolderAttachments(
    folder: string,
    linkUpdatesOn: boolean,
  ): Promise<{ renamed: number; skipped: number }> {
    const dir = `${folder.replace(/\/+$/, "")}/_attachments`;
    const af = this.app.vault.getAbstractFileByPath(dir);
    if (!(af instanceof TFolder)) return { renamed: 0, skipped: 0 };
    // Snapshot first — renaming mutates the live children listing mid-loop.
    const files = af.children.filter((c): c is TFile => c instanceof TFile);
    let renamed = 0;
    let skipped = 0;
    for (const file of files) {
      if (this.rebootstrapIgnores(file)) continue; // 0.604.0
      const legacy = parseLegacyAttachmentPrefix(file.name);
      if (!legacy) continue;
      const desired = buildAttachmentName(legacy.rest, legacy.stamp);
      if (file.name === desired) continue;
      if (!linkUpdatesOn) { skipped += 1; continue; }
      const newPath = `${dir}/${desired}`;
      if (this.app.vault.getAbstractFileByPath(newPath)) continue;
      try {
        await this.app.fileManager.renameFile(file, newPath);
        renamed += 1;
        await new Promise((resolve) => window.setTimeout(resolve, 30));
      } catch (e) {
        console.warn(`Stashpad: attachment rebootstrap skipped ${file.path}`, e);
      }
    }
    return { renamed, skipped };
  }

  /** 0.213.1 (part 2 of the attachment-ownership work): re-home attachments that
   *  are stranded in the wrong Stashpad folder, and REPORT the ones that can't
   *  be re-homed rather than guessing.
   *
   *  These are the pre-existing strays — mostly from the composer bug fixed in
   *  0.213.0, where a file attached in folder A stayed in A/_attachments after
   *  the note was sent to B. Part 1 stops new ones being made; this cleans up
   *  what is already on disk.
   *
   *  The rule is deliberately conservative, and it is the whole design:
   *  - referenced by notes in exactly ONE folder, and that folder is not the one
   *    holding the file → move it there. Unambiguous, so act.
   *  - referenced from SEVERAL folders → leave it and report it. A file used by
   *    three folders has no correct single home; picking one would break the
   *    other two. This is the case the user asked about, and reporting is the
   *    honest answer.
   *  - referenced by nothing → leave it alone. It may be deliberate, and
   *    deleting or moving unreferenced files is not this pass's job.
   *
   *  Reads the reverse index from metadataCache.resolvedLinks (in-memory, and it
   *  includes embeds) rather than scanning bodies, so this stays cheap on a big
   *  vault. */
  private async rehomeStrayAttachments(
    folders: string[],
  ): Promise<{ moved: number; shared: number; unreferenced: number; sharedPaths: string[] }> {
    // attachment vault path -> the folders AND the individual notes referencing it.
    // The note paths matter: we rewrite their links ourselves (see below).
    const refFolders = new Map<string, Set<string>>();
    const refNotes = new Map<string, Set<string>>();
    const links = this.app.metadataCache.resolvedLinks ?? {};
    // 0.604.0: count by Stashpad folder, not by immediate parent. A note in
    // `A/archive` used to count as a different folder from `A`, so a file used
    // only inside A was reported as shared across several folders.
    const folderSet = new Set(folders.map((f) => f.replace(/\/+$/, "")));
    // 0.604.1: a file a mid-run note links to waits for the next run. That note
    // shouldn't decide where the file goes, and moving the file without
    // rewriting the note would break its link.
    const linkedFromNewNote = new Set<string>();
    for (const [src, targets] of Object.entries(links)) {
      const rawDir = src.includes("/") ? src.slice(0, src.lastIndexOf("/")) : "";
      const srcDir = owningFolder(rawDir, folderSet) ?? rawDir;
      const srcFile = this.app.vault.getAbstractFileByPath(src);
      const fromNewNote = !!srcFile && this.rebootstrapIgnores(srcFile);
      for (const target of Object.keys(targets ?? {})) {
        if (!target.includes("/_attachments/")) continue;
        if (fromNewNote) { linkedFromNewNote.add(target); continue; }
        let set = refFolders.get(target);
        if (!set) { set = new Set(); refFolders.set(target, set); }
        set.add(srcDir);
        let notes = refNotes.get(target);
        if (!notes) { notes = new Set(); refNotes.set(target, notes); }
        notes.add(src);
      }
    }

    let moved = 0, shared = 0, unreferenced = 0;
    const sharedPaths: string[] = [];
    for (const folder of folders) {
      const dir = `${folder.replace(/\/+$/, "")}/_attachments`;
      const af = this.app.vault.getAbstractFileByPath(dir);
      if (!(af instanceof TFolder)) continue;
      // Snapshot — renaming mutates the live children listing mid-loop.
      const files = af.children.filter((c): c is TFile => c instanceof TFile);
      for (const file of files) {
        if (this.rebootstrapIgnores(file) || linkedFromNewNote.has(file.path)) continue; // 0.604.0
        const refs = refFolders.get(file.path);
        if (!refs || refs.size === 0) { unreferenced += 1; continue; }
        if (refs.size > 1) { shared += 1; sharedPaths.push(file.path); continue; }
        const [only] = [...refs];
        const home = only.replace(/\/+$/, "");
        // Already where it belongs, or referenced from a non-Stashpad location
        // we shouldn't be moving things into.
        if (!home || home === dir.replace(/\/_attachments$/, "") || !folders.includes(home)) continue;
        const destDir = `${home}/_attachments`;
        const from = file.path;
        try {
          await this.ensureFolderPath(destDir);
          let target = `${destDir}/${file.name}`;
          for (let i = 1; i < 1000 && this.app.vault.getAbstractFileByPath(target); i++) {
            target = `${destDir}/${buildAttachmentName(file.name, `${i}`)}`;
          }
          // vault.rename, NOT fileManager.renameFile — and we rewrite the links
          // ourselves afterwards. fileManager's automatic link updating obeys the
          // user's "New link format" setting, which on the default "shortest"
          // rewrites Stashpad's ABSOLUTE `![[Folder/_attachments/x.png]]` down to
          // a bare `![[x.png]]`. That still resolves today, but it reintroduces
          // exactly the basename ambiguity the 0.211.4 (F2) fix eliminated —
          // attachment identity is the vault PATH, never the basename — and this
          // pass moves files BETWEEN folders, which is where same-name collisions
          // actually happen. Doing it by hand keeps links absolute and also drops
          // the dependency on the user's automatic-link-update setting.
          await this.app.vault.rename(file, target);
          for (const notePath of refNotes.get(from) ?? []) {
            const nf = this.app.vault.getAbstractFileByPath(notePath);
            if (!(nf instanceof TFile)) continue;
            try {
              // 0.604.0: process, not read then modify, so an edit landing in
              // between (the user typing, a sync) can't be overwritten.
              await this.app.vault.process(nf, (body) => body
                .split(`[[${from}]]`).join(`[[${target}]]`)
                .split(`[[${from}|`).join(`[[${target}|`));
            } catch (e) {
              console.warn(`Stashpad: couldn't repoint ${notePath} after re-homing ${from}`, e);
            }
          }
          moved += 1;
          await new Promise((resolve) => window.setTimeout(resolve, 30));
        } catch (e) {
          console.warn(`Stashpad: couldn't re-home stray attachment ${from}`, e);
        }
      }
    }
    return { moved, shared, unreferenced, sharedPaths };
  }

  /** 0.213.2 (part 3): which attachments inside `folder` are embedded by notes
   *  OUTSIDE it — i.e. what deleting this folder would break elsewhere.
   *
   *  Deleting a Stashpad folder takes its `_attachments` with it, so any note in
   *  another folder that embeds one of those files loses its image with no
   *  warning and no obvious cause. This is the pre-flight for that.
   *
   *  Returns the attachment paths plus the set of outside folders affected, so
   *  the caller can say what breaks and where. */
  outsideReferencesToFolderAttachments(folder: string): { paths: string[]; folders: string[] } {
    const dir = `${folder.replace(/\/+$/, "")}/_attachments/`;
    const paths = new Set<string>();
    const folders = new Set<string>();
    const links = this.app.metadataCache.resolvedLinks ?? {};
    for (const [src, targets] of Object.entries(links)) {
      // A note inside the folder being deleted is going away too — only notes
      // that SURVIVE the delete can be broken by it.
      if (src.startsWith(`${folder.replace(/\/+$/, "")}/`)) continue;
      for (const target of Object.keys(targets ?? {})) {
        if (!target.startsWith(dir)) continue;
        paths.add(target);
        folders.add(src.includes("/") ? src.slice(0, src.lastIndexOf("/")) : "(vault root)");
      }
    }
    return { paths: [...paths], folders: [...folders] };
  }

  // ---------- Sidebar panels (0.68.0) ----------

  /** 0.74.1: subscribe to Stashpad-view selection changes. Listeners
   *  fire whenever a Stashpad view's cursor/selection mutates. The
   *  detail panel uses this to re-render in lock-step with the user
   *  arrow-keying through the list. Returns an unsubscribe handle. */
  onStashpadSelectionChange(fn: (source?: unknown) => void): () => void {
    this.stashpadSelectionListeners.add(fn);
    return () => this.stashpadSelectionListeners.delete(fn);
  }

  /** 0.74.1: called by StashpadView whenever its cursor/selection
   *  changes. Public so the view layer can fire from any selection-
   *  mutation site (selectCursor, handleRowClick, Escape collapse,
   *  navigate). Listener exceptions are swallowed so one broken
   *  subscriber can't break the rest. */
  notifyStashpadSelectionChanged(source?: unknown): void {
    for (const fn of this.stashpadSelectionListeners) {
      try { fn(source); } catch (e) { console.warn("[Stashpad] selection listener failed", e); }
    }
  }

  /** 0.74.6: subscribe to Stashpad content changes (every render that
   *  isn't a deliberate selection change). The detail panel uses this
   *  to refresh its body + children list while staying pinned to the
   *  same note. Returns an unsubscribe handle. */
  onStashpadContentChange(fn: (source?: unknown) => void): () => void {
    this.stashpadContentListeners.add(fn);
    return () => this.stashpadContentListeners.delete(fn);
  }

  /** 0.74.6: fired from StashpadView.render() — "something repainted,
   *  but the user didn't necessarily switch notes." */
  notifyStashpadContentChanged(source?: unknown): void {
    for (const fn of this.stashpadContentListeners) {
      try { fn(source); } catch (e) { console.warn("[Stashpad] content listener failed", e); }
    }
  }

  /** 0.74.1: snapshot of "which Stashpad note is currently selected"
   *  for the detail panel. Returns null when no Stashpad view is
   *  active or when no row is selected/cursored. */
  /** 0.220.0: the last-active Stashpad leaf, but ONLY if it is still open.
   *
   *  `lastActiveStashpadLeaf` is assigned on activation and never cleared when
   *  the tab closes, so a detached leaf keeps its view object alive with its
   *  last `currentChildren` / `cursorIdx` intact. Anything reading it after the
   *  close — the detail panel especially — kept reporting a selection from a
   *  tab that no longer exists. Verifying against the live workspace is the
   *  only reliable test; the reference itself looks perfectly valid. Clears the
   *  stale reference as a side effect so the check is paid once. */
  activeStashpadLeafIfOpen(): WorkspaceLeaf | null {
    const leaf = this.lastActiveStashpadLeaf;
    if (!leaf) return null;
    let alive = false;
    this.app.workspace.iterateAllLeaves((l) => { if (l === leaf) alive = true; });
    if (!alive) { this.lastActiveStashpadLeaf = null; return null; }
    return leaf;
  }

  getActiveStashpadSelection(): { folder: string; id: StashpadId; file: TFile } | null {
    return this.selectionOfView(this.activeStashpadLeafIfOpen()?.view ?? null);
  }

  /** 0.612.0: the cursored (else first selected) note of one Stashpad view —
   *  the split pane's detail panel reads its own view through this. */
  selectionOfView(v: unknown): { folder: string; id: StashpadId; file: TFile } | null {
    const view = v as any;
    if (!view || view.getViewType?.() !== STASHPAD_VIEW_TYPE) return null;
    const folder = (view.noteFolder as string | undefined) ?? "";
    if (!folder) return null;
    // Prefer the cursor row; fall back to the first selected id.
    const children: Array<{ id: StashpadId; file: TFile | null }> = view.currentChildren ?? [];
    let node: { id: StashpadId; file: TFile | null } | undefined;
    if (typeof view.cursorIdx === "number" && view.cursorIdx >= 0) {
      node = children[view.cursorIdx];
    }
    if (!node && view.selection?.size > 0) {
      const firstId = view.firstSelectedId ?? [...view.selection][0];
      node = children.find((n) => n.id === firstId);
    }
    if (!node?.file) return null;
    return { folder, id: node.id, file: node.file };
  }

  /** 0.86.3: pin state lives in the NOTE'S frontmatter (`pinned: true` +
   *  `pinnedAt` epoch-ms order key) so it syncs with the note across devices,
   *  rather than in per-device plugin data. */
  fileForPin(folder: string, id: string): TFile | null {
    const dir = folder.replace(/\/+$/, "");
    for (const f of this.app.vault.getMarkdownFiles()) {
      if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== dir) continue;
      // 0.527.0: sameId, not ===. A pin ref's id is text ("42") while an
      // unquoted all-digit frontmatter id is the number 42; both name the note.
      if (sameId(this.app.metadataCache.getFileCache(f)?.frontmatter?.id, id)) return f;
    }
    return null;
  }

  /** 0.524.0: every id in `folder` whose note is sidebar-pinned, from ONE walk.
   *  Each `isPinned` call is O(vault). `fileForPin` stops scanning at its first
   *  match, but the `getMarkdownFiles()` call before that scan walks the whole
   *  vault tree to build its list every time (checked in Obsidian 1.14.0). A
   *  filtered list render asked it once per child (O(children x vault)). This
   *  answers `isPinned({ folder, id })` for many ids at once and MUST stay in
   *  lockstep with `fileForPin`: same walk and order, same folder test, and the
   *  FIRST file per id wins (so `seen` holds every id walked, pinned or not, and
   *  an unpinned first copy masks a pinned duplicate). 0.527.0: ids are read
   *  through readId, so a legacy unquoted all-digit id (YAML number 42) lands
   *  in the set as "42" — the same text key TreeIndex now uses — and
   *  `fileForPin` matches it with sameId. Build it fresh per pass; never cached. */
  sidebarPinnedIdSet(folder: string): Set<unknown> {
    const dir = folder.replace(/\/+$/, "");
    const seen = new Set<unknown>();
    const pinned = new Set<unknown>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== dir) continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
      const id: unknown = readId(fm?.id);
      if (seen.has(id)) continue;
      seen.add(id);
      if (this.sidebarPinnedFm(f)) pinned.add(id);
    }
    return pinned;
  }

  /** 0.575.2: sidebar-pin override per file path. The metadata cache lags a
   *  frontmatter write — on a phone by seconds — so reading `pinned` straight
   *  from it right after a pin/unpin returned the OLD state: the ⋮ menu reopened
   *  still said "Pin to sidebar" (user: "doesn't update from pin to unpin on
   *  mobile"), and a quick Unpin after a Pin hit unpinNote's idempotency guard
   *  and silently did nothing. Same idea as the view's listPinnedState for list
   *  pins.
   *  0.575.3 (blind review): the override is dropped only when a metadata-cache
   *  CHANGE EVENT for that file carries the overridden value — not merely when
   *  a read "agrees". After a quick Pin → Unpin the not-yet-updated cache
   *  already reads "unpinned", so clearing on agreement let the pin's late
   *  write flip the label back to "Unpin" for a moment (reproduced: ~1.5s with
   *  slow writes). Change events arrive in write order, so the pin's event
   *  (pinned) leaves the Unpin override alone and the unpin's event clears it.
   *  A 30s cap still stops a write that never lands from pinning it forever.
   *  0.575.4 (second review): `pending` counts this path's writes still in
   *  flight, and an event may clear the override only once none are. With
   *  Pin → Unpin → Pin, the FIRST write's event already says "pinned" and
   *  matched the latest override, so it was dropped and the Unpin write's
   *  event then showed "unpinned" until the last write landed. Any metadata
   *  job that runs after the last write reads the final file, so waiting for
   *  pending === 0 means the event we accept reflects the latest intent. A
   *  failed write just stops counting; if it was the last one in flight the
   *  override goes too (the file's real state wins). */
  private sidebarPinOverride = new Map<string, { pinned: boolean; at: number; pending: number }>();
  private sidebarPinListener = false;
  /** 0.575.4: bumped on every override set/clear, so the view's per-render
   *  pinned-set memo can tell it's stale whatever surface did the pin. */
  sidebarPinGeneration = 0;
  private dropSidebarPinOverride(path: string): void {
    if (this.sidebarPinOverride.delete(path)) this.sidebarPinGeneration++;
  }
  private async writeSidebarPin(file: TFile, pinned: boolean, mutate: (fm: any) => void): Promise<void> {
    const prev = this.sidebarPinOverride.get(file.path);
    this.sidebarPinOverride.set(file.path, { pinned, at: Date.now(), pending: (prev?.pending ?? 0) + 1 });
    this.sidebarPinGeneration++;
    if (!this.sidebarPinListener) {
      this.sidebarPinListener = true;
      this.registerEvent(this.app.metadataCache.on("changed", (f: TFile, _data: string, cache: CachedMetadata) => {
        const ov = this.sidebarPinOverride.get(f.path);
        if (ov && ov.pending === 0 && (cache?.frontmatter?.pinned === true) === ov.pinned) this.dropSidebarPinOverride(f.path);
      }));
    }
    let failed = false;
    try {
      await this.app.fileManager.processFrontMatter(file, mutate);
    } catch (e) {
      failed = true;
      throw e;
    } finally {
      const ov = this.sidebarPinOverride.get(file.path);
      if (ov) {
        ov.pending = Math.max(0, ov.pending - 1);
        if (ov.pending === 0 && failed) this.dropSidebarPinOverride(file.path);
      }
    }
  }
  private sidebarPinnedFm(file: TFile): boolean {
    const cached = this.app.metadataCache.getFileCache(file)?.frontmatter?.pinned === true;
    const ov = this.sidebarPinOverride.get(file.path);
    if (!ov) return cached;
    if (Date.now() - ov.at > 30_000) { this.dropSidebarPinOverride(file.path); return cached; }
    return ov.pinned;
  }

  /** Pin a note. Idempotent — writes `pinned: true` + `pinnedAt` to its FM. */
  async pinNote(pin: PinnedNoteRef): Promise<void> {
    const file = this.fileForPin(pin.folder, pin.id);
    if (!file) return;
    if (this.sidebarPinnedFm(file)) return;
    await this.writeSidebarPin(file, true, (fm: any) => {
      fm.pinned = true;
      fm.pinnedAt = Date.now();
    });
    this.refreshPanelsView();
  }

  /** Remove a pin (clears the frontmatter keys). Idempotent. */
  async unpinNote(pin: PinnedNoteRef): Promise<void> {
    const file = this.fileForPin(pin.folder, pin.id);
    if (!file) return;
    if (!this.sidebarPinnedFm(file)) return;
    await this.writeSidebarPin(file, false, (fm: any) => {
      delete fm.pinned;
      delete fm.pinnedAt;
    });
    this.refreshPanelsView();
  }

  isPinned(pin: PinnedNoteRef): boolean {
    const file = this.fileForPin(pin.folder, pin.id);
    if (!file) return false;
    return this.sidebarPinnedFm(file);
  }

  /** 0.461.0: set (or clear, with "") a pin's nickname — a short label shown in
   *  the sidebar instead of the note title, so a vague pin reads clearly. Stored
   *  in the note's frontmatter (reserved) so it syncs with the note like the pin
   *  state itself. */
  async setPinAlias(pin: PinnedNoteRef, alias: string): Promise<void> {
    const file = this.fileForPin(pin.folder, pin.id);
    if (!file) return;
    const trimmed = alias.trim();
    await this.app.fileManager.processFrontMatter(file, (fm: any) => {
      if (trimmed) fm.pinAlias = trimmed;
      else delete fm.pinAlias;
    });
    this.refreshPanelsView();
  }

  /** All pinned notes across discovered Stashpad folders, ordered by `pinnedAt`
   *  (then path for stability). One metadata-cache scan — backs both the panels
   *  Pinned section and the folder panel. */
  listPinnedNotes(): Array<{ folder: string; id: string; pinnedAt: number; file: TFile }> {
    const folders = new Set(this.discoverStashpadFolders());
    const out: Array<{ folder: string; id: string; pinnedAt: number; file: TFile }> = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (!folders.has(dir)) continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as any;
      // 0.527.0: readId, so a pinned note with an unquoted all-digit id is
      // listed (it used to be skipped as "no id") under its text form.
      const pinId = readId(fm?.id);
      // 0.575.2: through the pin override, so a pin/unpin shows in the panel on
      // the refresh right after the write rather than once the cache catches up.
      if (!fm || !pinId || !this.sidebarPinnedFm(f)) continue;
      const at = typeof fm.pinnedAt === "number" ? fm.pinnedAt : (this.sidebarPinOverride.get(f.path)?.at ?? 0);
      out.push({ folder: dir, id: pinId, pinnedAt: at, file: f });
    }
    out.sort((a, b) => a.pinnedAt - b.pinnedAt || a.file.path.localeCompare(b.file.path));
    return out;
  }

  /** 0.310.0: open the per-folder action log (`.stashpad/log.jsonl`).
   *  0.315.0: now a dedicated tab (StashpadLogView) instead of the LogModal, so
   *  it's reachable from the launcher and sits alongside the other views. The
   *  tab renders its own "No events yet" empty state, so the old pre-open
   *  "No log yet" Notice is gone. */
  /** 0.319.0: a stable per-DEVICE label for drafts ("phone-ab12"). Lives in
   *  Obsidian's local storage, so it is never synced. */
  deviceId(): string {
    try {
      const cur = this.app.loadLocalStorage("stashpad-device-id");
      if (typeof cur === "string" && cur) return cur;
      const id = `${Platform.isMobile ? "phone" : "desktop"}-${Math.random().toString(36).slice(2, 6)}`;
      this.app.saveLocalStorage("stashpad-device-id", id);
      return id;
    } catch { return "unknown"; }
  }

  /** 0.395.0: on launch, if unsent composer drafts exist, show a short notice
   *  with a button to open the Drafts manager. Setting-gated (draftsLaunchReminder). */
  maybeShowDraftsReminder(): void {
    if (!this.settings.draftsLaunchReminder) return;
    // 0.508.0: count via the SAME helper the Drafts manager lists from
    // (`visibleDrafts`) so the toast number can NEVER disagree with the manager.
    // Previously this filtered out edit-drafts (kind !== "edit") while the
    // manager listed them, so the two could show different counts (the "+1"
    // report). Now both are the identical deduped set. (0.459.0 first aligned the
    // dedup; this closes the remaining edit-draft gap.)
    const n = visibleDrafts(this.settings.composerDrafts).length;
    if (n <= 0) return;
    // 0.459.0: route through notify() so it gets the standard Stashpad toast
    // styling, lands in the notification log, and is silenceable via the
    // "Reminder" category — instead of a bespoke 12s Notice with a raw button.
    notify(`${n} unsent draft${n === 1 ? "" : "s"}`, {
      category: "reminder",
      duration: 8000,
      actions: [{ label: "Open drafts", onClick: () => this.openComposerDrafts() }],
    });
  }

  /** 0.319.0: the drafts review modal (all folders, or one). */
  openComposerDrafts(folder?: string): void {
    new ComposerDraftsModal(this.app, this, folder).open();
  }

  /** 0.319.0: delete a draft everywhere (broadcast so open views reconcile). */
  async deleteComposerDraft(id: string): Promise<void> {
    const all = { ...(this.settings.composerDrafts ?? {}) };
    if (!(id in all)) return;
    delete all[id];
    this.settings.composerDrafts = all;
    await this.saveSettings();
  }

  /** 0.573.2: discard several drafts with one settings write (the Drafts
   *  manager's "discard already-sent drafts"). */
  async deleteComposerDrafts(ids: string[]): Promise<void> {
    const all = { ...(this.settings.composerDrafts ?? {}) };
    let changed = false;
    for (const id of ids) if (id in all) { delete all[id]; changed = true; }
    if (!changed) return;
    this.settings.composerDrafts = all;
    await this.saveSettings();
  }

  /** 0.484.0: pick the Stashpad view to load a draft into — the tab the user is
   *  actually LOOKING AT.
   *
   *  Was: `getLeavesOfType(...).find(v => v.noteFolder === d.folder)` — `find`
   *  returns the FIRST match, and leaf order is tab order, so with two tabs open
   *  on the same folder the draft always landed in the leftmost one while the
   *  focused tab sat there unchanged. It looked like the button did nothing.
   *
   *  Same class of bug (and the same fix) as 0.68.1 for the sidebar panel's
   *  Search / Home buttons: prefer `lastActiveStashpadLeaf` — via
   *  `activeStashpadLeafIfOpen()`, which also drops the reference if that tab
   *  has since been closed — and fall back to first-match only when the
   *  last-active tab is gone or is on a different folder. */
  private stashpadViewForFolder(folder: string): { noteFolder?: string; switchToDraft?: (id: string) => Promise<void> } | undefined {
    // normalize stays OFF: `switchToDraft` re-checks `d.folder !==
    // this.noteFolder` and bails with "That draft belongs to another folder", so
    // a leniently-matched view would pass this picker and fail that guard.
    return preferredStashpadLeafOnFolder(this.app, this, folder)?.view as unknown as
      { noteFolder?: string; switchToDraft?: (id: string) => Promise<void> } | undefined;
  }

  /** 0.319.0: load a draft into the composer of a view on its folder (opening
   *  one if needed). 0.484.0: targets the focused tab — see
   *  `stashpadViewForFolder`. */
  async loadComposerDraft(id: string): Promise<void> {
    const d = this.settings.composerDrafts?.[id];
    if (!d) { notify("That draft is gone."); return; }
    let view = this.stashpadViewForFolder(d.folder);
    if (!view) {
      await this.activateViewForFolder(d.folder);
      view = this.stashpadViewForFolder(d.folder);
    }
    if (!view?.switchToDraft) { notify("Couldn't open a Stashpad view for that folder."); return; }
    await view.switchToDraft(id);
  }

  /** 0.322.1: capture the active Stashpad view's launchable state (folder +
   *  filters + focus) — a subset of getState() that setState() re-applies. */
  private captureViewState(): Record<string, unknown> | null {
    const v: any = getActiveView();
    if (!v || typeof v.getState !== "function") return null;
    const s = v.getState() ?? {};
    const pick = ["folderOverride", "timeFilterCount", "timeFilterUnit", "timeFilterAnchor", "timeFilterCalendar", "tagFilter", "colorFilter", "focusId"];
    const out: Record<string, unknown> = {};
    for (const k of pick) if (k in s) out[k] = s[k];
    return out;
  }

  /** 0.322.1: save the active view under a name (prompt) for the launcher. */
  saveCurrentView(): void {
    const state = this.captureViewState();
    if (!state) { notify("Open a Stashpad view first."); return; }
    const folder = (state.folderOverride as string | null) || this.settings.folder;
    const suggested = `${(folder.split("/").pop() || folder)}${state.tagFilter ? " #" + state.tagFilter : ""}${state.colorFilter ? " •color" : ""}`;
    new NamePromptModal(this.app, "Save this view", "View name", suggested, async (name) => {
      const nm = name.trim(); if (!nm) return;
      const list = (this.settings.savedViews ?? []).filter((x) => x.name !== nm);
      list.push({ name: nm, state });
      this.settings.savedViews = list;
      await this.saveSettings();
      notify(`Saved view "${nm}".`);
    }).open();
  }

  /** 0.322.1: open a saved view in a new Stashpad tab. */
  async openSavedView(state: Record<string, unknown>): Promise<void> {
    const ws = this.app.workspace;
    const prev = ws.activeLeaf; // 0.486.0: see activateView — return-on-close was missing here too
    const leaf = ws.getLeaf("tab");
    await leaf.setViewState({ type: STASHPAD_VIEW_TYPE, state, active: true });
    ws.revealLeaf(leaf);
    settleNewTab(ws, prev);
    returnToOriginOnClose(ws, leaf, prev, (ref) => this.registerEvent(ref));
  }
  async deleteSavedView(name: string): Promise<void> {
    this.settings.savedViews = (this.settings.savedViews ?? []).filter((x) => x.name !== name);
    await this.saveSettings();
  }

  async openActionLog(): Promise<void> {
    await openStashpadLogView(this);
  }

  /** 0.306.0 (encrypted-pins P1, read side): LOCKED bundles that contain a
   *  pinned note, surfaced read-only so a pin isn't silently lost behind the
   *  lock. Reads ONLY the plaintext `.stashmeta` sidecar (never decrypts) — so
   *  it depends on the write-side gate: a bundle locked with titles hidden
   *  carries no `items`, and simply doesn't appear here. Bundle-level: one entry
   *  per blob whose sidecar reports a pin, titled by the bundle root (child
   *  titles are deliberately never in the sidecar). Clicking unlocks the bundle. */
  async listLockedPins(): Promise<Array<{ folder: string; blobPath: string; title: string; pinnedAt: number }>> {
    const folders = new Set(this.discoverStashpadFolders());
    const out: Array<{ folder: string; blobPath: string; title: string; pinnedAt: number }> = [];
    for (const f of this.app.vault.getFiles()) {
      if (f.extension !== STASHENC_EXT) continue;
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (!folders.has(dir)) continue;                 // not a live Stashpad folder
      const meta = await readLockedMeta(this.app, f.path);
      if (!meta?.bundlePinned || !meta.items?.length) continue;
      const pinnedAt = meta.items.reduce((mx, it) => (it.pinned && typeof it.pinnedAt === "number" && it.pinnedAt > mx ? it.pinnedAt : mx), 0);
      out.push({ folder: dir, blobPath: f.path, title: meta.title || "Locked note", pinnedAt });
    }
    out.sort((a, b) => a.pinnedAt - b.pinnedAt || a.blobPath.localeCompare(b.blobPath));
    return out;
  }

  /** 0.306.0 (encrypted-pins P1, read side): LOCKED bundles that contain a task
   *  (a `task`/`due` item), surfaced read-only so a due task isn't silently lost
   *  behind the lock. Reads ONLY the plaintext sidecar (never decrypts) — gated
   *  the same way as listLockedPins (a hide-titles bundle carries no items).
   *  Bundle-level; `due` is the EARLIEST incomplete due among the bundle's tasks
   *  (for sorting/labelling), `openTasks` counts the not-completed ones. Clicking
   *  unlocks the bundle. */
  async listLockedTasks(): Promise<Array<{ folder: string; blobPath: string; title: string; due: number | null; openTasks: number }>> {
    const folders = new Set(this.discoverStashpadFolders());
    const out: Array<{ folder: string; blobPath: string; title: string; due: number | null; openTasks: number }> = [];
    for (const f of this.app.vault.getFiles()) {
      if (f.extension !== STASHENC_EXT) continue;
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (!folders.has(dir)) continue;
      const meta = await readLockedMeta(this.app, f.path);
      if (!meta?.items?.length) continue;
      const tasks = meta.items.filter((it) => it.task || it.due != null);
      if (!tasks.length) continue;
      let due: number | null = null;
      let openTasks = 0;
      for (const it of tasks) {
        if (!it.completed) openTasks++;
        if (it.due && !it.completed) { const t = parseDueString(String(it.due)); if (Number.isFinite(t) && (due == null || t < due)) due = t; }
      }
      out.push({ folder: dir, blobPath: f.path, title: meta.title || "Locked note", due, openTasks });
    }
    out.sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity) || a.blobPath.localeCompare(b.blobPath));
    return out;
  }

  /** 0.86.3: one-time migration — convert the old per-device
   *  `settings.pinnedNotes` list into `pinned`/`pinnedAt` frontmatter so pins
   *  sync. Runs after layout-ready (metadata cache settled); clears the setting
   *  when done so it never re-runs. */
  private async migratePinnedNotesToFrontmatter(): Promise<void> {
    const list = this.settings.pinnedNotes ?? [];
    if (list.length === 0) return;
    let stamp = Date.now() - list.length * 1000; // preserve order via increasing ts
    for (const pin of list) {
      const file = this.fileForPin(pin.folder, pin.id);
      if (!file) { stamp += 1000; continue; }
      try {
        if (this.app.metadataCache.getFileCache(file)?.frontmatter?.pinned !== true) {
          const at = stamp;
          await this.app.fileManager.processFrontMatter(file, (fm: any) => {
            fm.pinned = true;
            fm.pinnedAt = at;
          });
        }
      } catch (e) { console.warn("[Stashpad] pin migration failed for", pin, e); }
      stamp += 1000;
    }
    this.settings.pinnedNotes = [];
    await this.saveSettings();
    this.refreshPanelsView();
  }

  /** Force any open panels view to re-render — used after pin/unpin. */
  private refreshPanelsView(): void {
    const leaves = this.app.workspace.getLeavesOfType(STASHPAD_PANELS_VIEW_TYPE);
    for (const leaf of leaves) {
      const v = leaf.view as any;
      if (v && typeof v.render === "function") v.render();
    }
  }

  /** Re-render every open Stashpad list view — used after a setting that changes
   *  how rows render (e.g. hide-locked-titles) so the change shows immediately. */
  refreshAllStashpadViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      const v = leaf.view as any;
      if (v && typeof v.render === "function") v.render();
    }
  }

  /** 0.469.0: push the note-text scale onto every open Stashpad view's root as a
   *  CSS var — WITHOUT a full re-render, so dragging the settings slider updates
   *  live and cheaply. The render() path sets the same var for fresh views. */
  applyNoteFontScale(): void {
    const scale = String(Math.max(50, Math.min(200, this.settings.noteFontScalePct ?? 100)) / 100);
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      const root = (leaf.view as unknown as { viewRoot?: HTMLElement })?.viewRoot
        ?? leaf.view?.containerEl?.querySelector<HTMLElement>(".stashpad-view");
      root?.style.setProperty("--stashpad-note-font-scale", scale);
    }
    // 0.476.2: also set it on <body> so surfaces OUTSIDE a .stashpad-view root —
    // the detail panel and the file-preview modal (mounted on document.body) —
    // pick up the same scale. Only Stashpad-owned classes read the var, so a
    // body-level custom property can't affect anything else.
    document.body.style.setProperty("--stashpad-note-font-scale", scale);
  }

  /** 0.587.0: the "Blur revealed notes again after" delay changed — re-time
   *  the countdowns already running in every list and detail panel. */
  retimeObscureReblurAllViews(): void {
    for (const type of [STASHPAD_VIEW_TYPE, STASHPAD_DETAIL_VIEW_TYPE]) {
      for (const leaf of this.app.workspace.getLeavesOfType(type)) {
        (leaf.view as { retimeObscureReblur?: () => void }).retimeObscureReblur?.();
      }
    }
  }

  /** 0.267.6: re-render every view AND drop the "I already peeked at this"
   *  state first.
   *
   *  `revealedObscured` is per-view and in-memory — deliberately, since
   *  revealing is a viewing state rather than a property of the note. But
   *  nothing cleared it when the obscure SETTINGS changed, so flipping the
   *  global switch off and on left every note revealed before the flip still
   *  showing. Reported as "it is not covering up the five notes at the bottom
   *  that I revealed before".
   *
   *  Turning the switch on is an explicit "hide everything, now". Honouring a
   *  stale peek defeats exactly the moment the switch exists for. */
  reHideAndRefreshAllViews(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      const v = leaf.view as any;
      v?.clearObscureReveals?.();
      if (typeof v?.render === "function") v.render();
    }
    // 0.530.2: Showcase tabs draw note content too — re-hide them in the same pass
    // so "Cover everything" (and the schedule) applies there immediately.
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_SHOWCASE_VIEW_TYPE)) {
      (leaf.view as unknown as { reHide?: () => void })?.reHide?.();
    }
  }

  private lastObscureInWindow: boolean | null = null;
  private lastObscureTzOffset: number | null = null;
  /** 0.279.17: refresh views when the scheduled-obscure window flips or the
   *  timezone changes. isObscured() already reads the schedule live; this just
   *  triggers a re-render at the boundary so an idle open view updates on its own.
   *  A no-op while the schedule is off, or when neither the window state nor the
   *  tz offset changed since the last tick. */
  private checkObscureSchedule(): void {
    if (!this.settings.obscureScheduleEnabled) { this.lastObscureInWindow = null; this.lastObscureTzOffset = null; return; }
    // 0.300.0: isWithinObscureSchedule also honours obscureScheduleWeekdays — a
    // day switched off reports as OUTSIDE the window, so the out-of-window path
    // below (and view.ts's per-folder blur) both un-engage on that day; turning a
    // day off while blurred flips inWindow→false on the next tick and re-renders.
    const inWindow = isWithinObscureSchedule(this.settings);
    const tz = new Date().getTimezoneOffset();
    const flipped = this.lastObscureInWindow !== null && inWindow !== this.lastObscureInWindow;
    const tzChanged = this.lastObscureTzOffset !== null && tz !== this.lastObscureTzOffset;
    this.lastObscureInWindow = inWindow;
    this.lastObscureTzOffset = tz;
    if (tzChanged) {
      // 0.279.24: remember a zone the device has actually been in, so it shows as
      // a chip you can pick as home later (and so an accidental "Use current" here
      // is undoable). Keep the list short + unique, most-recent first.
      try {
        const cur = Intl.DateTimeFormat().resolvedOptions().timeZone;
        if (cur) {
          const hist = this.settings.obscureScheduleTimezoneHistory ?? [];
          this.settings.obscureScheduleTimezoneHistory = [...new Set([cur, ...hist])].filter((z) => !!z).slice(0, 6);
          void this.saveSettings();
        }
      } catch { /* Intl unavailable — skip */ }
    }
    if (flipped || tzChanged) this.reHideAndRefreshAllViews();
  }

  // ---- 0.485.0: the maintenance window ----------------------------------
  // One gate for every background vault sweep, so an expensive sweep can be held
  // off a slow / network drive while the user is working. See the block comment on
  // `maintenanceWindowMode` in settings.ts for the scope rule: MAINTENANCE ONLY —
  // derived data that can be rebuilt. Never a note write, never `data.json`, never
  // undo state, never anything the user just asked for.

  /** Epoch ms of the last keyboard/pointer input in this window. Seeded to load
   *  time so a freshly-opened Obsidian isn't instantly "idle for hours". */
  private lastUserInputAt = Date.now();
  /** Sweeps that wanted to run but were held back by the window. Only the ones
   *  with `selfRetries: false` actually need this — the interval-driven sweeps
   *  re-attempt on their own tick — but every deferral is recorded so the drain
   *  and the settings UI can report honestly on what is waiting. */
  private maintenanceDeferred = new Set<MaintenanceSweepId>();

  /** Wire up idle tracking + the drain timer. Called from onload's deferred block.
   *  The listeners are capture-phase and passive and do nothing but stamp a
   *  number, so they're safe to attach to every input event. */
  private setupMaintenanceWindow(): void {
    const stamp = (): void => { this.lastUserInputAt = Date.now(); };
    for (const ev of ["keydown", "mousedown", "wheel", "touchstart", "pointerdown"] as const) {
      this.registerDomEvent(document, ev, stamp, { capture: true, passive: true });
    }
    // KNOWN LIMIT: this listens on the MAIN window's document only, so typing in a
    // popped-out Stashpad tab doesn't reset the idle clock (popouts have their own
    // document — the recurring trap in this codebase). Worst case in `idle-only`
    // mode is that a sweep runs while you're working in a popout, i.e. exactly the
    // ungated behaviour — never the reverse, and never a correctness problem. Not
    // worth per-window bookkeeping unless someone actually reports it. Note
    // `document.hidden` does NOT cover it either: a visible-but-unfocused main
    // window is not "hidden", so a focused popout doesn't read as idle.
    // A sweep skipped at STARTUP has no second chance of its own, so re-check on a
    // timer. 5 min matches the cheapest existing sweep interval; the drain itself
    // is a few boolean reads when nothing is pending.
    this.registerInterval(window.setInterval(() => void this.drainDeferredMaintenance(), 5 * 60 * 1000));
  }

  /** Live inputs the pure gate can't read from settings. A hidden window counts as
   *  idle immediately — nobody is waiting on the UI, which is exactly when a slow
   *  sweep is cheapest. */
  private maintenanceRuntimeState(): { idleMs: number; hidden: boolean } {
    return {
      idleMs: Math.max(0, Date.now() - this.lastUserInputAt),
      hidden: typeof document !== "undefined" && document.hidden === true,
    };
  }

  /** THE gate. `true` = run the sweep now.
   *
   *  Two independent questions, in this order:
   *    1. Does this sweep obey the window at all? Default NO for every sweep, so
   *       an install that has never touched these settings behaves exactly as it
   *       did before — the feature is pure opt-in.
   *    2. If it does: are we inside the window?
   *
   *  A blocked sweep is recorded in `maintenanceDeferred` so `drainDeferredMaintenance`
   *  can pick up the startup-only ones once the window opens. */
  maintenanceAllowed(id: MaintenanceSweepId): boolean {
    if (!maintenanceSweepObeysWindow(this.settings, id)) return true;
    if (isWithinMaintenanceWindow(this.settings, this.maintenanceRuntimeState())) {
      this.maintenanceDeferred.delete(id);
      return true;
    }
    this.maintenanceDeferred.add(id);
    return false;
  }

  /** Which sweeps are currently waiting on the window (for the settings UI). */
  deferredMaintenanceSweeps(): MaintenanceSweepId[] {
    return MAINTENANCE_SWEEPS.filter((m) => this.maintenanceDeferred.has(m.id)).map((m) => m.id);
  }

  /** Run the sweeps that were deferred and are now allowed.
   *
   *  `force` bypasses the window entirely — that's the "Run deferred background
   *  maintenance now" command, and it's the only escape hatch in `manual` mode.
   *
   *  IMPORTANT: only sweeps with `selfRetries: false` are run from here on the
   *  timer path. The interval-driven ones (key index, tidy, auto-import) re-fire on
   *  their own schedule, and running the `.stashkey` walk from here too would
   *  double the single most expensive operation on the share — the exact cost this
   *  feature exists to avoid. `force` DOES run everything, because the user asked.
   *
   *  Returns the sweeps it actually started. */
  async drainDeferredMaintenance(force = false): Promise<MaintenanceSweepId[]> {
    const ran: MaintenanceSweepId[] = [];
    for (const meta of MAINTENANCE_SWEEPS) {
      if (!force) {
        if (!this.maintenanceDeferred.has(meta.id)) continue;
        if (meta.selfRetries) continue; // its own interval will retry it
        if (!this.maintenanceAllowed(meta.id)) continue;
      }
      // Clear BEFORE awaiting: if the sweep throws, we don't want it stuck in the
      // set retrying forever, and its own trigger (interval or next launch) is
      // still there. A sweep that is genuinely still due will re-add itself via
      // maintenanceAllowed on its next attempt.
      this.maintenanceDeferred.delete(meta.id);
      ran.push(meta.id);
      try {
        await this.runMaintenanceSweep(meta.id);
      } catch (e) {
        console.error(`[Stashpad] deferred maintenance sweep "${meta.id}" failed:`, e);
      }
    }
    return ran;
  }

  /** Dispatch one sweep by id. Kept as an exhaustive switch so adding a
   *  MaintenanceSweepId without wiring it up is a compile error rather than a
   *  silently-never-run sweep. */
  private async runMaintenanceSweep(id: MaintenanceSweepId): Promise<void> {
    switch (id) {
      case "stashKeyIndex": await this.encryption.refreshStashKeyIndex(); return;
      case "scheduledTidy": await this.maybeRunScheduledTidy(); return;
      case "autoImport": await this.runAutoImportSweep(); return;
      case "authorStubs": await this.seedLocalAuthorStubsEverywhere(); return;
      case "excludedArchives": this.syncObsidianExcludedArchives(); return;
    }
  }

  /** Repaint open folder panels — e.g. after a settings change flips a folder's
   *  archive flag, so its icon updates without waiting for a vault event. */
  refreshFolderPanels(): void {
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_FOLDER_PANEL_VIEW_TYPE)) {
      const v = leaf.view as any;
      if (v && typeof v.refresh === "function") v.refresh();
    }
  }

  /** 0.118.0: the user-chosen Lucide icon id for a folder's tab/panel, or
   *  undefined to use the default. Keyed by cleaned folder path. */
  getFolderIcon(folder: string): string | undefined {
    const key = (folder || "").replace(/\/+$/, "");
    const v = this.settings.folderIcons?.[key];
    return v && v.trim() ? v.trim() : undefined;
  }

  /** localStorage key for the DEVICE-scoped global cover. Deliberately not in
   *  data.json: that file syncs, which is the very thing "device only" means to
   *  avoid. */
  private static readonly OBSCURE_ALL_LOCAL = "stashpad:obscure-all";

  /** Is the global cover on, for THIS device?
   *
   *  0.267.8: reads whichever store the scope names. When the scope is "device"
   *  and this device has never set it, it falls back to the synced value rather
   *  than to false — so switching to device scope while everything is covered
   *  cannot silently UNCOVER it. A privacy control must never fail open. */
  /** 0.272.4: obscure state for a FILE (no view / TreeNode needed), so the
   *  detail panel can blur the cursored note the same way the list does. Mirrors
   *  view.isObscured minus the view-local write-through map: global override,
   *  then the note's own `obscured` frontmatter, then the folder default. */
  isFileObscured(file: TFile): boolean {
    if (this.getObscureAll()) return true;
    const own = this.app.metadataCache.getFileCache(file)?.frontmatter?.obscured;
    if (own === true || own === false) return own;
    const folder = (file.parent?.path ?? "").replace(/\/+$/, "");
    const pf = this.settings.obscureFolders?.[folder];
    if (typeof pf !== "boolean") return false;
    // 0.407.0: honor the obscure SCHEDULE for folder-defaulted notes, exactly as
    // the list does (view.isObscured) — outside the scheduled window a
    // folder-obscured note stays CLEAR. The detail panel + aggregate index read
    // this, so they were staying blurred off-hours while the list was clear.
    if (pf && this.settings.obscureScheduleEnabled && !isWithinObscureSchedule(this.settings)) return false;
    return pf;
  }

  getObscureAll(): boolean {
    const raw = window.localStorage.getItem(StashpadPlugin.OBSCURE_ALL_LOCAL);
    const local = raw === "1" ? true : raw === "0" ? false : null;
    return resolveObscureAll(
      this.settings.obscureAllScope === "synced" ? "synced" : "device",
      this.settings.obscureAll === true,
      local,
    );
  }

  /** Set the global cover in whichever store the scope names, then re-cover
   *  every view (which also drops any note you had peeked at). */
  async setObscureAll(on: boolean): Promise<void> {
    if (this.settings.obscureAllScope === "synced") {
      this.settings.obscureAll = on;
      await this.saveSettings();
    } else {
      window.localStorage.setItem(StashpadPlugin.OBSCURE_ALL_LOCAL, on ? "1" : "0");
    }
    this.reHideAndRefreshAllViews();
  }

  /** 0.267.0: does this folder obscure its notes by default?
   *
   *  THREE-VALUED, like the per-note flag and for the same reason. `true` and
   *  `false` are both explicit answers that beat the global switch; removing
   *  the key means "no opinion", which follows it. Storing `false` as absence
   *  would make "don't obscure this folder" silently stop working the moment
   *  the global switch went on — which is exactly when someone would be
   *  relying on it.
   *
   *  Pass null to clear. */
  async setFolderObscured(folder: string, on: boolean | null): Promise<void> {
    const key = (folder || "").replace(/\/+$/, "");
    if (!key) return;
    this.settings.obscureFolders = { ...(this.settings.obscureFolders ?? {}) };
    if (on === null) delete this.settings.obscureFolders[key];
    else this.settings.obscureFolders[key] = on;
    await this.saveSettings();
    this.reHideAndRefreshAllViews();
  }

  /** 0.561.0: where a folder sits in the folder switcher. "normal" = in none of
   *  the override lists. (Lifted from the folder panel so the setup modal can
   *  share it.) */
  folderPlacement(folder: string): FolderPlacement {
    const c = (folder || "").replace(/\/+$/, "");
    const s = this.settings;
    if ((s.folderPanelPinned ?? []).includes(c)) return "pinned";
    if ((s.folderPanelDownranked ?? []).includes(c)) return "downranked";
    if ((s.folderPanelHidden ?? []).includes(c)) return "hidden";
    return "normal";
  }

  /** Move a folder to a placement, clearing it from the other two lists first
   *  ("normal" removes it everywhere). Persists and repaints the folder panels. */
  async setFolderPlacement(folder: string, state: FolderPlacement): Promise<void> {
    const c = (folder || "").replace(/\/+$/, "");
    const s = this.settings;
    s.folderPanelPinned = (s.folderPanelPinned ?? []).filter((f) => f !== c);
    s.folderPanelDownranked = (s.folderPanelDownranked ?? []).filter((f) => f !== c);
    s.folderPanelHidden = (s.folderPanelHidden ?? []).filter((f) => f !== c);
    s.folderPanelPinnedAt = s.folderPanelPinnedAt ?? {};
    if (state === "pinned") {
      s.folderPanelPinned.push(c);
      // 0.164.0: newly-pinned folder gets `now` so it lands at the BOTTOM of the
      // shared pin order (mixed with the most-recent note pins).
      s.folderPanelPinnedAt[c] = Date.now();
    } else {
      // No longer pinned — drop its order key so it doesn't linger.
      delete s.folderPanelPinnedAt[c];
      if (state === "downranked") s.folderPanelDownranked.push(c);
      else if (state === "hidden") s.folderPanelHidden.push(c);
    }
    await this.saveSettings();
    this.refreshFolderIconFor(c); // also repaints every folder panel
  }

  /** 0.118.0: persist a folder's icon (empty/undefined clears it), then refresh
   *  every open Stashpad tab showing that folder + the folder panels so the new
   *  icon appears immediately. */
  async setFolderIcon(folder: string, icon: string | undefined): Promise<void> {
    const key = (folder || "").replace(/\/+$/, "");
    const map = { ...(this.settings.folderIcons ?? {}) };
    if (icon && icon.trim()) map[key] = icon.trim(); else delete map[key];
    this.settings.folderIcons = map;
    await this.saveSettings();
    this.refreshFolderIconFor(key);
  }

  /** Re-read the tab header (icon + title) for every Stashpad view pinned to
   *  `folder`, and refresh the folder panels. 0.118.0. */
  refreshFolderIconFor(folder: string): void {
    const key = (folder || "").replace(/\/+$/, "");
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      const v = leaf.view as any;
      if (v && (v.noteFolder || "").replace(/\/+$/, "") === key) {
        try { (leaf as any).updateHeader?.(); } catch { /* ignore */ }
        try { v.refreshFolderSwitcherIcon?.(); } catch { /* ignore */ }
      }
    }
    this.refreshFolderPanels();
  }

  /** Unified folder picker / switcher / creator — the single entry
   *  point for the ribbon button, the view's switch-folder button, and
   *  the `pickFolder` keybinding / command-palette entry. 0.65.0.
   *
   *  Items (built dynamically based on context + query):
   *  - Reveal an existing Stashpad tab (icon: layout-grid).
   *  - Open a Stashpad folder in a new tab (icon: layout-template).
   *  - When the user is on a Stashpad tab AND types a query matching a
   *    DIFFERENT existing folder: "Switch this tab to <folder>"
   *    (icon: folder-input). When the user is NOT on a Stashpad tab,
   *    this entry is hidden — "open in new tab" carries the load
   *    instead, so we don't accidentally repurpose someone's random
   *    Stashpad tab.
   *  - When the typed value doesn't match any existing folder + isn't
   *    reserved: "Create new Stashpad" (icon: folder-plus). Creates
   *    the folder; if the user's on a Stashpad tab, switches that tab
   *    to the new folder; otherwise opens it in a fresh tab. */
  openFolderPicker(): void {
    type Item =
      | { kind: "reveal"; folder: string; label: string; leaf: WorkspaceLeaf; icon: string }
      | { kind: "open"; folder: string; label: string; icon: string }
      | { kind: "open-anyway"; folder: string; label: string; icon: string }
      | { kind: "switch-current"; folder: string; label: string; icon: string }
      // 0.528.0: `preview` replaces the folder line (the vault-root redirect).
      // 0.618.0: `secure` = "Create “X” as a secure folder" (design §3).
      | { kind: "create"; folder: string; label: string; icon: string; preview?: string; secure?: boolean }
      | { kind: "convert"; folder: string; label: string; icon: string }
      // 0.522.0: a create/convert that would nest one Stashpad in another.
      // 0.525.0: or that sits in a folder Stashpad keeps for its own files.
      | { kind: "blocked"; folder: string; label: string; icon: string; verdict: NewStashpadVerdict }
      | { kind: "pinned"; folder: string; label: string; icon: string; file: TFile }
      // Note search results, shown under the create offer when no folder
      // matches (see noteResults below).
      | { kind: "note"; folder: string; label: string; icon: string; file: TFile; snippet: string; first: boolean }
      | { kind: "trash"; label: string; icon: string };

    const folderForLeaf = (leaf: WorkspaceLeaf): string => {
      const state = leaf.getViewState();
      const fOverride = (state.state as any)?.folderOverride;
      if (typeof fOverride === "string" && fOverride.trim()) {
        return fOverride.trim().replace(/^\/+|\/+$/g, "");
      }
      return (this.settings.folder || "Stashpad").trim().replace(/^\/+|\/+$/g, "");
    };

    const leaves = this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE);
    // 0.208.2: rank the folder you were last in FIRST. Discovery returns
    // alphabetical order, which is stable but means the folder you actually
    // work in sits wherever its name happens to fall. Only the ordering
    // changes — every folder is still listed, and typing still filters.
    const lastUsed = (this.settings.lastUsedFolder || "").trim();
    const stashpadFolders = this.rankFoldersByPin(
      this.discoverStashpadFolders()
        .slice()
        .sort((a, b) => (a === lastUsed ? -1 : b === lastUsed ? 1 : 0)),
    );
    const activeView = getActiveView();
    const activeFolder = activeView ? ((activeView).noteFolder ?? "").trim().replace(/^\/+|\/+$/g, "") : "";

    // Collect every folder path in the vault (for the create guard:
    // don't offer "Create" if the path already exists as a vanilla
    // folder).
    const allVaultFolderPaths = new Set<string>();
    for (const f of this.app.vault.getAllLoadedFiles()) {
      if ((f as any).children) {
        const path = (f as any).path as string;
        if (path && path !== "/" && !path.startsWith(".")) {
          allVaultFolderPaths.add(path);
        }
      }
    }
    const isReservedFolder = (p: string): boolean => {
      const last = p.split("/").filter(Boolean).pop() ?? "";
      if (!last) return false;
      const reserved = new Set(
        [this.settings.importDropFolder, this.settings.exportFolder, "_attachments", "_processed", "_failed-imports", "_authors", "_exports", "_imports", "_archive", ".archive", "_deleted"]
          .map((s) => (s ?? "").trim().replace(/^\/+|\/+$/g, ""))
          .filter(Boolean),
      );
      return reserved.has(last);
    };

    const seenOpen = new Set<string>();
    const baseItems: Item[] = [];
    // 0.65.1: for each open Stashpad folder we ALSO emit an
    // "Open <folder> in new tab anyway" entry — kept separate from
    // baseItems and appended at the very end of the suggestion list so
    // it doesn't compete with the reveal-existing-tab default. Useful
    // when the user actually wants a second tab on the same folder
    // (e.g., for tiny mode + main side by side).
    const openAnywayItems: Item[] = [];
    // 0.71.21: dedupe by folder. When two tabs are open on the same
    // folder the picker used to emit two identical "Reveal X" rows
    // (and two "Open X anyway" rows). Now we emit one row per
    // distinct folder; the leaf picked for reveal is the first tab
    // encountered (workspace order).
    const seenLeafFolders = new Set<string>();
    for (const leaf of leaves) {
      const folder = folderForLeaf(leaf);
      if (seenLeafFolders.has(folder)) continue;
      seenLeafFolders.add(folder);
      seenOpen.add(folder);
      const label = folder.split("/").pop() || folder;
      // 0.174.0: "Folders always open in a new tab" drops the reveal-existing-tab
      // option — the folder just gets a plain "open in new tab" entry like any other.
      if (this.settings.foldersAlwaysNewTab) {
        baseItems.push({ kind: "open", folder, label: `Open "${label}" in new tab`, icon: this.isArchiveFolder(folder) ? "archive" : "layout-template" });
        continue;
      }
      // 0.98.37: archive folders carry the archive icon so they read at a glance.
      baseItems.push({ kind: "reveal", folder, label: `Reveal "${label}" tab`, leaf, icon: this.isArchiveFolder(folder) ? "archive" : "layout-grid" });
      openAnywayItems.push({ kind: "open-anyway", folder, label: `Open "${label}" in another new tab`, icon: "layout-template" });
    }
    for (const folder of stashpadFolders.filter((f) => !seenOpen.has(f))) {
      const label = folder.split("/").pop() || folder;
      baseItems.push({ kind: "open", folder, label: `Open "${label}" in new tab`, icon: this.isArchiveFolder(folder) ? "archive" : "layout-template" });
    }

    // 0.208.2: float EVERY entry for the last-used folder to the top. Sorting the
    // discovered-folder list alone wasn't enough: folders with an open tab enter
    // the list as "reveal" items built from workspace order, so a last-used
    // folder that happened to be open still sank below an alphabetically-earlier
    // one. Sorting here catches both kinds. Array.prototype.sort is stable, so
    // the relative order of everything else is untouched.
    //
    // 0.224.0: pinned folders now outrank last-used. Three tiers, so both rules
    // survive: pinned (in folders-panel order) → the last-used folder → the
    // rest. Pinning is an explicit, durable statement about what matters;
    // last-used is incidental, so it sorts below but still above plain
    // alphabetical.
    baseItems.sort((a, b) => {
      const rank = (x: { folder?: string }): [number, number] => {
        const f = x.folder ?? "";
        const pin = f ? this.folderPinRank(f) : null;
        if (pin !== null) return [0, pin];
        if (lastUsed && f === lastUsed) return [1, 0];
        return [2, 0];
      };
      const ra = rank(a as { folder?: string }), rb = rank(b as { folder?: string });
      return ra[0] - rb[0] || ra[1] - rb[1];
    });

    // 0.118.3: optionally surface pinned notes so the switcher can jump
    // straight to one. Title from the filename (sync), same as the folder panel.
    const titleFromFile = (f: TFile): string =>
      titleFromBasename(f.basename).trim() || f.basename;
    const pinnedItems: Item[] = this.settings.folderSwitcherIncludePinned
      ? this.listPinnedNotes().map((p) => ({
          kind: "pinned" as const,
          folder: p.folder,
          file: p.file,
          label: titleFromFile(p.file),
          icon: "pin",
        }))
      : [];

    const plugin = this;
    // 0.522.0: at most one scan per picker open, not one per keystroke — and
    // none at all unless a create/convert row is actually built, since with
    // exclude prefixes set the scan skips the discovery memo and most opens
    // just switch folders.
    let nestGuard: ((path: string) => NestVerdict) | null = null;
    const nestCheck = (path: string): NestVerdict => (nestGuard ??= plugin.nestGuard())(path);
    // Note results for a query that matches no folder. Before this the switcher
    // was a dead end there: only "+ Create new Stashpad …", which is the wrong
    // answer when you opened it by mistake while looking for a note or heading
    // you took for a folder. Below the create offer it now lists the matching
    // notes, from the same folders the global search covers (searchableFolders).
    // Built on the first no-match query rather than on open, since most opens
    // just switch folders. Titles: first heading, then the cached first line,
    // then the filename. Bodies are read in the background and the query re-runs
    // once they're in, same as StashpadSuggest.
    type NoteRow = { file: TFile; folder: string; title: string; body: string };
    let noteRows: NoteRow[] | null = null;
    let modalClosed = false;
    let modalRef: SuggestModal<Item> | null = null;
    const stripFm = (md: string): string => {
      if (!md.startsWith("---")) return md;
      const end = md.indexOf("\n---", 3);
      return end === -1 ? md : md.slice(end + 4).replace(/^\r?\n/, "");
    };
    const firstLine = (text: string): string =>
      text.slice(0, 300).split(/\r?\n/).map((x) => x.trim()).find(Boolean) ?? "";
    const loadNoteRows = (): NoteRow[] => {
      if (noteRows) return noteRows;
      const folders = new Set(this.searchableFolders(activeFolder).map((f) => f.replace(/\/+$/, "")));
      const rows: NoteRow[] = [];
      for (const f of this.app.vault.getMarkdownFiles()) {
        const dir = (f.parent?.path ?? "").replace(/\/+$/, "");
        if (!folders.has(dir)) continue;
        const cache = this.app.metadataCache.getFileCache(f);
        const id = readId(cache?.frontmatter?.id);
        if (!id || id === ROOT_ID) continue; // a Home note is reached through its folder row
        const heading = cache?.headings?.[0]?.heading;
        const cached = this.renderCacheStore.get(f.path)?.text ?? "";
        const title = stripInlineMarkdown((heading ?? firstLine(cached)).replace(/^#+\s*/, ""));
        rows.push({ file: f, folder: dir, title: title || titleFromFile(f), body: cached });
      }
      noteRows = rows;
      const reads = rows.map((r) => this.app.vault.cachedRead(r.file).then((md) => {
        r.body = stripFm(md);
        // A filename-derived title (nothing cached yet) upgrades to the real first line.
        if (r.title === titleFromFile(r.file)) {
          const line = stripInlineMarkdown(firstLine(r.body).replace(/^#+\s*/, ""));
          if (line) r.title = line;
        }
      }, () => { /* unreadable: title-only */ }));
      void Promise.allSettled(reads).then(() => {
        if (modalClosed || !modalRef) return;
        const ie = (modalRef as any).inputEl as HTMLInputElement | undefined;
        if (ie && ie.value.trim()) ie.dispatchEvent(new Event("input", { bubbles: true }));
      });
      return rows;
    };
    const NOTE_RESULT_CAP = 30;
    const noteResults = (query: string): Item[] => {
      const rows = loadNoteRows();
      // Title hits first (Sift-ranked), then body-only hits, newest first.
      const byTitle = siftRank(query, rows, (r) => r.title);
      const inTitle = new Set(byTitle);
      const byBody = rows
        .filter((r) => !inTitle.has(r) && siftMatch(query, `${r.title}\n${r.body}`))
        .sort((a, b) => b.file.stat.mtime - a.file.stat.mtime);
      const first = query.trim().toLowerCase().split(/\s+/)[0] ?? "";
      return [...byTitle, ...byBody].slice(0, NOTE_RESULT_CAP).map((r, i) => {
        const where = r.folder.split("/").pop() || r.folder;
        const hitLine = inTitle.has(r) ? "" : (r.body.split(/\r?\n/).map((x) => x.trim()).find((x) => x.toLowerCase().includes(first)) ?? "");
        return {
          kind: "note" as const, folder: r.folder, file: r.file, label: r.title, icon: "file-text",
          snippet: hitLine ? `${where} · ${hitLine.slice(0, 120)}` : where,
          first: i === 0,
        };
      });
    };
    const modal = new (class extends SuggestModal<Item> {
      getSuggestions(query: string): Item[] {
        const q = query.trim().toLowerCase();
        const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
        const matchesAll = (s: string) => {
          if (!tokens.length) return true;
          const h = s.toLowerCase();
          for (const t of tokens) if (!h.includes(t)) return false;
          return true;
        };
        const filtered = !q ? baseItems.slice() : baseItems.filter((it) => {
          const f = "folder" in it ? (it as any).folder : "";
          return matchesAll(it.label) || matchesAll(f);
        });
        // Switch-current items: only when there's an active Stashpad
        // view and the query matches a stashpad folder that isn't its
        // current one. The user said: if not on a Stashpad tab, don't
        // surface this — "open in new tab" is the safe fallback.
        if (q && activeView && activeFolder) {
          for (const folder of stashpadFolders) {
            if (folder.toLowerCase() === activeFolder.toLowerCase()) continue;
            const last = folder.split("/").pop() ?? folder;
            const haystack = `${folder} ${last}`;
            if (!matchesAll(haystack)) continue;
            filtered.push({
              kind: "switch-current",
              folder,
              label: `Switch this tab to "${last}"`,
              icon: "folder-input",
            });
          }
        }
        // 0.118.3: pinned-note jump targets (when enabled). Matched on title
        // or folder; placed after the folder actions, before the create offer.
        for (const it of pinnedItems) {
          if (matchesAll(it.label) || matchesAll("folder" in it ? it.folder : "")) filtered.push(it);
        }
        // Create / convert offer. Query is non-empty AND isn't reserved.
        //  - If the folder doesn't exist anywhere in the vault →
        //    "Create new Stashpad" (creates folder + opens new tab).
        //  - If it exists as a vault folder but isn't a Stashpad folder
        //    yet → "Convert <folder> into a Stashpad" (opens new tab
        //    which bootstraps a Home note inside; non-destructive).
        //  - If it's already a Stashpad folder, neither offer fires —
        //    the existing reveal/open entries handle it.
        const cleaned = query.trim().replace(/^\/+|\/+$/g, "");
        if (cleaned && !isReservedFolder(cleaned)) {
          const existsLower = Array.from(allVaultFolderPaths).find((f) => f.toLowerCase() === cleaned.toLowerCase());
          const isStashpad = stashpadFolders.some((f) => f.toLowerCase() === cleaned.toLowerCase());
          if (existsLower && !isStashpad) {
            // 0.522.0: offer it, but as a row that explains why it can't be done
            // — a missing row would read as "not found".
            // 0.525.0: withReservedRule — convert opens the folder as a view,
            // which lets Stashpad's own subfolders through, so refuse them here.
            const nest = withReservedRule(nestCheck(existsLower), existsLower);
            filtered.push(nest.ok ? {
              kind: "convert",
              folder: existsLower,
              label: `Convert “${properCaseFolderPath(existsLower)}” into a Stashpad…`,
              icon: "folder-cog",
            } : { kind: "blocked", folder: existsLower, label: `Can't convert “${properCaseFolderPath(existsLower)}”`, icon: "ban", verdict: nest });
          } else if (!existsLower) {
            const cased = properCaseFolderPath(cleaned);
            // 0.525.0: the reserved check is case-insensitive, so the typed
            // "archive" (proper-cased to "Archive" here) is still caught.
            const nest = withReservedRule(nestCheck(cased), cased);
            // 0.528.0: refused for being INSIDE something → offer the vault
            // root instead, and say so in the row before it's chosen. The
            // choose handler re-resolves on disk (resolveNewStashpadTarget).
            const alt = nest.ok ? null : rootRedirectName(nest);
            if (alt) {
              const altLower = alt.toLowerCase();
              const rootHit = Array.from(allVaultFolderPaths).find((f) => !f.includes("/") && f.toLowerCase() === altLower);
              const rootName = rootHit ?? alt;
              const rootVerdict = withReservedRule(nestCheck(rootName), rootName);
              const rootIsFile = !rootHit && !!plugin.app.vault.getRoot().children.find((c) => c.name.toLowerCase() === altLower);
              if (rootVerdict.ok && !rootIsFile) {
                filtered.push({
                  kind: "create",
                  folder: cased,
                  label: rootHit ? `Open “${rootName}” at the vault root` : `+ Create “${rootName}” at the vault root`,
                  icon: rootHit ? "folder-open" : "folder-plus",
                  preview: `${redirectWhy(nest)}, so it goes at the top of your vault`,
                });
                // 0.618.0: only a NEW folder can start secure (an existing one
                // may already have plain copies: that's conversion, §10).
                if (!rootHit && plugin.settings.securePreview === true) filtered.push({
                  kind: "create", secure: true,
                  folder: cased,
                  label: `+ Create “${rootName}” as a secure folder at the vault root`,
                  icon: "shield",
                  preview: `${redirectWhy(nest)}, so it goes at the top of your vault. Always encrypted.`,
                });
              } else {
                filtered.push({ kind: "blocked", folder: cased, label: `Can't create “${cased}”`, icon: "ban", verdict: nest });
              }
            } else filtered.push(nest.ok ? {
              kind: "create",
              folder: cleaned,
              label: `+ Create new Stashpad “${cased}”`,
              icon: "folder-plus",
            } : { kind: "blocked", folder: cased, label: `Can't create “${cased}”`, icon: "ban", verdict: nest });
            // 0.618.0: the second button (design §3), while secure folders are
            // a preview (Settings → Encryption, off by default; step-3 Q1-A).
            if (!alt && nest.ok && plugin.settings.securePreview === true) filtered.push({
              kind: "create", secure: true,
              folder: cleaned,
              label: `+ Create “${cased}” as a secure folder`,
              icon: "shield",
              preview: "Always encrypted. Preview: it can't hold notes until a later version.",
            });
          }
        }
        // No folder matched → the notes that do, under the create offer.
        if (q && !filtered.some((it) => it.kind !== "create" && it.kind !== "convert" && it.kind !== "blocked")) {
          filtered.push(...noteResults(query));
        }
        // 0.65.1: open-anyway entries pinned to the very bottom — one
        // per currently-open folder, in case the user wants a second
        // tab on the same folder (e.g., main + tiny side by side).
        const openAnywayFiltered = openAnywayItems.filter((it) => matchesAll(it.label) || matchesAll("folder" in it ? it.folder : ""));
        filtered.push(...openAnywayFiltered);
        // Trash entry, pinned to the very bottom. Unified trash (plaintext +
        // encrypted) — shown regardless of encryption setup. Matches on
        // "trash"/"deleted"/"encrypted".
        if (matchesAll("trash deleted encrypted")) {
          filtered.push({ kind: "trash", label: "Open Trash", icon: "trash-2" });
        }
        return filtered;
      }
      renderSuggestion(item: Item, el: HTMLElement): void {
        el.addClass("stashpad-suggest-item");
        el.addClass("stashpad-ribbon-suggest-item");
        if (item.kind === "create") el.addClass("stashpad-suggest-create");
        if (item.kind === "note" && item.first) {
          el.addClass("stashpad-suggest-notes-first");
          el.createDiv({ cls: "stashpad-suggest-section", text: "Notes" });
        }
        // 0.522.0: muted so it reads as unavailable; still choosable, to explain.
        if (item.kind === "blocked") el.addClass("stashpad-suggest-blocked");
        const iconEl = el.createSpan({ cls: "stashpad-ribbon-suggest-icon" });
        setIcon(iconEl, item.icon);
        const body = el.createDiv({ cls: "stashpad-ribbon-suggest-body" });
        body.createDiv({ cls: "stashpad-suggest-title", text: item.label });
        if (item.kind === "blocked") {
          body.createDiv({ cls: "stashpad-suggest-preview", text: nestBlockReason(item.verdict) });
        } else if (item.kind === "note") {
          body.createDiv({ cls: "stashpad-suggest-preview", text: item.snippet });
        } else if (item.kind === "create" && item.preview) {
          body.createDiv({ cls: "stashpad-suggest-preview", text: item.preview });
        } else if ("folder" in item && item.folder && item.label !== item.folder) {
          body.createDiv({ cls: "stashpad-suggest-preview", text: item.folder });
        }
      }
      async onChooseSuggestion(item: Item): Promise<void> {
        if (item.kind === "trash") { plugin.openEncryptedTrash(); return; }
        if (item.kind === "blocked") { plugin.explainNestBlock(item.verdict, { modal: true }); return; }
        if (item.kind === "pinned" || item.kind === "note") { await plugin.revealNoteInStashpad(item.file); return; }
        if (item.kind === "reveal") {
          // 0.539.0: picked from the New tab screen — don't leave it behind.
          const emptyTab = plugin.claimEmptyTabTarget();
          plugin.app.workspace.revealLeaf(item.leaf);
          emptyTab?.detach();
          return;
        }
        if (item.kind === "open" || item.kind === "open-anyway") {
          // 0.535.0: a folder-switcher pick always lands you there.
          await plugin.activateViewForFolder(item.folder, { folderSwitch: true });
          return;
        }
        if (item.kind === "switch-current") {
          // Caller already checked activeView exists when emitting.
          const v = activeView;
          if (v && typeof v.setFolderOverride === "function") {
            await v.setFolderOverride(item.folder);
            plugin.app.workspace.revealLeaf(v.leaf);
          }
          return;
        }
        if (item.kind === "create") {
          // 0.65.2: ALWAYS open a new tab for fresh Stashpad folders —
          // never replace the active tab. Predictable, doesn't strand
          // whatever the user was looking at.
          try {
            const properCased = properCaseFolderPath(item.folder);
            // 0.618.0: the secure-folder button (design §3, §5).
            if (item.secure) { await plugin.createSecureStashpadAndOpen(properCased); return; }
            // (0.618.0: createOrRedirectAndOpen asks about a leftover secure
            // marker on the folder it will actually make, after any redirect.)
            // 0.522.0: re-check now (the row was judged when the picker opened)
            // and BEFORE createFolder, so a refusal leaves no empty folder.
            // 0.525.0: plus the reserved-folder rule (activateViewForFolder
            // lets Stashpad's own subfolders through).
            // 0.528.0: createOrRedirectAndOpen does both checks, and sends a
            // name INSIDE a Stashpad / reserved folder to the vault root.
            await plugin.createOrRedirectAndOpen(properCased, { folderSwitch: true });
          } catch (e) {
            notify(`Stashpad: couldn't create folder (${(e as Error).message})`);
          }
          return;
        }
        if (item.kind === "convert") {
          // 0.65.2: convert an EXISTING vault folder into a Stashpad.
          // bootstrapFolder adds the Home note + _imports / _exports
          // subfolders. 0.103.x: it now ALSO sweeps the folder's existing
          // loose files + subfolders into notes (the "import loose files &
          // folders" command) on confirm, so convert + import are one step
          // instead of two disjoint features.
          const { ConfirmModal } = await import("./modals");
          const folder = item.folder;
          const lines = [
            `“${folder}” already exists as a regular vault folder.`,
            `Converting adds a Home note + _imports / _exports subfolders, and imports the existing loose files and subfolders inside it as notes.`,
            `(Files already structured as notes, and reserved subfolders, are left alone.)`,
          ];
          new ConfirmModal(
            plugin.app,
            "Convert into a Stashpad?",
            lines.join("\n"),
            "Convert & import",
            async (ok: boolean) => {
              if (!ok) return;
              try {
                // 0.522.0: only sweep when the folder actually opened. The open
                // refuses a folder that holds (or sits in) a Stashpad, and the
                // sweep would turn an inner Stashpad into notes and archive it.
                if (!(await plugin.activateViewForFolder(folder, { folderSwitch: true }))) return;
                // Reconcile with the loose-file importer: sweep existing
                // top-level files / subfolders / .stash into notes now.
                await plugin.runImportLooseFiles(folder);
              } catch (e) {
                notify(`Stashpad: couldn't convert folder (${(e as Error).message})`);
              }
            },
          ).open();
          return;
        }
      }
      onClose(): void {
        modalClosed = true;
        super.onClose();
      }
    })(this.app);
    modalRef = modal;
    modal.setPlaceholder(
      activeView
        ? "Open, switch this tab, or create a Stashpad folder — type to filter…"
        : "Open or create a Stashpad folder — type to filter…"
    );
    modal.open();
  }

  /** Open a popout Obsidian window with a Stashpad view in tiny mode.
   *  Carries over the currently-active view's folder/focus if there is
   *  one — so "Open tiny window" from a folder you're working in keeps
   *  you in that folder. 0.61.1. */
  async openTinyWindow(): Promise<void> {
    const active = getActiveView();
    const folderOverride = (active)?.folderOverride ?? null;
    const focusId = (active)?.focusId ?? "__root__";
    // 0.61.8: carry over compactMode from the active tab so the tiny
    // window inherits the user's chrome preference. The exit-compact
    // button in the tiny header then has something to toggle.
    const compactMode = !!(active)?.compactMode;
    const popLeaf = (this.app.workspace as any).openPopoutLeaf?.();
    if (!popLeaf) {
      notify("Stashpad: couldn't open popout window on this build.");
      return;
    }
    await popLeaf.setViewState({
      type: STASHPAD_VIEW_TYPE,
      active: true,
      state: {
        folderOverride,
        focusId,
        tinyMode: true,
        tinyAlwaysOnTop: false,
        compactMode,
      } as any,
    });
    // The view's onOpen path will detect tinyMode and apply the window
    // shrink + always-on-top. Reveal to be safe.
    try { this.app.workspace.revealLeaf(popLeaf); } catch { /* ignore */ }
  }

  async activateView(opts: { reveal: boolean } = { reveal: true }): Promise<void> {
    const { workspace } = this.app;
    if (opts.reveal) {
      const existing = workspace.getLeavesOfType(STASHPAD_VIEW_TYPE);
      if (existing.length > 0) {
        // 0.484.1: reveal the Stashpad tab the user last worked in, not
        // `existing[0]` — leaf order is TAB order, so with several Stashpad tabs
        // open "Reveal or open Stashpad" always jumped to the leftmost one.
        // Same bug as 0.68.1 (sidebar buttons) and 0.484.0 (drafts);
        // `focusLastStashpadTab` two methods below already did it correctly.
        const active = this.activeStashpadLeafIfOpen();
        workspace.revealLeaf(active && existing.includes(active) ? active : existing[0]);
        return;
      }
    }
    // 0.486.0: capture where we came from BEFORE getLeaf("tab") fronts the new
    // one, so closing this tab lands back here instead of on the neighbour.
    // Every other Stashpad opener already did this; this one was missed.
    const prev = workspace.activeLeaf;
    const leaf = workspace.getLeaf("tab");
    await leaf.setViewState({ type: STASHPAD_VIEW_TYPE, active: true });
    workspace.revealLeaf(leaf);
    settleNewTab(workspace, prev);
    returnToOriginOnClose(workspace, leaf, prev, (ref) => this.registerEvent(ref));
  }

  /** 0.95.3: snap focus to the Stashpad tab you were last working in — the
   *  layout-independent way to get OUT of a side panel and back to your notes.
   *  Prefers the tracked last-active leaf; falls back to any open Stashpad tab,
   *  then to opening/revealing the default Stashpad. */
  async focusLastStashpadTab(): Promise<void> {
    const ws = this.app.workspace;
    const leaves = ws.getLeavesOfType(STASHPAD_VIEW_TYPE);
    let leaf = this.lastActiveStashpadLeaf && leaves.includes(this.lastActiveStashpadLeaf)
      ? this.lastActiveStashpadLeaf
      : leaves[0] ?? null;
    if (!leaf) { await this.activateView({ reveal: true }); return; }
    ws.revealLeaf(leaf);
    ws.setActiveLeaf(leaf, { focus: true });
  }

  /** 0.95.3: reveal + focus the folder panel (opening it if needed). The
   *  return-trip companion to focusLastStashpadTab. */
  async focusFolderPanel(): Promise<void> {
    await openFolderPanelView(this.app);
    const leaf = this.app.workspace.getLeavesOfType(STASHPAD_FOLDER_PANEL_VIEW_TYPE)[0];
    if (leaf) this.app.workspace.setActiveLeaf(leaf, { focus: true });
  }

  /** 0.98.0 (Phase 2): lock a note subtree into one `.stashenc` bundle. Requires
   *  encryption set up + unlocked (prompts via Notice otherwise). Returns the
   *  lock result, or null if not unlocked / it failed. */
  /** 0.98.7: rebuild the in-memory locked-subtree registry from the `.stashmeta`
   *  sidecars on disk. The registry (settings) is a sync cache for rendering; the
   *  sidecars are the durable source of truth. This recovers placeholder metadata
   *  (parent/title/order) when the settings registry is lost (desync) or when a
   *  blob was synced in from another device with no local registry entry. Adds an
   *  entry for any `.stashenc` missing one; drops entries whose blob is gone. */
  async reconcileLockedRegistry(): Promise<void> {
    const orig = this.settings.lockedSubtrees ?? [];
    // DROP entries via the ADAPTER (disk truth), NOT vault.getFiles() — the vault
    // index lags on startup, and filtering against it once wiped the whole
    // registry when this ran before indexing finished (encrypted notes vanished
    // on restart). adapter.exists reads disk directly, so it's accurate even
    // mid-startup. (Unlock already removes its own entry, so a surviving entry
    // whose blob is genuinely gone is the rare external-deletion case.)
    let reg: typeof orig = [];
    for (const e of orig) {
      // Encrypted-TRASH blobs aren't locked placeholders. 0.560.1: every trash
      // store (isTrashBlobPath: _deleted/, <f>/trash/, <f>/trash/from-*), not
      // just _deleted/ — per-folder trash blobs were being registered as live
      // locked notes on every startup since per-folder trash (0.137.0).
      if (this.isTrashBlobPath(e.blob)) continue;
      try { if (await this.app.vault.adapter.exists(e.blob)) reg.push(e); }
      catch { reg.push(e); } // unknown → keep (never wipe on an I/O hiccup)
    }
    let changed = reg.length !== orig.length;
    const have = new Set(reg.map((e) => e.blob));
    // ADD entries for `.stashenc` blobs with no registry entry (synced from
    // another device). Skip the `_deleted/` encrypted-trash store.
    for (const f of this.app.vault.getFiles()) {
      if (f.extension !== "stashenc" || have.has(f.path)) continue;
      const folder = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (this.isTrashBlobPath(f.path)) continue;
      const m = await readLockedMeta(this.app, f.path);
      if (!m) continue; // no sidecar → the scan still shows it at root (never stranded)
      reg.push({ folder, blob: f.path, parentId: m.parentId, title: m.title, count: m.count, created: m.created, rootId: m.rootId, prevSibling: m.prevSibling });
      changed = true;
    }
    if (changed) {
      this.settings.lockedSubtrees = reg;
      await this.saveSettings();
      this.refreshAllStashpadViews?.(); // repaint placeholders that were added/dropped
    }
  }

  /** Locked-subtree placeholders attached under `parentId` in `folder` (for the
   *  list to render 🔒 stubs where the notes were). SCANS the `.stashenc` files
   *  on disk (the source of truth — survives a desynced registry or a blob synced
   *  from another device); the `lockedSubtrees` registry only ENRICHES with the
   *  parent/title/count. A blob with no registry entry shows under the folder root
   *  with its filename as the title, so it's never stranded/unreachable. */
  lockedSubtreesFor(folder: string, parentId: StashpadId): Array<{ blob: string; title: string; count: number; created: string; rootId?: StashpadId; parentId?: StashpadId | null; prevSibling?: StashpadId | null }> {
    // 0.293.0 (perf): thin wrapper over the one-pass index below, so the vault
    // scan happens once per call instead of once per call AND once per row.
    return this.lockedSubtreesIndex(folder).get(parentId) ?? [];
  }

  /** 0.293.0 (perf): build the WHOLE parentId → placeholders map for `folder` in a
   *  single pass. `populateListBody` used to call `lockedSubtreesFor` once per
   *  rendered row in flat/everything mode, and each of those calls walked
   *  `vault.getFiles()` — O(rows × vaultFiles) per render. One index build is
   *  O(registry + vaultFiles) regardless of row count, and callers do O(1) lookups.
   *  Per-call compute (no caching): the result can never go stale mid-render, and
   *  a lock/unlock between renders is picked up automatically. Output per parent is
   *  byte-for-byte what `lockedSubtreesFor` returned: same order (registry first,
   *  then unregistered on-disk blobs at ROOT), same dedupe scope (a blob registered
   *  under another parent is still ALSO listed at ROOT, exactly as before). */
  lockedSubtreesIndex(folder: string): Map<StashpadId, Array<{ blob: string; title: string; count: number; created: string; rootId?: StashpadId; parentId?: StashpadId | null; prevSibling?: StashpadId | null }>> {
    const cleaned = folder.replace(/\/+$/, "");
    const index = new Map<StashpadId, Array<{ blob: string; title: string; count: number; created: string; rootId?: StashpadId; parentId?: StashpadId | null; prevSibling?: StashpadId | null }>>();
    const bucket = (id: StashpadId) => {
      let b = index.get(id);
      if (!b) { b = []; index.set(id, b); }
      return b;
    };
    // REGISTRY FIRST — the registry (settings) loads synchronously at startup, so
    // locked placeholders render immediately on app restart, BEFORE the vault
    // finishes indexing the `.stashenc` blobs (vault.getFiles() lags there, which
    // is what made encrypted notes "disappear" on restart until 0.99.14).
    const seenAtRoot = new Set<string>();
    for (const e of this.settings.lockedSubtrees ?? []) {
      if ((e.folder ?? "").replace(/\/+$/, "") !== cleaned) continue;
      const pid = (e.parentId ?? ROOT_ID) as StashpadId;
      bucket(pid).push({ blob: e.blob, title: e.title ?? "", count: e.count ?? 0, created: e.created ?? "", rootId: e.rootId, parentId: e.parentId ?? ROOT_ID, prevSibling: e.prevSibling ?? null });
      // Only ROOT's `seen` set ever suppressed a disk blob, because the disk pass
      // only ever attached at ROOT — so that's the only set we need to carry.
      if (pid === ROOT_ID) seenAtRoot.add(e.blob);
    }
    // Then any `.stashenc` blob on disk with NO registry entry (e.g. synced in
    // from another device) — shown at ROOT with the filename as title so it's
    // never stranded. Skips the `_deleted/` encrypted-trash store.
    for (const f of this.app.vault.getFiles()) {
      if (f.extension !== "stashenc") continue;
      if (seenAtRoot.has(f.path)) continue;
      const fdir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (fdir !== cleaned || fdir === "_deleted" || fdir.startsWith("_deleted/")) continue;
      bucket(ROOT_ID).push({ blob: f.path, title: f.basename, count: 0, created: "", rootId: undefined, parentId: ROOT_ID, prevSibling: null });
    }
    return index;
  }

  /** 0.124.0: ALL locked-subtree stubs in `folder` (every parent), for search.
   *  Same registry-first + on-disk-fallback sources as lockedSubtreesFor, just
   *  not filtered by parentId — so encrypted notes are findable in search even
   *  though they aren't tree nodes. */
  lockedSubtreesInFolder(folder: string): Array<{ blob: string; title: string; count: number; created: string; rootId?: StashpadId; parentId?: StashpadId | null }> {
    const cleaned = folder.replace(/\/+$/, "");
    const out: Array<{ blob: string; title: string; count: number; created: string; rootId?: StashpadId; parentId?: StashpadId | null }> = [];
    const seen = new Set<string>();
    for (const e of this.settings.lockedSubtrees ?? []) {
      if ((e.folder ?? "").replace(/\/+$/, "") !== cleaned) continue;
      out.push({ blob: e.blob, title: e.title ?? "", count: e.count ?? 0, created: e.created ?? "", rootId: e.rootId, parentId: e.parentId ?? ROOT_ID });
      seen.add(e.blob);
    }
    for (const f of this.app.vault.getFiles()) {
      if (f.extension !== "stashenc") continue;
      if (seen.has(f.path)) continue;
      const fdir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (fdir !== cleaned || fdir === "_deleted" || fdir.startsWith("_deleted/")) continue;
      out.push({ blob: f.path, title: f.basename, count: 0, created: "", rootId: undefined, parentId: ROOT_ID });
    }
    return out;
  }

  /** 0.617.0: make `folder` (which must exist) a secure folder: a generated
   *  recovery key locks a new folder key, it's unlocked and saved in this
   *  device's keychain, and the secure marker goes into the synced per-folder
   *  prefs. Returns the recovery key for the caller to SHOW (step 3's §5
   *  screen); it is never logged or put in a notice. Throws like
   *  setupFolderKey (the folder or a parent already has a key, …); a throw
   *  means no key was made.
   *
   *  0.617.1: the marker is saved FIRST, naming a key id chosen here, and the
   *  key is then minted with that id. A marker does nothing until a key with
   *  exactly that id exists (isSecureFolder compares ids), so:
   *  - a crash between the two steps leaves an inert marker, never a key with
   *    no marker (0.617.0 order: that folder would silently become a lockable
   *    folder whose generated password nobody was ever shown);
   *  - a failed save stops before any key exists;
   *  - other devices can learn the folder is secure before its key file
   *    arrives, so they use the secure keychain name from the first unlock.
   *  Refusals happen BEFORE anything is written (0.617.1 review):
   *  - settings that couldn't be read at load: guardedSave then silently skips
   *    every save, so the marker would never reach disk;
   *  - this folder, a parent or a subfolder is already being made secure
   *    (a double submit would otherwise race two mints, and one call's rollback
   *    could remove the other's marker);
   *  - every key refusal (assertFolderCanGetKey: own, inherited, on-disk). A
   *    WORKING marker always has its key file, so it is never overwritten;
   *  - an existing marker WITHOUT a key file, unless `replaceStaleMarker`:
   *    StaleSecureMarkerError. Its key may still be syncing from another
   *    device (overwriting would split the folder's keys: fourth blind
   *    review), or it may be a leftover (refusing for good would block the
   *    folder: third blind review). Only the person can tell, so the caller
   *    asks and retries with `replaceStaleMarker: true` to start over. Only
   *    THIS folder's marker is checked: a pending marker on a parent or
   *    subfolder isn't (known, see security-findings.md 0.617.1).
   *  After the checks, a mint failure removes the marker again, but only if
   *  it is still the one this call wrote. */
  private secureCreatesInFlight = new Set<string>();
  async createSecureFolder(folder: string, opts: { replaceStaleMarker?: boolean } = {}): Promise<{ recoveryKey: string; savedToKeychain: boolean; keyId: string }> {
    const f = folder.replace(/\/+$/, "");
    if (this.store.loadFailed()) throw new Error("Stashpad couldn't read its settings file when it started, so it can't save the secure folder's settings. Fix or restore that file and restart first.");
    const trashName = secureTrashNameRefusal(f);
    if (trashName) throw new Error(trashName);
    // Same folder, a parent, a subfolder; the vault root ("") overlaps everything.
    const overlaps = (g: string): boolean => g === f || g === "" || f === "" || g.startsWith(`${f}/`) || f.startsWith(`${g}/`);
    for (const g of this.secureCreatesInFlight) {
      if (overlaps(g)) throw new Error("A secure folder is already being made here. Wait for it to finish.");
    }
    this.secureCreatesInFlight.add(f);
    try {
      await this.encryption.assertFolderCanGetKey(f);
      if ((this.settings.folderEncPrefs ?? {})[f]?.secure && !opts.replaceStaleMarker) throw new StaleSecureMarkerError();
      const keyId = newId(8);
      const hadEntry = Object.prototype.hasOwnProperty.call(this.settings.folderEncPrefs ?? {}, f);
      const prevSecure = (this.settings.folderEncPrefs ?? {})[f]?.secure;   // a stale marker, if any (inert)
      const setMarker = (v: { keyId: string } | undefined): void => {
        const prefs = { ...(this.settings.folderEncPrefs ?? {}) };
        const cur = { ...(prefs[f] ?? {}) };
        if (v) cur.secure = v; else delete cur.secure;
        if (!hadEntry && Object.keys(cur).length === 0) delete prefs[f]; else prefs[f] = cur;
        this.settings.folderEncPrefs = prefs;
      };
      /** Undo OUR marker only: never remove a marker another write put there. */
      const rollback = (): void => {
        if ((this.settings.folderEncPrefs ?? {})[f]?.secure?.keyId === keyId) setMarker(prevSecure);
      };
      setMarker({ keyId });
      try { await this.saveSettings(); }
      catch (e) {
        rollback();
        throw new Error(`Couldn't save Stashpad's settings, so no secure folder was made (${(e as Error).message}).`);
      }
      try {
        const { recoveryKey, savedToKeychain } = await this.encryption.createSecureFolderKey(f, keyId);
        return { recoveryKey, savedToKeychain, keyId };
      } catch (e) {
        rollback();
        // If this save fails, the marker left on disk names the key id chosen
        // above, which no key file has: inert (isSecureFolder compares ids), and
        // the next create of this folder overwrites it.
        try { await this.saveSettings(); } catch { /* inert, see above */ }
        throw e;
      }
    } finally {
      this.secureCreatesInFlight.delete(f);
    }
  }

  /** 0.618.0: secure folders step 3 — the folder picker's "Create “X” as a
   *  secure folder" (design §3). In order, so a refusal leaves nothing behind:
   *  1. where it goes (resolveNewStashpadTarget: nest + reserved rules, the
   *     vault-root redirect). Only a NEW folder: making an existing folder
   *     secure is conversion (§10), because it may already have plain copies;
   *  2. a leftover secure marker on that name: ask "wait for sync" or "start
   *     over here" (0.617.1, StaleSecureMarkerError);
   *  3. every key refusal (assertFolderCanGetKey), before any mkdir;
   *  4. mkdir, then createSecureFolder (marker, then key: 0.617.1);
   *  5. the Home note, AFTER the marker, so the folder is never discoverable
   *     as a normal Stashpad (no author stubs: they'd be plain notes);
   *  6. the §5 recovery key screen, awaited;
   *  7. open it (the hold panel until step 4), the setup window, the one-time
   *     Obsidian Sync note, the vault-root redirect message.
   *  Returns the folder opened, or null. */
  async createSecureStashpadAndOpen(path: string, opts: { replaceStaleMarker?: boolean } = {}): Promise<string | null> {
    const t = await this.resolveNewStashpadTarget(path);
    if (!t.ok) { this.explainNestBlock(t.verdict, { modal: true }); return null; }
    const f = t.folder;
    const name = f.split("/").pop() || f;
    const trashName = secureTrashNameRefusal(f);
    if (trashName) { notify(trashName); return null; }
    if ((t.redirect && t.redirect.existing !== "none") || (await this.app.vault.adapter.exists(f))) {
      notify(`“${name}” already exists. Only a new folder can start as a secure folder.`);
      return null;
    }
    if (this.settings.folderEncPrefs?.[f]?.secure && !opts.replaceStaleMarker) {
      return this.askAboutStaleSecureMarker(f, () => this.createSecureStashpadAndOpen(path, { replaceStaleMarker: true }));
    }
    try { await this.encryption.assertFolderCanGetKey(f); }
    catch (e) { notify(`Can't make “${name}” a secure folder: ${(e as Error).message}`); return null; }
    try { await this.app.vault.createFolder(f); }
    catch (e) { notify(`Couldn't create “${name}”: ${(e as Error).message}`); return null; }
    this.allowRecreate(f);
    let made: { recoveryKey: string; savedToKeychain: boolean; keyId: string };
    try {
      made = await this.createSecureFolder(f, { replaceStaleMarker: opts.replaceStaleMarker });
    } catch (e) {
      // createSecureFolder made nothing (0.617.1). Take back the empty folder.
      const gone = await this.removeFolderIfEmpty(f);
      if (e instanceof StaleSecureMarkerError) {
        return this.askAboutStaleSecureMarker(f, () => this.createSecureStashpadAndOpen(path, { replaceStaleMarker: true }));
      }
      notify(`Couldn't make “${name}” a secure folder: ${(e as Error).message} ${gone ? "Nothing was kept." : `The empty folder “${name}” is still there; delete it if you don't want it.`}`);
      return null;
    }
    // The key exists now: from here on, always show it, whatever fails.
    // 0.620.0: the Home note carries the mark too (Q10-A), written last, so
    // the order stays settings marker → key → Home. A crash before the Home
    // leaves the synced marker holding; the next open writes the Home.
    try { await this.createStashpadAt(f, { secure: { keyId: made.keyId } }); }
    catch (e) { console.warn("[Stashpad] secure folder Home note failed", e); }
    this.rememberHomeMark(f, made.keyId);
    const choice = await this.askToSaveRecoveryKey(f, made);
    if (choice === "removed") return null;
    if (!(await this.activateViewForFolder(f, { folderSwitch: true }))) return null;
    if (this.settings.folderSetupOnCreate !== false) openFolderSetup(this, f, { mode: "new" });
    this.maybeShowSecureSyncNote();
    if (t.redirect) this.notifications.show({ message: t.redirect.message, kind: "info", category: "system", folder: f });
    return f;
  }

  /** 0.618.0: the §5 screen right after creating a secure folder. Resolves
   *  with the person's choice. When the key isn't in this device's keychain,
   *  closing the screen without "I saved it" asks to remove the (still empty)
   *  folder or go back to the key (step-3 Q3-A). */
  private askToSaveRecoveryKey(f: string, made: { recoveryKey: string; savedToKeychain: boolean }): Promise<"saved" | "later" | "skipped" | "removed"> {
    const name = f.split("/").pop() || f;
    return new Promise((resolve) => {
      const open = (): void => {
        new RecoveryKeyModal(this.app, name, async () => made.recoveryKey, {
          canSkip: made.savedToKeychain,
          onChoice: (choice) => {
            if (choice === "saved" || choice === "skipped") {
              void markRecoveryKeySaved(this, f, choice === "saved" ? "checked" : "skipped");
              resolve(choice);
            } else if (choice === "later") {
              resolve("later");
            } else {
              new ConfirmModal(this.app, "The recovery key isn't saved anywhere",
                `Stashpad couldn't save it in this device's keychain, so that screen was the only place it existed. Without it, “${name}” can't be opened again. Go back and save it, or remove the folder (it has no notes yet).`,
                "Remove the folder",
                (ok) => {
                  if (!ok) { open(); return; }
                  // Not removed (something else is in it, or the trash refused):
                  // the key still exists only on that screen, so show it again.
                  void this.removeNewSecureFolder(f).then((gone) => { if (gone) resolve("removed"); else open(); });
                }, "Back to the key").open();
            }
          },
        }).open();
      };
      open();
    });
  }

  /** 0.618.0: a secure marker on `f` without a key file here: another device
   *  may have made it secure (wait for its key to sync), or it's a leftover
   *  (start over). Only the person can tell (0.617.1). */
  private askAboutStaleSecureMarker(f: string, startOver: () => Promise<string | null>): Promise<string | null> {
    const name = f.split("/").pop() || f;
    return new Promise((resolve) => {
      new ConfirmModal(this.app, `“${name}” was a secure folder before`,
        `A secure folder called “${name}” was made before, but its key isn't on this device. If you made it on another device, wait for sync to finish and it will appear here. If not, you can start over: that makes a new secure folder with a new recovery key.`,
        "Start over here",
        (ok) => { if (!ok) { resolve(null); return; } void startOver().then(resolve); },
        "Wait for sync").open();
    });
  }

  /** 0.618.0: the normal "Create new Stashpad" row, when a secure marker sits
   *  on that name (or a folder above it) whose folder doesn't exist here: a
   *  leftover, or a secure folder still syncing from another device. Left as
   *  is, the new normal folder would be put on the secure hold. True to go on
   *  (the marker is then forgotten), false to stop. */
  async confirmForgetStaleSecureMarker(path: string): Promise<boolean> {
    const at = this.secureFolderOf(path);
    if (!at || this.app.vault.getAbstractFileByPath(at)) return true;   // none, or the nest rule answers
    const name = at.split("/").pop() || at;
    return new Promise((resolve) => {
      new ConfirmModal(this.app, `“${name}” was a secure folder`,
        `A secure folder called “${name}” was made before, but it isn't in this vault on this device. If it's still syncing from another device, wait for it instead. Otherwise Stashpad forgets it and makes a normal folder.`,
        "Forget it and create",
        (ok) => {
          if (!ok) { resolve(false); return; }
          // 0.620.0: a remembered Home mark too (the folder isn't here, so
          // there's no Home note to edit).
          void this.dropHomeMark(at, false);
          if (!this.settings.folderEncPrefs?.[at]?.secure) { resolve(true); return; }
          const prefs = { ...(this.settings.folderEncPrefs ?? {}) };
          const cur = { ...(prefs[at] ?? {}) };
          delete cur.secure;
          if (Object.keys(cur).length === 0) delete prefs[at]; else prefs[at] = cur;
          this.settings.folderEncPrefs = prefs;
          void this.saveSettings().then(() => resolve(true), () => resolve(false));
        }, "Wait for sync").open();
    });
  }

  /** 0.618.0: the way out of a LEFTOVER secure marker on a folder that exists
   *  but has no key file here (a deleted secure folder's name reused, a folder
   *  made in the file explorer, a key still syncing). Asks first, because
   *  another device may have made it secure; on yes the marker is dropped and
   *  the folder is a normal one. Resolves whether it was forgotten. Offered
   *  from the hold panel and the folder's encryption settings. */
  forgetSecureMarker(folder: string): Promise<boolean> {
    const f = folder.replace(/^\/+|\/+$/g, "");
    const name = f.split("/").pop() || f;
    // 0.620.0: the marker may be known only from the Home note here (Q14-A).
    const keyId = this.secureMarkerKeyId(f);
    const synced = !!this.settings.folderEncPrefs?.[f]?.secure;
    if (!synced && !keyId) return Promise.resolve(false);
    // Refused only for a REAL secure folder (its own key file here names the
    // marker's key). A leftover marker on a folder with an ordinary key (a
    // lockable folder renamed onto the old name) can be forgotten.
    if (this.encryption?.hasOwnFolderKey?.(f) && this.encryption?.isSecureFolderKey?.(f)) { notify(`“${name}” has its key on this device, so it is a secure folder.`); return Promise.resolve(false); }
    // 0.620.1 (Q15-A): nor one with encrypted notes in it, whatever its marks say.
    if (this.hasSealedNotes(f)) { notify(`“${name}” has encrypted notes in it, so it is a secure folder. To use it as a normal folder, move them out first.`); return Promise.resolve(false); }
    return new Promise((resolve) => {
      new ConfirmModal(this.app, `Treat “${name}” as a normal folder?`,
        "Only do this if no device made this folder secure, or that secure folder was deleted. If another device made it secure and its key is still syncing, forgetting it here lets Stashpad write normal, unencrypted notes into it.",
        "Forget the marker",
        (ok) => {
          if (!ok) { resolve(false); return; }
          const done = (): void => {
            // 0.620.0: the remembered Home mark and the Home note's own mark go
            // too, or the next look at the Home would hold the folder again.
            void this.dropHomeMark(f, true).finally(() => { notify(`“${name}” is a normal folder now.`); resolve(true); });
          };
          if (!synced) { done(); return; }
          const all = { ...(this.settings.folderEncPrefs ?? {}) };
          const cur = { ...(all[f] ?? {}) };
          delete cur.secure;
          if (Object.keys(cur).length === 0) delete all[f]; else all[f] = cur;
          this.settings.folderEncPrefs = all;
          void this.saveSettings().then(done, () => resolve(false));
        }).open();
    });
  }

  /** 0.618.0: "Remove the folder" when the key was never saved: the folder is
   *  only Home.md and its two key files, and nobody can open it. To the trash
   *  (recoverable), marker and session dropped. Anything else in it (a file
   *  that synced in meanwhile) and it's left alone, with a notice. Returns
   *  whether it's gone: the caller shows the key again when it isn't. */
  private async removeNewSecureFolder(f: string): Promise<boolean> {
    const name = f.split("/").pop() || f;
    // `.DS_Store` (macOS Finder) carries nothing of the folder's.
    const allowed = new Set([buildHomeFilename(f), ...KEYSTORE_FILE_NAMES, ".DS_Store"]);
    let listing: { files: string[]; folders: string[] } = { files: [], folders: [] };
    try { listing = await this.app.vault.adapter.list(f); } catch { /* gone already */ }
    const extra = listing.folders.length > 0 || listing.files.some((p) => !allowed.has(p.split("/").pop() ?? ""));
    if (extra) { notify(`“${name}” has other files in it now, so it was left in place. Save the key before closing.`); return false; }
    const tf = this.app.vault.getAbstractFileByPath(f);
    if (tf) {
      try { await trashVaultFile(this.app, tf); }
      catch (e) { notify(`Couldn't remove “${name}”: ${(e as Error).message}. Save the key before closing.`); return false; }
    }
    if (await this.app.vault.adapter.exists(f)) { notify(`Couldn't remove “${name}”. Save the key before closing.`); return false; }
    this.encryption.lockFolder(f);
    void this.dropHomeMark(f, false);   // 0.620.0: the folder (and its Home note) is in the trash
    const prefs = { ...(this.settings.folderEncPrefs ?? {}) };
    if (prefs[f]?.secure) {
      const cur = { ...prefs[f] };
      delete cur.secure;
      if (Object.keys(cur).length === 0) delete prefs[f]; else prefs[f] = cur;
      this.settings.folderEncPrefs = prefs;
      try { await this.saveSettings(); } catch { /* the marker is inert without its folder */ }
    }
    notify(`“${name}” was moved to the trash.`);
    return true;
  }

  /** 0.618.0: a file appeared inside a secure folder (dropped in Obsidian's
   *  file explorer, synced, copied by another app). Before step 4 Stashpad
   *  can't import it, and the design's auto-import (§10b) waits for step 4, so
   *  it's left exactly as it is, as a plain file, and the person is told once
   *  per folder per minute. Stashpad's own files there (the Home note, the two
   *  key files) and the startup replay of existing files say nothing. */
  private secureDropWarnedAt = new Map<string, number>();
  warnPlainFileInSecureFolder(file: TAbstractFile): void {
    if (!this.app.workspace.layoutReady) return;
    const at = this.secureFolderOf(file.path);
    if (!at) return;
    // The secure folder itself appearing (created, synced in) isn't a drop.
    if (file.path.replace(/\/+$/, "").toLowerCase() === at.replace(/^\/+|\/+$/g, "").toLowerCase()) return;
    // 0.623.0: nor is its trash subfolder (made by the first delete).
    if (file.path.replace(/\/+$/, "") === `${at.replace(/^\/+|\/+$/g, "")}/${SECURE_TRASH_DIR}`) return;
    const name = file.name;
    if (file instanceof TFile && file.parent?.path === at
      && (name === buildHomeFilename(at) || KEYSTORE_FILE_NAMES.includes(name))) return;
    // 0.620.1: an encrypted note (or its hidden staging copy) isn't a plain file.
    if (file instanceof TFile && (isSecureNotePath(file.path) || isSecureNoteStagingFile(file.path))) return;
    // 0.620.0: a renamed secure folder's Home keeps its old file name; it is
    // still the Home note (id __root__), not a dropped-in file. On a rename
    // the index may not have the moved file yet, so a small Markdown file at
    // the folder's top level is read before warning.
    if (file instanceof TFile && file.extension === "md" && file.parent?.path === at) {
      const cache = this.app.metadataCache.getFileCache(file);
      if (cache?.frontmatter?.id === ROOT_ID) return;
      if (!cache && file.stat.size <= 64 * 1024) {
        void this.app.vault.cachedRead(file).then(
          (t) => { if (!isHomeText(t)) this.showPlainFileWarning(at, name); },
          () => this.showPlainFileWarning(at, name),
        );
        return;
      }
    }
    this.showPlainFileWarning(at, name);
  }
  private showPlainFileWarning(at: string, name: string): void {
    const now = Date.now();
    if (now - (this.secureDropWarnedAt.get(at) ?? 0) < 60_000) return;
    this.secureDropWarnedAt.set(at, now);
    const folderName = at.split("/").pop() || at;
    this.notifications.show({
      message: `“${name}” was added to the secure folder **${folderName}** as a plain, unencrypted file. Stashpad can't import files into a secure folder yet, so it left it as it is. Move it out, or delete it if it shouldn't be readable.`,
      kind: "warning", category: "system", folder: at, duration: 0,
    });
  }

  /** 0.618.0: take back the folder this flow just made, when the key couldn't
   *  be, if nothing is in it. To the trash, not rmdir: on desktop the adapter's
   *  non-recursive rmdir fails on any folder (EISDIR, found in live testing),
   *  and the trash keeps a file that synced in at that moment recoverable.
   *  Returns whether it's gone, so the notice doesn't claim otherwise. */
  private async removeFolderIfEmpty(f: string): Promise<boolean> {
    try {
      const l = await this.app.vault.adapter.list(f);
      if (l.files.length || l.folders.length) return false;
      const tf = this.app.vault.getAbstractFileByPath(f);
      if (tf) await trashVaultFile(this.app, tf);
      return !(await this.app.vault.adapter.exists(f));
    } catch { return false; }
  }

  /** 0.618.0: once per vault, after creating a secure folder with Obsidian
   *  Sync on: its files aren't Markdown, so Sync copies them only with "Sync
   *  all other types" turned on (design §6, §6a). */
  private maybeShowSecureSyncNote(): void {
    if (this.settings.secureSyncNoteShown) return;
    let on = false;
    try {
      on = !!(this.app as unknown as { internalPlugins?: { plugins?: Record<string, { enabled?: boolean }> } })
        .internalPlugins?.plugins?.sync?.enabled;
    } catch { on = false; }
    if (!on) return;
    this.settings.secureSyncNoteShown = true;
    void this.saveSettings();
    this.notifications.show({
      message: "🔄 **Secure folders and Obsidian Sync.** A secure folder's files aren't Markdown, so Obsidian Sync copies them only when “Sync all other types” is on (Sync settings → Selective sync). Turn it on on every device that should open this folder.",
      kind: "info", category: "system", duration: 0,
    });
  }

  /** Ensure the key for `folder` is unlocked, prompting for the folder password if
   *  needed, and return the DEK to use. (0.143.0: strictly per-folder — a folder
   *  with no key of its own (or an inherited one) is not encrypted, so this returns
   *  null and tells the user to give it a password.) Caller may zero the DEK. */
  async ensureFolderUnlocked(folder: string): Promise<Uint8Array | null> {
    // 0.294.0 (perf): the `.stashkey` index is built off the onload critical path
    // now, so `hasFolderKey()` can read false simply because the walk hasn't
    // finished. That would tell the user an encrypted folder "isn't encrypted".
    // This is THE funnel for every unlock, so waiting for a complete index here
    // is what makes empty-because-not-ready distinguishable from
    // empty-because-no-keys for the whole unlock path.
    await this.encryption.whenKeysReady();
    // 0.295.2: `.stashkey` is a dotfile, so a key synced in from another device
    // fires no vault event and is invisible to a completed index. Verify a
    // NEGATIVE against disk (folder + ancestors, memoized ~5s) before telling the
    // user their encrypted folder "isn't encrypted".
    if (!(await this.encryption.recheckFolderKeyOnDisk(folder))) {
      notify("This folder isn't encrypted. Give it a password in Settings → Stashpad → Encryption → Per-Folder Passwords.");
      return null;
    }
    if (this.encryption.isFolderUnlocked(folder)) return this.encryption.getFolderKey(folder);
    if (await this.encryption.tryAutoUnlockFolder(folder)) return this.encryption.getFolderKey(folder);
    const name = folder.split("/").pop() || folder;
    // 0.617.0: a secure folder opened for the first time on this device (phone,
    // new computer, reinstall) takes its password OR its recovery key.
    const secure = this.encryption.isSecureFolderKey(folder);
    const ok = await new Promise<boolean>((resolve) => {
      new EncryptionPasswordModal(this.app, {
        mode: "unlock", offerKeychain: true,
        title: `Unlock “${name}”`,
        // 0.617.1: mention the checkbox only when it's shown (no keychain → no box).
        intro: !secure ? "Enter this folder's password."
          : this.encryption.keychainAvailable()
            ? "Enter this folder's password or recovery key. You only need to do this once on this device if you keep “Remember on this device” ticked."
            : "Enter this folder's password or recovery key.",
        currentPlaceholder: secure ? "Password or recovery key" : undefined,
        onSubmit: async ({ current, remember }) => {
          const okPw = await this.encryption.unlockFolder(folder, current!, remember);
          if (!okPw) return "Wrong password. Try again.";
          resolve(true);
          return null;
        },
        onCancel: () => resolve(false),
      }).open();
    });
    return ok ? this.encryption.getFolderKey(folder) : null;
  }

  /** 0.112.0: FAST encryption-state check — replaces a full recursive adapter
   *  walk that made "Remove encryption" take minutes on big vaults. Reads
   *  Obsidian's in-memory file index (instant) plus this session's
   *  `pendingEncBlobs` (adapter writes not yet indexed). Splits LIVE locked
   *  content (notes/folders — irrecoverable if the key is erased) from TRASH
   *  (`_deleted/` — recoverable until the key goes). Short-circuits as soon as it
   *  knows both.
   *
   *  0.112.2: empirically verified (Claude Dev Vault, pendingEncBlobs empty)
   *  that `vault.getFiles()` DOES return `_deleted/*.stashenc` — it's a normal,
   *  fully-indexed folder — so trash detection here is reliable across sessions,
   *  NOT dependent on `pendingEncBlobs`. The only location `getFiles()` misses is
   *  the `.trash/` DOT-folder; for any IRREVERSIBLE decision use
   *  `encryptionStateStrict()`, which adapter-confirms `_deleted/` + `.trash/`. */
  /** 0.140.1: is a `.stashenc` blob in a TRASH store (recoverable), not live
   *  locked content? Covers the legacy vault-level `_deleted/` AND every
   *  per-folder `<folder>/trash/` (0.137.0). CRITICAL for Remove-encryption:
   *  before this, per-folder trash blobs were misclassified as live-locked and
   *  could be irreversibly purged / restored into the reserved dir. */
  isTrashBlobPath(p: string): boolean {
    const dir = p.replace(/\/[^/]*$/, "").replace(/\/+$/, "");
    // 0.558.0: also a folded folder's merged trash, `<f>/trash/from-<name>/`.
    return dir === "_deleted" || dir.startsWith("_deleted/") || perFolderTrashDirOf(dir) !== "";
  }

  encryptionState(): { live: boolean; trash: boolean } {
    const isTrash = (p: string): boolean => this.isTrashBlobPath(p);
    let live = false, trash = false;
    for (const f of this.app.vault.getFiles()) {
      if (f.extension !== "stashenc") continue;
      if (isTrash(f.path)) trash = true; else live = true;
      if (live && trash) return { live, trash };
    }
    for (const p of this.pendingEncBlobs) {
      if (isTrash(p)) trash = true; else live = true;
      if (live && trash) break;
    }
    return { live, trash };
  }

  /** Authoritative-but-cheap variant for the IRREVERSIBLE "Remove encryption"
   *  moment. Starts from the fast in-memory check, then confirms TRASH via two
   *  adapter folder listings: `_deleted/` (covers an index lag) and Obsidian's
   *  vault-local trash `.trash/` — a DOT-folder that `vault.getFiles()` never
   *  returns, so a `.stashenc` the user trashed there would otherwise be erased
   *  silently. Two listings, not a full vault walk. Live blobs only ever live in
   *  normal (indexed) Stashpad folders, so live detection stays on the fast path. */
  async encryptionStateStrict(): Promise<{ live: boolean; trash: boolean }> {
    const s = this.encryptionState();
    let trash = s.trash;
    if (!trash) {
      try { trash = (await listDeletedBlobs(this.app, this.trashSubfolderDirs())).length > 0; } catch { /* ignore */ }
    }
    if (!trash) {
      try {
        const t = await this.app.vault.adapter.list(OBSIDIAN_TRASH_DIR);
        trash = t.files.some((f) => f.endsWith(".stashenc"));
      } catch { /* no .trash dir — fine */ }
    }
    return { live: s.live, trash };
  }

  // ---- 0.138.0: re-encrypt watchlist (smart sweep) ----
  // A subtree that WAS encrypted and got unlocked to plaintext goes on the
  // watchlist; locking it again (any path — manual, sweep, folder batch, which
  // all funnel through lockNoteSubtree) takes it off. MUTATES settings only;
  // callers are responsible for the saveSettings they already perform.

  /** Upsert a watch entry (a fresh unlock reactivates a dismissed entry). */
  watchReEncrypt(e: { folder: string; rootId: StashpadId; title: string; count: number; via: "unlock" | "restore" }): void {
    const folder = e.folder.replace(/\/+$/, "");
    const rest = (this.settings.reEncryptWatch ?? []).filter((w) => !(w.folder === folder && w.rootId === e.rootId));
    this.settings.reEncryptWatch = [...rest, { folder, rootId: e.rootId, title: e.title, count: e.count, via: e.via, unlockedAt: new Date().toISOString() }];
  }

  /** Display title for a re-encrypt watch entry (or any {folder, rootId, title?}).
   *  The stored `title` was captured at LOCK time and is BLANK for a hide-filename
   *  note — but the note is PLAINTEXT now, so resolve its real title from the live
   *  file (H1 → de-slugged filename). Falls back to the stored title, then
   *  "(untitled)". Sync (metadata cache only) so row renderers can call it.
   *  (0.143.0: fixes "(untitled)" showing for unlocked hide-title notes in the
   *  re-encrypt review modal + the "previously encrypted" view.) */
  reEncryptDisplayTitle(w: { folder: string; rootId?: StashpadId; title?: string }): string {
    if (w.title && w.title.trim()) return w.title.trim();
    if (w.rootId) {
      const clean = w.folder.replace(/\/+$/, "");
      const file = this.app.vault.getMarkdownFiles().find((f) =>
        (f.parent?.path?.replace(/\/+$/, "") ?? "") === clean && parseIdFromFilename(f.name) === w.rootId);
      if (file) {
        const h1 = this.app.metadataCache.getFileCache(file)?.headings?.find((h) => h.level === 1)?.heading;
        if (h1 && h1.trim()) return h1.trim();
        const base = file.basename.replace(new RegExp(`[-_]+${w.rootId}$`), "").replace(/[-_]+/g, " ").trim();
        if (base) return base;
      }
    }
    return "(untitled)";
  }

  /** Drop entries for subtrees that just got locked (or securely deleted). */
  unwatchReEncrypt(folder: string, rootId: StashpadId): void {
    const cleaned = folder.replace(/\/+$/, "");
    const before = this.settings.reEncryptWatch ?? [];
    const after = before.filter((w) => !(w.folder === cleaned && w.rootId === rootId));
    if (after.length !== before.length) this.settings.reEncryptWatch = after;
  }

  /** Active (non-dismissed) watch entries. */
  reEncryptWatching(): import("./settings").ReEncryptWatchEntry[] {
    return (this.settings.reEncryptWatch ?? []).filter((w) => !w.removed);
  }

  /** 0.138.0: drop watch entries whose rootId is no longer a live PLAINTEXT
   *  note in its folder — it was deleted, moved, or re-locked by some path that
   *  didn't clear it. Keeps ghost rows out of the view + sweep. Returns true if
   *  it changed anything (caller saves). Cheap: metadataCache id scan per entry. */
  pruneReEncryptWatch(): boolean {
    const entries = this.settings.reEncryptWatch ?? [];
    if (entries.length === 0) return false;
    const livePlainInFolder = (folder: string): Set<string> => {
      const set = new Set<string>();
      for (const f of this.app.vault.getMarkdownFiles()) {
        if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== folder) continue;
        const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
        if (typeof id === "string") set.add(id);
      }
      return set;
    };
    const byFolder = new Map<string, Set<string>>();
    const kept = entries.filter((w) => {
      const folder = w.folder.replace(/\/+$/, "");
      if (!byFolder.has(folder)) byFolder.set(folder, livePlainInFolder(folder));
      return byFolder.get(folder)!.has(w.rootId);
    });
    if (kept.length === entries.length) return false;
    this.settings.reEncryptWatch = kept;
    return true;
  }

  /** 0.138.0: the sweep — gather everything that SHOULD be encrypted but is
   *  currently plaintext (watchlist entries ∪ prefs-derived candidates), show
   *  ONE review modal (per-subtree rows, pre-ticked), and lock what's confirmed.
   *  Nothing encrypts without this explicit confirmation. */
  /** 0.277.0: the full set of "should be encrypted but is currently plaintext"
   *  candidates — the watchlist (unlocked/restored), folders set to encrypt their
   *  notes, and folders that encrypt their archive. Shared by the review sweep
   *  (`encryptEverythingApplicable`, deselectable) and the one-click blocking
   *  Encrypt-all button (`encryptAllNow`, runs them all). */
  collectEncryptAllCandidates(): { label: string; detail: string; run: () => Promise<boolean> }[] {
    type Cand = { label: string; detail: string; run: () => Promise<boolean> };
    const cands: Cand[] = [];
    // (a) watchlist: previously-encrypted subtrees now plaintext.
    for (const w of this.reEncryptWatching()) {
      cands.push({
        label: this.reEncryptDisplayTitle(w),
        detail: `${w.folder} — ${w.via === "restore" ? "restored from trash" : "unlocked"} (was encrypted)`,
        run: async () => !!(await this.lockNoteSubtree(w.folder, w.rootId, null, { silent: true })),
      });
    }
    // (b) folders set to encrypt their notes that still hold plaintext notes.
    const lockedRoots = new Set((this.settings.lockedSubtrees ?? []).map((e) => e.rootId));
    for (const [folder, p] of Object.entries(this.settings.folderEncPrefs ?? {})) {
      if (!p?.encryptContent) continue;
      const plain = this.app.vault.getMarkdownFiles().filter((f) => {
        if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== folder) return false;
        const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
        return typeof id === "string" && id !== ROOT_ID && !lockedRoots.has(id);
      }).length;
      if (plain > 0) cands.push({
        label: `Everything in “${folder.split("/").pop() || folder}” (${plain} plaintext note${plain === 1 ? "" : "s"})`,
        detail: `${folder} — the folder is set to encrypt its notes`,
        run: async () => { await this.lockFolder(folder); return true; },
      });
    }
    // (c) folders that encrypt their archive but have plain archived notes.
    for (const [folder, p] of Object.entries(this.settings.folderEncPrefs ?? {})) {
      if (!p?.archiveEncryptContent) continue;
      const n = this.archivedPlainNotesIn(archiveSubfolderOf(folder)).length;
      if (n > 0) cands.push({
        label: `${n} archived note${n === 1 ? "" : "s"} in “${folder.split("/").pop() || folder}/archive”`,
        detail: `${folder} — the folder encrypts its archive`,
        run: async () => { await this.encryptExistingArchiveNotes(folder); return true; },
      });
    }
    // (d) 0.277.1: orphaned plaintext companion sidecars — a `.edtz` (etc.) left
    // next to a note that was locked BEFORE companion encryption existed, so its
    // plaintext history still sits readable on disk. Fold each back into its note's
    // blob (unlock+relock) where recoverable, else encrypt it standalone.
    const exts = (this.settings.encryptCompanionExts ?? []).map((e) => e?.trim()).filter(Boolean);
    for (const { folder, orphans } of this.findOrphanedCompanions()) {
      const n = orphans.length;
      cands.push({
        label: `${n} orphaned companion sidecar${n === 1 ? "" : "s"} in “${folder.split("/").pop() || folder}”`,
        detail: `${folder} — plaintext ${exts.join(", ")} left next to an already-locked note`,
        run: async () => { const r = await this.foldOrphanedCompanions(folder); return r.failed === 0; },
      });
    }
    return cands;
  }

  /** 0.277.1: survey plaintext companion sidecars whose owning note is NOT present
   *  as plaintext in the same folder — i.e. left behind when the note was locked
   *  (or deleted) before companion encryption. One pass over the vault; returns the
   *  orphan file paths grouped by folder (the counts feed the sweep confirm). Scope
   *  is Stashpad-managed folders only (in `folderEncPrefs`, or holding a `.stashenc`)
   *  so unrelated `.edtz` elsewhere in the vault are never touched. */
  findOrphanedCompanions(): { folder: string; orphans: string[] }[] {
    const exts = (this.settings.encryptCompanionExts ?? [])
      .map((e) => e?.trim()).filter((e): e is string => !!e)
      .map((e) => (e.startsWith(".") ? e : `.${e}`));
    if (!exts.length) return [];
    const managed = new Set<string>(Object.keys(this.settings.folderEncPrefs ?? {}).map((f) => f.replace(/\/+$/, "")));
    const byFolder = new Map<string, string[]>(); // folder -> companion file paths
    const extFor = (name: string): string | null => {
      const lower = name.toLowerCase();
      return exts.find((e) => lower.endsWith(e.toLowerCase())) ?? null;
    };
    for (const f of this.app.vault.getFiles()) {
      const folder = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (f.extension === "stashenc") managed.add(folder);
      if (extFor(f.name)) { const arr = byFolder.get(folder) ?? []; arr.push(f.path); byFolder.set(folder, arr); }
    }
    const out: { folder: string; orphans: string[] }[] = [];
    for (const [folder, paths] of byFolder) {
      if (!managed.has(folder)) continue;
      const orphans = paths.filter((p) => {
        const name = p.slice(p.lastIndexOf("/") + 1);
        const ext = extFor(name)!;
        const base = name.slice(0, name.length - ext.length);
        // 0.451.0: an owner is present if EITHER convention resolves — `base` is
        // the owner's FULL name (`Foo.md`, `diagram.svg` → Edit History style) OR
        // `base.md` (a plugin that dropped the note's extension). Covers note AND
        // attachment owners; only a companion with neither is a true orphan.
        const ownerFull = folder ? `${folder}/${base}` : base;
        const ownerNote = folder ? `${folder}/${base}.md` : `${base}.md`;
        return !this.app.vault.getAbstractFileByPath(ownerFull) && !this.app.vault.getAbstractFileByPath(ownerNote);
      });
      if (orphans.length) out.push({ folder, orphans });
    }
    return out;
  }

  /** 0.277.1: re-protect a folder's orphaned companion sidecars. For each locked
   *  blob in the folder: unlock it (the note comes back plaintext, its companion
   *  re-matches by basename) then re-lock the same subtree (which now bundles the
   *  companion inside the blob and purges the plaintext) — folding it back where it
   *  belongs. Any companion still note-less after cycling every blob (its note was
   *  truly deleted) is encrypted standalone so it isn't left readable. Cheap: the
   *  folder key is unlocked once, and re-locks are AES-only (no re-KDF). Stops as
   *  soon as no orphans remain, so a single stray companion doesn't re-cycle a
   *  whole folder needlessly. */
  async foldOrphanedCompanions(folder: string): Promise<{ folded: number; standalone: number; failed: number }> {
    const cleaned = folder.replace(/\/+$/, "");
    const dek = await this.ensureFolderUnlocked(cleaned);
    if (!dek) return { folded: 0, standalone: 0, failed: 0 };
    const exts = (this.settings.encryptCompanionExts ?? [])
      .map((e) => e?.trim()).filter((e): e is string => !!e)
      .map((e) => (e.startsWith(".") ? e : `.${e}`));
    const orphanFilesNow = (): string[] => {
      const out: string[] = [];
      for (const f of this.app.vault.getFiles()) {
        if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== cleaned) continue;
        const lower = f.name.toLowerCase();
        const ext = exts.find((e) => lower.endsWith(e.toLowerCase()));
        if (!ext) continue;
        const base = f.name.slice(0, f.name.length - ext.length);
        // 0.451.0: owner present if the full-name (`Foo.md`/`diagram.svg`) OR the
        // dropped-extension (`base.md`) sibling exists — else it's a real orphan.
        if (!this.app.vault.getAbstractFileByPath(`${cleaned}/${base}`) && !this.app.vault.getAbstractFileByPath(`${cleaned}/${base}.md`)) out.push(f.path);
      }
      return out;
    };
    const beforeCount = orphanFilesNow().length;
    let failed = 0;
    // Fold: cycle each blob (unlock -> relock the subtree) until no orphans remain.
    const blobs = this.app.vault.getFiles()
      .filter((f) => f.extension === "stashenc" && (f.parent?.path?.replace(/\/+$/, "") ?? "") === cleaned)
      .map((f) => f.path);
    for (const blob of blobs) {
      if (orphanFilesNow().length === 0) break;
      let rootId: StashpadId | undefined;
      try { rootId = (await readLockedMeta(this.app, blob))?.rootId as StashpadId | undefined; } catch { /* unreadable meta */ }
      if (!rootId) continue; // not a note-subtree blob (e.g. a rawfolder bundle) — skip
      try {
        if (await this.unlockBundleAt(blob, { silent: true })) {
          await this.lockNoteSubtree(cleaned, rootId, null, { silent: true });
        }
      } catch (e) { console.warn("[Stashpad] orphan-fold cycle failed", blob, e); failed++; }
    }
    const afterFold = orphanFilesNow();
    const folded = beforeCount - afterFold.length;
    // Standalone: any companion whose note is gone entirely → encrypt in place.
    let standalone = 0;
    const keyId = this.encryption.folderKeyEntry(cleaned)?.keyId;
    const stamp = new Date().toISOString();
    for (const path of afterFold) {
      try { await lockLooseFile(this.app, path, dek, keyId, stamp); standalone++; }
      catch (e) { console.warn("[Stashpad] standalone companion lock failed", path, e); failed++; }
    }
    return { folded, standalone, failed };
  }

  async encryptEverythingApplicable(): Promise<void> {
    if (this.pruneReEncryptWatch()) await this.saveSettings(); // no ghosts in the sweep
    const cands = this.collectEncryptAllCandidates();
    if (cands.length === 0) { notify("Nothing needs re-encrypting — everything applicable is already locked."); return; }
    new ReEncryptReviewModal(this.app, cands.map(({ label, detail }) => ({ label, detail })), async (chosen) => {
      let ok = 0, failed = 0;
      const prog = chosen.length > 2 ? notify("", 0) : null;
      for (let i = 0; i < chosen.length; i++) {
        prog?.setMessage(`🔒 Re-encrypting ${i + 1}/${chosen.length}…`);
        try { if (await cands[chosen[i]].run()) ok++; else failed++; }
        catch (e) { failed++; console.warn("[Stashpad] sweep item failed", cands[chosen[i]].label, e); }
      }
      prog?.hide();
      this.notifications.show({ message: `Re-encrypt sweep: ${ok} done${failed ? `, ${failed} FAILED (see console)` : ""}, ${cands.length - chosen.length} skipped.`, kind: failed ? "warning" : "success", category: "system", folder: "" });
    }).open();
  }

  /** 0.277.0: the one-click Encrypt-all button. Confirm (naming what it sweeps +
   *  the sync-pause suggestion) → a BLOCKING overlay that freezes the Stashpad UI
   *  → run the FULL candidate set (no deselect) → acknowledge. Atomic-safe writes
   *  (each lock writes+verifies the blob before trashing plaintext) mean an
   *  interruption never loses data. Does NOT touch Obsidian's sync API. */
  async encryptAllNow(): Promise<void> {
    await this.encryption.whenKeysReady();  // 0.294.0 (perf): index is deferred; don't read it half-built
    // 0.295.2: re-walk once before believing "no keys at all".
    if (!(await this.encryption.isConfiguredRechecked()) && !this.encryption.hasAnyFolderKey()) {
      notify("Set up encryption first — give a folder a password (Settings → Stashpad → Encryption).");
      return;
    }
    if (this.pruneReEncryptWatch()) await this.saveSettings(); // no ghosts in the sweep
    const cands = this.collectEncryptAllCandidates();
    if (cands.length === 0) { notify("Nothing needs encrypting — everything applicable is already locked."); return; }
    const exts = (this.settings.encryptCompanionExts ?? []).filter((e) => !!e?.trim());
    new EncryptAllModal(
      this.app,
      cands.map(({ label, detail }) => ({ label, detail })),
      exts,
      async (onProgress) => {
        let ok = 0, failed = 0;
        for (let i = 0; i < cands.length; i++) {
          onProgress(i, cands[i].label);
          try { if (await cands[i].run()) ok++; else failed++; }
          catch (e) { failed++; console.warn("[Stashpad] encrypt-all item failed", cands[i].label, e); }
        }
        this.notifications.show({ message: `Encrypt-all: ${ok} done${failed ? `, ${failed} FAILED (see console)` : ""}.`, kind: failed ? "warning" : "success", category: "system", folder: "" });
        return { ok, failed };
      },
    ).open();
  }

  async lockNoteSubtree(folder: string, rootId: StashpadId, prevSibling: StashpadId | null = null, opts: { silent?: boolean; blobFolder?: string; hideTitle?: boolean } = {}): Promise<LockResult | null> {
    // Encrypt under the key of the folder the BLOB will live in (archive moves put
    // the blob in opts.blobFolder, not the source folder), so opening that folder
    // later decrypts it. Falls back to the vault DEK when the folder has no own key.
    const keyFolder = (opts.blobFolder ?? folder).replace(/\/+$/, "");
    const dek = await this.ensureFolderUnlocked(keyFolder);
    if (!dek) return null;
    try {
      // Per-folder overhaul: filename-hiding follows the folder's prefs — its
      // archive filename pref when this is an archive lock (blob lives elsewhere),
      // else its live-notes pref — falling back to the global hide-titles setting.
      const isArchiveLock = !!opts.blobFolder && opts.blobFolder.replace(/\/+$/, "") !== folder.replace(/\/+$/, "");
      const fp = (this.settings.folderEncPrefs ?? {})[keyFolder] ?? {};
      // A per-note override (the "hide filename" command) wins over the folder pref.
      const hideTitle = opts.hideTitle ?? ((isArchiveLock ? fp.archiveEncryptFilenames : fp.encryptFilenames) ?? false); // 0.137.1: per-folder only
      // 0.211.6 (L1): drain queued parentLink/children writes BEFORE lockSubtree
      // baselines mtimes. FrontmatterSyncQueue writes 100ms apart in the background,
      // so one landing after the baseline makes the purge (correctly) keep the note
      // while the bundle has already been written — leaving plaintext and ciphertext
      // side by side, and a later restore producing a duplicate subtree.
      for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
        const v = leaf.view as { flushFrontmatterSync?: () => Promise<void> };
        if (typeof v.flushFrontmatterSync === "function") await v.flushFrontmatterSync();
      }
      const r = await lockSubtree(this.app, folder, rootId, dek, prevSibling, hideTitle, opts.blobFolder, this.settings.encryptCompanionExts ?? []);
      this.pendingEncBlobs.add(r.blobPath); // fast-state index: cover the pre-vault-index window
      // 0.211.6 (L7): a hide-title lock removes the plaintext file, but a structure
      // snapshot written moments earlier still holds that note's title — and the
      // rotated .prev.json keeps it indefinitely and syncs it everywhere. Scrub the
      // titles of notes whose files are now gone, or filename-hiding is defeated by a
      // recovery sidecar sitting next to the blob.
      if (hideTitle) {
        try {
          // Drain first: a snapshot scheduled BEFORE the lock is still sitting in the
          // debounce holding the plaintext title, and would land after the scrub and
          // put it straight back.
          await this.structureStore.flush(folder);
          await this.structureStore.purgeTitlesForMissingNotes(folder);
        } catch (e) { console.warn("[Stashpad] snapshot title scrub failed", e); }
      }
      // Record a placeholder registry entry so the list shows a 🔒 stub where
      // the note was. The blob may live in a different folder than the note's
      // source (archive) — register it under the blob's actual folder.
      const blobFolder = (opts.blobFolder ?? folder).replace(/\/+$/, "");
      this.settings.lockedSubtrees = [
        ...(this.settings.lockedSubtrees ?? []).filter((e) => e.blob !== r.blobPath),
        { folder: blobFolder, blob: r.blobPath, parentId: r.parentId, title: r.title, count: r.noteCount, created: r.created, rootId: r.rootId, prevSibling },
      ];
      // 0.138.0: locked again → off the re-encrypt watchlist (source folder AND
      // blob folder — archive locks register under the destination).
      this.unwatchReEncrypt(folder, r.rootId);
      this.unwatchReEncrypt(blobFolder, r.rootId);
      await this.saveSettings();
      if (r.unpurged.length > 0) {
        // The blob is good but readable plaintext is STILL on disk (delete
        // failed, or the file was edited mid-lock). Never report a clean lock.
        notify(`⚠️ Locked, but ${r.unpurged.length} file${r.unpurged.length === 1 ? " is" : "s are"} still in plaintext (couldn't be removed or changed during the lock):\n${r.unpurged.join("\n")}`, 0);
      } else if (!opts.silent) {
        this.notifications.show({ message: `Locked ${r.title ? `“${r.title}”` : "a note"} (${r.noteCount} note${r.noteCount === 1 ? "" : "s"}).`, kind: "success", category: "system", folder });
      }
      return r;
    } catch (e) {
      console.warn("[Stashpad] lock failed", e);
      notify(`Couldn't lock: ${(e as Error).message}`);
      return null;
    }
  }

  /** 0.98.0 (Phase 2): unlock a `.stashenc` bundle back into its folder. */
  /** Decrypt ONE bundle into its folder and return the unlock result. Does NOT
   *  touch `lockedSubtrees` / settings — the caller updates them — so bulk callers
   *  can batch a single save instead of one `data.json` write per bundle. Throws
   *  on failure (caller decides how loud). */
  private async unlockBundleCore(blobPath: string, dek: Uint8Array, destFolder?: string): Promise<{ notesWritten: number; restoredTo: string }> {
    const folder = (destFolder ?? blobPath.replace(/\/[^/]*$/, "")).replace(/\/+$/, "");
    // Disk frontmatter, not metadataCache (lags after lock churn) — a stale
    // miss here re-pins an unlocked nested note to ROOT in importStashZip.
    // 0.517.7: via idsInFolder (same disk scan, up to 8 reads requested at once; still serial on desktop).
    const existing = await this.idsInFolder(folder);
    return unlockBundle(this.app, blobPath, dek, existing, destFolder, this.stashpadFolderTest());
  }

  /** 0.559.0 (fold): move ONE locked bundle into another folder, re-encrypted
   *  under the key that owns its new location. Unlocks with the key of the
   *  folder the blob sits in, writes the notes straight into `destFolder` (never
   *  through a trash — a cut/paste would leave plaintext copies in the system
   *  trash), fixes the root's parent, then locks again (`blobFolder` for an
   *  archive blob). If that lock fails, it locks back under the OLD key into the
   *  old place, so plaintext is never left behind silently. The undo is
   *  ciphertext-only: drop the new blob, write the original bytes back.
   *  Returns `moved` / `left` (nothing changed, or locked back where it was) /
   *  `plaintext` (both locks failed — the caller must warn loudly). */
  async relockBundleInto(
    blobPath: string, destFolder: string,
    opts: { reparentTo: StashpadId; blobFolder?: string; parentRemap?: Record<string, string> },
  ): Promise<{ status: "moved" | "left" | "plaintext"; reason?: string; newBlob?: string; rootId?: StashpadId; oldRootId?: StashpadId; undo?: () => Promise<void> }> {
    const adapter = this.app.vault.adapter;
    const resident = blobPath.replace(/\/[^/]*$/, "").replace(/\/+$/, "");
    const dest = destFolder.replace(/\/+$/, "");
    const keyFolder = (opts.blobFolder ?? dest).replace(/\/+$/, "");
    const meta = await readLockedMeta(this.app, blobPath);
    if (!meta?.rootId) return { status: "left", reason: "its sidecar is missing" };
    if (!(await this.encryption.recheckFolderKeyOnDisk(dest))) return { status: "left", reason: `“${dest.split("/").pop()}” has no encryption key` };
    const srcKey = await this.ensureFolderUnlocked(resident);
    if (!srcKey) return { status: "left", reason: "the old folder's key wasn't unlocked" };
    if (!(await this.ensureFolderUnlocked(keyFolder))) return { status: "left", reason: "the destination's key wasn't unlocked" };
    const sidecar = blobPath.replace(/\.stashenc$/, ".stashmeta");
    const blobBytes = await adapter.readBinary(blobPath);
    const sideText = await adapter.read(sidecar).catch(() => null);
    const regEntry = (this.settings.lockedSubtrees ?? []).find((e) => e.blob === blobPath);
    const restoreOriginal = async (): Promise<void> => {
      // Its folder may be gone by now (an unfold removes the emptied
      // from-<name> folders), and writeBinary doesn't create parents.
      await this.ensureVaultFolder(blobPath.slice(0, blobPath.lastIndexOf("/")));
      if (!(await adapter.exists(blobPath))) await adapter.writeBinary(blobPath, blobBytes);
      if (sideText !== null && !(await adapter.exists(sidecar))) await adapter.write(sidecar, sideText);
      if (regEntry && !(this.settings.lockedSubtrees ?? []).some((e) => e.blob === blobPath)) {
        this.settings.lockedSubtrees = [...(this.settings.lockedSubtrees ?? []), regEntry];
        await this.saveSettings();
      }
    };
    let rootId: StashpadId;
    // Everything the unlock writes into the destination (notes + attachments),
    // so a double lock failure can remove the decrypted copies again.
    const before = new Set(this.filesUnder(dest));
    try {
      const existing = await this.idsInFolder(dest);
      const r = await unlockBundle(this.app, blobPath, srcKey, existing, dest, this.stashpadFolderTest(), { reparentRootsTo: opts.reparentTo });
      this.pendingEncBlobs.delete(blobPath);
      this.settings.lockedSubtrees = (this.settings.lockedSubtrees ?? []).filter((e) => e.blob !== blobPath);
      await this.saveSettings();
      rootId = (r.idRemap[meta.rootId] ?? meta.rootId) as StashpadId;
    } catch (e) {
      console.warn("[Stashpad] fold: couldn't unlock", blobPath, e);
      await restoreOriginal();
      return { status: "left", reason: `unlock failed (${(e as Error).message})` };
    }
    let relocked: LockResult | null = null;
    try {
      // The root's parent was renamed by the fold (an id clash) → follow it.
      const mappedParent = meta.parentId ? opts.parentRemap?.[meta.parentId] : undefined;
      if (mappedParent) {
        const rootFile = this.resolveNoteFileInFolder(dest, rootId) ?? await this.findNoteFileOnDisk(dest, rootId);
        if (rootFile) await this.app.fileManager.processFrontMatter(rootFile, (fm) => { fm.parent = mappedParent; });
      }
      relocked = await this.lockNoteSubtree(dest, rootId, null, { silent: true, ...(opts.blobFolder ? { blobFolder: opts.blobFolder } : {}) });
    } catch (e) { console.warn("[Stashpad] fold: re-lock step threw", blobPath, e); relocked = null; }
    if (relocked) {
      return {
        status: "moved", newBlob: relocked.blobPath, rootId, oldRootId: meta.rootId as StashpadId,
        // Original FIRST, then drop the new copy: if writing the original back
        // fails, this throws with the new blob still on disk — never zero copies.
        undo: async () => {
          await restoreOriginal();
          if (!(await adapter.exists(blobPath))) throw new Error(`couldn't write ${blobPath} back — kept ${relocked.blobPath}`);
          if (relocked.blobPath === blobPath) return;
          try { await adapter.remove(relocked.blobPath); } catch { /* gone */ }
          try { await adapter.remove(relocked.blobPath.replace(/\.stashenc$/, ".stashmeta")); } catch { /* gone */ }
          this.settings.lockedSubtrees = (this.settings.lockedSubtrees ?? []).filter((e) => e.blob !== relocked.blobPath);
          await this.saveSettings();
        },
      };
    }
    // Couldn't lock under the destination's key: put it back under the old one.
    let back: LockResult | null = null;
    try { back = await this.lockNoteSubtree(dest, rootId, null, { silent: true, blobFolder: resident }); }
    catch (e) { console.warn("[Stashpad] fold: lock-back threw", blobPath, e); }
    if (back) return { status: "left", reason: "re-locking in the destination failed, so it was locked back in the old folder" };
    // Both locks failed. The ORIGINAL ciphertext is still in memory: write it
    // back first, and only once it's safely on disk remove the decrypted copies
    // this call wrote (permanently, like lockSubtree's own purge — never to a
    // trash, where plaintext would linger). If the write-back fails, the
    // plaintext stays as the only copy and the caller warns loudly.
    try { await restoreOriginal(); } catch (e) { console.warn("[Stashpad] fold: couldn't write the original back", blobPath, e); }
    if (await adapter.exists(blobPath)) {
      const created = this.filesUnder(dest).filter((p) => !before.has(p));
      for (const p of created) {
        try { await adapter.remove(p); } catch (e) { console.warn("[Stashpad] fold: couldn't remove a decrypted copy", p, e); }
      }
      return { status: "left", reason: "re-locking failed twice, so the original locked copy was kept in the old folder" };
    }
    return { status: "plaintext", reason: `couldn't re-lock it — its notes are UNLOCKED in “${dest.split("/").pop()}”`, rootId };
  }

  /** Disk lookup of a note by id directly in `folder` (the metadata cache can
   *  lag right after an unlock writes the file). */
  async findNoteFileOnDisk(folder: string, id: StashpadId): Promise<TFile | null> {
    const clean = folder.replace(/\/+$/, "");
    for (const f of this.app.vault.getMarkdownFiles()) {
      if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== clean) continue;
      try { if (sameId(splitFrontmatter(await this.app.vault.read(f)).fm.id, id)) return f; } catch { /* unreadable */ }
    }
    return null;
  }

  async unlockBundleAt(blobPath: string, opts: { silent?: boolean; destFolder?: string } = {}): Promise<boolean> {
    // The blob was encrypted under the key of the folder it RESIDES in (its
    // parent), regardless of where it unlocks TO (destFolder, for archive-undo).
    const residentFolder = blobPath.replace(/\/[^/]*$/, "").replace(/\/+$/, "");
    const dek = await this.ensureFolderUnlocked(residentFolder);
    if (!dek) return false;
    const folder = (opts.destFolder ?? blobPath.replace(/\/[^/]*$/, "")).replace(/\/+$/, "");
    try {
      const r = await this.unlockBundleCore(blobPath, dek, opts.destFolder);
      // Blob is removed via raw adapter (no vault 'delete' event) — prune the
      // fast-index pending entry directly so it can't falsely report "locked".
      this.pendingEncBlobs.delete(blobPath);
      // 0.138.0: this subtree WAS encrypted and is now plaintext → watchlist.
      // Grab its registry entry (rootId/title/count) before filtering it out.
      const wasLocked = (this.settings.lockedSubtrees ?? []).find((e) => e.blob === blobPath);
      if (wasLocked?.rootId) {
        this.watchReEncrypt({ folder, rootId: wasLocked.rootId, title: wasLocked.title ?? "", count: wasLocked.count ?? r.notesWritten, via: "unlock" });
      }
      this.settings.lockedSubtrees = (this.settings.lockedSubtrees ?? []).filter((e) => e.blob !== blobPath);
      await this.saveSettings();
      if (!opts.silent) this.notifications.show({ message: `Unlocked ${r.notesWritten} note${r.notesWritten === 1 ? "" : "s"}.`, kind: "success", category: "system", folder });
      return true;
    } catch (e) {
      console.warn("[Stashpad] unlock failed", e);
      notify(`Couldn't unlock: ${(e as Error).message}`);
      return false;
    }
  }

  /** 0.98.13 (Phase 3): lock every top-level note in a folder — each root note's
   *  subtree becomes its OWN `.stashenc` bundle (children ride along inside their
   *  root's bundle, so we only iterate root-level notes). Already-locked roots and
   *  the `__root__` Home note are skipped. Best-effort position preservation via the
   *  OrderStore. Returns how many bundles were created. */
  async lockFolder(folder: string): Promise<number> {
    const cleaned = folder.replace(/\/+$/, "");
    if (!(await this.ensureFolderUnlocked(cleaned))) return 0;
    // Enumerate root-level notes from disk (frontmatter), excluding the Home note.
    const roots: StashpadId[] = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== cleaned) continue;
      // Disk frontmatter, not metadataCache — a stale `parent` here reads a
      // child as a root, giving it its own bundle orphaned from its parent's.
      let fm: Record<string, unknown>;
      try { fm = splitFrontmatter(await this.app.vault.read(f)).fm; } catch { continue; }
      const id = readId(fm.id);   // 0.527.1: bare all-digit ids are locked too
      if (id === null || id === ROOT_ID) continue;
      const parent = readId(fm.parent) ?? ROOT_ID;
      if (parent !== ROOT_ID) continue; // children ride along inside their root's bundle
      roots.push(id);
    }
    const alreadyLocked = new Set((this.settings.lockedSubtrees ?? []).map((e) => e.rootId).filter((x): x is StashpadId => !!x));
    const todo = roots.filter((id) => !alreadyLocked.has(id));
    if (todo.length === 0) { notify("Nothing to lock in this folder."); return 0; }
    // Best-effort: read the explicit manual order so each stub keeps its slot.
    const order = new OrderStore(this.app);
    const rootOrder = (await order.load(cleaned))[ROOT_ID] ?? [];
    // Progress for big folders: a persistent Notice we update each step (a long
    // lock shouldn't look hung). Only for >3 items so small ops stay quiet.
    const prog = todo.length > 3 ? notify("", 0) : null;
    let count = 0;
    for (let i = 0; i < todo.length; i++) {
      const id = todo[i];
      prog?.setMessage(`🔒 Encrypting ${i + 1}/${todo.length}…`);
      const idx = rootOrder.indexOf(id);
      const prevSibling = idx > 0 ? rootOrder[idx - 1] : null;
      if (await this.lockNoteSubtree(cleaned, id, prevSibling, { silent: true })) count++;
    }
    prog?.hide();
    if (count > 0) this.notifications.show({ message: `Locked ${count} note${count === 1 ? "" : "s"} in “${cleaned.split("/").pop()}”.`, kind: "success", category: "system", folder: cleaned, actions: [{ label: "All encrypted", onClick: () => void openAggregateView(this, "encrypted") }] });
    return count;
  }

  /** 0.98.13 (Phase 3): unlock every locked stash in a folder, back into place.
   *  Each blob is independent — skip any that fail the encrypted-envelope check or
   *  were already removed, so a bad one never aborts the batch. Returns the count. */
  async unlockFolder(folder: string): Promise<number> {
    const cleaned = folder.replace(/\/+$/, "");
    if (!(await this.ensureFolderUnlocked(cleaned))) return 0;
    const blobs = this.app.vault.getFiles()
      .filter((f) => f.extension === "stashenc" && (f.parent?.path?.replace(/\/+$/, "") ?? "") === cleaned)
      .map((f) => f.path);
    if (blobs.length === 0) { notify("No locked notes in this folder."); return 0; }
    const prog = blobs.length > 3 ? notify("", 0) : null;
    let count = 0;
    for (let i = 0; i < blobs.length; i++) {
      prog?.setMessage(`🔓 Decrypting ${i + 1}/${blobs.length}…`);
      try { if (await this.unlockBundleAt(blobs[i], { silent: true })) count++; }
      catch (e) { console.warn("[Stashpad] folder unlock skipped", blobs[i], e); }
    }
    prog?.hide();
    if (count > 0) this.notifications.show({ message: `Unlocked ${count} note${count === 1 ? "" : "s"} in “${cleaned.split("/").pop()}”.`, kind: "success", category: "system", folder: cleaned });
    return count;
  }

  /** 0.98.21 (Phase 3): decrypt EVERY locked stash across the whole vault, back
   *  into place. Non-destructive (unlock only reverses a lock) — a "decrypt
   *  everything" safety valve. Each blob is independent + skip-on-error. */
  async unlockAllInVault(): Promise<number> {
    await this.encryption.whenKeysReady();  // 0.294.0 (perf): index is deferred; don't read it half-built
    // 0.295.2: re-walk once before believing "no keys at all".
    if (!(await this.encryption.isConfiguredRechecked())) { notify("Set up encryption first (Settings → Stashpad → Encryption)."); return 0; }
    // Exclude ALL trash stores (`_deleted/` + per-folder `<folder>/trash/`) —
    // those are DELETED notes, not locked ones; "unlocking" them would restore
    // them INTO the reserved trash dir (invisible to every view). Use the
    // trash-restore flow for those. 0.140.1: was `_deleted`-only — per-folder
    // trash blobs leaked through and got restored into `<folder>/trash/`.
    const blobs = this.app.vault.getFiles()
      .filter((f) => f.extension === "stashenc" && !this.isTrashBlobPath(f.path))
      .map((f) => f.path);
    if (blobs.length === 0) { notify("No locked notes anywhere in the vault."); return 0; }
    const prog = blobs.length > 3 ? notify("", 0) : null;
    // Per-folder keys: each blob is decrypted with the key of the folder it RESIDES
    // in. Cache per folder so each key is attempted once. Folder-keyed folders
    // auto-unlock from the keychain only (no prompt storm mid-batch); the vault key
    // is prompted at most once. Blobs whose folder stays locked are skipped and
    // reported, so the user can unlock those folders and re-run.
    // 0.143.0: per-folder only — each blob is decrypted with its resident folder's
    // own key (auto-unlock from keychain; folders that stay locked are skipped +
    // reported). A blob in an unkeyed folder has no key and is skipped.
    const keyCache = new Map<string, Uint8Array | null>();
    const keyFor = async (resident: string): Promise<Uint8Array | null> => {
      if (keyCache.has(resident)) return keyCache.get(resident)!;
      let dek: Uint8Array | null = null;
      // 0.295.2: verify the negative on disk (memoized per folder, so the loop
      // costs at most one probe chain per resident folder).
      if (await this.encryption.recheckFolderKeyOnDisk(resident)) {
        if (this.encryption.isFolderUnlocked(resident) || await this.encryption.tryAutoUnlockFolder(resident)) dek = this.encryption.getFolderKey(resident);
      }
      keyCache.set(resident, dek);
      return dek;
    };
    // Decrypt each bundle, collecting the ones that succeeded; update
    // `lockedSubtrees` + write data.json ONCE at the end instead of per bundle
    // (this used to call unlockBundleAt → saveSettings for every bundle, an
    // O(n) pile of redundant data.json writes on top of the per-bundle import).
    let notes = 0;
    const unlockedBlobs: string[] = [];
    const skippedFolders = new Set<string>();
    for (let i = 0; i < blobs.length; i++) {
      prog?.setMessage(`🔓 Decrypting ${i + 1}/${blobs.length}…`);
      const resident = blobs[i].replace(/\/[^/]*$/, "").replace(/\/+$/, "");
      const dek = await keyFor(resident);
      if (!dek) { skippedFolders.add(resident || "(vault root)"); continue; }
      try { const r = await this.unlockBundleCore(blobs[i], dek); notes += r.notesWritten; unlockedBlobs.push(blobs[i]); }
      catch (e) { console.warn("[Stashpad] vault unlock skipped", blobs[i], e); }
    }
    if (unlockedBlobs.length > 0) {
      const done = new Set(unlockedBlobs);
      this.settings.lockedSubtrees = (this.settings.lockedSubtrees ?? []).filter((e) => !done.has(e.blob));
      await this.saveSettings();
    }
    prog?.hide();
    // Wipe the per-folder DEK copies cached for this batch (hygiene — they're slices).
    for (const k of keyCache.values()) { try { k?.fill(0); } catch { /* */ } }
    const folder = blobs[0].replace(/\/[^/]*$/, "");
    if (notes > 0) this.notifications.show({ message: `Unlocked ${notes} note${notes === 1 ? "" : "s"} across the vault.`, kind: "success", category: "system", folder });
    if (skippedFolders.size > 0) {
      notify(`Skipped ${skippedFolders.size} locked folder${skippedFolders.size === 1 ? "" : "s"} (no key unlocked): ${[...skippedFolders].map((f) => f.split("/").pop() || f).join(", ")}. Open each to unlock it, then run this again.`, 0);
    }
    return notes;
  }

  /** Export an already-locked subtree (`.stashenc`) as a shareable, password-
   *  protected `.stash` — original blob untouched (feedback #4 / Option B). */
  exportLockedSubtree(blobPath: string): Promise<void> { return cmdExportLockedBlob(this, blobPath); }

  /** 0.169.0: "pop out" the Split-note UI into a full tab. Opens a fresh leaf and
   *  injects the live context (the split handlers are closures bound to the source
   *  note, so the tab must be seeded right away; a restored context-less view shows
   *  a "session ended" placeholder). */
  /** 0.193.0: pop the paste-text importer out into a full tab, carrying whatever was
   *  already typed so nothing is lost on the way out of the modal. */
  async openTextImporter(ctx: Omit<ImporterViewContext, "prevLeaf">): Promise<void> {
    // tab-return: n/a — this view owns its own return. `prevLeaf` is handed to
    // the view via setContext and the importer refocuses it on close, so
    // returnToOriginOnClose would be a second, competing listener.
    const prevLeaf = this.app.workspace.getMostRecentLeaf();
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: TEXT_IMPORT_VIEW_TYPE, active: true });
    if (leaf.view instanceof TextImportView) leaf.view.setContext({ ...ctx, prevLeaf });
    this.app.workspace.revealLeaf(leaf);
  }

  /** 0.216.0: same pop-out for the Stashpad desktop-app importer, carrying the
   *  already-loaded files across so they don't have to be dropped again. */
  async openAppImporter(ctx: Omit<AppImporterViewContext, "prevLeaf">): Promise<void> {
    // tab-return: n/a — same as openTextImporter; the view refocuses prevLeaf itself.
    const prevLeaf = this.app.workspace.getMostRecentLeaf();
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: APP_IMPORT_VIEW_TYPE, active: true });
    if (leaf.view instanceof AppImportView) leaf.view.setContext({ ...ctx, prevLeaf });
    this.app.workspace.revealLeaf(leaf);
  }

  async openWorkbench(body: string, cbs: WorkbenchCommandCallbacks, init: Partial<WorkbenchState>): Promise<void> {
    // tab-return: n/a — the workbench view hands focus back itself via prevLeaf
    // in its context (that is what the line below is for).
    const prevLeaf = this.app.workspace.getMostRecentLeaf();
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: WORKBENCH_VIEW_TYPE, active: true });
    if (leaf.view instanceof NoteWorkbenchView) leaf.view.setContext({ body, cbs, init, prevLeaf });
    this.app.workspace.revealLeaf(leaf);
  }

  /** Does `folder` contain (or sit within, or contain) Stashpad notes? This is the
   *  CONTENT-based discriminator for "lock the notes" vs "bundle arbitrary files" — it
   *  deliberately does NOT consult the key registry, because a folder keeps its key after
   *  a raw bundle is decrypted, and key-presence would then mis-route a re-encrypt (gap 2)
   *  and mis-show the Decrypt menu item (gap 1). The `d.startsWith(f + "/")` arm is
   *  protective: if `folder` is an ANCESTOR of a Stashpad folder, treat it as Stashpad so
   *  we never raw-bundle (zip + delete) live Stashpad notes nested inside it. */
  private folderHasStashpadNotes(folder: string): boolean {
    const f = folder.replace(/\/+$/, "");
    return this.discoverStashpadFolders().some((d) => f === d || f.startsWith(d + "/") || d.startsWith(f + "/"));
  }

  private encStamp(): string {
    const d = new Date(); const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  }

  private folderKeyLabelFor(name: string): string {
    const who = (this.settings.authorName || "").trim();
    const initials = who ? who.split(/\s+/).map((w) => w[0]).join("") : (this.settings.authorId || "anon").slice(0, 4);
    return `${this.encStamp()} - ${name} - ${initials}`;
  }

  /** "Encrypt with Stashpad" from the file-explorer folder menu. For a Stashpad folder,
   *  gives it its own password and locks the Stashpad notes inside. For an ARBITRARY
   *  (non-Stashpad) folder, warns via a modal then bundles every file in it into a
   *  single encrypted `.stashenc`, deleting the originals (decrypt all at once). */
  async encryptFolderFromExplorer(folder: string): Promise<void> {
    // 0.142.3: no vault-encryption precondition — giving a folder its own password
    // (setupFolderKey / encryptRawFolder below) is self-contained and can be the
    // FIRST encryption in the vault.
    const name = folder.split("/").pop() || folder;
    // 0.618.0: a secure folder (or a folder inside one) is already encrypted;
    // this path would treat it as a lockable or raw folder.
    const secureAt = this.secureFolderOf(folder);
    if (secureAt) { notify(`“${secureAt.split("/").pop() || secureAt}” is a secure folder: it's always encrypted.`); return; }
    // Nor a folder that CONTAINS one: giving it a key would nest the secure
    // folder's key under it, and bundling would lock its Home into the parent.
    // Only markers whose folder exists: a deleted secure folder's leftover
    // marker must not block encrypting its parent for good (same rule as nestGuard).
    const fClean = folder.replace(/^\/+|\/+$/g, "");
    const inner = this.secureMarkerFolders()
      .filter((m) => this.app.vault.getAbstractFileByPath(m) instanceof TFolder)
      .find((m) => fClean === "" || m.toLowerCase().startsWith(`${fClean.toLowerCase()}/`));
    if (inner) { notify(`“${name}” contains the secure folder “${inner.split("/").pop() || inner}”, so it can't be encrypted as a whole.`); return; }

    // Gap 2: route on CONTENT, not key-presence. A folder previously raw-encrypted then
    // decrypted still owns a key, but it's not a Stashpad-notes folder, so it must route
    // back to the raw path — not the note-locker (which would silently no-op).
    if (this.folderHasStashpadNotes(folder)) { await this.encryptStashpadFolder(folder, name); return; }

    // Already a raw bundle in there? Don't re-bundle — point the user at Decrypt.
    if (await rawFolderBlobIn(this.app, folder)) { notify(`“${name}” is already encrypted as a Stashpad bundle. Use “Decrypt with Stashpad” to open it.`); return; }
    await this.encryptRawFolder(folder, name);
  }

  /** Stashpad-folder branch: own password + lock the notes inside. */
  private async encryptStashpadFolder(folder: string, name: string): Promise<void> {
    if (this.encryption.hasOwnFolderKey(folder)) { if (await this.ensureFolderUnlocked(folder)) await this.lockFolder(folder); return; }
    const label = this.folderKeyLabelFor(name);
    new EncryptionPasswordModal(this.app, {
      mode: "setup", offerKeychain: true, title: `Encrypt “${name}” with Stashpad`,
      intro: "Give this folder its own password. Any Stashpad notes inside it get encrypted under it; you'll re-enter the password to unlock.",
      onSubmit: async ({ next, remember }) => {
        if (!next) return "Enter a password.";
        try { await this.encryption.setupFolderKey(folder, next, label, remember); } catch (e) { return (e as Error).message; }
        const n = await this.lockFolder(folder);
        notify(n > 0 ? `Encrypted ${n} note${n === 1 ? "" : "s"} in “${name}”.` : `“${name}” now has a Stashpad password — notes added here will use it.`);
        this.refreshFolderPanels?.();
        return null;
      },
    }).open();
  }

  /** Non-Stashpad branch: confirm the all-at-once model, then bundle the whole folder.
   *  Reuses an existing folder key if present (gap 2 re-encrypt case) so we don't trip
   *  setupFolderKey's "refuse if key exists" guard. */
  private async encryptRawFolder(folder: string, name: string): Promise<void> {
    const runBundle = async (dek: Uint8Array): Promise<string | null> => {
      const keyId = this.encryption.folderKeyEntry(folder)?.keyId;
      try {
        const r = await lockRawFolder(this.app, folder, dek, keyId, this.encStamp());
        if (r.unpurged.length) notify(`Encrypted “${name}” (${r.fileCount} files) — but ${r.unpurged.length} file(s) changed mid-encrypt and were left in place.`);
        else notify(`Encrypted “${name}” — ${r.fileCount} file(s) bundled into one encrypted file.`);
      } catch (e) { return (e as Error).message; }
      this.refreshFolderPanels?.();
      return null;
    };
    new ConfirmModal(
      this.app,
      `Encrypt “${name}” — non-Stashpad folder`,
      // Gap 3: be explicit that this is NOT Cmd+Z-undoable — the reversal is Decrypt. We
      // hard-delete (not trash) the originals ON PURPOSE so no plaintext copy is left
      // behind in `.trash`, which would defeat the encryption.
      "This isn't a Stashpad folder, so its files can't be locked individually.\nStashpad will bundle EVERY file in this folder into one encrypted file and permanently delete the originals (no copy left in Obsidian's trash — that would defeat encryption).\nThis can't be undone with Cmd+Z; the only way back is “Decrypt with Stashpad” + the password. Continue?",
      "Bundle & encrypt",
      (confirmed: boolean) => {
        if (!confirmed) return;
        // Reuse an existing key (decrypt→re-encrypt cycle); else prompt for a new one.
        if (this.encryption.hasOwnFolderKey(folder)) {
          void (async () => {
            const dek = await this.ensureFolderUnlocked(folder);
            if (!dek) return; // prompts/notices on failure
            const err = await runBundle(dek);
            if (err) notify(err);
          })();
          return;
        }
        const label = this.folderKeyLabelFor(name);
        new EncryptionPasswordModal(this.app, {
          mode: "setup", offerKeychain: true, title: `Encrypt “${name}” with Stashpad`,
          intro: "Set a password for this bundle. You'll re-enter it to decrypt the whole folder.",
          onSubmit: async ({ next, remember }) => {
            if (!next) return "Enter a password.";
            try { await this.encryption.setupFolderKey(folder, next, label, remember); } catch (e) { return (e as Error).message; }
            const dek = this.encryption.getFolderKey(folder);
            if (!dek) return "Couldn't derive the folder key.";
            return await runBundle(dek);
          },
        }).open();
      },
    ).open();
  }

  /** "Decrypt with Stashpad" on a folder holding a raw-folder bundle: unlock the
   *  folder's key, then unzip the bundle back into the folder and remove the blob. */
  async decryptFolderFromExplorer(folder: string): Promise<void> {
    const blob = await rawFolderBlobIn(this.app, folder);
    if (!blob) { notify("No Stashpad bundle found in this folder."); return; }
    const name = folder.split("/").pop() || folder;
    const dek = await this.ensureFolderUnlocked(folder);
    if (!dek) return; // ensureFolderUnlocked prompts/notices on failure
    try {
      const r = await unlockRawFolder(this.app, blob, dek);
      notify(`Decrypted “${name}” — restored ${r.filesWritten} file(s).`);
    } catch (e) { notify(`Couldn't decrypt: ${(e as Error).message}`); }
    this.refreshFolderPanels?.();
  }

  // (keyfile-removal Phase 4 / 0.142.0: per-folder key ROTATION removed. A leaked
  // key is now handled by "Remove encryption" + re-encrypt, not a bespoke rotate
  // pass — see docs/encryption-keyfile-removal-plan.md decision #6. The `.rot`
  // temp machinery, rotation locks, and resumeRotations() went with it.)

  // --- 0.98.29 (Phase 5): encrypted trash (`_deleted/`) ---

  /** Encrypt-delete a subtree into `_deleted/` (recoverable, encrypted) and
   *  permanently remove the plaintext. Returns the blob path, or null on failure. */
  async encryptDeleteSubtree(folder: string, rootId: StashpadId): Promise<string | null> {
    // Per-folder trash keys: encrypt the trash blob under the FOLDER's key (or the
    // vault DEK as fallback) and stamp its keyId into the sidecar so restore can
    // resolve the right key — even for hidden-origin deletes.
    const dek = await this.ensureFolderUnlocked(folder);
    if (!dek) return null;
    try {
      // Plugin runtime (not a workflow script) — Date is available.
      const deletedAt = new Date().toISOString();
      // "Encrypt trash filenames" hides the trash blob's name/origin even when
      // the general hide-locked-titles setting is off. This folder's
      // trashEncryptFilenames pref takes precedence over the globals.
      const _trFp = (this.settings.folderEncPrefs ?? {})[folder.replace(/\/+$/, "")] ?? {};
      const hideTitle = (_trFp.trashEncryptFilenames ?? false) || (this.settings.encryptTrashFilenames ?? false); // 0.137.1: global hideLockedTitles removed
      const keyId = this.encryption.folderKeyEntry(folder)?.keyId; // undefined ⇒ vault-keyed
      // 0.137.0 (per-folder trash): the blob lands in THIS folder's own trash/
      // subfolder instead of the vault-level _deleted/ (which stays readable
      // for legacy blobs until they're restored or migrated).
      const r = await deleteEncryptSubtree(this.app, folder, rootId, dek, deletedAt, hideTitle, keyId, trashSubfolderOf(folder), this.settings.encryptCompanionExts ?? []);
      this.pendingEncBlobs.add(r.blobPath); // fast-state index
      // 0.138.0: secure-deleted → no longer plaintext, so off the watchlist.
      this.unwatchReEncrypt(folder, rootId);
      await this.saveSettings();
      if (r.unpurged.length > 0) {
        notify(`⚠️ Sent to encrypted trash, but ${r.unpurged.length} file${r.unpurged.length === 1 ? " is" : "s are"} still in plaintext (couldn't be removed or changed during the delete):\n${r.unpurged.join("\n")}`, 0);
      }
      return r.blobPath;
    } catch (e) {
      console.warn("[Stashpad] encrypt-delete failed", e);
      notify(`Couldn't encrypt-delete: ${(e as Error).message}`, 0);
      return null;
    }
  }

  /** DEFAULT (encryption-off) delete → Stashpad's own per-folder `trash/` as an
   *  UNENCRYPTED `.stashpack` bundle, recoverable from the Trash view. Returns the
   *  bundle path, or null on failure (plaintext kept intact). 0.145.0 */
  async plaintextDeleteSubtree(folder: string, rootId: StashpadId): Promise<string | null> {
    try {
      const deletedAt = new Date().toISOString();
      const r = await deletePlaintextSubtree(this.app, folder, rootId, deletedAt, trashSubfolderOf(folder), this.settings.encryptCompanionExts ?? []);
      this.unwatchReEncrypt(folder, rootId); // no longer in the folder
      if (r.unpurged.length > 0) {
        notify(`⚠️ Sent to trash, but ${r.unpurged.length} file${r.unpurged.length === 1 ? " is" : "s are"} still in place (couldn't be removed or changed during the delete):\n${r.unpurged.join("\n")}`, 0);
      }
      return r.blobPath;
    } catch (e) {
      console.warn("[Stashpad] plaintext trash delete failed", e);
      notify(`Couldn't delete to trash: ${(e as Error).message}`, 0);
      return null;
    }
  }

  /** List plaintext trash bundles (`.stashpack`) across per-folder trash dirs, with
   *  their sidecar meta — for the Trash view. Independent of encryption being
   *  configured (these need no key). 0.145.0 */
  async listPlaintextTrash(): Promise<Array<{ blob: string; meta: DeletedMeta | null }>> {
    const blobs = await listPlaintextTrashBundles(this.app, this.trashSubfolderDirs());
    const out: Array<{ blob: string; meta: DeletedMeta | null }> = [];
    for (const b of blobs) out.push({ blob: b, meta: await readDeletedMeta(this.app, b) });
    return out;
  }

  /** Restore an encrypted-deleted blob back into its original folder. */
  async restoreDeletedAt(blobPath: string, opts: { silent?: boolean } = {}): Promise<boolean> {
    const meta = await readDeletedMeta(this.app, blobPath);
    // Plaintext trash bundle (default encryption-off delete): no key, no decrypt.
    // Detected by extension (authoritative) with meta.encrypted as a cross-check.
    if (blobPath.endsWith(`.${STASHPACK_EXT}`) || meta?.encrypted === false) {
      try {
        // Existing ids from DISK frontmatter (cache lags after restore churn), same
        // as the encrypted path — prevents importStashZip re-pinning a child to ROOT.
        const destGuess = await deletedRestoreDest(this.app, blobPath, meta);
        // 0.517.7: via idsInFolder (same disk scan, up to 8 reads requested at once; still serial on desktop).
        const existing = await this.idsInFolder(destGuess);
        const r = await restorePlaintextDeleted(this.app, blobPath, existing, this.stashpadFolderTest(), this.foldContainerForTrashBlob(blobPath, meta, destGuess));
        this.pendingEncBlobs.delete(blobPath);
        try { await this.newLog().append({ type: "restore", id: meta?.rootId || ROOT_ID, payload: { to: r.restoredTo, from: "trash", encrypted: false } }); } catch { /* log best-effort */ }
        // 0.211.6 (L3): an incomplete restore KEEPS the bundle, so say so — the user
        // needs to know the trash item is still there and why, rather than reading a
        // plain success toast and assuming everything came back.
        if (!opts.silent) this.notifications.show({
          message: r.bundleKept
            ? `Restored ${r.notesWritten} note${r.notesWritten === 1 ? "" : "s"} to “${r.restoredTo.split("/").pop()}”, but ${r.warnings.length || "some"} couldn't be restored — the trash item was KEPT so you can try again.`
            : `Restored ${r.notesWritten} note${r.notesWritten === 1 ? "" : "s"} to “${r.restoredTo.split("/").pop()}”.`,
          kind: r.bundleKept ? "warning" : "success",
          category: "system", folder: r.restoredTo,
          open: { folder: r.restoredTo, button: "Go to folder" },
        });
        return true;
      } catch (e) {
        console.warn("[Stashpad] restore plaintext trash failed", e);
        notify(`Couldn't restore: ${(e as Error).message}`, 0);
        return false;
      }
    }
    // Per-folder trash keys: resolve the key this blob was encrypted under via its
    // sidecar keyId (the owning folder's key); else the vault DEK (legacy/vault-keyed).
    // 0.143.0: per-folder only — resolve the key this blob was encrypted under via
    // its sidecar keyId (the owning folder's key). A blob with no keyId is a legacy
    // vault-keyed blob and can no longer be resolved.
    let dek: Uint8Array | null = null;
    if (meta?.keyId) {
      const owner = this.encryption.folderPathByKeyId(meta.keyId);
      dek = owner ? await this.ensureFolderUnlocked(owner) : null;
    }
    if (!dek) { if (!opts.silent) notify("Couldn't unlock the folder key this trashed note was encrypted with."); return false; }
    // Backfill blobs are raw `.trash/` zips, not Stashpad bundles — different
    // restore path (plain unzip back into `.trash/`).
    if (meta?.kind === "rawtrash") {
      try {
        const r = await restoreRawTrash(this.app, blobPath, dek);
        this.pendingEncBlobs.delete(blobPath);
        if (!opts.silent) this.notifications.show({ message: `Restored ${r.filesWritten} file${r.filesWritten === 1 ? "" : "s"} to Obsidian's trash (${OBSIDIAN_TRASH_DIR}/).`, kind: "success", category: "system", folder: "" });
        return true;
      } catch (e) {
        console.warn("[Stashpad] trash-backfill restore failed", e);
        notify(`Couldn't restore: ${(e as Error).message}`, 0);
        return false;
      }
    }
    try {
      // Sanitized; decrypts the origin for hidden-title deletes; throws (blob
      // kept) when a trash blob's origin is unknowable instead of dumping
      // plaintext into `_deleted/`.
      const dest = await deletedRestoreDest(this.app, blobPath, meta, dek);
      // Existing ids from DISK frontmatter, not metadataCache — the cache lags
      // after lock/restore churn, and a stale miss makes importStashZip re-pin
      // a restored child to ROOT. 0.517.7: via idsInFolder (up to 8 reads requested at once; still serial on desktop).
      const existing = await this.idsInFolder(dest);
      const r = await restoreDeleted(this.app, blobPath, dek, existing, this.stashpadFolderTest());
      this.pendingEncBlobs.delete(blobPath);
      try { await this.newLog().append({ type: "restore", id: meta?.rootId || ROOT_ID, payload: { to: r.restoredTo, from: "trash", encrypted: true } }); } catch { /* log best-effort */ }
      // 0.138.0: restore-from-trash counts as an unlock (user decision) — the
      // note WAS encrypted and is plaintext again. Sidecar carries the identity.
      if (meta?.rootId) {
        this.watchReEncrypt({ folder: r.restoredTo, rootId: meta.rootId, title: meta.title || "", count: meta.count ?? r.notesWritten, via: "restore" });
        await this.saveSettings();
      }
      if (!opts.silent) this.notifications.show({ message: `Restored ${r.notesWritten} note${r.notesWritten === 1 ? "" : "s"} to “${r.restoredTo.split("/").pop()}”.`, kind: "success", category: "system", folder: r.restoredTo, open: { folder: r.restoredTo, button: "Go to folder" } });
      return true;
    } catch (e) {
      console.warn("[Stashpad] restore-from-trash failed", e);
      notify(`Couldn't restore: ${(e as Error).message}`, 0);
      return false;
    }
  }

  /** Permanently delete one encrypted-trash item (blob + sidecar). Irreversible
   *  — no decrypt. The caller MUST confirm first. Returns true on success. */
  async purgeDeletedAt(blobPath: string): Promise<boolean> {
    try {
      await purgeDeletedBlob(this.app, blobPath);
      this.pendingEncBlobs.delete(blobPath);
      return true;
    } catch (e) {
      console.warn("[Stashpad] purge-from-trash failed", blobPath, e);
      notify(`Couldn't delete: ${(e as Error).message}`, 0);
      return false;
    }
  }

  /** Permanently delete EVERY live locked `.stashenc` bundle (+ sidecar) WITHOUT
   *  decrypting — the notes inside are gone for good. Backs "Remove encryption →
   *  Delete locked content" for when the password is lost. Excludes `_deleted/`
   *  trash (that's handled separately). Caller MUST confirm. Returns the count. */
  async purgeAllLockedContent(): Promise<number> {
    // 0.140.1: was `_deleted`-only — per-folder `<folder>/trash/` blobs slipped
    // through and got IRREVERSIBLY PURGED even though the trash has its own
    // decrypt-vs-discard step. Use the trash-aware predicate.
    const isTrash = (p: string): boolean => this.isTrashBlobPath(p);
    const blobs = new Set<string>();
    for (const f of this.app.vault.getFiles()) if (f.extension === "stashenc" && !isTrash(f.path)) blobs.add(f.path);
    for (const p of this.pendingEncBlobs) if (!isTrash(p)) blobs.add(p);
    let n = 0;
    for (const b of blobs) {
      try { await purgeDeletedBlob(this.app, b); this.pendingEncBlobs.delete(b); n++; }
      catch (e) { console.warn("[Stashpad] purge locked content failed", b, e); }
    }
    this.settings.lockedSubtrees = (this.settings.lockedSubtrees ?? []).filter((e) => !blobs.has(e.blob));
    await this.saveSettings();
    return n;
  }

  /** 0.126.3: list Stashpad-origin notes sitting UNENCRYPTED in Obsidian's
   *  `.trash/` (where plain deletes go when "Encrypt items sent to trash" is
   *  off). Heuristic: a markdown file whose frontmatter carries both `id` and
   *  `parent` (Stashpad's reserved keys). Read via the adapter since `.trash` is
   *  not indexed by the metadata cache. */
  async listRawTrashStashpadNotes(): Promise<Array<{ path: string; name: string; title: string; mtime: number }>> {
    const dir = OBSIDIAN_TRASH_DIR;
    const out: Array<{ path: string; name: string; title: string; mtime: number }> = [];
    try {
      if (!(await this.app.vault.adapter.exists(dir))) return out;
      const listing = await this.app.vault.adapter.list(dir);
      for (const p of listing.files) {
        if (!p.endsWith(".md")) continue;
        let content = "";
        try { content = await this.app.vault.adapter.read(p); } catch { continue; }
        const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
        if (!fmMatch) continue;
        const fm = fmMatch[1];
        if (!/^id:\s*\S/m.test(fm) || !/^parent:\s*/m.test(fm)) continue; // Stashpad-origin heuristic
        const base = p.split("/").pop() || p;
        const title = titleFromBasename(base.replace(/\.md$/, "")).trim() || base;
        let mtime = 0;
        try { mtime = (await this.app.vault.adapter.stat(p))?.mtime ?? 0; } catch { /* ignore */ }
        out.push({ path: p, name: base, title, mtime });
      }
    } catch { /* ignore */ }
    return out;
  }

  /** Restore one raw-trash note back into the default Stashpad folder. Origin
   *  folder isn't recorded on disk, so this is best-effort: the note keeps its
   *  `id`/`parent` frontmatter, so the tree re-nests it under its parent if that
   *  parent lives in the default folder; otherwise it lands at the folder root
   *  (recoverable, never lost). */
  async restoreRawTrashNote(path: string): Promise<boolean> {
    const dest = (this.settings.folder || "Stashpad").trim().replace(/^\/+|\/+$/g, "") || "Stashpad";
    const base = path.split("/").pop() || path;
    try {
      if (!(await this.app.vault.adapter.exists(dest))) { try { await this.app.vault.createFolder(dest); } catch { /* exists race */ } }
      let target = `${dest}/${base}`;
      if (await this.app.vault.adapter.exists(target)) target = `${dest}/${base.replace(/\.md$/, "")}-restored-${Date.now()}.md`;
      await this.app.vault.adapter.rename(path, target);
      this.notifications.show({ message: `Restored "${base}" to ${dest}/. If its parent lives in another folder, move it from there.`, kind: "success", category: "system", folder: dest, open: { folder: dest, button: "Go to folder" } });
      return true;
    } catch (e) {
      notify(`Couldn't restore: ${(e as Error).message}`);
      return false;
    }
  }

  /** 0.129.0: plain (unencrypted) Stashpad notes living in an archive folder —
   *  the ones the "All archived" view was missing (it only showed locked
   *  subtrees). Markdown files under `folder` whose frontmatter carries an `id`. */
  archivedPlainNotesIn(folder: string): TFile[] {
    const clean = folder.replace(/\/+$/, "");
    const prefix = clean + "/";
    const out: TFile[] = [];
    for (const f of this.app.vault.getMarkdownFiles()) {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (!(dir === clean || dir.startsWith(prefix))) continue;
      const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
      if (typeof id === "string" && id) out.push(f);
    }
    return out;
  }

  /** Un-archive a plain note: move it out of the archive folder into the default
   *  Stashpad folder. Borrows restoreRawTrashNote's best-effort approach — the
   *  note keeps its id/parent, so the tree re-nests it under its parent if that
   *  parent is in the default folder; else it lands at the folder root. */
  async unarchiveNote(file: TFile): Promise<boolean> {
    // 0.136.0: a note in `X/archive/...` un-archives back to X (its own folder),
    // not the global default. Legacy dedicated-archive notes (no /archive
    // segment) still fall back to the default folder — their origin is unknown.
    const dir = (file.parent?.path ?? "").replace(/\/+$/, "");
    const segs = dir.split("/");
    const archIdx = segs.indexOf("archive");
    const dest = archIdx > 0
      ? segs.slice(0, archIdx).join("/")
      : ((this.settings.folder || "Stashpad").trim().replace(/^\/+|\/+$/g, "") || "Stashpad");
    if ((file.parent?.path ?? "") === dest) { notify("Already in the default folder."); return false; }
    try {
      if (!(await this.app.vault.adapter.exists(dest))) { try { await this.app.vault.createFolder(dest); } catch { /* race */ } }
      let target = `${dest}/${file.name}`;
      if (await this.app.vault.adapter.exists(target)) target = `${dest}/${file.basename}-restored-${Date.now()}.md`;
      await this.app.fileManager.renameFile(file, target);
      this.notifications.show({ message: `Un-archived "${file.basename}" to ${dest}/.`, kind: "success", category: "system", folder: dest });
      return true;
    } catch (e) {
      notify(`Couldn't un-archive: ${(e as Error).message}`);
      return false;
    }
  }

  /** Every per-folder trash/ subfolder (0.137.0) — the extra dirs the
   *  encrypted-trash listing unions with the legacy _deleted/. */
  trashSubfolderDirs(): string[] {
    return this.discoverStashpadFolders().map((f) => trashSubfolderOf(f));
  }

  /** 0.558.0: a trash item that came from a FOLDED folder (it sits in
   *  `<dest>/trash/from-<name>/` and its sidecar names the old folder) restores
   *  under that fold's container note, where the rest of the folder went —
   *  not at the destination's top level. Null for any other trash item. */
  foldContainerForTrashBlob(blobPath: string, meta: DeletedMeta | null, dest: string): StashpadId | null {
    const dir = blobPath.replace(/\/[^/]*$/, "");
    if (perFolderTrashDirOf(dir) === dir) return null; // not in a from-* subfolder
    const map = this.settings.foldedFolders ?? {};
    const key = (meta?.originalFolder ?? "").replace(/\/+$/, "");
    // Own keys only — the sidecar is editable plaintext.
    const fold = key && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
    if (!fold || fold.into !== dest.replace(/\/+$/, "")) return null;
    return this.resolveNoteFileInFolder(fold.into, fold.containerId) ? fold.containerId : null;
  }

  /** List the encrypted-trash contents (blob path + sidecar metadata). */
  async listDeletedTrash(): Promise<Array<{ blob: string; meta: DeletedMeta | null }>> {
    const blobs = await listDeletedBlobs(this.app, this.trashSubfolderDirs());
    const out: Array<{ blob: string; meta: DeletedMeta | null }> = [];
    for (const b of blobs) out.push({ blob: b, meta: await readDeletedMeta(this.app, b) });
    return out;
  }

  /** v2: restore EVERY encrypted-trash note back to its origin folder.
   *  (The old `scopeFolder` filter was dropped: no caller passed it, and it
   *  matched plaintext `originalFolder` — silently skipping hidden-title items
   *  whose origin lives only in `originalFolderEnc`.) */
  async restoreAllTrash(): Promise<number> {
    // 0.143.0: per-folder only — restoreDeletedAt unlocks each blob's owning folder
    // key on demand (and skips any it can't), so no vault-wide unlock gate here.
    // 0.145.0: include plaintext trash bundles (no key needed) so "Restore all"
    // doesn't silently skip default (encryption-off) deletes.
    const items = [...await this.listDeletedTrash(), ...await this.listPlaintextTrash()];
    if (items.length === 0) { notify("Nothing to restore."); return 0; }
    const prog = items.length > 3 ? notify("", 0) : null;
    let count = 0;
    for (let i = 0; i < items.length; i++) {
      prog?.setMessage(`🔓 Restoring ${i + 1}/${items.length}…`);
      try { if (await this.restoreDeletedAt(items[i].blob, { silent: true })) count++; }
      catch (e) { console.warn("[Stashpad] restore-all skipped", items[i].blob, e); }
    }
    prog?.hide();
    if (count > 0) this.notifications.show({ message: `Restored ${count} note${count === 1 ? "" : "s"} from encrypted trash.`, kind: "success", category: "system", folder: "" });
    return count;
  }

  // (0.143.0: encryptExistingTrash — the vault-DEK sweep of Obsidian's plaintext
  // `.trash/` into one encrypted blob — is removed. Encryption is per-folder now;
  // there is no vault key to encrypt the shared `.trash/` under. Per-folder trash
  // encryption (a keyed folder's deletes) is unchanged.)

  /** Open the recoverable Trash TAB. Unified across all folders — lists both
   *  plaintext (`.trash/`) and encrypted (`_deleted/`) deleted notes — so it no
   *  longer requires encryption to be set up. (The `_` arg keeps the old
   *  per-folder call sites working; the tab groups by origin folder anyway.) */
  openEncryptedTrash(_scopeFolder?: string): void {
    void openTrashView(this);
  }

  /** Open a picker over the encrypted trash; restore the chosen note in place. */
  async openRestoreTrashPicker(): Promise<void> {
    await this.encryption.whenKeysReady();  // 0.294.0 (perf): index is deferred; don't read it half-built
    // 0.295.2: re-walk once before believing "no keys at all".
    if (!(await this.encryption.isConfiguredRechecked())) { notify("Set up encryption first (Settings → Stashpad → Encryption)."); return; }
    const items = await this.listDeletedTrash();
    if (items.length === 0) { notify("Encrypted trash is empty."); return; }
    const entries = items.map(({ blob, meta }) => ({
      blob,
      label: meta?.title || blob.split("/").pop()?.replace(/\.stashenc$/, "") || "Locked note",
      folder: meta?.originalFolder || "(unknown)",
    }));
    new DeletedTrashSuggestModal(this.app, entries, (blob) => { void this.restoreDeletedAt(blob); }).open();
  }

  // --- 0.98.25 (Phase 4): archive folders — auto-encrypt notes moved in ---

  /** 0.136.0 (per-folder archive): "is this an archive?" now means "is this a
   *  folder's `archive/` subfolder (or inside one)?". The legacy dedicated
   *  archive-folder model (archiveFolders[] ∪ folderEncPrefs[f].archive) is
   *  still honored DURING the transition so un-migrated vaults keep their
   *  search exclusion + icons until the one-time migration has run. */
  isArchiveFolder(folder: string): boolean {
    const cleaned = folder.replace(/\/+$/, "");
    if (isArchiveSubfolderPath(cleaned)) return true;
    if ((this.settings.archiveFolders ?? []).includes(cleaned)) return true;
    return !!(this.settings.folderEncPrefs ?? {})[cleaned]?.archive;
  }

  /** 0.134.4 (B1): the ONE resolver for "does archiving into `folder` encrypt?".
   *  Both the move-in sweep and the Move-to-archive command must use this —
   *  they previously had opposite defaults (sweep `?? true`, command `?? false`),
   *  so a drag encrypted while the command moved plaintext. Default is PLAINTEXT;
   *  encryption is opt-in per folder via "Encrypt archived notes". */
  archiveEncryptFor(folder: string): boolean {
    let cleaned = folder.replace(/\/+$/, "");
    // 0.136.0: when handed an `X/archive` subfolder path (the move-in sweep
    // does), the pref lives on the PARENT folder X.
    if (cleaned.endsWith("/archive")) cleaned = cleaned.slice(0, -"/archive".length);
    return (this.settings.folderEncPrefs ?? {})[cleaned]?.archiveEncryptContent ?? false;
  }

  /** 0.136.0: ONE-TIME migration to per-folder archive subfolders ("Option D"
   *  phase 1, docs/archive-trash-subfolders-plan.md, migration option b).
   *  Each legacy dedicated archive folder F becomes a normal folder again; its
   *  plain notes move into F's OWN `archive/` subfolder. Locked `.stashenc`
   *  blobs stay where they are (the lockedSubtrees registry paths must not
   *  break; they remain visible in the aggregated views). Legacy folders keep
   *  auto-encrypt semantics: archiveEncryptContent is stamped TRUE when unset
   *  (they were created under the encrypt-on-arrival regime). Persistent
   *  notice + a log entry per folder, then the legacy settings are cleared. */
  /** True while the one-time archive migration is moving files — gates the
   *  auto-encrypt sweep (its rename events must not look like new arrivals). */
  private archiveMigrationInFlight = false;

  /** 0.527.0: one-time quoting sweep for bare all-digit note ids.
   *
   *  `id: 1234567` / `parent: 42` are YAML numbers. Every reader now accepts
   *  either form (readId / sameId), so this is tidying, not a fix: it stores
   *  those values as text so older bundles, other devices and other tools see
   *  a string. Only `id` and `parent`, only in Stashpad folders (direct
   *  children, same scope as the tree), only values the cache already holds
   *  as numbers, and the value itself never changes (numeric-id-quote.ts).
   *
   *  Not gated by the maintenance window: that window's scope rule is
   *  "derived data only, never a note write", and this writes notes. It is
   *  instead cheap when there is nothing to do (cache reads only, no file IO,
   *  no writes), paced at 50ms per actual write, and runs once.
   *
   *  Runs only after the metadata cache has resolved, so an unparsed file is
   *  not mistaken for "nothing to quote" and then never revisited. 0.528.3:
   *  the done flag is set only when failed === 0 ("unsafe" notes are
   *  permanent skips and count as handled). A partial run (failed > 0)
   *  stores numericIdQuoteSweepLastRun instead and is retried by the
   *  scheduler at most every 7 days. Counts + complete/partial are logged. */
  private numericIdQuoteSweepInFlight = false;
  /** 0.528.2: startup trigger for the sweep. Waits for the metadata cache's
   *  initial index ('resolved'), then 2 more minutes, so a sync service has
   *  time to finish downloading notes before we write any (conflict copies).
   *  On mobile it also waits until the app is in the foreground. Unload
   *  cancels it; a cancelled or never-fired sweep runs on a later session,
   *  because the done flag is only set by a completed run. */
  private numericIdSweepScheduled = false;
  private numericIdSweepCancelled = false;
  private numericIdSweepTimer: number | null = null;
  private scheduleNumericIdQuoteSweep(): void {
    if (this.settings.numericIdQuoteSweepDone || this.numericIdSweepScheduled || this.numericIdSweepCancelled) return;
    // 0.528.3: a partial run (failed > 0) retries at most every 7 days.
    const last = Date.parse(this.settings.numericIdQuoteSweepLastRun ?? "");
    if (Number.isFinite(last) && Date.now() - last < 7 * 24 * 60 * 60 * 1000) return;
    this.numericIdSweepScheduled = true;
    const fire = (): void => {
      if (this.numericIdSweepCancelled) return;
      if (Platform.isMobile && document.visibilityState !== "visible") {
        let waiting = true;
        this.registerDomEvent(document, "visibilitychange", () => {
          if (!waiting || document.visibilityState !== "visible" || this.numericIdSweepCancelled) return;
          waiting = false;
          void this.runNumericIdQuoteSweepOnce();
        });
        return;
      }
      void this.runNumericIdQuoteSweepOnce();
    };
    const afterResolved = (): void => {
      if (this.numericIdSweepCancelled) return;
      this.numericIdSweepTimer = window.setTimeout(() => { this.numericIdSweepTimer = null; fire(); }, 2 * 60 * 1000);
    };
    // 0.531.2: this used to test `metadataCache.resolved`, a field Obsidian
    // doesn't have, so it never waited — the sweep simply ran 2 min after
    // layout-ready. Now it really waits for the initial index (no cap: the
    // sweep writes frontmatter and must not run on a partial index).
    this.whenVaultIndexed(afterResolved, null);
  }
  async runNumericIdQuoteSweepOnce(): Promise<{ scanned: number; quoted: number; unsafe: number; failed: number } | null> {
    if (this.settings.numericIdQuoteSweepDone || this.numericIdQuoteSweepInFlight) return null;
    // 0.531.2: same fix as scheduleNumericIdQuoteSweep — a manual run mid-index
    // defers until the index is complete instead of scanning unparsed notes.
    if (this.vaultIndexing()) {
      this.whenVaultIndexed(() => { void this.runNumericIdQuoteSweepOnce(); }, null);
      return null;
    }
    this.numericIdQuoteSweepInFlight = true;
    let scanned = 0, quoted = 0, unsafe = 0, failed = 0;
    const unsafePaths: string[] = [];
    try {
      const { quoteNumericIdsInFile } = await import("./numeric-id-quote");
      const folders = new Set(this.discoverStashpadFolders().map((f) => f.replace(/\/+$/, "")));
      for (const f of this.app.vault.getMarkdownFiles()) {
        // 0.528.2: plugin unloaded mid-run → stop; done flag stays unset, so it resumes next session.
        if (this.numericIdSweepCancelled) return null;
        const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
        if (!folders.has(dir)) continue;
        scanned++;
        const r = await quoteNumericIdsInFile(this.app, f);
        if (r === "none") continue;
        if (r === "quoted") quoted++;
        else if (r === "unsafe") { unsafe++; if (unsafePaths.length < 50) unsafePaths.push(f.path); }
        else failed++;
        await new Promise((res) => window.setTimeout(res, 50));
      }
      // 0.528.3: complete only when nothing failed; unsafe notes are permanent skips.
      const complete = failed === 0;
      if (complete) this.settings.numericIdQuoteSweepDone = true;
      else this.settings.numericIdQuoteSweepLastRun = new Date().toISOString();
      await this.saveSettings();
      void this.newLog().append({
        type: "id_maintenance", id: "",
        payload: { what: "quote-numeric-ids", trigger: "one-time-sweep", scanned, quoted, unsafe, failed, folders: folders.size, complete,
          unsafePaths, unsafeMore: Math.max(0, unsafe - unsafePaths.length) },
      });
      return { scanned, quoted, unsafe, failed };
    } catch (e) {
      console.warn("[Stashpad] numeric-id quoting sweep failed (ids still work unquoted)", e);
      return null;
    } finally {
      this.numericIdQuoteSweepInFlight = false;
    }
  }

  async migrateArchiveFoldersToSubfolders(): Promise<void> {
    if (this.settings.migratedArchiveToSubfolders) return;
    this.archiveMigrationInFlight = true;
    try {
      await this.migrateArchiveFoldersToSubfoldersInner();
    } finally {
      // Keep the gate up through the sweep's 1800ms settle window — rename
      // events fired by the last migration move are still queued when the
      // inner function returns.
      window.setTimeout(() => { this.archiveMigrationInFlight = false; }, 4000);
    }
  }

  private async migrateArchiveFoldersToSubfoldersInner(): Promise<void> {
    const legacy = new Set<string>((this.settings.archiveFolders ?? []).map((f) => f.replace(/\/+$/, "")));
    for (const [f, p] of Object.entries(this.settings.folderEncPrefs ?? {})) if (p?.archive) legacy.add(f.replace(/\/+$/, ""));
    const log = this.newLog();
    const lines: string[] = [];
    let totalFailed = 0;
    // Recovery journal: every planned + completed move, persisted BEFORE the
    // settings flip so a crash mid-migration leaves a trail to restore from.
    const journal: Array<{ folder: string; from: string; to: string; ok: boolean }> = [];
    const journalPath = `${this.pluginPrivatePath()}/archive-migration-journal.json`;
    const writeJournal = async () => {
      try { await this.app.vault.adapter.write(journalPath, JSON.stringify({ ts: new Date().toISOString(), moves: journal }, null, 1)); } catch { /* best-effort */ }
    };
    for (const folder of [...legacy].sort()) {
      const tf = this.app.vault.getAbstractFileByPath(folder);
      if (!(tf instanceof TFolder)) continue; // zombie entry — nothing to move
      const dest = archiveSubfolderOf(folder);
      try { if (!(await this.app.vault.adapter.exists(dest))) await this.app.vault.createFolder(dest); } catch { /* race */ }
      let moved = 0, failed = 0;
      // Direct .md children only: locked blobs + reserved subfolders stay put,
      // and nested subfolders are their own Stashpad folders.
      for (const child of [...tf.children]) {
        if (!(child instanceof TFile) || child.extension !== "md") continue;
        // Keep the folder's HOME note (id: root) — archiving it would destroy
        // the folder's identity as a Stashpad folder (caught in live testing).
        // Read the id from DISK: at layout-ready+5s the metadataCache can still
        // be cold (big vault / network drive), and a cold cache would return
        // undefined for the home note and let it be moved.
        let fmId: unknown;
        try { fmId = splitFrontmatter(await this.app.vault.read(child)).fm.id; }
        catch { failed++; totalFailed++; continue; } // unreadable → leave in place
        if (fmId === ROOT_ID) continue;
        let to = `${dest}/${child.name}`;
        const from = child.path;
        try {
          for (let n = 1; await this.app.vault.adapter.exists(to); n++) to = `${dest}/${child.basename}-${n}.md`;
          journal.push({ folder, from, to, ok: false });
          await this.app.fileManager.renameFile(child, to);
          // Verify the move actually landed (the 0.79.21 import lesson: a
          // silently-failed rename must never be counted as done).
          if (!(this.app.vault.getAbstractFileByPath(to) instanceof TFile)) throw new Error("rename did not land");
          journal[journal.length - 1].ok = true;
          moved++;
        } catch (e) { failed++; totalFailed++; console.warn("[Stashpad] archive migration move failed", from, e); }
      }
      await writeJournal();
      // Do NOT stamp archiveEncryptContent — since 0.134.4 the effective
      // default for these folders is already plaintext, and stamping TRUE made
      // the migration's own moves trigger the auto-encrypt sweep, silently
      // encrypting every previously-plaintext archived note (caught in live
      // testing — a data-loss-grade surprise). Encryption stays opt-in.
      // De-flag prefs.archive only when THIS folder migrated cleanly — a folder
      // marked only via the pref must stay in the retry set otherwise.
      if (failed === 0) {
        const prefs = { ...(this.settings.folderEncPrefs ?? {}) };
        const cur = { ...(prefs[folder] ?? {}) };
        delete cur.archive;
        prefs[folder] = cur;
        this.settings.folderEncPrefs = prefs;
      }
      lines.push(`"${folder}": ${moved} note${moved === 1 ? "" : "s"} → ${dest}/${failed ? ` (${failed} failed — left in place)` : ""}`);
      void log.append({ type: "archive_migration", id: "", payload: { folder, dest, moved, failed } as Record<string, unknown> });
    }
    // Only finalize when EVERY move landed. On any failure the legacy settings
    // stay put and the marker stays false, so the next launch retries the
    // leftovers (already-moved notes are gone from the root, so a retry is a
    // no-op for them). No data is ever deleted either way — a failed move
    // leaves the note exactly where it was.
    if (totalFailed === 0) {
      this.settings.archiveFolders = [];
      this.settings.defaultArchiveFolder = undefined;
      this.settings.migratedArchiveToSubfolders = true;
      await this.saveSettings();
    } else {
      await this.saveSettings(); // persist any prefs.archive de-flags that DID complete
      notify(`Stashpad archive update: ${totalFailed} note${totalFailed === 1 ? "" : "s"} couldn't be moved (see the developer console). Nothing was deleted — the migration will retry on the next launch. A recovery journal of every move is at ${this.pluginPrivatePath()}/archive-migration-journal.json.`, 0);
    }
    if (lines.length) {
      notify(`Stashpad archive update: dedicated archive folders are now regular folders — archived notes moved into each folder's own "archive/" subfolder.\n\n${lines.join("\n")}\n\nFind everything in the aggregated Archived view. (This notice stays until dismissed.)`, 0);
    }
  }

  /** 0.137.0: ONE-TIME migration of the vault-level encrypted trash into
   *  per-folder `trash/` subfolders. Conservative by design: ONLY `deleted`
   *  blobs whose sidecar names a plaintext origin folder that still exists
   *  move to `<origin>/trash/`; everything else (rawtrash/rawfolder backfills,
   *  hidden-origin sidecars, unreadable sidecars, missing folders) STAYS in
   *  `_deleted/`, which remains fully listed/restorable forever. Copy →
   *  byte-verify → remove, via the adapter (no vault events, so no sweep or
   *  import interactions). Journal + retry like the archive migration. */
  async migrateDeletedToTrashSubfolders(): Promise<void> {
    if (this.settings.migratedTrashToSubfolders) return;
    const a = this.app.vault.adapter;
    const log = this.newLog();
    let moved = 0, left = 0, failed = 0;
    const journal: Array<{ from: string; to: string; ok: boolean }> = [];
    const journalPath = `${this.pluginPrivatePath()}/trash-migration-journal.json`;
    try {
      const blobs = await listDeletedBlobs(this.app); // legacy _deleted/ only
      for (const blob of blobs) {
        const meta = await readDeletedMeta(this.app, blob);
        const origin = (meta?.kind === "deleted" && meta.originalFolder) ? meta.originalFolder.replace(/\/+$/, "") : "";
        if (!origin || !(this.app.vault.getAbstractFileByPath(origin) instanceof TFolder)) { left++; continue; }
        const destDir = trashSubfolderOf(origin);
        try {
          if (!(await a.exists(destDir))) await a.mkdir(destDir);
          const name = blob.split("/").pop()!;
          let to = `${destDir}/${name}`;
          for (let n = 1; await a.exists(to); n++) to = `${destDir}/${name.replace(/\.stashenc$/, "")} (${n}).stashenc`;
          journal.push({ from: blob, to, ok: false });
          // blob: copy → verify bytes → remove
          const bytes = new Uint8Array(await a.readBinary(blob));
          await a.writeBinary(to, bytes.slice().buffer as ArrayBuffer);
          // 0.140.1: FULL byte-compare before removing the only copy — a
          // same-length corruption (flaky network drive) passed the old
          // length-only check → AEAD-unrestorable blob, permanent loss.
          const back = new Uint8Array(await a.readBinary(to));
          if (back.length !== bytes.length) throw new Error("copy verify failed (length)");
          for (let i = 0; i < bytes.length; i++) if (back[i] !== bytes[i]) throw new Error("copy verify failed (content)");
          // sidecar FIRST, and verify it too — a truncated sidecar loses keyId/
          // originalFolderEnc → folder-keyed blob unrestorable. Copy+verify the
          // sidecar and remove the blob LAST (crash → harmless duplicate, never
          // a sidecar-less orphan in _deleted/).
          const sc = blob.replace(/\.stashenc$/, ".stashmeta");
          const scTo = to.replace(/\.stashenc$/, ".stashmeta");
          try {
            if (await a.exists(sc)) {
              const scBody = await a.read(sc);
              await a.write(scTo, scBody);
              if ((await a.read(scTo)) !== scBody) throw new Error("sidecar verify failed");
              await a.remove(sc);
            }
          } catch (e) { throw new Error(`sidecar copy failed: ${(e as Error).message}`); }
          await a.remove(blob);
          journal[journal.length - 1].ok = true;
          moved++;
        } catch (e) { failed++; console.warn("[Stashpad] trash migration move failed", blob, e); }
      }
      try { await a.write(journalPath, JSON.stringify({ ts: new Date().toISOString(), moves: journal }, null, 1)); } catch { /* best-effort */ }
    } catch (e) { console.error("[Stashpad] trash migration failed", e); return; }
    void log.append({ type: "archive_migration", id: "", payload: { what: "trash-subfolders", moved, left, failed } as Record<string, unknown> });
    if (failed === 0) {
      this.settings.migratedTrashToSubfolders = true;
      await this.saveSettings();
    }
    if (moved > 0 || failed > 0) {
      notify(`Stashpad trash update: ${moved} encrypted-trash item${moved === 1 ? "" : "s"} moved into per-folder "trash/" subfolders${left ? ` (${left} stayed in _deleted/ — unknown or missing origin)` : ""}${failed ? ` — ${failed} failed; will retry next launch` : ""}. Everything stays visible in the Trash view.`, 0);
    }
  }

  /** 0.134.4 (B5): drop archiveFolders[] entries (and a defaultArchiveFolder)
   *  pointing at folders that no longer exist. Folder deletion never cleaned
   *  these up, so zombies accumulated. Conservative: folderEncPrefs entries are
   *  left alone (inert when the folder is gone, and they may describe a folder
   *  that exists on another synced device). */
  async pruneZombieArchiveEntries(): Promise<void> {
    const exists = (f: string) => this.app.vault.getAbstractFileByPath(f) instanceof TFolder;
    const before = this.settings.archiveFolders ?? [];
    const kept = before.filter((f) => exists(f.replace(/\/+$/, "")));
    let dirty = kept.length !== before.length;
    const def = (this.settings.defaultArchiveFolder ?? "").replace(/\/+$/, "");
    if (def && !exists(def)) { this.settings.defaultArchiveFolder = undefined; dirty = true; }
    if (dirty) {
      this.settings.archiveFolders = kept;
      await this.saveSettings();
      console.debug(`[Stashpad] pruned ${before.length - kept.length} stale archive-folder entr${before.length - kept.length === 1 ? "y" : "ies"}.`);
    }
  }

  /** Ensure the OKF template note exists and remember its path (called when OKF
   *  is enabled). */
  async ensureOkfTemplate(): Promise<string> {
    const path = await ensureOkfTemplate(this.app, this.settings.okfTemplatePath || undefined);
    if (this.settings.okfTemplatePath !== path) { this.settings.okfTemplatePath = path; await this.saveSettings(); }
    return path;
  }

  /** The OKF template path, defaulting to the standard name when the setting is
   *  empty (e.g. OKF was enabled in an older build before create-on-enable). */
  okfTemplatePathOrDefault(): string {
    return this.settings.okfTemplatePath || OKF_DEFAULT_TEMPLATE_PATH;
  }

  /** Folders the OKF process should ACTUALLY touch: only when OKF is on, only
   *  folders assigned the OKF template, and NEVER archive folders (their whole
   *  point is private-at-rest — OKF would make them browsable/exportable). This
   *  is the single guard every OKF run goes through, so OKF-off / no-folders /
   *  excluded-folders can never accidentally trigger the process. */
  okfActiveFolders(): string[] {
    if (!this.settings.okfEnabled) return [];
    return okfFolders(this.settings.noteTemplates, this.okfTemplatePathOrDefault())
      .filter((f) => !this.isArchiveFolder(f));
  }

  /** Per-folder debounce timers for OKF auto-rebuild. */
  private okfRebuildTimers = new Map<string, number>();
  /** Folders whose OKF frontmatter is being rewritten right now. Stashpad views
   *  on these folders suppress metadata-driven re-renders during the rewrite
   *  (the okf* fields aren't shown in the list) and repaint once when it ends —
   *  otherwise a 25-note split's OKF rebuild repaints the list ~once per note. */
  okfRebuildingFolders = new Set<string>();

  /** Run an OKF rebuild for one folder with render suppression on its views. */
  private async rebuildOkfSuppressed(folder: string): Promise<{ checked: number; written: number }> {
    this.okfRebuildingFolders.add(folder);
    try {
      return await rebuildOkfForFolder(this.app, folder);
    } finally {
      // Short tail so trailing metadata-parse events stay suppressed, then
      // release + repaint the folder's views once.
      window.setTimeout(() => {
        this.okfRebuildingFolders.delete(folder);
        for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
          const v = leaf.view as { noteFolder?: string; forceReconcileRender?: () => void };
          if (v?.noteFolder === folder) v.forceReconcileRender?.();
        }
      }, 600);
    }
  }

  /** A vault file changed (create/delete/rename) — if it's a real note in an
   *  active OKF folder, schedule a debounced rebuild of that folder. Ignores
   *  index.md (our own generated artifact, to avoid a write→event→rebuild loop)
   *  and reserved subfolders. */
  private onOkfFileEvent(path: string): void {
    if (!this.settings.okfEnabled) return;
    if (!path.toLowerCase().endsWith(".md")) return;
    if (this.secureFolderOf(path)) return;   // 0.618.0: the secure hold (it writes an index.md)
    const slash = path.lastIndexOf("/");
    const folder = (slash >= 0 ? path.slice(0, slash) : "").replace(/\/+$/, "");
    const name = slash >= 0 ? path.slice(slash + 1) : path;
    if (name === "index.md") return;
    if (/(^|\/)(_imports|_exports|_attachments|_deleted|\.stashpad)(\/|$)/.test(path)) return;
    if (!this.okfActiveFolders().includes(folder)) return;
    this.scheduleOkfRebuild(folder);
  }

  /** Debounced per-folder OKF rebuild (coalesces bursts like imports/resets). */
  private scheduleOkfRebuild(folder: string): void {
    const prev = this.okfRebuildTimers.get(folder);
    if (prev != null) window.clearTimeout(prev);
    this.okfRebuildTimers.set(folder, window.setTimeout(() => {
      this.okfRebuildTimers.delete(folder);
      if (!this.okfActiveFolders().includes(folder)) return; // re-check at fire time
      void this.rebuildOkfSuppressed(folder).catch((e) => console.warn("[Stashpad] OKF auto-rebuild failed", folder, e));
    }, 2500));
  }

  /** Rebuild OKF frontmatter (relative-markdown links + defaults) + index.md for
   *  every active OKF folder. No-op when OKF is off / no folders use the template. */
  async rebuildAllOkf(): Promise<{ folders: number; checked: number; written: number }> {
    const folders = this.okfActiveFolders();
    let checked = 0, written = 0;
    for (const f of folders) { const r = await this.rebuildOkfSuppressed(f); checked += r.checked; written += r.written; }
    return { folders: folders.length, checked, written };
  }

  /** Export the subtree(s) rooted at `rootIds` in `folder` as OKF bundle(s) and/or
   *  a Stashpad .stash, written into the folder's export subfolder. Returns the
   *  paths written. zip/tar.gz are OKF bundles (spec keys mapped, scoped index.md);
   *  .stash is the native round-trip format. Reachable for tests + the command. */
  async exportOkf(folder: string, rootIds: StashpadId[], baseName: string, formats: { zip?: boolean; targz?: boolean; stash?: boolean }): Promise<string[]> {
    const cleaned = folder.replace(/\/+$/, "");
    const rootNotes: { id: StashpadId; file: TFile }[] = [];
    const allDescendants: { id: StashpadId; file: TFile }[] = [];
    const files: TFile[] = [];
    const scopeIds = new Set<string>();
    // 0.517.9: read the folder once for every root (was once per root). Read
    // lazily so an empty selection costs no reads; this loop only reads, so one
    // snapshot equals K fresh scans. Local to this call only.
    let snap: SubtreeNode[] | undefined;
    for (const rid of rootIds) {
      if (!snap) snap = await readFolderSubtreeNodes(this.app, cleaned);
      const sub = await collectSubtree(this.app, cleaned, rid, snap);
      if (!sub) continue;
      rootNotes.push({ id: sub.rootNote.id, file: sub.rootNote.file });
      files.push(sub.rootNote.file); scopeIds.add(sub.rootNote.id);
      for (const d of sub.descendants) { allDescendants.push({ id: d.id, file: d.file }); files.push(d.file); scopeIds.add(d.id); }
    }
    if (!files.length) return [];
    const safe = safeFileName(baseName, { max: 80, fallback: "okf-export" });
    const stamp = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
    const exportSub = (this.settings.exportFolder || "_exports").trim().replace(/^\/+|\/+$/g, "");
    const exportFolder = `${cleaned}/${exportSub}`;
    for (const seg of [cleaned, exportFolder]) { try { if (!(await this.app.vault.adapter.exists(seg))) await this.app.vault.adapter.mkdir(seg); } catch { /* */ } }
    const written: string[] = [];
    const write = async (name: string, data: Uint8Array) => {
      const path = `${exportFolder}/${name}`;
      await this.app.vault.createBinary(path, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
      written.push(path);
    };
    if (formats.zip || formats.targz) {
      const bundle = await buildOkfBundleFiles(this.app, files, cleaned, scopeIds);
      if (formats.zip) await write(`${safe}-${stamp}.okf.zip`, await zipBundle(bundle));
      if (formats.targz) await write(`${safe}-${stamp}.okf.tar.gz`, await tarGzBundle(bundle));
    }
    if (formats.stash) {
      const buf = await buildStashZip(this.app, { rootNotes, allDescendants, sourceFolder: cleaned });
      await write(`${safe}-${stamp}.${STASH_EXT}`, buf);
    }
    return written;
  }

  /** Ids of the markdown notes living directly in `folder` (read from DISK — the
   *  metadata cache can lag and an under-read here would miss a real id collision
   *  on import). */
  async idsInFolder(folder: string): Promise<Set<StashpadId>> {
    const cleaned = folder.replace(/\/+$/, "");
    const out = new Set<StashpadId>();
    // 0.517.7: request up to 8 note reads at a time (shared cursor) instead of one
    // by one. Undo of a delete, Trash restore and unlock all await this once per blob.
    // Measured: Obsidian's DESKTOP FileSystemAdapter runs every operation through one
    // serial queue, so on desktop the real file reads still happen one at a time and
    // the gain is ~0; any gain is on mobile (different adapter, untested). Kept
    // because it is behavior-identical and harmless. Callers only test membership (it is
    // copied into takenIds / `.has()`), so out-of-order adds are harmless. The read
    // AND the parse both stay inside the try: a throw escaping a worker would reject
    // Promise.all and abort the restore. The file list is still one snapshot.
    const files = this.app.vault.getMarkdownFiles().filter((f) => (f.parent?.path?.replace(/\/+$/, "") ?? "") === cleaned);
    let cursor = 0;
    const worker = async (): Promise<void> => {
      for (;;) {
        const i = cursor++;
        if (i >= files.length) return;
        try { const id = splitFrontmatter(await this.app.vault.read(files[i])).fm.id; if (typeof id === "string") out.add(id); } catch { /* skip unreadable */ }
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, files.length) }, worker));
    return out;
  }

  /** 0.201.0: stamp the OS clipboard with the cross-vault payload for a
   *  copy/cut selection — plain text stays as-is, plus a hidden `.stash`-zip
   *  flavor any OTHER vault's Stashpad can paste (see cross-vault-clipboard.ts).
   *  Oversized selections are refused with a modal offering the .stash-file
   *  export instead (clipboards aren't for hundreds of MB of attachments).
   *  Best-effort: any failure just leaves the plain-text clipboard behavior. */
  /** 0.342.0: FOLDER-based cross-vault COPY (a separate layer beside the zip
   *  clipboard). Stages the selection's subtree to `_exports/xv-<stamp>/` as plain
   *  files (fast — no zip) and puts a pointer on the clipboard. Desktop only. */
  async crossVaultCopyFolder(folder: string, rootIds: StashpadId[], plainText: string, mode: "copy" | "cut" = "copy"): Promise<{ status: "ok" | "empty" | "unavailable" | "failed"; count?: number }> {
    if (!folderTransferAvailable()) return { status: "unavailable" };
    try {
      const cleaned = folder.replace(/\/+$/, "");
      const rootNotes: { id: StashpadId; file: TFile }[] = [];
      const allDescendants: { id: StashpadId; file: TFile }[] = [];
      // 0.517.9: one folder read for all roots (was one per root). Every desktop
      // multi-note Mod+C / Mod+X lands here (alwaysStampCrossVault defaults on).
      let snap: SubtreeNode[] | undefined;
      for (const rid of rootIds) {
        if (!snap) snap = await readFolderSubtreeNodes(this.app, cleaned);
        const sub = await collectSubtree(this.app, cleaned, rid, snap);
        if (!sub) continue;
        rootNotes.push({ id: sub.rootNote.id, file: sub.rootNote.file });
        for (const d of sub.descendants) allDescendants.push({ id: d.id, file: d.file });
      }
      if (!rootNotes.length) return { status: "empty" };
      const staged = await stageEntriesToFolder(this.app, { rootNotes, allDescendants, sourceFolder: cleaned });
      if (!staged) return { status: "failed" };
      const total = rootNotes.length + allDescendants.length;
      // 0.344.0: a CUT carries a token; the destination writes it back as an ACK
      // after pasting, and this vault (on window focus) offers to delete the
      // originals — the SAME handshake the zip cut path uses (checkXvCutAck).
      const cutToken = mode === "cut" ? this.mintNoteId() + this.mintNoteId() : undefined;
      const ok = writeXvFolderPointer(plainText, {
        v: 1, mode, sourceVault: this.app.vault.getName(), sourceFolder: cleaned,
        parents: rootNotes.length, children: allDescendants.length,
        ...(cutToken ? { cutToken } : {}),
      }, staged.absPath);
      if (!ok) return { status: "failed" };
      if (cutToken) this.pendingXvCut = { token: cutToken, folder: cleaned, ids: rootIds.slice() };
      return { status: "ok", count: total };
    } catch (e) { console.warn("[Stashpad] cross-vault folder copy failed", e); return { status: "failed" }; }
  }

  /** 0.342.0: FOLDER-based cross-vault PASTE — reads the clipboard pointer, imports
   *  the staged folder as COPIES (fresh ids, subtree re-linked). Desktop only. */
  async crossVaultPasteFolder(destFolder: string, reparentRootsTo: StashpadId | null = null): Promise<{ status: "ok" | "none" | "unavailable" | "unreachable" | "failed"; count?: number; cut?: boolean; notePaths?: string[] }> {
    if (!folderTransferAvailable()) return { status: "unavailable" };
    const ptr = readXvFolderPointer();
    if (!ptr) return { status: "none" };
    try {
      const cleaned = destFolder.replace(/\/+$/, "");
      const existingIds = new Set<string>();
      for (const f of this.app.vault.getMarkdownFiles()) {
        if (!f.path.startsWith(cleaned + "/")) continue;
        const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
        if (typeof id === "string") existingIds.add(id);
      }
      const summary = await importStagedFolder(this.app, ptr.absPath, cleaned, existingIds, reparentRootsTo);
      if (!summary) return { status: "unreachable" };
      // 0.344.0: a CUT — ACK the token back to the clipboard so the SOURCE vault
      // offers to delete the originals (finishing the move). Mirrors pasteCrossVault.
      if (ptr.meta.mode === "cut" && ptr.meta.cutToken) writeXvAck(ptr.meta.cutToken, this.app.vault.getName());
      return { status: "ok", count: summary.notesWritten, cut: ptr.meta.mode === "cut", notePaths: summary.notePaths };
    } catch (e) { console.warn("[Stashpad] cross-vault folder paste failed", e); return { status: "failed" }; }
  }

  async stampCrossVaultClipboard(folder: string, rootIds: StashpadId[], mode: "cut" | "copy", plainText: string): Promise<{ status: "ok" | "too-big" | "failed" | "empty"; mb?: string }> {
    try {
      const cleaned = folder.replace(/\/+$/, "");
      const rootNotes: { id: StashpadId; file: TFile }[] = [];
      const allDescendants: { id: StashpadId; file: TFile }[] = [];
      // 0.517.9: one folder read for all roots (was one per root).
      let snap: SubtreeNode[] | undefined;
      for (const rid of rootIds) {
        if (!snap) snap = await readFolderSubtreeNodes(this.app, cleaned);
        const sub = await collectSubtree(this.app, cleaned, rid, snap);
        if (!sub) continue;
        rootNotes.push({ id: sub.rootNote.id, file: sub.rootNote.file });
        for (const d of sub.descendants) allDescendants.push({ id: d.id, file: d.file });
      }
      if (!rootNotes.length) return { status: "empty" };
      const zip = await buildStashZip(this.app, { rootNotes, allDescendants, sourceFolder: cleaned });
      if (zip.length > XV_MAX_BYTES) {
        // 0.201.1: the caller (view) shows the modal and routes to the FULL
        // export modal, so encryption etc. are on the table for big payloads.
        return { status: "too-big", mb: (zip.length / (1024 * 1024)).toFixed(1) };
      }
      const cutToken = mode === "cut" ? this.mintNoteId() + this.mintNoteId() : undefined;
      await writeXvClipboard(plainText, {
        v: 1, mode, sourceVault: this.app.vault.getName(), sourceFolder: cleaned,
        parents: rootNotes.length, children: allDescendants.length,
        ...(cutToken ? { cutToken } : {}),
      }, zip);
      if (cutToken) this.pendingXvCut = { token: cutToken, folder: cleaned, ids: rootIds.slice() };
      return { status: "ok" };
    } catch (e) {
      console.warn("[Stashpad] cross-vault clipboard stamp failed (plain text still copied)", e);
      return { status: "failed" };
    }
  }

  /** 0.201.1: source side of the cross-vault cut handshake. Runs on window
   *  focus: if our pending cut's token is ACKed on the clipboard (the other
   *  vault pasted it), offer — via modal, NOTHING is deleted before the user
   *  confirms — to delete the originals here. Confirm → snapshot-backed,
   *  undoable trash of the cut subtrees. Cancel → the cut resolves as a copy. */
  async checkXvCutAck(): Promise<void> {
    const pending = this.pendingXvCut;
    if (!pending) return;
    const ack = readXvAck();
    if (!ack || ack.token !== pending.token) {
      // 0.345.0: no ACK yet — the cut hasn't been pasted anywhere. Remind ONCE
      // per cut (on the first focus back to this vault) that the move is still
      // pending and the originals are intact, so a failed/forgotten cross-vault
      // paste (e.g. the destination couldn't reach the staged folder) isn't
      // silently mistaken for a completed move.
      if (this._xvCutRemindedToken !== pending.token) {
        this._xvCutRemindedToken = pending.token;
        const n = pending.ids.length;
        notify(`${n} note${n === 1 ? "" : "s"} cut for another vault — paste in that vault to finish the move. The originals stay here until then.`, 8000);
      }
      return;
    }
    // Consume the pending state FIRST so a second focus event can't stack a
    // second modal for the same cut.
    this.pendingXvCut = null;
    const n = pending.ids.length;
    new ConfirmModal(
      this.app,
      "Cut notes pasted in another vault",
      `Vault **${ack.destVault}** received the ${n} cut note${n === 1 ? "" : "s"} (with their subtrees) from **${this.app.vault.getName()}**.\n\n`
      + `Delete the originals from **${this.app.vault.getName()}** now to finish the move into **${ack.destVault}**?\n`
      + `Deleting is undoable here (Undo in the list). Cancel keeps them and the cut becomes a copy.`,
      "Delete the originals",
      (confirmed) => { void (async () => {
        if (!confirmed) { this.clearNoteClipboard(); this.refreshOpenViewsForFolder(pending.folder); return; }
        try {
          const snapPaths = await this.subtreeFilePaths(pending.folder, pending.ids);
          const snap = await this.snapshotPaths(snapPaths);
          const trashed = await this.trashSubtrees(pending.folder, pending.ids);
          this.clearNoteClipboard();
          this.refreshOpenViewsForFolder(pending.folder);
          const noteN = trashed.filter((f) => f.extension === "md").length;
          this.getUndoStack(pending.folder).push({
            label: `Finish cross-vault cut (${noteN} note${noteN === 1 ? "" : "s"})`,
            undo: async () => { await this.restoreSnapshot(snap); this.refreshOpenViewsForFolder(pending.folder); },
            redo: async () => { await this.trashSubtrees(pending.folder, pending.ids); this.refreshOpenViewsForFolder(pending.folder); },
          });
          this.notifications.show({
            message: `Finished the cross-vault cut: removed ${noteN} note${noteN === 1 ? "" : "s"} from **${this.app.vault.getName()}** — they now live in **${ack.destVault}**. Undo restores them here.`,
            kind: "warning", category: "delete", affectedIds: pending.ids, folder: pending.folder, duration: 0,
          });
        } catch (e) {
          console.warn("[Stashpad] cross-vault cut cleanup failed — nothing deleted", e);
          new Notice(boldFragment(`Couldn't delete the cut originals in **${this.app.vault.getName()}** — they're untouched, and the copies in **${ack.destVault}** are unaffected. See console.`));
        }
      })(); },
      "Keep them (copy)",
      true,
      true, // persistent - a stray focus-click must not dismiss the offer (0.201.3)
    ).open();
  }

  /** Cross-folder note paste engine (cut = move, copy = clone). Routes the source
   *  subtree(s) through the `.stash` bundle path so ATTACHMENTS travel into the
   *  destination's `_attachments` folder, then (for a cut) trashes the source
   *  notes and their EXCLUSIVE attachments. Refuses an archive / auto-encrypting
   *  destination — a missing on-device key could strand the move — so that path
   *  is left to the explicit "Move to archive" command (which checks the key
   *  first). Returns the destination root ids, total note count, and reversible
   *  `undo` / `redo` closures (file-level — the caller adds tree rebuild + render).
   *  Undo is snapshot-backed: we capture the created destination files and (for a
   *  cut) the source files BEFORE trashing them, so undo fully restores either
   *  direction. Null on refusal / no-op. */
  async crossFolderPaste(
    srcFolder: string, rootIds: StashpadId[], destFolder: string,
    destParent: StashpadId, mode: "cut" | "copy",
  ): Promise<{ rootIds: StashpadId[]; noteCount: number; idRemap: Record<string, StashpadId>; undo: () => Promise<void>; redo: () => Promise<void> } | null> {
    const cleanDest = destFolder.replace(/\/+$/, "");
    // 0.618.0: plain notes never go into (or come out of) a secure folder: the
    // paste writes plain copies, and it backs split-out and merge as well.
    const secureAt = this.secureFolderOf(cleanDest) ?? this.secureFolderOf(srcFolder);
    if (secureAt) {
      notify(`“${secureAt.split("/").pop() || secureAt}” is a secure folder. Notes can't be pasted or moved into or out of it until a later version of Stashpad.`);
      return null;
    }
    if (this.isArchiveFolder(cleanDest)) {
      // 0.134.4 (B4): archives default to plaintext now — the block stays (paste
      // bypasses the archive flow entirely) but the copy shouldn't claim encryption.
      notify(`"${cleanDest.split("/").pop()}" is an archive folder, so cross-folder paste is disabled there. Use the "Move selection to archive" command instead — it runs the proper archive flow (and encrypts, if that folder encrypts its archive).`);
      return null;
    }
    // Gather source subtree(s) from DISK (authoritative; the source folder's view
    // may be closed, so we can't rely on an in-memory tree).
    const rootNotes: { id: StashpadId; file: TFile }[] = [];
    const allDescendants: { id: StashpadId; file: TFile }[] = [];
    const srcRootOldIds: StashpadId[] = [];
    const srcNoteFiles: TFile[] = [];
    // 0.517.9: one folder read for all roots (was one per root). The snapshot
    // stays inside this gather loop — the trash below and the undo/redo closures
    // never see it (they act on the files/snapshots captured here).
    let snap: SubtreeNode[] | undefined;
    for (const rid of rootIds) {
      if (!snap) snap = await readFolderSubtreeNodes(this.app, srcFolder);
      const sub = await collectSubtree(this.app, srcFolder, rid, snap);
      if (!sub) continue;
      srcRootOldIds.push(sub.rootNote.id);
      rootNotes.push({ id: sub.rootNote.id, file: sub.rootNote.file });
      srcNoteFiles.push(sub.rootNote.file);
      for (const d of sub.descendants) { allDescendants.push({ id: d.id, file: d.file }); srcNoteFiles.push(d.file); }
    }
    if (!rootNotes.length) return null;
    const noteCount = rootNotes.length + allDescendants.length;

    // For a CUT, snapshot the source (notes + EXCLUSIVE attachments) BEFORE we
    // touch anything, so undo can recreate it byte-for-byte.
    let srcExclusiveAtts: TFile[] = [];
    let srcSnapshot: FileSnapshot[] = [];
    if (mode === "cut") {
      srcExclusiveAtts = await this.exclusiveAttachmentsOf(srcNoteFiles);
      srcSnapshot = await this.snapshotPaths([...srcNoteFiles.map((f) => f.path), ...srcExclusiveAtts.map((f) => f.path)]);
    }

    // Bundle the subtree (collects referenced attachments) → import into dest
    // (writes attachments into dest/_attachments). Copy → fresh ids; cut → keep
    // ids so the moved notes retain their identity. Roots reparent to the paste
    // target. dedupeExisting:false on purpose — the vault-wide reuse would route
    // the pasted note's attachment link back to the SOURCE folder's copy (and for
    // a cut, that copy then gets trashed → a dangling link). We want the
    // attachment physically in THIS folder's _attachments so the subtree is
    // self-contained. (An identical file already in dest's _attachments is still
    // reused — only the cross-folder reuse is dropped.)
    const zip = await buildStashZip(this.app, { rootNotes, allDescendants, sourceFolder: srcFolder });
    const destExistingIds = await this.idsInFolder(cleanDest);
    const beforePaths = new Set(this.filesUnder(cleanDest));
    const summary = await importStashZip(this.app, zip, cleanDest, destExistingIds, {
      dedupeExisting: false,
      forceNewIds: mode === "copy",
      reparentRootsTo: destParent,
    });
    const createdPaths = this.filesUnder(cleanDest).filter((p) => !beforePaths.has(p));
    const destSnapshot = await this.snapshotPaths(createdPaths);
    const newRootIds = srcRootOldIds.map((old) => summary.idRemap[old]).filter((x): x is StashpadId => !!x);

    // CUT: the notes + attachments now live in dest, so trash the source subtree.
    if (mode === "cut") {
      for (const f of srcNoteFiles) { try { await trashVaultFile(this.app, f); } catch (e) { console.warn("[Stashpad] cross-folder move: couldn't trash source note", f.path, e); } }
      for (const f of srcExclusiveAtts) { try { await trashVaultFile(this.app, f); } catch (e) { console.warn("[Stashpad] cross-folder move: couldn't trash source attachment", f.path, e); } }
    }

    const removeCreated = async () => {
      for (const p of [...createdPaths].reverse()) {
        const f = this.app.vault.getAbstractFileByPath(p);
        if (f) { try { await trashVaultFile(this.app, f); } catch { /* already gone */ } }
      }
    };
    const undo = mode === "cut"
      ? async () => { await removeCreated(); await this.restoreSnapshot(srcSnapshot); }
      : async () => { await removeCreated(); };
    const redo = mode === "cut"
      ? async () => { await this.restoreSnapshot(destSnapshot); for (const s of srcSnapshot) { const f = this.app.vault.getAbstractFileByPath(s.path); if (f) { try { await trashVaultFile(this.app, f); } catch { /* gone */ } } } }
      : async () => { await this.restoreSnapshot(destSnapshot); };

    return { rootIds: newRootIds, noteCount, idRemap: summary.idRemap, undo, redo };
  }

  /** Trash (recoverable) the given subtrees in `folder`: every note file plus the
   *  attachments referenced ONLY by those subtrees — shared attachments stay put.
   *  Returns the files it trashed (for the caller's undo snapshot). */
  async trashSubtrees(folder: string, rootIds: StashpadId[]): Promise<TFile[]> {
    const files: TFile[] = [];
    // 0.517.9: one folder read for all roots, fresh on EVERY call (redo calls this
    // again after undo restored the files) — never a snapshot from an earlier call.
    let snap: SubtreeNode[] | undefined;
    for (const rid of rootIds) {
      if (!snap) snap = await readFolderSubtreeNodes(this.app, folder);
      const sub = await collectSubtree(this.app, folder, rid, snap);
      if (!sub) continue;
      files.push(sub.rootNote.file, ...sub.descendants.map((d) => d.file));
    }
    if (!files.length) return [];
    const exclusiveAtts = await this.exclusiveAttachmentsOf(files);
    const trashed: TFile[] = [];
    for (const f of [...files, ...exclusiveAtts]) {
      try { await trashVaultFile(this.app, f); trashed.push(f); }
      catch (e) { console.warn("[Stashpad] trashSubtrees: couldn't trash", f.path, e); }
    }
    return trashed;
  }

  /** Attachments referenced ONLY by `noteFiles` (not by any note outside the set).
   *  Exclusivity is read from the live resolvedLinks graph — call while the notes
   *  are still present. */
  async exclusiveAttachmentsOf(noteFiles: TFile[]): Promise<TFile[]> {
    const subtreePaths = new Set(noteFiles.map((f) => f.path));
    const subtreeAtts = new Map<string, TFile>();
    for (const f of noteFiles) for (const af of await resolveNoteAttachmentFiles(this.app, f)) subtreeAtts.set(af.path, af);
    const resolved = this.app.metadataCache.resolvedLinks ?? {};
    for (const notePath of Object.keys(resolved)) {
      if (subtreePaths.has(notePath)) continue;
      for (const target of Object.keys(resolved[notePath] ?? {})) subtreeAtts.delete(target); // referenced elsewhere → not exclusive
    }
    return [...subtreeAtts.values()];
  }

  /** Paths of every file (notes + their exclusive attachments) in the given
   *  subtrees — for an undo snapshot taken before trashing. */
  async subtreeFilePaths(folder: string, rootIds: StashpadId[]): Promise<string[]> {
    const files: TFile[] = [];
    // 0.517.9: one folder read for all roots (was one per root). Not shared with
    // the trashSubtrees call that usually follows — that one reads its own.
    let snap: SubtreeNode[] | undefined;
    for (const rid of rootIds) {
      if (!snap) snap = await readFolderSubtreeNodes(this.app, folder);
      const sub = await collectSubtree(this.app, folder, rid, snap);
      if (!sub) continue;
      files.push(sub.rootNote.file, ...sub.descendants.map((d) => d.file));
    }
    if (!files.length) return [];
    const atts = await this.exclusiveAttachmentsOf(files);
    return [...files.map((f) => f.path), ...atts.map((f) => f.path)];
  }

  /** Pre-ordered (parent → children, depth-tagged) nodes of the given subtrees,
   *  read from disk — for building the indented outline of a CROSS-folder cut
   *  pasted into a composer (the source folder's tree isn't loaded in the
   *  destination view). Siblings are ordered by `position` frontmatter (then
   *  `created`) to match the list's visual order. */
  async orderedSubtreeNodes(folder: string, rootIds: StashpadId[]): Promise<Array<{ file: TFile; created: string; depth: number }>> {
    const out: Array<{ file: TFile; created: string; depth: number }> = [];
    const seen = new Set<StashpadId>();
    const posOf = (f: TFile): number => { const v = (this.app.metadataCache.getFileCache(f)?.frontmatter)?.position; return typeof v === "number" ? v : Number.MAX_SAFE_INTEGER; };
    type N = { id: StashpadId; file: TFile; created: string };
    // 0.517.9: one folder read for all roots (was one per root).
    let snap: SubtreeNode[] | undefined;
    for (const rid of rootIds) {
      if (!snap) snap = await readFolderSubtreeNodes(this.app, folder);
      const sub = await collectSubtree(this.app, folder, rid, snap);
      if (!sub) continue;
      const childrenOf = new Map<StashpadId, N[]>();
      for (const d of sub.descendants) {
        if (!d.parent) continue;
        const arr = childrenOf.get(d.parent) ?? [];
        arr.push({ id: d.id, file: d.file, created: d.created });
        childrenOf.set(d.parent, arr);
      }
      for (const arr of childrenOf.values()) arr.sort((a, b) => (posOf(a.file) - posOf(b.file)) || a.created.localeCompare(b.created));
      const walk = (node: N, depth: number): void => {
        if (seen.has(node.id)) return; // cycle / overlap guard
        seen.add(node.id);
        out.push({ file: node.file, created: node.created, depth });
        for (const c of childrenOf.get(node.id) ?? []) walk(c, depth + 1);
      };
      walk({ id: sub.rootNote.id, file: sub.rootNote.file, created: sub.rootNote.created }, 0);
    }
    return out;
  }

  /** All file paths under `folder` (notes directly in it + its `_attachments`). */
  filesUnder(folder: string): string[] {
    const prefix = folder.replace(/\/+$/, "") + "/";
    return this.app.vault.getFiles().filter((f) => f.path.startsWith(prefix)).map((f) => f.path);
  }

  /** Capture content for a set of paths (text for `.md`, binary otherwise) so an
   *  undo/redo can recreate them exactly. Missing paths are skipped. */
  async snapshotPaths(paths: string[]): Promise<FileSnapshot[]> {
    const out: FileSnapshot[] = [];
    for (const path of paths) {
      const f = this.app.vault.getAbstractFileByPath(path) as TFile | null;
      if (!f) continue;
      const binary = !path.toLowerCase().endsWith(".md");
      try {
        if (binary) out.push({ path, binary, data: await this.app.vault.readBinary(f) });
        else out.push({ path, binary, text: await this.app.vault.read(f) });
      } catch (e) { console.warn("[Stashpad] snapshotPaths: couldn't read", path, e); }
    }
    return out;
  }

  /** Recreate files from a snapshot (parents are created as needed). Overwrites an
   *  existing file at the same path. */
  async restoreSnapshot(snaps: FileSnapshot[]): Promise<void> {
    // 0.519.1: one Set for this pass only, so files sharing a folder don't each
    // re-run exists() on every ancestor. The adapter serialises its calls, so on
    // a network share every skipped check is a full round trip saved.
    const ensuredDirs = new Set<string>();
    for (const s of snaps) {
      const dir = s.path.split("/").slice(0, -1).join("/");
      await this.ensureVaultFolder(dir, ensuredDirs);
      const existing = this.app.vault.getAbstractFileByPath(s.path) as TFile | null;
      try {
        if (s.binary) {
          if (existing) await this.app.vault.adapter.writeBinary(s.path, s.data as ArrayBuffer);
          else await this.app.vault.createBinary(s.path, s.data as ArrayBuffer);
        } else {
          if (existing) await this.app.vault.modify(existing, s.text ?? "");
          else await this.app.vault.create(s.path, s.text ?? "");
        }
      } catch (e) { console.warn("[Stashpad] restoreSnapshot: couldn't write", s.path, e); }
    }
  }

  /** Ensure a (possibly nested) vault folder exists. `ensured` (optional, one
   *  pass only) skips folders already confirmed earlier in the same pass. */
  async ensureVaultFolder(dir: string, ensured?: Set<string>): Promise<void> {
    if (!dir) return;
    let acc = "";
    for (const seg of dir.split("/")) {
      acc = acc ? `${acc}/${seg}` : seg;
      if (ensured?.has(acc)) continue;
      // 0.519.1: record a folder only once exists() said yes or createFolder
      // succeeded — never from the catch, so a failed create (network hiccup)
      // is retried for the next file instead of being remembered as present.
      if (await this.app.vault.adapter.exists(acc)) { ensured?.add(acc); continue; }
      try { await this.app.vault.createFolder(acc); ensured?.add(acc); } catch { /* race / exists */ }
    }
  }

  /** Rebuild + re-render every open Stashpad view showing `folder` — after an
   *  out-of-band change to its files (e.g. a cross-folder move that removed notes
   *  from the source folder, whose view isn't the one that ran the command). */
  refreshOpenViewsForFolder(folder: string): void {
    const cleaned = folder.replace(/\/+$/, "");
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      const v = leaf.view as any;
      if ((v?.noteFolder?.replace(/\/+$/, "") ?? "") !== cleaned) continue;
      try { v.tree?.rebuild?.(folder); v.render?.(); } catch (e) { console.warn("[Stashpad] refresh view failed", e); }
    }
  }

  /** Batches arrivals per archive folder: each move-in (re)arms a settle timer so
   *  a multi-file move (a whole subtree dragged in) is swept ONCE, after the
   *  re-home debounce (900ms) and metadata indexing have settled. */
  private archivePending = new Map<string, { paths: Set<string>; timer: number }>();

  private maybeArchiveOnMoveIn(file: TFile, oldPath: string): void {
    if (file.extension !== "md") return;
    const newDir = file.parent?.path?.replace(/\/+$/, "") ?? "";
    const slash = oldPath.lastIndexOf("/");
    const oldDir = (slash >= 0 ? oldPath.slice(0, slash) : "").replace(/\/+$/, "");
    if (newDir === oldDir) return;                      // in-folder rename, not a move-in
    if (!this.isArchiveFolder(newDir)) return;
    // 0.599.3: already archived before AND after: its whole Stashpad was renamed
    // or moved (Move folder…), so this is not a note arriving in the archive.
    // Treating it as one locked every archived note the user had left plain
    // whenever "Encrypt archived notes" was on.
    if (isArchiveSubfolderPath(oldDir)) return;
    // 0.294.0 (perf): only trust a NEGATIVE answer once the `.stashkey` index is
    // complete. Before that "not configured" means "don't know yet", and
    // dropping the move-in here would silently leave an arriving note plaintext
    // in an encrypted archive folder. The deferred flush below re-checks
    // `hasFolderKey` after awaiting the index, so a false positive just queues
    // work that then no-ops.
    // 0.295.2: and only trust that negative if we have VERIFIED this folder has no
    // `.stashkey` on disk within the last few seconds — a key synced in from
    // another device fires no vault event, so a complete index can still be
    // stale. When the probe is stale we fall through (the safe direction: the
    // deferred sweep re-checks and no-ops) and kick the probe off so the next
    // move-in — and the sweep 1.8s from now — decide against the truth.
    if (this.encryption.keysIndexed() && !this.encryption.isConfigured()) {
      if (this.encryption.folderKeyNegativeIsFresh(newDir)) return;
      void this.encryption.recheckFolderKeyOnDisk(newDir);
    }
    let pending = this.archivePending.get(newDir);
    if (!pending) { pending = { paths: new Set(), timer: 0 }; this.archivePending.set(newDir, pending); }
    pending.paths.add(file.path);
    window.clearTimeout(pending.timer);
    pending.timer = window.setTimeout(() => {
      this.archivePending.delete(newDir);
      void this.archiveSweep(newDir, [...pending.paths]);
    }, 1800);
  }

  /** 0.137.2 (retro-apply): when "Encrypt archived notes" turns ON for a
   *  folder, offer to lock the plain notes ALREADY sitting in its archive/
   *  subfolder — the pref used to apply only to future arrivals. Reuses the
   *  proven arrival sweep (root-resolution, key selection, loud-on-locked). */
  async encryptExistingArchiveNotes(folder: string): Promise<number> {
    const sub = archiveSubfolderOf(folder.replace(/\/+$/, ""));
    const plain = this.archivedPlainNotesIn(sub).map((f) => f.path);
    if (plain.length === 0) return 0;
    await this.archiveSweep(sub, plain);
    // Report how many got locked (the sweep may be cancelled at the prompt).
    return plain.length - this.archivedPlainNotesIn(sub).length;
  }

  /** Lock the notes that just arrived in an archive folder. Among the arrivals,
   *  only subtree ROOTS are locked (a child whose parent also arrived rides
   *  inside the parent's bundle). Skips the Home note, already-locked roots, and
   *  anything that disappeared during the settle window. Loud when the vault is
   *  locked and the user declines to unlock — silent failure here would mean
   *  plaintext sitting in a folder the user believes is encrypted. */
  private async archiveSweep(folder: string, arrivedPaths: string[]): Promise<void> {
    // 0.136.0: the one-time subfolder migration re-shelves notes; its moves
    // must NEVER count as "new arrivals to encrypt" (caught in live testing:
    // the sweep mass-encrypted every migrated note).
    if (this.archiveMigrationInFlight) return;
    if (!this.isArchiveFolder(folder)) return; // unmarked while settling
    const cleaned = folder.replace(/\/+$/, "");
    // 0.134.4 (B1): shared resolver — plaintext default, same as the
    // Move-to-archive command (they used to disagree: drag encrypted, command
    // didn't). Encryption is opt-in via "Encrypt archived notes" per folder.
    if (!this.archiveEncryptFor(cleaned)) return;
    type Arr = { id: StashpadId; parent: StashpadId | null };
    const arrived: Arr[] = [];
    for (const p of arrivedPaths) {
      const f = this.app.vault.getAbstractFileByPath(p);
      if (!(f instanceof TFile)) continue;               // moved away/deleted meanwhile
      if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== cleaned) continue;
      // Read from DISK, not metadataCache — the cache lags right after a
      // cross-folder move (+ the 900ms re-home rewrite), and a stale/empty read
      // here would SILENTLY skip the note, leaving plaintext in a folder the user
      // believes auto-encrypts. Disk is authoritative.
      let fm: Record<string, unknown>;
      try { fm = splitFrontmatter(await this.app.vault.read(f)).fm; } catch { continue; }
      const id = readId(fm.id);   // 0.527.1: bare all-digit ids must not stay plaintext
      if (!id || id === ROOT_ID) continue;
      arrived.push({ id, parent: readId(fm.parent) });
    }
    if (arrived.length === 0) return;
    const arrivedIds = new Set(arrived.map((a) => a.id));
    const alreadyLocked = new Set((this.settings.lockedSubtrees ?? []).map((e) => e.rootId).filter((x): x is StashpadId => !!x));
    const roots = arrived.filter((a) => !alreadyLocked.has(a.id) && !(a.parent && arrivedIds.has(a.parent)));
    if (roots.length === 0) return;
    // 0.143.0: per-folder only — encrypt arriving notes ONLY if this archive folder
    // has its own password. A keyless archive folder just stays plaintext (boring).
    await this.encryption.whenKeysReady();   // 0.294.0 (perf): see maybeArchiveOnMoveIn
    // 0.295.2: verify the negative on disk — a folder password set on another
    // device (its `.stashkey` synced in, no vault event) must not leave arriving
    // notes plaintext in an encrypted archive folder.
    if (!(await this.encryption.recheckFolderKeyOnDisk(cleaned))) return;
    if (!(await this.ensureFolderUnlocked(cleaned))) {
      notify(`⚠️ Archive folder "${cleaned.split("/").pop()}": ${roots.length} arriving note${roots.length === 1 ? "" : "s"} NOT encrypted (couldn't unlock the folder password). Unlock it and lock them manually.`, 0);
      return;
    }
    let count = 0;
    for (const r of roots) {
      if (await this.lockNoteSubtree(cleaned, r.id, null, { silent: true })) count++;
    }
    if (count > 0) this.notifications.show({ message: `Archived (encrypted) ${count} note${count === 1 ? "" : "s"} moved into “${cleaned.split("/").pop()}”.`, kind: "success", category: "system", folder: cleaned, actions: [{ label: "All archived", onClick: () => void openAggregateView(this, "archived") }] });
  }

  /** 0.539.0: take the New-tab-screen target, if it's still usable. One-shot,
   *  and only while that tab is still empty AND still the active tab — so a
   *  folder picker the user cancelled can't make some later, unrelated open
   *  land in a tab they've since walked away from. */
  private claimEmptyTabTarget(): WorkspaceLeaf | null {
    const leaf = this.emptyTabTarget;
    this.emptyTabTarget = null;
    if (!leaf || leaf.view?.getViewType() !== "empty") return null;
    if (this.app.workspace.activeLeaf !== leaf) return null;
    return leaf;
  }

  /** Open a fresh Stashpad tab focused on a specific folder via the
   *  per-leaf folderOverride mechanism. Used by the Authorship settings
   *  section's "folders you've contributed to" list. */
  /** Open `folder` in a NEW Stashpad tab — or, from the New tab screen, in
   *  that empty tab. Returns the leaf so callers can
   *  navigate IT — navigating via `lastActiveStashpadLeaf` right after this
   *  raced the MRU update and could navigate the PREVIOUS tab instead (the
   *  "current tab hijacked into the pinned note + duplicate tab" bug). */
  async activateViewForFolder(folder: string, opts: { folderSwitch?: boolean } = {}): Promise<WorkspaceLeaf | null> {
    const cleaned = (folder || "").replace(/^\/+|\/+$/g, "");
    if (!cleaned) return null;
    // 0.522.0: opening a view writes a Home note, which would make the folder a
    // Stashpad. Refuse before a tab exists, so nothing flashes open. Callers
    // already treat null as "didn't open".
    const nest = await this.checkNewStashpadFolderOnDisk(cleaned);
    if (!nest.ok) { this.explainNestBlock(nest); return null; }
    const prev = this.app.workspace.activeLeaf;
    // 0.539.0: opened from the New tab screen → fill that tab, not a new one.
    const emptyTab = this.claimEmptyTabTarget();
    const leaf = emptyTab ?? this.app.workspace.getLeaf("tab");
    await leaf.setViewState({
      type: STASHPAD_VIEW_TYPE,
      active: true,
      state: { folderOverride: cleaned },
    });
    this.app.workspace.revealLeaf(leaf);
    // The user's own tab, already in front: nothing to background or return to.
    if (emptyTab) return leaf;
    // 0.199.0 background-tabs behavior; 0.535.0: folder switches are exempt
    // (folderSwitchTakesFocus) so the folder you chose comes to the front.
    settleNewTab(this.app.workspace, prev, { folderSwitch: opts.folderSwitch });
    // 0.275.3: closing this spawned folder tab returns focus to where it was
    // opened FROM (the aggregate index / calendar / timeline row, a deep link,
    // etc.) instead of falling to the tab on the right. activateViewForFolder is
    // the single new-folder-tab bottleneck, so wiring it here covers every
    // view that opens a note. No-ops when prev is null or is this same leaf.
    returnToOriginOnClose(this.app.workspace, leaf, prev, (ref) => this.registerEvent(ref));
    return leaf;
  }

  /** Navigate a (possibly still-loading) Stashpad leaf to a note id.
   *
   *  0.569.0: waits on THIS leaf and only this leaf. It used to hand a
   *  not-yet-ready leaf to a navigateWhenReady poller that picked "the
   *  folder's preferred tab" (else the last-active Stashpad tab on ANY
   *  folder) — so a freshly opened tab still loading its tree could have the
   *  navigation land on the user's OTHER tab instead (the last-active one,
   *  which is exactly the tab they're on when new tabs open in the
   *  background). That poller is gone. A null leaf means the open was
   *  refused, so there's nothing to navigate, and no other tab is touched. */
  navigateLeafTo(leaf: WorkspaceLeaf | null, folder: string, id: StashpadId, attempts = 40): void {
    if (!leaf) return;
    type Nav = { navigateTo?: (id: StashpadId) => void; tree?: { get(id: StashpadId): unknown }; noteFolder?: string };
    const lazy = leaf as unknown as { isDeferred?: boolean; loadIfDeferred?: () => Promise<void> };
    if (lazy.isDeferred && lazy.loadIfDeferred) {
      // A backgrounded tab is a stub until loaded — load it, then try again.
      void lazy.loadIfDeferred().catch(() => { /* retry below still runs */ });
    }
    const view = leaf.view as Nav | undefined;
    if (view?.navigateTo && (!view.tree || view.tree.get(id))) { view.navigateTo(id); return; }
    // The tab was closed, or now shows something else: stop rather than steer.
    if (!this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE).includes(leaf)) return;
    const onFolder = (view?.noteFolder ?? folder).replace(/\/+$/, "") === folder.replace(/\/+$/, "");
    if (!onFolder) return;
    if (attempts > 0) { window.setTimeout(() => this.navigateLeafTo(leaf, folder, id, attempts - 1), 90); return; }
    view?.navigateTo?.(id); // last resort — navigate anyway (same leaf)
  }

  /** 0.569.0: THE notification click router. Every notification that opens
   *  something declares `open: { folder, id? }` and the NotificationService
   *  sends the click here (toast button, card click, OS notification, and the
   *  history panel's Open button).
   *
   *  The rule: **a notification click never changes what an existing tab is
   *  showing.** Each one opens in its own fresh tab — clicking three teammate
   *  toasts for the same folder gives three tabs, not one tab yanked around
   *  three times. The only reuse is a tab ALREADY showing exactly that note
   *  (or that folder's home, for a folder target): it's brought forward
   *  untouched instead of duplicated — e.g. the background tab a move opens on
   *  its destination. (Filling an empty New tab the user is looking at is the
   *  exception activateViewForFolder already makes — nothing in it to
   *  overwrite.) A fresh tab still follows "New tabs open in the background";
   *  that setting is the user's call. */
  async openNotificationTarget(target: { folder: string; id?: StashpadId }): Promise<void> {
    const folder = (target.folder || "").replace(/^\/+|\/+$/g, "");
    if (!folder) return;
    const id = target.id && target.id !== ROOT_ID ? target.id : "";
    // A toast can sit for hours and the history log reopens old ones, so the
    // folder may be gone (deleted, renamed, folded away). Opening a view on a
    // missing path would quietly re-create it as a new, empty Stashpad —
    // refuse instead. The adapter check covers a vault index that lags disk.
    if (!(this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)
      && !(await this.app.vault.adapter.exists(folder).catch(() => false))) {
      notify(`Stashpad: “${folder.split("/").pop()}” isn't there anymore — it was moved, renamed or deleted.`);
      return;
    }
    const showing = this.leafShowingExactly(folder, id || ROOT_ID);
    this.trace("notif:open", { folder, note: id || null, path: showing ? "already-showing" : "fresh-tab" });
    if (showing) {
      await this.app.workspace.revealLeaf(showing);
      this.app.workspace.setActiveLeaf(showing, { focus: true });
      return;
    }
    await this.openDeepLinkTarget(folder, id, { forceNewTab: true });
  }

  /** A Stashpad tab whose folder AND focused note are exactly `folder`/`id`
   *  (ROOT_ID = the home level), deferred tabs included via their saved
   *  state. Revealing it changes nothing about what it shows. */
  private leafShowingExactly(folder: string, id: StashpadId): WorkspaceLeaf | null {
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      const view = leaf.view as { noteFolder?: string; focusId?: string } | undefined;
      const live = (view?.noteFolder ?? "").replace(/\/+$/, "");
      if (live) {
        if (live === folder && (view?.focusId || ROOT_ID) === id) return leaf;
        continue;
      }
      // A deferred tab on the default folder saves no folderOverride.
      const st = leaf.getViewState()?.state as { folderOverride?: string | null; focusId?: string } | undefined;
      const stFolder = (st?.folderOverride || this.settings.folder || "Stashpad").replace(/^\/+|\/+$/g, "");
      if (stFolder === folder && (st?.focusId || ROOT_ID) === id) return leaf;
    }
    return null;
  }

  /** 0.93.0: open `folder` in Stashpad — reusing an existing Stashpad tab
   *  already on that folder (reveal it) instead of opening a duplicate, else
   *  opening a fresh tab. Backs the file-explorer "Open folder in Stashpad"
   *  context-menu item. */
  async openFolderInStashpad(folder: string, opts: { folderSwitch?: boolean } = {}): Promise<void> {
    const cleaned = (folder || "").replace(/^\/+|\/+$/g, "");
    if (!cleaned) return;
    // 0.174.0: "Folders always open in a new tab" — skip the reuse-existing-tab
    // path entirely and open a fresh tab at the home note. Propagates to every
    // caller of this method (folders-panel row click, file-explorer menu, …).
    if (this.settings.foldersAlwaysNewTab) { this.trace("r1:open", { folder: cleaned, path: "always-new-tab" }); await this.activateViewForFolder(cleaned, opts); return; }
    const existing = await this.findStashpadLeafForFolder(cleaned);
    if (existing) {
      this.trace("r1:open", { folder: cleaned, path: "reveal-existing", deferred: !(existing.view as { noteFolder?: string })?.noteFolder });
      // 0.539.0: asked for from the New tab screen, but the folder is already
      // open — go there and close the empty tab rather than leave it behind.
      const emptyTab = this.claimEmptyTabTarget();
      this.app.workspace.revealLeaf(existing);
      this.app.workspace.setActiveLeaf(existing, { focus: true });
      emptyTab?.detach();
      // 0.302.0: unify with the folder switcher — landing on a folder always
      // shows the newest notes, whether it opens a new tab or reveals an
      // existing one. Without this, revealing an existing tab kept its stale
      // scroll (often the top), so the folder panel behaved differently from
      // the switcher (which pins bottom via setFolderOverride).
      const ev = (existing.view as unknown as { pinToBottomNow?: () => void });
      if (typeof ev?.pinToBottomNow === "function") ev.pinToBottomNow();
      return;
    }
    this.trace("r1:open", { folder: cleaned, path: "fresh-tab" });
    await this.activateViewForFolder(cleaned, opts);
  }

  /** Find an existing Stashpad leaf showing `folder` — INCLUDING deferred
   *  leaves (Obsidian defers background tabs; their `view` is a stub with no
   *  `noteFolder`, so the old live-view-only check missed them and every
   *  pinned-note / folder click spawned a DUPLICATE tab next to the active
   *  one — the "current tab hijacked + cloned" bug). Deferred matches are
   *  loaded before being returned, so callers can navigate them. */
  /** 0.330.0: file a quick-capture note into a chosen Stashpad. Prefers an
   *  already-open view for the folder (so the capture lands WITHOUT navigating
   *  you there); only opens the folder when none is open. Attachments are
   *  imported into that folder and their links appended to the body — all through
   *  the view's normal createNoteUnder / importAttachment paths. */
  async runQuickCapture(folder: string, text: string, files: File[], split = false): Promise<boolean> {
    const cleaned = (folder || "").replace(/^\/+|\/+$/g, "");
    if (!cleaned) { notify("Pick a Stashpad to capture into."); return false; }
    const view = await this.captureViewFor(cleaned);
    if (!view) return false;
    let body = text;
    for (const f of files) {
      const link = await view.captureImport(f);
      if (link) body += (body ? "\n" : "") + link;
    }
    // 0.364.2: split toggle — file each chunk (per the configured split mode) as
    // its own note, mirroring the composer's split-on-send. Same splitIntoChunks
    // the composer uses, so attachment-link-only chunks behave identically.
    let made = 0;
    if (split) {
      const chunks = splitIntoChunks(body, this.settings.splitMode).filter((c) => c.trim());
      for (const c of (chunks.length ? chunks : [body])) if (await view.captureNote(c)) made++;
    } else {
      if (await view.captureNote(body)) made = 1;
    }
    if (made) {
      const where = cleaned.split("/").pop();
      this.notifications.show({ message: made > 1 ? `Captured ${made} notes to “${where}”` : `Captured to “${where}”`, kind: "success", category: "system", folder: cleaned });
    }
    return made > 0;
  }

  /** 0.583.0: the Stashpad view that new notes for `folder` are created
   *  through — an open tab on that folder if there is one (the note lands
   *  WITHOUT navigating you there), else the folder opened. Shared by quick
   *  capture and the Focus picker's "Create new". Notifies and returns null on
   *  failure. */
  private async captureViewFor(folder: string): Promise<StashpadView | null> {
    // 0.618.0: quick capture / Focus "Create new" into a secure folder would
    // import attachments as plain files before createNoteUnder refuses the note.
    const secureAt = this.secureFolderOf(folder);
    if (secureAt) { notify(`“${secureAt.split("/").pop() || secureAt}” is a secure folder. Nothing can be added to it until a later version of Stashpad.`); return null; }
    let leaf = await this.findStashpadLeafForFolder(folder);
    if (!leaf) leaf = await this.activateViewForFolder(folder);
    if (!leaf) { notify(`Couldn't open “${folder}”.`); return null; }
    try { await (leaf as unknown as { loadIfDeferred?: () => Promise<void> }).loadIfDeferred?.(); } catch { /* reveal still works */ }
    const view = leaf.view;
    if (!(view instanceof StashpadView)) { notify("Stashpad view not ready — try again."); return null; }
    return view;
  }

  /** 0.583.0: create one note at `folder`'s root through the normal composer
   *  path (createNoteUnder: template, author, undo, synthetic row) and return
   *  its file. Used by the Focus picker's "Create new". */
  async createNoteInFolder(folder: string, text: string): Promise<TFile | null> {
    const cleaned = (folder || "").replace(/^\/+|\/+$/g, "");
    if (!cleaned || !text.trim()) return null;
    const view = await this.captureViewFor(cleaned);
    if (!view) return null;
    const id = await view.captureNote(text.trim());
    if (!id) return null;
    const viaTree = view.tree.get(id)?.file ?? null;
    if (viaTree) return viaTree;
    // Fallback: filenames end in -<id> (slug-service buildFilename).
    return this.app.vault.getMarkdownFiles().find((f) => (f.parent?.path ?? "") === cleaned && f.basename.endsWith(`-${id}`)) ?? null;
  }

  private async findStashpadLeafForFolder(folder: string): Promise<WorkspaceLeaf | null> {
    const cleaned = folder.replace(/\/+$/, "");
    const leaves = this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE);
    const live = leaves.find((l) => !(l as any).isDeferred && (((l.view as any)?.noteFolder ?? "").replace(/\/+$/, "")) === cleaned);
    if (live) return live;
    const deferred = leaves.find((l) => (l as any).isDeferred
      && ((l.getViewState()?.state as { folderOverride?: string } | undefined)?.folderOverride ?? "").replace(/\/+$/, "") === cleaned);
    if (deferred) {
      try { await (deferred as any).loadIfDeferred?.(); } catch { /* fall through — reveal still works */ }
      return deferred;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // 0.269.0: open Stashpad notes IN Stashpad.
  //
  // With the setting on, a Stashpad note that lands in an ordinary editor tab
  // — the quick switcher, a wikilink from another note, the file explorer, a
  // search hit — is taken out of that tab and shown inside Stashpad instead.
  // The point is not having to find your way back to Stashpad after Obsidian's
  // own navigation drops you in the editor.
  //
  // Two problems shape the design, and both are solved structurally rather
  // than by timing, because a timer or a "busy" flag races and the failure
  // mode of a race here is an infinite loop.
  //
  // 1. Stashpad's OWN "Open in Obsidian editor" must still reach the editor.
  //    Every place Stashpad deliberately opens an editor stamps the leaf with
  //    `EDITOR_BYPASS` first, and the interceptor honours that stamp. It is a
  //    property of the leaf, so it holds however many file-open events fire.
  //    A leaf opened by the user is unstamped, so it is intercepted.
  //
  // 2. The interceptor must never fight itself. It closes the leaf it
  //    intercepted; that leaf can never fire again. Redirecting to Stashpad
  //    opens a Stashpad VIEW, not a markdown file, so it never re-enters here.
  //    Third-party switchers all bottom out in the same `file-open` event —
  //    that is what makes this the right hook: it is not tied to any
  //    particular way of opening a note.
  //
  // Not intercepted: notes already open in a tab (switching to an existing
  // editor tab is honoured — closing a tab the user deliberately holds open
  // would be hostile), a leaf that is not the active one (a split or a
  // background tab is a deliberate placement), and non-Stashpad notes.
  // ---------------------------------------------------------------------------

  /** Set on a leaf by every Stashpad-initiated editor open, checked by the
   *  interceptor. Symbol-keyed so it cannot collide with anything Obsidian or
   *  another plugin puts on the leaf. */
  static readonly EDITOR_BYPASS = Symbol.for("stashpad.editorBypass");

  /** Mark a leaf as a deliberate editor open, exempt from interception. Every
   *  Stashpad code path that opens an editor on purpose must call this before
   *  `openFile` — the deep-link `open` action, "Open in Obsidian editor", the
   *  aggregate view, the index builder. */
  markEditorBypass(leaf: WorkspaceLeaf, file: TFile): void {
    const bag = leaf as unknown as Record<symbol, unknown>;
    bag[StashpadPlugin.EDITOR_BYPASS] = true;
    bag[StashpadPlugin.EDITOR_BYPASS_PATH] = file.path;
  }

  private installStashpadNoteRouter(): void {
    this.registerEvent(this.app.workspace.on("file-open", (file) => {
      const leaf = this.app.workspace.activeLeaf;
      if (!leaf) return;
      const isMarkdownLeaf = leaf.view?.getViewType?.() === "markdown";
      // `file-open` carries no leaf, so we read the active one — but that is
      // only trustworthy when it actually DISPLAYS the opened file. On a tab
      // close / focus shift the active leaf is some other tab that merely
      // regained focus, and acting on it closed the wrong tab (0.269.1).
      const shows = (leaf.view as unknown as { file?: TFile } | undefined)?.file;
      const pertains = file instanceof TFile && shows?.path === file.path;

      // Record file-per-leaf on EVERY markdown open, BEFORE any early return.
      // Previously this only ran as the last guard, so a tab Stashpad itself
      // opened (bypass → early return) was never recorded; when its bypass was
      // later cleared, the "already had this file" guard was blind and the tab
      // got routed away and detached. Record first, decide after.
      let hadBefore = false;
      if (pertains && isMarkdownLeaf) hadBefore = this.leafHadFileBefore(leaf, file as TFile);

      if (!this.settings.openNotesInStashpad) return;
      if (!(file instanceof TFile) || file.extension !== "md") return;
      // Only an ordinary editor tab is a candidate. A Stashpad view is where
      // we are sending things, and anything else is a deliberate placement.
      if (!isMarkdownLeaf) return;
      if (!pertains) return;
      if ((leaf as unknown as Record<symbol, boolean>)[StashpadPlugin.EDITOR_BYPASS]) return;
      if (!this.isStashpadNoteFile(file)) return;
      // A tab that was ALREADY showing this note is the user switching to a
      // tab they kept open, not opening the note afresh. Leave it be.
      if (hadBefore) return;
      this.trace("route:note-to-stashpad", { path: file.path });
      // Redirect first, then close. If revealing fails for any reason the tab
      // stays where it is, and the user is not left with nothing open.
      void this.revealNoteInStashpad(file).then(() => {
        // Re-check: the user may have moved on during the await.
        if (leaf.view?.getViewType?.() === "markdown"
          && (leaf.view as unknown as { file?: TFile }).file?.path === file.path) {
          leaf.detach();
        }
      }).catch(() => { /* leave the editor tab open */ });
    }));
    // Clear a bypass stamp once the leaf's file changes away from the one it
    // was opened on. Done on file-open rather than on a timer, so it is exact.
    //
    // 0.269.1: this used to fire on ANY file-open while the stamped leaf merely
    // happened to be active — including `file-open` with NO file (which Obsidian
    // emits when a tab closes). That stripped the bypass from a tab Stashpad had
    // deliberately opened, and the router then closed it. Clear only when this
    // leaf genuinely moved to a DIFFERENT file of its own.
    this.registerEvent(this.app.workspace.on("file-open", (file) => {
      if (!(file instanceof TFile)) return; // a fileless open is not "moved away"
      const leaf = this.app.workspace.activeLeaf;
      if (!leaf) return;
      const bag = leaf as unknown as Record<symbol, unknown>;
      if (!bag[StashpadPlugin.EDITOR_BYPASS]) return;
      // The event must pertain to THIS leaf — i.e. it is the tab now showing it.
      const shows = (leaf.view as unknown as { file?: TFile } | undefined)?.file;
      if (shows?.path !== file.path) return;
      const stampedFor = bag[StashpadPlugin.EDITOR_BYPASS_PATH];
      if (typeof stampedFor === "string" && stampedFor !== file.path) {
        delete bag[StashpadPlugin.EDITOR_BYPASS];
        delete bag[StashpadPlugin.EDITOR_BYPASS_PATH];
      }
    }));
  }

  /** The bypass is tied to the file it was granted for, so a wikilink followed
   *  from a bypassed tab is routed like any other open. */
  static readonly EDITOR_BYPASS_PATH = Symbol.for("stashpad.editorBypassPath");

  /** Did this leaf already hold `file` before the current open? Tracked
   *  per-leaf so "switch to a tab I left open" is distinguishable from "open
   *  this note in a tab that had something else". */
  private lastFileByLeaf = new WeakMap<WorkspaceLeaf, string>();
  private leafHadFileBefore(leaf: WorkspaceLeaf, file: TFile): boolean {
    const prev = this.lastFileByLeaf.get(leaf);
    this.lastFileByLeaf.set(leaf, file.path);
    return prev === file.path;
  }

  /** 0.76.19: true when `file` is a Stashpad note — lives in a known
   *  Stashpad folder AND has an `id` in frontmatter. */
  // 0.283.0 (teams): incoming-teammate-note notifications. `teamNotifyArmed`
  // gates out the startup sync storm; `teamNotifySeen` dedupes create+modify
  // double-fires (path -> last-notified ms).
  private teamNotifyArmed = false;
  private teamNotifySeen = new Map<string, number>();
  // 0.500.0: note ids we've already notified about OR baselined at startup.
  // Shared by the file-event path and the network-drive poll so neither
  // re-notifies the other's finds, and pre-existing notes never notify.
  private teamNotifiedIds = new Set<string>();
  // 0.526.4: folders whose existing notes are already in teamNotifiedIds. A
  // folder that only becomes discoverable later (lower import-exclude prefix,
  // newly claimed, synced in) was never baselined, so the poll used to fire
  // one persistent notice per old teammate note in it. Never pruned: a folder
  // that was ever baselined keeps notifying normally for new notes.
  private teamNotifyBaselineDirs = new Set<string>();
  private teamPollTimer: number | null = null;

  private queueTeamNotify(file: TFile): void {
    if (!this.teamNotifyArmed || !this.settings.teamNotifications) return;
    // Frontmatter isn't in the cache yet on `create`; defer a beat, then read it.
    window.setTimeout(() => this.handleTeamNotify(file, 0), 400);
  }

  /** All Stashpad note files (frontmatter-backed, non-stub) under `dirs`. */
  private teamNotifyCandidateFiles(dirs: string[]): TFile[] {
    const roots = dirs.map((d) => d.replace(/\/+$/, ""));
    return this.app.vault.getMarkdownFiles().filter((f) => {
      if (f.path.includes("/_authors/")) return false;
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      return roots.includes(dir);
    });
  }

  /** Public: re-baseline and restart the poll after a settings change. */
  restartTeamNotifyPoll(): void { if (this.teamNotifyArmed) this.startTeamNotifyPoll(); }

  /** Mark every note already in `dirs` as seen, without notifying, and record
   *  the folders as baselined. */
  private seedTeamNotifyBaseline(dirs: string[]): void {
    for (const f of this.teamNotifyCandidateFiles(dirs)) {
      const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
      if (typeof id === "string" && id) this.teamNotifiedIds.add(id);
    }
    for (const d of dirs) this.teamNotifyBaselineDirs.add(d.replace(/\/+$/, ""));
  }

  /** Start (or restart) the network-drive fallback poll. File-change events
   *  don't cross machines on a shared network drive, so a coworker's note
   *  written on another Mac never fires vault.on("create"); this scans for
   *  notes new since the last pass and notifies for them. Baselines the
   *  current note set as "already seen" so it never floods on first run. */
  private startTeamNotifyPoll(): void {
    if (this.teamPollTimer != null) { window.clearInterval(this.teamPollTimer); this.teamPollTimer = null; }
    // Baseline: every note that already exists is "seen" (don't notify for
    // the backlog — same philosophy as teamNotifyArmed suppressing the
    // startup create-storm).
    this.seedTeamNotifyBaseline(this.discoverStashpadFolders());
    const secs = this.settings.teamNotifyPollSeconds;
    if (!this.settings.teamNotifications || !secs || secs <= 0) return;
    this.teamPollTimer = window.setInterval(() => this.pollTeamNotify(), Math.max(15, secs) * 1000);
    this.registerInterval(this.teamPollTimer);
  }

  /** One poll pass: notify for notes new-to-us in watched/Stashpad folders,
   *  regardless of their created time (a network-synced note can surface
   *  long after it was created). Dedupe is by note id via teamNotifiedIds. */
  private pollTeamNotify(): void {
    if (!this.settings.teamNotifications) return;
    // 0.526.4: a folder that became discoverable since the last baseline
    // brings its whole backlog with it — seed those notes silently instead of
    // treating each one as news. Seeds from every discovered folder, not just
    // the watched ones, so watching such a folder later can't flood either.
    // Discovery is memoized, and the default (no watched folders) config
    // already called it on every pass, so this adds no vault walk there.
    const discovered = this.discoverStashpadFolders();
    const fresh = discovered.filter((d) => !this.teamNotifyBaselineDirs.has(d.replace(/\/+$/, "")));
    if (fresh.length) this.seedTeamNotifyBaseline(fresh);
    const watched = (this.settings.watchedFolders ?? []).map((f) => f.replace(/\/+$/, "")).filter(Boolean);
    const dirs = watched.length ? watched : discovered;
    for (const f of this.teamNotifyCandidateFiles(dirs)) {
      const id = this.app.metadataCache.getFileCache(f)?.frontmatter?.id;
      if (typeof id !== "string" || !id || this.teamNotifiedIds.has(id)) continue;
      this.handleTeamNotify(f, 0, { ignoreRecency: true });
    }
  }

  private handleTeamNotify(file: TFile, attempt: number, opts?: { ignoreRecency?: boolean }): void {
    if (!this.settings.teamNotifications) return;
    const cur = this.app.vault.getAbstractFileByPath(file.path);
    if (!(cur instanceof TFile)) return; // already gone / renamed
    const dir = cur.parent?.path?.replace(/\/+$/, "") ?? "";
    const folders = this.discoverStashpadFolders().map((f) => f.replace(/\/+$/, ""));
    if (!folders.includes(dir)) return; // not a Stashpad note folder

    const fm = this.app.metadataCache.getFileCache(cur)?.frontmatter as Record<string, unknown> | undefined;
    if (!fm || typeof fm.id !== "string" || !fm.id) {
      // The cache may still be parsing — one retry, then give up.
      if (attempt < 1) window.setTimeout(() => this.handleTeamNotify(file, attempt + 1), 1200);
      return;
    }

    // Cross-path dedupe with the poll (and with a prior notify for this note).
    if (this.teamNotifiedIds.has(fm.id)) return;

    const now = Date.now();
    if (now - (this.teamNotifySeen.get(cur.path) ?? 0) < 60000) return; // recent dupe
    // Keep the dedupe map from growing without bound over a long session: once
    // it's large, drop entries older than the 60s dedupe window (they can't
    // suppress anything anymore).
    if (this.teamNotifySeen.size > 500) {
      for (const [k, ts] of this.teamNotifySeen) if (now - ts > 60000) this.teamNotifySeen.delete(k);
    }

    // Someone ELSE authored it.
    const author = parseAuthorRef(fm.author);
    const myId = (this.settings.authorId ?? "").trim();
    if (!author || !author.id || author.id === myId) return;
    // 0.501.0: bot authors (Claude, ChatGPT, …) are not teammates — never notify.
    if (this.authorRegistry.get(author.id)?.bot) return;

    // Recency guard: a bulk sync can replay old notes as `create`. Only notify
    // for notes created within the last 30 minutes. Skipped for the poll path,
    // where "new to teamNotifiedIds" already means genuinely-new-to-us — a
    // note synced late from a network drive is often >30 min old on arrival.
    if (!opts?.ignoreRecency) {
      const created = typeof fm.created === "string" ? Date.parse(fm.created) : NaN;
      if (Number.isFinite(created) && now - created > 30 * 60 * 1000) return;
    }

    // Watch / mute scope.
    const s = this.settings;
    if ((s.mutedAuthors ?? []).includes(author.id)) return;
    const mutedFolders = (s.mutedFolders ?? []).map((f) => f.replace(/\/+$/, ""));
    if (mutedFolders.includes(dir)) return;
    const watched = (s.watchedFolders ?? []).map((f) => f.replace(/\/+$/, "")).filter(Boolean);
    if (watched.length && !watched.includes(dir)) return;

    this.teamNotifySeen.set(cur.path, now);
    this.teamNotifiedIds.add(fm.id);
    const known = this.authorRegistry.get(author.id);
    const who = (known?.name || author.name || "A teammate").trim();
    const title = this.deriveNoteTitle(cur, fm);
    const leaf = dir.slice(dir.lastIndexOf("/") + 1) || dir;
    this.notifications.show({
      message: `${who} added a note\n“${title}” in ${leaf}`,
      kind: "info",
      category: "team",
      // 0.300.0: team-collab notifications are persistent (duration: 0) — a
      // teammate's incoming change stays until the user dismisses it, so it
      // isn't missed while away from the window.
      duration: 0,
      folder: dir,
      desktop: !!s.teamNotificationsDesktop,
      authorId: author.id,
      affectedIds: [fm.id],
      affectedAuthorIds: [author.id],
      // 0.569.0: through the notification router → always a fresh tab. It used
      // revealNoteInStashpad, which navigated the tab you already had on that
      // folder over to the teammate's note.
      open: { folder: dir, id: fm.id, body: true },
    });
  }

  /** Best-effort human title for a teammate's note: the first heading if the
   *  note has one, else the de-slugged filename. Cheap + cache-only. */
  private deriveNoteTitle(file: TFile, _fm: Record<string, unknown>): string {
    const h = this.app.metadataCache.getFileCache(file)?.headings?.[0]?.heading?.trim();
    if (h) return h;
    // 0.580.0: skip a date-time file-name prefix; otherwise the same rule as before.
    const named = splitDatePrefix(file.basename)?.rest || file.basename;
    const base = named.replace(/-[a-z0-9]{6,}$/i, "").replace(/[-_]+/g, " ").trim();
    return base || file.basename;
  }

  private isStashpadNoteFile(file: TFile): boolean {
    const dir = file.parent?.path?.replace(/\/+$/, "") ?? "";
    if (!this.discoverStashpadFolders().includes(dir)) return false;
    const id = this.app.metadataCache.getFileCache(file)?.frontmatter?.id;
    return typeof id === "string" && id.length > 0;
  }

  /** 0.76.19: focus `file`'s note inside Stashpad. Reuses an open
   *  Stashpad tab already on that folder (reveals + navigates it);
   *  otherwise opens a fresh tab on the folder, then navigates to the
   *  note's id. */
  async revealNoteInStashpad(file: TFile): Promise<void> {
    const folder = file.parent?.path?.replace(/\/+$/, "") ?? "";
    // readId: a bare all-digit id is a YAML number, and `typeof !== "string"`
    // refused those notes as "not a Stashpad note".
    const id = readId(this.app.metadataCache.getFileCache(file)?.frontmatter?.id);
    if (!folder || !id) {
      notify("That note isn't a Stashpad note.");
      return;
    }
    await this.revealNoteByRef(folder, id);
  }

  /** 0.256.0: the jump button for an adoption notification.
   *
   *  Adopting a note leaves it somewhere the user wasn't looking — that is the
   *  whole point of adoption — so the notification needs to be able to take
   *  them there. One note: open that note. Several: open the note they were all
   *  adopted UNDER, which for an orphan fix is the folder's home note (adoption
   *  sets `parent` to ROOT_ID).
   *
   *  A batch can span folders, and there is no single parent then. Rather than
   *  drop the button or pick a folder silently, it targets the folder with the
   *  most adopted notes and NAMES it in the label, so the button never lands
   *  somewhere the label didn't promise.
   *
   *  Returns undefined when there's nothing to open — a button that can't
   *  resolve a target is worse than no button.
   *
   *  0.569.0: returns a notification `open` target (was a hand-built action
   *  calling revealNoteInStashpad, which navigated an existing tab). The note
   *  id is resolved now rather than at click time: the cache first, then the
   *  `-<id>` filename suffix (the cache can lag a just-stamped id); if neither
   *  has it yet, the button opens the folder's home, which is where the
   *  adopted note sits. */
  adoptionOpenTarget(files: TFile[]): NotificationOpen | undefined {
    // Only offer a jump for notes that actually live in a Stashpad folder.
    // `adoptNote` can be run on the active note wherever it sits, and a button
    // that opens a Stashpad view onto a folder that isn't one is worse than no
    // button at all.
    const stashpadFolders = new Set(this.discoverStashpadFolders().map((f) => f.replace(/\/+$/, "")));
    const usable = files.filter((f) =>
      f instanceof TFile && stashpadFolders.has(f.parent?.path?.replace(/\/+$/, "") ?? ""));
    if (usable.length === 0) return undefined;
    if (usable.length === 1) {
      const file = usable[0];
      const folder = file.parent?.path?.replace(/\/+$/, "") ?? "";
      const id = readId(this.app.metadataCache.getFileCache(file)?.frontmatter?.id)
        ?? parseIdFromFilename(file.basename);
      return id ? { folder, id, button: "Open note" } : { folder, button: "Open home" };
    }
    const byFolder = new Map<string, number>();
    for (const f of usable) {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (dir) byFolder.set(dir, (byFolder.get(dir) ?? 0) + 1);
    }
    if (byFolder.size === 0) return undefined;
    let target = "";
    let best = -1;
    for (const [dir, n] of byFolder) if (n > best) { target = dir; best = n; }
    const spansFolders = byFolder.size > 1;
    const leaf = target.slice(target.lastIndexOf("/") + 1);
    return { folder: target, button: spansFolders ? `Open ${leaf} home` : "Open home" };
  }

  /** 0.174.0: Stashpad notes (in a discovered folder, with an id) that reference
   *  `attachment` — either via a body embed/link (metadataCache.resolvedLinks)
   *  or via the canonical `attachments` frontmatter array. Deduped, folder order.
   *  Backs "Open in Stashpad" on a non-md attachment file. */
  findStashpadNotesEmbedding(attachment: TFile): TFile[] {
    const target = attachment.path;
    // PERF: iterate metadataCache.resolvedLinks (only notes that link to
    // ANYTHING, keyed lookups) instead of scanning every markdown file with a
    // getFileCache + getFirstLinkpathDest per note. resolvedLinks captures body
    // `![[attachment]]` embeds/links — how attachments are referenced — which is
    // the case Stashpad notes use (an added attachment is body-embedded). This is
    // O(linked notes) cheap lookups; the old scan hung on large vaults.
    const resolved = this.app.metadataCache.resolvedLinks || {};
    const out: TFile[] = [];
    for (const src of Object.keys(resolved)) {
      if (!resolved[src][target]) continue;
      const f = this.app.vault.getAbstractFileByPath(src);
      if (f instanceof TFile && this.isStashpadNoteFile(f)) out.push(f);
    }
    return out;
  }

  /** 0.174.0: "Open in Stashpad" for a non-md attachment — reveal the Stashpad
   *  note that embeds it. If several notes embed the same file, pick one from a
   *  list of the parent notes. `preNotes` avoids a second scan when the caller
   *  (the menu builder) already computed the matches. */
  async revealAttachmentInStashpad(file: TFile, preNotes?: TFile[]): Promise<void> {
    const notes = preNotes ?? this.findStashpadNotesEmbedding(file);
    if (notes.length === 0) { notify("No Stashpad note references this attachment."); return; }
    if (notes.length === 1) { await this.revealNoteInStashpad(notes[0]); return; }
    new AttachmentParentPicker(this.app, notes, (note) => void this.revealNoteInStashpad(note)).open();
  }

  /** 0.549.0: the way BACK from the Showcase — show `id` as a highlighted,
   *  selected row in its own level, in the folder's Stashpad tab (the one in
   *  front if there are several), rather than zooming into it the way
   *  revealNoteByRef does.
   *  - Already the level the list is inside → cursor onto that heading.
   *  - In another level → move the list to its parent level first (by path,
   *    so an orphan goes to Home), then select + flash the row once drawn.
   *  - The list is in its context view → leave it first (that view doesn't
   *    show the level's rows).
   *  - On the right level but not listed (a filter, find) → open it on its
   *    own, with a notice, as revealNoteByRef always did. */
  async revealRowByRef(folder: string, id: StashpadId): Promise<void> {
    const clean = folder.replace(/\/+$/, "");
    const leaf = preferredStashpadLeafOnFolder(this.app, this, clean, { normalize: true })
      ?? (await this.findStashpadLeafForFolder(clean))
      ?? (await this.activateViewForFolder(clean));
    if (!leaf) return;
    await this.app.workspace.revealLeaf(leaf);
    this.app.workspace.setActiveLeaf(leaf, { focus: true });
    type ListLike = {
      revealAndSelectNote?: (id: StashpadId) => void; revealHeadingRow?: () => void; navigateTo?: (id: StashpadId) => void;
      tree?: { get(id: StashpadId): unknown; pathTo(id: StashpadId): Array<{ id: StashpadId }> };
      currentChildren?: Array<{ id: StashpadId }>; focusId?: StashpadId;
      contextView?: unknown; exitContextView?: () => void;
    };
    let moves = 0;
    let unlisted = 0;
    const attempt = (left: number): void => {
      // The tab was closed while we waited: stop (never steer another tab).
      if (!this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE).includes(leaf)) return;
      const v = leaf.view as unknown as ListLike;
      if (typeof v?.revealAndSelectNote === "function" && v.tree?.get(id)) {
        if (v.contextView && v.exitContextView) v.exitContextView();
        if (v.focusId === id && v.revealHeadingRow) { v.revealHeadingRow(); return; }
        if (v.currentChildren?.some((n) => n.id === id)) { v.revealAndSelectNote(id); return; }
        const path = v.tree.pathTo(id);
        const parent = path.length > 1 ? path[path.length - 2].id : ROOT_ID;
        if (v.focusId !== parent) {
          if (moves < 2) { moves++; v.navigateTo?.(parent); } // twice at most: a tab restoring its own focus can undo the first
        } else if (++unlisted > 6) { // ~0.5 s for the level to draw
          v.navigateTo?.(id);
          notify("Stashpad: that note is hidden in this list right now (a filter or search), so it opened on its own.");
          return;
        }
      }
      if (left > 0) window.setTimeout(() => attempt(left - 1), 90);
      else this.navigateLeafTo(leaf, clean, id); // never got ready: the old behaviour
    };
    attempt(30);
  }

  /** Open a note by folder+id: REUSE an existing Stashpad tab on that folder
   *  (deferred ones included) and navigate it; only open a NEW tab when there
   *  isn't one. The single entry point for every "jump to this note" click —
   *  file reveals AND pinned/shared/task panel rows — so they all behave the
   *  same (0.99.2: unified; the Pinned panel used to always open a new tab). */
  async revealNoteByRef(folder: string, id: StashpadId): Promise<void> {
    const clean = folder.replace(/\/+$/, "");
    const existing = await this.findStashpadLeafForFolder(clean);
    if (existing) {
      this.app.workspace.revealLeaf(existing);
      // Focus follows the click — revealLeaf alone leaves the old tab active.
      this.app.workspace.setActiveLeaf(existing, { focus: true });
      this.navigateLeafTo(existing, clean, id);
      return;
    }
    // 0.86.4: the freshly-opened view may still be loading its tree —
    // navigateLeafTo polls until ready, so it opens in ONE click instead of
    // landing on Home and navigating only on the second.
    const leaf = await this.activateViewForFolder(clean);
    this.navigateLeafTo(leaf, clean, id);
  }

  /** 0.171.0: open the due-date / assignee scheduler for a task referenced by
   *  folder + id — backs the due-reminder toast's Snooze control. Reveals the
   *  note in its Stashpad view first (so undo + authorship bind to that view
   *  and the user sees the task), then opens the scheduler on that node. */
  async openSchedulerForRef(folder: string, id: StashpadId): Promise<void> {
    const clean = folder.replace(/\/+$/, "");
    // 0.305.0: the snooze control must NEVER hijack the tab the user is looking
    // at — always open the task in a FRESH tab (deep-link-style), then open the
    // scheduler on it. `forceNewTab` skips the reuse-existing-tab path entirely.
    await this.openDeepLinkTarget(clean, id, { forceNewTab: true });
    // A freshly-opened view loads its tree asynchronously; wait for the node to
    // exist before opening the scheduler (so cmdSetDue targets it, with undo).
    // Fall back to the file-based scheduler if the tree never resolves.
    const deadline = Date.now() + 3000;
    const trySchedule = (): void => {
      const view = this.app.workspace.activeLeaf?.view;
      if (view instanceof StashpadView && view.tree?.get(id)) { view.cmdSetDue(view.tree.get(id)); return; }
      if (Date.now() < deadline) { window.setTimeout(trySchedule, 80); return; }
      const file = this.resolveNoteFileInFolder(clean, id);
      if (file) void this.openFullDuePicker(file, clean);
      else notify("Couldn’t open the scheduler for that task.");
    };
    trySchedule();
  }

  /** Resolve a note's frontmatter `id` → its TFile within `folder` (direct
   *  children only — matches Stashpad's one-folder-per-view model). Returns
   *  null if no note in that folder carries the id. */
  resolveNoteFileInFolder(folder: string, id: string): TFile | null {
    const dir = folder.replace(/\/+$/, "");
    for (const f of this.app.vault.getMarkdownFiles()) {
      if ((f.parent?.path?.replace(/\/+$/, "") ?? "") !== dir) continue;
      // 0.527.0: number-or-text — a deep link carries "42", an unswept note's id is 42.
      if (sameId(this.app.metadataCache.getFileCache(f)?.frontmatter?.id, id)) return f;
    }
    return null;
  }

  /** Open the gate for deep links and replay anything that arrived before it.
   *  Called once, from `onload`, at the first point where a link can actually be
   *  served. Replays in arrival order and sequentially — two links racing into
   *  `setViewState` was the original reason multi-link opens needed staggering.
   *  Idempotent: a second call finds the queue empty. */
  /** Backstop for a link that queued and was never drained — which means
   *  `onload` never reached the drain point, i.e. it threw on the way. Rare,
   *  but the failure it produces is the worst kind: the link is gone and
   *  nothing anywhere said so. Thirty seconds is far longer than any real
   *  startup, so firing at all means the load genuinely failed; say so rather
   *  than letting the link disappear. Armed once per queued batch. */
  private armDeepLinkWatchdog(): void {
    if (this.deepLinkWatchdog) return;
    this.deepLinkWatchdog = window.setTimeout(() => {
      this.deepLinkWatchdog = 0;
      const stuck = this.pendingDeepLinks.length;
      if (!stuck) return;               // drained normally — nothing to report
      this.pendingDeepLinks = [];
      this.trace("link:stuck", { count: stuck });
      notify(`Stashpad couldn't open ${stuck === 1 ? "a link" : `${stuck} links`} — the plugin was still starting up. Click the link again.`);
    }, 30_000);
    this.register(() => { if (this.deepLinkWatchdog) window.clearTimeout(this.deepLinkWatchdog); });
  }

  private drainDeepLinks(): void {
    this.deepLinksReady = true;
    const queued = this.pendingDeepLinks;
    this.pendingDeepLinks = [];
    if (queued.length === 0) return;
    this.trace("link:drain", { queued: queued.length });
    void (async (): Promise<void> => {
      for (const params of queued) {
        // Per-link, not per-queue: an exception on one link used to abandon
        // every link behind it in the drain, silently — the exact failure this
        // queue exists to prevent, moved one layer in.
        try { await this.handleDeepLink(params, { queued: true }); }
        catch (e) {
          console.error("[Stashpad] deep link failed", e);
          this.trace("link:error", { folder: params.folder, note: params.note });
          notify("A Stashpad link couldn’t be opened — see the console for details.");
        }
      }
    })();
  }

  /** Handle an `obsidian://stashpad?…` deep link. Resolve → activate → reveal →
   *  run macro. Any unresolved target is a LOUD failure (Notice), never a silent
   *  no-op. See `docs/deep-links-plan.md`. */
  async handleDeepLink(
    params: { folder?: string; note?: string; run?: string; action?: string; vault?: string; tab?: string },
    opts: {
      forceNewTab?: boolean; silent?: boolean; queued?: boolean;
      /** false when the CALLER owns the log entry for this link (the clipboard
       *  probe logs it as `clipboard`, not `received` — one event, one row). */
      log?: boolean;
      /** Where the link landed, for a caller that needs to undo it. */
      onLanding?: (landing: DeepLinkLanding, title: string | null) => void;
      /** 0.525.0: why it failed, for a `silent` caller that reports on its own
       *  (the paste box and the clipboard probe), so a refused link isn't
       *  reported as "not found". `reason` has no "Stashpad link: " prefix. */
      onFail?: (outcome: LinkLogOutcome, reason: string) => void;
    } = {},
  ): Promise<boolean> {
    const folder = (params.folder || "").replace(/^\/+|\/+$/g, "");
    const noteId = (params.note || "").trim();
    const viewName = ((params as { view?: string }).view || "").trim();
    const actions = parseRunActions(params);
    const url = this.canonicalLinkFor(params);
    // 0.525.0: `outcome` — the nest guard's refusal logs as "refused", not
    // "not found"; the folder is there, the link just can't open it.
    const fail = (msg: string, outcome: LinkLogOutcome = "not-found"): boolean => {
      if (!opts.silent) notify(msg);
      const reason = msg.replace(/^Stashpad link: /, "");
      opts.onFail?.(outcome, reason);
      if (opts.log === false) return false;
      void this.recordLink({ kind: "received", url, folder, noteId: noteId || null, view: viewName || null, title: null, outcome, detail: reason });
      return false;
    };

    // 0.334.0: a saved-view link (`?view=<name>`) opens that view from settings —
    // the saved state carries its own folder/filter/focus. Only ever opens the
    // user's OWN saved views (no data crosses from the link), so it's safe even
    // from an untrusted note.
    if (viewName) {
      const saved = (this.settings.savedViews ?? []).find((x) => x.name === viewName);
      if (!saved) return fail(`Stashpad link: saved view “${viewName}” not found.`);
      await new Promise<void>((resolve) => this.app.workspace.onLayoutReady(() => resolve()));
      try {
        await this.openSavedView(saved.state);
        this.deepLinksServed++;
        if (opts.log !== false) void this.recordLink({ kind: "received", url, folder: typeof saved.state?.folder === "string" ? saved.state.folder : "", noteId: null, view: viewName, title: null, outcome: "opened" });
        if (!opts.silent) {
          this.notifications.show({ message: `Opened the saved view **${viewName}** from a link.`, kind: "success", category: "link", duration: this.settings.deepLinkReceiptSticky ? 0 : 8000 });
        }
        return true;
      }
      catch (e) { return fail(`Stashpad link: couldn't open view “${viewName}”: ${(e as Error).message}`); }
    }

    // 0.533.0: a tab link (`?tab=showcase&folder=…`) opens one of the non-list
    // Stashpad tabs. Checked before the folder guard below: most tabs are
    // vault-wide and carry no folder at all.
    const tabRaw = (params.tab || "").trim().toLowerCase();
    if (tabRaw) {
      if (!isDeepLinkTab(tabRaw)) return fail(`Stashpad link: unknown tab “${tabRaw}”.`);
      return await this.handleTabLink(tabRaw, folder, noteId, url, opts, fail);
    }

    // 1. Guard + resolve. Returns false (not thrown) on a bad link so a batch
    // caller can tally how many actually opened. `silent` suppresses the Notice
    // when the caller intends to hand off / report a tally instead.
    if (!folder) return fail("Stashpad link: missing “folder”.");
    const dir = this.app.vault.getAbstractFileByPath(folder);
    if (!(dir instanceof TFolder)) {
      // 0.558.0: the folder was folded into another Stashpad — follow it there.
      // Own keys only: a link's folder is untrusted, and "constructor" /
      // "__proto__" would otherwise hit Object.prototype.
      const map = this.settings.foldedFolders ?? {};
      const fold = Object.prototype.hasOwnProperty.call(map, folder) ? map[folder] : undefined;
      const hops = ((opts as { foldHops?: number }).foldHops ?? 0);
      if (fold && typeof fold.into === "string" && fold.into && hops < 8 && fold.into !== folder) {
        const mapped = !noteId || noteId === ROOT_ID ? fold.containerId : (fold.idRemap?.[noteId] ?? noteId);
        if (!opts.silent && hops === 0) notify(`“${folder.split("/").pop()}” was folded into “${fold.into.split("/").pop()}” — opening it there.`);
        return this.handleDeepLink({ ...params, folder: fold.into, note: mapped }, { ...opts, foldHops: hops + 1 } as typeof opts);
      }
      return fail(`Stashpad link: folder “${folder}” not found.`);
    }

    // 2. Wait for the workspace to settle. On a cross-vault jump Obsidian may
    // still be laying out when the handler fires, so activate/reveal would find
    // no leaf to mount into. onLayoutReady fires immediately if already ready
    // (the common same-vault path), so this is a no-op there.
    await new Promise<void>((resolve) => this.app.workspace.onLayoutReady(() => resolve()));
    // 0.522.0: a link names any folder, so it could make a Stashpad inside (or
    // around) another one. Checked after layout-ready so the cache has had its
    // chance; the disk look keeps an existing Stashpad from being refused.
    const nest = await this.checkNewStashpadFolderOnDisk(dir.path);
    if (!nest.ok) return fail(`Stashpad link: ${nestBlockMessage(nest)}`, "refused");

    let file: TFile | null = null;
    if (noteId) {
      // On a cross-vault cold start the metadata cache may not have parsed
      // frontmatter yet (onLayoutReady doesn't wait for it), so a note that
      // DOES exist can momentarily look absent. Retry briefly before failing
      // loudly — same-vault (warm cache) resolves on the first try.
      for (let i = 0; i < 12 && !file; i++) {
        file = this.resolveNoteFileInFolder(folder, noteId);
        if (!file) await new Promise((r) => window.setTimeout(r, 150));
      }
      if (!file) return fail(`Stashpad link: note “${noteId}” not found in ${folder}.`);
    }

    // 3. Open the target WITHOUT hijacking any tab the user opened — a deep
    // link lands in its own tab, or reveals one already showing the target, but
    // never navigates a tab out from under you. `forceNewTab` (batch/multi-link)
    // always opens a fresh tab per link.
    const landed = await this.openDeepLinkTarget(folder, noteId, opts);
    const title = file ? await deriveCleanTitle(this.app, file).catch(() => null) ?? file.basename : null;
    this.deepLinksServed++;
    opts.onLanding?.(landed, title);
    if (opts.log !== false) void this.recordLink({
      kind: "received", url, folder, noteId: noteId || null, view: null, title,
      // All three landings are materially different answers to "what did my
      // link do?", and collapsing them loses the answer. `revealed` = a tab was
      // already showing this and nothing moved; `reused` = the tab this link
      // opened before came back; `opened` = a tab that wasn't there now is.
      outcome: landed.how === "already-showing" ? "revealed" : landed.how === "own-tab" ? "reused" : "opened",
      detail: opts.queued ? "arrived during startup" : undefined,
    });

    // A receipt, so a link that DID work says so. The failure this answers is
    // specifically the quiet one: a link opens a tab in the background (or
    // behind another window), the user sees nothing happen, and has no way to
    // tell "it worked" from "it was dropped". Recorded in the notification log
    // either way, so the answer survives the toast. Muted per-category like
    // everything else — Settings → Notifications → Links.
    if (!opts.silent) await this.showDeepLinkReceipt(folder, file, landed, title);

    // 4. Run the macro, in order. `reveal` is already satisfied by step 3.
    // Unknown tokens are skipped with a warning — one bad token never aborts.
    for (const token of actions) {
      if (token === "reveal") continue;
      if (token === "open") {
        // A deep link that asks for the EDITOR gets the editor, routing or not.
        if (file) {
          // 0.486.0: a deep link that spawns an editor tab returns focus to the
          // tab it was followed FROM when that editor closes, like every other
          // Stashpad-spawned tab.
          const ws = this.app.workspace;
          const prev = ws.activeLeaf;
          const leaf = ws.getLeaf("tab");
          this.markEditorBypass(leaf, file);
          await leaf.openFile(file);
          settleNewTab(ws, prev);
          returnToOriginOnClose(ws, leaf, prev, (ref) => this.registerEvent(ref));
        }
        continue;
      }
      console.warn(`[stashpad] deep link: unknown action “${token}” — skipped.`);
    }
    return true;
  }

  /** 0.533.0: open the tab a `tab=` link names. Same contract as the rest of
   *  handleDeepLink — a bad target fails LOUDLY (Notice + link log), a good one
   *  gets a receipt — and the same folder guards where the tab is scoped to a
   *  folder (it must exist, and the nest guard still applies: a Showcase or
   *  board on a folder inside another Stashpad would treat it as one). */
  private async handleTabLink(
    tab: DeepLinkTab, folder: string, noteId: string, url: string,
    opts: { silent?: boolean; queued?: boolean; log?: boolean },
    fail: (msg: string, outcome?: LinkLogOutcome) => boolean,
  ): Promise<boolean> {
    const label = DEEP_LINK_TAB_LABELS[tab];
    const scoped = tab === "showcase" || tab === "board";
    if (tab === "showcase" && !folder) return fail(`Stashpad link: a ${label} link needs a “folder”.`);
    await new Promise<void>((resolve) => this.app.workspace.onLayoutReady(() => resolve()));
    let title: string | null = null;
    if (scoped && folder) {
      const dir = this.app.vault.getAbstractFileByPath(folder);
      if (!(dir instanceof TFolder)) return fail(`Stashpad link: folder “${folder}” not found.`);
      const nest = await this.checkNewStashpadFolderOnDisk(dir.path);
      if (!nest.ok) return fail(`Stashpad link: ${nestBlockMessage(nest)}`, "refused");
    }
    if (tab === "showcase" && noteId && noteId !== ROOT_ID) {
      // Same cold-start retry as a note link: the cache may not have parsed
      // frontmatter yet on a cross-vault jump.
      let file: TFile | null = null;
      for (let i = 0; i < 12 && !file; i++) {
        file = this.resolveNoteFileInFolder(folder, noteId);
        if (!file) await new Promise((r) => window.setTimeout(r, 150));
      }
      if (!file) return fail(`Stashpad link: note “${noteId}” not found in ${folder}.`);
      title = await deriveCleanTitle(this.app, file).catch(() => null) ?? file.basename;
    }
    // Every opener reveals an existing matching tab instead of opening a
    // second one. A new leaf of the type appearing is how we tell the two
    // apart, so the log and the receipt say "opened" vs "already open"
    // truthfully (same distinction as a note link's landing).
    const viewType = tab === "showcase" ? STASHPAD_SHOWCASE_VIEW_TYPE : tab === "board" ? STASHPAD_KANBAN_VIEW_TYPE
      : tab === "trash" ? STASHPAD_TRASH_VIEW_TYPE : tab === "log" ? STASHPAD_LOG_VIEW_TYPE
      : tab === "notifications" ? STASHPAD_NOTIFICATIONS_VIEW_TYPE : STASHPAD_AGGREGATE_VIEW_TYPE;
    const before = new Set(this.app.workspace.getLeavesOfType(viewType));
    try {
      switch (tab) {
        case "showcase": await openShowcaseView(this, folder, (noteId || ROOT_ID) as StashpadId); break;
        case "board": await openKanbanView(this, folder || null); break;
        case "trash": await openTrashView(this); break;
        case "log": await openStashpadLogView(this); break;
        case "notifications": await openStashpadNotificationsView(this); break;
        default: await openAggregateView(this, tab); break;
      }
    } catch (e) {
      return fail(`Stashpad link: couldn't open ${label}: ${(e as Error).message}`);
    }
    this.deepLinksServed++;
    const fresh = this.app.workspace.getLeavesOfType(viewType).some((l) => !before.has(l));
    const where = scoped && folder ? (title || folder.split("/").pop() || folder) : null;
    const what = where ? `${label} — ${where}` : label;
    if (opts.log !== false) void this.recordLink({
      kind: "received", url, folder, noteId: noteId || null, view: null, title: what, outcome: fresh ? "opened" : "revealed",
      detail: opts.queued ? "arrived during startup" : undefined,
    });
    if (!opts.silent) {
      this.notifications.show({ message: fresh ? `Opened **${what}** from a link.` : `**${what}** was already open — a link pointed here.`, kind: "success", category: "link", folder: folder || undefined, duration: this.settings.deepLinkReceiptSticky ? 0 : 8000 });
    }
    return true;
  }

  /** 0.533.0: the deep link for whatever a Stashpad tab is showing — the note
   *  list (focused note / folder), a Showcase level, a board, or one of the
   *  vault-wide tabs. Read from the leaf's persisted view state, so a deferred
   *  (not-yet-loaded) tab answers too. Null for anything that isn't ours. */
  linkForLeaf(leaf: WorkspaceLeaf | null | undefined): { url: string; label: string } | null {
    if (!leaf) return null;
    const vs = leaf.getViewState?.();
    const type = vs?.type;
    const st = (vs?.state ?? {}) as Record<string, unknown>;
    const vault = this.app.vault.getName();
    const str = (v: unknown): string => (typeof v === "string" ? v.replace(/\/+$/, "") : "");
    const tabLink = (tab: DeepLinkTab, folder?: string, note?: string, where?: string): { url: string; label: string } => ({
      url: buildStashpadLink({ vault, tab, folder: folder || undefined, note: note || undefined }),
      label: where ? `${DEEP_LINK_TAB_LABELS[tab]} — ${where}` : DEEP_LINK_TAB_LABELS[tab],
    });
    switch (type) {
      case STASHPAD_VIEW_TYPE: {
        const v = leaf.view as unknown as { currentPathLink?: () => { url: string; label: string } | null };
        return typeof v?.currentPathLink === "function" ? v.currentPathLink() : null;
      }
      case STASHPAD_SHOWCASE_VIEW_TYPE: {
        const folder = str(st.folder);
        if (!folder) return null;
        const focus = str(st.focusId);
        const note = focus && focus !== ROOT_ID ? focus : "";
        const shown = (leaf.view as unknown as { getViewType?: () => string; getDisplayText?: () => string });
        const text = shown?.getViewType?.() === STASHPAD_SHOWCASE_VIEW_TYPE ? (shown.getDisplayText?.() ?? "").replace(/^Showcase — /, "") : "";
        return tabLink("showcase", folder, note, text || folder.split("/").pop() || folder);
      }
      case STASHPAD_KANBAN_VIEW_TYPE: {
        const folder = str(st.folder);
        return tabLink("board", folder, undefined, folder ? (folder.split("/").pop() || folder) : "all notes");
      }
      case STASHPAD_AGGREGATE_VIEW_TYPE: {
        const mode = str(st.mode);
        return isDeepLinkTab(mode) ? tabLink(mode) : null;
      }
      case STASHPAD_TRASH_VIEW_TYPE: return tabLink("trash");
      case STASHPAD_LOG_VIEW_TYPE: return tabLink("log");
      case STASHPAD_NOTIFICATIONS_VIEW_TYPE: return tabLink("notifications");
      default: return null;
    }
  }

  /** 0.533.0: copy the deep link for a Stashpad tab (see linkForLeaf) and log
   *  it as `shared`, like every other copied link. The note list routes through
   *  its own copier so a note link keeps its title in the log. */
  async copyLinkForLeaf(leaf: WorkspaceLeaf | null | undefined): Promise<boolean> {
    if (!leaf) return false;
    if (leaf.getViewState?.()?.type === STASHPAD_VIEW_TYPE) {
      const v = leaf.view as unknown as { cmdCopyCrumbLink?: (id: string) => Promise<boolean>; focusId?: string };
      if (typeof v?.cmdCopyCrumbLink === "function") return await v.cmdCopyCrumbLink(v.focusId ?? ROOT_ID);
    }
    const link = this.linkForLeaf(leaf);
    if (!link) { notify("This tab has nothing to link to yet."); return false; }
    try {
      await navigator.clipboard.writeText(link.url);
    } catch {
      notify("Couldn't copy the link to the clipboard.");
      return false;
    }
    notify(`Stashpad link copied — ${link.label}.`);
    const parsed = parseStashpadLink(link.url);
    void this.recordLink({ kind: "shared", url: link.url, folder: parsed?.folder ?? "", noteId: parsed?.note ?? null, view: null, title: link.label, outcome: "copied" });
    return true;
  }

  /** Say — visibly and durably — that a link opened, and where it landed.
   *
   *  "The tab opened" is the one thing the user cannot check for themselves
   *  when the tab opens in the background or behind another window, and it is
   *  exactly what distinguishes a working link from a dropped one. The toast
   *  answers it now; the notification log answers it later. **Go to it** is the
   *  part that matters with "new tabs open in the background" on — the link
   *  worked, and the receipt is the way back to it. */
  private async showDeepLinkReceipt(folder: string, file: TFile | null, landed: DeepLinkLanding, title: string | null): Promise<void> {
    const leaf = landed.leaf;
    const where = folder.split("/").pop() || folder;
    const what = file ? `**${title || file.basename}** in **${where}**` : `**${where}**`;
    const actions: NotificationAction[] = [];
    if (leaf) {
      actions.push({
        label: "Go to it",
        onClick: () => {
          // Re-check liveness: the toast outlives the tab, and revealing a
          // closed leaf throws where doing nothing is the right answer.
          if (!this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE).includes(leaf)) { notify("That tab has been closed."); return; }
          this.app.workspace.revealLeaf(leaf);
          this.app.workspace.setActiveLeaf(leaf, { focus: true });
        },
      });
    }
    this.notifications.show({
      // "already open" rather than "opened" when nothing moved: the receipt is
      // a factual answer to what the link did, and the two cases look different
      // on screen (one has a new tab in it, one doesn't).
      message: landed.how === "already-showing"
        ? `${what} was already open — a link pointed here.`
        : `Opened ${what} from a link.`,
      kind: "success",
      category: "link",
      folder,
      affectedPaths: file ? [file.path] : [],
      // Sticky by default: the receipt answers a question the user asks LATER
      // ("did that link work?"), and a toast that has already faded answers it
      // with the same silence as a dropped link.
      duration: this.settings.deepLinkReceiptSticky ? 0 : 8000,
      actions,
    });
  }

  /** 0.482.0: the last resort for a link the app never handed us.
   *
   *  The cold-start fix (0.479.0) closed the window where a link arrives before
   *  the handler is registered, but it cannot close the one before the plugin
   *  is loaded at all — a link dispatched then is gone, and no amount of code
   *  here can see it. What CAN be seen is the clipboard, because the way these
   *  links travel is by being copied. So: at startup, if the clipboard holds a
   *  Stashpad link this vault can serve and nothing else served a link this
   *  session, open it — and say so with an offer to close it again.
   *
   *  Opening rather than asking is deliberate (the user's call, and the right
   *  one): the common case is that the link IS what they were trying to do, and
   *  a dialog at every launch to confirm something you already clicked is worse
   *  than a tab you can close in one click. The undo is what makes it safe.
   *
   *  It cannot nag. A link is only ever acted on once — the link log is the
   *  memory, and any prior entry for the same canonical URL (copied here,
   *  opened here, offered before) stands the probe down. So a link left sitting
   *  on the clipboard across ten restarts produces exactly one tab.
   *
   *  Desktop only: Electron reads the clipboard silently, but on iOS/Android
   *  reading it is a visible, permissioned act, and doing that unprompted at
   *  every launch is not a trade worth making for a fallback. */
  private async maybeOpenClipboardLink(): Promise<void> {
    if (this.clipboardLinkChecked) return;
    this.clipboardLinkChecked = true;
    if (!this.settings.openClipboardLinkOnLaunch) return;
    if (Platform.isMobile) return;
    if (this.deepLinksServed > 0) { this.trace("link:clip", { skip: "already-served" }); return; }

    let raw = "";
    try { raw = (await readClipboardText()).trim(); } catch { return; }
    // A whole document on the clipboard is not a link; bail before parsing.
    if (!raw || raw.length > 2000 || /\s/.test(raw)) return;
    const parsed = parseStashpadLink(raw);
    if (!parsed) return;
    // Another vault's link is not ours to open, and handing it off would
    // switch vaults out from under someone who just opened this one.
    if (parsed.vault && parsed.vault !== this.app.vault.getName()) { this.trace("link:clip", { skip: "other-vault" }); return; }

    const url = this.canonicalLinkFor(parsed);
    await this.linkLog.load();
    if (this.linkLog.lastForUrl(url)) { this.trace("link:clip", { skip: "already-known" }); return; }

    this.trace("link:clip", { folder: parsed.folder, note: parsed.note, view: parsed.view });
    // A holder rather than two `let`s: the callback fires inside the await, and
    // TypeScript's flow analysis narrows a `let` assigned only from a callback
    // to its initializer type.
    const out: { landing: DeepLinkLanding | null; title: string | null; refused: string | null } = { landing: null, title: null, refused: null };
    const ok = await this.handleDeepLink(parsed, {
      silent: true,          // this path shows its OWN receipt, with the undo
      log: false,            // …and owns the log entry, as `clipboard`
      onLanding: (l, t) => { out.landing = l; out.title = t; },
      onFail: (o, reason) => { if (o === "refused") out.refused = reason; },
    });
    const { landing, title } = out;
    const folder = (parsed.folder || "").replace(/^\/+|\/+$/g, "");
    const where = folder.split("/").pop() || folder;
    // 0.533.0: a tab link names its tab ("All tasks", "Showcase — Brochure"),
    // and most carry no folder — so `where` alone would print an empty name.
    const tab = (parsed.tab || "").trim().toLowerCase();
    const tabTitle = !tab ? null
      : isDeepLinkTab(tab) ? DEEP_LINK_TAB_LABELS[tab] + ((tab === "showcase" || tab === "board") && where ? ` — ${where}` : "")
      : `the “${tab}” tab`;
    const what = parsed.view ? `the saved view **${parsed.view}**` : tabTitle ? `**${tabTitle}**` : title ? `**${title}** in **${where}**` : `**${where}**`;
    const base = {
      kind: "clipboard" as const, url, folder,
      noteId: parsed.note ?? null, view: parsed.view ?? null, title: title ?? tabTitle,
    };
    const sticky = this.settings.deepLinkReceiptSticky;

    // 0.525.0: the folder IS here, but opening it would put one Stashpad inside
    // another. Say so; "isn't in this vault yet" and "Try again" would mislead.
    if (!ok && out.refused) {
      await this.recordLink({ ...base, outcome: "refused", detail: out.refused });
      this.notifications.show({ message: `A Stashpad link is on your clipboard, but it can't be opened. ${out.refused}`, kind: "warning", category: "link", folder });
      return;
    }

    if (!ok) {
      // Couldn't serve it — the folder or note isn't here (yet; a fresh device
      // may still be syncing). Don't discard the link: offer it, and leave the
      // offer standing rather than timing out, since the reason to take it may
      // arrive minutes later.
      const id = await this.recordLink({ ...base, outcome: "offered", detail: "on the clipboard at launch — couldn’t open it" });
      // Name what is actually missing. `what` falls back to the FOLDER when no
      // title could be derived, which in the commonest failure — the folder is
      // here, the note isn't (a device still syncing) — says the opposite of
      // the truth.
      const missing = parsed.view ? `the saved view **${parsed.view}**`
        : parsed.note ? `the note it points to (\`${parsed.note}\` in **${where}**)`
        : tabTitle ? `**${tabTitle}**`
        : `**${where}**`;
      this.notifications.show({
        message: `A Stashpad link is on your clipboard, but ${missing} isn’t in this vault yet.`,
        kind: "warning", category: "link", folder, duration: 0,
        actions: [{
          label: "Try again",
          onClick: async () => {
            // 0.525.0: a holder, for the same flow-analysis reason as `out`.
            const why: { outcome: LinkLogOutcome } = { outcome: "not-found" };
            // notif-open: ok — a full deep-link retry (saved views, link log),
            // which can't be a plain `open:` target; forceNewTab keeps it from
            // reusing and re-navigating a tab, same as the router.
            const retried = await this.handleDeepLink(parsed, { log: false, forceNewTab: true, onFail: (o) => { why.outcome = o; } });
            this.updateLinkRecord(id, retried
              ? { outcome: "opened", detail: "opened from the clipboard offer" }
              : { outcome: why.outcome, detail: "retried from the clipboard offer" });
          },
        }],
      });
      return;
    }

    // Three shapes, not two. A saved-view link reports no landing at all (it
    // restores its own state rather than routing a tab), and calling that
    // "already open" would be a plain lie — so "revealed" is claimed only when
    // a tab actually was already showing the target.
    const revealed = landing?.how === "already-showing";
    const opened = landing?.how === "fresh-tab" && !!landing.leaf;
    const id = await this.recordLink({
      ...base,
      outcome: revealed ? "revealed" : "opened",
      detail: "from a link on your clipboard at launch",
    });
    const actions: NotificationAction[] = [];
    const freshLeaf = opened ? landing?.leaf ?? null : null;
    if (freshLeaf) {
      const leaf = freshLeaf;
      actions.push({
        label: "Close it",
        onClick: () => {
          // Only ever closes the tab this probe just created — never one that
          // was already open (which is why `opened` is gated on "fresh-tab").
          if (this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE).includes(leaf)) leaf.detach();
          this.updateLinkRecord(id, { outcome: "undone", detail: "opened at launch, then closed" });
          notify("Closed it. The link is still on your clipboard.");
        },
      });
    }
    this.notifications.show({
      message: revealed
        ? `${what} was already open — that link was on your clipboard.`
        : `Opened ${what} — that link was on your clipboard.`,
      kind: "success", category: "link", folder,
      // The undo is the reason this toast exists, so it outlives an ordinary
      // one even when sticky receipts are off.
      duration: sticky ? 0 : 15000,
      actions,
    });
  }

  /** Canonical `obsidian://stashpad?…` form of a set of link params. Two links
   *  that mean the same thing (different param order, a `run=` left implicit)
   *  normalize to the same string, which is what makes "have I already acted on
   *  this link?" answerable by comparison. Keeps the link's OWN vault when it
   *  names one — a cross-vault link isn't the same link as a local one. */
  private canonicalLinkFor(params: { folder?: string; note?: string; view?: string; run?: string; action?: string; vault?: string; tab?: string }): string {
    const tab = (params.tab || "").trim().toLowerCase();
    return buildStashpadLink({
      vault: params.vault || this.app.vault.getName(),
      folder: params.folder,
      note: params.note,
      view: params.view,
      // An unknown tab still canonicalizes to a stable string (so the log
      // dedupes it); it's rejected by the handler, never built by us.
      tab: tab ? (tab as DeepLinkTab) : undefined,
      run: parseRunActions(params),
    });
  }

  /** Append to the link log. Returns the entry id so a caller can amend the
   *  outcome once it's known (a clipboard link opened now, closed again a
   *  minute later), or null if logging failed — which must never take a link
   *  down with it, hence the swallow. */
  async recordLink(entry: Omit<LinkLogEntry, "id" | "ts">): Promise<string | null> {
    try {
      await this.linkLog.load();
      this.linkLog.setLimit(this.settings.linkLogLimit ?? 0);
      return this.linkLog.append(entry);
    } catch (e) {
      console.warn("[Stashpad] link log append failed", e);
      return null;
    }
  }

  /** Amend a logged link's outcome. Best-effort, same reasoning as above. */
  updateLinkRecord(id: string | null, patch: Partial<Pick<LinkLogEntry, "outcome" | "detail" | "title">>): void {
    if (!id) return;
    try { this.linkLog.update(id, patch); } catch (e) { console.warn("[Stashpad] link log update failed", e); }
  }

  /** The "Recent links" viewer. */
  async openRecentLinks(): Promise<void> {
    await this.linkLog.load();
    this.linkLog.setLimit(this.settings.linkLogLimit ?? 0);
    new RecentLinksModal(
      this.app,
      this.linkLog,
      (entry) => {
        const parsed = parseStashpadLink(entry.url);
        if (!parsed) { notify("That link can no longer be parsed."); return; }
        void this.handleDeepLink(parsed);
      },
      async (limit) => {
        this.settings.linkLogLimit = limit;
        this.linkLog.setLimit(limit);
        await this.saveSettings();
      },
    ).open();
  }

  /** Open a deep-link target without hijacking ANY tab the user opened.
   *
   *  The invariant: **a deep link never changes what an existing tab is
   *  showing.** 0.155.3 only protected the ACTIVE tab, and reused any
   *  background tab on the same folder — which navigated a tab the user had
   *  parked somewhere else away from their place, out of sight. That is the
   *  same hijack, just one tab over.
   *
   *  So there are exactly three outcomes, in order:
   *  1. The tab THIS link opened last time, if it's still open on that folder —
   *     re-navigating a link's own tab is not a hijack, and it's what keeps
   *     clicking the same link five times from making five tabs.
   *  2. A tab already showing the target — revealed, never navigated. Nothing
   *     changes, so the user loses nothing, and no duplicate appears.
   *  3. Otherwise a brand-new tab.
   *
   *  `noteId` is optional (folder-only links). */
  async openDeepLinkTarget(folder: string, noteId: string, opts: { forceNewTab?: boolean } = {}): Promise<DeepLinkLanding> {
    const clean = folder.replace(/\/+$/, "");
    const key = `${clean}::${noteId}`;
    // 0.155.3: `forceNewTab` skips the reuse paths so a BATCH of links
    // (multi-link paste) opens each in its own tab — even several links into the
    // same folder, which would otherwise collapse onto one reused tab.
    if (!opts.forceNewTab) {
      const mine = this.deepLinkTabs.get(key);
      if (mine && this.isLiveStashpadLeafFor(mine, clean)) {
        this.trace("link:open", { folder: clean, note: noteId, path: "own-tab" });
        this.app.workspace.revealLeaf(mine);
        this.app.workspace.setActiveLeaf(mine, { focus: true });
        if (noteId) this.navigateLeafTo(mine, clean, noteId);
        return { leaf: mine, how: "own-tab" };
      }
      if (mine) this.deepLinkTabs.delete(key); // closed since — don't hold a dead leaf
      const showing = this.findLeafShowingTarget(clean, noteId);
      if (showing) {
        this.trace("link:open", { folder: clean, note: noteId, path: "already-showing" });
        this.app.workspace.revealLeaf(showing);
        this.app.workspace.setActiveLeaf(showing, { focus: true });
        return { leaf: showing, how: "already-showing" };
      }
    }
    this.trace("link:open", { folder: clean, note: noteId, path: "fresh-tab" });
    const leaf = await this.activateViewForFolder(clean); // getLeaf("tab") → new tab
    if (noteId) this.navigateLeafTo(leaf, clean, noteId);
    // Remember it so the next click of this link lands here instead of stacking
    // a tab. Bounded: the map is a convenience, not state worth persisting.
    if (leaf && !opts.forceNewTab) {
      if (this.deepLinkTabs.size > 50) this.deepLinkTabs.clear();
      this.deepLinkTabs.set(key, leaf);
    }
    return { leaf, how: "fresh-tab" };
  }

  /** True when `leaf` is still an open Stashpad leaf sitting on `folder`.
   *  Checked against the live leaf list because a leaf the user closed is not
   *  detectable from the object itself. Reads the deferred state too, so a
   *  backgrounded tab still counts as ours. */
  private isLiveStashpadLeafFor(leaf: WorkspaceLeaf, folder: string): boolean {
    if (!this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE).includes(leaf)) return false;
    const live = ((leaf.view as { noteFolder?: string } | undefined)?.noteFolder ?? "").replace(/\/+$/, "");
    if (live) return live === folder;
    const state = (leaf.getViewState()?.state as { folderOverride?: string } | undefined)?.folderOverride ?? "";
    return state.replace(/\/+$/, "") === folder;
  }

  /** A tab that is ALREADY showing what the link points at, or null.
   *  - Note link: the folder matches AND the note is the tab's current focus.
   *  - Folder-only link: any tab on that folder qualifies — the link asks for
   *    the folder and the tab is on it, wherever inside it the user happens to
   *    be. (Deferred tabs count; revealing one loads it without navigating.)
   *  Never resolves to a tab that would have to be navigated to satisfy the
   *  link — that's the case the caller opens a new tab for. */
  private findLeafShowingTarget(folder: string, noteId: string): WorkspaceLeaf | null {
    for (const leaf of this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE)) {
      const view = leaf.view as { noteFolder?: string; focusId?: string } | undefined;
      const live = (view?.noteFolder ?? "").replace(/\/+$/, "");
      if (live) {
        if (live !== folder) continue;
        if (!noteId) return leaf;
        if ((view?.focusId ?? "") === noteId) return leaf;
        continue;
      }
      // Deferred: no view state to compare a note against, so it can only
      // answer a folder-only link.
      if (noteId) continue;
      const state = (leaf.getViewState()?.state as { folderOverride?: string } | undefined)?.folderOverride ?? "";
      if (state.replace(/\/+$/, "") === folder) return leaf;
    }
    return null;
  }

  /** Prompt for a pasted `obsidian://stashpad?…` link and open it — the manual
   *  path for apps that won't hyperlink `obsidian://` URLs. Same routing as a
   *  clicked link (`handleDeepLink`), so folder/note resolution + loud failures
   *  are shared. */
  openDeepLinkModal(): void {
    // 0.483.0: hand the modal the link for wherever the user currently is, so
    // it can offer to copy it. Read at OPEN time, not held — the active view
    // can change between one opening and the next.
    const active = getActiveView() as unknown as {
      currentPathLink?: () => { url: string; label: string } | null;
      cmdCopyCrumbLink?: (id: string) => Promise<boolean>;
      focusId?: string;
    } | null;
    const where = active?.currentPathLink?.() ?? null;
    // 0.533.0: when the tab in front is a Showcase / board / tasks / … tab,
    // offer THAT tab's link — it's where the user is, more than the list
    // they last had focused.
    const recent = this.app.workspace.getMostRecentLeaf();
    const tabWhere = recent && recent.getViewState?.()?.type !== STASHPAD_VIEW_TYPE ? this.linkForLeaf(recent) : null;
    // The copy runs through the view's own copier, so it lands in the link log
    // like every other copied link instead of being a silent third route.
    const current = tabWhere
      ? { ...tabWhere, noCrumbHint: true, copy: async (): Promise<boolean> => await this.copyLinkForLeaf(recent) }
      : where && active
      ? { ...where, copy: async (): Promise<boolean> => await active.cmdCopyCrumbLink?.(active.focusId ?? "") ?? false }
      : null;
    new OpenDeepLinkModal(this.app, (raw) => {
      // 0.155.3: accept a MULTI-link paste (e.g. from a multi-select "Copy
      // Stashpad link"). Links are whitespace/newline-separated and never
      // contain literal spaces (URLs are percent-encoded), so split on \s+.
      const candidates = raw.split(/\s+/).map((s) => s.trim()).filter(Boolean);
      const items = candidates
        .map((c) => ({ raw: c, parsed: parseStashpadLink(c) }))
        .filter((x): x is { raw: string; parsed: NonNullable<ReturnType<typeof parseStashpadLink>> } => !!x.parsed);
      if (items.length === 0) { notify("That doesn't look like a Stashpad link."); return; }
      void this.openDeepLinks(items);
    }, current).open();
  }

  /** 0.181.0: open a batch of parsed Stashpad links. A link that targets a
   *  DIFFERENT vault (or can't be resolved locally) is handed off to Obsidian's
   *  own protocol handler — which opens/switches to the right vault — instead of
   *  failing. Hand-offs are staggered so Obsidian routes each cleanly rather than
   *  clobbering one tab repeatedly; locally-opened links keep their own tabs. */
  private async openDeepLinks(items: Array<{ raw: string; parsed: NonNullable<ReturnType<typeof parseStashpadLink>> }>): Promise<void> {
    const myVault = this.app.vault.getName();
    const multi = items.length > 1;
    let opened = 0, handedOff = 0, notFound = 0, refused = 0;
    let refusedWhy: string | null = null;
    for (const { raw, parsed } of items) {
      // Cross-vault link → let Obsidian open it (it switches vaults). Don't try
      // locally (the folder isn't in THIS vault).
      if (parsed.vault && parsed.vault !== myVault) {
        this.handOffToObsidian(raw);
        void this.recordLink({ kind: "received", url: this.canonicalLinkFor(parsed), folder: parsed.folder ?? "", noteId: parsed.note ?? null, view: parsed.view ?? null, title: null, outcome: "handed-off", detail: `vault: ${parsed.vault}` });
        handedOff++;
        await new Promise((r) => window.setTimeout(r, 350)); // stagger so Obsidian routes each
        continue;
      }
      // 0.525.0: a holder, so the callback's write survives flow analysis.
      const why: { refused: string | null } = { refused: null };
      const ok = await this.handleDeepLink(parsed, {
        forceNewTab: multi, silent: true,
        onFail: (o, reason) => { if (o === "refused") why.refused = reason; },
      });
      if (ok) { opened++; continue; }
      // 0.525.0: the folder is here but the nest guard refused it. Counted
      // apart, with the first reason shown: "not found" was wrong for these.
      if (why.refused) { refused++; refusedWhy ??= why.refused; continue; }
      // Resolved to THIS vault but not found. If the link names a vault (this one)
      // there's nothing more to try; if it names ANOTHER, we already handed off.
      // A vault-less miss is a genuine not-found — report it.
      notFound++;
    }
    const parts: string[] = [];
    if (opened) parts.push(`opened ${opened}`);
    if (handedOff) parts.push(`sent ${handedOff} to Obsidian (other vault)`);
    if (notFound) parts.push(`${notFound} not found`);
    if (refused) parts.push(`${refused} can't be opened`);
    const tally = `Stashpad link${items.length === 1 ? "" : "s"}: ${parts.join(" · ") || "nothing to open"}.`;
    notify(refusedWhy ? `${tally} ${refusedWhy}` : tally);
  }

  /** Hand a raw `obsidian://…` URL to Obsidian's own protocol handling (via the
   *  OS), so it opens/switches to the vault named in the link. Electron shell
   *  first; window.open as a fallback. */
  private handOffToObsidian(rawUrl: string): void {
    try {
      const shell = (window as unknown as { require?: (m: string) => { shell?: { openExternal?: (u: string) => Promise<void> } } }).require?.("electron")?.shell;
      if (shell?.openExternal) { void shell.openExternal(rawUrl); return; }
    } catch { /* fall through */ }
    try { window.open(rawUrl); } catch { /* ignore */ }
  }

  /** Tidy Stashpad tabs: PRUNE orphans (focused on a note that no longer
   *  exists) + collapse DUPLICATES (same folder + focused note). Returns the
   *  total tabs closed and shows a multi-line summary tally (7s).
   *
   *  Orphan detection reads the vault file list (deferred tabs checked without
   *  waking; a loaded tab whose own tree still has the note is spared). Dedupe
   *  keys on folder + `focusId` from each leaf's SERIALIZED state, so two tabs
   *  on the same folder but DIFFERENT notes are intentional and both kept. The
   *  keeper is active > loaded > deferred but WOKEN + verified healthy first, so
   *  a corrupt tab is never the survivor when a healthy one exists. */
  async closeDuplicateStashpadTabs(opts?: { silent?: boolean }): Promise<number> {
    const leaves = this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE);
    const active = this.app.workspace.activeLeaf;

    // Warm up EVERY tab first so the dedupe/orphan checks run against live views
    // (real noteFolder/focusId, not just serialized state) and any tab that
    // can't initialize surfaces as unhealthy here rather than being kept blind.
    for (const l of leaves) {
      try { await (l as unknown as { loadIfDeferred?: () => Promise<void> }).loadIfDeferred?.(); } catch { /* corrupt — handled by the healthy() check */ }
    }

    const stateOf = (l: WorkspaceLeaf) => (l.getViewState()?.state ?? {}) as { folderOverride?: string; focusId?: string };
    const folderOf = (l: WorkspaceLeaf): string => {
      const st = stateOf(l);
      return ((l as any).isDeferred ? (st.folderOverride ?? "") : ((l.view as any)?.noteFolder ?? st.folderOverride ?? "")).replace(/\/+$/, "");
    };
    const focusOf = (l: WorkspaceLeaf): string => {
      const st = stateOf(l);
      return ((l as any).isDeferred ? st.focusId : ((l.view as any)?.focusId ?? st.focusId)) || ROOT_ID;
    };
    const healthy = (l: WorkspaceLeaf): boolean => {
      const v = l.view as { getViewType?: () => string; navigateTo?: unknown; noteFolder?: unknown } | undefined;
      return !!v && v.getViewType?.() === STASHPAD_VIEW_TYPE && typeof v.navigateTo === "function" && typeof v.noteFolder === "string";
    };

    // Existing note ids per folder, for orphan detection (no tab waking needed).
    const idsByFolder = new Map<string, Set<string>>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const folder = (f.parent?.path ?? "").replace(/\/+$/, "");
      const id = (this.app.metadataCache.getFileCache(f)?.frontmatter as { id?: unknown } | undefined)?.id;
      if (typeof id === "string" && id) (idsByFolder.get(folder) ?? idsByFolder.set(folder, new Set()).get(folder)!).add(id);
    }

    // Pass 1 - prune orphans: a tab focused on a note that no longer exists
    // (deleted note, or its whole folder gone). Root-focused tabs are never
    // orphans. Closing a tab is non-destructive, so cache lag at worst closes a
    // reopenable tab - and a loaded tab whose tree still has the note is spared.
    let pruned = 0;
    const survivors: WorkspaceLeaf[] = [];
    for (const l of leaves) {
      const folder = folderOf(l);
      const focus = focusOf(l);
      if (folder && focus && focus !== ROOT_ID) {
        const loadedHas = !(l as any).isDeferred && !!(l.view as any)?.tree?.get?.(focus);
        const cacheHas = idsByFolder.get(folder)?.has(focus) ?? false;
        if (!loadedHas && !cacheHas) { l.detach(); pruned++; continue; }
      }
      survivors.push(l);
    }

    // Pass 2 - collapse duplicates (same folder + focused note) among survivors.
    const groups = new Map<string, WorkspaceLeaf[]>();
    for (const l of survivors) {
      const folder = folderOf(l);
      if (!folder) continue;
      const k = folder + " " + focusOf(l);
      (groups.get(k) ?? groups.set(k, []).get(k)!).push(l);
    }
    let closed = 0;
    for (const group of groups.values()) {
      if (group.length <= 1) continue;
      group.sort((a, b) => {
        const score = (l: WorkspaceLeaf) => (l === active ? 2 : (!(l as any).isDeferred ? 1 : 0));
        return score(b) - score(a);
      });
      // Wake candidates in rank order until one is a working Stashpad view.
      let keeper: WorkspaceLeaf | null = null;
      for (const cand of group) {
        try { await (cand as unknown as { loadIfDeferred?: () => Promise<void> }).loadIfDeferred?.(); } catch { /* try next */ }
        if (healthy(cand)) { keeper = cand; break; }
      }
      if (!keeper) keeper = group[0]; // all unhealthy - keep best-ranked anyway
      for (const l of group) { if (l !== keeper) { l.detach(); closed++; } }
    }

    // 0.469.0: stamp every run (manual OR scheduled) so the auto-tidy schedule
    // measures the interval from the last actual tidy.
    this.settings.tidyTabsLastRun = Date.now();
    void this.saveSettings();

    // Scheduled/background runs stay silent unless they actually closed
    // something; the manual command always reports (including the no-op case),
    // so the user gets confirmation when they explicitly invoke it.
    const changed = closed + pruned > 0;
    if (!opts?.silent || changed) {
      // Multi-line summary tally, lingering a few seconds so it's readable.
      const remaining = this.app.workspace.getLeavesOfType(STASHPAD_VIEW_TYPE).length;
      // main-window fragment: Notice rejects one from a focused pop-out (0.575.1)
      const frag = createFragment() as unknown as { createEl: (t: string, o?: { text?: string }) => HTMLElement };
      frag.createEl("div", { text: changed ? "Stashpad tabs cleaned up:" : "Stashpad tabs - nothing to clean up:" });
      frag.createEl("div", { text: `\u2022  ${closed} duplicate tab${closed === 1 ? "" : "s"} closed` });
      frag.createEl("div", { text: `\u2022  ${pruned} orphaned tab${pruned === 1 ? "" : "s"} pruned (note no longer exists)` });
      frag.createEl("div", { text: `\u2022  ${remaining} Stashpad tab${remaining === 1 ? "" : "s"} remaining` });
      new Notice(frag as unknown as DocumentFragment, opts?.silent ? 5000 : 7000);
    }
    return closed + pruned;
  }

  /** Re-entrancy guard for the scheduled tidy (it awaits tab loads, so a poll
   *  tick must not start a second run over the first). */
  private tidyRunning = false;

  /** Interval in ms for an auto-tidy schedule, or 0 when off. */
  private tidyIntervalMs(schedule: StashpadSettings["tidyTabsSchedule"]): number {
    switch (schedule) {
      case "hourly": return 60 * 60 * 1000;
      case "daily": return 24 * 60 * 60 * 1000;
      case "weekly": return 7 * 24 * 60 * 60 * 1000;
      default: return 0; // "off"
    }
  }

  /** 0.469.0: scheduled "Close duplicate & orphaned Stashpad tabs". No-op unless
   *  a schedule is set. Runs when the interval has elapsed since the last tidy —
   *  OR immediately when no last-run time is recorded (first arming, or a wiped
   *  stamp), which (re)seeds the cadence from now. A tidy that already ran within
   *  the interval waits out the remainder. Polled on a timer + once at launch, so
   *  a run that came due while Obsidian was closed fires on the next launch. */
  async maybeRunScheduledTidy(): Promise<void> {
    const interval = this.tidyIntervalMs(this.settings.tidyTabsSchedule);
    if (interval <= 0) return; // off
    if (this.tidyRunning) return;
    const last = this.settings.tidyTabsLastRun;
    const now = Date.now();
    // A future/garbage stamp (clock change, corrupt data) counts as due rather
    // than blocking tidy forever. `!last` covers "never run".
    const due = !last || last > now || now - last >= interval;
    if (!due) return;
    this.tidyRunning = true;
    try {
      await this.closeDuplicateStashpadTabs({ silent: true });
    } catch { /* best-effort background maintenance */ }
    finally {
      this.tidyRunning = false;
    }
  }


  /** Walk vault markdown frontmatter for notes whose author or
   *  contributors list contains this user's authorId. Group results by
   *  Stashpad folder root and return them sorted by activity (authored
   *  + contributed count, descending). Surfaced in settings so the
   *  user can jump to any Stashpad they've worked in. */
  collectAuthoredFolders(): Array<{ folder: string; authored: number; contributed: number }> {
    const id = (this.settings.authorId ?? "").trim();
    if (!id) return [];
    const idTag = `-${id}`;
    const stashpads = this.discoverStashpadFolders();
    const map = new Map<string, { authored: number; contributed: number }>();
    for (const file of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as any;
      if (!fm) continue;
      const author = typeof fm.author === "string" ? fm.author : "";
      const contributors: string[] = Array.isArray(fm.contributors)
        ? fm.contributors.filter((c: any) => typeof c === "string")
        : [];
      const isAuthored = author.includes(idTag);
      const isContributor = contributors.some((c) => c.includes(idTag));
      if (!isAuthored && !isContributor) continue;
      const dir = file.parent?.path ?? "";
      const root = stashpads.find((f) => dir === f || dir.startsWith(f + "/"));
      if (!root) continue;
      if (!map.has(root)) map.set(root, { authored: 0, contributed: 0 });
      const e = map.get(root)!;
      if (isAuthored) e.authored++;
      if (isContributor) e.contributed++;
    }
    return [...map.entries()]
      .map(([folder, counts]) => ({ folder, ...counts }))
      .sort((a, b) => (b.authored + b.contributed) - (a.authored + a.contributed));
  }

  /** Parse an author wikilink → {id,name}. Delegates to the shared
   *  helper in types.ts (kept as a thin method so existing call sites and
   *  subclasses keep working). */
  private parseAuthorRef(raw: string): { id: string; name: string } | null {
    return parseAuthorRef(raw);
  }

  /** 0.78.1: build the wikilink Stashpad writes for an arbitrary author
   *  (used by task assignment + the local-user author stamp). Mirrors the
   *  view's currentAuthorLink shape but for any {id,name}, resolved into
   *  the given Stashpad folder's _authors dir. The alias is stripped of
   *  link-structural chars (see security-findings.md). */
  authorRefFor(folder: string, id: string, name: string): string {
    const safe = name.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-") || "author";
    const path = `${folder.replace(/\/+$/, "")}/_authors/${safe}-${id}.md`;
    const aliasSafe = name.replace(/[[\]|]/g, "").trim() || safe;
    return `[[${path}|${aliasSafe}]]`;
  }

  /** 0.78.1: ensure an author stub exists for {id,name} in `folder`,
   *  creating it from the registry's known role/department if available.
   *  Used when assigning a task to someone so the assignee wikilink
   *  resolves. No-op if a stub for this id already exists in the dir
   *  (under any name). Also registers the author. */
  async ensureAuthorStubFor(folder: string, id: string, name: string): Promise<boolean> {
    if (!id || !name) return false;
    if (this.secureFolderOf(folder)) return false;   // 0.618.0: stubs are plain notes
    this.authorRegistry.record({ id, name });
    const dir = `${folder.replace(/\/+$/, "")}/_authors`;
    const exists = this.app.vault.getMarkdownFiles().some(
      (f) => f.path.startsWith(dir + "/") && this.parseAuthorFilePath(f.path)?.id === id,
    );
    if (exists) return false;
    const rec = this.authorRegistry.get(id);
    const safe = this.authorNameToSafe(name);
    const path = `${dir}/${safe}-${id}.md`;
    try {
      await this.ensureFolderPath(dir);
      if (await this.app.vault.adapter.exists(path)) return false;
      await this.app.vault.create(path, this.buildAuthorStub(
        { id, name, role: rec?.role, department: rec?.department },
        new Date().toISOString(),
      ));
      return true;
    } catch (e) {
      console.warn("[Stashpad] ensureAuthorStubFor failed", path, e);
      return false;
    }
  }

  /** 0.304.0: open the UNIFIED due/schedule picker for a single file and apply
   *  the FULL result (due + recurrence + assignees + tags). One picker with every
   *  feature — Set-due, Assign, and Snooze/reschedule all route here so the
   *  surfaces no longer diverge (Snooze used to open a stripped date-only variant;
   *  now it's the same picker, pre-filled, so reschedule keeps existing
   *  assignees/recurrence by default while making them editable). `opts.title`
   *  labels the modal; `onDone` fires after a successful write. Writes frontmatter
   *  directly (no view undo stack — matches the panel snooze path it replaces). */
  async openFullDuePicker(file: TFile, folder: string, opts: { title?: string } = {}, onDone?: () => void): Promise<void> {
    const cleaned = folder.replace(/\/+$/, "");
    const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as any;
    const current = fm && (typeof fm.due === "string" || typeof fm.due === "number") ? String(fm.due) : null;
    const knownAuthors = this.collectKnownAuthors();
    const currentAssignees = parseAssignees(fm ?? {});
    // Prefill the note's author as an assignee when a matching profile exists
    // and isn't already assigned (mirrors StashpadView.cmdSetDue).
    const auth = parseAuthorRef((fm ?? {}).author);
    if (auth) {
      const profile = knownAuthors.find((k) => k.id === auth.id) ?? knownAuthors.find((k) => k.name.toLowerCase() === auth.name.toLowerCase());
      if (profile && !currentAssignees.some((a) => a.id === profile.id)) currentAssignees.push({ id: profile.id, name: profile.name });
    }
    const rawTags = (fm ?? {}).tags;
    const currentTags = Array.isArray(rawTags) ? rawTags.map(String)
      : typeof rawTags === "string" ? rawTags.split(/[,\s]+/).filter(Boolean) : [];
    new DueDatePickerModal(this.app, current, (result) => {
      void this.applyDueResultToFile(file, cleaned, result).then(() => onDone?.())
        .catch((e: any) => new Notice(`Couldn't update: ${(e as Error).message}`));
    }, {
      title: opts.title,
      knownAuthors, currentAssignees, quickAdjusts: this.settings.dueQuickAdjusts, timePresets: this.settings.dueTimePresets,
      showTags: true, currentTags, tagChips: this.settings.taskTagChips, tagSuggestions: this.settings.taskTagSuggestions,
      showRecurrence: true,
      currentRepeat: typeof fm?.repeat === "string" ? fm.repeat : "",
      currentRepeatMode: typeof fm?.repeatMode === "string" ? fm.repeatMode : "",
      currentAutoDoneAfter: typeof fm?.autoDoneAfter === "string" ? fm.autoDoneAfter : "",
      currentRemindEvery: typeof fm?.remindEvery === "string" ? fm.remindEvery : "",
      currentFailIfOverdue: fm?.failIfOverdue === true,
    }).open();
  }

  /** 0.304.0: standalone writer mirroring StashpadView.applyDue for a SINGLE file
   *  (no view context / no undo stack). Writes due + recurrence + assignees +
   *  tags exactly as the view path does, so the unified picker behaves the same
   *  from a task panel as from the list. */
  private async applyDueResultToFile(file: TFile, folder: string, result: DuePickResult): Promise<void> {
    const assignees = result.assignees ?? [];
    for (const a of assignees) await this.ensureAuthorStubFor(folder, a.id, a.name);
    const assignLinks = assignees.map((a) => this.authorRefFor(folder, a.id, a.name));
    const myId = (this.settings.authorId ?? "").trim();
    const myName = (this.settings.authorName ?? "").trim();
    const meLink = myId && myName ? this.authorRefFor(folder, myId, myName) : null;
    const normTags = result.tags === undefined ? undefined
      : [...new Set(result.tags.map((t) => t.trim().replace(/^#+/, "")).filter(Boolean))];
    await this.app.fileManager.processFrontMatter(file, (m: any) => {
      if (result.iso === null) delete m.due; else { m.due = result.iso; m.task = true; }
      const set3 = (k: string, v?: string) => { const val = (v ?? "").trim(); if (val) { m[k] = val; m.task = true; } else delete m[k]; };
      set3("repeat", result.repeat);
      // repeatMode is meaningful only with a repeat rule.
      set3("repeatMode", result.repeat ? result.repeatMode : "");
      set3("autoDoneAfter", result.autoDoneAfter);
      set3("remindEvery", result.remindEvery);
      if (result.failIfOverdue) { m.failIfOverdue = true; m.task = true; } else delete m.failIfOverdue;
      if (assignLinks.length > 0) { m.assignedTo = assignLinks; if (meLink) m.assignedBy = meLink; m.task = true; }
      else { delete m.assignedTo; delete m.assignedBy; }
      if (normTags !== undefined) { if (normTags.length > 0) m.tags = normTags; else delete m.tags; }
    });
  }

  /** 0.99.17 (#2): seed EVERY known author (vault-wide) into `folder`'s
   *  `_authors/`, not just the local user — so a new folder auto-populates with
   *  coworkers and assignment works without waiting for them to contribute. Each
   *  stub reuses the author's real id. Returns how many stubs were created. */
  async seedKnownAuthorsInFolder(folder: string): Promise<number> {
    let created = 0;
    for (const a of this.collectKnownAuthors()) {
      if (await this.ensureAuthorStubFor(folder, a.id, a.name)) created++;
    }
    return created;
  }

  /** 0.99.19: Task due-date reminders. Obsidian plugins can't fire while the app
   *  is closed, so this runs at LAUNCH (onLayoutReady) and on an interval while
   *  running: it finds tasks whose `due` has passed and that haven't been
   *  reminded yet (tracked by `<id>@<dueRaw>` in settings.notifiedDueKeys, so the
   *  same task+due never re-fires — a changed due date re-keys and reminds again),
   *  shows a PERSISTENT notification under the "reminder" category (so it lands in
   *  the history log + respects mute), then records it. */
  /** 0.140.0: resolve an "un-failable" task that's past due by its grace.
   *  Repeating → roll due forward (stays active); one-off → mark complete. */
  private async autoResolveDueTask(f: TFile, _dueMs: number, now: number): Promise<void> {
    try {
      await this.app.fileManager.processFrontMatter(f, (fm) => {
        // 0.140.1: re-read `due` INSIDE the callback — the metadataCache dueMs
        // the caller passed can be stale (a concurrent sweep / another device
        // may have just rolled it), which would re-roll from the wrong anchor
        // and skip/duplicate a cycle.
        const curDue = fm.due != null ? parseDueString(String(fm.due)) : NaN;
        if (Number.isFinite(curDue) && curDue > now) return; // already rolled forward — done
        const rec = parseRecurrence(fm.repeat as string | undefined);
        // 0.546.2: a date-only due rolls to a date-only due (nextDueValue).
        if (rec) { fm.due = nextDueValue(fm.due, nextDueOnComplete(rec, Number.isFinite(curDue) ? curDue : null, now)); delete fm.completed; }
        else writeCompletedFm(fm as Record<string, unknown>, true);
      });
    } catch (e) { console.warn("[Stashpad] auto-resolve failed", f.path, e); }
  }

  /** 0.305.0: auto-FAIL a one-off task that's overdue and still open — mark it
   *  complete AND tag it "failed", so a missed deadline is closed out on the
   *  record instead of resolving silently (autoResolveDueTask) or sitting open
   *  forever. Also stamps `outcome: failed` + `failedAt`. Re-reads `due` inside
   *  the callback so a concurrent reschedule cancels the fail. */
  private async autoFailDueTask(f: TFile, now: number): Promise<void> {
    try {
      await this.app.fileManager.processFrontMatter(f, (fm) => {
        const curDue = fm.due != null ? parseDueString(String(fm.due)) : NaN;
        if (Number.isFinite(curDue) && curDue > now) return; // rescheduled since — skip
        if (fm.completed === true) return;                   // already done
        writeCompletedFm(fm as Record<string, unknown>, true);
        // Normalize tags to an array and add "failed" if not already present.
        const raw = (fm as { tags?: unknown }).tags;
        const list = Array.isArray(raw) ? raw.map((t) => String(t))
          : typeof raw === "string" ? raw.split(/[,\s]+/).filter(Boolean) : [];
        if (!list.some((t) => t.replace(/^#/, "").toLowerCase() === "failed")) list.push("failed");
        (fm as { tags?: unknown }).tags = list;
        (fm as { outcome?: unknown }).outcome = "failed";
        (fm as { failedAt?: unknown }).failedAt = new Date(now).toISOString();
      });
    } catch (e) { console.warn("[Stashpad] auto-fail failed", f.path, e); }
  }

  /** 0.295.2 (perf): `path → dueMs` for every markdown file that is a reminder
   *  CANDIDATE — same predicate the sweep's own loop used: not under
   *  `/_authors/`, frontmatter present with a non-null `due` that parses, and a
   *  non-empty string `id`. `due` is the only reminder key read here; every
   *  other field the sweep consults (`completed`, `repeat`, `repeatMode`,
   *  `autoDoneAfter`, `remindEvery`, assignees) is still read live from the
   *  metadata cache per candidate, so behaviour is unchanged — the index only
   *  narrows WHICH files get looked at. null = not built yet. */
  private dueIndex: Map<string, number> | null = null;

  /** The candidate test, shared by the full rebuild and the incremental updates
   *  so the two can't drift. Returns the due timestamp, or null for "not a
   *  reminder candidate". */
  private dueMsForCandidate(path: string, fm: { id?: unknown; due?: unknown } | undefined): number | null {
    if (path.includes("/_authors/")) return null;
    if (!fm || fm.due == null) return null;
    if (typeof fm.id !== "string" || !fm.id) return null;
    const dueMs = typeof fm.due === "number" ? fm.due : parseDueString(String(fm.due));
    return Number.isFinite(dueMs) ? dueMs : null;
  }

  /** 0.295.2: full walk — the old per-tick cost, now paid once at startup and
   *  once an hour. */
  private rebuildDueIndex(): void {
    const idx = new Map<string, number>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as { id?: unknown; due?: unknown } | undefined;
      const dueMs = this.dueMsForCandidate(f.path, fm);
      if (dueMs != null) idx.set(f.path, dueMs);
    }
    this.dueIndex = idx;
  }

  /** 0.295.2: keep the index current. "changed" covers edits from THIS device
   *  and files arriving/changing via Sync (the cache re-indexes them and fires),
   *  so a `due` set on another device is picked up without a rebuild. */
  private registerDueIndexEvents(): void {
    this.registerEvent(this.app.metadataCache.on("changed", (f, _data, cache) => {
      if (this.dueIndex == null || f.extension !== "md") return;
      const dueMs = this.dueMsForCandidate(f.path, cache?.frontmatter as { id?: unknown; due?: unknown } | undefined);
      if (dueMs == null) this.dueIndex.delete(f.path);
      else this.dueIndex.set(f.path, dueMs);
    }));
    this.registerEvent(this.app.vault.on("delete", (f) => { this.dueIndex?.delete(f.path); }));
    this.registerEvent(this.app.vault.on("rename", (f, oldPath) => {
      const idx = this.dueIndex;
      if (!idx) return;
      if (f instanceof TFile) {
        const dueMs = idx.get(oldPath);
        idx.delete(oldPath);
        if (dueMs != null) idx.set(f.path, dueMs);
        return;
      }
      // A FOLDER rename fires once for the folder: re-key every entry under the
      // old prefix so a reminder in a just-renamed folder is not delayed until
      // the hourly rebuild (and a persistent one isn't pruned + re-fired early).
      const oldPrefix = oldPath + "/", newPrefix = f.path + "/";
      for (const [path, dueMs] of Array.from(idx)) {
        if (!path.startsWith(oldPrefix)) continue;
        idx.delete(path);
        idx.set(newPrefix + path.slice(oldPrefix.length), dueMs);
      }
    }));
  }

  async checkDueReminders(): Promise<void> {
    const now = Date.now();
    // 0.295.2: lazy build, in case a check somehow runs before the deferred
    // startup build (e.g. the manual command path landing first).
    if (this.dueIndex == null) this.rebuildDueIndex();
    const notified = new Set(this.settings.notifiedDueKeys ?? []);
    const myId = (this.settings.authorId ?? "").trim();
    const due: Array<{ id: string; folder: string; file: TFile; dueMs: number; key: string }> = [];
    // 0.140.0: persistent-reminder re-fire bookkeeping (id → last-notified ms).
    const persistLog = { ...(this.settings.persistReminderLog ?? {}) };
    let persistDirty = false;
    const activePersistIds = new Set<string>(); // 0.140.1: for pruning the log
    let missedRolled = 0; // 0.197.0: interval-mode occurrences closed out as missed
    let autoFailed = 0;   // 0.305.0: one-off tasks auto-failed on overdue
    // 0.295.2: scan the index, not the vault. Snapshot the entries first — the
    // body awaits (auto-resolve / occurrence spawn), and those writes fire
    // "changed", which would mutate the map mid-iteration. The per-file
    // predicate below is unchanged and re-runs against the LIVE cache, so a
    // stale index entry (file gone, `due` cleared since) is simply skipped.
    for (const [path, indexedDueMs] of [...(this.dueIndex ?? new Map<string, number>())]) {
      if (indexedDueMs > now) continue; // not due yet — cheapest possible reject
      const f = this.app.vault.getAbstractFileByPath(path);
      if (!(f instanceof TFile)) { this.dueIndex?.delete(path); continue; }
      if (f.path.includes("/_authors/")) continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as { id?: unknown; due?: unknown; completed?: unknown; repeat?: unknown; autoDoneAfter?: unknown; remindEvery?: unknown } | undefined;
      if (!fm || fm.due == null) continue;
      const id = typeof fm.id === "string" ? fm.id : "";
      if (!id) continue;
      const dueRaw = String(fm.due);
      const dueMs = typeof fm.due === "number" ? fm.due : parseDueString(dueRaw);
      // A date-only due reminds at the configured time on its day, not midnight.
      if (!Number.isFinite(dueMs) || reminderAtMs(dueMs, fm.due, this.settings.dateOnlyDueReminderTime) > now) continue; // not due yet

      // 0.305.0: auto-FAIL — a one-off task with `failIfOverdue` that's still
      // open past its due date is closed out as a miss (complete + "failed" tag)
      // rather than sitting open. Checked BEFORE auto-complete so an explicit
      // fail policy wins over a silent resolve if both are set. Repeating tasks
      // are left to the repeat / interval machinery, which already models misses.
      if (fm.completed !== true && (fm as { failIfOverdue?: unknown }).failIfOverdue === true
          && !parseRecurrence(fm.repeat as string | undefined)
          && now > dueDeadlineMs(dueMs, fm.due)) {
        await this.autoFailDueTask(f, now);
        autoFailed++;
        continue;
      }
      // 0.140.0: auto-complete-after ("un-failable" tasks) — once past due by
      // the configured grace, resolve WITHOUT reminding. A repeating task rolls
      // forward; a one-off just gets marked complete. Runs before assignee
      // scoping so it applies regardless of who'd be reminded.
      if (fm.completed !== true) {
        const grace = parseDuration(fm.autoDoneAfter as string | undefined);
        // 0.546.2: grace counts from the DEADLINE — the end of the day for a
        // date-only due (it was midnight, so a <7h grace auto-resolved a
        // date-only task at 07:00 before it ever reminded).
        if (grace != null && now >= dueDeadlineMs(dueMs, fm.due) + grace) {
          await this.autoResolveDueTask(f, dueMs, now);
          continue;
        }
      }
      // 0.197.0: repeatMode "interval" — a new occurrence every interval whether or
      // not the last was finished. Once THIS occurrence's window has elapsed, close
      // it out flagged as missed and spawn the next, so the list shows what was
      // skipped instead of one note quietly sliding forward.
      if (fm.completed !== true) {
        const mode = parseRepeatMode((fm as { repeatMode?: unknown }).repeatMode);
        const recI = mode === "interval" ? parseRecurrence(fm.repeat as string | undefined) : null;
        if (recI) {
          const windowEnd = recI.next(dueMs);
          if (now >= windowEnd) {
            // 0.211.6 (L10): claim the roll atomically against the FILE, not the
            // lagging cache — otherwise two sweeps in the cache-lag window both spawn
            // a successor and the user gets duplicate tasks.
            if (!(await claimOccurrenceMissed(this.app, f, now))) continue;
            // Anchor the next occurrence to the schedule, not to "now", so a task
            // ignored for weeks lands back on its real cadence rather than drifting.
            let nextMs = windowEnd;
            let guard = 0;
            while (nextMs <= now && guard++ < 500) nextMs = recI.next(nextMs);
            await spawnNextOccurrence(this.app, f, nextDueValue(fm.due, nextMs), () => this.mintNoteId());
            missedRolled++;
            continue;
          }
        }
      }
      if (fm.completed === true) continue; // completed one-offs: nothing to do

      const assignees = parseAssignees(fm);
      if (assignees.length > 0 && !(myId && assignees.some((a) => a.id === myId))) continue;

      // 0.140.0: persistent reminders re-fire every `remindEvery` until done —
      // otherwise the once-per-(id@due) key suppresses repeats.
      const every = parseDuration(fm.remindEvery as string | undefined);
      if (every != null) {
        activePersistIds.add(id);
        const last = persistLog[id] ?? 0;
        if (now - last >= every) {
          persistLog[id] = now; persistDirty = true;
          due.push({ id, folder: (f.parent?.path ?? "").replace(/\/+$/, ""), file: f, dueMs, key: `${id}@persist` });
        }
        continue; // persistent tasks bypass the once-only key path
      }

      const key = `${id}@${dueRaw}`;
      if (notified.has(key)) continue;
      due.push({ id, folder: (f.parent?.path ?? "").replace(/\/+$/, ""), file: f, dueMs, key });
    }
    // 0.140.1: actually prune the persist log (the old code only wrote it back)
    // — drop ids that are no longer a live persistent+due task, so it can't grow
    // unbounded after tasks complete/lose remindEvery.
    for (const kId of Object.keys(persistLog)) if (!activePersistIds.has(kId)) { delete persistLog[kId]; persistDirty = true; }
    if (persistDirty) { this.settings.persistReminderLog = persistLog; await this.saveSettings(); }
    // 0.305.0: surface auto-fails even when nothing else is due (the early
    // return below would otherwise swallow the notice).
    if (autoFailed > 0) {
      this.notifications.show({
        message: `⛔ ${autoFailed} task${autoFailed === 1 ? " was" : "s were"} past due and marked failed.`,
        kind: "warning", category: "reminder", folder: "",
      });
    }
    if (due.length === 0) return;
    // Record up front so the interval / a fast re-entry can't double-fire.
    // 0.140.1: EXCLUDE `@persist` keys — they're never read back (the persist
    // path bypasses `notified`), so appending them just churned the 2000-cap
    // ring and evicted legit `id@due` keys (→ old past-due one-offs re-notify).
    this.settings.notifiedDueKeys = [...(this.settings.notifiedDueKeys ?? []), ...due.filter((d) => !d.key.endsWith("@persist")).map((d) => d.key)].slice(-2000);
    await this.saveSettings();
    await this.showDueToasts(due);
    if (missedRolled > 0) {
      this.notifications.show({
        message: `🔁 ${missedRolled} recurring task${missedRolled === 1 ? " was" : "s were"} missed and rolled to the next interval.`,
        kind: "warning", category: "reminder", folder: "",
      });
    }
  }

  /** 0.185.0: render the due-task toasts. Up to 3 due tasks each get their own
   *  tappable card (whole card opens the task without hijacking the current tab;
   *  the Snooze corner opens the scheduler); more than that collapses to one
   *  summary toast. Shared by the automatic check and the manual resend command. */
  private async showDueToasts(due: Array<{ id: string; folder: string; file: TFile; dueMs: number }>): Promise<void> {
    if (due.length === 0) return;
    const titleOf = async (file: TFile): Promise<string> => {
      try {
        const body = splitFrontmatter(await this.app.vault.cachedRead(file)).body;
        const line = body.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0);
        if (line) return line.replace(/^[#>\-*\s]+/, "").slice(0, 60);
      } catch { /* fall through to filename */ }
      return titleFromBasename(file.basename);
    };
    if (due.length <= 3) {
      for (const d of due) {
        const title = await titleOf(d.file);
        this.notifications.show({
          message: `⏰ Task due: “${title}” (${isBareDateDue(this.app.metadataCache.getFileCache(d.file)?.frontmatter?.due) ? formatDateOnly(d.dueMs, this.settings) : formatDateTime(d.dueMs, this.settings)})`,
          kind: "warning", category: "reminder", duration: 0, folder: d.folder, affectedIds: [d.id],
          // 0.171.0: whole card opens the task; the corner Snooze control opens
          // the scheduler/assigner modal instead (layered above, stopPropagation).
          // 0.185.0 → 0.199.0: always a FRESH tab. Reusing an existing folder
          // tab navigated that tab to the task — which reads as "my tab got
          // overwritten". 0.569.0: that rule now lives in the notification
          // router, shared by every toast.
          open: { folder: d.folder, id: d.id, body: true, button: false },
          overlayAction: {
            label: "Snooze", icon: "alarm-clock-check", title: "Snooze / reschedule…",
            onClick: () => void this.openSchedulerForRef(d.folder, d.id),
          },
        });
      }
    } else {
      this.notifications.show({
        message: `⏰ ${due.length} tasks are due — open the Tasks panel to review.`,
        kind: "warning", category: "reminder", duration: 0, folder: "",
      });
    }
  }

  /** 0.185.0: manually re-fire reminders for every incomplete, past-due task
   *  assigned to me (or unassigned) — the "pop my backlog up again" command.
   *  Unlike checkDueReminders it ignores the once-per-(id@due) dedup, doesn't
   *  auto-resolve tasks, and doesn't touch the persist log; a pure on-demand
   *  re-notify. */
  async resendDueReminders(): Promise<void> {
    const now = Date.now();
    const myId = (this.settings.authorId ?? "").trim();
    const due: Array<{ id: string; folder: string; file: TFile; dueMs: number }> = [];
    // 0.296.0 (perf): scan the due index instead of sweeping every markdown file
    // and reading its cache. The index's candidate predicate (not under
    // `/_authors/`, `due` present and parseable, non-empty string `id`) is a
    // SUPERSET-free match for this loop's own first three rejections, so the
    // candidate set is identical — `completed`, the assignee scoping and the
    // due-vs-now test still run live below, unchanged.
    // Rebuilt unconditionally, not just when null: this is a MANUAL command
    // fired once by the user, so a full walk is affordable and correctness beats
    // speed — it can't miss a note whose `due` arrived while the index was
    // unbuilt, or one the incremental events somehow didn't see.
    this.rebuildDueIndex();
    for (const path of [...(this.dueIndex ?? new Map<string, number>()).keys()]) {
      const f = this.app.vault.getAbstractFileByPath(path);
      if (!(f instanceof TFile)) continue;
      if (f.path.includes("/_authors/")) continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as { id?: unknown; due?: unknown; completed?: unknown } | undefined;
      if (!fm || fm.due == null) continue;
      const id = typeof fm.id === "string" ? fm.id : "";
      if (!id || fm.completed === true) continue;
      const dueMs = typeof fm.due === "number" ? fm.due : parseDueString(String(fm.due));
      if (!Number.isFinite(dueMs) || reminderAtMs(dueMs, fm.due, this.settings.dateOnlyDueReminderTime) > now) continue; // not due yet
      const assignees = parseAssignees(fm);
      if (assignees.length > 0 && !(myId && assignees.some((a) => a.id === myId))) continue;
      due.push({ id, folder: (f.parent?.path ?? "").replace(/\/+$/, ""), file: f, dueMs });
    }
    if (due.length === 0) { notify("No incomplete tasks are due — your backlog is clear. 🎉"); return; }
    await this.showDueToasts(due);
  }

  /** 0.99.17 (#3): the "centralized sync" — rebuild the registry from the whole
   *  vault, then ensure every known author has a stub in every Stashpad folder.
   *  Backfills existing folders (new folders are handled at creation). */
  async syncAuthorsAcrossFolders(): Promise<void> {
    await this.rebuildAuthorRegistry(); // learn every author from the vault first
    const authors = this.collectKnownAuthors();
    const folders = this.discoverStashpadFolders();
    if (!authors.length || !folders.length) { notify("No authors or Stashpad folders to sync."); return; }
    const prog = folders.length * authors.length > 8 ? notify("", 0) : null;
    let created = 0;
    for (const folder of folders) {
      prog?.setMessage(`Syncing authors → ${folder.split("/").pop()}…`);
      for (const a of authors) {
        if (await this.ensureAuthorStubFor(folder, a.id, a.name)) created++;
      }
    }
    prog?.hide();
    this.notifications.show({
      message: `Synced authors across ${folders.length} folder${folders.length === 1 ? "" : "s"} — ${created} new stub${created === 1 ? "" : "s"} (${authors.length} author${authors.length === 1 ? "" : "s"} known).`,
      kind: "success", category: "system", folder: "",
    });
  }

  /** 0.99.16: VAULT-WIDE list of known authors for the assignee pickers — the
   *  union of the LOCAL registry (per-config, so in a shared vault it mostly
   *  knows just this user) AND a scan of every folder's `_authors/` stub files
   *  (id from the filename, display name from the stub's aliases/name). This is
   *  what surfaces COWORKERS who exist in shared folders but aren't in this
   *  device's registry — the reason only the local user showed up before.
   *  Deduped by id (registry name wins); the local user is listed first. Also
   *  warms the registry with anything new it finds (idempotent after the first). */
  collectKnownAuthors(): Array<{ id: string; name: string }> {
    const byId = new Map<string, string>();
    // The local user is always "known" (from settings), even before they have a
    // stub or any authored notes — and listed first.
    const myId = (this.settings.authorId ?? "").trim();
    const myName = (this.settings.authorName ?? "").trim();
    if (myId && myName) byId.set(myId, myName);
    for (const a of this.authorRegistry.all()) if (!byId.has(a.id)) byId.set(a.id, a.name);
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (!f.path.includes("/_authors/")) continue;
      const parsed = this.parseAuthorFilePath(f.path);
      if (!parsed) continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as { aliases?: unknown; name?: unknown } | undefined;
      const aliasName = Array.isArray(fm?.aliases)
        ? ((fm.aliases as unknown[]).find((x) => typeof x === "string") ?? "")
        : (typeof fm?.aliases === "string" ? fm.aliases : "");
      const name = (aliasName || (typeof fm?.name === "string" ? fm.name : "") || parsed.name).trim();
      if (!byId.has(parsed.id)) byId.set(parsed.id, name);
      this.authorRegistry.record({ id: parsed.id, name }); // warm the registry (no-op if unchanged)
    }
    return [...byId.entries()].map(([id, name]) => ({ id, name }));
  }

  /** 0.77.2: rebuild the author registry from scratch by scanning the
   *  vault. The authoritative inputs are (a) the `_authors` stub files
   *  (id from filename, display name from `aliases`/`name`/H1, plus role/
   *  department frontmatter) and (b) author/contributor wikilinks across
   *  all note frontmatter (for ids whose stub was deleted). Stub metadata
   *  wins over note-link names when both exist. Preserves firstSeen +
   *  rename history for ids already in the registry. Returns a summary. */
  async rebuildAuthorRegistry(): Promise<{ total: number; fromStubs: number; fromNotes: number }> {
    const stashpads = this.discoverStashpadFolders();
    const byId = new Map<string, { id: string; name?: string; role?: string; department?: string; bot?: boolean; fromStub: boolean }>();

    // Pass 1: author wikilinks across all note frontmatter.
    let fromNotes = 0;
    for (const file of this.app.vault.getMarkdownFiles()) {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as any;
      if (!fm) continue;
      const refs: string[] = [];
      if (typeof fm.author === "string") refs.push(fm.author);
      if (Array.isArray(fm.contributors)) {
        for (const c of fm.contributors) if (typeof c === "string") refs.push(c);
      }
      for (const raw of refs) {
        const parsed = this.parseAuthorRef(raw);
        if (!parsed) continue;
        if (!byId.has(parsed.id)) { byId.set(parsed.id, { id: parsed.id, name: parsed.name, fromStub: false }); fromNotes++; }
        else { const e = byId.get(parsed.id)!; if (!e.name && parsed.name) e.name = parsed.name; }
      }
    }

    // Pass 2: stub files (authoritative for name/role/department).
    let fromStubs = 0;
    for (const folder of stashpads) {
      const dir = `${folder}/_authors`;
      for (const file of this.app.vault.getMarkdownFiles()) {
        if (!file.path.startsWith(dir + "/")) continue;
        const parsed = this.parseAuthorFilePath(file.path);
        if (!parsed) continue;
        const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as any;
        const aliasName = Array.isArray(fm?.aliases) ? (fm.aliases.find((a: any) => typeof a === "string") ?? "")
          : (typeof fm?.aliases === "string" ? fm.aliases : "");
        const name = (aliasName || (typeof fm?.name === "string" ? fm.name : "") || parsed.name).trim();
        const role = typeof fm?.role === "string" ? fm.role : undefined;
        const department = typeof fm?.department === "string" ? fm.department : undefined;
        const bot = fm?.bot === true || fm?.bot === "true";
        const existing = byId.get(parsed.id);
        if (!existing) fromStubs++;
        byId.set(parsed.id, {
          id: parsed.id,
          name: name || existing?.name,
          role: role ?? existing?.role,
          department: department ?? existing?.department,
          bot: bot || existing?.bot,
          fromStub: true,
        });
      }
    }

    await this.authorRegistry.load();
    this.authorRegistry.replaceAll([...byId.values()]);
    await this.authorRegistry.save();
    return { total: byId.size, fromStubs, fromNotes };
  }

  /** Build the markdown content for an author stub file. Uses the
   *  Obsidian-native `aliases` for the display name (so `[[Name]]`
   *  resolves to the stub and it surfaces in quick switcher) plus role/
   *  department + a created stamp + an H1. Stashpad-owned; safe to
   *  regenerate. */
  buildAuthorStub(rec: { id: string; name: string; role?: string; department?: string; bot?: boolean }, created: string): string {
    // Collapse any newlines (defensive — a pasted value could contain one)
    // so YAML scalars + the H1 stay single-line, and escape backslashes
    // before quotes for a valid double-quoted YAML string. Without the
    // backslash pass, a name like `a\b` would produce invalid YAML and an
    // unreadable stub.
    const oneLine = (s: string) => s.replace(/[\r\n]+/g, " ").trim();
    const esc = (s: string) => oneLine(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
    const name = oneLine(rec.name);
    const lines = ["---", `authorId: ${rec.id}`, `aliases:`, `  - "${esc(rec.name)}"`];
    if (rec.role) lines.push(`role: "${esc(rec.role)}"`);
    if (rec.department) lines.push(`department: "${esc(rec.department)}"`);
    if (rec.bot) lines.push(`bot: true`);
    lines.push(`created: ${created}`, "---", `# ${name}`);
    return lines.join("\n");
  }

  /** 0.77.3: for every author the registry knows about, ensure a stub
   *  file exists in every discovered Stashpad folder — regenerating any
   *  that were deleted, from the remembered name/role/department. Never
   *  overwrites an existing stub (that's syncAuthorFilesToName's job).
   *  Returns the count of stubs created. */
  async restoreMissingAuthorStubs(): Promise<{ created: number; folders: number }> {
    await this.authorRegistry.load();
    const authors = this.authorRegistry.all().filter((a) => a.id && a.name);
    const folders = this.discoverStashpadFolders();
    const allFiles = this.app.vault.getMarkdownFiles();
    let created = 0;
    for (const folder of folders) {
      const dir = `${folder}/_authors`;
      // Precompute the set of author ids that already have a stub in this
      // dir (under any name) once per folder, rather than rescanning the
      // whole vault for every author.
      const presentIds = new Set<string>();
      for (const f of allFiles) {
        if (!f.path.startsWith(dir + "/")) continue;
        const id = this.parseAuthorFilePath(f.path)?.id;
        if (id) presentIds.add(id);
      }
      for (const rec of authors) {
        if (presentIds.has(rec.id)) continue;     // don't duplicate after a rename
        const safe = this.authorNameToSafe(rec.name);
        const path = `${dir}/${safe}-${rec.id}.md`;
        try {
          await this.ensureFolderPath(dir);
          if (await this.app.vault.adapter.exists(path)) continue;
          await this.app.vault.create(path, this.buildAuthorStub(rec, rec.firstSeen ?? new Date().toISOString()));
          created++;
        } catch (e) {
          console.warn("[Stashpad] restore author stub failed", path, e);
        }
      }
    }
    return { created, folders: folders.length };
  }

  // ===== 0.499.0: identity actions + author-registry management =====
  // Two distinct operations the old single name field conflated:
  //   - RENAME (name field): keep your id, change your display name,
  //     propagate to your notes (syncAuthorFilesToName). Unchanged.
  //   - SWITCH IDENTITY: become a DIFFERENT author. Two flavours below —
  //     "New identity" (mint a fresh id; for a cloned config that's now a
  //     different person) and "Adopt existing" (take an id already in the
  //     registry). Neither rewrites existing notes; they only change what
  //     YOU get stamped as going forward.
  // Plus registry maintenance: merge (reassign one id→another across the
  // vault), delete (forget a cached entry), clear rename history.

  /** Open a fuzzy picker over registry authors (minus excluded ids). */
  private pickAuthor(placeholder: string, excludeIds: string[], onPick: (a: AuthorRecord) => void): void {
    const list = this.authorRegistry.all().filter((a) => !excludeIds.includes(a.id));
    if (!list.length) { new Notice("No other authors in the registry — try Rebuild first."); return; }
    new AuthorSuggestModal(this.app, placeholder, list, onPick).open();
  }

  /** "New identity" flow: prompt for a name, warn, then mint a fresh id. */
  promptNewIdentity(onDone?: () => void): void {
    const curName = (this.settings.authorName ?? "").trim();
    const curId = (this.settings.authorId ?? "").trim();
    new NamePromptModal(this.app, "New author identity", "Your name", curName, (raw) => {
      const name = raw.trim();
      if (!name) { new Notice("Enter a name."); return; }
      new ConfirmModal(this.app, "Create a new identity?",
        `You'll get a **new author id** and be stamped as **${name}** from now on.\n\nExisting notes stay under your current identity (**${curName || "unset"}**${curId ? ` · id ${curId}` : ""}) — they are NOT rewritten. Use this after cloning a coworker's config folder so you don't inherit their identity.`,
        "Create new identity",
        async (ok) => {
          if (!ok) return;
          await this.switchToNewIdentity(name);
          new Notice(`New identity: ${name} (id ${this.settings.authorId}).`);
          onDone?.();
        }).open();
    }).open();
  }

  /** Mint a brand-new authorId under `name`. Existing notes untouched. */
  async switchToNewIdentity(name: string): Promise<void> {
    this.settings.authorId = newId();
    this.settings.authorName = name.trim();
    await this.saveSettings();
    await this.syncAuthorFilesToName();      // make the stub for the new id
    await this.restoreMissingAuthorStubs();
  }

  /** "Adopt existing" flow: pick an author already in the registry and
   *  become them going forward. */
  promptAdoptIdentity(onDone?: () => void): void {
    this.pickAuthor("Adopt an existing author…", [(this.settings.authorId ?? "").trim()], (a) => {
      new ConfirmModal(this.app, "Adopt this identity?",
        `You'll be stamped as **${a.name || "(unnamed)"}** (id ${a.id}) from now on. Existing notes are not rewritten.`,
        "Adopt identity",
        async (ok) => {
          if (!ok) return;
          await this.adoptIdentity(a.id, a.name);
          new Notice(`Adopted identity: ${a.name || a.id}.`);
          onDone?.();
        }).open();
    });
  }

  /** Confirm + adopt a SPECIFIC author (from a Known Authors row). */
  promptAdoptAuthor(id: string, name: string, onDone?: () => void): void {
    new ConfirmModal(this.app, "Adopt this identity?",
      `You'll be stamped as **${name || "(unnamed)"}** (id ${id}) from now on. Existing notes are not rewritten.`,
      "Adopt identity",
      async (ok) => {
        if (!ok) return;
        await this.adoptIdentity(id, name);
        new Notice(`Adopted identity: ${name || id}.`);
        onDone?.();
      }).open();
  }

  /** Take over an existing author id/name for the local user. */
  async adoptIdentity(id: string, name: string): Promise<void> {
    this.settings.authorId = id.trim();
    this.settings.authorName = name.trim();
    await this.saveSettings();
    await this.syncAuthorFilesToName();
    await this.restoreMissingAuthorStubs();
  }

  // ===== 0.501.0: AI bot authors =====

  /** Bots to offer in the picker: every bot already in the registry, plus the
   *  default suggestions not yet added (deduped by id). */
  availableBots(): BotDef[] {
    const byId = new Map<string, BotDef>();
    for (const b of DEFAULT_BOTS) byId.set(b.id, { id: b.id, name: b.name });
    for (const r of this.authorRegistry.bots()) byId.set(r.id, { id: r.id, name: r.name || r.id });
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  /** Register a bot in the registry (idempotent). Stub files are created
   *  per-folder when the bot is actually stamped (see attributeToBot). */
  ensureBotAuthor(id: string, name: string): BotDef {
    id = (id ?? "").trim();
    name = (name ?? "").trim() || id;
    this.authorRegistry.record({ id, name, bot: true });
    return { id, name };
  }

  /** Open the bot picker; `onPick` gets a registered bot (custom bots are
   *  prompted for a name and minted with a bot-prefixed id). */
  pickBot(onPick: (bot: BotDef) => void): void {
    const CUSTOM: BotDef = { id: "__custom__", name: "➕ Add a custom bot…" };
    new BotPickerModal(this.app, [...this.availableBots(), CUSTOM], (chosen) => {
      if (chosen.id === "__custom__") {
        new NamePromptModal(this.app, "Custom AI bot", "Bot name", "", (raw) => {
          const name = raw.trim();
          if (!name) { new Notice("Enter a bot name."); return; }
          onPick(this.ensureBotAuthor("bot" + newId(5), name));
        }).open();
        return;
      }
      onPick(this.ensureBotAuthor(chosen.id, chosen.name));
    }).open();
  }

  /** Delete an author from the registry (rebuildable cache — notes keep
   *  their id; Rebuild re-adds anyone still referenced). */
  promptDeleteAuthor(id: string, onDone?: () => void): void {
    const rec = this.authorRegistry.get(id);
    const label = rec?.name || id;
    new ConfirmModal(this.app, "Delete author from registry?",
      `Forget **${label}** (id ${id}). The registry is a rebuildable cache, so this only drops the cached name/role/rename-history — notes keep their author id, and **Rebuild** re-adds anyone still referenced in the vault. Their author page files are left in place.`,
      "Forget author",
      (ok) => {
        if (!ok) return;
        this.authorRegistry.remove(id);
        new Notice(`Removed ${label} from the registry.`);
        onDone?.();
      }, "Cancel", true).open();
  }

  /** Clear an author's rename history (keeps the record + current name). */
  clearAuthorRenameHistory(id: string, onDone?: () => void): void {
    if (this.authorRegistry.clearRenames(id)) { new Notice("Rename history cleared."); onDone?.(); }
    else new Notice("No rename history to clear.");
  }

  /** Merge flow: pick a target, confirm the note count, reassign. */
  promptMergeAuthor(fromId: string, onDone?: () => void): void {
    const fromRec = this.authorRegistry.get(fromId);
    const fromLabel = fromRec?.name || fromId;
    this.pickAuthor(`Merge "${fromLabel}" into…`, [fromId], (to) => {
      const count = this.notesReferencingAuthor(fromId).length;
      new ConfirmModal(this.app, "Merge authors?",
        `Reassign **${count}** note reference${count === 1 ? "" : "s"} from **${fromLabel}** (id ${fromId}) to **${to.name || to.id}** (id ${to.id}), then remove ${fromLabel} from the registry.\n\nThis rewrites author / contributor / assignee links in those notes. Undoable from the Stashpad list (Undo) immediately after.`,
        "Merge",
        async (ok) => {
          if (!ok) return;
          const r = await this.mergeAuthors(fromId, to.id, to.name || to.id);
          new Notice(`Merged: ${r.notes} note${r.notes === 1 ? "" : "s"} reassigned to ${to.name || to.id}.`);
          onDone?.();
        }, "Cancel", true).open();
    });
  }

  /** Rewrite a single author wikilink ref from one id to another,
   *  preserving the note-folder prefix so the link still resolves. Returns
   *  null when `raw` doesn't reference `fromId`. */
  private rewriteAuthorRef(raw: string, fromId: string, toId: string, toName: string): string | null {
    const parsed = parseAuthorRef(raw);
    if (!parsed || parsed.id !== fromId) return null;
    const m = raw.match(/^\s*\[\[(.*_authors\/)/);        // every author ref has _authors/
    const prefix = m ? m[1] : "_authors/";
    const safe = this.authorNameToSafe(toName);
    const aliasSafe = toName.replace(/[[\]|]/g, "").trim() || safe;   // 0.77.11 escaping
    return `[[${prefix}${safe}-${toId}.md|${aliasSafe}]]`;
  }

  /** Capture the before-state of every note referencing `id` in author /
   *  contributors / assignedTo frontmatter (skipping _authors stubs). Used
   *  for the merge count, the rewrite, and the undo snapshot. */
  private notesReferencingAuthor(id: string): Array<{ path: string; author: any; contributors: any; assignedTo: any }> {
    const out: Array<{ path: string; author: any; contributors: any; assignedTo: any }> = [];
    const refsId = (v: any) => typeof v === "string" && parseAuthorRef(v)?.id === id;
    for (const file of this.app.vault.getMarkdownFiles()) {
      if (file.path.includes("/_authors/")) continue;
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as any;
      if (!fm) continue;
      const contribs = Array.isArray(fm.contributors) ? fm.contributors : [];
      const assigns = Array.isArray(fm.assignedTo) ? fm.assignedTo : (fm.assignedTo != null ? [fm.assignedTo] : []);
      if (refsId(fm.author) || contribs.some(refsId) || assigns.some(refsId)) {
        out.push({
          path: file.path,
          author: fm.author,
          contributors: Array.isArray(fm.contributors) ? [...fm.contributors] : fm.contributors,
          assignedTo: Array.isArray(fm.assignedTo) ? [...fm.assignedTo] : fm.assignedTo,
        });
      }
    }
    return out;
  }

  /** Reassign every author/contributor/assignee ref for `fromId` to
   *  `toId`/`toName` across the vault, remove the source from the registry,
   *  and register an Undo. Returns the note count changed. */
  async mergeAuthors(fromId: string, toId: string, toName: string): Promise<{ notes: number }> {
    if (!fromId || !toId || fromId === toId) return { notes: 0 };
    const fromRec = this.authorRegistry.get(fromId);
    const changes = this.notesReferencingAuthor(fromId);
    const remap = (arr: any[]) => arr.map((x) => typeof x === "string" ? (this.rewriteAuthorRef(x, fromId, toId, toName) ?? x) : x);
    for (const c of changes) {
      const f = this.app.vault.getAbstractFileByPath(c.path);
      if (!(f instanceof TFile)) continue;
      try {
        await this.app.fileManager.processFrontMatter(f, (m: any) => {
          if (typeof m.author === "string") { const r = this.rewriteAuthorRef(m.author, fromId, toId, toName); if (r) m.author = r; }
          if (Array.isArray(m.contributors)) {
            const authorId = parseAuthorRef(m.author)?.id;
            const seen = new Set<string>();
            // Remap, then drop contributors that now duplicate each other or
            // the (possibly just-merged) author — merging A→B on a note that
            // listed both would otherwise leave B twice.
            m.contributors = remap(m.contributors).filter((x: any) => {
              const cid = typeof x === "string" ? parseAuthorRef(x)?.id : null;
              if (!cid) return true;                    // keep non-author entries as-is
              if (cid === authorId || seen.has(cid)) return false;
              seen.add(cid);
              return true;
            });
          }
          if (Array.isArray(m.assignedTo)) m.assignedTo = remap(m.assignedTo);
          else if (typeof m.assignedTo === "string") { const r = this.rewriteAuthorRef(m.assignedTo, fromId, toId, toName); if (r) m.assignedTo = r; }
        });
      } catch (e) { console.warn("[Stashpad] mergeAuthors: write failed", c.path, e); }
    }
    this.authorRegistry.remove(fromId);
    if (changes.length) {
      const root = this.stashpadRootForUndo(changes.map((c) => c.path));
      this.refreshOpenViewsForFolder(root);        // re-render footers with the new author
      this.getUndoStack(root).push({
        label: `Merge author (${changes.length} note${changes.length === 1 ? "" : "s"})`,
        undo: async () => {
          for (const c of changes) {
            const f = this.app.vault.getAbstractFileByPath(c.path);
            if (!(f instanceof TFile)) continue;
            try {
              await this.app.fileManager.processFrontMatter(f, (m: any) => {
                if (c.author === undefined) delete m.author; else m.author = c.author;
                if (c.contributors === undefined) delete m.contributors; else m.contributors = c.contributors;
                if (c.assignedTo === undefined) delete m.assignedTo; else m.assignedTo = c.assignedTo;
              });
            } catch (e) { console.warn("[Stashpad] mergeAuthors undo failed", c.path, e); }
          }
          if (fromRec) this.authorRegistry.restore(fromRec);
          this.refreshOpenViewsForFolder(root);
        },
        redo: async () => { await this.mergeAuthors(fromId, toId, toName); },
      });
    }
    return { notes: changes.length };
  }

  /** Pick the Stashpad root that holds the most of `paths` — the bucket for
   *  a cross-folder merge's single Undo entry (the undo closure itself spans
   *  folders regardless). */
  private stashpadRootForUndo(paths: string[]): string {
    const roots = this.discoverStashpadFolders();
    const tally = new Map<string, number>();
    for (const p of paths) {
      const root = roots.find((r) => p.startsWith(r.replace(/\/+$/, "") + "/"));
      if (root) tally.set(root, (tally.get(root) ?? 0) + 1);
    }
    let best = roots[0] ?? "";
    let n = -1;
    for (const [r, c] of tally) if (c > n) { best = r; n = c; }
    return best;
  }

  /** 0.79.18: convert plain-text `attachments` frontmatter entries to
   *  internal links (`[[path]]`) across all notes. Idempotent — only
   *  rewrites notes that have at least one non-link entry, and
   *  `toAttachmentLink` never re-brackets an existing link, so re-running
   *  can't double-wrap or loop. Returns the count of notes changed. */
  async convertAttachmentsToLinks(): Promise<number> {
    let converted = 0;
    const isLink = (s: string) => /^\[\[.*\]\]$/.test(s.trim());
    for (const folder of this.discoverStashpadFolders()) {
      const dir = folder.replace(/\/+$/, "");
      for (const f of this.app.vault.getMarkdownFiles()) {
        const fdir = f.parent?.path?.replace(/\/+$/, "") ?? "";
        if (fdir !== dir && !fdir.startsWith(dir + "/")) continue;
        if (isInReservedSubfolder(f.path)) continue; // skip _archive/_attachments/…
        if (this.rebootstrapIgnores(f)) continue; // 0.604.0
        const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as any;
        if (!fm || typeof fm.id !== "string" || !fm.id) continue;
        const att: any = fm.attachments;
        const isArr = Array.isArray(att);
        const isScalar = typeof att === "string" && att.trim().length > 0;
        if (!isArr && !isScalar) continue;
        // 0.85.9: also handle a SCALAR `attachments:` (hand-edited / odd import)
        // — normalize it to a one-item list of the canonical link form.
        const needs = isScalar
          ? !isLink(att)
          : (att as any[]).some((a: any) => typeof a === "string" && a.trim() && !isLink(a));
        if (!needs) continue;
        try {
          await this.app.fileManager.processFrontMatter(f, (m: any) => {
            if (Array.isArray(m.attachments)) {
              m.attachments = m.attachments.map((a: any) => (typeof a === "string" && a.trim()) ? toAttachmentLink(a) : a);
            } else if (typeof m.attachments === "string" && m.attachments.trim()) {
              m.attachments = [toAttachmentLink(m.attachments)];
            }
          });
          converted++;
        } catch (e) { console.warn("[Stashpad] attachment-link conversion failed", f.path, e); }
      }
    }
    return converted;
  }

  /** 0.79.12: add each discovered Stashpad folder's `_archive` to
   *  Obsidian's "Excluded files" list (`userIgnoreFilters`) so native
   *  search, quick switcher, graph, and link suggestions skip the
   *  import-originals graveyard. Add-only + idempotent — never removes the
   *  user's own entries. Uses Obsidian's internal vault config getters,
   *  which are undocumented; guarded in try/catch in case they change. */
  syncObsidianExcludedArchives(): void {
    try {
      const vault = this.app.vault as any;
      if (typeof vault.getConfig !== "function" || typeof vault.setConfig !== "function") return;
      const current: string[] = Array.isArray(vault.getConfig("userIgnoreFilters"))
        ? vault.getConfig("userIgnoreFilters") : [];
      const set = new Set(current);
      let changed = false;
      for (const folder of this.discoverStashpadFolders()) {
        const path = `${folder.replace(/\/+$/, "")}/_archive/`;
        if (!set.has(path)) { set.add(path); changed = true; }
      }
      if (changed) vault.setConfig("userIgnoreFilters", [...set]);
    } catch (e) {
      console.warn("[Stashpad] couldn't update Obsidian excluded files", e);
    }
  }

  /** 0.79.4: open the import destination chooser. Pinned top entry opens
   *  the OS file picker into the default folder; other entries target a
   *  specific Stashpad folder. With a single folder, skip to the picker. */
  openImportPicker(): void {
    const folders = this.discoverStashpadFolders();
    if (folders.length === 0) { notify("No Stashpad folders to import into."); return; }
    if (folders.length === 1) { this.importService.pickFilesInto(folders[0]); return; }
    const def = this.importService.defaultDestination() ?? folders[0];
    new ImportTargetModal(this.app, def, folders, (folder) => this.importService.pickFilesInto(folder)).open();
  }

  /** 0.84.1: manual counterpart to auto-import. Scans the top level of a
   *  Stashpad folder for loose files moved in from outside (Finder/Explorer
   *  copy, etc.) that Stashpad hasn't processed — i.e. files with no Stashpad
   *  `id` frontmatter — and imports them (md → note + archive original; other
   *  → _attachments + linking note). Lighter than a full rebootstrap: just
   *  this folder's direct children, no slug/frontmatter/registry sweep. Needed
   *  because the live drop-watcher only catches `.stash` files via Obsidian
   *  vault events; a plain file pasted in via Finder is otherwise only swept
   *  on rebootstrap (and only when auto-import is on). */
  async runImportLooseFiles(folder: string): Promise<void> {
    const label = folder.split("/").pop() || folder;
    let files = 0, folders = 0, stashes = 0;
    try {
      // Shared "sweep all loose content" primitive (files + folders + .stash) —
      // the same one rebootstrap uses, so behavior stays in sync. 0.84.7/0.84.8.
      ({ files, folders, stashes } = await this.importService.importLooseInto(folder));
    } catch (e) {
      this.notifications.show({
        message: `Stashpad: import failed in \`${label}\`\nError: ${(e as Error).message}`,
        kind: "error", category: "import", folder,
      });
      console.error("[Stashpad] runImportLooseFiles failed", folder, e);
      return;
    }
    const total = files + folders + stashes;
    // Refresh the active view if it's looking at this folder. New note files
    // also fire vault create → the view's metadata hook repaints, but an
    // explicit rebuild makes the result immediate on slow drives.
    const view = this.lastActiveStashpadLeaf?.view as any;
    if (total > 0 && view?.noteFolder === folder && view?.tree) {
      view.tree.rebuild(folder);
      view.render?.();
    }
    let message: string;
    if (total === 0) {
      message = `Nothing to import in \`${label}\` — everything here is already a Stashpad note.`;
    } else {
      const parts: string[] = [];
      if (files) parts.push(`${files} loose file${files === 1 ? "" : "s"}`);
      if (folders) parts.push(`${folders} folder${folders === 1 ? "" : "s"} (as nested notes)`);
      if (stashes) parts.push(`${stashes} .stash bundle${stashes === 1 ? "" : "s"}`);
      message = `Imported ${parts.join(" + ")} in \`${label}\`.`;
    }
    this.notifications.show({
      message,
      kind: total > 0 ? "success" : "info",
      category: "import",
      folder,
    });
  }

  /** Refresh the active view if it's looking at `folder` (so per-step repairs
   *  show immediately, like the loose-import command does). */
  private refreshViewIfShowing(folder: string): void {
    const view = this.lastActiveStashpadLeaf?.view as any;
    if (view?.noteFolder === folder && view?.tree) { view.tree.rebuild(folder); view.render?.(); }
  }

  /** 0.85.2: re-run just the filename/slug pass on one folder — the same
   *  `rebootstrapFolderSlugs` rebootstrap uses, without the full-vault sweep. */
  async runFolderSlugPass(folder: string): Promise<void> {
    const label = folder.split("/").pop() || folder;
    // 0.580.0: never alongside the add/remove-dates sweep (both rename files).
    if (this.datePrefixRenameRunning) {
      this.notifications.show({ message: "Stashpad: file names are being updated. Run the title pass again when that finishes.", kind: "info", category: "system", folder });
      return;
    }
    let n = 0;
    try { n = await this.rebootstrapFolderSlugs(folder); }
    catch (e) {
      this.notifications.show({ message: `Stashpad: slug pass failed in \`${label}\`\n${(e as Error).message}`, kind: "error", category: "system", folder });
      console.error("[Stashpad] runFolderSlugPass failed", folder, e);
      return;
    }
    this.refreshViewIfShowing(folder);
    this.notifications.show({
      message: n > 0
        ? `Renamed ${n} stale filename${n === 1 ? "" : "s"} in \`${label}\`.`
        : `No stale filenames in \`${label}\` — all slugs match their notes.`,
      kind: n > 0 ? "success" : "info", category: "system", folder,
    });
  }

  /** 0.85.2: re-run just the frontmatter backfill (redundant `parentLink` /
   *  `children` recovery links) on one folder — the same
   *  `rebootstrapFolderFrontmatter` rebootstrap uses. */
  async runFolderFrontmatterBackfill(folder: string): Promise<void> {
    const label = folder.split("/").pop() || folder;
    let written = 0, checked = 0;
    try {
      const s = await rebootstrapFolderFrontmatter(this.app, folder);
      written = s.written; checked = s.checked;
      // 0.527.0: same record as the full Rebootstrap when ids were quoted.
      if (s.quoted > 0 || s.unsafeIds > 0) {
        void this.newLog().append({ type: "id_maintenance", id: "", payload: { what: "quote-numeric-ids", trigger: "folder-backfill", quoted: s.quoted, unsafe: s.unsafeIds, folders: 1 } });
      }
    }
    catch (e) {
      this.notifications.show({ message: `Stashpad: frontmatter backfill failed in \`${label}\`\n${(e as Error).message}`, kind: "error", category: "system", folder });
      console.error("[Stashpad] runFolderFrontmatterBackfill failed", folder, e);
      return;
    }
    this.notifications.show({
      message: written > 0
        ? `Backfilled recovery links on ${written} note${written === 1 ? "" : "s"} in \`${label}\` (${checked} checked).`
        : `Recovery links already up to date in \`${label}\` (${checked} checked).`,
      kind: written > 0 ? "success" : "info", category: "system", folder,
    });
  }

  private autoSweepInProgress = false;
  /** 0.84.11: retroactive auto-import. Periodically (and once at startup) sweep
   *  EVERY Stashpad folder for non-imported loose content — the "watcher
   *  occasionally going through every folder" users expect. Catches items added
   *  while Obsidian was closed, and external Finder copies that never fired a
   *  vault event (the live watchers only react to events). Gated on autoImport
   *  + armed (so it doesn't fight the startup create-storm). Reuses the shared
   *  importLooseInto (files + folders + .stash). 0.84.12 (option C): encrypted
   *  .stash bundles are NOT decrypted inline — a background sweep never pops a
   *  blocking password modal. They're parked and surfaced via a single
   *  non-blocking "N waiting" toast with Import-now / snooze actions. */
  async runAutoImportSweep(): Promise<void> {
    if (!this.settings.autoImport) return;
    if (!this.importService.isArmed()) return;
    if (this.autoSweepInProgress) return; // a slow network-drive sweep may outlast the 5-min tick
    this.autoSweepInProgress = true;
    let files = 0, folders = 0, stashes = 0;
    try {
      for (const folder of this.discoverStashpadFolders()) {
        try {
          const r = await this.importService.importLooseInto(folder, { auto: true });
          files += r.files; folders += r.folders; stashes += r.stashes;
        } catch (e) { console.warn("[Stashpad] auto-import sweep failed", folder, e); }
      }
    } finally {
      this.autoSweepInProgress = false;
    }
    const total = files + folders + stashes;
    if (total > 0) {
      const view = this.lastActiveStashpadLeaf?.view as any;
      if (view?.tree && view?.noteFolder) { view.tree.rebuild(view.noteFolder); view.render?.(); }
      const parts: string[] = [];
      if (files) parts.push(`${files} file${files === 1 ? "" : "s"}`);
      if (folders) parts.push(`${folders} folder${folders === 1 ? "" : "s"}`);
      if (stashes) parts.push(`${stashes} .stash bundle${stashes === 1 ? "" : "s"}`);
      this.notifications.show({
        message: `Auto-imported ${parts.join(" + ")} (background sweep).`,
        kind: "success",
        category: "import",
      });
    }
    this.notifyPendingEncrypted();
  }

  /** Surface the encrypted .stash bundles parked by the sweep OR the live
   *  drop-watcher (0.84.16) as a single non-blocking, snoozeable toast —
   *  notification-first, never an inline modal. "Import now" opens the password
   *  prompt; the prompt itself also offers "Remind me later". Snoozed for an
   *  hour each time it shows so it doesn't re-nag (a brand-new arrival resets
   *  the snooze via parkEncrypted so it surfaces immediately). */
  private notifyPendingEncrypted(): void {
    const pending = this.importService.pendingEncryptedPaths();
    if (pending.length === 0) return;
    if (!this.importService.shouldNotifyEncrypted()) return;
    this.importService.snoozeEncryptedNotify(60 * 60 * 1000); // default: don't re-nag for 1h
    const n = pending.length;
    this.notifications.show({
      message: `${n} encrypted .stash bundle${n === 1 ? "" : "s"} waiting to import. Import ${n === 1 ? "it" : "them"} with the password?`,
      kind: "info",
      category: "import",
      duration: 0,
      actions: [
        { label: "Import now", onClick: () => void this.importPendingEncryptedNow() },
        { label: "Remind me later", onClick: () => this.importService.snoozeEncryptedNotify(60 * 60 * 1000) },
        { label: "Not now (until next launch)", onClick: () => this.importService.snoozeEncryptedNotify(Infinity) },
      ],
    });
  }

  private async importPendingEncryptedNow(): Promise<void> {
    const { imported, rescheduled } = await this.importService.importPendingEncrypted();
    if (imported > 0) {
      const view = this.lastActiveStashpadLeaf?.view as any;
      if (view?.tree && view?.noteFolder) { view.tree.rebuild(view.noteFolder); view.render?.(); }
      this.notifications.show({
        message: `Imported ${imported} encrypted .stash bundle${imported === 1 ? "" : "s"}.`,
        kind: "success",
        category: "import",
      });
    }
    // If the user picked "Remind me later" mid-prompt, the snooze is already
    // set; nothing else to do — the reminder resurfaces on the next sweep.
    void rescheduled;
  }

  /** 0.77.7: ensure the LOCAL user's author page exists in `folder`,
   *  creating it from settings if missing. Targeted counterpart to
   *  restoreMissingAuthorStubs — seeds only YOUR page (not every known
   *  author), so links/quick-switcher resolve in every folder without the
   *  N×M clutter of propagating coworker pages into folders they've never
   *  touched. No-op if your name isn't set or a stub for your id already
   *  exists in that folder (under any name). */
  async seedLocalAuthorStub(folder: string): Promise<boolean> {
    if (this.secureFolderOf(folder)) return false;   // 0.618.0: stubs are plain notes
    const id = (this.settings.authorId ?? "").trim();
    const name = (this.settings.authorName ?? "").trim();
    if (!id || !name) return false;
    const dir = `${folder.replace(/\/+$/, "")}/_authors`;
    const exists = this.app.vault.getMarkdownFiles().some(
      (f) => f.path.startsWith(dir + "/") && this.parseAuthorFilePath(f.path)?.id === id,
    );
    if (exists) return false;
    const safe = this.authorNameToSafe(name);
    const path = `${dir}/${safe}-${id}.md`;
    try {
      await this.ensureFolderPath(dir);
      if (await this.app.vault.adapter.exists(path)) return false;
      await this.app.vault.create(path, this.buildAuthorStub(
        { id, name, role: this.settings.authorRole, department: this.settings.authorDepartment },
        new Date().toISOString(),
      ));
      this.authorRegistry.record({ id, name, role: this.settings.authorRole, department: this.settings.authorDepartment });
      return true;
    } catch (e) {
      console.warn("[Stashpad] seedLocalAuthorStub failed", path, e);
      return false;
    }
  }

  /** Seed the local user's author page into every discovered Stashpad
   *  folder that lacks it. Run once at startup so existing folders get
   *  backfilled; new folders are handled at creation time. */
  async seedLocalAuthorStubsEverywhere(): Promise<number> {
    const name = (this.settings.authorName ?? "").trim();
    if (!name) return 0;
    let created = 0;
    for (const folder of this.discoverStashpadFolders()) {
      if (await this.seedLocalAuthorStub(folder)) created++;
    }
    return created;
  }

  /** mkdir a vault dir path, intermediates included. Tolerates races and
   *  the "already exists" error Obsidian sometimes throws. */
  private async ensureFolderPath(dir: string): Promise<void> {
    const adapter = this.app.vault.adapter;
    const parts = dir.split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      try { if (!(await adapter.exists(cur))) await adapter.mkdir(cur); }
      catch (e) { if (!/already exists/i.test((e as Error).message)) throw e; }
    }
  }

  async loadSettings(): Promise<void> {
    // 0.189.0: merges data.json + history.json into the historic settings shape and
    // performs the one-time split migration (backing data.json up first). Callers
    // downstream see exactly the object they always did.
    const data = (await this.store.loadAll()) ?? {};
    // 0.492.0: the collision guard's baseline must be WHAT DISK SAID, captured
    // before the migrations below rewrite `data`. Snapshotting it after them (from
    // the merged settings, as the load-time call used to) made every load-time
    // migration look like somebody else's edit: our value equalled the baseline, so
    // `guardedSave` read it as "we didn't change this key, the disk did" and adopted
    // the stale disk value straight back — silently undoing the migration on the
    // first save of the session. That is how every item button disappeared: the
    // 0.475.0 seed put edit/focus/reply/react in memory, an install whose data.json
    // already carried an explicit `itemButtons: []` (the 0.320.0-era default) had
    // that `[]` adopted back on the next save, and `itemButtonsSeeded` — a key
    // ABSENT from disk, so the guard skipped it — stuck at true, blocking the
    // re-seed for good. One stringify pass at load only; saves keep their own cache.
    const diskAtLoad: Record<string, string> = {};
    for (const k of Object.keys(data)) {
      const s = JSON.stringify((data as Record<string, unknown>)[k]);
      if (s !== undefined) diskAtLoad[k] = s;
    }
    // 0.137.3: collision guard — remember the on-disk write generation we
    // loaded from, so a save can detect that another instance wrote since.
    this.lastSeenSettingsRev = typeof data?.settingsRev === "number" ? data.settingsRev : 0;
    // Migrate legacy `confirmMultiDelete` (split in 0.51.12 into two flags:
    // confirmBulkDelete + confirmAttachmentDelete). Preserve the user's
    // previous choice by seeding both new flags from the old value when
    // the new ones haven't been written yet.
    if (typeof data?.confirmMultiDelete === "boolean") {
      if (typeof data.confirmBulkDelete !== "boolean") data.confirmBulkDelete = data.confirmMultiDelete;
      if (typeof data.confirmAttachmentDelete !== "boolean") data.confirmAttachmentDelete = data.confirmMultiDelete;
      delete data.confirmMultiDelete;
    }
    // 0.71.4: migrate jdIndexDestFolder (0.71.0 name) → jdIndexStashpadFolder
    // (0.71.2 rename). Without this, users who configured the field
    // before the rename would silently lose their value and the
    // preview would land in no-dest territory.
    if (typeof (data)?.jdIndexDestFolder === "string"
        && typeof (data)?.jdIndexStashpadFolder !== "string") {
      (data).jdIndexStashpadFolder = (data).jdIndexDestFolder;
    }
    // 0.170.2: "E" was reassigned from "Open in Obsidian editor" (openEditor) to the
    // new in-app editor (edit). Move a STALE openEditor="E" (the old default) to its
    // new chord so E doesn't fire two commands. Idempotent — only touches an exact "E".
    // 0.270.2: `pinnedIgnoreFilters` (0.270.1, boolean) became the three-way
    // `pinnedFilterMode`. Preserve a user's choice: true -> "all", false -> "none".
    if (typeof (data)?.pinnedIgnoreFilters === "boolean" && typeof (data)?.pinnedFilterMode !== "string") {
      (data).pinnedFilterMode = (data).pinnedIgnoreFilters ? "all" : "none";
      delete (data).pinnedIgnoreFilters;
    }
    // 0.278.0: the boolean `prefixTimestampsOnCopy` became the modifier gesture
    // `copyTimestampModifiers`. There is no "always on" equivalent under the new
    // model, so preserve the *capability* for someone who had timestamps on:
    // seed the Shift modifier (hold Shift while copying to still get timestamps).
    // A user who had it off maps to "" (off). Idempotent — only fires when the
    // new key is absent.
    // 0.320.0: fold legacy quickMenuCustom into quickMenuActions + commandIcons.
    if (Array.isArray((data)?.quickMenuCustom) && (data).quickMenuCustom.length) {
      const qa = Array.isArray((data).quickMenuActions) ? (data).quickMenuActions.slice() : [];
      const ci = (data).commandIcons && typeof (data).commandIcons === "object" ? { ...(data).commandIcons } : {};
      for (const c of (data).quickMenuCustom) {
        if (!c || typeof c.commandId !== "string") continue;
        const key = `cmd:${c.commandId}`;
        if (!qa.includes(key)) qa.push(key);
        if (typeof c.icon === "string") ci[key] = c.icon;
      }
      (data).quickMenuActions = qa;
      (data).commandIcons = ci;
      (data).quickMenuCustom = [];
    }
    if (typeof (data)?.prefixTimestampsOnCopy === "boolean" && typeof (data)?.copyTimestampModifiers !== "string") {
      (data).copyTimestampModifiers = (data).prefixTimestampsOnCopy ? "shift" : "";
      delete (data).prefixTimestampsOnCopy;
    }
    // 0.343.0: one-time flip of alwaysStampCrossVault false→true for existing
    // installs — the cross-vault COPY path now stages a fast plain folder instead
    // of zipping into the clipboard, so preparing every copy is cheap. Guarded by
    // a persisted flag so a user who later turns it back off isn't re-flipped.
    if (data && data.crossVaultAlwaysStampDefaultedOn !== true) {
      if (data.alwaysStampCrossVault === false) data.alwaysStampCrossVault = true;
      data.crossVaultAlwaysStampDefaultedOn = true;
    }
    // 0.475.0: item-buttons parity migration. Pre-upgrade installs had `itemButtons`
    // as CUSTOM-only (edit/focus/reply/react were hardcoded on the row). Those
    // built-ins now live IN the list so they can be hidden/reordered — prepend them
    // ONCE (dedup against anything already present), then mark seeded so a user who
    // later removes a built-in isn't re-seeded on the next load.
    if (data && data.itemButtonsSeeded !== true) {
      const existing: string[] = Array.isArray(data.itemButtons)
        ? data.itemButtons.filter((x: unknown): x is string => typeof x === "string")
        : [];
      data.itemButtons = [...LEGACY_ROW_BUTTONS, ...existing.filter((id) => !LEGACY_ROW_BUTTONS.includes(id))];
      data.itemButtonsSeeded = true;
    }
    // 0.492.0: ONE-TIME repair of the "every row button vanished" state. An
    // already-seeded install whose `itemButtons` is empty or absent lost the list
    // rather than chose it: the 0.475.0 seed can't re-run (seeded === true) and the
    // settings section only listed ids that were IN the list, so the four built-ins
    // were invisible there too — no way to notice or undo it from the UI. Restore
    // the defaults once, guarded by its own flag so a user who deliberately clears
    // every button afterwards (now visible + reversible via the eye toggles in
    // Settings → Note actions & menus → Item buttons) is never re-seeded.
    if (data && data.itemButtonsRepairedV1 !== true) {
      if (!Array.isArray(data.itemButtons) || data.itemButtons.length === 0) {
        data.itemButtons = [...LEGACY_ROW_BUTTONS];
      }
      data.itemButtonsRepairedV1 = true;
    }
    if (data?.shortcuts && data.shortcuts.openEditor === "E") data.shortcuts.openEditor = "Mod+Shift+E";
    if (data?.bindings?.openEditor && data.bindings.openEditor.primary === "E") data.bindings.openEditor.primary = "Mod+Shift+E";
    // 0.586.0: synced draft deletion records ∪ this device's own copy.
    const tombsAtLoad = mergeTombstones(data?.deletedDrafts, this.loadLocalTombstones(), Date.now());
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...data,
      shortcuts: { ...DEFAULT_SETTINGS.shortcuts, ...(data?.shortcuts ?? {}) },
      mod: { ...DEFAULT_SETTINGS.mod, ...(data?.mod ?? {}) },
      bindings: mergeBindings(data?.bindings, data?.shortcuts, data?.mod),
      customPalette: Array.isArray(data?.customPalette)
        ? data.customPalette.filter((c: unknown) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c))
        : [],
      colorAliases: (data?.colorAliases && typeof data.colorAliases === "object")
        ? data.colorAliases
        : {},
      noteTemplates: (data?.noteTemplates && typeof data.noteTemplates === "object")
        ? data.noteTemplates
        : {},
      authorName: typeof data?.authorName === "string" ? data.authorName : "",
      authorId: typeof data?.authorId === "string" ? data.authorId : "",
      authorRole: typeof data?.authorRole === "string" ? data.authorRole : "",
      authorDepartment: typeof data?.authorDepartment === "string" ? data.authorDepartment : "",
      showAuthor: typeof data?.showAuthor === "boolean" ? data.showAuthor : true,
      showContributors: typeof data?.showContributors === "boolean" ? data.showContributors : true,
      // 0.597.2: fall back to the default (off since 0.592.0), not a hard `true`
      // that silently overrode it for new installs.
      showLastEdit: typeof data?.showLastEdit === "boolean" ? data.showLastEdit : DEFAULT_SETTINGS.showLastEdit,
      viewModes: (data?.viewModes && typeof data.viewModes === "object" && !Array.isArray(data.viewModes))
        ? data.viewModes
        : {},
      includeAttachmentsInEverything: (data?.includeAttachmentsInEverything && typeof data.includeAttachmentsInEverything === "object" && !Array.isArray(data.includeAttachmentsInEverything))
        ? data.includeAttachmentsInEverything
        : {},
      hideChildlessNotes: (data?.hideChildlessNotes && typeof data.hideChildlessNotes === "object" && !Array.isArray(data.hideChildlessNotes))
        ? data.hideChildlessNotes
        : {},
      hideCompletedNotes: (data?.hideCompletedNotes && typeof data.hideCompletedNotes === "object" && !Array.isArray(data.hideCompletedNotes))
        ? data.hideCompletedNotes
        : {},
      // 0.485.0: maintenance window. The top-level spread is SHALLOW, so stored
      // data would otherwise replace the whole sweeps object — a sweep id added in
      // a later version would then be `undefined` rather than defaulted. Rebuild it
      // from the catalog instead, keeping only explicit `true`s: an absent or
      // malformed entry means "run as always", which is the safe direction (a bad
      // data.json can never freeze key discovery).
      maintenanceWindowMode: (["always", "outside-hours", "idle-only", "manual"] as const)
        .includes(data?.maintenanceWindowMode) ? data.maintenanceWindowMode : "always",
      maintenanceWindowSweeps: Object.fromEntries(
        MAINTENANCE_SWEEPS
          .filter((m) => (data?.maintenanceWindowSweeps as Record<string, unknown> | undefined)?.[m.id] === true)
          .map((m) => [m.id, true]),
      ) as Partial<Record<MaintenanceSweepId, boolean>>,
      // Length-7 boolean array, like obscureScheduleWeekdays. A short/garbled array
      // would make `wd[day]` undefined, which isWithinWorkingHours reads as a
      // WORKING day — correct but confusing, so normalise the shape here.
      maintenanceWorkWeekdays: (() => {
        const src = data?.maintenanceWorkWeekdays;
        const def = DEFAULT_SETTINGS.maintenanceWorkWeekdays;
        if (!Array.isArray(src)) return def.slice();
        return def.map((d, i) => (typeof src[i] === "boolean" ? src[i] : d));
      })(),
      maintenanceWindowTimezoneHistory: Array.isArray(data?.maintenanceWindowTimezoneHistory)
        ? data.maintenanceWindowTimezoneHistory.filter((z: unknown): z is string => typeof z === "string" && !!z).slice(0, 6)
        : [],
      maintenanceIdleMinutes: (typeof data?.maintenanceIdleMinutes === "number" && Number.isFinite(data.maintenanceIdleMinutes))
        ? Math.max(0, Math.min(240, Math.trunc(data.maintenanceIdleMinutes)))
        : DEFAULT_SETTINGS.maintenanceIdleMinutes,
      mutedNotificationCategories: Array.isArray(data?.mutedNotificationCategories)
        ? data.mutedNotificationCategories.filter((x: unknown): x is string => typeof x === "string")
        : [],
      notificationHistoryLimit: (typeof data?.notificationHistoryLimit === "number" && Number.isFinite(data.notificationHistoryLimit))
        ? data.notificationHistoryLimit
        : 5000,
      notifiedDueKeys: Array.isArray(data?.notifiedDueKeys)
        ? data.notifiedDueKeys.filter((x: unknown): x is string => typeof x === "string").slice(-2000)
        : [],
      // 0.319.0: legacy per-folder strings migrate into composerDrafts (id-keyed)
      // and the legacy map is cleared so it can't re-migrate a since-edited draft.
      drafts: {},
      // 0.586.0: drafts a deletion record covers (synced, or this device's own
      // copy) stay deleted.
      // A draft with no time ranks oldest (0), as in the sync merges, so it
      // can't outrank a deletion record by being stamped "now" at every load.
      composerDrafts: applyTombstones(
        normalizeComposerDrafts(data?.composerDrafts, normalizeDrafts(data?.drafts), 0),
        tombsAtLoad,
      ),
      deletedDrafts: tombsAtLoad,
      // 0.545.0: collapsed-preview lines + measure/count mode, per platform.
      previewClamp: (() => {
        const d = DEFAULT_SETTINGS.previewClamp; const r = data?.previewClamp ?? {};
        const int = (x: unknown, def: number, min: number, max: number): number =>
          typeof x === "number" && Number.isFinite(x) ? Math.max(min, Math.min(max, Math.round(x))) : def;
        const plat = (x: any, def: { lines: number; countLines: number; countChars: number }) => ({
          lines: int(x?.lines, def.lines, 1, 50),
          countLines: int(x?.countLines, def.countLines, 1, 1000),
          countChars: int(x?.countChars, def.countChars, 1, 1_000_000),
        });
        const mode = r.mode === "count" || r.mode === "measure" ? r.mode as "count" | "measure" : "classic" as const;
        return { mode, desktop: plat(r.desktop, d.desktop), mobile: plat(r.mobile, d.mobile) };
      })(),
      editRouting: (() => {
        const d = DEFAULT_SETTINGS.editRouting; const r = data?.editRouting ?? {};
        const tri = (x: any, def: { composer: number; modal: number; tab: number }) => ({
          composer: typeof x?.composer === "number" ? x.composer : def.composer,
          modal: typeof x?.modal === "number" ? x.modal : def.modal,
          tab: typeof x?.tab === "number" ? x.tab : def.tab,
        });
        return { toComposer: r.toComposer === true, desktop: tri(r.desktop, d.desktop), mobile: tri(r.mobile, d.mobile) };
      })(),
      // 0.320.0: note-action customization keys — validate shape so bad disk data
      // can't crash a render.
      commandIcons: (data?.commandIcons && typeof data.commandIcons === "object" && !Array.isArray(data.commandIcons))
        ? Object.fromEntries(Object.entries(data.commandIcons).filter(([, v]) => typeof v === "string")) as Record<string, string>
        : {},
      // 0.492.0: a MISSING key falls back to the DEFAULTS, not to `[]`. An empty
      // list legitimately means "no row buttons", but *absent* means "never
      // written / lost" — and `[]` here silently overrode DEFAULT_SETTINGS, so any
      // path that dropped the key (the config-folder strip in settings-store, a
      // hand-edited data.json, an older build that round-tripped the file) wiped
      // every row button for good: `itemButtonsSeeded` stays true, so the 0.475.0
      // seed below could never repair it.
      // 0.581.5 (blind review): the legacy 4 only when the row-only upgrade below
      // will actually run (it then appends Make child / Preview / Star). If it
      // won't — already upgraded, or the config folder is missing this launch —
      // a missing list falls back to the full current default, as it did before.
      itemButtons: Array.isArray(data?.itemButtons)
        ? data.itemButtons.filter((x: unknown): x is string => typeof x === "string")
        : (data?.rowOnlyButtonsSeededV1 !== true && !this.store.configFolderUnavailableAtLoad ? [...LEGACY_ROW_BUTTONS] : [...DEFAULT_ROW_BUTTONS]),
      // 0.579.0: absent stays UNSET (undefined) — rowButtonsFor() derives the
      // mobile row from the desktop list until the user edits this one. No seeded
      // flag and no stored derived copy: either goes stale when the desktop list
      // arrives later (config folder syncing in, another device's edit).
      itemButtonsMobile: Array.isArray(data?.itemButtonsMobile)
        ? data.itemButtonsMobile.filter((x: unknown): x is string => typeof x === "string")
        : undefined,
      contextMenuOrder: Array.isArray(data?.contextMenuOrder) ? data.contextMenuOrder.filter((x: unknown): x is string => typeof x === "string") : [],
      customCommandIds: Array.isArray(data?.customCommandIds) ? data.customCommandIds.filter((x: unknown): x is string => typeof x === "string") : [],
      savedSearches: Array.isArray(data?.savedSearches) ? data.savedSearches.filter((x: any) => x && typeof x.query === "string").map((x: any) => ({ name: typeof x.name === "string" && x.name ? x.name : x.query, query: x.query })) : [],
      savedViews: Array.isArray(data?.savedViews) ? data.savedViews.filter((x: any) => x && typeof x.name === "string" && x.state && typeof x.state === "object").map((x: any) => ({ name: x.name, state: x.state })) : [],
      snippets: Array.isArray(data?.snippets) ? data.snippets.map((x: any) => normalizeSnippet(x)).filter((x: any): x is import("./snippets").Snippet => !!x) : [],
      contextSubmenus: (data?.contextSubmenus && typeof data.contextSubmenus === "object" && !Array.isArray(data.contextSubmenus))
        ? Object.fromEntries(Object.entries(data.contextSubmenus).filter(([, v]: [string, any]) => v && typeof v.name === "string").map(([k, v]: [string, any]) => [k, { name: String(v.name), icon: typeof v.icon === "string" ? v.icon : "folder", items: Array.isArray(v.items) ? v.items.filter((x: unknown): x is string => typeof x === "string") : [] }])) as Record<string, { name: string; icon: string; items: string[] }>
        : {},
      // 0.320.0: legacy quickMenuCustom entries fold into quickMenuActions as
      // `cmd:<id>` (with their icon into commandIcons) — one ordered list now.
      quickMenuCustom: [],
      lastSubmitted: data?.lastSubmitted && typeof data.lastSubmitted === "object" ? data.lastSubmitted : {},
      // Migrate: when slugStopWords has never been set on this install
      // (undefined on disk), seed it with the default list so the
      // settings textbox shows actual content. Once the user edits — even
      // to clear it — the saved list is treated as authoritative.
      slugStopWords: Array.isArray(data?.slugStopWords)
        ? data.slugStopWords
        : [...DEFAULT_STOPWORDS],
      migratedToggleTaskG: data?.migratedToggleTaskG === true,
      contextMenusSeededV1: data?.contextMenusSeededV1 === true,
      contextMenuOrderRefreshedV2: data?.contextMenuOrderRefreshedV2 === true,
      contextMoveInListFirstV1: data?.contextMoveInListFirstV1 === true,
      contextAttributeBotAdvancedV1: data?.contextAttributeBotAdvancedV1 === true,
      contextMenuHidden: Array.isArray(data?.contextMenuHidden)
        ? data.contextMenuHidden.filter((x: unknown): x is string => typeof x === "string")
        : [],
      zapMenuOrder: Array.isArray(data?.zapMenuOrder)
        ? data.zapMenuOrder.filter((x: unknown): x is string => typeof x === "string")
        : [],
      zapSubmenus: (data?.zapSubmenus && typeof data.zapSubmenus === "object" && !Array.isArray(data.zapSubmenus))
        ? Object.fromEntries(Object.entries(data.zapSubmenus).filter(([, v]: [string, any]) => v && typeof v.name === "string").map(([k, v]: [string, any]) => [k, { name: String(v.name), icon: typeof v.icon === "string" ? v.icon : "folder", items: Array.isArray(v.items) ? v.items.filter((x: unknown): x is string => typeof x === "string") : [] }])) as Record<string, { name: string; icon: string; items: string[] }>
        : {},
      // 0.621.0: per-item device choices for the ⚡ / ⭐ menus, and the device-
      // limited actions forced back on.
      zapMenuPlatforms: cleanMenuPlatforms(data?.zapMenuPlatforms),
      quickMenuPlatforms: cleanMenuPlatforms(data?.quickMenuPlatforms),
      forceDeviceActions: Array.isArray(data?.forceDeviceActions)
        ? data.forceDeviceActions.filter((x: unknown): x is string => typeof x === "string")
        : [],
      dueQuickAdjusts: Array.isArray(data?.dueQuickAdjusts)
        ? data.dueQuickAdjusts.filter((x: unknown): x is string => typeof x === "string")
        : ["5m", "15m", "30m", "1h", "1d", "1w"],
      dueTimePresets: Array.isArray(data?.dueTimePresets)
        ? data.dueTimePresets.filter((x: unknown): x is string => typeof x === "string")
        : [...DEFAULT_TIME_PRESETS],
    };
    setSettings(this.settings);
    // 0.137.3: collision guard — baseline what the protected keys looked like
    // at load, so a later save can tell "we changed it" from "someone else did".
    // 0.492.0: hand the baseline the DISK value for exactly the keys the migrations
    // above rewrote — computed by diffing the bag against its pre-migration
    // snapshot, so a future migration is covered without having to remember to
    // register itself here. Deliberately NOT every key on disk: the merge that built
    // `this.settings` also NORMALIZES values (bindings gain defaults, `drafts` is
    // cleared, invalid savedSearches are dropped), and baselining those against disk
    // would make us look like the editor of keys we only re-derived — flipping the
    // "another machine changed it while we were loaded, take theirs" rule that
    // 0.211.1 exists for. A migration is a genuine local edit; a normalization isn't.
    const migratedAtLoad: Record<string, string> = {};
    for (const k of Object.keys(diskAtLoad)) {
      const now = JSON.stringify((data as Record<string, unknown>)[k]);
      if (now !== diskAtLoad[k]) migratedAtLoad[k] = diskAtLoad[k];
    }
    this.snapshotSettingsBaseline(undefined, migratedAtLoad);
    // 0.607.0: what we just loaded is the stamp base (nothing edited yet), then
    // merge in this device's own copy of the icons: if another device's stale
    // file replaced ours while we were closed, the icons set here come back and
    // the repaired file is written now.
    this.iconStampBase = cleanIcons(this.settings.folderIcons);
    const iconsAtLoad = this.reconcileFolderIcons(this.loadLocalIconState(Date.now()));
    if (iconsAtLoad.changed) void this.persistSettingsQuiet("folder-icons-load");
    // 0.619.0: the same for the secure-folder markers (secure-marker-merge.ts):
    // what we loaded is the stamp base, then this device's own copy is merged
    // in, so a marker a stale file dropped while we were closed comes back.
    // The baseline stays what the file said, so the write-back counts as OUR
    // edit of folderEncPrefs and the save below writes it (re-baselining to the
    // result would make that save adopt the file's map and tell the person
    // another device changed their settings).
    this.secureMarkerBase = markerMapOf(this.settings.folderEncPrefs);
    {
      const r = this.applySecureMarkers(this.mergeSecureMarkers(this.loadLocalSecureMarkerCopy()));
      if (r.changed) void this.persistSettingsQuiet("secure-markers-load");
    }
    // 0.586.0: if the file we just loaded lags behind this device's deletion
    // records (another device's stale copy replaced it while we were closed),
    // write the repaired state back now instead of waiting for some later save.
    this.saveLocalTombstones(tombsAtLoad);
    if (diskNeedsDraftRewrite(data?.deletedDrafts, data?.composerDrafts, tombsAtLoad, undefined, Date.now())) {
      void this.persistSettingsQuiet("draft-tombstones-load");
    }
    // 0.124.1: one-time migration of the "Toggle task" default H → G. Installs
    // persist the FULL bindings map, so changing the default alone never reaches
    // existing users. Flip a still-default `H` to `G` once, then mark it done so
    // a later deliberate rebind to H sticks.
    if (!this.settings.migratedToggleTaskG) {
      if (this.settings.bindings.toggleTask?.primary === "H") {
        this.settings.bindings.toggleTask.primary = "G";
      }
      this.settings.migratedToggleTaskG = true;
      await this.saveSettings();
    }
    // 0.396.0: one-time clear of previewHome's old Mod+Shift+Space default — it
    // collided with macOS / 1Password system shortcuts. Only clear a STILL-default
    // binding so a deliberate rebind survives; then mark done so re-binding sticks.
    if (!this.settings.migratedPreviewHomeChord) {
      const ph = this.settings.bindings.previewHome;
      if (ph && ph.primary === "Mod+Shift+Space" && !ph.secondary) ph.primary = "";
      this.settings.migratedPreviewHomeChord = true;
      await this.saveSettings();
    }
    // 0.402.0: upgrade a still-default previewHome to Alt+Shift+Space — covers
    // both installs that never had a default and those the 0.396.0 clear left
    // empty. A deliberately-set chord (anything else, or a secondary) survives.
    if (!this.settings.migratedPreviewHomeChord2) {
      const ph = this.settings.bindings.previewHome;
      if (ph && (ph.primary === "" || ph.primary === "Mod+Shift+Space") && !ph.secondary) ph.primary = "Alt+Shift+Space";
      this.settings.migratedPreviewHomeChord2 = true;
      await this.saveSettings();
    }
    // 0.363.0: one-time seed of the four built-in reorg submenus (Move, Pin,
    // Advanced, React / Reply). They used to be hand-built menu cases; they're now
    // ordinary contextSubmenus entries referenced from CONTEXT_DEFAULT_ORDER as
    // `submenu:<key>`, so `submenu:move` etc. must resolve. MERGE only the missing
    // keys — never clobber a submenu the user already keyed the same (e.g. a
    // hand-made "move") — then mark seeded so a later delete of one sticks. A fresh
    // install hits this too (default flag false) and gets all four; existing installs
    // keep any custom contextMenuOrder, and a user still on the default (empty) order
    // picks up the new order that references these seeded submenus.
    // 0.363.0: ensure every DEFAULT_CONTEXT_SUBMENUS key EXISTS (add only missing
    // ones — never clobber a user's own submenu under the same key). Unconditional
    // (not gated on the seed flag) so a NEW baked-in submenu added in a later version
    // (e.g. "appearance") reaches users who were already seeded. A user who deletes a
    // baked-in default gets it back next launch — acceptable for a "baked-in" set;
    // they can empty its items or drop it from their custom order instead.
    {
      const subs = { ...(this.settings.contextSubmenus ?? {}) };
      let changed = false;
      for (const [k, v] of Object.entries(DEFAULT_CONTEXT_SUBMENUS)) {
        const cur = subs[k];
        if (!cur) {
          subs[k] = { name: v.name, icon: v.icon, items: [...v.items] };
          changed = true;
        } else if (cur.name === v.name) {
          // 0.366.0 (menu parity): a baked-in submenu the user hasn't repurposed
          // (its name is still the default) must contain the current default's
          // items. The old seed only added MISSING KEYS, so a device that seeded
          // an earlier version — or before a default gained an item — kept a stale
          // set and diverged from another device (the "mobile menu isn't the same
          // as desktop" + "grew after visiting settings" reports). Top up only the
          // MISSING defaults, appended after the user's own items; existing items
          // and their order are untouched. Idempotent once every device converges,
          // so it stops writing after the first launch that fills the gap.
          const missing = v.items.filter((it) => !cur.items.includes(it));
          if (missing.length) { subs[k] = { ...cur, items: [...cur.items, ...missing] }; changed = true; }
        }
      }
      if (changed || !this.settings.contextMenusSeededV1) {
        this.settings.contextSubmenus = subs;
        this.settings.contextMenusSeededV1 = true;
        await this.saveSettings();
      }
    }
    // 0.372.0: seat the new "Move in list" leaf at the FRONT of the "Move"
    // submenu for existing users. The top-up above only appends missing defaults,
    // so on its own the item lands last; the user asked for it first. One-time,
    // and only for a submenu the user hasn't renamed (name still "Move") — a
    // repurposed submenu is left untouched.
    if (!this.settings.contextMoveInListFirstV1) {
      const subs = { ...(this.settings.contextSubmenus ?? {}) };
      const mv = subs.move;
      if (mv && mv.name === DEFAULT_CONTEXT_SUBMENUS.move.name && mv.items[0] !== "moveInList") {
        subs.move = { ...mv, items: ["moveInList", ...mv.items.filter((it) => it !== "moveInList")] };
        this.settings.contextSubmenus = subs;
      }
      this.settings.contextMoveInListFirstV1 = true;
      await this.saveSettings();
    }
    // 0.575.2 (user): "Attribute to AI…" lives in the Advanced submenu now. The
    // top-up above already appended it to an unrenamed Advanced; here, once, drop
    // its old top-level entry from a saved custom order — but only when Advanced
    // really holds it, so the item never disappears from the menu altogether.
    // 0.575.3 (blind review): "really holds it" also means Advanced is REACHABLE
    // from this order — listed in it and not hidden — or the item would vanish.
    if (!this.settings.contextAttributeBotAdvancedV1) {
      const adv = this.settings.contextSubmenus?.advanced;
      const order = this.settings.contextMenuOrder ?? [];
      const advReachable = order.includes("submenu:advanced") && !(this.settings.contextMenuHidden ?? []).includes("submenu:advanced");
      if (adv?.items.includes("attributeBot") && advReachable && order.includes("attributeBot")) {
        this.settings.contextMenuOrder = order.filter((id) => id !== "attributeBot");
      }
      this.settings.contextAttributeBotAdvancedV1 = true;
      await this.saveSettings();
    }
    // 0.366.1: refresh a STALE contextMenuOrder. A snapshot saved before the
    // 0.360/0.363 submenu reorg lists items like `obscure`/`setColor` at the top
    // level and references NONE of the current default's submenus — so the whole
    // menu renders without React/Reply, Move, Pin, Appearance or Advanced, no
    // matter how the submenus themselves are seeded (the reported "mobile menu is
    // missing everything, and I never customized it"). Clear such an order ONCE so
    // the live default is used again; the flag then lets a user who deliberately
    // builds a submenu-less menu keep it. A custom order that still references any
    // current submenu is treated as intentional and left alone.
    if (!this.settings.contextMenuOrderRefreshedV2) {
      const order = this.settings.contextMenuOrder ?? [];
      const defaultSubmenus = CONTEXT_DEFAULT_ORDER.filter((id) => id.startsWith("submenu:"));
      const referencesASubmenu = order.some((id) => defaultSubmenus.includes(id));
      if (order.length && !referencesASubmenu) {
        this.settings.contextMenuOrder = [];
        console.debug("[Stashpad] refreshed a pre-reorg context-menu order to the current default.");
      }
      this.settings.contextMenuOrderRefreshedV2 = true;
      await this.saveSettings();
    }
    // 0.579.2: a CUSTOM ⋮ order never received built-ins added after it was saved
    // (e.g. "Appearance & privacy ▸", "Skip to next occurrence"): they showed in
    // neither the menu nor its settings editor, and only "Reset menu" got them
    // back. Built-ins can only be hidden there, never removed, so a missing one
    // is never the user's choice — put it back where the default has it (a
    // hidden one stays hidden). Every load, idempotent; a no-op once converged.
    {
      const order = this.settings.contextMenuOrder ?? [];
      const missing = missingContextBuiltins(order, this.settings.contextSubmenus ?? {}, defaultContextOrder(this.settings));
      if (missing.length) {
        this.settings.contextMenuOrder = insertMissingDefaults(order, defaultContextOrder(this.settings), missing);
        console.debug(`[Stashpad] restored ⋮-menu built-ins missing from a custom order: ${missing.join(", ")}`);
        await this.saveSettings();
      }
    }
    // 0.581.2 (user): Make child / Preview / the Star menu became item-button list
    // entries (they were fixed slots around the list). Append them ONCE to saved
    // lists, where they used to show — Preview only if the retired "Note preview
    // button" toggle was on. An unset mobile list is derived and needs nothing.
    // Skipped while the config folder is missing (the lists show the full
    // defaults then). 0.581.5: the flag lives with the lists (menus.json when the
    // config folder is on), so another device sees they were already upgraded.
    if (!this.settings.rowOnlyButtonsSeededV1 && !this.store.configFolderUnavailableAtLoad) {
      const previewOn = this.settings.showNotePreviewButton !== false;
      this.settings.itemButtons = seedRowOnlyButtons(this.settings.itemButtons ?? [], false, previewOn);
      if (this.settings.itemButtonsMobile) this.settings.itemButtonsMobile = seedRowOnlyButtons(this.settings.itemButtonsMobile, true, previewOn);
      this.settings.rowOnlyButtonsSeededV1 = true;
      await this.saveSettings();
    }
    // 0.579.2: the ⚡ menu lets users REMOVE built-ins, so new defaults (e.g. 0.577's
    // "Add to / remove from Today" in Organize) are brought into a customized ⚡
    // menu ONCE each, tracked by `zapDefaultsSeen` (see reconcileZapDefaults).
    // 0.579.5: skipped while the config folder is enabled but missing — the ⚡
    // keys are showing defaults, and recording "seen" against those would stop
    // a new default from ever reaching the real (custom) menu once it syncs in.
    if (!this.store.configFolderUnavailableAtLoad) {
      const r = reconcileZapDefaults(this.settings);
      if (r.changed) {
        this.settings.zapMenuOrder = r.order;
        this.settings.zapSubmenus = r.submenus;
        this.settings.zapDefaultsSeen = r.seen;
        await this.saveSettings();
      }
    }
    // Sync the notification service's mute set from settings. Safe to
    // call before any toasts fire — the service no-ops on empty mute
    // sets. Cast through string[] → NotificationCategory[] since the
    // on-disk list is opaque (forward-compatible with new categories).
    this.notifications.loadMutedFromList(this.settings.mutedNotificationCategories as any);
    // Apply the user's history-cap setting (default 5000; <=0 means
    // unlimited). Setting this BEFORE the loadHistory call below
    // ensures the restored history is trimmed to the right size.
    this.notifications.setHistoryLimit(this.settings.notificationHistoryLimit);
    // Stamp the local user's authorId so multiplayer filters in the
    // history modal can pivot on "who acted here" without every
    // notification site having to remember.
    this.notifications.setDefaultAuthorId(this.settings.authorId);
    // Restore persisted notification history from disk + wire a
    // debounced save on every push so it survives reloads.
    void this.attachNotificationPersistence();
  }

  /** Notification-history persistence — load on plugin onload, save
   *  on every history mutation (debounced 1s to coalesce bursts).
   *  Storage lives at <pluginDir>/notifications.json as a single
   *  JSON dump of NotificationRecord[]. Idempotent: subsequent calls
   *  early-return after the first wire-up. */
  private notifPersistenceWired = false;
  private notifSaveTimer: number | null = null;
  private notificationsPath(): string {
    return this.pluginPrivatePath("notifications.json");
  }
  private async attachNotificationPersistence(): Promise<void> {
    if (this.notifPersistenceWired) return;
    this.notifPersistenceWired = true;
    const adapter = this.app.vault.adapter;
    const path = this.notificationsPath();
    try {
      if (await adapter.exists(path)) {
        const raw = await adapter.read(path);
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) this.notifications.loadHistory(parsed);
      }
    } catch (e) {
      console.warn("[Stashpad] failed to load notification history", e);
    }
    // Debounced save on every history change.
    this.notifications.onChange(() => {
      if (this.notifSaveTimer != null) window.clearTimeout(this.notifSaveTimer);
      this.notifSaveTimer = window.setTimeout(() => {
        this.notifSaveTimer = null;
        void this.persistNotificationHistory();
      }, 1000);
    });
  }
  private async persistNotificationHistory(): Promise<void> {
    try {
      const records = this.notifications.recent().slice().reverse(); // oldest-first on disk
      const path = this.notificationsPath();
      const dir = path.replace(/\/[^/]+$/, "");
      const adapter = this.app.vault.adapter;
      if (dir && !(await adapter.exists(dir))) await adapter.mkdir(dir);
      await adapter.write(path, JSON.stringify(records));
    } catch (e) {
      console.warn("[Stashpad] failed to save notification history", e);
    }
  }

  /** Per-(folder, focus) "last cursor note id" persistence via localStorage.
   *  0.56.14: replaces the pixel-scrollTop approach. Stable across layout
   *  changes (markdown reflows, font/image loads, list growth) because
   *  it's a logical id, not a pixel coordinate. On view restore we scroll
   *  that note into view via the `scroll-to-id` policy.
   *
   *  Storage key: "stashpad:last-cursor" → JSON { "<folder>": { "<focusId>": "<noteId>" } } */
  private readonly LAST_CURSOR_LS_KEY = "stashpad:last-cursor";
  private readLastCursorFile(): Record<string, Record<string, string>> {
    try {
      const raw = window.localStorage.getItem(this.LAST_CURSOR_LS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed as Record<string, Record<string, string>> : {};
    } catch {
      return {};
    }
  }
  /** Map of <focusId> → <last cursor note id> for the given folder. */
  loadLastCursor(folder: string): Map<string, string> {
    const all = this.readLastCursorFile();
    const slice = all[folder] ?? {};
    return new Map(Object.entries(slice));
  }
  /** Synchronously persist last cursor for one (folder, focus). */
  saveLastCursor(folder: string, focusId: string, noteId: string): void {
    try {
      const all = this.readLastCursorFile();
      if (!all[folder]) all[folder] = {};
      all[folder][focusId] = noteId;
      window.localStorage.setItem(this.LAST_CURSOR_LS_KEY, JSON.stringify(all));
    } catch (e) {
      console.warn("[Stashpad] failed to save last-cursor", e);
    }
  }

  // 0.91.0: last MULTI-SELECTION per (folder, focus), persisted to
  // localStorage. Mirrors the last-cursor store above. Lives in localStorage
  // rather than view state because (a) it must survive even when the tab is
  // lazy-loaded/deferred on reload, and (b) selection changes don't trigger a
  // workspace-layout save, so getState() would capture stale state. Stamped on
  // beforeunload/blur/onClose (eager), read back on view load.
  private readonly LAST_SELECTION_LS_KEY = "stashpad:last-selection";
  private readLastSelectionFile(): Record<string, Record<string, string[]>> {
    try {
      const raw = window.localStorage.getItem(this.LAST_SELECTION_LS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed as Record<string, Record<string, string[]>> : {};
    } catch {
      return {};
    }
  }
  /** Map of <focusId> → <selected note ids> for the given folder. */
  loadLastSelection(folder: string): Map<string, string[]> {
    const all = this.readLastSelectionFile();
    const slice = all[folder] ?? {};
    const out = new Map<string, string[]>();
    for (const [focusId, ids] of Object.entries(slice)) {
      if (Array.isArray(ids)) out.set(focusId, ids.filter((x): x is string => typeof x === "string"));
    }
    return out;
  }
  /** Synchronously persist the selection for one (folder, focus). An empty
   *  array clears it (so deselect-then-reload doesn't resurrect stale ids). */
  saveLastSelection(folder: string, focusId: string, ids: string[]): void {
    try {
      const all = this.readLastSelectionFile();
      if (!all[folder]) all[folder] = {};
      if (ids.length) all[folder][focusId] = ids;
      else delete all[folder][focusId];
      window.localStorage.setItem(this.LAST_SELECTION_LS_KEY, JSON.stringify(all));
    } catch (e) {
      console.warn("[Stashpad] failed to save last-selection", e);
    }
  }

  // Sheet versions: which version (note id) of each `sheet:` group is the one
  // shown as a row. Persisted to localStorage (like last-cursor) so the choice
  // survives reloads. Keyed by group id (globally unique) within a folder.
  // Storage key: "stashpad:active-versions" → { "<folder>": { "<groupId>": "<noteId>" } }
  private readonly ACTIVE_VERSIONS_LS_KEY = "stashpad:active-versions";
  private readActiveVersionsFile(): Record<string, Record<string, string>> {
    try {
      const raw = window.localStorage.getItem(this.ACTIVE_VERSIONS_LS_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed as Record<string, Record<string, string>> : {};
    } catch {
      return {};
    }
  }
  /** Map of <groupId> → <active version note id> for the given folder. */
  loadActiveVersions(folder: string): Map<string, string> {
    const all = this.readActiveVersionsFile();
    return new Map(Object.entries(all[folder] ?? {}));
  }
  /** Synchronously persist the active version for one (folder, group). */
  saveActiveVersion(folder: string, groupId: string, noteId: string): void {
    try {
      const all = this.readActiveVersionsFile();
      if (!all[folder]) all[folder] = {};
      all[folder][groupId] = noteId;
      window.localStorage.setItem(this.ACTIVE_VERSIONS_LS_KEY, JSON.stringify(all));
    } catch (e) {
      console.warn("[Stashpad] failed to save active-version", e);
    }
  }

  /** Basenames of recently-deleted notes awaiting a fork-siblings prune. */
  private pendingForkDeletes = new Set<string>();
  /** Remove the deleted notes from every other note's `fork-siblings`. */
  private async flushForkSiblingPrune(): Promise<void> {
    const names = new Set(this.pendingForkDeletes);
    this.pendingForkDeletes.clear();
    if (!names.size) return;
    for (const f of this.app.vault.getMarkdownFiles()) {
      const sibs = this.app.metadataCache.getFileCache(f)?.frontmatter?.[SIBLINGS_KEY];
      if (!Array.isArray(sibs)) continue;
      if (!sibs.some((s) => names.has(wikilinkName(s) ?? ""))) continue;
      try {
        await this.app.fileManager.processFrontMatter(f, (m: any) => {
          const arr = Array.isArray(m[SIBLINGS_KEY]) ? m[SIBLINGS_KEY] : [];
          const next = arr.filter((s: unknown) => !names.has(wikilinkName(s) ?? ""));
          if (next.length) m[SIBLINGS_KEY] = next;
          else delete m[SIBLINGS_KEY];
        });
      } catch { /* ignore */ }
    }
  }

  /** Serializes ALL settings writes so a fast draft-write can't race with
   *  a settings-tab edit and clobber a freshly-changed shortcut. Both
   *  saveSettings() and persistSettingsQuiet() funnel through here. */
  private writeChain: Promise<void> = Promise.resolve();
  /** 0.363.12: the write that is QUEUED behind the in-flight one but has not yet
   *  started reading settings. While it exists, further queueWrite() calls join it
   *  instead of scheduling their own — see the coalescing note below. */
  private trailingWrite: Promise<void> | null = null;
  /** Diagnostics: saveSettings() calls absorbed since the last actual disk write
   *  (surfaced in the `settings:write` trace so a burst is visible). */
  private savesSinceWrite = 0;

  private queueWrite(): Promise<void> {
    // 0.363.12 (perf): TRAILING-COALESCE. Every saveSettings() used to chain its
    // own guardedSave() — a burst = N disk read+write round-trips. guardedSave
    // reads `this.settings` LIVE, and settings are mutated in place (shared
    // reference), so ONE write captures the latest state and satisfies every
    // caller whose change landed before it starts reading. So: while a write is
    // queued-but-not-started, join it; a burst collapses to ~2 disk writes (the
    // in-flight one + a single trailing one) instead of N.
    //
    // SAFETY: we only join a write that has NOT yet run its callback (it re-reads
    // settings there, after its own loadData await). The moment the callback runs
    // we clear the slot, so a mutation arriving after that point schedules its own
    // fresh write rather than riding a write that already snapshotted — no
    // silently-dropped save, and the collision-merge guard still runs per write.
    if (this.trailingWrite) return this.trailingWrite;
    const run: Promise<void> = this.writeChain.then(() => {
      if (this.trailingWrite === run) this.trailingWrite = null; // about to read settings — stop coalescing
      this.trace("settings:write", { coalesced: this.savesSinceWrite });
      this.savesSinceWrite = 0;
      return this.guardedSave();
    });
    this.writeChain = run.catch(() => {});
    this.trailingWrite = run;
    return run;
  }

  /** 0.137.3: MULTI-WRITER COLLISION GUARD. Two Obsidian instances on the same
   *  vault (dual-open, network drives, sync tools) each hold settings in
   *  memory; last-save-wins used to let a STALE writer silently revert the
   *  other's changes — including the encryption identity, which manifests as
   *  "my password stopped working". Every save now re-reads data.json first;
   *  if another writer bumped the rev since we last saw it, the SECURITY-
   *  CRITICAL keys we haven't touched this session are adopted from disk
   *  instead of clobbered (keys we DID change: ours win — we're the active
   *  editor). Best-effort (not a lock — simultaneous writes can still race),
   *  but it turns the common interleaving from silent key-loss into a merge +
   *  a loud notice. */
  // 0.149.2: folder-panel placement is synced (data.json), but it wasn't in this
  // list — so a `saveData` on one device silently CLOBBERED a pin/downrank/hide a
  // synced device had just made (only these keys get the re-read-and-adopt merge
  // below). That's why folder-panel state diverged per device and "didn't sync."
  // Protecting them makes a change on one device get ADOPTED rather than lost.
  private static readonly COLLISION_PROTECTED_KEYS = ["encryption", "lockedSubtrees", "folderEncPrefs", "archiveFolders", "folderPanelPinned", "folderPanelDownranked", "folderPanelHidden", "folderPanelPinnedGrouping"] as const;
  private lastSeenSettingsRev = 0;
  private settingsBaseline: Record<string, string | undefined> = {};
  /** 0.189.0: persistence layer. data.json keeps everything that must sync; the
   *  per-device reminder/draft churn lives in history.json so a reminder firing no
   *  longer rewrites the whole settings blob. See docs/data-split-plan.md. */
  private store = (() => {
    const st = new SettingsStore(this);
    // 0.607.0: folder icons are merged entry by entry by reconcileFolderIcons,
    // never adopted wholesale by the store (config-folder mode's appearance.json).
    st.setSelfMergedKeys(["folderIcons", "folderIconStamps"]);
    return st;
  })();
  /** 0.586.0: the re-read runs IN the write queue, never alongside a save. A
   *  save snapshots its baseline after its awaits; a re-read landing inside
   *  them had its bookkeeping overwritten by that snapshot (so a draft taken
   *  from another device could later be deleted without a deletion record). */
  private externalReloadDebounced = debounce(() => {
    const run = this.writeChain.then(() => this.onExternalDataJsonChange());
    this.writeChain = run.catch(() => {});
  }, 600, false);

  // 0.378.0: public wrappers for the config-folder feature (the settings UI +
  // commands drive it through these; the store does the file work).
  getConfigFolder(): string | null { return this.store.getConfigFolder(); }
  getConfigMirrors(): string[] { return this.store.getConfigMirrors(); }
  async removeConfigMirror(folder: string): Promise<{ ok: boolean; error?: string }> {
    const r = await this.store.removeConfigMirror(folder, this.settings as unknown as Record<string, unknown>);
    if (r.ok) this.snapshotSettingsBaseline();
    return r;
  }
  async addConfigMirror(folder: string): Promise<{ ok: boolean; error?: string }> {
    const r = await this.store.addConfigMirror(folder, this.settings as unknown as Record<string, unknown>);
    if (r.ok) this.snapshotSettingsBaseline();
    return r;
  }
  async enableConfigFolder(folder: string): Promise<{ ok: boolean; error?: string }> {
    const r = await this.store.enableConfigFolder(folder, this.settings as unknown as Record<string, unknown>);
    if (r.ok) this.snapshotSettingsBaseline();
    return r;
  }
  async disableConfigFolder(): Promise<{ ok: boolean; error?: string }> {
    const r = await this.store.disableConfigFolder(this.settings as unknown as Record<string, unknown>);
    if (r.ok) this.snapshotSettingsBaseline();
    return r;
  }
  async relocateConfigFolder(folder: string): Promise<{ ok: boolean; error?: string; oldFolder?: string }> {
    const r = await this.store.relocateConfigFolder(folder, this.settings as unknown as Record<string, unknown>);
    if (r.ok) this.snapshotSettingsBaseline();
    return r;
  }

  /** Coalesce a burst of `raw` data.json events (a sync often writes in chunks). */
  private scheduleExternalDataJsonReload(): void { this.externalReloadDebounced(); }

  /** data.json changed on disk from OUTSIDE our own save (another device via
   *  Obsidian Sync, or another window). Re-read it and adopt the
   *  collision-protected keys whose value differs from ours — then refresh the
   *  folder panel so synced pins/hides show without a reload. Skips our own writes
   *  via the settingsRev guard (our writes never raise diskRev above lastSeen). */
  private async onExternalDataJsonChange(): Promise<void> {
    const s = this.settings as unknown as Record<string, unknown>;
    let panelChanged = false, anyChanged = false, forceRender = false;

    // 0.189.0: adopt the SPLIT files first. They carry their own per-file revs, so a
    // history.json write from another window must be picked up even when data.json
    // is untouched — the old early-return on data.json's rev would have skipped it.
    // (0.607.0: the store skips the folder-icon keys here; they are merged from
    // their file just below.)
    try {
      const rep = await this.store.adoptExternal(s);
      if (rep.any) anyChanged = true;
    } catch { /* non-fatal: split files are device-local churn */ }

    // 0.586.0: null when the file is exactly what we last wrote (our own save
    // landing, which fires this after every save, typing included): nothing
    // to adopt, so skip the full pass and its stringify cost.
    const disk = await this.store.readCoreIfForeign();
    const diskRev = typeof disk?.settingsRev === "number" ? (disk.settingsRev as number) : 0;
    // 0.607.0: folder icons merge folder by folder (folder-icon-merge.ts). This
    // is the path the reported bug took: the other device's stale copy landed,
    // our icons were "unchanged since load", so the old rule took the stale map.
    // In config-folder mode the icons' file (appearance.json) is read directly,
    // whatever its rev: the store's adoption above skips a file whose rev isn't
    // above ours, and two devices saving from the same rev write the same rev.
    {
      const bag = await this.iconFileBag(disk);
      if (bag) {
        const r = this.reconcileFolderIcons(cleanIconState(bag.folderIcons, bag.folderIconStamps, Date.now()));
        if (r.changed) anyChanged = true;
        this.repaintFolderIcons(r.repaint);
        // The file lost icons we hold: write ours back now (a phone may close
        // before its next save). Only when ANOTHER writer touched the icons; if
        // the file is what we last wrote, the difference is our own edit whose
        // save is already on its way.
        const othersWroteIcons =
          JSON.stringify(bag.folderIcons) !== this.store.savedJson("folderIcons")
          || JSON.stringify(bag.folderIconStamps) !== this.store.savedJson("folderIconStamps");
        if (r.otherLags && othersWroteIcons) void this.persistSettingsQuiet("folder-icons");
      }
    }
    // 0.586.0: walk the keys on EVERY foreign change, not only when diskRev passed ours.
    // Two devices that both saved from rev N both write N+1, so the other
    // device's file arrived with a rev we had already "seen" and was ignored
    // until our next save (the same collision 0.140.2 fixed in guardedSave). Our
    // own writes still change nothing here: each key below is compared by
    // content, and a key that matches ours is skipped.
    if (disk) {
      // 0.586.0: collect draft deletions BEFORE adopting anything: a deletion
      // made here but not saved yet is only visible as "in the baseline, gone
      // from ours", and the baseline snapshot at the end of this pass erases it.
      const tombs = this.collectDraftTombstones(disk.deletedDrafts);
      if (JSON.stringify(tombs) !== JSON.stringify(s.deletedDrafts)) { s.deletedDrafts = tombs; anyChanged = true; }
      this.saveLocalTombstones(tombs);
      // 0.619.0: secure-folder markers, merged BEFORE the per-key pass below
      // (which may adopt the file's whole folderEncPrefs) and written back
      // after it. Same order as guardedSave.
      const markerMerge = this.mergeSecureMarkers({ prefs: disk.folderEncPrefs, stamps: disk.secureMarkerStamps });
      // 0.211.1: pick up EVERY key a synced write changed, not just the protected
      // eight. This is the live watcher; if it ignores a key, our in-memory copy
      // stays stale and the next save writes that staleness back — which is how the
      // laptop's rebinds died on the desktop. Only adopt keys we have NOT changed
      // ourselves this session: an unsaved local edit must not be silently reverted
      // by an incoming file.
      const churn = this.store.movedKeys(); // 0.378.0: dynamic (history + config)
      const candidates = new Set([...Object.keys(s), ...Object.keys(disk)]);
      for (const k of candidates) {
        if (k === "settingsRev" || churn.has(k)) continue;
        if (k === "deletedDrafts" || k === "composerDrafts") continue; // 0.586.0: merged below
        if (k === "folderIcons" || k === "folderIconStamps") continue; // 0.607.0: merged above
        if (k === "secureMarkerStamps") continue; // 0.619.0: merged above, applied below
        if (disk[k] === undefined) continue;
        const baseline = this.settingsBaseline[k];
        if (k === "folderEncPrefs") {
          // 0.619.0: compared WITHOUT the secure markers, which markerMerge
          // owns: a marker-only difference is neither "theirs changed" nor
          // "ours is dirty".
          const ok = prefsKeySansMarkers(s[k]);
          if (prefsKeySansMarkers(disk[k]) === ok) continue;
          if (baseline !== undefined && ok !== prefsKeySansMarkers(parseJsonOr(baseline))) continue; // ours is dirty — keep it
        } else {
          if (JSON.stringify(disk[k]) === JSON.stringify(s[k])) continue;
          if (baseline !== undefined && JSON.stringify(s[k]) !== baseline) continue; // ours is dirty — keep it
        }
        s[k] = disk[k];
        anyChanged = true;
        if (PEER_RENDER_KEYS.has(k)) forceRender = true;
        if (k === "bindings") this.healAdoptedBindings();
        if (k.startsWith("folderPanel")) panelChanged = true;
        // 0.586.0: re-baseline only what we adopted (after healing, so a
        // re-derived value doesn't read as our edit). This pass used to snapshot
        // EVERY key, which made a change of ours not yet saved look unchanged —
        // and the next save then let the file overwrite it. It runs on every
        // change of the file now (our own writes too), so that matters more.
        this.settingsBaseline[k] = JSON.stringify(s[k]);
      }
      // 0.619.0: the merged markers go back on top of whatever folderEncPrefs
      // the pass left (the per-key pass compares it without its markers, so
      // they never decide who edited it). The file doesn't carry exactly what
      // we hold (it lost a marker, or predates the stamps): write ours back
      // now, whoever wrote it (a phone may close before its next save, and
      // 0.618 devices read only the map). Unlike drafts and icons there is no
      // "is it our own pending edit?" exception: a file we didn't write can
      // match our last write in these keys while we hold a marker merged in
      // from a THIRD device since (second blind review), and markers change
      // rarely, so an early write costs nothing. This path skips our own
      // writes entirely (readCoreIfForeign), so it can't loop.
      {
        const r = this.applySecureMarkers(markerMerge);
        if (r.changed) anyChanged = true;
        if (r.heldChanged) forceRender = true;
        if (markerMerge.otherLags) void this.persistSettingsQuiet("secure-markers");
      }
      // 0.586.0: drafts merge draft by draft (every draft on either side kept,
      // the later edit wins), then deletion records remove what they cover.
      // Adopting the file wholesale is what failed both ways: a device that
      // hadn't seen a deletion put the deleted draft straight back on screen
      // here, and a stale copy erased drafts made here since.
      const drafts = applyTombstones(
        mergeDraftsNewest(s.composerDrafts as Record<string, ComposerDraft> | undefined,
          normalizeComposerDrafts(disk.composerDrafts, {}, 0)),
        tombs,
      );
      if (drafts !== s.composerDrafts) { s.composerDrafts = drafts; anyChanged = true; }
      // The deletion baseline is now "the drafts we know of", so deleting one
      // we just took from the other device still gets recorded.
      this.baselineDraftTimes = draftTimes(drafts);
      if (diskRev > this.lastSeenSettingsRev) this.lastSeenSettingsRev = diskRev;
      // 0.586.0: the file that just landed lags behind what we hold (a deletion
      // record, or a draft made or edited here). Write ours back now rather than
      // at some later save: on a phone the app is often closed first, and the
      // next load would read the stale drafts back from this file. Stops once the
      // file carries everything (diskNeedsDraftRewrite), so devices don't ping-pong.
      // Only when ANOTHER writer touched the drafts: if the file still holds what
      // we last wrote, anything newer here is ordinary unsaved typing, which the
      // composer's own save handles (a rewrite per keystroke batch would not do).
      const othersWrote =
        JSON.stringify(disk.composerDrafts) !== this.store.savedJson("composerDrafts")
        || JSON.stringify(disk.deletedDrafts) !== this.store.savedJson("deletedDrafts");
      if (othersWrote && diskNeedsDraftRewrite(disk.deletedDrafts, disk.composerDrafts, tombs, drafts, Date.now())) {
        void this.persistSettingsQuiet("draft-tombstones");
      }
    }
    // 0.519.5 (perf): a synced `importExcludePrefixes` change must drop the
    // folder memo — no setter ran on this device, so saveSettings' check never
    // saw it. It used to be fixed only by accident, when an ordinary note's
    // frontmatter "changed" dropped the memo; 0.519.5 stopped that. Checked
    // unconditionally (not only when this pass adopted the key) so a value the
    // save-time collision guard already adopted during a quiet write is caught
    // too, and BEFORE setSettings so its listeners see the new folder set.
    this.dropFolderMemoIfPrefixesChanged();

    if (anyChanged) {
      // 0.292.0 (perf): FORCE the repaint here. The per-folder filter keys
      // (viewModes, hideCompletedNotes, …) are excluded from the render
      // signature because their local setters repaint the affected views
      // themselves — but on this path the change came from ANOTHER DEVICE, so
      // no setter ran and the signature would compare equal, leaving the list
      // showing a filter state that is no longer the stored one. This path is
      // 600ms-debounced and only runs when something actually changed. Forced
      // ONLY when one of those per-folder keys was adopted — a synced MRU or
      // other render-irrelevant key must not repaint every leaf.
      setSettings(this.settings, forceRender);
      // 0.586.0: no full snapshotSettingsBaseline() here any more; adopted keys
      // were re-baselined one by one above.
      if (panelChanged) this.refreshFolderPanels();
    }
  }

  /** 0.211.1: baseline EVERY settings key, not just the collision-protected eight.
   *  The adoption rule in guardedSave is "ours unchanged + disk changed => take
   *  disk's", and it can only be applied to a key we have a baseline for. Limiting
   *  the baseline to 8 keys is what limited the protection to 8 keys. */
  /** 0.268.17: re-complete `bindings` after an adoption.
   *
   *  Load runs the raw value through mergeBindings, which starts from
   *  buildDefaultBindings() and therefore always yields an entry for every
   *  command. The adoption paths did not: they assign `ours[k] = disk[k]`
   *  wholesale, so a `bindings` map written by a device on an OLDER Stashpad —
   *  one that predates a command — replaced the complete in-memory map with an
   *  incomplete one, mid-session.
   *
   *  The settings UI then read settings.bindings[id] for a command the map had
   *  never heard of and indexed undefined, which threw while building the
   *  Hotkeys page and left Obsidian's settings navigation dead: after visiting
   *  Hotkeys, no other section could be opened. It cleared on reload precisely
   *  because reload goes through mergeBindings again.
   *
   *  Re-merging is lossless — every value present on disk is kept, and only the
   *  missing ids come back at their defaults. */
  private healAdoptedBindings(): void {
    const s = this.settings as unknown as Record<string, unknown>;
    try { s.bindings = mergeBindings(s.bindings, undefined, undefined); } catch { /* keep what we have */ }
  }

  /** 0.586.0: a DEVICE-LOCAL copy of the draft deletion records (vault-scoped
   *  local storage, which sync never touches). The synced copy lives in
   *  data.json, and another device's stale data.json can replace it while this
   *  app is closed (a phone), leaving the record nowhere. Unioned in at load. */
  private static readonly LOCAL_TOMBSTONES_KEY = "stashpad-draft-tombstones";
  private localTombstonesJson: string | null = null;
  private loadLocalTombstones(): unknown {
    try {
      const raw = this.app.loadLocalStorage(StashpadPlugin.LOCAL_TOMBSTONES_KEY) as unknown;
      return typeof raw === "string" ? JSON.parse(raw) : null;
    } catch { return null; }
  }
  /** 0.607.0: folder icons across synced devices (see folder-icon-merge.ts).
   *
   *  `iconStampBase` is the icon map as of our last read, write or adoption.
   *  Whatever differs from it at the next reconcile was edited HERE (icon picker,
   *  folder setup, rename/move remap, folder merge…) and gets stamped with the
   *  time, without each of those having to remember to. */
  private iconStampBase: FolderIcons = {};
  /** A DEVICE-LOCAL copy of the icons + stamps (vault-scoped local storage, which
   *  sync never touches). Another device's stale data.json can replace ours while
   *  this app is closed (a phone); merged back in at load, so the icons set here
   *  survive that too. */
  private static readonly LOCAL_ICONS_KEY = "stashpad-folder-icons";
  private localIconsJson: string | null = null;
  private loadLocalIconState(now: number): FolderIconState | null {
    try {
      const raw = this.app.loadLocalStorage(StashpadPlugin.LOCAL_ICONS_KEY) as unknown;
      if (typeof raw !== "string") return null;
      const p = JSON.parse(raw) as { icons?: unknown; stamps?: unknown } | null;
      return p ? cleanIconState(p.icons, p.stamps, now) : null;
    } catch { return null; }
  }
  /** The raw contents of the FILE that holds the icons right now: data.json
   *  (passed in, already read by the caller) or, in config-folder mode,
   *  appearance.json (read here). Null when there is nothing to compare with. */
  private async iconFileBag(dataJson: Record<string, unknown> | null): Promise<Record<string, unknown> | null> {
    return this.store.movedKeys().has("folderIcons")
      ? await this.store.readSplitOwning("folderIcons")
      : dataJson;
  }
  private saveLocalIconState(st: FolderIconState): void {
    const json = JSON.stringify(st);
    if (json === this.localIconsJson) return;
    this.localIconsJson = json;
    try { this.app.saveLocalStorage(StashpadPlugin.LOCAL_ICONS_KEY, json); } catch { /* best-effort */ }
  }

  /** Stamp our local icon edits, then merge `other` (another copy: the file on
   *  disk, or the local-storage copy at load) into the live settings, folder by
   *  folder. Returns whether the live settings changed, whether `other` is behind
   *  the result (so the file needs our copy written back), and which folders'
   *  icons changed (to repaint). Null `other` = just stamp. */
  private reconcileFolderIcons(other: FolderIconState | null, now = Date.now()): { changed: boolean; otherLags: boolean; repaint: string[] } {
    const s = this.settings;
    // Stamp BEFORE cleaning: cleaning makes every stamped folder show its
    // stamp's icon, so an edit made here must get its new stamp first or it
    // would be read as the old stamp and undone.
    const live = cleanIcons(s.folderIcons);
    const ours = cleanIconState(live, stampIconEdits(this.iconStampBase, live, cleanStamps(s.folderIconStamps, now), now), now);
    const result = mergeFolderIcons(ours, other ?? { icons: {}, stamps: {} });
    const otherLags = !!other && iconStateKey(other) !== iconStateKey(result);
    // Compared RAW (not cleaned), so junk or untrimmed values on disk also count
    // as a change and get replaced by the clean result.
    const changed = iconStateKey({ icons: s.folderIcons ?? {}, stamps: s.folderIconStamps ?? {} }) !== iconStateKey(result);
    const repaint = changedIconFolders(cleanIcons(s.folderIcons), result.icons);
    if (changed) { s.folderIcons = result.icons; s.folderIconStamps = result.stamps; }
    this.iconStampBase = { ...result.icons };
    this.saveLocalIconState(result);
    return { changed, otherLags, repaint };
  }

  private repaintFolderIcons(folders: string[]): void {
    for (const f of folders) {
      try { this.refreshFolderIconFor(f); } catch { /* a view mid-teardown */ }
    }
  }

  /** 0.619.0: secure-folder markers across synced devices (see
   *  secure-marker-merge.ts). `folderEncPrefs` stays ONE value for every other
   *  pref, so the per-key rules may still adopt another device's whole map;
   *  the markers inside it are merged folder by folder from their stamps and
   *  written back on top.
   *
   *  `secureMarkerBase` is the marker map as of our last merge. Whatever
   *  differs from it at the next merge was edited HERE (create, forget,
   *  rollback, keySaved, the rename remap) and gets stamped, without each of
   *  those writers having to remember to. */
  private secureMarkerBase: MarkerMap = {};
  /** A DEVICE-LOCAL copy (vault-scoped local storage, never synced): another
   *  device's stale data.json can replace ours while this app is closed (a
   *  phone); merged back in at load. Folder paths and key ids only. */
  private static readonly LOCAL_SECURE_MARKERS_KEY = "stashpad-secure-markers";
  private localSecureMarkersJson: string | null = null;
  private loadLocalSecureMarkerCopy(): { prefs: unknown; stamps: unknown } | null {
    try {
      const raw = this.app.loadLocalStorage(StashpadPlugin.LOCAL_SECURE_MARKERS_KEY) as unknown;
      if (typeof raw !== "string") return null;
      const p = JSON.parse(raw) as { prefs?: unknown; stamps?: unknown } | null;
      return p && typeof p === "object" ? { prefs: p.prefs, stamps: p.stamps } : null;
    } catch { return null; }
  }
  private saveLocalSecureMarkerState(): void {
    const prefs: Record<string, { secure: unknown }> = {};
    for (const [f, p] of Object.entries(this.settings.folderEncPrefs ?? {})) if (p?.secure) prefs[f] = { secure: p.secure };
    const json = JSON.stringify({ prefs, stamps: this.settings.secureMarkerStamps ?? {} });
    if (json === this.localSecureMarkersJson) return;
    this.localSecureMarkersJson = json;
    try { this.app.saveLocalStorage(StashpadPlugin.LOCAL_SECURE_MARKERS_KEY, json); } catch { /* best-effort */ }
  }

  /** Stamp our local marker edits and merge `other` (the file's copy, or the
   *  local-storage copy at load), both AS STORED. Reads the settings, changes
   *  nothing: the result is applied by `applySecureMarkers`, AFTER the per-key
   *  adoption rules have run. `otherLags`: the stored copy isn't exactly the
   *  result (compared uncleaned, so a file whose map lost a marker its stamps
   *  still hold counts too), so the file needs ours written back. `heldBefore`:
   *  the marked folders as they were BEFORE the per-key pass, which may adopt
   *  another device's map (and its markers) before the write-back. */
  private mergeSecureMarkers(other: { prefs: unknown; stamps: unknown } | null, now = Date.now()): { result: MarkerState; otherLags: boolean; heldBefore: string } {
    const s = this.settings;
    const ours = ourMarkerState(this.secureMarkerBase, s.folderEncPrefs, s.secureMarkerStamps, now);
    const result = mergeMarkerStates(ours, other ? cleanMarkerState(other.prefs, other.stamps, now) : { icons: {}, stamps: {} });
    return {
      result,
      otherLags: !!other && storedCopyKey(other.prefs, other.stamps) !== resultCopyKey(result),
      heldBefore: Object.keys(markerMapOf(s.folderEncPrefs)).sort().join("\n"),
    };
  }

  /** Write a merge result into the live settings: each marker into
   *  `folderEncPrefs[f].secure` (where every reader looks), the stamps into
   *  `secureMarkerStamps`. `heldChanged`: the set of marked folders differs
   *  from before the merge, so open views must repaint (a folder went on, or
   *  off, the hold). */
  private applySecureMarkers(merge: { result: MarkerState; heldBefore: string }): { changed: boolean; heldChanged: boolean } {
    const s = this.settings;
    const result = merge.result;
    const r = applyMarkerState(s.folderEncPrefs, result);
    const stamps = storedStamps(result.stamps);
    const stampsChanged = storedStampsKey(s.secureMarkerStamps) !== storedStampsKey(stamps);
    if (r.changed) s.folderEncPrefs = r.prefs;
    if (stampsChanged) s.secureMarkerStamps = stamps;
    this.secureMarkerBase = markerMapOf(s.folderEncPrefs);
    this.saveLocalSecureMarkerState();
    return {
      changed: r.changed || stampsChanged,
      heldChanged: merge.heldBefore !== Object.keys(this.secureMarkerBase).sort().join("\n"),
    };
  }

  private saveLocalTombstones(t: DraftTombstones): void {
    const json = JSON.stringify(t);
    if (json === this.localTombstonesJson) return;
    this.localTombstonesJson = json;
    try { this.app.saveLocalStorage(StashpadPlugin.LOCAL_TOMBSTONES_KEY, json); } catch { /* best-effort */ }
  }

  /** 0.586.0: our draft deletion records, plus one for every draft deleted on
   *  this device since the baseline (in it, gone from memory), unioned with
   *  `diskTombs` (the other device's records). See draft-tombstones.ts. */
  private collectDraftTombstones(diskTombs: unknown): DraftTombstones {
    const now = Date.now();
    const s = this.settings as unknown as Record<string, unknown>;
    const ours = recordDraftDeletions(this.baselineDraftTimes, s.composerDrafts as Record<string, ComposerDraft> | undefined,
      normalizeTombstones(s.deletedDrafts, now), now);
    return mergeTombstones(ours, diskTombs, now);
  }
  /** 0.586.0: id → modified of the drafts we last knew of (the baseline for
   *  finding deletions). Kept beside settingsBaseline instead of re-parsing its
   *  composerDrafts string on every save. */
  private baselineDraftTimes: Record<string, { modified: number }> = {};

  /** 0.292.0 (perf): `cur` is an optional cache of already-computed
   *  JSON.stringify(all[k]), valid ONLY for keys not owned by a split file —
   *  saveSplit can adopt a moved key from disk after the cache was built, so
   *  those are always re-stringified here. Any miss falls back to stringifying,
   *  so the baseline is byte-identical to the uncached version. */
  /** 0.492.0: `diskRaw` (load only) is the JSON of each key AS READ FROM DISK,
   *  captured before load-time migrations rewrite it. A key present there uses the
   *  disk string, so a migration we just applied reads as OUR change (ours ≠
   *  baseline, disk = baseline) and wins the save instead of being adopted back.
   *  Keys absent from disk keep the in-memory value — `guardedSave` skips them
   *  anyway (`disk[k] === undefined`). Post-save callers pass nothing: by then
   *  memory IS what disk says, which is what the baseline should mean. */
  private snapshotSettingsBaseline(cur?: Map<string, string>, diskRaw?: Record<string, string>): void {
    const all = this.settings as unknown as Record<string, unknown>;
    const moved = cur ? this.store.movedKeys() : null; // 0.378.0: dynamic
    this.settingsBaseline = {};
    for (const k of Object.keys(all)) {
      if (k === "settingsRev") continue; // bookkeeping, never adopted
      const fromDisk = diskRaw?.[k];
      if (fromDisk !== undefined) { this.settingsBaseline[k] = fromDisk; continue; }
      const cached = moved && !moved.has(k) ? cur?.get(k) : undefined;
      this.settingsBaseline[k] = cached ?? JSON.stringify(all[k]);
    }
    // 0.586.0: the drafts we know of, for finding deletions. guardedSave
    // overrides this right after with the map it actually wrote.
    let fromDisk: Record<string, ComposerDraft> | undefined;
    try { fromDisk = diskRaw?.composerDrafts ? JSON.parse(diskRaw.composerDrafts) as Record<string, ComposerDraft> : undefined; } catch { fromDisk = undefined; }
    this.baselineDraftTimes = draftTimes(fromDisk ?? (all.composerDrafts as Record<string, ComposerDraft> | undefined));
  }

  /** Map-like settings where two machines editing DIFFERENT entries should keep
   *  both, rather than one whole-value write winning. `drafts` is user-typed text
   *  and `noteTemplates`/`colorAliases` are per-folder maps — losing the other
   *  machine's entries there is real data loss, and a key-level union is exactly
   *  right because the entries are independent. Anything not listed keeps
   *  whole-value semantics, which is correct for scalars and ordered arrays. */
  private static UNION_MERGE_KEYS: readonly string[] = [
    "drafts", "composerDrafts", "lastSubmitted", "noteTemplates", "colorAliases", "viewModes", "commandIcons",
  ];

  private async guardedSave(): Promise<void> {
    // 0.209.5: never write over a data.json we could not parse at load. Doing so
    // replaces a recoverable file with defaults — the exact loss the load-time
    // guard exists to prevent. One Notice already told the user; stay silent here
    // so a busy session doesn't spam them on every autosave.
    if (this.store.loadFailed()) return;
    let disk: Record<string, unknown> | null = null;
    /** Set when the collision guard adopted a disk value — forces the data.json
     *  write even if none of OUR core keys changed, so the merged result lands. */
    let adoptedAny = false;
    // 0.292.0 (perf): stringify each of OUR ~94 values ONCE per save and reuse
    // that string for all three consumers below — the baseline diff,
    // store.coreDirty(), and the closing snapshotSettingsBaseline(). Previously
    // each of those stringified every key independently (3x). The cache is kept
    // exact: every mutation of `ours[k]` in this method writes the new string
    // back (or deletes the entry), and split-file keys are excluded because
    // saveSplit can adopt them from disk after this point.
    // Built AFTER the loadData await, so a settings mutation landing during that
    // read can't leave the cache stale.
    try { disk = (await this.loadData()) as Record<string, unknown> | null; } catch { /* first write / unreadable */ }
    // 0.607.0: the file holding the folder icons (data.json, or appearance.json in
    // config-folder mode). Read HERE, before the per-key cache below is built, so
    // no await sits between that cache and its use.
    const iconBag = await this.iconFileBag(disk);
    const ours0 = this.settings as unknown as Record<string, unknown>;
    const movedSet = this.store.movedKeys(); // 0.378.0: dynamic (history + config)
    const curStr = new Map<string, string>();
    for (const k of Object.keys(ours0)) {
      if (k === "settingsRev" || movedSet.has(k)) continue;
      const s = JSON.stringify(ours0[k]);
      if (s !== undefined) curStr.set(k, s);
    }
    // 0.586.0: deletion records for drafts. Record every draft deleted here since
    // we last read/wrote (in the baseline, gone from ours), then union with the
    // records on disk. Always a union, never "ours vs theirs": a deletion made on
    // any device must reach every device. Applied to composerDrafts after the
    // per-key merge below. See draft-tombstones.ts.
    const tombs = this.collectDraftTombstones(disk?.deletedDrafts);
    ours0.deletedDrafts = tombs;
    curStr.set("deletedDrafts", JSON.stringify(tombs));
    this.saveLocalTombstones(tombs);
    // 0.607.0: folder icons merge folder by folder, so a stale copy of the file
    // (the other device's, or Obsidian Sync's own merge of two copies) can't wipe
    // them. Against whichever file holds the icons: data.json, or appearance.json
    // in config-folder mode (where saveSplit would otherwise write our map over
    // the other device's newer icons whenever we had an icon edit of our own).
    // The store never adopts these keys itself (setSelfMergedKeys), so this is
    // the one place a save merges them.
    let iconRewrite = false;
    const iconRepaint: string[] = [];
    {
      const iconsInCore = !movedSet.has("folderIcons");
      const r = this.reconcileFolderIcons(iconBag ? cleanIconState(iconBag.folderIcons, iconBag.folderIconStamps, Date.now()) : null);
      if (r.changed && iconsInCore) {
        curStr.set("folderIcons", JSON.stringify(ours0.folderIcons));
        curStr.set("folderIconStamps", JSON.stringify(ours0.folderIconStamps));
      }
      // The file is behind the merge: make the repair land. data.json: force its
      // write. Config mode: saveSplit only writes appearance.json when ours
      // differs from what IT last wrote, which misses a file an older build
      // rewrote without the stamps key; forgetting the baseline makes it write.
      iconRewrite = r.otherLags && iconsInCore;
      if (r.otherLags && !iconsInCore) this.store.forgetBaseline(["folderIcons", "folderIconStamps"]);
      iconRepaint.push(...r.repaint);
    }
    // 0.619.0: secure-folder markers. Our marker edits are stamped and merged
    // with the file's copy HERE, before the per-key rules below; the result is
    // written back AFTER them, because those rules may still adopt the file's
    // whole folderEncPrefs (one value for every other pref) and the merge must
    // win on markers. Applying it before would make our map look edited and
    // keep it over the other device's unrelated pref changes.
    const markerMerge = this.mergeSecureMarkers(disk ? { prefs: disk.folderEncPrefs, stamps: disk.secureMarkerStamps } : null);
    let markersHeldChanged = false;
    const diskRev = typeof disk?.settingsRev === "number" ? (disk.settingsRev as number) : 0;
    // 0.140.2: adopt on CONTENT change, not just a higher rev. Two instances
    // that both loaded rev N and write near-simultaneously both stamp N+1, so a
    // rev-gated check (`diskRev > lastSeen`) misses the collision and silently
    // clobbers the other's protected keys. Comparing the on-disk protected-key
    // content against OUR baseline catches it whenever the other write already
    // landed — regardless of rev — which is the common "minutes apart" case.
    if (disk) {
      const adopted: string[] = [];
      // 0.211.1: apply the rule to EVERY key, not just the protected eight.
      //
      // The rule itself was always right — "we didn't touch it, they did, so take
      // theirs" — but it only ran over 8 of ~94 keys, so bindings, shortcuts,
      // noteTemplates, colorAliases, folder pins and the rest stayed last-write-wins.
      // Rebind hotkeys on the laptop, and the next save on the desktop (a task tick,
      // a reminder) wrote its stale copy back over them.
      //
      // Two refinements make widening this safe rather than noisy:
      //  - UNION for map-like keys: two machines editing DIFFERENT drafts or
      //    templates keep both entries instead of one whole-value write winning.
      //  - The loud Notice stays scoped to the SECURITY-critical keys. Widening the
      //    protection should not mean interrupting the user because the other
      //    machine pinned a folder.
      const churn = this.store.movedKeys(); // 0.378.0: dynamic (history + config)
      const ours = this.settings as unknown as Record<string, unknown>;
      const candidates = new Set([...Object.keys(ours), ...Object.keys(disk)]);
      for (const k of candidates) {
        if (k === "settingsRev" || churn.has(k)) continue;   // bookkeeping / per-device
        if (k === "deletedDrafts" || k === "composerDrafts") continue; // 0.586.0: merged below
        if (k === "folderIcons" || k === "folderIconStamps") continue; // 0.607.0: merged above
        if (k === "secureMarkerStamps") continue; // 0.619.0: merged above, applied below
        if (disk[k] === undefined) continue;
        const baseline = this.settingsBaseline[k];
        if (baseline === undefined) {                        // never seen it — don't guess…
          // 0.579.0 (blind review): …unless WE have no value at all and disk does.
          // Taking theirs then isn't a guess, and skipping it meant our write
          // dropped the key — erasing another device's value for a setting that
          // starts unset here (e.g. `itemButtonsMobile`, unset until edited).
          if (ours[k] === undefined) {
            ours[k] = disk[k];
            const ds = JSON.stringify(disk[k]);
            if (ds !== undefined) curStr.set(k, ds);
            adopted.push(k);
          }
          continue;
        }
        // 0.292.0 (perf): reuse the per-key string computed above (churn keys are
        // already skipped, so every key reaching here is in the cache unless it
        // stringifies to undefined — in which case the fallback matches the old
        // behavior exactly).
        const oursStr = curStr.has(k) ? curStr.get(k) : JSON.stringify(ours[k]);
        const diskStr = JSON.stringify(disk[k]);
        // 0.619.0: folderEncPrefs is compared WITHOUT its secure markers, which
        // markerMerge owns (merged above, written back below): a marker-only
        // difference must not make ours look edited (keeping our whole map
        // over the other device's unrelated changes) or theirs adopted.
        const sansMarkers = k === "folderEncPrefs";
        const baseKey = sansMarkers ? prefsKeySansMarkers(parseJsonOr(baseline)) : baseline;
        const oursChanged = (sansMarkers ? prefsKeySansMarkers(ours[k]) : oursStr) !== baseKey;
        const diskChanged = (sansMarkers ? prefsKeySansMarkers(disk[k]) : diskStr) !== baseKey;
        if (!diskChanged) continue;
        if (!oursChanged) {
          ours[k] = disk[k];
          if (diskStr !== undefined) curStr.set(k, diskStr); else curStr.delete(k);
          adopted.push(k);
          continue;
        }
        // BOTH changed. For a map, keep both sides' entries (ours wins a genuine
        // per-entry conflict, since we are the active editor). For anything else
        // ours wins wholesale, as before.
        if (StashpadPlugin.UNION_MERGE_KEYS.includes(k)
          && disk[k] && ours[k] && typeof disk[k] === "object" && typeof ours[k] === "object"
          && !Array.isArray(disk[k]) && !Array.isArray(ours[k])) {
          // (composerDrafts no longer comes through here: 0.586.0 merges it
          // below, draft by draft, with deletions carried as tombstones.)
          const merged = { ...(disk[k] as Record<string, unknown>), ...(ours[k] as Record<string, unknown>) };
          const mergedStr = JSON.stringify(merged);
          if (mergedStr !== oursStr) {
            ours[k] = merged;
            if (mergedStr !== undefined) curStr.set(k, mergedStr); else curStr.delete(k);
            adopted.push(`${k} (merged)`);
          }
        }
      }
      // 0.586.0: drafts merge draft by draft — every draft on either side is
      // kept, the later edit wins — and only then do deletion records remove
      // anything. The old "we didn't touch it, take theirs" rule read a draft
      // missing from a stale copy as deleted, which erased drafts made here.
      const mergedDrafts = applyTombstones(
        mergeDraftsNewest(ours.composerDrafts as Record<string, ComposerDraft> | undefined,
          normalizeComposerDrafts(disk.composerDrafts, {}, 0)),
        tombs,
      );
      if (mergedDrafts !== ours.composerDrafts) {          // same object back = nothing changed
        ours.composerDrafts = mergedDrafts;
        curStr.set("composerDrafts", JSON.stringify(mergedDrafts));
        adopted.push("composerDrafts (merged)");
      }
      // 0.586.0: the file can lag behind us even when nothing changed HERE (a
      // stale copy from another device landed on top of ours). Rewrite it, or a
      // reload reads the stale drafts back from it.
      if (diskNeedsDraftRewrite(disk.deletedDrafts, disk.composerDrafts, tombs, mergedDrafts, Date.now())) adoptedAny = true;
      const protectedSet = new Set<string>(StashpadPlugin.COLLISION_PROTECTED_KEYS as readonly string[]);
      const critical = adopted.filter((k) => protectedSet.has(k.replace(" (merged)", "")));
      if (adopted.length) {
        adoptedAny = true;
        if (adopted.some((k) => k.startsWith("bindings"))) {
          this.healAdoptedBindings();
          curStr.delete("bindings"); // 0.292.0 (perf): re-merged in place — cached string is stale.
        }
        console.warn(`[Stashpad] settings collision: on-disk keys differ from our baseline (disk rev ${diskRev}, we knew ${this.lastSeenSettingsRev}); adopted: ${adopted.join(", ")}.`);
        if (critical.length) notify(`Stashpad: another Obsidian instance (or a synced machine) changed this vault's settings. Merged instead of overwriting (${critical.join(", ")}). If encryption behaves oddly, restart Obsidian.`, 10000);
        setSettings(this.settings);
        // Reflect adopted folder-panel placement immediately — no reload needed.
        if (adopted.some((k) => k.startsWith("folderPanel"))) this.refreshFolderPanels();
      }
      if (diskRev > this.lastSeenSettingsRev) this.lastSeenSettingsRev = diskRev;
    }
    // 0.619.0: write the merged markers back over whatever folderEncPrefs the
    // rules above left (see markerMerge). The file lags behind them (a stale
    // copy dropped a marker, or it predates the stamps): write it even if
    // nothing else changed, so the repair reaches the other devices.
    {
      const r = this.applySecureMarkers(markerMerge);
      if (r.changed) {
        curStr.set("folderEncPrefs", JSON.stringify(this.settings.folderEncPrefs));
        curStr.set("secureMarkerStamps", JSON.stringify(this.settings.secureMarkerStamps));
      }
      if (markerMerge.otherLags) adoptedAny = true;
      markersHeldChanged = r.heldChanged;
    }
    // 0.607.0: the file is behind our icons (it lost some to a stale copy):
    // write, even if nothing else of ours changed, so the repair reaches it.
    if (iconRewrite) adoptedAny = true;
    this.repaintFolderIcons(iconRepaint);
    const all0 = this.settings as unknown as Record<string, unknown>;
    // Skip the data.json write entirely when only per-device churn changed — that's
    // the other half of the split: a reminder firing must not rewrite your hotkeys.
    const coreDirty = this.store.coreDirty(all0, curStr) || adoptedAny;
    const rev = Math.max(diskRev, this.lastSeenSettingsRev) + 1;
    if (coreDirty) (this.settings as unknown as Record<string, unknown>).settingsRev = rev;
    // 0.189.0: the per-device churn keys go to history.json (written only when they
    // actually changed), and data.json is written WITHOUT them. The guarded-merge
    // logic above still governs data.json's collision-protected keys.
    const all = this.settings as unknown as Record<string, unknown>;
    // 0.586.0: the drafts the file holds after this save — what the deletion
    // baseline must be. NOT the live map after the awaits below: a draft deleted
    // while this write is in flight is still in the file, and baselining
    // without it meant the next save recorded no deletion and took it back.
    let writtenDrafts = all.composerDrafts as Record<string, ComposerDraft> | undefined;
    // Isolated: history.json is per-device churn, so a failure there must never
    // block the (more important) data.json write that follows.
    try {
      await this.store.saveSplit(all);
    } catch (e) {
      console.warn("[Stashpad] history.json write failed — continuing with data.json.", e);
    }
    if (coreDirty) {
      const core: Record<string, unknown> = {};
      const moved = this.store.movedKeys(); // 0.378.0: history keys + config keys (when the folder is on)
      for (const [k, v] of Object.entries(all)) if (!moved.has(k)) core[k] = v;
      writtenDrafts = core.composerDrafts as Record<string, ComposerDraft> | undefined;
      await this.store.saveCore(core); // 0.349.0: atomic write (temp + rename) — an
      // interrupted save can no longer zero data.json.
      this.lastSeenSettingsRev = rev;
      // 0.600.3: saveCore now re-baselines from the text it wrote; marking `all`
      // here (live, possibly changed during the write) is what lost changes.
      this.scheduleSettingsBackup(core); // 0.341.0: device-local backup
    }
    this.snapshotSettingsBaseline(curStr);
    this.baselineDraftTimes = draftTimes(writtenDrafts);
    // 0.619.0: a folder went on or off the hold through this merge (another
    // device's marker or removal arrived): repaint every open view now. Quiet
    // saves (persistSettingsQuiet) run no listeners otherwise.
    if (markersHeldChanged) setSettings(this.settings, true);
  }

  async saveSettings(): Promise<void> {
    // 0.363.12: count + trace every call. A burst dedups to `settings:save (xN)`
    // in the trace (N = burst size), and the paired `settings:write {coalesced:N}`
    // shows how many of those collapsed into one disk write — so the render-storm
    // burst is legible even without catching the exact stall.
    this.savesSinceWrite++;
    this.trace("settings:save");
    await this.queueWrite();
    setSettings(this.settings);
    // 0.291.0 (perf): discovery filters on `importExcludePrefixes` — the third
    // input, alongside the vault file set and frontmatter. Drop the memo only
    // when THAT changed; a loud save happens on every toggle and tab switch,
    // and cooling the memo each time would hand the next `resolved` a full
    // vault walk again.
    this.dropFolderMemoIfPrefixesChanged();
    perf.enabled = !!this.settings.enablePerfProfiling;
    // 0.77.1: keep the registry's record of the local user current. The
    // registry is a recovery cache — recording here means a name/role/
    // department change is remembered (with rename history) even if the
    // _authors stubs are later deleted.
    const id = (this.settings.authorId ?? "").trim();
    if (id) {
      // silent: saveSettings fires on every keystroke of the settings name
      // field; a rename is recorded once on commit (see authorshipItems'
      // blur/Enter handler → authorRegistry.noteRename). 0.497.0
      this.authorRegistry.record({
        id,
        name: this.settings.authorName,
        role: this.settings.authorRole,
        department: this.settings.authorDepartment,
      }, { silent: true });
    }
    console.debug("[Stashpad] saveSettings", {
      shortcuts: this.settings.shortcuts,
      mod: this.settings.mod,
    });
  }

  /** Persist settings to disk WITHOUT firing the onSettingsChange listeners,
   *  so high-frequency writes (e.g. composer drafts) don't trigger re-renders
   *  that would steal focus from the textarea. */
  async persistSettingsQuiet(by = "?"): Promise<void> {
    // 0.363.12: trace quiet writes too (draft churn is a prime burst suspect).
    // 0.545.3 (diag, revived from dump-scroll-drafts-2026-09-15's 0.386.0): tag
    // each quiet write with its CALLER, so an on-device capture names which site
    // is storming data.json (the still-open mobile lag / force-quit write storm).
    this.savesSinceWrite++;
    this.trace("settings:write-quiet", { by });
    await this.queueWrite();
  }

  /** Stamp the active markdown file with Stashpad frontmatter (id, parent,
   *  created), only filling fields that are missing or blank. The file is
   *  presumed to already live inside a Stashpad folder; we don't move it.
   *
   *  - id: validated as a non-empty string with no whitespace; if missing or
   *    colliding with an existing note in the vault, a fresh id is generated
   *    and re-checked until unique.
   *  - parent: defaults to ROOT_ID (the home note) when missing or blank.
   *  - created: defaults to the file's ctime as ISO-8601 (matching the
   *    format used by createNoteUnder).
   */
  /** Scan every markdown file inside any discovered Stashpad folder
   *  and bring its frontmatter into a valid Stashpad shape:
   *    - id        → generated if missing, never overwritten if present
   *    - parent    → ROOT_ID if missing/empty, never overwritten otherwise;
   *                  never stamped on a Home (id __root__)
   *    - created   → file ctime if missing
   *
   *  This is the batch version of the adopt command, except it also
   *  picks up files that were dropped into a Stashpad folder without
   *  ever being adopted. Files that are already valid Stashpad notes
   *  are skipped (the scan reports zero work for them).
   */
  async fixOrphanParents(): Promise<void> {
    const stashpadFolders = new Set(this.discoverStashpadFolders());
    if (stashpadFolders.size === 0) {
      notify("No Stashpad folders found.");
      return;
    }

    // Collect every used id across the vault so generated ids don't
    // collide. Built once for the whole batch.
    const usedIds = new Set<string>();
    const allMd = this.app.vault.getMarkdownFiles();
    for (const f of allMd) {
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as
        | { id?: unknown } | undefined;
      const id = readId(fm?.id)?.trim() ?? "";   // 0.527.1
      if (id) usedIds.add(id);
    }

    const { newId } = await import("./id-service");
    const pickFreshId = (): string => {
      for (let i = 0; i < 100; i++) {
        const c = newId();
        if (!usedIds.has(c)) { usedIds.add(c); return c; }
      }
      for (let len = 8; len <= 16; len += 2) {
        const c = newId(len);
        if (!usedIds.has(c)) { usedIds.add(c); return c; }
      }
      throw new Error("Could not generate a unique id");
    };

    interface Plan { file: TFile; addId: boolean; addParent: boolean; addCreated: boolean; }
    const plan: Plan[] = [];
    for (const f of allMd) {
      const dir = f.parent?.path?.replace(/\/+$/, "") ?? "";
      if (!stashpadFolders.has(dir)) continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as
        | { id?: unknown; parent?: unknown; created?: unknown } | undefined;
      // 0.527.0: readId — a bare all-digit id (YAML number) IS an id. With
      // typeof it read as missing and a fresh id was minted over it, orphaning
      // every child whose `parent` still named the old one.
      const idStr = readId(fm?.id)?.trim() ?? "";
      const p = fm?.parent;
      const hasParent = typeof p === "string" ? p.trim() !== "" : (p !== undefined && p !== null);
      const hasCreated = hasFmValue(fm?.created);   // 0.527.1: a number counts
      const addId = !idStr;
      // 0.523.3: a Home's `parent: null` is canonical, not an orphan (see
      // fixOrphanParentForFile).
      const addParent = !hasParent && idStr !== ROOT_ID;
      const addCreated = !hasCreated;
      if (!addId && !addParent && !addCreated) continue;
      plan.push({ file: f, addId, addParent, addCreated });
    }

    if (plan.length === 0) {
      notify("Nothing to fix — every note in a Stashpad folder already has id + parent + created.");
      return;
    }

    let fixed = 0;
    let failed = 0;
    // Kept so the notification can offer a jump to what was adopted.
    const fixedFiles: TFile[] = [];
    const log = this.newLog();
    for (const item of plan) {
      try {
        let stampedId: string | undefined;
        await this.app.fileManager.processFrontMatter(item.file, (m) => {
          if (item.addId) {
            const cur = readId(m.id)?.trim() ?? "";   // 0.527.0: number ids count
            if (!cur) { stampedId = pickFreshId(); m.id = stampedId; }
          }
          if (item.addParent) {
            const cur = m.parent;
            const set = typeof cur === "string" ? cur.trim() !== "" : (cur !== undefined && cur !== null);
            const isHome = typeof m.id === "string" && m.id.trim() === ROOT_ID;
            if (!set && !isHome) m.parent = ROOT_ID;
          }
          if (item.addCreated) {
            if (!hasFmValue(m.created)) m.created = new Date(item.file.stat.ctime).toISOString();
          }
        });
        const fmAfter = this.app.metadataCache.getFileCache(item.file)?.frontmatter as
          | { id?: string } | undefined;
        const id = stampedId ?? fmAfter?.id ?? "";
        if (id) {
          await log.append({
            type: "parent_change", id,
            payload: { from: null, to: ROOT_ID, reason: "orphan_fix", path: item.file.path,
              addedId: item.addId, addedParent: item.addParent, addedCreated: item.addCreated },
          });
        }
        fixed++;
        fixedFiles.push(item.file);
      } catch (e) {
        console.warn("Stashpad: orphan fix failed for", item.file.path, e);
        failed++;
      }
    }
    const tail = failed ? ` (${failed} failed — see console)` : "";
    this.notifications.show({
      message: `Fixed ${fixed} note${fixed === 1 ? "" : "s"} in Stashpad folders${tail}.`,
      kind: failed ? "warning" : "success",
      category: "import",
      affectedPaths: fixedFiles.map((f) => f.path),
      open: this.adoptionOpenTarget(fixedFiles),
    });
  }

  async adoptNote(file: TFile): Promise<void> {
    const { newId, readId } = await import("./id-service");

    // Refuse to touch a note that is already a managed note. Adoption exists for
    // files that are NOT Stashpad notes yet - it mints a fresh id and backfills
    // frontmatter - so running it over one that already has an identity is
    // destructive by definition: the new id orphans every child pointing at the
    // old one.
    //
    // This is the belt to suspendFor's braces. Suspension stops the watcher
    // firing during an import; this stops adoption doing damage even if it does
    // fire - from a sync, a script, a future caller, or a version where the
    // suspension is missed.
    const pre = this.app.metadataCache.getFileCache(file)?.frontmatter as
      | { id?: unknown; parent?: unknown; stashpadAppId?: unknown } | undefined;
    // A note the Stashpad-app importer placed. It carries its own id and parent
    // links, and its source id is the thing a re-import matches on.
    if (typeof pre?.stashpadAppId === "string" && pre.stashpadAppId.trim()) return;
    // Or simply a complete note: a usable id AND a parent field present. There
    // is nothing for adoption to add, so there is no reason to risk it.
    const preId = readId(pre?.id)?.trim() ?? "";
    if (preId && !/\s/.test(preId) && pre?.parent !== undefined) return;
    // Build the set of currently-used ids by reading the metadataCache
    // frontmatter for every markdown file in the vault. Cheap — the cache
    // is already populated; we just inspect it.
    const usedIds = new Set<string>();
    for (const f of this.app.vault.getMarkdownFiles()) {
      if (f.path === file.path) continue;
      const fm = this.app.metadataCache.getFileCache(f)?.frontmatter as
        | { id?: unknown } | undefined;
      // readId, not typeof: an id YAML turned into a number is still taken.
      const id = readId(fm?.id)?.trim() ?? "";
      if (id) usedIds.add(id);
    }

    // Pick a fresh id that doesn't collide. newId() pulls from a 32-char
    // alphabet at length 6 → ~1 billion possibilities, so collisions are
    // rare; the loop is just defensive.
    const pickFreshId = (): string => {
      for (let i = 0; i < 50; i++) {
        const candidate = newId();
        if (!usedIds.has(candidate)) return candidate;
      }
      // Fall back to a longer id if we somehow can't find a free 6-char one.
      for (let len = 8; len <= 16; len += 2) {
        const candidate = newId(len);
        if (!usedIds.has(candidate)) return candidate;
      }
      throw new Error("Could not generate a unique id");
    };

    let added: string[] = [];
    let kept: string[] = [];
    try {
      await this.app.fileManager.processFrontMatter(file, (fm) => {
        // id: must be a non-empty string, no whitespace.
        // THE damage point. A note whose id YAML read back as a NUMBER -
        // 489944 rather than "489944" - failed this check, was treated as
        // unidentified, and had a fresh id minted, orphaning every child that
        // pointed at the old one. readId recognises it, so the note keeps its
        // identity and its children keep their parent.
        const existingId = readId(fm.id)?.trim() ?? "";
        if (!existingId || /\s/.test(existingId) || usedIds.has(existingId)) {
          fm.id = pickFreshId();
          added.push("id");
        } else {
          kept.push("id");
        }
        // parent: missing/blank → ROOT_ID. (null is an explicit, valid value
        // meaning "directly under root" in some legacy notes — we treat it
        // the same as ROOT_ID for new adoptions.)
        const hasParent = fm.parent !== undefined && fm.parent !== null && String(fm.parent).trim() !== "";
        if (!hasParent) {
          fm.parent = ROOT_ID;
          added.push("parent");
        } else {
          kept.push("parent");
        }
        // created: missing/blank → file's ctime as ISO string.
        const hasCreated = hasFmValue(fm.created);   // 0.527.1: a number counts
        if (!hasCreated) {
          fm.created = new Date(file.stat.ctime).toISOString();
          added.push("created");
        } else {
          kept.push("created");
        }
      });
    } catch (e) {
      notify(`Adopt failed: ${(e as Error).message}`);
      return;
    }

    // Append the id to the filename if it's not already there. Stashpad's
    // own creator emits "<slug>-<id>.md"; matching that lets parseIdFromFilename
    // recover the id from the path even before the metadataCache parses.
    let renamed = false;
    try {
      const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
        | { id?: string } | undefined;
      const id = typeof fm?.id === "string" ? fm.id.trim() : "";
      if (id && file.basename && !file.basename.endsWith(`-${id}`)) {
        const newPath = `${file.parent ? file.parent.path + "/" : ""}${file.basename}-${id}.md`;
        if (!(await this.app.vault.adapter.exists(newPath))) {
          await this.app.fileManager.renameFile(file, newPath);
          renamed = true;
        }
      }
    } catch (e) {
      console.warn("Stashpad: adopt rename failed", e);
    }

    if (added.length === 0 && !renamed) {
      notify(`Already a Stashpad note (${kept.join(", ")} present).`);
      return;
    }
    const parts: string[] = [];
    if (added.length) parts.push(`added: ${added.join(", ")}`);
    if (renamed) parts.push("renamed with id");
    this.notifications.show({
      message: `Adopted \`${file.basename}\` into Stashpad — ${parts.join("; ")}.`,
      kind: "success",
      category: "import",
      folder: file.parent?.path?.replace(/\/+$/, "") ?? undefined,
      affectedPaths: [file.path],
      open: this.adoptionOpenTarget([file]),
    });
    // Nudge any open Stashpad views to re-pick up the file. The metadataCache
    // change will trigger their tree rebuild on its own; this is just for the
    // log.
    try {
      const log = this.newLog();
      const fmAfter = this.app.metadataCache.getFileCache(file)?.frontmatter as
        | { id?: string; parent?: string | null } | undefined;
      const id = fmAfter?.id ?? "";
      if (id) {
        await log.append({
          type: "create", id,
          payload: { path: file.path, parent: fmAfter?.parent ?? ROOT_ID, source: "adopt", added },
        });
      }
    } catch { /* ignore */ }
  }
}

/** Coerce drafts state into the new flat shape: Record<folder, string>.
 *  Tolerates missing/wrong types and the old per-focusId nested shape. */
/** Build the unified bindings map. Priority: explicit `bindings` from disk
 *  (validated), then migration from legacy `shortcuts` + `mod`, then
 *  built-in defaults from COMMAND_META. */
function mergeBindings(
  raw: any,
  legacyShortcuts: any,
  legacyMod: any,
): CommandBindingMap {
  const out = buildDefaultBindings();
  // Migrate from legacy first; explicit `bindings` from disk wins below.
  // CRITICAL: only overwrite the default with a NON-EMPTY legacy value.
  // An older settings.json that saved split:"" or copyOutline:"" would
  // otherwise blank out our new defaults on every plugin load.
  for (const m of COMMAND_META) {
    const legacy = legacyShortcuts && typeof legacyShortcuts[m.id] === "string"
      ? legacyShortcuts[m.id]
      : (legacyMod && typeof legacyMod[m.id] === "string" ? legacyMod[m.id] : null);
    if (legacy != null && legacy !== "") out[m.id].primary = legacy;
  }
  if (raw && typeof raw === "object") {
    for (const m of COMMAND_META) {
      let r = raw[m.id];
      // 0.266.1: coerce a BARE STRING binding into the object shape.
      //
      // Found in a real data.json: `move: "Q"` while every other entry was
      // `{primary, secondary, …}`. `matchBinding` destructures `.primary`, so
      // a string yields undefined and the command fires on NOTHING — not the
      // old key, not the new one. It reads as "something hijacked my shortcut"
      // when in fact nothing is listening at all.
      //
      // Skipping it (the previous behaviour) silently reverted the user's
      // choice to the default instead, which is its own quiet wrongness.
      // Coercing keeps what they picked AND makes it work.
      if (typeof r === "string") r = { primary: r, secondary: "", preferRight: false, useBoth: false };
      if (!r || typeof r !== "object") continue;
      out[m.id] = {
        primary: typeof r.primary === "string" ? r.primary : out[m.id].primary,
        secondary: typeof r.secondary === "string" ? r.secondary : "",
        preferRight: !!r.preferRight,
        // 0.73.8: persist `useBoth` across reloads. Missing here meant
        // the settings UI checkbox kept saving the value, but
        // mergeBindings dropped it on the way back in, so reload
        // always reset it to undefined → unchecked.
        useBoth: !!r.useBoth,
      };
    }
  }
  // 0.91.3: one-time upgrade to a NEW default secondary/useBoth (e.g.
  // toggleComplete gaining "X" + both-active). Only applies when the saved
  // binding is the UNTOUCHED old default — same primary, no secondary, not
  // useBoth — so a user who deliberately cleared/changed it is never clobbered.
  for (const m of COMMAND_META) {
    if (!m.defaultSecondary && !m.defaultUseBoth) continue;
    const b = out[m.id];
    if (b.primary === m.defaultPrimary && !b.secondary && !b.useBoth) {
      b.secondary = m.defaultSecondary ?? "";
      b.useBoth = !!m.defaultUseBoth;
    }
  }
  return out;
}

/** 0.319.0: validate the id-keyed draft map and fold LEGACY per-folder strings
 *  in as `legacy:<folder>` entries (skipped when an entry with the same folder +
 *  text already exists, e.g. after a partial sync). */
/** `missingTime` stands in for a missing created/modified. Load uses now; the
 *  0.586.0 sync merges pass 0, so a malformed or legacy draft with no time
 *  ranks OLDEST instead of beating every edit and deletion record each merge. */
function normalizeComposerDrafts(raw: any, legacy: Record<string, string>, missingTime?: number): Record<string, ComposerDraft> {
  const out: Record<string, ComposerDraft> = {};
  if (raw && typeof raw === "object") {
    for (const [id, v] of Object.entries(raw as Record<string, any>)) {
      if (!v || typeof v !== "object" || typeof v.folder !== "string" || typeof v.text !== "string") continue;
      const kind: "new" | "edit" = v.kind === "edit" && v.edit && typeof v.edit.id === "string" ? "edit" : "new";
      out[id] = {
        id, folder: v.folder, text: v.text,
        created: typeof v.created === "number" ? v.created : (missingTime ?? Date.now()),
        modified: typeof v.modified === "number" ? v.modified : (missingTime ?? Date.now()),
        device: typeof v.device === "string" ? v.device : "unknown",
        kind,
        ...(kind === "edit" ? { edit: { id: String(v.edit.id), path: String(v.edit.path ?? ""), title: String(v.edit.title ?? ""), openMd: String(v.edit.openMd ?? "") } } : {}),
        replyTo: v.replyTo && typeof v.replyTo === "object" && typeof v.replyTo.path === "string"
          ? { id: String(v.replyTo.id ?? ""), title: String(v.replyTo.title ?? ""), path: v.replyTo.path } : null,
        // 0.573.3: keep where the draft was composed (0.484.2). It was dropped
        // here, so "under <note>" and loading back to it were lost on reload.
        ...(v.origin && typeof v.origin === "object" && typeof v.origin.id === "string"
          ? { origin: { id: v.origin.id, title: String(v.origin.title ?? "") } }
          : v.origin === null ? { origin: null } : {}),
      };
    }
  }
  for (const [folder, text] of Object.entries(legacy)) {
    if (!text || !text.trim()) continue;
    if (Object.values(out).some((d) => d.folder === folder && d.text === text)) continue;
    const id = `legacy:${folder}`;
    const now = Date.now();
    out[id] = { id, folder, text, created: now, modified: now, device: "legacy", kind: "new", replyTo: null };
  }
  return out;
}

function normalizeDrafts(raw: any): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [folder, val] of Object.entries(raw)) {
    if (typeof val === "string") {
      out[folder] = val;
    } else if (val && typeof val === "object") {
      // Old shape: collapse nested {focusId: text} → first non-empty text.
      for (const v of Object.values(val as any)) {
        if (typeof v === "string" && v.length > 0) { out[folder] = v; break; }
      }
    }
  }
  return out;
}

/** 0.79.4 / 0.80.1: destination chooser for the Import command. Lists the
 *  Stashpad folders with the current/active one first; picking one opens
 *  the OS file picker into that folder and imports the chosen files. */
interface ImportTarget { label: string; folder: string; current?: boolean }
class ImportTargetModal extends SuggestModal<ImportTarget> {
  constructor(
    app: import("obsidian").App,
    private def: string,
    private folders: string[],
    private onPick: (folder: string) => void,
  ) {
    super(app);
    this.setPlaceholder("Choose a Stashpad folder to import into…");
  }
  getSuggestions(query: string): ImportTarget[] {
    // Current folder first, then the rest (deduped), filtered by query.
    // 0.494.0: Sift (docs/sift.md) instead of a single substring.
    const ordered = [this.def, ...this.folders.filter((f) => f !== this.def)];
    return ordered
      .filter((f) => siftMatch(query, f))
      .map((f) => ({ label: f, folder: f, current: f === this.def }));
  }
  renderSuggestion(item: ImportTarget, el: HTMLElement): void {
    el.createDiv({ text: item.label });
    if (item.current) {
      el.createDiv({ cls: "stashpad-suggest-note", text: "current" });
      el.addClass("is-pinned-import-target");
    }
  }
  onChooseSuggestion(item: ImportTarget): void { this.onPick(item.folder); }
}

/** Picker for the "Decrypt a folder bundle…" command (gap 4): lists every raw-folder
 *  `.stashenc` bundle in the vault so you can decrypt one without finding it manually. */
class FolderBundleSuggest extends SuggestModal<{ folder: string; blobPath: string }> {
  constructor(
    app: import("obsidian").App,
    private bundles: { folder: string; blobPath: string }[],
    private onPick: (b: { folder: string; blobPath: string }) => void,
  ) {
    super(app);
    this.setPlaceholder("Choose an encrypted folder bundle to decrypt…");
  }
  getSuggestions(query: string): { folder: string; blobPath: string }[] {
    // 0.494.0: Sift (docs/sift.md) instead of a single substring.
    return this.bundles.filter((b) => siftMatch(query, b.folder));
  }
  renderSuggestion(item: { folder: string; blobPath: string }, el: HTMLElement): void {
    el.createDiv({ text: item.folder || "(vault root)" });
    el.createDiv({ cls: "stashpad-suggest-note", text: item.blobPath });
  }
  onChooseSuggestion(item: { folder: string; blobPath: string }): void { this.onPick(item); }
}

/** 0.322.1: a one-field name prompt (saved views). */
/** 0.499.0: fuzzy picker over registry authors (adopt identity / merge target). */
class AuthorSuggestModal extends FuzzySuggestModal<AuthorRecord> {
  constructor(app: App, placeholder: string, private authors: AuthorRecord[], private onPick: (a: AuthorRecord) => void) {
    super(app);
    this.setPlaceholder(placeholder);
  }
  getItems(): AuthorRecord[] { return this.authors; }
  getItemText(a: AuthorRecord): string {
    const bits = [a.name || "(unnamed)"];
    if (a.role) bits.push(a.role);
    if (a.department) bits.push(a.department);
    bits.push(a.id);
    return bits.join(" ");
  }
  onChooseItem(a: AuthorRecord): void { this.onPick(a); }
}

/** 0.501.0: fuzzy picker over bot authors + a "custom" entry. */
class BotPickerModal extends FuzzySuggestModal<BotDef> {
  constructor(app: App, private items: BotDef[], private onPick: (b: BotDef) => void) {
    super(app);
    this.setPlaceholder("Attribute to which AI?");
  }
  getItems(): BotDef[] { return this.items; }
  getItemText(b: BotDef): string { return b.name; }
  onChooseItem(b: BotDef): void { this.onPick(b); }
}

class NamePromptModal extends Modal {
  constructor(app: App, private title: string, private label: string, private initial: string, private onSubmit: (name: string) => void) { super(app); }
  onOpen(): void {
    this.titleEl.setText(this.title);
    let value = this.initial;
    const setting = new Setting(this.contentEl).setName(this.label);
    setting.addText((t) => { t.setValue(this.initial).onChange((v) => { value = v; }); t.inputEl.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); this.onSubmit(value); this.close(); } }); window.setTimeout(() => { t.inputEl.focus(); t.inputEl.select(); }, 0); });
    new Setting(this.contentEl).addButton((b) => b.setButtonText("Save").setCta().onClick(() => { this.onSubmit(value); this.close(); }));
  }
  onClose(): void { this.contentEl.empty(); }
}
