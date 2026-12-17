// 0.644.0 (D, group 1, steps 1–5): "Clean up leftovers…" for a lockable
// folder. Replaces 0.636.0's "Remove the old copies…" (which deleted for
// good, and only one kind). The rules are in src/locked-leftover-rules.ts
// (pure, unit-tested); this file gathers the facts from the vault (read-only),
// shows kinds and counts (never names), and moves what the rules allow to the
// trash (Obsidian's "Deleted files" setting), with Undo while the files fit in
// memory. It refuses while the folder is being split or converted here, or
// another device's split claim is in force.
import { FuzzySuggestModal, Modal, TFolder, type App } from "obsidian";
import type StashpadPlugin from "./main";
import { notify } from "./notify";
import {
  isGroupIndex, groupIdOf, isGroupId, openGroupIndex, lockedSubtreeOpensFully, groupSignature, findStoredTwice, sameBytes,
  LOCKED_PARTS_DIR, OLD_BUNDLES_DIR, STASHOLD_EXT, SPLIT_TMP_EXT, FOREIGN_TMP_STALE_MS, killedWriteTempOld,
} from "./locked-group";
import { isEncryptedStash } from "./stash-crypto";
import { isConflictCopy } from "./conflict-copy";
import { classifyLeftovers, leftoverWords, removalLeftoverWords, ORPHAN_PARTS_MIN_AGE_MS, type LeftoverFacts, type LeftoverItem, type LeftoverPlan, type GroupRef, type RemovalLeftovers } from "./locked-leftover-rules";
import { CLAIM_EXT, claimPath, claimFresh, readOtherClaims, parseClaim } from "./split-claim";
import { isSplitting, splitDeviceCtx, splitScopeHas } from "./locked-split";
import { isConverting } from "./convert-busy";
import { trashPath } from "./trash";

const clean = (p: string): string => (p ?? "").replace(/^\/+|\/+$/g, "");
const baseName = (p: string): string => clean(p).split("/").pop() || clean(p);
const parentOf = (p: string): string => { const i = p.lastIndexOf("/"); return i < 0 ? "" : p.slice(0, i); };
/** Undo keeps the moved files in memory up to this much; above it they're
 *  still in the trash, but there's no Undo. */
const UNDO_LIMIT_BYTES = 100 * 1024 * 1024;

export interface LeftoverScan { facts: LeftoverFacts; plan: LeftoverPlan; keyed: boolean; }

/** Is a folder (or a parked file's folder) one of `folder`'s own: the folder,
 *  its archive, its trash, and their `_old-bundles`. Never a nested folder
 *  with its own key. */
function ownsDir(plugin: StashpadPlugin, folder: string, dir: string): boolean {
  const f = clean(folder);
  const base = dir.endsWith(`/${OLD_BUNDLES_DIR}`) ? dir.slice(0, -OLD_BUNDLES_DIR.length - 1) : dir;
  if (base === f) return true;
  // 0.647.0 (review low): the archive / trash folders themselves or inside
  // them (not `archive2`, `trashcan`), and a nested own-key folder only when
  // it's INSIDE this folder (a parent folder's key doesn't exclude anything).
  const under = (x: string): boolean => base === x || base.startsWith(`${x}/`);
  if (!under(`${f}/archive`) && !under(`${f}/trash`)) return false;
  return !plugin.encryption.ownKeyFolders().some((k) => k !== f && k.startsWith(`${f}/`) && under(k));
}

async function head(plugin: StashpadPlugin, p: string): Promise<Uint8Array | null> {
  try { return (await plugin.readFirstBytes(p, 64)) ?? new Uint8Array(await plugin.app.vault.adapter.readBinary(p)); } catch { return null; }
}
async function mtimeOf(plugin: StashpadPlugin, p: string): Promise<number | null> {
  try { const s = await plugin.app.vault.adapter.stat(p); return typeof s?.mtime === "number" ? s.mtime : null; } catch { return null; }
}

