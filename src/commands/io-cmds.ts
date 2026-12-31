import { trashVaultFile } from "../trash";
import { momentFn } from "../obsidian-internals";
import { notify } from "../notify";
import { FuzzySuggestModal, Notice, TFile, moment } from "obsidian";
import { ROOT_ID, type StashpadId, type TreeNode } from "../types";
import { buildStashZip, buildFilteredZip, importStashZip, STASH_EXT, ImportRefused, type ExportContent } from "../stash-package";
import { argon2Available, encryptStash, resolveStashBytes, STASH_KDF_INFO } from "../stash-crypto";
import { readLockedZip } from "../locked-group";
import { UNTRUSTED_CAPS, unzipCapsProblem } from "../zip";
import { secretIdForStashName } from "../passphrase";
import { ExportStashModal } from "../modals";
import { readLockedMeta } from "../encryption-ops";
import { exportSubpath, exportTarget, isInExportFolder } from "../export-folder";
import type { StashpadView } from "../view";
import type StashpadPlugin from "../main";

/** .stash import/export command group extracted from StashpadView
 *  (view-split stage 5). Free functions taking the view. Behavior is
 *  identical to when these lived inline as `cmd*` methods. */

/** Sanitize a user-supplied export base name to a safe filename stem. */
function safeBaseName(name: string): string {
  return name.replace(/[^\w.-]+/g, "_").replace(/^\.+/, "").slice(0, 60) || "stash-export";
}

export async function cmdExportStash(view: StashpadView, rootNode?: TreeNode): Promise<void> {
  const roots = collectExportRoots(view, rootNode);
  if (roots.length === 0) { new Notice("Nothing to export."); return; }
  const all = collectExportSubtree(view, roots);
  if (all.length === 0) { new Notice("No exportable notes (no files attached)."); return; }
  // 0.59.0: multi-note exports include the source folder name so the
  // exported filename tells you where it came from. Single-note exports use
  // the note's title since it's already unique.
  const folderTag = (view.noteFolder.split("/").pop() || view.noteFolder).trim();
  const defaultBase = roots.length === 1
    ? view.titleForNode(roots[0])
    : `${folderTag}-${roots.length}notes`;
  // 0.167.0: unified export modal — pick Content (full/frontmatter/body) + Format
  // (.stash / OKF / plain .zip). Route by the effective format the modal returns.
  new ExportStashModal(view.app, defaultBase, all.length, (c) => {
    if (c.format === "stash") void runExport(view, roots, all, c.baseName, c.password, c.remember);
    else if (c.format === "okf") void runOkfExport(view, roots, all, c.baseName, c.okf);
    else void runPlainZipExport(view, roots, all, c.baseName, c.content);
  }, { kdfProbe: argon2Available, okfEnabled: view.plugin.settings.okfEnabled }).open();
}

/** Export an ALREADY-LOCKED subtree (a `.stashenc` blob) as a shareable `.stash`.
 *  Feedback #4 / Option B: the original blob is left UNTOUCHED — we decrypt a virtual
 *  copy with the folder key (in memory), then re-encrypt it under a NEW password the
 *  user types in the normal export modal. The recipient opens it with that password.
 *  (The blob itself is DEK-encrypted, not password-encrypted, so it isn't shareable
 *  as-is — hence the re-encrypt.) */
export async function cmdExportLockedBlob(plugin: StashpadPlugin, blobPath: string): Promise<void> {
  const residentFolder = blobPath.replace(/\/[^/]*$/, "").replace(/\/+$/, "");
  const dek = await plugin.ensureFolderUnlocked(residentFolder);
  if (!dek) return; // not configured / cancelled / wrong password
  let zip: Uint8Array;
  try {
    // 0.636.0: a one-file bundle or a split subtree; a split one with a part
    // that won't open is refused rather than exported short.
    zip = await readLockedZip(plugin.app.vault.adapter, blobPath, dek);
  } catch (e) { notify(`Couldn't decrypt this note to export it: ${(e as Error).message}`); return; }
  finally { dek.fill(0); }
  // 0.648.0 (review round 2): a locked note may hold more than a `.stash`
  // import accepts (an import from a file is untrusted: tighter limits), so
  // this export couldn't be imported back. Said up front, not discovered
  // when it's needed as a backup.
  const tooBig = unzipCapsProblem(zip, UNTRUSTED_CAPS);
  if (tooBig) new Notice(`Heads up: this locked note is too big for Stashpad to import back from a .stash file (${tooBig}). Keep the locked note itself as the copy to restore from.`, 15000);
  const meta = await readLockedMeta(plugin.app, blobPath);
  const entry = (plugin.settings.lockedSubtrees ?? []).find((x) => x.blob === blobPath);
  const base = entry?.title || meta?.title || "locked-note";
  const count = entry?.count ?? meta?.count ?? 1;
  new ExportStashModal(plugin.app, base, count, (c) => {
    void deliverLockedExport(plugin, residentFolder, c.baseName, zip, c.password, c.remember);
  }, { kdfProbe: argon2Available, locked: true }).open();
}

