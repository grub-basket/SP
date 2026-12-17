/** 0.629.0 (secure folders step 5): the words and key list for the settings
 *  Help tab's "Secure folders" entry. Pure (no `obsidian` import) so a unit
 *  test can check the key list against the keys the secure list really
 *  handles: scripts/tests/secure-help.test.ts reads src/secure-view.ts and
 *  fails when a `matchBinding(e, b.<id>)` there is missing here, or an id here
 *  is no longer handled there. Keep the wording in step with what ships: the
 *  settings tab renders these lines as they are. */
import type { CommandId } from "./settings";
import { SECURE_PASSWORD_MIN } from "./recovery-key";

/** The commands the open secure list runs from the keyboard (its own
 *  handlers in src/secure-view.ts), in the order the Help entry lists them.
 *  The entry shows each one's current chord from the user's bindings. */
export const SECURE_KEY_COMMANDS: readonly CommandId[] = [
  "edit", "editInComposer", "editParent", "delete", "undo", "redo",
  "moveUp", "moveDown", "moveToTop", "moveToBottom", "outdent", "move", "pickMove",
  "setColor", "toggleTask", "toggleComplete", "listPin", "listPinBottom",
  "findInList", "search", "searchInParent",
  "jumpToTop", "jumpToBottom", "focusList",
];

/** Matched by the secure list but deliberately do nothing there (a secure
 *  list always shows note bodies in full). Not listed in Help. */
export const SECURE_KEYS_TAKEN: readonly CommandId[] = ["toggleExpand", "expandAll", "collapseAll"];

/** Handled by the view for a secure folder's tab (src/view.ts,
 *  onSecureKeyDown, before the list's own keys): listed in Help after them.
 *  The unit test checks this against that handler too. */
export const SECURE_TAB_KEY_COMMANDS: readonly CommandId[] = ["pickFolder", "cloneStashpadTab", "lockSecureFolder"];

export const SECURE_HELP_INTRO =
  "A secure folder keeps every note encrypted on disk, one file per note. Stashpad makes the folder's " +
  "password for you, saves it in this device's keychain and shows it once as a recovery key. Keep the " +
  "recovery key somewhere safe: it's the only way to open the notes on another device, or on this one " +
  "if its keychain is lost. You can set a password of your own later; the recovery key keeps working. " +
  "While the folder is open, its notes are decrypted in memory, and only " +
  "the encrypted version is saved (what that does and doesn't protect is below).";

export const SECURE_HELP_START =
  "To make one, turn on “Offer secure folders when creating a folder” in the Encryption tab, then use " +
  "the folder picker's “Create … as a secure folder” choice. To turn an existing folder into one (a lockable " +
  "folder with a password of its own, or a normal folder once you give it one): Encryption tab, Per-Folder Passwords, pick the folder, " +
  "“Convert to secure folder…”. It shows what it will do and what has to happen first, then encrypts each " +
  "note, locked note and deleted note again as a secure note, one group at a time, and checks each before " +
  "anything else changes. The folder keeps its password, which opens it on every device. It has no recovery " +
  "key until you make one (pick the folder, “Make a recovery key…”; it asks for the password first if the folder is locked: nothing is encrypted again " +
  "and the password keeps working); until then the password is the only way in, so keep it safe. Plain copies made before then may still be in Obsidian's File " +
  "recovery, your sync service's history, the Obsidian trash and backups: only a folder created secure " +
  "never had them. If converting was cut short on another device you can't use any more, and the folder's " +
  "plain notes are all still there (nothing plain is removed until the very end), move the encrypted files " +
  "it left (the .stashsec files at the folder's top, and the encrypted files in its _attachments and _trash " +
  "folders) out of the folder to somewhere safe, then convert it again here. Keep them until the folder " +
  "opens on all your devices.";