/** The newest time anything in a parts folder changed: its parts' modified
 *  times AND the folder's own. Blind review (0.645.0): "Unlock what's here"
 *  and "Put back" MOVE parts (a rename keeps each file's old time, and sync
 *  carries it), so parts only just moved in can look months old; the folder
 *  itself changes when they arrive, and each file is created on this device
 *  when it arrives. Null when any time can't be read (then
 *  it's never called old). An empty folder: its own time. */
export async function partsNewest(plugin: StashpadPlugin, dir: string): Promise<number | null> {
  // Created OR modified, whichever is later: a sync tool can carry a file's
  // modified time across, but the file is created on this device when it
  // arrives.
  const touched = async (p: string): Promise<number | null> => {
    try {
      const st = await plugin.app.vault.adapter.stat(p);
      const m = typeof st?.mtime === "number" ? st.mtime : null;
      const c = typeof st?.ctime === "number" ? st.ctime : null;
      return m === null && c === null ? null : Math.max(m ?? 0, c ?? 0);
    } catch { return null; }
  };
  const own = await touched(dir);
  if (own === null) return null;
  let newest = own;
  try {
    for (const q of (await plugin.app.vault.adapter.list(dir)).files) {
      const t = await touched(q);
      if (t === null) return null;
      newest = Math.max(newest, t);
    }
  } catch { return null; }
  return newest;
}

/** Read-only look at `folder`'s sealed leftovers. `key` (the folder's) lets
 *  it check that split copies open completely and find notes stored twice;
 *  without it those are kept as "can't be checked". */