async function deliverLockedExport(plugin: StashpadPlugin, folder: string, baseName: string, zip: Uint8Array, password: string | null, remember = false): Promise<void> {
  try {
    let buf = zip; let encNote = "";
    if (password) {
      const enc = await encryptStash(buf, password); buf = enc.data;
      const info = STASH_KDF_INFO[enc.kdf];
      encNote = info.strong ? ` (encrypted · ${info.label})` : ` (encrypted · ${info.label} — Argon2id unavailable here, weaker)`;
    }
    const stamp = (moment as unknown as (...a: unknown[]) => { format(f: string): string })().format("YYYYMMDD-HHmmss");
    const { folder: exportFolder, base: outBase } = await exportTarget(plugin.app, folder, plugin.settings.exportFolder, `${safeBaseName(baseName)}-${stamp}`, [`.${STASH_EXT}`]);
    const outPath = `${exportFolder}/${outBase}.${STASH_EXT}`;
    await plugin.app.vault.createBinary(outPath, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
    if (remember && password) {
      try { (plugin.app as unknown as { secretStorage?: { setSecret(id: string, v: string): void } }).secretStorage?.setSecret(secretIdForStashName(outBase), password); }
      catch (e) { console.warn("[Stashpad] couldn't save export passphrase", e); }
    }
    new Notice(`Exported encrypted note${encNote} → ${outPath}`, 0);
  } catch (e) { notify(`Export failed: ${(e as Error).message}`); console.error(e); }
  finally { try { zip.fill(0); } catch { /* */ } } // wipe the decrypted plaintext copy
}

/** 0.167.0: OKF bundle delivery (invoked from the unified export modal when Format
 *  = OKF). Delegates the actual bundle build to plugin.exportOkf (okf-export.ts). */
async function runOkfExport(view: StashpadView, roots: TreeNode[], all: TreeNode[], baseName: string, okf: { zip: boolean; targz: boolean }): Promise<void> {
  try {
    const leftOut: string[] = [];
    const written = await view.plugin.exportOkf(view.noteFolder, roots.map((r) => r.id), baseName, { zip: okf.zip, targz: okf.targz }, leftOut);
    if (!written.length) { new Notice("Nothing exported."); return; }
    // 0.710.1: the bundle takes this Stashpad's notes; the list shows a nested one's too.
    const locked = lockedLeftOutWords(view.plugin, view.noteFolder, all) + await view.plugin.notInCopy(view.noteFolder, roots.map((r) => r.id));
    view.plugin.notifications.show({
      message: `Exported OKF — ${written.length} file${written.length === 1 ? "" : "s"} → \`${view.noteFolder}/${exportSubpath(view.plugin.settings.exportFolder)}\`${leftOutWords(leftOut)}${locked}`,
      kind: leftOut.length || locked ? "warning" : "success", category: "export", affectedPaths: written, folder: view.noteFolder,
      actions: written[0] ? view.actionsForFile(written[0]) : undefined, duration: 0,
    });
    await view.log.append({ type: "stash_export", id: roots[0].id, payload: { okf: true, paths: written, noteCount: all.length, rootIds: roots.map((r) => r.id) } });
  } catch (e) { notify(`OKF export failed: ${(e as Error).message}`); console.error(e); }
}

/** 0.666.0 (TODO L254): locked notes under the exported ones aren't in an export;
 *  it didn't say so. "" when there are none. */
export function lockedLeftOutWords(plugin: StashpadPlugin, folder: string, exported: readonly { id: StashpadId }[]): string {
  const under = plugin.lockedSubtreesIndex(folder);
  let n = 0;
  for (const id of new Set(exported.map((x) => x.id))) for (const e of under.get(id) ?? []) n += Math.max(1, e.count || 0);
  return n ? `\n${n} locked note${n === 1 ? " isn't" : "s aren't"} in it. Unlock ${n === 1 ? "it" : "them"} first to include ${n === 1 ? "it" : "them"}.` : "";
}

const leftOutWords = (l: string[]): string => l.length ? `\n${l.length} linked file${l.length === 1 ? " isn't" : "s aren't"} in it. warnings.txt inside the export lists ${l.length === 1 ? "it" : "them"}.` : "";

/** 0.653.49 (review (n) r16 M2): a `.stash` over the limits an import accepts is
 *  still written, but not as if it were a backup that can be restored. */
export function warnIfTooBigToImport(zip: Uint8Array): void {
  const tooBig = unzipCapsProblem(zip, UNTRUSTED_CAPS);
  if (tooBig) new Notice(`Heads up: this export is too big for Stashpad to import back (${tooBig}). Keep the original notes, or export fewer at a time.`, 15000);
}

/** Build + write the .stash with the chosen base name, optionally encrypted,
 *  then notify. */
async function runExport(view: StashpadView, roots: TreeNode[], all: TreeNode[], baseName: string, password: string | null, remember = false): Promise<void> {
  try {
    const leftOut: string[] = [];
    let buf = await buildStashZip(view.app, {
      linkedFiles: true, leftOut,
      rootNotes: roots.filter((n) => !!n.file).map((n) => ({ id: n.id, file: n.file! })),
      allDescendants: all
        .filter((n) => !roots.some((r) => r.id === n.id))
        .filter((n) => !!n.file)
        .map((n) => ({ id: n.id, file: n.file! })),
      sourceFolder: view.noteFolder,
    });
    warnIfTooBigToImport(buf);
    const locked = lockedLeftOutWords(view.plugin, view.noteFolder, all);
    // 0.84.3: wrap the zip in an AES-GCM envelope when a password was set.
    // 0.84.15: surface which KDF was actually used (Argon2id, or the weaker
    // PBKDF2 fallback if Argon2's WASM couldn't run here).
    let encNote = "";
    if (password) {
      const enc = await encryptStash(buf, password);
      buf = enc.data;
      const info = STASH_KDF_INFO[enc.kdf];
      encNote = info.strong
        ? ` (encrypted · ${info.label})`
        : ` (encrypted · ${info.label} — Argon2id unavailable on this device, this export is weaker)`;
    }
    const stamp = momentFn().format("YYYYMMDD-HHmmss");
    const { folder: exportFolder, base: outBase } = await exportTarget(view.app, view.noteFolder, view.plugin.settings.exportFolder, `${safeBaseName(baseName)}-${stamp}`, [`.${STASH_EXT}`]);
    const outPath = `${exportFolder}/${outBase}.${STASH_EXT}`;
    await view.app.vault.createBinary(outPath, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
    // 0.85.4: optionally remember the passphrase in this vault's secret storage
    // (OS keychain), keyed deterministically by the filename so re-import on
    // this device can look it up. Best-effort — a keychain failure must not
    // fail the export (the file is already written + encrypted).
    if (remember && password) {
      const ss = (view.app as { secretStorage?: { setSecret(id: string, v: string): void } }).secretStorage;
      try { ss?.setSecret(secretIdForStashName(outBase), password); }
      catch (e) { console.warn("[Stashpad] couldn't save export passphrase to secret storage", e); }
    }
    await view.log.append({
      type: "stash_export",
      id: roots[0].id,
      payload: { path: outPath, noteCount: all.length, rootIds: roots.map((r) => r.id) },
    });
    view.plugin.notifications.show({
      message: `Exported ${all.length} note${all.length === 1 ? "" : "s"}${encNote} → \`${outPath}\`${leftOutWords(leftOut)}${locked}`,
      kind: leftOut.length || locked || (password && encNote.includes("weaker")) ? "warning" : "success",
      category: "export",
      affectedPaths: [outPath],
      folder: view.noteFolder,
      actions: view.actionsForFile(outPath),
      // 0.59.0: export toast stays open until user dismisses. With
      // keepOpen:true on the file actions, the user often wants to
      // click Reveal, glance, come back, and click Show in OS. The
      // 4s auto-dismiss was cutting that flow short.
      duration: 0,
    });
  } catch (e) {
    view.plugin.notifications.show({
      message: `Stashpad: export failed\nError: ${(e as Error).message}\nCheck disk space + write permissions on the export folder.`,
      kind: "error",
      category: "export",
    });
    console.error(e);
  }
}

/** 0.167.0: plain-.zip export (Format = plain .zip, any Content). Bundles the
 *  filtered markdown WITH referenced attachments — NOT a re-importable .stash
 *  (stripping frontmatter/body drops the id/parent structure re-import needs; and
 *  even for full content, this is the "open anywhere" archive without a manifest). */
async function runPlainZipExport(
  view: StashpadView,
  roots: TreeNode[],
  all: TreeNode[],
  baseName: string,
  content: ExportContent,
): Promise<void> {
  try {
    const notes = all.filter((n) => !!n.file).map((n) => ({ file: n.file! }));
    const leftOut: string[] = [];
    const buf = await buildFilteredZip(view.app, notes, content, leftOut);
    const locked = lockedLeftOutWords(view.plugin, view.noteFolder, all);

    const stamp = momentFn().format("YYYYMMDD-HHmmss");
    const { folder: exportFolder, base } = await exportTarget(view.app, view.noteFolder, view.plugin.settings.exportFolder, `${safeBaseName(baseName)}-${stamp}`, [".zip"]);
    const outPath = `${exportFolder}/${base}.zip`;
    await view.app.vault.createBinary(outPath, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);

    const scope = content === "frontmatter" ? "frontmatter only" : content === "body" ? "body only" : "full notes";
    await view.log.append({
      type: "stash_export",
      id: roots[0].id,
      payload: { path: outPath, noteCount: notes.length, rootIds: roots.map((r) => r.id), content },
    });
    view.plugin.notifications.show({
      message: `Exported ${notes.length} note${notes.length === 1 ? "" : "s"} (${scope}, plain .zip) → \`${outPath}\`${leftOutWords(leftOut)}${locked}`,
      kind: leftOut.length || locked ? "warning" : "success",
      category: "export",
      affectedPaths: [outPath],
      folder: view.noteFolder,
      actions: view.actionsForFile(outPath),
      duration: 0,
    });
  } catch (e) {
    view.plugin.notifications.show({
      message: `Stashpad: export failed\nError: ${(e as Error).message}\nCheck disk space + write permissions on the export folder.`,
      kind: "error",
      category: "export",
    });
    console.error(e);
  }
}

function collectExportRoots(view: StashpadView, node?: TreeNode): TreeNode[] {
  if (node?.file) return [node];
  const picked = view.getActionTargets();
  if (picked.length) return picked;
  const focused = view.enclosingNote();
  return focused ? [focused] : [];
}

function collectExportSubtree(view: StashpadView, roots: TreeNode[]): TreeNode[] {
  const seen = new Set<StashpadId>();
  const out: TreeNode[] = [];
  const walk = (n: TreeNode): void => {
    if (seen.has(n.id)) return;
    seen.add(n.id);
    if (n.file) out.push(n);
    for (const c of view.tree.getChildren(n.id)) walk(c);
  };
  for (const r of roots) walk(r);
  return out;
}

/** Import a .stash file from anywhere in the vault into the current Stashpad folder. */
export async function cmdImportStash(view: StashpadView): Promise<void> {
  const files = view.app.vault.getFiles().filter((f) => f.extension === STASH_EXT);
  if (files.length === 0) { new Notice("No .stash files found in this vault."); return; }
  const stashpads = view.plugin.discoverStashpadFolders();
  const exported = (f: TFile): boolean => isInExportFolder(f.path, view.plugin.settings.exportFolder, stashpads);
  files.sort((a, b) => Number(exported(a)) - Number(exported(b)));   // your own exports last
  const modal = new (class extends FuzzySuggestModal<TFile> {
    getItems(): TFile[] { return files; }
    getItemText(f: TFile): string { return f.path; }
    onChooseItem(f: TFile): void { void processStashFile(view, f); }
  })(view.app);
  modal.setPlaceholder("Pick a .stash file to import…");
  modal.open();
}

export async function processStashFile(view: StashpadView, file: TFile): Promise<void> {
  // Phase 2 review (n) round 3 M2: claim the bundle like the drop watcher and
  // the sweep do, so it isn't imported twice at once.
  const svc = view.plugin.importService;
  if (!svc.claimStash(file.path)) { notify(`"${file.name}" is already being imported.`); return; }
  const claimed = file.path; // 0.653.47: a partial import moves the file
  try { await processStashFileClaimed(view, file); } finally { svc.releaseStash(claimed); }
}

async function processStashFileClaimed(view: StashpadView, file: TFile): Promise<void> {
  try {
    const raw = new Uint8Array(await view.app.vault.readBinary(file));
    // 0.84.3: if encrypted, prompt + decrypt before the unchanged import path.
    // 0.85.4: try a passphrase remembered for this filename first (silent).
    const buf = await resolveStashBytes(view.app, raw, { secretId: secretIdForStashName(file.basename) });
    if (!buf) return; // user cancelled the password prompt — leave the file as-is
    const folder = view.noteFolder;
    const summary = await importStashZip(view.app, buf, folder, collectExistingIds(view), view.plugin.importService.bundleOptions(file, folder));
    view.tree.rebuild(view.noteFolder);
    view.render();
    await view.log.append({
      type: "stash_import",
      id: ROOT_ID,
      payload: {
        from: file.path, into: view.noteFolder,
        noteCount: summary.notesWritten,
        attachmentsWritten: summary.attachmentsWritten,
        collisionsRenamed: summary.collisionsRenamed,
      },
    });
    // 0.84.17: if this bundle was parked + a "Remind me later" reminder is
    // pending for it, drop it from the queue so the reminder never resurfaces.
    view.plugin.importService.clearPendingEncrypted(file.path);
    // 0.660.1 (review low L147): an export is the user's backup. It stays where
    // it is, whether everything came across or not.
    const backup = isInExportFolder(file.path, view.plugin.settings.exportFolder, view.plugin.discoverStashpadFolders());
    if (backup && summary.warnings.length) {
      const shown = summary.warnings.slice(0, 5).join("; ") + (summary.warnings.length > 5 ? `; and ${summary.warnings.length - 5} more` : "");
      view.plugin.notifications.show({
        message: `Imported ${summary.notesWritten} note${summary.notesWritten === 1 ? "" : "s"} from ${file.name}, but ${summary.warnings.length} item${summary.warnings.length === 1 ? "" : "s"} could not be brought in: ${shown}. The export file was kept.`,
        kind: "warning", category: "import", folder,
      });
      return;
    }
    // Phase 2 review (n) round 1: a partial import keeps the bundle and warns.
    if (summary.warnings.length) {
      await view.plugin.importService.keepPartialImport(file, folder, summary.warnings, summary.notesWritten);
      return;
    }
    // Send the source .stash to trash on success (respects user's deleted-files setting).
    if (!backup) { try { await trashVaultFile(view.app, file); } catch { /* ignore */ } }
    const parts = [`Imported ${summary.notesWritten} note${summary.notesWritten === 1 ? "" : "s"}`];
    if (summary.attachmentsWritten) parts.push(`+ ${summary.attachmentsWritten} attachment${summary.attachmentsWritten === 1 ? "" : "s"}`);
    if (summary.collisionsRenamed) parts.push(`(${summary.collisionsRenamed} id collision${summary.collisionsRenamed === 1 ? "" : "s"} renamed)`);
    if (summary.alreadyPresent) parts.push(`(${summary.alreadyPresent} already here, skipped)`);
    if (backup) parts.push("· the export file was kept");
    view.plugin.notifications.show({
      message: parts.join(" "),
      kind: "success",
      category: "import",
      folder: view.noteFolder,
    });
  } catch (e) {
    if (e instanceof ImportRefused) { await view.plugin.importService.sayRefused(file, e); return; }
    view.plugin.notifications.show({
      message: `Stashpad: import failed\nFile: \`${file.name}\`\nError: ${(e as Error).message}\nInspect with the buttons below — rename to .zip to crack it open in an archive tool.`,
      kind: "error",
      category: "import",
      affectedPaths: [file.path],
      // Reveal/Show actions on the source .stash so the user can
      // inspect the bad bundle. Failure path doesn't trash the file
      // (only success does), so it's still there to inspect.
      actions: view.actionsForFile(file.path),
    });
    console.error(e);
  }
}

function collectExistingIds(view: StashpadView): Set<StashpadId> {
  const out = new Set<StashpadId>();
  const walk = (id: StashpadId): void => {
    out.add(id);
    const node = view.tree.get(id);
    if (!node) return;
    for (const c of view.tree.getChildren(id)) walk(c.id);
  };
  walk(ROOT_ID);
  return out;
}