export const SECURE_HELP_WORKS: readonly string[] = [
  "Read, add and edit notes, and nest notes under each other.",
  "Move notes up and down, to the top or bottom, out a level, into the note above or below, or under another note (Move under…).",
  "Colours, tasks and ticks, and pinning a note to the top or bottom of its list.",
  "Delete, with Undo and Redo while the folder stays open. Deleted notes go to the folder's own Deleted notes screen, where you can restore them or delete them for good.",
  "Find in this list (titles, #tags and the text of the notes on screen) and Search (go to any note in the folder by its title or a #tag in it). What you type into either is never saved. A note last saved before #tags were kept is found by them once you edit it again.",
  "Attached files, up to 100 MB each: paste or drop them into the new-note box or the edit box, or use the paperclip (“Add files…”), which reads them straight from your device. Each file is encrypted on its own and shows under its note; click it to view pictures, PDFs, audio, video and short text files inside Stashpad. Small pictures get a preview. A file goes to Deleted notes with its note and comes back with it.",
  "Pictures linked from the web are not downloaded when a note is shown: each has a “Load picture” button. Pressing it downloads the picture once and keeps a copy in the folder, encrypted like an attached file, which the note shows from then on. The picture's menu (⋯) has “Refresh from the web”, which adds a new copy and keeps the earlier ones (“Earlier copies…” shows them, and can put one back). When the link is broken, or gives something that isn't a picture, the copy you have stays. Frames, videos and sound from the web are shown as a link, and a diagram, base or formula that could load a picture as its text. Links inside a formula don't work there.",
  "Lock the folder yourself, or let it lock when it isn't used for a while or when Obsidian goes to the background (Encryption tab).",
  `Set a password of your own, at least ${SECURE_PASSWORD_MIN} characters, while the folder is open: Encryption tab, Per-Folder Passwords, pick the folder, “Set your own password…”. The recovery key keeps working, nothing in the folder is rewritten, and your other devices keep opening it with the recovery key they saved. If you change it later, a device that also saved the recovery key keeps opening the folder with it; one that saved only the old password asks for the new one. If you forget the password, the unlock window's “Forgot your password? Use the recovery key” opens the folder and lets you choose a new one. A converted folder already has your password and no recovery key: its button is “Change password…”, and the old password stops working once you change it.`,
  "Replace the folder's key, for when its password or recovery key may have got out: Encryption tab, Per-Folder Passwords, pick the folder while it's open, “Replace key…”. The folder gets a new key and a new recovery key (and a new password, if it has one of its own), then every note and attached file is encrypted again with it, one at a time; before each file changes, its old version is kept in the folder's “_old-key” folder. You can stop part-way and continue later; what isn't done yet keeps opening. Afterwards, “Remove the old copy” sends that folder where Obsidian's “Deleted files” setting says. Until then, “Open the old copy as a new folder…” below it makes a separate secure folder from it, which opens with the old password or recovery key: the notes are as they were when the key was replaced, without later changes, and the folder itself isn't touched. Replace key protects what's written from now on: copies that already exist elsewhere (backups, your sync service's history) still open with the old password or recovery key. Update Stashpad on every device first; each other device asks once for the new password or recovery key.",
  "Go back to a password that opened the folder before, if a change went wrong: Encryption tab, Per-Folder Passwords, pick the folder, “Go back to an earlier password…”, on the device where it was changed. Stashpad saves the folder's key file there before each change (“Back up a folder's key before it changes”). It works while the folder is locked and changes no notes. After “Replace key…” the passwords from before it can't come back (they still open its old copy, until you remove that).",
  "When an unlock window opens on a device that already has the folder's password or recovery key saved, you choose what happens to it: replace it with what you type, keep it, or forget it on this device. Forgetting removes Stashpad's copies in this device's keychain, but it may not catch every copy: system backups, another device, and backups or copies of the vault can still hold one.",
  "“Recolor across all Stashpads” (Settings, color aliases) changes the secure folders that are open too. Locked ones keep their colors until you recolor again with them open.",
  "Ordinary files dropped, copied or synced into a secure folder are encrypted by themselves while it's unlocked, and the readable copies are deleted. The message has Review, where you can move one out again. To be asked first: Encryption settings, Secure folders, “Files added to a secure folder”. Files that still aren't encrypted are in the list “Readable text that belongs to something encrypted” in the same settings.",
  "Older versions of Stashpad could leave a few plain files of their own in a secure folder (empty import and export folders, an OKF index note, author pages). None of them holds a secure note or its text. The command “Clean up leftover files in secure folders” lists them by kind and count and moves them to the trash after asking; Stashpad also offers it when such a folder opens.",
];

export const SECURE_HELP_NOT_YET: readonly string[] = [
  "Saving an attached file back out of the secure folder, dragging a file onto a note, and adding a whole folder of files at once.",
  "Due dates and reminders, the sidebar's pinned notes, drag and drop, and selecting several notes at once.",
  "Exports, Obsidian's own editor, search, backlinks, graph and embeds: secure notes aren't Markdown files, so the rest of Obsidian and other plugins can't see them.",
];

/** §8 of the design ("honest wording"): a goal, not a guarantee. */
export const SECURE_HELP_HONEST: readonly string[] = [
  "Stashpad is designed to keep a secure note's text out of files on disk. That's a design goal, not a guarantee: a bug, or a Stashpad feature that was missed, could still write some of it somewhere, for example into a cache or a log.",
  "While a note is shown, Obsidian draws it like any other note, so other plugins that change how notes look can see its text on screen. Stashpad leaves pictures linked from the web out of it until you press “Load picture”; a plugin that draws its own content can still fetch from the web, and so can an ordinary note that's embedded.",
  "Your operating system can move memory to disk (swap, sleep images), your keyboard's suggestions can learn words you type, and anything you copy, export, screenshot or paste elsewhere leaves Stashpad's protection.",
  "Some things can be seen on disk: the folder's name, how many notes it has (and how many are in its Deleted notes), roughly how long each one is, when each was last changed, and each note's id (its file name). The same goes for attached files: how many there are and roughly how big each is. Note titles, text, tags, file names and types, which note a file belongs to, and how notes sit inside each other can't.",
  "Adding a file encrypts a copy of it. The original stays where it was (your Downloads folder, the clipboard, another app): delete it there if it shouldn't stay readable. Neither pasting nor “Add files…” puts an unencrypted copy into the vault.",
  "Stashpad's file viewer has no Save or Download button, but PDFs open in your system's own PDF viewer, whose keyboard shortcuts can still print or save a copy.",
];

/** One binding as Help shows it: the chord(s) that actually fire, or "" for
 *  none. Mirrors matchBinding (src/view-keys.ts): with both chords set,
 *  useBoth fires both, otherwise preferRight picks one. */
export function activeChords(b: { primary: string; secondary: string; preferRight: boolean; useBoth?: boolean } | undefined): string[] {
  if (!b) return [];
  const p = b.primary ?? "", s = b.secondary ?? "";
  if (p && s) return b.useBoth ? [p, s] : [b.preferRight ? s : p];
  return [p || s].filter(Boolean);
}