export async function scanLeftovers(plugin: StashpadPlugin, folder: string, key: Uint8Array | null): Promise<LeftoverScan> {
  const app = plugin.app, a = app.vault.adapter;
  const f = clean(folder);
  const now = Date.now();
  const facts: LeftoverFacts = { refs: {}, oldCopies: [], opens: {}, partDirs: [], tmps: [], twice: [], claims: [] };
  const addRef = (id: string, r: GroupRef): void => { (facts.refs[id] ??= []).push(r); };
  const liveInScope: string[] = [];
  const ctx = splitDeviceCtx(plugin);

  // Every file that can name a group id, vault-wide (a locked note moved to
  // another folder still uses its parts).
  for (const file of app.vault.getFiles()) {
    const ext = file.extension;
    if (ext !== "stashenc" && ext !== SPLIT_TMP_EXT && ext !== STASHOLD_EXT) continue;
    const p = file.path;
    const dir = parentOf(p);
    const mine = ownsDir(plugin, f, dir);
    const h = await head(plugin, p);
    const id = h && isGroupIndex(h) ? groupIdOf(h) : null;
    // Blind review (0.644.0): only a file that reads as a split index with
    // its id, or as a one-file locked bundle, is known. Anything else
    // (unreadable, empty, damaged, cut short) may name a group, so nothing
    // is called unused while one exists.
    const oneFile = !!h && !isGroupIndex(h) && isEncryptedStash(h);
    // Fix review: what a killed write left at a temp's path (an empty file,
    // or a cut-short start of the index header, all of it read), with no
    // change for over a day (created or modified on this device), is known
    // garbage: it no longer blinds the whole scan, and goes as a dropped
    // split (the file only, to the trash, with Undo).
    const garbageOld = ext === SPLIT_TMP_EXT && !id && await killedWriteTempOld(a, p, h, now);
    // Re-review: a temp index is always a split index, so one-file bytes in
    // a `.stashsplit` are unknown too.
    if (!id && (!oneFile || ext === SPLIT_TMP_EXT) && !garbageOld) facts.unreadable = true;
    if (ext === STASHOLD_EXT) {
      const b = p.slice(p.lastIndexOf("/") + 1, -(STASHOLD_EXT.length + 1));
      const nameId = isGroupId(b.slice(0, 32)) && !/^[0-9a-f]/.test(b.slice(32)) ? b.slice(0, 32) : null;
      // An "Unlock what's here" remainder is named `<id>-unread…` (as
      // isParkedGroupFile reads it): a remainder by name even if its bytes
      // can't be read.
      const unreadName = /-unread/i.test(b);
      if (id) addRef(id, { path: p, kind: "remainder" });
      else if (unreadName && nameId) addRef(nameId, { path: p, kind: "remainder" });
      if (mine) {
        // Removable as an old copy only when it reads as a one-file bundle
        // (the old rule): a remainder by bytes or name stays, an unknown one
        // is kept unread.
        const isIndex: boolean | null = unreadName || (!!h && isGroupIndex(h)) ? true : oneFile ? false : null;
        facts.oldCopies.push({ path: p, id: nameId, isIndex });
      }
      continue;
    }
    if (ext === SPLIT_TMP_EXT) {
      if (id) addRef(id, { path: p, kind: "tmp" });
      if (mine && splitScopeHas(f, p)) {
        const blob = p.replace(new RegExp(`\\.${SPLIT_TMP_EXT}$`), ".stashenc");
        const m = await mtimeOf(plugin, p);
        const blobThere = await a.exists(blob);
        // Review low: the WHOLE files equal, not only the group id (a damaged
        // index with an intact header must not make the temp look spare).
        let same = false;
        if (blobThere && id) {
          const bh = await head(plugin, blob);
          if (bh && isGroupIndex(bh) && groupIdOf(bh) === id) {
            try { same = sameBytes(new Uint8Array(await a.readBinary(blob)), new Uint8Array(await a.readBinary(p))); } catch { same = false; }
          }
        }
        facts.tmps.push({
          path: p, id,
          blobThere,
          blobSameGroup: same,
          parkedThere: !!id && await a.exists(`${dir ? `${dir}/` : ""}${OLD_BUNDLES_DIR}/${id}.${STASHOLD_EXT}`),
          foreignFresh: !(id && ctx.ours(id)) && (m === null || now - m < FOREIGN_TMP_STALE_MS),
          ...(garbageOld ? { garbageOld: true } : {}),
        });
      }
      continue;
    }
    if (!id) continue; // a one-file locked note: no parts
    const trash = plugin.isTrashBlobPath(p);
    addRef(id, { path: p, kind: trash ? "trash" : "live" });
    if (mine && !dir.split("/").some((s) => s === LOCKED_PARTS_DIR || s === OLD_BUNDLES_DIR)) liveInScope.push(p);
  }

  // Does each group an old copy belongs to open completely? (Key needed; only
  // the locked notes in this folder's scope are checked.)
  if (key) {
    const want = new Set<string>();
    for (const o of facts.oldCopies) if (o.isIndex === false && o.id) for (const r of facts.refs[o.id] ?? []) if (liveInScope.includes(r.path)) want.add(r.path);
    for (const p of want) {
      try { facts.opens[p] = await lockedSubtreeOpensFully(a, p, key); } catch { facts.opens[p] = false; }
    }
  }

  // Parts folders in scope.
  for (const fo of app.vault.getAllFolders()) {
    const p = fo.path;
    const id = p.slice(p.lastIndexOf("/") + 1);
    if (!isGroupId(id) || !p.endsWith(`/${LOCKED_PARTS_DIR}/${id}`)) continue;
    const holder = parentOf(parentOf(p));
    if (!ownsDir(plugin, f, holder)) continue;
    facts.partDirs.push({ path: p, id, newest: await partsNewest(plugin, p) });
  }

  // Notes stored twice (key needed: the indexes are opened).
  if (key) {
    const items: { path: string; signature: string; id: string }[] = [];
    for (const p of liveInScope) {
      if (plugin.isTrashBlobPath(p)) continue;
      try {
        const bytes = new Uint8Array(await a.readBinary(p));
        const idx = await openGroupIndex(bytes, key);
        items.push({ path: p, signature: groupSignature(idx), id: idx.groupId });
      } catch { /* doesn't open: not counted */ }
    }
    const reg = new Set((plugin.settings.lockedSubtrees ?? []).map((e) => e.blob));
    for (const set of findStoredTwice(items)) {
      const out: { path: string; id: string; primary: boolean }[] = [];
      for (const p of set) {
        out.push({ path: p, id: items.find((i) => i.path === p)!.id, primary: reg.has(p) || await a.exists(p.replace(/\.stashenc$/, ".stashmeta")) });
        // The copy that stays must open completely (the rules check it).
        if (facts.opens[p] === undefined) { try { facts.opens[p] = await lockedSubtreeOpensFully(a, p, key); } catch { facts.opens[p] = false; } }
      }
      facts.twice.push(out);
    }
  }

  // Split claims in the folder's `_old-bundles`.
  const device = plugin.deviceId();
  for (const c of await readOtherClaims(a, f, device, (p) => mtimeOf(plugin, p))) facts.claims.push({ path: c.path, inForce: claimFresh(c, now) });
  const own = claimPath(f, device);
  if (!isSplitting(f) && await a.exists(own)) facts.claims.push({ path: own, inForce: false });

  const plan = classifyLeftovers(facts, now);
  // A stored-twice copy's own sidecar goes with it, and an old copy's plain
  // sidecar copy (`.stasholdmeta`, written by older builds) with the old copy.
  for (const it of plan.remove) {
    const p0 = it.paths[0];
    const meta = it.kind === "stored-twice" ? p0.replace(/\.stashenc$/, ".stashmeta")
      : it.kind === "old-copy" ? p0.replace(/\.stashold$/, ".stasholdmeta") : p0;
    if (meta !== p0 && await a.exists(meta)) it.paths.push(meta);
  }
  return { facts, plan, keyed: !!key };
}

