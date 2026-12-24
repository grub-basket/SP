import { trashVaultFile } from "./trash";
import { snapshotLockedSubtree, restoreLockedSnapshot, groupDirOf, removeGroupDir, groupDirSharedWith } from "./locked-group";
import { App, Menu, Notice, Platform } from "obsidian";
import { notify } from "./notify";
import { copyText } from "./cross-vault-clipboard";
import type StashpadPlugin from "./main";
import { buildStashpadLink } from "./deep-link";
import { ConfirmModal } from "./modals";
import { parentFollows } from "./locked-along";
import { readLockedMeta } from "./encryption-ops";
import { readId } from "./id-service";

/** Normalised descriptor for a locked (`.stashenc`) bundle, shared by every
 *  locked-menu site (the folder-view `openLockedMenu` and the two aggregate
 *  locked-row menus). Collapses the old `lk` / `LockedEntry` shapes. */
export interface LockedDescriptor {
  blob: string;
  rootId?: string | null;
  count: number;
  /** Folder used for the deep-link target AND for undo-stack ownership. */
  folder: string;
}

/** Delete a locked bundle — the `.stashenc` ciphertext + its `.stashmeta`
 *  sidecar — to Obsidian's trash, recoverable via the folder's undo stack.
 *  Single source of truth for all three locked-menu sites (was triplicated).
 *
 *  Captures the bytes + sidecar + registry entry BEFORE removing anything so
 *  undo can fully restore. `onChange` repaints the caller's view. */
export async function deleteLockedBundleWithUndo(
  app: App,
  plugin: StashpadPlugin,
  d: LockedDescriptor,
  onChange: () => void,
): Promise<void> {
  const blobPath = d.blob;
  const metaPath = blobPath.replace(/\.stashenc$/, ".stashmeta");
  const adapter = app.vault.adapter;
  // 0.636.0: every file of the locked subtree (a split one's parts too) and its
  // sidecar, so undo puts back exactly what was there.
  const snap = await snapshotLockedSubtree(adapter, blobPath, metaPath);
  if (!snap) { notify("Couldn't read the encrypted file to delete it."); return; }
  const partPaths = snap.files.map((f) => f.path).filter((p) => p !== blobPath && p !== metaPath);
  const groupDir = await groupDirOf(adapter, blobPath);
  const prevEntry = (plugin.settings.lockedSubtrees ?? []).find((x) => x.blob === blobPath) ?? null;

  // Trash both files: Obsidian trash when the TFile is indexed (recoverable
  // there), adapter.remove as a fallback when the index lags. Contents are
  // captured above, so the undo entry can restore either way.
  const trashByPath = async (path: string): Promise<void> => {
    const tf = app.vault.getAbstractFileByPath(path);
    if (tf) { try { await trashVaultFile(app, tf); return; } catch { /* fall through */ } }
    try { if (await adapter.exists(path)) await adapter.remove(path); } catch { /* non-fatal */ }
  };
  // 0.713.3: the note above it, as its sidecar says, and the id that note has now.
  const under = readId((await readLockedMeta(app, blobPath))?.parentId);
  let underNow = under, deleted = false;
  const doDelete = async (): Promise<void> => {
    deleted = true;
    // The handle first: once it's gone nothing shows this locked note, and
    // the parts left (if a trash below fails) are sealed and harmless.
    await trashByPath(blobPath);
    await trashByPath(metaPath);
    // Fix review 2: another locked file using the same parts folder (a
    // put-back remainder next to the whole copy) still needs those parts:
    // they stay (this note's own are sealed leftovers for "Clean up
    // leftovers"; without the key, which are its own can't be told).
    const sharedWith = groupDir
      ? await groupDirSharedWith(adapter, blobPath, groupDir, (plugin.settings.lockedSubtrees ?? []).map((x) => x.blob), undefined, (p, n) => plugin.readFirstBytes(p, n))
      : null;
    if (!sharedWith) {
      // Blind review round 3: the parts folder goes to the trash WHOLE (as
      // `<groupId>/` with `0.stashpart`, `1.stashpart`, …) so a split note can
      // still be put back from the trash by hand after the undo is gone.
      const gdf = groupDir ? app.vault.getAbstractFileByPath(groupDir) : null;
      let trashedWhole = false;
      if (gdf) { try { await trashVaultFile(app, gdf); trashedWhole = !(await adapter.exists(groupDir!)); } catch { /* per file below */ } }
      if (!trashedWhole) for (const p of partPaths) await trashByPath(p);
      await removeGroupDir(adapter, groupDir);
    }
    plugin.settings.lockedSubtrees = (plugin.settings.lockedSubtrees ?? []).filter((x) => x.blob !== blobPath);
    await plugin.saveSettings();
    onChange();
  };
  const doRestore = async (): Promise<void> => {
    // 0.637.0 (Convert to secure folder, blind review round 45): never back
    // into a folder that is secure now, or on its hold (a title-named locked
    // file and its plain sidecar there).
    if (plugin.secureFolderOf(blobPath.slice(0, Math.max(0, blobPath.lastIndexOf("/"))))) {
      throw new Error("Its folder is a secure folder now, so the encrypted note can't be put back there. It stays in the trash.");
    }
    // Parts before the handle (restoreLockedSnapshot's order); skips any file
    // that's already back.
    await restoreLockedSnapshot(adapter, snap, blobPath);
    if (prevEntry && !(plugin.settings.lockedSubtrees ?? []).some((x) => x.blob === blobPath)) {
      plugin.settings.lockedSubtrees = [...(plugin.settings.lockedSubtrees ?? []), prevEntry];
      await plugin.saveSettings();
    }
    deleted = false;
    if (under && underNow && under !== underNow) await parentFollows(plugin, blobPath, new Map([[under, underNow]]));
    onChange();
  };

  await doDelete();
  plugin.getUndoStack(d.folder).push({
    // It goes by the file, whatever ids notes have (0.713.0), but what it puts back
    // names the note above it (0.713.3).
    ids: () => (underNow ? [underNow] : []), away: () => (deleted ? [d.rootId ?? ""] : []),
    follow: (renames) => { underNow = renames.get(underNow ?? "") ?? underNow; },
    label: d.count > 1 ? "Delete encrypted notes" : "Delete encrypted note",
    undo: doRestore,
    redo: doDelete,
  });
  notify(d.count > 1 ? "Encrypted notes deleted — undo to restore." : "Encrypted note deleted — undo to restore.");
}

