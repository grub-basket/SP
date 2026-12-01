import type { App } from "obsidian";
import { encryptStash, decryptStash, argon2Available } from "./stash-crypto";
import { newId } from "./id-service";
import { KeyfileStore, type VaultKeyfile, type FolderKeyEntry, type KeyfilePasswordSlot } from "./vault-keyfile";
import { FolderKeystore, KEYFILE_NAME, KEY_COPY_NAME, keyRev, type StashKey } from "./folder-keystore";
import { folderKeychainId, vaultTag, generateRecoveryKey, normalizeRecoveryKey, recoveryKeychainId } from "./recovery-key";
import type { SecureKey } from "./secure-note-format";

/** Legacy base for a folder key's fallback keychain id (`<base>-f-<keyId>`) — used
 *  for folder entries created before per-key `kcId`s existed. */
const LEGACY_KEYCHAIN_ID = "stashpad-vault-encryption";

interface SecretStore {
  getSecret(id: string): string | null;
  setSecret(id: string, value: string): void | Promise<void>;
  removeSecret?(id: string): void | Promise<void>;
}

/** Per-folder encryption — key management, one `.stashkey` per encrypted folder.
 *
 *  (0.143.0: the vault-wide DEK / central keyfile are gone from the key path.
 *  Each encrypted folder owns a `.stashkey` inside it — a random DEK wrapped under
 *  the folder password, plus an optional recovery slot — that travels with the
 *  folder. A folder with no `.stashkey` is simply NOT encrypted; there is no
 *  vault-wide fallback key. `.stashenc`/`.stashmeta` content format is unchanged.
 *  The unwrapped per-folder DEKs live only in memory, keyed by owning folder.) */

/** Persisted PER-DEVICE state (plugin settings). The only thing kept here now is
 *  the keychain-id registry — secretStorage has no list API, so folder auto-unlock
 *  cycles these known candidates to find a saved folder password. */
export interface EncryptionConfig {
  /** Every keychain id this device has ever written (folder keys + parked
   *  `-r<stamp>`/`-d<slotId>` copies). Without it, parked entries are unreachable. */
  knownKeychainIds?: string[];
  /** 0.487.0 (perf) — the KEY-FOLDER REGISTRY: folders known to hold a
   *  `.stashkey`, remembered so startup can verify N keys with N reads instead of
   *  listing every directory in the vault.
   *
   *  `.stashkey` is a dotfile, so Obsidian's in-memory tree never indexes it and
   *  the only way to DISCOVER one is `adapter.list` per directory. On a department
   *  network share (measured: 3,389 lists for 3,385 dirs, 1:1) that walk costs
   *  minutes and repeats. Remembering where the keys are turns discovery into a
   *  lookup for the overwhelmingly common case.
   *
   *  SAFETY: this list is only ever trusted as a fast PATH, never as proof of
   *  absence. `registryEpoch` must equal `KEY_REGISTRY_EPOCH` for it to be used at
   *  all, a startup reconciliation pass cross-checks it against every `.stashenc`
   *  Obsidian DOES index, `recheckFolderKeyOnDisk()` still probes the ancestor
   *  chain before any negative is believed, and the full walk remains available.
   *  See `loadKeyFolderRegistry`. */
  keyFolders?: string[];
  /** Schema epoch the `keyFolders` list was written under. A mismatch (including
   *  absent — every install that predates the registry) forces ONE full walk,
   *  which then persists the list. Bump `KEY_REGISTRY_EPOCH` to invalidate every
   *  device's registry after any change to what the walk covers. */
  keyFolderRegistryEpoch?: number;
}

/** Bump to force every device to re-walk once and rebuild its registry. */
export const KEY_REGISTRY_EPOCH = 1;