const itemSig = (i: LeftoverItem): string => `${i.kind}\u0000${[...i.paths].sort().join("\u0001")}`;

interface Snap { path: string; data: ArrayBuffer; }

/** Every file under `p` (a file: itself), with its bytes, until `budget` runs
 *  out (then null: no Undo). */
async function snapshot(plugin: StashpadPlugin, p: string, budget: { left: number }): Promise<Snap[] | null> {
  const a = plugin.app.vault.adapter;
  const st = await a.stat(p).catch(() => null);
  if (!st) return [];
  if (st.type === "file") {
    if ((st.size ?? 0) > budget.left) return null;
    const data = await a.readBinary(p);
    budget.left -= data.byteLength;
    return [{ path: p, data }];
  }
  const out: Snap[] = [];
  const l = await a.list(p);
  for (const q of [...l.files, ...l.folders]) {
    const s = await snapshot(plugin, q, budget);
    if (!s) return null;
    out.push(...s);
  }
  return out;
}

/** Move the items to the trash (folders whole), tidy the `_locked` /
 *  `_old-bundles` folders that leaves empty (never recursively), drop the
 *  registry lines of locked notes moved, and offer Undo. */
async function trashItems(plugin: StashpadPlugin, folder: string, items: LeftoverItem[], redraw: () => void,
  /** 0.648.0 (review round 1): what still qualifies NOW (a fresh look), for
   *  Redo. Without it Redo moved the same paths again whatever had synced in
   *  since the Undo (a remainder, damage), past the rules. */
  rescan: () => Promise<LeftoverItem[]> = async () => items,
): Promise<{ moved: number; failed: number; undo: boolean }> {
  const app = plugin.app, a = app.vault.adapter;
  const budget = { left: UNDO_LIMIT_BYTES };
  let snaps: Snap[] | null = [];
  for (const it of items) for (const p of it.paths) {
    if (!snaps) break;
    const s = await snapshot(plugin, p, budget).catch(() => null);
    snaps = s ? [...snaps, ...s] : null;
  }
  const paths = items.flatMap((i) => i.paths);
  const prevReg = (plugin.settings.lockedSubtrees ?? []).filter((e) => paths.includes(e.blob));
  let moved = 0, failed = 0;
  const run = async (list: LeftoverItem[] = items): Promise<void> => {
    moved = 0; failed = 0;
    const gone = new Set<string>();
    const paths = list.flatMap((i) => i.paths);
    for (const it of list) {
      // 0.647.0 (review low): in order, and the rest of an item stays when
      // one of its files won't move (a stored-twice index that stays keeps
      // its parts, sidecar and registry line, so it isn't left broken).
      let ok = true;
      for (const p of it.paths) {
        if (!(await trashPath(app, p))) { ok = false; break; }
        gone.add(p);
      }
      if (ok) moved++; else failed++;
    }
    // Tidy emptied holders, innermost first, never recursively.
    const holders = new Set<string>();
    for (const p of paths) {
      const d = parentOf(p);
      if (d.endsWith(`/${LOCKED_PARTS_DIR}`) || d.endsWith(`/${OLD_BUNDLES_DIR}`) || d === LOCKED_PARTS_DIR || d === OLD_BUNDLES_DIR) holders.add(d);
      const dd = parentOf(d);
      if (d.endsWith(`/${LOCKED_PARTS_DIR}`) && (dd.endsWith(`/${OLD_BUNDLES_DIR}`) || dd === OLD_BUNDLES_DIR)) holders.add(dd);
    }
    for (const d of [...holders].sort((x, y) => y.length - x.length)) {
      try { const l = await a.list(d); if (!l.files.length && !l.folders.length) await a.rmdir(d, false); } catch { /* not empty, or gone */ }
    }
    if (prevReg.some((e) => gone.has(e.blob))) {
      plugin.settings.lockedSubtrees = (plugin.settings.lockedSubtrees ?? []).filter((e) => !gone.has(e.blob));
      await plugin.saveSettings();
    }
    redraw();
  };
  await run();
  // Review low: Undo whenever anything moved (an item can move only part-way).
  if (snaps && (moved || failed)) {
    const taken = snaps;
    plugin.getUndoStack(folder).push({
      label: "Clean up leftover encrypted copies",
      ids: () => [], // it goes by the files (0.713.0)
      undo: async () => {
        // 0.647.0 (review low): parts and sidecars first, locked files last,
        // so an Undo cut short never leaves an index pointing at missing parts.
        const lockedLast = (q: string): number => (/\.(stashenc|stashsplit|stashold)$/.test(q) ? 1 : 0);
        for (const s of [...taken].sort((x, y) => lockedLast(x.path) - lockedLast(y.path))) {
          if (await a.exists(s.path)) continue;
          // Every missing folder on the way (the tidy may have removed
          // `_old-bundles` itself, then `_locked` inside it).
          const segs = parentOf(s.path).split("/").filter(Boolean);
          for (let i = 1; i <= segs.length; i++) {
            const d = segs.slice(0, i).join("/");
            if (!(await a.exists(d))) await a.mkdir(d);
          }
          await a.writeBinary(s.path, s.data);
        }
        if (prevReg.length) {
          const have = new Set((plugin.settings.lockedSubtrees ?? []).map((e) => e.blob));
          plugin.settings.lockedSubtrees = [...(plugin.settings.lockedSubtrees ?? []), ...prevReg.filter((e) => !have.has(e.blob))];
          await plugin.saveSettings();
        }
        redraw();
      },
      // 0.648.0 (review round 1): only what a fresh look still allows.
      redo: async () => {
        const still = new Set((await rescan()).map(itemSig));
        await run(items.filter((i) => still.has(itemSig(i))));
      },
    });
  }
  return { moved, failed, undo: !!snaps && moved > 0 };
}

