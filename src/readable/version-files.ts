/** Saved versions that are still readable: what the three kinds of them share. */
import { Modal, Setting } from "obsidian";
import type StashpadPlugin from "../main";
import { editHistoryRefusal } from "../edit-history";
import { readLockedMeta } from "../encryption-ops";
import { readId } from "../id-service";
import { readLockedEntries } from "../locked-group";
import { inLockBatch, type LockBatch } from "../lock-batch";
import type { LockedFile } from "../locked-files";
import { notify } from "../notify";
import { splitFrontmatter } from "../stash-package";
import { ROOT_ID } from "../types";
import type { Look, Outcome, ReadableItem } from "./types";

/** `at` / `id`: where NoteHistoryStore keeps them. `label`: names no note. */
export interface VersionRef { at: string; id: string; label: string }

const nameOf = (f: string): string => f.split("/").pop() || f;
export const notes = (n: number): string => (n === 1 ? "1 note" : `${n} notes`);

/** One line of the list: the versions of one folder. `seal`: the locked files they
 *  may belong in; without it they can only be removed. */
export function versionsItem(plugin: StashpadPlugin, key: string, where: string, refs: readonly VersionRef[], more: { note?: string; seal?: { look: Look; files: readonly LockedFile[] } } = {}): ReadableItem {
  const n = refs.length, seal = more.seal;
  return {
    key, where, size: n, note: more.note, mark: refs.map((r) => `${r.at}\0${r.id}`).sort().join("\0"),
    what: `Earlier versions of ${notes(n)}`,
    open: { label: "Show", run: () => new VersionFilesModal(plugin, where, refs).open() },
    ...(seal ? { encrypt: { run: () => sealVersions(plugin, where, refs.map((r) => r.id), seal.files, seal.look) } } : {}),
    remove: {
      label: "Delete",
      warn: `The earlier versions of ${notes(n)} are deleted for good. They don't go to any trash, so this can't be undone. The notes themselves stay as they are.`,
      run: () => discardAll(plugin, refs),
    },
  };
}

async function discardAll(plugin: StashpadPlugin, refs: readonly VersionRef[]): Promise<Outcome> {
  let left = 0;
  for (const r of refs) if (!(await plugin.history.discard(r.at, r.id))) left++;
  return left ? `The versions of ${notes(left)} couldn't be removed: the disk refused. They're still readable. Try again later.` : null;
}

/** Put versions into the locked files of the notes they belong to: each is
 *  unlocked and locked again, which takes them along. */
function sealVersions(plugin: StashpadPlugin, folder: string, ids: readonly string[], files: readonly LockedFile[], look: Look): Promise<Outcome> {
  return inLockBatch(plugin, (batch) => sealEach(plugin, folder, ids, files, look, batch));
}
async function sealEach(plugin: StashpadPlugin, folder: string, ids: readonly string[], files: readonly LockedFile[], look: Look, batch: LockBatch): Promise<Outcome> {
  const why = editHistoryRefusal(plugin.app);
  if (why) return why; // what's unlocked here couldn't be locked again
  const a = plugin.app.vault.adapter, left = new Set(ids), said: string[] = [];
  for (const l of files) {
    if (!left.size) break;
    // Encrypted trash isn't unlocked for this, nor a whole folder.
    if (l.deleted || l.raw) continue;
    const dek = await plugin.ensureFolderUnlocked(l.dir);
    if (!dek) { if (!said.length) return ""; break; }
    const inside = await idsInside(a, l.blob, dek).catch(() => null);
    if (!inside) { said.push("A locked note couldn't be read."); continue; }
    const mine = [...left].filter((id) => inside.has(id));
    if (!mine.length) continue;
    const meta = await readLockedMeta(plugin.app, l.blob), parent = readId(meta?.parentId);
    // Unlocked without the note it's under, it would end up at the top of the list.
    if (parent && parent !== ROOT_ID && !look.notes.has(parent)) { said.push("A locked note is under another one that's locked too. Unlock that one first."); continue; }
    for (const id of mine) if (folder !== l.dir) await plugin.history.moveTo(folder, l.dir, id);
    const r = await plugin.unlockBundleAtResult(l.blob, { silent: true });
    if (!r.ok || !r.rootId) { said.push("A locked note couldn't be unlocked, so its versions stay."); continue; }
    const again = await plugin.lockNoteSubtree(l.dir, r.rootId, readId(meta?.prevSibling), { silent: true, leaveElsewhere: true, batch, ...(meta?.title ? {} : { hideTitle: true }) });
    plugin.refreshOpenViewsForFolder(l.dir);
    if (!again) { said.push(`A note in “${nameOf(l.dir)}” was unlocked for this and couldn't be locked again. Lock it from its menu.`); continue; }
    for (const id of mine) if (!(await plugin.history.stores(folder, id)) && !(await plugin.history.stores(l.dir, id))) left.delete(id);
  }
  if (!left.size) return said.length ? said.join(" ") : null;
  return `${said.length ? said.join(" ") : "None of the locked notes there holds them."} The versions of ${notes(left.size)} are still readable.`;
}

/** The ids of the notes in a locked file. Nothing is written. */
async function idsInside(a: unknown, blob: string, dek: Uint8Array): Promise<Set<string>> {
  const { entries } = await readLockedEntries(a as Parameters<typeof readLockedEntries>[0], blob, dek), out = new Set<string>();
  for (const [name, data] of Object.entries(entries)) {
    if (!name.startsWith("notes/") || !name.endsWith(".md")) continue;
    const id = readId(splitFrontmatter(new TextDecoder().decode(data)).fm.id);
    if (id) out.add(id);
  }
  return out;
}

class VersionFilesModal extends Modal {
  constructor(private plugin: StashpadPlugin, private where: string, private refs: readonly VersionRef[]) { super(plugin.app); }
  onOpen(): void {
    this.titleEl.setText(`Earlier versions in “${nameOf(this.where)}”`);
    this.contentEl.createEl("p", { cls: "setting-item-description", text: "Anyone who has the vault can read these. Show them here to see what they say." });
    for (const r of this.refs) {
      const box = this.contentEl.createDiv();
      let text: HTMLElement | null = null;
      new Setting(box).setName(r.label).addButton((b) => b.setButtonText("Show").onClick(async () => {
        if (text) { text.remove(); text = null; b.setButtonText("Show"); return; }
        const all = await this.plugin.history.everything(r.at, r.id);
        if (text) return;
        if (!all.length) { notify("Those versions aren't there any more."); return; }
        b.setButtonText("Hide");
        text = box.createDiv({ cls: "stashpad-readable-versions" });
        for (const e of all.sort((x, y) => y.t - x.t)) {
          text.createEl("p", { cls: "setting-item-description", text: new Date(e.t).toLocaleString() });
          text.createEl("pre", { text: e.b });
        }
      }));
    }
  }
  onClose(): void { this.contentEl.empty(); }
}
