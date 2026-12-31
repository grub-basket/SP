import { READABLE_ABOUT, READABLE_TITLE, renderReadableSection } from "./readable/section";
import { PHONE_BAR_DEFAULT, PHONE_BARS_DEFAULT, DOUBLE_CLICK_DEFAULT, DOUBLE_CLICK_NONE, DOUBLE_CLICK_ACTIONS, doubleClickActionFor, type PhoneBarDef } from "./note-actions";
import { defaultPhoneBars, phoneBarBlocked, phoneBarIcon, phoneBarItem, phoneBarItems, type PhoneBarPlace } from "./phone-bar";
import { App, Menu, Modal, Notice, Platform, PluginSettingTab, Setting, SettingPage, setIcon, type SettingDefinitionItem } from "obsidian";
import { notify } from "./notify";
import { confirmClearHistory } from "./draft-history-modal";

/** Platform-correct OS file-manager name for button/notice labels. */
function osFileManagerName(): string {
  return Platform.isMacOS ? "Finder" : Platform.isWin ? "File Explorer" : "file manager";
}
import { buildJdIndexPreview, buildJdIndexNotes, scanForJdNotes, JdBuildConfirmModal, buildJdPreviewNotice } from "./index-builder";
import { FolderSuggest } from "./folder-suggest";
import { nestBlockMessage, rootRedirectName } from "./nest-guard";
import { clearEncryptionPending, encryptPendingFolder } from "./folder-encryption-move";
import { keySavePending, pendingKeyFolders, secureKeyFoldersForRemoval, type SecureMarker } from "./secure-folder-rules";
import { openSaveRecoveryKey, confirmSkipRecoveryKey } from "./secure-key-reminder";
import { openMakeRecoveryKey, openSecureOwnPassword } from "./secure-own-password";
import { openContinueSecureRekey, openRemoveSecureOldCopy, openReplaceSecureKey } from "./secure-replace-key";
import { openOldCopyAsFolder } from "./secure-old-copy-open";
import { openSplitFolder, openPutBackParked, hasParkedFiles } from "./locked-split";
import { openCleanUpLeftovers, hasLeftoverHints, leftoversForRemoval, removalLeftoverWords, trashLeftoversForRemoval } from "./locked-leftovers";
import { keptWaitingWords } from "./kept-settings";
import { freshPartsWords } from "./locked-leftover-rules";
import { SECURE_NOTE_EXT } from "./secure-note-format";
import { changedCopiesIn, hasConvertJournal, openConvertFolder, openFinishConvert, openUnlockChanged } from "./secure-convert-run";
import { CONVERT_OLD_DIR } from "./secure-convert";
import { OLD_BUNDLES_DIR } from "./locked-group";
import { SECURE_OLD_KEY_DIR } from "./secure-rekey";
import { openForgetKey, openGoBack, openSetFolderRecovery, settleMissingKey, suggestRecovery } from "./key-backup-modals";
import { unlockSavedChoice } from "./unlock-saved-choice";
import { secureRecolorSummary } from "./secure-note-state";
import { StringSuggest, vaultTagEntries, vaultExtensionEntries, timezoneNames, CALLOUT_TYPES } from "./input-suggest";
import { siftRank } from "./suggest-match";
import { isValidConfigFolder } from "./config-layout";
import { IconSuggest } from "./icon-suggest";
import { CommandSuggest } from "./command-suggest";
import { QUICK_REACTIONS, firstEmojiForQuery, searchEmoji } from "./reactions";
import type StashpadPlugin from "./main";
import { type ComposerDraft, RESERVED_FRONTMATTER, type ViewMode } from "./types";
import { type SplitMode } from "./view-helpers";
import { NOTE_ACTION_CATALOG, BUTTON_ACTION_CATALOG, CONTEXT_EXTRA_ACTIONS, noteAction, defaultContextOrder, CONTEXT_LEAF_IDS, DEFAULT_CONTEXT_SUBMENUS, DEFAULT_ROW_BUTTONS, DEFAULT_MOBILE_ROW_BUTTONS, rowButtonsFor, QUICK_MENU_EXTRA_IDS, reachableMenuIds, ZAP_ACTIONS, ZAP_ADDABLE, ZAP_DEFAULT_ORDER, DEFAULT_ZAP_SUBMENUS, DEVICE_LIMITED_ACTIONS, cleanMenuPlatforms, type MenuPlatform, type NoteActionDef } from "./note-actions";
import { CommandPickModal } from "./command-pick";
import { guessCommandIcon } from "./icon-guess";
import { LogModal, ColorPickerModal, NotificationHistoryModal, EncryptionPasswordModal, RecoveryKeyModal, TypeToConfirmModal, ConfirmModal, SnippetEditModal, SnippetImportModal } from "./modals";
import { formatTimeChip } from "./time-words";
import { showReading } from "./typed-reading-line";
import { editedText, saveListOnLeave, saveOnLeave, saveTyped, saveUsable } from "./save-on-leave";
import { movedRow, withRow, withoutRow } from "./live-list";
import { parseAdjusts, parseCallout, parseCompanions, parseExportSubfolder, parseExtList, parseFolders, parseImportSubfolder, parsePause, parsePrefixes, parseTagList, parseTimes, parseWordLines, readAdjusts, readCallout, readCompanions, readExtList, readFolders, readPause, readPrefixes, readSubfolder, readTagList, readTimes, readTimezone, type SubfolderTyped } from "./typed-settings";
import { makeSnippet } from "./snippets";
import { TOOLBAR_PLATFORM_LABELS, TOOLBAR_PLATFORM_SHORT, readToolbarPlatform, resolveToolbarButtons, type ToolbarButtonConfig } from "./formatting-toolbar";
import { CATEGORY_LABELS, type NotificationCategory } from "./notifications";
import { startHotkeyRecording, prettifyChord } from "./hotkey-recorder";
import { DEFAULT_STOPWORDS, DATE_PREFIX_SEPS, formatDatePrefix, type DatePrefixSep } from "./slug-service";
import { newId } from "./id-service";
import { COPY_TS_MODIFIER_ORDER, type CopyTsModifier, parseModifierTokens, serializeModifierTokens, copyTimestampStatus, humanCombo } from "./view-keys";
import { formatDateTime } from "./format";
import { type EncryptionConfig, defaultEncryptionConfig } from "./encryption-service";
import { getActiveView } from "./active-view";
import { DEFAULT_REBLUR_SECONDS, REBLUR_SECONDS_CHOICES, reblurChoiceLabel, reblurDelayMs } from "./obscure-reblur";
import { IDLE_LOCK_CHOICES, idleLimitMin } from "./secure-idle";
import {
  activeChords, SECURE_HELP_HONEST, SECURE_HELP_INTRO, SECURE_HELP_NOT_YET, SECURE_HELP_START, SECURE_HELP_WORKS,
  SECURE_KEY_COMMANDS, SECURE_TAB_KEY_COMMANDS,
} from "./secure-help";

export interface ShortcutMap {
  move: string;        // M  — move selection via picker
  pickMove: string;    // O  — move via in-list arrow nav
  merge: string;       // &
  copy: string;        // C
  copyTree: string;    // Y
  openEditor: string;  // E  — open in regular Obsidian markdown tab
  openTab: string;     // T  — open in a new Stashpad tab
  split: string;       // (empty by default) — split selected note into two
  edit: string;        // E — edit selected note in the in-app editor
  editParent: string;  // Shift+E — edit the focused parent note in the in-app editor
  copyOutline: string; // (empty by default) — copy selection as nested embed outline
}

export interface ModShortcuts {
  toggleSplit: string;      // e.g. "Mod+/"
  pickDestination: string;  // "Mod+D"
  search: string;           // "Mod+F"
  delete: string;           // "Mod+Backspace"
  undo: string;             // "Mod+Z"
  redo: string;             // "Mod+Shift+Z"
  toggleComplete: string;   // "Mod+Enter"
  moveUp: string;           // "Mod+ArrowUp"
  moveDown: string;         // "Mod+ArrowDown"
  moveToTop: string;        // "Mod+Shift+ArrowUp"
  moveToBottom: string;     // "Mod+Shift+ArrowDown"
  outdent: string;          // "Mod+[" — re-parent selection to its grandparent
  setColor: string;         // "Shift+:" — open color picker for selection
  focusList: string;        // "Mod+Shift+L" — move focus from the composer into the list
  toggleObscured: string;   // "" — blur/unblur the selection (visual only)
}

/** All keyboard-bindable commands, in display order. The labels and
 *  descriptions live in COMMAND_META below. */
export type CommandId =
  | "move" | "pickMove" | "merge" | "copy" | "copyTree" | "copyLink" | "openEditor" | "openTab"
  | "split" | "edit" | "editParent" | "editInComposer" | "copyOutline"
  | "toggleSplit" | "pickDestination" | "search" | "searchInParent" | "findInList" | "delete" | "undo" | "redo"
  | "toggleComplete" | "moveUp" | "moveDown" | "moveToTop" | "moveToBottom"
  | "outdent" | "setColor"
  | "clone" | "forkNote" | "insertTemplate"
  | "toggleExpand" | "expandAll" | "collapseAll"
  | "exportStash" | "importStash" | "pickFolder"
  | "cloneStashpadTab" | "selectAll" | "copyCodeBlock" | "copyLinks"
  | "swapWithParent"
  | "togglePin" | "listPin" | "listPinBottom"
  | "previewNote" | "previewHome"
  | "toggleTask" | "addToFocus" | "setDue" | "openAllTasks" | "reply"
  | "jumpToTop" | "jumpToBottom"
  | "lockSelection" | "unlockAll" | "moveToArchive" | "encryptDelete"
  | "copyNotes" | "cutNotes" | "pasteNotes"
  | "copyForOtherVault" | "cutForOtherVault"
  | "commandPalette"
  | "focusList"
  | "attributeBot"
  | "toggleObscured"
  | "lockSecureFolder";

/** Per-command bindings: up to two chord strings ("S" or "Mod+Enter").
 *  When BOTH are set, `preferRight` decides which actually fires. */
export interface CommandBinding {
  primary: string;
  secondary: string;
  preferRight: boolean;
  /** When true, BOTH `primary` and `secondary` fire — `preferRight` is
   *  ignored. Lets users bind two simultaneously-active chords for a
   *  command (e.g. "Mod+Enter" + "T") instead of having to pick one.
   *  0.59.1. */
  useBoth?: boolean;
}
export type CommandBindingMap = Record<CommandId, CommandBinding>;

export interface CommandMeta {
  id: CommandId;
  label: string;
  desc: string;
  /** Default primary chord — what users get on a fresh install. */
  defaultPrimary: string;
  /** Optional default SECONDARY chord. When set alongside defaultUseBoth,
   *  a fresh install gets two simultaneously-active chords for the command. */
  defaultSecondary?: string;
  /** When true, the default binding has BOTH chords active (useBoth). */
  defaultUseBoth?: boolean;
}

export const COMMAND_META: CommandMeta[] = [
  { id: "move",            label: "Move (picker)",                 desc: "Open a fuzzy picker to choose the new parent.",                                          defaultPrimary: "M" },
  { id: "pickMove",        label: "Move (in-list)",                desc: "Highlight a note in the list with arrows; Enter sets it as parent.",                     defaultPrimary: "O" },
  { id: "merge",           label: "Merge",                         desc: "Concatenate selected notes into the oldest one.",                                        defaultPrimary: "&" },
  { id: "copy",            label: "Copy",                          desc: "Copy selected note bodies to clipboard.",                                                defaultPrimary: "C" },
  { id: "copyTree",        label: "Copy tree",                     desc: "Copy the selected note(s) + everything nested under them, indented. For the note you are currently inside, use the \"Copy focused subtree\" command.",                                     defaultPrimary: "Y" },
  { id: "copyLink",        label: "Copy Stashpad link",            desc: "Copy an obsidian://stashpad deep link to the cursor row (or first selected note) — click it anywhere to jump back. No default chord.", defaultPrimary: "" },
  { id: "openEditor",      label: "Open in Obsidian editor",       desc: "Open the cursor row (or focused note) in a regular Obsidian markdown tab.",              defaultPrimary: "Mod+Shift+E" },
  { id: "openTab",         label: "Open in new Stashpad tab",      desc: "Open the cursor row (or focused note) in a new Stashpad tab focused on it.",             defaultPrimary: "T" },
  { id: "split",           label: "Split note",                    desc: "Split the cursor row (or focused note) into two notes at a chosen line.",                defaultPrimary: "S" },
  { id: "edit",            label: "Edit note in Stashpad",         desc: "Edit the cursor row (or focused note) in Stashpad's own editor (with a Split toggle) instead of a full Obsidian tab.", defaultPrimary: "E" },
  { id: "editParent",      label: "Edit parent note in Stashpad",  desc: "Edit the focused parent note in Stashpad's own editor.",                                 defaultPrimary: "Shift+E" },
  { id: "editInComposer",  label: "Edit note in the composer",     desc: "Edit the cursor row (or focused note) in the COMPOSER — its text loads there so you can revise it inline; Send saves. Esc twice exits. No default chord — bind one here if you want it.", defaultPrimary: "" },
  { id: "copyOutline",     label: "Copy as outline",               desc: "Copy selection (or cursor row) as a nested ![[embed]] outline.",                         defaultPrimary: "L" },
  { id: "toggleSplit",     label: "Toggle split-on-newlines",      desc: "Default: Mod+/",                                                                          defaultPrimary: "Mod+/" },
  { id: "pickDestination", label: "Pick destination",              desc: "Default: Mod+D",                                                                          defaultPrimary: "Mod+D" },
  { id: "search",          label: "Search notes",                  desc: "Default: Mod+F",                                                                          defaultPrimary: "Mod+F" },
  { id: "searchInParent",  label: "Search in current parent",      desc: "Default: Mod+Alt+F (Mod+Shift+F is taken by Obsidian's global search).", defaultPrimary: "Mod+Alt+F" },
  { id: "findInList",      label: "Find in the current list",      desc: "Toggle the type-to-filter bar over the current list. Each search command keeps its own hotkey — the search-scope toggle button changes only what the search BUTTON runs, never these. No default chord.", defaultPrimary: "" },
  { id: "delete",          label: "Delete selection",              desc: "Default: Mod+Backspace",                                                                  defaultPrimary: "Mod+Backspace" },
  { id: "undo",            label: "Undo",                          desc: "Default: Mod+Z (Stashpad-only — won't fire while typing in the composer).",                defaultPrimary: "Mod+Z" },
  { id: "redo",            label: "Redo",                          desc: "Default: Mod+Shift+Z",                                                                    defaultPrimary: "Mod+Shift+Z" },
  { id: "toggleComplete",  label: "Toggle complete (strikethrough)", desc: "Default: Mod+Enter or X — marks selected/focused notes as complete (both chords active).", defaultPrimary: "Mod+Enter", defaultSecondary: "X", defaultUseBoth: true },
  { id: "moveUp",          label: "Move note up",                  desc: "Default: Mod+ArrowUp",                                                                    defaultPrimary: "Mod+ArrowUp" },
  { id: "moveDown",        label: "Move note down",                desc: "Default: Mod+ArrowDown",                                                                  defaultPrimary: "Mod+ArrowDown" },
  { id: "moveToTop",       label: "Move note to top",              desc: "Default: Mod+Shift+ArrowUp",                                                              defaultPrimary: "Mod+Shift+ArrowUp" },
  { id: "moveToBottom",    label: "Move note to bottom",           desc: "Default: Mod+Shift+ArrowDown",                                                            defaultPrimary: "Mod+Shift+ArrowDown" },
  { id: "outdent",         label: "Outdent (move to grandparent)", desc: "Default: Mod+[ — re-parents the selection one level up.",                                defaultPrimary: "Mod+[" },
  { id: "setColor",        label: "Set note color",                desc: "Default: Shift+: or ; — open the color picker for the selection (both chords active).",   defaultPrimary: "Shift+:", defaultSecondary: ";", defaultUseBoth: true },
  { id: "focusList",       label: "Focus the list",                desc: "Default: Mod+Shift+L — move keyboard focus out of the composer and onto the list, landing on the last note you had selected.", defaultPrimary: "Mod+Shift+L" },
  { id: "toggleObscured",  label: "Obscure / reveal note",          desc: "Blur the selected note(s) until tapped. VISUAL ONLY — the text stays in the file, in search and in the editor; this hides it from someone glancing at your screen, nothing more. For real privacy use a lockable or secure folder. No default chord.", defaultPrimary: "" },
  { id: "clone",           label: "Clone (duplicate / copy) selection", desc: "Default: Mod+Shift+D — clone selected notes (with their subtrees) as siblings.",   defaultPrimary: "Mod+Shift+D" },
  { id: "forkNote",        label: "Fork into a separate note (under a chosen parent)", desc: "Duplicate the cursor row (with its subtree) as a separate note and pick which parent it nests under. Distinct from \"Fork as a version\" (a draft within a sheet group). No default chord.", defaultPrimary: "" },
  { id: "insertTemplate",  label: "Insert template (clone an existing note)", desc: "Pick any note in this Stashpad; clone it (with subtree + attachments) into the current view, retimestamped.", defaultPrimary: "" },
  { id: "toggleExpand",    label: "Show more / show less — expand / collapse note body", desc: "Default: Shift+? or Alt+E — expand / collapse the body of the cursor row, the focused heading note, or every selected row (both chords active).", defaultPrimary: "Shift+?", defaultSecondary: "Alt+E", defaultUseBoth: true },
  { id: "expandAll",       label: "Expand all (show every note's full body)", desc: "Un-clamp every note in the current list at once.", defaultPrimary: "" },
  { id: "collapseAll",     label: "Collapse all (clamp every note's body)", desc: "Re-clamp every note in the current list at once.", defaultPrimary: "" },
  { id: "exportStash",     label: "Export selection…",             desc: "Open the export dialog for the selected subtree(s) — pick .stash / OKF / plain .zip and full/frontmatter/body content.", defaultPrimary: "" },
  { id: "importStash",     label: "Import .stash file",            desc: "Open the .stash bundle picker and import its notes into this Stashpad.",                  defaultPrimary: "" },
  { id: "pickFolder",      label: "Open / switch / create Stashpad folder", desc: "Default: Mod+S — opens the unified folder picker (reveal, switch, create, convert).", defaultPrimary: "Mod+S" },
  { id: "cloneStashpadTab",label: "Clone (duplicate / copy) this Stashpad tab", desc: "Open a second tab on the same folder + focus, mirroring the \"copy\" button in the focused-header actions.", defaultPrimary: "" },
  { id: "selectAll",       label: "Select all notes in view",      desc: "Default: Mod+A — adds every visible row to the selection.",                              defaultPrimary: "Mod+A" },
  { id: "copyCodeBlock",   label: "Copy code from codeblock",      desc: "Default: { — copy the contents of the cursor row's first codeblock (or pick one when multiple exist).", defaultPrimary: "{" },
  { id: "copyLinks",       label: "Copy link(s) from note",        desc: "Default: } — copy the first hyperlink in the cursor row's note (or pick one / copy all when several exist). Sibling of Copy code from codeblock.", defaultPrimary: "}" },
  { id: "swapWithParent",  label: "Swap with parent (ouroboros)",  desc: "Promote the cursor row above its current parent; the parent slides under it (carrying its other children). No default — bind in this tab.", defaultPrimary: "" },
  { id: "togglePin",       label: "Pin / unpin selected note",     desc: "Default: P — toggle the sidebar pin state of the cursor row (or focused note).", defaultPrimary: "P" },
  { id: "listPin",         label: "Pin / unpin to top of list",    desc: "Float the cursor row (or selection) to the TOP of its list — distinct from the sidebar pin. Pinned notes ignore the time filter. No default chord.", defaultPrimary: "" },
  { id: "listPinBottom",   label: "Pin / unpin to bottom of list", desc: "Float the cursor row (or selection) to the BOTTOM of its list. Pinned notes ignore the time filter. No default chord.", defaultPrimary: "" },
  { id: "previewNote",     label: "Preview selected note",         desc: "Default: Shift+Space — open the cursor row (or selection) in the note-preview viewer.", defaultPrimary: "Shift+Space" },
  { id: "previewHome",     label: "Preview home note",             desc: "Default: Alt+Shift+Space (Option+Shift+Space on macOS) — open the current list's home (focused) note in the note-preview viewer. (The old Mod+Shift+Space default collided with macOS / 1Password system shortcuts.)", defaultPrimary: "Alt+Shift+Space" },
  { id: "toggleTask",      label: "Toggle task (todo)",            desc: "Default: G — mark the selection (or cursor row) as a task / todo, or clear it. Tasks appear in the Tasks panel.", defaultPrimary: "G" },
  { id: "addToFocus",      label: "Add to / remove from Today (Focus)", desc: "No default — put the selection (or cursor row) on today's Focus list as tasks, or take it off when it's all there already. Open the list with \"Open Focus view\".", defaultPrimary: "" },
  { id: "reply",           label: "Reply to selection",            desc: "Default: R — start a reply to the cursor row (or selection): the composer's next send links back to it and shows a quote. Press R on another note to switch the reply target.", defaultPrimary: "R" },
  { id: "setDue",          label: "Set due date…",                 desc: "Default: D — open a date+time picker to set (or clear) the due date on the selection. Setting a due date also marks the note as a task.", defaultPrimary: "D" },
  { id: "openAllTasks",    label: "Open all tasks (aggregate view)", desc: "Default: Shift+T — open the aggregate “All tasks” view collecting tasks across every Stashpad folder.", defaultPrimary: "Shift+T" },
  { id: "jumpToTop",       label: "Jump to top of list",           desc: "Default: Home — move the cursor to the first note in the current list.", defaultPrimary: "Home" },
  { id: "jumpToBottom",    label: "Jump to bottom of list",        desc: "Default: End — move the cursor to the last note in the current list.", defaultPrimary: "End" },
  { id: "commandPalette",  label: "Command palette (Stashpad only)", desc: "Default: Mod+K — open a command palette listing only Stashpad's commands, with Sift search.", defaultPrimary: "Mod+K" },
  { id: "lockSelection",   label: "Encrypt (lock) selection",      desc: "Encrypt the selected note(s) + their children into a locked .stashenc bundle in place (prompts to unlock first if needed). No default chord.", defaultPrimary: "" },
  { id: "unlockAll",       label: "Decrypt (unlock) locked notes in view", desc: "Decrypt every locked stash shown in the current view back into place, skipping any that can't be read. No default chord.", defaultPrimary: "" },
  { id: "lockSecureFolder", label: "Lock this secure folder",     desc: "Lock the secure folder this tab shows: its notes close and its key is put away until you unlock it again. No default chord.", defaultPrimary: "" },
  { id: "moveToArchive",   label: "Move selection to archive", desc: "Move the selected note(s) into this folder's own archive subfolder (drops out of search; plaintext unless this folder encrypts its archive). Undoable. No default chord.", defaultPrimary: "" },
  { id: "encryptDelete",   label: "Encrypt & delete selection",     desc: "Send the selected note(s) to the encrypted trash (recoverable with your password, Ctrl/Cmd+Z undoable). No default chord.", defaultPrimary: "" },
  { id: "copyNotes",       label: "Copy notes (note clipboard)",    desc: "Copy the selected note(s) as NOTES: paste in the list to duplicate them (new ids), or anywhere else to paste their text. Skipped when text is highlighted (normal copy wins).", defaultPrimary: "Mod+C" },
  { id: "cutNotes",        label: "Cut notes",                      desc: "Cut the selected note(s): paste in the list to MOVE them, or in the composer to extract their text and delete the originals (undoable).", defaultPrimary: "Mod+X" },
  { id: "copyForOtherVault", label: "Copy for another vault",         desc: "Copy the selected note(s) AND prepare the cross-vault payload, so they can be pasted into a DIFFERENT vault. Slower than plain copy — it reads every note and attachment in the selection — which is why it is its own command.", defaultPrimary: "" },
  { id: "cutForOtherVault",  label: "Cut for another vault",          desc: "Cut the selected note(s) for a DIFFERENT vault. After the other vault confirms the paste, Stashpad offers to delete the originals here. Nothing is deleted until then.", defaultPrimary: "" },
  { id: "pasteNotes",      label: "Paste notes",                    desc: "Paste previously copied/cut notes at the cursor row (after it, same parent). Does nothing if the note clipboard is empty.", defaultPrimary: "Mod+V" },
  { id: "attributeBot",    label: "Attribute to AI (bot author)",   desc: "Pick an AI (Claude, ChatGPT, …) and add it as a contributor on the selection (or cursor row). Add author attribution from the right-click menu. No default chord.", defaultPrimary: "" },
];

export function buildDefaultBindings(): CommandBindingMap {
  const out: Partial<CommandBindingMap> = {};
  for (const m of COMMAND_META) {
    out[m.id] = {
      primary: m.defaultPrimary,
      secondary: m.defaultSecondary ?? "",
      preferRight: false,
      useBoth: !!m.defaultUseBoth,
    };
  }
  return out as CommandBindingMap;
}

// (0.143.0: SHOW_SHARING_UI + SHOW_FORGET_KEYCHAIN_BUTTON removed with the
// vault-wide sharing / device-keychain UI — encryption is strictly per-folder.)

/** Per-folder encryption/archive/trash preferences (per-folder overhaul, Phase A).
 *  Keyed by cleaned folder PATH in `StashpadSettings.folderEncPrefs`, matching the
 *  existing per-folder Record pattern (viewModes, colorAliases, …). The KEY MATERIAL
 *  lives in the synced keyfile (`FolderKeyEntry`); these are the user-facing TOGGLES
 *  that decide whether/what a folder encrypts. All optional → unset means "off"
 *  (plaintext), preserving current behavior for folders the user never touched.
 *
 *  The six "encrypt" flags are the 6-checkbox model: a content flag + a filename
 *  flag for each of folder / archive / trash. A filename flag is only meaningful
 *  when its content flag is on (the UI greys it out otherwise). */

/** 0.138.0: one watchlist entry — a subtree that WAS encrypted and is now
 *  plaintext. Per-SUBTREE (rootId) granularity: children ride with their root. */
export interface ReEncryptWatchEntry {
  folder: string;
  rootId: string;
  title: string;
  count: number;
  /** ISO timestamp of the unlock/restore that put it on the list. */
  unlockedAt: string;
  /** How it became plaintext: an ad-hoc unlock, or a restore from trash. */
  via: "unlock" | "restore";
  /** Dismissed by the user — lives in the "Removed from watchlist" section
   *  (recoverable) and is excluded from sweeps/nudges. */
  removed?: boolean;
  /** 0.648.0 (fix review 8): epoch ms until which the prune keeps this entry
   *  even if its notes aren't found in its folder yet: set when an unmerge's
   *  rollback or Undo moved the notes by a raw rename Obsidian may not have
   *  noticed (its file list still shows the old place). */
  holdUntil?: number;
  removedAt?: string;
  /** 0.139.0 (peek): per-note override of the auto-re-encrypt idle delay
   *  (minutes). Wins over the per-folder + global settings. 0 = off for this
   *  note; undefined = fall through to folder/global. */
  peekMin?: number;
}

/** 0.600.2: see `encryptionPendingFolders`. */
export interface EncryptionPendingFolder {
  /** Where the folder was before the move / rename. */
  from: string;
  /** ISO time it was unlocked and moved. */
  at: string;
  /** "moved" / "renamed" through Stashpad. */
  how: "moved" | "renamed";
  /** Locked notes that were unlocked for the move. */
  unlocked: number;
  /** Its encryption settings before (restored by "Encrypt again"). */
  prefs?: FolderEncPrefs;
}

export interface FolderEncPrefs {
  /** Folder is an archive (de-indexed from cross-folder search). Supersedes the
   *  legacy `archiveFolders[]` list over time; both honored during migration. */
  archive?: boolean;
  /** Per-folder trash destination: Stashpad's own `_deleted/` trash tab, or
   *  Obsidian's native `.trash`/system handling. Unset → global default. */
  trashHandling?: "stashpad" | "obsidian";
  encryptContent?: boolean;
  encryptFilenames?: boolean;
  archiveEncryptContent?: boolean;
  archiveEncryptFilenames?: boolean;
  trashEncryptContent?: boolean;
  trashEncryptFilenames?: boolean;
  /** 0.139.0 (peek): auto-re-encrypt this folder's unlocked notes after N idle
   *  minutes. Overrides the global `reEncryptAfterMin`; 0/undef = use global. */
  reEncryptAfterMin?: number;
  /** 0.617.0: this folder is a SECURE folder (docs: secure-folders-design.md),
   *  and `keyId` is the folder key it was created with (`StashKey.keyId`). Synced
   *  like the rest of these prefs, so another device knows the folder is secure
   *  before its notes arrive. Holds only the key id, never titles or the key.
   *  0.618.0: `keySaved` records whether the recovery key for THIS key id was
   *  saved (pasted back) or skipped on the §5 screen; while it's missing, the
   *  reminder runs (src/secure-key-reminder.ts). */
  secure?: SecureMarker;
  /** 0.636.0 (secure folders step 8, §10a): "Split into separate files" ran on
   *  this lockable folder, so new locks here write one sealed file per note
   *  (src/locked-group.ts) instead of one `.stashenc` bundle. Losing it (the
   *  settings merge, an older build) only means a new lock is written the old
   *  way: both kinds open, so a mixed folder is fine. */
  splitLocked?: boolean;
}

/** 0.558.0: one folded folder (see src/folder-fold.ts), keyed in
 *  `foldedFolders` by its OLD path. Old deep links redirect through it. */
export interface FoldRedirect {
  into: string;
  containerId: string;
  /** Only the ids that changed (an id clash in the destination). */
  idRemap?: Record<string, string>;
  shell: string;
  at: string;
}

export interface StashpadSettings {
  folder: string;
  /** True once the first-run welcome has been answered (including "Set up
   *  later" and dismissing it). Gates the modal so it asks exactly once —
   *  the other gate is "you have zero Stashpad folders". */
  onboardingAnswered: boolean;
  /** What they picked, for diagnostics only — nothing branches on it. */
  onboardingChoice: "later" | "fresh" | "demo" | null;
  /** The Stashpad folder most recently viewed. Ranked first in the folder
   *  switcher so the common "back to what I was doing" case is one keystroke. */
  lastUsedFolder: string;
  /** 0.221.0: most-recently-used Stashpad folders, newest first, capped. Backs
   *  the composer's quick-destination menu so the common "send this somewhere
   *  else" case is one tap instead of a full picker. */
  recentFolders: string[];
  importDropFolder: string;
  exportFolder: string;
  /** 0.79.1: auto-import files dropped directly into a Stashpad folder
   *  root. Markdown → Stashpad note (original archived to .archive);
   *  other files → a linking note + the file moved to _attachments. */
  autoImport: boolean;
  /** 0.79.14: when on, Stashpad's link autocomplete + file surfaces also
   *  honor Obsidian's "Excluded files" (userIgnoreFilters), so exclusions
   *  are managed in one place. `.edtz` is always excluded regardless. */
  inheritObsidianExclusions: boolean;
  /** 0.254.0: type `/` in the composer or the note editor to run a Stashpad
   *  command from a popup, instead of reaching for a chord or the palette. */
  slashCommands: boolean;
  /** 0.264.0: callout type used for link-preview blocks ("info", "quote",
   *  "abstract"…). Purely cosmetic — it picks the icon and colour Obsidian
   *  renders. */
  linkPreviewCallout: string;
  /** Politeness delay between link-preview fetches, ms. Applies to backfill
   *  most of all: a sweep over an archive is thousands of requests. */
  linkPreviewDelayMs: number;
  /** 0.265.0: fetch previews automatically for links in notes as they are
   *  saved, instead of only on an explicit command. OFF by default — it turns
   *  typing a URL into a network request and a note write. */
  linkPreviewAuto: boolean;
  /** Start preview callouts folded shut. Off by default: folding hides the
   *  description, which is the thing worth capturing. */
  linkPreviewCollapsed: boolean;
  /** 0.86.2: folder panel — fraction of height given to the Pinned section
   *  (the rest goes to Folders). Set by dragging the divider. 0.15–0.85. */
  folderPanelPinnedFraction: number;
  /** 0.95.1: folder-panel per-folder placement. Cleaned folder paths
   *  (trailing-slash-stripped). A folder is in at most one of these; toggling
   *  one clears it from the others. Pinned cluster at the top of the Folders
   *  list, downranked sink to a dimmed group at the bottom, hidden are removed
   *  from the list entirely (restorable from the panel's "Hidden" section or
   *  the settings window). */
  folderPanelPinned: string[];
  folderPanelDownranked: string[];
  folderPanelHidden: string[];
  /** 0.164.0: pin-order key for pinned FOLDERS, mirroring a note's `pinnedAt`
   *  frontmatter. Lets pinned folders interleave + drag-reorder with pinned notes
   *  in the Pinned section (one shared numeric order), and drives the pinned
   *  folders' order in the Folders section. Keyed by cleaned folder path; a
   *  missing entry is backfilled from the folder's position in `folderPanelPinned`. */
  folderPanelPinnedAt: Record<string, number>;
  /** 0.164.3: the WITHIN-GROUP order for the Pinned section's "group by folder"
   *  view — a separate store from `pinnedAt` so the two modes keep independent
   *  arrangements (switching modes never resets either). Keyed by folder path →
   *  an ordered list of item keys (`f:<folder>` for the folder itself, `n:<folder>:<id>`
   *  for a note). Items not listed sort after, by pin order; new pins append. */
  folderPanelGroupItemOrder: Record<string, string[]>;
  /** 0.95.1: how the folder-panel Pinned section orders its notes.
   *  "pin-order" (default) = flat list in pin order; "folder" = grouped under
   *  per-Stashpad headers. */
  folderPanelPinnedGrouping: "pin-order" | "folder" | "tabs";
  /** 0.81.1: opt-in performance profiling — accumulates render/read/write
   *  timing so the "Dump performance profile" command reports where the
   *  time goes on a slow vault. Off by default. */
  enablePerfProfiling: boolean;
  /** 0.108.2: opt-in local debug tracing — records structured diagnostic
   *  lines (e.g. tap coordinates vs resolved row) to an in-memory ring buffer
   *  you can copy from the Diagnostics tab. Purely local, no network, no file
   *  writes; a no-op when off. Ships dormant — never needs stripping for the
   *  store / pristine. */
  /** 0.272.0: ordered list of quick-action ids shown in the per-note star menu
   *  (a short, user-curated menu that sits before the full ⋮ menu). Empty hides
   *  the star button entirely. Ids are QUICK_ACTION keys. */
  quickMenuActions: string[];
  /** 0.320.0: extra star-menu entries that are ARBITRARY Obsidian command ids
   *  (beyond the catalog) — `{ commandId, label?, icon? }`. Appended after the
   *  catalog picks, in this order. */
  quickMenuCustom: { commandId: string; label?: string; icon?: string }[];
  /** 0.320.0: per-note action BUTTONS on the row (catalog ids or `cmd:<obsidian
   *  command id>`), left-to-right; overflow wraps to a row at the bottom of the
   *  note. 0.475.0: this now ALSO holds the built-in desktop row buttons (edit /
   *  focus / reply / react) so they can be hidden + reordered — DEFAULT_ROW_BUTTONS
   *  seeds it. Empty = no buttons (just the ⋮). Desktop only since 0.579.0. */
  itemButtons: string[];
  /** 0.579.0: the MOBILE row's buttons, same id format as `itemButtons`. Before
   *  this, mobile drew a fixed React button plus only the custom ids from
   *  `itemButtons`, so hiding React (or showing Edit) in settings did nothing on
   *  a phone. UNSET until the user edits it; read it only through
   *  `rowButtonsFor()`, which derives it from `itemButtons` while unset
   *  (reproducing the old mobile row). Never store a derived copy. */
  itemButtonsMobile?: string[];
  /** 0.475.0: one-time migration flag — existing installs had `itemButtons` as
   *  CUSTOM-only (built-ins were hardcoded). On first load after the upgrade the
   *  built-ins are prepended (see main.ts) and this is set, so we never re-seed
   *  over a user who has since removed them. */
  itemButtonsSeeded: boolean;
  /** 0.492.0: one-time repair flag for the "all row buttons vanished" state —
   *  an already-seeded install whose `itemButtons` came back empty/absent gets the
   *  defaults restored ONCE (see main.ts). Set thereafter, so deliberately hiding
   *  every button sticks. */
  itemButtonsRepairedV1: boolean;
  /** 0.581.2: one-time flag — saved row-button lists got the row-only buttons
   *  (Make child / Preview / Star menu), which used to be fixed slots, appended
   *  (seedRowOnlyButtons in main.ts). Set thereafter, so hiding one sticks.
   *  0.581.5: a config-folder key (menus.json), so it syncs with the lists. */
  rowOnlyButtonsSeededV1?: boolean;
  /** 0.320.0: user icon overrides for catalog actions, keyed by action id →
   *  lucide icon name. Missing = the catalog default (so "reset" = delete key).
   *  Custom Obsidian commands are keyed `cmd:<id>`. */
  commandIcons: Record<string, string>;
  /** 0.321.0: arbitrary Obsidian command ids the user has REGISTERED in the icon
   *  section (so they can set an icon before wiring the command into a menu /
   *  buttons). Commands already used in a menu/buttons show automatically. */
  customCommandIds: string[];
  /** 0.320.0: the large context menu's top-block order. Entries are catalog ids,
   *  `cmd:<obsidian id>`, or `submenu:<key>` (0.321.2) referencing
   *  `contextSubmenus`. Empty = the built-in default order. Stateful items
   *  (task/pin submenus, encrypt, recurrence) are always appended. */
  contextMenuOrder: string[];
  /** 0.322.0: saved searches (synced): a name + the query string. */
  savedSearches: { name: string; query: string }[];
  /** 0.322.1: saved VIEWS (synced): a name + a captured view state (folder +
   *  filters + focus) launchable from the view launcher. */
  savedViews: { name: string; state: Record<string, unknown> }[];
  /** 0.338.0: user text snippets — toolbar buttons and/or typed auto-expansions,
   *  with template variables. See snippets.ts. */
  snippets: import("./snippets").Snippet[];
  /** 0.351.0: formatting-toolbar customization — per built-in button order (array
   *  order), hidden flag, and icon override. Empty = the built-in default order.
   *  See formatting-toolbar.ts (ToolbarButtonConfig / resolveToolbarButtons). */
  toolbarButtons: import("./formatting-toolbar").ToolbarButtonConfig[];
  /** 0.321.2: user-defined submenus for the ⋮ menu, keyed by an opaque id.
   *  `items` are catalog ids or `cmd:<id>`. Referenced from contextMenuOrder as
   *  `submenu:<key>`. */
  contextSubmenus: Record<string, ActionSubmenu>;
  /** 0.363.0: one-time seed marker — the four built-in reorg submenus (Move, Pin,
   *  Advanced, React / Reply) were converted from hand-built menu cases into
   *  DEFAULT_CONTEXT_SUBMENUS entries. On first load after the change we MERGE any
   *  missing default submenu keys into `contextSubmenus` (never clobbering a key
   *  the user already has), then set this so a later delete of a seeded submenu
   *  sticks. See the migration in main.ts (loadSettings). */
  contextMenusSeededV1: boolean;
  /** 0.366.1: one-time flag — a `contextMenuOrder` snapshot saved BEFORE the
   *  0.360/0.363 submenu reorg references none of the current default's submenus
   *  and so renders a stale, submenu-less menu forever. The migration in main.ts
   *  clears such a stale order once (→ live default), then sets this so a user who
   *  later builds a submenu-less menu on purpose keeps it. */
  contextMenuOrderRefreshedV2: boolean;
  /** 0.372.0: one-time flag — insert the new "Move in list" leaf at the FRONT of
   *  the (unrenamed) "Move" submenu for existing users. The general seed top-up
   *  only APPENDS missing defaults, so without this the item would land last. */
  contextMoveInListFirstV1: boolean;
  /** 0.575.2: one-time flag — "Attribute to AI…" moved into the Advanced submenu;
   *  drop its old top-level entry from a saved custom contextMenuOrder so it
   *  doesn't show twice. */
  contextAttributeBotAdvancedV1: boolean;
  /** 0.367.0: ids HIDDEN from the ⋮ / right-click menu. Baked-in defaults can't be
   *  truly deleted — the seed re-adds a removed submenu or item next launch — so
   *  instead you HIDE them: they stay in the config but the menu skips rendering
   *  them, and hiding sticks. Holds leaf ids ("delete"), `submenu:<key>`, and
   *  `cmd:<id>`. Only the context menu honors it (not the star menu / item buttons). */
  contextMenuHidden: string[];
  /** 0.529.0: the ⚡ actions menu (toolbar button; acts on the selection). Ids are
   *  ZAP_ACTIONS / catalog / context-extra ids, `sep`, `cmd:<obsidian id>`, or
   *  `zapsub:<key>`. EMPTY = use ZAP_DEFAULT_ORDER (so existing installs get the
   *  new grouped default with no migration). */
  zapMenuOrder: string[];
  /** 0.529.0: ⚡-menu submenus keyed by an opaque id, referenced as
   *  `zapsub:<key>`. A built-in key (DEFAULT_ZAP_SUBMENUS) missing here falls
   *  back to its default, so only EDITED submenus are stored. Separate from the
   *  ⋮ menu's contextSubmenus — the two menus are edited independently. */
  zapSubmenus: Record<string, { name: string; icon: string; items: string[] }>;
  /** 0.621.0: per-item device choice for the ⚡ menu's top-level entries (an
   *  action, a command or a whole `zapsub:` submenu). Missing = both kinds of
   *  device. Kept apart from zapMenuOrder so the order list stays plain ids. */
  zapMenuPlatforms: Record<string, "desktop" | "mobile">;
  /** 0.621.0: same, for the ⭐ star menu's items. */
  quickMenuPlatforms: Record<string, "desktop" | "mobile">;
  /** 0.621.0: device-limited actions (DEVICE_LIMITED_ACTIONS) the user has
   *  forced back on for the device they normally can't run on. */
  forceDeviceActions: string[];
  /** 0.579.2: the ⚡ defaults (zapDefaultSignatures) this install has already
   *  been offered, so a new default reaches a customized ⚡ menu once and a
   *  built-in the user removes stays removed. Absent until the first load. */
  zapDefaultsSeen?: string[];
  /** 0.395.0: folders (vault paths) whose composer shows the "N drafts" reminder
   *  chip. Toggled per-folder by the composer's Drafts button. A composer draft is
   *  NEVER auto-restored into the text box any more (that resurfaced already-sent
   *  text); drafts are saved + reached via the Drafts manager, and this list just
   *  controls the per-folder reminder chip. */
  draftsSurfacedFolders: string[];
  /** 0.395.0: on launch, if unsent drafts exist, show a short notice with a button
   *  to open the Drafts manager. Default on; turn off to silence it. */
  draftsLaunchReminder: boolean;
  /** 0.721.0: the per-device Draft history (draft-history.ts), and the days it keeps. */
  draftHistory: boolean;
  draftHistoryDays: number;
  /** 0.374.0: show the per-row "Preview" button that opens the note in the file
   *  preview modal (the note itself as slide 0, its attachments after). */
  showNotePreviewButton: boolean;
  /** 0.374.0: show the per-row Show more / Show less (expand/collapse) toggle.
   *  Independent of the preview button — a user can keep either, both, or (via
   *  the preview modal) read long notes without inline expansion at all. */
  showExpandToggle: boolean;
  /** 0.375.0: Markdown table assists in the editor — Tab/Shift+Tab move between
   *  cells (auto-aligning the table), Enter adds a row / exits an empty one. */
  tableAssists: boolean;
  /** 0.574.0: on the edit surface (edit modal + popped-out edit tab), Enter
   *  saves and Shift+Enter adds a new line by default. Turning this on swaps
   *  them back: Enter adds a new line, Shift+Enter does too. ⌘/Ctrl+Enter saves
   *  either way. Split mode is untouched (Enter is always a new line there). */
  editEnterNewline: boolean;
  /** 0.378.0: opt-in in-vault config folder. "" = off (settings live in
   *  data.json as always); a path = the large list-type settings (snippets,
   *  saved views, menus, templates, per-folder appearance) live in that vault
   *  folder instead, so any file-sync picks them up. Managed by SettingsStore;
   *  this pointer itself always stays in data.json. */
  configFolder: string;
  /** 0.379.0: mirror folders config writes also fan out to (redundant synced backups; kept after a relocate). */
  configMirrors: string[];
  /** 0.363.2: the composer action-bar button (right of the deep-link button)
   *  runs this Obsidian command id. Defaults to the built-in command palette
   *  ("command-palette:open"); a user on a third-party palette can point it at
   *  their own command. Empty string hides the button. */
  composerActionCommand: string;
  /** 0.272.1: append a "More commands…" escape hatch (opens the full ⋮ menu) to
   *  the quick menu. A separate boolean rather than a catalog id so it defaults
   *  on for existing installs without a migration. */
  quickMenuIncludeMore: boolean;
  /** 0.269.0: when a Stashpad note is opened in an ordinary editor tab — the
   *  quick switcher, a wikilink, the file explorer — close that tab and show
   *  the note inside Stashpad instead. Off by default: it changes what a very
   *  ordinary action does, so it has to be chosen. */
  openNotesInStashpad: boolean;
  debugTrace: boolean;
  /** 0.297.0: capture uncaught errors from THIS plugin to a local log (always
   *  on, independent of the debug trace). Never sent anywhere. */
  captureErrors: boolean;
  /** 0.268.18: mirror the trace to disk so it survives a crash or force-quit.
   *  OFF by default — see the comment on the default below. */
  debugTracePersist: boolean;
  /** 0.255.0: epoch ms when a diagnostic mode was last switched ON, so it can
   *  expire itself if forgotten. 0 = off / never stamped. Both diagnostics
   *  cost something continuously (perf profiling accumulates timing; the debug
   *  trace runs a two-second rAF scroll watch after several common actions),
   *  and a mode left on for months is pure cost with no one reading it. */
  diagnosticsEnabledAt: { perf: number; trace: number };
  /** 0.83.1: maintain the redundant `parentLink`/`children` recovery
   *  fields on every move. Default true. Turning it off skips those writes
   *  entirely — a big speedup on slow/network drives (each is a full
   *  round-trip and a move triggers several); Rebootstrap backfills them on
   *  demand, and the canonical id/parent is unaffected. */
  writeRecoveryLinks: boolean;
  /** 0.580.0 — put the creation date-time in front of NEW note and attachment
   *  file names (`2026-10-22-1430-Title-<id>.md`) so a plain file explorer
   *  sorts them by when they were made. Existing files are only changed by the
   *  "Add dates to file names" command (or Rebootstrap, when
   *  fileDatePrefixInRebootstrap is on). Default true. */
  fileDatePrefix: boolean;
  /** Separator between year, month and day in the prefix; "" = none. */
  fileDatePrefixSep: DatePrefixSep;
  /** Rebootstrap also adds dates to existing file names. Default false. */
  fileDatePrefixInRebootstrap: boolean;
  useTemplatesFormat: boolean;
  /** 0.278.0 — modifier gesture that adds each note's timestamp when copying.
   *  Stored as a canonical `+`-joined subset of "mod"/"ctrl"/"alt"/"shift"
   *  (see COPY_TS_MODIFIER_ORDER); empty string = off (copies never include
   *  timestamps). Replaces the old boolean `prefixTimestampsOnCopy` toggle. */
  copyTimestampModifiers: string;
  /** 0.279.4 — when copying a subtree (Copy tree / Copy focused subtree), prefix
   *  each line with a `[L<n>]` DEPTH MARKER (relative to the copied root: the
   *  root(s) = L1, their children L2, …) instead of relying on leading
   *  indentation, which many apps strip on paste. See docs/public/level-markers.md
   *  — the "Stashpad level-marker copy" convention. */
  copyTreeLevelMarkers: boolean;
  /** 0.282.0 (teams): show "similar notes" as you type in the composer (Sift over
   *  titles), so you notice a possible duplicate before creating one. Desktop is
   *  live; mobile gates it behind a per-session composer toggle (off by default). */
  duplicateHints: boolean;
  splitOnLines: boolean;
  /** Delimiter used when split-on-submit is on (and the Split modal's default
   *  preset): each line, blank-line paragraphs, or Markdown headings. */
  splitMode: SplitMode;
  confirmCrossParentDrag: boolean;
  /** When true (default), warn before deletes that affect more than one
   *  note — i.e. a multi-selection delete OR deleting a note that has
   *  descendants. Off = those deletes apply immediately. Single childless
   *  notes never prompt either way. */
  confirmBulkDelete: boolean;
  /** When true (default), if the note(s) being deleted reference any
   *  attachments, the delete modal includes an "Also delete attachments"
   *  checkbox (checked by default). Off = attachments are always
   *  preserved on delete, no checkbox shown, and no modal is opened for
   *  attachments alone. Attachment recognition uses both `![[…]]` embeds
   *  in the body AND the frontmatter `attachments:` list (union) so a
   *  malformed body never silently undercounts. */
  confirmAttachmentDelete: boolean;
  /** 0.214.2: stamp the cross-vault payload on EVERY cut/copy again (pre-0.214.0
   *  behaviour). 0.343.0: default ON — cross-vault COPY now stages a plain folder
   *  (fast, no zip; see cross-vault-folder.ts) instead of zipping into the
   *  clipboard, so preparing every copy is cheap. Turn OFF to keep plain Mod+C
   *  instant and only prepare on the explicit "Copy/Cut for another vault"
   *  command (e.g. cut, which still uses the slower zip path). */
  alwaysStampCrossVault: boolean;
  /** 0.343.0: set once the one-shot migration that flips a persisted
   *  alwaysStampCrossVault:false to true (now that the folder path makes it cheap)
   *  has run, so a user who later turns it back off isn't re-flipped. New installs
   *  start true (already "migrated"). */
  crossVaultAlwaysStampDefaultedOn: boolean;
  /** 0.215.0: set once the one-shot "automatic link updating is off" notice has
   *  been shown, so it never nags. The settings warning stays regardless. */
  /** 0.246.0: retained so an existing vault's saved value loads without a
   *  schema mismatch, but NO LONGER READ — the link-update reminder recurs for
   *  as long as the setting is off rather than firing once. Safe to drop in a
   *  future cleanup once no installed build still writes it. */
  linkUpdateWarningShown: boolean;
  /** 0.215.0: where NEW attachments are written.
   *  - "per-folder" (default): `<stashpadFolder>/_attachments` — today's behaviour.
   *  - "universal": one folder for every Stashpad, `attachmentUniversalFolder`.
   *  - "obsidian": wherever Obsidian's own attachment setting points.
   *  Only affects attachments added from now on; existing files stay put. */
  attachmentLocation: "per-folder" | "universal" | "obsidian";
  /** Destination for attachmentLocation === "universal". */
  attachmentUniversalFolder: string;
  /** 0.605.0: after Rebootstrap, offer to give each folder its own copy of any
   *  attachment several folders share. Always shows the preview first. */
  attachmentSplitInRebootstrap: boolean;
  /** 0.605.0: files at or above this size (MB) start unticked in the split
   *  preview. 0 turns the warning off. */
  attachmentSplitWarnMB: number;
  /** 0.605.0: vault paths the user chose to always keep shared. */
  attachmentAlwaysShared: string[];
  /** When true (default), the composer textarea is re-focused after each
   *  Enter-submit so you can keep typing the next note. Off = focus stays
   *  in the list so arrow-keys keep working without an extra click. */
  autofocusComposerAfterSend: boolean;
  /** 0.601.0 (mobile): the formatting toolbar's lock button. While on, tapping
   *  or scrolling the list doesn't close the keyboard, and a send keeps it up
   *  (as if autofocusComposerAfterSend were on). Off by default; remembered. */
  composerKeyboardLock: boolean;
  /** 0.132.0: focus the COMPOSER when a Stashpad note/view is opened or
   *  re-activated. Off (default) focuses the list instead, so you can keyboard-
   *  navigate immediately rather than the composer grabbing focus every time.
   *  Separate from autofocusComposerAfterSend (which is post-send only). */
  focusComposerOnOpen: boolean;
  /** 0.132.0: when a search result is picked, open the LIST that contains the
   *  note (focus its parent) and scroll/cursor to the note — so you land with it
   *  in context, not stuck in the focused-header/composer. On by default. */
  searchOpensInContext: boolean;
  /** When true (default), the "open in new window" button duplicates
   *  the current tab into the popout window (original stays open in the
   *  main window). When false, the leaf is moved — the original tab
   *  closes. 0.61.3. */
  popoutDuplicates: boolean;
  /** 0.97.0: vault encryption (Phase 1 — key management only). `encryption`
   *  holds the WRAPPED master key + verifier (never the password/raw key); see
   *  EncryptionConfig. The toggles are stored now but only take effect once the
   *  delete-encryption phase lands. */
  encryption: EncryptionConfig;
  /** Encrypt items sent to trash (default OFF). Not yet wired to delete. */
  encryptTrash: boolean;
  /** Also encrypt the FILENAMES of trashed items (default OFF) — off so external
   *  restore stays possible. */
  encryptTrashFilenames: boolean;
  /** 0.98.29 (Phase 5): when true, encrypted-delete follows Obsidian's NATIVE
   *  trash setting instead of routing into the in-vault `_deleted/` store. Default
   *  false. Following Obsidian's flow means deleted notes go to the system/OS trash
   *  (or are permanently removed) per your "Deleted files" setting — Stashpad can't
   *  encrypt OR list those, so encrypted-trash + the recoverable trash view won't
   *  apply. The `_deleted/` store is the secure default precisely because it's the
   *  only location Stashpad fully controls. */
  // (0.135.0: encryptionIdleLockMinutes removed — idle auto-lock is gone.
  //  0.137.1: encryptTrashFollowObsidian + hideLockedTitles removed — trash
  //  handling and filename-hiding are per-folder (folderEncPrefs) now. Stale
  //  values in an existing data.json are simply ignored.)
  /** 0.124.1: one-time migration marker — the default "Toggle task" hotkey
   *  changed from H to G. Existing installs persist the full bindings map, so
   *  the default change alone wouldn't reach them; on first load we flip a
   *  still-default `H` to `G` once, then set this so it never re-flips (the user
   *  can rebind to H afterwards and it sticks). */
  migratedToggleTaskG: boolean;
  /** 0.396.0: one-time clear of previewHome's old Mod+Shift+Space default, which
   *  collided with macOS / 1Password system shortcuts. */
  migratedPreviewHomeChord: boolean;
  /** 0.402.0: one-time upgrade of a still-default previewHome (empty from the
   *  0.396.0 clear, or the retired Mod+Shift+Space) to the new Alt+Shift+Space. */
  migratedPreviewHomeChord2: boolean;
  /** 0.136.0: one-time move of legacy dedicated-archive folders' notes into
   *  each folder's own `archive/` subfolder (per-folder archive overhaul). */
  migratedArchiveToSubfolders: boolean;
  /** 0.137.0: one-time move of _deleted/ encrypted-trash blobs into each
   *  origin folder's own trash/ subfolder (per-folder trash overhaul). */
  migratedTrashToSubfolders: boolean;
  /** 0.527.0: the one-time sweep that quotes bare all-digit `id:` / `parent:`
   *  frontmatter values (`id: 42` → `id: "42"`) has run in this vault. Set
   *  once it finishes; it is never re-run automatically. Rebootstrap does the
   *  same quoting on demand. Per-device (data.json), so each device sweeps
   *  once; the second device finds nothing left and writes no file. */
  numericIdQuoteSweepDone: boolean;
  /** 0.528.3: ISO time of the last PARTIAL sweep (failed > 0). The scheduler
   *  retries only when this is unset or at least 7 days old. Absent on older
   *  installs = unset. Not written by complete or cancelled runs. */
  numericIdQuoteSweepLastRun?: string;
  /** 0.138.0 (smart re-encrypt sweep): subtrees that WERE encrypted and got
   *  unlocked back to plaintext (ad-hoc unlock or restore-from-trash).
   *  Unlimited — the "Previously encrypted" review view manages it. `removed`
   *  entries live in that view's "Removed from watchlist" section (a
   *  recoverable dismissal, not a delete). */
  reEncryptWatch: ReEncryptWatchEntry[];
  /** 0.600.2: folders that were encrypted and got unlocked so they could be
   *  moved or renamed, keyed by their CURRENT path. Each stays here (and its
   *  reminder keeps coming back) until the user encrypts it again or dismisses
   *  it. `prefs` is the folder's encryption settings from before, restored by
   *  "Encrypt again". */
  encryptionPendingFolders: Record<string, EncryptionPendingFolder>;
  /** 0.618.0: show "Create “X” as a secure folder" in the folder picker. Off by
   *  default until secure folders can hold notes (step 4): before that, a
   *  secure folder only opens on a "nothing can be written here yet" panel.
   *  Synced, a preference. */
  securePreview: boolean;
  /** 0.620.7: lock an open secure folder after this many minutes without use
   *  of its tab (0 = never). Counts real time, across restarts (each device's
   *  own record, src/secure-idle.ts). Synced, a preference. */
  secureIdleLockMin: number;
  /** 0.620.7: lock every open secure folder when Obsidian goes to the
   *  background (minimized, hidden, or a phone switching apps). */
  secureLockOnBackground: boolean;
  /** 0.689.0 (RL-12): encrypt plain files found in an unlocked secure folder
   *  without asking. Off: the message and the folder's line offer it. */
  secureAutoEncrypt: boolean;
  /** 0.684.0: save a folder's key file before its password, recovery key or key
   *  changes (src/key-backups.ts). */
  keyBackups: boolean;
  /** 0.618.0: the one-time Obsidian Sync note after creating a secure folder
   *  ("Sync all other types") was shown. Synced, so it shows once per vault. */
  secureSyncNoteShown: boolean;
  /** 0.577.0 (Focus view): pomodoro lengths in minutes, and how often a long
   *  break replaces a short one (0 = never). Synced — a preference. */
  focusWorkMin: number;
  focusShortBreakMin: number;
  focusLongBreakMin: number;
  focusLongBreakEvery: number;
  /** Which timer the Focus view starts with. */
  focusDefaultMode: "pomodoro" | "stopwatch";
  /** 0.577.0: the running/paused Focus timer. DEVICE-LOCAL (history.json): a
   *  timer ticking on the laptop must not appear to run on the phone. */
  focusTimer: import("./focus-time").FocusTimerState | null;
  /** 0.577.0: Today-list order as `folder::id` keys, device-local. Notes not in
   *  it (added on another device) sort after, by title. */
  focusOrder: string[];
  /** 0.583.0: folder the Focus picker's "Create new" puts new tasks in ("" =
   *  the active Stashpad folder). Synced — a preference. */
  focusCreateFolder: string;
  /** 0.138.0: on startup, if the watchlist has active entries, show a Notice
   *  with a Review button that opens the review view. Default OFF. */
  reEncryptNudge: boolean;
  /** 0.139.0 (peek): GLOBAL auto-re-encrypt idle delay (minutes). After a
   *  previously-encrypted note has been unlocked + idle this long, a cancellable
   *  countdown re-locks it. 0 = OFF (default). Per-folder / per-note override. */
  reEncryptAfterMin: number;
  /** 0.137.3: settings write generation for the multi-writer collision guard
   *  (see guardedSave in main.ts). Bumped on every save; a save that sees a
   *  HIGHER rev on disk knows another instance/machine wrote since. */
  settingsRev?: number;
  /** 0.125.1: quick relative time-adjust presets shown in the due-date / snooze
   *  picker (e.g. ["5m","15m","1h","1d"]). 0.547.0: each chip has − and + halves. */
  dueQuickAdjusts: string[];
  /** 0.547.0: time-of-day chips in the due picker ("HH:mm", 24h). [] hides the row. */
  dueTimePresets: string[];
  /** Time of day ("HH:mm", 24h) a reminder fires for a task whose due is a bare
   *  date with no time (e.g. `due: 2026-09-23`). Default 07:00. */
  dateOnlyDueReminderTime: string;
  /** 0.276.0: tags offered in the due/assign picker. `taskTagChips` are shown as
   *  one-tap quick chips; `taskTagSuggestions` (plus the chips) feed the
   *  type-to-add autocomplete. Both are plain tag names (no leading #). */
  taskTagChips: string[];
  taskTagSuggestions: string[];
  /** 0.276.0: log when a Stashpad note is opened, so the activity heatmap can
   *  show a "Viewed" bucket. Off by default — opens are frequent and would grow
   *  the action log noticeably; only turn on if you want view tracking. */
  logNoteOpens: boolean;
  /** 0.276.10: companion/sidecar file extensions (leading dot) that Stashpad
   *  should encrypt ALONGSIDE a note AND its attachments when locking it, so
   *  plaintext history left by other plugins doesn't linger. Default [".edtz"]
   *  (Edit History plugin). 0.451.0: matched against the owner's FULL filename
   *  (`Foo.md.edtz`, `diagram.svg.edtz`) as well as its basename, and applied to
   *  attachments, not just notes. See
   *  docs/security-findings.md (2026-08-29). */
  encryptCompanionExts: string[];
  /** 0.98.25 (Phase 4): archive folders — notes MOVED into one of these Stashpad
   *  folders are automatically encrypted (locked). Opt-in per folder via the
   *  folder panel; requires an explicit confirm when marking (lock permanently
   *  deletes the plaintext). Never fires on create/edit — move-in only. */
  archiveFolders: string[];
  /** 0.98.28 (Phase 4): the default target for the "Move to archive" command.
   *  Optional — if blank, the command offers a pick-list of all archive folders
   *  (or uses the only one if there's exactly one). */
  defaultArchiveFolder?: string;
  /** Per-folder overhaul (Phase A): per-folder encryption/archive/trash toggles,
   *  keyed by cleaned folder path. See `FolderEncPrefs`. Empty default → no folder
   *  is encrypted until the user opts in, so existing vaults are unaffected. */
  folderEncPrefs: Record<string, FolderEncPrefs>;
  /** 0.118.0: per-folder tab/panel icon. Keyed by cleaned folder path → a Lucide
   *  icon id (e.g. "rocket", "star"). When set, the folder's Stashpad tab (and the
   *  folder panel + folder switcher) show this icon instead of the default
   *  "list-tree". Empty/absent → default icon. */
  folderIcons: Record<string, string>;
  /** 0.607.0: folder → its last icon change: { t: ms, icon: the icon it was set
   *  to, or null = cleared }. Lets two synced devices merge `folderIcons` folder
   *  by folder, so a stale copy from the other device can't wipe icons; where a
   *  folder has a stamp, the stamp says what its icon is. Stamped automatically
   *  on save; see src/folder-icon-merge.ts. Travels with `folderIcons` (same file). */
  folderIconStamps: Record<string, { t: number; icon: string | null }>;
  /** 0.619.0: folder → its last secure-marker change: { t: ms, marker: the
   *  `folderEncPrefs[f].secure` it was set to, or null = removed }. Lets two
   *  synced devices merge the markers folder by folder, so a stale copy of
   *  `folderEncPrefs` (merged as one value) can't drop a marker; where a folder
   *  has a stamp, the stamp says what its marker is, and the result is written
   *  back into `folderEncPrefs`. Stamped automatically on save; see
   *  src/secure-marker-merge.ts. `was` (removals only): the key id removed; a
   *  removal never removes a marker with another key id. Folder paths and key
   *  ids only. */
  secureMarkerStamps: Record<string, { t: number; marker: SecureMarker | null; was?: string }>;
  /** 0.637.0 (Convert to secure folder, blind review round 22): folders made
   *  secure by converting them ("<folder>\u0000<key id>" → key id; round 47:
   *  keyed by both, so a later conversion at the same path can't overwrite
   *  an earlier one). Synced, merged by union, so
   *  every device knows which secure folders may still have plain records of
   *  theirs to clear (one created secure never had any). */
  convertedSecureFolders: Record<string, string>;
  /** 0.118.3: when true, the folder switcher / creator modal also lists pinned
   *  notes (jump straight to one). Off by default to keep the picker focused on
   *  folders. */
  folderSwitcherIncludePinned: boolean;
  /** 0.174.0: when ON, clicking a folder (folders panel, folder switcher,
   *  file-explorer "Open folder in Stashpad") always opens it in a NEW tab at the
   *  home note instead of reusing/revealing an already-open tab — and the folder
   *  switcher drops its "Reveal <folder> tab" (reuse) option. */
  foldersAlwaysNewTab: boolean;
  /** Comma-separated subfolder-name prefixes (default "_") that EXCLUDE a folder from
   *  Stashpad discovery + import — it stays local, not surfaced/pulled in. A path is
   *  excluded if any of its segments starts with a listed prefix. */
  importExcludePrefixes: string;
  /** 0.98.1: registry of locked subtrees, so the list can render a placeholder
   *  where the note was (and find the blob to unlock). One entry per `.stashenc`
   *  bundle. `parentId` = where the locked root was attached (null/ROOT = top). */
  lockedSubtrees: Array<{ folder: string; blob: string; parentId: string | null; title: string; count: number; created?: string; rootId?: string; prevSibling?: string | null }>;
  /** 0.96.0: when true (default), picking a result in the Search modal opens
   *  it in a NEW Stashpad tab instead of navigating the current tab. Applies to
   *  both same-folder and cross-Stashpad results. Folder-open picks always open
   *  a new tab regardless. */
  searchOpensInNewTab: boolean;
  /** 0.405.0: which search the composer search button / Mod+F runs, cycled by the
   *  scope button beside it and persisted. "all" = full search modal; "list" =
   *  find-in-list (filter the current list); "parent" = search the focused subtree. */
  searchScopeMode: "all" | "list" | "parent";
  /** 0.68.0: notes the user has pinned to the sidebar Pinned Notes
   *  panel. Cross-folder; rendered in array order. */
  pinnedNotes: Array<{ folder: string; id: string }>;
  /** Mobile-only: hide Obsidian's mobile toolbar (the floating bar above
   *  the keyboard) while a Stashpad view is the active leaf. Stashpad's
   *  composer doesn't need it and it covers the input on smaller screens.
   *
   *  NOTE: in practice the CSS hook driven by this flag doesn't actually
   *  hide the toolbar on current Obsidian mobile builds — the user-facing
   *  toggle was removed in 0.51.13. The flag + the body-class toggling in
   *  main.ts are kept in case a future Obsidian release exposes a
   *  reachable selector and we can wire it back up without re-introducing
   *  setting/migration churn. Defaults true so an eventual working
   *  implementation just starts hiding the toolbar for everyone. */
  hideMobileToolbarInStashpad: boolean;
  /** Words to strip out of generated slugs (file titles). One word per
   *  array entry. Empty: none are. A vault without the setting gets
   *  DEFAULT_STOPWORDS at load. */
  slugStopWords: string[];
  /** Folders explicitly INCLUDED in cross-Stashpad search/picker. When
   *  empty, every Stashpad folder is included by default. Use this for
   *  an allowlist setup. */
  searchIncludedFolders: string[];
  /** Folders excluded from cross-Stashpad search/picker. Notes inside
   *  excluded folders aren't surfaced when searching from another
   *  folder, but cross-folder MOVE still works (you can drop a note
   *  into an excluded folder, and you can move out of one). */
  searchExcludedFolders: string[];
  shortcuts: ShortcutMap;
  mod: ModShortcuts;
  /** Unified per-command bindings. Each command can have a primary and a
   *  secondary chord; preferRight picks which fires when both are set.
   *  Migration from legacy shortcuts/mod fills this on first load if it's
   *  missing. */
  bindings: CommandBindingMap;
  /** User-saved custom colors, appended after the default palette in the
   *  color picker. Hex strings like "#a1b2c3". */
  customPalette: string[];
  /** Per-Stashpad-folder color aliases. Outer key = folder path, inner
   *  key = hex string (lowercased), value = display name. The same hex
   *  in two different Stashpads can mean different things, so aliases
   *  are scoped per folder. Filters still operate on the underlying
   *  hex; only the label changes. */
  colorAliases: Record<string, Record<string, string>>;
  /** Per-Stashpad-folder template note path. When set, new notes are
   *  built by overlaying the template's frontmatter (and optional body,
   *  if it contains `{{body}}` it's substituted) — the auto-managed
   *  fields (id, parent, created, attachments) always win. Empty/missing
   *  = no template. */
  noteTemplates: Record<string, string>;
  /** Multiplayer / authorship. Each Obsidian config folder has its own
   *  data.json, so `authorName` + `authorId` naturally scope to a
   *  single human even when the vault is shared across coworkers via
   *  separate `--config` paths.
   *  - authorName: human-readable, shown in the note footer.
   *  - authorId: short stable id; auto-generated on first save if blank.
   *    Disambiguates same-named coworkers (links use "Name (id)").
   *  - showAuthor / showContributors / showLastEdit: footer-row toggles. */
  authorName: string;
  authorId: string;
  /** Optional title/role (e.g. "Engineer", "PM"). Surfaced in the
   *  author stub file's frontmatter so the per-user page is meaningfully
   *  populated; not currently rendered in the note footer. */
  authorRole: string;
  /** Optional department / team. Same treatment as authorRole. */
  authorDepartment: string;
  /** 0.283.0 (teams): desktop/in-app notifications when SOMEONE ELSE creates a
   *  note (their author id != yours). Default on. */
  teamNotifications: boolean;
  /** Use OS desktop notifications (Notification API) in addition to the in-app
   *  toast. Default on; falls back to the toast if permission is denied. */
  teamNotificationsDesktop: boolean;
  /** Only notify for these folders (empty = every Stashpad folder). The "watch"
   *  list — livestream someone working in a specific place. */
  watchedFolders: string[];
  /** 0.500.0: poll interval (seconds) for the network-drive fallback. Obsidian's
   *  file-change events don't cross machines on a shared network drive, so the
   *  create-driven notifier never sees a coworker's note written on another Mac.
   *  This periodically scans watched/Stashpad folders for notes new since the
   *  last scan and notifies for them. 0 = off (rely on file events only). */
  teamNotifyPollSeconds: number;
  /** 0.624.0: desktop only. Re-read notes other computers added, changed or
   *  deleted in the Stashpad folders on a network drive, every
   *  `liveRefreshSeconds`, so they show without restarting (src/live-refresh.ts).
   *  Off by default; leave off when the Shared Drive Refresh plugin is on. */
  liveRefresh: boolean;
  liveRefreshSeconds: number;
  /** Never notify for these author ids / folder names — the mute list. */
  mutedAuthors: string[];
  mutedFolders: string[];
  showAuthor: boolean;
  showContributors: boolean;
  showLastEdit: boolean;
  /** 0.279.7 — render author/contributor names in the note footer as clickable
   *  links (opening the author file) vs plain text. Default OFF (plain text):
   *  clickable names steal taps, e.g. the second tap of a double-tap to enter a
   *  just-unblurred note lands on the author link and opens it instead. */
  authorNamesAsLinks: boolean;
  /** Per-folder view mode (Nested / Flat / Everything). Keyed by Stashpad
   *  folder path. Absence means the default "nested" mode — the file only
   *  persists folders that have an explicit non-default mode. */
  viewModes: Record<string, ViewMode>;
  /** Per-folder "include attachments" toggle for Everything mode. Defaults
   *  to false (attachments hidden — they already show inline on the notes
   *  that reference them). Only consulted when viewMode === "everything";
   *  Nested / Flat ignore it. */
  includeAttachmentsInEverything: Record<string, boolean>;
  /** Per-folder filter: hide top-level notes that have no children
   *  (i.e. show only notes that ARE parents). Applies structurally —
   *  only to the topmost level of the displayed list, regardless of
   *  view mode:
   *    - Nested: filter the immediate children of focus.
   *    - Flat / Everything: filter the immediate children of focus,
   *      THEN include each survivor's full subtree as descendants in
   *      the flat list (descendants themselves aren't filtered — the
   *      whole point is to scan every parent's task subtree).
   *  Default false. */
  hideChildlessNotes: Record<string, boolean>;
  /** 0.98.26: per-folder encryption view filter. Absent = show everything;
   *  "locked" = only 🔒 locked stubs; "unlocked" = only normal (decrypted) notes. */
  encryptionFilter?: Record<string, "locked" | "unlocked">;
  /** Per-folder filter: hide notes marked complete, UNLESS they have an
   *  incomplete descendant. Applied uniformly to every visible item
   *  (every node in the displayed list, not just the top level) — so a
   *  completed leaf is always hidden, and a completed parent stays
   *  visible only if there's still work somewhere in its subtree.
   *  Default false. */
  hideCompletedNotes: Record<string, boolean>;
  /** 0.79.8: per-folder "hide notes without attachments" filter — show
   *  only notes that have an attachment (a parent stays visible while any
   *  descendant has one). Keyed by folder path. Default false. */
  attachmentsOnlyNotes: Record<string, boolean>;
  /** Notification categories the user has silenced. Empty by default —
   *  every toast renders. Set per-category by the settings UI (commit
   *  0.55.5 wires this up). Stored as a string array on disk so future
   *  categories load gracefully. */
  mutedNotificationCategories: string[];
  /** 0.480.0: deep-link receipts ("Opened X from a link") stay on screen until
   *  dismissed. On by default, because the receipt exists to answer "did the
   *  link work?" for someone who wasn't watching the screen when it arrived —
   *  and a toast that has already faded answers nothing. Off gives it the
   *  ordinary few-second life of every other toast. Either way it's recorded in
   *  the notification history and in the link log. */
  deepLinkReceiptSticky: boolean;
  /** 0.481.0: retention for the link log behind "Recent links". **0 = keep
   *  everything**, the default — the log's whole value is answering "did that
   *  link I sent last month ever open?", and a silent cap is the one thing
   *  that could make it answer wrongly. Set a number to cap it; the viewer
   *  edits the same value and reports the entry count so growth is visible. */
  linkLogLimit: number;
  /** 0.482.0: at startup, if the clipboard holds a Stashpad link for this vault
   *  that nothing has acted on before, open it and offer to close it again.
   *  The fallback for a link dispatched before the plugin existed to receive
   *  it. Desktop only; at most one tab per unique link, ever. */
  openClipboardLinkOnLaunch: boolean;
  /** 0.72.6: navigate INTO the destination parent automatically after
   *  moving a note via the in-parent picker (drag-onto-sibling). When
   *  off (default), the picker just reparents in place and selects the
   *  new parent; on, the view also drills into that parent so the user
   *  lands inside it. */
  /** 0.193.0: when a submission's every non-empty line is a checkbox ("- [ ] a" /
   *  "[x] b"), treat it as a task LIST and split it into one task per line, even if
   *  split-on-lines is off. Pasting a checklist is the common case and one giant note
   *  full of checkbox text is almost never what's wanted. On by default. */
  splitCheckboxLines: boolean;
  /** 0.222.0: typing `+` alone into an empty composer opens the note picker and
   *  binds an append target. Off = `+` is just a character (markdown `+ ` list
   *  bullets keep working with no dismiss step). */
  composerAppendTrigger: boolean;
  /** 0.234.0: clicking an image attachment opens the media viewer instead of a
   *  new tab. Off restores the pre-0.234 behaviour exactly. */
  mediaViewerOnClick: boolean;
  /** 0.235.0: how a note's attachment rail lays out. "auto" picks from the file
   *  mix and the rail's measured width. */
  attachmentRailMode: "auto" | "thumbnail" | "compact" | "filename";
  /** 0.611.0: short-screen layout. "auto" (phones and tablets only) hides the
   *  view's bars in layers as the visible height of the view shrinks (keyboard
   *  up, a small phone, a foldable's outer screen); "always" keeps every layer
   *  hidden on any device; "off" never hides anything. The composer's squeeze
   *  button overrides it for the current height. See StashpadView.applySqueeze. */
  shortScreenLayout: "auto" | "always" | "off";
  /** 0.614.0: open each tab's side pane by itself while the tab is wide
   *  enough for side by side (StashpadView.SPLIT_ROW_MIN_WIDTH), and close it
   *  again when the tab narrows. See StashpadView.syncSplitAutoOpen. */
  splitPaneAutoOpen: boolean;
  /** 0.245.0: extensions that must NEVER open in the media viewer. Inverted
   *  from 0.244.0's include-list — see the comment on viewerHandles. The old
   *  `mediaViewerExtensions` key is deliberately dropped rather than migrated:
   *  reading an include list as an exclude list would do exactly the wrong
   *  thing to every type in it. */
  mediaViewerExcludedExtensions: string;
  /** 0.245.0: open the viewer for file types it cannot render either. Off by
   *  default — a card is a weaker answer than the real app for, say, a .docx,
   *  so this is opt-in. Note that even when off, an unrenderable file still
   *  opens the viewer if a SIBLING attachment on the same note is renderable. */
  mediaViewerAllFileTypes: boolean;
  /** 0.237.0: re-blur an obscured note when you navigate away or reload.
   *  On = Signal-like (reveal is momentary). Off = revealing sticks for the
   *  session. */
  obscureReHides: boolean;
  /** 0.587.0: blur a revealed note again after it has gone this many seconds
   *  unused (no scroll/tap/typing in it, mouse not resting on it, not being
   *  edited). 0 = never. Default 15. See src/obscure-reblur.ts. */
  obscureReblurSeconds: number;
  /** 0.267.0: obscure EVERY note, in every folder, regardless of the per-note
   *  flag. A panic switch rather than a preference — for handing someone your
   *  screen, or working somewhere overlooked. Individual notes can still be
   *  revealed by tapping; the setting governs the resting state. */
  obscureAll: boolean;
  /** 0.267.0: folders whose notes are obscured by default, keyed by cleaned
   *  folder path. A per-folder answer, because "hide my journal" and "hide
   *  nothing in my work notes" are both reasonable at once. An explicit
   *  per-note `obscured` value still wins — see isObscured for the precedence
   *  and why it is written down. */
  obscureFolders: Record<string, boolean>;
  /** 0.558.0: folders folded into another Stashpad, keyed by the OLD path —
   *  old deep links redirect through this. See src/folder-fold.ts. */
  foldedFolders: Record<string, FoldRedirect>;
  /** 0.561.0: open the folder setup modal (icon / placement / blur) right
   *  after creating a folder from the folder switcher. Default on. */
  folderSetupOnCreate: boolean;
  /** 0.267.8: does the global cover travel between devices, or stay on the one
   *  you flipped it on?
   *
   *  "device" by default. The switch is about the SCREEN in front of you —
   *  someone is looking over your shoulder, or you are handing your phone
   *  across — and that is not a fact about the vault. Synced, covering your
   *  phone would also cover a desktop nobody is standing near, and worse,
   *  uncovering on that desktop later would uncover the phone.
   *
   *  Some people do want it vault-wide (cover everything, everywhere, then put
   *  all the devices down), hence the choice rather than a hardcoded answer. */
  obscureAllScope: "device" | "synced";
  /** 0.267.12: how a covered note is drawn.
   *
   *  "blur" keeps the shape of the text, which reads as "something is here,
   *  hidden". "solid" paints a bar over it — cheaper AND hides more, since a
   *  blur still leaks word shapes and lengths, and short text is guessable
   *  from those. Blur is the default only because it is what the feature has
   *  always looked like. */
  obscureStyle: "blur" | "solid";
  /** 0.279.17 — scheduled obscuring. When enabled, a folder set to
   *  "obscure by default" only obscures DURING the daily window
   *  [start, end) in LOCAL time; outside it (e.g. at home / off-hours) the folder
   *  stays clear. The schedule only adds a "when" to folders already set to
   *  obscure — it never obscures a folder that isn't. Per-note explicit obscure
   *  and the global "obscure everything" switch are unaffected. Hours are 0–23;
   *  end < start means an overnight window (e.g. 22→6). Because the window is
   *  local, it re-evaluates on a timezone change (travel), which is the point. */
  obscureScheduleEnabled: boolean;
  obscureScheduleStart: number;
  obscureScheduleEnd: number;
  /** 0.279.21 — IANA timezone the schedule's hours are anchored to (your HOME
   *  zone), e.g. "America/Chicago". Empty = the device's current local zone. Set
   *  it (with the "Use current" button) to keep the window in home time as you
   *  travel, instead of drifting with wherever the device is. */
  obscureScheduleTimezone: string;
  /** 0.279.24 — recently-used home timezones (most-recent first), shown as chips
   *  so an accidental "Use current" can be undone by picking a previous zone.
   *  Also accrues zones the device has actually been in (the schedule timer
   *  records a new one on a tz change). */
  obscureScheduleTimezoneHistory: string[];
  /** 0.300.0 — per-weekday switch for the obscure schedule. Length 7, index 0 =
   *  Sunday … 6 = Saturday (matches JS Date.getDay()). A day set to false means
   *  the schedule does NOT engage that day (e.g. weekends off). Default all true =
   *  blur every day (original behaviour). Read defensively: a missing/short array
   *  entry is treated as true. The day is read in the schedule's home timezone so
   *  it agrees with the hour window. */
  obscureScheduleWeekdays: boolean[];
  /** 0.279.31 — desktop: select text inside note bodies. ON makes the body
   *  selectable and moves row dragging to the grip handle; OFF restores
   *  drag-from-anywhere-on-the-row (no text selection). Desktop only. */
  selectableNoteText: boolean;
  /** 0.458.0: when a row IS whole-row draggable, holding Alt/Option during the
   *  drag selects its text instead of reordering. Only bites on Alt-held drags. */
  altDragSelectsText: boolean;
  /** 0.469.0: percentage scale for the note TEXT in the list, applied as a
   *  view-scoped CSS var (`--stashpad-note-font-scale`) so the rest of Obsidian's
   *  UI font size — and Stashpad's own chrome — is untouched. 100 = default;
   *  the slider offers 70–160, the view clamps 50–200. */
  noteFontScalePct: number;
  /** 0.268.2: put the file's name in front of the link when you attach one.
   *
   *  On by default. An attachment on its own is a link and nothing else, so the
   *  note reads as blank in the list and sorts under a name derived from the
   *  file path rather than anything you chose. The name in front gives the note
   *  something to say and something to search for. */
  attachmentNamePrefix: boolean;
  /** 0.268.2: attach files as an EMBED (`![[x]]`) rather than a plain link
   *  (`[[x]]`). On by default, which is the existing behaviour. Off suits
   *  people who want a list of files rather than a wall of previews. */
  attachmentsEmbedded: boolean;
  /** 0.268.3: show the notes THIS note links to, under the attachment rail.
   *  Off by default — it is useful for a hub note and noise for everything
   *  else, and a capture-first list should stay quiet unless asked. */
  railShowOutgoing: boolean;
  /** 0.268.3: show the notes that link TO this one. Off by default, and
   *  separately from outgoing, because "what does this point at" and "who
   *  cares about this" are different questions and people want them at
   *  different times. */
  railShowBacklinks: boolean;
  /** 0.333.0: show a "↩ N replies" chip on notes other notes reply to (via
   *  replyTo). Tapping lists the replies to jump to. On by default. */
  showReplyCount: boolean;
  /** 0.337.0: keep a per-note version history (past bodies) in
   *  `<folder>/.stashpad/history/<id>.jsonl` so you can view / diff / restore
   *  what a note said before. On by default. */
  enableNoteHistory: boolean;
  /** 0.690.0 (RL-11): also for notes outside a Stashpad (vault-versions.ts). */
  vaultNoteHistory: boolean;
  /** Folders whose ordinary notes get no versions. */
  vaultHistoryLeftOut: string[];
  /** 0.337.0: max versions kept per note (oldest pruned). */
  noteHistoryCap: number;
  /** 0.341.0: keep device-local settings backups (restore after a synced device
   *  overwrites this vault's settings). On by default. */
  settingsBackups: boolean;
  /** 0.237.0: render ||spoiler|| in note bodies as blurred-until-tapped. */
  spoilerMarkup: boolean;
  /** 0.353.0: on send, trim a duplicated OPENING emphasis marker (e.g. `***bold**`
   *  → `**bold**`) left by some mobile keyboards' autopair. Narrow + safe (never
   *  touches symmetric or empty markup); on by default, toggleable. */
  fixAutopairDupOnSend: boolean;
  /** 0.363.11: normalize iOS smart-punctuation curly quotes (“ ” ‘ ’) to straight
   *  ASCII (" ') on send, so notes stay plain-ASCII. On by default. */
  straightenCurlyQuotesOnSend: boolean;
  /** 0.238.0: bulk recolour from the colour-alias swatch applies to EVERY
   *  Stashpad rather than only the one selected. Off by default — a vault-wide
   *  write should be opted into, not stumbled into. */
  bulkRecolorAllFolders: boolean;
  autoNavOnMoveIn: boolean;
  /** 0.191.0: after moving/nesting a note INTO another note, open that destination
   *  parent in a BACKGROUND Stashpad tab — so the note's new home is one click away
   *  without yanking you out of what you were doing. Distinct from autoNavOnMoveIn,
   *  which drills the CURRENT view into the parent (and steals your place). On by
   *  default; skipped when the destination is Home/root or already open in a tab. */
  openParentTabOnMoveIn: boolean;
  /** 0.199.0: route every "open in a new tab" Stashpad performs through a
   *  BACKGROUND tab — the tab opens, but focus stays where you are. Covers
   *  folder opens, note/attachment "open in new tab", reminder clicks,
   *  aggregate/tasks/trash views, deep links. Off by default. */
  newTabsInBackground: boolean;
  /** 0.535.0: the exception to newTabsInBackground — a folder SWITCH (folder
   *  switcher, a tab's header folder menu, the folders panel, the search modal's
   *  folder result, the file-explorer "Open folder in Stashpad") always brings
   *  the folder's new tab to the front, even with background tabs on. Only
   *  matters while newTabsInBackground is on. On by default. */
  folderSwitchTakesFocus: boolean;
  /** 0.199.2: composer/edit textareas auto-close `[[` with `]]` and type-over
   *  an existing closing bracket. On by default. */
  autoPairBrackets: boolean;
  /** 0.326.0: when on, Tab / Shift+Tab indent / outdent the current line(s) in
   *  the composer + edit textareas even on plain (non-list) lines — an outliner
   *  keyboard model for building structure while typing. Off by default so Tab
   *  keeps its usual job of leaving the field on a prose line. */
  tabIndentsProse: boolean;
  /** 0.330.0: the Stashpad folder the global quick-capture box last filed into,
   *  so it defaults there next time. Empty = fall back to the first folder. */
  lastCaptureFolder: string;
  /** 0.332.0: show the formatting toolbar (bold/italic/highlight/code/link/
   *  checkbox/spoiler) at the top of the composer. On by default. */
  showComposerToolbar: boolean;
  /** 0.419.0: on mobile the composer formatting toolbar is collapsed by default
   *  (it eats vertical space on a phone); a toggle beneath the composer expand
   *  button shows/hides it. Desktop always shows the toolbar. */
  composerToolbarCollapsedMobile: boolean;
  /** 0.724.0: on phones, the bar of buttons above the text box is hidden. Only
   *  counts while the text box has the bars button, which brings it back. */
  phoneRowHidden: boolean;
  /** 0.725.0: the buttons in the text box's bar on phones, in order: ids from
   *  phone-bar.ts or `cmd:<obsidian id>`. Empty = none. */
  phoneBarButtons: string[];
  /** 0.726.0: the bars that can go above the text box on phones, and the id of the
   *  one that is there. Never empty (cleanPhoneBars). */
  phoneBars: PhoneBarDef[];
  phoneBarShown: string;
  /** 0.207.0: line-number gutter beside the edit/split editor (desktop). */
  showEditorLineNumbers: boolean;
  /** 0.73.14: when on, the row under the keyboard cursor temporarily
   *  un-clamps its body — showing the full content as the user
   *  arrow-keys through the list. Moving the cursor away re-collapses
   *  the previous row. Doesn't touch the persistent expandedNotes
   *  Set (the "Show more" toggle); this is a transient view-only
   *  effect that vanishes the moment the cursor moves. Off by
   *  default. */
  autoExpandCursorRow: boolean;
  /** 0.295.1 (perf): windowed rendering for big lists — only the rows near
   *  the viewport are built (spacers stand in for the rest). On by default;
   *  the off switch exists so a folder that scrolls oddly can fall back to
   *  building every row. Applies above ~120 notes. */
  virtualizeLargeLists: boolean;
  /** 0.318.0: user-pinned reaction emoji, shown first in the picker (replaces
   *  the default presets once non-empty). Edited from the picker itself. */
  favoriteReactions: string[];
  /** 0.459.0: the quick-pick presets shown at the top of the reaction picker
   *  (before any favorites are pinned, and always visible in the picker's Edit
   *  mode). Unset or null = the built-in QUICK_REACTIONS default; set explicitly
   *  once the user customises them in Settings → Note Actions & Menus. Reset
   *  writes null (0.693.1): a missing setting tells the other devices nothing. */
  presetReactions?: string[] | null;
  /** When on, note bodies render fully expanded by default; the
   *  per-note "Show more / show less" toggle and the expand/collapse-all
   *  commands then act as a *collapse* opt-out (the expandedNotes Set is
   *  interpreted as "differs from this default"). Off = current behavior
   *  (bodies clamp by default, expand is opt-in). */
  expandBodiesByDefault: boolean;
  /** 0.545.0: collapsed note preview. `lines` = whole lines shown while a note
   *  is collapsed. `mode`:
   *  - "classic" (DEFAULT — the pre-0.545 behavior, so nobody's list changes
   *    overnight): -webkit-line-clamp N with a "…", code/table/callout bodies
   *    capped at ~6 lines, overflow measured by scrollHeight. Can show part of
   *    an extra line on block content.
   *  - "measure": collapses notes whose rendered body runs past N lines at the
   *    current width, cut at the bottom of the Nth whole line (no partial
   *    lines; every note shape gets N lines; a fade replaces the "…").
   *  - "count": collapses notes with at least `countLines` non-blank lines OR
   *    `countChars` characters (width-independent), same whole-line cut.
   *  Per platform, like editRouting. */
  previewClamp: {
    mode: "classic" | "measure" | "count";
    desktop: { lines: number; countLines: number; countChars: number };
    mobile: { lines: number; countLines: number; countChars: number };
  };
  /** 0.436.0: headings (drilled-in parent notes shown as a sticky row) start
   *  EXPANDED instead of collapsed. Per-heading toggle then collapses them. */
  headingsExpandedByDefault: boolean;
  /** 0.74.1: auto-open the right-sidebar detail panel whenever a
   *  Stashpad view becomes active. Off by default — opt in via this
   *  toggle or the matching palette command. */
  autoOpenDetailPanel: boolean;
  /** 0.734.0: what double-clicking (desktop) / double-tapping (phone, tablet) a
   *  note row runs: a note action id, "preview", "quick", `cmd:<command id>` or
   *  "none". Read through doubleClickActionFor. Single click still just selects. */
  doubleClickAction: string;
  doubleTapAction: string;
  /** 0.107.0: enable "Sheet versions" — treat notes sharing a `sheet-group`
   *  frontmatter id as alternate versions of one item (only the active one
   *  shows as a row; siblings collapse into a tab bar). Off by default so the
   *  collapse filter never touches anyone who hasn't opted in. */
  enableSheetVersions: boolean;
  /** 0.76.6: how dates (due dates, created/modified) display across
   *  the Tasks panel + detail panel. One of locale / iso / us / eu /
   *  long. Default "locale". */
  dateDisplayFormat: "locale" | "iso" | "us" | "eu" | "long";
  /** 0.76.6: IANA timezone name for date display (e.g.
   *  "America/New_York"). Empty = system timezone. */
  dateDisplayTimezone: string;
  /** 0.72.6: companion to autoNavOnMoveIn — when a note is moved OUT
   *  of the current parent (outdent / move-to-Home / cross-folder /
   *  via the cross-parent picker), drill into the new destination
   *  parent so the user follows the note. Off by default. */
  autoNavOnMoveOut: boolean;
  /** 0.270.2: how much a pin outranks the filters. Applies to BOTH pin kinds
   *  (the list pin and the sidebar pin).
   *    "all"  — a pinned note is never hidden by any filter (default).
   *    "time" — a pinned note survives the TIME filter, but the content filters
   *             (tag / colour / author / hide-completed / attachments-only /
   *             imported-only) still hide it if it does not match.
   *    "none" — pins get no special treatment; filters hide them like any note.
   *  Replaced the 0.270.1 boolean `pinnedIgnoreFilters` (true -> "all",
   *  false -> "none"); that key is migrated on load. */
  pinnedFilterMode: "all" | "time" | "none";
  /** 0.313.0: time-window mode — moved off the bar toggle into settings.
   *  "rolling" = the window is the last N units counted back from right now
   *  (it slides as time passes). "calendar" = calendar boundaries — the window
   *  starts at the beginning of the current day / week / month / year. */
  timeFilterMode: "rolling" | "calendar";
  /** 0.313.0: freeze the time window — when on, the cutoff is pinned at the
   *  moment the window was set, so it stops sliding as time passes (a fixed
   *  "since <date>" instead of a moving "last N days"). Off = the window slides.
   *  Moved off the bar's sliding/frozen toggle into settings. */
  timeFilterFreeze: boolean;
  /** 0.276.2: when a pinned note survives a filter, also keep its whole subtree
   *  (all descendants) visible, so the pinned note isn't shown empty. Off by
   *  default. No effect when pinnedFilterMode is "none". */
  pinnedChildrenPersist: boolean;
  /** Notification history buffer cap. 0 or negative = unlimited.
   *  Default 5000. Persisted alongside the live history in
   *  `<pluginDir>/notifications.json`. */
  notificationHistoryLimit: number;
  /** Keys (`<id>@<dueRaw>`) of task due-reminders already fired, so they don't
   *  re-fire on every launch. Bounded; pruned when it grows. */
  notifiedDueKeys: string[];
  /** 0.211.6 (L6): vault names the user has accepted a cross-vault clipboard payload
   *  from. The payload is just HTML on the system clipboard, so ANY web page can craft
   *  one and set `sourceVault` to whatever it likes — including the user's own vault
   *  name. The first paste from a given name asks for confirmation; later ones don't. */
  trustedXvSources: string[];
  /** 0.140.0: last-fired ms per task id for PERSISTENT reminders (`remindEvery`)
   *  — so a persistent task re-notifies on its interval, not once. */
  persistReminderLog?: Record<string, number>;
  /** 0.71.0 / 0.71.2: JD Index Builder. Two flavors:
   *    - "Preview" → writes a single Index.md inside the designated
   *      Stashpad folder, showing the would-be hierarchy + non-matches.
   *      Useful before committing to the heavier build.
   *    - "Build" → creates an actual Stashpad-note hierarchy in the
   *      designated folder, one note per prefix, child→parent
   *      relationships matching the dotted segments. */
  jdIndexScope: "vault" | "folder";
  jdIndexScopeFolder: string;
  /** Designated Stashpad folder for the index. Must be a known
   *  Stashpad folder (validated against discoverStashpadFolders).
   *  Renamed from jdIndexDestFolder in 0.71.2 for clarity. */
  jdIndexStashpadFolder: string;
  jdIndexFile: string;
  /** 0.71.2: by default, notes inside any known Stashpad folder are
   *  EXCLUDED from the scan (the destination shouldn't index itself,
   *  and other Stashpad folders are usually already organized). Toggle
   *  on to include them anyway. */
  jdIndexIncludeStashpadFolders: boolean;
  /** 0.71.2: sort mode for word-only / mixed indexes. "natural" =
   *  numbers first then alphabetical (default). "created" = sort by
   *  source file's creation time (handy when the prefix doesn't carry
   *  ordering, e.g. pure-word schemes). */
  jdIndexSort: "natural" | "created";
  /** 0.71.3: flag flips to true after the user's first successful
   *  Build. Used by the confirm modal to lead with "Try Preview first"
   *  before that — and to step back to the terser confirm once the
   *  user has built once and presumably knows what they're doing. */
  jdIndexHasBuilt: boolean;
  /** OKF (Open Knowledge Format) support — master toggle. When on, folders using
   *  the OKF template get OKF frontmatter + a generated index.md (see
   *  docs/branches/okf.md). */
  okfEnabled: boolean;
  /** Vault path of the auto-created OKF template note (assigned per-folder via the
   *  Templates section). Empty until OKF is first enabled. */
  okfTemplatePath: string;
  /** Per-folder composer draft text. LEGACY (pre-0.319.0) — migrated into
   *  `composerDrafts` at load and cleared; kept in the type so old data parses. */
  drafts: Record<string, string>;
  /** 0.319.1: which surface "Edit" opens, by the note's character count, per
   *  platform: ≤ composer → the composer (only when `toComposer` is on — it is
   *  the experimental edit-in-composer flow), ≤ modal → the edit modal,
   *  ≤ tab → the popped-out workbench tab, above that → Obsidian's editor. */
  editRouting: {
    toComposer: boolean;
    desktop: { composer: number; modal: number; tab: number };
    mobile: { composer: number; modal: number; tab: number };
  };
  /** 0.319.0: composer drafts keyed by draft id (see ComposerDraft). Several
   *  per folder are allowed (other devices, stashed text, an edit in progress). */
  composerDrafts: Record<string, ComposerDraft>;
  /** 0.586.0: deleted draft id → when it was deleted (draft-tombstones.ts), so
   *  a deletion survives another device saving its older copy of the draft.
   *  Synced with data.json; entries expire after DRAFT_TOMBSTONE_TTL_MS. */
  deletedDrafts: Record<string, number>;
  /** 0.685.2 (RL-9): settings of deleted folders with a key, encrypted, by key id
   *  (kept-settings.ts). */
  keptFolderSettings: Record<string, string>;
  /** 0.223.0: per-folder append target (frontmatter id) that rides along with
   *  the draft, so binding a target then reloading doesn't silently turn the
   *  append into a new note. Cleared whenever the target is cleared. */
  draftAppendTargets: Record<string, { id: string; label?: string; path: string; folder: string; mode: "append" | "prepend" }>;
  /** Per-folder: the texts most recently SENT (via Enter) or EDIT-saved, newest
   *  first (capped). Used to discard a composer draft whose text matches one of
   *  them — the composer sometimes re-captures a note you just sent (blur/flush
   *  race), and this keeps drafts precise instead of resurrecting sent text.
   *  0.679.0: with the time; only a draft started after it is discarded. Read
   *  with readSent (draft-match.ts). */
  lastSubmitted: Record<string, { text: string; at: number }[]>;
  /** 0.469.0: automatically run "Close duplicate & orphaned Stashpad tabs" on a
   *  schedule. "off" disables it. On each due tick the tidy runs quietly and
   *  `tidyTabsLastRun` is stamped, so a run that came due while Obsidian was
   *  closed fires once on the next launch (catch-up), while a run that already
   *  happened within the interval waits out the remainder. */
  /** 0.474.0: show a rail of "body slices" — each code block / table / callout in
   *  a note surfaced as an attachment-style chip you can pop out + copy. */
  bodySliceRail: boolean;
  /** 0.503.0: wrap long lines in the body-slice preview modal (vs. horizontal
   *  scroll). Default on; also toggleable live from the preview's action bar. */
  bodySlicePreviewWrap: boolean;
  tidyTabsSchedule: "off" | "hourly" | "daily" | "weekly";
  /** Epoch ms of the last tidy run (manual OR scheduled); 0 = never run. Drives
   *  the catch-up-vs-wait decision for the schedule above. */
  tidyTabsLastRun: number;
  /** 0.485.0 — the MAINTENANCE WINDOW. One gate that every background vault
   *  sweep can consult, so an expensive sweep can be held back on a slow /
   *  network drive instead of firing while you're trying to work.
   *
   *  `maintenanceWindowMode` sets the window; `maintenanceWindowSweeps` decides,
   *  PER SWEEP, whether that sweep obeys it. Every sweep defaults to `false` =
   *  "run as it always has", so this whole feature is pure opt-in and nobody's
   *  vault changes behaviour on upgrade.
   *
   *  Scope is MAINTENANCE ONLY — derived/recovery data that can be rebuilt (key
   *  discovery, tab tidying, author stubs, auto-import sweeps). It must never
   *  gate a user-initiated action, a note write, `data.json`, or undo state:
   *  deferring real user data would turn a performance feature into a data-loss
   *  feature. */
  maintenanceWindowMode: MaintenanceWindowMode;
  /** Start/end of your WORKING hours (0–23 / 0–24), read in
   *  `maintenanceWindowTimezone`. In `outside-hours` mode maintenance is blocked
   *  DURING these hours and allowed outside them — the inverse of the obscure
   *  schedule, which runs inside its window. `end < start` is an overnight shift
   *  (e.g. 22→6). start === end means "no working hours" → always allowed. */
  maintenanceWorkStart: number;
  maintenanceWorkEnd: number;
  /** IANA zone the working hours are anchored to; empty = follow this device.
   *  Same shape (and same helpers) as `obscureScheduleTimezone`. */
  maintenanceWindowTimezone: string;
  /** Recently-used zones for the chips, most-recent first (see
   *  `obscureScheduleTimezoneHistory`). */
  maintenanceWindowTimezoneHistory: string[];
  /** Length 7, index 0 = Sunday … 6 = Saturday. `true` = a WORKING day, so the
   *  hours above apply. A day set to false is a day off → maintenance is allowed
   *  all day. Read defensively: a missing/short entry counts as a working day. */
  maintenanceWorkWeekdays: boolean[];
  /** `idle-only` mode: minutes of no keyboard/pointer input before maintenance is
   *  allowed. A backgrounded Obsidian window counts as idle immediately. */
  maintenanceIdleMinutes: number;
  /** Per-sweep sub-switch. `true` = this sweep obeys the window above; `false`
   *  (the default for every sweep) = it runs exactly as it does today. Keyed by
   *  `MaintenanceSweepId`; read through `maintenanceSweepObeysWindow()` so a key
   *  missing from stored data is treated as `false`. */
  maintenanceWindowSweeps: Partial<Record<MaintenanceSweepId, boolean>>;
}

/** 0.485.0 — how the maintenance window is decided.
 *  • `always` — run whenever due. Today's behaviour, and the default.
 *  • `outside-hours` — block during the configured working hours/days.
 *  • `idle-only` — run only after N minutes of no input, or while the window is
 *    in the background.
 *  • `manual` — never run automatically; only via the "Run deferred background
 *    maintenance now" command. */
export type MaintenanceWindowMode = "always" | "outside-hours" | "idle-only" | "manual";

/** 0.485.0 — the background vault sweeps that can be put behind the maintenance
 *  window. Ids are PERSISTED keys in `maintenanceWindowSweeps` — renaming one
 *  silently resets that user's choice, so treat them as a wire format. */
export type MaintenanceSweepId =
  | "stashKeyIndex"
  | "scheduledTidy"
  | "autoImport"
  | "authorStubs"
  | "excludedArchives";

export interface MaintenanceSweepMeta {
  id: MaintenanceSweepId;
  name: string;
  /** Current cadence, shown in the UI so the cost is legible. */
  cadence: string;
  desc: string;
  /** True when the sweep has its own recurring interval, so a skipped tick is
   *  retried by that interval on its own. False = startup-only, which means a
   *  skipped run must be picked up by the deferred-maintenance drain or it never
   *  happens in that session. */
  selfRetries: boolean;
}

/** Catalog order = the order the sub-switches render in: most expensive first. */
export const MAINTENANCE_SWEEPS: MaintenanceSweepMeta[] = [
  {
    id: "stashKeyIndex",
    name: "Re-scan for folder passwords",
    cadence: "every 10 minutes, plus after each sync burst",
    desc: "Looks for `.stashkey` files that arrived since the last scan. This is BY FAR the most expensive sweep on a network drive — it lists every directory in the vault, so a department share with 10,000 folders can take minutes, and it repeats. What you give up by deferring it: a folder password you set on ANOTHER device and synced over won't be noticed until the window opens or you restart Obsidian, so that folder stays locked here in the meantime. The scan Stashpad does at startup is never deferred, so nothing is ever missed at launch.",
    selfRetries: true,
  },
  {
    id: "scheduledTidy",
    name: "Auto-tidy Stashpad tabs",
    cadence: "every 5 minutes",
    desc: "Closes duplicate and orphaned Stashpad tabs on the schedule you set under \"Auto-tidy Stashpad tabs\". No-op unless that schedule is on.",
    selfRetries: true,
  },
  {
    id: "autoImport",
    name: "Auto-import sweep",
    cadence: "every 5 minutes",
    desc: "Catches files copied into an import folder by Finder/Explorer, which fire no vault event. No-op unless auto-import is on.",
    selfRetries: true,
  },
  {
    id: "authorStubs",
    name: "Seed author files",
    cadence: "once, ~4s after launch",
    desc: "Makes sure your author stub exists in every Stashpad folder so your name shows on notes you edit.",
    selfRetries: false,
  },
  {
    id: "excludedArchives",
    name: "Register archives as excluded files",
    cadence: "once, ~4.5s after launch",
    desc: "Adds each Stashpad folder's `_archive` to Obsidian's \"Excluded files\" so native search de-prioritises import originals.",
    selfRetries: false,
  },
];

const PHONE_BARS_TITLE = "📱 Phone bars";

export const DEFAULT_SETTINGS: StashpadSettings = {
  folder: "Stashpad",
  onboardingAnswered: false,
  onboardingChoice: null,
  lastUsedFolder: "",
  recentFolders: [],
  importDropFolder: "",
  exportFolder: "_exports",
  autoImport: false,
  inheritObsidianExclusions: true,
  folderPanelPinnedFraction: 0.5,
  folderPanelPinned: [],
  folderPanelPinnedAt: {},
  folderPanelGroupItemOrder: {},
  folderPanelDownranked: [],
  folderPanelHidden: [],
  folderPanelPinnedGrouping: "pin-order",
  enablePerfProfiling: false,
  diagnosticsEnabledAt: { perf: 0, trace: 0 },
  quickMenuActions: ["edit", "moveInList", "copy", "move", "blur", "largeText"],
  quickMenuCustom: [],
  itemButtons: [...DEFAULT_ROW_BUTTONS],
  // itemButtonsMobile: deliberately absent (unset = derived; see rowButtonsFor)
  itemButtonsSeeded: true,
  itemButtonsRepairedV1: true,
  commandIcons: {},
  contextMenuOrder: [],
  // 0.363.0: seed the four built-in reorg submenus so the default order's
  // `submenu:<key>` entries resolve out of the box. The seed migration in main.ts
  // (guarded by contextMenusSeededV1) merges these into an existing install too.
  contextSubmenus: Object.fromEntries(Object.entries(DEFAULT_CONTEXT_SUBMENUS).map(([k, v]) => [k, { name: v.name, icon: v.icon, items: [...v.items] }])),
  contextMenusSeededV1: false,
  contextMenuOrderRefreshedV2: false,
  contextMoveInListFirstV1: false,
  contextAttributeBotAdvancedV1: false,
  contextMenuHidden: [],
  zapMenuOrder: [],
  zapSubmenus: {},
  zapMenuPlatforms: {},
  quickMenuPlatforms: {},
  forceDeviceActions: [],
  draftsSurfacedFolders: [],
  draftsLaunchReminder: true,
  draftHistory: true,
  draftHistoryDays: 30,
  showNotePreviewButton: true,
  showExpandToggle: true,
  tableAssists: true,
  editEnterNewline: false,
  configFolder: "",
  configMirrors: [],
  composerActionCommand: "command-palette:open",
  customCommandIds: [],
  savedSearches: [],
  savedViews: [],
  snippets: [],
  toolbarButtons: [],
  quickMenuIncludeMore: true,
  openNotesInStashpad: false,
  debugTrace: false,
  captureErrors: true,
  // 0.268.18: OFF. Persistence was added for a bug thought to hang the app,
  // where a force-quit would take the only copy of the trace with it. That
  // turned out not to be the fault, and meanwhile leaving the trace on meant a
  // localStorage stamp every 250ms and a file write every second, indefinitely,
  // on the user's disk. A capability worth having for a crash is not worth
  // paying for continuously, so it is now asked for rather than assumed.
  debugTracePersist: false,
  writeRecoveryLinks: true,
  slashCommands: true,
  linkPreviewCallout: "info",
  linkPreviewDelayMs: 300,
  linkPreviewAuto: false,
  linkPreviewCollapsed: false,
  fileDatePrefix: true,
  fileDatePrefixSep: "-",
  fileDatePrefixInRebootstrap: false,
  useTemplatesFormat: false,
  copyTimestampModifiers: "",
  copyTreeLevelMarkers: false,
  duplicateHints: true,
  splitOnLines: false,
  splitMode: "lines",
  confirmCrossParentDrag: true,
  confirmBulkDelete: true,
  confirmAttachmentDelete: true,
  alwaysStampCrossVault: true,
  crossVaultAlwaysStampDefaultedOn: true,
  linkUpdateWarningShown: false,
  attachmentLocation: "per-folder",
  attachmentUniversalFolder: "Attachments",
  attachmentSplitInRebootstrap: false,
  attachmentSplitWarnMB: 25,
  attachmentAlwaysShared: [],
  autofocusComposerAfterSend: true,
  composerKeyboardLock: false,
  focusComposerOnOpen: false,
  searchOpensInContext: true,
  popoutDuplicates: true,
  encryption: defaultEncryptionConfig(),
  encryptTrash: false,
  encryptTrashFilenames: false,
  migratedToggleTaskG: false,
  migratedPreviewHomeChord: false,
  migratedPreviewHomeChord2: false,
  migratedArchiveToSubfolders: false,
  migratedTrashToSubfolders: false,
  numericIdQuoteSweepDone: false,
  reEncryptWatch: [],
  encryptionPendingFolders: {},
  securePreview: false,
  secureIdleLockMin: 15,
  secureLockOnBackground: false,
  secureAutoEncrypt: true,
  keyBackups: true,
  secureSyncNoteShown: false,
  focusWorkMin: 25,
  focusShortBreakMin: 5,
  focusLongBreakMin: 15,
  focusLongBreakEvery: 4,
  focusDefaultMode: "stopwatch", // 0.589.0: stopwatch is the everyday timer
  focusTimer: null,
  focusOrder: [],
  focusCreateFolder: "",
  reEncryptNudge: false,
  reEncryptAfterMin: 0,
  dueQuickAdjusts: ["5m", "15m", "30m", "1h", "1d", "1w"],
  dueTimePresets: ["09:00", "12:00", "15:00", "17:00"],
  dateOnlyDueReminderTime: "07:00",
  taskTagChips: [],
  taskTagSuggestions: [],
  logNoteOpens: false,
  encryptCompanionExts: [".edtz"],
  archiveFolders: [],
  folderEncPrefs: {},
  folderIcons: {},
  folderIconStamps: {},
  secureMarkerStamps: {},
  convertedSecureFolders: {},
  folderSwitcherIncludePinned: false,
  foldersAlwaysNewTab: false,
  importExcludePrefixes: "_",
  lockedSubtrees: [],
  searchOpensInNewTab: true,
  searchScopeMode: "all",
  pinnedNotes: [],
  hideMobileToolbarInStashpad: true,
  slugStopWords: [],  // a vault without the setting gets DEFAULT_STOPWORDS at load
  searchIncludedFolders: [],
  searchExcludedFolders: [],
  shortcuts: { move: "M", pickMove: "O", merge: "&", copy: "C", copyTree: "Y", openEditor: "Mod+Shift+E", openTab: "T", split: "S", edit: "E", editParent: "Shift+E", copyOutline: "L" },
  mod: {
    toggleSplit: "Mod+/", pickDestination: "Mod+D", search: "Mod+F",
    delete: "Mod+Backspace", undo: "Mod+Z", redo: "Mod+Shift+Z",
    toggleComplete: "Mod+Enter",
    moveUp: "Mod+ArrowUp", moveDown: "Mod+ArrowDown",
    moveToTop: "Mod+Shift+ArrowUp", moveToBottom: "Mod+Shift+ArrowDown",
    outdent: "Mod+[",
    setColor: "Shift+:",
    focusList: "Mod+Shift+L",
    toggleObscured: "",
  },
  customPalette: [],
  colorAliases: {},
  noteTemplates: {},
  authorName: "",
  authorId: "",
  authorRole: "",
  authorDepartment: "",
  teamNotifications: true,
  teamNotificationsDesktop: true,
  watchedFolders: [],
  teamNotifyPollSeconds: 90,
  liveRefresh: false,
  liveRefreshSeconds: 15,
  mutedAuthors: [],
  mutedFolders: [],
  showAuthor: true,
  showContributors: true,
  // 0.592.0: off by default. Most people use Stashpad alone, and the row
  // already shows its date; a second time under the title read as clutter.
  // New installs only: saved settings are spread over these defaults.
  showLastEdit: false,
  authorNamesAsLinks: false,
  viewModes: {},
  includeAttachmentsInEverything: {},
  hideChildlessNotes: {},
  hideCompletedNotes: {},
  attachmentsOnlyNotes: {},
  mutedNotificationCategories: [],
  deepLinkReceiptSticky: true,
  linkLogLimit: 0,
  openClipboardLinkOnLaunch: true,
  notificationHistoryLimit: 5000,
  notifiedDueKeys: [],
  trustedXvSources: [],
  splitCheckboxLines: true,
  composerAppendTrigger: true,
  mediaViewerOnClick: true,
  attachmentRailMode: "auto",
  shortScreenLayout: "auto",
  splitPaneAutoOpen: false,
  mediaViewerExcludedExtensions: "",
  mediaViewerAllFileTypes: false,
  obscureReHides: true,
  obscureReblurSeconds: DEFAULT_REBLUR_SECONDS,
  obscureAll: false,
  obscureFolders: {},
  foldedFolders: {},
  folderSetupOnCreate: true,
  obscureAllScope: "device",
  obscureStyle: "blur",
  obscureScheduleEnabled: false,
  obscureScheduleStart: 9,
  obscureScheduleEnd: 17,
  obscureScheduleTimezone: "",
  obscureScheduleTimezoneHistory: [],
  obscureScheduleWeekdays: [true, true, true, true, true, true, true],
  selectableNoteText: true,
  altDragSelectsText: true,
  noteFontScalePct: 100,
  attachmentNamePrefix: false, // 0.279.1: default OFF — undoes the 0.268.2 filename prefix (user: "we'll survive without the clutter")
  attachmentsEmbedded: true,
  railShowOutgoing: false,
  railShowBacklinks: false,
  showReplyCount: true,
  enableNoteHistory: true,
  vaultNoteHistory: true,
  vaultHistoryLeftOut: [],
  noteHistoryCap: 40,
  settingsBackups: true,
  spoilerMarkup: true,
  fixAutopairDupOnSend: true,
  straightenCurlyQuotesOnSend: true,
  bulkRecolorAllFolders: false,
  autoNavOnMoveIn: false,
  openParentTabOnMoveIn: true,
  newTabsInBackground: false,
  folderSwitchTakesFocus: true,
  autoPairBrackets: true,
  tabIndentsProse: false,
  lastCaptureFolder: "",
  showComposerToolbar: true,
  composerToolbarCollapsedMobile: true,
  phoneRowHidden: false,
  phoneBarButtons: [...PHONE_BAR_DEFAULT],
  phoneBars: PHONE_BARS_DEFAULT.map((b) => ({ ...b, buttons: [...b.buttons] })),
  phoneBarShown: "main",
  showEditorLineNumbers: true,
  autoNavOnMoveOut: false,
  pinnedFilterMode: "all",
  timeFilterMode: "rolling",
  timeFilterFreeze: false,
  pinnedChildrenPersist: false,
  autoExpandCursorRow: false,
  virtualizeLargeLists: true,
  favoriteReactions: [],
  expandBodiesByDefault: false,
  previewClamp: {
    mode: "classic",
    desktop: { lines: 2, countLines: 3, countChars: 300 },
    mobile: { lines: 2, countLines: 3, countChars: 150 },
  },
  headingsExpandedByDefault: false,
  autoOpenDetailPanel: false,
  doubleClickAction: DOUBLE_CLICK_DEFAULT,
  doubleTapAction: DOUBLE_CLICK_DEFAULT,
  enableSheetVersions: false,
  dateDisplayFormat: "locale",
  dateDisplayTimezone: "",
  jdIndexScope: "vault",
  jdIndexScopeFolder: "",
  jdIndexStashpadFolder: "",
  jdIndexFile: "Index",
  jdIndexIncludeStashpadFolders: false,
  jdIndexSort: "natural",
  jdIndexHasBuilt: false,
  okfEnabled: false,
  okfTemplatePath: "",
  drafts: {},
  composerDrafts: {},
  deletedDrafts: {},
  keptFolderSettings: {},
  editRouting: {
    toComposer: false,
    desktop: { composer: 500, modal: 8000, tab: 60000 },
    mobile: { composer: 250, modal: 3000, tab: 20000 },
  },
  draftAppendTargets: {},
  lastSubmitted: {},
  bodySliceRail: true,
  bodySlicePreviewWrap: true,
  tidyTabsSchedule: "off",
  tidyTabsLastRun: 0,
  // 0.485.0: maintenance window. `always` + every sub-switch off === today's
  // behaviour, so an upgrade changes nothing until the user opts a sweep in.
  maintenanceWindowMode: "always",
  maintenanceWorkStart: 9,
  maintenanceWorkEnd: 17,
  maintenanceWindowTimezone: "",
  maintenanceWindowTimezoneHistory: [],
  maintenanceWorkWeekdays: [false, true, true, true, true, true, false],
  maintenanceIdleMinutes: 5,
  maintenanceWindowSweeps: {},
  bindings: buildDefaultBindings(),
};

let current: StashpadSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as StashpadSettings;
const listeners = new Set<(sig: string) => void>();

export function getSettings(): StashpadSettings { return current; }

/** 0.279.17: is NOW inside the daily obscure window [start, end) in LOCAL time?
 *  start === end → never (degenerate/empty window); end < start → overnight
 *  window (e.g. 22→6). Used by isObscured() to gate per-folder obscure defaults,
 *  and by the plugin's minute timer to refresh views when the window flips. */
export function isWithinObscureSchedule(
  s: Pick<StashpadSettings, "obscureScheduleStart" | "obscureScheduleEnd" | "obscureScheduleTimezone" | "obscureScheduleWeekdays">,
  now: Date = new Date(),
): boolean {
  // 0.300.0: a weekday switched off means the schedule never engages that day.
  // Derive the day in the SAME zone the hours are read in (home tz), so a night
  // window near midnight doesn't disagree about which day it is. A missing/short
  // array entry defaults to true (blur), preserving pre-0.300.0 behaviour.
  const wd = (s as Partial<StashpadSettings>).obscureScheduleWeekdays;
  if (Array.isArray(wd) && wd[currentWeekdayInTz(s.obscureScheduleTimezone, now)] === false) return false;
  const h = currentHourInTz(s.obscureScheduleTimezone, now);
  const start = Math.max(0, Math.min(23, s.obscureScheduleStart));
  const end = Math.max(0, Math.min(24, s.obscureScheduleEnd));
  if (start === end) return false;
  if (start < end) return h >= start && h < end;
  return h >= start || h < end; // overnight
}

/** 0.300.0: day-of-week (0 = Sunday … 6 = Saturday) in an IANA timezone; falls
 *  back to device local day when the tz is empty or invalid. Kept consistent with
 *  currentHourInTz so the weekday gate and the hour window agree on "which day". */
const WEEKDAY_ABBR = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** 0.518.0: building an Intl.DateTimeFormat is the costly part, and with the hide
 *  schedule on, a folder hidden by default and a home timezone set, these helpers
 *  run for every row on every render (via isObscured), so reuse one formatter per
 *  zone. One Map PER formatter kind: the weekday and
 *  hour formatters take different options, so a zone-only key shared by both
 *  would hand one helper the other's formatter. A formatter is stored only after
 *  its constructor returned, so an invalid zone id still throws on every call and
 *  still falls back to device-local time exactly as before. The keys are the few
 *  zones the settings UI can set (device zone + recent-zone chips), so the maps
 *  stay tiny; an empty zone never reaches them. */
const weekdayFmtByTz = new Map<string, Intl.DateTimeFormat>();
const hourMinuteFmtByTz = new Map<string, Intl.DateTimeFormat>();
function currentWeekdayInTz(tz: string | undefined, now: Date): number {
  if (!tz) return now.getDay();
  try {
    let fmt = weekdayFmtByTz.get(tz);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" });
      weekdayFmtByTz.set(tz, fmt);
    }
    const name = fmt.format(now);
    const i = WEEKDAY_ABBR.indexOf(name);
    return i >= 0 ? i : now.getDay();
  } catch {
    return now.getDay(); // invalid tz id → device local day
  }
}

/** Fractional current hour (0–24) in an IANA timezone; falls back to device local
 *  time when the tz is empty or invalid. 0.279.21 */
function currentHourInTz(tz: string | undefined, now: Date): number {
  const local = now.getHours() + now.getMinutes() / 60;
  if (!tz) return local;
  try {
    let fmt = hourMinuteFmtByTz.get(tz);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false });
      hourMinuteFmtByTz.set(tz, fmt);
    }
    const parts = fmt.formatToParts(now);
    const hh = Number(parts.find((p) => p.type === "hour")?.value);
    const mm = Number(parts.find((p) => p.type === "minute")?.value);
    if (!Number.isFinite(hh) || !Number.isFinite(mm)) return local;
    return (hh % 24) + mm / 60; // "24:00" midnight → 0
  } catch {
    return local; // invalid tz id → device local
  }
}

/** 0.485.0 — the settings slice the maintenance gate reads. Narrow on purpose:
 *  the gate is a pure function of settings + clock + idle state, so it can be
 *  reasoned about (and unit-checked) without a plugin instance. */
export type MaintenanceWindowSettings = Pick<
  StashpadSettings,
  "maintenanceWindowMode" | "maintenanceWorkStart" | "maintenanceWorkEnd"
  | "maintenanceWindowTimezone" | "maintenanceWorkWeekdays" | "maintenanceIdleMinutes"
>;

/** Live inputs the gate can't get from settings. `idleMs` = ms since the last
 *  keyboard/pointer input in this window; `hidden` = the Obsidian window is in
 *  the background (counts as idle immediately — nobody is waiting on it). */
export interface MaintenanceRuntimeState { idleMs: number; hidden: boolean }

/** 0.485.0 — is NOW inside the user's configured WORKING hours?
 *
 *  Deliberately the INVERSE relationship to `isWithinObscureSchedule`: that one's
 *  window is when the feature ENGAGES, this one's window is when maintenance must
 *  stay OUT of the way. The hour/weekday/timezone arithmetic is otherwise
 *  identical and shares the same `currentHourInTz` / `currentWeekdayInTz` helpers,
 *  so the two can't disagree about what "9" or "Tuesday" means.
 *
 *  `start === end` means "no working hours configured" → false (never blocking),
 *  which makes a half-configured window fail OPEN to today's behaviour rather
 *  than silently freezing every sweep. */
export function isWithinWorkingHours(s: MaintenanceWindowSettings, now: Date = new Date()): boolean {
  const wd = s.maintenanceWorkWeekdays;
  // A day switched OFF is a day off: the hours don't apply, so we're never "at
  // work". A missing/short entry counts as a working day (the conservative
  // reading — it keeps maintenance deferred rather than letting it loose).
  if (Array.isArray(wd) && wd[currentWeekdayInTz(s.maintenanceWindowTimezone, now)] === false) return false;
  const h = currentHourInTz(s.maintenanceWindowTimezone, now);
  const start = Math.max(0, Math.min(23, s.maintenanceWorkStart));
  const end = Math.max(0, Math.min(24, s.maintenanceWorkEnd));
  if (start === end) return false;
  if (start < end) return h >= start && h < end;
  return h >= start || h < end; // overnight shift (e.g. 22→6)
}

/** 0.485.0 — may background maintenance run right now?
 *
 *  This answers the WINDOW question only. Whether a given sweep consults the
 *  window at all is `maintenanceSweepObeysWindow()`; callers go through
 *  `StashpadPlugin.maintenanceAllowed()`, which combines the two.
 *
 *  An unrecognised mode falls through to `true` — a bad stored value must not be
 *  able to permanently disable key discovery or auto-import. */
export function isWithinMaintenanceWindow(
  s: MaintenanceWindowSettings,
  runtime: MaintenanceRuntimeState,
  now: Date = new Date(),
): boolean {
  switch (s.maintenanceWindowMode) {
    case "manual": return false;
    case "outside-hours": return !isWithinWorkingHours(s, now);
    case "idle-only": {
      if (runtime.hidden) return true;
      const mins = Math.max(0, Math.min(240, s.maintenanceIdleMinutes));
      return runtime.idleMs >= mins * 60 * 1000;
    }
    case "always":
    default: return true;
  }
}

/** 0.485.0 — does this sweep consult the window? Default FALSE for every sweep:
 *  an absent key (a fresh install, or a sweep added in a later version than the
 *  stored data) means "behave exactly as before". Only an explicit `true` opts a
 *  sweep in. */
export function maintenanceSweepObeysWindow(
  s: Pick<StashpadSettings, "maintenanceWindowSweeps">,
  id: MaintenanceSweepId,
): boolean {
  return s.maintenanceWindowSweeps?.[id] === true;
}

/** 0.485.0 — one human sentence describing when maintenance will actually run,
 *  shown live under the mode dropdown. The point is to close the inversion trap:
 *  the user configures WORKING hours but cares about the COMPLEMENT, so spell the
 *  complement out rather than making them do the arithmetic. */
export function describeMaintenanceWindow(s: MaintenanceWindowSettings): string {
  const hh = (n: number): string => `${String(Math.max(0, Math.min(24, Math.trunc(n)))).padStart(2, "0")}:00`;
  const zone = s.maintenanceWindowTimezone ? ` (${s.maintenanceWindowTimezone})` : "";
  switch (s.maintenanceWindowMode) {
    case "manual":
      return "Opted-in sweeps will NOT run on their own. Use the command \"Stashpad: Run deferred background maintenance now\".";
    case "idle-only": {
      const mins = Math.max(0, Math.min(240, s.maintenanceIdleMinutes));
      return `Opted-in sweeps run after ${mins === 1 ? "1 minute" : `${mins} minutes`} without typing or clicking, or any time the Obsidian window is in the background.`;
    }
    case "outside-hours": {
      const start = Math.max(0, Math.min(23, s.maintenanceWorkStart));
      const end = Math.max(0, Math.min(24, s.maintenanceWorkEnd));
      const wd = Array.isArray(s.maintenanceWorkWeekdays) ? s.maintenanceWorkWeekdays : [];
      const offDays = WEEKDAY_ABBR.filter((_, i) => wd[i] === false);
      const allDaysOff = offDays.length === 7;
      if (allDaysOff) return "No working days are set, so opted-in sweeps run whenever they're due.";
      if (start === end) return "No working hours are set (start and end match), so opted-in sweeps run whenever they're due.";
      const offNote = offDays.length ? ` All day on ${offDays.join(", ")}.` : "";
      return `Opted-in sweeps run between ${hh(end)} and ${hh(start)}${zone} — outside your ${hh(start)}–${hh(end)} working hours.${offNote}`;
    }
    case "always":
    default:
      return "Opted-in sweeps run whenever they're due — the same as having no window at all.";
  }
}
/** 0.268.13: keys whose change cannot affect how a list RENDERS.
 *
 *  A settings save broadcasts to every open view and each one re-rendered
 *  unconditionally. A trace from a real session showed 21 views repainting on a
 *  single save — two of them 714 and 341 rows — for a composer DRAFT, which is
 *  the most frequent write there is: it fires as you type.
 *
 *  The list is deliberately tiny and the default is to re-render. An unknown key
 *  changing still repaints everything, so the failure mode of this optimisation
 *  is "no faster", never "stale UI". Drafts are safe to skip because the
 *  listener syncs the composer's text directly and reports whether it did. */
const RENDER_IRRELEVANT_KEYS: ReadonlySet<string> = new Set([
  "drafts", "composerDrafts", "deletedDrafts", "lastSubmitted", "draftAppendTargets",
  "notifiedDueKeys", "persistReminderLog", "settingsRev", "keptFolderSettings",
  // 0.292.0 (perf): device-local MRU state. Neither key is read by any render
  // path — the only consumers are main.ts `recordFolderUsed` (the writer),
  // `quickDestinationFolders` (built on demand when the quick-destination menu
  // OPENS, never during a list render) and the launch-folder lookup at
  // main.ts:5639. `recordFolderUsed` fires on the active-leaf-change firehose,
  // so before this every tab switch full-rendered every open leaf.
  "lastUsedFolder", "recentFolders",
  // 0.292.0 (perf): per-folder Record<folder, …> filter/mode state. Each is read
  // during render, but ONLY by views on that same folder — a leaf on another
  // folder cannot be affected, and previously every one of them repainted.
  // Every setter lives in view.ts (setViewMode / setIncludeAttachments /
  // setEncryptionFilter / setHideChildless / setHideCompleted /
  // setAttachmentsOnly); each call site already repaints ITS OWN view
  // (render() / refreshList()), and each setter now also calls
  // `refreshFolderPeers()` so a second tab on the SAME folder still updates.
  // None of these has a settings-tab control, so no settings-tab toggle relies
  // on the broadcast to repaint a list.
  "viewModes", "includeAttachmentsInEverything", "encryptionFilter",
  "hideChildlessNotes", "hideCompletedNotes", "attachmentsOnlyNotes",
  // 0.577.0: Focus view state + prefs. Only the Focus view and its status-bar
  // ticker read these, and both repaint themselves on change; no Stashpad list
  // render touches them. focusTimer is saved on every start/pause/phase change.
  "focusTimer", "focusOrder", "focusWorkMin", "focusShortBreakMin",
  "focusLongBreakMin", "focusLongBreakEvery", "focusDefaultMode", "focusCreateFolder",
  // DELIBERATELY NOT EXCLUDED: `pinnedFilterMode`. It is a single GLOBAL scalar
  // read by every view's render, and it has a settings-tab dropdown that relies
  // on the broadcast to repaint open lists. It also changes rarely (an explicit
  // user toggle), so it is not part of the churn this is fixing.
]);

/** 0.292.0 (perf): the render-relevant key list, cached across calls. The keys
 *  of the settings object are fixed once loaded, so re-sorting ~94 strings on
 *  every save was pure waste. Guarded on key COUNT so a shape change (a
 *  migration adding a key mid-session) still rebuilds — an unknown key must
 *  never be silently dropped from the signature. */
let sigKeysCache: string[] | null = null;
let sigKeysShape = "";

function renderSignature(s: StashpadSettings): string {
  const bag = s as unknown as Record<string, unknown>;
  const all = Object.keys(bag);
  // Keyed on the joined key list, not just its length: a same-size shape change
  // (one key dropped, another added) must rebuild too. Still one cheap join vs
  // the sort + ~94 stringifies it replaces.
  const shape = all.join(" ");
  if (!sigKeysCache || sigKeysShape !== shape) {
    sigKeysCache = all.filter((k) => !RENDER_IRRELEVANT_KEYS.has(k)).sort();
    sigKeysShape = shape;
  }
  const parts: string[] = [];
  for (const k of sigKeysCache) {
    try { parts.push(`${k}=${JSON.stringify(bag[k])}`); } catch { parts.push(`${k}=?`); }
  }
  return parts.join("|");
}

/** 0.292.0 (perf): monotonic counter used to make a forced signature unique. */
let forceTick = 0;

/** @param force  Bypass the signature comparison and repaint every open view.
 *  Needed on the SYNC adoption path (`onExternalDataJsonChange`): another device
 *  can change an excluded per-folder key, and no local setter runs to repaint
 *  it, so the signature alone would leave the list stale. */
let broadcastScheduled = false;
let pendingForce = false;
export function setSettings(next: StashpadSettings, force = false): void {
  // `current` updates SYNCHRONOUSLY so getSettings() readers never see stale
  // state; only the listener BROADCAST is coalesced below.
  current = next;
  if (force) pendingForce = true;
  // 0.363.3 (perf): coalesce the broadcast into one microtask. A burst of
  // saveSettings() calls (bulk moves, contribution stamping, reminder pruning)
  // used to recompute the render signature (a JSON.stringify of ~90 keys) AND
  // re-notify every open view ON EVERY CALL — hundreds of `render:skip-settings`
  // and, when the settings blob is large, a multi-second main-thread stall from
  // the repeated stringify alone. A synchronous burst drains this microtask only
  // once it finishes, so N calls collapse to ONE signature computation + ONE
  // notify against the final state (which `current` already reflects).
  if (broadcastScheduled) return;
  broadcastScheduled = true;
  queueMicrotask(() => {
    broadcastScheduled = false;
    const f = pendingForce;
    pendingForce = false;
    const sig = f ? `${renderSignature(current)}|force=${++forceTick}` : renderSignature(current);
    for (const fn of listeners) fn(sig);
  });
}
export function onSettingsChange(fn: (sig: string) => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function getTemplatesFormats(app: App): { dateFormat: string; timeFormat: string } | null {
  try {
    const tpl = app.internalPlugins?.plugins?.templates;
    if (!tpl?.enabled) return null;
    const opts: { dateFormat?: string; timeFormat?: string } = (tpl.instance as { options?: { dateFormat?: string; timeFormat?: string } } | undefined)?.options ?? {};
    return {
      dateFormat: opts.dateFormat || "YYYY-MM-DD",
      timeFormat: opts.timeFormat || "HH:mm",
    };
  } catch { return null; }
}

/** A submenu of the ⋮ or ⚡ menu. */
export interface ActionSubmenu { name: string; icon: string; items: string[] }

/** 0.73.1: settings tab redesigned into a tabbed UI. SETTINGS_TABS
 *  is the source of truth for both the bar at the top and the
 *  search-mode group order. Order here = display order. */
export type SettingsTabId =
  | "foldersStorage" | "importExport" | "datesTime" | "behaviors"
  | "notifications" | "encryption" | "authorship" | "templates"
  | "organizationSystems" | "maintenance" | "diagnostics" | "hotkeys"
  | "noteActions" | "help";
export const SETTINGS_TABS: Array<{ id: SettingsTabId; label: string }> = ([
  { id: "foldersStorage", label: "📁 Folders & Storage" },
  // Every plugin should answer "what does this do and how do I use it" without
  // the user leaving Obsidian. Stashpad had no such section at all until
  // 0.208.0 — no feature list, no command list, no version, no links.
  { id: "help",           label: "❓ Help & Getting started" },
  { id: "importExport",   label: "🔄 Import & Export" },
  { id: "datesTime",      label: "🕒 Dates & Time" },
  // 0.121.9: the toggle-only sections are folded into one tab as sub-headings
  // (see itemsForTab). 0.470.0: re-sorted into nine focused sub-headings
  // (List & Display, Time Window & Pinning, Attachments & Media, Privacy &
  // Obscuring, Composer & Editing, Link Previews, Moving Notes, Windows & Tabs,
  // Deleting) and the tab renamed "Behavior & Display" — the old "Behavior"
  // undersold that it also holds display, attachment, privacy and preview prefs.
  { id: "behaviors",      label: "🎛️ Behavior & Display" },
  { id: "noteActions",    label: "🧩 Note Actions & Menus" },
  { id: "notifications",  label: "🔔 Notifications" },
  { id: "encryption",     label: "🔒 Encryption" },
  { id: "authorship",     label: "✒️ Authorship" },
  { id: "templates",      label: "📄 Templates" },
  // 0.121.9: JD Index + OKF folded into one "Organization Systems" tab.
  { id: "organizationSystems", label: "🗂️ Organization Systems" },
  { id: "maintenance",    label: "🛠️ Maintenance" },
  { id: "diagnostics",    label: "🩺 Diagnostics" },
  { id: "hotkeys",        label: "⌨️ Hotkeys" },
// 0.112.9: sections shown alphabetically by label. Display order only — the
// `id`-keyed itemsForTab dispatch is unaffected, and new tabs auto-sort in.
] as Array<{ id: SettingsTabId; label: string }>).sort((a, b) => {
  // Sort by the label TEXT, ignoring the leading emoji prefix (else the order would
  // scramble by emoji codepoint).
  const strip = (s: string) => s.replace(/^[^\p{L}\p{N}]+/u, "");
  return strip(a.label).localeCompare(strip(b.label));
});

const withCommas = (items: readonly string[]): string => items.join(", ");
const folderList = { parse: parseFolders, show: withCommas };

/** 0.94.0: a declarative sub-page that renders one of Stashpad's settings tabs
 *  via the existing imperative `renderTabContent`. Used by
 *  `getSettingDefinitions()` so the 1.13.0+ native-settings migration reuses all
 *  existing rendering.
 *
 *  0.96.3 — CRITICAL: `SettingPage` is a 1.13-only export. A top-level
 *  `class ... extends SettingPage` evaluates at MODULE LOAD, so on pre-1.13
 *  Obsidian (`SettingPage` === undefined) it threw `extends undefined` and the
 *  WHOLE PLUGIN failed to load. The subclass is now built LAZILY — only when the
 *  declarative `page:` callback fires, which only happens on 1.13+ (where
 *  `SettingPage` exists). On older Obsidian this factory is never called, so the
 *  module loads clean and the imperative `display()` fallback renders settings. */
let SubPageCtor: (new (title: string, renderFn: (el: HTMLElement) => void) => SettingPage) | null = null;
function makeStashpadSubPage(title: string, renderFn: (el: HTMLElement) => void): SettingPage {
  if (!SubPageCtor) {
    SubPageCtor = class extends SettingPage {
      _renderFn: (el: HTMLElement) => void;
      constructor(t: string, fn: (el: HTMLElement) => void) {
        super();
        this.title = t;
        this._renderFn = fn;
      }
      display(): void {
        this.containerEl.empty();
        this._renderFn(this.containerEl);
      }
      hide(): void { saveTyped(); super.hide(); }
    };
  }
  return new SubPageCtor(title, renderFn);
}

export class StashpadSettingTab extends PluginSettingTab {
  /** 0.653.54: the chosen config folder already holds settings. */
  private askUseFolderSettings(folder: string, use: () => Promise<{ ok: boolean; error?: string }>, done: (r: { ok: boolean; error?: string }) => void): void {
    new ConfirmModal(
      this.app,
      "Use the settings in that folder?",
      `**${folder}/** already holds Stashpad settings that differ from this device's, probably from another device.\nUse them here? They replace this device's snippets, saved views, menus, templates and per-folder appearance. A copy of this device's is saved in the plugin's folder first.\nTo keep this device's settings instead, cancel and choose another folder.`,
      "Use that folder's settings",
      (yes) => { if (yes) void use().then(done); },
      "Cancel",
      true,
    ).open();
  }

  constructor(app: App, private plugin: StashpadPlugin) { super(app, plugin); }

  /** 0.94.0: declarative settings (Obsidian 1.13.0+). The base
   *  `SettingTab.display()` renders from this and indexes it for Obsidian's
   *  NATIVE settings search — replacing the old custom tab-bar + in-plugin
   *  search box (both now redundant).
   *
   *  Phase 1: each former tab is a navigable `page` whose content is rendered
   *  by the existing `renderTabContent`, so behavior is unchanged and only the
   *  PAGE names are searchable. Phase 2 (follow-up versions) decomposes each
   *  page into `items` so individual settings become searchable too. */
  /** 0.96.2/0.96.3: backwards compatibility for pre-1.13 Obsidian. When the
   *  declarative settings API is present (gated on the `SettingPage` export
   *  existing — a precise capability check, not a version guess), let the base
   *  class render from getSettingDefinitions() and index it for native search by
   *  delegating to super.display(). On OLDER Obsidian there's no declarative API
   *  (and super.display() is a no-op), so render the SAME settings imperatively
   *  (one section per tab) — no native search there, which is fine. Without this
   *  the Stashpad settings tab renders BLANK on older Obsidian. */
  hide(): void { saveTyped(); super.hide(); }

  /** 0.112.11: IMPERATIVE fallback ONLY. On 1.13+ Obsidian ignores display()
   *  whenever getSettingDefinitions() returns items — it renders declaratively
   *  via the base `update()` (a navigable page list + native search). So this
   *  runs only on pre-1.13 (no declarative API). It must NOT call super.display()
   *  — on 1.13 that renders nothing (the source of the earlier blank tab) and on
   *  pre-1.13 it's a no-op. Just render every tab's items inline.
   *
   *  CRITICAL: do NOT override `update()`. The base SettingTab.update() IS the
   *  1.13 declarative renderer + search indexer; overriding it (as 0.112.8 did,
   *  based on stale-Obsidian testing where update() didn't exist) blanks the tab
   *  and forces this imperative fallback. The `this.update?.()` refresh calls
   *  resolve to the base update() on 1.13 (re-render) and no-op on pre-1.13. */
  display(): void {
    const { containerEl } = this;
    containerEl.empty();
    for (const t of SETTINGS_TABS) {
      new Setting(containerEl).setName(t.label).setHeading();
      const items = this.itemsForTab(t.id);
      if (items) {
        for (const it of items as Array<{ render?: (s: Setting) => void; name?: string; desc?: string }>) {
          const s = new Setting(containerEl);
          if (typeof it.render === "function") it.render(s);
          else {
            if (it.name) s.setName(it.name);
            if (it.desc) s.setDesc(it.desc);
          }
        }
      } else {
        this.renderTabContent(containerEl, t.id);
      }
    }
  }

  /** 0.653.60 (review (q) r3 L5): redraw what's open after a change. On 1.13+
   *  that is update(): display() drew the old one-page layout into the hidden
   *  front page and left the open page as it was (choosing "Single folder" for
   *  the JD Index didn't show the folder field). */
  private refresh(): void {
    if (SettingPage) this.update(); else this.display();
  }

  getSettingDefinitions(): SettingDefinitionItem[] {
    // 0.268.7 diagnostic: the base `update()` calls this on every declarative
    // re-render, so the CALL RATE is the thing worth seeing. One line per open
    // is normal; a burst of them means something is driving update() in a loop
    // (see refreshSettingsIfStashpadsChanged in main.ts), which is the shape a
    // frozen settings window would have.
    const t0 = performance.now();
    const defs = this.buildSettingDefinitions();
    this.plugin.trace("settings:defs", { ms: Math.round(performance.now() - t0) });
    return this.instrumentDefs(defs, "");
  }

  /** 0.268.14: time EVERY settings item, not just the Hotkeys rows.
   *
   *  Hotkeys was instrumented alone because that was the reported symptom, and
   *  it came back innocent — 2-5ms, every time. Which leaves the possibility
   *  that the expensive thing is on another page, or in a page's own display(),
   *  and the trace simply had nothing to say about it. Wrapping centrally here
   *  covers every section without touching each renderer.
   *
   *  Timings aggregate per page and flush as ONE line per burst, so coverage
   *  goes up without the line count following it. */
  private instrumentDefs(items: SettingDefinitionItem[], path: string): SettingDefinitionItem[] {
    return items.map((it) => {
      const raw = it as unknown as Record<string, unknown>;
      const name = typeof raw.name === "string" ? raw.name : "?";
      const here = path ? `${path} › ${name}` : name;
      const out: Record<string, unknown> = { ...raw };

      if (typeof raw.render === "function") {
        const orig = raw.render as (s: Setting) => void;
        out.render = (s: Setting): void => {
          const t0 = performance.now();
          try { orig.call(this, s); }
          catch (e) {
            // 0.268.17: contain a row that throws.
            //
            // An exception here escaped into Obsidian's page builder, which
            // abandoned the rest of the page AND left the settings navigation
            // dead — after opening Hotkeys, no other section could be clicked.
            // One unrenderable row is a bad row; it is not a reason to lose the
            // whole settings window, and the containment costs nothing.
            //
            // Traced with the item's name, so the next occurrence identifies
            // itself instead of needing another round of instrumentation.
            this.plugin.trace("settings:item-error", {
              page: path || name, item: name,
              err: (e as Error)?.message ?? String(e),
            });
            try { s.setName(name); s.setDesc("This setting could not be displayed. See the debug trace."); } catch { /* last resort */ }
          }
          finally { this.noteItemRender(path || name, performance.now() - t0); }
        };
      }
      if (Array.isArray(raw.items)) {
        out.items = this.instrumentDefs(raw.items as SettingDefinitionItem[], here);
      }
      if (typeof raw.page === "function") {
        const origPage = raw.page as () => { display?: () => void };
        out.page = (): unknown => {
          // A page builds lazily on navigation, and its display() is where an
          // imperative tab does all its work — the begin/end pair is what makes
          // "opened this page, never finished" readable after a force-quit.
          this.plugin.trace("settings:page-begin", { page: here });
          const p = origPage.call(this);
          const disp = p?.display;
          if (typeof disp === "function") {
            p.display = (): void => {
              this.plugin.trace("settings:page-display-begin", { page: here });
              const t0 = performance.now();
              try { disp.call(p); }
              finally {
                this.plugin.trace("settings:page-display", { page: here, ms: Math.round(performance.now() - t0) });
              }
            };
          }
          return p;
        };
      }
      return out as unknown as SettingDefinitionItem;
    });
  }

  private buildSettingDefinitions(): SettingDefinitionItem[] {
    return SETTINGS_TABS.map((t) => {
      // Migrated tabs use declarative `items` (per-setting search). Unmigrated
      // tabs still render imperatively via a SettingPage (searchable by page
      // name only) — incremental Phase-2 migration, one tab per version.
      const items = this.itemsForTab(t.id);
      if (items) return { type: "page" as const, name: t.label, items };
      return {
        type: "page" as const,
        name: t.label,
        page: () => makeStashpadSubPage(t.label, (el) => this.renderTabContent(el, t.id)),
      };
    });
  }

  /** 0.94.1+: per-tab declarative item builders. Returns null for tabs not yet
   *  decomposed (those still render imperatively). */
  private itemsForTab(tab: SettingsTabId): SettingDefinitionItem[] | null {
    switch (tab) {
      case "help": return this.helpItems();
      case "hotkeys": return this.hotkeyItems();
      case "diagnostics": return this.diagnosticsItems();
      case "notifications": return this.notificationsItems();
      // General split into focused categories (0.110.0) — each pulls its bucket.
      case "foldersStorage": return this.buildGeneralCategories().foldersStorage;
      case "importExport": return this.buildGeneralCategories().importExport;
      case "datesTime": return this.buildGeneralCategories().datesTime;
      case "maintenance": return this.buildGeneralCategories().maintenance;
      // 0.121.9: "Behavior" merges the six toggle-only sections, each kept as a
      // labelled sub-heading so the groupings still read clearly.
      case "behaviors": {
        const c = this.buildGeneralCategories();
        return [
          this.headingDef("📋 List & Display"), ...c.listDisplay,
          this.headingDef("⏳ Time Window & Pinning"), ...c.timeWindow,
          this.headingDef("📎 Attachments & Media"), ...c.attachmentsMedia,
          this.headingDef("🙈 Privacy & Obscuring"), ...c.privacy,
          this.headingDef("✍️ Composer & Editing"), ...c.composerCopy,
          this.headingDef("🔗 Link Previews"), ...c.linkPreviews,
          this.headingDef("↕️ Moving Notes"), ...c.movingNotes,
          this.headingDef("🪟 Windows & Tabs"), ...c.windowsTabs,
          this.headingDef("🗑️ Deleting"), ...c.deleting,
        ];
      }
      // 0.121.9: "Organization Systems" merges JD Index + OKF as sub-sections.
      case "organizationSystems": return [
        this.headingDef("🔢 JD Index (Johnny Decimal)"), ...this.jdIndexItems(),
        this.headingDef("📚 Open Knowledge Format (OKF)"), ...this.okfItems(),
      ];
      case "noteActions": return [...this.noteActionsItems(), ...this.snippetsItems()];
      case "encryption": return this.encryptionItems();
      // 0.99.15: authorship/templates/jdindex decomposed too — static fields as
      // per-setting items, the per-folder editors as sectionDefs (rendered fresh
      // at display) — so individual settings are searchable, not just page names.
      case "authorship": return this.authorshipItems();
      case "templates": return this.templatesItems();
      default: return null;
    }
  }

  /** Dispatch to the right render method for a tab still on the imperative
   *  `page:` path (authorship/templates/jdindex). general/diagnostics/hotkeys
   *  are declarative `items` and never routed here. */
  private renderTabContent(parent: HTMLElement, tab: SettingsTabId): void {
    switch (tab) {
      case "authorship":  this.renderAuthorshipSection(parent); break;
      case "templates":   this.renderTemplatesTab(parent); break;
      // jdindex/okf now live under the "Organization Systems" tab (declarative
      // items via itemsForTab); hotkeys are declarative too — neither routed here.
    }
  }

  // ---------- Tabs ----------

  /** Help & Getting started (0.208.0).
   *
   *  Answers "what is this / how do I start / what can it do" in-app. Derived
   *  from source wherever possible — the command list comes from COMMAND_META
   *  and the version from manifest.json — so it can't silently drift as
   *  features land. When you add a command or a known issue elsewhere, it
   *  shows up (or should be added) here in the same change. */
  private helpItems(): SettingDefinitionItem[] {
    const items: SettingDefinitionItem[] = [];

    items.push(this.sectionDef("What this plugin is", "", (host) => {
      host.createEl("p", {
        text:
          "Stashpad turns a folder in your vault into a chat-style outliner: type a line, it becomes " +
          "a note; nest notes under each other to build a tree you can drill into.",
      });
      // This definition used to exist ONLY inside the Cross-Stashpad Search
      // Scope section, and only while you had zero Stashpads — i.e. it vanished
      // exactly when someone might come looking for it. It belongs here.
      host.createEl("p", {
        text:
          "A \"Stashpad\" is just a folder that contains a Stashpad-shaped note — one whose frontmatter " +
          "has both an `id` and a `parent`. There's no database and no registry: the notes are ordinary " +
          "markdown, and a folder stops being a Stashpad when those notes are gone. You can have as many " +
          "as you like.",
      });
    }, ["what", "intro", "getting started", "concept", "explain"]));

    items.push(this.renderDef(
      "Getting started",
      "Reopen the welcome walkthrough — name a folder, start fresh, or load example content.",
      (s) => s.addButton((b) => b.setButtonText("Open welcome").onClick(() => this.plugin.showWelcome())),
      ["welcome", "onboarding", "tutorial", "start", "help"],
    ));

    items.push(this.renderDef(
      "Example content",
      "Create a new folder of realistic example notes (a trip, a reading list, a few tasks) to see how nesting works. They're normal notes — delete them whenever.",
      (s) => s.addButton((b) => b.setButtonText("Create demo Stashpad").onClick(() => { void this.plugin.createDemoStashpad(); })),
      ["demo", "example", "sample", "try"],
    ));

    items.push(this.headingDef("✨ Features"));
    items.push(this.sectionDef("", "", (host) => {
      const ul = host.createEl("ul");
      for (const line of [
        "Chat-style composer — type a line, press Enter, it's a note.",
        "Nesting without limits: drill into any note and add notes under it.",
        "Tasks with due dates and reminders (start a line with []). Recurring tasks are experimental — see Known limitations.",
        "Move, merge, clone, and reorder notes from the keyboard.",
        "Per-folder colors, filters, and saved sort orders.",
        "Import from and export to plain markdown, plus a portable .stash bundle.",
        "Lockable folders (optional): give a folder a password and lock the notes you'd rather not leave in plaintext into encrypted files. Unlocking writes them back as normal notes.",
        "Secure folders (opt-in): every note stays encrypted on disk and is opened in memory. See Secure folders below.",
        "Readable leftovers: Encryption settings list text that's still readable though it belongs to something encrypted, like earlier versions of a locked note or ordinary files in a secure folder. Encrypt or delete it there. While there's any, a message says so once each time Obsidian starts.",
        "Replies to an encrypted note: what they quote from it is replaced with \"Response to secure note\" and its id, and comes back when the note is unlocked. Stashpad offers once to encrypt the replies too. If you choose Not now, they stay in the same list in Encryption settings.",
        "Sidebar panels: folders, a detail pane, and aggregate archive/trash views.",
        "On a slow or network drive: a background maintenance window (Maintenance tab) that holds Stashpad's whole-vault sweeps outside your working hours.",
        "On a shared network drive: Live refresh (Notifications tab, desktop) shows teammates' new, edited and deleted notes without restarting. Command: Check for notes changed on other computers.",
      ]) ul.createEl("li", { text: line });
    }, ["features", "what can it do"]));

    // 0.629.0 (secure folders step 5): the words live in src/secure-help.ts;
    // the key list is checked against src/secure-view.ts by a unit test, and
    // each key shows the user's own chord.
    items.push(this.headingDef("🔐 Secure folders"));
    items.push(this.sectionDef("", "", (host) => {
      host.createEl("p", { text: SECURE_HELP_INTRO });
      host.createEl("p", { text: SECURE_HELP_START });
      const list = (title: string, lines: readonly string[]): void => {
        new Setting(host).setName(title).setHeading();
        const ul = host.createEl("ul");
        for (const line of lines) ul.createEl("li", { text: line });
      };
      list("What works", SECURE_HELP_WORKS);
      list("Not yet", SECURE_HELP_NOT_YET);
      new Setting(host).setName("Keys").setHeading();
      host.createEl("p", {
        cls: "setting-item-description",
        text: "In an open secure folder: Up and Down move the cursor, Right or Enter opens a note, Left or Backspace goes " +
          "up a level, Space writes in the box, and Escape goes back to the list (or closes Find). These commands use " +
          "your own keys from the Hotkeys tab:",
      });
      const ul = host.createEl("ul");
      const bindings = this.plugin.settings.bindings;
      for (const id of [...SECURE_KEY_COMMANDS, ...SECURE_TAB_KEY_COMMANDS]) {
        const meta = COMMAND_META.find((m) => m.id === id);
        if (!meta) continue;
        const li = ul.createEl("li");
        li.createSpan({ text: meta.label });
        const chords = activeChords(bindings?.[id]);
        chords.forEach((c, i) => {
          li.appendText(i === 0 ? " " : " or ");
          li.createEl("code", { text: prettifyChord(c) });
        });
        if (!chords.length) li.createSpan({ cls: "stashpad-help-cmd-desc", text: " (no key; command palette)" });
      }
      list("What it protects, honestly", SECURE_HELP_HONEST);
    }, ["secure", "secure folder", "encrypted", "private", "recovery key", "keychain", "lock"]));

    items.push(this.headingDef("⌨️ Commands"));
    items.push(this.sectionDef("", "", (host) => {
      host.createEl("p", {
        cls: "setting-item-description",
        text:
          "Every command below is in the command palette (search \"Stashpad\") and can be given a hotkey " +
          "in the Hotkeys tab. The chord shown is Stashpad's own in-view default.",
      });
      const ul = host.createEl("ul");
      for (const m of COMMAND_META) {
        const li = ul.createEl("li");
        li.createSpan({ text: m.label });
        if (m.defaultPrimary) li.createEl("code", { text: ` ${m.defaultPrimary}` });
        li.createSpan({ cls: "stashpad-help-cmd-desc", text: ` — ${m.desc}` });
      }
    }, ["commands", "hotkeys", "shortcuts", "keyboard"]));

    items.push(this.headingDef("⚠️ Known limitations"));
    items.push(this.sectionDef("", "", (host) => {
      const ul = host.createEl("ul");
      for (const line of [
        "Requires Obsidian 1.13.0 or newer.",
        "Recurring tasks are EXPERIMENTAL. Repeat rules work, but they are not thoroughly tested across time zones, missed occurrences, or multi-device sync. Don't rely on them for anything with real consequences — keep a reminder you trust for deadlines that matter. A one-off due date and reminder is the well-trodden path.",
        "Very large folders (many thousands of notes in one Stashpad) can be slow to first paint; the render cache warms after the first visit.",
        "Encryption protects note contents at rest in your vault — it is not a substitute for full-disk encryption or a password manager.",
        "Lockable folders (secure folders work differently: see Secure folders above) lock a note's FILE on disk (into encrypted .stashenc files); it is NOT a “decrypted-in-RAM-only” model. So while a note is plaintext — before you lock it, or after you unlock it — other software may keep plaintext copies that Stashpad can't reach: Obsidian's File Recovery snapshots and Sync version history, other plugins' sidecar files (e.g. the Edit History plugin's .edtz), and OS-level backups (Time Machine, etc.). Encrypting a note does not retroactively purge those. Treat encryption as protecting a locked note going forward, not as guaranteeing no plaintext trace ever existed.",
        "Mobile supports the core outliner, but some desktop-only affordances (drag-to-reorder, pop-out windows) differ or are unavailable.",
      ]) ul.createEl("li", { text: line });
    }, ["limitations", "known issues", "bugs", "caveats"]));

    items.push(this.headingDef("ℹ️ About"));
    items.push(this.sectionDef("", "", (host) => {
      const version = this.plugin.manifest?.version ?? "unknown";
      host.createEl("p", { text: `Stashpad v${version}` });
      const p = host.createEl("p");
      p.createEl("a", { text: "Source, issues & changelog on GitHub", href: "https://github.com/grub-basket/SP" });
    }, ["about", "version", "github", "issues", "support", "changelog"]));

    return items;
  }

  /** Diagnostics tab: log + notification controls. Lifted verbatim
   *  from the pre-0.73.1 Log section. Inventory items A1–A4. */
  private diagnosticsItems(): SettingDefinitionItem[] {
    return [
      this.renderDef("Performance profiling", "Record timing for list rendering, body reads, and file writes. Turn on, use Stashpad normally (especially the slow operations), then run “Dump performance profile” from the command palette and share the result. Off = zero overhead.", (s) =>
        s.addToggle((t) => t.setValue(this.plugin.settings.enablePerfProfiling).onChange(async (v) => {
          this.plugin.settings.enablePerfProfiling = v;
          this.plugin.stampDiagnostic("perf", v);
          await this.plugin.saveSettings();
        })), ["perf", "profiling", "timing", "slow"]),

      this.renderDef("Capture errors", "Keep a local log of any unexpected error that comes from Stashpad itself — an uncaught exception or a failed background promise. Unlike the debug trace, this is always on, because a crash you didn't see coming can't be traced after the fact. Only Stashpad's own errors are logged, and only to a file in Stashpad's plugin folder — nothing is ever sent anywhere. Copy or clear the log from the command palette (\"Diagnostics: copy captured errors\"). Costs nothing until something actually throws.", (s) =>
        s.addToggle((t) => t.setValue(this.plugin.settings.captureErrors !== false).onChange(async (v) => {
          this.plugin.settings.captureErrors = v;
          await this.plugin.saveSettings();
          this.plugin.setErrorCapture(v);
        })), ["error", "crash", "exception", "capture", "log", "diagnostics"]),

      this.renderDef("Debug trace", "Record low-level diagnostic lines to an in-memory buffer while you reproduce a bug, then copy them below to share. Captures tap coordinates vs the row they resolve to, and — after a color change, a to-do toggle, or entering select mode — every change to the list's scroll position and content height for two seconds, which is how a list that moves when it shouldn't gets diagnosed on a real device. On phones and tablets it also records layout changes: screen and window size, rotation, safe-area insets, whether Obsidian is using its phone or tablet layout, sidebar movement, and taps near the screen edges. Kept in memory only, so nothing is written to disk unless you also turn on the setting below. Local only — no network; zero overhead when off.", (s) =>
        s.addToggle((t) => t.setValue(this.plugin.settings.debugTrace).onChange(async (v) => {
          this.plugin.settings.debugTrace = v;
          this.plugin.stampDiagnostic("trace", v);
          await this.plugin.saveSettings();
          if (v) this.plugin.traceLayoutSnapshot("trace-on");
          if (!v) await this.plugin.removeTraceFiles();
        })), ["debug", "trace", "diagnostics", "tap", "log"]),

      this.renderDef("Save the debug trace to disk", "Only useful for a bug that CRASHES Obsidian or hangs it badly enough to need a force-quit, which would otherwise take the trace with it. While on, a copy is written beside Stashpad's settings file about once a second and a marker is saved every quarter second; the previous session's copy is kept so you can retrieve it after a restart. Leave it off otherwise — the trace still records everything and both copy commands still work, so this only buys surviving a crash, and it writes to your disk continuously for as long as it's on. Turning it off deletes both copies.", (s) =>
        s.addToggle((t) => t.setValue(this.plugin.settings.debugTracePersist).onChange(async (v) => {
          this.plugin.settings.debugTracePersist = v;
          await this.plugin.saveSettings();
          if (!v) await this.plugin.removeTraceFiles();
        })), ["debug", "trace", "disk", "persist", "crash", "force-quit"]),

      this.renderDef("Log note opens (activity heatmap)", "Record when you open a Stashpad note so the activity heatmap can show a “Viewed” bucket. Off by default — opens are frequent and grow the action log; turn on only if you want to track what you looked at. Local only; nothing leaves your vault.", (s) =>
        s.addToggle((t) => t.setValue(this.plugin.settings.logNoteOpens).onChange(async (v) => {
          this.plugin.settings.logNoteOpens = v;
          await this.plugin.saveSettings();
        })), ["log", "open", "opens", "viewed", "heatmap", "activity", "track"]),

      this.renderDef("Copy / clear debug trace", "Copy the captured debug lines to the clipboard (paste them back to share), or clear the buffer to start a fresh capture.", (s) => {
        s.addButton((b) => b.setButtonText("Copy").onClick(async () => {
          const text = this.plugin.getDebugTrace();
          if (!text) { new Notice("Debug trace is empty — enable it and reproduce the issue first."); return; }
          try { await navigator.clipboard.writeText(text); new Notice("Debug trace copied."); }
          catch { new Notice("Couldn't access clipboard."); }
        }));
        s.addButton((b) => b.setButtonText("Clear").onClick(() => {
          this.plugin.clearDebugTrace(); new Notice("Debug trace cleared.");
        }));
      }, ["debug", "trace", "copy", "clear"]),

      this.renderDef("Open log file", "Append-only history of creates, deletes, parent changes, renames. Stored alongside the plugin's other private files.", (s) =>
        s.addButton((b) => b.setButtonText("Open log").onClick(async () => {
          const adapter = this.app.vault.adapter;
          const path = this.plugin.pluginPrivatePath("log.jsonl");
          if (!(await adapter.exists(path))) { new Notice("No log yet — make some changes first."); return; }
          const data = await adapter.read(path);
          new LogModal(this.app, data, path).open();
        })), ["log", "history", "diagnostics"]),
    ];
  }

  /** 0.110.0: Notifications tab — split out of Diagnostics. Toast history
   *  limit, per-category mute toggles, and the history browser. */
  private notificationsItems(): SettingDefinitionItem[] {
    // 0.693.3: read at each use; another device may change them while this is open.
    const muted = (): string[] => this.plugin.settings.mutedNotificationCategories ?? [];
    const categories = Object.keys(CATEGORY_LABELS) as NotificationCategory[];
    const s0 = this.plugin.settings;
    const people = this.plugin.collectKnownAuthors().filter((a) => a.id !== (s0.authorId ?? "").trim());
    const teamGroup: SettingDefinitionItem[] = [
      {
        type: "group",
        heading: "Team activity",
        items: [
          this.renderDef("Notify me about teammates’ notes",
            "When a teammate creates a note in a Stashpad folder, show a notification. Detected from the note’s author, so your own notes never notify.",
            (s) => s.addToggle((t) => t.setValue(s0.teamNotifications).onChange(async (v) => { s0.teamNotifications = v; await this.plugin.saveSettings(); this.plugin.restartTeamNotifyPoll(); })),
            ["team", "notify", "teammate", "activity", "multiplayer"]),
          this.renderDef("Also send desktop notifications",
            "In addition to the in-app toast, raise an operating-system notification so activity reaches you when Obsidian is in the background. Asks for permission the first time.",
            (s) => s.addToggle((t) => t.setValue(s0.teamNotificationsDesktop).onChange(async (v) => { s0.teamNotificationsDesktop = v; await this.plugin.saveSettings(); })),
            ["team", "desktop", "os", "notification", "background"]),
          this.renderDef("Watch only these folders",
            "Comma-separated folder paths. When set, only these folders notify and the rest go quiet — livestream one place a teammate is working. Leave empty to watch every Stashpad folder.",
            (s) => s.addText((t) => {
              t.setValue((s0.watchedFolders ?? []).join(", ")).setPlaceholder("Team, Projects/Q3");
              showReading(t.inputEl, s.descEl.createDiv(), (v) => readFolders(v, this.plugin.discoverStashpadFolders(), "every Stashpad folder"));
              // 0.494.0: suggest Stashpad folders for the item under the caret.
              new StringSuggest(this.app, t.inputEl, () => this.plugin.discoverStashpadFolders(), { list: /,/, onPick: () => commit() });
              const commit = saveListOnLeave(t.inputEl, { ...folderList, now: () => s0.watchedFolders ?? [], save: (v) => { s0.watchedFolders = v; return this.plugin.saveSettings(); } });
            }),
            ["team", "watch", "folder", "livestream", "follow"]),
          this.renderDef("Network-drive check interval (seconds)",
            "For shared vaults on a network drive: Obsidian's file-change events don't cross machines, so a teammate's note written on another computer isn't detected live. Stashpad periodically re-scans your watched/Stashpad folders to catch those. 90 is a good default; raise it to reduce scanning, or set 0 to turn the scan off (file events only — fine for a purely local vault).",
            (s) => s.addText((t) => {
              t.setValue(String(s0.teamNotifyPollSeconds ?? 90)).setPlaceholder("90");
              const commit = async () => {
                const n = parseInt(t.getValue(), 10);
                s0.teamNotifyPollSeconds = Number.isFinite(n) && n >= 0 ? n : 90;
                t.setValue(String(s0.teamNotifyPollSeconds));
                await this.plugin.saveSettings();
                this.plugin.restartTeamNotifyPoll();
              };
              t.inputEl.type = "number";
              saveOnLeave(t.inputEl, commit);
            }),
            ["team", "network", "drive", "poll", "interval", "scan", "shared"]),
          // 0.624.0: live refresh (src/live-refresh.ts).
          this.renderDef("Live refresh (desktop)",
            "For a vault on a network drive: every few seconds, re-read notes that other computers added, changed or deleted in your Stashpad folders, so they show without restarting Obsidian. Only reads the drive; never changes it. Leave this off if the Shared Drive Refresh plugin is on: it does the same for the whole vault, and both would read the drive twice. If you share a drop folder or use auto-import, turn those on for one computer only, or every computer imports the same file.",
            (s) => s.addToggle((t) => t.setValue(s0.liveRefresh).onChange(async (v) => {
              s0.liveRefresh = v;
              await this.plugin.saveSettings();
              this.plugin.restartLiveRefresh();
            })),
            ["live", "refresh", "network", "drive", "shared", "coworker", "reload", "restart", "changes"]),
          this.renderDef("Live refresh: check every (seconds)",
            "How soon other people's changes show when live refresh is on. 15 is a good default; the lowest is 5.",
            (s) => s.addText((t) => {
              t.setValue(String(s0.liveRefreshSeconds ?? 15)).setPlaceholder("15");
              const commit = async () => {
                const n = parseInt(t.getValue(), 10);
                s0.liveRefreshSeconds = Number.isFinite(n) ? Math.max(5, n) : 15;
                t.setValue(String(s0.liveRefreshSeconds));
                await this.plugin.saveSettings();
                this.plugin.restartLiveRefresh();
              };
              t.inputEl.type = "number";
              t.inputEl.min = "5";
              saveOnLeave(t.inputEl, commit);
            }),
            ["live", "refresh", "interval", "seconds", "network", "drive"]),
          this.renderDef("Mute these folders",
            "Comma-separated folder paths that should never notify, even when watched.",
            (s) => s.addText((t) => {
              t.setValue((s0.mutedFolders ?? []).join(", ")).setPlaceholder("Scratch, Archive");
              showReading(t.inputEl, s.descEl.createDiv(), (v) => readFolders(v, this.plugin.discoverStashpadFolders(), "no folder is muted"));
              // 0.494.0: suggest Stashpad folders for the item under the caret.
              new StringSuggest(this.app, t.inputEl, () => this.plugin.discoverStashpadFolders(), { list: /,/, onPick: () => commit() });
              const commit = saveListOnLeave(t.inputEl, { ...folderList, now: () => s0.mutedFolders ?? [], save: (v) => { s0.mutedFolders = v; return this.plugin.saveSettings(); } });
            }),
            ["team", "mute", "folder", "silence"]),
          ...(people.length ? [{
            type: "group" as const,
            heading: "Per-person notifications",
            items: people.map((pn) => this.renderDef(pn.name || pn.id,
              "Turn off to silence notifications for this teammate’s notes.",
              (s) => s.addToggle((t) => t.setValue(!(s0.mutedAuthors ?? []).includes(pn.id)).onChange(async (on) => {
                s0.mutedAuthors = on ? (s0.mutedAuthors ?? []).filter((x) => x !== pn.id) : withRow(s0.mutedAuthors ?? [], pn.id);
                await this.plugin.saveSettings();
              })),
              ["team", "mute", "person", "author", pn.name])),
          } as SettingDefinitionItem] : []),
        ],
      } as SettingDefinitionItem,
    ];
    return [
      ...teamGroup,
      this.renderDef("Link receipts stay until dismissed",
        "When an obsidian://stashpad link opens a note, the confirmation toast stays on screen until you dismiss it, instead of fading after a few seconds. On by default: the receipt is there to prove the link worked for someone who wasn’t watching the screen — especially with “new tabs open in the background” on, where a working link and a dropped one look identical. Turn it off for an ordinary short toast; either way it’s recorded in the notification history and in Recent links. Silence receipts entirely with the “Links” category below.",
        (s) => s.addToggle((t) => t.setValue(s0.deepLinkReceiptSticky).onChange(async (v) => { s0.deepLinkReceiptSticky = v; await this.plugin.saveSettings(); })),
        ["link", "deep link", "receipt", "sticky", "persistent", "toast", "notification"]),
      this.renderDef("Open a clipboard link at startup",
        "When Obsidian starts, if the clipboard holds an obsidian://stashpad link for this vault that hasn’t been acted on before, open it — and show a notification with a “Close it” button in case it wasn’t wanted. This is the fallback for a link clicked while Obsidian was closed, which the app can dispatch before Stashpad exists to receive it. It cannot nag: each link is acted on once ever (the link log remembers), a link you copied yourself is never re-opened, and it stands down entirely if a link already opened this session. Desktop only — reading the clipboard on a phone is a visible, permissioned act, and doing it unprompted at every launch isn’t worth a fallback.",
        (s) => s.addToggle((t) => t.setValue(s0.openClipboardLinkOnLaunch).onChange(async (v) => { s0.openClipboardLinkOnLaunch = v; await this.plugin.saveSettings(); })),
        ["link", "clipboard", "startup", "launch", "deep link", "paste", "open"]),
      this.renderDef("Recent links",
        "Every obsidian://stashpad link this vault has copied, received, or found on the clipboard — with what became of each one: opened, revealed an already-open tab, not found here, or never used. This is where to look when a link seems not to have worked: a link that arrived leaves an entry, so an absence means it never reached Stashpad at all.",
        (s) => s.addButton((b) => b.setButtonText("View recent links").onClick(() => void this.plugin.openRecentLinks())),
        ["link", "deep link", "history", "log", "recent", "clipboard"]),
      this.renderDef("Link history limit",
        "How many link-log entries to keep. 0 (the default) keeps everything — the log answers questions about links you sent weeks ago, so it doesn’t discard by default. The same value can be edited inside the Recent links view, which also shows the current entry count.",
        (s) => s.addText((t) => {
          t.setValue(String(this.plugin.settings.linkLogLimit ?? 0)).setPlaceholder("0");
          // Commit on blur/Enter, not per keystroke: setLimit TRIMS, so typing
          // "500" would pass through 5 and throw away everything but the last
          // five entries on the way to the number meant.
          const commit = async (): Promise<void> => {
            const n = parseInt(t.getValue(), 10);
            if (!Number.isFinite(n) || n < 0) { t.setValue(String(this.plugin.settings.linkLogLimit ?? 0)); return; }
            this.plugin.settings.linkLogLimit = n;
            this.plugin.linkLog.setLimit(n);
            await this.plugin.saveSettings();
          };
          saveOnLeave(t.inputEl, commit);
        }), ["link", "history", "limit", "retention", "log"]),
      this.renderDef("Notification history limit", "Maximum number of notifications kept in the persistent history. Set to 0 for unlimited (the file size grows with usage; expect a few hundred KB per ~5000 entries). Default: 5000.", (s) =>
        s.addText((t) => {
          t.setValue(String(this.plugin.settings.notificationHistoryLimit ?? 5000)).setPlaceholder("5000");
          // Commit on blur/Enter, NOT per keystroke: setHistoryLimit prunes, so
          // typing "5000" would transiently apply 5 and a notification arriving
          // mid-type would truncate the history to 5 permanently. Reject NaN /
          // negatives (restore the prior value). 0.140.11
          const commit = async () => {
            const n = parseInt(t.getValue(), 10);
            if (!Number.isFinite(n) || n < 0) { t.setValue(String(this.plugin.settings.notificationHistoryLimit ?? 5000)); return; }
            this.plugin.settings.notificationHistoryLimit = n;
            this.plugin.notifications.setHistoryLimit(n);
            await this.plugin.saveSettings();
          };
          saveOnLeave(t.inputEl, commit);
        }), ["notification", "history", "limit"]),

      {
        type: "group",
        heading: "Mute notification categories",
        items: categories.map((cat) => {
          const meta = CATEGORY_LABELS[cat];
          return this.renderDef(meta.label, meta.desc, (s) =>
            s.addToggle((t) => t.setValue(!muted().includes(cat)).onChange(async (showOn) => {
              const muteOn = !showOn;
              this.plugin.settings.mutedNotificationCategories = muteOn ? withRow(muted(), cat) : muted().filter((x) => x !== cat);
              this.plugin.notifications.setMuted(cat, muteOn);
              await this.plugin.saveSettings();
            })), ["notification", "mute", "toast", "category"]);
        }),
      } as SettingDefinitionItem,

      this.renderDef("Notification history", `Browse recorded notifications (${((this.plugin.settings.notificationHistoryLimit ?? 5000) > 0) ? "up to " + (this.plugin.settings.notificationHistoryLimit ?? 5000) + ", per the limit above" : "unlimited, per the limit above"}). Filter by category. Live-updates as new notifications arrive. Muted categories still appear here so you can review what was suppressed.`, (s) =>
        s.addButton((b) => b.setButtonText("View notification history").onClick(() => {
          new NotificationHistoryModal(
            this.app,
            this.plugin.notifications,
            async (folder) => {
              const adapter = this.app.vault.adapter;
              const path = this.plugin.pluginPrivatePath("log.jsonl");
              if (!(await adapter.exists(path))) { new Notice("No log yet — make some changes first."); return; }
              const data = await adapter.read(path);
              new LogModal(this.app, data, path).open();
              void folder;
            },
            this.plugin.settings.authorId || null,
            (id) => this.plugin.lookupNoteAuthorIds(id),
          ).open();
        })), ["notification", "history", "panel"]),
    ];
  }

  /** Templates tab: color aliases per Stashpad + note templates per
   *  Stashpad. Inventory items C15, C16. */
  private renderTemplatesTab(parent: HTMLElement): void {
    this.renderColorAliasesSection(parent);
    this.renderNoteTemplatesSection(parent);
  }

  /** 0.94.1: build a SettingDefinitionRender for a simple setting — the def's
   *  name/desc/aliases feed Obsidian's native settings search; `build` reuses
   *  the existing imperative row code on the Setting the API hands us. */
  private renderDef(
    name: string,
    desc: string,
    build: (s: Setting) => void,
    aliases?: string[],
  ): SettingDefinitionItem {
    // 0.112.5: try/catch so a single throwing control (e.g. a missing Obsidian
    // API on an older build) degrades to a labelled row instead of aborting the
    // ENTIRE declarative settings render and blanking every later section.
    return { name, desc, aliases, render: (s: Setting) => {
      s.setName(name).setDesc(desc);
      try { build(s); } catch (e) { console.error(`[Stashpad] settings control "${name}" failed to render:`, e); }
    } };
  }

  /** 0.734.0: the picker for one of the two double-click settings: every note
   *  action by group, nothing, or any Obsidian command. */
  private doubleClickDef(name: string, desc: string, key: "doubleClickAction" | "doubleTapAction"): SettingDefinitionItem {
    const CHOOSE = "choose-command";
    return this.renderDef(name, desc, (s) => {
      s.addDropdown((d) => {
        const current = (): string => doubleClickActionFor(this.plugin.settings, key === "doubleTapAction");
        const fill = (): void => {
          const sel = d.selectEl;
          sel.empty();
          d.addOption(DOUBLE_CLICK_NONE, "Nothing (just select)");
          for (const group of new Set(DOUBLE_CLICK_ACTIONS.map((a) => a.group))) {
            const g = sel.createEl("optgroup", { attr: { label: group } });
            for (const a of DOUBLE_CLICK_ACTIONS) {
              if (a.group !== group) continue;
              g.createEl("option", { value: a.id, text: a.id === DOUBLE_CLICK_DEFAULT ? `${a.label} (go inside it)` : a.label });
            }
          }
          const g = sel.createEl("optgroup", { attr: { label: "Obsidian command" } });
          const cur = current();
          if (cur.startsWith("cmd:")) {
            const cid = cur.slice(4);
            const cmd = this.app.commands?.commands?.[cid];
            g.createEl("option", { value: cur, text: cmd ? cmd.name || cid : `${cid} (not available)` });
          }
          g.createEl("option", { value: CHOOSE, text: "Choose a command…" });
          d.setValue(cur);
        };
        const save = async (v: string): Promise<void> => {
          this.plugin.settings[key] = v;
          await this.plugin.saveSettings();
          fill();
        };
        fill();
        d.onChange(async (v) => {
          if (v !== CHOOSE) { await save(v); return; }
          d.setValue(current()); // closing the picker without a pick changes nothing
          new CommandPickModal(this.app, (id) => save(`cmd:${id}`)).open();
        });
      });
    }, ["double", "click", "tap", "gesture", "open", "focus", "edit", "navigate"]);
  }

  /** 0.94.3: a declarative item whose render builds a whole MULTI-element
   *  section FRESH at display time (so folder-dependent content is never stale).
   *  Searchable by the section name/aliases. Strips the default row chrome and
   *  hands the section a plain host element to fill. */
  /** 0.272.0: the quick-action (star) menu customization — one checkbox per
   *  catalog action; checked ones make up `quickMenuActions` in catalog order.
   *  Emptying every box hides the star button entirely. */
  /** 0.320.3: the dedicated "Note Actions & Menus" tab — every note-action
   *  customization in one place, each with a visible heading + explainer. */
  private noteActionsItems(): SettingDefinitionItem[] {
    return [this.sectionDef("Note actions & menus", "star menu item buttons right-click menu actions menu zap lightning toolbar command icons custom command submenu", (host) => {
      // 0.321.3 (user): one self-owned container with a master rebuild, so an
      // icon change (or any edit) re-walks the whole page and updates every place
      // that action's icon appears.
      const box = host.createDiv();
      const rebuild = (): void => { box.empty(); buildAll(box); };
      const buildAll = (h: HTMLElement): void => {
        h.createDiv({ cls: "setting-item-description", text: "Customize the buttons and menus on every Stashpad note — the star menu, the buttons on each row, the right-click / ⋮ menu, the ⚡ actions menu in the toolbar, and the icon each action uses. Nothing here changes what an action DOES, only where it appears." });
        this.quickMenuBody(h, rebuild);
        this.itemButtonsBody(h, rebuild);
        this.contextMenuBody(h, rebuild);
        this.zapMenuBody(h, rebuild);
        this.deviceLimitedBody(h, rebuild);
        this.iconRegistryBody(h, rebuild);
        this.composerActionButtonBody(h);
        this.reactionsBody(h, rebuild);
      };
      buildAll(box);
    }, ["quick", "menu", "star", "item", "button", "context", "right click", "icon", "registry", "custom command", "submenu", "actions menu", "zap", "lightning", "toolbar", "reaction", "reactions", "emoji", "favorite", "favorites", "preset", "presets", "preview", "preview button", "make child", "mobile"])];
  }

  /** 0.459.0: manage the emoji reaction picker's Favorites (pinned emoji shown
   *  first) and Presets (the default quick-pick row before any favorites exist,
   *  and always visible in the picker's Edit mode). Both are also editable from
   *  the picker itself; this is the discoverable home for them. */
  private reactionsBody(host: HTMLElement, rebuild: () => void): void {
    new Setting(host).setName("Emoji reactions").setHeading();
    host.createDiv({ cls: "setting-item-description", text: "Customize the emoji reaction picker (the smile+ button on each note). Favorites are your pinned emoji, shown first. Presets are the default quick-pick row shown until you pin any favorites — and always shown in the picker's Edit mode so you can pin from them." });

    const editorRow = (opts: {
      label: string; desc: string;
      get: () => string[]; set: (next: string[]) => Promise<void>;
      resetLabel: string; reset: () => Promise<void>; resetEnabled: () => boolean;
    }): void => {
      const { label, desc, get, set, resetLabel, reset, resetEnabled } = opts;
      new Setting(host).setName(label).setDesc(desc);
      const wrap = host.createDiv({ cls: "stashpad-reaction-settings-editor" });
      const chips = wrap.createDiv({ cls: "stashpad-reaction-settings-chips" });
      // Forward-declared so renderChips/results can refresh the reset button's
      // enabled state after every mutation (it's always shown, greyed when N/A).
      let refreshReset = (): void => {};
      const renderChips = (): void => {
        chips.empty();
        const list = get();
        if (!list.length) { chips.createSpan({ cls: "setting-item-description", text: "None." }); return; }
        list.forEach((emoji, i) => {
          const chip = chips.createDiv({ cls: "stashpad-reaction-settings-chip" });
          chip.createSpan({ cls: "stashpad-reaction-settings-glyph", text: emoji });
          // reorder + remove controls
          const mk = (icon: string, title: string, disabled: boolean, fn: () => Promise<void>): void => {
            const b = chip.createEl("button", { cls: "stashpad-reaction-settings-chipbtn", title });
            setIcon(b, icon);
            if (disabled) b.disabled = true;
            else b.onclick = async () => { await fn(); renderChips(); refreshReset(); };
          };
          mk("chevron-left", "Move left", i === 0, async () => { await set(movedRow(get(), list, i, i - 1)); });
          mk("chevron-right", "Move right", i === list.length - 1, async () => { await set(movedRow(get(), list, i, i + 1)); });
          mk("x", "Remove", false, async () => { await set(withoutRow(get(), list, i)); });
        });
      };
      renderChips();

      const add = new Setting(wrap).setClass("stashpad-reaction-settings-add");
      // Live search results under the input — you can see which emoji match and
      // click one to add it (Enter still adds the top match).
      const results = wrap.createDiv({ cls: "stashpad-reaction-settings-results is-empty" });
      let query = "";
      const tryAdd = async (emoji: string, clearInput: () => void): Promise<boolean> => {
        if (!emoji) { new Notice("No emoji matched that."); return false; }
        if (get().includes(emoji)) { new Notice(`${emoji} is already in the list.`); return false; }
        await set([...get(), emoji]);
        clearInput(); query = "";
        renderChips(); refreshReset(); renderResults();
        return true;
      };
      const renderResults = (): void => {
        results.empty();
        const q = query.trim();
        results.toggleClass("is-empty", q.length === 0);
        if (!q) return;
        const have = new Set(get());
        const matches = searchEmoji(q, 24);
        // A typed/pasted literal glyph that search wouldn't surface: offer it too.
        const literal = firstEmojiForQuery(q);
        const shown: Array<{ emoji: string; name: string }> = [];
        if (literal && !matches.some((m) => m.emoji === literal)) shown.push({ emoji: literal, name: "typed emoji" });
        for (const m of matches) shown.push({ emoji: m.emoji, name: m.name });
        if (!shown.length) { results.createSpan({ cls: "setting-item-description", text: "No emoji match." }); return; }
        for (const { emoji, name } of shown) {
          const already = have.has(emoji);
          const b = results.createEl("button", { cls: "stashpad-reaction-settings-result" + (already ? " is-added" : ""), text: emoji, title: already ? `${name} — already added` : name });
          if (already) b.disabled = true;
          else b.onclick = () => { void tryAdd(emoji, () => { const input = add.controlEl.querySelector("input"); if (input) (input).value = ""; }); };
        }
      };
      add.addText((t) => {
        t.setPlaceholder("emoji, name or :code: (e.g. 🎯, rocket, :tada:)").onChange((v) => { query = v; renderResults(); });
        t.inputEl.addEventListener("keydown", (e) => {
          if (e.key !== "Enter") return;
          e.preventDefault();
          void tryAdd(firstEmojiForQuery(query), () => t.setValue(""));
        });
      });
      add.addButton((b) => b.setButtonText("Add").setCta().onClick(async () => {
        await tryAdd(firstEmojiForQuery(query), () => { const input = add.controlEl.querySelector("input"); if (input) (input).value = ""; });
      }));
      add.addExtraButton((b) => {
        const apply = (): void => { b.setDisabled(!resetEnabled()); };
        b.setIcon("rotate-ccw").setTooltip(resetLabel).onClick(async () => { await reset(); rebuild(); });
        refreshReset = apply;
        apply();
      });
    };

    editorRow({
      label: "Favorites",
      desc: "Pinned emoji shown first in the picker. Empty = the presets are shown instead.",
      get: () => this.plugin.settings.favoriteReactions ?? [],
      set: async (next) => { this.plugin.settings.favoriteReactions = next; await this.plugin.saveSettings(); },
      resetLabel: "Clear all favorites",
      reset: async () => { this.plugin.settings.favoriteReactions = []; await this.plugin.saveSettings(); },
      resetEnabled: () => (this.plugin.settings.favoriteReactions?.length ?? 0) > 0,
    });

    editorRow({
      label: "Presets",
      desc: "The default quick-pick row. Shown until you pin favorites, and always in the picker's Edit mode.",
      get: () => this.plugin.settings.presetReactions ?? [...QUICK_REACTIONS],
      set: async (next) => { this.plugin.settings.presetReactions = next; await this.plugin.saveSettings(); },
      resetLabel: "Reset presets to defaults",
      reset: async () => { this.plugin.settings.presetReactions = null; await this.plugin.saveSettings(); },
      resetEnabled: () => (this.plugin.settings.presetReactions ?? null) !== null,
    });
  }

  /** 0.363.2: the configurable composer action-bar button. Runs one Obsidian
   *  command id (default: the command palette); empty hides the button. Text
   *  field so third-party command-palette users can point it at their own id. */
  private composerActionButtonBody(host: HTMLElement): void {
    // A Setting heading, not a manual h4 (store lint: no-manual-html-headings).
    new Setting(host).setName("Composer command button").setHeading();
    host.createDiv({ cls: "setting-item-description", text: "The button to the right of the deep-link button (on a phone: “Command button” on its bars) runs an Obsidian command. Default: the command palette. To use a third-party palette, enter its command id (e.g. from a plugin's command). Leave empty to hide the button." });
    new Setting(host)
      .setName("Command id")
      .setDesc("The Obsidian command this button runs.")
      .addText((t) => {
        t.setPlaceholder("command-palette:open")
          .setValue(this.plugin.settings.composerActionCommand ?? "")
          .onChange(async (v) => {
            this.plugin.settings.composerActionCommand = v.trim();
            await this.plugin.saveSettings();
            this.plugin.refreshAllStashpadViews();
          });
        new CommandSuggest(this.app, t.inputEl);
      });
  }

  /** 0.338.0: Snippets & formatting-toolbar customization. Each snippet can be a
   *  toolbar button and/or a typed auto-expansion, with template variables. */
  private snippetsItems(): SettingDefinitionItem[] {
    return [this.sectionDef("Snippets and Formatting Toolbar", "snippet toolbar formatting template expand trigger button espanso variable date reorder hide icon heading bold highlight code block phone text box composer attach full editor overflow", (host) => {
      const box = host.createDiv();
      const rebuild = (): void => { box.empty(); build(box); };
      const build = (h: HTMLElement): void => {
        // 0.351.0: a master heading for the whole section, then the formatting-
        // toolbar customization, then the snippets list beneath it.
        this.sectionHeader(h, "Snippets and Formatting Toolbar", "Customize the formatting toolbar that sits above the composer and the note editor — reorder its buttons, hide the ones you don't use, change their icons — and manage your reusable text snippets.");
        this.toolbarButtonsBody(h, rebuild);
        this.phoneBarsBody(h);
        this.sectionHeader(h, "✂️ Snippets", "Reusable text for the composer / edit toolbar. A snippet can show as a toolbar button, and/or auto-expand when you type its trigger followed by a space. Values support template variables: {{date}}, {{time}}, {{date:FORMAT}}, {{title}} (date/time use your core Templates plugin format). Snippets without a button live in the toolbar's Snippets menu.");
        const list = this.plugin.settings.snippets ?? [];
        if (list.length === 0) h.createEl("p", { cls: "setting-item-description", text: "No snippets yet — add one below." });
        for (const sn of list) {
          const off = sn.enabled === false; // 0.346.0
          const desc = [sn.trigger ? `trigger “${sn.trigger}”${sn.caseSensitive ? " (case-sensitive)" : ""}` : null, sn.button ? (sn.buttonPlatform ? `toolbar button (${sn.buttonPlatform} only)` : "toolbar button") : "in menu", off ? "disabled" : null].filter(Boolean).join(" · ");
          const row = new Setting(h).setName(`${sn.name || "(unnamed)"}${off ? " (off)" : ""}`).setDesc(desc);
          if (off) row.setClass("stashpad-snippet-off"); // 0.346.0: muted when deactivated
          // 0.431.0: show the snippet's toolbar icon in its row (it was invisible
          // here, unlike the built-in toolbar buttons which show their icon).
          if (sn.button && sn.icon) {
            const ic = createSpan({ cls: "stashpad-snippet-row-icon" });
            setIcon(ic, sn.icon);
            row.nameEl.prepend(ic);
          }
          // 0.346.0: enable/disable without deleting.
          row.addToggle((t) => t.setValue(!off).setTooltip("Active").onChange(async (v) => {
            this.plugin.settings.snippets = (this.plugin.settings.snippets ?? []).map((x) => x.id === sn.id ? { ...x, enabled: v } : x);
            await this.plugin.saveSettings();
            this.plugin.refreshAllStashpadViews();
            rebuild();
          }));
          row.addExtraButton((b) => b.setIcon("pencil").setTooltip("Edit").onClick(() => {
            new SnippetEditModal(this.app, sn, async (updated) => {
              this.plugin.settings.snippets = (this.plugin.settings.snippets ?? []).map((x) => x.id === updated.id ? updated : x);
              await this.plugin.saveSettings();
              this.plugin.refreshAllStashpadViews();
              rebuild();
            }, this.plugin.settings.snippets ?? []).open();
          }));
          row.addExtraButton((b) => b.setIcon("trash").setTooltip("Delete").onClick(async () => {
            this.plugin.settings.snippets = (this.plugin.settings.snippets ?? []).filter((x) => x.id !== sn.id);
            await this.plugin.saveSettings();
            this.plugin.refreshAllStashpadViews();
            rebuild();
          }));
        }
        const addRow = new Setting(h);
        addRow.addButton((b) => b.setButtonText("Add snippet").setCta().onClick(() => {
          new SnippetEditModal(this.app, makeSnippet(), async (created) => {
            this.plugin.settings.snippets = [...(this.plugin.settings.snippets ?? []), created];
            await this.plugin.saveSettings();
            this.plugin.refreshAllStashpadViews();
            rebuild();
          }, this.plugin.settings.snippets ?? []).open();
        }));
        addRow.addButton((b) => b.setButtonText("Import CSV/TSV…").onClick(() => {
          new SnippetImportModal(this.app, this.plugin.settings.snippets ?? [], async (merged, stats) => {
            this.plugin.settings.snippets = merged;
            await this.plugin.saveSettings();
            this.plugin.refreshAllStashpadViews();
            new Notice(`Imported: ${stats.added} added, ${stats.skipped} duplicate(s) skipped, ${stats.conflicts} conflict(s).`);
            rebuild();
          }).open();
        }));
      };
      build(box);
    }, ["snippet", "toolbar", "template", "expand", "trigger", "button", "espanso", "variable"])];
  }

  /** 0.351.0: the built-in formatting-toolbar customization — a reorderable list
   *  of every built-in button with a show/hide toggle and an icon override. The
   *  full effective order is persisted the moment anything is touched, so a saved
   *  config always carries the complete ordering (unconfigured = default order). */
  private toolbarButtonsBody(host: HTMLElement, rebuild: () => void): void {
    this.sectionHeader(host, "🧰 Toolbar buttons", "The built-in buttons on the formatting toolbar (above the composer and note editor). Drag with the arrows to reorder, toggle a button off to hide it, choose whether it shows on desktop, mobile or both, or type a Lucide icon name to change its icon. Snippet buttons are managed below and can be placed at the start or end of the bar per snippet.");
    const listBox = host.createDiv({ cls: "stashpad-action-builder" });
    // Persist the full current effective order (all built-ins, in order) so
    // reorder / hide / icon all round-trip; an empty override array = defaults.
    // 0.693.3: `change` gets the rows as they are now, not as they were drawn.
    type Row = ReturnType<typeof resolveToolbarButtons>[number];
    const edit = async (change: (rows: Row[]) => Row[]): Promise<void> => {
      this.plugin.settings.toolbarButtons = change(resolveToolbarButtons(this.plugin.settings.toolbarButtons)).map(({ def, hidden, icon, platform }) => {
        const entry: ToolbarButtonConfig = { id: def.id };
        if (hidden) entry.hidden = true;
        if (icon && icon !== def.icon) entry.icon = icon;
        // 0.602.0: a fixed `onlyOn` button isn't a choice, so it isn't saved.
        if (!def.onlyOn && platform !== "both") entry.platform = platform;
        return entry;
      });
      await this.plugin.saveSettings();
      this.plugin.refreshAllStashpadViews();
      render();
    };
    const render = (): void => { listBox.empty(); build(); };
    const build = (): void => {
      const rows = resolveToolbarButtons(this.plugin.settings.toolbarButtons);
      rows.forEach((r, i) => {
        const { def, hidden, icon } = r;
        const move = (by: 1 | -1): Promise<void> => edit((now) => {
          const ids = now.map((x) => x.def.id), at = ids.indexOf(def.id), to = at + by;
          return to < 0 || to >= ids.length ? now : movedRow(ids, ids, at, to).map((id) => now[ids.indexOf(id)]);
        });
        const set = (patch: Partial<Row>): Promise<void> => edit((now) => now.map((x) => (x.def.id === def.id ? { ...x, ...patch } : x)));
        const row = new Setting(listBox).setName(def.title + (hidden ? " (hidden)" : ""));
        if (hidden) row.setClass("stashpad-snippet-off");
        const ic = row.nameEl.createSpan({ cls: "stashpad-cmdicon-preview" });
        setIcon(ic, icon); row.nameEl.prepend(ic);
        row.addExtraButton((b) => b.setIcon("arrow-up").setTooltip("Move up").setDisabled(i === 0).onClick(() => move(-1)));
        row.addExtraButton((b) => b.setIcon("arrow-down").setTooltip("Move down").setDisabled(i === rows.length - 1).onClick(() => move(1)));
        row.addToggle((t) => t.setValue(!hidden).setTooltip("Show on toolbar").onChange((v) => set({ hidden: !v })));
        // 0.602.0: which devices show it. A button that only works on one kind
        // of device (the keyboard lock) says so instead of offering a choice.
        row.setClass("stashpad-toolbar-btn-row");
        if (def.onlyOn) {
          const fixed = row.controlEl.createSpan({ cls: "setting-item-description", text: TOOLBAR_PLATFORM_SHORT[def.onlyOn] });
          fixed.title = `${TOOLBAR_PLATFORM_LABELS[def.onlyOn]} — this button only works there`;
        } else {
          row.addDropdown((d) => {
            for (const p of ["both", "desktop", "mobile"] as const) d.addOption(p, TOOLBAR_PLATFORM_SHORT[p]);
            d.selectEl.title = "Show this button on desktop, mobile or both";
            d.setValue(r.platform).onChange((v) => set({ platform: readToolbarPlatform(v) }));
          });
        }
        row.addText((t) => {
          new IconSuggest(this.app, t.inputEl);
          t.setValue(icon).setPlaceholder(def.icon);
          t.inputEl.addClass("stashpad-cmdicon-input");
          saveOnLeave(t.inputEl, () => set({ icon: t.getValue().trim().replace(/^lucide-/, "") || def.icon }));
        });
        row.addExtraButton((b) => b.setIcon("rotate-ccw").setTooltip("Reset icon to default").onClick(() => set({ icon: def.icon })));
      });
      const resetRow = new Setting(listBox);
      resetRow.addButton((b) => b.setButtonText("Reset toolbar to defaults").setWarning().onClick(async () => {
        this.plugin.settings.toolbarButtons = [];
        await this.plugin.saveSettings();
        this.plugin.refreshAllStashpadViews();
        render();
      }));
    };
    build();
  }

  /** The phone bar the settings below are showing. */
  private phoneBarEdited = "main";

  /** What the button lists of the phone bars have in common. */
  private phoneButtonList(host: HTMLElement, place: PhoneBarPlace, get: () => string[], set: (ids: string[]) => void, empty: string, resetTo?: readonly string[]): void {
    this.actionListBuilder(host, get,
      (ids) => {
        set(ids);
        window.setTimeout(() => this.plugin.refreshAllStashpadViews(), 0);
      },
      empty,
      {
        defs: phoneBarItems(place),
        resetTo,
        // Null = a command, which the builder names itself.
        labelFor: (id) => {
          const def = phoneBarItem(id);
          if (!def) return null;
          const why = phoneBarBlocked(id, this.plugin.settings);
          return { icon: phoneBarIcon(id, this.plugin.settings), name: def.label + (why ? ` (${why})` : "") };
        },
      });
  }

  /** 0.725.0 / 0.726.0: the bars of buttons on phones (src/phone-bar.ts): the one
   *  in the text box, and the ones to swap between above it. */
  private phoneBarsBody(host: HTMLElement): void {
    this.sectionHeader(host, PHONE_BARS_TITLE, "Phones have two bars of buttons: one inside the text box and one above it. You choose the buttons on both, including any Obsidian command. As you add more they get smaller and closer together; what still doesn't fit goes in the bar's ⋯ menu. Tablets and desktop keep their usual rows.");

    new Setting(host).setName("Inside the text box").setHeading()
      .setDesc("The folder button turns into the destination picker once something is written, and it always shows while a destination is picked. The bars menu (the swap arrows) swaps, hides and shows the bar above; without its button, that bar always shows and the menu is under its ⋯ button.");
    const box = host.createDiv();
    const paintBox = (): void => {
      box.empty();
      this.phoneButtonList(box, "text",
        () => this.plugin.settings.phoneBarButtons,
        (ids) => { this.plugin.settings.phoneBarButtons = ids; paintSend(); paint(); },
        "No buttons here: the text box has the whole space.",
        PHONE_BAR_DEFAULT);
    };
    const send = host.createDiv();
    const paintSend = (): void => {
      send.empty();
      const ids = this.plugin.settings.phoneBarButtons;
      if (ids.includes("phone:send")) return;
      const row = new Setting(send).setName("Return sends the note")
        .setDesc("Send is off the bar, so the Return key sends on phones, whatever “Enter sends the note” says. A “New line” button starts a new line.");
      if ([...ids, ...this.plugin.settings.phoneBars.flatMap((b) => b.buttons)].includes("phone:newLine")) return;
      row.addButton((b) => b.setButtonText("Add a New line button").setCta().onClick(async () => {
        this.plugin.settings.phoneBarButtons = [...this.plugin.settings.phoneBarButtons, "phone:newLine"];
        await this.plugin.saveSettings();
        this.plugin.refreshAllStashpadViews();
        paintBox();
        paintSend();
      }));
    };
    paintBox();
    paintSend();

    const above = host.createDiv();
    const save = async (change: Partial<Pick<StashpadSettings, "phoneBarButtons" | "phoneBars" | "phoneBarShown" | "phoneRowHidden">>, redraw = true): Promise<void> => {
      Object.assign(this.plugin.settings, change);
      // Before the save: what is drawn never lags behind the settings.
      if (redraw) paint();
      await this.plugin.saveSettings();
      this.plugin.refreshAllStashpadViews();
    };
    const paint = (): void => {
      above.empty();
      const s = this.plugin.settings;
      // Two devices that each removed what the other kept.
      if (!s.phoneBars.length) s.phoneBars = defaultPhoneBars();
      const bars = s.phoneBars;
      const at = Math.max(0, bars.findIndex((b) => b.id === this.phoneBarEdited)), bar = bars[at];
      this.phoneBarEdited = bar.id; // the one it was on may be gone
      const now = (): PhoneBarDef[] => this.plugin.settings.phoneBars;
      const change = (c: Partial<PhoneBarDef>): PhoneBarDef[] => now().map((b) => b.id === bar.id ? { ...b, ...c } : b);
      const names = Object.fromEntries(bars.map((b) => [b.id, b.name]));
      // A text field is left for the next one, which a redraw would take away.
      const text = (c: Partial<PhoneBarDef>): Promise<void> => {
        if (c.name) for (const o of Array.from(above.querySelectorAll("option"))) if (o.value === bar.id) o.text = c.name;
        return save({ phoneBars: change(c) }, false);
      };

      new Setting(above).setName("Above the text box").setHeading()
        .setDesc("One of your bars shows here. Swap it from the bars menu, the swap arrows in the text box.");
      new Setting(above).setName("Show a bar above the text box")
        .setDesc(s.phoneBarButtons.includes("phone:bars") ? "" : "Always on while the bars menu isn't in the text box.")
        .addToggle((t) => t.setValue(!s.phoneRowHidden).onChange((v) => save({ phoneRowHidden: !v })));
      new Setting(above).setName("Bar to show")
        .addDropdown((d) => d.addOptions(names).setValue(bars.some((b) => b.id === s.phoneBarShown) ? s.phoneBarShown : bars[0].id)
          .onChange((v) => save({ phoneBarShown: v })));

      new Setting(above).setName("Your bars").setHeading()
        .addButton((b) => b.setButtonText("Add bar").onClick(() => {
          const id = `bar-${Date.now().toString(36)}`;
          this.phoneBarEdited = id;
          return save({ phoneBars: [...now(), { id, name: "New bar", icon: "panel-bottom", buttons: [] }] });
        }))
        .addExtraButton((b) => b.setIcon("rotate-ccw").setTooltip("Restore the bars it came with (keeps any you added)").onClick(() => {
          new ConfirmModal(this.app, "Restore the original bars?", "The bars Stashpad came with go back to how they were, and any you removed come back. Bars you added stay.", "Restore", (yes) => {
            if (!yes) return;
            const first = defaultPhoneBars();
            void save({ phoneBars: [...first, ...now().filter((b) => !first.some((d) => d.id === b.id))] });
          }).open();
        }));
      const pickRow = new Setting(above).setName("Bar to edit")
        .addDropdown((d) => d.addOptions(names).setValue(bar.id).onChange((v) => { this.phoneBarEdited = v; paint(); }));
      const move = (by: number): Promise<void> => {
        const list = [...now()], i = list.findIndex((b) => b.id === bar.id), to = i + by;
        if (i >= 0 && to >= 0 && to < list.length) list.splice(to, 0, ...list.splice(i, 1));
        return save({ phoneBars: list });
      };
      pickRow.addExtraButton((b) => b.setIcon("arrow-up").setTooltip("Move up in the bars menu").setDisabled(at === 0).onClick(() => move(-1)));
      pickRow.addExtraButton((b) => b.setIcon("arrow-down").setTooltip("Move down in the bars menu").setDisabled(at === bars.length - 1).onClick(() => move(1)));
      pickRow.addExtraButton((b) => b.setIcon("trash-2").setTooltip(bars.length > 1 ? "Remove this bar" : "The last bar can't be removed").setDisabled(bars.length < 2).onClick(() => {
        new ConfirmModal(this.app, `Remove “${now().find((b) => b.id === bar.id)?.name ?? bar.name}”?`, "The bar and its list of buttons are removed.", "Remove", (yes) => {
          const rest = now().filter((b) => b.id !== bar.id);
          if (yes && rest.length) void save({ phoneBars: rest });
        }, "Cancel", true).open();
      }));
      new Setting(above).setName("Name").addText((t) => {
        t.setValue(bar.name);
        saveOnLeave(t.inputEl, () => {
          const name = t.getValue().trim() || (now().find((b) => b.id === bar.id) ?? bar).name;
          t.setValue(name);
          return text({ name });
        });
      });
      new Setting(above).setName("Icon").setDesc("Beside its name in the bars menu.").addText((t) => {
        new IconSuggest(this.app, t.inputEl);
        t.setValue(bar.icon);
        saveOnLeave(t.inputEl, () => {
          const icon = t.getValue().trim().replace(/^lucide-/, "") || "panel-bottom";
          t.setValue(icon);
          return text({ icon });
        });
      });
      this.phoneButtonList(above, "row",
        () => now().find((b) => b.id === bar.id)?.buttons ?? [],
        (ids) => { this.plugin.settings.phoneBars = change({ buttons: ids }); paintSend(); },
        "No buttons on this bar yet: only ⋯ shows.",
        PHONE_BARS_DEFAULT.find((b) => b.id === bar.id)?.buttons);
    };
    paint();

    new Setting(host).setName("Start over")
      .setDesc("Puts both bars back to Stashpad's defaults.")
      .addButton((b) => b.setButtonText("Reset phone bars").setWarning().onClick(() => {
        new ConfirmModal(this.app, "Reset the phone bars?", "The buttons in the text box and the bars above it go back to the defaults, and the bar above shows again. Bars and buttons you added are removed.", "Reset", (yes) => {
          if (!yes) return;
          this.phoneBarEdited = "";
          void save({
            phoneBarButtons: [...PHONE_BAR_DEFAULT],
            phoneBars: defaultPhoneBars(),
            phoneBarShown: DEFAULT_SETTINGS.phoneBarShown,
            phoneRowHidden: DEFAULT_SETTINGS.phoneRowHidden,
          });
          paintBox();
          paintSend();
        }, "Cancel", true).open();
      }));
  }

  /** 0.341.0: device-local settings backups — a toggle + a per-device list of
   *  snapshots you can restore. Guards against a synced device overwriting this
   *  vault's settings (the snapshots live in a dot folder Sync doesn't carry). */
  /** 0.485.0 — the maintenance window: ONE window at the top, then one checkbox
   *  per background sweep saying whether that sweep obeys it.
   *
   *  Shape chosen by the user (2026-09-25): a single place to say "when", rather
   *  than a separate schedule bolted onto each feature — so you can defer the
   *  expensive `.stashkey` walk while leaving auto-import live. Every sub-switch
   *  defaults to OFF (= today's behaviour), so this ships as pure opt-in.
   *
   *  Rendered as a sectionDef rather than per-setting renderDefs because the mode
   *  dropdown, the hours, the weekday chips and the live "here's when it'll
   *  actually run" line are one coupled control — splitting them would let native
   *  settings search surface an hour dropdown with no context. The sweep list is
   *  still searchable via the aliases. */
  private maintenanceWindowSection(): SettingDefinitionItem {
    return this.sectionDef(
      "Background maintenance window",
      "Choose WHEN Stashpad's background vault sweeps are allowed to run, and which ones obey that window. Made for slow or network drives, where re-scanning the whole vault mid-workday is the thing that makes Stashpad feel stuck.",
      (host) => {
        const s = this.plugin.settings;
        // Two update paths, deliberately:
        //  • `restructured()` — a full re-render, for changes that add/remove whole
        //    control GROUPS (the mode dropdown, the sweep toggles' ⏳ markers).
        //  • `applied()` — save + refresh the live "here's when it'll run" line in
        //    place, for changes that only alter values. A full re-render here would
        //    be heavier and, per the 0.302.0 note on the obscure-schedule chips
        //    below, does NOT reliably repaint a chip button — so chips must always
        //    restyle themselves rather than lean on it.
        let refreshDesc: () => void = () => { /* set once the mode row exists */ };
        const applied = (): void => { void this.plugin.saveSettings(); refreshDesc(); };
        const restructured = (): void => { void this.plugin.saveSettings().then(() => this.refresh()); };

        new Setting(host).setName("Background maintenance window").setHeading();
        host.createEl("p", {
          cls: "setting-item-description",
          text: "Stashpad runs a few background sweeps over the whole vault. On a local disk they're invisible. On a network share or a department drive they can take minutes — and some repeat every few minutes — which is what makes the plugin feel frozen while you're trying to work. Set a window here and pick which sweeps should wait for it.",
        });
        host.createEl("p", {
          cls: "setting-item-description",
          text: "This only ever delays BACKGROUND maintenance — work that can be rebuilt later (finding folder passwords, tidying tabs, seeding author files, sweeping for dropped imports). It never delays saving a note, anything you just asked for, or your settings. Nothing is skipped permanently; it's postponed to the window.",
        });

        const modeRow = new Setting(host)
          .setName("When may background maintenance run?")
          .setDesc(describeMaintenanceWindow(s))
          .addDropdown((d) => d
            .addOption("always", "Whenever it's due (default)")
            .addOption("outside-hours", "Only outside my working hours")
            .addOption("idle-only", "Only when I'm idle")
            .addOption("manual", "Never automatically — I'll run it myself")
            .setValue(s.maintenanceWindowMode)
            // Changing the mode shows/hides whole control groups below, so this one
            // genuinely needs the full re-render.
            .onChange((v) => { s.maintenanceWindowMode = v as MaintenanceWindowMode; restructured(); }));
        // Every value change re-derives this sentence, so the user never has to work
        // out the complement of their working hours themselves.
        refreshDesc = (): void => { modeRow.setDesc(describeMaintenanceWindow(this.plugin.settings)); };

        // ---- mode-specific controls -------------------------------------
        if (s.maintenanceWindowMode === "outside-hours") {
          host.createEl("p", {
            cls: "setting-item-description",
            text: "Enter the hours you're WORKING. Maintenance is blocked during them and runs outside them. An end earlier than the start is an overnight shift (e.g. 22 to 6). The line above always spells out the hours it will actually run in, so you don't have to do the arithmetic.",
          });
          const hourDropdown = (setting: Setting, get: () => number, put: (n: number) => void): void => {
            setting.addDropdown((d) => {
              for (let h = 0; h < 24; h++) d.addOption(String(h), `${String(h).padStart(2, "0")}:00`);
              d.setValue(String(Math.max(0, Math.min(23, get()))));
              d.onChange((v) => { put(parseInt(v, 10) || 0); applied(); });
            });
          };
          hourDropdown(new Setting(host).setName("Working hours start"), () => s.maintenanceWorkStart, (n) => { s.maintenanceWorkStart = n; });
          hourDropdown(new Setting(host).setName("Working hours end"), () => s.maintenanceWorkEnd, (n) => { s.maintenanceWorkEnd = n; });

          // Home timezone — same shape as the obscure schedule's, and it reads the
          // hours through the SAME helpers, so the two can't disagree about what
          // "9" means. Empty = follow the device.
          const deviceTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } })();
          const setTz = (tz: string): void => {
            const prev = s.maintenanceWindowTimezone;
            const hist = s.maintenanceWindowTimezoneHistory ?? [];
            s.maintenanceWindowTimezoneHistory = [...new Set([prev, tz, ...hist].filter((z) => !!z))].slice(0, 6);
            s.maintenanceWindowTimezone = tz;
            // Structural: this adds a chip and can add/remove the "Follow device"
            // button, so the section has to be rebuilt — the in-place desc refresh
            // isn't enough here.
            restructured();
          };
          const tzSetting = new Setting(host)
            .setName("Home timezone")
            .setDesc(s.maintenanceWindowTimezone
              ? `Working hours are read in ${s.maintenanceWindowTimezone}.`
              : `Following this device (${deviceTz || "local"}). Lock it in so the window stays in home time when you travel.`);
          tzSetting.addButton((b) => b.setButtonText("Use current").onClick(() => setTz(deviceTz)));
          if (s.maintenanceWindowTimezone) {
            tzSetting.addButton((b) => b.setButtonText("Follow device").onClick(() => {
              s.maintenanceWindowTimezone = "";
              restructured(); // removes this button + unmarks the active chip
            }));
          }
          const activeTz = s.maintenanceWindowTimezone;
          const chips = (s.maintenanceWindowTimezoneHistory ?? []).filter((z) => !!z);
          if (chips.length) {
            const row = host.createDiv({ cls: "stashpad-tz-chips" });
            row.createSpan({ cls: "setting-item-description", text: "Recent: " });
            for (const z of chips) {
              const chip = row.createEl("button", { cls: "stashpad-tz-chip" + (z === activeTz ? " is-active" : ""), text: z });
              if (z === activeTz) { chip.disabled = true; chip.title = "Current home zone"; }
              else chip.onclick = () => setTz(z);
            }
          }

          // Working DAYS. A day switched off is a day off, so the hours don't apply
          // and maintenance may run all day. Same chip UI as the obscure schedule.
          host.createEl("p", { cls: "setting-item-description", text: "Your working days — the hours above only apply on these. Turn a day off (e.g. the weekend) and maintenance may run all day. (Read in the home timezone above.)" });
          const dayRow = host.createDiv({ cls: "stashpad-weekday-chips" });
          const DAY_LABELS = ["S", "M", "T", "W", "T", "F", "S"];
          const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
          for (let i = 0; i < 7; i++) {
            const chip = dayRow.createEl("button", { cls: "stashpad-weekday-chip", text: DAY_LABELS[i] });
            // Restyle IN PLACE, exactly like the obscure-schedule chips (0.302.0):
            // a settings re-render does not repaint these buttons, so a chip that
            // relied on one looked dead when clicked. `on` is re-derived from the
            // live setting each call, so it's also robust to a missing/short array.
            // The CSS hook is `.is-on` — NOT `.is-active`, which is the tz chips'.
            const setState = (): void => {
              const arr = this.plugin.settings.maintenanceWorkWeekdays;
              const on = !Array.isArray(arr) || arr[i] !== false;
              chip.toggleClass("is-on", on);
              chip.title = `${DAY_NAMES[i]} — ${on ? "a working day (maintenance waits)" : "a day off (maintenance may run all day)"}`;
              chip.setAttr("aria-label", chip.title);
              chip.setAttr("aria-pressed", String(on));
            };
            setState();
            chip.onclick = () => {
              const arr = this.plugin.settings.maintenanceWorkWeekdays;
              const on = !Array.isArray(arr) || arr[i] !== false;
              const next = Array.isArray(arr) ? arr.slice() : DEFAULT_SETTINGS.maintenanceWorkWeekdays.slice();
              next[i] = !on;
              this.plugin.settings.maintenanceWorkWeekdays = next;
              setState();
              applied(); // save + refresh the "runs between …" sentence
            };
          }
        }

        if (s.maintenanceWindowMode === "idle-only") {
          new Setting(host)
            .setName("Minutes idle before maintenance runs")
            .setDesc("Counted from your last keystroke or click in this window. A backgrounded Obsidian window counts as idle straight away — that's the cheapest possible moment for a slow sweep.")
            .addDropdown((d) => {
              for (const m of [1, 2, 5, 10, 15, 30, 60]) d.addOption(String(m), m === 1 ? "1 minute" : `${m} minutes`);
              d.setValue(String(Math.max(0, Math.min(240, s.maintenanceIdleMinutes))));
              d.onChange((v) => { s.maintenanceIdleMinutes = parseInt(v, 10) || 5; applied(); });
            });
        }

        // ---- the per-sweep sub-switches ---------------------------------
        new Setting(host).setName("Which sweeps obey the window").setHeading();
        const gated = s.maintenanceWindowMode !== "always";
        host.createEl("p", {
          cls: "setting-item-description",
          text: gated
            ? "Turn a sweep ON to make it wait for the window above. Anything left off keeps running exactly as it does today — so you can defer the expensive folder-password scan and leave the cheap ones alone."
            : "These decide which sweeps wait for the window. They have no effect while the window is set to \"Whenever it's due\" — pick another option above first.",
        });
        const deferred = new Set(this.plugin.deferredMaintenanceSweeps());
        for (const meta of MAINTENANCE_SWEEPS) {
          const obeys = s.maintenanceWindowSweeps?.[meta.id] === true;
          const waiting = obeys && gated && deferred.has(meta.id);
          const row = new Setting(host)
            .setName(meta.name)
            .setDesc(`${meta.desc} Currently runs ${meta.cadence}.${waiting ? " ⏳ Waiting for the window right now." : ""}`);
          row.addToggle((t) => t.setValue(obeys).onChange(async (v) => {
            // Write only explicit `true`s; deleting the key restores the default
            // reading ("runs as always") rather than persisting a false.
            const next = { ...(s.maintenanceWindowSweeps ?? {}) };
            if (v) next[meta.id] = true; else delete next[meta.id];
            s.maintenanceWindowSweeps = next;
            await this.plugin.saveSettings();
            this.refresh();
          }));
        }

        host.createEl("p", {
          cls: "setting-item-description",
          text: "A sweep that's waiting isn't lost. The repeating ones retry on their own next tick once the window opens; the launch-time ones are picked up within five minutes. To force all of them right now — the only way anything runs in \"Never automatically\" mode — use the command \"Stashpad: Run deferred background maintenance now\".",
        });
        new Setting(host)
          .setName("Run background maintenance now")
          .setDesc("Runs every sweep above immediately, ignoring the window. On a slow network drive this can take a while — the folder-password scan alone touches every folder in the vault.")
          .addButton((b) => b.setButtonText("Run now").onClick(async () => {
            b.setDisabled(true).setButtonText("Running…");
            try {
              await this.plugin.drainDeferredMaintenance(true);
            } finally {
              // The tab may have been closed mid-run; guard the re-render.
              if (host.isConnected) this.refresh();
            }
          }));
      },
      [
        "maintenance", "window", "schedule", "background", "sweep", "performance", "slow",
        "network", "drive", "share", "defer", "idle", "working hours", "off-hours",
        "stashkey", "folder password", "auto-import", "tidy", "author", "excluded",
      ],
    );
  }

  private settingsBackupSection(): SettingDefinitionItem {
    return this.sectionDef("Settings backups", "settings backup restore sync conflict device overwrite data.json", (host) => {
      this.sectionHeader(host, "💾 Settings backups (per device)", "Snapshots of this vault's settings are saved on THIS device (in “.stashpad-settings-backups/”, which Obsidian Sync doesn't carry between devices). If a synced device overwrites your settings, restore a good version here. Restoring backs up the current settings first, then reload Obsidian to apply.");
      new Setting(host).setName("Keep settings backups").setDesc("Copy the settings shortly after you change them, at most every 15 minutes. Each device keeps its newest 20.")
        .addToggle((t) => t.setValue(this.plugin.settings.settingsBackups !== false).onChange(async (v) => { this.plugin.settings.settingsBackups = v; await this.plugin.saveSettings(); }));
      const listHost = host.createDiv();
      listHost.createEl("p", { cls: "setting-item-description", text: "Loading backups…" });
      void this.plugin.settingsBackup.list().then((groups) => {
        listHost.empty();
        if (groups.length === 0) { listHost.createEl("p", { cls: "setting-item-description", text: "No backups yet — they appear as you change settings." }); return; }
        for (const g of groups) {
          new Setting(listHost).setName(g.device).setHeading();
          for (const b of g.backups.slice(0, 12)) {
            const when = new Date(b.ts);
            const row = new Setting(listHost).setName(when.toLocaleString());
            row.addButton((btn) => btn.setButtonText("Restore").onClick(() => {
              new ConfirmModal(this.app, "Restore these settings?",
                `Replace this vault's current settings with the “${g.device}” backup from ${when.toLocaleString()}?\n\nYour current settings are backed up first, and you'll reload Obsidian to apply.`,
                "Restore", async (ok: boolean) => { if (ok) await this.plugin.restoreSettingsBackup(b.path); },
                "Cancel").open();
            }));
          }
        }
      });
    }, ["settings", "backup", "restore", "sync", "conflict", "device", "overwrite"]);
  }

  /** 0.320.3: a visible heading + description at the top of a builder section
   *  (sectionDef's own name/desc feed search only, so without this the sections
   *  render as bare controls with no label). */
  private sectionHeader(host: HTMLElement, title: string, desc: string): void {
    new Setting(host).setName(title).setHeading();
    host.createEl("p", { cls: "setting-item-description stashpad-section-intro", text: desc });
  }

  private quickMenuBody(host: HTMLElement, rebuild: () => void): void {
        this.sectionHeader(host, "⭐ Star menu (quick actions)", "The ⭐ button on each note opens this short, tap-friendly menu. Reorder it or add commands (including any Obsidian command). Hide or move the star button itself under Item buttons below; it also stays hidden while this menu is empty.");
        new Setting(host)
          .setName("End with \"More commands…\"")
          .setDesc("Append an item that opens the full ⋮ menu, so nothing is out of reach.")
          .addToggle((t) => t.setValue(this.plugin.settings.quickMenuIncludeMore).onChange(async (v) => {
            this.plugin.settings.quickMenuIncludeMore = v;
            await this.plugin.saveSettings();
          }));
        this.actionListBuilder(host,
          () => this.plugin.settings.quickMenuActions ?? [],
          (ids) => { this.plugin.settings.quickMenuActions = ids; },
          "No actions yet — the star button is hidden. Add some below.",
          // 0.579.1: the same set the star menu can show (catalog + runnable extras).
          { defs: [...NOTE_ACTION_CATALOG, ...CONTEXT_EXTRA_ACTIONS.filter((a) => QUICK_MENU_EXTRA_IDS.includes(a.id))],
            // 0.621.0: per-item Both / Desktop / Mobile.
            platforms: { get: () => this.plugin.settings.quickMenuPlatforms ?? {}, set: (m) => { this.plugin.settings.quickMenuPlatforms = m; } } });
  }

  /** 0.320.0: item-button builder — user command buttons ON each note row. */
  private itemButtonsBody(host: HTMLElement, rebuild: () => void): void {
        this.sectionHeader(host, "🔘 Item buttons — desktop", "The icon buttons on each note's action row on desktop. The built-in Edit / Focus / Reply / React buttons are listed here too — reorder them, use the eye to hide or show one, or add your own (a catalog action or any command) for one-tap Copy, Move, etc. A hidden built-in stays listed below the others so you can always bring it back. The first several sit inline; extras drop to a bar under the note. Phones and tablets use the mobile list below.");
        this.actionListBuilder(host,
          () => this.plugin.settings.itemButtons ?? [],
          (ids) => {
            this.plugin.settings.itemButtons = ids;
            // 0.579.0 (blind review): an unset mobile list is DERIVED from this one,
            // so the mobile editor below (and its saved-on-click closure) is stale
            // after this edit — redraw the whole page so it shows, and saves from,
            // the current derived list. Deferred: this builder still has to save.
            if (!this.plugin.settings.itemButtonsMobile) window.setTimeout(rebuild, 0);
          },
          "Every button is hidden — only the ⋮ menu shows on a note row. Click an eye below to bring one back.",
          {
            catalogIds: BUTTON_ACTION_CATALOG.map((a) => a.id),
            // 0.492.0: the four built-ins stay on screen even when switched off,
            // and "Restore the default buttons" writes them back in one click.
            alwaysList: DEFAULT_ROW_BUTTONS,
            resetTo: DEFAULT_ROW_BUTTONS,
          });
        this.rowButtonsFixedNote(host, "desktop");
        // 0.579.0 (user): mobile gets its OWN list. It used to draw a fixed React
        // button plus only the custom ids from the desktop list, so hiding React
        // here did nothing on a phone.
        this.sectionHeader(host, "📱 Item buttons — mobile", "The icon buttons on each note's row on a phone or tablet. Same controls as the desktop list, kept separate because a phone row has much less room: by default only React is on, and Edit / Focus / Reply are listed but hidden (they're also in the ⋮ menu). The first few sit inline; extras drop to a bar under the note.");
        this.actionListBuilder(host,
          () => rowButtonsFor(this.plugin.settings, true),
          (ids) => { this.plugin.settings.itemButtonsMobile = ids; },
          "Every button is hidden — only the ⋮ menu shows on a note row on mobile. Click an eye below to bring one back.",
          {
            catalogIds: BUTTON_ACTION_CATALOG.map((a) => a.id),
            alwaysList: DEFAULT_ROW_BUTTONS,
            resetTo: DEFAULT_MOBILE_ROW_BUTTONS,
          });
        this.rowButtonsFixedNote(host, "mobile");
  }

  /** 0.579.0: name the row buttons that are NOT in the list above, so the
   *  settings page accounts for every button the row actually shows. */
  private rowButtonsFixedNote(host: HTMLElement, platform: "desktop" | "mobile"): void {
    // 0.581.2 (user): Preview, Make child and the Star menu are list entries now,
    // so only ⋮ is left outside the list.
    host.createEl("p", { cls: "setting-item-description", text: `The ⋮ button always comes last on every ${platform} row: it opens the full note menu, so every action stays reachable. “Make child of…” only shows in the Flat and Everything views, and the ⭐ Star menu button only while the star menu has items.` });
  }

  /** 0.320.0: the large context-menu top-block builder (reorderable leaf
   *  actions; stateful items stay fixed below them in the menu). */
  private contextMenuBody(host: HTMLElement, rebuild: () => void): void {
        this.sectionHeader(host, "☰ Right-click / ⋮ menu", "The full menu you get from right-clicking a note (or its ⋮ button). Reorder actions, add commands, and build your own submenus. Built-in items and submenus can't be deleted (they return on restart) — use the eye button to HIDE one instead, which sticks; commands and your own submenus you added keep the ✕ to remove them. Hiding an item hides it everywhere in this menu, inside submenus too. A few items open a fixed submenu, only show when they apply, or change their label with the note — their rows say so. On desktop, the ⋮ button on a narrow row also lists the row buttons that didn't fit.");
        this.contextMenuBuilder(host);
  }

  /** 0.320.0: the command + icon REGISTRY — every catalog action with its icon,
   *  editable, resettable to the built-in default. */
  private iconRegistryBody(host: HTMLElement, rebuild: () => void): void {
        this.sectionHeader(host, "🎨 Command icons", "The icon each action uses everywhere it appears — the menus (including the ⚡ actions menu), the star menu, and item buttons. Type any Lucide icon name (with live preview) or reset one to its default. (The four built-in row buttons — Edit, open, Reply, React — keep their fixed icons.)");
        new Setting(host).addButton((b) => b.setButtonText("Reset all icons").setWarning().onClick(async () => {
          this.plugin.settings.commandIcons = {};
          await this.plugin.saveSettings();
          rebuild();
        }));
        // 0.321.4 (user): the custom commands go FIRST for reachability — that's
        // where a command you added shows up.
        this.renderCustomCommandIcons(host, rebuild);
        const builtinHead = new Setting(host).setName("Built-in actions").setHeading();
        builtinHead.setDesc("Stashpad's own note actions (already in the menus). Add more commands in “Other commands” above.");
        let curGroup = "";
        // 0.529.0: also the menu-only actions whose icon the menus honour, and the
        // ⚡-menu actions — so every built-in item in the ⚡ menu is re-iconable.
        const ICON_EXTRAS = new Set(["moveInList", "delete", "history", "pinListTop", "pinListBottom", "encrypt", "moreCommands"]);
        const registryDefs: { def: NoteActionDef; group: string }[] = [
          ...NOTE_ACTION_CATALOG.map((def) => ({ def, group: def.group })),
          ...CONTEXT_EXTRA_ACTIONS.filter((d) => ICON_EXTRAS.has(d.id)).map((def) => ({ def, group: "Menu-only actions" })),
          ...ZAP_ACTIONS.map((def) => ({ def, group: def.group })),
        ];
        for (const { def, group } of registryDefs) {
          if (group !== curGroup) { curGroup = group; new Setting(host).setName(curGroup).setHeading(); }
          const cur = this.plugin.settings.commandIcons?.[def.id] || def.icon;
          const row = new Setting(host).setName(def.label);
          const preview = row.nameEl.createSpan({ cls: "stashpad-cmdicon-preview" });
          setIcon(preview, cur);
          row.nameEl.prepend(preview);
          row.addText((t) => {
            new IconSuggest(this.app, t.inputEl);
            t.setValue(cur).setPlaceholder(def.icon);
            t.inputEl.addClass("stashpad-cmdicon-input");
            const commit = async () => {
              const v = t.getValue().trim().replace(/^lucide-/, "");
              const map = { ...(this.plugin.settings.commandIcons ?? {}) };
              if (!v || v === def.icon) delete map[def.id]; else map[def.id] = v;
              this.plugin.settings.commandIcons = map;
              await this.plugin.saveSettings();
              setIcon(preview, v || def.icon);
              this.plugin.refreshAllStashpadViews();
              rebuild();   // re-walk so the icon updates in the builders above
            };
            saveOnLeave(t.inputEl, commit);
          });
          row.addExtraButton((b) => b.setIcon("rotate-ccw").setTooltip("Reset to default").onClick(async () => {
            const map = { ...(this.plugin.settings.commandIcons ?? {}) };
            delete map[def.id];
            this.plugin.settings.commandIcons = map;
            await this.plugin.saveSettings();
            rebuild();
          }));
        }
  }

  /** 0.321.0: the `cmd:<id>` custom-command ids referenced anywhere the user
   *  can wire a command — the star menu, item buttons, the context menu — so the
   *  icon section auto-lists a command as soon as it's used. */
  private usedCustomCmdIds(): string[] {
    const s = this.plugin.settings;
    const all = [...(s.quickMenuActions ?? []), ...(s.itemButtons ?? []), ...rowButtonsFor(s, true), ...(s.contextMenuOrder ?? []),
      ...(s.phoneBarButtons ?? []), ...(s.phoneBars ?? []).flatMap((b) => b.buttons), ...(s.zapMenuOrder ?? []), ...Object.values(s.zapSubmenus ?? {}).flatMap((m) => m.items)];
    return [...new Set(all.filter((id) => id.startsWith("cmd:")).map((id) => id.slice(4)))];
  }

  /** 0.321.0: the "Custom commands" block of the icon registry — every command
   *  used in a menu/buttons PLUS any the user pre-registered here, each with an
   *  icon input + a remove. "Add command…" registers one ahead of using it. */
  /** 0.321.2: set while the icon registry is on screen so the builders can
   *  refresh the "Other commands" list the instant a command is added there. */
  private refreshCustomCmdIcons: (() => void) | null = null;
  private renderCustomCommandIcons(host: HTMLElement, pageRebuild?: () => void): void {
    new Setting(host).setName("Other commands").setHeading();
    host.createEl("p", { cls: "setting-item-description stashpad-section-intro", text: "Commands that aren't in the default list above. Any Obsidian command you add to the star menu, item buttons, or the ⋮ menu appears here automatically so you can give it an icon; \"Add command…\" registers one ahead of time." });
    // Self-rendering container so add/remove/reset (and builder edits elsewhere on
    // this page) update instantly without a full settings re-render.
    const box = host.createDiv();
    const rebuild = (): void => { box.empty(); this.buildCustomCmdRows(box, pageRebuild); };
    this.refreshCustomCmdIcons = rebuild;
    this.buildCustomCmdRows(box, pageRebuild);
  }

  private buildCustomCmdRows(host: HTMLElement, pageRebuild?: () => void): void {
    // Icon changes re-walk the whole page (so the builders update too); add/remove
    // only need the local list rebuild.
    const rebuild = () => this.refreshCustomCmdIcons?.();
    const iconChanged = () => { this.plugin.refreshAllStashpadViews(); (pageRebuild ?? rebuild)(); };
    const registry: Record<string, { name?: string }> = this.app.commands?.commands ?? {};
    const registered = new Set(this.plugin.settings.customCommandIds ?? []);
    const ids = [...new Set([...this.usedCustomCmdIds(), ...registered])].sort((a, b) => (registry[a]?.name || a).localeCompare(registry[b]?.name || b));
    if (!ids.length) host.createEl("p", { cls: "setting-item-description", text: "No custom commands yet." });
    for (const cid of ids) {
      const key = `cmd:${cid}`;
      const name = registry[cid]?.name || cid;
      const used = this.usedCustomCmdIds().includes(cid);
      const guessed = guessCommandIcon(name, this.plugin.settings.slugStopWords);
      const cur = this.plugin.settings.commandIcons?.[key] || guessed;
      const row = new Setting(host).setName(name);
      const notInstalled = !registry[cid];
      row.setDesc([used ? "In use" : "Not used yet — add it to a menu to show its icon", notInstalled ? "not installed" : ""].filter(Boolean).join(" · "));
      const preview = row.nameEl.createSpan({ cls: "stashpad-cmdicon-preview" });
      setIcon(preview, cur); row.nameEl.prepend(preview);
      row.addText((t) => {
        new IconSuggest(this.app, t.inputEl);
        t.setValue(cur).setPlaceholder(guessed);
        t.inputEl.addClass("stashpad-cmdicon-input");
        const commit = async () => {
          const v = t.getValue().trim().replace(/^lucide-/, "");
          const map = { ...(this.plugin.settings.commandIcons ?? {}) };
          if (!v || v === guessed) delete map[key]; else map[key] = v;
          this.plugin.settings.commandIcons = map;
          await this.plugin.saveSettings();
          setIcon(preview, v || guessed);
          iconChanged();
        };
        saveOnLeave(t.inputEl, commit);
      });
      // Remove from the registered list (only when not in active use) + drop its icon.
      row.addExtraButton((b) => b.setIcon("rotate-ccw").setTooltip("Reset icon to default").onClick(async () => {
        const map = { ...(this.plugin.settings.commandIcons ?? {}) }; delete map[key];
        this.plugin.settings.commandIcons = map;
        await this.plugin.saveSettings();
        iconChanged();
      }));
      if (!used) row.addExtraButton((b) => b.setIcon("x").setTooltip("Remove from this list").onClick(async () => {
        this.plugin.settings.customCommandIds = (this.plugin.settings.customCommandIds ?? []).filter((x) => x !== cid);
        const map = { ...(this.plugin.settings.commandIcons ?? {}) }; delete map[key];
        this.plugin.settings.commandIcons = map;
        await this.plugin.saveSettings();
        rebuild();
      }));
    }
    new Setting(host).addButton((b) => b.setButtonText("Add command…").setCta().onClick(() => {
      const already = new Set<string>([...this.usedCustomCmdIds(), ...(this.plugin.settings.customCommandIds ?? [])]);
      new CommandPickModal(this.app, async (id) => {
        const list = new Set(this.plugin.settings.customCommandIds ?? []); list.add(id);
        this.plugin.settings.customCommandIds = [...list];
        await this.plugin.saveSettings();
        rebuild();
      }, already).open();
    }));
  }

  /** 0.321.2: the ⋮-menu builder — reorderable catalog actions + custom commands
   *  + user-defined SUBMENUS (name + icon + their own item list). Renders into a
   *  self-owned container so edits update in place. */
  /** 0.367.0: a baked-in default can only be HIDDEN, not deleted (the seed re-adds
   *  it) — so its row shows a hide/show eye instead of ✕. cmd:/sep/user-submenus are
   *  genuinely removable and keep ✕. */
  private ctxCanHide(id: string): boolean {
    if (id === "sep" || id.startsWith("cmd:")) return false;
    if (id.startsWith("submenu:")) return id.slice(8) in DEFAULT_CONTEXT_SUBMENUS;
    return true; // a baked-in catalog / extra leaf
  }
  /** 0.579.4: a short note for a menu editor row whose menu entry isn't a plain
   *  one-click item — it opens a submenu the code builds (its contents aren't
   *  editable here), only shows when it applies, or changes its label with the
   *  note's state. Without these the editors listed items the menu seemed to
   *  lack, and the menu showed children the editors never mentioned. */
  /** 0.579.4: the ⋮ menu draws some catalog actions under a different title than
   *  their catalog label — "copy" is the "Copy ▸" submenu there, not "Copy text".
   *  The ⋮ editors use this so their rows read like the menu. */
  private ctxItemName(id: string): string | null {
    return id === "copy" ? "Copy ▸" : null;
  }

  private menuItemNote(id: string, menu: "ctx" | "zap"): string | null {
    if (menu === "zap") {
      if (id === "forkVersion" || id === "markVersionFinal")
        return `Only shown when “Sheet versions (alternate drafts)” is on${this.plugin.settings.enableSheetVersions ? "." : " — it's off now."}`;
      return null;
    }
    switch (id) {
      case "copy": return "Opens a fixed submenu: Copy text, Copy tree, Copy tree with level markers, Copy focused subtree, the “with timestamps” versions, Clone, Fork.";
      case "taskSubmenu": return "Opens a fixed submenu of task actions — complete, turn into a task, assign / schedule, Today, snooze, remove from tasks (which ones depends on the note).";
      case "shareExport": return "Opens a fixed submenu: Copy Stashpad link, Export…, Export to HTML / PDF…, Reveal in file manager.";
      case "pinList": return "Opens a fixed submenu: Top of list, Bottom of list, and Unpin when the note is pinned.";
      case "attributeBot": return "Opens a fixed submenu: As contributor, As author.";
      case "replyLink": return "When the note already has a reply link, “Remove reply link” shows next to it.";
      case "recurrenceSkip": return "Only shown on repeating notes.";
      case "encrypt": return `Only shown once encryption is set up${this.plugin.encryption?.isConfigured?.() ? "." : " — it isn't yet."}`;
      case "moveInList": return "Not shown on the focused note's own header (it isn't in the list it heads).";
      case "pinSidebar": return "Reads “Unpin from sidebar” on a pinned note.";
      case "pinListTop": case "pinListBottom": return "Reads “Unpin…” when the note is already pinned there.";
      case "obscure": return "Reads “Stop obscuring” or “Hide again” on an obscured note.";
    }
    if (id !== "sep" && !id.startsWith("cmd:") && !id.startsWith("submenu:") && !CONTEXT_LEAF_IDS.includes(id))
      return "Not available in this menu, so it never shows here.";
    return null;
  }
  private ctxIsHidden(id: string): boolean { return (this.plugin.settings.contextMenuHidden ?? []).includes(id); }
  private async ctxToggleHidden(id: string): Promise<void> {
    const set = new Set(this.plugin.settings.contextMenuHidden ?? []);
    if (set.has(id)) set.delete(id); else set.add(id);
    this.plugin.settings.contextMenuHidden = [...set];
    await this.plugin.saveSettings();
  }
  /** 0.529.0: the ⚡ actions-menu builder (the toolbar button that acts on the
   *  selection — the main way to move / delete / copy on mobile). Reuses the
   *  shared list builder; adds submenus (`zapsub:<key>`) and dividers. */
  private zapMenuBody(host: HTMLElement, rebuild: () => void): void {
    this.sectionHeader(host, "⚡ Actions menu (toolbar)", "The ⚡ button in the Stashpad toolbar opens this menu. It acts on the selected notes (or the one under the cursor), so on mobile it's the main way to move, delete or copy notes. Put what you reach for most near the top, group the rest into submenus, remove what you never use, or add any Obsidian command. Change an action's icon under “Command icons” below.");
    const subs = (): Record<string, { name: string; icon: string; items: string[] }> => ({ ...DEFAULT_ZAP_SUBMENUS, ...(this.plugin.settings.zapSubmenus ?? {}) });
    // Submenus are addable like actions (so a removed built-in one can come back).
    const subDefs: NoteActionDef[] = Object.entries(subs()).map(([k, v]) => ({ id: `zapsub:${k}`, label: `${v.name || "Submenu"} ▸`, icon: v.icon || "folder", group: "Actions menu (⚡)" }));
    this.actionListBuilder(host,
      () => this.plugin.settings.zapMenuOrder ?? [],
      (ids) => { this.plugin.settings.zapMenuOrder = ids; },
      "",
      {
        defs: [...ZAP_ADDABLE, ...subDefs],
        defaultOrder: ZAP_DEFAULT_ORDER,
        // 0.621.0: per-item Both / Desktop / Mobile (a whole submenu included).
        platforms: { get: () => this.plugin.settings.zapMenuPlatforms ?? {}, set: (m) => { this.plugin.settings.zapMenuPlatforms = m; } },
        labelFor: (id) => this.zapLabel(id),
        rowExtra: (row, id) => {
          if (!id.startsWith("zapsub:")) { const note = this.menuItemNote(id, "zap"); if (note) row.setDesc(note); return; } // 0.579.4
          const key = id.slice(7);
          const sm = subs()[key];
          row.settingEl.addClass("is-submenu");
          if (sm) row.setDesc(`${sm.items.length} item${sm.items.length === 1 ? "" : "s"}`);
          row.addExtraButton((b) => b.setIcon("pencil").setTooltip("Edit submenu").onClick(() => this.editZapSubmenu(key, rebuild)));
        },
        addExtra: (addRow, ids, commit) => {
          addRow.addButton((b) => b.setButtonText("Add divider").onClick(async () => { await commit([...ids(), "sep"]); }));
          addRow.addButton((b) => b.setButtonText("New submenu…").onClick(async () => {
            const key = `zs-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
            this.plugin.settings.zapSubmenus = { ...(this.plugin.settings.zapSubmenus ?? {}), [key]: { name: "New submenu", icon: "folder", items: [] } };
            await commit([...ids(), "sep", `zapsub:${key}`]);
            this.editZapSubmenu(key, rebuild);
          }));
        },
      });
  }

  /** 0.529.0: settings label for a ⚡-menu id where the generic catalog label
   *  would mislead (submenus; Copy renders as a "Copy ▸" submenu there). */
  private zapLabel(id: string): { icon: string; name: string } | null {
    const icons = this.plugin.settings.commandIcons ?? {};
    if (id.startsWith("zapsub:")) {
      const key = id.slice(7);
      const sm = this.plugin.settings.zapSubmenus?.[key] ?? DEFAULT_ZAP_SUBMENUS[key];
      return { icon: sm?.icon || "folder", name: sm ? `${sm.name || "Submenu"} ▸` : "(deleted submenu)" };
    }
    if (id === "copy") return { icon: icons.copy || "copy", name: "Copy ▸ (text, tree, clone…)" };
    if (id === "blur") return { icon: icons.blur || "eye-off", name: "Obscure / reveal (visual only)" };
    return null;
  }

  /** 0.529.0: edit ONE ⚡-menu submenu — name, icon, items. Built-in submenus are
   *  only STORED once edited (until then they read from DEFAULT_ZAP_SUBMENUS), so
   *  "Reset" just drops the stored copy. */
  private editZapSubmenu(key: string, onDone: () => void): void {
    new ContextSubmenuModal(this.app, (host, close) => this.renderZapSubmenuEditorBody(host, key, close), onDone).open();
  }

  private renderZapSubmenuEditorBody(host: HTMLElement, key: string, close: () => void): void {
    const builtin = key in DEFAULT_ZAP_SUBMENUS;
    const live = (): ActionSubmenu | undefined => this.plugin.settings.zapSubmenus?.[key] ?? DEFAULT_ZAP_SUBMENUS[key];
    const change = this.submenuEditor(host, live, (next) => { this.plugin.settings.zapSubmenus = { ...(this.plugin.settings.zapSubmenus ?? {}), [key]: next }; });
    if (!change) return;
    new Setting(host).setName("Items").setHeading();
    this.actionListBuilder(host,
      () => live()?.items ?? [],
      (items) => { change({ items }); },
      "No items yet — an empty submenu is hidden from the ⚡ menu. Add actions or commands below.",
      {
        defs: ZAP_ADDABLE,
        labelFor: (id) => this.zapLabel(id),
        rowExtra: (row, id) => { const note = this.menuItemNote(id, "zap"); if (note) row.setDesc(note); }, // 0.579.4
        addExtra: (addRow, ids, commit) => {
          addRow.addButton((b) => b.setButtonText("Add divider").onClick(async () => { await commit([...ids(), "sep"]); }));
        },
      });
    if (builtin) {
      if (!this.plugin.settings.zapSubmenus?.[key]) return;   // nothing stored → already the default
      new Setting(host)
        .setName("Reset this submenu")
        .setDesc("Restore its built-in name, icon and items.")
        .addButton((b) => b.setButtonText("Reset to default").onClick(async () => {
          const next = { ...(this.plugin.settings.zapSubmenus ?? {}) };
          delete next[key];
          this.plugin.settings.zapSubmenus = next;
          await this.plugin.saveSettings();
          close();
        }));
      return;
    }
    new Setting(host).addButton((b) => b.setButtonText("Delete this submenu").setWarning().onClick(() => {
      new ConfirmModal(this.app, "Delete submenu?",
        `Remove the “${live()?.name || "Submenu"}” submenu from the ⚡ menu? Its actions aren't deleted — they just stop being grouped here.`,
        "Delete", async (ok: boolean) => {
          if (!ok) return;
          const meId = `zapsub:${key}`;
          const next: Record<string, { name: string; icon: string; items: string[] }> = {};
          for (const [k, v] of Object.entries(this.plugin.settings.zapSubmenus ?? {})) {
            if (k !== key) next[k] = { ...v, items: v.items.filter((x) => x !== meId) };
          }
          this.plugin.settings.zapSubmenus = next;
          const order = this.plugin.settings.zapMenuOrder ?? [];
          // An empty order means "the default", which never references a user
          // submenu — so only a saved order needs stripping.
          if (order.length) this.plugin.settings.zapMenuOrder = order.filter((x) => x !== meId);
          await this.plugin.saveSettings();
          close();
        }, "Cancel").open();
    }));
  }

  /** Attach the right removal control to a context-menu row: an eye toggle for a
   *  baked-in default (hide/show, sticks), or ✕ for a genuinely removable item. */
  private ctxRowRemoveControl(row: Setting, id: string, remove: () => Promise<void>, rebuild: () => void): void {
    if (this.ctxCanHide(id)) {
      const hidden = this.ctxIsHidden(id);
      row.settingEl.toggleClass("is-ctx-hidden", hidden);
      row.addExtraButton((b) => b
        .setIcon(hidden ? "eye-off" : "eye")
        .setTooltip(hidden ? "Hidden from the menu — click to show" : "Hide from the menu")
        .onClick(async () => { await this.ctxToggleHidden(id); rebuild(); }));
    } else {
      row.addExtraButton((b) => b.setIcon("x").setTooltip("Remove").onClick(async () => { await remove(); }));
    }
  }

  private contextMenuBuilder(host: HTMLElement): void {
    const box = host.createDiv({ cls: "stashpad-action-builder" });
    const registry: Record<string, { name?: string }> = this.app.commands?.commands ?? {};
    const get = (): string[] => this.plugin.settings.contextMenuOrder ?? [];
    const effective = (): string[] => { const c = get(); return c.length ? c : defaultContextOrder(this.plugin.settings); };
    const save = async (ids: string[]) => { this.plugin.settings.contextMenuOrder = ids; await this.plugin.saveSettings(); rebuild(); };
    const rebuild = () => { box.empty(); build(); };
    const extras = new Map(CONTEXT_EXTRA_ACTIONS.map((a) => [a.id, a]));
    const labelFor = (id: string): { icon: string; name: string } => {
      if (id.startsWith("submenu:")) { const sm = this.plugin.settings.contextSubmenus?.[id.slice(8)]; return { icon: sm?.icon || "folder", name: (sm?.name || "Submenu") + " ▸" }; }
      if (id.startsWith("cmd:")) { const cid = id.slice(4); const nm = registry[cid]?.name || cid; return { icon: this.plugin.settings.commandIcons?.[id] || guessCommandIcon(nm, this.plugin.settings.slugStopWords), name: nm + (registry[cid] ? "" : " (not installed)") }; }
      const ex = extras.get(id); if (ex) return { icon: this.plugin.settings.commandIcons?.[id] || ex.icon, name: ex.label };
      const def = noteAction(id); return { icon: this.plugin.settings.commandIcons?.[id] || def?.icon || "terminal", name: this.ctxItemName(id) ?? def?.label ?? id };
    };
    const build = (): void => {
      const ids = effective();
      ids.forEach((id, i) => {
        const { icon, name } = labelFor(id);
        const row = new Setting(box).setName(name);
        const ic = row.nameEl.createSpan({ cls: "stashpad-cmdicon-preview" }); setIcon(ic, icon); row.nameEl.prepend(ic);
        if (id.startsWith("submenu:")) {
          const key = id.slice(8); const sm = this.plugin.settings.contextSubmenus?.[key];
          row.addExtraButton((b) => b.setIcon("pencil").setTooltip("Edit submenu").onClick(() => this.editContextSubmenu(key, rebuild)));
          row.settingEl.addClass("is-submenu");
          if (sm) row.setDesc(`${sm.items.length} item${sm.items.length === 1 ? "" : "s"}`);
        } else {
          const note = this.menuItemNote(id, "ctx"); // 0.579.4
          if (note) row.setDesc(note);
        }
        row.addExtraButton((b) => b.setIcon("arrow-up").setTooltip("Move up").setDisabled(i === 0).onClick(async () => { const n = ids.slice(); [n[i-1], n[i]] = [n[i], n[i-1]]; await save(n); }));
        row.addExtraButton((b) => b.setIcon("arrow-down").setTooltip("Move down").setDisabled(i === ids.length - 1).onClick(async () => { const n = ids.slice(); [n[i+1], n[i]] = [n[i], n[i+1]]; await save(n); }));
        // 0.367.0: hide (baked-in) vs ✕ remove (user item). Removing from the order
        // materializes it (save the effective list minus this one), so it sticks too.
        this.ctxRowRemoveControl(row, id, async () => { const n = effective().slice(); n.splice(i, 1); await save(n); }, rebuild);
      });
      const add = new Setting(box);
      add.addButton((b) => b.setButtonText("Add action…").onClick((e) => {
        const cur = effective(); const menu = new Menu();
        for (const def of NOTE_ACTION_CATALOG) { if (!CONTEXT_LEAF_IDS.includes(def.id) || cur.includes(def.id)) continue; menu.addItem((it) => it.setTitle(this.ctxItemName(def.id) ?? def.label).setIcon(this.plugin.settings.commandIcons?.[def.id] || def.icon).onClick(async () => { await save([...cur, def.id]); })); }
        // Menu-only items (submenus, task/pin/obscure/share/encrypt/delete, divider).
        menu.addSeparator();
        for (const ex of CONTEXT_EXTRA_ACTIONS) { if (ex.id !== "sep" && cur.includes(ex.id)) continue; menu.addItem((it) => it.setTitle(ex.label).setIcon(this.plugin.settings.commandIcons?.[ex.id] || ex.icon).onClick(async () => { await save([...effective(), ex.id]); })); }
        // 0.579.2: submenus that exist but aren't in the menu anywhere (e.g. after
        // "Reset menu", whose text promises you can re-add them) — there was no way
        // to put one back. Empty user submenus are left out (nothing to show).
        const reach = reachableMenuIds(cur, this.plugin.settings.contextSubmenus ?? {}, "submenu:");
        const orphans = Object.entries(this.plugin.settings.contextSubmenus ?? {})
          .filter(([k, s]) => !reach.has(`submenu:${k}`) && (k in DEFAULT_CONTEXT_SUBMENUS || s.items.length > 0));
        if (orphans.length) {
          menu.addSeparator();
          for (const [k, s] of orphans) menu.addItem((it) => it.setTitle(`${s.name || "Submenu"} ▸`).setIcon(s.icon || "folder").onClick(async () => { await save([...effective(), `submenu:${k}`]); }));
        }
        menu.addSeparator();
        menu.addItem((it) => it.setTitle("Custom command…").setIcon("terminal").onClick(() => {
          const exclude = new Set(cur.filter((i) => i.startsWith("cmd:")).map((i) => i.slice(4)));
          new CommandPickModal(this.app, async (cid) => { await save([...effective(), `cmd:${cid}`]); this.refreshCustomCmdIcons?.(); }, exclude).open();
        }));
        menu.showAtMouseEvent(e);
      }));
      add.addButton((b) => b.setButtonText("Add divider").onClick(async () => { await save([...effective(), "sep"]); }));
      add.addButton((b) => b.setButtonText("New submenu…").onClick(async () => {
        const key = `sm-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
        this.plugin.settings.contextSubmenus = { ...(this.plugin.settings.contextSubmenus ?? {}), [key]: { name: "New submenu", icon: "folder", items: [] } };
        await this.plugin.saveSettings();
        // A divider before a new submenu by default, so it reads as its own group.
        await save([...effective(), "sep", `submenu:${key}`]);
        this.editContextSubmenu(key, rebuild);
      }));
      add.addExtraButton((b) => b.setIcon("rotate-ccw").setTooltip("Reset the menu to its default").onClick(() => {
        new ConfirmModal(this.app, "Reset the right-click menu?",
          "This restores the default order and items. Your custom submenus are kept but removed from the menu (re-add them from “Add action…”). This can't be undone from here.",
          "Reset menu", (ok: boolean) => { if (ok) void save([]); }, "Cancel").open();
      }));
    };
    build();
  }

  /** 0.321.2: edit ONE ⋮-menu submenu — name, icon, and its item list. */
  private editContextSubmenu(key: string, onDone: () => void): void {
    if (!this.plugin.settings.contextSubmenus?.[key]) return;
    new ContextSubmenuModal(this.app, (host, close) => this.renderSubmenuEditorBody(host, key, close), onDone).open();
  }

  /** The name and icon of a submenu being edited (⋮ or ⚡ menu), and how to change
   *  it. 0.693.3: each change is made to the submenu as it is now: another device
   *  may have changed the rest of it, or removed it, while this is open. Null:
   *  it's gone already. */
  private submenuEditor(host: HTMLElement, live: () => ActionSubmenu | undefined, store: (next: ActionSubmenu) => void): ((patch: Partial<ActionSubmenu>) => boolean) | null {
    const removed = (): void => { host.empty(); host.createDiv({ text: "This submenu was removed." }); };
    const sm = live();
    if (!sm) { removed(); return null; }
    const change = (patch: Partial<ActionSubmenu>): boolean => {
      const now = live();
      if (now) store({ name: now.name, icon: now.icon, items: [...now.items], ...patch }); else removed();
      return !!now;
    };
    const save = async (patch: Partial<ActionSubmenu>): Promise<void> => { if (change(patch)) await this.plugin.saveSettings(); };
    new Setting(host).setName("Submenu name").addText((t) => { t.setValue(sm.name).setPlaceholder("Submenu").onChange((v) => save({ name: v || "Submenu" })); });
    const iconRow = new Setting(host).setName("Icon");
    const prev = iconRow.nameEl.createSpan({ cls: "stashpad-cmdicon-preview" }); setIcon(prev, sm.icon || "folder"); iconRow.nameEl.prepend(prev);
    iconRow.addText((t) => {
      new IconSuggest(this.app, t.inputEl);
      t.setValue(sm.icon).setPlaceholder("folder"); t.inputEl.addClass("stashpad-cmdicon-input");
      saveOnLeave(t.inputEl, () => { const icon = t.getValue().trim().replace(/^lucide-/, "") || "folder"; setIcon(prev, icon); return save({ icon }); });
    });
    return change;
  }

  /** 0.321.2: the body of the submenu editor (name / icon / item list). */
  private renderSubmenuEditorBody(host: HTMLElement, key: string, close?: () => void): void {
    const live = (): ActionSubmenu | undefined => this.plugin.settings.contextSubmenus?.[key];
    const change = this.submenuEditor(host, live, (next) => { this.plugin.settings.contextSubmenus = { ...(this.plugin.settings.contextSubmenus ?? {}), [key]: next }; });
    if (!change) return;
    // 0.359.0: parent menu — where this submenu appears. "Main menu" = top level;
    // picking another submenu NESTS this one inside it (the ⋮-menu renderer already
    // recurses on `submenu:` items). A submenu can't be nested inside itself or one
    // of its own descendants (cycle guard).
    const meId = `submenu:${key}`;
    const subsNow = (): Record<string, { name: string; icon: string; items: string[] }> => this.plugin.settings.contextSubmenus ?? {};
    const descendants = (k: string, seen = new Set<string>()): Set<string> => {
      if (seen.has(k)) return seen;
      seen.add(k);
      for (const it of (subsNow()[k]?.items ?? [])) if (it.startsWith("submenu:")) descendants(it.slice(8), seen);
      return seen;
    };
    const forbidden = descendants(key); // self + everything nested under it
    const currentParent = (): string => {
      for (const [k, s] of Object.entries(subsNow())) if (s.items.includes(meId)) return k;
      return "main";
    };
    new Setting(host).setName("Parent menu")
      .setDesc("Where this submenu appears. “Main menu” = the top level; pick another submenu to nest it inside that one.")
      .addDropdown((d) => {
        // Only submenus actually PLACED in the menu (top-level order or inside
        // another submenu) are valid nesting targets — an orphaned/removed submenu
        // config shouldn't show up here (fixes: deleted submenus still listed).
        const referenced = new Set<string>();
        for (const x of (this.plugin.settings.contextMenuOrder ?? [])) if (x.startsWith("submenu:")) referenced.add(x.slice(8));
        for (const s of Object.values(subsNow())) for (const it of s.items) if (it.startsWith("submenu:")) referenced.add(it.slice(8));
        d.addOption("main", "Main menu");
        for (const [k, s] of Object.entries(subsNow())) if (!forbidden.has(k) && referenced.has(k)) d.addOption(k, s.name || "Submenu");
        d.setValue(currentParent());
        d.onChange(async (np) => {
          const order = this.plugin.settings.contextMenuOrder ?? [];
          const base = order.length ? [...order] : defaultContextOrder(this.plugin.settings);
          const subs: Record<string, { name: string; icon: string; items: string[] }> = {};
          for (const [k, s] of Object.entries(subsNow())) subs[k] = { ...s, items: s.items.filter((x) => x !== meId) };
          let newOrder = base.filter((x) => x !== meId);
          if (np === "main") { if (!newOrder.includes(meId)) newOrder.push(meId); }
          else if (subs[np]) { subs[np] = { ...subs[np], items: [...subs[np].items, meId] }; }
          this.plugin.settings.contextMenuOrder = newOrder;
          this.plugin.settings.contextSubmenus = subs;
          await this.plugin.saveSettings();
        });
      });
    new Setting(host).setName("Items").setHeading();
    this.actionListBuilder(host,
      () => live()?.items ?? [],
      (items) => { change({ items }); },
      "No items yet. Add actions, commands, or other submenus below.",
      // 0.579.2: offer the menu-only actions too (Move in list, History, Delete,
      // Obscure, …) — the built-in submenus contain them, but `catalogIds` only
      // ever offered catalog actions, so a hidden-then-lost one couldn't come back.
      { allowCustom: true, ctxHide: true, defs: [
        ...NOTE_ACTION_CATALOG.filter((a) => CONTEXT_LEAF_IDS.includes(a.id)),
        ...CONTEXT_EXTRA_ACTIONS.filter((a) => a.id !== "sep"),
      ], rowExtra: (row, id) => { const note = this.menuItemNote(id, "ctx"); if (note) row.setDesc(note); }, // 0.579.4
      labelFor: (id) => { const name = this.ctxItemName(id); return name ? { icon: this.plugin.settings.commandIcons?.[id] || noteAction(id)?.icon || "terminal", name } : null; } });
    // 0.367.0: a BAKED-IN submenu can't be deleted (the seed re-adds it) — offer
    // Hide instead, which sticks. A user-made submenu keeps the real delete below.
    if (key in DEFAULT_CONTEXT_SUBMENUS) {
      const meId = `submenu:${key}`;
      const hidden = this.ctxIsHidden(meId);
      new Setting(host)
        .setName(hidden ? "This submenu is hidden from the menu" : "Hide this submenu")
        .setDesc("Built-in submenus can't be deleted (they come back on restart), but hiding sticks.")
        .addButton((b) => b.setButtonText(hidden ? "Show it again" : "Hide from menu").onClick(async () => {
          await this.ctxToggleHidden(meId); close?.();
        }));
      return;
    }
    // 0.360.0: real delete — removes the submenu config AND strips `submenu:<key>`
    // from the top-level order and every other submenu's items, so it can't linger
    // as an orphan or a stale nesting target.
    new Setting(host).addButton((b) => b.setButtonText("Delete this submenu").setWarning().onClick(() => {
      new ConfirmModal(this.app, "Delete submenu?",
        `Remove the “${live()?.name || "Submenu"}” submenu? Its items aren't deleted — they just stop being grouped here. This can't be undone from here.`,
        "Delete", async (ok: boolean) => {
          if (!ok) return;
          const meId = `submenu:${key}`;
          const subs: Record<string, { name: string; icon: string; items: string[] }> = {};
          for (const [k, s] of Object.entries(this.plugin.settings.contextSubmenus ?? {})) {
            if (k === key) continue;
            subs[k] = { ...s, items: s.items.filter((x) => x !== meId) };
          }
          this.plugin.settings.contextSubmenus = subs;
          this.plugin.settings.contextMenuOrder = (this.plugin.settings.contextMenuOrder ?? []).filter((x) => x !== meId);
          await this.plugin.saveSettings();
          close?.();
        }).open();
    }));
  }

  /** 0.320.0: a reorderable list of note-action ids (catalog ids or
   *  `cmd:<obsidian id>`), with add / remove / move up / move down. Shared by the
   *  star menu and the item-button builders. Re-renders `host` in place. */
  /** 0.621.0: the Both / Desktop / Mobile control on a ⚡ / ⭐ menu row. An
   *  action that can only run on one kind of device shows that instead of a
   *  choice (force it on under Device-limited actions). */
  private menuPlatformControl(row: Setting, id: string, p: { get: () => Record<string, MenuPlatform>; set: (m: Record<string, MenuPlatform>) => void }): void {
    const lim = DEVICE_LIMITED_ACTIONS[id];
    if (lim) {
      const forced = (this.plugin.settings.forceDeviceActions ?? []).includes(id);
      const span = row.controlEl.createSpan({ cls: "setting-item-description stashpad-menu-platform-fixed", text: forced ? "Both" : TOOLBAR_PLATFORM_SHORT[lim.only] });
      span.title = forced
        ? "Forced on for every device under Device-limited actions"
        : `Only works on ${lim.only}. Force it on under Device-limited actions.`;
      return;
    }
    row.addDropdown((d) => {
      for (const v of ["both", "desktop", "mobile"] as const) d.addOption(v, TOOLBAR_PLATFORM_SHORT[v]);
      d.selectEl.title = "Show this item on desktop, mobile or both";
      d.selectEl.addClass("stashpad-menu-platform");
      d.setValue(p.get()[id] ?? "both").onChange(async (v) => {
        const m = { ...p.get() };
        const val = readToolbarPlatform(v);
        if (val === "both") delete m[id]; else m[id] = val;
        p.set(m);
        await this.plugin.saveSettings();
        this.plugin.refreshAllStashpadViews();   // star buttons are drawn per row
      });
    });
  }

  /** 0.621.0: actions that only work on one kind of device are hidden on the
   *  other kind everywhere (⋮ menu, ⚡ menu, star menu, item buttons). This is
   *  where to force one back on, e.g. if it turns out to work for you. */
  private deviceLimitedBody(host: HTMLElement, rebuild: () => void): void {
    this.sectionHeader(host, "📵 Device-limited actions", "Some actions only work on desktop or only on a phone or tablet. They're hidden from every menu and row button on the other kind of device. Turn one on here to show it everywhere anyway.");
    for (const [id, lim] of Object.entries(DEVICE_LIMITED_ACTIONS)) {
      const other = lim.only === "desktop" ? "phones and tablets" : "desktop";
      new Setting(host)
        .setName(`${noteAction(id)?.label ?? id} — ${lim.only} only`)
        .setDesc(lim.why)
        .addToggle((t) => t
          .setTooltip(`Show on ${other} anyway`)
          .setValue((this.plugin.settings.forceDeviceActions ?? []).includes(id))
          .onChange(async (on) => {
            const cur = new Set(this.plugin.settings.forceDeviceActions ?? []);
            if (on) cur.add(id); else cur.delete(id);
            this.plugin.settings.forceDeviceActions = [...cur];
            await this.plugin.saveSettings();
            this.plugin.refreshAllStashpadViews();   // item buttons are drawn per row
            rebuild();                               // the ⚡ / ⭐ rows show forced / not
          }));
    }
  }

  private actionListBuilder(host: HTMLElement, getIds: () => string[], setIds: (ids: string[]) => void, emptyText: string, opts?: {
    allowCustom?: boolean; catalogIds?: readonly string[]; defaultOrder?: readonly string[]; ctxHide?: boolean; alwaysList?: readonly string[]; resetTo?: readonly string[];
    /** 0.529.0: the "Add action…" list, replacing the catalog (⚡ menu: its own actions + extras). */
    defs?: readonly NoteActionDef[];
    /** 0.529.0: label override, consulted first (null = the default lookup). */
    labelFor?: (id: string) => { icon: string; name: string } | null;
    /** 0.529.0: extra controls on a row (e.g. a submenu's edit button), before the arrows. */
    rowExtra?: (row: Setting, id: string) => void;
    /** 0.529.0: extra buttons on the add row (divider, new submenu). `ids` reads the
     *  CURRENT effective list; `commit` saves + re-renders the list. */
    addExtra?: (addRow: Setting, ids: () => string[], commit: (ids: string[]) => Promise<void>) => void;
    /** 0.621.0: a per-row Both / Desktop / Mobile choice (⚡ and ⭐ menus).
     *  Stored beside the id list; entries for removed rows are dropped on save. */
    platforms?: { get: () => Record<string, MenuPlatform>; set: (m: Record<string, MenuPlatform>) => void };
  }): void {
    const wrap = host.createDiv({ cls: "stashpad-action-builder" });
    const registry: Record<string, { name?: string }> = this.app.commands?.commands ?? {};
    // 0.476.2: drag-to-reorder (the ▲▼ buttons still work). Listeners live on the
    // wrapper (persist across rebuilds) and read the CURRENT ids via effective().
    let dragFrom = -1;
    let drawn: string[] = [];   // the list as drawn (see live-list.ts)
    const rowFrom = (e: Event): HTMLElement | null => (e.target as HTMLElement | null)?.closest?.(".stashpad-action-row") ?? null;
    wrap.addEventListener("dragstart", (e) => {
      const r = rowFrom(e); if (!r) return;
      dragFrom = Number(r.dataset.idx);
      r.addClass("is-dragging");
      (e).dataTransfer?.setData("text/plain", String(dragFrom));
    });
    wrap.addEventListener("dragend", () => { wrap.querySelectorAll(".stashpad-action-row.is-dragging, .stashpad-action-row.is-drop-target").forEach((el) => { el.removeClass("is-dragging"); el.removeClass("is-drop-target"); }); dragFrom = -1; });
    wrap.addEventListener("dragover", (e) => {
      if (dragFrom < 0) return;
      e.preventDefault();
      const r = rowFrom(e);
      wrap.querySelectorAll(".stashpad-action-row.is-drop-target").forEach((el) => el.removeClass("is-drop-target"));
      if (r && Number(r.dataset.idx) !== dragFrom) r.addClass("is-drop-target");
    });
    wrap.addEventListener("drop", (e) => {
      if (dragFrom < 0) return;
      e.preventDefault();
      const r = rowFrom(e); const from = dragFrom; dragFrom = -1;
      if (!r) return;
      const to = Number(r.dataset.idx);
      if (Number.isNaN(to) || to === from) return;
      void rerender(true, movedRow(effective(), drawn, from, to));
    });
    const rerender = async (persist: boolean, ids: string[]) => {
      setIds(ids);
      // An empty list means "use the defaults" (⚡ Reset), and those rows are still
      // in the menu, so prune against the list actually in effect.
      if (opts?.platforms) opts.platforms.set(cleanMenuPlatforms(opts.platforms.get(), ids.length ? ids : [...(opts.defaultOrder ?? [])]));
      if (persist) await this.plugin.saveSettings();
      wrap.empty();
      build(ids);
      this.refreshCustomCmdIcons?.();   // keep the "Other commands" icon list in sync
    };
    const label = (id: string): { icon: string; name: string } => {
      const custom = opts?.labelFor?.(id);
      if (custom) return custom;
      if (id.startsWith("cmd:")) { const cid = id.slice(4); const nm = registry[cid]?.name || cid; return { icon: this.plugin.settings.commandIcons?.[id] || guessCommandIcon(nm, this.plugin.settings.slugStopWords), name: nm + (registry[cid] ? "" : " (missing)") }; }
      const def = noteAction(id);
      return { icon: this.plugin.settings.commandIcons?.[id] || def?.icon || "terminal", name: def?.label || id };
    };
    const allowCustom = opts?.allowCustom !== false;
    const catalog = opts?.defs ?? (opts?.catalogIds ? NOTE_ACTION_CATALOG.filter((a) => opts.catalogIds!.includes(a.id)) : NOTE_ACTION_CATALOG);
    const effective = (): string[] => { const cur = getIds(); return cur.length ? cur : [...(opts?.defaultOrder ?? [])]; };
    const build = (idsIn: string[]): void => {
      const ids = idsIn.length ? [...idsIn] : [...(opts?.defaultOrder ?? [])];
      drawn = ids;
      const remove = (i: number): Promise<void> => rerender(true, withoutRow(effective(), ids, i));
      if (!ids.length) wrap.createDiv({ cls: "setting-item-description stashpad-action-empty", text: emptyText });
      ids.forEach((id, i) => {
        const { icon, name } = label(id);
        const row = new Setting(wrap).setName(name);
        // 0.476.2: drag-reorder affordance + hooks (handlers live on `wrap`).
        row.settingEl.addClass("stashpad-action-row");
        row.settingEl.draggable = true;
        row.settingEl.dataset.idx = String(i);
        const grip = createSpan({ cls: "stashpad-action-grip" });
        setIcon(grip, "grip-vertical");
        row.settingEl.prepend(grip);
        const ic = row.nameEl.createSpan({ cls: "stashpad-cmdicon-preview" });
        setIcon(ic, icon); row.nameEl.prepend(ic);
        opts?.rowExtra?.(row, id);
        if (opts?.platforms && id !== "sep") this.menuPlatformControl(row, id, opts.platforms);
        row.addExtraButton((b) => b.setIcon("arrow-up").setTooltip("Move up").setDisabled(i === 0).onClick(() => rerender(true, movedRow(effective(), ids, i, i - 1))));
        row.addExtraButton((b) => b.setIcon("arrow-down").setTooltip("Move down").setDisabled(i === ids.length - 1).onClick(() => rerender(true, movedRow(effective(), ids, i, i + 1))));
        // 0.367.0: inside the context menu, a baked-in item hides (sticks) instead
        // of deleting (which the seed would undo); user items keep ✕.
        if (opts?.ctxHide) {
          this.ctxRowRemoveControl(row, id, () => remove(i), () => { void rerender(false, effective()); });
        } else if ((opts?.alwaysList ?? []).includes(id)) {
          // 0.492.0: a built-in that stays listed when off — so it HIDES rather
          // than disappearing. Same splice, honest label.
          row.addExtraButton((b) => b.setIcon("eye").setTooltip("Hide from the note row").onClick(() => remove(i)));
        } else {
          row.addExtraButton((b) => b.setIcon("x").setTooltip("Remove").onClick(() => remove(i)));
        }
      });
      // 0.492.0: ids that are ALWAYS listed, even when switched off — otherwise a
      // built-in you turned off disappears from this editor entirely and there's
      // nothing left to click to get it back (that's how every row button went
      // missing with an empty-looking section). Shown greyed, with an eye to
      // restore; clicking it appends the id back onto the end of the order.
      for (const offId of (opts?.alwaysList ?? [])) {
        if (ids.includes(offId)) continue;
        const { icon, name } = label(offId);
        const row = new Setting(wrap).setName(name);
        // Deliberately NOT `.stashpad-action-row`: that class is the drag hook, and
        // a hidden row has no index in the order — it would light up as a drop
        // target and then silently do nothing. The greying is its own class.
        row.settingEl.addClass("is-ctx-hidden");
        const ic = row.nameEl.createSpan({ cls: "stashpad-cmdicon-preview" });
        setIcon(ic, icon); row.nameEl.prepend(ic);
        row.setDesc("Hidden");
        row.addExtraButton((b) => b
          .setIcon("eye-off")
          .setTooltip("Hidden from the note row — click to show")
          .onClick(() => rerender(true, withRow(effective(), offId))));
      }
      const addRow = new Setting(wrap);
      addRow.addButton((b) => b.setButtonText("Add action…").onClick((e) => {
        const cur = effective();
        const menu = new Menu();
        let any = false;
        for (const def of catalog) {
          if (cur.includes(def.id)) continue;
          any = true;
          menu.addItem((it) => it.setTitle(def.label).setIcon(this.plugin.settings.commandIcons?.[def.id] || def.icon).onClick(() => rerender(true, withRow(effective(), def.id))));
        }
        if (allowCustom) {
          if (any) menu.addSeparator();
          menu.addItem((it) => it.setTitle("Custom command…").setIcon("terminal").onClick(() => {
            const exclude = new Set(effective().filter((i) => i.startsWith("cmd:")).map((i) => i.slice(4)));
            new CommandPickModal(this.app, async (id) => { await rerender(true, withRow(effective(), `cmd:${id}`)); this.refreshCustomCmdIcons?.(); }, exclude).open();
          }));
        } else if (!any) {
          menu.addItem((it) => it.setTitle("(all actions added)").setDisabled(true));
        }
        menu.showAtMouseEvent(e);
      }));
      opts?.addExtra?.(addRow, effective, (n) => rerender(true, n));
      if (opts?.defaultOrder) {
        addRow.addExtraButton((b) => b.setIcon("rotate-ccw").setTooltip("Reset to default order").onClick(async () => { await rerender(true, []); }));
      }
      // 0.492.0: an EXPLICIT reset — writes the default ids rather than clearing
      // the list. `defaultOrder` above can reset by emptying because those builders
      // treat empty as "use the defaults"; item buttons don't (empty genuinely
      // means no buttons), so they need the ids written out. It RESTORES rather than
      // replaces: a command you added stays, appended after the built-ins. Wiping
      // someone's custom buttons to fix a missing built-in would trade one silent
      // loss for another, and there's no undo on a settings row.
      if (opts?.resetTo) {
        addRow.addExtraButton((b) => b.setIcon("rotate-ccw").setTooltip("Restore the default buttons (keeps any you added)").onClick(async () => {
          const keep = ids.filter((id) => !opts.resetTo!.includes(id));
          await rerender(true, [...opts.resetTo!, ...keep]);
        }));
      }
    };
    build(getIds());
  }

  /** 0.278.0: timestamps-when-copying as a MODIFIER gesture instead of a plain
   *  toggle. Copies never include timestamps by default; holding the configured
   *  modifier(s) while copying (keyboard shortcut, or while clicking the menu's
   *  "Copy"/"Copy tree" items) adds each note's timestamp. No modifiers picked =
   *  off. A live status line reports whether the keyboard path will actually fire
   *  given the current Copy shortcut (adding a modifier already in that shortcut
   *  can't form a distinct chord). See view-keys.ts copyTimestampStatus. */
  private copyTimestampModifiersSection(): SettingDefinitionItem {
    return this.sectionDef(
      "Timestamps when copying",
      "Copies don't include each note's timestamp unless you hold a modifier while copying. Pick which modifier(s) below — none = off. Works with the Copy / Copy tree keyboard shortcuts and with holding the modifier while clicking those items in the ⋮ menu.",
      (host) => {
        // sectionDef renders no chrome of its own (name/desc feed native search
        // only), so draw this section's own heading + intro — matching how the
        // toggle rows around it each carry a name + description. 0.278.2
        new Setting(host).setName("Timestamps when copying").setHeading();
        host.createEl("p", {
          cls: "setting-item-description",
          text: "Copies don't include each note's timestamp unless you hold a modifier while copying. Pick which modifier(s) below — none = off. Works with the Copy / Copy tree keyboard shortcuts, and with holding the modifier while choosing those items in the ⋮ menu.",
        });
        const chosen = new Set<CopyTsModifier>(parseModifierTokens(this.plugin.settings.copyTimestampModifiers));
        for (const mod of COPY_TS_MODIFIER_ORDER) {
          const label = humanCombo(mod);
          const row = new Setting(host).setName(label);
          row.addToggle((t) => t.setValue(chosen.has(mod)).onChange(async (on) => {
            if (on) chosen.add(mod); else chosen.delete(mod);
            this.plugin.settings.copyTimestampModifiers = serializeModifierTokens(chosen);
            await this.plugin.saveSettings();
            refreshStatus();
          }));
        }
        // Below the toggles: whether the chosen combo will actually fire (keyboard
        // path collapses if the modifier is already part of the Copy shortcut).
        const statusEl = host.createEl("p", { cls: "stashpad-copy-ts-status" });
        const refreshStatus = () => {
          const mods = COPY_TS_MODIFIER_ORDER.filter((m) => chosen.has(m));
          statusEl.setText(copyTimestampStatus(mods, this.plugin.settings.bindings?.copy));
        };
        refreshStatus();
      },
      ["copy", "timestamp", "prefix", "modifier", "shift", "alt", "ctrl", "cmd", "meta"],
    );
  }

  private sectionDef(
    name: string,
    desc: string,
    render: (host: HTMLElement) => void,
    aliases?: string[],
  ): SettingDefinitionItem {
    return {
      name, desc, aliases,
      render: (s: Setting) => {
        const host = s.settingEl;
        host.empty();
        host.removeClass("setting-item");
        host.addClass("stashpad-settings-section");
        try { render(host); } catch (e) { console.error(`[Stashpad] settings section "${name}" failed to render:`, e); }
      },
    };
  }

  /** A group HEADING + divider (like the "Sharing" header) as a standalone item, to
   *  visually divide a settings tab into sections. */
  private headingDef(name: string, desc?: string): SettingDefinitionItem {
    return this.sectionDef(name, desc ?? "", (host) => {
      const s = new Setting(host).setName(name).setHeading();
      if (desc) s.setDesc(desc);
    }, [name.toLowerCase()]);
  }

  // ---- Per-folder encryption (per-folder overhaul) ----
  /** "YYYY-MM-DD HH:mm – folder – author|authorId" key label (overhaul plan #3). */
  private folderKeyLabel(folder: string): string {
    const d = new Date();
    const p = (n: number) => String(n).padStart(2, "0");
    // Compact stamp (no internal dashes) so the keychain id keeps more room for long
    // folder names: "20260620-1430" rather than "2026-06-20-14-30".
    const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
    // Author INITIALS (not the full name) — the keyId suffix already disambiguates,
    // so initials keep the keychain id short for long folder names. "Sam Chen" → "SC";
    // no name → first 4 of the authorId.
    const name = (this.plugin.settings.authorName || "").trim();
    const who = name ? name.split(/\s+/).map((w) => w[0]).join("") : (this.plugin.settings.authorId || "anon").slice(0, 4);
    return `${stamp} - ${folder.split("/").pop() || folder} - ${who}`;
  }
  private promptSetFolderPassword(folder: string): void {
    new EncryptionPasswordModal(this.app, { mode: "setup", offerKeychain: true, title: `Set password for “${folder.split("/").pop()}”`,
      intro: "A separate password just for this folder. Save it in a password manager BEFORE you continue — the device keychain is a convenience that can be wiped at any time, not a backup. There is NO recovery if it's lost: Stashpad cannot recover it, and everything encrypted under it becomes permanently unreadable. If you plan to SHARE this folder, add a Recovery password afterwards and keep it somewhere separate — anyone you share the main password with can change it, and only a recovery password gets you back in.",
      onSubmit: async ({ next, remember }) => { if (!next) return "Enter a password."; try { await this.plugin.encryption.setupFolderKey(folder, next, this.folderKeyLabel(folder), remember); } catch (e) { return (e as Error).message; } notify("Folder password set — share it securely."); suggestRecovery(this.plugin, folder); this.update?.(); this.pfeRerender?.(); return null; } }).open();
  }
  private promptChangeFolderPassword(folder: string): void {
    new EncryptionPasswordModal(this.app, { mode: "setup", offerKeychain: true, title: `Change password for “${folder.split("/").pop()}”`,
      intro: "Re-wraps this folder's key under a new password. The OLD password stops working on THIS device right away (un-synced copies elsewhere keep working until they sync). To truly cut off someone who left, remove encryption and re-encrypt the folder under a fresh password.",
      onSubmit: async ({ next, remember }) => { if (!next) return "Enter a password."; let copyCurrent = true, copyElsewhere = false; try { ({ copyCurrent, copyElsewhere } = await this.plugin.encryption.changeFolderPassword(folder, next, remember)); } catch (e) { return (e as Error).message; } notify(copyCurrent ? "Folder password changed." : copyElsewhere ? "Folder password changed on this device, but the folder's synced key file holds a change made on another device, so your other devices don't get this password, and this device may switch to that change after a restart. Once sync has finished on all of them, check which password opens the folder on each before changing it again." : "Folder password changed on this device, but the folder's synced key file couldn't be updated, so your other devices still use the old password. Change it again once this device can save to the folder.", copyCurrent ? undefined : 0); suggestRecovery(this.plugin, folder); this.update?.(); this.pfeRerender?.(); return null; } }).open();
  }
  private promptSetFolderRecovery(folder: string): void {
    openSetFolderRecovery(this.plugin, folder, () => { this.update?.(); this.pfeRerender?.(); });
  }
  private promptRemoveFolderRecovery(folder: string): void {
    const name = folder.split("/").pop() || folder;
    new ConfirmModal(this.app, `Remove recovery password for “${name}”?`,
      "The recovery password will no longer unlock this folder. The main folder password is unchanged. You can add a new recovery password later.",
      "Remove recovery",
      async (ok) => {
        if (!ok) return;
        try { await this.plugin.encryption.removeFolderRecoveryPassword(folder); } catch (e) { notify((e as Error).message); return; }
        new Notice("Recovery password removed."); this.update?.(); this.pfeRerender?.();
      }).open();
  }
  private promptUnlockFolder(folder: string): void {
    // 0.634.0: a secure folder uses the one unlock window every other way in
    // uses (plugin.ensureFolderUnlocked), with its "Forgot your password? Use
    // the recovery key" link. It hands back a COPY of the key: zeroed here.
    if (this.plugin.encryption.isSecureFolderKey(folder)) {
      void this.plugin.ensureFolderUnlocked(folder).then((dek) => {
        if (!dek) return;
        dek.fill(0);
        new Notice("Folder unlocked."); this.update?.(); this.pfeRerender?.();
      });
      return;
    }
    // 0.634.1: this device already has the folder's password saved → ask
    // Replace / Keep / Forget instead of the Remember box (unlockSavedChoice).
    const enc = this.plugin.encryption;
    const savedChoice = enc.keychainAvailable() && enc.hasSavedFolderSecret(folder)
      ? unlockSavedChoice(false, enc.folderKeyEntry(folder)?.folderPath ?? folder, this.plugin.settings.folderEncPrefs ?? {})
      : undefined;
    const name = folder.split("/").pop() || folder;
    new EncryptionPasswordModal(this.app, { mode: "unlock", offerKeychain: true, savedChoice, title: `Unlock “${name}”`,
      intro: "Enter this folder's password.",
      onSubmit: async ({ current, remember, saved }) => {
        const ok = await enc.unlockFolder(folder, current!, remember, saved);
        if (!ok) return "Wrong password. Try again.";
        if (saved === "forget") {
          try { await this.plugin.reportForgottenSecrets(folder, name, false); }
          catch { new Notice(`“${name}” is unlocked, but its saved password couldn't be forgotten on this device.`); }
        }
        new Notice("Folder unlocked."); this.update?.(); this.pfeRerender?.(); return null;
      } }).open();
  }

  /** 0.634.0: "Set your own password…" / "Change your password…" for a
   *  secure folder (src/secure-own-password.ts). 0.639.0: "Change password…"
   *  for a converted folder with no recovery key ("change-no-key"). */
  private promptSecureOwnPassword(folder: string): void {
    const enc = this.plugin.encryption;
    const reason = enc.secureHasOwnPassword(folder) ? "change" : enc.secureNoRecoveryKey(folder) ? "change-no-key" : "set";
    void openSecureOwnPassword(this.plugin, folder, reason, () => { this.update?.(); this.pfeRerender?.(); });
  }

  // (0.143.0: encryptionOrOnboard removed — there is no vault-wide encryption to
  // onboard. Per-folder options require the folder's own password, checked inline.)

  /** The folder selected in the per-folder dropdown — kept on the tab instance so it
   *  survives the declarative `update()` re-renders (no ghosting between folders). */
  private pfeSelected: string | null = null;
  /** 0.136.0: local re-render for the per-folder encryption panel (see
   *  renderPerFolderEncryption — update() alone left stale toggle state). */
  private pfeRerender: (() => void) | null = null;
  /** 0.118.6: selected folder for the (searchable) per-folder icon control in
   *  Folders & Storage. */
  private obscurePickFolder: string | null = null;
  private iconPickFolder: string | null = null;

  private renderPerFolderEncryption(host: HTMLElement): void {
    // 0.142.3: per-folder passwords stand alone — no vault encryption required
    // first. Setting a folder password can be the FIRST encryption in the vault;
    // a folder without its own password falls back to the vault key IF one exists.
    // (The no-recovery caution now lives in the single merged warning callout at
    // the top of the Vault Encryption section — 0.134.3.)
    const folders = this.plugin.discoverStashpadFolders();
    if (folders.length === 0) { host.createEl("p", { cls: "setting-item-description" }).setText("No Stashpad folders found yet."); return; }
    // Keep a VALID selection across re-renders (default to the first folder).
    if (!this.pfeSelected || !folders.includes(this.pfeSelected)) this.pfeSelected = folders[0];

    // One dropdown to pick the folder; the panel below shows only that folder's
    // options — so the section stays compact regardless of folder count.
    // 0.136.0: the panel re-renders LOCALLY (pfeRerender) — `this.update?.()`
    // proved unreliable for refreshing section content in place (toggles kept
    // stale values: a cancelled password prompt left the switch flipped, and
    // the hide-filenames sub-toggles never enabled after their parent did).
    const panel = host.createDiv({ cls: "stashpad-folderenc-panel" });
    this.pfeRerender = () => { panel.empty(); this.renderFolderEncPanel(panel, this.pfeSelected!); };
    // 0.143.0: "Folder" is a heading, and the folder picker is enlarged to read as
    // a heading-sized selector (the folder IS the subject of everything below).
    const folderRow = new Setting(host).setName("Folder")
      .setDesc("Pick a folder to configure its password, archive, and trash options. Everything below applies to the selected folder only.")
      .setHeading()
      .addDropdown((d) => {
        for (const f of folders) d.addOption(f, f);
        d.setValue(this.pfeSelected!);
        d.selectEl.addClass("stashpad-folderenc-picker");
        d.onChange((v) => { this.pfeSelected = v; this.pfeRerender?.(); });
      });
    // 0.214.4: mark the ROW too. The control column is `flex: 0 0 auto` by
    // default, which is what pinned the picker to a narrow intrinsic width and
    // truncated a folder name far earlier than it needed to. CSS can't reach a
    // parent, so the row gets its own class to widen the control column.
    folderRow.settingEl.addClass("stashpad-folderenc-row");
    // (createDiv above put the panel before the dropdown in the DOM — move it
    // back below so the layout reads Folder → panel.)
    host.appendChild(panel);
    this.renderFolderEncPanel(panel, this.pfeSelected);
  }

  /** Render the encryption/archive/trash controls for ONE folder. Built fresh on
   *  every selection change (closures capture the SELECTED folder only — no stale
   *  associations). */
  private renderFolderEncPanel(host: HTMLElement, folder: string): void {
    const enc = this.plugin.encryption;
    const hasOwn = enc.hasOwnFolderKey(folder);              // this exact folder has a key
    const owner = enc.folderKeyEntry(folder)?.folderPath ?? null; // key-owning folder (self or ancestor)
    const inherited = !!owner && !hasOwn;                    // subfolder inheriting an ancestor's key
    const unlocked = enc.isFolderUnlocked(folder);
    const prefs = (this.plugin.settings.folderEncPrefs ?? {})[folder] ?? {};
    // 0.634.0: a secure folder's line says what opens it.
    const secureOwn = hasOwn && enc.isSecureFolderKey(folder);
    // 0.639.0: a converted folder nobody has made a recovery key for yet
    // opens with the person's own password alone.
    const noRk = secureOwn && enc.secureNoRecoveryKey(folder);
    const status = secureOwn
      ? `${enc.secureHasOwnPassword(folder) ? "Opens with your password or the recovery key" : noRk ? "Opens with your password · no recovery key" : "Opens with the recovery key"} · ${unlocked ? "unlocked" : "locked"}`
      // 0.638.0 (step 10): name the kind, as the secure folder rows do.
      : hasOwn
      ? (unlocked ? "Lockable folder with its own password · unlocked" : "Lockable folder with its own password · locked")
      : inherited
        // Review round 3: the owner can be a secure folder (a Stashpad folder
        // dragged into one in the file explorer).
        ? `Inside the ${enc.isSecureFolderKey(owner) ? "secure" : "lockable"} folder “${(owner.split("/").pop()) || owner}”, uses its password · ${unlocked ? "unlocked" : "locked"}`
        // Review round 4: there's no vault-wide key to fall back on any more
        // (folderKeyEntry: own or a parent's key, else none). Round 5: "found",
        // since the key index can still be filling.
        : "No folder password found";

    // 0.684.1: this device opened the folder before, and its key file is gone.
    // Above "Set folder password…", which would make a new key.
    if (enc.keyFileMissing(folder)) {
      new Setting(host).setName("Key file missing")
        .setDesc("This folder had a password on this device, but its key file isn't there any more. If it isn't just still syncing, Stashpad can make it again: you need the folder's password. If its encryption was removed on another device, or you want to start over with a new password, forget the old key instead.")
        .addButton((b) => b.setButtonText("Bring back the key file…").onClick(() => { void openGoBack(this.plugin, folder, () => { this.update?.(); this.pfeRerender?.(); }); }))
        .addButton((b) => b.setButtonText("Forget the old key…").onClick(() => {
          openForgetKey(this.plugin, folder, () => { this.update?.(); this.pfeRerender?.(); });
        }));
    }

    // 0.618.0: a secure folder whose key file hasn't reached this device. Never
    // offer "Set folder password…" here: it would give the folder a second,
    // ordinary key, and the secure folder would quietly become a lockable one.
    if (prefs.secure && !hasOwn && !inherited) {
      new Setting(host).setName("Secure folder")
        .setDesc("This folder's key file isn't on this device yet. It may still be syncing. If you use Obsidian Sync, turn on syncing of all other file types in its settings, on every device.");
      // The way out of a LEFTOVER marker (a deleted secure folder whose name
      // was reused, or a folder made in the file explorer): forget it, on the
      // person's say-so only, since another device may still be syncing a key.
      new Setting(host).setName("Not a secure folder?")
        .setDesc("If this folder was never made secure on another device, or that secure folder was deleted, the old marker can be forgotten and the folder treated as a normal one.")
        .addButton((b) => b.setButtonText("Forget the marker…").onClick(() => {
          void this.plugin.forgetSecureMarker(folder).then((done) => { if (done) { this.update?.(); this.pfeRerender?.(); } });
        }));
      return;
    }

    const head = new Setting(host).setName("Password").setDesc(status);
    if (inherited) {
      head.addButton((b) => b.setButtonText("Manage on parent folder").onClick(() => { this.pfeSelected = owner; this.update?.(); this.pfeRerender?.(); }));
    } else if (!hasOwn && enc.keyFileMissing(folder)) {
      // 0.684.2: "Set folder password…" comes back once the old key is forgotten.
    } else if (!hasOwn) {
      head.addButton((b) => b.setButtonText("Set folder password…").setCta().onClick(() => { void settleMissingKey(this.plugin, folder, () => { this.update?.(); this.pfeRerender?.(); }).then((ok) => { if (ok) this.promptSetFolderPassword(folder); }); }));
    } else if (!unlocked) {
      head.addButton((b) => b.setButtonText("Unlock…").setCta().onClick(() => this.promptUnlockFolder(folder)));
    } else {
      // (0.135.0: the per-folder "Lock (forget password)" button is gone, same
      // reasoning as the vault-level "Lock now". Encrypting/decrypting the
      // folder's content is the "Lock this folder's notes" toggle below.)
      // 0.617.0: not for secure folders (their recovery key is the password).
      // 0.634.0: they get "Set your own password" instead, which keeps it.
      if (!enc.isSecureFolderKey(folder)) head.addButton((b) => b.setButtonText("Change password…").onClick(() => this.promptChangeFolderPassword(folder)));
      else head.addButton((b) => b.setButtonText(enc.secureHasOwnPassword(folder) ? "Change your password…" : noRk ? "Change password…" : "Set your own password…").onClick(() => this.promptSecureOwnPassword(folder)));
    }

    // 0.684.0: an earlier password (src/key-backups.ts). Locked too: a password
    // changed by mistake, or on another device, is when it's needed.
    if (hasOwn && !this.plugin.isSecureReplacing(folder) && !this.plugin.isSecureRekeyRunning(folder)) {
      new Setting(host).setName("Earlier passwords")
        .setDesc("Before a password or key changes, Stashpad saves the folder's key file on this device. If a change went wrong, go back to a password that opened the folder before.")
        .addButton((b) => b.setButtonText("Go back to an earlier password…").onClick(() => { void openGoBack(this.plugin, folder, () => { this.update?.(); this.pfeRerender?.(); }); }));
    }

    // 0.142.1: optional recovery password — a SECOND password that unlocks the same
    // folder, in case the primary is lost. Only offered once the folder owns its key
    // AND is unlocked (setting it wraps the live DEK). Managing recovery for an
    // inherited folder happens on its key-owning parent.
    // 0.617.1: not for secure folders: their recovery key is their recovery
    // mechanism, and the recovery slot is reserved for it (step 7).
    if (hasOwn && unlocked && !enc.isSecureFolderKey(folder)) {
      const hasRec = this.plugin.encryption.folderHasRecovery(folder);
      const rec = new Setting(host).setName("Recovery password")
        .setDesc(hasRec
          ? "A second password that also unlocks this folder. Keep it somewhere SEPARATE from the main password — a different password manager, printed, or with someone you trust."
          : "Optional second password that also unlocks this folder. Only worth it if you store it somewhere SEPARATE from the main password — two entries in the same password manager don't protect you from losing that manager. Recommended for SHARED folders: it survives someone else changing the main password.");
      rec.addButton((b) => b.setButtonText(hasRec ? "Change recovery…" : "Add recovery…").onClick(() => this.promptSetFolderRecovery(folder)));
      if (hasRec) rec.addButton((b) => { b.setButtonText("Remove recovery").onClick(() => this.promptRemoveFolderRecovery(folder)); b.buttonEl.addClass("mod-warning"); });
    }

    // 0.617.0: secure folders keep their generated recovery key in this device's
    // keychain; this shows it again (design §4, "Show it again later"). Offered
    // locked or unlocked: reading it needs no unlock, and it's how a user who
    // skipped saving it can still save it now.
    if (hasOwn && enc.isSecureFolderKey(folder) && noRk) {
      // 0.639.0: a converted folder has no recovery key until one is made
      // here (a new lock on the same key; nothing is encrypted again).
      // Offered locked too: the window asks for the password first.
      const rkRow = new Setting(host).setName("Recovery key")
        .setDesc("This folder has no recovery key yet: your password is the only way in. A recovery key is a second, generated key that also opens it, in case you forget the password. Making one changes nothing else.");
      if (!this.plugin.isSecureReplacing(folder) && !this.plugin.isSecureRekeyRunning(folder)) {
        rkRow.addButton((b) => b.setButtonText("Make a recovery key…").onClick(() => {
          void openMakeRecoveryKey(this.plugin, folder, () => { this.update?.(); this.pfeRerender?.(); });
        }));
      }
    } else if (hasOwn && enc.isSecureFolderKey(folder)) {
      new Setting(host).setName("Recovery key")
        .setDesc("The generated key that opens this secure folder. Shown only on a device that has it saved.")
        .addButton((b) => b.setButtonText("Show recovery key…").onClick(() => {
          new RecoveryKeyModal(this.app, folder.split("/").pop() || folder, () => enc.savedRecoveryKey(folder), undefined, { withPassword: enc.secureHasOwnPassword(folder) }).open();
        }));
    }

    // 0.618.0: an ordinary key under a leftover secure marker (a lockable folder
    // renamed onto an old secure folder's name). The marker still puts the
    // folder on the hold, so offer the way out here too.
    if (prefs.secure && hasOwn && !enc.isSecureFolderKey(folder)) {
      new Setting(host).setName("Leftover secure-folder mark")
        .setDesc("This folder has an ordinary password, but it's still marked as a secure folder, probably from an older folder with the same name. While marked, nothing can be written in it.")
        .addButton((b) => b.setButtonText("Forget the marker…").onClick(() => {
          void this.plugin.forgetSecureMarker(folder).then((done) => { if (done) { this.update?.(); this.pfeRerender?.(); } });
        }));
    }

    // 0.618.0: a secure folder is always encrypted, so none of the lockable
    // folder's options below (encrypt/unlock toggles, archive, trash, idle
    // re-encrypt, subfolders) apply. 0.634.0: the old "nothing can be written
    // yet" line was out of date since step 4.
    if (hasOwn && enc.isSecureFolderKey(folder)) {
      new Setting(host).setName("Secure folder")
        .setDesc("Always encrypted on disk. While the folder is open, its notes are decrypted in memory and only the encrypted version is saved. That's a design goal, not a guarantee: the help tab has the details.");
      // 0.639.0: not while the folder has no recovery key (a reminder that
      // arrived before the key file holding the new one).
      if (!noRk && keySavePending(prefs.secure, enc.secureKeyLine(folder))) {
        new Setting(host).setName("Recovery key not saved yet")
          .setDesc("Save it in your password manager and paste it back to check it. Until then, you're reminded each time Obsidian starts.")
          .addButton((b) => b.setButtonText("Save it…").setCta().onClick(() => openSaveRecoveryKey(this.plugin, folder, () => { this.update?.(); this.pfeRerender?.(); })))
          .addButton((b) => b.setButtonText("Stop reminding…").onClick(() => confirmSkipRecoveryKey(this.plugin, folder, () => { this.update?.(); this.pfeRerender?.(); })));
      }
      // 0.635.0: Replace key (src/secure-replace-key.ts).
      const redraw = (): void => { this.update?.(); this.pfeRerender?.(); };
      const replacing = this.plugin.isSecureReplacing(folder);
      const stuck = this.plugin.secureCopyStuck(folder);
      if (this.plugin.isSecureRekeyRunning(folder) || (replacing && !stuck)) {
        new Setting(host).setName("Replacing the key").setDesc("Its files are being encrypted again with the new key. The folder opens again when that's done.");
      } else if (stuck) {
        // Review rounds 2–4: closed until the copy of the new key that other
        // devices sync holds it (this device's record). Continue asks for the
        // password if needed and tries again; "Open it here anyway" is the way
        // out when the copy can't be fixed from here.
        new Setting(host).setName("The new key isn't on your other devices yet")
          .setDesc("Its synced copy couldn't be written, so the folder stays closed here and its files weren't encrypted again (they still open). Continue tries again; restarting Obsidian does too. If the copy holds a different key (for example another device replaced the key at the same time), Continue can't fix it: open the folder here anyway, and notes you save here won't open on your other devices until the copy is sorted out.")
          .addButton((b) => b.setButtonText("Continue…").setCta().onClick(() => openContinueSecureRekey(this.plugin, folder, redraw)))
          .addButton((b) => b.setButtonText("Open it here anyway…").onClick(() => {
            new ConfirmModal(this.app, "Open it here anyway?",
              `“${folder.split("/").pop() || folder}” opens on this device with its new key even though the copy your other devices sync doesn't hold that key. Notes you add or change here won't open on your other devices until that copy holds the new key. Its files stay as they are; Continue encrypts them again later.`,
              "Open it here", (ok) => { if (ok) { this.plugin.clearSecureCopyStuck(folder); redraw(); } }, "Cancel", true).open();
          }));
      } else if (this.plugin.secureRekeyUnfinished(folder)) {
        new Setting(host).setName("Replacing the key isn't finished")
          .setDesc("Some files are still encrypted with the old key. They open as before; continue to encrypt them with the new key.")
          .addButton((b) => b.setButtonText("Continue…").setCta().onClick(() => openContinueSecureRekey(this.plugin, folder, redraw)));
      }
      // Review round 4: a forget this device is waiting on ("Forget it on this
      // device" chosen before the Replace key). Never automatic from a synced
      // value: the person presses it once the new recovery key is safe.
      // 0.639.0 (review round 10): not while the folder has no recovery key
      // (a forget arranged for a key whose write didn't land).
      if (!noRk && this.plugin.secureForgetPending(folder)) {
        // Review round 5: offered only when the CURRENT key's recovery key is
        // recorded as checked (not skipped, not a key this device doesn't
        // know), and behind a confirm: a synced record could still be wrong.
        const ks = prefs.secure?.keySaved;
        const checked = !!ks && ks.how === "checked" && ks.keyId === enc.secureKeyLine(folder)?.[0];
        // 0.639.0 (blind review round 3): a folder with a password of its own
        // (Make a recovery key, or Replace key with a password) still opens
        // with it, so the words don't say "nobody can open it".
        const withPw = enc.secureHasOwnPassword(folder);
        // Round 8: "what it saved here": after Replace key with a password
        // that's the new password too, not only the recovery key.
        const row = new Setting(host).setName(withPw ? "This device still keeps the folder's secrets" : "This device still keeps the new key")
          .setDesc(withPw
            ? (checked
              ? "This device isn't meant to keep this folder's password. The recovery key was checked as saved; forget what this device kept (its password and recovery key) once you're sure you have it."
              : "This device isn't meant to keep this folder's password. Stashpad keeps what it saved here (the recovery key, and a new password if the key was replaced) until the recovery key is saved elsewhere (paste it back with “Save it…”), then forgets it.")
            : checked
            ? "You'd chosen to forget this folder's password on this device. Its new recovery key was checked as saved; forget the new key here once you're sure you have it."
            : "You'd chosen to forget this folder's password on this device. Stashpad keeps the new key here until its recovery key is saved (paste it back with “Save it…”), then forgets it.");
        if (checked) row.addButton((b) => b.setButtonText("Forget it on this device…").onClick(() => {
          const name = folder.split("/").pop() || folder;
          new ConfirmModal(this.app, withPw ? "Forget the recovery key on this device?" : "Forget the new key on this device?",
            withPw
              ? `This removes “${name}”'s password and recovery key from this device's keychain. The folder still opens with your password wherever you type it, and with the recovery key if it's saved somewhere else.`
              : `This removes “${name}”'s password and recovery key from this device's keychain. Only do it if the new recovery key is saved somewhere else: without it, and without this device's copy, nobody can open the folder.`,
            "Forget it", (ok) => { if (ok) void this.plugin.forgetSecureKeyNow(folder).then(redraw); }, "Cancel", true).open();
        }));
      }
      if (!replacing && !stuck && unlocked) {
        new Setting(host).setName("Replace key")
          .setDesc("If this folder's password or recovery key may have got out: a new key and a new recovery key, and every note and file encrypted again with it. It protects what's written from now on; copies that already exist elsewhere still open with the old password or recovery key.")
          .addButton((b) => b.setButtonText("Replace key…").onClick(() => openReplaceSecureKey(this.plugin, folder, redraw)));
      }
      if (!replacing && this.app.vault.getAbstractFileByPath(`${folder}/${SECURE_OLD_KEY_DIR}`)) {
        // 0.637.0: Convert to secure folder parks the old locked files in
        // `_old-key/converted/`; the same button removes them.
        const converted = !!this.app.vault.getAbstractFileByPath(`${folder}/${SECURE_OLD_KEY_DIR}/${CONVERT_OLD_DIR}`);
        const rekeyed = (this.app.vault.getAbstractFileByPath(`${folder}/${SECURE_OLD_KEY_DIR}`) as { children?: { name: string }[] } | null)?.children?.some((c) => c.name !== CONVERT_OLD_DIR) ?? false;
        new Setting(host).setName(converted && !rekeyed ? "Old encrypted files" : "Copy under the old key")
          .setDesc(converted && !rekeyed
            ? `The folder's locked files and its notes' earlier versions from before it became a secure folder, still encrypted, kept in its “${SECURE_OLD_KEY_DIR}” folder. Remove them once your notes open on all your devices.`
            : `The folder's files from before its key was replaced${converted ? " (and its locked files and earlier versions from before it became a secure folder)" : ""}, kept in its “${SECURE_OLD_KEY_DIR}” folder. Until they're removed, the old password or recovery key opens them. Remove them once your notes open with the new key on all your devices.`)
          .addButton((b) => b.setButtonText("Remove the old copy…").onClick(() => { void openRemoveSecureOldCopy(this.plugin, folder, redraw); }));
        if (rekeyed) new Setting(host).setName("Look at the old copy")          // 0.708.0
          .setDesc("Makes a separate secure folder from it, next to this one, with the notes as they were when the key was replaced. It opens with the old password or recovery key. This folder and the old copy aren't changed.")
          .addButton((b) => b.setButtonText("Open the old copy as a new folder…").onClick(() => { void openOldCopyAsFolder(this.plugin, folder, redraw); }));
      }
      // 0.637.0 (blind review round 1): a conversion cut short after the
      // switch left its sealed clean-up plan in the folder. Shown only then.
      const finish = new Setting(host).setName("Finish converting")
        .setDesc("Converting this folder stopped after it became a secure folder, before the old plain files were removed. Finish it here, on the device that converted it, with the folder open.")
        .addButton((b) => b.setButtonText("Finish converting…").onClick(() => { void openFinishConvert(this.plugin, folder, redraw); }));
      finish.settingEl.hide();
      void hasConvertJournal(this.plugin, folder).then((has) => { if (has && finish.settingEl.isConnected) finish.settingEl.show(); });
      // Round 24: locked files changed on another device after converting
      // (`_changed-…`), and (round 25) ones locked there before the change
      // reached it: sealed with this folder's key, so only from here.
      const changed = new Setting(host).setName("Locked files from another device")
        .setDesc("Locked notes from another device: changed there after this folder was converted (kept as “_changed-…” files), or locked there before it knew. They're still encrypted. A secure folder can't hold them as notes: unlock them into a normal folder, then move what you need back in. (If you cleared an unfinished conversion's record, an old locked file it couldn't move aside shows here too: its notes are already in the folder, so move that one out instead.) Replace key waits until they're gone.")
        .addButton((b) => b.setButtonText("Unlock into a folder…").onClick(() => { void openUnlockChanged(this.plugin, folder, redraw); }));
      changed.settingEl.hide();
      void changedCopiesIn(this.plugin, folder).then((l) => { if (l.length && changed.settingEl.isConnected) changed.settingEl.show(); });
      return;
    }

    const setPref = async (patch: Partial<FolderEncPrefs>) => {
      this.plugin.settings.folderEncPrefs = { ...(this.plugin.settings.folderEncPrefs ?? {}), [folder]: { ...((this.plugin.settings.folderEncPrefs ?? {})[folder] ?? {}), ...patch } };
      await this.plugin.saveSettings();
    };

    // (0.136.0: the per-folder "Archive" mark toggle is gone — every folder
    // implicitly owns an `archive/` subfolder. What remains configurable is
    // whether archiving INTO it encrypts: the "Encrypt archived notes" pair
    // below.)

    // 0.137.1: no more "Use global default" — the global follow-Obsidian's-
    // trash option is gone; unset simply means Stashpad's own trash.
    new Setting(host).setName("Trash handling").setDesc("Where notes deleted from this folder go.")
      .addDropdown((d) => d
        .addOption("", "Stashpad trash (default)")
        .addOption("obsidian", "Obsidian native trash")
        .setValue(prefs.trashHandling === "obsidian" ? "obsidian" : "")
        .onChange((v) => setPref({ trashHandling: (v || undefined) as FolderEncPrefs["trashHandling"] })));

    // 0.136.0: `requireKey` gates turning a pair ON behind an actual unlock
    // (vault key, or this folder's own key) — the archive/trash pairs used to
    // flip on without ever proving a key exists. Every path ends in
    // pfeRerender so the toggles + sub-toggles always show the REAL state
    // (a cancelled password prompt used to leave the switch flipped, and the
    // hide-filenames sub-toggles never enabled without a full reopen).
    // 0.638.0: optional `desc` (only the lock switch has one).
    const pair = (label: string, cKey: keyof FolderEncPrefs, fKey: keyof FolderEncPrefs, onContent?: (v: boolean) => Promise<void>, requireKey = false, desc?: string) => {
      new Setting(host).setName(label).setDesc(desc ?? "")
        .addToggle((t) => t.setValue(!!prefs[cKey]).onChange(async (v) => {
          if (v && requireKey) {
            // 0.143.0: per-folder only — this option needs the folder's OWN key.
            // If it has none, tell the user to set a folder password first.
            // 0.295.2: verify the negative on disk — a `.stashkey` synced in from
            // another device fires no vault event, so the index can be stale.
            if (!(await this.plugin.encryption.recheckFolderKeyOnDisk(folder))) {
              new Notice("Give this folder a password first (the “Set folder password…” button above), then enable this.");
              this.pfeRerender?.(); return;
            }
            const dek = await this.plugin.ensureFolderUnlocked(folder);
            if (!dek) { this.pfeRerender?.(); return; } // prompt cancelled/failed → revert
          }
          const patch: Partial<FolderEncPrefs> = {}; (patch as Record<string, unknown>)[cKey] = v; if (!v) (patch as Record<string, unknown>)[fKey] = false;
          await setPref(patch);
          if (onContent) await onContent(v);
          this.pfeRerender?.();
        }));
      new Setting(host).setName(`↳ ${label} — hide filenames`).setClass("stashpad-subsetting")
        .addToggle((t) => { t.setValue(!!prefs[fKey]); t.setDisabled(!prefs[cKey]); t.onChange(async (v) => { const p: Partial<FolderEncPrefs> = {}; (p as Record<string, unknown>)[fKey] = v; await setPref(p); this.pfeRerender?.(); }); });
    };
    // 0.638.0 (step 10): "Lock", the lockable folder's verb (was "Encrypt this
    // folder's notes"); the pref keys are unchanged.
    pair("Lock this folder's notes", "encryptContent", "encryptFilenames", async (v) => {
      if (v) await this.plugin.lockFolder(folder); else await this.plugin.unlockFolder(folder);
      // Lock/unlock may be cancelled (password prompt dismissed) or partial — set the
      // pref to the folder's ACTUAL locked state so the toggle never claims a state
      // the folder isn't in.
      const has = (this.plugin.settings.lockedSubtrees ?? []).some((e) => (e.folder || "").replace(/\/+$/, "") === folder);
      await setPref({ encryptContent: has, ...(has ? {} : { encryptFilenames: false }) });
    }, false,
    // Blind review round 2: the switch shows the folder's flag, which the
    // folder menu and Edit folder can turn on without locking anything.
    // Round 7: the switch shows the mark (encryptContent), not the lock state,
    // and the two can differ; the text says only what's always true.
    "On locks the folder's notes and, if the folder then has locked notes, marks it for encrypting everything at once (otherwise it switches back off); off unlocks them. The switch shows that mark, which the folder menu and Edit folder can set too, so it can differ from what's locked right now.");
    pair("Encrypt archived notes", "archiveEncryptContent", "archiveEncryptFilenames", async (v) => {
      // 0.137.2 (retro-apply): offer to lock what's ALREADY in the archive —
      // the pref alone only affects future arrivals.
      if (!v) return;
      const plainCount = this.plugin.archivedPlainNotesIn(`${folder}/archive`).length;
      if (plainCount === 0) return;
      new ConfirmModal(this.app,
        `Encrypt the ${plainCount} note${plainCount === 1 ? "" : "s"} already archived?`,
        `“${folder.split("/").pop()}”'s archive already holds ${plainCount} plaintext note${plainCount === 1 ? "" : "s"}. Encrypt ${plainCount === 1 ? "it" : "them"} now too? (Skipping leaves ${plainCount === 1 ? "it" : "them"} readable; only notes archived from now on get encrypted.)`,
        "Encrypt them",
        async (ok) => {
          if (!ok) return;
          const n = await this.plugin.encryptExistingArchiveNotes(folder);
          new Notice(n > 0 ? `Encrypted ${n} archived note${n === 1 ? "" : "s"}.` : "Nothing was encrypted (cancelled or already locked).");
          this.pfeRerender?.();
        }).open();
    }, true);
    pair("Encrypt trashed notes", "trashEncryptContent", "trashEncryptFilenames", undefined, true);

    // 0.139.0 (peek): per-folder auto-re-encrypt idle override. Blank = use the
    // global setting; a number overrides it for this folder; 0 = off here.
    new Setting(host).setName("Auto re-encrypt after idle minutes")
      .setDesc("Override the global auto-re-encrypt timer for this folder. Blank = use global; 0 = off for this folder. A cancellable countdown always shows first, and open notes are never touched.")
      .addText((t) => {
        t.setPlaceholder("global");
        t.setValue(prefs.reEncryptAfterMin == null ? "" : String(prefs.reEncryptAfterMin));
        t.onChange((v) => {
          const s = v.trim();
          { const n = Number(s); if (s === "") void setPref({ reEncryptAfterMin: undefined }); else if (Number.isFinite(n) && n >= 0) void setPref({ reEncryptAfterMin: Math.floor(n) }); else { t.setValue(prefs.reEncryptAfterMin == null ? "" : String(prefs.reEncryptAfterMin)); } }
        });
      });

    // Subfolders: each shares this folder's key (inheritance), but you can encrypt
    // their notes / hide their filenames individually.
    // 0.636.0 (secure folders step 8, §10a): store each locked note as its own
    // encrypted file (src/locked-split.ts). Here only, never in a menu.
    if (hasOwn) {
      const redrawSplit = (): void => { this.update?.(); this.pfeRerender?.(); };
      new Setting(host).setName("Split into separate files (preview)")
        .setDesc(prefs.splitLocked
          ? "Notes you lock here are stored one encrypted file per note. Run it again to split any locked notes still stored as one file (for example ones locked on a device with an older Stashpad)."
          : "Store each locked note as its own encrypted file instead of one file per locked group: a damaged file then loses one note, not the group. Same password, same locking. Shows what it would do first.")
        .addButton((b) => b.setButtonText("Split into separate files…").onClick(() => { void openSplitFolder(this.plugin, folder, redrawSplit); }));
      // 0.644.0 (D, group 1): "Clean up leftovers…" (src/locked-leftovers.ts)
      // replaces "Remove the old copies…": every kind of sealed leftover,
      // judged group by group, moved to the trash with Undo. Locked notes an
      // "Unlock what's here" couldn't read are never touched by it: they're
      // put back (and unlocked later).
      const parked = hasParkedFiles(this.plugin, folder);
      if (parked || hasLeftoverHints(this.plugin, folder)) {
        const row = new Setting(host).setName("Leftover encrypted copies (preview)")
          .setDesc(`Encrypted copies a split left in “${OLD_BUNDLES_DIR}”, pieces of a lock or split that stopped part-way, and any locked notes an unlock couldn't read. “Clean up leftovers…” shows what isn't needed any more and moves it to the trash; locked notes waiting to be put back always stay (“Put back unread notes…”).`)
          .addButton((b) => b.setButtonText("Clean up leftovers…").onClick(() => { void openCleanUpLeftovers(this.plugin, folder, redrawSplit); }));
        if (parked) row.addButton((b) => b.setButtonText("Put back unread notes…").onClick(() => { void openPutBackParked(this.plugin, folder, redrawSplit); }));
      }
      // 0.637.0 (secure folders step 9, design §10): Settings only, never in a
      // menu. The look says what it would do and what has to happen first.
      new Setting(host).setName("Convert to secure folder (preview)")
        .setDesc("Turn this lockable folder into a secure folder: every note kept encrypted on disk all the time, not only while it's locked, each note its own encrypted file, opened in memory. Same key and same password. Shows what it would do first.")
        .addButton((b) => b.setButtonText("Convert to secure folder…").onClick(() => { void openConvertFolder(this.plugin, folder, redrawSplit); }));
    } else if (!inherited && !prefs.secure) {
      // 0.637.0: a normal folder converts once it has a password of its own
      // (the conversion keeps the folder's key and password).
      new Setting(host).setName("Convert to secure folder (preview)")
        .setDesc("Keep every note encrypted on disk all the time. Give the folder a password first, with the button above; converting keeps that password.")
        .addButton((b) => b.setButtonText("Convert to secure folder…").onClick(() => { void openConvertFolder(this.plugin, folder, () => { this.update?.(); this.pfeRerender?.(); }); }));
    }

    const subs = this.plugin.discoverStashpadFolders().filter((sf) => sf !== folder && sf.startsWith(folder + "/")).sort();
    if (subs.length) {
      new Setting(host).setName("Subfolders").setDesc(`${subs.length} subfolder${subs.length === 1 ? "" : "s"} — they use “${folder.split("/").pop()}”'s password. Lock each one on its own.`).setHeading();
      for (const sub of subs) {
        const sp = (this.plugin.settings.folderEncPrefs ?? {})[sub] ?? {};
        const setSubPref = async (patch: Partial<FolderEncPrefs>) => {
          this.plugin.settings.folderEncPrefs = { ...(this.plugin.settings.folderEncPrefs ?? {}), [sub]: { ...((this.plugin.settings.folderEncPrefs ?? {})[sub] ?? {}), ...patch } };
          await this.plugin.saveSettings();
        };
        const subLocked = (this.plugin.settings.lockedSubtrees ?? []).some((e) => (e.folder || "").replace(/\/+$/, "") === sub);
        const rel = sub.slice(folder.length + 1);
        new Setting(host).setName(rel)
          .addToggle((t) => t.setValue(subLocked).onChange(async (v) => {
            if (v) await this.plugin.lockFolder(sub); else await this.plugin.unlockFolder(sub);
            const has = (this.plugin.settings.lockedSubtrees ?? []).some((e) => (e.folder || "").replace(/\/+$/, "") === sub);
            await setSubPref({ encryptContent: has, ...(has ? {} : { encryptFilenames: false }) });
            this.update?.(); this.pfeRerender?.();
          }));
        new Setting(host).setName(`↳ ${rel} — hide filenames`).setClass("stashpad-subsetting")
          .addToggle((t) => { t.setValue(!!sp.encryptFilenames); t.setDisabled(!subLocked); t.onChange((v) => void setSubPref({ encryptFilenames: v })); });
      }
    }
  }

  /** 0.94.3: General tab decomposed into per-setting items (render at DISPLAY
   *  time, so values + the folder list are always fresh). Simple settings use
   *  renderDef; the dynamic search-scope / create-Stashpad block is a
   *  sectionDef. Replaces the imperative renderGeneralTab for search. */
  /** 0.110.0: the old monolithic "General" tab decomposed into focused
   *  categories. Every setting's code is unchanged — each is just pushed into
   *  the bucket whose heading it's most relevant to. itemsForTab routes each
   *  bucket to its own settings page. Anything that doesn't fit a precise
   *  category goes to `misc`. */
  private buildGeneralCategories(): Record<
    "foldersStorage" | "importExport" | "datesTime" | "listDisplay"
    | "timeWindow" | "attachmentsMedia" | "privacy" | "linkPreviews"
    | "movingNotes" | "deleting" | "composerCopy" | "windowsTabs" | "maintenance",
    SettingDefinitionItem[]
  > {
    const set = async () => this.plugin.saveSettings();
    const toggle = (
      name: string, desc: string, get: () => boolean, put: (v: boolean) => void, aliases?: string[],
    ): SettingDefinitionItem => this.renderDef(name, desc, (s) =>
      s.addToggle((t) => t.setValue(get()).onChange(async (v) => { put(v); await set(); })), aliases);

    const cats = {
      foldersStorage: [] as SettingDefinitionItem[],
      importExport: [] as SettingDefinitionItem[],
      datesTime: [] as SettingDefinitionItem[],
      listDisplay: [] as SettingDefinitionItem[],
      timeWindow: [] as SettingDefinitionItem[],
      attachmentsMedia: [] as SettingDefinitionItem[],
      privacy: [] as SettingDefinitionItem[],
      linkPreviews: [] as SettingDefinitionItem[],
      movingNotes: [] as SettingDefinitionItem[],
      deleting: [] as SettingDefinitionItem[],
      composerCopy: [] as SettingDefinitionItem[],
      windowsTabs: [] as SettingDefinitionItem[],
      maintenance: [] as SettingDefinitionItem[],
    };

    cats.foldersStorage.push(this.renderDef("Stashpad notes folder", "Vault-relative folder where Stashpad stores its notes and attachments. Created on demand.", (s) => {
      s.addText((t) => {
        new FolderSuggest(this.app, t.inputEl);
        t.setValue(this.plugin.settings.folder).setPlaceholder("Stashpad");
        // 0.140.16: validate + persist on COMMIT (blur/Enter), not per keystroke —
        // the old onChange wrote settings.folder for every prefix ("S", "St", …),
        // so other subsystems reading it mid-type (or a settings-close mid-type)
        // saw a bogus folder. Also check EVERY path segment against the FULL
        // reserved set (was last-segment-only and missing the Stashpad reserved
        // subfolders), so the notes folder can't be nested inside archive/_deleted/etc.
        const commit = async (): Promise<void> => {
          const cleaned = (t.getValue() || "").trim().replace(/^\/+|\/+$/g, "") || DEFAULT_SETTINGS.folder;
          const segs = cleaned.split("/").filter(Boolean);
          const reserved = new Set([
            this.plugin.settings.importDropFolder,
            this.plugin.settings.exportFolder,
            // Stashpad-reserved subfolders — a notes folder must not BE or live under one.
            "_attachments", "_processed", "_failed-imports", "_authors", "_deleted", "archive", "trash", ".stashpad",
          ].map((x) => (x ?? "").trim().replace(/^\/+|\/+$/g, "")).filter(Boolean));
          if (segs.some((seg) => reserved.has(seg))) {
            new Notice(`"${cleaned}" uses a reserved Stashpad subfolder name. Pick something else.`);
            t.setValue(this.plugin.settings.folder); // restore the last valid value
            return;
          }
          if (cleaned === this.plugin.settings.folder) return;
          // 0.522.0: the default folder becomes a Stashpad the first time it
          // opens, so it can't sit inside (or hold) one. An existing Stashpad
          // passes, so pointing this at any current Stashpad still works.
          // 0.525.0: checkCreateStashpadFolder also refuses Stashpad's own
          // folders the list above misses (_archive, .archive, case variants).
          const nest = this.plugin.checkCreateStashpadFolder(cleaned);
          if (!nest.ok) {
            // 0.528.0: NOT redirected (this is a setting the user is typing, and
            // silently saving a different path would surprise them); name the
            // vault-root alternative so they can type it.
            const alt = rootRedirectName(nest);
            new Notice(`${nestBlockMessage(nest)} ${alt ? `Pick another folder, such as "${alt}" at the top of your vault.` : "Pick another folder."}`);
            t.setValue(this.plugin.settings.folder);
            return;
          }
          this.plugin.settings.folder = cleaned;
          await set();
        };
        saveOnLeave(t.inputEl, commit);
      });
    }, ["folder", "path", "location", "notes"]));

    cats.importExport.push(toggle("Auto-import dropped files", "When on, any file you drop directly into a Stashpad folder is imported automatically: markdown becomes a note (the original is archived to .archive); other files move to _attachments with a note that links to them. Large drops ask for confirmation first.",
      () => this.plugin.settings.autoImport, (v) => { this.plugin.settings.autoImport = v; }, ["import", "drop", "auto"]));

    cats.foldersStorage.push(toggle("Inherit Obsidian's excluded files", "Also hide files matching Obsidian's “Excluded files” list (Settings → Files & Links) from Stashpad's link autocomplete and file surfaces — so you manage exclusions in one place. Plugin-internal formats like .edtz are always excluded regardless.",
      () => this.plugin.settings.inheritObsidianExclusions, (v) => { this.plugin.settings.inheritObsidianExclusions = v; }, ["excluded", "ignore", "files"]));

    // 0.378.0: opt-in in-vault config folder — moves the big list-type settings
    // out of data.json into a vault folder that any file-sync picks up.
    cats.foldersStorage.push(this.renderDef(
      "Store settings in a vault folder (syncs everywhere)",
      "Move the large, list-type settings — snippets, saved views & searches, menus & toolbar, note templates, and per-folder appearance — out of the plugin's data.json into a normal vault folder, so ANY file sync (Obsidian Sync, Git, Syncthing, iCloud…) carries them, not just Obsidian's plugin-settings sync. Core preferences, hotkeys and encryption stay in data.json. Opt-in: a backup of data.json is made first, and you can turn it off any time to move everything back.",
      (s) => {
        const cur = this.plugin.getConfigFolder();
        const reserved = [
          this.plugin.settings.folder, this.plugin.settings.importDropFolder, this.plugin.settings.exportFolder,
          "_attachments", "_processed", "_failed-imports", "_authors", "_deleted", "archive", "trash", ".stashpad",
        ].filter((x): x is string => typeof x === "string" && !!x);
        if (!cur) {
          let path = "Stashpad Config";
          s.addText((t) => {
            new FolderSuggest(this.app, t.inputEl);
            t.setPlaceholder("Stashpad Config").setValue(path).onChange((v) => { path = v; });
          });
          s.addButton((b) => b.setButtonText("Enable").setCta().onClick(() => {
            const clean = (path || "").trim().replace(/^\/+|\/+$/g, "") || "Stashpad Config";
            const v = isValidConfigFolder(clean, reserved);
            if (!v.ok) { new Notice(`Can't use “${clean}” as the config folder (${v.reason}). Pick another.`); return; }
            new ConfirmModal(
              this.app,
              "Store settings in a vault folder?",
              `Stashpad will move snippets, saved views, menus, templates and per-folder appearance into **${clean}/**, back up your current data.json, and read/write them there from now on. You can turn this off any time to move them back.`,
              "Enable",
              async (confirmed) => {
                if (!confirmed) return;
                const done = (r: { ok: boolean; error?: string }): void => {
                  if (r.ok) { new Notice(`Config folder enabled → ${clean}`); this.refresh(); }
                  else notify(`Couldn't enable the config folder: ${r.error}`);
                };
                const r = await this.plugin.enableConfigFolder(clean);
                if (r.found) this.askUseFolderSettings(clean, () => this.plugin.enableConfigFolder(clean, true), done);
                else done(r);
              },
            ).open();
          }));
        } else {
          const mirrors = this.plugin.getConfigMirrors();
          const mirrorLine = mirrors.length ? ` Also kept mirrored (synced backups) in: ${mirrors.map((m) => `“${m}/”`).join(", ")}.` : "";
          s.setDesc(`Settings are stored in the vault folder “${cur}/”.${mirrorLine} Change the folder below (Stashpad copies your config across and keeps the old folder as a synced mirror), or turn it off to move everything back into data.json.`);
          let path = cur;
          s.addText((t) => {
            new FolderSuggest(this.app, t.inputEl);
            t.setValue(cur).onChange((v) => { path = v; });
          });
          s.addButton((b) => b.setButtonText("Move").onClick(() => {
            const clean = (path || "").trim().replace(/^\/+|\/+$/g, "");
            if (!clean || clean === cur) { new Notice("Enter a different folder to move to."); return; }
            const v = isValidConfigFolder(clean, reserved);
            if (!v.ok) { new Notice(`Can't use “${clean}” (${v.reason}).`); return; }
            new ConfirmModal(
              this.app,
              "Move the config folder?",
              `Copy your config from **${cur}/** to **${clean}/** and read/write there from now on. The old folder is kept as a synced mirror (a redundant backup that Stashpad keeps up to date) — you can stop mirroring it below.`,
              "Move",
              async (confirmed) => {
                if (!confirmed) return;
                const done = (r: { ok: boolean; error?: string }): void => {
                  if (r.ok) { new Notice(`Config folder moved → ${clean}`); this.refresh(); }
                  else notify(`Couldn't move the config folder: ${r.error}`);
                };
                const r = await this.plugin.relocateConfigFolder(clean);
                if (r.found) this.askUseFolderSettings(clean, () => this.plugin.relocateConfigFolder(clean, true), done);
                else done(r);
              },
            ).open();
          }));
          s.addButton((b) => b.setButtonText("Add mirror").setTooltip("Also write config to this folder as a synced backup").onClick(async () => {
            const clean = (path || "").trim().replace(/^\/+|\/+$/g, "");
            if (!clean || clean === cur) { new Notice("Enter a different folder to mirror to."); return; }
            const v = isValidConfigFolder(clean, reserved);
            if (!v.ok) { new Notice(`Can't use “${clean}” (${v.reason}).`); return; }
            const r = await this.plugin.addConfigMirror(clean);
            if (r.ok) { new Notice(`Now mirroring config to ${clean}`); this.refresh(); }
            else notify(`Couldn't add the mirror: ${r.error}`);
          }));
          s.addExtraButton((b) => b.setIcon("panel-left").setTooltip("Show in Obsidian's file explorer").onClick(() => {
            const file = this.app.vault.getAbstractFileByPath(`${cur}/DO NOT DELETE — Stashpad config.md`);
            const fe = (this.app as unknown as { internalPlugins?: { getPluginById?: (id: string) => { instance?: { revealInFolder?: (f: unknown) => void } } } }).internalPlugins?.getPluginById?.("file-explorer");
            if (file && fe?.instance?.revealInFolder) fe.instance.revealInFolder(file);
          }));
          if (mirrors.length) {
            s.addButton((b) => b.setButtonText(`Stop mirroring (${mirrors.length})`).onClick(() => {
              new ConfirmModal(
                this.app,
                "Stop mirroring config?",
                `Stashpad will stop writing to the mirror folder(s): ${mirrors.map((m) => `**${m}/**`).join(", ")}. The folders are left on disk (now stale) — you can delete them.`,
                "Stop mirroring",
                async (confirmed) => {
                  if (!confirmed) return;
                  for (const m of mirrors) await this.plugin.removeConfigMirror(m);
                  new Notice("Stopped mirroring.");
                  this.refresh();
                },
              ).open();
            }));
          }
          s.addButton((b) => b.setButtonText("Turn off").setWarning().onClick(() => {
            new ConfirmModal(
              this.app,
              "Move settings back into data.json?",
              `This moves everything from **${cur}/** back into the plugin's data.json. The folder is left in place — you can delete it afterwards.`,
              "Turn off",
              async (confirmed) => {
                if (!confirmed) return;
                const done = (r: { ok: boolean; error?: string }): void => {
                  if (r.ok) { new Notice("Settings moved back into data.json."); this.refresh(); }
                  else notify(`Couldn't turn off the config folder: ${r.error}`);
                };
                const r = await this.plugin.disableConfigFolder();
                if (!r.unread?.length) { done(r); return; }
                new ConfirmModal(
                  this.app,
                  "Turn off without those settings?",
                  `${r.unread.join(", ")} in **${cur}/** can't be read on this device: not synced yet, or damaged.\nIf you turn the folder off now, those lists start over with defaults, here and on your other devices. The folder itself isn't changed.\nIf it's still syncing, cancel and try again later.`,
                  "Turn off anyway",
                  (yes) => { if (yes) void this.plugin.disableConfigFolder(true).then(done); },
                  "Cancel",
                  true,
                ).open();
              },
            ).open();
          }));
        }
      },
      ["config", "sync", "vault folder", "snippets", "data.json", "portable", "storage", "stashpad config"],
    ));

    cats.foldersStorage.push(toggle("Include pinned notes in the folder switcher", "When on, the folder switcher / creator (the folder button and the “Open or switch Stashpad folder” command) also lists your pinned notes, so you can jump straight to one. Off keeps the picker focused on folders.",
      () => this.plugin.settings.folderSwitcherIncludePinned, (v) => { this.plugin.settings.folderSwitcherIncludePinned = v; }, ["pinned", "switcher", "folder", "picker", "jump"]));

    // 0.561.0: the setup modal after "Create new Stashpad" in the folder switcher.
    cats.foldersStorage.push(toggle("Set up new folders", "After you create a folder from the folder switcher, open a short setup window for its icon, where it sits in the switcher (pinned, downranked, hidden) and blur. Skip leaves everything at the defaults. The same window is always available from \"Edit folder…\" on a folder's right-click menu.",
      () => this.plugin.settings.folderSetupOnCreate !== false, (v) => { this.plugin.settings.folderSetupOnCreate = v; }, ["new folder", "create", "setup", "icon", "pin", "blur", "edit folder"]));

    // 0.118.6: per-folder tab icon — moved here from the Encryption tab's
    // per-folder panel so it's searchable. Pick a folder, then enter a Lucide
    // icon id; a live preview shows whether it's valid.
    cats.foldersStorage.push(this.renderDef("Folder tab icon", "Give a folder its own Lucide icon (e.g. rocket, star, book-open) shown on its tab, the folder switcher, and its folder-panel row. Pick a folder, then start typing in the icon box — matching icons appear with previews; pick one. Blank = the default icon. Set per folder.", (s) => {
      const folders = this.plugin.discoverStashpadFolders();
      if (folders.length === 0) { s.setDesc("No Stashpad folders found yet."); return; }
      if (!this.iconPickFolder || !folders.includes(this.iconPickFolder)) this.iconPickFolder = folders[0];
      let textComp: import("obsidian").TextComponent | null = null;
      const preview = s.controlEl.createSpan({ cls: "stashpad-folder-icon-preview" });
      const paint = (val: string): void => { preview.empty(); const v = val.trim(); if (v) setIcon(preview, v); };
      s.addDropdown((d) => {
        for (const f of folders) d.addOption(f, f.split("/").pop() || f);
        d.setValue(this.iconPickFolder!);
        d.onChange((v) => { this.iconPickFolder = v; const cur = this.plugin.getFolderIcon(v) ?? ""; textComp?.setValue(cur); paint(cur); });
      });
      s.addText((t) => {
        textComp = t;
        t.setPlaceholder("type to search… (e.g. rocket)");
        // 0.121.10: type-ahead icon search with previews — no need to know ids.
        new IconSuggest(this.app, t.inputEl);
        t.setValue(this.plugin.getFolderIcon(this.iconPickFolder!) ?? "");
        t.onChange(async (v) => { paint(v); await this.plugin.setFolderIcon(this.iconPickFolder!, v.trim()); });
      });
      paint(this.plugin.getFolderIcon(this.iconPickFolder) ?? "");
    }, ["icon", "folder", "tab", "lucide", "emoji", "switcher"]));

    // 0.611.0: short-screen layout (see StashpadView.applySqueeze).
    cats.listDisplay.push(this.renderDef("Short-screen layout", "When the visible part of the view gets short (a small phone, a foldable's outer screen), hide the bars in layers so the notes and the composer keep the room: first the breadcrumb, then the bottom toolbar, draft tabs and note timestamps (the jump-to-level button moves to the title bar), then tighter spacing. The formatting toolbar always stays. Everything comes back when there is room again. Auto does this on phones and tablets only; Always keeps everything hidden on every device; Off never hides anything. On tablets, a button in the view's title bar shows or hides the bars until the height changes again. Phones have just one row of buttons, which stays; the arrow in the text box hides it.", (row) => {
      row.addDropdown((dd) => {
        dd.addOption("auto", "Auto");
        dd.addOption("always", "Always");
        dd.addOption("off", "Off");
        dd.setValue(this.plugin.settings.shortScreenLayout);
        dd.onChange(async (v) => {
          this.plugin.settings.shortScreenLayout = v as "auto" | "always" | "off";
          await set();
        });
      });
    }, ["short", "small", "screen", "height", "keyboard", "phone", "mobile", "foldable", "compact", "hide", "bars", "breadcrumb", "toolbar", "squeeze"]));

    // 0.614.0: open the side pane automatically on wide tabs.
    cats.listDisplay.push(toggle("Open the side pane on wide screens", "Open each tab's side pane by itself when the tab is wide enough to show it side by side (at least 700 pixels: a desktop window, a tablet, a foldable opened sideways), and close it again when the tab gets narrow. The pane shows whatever you last picked for that tab. If you hide it yourself, it stays hidden until the tab next goes from narrow to wide. A pane you open yourself stays open at any width.",
      () => this.plugin.settings.splitPaneAutoOpen, (v) => { this.plugin.settings.splitPaneAutoOpen = v; },
      ["side", "pane", "split", "details", "wide", "tablet", "foldable", "duo", "automatic", "open", "panel", "two"]));

    // 0.374.0: the note-preview button + the expand/collapse toggle — two
    // independent per-row affordances for reading a long note.
    // 0.581.2 (user): the "Note preview button" toggle is retired — the Preview
    // button is an entry in Note actions & menus → Item buttons (desktop and
    // mobile lists), seeded from this toggle's last value on upgrade.
    cats.listDisplay.push(toggle("Show more / less toggle", "Show the inline expand/collapse (“Show more” / “Show less”) control on note rows whose body is clamped. Turn it off if you'd rather read long notes through the preview modal than expand them in the list.",
      () => this.plugin.settings.showExpandToggle, (v) => { this.plugin.settings.showExpandToggle = v; }, ["expand", "collapse", "show more", "clamp", "toggle"]));

    // 0.267.1: per-folder obscure default, mirrored here from the folder
    // panel's right-click menu. The menu is where you reach for it while
    // working; settings is where you go to see them ALL at once, which the
    // menu cannot show — you would have to right-click every folder to learn
    // which ones are set.
    cats.privacy.push(this.renderDef("Obscure notes by default, per folder", "Choose whether a folder's notes start blurred, when the vault-wide switch above is OFF. \"Follow global\" means no opinion; \"Always\" and \"Never\" are explicit answers for this folder, and a note with its own setting overrides its folder. While the vault-wide switch is ON it covers everything regardless. VISUAL ONLY.", (st) => {
      const folders = this.plugin.discoverStashpadFolders();
      if (folders.length === 0) { st.setDesc("No Stashpad folders found yet."); return; }
      if (!this.obscurePickFolder || !folders.includes(this.obscurePickFolder)) this.obscurePickFolder = folders[0];
      let modeDrop: import("obsidian").DropdownComponent | null = null;
      const modeFor = (f: string): string => {
        const v = this.plugin.settings.obscureFolders?.[f.replace(/\/+$/, "")];
        return v === true ? "always" : v === false ? "never" : "global";
      };
      st.addDropdown((d) => {
        for (const f of folders) d.addOption(f, f.split("/").pop() || f);
        d.setValue(this.obscurePickFolder!);
        d.onChange((v) => { this.obscurePickFolder = v; modeDrop?.setValue(modeFor(v)); });
      });
      st.addDropdown((d) => {
        modeDrop = d;
        d.addOption("global", "Follow global");
        d.addOption("always", "Always obscure");
        d.addOption("never", "Never obscure");
        d.setValue(modeFor(this.obscurePickFolder!));
        d.onChange(async (v) => {
          await this.plugin.setFolderObscured(this.obscurePickFolder!,
            v === "always" ? true : v === "never" ? false : null);
        });
      });
    }, ["obscure", "blur", "hide", "folder", "default", "privacy"]));

    const subfolders: { import?: () => void; export?: () => void } = {};
    cats.importExport.push(this.renderDef("Dedicated import subfolder (optional)", "Optional. A subfolder (relative to each Stashpad folder) where dropped .stash files auto-import. Leave blank to just drop files into the Stashpad folder itself (recommended). Suggested name: _imports.", (s) =>
      s.addText((t) => {
        t.setValue(this.plugin.settings.importDropFolder).setPlaceholder("_imports (leave blank to use the folder root)");
        const read = (v: string): SubfolderTyped => parseImportSubfolder(v, this.plugin.settings.exportFolder);
        const paint = showReading(t.inputEl, s.descEl.createDiv(), (v) => readSubfolder(read(v), "the Stashpad folder itself"));
        subfolders.import = saveUsable(t.inputEl, read, paint, ({ path }) => { this.plugin.settings.importDropFolder = path; return set(); }, () => subfolders.export?.());
      }), ["import", "subfolder"]));

    cats.importExport.push(this.renderDef("Stash export subfolder", "Subfolder name (relative to each Stashpad folder) where exports land. Must differ from the import subfolder above.", (s) =>
      s.addText((t) => {
        t.setValue(this.plugin.settings.exportFolder).setPlaceholder("_exports");
        const read = (v: string): SubfolderTyped => parseExportSubfolder(v, this.plugin.settings.importDropFolder);
        const paint = showReading(t.inputEl, s.descEl.createDiv(), (v) => readSubfolder(read(v), `“${DEFAULT_SETTINGS.exportFolder}” in each Stashpad folder`));
        subfolders.export = saveUsable(t.inputEl, read, paint, ({ path }) => { this.plugin.settings.exportFolder = path || DEFAULT_SETTINGS.exportFolder; return set(); }, () => subfolders.import?.());
      }), ["export", "stash", "subfolder"]));
    cats.importExport.push(this.renderDef("Exclude subfolders by prefix", "Comma-separated name prefixes (default “_”). A subfolder whose name starts with any of these — at any depth — is NOT surfaced as a Stashpad folder or imported (it stays local). To encrypt such a folder, right-click it in Obsidian's file explorer → “🔒 Encrypt with Stashpad”.", (s) =>
      s.addText((t) => {
        t.setValue(this.plugin.settings.importExcludePrefixes ?? "_").setPlaceholder("_");
        saveOnLeave(t.inputEl, (was) => { this.plugin.settings.importExcludePrefixes = editedText(this.plugin.settings.importExcludePrefixes ?? "_", was, t.getValue(), parsePrefixes); return set(); });
        showReading(t.inputEl, s.descEl.createDiv(), readPrefixes);
      }), ["import", "exclude", "prefix", "subfolder", "underscore", "ignore"]));

    // 0.215.0: a standing warning while Obsidian's automatic link updating is
    // off. The startup toast fires once; this stays for as long as the problem
    // does, so the explanation is findable after that toast is dismissed.
    if (this.plugin.linkUpdatesDisabled()) {
      cats.maintenance.push(this.sectionDef(
        "⚠️ Automatic link updating is OFF",
        "",
        (host) => {
          host.createEl("p", { text:
            "Obsidian's “Automatically update internal links” setting is turned off for this vault. " +
            "Stashpad renames a note's file when its first line changes, and with that setting off Obsidian " +
            "will not repoint [[wikilinks]] to the renamed note — so links to your Stashpad notes break " +
            "silently as you edit them." });
          host.createEl("p", { cls: "setting-item-description", text:
            "Fix it in Obsidian's Settings → Files and links → “Automatically update internal links”. " +
            "Stashpad deliberately does not change this for you: it is a vault-wide Obsidian preference, " +
            "and you may have turned it off on purpose. This warning disappears once it is on." });
        },
        ["links", "wikilinks", "rename", "broken", "update", "automatically"],
      ));
    }

    cats.composerCopy.push(toggle("Drafts reminder on launch",
      "On by default. If you have unsent composer drafts, show a short notice on launch with a button to open the Drafts manager. Turn off to silence it. (Drafts are never auto-loaded into the composer any more — they resurfaced already-sent text; they're saved and reached via the Drafts manager, the composer's Drafts button, or the “Show composer drafts” command. The Drafts button also toggles a per-folder reminder chip.)",
      () => this.plugin.settings.draftsLaunchReminder, (v) => { this.plugin.settings.draftsLaunchReminder = v; },
      ["draft", "drafts", "reminder", "launch", "notice", "composer"]));
    cats.linkPreviews.push(toggle("Add link previews automatically",
      "When a note containing a link is saved, fetch that link's title and description and add a preview to the note — without you running a command. Off by default: it turns typing a URL into a network request and a write to the note. Previews are still never overwritten, so anything you have edited by hand is safe. If the list feels jumpy while notes are being written, turn this off.",
      () => this.plugin.settings.linkPreviewAuto, (v) => { this.plugin.settings.linkPreviewAuto = v; },
      ["link", "preview", "auto", "automatic", "unfurl", "url"]));
    cats.linkPreviews.push(toggle("Start link previews folded",
      "Show preview callouts collapsed to just their title. Off by default — folding hides the description, which is the part worth keeping. Turn it on if notes with several links feel dominated by previews.",
      () => this.plugin.settings.linkPreviewCollapsed, (v) => { this.plugin.settings.linkPreviewCollapsed = v; },
      ["link", "preview", "collapsed", "folded", "callout"]));
    cats.linkPreviews.push(this.renderDef("Link preview callout style",
      'Which Obsidian callout type link previews use — "info", "quote", "abstract", "note" and so on. Cosmetic: it decides the icon and colour. Previews are always collapsed by default so a note with several links is not mostly preview.',
      (s) => s.addText((t) => {
        // 0.494.0: suggest Obsidian's built-in callout types.
        new StringSuggest(this.app, t.inputEl, () => CALLOUT_TYPES);
        t.setPlaceholder("info")
          .setValue(this.plugin.settings.linkPreviewCallout);
        saveOnLeave(t.inputEl, () => { this.plugin.settings.linkPreviewCallout = parseCallout(t.getValue()); return set(); });
        showReading(t.inputEl, s.descEl.createDiv(), (v) => readCallout(v, CALLOUT_TYPES));
      }), ["link", "preview", "callout", "unfurl", "url"]));
    cats.linkPreviews.push(this.renderDef("Pause between link fetches (ms)",
      "How long to wait between fetching one link preview and the next. Backfilling an archive is thousands of requests, and hammering a site is both rude and a good way to get rate-limited. 300ms is a reasonable default; raise it if a host starts refusing.",
      (s) => s.addText((t) => {
        t.setPlaceholder("300")
          .setValue(String(this.plugin.settings.linkPreviewDelayMs));
        saveOnLeave(t.inputEl, () => { this.plugin.settings.linkPreviewDelayMs = parsePause(t.getValue()); return set(); });
        showReading(t.inputEl, s.descEl.createDiv(), readPause);
      }), ["link", "preview", "delay", "rate", "throttle"]));

    cats.maintenance.push(this.renderDef("Rebootstrap existing Stashpad folders", "Walk every folder that has a home note: ensure infrastructure (_imports, _exports, drafts file), backfill the redundant parentLink + children frontmatter fields, rename any note whose filename slug no longer matches its body's first line, AND migrate legacy attachment filenames to the new name-first format (`photo-<id>.png`). Safe to run anytime; skip-if-equal means already-synced notes are no-op writes.", (s) =>
      s.addButton((b) =>
        b.setButtonText("Rebootstrap now").onClick(async () => {
          // 0.118.4: progress bar + persistent success live in the shared
          // runRebootstrapWithUI (so the command and this button match).
          b.setDisabled(true).setButtonText("Working…");
          try {
            await this.plugin.runRebootstrapWithUI();
          } catch { /* the helper already showed an error notice */ }
          finally {
            b.setDisabled(false).setButtonText("Rebootstrap now");
          }
        })), ["rebootstrap", "rebuild", "repair", "backfill", "slug"]));

    cats.maintenance.push(this.renderDef("Write recovery navigation links", "Maintain the redundant parentLink/children frontmatter so you can walk the hierarchy from raw Markdown if the index ever breaks. On a slow / network drive this is a big per-move cost (several round-trips each); turn it off there for snappier moves — Rebootstrap rebuilds the fields on demand, and your notes' canonical structure (id/parent) is unaffected either way.", (s) =>
      s.addToggle((t) => t.setValue(this.plugin.settings.writeRecoveryLinks).onChange(async (v) => {
        this.plugin.settings.writeRecoveryLinks = v; await set();
      })), ["recovery", "parentlink", "children", "frontmatter"]));

    // 0.469.0: schedule the "Close duplicate & orphaned Stashpad tabs" tidy so
    // it runs on its own. The desc shows the last-run time (computed at render).
    const tidyLast = this.plugin.settings.tidyTabsLastRun;
    const tidyLastTxt = tidyLast ? ` Last run: ${new Date(tidyLast).toLocaleString()}.` : " Not run yet.";
    cats.maintenance.push(this.renderDef("Auto-tidy Stashpad tabs",
      "Automatically run “Close duplicate & orphaned Stashpad tabs” on a schedule — collapsing duplicate tabs on the same note and pruning tabs whose note no longer exists (the same command available in the palette). Off by default. A run that comes due while Obsidian is closed fires once on the next launch; a run that already happened within the interval waits out the rest. Runs quietly — a brief notice only when it actually closes something." + tidyLastTxt,
      (s) => s.addDropdown((d) => d
        .addOption("off", "Off")
        .addOption("hourly", "Hourly")
        .addOption("daily", "Daily")
        .addOption("weekly", "Weekly")
        .setValue(this.plugin.settings.tidyTabsSchedule)
        .onChange(async (v) => {
          this.plugin.settings.tidyTabsSchedule = v as StashpadSettings["tidyTabsSchedule"];
          await set();
          // Re-evaluate right away: turning it ON with no prior run (or an
          // overdue one) tidies now and seeds the cadence from this moment.
          void this.plugin.maybeRunScheduledTidy();
        })),
      ["tidy", "duplicate", "tabs", "orphan", "schedule", "auto", "cleanup", "hourly", "daily", "weekly", "ghost"]));

    cats.maintenance.push(this.maintenanceWindowSection());

    // 0.487.0: the key-folder registry's escape hatch, in Maintenance rather than
    // Encryption because it's a repair action, not a key-management one — and
    // because someone hunting "Stashpad can't find my folder password" is looking
    // for a fix, not for the encryption setup flow.
    cats.maintenance.push(this.renderDef(
      "Search the whole vault for folder passwords",
      "Stashpad remembers which folders hold an encryption key, so starting up only has to check those — instead of listing every folder in your vault, which is what made large network drives crawl. Run this if a folder that should be encrypted says its key can't be found: it happens when a key arrives somewhere Stashpad wasn't watching, like a restored backup or a synced folder copied in from outside. It checks every folder, so on a network drive expect it to take a while.",
      (s) => s.addButton((b) => b.setButtonText("Search now").onClick(async () => {
        b.setDisabled(true).setButtonText("Searching…");
        try {
          const n = await this.plugin.encryption.forceFullKeyScan();
          new Notice(n === 0
            ? "[Stashpad] Full scan complete — no folder encryption keys found in this vault."
            : `[Stashpad] Full scan complete — found ${n} folder encryption key${n === 1 ? "" : "s"}.`);
        } finally {
          b.setDisabled(false).setButtonText("Search now");
        }
      })),
      ["encryption", "key", "stashkey", "folder password", "scan", "search", "missing", "repair", "not found", "recover"],
    ));

    cats.maintenance.push(this.settingsBackupSection());

    // Date display block — dropdown leads (it now drives EVERY timestamp surface:
    // notes list, Tasks, detail panel), then the Templates-format toggle, the
    // timezone, and a live sample. 0.121.7: reordered + copy updated.
    {
      let sampleEl: HTMLElement | null = null;
      const refreshSample = () => {
        if (!sampleEl) return;
        sampleEl.setText(`Sample: ${formatDateTime(Date.now(), this.plugin.settings)}`);
      };
      cats.datesTime.push(this.renderDef("Date display format", "How created / edited timestamps and due dates are shown — in the notes list, the Tasks panel, and the detail panel. Overridden by the Templates-plugin formats when the option below is on.", (s) => {
        s.addDropdown((d) => {
          d.addOption("locale", "Locale, short (Mar 5, 9:00 AM)");
          d.addOption("long", "Locale, long (Thursday, March 5…)");
          d.addOption("iso", "ISO (2026-03-05 09:00)");
          d.addOption("us", "US (3/5/2026, 9:00 AM)");
          d.addOption("eu", "EU (5/3/2026, 09:00)");
          d.setValue(this.plugin.settings.dateDisplayFormat ?? "locale");
          d.onChange(async (v) => { this.plugin.settings.dateDisplayFormat = v as StashpadSettings["dateDisplayFormat"]; await set(); refreshSample(); });
        });
      }, ["date", "format", "display"]));
      cats.datesTime.push(this.renderDef("Use Templates plugin date/time formats", "Use the date/time formats configured in the core Templates plugin instead of the Date display format above. Off = the Date display format above is used everywhere.", (s) => {
        s.addToggle((t) => t.setValue(this.plugin.settings.useTemplatesFormat).onChange(async (v) => {
          this.plugin.settings.useTemplatesFormat = v; await set(); refreshSample();
        }));
        const fmt = getTemplatesFormats(this.app);
        s.descEl.createDiv({ cls: "stashpad-settings-note" }).setText(fmt
          ? `Templates plugin: date = "${fmt.dateFormat}", time = "${fmt.timeFormat}"`
          : "Templates plugin not enabled.");
      }, ["templates", "date", "time", "format"]));
      cats.datesTime.push(this.renderDef("Display timezone", "IANA timezone name (e.g. America/New_York, Europe/London, Asia/Kolkata). Leave blank to use your system timezone.", (s) => {
        s.addText((t) => {
          // 0.494.0: suggest the IANA zone names the runtime knows.
          new StringSuggest(this.app, t.inputEl, timezoneNames, { browseLimit: 1000 });
          t.setPlaceholder("(system timezone)");
          t.setValue(this.plugin.settings.dateDisplayTimezone ?? "");
          t.onChange(async (v) => { this.plugin.settings.dateDisplayTimezone = (v || "").trim(); await set(); refreshSample(); });
          showReading(t.inputEl, s.descEl.createDiv(), (v) => readTimezone(v, (dateDisplayTimezone) => formatDateTime(Date.now(), { ...this.plugin.settings, dateDisplayTimezone })));
        });
      }, ["timezone", "tz", "date", "iana"]));
      cats.datesTime.push(this.renderDef("Quick due-date adjustments", "Comma-separated relative amounts shown as quick − / + buttons in the due-date and snooze pickers (e.g. 5m, 15m, 1h, 1d, 1w). Units: m=minutes, h=hours, d=days, w=weeks. Each button has its own − and + half; minute and hour steps snap to clean times (9:03 + 15m → 9:15). Leave blank to hide the row.", (s) => {
        s.addText((t) => {
          t.setPlaceholder("5m, 15m, 1h, 1d, 1w");
          t.setValue((this.plugin.settings.dueQuickAdjusts ?? []).join(", "));
          // Keeps only well-formed tokens, lowercase and without spaces. What's
          // left out shows in the line below the field.
          saveListOnLeave(t.inputEl, { parse: parseAdjusts, show: withCommas, now: () => this.plugin.settings.dueQuickAdjusts ?? [], save: (v) => { this.plugin.settings.dueQuickAdjusts = v; return set(); } });
          showReading(t.inputEl, s.descEl.createDiv(), readAdjusts);
        });
      }, ["quick", "adjust", "snooze", "due", "preset", "increment", "decrement"]));
      cats.datesTime.push(this.renderDef("Due-date time presets", "Comma-separated times of day shown as one-click buttons in the due-date picker (e.g. 9am, 12pm, 3pm, 5:30pm or 17:00). Leave blank to hide the row.", (s) => {
        s.addText((t) => {
          t.setPlaceholder("9am, 12pm, 3pm, 5pm");
          const show = (times: readonly string[]): string => withCommas(times.map(formatTimeChip));
          t.setValue(show(this.plugin.settings.dueTimePresets ?? []));
          // Only real times, stored as "HH:mm".
          saveListOnLeave(t.inputEl, { parse: parseTimes, show, now: () => this.plugin.settings.dueTimePresets ?? [], save: (v) => { this.plugin.settings.dueTimePresets = v; return set(); } });
          showReading(t.inputEl, s.descEl.createDiv(), readTimes);
        });
      }, ["time", "preset", "due", "quick", "chip", "morning", "afternoon"]));
      cats.datesTime.push(this.renderDef("Reminder time for date-only tasks", "When a task's due date has no time (just a day), its reminder fires at this time on that day.", (s) => {
        s.addText((t) => {
          t.inputEl.type = "time";
          t.setValue(this.plugin.settings.dateOnlyDueReminderTime || "07:00");
          t.onChange(async (v) => {
            // Native time inputs give "HH:mm"; ignore a half-typed/blank value.
            if (!/^\d{2}:\d{2}$/.test(v)) return;
            this.plugin.settings.dateOnlyDueReminderTime = v;
            await set();
          });
        });
      }, ["reminder", "notify", "due", "date", "time", "morning", "all-day", "date-only"]));
      cats.datesTime.push(this.renderDef("Task tag chips", "Comma-separated tags shown as one-tap chips in the due-date / assign picker, so you can label a task (e.g. events, saga, outage) without typing. Plain names, no # needed.", (s) => {
        s.addText((t) => {
          // 0.494.0: suggest vault tags (no #) for the item under the caret.
          new StringSuggest(this.app, t.inputEl, () => vaultTagEntries(this.app), { list: /,/ });
          t.setPlaceholder("events, saga, outage");
          t.setValue((this.plugin.settings.taskTagChips ?? []).join(", "));
          saveListOnLeave(t.inputEl, { parse: parseTagList, show: withCommas, now: () => this.plugin.settings.taskTagChips ?? [], save: (v) => { this.plugin.settings.taskTagChips = v; return set(); } });
          showReading(t.inputEl, s.descEl.createDiv(), readTagList);
        });
      }, ["tag", "tags", "chip", "task", "due", "assign", "event", "saga"]));
      cats.datesTime.push(this.renderDef("Task tag suggestions", "Extra tags offered in the type-to-add autocomplete in the due-date / assign picker (the chips above are always suggested too). You can still type any tag not listed here.", (s) => {
        s.addText((t) => {
          new StringSuggest(this.app, t.inputEl, () => vaultTagEntries(this.app), { list: /,/ });
          t.setPlaceholder("incident, review, blocked");
          t.setValue((this.plugin.settings.taskTagSuggestions ?? []).join(", "));
          saveListOnLeave(t.inputEl, { parse: parseTagList, show: withCommas, now: () => this.plugin.settings.taskTagSuggestions ?? [], save: (v) => { this.plugin.settings.taskTagSuggestions = v; return set(); } });
          showReading(t.inputEl, s.descEl.createDiv(), readTagList);
        });
      }, ["tag", "tags", "suggest", "autocomplete", "task", "due", "assign"]));
      // 0.580.0: date-time prefix on file names.
      const sepLabel: Record<DatePrefixSep, string> = { "-": "Dash", ".": "Dot", "_": "Underscore", "": "None" };
      const fileNameSample = (): string =>
        `${formatDatePrefix(Date.now(), this.plugin.settings.fileDatePrefixSep ?? "-")}-Grocery-List-k7m3pq.md`;
      cats.datesTime.push(this.renderDef("Put the date in front of file names", "New notes and attachments get the date and time they were made at the start of their file name, so a regular file explorer (Finder, File Explorer) sorts them by when they were made. Year, month, day order, so sorting by name is sorting by date. Existing files keep their names until you run \"Add dates to existing file names\" below.", (s) => {
        s.addToggle((t) => t.setValue(this.plugin.settings.fileDatePrefix).onChange(async (v) => {
          this.plugin.settings.fileDatePrefix = v; await set();
        }));
      }, ["file", "name", "filename", "date", "time", "prefix", "timestamp", "sort", "finder", "explorer"]));
      cats.datesTime.push(this.renderDef("Date separator in file names", "What goes between the year, month and day. The time always follows as HHmm (24-hour).", (s) => {
        const note = s.descEl.createDiv({ cls: "stashpad-settings-note" });
        const refresh = () => note.setText(`Example: ${fileNameSample()}`);
        s.addDropdown((d) => {
          for (const sep of DATE_PREFIX_SEPS) d.addOption(sep || "none", `${sepLabel[sep]} (${formatDatePrefix(Date.now(), sep)})`);
          d.setValue(this.plugin.settings.fileDatePrefixSep || "none");
          d.onChange(async (v) => {
            this.plugin.settings.fileDatePrefixSep = (v === "none" ? "" : v) as DatePrefixSep;
            await set(); refresh();
          });
        });
        refresh();
      }, ["file", "name", "date", "separator", "dash", "dot", "underscore", "prefix"]));
      cats.datesTime.push(this.renderDef("Add dates to existing file names", "Looks at every note and attachment in every Stashpad folder first and shows you what would change. Nothing is renamed until you confirm, and then the files are renamed one at a time with a short pause between each. Also fixes dates written with a different separator. Needs Obsidian's \"Automatically update internal links\" setting on, so links follow the renamed files.", (s) => {
        s.addButton((b) => b.setButtonText("Add dates…").onClick(() => { void this.plugin.runDatePrefixRename("add"); }));
        s.addButton((b) => b.setButtonText("Remove dates…").onClick(() => { void this.plugin.runDatePrefixRename("remove"); }));
      }, ["file", "name", "date", "rename", "existing", "bulk", "prefix", "remove", "undo"]));
      cats.datesTime.push(toggle("Rebootstrap adds dates to file names", "When on, Rebootstrap also adds dates to existing file names (without asking first). Off by default; you can always run \"Add dates to existing file names\" on its own.",
        () => this.plugin.settings.fileDatePrefixInRebootstrap, (v) => { this.plugin.settings.fileDatePrefixInRebootstrap = v; }, ["rebootstrap", "file", "name", "date", "prefix"]));
      cats.datesTime.push({
        name: "Date sample", searchable: false,
        render: (s: Setting) => {
          // 0.121.5: mark the host as a settings-section so the sample picks up
          // the standard 14px inset (otherwise it sits flush against the edge).
          const host = s.settingEl; host.empty(); host.removeClass("setting-item"); host.addClass("stashpad-settings-section");
          sampleEl = host.createDiv({ cls: "setting-item-description stashpad-settings-note stashpad-date-sample" });
          refreshSample();
        },
      });
    }

    cats.movingNotes.push(toggle("Navigate into parent after moving a note IN", "When you move a note onto another note via the in-list move picker (drag-onto-sibling), automatically drill into the new parent so you can see the moved note in its new home. Off = stay focused where you were.",
      () => this.plugin.settings.autoNavOnMoveIn, (v) => { this.plugin.settings.autoNavOnMoveIn = v; }, ["navigate", "move", "in"]));
    cats.privacy.push(toggle("Re-hide obscured notes when you leave", "An obscured note goes back to blurred when you navigate away, switch folders, or reload — revealing it is momentary, like Signal. Off keeps it revealed until you re-hide it or restart. On by default. Note: obscuring is VISUAL ONLY; see the description on the obscure command.",
      () => this.plugin.settings.obscureReHides, (v) => { this.plugin.settings.obscureReHides = v; }, ["obscure", "blur", "hide", "spoiler", "privacy", "rehide"]));
    cats.privacy.push(this.renderDef("Blur revealed notes again after", "A note you tap to reveal blurs itself again once you've stopped using it for this long. Scrolling, tapping or typing in it restarts the countdown, and it waits while your mouse rests on the note or you're editing it. 15 seconds by default. \"Never\" keeps it revealed until you leave (see the setting above).", (st) => {
      st.addDropdown((d) => {
        for (const s of REBLUR_SECONDS_CHOICES) d.addOption(String(s), reblurChoiceLabel(s));
        const cur = reblurDelayMs(this.plugin.settings.obscureReblurSeconds) / 1000;
        // A hand-edited value that isn't one of the choices still shows, rather
        // than the dropdown silently displaying the first option.
        if (!(REBLUR_SECONDS_CHOICES as readonly number[]).includes(cur)) d.addOption(String(cur), reblurChoiceLabel(cur));
        d.setValue(String(cur));
        d.onChange(async (v) => {
          this.plugin.settings.obscureReblurSeconds = Number(v);
          await this.plugin.saveSettings();
          this.plugin.retimeObscureReblurAllViews();
        });
      });
    }, ["obscure", "blur", "hide", "timer", "timeout", "seconds", "auto", "privacy", "rehide", "reblur"]));
    cats.privacy.push(toggle("Obscure every note, everywhere", "Blur every note in every Stashpad \u2014 for handing someone your screen, or working somewhere overlooked. This OVERRIDES everything else while it is on: a folder set to Never and a note set not to obscure are both covered. Nothing is rewritten, so they come back exactly as they were when you turn it off. Tapping a note still reveals it one at a time. VISUAL ONLY: the text is unchanged in the file and still turns up in search.",
      () => this.plugin.getObscureAll(), (v) => { void this.plugin.setObscureAll(v); }, ["obscure", "blur", "hide", "all", "global", "privacy", "panic"]));
    cats.attachmentsMedia.push(toggle("Put the file name in front of an attachment", "When you attach a file, the note reads \"report.pdf\" followed by the file itself, separated by a space. Without it the note is a link and nothing else, so it shows up blank in the list and is hard to search for. On by default.",
      () => this.plugin.settings.attachmentNamePrefix, (v) => { this.plugin.settings.attachmentNamePrefix = v; }, ["attachment", "file", "name", "prefix", "title"]));
    cats.attachmentsMedia.push(toggle("Embed attached files", "Attach files as an embed, so images and PDFs preview in the note. Turn this off to insert a plain link instead, which keeps a note with several files readable as a list. On by default. Either way the file is in the rail.",
      () => this.plugin.settings.attachmentsEmbedded, (v) => { this.plugin.settings.attachmentsEmbedded = v; }, ["attachment", "embed", "link", "preview", "file"]));
    cats.attachmentsMedia.push(toggle("Code blocks, tables & callouts in the rail", "Surface each code block, table and callout in a note as its own chip in the rail — like an attachment. Tap a chip to pop the block out in a preview with a one-click Copy. On by default.",
      () => this.plugin.settings.bodySliceRail, (v) => { this.plugin.settings.bodySliceRail = v; this.plugin.refreshAllStashpadViews(); }, ["rail", "code", "table", "callout", "slice", "block", "copy", "attachment"]));
    cats.attachmentsMedia.push(toggle("Wrap long lines in the block preview", "When you pop out a code block, table or callout from the rail, wrap long lines to the window instead of scrolling sideways. On by default. You can also flip it from the preview itself, and the choice sticks.",
      () => this.plugin.settings.bodySlicePreviewWrap, (v) => { this.plugin.settings.bodySlicePreviewWrap = v; }, ["rail", "code", "preview", "wrap", "line", "scroll", "slice", "block"]));

    cats.listDisplay.push(toggle("Show outgoing links in the rail", "List the notes this note links to, in a row under its files. Off by default: it earns its place on a hub note and is noise on everything else. Files are unaffected \u2014 they are always in the rail.",
      () => this.plugin.settings.railShowOutgoing, (v) => { this.plugin.settings.railShowOutgoing = v; this.plugin.refreshAllStashpadViews(); }, ["rail", "links", "outgoing", "backlinks"]));
    cats.listDisplay.push(toggle("Show backlinks in the rail", "List the notes that link TO this one, in a row under its files. Off by default. Kept separate from outgoing links because \"what does this point at\" and \"who refers to this\" are different questions.",
      () => this.plugin.settings.railShowBacklinks, (v) => { this.plugin.settings.railShowBacklinks = v; this.plugin.refreshAllStashpadViews(); }, ["rail", "backlinks", "incoming", "links"]));
    cats.listDisplay.push(toggle("Show reply count", "On a note that others reply to (via a reply link), show a “↩ N replies” chip. Tap it to list those replies and jump to one — Telegram-style, but you can actually reach them. On by default.",
      () => this.plugin.settings.showReplyCount, (v) => { this.plugin.settings.showReplyCount = v; this.plugin.refreshAllStashpadViews(); }, ["reply", "replies", "count", "backlink", "thread"]));
    cats.listDisplay.push(toggle("Keep note history", "Capture a version of a note’s BODY each time you edit it, in “<folder>/.stashpad/history/<id>.jsonl”, so you can see what it said before, diff, and restore (command: “View note history”). Includes a “by <person>” filter so collaborators can see the versions each of them saved. Up to 40 versions per note, fewer for very long notes. On by default. For keystroke-level history, the Edit History community plugin goes deeper; canvases and bases are NOT captured here.",
      () => this.plugin.settings.enableNoteHistory, (v) => { this.plugin.settings.enableNoteHistory = v; }, ["history", "version", "revision", "restore", "undo", "timeline", "edit history", "Edit History AntonioTejada"]));
    cats.listDisplay.push(toggle("Keep the history of ordinary notes too", "Also keep earlier versions of notes outside your Stashpads, when you edit them in Obsidian. See them with “View note history” in the note's right-click menu. They're stored in a hidden folder of this vault (“.stashpad/history”), and it needs “Keep note history” on. Changes made by other apps or by sync aren't kept. Obsidian Sync skips hidden folders, so with it each device keeps its own versions. On by default.",
      () => this.plugin.settings.vaultNoteHistory, (v) => { this.plugin.settings.vaultNoteHistory = v; }, ["history", "version", "ordinary", "normal", "vault", "restore", "any note"]));
    cats.listDisplay.push(this.renderDef("Folders without history", "Comma-separated folder paths. Ordinary notes in these folders, and in the folders inside them, get no new versions. Versions already kept stay. Leave empty to keep the history of every ordinary note.",
      (st) => st.addText((t) => {
        const s0 = this.plugin.settings, all = (): string[] => this.app.vault.getAllFolders().map((f) => f.path);
        t.setValue((s0.vaultHistoryLeftOut ?? []).join(", ")).setPlaceholder("Journal, Private/Health");
        showReading(t.inputEl, st.descEl.createDiv(), (v) => readFolders(v, all(), "no folder is left out", "Not a folder in this vault"));
        new StringSuggest(this.app, t.inputEl, all, { list: /,/, onPick: () => commit() });
        const commit = saveListOnLeave(t.inputEl, { ...folderList, now: () => s0.vaultHistoryLeftOut ?? [], save: (v) => { s0.vaultHistoryLeftOut = v; return this.plugin.saveSettings(); } });
      }), ["history", "version", "folder", "exclude", "leave out", "ordinary"]));
    cats.listDisplay.push(toggle("Similar-note hints in the composer", "As you type a note, show existing notes with a similar title so you can spot a duplicate before creating one — Discourse-style. Desktop searches live; on mobile it is off until you tap the ⌕ toggle in the composer (so the keyboard isn't crowded). On by default. Click a hint to open that note.",
      () => this.plugin.settings.duplicateHints, (v) => { this.plugin.settings.duplicateHints = v; this.plugin.refreshAllStashpadViews(); }, ["duplicate", "similar", "hint", "composer", "search", "discourse"]));
    cats.listDisplay.push(toggle("Select text in notes (desktop)", "Let you select and copy text inside a note in the list. On by default. With it on, you drag a note to reorder by its grip handle (a draggable row can't have selectable text); turn it off to drag a note from anywhere on the row again, with no text selection. Desktop only — mobile is always tap-first.",
      () => this.plugin.settings.selectableNoteText, (v) => { this.plugin.settings.selectableNoteText = v; this.plugin.refreshAllStashpadViews(); }, ["select", "text", "copy", "drag", "grip", "reorder"]));
    cats.listDisplay.push(toggle("Alt-drag selects text (desktop)", "When a note row is whole-row draggable (i.e. 'Select text in notes' is off), hold Alt/Option while dragging over a note to select its text instead of reordering it. Only affects Alt-held drags, so normal drag-to-reorder is unchanged. On by default.",
      () => this.plugin.settings.altDragSelectsText, (v) => { this.plugin.settings.altDragSelectsText = v; }, ["alt", "option", "drag", "select", "text", "reorder"]));

    cats.listDisplay.push(this.renderDef("Note text size", "Scale the text of your notes in the list, bigger or smaller, without changing the rest of Obsidian's UI font size. Only the note text scales — toolbars, filters and the composer keep their size. 100% is the default.", (st) => {
      st.addSlider((sl) => sl
        .setLimits(70, 160, 5)
        .setValue(Math.max(70, Math.min(160, this.plugin.settings.noteFontScalePct ?? 100)))
        .setDynamicTooltip()
        .onChange(async (v) => {
          this.plugin.settings.noteFontScalePct = v;
          this.plugin.applyNoteFontScale();          // live, no full re-render
          await this.plugin.saveSettings();
        }));
      st.addExtraButton((b) => b.setIcon("rotate-ccw").setTooltip("Reset to 100%").onClick(async () => {
        this.plugin.settings.noteFontScalePct = 100;
        this.plugin.applyNoteFontScale();
        await this.plugin.saveSettings();
        this.refresh();                              // reflect 100% on the slider
      }));
    }, ["font", "size", "text", "scale", "bigger", "smaller", "zoom", "accessibility", "readability", "large text"]));

    cats.privacy.push(this.renderDef("How covered notes look", "\"Blur\" keeps the shape of the text. \"Solid bar\" paints over it — faster on a phone, because a blur has to be computed for every glyph every time the text is drawn, and it hides more, since a blur still leaks word shapes and lengths. Either way the text is untouched in the file.", (st) => {
      st.addDropdown((d) => {
        d.addOption("blur", "Blur");
        d.addOption("solid", "Solid bar (faster)");
        d.setValue(this.plugin.settings.obscureStyle === "solid" ? "solid" : "blur");
        d.onChange(async (v) => {
          this.plugin.settings.obscureStyle = v === "solid" ? "solid" : "blur";
          await this.plugin.saveSettings();
          this.plugin.reHideAndRefreshAllViews();
        });
      });
    }, ["obscure", "blur", "solid", "redact", "style", "performance"]));

    cats.privacy.push(this.renderDef("Where the global cover applies", "\"This device only\" keeps the switch on the screen you flipped it on \u2014 covering your phone leaves a desktop nobody is standing near untouched, and uncovering there later cannot uncover your phone. \"All devices\" syncs it with the rest of your settings, for when you want everything covered everywhere at once.", (st) => {
      st.addDropdown((d) => {
        d.addOption("device", "This device only");
        d.addOption("synced", "All devices (syncs)");
        d.setValue(this.plugin.settings.obscureAllScope === "synced" ? "synced" : "device");
        d.onChange(async (v) => {
          // Carry the CURRENT state across the change, so switching scope can
          // never uncover something that was covered a moment ago.
          const wasOn = this.plugin.getObscureAll();
          this.plugin.settings.obscureAllScope = v === "synced" ? "synced" : "device";
          await this.plugin.saveSettings();
          await this.plugin.setObscureAll(wasOn);
        });
      });
    }, ["obscure", "blur", "sync", "device", "local", "scope", "privacy"]));
    // 0.279.17: scheduled obscuring — a folder set to obscure-by-default only
    // covers during set hours; outside them (e.g. at home / off-hours) it's clear.
    cats.privacy.push(this.sectionDef("Only blur folders during set hours", "", (host) => {
      const applied = (): void => { void this.plugin.saveSettings().then(() => this.plugin.reHideAndRefreshAllViews()); };
      // 0.319.4 (user): the toggle leads; the explanation follows it.
      new Setting(host)
        .setName("Blur only during set hours")
        .addToggle((t) => t.setValue(this.plugin.settings.obscureScheduleEnabled).onChange((v) => { this.plugin.settings.obscureScheduleEnabled = v; applied(); }));
      host.createEl("p", { cls: "setting-item-description", text: "When on, a folder you've set to obscure by default only blurs DURING the daily window below — outside it (say, evenings at home) that folder stays clear. The schedule only adds a \"when\" to folders already set to obscure; it never blurs a folder that isn't, and it doesn't touch a note you've obscured by hand or the global \"obscure everything\" switch." });
      host.createEl("p", { cls: "setting-item-description", text: "Times are your device's LOCAL time (24-hour). An end earlier than the start means an overnight window (e.g. 22 to 6). Because the window is local, it re-evaluates when your timezone changes as you travel." });
      const hourDropdown = (setting: Setting, get: () => number, put: (n: number) => void): void => {
        setting.addDropdown((d) => {
          for (let h = 0; h < 24; h++) d.addOption(String(h), `${String(h).padStart(2, "0")}:00`);
          d.setValue(String(Math.max(0, Math.min(23, get()))));
          d.onChange((v) => { put(parseInt(v, 10) || 0); applied(); });
        });
      };
      hourDropdown(new Setting(host).setName("Start blurring at"), () => this.plugin.settings.obscureScheduleStart, (n) => { this.plugin.settings.obscureScheduleStart = n; });
      hourDropdown(new Setting(host).setName("Stop blurring at"), () => this.plugin.settings.obscureScheduleEnd, (n) => { this.plugin.settings.obscureScheduleEnd = n; });
      // Home timezone: the hours are read in this zone. Empty = follow the device.
      // "Use current" locks in the device's zone so the window stays in home time
      // as you travel; "Follow device" clears it back to local.
      const deviceTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } })();
      // Set the home zone AND remember the value being replaced, so an accidental
      // change is one click to undo via the chips below.
      const setTz = (tz: string): void => {
        const prev = this.plugin.settings.obscureScheduleTimezone;
        const hist = this.plugin.settings.obscureScheduleTimezoneHistory ?? [];
        const next = [prev, tz, ...hist].filter((z) => !!z);
        this.plugin.settings.obscureScheduleTimezoneHistory = [...new Set(next)].slice(0, 6);
        this.plugin.settings.obscureScheduleTimezone = tz;
        applied();
        this.refresh();
      };
      const tzSetting = new Setting(host)
        .setName("Home timezone")
        .setDesc(this.plugin.settings.obscureScheduleTimezone
          ? `Hours are read in ${this.plugin.settings.obscureScheduleTimezone}.`
          : `Following this device (${deviceTz || "local"}). Lock it in so the window stays in home time when you travel.`);
      tzSetting.addButton((b) => b.setButtonText("Use current").onClick(() => setTz(deviceTz)));
      if (this.plugin.settings.obscureScheduleTimezone) {
        tzSetting.addButton((b) => b.setButtonText("Follow device").onClick(() => {
          this.plugin.settings.obscureScheduleTimezone = "";
          applied();
          this.refresh();
        }));
      }
      // Chips: recently-used zones (and ones the device has been in), so hitting
      // "Use current" by accident is undone by clicking the previous zone. The
      // active zone is marked and not clickable.
      const active = this.plugin.settings.obscureScheduleTimezone;
      const chips = (this.plugin.settings.obscureScheduleTimezoneHistory ?? []).filter((z) => !!z);
      if (chips.length) {
        const row = host.createDiv({ cls: "stashpad-tz-chips" });
        row.createSpan({ cls: "setting-item-description", text: "Recent: " });
        for (const z of chips) {
          const chip = row.createEl("button", { cls: "stashpad-tz-chip" + (z === active ? " is-active" : ""), text: z });
          if (z === active) { chip.disabled = true; chip.title = "Current home zone"; }
          else chip.onclick = () => setTz(z);
        }
      }
      // 0.300.0: per-weekday switches. A day toggled off means the schedule does
      // not engage that day (e.g. weekends). Only meaningful while the schedule is
      // on, so dim + disable the row when it's off, mirroring the times above.
      const scheduleOn = this.plugin.settings.obscureScheduleEnabled;
      host.createEl("p", { cls: "setting-item-description", text: "Days the schedule is active — turn off days you don't want auto-blur, e.g. weekends. (Read in your home timezone.)" });
      const dayRow = host.createDiv({ cls: "stashpad-weekday-chips" + (scheduleOn ? "" : " is-disabled") });
      const DAY_LABELS = ["S", "M", "T", "W", "T", "F", "S"];
      const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
      for (let i = 0; i < 7; i++) {
        // Default-true when the stored array is missing/short.
        const chip = dayRow.createEl("button", { cls: "stashpad-weekday-chip", text: DAY_LABELS[i] });
        // 0.302.0: toggle the chip IN PLACE on click instead of leaning on a
        // settings re-render (which didn't repaint the chip, so clicks looked
        // dead). Mirrors the composer dup-toggle's setState() pattern: read the
        // live setting, restyle the button. `on` is derived each call so the
        // chip is robust to a missing/short stored array and stays correct
        // across a settings reopen (reads obscureScheduleWeekdays[i]).
        const setState = (): void => {
          const arr = this.plugin.settings.obscureScheduleWeekdays;
          const on = !Array.isArray(arr) || arr[i] !== false;
          chip.toggleClass("is-on", on);
          chip.title = `${DAY_NAMES[i]}: auto-blur ${on ? "ON" : "OFF"}`;
          chip.setAttr("aria-label", chip.title);
          chip.setAttr("aria-pressed", String(on));
        };
        setState();
        if (!scheduleOn) chip.disabled = true;
        else chip.onclick = (): void => {
          // Normalise to a full length-7 boolean array before mutating, so a
          // legacy short/missing array can't drop days when we write it back.
          const cur = this.plugin.settings.obscureScheduleWeekdays;
          const next = Array.from({ length: 7 }, (_, k) => (!Array.isArray(cur) || cur[k] !== false));
          next[i] = !next[i];
          this.plugin.settings.obscureScheduleWeekdays = next;
          applied();
          setState();
        };
      }
      // 0.302.0: the schedule only gates folders set to "obscure by default"
      // (obscureFolders[f] === true) — see the section intro. If NO folder is
      // set that way, the whole schedule is inert, so say so plainly. Reliable
      // to detect from settings: it's exactly the map the schedule keys off.
      const anyFolderBlurred = Object.values(this.plugin.settings.obscureFolders ?? {}).some((v) => v === true);
      if (!anyFolderBlurred) {
        host.createEl("p", { cls: "setting-item-description stashpad-schedule-noblur-note",
          text: "No folder is set to blur yet — this schedule has no effect until you turn on “obscure by default” for a folder (see “Obscure notes by default, per folder” above)." });
      }
    }, ["obscure", "blur", "schedule", "hours", "time", "timezone", "privacy", "home", "work", "weekday", "weekend", "day", "saturday", "sunday"]));
    // 0.279.14: be explicit about the gaps, since obscure is glance-protection and
    // reads as more than it is otherwise.
    cats.privacy.push(this.sectionDef("What obscuring does NOT cover", "", (host) => {
      host.createEl("p", { cls: "setting-item-description", text: "Obscuring is glance-protection only — visual, on this screen. It does not encrypt anything (for that, use a lockable or secure folder), and the text stays readable in the file, in search, in the editor, and to other plugins." });
      host.createEl("p", { cls: "setting-item-description", text: "A few things stay readable on purpose or by limitation: the tab title (it can lead with the focused note's title — Obsidian's tab bar can't be blurred), the note timestamps, and the \"by …\" / \"edited …\" labels. The author/contributor NAME is blurred; the labels and times around it are not. If a tab title showing a note name is a concern, keep that note's Stashpad in a set-aside folder." });
    }, ["obscure", "blur", "privacy", "limitation", "tab", "title", "not", "covered", "encryption"]));
    cats.privacy.push(toggle("Spoiler markup", "Render ||text|| in a note as blurred until you tap it. Uses the Discord/Telegram convention. Off leaves the pipes as plain text. On by default. Like obscuring, this is VISUAL ONLY — the text is still in the file and still turns up in search.",
      () => this.plugin.settings.spoilerMarkup, (v) => { this.plugin.settings.spoilerMarkup = v; }, ["spoiler", "blur", "hide", "markup", "reveal"]));
    cats.attachmentsMedia.push(toggle("Open every file type in the media viewer", "Open the preview even for files it can't display \u2014 a .docx or a .zip shows a card with its type, size and date, plus a button to open it properly. Off by default, because for those files the real app is usually the better answer. Either way, a file it can't display still opens the viewer when another attachment on the same note can be previewed, so you never lose the row of files.",
      () => this.plugin.settings.mediaViewerAllFileTypes, (v) => { this.plugin.settings.mediaViewerAllFileTypes = v; }, ["media", "viewer", "all", "file type", "unsupported", "preview"]));
    cats.attachmentsMedia.push(this.renderDef("File types to keep out of the media viewer", "Comma-separated list of extensions that should always open in a new tab (or your default app) instead of the preview. Dots are optional \u2014 \u201cpdf, .zip, DOCX\u201d works. Leave blank to exclude nothing.", (row) => {
      row.addText((t) => {
        t.setPlaceholder("e.g. pdf, zip");
        t.setValue(this.plugin.settings.mediaViewerExcludedExtensions);
        showReading(t.inputEl, row.descEl.createDiv(), readExtList);
        // 0.494.0: suggest extensions found in the vault for the item under the caret.
        new StringSuggest(this.app, t.inputEl, () => vaultExtensionEntries(this.app), { list: /,/, onPick: () => commit() });
        const commit = saveOnLeave(t.inputEl, (was) => {
          this.plugin.settings.mediaViewerExcludedExtensions = editedText(this.plugin.settings.mediaViewerExcludedExtensions, was, t.getValue(), (v) => [...parseExtList(v)]);
          return set();
        });
      });
    }, ["media", "viewer", "exclude", "extension", "file type", "tab", "default app"]));
    cats.attachmentsMedia.push(this.renderDef("Attachment layout", "How a note's attachments are laid out. Auto picks per note: thumbnails when the files are mostly images and there is room to see them, a compact icon strip when they would be too small to recognise, and a named list when they are mostly non-images (a spreadsheet is identified by its name, not a preview).", (row) => {
      row.addDropdown((dd) => {
        dd.addOption("auto", "Auto");
        dd.addOption("thumbnail", "Thumbnails");
        dd.addOption("compact", "Compact icons");
        dd.addOption("filename", "File names");
        dd.setValue(this.plugin.settings.attachmentRailMode);
        dd.onChange(async (v) => {
          this.plugin.settings.attachmentRailMode = v as "auto" | "thumbnail" | "compact" | "filename";
          await set();
        });
      });
    }, ["attachment", "rail", "thumbnail", "compact", "layout", "view", "file", "icon"]));
    cats.attachmentsMedia.push(toggle("Open images in the media viewer", "Clicking an image attached to a note opens a large preview with zoom, rotation and a rail of the note's other files, instead of opening it in a new tab. Non-image files still open in a tab. The viewer has an \u201cOpen in a new tab\u201d button, so nothing is lost either way. On by default.",
      () => this.plugin.settings.mediaViewerOnClick, (v) => { this.plugin.settings.mediaViewerOnClick = v; }, ["image", "media", "viewer", "lightbox", "preview", "zoom", "attachment"]));
    cats.composerCopy.push(toggle('Type "+" to append to an existing note', 'Typing + as the only character in an empty composer opens the note picker. Pick a note and what you send next is appended to the bottom of that note\'s body on a new line, instead of creating a new note. The target clears after one send. Dismissing the picker leaves the + as ordinary text, so markdown "+ " bullets still work. On by default.',
      () => this.plugin.settings.composerAppendTrigger, (v) => { this.plugin.settings.composerAppendTrigger = v; }, ["append", "plus", "existing", "composer", "add"]));
    cats.composerCopy.push(toggle('Type "/" to run a command', 'Start a line with / in the composer or the note editor to search Stashpad\'s commands and run one — the same commands as the palette, without leaving the keyboard. The / is removed when the command runs, and Escape dismisses the list leaving it as ordinary text. Only at the start of a line, so a / mid-sentence stays a / . On by default.',
      () => this.plugin.settings.slashCommands, (v) => { this.plugin.settings.slashCommands = v; }, ["slash", "command", "composer", "palette", "shortcut"]));
    cats.composerCopy.push(toggle("Split a pasted checklist into separate tasks", 'When every line of what you submit is a checkbox — "- [ ] milk", "[x] eggs" — create one task per line instead of a single note. Applies even when "split on newlines" is off. On by default.',
      () => this.plugin.settings.splitCheckboxLines, (v) => { this.plugin.settings.splitCheckboxLines = v; }, ["checkbox", "task", "split", "paste", "checklist"]));
    cats.movingNotes.push(toggle("Open the new parent in a background tab after moving a note IN", "When you nest a note into another note, open that parent in a background Stashpad tab so its new home is one click away — without stealing focus from what you're doing. Skipped when the destination is Home or already open in a tab. On by default.",
      () => this.plugin.settings.openParentTabOnMoveIn, (v) => { this.plugin.settings.openParentTabOnMoveIn = v; }, ["background", "tab", "move", "in", "parent"]));
    cats.movingNotes.push(toggle("Navigate to destination after moving a note OUT", "When you outdent a note, move it via the cross-parent picker, or send it to Home, automatically drill into the destination parent. Off = stay focused where you were.",
      () => this.plugin.settings.autoNavOnMoveOut, (v) => { this.plugin.settings.autoNavOnMoveOut = v; }, ["navigate", "move", "out"]));
    cats.timeWindow.push(this.renderDef("Pinned notes vs filters", "How much a pin outranks the filters. \"Never hide\" keeps a pinned note visible no matter what. \"Keep through time filters only\" holds it in place as you narrow the time window, but still hides it when it does not match a tag / colour / author filter. \"Filter like any note\" gives pins no special treatment. Applies to both pin kinds (pinned in the list, and pinned to the sidebar).", (s) => {
      s.addDropdown((d) => {
        d.addOption("all", "Never hide pinned notes");
        d.addOption("time", "Keep through time filters only");
        d.addOption("none", "Filter like any note");
        d.setValue(this.plugin.settings.pinnedFilterMode);
        d.onChange(async (v) => { this.plugin.settings.pinnedFilterMode = v as "all" | "time" | "none"; await set(); });
      });
    }, ["pin", "pinned", "filter", "time", "hide", "tag", "colour", "color"]));
    cats.timeWindow.push(this.renderDef("Time window mode", "How the “last N …” time filter reads its window. “Rolling” = the last N days / weeks / months counted back from right now — it slides forward as time passes (the default). “Calendar” = calendar boundaries, so the window starts at the beginning of the current day, week, month, or year (e.g. “1 week” means this week so far). This replaces the calendar/rolling toggle that used to sit on the filter bar.", (s) => {
      s.addDropdown((d) => {
        d.addOption("rolling", "Rolling window (last N, moves with the clock)");
        d.addOption("calendar", "Calendar period (this day / week / month / year)");
        d.setValue(this.plugin.settings.timeFilterMode);
        d.onChange(async (v) => { this.plugin.settings.timeFilterMode = v as "rolling" | "calendar"; await set(); this.plugin.refreshAllStashpadViews(); });
      });
    }, ["time", "filter", "window", "rolling", "calendar", "period", "date", "mode"]));
    cats.timeWindow.push(toggle("Freeze the time window", "When on, the time filter's cutoff is pinned at the moment you set the window, so it stops sliding — a fixed “since <that date>” instead of a moving “last N days”. Set a new window to re-pin it. Off by default (the window slides with the clock). This replaces the sliding/frozen toggle that used to sit on the filter bar.",
      () => this.plugin.settings.timeFilterFreeze, (v) => { this.plugin.settings.timeFilterFreeze = v; this.plugin.refreshAllStashpadViews(); }, ["time", "filter", "freeze", "fixed", "anchor", "pin", "sliding", "frozen"]));
    cats.timeWindow.push(toggle("Keep a pinned note's children too", "When a pin keeps a note visible through a filter, also keep its whole subtree (all descendants) visible — so the pinned note isn't left showing with its contents filtered away. Off by default; no effect when the setting above is \"Filter like any note\".",
      () => this.plugin.settings.pinnedChildrenPersist, (v) => { this.plugin.settings.pinnedChildrenPersist = v; }, ["pin", "pinned", "children", "subtree", "descendants", "filter"]));
    cats.listDisplay.push(
      this.doubleClickDef("Double-click a note (desktop)", "What double-clicking a note in the list does on a computer. A single click still just selects it.", "doubleClickAction"),
      this.doubleClickDef("Double-tap a note (phone and tablet)", "What double-tapping a note in the list does on a phone or tablet. A single tap still just selects it.", "doubleTapAction"),
    );
    cats.composerCopy.push(toggle("Edit short notes in the composer (experimental)", "When on, \"Edit\" on a note shorter than the composer limit below puts its text in the composer (an \"Editing\" chip shows; Send saves, ✕ keeps your changes as a draft). Longer notes still open the modal / tab / Obsidian editor by the limits below. Off: the command \"Edit note in the composer\" still exists.",
      () => this.plugin.settings.editRouting.toComposer, (v) => { this.plugin.settings.editRouting.toComposer = v; }, ["edit", "composer", "inline", "routing"]));
    for (const plat of ["desktop", "mobile"] as const) {
      const defs = plat === "desktop" ? "500 / 8000 / 60000" : "250 / 3000 / 20000";
      cats.composerCopy.push(this.renderDef(`Edit surface limits — ${plat}`, `Character counts that decide where "Edit" opens a note on ${plat}. Up to the first number: composer (if enabled). Up to the second: edit modal. Up to the third: workbench tab. Longer: Obsidian's editor. Defaults ${defs}.`, (s) => {
        // 0.319.4 (user): one line per tier, and each box labelled.
        s.descEl.empty();
        const lines = [
          `Where "Edit" opens a note on ${plat}, by character count:`,
          "\u2264 composer \u2192 the composer (only when the toggle above is on)",
          "\u2264 modal \u2192 the edit modal",
          "\u2264 tab \u2192 the workbench tab",
          "longer \u2192 Obsidian\u2019s editor",
          `Defaults ${defs}.`,
        ];
        for (const l of lines) s.descEl.createDiv({ text: l });
        const r = (): { composer: number; modal: number; tab: number } => this.plugin.settings.editRouting[plat];
        s.controlEl.addClass("stashpad-edit-limits");
        for (const key of ["composer", "modal", "tab"] as const) {
          const col = s.controlEl.createDiv({ cls: "stashpad-edit-limit" });
          col.createDiv({ cls: "stashpad-edit-limit-label", text: key });
          const input = col.createEl("input", { type: "text", attr: { placeholder: key, inputmode: "numeric", "aria-label": `${plat}: max characters for ${key}` } });
          input.value = String(r()[key]);
          const commit = async () => {
            const n = parseInt(input.value, 10);
            if (!Number.isFinite(n) || n < 0) { input.value = String(r()[key]); return; }
            r()[key] = n;
            await this.plugin.saveSettings();
          };
          saveOnLeave(input, commit);
        }
      }, ["edit", "limit", "characters", "modal", "tab", plat]));
    }
    cats.composerCopy.push(this.renderDef("Composer drafts", "Review every unsent composer draft — this device's, other devices' (synced), stashed text and edits in progress — load one into the composer or delete it. 0.319.0.", (s) => {
      s.addButton((b) => b.setButtonText("Open drafts").onClick(() => this.plugin.openComposerDrafts()));
    }, ["draft", "drafts", "composer", "unsent", "restore"]));
    cats.composerCopy.push(toggle("Draft history",
      "On by default. Quietly keeps text you type in a composer and don't send, on this device only, so you can find it again. It never comes back by itself: open it here, from the Drafts window or with the “Show draft history” command. An entry is removed once its text is sent. Entries of folders with a password are encrypted with that folder's key. Turning this off stops new entries and keeps the ones there.",
      () => this.plugin.settings.draftHistory !== false, (v) => { this.plugin.settings.draftHistory = v; },
      ["draft", "drafts", "history", "recover", "lost", "text", "composer"]));
    cats.composerCopy.push(this.renderDef("Keep draft history for", "Older entries are deleted. At most the newest 200 are kept.", (s) => {
      s.addDropdown((d) => {
        const days = [7, 14, 30, 90], now = this.plugin.settings.draftHistoryDays;
        for (const n of days.includes(now) ? days : [...days, now]) d.addOption(String(n), `${n} days`);
        d.setValue(String(now)).onChange(async (v) => { this.plugin.settings.draftHistoryDays = Number(v); await set(); void this.plugin.draftHistory.tidy(); });
      });
      s.addButton((b) => b.setButtonText("Open history").onClick(() => this.plugin.openDraftHistory()));
      s.addButton((b) => b.setButtonText("Clear history…").onClick(() => confirmClearHistory(this.app, this.plugin)));
    }, ["draft", "history", "days", "retention", "clear", "delete"]));
    cats.composerCopy.push(toggle("Sheet versions (alternate drafts)", "Treat notes that share a 'sheet-group' frontmatter id as alternate versions of one item: only the active version shows as a row, and its siblings collapse into a tab bar at the bottom of that row. Use \"Fork as version\" on a note to start. Off by default — when off, no note is ever hidden by this feature and the commands do nothing.",
      () => this.plugin.settings.enableSheetVersions, (v) => { this.plugin.settings.enableSheetVersions = v; }, ["sheet", "version", "draft", "alternate", "fork"]));
    cats.listDisplay.push(toggle("Auto-open the detail panel", "Open the right-sidebar Stashpad detail panel automatically whenever a Stashpad view becomes active. The panel shows the cursored note's body, metadata, and children. Off = open manually via ribbon or command palette.",
      () => this.plugin.settings.autoOpenDetailPanel, (v) => { this.plugin.settings.autoOpenDetailPanel = v; }, ["detail", "panel", "sidebar"]));
    cats.listDisplay.push(toggle("Expand the cursor row's body automatically", "As you arrow-key through the list, the row under the cursor temporarily un-clamps to show its full body. Moving away re-collapses it. Doesn't affect the persistent 'Show more' state — this is a transient view-only effect.",
      () => this.plugin.settings.autoExpandCursorRow, (v) => { this.plugin.settings.autoExpandCursorRow = v; }, ["expand", "cursor", "body"]));
    cats.listDisplay.push(toggle("Windowed rendering for large folders", "In folders with more than ~120 notes, build only the rows near the viewport and stand spacers in for the rest, so opening, filtering and scrolling a big folder stays fast. Turn off if a large folder scrolls oddly on your device — every row is then built up front, as before 0.295.",
      () => this.plugin.settings.virtualizeLargeLists !== false, (v) => { this.plugin.settings.virtualizeLargeLists = v; }, ["virtual", "window", "large", "performance", "scroll", "rows"]));
    cats.listDisplay.push(toggle("Expand note bodies by default", "Show every note's full body by default instead of clamping long notes. The per-note 'Show more / show less' toggle and the Expand-all / Collapse-all commands then work in reverse — they let you collapse individual notes back down. Off = bodies clamp by default (expand is opt-in).",
      () => this.plugin.settings.expandBodiesByDefault, (v) => { this.plugin.settings.expandBodiesByDefault = v; }, ["expand", "collapse", "default", "body", "clamp"]));
    // 0.545.0: how much of a collapsed note shows, and which notes collapse.
    cats.listDisplay.push(this.renderDef("How long notes collapse", "Classic (default): the original preview — the first lines with a “…”; notes with a code block, table or callout show about 6 lines, and can show part of an extra line. Whole lines: every note shows exactly the preview lines set below, cut cleanly at the end of a line (no half lines), with a fade at the end; a note collapses when it runs past them at the current pane width. Count: like Whole lines, but a note collapses when it has at least the line or character count below — width-independent, so on a wide pane a note over the count can still fit and its Show more reveals nothing. Notes under the counts show in full.", (s) => {
      s.addDropdown((d) => d
        .addOption("classic", "Classic")
        .addOption("measure", "Whole lines (measured)")
        .addOption("count", "Count lines and characters")
        .setValue(this.plugin.settings.previewClamp.mode)
        .onChange(async (v) => { this.plugin.settings.previewClamp.mode = v === "count" ? "count" : v === "measure" ? "measure" : "classic"; await set(); }));
    }, ["collapse", "clamp", "preview", "lines", "characters", "count", "measure", "show more"]));
    for (const plat of ["desktop", "mobile"] as const) {
      cats.listDisplay.push(this.renderDef(`Collapsed preview — ${plat}`, "", (s) => {
        s.descEl.empty();
        const d = DEFAULT_SETTINGS.previewClamp[plat];
        for (const l of [
          `On ${plat}:`,
          "lines → how many lines a collapsed note shows (Classic: code/table/callout notes still show about 6)",
          "count lines / count chars → Count mode only: collapse a note with at least this many non-blank lines, or at least this many characters",
          `Defaults ${d.lines} / ${d.countLines} / ${d.countChars}.`,
        ]) s.descEl.createDiv({ text: l });
        // Read the live object at commit time — a settings reload/sync can
        // replace previewClamp while this tab is open.
        const r = (): { lines: number; countLines: number; countChars: number } => this.plugin.settings.previewClamp[plat];
        s.controlEl.addClass("stashpad-edit-limits");
        const fields: Array<{ key: "lines" | "countLines" | "countChars"; label: string; min: number; max: number }> = [
          { key: "lines", label: "lines", min: 1, max: 50 },
          { key: "countLines", label: "count lines", min: 1, max: 1000 },
          { key: "countChars", label: "count chars", min: 1, max: 1_000_000 },
        ];
        for (const f of fields) {
          const col = s.controlEl.createDiv({ cls: "stashpad-edit-limit" });
          col.createDiv({ cls: "stashpad-edit-limit-label", text: f.label });
          const input = col.createEl("input", { type: "text", attr: { placeholder: f.label, inputmode: "numeric", "aria-label": `${plat}: ${f.label}` } });
          input.value = String(r()[f.key]);
          const commit = async (): Promise<void> => {
            const raw = input.value.trim();
            const n = Number(raw);
            if (!/^\d+$/.test(raw) || n < f.min || n > f.max) { input.value = String(r()[f.key]); return; }
            if (n === r()[f.key]) return;
            r()[f.key] = n;
            await set();
          };
          saveOnLeave(input, commit);
        }
      }, ["collapse", "clamp", "preview", "lines", "characters", "count", "show more", plat]));
    }
    cats.listDisplay.push(toggle("Expand headings by default", "When you drill into a note, show its full body in the sticky heading row by default instead of the one-line preview. The heading's expand/collapse chevron then works in reverse. Off = headings start collapsed (the default).",
      () => this.plugin.settings.headingsExpandedByDefault, (v) => { this.plugin.settings.headingsExpandedByDefault = v; }, ["expand", "collapse", "heading", "default", "parent"]));
    cats.movingNotes.push(toggle("Confirm cross-parent drag-and-drop", "When dragging notes onto a note that has a different parent, ask before re-parenting (turn off to allow direct moves).",
      () => this.plugin.settings.confirmCrossParentDrag, (v) => { this.plugin.settings.confirmCrossParentDrag = v; }, ["confirm", "drag", "drop", "reparent"]));
    cats.deleting.push(toggle("Confirm bulk deletes", "Warn before deletes that affect more than one note — multi-selection delete OR deleting a note that has descendants. A single childless note with no attachments never prompts. Off = those deletes apply immediately (undo still recovers everything).",
      () => this.plugin.settings.confirmBulkDelete, (v) => { this.plugin.settings.confirmBulkDelete = v; }, ["confirm", "delete", "bulk"]));
    cats.deleting.push(toggle("Offer to delete attachments with note", "When a note references attachments, the delete modal includes an \"Also delete attachments\" checkbox so orphaned files don't pile up in your vault. Attachments are detected from both ![[…]] embeds in the body and the frontmatter attachments: list. Off = attachments are always preserved on delete (no checkbox shown), and a single childless note with attachments deletes silently.",
      () => this.plugin.settings.confirmAttachmentDelete, (v) => { this.plugin.settings.confirmAttachmentDelete = v; }, ["delete", "attachment", "orphan"]));

    cats.movingNotes.push(toggle("Always prepare cut/copy for another vault", "Prepare the cross-vault transfer on EVERY cut and copy, so plain Mod+C in one vault can be pasted into another. ON by default now that COPY stages a plain folder in _exports/ (fast — no zip) rather than zipping the whole selection into the clipboard. Turn OFF to keep plain Mod+C instant and only prepare on the explicit “Copy/Cut for another vault” command — worth doing if you use CUT across vaults a lot (cut still uses the slower zip bundle so its originals can be deleted after the other vault confirms), or on a slow network drive.",
      () => this.plugin.settings.alwaysStampCrossVault, (v) => { this.plugin.settings.alwaysStampCrossVault = v; }, ["cross-vault", "clipboard", "copy", "cut", "paste", "slow", "zip", "performance"]));

    // 0.215.0: where new attachments go. Default stays per-folder so existing
    // vaults are unchanged; the description names the trade-off honestly,
    // because the stranding risk is the whole reason the other modes exist.
    cats.foldersStorage.push(this.renderDef(
      "Where new attachments are stored",
      "Per-Stashpad keeps each folder's files inside it (<folder>/_attachments), which makes a Stashpad "
      + "self-contained and portable — but it is also what causes STRANDED ATTACHMENTS: attach a file, then "
      + "send or move that note to a different folder, and the file stays behind in the folder it was "
      + "dropped in. Stashpad now carries staged attachments across on send and can re-home strays during "
      + "Rebootstrap, but a file used by SEVERAL folders has no single correct home, so it is reported "
      + "rather than moved — and deleting the folder holding it breaks the other folders' notes. "
      + "One shared folder, or Obsidian's own attachment location, avoids the whole problem by never "
      + "putting attachments inside a Stashpad. Changing this only affects attachments added from now on; "
      + "existing files stay exactly where they are.",
      (s) => s.addDropdown((d) => {
        d.addOption("per-folder", "Per-Stashpad (<folder>/_attachments)");
        d.addOption("universal", "One shared folder (set below)");
        d.addOption("obsidian", "Follow Obsidian's attachment setting");
        d.setValue(this.plugin.settings.attachmentLocation ?? "per-folder");
        d.onChange(async (v) => {
          this.plugin.settings.attachmentLocation = v as "per-folder" | "universal" | "obsidian";
          await this.plugin.saveSettings();
        });
      }),
      ["attachment", "attachments", "storage", "location", "stranded", "images", "files"],
    ));
    cats.foldersStorage.push(this.renderDef(
      "Shared attachments folder",
      "Used when the setting above is “One shared folder”. Created on first use if it does not exist.",
      (s) => s.addText((t) => {
        new FolderSuggest(this.app, t.inputEl);
        t.setPlaceholder("Attachments");
        t.setValue(this.plugin.settings.attachmentUniversalFolder ?? "");
        saveOnLeave(t.inputEl, () => {
          const v = t.getValue().trim().replace(/^\/+|\/+$/g, "");
          this.plugin.settings.attachmentUniversalFolder = v || "Attachments";
          return this.plugin.saveSettings();
        });
      }),
      ["attachment", "attachments", "shared", "universal", "folder"],
    ));
    cats.foldersStorage.push(this.renderDef(
      "Give each folder its own copy of shared attachments",
      "Finds attachments used by more than one Stashpad folder and shows them to you first. Each folder then gets its own copy with its links updated, and the original moves to its folder's archive, so deleting a file only affects one folder. You can undo a run.",
      (s) => s.addButton((b) => b.setButtonText("Review…").onClick(() => { void this.plugin.runAttachmentSplit(); })),
      ["attachment", "attachments", "shared", "split", "copy", "duplicate", "copies"],
    ));
    cats.foldersStorage.push(this.renderDef(
      "Rebootstrap offers to split shared attachments",
      "When on, Rebootstrap finishes by showing the same review. Nothing is copied until you confirm.",
      (s) => s.addToggle((t) => {
        t.setValue(this.plugin.settings.attachmentSplitInRebootstrap ?? false);
        t.onChange(async (v) => {
          this.plugin.settings.attachmentSplitInRebootstrap = v;
          await this.plugin.saveSettings();
        });
      }),
      ["rebootstrap", "attachment", "shared", "split", "copy"],
    ));
    cats.foldersStorage.push(this.renderDef(
      "Ask before copying files over this size (MB)",
      "Larger shared attachments start unticked in the review, because each copy takes the same space again and has to sync. Set 0 to turn this off.",
      (s) => s.addText((t) => {
        t.inputEl.type = "number";
        t.inputEl.min = "0";
        t.setValue(String(this.plugin.settings.attachmentSplitWarnMB ?? 25));
        saveOnLeave(t.inputEl, () => {
          const n = Number(t.getValue());
          this.plugin.settings.attachmentSplitWarnMB = Number.isFinite(n) && n >= 0 ? n : 25;
          t.setValue(String(this.plugin.settings.attachmentSplitWarnMB));
          return this.plugin.saveSettings();
        });
      }),
      ["attachment", "size", "large", "warning", "split", "copy"],
    ));

    // 0.229.0: the search-scope pills become a declarative GROUP of real
    // toggles — one definition per Stashpad. Two wins over the hand-rolled
    // pill: each folder is individually findable in native settings search
    // (previously only the section was), and Obsidian's own toggle replaces a
    // hand-built role="switch" with its own keydown/aria handling, so
    // accessibility stops being ours to maintain.
    //
    // These are `render` defs rather than key-bound `control` defs on purpose:
    // the value is MEMBERSHIP IN AN ARRAY (searchExcludedFolders), not a
    // settings key, so there is nothing for `key` to bind to.
    //
    // Phrased as "Include in cross-Stashpad search" (ON = included) rather
    // than mirroring the stored `excluded` flag — a toggle labelled with a
    // negative reads backwards.
    for (const def of this.searchScopeGroup()) cats.foldersStorage.push(def);

    // 0.228.0: ported from a hand-rolled row+button list to the declarative
    // `type: "list"`. The framework supplies the delete affordance AND the
    // Delete/Backspace keyboard shortcut, plus the empty state — so this
    // DELETES row-rendering code rather than adding any, and each folder row
    // becomes individually searchable in native settings search.
    //
    // No `addItem` here on purpose: folders enter these lists from the panel's
    // right-click menu, not from settings. That also sidesteps the index
    // hazard — the mobile add-row is NOT part of the indexed `items` and is not
    // counted by onDelete indices, so a list WITH an add affordance has to map
    // indices carefully. This one maps 1:1.
    for (const def of this.folderPlacementLists()) cats.foldersStorage.push(def);

    // 0.121.6: Note Titles folded into Folders & Storage as a trailing
    // sub-section (was its own tab). Keep the labelled "🏷️ Note Titles" header.
    cats.foldersStorage.push(this.headingDef("🏷️ Note Titles"));
    cats.foldersStorage.push(this.renderDef("Slug stop-words", "Words removed from auto-generated note titles (filenames). One per line. Leave it empty to keep every word.", (s) => {
      let textarea: HTMLTextAreaElement | null = null;
      const now = (): string[] => this.plugin.settings.slugStopWords ?? DEFAULT_STOPWORDS;
      s.addTextArea((t) => {
        t.setValue(now().join("\n"));
        textarea = t.inputEl;
        textarea.rows = 6;
        textarea.addClass("stashpad-slug-stopwords");
        saveListOnLeave(textarea, { parse: parseWordLines, show: (words) => words.join("\n"), now, save: (v) => { this.plugin.settings.slugStopWords = v; return set(); } });
      }).addExtraButton((b) =>
        b.setIcon("rotate-ccw").setTooltip("Reset to defaults").onClick(async () => {
          this.plugin.settings.slugStopWords = [...DEFAULT_STOPWORDS];
          if (textarea) textarea.value = DEFAULT_STOPWORDS.join("\n");
          await set();
        }));
    }, ["slug", "stopwords", "filename", "title", "note titles"]));

    cats.composerCopy.push(toggle("Autofocus composer after sending", "After Enter-submitting a note, return focus to the composer so you can keep typing. Off keeps focus in the list — useful if you want arrow keys to work without an extra click.",
      () => this.plugin.settings.autofocusComposerAfterSend, (v) => { this.plugin.settings.autofocusComposerAfterSend = v; }, ["composer", "focus", "send"]));
    cats.composerCopy.push(toggle("Focus composer when opening a note", "Focus the composer when you open or switch into a Stashpad view. OFF (default) focuses the LIST instead, so arrow-key navigation works right away instead of the composer grabbing focus every time. (Separate from 'after sending' above.)",
      () => this.plugin.settings.focusComposerOnOpen, (v) => { this.plugin.settings.focusComposerOnOpen = v; }, ["composer", "focus", "open", "navigate", "list"]));
    cats.windowsTabs.push(toggle("Open Stashpad notes in Stashpad", "When a Stashpad note is opened in an ordinary editor tab — from the quick switcher, a wikilink in another note, the file explorer, a search result, or a third-party switcher — close that tab and show the note inside Stashpad instead. Off by default. Stashpad's own \"Open in Obsidian editor\" is exempt and always reaches the editor, so this cannot loop; switching to an editor tab you already had open is also left alone. Only notes with a Stashpad id in a known Stashpad folder are affected.",
      () => this.plugin.settings.openNotesInStashpad, (v) => { this.plugin.settings.openNotesInStashpad = v; }, ["open", "route", "redirect", "intercept", "editor", "switcher", "wikilink", "quick switcher"]));
    cats.windowsTabs.push(toggle("Search opens the note in its list (in context)", "When you pick a search result, open the LIST that contains the note (focus its parent) and scroll to the note — so you see it in context instead of landing on the focused-note header. On by default.",
      () => this.plugin.settings.searchOpensInContext, (v) => { this.plugin.settings.searchOpensInContext = v; }, ["search", "context", "list", "scroll", "parent"]));
    cats.windowsTabs.push(toggle("Open in new window — duplicate tab", "ON: the new-window button (in the time-filter row) duplicates the current Stashpad tab — original stays open in the main window. OFF: the leaf is MOVED to the new window, closing the original tab.",
      () => this.plugin.settings.popoutDuplicates, (v) => { this.plugin.settings.popoutDuplicates = v; }, ["popout", "window", "duplicate"]));
    cats.windowsTabs.push(toggle("Search results open in a new tab", "When you pick a result in the Search modal, open it in a new Stashpad tab instead of navigating the current tab. Applies to same-folder and cross-Stashpad results alike. On by default.",
      () => this.plugin.settings.searchOpensInNewTab, (v) => { this.plugin.settings.searchOpensInNewTab = v; }, ["search", "new tab", "results", "open"]));
    cats.windowsTabs.push(toggle("Folders always open in a new tab", "When you open a folder (folders panel, folder switcher, or the file-explorer “Open folder in Stashpad”), always open a NEW tab at the home note instead of reusing an already-open tab. The folder switcher also drops its “Reveal <folder> tab” option. Off by default (reuses an existing tab when there is one).",
      () => this.plugin.settings.foldersAlwaysNewTab, (v) => { this.plugin.settings.foldersAlwaysNewTab = v; }, ["folder", "new tab", "reveal", "open", "panel"]));
    cats.windowsTabs.push(toggle("New tabs open in the background", "When Stashpad opens something in a new tab — a folder, a note, an attachment, a reminder's task, an aggregate/tasks/trash view — the tab opens WITHOUT stealing focus; you stay where you are and switch when ready. Off by default (new tabs come to the front).",
      () => this.plugin.settings.newTabsInBackground, (v) => { this.plugin.settings.newTabsInBackground = v; }, ["background", "tab", "focus", "steal", "new"]));
    cats.windowsTabs.push(toggle("Switching folders always brings the tab to the front", "The exception to “New tabs open in the background”: when you switch folders — the folder switcher, the folder menu in a Stashpad tab's header, the folders panel, a folder picked in Search, or the file explorer's “Open folder in Stashpad” — the folder's new tab takes focus, so you land where you chose. Notes, attachments, reminders and other new tabs still open in the background. Only matters while “New tabs open in the background” is on. On by default.",
      () => this.plugin.settings.folderSwitchTakesFocus, (v) => { this.plugin.settings.folderSwitchTakesFocus = v; }, ["folder", "switch", "switcher", "background", "tab", "focus", "steal", "front", "exception"]));
    cats.composerCopy.push(toggle("Enter adds a new line when editing a note", "Off: in the edit window, Enter saves the note and Shift+Enter adds a new line. On: Enter adds a new line, and you save with ⌘/Ctrl+Enter or the Save button. ⌘/Ctrl+Enter saves either way. Off by default.",
      () => this.plugin.settings.editEnterNewline, (v) => { this.plugin.settings.editEnterNewline = v; }, ["enter", "return", "shift", "save", "newline", "new line", "edit", "editor", "submit", "key"]));
    cats.composerCopy.push(toggle("Line numbers in the editor", "Show a line-number gutter beside the edit/split editor, and a line count alongside the word and character counts. Desktop only — on a phone the gutter costs width the editor needs more. On by default.",
      () => this.plugin.settings.showEditorLineNumbers, (v) => { this.plugin.settings.showEditorLineNumbers = v; }, ["line", "number", "gutter", "editor", "count"]));
    cats.composerCopy.push(toggle("Auto-pair Markdown syntax", "Brackets, parentheses, quotes (double + single, at word starts only — apostrophes are safe), inline code, **bold**, ~~strikethrough~~ and ==highlight== markers auto-close with the caret between them. Select text first and the character WRAPS it instead of replacing it (press again to nest: [note] → [[note]], *word* → **word**). Typing the closing character steps over an existing one, and Backspace on an empty pair removes both. Applies to the composer and the edit/split textareas. On by default.",
      () => this.plugin.settings.autoPairBrackets, (v) => { this.plugin.settings.autoPairBrackets = v; }, ["bracket", "autopair", "wikilink", "close", "complete"]));
    cats.composerCopy.push(toggle("Formatting toolbar in the composer", "Show a row of formatting buttons at the top of the composer — bold, italic, highlight, code, link a note, checkbox, and (when spoiler markup is on) spoiler. Each wraps the selected text (or inserts at the caret). Sits above the text box so it never shrinks it. On by default.",
      () => this.plugin.settings.showComposerToolbar, (v) => { this.plugin.settings.showComposerToolbar = v; }, ["toolbar", "format", "bold", "italic", "highlight", "composer", "buttons"]));
    cats.composerCopy.push(toggle("Markdown table assists", "Inside a Markdown table, Tab / Shift+Tab move between cells and Enter adds a new row (or, on an empty row, exits the table) — and the table's columns re-align automatically as you go, so it stays readable in the raw text. Applies to the composer and the edit/split textareas. On by default; a plain table (no `|---|` delimiter row) is left alone.",
      () => this.plugin.settings.tableAssists, (v) => { this.plugin.settings.tableAssists = v; }, ["table", "cell", "align", "tab", "pipe", "column", "row"]));
    cats.composerCopy.push(toggle("Tab indents in the composer", "ON: Tab / Shift+Tab indent and outdent the current line (or the selected lines) in the composer and edit boxes — even plain, non-list lines — so you can build an outline structure while typing, Workflowy-style. OFF (default): Tab keeps its usual job of moving focus out of a prose line; indenting still works on list lines and multi-line selections. Enter-to-newline vs submit stays controlled by the Enter/Shift-Enter setting.",
      () => this.plugin.settings.tabIndentsProse, (v) => { this.plugin.settings.tabIndentsProse = v; }, ["tab", "indent", "outdent", "outline", "composer", "structure"]));
    cats.composerCopy.push(toggle("Fix duplicated emphasis markers on send", "Some mobile keyboards duplicate the OPENING marker when auto-pairing (you end up with ***bold** or ====text==). On send, trim the extra opener so it matches the closer (→ **bold**, ==text==). Narrow and safe: it never touches balanced (**bold**, ***bold-italic***) or empty (****, ||||) markup. On by default.",
      () => this.plugin.settings.fixAutopairDupOnSend, (v) => { this.plugin.settings.fixAutopairDupOnSend = v; }, ["autopair", "duplicate", "emphasis", "bold", "mobile", "cleanup", "send"]));
    cats.composerCopy.push(toggle("Straighten curly quotes on send", "iOS “Smart Punctuation” turns typed straight quotes into curly ones (“ ” ‘ ’). On send, convert them back to straight \" and ' so notes stay plain-ASCII. On by default.",
      () => this.plugin.settings.straightenCurlyQuotesOnSend, (v) => { this.plugin.settings.straightenCurlyQuotesOnSend = v; }, ["curly", "quote", "smart", "punctuation", "straight", "ascii", "mobile", "send"]));
    cats.composerCopy.push(this.copyTimestampModifiersSection());
    cats.composerCopy.push(toggle("Indent-safe copy (level markers)", "When copying a subtree (Copy tree / Copy focused subtree), prefix each line with a `[L1]`, `[L2]`, … depth marker instead of leading spaces — relative to what you copied, so the top of the selection is always `[L1]`. Survives pasting into apps that strip indentation. Off by default (normal indented outline).",
      () => this.plugin.settings.copyTreeLevelMarkers, (v) => { this.plugin.settings.copyTreeLevelMarkers = v; }, ["copy", "indent", "level", "marker", "tree", "depth", "paste"]));

    return cats;
  }

  /** 0.97.0: Encryption tab — Phase 1 KEY MANAGEMENT only (set / unlock /
   *  change / remove the vault password + the trash toggles). No file-encryption
   *  actions yet; those land in later phases. See docs/encryption-expansion-plan.md. */
  private encryptionItems(): SettingDefinitionItem[] {
    const enc = this.plugin.encryption;
    const items: SettingDefinitionItem[] = [];

    // 0.618.0: secure folders whose recovery key wasn't saved yet ("Remind me
    // later" on the §5 screen). First, like the 0.600.2 list below, and only
    // while there are any. "Stop reminding…" is the same typed-phrase Skip.
    // 0.639.0: a folder with no recovery key has nothing to save (a cleared
    // reminder can arrive before the key file that holds the new one).
    const keysPending = pendingKeyFolders(this.plugin.settings.folderEncPrefs, (x) => this.plugin.encryption?.secureKeyLine?.(x) ?? null)
      .filter((f) => !!this.app.vault.getAbstractFileByPath(f) && !enc.secureNoRecoveryKey(f));
    if (keysPending.length) {
      items.push(this.sectionDef("Recovery keys not saved yet", "These secure folders' recovery keys haven't been saved and checked. A recovery key opens its secure folder on any device, even after a reset; for a folder without a password of your own, it's the only way in.", (host) => {
        for (const folder of keysPending) {
          const here = enc.hasSavedRecoveryKey(folder);
          new Setting(host)
            .setName(`🔑 ${folder}`)
            .setDesc(here ? "The key is in this device's keychain." : "The key isn't in this device's keychain. Save it from the device where it was made.")
            .addButton((b) => b.setButtonText("Save it…").setCta().setDisabled(!here)
              .onClick(() => openSaveRecoveryKey(this.plugin, folder, () => this.update())))
            .addButton((b) => b.setButtonText("Open")
              .onClick(() => void this.plugin.openFolderInStashpad(folder)))
            .addButton((b) => b.setButtonText("Stop reminding…")
              .onClick(() => confirmSkipRecoveryKey(this.plugin, folder, () => this.update())));
        }
      }));
    }

    // 0.709.0 (RL-14)
    items.push(this.sectionDef(READABLE_TITLE, READABLE_ABOUT, (host) => renderReadableSection(host, this.plugin), ["unencrypted", "plain text", "readable", "pending", "leftover"]));

    // 0.618.0: the folder picker's "Create “X” as a secure folder" row. Off by
    // default (step-3 Q1-A). 0.629.0: "(preview)" dropped after the step-5 leak
    // audit; the switch stays off by default, an opt-in (user, 2026-12-01).
    // 0.646.0: "(preview)" back, with the split tools and Convert, because the
    // 0.642–0.645 split fixes and two-device paths aren't tested live yet
    // (user, 2026-12-05).
    // The settings key keeps its old name (securePreview).
    items.push(this.sectionDef("Secure folders (preview)", "A secure folder is always encrypted: Stashpad makes its password for you, saves it in this device's keychain and shows it once as a recovery key. You can set a password of your own later (Per-Folder Passwords below, with the folder selected); the recovery key keeps working. You can read, add, edit, move, find and delete notes in one, give them colours, make them tasks and pin them, and restore deleted ones from its Deleted notes screen. What you type into Find or Search there is never saved. Keeping a secure note's text off disk is a design goal, not a guarantee: the “Help & Getting started” tab says what it protects and what it doesn't.", (host) => {
      new Setting(host).setName("Offer secure folders when creating a folder")
        .setDesc("Adds a secure folder choice next to the folder picker's create option. Off by default.")
        .addToggle((t) => t.setValue(this.plugin.settings.securePreview === true).onChange(async (v) => {
          this.plugin.settings.securePreview = v;
          await this.plugin.saveSettings();
        }));
      // 0.620.7: the idle and background locks (src/secure-idle.ts).
      const label = (m: number): string => m === 0 ? "Never" : m < 60 ? `After ${m} minute${m === 1 ? "" : "s"}` : `After ${m / 60} hour${m === 60 ? "" : "s"}`;
      new Setting(host).setName("Lock when not used")
        .setDesc("Locks an open secure folder when its tab hasn't been used for this long. Unsent text in its box is kept, encrypted. The time keeps counting while Obsidian is closed or the computer sleeps.")
        .addDropdown((d) => {
          const cur = idleLimitMin(this.plugin.settings.secureIdleLockMin);
          const opts: number[] = [...IDLE_LOCK_CHOICES];
          if (!opts.includes(cur)) opts.push(cur);
          for (const m of opts.sort((a, b) => a - b)) d.addOption(String(m), label(m));
          d.setValue(String(cur)).onChange(async (v) => {
            this.plugin.settings.secureIdleLockMin = idleLimitMin(Number(v));
            await this.plugin.saveSettings();
          });
        });
      new Setting(host).setName("Lock when Obsidian goes to the background")
        .setDesc("Locks every open secure folder when every Obsidian window is minimized or hidden, or when a phone switches to another app. Unsent text in its box is kept, encrypted.")
        .addToggle((t) => t.setValue(this.plugin.settings.secureLockOnBackground === true).onChange(async (v) => {
          this.plugin.settings.secureLockOnBackground = v;
          await this.plugin.saveSettings();
        }));
      new Setting(host).setName("Files added to a secure folder")
        .setDesc("What happens to ordinary files dropped, copied or synced into one. They're encrypted only while the folder is unlocked, once they've stopped changing and aren't open in a tab. The readable copy is deleted for good after the encrypted one has been checked.")
        .addDropdown((d) => d.addOption("auto", "Encrypt automatically").addOption("ask", "Ask first")
          .setValue(this.plugin.settings.secureAutoEncrypt === false ? "ask" : "auto").onChange(async (v) => {
            this.plugin.settings.secureAutoEncrypt = v !== "ask";
            await this.plugin.saveSettings();
          }));
    }));

    items.push(this.renderDef("Back up a folder's key before it changes", "Before a folder's password, recovery key or key changes, save its key file on this device and check the copy. If that fails, nothing is changed until you say so. A saved key file still needs the password it had.", (s) =>
      s.addToggle((t) => t.setValue(this.plugin.settings.keyBackups !== false).onChange(async (v) => {
        this.plugin.settings.keyBackups = v;
        await this.plugin.saveSettings();
      })),
    ["backup", "password", "earlier", "undo", "restore", "recovery"]));

    // 0.600.2: folders that were unlocked so they could be moved or renamed. Shown
    // first, and only while there are any, so it can't be scrolled past.
    const pending = Object.entries(this.plugin.settings.encryptionPendingFolders ?? {});
    if (pending.length) {
      items.push(this.sectionDef("Folders waiting to be encrypted again", "These were encrypted, and Stashpad unlocked them so they could be moved or renamed. They stay unencrypted until you encrypt them again.", (host) => {
        for (const [folder, e] of pending) {
          const exists = !!this.app.vault.getAbstractFileByPath(folder);
          new Setting(host)
            .setName(`🔓 ${folder}`)
            .setDesc(`${e.how === "renamed" ? "Renamed" : "Moved"} from “${e.from}” on ${new Date(e.at).toLocaleString()}${e.unlocked ? ` · ${e.unlocked} note${e.unlocked === 1 ? "" : "s"} unlocked` : ""}${exists ? "" : " · folder not found"}`)
            .addButton((b) => b.setButtonText("Encrypt again").setCta().setDisabled(!exists)
              .onClick(async () => { await encryptPendingFolder(this.plugin, folder); this.update(); }))
            .addButton((b) => b.setButtonText("Open").setDisabled(!exists)
              .onClick(() => void this.plugin.openFolderInStashpad(folder)))
            .addButton((b) => b.setButtonText("Stop reminding")
              .onClick(async () => { await clearEncryptionPending(this.plugin, folder); this.update(); }));
        }
      }));
    }

    // 0.638.0 (secure folders step 10): today's encrypted folders are called
    // "lockable folders" in every label (ids and setting keys unchanged).
    items.push(this.sectionDef("Vault Encryption", "Lockable folders: encrypt a folder's notes with a password you choose. They're encrypted while locked, and unlocking writes them back as normal notes. Keep that password in a password manager: Stashpad can't recover it.", (host) => {
      host.addClass("stashpad-encryption-section");
      const betaRow = host.createDiv({ cls: "stashpad-beta-row" });
      betaRow.createSpan({ cls: "stashpad-beta-badge", text: "BETA" });
      // 0.195.0: say the quiet part — beta code can lose data even when your key is
      // perfectly safe (a bug, an interrupted lock/unlock, a sync writing mid-op).
      betaRow.createSpan({ cls: "stashpad-beta-note", text: "Encryption is in beta — data can be lost with or without your key. Keep your own unencrypted backups." });
      // 0.134.3: ONE merged warning callout (was three: the AI disclaimer box,
      // a ⚠️ description paragraph here, and a "no recovery" callout at the top
      // of the per-folder section). Same .stashpad-enc-warning callout style.
      const warn = host.createDiv({ cls: "stashpad-enc-warning" });
      // 0.194.0: keychain loss leads, because it's the failure that actually happens.
      // (Real incident: a server/profile reset wiped the OS keychain and took the only
      // copy of a folder password with it.) The key itself lives in the folder's
      // `.stashkey`; the keychain only ever held a CONVENIENCE copy of the password —
      // so if that copy was the only one, the content is gone.
      warn.createEl("p", { cls: "stashpad-enc-lead" }).setText(
        "⚠️ Write your password down somewhere outside this computer — a password manager — BEFORE you encrypt anything.",
      );
      warn.createEl("p").setText(
        "“Remember on this device (keychain)” is a convenience, NOT a backup. An OS or keychain reset, a wiped/restored profile, a reinstall, a new machine, or an IT/server event can erase it at any time, without warning and without asking you. If the only copy of your password was in the keychain, everything encrypted under it is permanently unreadable — by you, by us, by anyone.",
      );
      // 0.209.7: name the concrete triggers, because "can be erased" reads as
      // hypothetical until you have seen it happen. Verified where these actually
      // live: Obsidian keeps saved secrets in the APP's local data (a
      // `…-secrets-encrypted` localStorage entry, encrypted via the OS), NOT inside
      // your vault — so a vault backup or sync does NOT carry them, and anything
      // that resets the app's local data takes them with it. Stashpad's own
      // IndexedDB use is the render cache only, which is rebuildable and holds no
      // key material.
      warn.createEl("p").setText(
        "Where it lives, and what wipes it: saved passwords are kept in Obsidian's local app data on this computer, not in your vault — so backing up or syncing your vault does NOT back them up. Downgrading or reinstalling Obsidian, clearing the app's local storage, a new profile, or a machine/server event at work can zero them out. The folder's key file (.stashkey) DOES live in your vault and survives all of that — but it can only be opened with the password. That is the whole reason to keep the password somewhere else.",
      );
      warn.createEl("p").setText(
        "Store the password in a password manager (1Password, Bitwarden, KeePass…) — that alone is what saves you, and it lives outside the keychain so it survives the events above. A Recovery password is a SECOND way in, but only helps if you keep it somewhere separate from the main one (a different manager, printed, or with someone you trust); two entries in the same manager add little. Do set one for SHARED folders — it survives a collaborator changing the main password.",
      );
      // 0.615.0: Obsidian Sync never syncs dot files and, by default, only syncs
      // Markdown, images, audio, video and PDFs. Locked notes (.stashenc + their
      // .stashmeta) and the key copy (_stashpad-key.stashkey) need "Sync all other
      // types"; .stashkey itself never syncs there, which is why the copy exists.
      warn.createEl("p").setText(
        "Using Obsidian Sync? On every device, open its sync settings and turn on the option to sync all other types. Without it, Obsidian Sync leaves out your locked and secure notes and the folder's key file, so other devices can't open your lockable or secure folders, and if this device is lost, so is your encrypted content. Each of these folders keeps its key in two files: a hidden .stashkey, which Obsidian Sync never copies, and a visible _stashpad-key.stashkey copy, which it does copy once that option is on. Don't delete either one.",
      );
      warn.createEl("p").setText(
        "⚠️ AI-built, NOT human-audited. This encryption was written by an AI assistant — not reviewed or security-audited by a human. Treat it as best-effort protection against a casual snoop, not a guarantee — and always keep your own unencrypted backups of anything important.",
      );
      warn.createEl("p").setText(
        "There is NO recovery. If you lose a password, anything encrypted under it (notes, archived items, encrypted-trash items) is gone for good. Locking, encrypted archiving, and secure-deleting permanently remove the plaintext — the encrypted copy is the only one left. (A plaintext archive only de-indexes notes from search; it does NOT encrypt them.)",
      );
      warn.createEl("p").setText(
        "Each device unlocks with its own password (it never leaves the device); collaborators get access by device approval, not a shared password. If everyone with access loses their password, the content is unrecoverable. While encrypting or decrypting, avoid having a sync/cloud service write the vault mid-operation — it can corrupt files.",
      );
      warn.createEl("p", { cls: "stashpad-enc-liability" }).setText(
        "No warranty of any kind. This encryption has never been audited, so it is not proven to protect anything. Stashpad cannot recover keys or passwords, and is not liable for the loss of keys, passwords or data, for a fault in this beta encryption, or for any harm that follows if it fails to keep your data private. Keeping your own backups — and deciding what is safe to trust it with — are yours to do.",
      );

      // 0.137.4: ONE collapsible, toggle-free "how it works" reference block, so
      // the individual setting rows below can stay one-liners instead of each
      // re-explaining hide-filenames / plaintext-archive / trash / inheritance.
      const info = host.createEl("details", { cls: "stashpad-enc-info" });
      info.createEl("summary", { text: "ℹ️ How Stashpad encryption works (concepts)" });
      const infoItem = (term: string, body: string): void => {
        const p = info.createEl("p", { cls: "stashpad-enc-info-item" });
        p.createEl("strong", { text: `${term} — ` });
        p.appendText(body);
      };
      infoItem("Lockable folders",
        "Encryption is per folder: give a folder its OWN password (a separate key) and it becomes a lockable folder, whose notes lock under that key. Unlocking writes them back as normal notes. Subfolders inherit their nearest keyed ancestor's password. A folder with no password of its own (or inherited) is not encrypted. Share a folder by handing over its password out-of-band. (Secure folders, above, keep every note encrypted all the time instead.)");
      infoItem("Lock notes vs Hide filenames",
        "“Lock this folder's notes” (and “Encrypt archived / trashed notes”) scrambles the note body into a locked .stashenc blob (the plaintext is removed). “Hide filenames” goes further: it replaces the on-disk name AND the placeholder title with a generic label, so a glance at the vault doesn't reveal WHAT is locked. Whether a title is hidden is decided when the note is locked.");
      infoItem("Archive: plaintext vs encrypted",
        "Every folder has its own “archive” subfolder. Archiving is a plain move by default — the notes drop out of cross-folder search but stay readable. Turn on “Encrypt archived notes” for a folder to lock notes as they're archived instead.");
      infoItem("Trash: Stashpad vs Obsidian",
        "Deleting a note normally sends it to that folder's own “trash” subfolder — encrypted if the folder encrypts its trash — and it's recoverable from the Trash view. Set a folder's “Trash handling” to “Obsidian native trash” to use Obsidian's plain deleted-files behavior instead (Stashpad can't encrypt or recover those).");
      infoItem("No recovery",
        "There is no backdoor and no reset. If a password is lost, everything encrypted under it is gone — so keep your own unencrypted backups of anything you can't afford to lose.");

      // 0.277.2: which companion/sidecar extensions get encrypted alongside a note
      // (default `.edtz` = the Edit History plugin). Comma/space-separated; each is
      // normalized to a leading dot. `.md` is rejected — a companion is matched as
      // `<noteBasename><ext>`, so `.md` would resolve to the note file itself.
      const companions = new Setting(host).setName("Companion files to encrypt");
      companions
        .setDesc("Sidecar files other plugins keep next to a note (matched as “<note><ext>” in the same folder) that should be locked inside the note's encrypted bundle and restored on unlock. Default “.edtz” covers the Edit History plugin. Comma-separated; leave blank to encrypt none.")
        .addText((t) => {
          t.setPlaceholder(".edtz, .vhistory")
            .setValue((this.plugin.settings.encryptCompanionExts ?? []).join(", "));
          const paintReading = showReading(t.inputEl, companions.descEl.createDiv(), readCompanions);
          // 0.494.0: suggest vault extensions (with the dot, minus .md) for the
          // item under the caret; the pick commits (which normalizes the list).
          new StringSuggest(this.app, t.inputEl, () => vaultExtensionEntries(this.app, true).filter((e) => e.value !== ".md"), { list: /[\s,]/, onPick: () => commit() });
          const commit = saveListOnLeave(t.inputEl, {
            parse: (v) => parseCompanions(v).exts, show: withCommas,
            now: () => this.plugin.settings.encryptCompanionExts ?? [],
            save: (v) => {
              const { rejected } = parseCompanions(t.getValue());
              this.plugin.settings.encryptCompanionExts = v;
              t.setValue(withCommas(v)); // what's kept
              paintReading();
              if (rejected.length) new Notice(`Ignored invalid companion extension${rejected.length === 1 ? "" : "s"}: ${rejected.join(", ")}${rejected.some((r) => /^\.?md$/i.test(r)) ? " (a note can't be its own companion)" : ""}.`);
              return this.plugin.saveSettings();
            },
          });
        });

      // 0.277.0: one-click Encrypt-all — confirm (naming what it sweeps) → a
      // blocking overlay that freezes the Stashpad UI → lock the full applicable
      // set (watchlist + folders set to encrypt notes/archive) → acknowledge.
      // Shown once any folder is keyed (nothing to sweep otherwise).
      if (enc.hasAnyFolderKey()) {
        new Setting(host).setName("Encrypt everything now")
          .setDesc("Locks everything that should be encrypted but is currently plaintext — notes you unlocked or restored, and any folder set to encrypt its notes or archive — in one pass. You confirm what it will sweep first; the UI is frozen while it runs. Companion sidecars (e.g. Edit History .edtz) are encrypted alongside their notes.")
          .addButton((b) => b.setButtonText("Encrypt everything now").setCta().onClick(() => void this.plugin.encryptAllNow()));
      }

      // 0.143.0: encryption is strictly per-folder now — set / unlock / change /
      // recover passwords per folder under "Per-Folder Passwords" below. This
      // top-level section only carries the vault-wide "remove all encryption"
      // safety valve (bulk-decrypt + delete every folder key). It's shown ONLY when
      // something is actually encrypted — nothing to remove otherwise.
      // 0.618.0: refused while a secure folder exists. Removing deletes every
      // folder's key file, and a secure folder's notes would then be unreadable
      // for good (there is no plain copy to decrypt back to). Its markers are
      // deliberately left alone either way (0.617.1).
      // Real secure folders only: a marker whose key file is here and names it
      // (a leftover marker has no key to lose, so it mustn't block this).
      // Review round 2 (pair d): asked of the keys themselves, not the synced
      // settings: isSecureFolderKey also reads this device's remembered Home
      // marks and matches the key's own folder (a settings entry spelled
      // differently, or settings that don't sync, let the removal erase a
      // secure folder's key). And, mark or not, any secure note on disk whose
      // folder has a key here. Asked again when the removal starts and right
      // before the key is erased (one can sync in while this tab is open).
      const secureKeyFolders = (): string[] => secureKeyFoldersForRemoval(enc,
        this.app.vault.getFiles().filter((x) => x.extension === SECURE_NOTE_EXT || x.extension === "stashatt" || x.extension === "stashkey").map((x) => x.path));
      const secureWords = (fs: readonly string[]): string =>
        `${fs.map((f) => `“${f.split("/").pop() || f}”`).join(", ")} ${fs.length === 1 ? "is a secure folder" : "are secure folders"}, and removing every key would make ${fs.length === 1 ? "its" : "their"} notes impossible to open`;
      const secureHere = secureKeyFolders();
      if (!enc.hasAnyFolderKey()) {
        new Setting(host).setName("Remove all encryption")
          .setDesc("Nothing is encrypted in this vault yet. Give a folder a password under “Per-Folder Passwords” below to start.");
      } else if (secureHere.length) {
        new Setting(host).setName("Remove all encryption")
          .setDesc(`Not available: ${secureWords(secureHere)}.`);
      } else
      new Setting(host).setName("Remove all encryption").setDesc("Decrypts everything back to plaintext and deletes every folder's password/key. If anything is still locked, you'll be offered to decrypt it (needs each folder's password) or — if a password is lost — permanently delete it. Then type the confirmation phrase.").addButton((b) => {
        // 0.641.0: parked "Unlock what's here" remainders are locked notes no
        // other copy has. "Decrypt everything" can't open them (they wait to
        // be put back) and "Delete locked content" destroys them: the window
        // says so when there are any (review round 2: a notice with no way
        // out instead of the window left a damaged copy blocking removal for
        // good; the window keeps Delete as the explicit way out).
        const parkedWords = (n: number): string => n <= 0 ? "" :
          `\n\n${n === 1 ? "1 group" : `${n} groups`} of locked notes couldn't be read when ${n === 1 ? "it was" : "they were"} unlocked and ${n === 1 ? "is" : "are"} waiting to be put back: ${n === 1 ? "it exists" : "they exist"} nowhere else, and “Decrypt everything” unlocks the rest but can't open ${n === 1 ? "it" : "them"}. “Delete locked content” destroys ${n === 1 ? "it" : "them"} too. To keep ${n === 1 ? "it" : "them"}, press Esc here, then Cancel in the window that follows, and use “Put back unread notes…” first (Per-Folder Passwords, pick the folder).`;
        // 0.647.0 (review lows): the steps that run after the click's busy
        // guard has let go (a window's answer: Decrypt everything, Delete
        // locked content, Decrypt trash, Discard trash) hold it themselves
        // until the next window is open, so the button can't start a second run.
        const whileBusy = async (f: () => Promise<void>): Promise<void> => {
          if (removalBusy) return;
          removalBusy = true;
          b.setDisabled(true);
          b.buttonEl.addClass("stashpad-btn-loading");
          try { await f(); }
          finally {
            removalBusy = false;
            b.setDisabled(false);
            b.buttonEl.removeClass("stashpad-btn-loading");
          }
        };
        const runRemoval = async (): Promise<void> => {
          // Review round 2 (pair d): a secure folder that arrived since the
          // tab was drawn (see secureKeyFolders).
          const secureNow = secureKeyFolders();
          if (secureNow.length) { new Notice(`Encryption can't be removed: ${secureWords(secureNow)}.`, 12000); this.update?.(); return; }
          // Fix review of round 2 (pair d): young pieces with no locked file
          // yet refuse the removal HERE, before anything is purged (asked
          // only at the end, "Discard trash" had already erased the trash for
          // good when it refused). Asked again before the key goes.
          const early = await leftoversForRemoval(this.plugin);
          if (early.fresh) { new Notice(freshPartsWords(early.fresh), 15000); return; }
          // 0.112.0: authoritative-but-cheap state check (in-memory index + two
          // folder listings of `_deleted/` and `.trash/`) instead of the old full
          // recursive adapter walk that took minutes.
          const state = await this.plugin.encryptionStateStrict();
          if (state.live) {
            // 0.112.7: live locked content has no plaintext copy. Offer to either
            // DECRYPT everything (needs the password) or DELETE it forever (for a
            // lost password), then re-enter the removal flow. Mirrors the trash.
            const deleteAllLocked = (): void => void (async () => {
              // Review round 2 (pair d): what's there now, shown and agreed
              // to; a lock that syncs in while this is open is kept (fix
              // review: matched by path and modified time + size, since the
              // same note locked again elsewhere lands at the same path).
              const shown = await this.plugin.lockedContentStamps();
              new ConfirmModal(this.app, "Delete all locked content forever?",
                `This PERMANENTLY destroys every locked note and folder here now (${shown.size === 1 ? "1 locked file" : `${shown.size} locked files`}) — there is NO decrypted copy and NO recovery. Only do this if you've lost the password and want to start fresh.`,
                "Delete locked content forever",
                async (del) => {
                  if (!del) return;
                  await whileBusy(async () => {
                    const n = await this.plugin.purgeAllLockedContent(shown);
                    new Notice(`Deleted ${n} locked item${n === 1 ? "" : "s"}.`);
                    await runRemoval();
                  });
                },
                "Cancel",
                // Irreversible — focus Cancel so a stray Enter (e.g. after an Esc
                // that opened this from the fork above) can't purge everything. 0.140.11
                /*dangerous*/ true).open();
            })();
            const decryptAll = async (): Promise<void> => {
              await this.plugin.unlockAllInVault(); // prompts for the password if locked
              const after = await this.plugin.encryptionStateStrict();
              if (after.live) {
                // 0.644.0: name the sealed leftovers "Decrypt everything"
                // can't clear (a split cut short) and say what to do.
                // Fourth fix review of round 2: and locked files in a folder
                // named "trash" that can't be told apart from trash (their
                // sidecar can't be read), which no decrypt clears (fifth fix
                // review: "Delete locked content" lists them now).
                const leftovers = this.plugin.lockedLeftoverWords() + (after.unsure
                  ? `${this.plugin.lockedLeftoverWords() ? " " : ""}${after.unsure === 1 ? "A locked file" : `${after.unsure} locked files`} in a folder named “trash” can't be told apart from trash (${after.unsure === 1 ? "its" : "their"} bookkeeping file is missing or unreadable; it may still be syncing), so ${after.unsure === 1 ? "it counts" : "they count"} as locked: wait for sync, move ${after.unsure === 1 ? "it" : "them"} out of that folder (listed in the developer console), or, if you don't need ${after.unsure === 1 ? "it" : "them"}, press “Remove all encryption” again and choose “Delete locked content”.`
                  : "");
                new Notice(after.liveOther
                  // 0.647.0 (review low): with a split cut short, still say that
                  // anything else still locked couldn't be decrypted.
                  ? (leftovers ? `Removal cancelled: some notes are still locked. ${leftovers} Anything else still locked couldn't be decrypted (cancelled or failed): run “Decrypt everything” again.` : "Some notes are still locked (decryption was cancelled or failed) — removal cancelled.")
                  : `Removal cancelled: locked notes are waiting to be put back (${after.parked}). Use “Put back unread notes…” (Per-Folder Passwords, pick the folder), or, if you don't need them, press “Remove all encryption” again and choose “Delete locked content”.`, leftovers ? 20000 : 12000);
                return;
              }
              await runRemoval();
            };
            // Review round 5: when parked groups are ALL that's locked,
            // "Decrypt everything" has nothing to do, so the main button is OK
            // (close and go put them back); Delete stays the way out.
            if (!state.liveOther) {
              const n = state.parked;
              new ConfirmModal(this.app, "Locked notes are waiting to be put back",
                `${n === 1 ? "1 group" : `${n} groups`} of locked notes couldn't be read when ${n === 1 ? "it was" : "they were"} unlocked and ${n === 1 ? "is" : "are"} waiting to be put back. ${n === 1 ? "It exists" : "They exist"} nowhere else, so encryption can't be removed yet.\n\n• To keep ${n === 1 ? "it" : "them"}: OK, then “Put back unread notes…” (Per-Folder Passwords, pick the folder) and unlock ${n === 1 ? "it" : "them"}.\n• Delete locked content — permanently destroy ${n === 1 ? "it" : "them"} (only if you don't need ${n === 1 ? "it" : "them"}).`,
                // Round 6: Delete is the deliberate button and OK the cancel
                // one, so Esc or a click outside keeps them (focus on OK).
                "Delete locked content",
                (del) => { if (del) deleteAllLocked(); },
                "OK",
                /*dangerous*/ true).open();
              return;
            }
            new ConfirmModal(this.app, "Encrypted notes are still locked",
              "Some notes or folders are still encrypted (locked) and have no plaintext copy. Before removing encryption:\n\n• Decrypt everything — unlock them back to normal notes (needs your password).\n• Delete locked content — permanently destroy them (only if you've lost the password)." + parkedWords(state.parked)
                // 0.644.0: a split cut short isn't cleared by Decrypt everything.
                + (this.plugin.lockedLeftoverWords() ? `\n\n${this.plugin.lockedLeftoverWords()}` : ""),
              "Decrypt everything",
              (decrypt) => { if (decrypt) void whileBusy(decryptAll); else deleteAllLocked(); },
              "Delete locked content").open();
            return;
          }
          // No password required to remove encryption. By the time we get here
          // there is nothing recoverable to protect: live locked content already
          // HARD-REFUSES removal (you must decrypt it first), and the trash has
          // been explicitly decrypted or discarded. So the "REMOVE ENCRYPTION"
          // phrase is the only gate — critically, this lets a user who has LOST
          // the password (keychain empty/zeroed) still start fresh.
          // consented: the encrypted-trash items the person chose to discard
          // (null: no choice about trash was made). 0.648.0 (review round 1):
          // the confirm-time re-check aborts if any OTHER trash item is there
          // by then (another device deleted into the trash while the dialog
          // was open): it was purged for good under a boolean "consented",
          // even after "Decrypt Trash", where the person chose to keep theirs.
          const proceedToConfirm = async (extraWarn: string, consented: ReadonlySet<string> | null): Promise<void> => {
            // 0.645.0 (D, group 1, step 6): sealed leftovers nothing could
            // open once the key is gone (old copies a split left, pieces no
            // locked note uses, bookkeeping) are listed here and go to the
            // trash with the removal. No password needed.
            // 0.685.6: settings of a deleted folder (or one that came back, and is
            // locked) that only its key can open. Said, not refused: the password
            // may be lost.
            await this.plugin.settleKeptSettings();
            const waiting = this.plugin.keptWaiting();
            const keptWords = keptWaitingWords([...waiting.values()]);
            let leftoverWords = "";
            try { leftoverWords = removalLeftoverWords(await leftoversForRemoval(this.plugin)); } catch { /* listed again at confirm */ }
            new TypeToConfirmModal(this.app, {
              title: "Remove encryption?",
              body: `This erases the encryption key for this vault. No locked notes/folders exist, so your live content is safe.${extraWarn}${keptWords}${leftoverWords} You'll need to set a new password to encrypt again later, and anything previously exported with this key stays locked to its passphrase.`,
              phrase: "REMOVE ENCRYPTION",
              confirmText: "Remove encryption",
              onConfirm: async () => {
                // Re-check authoritatively at confirm time — a lock or encrypt-
                // delete could have synced in while the modal sat open.
                const now = await this.plugin.encryptionStateStrict();
                if (now.live) {
                  new Notice(now.liveOther
                    ? "Locked notes appeared while this dialog was open — removal cancelled. Decrypt everything first."
                    : "Locked notes waiting to be put back appeared while this dialog was open — removal cancelled. Press “Remove all encryption” again to see what to do.", 10000);
                  return;
                }
                const trashNow = now.trash ? await this.plugin.listDeletedTrash() : [];
                // No choice about trash was made (null): ANY encrypted trash
                // cancels, also one only in Obsidian's `.trash` (counted by
                // the state check, not listed by listDeletedTrash).
                if ((now.trash && !consented) || trashNow.some((it) => !consented?.has(it.blob))) {
                  new Notice("Encrypted trash appeared while this dialog was open — removal cancelled. Re-open Remove encryption to handle it.", 10000);
                  return;
                }
                // 0.648.0 (review round 1): nor while another device is splitting
                // a folder (its split writes with a key this would erase).
                const lr = await leftoversForRemoval(this.plugin);
                if (lr.busy) {
                  new Notice("Another device is splitting a folder's locked notes right now — removal cancelled. Try again once it has finished.", 10000);
                  return;
                }
                // Review round 2 (pair d): nor while pieces wait for the
                // locked file that opens them.
                if (lr.fresh) { new Notice(freshPartsWords(lr.fresh), 15000); return; }
                // Discard path: actually DELETE the encrypted-trash blobs now, so
                // removal doesn't leave orphaned, forever-unreadable files behind.
                // Only the ones the person chose to discard (checked just above).
                let purgeFailed = 0;
                for (const it of trashNow) if (!(await this.plugin.purgeDeletedAt(it.blob))) purgeFailed++;
                // Fix review: a trash item that couldn't be deleted stops the
                // removal here, with the real reason (the last check below
                // would otherwise call it "arrived just now", every time).
                if (purgeFailed) {
                  new Notice(`${purgeFailed} encrypted trash item${purgeFailed === 1 ? "" : "s"} couldn't be deleted, so encryption wasn't removed (the key is kept). Try again, or delete ${purgeFailed === 1 ? "it" : "them"} from the encrypted trash first.`, 12000);
                  return;
                }
                // (0.617.1: secure-folder markers are deliberately NOT cleared
                // here. They are inert without their key, and clearing them is
                // unsafe: Obsidian Sync never copies the hidden `.stashkey`, so
                // another device can keep the key while the cleared marker syncs
                // to it, turning that folder into an unmarked key (fifth blind
                // review). createSecureFolder asks before replacing a leftover.)
                // 0.645.0: the sealed leftovers go to the trash BEFORE the key
                // (listed again now: the trash purge above freed parts its
                // groups named). Failures don't stop the removal: what stays
                // can't be opened by anyone once the key is gone.
                const lo = await trashLeftoversForRemoval(this.plugin);
                if (lo.busy) {
                  new Notice("Another device started splitting a folder's locked notes just now — removal cancelled before the key was erased. Try again once it has finished.", 12000);
                  return;
                }
                if (lo.fresh) { new Notice(freshPartsWords(lo.fresh), 15000); return; }
                // 0.648.0 (review round 1): one last look right before the key
                // goes: the purge and the leftovers step read every locked file
                // (whole, on a phone), long enough for a lock or an encrypted
                // delete to arrive by sync, and erasing the key would make it
                // unreadable for good.
                const last = await this.plugin.encryptionStateStrict();
                // Fix review: trash counts here only if it's NEW since the
                // check at the top of this confirm (anything listed now, or
                // any trash at all when there was none then). An encrypted
                // file at the top of Obsidian's `.trash` that was already
                // there (counted by the state check, never listed or purged
                // by the discard) blocked "Discard trash" on every try.
                const trashArrived = (last.trash && !now.trash) || (last.trash && (await this.plugin.listDeletedTrash()).length > 0);
                if (last.live || trashArrived) {
                  new Notice("Locked notes or encrypted trash arrived just now — removal cancelled before the key was erased. Start the removal again to see what to do.", 12000);
                  return;
                }
                // Review round 2 (pair d): and no secure folder (a key that
                // opens secure notes) arrived while the window was open.
                // Fix review of round 2 (pair d): asked INSIDE clear(), once
                // its key walk is done and against the folders it then erases
                // (asked out here, a walk finishing in clear() published a
                // secure folder's key after the check and it was erased).
                const draftKeys = this.plugin.folderKeyIds();
                const history = await this.plugin.draftHistory.takeOut();   // 0.721.0: readable again below
                await this.plugin.settleKeptSettings();   // 0.685.5: what can be put back is, while the keys are there
                const cleared = await enc.clear(() => {
                  const s = secureKeyFolders();
                  // 0.685.1: unsent text only these keys can open.
                  const d = this.plugin.lockedDraftCount();
                  if (d) return `Removal cancelled before the key was erased: ${d} unsent draft${d === 1 ? " is" : "s are"} still locked. Unlock or discard ${d === 1 ? "it" : "them"} in the Drafts window first.`;
                  const h = this.plugin.draftHistory.lockedNow();
                  if (h) return `Removal cancelled before the key was erased: ${h} draft history ${h === 1 ? "entry is" : "entries are"} still locked. Unlock or delete ${h === 1 ? "it" : "them"} with the “Show draft history” command first.`;
                  if (s.length) return `Removal cancelled before the key was erased: ${secureWords(s)}.`;
                  // 0.685.6: more of those settings than the person was told about.
                  return [...this.plugin.keptWaiting().keys()].some((k) => !waiting.has(k))
                    ? "Removal cancelled before the key was erased: another folder's colour names, templates or saved views turned out to need it. Start the removal again to see which." : null;
                });
                if ("refused" in cleared) { new Notice(cleared.refused, 12000); this.update?.(); return; }
                await this.plugin.draftHistory.putBack(history).catch(() => { /* logged */ });
                await this.plugin.draftsReadable(draftKeys);   // 0.685.1: in the file they're still encrypted with those keys
                // Confirming review of round 2: a key that replaced the checked
                // one meanwhile is kept, and said.
                const k = cleared.kept;
                // Confirming review 4: the cause isn't always another device.
                const keptWords = k.length ? ` ${k.length} folder key${k.length === 1 ? " was" : "s were"} kept: ${k.map((f) => `“${f}”`).join(", ")} (changed while removing, still syncing, or in use by another app). Check Settings → Encryption.` : "";
                // Confirming review 10: not "removed" when every key was kept.
                const head = k.length && !cleared.removed ? "No folder key was removed." : "Encryption removed.";
                new Notice(`${head}${keptWords}${lo.moved ? ` ${lo.moved} leftover encrypted item${lo.moved === 1 ? "" : "s"} (files and folders of pieces) went to the trash.` : ""}${lo.failed ? ` ${lo.failed} couldn't be moved and stay where they are${k.length ? "" : " (nothing can open them now)"}.` : ""}`, lo.failed || k.length ? 12000 : undefined);
                this.update?.();
              },
            }).open();
          };

          if (state.trash) {
            // Encrypted trash exists but no live locked content. Removing the key
            // makes the trash permanently unreadable. Fork: Decrypt Trash (CTA,
            // recommended — restores them to their folders) vs Discard trash
            // (→ a second Cancel/Confirm step before anything is lost). Esc on
            // this modal routes to the Discard confirm, which is cancelable.
            const decryptThenRemove = (): Promise<void> => whileBusy(async () => {
              const n = await this.plugin.restoreAllTrash();
              // Authoritative re-check — restore removes blobs via raw adapter
              // (no vault event), so confirm `_deleted/` is actually empty.
              if ((await this.plugin.encryptionStateStrict()).trash) {
                new Notice("Some encrypted-trash items couldn't be decrypted — removal cancelled. Check the trash tab and try again.", 10000);
                return;
              }
              // 0.648.0: nothing consented: any trash at confirm cancels.
              // Fix review 2: null, not an empty Set (an empty Set is truthy,
              // so `now.trash && !consented` never fired and an encrypted file
              // arriving at the top of Obsidian's `.trash`, counted by the state
              // check but never listed, was lost with the key). The check above
              // already refused leftover trash, so any trash at confirm is new.
              await proceedToConfirm(n > 0 ? ` (${n} trash item${n === 1 ? "" : "s"} were decrypted back to their folders.)` : "", null);
            });
            const confirmDiscard = (): void => {
              new ConfirmModal(this.app, "Discard encrypted trash?",
                "The encrypted-trash items will be PERMANENTLY lost the moment the key is erased — there is no recovery. Continue?",
                "Confirm",
                // 0.648.0: the items there now are the ones being discarded.
                (discard) => { if (discard) void whileBusy(async () => proceedToConfirm(" ⚠️ The encrypted trash is being permanently discarded.", new Set((await this.plugin.listDeletedTrash()).map((it) => it.blob)))); },
                "Cancel",
                // Esc on the fork above routes here — focus Cancel so a reflex
                // Enter can't confirm the permanent discard. 0.140.11
                /*dangerous*/ true).open();
            };
            new ConfirmModal(this.app, "Encrypted notes in the trash",
              "There are encrypted, deleted notes in the trash. Removing encryption makes them PERMANENTLY unreadable.\n\n• Decrypt Trash — restore them to their original folders first (recommended).\n• Discard trash — let them be permanently erased with the key.",
              "Decrypt Trash",
              (decrypt) => { if (decrypt) void decryptThenRemove(); else confirmDiscard(); },
              "Discard trash").open();
            return;
          }
          // Nothing encrypted at all → clean removal. Awaited (blind review,
          // 0.645.0): the confirm now scans for leftovers first, and the busy
          // guard must hold until its window is open.
          await proceedToConfirm("", null);
        };
        // 0.136.0: loading button — the state check can take a while on slow
        // (network) drives, and spam-clicks used to queue several removal runs
        // (each spawning its own "delete encrypted contents" modal). While the
        // check runs the button dims with a loading bar and SWALLOWS clicks.
        let removalBusy = false;
        b.setButtonText("Remove…").onClick(async () => {
          if (removalBusy) return;
          removalBusy = true;
          b.setDisabled(true);
          b.buttonEl.addClass("stashpad-btn-loading");
          try { await runRemoval(); }
          finally {
            removalBusy = false;
            b.setDisabled(false);
            b.buttonEl.removeClass("stashpad-btn-loading");
          }
        });
        b.buttonEl.addClass("mod-warning");
      });

      // Phase 5: retire the LEGACY central keyfile. Encryption is per-folder now; the
      // old `.stashpad/keys.json` is just a read-only backup. Retiring PARKS it
      // (reversible, KEEPS a recoverable backup); a separate hard-wipe permanently
      // deletes all old key material for users who want a clean removal (finding #1).
      const hardWipe = (): void => {
        new TypeToConfirmModal(this.app, {
          title: "Permanently delete the old key material?",
          body: "This PERMANENTLY deletes the old central keyfile (.stashpad/keys.json), its _keys/ backups, and any retired-keyfile backups — with NO copy kept and NO way to recover them. It does NOT touch your per-folder passwords or currently-encrypted content (use “Remove all encryption” above for those). Only do this if you're sure you'll never need the old key material back.",
          phrase: "DELETE KEY MATERIAL",
          confirmText: "Permanently delete",
          onConfirm: async () => {
            // 0.211.3: the wipe now REFUSES when a folder's key still lives only in
            // the old keyfile. Surface that refusal — without the catch it would be an
            // unhandled rejection and the user would see nothing happen at all, having
            // just typed a confirmation phrase.
            try {
              const n = await enc.wipeLegacyKeyMaterial();
              new Notice(n > 0 ? `Permanently deleted the old key material (${n} item${n === 1 ? "" : "s"}). Not recoverable.` : "No old key material found to delete.", 9000);
              this.update?.();
            } catch (e) { notify((e as Error).message, 12000); }
          },
        }).open();
      };
      if (enc.hasLegacyKeyfile()) {
        new Setting(host).setName("Retire the old encryption keyfile")
          .setDesc("This vault still has the old central keyfile (.stashpad/keys.json), kept only as a read-only backup now that encryption is per-folder. “Retire” MOVES it and its _keys/ backups into .stashpad/retired-keyfile-<date>/ — reversible, and a recoverable copy is KEPT (nothing is deleted). “Permanently delete” instead removes all old key material with no backup. Retire is blocked if any folder's key still lives only in the old keyfile.")
          .addButton((b) => b.setButtonText("Retire (keep backup)").onClick(async () => {
            try {
              const n = await enc.retireLegacyKeyfile();
              new Notice(`Retired the old keyfile — ${n} file${n === 1 ? "" : "s"} moved into .stashpad/retired-keyfile-… Reversible; a copy is kept.`, 9000);
              this.update?.();
            } catch (e) { notify((e as Error).message, 12000); }
          }))
          .addButton((b) => { b.setButtonText("Permanently delete…").onClick(hardWipe); b.buttonEl.addClass("mod-warning"); });
      } else if (enc.hasRecoverableKeyMaterial()) {
        // No live keyfile, but a prior retire left recoverable backups on disk — let
        // the user finish the job with a clean, permanent removal.
        new Setting(host).setName("Delete retired keyfile backups")
          .setDesc("The old keyfile was retired, but a recoverable backup is still on disk (.stashpad/retired-keyfile-… / _keys/). Permanently delete it if you no longer want it recoverable. Doesn't touch your per-folder passwords or encrypted content.")
          .addButton((b) => { b.setButtonText("Permanently delete…").onClick(hardWipe); b.buttonEl.addClass("mod-warning"); });
      }

      // (0.143.0: vault-wide setup/unlock/change-device/shared-password/collaborator
      // UI is gone — encryption is strictly per-folder. Share a folder by handing
      // over its folder password out-of-band.)
    }, ["encryption", "encrypt", "password", "passphrase", "lock", "unlock", "key", "security", "private", "folder", "share", "keyfile", "retire", "lockable", "lockable folder", "encrypted folder", "per-folder encryption"]));

    items.push(this.headingDef("Encrypted-note defaults", "Global defaults for previously-encrypted notes. Each lockable folder's lock, archive and trash options live under “Per-Folder Passwords” below."));
    // (0.143.0: the vault-wide "Encrypt items sent to trash" / "Encrypt trash
    // filenames" toggles are gone — encryption is per-folder, so trash encryption
    // is set per folder under "Per-Folder Passwords" (the "Encrypt trashed notes"
    // option). There is no vault key to encrypt a keyless folder's trash under.)
    // 0.138.0: re-encrypt sweep nudge (default OFF). Never auto-encrypts —
    // the Notice just carries a Review button into the watchlist view.
    items.push(this.renderDef("Remind me about unlocked encrypted notes", "On startup, if notes that WERE encrypted are still sitting plaintext (you unlocked them, or restored them from the trash), show a notice with a Review button that opens the “Previously encrypted” view. Nothing is ever re-encrypted automatically.", (s) =>
      s.addToggle((t) => t.setValue(this.plugin.settings.reEncryptNudge ?? false).onChange(async (v) => {
        this.plugin.settings.reEncryptNudge = v; await this.plugin.saveSettings();
      })), ["remind", "nudge", "re-encrypt", "watchlist", "unlocked", "sweep"]));
    items.push(this.renderDef("Auto re-encrypt after idle minutes (global)", "0 = OFF (default). After an unlocked, previously-encrypted note sits idle this long, Stashpad shows a “Re-encrypting in 10s… [Keep unlocked]” countdown you can cancel, then re-locks it. It NEVER re-encrypts a note you have open in an editor. Set per-folder overrides under “Per-Folder Passwords”; per-note in the “Previously encrypted” view.", (s) =>
      s.addText((t) => t.setValue(String(this.plugin.settings.reEncryptAfterMin ?? 0)).onChange(async (v) => {
        { const n = Number(v.trim()); if (v.trim() === "") this.plugin.settings.reEncryptAfterMin = 0; else if (Number.isFinite(n) && n >= 0) this.plugin.settings.reEncryptAfterMin = Math.floor(n); else { t.setValue(String(this.plugin.settings.reEncryptAfterMin ?? 0)); return; } await this.plugin.saveSettings(); }
      })), ["auto", "re-encrypt", "idle", "timer", "peek", "lock"]));
    // (0.135.0: "Auto-lock after idle minutes" removed — the surprise
    // key-forgetting caused more confusion than protection.)
    // (0.137.1: the global "Follow Obsidian's trash setting" and "Hide titles
    // of locked notes" options are gone — trash handling and filename-hiding
    // are per-folder now ("Per-Folder Passwords" below). Whether a title is
    // hidden is decided AT LOCK TIME by the folder's hide-filenames prefs and
    // stored in the placeholder, so display simply follows the stored title.)

    // (0.136.0: the global "Archive" section is gone — every folder owns an
    // `archive/` subfolder now; "Move selection to archive" always targets the
    // current folder's own archive. Per-folder encryption of archived notes
    // lives under "Per-Folder Passwords" below.)
    items.push(this.headingDef("Archive", "Every folder has its own “archive” subfolder: “Move selection to archive” tucks notes into it, archived notes drop out of search, and everything shows up in the aggregated Archived view. Whether a folder's archive is encrypted is set per folder under “Per-Folder Passwords” below (“Encrypt archived notes”)."));

    // ---- Per-folder passwords (per-folder overhaul) — below the global settings ----
    items.push(this.sectionDef("Per-Folder Passwords", "Give a folder its own password (a separate key) to make it a lockable folder, so you can share just that folder with collaborators. A secure folder's password and key are managed here too (new ones are made from the folder picker). A folder without a password of its own, or a parent folder's, isn't encrypted.", (host) => {
      this.renderPerFolderEncryption(host);
    }, ["folder", "per-folder", "password", "encrypt", "key", "share", "collaborator", "archive", "unlock", "lock", "lockable", "lockable folder", "encrypted folder", "secure folder"]));

    return items;
  }

  /** 0.94.1: Hotkeys tab as declarative items — ONE searchable entry per
   *  command (so native settings search finds e.g. "toggle complete" or
   *  "command palette" by name). Each renders the existing binding row. */
  private hotkeyItems(): SettingDefinitionItem[] {
    const intro: SettingDefinitionItem = {
      name: "Hotkeys",
      desc: "Each command has up to two slots. Click a slot and press a key (or chord) to bind it; press Backspace (delete on Mac) to cancel without binding; or click ✕ to clear an existing binding. A ↺ icon appears on any slot that differs from its shipped default — click it to revert that slot. When both slots are set, the pill on the right decides which one is active.",
      searchable: false,
    };
    const rows = COMMAND_META.map((meta) => ({
      name: meta.label,
      desc: meta.desc,
      aliases: ["hotkey", "shortcut", "keybind", "binding", "key"],
      render: (s: Setting) => this.renderBindingRow(s, meta),
    }));
    this.plugin.trace("settings:hotkey-items", { rows: rows.length });
    return [intro, ...rows];
  }

  /** 0.268.7 diagnostic: the Hotkeys page is by far the heaviest — one row per
   *  command, each building a segmented control, two inputs and four buttons.
   *  Rows render one at a time, so the interesting number is the TOTAL for the
   *  page, not any single row. Accumulate and emit one line once the synchronous
   *  render burst finishes, so a slow page costs one trace line rather than 58.
   *
   *  This is what separates the two candidate causes of a frozen window: a
   *  single large `ms` here means the page itself is slow to build, whereas a
   *  small `ms` repeated many times means something is re-rendering it in a
   *  loop and the render cost is incidental. */
  private itemRenderMs = new Map<string, number>();
  private itemRenderRows = new Map<string, number>();
  private itemRenderFlush: number | null = null;

  private noteItemRender(page: string, ms: number): void {
    // Mark the START of a burst as its own line. If the window hangs partway
    // through, the flush below never runs — so a "begin" with no matching
    // "settings:item-render" after it is the finding, not a gap in the data.
    if (this.itemRenderFlush === null) this.plugin.trace("settings:item-render-begin");
    this.itemRenderMs.set(page, (this.itemRenderMs.get(page) ?? 0) + ms);
    this.itemRenderRows.set(page, (this.itemRenderRows.get(page) ?? 0) + 1);
    if (this.itemRenderFlush !== null) return;
    this.itemRenderFlush = window.setTimeout(() => {
      this.itemRenderFlush = null;
      // Slowest page first: with every section covered, the ordering is the
      // answer to "which one is expensive" without reading the whole line.
      const rows = [...this.itemRenderMs.entries()].sort((a, b) => b[1] - a[1]);
      for (const [page, total] of rows) {
        this.plugin.trace("settings:item-render", {
          page,
          rows: this.itemRenderRows.get(page) ?? 0,
          ms: Math.round(total),
        });
      }
      this.itemRenderMs.clear();
      this.itemRenderRows.clear();
    }, 0);
  }

  /** 0.71.0: JD Index Builder settings section.
   *
   *  Generates a nested Index.md from notes whose basenames start with
   *  a dotted prefix — pure JD ("11.01 Driver's license") or any
   *  alphanumeric dotted scheme ("animal.duck.yellow Eggs"). Never
   *  modifies anything but the Index file; non-indexed notes are
   *  recorded inside the index itself so the user can see what didn't
   *  match. */
  private renderJdIndexSection(containerEl: HTMLElement): void {
    const header = new Setting(containerEl).setName("JD Index Builder").setHeading();
    header.settingEl.id = "stashpad-jd-index-section";
    // 0.121.2: render the description into a .stashpad-settings-section host so
    // it picks up the standard 14px inset (a bare <p> on containerEl sits flush
    // against the modal edge — it's not a Setting row and not a section child).
    const blurb = containerEl.createDiv({ cls: "stashpad-settings-section" })
      .createEl("p", { cls: "setting-item-description" });
    // 0.121.4: built with safe DOM helpers instead of innerHTML (the Obsidian
    // store linter flags raw HTML strings). Same rendered output: <br> breaks,
    // <strong> command names, <code> prefix examples.
    blurb.appendText("Builds a Johnny-Decimal-style index inside a designated Stashpad folder. Two commands:");
    blurb.createEl("br");
    blurb.createEl("strong", { text: "Preview" });
    blurb.appendText(" overwrites the designated folder’s HOME note body with the would-be hierarchy + everything that didn’t match. Frontmatter is preserved; everything below it is replaced.");
    blurb.createEl("br");
    blurb.createEl("strong", { text: "Build" });
    blurb.appendText(" creates an actual hierarchy of Stashpad notes (one per prefix), with child→parent relationships matching the dotted segments.");
    blurb.createEl("br");
    blurb.appendText("Matches strict prefixes only: all-digits (");
    blurb.createEl("code", { text: "10 Life" });
    blurb.appendText(") or alphanumeric-with-dots (");
    blurb.createEl("code", { text: "1.2 Family" });
    blurb.appendText(", ");
    blurb.createEl("code", { text: "animal.duck.yellow Eggs" });
    blurb.appendText("). Mixed schemes sort numbers first, then alphabetically.");

    const stashpadFolders = this.plugin.discoverStashpadFolders();

    new Setting(containerEl)
      .setName("Scope")
      .setDesc("Scan the whole vault, or restrict to a single folder + its descendants.")
      .addDropdown((d) => {
        d.addOption("vault", "Entire vault");
        d.addOption("folder", "Single folder");
        d.setValue(this.plugin.settings.jdIndexScope ?? "vault");
        d.onChange(async (v) => {
          this.plugin.settings.jdIndexScope = (v === "folder" ? "folder" : "vault");
          await this.plugin.saveSettings();
          this.refresh();
        });
      });

    if ((this.plugin.settings.jdIndexScope ?? "vault") === "folder") {
      new Setting(containerEl)
        .setName("Scope folder")
        .setDesc("Vault-relative path. Leave empty to fall back to the entire vault.")
        .addText((t) => {
          new FolderSuggest(this.app, t.inputEl);
          t.setPlaceholder("Path/To/Folder");
          t.setValue(this.plugin.settings.jdIndexScopeFolder ?? "");
          saveOnLeave(t.inputEl, () => {
            this.plugin.settings.jdIndexScopeFolder = t.getValue().trim().replace(/^\/+|\/+$/g, "");
            return this.plugin.saveSettings();
          });
        });
    }

    new Setting(containerEl)
      .setName("Include Stashpad folders in scan")
      .setDesc("By default, notes inside any known Stashpad folder are excluded — the index destination shouldn't index itself, and other Stashpad folders are usually already organized. Toggle on if you want them included anyway.")
      .addToggle((t) => {
        t.setValue(this.plugin.settings.jdIndexIncludeStashpadFolders === true);
        t.onChange(async (v) => {
          this.plugin.settings.jdIndexIncludeStashpadFolders = v;
          await this.plugin.saveSettings();
          this.refresh(); // refresh preview counts
        });
      });

    new Setting(containerEl)
      .setName("Designated Stashpad folder for Index")
      .setDesc("Required. Must be a Stashpad folder. The index hierarchy is built here. New notes are created; nothing is deleted.")
      .addText((t) => {
        new FolderSuggest(this.app, t.inputEl);
        t.setPlaceholder(stashpadFolders[0] ?? "(pick a Stashpad folder)");
        t.setValue(this.plugin.settings.jdIndexStashpadFolder ?? "");
        saveOnLeave(t.inputEl, () => {
          this.plugin.settings.jdIndexStashpadFolder = t.getValue().trim().replace(/^\/+|\/+$/g, "");
          return this.plugin.saveSettings();
        });
      });

    new Setting(containerEl)
      .setName("Sort")
      .setDesc("Order of entries within the same depth. Natural: numbers first then alphabetical (recommended). Created: by source file's creation time — handy when prefixes are word-only and don't carry ordering.")
      .addDropdown((d) => {
        d.addOption("natural", "Natural (numeric → alphabetical)");
        d.addOption("created", "By creation time");
        d.setValue(this.plugin.settings.jdIndexSort ?? "natural");
        d.onChange(async (v) => {
          this.plugin.settings.jdIndexSort = (v === "created" ? "created" : "natural");
          await this.plugin.saveSettings();
        });
      });

    // Preview line: shows current counts before building.
    const scan = scanForJdNotes(this.app, this.plugin, this.plugin.settings);
    const previewEl = containerEl.createDiv({ cls: "stashpad-settings-section" })
      .createEl("p", { cls: "setting-item-description" });
    const skippedSuffix = scan.skippedStashpadNotes.length > 0
      ? ` (${scan.skippedStashpadNotes.length} Stashpad-folder note${scan.skippedStashpadNotes.length === 1 ? "" : "s"} excluded by default)`
      : "";
    previewEl.setText(
      `Preview: ${scan.indexed.length} note${scan.indexed.length === 1 ? "" : "s"} would be indexed, ` +
      `${scan.nonIndex.length} would NOT be indexed${skippedSuffix}.`,
    );

    new Setting(containerEl)
      .setName("Actions")
      .setClass("stashpad-jd-actions")
      .setDesc("Preview aggressively overwrites the designated folder's HOME note body (frontmatter preserved). Build creates Stashpad notes (existing notes with the same jdPrefix are updated, not duplicated).")
      .addButton((b) => {
        b.setButtonText("Preview");
        b.setTooltip("Overwrites the designated Stashpad folder's HOME note body with the preview.");
        b.onClick(async () => {
          try {
            const result = await buildJdIndexPreview(this.app, this.plugin, this.plugin.settings);
            if (result.error === "no-dest") {
              new Notice("Set a Designated Stashpad folder for Index first.", 5000);
              return;
            }
            if (result.error === "no-home") {
              new Notice(
                `"${this.plugin.settings.jdIndexStashpadFolder}" doesn't have a Stashpad home note. Open the folder in Stashpad first (it creates one automatically).`,
                7000,
              );
              return;
            }
            buildJdPreviewNotice(this.app, result);
            this.refresh();
          } catch (err) {
            console.error("[stashpad] preview failed", err);
            notify(`Preview failed: ${String((err as Error)?.message ?? err)}`, 8000);
          }
        });
      })
      .addButton((b) => {
        b.setButtonText("Build Stashpad notes");
        b.setCta();
        b.setTooltip("Create the Stashpad-note hierarchy. Existing notes with matching jdPrefix are updated.");
        b.onClick(() => {
          const dest = (this.plugin.settings.jdIndexStashpadFolder ?? "").trim().replace(/^\/+|\/+$/g, "");
          if (!dest) {
            new Notice("Set a Designated Stashpad folder for Index first.", 5000);
            return;
          }
          // 0.71.3: confirm via the JdBuildConfirmModal so first-time
          // users get a "Preview first?" affordance (with a button that
          // runs preview inline) and large builds get a sterner warning.
          const modal = new JdBuildConfirmModal(
            this.app,
            this.plugin,
            this.plugin.settings,
            scan.indexed.length,
            async () => {
              try {
                const result = await buildJdIndexNotes(this.app, this.plugin, this.plugin.settings);
                if (result.error === "no-dest") {
                  new Notice("Set a Designated Stashpad folder for Index first.", 5000);
                  return;
                }
                if (result.error === "dest-not-stashpad") {
                  new Notice(
                    `"${result.destFolder}" isn't a known Stashpad folder. Pick a real Stashpad folder (or create one first).`,
                    7000,
                  );
                  return;
                }
                this.plugin.settings.jdIndexHasBuilt = true;
                await this.plugin.saveSettings();
                new Notice(
                  `Built: ${result.created} created, ${result.updated} updated, ${result.skipped} skipped → ${result.destFolder}`,
                  6000,
                );
                this.refresh();
              } catch (err) {
                console.error("[stashpad] build failed", err);
                notify(`Build failed: ${String((err as Error)?.message ?? err)}`, 8000);
              }
            },
          );
          modal.open();
        });
      })
      .addButton((b) => {
        b.setButtonText(`Reveal in ${osFileManagerName()}`);
        b.setTooltip("Open the designated Stashpad folder in your OS file browser.");
        b.onClick(async () => {
          const dest = (this.plugin.settings.jdIndexStashpadFolder ?? "").trim().replace(/^\/+|\/+$/g, "");
          if (!dest) { new Notice("Set a Designated Stashpad folder for Index first.", 5000); return; }
          const af = this.app.vault.getAbstractFileByPath(dest);
          if (!af) {
            new Notice(`Folder "${dest}" doesn't exist yet.`, 5000);
            return;
          }
          try {
            const basePath = (this.app.vault.adapter as { basePath?: string }).basePath;
            if (basePath) {
              const { shell } = (window as Window & typeof globalThis & { require?: (m: string) => { shell?: { openPath?: (p: string) => unknown } } }).require?.("electron") ?? {};
              const fullPath = `${basePath}/${dest}`;
              shell?.openPath?.(fullPath);
            } else {
              new Notice("Reveal in file system not supported on this platform.", 4000);
            }
          } catch (err) {
            notify(`Couldn't open folder: ${String((err as Error)?.message ?? err)}`, 5000);
          }
        });
      });
  }

  /** One Stashpad-folder row in the cross-Stashpad scope list. */
  /** Section: per-Stashpad color aliases.
   *    "Color Aliases per Stashpad" Setting w/ dropdown
   *    blurb paragraph
   *    list of [swatch | hex | alias text input] rows
   */
  private renderColorAliasesSection(parent: HTMLElement): void {
    // 0.632.0: secure folders aren't listed. Their colours live in each note's
    // sealed header, and an alias typed here would be saved in plain settings
    // (synced), so nothing about a secure folder's colours is kept here.
    // "Recolor across all Stashpads" still reaches the open ones.
    const stashpads = this.plugin.plainStashpadFolders();
    const secureCount = this.plugin.discoverStashpadFolders().length - stashpads.length;
    if (stashpads.length === 0) {
      new Setting(parent)
        .setName("Color aliases per Stashpad")
        .setDesc(secureCount > 0
          ? "Secure folders don't have color aliases (they'd be saved unencrypted in settings). Create a normal Stashpad to use them."
          : "No Stashpads discovered yet — create one above first.");
      return;
    }

    // Default the picker to the active view's folder when there is one,
    // otherwise the first discovered folder.
    let chosen = (() => {
      const active = (getActiveView() as { noteFolder?: unknown } | null)?.noteFolder as string | undefined;
      if (active && stashpads.includes(active)) return active;
      return stashpads[0];
    })();

    new Setting(parent)
      .setName("Color aliases per Stashpad")
      .setDesc("Which Stashpad's colors to label.")
      .addDropdown((dd) => {
        for (const f of stashpads) dd.addOption(f, f);
        dd.setValue(chosen);
        dd.onChange((v) => { chosen = v; renderRows(); });
      });

    parent.createEl("p", {
      cls: "setting-item-description",
      text: "Give each per-note color a friendly name. Filters and pickers display the alias instead of the hex code; the underlying color stays the same. The same hex in two Stashpads can have different aliases.",
    });

    // 0.238.0: scope for the swatch-click bulk recolour. Off by default —
    // rewriting every note of a colour across the whole vault should be
    // deliberate, not something you discover after doing it.
    new Setting(parent)
      .setName("Recolor across all Stashpads")
      .setDesc("When you click a color swatch below to recolor, apply it to EVERY Stashpad instead of just the one selected above. Colors usually mean the same thing everywhere, so this is for \u201cchange every red note to orange\u201d. Secure folders that are open are recolored too (undo it from that folder's tab); locked ones are left as they are. Off by default.")
      .addToggle((t) => t
        .setValue(this.plugin.settings.bulkRecolorAllFolders)
        .onChange(async (v) => {
          this.plugin.settings.bulkRecolorAllFolders = v;
          await this.plugin.saveSettings();
        }));

    const list = parent.createDiv({ cls: "stashpad-color-aliases-list" });

    const renderRows = (): void => {
      list.empty();
      // Union of (colors currently in use) ∪ (hexes with stored aliases).
      // Used entries show their note count; aliased-only entries show
      // "unused". Sorted by used-count desc, then alphabetic.
      const used = this.plugin.collectColorsInFolder(chosen);
      const usedMap = new Map(used.map((c) => [c.hex, c.count]));
      const aliasMap = this.plugin.settings.colorAliases?.[chosen.replace(/\/+$/, "")] ?? {};
      const allHexes = new Set<string>([...usedMap.keys(), ...Object.keys(aliasMap)]);
      if (allHexes.size === 0) {
        list.createEl("p", {
          cls: "setting-item-description",
          text: `No colors used or aliased in "${chosen}" yet. Set a per-note color (Shift+: or right-click → Set color) and it'll appear here.`,
        });
        return;
      }
      const rows = [...allHexes].map((hex) => ({
        hex,
        count: usedMap.get(hex) ?? 0,
      }));
      rows.sort((a, b) => b.count - a.count || a.hex.localeCompare(b.hex));
      for (const r of rows) this.renderColorAliasRow(list, chosen, r.hex, r.count, renderRows);
    };
    renderRows();
  }

  /** Section: per-Stashpad note template. Lets the user pick a markdown
   *  file whose frontmatter (and optional body) is layered onto every
   *  new note created in that Stashpad. Auto-managed fields
   *  (id/parent/created/attachments) always win, so the template should
   *  only carry the "extras" you want defaulted (color, tags, custom
   *  properties). The body, if present, is appended to the user-typed
   *  body — or substituted into a `{{body}}` token if you include one. */
  /** Section: multiplayer / authorship. Single text input for the
   *  display name + three footer-row toggles + a read-only author id
   *  (auto-assigned on first save so two coworkers named "Jane" get
   *  unique links). The id never changes once set, so already-stamped
   *  notes keep referring to the right person even if they rename
   *  themselves later. */
  /** 0.99.15: Authorship tab decomposed for native settings search — static
   *  fields as per-setting renderDefs; the dynamic "folders worked in" + "known
   *  authors" lists as sectionDefs (rendered fresh at display). */
  private authorshipItems(): SettingDefinitionItem[] {
    const items: SettingDefinitionItem[] = [];
    items.push(this.renderDef("Author name",
      "Your display name. Used in the note footer + as the author/contributor link target. Leave blank to opt out (notes won't be stamped).",
      (s) => s.addText((t) => {
        // Baseline the name at field creation so commit can log a SINGLE
        // rename event (from this baseline → the final value) instead of one
        // per keystroke. saveSettings records the registry name silently
        // (0.497.0); the commit below owns the rename-history entry.
        let priorName = this.plugin.settings.authorName;
        t.setValue(this.plugin.settings.authorName).onChange(async (v) => {
          // Persist the name per keystroke (cheap) so it's saved even if the
          // settings close before blur — but DON'T run the vault-wide stub
          // rename here: syncAuthorFilesToName renamed every _authors stub to
          // each intermediate ("j-…", "ja-…") and logged junk into the rename
          // history. Defer it to commit (blur/Enter). 0.140.11
          this.plugin.settings.authorName = v.trim();
          if (this.plugin.settings.authorName && !this.plugin.settings.authorId) this.plugin.settings.authorId = newId();
          await this.plugin.saveSettings();
        });
        const commit = () => {
          const cur = this.plugin.settings.authorName;
          if (cur && priorName && cur !== priorName) {
            this.plugin.authorRegistry.noteRename(this.plugin.settings.authorId, priorName, cur);
          }
          priorName = cur;
          void this.plugin.syncAuthorFilesToName();
        };
        t.inputEl.addEventListener("blur", commit);
        t.inputEl.addEventListener("keydown", (e) => { if ((e).key === "Enter") commit(); });
      }), ["author", "name", "identity", "stamp"]));
    items.push(this.renderDef("Author id (auto-assigned)",
      "Stable id appended to your name on links so coworkers with the same name don't collide. Generated once; changing or clearing your name keeps it. To get a new one, use “New identity” below.",
      (s) => s.addText((t) => t.setValue(this.plugin.settings.authorId).setDisabled(true)), ["author", "id"]));
    items.push(this.renderDef("Switch identity",
      "Editing the name above RENAMES you (keeps your id, updates your notes). To become a DIFFERENT author instead — e.g. after cloning a coworker's config folder — use these. Neither rewrites existing notes; they only change who you're stamped as going forward.",
      (s) => {
        s.addButton((b) => b.setButtonText("New identity…").onClick(() => this.plugin.promptNewIdentity(() => this.refresh())));
        s.addButton((b) => b.setButtonText("Adopt existing…").onClick(() => this.plugin.promptAdoptIdentity(() => this.refresh())));
      }, ["identity", "switch", "new", "adopt", "author", "clone", "coworker"]));
    items.push(this.renderDef("Title / role",
      "Optional. Shown on your author page (e.g. \"Engineer\", \"PM\", \"Designer\").",
      (s) => s.addText((t) => {
        t.setValue(this.plugin.settings.authorRole).onChange(async (v) => {
          this.plugin.settings.authorRole = v.trim(); await this.plugin.saveSettings();
        });
        const commit = () => void this.plugin.syncAuthorFilesToName(); // rewrite stubs on commit, not per keystroke (0.140.11)
        t.inputEl.addEventListener("blur", commit);
        t.inputEl.addEventListener("keydown", (e) => { if ((e).key === "Enter") commit(); });
      }), ["role", "title", "job"]));
    items.push(this.renderDef("Department / team",
      "Optional. Shown on your author page (e.g. \"Engineering\", \"Growth\").",
      (s) => s.addText((t) => {
        t.setValue(this.plugin.settings.authorDepartment).onChange(async (v) => {
          this.plugin.settings.authorDepartment = v.trim(); await this.plugin.saveSettings();
        });
        const commit = () => void this.plugin.syncAuthorFilesToName();
        t.inputEl.addEventListener("blur", commit);
        t.inputEl.addEventListener("keydown", (e) => { if ((e).key === "Enter") commit(); });
      }), ["department", "team"]));
    const footerToggle = (name: string, get: () => boolean, put: (v: boolean) => void, aliases: string[]): SettingDefinitionItem =>
      this.renderDef(name, "", (s) => s.addToggle((t) => t.setValue(get()).onChange(async (v) => { put(v); await this.plugin.saveSettings(); })), aliases);
    items.push(footerToggle("Show author in note footer", () => this.plugin.settings.showAuthor, (v) => { this.plugin.settings.showAuthor = v; }, ["author", "footer", "show"]));
    items.push(footerToggle("Show contributors in note footer", () => this.plugin.settings.showContributors, (v) => { this.plugin.settings.showContributors = v; }, ["contributors", "footer", "show"]));
    items.push(footerToggle("Show last edit time in note footer", () => this.plugin.settings.showLastEdit, (v) => { this.plugin.settings.showLastEdit = v; }, ["last edit", "modified", "footer", "time"]));
    items.push(footerToggle("Author names are clickable links", () => this.plugin.settings.authorNamesAsLinks, (v) => { this.plugin.settings.authorNamesAsLinks = v; }, ["author", "contributor", "link", "clickable", "footer"]));
    items.push(this.sectionDef("Folders You've Worked In",
      "Folders where you've authored or contributed notes. Click one to open it.",
      (host) => this.renderAuthoredFolders(host),
      ["folders", "authored", "contributed", "worked"]));
    items.push(this.sectionDef("Known Authors",
      "Everyone the plugin has seen, with role/department + rename history; rebuild/restore the registry.",
      (host) => this.renderKnownAuthorsSection(host),
      ["authors", "registry", "rename", "known", "rebuild"]));
    return items;
  }

  /** The "folders you've worked in" list, extracted so the authorship sectionDef
   *  can render it fresh at display time. */
  private renderAuthoredFolders(parent: HTMLElement): void {
    // 0.121.5: this sectionDef renders no heading of its own, so label the list.
    new Setting(parent).setName("Folders you've worked in").setHeading();
    const folders = this.plugin.collectAuthoredFolders();
    if (folders.length === 0) { parent.createEl("p", { cls: "setting-item-description", text: "No authored or contributed folders yet." }); return; }
    const list = parent.createDiv({ cls: "stashpad-authored-folders-list" });
    for (const f of folders) {
      const row = list.createDiv({ cls: "stashpad-authored-folder-row" });
      const a = row.createEl("a", { cls: "stashpad-authored-folder-link", text: f.folder });
      a.onclick = (e) => { e.preventDefault(); void this.plugin.activateViewForFolder(f.folder); };
      const counts: string[] = [];
      if (f.authored > 0) counts.push(`authored ${f.authored}`);
      if (f.contributed > 0) counts.push(`contributed to ${f.contributed}`);
      row.createSpan({ cls: "stashpad-authored-folder-counts", text: ` · ${counts.join(", ")}` });
    }
  }

  /** 0.99.15: Templates tab — the two per-folder editors as searchable sections. */
  private templatesItems(): SettingDefinitionItem[] {
    return [
      this.sectionDef("Color Aliases",
        "Give your note colors friendly names, per Stashpad folder.",
        (host) => this.renderColorAliasesSection(host),
        ["color", "colour", "alias", "name", "swatch", "palette", "label"]),
      this.sectionDef("Note Templates",
        "Per-Stashpad note templates — content stamped into new notes.",
        (host) => this.renderNoteTemplatesSection(host),
        ["template", "note", "default", "boilerplate", "snippet"]),
    ];
  }

  /** 0.99.15: JD Index tab as a searchable section (scope/preview/build inside). */
  private jdIndexItems(): SettingDefinitionItem[] {
    return [
      this.sectionDef("JD Index (Johnny Decimal)",
        "Build a Johnny-Decimal-style index from dotted-prefix note titles — set the scope, preview, then build.",
        (host) => this.renderJdIndexSection(host),
        ["jd", "johnny", "decimal", "index", "scope", "build", "preview", "hierarchy", "folder"]),
    ];
  }

  /** OKF (Open Knowledge Format) tab. Phase 1: master toggle + docs + how-to.
   *  Frontmatter/index.md/export land in later phases (docs/branches/okf.md). */
  private okfItems(): SettingDefinitionItem[] {
    return [
      this.sectionDef("Open Knowledge Format (OKF)",
        "Turn a Stashpad folder into a browsable OKF bundle — markdown concept files with OKF frontmatter, a generated index.md, and relative-markdown cross-links — that LLMs/agents can read. Complements (never replaces) Stashpad's own frontmatter and links.",
        (host) => this.renderOkfSection(host),
        ["okf", "open knowledge format", "knowledge", "catalog", "index", "export", "bundle", "tarball", "agent", "google"]),
    ];
  }

  /** Append `text` to an element/fragment, rendering `backtick` spans as <code>
   *  (monospace) via text nodes — safe for interpolated values (no innerHTML). */
  private appendCode(el: HTMLElement | DocumentFragment, text: string): void {
    text.split(/`([^`]+)`/g).forEach((part, i) => {
      if (i % 2 === 1) el.createEl("code", { text: part });
      else if (part) el.appendText(part);
    });
  }
  /** A setting-description fragment with `backtick` → <code>, for setDesc(). */
  private codeDesc(text: string): DocumentFragment {
    const f = createFragment(); // main-window fragment: setDesc rejects a pop-out's (0.575.1)
    this.appendCode(f, text);
    return f;
  }

  private renderOkfSection(parent: HTMLElement): void {
    parent.createDiv({ cls: "stashpad-beta-row" }).createSpan({ cls: "stashpad-beta-badge", text: "BETA" });

    new Setting(parent)
      .setName("Enable OKF")
      .setDesc(this.codeDesc("Master switch. When on, you choose which folders use OKF by assigning the OKF template to them in Stashpad's own Templates section (the 📄 Templates settings here — NOT Obsidian's core Templates plugin) — all / some / none, your call. Those folders then get OKF frontmatter and a maintained `index.md`. Turning this off leaves existing OKF files in place; it just stops maintaining them."))
      .addToggle((t) => t.setValue(this.plugin.settings.okfEnabled).onChange(async (v) => {
        this.plugin.settings.okfEnabled = v;
        await this.plugin.saveSettings();
        if (v) { try { await this.plugin.ensureOkfTemplate(); } catch (e) { console.warn("[Stashpad] OKF template create failed", e); } }
        new Notice(v
          ? `OKF on. Next: assign the template "${this.plugin.okfTemplatePathOrDefault()}" to a folder — use “Create template + open Templates” below. Heads-up: OKF frontmatter + index.md refresh automatically but NOT instantly (a few seconds after changes); hit Rebuild for an immediate pass.`
          : "OKF disabled.", v ? 0 : 4000); // persistent CTA on enable (stays until dismissed)
        this.update?.();
      }));

    if (this.plugin.settings.okfEnabled) {
      const okfPath = this.plugin.okfTemplatePathOrDefault();
      const okfCount = this.plugin.okfActiveFolders().length;
      const steps = parent.createDiv({ cls: "setting-item-description stashpad-okf-howto" });
      steps.createEl("p", { text: "How to use OKF in a folder:" });
      const ol = steps.createEl("ol");
      this.appendCode(ol.createEl("li"), `Open Stashpad's 📄 Templates section (here in Stashpad's settings — not Obsidian's core Templates plugin) and set a folder's template to \`${okfPath}\` (archive folders are skipped).`);
      this.appendCode(ol.createEl("li"), "Hit Rebuild below to write OKF frontmatter (`okfParent`/`okfChildren` + `okfType`/`okfTitle`/`okfTimestamp`) and generate that folder's `index.md`.");
      this.appendCode(ol.createEl("li"), "Right-click a note (or a selection) → “Export as OKF…” to save a `.zip` / `.tar.gz` bundle (or `.stash`).");
      steps.createEl("p", { cls: "stashpad-okf-soon", text: "OKF frontmatter + index.md refresh automatically a few seconds after you add, move, or delete notes — NOT instantly. Use Rebuild for an immediate pass." });
      if (okfCount === 0) {
        const cta = parent.createEl("p", { cls: "stashpad-okf-cta" });
        this.appendCode(cta, "👉 No folder is using OKF yet. Click “Create template + open Templates” below, then set a folder's template to `" + okfPath + "`.");
      } else {
        steps.createEl("p", { cls: "stashpad-okf-soon", text: `Currently ${okfCount} folder${okfCount === 1 ? "" : "s"} actively using OKF.` });
      }

      new Setting(parent)
        .setName("Assign OKF to folders")
        .setDesc(this.codeDesc(`Creates the OKF template if needed (never duplicates it), then opens Templates — set a folder's template to \`${okfPath}\` there.`))
        .addButton((b) => { b.setButtonText("Create template + open Templates").setCta(); b.onClick(async () => {
          let path: string;
          try { path = await this.plugin.ensureOkfTemplate(); }
          catch (e) { notify(`Couldn't create the OKF template: ${(e as Error).message}`); return; }
          new Notice(`OKF template ready at "${path}" — set a folder's template to that path.`);
          this.update?.();
          this.openSettingsPage("Templates");
        }); });

      new Setting(parent)
        .setName("Rebuild OKF frontmatter")
        .setDesc(this.codeDesc("Write/refresh OKF fields for every folder using the OKF template — `okfParent`/`okfChildren` relative links (managed) plus `okfType`/`okfTitle`/`okfTimestamp` defaults (yours to edit after). Heads-up: adding, moving, or deleting notes already auto-refreshes the folder, but NOT instantly — it waits ~a few seconds after you stop. Use this button for an immediate rebuild (e.g. right after first assigning the template). Complements Stashpad's own links; nothing is removed."))
        .addButton((b) => b.setButtonText("Rebuild now").onClick(async () => {
          const r = await this.plugin.rebuildAllOkf();
          new Notice(r.folders === 0
            ? "No folders use the OKF template yet — assign it in Templates first."
            : `OKF: updated ${r.written} of ${r.checked} notes across ${r.folders} folder${r.folders === 1 ? "" : "s"}.`);
          this.update?.();
        }));
    }

    // Docs
    const docs = new Setting(parent).setName("Learn about OKF").setDesc("Google's open, vendor-neutral spec for sharing curated knowledge with agents.");
    docs.addButton((b) => b.setButtonText("Spec / repo").onClick(() => window.open("https://github.com/GoogleCloudPlatform/knowledge-catalog/tree/main/okf")));
    docs.addButton((b) => b.setButtonText("Announcement").onClick(() => window.open("https://cloud.google.com/blog/products/data-analytics/how-the-open-knowledge-format-can-improve-data-sharing/")));
  }

  /** Best-effort jump to another Stashpad settings sub-page by its visible name.
   *  Obsidian exposes no public sub-page nav, so we reset to the Stashpad page
   *  list (openTabById) then click the matching entry; falls back to a hint. */
  /** 0.726.0: the phone bars' settings, at one bar: "Customize bars…" on a phone. */
  openPhoneBars(barId?: string): void {
    this.phoneBarEdited = barId ?? this.phoneBarEdited;
    this.openSettingsPage(SETTINGS_TABS.find((t) => t.id === "noteActions")?.label ?? "Note Actions & Menus", PHONE_BARS_TITLE);
  }

  /** `heading`: also scroll to that heading on the page. */
  openSettingsPage(pageName: string, heading?: string): void {
    // Obsidian has no public API to open a plugin's own settings SUB-PAGE (see
    // docs/obsidian-limitations.md). Best-effort: reset to the Stashpad page list,
    // then click the matching entry — but ONLY inside the active tab's CONTENT
    // pane, never the left sidebar (whose core/community plugin tabs, e.g. the core
    // "Templates" plugin, would otherwise match by name and mis-navigate). If we
    // can't find it in-content, we DON'T guess — we just point the way.
    const hint = () => new Notice(`Open Settings → Stashpad → ${pageName}.`);
    try {
      const setting = (this.app as App & { open?: () => void; setting?: { openTabById?: (id: string) => void; modalEl?: HTMLElement } } & { setting?: { open?: () => void } }).setting;
      if (!setting?.openTabById) { hint(); return; }
      // 0.283.1: the modal may not be open yet (a command fired it), and the page
      // list renders async — the old single 60ms probe raced the first open, so
      // the very first invocation "opened Stashpad but not the section". Open the
      // modal, land on the Stashpad page list, then POLL for the row.
      setting.open?.();
      setting.openTabById("stashpad");
      const toHeading = (until = Date.now() + 1500): void => {
        const at = Array.from(setting.modalEl?.querySelectorAll<HTMLElement>(".setting-item-heading .setting-item-name") ?? []).find((e) => e.textContent?.trim() === heading);
        if (at) at.scrollIntoView({ block: "start" });
        else if (Date.now() < until) window.setTimeout(() => toHeading(until), 50);
      };
      const deadline = Date.now() + 1500;
      const tryClick = (): void => {
        const content = setting.modalEl?.querySelector<HTMLElement>(".vertical-tab-content");
        const hit = content
          ? Array.from(content.querySelectorAll<HTMLElement>(".setting-item-name, *"))
              .find((e) => e.childElementCount === 0 && e.textContent?.trim() === pageName && !e.closest(".vertical-tab-header"))
          : undefined;
        const link = hit?.closest<HTMLElement>("[class*='nav'], .setting-item, button, a");
        if (link && !link.closest(".vertical-tab-header")) { link.click(); if (heading) toHeading(); return; }
        if (Date.now() < deadline) { window.setTimeout(tryClick, 50); return; }
        hint();
      };
      window.setTimeout(tryClick, 50);
    } catch { hint(); }
  }

  private renderAuthorshipSection(parent: HTMLElement): void {
    new Setting(parent).setName("Authorship").setHeading();
    parent.createEl("p", {
      cls: "setting-item-description",
      text: "Stamp each new note with your name. If the vault is later shared (e.g. a coworker opens it with --config pointing at their own settings folder), every modification automatically tracks contributors on top of the original author. Names link to per-user pages in <stashpad>/_authors/.",
    });

    new Setting(parent)
      .setName("Author name")
      .setDesc("Your display name. Used in the note footer + as the author/contributor link target. Leave blank to opt out (notes won't be stamped).")
      .addText((t) => {
        t.setValue(this.plugin.settings.authorName).onChange(async (v) => {
          this.plugin.settings.authorName = v.trim();
          // Generate an id on first non-empty save so future stampings
          // can disambiguate coworkers with the same name.
          if (this.plugin.settings.authorName && !this.plugin.settings.authorId) {
            this.plugin.settings.authorId = newId();
          }
          await this.plugin.saveSettings();
          // Forward sync: rename existing author stub files in every
          // Stashpad's _authors folder so they reflect the new name.
          // The reverse direction (vault rename → settings) is wired
          // in main.ts onload via vault rename events.
          await this.plugin.syncAuthorFilesToName();
        });
      });

    new Setting(parent)
      .setName("Author id (auto-assigned)")
      .setDesc("Stable id appended to your name on links so coworkers with the same name don't collide. Generated once; changing or clearing your name keeps it.")
      .addText((t) => {
        t.setValue(this.plugin.settings.authorId).setDisabled(true);
      });

    new Setting(parent)
      .setName("Title / role")
      .setDesc("Optional. Shown on your author page (e.g. \"Engineer\", \"PM\", \"Designer\").")
      .addText((t) => {
        t.setValue(this.plugin.settings.authorRole).onChange(async (v) => {
          this.plugin.settings.authorRole = v.trim();
          await this.plugin.saveSettings();
          await this.plugin.syncAuthorFilesToName(); // also refreshes role/dept in stub frontmatter
        });
      });

    new Setting(parent)
      .setName("Department / team")
      .setDesc("Optional. Shown on your author page (e.g. \"Engineering\", \"Growth\").")
      .addText((t) => {
        t.setValue(this.plugin.settings.authorDepartment).onChange(async (v) => {
          this.plugin.settings.authorDepartment = v.trim();
          await this.plugin.saveSettings();
          await this.plugin.syncAuthorFilesToName();
        });
      });

    new Setting(parent)
      .setName("Show author in note footer")
      .addToggle((t) => t.setValue(this.plugin.settings.showAuthor).onChange(async (v) => {
        this.plugin.settings.showAuthor = v; await this.plugin.saveSettings();
      }));
    new Setting(parent)
      .setName("Show contributors in note footer")
      .addToggle((t) => t.setValue(this.plugin.settings.showContributors).onChange(async (v) => {
        this.plugin.settings.showContributors = v; await this.plugin.saveSettings();
      }));
    new Setting(parent)
      .setName("Show last edit time in note footer")
      .addToggle((t) => t.setValue(this.plugin.settings.showLastEdit).onChange(async (v) => {
        this.plugin.settings.showLastEdit = v; await this.plugin.saveSettings();
      }));

    // Folders this user has authored or contributed to. Computed by
    // walking frontmatter — re-runs on every settings tab open so the
    // counts stay current. Each row opens that folder in a fresh
    // Stashpad tab via the per-leaf folderOverride mechanism.
    const folders = this.plugin.collectAuthoredFolders();
    if (folders.length > 0) {
      new Setting(parent).setName("Folders You've Worked In").setHeading();
      const list = parent.createDiv({ cls: "stashpad-authored-folders-list" });
      for (const f of folders) {
        const row = list.createDiv({ cls: "stashpad-authored-folder-row" });
        const a = row.createEl("a", { cls: "stashpad-authored-folder-link", text: f.folder });
        a.onclick = (e) => { e.preventDefault(); void this.plugin.activateViewForFolder(f.folder); };
        const counts: string[] = [];
        if (f.authored > 0) counts.push(`authored ${f.authored}`);
        if (f.contributed > 0) counts.push(`contributed to ${f.contributed}`);
        row.createSpan({ cls: "stashpad-authored-folder-counts", text: ` · ${counts.join(", ")}` });
      }
    }

    this.renderKnownAuthorsSection(parent);
  }

  /** 0.77.5: surface the author registry — a rebuildable cache + rename
   *  history of every author the plugin has seen. Lists known authors
   *  with role/department + rename history, plus rebuild/restore actions.
   *  The registry is NOT authoritative (the id baked into note frontmatter
   *  is); this is recovery + an audit trail. */
  private renderKnownAuthorsSection(parent: HTMLElement): void {
    new Setting(parent).setName("Known Authors (registry)").setHeading();
    parent.createDiv({
      cls: "setting-item-description",
      text: "A rebuildable cache of every author Stashpad has seen, with rename history. Not a source of truth — the author id stored in each note is authoritative. Use it to recover deleted author pages or audit name changes.",
    });

    new Setting(parent)
      .setName("Registry maintenance")
      .setDesc("Rebuild scans the whole vault to reconstruct the list. Restore regenerates any deleted author pages across every Stashpad folder.")
      .addButton((b) => b.setButtonText("Rebuild").onClick(async () => {
        b.setDisabled(true).setButtonText("Rebuilding…");
        try {
          const r = await this.plugin.rebuildAuthorRegistry();
          new Notice(`Author registry rebuilt: ${r.total} author(s).`);
        } catch (e) { notify(`Rebuild failed: ${(e as Error).message}`); }
        b.setDisabled(false).setButtonText("Rebuild");
        this.refresh();
      }))
      .addButton((b) => b.setButtonText("Restore missing pages").onClick(async () => {
        b.setDisabled(true).setButtonText("Restoring…");
        try {
          const r = await this.plugin.restoreMissingAuthorStubs();
          new Notice(r.created > 0 ? `Restored ${r.created} author page(s).` : "No missing author pages.");
        } catch (e) { notify(`Restore failed: ${(e as Error).message}`); }
        b.setDisabled(false).setButtonText("Restore missing pages");
      }));

    const authors = this.plugin.authorRegistry.all();
    if (authors.length === 0) {
      parent.createDiv({ cls: "setting-item-description", text: "No authors recorded yet. Rebuild to scan the vault." });
      return;
    }
    const list = parent.createDiv({ cls: "stashpad-known-authors-list" });
    for (const a of authors) {
      const row = list.createDiv({ cls: "stashpad-known-author-row" });
      const main = row.createDiv({ cls: "stashpad-known-author-main" });
      main.createSpan({ cls: "stashpad-known-author-name", text: `${a.bot ? "🤖 " : ""}${a.name || "(unnamed)"}` });
      const meta: string[] = [];
      if (a.bot) meta.push("AI");
      if (a.role && a.role !== "AI") meta.push(a.role);
      if (a.department) meta.push(a.department);
      meta.push(`id ${a.id}`);
      main.createSpan({ cls: "stashpad-known-author-meta", text: ` · ${meta.join(" · ")}` });
      if (a.renames && a.renames.length > 0) {
        const hist = row.createDiv({ cls: "stashpad-known-author-history" });
        const trail = a.renames.map((r) => `${r.from} → ${r.to}`).join(", ");
        hist.setText(`Renamed: ${trail}`);
      }
      // Per-author maintenance. Merge reassigns this author's note refs onto
      // another; Forget drops the cached entry; Clear history wipes a junk
      // rename trail; Set as me adopts this identity locally.
      const actions = row.createDiv({ cls: "stashpad-known-author-actions" });
      const mkBtn = (label: string, title: string, onClick: () => void, danger = false) => {
        const btn = actions.createEl("button", { cls: "stashpad-known-author-action", text: label });
        btn.setAttr("title", title);
        if (danger) btn.addClass("mod-warning");
        btn.addEventListener("click", onClick);
      };
      const isMe = a.id === (this.plugin.settings.authorId ?? "").trim();
      mkBtn("Merge…", "Reassign this author's note references onto another author",
        () => this.plugin.promptMergeAuthor(a.id, () => this.refresh()));
      if (!isMe) mkBtn("Set as me", "Adopt this identity for yourself going forward",
        () => this.plugin.promptAdoptAuthor(a.id, a.name, () => this.refresh()));
      if (a.renames && a.renames.length > 0) mkBtn("Clear history", "Forget this author's rename history",
        () => this.plugin.clearAuthorRenameHistory(a.id, () => this.refresh()));
      mkBtn("Forget", "Remove this author from the rebuildable registry (notes untouched)",
        () => this.plugin.promptDeleteAuthor(a.id, () => this.refresh()), true);
    }
  }

  private renderNoteTemplatesSection(parent: HTMLElement): void {
    const stashpads = this.plugin.discoverStashpadFolders();
    if (stashpads.length === 0) return;

    new Setting(parent)
      .setName("Note templates per Stashpad")
      .setDesc("Pick a markdown file to use as the default template for new notes in each Stashpad. The template's frontmatter becomes the new note's frontmatter (id/parent/created/attachments are always set by Stashpad). If the body contains {{body}}, that's where the user-typed body goes; otherwise the user body is followed by the template body.");

    if (this.plugin.settings.okfEnabled) {
      const okfPath = this.plugin.okfTemplatePathOrDefault();
      this.appendCode(parent.createEl("p", { cls: "setting-item-description" }),
        `💡 OKF tip: type \`${okfPath}\` into a folder's template field below to turn that folder into an OKF bundle (OKF frontmatter + a maintained \`index.md\`). Assign it to all, some, or none of your folders — it's per-folder. Manage OKF itself in Settings → OKF.`,
      );
    }

    const list = parent.createDiv({ cls: "stashpad-note-templates-list" });

    const renderRow = (folder: string): void => {
      const key = folder.replace(/\/+$/, "");
      const row = list.createDiv({ cls: "stashpad-note-template-row" });
      const label = row.createSpan({ cls: "stashpad-note-template-folder" });
      label.setText(folder);

      const inputWrap = row.createDiv({ cls: "stashpad-note-template-input-wrap" });
      const input = inputWrap.createEl("input", {
        type: "text",
        cls: "stashpad-note-template-input",
        attr: { placeholder: "path/to/template.md (leave blank to disable)" },
      });
      input.value = (this.plugin.settings.noteTemplates ?? {})[key] ?? "";

      // Inline warning area — surfaces overlap with Stashpad's
      // auto-managed frontmatter so the user can fix the template before
      // it produces surprising notes.
      const warn = row.createDiv({ cls: "stashpad-note-template-warn" });
      warn.hide();

      const allMd = (): string[] =>
        this.app.vault.getMarkdownFiles()
          .map((f) => f.path)
          // Hide notes inside Stashpad-managed subfolders by default
          // (imports/exports/attachments) — those almost certainly aren't
          // templates.
          .filter((p) => !/\/(_imports|_exports|_attachments|\.stashpad)\//.test(p))
          .sort();

      const save = async (): Promise<void> => {
        const v = input.value.trim();
        const map = { ...(this.plugin.settings.noteTemplates ?? {}) };
        if (v) map[key] = v;
        else delete map[key];
        this.plugin.settings.noteTemplates = map;
        await this.plugin.saveSettings();
        validateTemplate();
      };

      // Scan the template for frontmatter that Stashpad will overwrite.
      // The auto fields are always set by createNoteUnder; if the
      // template carries non-empty values for any of them the user will
      // probably be surprised when those values vanish from new notes.
      const validateTemplate = (): void => {
        warn.empty();
        warn.hide();
        const path = input.value.trim();
        if (!path) return;
        // Wrap in a microtask to give the metadataCache a beat to catch
        // up if the user just typed in a path.
        const tplFile = this.app.vault.getAbstractFileByPath(path);
        if (!tplFile || (tplFile as { extension?: string }).extension !== "md") {
          warn.show();
          warn.setText(`⚠ "${path}" is not a markdown file in this vault.`);
          return;
        }
        const fm = (this.app.metadataCache.getFileCache(tplFile as Parameters<App["metadataCache"]["getFileCache"]>[0])?.frontmatter ?? {}) as Record<string, unknown>;
        const RESERVED = RESERVED_FRONTMATTER;
        const conflicts = RESERVED.filter((k) => {
          const v = fm[k];
          if (v === undefined || v === null) return false;
          if (typeof v === "string" && v.trim() === "") return false;
          if (Array.isArray(v) && v.length === 0) return false;
          return true;
        });
        if (conflicts.length === 0) return;
        warn.show();
        warn.setText(
          `⚠ Template defines ${conflicts.join(", ")} — Stashpad always sets ${conflicts.length === 1 ? "this" : "these"} on new notes, so the template value${conflicts.length === 1 ? "" : "s"} will be ignored.`,
        );
      };

      // 0.494.0: Obsidian's AbstractInputSuggest (StringSuggest) replaces the
      // hand-rolled popover this field had since 0.102.8 — popout-window safe,
      // same Sift matching, arrow/Enter/Escape handled by the suggester. A pick
      // saves immediately (onPick), as the old popover's click did.
      const tplSuggest = new StringSuggest(this.app, input, allMd, { onPick: () => void save() });
      input.addEventListener("change", () => { void save(); });
      input.addEventListener("keydown", (e) => {
        // Per-segment ("per word") Tab completion, kept from 0.102.8: extend the
        // input toward the highlighted (else best) match by one path segment,
        // narrowing the list. Only swallow Tab when it actually completes —
        // otherwise Tab moves focus as usual.
        if (e.key !== "Tab" || e.shiftKey || !tplSuggest.popoverShown) return;
        const selected = input.ownerDocument
          .querySelector(".suggestion-container .suggestion-item.is-selected")
          ?.firstElementChild?.textContent ?? null;
        const target = selected ?? siftRank(input.value, allMd(), (p) => p)[0];
        if (!target) return;
        const cur = input.value;
        let next: string;
        if (target.toLowerCase().startsWith(cur.toLowerCase())) {
          const slash = target.indexOf("/", cur.length);
          next = slash >= 0 ? target.slice(0, slash + 1) : target;
        } else {
          next = target; // token (non-prefix) match — complete it fully
        }
        if (next && next !== cur) {
          e.preventDefault();
          input.value = next;
          // Re-run the suggester against the extended value.
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      // Initial validation on render so existing saved templates show
      // warnings without requiring a re-edit.
      validateTemplate();
    };

    for (const f of stashpads) renderRow(f);
  }

  /** One color → alias row. The swatch is clickable: opens the color
   *  picker so the user can bulk-recolor every note of THIS color in
   *  the chosen Stashpad to a new color (or remove the color). The
   *  "✕" deletes the alias; the input edits it. */
  private renderColorAliasRow(
    parent: HTMLElement,
    folder: string,
    hex: string,
    count: number,
    refresh: () => void,
  ): void {
    const row = parent.createDiv({ cls: "stashpad-color-alias-row" });
    if (count === 0) row.addClass("is-unused");

    const swatch = row.createSpan({ cls: "stashpad-color-alias-swatch" });
    swatch.setCssStyles({ background: hex });
    swatch.title = "Click to bulk-recolor every note of this color in this Stashpad";
    swatch.onclick = () => {
      const palette = this.plugin.settings.customPalette ?? [];
      new ColorPickerModal(
        this.app,
        hex,
        palette,
        async (newColor) => {
          // newColor === null means "remove color" (the slash tile).
          if ((newColor ?? null) === null && count === 0) {
            // Aliased-only with no notes to recolor — just drop the alias.
            await this.plugin.setColorAlias(folder, hex, "");
            refresh();
            return;
          }
          if (newColor && newColor.toLowerCase() === hex) { refresh(); return; }
          const vaultWide = this.plugin.settings.bulkRecolorAllFolders;
          let touched: number;
          if (vaultWide) {
            const res = await this.plugin.recolorEverywhere(hex, newColor ?? null);
            touched = res.total + res.secure.notes;
            const folders = Object.keys(res.byFolder);
            // 0.632.0: open secure folders are recoloured too; they're
            // reported by counts only (never a folder or note name).
            const secureText = secureRecolorSummary(res.secure);
            const lines: string[] = [];
            if (res.total > 0) {
              // Name the folders. A bare total hides that one folder may
              // account for all of it — and this write crossed folders the
              // user was not looking at, so it has to say where it landed.
              const where = folders.length <= 3
                ? folders.join(", ")
                : `${folders.slice(0, 3).join(", ")} +${folders.length - 3} more`;
              lines.push(`Recolored ${res.total} note${res.total === 1 ? "" : "s"} across ${folders.length} Stashpad${folders.length === 1 ? "" : "s"}: ${where}`);
            }
            if (secureText) lines.push(`Secure folders: ${secureText}.`);
            if (lines.length) new Notice(lines.join("\n"), res.secure.locked || res.secure.unavailable || res.secure.failed ? 8000 : undefined);
          } else {
            touched = await this.plugin.recolorAllInFolder(folder, hex, newColor ?? null);
            if (touched > 0) new Notice(`Recolored ${touched} note${touched === 1 ? "" : "s"}.`);
          }
          if (touched === 0 && count === 0) {
            // Just move the alias mapping without notes.
            const oldAlias = this.plugin.getColorAlias(folder, hex);
            if (oldAlias) {
              await this.plugin.setColorAlias(folder, hex, "");
              if (newColor) await this.plugin.setColorAlias(folder, newColor, oldAlias);
            }
          }
          refresh();
        },
        async (color) => {
          // Palette delete callback — same as ColorPickerModal usage in view.
          const list = (this.plugin.settings.customPalette ?? []).filter(
            (c) => c.toLowerCase() !== color.toLowerCase(),
          );
          this.plugin.settings.customPalette = list;
          await this.plugin.saveSettings();
          return list;
        },
      ).open();
    };

    const meta = row.createDiv({ cls: "stashpad-color-alias-meta" });
    meta.createSpan({ cls: "stashpad-color-alias-hex", text: hex });
    meta.createSpan({
      cls: "stashpad-color-alias-count",
      text: count === 0 ? "· unused" : `· ${count} note${count === 1 ? "" : "s"}`,
    });

    const input = row.createEl("input", {
      type: "text",
      cls: "stashpad-color-alias-input",
      attr: { placeholder: "Alias (optional)" },
    });
    input.value = this.plugin.getColorAlias(folder, hex) ?? "";
    input.onchange = async () => {
      await this.plugin.setColorAlias(folder, hex, input.value);
      // No need to re-render unless the alias was JUST removed and the
      // row was unused — in that case it should disappear.
      if (!input.value.trim() && count === 0) refresh();
    };

    const del = row.createEl("button", {
      cls: "stashpad-color-alias-del",
      text: "×",
      attr: { title: "Delete alias" },
    });
    if (!input.value) del.toggleVisibility(false);
    del.onclick = async () => {
      await this.plugin.setColorAlias(folder, hex, "");
      // If the row was unused AND we just removed its alias, the row
      // has no reason to exist anymore — refresh to drop it.
      if (count === 0) refresh();
      else { input.value = ""; del.toggleVisibility(false); }
    };
  }

  /** 0.95.2: settings-window mirror of the folder panel's pin/downrank/hide
   *  placements — lists each customized folder grouped by state with a control
   *  to restore it to normal. The panel's right-click menu is where you SET
   *  these; this is the at-a-glance overview + a second place to restore. */
  /** 0.229.0: cross-Stashpad search scope as a searchable group of toggles.
   *  Replaces renderFolderScopeRow's hand-rolled pill. */
  private searchScopeGroup(): SettingDefinitionItem[] {
    const folders = this.plugin.discoverStashpadFolders();
    const out: SettingDefinitionItem[] = [];
    if (folders.length === 0) {
      // Unchanged from the old empty state: the "what IS a Stashpad" answer
      // lives in Help & Getting started, where someone looking for it can find
      // it — it must not live only inside a section about search scope.
      // Keep the HEADING even when the list is empty. sectionDef strips
      // `.setting-item`, so a bare paragraph rendered a wall of text with no
      // heading — the section became unidentifiable, which is exactly how a
      // stale empty state managed to look like a layout bug rather than a
      // missing list.
      out.push(this.sectionDef("Cross-folder search scope", "", (host) => {
        new Setting(host).setName("Cross-folder search scope").setHeading();
        host.createEl("p", { cls: "setting-item-description" }).setText(
          "No Stashpads found in this vault yet. See the “Help & Getting started” tab for what a Stashpad is and how to make your first one — or create one below.",
        );
      }, ["search", "scope", "stashpad", "folder"]));
    } else {
      out.push({
        type: "group",
        heading: "Cross-folder search scope",
        // 1.13.1: a search box scoped to this group. Useful the moment someone
        // has more than a handful of Stashpads, which is exactly when scanning
        // the list by eye stops working.
        search: {
          placeholder: "Filter Stashpads…",
          match: (def, query: string) => {
            // Sift semantics (docs/sift.md): all tokens, any order, case-insensitive.
            const hay = `${def?.name ?? ""} ${(def?.aliases ?? []).join(" ")}`.toLowerCase();
            return query.toLowerCase().split(/\s+/).filter(Boolean).every((t) => hay.includes(t));
          },
        },
        items: folders.map((folder) => this.renderDef(
          folder,
          "Included — notes here appear in cross-Stashpad search. Off excludes them; excluded folders are still valid move destinations.",
          (s) => {
            s.addToggle((t) => t
              .setValue(!(this.plugin.settings.searchExcludedFolders ?? []).includes(folder))
              .onChange(async (included) => {
                // Recompute from the CURRENT setting each time rather than
                // closing over a snapshot — another surface may have changed
                // the list while this page was open.
                const list = new Set(this.plugin.settings.searchExcludedFolders ?? []);
                if (included) list.delete(folder); else list.add(folder);
                this.plugin.settings.searchExcludedFolders = [...list].sort();
                await this.plugin.saveSettings();
              }));
          },
          ["search", "scope", "exclude", "include", "stashpad", "folder", folder.toLowerCase()],
        )),
      } as SettingDefinitionItem);
    }
    // The create-a-Stashpad action stays its own row, below the group.
    out.push(this.renderDef(
      "Create a new Stashpad",
      "Type a vault-relative folder path. The folder is created (with intermediates) and seeded with a Home note so Stashpad recognizes it.",
      (s) => {
        let nameInput: HTMLInputElement | null = null;
        // 0.494.0: suggest existing folders, same as the first-run welcome's
        // field (an existing folder becomes a Stashpad once its Home note lands).
        s.addText((t) => { t.setPlaceholder("my-stashpad"); nameInput = t.inputEl; new FolderSuggest(this.app, t.inputEl); })
          .addButton((b) => b.setButtonText("Create").setCta().onClick(async () => {
            const raw = (nameInput?.value ?? "").trim().replace(/^\/+|\/+$/g, "");
            if (!raw) { new Notice("Enter a folder name first."); return; }
            // 0.522.0: explain a nested name with a way to the Stashpad in the
            // way. createNewStashpad refuses it too; this adds the "Open" choice.
            // 0.525.0: and a folder inside one Stashpad keeps for itself.
            // 0.528.0: a name INSIDE a Stashpad (or a reserved folder) is
            // redirected to the vault root instead, so only the refusals with
            // no root alternative (wrap, a blocked root name) stop here.
            try {
              const target = await this.plugin.resolveNewStashpadTarget(raw);
              if (!target.ok) { this.plugin.explainNestBlock(target.verdict, { modal: true }); return; }
              const { folder: made, message } = await this.plugin.createNewStashpad(raw);
              new Notice(message ?? `Created Stashpad "${made}".`, message ? 10000 : undefined);
              if (nameInput) nameInput.value = "";
              // The notice says an existing root folder "was opened", so open it.
              if (target.redirect && target.redirect.existing !== "none") await this.plugin.openFolderInStashpad(made);
              await this.plugin.waitForStashpadFolder(made, 2000);
              this.update?.();
            } catch (e) {
              notify(`Couldn't create: ${(e as Error).message}`);
            }
          }));
      },
      ["create", "new", "stashpad", "folder"],
    ));
    return out;
  }

  /** 0.228.0: the folder-panel placement editor as declarative lists — one
   *  `type: "list"` per bucket (Pinned / Downranked / Hidden).
   *
   *  Each folder is its own definition, so native settings search finds a
   *  folder by name instead of only finding the section. `onDelete` gives both
   *  the delete button and the Delete/Backspace shortcut for free. */
  private folderPlacementLists(): SettingDefinitionItem[] {
    const s = this.plugin.settings;
    const out: SettingDefinitionItem[] = [];

    type Placement = "normal" | "pinned" | "downranked" | "hidden";
    const PLACEMENT_LABELS: Record<Placement, string> = {
      normal: "Normal",
      pinned: "Pinned to top",
      downranked: "Downranked",
      hidden: "Hidden",
    };

    const placementOf = (folder: string): Placement =>
      (s.folderPanelPinned ?? []).includes(folder) ? "pinned"
        : (s.folderPanelDownranked ?? []).includes(folder) ? "downranked"
          : (s.folderPanelHidden ?? []).includes(folder) ? "hidden"
            : "normal";

    /** Single writer for a folder's placement. Always clears the folder from
     *  ALL THREE lists first — the three states are mutually exclusive, and a
     *  folder that ended up both pinned and hidden would render inconsistently
     *  depending on which list a given surface checked first. */
    const setPlacement = async (folder: string, next: Placement): Promise<void> => {
      s.folderPanelPinned = (s.folderPanelPinned ?? []).filter((f) => f !== folder);
      s.folderPanelDownranked = (s.folderPanelDownranked ?? []).filter((f) => f !== folder);
      s.folderPanelHidden = (s.folderPanelHidden ?? []).filter((f) => f !== folder);
      if (next === "pinned") s.folderPanelPinned = [...s.folderPanelPinned, folder];
      else if (next === "downranked") s.folderPanelDownranked = [...s.folderPanelDownranked, folder];
      else if (next === "hidden") s.folderPanelHidden = [...s.folderPanelHidden, folder];
      await this.plugin.saveSettings();
      // Rebuild: the row has to move between sections, which no in-place
      // mutation can express.
      this.update?.();
    };

    /** 0.233.0: every folder row now carries a placement dropdown, so this page
     *  can SET a placement instead of only undoing one. Previously the only way
     *  in was the folder panel's right-click menu, which made the settings
     *  section a read-only mirror — it could undo but never do. */
    const rowDef = (folder: string, extraAliases: string[]): SettingDefinitionItem =>
      this.renderDef(
        folder,
        "",
        (row) => {
          row.addDropdown((dd) => {
            (Object.keys(PLACEMENT_LABELS) as Placement[]).forEach((k) => dd.addOption(k, PLACEMENT_LABELS[k]));
            // Read the placement at RENDER time, not from the enclosing loop —
            // another surface (the folder panel) may have changed it since the
            // definitions were built.
            dd.setValue(placementOf(folder));
            dd.onChange((v) => { void setPlacement(folder, v as Placement); });
          });
        },
        ["folder", "panel", "placement", "pin", "downrank", "hide", folder.toLowerCase(), ...extraAliases],
      );

    const buckets: Array<{ key: "folderPanelPinned" | "folderPanelDownranked" | "folderPanelHidden"; label: string; verb: string }> = [
      { key: "folderPanelPinned", label: "Pinned folders", verb: "pin" },
      { key: "folderPanelDownranked", label: "Downranked folders", verb: "downrank" },
      { key: "folderPanelHidden", label: "Hidden folders", verb: "hide" },
    ];
    const customized = new Set<string>();
    for (const g of buckets) {
      // Snapshot the sorted order ONCE and index onDelete into THIS array, so
      // the row the user deleted is the folder that gets reset even though the
      // stored array is unsorted.
      const folders = [...(s[g.key] ?? [])].sort();
      folders.forEach((f) => customized.add(f));
      out.push({
        type: "list",
        heading: folders.length ? `${g.label} (${folders.length})` : g.label,
        emptyState: `No ${g.label.toLowerCase()}. Use the dropdown beside a folder below to ${g.verb} it — or right-click it in the Stashpad folder panel.`,
        // Delete = "reset to Normal". Kept alongside the dropdown because it is
        // the one-gesture path for the common case, and it carries the
        // Delete/Backspace shortcut.
        onDelete: (index: number) => { void setPlacement(folders[index], "normal"); },
        items: folders.map((folder) => rowDef(folder, [g.label.toLowerCase()])),
      } as SettingDefinitionItem);
    }

    // 0.233.0: the fourth section — every Stashpad NOT already customized.
    // Without it the page could only ever show folders you had already acted on
    // elsewhere, so there was no way in.
    //
    // A plain `group`, not a `list`: there is nothing to delete here (these
    // folders have no placement to remove), and a delete affordance on a row
    // whose state is already Normal would be a no-op control.
    const others = this.plugin.discoverStashpadFolders()
      .filter((f) => !customized.has(f))
      .sort();
    out.push({
      type: "group",
      heading: others.length ? `Other folders (${others.length})` : "Other folders",
      search: {
        placeholder: "Filter folders…",
        match: (def, query: string) => {
          const hay = `${def?.name ?? ""} ${(def?.aliases ?? []).join(" ")}`.toLowerCase();
          return query.toLowerCase().split(/\s+/).filter(Boolean).every((t) => hay.includes(t));
        },
      },
      items: others.length
        ? others.map((folder) => rowDef(folder, ["other", "uncustomized", "normal"]))
        : [this.sectionDef("", "", (host) => {
            host.createEl("p", { cls: "setting-item-description" }).setText(
              customized.size
                ? "Every Stashpad in this vault has a placement set above."
                : "No Stashpads found in this vault yet.",
            );
          })],
    } as SettingDefinitionItem);
    return out;
  }

  /** One settings row: label + 2 chord recorders + active-slot toggle. */
  // 0.268.14: the per-row timing wrapper that used to live here is gone. Every
  // item's render is now wrapped centrally in instrumentDefs, which already
  // covers these rows — keeping both would double-count them.
  private renderBindingRow(row: Setting, meta: CommandMeta): void {
    row.setName(meta.label).setDesc(meta.desc);
    row.settingEl.addClass("stashpad-binding-row");
    // 0.268.17: a MISSING entry used to throw right here — `get()[which]` on
    // undefined — and that single throw killed the whole Hotkeys page and the
    // settings navigation with it. It happened when a synced device running an
    // older build wrote a bindings map that predates a command and this one
    // adopted it wholesale (fixed at source in main.ts, healAdoptedBindings).
    //
    // Restored at its shipped default rather than skipped, so a row that came
    // back empty still works and still shows the chord the user expects. Kept
    // even with the source fixed: this is the last line between one absent key
    // and an unusable settings window, and it costs a property check.
    if (!this.plugin.settings.bindings[meta.id]) {
      this.plugin.trace("settings:binding-missing", { id: meta.id });
      this.plugin.settings.bindings[meta.id] = {
        primary: meta.defaultPrimary,
        secondary: meta.defaultSecondary ?? "",
        preferRight: false,
        useBoth: !!meta.defaultUseBoth,
      };
      void this.plugin.saveSettings();
    }
    const get = () => this.plugin.settings.bindings[meta.id];

    let primaryInput: HTMLInputElement;
    let secondaryInput: HTMLInputElement;
    let refreshToggle = (): void => {};
    // 0.121.11 (#8/#9): a tri-state segmented control (Left | Both | Right) on
    // the LEFT, then the two key slots STACKED on the right — replacing the old
    // L/R pill + separate "Use both" checkbox. `setState` is assigned once the
    // slots exist (below); the buttons just call it.
    let setState = async (_s: "left" | "both" | "right"): Promise<void> => {};
    const seg = row.controlEl.createDiv({ cls: "stashpad-binding-seg", attr: { role: "group", "aria-label": "Active binding" } });
    const segBtns = {
      left: seg.createEl("button", { cls: "stashpad-binding-seg-btn", text: "Left" }),
      both: seg.createEl("button", { cls: "stashpad-binding-seg-btn", text: "Both" }),
      right: seg.createEl("button", { cls: "stashpad-binding-seg-btn", text: "Right" }),
    };
    (["left", "both", "right"] as const).forEach((k) => { segBtns[k].onclick = () => void setState(k); });
    const slotsCol = row.controlEl.createDiv({ cls: "stashpad-binding-slots" });

    const renderSlot = (which: "primary" | "secondary"): HTMLInputElement => {
      const wrap = slotsCol.createDiv({ cls: "stashpad-binding-slot" });
      const input = wrap.createEl("input", { type: "text" });
      input.readOnly = true;
      input.placeholder = "Click & press a key";
      input.value = prettifyChord(get()[which]);
      input.classList.add("stashpad-binding-input");
      // 0.59.3: belt-and-suspenders auto-resize fallback for the CSS
      // `field-sizing: content` — sync the `size` attribute to the
      // current value's length on every update so even older Electron
      // builds without field-sizing support still grow with content.
      const syncSize = () => { input.size = Math.max(3, input.value.length || input.placeholder.length); };
      syncSize();
      // This slot's default chord (primary → defaultPrimary; secondary →
      // defaultSecondary, which is "" for most commands).
      const slotDefault = which === "primary" ? meta.defaultPrimary : (meta.defaultSecondary ?? "");
      input.onclick = () => {
        startHotkeyRecording(input, async (chord) => {
          // Non-blocking conflict warning: if this chord is already bound to a
          // DIFFERENT command, whichever matchBinding runs first in view.ts wins,
          // so a silent double-bind is confusing. Still allow it. 0.140.16
          // 0.693.5 (T3179): only keys in use, on both sides.
          const all = this.plugin.settings.bindings;
          const clash = activeChords({ ...all[meta.id], [which]: chord }).includes(chord)
            ? COMMAND_META.find((m) => m.id !== meta.id && activeChords(all[m.id]).includes(chord)) : undefined;
          if (clash) new Notice(`Note: ${prettifyChord(chord)} is also bound to "${clash.label}". Both will trigger; the first match wins.`, 6000);
          this.plugin.settings.bindings[meta.id][which] = chord;
          input.value = prettifyChord(chord);
          syncSize();
          await this.plugin.saveSettings();
          refreshToggle();
          syncRevert();
        });
      };
      // 0.121.12 (#4): clear (×) + revert (↺) share a wrapper so they can stack
      // vertically on mobile instead of widening the row.
      const slotBtns = wrap.createDiv({ cls: "stashpad-binding-slot-btns" });
      const clearBtn = slotBtns.createEl("button", { cls: "stashpad-binding-clear", text: "×" });
      clearBtn.title = "Clear this slot";
      clearBtn.onclick = async () => {
        this.plugin.settings.bindings[meta.id][which] = "";
        input.value = "";
        syncSize();
        await this.plugin.saveSettings();
        refreshToggle();
        syncRevert();
      };
      // 0.92.0: revert-to-default icon. Shown whenever this slot differs from
      // its shipped default — most usefully after the ✕ clears a slot that HAD
      // a default (e.g. cleared "Mod+Enter"), so the user can put it back with
      // one click. Hidden when the slot already matches its default (nothing to
      // revert). A slot with no default ("") only shows it after the user binds
      // something, and reverting then clears the slot.
      const revertBtn = slotBtns.createEl("button", { cls: "stashpad-binding-revert" });
      setIcon(revertBtn, "rotate-ccw");
      const syncRevert = (): void => {
        const cur = get()[which];
        const differs = cur !== slotDefault;
        revertBtn.toggleClass("is-hidden", !differs);
        revertBtn.title = slotDefault
          ? `Revert to default (${prettifyChord(slotDefault)})`
          : "Revert to default (no binding)";
      };
      revertBtn.onclick = async () => {
        this.plugin.settings.bindings[meta.id][which] = slotDefault;
        input.value = prettifyChord(slotDefault);
        syncSize();
        await this.plugin.saveSettings();
        refreshToggle();
        syncRevert();
      };
      syncRevert();
      return input;
    };

    primaryInput = renderSlot("primary");
    secondaryInput = renderSlot("secondary");
    void primaryInput; void secondaryInput;

    // 0.121.11: tri-state behaviour. Left = primary only, Right = secondary
    // only, Both = both fire. Only meaningful once BOTH slots are bound (until
    // then the lone bound slot just fires and the control is disabled).
    setState = async (state: "left" | "both" | "right"): Promise<void> => {
      const b = this.plugin.settings.bindings[meta.id];
      if (!(b.primary && b.secondary)) return;
      if (state === "both") { b.useBoth = true; }
      else { b.useBoth = false; b.preferRight = state === "right"; }
      await this.plugin.saveSettings();
      refreshToggle();
    };

    refreshToggle = (): void => {
      const b = get();
      const both = !!(b.primary && b.secondary);
      const active: "left" | "both" | "right" = b.useBoth ? "both" : (b.preferRight ? "right" : "left");
      (["left", "both", "right"] as const).forEach((k) => {
        segBtns[k].toggleClass("is-active", both && k === active);
        segBtns[k].disabled = !both;
      });
      seg.toggleClass("is-disabled", !both);
      seg.title = both
        ? "Which binding is active — Left, Both, or Right"
        : "Bind both slots to choose Left / Both / Right";
    };

    refreshToggle();
  }
}


/** 0.321.2: a small modal that hosts the ⋮-menu submenu editor body. */
class ContextSubmenuModal extends Modal {
  constructor(app: App, private renderBody: (host: HTMLElement, close: () => void) => void, private onDone: () => void) { super(app); }
  onOpen(): void {
    this.titleEl.setText("Edit submenu");
    this.modalEl.addClass("stashpad-submenu-modal");
    this.renderBody(this.contentEl, () => this.close());
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) => b.setButtonText("Done").setCta().onClick(() => this.close()));
  }
  onClose(): void { this.contentEl.empty(); this.onDone(); }
}