class LeftoverModal extends Modal {
  private go = false;
  constructor(app: App, private name: string, private words: { remove: string[]; keep: string[]; count: number }, private onDone: (go: boolean) => void) { super(app); }
  onOpen(): void {
    this.modalEl.addClass("stashpad-export-modal", "stashpad-split-modal");
    this.titleEl.setText(`Clean up “${this.name}”`);
    const w = this.words;
    if (w.count) {
      this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: "These encrypted leftovers aren't needed: no locked note depends on them. They go to the trash (wherever Obsidian sends deleted files), still encrypted." });
      const ul = this.contentEl.createEl("ul", { cls: "stashpad-export-desc stashpad-confirm-bullets" });
      for (const l of w.remove) ul.createEl("li", { text: l });
    } else {
      this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: `Nothing in “${this.name}” needs cleaning up.` });
    }
    if (w.keep.length) {
      this.contentEl.createEl("p", { cls: "stashpad-export-desc", text: w.count ? "Kept:" : "Kept, on purpose:" });
      const ul = this.contentEl.createEl("ul", { cls: "stashpad-export-desc stashpad-confirm-bullets" });
      for (const l of w.keep) ul.createEl("li", { text: l });
    }
    const row = this.contentEl.createDiv({ cls: "stashpad-export-footer" });
    if (w.count) row.createEl("button", { cls: "mod-cta", text: `Move ${w.count} to the trash` }).onclick = () => { this.go = true; this.close(); };
    row.createEl("button", { text: w.count ? "Cancel" : "Close" }).onclick = () => this.close();
  }
  onClose(): void { this.contentEl.empty(); const g = this.go; this.go = false; this.onDone(g); }
}