export interface LockedMenuConfig {
  app: App;
  plugin: StashpadPlugin;
  descriptor: LockedDescriptor;
  /** Unlock item label — "Decrypt (unlock)" (in place) or "Unlock & restore". */
  unlockLabel: string;
  /** What the unlock item does (in-place decrypt vs restore-to-parent). */
  onUnlock: () => void | Promise<void>;
  /** Repaint after a delete / change. */
  onChange: () => void;
  /** Folder view (true) renders the full openNoteMenu-parity item set including
   *  the "unlock first" notice mirrors; the aggregate rows (false) render the
   *  trimmed set. This flag selects between the two exact layouts. */
  fullParity: boolean;
  /** Folder view confirms before delete; aggregate relies on undo. */
  confirmDelete: boolean;
}

/** Populate `menu` with the locked-bundle action set. The single builder behind
 *  `openLockedMenu` (view.ts) and `attachLockedRowMenu` (aggregate-view.ts).
 *  Copy-link + exports are always grouped under a "Share & export ▸" submenu. */
export function populateLockedMenu(menu: Menu, cfg: LockedMenuConfig): void {
  const { app, plugin, descriptor: d } = cfg;
  const unlockFirst = (verb: string): Notice => new Notice(`Unlock this note first to ${verb}.`);
  const fullPathOf = (p: string): string => {
    if (Platform.isMobile) return p;
    try { return (app.vault.adapter as unknown as { getFullPath?: (x: string) => string })?.getFullPath?.(p) || p; } catch { return p; }
  };
  const copyLink = (): void => {
    const link = buildStashpadLink({ vault: app.vault.getName(), folder: d.folder, note: d.rootId!, run: ["reveal"] });
    void copyText(link).then((ok) => {
        if (!ok) return;
        notify("Stashpad link copied.");
        // A locked note has no readable title (that is the point of it), so the
        // log carries the folder and the link and nothing it would have to
        // decrypt to know.
        void plugin.recordLink({ kind: "shared", url: link, folder: d.folder, noteId: d.rootId!, view: null, title: null, outcome: "copied" });
    });
  };

  // Shared item factories -----------------------------------------------------
  const addShareSubmenu = (): void => {
    menu.addItem((i: any) => {
      i.setTitle("Share & export").setIcon("share-2");
      const sub = typeof i.setSubmenu === "function" ? i.setSubmenu() : null;
      if (sub && typeof sub.addItem === "function") {
        sub.addItem((s: any) => { s.setTitle("Copy Stashpad link").setIcon("link"); if (d.rootId) s.onClick(() => copyLink()); else s.setDisabled(true); });
        sub.addItem((s: any) => s.setTitle("Export to .stash…").setIcon("package").onClick(() => { void plugin.exportLockedSubtree(d.blob); }));
        if (plugin.settings.okfEnabled) sub.addItem((s: any) => s.setTitle("Export as OKF…").setIcon("book-marked").onClick(() => unlockFirst("export it as OKF")));
      } else if (d.rootId) {
        i.onClick(() => copyLink()); // degraded (no setSubmenu — never on the 1.13 floor)
      } else {
        i.setDisabled(true);
      }
    });
  };
  const addUnlock = (): void => { menu.addItem((i: any) => i.setTitle(cfg.unlockLabel).setIcon("unlock").onClick(() => void cfg.onUnlock())); };
  const addShowInFinder = (): void => {
    if (Platform.isMobile) return;
    const osManager = Platform.isMacOS ? "Finder" : Platform.isWin ? "File Explorer" : "file manager";
    menu.addItem((i: any) => i.setTitle(`Show in ${osManager}`).setIcon("folder-search").onClick(() => {
      try {
        const shell = (window as unknown as { require?: (m: string) => { shell?: { showItemInFolder?: (p: string) => void } } }).require?.("electron")?.shell;
        const fullPath = (app.vault.adapter as unknown as { getFullPath?: (x: string) => string })?.getFullPath?.(d.blob);
        if (fullPath && shell?.showItemInFolder) shell.showItemInFolder(fullPath);
      } catch (err) { console.warn("[Stashpad] showItemInFolder failed", err); }
    }));
  };
  const addCopyPath = (): void => {
    menu.addItem((i: any) => i.setTitle("Copy encrypted file path").setIcon("copy").onClick(() => {
      void copyText(fullPathOf(d.blob)).then((ok) => { if (ok) notify("Path copied."); });
    }));
  };
  const addDelete = (): void => {
    menu.addItem((i: any) => {
      i.setTitle(d.count > 1 ? "Delete encrypted notes…" : "Delete encrypted note…").setIcon("trash-2");
      i.setWarning?.(true);
      i.onClick(() => {
        if (cfg.confirmDelete) {
          new ConfirmModal(
            app,
            d.count > 1 ? `Delete ${d.count} encrypted notes?` : "Delete encrypted note?",
            "The encrypted file moves to Obsidian's trash (recoverable there). You'll still need your password to read it if you restore it.",
            "Delete",
            async (ok: boolean) => { if (ok) await deleteLockedBundleWithUndo(app, plugin, d, cfg.onChange); },
          ).open();
        } else {
          void deleteLockedBundleWithUndo(app, plugin, d, cfg.onChange);
        }
      });
    });
  };

  // Two exact layouts ---------------------------------------------------------
  if (cfg.fullParity) {
    // Folder-view locked row: full openNoteMenu parity. Actions that need the
    // decrypted note show an "unlock first" notice; the rest act on ciphertext.
    menu.addItem((i: any) => i.setTitle("Open in new Stashpad tab").setIcon("layout-grid").onClick(() => unlockFirst("open it in a tab")));
    menu.addItem((i: any) => i.setTitle("Open in Obsidian editor").setIcon("file-text").onClick(() => unlockFirst("open it in the editor")));
    menu.addItem((i: any) => i.setTitle("Focus in Stashpad").setIcon("arrow-right").onClick(() => unlockFirst("focus it")));
    menu.addSeparator();
    menu.addItem((i: any) => i.setTitle("Split note…").setIcon("split").onClick(() => unlockFirst("split it")));
    menu.addItem((i: any) => i.setTitle("Copy text").setIcon("copy").onClick(() => unlockFirst("copy its text")));
    menu.addItem((i: any) => i.setTitle("Clone (duplicate / copy)").setIcon("files").onClick(() => unlockFirst("clone it")));
    menu.addItem((i: any) => i.setTitle("Fork into a separate note…").setIcon("git-branch").onClick(() => unlockFirst("fork it")));
    addShareSubmenu();
    addUnlock();
    addShowInFinder();
    addCopyPath();
    menu.addSeparator();
    menu.addItem((i: any) => i.setTitle("Move to…").setIcon("move").onClick(() => unlockFirst("move it")));
    menu.addItem((i: any) => i.setTitle("Move to Home").setIcon("home").onClick(() => unlockFirst("move it")));
    menu.addItem((i: any) => i.setTitle("Pin to sidebar").setIcon("pin").onClick(() => unlockFirst("pin it")));
    menu.addItem((i: any) => i.setTitle("Pin to top of list").setIcon("arrow-up-to-line").onClick(() => unlockFirst("pin it")));
    menu.addItem((i: any) => i.setTitle("Set color…").setIcon("palette").onClick(() => unlockFirst("set its color")));
    menu.addItem((i: any) => i.setTitle("Task").setIcon("check-circle-2").onClick(() => unlockFirst("change its task state")));
    menu.addSeparator();
    addDelete();
  } else {
    // Aggregate locked row: trimmed set.
    addUnlock();
    addShareSubmenu();
    menu.addSeparator();
    addShowInFinder();
    addCopyPath();
    menu.addSeparator();
    addDelete();
  }
}