export function defaultEncryptionConfig(): EncryptionConfig {
  return {};
}

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function fromB64(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

const DEK_LEN = 32; // 256-bit per-folder key

/** 0.617.1: thrown by plugin.createSecureFolder when the folder already has a
 *  secure marker but no key file. Two cases look identical from here, and only
 *  the person can tell them apart:
 *  - another device made it secure and its key file hasn't synced yet: making
 *    a new key here would give the folder two keys;
 *  - the marker is a leftover (an interrupted attempt, or a deleted secure
 *    folder whose name was reused): starting over is right.
 *  The caller asks, then retries with `{ replaceStaleMarker: true }` if the
 *  person chooses to start over here. */
export class StaleSecureMarkerError extends Error {
  readonly code = "stale-secure-marker";
  constructor() {
    super("This folder was made secure before, but its key isn't on this device. If you made it secure on another device, wait for sync to finish. If not, you can start over here.");
    this.name = "StaleSecureMarkerError";
  }
}

export class EncryptionService {
  /** Unlocked per-folder DEKs, keyed by cleaned OWNING folder path. Zeroed on
   *  lock()/lockFolder(). A folder with no entry here is locked (or unencrypted). */
  private folderSessionKeys = new Map<string, Uint8Array>();
  /** 0.615.0: which key (keyId) each unlocked session above came from. Keys now
   *  travel between devices, so a folder's key file can be replaced while a
   *  session is open; sessionKey() drops a session whose key is no longer the
   *  folder's key, rather than encrypting new content or re-wrapping a key file
   *  with the wrong DEK. */
  private folderSessionKeyIds = new Map<string, string>();
  private keyfiles: KeyfileStore;
  /** In-memory cache of the synced keyfile (refreshed via init()/refresh()). */
  private kf: VaultKeyfile | null = null;
  /** Keyfile-removal (Phase 2b): per-folder `.stashkey` files, keyed by cleaned
   *  folder path. This is the NEW source of truth; the central keyfile above is a
   *  read-only fallback for folders not yet migrated. Scanned once per session
   *  (dirty flag re-scans after a mutation). See docs/encryption-keyfile-removal-plan.md. */
  private folderKeystore: FolderKeystore;
  private folderKeyFiles = new Map<string, StashKey>();
  private stashKeysIndexed = false;
  /** 0.294.0 (perf): the in-flight `.stashkey` walk, so concurrent callers share
   *  one traversal instead of each starting their own. */
  private indexPromise: Promise<void> | null = null;
  /** Cached: is there still-recoverable legacy key material on disk — a live
   *  `_keys/` backup OR a parked `.stashpad/retired-keyfile-*` dir from a prior
   *  retire? Refreshed in refresh(); drives the settings "hard-wipe" affordance so
   *  it's reachable even after the live keyfile is already parked. (0.144.1) */
  private parkedKeyMaterial = false;

  // (0.135.0: the idle auto-lock timer is gone — armIdle/clearIdle/idleMinutes
  // removed. The session key lives until Obsidian closes or encryption is
  // removed/re-passworded.)
  constructor(
    private app: App,
    private load: () => EncryptionConfig,
    private save: (cfg: EncryptionConfig) => Promise<void>,
    /** 0.617.0: true when `folder` is a SECURE folder whose marker names this
     *  key (`folderEncPrefs[folder].secure.keyId`, synced settings). Secure
     *  folders get vault-scoped keychain names and the recovery key. */
    private isSecureFolder: (folder: string, keyId: string) => boolean = () => false,
  ) { this.keyfiles = new KeyfileStore(app); this.folderKeystore = new FolderKeystore(app); }

  argonProbe(): Promise<boolean> { return argon2Available(); }

  /** Load the synced keyfile into the in-memory cache. Call on plugin load and
   *  before any operation that needs a fresh view of collaborators. */
  /** 0.294.0 (perf): `init()` no longer walks the vault for `.stashkey` files.
   *  It loads the (single-file) legacy keyfile and the parked-material flag —
   *  both cheap — and leaves the walk to `startStashKeyIndex()`, which main.ts
   *  fires at layout-ready (or during onload when a locked subtree is already
   *  registered, i.e. keys are about to be needed). Anything that must not act
   *  on a half-built index awaits `whenKeysReady()`. */
  async init(): Promise<void> {
    this.kf = await this.keyfiles.load();
    // Detect recoverable legacy key material ONCE on load (not in refresh — that's on
    // the folder-unlock hot path). retire()/wipe() keep the flag current in-session.
    this.parkedKeyMaterial = await this.detectParkedKeyMaterial();
  }
  async refresh(): Promise<void> {
    this.kf = await this.keyfiles.load();
    if (!this.stashKeysIndexed) await this.startStashKeyIndex();
  }

  /** 0.294.0 (perf): start (or join) the `.stashkey` walk. Idempotent — a second
   *  caller awaits the SAME in-flight walk rather than starting a duplicate one.
   *  Cleared by `invalidateStashKeyIndex()` so a later refresh re-walks. */
  startStashKeyIndex(): Promise<void> {
    if (this.unloaded) return Promise.resolve();        // 0.295.2: no walks after dispose()
    if (this.stashKeysIndexed) return Promise.resolve();
    if (!this.indexPromise) {
      // 0.487.0: try the key-folder registry first — N reads instead of one
      // `adapter.list` per vault directory. It returns false (and we walk) whenever
      // it cannot prove completeness; see the guards documented on the registry.
      this.indexPromise = (async () => {
        if (!this.skipRegistryOnce && await this.indexFromRegistry()) return;
        await this.indexStashKeys();
      })().finally(() => { this.indexPromise = null; });
    }
    return this.indexPromise;
  }

  /** 0.294.0 (perf): resolves once the `.stashkey` index is COMPLETE. Callers that
   *  would otherwise mistake "not indexed yet" for "this folder has no key" — and
   *  so silently leave content unencrypted, or claim encryption isn't set up —
   *  must await this before reading `hasFolderKey` / `isConfigured`. Starts the
   *  walk if nobody has yet, so it can never wait forever. */
  async whenKeysReady(): Promise<void> {
    // A walk that was invalidated mid-flight publishes nothing, so one await is
    // not proof of completeness — re-walk (bounded, so a pathological
    // create/remove storm can't spin here forever).
    for (let i = 0; i < 4 && !this.stashKeysIndexed; i++) await this.startStashKeyIndex();
  }

  /** 0.295.2: re-walk the vault for `.stashkey` files, discarding the "already
   *  indexed" flag but NOT the current key map — `hasFolderKey()` keeps answering
   *  from the previous (complete) result set for the duration, and the new set is
   *  published atomically on completion (epoch-guarded), so a caller that lands
   *  mid-walk never sees an empty index. A key REMOVED on another device stops
   *  being trusted here, when the replacement set lands. Driven from main.ts on a
   *  10-minute interval and after a sync burst settles. */
  refreshStashKeyIndex(): Promise<void> {
    if (this.unloaded) return Promise.resolve();
    // Join any walk already in flight FIRST: invalidating bumps the epoch, so that
    // walk will publish nothing, and `startStashKeyIndex()` would otherwise just
    // hand back that doomed promise instead of starting a fresh one.
    const inFlight = this.indexPromise;
    this.invalidateStashKeyIndex();
    return inFlight ? inFlight.then(() => this.startStashKeyIndex()) : this.startStashKeyIndex();
  }

  /** True when the `.stashkey` index is complete. A `false` from `hasFolderKey()`
   *  while this is false means "unknown", not "no key". */
  keysIndexed(): boolean { return this.stashKeysIndexed; }

  /** Cheap disk check: any recoverable legacy key material still on disk —
   *  `_keys/` backups (top-level or a prior remove-encryption `removed-*` dir) or a
   *  parked `.stashpad/retired-keyfile-*` dir. Two `adapter.list` calls. */
  private async detectParkedKeyMaterial(): Promise<boolean> {
    const a = this.app.vault.adapter;
    try {
      const l = await a.list("_keys");
      if ((l.files || []).some((f) => /\.json$/.test(f)) || (l.folders || []).length) return true;
    } catch { /* no _keys */ }
    try {
      const l = await a.list(".stashpad");
      if ((l.folders || []).some((f) => /\/retired-keyfile-/.test(f))) return true;
    } catch { /* no .stashpad */ }
    return false;
  }

  /** Force a re-scan of `.stashkey` files on the next refresh (after a folder key
   *  is created/removed, or on explicit reload). */
  invalidateStashKeyIndex(): void {
    this.stashKeysIndexed = false; this.indexEpoch++;
    this.negativeProbes.clear();                       // 0.295.2: don't carry stale "no key here" past a re-walk
    // NOT cleared: the key-folder registry. It records WHERE keys were last seen,
    // which an invalidation doesn't make wrong — and clearing it would throw away
    // the only thing that lets the next index skip the full walk.
  }

  // ---- 0.487.0 (perf): the key-folder registry -------------------------------
  // The walk lists every directory in the vault because `.stashkey` is a dotfile
  // that Obsidian's in-memory tree never indexes. Measured on a 3,385-directory
  // vault: 3,389 `adapter.list` calls, 1:1 with directories, ~12s at 25ms/list and
  // minutes on a department share — repeated at startup, every 10 minutes, and
  // after every sync burst, even when encryption was never configured.
  //
  // The registry replaces DISCOVERY with a LOOKUP: remember which folders hold a
  // key, then verify them with one `read()` each. A typical vault has 0-5 keys, so
  // startup goes from thousands of round trips to a handful.
  //
  // THE RISK, stated plainly: a registry that is missing a key produces a FALSE
  // NEGATIVE, and the code comment on `indexStashKeys` is explicit that discovery
  // must stay COMPLETE — "no folder with a `.stashkey` may be missed" — because a
  // trusted negative is how Stashpad would write plaintext into a folder the user
  // believes is encrypted. Four independent guards, any one of which is enough:
  //
  //   1. EPOCH GATE. `keyFolderRegistryEpoch` must equal `KEY_REGISTRY_EPOCH`.
  //      Every install that predates the registry, and every install after a bump,
  //      does one full walk before the fast path is ever eligible.
  //   2. RECONCILIATION against data Obsidian DOES index. `.stashenc`/`.stashmeta`
  //      are ordinary files in the vault tree, so "which folders hold encrypted
  //      content" is a FREE in-memory question. Any such folder whose ancestor
  //      chain the registry can't account for forces the full walk. That is the
  //      case that actually matters: a key the registry missed is only dangerous if
  //      there is encrypted content relying on it, and that content is visible.
  //   3. THE ANCESTOR PROBE (0.295.2, `recheckFolderKeyOnDisk`). Every negative on
  //      a user-facing path is still verified against disk, folder then ancestors,
  //      before it is believed. The registry never gets to answer "no" on its own.
  //   4. DEGRADED-VAULT BAIL-OUT. If every registry entry fails to read (an
  //      unmounted share, a sync stall), the registry is treated as unusable rather
  //      than as proof the keys are gone, and nothing is pruned.
  //
  // Rejected alternative, for the record: scoping the walk to Stashpad folders.
  // `encryptFolderFromExplorer` offers "Encrypt with Stashpad" on an ARBITRARY
  // folder via `encryptRawFolder`, so a `.stashkey` can legitimately live anywhere
  // in the vault. Scoping would silently break key discovery.

  /** Folders whose `.stashkey` we have seen, persisted across sessions. Seeded from
   *  the config on first use so a read can't race the plugin's settings load. */
  private keyFolderRegistry: Set<string> | null = null;
  /** Debounce handle for the persist — key mutations can arrive in bursts
   *  (`migrateKeyfileToStashKeys` walks every legacy entry). */
  private registryPersistTimer = 0;

  private registry(): Set<string> {
    if (!this.keyFolderRegistry) {
      const cfg = this.load();
      const listed = Array.isArray(cfg.keyFolders) ? cfg.keyFolders : [];
      this.keyFolderRegistry = new Set(
        listed.filter((f): f is string => typeof f === "string").map((f) => this.cleanFolder(f)),
      );
    }
    return this.keyFolderRegistry;
  }

  /** Record a discovered key BOTH in the live index and in the registry. Every
   *  `folderKeyFiles` write goes through here so the registry cannot drift from the
   *  index — verified by grep: no bare `folderKeyFiles.set` survives outside the
   *  walk's atomic publish. */
  private rememberKeyFolder(folder: string, sk: StashKey): void {
    const f = this.cleanFolder(folder);
    this.folderKeyFiles.set(f, sk);
    if (!this.registry().has(f)) { this.registry().add(f); this.schedulePersist(); }
  }

  /** 0.600.2: a folder was renamed or moved (by Stashpad, Obsidian's file
   *  explorer or sync). Its `.stashkey` moved with it, but the unlocked session
   *  key, the key index, the key registry and the negative-probe cache are keyed
   *  by folder path, so they would have pointed at the old place: the next unlock
   *  asked for the password again, and a subfolder could lose track of the key it
   *  inherits. Re-key them for the folder and everything under it. In-memory plus
   *  the persisted registry; nothing on disk is touched. */
  renameFolderPath(oldPath: string, newPath: string): void {
    const from = this.cleanFolder(oldPath), to = this.cleanFolder(newPath);
    if (!from || !to || from === to) return;
    const re = (p: string): string | null => (p === from ? to : p.startsWith(`${from}/`) ? to + p.slice(from.length) : null);
    for (const m of [this.folderSessionKeys, this.folderSessionKeyIds, this.folderKeyFiles, this.negativeProbes] as Map<string, unknown>[]) {
      for (const k of [...m.keys()]) {
        const n = re(k);
        if (n === null || m.has(n)) continue;
        m.set(n, m.get(k));
        m.delete(k);
      }
    }
    // 0.600.4 (review): a folder still keyed through the legacy keyfile is looked
    // up by path too (owningFolder reads kf.folderKeys). Re-keyed in memory for
    // this session; the keyfile itself is the read-only transition copy, and the
    // start-up migration moves such keys into the folder's own `.stashkey`.
    const fks = this.kf?.folderKeys;
    if (fks) {
      for (const k of Object.keys(fks)) {
        const n = re(k);
        if (n === null || fks[n]) continue;
        // folderPath too: the unlock path files the session key under it.
        fks[n] = { ...fks[k], folderPath: n };
        delete fks[k];
      }
    }
    const reg = this.registry();
    let moved = false;
    for (const k of [...reg]) {
      const n = re(k);
      if (n === null) continue;
      reg.delete(k); reg.add(n); moved = true;
    }
    if (moved) this.schedulePersist();
  }

  /** Drop a folder from the live index and the registry (its key was removed). */
  private forgetKeyFolder(folder: string): void {
    const f = this.cleanFolder(folder);
    this.folderKeyFiles.delete(f);
    if (this.registry().delete(f)) this.schedulePersist();
  }

  /** Encryption was removed vault-wide: drop the live index AND the registry, then
   *  persist so the next session doesn't go looking for keys that no longer exist. */
  private forgetAllKeyFolders(): void {
    this.folderKeyFiles.clear();
    this.keyFolderRegistry = new Set();
    void this.persistKeyFolderRegistry();
  }

  private schedulePersist(): void {
    window.clearTimeout(this.registryPersistTimer);
    this.registryPersistTimer = window.setTimeout(() => { void this.persistKeyFolderRegistry(); }, 250);
  }

  /** Write the registry + the current epoch into the plugin config. Best-effort:
   *  a failed persist costs one extra walk next session, never correctness. */
  private async persistKeyFolderRegistry(): Promise<void> {
    if (this.unloaded) return;
    window.clearTimeout(this.registryPersistTimer);
    try {
      const cfg = this.load();
      await this.save({
        ...cfg,
        keyFolders: [...this.registry()].sort(),
        keyFolderRegistryEpoch: KEY_REGISTRY_EPOCH,
      });
    } catch (e) {
      console.error("[Stashpad] could not persist the key-folder registry:", e);
    }
  }

  /** Distinct folders that contain encrypted artifacts, from Obsidian's in-memory
   *  file list. FREE — no adapter calls — because `.stashenc`/`.stashmeta` are not
   *  dotfiles and so ARE indexed (unlike `.stashkey`, which is the whole reason the
   *  walk exists). This is what makes the registry safe: it bounds "which keys
   *  could possibly matter" without touching the disk. */
  private encryptedContentFolders(): Set<string> {
    const out = new Set<string>();
    try {
      for (const f of this.app.vault.getFiles()) {
        if (f.extension !== "stashenc" && f.extension !== "stashmeta") continue;
        const i = f.path.lastIndexOf("/");
        out.add(this.cleanFolder(i < 0 ? "" : f.path.slice(0, i)));
      }
    } catch { /* vault not ready — caller falls back to the walk */ }
    return out;
  }

  /** 0.615.0: folders holding a visible key copy (KEY_COPY_NAME), from Obsidian's
   *  in-memory file list. FREE, like encryptedContentFolders(). */
  private keyCopyFolders(): Set<string> {
    const out = new Set<string>();
    try {
      for (const f of this.app.vault.getFiles()) {
        if (f.name !== KEY_COPY_NAME) continue;
        const i = f.path.lastIndexOf("/");
        out.add(this.cleanFolder(i < 0 ? "" : f.path.slice(0, i)));
      }
    } catch { /* vault not ready — the walk still finds them */ }
    return out;
  }

  /** 0.615.0: give every known folder key its visible copy, so Obsidian Sync can
   *  carry it to other devices. ADDITIVE: `.stashkey` is only read, never
   *  written, moved or removed (FolderKeystore.ensureCopy). Waits for the complete
   *  key index. Safe to run every start: a folder whose copy is current is
   *  skipped after two reads. */
  async backfillKeyCopies(): Promise<{ created: number; repaired: number }> {
    await this.whenKeysReady();
    let created = 0;
    let repaired = 0;
    for (const folder of [...this.folderKeyFiles.keys()]) {
      if (this.unloaded) break;
      const r = await this.folderKeystore.ensureCopy(folder);
      if (r === "created") created++;
      else if (r === "repaired") repaired++;
    }
    return { created, repaired };
  }

  /** 0.615.0: the key file a change should be built on, read fresh from disk. The
   *  in-memory copy can be stale once a newer visible copy has arrived by sync,
   *  and building on it would quietly undo the other device's change. Refuses if
   *  the disk now holds a DIFFERENT key than the one unlocked in this session:
   *  re-wrapping this session's DEK into that file would corrupt it. */
  private async freshKeyFor(owner: string): Promise<StashKey | null> {
    const cached = this.folderKeyFiles.get(owner) ?? null;
    // No indexed key file (e.g. a key still served by the legacy keyfile): keep the
    // old behaviour. A disk file we haven't matched to this session's DEK is not
    // safe to build on.
    if (!cached) return null;
    const disk = await this.folderKeystore.read(owner);
    const base = disk ?? cached;
    // The key file we'd build on must be the key this session's DEK came from (not
    // just the one the index last loaded: the index can move on while a session
    // stays open).
    const opened = this.folderSessionKeyIds.get(owner);
    if (opened && base.keyId !== opened) {
      throw new Error("This folder's key was replaced on another device. Restart Obsidian, unlock the folder again, then try again.");
    }
    if (!disk) return cached;
    if (disk.keyId !== cached.keyId) {
      throw new Error("This folder's key was replaced on another device. Restart Obsidian, unlock the folder again, then try again.");
    }
    return disk;
  }

  /** Is `folder` (or one of its ancestors) a known key folder? Mirrors
   *  `owningFolder()`'s inheritance rule: a subfolder uses its nearest keyed
   *  ancestor's key. */
  private chainCoveredBy(folder: string, known: Set<string>): boolean {
    let p = this.cleanFolder(folder);
    for (;;) {
      if (known.has(p)) return true;
      const i = p.lastIndexOf("/");
      if (i < 0) return known.has("");
      p = p.slice(0, i);
    }
  }

  /** The fast path. Returns true when the index is COMPLETE without a walk.
   *  Returning false means "walk instead" and is always safe. */
  private async indexFromRegistry(): Promise<boolean> {
    // Same publish discipline as `indexStashKeys`: snapshot the epoch, and refuse to
    // publish if anything invalidated the index while we were reading. Without this
    // the fast path would mark a result set authoritative even though a key was
    // created/removed (or a full scan forced) mid-read — the exact hazard the
    // 0.294.0 epoch guard exists for, and which a fast path is MORE prone to
    // because it completes in milliseconds and so overlaps startup more often.
    const epoch = this.indexEpoch;
    const cfg = this.load();
    // Guard 1 — epoch gate. Absent (pre-registry install) or stale ⇒ must walk.
    if (cfg.keyFolderRegistryEpoch !== KEY_REGISTRY_EPOCH) return false;
    if (!Array.isArray(cfg.keyFolders)) return false;

    const listed = [...this.registry()];
    const found = new Map<string, StashKey>();
    /** Proven gone: `hasFile()` says no file is there. Only these are pruned. */
    const absentProven = new Set<string>();
    let unreadable = 0;
    for (const folder of listed) {
      if (this.unloaded) return false;
      const sk = await this.folderKeystore.read(folder);
      if (sk) { found.set(folder, sk); continue; }
      // `read()` returns null for absent AND corrupt/unreadable, so ask `hasFile()`
      // which distinguishes them. Present-but-unreadable must NOT be pruned — the
      // key may simply be mid-sync, and forgetting where to look for it is
      // unrecoverable information loss.
      if (await this.folderKeystore.hasFile(folder)) unreadable++;
      else absentProven.add(folder);
    }

    // Guard 4 — degraded vault. Everything we expected to find is gone: far more
    // likely an unmounted share or a sync stall than the user deleting every key.
    // Do not prune, do not claim completeness; let the walk decide.
    if (listed.length > 0 && found.size === 0 && unreadable === 0 && absentProven.size === listed.length) {
      console.warn(`[Stashpad] key-folder registry listed ${listed.length} folder(s) but none are present — falling back to a full scan rather than assuming the keys are gone.`);
      return false;
    }

    // Guard 2 — reconciliation. Any folder holding encrypted content whose chain we
    // can't account for means the registry is incomplete in the one way that is
    // dangerous. Probe those chains on disk first (cheap, bounded by the number of
    // distinct encrypted folders); only escalate to the full walk if a probe still
    // can't find the key.
    const covered = new Set(found.keys());
    for (const folder of this.encryptedContentFolders()) {
      if (this.chainCoveredBy(folder, covered)) continue;
      const hit = await this.readKeyUpChain(folder);
      if (!hit) {
        console.warn(`[Stashpad] encrypted content in "${folder}" has no key in the registry or its ancestors — running a full key scan.`);
        return false;
      }
      found.set(hit.folder, hit.sk);
      covered.add(hit.folder);
    }

    // 0.615.0: visible key copies ARE in Obsidian's file index, so a key that
    // arrived by sync (Obsidian Sync never carries `.stashkey`) is found here for
    // free, even for a folder the registry has never seen.
    for (const folder of this.keyCopyFolders()) {
      if (found.has(folder)) continue;
      if (this.unloaded) return false;
      const sk = await this.folderKeystore.read(folder);
      if (sk) { found.set(folder, sk); covered.add(folder); }
    }

    if (this.unloaded) return false;
    // Invalidated while we read — returning false sends the caller to the full walk,
    // which is the correct response to "something changed under us".
    if (epoch !== this.indexEpoch) return false;
    this.folderKeyFiles = found;
    this.stashKeysIndexed = true;
    // Converge the persisted list on what we actually found: adds from the
    // reconciliation, and prunes only folders proven ABSENT (never merely
    // unreadable — those stay listed so we keep looking for them).
    const next = new Set(found.keys());
    for (const f of listed) if (!next.has(f) && !absentProven.has(f)) next.add(f);
    const changed = next.size !== this.registry().size || [...next].some((f) => !this.registry().has(f));
    this.keyFolderRegistry = next;
    if (changed) await this.persistKeyFolderRegistry();
    else if (cfg.keyFolderRegistryEpoch !== KEY_REGISTRY_EPOCH) await this.persistKeyFolderRegistry();
    return true;
  }

  /** Read the nearest `.stashkey` at or above `folder`. Bounded by path depth. */
  private async readKeyUpChain(folder: string): Promise<{ folder: string; sk: StashKey } | null> {
    let p = this.cleanFolder(folder);
    for (;;) {
      const sk = await this.folderKeystore.read(p);
      if (sk) return { folder: p, sk };
      const i = p.lastIndexOf("/");
      if (i < 0) {
        if (p === "") return null;
        p = "";
        continue;
      }
      p = p.slice(0, i);
    }
  }

  /** User-consented full re-scan — the "search the whole vault" escape hatch for
   *  "Stashpad can't find the key for this folder". Discards the registry's
   *  completeness claim and re-walks, then rewrites the registry from the result. */
  async forceFullKeyScan(): Promise<number> {
    if (this.unloaded) return 0;
    // Join any index already in flight FIRST, for the same reason
    // `refreshStashKeyIndex` does: bumping the epoch makes that one publish nothing,
    // and `startStashKeyIndex()` would otherwise hand back the doomed promise
    // instead of starting a fresh walk — so a "force" during startup would silently
    // do nothing and report a stale count. Order matters: invalidate, await the old
    // one, THEN set the skip flag so the fresh index is the one that sees it.
    const inFlight = this.indexPromise;
    this.stashKeysIndexed = false;
    this.indexEpoch++;
    this.negativeProbes.clear();
    if (inFlight) { try { await inFlight; } catch { /* its failure is not ours */ } }
    this.skipRegistryOnce = true;
    await this.startStashKeyIndex();
    return this.folderKeyFiles.size;
  }
  /** Set by `forceFullKeyScan` so the next index ignores the fast path exactly
   *  once; cleared by `indexStashKeys` whether or not the walk publishes. */
  private skipRegistryOnce = false;

  // ---- 0.295.2: rediscovering `.stashkey` files that arrive AFTER the walk ----
  // `.stashkey` is a dotfile, so Obsidian's vault fires NO create/modify/delete
  // event for it: a key synced in from another device (Obsidian Sync, iCloud, a
  // git pull) was invisible until the plugin reloaded, and `invalidateStashKeyIndex()`
  // had zero callers. Two cheap mechanisms close that, both on the NEGATIVE side
  // only (a positive is never re-probed — that would cost an adapter round trip
  // on every render-time key lookup):
  //   1. `recheckFolderKeyOnDisk()` — before a user-facing path trusts "this
  //      folder has no key", probe the folder + its ancestors on disk. Memoized
  //      for RECHECK_TTL_MS per exact folder so a burst can't hammer the adapter.
  //   2. a periodic + sync-burst-triggered re-walk, driven from main.ts.
  private static readonly RECHECK_TTL_MS = 5000;
  /** Memo key for the vault-wide probe. Leading "/" — a cleaned vault-relative
   *  folder path never starts with one, so this can't collide with a real folder. */
  private static readonly VAULT_PROBE_KEY = "/vault";
  /** folder path → timestamp of the last probe that found NOTHING. */
  private negativeProbes = new Map<string, number>();
  private probeInFlight = new Map<string, Promise<boolean>>();

  /** 0.295.2: true if we probed this exact folder on disk within the TTL and it
   *  (and its ancestors) genuinely had no `.stashkey`. Lets a sync call site skip
   *  a redundant async probe without ever trusting an unverified negative. */
  folderKeyNegativeIsFresh(folder: string): boolean {
    const t = this.negativeProbes.get(this.cleanFolder(folder));
    return t !== undefined && Date.now() - t < EncryptionService.RECHECK_TTL_MS;
  }

  /** 0.295.2: `hasFolderKey()`, but a NEGATIVE is verified against disk before it
   *  is believed. Mirrors `owningFolder()` exactly — the folder itself, then each
   *  ancestor, since a subfolder inherits its nearest keyed ancestor's key — and
   *  loads any key it finds through the same `folderKeystore.read()` path the walk
   *  uses, so the index converges instead of just answering once. */
  async recheckFolderKeyOnDisk(folder: string): Promise<boolean> {
    if (this.hasFolderKey(folder)) return true;         // positives are never re-probed
    if (this.unloaded) return false;
    const f = this.cleanFolder(folder);
    if (this.folderKeyNegativeIsFresh(f)) return false;
    let p = this.probeInFlight.get(f);
    if (!p) {
      p = this.probeFolderChain(f).finally(() => { this.probeInFlight.delete(f); });
      this.probeInFlight.set(f, p);
    }
    return p;
  }

  /** 0.615.1: re-read one folder's key files and load what's on disk now.
   *
   *  A password changed on another device arrives as a newer visible key copy,
   *  but the index only re-walks a minute after sync goes quiet, or every 10
   *  minutes. Until then it held the OLD key, whose slot still opened with the
   *  OLD password, so the old password kept working here after the change had
   *  synced. Called before every unlock and as soon as the visible copy changes.
   *
   *  Only for a folder the index already knows: its entry is replaced by
   *  `folderKeystore.read()`'s answer (the newer of `.stashkey` and its copy), the
   *  same thing the next walk would load. Never moves an entry BACK to an older
   *  revision of the same key: while the copy is half-synced and unreadable,
   *  read() returns the older `.stashkey`, which still has the old password. Files
   *  that can't be read change nothing (the walk decides absence), and a key the
   *  index doesn't know yet is left to the walk and recheckFolderKeyOnDisk, as
   *  before. Never throws. */
  async reloadFolderKey(folder: string): Promise<void> {
    if (this.unloaded) return;
    const f = this.cleanFolder(folder);
    const before = this.folderKeyFiles.get(f);
    if (!before) return;
    let disk: StashKey | null = null;
    try { disk = await this.folderKeystore.read(f); } catch { return; }
    if (!disk || this.unloaded) return;
    // Re-check after the read: the walk may have dropped the key, a rename may
    // have moved it, or another reload may have loaded a newer one meanwhile.
    const now = this.folderKeyFiles.get(f);
    if (!now) return;
    if (JSON.stringify(disk) === JSON.stringify(now)) return;
    const sameKey = disk.keyId === now.keyId;
    if (sameKey && keyRev(disk) < keyRev(now)) return;  // an older revision: never go back
    if (now !== before && !(sameKey && keyRev(disk) > keyRev(now))) return; // changed meanwhile: only a strictly newer revision wins
    // Same publish discipline as setupFolderKey: an in-flight walk may have read
    // the older file, and must not publish it over this one.
    this.indexEpoch++;
    this.rememberKeyFolder(f, disk);
  }

  private async probeFolderChain(f: string): Promise<boolean> {
    let p = f;
    while (p) {
      if (this.folderKeyFiles.has(p)) return true;      // landed via another path mid-probe
      const sk = await this.folderKeystore.read(p);
      if (sk) {
        // Same publish discipline as setupFolderKey: bump the epoch so an
        // in-flight walk (which started without this key) can't publish a result
        // set that drops it again.
        this.indexEpoch++;
        this.rememberKeyFolder(p, sk);
        this.negativeProbes.delete(f);
        return true;
      }
      const i = p.lastIndexOf("/");
      if (i < 0) break;
      p = p.slice(0, i);
    }
    this.negativeProbes.set(f, Date.now());
    return false;
  }

  /** 0.295.2: `isConfigured()`, but a NEGATIVE forces one full re-walk before it
   *  is believed — the vault-wide question has no single folder to probe. Only
   *  reached on a path that is about to tell the user "encryption isn't set up",
   *  and rate-limited by the same TTL, so the walk cost lands on the error path. */
  async isConfiguredRechecked(): Promise<boolean> {
    if (this.isConfigured()) return true;
    if (this.folderKeyNegativeIsFresh(EncryptionService.VAULT_PROBE_KEY)) return false;
    await this.refreshStashKeyIndex();
    await this.whenKeysReady();
    const ok = this.isConfigured();
    if (!ok) this.negativeProbes.set(EncryptionService.VAULT_PROBE_KEY, Date.now());
    return ok;
  }
  /** 0.294.0 (perf): bumped by every invalidation. A walk that finishes on a stale
   *  epoch publishes nothing and leaves the index dirty, so the next
   *  `startStashKeyIndex()` re-walks. Matters now that the walk is concurrent
   *  with the rest of startup: a `.stashkey` created (or removed) mid-walk used
   *  to be able to land in a result set that then marked itself authoritative. */
  private indexEpoch = 0;

  /** Phase 3 migration: relocate each legacy keyfile `folderKeys` entry's ACTIVE
   *  wrap into a per-folder `.stashkey`. Pure WRAP RELOCATION — the DEK is
   *  unchanged, no decryption, no content rewrite. ADDITIVE + reversible: the
   *  keyfile entry is left in place (dual-read then prefers the `.stashkey`), and
   *  a write that doesn't verify is rolled back. Idempotent (skips folders that
   *  already have a `.stashkey`). Returns the count migrated. */
  async migrateKeyfileToStashKeys(): Promise<number> {
    await this.refresh();
    const fks = this.kf?.folderKeys;
    if (!fks) return 0;
    let migrated = 0;
    for (const [path, entry] of Object.entries(fks)) {
      const f = this.cleanFolder(path);
      if (this.folderKeyFiles.has(f) || await this.folderKeystore.hasFile(f)) continue; // already migrated
      // 0.541.1: the keyfile remembers folders by PATH and never forgets them, so
      // a renamed or deleted folder was recreated here on every launch.
      if (!(await this.app.vault.adapter.exists(f))) continue;
      const active = (entry.passwordSlots ?? []).filter((s) => !s.label.startsWith("[deprecated]"));
      if (!active.length) continue; // no active wrap to carry over
      const sk: StashKey = {
        v: 1, keyId: entry.keyId, folderPath: f,
        slots: active.map((s, i) => ({ id: s.id, label: i === 0 ? "Folder password" : s.label, wrapped: s.wrapped, kdf: s.kdf, createdAt: s.createdAt })),
        createdAt: entry.createdAt,
      };
      try {
        await this.folderKeystore.write(f, sk);
        const back = await this.folderKeystore.read(f);
        // Verify the primary wrap round-tripped byte-for-byte before trusting it.
        if (!back || back.slots[0]?.wrapped !== sk.slots[0].wrapped) { await this.folderKeystore.remove(f); continue; }
        this.indexEpoch++;                             // 0.294.0 (perf): see setupFolderKey
        this.rememberKeyFolder(f, sk); // keyfile entry LEFT IN PLACE (backup)
        migrated++;
      } catch { /* leave the keyfile entry as the working fallback */ }
    }
    return migrated;
  }

  /** Scan the vault for per-folder `.stashkey` files and cache them. Bounded walk
   *  (skips .git/.obsidian/node_modules). Once per session unless invalidated.
   *
   *  0.294.0 (perf): the traversal is unchanged in WHAT it covers — every
   *  directory except the three skipped ones is still listed, because
   *  `.stashkey` is a dotfile and Obsidian's in-memory vault tree does not index
   *  dotfiles, so there is no cheaper source of truth. Key discovery must stay
   *  COMPLETE: no folder with a `.stashkey` may be missed, so nothing new is
   *  pruned here.
   *
   *  What changed is the SHAPE: the old walk was a depth-first chain of
   *  sequential `await adapter.list()` calls — one full round trip per directory,
   *  strictly one at a time, which on a network share or mobile made this the
   *  single most expensive item at startup. It is now breadth-first with up to
   *  `LIST_CONCURRENCY` listings (and the `.stashkey` reads they trigger) in
   *  flight at once. Same set of directories, ~8x fewer round-trip stalls. */
  private static readonly LIST_CONCURRENCY = 8;

  private async indexStashKeys(): Promise<void> {
    // Consumed here rather than in startStashKeyIndex so it clears even if the walk
    // bails early — a stuck flag would mean every future index skipped the fast path.
    this.skipRegistryOnce = false;
    const epoch = this.indexEpoch;
    const found = new Map<string, StashKey>();
    const SKIP = new Set([".git", this.app.vault.configDir, "node_modules"]);
    let frontier: string[] = [""];
    while (frontier.length) {
      const next: string[] = [];
      // Bounded-concurrency pass over the current depth: LIST_CONCURRENCY workers
      // pull from a shared cursor, so a slow directory doesn't idle the others.
      let cursor = 0;
      const worker = async (): Promise<void> => {
        for (;;) {
          const i = cursor++;
          if (i >= frontier.length) return;
          const dir = frontier[i];
          let listing: { files: string[]; folders: string[] };
          try { listing = await this.app.vault.adapter.list(dir); } catch { continue; }
          for (const f of listing.files ?? []) {
            // 0.615.0: the visible copy counts too. On an Obsidian Sync device it
            // is the ONLY key file (Sync never carries `.stashkey`). read() takes
            // the newer of the two, so a folder holding both resolves once.
            const name = f.slice(f.lastIndexOf("/") + 1);
            if (name === KEYFILE_NAME || name === KEY_COPY_NAME) {
              const folder = f.includes("/") ? f.slice(0, f.lastIndexOf("/")) : "";
              if (found.has(this.cleanFolder(folder))) continue;
              const sk = await this.folderKeystore.read(folder);
              if (sk) found.set(this.cleanFolder(folder), sk);
            }
          }
          for (const sub of listing.folders ?? []) {
            if (SKIP.has(sub.split("/").pop() ?? "")) continue;
            next.push(sub);
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(EncryptionService.LIST_CONCURRENCY, frontier.length) }, worker),
      );
      frontier = next;
    }
    // A `.stashkey` was created/removed while we walked — this result set may
    // have missed it. Publish nothing and stay dirty so the next caller re-walks.
    if (epoch !== this.indexEpoch) return;
    // 0.295.2: a re-walk can now be in flight when the plugin unloads. Publishing
    // into a disposed service would resurrect key material after dispose() wiped it.
    if (this.unloaded) return;
    this.folderKeyFiles = found;
    this.stashKeysIndexed = true;
    // 0.487.0: a COMPLETE walk is the authoritative answer, so it replaces the
    // registry outright (not a merge — a merge would resurrect folders whose key
    // the walk proved gone) and stamps the current epoch, which is what makes the
    // fast path eligible from here on.
    this.keyFolderRegistry = new Set(found.keys());
    void this.persistKeyFolderRegistry();
  }

  /** Present a `.stashkey` as a FolderKeyEntry so the existing unlock/session code
   *  works unchanged. Its slots (primary + optional recovery) map to active
   *  passwordSlots; there are no `[deprecated]` slots in the new model. */
  private stashKeyToEntry(sk: StashKey, folderPath: string): FolderKeyEntry {
    return {
      keyId: sk.keyId,
      folderPath: this.cleanFolder(folderPath),
      label: sk.slots[0]?.label ?? "Folder password",
      kcId: this.keychainIdForKey(folderPath, sk.keyId),
      passwordSlots: sk.slots.map((s) => ({ id: s.id, label: s.label, wrapped: s.wrapped, kdf: s.kdf, createdAt: s.createdAt })),
      createdAt: sk.createdAt,
    };
  }

  // ---- keychain (per-device convenience copy of the unlock password) ----
  private secretStore(): SecretStore | null {
    return (this.app as App & { secretStorage?: SecretStore }).secretStorage ?? null;
  }
  keychainAvailable(): boolean { return !!this.secretStore(); }
  /** 0.135.1: NEVER overwrite a keychain entry — if `id` already holds a
   *  different secret, park the old value under `<id>-r<stamp>` first (Obsidian
   *  secret ids: /^[a-z0-9-]{1,64}$/, so the base is bounded to leave room).
   *  Universal retention at the write bottleneck — the change-password flows'
   *  `-d-<slotId>` parking still applies on top for nicer names. */
  private async parkThenSet(id: string, next: string): Promise<void> {
    const ss = this.secretStore();
    if (!ss) return;
    const touched: string[] = [id];
    try {
      const cur = ss.getSecret(id);
      if (cur && cur !== next) {
        const stamp = Date.now().toString(36); // ~8 lowercase alnum chars
        const parkId = `${id.slice(0, 64 - (stamp.length + 2))}-r${stamp}`;
        await ss.setSecret(parkId, cur);
        touched.push(parkId);
      }
    } catch { /* best-effort retention — never block the new write */ }
    await ss.setSecret(id, next);
    await this.recordKeychainIds(touched);
  }

  /** 0.136.0: remember every keychain id we write (secretStorage can't list),
   *  so unlock flows can cycle through all candidates. */
  private async recordKeychainIds(ids: string[]): Promise<void> {
    try {
      const cfg = this.load();
      const known = new Set(cfg.knownKeychainIds ?? []);
      let dirty = false;
      for (const id of ids) if (id && !known.has(id)) { known.add(id); dirty = true; }
      if (dirty) await this.save({ ...cfg, knownKeychainIds: [...known] });
    } catch { /* best-effort */ }
  }

  /** Every keychain candidate this device knows about — everything ever written
   *  (folder keys + parked `-r`/`-d` copies). Folder auto-unlock cycles these. */
  private keychainCandidateIds(): string[] {
    return [...new Set(this.load().knownKeychainIds ?? [])];
  }

  // ---- state ----
  /** True if THIS vault has a per-folder key anywhere — a `.stashkey` (new) or a
   *  legacy keyfile `folderKeys` entry (still read during the keyfile transition). */
  hasAnyFolderKey(): boolean {
    return this.folderKeyFiles.size > 0 || Object.keys(this.kf?.folderKeys ?? {}).length > 0;
  }
  /** Is ANY encryption active in this vault? (0.143.0: per-folder only — there is
   *  no vault-wide DEK, so this is just "any folder has a key".) */
  isConfigured(): boolean {
    return this.hasAnyFolderKey();
  }

  // ---- per-folder keys ------------------------------------------------------
  // Each encrypted folder owns a `.stashkey` (a DEK wrapped under the folder
  // password). A subfolder inherits its nearest keyed ancestor's key. A folder
  // with no keyed ancestor is NOT encrypted — there is no vault-wide fallback.

  /** The nearest ancestor folder (including the folder itself) that has its OWN
   *  key, or null. Implements the "subfolders inherit the parent's key" decision:
   *  a note in `Projects/Sub` is owned by `Projects` if only `Projects` has a key. */
  private owningFolder(folder: string): string | null {
    const fks = this.kf?.folderKeys;
    let p = this.cleanFolder(folder);
    while (p) {
      // Dual-read: a `.stashkey` (new) OR a keyfile entry (legacy) makes this the
      // owning folder. hasOwnProperty (not `fks[p]`) so a folder named
      // `constructor` doesn't hit Object.prototype. 0.140.13 / keyfile-removal.
      if (this.folderKeyFiles.has(p)) return p;
      if (fks && Object.prototype.hasOwnProperty.call(fks, p)) return p;
      const i = p.lastIndexOf("/");
      if (i < 0) break;
      p = p.slice(0, i);
    }
    return null;
  }
  /** True only if THIS exact folder has its own key (not inherited) — for settings
   *  UI decisions ("Set folder password" vs "Unlock/Change"). */
  hasOwnFolderKey(folder: string): boolean {
    const f = this.cleanFolder(folder);
    if (this.folderKeyFiles.has(f)) return true;
    const fks = this.kf?.folderKeys;
    return !!fks && Object.prototype.hasOwnProperty.call(fks, f);
  }
  /** The keyfile entry governing a folder — its own, or the nearest ancestor's
   *  (inheritance). Null → the folder uses the vault DEK. */
  folderKeyEntry(folder: string): FolderKeyEntry | null {
    const owner = this.owningFolder(folder);
    if (!owner) return null;
    const sk = this.folderKeyFiles.get(owner);
    if (sk) return this.stashKeyToEntry(sk, owner);       // .stashkey (new)
    return this.kf?.folderKeys?.[owner] ?? null;          // keyfile (legacy)
  }
  hasFolderKey(folder: string): boolean { return this.owningFolder(folder) !== null; }
  /** The folder path whose key has this keyId, or null — for resolving which key a
   *  trash blob was encrypted under (its sidecar stores the keyId). */
  folderPathByKeyId(keyId: string): string | null {
    for (const [path, sk] of this.folderKeyFiles) if (sk.keyId === keyId) return path; // .stashkey (new)
    for (const [path, e] of Object.entries(this.kf?.folderKeys ?? {})) if (e.keyId === keyId) return path; // keyfile (legacy)
    return null;
  }
  /** Active (non-deprecated) password slots for a folder, newest first. Deprecated
   *  slots are NEVER returned — an old/retired password must not unlock current
   *  content (matches the vault shared-password path). If there are somehow zero
   *  active slots, return none (don't silently fall back to deprecated ones). */
  private folderActiveSlots(entry: FolderKeyEntry): KeyfilePasswordSlot[] {
    // Defensive: a malformed/older synced entry may lack passwordSlots — treat as
    // no active slots instead of throwing TypeError out of unlockFolder. 0.140.13
    return (entry.passwordSlots ?? []).filter((s) => !s.label.startsWith("[deprecated]"));
  }
  /** Is the effective key for this folder available right now? (Session is keyed by
   *  the OWNING folder, so an inheriting subfolder reports the owner's state.) A
   *  folder with no key is not encrypted → false (nothing to unlock). */
  isFolderUnlocked(folder: string): boolean {
    const owner = this.owningFolder(folder);
    return owner ? this.sessionKey(owner) !== null : false;
  }
  /** The DEK to use for `folder`: the unlocked owning-folder key. Returns a COPY
   *  (caller may zero), or null if the folder has no key or it isn't unlocked.
   *  (0.143.0: no vault-wide fallback — an unkeyed folder returns null.) */
  getFolderKey(folder: string): Uint8Array | null {
    const owner = this.owningFolder(folder);
    if (!owner) return null;
    const k = this.sessionKey(owner);
    if (!k) return null;
    return k.slice();
  }

  /** 0.615.0: the unlocked DEK for `owner`, or null. A session opened under a key
   *  that is no longer the folder's key (its key file was replaced on another
   *  device and the index has since loaded the new one) is zeroed and dropped,
   *  so the next use asks for the password and unlocks the CURRENT key. Using it
   *  would encrypt new content, or re-wrap the new key file, with the wrong DEK. */
  private sessionKey(owner: string): Uint8Array | null {
    const k = this.folderSessionKeys.get(owner);
    if (!k) return null;
    const opened = this.folderSessionKeyIds.get(owner);
    const current = this.folderKeyFiles.get(owner)?.keyId;
    if (opened && current && opened !== current) {
      k.fill(0);
      this.folderSessionKeys.delete(owner);
      this.folderSessionKeyIds.delete(owner);
      return null;
    }
    return k;
  }

  /** Give `folder` its OWN key for the first time: mint a DEK, wrap under
   *  `password`, write a FolderKeyEntry, unlock it in memory. `label` is built by
   *  the caller (it owns author info): "YYYY-MM-DD HH:mm – folder – author|id". */
  async setupFolderKey(folder: string, password: string, label: string, remember = false): Promise<void> {
    // keyfile-removal: `label` is retained for the caller's contract but the
    // on-disk key file is minimal.
    void label;
    const { f, keyId } = await this.mintFolderKey(folder, password);
    if (remember) await this.rememberFolder(this.folderKcId(f, keyId), password);
  }

  /** 0.617.0: the shared half of setupFolderKey and createSecureFolderKey: every
   *  refusal (own key, inherited key, a key file on disk that the index hasn't
   *  seen, an ancestor's key file), then mint + write the `.stashkey`, index it
   *  and open the session. Keychain saving is the caller's. */
  private async mintFolderKey(folder: string, password: string, keyId?: string): Promise<{ f: string; keyId: string }> {
    if (!password) throw new Error("Password required.");
    const f = await this.assertFolderCanGetKey(folder);
    // keyfile-removal: new folder keys are written as a per-folder `.stashkey`,
    // NOT into the central keyfile. (dek is cached; the copy here is owned by the
    // session map.)
    const { sk, dek } = await this.folderKeystore.create(f, password, keyId);
    await this.folderKeystore.write(f, sk);
    // 0.294.0 (perf): membership change — invalidate any walk in flight so its
    // (older) result set can't overwrite this brand-new key. See indexEpoch.
    this.indexEpoch++;
    this.rememberKeyFolder(f, sk);
    this.folderSessionKeys.set(f, dek);
    this.folderSessionKeyIds.set(f, sk.keyId);          // 0.615.0
    return { f, keyId: sk.keyId };
  }

  /** 0.617.1: every reason `folder` can't get a key of its own (own key, inherited
   *  key, a key file on disk the index hasn't seen, an ancestor's key file),
   *  checked without changing anything but the index. Throws the user-facing
   *  reason; returns the cleaned folder path. mintFolderKey runs it; callers that
   *  must do something BEFORE minting (createSecureFolder saves its marker) run
   *  it first too, so a refusal happens before they change anything. */
  async assertFolderCanGetKey(folder: string): Promise<string> {
    await this.refresh();
    // 0.142.3: a folder key stands alone — no vault-wide encryption required. The
    // `.stashkey` is self-contained (mint DEK → wrap under the folder password →
    // write into the folder), so this can be the FIRST encryption in the vault.
    const f = this.cleanFolder(folder);
    if (this.hasOwnFolderKey(f)) throw new Error("This folder already has its own key.");
    // Inheritance: a subfolder of an already-keyed folder uses the ancestor's key —
    // don't let it mint a separate (nested) key.
    const ancestor = this.owningFolder(f);
    if (ancestor && ancestor !== f) throw new Error(`A parent folder (“${ancestor.split("/").pop()}”) already has its own password; this folder inherits it.`);
    // 0.615.0: the index can lag a key that has just arrived by sync (Obsidian
    // Sync now carries the visible copy). Ask the disk too, folder then ancestors,
    // or a second key would be minted and written over the one that arrived.
    if (await this.folderKeystore.hasFile(f)) {
      const there = await this.folderKeystore.read(f);
      if (there) { this.indexEpoch++; this.rememberKeyFolder(f, there); }
      throw new Error("This folder already has its own password (its key file may have just arrived by sync). Unlock it instead.");
    }
    // Ancestors by PRESENCE, like the folder itself: an unreadable (mid-sync or
    // damaged) parent key file must stop a nested second key too.
    for (let p = f; p !== "";) {
      const i = p.lastIndexOf("/");
      p = i < 0 ? "" : p.slice(0, i);
      if (!(await this.folderKeystore.hasFile(p))) continue;
      const there = await this.folderKeystore.read(p);
      if (there) { this.indexEpoch++; this.rememberKeyFolder(p, there); }
      throw new Error(`A parent folder (“${p.split("/").pop() || "vault root"}”) already has its own password${there ? "" : " (its key file can't be read right now)"}; this folder inherits it.`);
    }
    return f;
  }

  // ---- secure folders (0.617.0, step 2: keys) --------------------------------
  // A secure folder's password starts as a GENERATED recovery key (design §4).
  // It uses the 0.615.0 keystore unchanged (§6); what's new is the keychain:
  // vault-scoped names, and a second entry `<id>-rk` that always holds the
  // recovery key so "Show recovery key" can find it after step 7 lets the user
  // set their own password.

  /** Make `folder` a secure folder's key: generate a recovery key, lock a new
   *  folder key with it, unlock it here and save it in this device's keychain.
   *  Throws like setupFolderKey (then no key was made).
   *
   *  0.617.1: `keyId` is chosen by the caller (plugin.createSecureFolder), which
   *  saves the secure marker naming it BEFORE calling this; see there. The
   *  keychain id is still built as a secure one directly, so it doesn't depend
   *  on the caller having done that. */
  async createSecureFolderKey(folder: string, keyId: string): Promise<{ recoveryKey: string; keyId: string; savedToKeychain: boolean }> {
    const recoveryKey = generateRecoveryKey();
    const { f } = await this.mintFolderKey(folder, recoveryKey, keyId);
    const kcId = folderKeychainId(f, keyId, this.vaultTagValue());
    await this.rememberFolder(kcId, recoveryKey);
    await this.rememberFolder(recoveryKeychainId(kcId), recoveryKey);
    const savedToKeychain = this.rememberedFolderPassword(recoveryKeychainId(kcId)) === recoveryKey;
    return { recoveryKey, keyId, savedToKeychain };
  }

  /** 0.620.0: the key id of the key file `folder` itself has on this device
   *  (not inherited), or null. Lets the secure hold keep a folder whose own
   *  key this device holds, whatever another device removed. */
  ownKeyFileId(folder: string): string | null {
    return this.folderKeyFiles.get(this.cleanFolder(folder))?.keyId ?? null;
  }

  /** True if `folder` is (or is inside) a secure folder: its key-owning folder
   *  carries the secure marker for the key it has now. */
  isSecureFolderKey(folder: string): boolean {
    const owner = this.owningFolder(folder);
    const sk = owner ? this.folderKeyFiles.get(owner) : null;
    return !!owner && !!sk && this.isSecureFolder(owner, sk.keyId);
  }

  /** The unlocked key for a secure folder's notes (step 1's SecureKey), or null
   *  when it's locked or not a secure folder. The keyId is the one the session
   *  was opened under (not the index's), so a note is never sealed under a key
   *  id that doesn't match the DEK. The dek is a COPY: the caller may zero it. */
  getSecureKey(folder: string): SecureKey | null {
    if (!this.isSecureFolderKey(folder)) return null;
    const owner = this.owningFolder(folder)!;
    const dek = this.sessionKey(owner);                 // drops a session from a replaced key
    const keyId = this.folderSessionKeyIds.get(owner);
    if (!dek || !keyId) return null;
    return { keyId, dek: dek.slice() };
  }

  /** The recovery key saved in THIS device's keychain for a secure folder, or
   *  null (not a secure folder, nothing saved here, or the saved key no longer
   *  opens the folder's key on disk). Re-reads the key file first (0.615.1):
   *  a key replaced on another device must not show an old recovery key as if
   *  it still worked. Slow on purpose: one Argon2id check. */
  async savedRecoveryKey(folder: string): Promise<string | null> {
    const f = this.cleanFolder(folder);
    await this.loadCurrentKeyFor(f);
    const found = this.recoveryKeyCandidates(f);
    if (!found) return null;
    for (const cand of found.candidates) {
      const dek = await this.folderKeystore.unlock(found.sk, cand);
      if (dek) { dek.fill(0); return cand; }
    }
    return null;
  }

  /** 0.618.0: whether this device's keychain holds SOMETHING that looks like a
   *  secure folder's recovery key, without the Argon2id check or a re-read of
   *  the key file (savedRecoveryKey does both). For deciding where the "save
   *  your recovery key" reminder shows: only on a device that can show the key.
   *  A false "yes" (a stale entry) only costs a reminder whose Save button then
   *  says the key isn't here. */
  hasSavedRecoveryKey(folder: string): boolean {
    const found = this.recoveryKeyCandidates(this.cleanFolder(folder));
    return !!found && found.candidates.length > 0;
  }

  /** 0.618.0 (split out of savedRecoveryKey): the folder's current key file and
   *  every keychain value that could be its recovery key, unchecked. Null when
   *  `f` isn't a secure folder with a key file here. */
  private recoveryKeyCandidates(f: string): { sk: StashKey; candidates: string[] } | null {
    if (!this.isSecureFolderKey(f)) return null;
    const entry = this.folderKeyEntry(f);
    const owner = entry?.folderPath;
    const sk = owner ? this.folderKeyFiles.get(owner) : null;
    if (!entry || !sk) return null;
    const kcId = this.folderKcIdFor(entry);
    // The `-rk` entry first; then the unlock entry, if what it holds is a
    // recovery key (it is until the user sets their own password in step 7).
    const candidates: string[] = [];
    const rk = this.rememberedFolderPassword(recoveryKeychainId(kcId));
    if (rk) candidates.push(rk);
    const pw = this.rememberedFolderPassword(kcId);
    if (pw && normalizeRecoveryKey(pw) === pw) candidates.push(pw);
    // The keychain name includes the folder's path, so after a rename the key
    // sits under the old name. Every `-rk` id this device wrote for THIS key
    // (same key-id suffix) is a candidate too; each is checked below.
    const ss = this.secretStore();
    const suffix = `-${sk.keyId.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 6)}-rk`;
    if (ss) {
      for (const id of this.keychainCandidateIds()) {
        if (!id.endsWith(suffix)) continue;
        let v: string | null = null;
        try { v = ss.getSecret(id) ?? null; } catch { v = null; }
        if (v && normalizeRecoveryKey(v) === v) candidates.push(v);
      }
    }
    return { sk, candidates: [...new Set(candidates)] };
  }

  /** 0.618.0: called after a secure folder is unlocked with a TYPED recovery
   *  key (unlockFolder's callers are the password prompts; the keychain path
   *  is tryAutoUnlockFolder, which never calls this). Typing the key proves it
   *  was saved somewhere, so the plugin stops the "save your recovery key"
   *  reminder (step-3 Q4-A). Gets the key-owning folder. */
  onRecoveryKeyTyped: ((folder: string) => void) | null = null;

  /** Unlock a folder's own key with `password`. False on wrong password / no entry. */
  async unlockFolder(folder: string, password: string, remember = false): Promise<boolean> {
    const f = this.cleanFolder(folder);
    await this.loadCurrentKeyFor(f);
    const ok = await this.unlockWithLoadedKey(f, password, remember);
    if (ok && normalizeRecoveryKey(password) !== null && this.isSecureFolderKey(f)) {
      const owner = this.owningFolder(f);
      if (owner) { try { this.onRecoveryKeyTyped?.(owner); } catch { /* a reminder, never fail the unlock */ } }
    }
    return ok;
  }

  /** 0.615.1: refresh, then re-read the key file of the folder that owns `f`'s
   *  key, so a password check runs against the key on disk now rather than the
   *  copy the index loaded earlier (see reloadFolderKey). */
  private async loadCurrentKeyFor(f: string): Promise<void> {
    await this.refresh();
    const owner = this.owningFolder(f);
    if (owner) await this.reloadFolderKey(owner);
  }

  /** unlockFolder's password check, against whatever key the index holds now.
   *  Callers re-read the key first (loadCurrentKeyFor), once per attempt series. */
  private async unlockWithLoadedKey(f: string, password: string, remember: boolean): Promise<boolean> {
    // 0.617.0: a recovery key may be typed lowercase, with spaces or without
    // dashes; its canonical form is what locked the key. Only an input that
    // normalizes to a VALID recovery key (length + check characters) gets the
    // canonical try, so a password the user chose is never altered: the input
    // as typed is always tried too. Canonical first: a key-shaped input is
    // almost certainly a recovery key, and each try costs an Argon2id run.
    const canonical = normalizeRecoveryKey(password);
    const tries = canonical && canonical !== password ? [canonical, password] : [password];
    for (const pw of tries) if (await this.unlockWithLoadedKeyOnce(f, pw, remember)) return true;
    return false;
  }

  private async unlockWithLoadedKeyOnce(f: string, password: string, remember: boolean): Promise<boolean> {
    const entry = this.folderKeyEntry(f);
    if (!entry) return false;
    for (const slot of this.folderActiveSlots(entry)) {
      try {
        const dek = await decryptStash(fromB64(slot.wrapped), password);
        // 0.211.8: reject a wrong-length unwrap rather than caching garbage as an AES
        // key. FolderKeystore.unlock has carried this guard since it was written, but
        // nothing calls it — THIS is the live unlock path, and it had none. A corrupt
        // or tampered `.stashkey` slot that happens to authenticate to the wrong number
        // of bytes would otherwise be installed as the session key, and every
        // subsequent encrypt in that folder would use it.
        if (dek.length !== DEK_LEN) { dek.fill(0); continue; }
        this.folderSessionKeys.get(entry.folderPath)?.fill(0); // 0.615.0: don't leak a replaced session key
        this.folderSessionKeys.set(entry.folderPath, dek); // key the session by the OWNING folder
        this.folderSessionKeyIds.set(entry.folderPath, entry.keyId); // 0.615.0
        const kcId = this.folderKcIdFor(entry);
        if (remember || this.isFolderRemembered(kcId)) {
          await this.rememberFolder(kcId, password);
          // 0.617.0: a secure folder opened with its recovery key (second device,
          // reinstall) keeps it for "Show recovery key" too.
          const rkId = recoveryKeychainId(kcId);
          if (normalizeRecoveryKey(password) === password && this.isSecureFolder(entry.folderPath, entry.keyId)
            && this.rememberedFolderPassword(rkId) !== password) {
            await this.rememberFolder(rkId, password);
          }
        }
        return true;
      } catch { /* try next slot */ }
    }
    return false;
  }

  /** Try the folder password saved in this device's keychain (no prompt). */
  async tryAutoUnlockFolder(folder: string): Promise<boolean> {
    const entry = this.folderKeyEntry(folder);
    if (!entry || this.isFolderUnlocked(folder)) return this.isFolderUnlocked(folder);
    const f = this.cleanFolder(folder);
    const kcId = this.folderKcIdFor(entry);
    // 0.615.1: re-read the key from disk before the FIRST password tried, once,
    // not before each keychain candidate (and not at all when there's none).
    let loaded = false;
    const attempt = async (password: string): Promise<boolean> => {
      if (!loaded) { await this.loadCurrentKeyFor(f); loaded = true; }
      return this.unlockWithLoadedKey(f, password, false);
    };
    // Primary id first, then (0.136.0) cycle every other known candidate —
    // parked copies included. A hit from a non-primary id is promoted.
    const pw = this.rememberedFolderPassword(kcId);
    if (pw && await attempt(pw)) return true;
    const ss = this.secretStore();
    if (!ss) return false;
    const tried = new Set<string>(pw ? [pw] : []);
    for (const id of this.keychainCandidateIds()) {
      if (id === kcId) continue;
      let cand: string | null = null;
      try { cand = ss.getSecret(id) ?? null; } catch { cand = null; }
      if (!cand || tried.has(cand)) continue;
      tried.add(cand);
      if (await attempt(cand)) {
        await this.rememberFolder(kcId, cand); // promote (parks any stale value)
        return true;
      }
    }
    return false;
  }

  /** Cheap "Change password" for a folder: re-wrap the SAME DEK under a new
   *  passphrase (requires the folder unlocked). NOTHING is deleted — the old
   *  active slot is RETAINED and relabeled `[deprecated] …` (so it's an audit /
   *  recovery record), and the old keychain password is parked under a
   *  `-d-<slotId>` id rather than overwritten. The new slot becomes the only
   *  ACTIVE one, so the old password no longer unlocks via the normal path
   *  (`folderActiveSlots` skips deprecated). For true cryptographic invalidation
   *  (re-encrypt under a fresh DEK), remove encryption and re-encrypt. */
  async changeFolderPassword(folder: string, newPassword: string, remember = false): Promise<void> {
    if (!newPassword) throw new Error("Password required.");
    const f = this.cleanFolder(folder);
    await this.refresh();
    const entry = this.folderKeyEntry(f);
    // 0.142.3: a `.stashkey` folder re-wraps standalone (no vault kf needed). The
    // legacy-keyfile branch below still guards on `this.kf`.
    if (!entry) throw new Error("This folder has no key.");
    // 0.617.0: a secure folder's primary slot IS its recovery key, and
    // changePassword replaces the primary slot, so this would silently make the
    // saved recovery key useless. "Set your own password" (design step 7) moves
    // the key into the recovery slot first; until it exists, refuse.
    if (this.isSecureFolderKey(f)) throw new Error("Secure folders can't change their password yet. Their recovery key would stop working.");
    const owner = entry.folderPath; // inheritance: operate on the key-owning folder
    const dek = this.sessionKey(owner);                // 0.615.0: never a session from a replaced key
    if (!dek) throw new Error("Unlock this folder first.");
    // keyfile-removal: a `.stashkey`-backed folder re-wraps the primary slot in
    // place (recovery slot preserved) — no deprecated-slot retention, no keyfile.
    const skNow = await this.freshKeyFor(owner);       // 0.615.0: fresh from disk
    if (skNow) {
      const next = await this.folderKeystore.changePassword(skNow, dek, newPassword);
      await this.folderKeystore.write(owner, next);
      this.rememberKeyFolder(owner, next);
      const kcId2 = this.keychainIdForKey(owner, next.keyId);   // 0.617.0: secure-aware
      if (remember || this.isFolderRemembered(kcId2)) await this.rememberFolder(kcId2, newPassword);
      return;
    }
    if (!this.kf) throw new Error("This folder has no key.");
    // Retain the OLD keychain password under a deprecated id (never delete) so an
    // old export emailed months ago can still be looked up / decrypted.
    const prevActive = entry.passwordSlots.filter((s) => !s.label.startsWith("[deprecated]"));
    const kcId = this.folderKcIdFor(entry);
    const oldPw = this.rememberedFolderPassword(kcId);
    if (oldPw && prevActive[0]) {
      try { await this.parkThenSet(`${kcId}-d-${prevActive[0].id}`, oldPw); } catch { /* best-effort retention */ }
    }
    const wrapped = await encryptStash(dek, newPassword);
    // Relabel every prior slot as [deprecated] (retained), prepend the new active one.
    const retained = entry.passwordSlots.map((s) => s.label.startsWith("[deprecated]") ? s : { ...s, label: `[deprecated] ${s.label}` });
    const next: FolderKeyEntry = {
      ...entry,
      kcId: entry.kcId ?? this.folderKcId(entry.label, entry.keyId), // backfill kcId for legacy entries
      passwordSlots: [
        { id: newId(8), label: "Folder password", wrapped: toB64(wrapped.data), kdf: wrapped.kdf, createdAt: new Date().toISOString() },
        ...retained,
      ],
    };
    this.kf.folderKeys = { ...(this.kf.folderKeys ?? {}), [owner]: next };
    await this.keyfiles.save(this.kf);
    if (remember || this.isFolderRemembered(kcId)) await this.rememberFolder(this.folderKcIdFor(next), newPassword);
  }


  // (keyfile-removal Phase 4 / 0.142.0: commitFolderRotation removed — DEK rotation
  // is gone. Password change = re-wrap in place (changeFolderPassword above); a
  // leaked key is handled by remove-encryption + re-encrypt. Plan decision #6.)

  // ---- per-folder RECOVERY password (0.142.1) --------------------------------
  // An OPTIONAL second slot in `.stashkey` that wraps the SAME DEK under a
  // separate "recovery" password (plan decision #2). Either password unlocks the
  // folder (unlockFolder tries every slot). Recovery is a `.stashkey`-only feature
  // — a folder still on the legacy central keyfile must be migrated first (which
  // happens automatically on load), so these require an own `.stashkey`.

  /** True if the owning folder's `.stashkey` carries a recovery slot. */
  folderHasRecovery(folder: string): boolean {
    const owner = this.owningFolder(folder);
    const sk = owner ? this.folderKeyFiles.get(owner) : null;
    return !!sk && this.folderKeystore.hasRecovery(sk);
  }

  /** Set (or replace) the folder's recovery password. Requires the folder unlocked
   *  (we wrap the live DEK under the recovery password). Re-wraps only the recovery
   *  slot; the primary password is untouched. */
  async setFolderRecoveryPassword(folder: string, recoveryPassword: string): Promise<void> {
    if (!recoveryPassword) throw new Error("Recovery password required.");
    await this.refresh();
    const f = this.cleanFolder(folder);
    // 0.617.1: a secure folder's recovery slot is reserved for its generated
    // recovery key (design §6: "Set your own password" moves the key there in
    // step 7). setRecovery REPLACES the recovery slot, so once step 7 exists
    // this would destroy the recovery key, and before then it adds a second
    // recovery mechanism the design doesn't have.
    if (this.isSecureFolderKey(f)) throw new Error("Secure folders use their recovery key instead of a recovery password.");
    const entry = this.folderKeyEntry(f);
    if (!entry) throw new Error("This folder has no key.");
    const owner = entry.folderPath;
    const sk = await this.freshKeyFor(owner);           // 0.615.0: fresh from disk
    if (!sk) throw new Error("This folder's key predates recovery passwords — change its folder password once to upgrade it, then try again.");
    const dek = this.sessionKey(owner);                // 0.615.0: never a session from a replaced key
    if (!dek) throw new Error("Unlock this folder first.");
    const next = await this.folderKeystore.setRecovery(sk, dek, recoveryPassword);
    await this.folderKeystore.write(owner, next);
    this.rememberKeyFolder(owner, next);
  }

  /** Drop the folder's recovery slot (keeps only the primary password). No unlock
   *  needed — it only removes a slot, doesn't re-wrap the DEK. */
  async removeFolderRecoveryPassword(folder: string): Promise<void> {
    await this.refresh();
    const f = this.cleanFolder(folder);
    // 0.617.1: same reason as setFolderRecoveryPassword. After step 7 the
    // recovery slot of a secure folder holds its recovery key.
    if (this.isSecureFolderKey(f)) throw new Error("Secure folders use their recovery key instead of a recovery password.");
    const entry = this.folderKeyEntry(f);
    if (!entry) return;
    const owner = entry.folderPath;
    const sk = await this.freshKeyFor(owner);           // 0.615.0: fresh from disk
    if (!sk || !this.folderKeystore.hasRecovery(sk)) return;
    const next = this.folderKeystore.removeRecovery(sk);
    await this.folderKeystore.write(owner, next);
    this.rememberKeyFolder(owner, next);
  }

  // --- per-folder keychain helpers (one slot PER folder key — no clobbering) ---
  /** Build a recognizable, VALID secret id from a folder key's label
   *  ("20260620-1430 - Beta - SC" → "sp-20260620-1430-beta-sc-ab12cd").
   *  Lowercased, dashes only, bounded so the `-d-<slotId>` deprecated variant stays
   *  ≤64. A short keyId suffix keeps it unique + stable for lookup. */
  private folderKcId(label: string, keyId: string): string {
    return folderKeychainId(label, keyId);   // 0.617.0: moved to recovery-key.ts (byte-identical)
  }
  /** 0.617.0: the keychain id for a `.stashkey` folder key: vault-scoped for a
   *  secure folder (see folderKeychainId), today's name for everything else. */
  private keychainIdForKey(folderPath: string, keyId: string): string {
    const f = this.cleanFolder(folderPath);
    return this.isSecureFolder(f, keyId)
      ? folderKeychainId(f, keyId, this.vaultTagValue())
      : this.folderKcId(f, keyId);
  }
  private vaultTagValue(): string {
    const appId = (this.app as unknown as { appId?: string }).appId;
    return vaultTag(appId || this.app.vault.getName());
  }
  /** The keychain id for an entry: its stored kcId, or a legacy keyId-based id for
   *  entries created before kcId existed (so existing remembered passwords resolve). */
  private folderKcIdFor(entry: FolderKeyEntry): string {
    return entry.kcId || `${LEGACY_KEYCHAIN_ID}-f-${entry.keyId}`;
  }
  private isFolderRemembered(kcId: string): boolean {
    try { return !!this.secretStore()?.getSecret(kcId); } catch { return false; }
  }
  private rememberedFolderPassword(kcId: string): string | null {
    try { return this.secretStore()?.getSecret(kcId) || null; } catch { return null; }
  }
  private async rememberFolder(kcId: string, password: string): Promise<void> {
    try { await this.parkThenSet(kcId, password); }
    catch (e) { console.warn("[Stashpad] couldn't save folder password to keychain", e); }
  }
  async forgetFolderKeychain(folder: string): Promise<void> {
    const entry = this.folderKeyEntry(folder);
    if (!entry) return;
    const ss = this.secretStore();
    if (!ss) return;
    const id = this.folderKcIdFor(entry);
    // 0.135.1: park before forgetting (no-delete policy), same as forgetKeychain.
    try { const cur = ss.getSecret(id); if (cur) { await this.parkThenSet(id, ""); return; } } catch { /* fall through */ }
    try { if (ss.removeSecret) await ss.removeSecret(id); else await ss.setSecret(id, ""); }
    catch (e) { console.warn("[Stashpad] couldn't clear folder keychain", e); }
  }

  // (0.143.0: the vault-wide encryption surface — setup/unlock/changePassword/
  // verifyPassword/setSharedPassword/device identities/getSessionKey — is removed.
  // Encryption is strictly per-folder; all key ops live in the per-folder methods
  // above. `changeFolderPassword` handles password changes.)

  // ---- lifecycle ----
  /** Zero + drop every unlocked per-folder DEK (the explicit Lock command / unload). */
  lock(): void {
    for (const k of this.folderSessionKeys.values()) k.fill(0);
    this.folderSessionKeys.clear();
    this.folderSessionKeyIds.clear();                  // 0.615.0
  }

  /** Lock a SINGLE folder's key (leave the vault key + other folders unlocked).
   *  Resolves to the OWNING folder so locking an inheriting subfolder drops the
   *  shared key. */
  lockFolder(folder: string): void {
    const owner = this.owningFolder(folder) ?? this.cleanFolder(folder);
    const k = this.folderSessionKeys.get(owner);
    if (k) { k.fill(0); this.folderSessionKeys.delete(owner); }
    this.folderSessionKeyIds.delete(owner);            // 0.615.0
  }

  private cleanFolder(p: string): string { return (p || "").replace(/\/+$/, ""); }

  /** Remove ALL encryption from the vault (caller gates on "content already
   *  decrypted"): drop every unlocked key from memory and delete every folder's
   *  `.stashkey`. Any legacy central keyfile + `_keys/` backups are PARKED (not
   *  hard-deleted) into `_keys/removed-<stamp>/` so old wrapped keys stay
   *  recoverable by hand. (0.143.0: no vault DEK/keychain to wipe.) */
  async clear(): Promise<void> {
    this.lock();
    try {
      const a = this.app.vault.adapter;
      for (const p of [".stashpad/keys.json"]) { try { if (await a.exists(p)) await a.remove(p); } catch { /* */ } }
      try {
        const list = await a.list("_keys");
        const backups = (list.files || []).filter((f) => /\/keys-\d+\.json$/.test(f));
        if (backups.length) {
          const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
          const parkDir = `_keys/removed-${stamp}`;
          try { if (!(await a.exists(parkDir))) await a.mkdir(parkDir); } catch { /* race */ }
          for (const f of backups) {
            const name = f.split("/").pop()!;
            try { await a.write(`${parkDir}/${name}`, await a.read(f)); await a.remove(f); }
            catch { /* keep the original rather than risk losing it */ }
          }
        }
      } catch { /* */ }
      // Remove every per-folder `.stashkey` (meaningless once content is decrypted).
      await this.whenKeysReady();
      for (const folder of this.folderKeyFiles.keys()) { try { await this.folderKeystore.remove(folder); } catch { /* best-effort */ } }
      this.indexEpoch++;                               // 0.294.0 (perf): see setupFolderKey
      // 0.487.0: clear the REGISTRY too, not just the live index. A bare
      // `folderKeyFiles.clear()` here would leave the persisted list naming folders
      // whose `.stashkey` we just deleted, and the next persist would write those
      // ghosts straight back.
      this.forgetAllKeyFolders();
    } catch { /* best-effort */ }
    this.kf = null;
  }

  /** Remove a SINGLE folder's `.stashkey` (called when that folder's encryption is
   *  removed and its content decrypted). Zeros + drops the session key too. */
  async removeFolderKeyFile(folder: string): Promise<void> {
    const f = this.cleanFolder(folder);
    await this.folderKeystore.remove(f);
    this.indexEpoch++;                                 // 0.294.0 (perf): see setupFolderKey
    this.forgetKeyFolder(f);
    this.folderSessionKeys.get(f)?.fill(0);
    this.folderSessionKeys.delete(f);
    this.folderSessionKeyIds.delete(f);                // 0.615.0
  }

  // ---- Phase 5: retire the legacy central keyfile (manual, reversible) --------

  /** True if a legacy central keyfile was loaded this session (its `folderKeys`
   *  are still consulted as a dual-read fallback). Sync — reads the cached kf. */
  hasLegacyKeyfile(): boolean { return !!this.kf; }

  /** Folder paths whose key STILL lives ONLY in the legacy keyfile (no `.stashkey`
   *  yet) — retiring the keyfile would orphan these. Empty ⇒ safe to retire.
   *  (migrateKeyfileToStashKeys runs on load, so this is normally empty.) */
  unmigratedKeyfileFolders(): string[] {
    return Object.keys(this.kf?.folderKeys ?? {}).filter((p) => !this.folderKeyFiles.has(this.cleanFolder(p)));
  }

  /** PARK the legacy central keyfile: move `.stashpad/keys.json` + the `_keys/`
   *  top-level backups into `.stashpad/retired-keyfile-<stamp>/` (nothing deleted —
   *  reversible by moving them back). REFUSES if any `folderKeys` entry still lacks
   *  a `.stashkey` (that folder would be orphaned). Returns the count of files
   *  parked. After this, key resolution is purely per-folder `.stashkey`. */
  async retireLegacyKeyfile(): Promise<number> {
    await this.refresh();
    const unmigrated = this.unmigratedKeyfileFolders();
    if (unmigrated.length) {
      throw new Error(`Can't retire the old keyfile yet — these folders' keys still live only in it: ${unmigrated.map((f) => f || "(vault root)").join(", ")}. Open each folder once (or change its password) to migrate it, then try again.`);
    }
    const a = this.app.vault.adapter;
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
    const parkDir = `.stashpad/retired-keyfile-${stamp}`;
    let parked = 0;
    try { if (!(await a.exists(parkDir))) await a.mkdir(parkDir); } catch { /* race */ }
    // Park each file with a READ-BACK VERIFY before removing the original — matches
    // migrateKeyfileToStashKeys()'s byte-compare discipline, so a silently-truncated
    // write can never delete the source and leave a corrupt backup. (These are just
    // backups — real keys live in per-folder `.stashkey` — but don't risk it.)
    const parkVerified = async (src: string, dst: string): Promise<boolean> => {
      try {
        const body = await a.read(src);
        await a.write(dst, body);
        if ((await a.read(dst)) !== body) return false; // truncated/failed write → keep original
        await a.remove(src);
        return true;
      } catch { return false; } // leave the original in place on any error
    };
    try { if (await a.exists(".stashpad/keys.json") && await parkVerified(".stashpad/keys.json", `${parkDir}/keys.json`)) parked++; } catch { /* */ }
    try {
      const list = await a.list("_keys");
      for (const f of (list.files || []).filter((x) => /\/keys-\d+\.json$/.test(x))) {
        if (await parkVerified(f, `${parkDir}/${f.split("/").pop()!}`)) parked++;
      }
    } catch { /* no _keys */ }
    this.kf = null; // stop consulting the (now-parked) keyfile
    // The parked copies ARE recoverable material — keep the hard-wipe reachable.
    this.parkedKeyMaterial = true;
    return parked;
  }

  /** True if any recoverable legacy key material is still on disk — a live keyfile /
   *  `_keys/` backup, or a parked `retired-keyfile-*` dir from a prior retire. Sync
   *  (cached); drives the settings hard-wipe affordance. (0.144.1) */
  hasRecoverableKeyMaterial(): boolean { return !!this.kf || this.parkedKeyMaterial; }

  /** HARD-WIPE all legacy key material — no backup, not reversible. Removes the live
   *  `.stashpad/keys.json`, the whole `_keys/` dir, and every parked
   *  `.stashpad/retired-keyfile-*` dir. For users who want a clean removal rather
   *  than the reversible park. (Per-folder `.stashkey` files and folder-password
   *  keychain entries are NOT touched — those govern live per-folder encryption; use
   *  "Remove all encryption" for those.) Caller MUST hard-confirm first. Returns the
   *  number of paths removed. (0.144.1) */
  async wipeLegacyKeyMaterial(): Promise<number> {
    // REFUSE on unmigrated folders, exactly as retireLegacyKeyfile() does (0.211.3).
    // The reversible park had this guard and the IRREVERSIBLE wipe did not, which is
    // backwards: if a folder's key still lives only in the keyfile, parking it can be
    // undone by moving the files back, whereas wiping destroys the only copy of that
    // key and the folder's encrypted notes become permanently unreadable. refresh()
    // first so the check runs against what is on disk, not a stale cache.
    await this.refresh();
    const unmigrated = this.unmigratedKeyfileFolders();
    if (unmigrated.length) {
      throw new Error(`Can't wipe the old key material — these folders' keys still live ONLY in it, and wiping cannot be undone: ${unmigrated.map((f) => f || "(vault root)").join(", ")}. Open each folder once (or change its password) to migrate it to a per-folder key, then try again.`);
    }
    const a = this.app.vault.adapter;
    let removed = 0;
    const rm = async (p: string, dir: boolean): Promise<void> => {
      try { if (await a.exists(p)) { if (dir) await a.rmdir(p, true); else await a.remove(p); removed++; } }
      catch { /* best-effort; leave what won't delete */ }
    };
    await rm(".stashpad/keys.json", false);
    await rm("_keys", true);
    try {
      const l = await a.list(".stashpad");
      for (const d of (l.folders || [])) if (/\/retired-keyfile-/.test(d)) await rm(d, true);
    } catch { /* no .stashpad */ }
    this.kf = null;
    this.parkedKeyMaterial = false;
    return removed;
  }

  /** 0.295.2: set by dispose(). An in-flight re-walk that finishes after unload
   *  publishes nothing, and no new walk is started. */
  private unloaded = false;
  dispose(): void {
    this.unloaded = true; this.indexEpoch++; this.negativeProbes.clear(); this.lock();
    // 0.487.0: a debounced registry persist must not fire after unload — it would
    // write through a `save` closure whose plugin is gone. `persistKeyFolderRegistry`
    // also re-checks `unloaded`, so this is belt-and-braces, but a pending timer on a
    // disposed service is exactly the kind of thing that survives a reload and
    // clobbers the NEXT instance's settings.
    window.clearTimeout(this.registryPersistTimer);
  }
}