/** Settings → the folder → "Clean up leftovers…", the post-split offer and
 *  the command. */
/** Review round 2 (pair d): a secure folder (or inside one), however this
 *  device knows it: the settings entry, the key's own mark (which also reads
 *  this device's remembered Home marks and isn't fooled by a differently
 *  spelled settings entry), or the held markers. */
function secureForCleanUp(plugin: StashpadPlugin, f: string): boolean {
  return !!plugin.settings.folderEncPrefs?.[f]?.secure || plugin.encryption.isSecureFolderKey(f) || !!plugin.secureFolderOf(f);
}

export async function openCleanUpLeftovers(plugin: StashpadPlugin, folder: string, redraw: () => void = () => undefined): Promise<void> {
  const f = clean(folder);
  const name = baseName(f);
  if (secureForCleanUp(plugin, f)) { notify("Secure folders don't keep these leftovers."); return; }
  if (!plugin.encryption.hasOwnFolderKey(f)) { notify(`“${name}” has no key of its own.`); return; }
  const refuse = (): boolean => {
    if (secureForCleanUp(plugin, f)) { notify(`“${name}” is a secure folder now.`); return true; }
    if (isSplitting(f)) { notify(`“${name}” is being split into separate files. Clean up once that's done.`); return true; }
    if (isConverting(f)) { notify(`“${name}” is being converted to a secure folder.`); return true; }
    return false;
  };
  if (refuse()) return;
  // The key lets it check split copies open; cancelled, the look still runs
  // (those old copies are kept as "can't be checked").
  const key = await plugin.ensureFolderUnlocked(f);
  try {
    const first = await scanLeftovers(plugin, f, key);
    if (first.plan.busy) { notify(`Another device is splitting “${name}” right now. Clean up once it's done.`, 10000); return; }
    const words = leftoverWords(name, first.plan);
    await new Promise<void>((resolve) => {
      new LeftoverModal(plugin.app, name, words, (go) => {
        if (!go) { resolve(); return; }
        void (async () => {
          try {
            if (refuse()) return;
            // Re-scan: act only on what was shown and still qualifies.
            const key2 = key ? await plugin.ensureFolderUnlocked(f) : null;
            let again: LeftoverScan;
            try { again = await scanLeftovers(plugin, f, key2); } finally { key2?.fill(0); }
            if (again.plan.busy) { notify(`Another device started splitting “${name}”. Nothing was moved.`, 10000); return; }
            const shown = new Set(first.plan.remove.map(itemSig));
            const act = again.plan.remove.filter((i) => shown.has(itemSig(i)));
            if (!act.length) { notify(`Nothing left to clean up in “${name}”.`); redraw(); return; }
            // Redo looks again the same way (refusals, busy, the rules).
            const rescan = async (): Promise<LeftoverItem[]> => {
              if (refuse()) return [];
              const k = key ? await plugin.ensureFolderUnlocked(f) : null;
              try { const s = await scanLeftovers(plugin, f, k); return s.plan.busy ? [] : s.plan.remove; }
              finally { k?.fill(0); }
            };
            const r = await trashItems(plugin, f, act, redraw, rescan);
            const skipped = first.plan.remove.length - act.length;
            notify(`Moved ${r.moved} leftover${r.moved === 1 ? "" : "s"} from “${name}” to the trash.${r.failed ? ` ${r.failed} couldn't be moved and stay where they are.` : ""}${skipped > 0 ? ` ${skipped} changed since you looked and stay.` : ""}${r.undo ? " Undo (in the folder's view) puts them back." : ""}`, r.failed ? 15000 : undefined);
          } catch (e) {
            notify(`Couldn't clean up “${name}”: ${(e as Error).message}`, 10000);
          } finally { resolve(); }
        })();
      }).open();
    });
  } finally { key?.fill(0); }
}

// ------------------------------------- 0.645.0: when encryption is removed ----

export { removalLeftoverWords };

/** 0.645.0 (D, group 1, step 6): the sealed leftovers still in the vault at
 *  the moment "Remove all encryption" has nothing locked left (no locked
 *  note, no split cut short, no remainder: its own check refuses before this
 *  otherwise). Once the keys are gone none of them can ever be opened, so
 *  they go to the trash with the removal instead of staying behind:
 *  - every `.stashold` that reads as a one-file locked bundle and isn't
 *    named `…-unread…` (a remainder, by bytes or name, is never listed; an
 *    unreadable or unknown one isn't either);
 *  - every `.stasholdmeta` (an older build's plain sidecar copy);
 *  - every `.stashclaim` that's this device's or stale (another device's
 *    claim in force is left, and then no parts folder is listed: that
 *    device may be writing parts right now);
 *  - every `_locked/<id>/` folder no remaining locked file names, whose
 *    newest part is over 7 days old (younger ones may be another device's
 *    lock or "Unlock what's here" still syncing in: kept), and only while
 *    every locked file in the vault could be read (an unreadable one may
 *    name it). A locked note in the trash still names its parts until the
 *    trash is dealt with, so the caller re-runs this after that.
 *  Blind review (0.645.0): the same guards as Clean up's.
 *  Vault-wide, read-only, needs no key. */
export async function leftoversForRemoval(plugin: StashpadPlugin): Promise<RemovalLeftovers> {
  const app = plugin.app;
  const out: RemovalLeftovers = { oldCopies: [], sidecars: [], claims: [], partDirs: [] };
  const named = new Set<string>();
  const now = Date.now();
  const device = plugin.deviceId();
  let blind = false, foreignBusy = false;
  for (const file of app.vault.getFiles()) {
    const ext = file.extension;
    if (ext === "stasholdmeta") { out.sidecars.push(file.path); continue; }
    if (ext === CLAIM_EXT) {
      let claim = null;
      try { claim = parseClaim(await app.vault.adapter.read(file.path)); } catch { claim = null; }
      if (claim && claim.device === device) { out.claims.push(file.path); continue; }
      if (claimFresh({ path: file.path, claim, mtime: await mtimeOf(plugin, file.path) }, now)) { foreignBusy = true; continue; }
      out.claims.push(file.path);
      continue;
    }
    if (ext !== "stashenc" && ext !== SPLIT_TMP_EXT && ext !== STASHOLD_EXT) continue;
    const h = await head(plugin, file.path);
    const index = !!h && isGroupIndex(h);
    const id = index ? groupIdOf(h) : null;
    const oneFile = !!h && !index && isEncryptedStash(h);
    if (id) named.add(id);
    else if (!oneFile || ext === SPLIT_TMP_EXT) blind = true;
    // Only a readable one-file copy, never a remainder (by name or bytes).
    const base = file.path.slice(file.path.lastIndexOf("/") + 1);
    if (ext === STASHOLD_EXT && oneFile && !/-unread/i.test(base)) out.oldCopies.push(file.path);
  }
  for (const fo of app.vault.getAllFolders()) {
    const id = fo.name;
    if (!isGroupId(id) || fo.parent?.name !== LOCKED_PARTS_DIR || named.has(id)) continue;
    // Created/modified, folder included (parts MOVED in keep old times).
    const newest = await partsNewest(plugin, fo.path);
    if (newest !== null && now - newest >= ORPHAN_PARTS_MIN_AGE_MS) {
      // Never listed for the trash while a file can't be read (it may name
      // them) or another device is splitting.
      if (!blind && !foreignBusy) out.partDirs.push(fo.path);
    }
    // Review round 2 (pair d): a young one is left alone by the clean-up AND
    // stops the removal (it erased the key anyway, and the locked file that
    // names these pieces could then never be opened when it arrived). Fix
    // review: counted even when a file can't be read (that made the whole
    // scan "blind" and let the removal through), and when the pieces' times
    // can't be read (age unknown: refuse rather than guess).
    else out.fresh = (out.fresh ?? 0) + 1;
  }
  for (const k of ["oldCopies", "sidecars", "claims", "partDirs"] as const) out[k].sort();
  if (foreignBusy) out.busy = true;
  return out;
}

/** Move the removal leftovers to the trash (re-listed now: only what still
 *  qualifies), tidy emptied `_locked` / `_old-bundles` folders. Never needs a
 *  key; never throws. */
export async function trashLeftoversForRemoval(plugin: StashpadPlugin): Promise<{ moved: number; failed: number; busy?: boolean; fresh?: number }> {
  const a = plugin.app.vault.adapter;
  const r = await leftoversForRemoval(plugin);
  let moved = 0, failed = 0;
  // 0.648.0 (review round 1): nothing while another device is splitting; the
  // caller stops the removal on `busy` (it may have arrived since its own check).
  // Review round 2 (pair d): nor while young pieces wait for their locked file.
  if (r.busy) return { moved, failed, busy: true };
  if (r.fresh) return { moved, failed, fresh: r.fresh };
  const all = [...r.oldCopies, ...r.sidecars, ...r.claims, ...r.partDirs];
  for (const p of all) { if (await trashPath(plugin.app, p)) moved++; else failed++; }
  const holders = new Set<string>();
  const named = (d: string, n: string): boolean => d === n || d.endsWith(`/${n}`);
  for (const p of all) {
    const d = parentOf(p);
    if (named(d, LOCKED_PARTS_DIR) || named(d, OLD_BUNDLES_DIR)) holders.add(d);
    const dd = parentOf(d);
    if (named(d, LOCKED_PARTS_DIR) && named(dd, OLD_BUNDLES_DIR)) holders.add(dd);
  }
  for (const d of [...holders].sort((x, y) => y.length - x.length)) {
    try { const l = await a.list(d); if (!l.files.length && !l.folders.length) await a.rmdir(d, false); } catch { /* not empty, or gone */ }
  }
  return { moved, failed };
}

/** For the Settings row: anything in the folder a Clean up might look at?
 *  (Cheap: the file list only.) */
export function hasLeftoverHints(plugin: StashpadPlugin, folder: string): boolean {
  const f = clean(folder);
  const ext = new Set([STASHOLD_EXT, SPLIT_TMP_EXT, CLAIM_EXT]);
  // 0.643.0 review: a sync-conflict copy of a locked file may be locked
  // notes stored twice (Clean up finds and removes the extra one).
  if (plugin.app.vault.getFiles().some((x) => x.path.startsWith(`${f}/`) && (ext.has(x.extension) || (x.extension === "stashenc" && isConflictCopy(x.path))))) return true;
  return plugin.app.vault.getAllFolders().some((x) => x.path.startsWith(`${f}/`) && x.name === LOCKED_PARTS_DIR);
}

/** The command's folder picker: lockable folders with their own key. */
export class CleanUpFolderPicker extends FuzzySuggestModal<string> {
  constructor(private plugin: StashpadPlugin) {
    super(plugin.app);
    this.setPlaceholder("Clean up leftover encrypted copies in which folder?");
  }
  getItems(): string[] {
    return this.plugin.encryption.ownKeyFolders()
      .filter((f) => !secureForCleanUp(this.plugin, f) && this.plugin.app.vault.getAbstractFileByPath(f) instanceof TFolder)
      .sort();
  }
  getItemText(f: string): string { const last = baseName(f); return last === f ? f : `${last}  —  ${f}`; }
  onChooseItem(f: string): void { void openCleanUpLeftovers(this.plugin, f); }
}
